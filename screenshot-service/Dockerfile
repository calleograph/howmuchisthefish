# Опциональный сервис превью-скриншотов — отдельный образ на базе
# официального Playwright-образа (уже содержит Chromium + системные
# зависимости), НЕ часть основного backend-образа. См. compose.yml
# профиль "screenshots".
FROM mcr.microsoft.com/playwright:v1.49.1-jammy

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY auth.js url-policy.js safe-proxy.js server.js ./

# Sandbox Chromium включён по умолчанию; --no-sandbox — только явный opt-in
# CHROMIUM_NO_SANDBOX=true для сред, где sandbox недоступен (ADR-0018).
ENV CHROMIUM_NO_SANDBOX=false

RUN addgroup --system app && adduser --system --ingroup app app
USER app

EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
