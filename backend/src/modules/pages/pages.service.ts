import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { existsSync } from 'fs';
import { copyFile, cp, mkdir, rm } from 'fs/promises';
import { extname, join, resolve, sep } from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import { ScreenshotService } from './screenshot.service';
import { CreatePageDto, UpdatePageDto } from './dto/page.dto';
import { rewriteFormsForCapture } from './form-rewriter';

@Injectable()
export class PagesService {
  private readonly logger = new Logger(PagesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly screenshots: ScreenshotService,
    private readonly config: ConfigService,
    private readonly auth: AuthService,
  ) {}

  private storageRoot() {
    return this.config.get<string>('STORAGE_ROOT', '/data/storage');
  }

  private assetsDir(pageId: string) {
    return join(this.storageRoot(), 'landing-assets', pageId);
  }

  // Привязать страницу можно только к верифицированному домену — незачем
  // публиковать на домене, владение которым ещё не подтверждено DNS-записью
  // (см. domains.service.ts verify()).
  private async assertDomainUsable(domainId: string | null | undefined) {
    if (!domainId) return;
    const domain = await this.prisma.domain.findUnique({
      where: { id: domainId },
    });
    if (!domain) throw new NotFoundException('Домен не найден');
    if (domain.verificationStatus !== 'VERIFIED') {
      throw new BadRequestException(
        'Домен ещё не верифицирован — сначала подтвердите владение через TXT-запись',
      );
    }
  }

  // Fire-and-forget: не блокирует ответ на create/update, сервис скриншотов
  // опционален и может отсутствовать (до 15с на попытку соединения).
  private regenerateScreenshot(pageId: string, html: string) {
    this.screenshots
      .generate(html)
      .then((path) => {
        if (path) {
          return this.prisma.landingPage.update({
            where: { id: pageId },
            data: { screenshotPath: path },
          });
        }
      })
      .catch((err) =>
        this.logger.warn(
          `Не удалось обновить превью страницы ${pageId}: ${err}`,
        ),
      );
  }

  list(includeArchived = false) {
    return this.prisma.landingPage.findMany({
      where: includeArchived ? {} : { isArchived: false },
      orderBy: { updatedAt: 'desc' },
    });
  }

  async get(id: string) {
    const page = await this.prisma.landingPage.findUnique({ where: { id } });
    if (!page) throw new NotFoundException('Страница не найдена');
    return page;
  }

  async getBySlug(slug: string) {
    const page = await this.prisma.landingPage.findUnique({
      where: { slug },
      include: { domain: true },
    });
    if (!page || page.isArchived)
      throw new NotFoundException('Страница не найдена');
    return page;
  }

  async create(dto: CreatePageDto) {
    const existing = await this.prisma.landingPage.findUnique({
      where: { slug: dto.slug },
    });
    if (existing)
      throw new ConflictException('Страница с таким адресом уже существует');
    await this.assertDomainUsable(dto.domainId);
    const page = await this.prisma.landingPage.create({
      data: {
        name: dto.name,
        slug: dto.slug,
        htmlSource: dto.htmlSource,
        formEnabled: dto.formEnabled ?? false,
        capturesCredentials: dto.capturesCredentials ?? false,
        sourceUrl: dto.sourceUrl,
        domainId: dto.domainId,
      },
    });
    if (dto.cloneId)
      await this.screenshots.commitClonedAssets(dto.cloneId, page.id);
    this.regenerateScreenshot(page.id, page.htmlSource);
    return page;
  }

  // Граббер: только рендерит и готовит HTML для предпросмотра/редактирования,
  // НЕ создаёт LandingPage — администратор сохраняет явно через create() после
  // просмотра результата. rewriteFormsForCapture убирает оригинальный
  // action/method формы (чтобы сетевой сбой JS-перехвата не отправил данные
  // на реальный сайт) — сама логика трекинга добавляется позже, при раздаче
  // через /lp/{slug} (см. public-pages.controller.ts), не здесь.
  //
  // Ресурсы (CSS/JS/картинки/шрифты), перехваченные при рендере, сохраняются
  // ВО ВРЕМЕННУЮ папку под cloneId (см. screenshot.service.ts) — страница
  // остаётся самостоятельной копией, не зависящей от исходного сайта после
  // сохранения. cloneId возвращается клиенту и должен быть передан обратно
  // в CreatePageDto.cloneId при сохранении — иначе ассеты останутся orphan.
  async clonePreview(url: string) {
    const {
      html: rawHtml,
      cloneId,
      assetCount,
    } = await this.screenshots.clone(url);
    const htmlSource = rewriteFormsForCapture(rawHtml);
    return { htmlSource, sourceUrl: url, cloneId, assetCount };
  }

