jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
}));

import { mkdtemp, readdir, readFile, writeFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { UpdateService } from './update.service';

describe('UpdateService — плейсхолдеры safe_exchange.py init и атомарный request.json', () => {
  let dir: string;
  let service: UpdateService;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'hmf-update-svc-'));
    const config = {
      get: (_k: string, fallback?: unknown) => dir ?? fallback,
    } as any;
    service = new UpdateService(config);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('пустые JSON-плейсхолдеры {} трактуются как отсутствие данных (report=null, status=null), а не как объект без outcome', async () => {
    // Симулируем каталог сразу после `safe_exchange.py init` без реального обновления:
    // все .json содержат `{}` (сценарий падения 1.4.3 в UpdateTab `Object.entries(ov.report.outcome)`).
    for (const f of [
      'report.json',
      'status.json',
      'version_info.json',
      'helper.json',
    ]) {
      await writeFile(join(dir, f), '{}\n', 'utf8');
    }
    await writeFile(join(dir, 'history.ndjson'), '', 'utf8');

    const ov = await service.overview();
    expect(ov.report).toBeNull();
    expect(ov.status).toBeNull();
    expect(ov.version).toBeNull();
    expect(ov.helper.available).toBe(false);
    expect(ov.running).toBe(false);
    expect(ov.history).toEqual([]);
  });

  it('непустой report.json и свежий helper.json читаются как раньше (совместимость интерфейсов)', async () => {
    await writeFile(
      join(dir, 'report.json'),
      JSON.stringify({
        fromVersion: '1.4.2',
        toVersion: '1.4.4',
        outcome: { update: 'ok', deploy: 'ok', healthcheck: 'ok' },
        message: 'Обновление завершено',
      }),
    );
    await writeFile(
      join(dir, 'helper.json'),
      JSON.stringify({ ts: new Date().toISOString(), pid: 123 }),
    );

    const ov = await service.overview();
    expect(ov.report?.outcome.update).toBe('ok');
    expect(ov.helper.available).toBe(true);
  });

  it('requestAction пишет request.json атомарно (не оставляет .tmp файлов) и отклоняет дубль', async () => {
    await service.requestAction('check');
    const files = await readdir(dir);
    expect(files).toEqual(['request.json']);
    const saved = JSON.parse(await readFile(join(dir, 'request.json'), 'utf8'));
    expect(saved.action).toBe('check');
    expect(typeof saved.requestedAt).toBe('string');

    await expect(service.requestAction('backup')).rejects.toThrow(
      'Уже обрабатывается запрос',
    );
  });
});
