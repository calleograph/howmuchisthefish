jest.mock('pg-boss', () => ({ PgBoss: class PgBoss {} }));
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('../mailer/mailer-queue.service', () => ({
  MailerQueueService: class MailerQueueService {},
}));
jest.mock('../auth/auth.service', () => ({
  AuthService: class AuthService {},
}));
jest.mock('../integrations/webhooks.service', () => ({
  WebhooksService: class WebhooksService {},
}));

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CampaignsService } from './campaigns.service';
import { assertTransitionAllowed } from './campaign-state-machine';

describe('CampaignsService — планировщик, follow-up, аудитория, жизненный цикл', () => {
  let prisma: any;
  let mailer: any;
  let auth: any;
  let webhooks: any;
  let service: CampaignsService;

  const draftCampaign = (overrides: any = {}) => ({
    id: 'c1',
    name: 'Кампания',
    status: 'DRAFT',
    templateId: 'tpl1',
    pageId: 'p1',
    smtpConfigId: 's1',
    trainingCourseId: null,
    sendRateLimit: 10,
    allowedDomainsOverride: null,
    postActions: [],
    archivedAt: null,
    deletedAt: null,
    startedAt: null,
    targets: [],
    followUpRules: [],
    template: {},
    page: {},
    smtpConfig: { id: 's1', passwordEnc: 'enc', name: 'SMTP' },
    ...overrides,
    _count: overrides._count ?? { targets: (overrides.targets ?? []).length },
  });

  beforeEach(() => {
    prisma = {
      campaign: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(draftCampaign()),
        create: jest.fn(async ({ data }: any) => ({ id: 'c1', ...data })),
        update: jest.fn(async ({ data }: any) => ({ id: 'c1', ...data })),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      campaignTarget: {
        upsert: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn(),
        createMany: jest.fn(async () => ({ count: 1 })),
        count: jest.fn().mockResolvedValue(0),
      },
      campaignEvent: {
        groupBy: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }: any) => ({ id: 'ev-new', ...data })),
      },
      emailDispatch: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn(),
        update: jest.fn(async ({ data }: any) => ({
          id: 'd1',
          attemptCount: 2,
          ...data,
        })),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      emailDispatchAttempt: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        create: jest.fn(async ({ data }: any) => ({ id: 'att1', ...data })),
      },
      $transaction: jest.fn(async (ops: any) =>
        typeof ops === 'function' ? ops(prisma) : Promise.all(ops),
      ),
      employee: { findMany: jest.fn().mockResolvedValue([]) },
      group: { findMany: jest.fn().mockResolvedValue([]) },
      employeeGroup: { findMany: jest.fn().mockResolvedValue([]) },
      blocklistEntry: { findMany: jest.fn().mockResolvedValue([]) },
      mailTemplate: { findUnique: jest.fn(async () => ({ id: 'tpl1' })) },
      landingPage: { findUnique: jest.fn(async () => ({ id: 'p1' })) },
      trainingCourse: { findUnique: jest.fn(async () => ({ id: 'tr1' })) },
      smtpConfig: { findUnique: jest.fn(async () => ({ id: 's1' })) },
      followUpRule: {
        create: jest.fn(async ({ data }: any) => ({ id: 'rule1', ...data })),
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        update: jest.fn(async ({ data }: any) => ({ id: 'rule1', ...data })),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      emailDispatchRetryRequest: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }: any) => data),
      },
    };
    mailer = {
      enqueueCampaign: jest.fn().mockResolvedValue({ enqueued: 1, skipped: 0 }),
      skipPendingDispatches: jest.fn().mockResolvedValue(undefined),
      retryDispatch: jest.fn().mockResolvedValue({ retried: true }),
    };
    auth = { audit: jest.fn().mockResolvedValue(undefined) };
    webhooks = { emit: jest.fn().mockResolvedValue(undefined) };
    service = new CampaignsService(prisma, mailer, auth, webhooks);
  });

  describe('FSM', () => {
    it('разрешает только описанные переходы', () => {
      expect(() => assertTransitionAllowed('DRAFT', 'RUNNING')).not.toThrow();
      expect(() => assertTransitionAllowed('FINISHED', 'RUNNING')).toThrow(
        BadRequestException,
      );
      expect(() => assertTransitionAllowed('SCHEDULED', 'DRAFT')).not.toThrow();
    });

    it('scheduled-кампания в будущем не стартует, в прошлом — стартует', async () => {
      prisma.campaign.findMany.mockResolvedValue([{ id: 'c1' }]);
      prisma.campaign.findFirst.mockResolvedValue(
        draftCampaign({ status: 'DRAFT', targets: [{ id: 't1' }] }),
      );
      mailer.enqueueCampaign.mockResolvedValue({ enqueued: 2, skipped: 0 });
      const res = await service.tick(new Date('2026-01-01T00:00:00Z'));
      expect(res.started).toBe(1);
      expect(prisma.campaign.updateMany).toHaveBeenCalledWith({
        where: { id: 'c1', status: 'SCHEDULED' },
        data: { status: 'DRAFT' },
      });
      expect(mailer.enqueueCampaign).toHaveBeenCalledWith('c1');
      expect(prisma.campaign.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'RUNNING' }),
        }),
      );
    });

    it('если кампанию уже забрал другой воркер (count=0) — не стартует', async () => {
      prisma.campaign.findMany.mockResolvedValue([{ id: 'c1' }]);
      prisma.campaign.updateMany.mockResolvedValue({ count: 0 });
      const res = await service.tick();
      expect(res.started).toBe(0);
      expect(mailer.enqueueCampaign).not.toHaveBeenCalled();
    });

    it('start без получателей отклоняется', async () => {
      await expect(service.start('c1')).rejects.toThrow('нет получателей');
      expect(mailer.enqueueCampaign).not.toHaveBeenCalled();
    });

    it('finish останавливает незавершённые доставки и шлёт вебхук', async () => {
      prisma.campaign.findFirst.mockResolvedValue(
        draftCampaign({ status: 'RUNNING', targets: [{}] }),
      );
      const res: any = await service.finish('c1', 'admin-1');
      expect(res.status).toBe('FINISHED');
      expect(mailer.skipPendingDispatches).toHaveBeenCalledWith(
        'c1',
        'campaign_finished',
      );
      expect(webhooks.emit).toHaveBeenCalledWith(
        'campaign.finished',
        expect.objectContaining({ campaignId: 'c1' }),
      );
    });

    it('archive разрешён только для FINISHED; softDelete запрещён для RUNNING', async () => {
      prisma.campaign.findFirst.mockResolvedValue(
        draftCampaign({ status: 'RUNNING' }),
      );
      await expect(service.archive('c1')).rejects.toThrow('завершённую');
      await expect(service.softDelete('c1')).rejects.toThrow('завершите');
      prisma.campaign.findFirst.mockResolvedValue(
        draftCampaign({ status: 'FINISHED' }),
      );
      await expect(service.archive('c1')).resolves.toEqual(
        expect.objectContaining({ archivedAt: expect.any(Date) }),
      );
    });

    it('unarchive снимает archivedAt и пишет аудит; повтор идемпотентен без лишнего аудита', async () => {
      prisma.campaign.findFirst.mockResolvedValue(
        draftCampaign({
          status: 'FINISHED',
          archivedAt: new Date('2026-01-01T00:00:00Z'),
        }),
      );
      const res: any = await service.unarchive('c1', 'admin-1', '10.0.0.1');
      expect(res.archivedAt).toBeNull();
      expect(prisma.campaign.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { archivedAt: null },
      });
      expect(auth.audit).toHaveBeenCalledWith(
        'admin-1',
        'campaign.unarchived',
        'Campaign',
        'c1',
        null,
        '10.0.0.1',
      );
      auth.audit.mockClear();
      prisma.campaign.update.mockClear();
      prisma.campaign.findFirst.mockResolvedValue(
        draftCampaign({ status: 'FINISHED', archivedAt: null }),
      );
      const again: any = await service.unarchive('c1', 'admin-1');
      expect(again.archivedAt).toBeNull();
      expect(prisma.campaign.update).not.toHaveBeenCalled();
      expect(auth.audit).not.toHaveBeenCalled();
    });
  });

  describe('аудитория и исключения', () => {
    it('исключает сотрудников из excludeEmployeeIds, excludeGroupIds и чёрного списка', async () => {
      const emp = (id: string, email: string) => ({
        id,
        email,
        isActive: true,
      });
      const allEmployees = [
        emp('e1', 'one@example.org'),
        emp('e2', 'two@example.org'),
        emp('e3', 'blocked@example.org'),
        emp('e4', 'excluded@example.org'),
        emp('e5', 'group-excluded@example.org'),
      ];
      prisma.employee.findMany.mockImplementation(async ({ where }: any) =>
        allEmployees.filter((e) =>
          where?.id?.in ? where.id.in.includes(e.id) : true,
        ),
      );
      prisma.group.findMany.mockResolvedValue([{ id: 'g-child' }]);
      prisma.employeeGroup.findMany.mockResolvedValue([{ employeeId: 'e5' }]);
      prisma.blocklistEntry.findMany.mockResolvedValue([
        { email: 'blocked@example.org' },
      ]);

      const res = await service.addTargets('c1', {
        employeeIds: ['e1', 'e2', 'e3', 'e4'],
        groupIds: ['g-root'],
        excludeEmployeeIds: ['e4'],
        excludeGroupIds: ['g-excl'],
      });

      // e4 исключён явно, e5 — через группу, e3 — чёрный список; остаются e1, e2
      expect(res).toEqual({ added: 2, skippedByDomain: 0, skippedBlocked: 1 });
      const upsertedIds = prisma.campaignTarget.upsert.mock.calls
        .map((c: any) => c[0].create.employeeId)
        .sort();
      expect(upsertedIds).toEqual(['e1', 'e2']);
    });

    it('нельзя добавлять получателей в запущенную кампанию', async () => {
      prisma.campaign.findFirst.mockResolvedValue(
        draftCampaign({ status: 'RUNNING' }),
      );
      await expect(
        service.addTargets('c1', { employeeIds: ['e1'] }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('follow-up', () => {
    it('создаёт правило с runAt = now + delayHours для RUNNING и FINISHED', async () => {
      prisma.campaign.findFirst.mockResolvedValue(
        draftCampaign({ status: 'RUNNING' }),
      );
      const rule = await service.createFollowUp(
        'c1',
        { audience: 'COMPROMISED', delayHours: 2, autoStart: true },
        'admin-1',
      );
      expect(rule.audience).toBe('COMPROMISED');
      expect(rule.delayHours).toBe(2);
      expect(rule.autoStart).toBe(true);
      expect(rule.runAt.getTime()).toBeGreaterThan(Date.now() + 3600 * 1000);
      expect(auth.audit).toHaveBeenCalledWith(
        'admin-1',
        'campaign.followup_scheduled',
        'FollowUpRule',
        'rule1',
        expect.anything(),
        undefined,
      );

      prisma.campaign.findFirst.mockResolvedValue(
        draftCampaign({ status: 'FINISHED' }),
      );
      await expect(
        service.createFollowUp(
          'c1',
          { audience: 'ALL', delayHours: 1 },
          'admin-1',
        ),
      ).resolves.toMatchObject({ audience: 'ALL' });
    });

    it('отклоняет создание правила для DRAFT и SCHEDULED без записи в БД', async () => {
      for (const status of ['DRAFT', 'SCHEDULED']) {
        prisma.campaign.findFirst.mockResolvedValue(draftCampaign({ status }));
        prisma.followUpRule.create.mockClear();
        await expect(
          service.createFollowUp('c1', { audience: 'ALL' }, 'admin-1'),
        ).rejects.toThrow(BadRequestException);
        await expect(
          service.createFollowUp('c1', { audience: 'ALL' }, 'admin-1'),
        ).rejects.toThrow('RUNNING/FINISHED');
        expect(prisma.followUpRule.create).not.toHaveBeenCalled();
      }
    });

    it('materializeFollowUp не срабатывает на незавершённом родителе', async () => {
      prisma.followUpRule.findUnique.mockResolvedValue({
        id: 'rule1',
        status: 'PENDING',
        audience: 'ALL',
        contentMode: 'same',
        autoStart: false,
        delayHours: 1,
        parentCampaign: draftCampaign({ id: 'parent1', status: 'RUNNING' }),
      });
      const child = await service.materializeFollowUp('rule1');
      expect(child).toBeNull();
      expect(prisma.campaign.create).not.toHaveBeenCalled();
      expect(prisma.followUpRule.update).not.toHaveBeenCalled();
    });

    it('COMPROMISED: дочерняя кампания создаётся с целями по кликнувшим/отправившим форму, autoStart запускает её', async () => {
      prisma.followUpRule.findUnique.mockResolvedValue({
        id: 'rule1',
        status: 'PENDING',
        audience: 'COMPROMISED',
        contentMode: 'same',
        autoStart: true,
        delayHours: 1,
        parentCampaign: draftCampaign({
          id: 'parent1',
          status: 'FINISHED',
          name: 'Родитель',
          postActions: [{ type: 'training' }],
        }),
      });
      prisma.campaignTarget.findMany.mockResolvedValue([
        { employeeId: 'e1' },
        { employeeId: 'e2' },
        { employeeId: 'e1' },
      ]);
      prisma.employee.findMany.mockResolvedValue([
        { id: 'e1', email: 'one@example.org' },
        { id: 'e2', email: 'blocked@example.org' },
      ]);
      prisma.blocklistEntry.findMany.mockResolvedValue([
        { email: 'blocked@example.org' },
      ]);
      prisma.campaign.create.mockResolvedValue({ id: 'child1' });
      const startSpy = jest
        .spyOn(service, 'start')
        .mockResolvedValue({} as any);

      const child = await service.materializeFollowUp('rule1');
      expect(child).toEqual({ id: 'child1' });
      expect(prisma.campaignTarget.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            campaignId: 'parent1',
            events: {
              some: { type: { in: ['LINK_CLICKED', 'FORM_SUBMITTED'] } },
            },
          }),
        }),
      );
      const createArg = prisma.campaign.create.mock.calls[0][0].data;
      expect(createArg.name).toBe('Follow-up: Родитель');
      expect(createArg.postActions).toEqual([{ type: 'training' }]);
      expect(createArg.targets.create).toEqual([
        expect.objectContaining({
          employeeId: 'e1',
          sourceCampaignId: 'parent1',
        }),
      ]);
      expect(prisma.followUpRule.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'DONE',
            createdCampaignId: 'child1',
          }),
        }),
      );
      expect(startSpy).toHaveBeenCalledWith('child1');
    });

    it('NON_OPENERS выбирает получивших, но не открывших', async () => {
      prisma.followUpRule.findUnique.mockResolvedValue({
        id: 'rule2',
        status: 'PENDING',
        audience: 'NON_OPENERS',
        contentMode: 'empty',
        autoStart: false,
        delayHours: 1,
        parentCampaign: draftCampaign({ id: 'parent1', status: 'FINISHED' }),
      });
      const child = await service.materializeFollowUp('rule2');
      expect(child).toBeNull(); // нет сотрудников → FAILED
      expect(prisma.campaignTarget.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            campaignId: 'parent1',
            events: {
              some: { type: 'EMAIL_SENT' },
              none: { type: 'EMAIL_OPENED' },
            },
          }),
        }),
      );
      expect(prisma.followUpRule.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'FAILED' }),
        }),
      );
    });

    it('tick материализует созревшие правила только завершённого родителя', async () => {
      prisma.followUpRule.findMany.mockResolvedValue([{ id: 'rule1' }]);
      const matSpy = jest
        .spyOn(service, 'materializeFollowUp')
        .mockResolvedValue({ id: 'child1' } as any);
      const res = await service.tick();
      expect(res.followUps).toBe(1);
      expect(matSpy).toHaveBeenCalledWith('rule1');
      expect(prisma.followUpRule.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: 'PENDING',
            parentCampaign: { status: 'FINISHED' },
          }),
        }),
      );
    });
  });

  describe('retryDispatchesBatch', () => {
    beforeEach(() => {
      prisma.campaign.findFirst.mockResolvedValue(
        draftCampaign({ status: 'RUNNING' }),
      );
      prisma.emailDispatchRetryRequest.findUnique.mockResolvedValue(null);
      prisma.emailDispatchRetryRequest.create.mockImplementation(
        async ({ data }: any) => data,
      );
    });

    it('ограничивает requestedIds первой 500 и возвращает remaining без отрицательных skipped', async () => {
      const requestedIds = Array.from({ length: 620 }, (_, i) =>
        String(i).padStart(4, '0'),
      );
      prisma.emailDispatch.findMany.mockResolvedValue([
        { id: '0000', state: 'FAILED' },
        { id: '0001', state: 'UNCERTAIN' },
        { id: '0002', state: 'SENT' },
      ]);
      prisma.emailDispatch.count.mockResolvedValue(17);
      mailer.retryDispatch.mockResolvedValue({ retried: true });
      const res: any = await service.retryDispatchesBatch(
        'c1',
        { requestId: 'r1', dispatchIds: requestedIds },
        'admin-1',
      );
      const arg = prisma.emailDispatch.findMany.mock.calls.at(-1)[0];
      expect(arg.take).toBe(500);
      expect(arg.where.id.in).toHaveLength(500);
      expect(arg.where.id.in[499]).toBe('0499');
      expect(res.requested).toBe(500);
      expect(res.retried).toBe(2);
      expect(res.skipped).toBe(498);
      expect(res.remaining).toBe(17);
      expect(res.retried + res.skipped).toBeLessThanOrEqual(res.requested);
    });

    it('без dispatchIds выбирает FAILED/UNCERTAIN с take 500 и считает remaining', async () => {
      prisma.emailDispatch.findMany.mockResolvedValue([
        { id: 'd1', state: 'FAILED' },
      ]);
      prisma.emailDispatch.count.mockResolvedValue(4);
      mailer.retryDispatch.mockResolvedValue({ retried: true });
      const res: any = await service.retryDispatchesBatch(
        'c1',
        { requestId: 'r2' },
        'admin-1',
      );
      const arg = prisma.emailDispatch.findMany.mock.calls.at(-1)[0];
      expect(arg.take).toBe(500);
      expect(arg.where).toEqual({
        campaignId: 'c1',
        state: { in: ['FAILED', 'UNCERTAIN'] },
      });
      expect(res).toMatchObject({
        requested: 1,
        retried: 1,
        skipped: 0,
        remaining: 4,
      });
    });

    it('повтор с тем же requestId возвращает сохранённый результат и нормализует remaining', async () => {
      prisma.emailDispatch.findMany.mockResolvedValue([
        { id: 'd1', state: 'FAILED' },
      ]);
      prisma.emailDispatch.count.mockResolvedValue(2);
      mailer.retryDispatch.mockResolvedValue({ retried: true });
      const first: any = await service.retryDispatchesBatch(
        'c1',
        { requestId: 'r3', dispatchIds: ['d1'] },
        'admin-1',
      );
      expect(first.remaining).toBe(2);
      expect(prisma.emailDispatchRetryRequest.create).toHaveBeenCalled();

      const savedData =
        prisma.emailDispatchRetryRequest.create.mock.calls.at(-1)[0].data;
      prisma.emailDispatchRetryRequest.findUnique.mockResolvedValue({
        fingerprint: savedData.fingerprint,
        result: {
          requestId: 'old',
          requested: 1,
          retried: 1,
          skipped: 0,
          dispatchIds: ['d1'],
        },
      });
      prisma.emailDispatch.findMany.mockClear();
      const replay: any = await service.retryDispatchesBatch(
        'c1',
        { requestId: 'r3', dispatchIds: ['d1'] },
        'admin-1',
      );
      expect(replay).toMatchObject({ requestId: 'old', remaining: 0 });
      expect(prisma.emailDispatch.findMany).not.toHaveBeenCalled();
    });
  });

  it('retryDispatch делегирует в очередь и пишет аудит; при отказе — 400', async () => {
    const ok = await service.retryDispatch('c1', 'd1', 'admin-1');
    expect(ok).toEqual({ retried: true });
    expect(auth.audit).toHaveBeenCalledWith(
      'admin-1',
      'campaign.dispatch_retried',
      'EmailDispatch',
      'd1',
      { campaignId: 'c1' },
      undefined,
    );
    mailer.retryDispatch.mockResolvedValue({
      retried: false,
      reason: 'campaign_not_running',
    });
    await expect(service.retryDispatch('c1', 'd1', 'admin-1')).rejects.toThrow(
      'запущенной',
    );
  });
  describe('расширенная аудитория (audience) и preview', () => {
    const employees = [
      {
        id: 'e1',
        email: 'one@example.org',
        firstName: 'Один',
        lastName: 'Первый',
        department: 'ИТ',
        position: 'Разработчик',
      },
      {
        id: 'e2',
        email: 'two@example.org',
        firstName: 'Два',
        lastName: 'Второй',
        department: 'Бухгалтерия',
        position: 'Бухгалтер',
      },
      {
        id: 'e3',
        email: 'blocked@example.org',
        firstName: 'Блок',
        lastName: 'Список',
        department: 'ИТ',
        position: '',
      },
    ];

    beforeEach(() => {
      prisma.employee.findMany.mockResolvedValue(employees);
      prisma.employeeGroup.findMany.mockImplementation(
        async ({ where }: any) => {
          if (where.groupId.in.includes('g-it'))
            return [{ employeeId: 'e1' }, { employeeId: 'e3' }];
          if (where.groupId.in.includes('g-acc')) return [{ employeeId: 'e2' }];
          if (where.groupId.in.includes('g-excl'))
            return [{ employeeId: 'e2' }];
          return [];
        },
      );
      prisma.group.findMany.mockResolvedValue([]);
      prisma.blocklistEntry.findMany.mockResolvedValue([
        { email: 'blocked@example.org' },
      ]);
    });

    it('preview: selected (группа + пользователь) минус исключённая группа и чёрный список', async () => {
      const g1 = '11111111-1111-4111-8111-111111111111';
      const g2 = '22222222-2222-4222-8222-222222222222';
      prisma.employeeGroup.findMany.mockImplementation(
        async ({ where }: any) => {
          if (where.groupId.in.includes(g1))
            return [{ employeeId: 'e1' }, { employeeId: 'e3' }];
          if (where.groupId.in.includes(g2)) return [{ employeeId: 'e2' }];
          return [];
        },
      );
      const preview = await service.previewAudience({
        mode: 'selected',
        includedGroupIds: [g1],
        includedUserIds: ['44444444-4444-4444-8444-444444444444'],
        excludedGroupIds: [g2],
        excludedUserIds: [],
      });
      expect(preview.counts).toEqual({
        base: 3,
        included: 2,
        excluded: 0,
        blocked: 1,
        final: 1,
      });
      expect(preview.rows.map((r: any) => r.email)).toEqual([
        'one@example.org',
      ]);
    });

    it('preview: mode=all исключает группу и чёрный список', async () => {
      const gExcl = '22222222-2222-4222-8222-222222222222';
      prisma.employeeGroup.findMany.mockImplementation(
        async ({ where }: any) =>
          where.groupId.in.includes(gExcl) ? [{ employeeId: 'e2' }] : [],
      );
      const preview = await service.previewAudience({
        mode: 'all',
        excludedGroupIds: [gExcl],
      });
      expect(preview.counts).toEqual({
        base: 3,
        included: 3,
        excluded: 1,
        blocked: 1,
        final: 1,
      });
      expect(preview.rows.map((r: any) => r.email)).toEqual([
        'one@example.org',
      ]);
    });

    it('preview отклоняет конфликт include/exclude и пустой selected', async () => {
      const id = '11111111-1111-4111-8111-111111111111';
      await expect(
        service.previewAudience({
          mode: 'all',
          includedUserIds: [id],
          excludedUserIds: [id],
        }),
      ).rejects.toThrow('одновременно включён и исключён');
      await expect(
        service.previewAudience({ mode: 'selected' }),
      ).rejects.toThrow('укажите includedGroupIds');
    });

    it('create с audience материализует цели и запрещает смешивать с groupIds', async () => {
      const w = normalizeSendWindowForTest();
      expect(w.days).toEqual([1, 2, 3, 4, 5]);
      let createdData: any;
      prisma.campaign.create.mockImplementation(async ({ data }: any) => {
        createdData = data;
        return { id: 'c-new', ...data };
      });
      prisma.campaign.findFirst.mockImplementation(async () => ({
        ...draftCampaign(),
        id: 'c-new',
        audience: createdData.audience,
        targets: [{ employeeId: 'e1' }],
        smtpConfig: { id: 's1', passwordEnc: null, name: 'SMTP' },
      }));
      await expect(
        service.create({
          name: 'Смешение',
          templateId: 'tpl1',
          pageId: 'p1',
          smtpConfigId: 's1',
          groupIds: ['11111111-1111-4111-8111-111111111111'],
          audience: { mode: 'all' },
        } as any),
      ).rejects.toThrow('несовместима');

      const gExcl = '22222222-2222-4222-8222-222222222222';
      prisma.employeeGroup.findMany.mockImplementation(
        async ({ where }: any) =>
          where.groupId.in.includes(gExcl) ? [{ employeeId: 'e2' }] : [],
      );
      const result = await service.create({
        name: 'Расширенная',
        templateId: 'tpl1',
        pageId: 'p1',
        smtpConfigId: 's1',
        audience: {
          mode: 'all',
          excludedGroupIds: ['22222222-2222-4222-8222-222222222222'],
        },
        sendWindow: {
          days: [1, 2, 3, 4, 5],
          timeFrom: '09:00',
          timeTo: '18:00',
          timezone: 'Asia/Yekaterinburg',
        },
      } as any);
      expect(result.id).toBe('c-new');
      expect(prisma.campaignTarget.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            campaignId: 'c-new',
            employeeId: 'e1',
            sourceKind: 'audience',
          }),
        ],
        skipDuplicates: true,
      });
      expect(createdData.sendWindow).toEqual(
        expect.objectContaining({ timezone: 'Asia/Yekaterinburg' }),
      );
    });

    it('нельзя добавлять получателей вручную в кампанию с audience', async () => {
      prisma.campaign.findFirst.mockResolvedValue(
        draftCampaign({
          audience: {
            mode: 'all',
            includedGroupIds: [],
            includedUserIds: [],
            excludedGroupIds: [],
            excludedUserIds: [],
          },
        }),
      );
      await expect(
        service.addTargets('c1', { employeeIds: ['e1'] }),
      ).rejects.toThrow('расширенную аудиторию');
    });
  });

  describe('get / stats / listDispatches / listTargets', () => {
    it('get по умолчанию возвращает targets и additive targetsCount', async () => {
      prisma.campaign.findFirst.mockResolvedValue(
        draftCampaign({
          _count: { targets: 2 },
          targets: [{ id: 't1' }, { id: 't2' }],
        }),
      );
      const res = await service.get('c1');
      const arg = prisma.campaign.findFirst.mock.calls.at(-1)[0];
      expect(arg.include._count).toEqual({ select: { targets: true } });
      expect(arg.include.targets).toBeDefined();
      expect(res.targets).toHaveLength(2);
      expect(res.targetsCount).toBe(2);
    });

    it('get(id, false) не выбирает targets и не содержит ключ targets', async () => {
      prisma.campaign.findFirst.mockResolvedValue(
        draftCampaign({ _count: { targets: 3 } }),
      );
      const res = await service.get('c1', false);
      const arg = prisma.campaign.findFirst.mock.calls.at(-1)[0];
      expect(arg.include).not.toHaveProperty('targets');
      expect(arg.include._count).toEqual({ select: { targets: true } });
      expect('targets' in res).toBe(false);
      expect(res.targetsCount).toBe(3);
    });

    it('stats: лёгкая проверка существования без загрузки целей', async () => {
      const getSpy = jest.spyOn(service, 'get');
      prisma.campaign.findFirst.mockResolvedValue({ id: 'c1' });
      prisma.campaignEvent.groupBy.mockResolvedValue([
        { type: 'EMAIL_SENT', _count: { _all: 2 } },
      ]);
      prisma.campaignEvent.count.mockResolvedValue(2);
      prisma.emailDispatch.count
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce(2)
        .mockResolvedValueOnce(3);
      const res = await service.stats('c1');
      expect(getSpy).not.toHaveBeenCalled();
      expect(prisma.campaign.findFirst).toHaveBeenCalledWith({
        where: { id: 'c1', deletedAt: null },
        select: { id: true },
      });
      expect(prisma.campaignTarget.findMany).not.toHaveBeenCalled();
      expect(res.sent).toBe(2);
      expect(res.totalDispatches).toBe(3);
      expect(res.failedDispatches).toBe(1);
      expect(res.pendingDispatches).toBe(2);
    });

    it('stats: уникальные цели открытий/кликов/жалоб и прежние поля событий', async () => {
      prisma.campaign.findFirst.mockResolvedValue({ id: 'c1' });
      prisma.campaignEvent.groupBy.mockResolvedValue([
        { type: 'EMAIL_SENT', _count: { _all: 10 } },
        { type: 'EMAIL_OPENED', _count: { _all: 8 } },
        { type: 'LINK_CLICKED', _count: { _all: 5 } },
        { type: 'FORM_SUBMITTED', _count: { _all: 3 } },
        { type: 'REPORTED_PHISHING', _count: { _all: 2 } },
      ]);
      prisma.emailDispatch.count.mockResolvedValue(0);
      prisma.campaignEvent.count.mockResolvedValue(10);
      prisma.campaignTarget.count.mockImplementation(async ({ where }: any) => {
        if (!where.events && !where.notifiedAt) return 20;
        if (where.events?.some?.credentials) return 4;
        if (where.notifiedAt) return 6;
        const type = where.events?.some?.type;
        if (type === 'FORM_SUBMITTED') return 3;
        if (type === 'EMAIL_OPENED') return 7;
        if (type === 'LINK_CLICKED') return 4;
        if (type === 'REPORTED_PHISHING') return 2;
        return 0;
      });
      const res = await service.stats('c1');
      expect(res).toMatchObject({
        totalTargets: 20,
        sent: 10,
        opened: 8,
        clicked: 5,
        submitted: 3,
        submittedTargets: 3,
        notifiedTargets: 6,
        openedTargets: 7,
        clickedTargets: 4,
        reportedPhishingTargets: 2,
        reportedPhishing: 2,
        compromised: 4,
      });
      expect(prisma.campaignTarget.count).toHaveBeenCalledWith({
        where: { campaignId: 'c1', events: { some: { type: 'EMAIL_OPENED' } } },
      });
      expect(prisma.campaignTarget.count).toHaveBeenCalledWith({
        where: { campaignId: 'c1', events: { some: { type: 'LINK_CLICKED' } } },
      });
      expect(prisma.campaignTarget.count).toHaveBeenCalledWith({
        where: {
          campaignId: 'c1',
          events: { some: { type: 'REPORTED_PHISHING' } },
        },
      });
    });

    it('stats: 404 для несуществующей кампании', async () => {
      prisma.campaign.findFirst.mockResolvedValue(null);
      await expect(service.stats('missing')).rejects.toThrow(NotFoundException);
    });

    it('listDispatches: стабильная сортировка и лёгкая проверка существования', async () => {
      const getSpy = jest.spyOn(service, 'get');
      prisma.campaign.findFirst.mockResolvedValue({ id: 'c1' });
      prisma.emailDispatch.count.mockResolvedValue(2);
      prisma.emailDispatch.findMany.mockResolvedValue([{ id: 'd1' }]);
      const res = await service.listDispatches('c1', undefined, 1, 50);
      expect(getSpy).not.toHaveBeenCalled();
      expect(res).toEqual({
        rows: [{ id: 'd1' }],
        total: 2,
        page: 1,
        pageSize: 50,
      });
      const arg = prisma.emailDispatch.findMany.mock.calls.at(-1)[0];
      expect(arg.orderBy).toEqual([{ createdAt: 'asc' }, { id: 'asc' }]);
      expect(arg.include.attempts.orderBy).toEqual([
        { createdAt: 'desc' },
        { id: 'desc' },
      ]);
      expect(prisma.campaign.findFirst).toHaveBeenCalledWith({
        where: { id: 'c1', deletedAt: null },
        select: { id: true },
      });
    });

    it('listDispatches: 404 для несуществующей кампании', async () => {
      prisma.campaign.findFirst.mockResolvedValue(null);
      await expect(service.listDispatches('missing')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('listTargets: поиск, onlyCaught, пагинация, activity и caughtTotal', async () => {
      const t1 = {
        id: 't1',
        reviewStatus: 'UNREVIEWED',
        notifiedAt: null,
        createdAt: new Date('2026-01-01T00:00:00Z'),
        employee: {
          id: 'e1',
          email: 'anna@example.org',
          firstName: 'Анна',
          lastName: 'Иванова',
          department: 'ИТ',
          position: 'Разработчик',
        },
      };
      prisma.campaign.findFirst.mockResolvedValue({ id: 'c1' });
      prisma.campaignTarget.count.mockImplementation(async ({ where }: any) =>
        where.AND?.some((x: any) => x.events) || where.events ? 1 : 2,
      );
      prisma.campaignTarget.findMany.mockResolvedValue([t1]);
      prisma.campaignEvent.findMany.mockResolvedValue([
        { targetId: 't1', type: 'EMAIL_OPENED' },
        { targetId: 't1', type: 'LINK_CLICKED' },
      ]);
      const res = await service.listTargets('c1', {
        search: 'anna',
        onlyCaught: 'true',
        page: '2',
        pageSize: '500',
      });
      expect(res.total).toBe(1);
      expect(res.page).toBe(2);
      expect(res.pageSize).toBe(100);
      expect(res.caughtTotal).toBe(1);
      expect(res.items).toEqual([
        {
          ...t1,
          activity: {
            opened: true,
            clicked: true,
            submitted: false,
            reported: false,
            sent: false,
          },
        },
      ]);
      const findArg = prisma.campaignTarget.findMany.mock.calls.at(-1)[0];
      expect(findArg.orderBy).toEqual([{ createdAt: 'asc' }, { id: 'asc' }]);
      expect(findArg.skip).toBe(100);
      expect(findArg.take).toBe(100);
      expect(findArg.where.campaignId).toBe('c1');
      expect(findArg.where.AND).toEqual(
        expect.arrayContaining([
          {
            employee: {
              OR: expect.arrayContaining([
                { email: { contains: 'anna', mode: 'insensitive' } },
                { firstName: { contains: 'anna', mode: 'insensitive' } },
                { lastName: { contains: 'anna', mode: 'insensitive' } },
                { department: { contains: 'anna', mode: 'insensitive' } },
              ]),
            },
          },
          {
            events: {
              some: { type: { in: ['LINK_CLICKED', 'FORM_SUBMITTED'] } },
            },
          },
        ]),
      );
      const activityArg = prisma.campaignEvent.findMany.mock.calls.at(-1)[0];
      expect(activityArg.where.campaignId).toBe('c1');
      expect(activityArg.where.targetId).toEqual({ in: ['t1'] });
      expect(activityArg.where.type.in).toEqual([
        'EMAIL_SENT',
        'EMAIL_OPENED',
        'LINK_CLICKED',
        'FORM_SUBMITTED',
        'REPORTED_PHISHING',
      ]);
      expect(activityArg.distinct).toEqual(['targetId', 'type']);
      expect(prisma.campaignTarget.count).toHaveBeenCalledWith({
        where: {
          campaignId: 'c1',
          events: {
            some: { type: { in: ['LINK_CLICKED', 'FORM_SUBMITTED'] } },
          },
        },
      });
    });

    it('listTargets: невалидная пагинация даёт безопасные значения, пустая страница не запрашивает activity', async () => {
      prisma.campaign.findFirst.mockResolvedValue({ id: 'c1' });
      prisma.campaignTarget.count.mockResolvedValue(0);
      prisma.campaignTarget.findMany.mockResolvedValue([]);
      const res = await service.listTargets('c1', {
        page: 'abc',
        pageSize: '-5',
      });
      expect(res).toEqual({
        items: [],
        total: 0,
        page: 1,
        pageSize: 25,
        caughtTotal: 0,
        submittedTotal: 0,
      });
      const findArg = prisma.campaignTarget.findMany.mock.calls.at(-1)[0];
      expect(findArg.skip).toBe(0);
      expect(findArg.take).toBe(25);
      expect(prisma.campaignEvent.findMany).not.toHaveBeenCalled();
    });

    it('listTargets: onlySubmitted=true фильтрует только FORM_SUBMITTED (не клики)', async () => {
      prisma.campaign.findFirst.mockResolvedValue({ id: 'c1' });
      prisma.campaignTarget.count.mockResolvedValue(0);
      prisma.campaignTarget.findMany.mockResolvedValue([]);
      await service.listTargets('c1', {
        onlySubmitted: 'true',
        onlyCaught: 'true',
      });
      const findArg = prisma.campaignTarget.findMany.mock.calls.at(-1)[0];
      expect(findArg.where.AND).toContainEqual({
        events: { some: { type: 'FORM_SUBMITTED' } },
      });
      expect(findArg.where.AND).not.toContainEqual({
        events: { some: { type: { in: ['LINK_CLICKED', 'FORM_SUBMITTED'] } } },
      });
    });

    it('listTargets: 404 для несуществующей кампании', async () => {
      prisma.campaign.findFirst.mockResolvedValue(null);
      await expect(service.listTargets('missing')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('exportStatsCsv (V12-11)', () => {
    it('экспортирует только FINISHED за период, экранирует CSV и пишет аудит', async () => {
      prisma.campaign.findMany.mockResolvedValue([
        {
          id: 'c1',
          name: '=Кампания, тест',
          status: 'FINISHED',
          finishedAt: new Date('2026-12-10T12:00:00.000Z'),
          _count: { targets: 4 },
        },
      ]);
      prisma.campaignEvent.groupBy.mockResolvedValue([
        { campaignId: 'c1', type: 'EMAIL_SENT', _count: { _all: 2 } },
        { campaignId: 'c1', type: 'EMAIL_OPENED', _count: { _all: 1 } },
        { campaignId: 'c1', type: 'LINK_CLICKED', _count: { _all: 1 } },
        { campaignId: 'c1', type: 'FORM_SUBMITTED', _count: { _all: 1 } },
      ]);
      const csv = await service.exportStatsCsv(
        '2026-12-01',
        '2026-12-31',
        { id: 'u1', email: 'op@example.org' } as any,
        '10.0.0.5',
      );
      expect(prisma.campaign.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: 'FINISHED',
            finishedAt: {
              not: null,
              gte: new Date('2026-12-01T00:00:00.000Z'),
              lte: new Date('2026-12-31T23:59:59.999Z'),
            },
          },
          orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
        }),
      );
      const findArg = prisma.campaign.findMany.mock.calls.at(-1)[0];
      expect(findArg.select).not.toHaveProperty('events');
      expect(prisma.campaignEvent.groupBy).toHaveBeenCalledWith({
        by: ['campaignId', 'type'],
        where: { campaignId: { in: ['c1'] } },
        _count: { _all: true },
      });
      const lines = csv.split('\n');
      expect(lines[0]).toBe(
        'id,name,status,finishedAt,targets,events,sent,opened,clicked,submitted,reportedPhishing,submissionRate',
      );
      expect(lines[1]).toBe(
        `c1,"'=Кампания, тест",FINISHED,2026-12-10T12:00:00.000Z,4,5,2,1,1,1,0,25`,
      );
      expect(auth.audit).toHaveBeenCalledWith(
        'u1',
        'export.campaign_stats',
        'Campaign',
        null,
        {
          format: 'csv',
          from: '2026-12-01T00:00:00.000Z',
          to: '2026-12-31T23:59:59.999Z',
          count: 1,
          actor: 'op@example.org',
        },
        '10.0.0.5',
      );
    });

    it('без периода не ограничивает finishedAt', async () => {
      prisma.campaign.findMany.mockResolvedValue([]);
      await service.exportStatsCsv();
      const arg = prisma.campaign.findMany.mock.calls.at(-1)[0];
      expect(arg.where.finishedAt).toEqual({ not: null });
      expect(prisma.campaignEvent.groupBy).not.toHaveBeenCalled();
    });
  });
  describe('Атомарность сверки и follow-up (аудит надёжности)', () => {
    it('reconcileDispatch: при параллельной смене статуса (P2025) возвращает 400 и не пишет события/попытки', async () => {
      prisma.campaign.findFirst.mockResolvedValue(
        draftCampaign({ status: 'RUNNING' }),
      );
      prisma.emailDispatch.findFirst.mockResolvedValue({
        id: 'd1',
        campaignId: 'c1',
        targetId: 't1',
        state: 'UNCERTAIN',
        attemptCount: 2,
        campaign: { id: 'c1', status: 'RUNNING' },
      });
      prisma.emailDispatch.update.mockRejectedValueOnce({ code: 'P2025' });
      await expect(
        service.reconcileDispatch(
          'c1',
          'd1',
          { outcome: 'sent', evidence: 'сверка с MTA' } as any,
          'admin-1',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.campaignEvent.create).not.toHaveBeenCalled();
      expect(prisma.emailDispatchAttempt.create).not.toHaveBeenCalled();
    });

    it('reconcileDispatch: успешная сверка пишет событие, MANUAL_SENT попытку и ставит SENT', async () => {
      prisma.campaign.findFirst.mockResolvedValue(
        draftCampaign({ status: 'FINISHED' }),
      );
      prisma.emailDispatch.findFirst.mockResolvedValue({
        id: 'd1',
        campaignId: 'c1',
        targetId: 't1',
        state: 'FAILED',
        attemptCount: 2,
        campaign: { id: 'c1', status: 'FINISHED' },
      });
      prisma.emailDispatch.update.mockResolvedValueOnce({
        id: 'd1',
        attemptCount: 2,
      });
      const res = await service.reconcileDispatch(
        'c1',
        'd1',
        { outcome: 'sent', evidence: 'Проверено в логе MTA' } as any,
        'admin-1',
      );
      expect(res).toEqual({ ok: true, outcome: 'sent' });
      expect(prisma.campaignEvent.create).toHaveBeenCalledTimes(1);
      expect(prisma.emailDispatchAttempt.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ attempt: 3, outcome: 'MANUAL_SENT' }),
        }),
      );
    });

    it('materializeFollowUp: параллельный вызов при claim count=0 не создаёт вторую дочернюю кампанию', async () => {
      prisma.followUpRule.findUnique.mockResolvedValue({
        id: 'rule1',
        status: 'PENDING',
        audience: 'COMPROMISED',
        contentMode: 'same',
        autoStart: false,
        delayHours: 1,
        parentCampaign: draftCampaign({ id: 'p1', status: 'FINISHED' }),
      });
      prisma.followUpRule.updateMany.mockResolvedValueOnce({ count: 0 });
      const child = await service.materializeFollowUp('rule1');
      expect(child).toBeNull();
      expect(prisma.campaign.create).not.toHaveBeenCalled();
    });

    it('materializeFollowUp: сбой создания кампании в транзакции не оставляет сироту и помечает правило FAILED', async () => {
      prisma.followUpRule.findUnique.mockResolvedValue({
        id: 'rule1',
        status: 'PENDING',
        audience: 'SUBMITTED',
        contentMode: 'same',
        autoStart: true,
        delayHours: 1,
        parentCampaign: draftCampaign({
          id: 'p1',
          status: 'FINISHED',
          name: 'P',
        }),
      });
      prisma.campaignTarget.findMany.mockResolvedValue([{ employeeId: 'e1' }]);
      prisma.employee.findMany.mockResolvedValue([
        { id: 'e1', email: 'a@example.org' },
      ]);
      prisma.campaign.create.mockRejectedValueOnce(
        new Error('db write failed'),
      );
      const startSpy = jest.spyOn(service, 'start');
      const child = await service.materializeFollowUp('rule1');
      expect(child).toBeNull();
      expect(startSpy).not.toHaveBeenCalled();
      expect(prisma.followUpRule.updateMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: { id: 'rule1', status: 'PENDING' },
          data: expect.objectContaining({ status: 'FAILED' }),
        }),
      );
    });

    it('resolveFollowUpEmployeeIds: аудитория SUBMITTED выбирает только FORM_SUBMITTED', async () => {
      prisma.campaignTarget.findMany.mockResolvedValue([
        { employeeId: 'e1' },
        { employeeId: 'e2' },
      ]);
      const ids = await (service as any).resolveFollowUpEmployeeIds(
        'p1',
        'SUBMITTED',
      );
      expect(ids).toEqual(['e1', 'e2']);
      expect(prisma.campaignTarget.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            events: { some: { type: 'FORM_SUBMITTED' } },
          }),
        }),
      );
    });
  });
});

function normalizeSendWindowForTest() {
  return { days: [1, 2, 3, 4, 5] };
}
