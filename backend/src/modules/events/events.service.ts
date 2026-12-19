import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { CryptoService } from '../crypto/crypto.service';
import { TrackingSignerService } from '../auth/tracking-signer.service';
import { Principal } from '../auth/permissions';
import { WebhooksService } from '../integrations/webhooks.service';
import { isLikelyAutomatedScanner } from './bot-detection';

export type TrackableEventType =
  | 'email_opened'
  | 'link_clicked'
  | 'form_submitted'
  | 'reported_phishing'
  | 'course_viewed';

const TYPE_MAP: Record<
  TrackableEventType,
  | 'EMAIL_OPENED'
  | 'LINK_CLICKED'
  | 'FORM_SUBMITTED'
  | 'REPORTED_PHISHING'
  | 'COURSE_VIEWED'
> = {
  email_opened: 'EMAIL_OPENED',
  link_clicked: 'LINK_CLICKED',
  form_submitted: 'FORM_SUBMITTED',
  reported_phishing: 'REPORTED_PHISHING',
  course_viewed: 'COURSE_VIEWED',
};

const DEDUP_ONCE: TrackableEventType[] = [
  'email_opened',
  'link_clicked',
  'course_viewed',
];
const FORM_DEDUP_WINDOW_MS = 30_000;
const ALLOWED_CAMPAIGN_STATUSES = new Set(['RUNNING', 'PAUSED', 'FINISHED']);
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_PER_TOKEN = 120;

export interface PostAction {
  trigger?: 'click' | 'submit' | 'any';
  type: 'redirect' | 'training' | 'blocklist' | 'tag';
  url?: string;
  courseId?: string;
  tag?: string;
}

export function parsePostActions(value: unknown): PostAction[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is PostAction =>
      !!item &&
      typeof item === 'object' &&
      typeof (item as PostAction).type === 'string',
  );
}

function safeRedirectUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

export interface RecordedEventResult {
  recorded: boolean;
  duplicate?: boolean;
  redirectUrl?: string;
}

@Injectable()
export class EventsService {
  private readonly logger = new Logger(EventsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly signer: TrackingSignerService,
    private readonly config: ConfigService,
    private readonly webhooks: WebhooksService,
  ) {}

