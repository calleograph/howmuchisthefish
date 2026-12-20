jest.mock('pg-boss', () => ({ PgBoss: class PgBoss {} }));
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('../auth/auth.service', () => ({
  AuthService: class AuthService {},
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
import AdmZip = require('adm-zip');
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  normalizeArchivePath,
  PagesArchiveService,
  parsePageArchive,
} from './archive.service';

function buildZip(files: Record<string, string | Buffer>): Buffer {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) {
    zip.addFile(
      name,
      Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'),
    );
  }
  return zip.toBuffer();
}

describe('ZIP-архивы учебных страниц', () => {
  it('normalizeArchivePath отклоняет traversal, absolute и управляющие символы', () => {
    expect(normalizeArchivePath('css/style.css')).toBe('css/style.css');
    expect(normalizeArchivePath('./images/a.png')).toBe('images/a.png');
    expect(normalizeArchivePath('..\\evil.txt')).toBeNull();
    expect(normalizeArchivePath('a/../../evil.txt')).toBeNull();
    expect(normalizeArchivePath('/etc/passwd')).toBeNull();
    expect(normalizeArchivePath('C:/windows/system32')).toBeNull();
    expect(normalizeArchivePath('a/\u0000b')).toBeNull();
    expect(normalizeArchivePath('')).toBeNull();
  });

  it('parsePageArchive извлекает index.html и вложенные файлы, срезает общий корневой каталог', () => {
    const archive = parsePageArchive(
      buildZip({
        'site/index.html':
          '<html><body><form action="https://evil.example"><input name="password"></form></body></html>',
        'site/css/style.css': 'body{color:red}',
        'site/images/logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47]),
        '__MACOSX/._index.html': 'junk',
      }),
    );
    expect(archive.html).toContain('https://evil.example');
    expect(archive.files.map((f) => f.path).sort()).toEqual([
      'css/style.css',
      'images/logo.png',
    ]);
  });

  it('parsePageArchive отклоняет zip-slip, опасные расширения, пустой архив и архив без index.html', () => {
    const slipZip = new AdmZip();
    slipZip.addFile('index.html', Buffer.from('<html></html>'));
    slipZip.addFile('evil.txt', Buffer.from('x'));
    slipZip.getEntries().find((e) => e.entryName === 'evil.txt')!.entryName =
      '../evil.txt';
    expect(() => parsePageArchive(slipZip.toBuffer())).toThrow(
      /Недопустимый путь/,
    );
    expect(() =>
      parsePageArchive(
        buildZip({ 'index.html': '<html></html>', 'payload.exe': 'MZ' }),
      ),
    ).toThrow(/Недопустимый тип/);
    expect(() =>
      parsePageArchive(buildZip({ 'about.html': '<html></html>' })),
    ).toThrow(/нет index.html/);
    expect(() => parsePageArchive(Buffer.from('not a zip'))).toThrow();
    expect(() => parsePageArchive(Buffer.alloc(0))).toThrow();
  });

  it('parsePageArchive ограничивает число файлов (300)', () => {
    const files: Record<string, string> = { 'index.html': '<html></html>' };
    for (let i = 0; i < 301; i++) files[`img/f${i}.png`] = 'x';
    expect(() => parsePageArchive(buildZip(files))).toThrow(/больше 300/);
  });

  it('importArchive сохраняет файлы, переписывает формы и добавляет base href; exportArchive возвращает архив', async () => {
    const storage = mkdtempSync(join(tmpdir(), 'hmf-archive-'));
    const created: any = {
      id: 'page-1',
      name: 'Импорт',
      slug: 'imported-page',
      htmlSource: '',
      capturesCredentials: false,
      domainId: null,
    };
    const prisma: any = {
      landingPage: {
        findUnique: jest.fn(async ({ where }: any) =>
          where.slug === 'imported-page' && created.htmlSource
            ? created
            : where.id === 'page-1'
              ? created
              : null,
        ),
        create: jest.fn(async ({ data }: any) => {
          Object.assign(created, data);
          return created;
        }),
        update: jest.fn(async ({ data }: any) => Object.assign(created, data)),
      },
    };
    const screenshots: any = { generate: jest.fn().mockResolvedValue(null) };
    const auth: any = { audit: jest.fn() };
    const config: any = {
      get: (k: string, fb: string) => (k === 'STORAGE_ROOT' ? storage : fb),
    };
    const service = new PagesArchiveService(prisma, config, screenshots, auth);
    try {
      const zip = buildZip({
        'index.html':
          '<html><head><title>Вход</title></head><body><form action="https://bank.example" method="get"><input name="login"></form></body></html>',
        'css/app.css': 'body{background:#fff}',
        'img/logo.svg': '<svg></svg>',
      });
      const page = await service.importArchive(
        zip,
        {
          name: 'Импорт',
          slug: 'imported-page',
          formEnabled: true,
          capturesCredentials: false,
        },
        'admin-1',
        '127.0.0.1',
      );
      expect(page.filesCount).toBe(2);
      expect(created.htmlSource).toContain('<base href="/lp/imported-page/">');
      expect(created.htmlSource).toContain('<form action="" method="post">');
      expect(created.htmlSource).not.toContain('https://bank.example');
      expect(
        readFileSync(
          join(storage, 'landing-assets', 'page-1', 'css', 'app.css'),
          'utf8',
        ),
      ).toBe('body{background:#fff}');
      expect(auth.audit).toHaveBeenCalledWith(
        'admin-1',
        'page.imported_archive',
        'LandingPage',
        'page-1',
        expect.objectContaining({ files: 2 }),
        '127.0.0.1',
      );

      const exported = await service.exportArchive('page-1');
      expect(exported.filename).toBe('imported-page.zip');
      const outZip = new AdmZip(exported.buffer);
      const names = outZip
        .getEntries()
        .map((e) => e.entryName)
        .sort();
      expect(names).toEqual(['css/app.css', 'img/logo.svg', 'index.html']);
      expect(outZip.readAsText('index.html')).toContain('Вход');
    } finally {
      rmSync(storage, { recursive: true, force: true });
    }
  });

  it('replaceArchive заменяет ассеты и HTML, сохраняет slug и удаляет backup', async () => {
    const storage = mkdtempSync(join(tmpdir(), 'hmf-replace-'));
    const page: any = {
      id: 'page-1',
      slug: 'keep-slug',
      htmlSource: '<html>old</html>',
    };
    const prisma: any = {
      landingPage: {
        findUnique: jest.fn(async ({ where }: any) =>
          where.id === 'page-1' ? page : null,
        ),
        update: jest.fn(async ({ data }: any) => Object.assign(page, data)),
      },
    };
    const screenshots: any = { generate: jest.fn().mockResolvedValue(null) };
    const auth: any = { audit: jest.fn() };
    const config: any = {
      get: (k: string, fb: string) => (k === 'STORAGE_ROOT' ? storage : fb),
    };
    const service = new PagesArchiveService(prisma, config, screenshots, auth);
    const oldFile = join(storage, 'landing-assets', 'page-1', 'css', 'old.css');
    mkdirSync(join(storage, 'landing-assets', 'page-1', 'css'), {
      recursive: true,
    });
    writeFileSync(oldFile, 'old');
    try {
      const result = await service.replaceArchive(
        'page-1',
        buildZip({
          'index.html':
            '<html><head></head><body><form action="https://evil.example"></form></body></html>',
          'css/new.css': 'new',
          'js/app.js': 'console.log(1)',
        }),
        'admin-1',
        '127.0.0.1',
      );
      expect(result.filesCount).toBe(2);
      expect(page.slug).toBe('keep-slug');
      expect(page.htmlSource).toContain('<base href="/lp/keep-slug/">');
      expect(page.htmlSource).toContain('<form action="" method="post">');
      expect(page.htmlSource).not.toContain('https://evil.example');
      expect(existsSync(oldFile)).toBe(false);
      expect(
        readFileSync(
          join(storage, 'landing-assets', 'page-1', 'css', 'new.css'),
          'utf8',
        ),
      ).toBe('new');
      expect(readdirSync(join(storage, 'landing-assets'))).toEqual(['page-1']);
      expect(auth.audit).toHaveBeenCalledWith(
        'admin-1',
        'page.archive_replaced',
        'LandingPage',
        'page-1',
        { slug: 'keep-slug', files: 2, bytes: expect.any(Number) },
        '127.0.0.1',
      );
    } finally {
      rmSync(storage, { recursive: true, force: true });
    }
  });

  it('replaceArchive откатывает старые ассеты и HTML при ошибке БД и убирает staging/backup', async () => {
    const storage = mkdtempSync(join(tmpdir(), 'hmf-replace-fail-'));
    const page: any = {
      id: 'page-1',
      slug: 'keep-slug',
      htmlSource: '<html>old</html>',
    };
    const prisma: any = {
      landingPage: {
        findUnique: jest.fn(async () => page),
        update: jest.fn().mockRejectedValue(new Error('db down')),
      },
    };
    const screenshots: any = { generate: jest.fn() };
    const auth: any = { audit: jest.fn() };
    const config: any = {
      get: (k: string, fb: string) => (k === 'STORAGE_ROOT' ? storage : fb),
    };
    const service = new PagesArchiveService(prisma, config, screenshots, auth);
    const oldFile = join(storage, 'landing-assets', 'page-1', 'css', 'old.css');
    mkdirSync(join(storage, 'landing-assets', 'page-1', 'css'), {
      recursive: true,
    });
    writeFileSync(oldFile, 'old');
    try {
      await expect(
        service.replaceArchive(
          'page-1',
          buildZip({ 'index.html': '<html>new</html>', 'css/new.css': 'new' }),
          'admin-1',
        ),
      ).rejects.toThrow('db down');
      expect(readFileSync(oldFile, 'utf8')).toBe('old');
      expect(
        existsSync(join(storage, 'landing-assets', 'page-1', 'css', 'new.css')),
      ).toBe(false);
      expect(readdirSync(join(storage, 'landing-assets'))).toEqual(['page-1']);
      expect(page.htmlSource).toBe('<html>old</html>');
      expect(screenshots.generate).not.toHaveBeenCalled();
      expect(auth.audit).not.toHaveBeenCalled();
    } finally {
      rmSync(storage, { recursive: true, force: true });
    }
  });
});
