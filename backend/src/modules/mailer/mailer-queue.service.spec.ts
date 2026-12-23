import { Test } from '@nestjs/testing';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

// pg-boss и @nestjs/config публикуют ESM, который ts-jest не транспилирует.
jest.mock('pg-boss', () => ({ PgBoss: class PgBoss {} }));
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {
    get(_key: string, fallback?: string) {
      return fallback;
    }
  },
  ConfigModule: {},
}));

jest.mock('../smtp/smtp-config.service', () => ({
  SmtpConfigService: class SmtpConfigService {},
}));
jest.mock('../templates/mjml-render.service', () => ({
  MjmlRenderService: class MjmlRenderService {},
}));
jest.mock('../auth/tracking-signer.service', () => ({
  TrackingSignerService: class TrackingSignerService {},
}));
jest.mock('../queue/queue.service', () => ({
  QueueService: class QueueService {},
}));
jest.mock('../integrations/settings.service', () => ({
  SettingsService: class SettingsService {},
}));

import { ConfigService } from '@nestjs/config';
import {
  MailerQueueService,
  NOTIFY_QUEUE,
  QUEUE_RETRY_LIMIT,
  RETRY_LIMIT,
  SEND_QUEUE,
} from './mailer-queue.service';
import { PrismaService } from '../../prisma/prisma.service';
import { SmtpConfigService } from '../smtp/smtp-config.service';
import { MjmlRenderService } from '../templates/mjml-render.service';
import { TrackingSignerService } from '../auth/tracking-signer.service';
import { QueueService } from '../queue/queue.service';
import { SettingsService } from '../integrations/settings.service';

const baseTarget = () => ({
  id: 'target-1',
  trackingToken: 'tok-1',
  employee: {
    firstName: 'Иван',
    lastName: 'Петров',
    department: 'IT',
    position: 'Инженер',
    email: 'ivan@example.com',
    customFields: { office: 'Москва', badge: 42 },
  },
  campaign: {
    id: 'campaign-1',
    name: 'Campaign',
    status: 'RUNNING',
    deletedAt: null,
    archivedAt: null,
    pageId: 'page-1',
    smtpConfigId: 'smtp-1',
    template: {
      mjmlSource: 'Привет {{firstName}}, отдел {{department}}, офис {{office}}',
      subject: 'Тест {{firstName}}',
    },
    page: { slug: 'test-page', domain: null },
  },
});

