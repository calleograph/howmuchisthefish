import { Test } from '@nestjs/testing';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { BadRequestException } from '@nestjs/common';
import { ScreenshotService } from './screenshot.service';

jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {
    constructor(private readonly values: Record<string, string> = {}) {}
    get(key: string, fallback?: string) {
      return this.values[key] ?? fallback;
    }
  },
}));
import { ConfigService } from '@nestjs/config';

// Регрессия: клонированная страница должна остаться самостоятельной копией
// после сохранения (§3 задания — раньше ресурсы продолжали грузиться с
// исходного сайта через <base href>). commitClonedAssets() переносит
// временную папку клона (tmp-{cloneId}) под постоянный id страницы — если
// эта логика сломается, сохранённая страница либо потеряет ресурсы, либо
// будет ссылаться на несуществующие файлы.
describe('ScreenshotService — локальное хранение ассетов граббера', () => {
  let storageRoot: string;
  let service: ScreenshotService;

  beforeEach(async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'hmitf-assets-test-'));
    const moduleRef = await Test.createTestingModule({
      providers: [
        ScreenshotService,
        {
          provide: ConfigService,
          useValue: new ConfigService({ STORAGE_ROOT: storageRoot }),
        },
      ],
    }).compile();
    service = moduleRef.get(ScreenshotService);
  });

  afterEach(async () => {
    await rm(storageRoot, { recursive: true, force: true });
  });

  it('переносит временную папку клона под постоянный id страницы', async () => {
    const cloneId = '123e4567-e89b-42d3-a456-426614174000';
    const tmpDir = join(storageRoot, 'landing-assets', `tmp-${cloneId}`);
    await mkdir(tmpDir, { recursive: true });
    await writeFile(join(tmpDir, 'asset-0.css'), 'body { color: red }');

    await service.commitClonedAssets(cloneId, 'page-1');

    const finalPath = service.assetPath('page-1', 'asset-0.css');
    const content = await readFile(finalPath, 'utf-8');
    expect(content).toBe('body { color: red }');
  });

  it('не падает, если у клона не было ассетов (временной папки не существует)', async () => {
    await expect(
      service.commitClonedAssets(
        '123e4567-e89b-42d3-a456-426614174099',
        'page-2',
      ),
    ).resolves.toBeUndefined();
  });

  it('deleteAssets удаляет всю папку ассетов страницы', async () => {
    const dir = join(storageRoot, 'landing-assets', 'page-3');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'asset-0.png'), 'fake-png-bytes');

    await service.deleteAssets('page-3');

    await expect(readFile(join(dir, 'asset-0.png'))).rejects.toThrow();
  });

  it('отклоняет traversal в cloneId и имени файла (не переносит и не отдаёт чужие папки)', async () => {
    const reportsDir = join(storageRoot, 'reports');
    await mkdir(reportsDir, { recursive: true });
    await writeFile(join(reportsDir, 'secret.pdf'), 'SECRET');

    await expect(
      service.commitClonedAssets('x/../../reports', 'page-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    // Папка reports не перенесена и на месте
    expect(await readFile(join(reportsDir, 'secret.pdf'), 'utf-8')).toBe(
      'SECRET',
    );

    expect(() => service.tmpClonedAssetPath('..', 'asset-0.css')).toThrow(
      BadRequestException,
    );
    expect(() =>
      service.tmpClonedAssetPath('a%2F..%2F..', 'asset-0.css'),
    ).toThrow(BadRequestException);
    expect(() =>
      service.tmpClonedAssetPath(
        '123e4567-e89b-42d3-a456-426614174000',
        '../reports/secret.pdf',
      ),
    ).toThrow(BadRequestException);
    expect(() =>
      service.tmpClonedAssetPath(
        '123e4567-e89b-42d3-a456-426614174000',
        'sub/asset.css',
      ),
    ).toThrow(BadRequestException);

    const ok = service.tmpClonedAssetPath(
      '123e4567-e89b-42d3-a456-426614174000',
      'asset-0.css',
    );
    expect(ok.endsWith('asset-0.css')).toBe(true);
  });
});
