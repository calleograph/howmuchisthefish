import {
  BadRequestException,
  Body,
  Controller,
  NotFoundException,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import { readFile } from 'fs/promises';
import { join } from 'path';
import type { Request } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import type { Principal } from '../auth/permissions';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import { TrackingSignerService } from '../auth/tracking-signer.service';
import { SmtpConfigService } from '../smtp/smtp-config.service';
import { TemplatesService } from '../templates/templates.service';
import { MjmlRenderService } from '../templates/mjml-render.service';
import { TestSendDto } from '../campaigns/dto/campaign.dto';

@ApiTags('campaigns')
@ApiBearerAuth()
@Permissions('campaigns:manage')
@Controller('campaigns/test')
export class TestSendController {
  constructor(
    private readonly smtp: SmtpConfigService,
    private readonly templates: TemplatesService,
    private readonly mjml: MjmlRenderService,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly auth: AuthService,
    private readonly signer: TrackingSignerService,
  ) {}

  /**
   * Проверочная отправка письма (V12-03): из карточки кампании передаётся
   * campaignId — подставляются её шаблон, вложения, цель и подписанные ссылки;
   * из мастера можно передать templateId+smtpConfigId (примерные данные).
   */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('send')
  async send(
    @Body() dto: TestSendDto,
    @Req() req: Request & { user: Principal },
  ) {
    let campaign: any = null;
    if (dto.campaignId) {
      campaign = await this.prisma.campaign.findFirst({
        where: { id: dto.campaignId, deletedAt: null },
        include: {
          template: { include: { attachments: true } },
          page: { include: { domain: true } },
          smtpConfig: true,
          targets: {
            take: 1,
            orderBy: { createdAt: 'asc' },
            include: { employee: true },
          },
        },
      });
      if (!campaign) throw new NotFoundException('Кампания не найдена');
    } else if (!dto.templateId || !dto.smtpConfigId) {
      throw new BadRequestException(
        'Укажите campaignId или templateId и smtpConfigId',
      );
    }

    const templateId = campaign?.templateId ?? dto.templateId!;
    const smtpConfigId = campaign?.smtpConfigId ?? dto.smtpConfigId!;
    const template =
      campaign?.template ?? (await this.templates.get(templateId));
    const smtpConfig = await this.smtp.get(smtpConfigId);

    const publicBaseUrl = (
      this.config.get<string>('PUBLIC_BASE_URL', '') ?? ''
    ).replace(/\/$/, '');
    const firstTarget = campaign?.targets?.[0];
    const emp = firstTarget?.employee;
    const customFields =
      emp && emp.customFields && typeof emp.customFields === 'object'
        ? Object.fromEntries(
            Object.entries(emp.customFields as Record<string, unknown>).map(
              ([k, v]) => [k, String(v ?? '')],
            ),
          )
        : {};
    const data: Record<string, string> = {
      ...customFields,
      firstName: emp?.firstName || 'Тест',
      lastName: emp?.lastName || 'Получатель',
      department: emp?.department || '',
      position: emp?.position || '',
      email: dto.toAddress,
    };

    let landingUrl = `${publicBaseUrl}/lp/test`;
    // Ссылка на жалобу в тестовом письме без трекинг-токена: клик не должен
    // записывать событие реальному сотруднику.
    const reportUrl = `${publicBaseUrl}/t/report`;
    if (campaign?.page) {
      // Отдельный тестовый подписанный токен (test:<campaignId>:<pageId>):
      // открывает страницу только на просмотр, без записи событий на реальную
      // цель кампании и без nonce/скрипта трекинга (ADR-0023).
      const testToken = this.signer.signToken(
        `test:${campaign.id}:${campaign.pageId}`,
      );
      const landingBase = campaign.page.domain
        ? `https://${campaign.page.domain.hostname}`
        : publicBaseUrl;
      landingUrl = `${landingBase}/lp/${campaign.page.slug}?token=${encodeURIComponent(testToken)}`;
    } else if (dto.pageId) {
      // Из мастера кампании: страница ещё не привязана к кампании, поэтому
      // preview-токен test:preview:<pageId> открывает её только на просмотр.
      const page = await this.prisma.landingPage.findUnique({
        where: { id: dto.pageId },
        include: { domain: true },
      });
      if (!page || page.isArchived) {
        throw new NotFoundException('Страница не найдена');
      }
      const testToken = this.signer.signToken(`test:preview:${page.id}`);
      const landingBase = page.domain
        ? `https://${page.domain.hostname}`
        : publicBaseUrl;
      landingUrl = `${landingBase}/lp/${page.slug}?token=${encodeURIComponent(testToken)}`;
    }

    const { html } = await this.mjml.renderWithData(template.mjmlSource, data);
    const subject = `[ТЕСТ] ${this.mjml.renderPlain(template.subject, data)}`
      .replace(/[\r\n]+/g, ' ')
      .slice(0, 300);
    const htmlWithLinks = html
      .replace(/\{\{landingPageUrl\}\}/g, landingUrl)
      .replace(/\{\{reportPhishingUrl\}\}/g, reportUrl);

    const storageRoot = this.config.get<string>(
      'STORAGE_ROOT',
      '/data/storage',
    );
    const attachments = [];
    for (const att of (template.attachments ?? []) as Array<any>) {
      try {
        const content = await readFile(join(storageRoot, att.storagePath));
        attachments.push({
          filename: this.mjml.renderPlain(att.name, data),
          content,
          contentType: att.mime,
        });
      } catch {
        // отсутствующий файл вложения не должен блокировать тестовую отправку
      }
    }

    const transport = await this.smtp.getTransportForCampaign(smtpConfigId);
    await transport.sendMail({
      from: smtpConfig.fromAddress,
      to: dto.toAddress,
      subject,
      html: htmlWithLinks,
      ...(attachments.length > 0 ? { attachments } : {}),
    });

    await this.auth.audit(
      req.user.id,
      'campaign.test_mail_sent',
      'Campaign',
      dto.campaignId ?? null,
      {
        campaignId: dto.campaignId ?? null,
        templateId,
        toAddress: dto.toAddress,
        attachments: attachments.length,
        ...(campaign?.pageId || dto.pageId
          ? { pageId: campaign?.pageId ?? dto.pageId }
          : {}),
      },
      req.ip,
    );
    return {
      ok: true,
      attachments: attachments.length,
      links: { landingPageUrl: landingUrl, reportPhishingUrl: reportUrl },
    };
  }
}
