import {
  Controller,
  Get,
  Header,
  Param,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from '../auth/public.decorator';
import { TrackingSignerService } from '../auth/tracking-signer.service';
import { PrismaService } from '../../prisma/prisma.service';
import { EventsService } from '../events/events.service';
import { builtinCourse } from './training-templates';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function layout(title: string, body: string): string {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body{margin:0;background:#f3f4f6;font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#111827}
.card{max-width:720px;margin:48px auto;background:#fff;border-radius:16px;box-shadow:0 10px 30px rgba(17,24,39,.08);padding:36px 40px}
.badge{display:inline-block;background:#fef3c7;color:#92400e;border-radius:999px;padding:4px 12px;font-size:13px;font-weight:600;margin-bottom:16px}
h1{font-size:26px;line-height:1.25;margin:0 0 20px}
p,li{font-size:16px;line-height:1.6}
code{background:#f3f4f6;border-radius:4px;padding:1px 5px;font-size:14px}
.note{margin-top:28px;padding-top:16px;border-top:1px solid #e5e7eb;color:#6b7280;font-size:14px}
</style></head><body><div class="card"><div class="badge">Учебная страница — разбор инцидента</div>${body}</div></body></html>`;
}

@ApiTags('training')
@Public()
@Controller('q')
export class PublicTrainingController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly signer: TrackingSignerService,
    private readonly events: EventsService,
  ) {}

  @Get(':token')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Referrer-Policy', 'no-referrer')
  @Header(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
  )
  async serve(
    @Param('token') token: string,
    @Query('course') courseId: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    res.set('Content-Type', 'text/html; charset=utf-8');
    const rawToken = this.signer.verifySignedToken(token);
    if (!rawToken) {
      res
        .status(404)
        .send(
          layout(
            'Страница не найдена',
            '<h1>Страница не найдена</h1><p>Ссылка недействительна.</p>',
          ),
        );
      return;
    }
    const target = await this.prisma.campaignTarget.findUnique({
      where: { trackingToken: rawToken },
      include: {
        employee: true,
        campaign: { include: { trainingCourse: true } },
      },
    });
    if (!target || !target.employee) {
      res
        .status(404)
        .send(layout('Страница не найдена', '<h1>Страница не найдена</h1>'));
      return;
    }

    let course = courseId
      ? await this.prisma.trainingCourse
          .findUnique({ where: { id: courseId } })
          .catch(() => null)
      : null;
    if (!course) course = target.campaign.trainingCourse;
    if (!course) {
      course = await this.prisma.trainingCourse.findFirst({
        where: { type: 'LINK' },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
      });
    }

    await this.events
      .record({
        signedToken: token,
        type: 'course_viewed',
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip,
      })
      .catch(() => undefined);

    const builtin = builtinCourse(course?.type ?? 'LINK');
    const title = course?.title ?? builtin.title;
    const bodyHtml = course?.bodyHtml ?? builtin.bodyHtml;
    const hello = target.employee.firstName
      ? `<p>Здравствуйте, ${escapeHtml(target.employee.firstName)}!</p>`
      : '';
    const body = `${hello}<h1>${escapeHtml(title)}</h1>${bodyHtml}<p class="note">Если у вас есть вопросы — обратитесь в службу информационной безопасности.</p>`;
    res.send(layout(title, body));
  }
}
