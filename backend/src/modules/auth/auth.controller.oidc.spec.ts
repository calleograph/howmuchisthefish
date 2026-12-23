jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('./oidc.service', () => ({
  OidcService: class OidcService {},
}));
jest.mock('./auth.service', () => ({
  AuthService: class AuthService {},
}));
jest.mock('./login-throttle.service', () => ({
  LoginThrottleService: class LoginThrottleService {},
}));

import { AuthController } from './auth.controller';

describe('AuthController — OIDC callback redirects (v1.4.1)', () => {
  function makeController(mfaPending: boolean, fail = false) {
    const oidc = {
      handleCallback: fail
        ? jest.fn().mockRejectedValue(new Error('state mismatch'))
        : jest.fn().mockResolvedValue({
            refreshToken: 'refresh-token-value',
            user: { id: 'u1', email: 'admin@example.org', mfaPending },
          }),
    };
    const config = {
      get: jest.fn().mockReturnValue('https://hmf.example.org'),
    };
    const controller = new AuthController(
      {} as any,
      {} as any,
      oidc as any,
      config as any,
    );
    const res = {
      cookie: jest.fn(),
      clearCookie: jest.fn(),
      redirect: jest.fn(),
    };
    const req = { query: { code: 'abc', state: 'st' } } as any;
    return { controller, req, res };
  }

  it('mfaPending ведёт администратора в /security, а не в форму локального пароля', async () => {
    const { controller, req, res } = makeController(true);
    await controller.oidcCallback(req, res as any, undefined);
    expect(res.cookie).toHaveBeenCalledWith(
      'hmf_refresh',
      'refresh-token-value',
      expect.objectContaining({ httpOnly: true }),
    );
    expect(res.redirect).toHaveBeenCalledWith('/security');
  });

  it('обычный вход после OIDC ведёт на /, ошибка — на /login?error=oidc', async () => {
    const ok = makeController(false);
    await ok.controller.oidcCallback(ok.req, ok.res as any, undefined);
    expect(ok.res.redirect).toHaveBeenCalledWith('/');

    const failed = makeController(false, true);
    await failed.controller.oidcCallback(
      failed.req,
      failed.res as any,
      undefined,
    );
    expect(failed.res.redirect).toHaveBeenCalledWith('/login?error=oidc');
    expect(failed.res.clearCookie).toHaveBeenCalled();
  });
});