  /**
   * Rate limit по токену (цели) на базе campaign_events: работает при
   * нескольких инстансах и переживает рестарт (ADR-0011). Индекс
   * (targetId, createdAt) делает подсчёт дешёвым.
   */
  private async checkRateLimit(targetId: string) {
    const since = new Date(Date.now() - RATE_WINDOW_MS);
    const count = await this.prisma.campaignEvent.count({
      where: { targetId, createdAt: { gte: since } },
    });
    if (count >= RATE_MAX_PER_TOKEN) {
      throw new HttpException(
        'Слишком много запросов',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private async loadTarget(rawToken: string) {
    return this.prisma.campaignTarget.findUnique({
      where: { trackingToken: rawToken },
      include: { campaign: true, employee: true },
    });
  }

  /** Проверяет подпись токена и возвращает цель (или null). */
  async resolveTarget(signedToken: string | undefined | null) {
    const rawToken = this.signer.verifySignedToken(signedToken);
    if (!rawToken) return null;
    const target = await this.loadTarget(rawToken);
    if (!target) return null;
    return { target, rawToken };
  }

  async targetExists(signedToken: string | undefined | null): Promise<boolean> {
    return !!(await this.resolveTarget(signedToken));
  }

  async createNonceForSignedToken(signedToken: string): Promise<string | null> {
    const rawToken = this.signer.verifySignedToken(signedToken);
    if (!rawToken) return null;
    return this.signer.createNonce(rawToken);
  }

  private triggerMatches(
    action: PostAction,
    type: TrackableEventType,
  ): boolean {
    if (type !== 'link_clicked' && type !== 'form_submitted') return false;
    const expected = type === 'link_clicked' ? 'click' : 'submit';
    return (
      !action.trigger || action.trigger === 'any' || action.trigger === expected
    );
  }

  /**
   * Применяет post-actions кампании. Побочные эффекты (blocklist/tag) — только
   * при первом событии; redirectUrl вычисляется всегда (клик по ссылке должен
   * перенаправлять пользователя даже при дедупликации события).
   */
  private async applyPostActions(
    campaign: {
      id: string;
      postActions: unknown;
      trainingCourseId: string | null;
    },
    target: {
      employeeId: string | null;
      employee: { id: string; email: string; tags: string[] } | null;
    },
    type: TrackableEventType,
    signedToken: string,
    applySideEffects: boolean,
  ): Promise<string | undefined> {
    const actions = parsePostActions(campaign.postActions).filter((a) =>
      this.triggerMatches(a, type),
    );
    let redirectUrl: string | undefined;
    const publicBase = (
      this.config.get<string>('PUBLIC_BASE_URL') ?? ''
    ).replace(/\/$/, '');

    for (const action of actions) {
      if (action.type === 'redirect') {
        redirectUrl ??= safeRedirectUrl(action.url);
      } else if (action.type === 'training') {
        const courseParam = action.courseId || campaign.trainingCourseId;
        const base = publicBase || '';
        redirectUrl ??= `${base}/q/${encodeURIComponent(signedToken)}${courseParam ? `?course=${encodeURIComponent(courseParam)}` : ''}`;
      } else if (
        action.type === 'blocklist' &&
        applySideEffects &&
        target.employee
      ) {
        const email = target.employee.email.toLowerCase();
        await this.prisma.blocklistEntry.upsert({
          where: { email },
          create: { email, reason: 'post-action:blocklist' },
          update: {},
        });
      } else if (
        action.type === 'tag' &&
        applySideEffects &&
        target.employee &&
        action.tag
      ) {
        const tag = action.tag.trim().slice(0, 60);
        if (tag && !target.employee.tags.includes(tag)) {
          await this.prisma.employee.update({
            where: { id: target.employee.id },
            data: { tags: { push: tag } },
          });
        }
      }
    }
    return redirectUrl;
  }

  private emitWebhook(
    type: TrackableEventType,
    payload: Record<string, unknown>,
  ) {
    const eventName: Partial<Record<TrackableEventType, string>> = {
      email_opened: 'event.opened',
      link_clicked: 'event.clicked',
      form_submitted: 'event.submitted',
      reported_phishing: 'event.reported',
    };
    const event = eventName[type];
    if (event) void this.webhooks.emit(event, payload).catch(() => undefined);
  }

  /**
   * Регистрирует событие по ПОДПИСАННОМУ токену цели. Дедупликация:
   * email_opened/link_clicked/course_viewed — один раз на цель;
   * form_submitted — окно 30 секунд.
   */
  async record(params: {
    signedToken: string;
    type: TrackableEventType;
    nonce?: string | null;
    /** Внутренний доверенный вызов (например, /t/redirect уже проверил HMAC цели). */
    skipNonceCheck?: boolean;
    userAgent?: string | null;
    ipAddress?: string | null;
  }): Promise<RecordedEventResult> {
    const rawToken = this.signer.verifySignedToken(params.signedToken);
    if (!rawToken) return { recorded: false };
    // link_clicked/form_submitted с публичной страницы требуют валидный nonce
    // (подпись, срок и привязка к токену цели); pixel/report/course_viewed — без nonce.
    if (
      !params.skipNonceCheck &&
      (params.type === 'link_clicked' || params.type === 'form_submitted')
    ) {
      if (!this.signer.verifyNonce(params.nonce, rawToken)) {
        throw new BadRequestException(
          'Недействительный или просроченный nonce',
        );
      }
    }

    const target = await this.loadTarget(rawToken);
    if (!target || !target.employee) return { recorded: false };
    await this.checkRateLimit(target.id);
    const campaign = target.campaign;
    if (
      campaign.deletedAt ||
      campaign.archivedAt ||
      !ALLOWED_CAMPAIGN_STATUSES.has(campaign.status)
    ) {
      return { recorded: false };
    }

    const eventType = TYPE_MAP[params.type];
    const existing = await this.findDuplicate(
      target.id,
      params.type,
      eventType,
    );
    if (existing) {
      const redirectUrl = await this.applyPostActions(
        campaign,
        target,
        params.type,
        params.signedToken,
        false,
      );
      return { recorded: false, duplicate: true, redirectUrl };
    }

    await this.prisma.campaignEvent.create({
      data: {
        campaignId: campaign.id,
        targetId: target.id,
        type: eventType,
        isSuspiciousAutomated: isLikelyAutomatedScanner(params.userAgent),
        userAgent: params.userAgent ?? null,
        ipAddress: params.ipAddress ?? null,
      },
    });

    const redirectUrl = await this.applyPostActions(
      campaign,
      target,
      params.type,
      params.signedToken,
      true,
    );
    this.emitWebhook(params.type, {
      campaignId: campaign.id,
      campaignName: campaign.name,
      targetId: target.id,
      employeeId: target.employee.id,
      email: target.employee.email,
      occurredAt: new Date().toISOString(),
    });
    return { recorded: true, redirectUrl };
  }

  private async findDuplicate(
    targetId: string,
    type: TrackableEventType,
    eventType: string,
  ) {
    if (DEDUP_ONCE.includes(type)) {
      return this.prisma.campaignEvent.findFirst({
        where: { targetId, type: eventType as never },
      });
    }
    if (type === 'form_submitted') {
      return this.prisma.campaignEvent.findFirst({
        where: {
          targetId,
          type: eventType as never,
          createdAt: { gte: new Date(Date.now() - FORM_DEDUP_WINDOW_MS) },
        },
      });
    }
    return null;
  }

  /**
   * Захват формы: обязателен одноразовый nonce (подписан, TTL 30 мин, jti
   * гасится в used_submit_nonces). Значения сохраняются только при
   * LandingPage.capturesCredentials=true и наличии CREDENTIAL_ENCRYPTION_KEY;
   * иначе фиксируется только факт отправки.
   */
  async recordCredentials(params: {
    signedToken: string;
    nonce: string;
    fields: { name: string; value: string }[];
    userAgent?: string | null;
    ipAddress?: string | null;
  }): Promise<RecordedEventResult & { captured?: number }> {
    const rawToken = this.signer.verifySignedToken(params.signedToken);
    if (!rawToken) return { recorded: false };
    const nonce = this.signer.verifyNonce(params.nonce, rawToken);
    if (!nonce)
      throw new BadRequestException(
        'Недействительный или просроченный токен формы',
      );

    const target = await this.loadTarget(rawToken);
    if (!target || !target.employee) return { recorded: false };
    await this.checkRateLimit(target.id);

    try {
      await this.prisma.usedSubmitNonce.create({
        data: { jti: nonce.jti, expiresAt: new Date(nonce.exp * 1000) },
      });
    } catch (err: any) {
      if (err?.code === 'P2002')
        throw new ConflictException('Форма уже отправлена');
      throw err;
    }

    const campaign = target.campaign;
    if (
      campaign.deletedAt ||
      campaign.archivedAt ||
      !ALLOWED_CAMPAIGN_STATUSES.has(campaign.status)
    ) {
      return { recorded: false };
    }

    const duplicate = await this.findDuplicate(
      target.id,
      'form_submitted',
      'FORM_SUBMITTED',
    );
    if (duplicate) {
      const redirectUrl = await this.applyPostActions(
        campaign,
        target,
        'form_submitted',
        params.signedToken,
        false,
      );
      return { recorded: false, duplicate: true, redirectUrl, captured: 0 };
    }

    const page = await this.prisma.landingPage.findUnique({
      where: { id: campaign.pageId },
    });
    const captureEnabled =
      !!page?.capturesCredentials && this.crypto.hasCredentialKey();

    const event = await this.prisma.campaignEvent.create({
      data: {
        campaignId: campaign.id,
        targetId: target.id,
        type: 'FORM_SUBMITTED',
        isSuspiciousAutomated: isLikelyAutomatedScanner(params.userAgent),
        userAgent: params.userAgent ?? null,
        ipAddress: params.ipAddress ?? null,
      },
    });

    let captured = 0;
    const seenHashes = new Set<string>();
    if (captureEnabled) {
      for (const field of params.fields.slice(0, 50)) {
        if (!field.value || field.value === '<redacted>') continue;
        const hash = this.crypto.hashCredentialValue(field.value);
        if (seenHashes.has(hash)) continue;
        seenHashes.add(hash);
        await this.prisma.capturedCredential.create({
          data: {
            eventId: event.id,
            fieldName: field.name.slice(0, 200),
            valueEnc: this.crypto.encryptCredential(field.value),
            valueHash: hash,
          },
        });
        captured++;
      }
    }

    const redirectUrl = await this.applyPostActions(
      campaign,
      target,
      'form_submitted',
      params.signedToken,
      true,
    );
    this.emitWebhook('form_submitted', {
      campaignId: campaign.id,
      campaignName: campaign.name,
      targetId: target.id,
      employeeId: target.employee.id,
      email: target.employee.email,
      captured,
      occurredAt: new Date().toISOString(),
    });
    return { recorded: true, captured, redirectUrl };
  }

  async revealCredential(
    campaignId: string,
    credentialId: string,
    actor: Principal,
    actorIp?: string,
  ) {
    const credential = await this.prisma.capturedCredential.findFirst({
      where: { id: credentialId, event: { campaignId } },
    });
    const actorUserId = actor.authType === 'session' ? actor.id : null;
    try {
      await this.prisma.auditLog.create({
        data: {
          userId: actorUserId,
          action: 'credential.reveal',
          entityType: 'CapturedCredential',
          entityId: credentialId,
          metadata: {
            campaignId,
            credentialId,
            found: !!credential,
            actor: actor.email,
          },
          ipAddress: actorIp ?? null,
        },
      });
    } catch (err) {
      this.logger.warn(`audit write failed: ${(err as Error).message}`);
    }
    if (!credential)
      throw new NotFoundException('Перехваченное значение не найдено');
    return {
      fieldName: credential.fieldName,
      value: this.crypto.decryptCredential(credential.valueEnc),
      createdAt: credential.createdAt,
    };
  }

  listForCampaign(campaignId: string) {
    return this.prisma.campaignEvent.findMany({
      where: { campaignId },
      orderBy: { createdAt: 'desc' },
      include: {
        target: { include: { employee: true, group: true } },
        credentials: { select: { id: true, fieldName: true, createdAt: true } },
      },
    });
  }

  getTrackingPixel() {
    return Buffer.from(
      'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
      'base64',
    );
  }
}
