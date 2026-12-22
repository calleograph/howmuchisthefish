import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { csvCell } from '../../common/csv';

export interface AuditFilters {
  page?: number;
  pageSize?: number;
  action?: string;
  userId?: string;
  from?: string;
  to?: string;
}

// Маска IP для ролей без secrets:reveal (AUDITOR): полный IP в аудите видит
// только ADMIN (V12: ответ владельца Q3 — IP маскируется для AUDITOR).
export function maskAuditIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const clean = ip.trim();
  // IPv4-mapped IPv6 в точечной записи: ::ffff:127.0.0.1
  const mappedDotted =
    /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(clean);
  if (mappedDotted) {
    return `::ffff:${mappedDotted[1]}.${mappedDotted[2]}.${mappedDotted[3]}.x`;
  }
  // IPv4-mapped IPv6 в hex-записи: ::ffff:7f00:1 (тот же 127.0.0.1)
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(clean);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    return `::ffff:${hi >> 8}.${hi & 255}.${lo >> 8}.x`;
  }
  if (clean.includes('.')) {
    const parts = clean.split('.');
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.x`;
  }
  if (clean.includes(':')) {
    const groups = clean.split(':').filter(Boolean);
    return groups.length ? `${groups.slice(0, 2).join(':')}:x` : 'x';
  }
  return 'x.x.x.x';
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async list(filters: AuditFilters, opts: { maskIp?: boolean } = {}) {
    const page = Math.max(1, Number(filters.page) || 1);
    const pageSize = Math.min(200, Math.max(1, Number(filters.pageSize) || 50));
    const where = this.buildWhere(filters);
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        include: {
          user: {
            select: { id: true, email: true, firstName: true, lastName: true },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    return {
      rows: opts.maskIp
        ? rows.map((r) => ({ ...r, ipAddress: maskAuditIp(r.ipAddress) }))
        : rows,
      total,
      page,
      pageSize,
    };
  }

  async exportCsv(
    filters: AuditFilters,
    opts: { maskIp?: boolean } = {},
  ): Promise<string> {
    const all = await this.prisma.auditLog.findMany({
      where: this.buildWhere(filters),
      include: { user: { select: { email: true } } },
      orderBy: { createdAt: 'desc' },
      take: 50000,
    });
    const header = [
      'createdAt',
      'action',
      'user',
      'entityType',
      'entityId',
      'ipAddress',
      'metadata',
    ];
    const lines = all.map((row) =>
      [
        row.createdAt.toISOString(),
        row.action,
        row.user?.email ?? '',
        row.entityType,
        row.entityId ?? '',
        opts.maskIp
          ? (maskAuditIp(row.ipAddress) ?? '')
          : (row.ipAddress ?? ''),
        row.metadata === null ? '' : JSON.stringify(row.metadata),
      ]
        .map(csvCell)
        .join(','),
    );
    return `\uFEFF${header.join(',')}\n${lines.join('\n')}`;
  }

  private buildWhere(filters: AuditFilters) {
    const where: any = {};
    if (filters.action) where.action = { contains: filters.action };
    if (filters.userId) where.userId = filters.userId;
    if (filters.from || filters.to) {
      where.createdAt = {
        ...(filters.from ? { gte: new Date(filters.from) } : {}),
        ...(filters.to ? { lte: new Date(filters.to) } : {}),
      };
    }
    return where;
  }

  async purgeOlderThan(days: number): Promise<number> {
    const cutoff = new Date(Date.now() - Math.max(1, days) * 24 * 3600 * 1000);
    const result = await this.prisma.auditLog.deleteMany({
      where: { createdAt: { lt: cutoff } },
    });
    return result.count;
  }
}
