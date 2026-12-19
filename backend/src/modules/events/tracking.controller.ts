import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from '../auth/public.decorator';
import { TrackingSignerService } from '../auth/tracking-signer.service';
import { EventsService } from './events.service';
import { CredentialSubmitDto, TrackEventDto } from './dto/track-event.dto';

/**
 * Публичные (без JWT) роуты, встроенные в письма/учебные страницы. Префикс /t
 * отдельный от /api. Все токены — только подписанные (t1.<raw>.<sig>).
 */
@ApiTags('tracking')
@Public()
@Controller('t')
export class TrackingController {
  constructor(
    private readonly events: EventsService,
    private readonly signer: TrackingSignerService,
  ) {}

  // Трекинг-пиксель открытия письма: <img src=".../t/pixel.gif?token=t1...">
  @Get('pixel.gif')
  @Header('Cache-Control', 'no-store')
  async pixel(
    @Query('token') token: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (token) {
      await this.events
        .record({
          signedToken: token,
          type: 'email_opened',
          userAgent: req.headers['user-agent'],
          ipAddress: req.ip,
        })
        .catch(() => undefined);
    }
    res.set('Content-Type', 'image/gif');
    res.send(await this.events.getTrackingPixel());
  }

  // Вызывается скриптом страницы: link_clicked при загрузке, form_submitted при отправке.
  @Post('event')
  @Header('Cache-Control', 'no-store')
  async event(@Body() dto: TrackEventDto, @Req() req: Request) {
    const result = await this.events.record({
      signedToken: dto.token,
      type: dto.type,
      nonce: dto.nonce,
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
    return result;
  }

  // Только для страниц с capturesCredentials=true (buildCapturingFormScript).
  @Post('credential')
  @Header('Cache-Control', 'no-store')
  async credential(@Body() dto: CredentialSubmitDto, @Req() req: Request) {
    return this.events.recordCredentials({
      signedToken: dto.token,
      nonce: dto.nonce,
      fields: dto.fields,
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
  }

  // Ссылка "Сообщить о фишинге" — GET, работает из любого почтового клиента.
  @Get('report')
  @Header('Cache-Control', 'no-store')
  async report(
    @Query('token') token: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (token) {
      await this.events
        .record({
          signedToken: token,
          type: 'reported_phishing',
          userAgent: req.headers['user-agent'],
          ipAddress: req.ip,
        })
        .catch(() => undefined);
    }
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.send(
      '<!doctype html><html lang="ru"><meta charset="utf-8">' +
        '<body style="font-family:sans-serif;max-width:480px;margin:10vh auto;text-align:center">' +
        '<p>Спасибо! Ваше сообщение принято.</p></body></html>',
    );
  }

  // Подписанный редирект: подпись проверяется ДО записи события (ADR-0004).
  @Get('redirect')
  @Header('Cache-Control', 'no-store')
  async redirect(
    @Query('token') token: string | undefined,
    @Query('to') to: string | undefined,
    @Query('sig') sig: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const rawToken = this.signer.verifySignedToken(token);
    let targetUrl: URL | undefined;
    try {
      targetUrl = to ? new URL(to) : undefined;
    } catch {
      targetUrl = undefined;
    }
    if (
      !rawToken ||
      !token ||
      !to ||
      !targetUrl ||
      (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') ||
      !this.signer.verifyRedirect(rawToken, to, sig)
    ) {
      throw new BadRequestException('Недействительная ссылка перенаправления');
    }
    await this.events
      .record({
        signedToken: token,
        type: 'link_clicked',
        skipNonceCheck: true,
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip,
      })
      .catch(() => undefined);
    res.redirect(302, targetUrl.toString());
  }
}
