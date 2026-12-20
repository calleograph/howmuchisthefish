const test = require("node:test");
const assert = require("node:assert/strict");
const { isAuthorizedToken } = require("./auth");

test("fail-closed: пустой ожидаемый токен отклоняет любой запрос", () => {
  assert.equal(isAuthorizedToken("", ""), false);
  assert.equal(isAuthorizedToken("anything", ""), false);
  assert.equal(isAuthorizedToken(undefined, undefined), false);
});

test("принимает только точное совпадение токена", () => {
  assert.equal(isAuthorizedToken("secret-token", "secret-token"), true);
  assert.equal(isAuthorizedToken("secret-tokeX", "secret-token"), false);
  assert.equal(isAuthorizedToken("short", "secret-token"), false);
  assert.equal(isAuthorizedToken(undefined, "secret-token"), false);
  assert.equal(isAuthorizedToken(123, "secret-token"), false);
});
