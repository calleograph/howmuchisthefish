import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { createReadStream, lstatSync } from 'fs';
import { resolve, sep } from 'path';
import { Permissions } from '../auth/permissions.decorator';
import { Public } from '../auth/public.decorator';
import { PagesService } from './pages.service';
import { PagesArchiveService } from './archive.service';
import type { Principal } from '../auth/permissions';
import { ScreenshotService } from './screenshot.service';
import { CreatePageDto, UpdatePageDto, CloneUrlDto } from './dto/page.dto';
import { EXT_CONTENT_TYPE } from './asset-content-type';
import { AuthService } from '../auth/auth.service';

@ApiTags('pages')
@ApiBearerAuth()
@Controller('pages')
export class PagesController {
  constructor(
    private readonly pages: PagesService,
    private readonly screenshots: ScreenshotService,
    private readonly pagesArchive: PagesArchiveService,
    private readonly auth: AuthService,
  ) {}

  @Get()
  @Permissions('content:read')
  list(@Query('includeArchived') includeArchived?: string) {
    return this.pages.list(includeArchived === 'true');
  }

  // Раздача ресурсов клона ДО сохранения страницы — редактор показывает
  // предпросмотр по cloneId (см. clonePreview ниже), у которого ещё нет
  // slug для /lp/:slug/assets/:filename. @Public(), не JWT: обычные
  // ресурсные запросы браузера (img/link в iframe-предпросмотре) не несут
  // Authorization-заголовок, подставить его некуда. Защита —
  // непредсказуемый cloneId (UUID), тот же принцип, что у trackingToken
  // участника кампании: самостоятельная непрозрачная строка как секрет,
  // не отдельный auth-слой. Живёт недолго — до сохранения страницы
  // (дальше раздача идёт по постоянному pageId тем же способом).
  // Регистрируется ПЕРЕД :id, иначе Nest принял бы "clone-preview" за id.
  @Public()
  @Get('clone-preview/:cloneId/assets/:filename')
  async clonePreviewAsset(
    @Param('cloneId') cloneId: string,
    @Param('filename') filename: string,
    @Res() res: Response,
  ) {
    // tmpClonedAssetPath валидирует UUID cloneId и containment пути (без «..»/«/»).
    const filePath = this.screenshots.tmpClonedAssetPath(cloneId, filename);
    let isFile = false;
    try {
      isFile = lstatSync(filePath).isFile(); // lstat — симлинки не раздаём
    } catch {
      isFile = false;
    }
    if (!isFile) throw new NotFoundException('Ресурс не найден');
    const ext = filePath.split('.').pop()?.toLowerCase() ?? '';
    res.set(
      'Content-Type',
      EXT_CONTENT_TYPE[ext] ?? 'application/octet-stream',
    );
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "sandbox; default-src 'none'");
    res.set('Referrer-Policy', 'no-referrer');
    res.set('Cache-Control', 'no-store');
    createReadStream(filePath).pipe(res);
  }

  @Get(':id')
  @Permissions('content:read')
  get(@Param('id') id: string) {
    return this.pages.get(id);
  }

  // Отдаёт превью-скриншот, если он был сгенерирован (screenshot-service
  // запущен и успел обработать страницу) — 404, если скриншота ещё нет.
  // Требует content:read: /lp/:slug открывается только по подписанному токену,
  // поэтому и превью черновиков/архивных страниц не должно быть публичным.
  // Фронтенд загружает его с Bearer-заголовком через fetch→Blob→objectURL.
  @Get(':id/screenshot')
  @Permissions('content:read')
  async screenshot(@Param('id') id: string, @Res() res: Response) {
    const page = await this.pages.get(id);
    const storageRoot = process.env.STORAGE_ROOT ?? '/data/storage';
    if (!page.screenshotPath)
      throw new NotFoundException('Превью ещё не создано');
    const root = resolve(storageRoot);
    const filePath = resolve(root, page.screenshotPath);
    if (!filePath.startsWith(root + sep))
      throw new NotFoundException('Превью ещё не создано');
    let isFile = false;
    try {
      isFile = lstatSync(filePath).isFile();
    } catch {
      isFile = false;
    }
    if (!isFile) throw new NotFoundException('Превью ещё не создано');
    res.set('Content-Type', 'image/png');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'private, max-age=60');
    createReadStream(filePath).pipe(res);
  }

  @Permissions('content:manage')
  @Post()
  create(@Body() dto: CreatePageDto) {
    return this.pages.create(dto);
  }

  @Permissions('content:manage')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  @Post('import-archive')
  importArchive(
    @UploadedFile() file: Express.Multer.File,
    @Body()
    body: {
      name?: string;
      slug?: string;
      formEnabled?: string;
      capturesCredentials?: string;
      domainId?: string;
    },
    @Req() req: Request & { user: Principal },
  ) {
    if (!file?.buffer?.length)
      throw new BadRequestException('ZIP-файл не передан');
    return this.pagesArchive.importArchive(
      file.buffer,
      {
        name: body.name ?? '',
        slug: body.slug ?? '',
        formEnabled:
          body.formEnabled === undefined ? true : body.formEnabled === 'true',
        capturesCredentials: body.capturesCredentials === 'true',
        domainId: body.domainId || undefined,
      },
      req.user.id,
      req.ip,
    );
  }

  @Permissions('content:read')
  @Get(':id/export-archive')
  async exportArchive(@Param('id') id: string, @Res() res: Response) {
    const { filename, buffer } = await this.pagesArchive.exportArchive(id);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    );
    res.send(buffer);
  }

  // Граббер страниц: получает готовый HTML по URL (headless-рендер, не
  // просто curl — работает для SPA), НЕ сохраняет страницу сразу —
  // администратор видит результат в редакторе и сам решает, сохранять ли,
  // прежде чем он станет реальным лендингом кампании. См. docs/SECURITY.md
  // "Граббер страниц" про ограничения (CSP/anti-cloning/authwalled сайты).
  @Permissions('content:manage')
  @Post('clone-preview')
  async clonePreview(
    @Body() dto: CloneUrlDto,
    @Req() req: Request & { user: Principal },
  ) {
    const result = await this.pages.clonePreview(dto.url);
    await this.auth.audit(
      req.user.id,
      'clone.preview',
      'LandingPage',
      null,
      {
        url: dto.url,
        sourceUrl: result.sourceUrl,
        assetCount: result.assetCount,
      },
      req.ip,
    );
    return result;
  }

  @Permissions('content:manage')
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdatePageDto) {
    return this.pages.update(id, dto);
  }

  @Permissions('content:manage')
  @Post(':id/duplicate')
  duplicate(@Param('id') id: string) {
    return this.pages.duplicate(id);
  }

  @Permissions('content:manage')
  @Post(':id/archive')
  archive(@Param('id') id: string) {
    return this.pages.archive(id);
  }

  @Permissions('content:manage')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  @Post(':id/replace-archive')
  replaceArchive(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @Req() req: Request & { user: Principal },
  ) {
    if (!file?.buffer?.length)
      throw new BadRequestException('ZIP-файл не передан');
    return this.pagesArchive.replaceArchive(
      id,
      file.buffer,
      req.user.id,
      req.ip,
    );
  }

  @Permissions('content:manage')
  @Delete(':id')
  delete(@Param('id') id: string, @Req() req: Request & { user: Principal }) {
    return this.pages.delete(id, req.user.id, req.ip);
  }
}
