/**
 * Экспорт OpenAPI-спецификации в docs/openapi.json без запуска сервера.
 * Требует собранный dist и доступный DATABASE_URL (подключение Prisma при старте).
 * Запуск: npm run openapi
 */
process.env.QUEUE_DISABLED = 'true';
process.env.SCHEDULER_DISABLED = 'true';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'silent';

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
