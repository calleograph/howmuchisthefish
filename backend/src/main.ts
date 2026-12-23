import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { validationExceptionFactory } from './common/validation-message';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });
  // Graceful shutdown по SIGTERM/SIGINT (V12-10): Nest вызывает onModuleDestroy
  // (pg-boss stop({graceful:true}), остановка планировщика) до выхода процесса.
  app.enableShutdownHooks();
  app.useLogger(app.get(Logger));
  // За reverse-proxy (Caddy/nginx) доверяем первому хопу для req.ip.
  // Число доверенных прокси настраивается TRUST_PROXY (по умолчанию 1;
  // false/0 — не доверять X-Forwarded-For; true — доверять всем хопам).
  const trustProxyRaw = (process.env.TRUST_PROXY ?? '1').trim();
  const trustProxy =
    trustProxyRaw === 'false' || trustProxyRaw === '0'
      ? false
      : trustProxyRaw === 'true'
        ? true
        : Number.isFinite(Number(trustProxyRaw)) && Number(trustProxyRaw) > 0
          ? Number(trustProxyRaw)
          : 1;
  app.set('trust proxy', trustProxy);

  app.use(
    helmet({
      // CSP для SPA задаётся на уровне reverse-proxy/страницы; helmet не должен
      // ломать Swagger UI и встраиваемые sandbox-страницы.
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
    }),
  );
  app.useBodyParser('json', { limit: '10mb' });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: validationExceptionFactory,
    }),
  );

  // Публичный трекинг (/t/*) вызывается со страниц /lp/* в opaque origin (CSP
  // sandbox) и с кастомных доменов — поэтому только для /t/* разрешён CORS `*`
  // (токены подписанные, cookies не используются). Остальной API — same-origin
  // либо явный список CORS_ALLOWED_ORIGINS (ADR-0002/0004).
  const express = app.getHttpAdapter().getInstance();
  express.use('/t', (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  const allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (allowedOrigins.length > 0) {
    app.enableCors({ origin: allowedOrigins, credentials: true });
  }

  // /internal/tls-ask — для Caddy on-demand TLS (вне /api); /t, /lp, /q — публичные страницы.
  app.setGlobalPrefix('api', {
    exclude: [
      'health',
      'metrics',
      'lp/*path',
      't/*path',
      'q/*path',
      'warning/*path',
      'internal/*path',
    ],
  });

  // Единый источник версии — backend/package.json (как в export-openapi.cjs);
  // APP_VERSION остаётся явным override для сборок/стендов.
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- package.json не импортируется без resolveJsonModule
  const { version: packageVersion } = require('../package.json');

  const config = new DocumentBuilder()
    .setTitle('HowMuchIsTheFish API')
    .setDescription('REST API платформы учебных фишинговых кампаний')
    .setVersion(process.env.APP_VERSION ?? packageVersion)
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document);

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
}
bootstrap();
