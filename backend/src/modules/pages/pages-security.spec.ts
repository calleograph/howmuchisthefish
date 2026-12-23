jest.mock('@nestjs/jwt', () => ({ JwtService: class JwtService {} }));
jest.mock('pg-boss', () => ({ PgBoss: class PgBoss {} }));
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('qrcode', () => ({
  toDataURL: jest.fn(async () => 'data:image/png;base64,stub'),
}));

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PassThrough } from 'stream';
import { PagesController } from './pages.controller';
import { ScreenshotService } from './screenshot.service';
import { IS_PUBLIC_KEY } from '../auth/public.decorator';
import { PERMISSIONS_KEY } from '../auth/permissions.decorator';

const UUID_1 = '123e4567-e89b-42d3-a456-426614174000';

async function runStream(
  handler: Promise<unknown>,
  res: PassThrough & { set: jest.Mock },
) {
  await handler;
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    res.on('error', reject);
  });
}

function makeRes() {
  const res = new PassThrough() as PassThrough & { set: jest.Mock };
  res.set = jest.fn();
  return res;
}

describe('PagesController — безопасность публичных маршрутов ассетов и превью', () => {
  let storageRoot: string;
  let oldStorage: string | undefined;

  beforeEach(() => {
    storageRoot = mkdtempSync(join(tmpdir(), 'hmf-pages-sec-'));
    oldStorage = process.env.STORAGE_ROOT;
    process.env.STORAGE_ROOT = storageRoot;
  });

  afterEach(() => {
    if (oldStorage === undefined) delete process.env.STORAGE_ROOT;
    else process.env.STORAGE_ROOT = oldStorage;
    rmSync(storageRoot, { recursive: true, force: true });
  });

  function makeController(
    screenshotPath: string | null = 'landing-screenshots/shot.png',
  ) {
    const config = {
      get: (k: string, fb?: string) =>
        k === 'STORAGE_ROOT' ? storageRoot : fb,
    };
    const screenshots = new ScreenshotService(config as any);
    const pages = { get: jest.fn(async () => ({ id: 'p1', screenshotPath })) };
    const controller = new PagesController(
      pages as any,
      screenshots,
      {} as any,
      {} as any,
    );
    return { controller, screenshots };
  }

  it('clonePreviewAsset отдаёт валидный файл, но отклоняет traversal cloneId и симлинки', async () => {
    const { controller } = makeController();
    const dir = join(storageRoot, 'landing-assets', `tmp-${UUID_1}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'asset-0.css'), 'body { color: red }');
    const secretFile = join(storageRoot, 'outside-secret.txt');
    writeFileSync(secretFile, 'TOP-SECRET-ENV');

    const okRes = makeRes();
    const body = await runStream(
      controller.clonePreviewAsset(UUID_1, 'asset-0.css', okRes as any),
      okRes,
    );
    expect(body).toBe('body { color: red }');

    // Подменённый cloneId — 400 (BadRequest), секретный файл не прочитан
    const evilIds = ['..', 'a/../../..', '%2e%2e', '..\\..'];
    for (const cid of evilIds) {
      await expect(
        controller.clonePreviewAsset(
          cid,
          'outside-secret.txt',
          makeRes() as any,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    }

    // Симлинк внутри временной папки наружу не раздаётся (lstat, не stat)
    symlinkSync(secretFile, join(dir, 'link.css'));
    await expect(
      controller.clonePreviewAsset(UUID_1, 'link.css', makeRes() as any),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('screenshot требует content:read (не @Public) и не выходит за storageRoot', async () => {
    const meta = Reflect.getMetadata(
      PERMISSIONS_KEY,
      PagesController.prototype.screenshot,
    );
    expect(meta).toEqual(['content:read']);
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, PagesController.prototype.screenshot),
    ).not.toBe(true);

    mkdirSync(join(storageRoot, 'landing-screenshots'), { recursive: true });
    writeFileSync(
      join(storageRoot, 'landing-screenshots', 'shot.png'),
      'PNG-BYTES',
    );
    const { controller } = makeController('landing-screenshots/shot.png');
    const res = makeRes();
    const body = await runStream(controller.screenshot('p1', res as any), res);
    expect(body).toBe('PNG-BYTES');

    const outsideRes = makeRes();
    const outside = makeController('../outside-secret.txt');
    writeFileSync(join(storageRoot, 'outside-secret.txt'), 'ENV-SECRET');
    await expect(
      outside.controller.screenshot('p1', outsideRes as any),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
