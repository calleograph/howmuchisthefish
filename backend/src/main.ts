import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });
  app.useLogger(app.get(Logger));
  // За reverse-proxy (Caddy/nginx) доверяем первому хопу для req.ip.
  app.set('trust proxy', 1);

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
      'internal/*path',
    ],
  });

  const config = new DocumentBuilder()
    .setTitle('HowMuchIsTheFish API')
    .setDescription('REST API платформы учебных фишинговых кампаний')
    .setVersion(process.env.APP_VERSION ?? '1.0.0')
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document);

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
}
bootstrap();
