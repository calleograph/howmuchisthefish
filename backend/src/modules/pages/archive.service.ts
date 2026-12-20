import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
// eslint-disable-next-line @typescript-eslint/no-require-imports
import AdmZip = require('adm-zip');
import { randomUUID } from 'crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'fs/promises';
import { dirname, extname, join, resolve, sep } from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import { ScreenshotService } from './screenshot.service';
import { rewriteFormsForCapture } from './form-rewriter';
import { EXT_CONTENT_TYPE } from './asset-content-type';

const MAX_ARCHIVE_BYTES = 10 * 1024 * 1024;
const MAX_ENTRIES = 300;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const MAX_DEPTH = 10;
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ALLOWED_EXTENSIONS = new Set([
  ...Object.keys(EXT_CONTENT_TYPE),
  'html',
  'htm',
  'jpeg',
  'eot',
  'json',
  'txt',
  'xml',
  'mp4',
  'webm',
]);

export interface ParsedArchive {
  html: string;
  files: Array<{ path: string; data: Buffer }>;
}

export interface ImportArchiveMeta {
  name: string;
  slug: string;
  formEnabled?: boolean;
  capturesCredentials?: boolean;
  domainId?: string;
}

/** Безопасная нормализация пути внутри архива: без absolute, .., диска, control-символов. */
export function normalizeArchivePath(raw: string): string | null {
  const unified = raw.replace(/\\/g, '/').trim();
  if (!unified || unified.startsWith('/') || /^[a-zA-Z]:/.test(unified))
    return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(unified)) return null;
  const segments: string[] = [];
  for (const part of unified.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') return null;
    segments.push(part);
  }
  if (segments.length === 0 || segments.length > MAX_DEPTH) return null;
  return segments.join('/');
}

/** Разбирает ZIP-архив учебной страницы с проверками zip-slip, бомб и типов файлов. */
export function parsePageArchive(buffer: Buffer): ParsedArchive {
  if (!buffer?.length) throw new BadRequestException('Пустой архив');
  if (buffer.length > MAX_ARCHIVE_BYTES)
    throw new BadRequestException('Архив больше 10 МБ');

  let zip: AdmZip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    throw new BadRequestException('Некорректный ZIP-архив');
  }

  const rawEntries = zip.getEntries().filter((e) => !e.isDirectory);
  if (rawEntries.length === 0) throw new BadRequestException('Архив пуст');
  if (rawEntries.length > MAX_ENTRIES) {
    throw new BadRequestException(`В архиве больше ${MAX_ENTRIES} файлов`);
  }

  const map = new Map<string, Buffer>();
  let total = 0;
  for (const entry of rawEntries) {
    const path = normalizeArchivePath(entry.entryName);
    if (!path) {
      throw new BadRequestException(
        `Недопустимый путь в архиве: ${entry.entryName}`,
      );
    }
    if (path.startsWith('__MACOSX/') || path.endsWith('.DS_Store')) continue;
    const ext = extname(path).slice(1).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      throw new BadRequestException(`Недопустимый тип файла в архиве: ${path}`);
    }
    // Объявленный размер может быть подделан — проверяем и после распаковки.
    if (entry.header.size > MAX_FILE_BYTES) {
      throw new BadRequestException(`Файл больше 5 МБ: ${path}`);
    }
    const data = entry.getData();
    if (data.length > MAX_FILE_BYTES) {
      throw new BadRequestException(`Файл больше 5 МБ: ${path}`);
    }
    total += data.length;
    if (total > MAX_TOTAL_BYTES) {
      throw new BadRequestException(
        'Суммарный размер файлов архива больше 20 МБ',
      );
    }
    map.set(path, data);
  }
  if (map.size === 0) throw new BadRequestException('Архив не содержит файлов');

  // Если index.html лежит в единственном корневом каталоге — срезаем префикс.
  const hasRootIndex = ['index.html', 'index.htm'].some((k) => map.has(k));
  if (!hasRootIndex) {
    const roots = new Set([...map.keys()].map((p) => p.split('/')[0]));
    if (roots.size === 1) {
      const rootPrefix = `${[...roots][0]}/`;
      if ([...map.keys()].some((p) => p.startsWith(rootPrefix))) {
        const stripped = new Map<string, Buffer>();
        for (const [p, data] of map) {
          if (p.startsWith(rootPrefix))
            stripped.set(p.slice(rootPrefix.length), data);
        }
        map.clear();
        for (const [p, data] of stripped) map.set(p, data);
      }
    }
  }

  const indexKey = ['index.html', 'index.htm'].find((k) => map.has(k));
  if (!indexKey)
    throw new BadRequestException('В архиве нет index.html в корне');
  const html = map.get(indexKey)!.toString('utf8');
  map.delete(indexKey);
  return {
    html,
    files: [...map.entries()].map(([path, data]) => ({ path, data })),
  };
}

