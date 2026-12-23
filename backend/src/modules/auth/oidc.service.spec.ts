jest.mock('@nestjs/jwt', () => ({ JwtService: class JwtService {} }));
jest.mock('pg-boss', () => ({ PgBoss: class PgBoss {} }));
jest.mock('qrcode', () => ({
  toDataURL: jest.fn(async () => 'data:image/png;base64,stub'),
}));
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('openid-client', () => ({
  discovery: jest.fn(async () => ({ issuer: 'https://idp.example.org' })),
  authorizationCodeGrant: jest.fn(),
}));
jest.mock('ldapts', () => ({ Client: class Client {} }));

import { BadRequestException } from '@nestjs/common';
import * as oidc from 'openid-client';
import { OidcService } from './oidc.service';

describe('OidcService — проверка email_verified при связывании по email', () => {
  const existingUser = {
    id: 'u-admin',
    email: 'admin@example.org',
    isActive: true,
    role: 'ADMIN',
  };

  function make(claims: Record<string, unknown>) {
    (oidc.authorizationCodeGrant as jest.Mock).mockResolvedValue({
      claims: () => claims,
    });
    const config = {
      get: (k: string, fb?: string) => {
        const map: Record<string, string> = {
          OIDC_ENABLED: 'true',
          OIDC_ISSUER: 'https://idp.example.org',
          OIDC_CLIENT_ID: 'hmf',
          PUBLIC_BASE_URL: 'https://hmf.example.org',
        };
        return map[k] ?? fb;
      },
    };
    const prisma = {
      user: {
        findUnique: jest.fn(async () => existingUser),
        create: jest.fn(),
      },
    };
    const auth = {
      issueSession: jest.fn(async () => ({
        accessToken: 'at',
        refreshToken: 'rt',
      })),
      audit: jest.fn(async () => undefined),
    };
    const jwt = {
      verifyAsync: jest.fn(async () => ({
        state: 'st',
        codeVerifier: 'cv',
        purpose: 'oidc',
      })),
    };
    const service = new OidcService(
      config as any,
      prisma as any,
      auth as any,
      jwt as any,
    );
    (service as any).getConfig = jest.fn(async () => ({
      issuer: 'https://idp.example.org',
    }));
    return { service, prisma, auth };
  }

  it('email_verified=false — вход отклоняется до поиска/создания пользователя и выдачи сессии', async () => {
    const { service, prisma, auth } = make({
      email: 'admin@example.org',
      email_verified: false,
    });
    await expect(
      service.handleCallback(
        'https://hmf.example.org/api/auth/oidc/callback?code=x&state=st',
        'cookie',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(auth.issueSession).not.toHaveBeenCalled();
  });

  it('email_verified=true или отсутствие claim — совместимый вход в существующий активный аккаунт', async () => {
    for (const extra of [{ email_verified: true }, {}]) {
      const { service, auth } = make({ email: 'Admin@Example.org', ...extra });
      const res = await service.handleCallback(
        'https://hmf.example.org/api/auth/oidc/callback?code=x&state=st',
        'cookie',
      );
      expect(res).toEqual({ accessToken: 'at', refreshToken: 'rt' });
      expect(auth.issueSession).toHaveBeenCalledWith(
        existingUser,
        expect.anything(),
      );
    }
  });
});
