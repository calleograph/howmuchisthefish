/**
 * Опциональный сервис превью-скриншотов учебных страниц. Отдельный образ с
 * Chromium (300+МБ) — сознательно НЕ часть основного backend-образа, чтобы
 * не раздувать установку для всех пользователей, которым скриншоты не
 * нужны. Backend обращается сюда по HTTP (SCREENSHOT_SERVICE_URL); если
 * сервис недоступен/не запущен — просто нет превью, не ошибка установки.
 *
 * Простой HTTP-сервер без фреймворка — единственная зависимость это сам
 * Playwright, который и так тяжёлый; добавлять Express ради одного роута
 * не нужно.
 */
const http = require("http");
const { chromium } = require("playwright-core");
const { assertPublicHttpUrl } = require("./url-policy");
const { createSafeProxyServer } = require("./safe-proxy");
const { isAuthorizedToken } = require("./auth");

const PORT = process.env.PORT || 4000;
const INTERNAL_TOKEN = process.env.INTERNAL_TOKEN || "";
const CHROMIUM_NO_SANDBOX = process.env.CHROMIUM_NO_SANDBOX === "true";
if (!INTERNAL_TOKEN) {
  console.error(
    "INTERNAL_TOKEN не задан — screenshot-service отказывается запускаться (fail-closed, ADR-0018).",
  );
  process.exit(1);
}

const MAX_JSON_BODY_BYTES = 1024 * 1024; // 1 МБ
const MAX_HTML_BYTES = 5 * 1024 * 1024; // 5 МБ
const MAX_ASSET_BYTES = 5 * 1024 * 1024; // 5 МБ
const MAX_TOTAL_ASSET_BYTES = 25 * 1024 * 1024; // 25 МБ
const MAX_ASSETS = 150;
const OPERATION_TIMEOUT_MS = 20_000; // клонирование/скриншот целиком
const REQUEST_TIMEOUT_MS = 10_000; // отдельный сетевой запрос/проверка
const MAX_CONCURRENT_TASKS = 2;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Локальный прокси с пиннингом IP: Chromium не резолвит DNS сам — все
// соединения идут через resolveAndValidateHost (защита от DNS rebinding).
let proxyPortPromise = null;
function startSafeProxy() {
  if (!proxyPortPromise) {
    const proxy = createSafeProxyServer();
    proxyPortPromise = new Promise((resolve, reject) => {
      proxy.once("error", reject);
      proxy.listen(0, "127.0.0.1", () => resolve(proxy.address().port));
    });
  }
  return proxyPortPromise;
}

let browserPromise = null;
function getBrowser() {
  if (!browserPromise) {
    browserPromise = (async () => {
      const proxyPort = await startSafeProxy();
      const args = CHROMIUM_NO_SANDBOX ? ["--no-sandbox"] : [];
      return chromium.launch({
        args,
        proxy: {
          server: `http://127.0.0.1:${proxyPort}`,
          bypass: "<-loopback>",
        },
      });
    })().catch((err) => {
      browserPromise = null;
      throw err;
    });
  }
  return browserPromise;
}

function isAuthorized(req) {
  return isAuthorizedToken(req.headers["x-internal-token"], INTERNAL_TOKEN);
}

// Семафор: не больше MAX_CONCURRENT_TASKS тяжёлых задач Chromium одновременно.
let activeTasks = 0;
const taskQueue = [];
function acquireTaskSlot() {
  return new Promise((resolve) => {
    const grant = () => {
      let released = false;
      resolve(() => {
        if (released) return;
        released = true;
        const next = taskQueue.shift();
        if (next) next();
        else activeTasks--;
      });
    };
    if (activeTasks < MAX_CONCURRENT_TASKS) {
      activeTasks++;
      grant();
    } else {
      taskQueue.push(grant);
    }
  });
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new HttpError(504, message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function sendJson(res, status, payload) {
  if (res.headersSent) return;
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const fail = (err) => {
      if (done) return;
      done = true;
      reject(err);
    };
    req.on("data", (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > MAX_JSON_BODY_BYTES) {
        fail(new HttpError(413, "Слишком большое тело запроса (лимит 1 МБ)"));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (done) return;
      done = true;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new HttpError(400, "Некорректный JSON"));
      }
    });
    req.on("error", (err) => fail(err));
    req.on("aborted", () => fail(new HttpError(400, "Запрос прерван")));
  });
}

// Общий размер скачиваемых ресурсов на одно клонирование — защита от
// случайного/злонамеренного клонирования гигантского сайта, кладущего диск.
const CLONEABLE_RESOURCE_TYPES = new Set([
  "stylesheet",
  "image",
  "font",
  "script",
]);