  async update(id: string, dto: UpdatePageDto) {
    await this.get(id);
    if (dto.domainId !== undefined) await this.assertDomainUsable(dto.domainId);
    const page = await this.prisma.landingPage.update({
      where: { id },
      data: {
        name: dto.name,
        htmlSource: dto.htmlSource,
        formEnabled: dto.formEnabled,
        capturesCredentials: dto.capturesCredentials,
        // null явно означает "отвязать домен, вернуться на PUBLIC_BASE_URL"
        ...(dto.domainId !== undefined ? { domainId: dto.domainId } : {}),
        isArchived: dto.isArchived,
      },
    });
    if (dto.htmlSource) this.regenerateScreenshot(page.id, page.htmlSource);
    return page;
  }

  async duplicate(id: string) {
    const existing = await this.get(id);
    let slug = `${existing.slug}-copy`;
    let n = 1;
    while (await this.prisma.landingPage.findUnique({ where: { slug } })) {
      n++;
      slug = `${existing.slug}-copy-${n}`;
    }
    const root = resolve(this.storageRoot());
    const screenshotsDir = join(root, 'landing-screenshots');
    let screenshotPath = existing.screenshotPath;
    let copiedScreenshot: string | null = null;
    if (existing.screenshotPath) {
      const source = resolve(root, existing.screenshotPath);
      if (source.startsWith(screenshotsDir + sep) && existsSync(source)) {
        const fileName = `${randomUUID()}${extname(source) || '.png'}`;
        const target = join(screenshotsDir, fileName);
        try {
          await mkdir(screenshotsDir, { recursive: true });
          await copyFile(source, target);
          screenshotPath = `landing-screenshots/${fileName}`;
          copiedScreenshot = target;
        } catch (err) {
          this.logger.warn(
            `Не удалось скопировать превью страницы ${existing.id}: ${err}`,
          );
        }
      }
    }
    let page;
    try {
      page = await this.prisma.landingPage.create({
        data: {
          name: `${existing.name} (копия)`.slice(0, 200),
          slug,
          htmlSource: existing.htmlSource,
          formEnabled: existing.formEnabled,
          capturesCredentials: existing.capturesCredentials,
          domainId: existing.domainId,
          sourceUrl: existing.sourceUrl,
          screenshotPath,
        },
      });
    } catch (err) {
      if (copiedScreenshot)
        await rm(copiedScreenshot, { force: true }).catch(() => undefined);
      throw err;
    }
    const sourceAssets = this.assetsDir(existing.id);
    if (existsSync(sourceAssets)) {
      try {
        await cp(sourceAssets, this.assetsDir(page.id), { recursive: true });
      } catch (err) {
        await rm(this.assetsDir(page.id), {
          recursive: true,
          force: true,
        }).catch(() => undefined);
        if (copiedScreenshot)
          await rm(copiedScreenshot, { force: true }).catch(() => undefined);
        await this.prisma.landingPage
          .delete({ where: { id: page.id } })
          .catch(() => undefined);
        throw new BadRequestException(
          `Не удалось скопировать ассеты страницы: ${(err as Error).message}`,
        );
      }
    }
    return page;
  }

  async archive(id: string) {
    await this.get(id);
    return this.prisma.landingPage.update({
      where: { id },
      data: { isArchived: true },
    });
  }

  async delete(id: string, actorId: string, ip?: string) {
    const page = await this.get(id);
    const campaigns = await this.prisma.campaign.count({
      where: { pageId: id },
    });
    if (campaigns > 0) {
      throw new ConflictException(
        `Страница используется в кампаниях (${campaigns}) — удалить нельзя, можно отправить в архив`,
      );
    }
    const root = resolve(this.storageRoot());
    const screenshotsDir = join(root, 'landing-screenshots');
    const screenshotFile = page.screenshotPath
      ? resolve(root, page.screenshotPath)
      : null;
    let deleteScreenshot = false;
    if (screenshotFile?.startsWith(screenshotsDir + sep)) {
      const others = await this.prisma.landingPage.count({
        where: { screenshotPath: page.screenshotPath, id: { not: id } },
      });
      deleteScreenshot = others === 0;
    }
    await this.prisma.landingPage.delete({ where: { id } });
    await this.screenshots
      .deleteAssets(id)
      .catch((err) =>
        this.logger.warn(`Не удалось удалить ассеты ${id}: ${err}`),
      );
    if (deleteScreenshot && screenshotFile) {
      await rm(screenshotFile, { force: true }).catch(() => undefined);
    }
    await this.auth.audit(
      actorId,
      'page.deleted',
      'LandingPage',
      id,
      { slug: page.slug, name: page.name },
      ip,
    );
    return { ok: true };
  }
}
