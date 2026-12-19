import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CryptoService } from '../crypto/crypto.service';
import { AuthService } from '../auth/auth.service';
import { CreateSyncSourceDto } from './dto/sync-source.dto';
import { UpdateSyncSourceDto } from './dto/sync-source.dto';
import { fetchLdapUsers, LdapConfig } from './ldap.adapter';
import { fetchODataUsers, ODataConfig } from './odata.adapter';
import { AdapterResult } from './sync.types';

export interface RunResult {
  runId: string;
  status: 'SUCCESS' | 'PARTIAL' | 'FAILED';
  stats: Record<string, unknown>;
}

@Injectable()
export class SyncService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly auth: AuthService,
  ) {}

  private safe<T extends { secretEnc?: string | null }>(source: T) {
    const { secretEnc, ...rest } = source;
    return { ...rest, hasSecret: !!secretEnc };
  }

  async list() {
    const sources = await this.prisma.syncSource.findMany({
      orderBy: { createdAt: 'desc' },
    });
    return sources.map((s) => this.safe(s));
  }

  async get(id: string) {
    const source = await this.prisma.syncSource.findUnique({ where: { id } });
    if (!source)
      throw new NotFoundException('Источник синхронизации не найден');
    return this.safe(source);
  }

  async create(dto: CreateSyncSourceDto, actorId: string, ip?: string) {
    const source = await this.prisma.syncSource.create({
      data: {
        name: dto.name.trim(),
        type: dto.type,
        config: (dto.config ?? {}) as any,
        ...(dto.secret !== undefined
          ? { secretEnc: this.crypto.encrypt(dto.secret) }
          : {}),
        isActive: dto.isActive ?? true,
      },
    });
    await this.auth.audit(
      actorId,
      'sync.created',
      'SyncSource',
      source.id,
      { name: source.name, type: source.type },
      ip,
    );
    return this.safe(source);
  }

  async update(
    id: string,
    dto: UpdateSyncSourceDto,
    actorId: string,
    ip?: string,
  ) {
    const existing = await this.prisma.syncSource.findUnique({ where: { id } });
    if (!existing)
      throw new NotFoundException('Источник синхронизации не найден');
    const data: any = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.type !== undefined) data.type = dto.type;
    if (dto.config !== undefined) data.config = dto.config;
    if (dto.isActive !== undefined) data.isActive = dto.isActive;
    if (dto.secret !== undefined)
      data.secretEnc = this.crypto.encrypt(dto.secret);
    const updated = await this.prisma.syncSource.update({
      where: { id },
      data,
    });
    await this.auth.audit(
      actorId,
      'sync.updated',
      'SyncSource',
      id,
      {
        fields: Object.keys(data).map((k) =>
          k === 'secretEnc' ? 'secret' : k,
        ),
      },
      ip,
    );
    return this.safe(updated);
  }

  async remove(id: string, actorId: string, ip?: string) {
    const existing = await this.prisma.syncSource.findUnique({ where: { id } });
    if (!existing)
      throw new NotFoundException('Источник синхронизации не найден');
    await this.prisma.syncSource.delete({ where: { id } });
    await this.auth.audit(
      actorId,
      'sync.deleted',
      'SyncSource',
      id,
      { name: existing.name },
      ip,
    );
    return { ok: true };
  }

  async listRuns(sourceId: string) {
    const source = await this.prisma.syncSource.findUnique({
      where: { id: sourceId },
    });
    if (!source)
      throw new NotFoundException('Источник синхронизации не найден');
    return this.prisma.syncRun.findMany({
      where: { sourceId },
      orderBy: { startedAt: 'desc' },
      take: 50,
    });
  }

  async run(
    sourceId: string,
    actorId?: string,
    ip?: string,
  ): Promise<RunResult> {
    const source = await this.prisma.syncSource.findUnique({
      where: { id: sourceId },
    });
    if (!source)
      throw new NotFoundException('Источник синхронизации не найден');

    const startedAt = new Date();
    let adapter: AdapterResult;
    try {
      const secret = source.secretEnc
        ? this.crypto.decrypt(source.secretEnc)
        : undefined;
      const config = (source.config ?? {}) as Record<string, unknown>;
      adapter =
        source.type === 'LDAP'
          ? await fetchLdapUsers(config as LdapConfig, secret)
          : await fetchODataUsers(config as ODataConfig, secret);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const finishedAt = new Date();
      const stats = {
        created: 0,
        updated: 0,
        skipped: 0,
        total: 0,
        groupsCreated: 0,
        errors: [message],
      };
      const run = await this.prisma.syncRun.create({
        data: {
          sourceId,
          status: 'FAILED',
          stats: stats as any,
          startedAt,
          finishedAt,
        },
      });
      await this.prisma.syncSource.update({
        where: { id: sourceId },
        data: {
          lastRunAt: finishedAt,
          lastStatus: 'FAILED',
          lastError: message.slice(0, 500),
        },
      });
      await this.auth.audit(
        actorId ?? null,
        'sync.run',
        'SyncSource',
        sourceId,
        { runId: run.id, status: 'FAILED' },
        ip,
      );
      throw new BadRequestException(`Синхронизация не выполнена: ${message}`);
    }

    const sourceLabel = source.type.toLowerCase();
    const errors = [...adapter.errors];
    let created = 0;
    let updated = 0;
    let groupsCreated = 0;
    let skipped = adapter.skipped;
    const users = adapter.users;

    for (const user of users) {
      const email = (user.email ?? '').trim().toLowerCase();
      if (!email) {
        skipped++;
        continue;
      }
      try {
        const fallbackName = email.split('@')[0];
        const firstName = user.firstName?.trim() || fallbackName;
        const lastName = user.lastName?.trim() || fallbackName;
        const department = user.department?.trim() || undefined;
        const position = user.position?.trim() || undefined;

        const existing = await this.prisma.employee.findUnique({
          where: { email },
          select: { id: true },
        });
        const employee = await this.prisma.employee.upsert({
          where: { email },
          create: {
            email,
            firstName,
            lastName,
            department: department ?? null,
            position: position ?? null,
            source: sourceLabel,
            sourceId: email,
          },
          update: {
            firstName,
            lastName,
            source: sourceLabel,
            sourceId: email,
            ...(department ? { department } : {}),
            ...(position ? { position } : {}),
          },
        });
        if (existing) updated++;
        else created++;

        const groupName = user.groupName?.trim();
        if (groupName) {
          let group = await this.prisma.group.findUnique({
            where: { name: groupName },
          });
          if (!group) {
            group = await this.prisma.group.create({
              data: {
                name: groupName,
                source: sourceLabel,
                sourceId: groupName,
              },
            });
            groupsCreated++;
          }
          await this.prisma.employeeGroup.upsert({
            where: {
              employeeId_groupId: {
                employeeId: employee.id,
                groupId: group.id,
              },
            },
            create: { employeeId: employee.id, groupId: group.id },
            update: {},
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        errors.push(`${email}: ${message}`);
      }
    }

    const processed = created + updated;
    const status: RunResult['status'] =
      errors.length === 0 ? 'SUCCESS' : processed > 0 ? 'PARTIAL' : 'FAILED';
    const stats = {
      created,
      updated,
      skipped,
      total: users.length,
      groupsCreated,
      errors: errors.slice(0, 20),
    };
    const finishedAt = new Date();
    const run = await this.prisma.syncRun.create({
      data: {
        sourceId,
        status,
        stats: stats as any,
        startedAt,
        finishedAt,
      },
    });
    await this.prisma.syncSource.update({
      where: { id: sourceId },
      data: {
        lastRunAt: finishedAt,
        lastStatus: status,
        lastError: errors.length ? errors.join('; ').slice(0, 500) : null,
      },
    });
    await this.auth.audit(
      actorId ?? null,
      'sync.run',
      'SyncSource',
      sourceId,
      { runId: run.id, status, created, updated },
      ip,
    );
    return { runId: run.id, status, stats };
  }
}
