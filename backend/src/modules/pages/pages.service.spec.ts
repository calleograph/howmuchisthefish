jest.mock('pg-boss', () => ({ PgBoss: class PgBoss {} }));
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
}));
jest.mock('../auth/auth.service', () => ({
  AuthService: class AuthService {},
}));
jest.mock('./screenshot.service', () => ({
  ScreenshotService: class ScreenshotService {},
}));

import { ConflictException } from '@nestjs/common';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PagesService } from './pages.service';

describe('PagesService — дублирование и удаление страниц', () => {
  let storage: string;
  let prisma: any;
  let screenshots: any;
  let auth: any;
  let service: PagesService;
  let existing: any;

  beforeEach(() => {
    storage = mkdtempSync(join(tmpdir(), 'hmf-pages-'));
    existing = {
      id: 'page-1',
      name: 'Портал входа',
      slug: 'demo',
      htmlSource: '<html><body>demo</body></html>',
      formEnabled: true,
      capturesCredentials: true,
      domainId: 'domain-1',
      sourceUrl: 'https://example.test/login',
      screenshotPath: 'landing-screenshots/shot.png',
      isArchived: false,
    };
    prisma = {
      landingPage: {
        findUnique: jest.fn(async ({ where }: any) =>
          where.id === 'page-1' ? existing : null,
        ),
        create: jest.fn(async ({ data }: any) => ({
          ...existing,
          ...data,
          id: 'page-2',
        })),
        count: jest.fn().mockResolvedValue(0),
        delete: jest.fn().mockResolvedValue(existing),
      },
      campaign: { count: jest.fn().mockResolvedValue(0) },
    };
    screenshots = {
      deleteAssets: jest.fn().mockResolvedValue(undefined),
      generate: jest.fn().mockResolvedValue(null),
    };
    auth = { audit: jest.fn() };
    const config: any = {
      get: (k: string, fb: string) => (k === 'STORAGE_ROOT' ? storage : fb),
    };
    service = new PagesService(prisma, screenshots, config, auth);
  });

  afterEach(() => {
    rmSync(storage, { recursive: true, force: true });
  });

  it('duplicate копирует все поля, ассеты и скриншот под новым именем', async () => {
    mkdirSync(join(storage, 'landing-assets', 'page-1', 'css'), {
      recursive: true,
    });
    writeFileSync(
      join(storage, 'landing-assets', 'page-1', 'css', 'app.css'),
      'body{}',
    );
    mkdirSync(join(storage, 'landing-screenshots'), { recursive: true });
    writeFileSync(join(storage, 'landing-screenshots', 'shot.png'), 'png');

    const page = await service.duplicate('page-1');

    expect(page.slug).toBe('demo-copy');
    const data = prisma.landingPage.create.mock.calls[0][0].data;
    expect(data.name).toBe('Портал входа (копия)');
    expect(data.htmlSource).toBe(existing.htmlSource);
    expect(data.formEnabled).toBe(true);
    expect(data.capturesCredentials).toBe(true);
    expect(data.domainId).toBe('domain-1');
    expect(data.sourceUrl).toBe('https://example.test/login');
    expect(data.screenshotPath).not.toBe(existing.screenshotPath);
    expect(data.screenshotPath).toMatch(
      /^landing-screenshots\/[0-9a-f-]+\.png$/,
    );
    expect(
      readFileSync(
        join(storage, 'landing-assets', 'page-2', 'css', 'app.css'),
        'utf8',
      ),
    ).toBe('body{}');
    expect(existsSync(join(storage, data.screenshotPath))).toBe(true);
    expect(existsSync(join(storage, 'landing-screenshots', 'shot.png'))).toBe(
      true,
    );
  });

  it('duplicate берёт следующий свободный slug -copy-N', async () => {
    prisma.landingPage.findUnique.mockImplementation(async ({ where }: any) => {
      if (where.id === 'page-1') return existing;
      if (where.slug === 'demo-copy') return { id: 'other' };
      return null;
    });
    const page = await service.duplicate('page-1');
    expect(page.slug).toBe('demo-copy-2');
  });

  it('delete возвращает 409, если страница используется в кампаниях', async () => {
    prisma.campaign.count.mockResolvedValue(2);
    await expect(
      service.delete('page-1', 'admin-1', '127.0.0.1'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.landingPage.delete).not.toHaveBeenCalled();
    expect(screenshots.deleteAssets).not.toHaveBeenCalled();
    expect(auth.audit).not.toHaveBeenCalled();
  });

  it('delete удаляет страницу, ассеты и скриншот и пишет аудит', async () => {
    mkdirSync(join(storage, 'landing-screenshots'), { recursive: true });
    writeFileSync(join(storage, 'landing-screenshots', 'shot.png'), 'png');

    await service.delete('page-1', 'admin-1', '127.0.0.1');

    expect(prisma.landingPage.delete).toHaveBeenCalledWith({
      where: { id: 'page-1' },
    });
    expect(screenshots.deleteAssets).toHaveBeenCalledWith('page-1');
    expect(existsSync(join(storage, 'landing-screenshots', 'shot.png'))).toBe(
      false,
    );
    expect(auth.audit).toHaveBeenCalledWith(
      'admin-1',
      'page.deleted',
      'LandingPage',
      'page-1',
      { slug: 'demo', name: 'Портал входа' },
      '127.0.0.1',
    );
  });

  it('delete не удаляет скриншот, если он ещё используется другой страницей', async () => {
    mkdirSync(join(storage, 'landing-screenshots'), { recursive: true });
    writeFileSync(join(storage, 'landing-screenshots', 'shot.png'), 'png');
    prisma.landingPage.count.mockResolvedValue(1);

    await service.delete('page-1', 'admin-1');

    expect(existsSync(join(storage, 'landing-screenshots', 'shot.png'))).toBe(
      true,
    );
  });
});
