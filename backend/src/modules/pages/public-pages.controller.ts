import {
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { createReadStream, existsSync, statSync } from 'fs';
import { basename, resolve, sep } from 'path';
import { Public } from '../auth/public.decorator';
import { PagesService } from './pages.service';
import { ScreenshotService } from './screenshot.service';
import { EventsService } from '../events/events.service';
import {
  buildCapturingFormScript,
  buildSafeFormScript,
} from './safe-form-injector';
import { EXT_CONTENT_TYPE } from './asset-content-type';
import { normalizeArchivePath } from './archive.service';

/**
 * Публичная раздача учебных страниц по адресу /lp/{slug}?token=t1... Токен
 * подписанный; CSP sandbox изолирует пользовательский HTML в opaque origin
 * (ADR-0006). Раздача на чужом Host при привязанном домене запрещена.
 */
@ApiTags('public-pages')
@Public()
@Controller('lp')
export class PublicPagesController {
  constructor(
    private readonly pages: PagesService,
    private readonly events: EventsService,
    private readonly screenshots: ScreenshotService,
    private readonly config: ConfigService,
  ) {}

  @Get(':slug/assets/:filename')
  @Header('Cache-Control', 'public, max-age=300, must-revalidate')
  async asset(
    @Param('slug') slug: string,
    @Param('filename') filename: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const page = await this.pages.getBySlug(slug);
    this.assertHostAllowed(page.domain?.hostname, req);
    const safeFilename = basename(filename);
    const filePath = this.screenshots.assetPath(page.id, safeFilename);
    if (!existsSync(filePath)) throw new NotFoundException('Ресурс не найден');
    res.set('Content-Type', contentTypeByExtension(safeFilename));
    res.set('X-Content-Type-Options', 'nosniff');
    // Ассеты могут содержать SVG/HTML: при прямом открытии файла на основном
    // домене CSP sandbox запрещает исполнение скриптов (защита от stored XSS).
    res.set('Content-Security-Policy', "sandbox; default-src 'none'");
    res.set('Referrer-Policy', 'no-referrer');
    createReadStream(filePath).pipe(res);
  }

  @Get(':slug')
  @Header('Cache-Control', 'no-store')
  @Header('X-Frame-Options', 'DENY')
  @Header('Referrer-Policy', 'no-referrer')
  @Header(
    'Content-Security-Policy',
    "sandbox allow-scripts allow-forms allow-popups; default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; form-action 'self'",
  )
  async serve(
    @Param('slug') slug: string,
    @Query('token') token: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const page = await this.pages.getBySlug(slug);
    this.assertHostAllowed(page.domain?.hostname, req);

    // Доступ только по валидному подписанному токену цели, привязанной к этой
    // странице кампании (ADR-0019): без/с чужим токеном не отдаём HTML.
    // allowTest: подписанные тестовые ссылки из тестовой отправки письма
    // (V12-03) открывают страницу только на просмотр, без nonce и трекинга.
    const resolved = token
      ? await this.events
          .resolveTarget(token, { allowTest: true })
          .catch(() => null)
      : null;
    if (!token || !resolved || resolved.target.campaign?.pageId !== page.id) {
      res.status(404).type('text/plain').send('Страница не найдена');
      return;
    }

    let html = page.htmlSource;
    if (page.sourceUrl) {
      const baseHref = `/lp/${slug}/`;
      html = /<head[^>]*>/i.test(html)
        ? html.replace(
            /<head[^>]*>/i,
            (match) => `${match}<base href="${baseHref}">`,
          )
        : `<base href="${baseHref}">${html}`;
    }
    const nonce = await this.events.createNonceForSignedToken(token);
    if (nonce) {
      const publicBaseUrl = this.config.get<string>('PUBLIC_BASE_URL', '');
      const script = page.capturesCredentials
        ? buildCapturingFormScript(token, nonce, publicBaseUrl)
        : buildSafeFormScript(token, nonce, publicBaseUrl);
      html = injectBeforeBodyEnd(html, script);
    }
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  }

  // Вложенные файлы ZIP-архивов учебных страниц (/lp/{slug}/css/style.css и т.п.).
  @Get(':slug/*path')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Cache-Control', 'public, max-age=300, must-revalidate')
  async pageFile(
    @Param('slug') slug: string,
    @Param('path') path: string | string[],
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const page = await this.pages.getBySlug(slug);
    this.assertHostAllowed(page.domain?.hostname, req);
    const rel = normalizeArchivePath(
      Array.isArray(path) ? path.join('/') : String(path),
    );
    if (!rel) throw new NotFoundException('Файл не найден');
    const dir = resolve(this.screenshots.assetPath(page.id, ''));
    const target = resolve(dir, rel);
    if (
      !target.startsWith(dir + sep) ||
      !existsSync(target) ||
      !statSync(target).isFile()
    ) {
      throw new NotFoundException('Файл не найден');
    }
    res.set('Content-Type', contentTypeByExtension(target));
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "sandbox; default-src 'none'");
    res.set('Referrer-Policy', 'no-referrer');
    createReadStream(target).pipe(res);
  }

  private assertHostAllowed(
    pageDomainHostname: string | undefined,
    req: Request,
  ) {
    const host = (req.headers.host ?? '').split(':')[0].toLowerCase();
    const baseHost = hostFromUrl(
      this.config.get<string>('PUBLIC_BASE_URL', ''),
    );
    if (!pageDomainHostname) return;
    if (
      host === pageDomainHostname.toLowerCase() ||
      (baseHost && host === baseHost)
    )
      return;
    throw new NotFoundException('Страница не найдена');
  }
}

function hostFromUrl(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function contentTypeByExtension(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  return EXT_CONTENT_TYPE[ext] ?? 'application/octet-stream';
}

function injectBeforeBodyEnd(html: string, snippet: string): string {
  const closingBodyIndex = html.toLowerCase().lastIndexOf('</body>');
  if (closingBodyIndex === -1) return html + snippet;
  return (
    html.slice(0, closingBodyIndex) + snippet + html.slice(closingBodyIndex)
  );
}
