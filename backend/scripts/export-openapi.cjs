/**
 * Экспорт OpenAPI-спецификации в docs/openapi.json без запуска сервера.
 * Требует собранный dist и доступный DATABASE_URL (подключение Prisma при старте).
 * Запуск: npm run openapi
 */
process.env.QUEUE_DISABLED = 'true';
process.env.SCHEDULER_DISABLED = 'true';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'silent';
// Генерация схемы не должна требовать реальных секретов/БД-данных: модули
// читают эти env при инициализации (CryptoService/TrackingSigner/JWT).
// CI задаёт только DATABASE_URL, поэтому подставляем безопасные заглушки.
process.env.APP_MASTER_KEY =
  process.env.APP_MASTER_KEY || 'openapi-export-placeholder-master-key-0001';
process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'openapi-export-placeholder-jwt-secret-0000001';
process.env.TRACKING_SECRET =
  process.env.TRACKING_SECRET || 'openapi-export-placeholder-tracking-000001';
process.env.PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || 'http://localhost';

const { writeFileSync, mkdirSync } = require('fs');
const { join } = require('path');
const { NestFactory } = require('@nestjs/core');
const { DocumentBuilder, SwaggerModule } = require('@nestjs/swagger');
const { AppModule } = require('../dist/app.module.js');

async function main() {
  const app = await NestFactory.create(AppModule, { logger: false });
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
  const config = new DocumentBuilder()
    .setTitle('HowMuchIsTheFish API')
    .setDescription('REST API платформы учебных фишинговых кампаний')
    .setVersion(require('../package.json').version)
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, config);
  const outDir = join(__dirname, '..', '..', 'docs');
  mkdirSync(outDir, { recursive: true });
  const outFile = join(outDir, 'openapi.json');
  writeFileSync(outFile, `${JSON.stringify(document, null, 2)}\n`);
  await app.close();
  console.log(`OpenAPI сохранён: ${outFile} (${Object.keys(document.paths).length} путей)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
