import { isCookieSecure } from './cookies';

describe('isCookieSecure', () => {
  const prevEnv = process.env.NODE_ENV;
  const prevSecure = process.env.COOKIE_SECURE;
  afterEach(() => {
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
    if (prevSecure === undefined) delete process.env.COOKIE_SECURE;
    else process.env.COOKIE_SECURE = prevSecure;
  });

  it('в production по умолчанию true, но явное false разрешает HTTP-стенд', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.COOKIE_SECURE;
    expect(isCookieSecure()).toBe(true);
    process.env.COOKIE_SECURE = 'false';
    expect(isCookieSecure()).toBe(false);
    process.env.COOKIE_SECURE = 'true';
    expect(isCookieSecure()).toBe(true);
  });

  it('вне production по умолчанию false, явное true включает', () => {
    process.env.NODE_ENV = 'development';
    delete process.env.COOKIE_SECURE;
    expect(isCookieSecure()).toBe(false);
    process.env.COOKIE_SECURE = 'true';
    expect(isCookieSecure()).toBe(true);
  });
});
