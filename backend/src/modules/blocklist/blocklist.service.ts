import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Injectable()
export class BlocklistService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
  ) {}

  list(search?: string) {
    return this.prisma.blocklistEntry.findMany({
      where: search ? { email: { contains: search.toLowerCase() } } : {},
      orderBy: { createdAt: 'desc' },
    });
  }

  async add(
    email: string,
    reason: string | undefined,
    actorId: string,
    ip?: string,
  ) {
    const normalized = email.trim().toLowerCase();
    const existing = await this.prisma.blocklistEntry.findUnique({
      where: { email: normalized },
    });
    if (existing) throw new ConflictException('Email уже в чёрном списке');
    const entry = await this.prisma.blocklistEntry.create({
      data: {
        email: normalized,
        reason: reason?.trim() || null,
        createdBy: actorId,
      },
    });
    await this.auth.audit(
      actorId,
      'blocklist.added',
      'BlocklistEntry',
      entry.id,
      { email: normalized },
      ip,
    );
    return entry;
  }

  async addBulk(
    text: string,
    reason: string | undefined,
    actorId: string,
    ip?: string,
  ) {
    const tokens = text
      .split(/[\s,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    const valid = new Set<string>();
    for (const token of tokens) {
      const email = token.toLowerCase();
      if (email.length <= 320 && EMAIL_RE.test(email)) valid.add(email);
    }
    const uniqueValid = [...valid];
    const normalizedReason = reason?.trim() || null;
    let created = 0;
    if (uniqueValid.length > 0) {
      const res = await this.prisma.blocklistEntry.createMany({
        data: uniqueValid.map((email) => ({
          email,
          reason: normalizedReason,
          createdBy: actorId,
        })),
        skipDuplicates: true,
      });
      created = res.count;
    }
    const skipped = tokens.length - created;
    if (tokens.length > 0) {
      await this.auth.audit(
        actorId,
        'blocklist.bulk_added',
        'BlocklistEntry',
        null,
        { created, skipped, total: tokens.length },
        ip,
      );
    }
    return { created, skipped, total: tokens.length };
  }

  async remove(id: string, actorId: string, ip?: string) {
    const entry = await this.prisma.blocklistEntry.findUnique({
      where: { id },
    });
    if (!entry) throw new NotFoundException('Запись не найдена');
    await this.prisma.blocklistEntry.delete({ where: { id } });
    await this.auth.audit(
      actorId,
      'blocklist.removed',
      'BlocklistEntry',
      id,
      { email: entry.email },
      ip,
    );
    return { ok: true };
  }

  async blockedSet(emails: string[]): Promise<Set<string>> {
    if (emails.length === 0) return new Set();
    const rows = await this.prisma.blocklistEntry.findMany({
      where: { email: { in: emails.map((e) => e.toLowerCase()) } },
      select: { email: true },
    });
    return new Set(rows.map((r) => r.email));
  }

  async isBlocked(email: string): Promise<boolean> {
    const row = await this.prisma.blocklistEntry.findUnique({
      where: { email: email.toLowerCase() },
    });
    return !!row;
  }
}
