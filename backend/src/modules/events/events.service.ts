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
import { CampaignEventType, Prisma } from '@prisma/client';
import { maskIp } from '../../common/ip-mask';
export { maskIp };
import { PrismaService } from '../../prisma/prisma.service';
import { CryptoService } from '../crypto/crypto.service';
import { TrackingSignerService } from '../auth/tracking-signer.service';
import { Principal, hasPermission } from '../auth/permissions';
import { WebhooksService } from '../integrations/webhooks.service';
import { GeoipService } from '../geoip/geoip.service';
import { isLikelyAutomatedScanner } from './bot-detection';
import { csvCell } from '../../common/csv';

export type TrackableEventType =
  | 'email_opened'
  | 'link_clicked'
  | 'form_submitted'
  | 'reported_phishing'
  | 'course_viewed'
  | 'warning_viewed';

const TYPE_MAP: Record<
  TrackableEventType,
  | 'EMAIL_OPENED'
  | 'LINK_CLICKED'
  | 'FORM_SUBMITTED'
  | 'REPORTED_PHISHING'
  | 'COURSE_VIEWED'
  | 'WARNING_VIEWED'
> = {
  email_opened: 'EMAIL_OPENED',
  link_clicked: 'LINK_CLICKED',
  form_submitted: 'FORM_SUBMITTED',
  reported_phishing: 'REPORTED_PHISHING',
  course_viewed: 'COURSE_VIEWED',
  warning_viewed: 'WARNING_VIEWED',
};

const DEDUP_ONCE: TrackableEventType[] = [
  'email_opened',
  'link_clicked',
  'course_viewed',
  'warning_viewed',
  'reported_phishing',
];
const FORM_DEDUP_WINDOW_MS = 30_000;
const ALLOWED_CAMPAIGN_STATUSES = new Set(['RUNNING', 'PAUSED', 'FINISHED']);
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_PER_TOKEN = 120;

