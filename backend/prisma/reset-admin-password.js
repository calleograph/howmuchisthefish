/**
 * Сброс пароля существующего пользователя (аварийный доступ через CLI).
 * Запуск:
 *   docker compose exec -e RESET_EMAIL=admin@example.local \
 *     -e RESET_PASSWORD='НовыйПароль123!' backend npm run reset-admin-password
 *
 * Пароль не принимается аргументом командной строки (виден в ps/history) —
 * только через переменную окружения или stdin (RESET_PASSWORD_STDIN=1).
 * Все сессии пользователя отзываются.
 */
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcrypt');

const prisma = new PrismaClient();

async function readPasswordFromStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8').trim();
}

async function main() {
  const email = (process.env.RESET_EMAIL || '').trim().toLowerCase();
  let password = process.env.RESET_PASSWORD;
  if (!password && process.env.RESET_PASSWORD_STDIN === '1') {
    password = await readPasswordFromStdin();
  }
  if (!email || !password) {
    console.error('Укажите RESET_EMAIL и RESET_PASSWORD (или RESET_PASSWORD_STDIN=1 и пароль в stdin).');
    process.exit(1);
  }
  if (password.length < 10 || new Set(password).size < 4) {
    console.error('Пароль должен быть не короче 10 символов и не слишком простым.');
    process.exit(1);
  }
  const existing = await prisma.user.findUnique({ where: { email } });
  if (!existing) {
    console.error(`Пользователь ${email} не найден.`);
    process.exit(1);
  }
  await prisma.$transaction([
    prisma.user.update({
      where: { email },
      data: { passwordHash: await bcrypt.hash(password, 12), mfaEnabled: false, mfaSecret: null },
    }),
    prisma.session.updateMany({
      where: { userId: existing.id, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: 'cli_reset' },
    }),
  ]);
  console.log(`Пароль пользователя ${email} сброшен, активные сессии отозваны, TOTP отключён.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
