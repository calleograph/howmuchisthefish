import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { readFile } from 'fs/promises';
import { join } from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import { SmtpConfigService } from '../smtp/smtp-config.service';
import { MjmlRenderService } from '../templates/mjml-render.service';
import { TrackingSignerService } from '../auth/tracking-signer.service';
import { QueueService } from '../queue/queue.service';
import { normalizeSendWindowSafe, scheduleSendTimes } from './send-window';

export const SEND_QUEUE = 'campaign-send-email';
export const RETRY_LIMIT = 3;
const PAUSE_REDELAY_SECONDS = 60;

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
  ) {}

  async onModuleInit() {
    await this.queue.createQueue(SEND_QUEUE, {
      retryLimit: RETRY_LIMIT,
      retryBackoff: true,
    });
    await this.queue.work<SendJobData>(SEND_QUEUE, async ([job]) =>
      this.handleSend(job.data, job.retryCount ?? 0),
    );
  }

  private jobOptions(singletonKey: string, startAfter?: number) {
    return {
      retryLimit: RETRY_LIMIT,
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
      include: {
        targets: { include: { employee: true } },
        smtpConfig: { select: { maxPerMinute: true } },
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

    const pending: Array<{ target: any; dispatch: any }> = [];
    let skipped = 0;
    for (const target of campaign.targets) {
      if (!target.employee) continue;
      const dispatch = await this.prisma.emailDispatch.upsert({
        where: { targetId: target.id },
        create: { campaignId, targetId: target.id, state: 'PENDING' },
        update: {},
      });
      if (dispatch.state === 'SENT' || dispatch.state === 'SKIPPED') continue;
      if (blocked.has(target.employee.email.toLowerCase())) {
        await this.prisma.emailDispatch.update({
          where: { id: dispatch.id },
          data: {
            state: 'SKIPPED',
            outcome: 'SKIPPED',
            lastError: 'blocklist',
          },
        });
        skipped++;
        continue;
      }
      if (dispatch.state === 'FAILED' || dispatch.state === 'UNCERTAIN')
        continue;
      pending.push({ target, dispatch });
    }

    // Per-SMTP throttling: эффективная скорость = min(кампания, лимит SMTP-профиля),
    // плюс окна рассылки по дням/времени/часовому поясу (ADR-0011).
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
    for (let i = 0; i < pending.length; i++) {
      const { target, dispatch } = pending[i];
      const startAfter = Math.max(
        0,
        Math.round((times[i].getTime() - now.getTime()) / 1000),
      );
      const jobData: SendJobData = { campaignId, targetId: target.id };
      await this.queue.send(SEND_QUEUE, jobData, {
        ...this.jobOptions(`dispatch-${dispatch.id}`, startAfter),
        singletonKey: `dispatch-${dispatch.id}`,
      });
      await this.prisma.emailDispatch.update({
        where: { id: dispatch.id },
        data: { state: 'QUEUED' },
      });
      enqueued++;
    }
    return { enqueued, skipped };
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
    await this.prisma.emailDispatch.update({
      where: { id: dispatch.id },
      data: {
        state: 'QUEUED',
        outcome: null,
        attemptCount: 0,
        lastError: null,
      },
    });
    await this.queue.send(
      SEND_QUEUE,
      { campaignId, targetId: dispatch.targetId } satisfies SendJobData,
      {
        retryLimit: RETRY_LIMIT,
        retryBackoff: true,
        singletonKey: `dispatch-${dispatch.id}-retry-${Date.now()}`,
      },
    );
    return { retried: true };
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
      dispatch = await this.prisma.emailDispatch.create({
        data: {
          campaignId: campaign.id,
          targetId: target.id,
          state: 'PENDING',
        },
      });
    }
    if (dispatch.state === 'SENT' || dispatch.state === 'SKIPPED') return;

    // Пауза: не отправляем и не сжигаем попытку — переставляем задачу.
    if (campaign.status === 'PAUSED') {
      await this.queue.send(SEND_QUEUE, data, {
        ...this.jobOptions(
          `dispatch-${dispatch.id}-paused-${Date.now()}`,
          PAUSE_REDELAY_SECONDS,
        ),
      });
      return;
    }
    if (
      campaign.status !== 'RUNNING' ||
      campaign.deletedAt ||
      campaign.archivedAt
    ) {
      await this.prisma.emailDispatch.update({
        where: { id: dispatch.id },
        data: {
          state: 'SKIPPED',
          outcome: 'SKIPPED',
          lastError: `campaign_${campaign.status.toLowerCase()}`,
        },
      });
      return;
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
          ),
        });
        return;
      }
    }

    const attempt = dispatch.attemptCount + 1;
    await this.prisma.emailDispatch.update({
      where: { id: dispatch.id },
      data: {
        state: 'SENDING',
        attemptCount: attempt,
        claimedAt: new Date(),
        lastError: null,
      },
    });

    try {
      const info = await this.sendWithFailover(campaign, target, retryCount);
      await this.prisma.emailDispatch.update({
        where: { id: dispatch.id },
        data: {
          state: 'SENT',
          outcome: 'ACCEPTED',
          sentAt: new Date(),
          lastError: null,
          messageId: info?.messageId ?? null,
        },
      });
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
    } catch (err: any) {
      const message = String(err?.message ?? err).slice(0, 500);
      const finalAttempt = attempt >= RETRY_LIMIT;
      const outcome = /timeout|ETIMEDOUT|ECONNRESET|EPIPE/i.test(message)
        ? 'UNKNOWN'
        : 'NOT_ACCEPTED';
      await this.prisma.emailDispatch.update({
        where: { id: dispatch.id },
        data: {
          state: finalAttempt
            ? outcome === 'UNKNOWN'
              ? 'UNCERTAIN'
              : 'FAILED'
            : 'QUEUED',
          outcome: finalAttempt ? outcome : null,
          lastError: message,
        },
      });
      throw err;
    }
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
    const htmlWithTracking = html
      .replace(/\{\{landingPageUrl\}\}/g, landingUrl)
      .replace(/\{\{reportPhishingUrl\}\}/g, reportUrl)
      .replace(
        /<\/body>/i,
        `<img src="${pixelUrl}" width="1" height="1" alt="" style="display:none" /></body>`,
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
