import {
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { createHmac } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { CryptoService } from '../crypto/crypto.service';
import { AuthService } from '../auth/auth.service';
import { QueueService } from '../queue/queue.service';
import { CreateWebhookDto, UpdateWebhookDto } from './dto/integrations.dto';

export const WEBHOOK_EVENTS = [
  'campaign.started',
  'campaign.finished',
  'event.opened',
  'event.clicked',
  'event.submitted',
  'event.reported',
] as const;

const QUEUE_NAME = 'webhook-deliver';
const RETRY_LIMIT = 3;

/** Подпись тела вебхука: sha256=hex(HMAC-SHA256(secret, "<timestamp>.<body>")). */
export function signWebhookPayload(
  secret: string,
  timestamp: number | string,
  body: string,
): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

@Injectable()
export class WebhooksService implements OnModuleInit {
  private readonly logger = new Logger(WebhooksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly auth: AuthService,
    private readonly queue: QueueService,
  ) {}

  async onModuleInit() {
    await this.queue.createQueue(QUEUE_NAME, {
      retryLimit: RETRY_LIMIT,
      retryBackoff: true,
    });
    await this.queue.work<{ deliveryId: string }>(QUEUE_NAME, async ([job]) => {
      await this.deliver(job.data.deliveryId, job.retryCount ?? 0);
    });
  }

  private safeEndpoint<T extends { secretEnc: string }>(endpoint: T) {
    const { secretEnc, ...rest } = endpoint;
    void secretEnc;
    return { ...rest, hasSecret: true };
  }

  async listEndpoints() {
    const endpoints = await this.prisma.webhookEndpoint.findMany({
      orderBy: { createdAt: 'desc' },
    });
    return endpoints.map((e) => this.safeEndpoint(e));
  }

  async createEndpoint(dto: CreateWebhookDto, actorId: string, ip?: string) {
    if (dto.secret.length < 16)
      throw new NotFoundException('Секрет вебхука: минимум 16 символов');
    const events = dto.events?.length ? dto.events : ['*'];
    const endpoint = await this.prisma.webhookEndpoint.create({
      data: {
        name: dto.name.trim(),
        url: dto.url,
        secretEnc: this.crypto.encrypt(dto.secret),
        events,
      },
    });
    await this.auth.audit(
      actorId,
      'webhook.created',
      'WebhookEndpoint',
      endpoint.id,
      { url: endpoint.url, events },
      ip,
    );
    return this.safeEndpoint(endpoint);
  }

  async updateEndpoint(
    id: string,
    dto: UpdateWebhookDto,
    actorId: string,
    ip?: string,
  ) {
    const existing = await this.prisma.webhookEndpoint.findUnique({
      where: { id },
    });
    if (!existing) throw new NotFoundException('Вебхук не найден');
    if (dto.secret !== undefined && dto.secret.length < 16) {
      throw new NotFoundException('Секрет вебхука: минимум 16 символов');
    }
    const updated = await this.prisma.webhookEndpoint.update({
      where: { id },
      data: {
        name: dto.name,
        url: dto.url,
        events: dto.events,
        isActive: dto.isActive,
        ...(dto.secret ? { secretEnc: this.crypto.encrypt(dto.secret) } : {}),
      },
    });
    await this.auth.audit(
      actorId,
      'webhook.updated',
      'WebhookEndpoint',
      id,
      { ...dto, secret: undefined },
      ip,
    );
    return this.safeEndpoint(updated);
  }

  async removeEndpoint(id: string, actorId: string, ip?: string) {
    const existing = await this.prisma.webhookEndpoint.findUnique({
      where: { id },
    });
    if (!existing) throw new NotFoundException('Вебхук не найден');
    await this.prisma.webhookEndpoint.delete({ where: { id } });
    await this.auth.audit(
      actorId,
      'webhook.deleted',
      'WebhookEndpoint',
      id,
      { url: existing.url },
      ip,
    );
    return { ok: true };
  }

  listDeliveries(limit = 50) {
    return this.prisma.webhookDelivery.findMany({
      orderBy: { createdAt: 'desc' },
      take: Math.min(200, Math.max(1, limit)),
      include: { endpoint: { select: { id: true, name: true, url: true } } },
    });
  }

  /** Публикация события: создаёт доставки и ставит задачи в очередь. Не бросает наружу. */
  async emit(event: string, payload: Record<string, unknown>) {
    try {
      const endpoints = await this.prisma.webhookEndpoint.findMany({
        where: { isActive: true },
      });
      const subscribed = endpoints.filter(
        (e) =>
          e.events.includes('*') ||
          e.events.includes(event) ||
          e.events.includes(`${event.split('.')[0]}.*`),
      );
      for (const endpoint of subscribed) {
        const delivery = await this.prisma.webhookDelivery.create({
          data: { endpointId: endpoint.id, event, payload: payload as never },
        });
        await this.queue.send(
          QUEUE_NAME,
          { deliveryId: delivery.id },
          {
            retryLimit: RETRY_LIMIT,
            retryBackoff: true,
            singletonKey: delivery.id,
          },
        );
      }
    } catch (err) {
      this.logger.warn(
        `webhook emit failed (${event}): ${(err as Error).message}`,
      );
    }
  }

  async deliver(deliveryId: string, retryCount: number) {
    const delivery = await this.prisma.webhookDelivery.findUnique({
      where: { id: deliveryId },
      include: { endpoint: true },
    });
    if (!delivery || delivery.status === 'delivered') return;
    const timestamp = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({
      id: delivery.id,
      event: delivery.event,
      createdAt: delivery.createdAt.toISOString(),
      data: delivery.payload,
    });
    const secret = this.crypto.decrypt(delivery.endpoint.secretEnc);
    const attempts = delivery.attempts + 1;
    try {
      const response = await fetch(delivery.endpoint.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'HowMuchIsTheFish-Webhook/1.0',
          'X-HMF-Event': delivery.event,
          'X-HMF-Delivery': delivery.id,
          'X-HMF-Timestamp': String(timestamp),
          'X-HMF-Signature': signWebhookPayload(secret, timestamp, body),
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) {
        await this.prisma.webhookDelivery.update({
          where: { id: delivery.id },
          data: {
            status: 'delivered',
            attempts,
            lastStatusCode: response.status,
            deliveredAt: new Date(),
            lastError: null,
          },
        });
        return;
      }
      const error = `HTTP ${response.status}`;
      const finalAttempt = retryCount + 1 >= RETRY_LIMIT;
      await this.prisma.webhookDelivery.update({
        where: { id: delivery.id },
        data: {
          status: finalAttempt ? 'failed' : 'pending',
          attempts,
          lastStatusCode: response.status,
          lastError: error,
        },
      });
      if (finalAttempt) return;
      throw new Error(error);
    } catch (err) {
      const message = (err as Error).message;
      const finalAttempt = retryCount + 1 >= RETRY_LIMIT;
      await this.prisma.webhookDelivery.update({
        where: { id: delivery.id },
        data: {
          status: finalAttempt ? 'failed' : 'pending',
          attempts,
          lastStatusCode: (err as { status?: number }).status ?? null,
          lastError: message,
        },
      });
      if (!finalAttempt) throw err;
    }
  }
}
