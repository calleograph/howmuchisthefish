import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CryptoService } from '../crypto/crypto.service';
import { AuthService } from '../auth/auth.service';
import { CreateSyncSourceDto } from './dto/sync-source.dto';
import { SyncTreeDto, UpdateSyncSourceDto } from './dto/sync-source.dto';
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

  /**
   * REST syncTree (ADR-0011): импорт пользователей, групп (с иерархией) и
   * связей одним запросом. strategy=replace деактивирует сотрудников этого
   * источника, отсутствующих в новой выгрузке. Лимиты: 5000 пользователей,
   * 2000 групп, 50000 связей (валидируются DTO).
   */
  async syncTree(
    dto: SyncTreeDto,
    actorId?: string,
    ip?: string,
  ): Promise<RunResult> {
    const syncSourceId = (dto.sourceId || 'rest').trim().slice(0, 100);
    const treeName = `REST syncTree: ${syncSourceId}`;
    let source = await this.prisma.syncSource.findFirst({
      where: { type: 'TREE', name: treeName },
    });
    if (!source) {
      source = await this.prisma.syncSource.create({
        data: {
          name: treeName,
          type: 'TREE',
          config: { sourceId: syncSourceId },
        },
      });
    }
    const startedAt = new Date();
    const errors: string[] = [];
    let created = 0;
    let updated = 0;
    let groupsCreated = 0;
    let groupsUpdated = 0;
    let relationsAdded = 0;
    let deactivated = 0;

    const seenEmails = new Set<string>();
    const userIds = new Map<string, string>();
    const incomingEmails: string[] = [];

    // 1. Группы: создаём/обновляем, затем выставляем родителей (после создания всех).
    const keyToGroupId = new Map<string, string>();
    const pendingParents: Array<{ groupId: string; parentKey: string }> = [];
    for (const g of dto.groups ?? []) {
      const name = (g.name || g.key || '').trim();
      if (!name || name.length > 200) {
        errors.push(`group "${name || '?'}": пустое или слишком длинное имя`);
        continue;
      }
      const key = (g.key || name).trim();
      try {
        const existing = await this.prisma.group.findUnique({
          where: { name },
        });
        const group = existing
          ? await this.prisma.group.update({
              where: { id: existing.id },
              data: { source: 'api', sourceId: key },
            })
          : await this.prisma.group.create({
              data: { name, source: 'api', sourceId: key },
            });
        if (existing) groupsUpdated++;
        else groupsCreated++;
        keyToGroupId.set(key, group.id);
        keyToGroupId.set(name, group.id);
        const parentKey = (g.parentKey || g.parentName || '').trim();
        if (parentKey) pendingParents.push({ groupId: group.id, parentKey });
      } catch (err) {
        errors.push(
          `group "${name}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    for (const { groupId, parentKey } of pendingParents) {
      const parentId = keyToGroupId.get(parentKey);
      if (!parentId || parentId === groupId) continue;
      await this.prisma.group
        .update({ where: { id: groupId }, data: { parentGroupId: parentId } })
        .catch(() => undefined);
    }

    // 2. Пользователи.
    const userQueue: SyncTreeDto['users'] = [];
    for (const u of dto.users) {
      const email = (u.email || '').trim().toLowerCase();
      if (!email) {
        errors.push('user: пустой email');
        continue;
      }
      if (seenEmails.has(email)) {
        errors.push(`${email}: дублирующийся email`);
        continue;
      }
      seenEmails.add(email);
      incomingEmails.push(email);
      userQueue.push({ ...u, email });
    }

    for (const user of userQueue) {
      try {
        const fallbackName = user.email.split('@')[0];
        const firstName = user.firstName?.trim() || fallbackName;
        const lastName = user.lastName?.trim() || fallbackName;
        const existing = await this.prisma.employee.findUnique({
          where: { email: user.email },
          select: { id: true },
        });
        const employee = await this.prisma.employee.upsert({
          where: { email: user.email },
          create: {
            email: user.email,
            firstName,
            lastName,
            department: user.department?.trim() || null,
            position: user.position?.trim() || null,
            source: 'api',
            sourceId: syncSourceId,
            isActive: true,
          },
          update: {
            firstName,
            lastName,
            source: 'api',
            sourceId: syncSourceId,
            isActive: true,
            ...(user.department !== undefined
              ? { department: user.department?.trim() || null }
              : {}),
            ...(user.position !== undefined
              ? { position: user.position?.trim() || null }
              : {}),
          },
        });
        if (existing) updated++;
        else created++;
        userIds.set(user.email, employee.id);

        for (const rawKey of user.groupKeys ?? []) {
          const groupId = keyToGroupId.get(rawKey.trim());
          if (!groupId) continue;
          await this.prisma.employeeGroup.upsert({
            where: { employeeId_groupId: { employeeId: employee.id, groupId } },
            create: { employeeId: employee.id, groupId },
            update: {},
          });
          relationsAdded++;
        }
      } catch (err) {
        errors.push(
          `${user.email}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // 3. Связи пользователь-группа.
    for (const rel of dto.relations ?? []) {
      const email = (rel.userEmail || rel.email || '').trim().toLowerCase();
      const key = (rel.groupKey || rel.groupName || '').trim();
      const employeeId =
        userIds.get(email) ??
        (
          await this.prisma.employee.findUnique({
            where: { email },
            select: { id: true },
          })
        )?.id;
      const groupId = keyToGroupId.get(key);
      if (!employeeId || !groupId) {
        if (email && key)
          errors.push(
            `relation ${email} → ${key}: пользователь или группа не найдены`,
          );
        continue;
      }
      await this.prisma.employeeGroup.upsert({
        where: { employeeId_groupId: { employeeId, groupId } },
        create: { employeeId, groupId },
        update: {},
      });
      relationsAdded++;
    }

    // 4. strategy=replace: деактивируем отсутствующих сотрудников этого источника.
    // Защита от катастрофической очистки при сбое источника: пустой список валидных
    // пользователей (email: { notIn: [] } совпадает со всеми!) или ошибки в выгрузке
    // отменяют массовую деактивацию — данные существующих сотрудников сохраняются.
    if (dto.strategy === 'replace') {
      if (userQueue.length === 0 || errors.length > 0) {
        errors.push(
          userQueue.length === 0
            ? 'strategy=replace отклонён: нет валидных пользователей в выгрузке — деактивация отменена'
            : `strategy=replace: деактивация отсутствующих отменена из-за ошибок выгрузки (${errors.length})`,
        );
      } else {
        const stale = await this.prisma.employee.findMany({
          where: {
            source: 'api',
            sourceId: syncSourceId,
            isActive: true,
            email: { notIn: incomingEmails },
          },
          select: { id: true },
        });
        if (stale.length) {
          const ids = stale.map((e) => e.id);
          await this.prisma.employee.updateMany({
            where: { id: { in: ids } },
            data: { isActive: false },
          });
          await this.prisma.employeeGroup.deleteMany({
            where: { employeeId: { in: ids } },
          });
          deactivated = ids.length;
        }
      }
    }

    const status: RunResult['status'] =
      errors.length === 0
        ? 'SUCCESS'
        : created + updated > 0
          ? 'PARTIAL'
          : 'FAILED';
    const stats = {
      created,
      updated,
      skipped: dto.users.length - userQueue.length,
      total: dto.users.length,
      groupsCreated,
      groupsUpdated,
      relationsAdded,
      deactivated,
      errors: errors.slice(0, 20),
    };
    const finishedAt = new Date();
    const run = await this.prisma.syncRun.create({
      data: {
        sourceId: source.id,
        status,
        stats: stats as never,
        startedAt,
        finishedAt,
      },
    });
    await this.prisma.syncSource.update({
      where: { id: source.id },
      data: {
        lastRunAt: finishedAt,
        lastStatus: status,
        lastError: errors.length ? errors.join('; ').slice(0, 500) : null,
      },
    });
    await this.auth.audit(
      actorId ?? null,
      'sync.tree',
      'SyncSource',
      source.id,
      { runId: run.id, status, created, updated, deactivated },
      ip,
    );
    return { runId: run.id, status, stats };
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
      if (source.type === 'TREE') {
        throw new Error(
          'Источник TREE заполняется через POST /sync-sources/tree',
        );
      }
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
