import {
  Injectable,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { readFile } from 'fs/promises';
import { join } from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import { SmtpConfigService } from '../smtp/smtp-config.service';
import { MjmlRenderService } from '../templates/mjml-render.service';
import { TrackingSignerService } from '../auth/tracking-signer.service';
import { QueueService } from '../queue/queue.service';
import {
  isInsideWindow,
  nextAllowedTime,
  normalizeSendWindowSafe,
  scheduleSendTimes,
} from './send-window';
import { rewriteTrackingLinks } from './link-rewriter';
import { SettingsService } from '../integrations/settings.service';

export const SEND_QUEUE = 'campaign-send-email';
export const NOTIFY_QUEUE = 'campaign-post-notify';
export const RETRY_LIMIT = 3;
/** pg-boss retryLimit = число повторов ПОСЛЕ первой попытки (итого RETRY_LIMIT попыток). */
export const QUEUE_RETRY_LIMIT = RETRY_LIMIT - 1;
const PAUSE_REDELAY_SECONDS = 60;
const DEFAULT_STALE_MINUTES = 10;
const NOTIFY_CLAIM_TTL_MS = 5 * 60 * 1000;
const NOTIFY_CLAIM_RECHECK_SECONDS = 60;

export interface SendJobData {
  campaignId: string;
  targetId: string;
}

/**
 * Durable-доставка (ADR-0005): EmailDispatch хранит состояние на получателя,
 * pg-boss — очередь/ретраи/задержки. Worker идемпотентен: SENT повторно не
 * отправляется, EMAIL_SENT пишется один раз, пауза/завершение кампании
 * реально останавливают отправку.
 */
@Injectable()
export class MailerQueueService implements OnModuleInit {
  private readonly logger = new Logger(MailerQueueService.name);
  /** Скользящее окно отправок по SMTP-профилю (per-SMTP throttling, ADR-0011). */
  private readonly smtpSlots = new Map<string, number[]>();

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly smtp: SmtpConfigService,
    private readonly mjml: MjmlRenderService,
    private readonly signer: TrackingSignerService,
    private readonly queue: QueueService,
    private readonly settings: SettingsService,
  ) {}

  async onModuleInit() {
    await this.queue.createQueue(SEND_QUEUE, {
      retryLimit: QUEUE_RETRY_LIMIT,
      retryBackoff: true,
    });
    await this.queue.work<SendJobData>(SEND_QUEUE, async ([job]) =>
      this.handleSend(job.data, job.retryCount ?? 0),
    );
    await this.queue.createQueue(NOTIFY_QUEUE, {
      retryLimit: RETRY_LIMIT,
      retryBackoff: true,
    });
    await this.queue.work<SendJobData>(NOTIFY_QUEUE, async ([job]) =>
      this.handlePostNotify(job.data, job.retryCount ?? 0),
    );
  }

  private jobOptions(
    singletonKey: string,
    startAfter?: number,
    retryLimit: number = RETRY_LIMIT,
  ) {
    return {
      retryLimit,
      retryBackoff: true,
      singletonKey,
      ...(startAfter !== undefined ? { startAfter } : {}),
    };
  }

  /**
   * Создаёт/обновляет EmailDispatch для целей кампании, помечает заблокированных
   * как SKIPPED и ставит задачи в очередь с учётом sendRateLimit.
   */
  async enqueueCampaign(campaignId: string) {
    const campaign = await this.prisma.campaign.findUnique({
      where: { id: campaignId },
      select: {
        id: true,
        sendRateLimit: true,
        sendWindow: true,
        smtpConfig: { select: { maxPerMinute: true } },
        targets: {
          select: {
            id: true,
            employee: { select: { email: true } },
          },
        },
      },
    });
    if (!campaign) return { enqueued: 0, skipped: 0 };

    const emails = campaign.targets
      .map((t) => t.employee?.email?.toLowerCase())
      .filter(Boolean) as string[];
    const blocked = await this.prisma.blocklistEntry
      .findMany({ where: { email: { in: emails } }, select: { email: true } })
      .then((rows) => new Set(rows.map((r) => r.email)))
      .catch(() => new Set<string>());

    // Диспатчи чанками по 5000 ключей IN (никогда не приближаемся к 32767).
    const allTargetIds = campaign.targets.map((t) => t.id);
    const selectDisp = { id: true, targetId: true, state: true };
    const fetchDispatches = async () => {
      const rows: Array<{ id: string; targetId: string; state: string }> = [];
      for (let i = 0; i < allTargetIds.length; i += 5000) {
        const part = await this.prisma.emailDispatch.findMany({
          where: { targetId: { in: allTargetIds.slice(i, i + 5000) } },
          select: selectDisp,
        });
        for (const r of part) rows.push(r);
      }
      return rows;
    };
    const existing = await fetchDispatches();
    const knownTargetIds = new Set(existing.map((d) => d.targetId));
    const missingData = campaign.targets
      .filter((t) => t.employee && !knownTargetIds.has(t.id))
      .map((t) => ({
        campaignId,
        targetId: t.id,
        state: 'PENDING' as const,
      }));
    for (let i = 0; i < missingData.length; i += 5000) {
      await this.prisma.emailDispatch.createMany({
        data: missingData.slice(i, i + 5000),
        skipDuplicates: true,
      });
    }
    const dispByTarget = new Map(
      (missingData.length ? await fetchDispatches() : existing).map((d) => [
        d.targetId,
        d,
      ]),
    );

    const pending: Array<{ targetId: string; dispatchId: string }> = [];
    const blockedIds: string[] = [];
    for (const target of campaign.targets) {
      if (!target.employee) continue;
      const d = dispByTarget.get(target.id);
      if (!d || d.state === 'SENT' || d.state === 'SKIPPED') continue;
      if (blocked.has(target.employee.email.toLowerCase())) {
        blockedIds.push(d.id);
        continue;
      }
      if (d.state === 'FAILED' || d.state === 'UNCERTAIN') continue;
      pending.push({ targetId: target.id, dispatchId: d.id });
    }

    let skipped = 0;
    for (let i = 0; i < blockedIds.length; i += 1000) {
      const res = await this.prisma.emailDispatch.updateMany({
        where: {
          id: { in: blockedIds.slice(i, i + 1000) },
          state: { notIn: ['SENT', 'SKIPPED'] },
        },
        data: { state: 'SKIPPED', outcome: 'SKIPPED', lastError: 'blocklist' },
      });
      skipped += res.count;
    }

    // Per-SMTP throttling и окно рассылки при первичной постановке (ADR-0011);
    // в воркере окно перепроверяется перед каждой отправкой.
    const smtpLimit = campaign.smtpConfig?.maxPerMinute ?? null;
    const effectiveRate = Math.max(
      1,
      Math.min(campaign.sendRateLimit, smtpLimit ?? Number.MAX_SAFE_INTEGER),
    );
    const window = normalizeSendWindowSafe(campaign.sendWindow);
    const now = new Date();
    const times = scheduleSendTimes({
      count: pending.length,
      startAt: now,
      ratePerMinute: effectiveRate,
      window,
    });

    let enqueued = 0;
    for (let i = 0; i < pending.length; i += 500) {
      const slice = pending.slice(i, i + 500);
      const ids = slice.map((p) => p.dispatchId);
      // Сначала QUEUED условно (не перезаписываем чужой SENT/SENDING), затем пачка задач.
      const upd = await this.prisma.emailDispatch.updateMany({
        where: { id: { in: ids }, state: { in: ['PENDING', 'QUEUED'] } },
        data: { state: 'QUEUED' },
      });
      if (upd.count === 0) continue;
      const jobs: Array<Record<string, unknown>> = [];
      for (let j = 0; j < slice.length; j++) {
        const p = slice[j];
        const startAfter = Math.max(
          0,
          Math.round((times[i + j].getTime() - now.getTime()) / 1000),
        );
        jobs.push({
          data: { campaignId, targetId: p.targetId } satisfies SendJobData,
          ...this.jobOptions(
            `dispatch-${p.dispatchId}`,
            startAfter,
            QUEUE_RETRY_LIMIT,
          ),
          singletonKey: `dispatch-${p.dispatchId}`,
        });
      }
      await this.enqueueBatch(SEND_QUEUE, jobs);
      enqueued += jobs.length;
    }
    return { enqueued, skipped };
  }

  /** Пакетная постановка в pg-boss (insert) с безопасным фолбэком для тестовых моков. */
  private async enqueueBatch(
    queueName: string,
    jobs: Array<Record<string, unknown>>,
  ) {
    if (jobs.length === 0) return;
    if (
      typeof (this.queue as unknown as { insert?: unknown }).insert ===
      'function'
    ) {
      await this.queue.insert(queueName, jobs);
    } else {
      for (const job of jobs) {
        const { data, ...opts } = job;
        await this.queue.send(queueName, data, opts);
      }
    }
  }

  /** Ручной повтор FAILED/UNCERTAIN диспатча (только для RUNNING-кампании). */
  async retryDispatch(campaignId: string, dispatchId: string) {
    const dispatch = await this.prisma.emailDispatch.findFirst({
      where: { id: dispatchId, campaignId },
      include: { campaign: true },
    });
    if (!dispatch) return { retried: false, reason: 'not_found' };
    if (dispatch.campaign.status !== 'RUNNING')
      return { retried: false, reason: 'campaign_not_running' };
    if (dispatch.state !== 'FAILED' && dispatch.state !== 'UNCERTAIN') {
      return { retried: false, reason: 'not_failed' };
    }
    // Атомарный захват FAILED/UNCERTAIN → QUEUED: джобу ставит только тот вызов,
    // который реально перевёл состояние (параллельные retry не дублируют письмо).
    try {
      await this.prisma.emailDispatch.update({
        where: {
          id: dispatch.id,
          state: { in: ['FAILED', 'UNCERTAIN'] },
        },
        data: {
          state: 'QUEUED',
          outcome: null,
          attemptCount: 0,
          lastError: null,
          claimedAt: null,
        },
      });
    } catch (err: any) {
      if (err?.code === 'P2025')
        return { retried: false, reason: 'not_failed' };
      throw err;
    }
    try {
      await this.enqueueRetryJob(campaignId, dispatch.targetId, dispatch.id);
    } catch {
      // Постановка в очередь не удалась — возвращаем прежнее терминальное состояние,
      // чтобы доставка не осталась висеть в QUEUED без единой задачи в pg-boss.
      await this.prisma.emailDispatch
        .updateMany({
          where: { id: dispatch.id, state: 'QUEUED' },
          data: {
            state: dispatch.state,
            outcome: dispatch.outcome,
            attemptCount: dispatch.attemptCount,
            lastError: dispatch.lastError,
            claimedAt: dispatch.claimedAt,
          },
        })
        .catch((revertErr: any) =>
          this.logger.error(
            `Не удалось вернуть dispatch ${dispatch.id} в ${dispatch.state} после сбоя очереди: ${String(revertErr?.message ?? revertErr)}`,
          ),
        );
      throw new ServiceUnavailableException(
        'Не удалось поставить повтор в очередь — состояние доставки не изменено',
      );
    }
    return { retried: true };
  }

  /** Ставит задачу повтора в очередь для уже переведённого в QUEUED диспатча. */
  async enqueueRetryJob(
    campaignId: string,
    targetId: string,
    dispatchId: string,
  ) {
    await this.queue.send(
      SEND_QUEUE,
      { campaignId, targetId } satisfies SendJobData,
      {
        retryLimit: QUEUE_RETRY_LIMIT,
        retryBackoff: true,
        singletonKey: `dispatch-${dispatchId}-retry-${Date.now()}`,
      },
    );
  }

  /** Останавливает незавершённые доставки (при finish/archive/delete). */
  async skipPendingDispatches(campaignId: string, reason: string) {
    await this.prisma.emailDispatch.updateMany({
      where: { campaignId, state: { in: ['PENDING', 'QUEUED', 'SENDING'] } },
      data: { state: 'SKIPPED', outcome: 'SKIPPED', lastError: reason },
    });
  }

  async handleSend(data: SendJobData, retryCount: number) {
    const target = await this.prisma.campaignTarget.findUnique({
      where: { id: data.targetId },
      include: {
        employee: true,
        campaign: {
          include: {
            template: { include: { attachments: true } },
            page: { include: { domain: true } },
          },
        },
      },
    });
    if (!target || !target.employee) return;

    const { campaign } = target;
    let dispatch = await this.prisma.emailDispatch.findUnique({
      where: { targetId: target.id },
    });
    if (!dispatch) {
      try {
        dispatch = await this.prisma.emailDispatch.create({
          data: {
            campaignId: campaign.id,
            targetId: target.id,
            state: 'PENDING',
          },
        });
      } catch (err: any) {
        if (err?.code !== 'P2002') throw err;
        dispatch = await this.prisma.emailDispatch.findUnique({
          where: { targetId: target.id },
        });
      }
      if (!dispatch) return;
    }
    // Терминальные статусы окончательны: повтор возможен только через явный
    // ручной retry, который сбрасывает dispatch в QUEUED (ADR-0016). Это
    // закрывает 4-ю отправку при исчерпании RETRY_LIMIT попыток.
    if (
      dispatch.state === 'SENT' ||
      dispatch.state === 'SKIPPED' ||
      dispatch.state === 'FAILED' ||
      dispatch.state === 'UNCERTAIN'
    ) {
      return;
    }
    if (dispatch.attemptCount >= RETRY_LIMIT) {
      await this.prisma.emailDispatch.update({
        where: { id: dispatch.id },
        data: {
          state: 'UNCERTAIN',
          outcome: 'UNKNOWN',
          lastError: 'retry_limit_reached',
        },
      });
      return;
    }

    // Пауза: не отправляем и не сжигаем попытку — переставляем задачу.
    if (campaign.status === 'PAUSED') {
      await this.queue.send(SEND_QUEUE, data, {
        ...this.jobOptions(
          `dispatch-${dispatch.id}-paused-${Date.now()}`,
          PAUSE_REDELAY_SECONDS,
          QUEUE_RETRY_LIMIT,
        ),
      });
      return;
    }
    if (
      campaign.deletedAt ||
      campaign.archivedAt ||
      campaign.status === 'FINISHED'
    ) {
      await this.prisma.emailDispatch.update({
        where: { id: dispatch.id },
        data: {
          state: 'SKIPPED',
          outcome: 'SKIPPED',
          lastError: campaign.deletedAt
            ? 'campaign_deleted'
            : campaign.archivedAt
              ? 'campaign_archived'
              : 'campaign_finished',
        },
      });
      return;
    }
    if (campaign.status !== 'RUNNING') {
      // Частичный сбой start() (откат в DRAFT) или временный DRAFT в tick():
      // НЕ сжигаем получателя в терминальный SKIPPED — откладываем задачу.
      await this.queue.send(SEND_QUEUE, data, {
        ...this.jobOptions(
          `dispatch-${dispatch.id}-inactive-${Date.now()}`,
          PAUSE_REDELAY_SECONDS,
          QUEUE_RETRY_LIMIT,
        ),
      });
      return;
    }

    // Окно рассылки проверяется в воркере (повторы/пауза/троттлинг тоже не должны уходить ночью).
    const sendWindow = normalizeSendWindowSafe(campaign.sendWindow);
    if (sendWindow) {
      const now = new Date();
      if (!isInsideWindow(now, sendWindow)) {
        const nextAt = nextAllowedTime(now, sendWindow);
        const delaySec = Math.max(
          60,
          Math.min(
            7 * 24 * 3600,
            Math.ceil((nextAt.getTime() - now.getTime()) / 1000),
          ),
        );
        await this.queue.send(SEND_QUEUE, data, {
          ...this.jobOptions(
            `dispatch-${dispatch.id}-window-${Date.now()}`,
            delaySec,
            QUEUE_RETRY_LIMIT,
          ),
        });
        return;
      }
    }

    const email = target.employee.email.toLowerCase();
    const blocked = await this.prisma.blocklistEntry
      .findUnique({ where: { email } })
      .catch(() => null);
    if (blocked) {
      await this.prisma.emailDispatch.update({
        where: { id: dispatch.id },
        data: { state: 'SKIPPED', outcome: 'SKIPPED', lastError: 'blocklist' },
      });
      return;
    }

    // Per-SMTP throttling в worker: не даём превысить лимит профиля даже при
    // параллельных кампаниях (в пределах инстанса); при превышении — откладываем задачу.
    const smtpProfile = await this.smtp
      .get(campaign.smtpConfigId)
      .catch(() => null);
    if (smtpProfile?.maxPerMinute) {
      const throttle = this.acquireSmtpSlot(
        campaign.smtpConfigId,
        smtpProfile.maxPerMinute,
      );
      if (!throttle.allowed) {
        await this.queue.send(SEND_QUEUE, data, {
          ...this.jobOptions(
            `dispatch-${dispatch.id}-throttle-${Date.now()}`,
            throttle.retryAfterSeconds,
            QUEUE_RETRY_LIMIT,
          ),
        });
        return;
      }
    }

    // Атомарный захват PENDING/QUEUED → SENDING одной условной командой UPDATE:
    // pg-boss singletonKey при стандартной политике очереди задачи не дедуплицирует,
    // поэтому от двойной отправки защищает только этот захват. Зависший SENDING
    // при падении воркера переводит в UNCERTAIN sweeper (reconcileStaleDispatches).
    const startedAt = new Date();
    let claimed: { attemptCount?: number } | null = null;
    try {
      claimed = await this.prisma.emailDispatch.update({
        where: { id: dispatch.id, state: { in: ['PENDING', 'QUEUED'] } },
        data: {
          state: 'SENDING',
          attemptCount: { increment: 1 },
          claimedAt: startedAt,
          lastError: null,
        },
      });
    } catch (err: any) {
      if (err?.code === 'P2025') return; // задача-дубль или доставку уже забрали
      throw err;
    }
    const attempt = claimed?.attemptCount ?? dispatch.attemptCount + 1;
    const attemptRow = await this.prisma.emailDispatchAttempt.create({
      data: {
        dispatchId: dispatch.id,
        attempt,
        outcome: 'ACTIVE',
        startedAt,
      },
    });

    try {
      const info = await this.sendWithFailover(campaign, target, retryCount);
      // Сначала фиксируем идемпотентное событие EMAIL_SENT, затем переводим
      // dispatch в SENT: наблюдатель, увидевший SENT, гарантированно видит и
      // событие (без гонки между двумя записями).
      const alreadySent = await this.prisma.campaignEvent.findFirst({
        where: {
          campaignId: campaign.id,
          targetId: target.id,
          type: 'EMAIL_SENT',
        },
      });
      if (!alreadySent) {
        await this.prisma.campaignEvent.create({
          data: {
            campaignId: campaign.id,
            targetId: target.id,
            type: 'EMAIL_SENT',
          },
        });
      }
      await this.updateClaimedDispatch(dispatch.id, {
        state: 'SENT',
        outcome: 'ACCEPTED',
        sentAt: new Date(),
        lastError: null,
        messageId: info?.messageId ?? null,
      });
      if (attemptRow?.id) {
        await this.prisma.emailDispatchAttempt
          .update({
            where: { id: attemptRow.id },
            data: {
              outcome: 'ACCEPTED',
              finishedAt: new Date(),
              error: null,
            },
          })
          .catch(() => undefined);
      }
    } catch (err: any) {
      const message = String(err?.message ?? err).slice(0, 500);
      const responseCode = Number(err?.responseCode);
      const permanent =
        Number.isInteger(responseCode) &&
        responseCode >= 500 &&
        responseCode < 600;
      const finalAttempt = attempt >= RETRY_LIMIT || permanent;
      const outcome =
        !permanent && /timeout|ETIMEDOUT|ECONNRESET|EPIPE/i.test(message)
          ? 'UNKNOWN'
          : 'NOT_ACCEPTED';
      if (attemptRow?.id) {
        await this.prisma.emailDispatchAttempt
          .update({
            where: { id: attemptRow.id },
            data: {
              outcome,
              finishedAt: new Date(),
              error: message,
            },
          })
          .catch(() => undefined);
      }
      await this.updateClaimedDispatch(dispatch.id, {
        state: finalAttempt
          ? outcome === 'UNKNOWN'
            ? 'UNCERTAIN'
            : 'FAILED'
          : 'QUEUED',
        outcome: finalAttempt ? outcome : null,
        lastError: message,
      });
      if (permanent) {
        // Постоянный отказ SMTP (5xx, например 550 invalid recipient): повторять и
        // ставить в pg-boss retry бессмысленно — сразу терминальный FAILED.
        return;
      }
      throw err;
    }
  }

  /** Обновляет доставку только из захваченного нами состояния SENDING. */
  private async updateClaimedDispatch(
    id: string,
    data: Record<string, unknown>,
  ) {
    try {
      await this.prisma.emailDispatch.update({
        where: { id, state: 'SENDING' },
        data,
      });
    } catch (err: any) {
      if (err?.code !== 'P2025') throw err;
    }
  }

  /**
   * Реконсиляция зависших SENDING (ADR-0016): если воркер/процесс упал после
   * claim и не завершил попытку, dispatch старше порога переводится в UNCERTAIN
   * с записью в историю и аудит. Автоматической переотправки нет — решение
   * принимает оператор (ручной retry/сверка).
   */
  async reconcileStaleDispatches(now = new Date()) {
    const configured = Number(
      this.config.get<string>(
        'DELIVERY_STALE_MINUTES',
        String(DEFAULT_STALE_MINUTES),
      ),
    );
    const minutes =
      Number.isFinite(configured) && configured > 0
        ? configured
        : DEFAULT_STALE_MINUTES;
    const cutoff = new Date(now.getTime() - minutes * 60_000);
    const stale = await this.prisma.emailDispatch.findMany({
      where: { state: 'SENDING', claimedAt: { lt: cutoff } },
      select: { id: true, campaignId: true },
      orderBy: { claimedAt: 'asc' },
      take: 200,
    });
    let reconciled = 0;
    for (const d of stale) {
      const res = await this.prisma.emailDispatch.updateMany({
        where: { id: d.id, state: 'SENDING' },
        data: {
          state: 'UNCERTAIN',
          outcome: 'UNKNOWN',
          lastError: 'stale_timeout',
        },
      });
      if (!res.count) continue;
      await this.prisma.emailDispatchAttempt.updateMany({
        where: { dispatchId: d.id, outcome: 'ACTIVE' },
        data: {
          outcome: 'UNKNOWN',
          error: 'stale_timeout',
          finishedAt: now,
        },
      });
      await this.prisma.auditLog
        .create({
          data: {
            userId: null,
            action: 'campaign.dispatch_reconciled',
            entityType: 'EmailDispatch',
            entityId: d.id,
            metadata: {
              campaignId: d.campaignId,
              outcome: 'stale_timeout',
              thresholdMinutes: minutes,
            },
          },
        })
        .catch(() => undefined);
      reconciled++;
    }
    return { reconciled };
  }

  /**
   * Пост-кампанийные уведомления (ADR-0015): ставит в очередь цели, которым
   * ещё не отправляли письмо (notifiedAt == null) и которые подходят под
   * аудиторию кампании (SUBMITTED — ввели данные; CLICKED — также кликнувшие).
   * Идемпотентно: повторный вызов не дублирует уже отправленные.
   */
  async enqueuePostCampaignNotifications(campaignId: string) {
    const campaign = await this.prisma.campaign.findUnique({
      where: { id: campaignId },
      include: {
        targets: {
          include: { events: { select: { type: true } } },
        },
      },
    });
    if (!campaign || campaign.status !== 'FINISHED' || campaign.deletedAt) {
      return { queued: 0, total: 0 };
    }
    const audience = campaign.postCampaignAudience || 'SUBMITTED';
    const eligible = campaign.targets.filter((t) => {
      if (t.notifiedAt || !t.employeeId) return false;
      if (audience === 'CLICKED') {
        return t.events.some(
          (e) => e.type === 'FORM_SUBMITTED' || e.type === 'LINK_CLICKED',
        );
      }
      return t.events.some((e) => e.type === 'FORM_SUBMITTED');
    });
    if (eligible.length === 0) {
      return { queued: 0, total: campaign.targets.length };
    }
    await this.prisma.campaign.update({
      where: { id: campaignId },
      data: { notificationsSentAt: campaign.notificationsSentAt ?? new Date() },
    });
    for (let i = 0; i < eligible.length; i += 500) {
      const jobs = eligible.slice(i, i + 500).map((target) => ({
        data: {
          campaignId,
          targetId: target.id,
        } satisfies SendJobData,
        ...this.jobOptions(`notify-${target.id}`),
        singletonKey: `notify-${target.id}`,
      }));
      await this.enqueueBatch(NOTIFY_QUEUE, jobs);
    }
    return { queued: eligible.length, total: campaign.targets.length };
  }

  async handlePostNotify(data: SendJobData, retryCount: number) {
    void retryCount;
    const target = await this.prisma.campaignTarget.findUnique({
      where: { id: data.targetId },
      include: {
        employee: true,
        campaign: true,
      },
    });
    if (!target || !target.employee || target.notifiedAt) return;
    const campaign = target.campaign;
    if (
      campaign.id !== data.campaignId ||
      campaign.status !== 'FINISHED' ||
      campaign.deletedAt
    ) {
      return;
    }
    const smtpProfile = await this.smtp
      .get(campaign.smtpConfigId)
      .catch(() => null);
    if (smtpProfile?.maxPerMinute) {
      const throttle = this.acquireSmtpSlot(
        campaign.smtpConfigId,
        smtpProfile.maxPerMinute,
      );
      if (!throttle.allowed) {
        await this.queue.send(
          NOTIFY_QUEUE,
          data,
          this.jobOptions(
            `notify-${target.id}-throttle-${Date.now()}`,
            throttle.retryAfterSeconds,
          ),
        );
        return;
      }
    }

    // Аренда захвата notifyClaimedAt (TTL 5 мин) отделена от факта отправки notifiedAt:
    // - параллельная задача не отправляет то же письмо одновременно (singletonKey в
    //   pg-boss v12 при стандартной политике очереди задачи не дедуплицирует);
    // - сбой записи события в БД ПОСЛЕ принятого SMTP не сбрасывает аренду и не
    //   вызывает повторную отправку уже принятого письма;
    // - при падении воркера до SMTP аренда истекает через TTL, и отложенная проверка
    //   подхватывает отправку (не остаётся потерянной навсегда).
    const claimedAt = new Date();
    const leaseCutoff = new Date(claimedAt.getTime() - NOTIFY_CLAIM_TTL_MS);
    const claim = await this.prisma.campaignTarget.updateMany({
      where: {
        id: target.id,
        notifiedAt: null,
        OR: [
          { notifyClaimedAt: null },
          { notifyClaimedAt: { lt: leaseCutoff } },
        ],
      },
      data: { notifyClaimedAt: claimedAt },
    });
    if (claim.count !== 1) {
      await this.queue.send(
        NOTIFY_QUEUE,
        data,
        this.jobOptions(
          `notify-${target.id}-recheck-${Date.now()}`,
          NOTIFY_CLAIM_RECHECK_SECONDS,
          1,
        ),
      );
      return;
    }

    let prepared: {
      transport: { sendMail: (opts: any) => Promise<any> };
      fromAddress: string;
      subject: string;
      html: string;
    };
    try {
      prepared = await this.preparePostNotificationMail(target, campaign);
    } catch (err) {
      await this.releaseNotifyClaim(target.id);
      throw err;
    }

    try {
      await prepared.transport.sendMail({
        from: prepared.fromAddress,
        to: target.employee.email,
        subject: prepared.subject,
        html: prepared.html,
      });
    } catch (err) {
      await this.releaseNotifyClaim(target.id);
      throw err;
    }

    // SMTP принял письмо: notifiedAt и NOTIFICATION_SENT фиксируются одной транзакцией.
    // Если сама запись в БД сейчас недоступна — задачу НЕ проваливаем в pg-boss retry
    // (это переслало бы уже принятое письмо); аренда продолжает удерживать повтор до TTL.
    try {
      await this.prisma.$transaction(async (tx: any) => {
        await tx.campaignTarget.update({
          where: { id: target.id },
          data: { notifiedAt: new Date(), notifyClaimedAt: null },
        });
        const already = await tx.campaignEvent.findFirst({
          where: {
            campaignId: campaign.id,
            targetId: target.id,
            type: 'NOTIFICATION_SENT',
          },
        });
        if (!already) {
          await tx.campaignEvent.create({
            data: {
              campaignId: campaign.id,
              targetId: target.id,
              type: 'NOTIFICATION_SENT',
            },
          });
        }
      });
    } catch (dbErr: any) {
      this.logger.error(
        `SMTP принял пост-уведомление цели ${target.id}, но запись notifiedAt/события не удалась (автоповтор не ставится, чтобы не дублировать письмо): ${String(dbErr?.message ?? dbErr)}`,
      );
      return;
    }
    await this.prisma.auditLog
      .create({
        data: {
          userId: null,
          action: 'campaign.notification_sent',
          entityType: 'CampaignTarget',
          entityId: target.id,
          metadata: {
            campaignId: campaign.id,
            email: target.employee.email,
            subject: prepared.subject,
          },
        },
      })
      .catch(() => undefined);
  }

  private async releaseNotifyClaim(targetId: string) {
    await this.prisma.campaignTarget
      .updateMany({
        where: { id: targetId, notifiedAt: null },
        data: { notifyClaimedAt: null },
      })
      .catch(() => undefined);
  }

  private async preparePostNotificationMail(target: any, campaign: any) {
    const [settings, training, branding] = await Promise.all([
      this.settings.getPostCampaignNotification(),
      this.settings.getTraining(),
      this.settings.getBranding(),
    ]);
    const courseUrl = safeHttpUrl(
      campaign.trainingCourseUrl || training.courseUrl,
    );
    const esc = (v: string) =>
      v
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    const courseButton = courseUrl
      ? `<a href="${esc(courseUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 22px;border-radius:8px;background:${/^#[0-9a-fA-F]{6}$/.test(branding.primaryColor) ? branding.primaryColor : '#2563eb'};color:#ffffff;font-weight:600;text-decoration:none">Пройти курс обучения</a>`
      : '';
    const vars: Record<string, string> = {
      firstName: target.employee.firstName ?? '',
      lastName: target.employee.lastName ?? '',
      campaignName: campaign.name,
      trainingCourseUrl: courseUrl ?? '',
      courseButton,
    };
    const render = (tpl: string, htmlEscape: boolean) =>
      tpl.replace(/\{\{(\w+)\}\}/g, (_m, key: string) => {
        const value = vars[key] ?? '';
        // courseButton — заранее безопасный HTML (URL экранирован при сборке).
        if (htmlEscape) return key === 'courseButton' ? value : esc(value);
        return value;
      });
    const subject = render(settings.subject, false)
      .replace(/[\r\n]+/g, ' ')
      .slice(0, 300);
    let body = render(settings.bodyHtml, true);
    if (
      courseUrl &&
      !settings.bodyHtml.includes('{{courseButton}}') &&
      !body.includes(courseUrl)
    ) {
      body += `<p>${courseButton}</p>`;
    }
    const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${esc(subject)}</title></head><body style="margin:0;background:#f3f4f6;font-family:system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#111827"><div style="max-width:640px;margin:24px auto;background:#ffffff;border-radius:14px;padding:28px 32px"><p style="font-size:13px;color:#6b7280;margin:0 0 16px">${esc(branding.title)} · учебная проверка бдительности</p>${body}</div></body></html>`;
    const transport = await this.smtp.getTransportForCampaign(
      campaign.smtpConfigId,
    );
    const smtpConfig = await this.smtp.get(campaign.smtpConfigId);
    return {
      transport,
      fromAddress: smtpConfig.fromAddress,
      subject,
      html,
    };
  }

  private acquireSmtpSlot(
    smtpId: string,
    maxPerMinute: number,
  ): { allowed: boolean; retryAfterSeconds: number } {
    const now = Date.now();
    const hits = (this.smtpSlots.get(smtpId) ?? []).filter(
      (t) => now - t < 60_000,
    );
    if (hits.length >= maxPerMinute) {
      const waitMs = Math.max(1_000, hits[0] + 60_000 - now);
      this.smtpSlots.set(smtpId, hits);
      return { allowed: false, retryAfterSeconds: Math.ceil(waitMs / 1000) };
    }
    hits.push(now);
    this.smtpSlots.set(smtpId, hits);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  private async sendWithFailover(
    campaign: any,
    target: any,
    retryCount: number,
  ) {
    try {
      return await this.sendVia(campaign.smtpConfigId, target, campaign);
    } catch (primaryErr: any) {
      const msg = String(primaryErr?.message ?? '');
      const rc = Number(primaryErr?.responseCode);
      if (
        /timeout|ETIMEDOUT|ECONNRESET|EPIPE/i.test(msg) ||
        (Number.isInteger(rc) && rc >= 500 && rc < 600)
      ) {
        // Таймаут/обрыв — письмо могло быть принято (failover дал бы дубль);
        // 5xx — постоянный отказ (повторять через другой SMTP бессмысленно).
        throw primaryErr;
      }
      if (retryCount < RETRY_LIMIT - 1) {
        this.logger.error(
          `Не удалось отправить письмо цели ${target.id} через SMTP ${campaign.smtpConfigId} (попытка ${retryCount + 1}): ${primaryErr.message}`,
        );
        throw primaryErr;
      }
      const fallbackIds = await this.smtp.listIdsExcept(campaign.smtpConfigId);
      for (const fallbackId of fallbackIds) {
        try {
          const info = await this.sendVia(fallbackId, target, campaign);
          this.logger.warn(
            `Письмо цели ${target.id} отправлено через резервный SMTP ${fallbackId} — основной (${campaign.smtpConfigId}) не ответил: ${primaryErr.message}`,
          );
          return info;
        } catch {
          // пробуем следующий резервный SMTP
        }
      }
      const scope =
        fallbackIds.length > 0
          ? `основной SMTP и ${fallbackIds.length} резервных исчерпаны`
          : 'резервных SMTP нет';
      this.logger.error(
        `Не удалось отправить письмо цели ${target.id} — ${scope} (последняя ошибка: ${primaryErr.message})`,
      );
      throw primaryErr;
    }
  }

  /** Рендерит письмо с персонализацией цели и отправляет через указанный SMTP. */
  private async sendVia(smtpConfigId: string, target: any, campaign: any) {
    const transport = await this.smtp.getTransportForCampaign(smtpConfigId);
    const customFieldsRaw =
      typeof target.employee.customFields === 'object' &&
      target.employee.customFields !== null
        ? (target.employee.customFields as Record<string, unknown>)
        : {};
    const customFields = Object.fromEntries(
      Object.entries(customFieldsRaw).map(([key, value]) => [
        key,
        String(value ?? ''),
      ]),
    );
    const data: Record<string, string> = {
      ...customFields,
      firstName: target.employee.firstName ?? '',
      lastName: target.employee.lastName ?? '',
      department: target.employee.department ?? '',
      position: target.employee.position ?? '',
      email: target.employee.email ?? '',
    };
    const { html } = await this.mjml.renderWithData(
      campaign.template.mjmlSource,
      data,
    );
    const subject = this.mjml.renderPlain(campaign.template.subject, data);
    const smtpConfig = await this.smtp.get(smtpConfigId);

    const publicBaseUrl = this.config
      .get<string>('PUBLIC_BASE_URL', '')
      .replace(/\/$/, '');
    const page = campaign.page;
    const landingBaseUrl = page?.domain
      ? `https://${page.domain.hostname}`
      : publicBaseUrl;
    const signedToken = this.signer.signToken(target.trackingToken);
    const landingUrl = `${landingBaseUrl}/lp/${page.slug}?token=${encodeURIComponent(signedToken)}`;
    const pixelUrl = `${publicBaseUrl}/t/pixel.gif?token=${encodeURIComponent(signedToken)}`;
    const reportUrl = `${publicBaseUrl}/t/report?token=${encodeURIComponent(signedToken)}`;
    const htmlWithTracking = rewriteTrackingLinks(
      html
        .replace(/\{\{landingPageUrl\}\}/g, landingUrl)
        .replace(/\{\{reportPhishingUrl\}\}/g, reportUrl)
        .replace(
          /<\/body>/i,
          `<img src="${pixelUrl}" width="1" height="1" alt="" style="display:none" /></body>`,
        ),
      {
        signedToken,
        rawToken: target.trackingToken,
        publicBaseUrl,
        signRedirect: (rawToken, url) =>
          this.signer.signRedirect(rawToken, url),
      },
    );

    const storageRoot = this.config.get<string>(
      'STORAGE_ROOT',
      '/data/storage',
    );
    const attachments = [];
    for (const att of campaign.template.attachments ?? []) {
      const content = await readFile(join(storageRoot, att.storagePath));
      attachments.push({
        filename: this.mjml.renderPlain(att.name, data),
        content,
        contentType: att.mime,
      });
    }

    return transport.sendMail({
      from: smtpConfig.fromAddress,
      to: target.employee.email,
      subject,
      html: htmlWithTracking,
      ...(attachments.length > 0 ? { attachments } : {}),
    });
  }
}

function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}