// Второй уровень защиты (defense in depth) поверх safe-proxy: каждый URL
// запроса страницы проверяется заново без кэша DNS (ADR-0011).
async function installNetworkGuard(page, state) {
  await page.route("**/*", async (route) => {
    try {
      const requestUrl = route.request().url();
      if (state.error) {
        await route.abort("blockedbyclient").catch(() => {});
        return;
      }
      let protocol = "";
      try {
        protocol = new URL(requestUrl).protocol;
      } catch {
        await route.abort("blockedbyclient").catch(() => {});
        return;
      }
      // Локальные внутрибраузерные схемы не ходят в сеть.
      if (
        protocol === "data:" ||
        protocol === "blob:" ||
        protocol === "about:"
      ) {
        await route.continue().catch(() => {});
        return;
      }
      try {
        await withTimeout(
          assertPublicHttpUrl(requestUrl),
          REQUEST_TIMEOUT_MS,
          "Проверка URL запроса превысила 10 с",
        );
      } catch {
        await route.abort("blockedbyclient").catch(() => {});
        return;
      }
      await route.continue().catch(() => {});
    } catch {
      await route.abort("blockedbyclient").catch(() => {});
    }
  });
}

function extForContentType(contentType) {
  const type = (contentType || "").split(";")[0].trim();
  const map = {
    "text/css": "css",
    "application/javascript": "js",
    "text/javascript": "js",
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/svg+xml": "svg",
    "image/webp": "webp",
    "image/x-icon": "ico",
    "image/vnd.microsoft.icon": "ico",
    "font/woff2": "woff2",
    "font/woff": "woff",
    "font/ttf": "ttf",
    "application/font-woff2": "woff2",
    "application/font-woff": "woff",
  };
  return map[type] || "bin";
}

/**
 * Клонирует страницу так, чтобы её работа НЕ зависела от последующей
 * доступности исходного сайта (требование §3 задания — ранее клон работал
 * через <base href>, ресурсы продолжали грузиться напрямую с источника).
 * Перехватывает сетевые ответы CSS/JS/изображений/шрифтов через
 * page.on('response'), сохраняет их в память (как base64 в ответе —
 * сервис без диска, сохранение на диск делает backend), переписывает в
 * финальном HTML атрибуты href/src/srcset на локальные относительные пути
 * assets/{filename}, которые backend раздаёт публично (см.
 * pages.service.ts saveClonedAssets, public-pages.controller.ts assets).
 */
async function cloneWithLocalAssets(page, url, state) {
  const assets = []; // { originalUrl, filename, contentType, dataBase64 }
  const urlToFilename = new Map();
  const inFlight = new Set();
  let totalBytes = 0;
  let nextIndex = 0;

  page.on("response", (response) => {
    const task = (async () => {
      try {
        const request = response.request();
        if (!CLONEABLE_RESOURCE_TYPES.has(request.resourceType())) return;
        if (!response.ok()) return;
        if (state.error) return;
        const resourceUrl = response.url();
        if (urlToFilename.has(resourceUrl)) return;

        const headers = response.headers();
        const declaredLength = Number(headers["content-length"]);
        if (
          Number.isFinite(declaredLength) &&
          declaredLength > MAX_ASSET_BYTES
        ) {
          state.error = new HttpError(413, "Ресурс превышает лимит 5 МБ");
          return;
        }

        const buffer = await withTimeout(
          response.body(),
          REQUEST_TIMEOUT_MS,
          "Загрузка ресурса превысила 10 с",
        );
        if (buffer.length > MAX_ASSET_BYTES) {
          state.error = new HttpError(413, "Ресурс превышает лимит 5 МБ");
          return;
        }
        if (assets.length >= MAX_ASSETS) {
          state.error = new HttpError(
            413,
            "Превышен лимит количества ресурсов (150)",
          );
          return;
        }
        if (totalBytes + buffer.length > MAX_TOTAL_ASSET_BYTES) {
          state.error = new HttpError(
            413,
            "Превышен суммарный лимит ресурсов (25 МБ)",
          );
          return;
        }
        totalBytes += buffer.length;

        const contentType = headers["content-type"] || "";
        const ext = extForContentType(contentType);
        const filename = `asset-${nextIndex++}.${ext}`;
        urlToFilename.set(resourceUrl, filename);
        assets.push({
          originalUrl: resourceUrl,
          filename,
          contentType:
            contentType.split(";")[0].trim() || "application/octet-stream",
          dataBase64: buffer.toString("base64"),
        });
      } catch {
        // Отдельный ресурс не скачался (CORS/сбой сети/редирект/таймаут) —
        // пропускаем его, не прерывая клонирование всей страницы ради одной
        // картинки. Превышение лимитов фиксируется в state.error выше.
      }
    })();
    inFlight.add(task);
    task.finally(() => inFlight.delete(task));
  });

  try {
    // networkidle, не domcontentloaded — страница должна полностью
    // дорендериться (SPA с формой входа, подгружаемой через JS), иначе
    // клонируем пустой корневой div вместо реальной формы.
    try {
      await page.goto(url, {
        waitUntil: "networkidle",
        timeout: OPERATION_TIMEOUT_MS,
      });
    } catch (err) {
      if (state.error) throw state.error;
      throw err;
    }
    if (state.error) throw state.error;

    while (inFlight.size > 0) {
      await Promise.allSettled([...inFlight]);
      if (state.error) throw state.error;
    }

    // Переписываем href/src на собранных страницах — делаем это в самом
    // браузере (page.evaluate), т.к. там проще сопоставить DOM-атрибуты с
    // уже разрешёнными абсолютными URL (браузер сам резолвит относительные
    // пути), чем парсить HTML-строку регэкспом.
    const urlToFilenameEntries = [...urlToFilename.entries()];
    await page.evaluate((entries) => {
      const map = new Map(entries);
      const rewrite = (el, attr) => {
        const absolute = el[attr === "href" ? "href" : "src"]; // DOM-свойство возвращает уже разрешённый абсолютный URL
        const filename = map.get(absolute);
        if (filename) el.setAttribute(attr, `assets/${filename}`);
      };
      document
        .querySelectorAll('link[rel="stylesheet"]')
        .forEach((el) => rewrite(el, "href"));
      document
        .querySelectorAll("script[src]")
        .forEach((el) => rewrite(el, "src"));
      document.querySelectorAll("img[src]").forEach((el) => rewrite(el, "src"));
      document
        .querySelectorAll("source[src]")
        .forEach((el) => rewrite(el, "src"));
    }, urlToFilenameEntries);

    const html = await page.content();
    if (Buffer.byteLength(html, "utf8") > MAX_HTML_BYTES) {
      throw new HttpError(413, "HTML превышает лимит 5 МБ");
    }
    return { html, assets };
  } finally {
    // Не копим ссылки на завершённые обработчики ответов.
    inFlight.clear();
  }
}

