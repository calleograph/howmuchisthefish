jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('../integrations/settings.service', () => ({
  SettingsService: class SettingsService {},
}));
jest.mock('../events/events.service', () => ({
  EventsService: class EventsService {},
}));
jest.mock('../auth/tracking-signer.service', () => ({
  TrackingSignerService: class TrackingSignerService {},
}));

import { PublicWarningController } from './public-warning.controller';
import { DEFAULT_WARNING_TEMPLATE } from './warning-default';

function mockRes() {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: '',
    set(k: string, v: string) {
      this.headers[k] = v;
      return this;
    },
    status(c: number) {
      this.statusCode = c;
      return this;
    },
    send(b: string) {
      this.body = b;
      return this;
    },
  };
  return res;
}

describe('PublicWarningController', () => {
  function setup(overrides: Record<string, any> = {}) {
    const prisma: any = {
      campaignTarget: {
        findUnique: jest.fn().mockResolvedValue({
          trackingToken: 'raw-token',
          employee: { firstName: 'Иван', lastName: '<script>' },
          campaign: {
            name: 'Кампания <b>',
            trainingCourseUrl: null,
            warningTemplate: null,
          },
        }),
      },
      warningTemplate: {
        findFirst: jest.fn().mockResolvedValue({ ...DEFAULT_WARNING_TEMPLATE }),
      },
    };
    const signer = {
      verifySignedToken: jest.fn().mockReturnValue('raw-token'),
    };
    const events = { record: jest.fn().mockResolvedValue({ recorded: true }) };
    const settings = {
      getBranding: jest
        .fn()
        .mockResolvedValue({ title: 'HMF', primaryColor: '#2563eb' }),
      getTraining: jest
        .fn()
        .mockResolvedValue({ courseUrl: 'https://lms.example.org/course' }),
    };
    Object.assign(prisma.campaignTarget.findUnique, overrides.findUnique ?? {});
    const controller = new PublicWarningController(
      prisma,
      signer as any,
      events as any,
      settings as any,
    );
    return { controller, prisma, signer, events, settings };
  }

  it('рендерит предупреждение с кнопкой курса и пишет warning_viewed', async () => {
    const { controller, events } = setup();
    const res = mockRes();
    await controller.serve(
      't1.token.sig',
      { ip: '203.0.113.10', headers: { 'user-agent': 'UA' } } as any,
      res,
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('⚠️ Вы попали на фишинг');
    expect(res.body).toContain('https://lms.example.org/course');
    expect(res.body).toContain('Пройти курс обучения');
    expect(res.body).not.toContain('<script>');
    expect(events.record).toHaveBeenCalledWith(
      expect.objectContaining({
        signedToken: 't1.token.sig',
        type: 'warning_viewed',
        ipAddress: '203.0.113.10',
      }),
    );
  });

  it('URL кампании переопределяет глобальный курс', async () => {
    const { controller, prisma } = setup();
    prisma.campaignTarget.findUnique.mockResolvedValue({
      trackingToken: 'raw-token',
      employee: { firstName: 'Иван', lastName: 'Петров' },
      campaign: {
        name: 'Кампания',
        trainingCourseUrl: 'https://company.example/course/42',
        warningTemplate: null,
      },
    });
    const res = mockRes();
    await controller.serve('t1.token.sig', { headers: {} } as any, res);
    expect(res.body).toContain('https://company.example/course/42');
    expect(res.body).not.toContain('https://lms.example.org/course');
  });

  it('без настроенного курса кнопки нет', async () => {
    const { controller, settings } = setup();
    settings.getTraining.mockResolvedValue({ courseUrl: '' });
    const res = mockRes();
    await controller.serve('t1.token.sig', { headers: {} } as any, res);
    expect(res.body).not.toContain('class="cta"');
  });

  it('неподписанный токен → 404 без записи события', async () => {
    const { controller, signer, events } = setup();
    signer.verifySignedToken.mockReturnValue(null);
    const res = mockRes();
    await controller.serve('bad', { headers: {} } as any, res);
    expect(res.statusCode).toBe(404);
    expect(events.record).not.toHaveBeenCalled();
  });
});