@Injectable()
export class PagesArchiveService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly screenshots: ScreenshotService,
    private readonly auth: AuthService,
  ) {}

  private storageRoot() {
    return this.config.get<string>('STORAGE_ROOT', '/data/storage');
  }

  private pageAssetsDir(pageId: string) {
    return join(this.storageRoot(), 'landing-assets', pageId);
  }

  private withBaseHref(html: string, slug: string): string {
    const preparedHtml = rewriteFormsForCapture(html);
    // База для относительных ссылок: /lp/{slug}/ (файлы архива раздаются по /lp/{slug}/*).
    return /<head[^>]*>/i.test(preparedHtml)
      ? preparedHtml.replace(
          /<head[^>]*>/i,
          (m) => `${m}<base href="/lp/${slug}/">`,
        )
      : `<base href="/lp/${slug}/">${preparedHtml}`;
  }

  async importArchive(
    buffer: Buffer,
    meta: ImportArchiveMeta,
    actorId: string,
    ip?: string,
  ) {
    const slug = (meta.slug || '').trim().toLowerCase();
    if (!SLUG_RE.test(slug)) {
      throw new BadRequestException(
        'slug: только строчные латинские буквы, цифры и дефис',
      );
    }
    if (!meta.name?.trim())
      throw new BadRequestException('Укажите название страницы');
    const existing = await this.prisma.landingPage.findUnique({
      where: { slug },
    });
    if (existing)
      throw new ConflictException('Страница с таким адресом уже существует');
    if (meta.domainId) {
      const domain = await this.prisma.domain.findUnique({
        where: { id: meta.domainId },
      });
      if (!domain) throw new NotFoundException('Домен не найден');
      if (domain.verificationStatus !== 'VERIFIED') {
        throw new BadRequestException('Домен ещё не верифицирован');
      }
    }

    const { html, files } = parsePageArchive(buffer);
    const htmlWithBase = this.withBaseHref(html, slug);

    const page = await this.prisma.landingPage.create({
      data: {
        name: meta.name.trim().slice(0, 200),
        slug,
        htmlSource: htmlWithBase,
        formEnabled: meta.formEnabled ?? true,
        capturesCredentials: meta.capturesCredentials ?? false,
        sourceUrl: null,
        domainId: meta.domainId,
      },
    });

    const dir = this.pageAssetsDir(page.id);
    const dirResolved = resolve(dir);
    try {
      for (const file of files) {
        const target = resolve(dirResolved, file.path);
        if (!target.startsWith(dirResolved + sep)) {
          throw new BadRequestException(
            `Недопустимый путь файла: ${file.path}`,
          );
        }
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, file.data);
      }
    } catch (err) {
      // Не оставляем страницу с неполными ассетами при ошибке ФС.
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      await this.prisma.landingPage
        .delete({ where: { id: page.id } })
        .catch(() => undefined);
      throw err;
    }

    this.screenshots
      .generate(htmlWithBase)
      .then((path) =>
        path
          ? this.prisma.landingPage.update({
              where: { id: page.id },
              data: { screenshotPath: path },
            })
          : null,
      )
      .catch(() => undefined);

    await this.auth.audit(
      actorId,
      'page.imported_archive',
      'LandingPage',
      page.id,
      { slug, files: files.length, bytes: buffer.length },
      ip,
    );
    return { ...page, filesCount: files.length };
  }

  async replaceArchive(
    pageId: string,
    buffer: Buffer,
    actorId: string,
    ip?: string,
  ) {
    const page = await this.prisma.landingPage.findUnique({
      where: { id: pageId },
    });
    if (!page) throw new NotFoundException('Страница не найдена');
    const { html, files } = parsePageArchive(buffer);
    const htmlWithBase = this.withBaseHref(html, page.slug);

    const assetsRoot = resolve(this.storageRoot(), 'landing-assets');
    const targetDir = resolve(assetsRoot, page.id);
    if (!targetDir.startsWith(assetsRoot + sep)) {
      throw new BadRequestException('Недопустимый идентификатор страницы');
    }
    const suffix = randomUUID();
    const stagingDir = join(assetsRoot, `.staging-${page.id}-${suffix}`);
    const backupDir = join(assetsRoot, `.backup-${page.id}-${suffix}`);
    const stagingResolved = resolve(stagingDir);
    let backedUp = false;

    try {
      await mkdir(stagingResolved, { recursive: true });
      for (const file of files) {
        const target = resolve(stagingResolved, file.path);
        if (!target.startsWith(stagingResolved + sep)) {
          throw new BadRequestException(
            `Недопустимый путь файла: ${file.path}`,
          );
        }
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, file.data);
      }

      try {
        await rename(targetDir, backupDir);
        backedUp = true;
      } catch (err: any) {
        if (err?.code !== 'ENOENT') throw err;
      }

      try {
        await rename(stagingResolved, targetDir);
      } catch (err) {
        if (backedUp) await rename(backupDir, targetDir).catch(() => undefined);
        throw err;
      }

      let updated;
      try {
        updated = await this.prisma.landingPage.update({
          where: { id: page.id },
          data: { htmlSource: htmlWithBase },
        });
      } catch (err) {
        await rm(targetDir, { recursive: true, force: true }).catch(
          () => undefined,
        );
        if (backedUp) await rename(backupDir, targetDir).catch(() => undefined);
        throw err;
      }

      if (backedUp) {
        await rm(backupDir, { recursive: true, force: true }).catch(
          () => undefined,
        );
      }

      this.screenshots
        .generate(htmlWithBase)
        .then((path) =>
          path
            ? this.prisma.landingPage.update({
                where: { id: page.id },
                data: { screenshotPath: path },
              })
            : null,
        )
        .catch(() => undefined);

      await this.auth.audit(
        actorId,
        'page.archive_replaced',
        'LandingPage',
        page.id,
        { slug: page.slug, files: files.length, bytes: buffer.length },
        ip,
      );
      return { ...updated, filesCount: files.length, bytes: buffer.length };
    } catch (err) {
      await rm(stagingDir, { recursive: true, force: true }).catch(
        () => undefined,
      );
      throw err;
    }
  }

  async exportArchive(
    pageId: string,
  ): Promise<{ filename: string; buffer: Buffer }> {
    const page = await this.prisma.landingPage.findUnique({
      where: { id: pageId },
    });
    if (!page) throw new NotFoundException('Страница не найдена');
    const zip = new AdmZip();
    zip.addFile('index.html', Buffer.from(page.htmlSource, 'utf8'));
    await this.collectFiles(
      this.pageAssetsDir(page.id),
      '',
      zip,
      page.htmlSource,
    );
    return { filename: `${page.slug}.zip`, buffer: zip.toBuffer() };
  }

  private async collectFiles(
    currentDir: string,
    relDir: string,
    zip: AdmZip,
    htmlSource: string,
  ) {
    let entries: Array<{
      name: string;
      isDirectory: () => boolean;
      isFile: () => boolean;
    }>;
    try {
      entries = await readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(currentDir, entry.name);
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await this.collectFiles(full, rel, zip, htmlSource);
      } else if (entry.isFile()) {
        // index.html всегда берётся из htmlSource (актуальная версия после редактора).
        if (rel === 'index.html' || rel === 'index.htm') continue;
        // Плоские файлы клонированных страниц (asset-0.css) в HTML лежат под assets/.
        const mappedRel =
          !rel.includes('/') && htmlSource.includes(`assets/${rel}`)
            ? `assets/${rel}`
            : rel;
        const data = await readFile(full);
        zip.addFile(mappedRel, data);
      }
    }
  }
}