async function validateInitialUrl(url) {
  try {
    return await assertPublicHttpUrl(url);
  } catch (err) {
    throw new HttpError(400, err.message);
  }
}

function handleError(res, err) {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (err instanceof HttpError) {
    sendJson(res, err.status, { error: err.message });
    return;
  }
  if (err && err.name === "TimeoutError") {
    sendJson(res, 504, { error: "Превышен таймаут операции" });
    return;
  }
  // Не отдаём и не логируем содержимое страниц/подробности внутренних сбоев.
  sendJson(res, 500, { error: "Внутренняя ошибка сервиса" });
}

async function handleClone(req, res) {
  try {
    const body = await readJsonBody(req);
    const { url } = body || {};
    if (!url || typeof url !== "string") {
      throw new HttpError(400, "Поле url обязательно");
    }
    const parsed = await validateInitialUrl(url);

    const release = await acquireTaskSlot();
    try {
      const browser = await getBrowser();
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        ignoreHTTPSErrors: false,
      });
      try {
        const state = { error: null };
        await installNetworkGuard(page, state);
        const { html, assets } = await withTimeout(
          cloneWithLocalAssets(page, parsed.href, state),
          OPERATION_TIMEOUT_MS,
          "Клонирование страницы превысило 20 с",
        );
        sendJson(res, 200, { html, assets });
      } finally {
        await page.close().catch(() => {});
      }
    } finally {
      release();
    }
  } catch (err) {
    handleError(res, err);
  }
}

async function handleScreenshot(req, res) {
  try {
    const body = await readJsonBody(req);
    const { html, url } = body || {};
    if (!html || typeof html !== "string") {
      throw new HttpError(400, "Поле html обязательно");
    }
    if (Buffer.byteLength(html, "utf8") > MAX_HTML_BYTES) {
      throw new HttpError(413, "HTML превышает лимит 5 МБ");
    }
    if (url !== undefined && url !== null && url !== "") {
      if (typeof url !== "string") throw new HttpError(400, "Некорректный URL");
      await validateInitialUrl(url);
    }

    const release = await acquireTaskSlot();
    try {
      const browser = await getBrowser();
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        ignoreHTTPSErrors: false,
      });
      try {
        const state = { error: null };
        await installNetworkGuard(page, state);
        const png = await withTimeout(
          (async () => {
            await page.setContent(html, {
              waitUntil: "networkidle",
              timeout: REQUEST_TIMEOUT_MS,
            });
            if (state.error) throw state.error;
            return page.screenshot({ type: "png" });
          })(),
          OPERATION_TIMEOUT_MS,
          "Создание скриншота превысило 20 с",
        );
        if (state.error) throw state.error;
        if (res.headersSent) return;
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(png);
      } finally {
        await page.close().catch(() => {});
      }
    } finally {
      release();
    }
  } catch (err) {
    handleError(res, err);
  }
}

const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    sendJson(res, 200, { status: "ok" });
    return;
  }

  if (req.method === "POST" && !isAuthorized(req)) {
    sendJson(res, 401, {
      error: "Требуется корректный заголовок X-Internal-Token",
    });
    return;
  }

  if (req.method === "POST" && req.url === "/clone") {
    await handleClone(req, res);
    return;
  }

  if (req.method === "POST" && req.url === "/screenshot") {
    await handleScreenshot(req, res);
    return;
  }

  res.writeHead(404);
  res.end();
});

server.listen(PORT, () => {
  console.log(`screenshot-service слушает порт ${PORT}`);
});

process.on("SIGTERM", () => {
  server.close(() => process.exit(0));
});
