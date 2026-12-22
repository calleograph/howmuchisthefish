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
    _count: { targets: 0 },
    followUpRules: [],
    template: {},
    page: {},
    smtpConfig: { id: 's1', passwordEnc: 'enc', name: 'SMTP' },
    ...overrides,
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
      },
      emailDispatch: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
      },
      $transaction: jest.fn(async (ops: any[]) => Promise.all(ops)),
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
    it('создаёт правило с runAt = now + delayHours', async () => {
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

    it('tick материализует созревшие правила', async () => {
      prisma.followUpRule.findMany.mockResolvedValue([{ id: 'rule1' }]);
      const matSpy = jest
        .spyOn(service, 'materializeFollowUp')
        .mockResolvedValue({ id: 'child1' } as any);
      const res = await service.tick();
      expect(res.followUps).toBe(1);
      expect(matSpy).toHaveBeenCalledWith('rule1');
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
      });
      const findArg = prisma.campaignTarget.findMany.mock.calls.at(-1)[0];
      expect(findArg.skip).toBe(0);
      expect(findArg.take).toBe(25);
      expect(prisma.campaignEvent.findMany).not.toHaveBeenCalled();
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
});

function normalizeSendWindowForTest() {
  return { days: [1, 2, 3, 4, 5] };
}
