# ADR-0002: Аутентификация, сессии, TOTP, OIDC, сброс пароля

Статус: принято (19.12.2026).

## Контекст
В v0.4 был только `POST /auth/login` с JWT на 24 ч без отзыва, без refresh, без TOTP/SSO/сброса пароля, JWT хранился в `localStorage`. StopPhish имел сильную модель refresh-сессий (ротация, reuse-detection, отзыв при смене пароля/роли), но слабые места: JWT в localStorage, `passwordReset` возвращал пароль в ответе, TOTP не был обязателен (`[10 S-14, S-15]`, `[11 G-02, G-03]`).

## Решение
- **Access-JWT 15 минут** (HS256, payload `sub`, `sid`, `role`, `mfaPending`) передаётся в `Authorization: Bearer`, хранится SPA **только в памяти**.
- **Refresh-токен**: случайные 48 байт, в БД только SHA-256 хэш (`Session.refreshTokenHash`, `previousTokenHash`, `version`, `rotatedAt`, `expiresAt`), cookie `hmf_refresh` с `HttpOnly`, `SameSite=Lax`, `Secure` (production), `Path=/api/auth`. Ротация при каждом refresh; предъявление `previousTokenHash` → отзыв сессии (`reuse_detected`). TTL 7 дней (env `REFRESH_TTL_DAYS`).
- `JwtStrategy` проверяет активную сессию и перечитывает пользователя из БД (роль, `isActive`) — изменения действуют немедленно.
- **TOTP**: RFC 6238 (SHA-1, 30 с, 6 цифр, окно ±1), реализация без внешней зависимости, секрет шифруется `APP_MASTER_KEY`; `otpauth://` + QR через `qrcode`. Вход с включённым TOTP требует поле `totp`. Для роли ADMIN при `REQUIRE_MFA_FOR_ADMINS=true` (по умолчанию в production) вход без настроенного TOTP выдаёт ограниченный токен (`mfaPending`), разрешающий только `/auth/me`, `/auth/totp/*`, `/auth/logout`.
- **OIDC**: `openid-client` v6, Authorization Code + PKCE, `state` в подписанной HttpOnly cookie, callback обменивает код, ищет пользователя по email, при отсутствии создаёт с ролью `OIDC_DEFAULT_ROLE` (по умолчанию `VIEWER`), выдаёт обычную сессию и редиректит на `/`. SAML отложен (ADR/`deviations.md` D-03).
- **Сброс пароля**: `PasswordResetToken` (SHA-256, TTL 1 ч, одноразовый). Админ создаёт ссылку `POST /users/:id/reset-password` и передаёт её сотруднику; самостоятельный запрос `POST /auth/forgot-password` отправляет ссылку через SMTP по умолчанию (ответ всегда 202, без раскрытия существования email). Пароль задаётся пользователем на `POST /auth/reset-password`.
- **Смена пароля** `POST /auth/change-password` требует текущий пароль, отзывает остальные сессии.
- Пароль ≥10 символов; bcrypt cost 12; единое сообщение об ошибке входа.

## Последствия
- Требуется `JWT_SECRET` (≥32 байт) и HTTPS в production (cookie `Secure`).
- In-memory login-throttle (5 попыток/5 мин на email + IP) не переживает рестарт; для одной организации приемлемо.
- Refresh-запросы должны идти same-origin (фронтенд проксирует `/api`), иначе нужен CORS с credentials и список origins.