describe('MailerQueueService — durable-доставка', () => {
  let service: MailerQueueService;
  let prisma: any;
  let smtp: any;
  let mjml: any;
  let signer: any;
  let queue: any;
  let settings: any;

  beforeEach(async () => {
    prisma = {
      campaignTarget: { findUnique: jest.fn().mockResolvedValue(baseTarget()) },
      emailDispatch: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'dispatch-1',
          state: 'QUEUED',
          attemptCount: 0,
        }),
        findFirst: jest.fn(),
        update: jest.fn().mockImplementation(async ({ data }: any) => ({
          id: 'dispatch-1',
          ...data,
          attemptCount: data?.attemptCount?.increment ? 1 : data?.attemptCount,
        })),
        create: jest
          .fn()
          .mockResolvedValue({ id: 'dispatch-1', state: 'PENDING' }),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        upsert: jest
          .fn()
          .mockResolvedValue({ id: 'dispatch-1', state: 'PENDING' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      blocklistEntry: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
      },
      campaignEvent: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({}),
      },
      campaign: {
        findUnique: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      emailDispatchAttempt: {
        create: jest.fn().mockResolvedValue({ id: 'attempt-1' }),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    prisma.campaignTarget.update = jest.fn().mockResolvedValue({});
    prisma.campaignTarget.updateMany = jest
      .fn()
      .mockResolvedValue({ count: 1 });
    prisma.$transaction = jest.fn(async (cb: any) => cb(prisma));
    smtp = {
      getTransportForCampaign: jest.fn().mockResolvedValue({
        sendMail: jest.fn().mockResolvedValue({ messageId: 'm-1' }),
      }),
      get: jest.fn().mockResolvedValue({ fromAddress: 'noreply@example.com' }),
      listIdsExcept: jest.fn().mockResolvedValue([]),
    };
    mjml = {
      renderWithData: jest
        .fn()
        .mockResolvedValue({ html: '<p>ok</p>', errors: [] }),
      renderPlain: jest.fn().mockReturnValue('Тест Иван'),
    };
    signer = {
      signToken: jest.fn().mockReturnValue('signed-token'),
      signRedirect: jest.fn((raw: string, url: string) => `sig:${raw}:${url}`),
    };
    queue = {
      createQueue: jest.fn(),
      work: jest.fn(),
      insert: jest.fn().mockResolvedValue(null),
      send: jest.fn().mockResolvedValue('job-1'),
    };
    settings = {
      getPostCampaignNotification: jest.fn().mockResolvedValue({
        subject: 'Уведомление: {{campaignName}}',
        bodyHtml:
          '<p>{{firstName}}, вы ввели данные.</p><p>{{courseButton}}</p>',
      }),
      getTraining: jest
        .fn()
        .mockResolvedValue({ courseUrl: 'https://lms.example.org/course' }),
      getBranding: jest
        .fn()
        .mockResolvedValue({ title: 'HMF', primaryColor: '#2563eb' }),
    };
    const config = {
      get: (key: string, fallback?: string) => {
        if (key === 'PUBLIC_BASE_URL') return 'https://app.example.com';
        if (key === 'STORAGE_ROOT')
          return process.env.HMF_TEST_STORAGE ?? '/tmp/hmf-mailer-test-storage';
        return fallback;
      },
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        MailerQueueService,
        { provide: PrismaService, useValue: prisma },
        { provide: SmtpConfigService, useValue: smtp },
        { provide: MjmlRenderService, useValue: mjml },
        { provide: TrackingSignerService, useValue: signer },
        { provide: QueueService, useValue: queue },
        { provide: ConfigService, useValue: config },
        { provide: SettingsService, useValue: settings },
      ],
    }).compile();
    service = moduleRef.get(MailerQueueService);
  });

  it('передаёт firstName/lastName/department/position/customFields в рендер', async () => {
    await service.handleSend(
      { campaignId: 'campaign-1', targetId: 'target-1' },
      0,
    );
    expect(mjml.renderWithData).toHaveBeenCalledWith(
      baseTarget().campaign.template.mjmlSource,
      expect.objectContaining({
        firstName: 'Иван',
        lastName: 'Петров',
        department: 'IT',
        position: 'Инженер',
        office: 'Москва',
        badge: '42',
      }),
    );
    expect(mjml.renderPlain).toHaveBeenCalledWith(
      'Тест {{firstName}}',
      expect.objectContaining({ firstName: 'Иван' }),
    );
  });

  it('явные поля (firstName) не перетираются одноимённым customField', async () => {
    const withConflict = baseTarget();
    (withConflict.employee as any).customFields = { firstName: 'Подделка' };
    prisma.campaignTarget.findUnique.mockResolvedValue(withConflict);
    await service.handleSend(
      { campaignId: 'campaign-1', targetId: 'target-1' },
      0,
    );
    expect(mjml.renderWithData).toHaveBeenCalledWith(
      withConflict.campaign.template.mjmlSource,
      expect.objectContaining({ firstName: 'Иван' }),
    );
  });

  it('успех: dispatch SENT/ACCEPTED, EMAIL_SENT один раз, подписанные ссылки', async () => {
    const transport = {
      sendMail: jest.fn().mockResolvedValue({ messageId: 'm-1' }),
    };
    smtp.getTransportForCampaign.mockResolvedValue(transport);
    mjml.renderWithData.mockResolvedValue({
      html: '<p>{{landingPageUrl}} {{reportPhishingUrl}}</p></body>',
      errors: [],
    });
    await service.handleSend(
      { campaignId: 'campaign-1', targetId: 'target-1' },
      0,
    );

    expect(prisma.emailDispatch.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          state: 'SENT',
          outcome: 'ACCEPTED',
          messageId: 'm-1',
        }),
      }),
    );
    expect(prisma.campaignEvent.create).toHaveBeenCalledWith({
      data: {
        campaignId: 'campaign-1',
        targetId: 'target-1',
        type: 'EMAIL_SENT',
      },
    });
    const html = transport.sendMail.mock.calls[0][0].html;
    expect(html).toContain('token=signed-token');
    expect(html).toContain('/t/pixel.gif?token=signed-token');
    expect(html).toContain(
      'https://app.example.com/lp/test-page?token=signed-token',
    );
    expect(transport.sendMail.mock.calls[0][0].subject).toBe('Тест Иван');
  });

  it('идемпотентность: уже SENT — не отправляет и не пишет EMAIL_SENT повторно', async () => {
    prisma.emailDispatch.findUnique.mockResolvedValue({
      id: 'dispatch-1',
      state: 'SENT',
      attemptCount: 1,
    });
    await service.handleSend(
      { campaignId: 'campaign-1', targetId: 'target-1' },
      0,
    );
    expect(smtp.getTransportForCampaign).not.toHaveBeenCalled();
    expect(prisma.campaignEvent.create).not.toHaveBeenCalled();
  });

  it('не дублирует EMAIL_SENT, если событие уже есть', async () => {
    prisma.campaignEvent.findFirst.mockResolvedValue({ id: 'evt-1' });
    await service.handleSend(
      { campaignId: 'campaign-1', targetId: 'target-1' },
      0,
    );
    expect(prisma.campaignEvent.create).not.toHaveBeenCalled();
  });

  it('пауза: не отправляет, переставляет задачу без сжигания попытки', async () => {
    const t = baseTarget();
    (t.campaign as any).status = 'PAUSED';
    prisma.campaignTarget.findUnique.mockResolvedValue(t);
    await service.handleSend(
      { campaignId: 'campaign-1', targetId: 'target-1' },
      0,
    );
    expect(smtp.getTransportForCampaign).not.toHaveBeenCalled();
    expect(queue.send).toHaveBeenCalledWith(
      SEND_QUEUE,
      expect.anything(),
      expect.objectContaining({ startAfter: 60 }),
    );
    expect(prisma.emailDispatch.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ state: 'SENDING' }),
      }),
    );
  });

  it('завершённая кампания: dispatch SKIPPED, письмо не уходит', async () => {
    const t = baseTarget();
    (t.campaign as any).status = 'FINISHED';
    prisma.campaignTarget.findUnique.mockResolvedValue(t);
    await service.handleSend(
      { campaignId: 'campaign-1', targetId: 'target-1' },
      0,
    );
    expect(smtp.getTransportForCampaign).not.toHaveBeenCalled();
    expect(prisma.emailDispatch.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ state: 'SKIPPED' }),
      }),
    );
  });

  it('чёрный список перед SMTP: SKIPPED, письмо не уходит', async () => {
    prisma.blocklistEntry.findUnique.mockResolvedValue({
      id: 'b-1',
      email: 'ivan@example.com',
    });
    await service.handleSend(
      { campaignId: 'campaign-1', targetId: 'target-1' },
      0,
    );
    expect(smtp.getTransportForCampaign).not.toHaveBeenCalled();
    expect(prisma.emailDispatch.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          state: 'SKIPPED',
          lastError: 'blocklist',
        }),
      }),
    );
  });

  it('ошибка на промежуточной попытке: пробрасывается для pg-boss retry, dispatch QUEUED', async () => {
    smtp.getTransportForCampaign.mockResolvedValue({
      sendMail: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    });
    await expect(
      service.handleSend({ campaignId: 'campaign-1', targetId: 'target-1' }, 1),
    ).rejects.toThrow('ECONNREFUSED');
    expect(prisma.campaignEvent.create).not.toHaveBeenCalled();
    expect(smtp.listIdsExcept).not.toHaveBeenCalled();
    expect(prisma.emailDispatch.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ state: 'QUEUED' }),
      }),
    );
  });

  describe('failover на другой SMTP (только на последней попытке)', () => {
    it('пробует резервный SMTP на последней попытке и отправляет через него', async () => {
      const failingTransport = {
        sendMail: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      };
      const workingTransport = {
        sendMail: jest.fn().mockResolvedValue({ messageId: 'm-2' }),
      };
      smtp.getTransportForCampaign.mockImplementation((id: string) =>
        Promise.resolve(id === 'smtp-1' ? failingTransport : workingTransport),
      );
      smtp.listIdsExcept.mockResolvedValue(['smtp-2', 'smtp-3']);
      await service.handleSend(
        { campaignId: 'campaign-1', targetId: 'target-1' },
        RETRY_LIMIT - 1,
      );
      expect(smtp.listIdsExcept).toHaveBeenCalledWith('smtp-1');
      expect(workingTransport.sendMail).toHaveBeenCalledTimes(1);
      expect(prisma.campaignEvent.create).toHaveBeenCalledWith({
        data: {
          campaignId: 'campaign-1',
          targetId: 'target-1',
          type: 'EMAIL_SENT',
        },
      });
    });

    it('пробрасывает ошибку, если все SMTP не сработали; на последней попытке dispatch FAILED', async () => {
      smtp.getTransportForCampaign.mockResolvedValue({
        sendMail: jest.fn().mockRejectedValue(new Error('primary down')),
      });
      smtp.listIdsExcept.mockResolvedValue(['smtp-2']);
      prisma.emailDispatch.findUnique.mockResolvedValue({
        id: 'dispatch-1',
        state: 'QUEUED',
        attemptCount: RETRY_LIMIT - 1,
      });
      prisma.emailDispatch.update.mockResolvedValueOnce({
        attemptCount: RETRY_LIMIT,
        state: 'SENDING',
      });
      await expect(
        service.handleSend(
          { campaignId: 'campaign-1', targetId: 'target-1' },
          RETRY_LIMIT - 1,
        ),
      ).rejects.toThrow('primary down');
      expect(prisma.campaignEvent.create).not.toHaveBeenCalled();
      expect(prisma.emailDispatch.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            state: 'FAILED',
            outcome: 'NOT_ACCEPTED',
          }),
        }),
      );
    });

    it('не трогает failover, если других SMTP-подключений нет', async () => {
      smtp.getTransportForCampaign.mockResolvedValue({
        sendMail: jest.fn().mockRejectedValue(new Error('only smtp down')),
      });
      smtp.listIdsExcept.mockResolvedValue([]);
      await expect(
        service.handleSend(
          { campaignId: 'campaign-1', targetId: 'target-1' },
          RETRY_LIMIT - 1,
        ),
      ).rejects.toThrow('only smtp down');
    });
  });

  it('использует домен страницы для landingUrl, если он задан', async () => {
    const t = baseTarget();
    (t.campaign as any).page = {
      slug: 'test-page',
      domain: { hostname: 'training.example.org' },
    };
    prisma.campaignTarget.findUnique.mockResolvedValue(t);
    const transport = {
      sendMail: jest.fn().mockResolvedValue({ messageId: 'm-3' }),
    };
    smtp.getTransportForCampaign.mockResolvedValue(transport);
    mjml.renderWithData.mockResolvedValue({
      html: '<p>{{landingPageUrl}}</p>',
      errors: [],
    });
    await service.handleSend(
      { campaignId: 'campaign-1', targetId: 'target-1' },
      0,
    );
    const sentHtml = transport.sendMail.mock.calls[0][0].html;
    expect(sentHtml).toContain(
      'https://training.example.org/lp/test-page?token=signed-token',
    );
  });

  describe('enqueueCampaign', () => {
    it('создаёт недостающие диспатчи пачкой, помечает заблокированных SKIPPED и ставит задачи батчами insert', async () => {
      prisma.campaign.findUnique.mockResolvedValue({
        id: 'campaign-1',
        sendRateLimit: 2,
        targets: [
          { id: 't1', employee: { email: 'one@example.com' } },
          { id: 't2', employee: { email: 'blocked@example.com' } },
          { id: 't3', employee: { email: 'two@example.com' } },
        ],
      });
      prisma.blocklistEntry.findMany.mockResolvedValue([
        { email: 'blocked@example.com' },
      ]);
      prisma.emailDispatch.findMany.mockResolvedValue([
        { id: 'd1', targetId: 't1', state: 'PENDING' },
        { id: 'd2', targetId: 't2', state: 'PENDING' },
        { id: 'd3', targetId: 't3', state: 'PENDING' },
      ]);
      prisma.emailDispatch.updateMany.mockImplementation(
        async ({ where }: any) => ({
          count: where.id.in.length,
        }),
      );

      const result = await service.enqueueCampaign('campaign-1');
      expect(result).toEqual({ enqueued: 2, skipped: 1 });
      expect(queue.send).not.toHaveBeenCalled();
      const jobs = queue.insert.mock.calls.flatMap((c: any) => c[1]);
      expect(jobs).toHaveLength(2);
      expect(jobs[0]).toEqual(
        expect.objectContaining({
          data: { campaignId: 'campaign-1', targetId: 't1' },
          startAfter: 0,
          retryLimit: QUEUE_RETRY_LIMIT,
        }),
      );
      expect(jobs[1].startAfter).toBe(30);
      expect(prisma.emailDispatch.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ state: 'SKIPPED' }),
        }),
      );
    });
  });
  it('вкладывает вложения шаблона в письмо и подставляет переменные в имя файла', async () => {
    const storage = mkdtempSync(join(tmpdir(), 'hmf-mailer-att-'));
    process.env.HMF_TEST_STORAGE = storage;
    mkdirSync(join(storage, 'attachments'), { recursive: true });
    writeFileSync(join(storage, 'attachments', 'a1'), 'PDF-CONTENT');
    try {
      const t = baseTarget();
      (t.campaign.template as any).attachments = [
        {
          name: 'Договор-{{lastName}}.txt',
          mime: 'text/plain',
          storagePath: 'attachments/a1',
        },
      ];
      prisma.campaignTarget.findUnique.mockResolvedValue(t);
      mjml.renderPlain.mockImplementation(
        (src: string, data: Record<string, string>) =>
          src.replace(
            /\{\{\s*(\w+)\s*\}\}/g,
            (_: string, key: string) => data[key] ?? '',
          ),
      );
      const transport = {
        sendMail: jest.fn().mockResolvedValue({ messageId: 'm-att' }),
      };
      smtp.getTransportForCampaign.mockResolvedValue(transport);
      await service.handleSend(
        { campaignId: 'campaign-1', targetId: 'target-1' },
        0,
      );
      const sent = transport.sendMail.mock.calls[0][0];
      expect(sent.attachments).toEqual([
        expect.objectContaining({
          filename: 'Договор-Петров.txt',
          contentType: 'text/plain',
        }),
      ]);
      expect(sent.attachments[0].content.toString()).toBe('PDF-CONTENT');
    } finally {
      delete process.env.HMF_TEST_STORAGE;
      rmSync(storage, { recursive: true, force: true });
    }
  });

  it('per-SMTP throttling в worker: при превышении лимита задача откладывается без сжигания попытки', async () => {
    const slots = (service as any).acquireSmtpSlot('smtp-1', 1);
    expect(slots.allowed).toBe(true);
    const denied = (service as any).acquireSmtpSlot('smtp-1', 1);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterSeconds).toBeGreaterThan(0);

    // Через handleSend: профиль с maxPerMinute=1, слот уже занят → reschedule
    smtp.get.mockResolvedValue({
      fromAddress: 'noreply@example.com',
      maxPerMinute: 1,
    });
    await service.handleSend(
      { campaignId: 'campaign-1', targetId: 'target-1' },
      0,
    );
    expect(smtp.getTransportForCampaign).not.toHaveBeenCalled();
    expect(queue.send).toHaveBeenCalledWith(
      SEND_QUEUE,
      expect.anything(),
      expect.objectContaining({ startAfter: expect.any(Number) }),
    );
  });

  it('enqueueCampaign учитывает min(лимит кампании, лимит SMTP) и окно рассылки', async () => {
    prisma.campaign.findUnique.mockResolvedValue({
      id: 'campaign-1',
      sendRateLimit: 60,
      smtpConfig: { maxPerMinute: 2 },
      sendWindow: {
        days: [1, 2, 3, 4, 5, 6, 7],
        timeFrom: '00:00',
        timeTo: '23:59',
        timezone: 'UTC',
      },
      targets: [
        { id: 't1', employee: { email: 'one@example.com' } },
        { id: 't2', employee: { email: 'two@example.com' } },
        { id: 't3', employee: { email: 'three@example.com' } },
      ],
    });
    prisma.blocklistEntry.findMany.mockResolvedValue([]);
    prisma.emailDispatch.findMany.mockResolvedValue([
      { id: 'd1', targetId: 't1', state: 'PENDING' },
      { id: 'd2', targetId: 't2', state: 'PENDING' },
      { id: 'd3', targetId: 't3', state: 'PENDING' },
    ]);
    prisma.emailDispatch.updateMany.mockImplementation(
      async ({ where }: any) => ({
        count: where.id.in.length,
      }),
    );
    const res = await service.enqueueCampaign('campaign-1');
    expect(res).toEqual({ enqueued: 3, skipped: 0 });
    const startAfters = queue.insert.mock.calls
      .flatMap((c: any) => c[1])
      .map((j: any) => j.startAfter);
    expect(startAfters[0]).toBe(0);
    expect(startAfters[1]).toBeGreaterThanOrEqual(29);
    expect(startAfters[1]).toBeLessThanOrEqual(31);
    expect(startAfters[2]).toBeGreaterThanOrEqual(59);
  });

  describe('пост-кампанийные уведомления', () => {
    function finishedCampaign(audience = 'SUBMITTED') {
      return {
        id: 'campaign-1',
        name: 'Кампания',
        status: 'FINISHED',
        deletedAt: null,
        postCampaignNotify: true,
        postCampaignAudience: audience,
        notificationsSentAt: null,
        smtpConfigId: 'smtp-1',
        trainingCourseUrl: null,
        targets: [
          {
            id: 't-sub',
            employeeId: 'e1',
            notifiedAt: null,
            events: [{ type: 'FORM_SUBMITTED' }],
          },
          {
            id: 't-click',
            employeeId: 'e2',
            notifiedAt: null,
            events: [{ type: 'LINK_CLICKED' }],
          },
          {
            id: 't-done',
            employeeId: 'e3',
            notifiedAt: new Date(),
            events: [{ type: 'FORM_SUBMITTED' }],
          },
        ],
      };
    }

    it('enqueue: только попавшиеся (SUBMITTED), уже уведомлённые пропускаются', async () => {
      prisma.campaign.findUnique.mockResolvedValue(
        finishedCampaign('SUBMITTED'),
      );
      const res = await service.enqueuePostCampaignNotifications('campaign-1');
      expect(res).toEqual({ queued: 1, total: 3 });
      expect(queue.insert.mock.calls[0][0]).toBe(NOTIFY_QUEUE);
      const jobs = queue.insert.mock.calls.flatMap((c: any) => c[1]);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toEqual(
        expect.objectContaining({
          data: { campaignId: 'campaign-1', targetId: 't-sub' },
          singletonKey: 'notify-t-sub',
        }),
      );
      expect(prisma.campaign.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'campaign-1' } }),
      );
    });

    it('enqueue: аудитория CLICKED включает и кликнувших', async () => {
      prisma.campaign.findUnique.mockResolvedValue(finishedCampaign('CLICKED'));
      const res = await service.enqueuePostCampaignNotifications('campaign-1');
      expect(res).toEqual({ queued: 2, total: 3 });
      const jobs = queue.insert.mock.calls.flatMap((c: any) => c[1]);
      expect(jobs).toHaveLength(2);
    });

    it('handlePostNotify: письмо с курсом, notifiedAt, событие и аудит; повторно не отправляет', async () => {
      prisma.campaignTarget.findUnique.mockResolvedValue({
        id: 't-sub',
        employeeId: 'e1',
        notifiedAt: null,
        employee: baseTarget().employee,
        campaign: {
          id: 'campaign-1',
          name: 'Кампания',
          status: 'FINISHED',
          deletedAt: null,
          smtpConfigId: 'smtp-1',
          trainingCourseUrl: null,
        },
      });
      await service.handlePostNotify(
        { campaignId: 'campaign-1', targetId: 't-sub' },
        0,
      );
      const sendMail = smtp.getTransportForCampaign.mock.results[0].value;
      await expect(sendMail).resolves.toBeDefined();
      const transport =
        await smtp.getTransportForCampaign.mock.results[0].value;
      expect(transport.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'ivan@example.com',
          subject: 'Уведомление: Кампания',
          html: expect.stringContaining('https://lms.example.org/course'),
        }),
      );
      expect(prisma.campaignTarget.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 't-sub', notifiedAt: null }),
          data: { notifyClaimedAt: expect.any(Date) },
        }),
      );
      expect(prisma.campaignTarget.update).toHaveBeenCalledWith({
        where: { id: 't-sub' },
        data: { notifiedAt: expect.any(Date), notifyClaimedAt: null },
      });
      expect(prisma.campaignEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ type: 'NOTIFICATION_SENT' }),
        }),
      );
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: 'campaign.notification_sent',
          }),
        }),
      );

      // повторный вызов: notifiedAt уже заполнен → ничего не отправляем
      prisma.campaignTarget.findUnique.mockResolvedValue({
        id: 't-sub',
        employeeId: 'e1',
        notifiedAt: new Date(),
        employee: baseTarget().employee,
        campaign: {
          id: 'campaign-1',
          name: 'Кампания',
          status: 'FINISHED',
          deletedAt: null,
          smtpConfigId: 'smtp-1',
        },
      });
      await service.handlePostNotify(
        { campaignId: 'campaign-1', targetId: 't-sub' },
        0,
      );
      expect(smtp.getTransportForCampaign).toHaveBeenCalledTimes(1);
    });
  });

  describe('V12-02: терминальные статусы, история попыток, sweeper', () => {
    it('FAILED/UNCERTAIN терминальны: повторный запуск задачи не отправляет письмо', async () => {
      for (const state of ['FAILED', 'UNCERTAIN']) {
        prisma.emailDispatchAttempt.create.mockClear();
        smtp.getTransportForCampaign.mockClear();
        prisma.emailDispatch.findUnique.mockResolvedValue({
          id: 'dispatch-1',
          state,
          attemptCount: RETRY_LIMIT,
        });
        await service.handleSend(
          { campaignId: 'campaign-1', targetId: 'target-1' },
          0,
        );
        expect(smtp.getTransportForCampaign).not.toHaveBeenCalled();
        expect(prisma.emailDispatchAttempt.create).not.toHaveBeenCalled();
      }
    });

    it('attemptCount >= RETRY_LIMIT при QUEUED: не отправляет, переводит в UNCERTAIN', async () => {
      prisma.emailDispatch.findUnique.mockResolvedValue({
        id: 'dispatch-1',
        state: 'QUEUED',
        attemptCount: RETRY_LIMIT,
      });
      await service.handleSend(
        { campaignId: 'campaign-1', targetId: 'target-1' },
        0,
      );
      expect(smtp.getTransportForCampaign).not.toHaveBeenCalled();
      expect(prisma.emailDispatch.update).toHaveBeenCalledWith({
        where: { id: 'dispatch-1' },
        data: {
          state: 'UNCERTAIN',
          outcome: 'UNKNOWN',
          lastError: 'retry_limit_reached',
        },
      });
    });

    it('3-я неудачная попытка: фиксирует историю попытки и FAILED/UNCERTAIN', async () => {
      prisma.emailDispatch.findUnique.mockResolvedValue({
        id: 'dispatch-1',
        state: 'QUEUED',
        attemptCount: 2,
      });
      prisma.emailDispatch.update.mockResolvedValueOnce({
        attemptCount: 3,
        state: 'SENDING',
      });
      smtp.getTransportForCampaign.mockResolvedValue({
        sendMail: jest
          .fn()
          .mockRejectedValue(new Error('550 mailbox unavailable')),
      });
      await expect(
        service.handleSend(
          { campaignId: 'campaign-1', targetId: 'target-1' },
          QUEUE_RETRY_LIMIT,
        ),
      ).rejects.toThrow('550 mailbox unavailable');
      expect(prisma.emailDispatchAttempt.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ attempt: 3, outcome: 'ACTIVE' }),
      });
      expect(prisma.emailDispatchAttempt.update).toHaveBeenCalledWith({
        where: { id: 'attempt-1' },
        data: expect.objectContaining({
          outcome: 'NOT_ACCEPTED',
          error: '550 mailbox unavailable',
          finishedAt: expect.any(Date),
        }),
      });
      expect(prisma.emailDispatch.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ state: 'FAILED' }),
        }),
      );
    });

    it('sweeper: зависший SENDING старше порога → UNCERTAIN + история + аудит', async () => {
      prisma.emailDispatch.findMany.mockResolvedValue([
        { id: 'dispatch-old', campaignId: 'campaign-1' },
      ]);
      prisma.emailDispatch.updateMany.mockResolvedValueOnce({ count: 1 });
      const now = new Date('2026-12-20T12:00:00Z');
      const res = await service.reconcileStaleDispatches(now);
      expect(res).toEqual({ reconciled: 1 });
      expect(prisma.emailDispatch.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            state: 'SENDING',
            claimedAt: { lt: expect.any(Date) },
          }),
        }),
      );
      expect(prisma.emailDispatch.updateMany).toHaveBeenCalledWith({
        where: { id: 'dispatch-old', state: 'SENDING' },
        data: {
          state: 'UNCERTAIN',
          outcome: 'UNKNOWN',
          lastError: 'stale_timeout',
        },
      });
      expect(prisma.emailDispatchAttempt.updateMany).toHaveBeenCalledWith({
        where: { dispatchId: 'dispatch-old', outcome: 'ACTIVE' },
        data: { outcome: 'UNKNOWN', error: 'stale_timeout', finishedAt: now },
      });
      expect(prisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'campaign.dispatch_reconciled',
          entityId: 'dispatch-old',
        }),
      });
    });
  });

  it('V12-01: переписывает HTML-ссылки письма на /t/redirect, исключая /t/report, mailto и относительные', async () => {
    mjml.renderWithData.mockResolvedValue({
      html:
        '<p>{{landingPageUrl}} {{reportPhishingUrl}}</p>' +
        '<a href="{{landingPageUrl}}">landing</a>' +
        '<a href="https://external.example/path?a=1&amp;b=2">ext</a>' +
        '<a href="mailto:test@example.org">mail</a>' +
        '<a href="#anchor">anchor</a>' +
        '<a href="/relative">rel</a></body>',
      errors: [],
    });
    const transport = {
      sendMail: jest.fn().mockResolvedValue({ messageId: 'm-links' }),
    };
    smtp.getTransportForCampaign.mockResolvedValue(transport);
    await service.handleSend(
      { campaignId: 'campaign-1', targetId: 'target-1' },
      0,
    );
    const html = transport.sendMail.mock.calls[0][0].html;
    const redirects =
      html.match(/\/t\/redirect\?token=signed-token&amp;to=[^"]+/g) || [];
    expect(redirects.length).toBe(2);
    expect(html).toContain(
      'token=signed-token&amp;to=' +
        encodeURIComponent('https://external.example/path?a=1&b=2'),
    );
    expect(html).toContain(
      'token=signed-token&amp;to=' +
        encodeURIComponent(
          'https://app.example.com/lp/test-page?token=signed-token',
        ),
    );
    expect(html).toMatch(/href="mailto:test@example.org"/);
    expect(html).toMatch(/href="#anchor"/);
    expect(html).toMatch(/href="\/relative"/);
    // report-ссылка в тексте осталась без обёртки /t/redirect
    expect(html).toContain(
      'https://app.example.com/t/report?token=signed-token',
    );
    expect(signer.signRedirect).toHaveBeenCalledWith(
      'tok-1',
      'https://external.example/path?a=1&b=2',
    );
  });

  describe('Атомарность и защита от дублей (аудит надёжности)', () => {
    it('атомарный захват: P2025 на переходе в SENDING → письмо и событие не отправляются', async () => {
      const err: any = new Error('Record not found');
      err.code = 'P2025';
      prisma.emailDispatch.update.mockRejectedValueOnce(err);
      await service.handleSend(
        { campaignId: 'campaign-1', targetId: 'target-1' },
        0,
      );
      expect(smtp.getTransportForCampaign).not.toHaveBeenCalled();
      expect(prisma.campaignEvent.create).not.toHaveBeenCalled();
    });

    it('два параллельных handleSend вызывают sendMail ровно один раз', async () => {
      let state = 'QUEUED';
      prisma.emailDispatch.findUnique.mockImplementation(async () => ({
        id: 'dispatch-1',
        state,
        attemptCount: state === 'SENDING' ? 1 : 0,
      }));
      prisma.emailDispatch.update.mockImplementation(
        async ({ where, data }: any) => {
          if (Array.isArray(where.state?.in)) {
            if (state !== 'QUEUED' && state !== 'PENDING') {
              const err: any = new Error('Record not found');
              err.code = 'P2025';
              throw err;
            }
            state = 'SENDING';
            return { attemptCount: 1 };
          }
          state = data.state;
          return { state };
        },
      );
      const sendMail = jest
        .fn()
        .mockImplementation(
          () =>
            new Promise((resolve) =>
              setTimeout(() => resolve({ messageId: 'm-1' }), 20),
            ),
        );
      smtp.getTransportForCampaign.mockResolvedValue({ sendMail });
      await Promise.all([
        service.handleSend(
          { campaignId: 'campaign-1', targetId: 'target-1' },
          0,
        ),
        service.handleSend(
          { campaignId: 'campaign-1', targetId: 'target-1' },
          0,
        ),
      ]);
      expect(sendMail).toHaveBeenCalledTimes(1);
      expect(state).toBe('SENT');
    });

    it('DRAFT после частичного сбоя start() откладывает задачу без SKIPPED и отправляет после повторного запуска', async () => {
      const t = baseTarget();
      (t.campaign as any).status = 'DRAFT';
      prisma.campaignTarget.findUnique.mockResolvedValue(t);
      await service.handleSend(
        { campaignId: 'campaign-1', targetId: 'target-1' },
        0,
      );
      expect(smtp.getTransportForCampaign).not.toHaveBeenCalled();
      expect(prisma.emailDispatch.update).not.toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ state: 'SKIPPED' }),
        }),
      );
      expect(queue.send).toHaveBeenCalledWith(
        SEND_QUEUE,
        expect.anything(),
        expect.objectContaining({ startAfter: 60 }),
      );
      (t.campaign as any).status = 'RUNNING';
      await service.handleSend(
        { campaignId: 'campaign-1', targetId: 'target-1' },
        0,
      );
      expect(smtp.getTransportForCampaign).toHaveBeenCalledTimes(1);
    });

    it('вне окна рассылки задача переставляется на начало окна без отправки и захвата', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-23T22:00:00Z')); // среда 22:00 UTC
      try {
        const t = baseTarget();
        (t.campaign as any).sendWindow = {
          days: [1, 2, 3, 4, 5, 6, 7],
          timeFrom: '09:00',
          timeTo: '18:00',
          timezone: 'UTC',
        };
        prisma.campaignTarget.findUnique.mockResolvedValue(t);
        await service.handleSend(
          { campaignId: 'campaign-1', targetId: 'target-1' },
          0,
        );
        expect(smtp.getTransportForCampaign).not.toHaveBeenCalled();
        expect(queue.send).toHaveBeenCalledWith(
          SEND_QUEUE,
          expect.anything(),
          expect.objectContaining({ startAfter: 11 * 3600 }),
        );
        expect(prisma.emailDispatchAttempt.create).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('таймаут на последней попытке не уходит в failover: state UNCERTAIN без дубля через резервный SMTP', async () => {
      smtp.getTransportForCampaign.mockResolvedValue({
        sendMail: jest
          .fn()
          .mockRejectedValue(new Error('ETIMEDOUT: connection timeout')),
      });
      smtp.listIdsExcept.mockResolvedValue(['smtp-2']);
      prisma.emailDispatch.findUnique.mockResolvedValue({
        id: 'dispatch-1',
        state: 'QUEUED',
        attemptCount: RETRY_LIMIT - 1,
      });
      prisma.emailDispatch.update.mockResolvedValueOnce({
        attemptCount: RETRY_LIMIT,
        state: 'SENDING',
      });
      await expect(
        service.handleSend(
          { campaignId: 'campaign-1', targetId: 'target-1' },
          RETRY_LIMIT - 1,
        ),
      ).rejects.toThrow('ETIMEDOUT');
      expect(smtp.listIdsExcept).not.toHaveBeenCalled();
      expect(smtp.getTransportForCampaign).toHaveBeenCalledTimes(1);
      expect(prisma.emailDispatch.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            state: 'UNCERTAIN',
            outcome: 'UNKNOWN',
          }),
        }),
      );
    });

    it('постоянная ошибка SMTP 5xx (responseCode 550): сразу FAILED без failover и без повторов pg-boss', async () => {
      const sendMail = jest.fn().mockRejectedValue(
        Object.assign(new Error('550 5.1.1 User unknown'), {
          responseCode: 550,
        }),
      );
      smtp.getTransportForCampaign.mockResolvedValue({ sendMail });
      smtp.listIdsExcept.mockResolvedValue(['smtp-2']);
      await service.handleSend(
        { campaignId: 'campaign-1', targetId: 'target-1' },
        0,
      );
      expect(sendMail).toHaveBeenCalledTimes(1);
      expect(smtp.listIdsExcept).not.toHaveBeenCalled();
      expect(prisma.emailDispatch.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            state: 'FAILED',
            outcome: 'NOT_ACCEPTED',
          }),
        }),
      );
    });

    it('retryDispatch атомарен: из двух параллельных вызовов задачу в очередь ставит только победитель', async () => {
      const d = {
        id: 'dispatch-1',
        targetId: 'target-1',
        state: 'FAILED',
        attemptCount: 2,
        campaign: { status: 'RUNNING' },
      };
      prisma.emailDispatch.findFirst.mockResolvedValue(d);
      let state = 'FAILED';
      prisma.emailDispatch.update.mockImplementation(async ({ data }: any) => {
        if (state !== 'FAILED' && state !== 'UNCERTAIN') {
          const err: any = new Error('Record not found');
          err.code = 'P2025';
          throw err;
        }
        state = data.state;
        return { state };
      });
      const res = await Promise.all([
        service.retryDispatch('campaign-1', 'dispatch-1'),
        service.retryDispatch('campaign-1', 'dispatch-1'),
      ]);
      expect(res.filter((r) => r.retried)).toHaveLength(1);
      expect(
        res.filter((r) => !r.retried && r.reason === 'not_failed'),
      ).toHaveLength(1);
      expect(queue.send).toHaveBeenCalledTimes(1);
    });

    it('handlePostNotify: занятая аренда (updateMany count=0) не отправляет SMTP и ставит отложенную проверку; ошибка SMTP сбрасывает аренду', async () => {
      const targetRow = {
        id: 't-sub',
        employeeId: 'e1',
        notifiedAt: null,
        notifyClaimedAt: null,
        employee: baseTarget().employee,
        campaign: {
          id: 'campaign-1',
          name: 'Кампания',
          status: 'FINISHED',
          deletedAt: null,
          smtpConfigId: 'smtp-1',
          trainingCourseUrl: null,
        },
      };
      prisma.campaignTarget.findUnique.mockResolvedValue(targetRow);
      prisma.campaignTarget.updateMany.mockResolvedValueOnce({ count: 0 });
      await service.handlePostNotify(
        { campaignId: 'campaign-1', targetId: 't-sub' },
        0,
      );
      expect(smtp.getTransportForCampaign).not.toHaveBeenCalled();
      expect(queue.send).toHaveBeenCalledWith(
        NOTIFY_QUEUE,
        { campaignId: 'campaign-1', targetId: 't-sub' },
        expect.objectContaining({ startAfter: 60, retryLimit: 1 }),
      );

      // Ошибка самого SMTP → аренда освобождается (notifyClaimedAt: null) и ошибка уходит в pg-boss retry.
      prisma.campaignTarget.updateMany.mockClear();
      prisma.campaignTarget.updateMany.mockResolvedValue({ count: 1 });
      const sendMail = jest
        .fn()
        .mockRejectedValue(new Error('SMTP 451 temporary'));
      smtp.getTransportForCampaign.mockResolvedValue({ sendMail });
      await expect(
        service.handlePostNotify(
          { campaignId: 'campaign-1', targetId: 't-sub' },
          0,
        ),
      ).rejects.toThrow('SMTP 451');
      expect(prisma.campaignTarget.updateMany).toHaveBeenLastCalledWith({
        where: { id: 't-sub', notifiedAt: null },
        data: { notifyClaimedAt: null },
      });
    });

    it('handlePostNotify: сбой записи события в БД ПОСЛЕ принятого SMTP не пересылает письмо и не отпускает аренду', async () => {
      prisma.campaignTarget.findUnique.mockResolvedValue({
        id: 't-sub',
        employeeId: 'e1',
        notifiedAt: null,
        notifyClaimedAt: null,
        employee: baseTarget().employee,
        campaign: {
          id: 'campaign-1',
          name: 'Кампания',
          status: 'FINISHED',
          deletedAt: null,
          smtpConfigId: 'smtp-1',
          trainingCourseUrl: null,
        },
      });
      const sendMail = jest.fn().mockResolvedValue({ messageId: 'm-ok' });
      smtp.getTransportForCampaign.mockResolvedValue({ sendMail });
      prisma.campaignEvent.create.mockRejectedValueOnce(
        new Error('transient db error'),
      );

      // Не должно reject — иначе pg-boss retry отправит письмо повторно.
      await expect(
        service.handlePostNotify(
          { campaignId: 'campaign-1', targetId: 't-sub' },
          0,
        ),
      ).resolves.toBeUndefined();
      expect(sendMail).toHaveBeenCalledTimes(1);
      const releaseCalls = prisma.campaignTarget.updateMany.mock.calls.filter(
        (c: any) => c[0]?.data?.notifyClaimedAt === null,
      );
      expect(releaseCalls).toHaveLength(0);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('handlePostNotify: претендует на протухшую аренду старше 5 минут (OR по leaseCutoff в claim)', async () => {
      prisma.campaignTarget.findUnique.mockResolvedValue({
        id: 't-sub',
        employeeId: 'e1',
        notifiedAt: null,
        notifyClaimedAt: new Date(Date.now() - 10 * 60 * 1000),
        employee: baseTarget().employee,
        campaign: {
          id: 'campaign-1',
          name: 'Кампания',
          status: 'FINISHED',
          deletedAt: null,
          smtpConfigId: 'smtp-1',
          trainingCourseUrl: null,
        },
      });
      await service.handlePostNotify(
        { campaignId: 'campaign-1', targetId: 't-sub' },
        0,
      );
      const claimWhere =
        prisma.campaignTarget.updateMany.mock.calls[0][0].where;
      expect(claimWhere.OR).toEqual([
        { notifyClaimedAt: null },
        { notifyClaimedAt: { lt: expect.any(Date) } },
      ]);
      expect(prisma.campaignTarget.update).toHaveBeenCalledTimes(1);
    });

    it('retryDispatch: при сбое постановки задачи в очередь возвращает доставку в прежний FAILED и бросает 503', async () => {
      prisma.emailDispatch.findFirst.mockResolvedValue({
        id: 'dispatch-1',
        targetId: 'target-1',
        state: 'FAILED',
        outcome: 'NOT_ACCEPTED',
        attemptCount: 3,
        lastError: '550 mailbox unavailable',
        claimedAt: null,
        campaign: { id: 'campaign-1', status: 'RUNNING' },
      });
      prisma.emailDispatch.update.mockResolvedValueOnce({});
      queue.send.mockRejectedValueOnce(new Error('pg-boss connection lost'));

      await expect(
        service.retryDispatch('campaign-1', 'dispatch-1'),
      ).rejects.toMatchObject({ status: 503 });
      expect(prisma.emailDispatch.updateMany).toHaveBeenCalledWith({
        where: { id: 'dispatch-1', state: 'QUEUED' },
        data: expect.objectContaining({
          state: 'FAILED',
          outcome: 'NOT_ACCEPTED',
          attemptCount: 3,
          lastError: '550 mailbox unavailable',
        }),
      });
    });
  });
});
