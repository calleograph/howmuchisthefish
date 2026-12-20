# ADR-0009: SAML 2.0 не входит в v1.0 (OIDC — основной корпоративный SSO)

Статус: принято (19.12.2026); подтверждено в v1.2 (20.12.2026, Q2 — SAML остаётся drop, D-03).

## Контекст
Задание требует «SAML/OIDC (хотя бы один провайдер)». В v1.0 реализован и проверен на живом IdP (Dex, `docs/FINALIZATION_LOG.md`) OIDC Authorization Code + PKCE. Вопрос Q-02 из `open-questions.md` спрашивал, нужен ли SAML для IdP без OIDC.

## Решение
1. В v1.0 корпоративный SSO — **OIDC** (плюс локальный вход с паролем и обязательный TOTP для `ADMIN` через `REQUIRE_MFA_FOR_ADMINS`).
2. SAML 2.0 SP не реализуется в v1.0. Причины:
   - OIDC поддерживают Keycloak, Entra ID, Google Workspace, Okta, ADFS 2016+ (через OIDC-эндпоинты) — практическое покрытие корпоративных IdP;
   - SAML требует XML-подписи/валидации assertion, metadata, clock skew, привязки AuthnContext — отдельная поверхность атаки и сопровождение без подтверждённой потребности;
   - живая проверка SAML потребовала бы второго IdP-контура (Keycloak) и не входила в обязательный минимум.
3. Если у владельца есть IdP только с SAML (без OIDC): реализация SAML 2.0 SP добавляется отдельным этапом (оценка 2–3 недели: `@node-saml/node-saml`, SP metadata, привязка к существующему `AuthService.issueSession`, TOTP-challenge, тесты с Keycloak/SimpleSAMLphp). Это не блокирует пилот с OIDC/локальным входом.

## Последствия
- Q-02 закрыт как «не требуется для v1.0; OIDC достаточно; SAML — по явному требованию».
- Документация (`INSTALL.md`, `SECURITY.md`) описывает только OIDC и локальный вход.
