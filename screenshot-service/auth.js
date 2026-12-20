"use strict";
/**
 * Проверка внутреннего токена screenshot-service (ADR-0018): fail-closed —
 * пустой ожидаемый токен не допускает ни один запрос.
 */
const crypto = require("crypto");

function isAuthorizedToken(provided, expected) {
  if (!expected || typeof expected !== "string") return false;
  if (typeof provided !== "string") return false;
  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

module.exports = { isAuthorizedToken };
