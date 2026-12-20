jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('./pages.service', () => ({ PagesService: class PagesService {} }));
jest.mock('./screenshot.service', () => ({
  ScreenshotService: class ScreenshotService {},
}));
jest.mock('./archive.service', () => ({
  normalizeArchivePath: (p: string) => p,
}));
jest.mock('../events/events.service', () => ({
  EventsService: class EventsService {},
}));
jest.mock('../auth/auth.service', () => ({
  AuthService: class AuthService {},
}));

import { PublicPagesController } from './public-pages.controller';

jest.mock('./pages.service', () => ({ PagesService: class PagesService {} }));
jest.mock('./screenshot.service', () => ({
  ScreenshotService: class ScreenshotService {},
}));
jest.mock('../events/events.service', () => ({
  EventsService: class EventsService {},
}));

function makeRes() {
  const res: any = {
    status: jest.fn(() => res),
    type: jest.fn(() => res),
    set: jest.fn(() => res),
    send: jest.fn(() => res),
  };
  return res;
}

describe('PublicPagesController — доступ /lp/:slug только по подписанному токену (ADR-0019)', () => {
  let pages: any;
  let events: any;
  let controller: PublicPagesController;
  const page = {
    id: 'page-1',
    slug: 'demo',
    htmlSource: '<html><body><h1>Demo</h1></body></html>',
    capturesCredentials: false,
    sourceUrl: null,
    domain: null,
  };
  const req: any = { headers: { host: 'localhost:3000' } };

  beforeEach(() => {
    pages = { getBySlug: jest.fn().mockResolvedValue(page) };
    events = {
      resolveTarget: jest.fn(),
      createNonceForSignedToken: jest.fn().mockResolvedValue('nonce-1'),
    };
    const screenshots: any = {};
    const config: any = {
      get: (k: string, d?: string) =>
        k === 'PUBLIC_BASE_URL' ? 'https://app.example.org' : d,
    };
    controller = new PublicPagesController(pages, events, screenshots, config);
  });

  it('без токена → 404, HTML не отдаётся', async () => {
    const res = makeRes();
    await controller.serve('demo', undefined, req, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.send).toHaveBeenCalledWith('Страница не найдена');
    expect(events.resolveTarget).not.toHaveBeenCalled();
  });

  it('невалидный токен → 404', async () => {
    const res = makeRes();
    events.resolveTarget.mockResolvedValue(null);
    await controller.serve('demo', 'bad-token', req, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.send).toHaveBeenCalledWith('Страница не найдена');
  });

  it('токен цели другой кампании/страницы → 404', async () => {
    const res = makeRes();
    events.resolveTarget.mockResolvedValue({
      target: { id: 't1', campaign: { id: 'c1', pageId: 'another-page' } },
    });
    await controller.serve('demo', 't1.raw.sig', req, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.send).toHaveBeenCalledWith('Страница не найдена');
    expect(events.createNonceForSignedToken).not.toHaveBeenCalled();
  });

  it('валидный токен цели своей кампании → 200 и скрипт трекинга', async () => {
    const res = makeRes();
    events.resolveTarget.mockResolvedValue({
      target: { id: 't1', campaign: { id: 'c1', pageId: 'page-1' } },
    });
    await controller.serve('demo', 't1.raw.sig', req, res);
    expect(res.status).not.toHaveBeenCalledWith(404);
    expect(res.set).toHaveBeenCalledWith(
      'Content-Type',
      'text/html; charset=utf-8',
    );
    const html = res.send.mock.calls[0][0];
    expect(html).toContain('<h1>Demo</h1>');
    expect(html).toContain('var TRACKING_TOKEN = "t1.raw.sig"');
    expect(html).toContain('var NONCE = "nonce-1"');
  });

  it('capturesCredentials выбирает скрипт захвата значений', async () => {
    pages.getBySlug.mockResolvedValue({ ...page, capturesCredentials: true });
    const res = makeRes();
    events.resolveTarget.mockResolvedValue({
      target: { id: 't1', campaign: { id: 'c1', pageId: 'page-1' } },
    });
    await controller.serve('demo', 't1.raw.sig', req, res);
    const html = res.send.mock.calls[0][0];
    expect(html).toContain('CREDENTIAL_URL');
  });
});