export interface PostAction {
  trigger?: 'click' | 'submit' | 'any';
  type: 'redirect' | 'training' | 'warning' | 'blocklist' | 'tag';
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
    private readonly geoip: GeoipService,
  ) {}

  /** Геоколонки для CampaignEvent (ADR-0012); без базы/для неизвестного IP — пусто. */
  private geoEventData(ipAddress?: string | null) {
    const geo = this.geoip.lookup(ipAddress ?? null);
    if (!geo) return {};
    if (geo.internal) return { geoInternal: true };
    return {
      geoInternal: false,
      ...(geo.country ? { geoCountry: geo.country } : {}),
      ...(geo.region ? { geoRegion: geo.region } : {}),
      ...(geo.city ? { geoCity: geo.city } : {}),
      ...(geo.lat !== undefined ? { geoLat: geo.lat } : {}),
      ...(geo.lon !== undefined ? { geoLon: geo.lon } : {}),
      ...(geo.timezone ? { geoTimezone: geo.timezone } : {}),
    };
  }

  private warningUrl(signedToken: string): string {
    const publicBase = (
      this.config.get<string>('PUBLIC_BASE_URL') ?? ''
    ).replace(/\/$/, '');
    return `${publicBase}/warning/${encodeURIComponent(signedToken)}`;
  }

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

  // Узкая выборка только для записи трек-событий (без customFields и полного JSON кампании).
  private async loadTrackingTarget(rawToken: string) {
    return this.prisma.campaignTarget.findUnique({
      where: { trackingToken: rawToken },
      select: {
        id: true,
        employeeId: true,
        campaign: {
          select: {
            id: true,
            name: true,
            status: true,
            deletedAt: true,
            archivedAt: true,
            postActions: true,
            trainingCourseId: true,
            pageId: true,
          },
        },
        employee: { select: { id: true, email: true, tags: true } },
      },
    });
  }

  // Тестовый токен из тестовой отправки письма (V12-03): test:<campaignId>:<pageId>.
  // Не ведёт к реальной цели и не записывает события; разрешён только для
  // просмотра публичной страницы (allowTest), без nonce/трекинга.
  private parseTestToken(rawToken: string) {
    if (!rawToken.startsWith('test:')) return null;
    const parts = rawToken.split(':');
    if (parts.length !== 3 || !parts[1] || !parts[2]) return null;
    return { campaignId: parts[1], pageId: parts[2] };
  }

  /** Проверяет подпись токена и возвращает цель (или null). */
  async resolveTarget(
    signedToken: string | undefined | null,
    opts: { allowTest?: boolean } = {},
  ) {
    const rawToken = this.signer.verifySignedToken(signedToken);
    if (!rawToken) return null;
    const test = this.parseTestToken(rawToken);
    if (test) {
      if (!opts.allowTest) return null;
      if (test.campaignId === 'preview') {
        // Токен тестовой отправки из мастера (до создания кампании):
        // test:preview:<pageId>, страница должна существовать и быть активной.
        const page = await this.prisma.landingPage.findUnique({
          where: { id: test.pageId },
          select: { id: true, isArchived: true },
        });
        if (!page || page.isArchived) return null;
        return {
          target: {
            id: 'test:preview',
            campaign: { id: 'preview', pageId: page.id },
          },
          rawToken,
          isTest: true,
        };
      }
      const campaign = await this.prisma.campaign.findFirst({
        where: { id: test.campaignId, deletedAt: null },
        select: { id: true, pageId: true },
      });
      if (!campaign || campaign.pageId !== test.pageId) return null;
      return {
        target: {
          id: `test:${campaign.id}`,
          campaign: { id: campaign.id, pageId: campaign.pageId },
        },
        rawToken,
        isTest: true,
      };
    }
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
    // Тестовые ссылки не получают nonce/скрипт трекинга — клики по ним не пишутся.
    if (this.parseTestToken(rawToken)) return null;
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
      } else if (action.type === 'warning') {
        redirectUrl ??= this.warningUrl(signedToken);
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
    // Дефолт после ввода данных — страница предупреждения, а не пустота
    // (ADR-0014): срабатывает, только если кампания не задала свой
    // redirect/training/warning для submit.
    if (type === 'form_submitted' && !redirectUrl) {
      redirectUrl = this.warningUrl(signedToken);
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

    const target = await this.loadTrackingTarget(rawToken);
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
    const eventData = {
      campaignId: campaign.id,
      targetId: target.id,
      type: eventType,
      isSuspiciousAutomated: isLikelyAutomatedScanner(params.userAgent),
      userAgent: params.userAgent ?? null,
      ipAddress: params.ipAddress ?? null,
      ...this.geoEventData(params.ipAddress),
    };

    // Транзакционный advisory lock на цель делает findDuplicate+create атомарными
    // при параллельных запросах (пиксель/префетч, двойной клик, повтор жалобы).
    const isNew = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${target.id}, 0))`;
      const existing = await this.findDuplicate(
        target.id,
        params.type,
        eventType,
        tx,
      );
      if (existing) return false;
      await tx.campaignEvent.create({ data: eventData });
      if (params.type === 'link_clicked' || params.type === 'form_submitted') {
        await this.ensureImplicitOpen(campaign.id, target.id, tx);
      }
      return true;
    });

    if (!isNew) {
      if (params.type === 'link_clicked' || params.type === 'form_submitted') {
        await this.ensureImplicitOpen(campaign.id, target.id);
      }
      const redirectUrl = await this.applyPostActions(
        campaign,
        target,
        params.type,
        params.signedToken,
        false,
      );
      return { recorded: false, duplicate: true, redirectUrl };
    }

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

  /**
   * Implicit open (ADR-0017): клик/форма считаются открытием письма, даже если
   * пиксель не загрузился (блокировщик изображений). Создаём EMAIL_OPENED один раз.
   */
  private async ensureImplicitOpen(
    campaignId: string,
    targetId: string,
    db: Pick<Prisma.TransactionClient, 'campaignEvent'> = this.prisma,
  ) {
    const existing = await db.campaignEvent.findFirst({
      where: { targetId, type: 'EMAIL_OPENED' },
      select: { id: true },
    });
    if (!existing) {
      await db.campaignEvent.create({
        data: { campaignId, targetId, type: 'EMAIL_OPENED' },
      });
    }
  }

  private async findDuplicate(
    targetId: string,
    type: TrackableEventType,
    eventType: string,
    db: Pick<Prisma.TransactionClient, 'campaignEvent'> = this.prisma,
  ) {
    if (DEDUP_ONCE.includes(type)) {
      return db.campaignEvent.findFirst({
        where: { targetId, type: eventType as never },
      });
    }
    if (type === 'form_submitted') {
      return db.campaignEvent.findFirst({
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

    const target = await this.loadTrackingTarget(rawToken);
    if (!target || !target.employee) return { recorded: false };
    await this.checkRateLimit(target.id);

    const campaign = target.campaign;
    // Статус кампании проверяем ДО списания nonce — иначе при DRAFT/архиве токен сгорает впустую.
    if (
      campaign.deletedAt ||
      campaign.archivedAt ||
      !ALLOWED_CAMPAIGN_STATUSES.has(campaign.status)
    ) {
      return { recorded: false };
    }

    const page = await this.prisma.landingPage.findUnique({
      where: { id: campaign.pageId },
    });
    const captureEnabled =
      !!page?.capturesCredentials && this.crypto.hasCredentialKey();

    // nonce + событие + значения — в одной транзакции под lock на цель:
    // при сбое БД всё откатывается, повтор пользователя с тем же nonce пройдёт.
    let txOut: { duplicate: boolean; captured: number };
    try {
      txOut = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${target.id}, 0))`;
        await tx.usedSubmitNonce.create({
          data: { jti: nonce.jti, expiresAt: new Date(nonce.exp * 1000) },
        });
        const duplicate = await this.findDuplicate(
          target.id,
          'form_submitted',
          'FORM_SUBMITTED',
          tx,
        );
        if (duplicate) return { duplicate: true, captured: 0 };

        const event = await tx.campaignEvent.create({
          data: {
            campaignId: campaign.id,
            targetId: target.id,
            type: 'FORM_SUBMITTED',
            isSuspiciousAutomated: isLikelyAutomatedScanner(params.userAgent),
            userAgent: params.userAgent ?? null,
            ipAddress: params.ipAddress ?? null,
            ...this.geoEventData(params.ipAddress),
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
            await tx.capturedCredential.create({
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
        await this.ensureImplicitOpen(campaign.id, target.id, tx);
        return { duplicate: false, captured };
      });
    } catch (err: any) {
      if (err?.code === 'P2002')
        throw new ConflictException('Форма уже отправлена');
      throw err;
    }

    if (txOut.duplicate) {
      await this.ensureImplicitOpen(campaign.id, target.id);
      const redirectUrl = await this.applyPostActions(
        campaign,
        target,
        'form_submitted',
        params.signedToken,
        false,
      );
      return {
        recorded: false,
        duplicate: true,
        redirectUrl,
        captured: 0,
      };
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
      captured: txOut.captured,
      occurredAt: new Date().toISOString(),
    });
    return { recorded: true, captured: txOut.captured, redirectUrl };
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
    // Аудит раскрытия обязателен: при сбое записи значение не расшифровываем
    // (fail-closed), иначе секрет был бы показан без следа в журнале.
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
    if (!credential)
      throw new NotFoundException('Перехваченное значение не найдено');
    return {
      fieldName: credential.fieldName,
      value: this.crypto.decryptCredential(credential.valueEnc),
      createdAt: credential.createdAt,
    };
  }

  private readonly campaignEventInclude = {
    target: { include: { employee: true, group: true } },
    credentials: {
      select: { id: true, fieldName: true, createdAt: true },
    },
  } as const;

  private mapCampaignEvent(ev: any, canReveal: boolean) {
    return {
      ...ev,
      ipAddress: canReveal ? ev.ipAddress : maskIp(ev.ipAddress),
      ipMasked: maskIp(ev.ipAddress),
      geo: {
        internal: ev.geoInternal,
        country: ev.geoCountry,
        region: ev.geoRegion,
        city: ev.geoCity,
        timezone: ev.geoTimezone,
        ...(canReveal ? { lat: ev.geoLat, lon: ev.geoLon } : {}),
      },
      geoLat: canReveal ? ev.geoLat : null,
      geoLon: canReveal ? ev.geoLon : null,
    };
  }

  async listForCampaign(campaignId: string, actor?: Principal, limit?: string) {
    let take: number | undefined;
    if (limit !== undefined) {
      if (typeof limit !== 'string') {
        throw new BadRequestException('Некорректный параметр limit');
      }
      const trimmed = limit.trim();
      if (trimmed) {
        if (!/^\d+$/.test(trimmed)) {
          throw new BadRequestException('Некорректный параметр limit');
        }
        take = Number(trimmed);
        if (take < 1 || take > 200) {
          throw new BadRequestException('Некорректный параметр limit');
        }
      }
    }
    const canReveal = actor ? this.canReveal(actor) : false;
    const rows = await this.prisma.campaignEvent.findMany({
      where: { campaignId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...(take !== undefined ? { take } : {}),
      include: this.campaignEventInclude,
    });
    return rows.map((ev) => this.mapCampaignEvent(ev, canReveal));
  }

  async pageForCampaign(
    campaignId: string,
    actor: Principal | undefined,
    opts: { limit?: string; offset?: string; type?: string } = {},
  ) {
    const parseLimit = (raw?: string) => {
      if (raw === undefined) return 20;
      if (typeof raw !== 'string') {
        throw new BadRequestException('Некорректный параметр limit');
      }
      const trimmed = raw.trim();
      if (!trimmed) return 20;
      if (!/^\d+$/.test(trimmed)) {
        throw new BadRequestException('Некорректный параметр limit');
      }
      const value = Number(trimmed);
      if (value < 1 || value > 200) {
        throw new BadRequestException('Некорректный параметр limit');
      }
      return value;
    };
    const parseOffset = (raw?: string) => {
      if (raw === undefined) return 0;
      if (typeof raw !== 'string') {
        throw new BadRequestException('Некорректный параметр offset');
      }
      const trimmed = raw.trim();
      if (!trimmed) return 0;
      if (!/^\d+$/.test(trimmed)) {
        throw new BadRequestException('Некорректный параметр offset');
      }
      const value = Number(trimmed);
      if (!Number.isSafeInteger(value) || value < 0) {
        throw new BadRequestException('Некорректный параметр offset');
      }
      return value;
    };
    const limit = parseLimit(opts.limit);
    const offset = parseOffset(opts.offset);
    const typeRaw = typeof opts.type === 'string' ? opts.type.trim() : '';
    let typeValue: CampaignEventType | undefined;
    if (typeRaw) {
      const allowed = Object.values(CampaignEventType) as string[];
      if (!allowed.includes(typeRaw)) {
        throw new BadRequestException('Некорректный параметр type');
      }
      typeValue = typeRaw as CampaignEventType;
    }
    const where = {
      campaignId,
      campaign: { deletedAt: null },
      ...(typeValue ? { type: typeValue } : {}),
    };
    const canReveal = actor ? this.canReveal(actor) : false;
    const [rows, total] = await Promise.all([
      this.prisma.campaignEvent.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: offset,
        take: limit,
        include: this.campaignEventInclude,
      }),
      this.prisma.campaignEvent.count({ where }),
    ]);
    return {
      items: rows.map((ev) => this.mapCampaignEvent(ev, canReveal)),
      total,
      limit,
      offset,
    };
  }

  getTrackingPixel() {
    return Buffer.from(
      'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
      'base64',
    );
  }

  private canReveal(actor: Principal): boolean {
    return hasPermission(actor, 'secrets:reveal');
  }

  private mapTimelineEvent(
    ev: {
      id: string;
      type: string;
      createdAt: Date;
      ipAddress: string | null;
      userAgent: string | null;
      isSuspiciousAutomated: boolean;
      geoCountry: string | null;
      geoRegion: string | null;
      geoCity: string | null;
      geoLat: number | null;
      geoLon: number | null;
      geoTimezone: string | null;
      geoInternal: boolean;
      credentials?: { id: string; fieldName: string; createdAt: Date }[];
    },
    canReveal: boolean,
    extra?: Record<string, unknown>,
  ) {
    return {
      id: ev.id,
      type: ev.type,
      createdAt: ev.createdAt,
      ip: canReveal ? ev.ipAddress : maskIp(ev.ipAddress),
      ipMasked: maskIp(ev.ipAddress),
      userAgent: ev.userAgent,
      isSuspiciousAutomated: ev.isSuspiciousAutomated,
      geo: {
        internal: ev.geoInternal,
        country: ev.geoCountry,
        region: ev.geoRegion,
        city: ev.geoCity,
        timezone: ev.geoTimezone,
        ...(canReveal ? { lat: ev.geoLat, lon: ev.geoLon } : {}),
      },
      credentials: (ev.credentials ?? []).map((c) => ({
        id: c.id,
        fieldName: c.fieldName,
        createdAt: c.createdAt,
      })),
      ...(extra ?? {}),
    };
  }

  /** Полная лента активности участника кампании (ADR-0013). */
  async timelineForTarget(
    campaignId: string,
    targetId: string,
    actor: Principal,
    page = 1,
    pageSize = 50,
  ) {
    const take = Math.min(Math.max(pageSize || 50, 1), 100);
    const skip = (Math.max(page || 1, 1) - 1) * take;
    const target = await this.prisma.campaignTarget.findFirst({
      where: { id: targetId, campaignId },
      include: {
        employee: {
          include: { groups: { include: { group: true } } },
        },
        campaign: {
          select: {
            id: true,
            name: true,
            status: true,
            trainingCourseUrl: true,
            postCampaignNotify: true,
            postCampaignAudience: true,
            notificationsSentAt: true,
          },
        },
      },
    });
    if (!target) throw new NotFoundException('Участник кампании не найден');
    const canReveal = this.canReveal(actor);
    const [
      events,
      total,
      submitted,
      opened,
      clicked,
      warning,
      course,
      notified,
    ] = await Promise.all([
      this.prisma.campaignEvent.findMany({
        where: { targetId },
        orderBy: { createdAt: 'asc' },
        skip,
        take,
        include: {
          credentials: {
            select: { id: true, fieldName: true, createdAt: true },
          },
        },
      }),
      this.prisma.campaignEvent.count({ where: { targetId } }),
      this.prisma.campaignEvent.findFirst({
        where: { targetId, type: 'FORM_SUBMITTED' },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.campaignEvent.findFirst({
        where: { targetId, type: 'EMAIL_OPENED' },
      }),
      this.prisma.campaignEvent.findFirst({
        where: { targetId, type: 'LINK_CLICKED' },
      }),
      this.prisma.campaignEvent.findFirst({
        where: { targetId, type: 'WARNING_VIEWED' },
      }),
      this.prisma.campaignEvent.findFirst({
        where: { targetId, type: 'COURSE_VIEWED' },
      }),
      this.prisma.campaignEvent.findFirst({
        where: { targetId, type: 'NOTIFICATION_SENT' },
      }),
    ]);
    return {
      participant: {
        targetId: target.id,
        campaignId: target.campaign.id,
        campaignName: target.campaign.name,
        campaignStatus: target.campaign.status,
        employeeId: target.employee?.id ?? null,
        fullName: target.employee
          ? `${target.employee.firstName} ${target.employee.lastName}`.trim()
          : '—',
        email: target.employee?.email ?? null,
        department: target.employee?.department ?? 'Не определено',
        position: target.employee?.position ?? null,
        groups: target.employee?.groups.map((g) => g.group.name) ?? [],
        reviewStatus: target.reviewStatus,
        reviewedAt: target.reviewedAt,
        notifiedAt: target.notifiedAt,
        trainingCourseUrl: target.campaign.trainingCourseUrl,
        postCampaignNotify: target.campaign.postCampaignNotify,
        postCampaignAudience: target.campaign.postCampaignAudience,
        notificationsSentAt: target.campaign.notificationsSentAt,
        summary: {
          openedAt: opened?.createdAt ?? null,
          clickedAt: clicked?.createdAt ?? null,
          submittedAt: submitted?.createdAt ?? null,
          warningViewedAt: warning?.createdAt ?? null,
          courseViewedAt: course?.createdAt ?? null,
          notificationSentAt: notified?.createdAt ?? null,
        },
      },
      events: events.map((ev) => this.mapTimelineEvent(ev, canReveal)),
      total,
      page: Math.max(page || 1, 1),
      pageSize: take,
      canReveal,
    };
  }

  /** Глобальная лента активности сотрудника по всем кампаниям. */
  async timelineForEmployee(
    employeeId: string,
    actor: Principal,
    page = 1,
    pageSize = 50,
  ) {
    const employee = await this.prisma.employee.findUnique({
      where: { id: employeeId },
      include: { groups: { include: { group: true } } },
    });
    if (!employee) throw new NotFoundException('Сотрудник не найден');
    const take = Math.min(Math.max(pageSize || 50, 1), 100);
    const skip = (Math.max(page || 1, 1) - 1) * take;
    const canReveal = this.canReveal(actor);
    const where = { target: { employeeId }, campaign: { deletedAt: null } };
    const [events, total, targets] = await Promise.all([
      this.prisma.campaignEvent.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          target: {
            include: {
              campaign: { select: { id: true, name: true, status: true } },
            },
          },
          credentials: {
            select: { id: true, fieldName: true, createdAt: true },
          },
        },
      }),
      this.prisma.campaignEvent.count({ where }),
      this.prisma.campaignTarget.findMany({
        where: { employeeId },
        include: {
          campaign: { select: { id: true, name: true, status: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    return {
      employee: {
        id: employee.id,
        fullName: `${employee.firstName} ${employee.lastName}`.trim(),
        email: employee.email,
        department: employee.department ?? 'Не определено',
        position: employee.position ?? null,
        groups: employee.groups.map((g) => g.group.name),
      },
      campaigns: targets.map((t) => ({
        targetId: t.id,
        campaignId: t.campaign.id,
        campaignName: t.campaign.name,
        campaignStatus: t.campaign.status,
        reviewStatus: t.reviewStatus,
        notifiedAt: t.notifiedAt,
      })),
      events: events.map((ev) =>
        this.mapTimelineEvent(ev, canReveal, {
          campaignId: ev.target.campaign.id,
          campaignName: ev.target.campaign.name,
          targetId: ev.targetId,
        }),
      ),
      total,
      page: Math.max(page || 1, 1),
      pageSize: take,
      canReveal,
    };
  }

  /** Ручная отметка статуса проверки пароля владельцем (без автопроверки!). */
  async reviewParticipant(
    campaignId: string,
    targetId: string,
    status: string,
    actor: Principal,
    actorIp?: string,
  ) {
    if (!['UNREVIEWED', 'ACTIVE', 'INACTIVE'].includes(status)) {
      throw new BadRequestException('Недопустимый статус проверки');
    }
    const target = await this.prisma.campaignTarget.findFirst({
      where: { id: targetId, campaignId },
    });
    if (!target) throw new NotFoundException('Участник кампании не найден');
    const updated = await this.prisma.campaignTarget.update({
      where: { id: target.id },
      data: {
        reviewStatus: status,
        reviewedAt: status === 'UNREVIEWED' ? null : new Date(),
      },
    });
    await this.prisma.auditLog.create({
      data: {
        userId: actor.authType === 'session' ? actor.id : null,
        action: 'credential.review_status',
        entityType: 'CampaignTarget',
        entityId: target.id,
        metadata: {
          campaignId,
          from: target.reviewStatus,
          to: status,
          actor: actor.email,
        },
        ipAddress: actorIp ?? null,
      },
    });
    return {
      targetId: updated.id,
      reviewStatus: updated.reviewStatus,
      reviewedAt: updated.reviewedAt,
    };
  }

  /**
   * Экспорт полной ленты участника (JSON или CSV). Полные IP, координаты и
   * значения полей — только при праве secrets:reveal; иначе маскируются.
   */
  async exportTargetTimeline(
    campaignId: string,
    targetId: string,
    actor: Principal,
    format: 'json' | 'csv',
    actorIp?: string,
  ) {
    const target = await this.prisma.campaignTarget.findFirst({
      where: { id: targetId, campaignId },
      include: { employee: true },
    });
    if (!target) throw new NotFoundException('Участник кампании не найден');
    const canReveal = this.canReveal(actor);
    const events = await this.prisma.campaignEvent.findMany({
      where: { targetId },
      orderBy: { createdAt: 'asc' },
      include: { credentials: true },
    });
    const rows = events.map((ev) => {
      const m = this.mapTimelineEvent(ev as never, canReveal);
      const credentials = ev.credentials.map((c) => ({
        fieldName: c.fieldName,
        value: canReveal ? this.crypto.decryptCredential(c.valueEnc) : '***',
      }));
      return { ...m, credentials, credentialsCount: ev.credentials.length };
    });
    await this.prisma.auditLog.create({
      data: {
        userId: actor.authType === 'session' ? actor.id : null,
        action: 'export.timeline',
        entityType: 'CampaignTarget',
        entityId: targetId,
        metadata: { campaignId, format, actor: actor.email, full: canReveal },
        ipAddress: actorIp ?? null,
      },
    });
    const payload = {
      exportedAt: new Date().toISOString(),
      participant: {
        targetId,
        campaignId,
        email: target.employee?.email ?? null,
        fullName: target.employee
          ? `${target.employee.firstName} ${target.employee.lastName}`.trim()
          : null,
        department: target.employee?.department ?? null,
        reviewStatus: target.reviewStatus,
      },
      events: rows,
    };
    if (format === 'csv') {
      const header =
        'createdAt,type,ip,country,region,city,lat,lon,internal,credentials,userAgent';
      const lines = rows.map((r) =>
        [
          r.createdAt.toISOString(),
          r.type,
          r.ip,
          r.geo.country,
          r.geo.region,
          r.geo.city,
          (r.geo as { lat?: number }).lat,
          (r.geo as { lon?: number }).lon,
          r.geo.internal,
          r.credentials,
          r.userAgent,
        ]
          .map(csvCell)
          .join(','),
      );
      return {
        contentType: 'text/csv; charset=utf-8',
        filename: `timeline-${targetId}.csv`,
        content: header + '\n' + lines.join('\n'),
      };
    }
    return {
      contentType: 'application/json; charset=utf-8',
      filename: `timeline-${targetId}.json`,
      content: JSON.stringify(payload, null, 2),
    };
  }
}

/** Маскирование IP для пользователей без права secrets:reveal. */
