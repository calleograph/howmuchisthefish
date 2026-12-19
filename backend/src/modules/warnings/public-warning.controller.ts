import { Controller, Get, Header, Param, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { Public } from '../auth/public.decorator';
import { TrackingSignerService } from '../auth/tracking-signer.service';
import { EventsService } from '../events/events.service';
import { SettingsService } from '../integrations/settings.service';
import { DEFAULT_WARNING_TEMPLATE } from './warning-default';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function warningLayout(opts: {
  title: string;
  body: string;
  primaryColor: string;
  brandTitle: string;
}): string {
  const color = /^#[0-9a-fA-F]{6}$/.test(opts.primaryColor)
    ? opts.primaryColor
    : '#2563eb';
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(opts.title)}</title>
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:#f3f4f6;font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#111827;display:flex;align-items:center;justify-content:center;padding:24px}
.card{width:100%;max-width:680px;background:#fff;border-radius:18px;box-shadow:0 16px 48px rgba(17,24,39,.10);overflow:hidden}
.top{background:#fff7ed;border-bottom:1px solid #fed7aa;padding:22px 32px;display:flex;align-items:center;gap:14px}
.icon{width:44px;height:44px;border-radius:12px;background:#ffedd5;color:#c2410c;display:flex;align-items:center;justify-content:center;flex:none;font-size:24px}
.eyebrow{font-size:13px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:#9a3412}
.brand{font-size:13px;color:#78716c;margin-top:2px}
.content{padding:28px 32px 32px}
h1{font-size:28px;line-height:1.2;margin:0 0 16px;letter-spacing:-.01em}
p,li{font-size:16px;line-height:1.6;margin:0 0 12px}
ul{margin:8px 0 16px;padding-left:22px}
li{margin-bottom:6px}
strong{font-weight:650}
.cta{display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:12px 22px;border-radius:10px;background:${color};color:#fff;font-weight:600;text-decoration:none;margin-top:6px}
.cta:hover{opacity:.9}
.note{margin-top:24px;padding-top:16px;border-top:1px solid #e5e7eb;color:#6b7280;font-size:13px}
@media(max-width:560px){body{padding:12px}.top{padding:18px 20px}.content{padding:22px 20px 26px}h1{font-size:23px}}
</style></head><body><main class="card">
<div class="top"><div class="icon" aria-hidden="true">⚠</div><div><div class="eyebrow">Учебная проверка бдительности</div><div class="brand">${escapeHtml(opts.brandTitle)}</div></div></div>
<div class="content"><h1>${escapeHtml(opts.title)}</h1>${opts.body}<p class="note">Если у вас есть вопросы — обратитесь в службу информационной безопасности.</p></div>
</main></body></html>`;
}

@ApiTags('warning')
@Public()
@Controller('warning')
export class PublicWarningController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly signer: TrackingSignerService,
    private readonly events: EventsService,
    private readonly settings: SettingsService,
  ) {}

  @Get(':token')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Referrer-Policy', 'no-referrer')
  @Header(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'",
  )
  async serve(
    @Param('token') token: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    res.set('Content-Type', 'text/html; charset=utf-8');
    const branding = await this.settings.getBranding();
    const rawToken = this.signer.verifySignedToken(token);
    if (!rawToken) {
      res.status(404).send(
        warningLayout({
          title: 'Страница не найдена',
          body: '<p>Ссылка недействительна или устарела.</p>',
          primaryColor: branding.primaryColor,
          brandTitle: branding.title,
        }),
      );
      return;
    }
    const target = await this.prisma.campaignTarget.findUnique({
      where: { trackingToken: rawToken },
      include: {
        employee: true,
        campaign: { include: { warningTemplate: true } },
      },
    });
    if (!target || !target.employee) {
      res.status(404).send(
        warningLayout({
          title: 'Страница не найдена',
          body: '<p>Участник кампании не найден.</p>',
          primaryColor: branding.primaryColor,
          brandTitle: branding.title,
        }),
      );
      return;
    }

    const [defaultTemplate, training] = await Promise.all([
      this.prisma.warningTemplate.findFirst({
        where: { isDefault: true, isArchived: false },
        orderBy: { updatedAt: 'desc' },
      }),
      this.settings.getTraining(),
    ]);
    const campaignTemplate = target.campaign.warningTemplate;
    const template =
      campaignTemplate && !campaignTemplate.isArchived
        ? campaignTemplate
        : (defaultTemplate ?? DEFAULT_WARNING_TEMPLATE);
    const courseUrl =
      safeHttpUrl(target.campaign.trainingCourseUrl) ??
      safeHttpUrl(training.courseUrl);
    const courseButton = courseUrl
      ? `<a class="cta" href="${escapeHtml(courseUrl)}" target="_blank" rel="noopener noreferrer">Пройти курс обучения</a>`
      : '';
    const employeeName =
      `${target.employee.firstName} ${target.employee.lastName}`.trim();
    let body = template.bodyHtml
      .replace(/\{\{employeeName\}\}/g, escapeHtml(employeeName))
      .replace(/\{\{campaignName\}\}/g, escapeHtml(target.campaign.name))
      .replace(/\{\{courseUrl\}\}/g, courseUrl ? escapeHtml(courseUrl) : '')
      .replace(
        /\{\{trainingCourseUrl\}\}/g,
        courseUrl ? escapeHtml(courseUrl) : '',
      )
      .replace(/\{\{courseButton\}\}/g, courseButton);
    if (
      courseUrl &&
      !template.bodyHtml.includes('{{courseButton}}') &&
      !body.includes('class="cta"')
    ) {
      body += `<p>${courseButton}</p>`;
    }

    await this.events
      .record({
        signedToken: token,
        type: 'warning_viewed',
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip,
      })
      .catch(() => undefined);

    res.send(
      warningLayout({
        title: template.title,
        body,
        primaryColor: branding.primaryColor,
        brandTitle: branding.title,
      }),
    );
  }
}
