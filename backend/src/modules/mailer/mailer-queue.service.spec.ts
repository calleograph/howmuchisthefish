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
        update: jest.fn().mockResolvedValue({}),
        create: jest
          .fn()
          .mockResolvedValue({ id: 'dispatch-1', state: 'PENDING' }),
        upsert: jest
          .fn()
          .mockResolvedValue({ id: 'dispatch-1', state: 'PENDING' }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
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
    };
    prisma.campaignTarget.update = jest.fn().mockResolvedValue({});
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
    signer = { signToken: jest.fn().mockReturnValue('signed-token') };
    queue = {
      createQueue: jest.fn(),
      work: jest.fn(),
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
    it('создаёт dispatch, помечает заблокированных SKIPPED и ставит задачи с учётом rate limit', async () => {
      prisma.campaign.findUnique.mockResolvedValue({
        id: 'campaign-1',
        sendRateLimit: 2, // 30 секунд между письмами
        targets: [
          { id: 't1', employee: { email: 'one@example.com' } },
          { id: 't2', employee: { email: 'blocked@example.com' } },
          { id: 't3', employee: { email: 'two@example.com' } },
        ],
      });
      prisma.blocklistEntry.findMany.mockResolvedValue([
        { email: 'blocked@example.com' },
      ]);
      prisma.emailDispatch.upsert
        .mockResolvedValueOnce({ id: 'd1', state: 'PENDING' })
        .mockResolvedValueOnce({ id: 'd2', state: 'PENDING' })
        .mockResolvedValueOnce({ id: 'd3', state: 'PENDING' });

      const result = await service.enqueueCampaign('campaign-1');
      expect(result).toEqual({ enqueued: 2, skipped: 1 });
      expect(queue.send).toHaveBeenCalledTimes(2);
      expect(queue.send.mock.calls[0][2]).toEqual(
        expect.objectContaining({ startAfter: 0, retryLimit: 3 }),
      );
      expect(queue.send.mock.calls[1][2]).toEqual(
        expect.objectContaining({ startAfter: 30 }),
      );
      expect(prisma.emailDispatch.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'd2' },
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
    prisma.emailDispatch.upsert
      .mockResolvedValueOnce({ id: 'd1', state: 'PENDING' })
      .mockResolvedValueOnce({ id: 'd2', state: 'PENDING' })
      .mockResolvedValueOnce({ id: 'd3', state: 'PENDING' });
    const res = await service.enqueueCampaign('campaign-1');
    expect(res).toEqual({ enqueued: 3, skipped: 0 });
    const startAfters = queue.send.mock.calls.map((c: any) => c[2].startAfter);
    expect(startAfters[0]).toBe(0);
    expect(startAfters[1]).toBeGreaterThanOrEqual(29); // 2 письма/мин → 30 c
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
      expect(queue.send).toHaveBeenCalledWith(
        NOTIFY_QUEUE,
        { campaignId: 'campaign-1', targetId: 't-sub' },
        expect.objectContaining({ singletonKey: 'notify-t-sub' }),
      );
      expect(prisma.campaign.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'campaign-1' } }),
      );
    });

    it('enqueue: аудитория CLICKED включает и кликнувших', async () => {
      prisma.campaign.findUnique.mockResolvedValue(finishedCampaign('CLICKED'));
      const res = await service.enqueuePostCampaignNotifications('campaign-1');
      expect(res).toEqual({ queued: 2, total: 3 });
      expect(queue.send).toHaveBeenCalledTimes(2);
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
      expect(prisma.campaignTarget.update).toHaveBeenCalledWith({
        where: { id: 't-sub' },
        data: { notifiedAt: expect.any(Date) },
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
});
