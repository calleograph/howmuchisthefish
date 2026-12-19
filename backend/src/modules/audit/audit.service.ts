import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

export interface AuditFilters {
  page?: number;
  pageSize?: number;
  action?: string;
  userId?: string;
  from?: string;
  to?: string;
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = typeof value === 'string' ? value : JSON.stringify(value);
  // Защита от формульных инъекций CSV (Excel/ LibreOffice).
  if (/^(\s*[=+\-@]|[\t\r\n])/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async list(filters: AuditFilters) {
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
    return { rows, total, page, pageSize };
  }

  async exportCsv(filters: AuditFilters): Promise<string> {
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
        row.ipAddress ?? '',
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
