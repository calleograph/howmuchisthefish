import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  assertTransitionAllowed,
  CampaignStatus,
} from './campaign-state-machine';
import {
  AudienceDto,
  BulkTargetsDto,
  CreateCampaignDto,
  CreateFollowUpDto,
  ReconcileDispatchDto,
  RetryDispatchesDto,
  UpdateCampaignDto,
} from './dto/campaign.dto';
import { AudienceRule, normalizeAudience } from './audience';
import { normalizeSendWindow } from '../mailer/send-window';
import { MailerQueueService } from '../mailer/mailer-queue.service';
import { AuthService } from '../auth/auth.service';
import type { Principal } from '../auth/permissions';
import { WebhooksService } from '../integrations/webhooks.service';
import { csvCell } from '../../common/csv';
import { parsePeriodQuery } from '../../common/period';

const COMPROMISED_EVENTS = ['LINK_CLICKED', 'FORM_SUBMITTED'] as const;

@Injectable()
export class CampaignsService {
  private readonly logger = new Logger(CampaignsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailerQueue: MailerQueueService,
    private readonly auth: AuthService,
    private readonly webhooks: WebhooksService,
  ) {}

  list() {
    return this.prisma.campaign.findMany({
      where: { deletedAt: null },
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { targets: true, events: true } } },
    });
  }

  async get(id: string, includeTargets = true): Promise<any> {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id, deletedAt: null },
      include: {
        template: true,
        page: true,
        trainingCourse: true,
        warningTemplate: {
          select: { id: true, name: true, title: true, isArchived: true },
        },
        smtpConfig: true,
        _count: { select: { targets: true } },
        ...(includeTargets
          ? {
              targets: {
                include: {
                  employee: {
                    select: {
                      id: true,
                      email: true,
                      firstName: true,
                      lastName: true,
                      department: true,
                      position: true,
                    },
                  },
                },
              },
            }
          : {}),
        followUpRules: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!campaign) throw new NotFoundException('Кампания не найдена');
    const { passwordEnc, ...smtpConfigSafe } = campaign.smtpConfig;
    const { targets, ...campaignSafe } = campaign;
    return {
      ...campaignSafe,
      ...(includeTargets ? { targets } : {}),
      targetsCount: campaign._count.targets,
      smtpConfig: { ...smtpConfigSafe, hasPassword: !!passwordEnc },
      followUps: campaign.followUpRules,
      followUpRules: undefined,
    };
  }

  async create(dto: CreateCampaignDto) {
    await this.assertTemplateExists(dto.templateId);
    await this.assertPageExists(dto.pageId);
    await this.assertSmtpExists(dto.smtpConfigId);
    if (dto.trainingCourseId)
      await this.assertTrainingExists(dto.trainingCourseId);
    if (dto.warningTemplateId)
      await this.assertWarningTemplateExists(dto.warningTemplateId);
    const courseUrl = this.normalizeCourseUrl(dto.trainingCourseUrl);

    const audience = dto.audience ? normalizeAudience(dto.audience) : null;
    if (audience && this.hasManualTargets(dto)) {
      throw new BadRequestException(
        'Расширенная аудитория (audience) несовместима с employeeIds/groupIds/segment/random',
      );
    }
    const sendWindow = normalizeSendWindow(dto.sendWindow);

    const campaign = await this.prisma.campaign.create({
      data: {
        name: dto.name,
        templateId: dto.templateId,
        pageId: dto.pageId,
        smtpConfigId: dto.smtpConfigId,
        trainingCourseId: dto.trainingCourseId ?? null,
        trainingCourseUrl: courseUrl,
        warningTemplateId: dto.warningTemplateId ?? null,
        postCampaignNotify: dto.postCampaignNotify ?? true,
        postCampaignAudience: dto.postCampaignAudience ?? 'SUBMITTED',
        sendRateLimit: dto.sendRateLimit ?? 10,
        allowedDomainsOverride: dto.allowedDomains ?? undefined,
        postActions: (dto.postActions ?? []) as never,
        ...(audience ? { audience: audience as never } : {}),
        ...(sendWindow ? { sendWindow: sendWindow as never } : {}),
      },
    });

    if (audience) {
      await this.materializeAudience(
        campaign.id,
        audience,
        dto.allowedDomains ?? null,
      );
    } else if (this.hasManualTargets(dto)) {
      await this.addTargets(campaign.id, {
        employeeIds: dto.employeeIds,
        groupIds: dto.groupIds,
        excludeEmployeeIds: dto.excludeEmployeeIds,
        excludeGroupIds: dto.excludeGroupIds,
        segment: dto.segment,
        random: dto.random,
      });
    }
    return this.get(campaign.id);
  }

  async update(id: string, dto: UpdateCampaignDto) {
    const campaign = await this.get(id);
    if (campaign.status !== 'DRAFT') {
      throw new BadRequestException(
        'Изменять можно только кампанию в статусе DRAFT',
      );
    }
    if (dto.templateId) await this.assertTemplateExists(dto.templateId);
    if (dto.pageId) await this.assertPageExists(dto.pageId);
    if (dto.smtpConfigId) await this.assertSmtpExists(dto.smtpConfigId);
    if (dto.trainingCourseId)
      await this.assertTrainingExists(dto.trainingCourseId);
    if (dto.warningTemplateId)
      await this.assertWarningTemplateExists(dto.warningTemplateId);
    const courseUrl =
      dto.trainingCourseUrl !== undefined
        ? this.normalizeCourseUrl(dto.trainingCourseUrl)
        : undefined;

    const audienceProvided = dto.audience !== undefined;
    const audience = dto.audience ? normalizeAudience(dto.audience) : null;
    const manualTargets =
      this.hasManualTargets(dto) ||
      !!dto.excludeEmployeeIds?.length ||
      !!dto.excludeGroupIds?.length;
    if (audience && manualTargets) {
      throw new BadRequestException(
        'Расширенная аудитория (audience) несовместима с employeeIds/groupIds/segment/random',
      );
    }
    const allowedDomainsForAudience =
      dto.allowedDomains !== undefined
        ? dto.allowedDomains
        : ((campaign.allowedDomainsOverride as string[] | null) ?? null);

    await this.prisma.campaign.update({
      where: { id },
      data: {
        name: dto.name,
        templateId: dto.templateId,
        pageId: dto.pageId,
        smtpConfigId: dto.smtpConfigId,
        trainingCourseId: dto.trainingCourseId,
        ...(courseUrl !== undefined ? { trainingCourseUrl: courseUrl } : {}),
        ...(dto.warningTemplateId !== undefined
          ? { warningTemplateId: dto.warningTemplateId }
          : {}),
        ...(dto.postCampaignNotify !== undefined
          ? { postCampaignNotify: dto.postCampaignNotify }
          : {}),
        ...(dto.postCampaignAudience !== undefined
          ? { postCampaignAudience: dto.postCampaignAudience }
          : {}),
        sendRateLimit: dto.sendRateLimit,
        ...(dto.allowedDomains !== undefined
          ? { allowedDomainsOverride: dto.allowedDomains }
          : {}),
        ...(dto.postActions !== undefined
          ? { postActions: dto.postActions as never }
          : {}),
        ...(audienceProvided
          ? { audience: audience ? (audience as never) : Prisma.DbNull }
          : manualTargets
            ? { audience: Prisma.DbNull }
            : {}),
        ...(dto.sendWindow !== undefined
          ? {
              sendWindow: dto.sendWindow
                ? (normalizeSendWindow(dto.sendWindow) as never)
                : Prisma.DbNull,
            }
          : {}),
      },
    });

    if (audienceProvided) {
      if (audience) {
        await this.materializeAudience(id, audience, allowedDomainsForAudience);
      } else {
        await this.prisma.campaignTarget.deleteMany({
          where: { campaignId: id },
        });
      }
    } else if (manualTargets) {
      await this.prisma.campaignTarget.deleteMany({
        where: { campaignId: id },
      });
      await this.addTargets(id, {
        employeeIds: dto.employeeIds,
        groupIds: dto.groupIds,
        excludeEmployeeIds: dto.excludeEmployeeIds,
        excludeGroupIds: dto.excludeGroupIds,
        segment: dto.segment,
        random: dto.random,
      });
    }
    return this.get(id);
  }

  async addTargets(campaignId: string, dto: BulkTargetsDto) {
    const campaign = await this.get(campaignId);
    if (campaign.status !== 'DRAFT') {
      throw new BadRequestException(
        'Добавлять получателей можно только в черновик кампании',
      );
    }
    if (campaign.audience) {
      throw new BadRequestException(
        'Кампания использует расширенную аудиторию — измените audience через PATCH /campaigns/:id',
      );
    }
    const allowedDomains = campaign.allowedDomainsOverride as string[] | null;

    const sourceByEmployee = new Map<string, string>();
    const markSource = (ids: string[], kind: string) => {
      for (const id of ids)
        if (!sourceByEmployee.has(id)) sourceByEmployee.set(id, kind);
    };

    const employeeIds = new Set(dto.employeeIds ?? []);
    markSource(dto.employeeIds ?? [], 'manual');

    if (dto.groupIds?.length) {
      const allGroupIds = await this.expandGroupHierarchy(dto.groupIds);
      const groupMembers = await this.prisma.employeeGroup.findMany({
        where: { groupId: { in: allGroupIds } },
        select: { employeeId: true },
      });
      const groupEmployeeIds = groupMembers.map((m) => m.employeeId);
      groupEmployeeIds.forEach((id) => employeeIds.add(id));
      markSource(groupEmployeeIds, 'group');
    }

    if (dto.segment) {
      const segmentIds = await this.resolveSegmentTargets(
        dto.segment.sourceCampaignId,
        dto.segment.condition,
      );
      segmentIds.forEach((id) => employeeIds.add(id));
      markSource(segmentIds, 'segment');
    }

    if (dto.random) {
      const randomIds = await this.resolveRandomTargets(
        dto.random.count,
        dto.random.groupId,
      );
      randomIds.forEach((id) => employeeIds.add(id));
      markSource(randomIds, 'random');
    }

    // Исключения применяются после включений: группы раскрываются с потомками.
    const excluded = new Set<string>(dto.excludeEmployeeIds ?? []);
    if (dto.excludeGroupIds?.length) {
      const excludedGroups = await this.expandGroupHierarchy(
        dto.excludeGroupIds,
      );
      const excludedMembers = await this.prisma.employeeGroup.findMany({
        where: { groupId: { in: excludedGroups } },
        select: { employeeId: true },
      });
      excludedMembers.forEach((m) => excluded.add(m.employeeId));
    }
    excluded.forEach((id) => employeeIds.delete(id));

    if (employeeIds.size === 0)
      return { added: 0, skippedByDomain: 0, skippedBlocked: 0 };

    const employees = await this.prisma.employee.findMany({
      where: { id: { in: [...employeeIds] }, isActive: true },
    });

    const filteredByDomain = allowedDomains?.length
      ? employees.filter((e) =>
          allowedDomains.some((d) =>
            e.email.toLowerCase().endsWith(`@${d.toLowerCase()}`),
          ),
        )
      : employees;
    const skippedByDomain = employees.length - filteredByDomain.length;

    const blockedEmails = await this.prisma.blocklistEntry
      .findMany({
        where: {
          email: { in: filteredByDomain.map((e) => e.email.toLowerCase()) },
        },
        select: { email: true },
      })
      .then((rows) => new Set(rows.map((r) => r.email)));
    const filtered = filteredByDomain.filter(
      (e) => !blockedEmails.has(e.email.toLowerCase()),
    );
    const skippedBlocked = filteredByDomain.length - filtered.length;

    for (const e of filtered) {
      await this.prisma.campaignTarget.upsert({
        where: { campaignId_employeeId: { campaignId, employeeId: e.id } },
        create: {
          campaignId,
          employeeId: e.id,
          sourceKind: sourceByEmployee.get(e.id) ?? 'manual',
          sourceCampaignId: dto.segment?.sourceCampaignId,
        },
        update: {},
      });
    }
    return { added: filtered.length, skippedByDomain, skippedBlocked };
  }

  private async expandGroupHierarchy(
    rootGroupIds: string[],
  ): Promise<string[]> {
    const result = new Set(rootGroupIds);
    let frontier = rootGroupIds;
    while (frontier.length > 0) {
      const children = await this.prisma.group.findMany({
        where: { parentGroupId: { in: frontier } },
        select: { id: true },
      });
      const newIds = children.map((c) => c.id).filter((id) => !result.has(id));
      newIds.forEach((id) => result.add(id));
      frontier = newIds;
    }
    return [...result];
  }

  private async resolveSegmentTargets(
    sourceCampaignId: string,
    condition: string,
  ): Promise<string[]> {
    await this.get(sourceCampaignId);
    if (condition === 'NOT_OPENED') {
      const targets = await this.prisma.campaignTarget.findMany({
        where: {
          campaignId: sourceCampaignId,
          employeeId: { not: null },
          events: {
            some: { type: 'EMAIL_SENT' },
            none: { type: 'EMAIL_OPENED' },
          },
        },
        select: { employeeId: true },
      });
      return targets.map((t) => t.employeeId!).filter(Boolean);
    }
    const events = await this.prisma.campaignEvent.findMany({
      where: { campaignId: sourceCampaignId, type: condition as never },
      select: { target: { select: { employeeId: true } } },
    });
    const ids = new Set(
      events.map((e) => e.target.employeeId).filter(Boolean) as string[],
    );
    return [...ids];
  }

  private async resolveRandomTargets(
    count: number,
    groupId?: string,
  ): Promise<string[]> {
    const pool = await this.prisma.employee.findMany({
      where: groupId
        ? { isActive: true, groups: { some: { groupId } } }
        : { isActive: true },
      select: { id: true },
    });
    const ids = pool.map((e) => e.id);
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    return ids.slice(0, count);
  }

  async schedule(id: string, scheduledAt: Date, actorId?: string, ip?: string) {
    const campaign = await this.get(id);
    assertTransitionAllowed(campaign.status as CampaignStatus, 'SCHEDULED');
    if (
      Number.isNaN(scheduledAt.getTime()) ||
      scheduledAt.getTime() <= Date.now()
    ) {
      throw new BadRequestException('Дата запуска должна быть в будущем');
    }
    const updated = await this.prisma.campaign.update({
      where: { id },
      data: { status: 'SCHEDULED', scheduledAt },
    });
    if (actorId)
      await this.auth.audit(
        actorId,
        'campaign.scheduled',
        'Campaign',
        id,
        { scheduledAt },
        ip,
      );
    return updated;
  }

  /** Отмена запланированного запуска: SCHEDULED → DRAFT (ADR-0023). */
  async draft(id: string, actorId?: string, ip?: string) {
    const campaign = await this.get(id);
    if (campaign.status !== 'SCHEDULED') {
      throw new BadRequestException(
        'Отменить можно только запланированную кампанию (статус SCHEDULED)',
      );
    }
    assertTransitionAllowed(campaign.status as CampaignStatus, 'DRAFT');
    const updated = await this.prisma.campaign.update({
      where: { id },
      data: { status: 'DRAFT', scheduledAt: null },
    });
    if (actorId)
      await this.auth.audit(
        actorId,
        'campaign.drafted',
        'Campaign',
        id,
        { previousScheduledAt: campaign.scheduledAt },
        ip,
      );
    return updated;
  }

  /** Дублирование кампании: копия полей и целей без событий/доставок/дат. */
  async duplicate(id: string, actorId?: string, ip?: string) {
    const source = await this.prisma.campaign.findFirst({
      where: { id, deletedAt: null },
      include: { targets: true },
    });
    if (!source) throw new NotFoundException('Кампания не найдена');
    const baseName = `${source.name} (копия)`;
    const name = baseName.length > 200 ? baseName.slice(0, 200) : baseName;
    const copy = await this.prisma.campaign.create({
      data: {
        name,
        status: 'DRAFT',
        templateId: source.templateId,
        pageId: source.pageId,
        smtpConfigId: source.smtpConfigId,
        trainingCourseId: source.trainingCourseId,
        trainingCourseUrl: source.trainingCourseUrl,
        warningTemplateId: source.warningTemplateId,
        postCampaignNotify: source.postCampaignNotify,
        postCampaignAudience: source.postCampaignAudience,
        sendRateLimit: source.sendRateLimit,
        allowedDomainsOverride: source.allowedDomainsOverride as never,
        postActions: source.postActions as never,
        audience: source.audience as never,
        sendWindow: source.sendWindow as never,
        targets: {
          create: source.targets
            .filter((t) => !!t.employeeId)
            .map((t) => ({
              employeeId: t.employeeId,
              groupId: t.groupId,
              sourceKind: t.sourceKind,
              sourceCampaignId: t.sourceCampaignId,
            })),
        },
      },
    });
    if (actorId)
      await this.auth.audit(
        actorId,
        'campaign.duplicated',
        'Campaign',
        copy.id,
        { sourceCampaignId: source.id, targets: source.targets.length },
        ip,
      );
    return this.get(copy.id);
  }

  async start(id: string, actorId?: string, ip?: string) {
    let campaign = await this.get(id, false);
    assertTransitionAllowed(campaign.status as CampaignStatus, 'RUNNING');
    // Расширенная аудитория пересобирается на момент запуска (новые сотрудники/чёрный список).
    if (campaign.audience) {
      await this.materializeAudience(
        id,
        normalizeAudience(campaign.audience),
        (campaign.allowedDomainsOverride as string[] | null) ?? null,
      );
      campaign = await this.get(id, false);
    }
    if (!campaign.targetsCount) {
      throw new BadRequestException('У кампании нет получателей');
    }
    // Статус RUNNING выставляем ДО постановки задач: worker проверяет статус
    // кампании и не должен успеть отбросить задачу как «не запущенную».
    // Если постановка в очередь не удалась — откатываем статус.
    const previousStatus = campaign.status;
    let updated: any;
    try {
      updated = await this.prisma.campaign.update({
        where: { id, status: previousStatus },
        data: {
          status: 'RUNNING',
          startedAt: campaign.startedAt ?? new Date(),
        },
      });
    } catch (err: any) {
      // Два параллельных start() с одного статуса не пройдут оба: второй получает P2025.
      if (err?.code === 'P2025') {
        throw new BadRequestException(
          'Кампания уже запущена или её статус изменён — обновите страницу',
        );
      }
      throw err;
    }
    let enqueued = 0;
    let skipped = 0;
    try {
      ({ enqueued, skipped } = await this.mailerQueue.enqueueCampaign(id));
    } catch (err) {
      await this.prisma.campaign.updateMany({
        where: { id, status: 'RUNNING' },
        data: {
          status: previousStatus === 'SCHEDULED' ? 'SCHEDULED' : 'DRAFT',
        },
      });
      throw err;
    }
    if (actorId)
      await this.auth.audit(
        actorId,
        'campaign.started',
        'Campaign',
        id,
        { enqueued, skipped },
        ip,
      );
    void this.webhooks.emit('campaign.started', {
      campaignId: id,
      name: campaign.name,
      targets: campaign.targetsCount,
      enqueued,
      skipped,
    });
    return {
      ...updated,
      enqueuedEmails: enqueued,
      skippedByBlocklist: skipped,
    };
  }

  async pause(id: string, actorId?: string, ip?: string) {
    const campaign = await this.get(id);
    assertTransitionAllowed(campaign.status as CampaignStatus, 'PAUSED');
    const updated = await this.prisma.campaign.update({
      where: { id },
      data: { status: 'PAUSED' },
    });
    if (actorId)
      await this.auth.audit(
        actorId,
        'campaign.paused',
        'Campaign',
        id,
        null,
        ip,
      );
    return updated;
  }

  async resume(id: string, actorId?: string, ip?: string) {
    const campaign = await this.get(id);
    assertTransitionAllowed(campaign.status as CampaignStatus, 'RUNNING');
    const updated = await this.prisma.campaign.update({
      where: { id },
      data: { status: 'RUNNING' },
    });
    if (actorId)
      await this.auth.audit(
        actorId,
        'campaign.resumed',
        'Campaign',
        id,
        null,
        ip,
      );
    return updated;
  }

  async finish(id: string, actorId?: string, ip?: string) {
    const campaign = await this.get(id);
    assertTransitionAllowed(campaign.status as CampaignStatus, 'FINISHED');
    const updated = await this.prisma.campaign.update({
      where: { id },
      data: { status: 'FINISHED', finishedAt: new Date() },
    });
    await this.mailerQueue.skipPendingDispatches(id, 'campaign_finished');
    let notifications = { queued: 0, total: 0 };
    if (updated.postCampaignNotify) {
      try {
        notifications =
          await this.mailerQueue.enqueuePostCampaignNotifications(id);
      } catch (err) {
        this.logger.warn(
          `Не удалось поставить пост-кампанийные уведомления ${id}: ${(err as Error).message}`,
        );
      }
    }
    if (actorId)
      await this.auth.audit(
        actorId,
        'campaign.finished',
        'Campaign',
        id,
        { notificationsQueued: notifications.queued },
        ip,
      );
    void this.webhooks.emit('campaign.finished', {
      campaignId: id,
      name: campaign.name,
    });
    return updated;
  }

  /** Ручной запуск пост-кампанийных уведомлений (только для завершённой кампании). */
  async sendPostCampaignNotifications(
    id: string,
    actorId: string,
    ip?: string,
  ) {
    const campaign = await this.get(id);
    if (campaign.status !== 'FINISHED') {
      throw new BadRequestException(
        'Уведомления можно отправить только после завершения кампании',
      );
    }
    const result = await this.mailerQueue.enqueuePostCampaignNotifications(id);
    await this.auth.audit(
      actorId,
      'campaign.notifications_requested',
      'Campaign',
      id,
      result,
      ip,
    );
    return result;
  }

  async archive(id: string, actorId?: string, ip?: string) {
    const campaign = await this.get(id);
    if (campaign.status !== 'FINISHED') {
      throw new BadRequestException(
        'Архивировать можно только завершённую кампанию',
      );
    }
    if (campaign.archivedAt)
      throw new BadRequestException('Кампания уже в архиве');
    const updated = await this.prisma.campaign.update({
      where: { id },
      data: { archivedAt: new Date() },
    });
    if (actorId)
      await this.auth.audit(
        actorId,
        'campaign.archived',
        'Campaign',
        id,
        null,
        ip,
      );
    return updated;
  }

  async unarchive(id: string, actorId?: string, ip?: string) {
    const campaign = await this.get(id);
    if (!campaign.archivedAt) return campaign;
    const updated = await this.prisma.campaign.update({
      where: { id },
      data: { archivedAt: null },
    });
    if (actorId)
      await this.auth.audit(
        actorId,
        'campaign.unarchived',
        'Campaign',
        id,
        null,
        ip,
      );
    return updated;
  }

  async softDelete(id: string, actorId?: string, ip?: string) {
    const campaign = await this.get(id);
    if (campaign.status === 'RUNNING' || campaign.status === 'PAUSED') {
      throw new BadRequestException('Сначала завершите кампанию');
    }
    await this.mailerQueue.skipPendingDispatches(id, 'campaign_deleted');
    await this.prisma.campaign.update({
      where: { id },
      data: {
        deletedAt: new Date(),
        status: campaign.status === 'SCHEDULED' ? 'DRAFT' : campaign.status,
      },
    });
    if (actorId)
      await this.auth.audit(
        actorId,
        'campaign.deleted',
        'Campaign',
        id,
        null,
        ip,
      );
    return { ok: true };
  }

  /** CSV-сводка только по завершённым кампаниям (FINISHED) за период. */
  async exportStatsCsv(
    fromRaw?: string,
    toRaw?: string,
    actor?: Pick<Principal, 'id' | 'email'>,
    ip?: string,
  ): Promise<string> {
    const period = parsePeriodQuery(fromRaw, toRaw);
    const finishedAt: Record<string, unknown> = { not: null };
    if (period.from) finishedAt.gte = period.from;
    if (period.to) finishedAt.lte = period.to;
    const campaigns = await this.prisma.campaign.findMany({
      where: { status: 'FINISHED', finishedAt: finishedAt as any },
      select: {
        id: true,
        name: true,
        status: true,
        finishedAt: true,
        _count: { select: { targets: true } },
      },
      orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
    });
    const ids = campaigns.map((c) => c.id);
    const grouped = ids.length
      ? await this.prisma.campaignEvent.groupBy({
          by: ['campaignId', 'type'],
          where: { campaignId: { in: ids } },
          _count: { _all: true },
        })
      : [];
    const statsByCampaign = new Map<
      string,
      { total: number; counts: Record<string, number> }
    >();
    for (const g of grouped) {
      const entry = statsByCampaign.get(g.campaignId) ?? {
        total: 0,
        counts: {},
      };
      const count = g._count._all;
      entry.total += count;
      entry.counts[g.type] = count;
      statsByCampaign.set(g.campaignId, entry);
    }
    const header =
      'id,name,status,finishedAt,targets,events,sent,opened,clicked,submitted,reportedPhishing,submissionRate\n';
    const rows = campaigns
      .map((c) => {
        const stat = statsByCampaign.get(c.id);
        const counts = {
          sent: stat?.counts.EMAIL_SENT ?? 0,
          opened: stat?.counts.EMAIL_OPENED ?? 0,
          clicked: stat?.counts.LINK_CLICKED ?? 0,
          submitted: stat?.counts.FORM_SUBMITTED ?? 0,
          reportedPhishing: stat?.counts.REPORTED_PHISHING ?? 0,
        };
        const eventsTotal = stat?.total ?? 0;
        const targets = c._count?.targets ?? 0;
        const submissionRate =
          targets > 0
            ? Math.round((counts.submitted / targets) * 1000) / 10
            : 0;
        return [
          csvCell(c.id),
          csvCell(c.name),
          c.status,
          c.finishedAt ? c.finishedAt.toISOString() : '',
          targets,
          eventsTotal,
          counts.sent,
          counts.opened,
          counts.clicked,
          counts.submitted,
          counts.reportedPhishing,
          submissionRate,
        ].join(',');
      })
      .join('\n');
    if (actor) {
      await this.auth.audit(
        actor.id,
        'export.campaign_stats',
        'Campaign',
        null,
        {
          format: 'csv',
          from: period.fromIso,
          to: period.toIso,
          count: campaigns.length,
          actor: actor.email,
        },
        ip,
      );
    }
    return header + rows;
  }

  async stats(id: string) {
    const exists = await this.prisma.campaign.findFirst({
      where: { id, deletedAt: null },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException('Кампания не найдена');
    const [sent, failed, pending, dispatches, events, total] =
      await Promise.all([
        this.prisma.campaignEvent.count({
          where: { campaignId: id, type: 'EMAIL_SENT' },
        }),
        this.prisma.emailDispatch.count({
          where: { campaignId: id, state: { in: ['FAILED', 'UNCERTAIN'] } },
        }),
        this.prisma.emailDispatch.count({
          where: {
            campaignId: id,
            state: { in: ['PENDING', 'QUEUED', 'SENDING'] },
          },
        }),
        this.prisma.emailDispatch.count({ where: { campaignId: id } }),
        this.prisma.campaignEvent.groupBy({
          by: ['type'],
          where: { campaignId: id },
          _count: { _all: true },
        }),
        this.prisma.campaignTarget.count({ where: { campaignId: id } }),
      ]);
    const countByType = Object.fromEntries(
      events.map((e) => [e.type, e._count._all]),
    );
    const opened = countByType.EMAIL_OPENED ?? 0;
    const clicked = countByType.LINK_CLICKED ?? 0;
    const submitted = countByType.FORM_SUBMITTED ?? 0;
    const reportedPhishing = countByType.REPORTED_PHISHING ?? 0;
    const compromised = await this.prisma.campaignTarget.count({
      where: {
        campaignId: id,
        events: { some: { credentials: { some: {} } } },
      },
    });
    const [
      submittedTargets,
      notifiedTargets,
      openedTargets,
      clickedTargets,
      reportedPhishingTargets,
    ] = await Promise.all([
      this.prisma.campaignTarget.count({
        where: { campaignId: id, events: { some: { type: 'FORM_SUBMITTED' } } },
      }),
      this.prisma.campaignTarget.count({
        where: { campaignId: id, notifiedAt: { not: null } },
      }),
      this.prisma.campaignTarget.count({
        where: { campaignId: id, events: { some: { type: 'EMAIL_OPENED' } } },
      }),
      this.prisma.campaignTarget.count({
        where: { campaignId: id, events: { some: { type: 'LINK_CLICKED' } } },
      }),
      this.prisma.campaignTarget.count({
        where: {
          campaignId: id,
          events: { some: { type: 'REPORTED_PHISHING' } },
        },
      }),
    ]);
    const pct = (n: number) =>
      total > 0 ? Math.round((n / total) * 1000) / 10 : 0;
    return {
      totalTargets: total,
      sent,
      opened,
      clicked,
      submitted,
      submittedTargets,
      notifiedTargets,
      openedTargets,
      clickedTargets,
      reportedPhishingTargets,
      warningViewed: countByType.WARNING_VIEWED ?? 0,
      courseViewed: countByType.COURSE_VIEWED ?? 0,
      notificationsSent: countByType.NOTIFICATION_SENT ?? 0,
      reportedPhishing,
      compromised,
      failedDispatches: failed,
      pendingDispatches: pending,
      totalDispatches: dispatches,
      funnel: [
        { stage: 'sent', label: 'Отправлено', count: sent, percent: pct(sent) },
        {
          stage: 'opened',
          label: 'Открыто',
          count: opened,
          percent: pct(opened),
        },
        {
          stage: 'clicked',
          label: 'Переходов',
          count: clicked,
          percent: pct(clicked),
        },
        {
          stage: 'submitted',
          label: 'Отправлено форм',
          count: submitted,
          percent: pct(submitted),
        },
        {
          stage: 'warning',
          label: 'Страница предупреждения',
          count: countByType.WARNING_VIEWED ?? 0,
          percent: pct(countByType.WARNING_VIEWED ?? 0),
        },
        {
          stage: 'course',
          label: 'Открыли обучение',
          count: countByType.COURSE_VIEWED ?? 0,
          percent: pct(countByType.COURSE_VIEWED ?? 0),
        },
        {
          stage: 'reported',
          label: 'Сообщили о фишинге',
          count: reportedPhishing,
          percent: pct(reportedPhishing),
        },
      ],
    };
  }

  async listDispatches(
    campaignId: string,
    state?: string,
    page = 1,
    pageSize = 50,
    search?: string,
  ) {
    const exists = await this.prisma.campaign.findFirst({
      where: { id: campaignId, deletedAt: null },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException('Кампания не найдена');
    const take = Math.min(200, Math.max(1, Number(pageSize) || 50));
    const skip = (Math.max(1, Number(page) || 1) - 1) * take;
    const where: any = { campaignId };
    if (state) where.state = state;
    const q = search?.trim();
    if (q) {
      where.target = {
        employee: {
          OR: [
            { email: { contains: q, mode: 'insensitive' } },
            { firstName: { contains: q, mode: 'insensitive' } },
            { lastName: { contains: q, mode: 'insensitive' } },
          ],
        },
      };
    }
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.emailDispatch.count({ where }),
      this.prisma.emailDispatch.findMany({
        where,
        include: {
          target: {
            include: {
              employee: {
                select: {
                  id: true,
                  email: true,
                  firstName: true,
                  lastName: true,
                },
              },
            },
          },
          attempts: {
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 10,
          },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip,
        take,
      }),
    ]);
    return {
      rows,
      total,
      page: Math.max(1, Number(page) || 1),
      pageSize: take,
    };
  }

  async listTargets(
    campaignId: string,
    query: {
      search?: string;
      onlyCaught?: string;
      onlySubmitted?: string;
      page?: string;
      pageSize?: string;
    } = {},
  ) {
    const exists = await this.prisma.campaign.findFirst({
      where: { id: campaignId, deletedAt: null },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException('Кампания не найдена');
    const parsePositive = (value: string | undefined, fallback: number) => {
      const n = Number(value);
      return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
    };
    const page = parsePositive(query.page, 1);
    const pageSize = Math.min(100, parsePositive(query.pageSize, 25));
    const skip = (page - 1) * pageSize;
    const where: Prisma.CampaignTargetWhereInput = { campaignId };
    const and: Prisma.CampaignTargetWhereInput[] = [];
    const rawSearch =
      typeof query.search === 'string' ? query.search.trim() : '';
    // Каждое слово запроса должно найтись хотя бы в одном поле — так
    // «Анна Иванова» находит сотрудника, а не только одно слово.
    for (const token of rawSearch.split(/\s+/).filter(Boolean).slice(0, 5)) {
      and.push({
        employee: {
          OR: [
            { email: { contains: token, mode: 'insensitive' } },
            { firstName: { contains: token, mode: 'insensitive' } },
            { lastName: { contains: token, mode: 'insensitive' } },
            { department: { contains: token, mode: 'insensitive' } },
          ],
        },
      });
    }
    const onlyCaught = query.onlyCaught === 'true' || query.onlyCaught === '1';
    const onlySubmitted =
      query.onlySubmitted === 'true' || query.onlySubmitted === '1';
    if (onlySubmitted) {
      and.push({ events: { some: { type: 'FORM_SUBMITTED' } } });
    } else if (onlyCaught) {
      and.push({ events: { some: { type: { in: [...COMPROMISED_EVENTS] } } } });
    }
    if (and.length) where.AND = and;
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.campaignTarget.count({ where }),
      this.prisma.campaignTarget.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip,
        take: pageSize,
        select: {
          id: true,
          reviewStatus: true,
          notifiedAt: true,
          createdAt: true,
          employee: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              department: true,
              position: true,
            },
          },
        },
      }),
    ]);
    const pageIds = rows.map((r) => r.id);
    const [activityRows, caughtTotal, submittedTotal] = await Promise.all([
      pageIds.length
        ? this.prisma.campaignEvent.findMany({
            where: {
              campaignId,
              targetId: { in: pageIds },
              type: {
                in: [
                  'EMAIL_SENT',
                  'EMAIL_OPENED',
                  'LINK_CLICKED',
                  'FORM_SUBMITTED',
                  'REPORTED_PHISHING',
                ],
              },
            },
            select: { targetId: true, type: true },
            distinct: ['targetId', 'type'],
          })
        : Promise.resolve([]),
      this.prisma.campaignTarget.count({
        where: {
          campaignId,
          events: { some: { type: { in: [...COMPROMISED_EVENTS] } } },
        },
      }),
      this.prisma.campaignTarget.count({
        where: {
          campaignId,
          events: { some: { type: 'FORM_SUBMITTED' } },
        },
      }),
    ]);
    const activityByTarget = new Map<string, Set<string>>();
    for (const row of activityRows) {
      const set = activityByTarget.get(row.targetId) ?? new Set<string>();
      set.add(row.type);
      activityByTarget.set(row.targetId, set);
    }
    return {
      items: rows.map((row) => {
        const types = activityByTarget.get(row.id);
        return {
          ...row,
          activity: {
            opened: !!types?.has('EMAIL_OPENED'),
            clicked: !!types?.has('LINK_CLICKED'),
            submitted: !!types?.has('FORM_SUBMITTED'),
            reported: !!types?.has('REPORTED_PHISHING'),
            sent: !!types?.has('EMAIL_SENT'),
          },
        };
      }),
      total,
      page,
      pageSize,
      caughtTotal,
      submittedTotal,
    };
  }

  async retryDispatch(
    campaignId: string,
    dispatchId: string,
    actorId: string,
    ip?: string,
  ) {
    const result = await this.mailerQueue.retryDispatch(campaignId, dispatchId);
    if (!result.retried) {
      throw new BadRequestException(
        result.reason === 'not_found'
          ? 'Отправка не найдена'
          : result.reason === 'campaign_not_running'
            ? 'Повтор возможен только для запущенной кампании'
            : 'Повтор возможен только для неудачной или неопределённой отправки',
      );
    }
    await this.auth.audit(
      actorId,
      'campaign.dispatch_retried',
      'EmailDispatch',
      dispatchId,
      { campaignId },
      ip,
    );
    return result;
  }

  /**
   * Идемпотентный пакетный повтор FAILED/UNCERTAIN (ADR-0016): requestId
   * уникален в пределах кампании; повтор с тем же requestId возвращает
   * сохранённый результат без повторной постановки задач.
   */
  async retryDispatchesBatch(
    campaignId: string,
    dto: RetryDispatchesDto,
    actorId: string,
    ip?: string,
  ) {
    const campaign = await this.get(campaignId, false);
    const requestedIds = [...new Set(dto.dispatchIds ?? [])].sort();
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          dispatchIds: requestedIds,
          evidence: dto.evidence?.trim() ?? null,
        }),
      )
      .digest('hex');
    const existing = await this.prisma.emailDispatchRetryRequest.findUnique({
      where: {
        campaignId_requestId: { campaignId, requestId: dto.requestId },
      },
    });
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new ConflictException(
          'requestId уже использован с другими параметрами повтора',
        );
      }
      const saved = (existing.result ?? {}) as Record<string, unknown>;
      return { ...saved, remaining: saved.remaining ?? 0 };
    }
    if (campaign.status !== 'RUNNING') {
      throw new BadRequestException(
        'Повтор возможен только для запущенной кампании',
      );
    }
    const requestedBatch = requestedIds.slice(0, 500);
    const candidates: Array<{ id: string; state: string }> =
      requestedIds.length > 0
        ? await this.prisma.emailDispatch.findMany({
            where: { campaignId, id: { in: requestedBatch } },
            select: { id: true, state: true },
            take: 500,
          })
        : await this.prisma.emailDispatch.findMany({
            where: {
              campaignId,
              state: { in: ['FAILED', 'UNCERTAIN'] },
            },
            select: { id: true, state: true },
            orderBy: { createdAt: 'asc' },
            take: 500,
          });
    const retriedIds: string[] = [];
    let skipped = Math.max(0, requestedBatch.length - candidates.length);
    for (const c of candidates) {
      if (c.state !== 'FAILED' && c.state !== 'UNCERTAIN') {
        skipped++;
        continue;
      }
      const r = await this.mailerQueue.retryDispatch(campaignId, c.id);
      if (r.retried) retriedIds.push(c.id);
      else skipped++;
    }
    const remaining = await this.prisma.emailDispatch.count({
      where: { campaignId, state: { in: ['FAILED', 'UNCERTAIN'] } },
    });
    const result = {
      requestId: dto.requestId,
      requested:
        requestedIds.length > 0 ? requestedBatch.length : candidates.length,
      retried: retriedIds.length,
      skipped,
      dispatchIds: retriedIds,
      remaining,
    };
    try {
      await this.prisma.emailDispatchRetryRequest.create({
        data: {
          campaignId,
          requestId: dto.requestId,
          fingerprint,
          result: result as never,
          createdBy: actorId,
        },
      });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        const raced = await this.prisma.emailDispatchRetryRequest.findUnique({
          where: {
            campaignId_requestId: { campaignId, requestId: dto.requestId },
          },
        });
        if (raced) {
          if (raced.fingerprint !== fingerprint) {
            throw new ConflictException(
              'requestId уже использован с другими параметрами повтора',
            );
          }
          const saved = (raced.result ?? {}) as Record<string, unknown>;
          return { ...saved, remaining: saved.remaining ?? 0 };
        }
      }
      throw err;
    }
    await this.auth.audit(
      actorId,
      'campaign.dispatches_retried',
      'Campaign',
      campaignId,
      { ...result, evidence: dto.evidence ?? null },
      ip,
    );
    return result;
  }

  /** Ручная сверка доставки: retry или отметка sent с обязательным evidence/аудитом. */
  async reconcileDispatch(
    campaignId: string,
    dispatchId: string,
    dto: ReconcileDispatchDto,
    actorId: string,
    ip?: string,
  ) {
    const dispatch = await this.prisma.emailDispatch.findFirst({
      where: { id: dispatchId, campaignId },
      include: { campaign: true },
    });
    if (!dispatch) throw new NotFoundException('Отправка не найдена');
    const evidence = dto.evidence.trim();
    if (evidence.length < 3) {
      throw new BadRequestException(
        'Укажите подтверждение/основание (минимум 3 символа)',
      );
    }
    if (dto.outcome === 'retry') {
      const r = await this.mailerQueue.retryDispatch(campaignId, dispatchId);
      if (!r.retried) {
        throw new BadRequestException(
          r.reason === 'campaign_not_running'
            ? 'Повтор возможен только для запущенной кампании'
            : r.reason === 'not_found'
              ? 'Отправка не найдена'
              : 'Повтор возможен только для неудачной или неопределённой отправки',
        );
      }
      await this.auth.audit(
        actorId,
        'campaign.dispatch_reconciled',
        'EmailDispatch',
        dispatchId,
        { campaignId, outcome: 'retry', evidence },
        ip,
      );
      return { ok: true, outcome: 'retry', retried: true };
    }
    if (dispatch.state === 'SKIPPED') {
      throw new BadRequestException(
        'Пропущенную доставку нельзя отметить отправленной',
      );
    }
    if (dispatch.state === 'SENT') {
      await this.auth.audit(
        actorId,
        'campaign.dispatch_reconciled',
        'EmailDispatch',
        dispatchId,
        { campaignId, outcome: 'sent', evidence, idempotent: true },
        ip,
      );
      return { ok: true, outcome: 'sent', alreadySent: true };
    }
    if (dispatch.state !== 'FAILED' && dispatch.state !== 'UNCERTAIN') {
      throw new BadRequestException(
        'Отметить отправленной можно только FAILED/UNCERTAIN доставку',
      );
    }
    const now = new Date();
    try {
      await this.prisma.$transaction(async (tx) => {
        // Условный захват первым шагом в транзакции: если воркер уже перевёл
        // доставку в SENDING/SENT или параллельный reconcile её завершил,
        // update вернёт P2025 и вся транзакция (события/попытки) откатится.
        const claimed = await tx.emailDispatch.update({
          where: {
            id: dispatch.id,
            campaignId,
            state: { in: ['FAILED', 'UNCERTAIN'] },
          },
          data: {
            state: 'SENT',
            outcome: 'ACCEPTED',
            sentAt: now,
            lastError: null,
          },
        });
        const alreadySent = await tx.campaignEvent.findFirst({
          where: {
            campaignId,
            targetId: dispatch.targetId,
            type: 'EMAIL_SENT',
          },
        });
        if (!alreadySent) {
          await tx.campaignEvent.create({
            data: {
              campaignId,
              targetId: dispatch.targetId,
              type: 'EMAIL_SENT',
            },
          });
        }
        await tx.emailDispatchAttempt.updateMany({
          where: { dispatchId: dispatch.id, outcome: 'ACTIVE' },
          data: {
            outcome: 'UNKNOWN',
            error: 'superseded_by_manual_reconcile',
            finishedAt: now,
          },
        });
        await tx.emailDispatchAttempt.create({
          data: {
            dispatchId: dispatch.id,
            attempt: (claimed?.attemptCount ?? dispatch.attemptCount) + 1,
            outcome: 'MANUAL_SENT',
            comment: evidence,
            startedAt: now,
            finishedAt: now,
          },
        });
      });
    } catch (err: any) {
      if (err?.code === 'P2025') {
        throw new BadRequestException(
          'Состояние отправки уже изменилось (не FAILED/UNCERTAIN) — обновите страницу',
        );
      }
      throw err;
    }
    await this.auth.audit(
      actorId,
      'campaign.dispatch_reconciled',
      'EmailDispatch',
      dispatchId,
      { campaignId, outcome: 'sent', evidence },
      ip,
    );
    return { ok: true, outcome: 'sent' };
  }

  // ---------- Follow-up ----------

  async createFollowUp(
    parentId: string,
    dto: CreateFollowUpDto,
    actorId: string,
    ip?: string,
  ) {
    const parent = await this.get(parentId);
    if (parent.status !== 'RUNNING' && parent.status !== 'FINISHED') {
      throw new BadRequestException(
        'Правило последующей кампании можно создать только для запущенной или завершённой кампании (RUNNING/FINISHED)',
      );
    }
    const delayHours = dto.delayHours ?? 24;
    const rule = await this.prisma.followUpRule.create({
      data: {
        parentCampaignId: parentId,
        audience: dto.audience,
        delayHours,
        contentMode: dto.contentMode ?? 'same',
        autoStart: dto.autoStart ?? false,
        runAt: new Date(Date.now() + delayHours * 3600 * 1000),
        createdBy: actorId,
      },
    });
    await this.auth.audit(
      actorId,
      'campaign.followup_scheduled',
      'FollowUpRule',
      rule.id,
      { parentId, ...dto },
      ip,
    );
    return rule;
  }

  async listFollowUps(parentId: string) {
    await this.get(parentId);
    return this.prisma.followUpRule.findMany({
      where: { parentCampaignId: parentId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async cancelFollowUp(ruleId: string, actorId: string, ip?: string) {
    const rule = await this.prisma.followUpRule.findUnique({
      where: { id: ruleId },
    });
    if (!rule) throw new NotFoundException('Правило follow-up не найдено');
    if (rule.status !== 'PENDING')
      throw new BadRequestException('Правило уже выполнено или отменено');
    const updated = await this.prisma.followUpRule.update({
      where: { id: ruleId },
      data: { status: 'CANCELLED' },
    });
    await this.auth.audit(
      actorId,
      'campaign.followup_cancelled',
      'FollowUpRule',
      ruleId,
      null,
      ip,
    );
    return updated;
  }

  private async resolveFollowUpEmployeeIds(
    parentId: string,
    audience: string,
    db: Pick<Prisma.TransactionClient, 'campaignTarget'> = this.prisma,
  ): Promise<string[]> {
    if (audience === 'SUBMITTED') {
      const targets = await db.campaignTarget.findMany({
        where: {
          campaignId: parentId,
          employeeId: { not: null },
          events: { some: { type: 'FORM_SUBMITTED' } },
        },
        select: { employeeId: true },
      });
      return [...new Set(targets.map((t) => t.employeeId!))];
    }
    if (audience === 'COMPROMISED') {
      const targets = await db.campaignTarget.findMany({
        where: {
          campaignId: parentId,
          employeeId: { not: null },
          events: { some: { type: { in: [...COMPROMISED_EVENTS] } } },
        },
        select: { employeeId: true },
      });
      return [...new Set(targets.map((t) => t.employeeId!))];
    }
    if (audience === 'NON_OPENERS') {
      const targets = await db.campaignTarget.findMany({
        where: {
          campaignId: parentId,
          employeeId: { not: null },
          events: {
            some: { type: 'EMAIL_SENT' },
            none: { type: 'EMAIL_OPENED' },
          },
        },
        select: { employeeId: true },
      });
      return [...new Set(targets.map((t) => t.employeeId!))];
    }
    const targets = await db.campaignTarget.findMany({
      where: {
        campaignId: parentId,
        employeeId: { not: null },
        events: { some: { type: 'EMAIL_SENT' } },
      },
      select: { employeeId: true },
    });
    return [...new Set(targets.map((t) => t.employeeId!))];
  }

  /**
   * Создаёт дочернюю кампанию по правилу follow-up атомарно. Параллельный вызов
   * на том же правиле блокируется условным updateMany и row-lock PostgreSQL до
   * конца транзакции: побеждает один, дубль кампании-сироты не создаётся.
   */
  async materializeFollowUp(ruleId: string) {
    const rule = await this.prisma.followUpRule.findUnique({
      where: { id: ruleId },
      include: { parentCampaign: true },
    });
    if (!rule || rule.status !== 'PENDING') return null;
    const parent = rule.parentCampaign;
    if (!parent || parent.status !== 'FINISHED') return null;

    try {
      const out = await this.prisma.$transaction(
        async (tx) => {
          // Условный захват: второй параллельный вызов ждёт коммита и получит 0 строк.
          const claim = await tx.followUpRule.updateMany({
            where: { id: ruleId, status: 'PENDING' },
            data: { status: 'DONE', executedAt: new Date() },
          });
          if (claim.count === 0) return null;

          const fresh = await tx.followUpRule.findUnique({
            where: { id: ruleId },
            include: { parentCampaign: true },
          });
          const freshParent = fresh?.parentCampaign;
          if (!fresh || !freshParent || freshParent.status !== 'FINISHED') {
            throw new Error('Родительская кампания не в статусе FINISHED');
          }

          const candidateIds = await this.resolveFollowUpEmployeeIds(
            freshParent.id,
            fresh.audience,
            tx,
          );
          const employees = await tx.employee.findMany({
            where: { id: { in: candidateIds }, isActive: true },
            select: { id: true, email: true },
          });
          const blocked = await tx.blocklistEntry
            .findMany({
              where: {
                email: {
                  in: employees.map((e) => e.email.toLowerCase()),
                },
              },
              select: { email: true },
            })
            .then((rows) => new Set(rows.map((r) => r.email)));
          const eligible = employees.filter(
            (e) => !blocked.has(e.email.toLowerCase()),
          );
          if (eligible.length === 0) {
            await tx.followUpRule.update({
              where: { id: rule.id },
              data: {
                status: 'FAILED',
                lastError: 'Нет подходящих получателей',
                executedAt: new Date(),
              },
            });
            return null;
          }

          const same = fresh.contentMode === 'same' && fresh.delayHours >= 0;
          const child = await tx.campaign.create({
            data: {
              name: `Follow-up: ${freshParent.name}`.slice(0, 200),
              status: 'DRAFT',
              templateId: freshParent.templateId,
              pageId: freshParent.pageId,
              smtpConfigId: freshParent.smtpConfigId,
              trainingCourseId: same ? freshParent.trainingCourseId : null,
              trainingCourseUrl: same ? freshParent.trainingCourseUrl : null,
              warningTemplateId: same ? freshParent.warningTemplateId : null,
              postCampaignNotify: same ? freshParent.postCampaignNotify : true,
              postCampaignAudience: same
                ? freshParent.postCampaignAudience
                : 'SUBMITTED',
              sendRateLimit: freshParent.sendRateLimit,
              allowedDomainsOverride:
                freshParent.allowedDomainsOverride ?? undefined,
              postActions: (same ? freshParent.postActions : []) as never,
              targets: {
                create: eligible.map((e) => ({
                  employeeId: e.id,
                  sourceKind: 'segment',
                  sourceCampaignId: freshParent.id,
                })),
              },
            },
          });
          await tx.followUpRule.update({
            where: { id: rule.id },
            data: {
              status: 'DONE',
              createdCampaignId: child.id,
              executedAt: new Date(),
              lastError: null,
            },
          });
          return { child, autoStart: fresh.autoStart };
        },
        { timeout: 30_000, maxWait: 10_000 },
      );

      if (!out) return null;
      if (out.autoStart) {
        // Запуск после коммита: дочерняя кампания уже связана с правилом DONE,
        // ошибка старта не должна откатывать связь или плодить сирот.
        try {
          await this.start(out.child.id);
        } catch (startErr) {
          this.logger.error(
            `Follow-up ${ruleId}: дочерняя кампания ${out.child.id} создана, но autoStart не удался: ${(startErr as Error).message}`,
          );
        }
      }
      return out.child;
    } catch (err) {
      // Транзакция уже откатила и claim, и campaign.create — сирот нет.
      await this.prisma.followUpRule
        .updateMany({
          where: { id: ruleId, status: 'PENDING' },
          data: {
            status: 'FAILED',
            lastError: (err as Error).message.slice(0, 500),
            executedAt: new Date(),
          },
        })
        .catch(() => undefined);
      this.logger.error(
        `Follow-up ${ruleId} не выполнен: ${(err as Error).message}`,
      );
      return null;
    }
  }

  /**
   * Один тик планировщика: запуск SCHEDULED-кампаний и материализация follow-up.
   * Вынесен в публичный метод, чтобы тестироваться без таймеров.
   */
  async tick(now = new Date()) {
    let started = 0;
    let followUps = 0;
    const due = await this.prisma.campaign.findMany({
      where: {
        status: 'SCHEDULED',
        scheduledAt: { lte: now },
        deletedAt: null,
      },
      select: { id: true },
    });
    for (const c of due) {
      try {
        // Атомарный claim: только один воркер переведёт SCHEDULED → RUNNING.
        const claimed = await this.prisma.campaign.updateMany({
          where: { id: c.id, status: 'SCHEDULED' },
          data: { status: 'DRAFT' },
        });
        if (claimed.count === 0) continue;
        await this.start(c.id);
        started++;
      } catch (err) {
        this.logger.error(
          `Не удалось запустить кампанию ${c.id}: ${(err as Error).message}`,
        );
        await this.prisma.campaign
          .updateMany({
            where: { id: c.id, status: 'DRAFT' },
            data: { status: 'SCHEDULED' },
          })
          .catch(() => undefined);
      }
    }
    const rules = await this.prisma.followUpRule.findMany({
      where: {
        status: 'PENDING',
        runAt: { lte: now },
        parentCampaign: { status: 'FINISHED' },
      },
      orderBy: { runAt: 'asc' },
      take: 50,
    });
    for (const rule of rules) {
      const child = await this.materializeFollowUp(rule.id);
      if (child) followUps++;
    }
    return { started, followUps };
  }

  private hasManualTargets(dto: {
    employeeIds?: string[];
    groupIds?: string[];
    segment?: unknown;
    random?: unknown;
  }): boolean {
    return !!(
      dto.employeeIds?.length ||
      dto.groupIds?.length ||
      dto.segment ||
      dto.random
    );
  }

  /**
   * Резолвер расширенной аудитории (ADR-0011): mode=all или include-группы
   * (с потомками) + include-пользователи, минус excluded-группы (с потомками)
   * и excluded-пользователи, минус чёрный список и неактивные сотрудники.
   */
  private async resolveAudience(audience: AudienceRule) {
    const allActive = await this.prisma.employee.findMany({
      where: { isActive: true },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        department: true,
        position: true,
      },
    });
    const byId = new Map(allActive.map((e) => [e.id, e]));

    let includedIds: Set<string>;
    if (audience.mode === 'all') {
      includedIds = new Set(allActive.map((e) => e.id));
    } else {
      includedIds = new Set(
        audience.includedUserIds.filter((id) => byId.has(id)),
      );
      if (audience.includedGroupIds.length) {
        const groupIds = await this.expandGroupHierarchy(
          audience.includedGroupIds,
        );
        const members = await this.prisma.employeeGroup.findMany({
          where: { groupId: { in: groupIds } },
          select: { employeeId: true },
        });
        for (const m of members) {
          if (byId.has(m.employeeId)) includedIds.add(m.employeeId);
        }
      }
    }
    const includedCount = includedIds.size;

    const excluded = new Set(audience.excludedUserIds);
    if (audience.excludedGroupIds.length) {
      const groupIds = await this.expandGroupHierarchy(
        audience.excludedGroupIds,
      );
      const members = await this.prisma.employeeGroup.findMany({
        where: { groupId: { in: groupIds } },
        select: { employeeId: true },
      });
      for (const m of members) excluded.add(m.employeeId);
    }
    for (const id of excluded) includedIds.delete(id);

    const afterExclusions = [...includedIds]
      .map((id) => byId.get(id))
      .filter((e): e is NonNullable<typeof e> => !!e);
    const blockedRows = afterExclusions.length
      ? await this.prisma.blocklistEntry.findMany({
          where: {
            email: { in: afterExclusions.map((e) => e.email.toLowerCase()) },
          },
          select: { email: true },
        })
      : [];
    const blockedSet = new Set(blockedRows.map((r) => r.email));
    const final = afterExclusions.filter(
      (e) => !blockedSet.has(e.email.toLowerCase()),
    );

    return {
      final,
      counts: {
        base: allActive.length,
        included: includedCount,
        excluded: includedCount - afterExclusions.length,
        blocked: afterExclusions.length - final.length,
        final: final.length,
      },
    };
  }

  async previewAudience(input: AudienceDto) {
    const audience = normalizeAudience(input);
    const { final, counts } = await this.resolveAudience(audience);
    return {
      audience,
      counts,
      total: final.length,
      rows: final.slice(0, 50),
    };
  }

  private async materializeAudience(
    campaignId: string,
    audience: AudienceRule,
    allowedDomains: string[] | null,
  ) {
    const { final } = await this.resolveAudience(audience);
    const eligible = allowedDomains?.length
      ? final.filter((e) =>
          allowedDomains.some((d) =>
            e.email.toLowerCase().endsWith(`@${d.toLowerCase()}`),
          ),
        )
      : final;
    await this.prisma.campaignTarget.deleteMany({ where: { campaignId } });
    if (eligible.length === 0) return { added: 0 };
    await this.prisma.campaignTarget.createMany({
      data: eligible.map((e) => ({
        campaignId,
        employeeId: e.id,
        sourceKind: 'audience',
      })),
      skipDuplicates: true,
    });
    return { added: eligible.length };
  }

  private async assertTemplateExists(id: string) {
    const t = await this.prisma.mailTemplate.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Почтовый шаблон не найден');
  }
  private async assertPageExists(id: string) {
    const p = await this.prisma.landingPage.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Учебная страница не найдена');
  }
  private async assertSmtpExists(id: string) {
    const s = await this.prisma.smtpConfig.findUnique({ where: { id } });
    if (!s) throw new NotFoundException('SMTP-подключение не найдено');
  }
  private async assertTrainingExists(id: string) {
    const c = await this.prisma.trainingCourse.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Обучающая страница не найдена');
  }
  private async assertWarningTemplateExists(id: string) {
    const t = await this.prisma.warningTemplate.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Шаблон предупреждения не найден');
  }
  private normalizeCourseUrl(value: string | null | undefined): string | null {
    if (value === undefined || value === null) return null;
    const raw = value.trim();
    if (!raw) return null;
    try {
      const url = new URL(raw);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new Error('protocol');
      }
      return url.toString();
    } catch {
      throw new BadRequestException(
        'trainingCourseUrl должен быть http(s) URL или пустым',
      );
    }
  }
}
