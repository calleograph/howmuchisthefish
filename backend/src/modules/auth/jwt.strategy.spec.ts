jest.mock('@nestjs/jwt', () => ({ JwtService: class JwtService {} }));
jest.mock('@nestjs/passport', () => ({
  PassportStrategy: () => class {},
}));
jest.mock('passport-jwt', () => ({
  Strategy: class {},
  ExtractJwt: { fromAuthHeaderAsBearerToken: () => () => null },
}));
jest.mock('pg-boss', () => ({ PgBoss: class PgBoss {} }));
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('qrcode', () => ({
  toDataURL: jest.fn(async () => 'data:image/png;base64,stub'),
}));

import { UnauthorizedException } from '@nestjs/common';
import { JwtStrategy } from './jwt.strategy';

describe('JwtStrategy — mfaPending-токены проверяются по сессии и пользователю в БД', () => {
  function make(session: any, user: any) {
    const prisma = {
      session: { findUnique: jest.fn(async () => session) },
      user: { findUnique: jest.fn(async () => user) },
    };
    const config = { get: () => 'test-jwt-secret-1234567890' };
    const auth = { computeMfaPending: jest.fn(() => true) };
    const strategy = new JwtStrategy(config as any, prisma as any, auth as any);
    return { strategy, prisma };
  }

  const payload = {
    sub: 'u1',
    email: 'admin@example.org',
    role: 'ADMIN',
    sid: 's1',
    mfaPending: true,
  };
  const activeSession = {
    id: 's1',
    userId: 'u1',
    revokedAt: null,
    expiresAt: new Date(Date.now() + 3600_000),
  };
  const activeUser = {
    id: 'u1',
    email: 'admin@example.org',
    role: 'ADMIN',
    isActive: true,
    mfaEnabled: false,
  };

  it('активная сессия и активный пользователь → Principal с mfaPending и ролью из БД', async () => {
    const { strategy } = make(activeSession, activeUser);
    const p = await strategy.validate(payload);
    expect(p.id).toBe('u1');
    expect(p.mfaPending).toBe(true);
    expect(p.sessionId).toBe('s1');
  });

  it('отозванная сессия отклоняется даже с флагом mfaPending в JWT', async () => {
    const { strategy } = make(
      { ...activeSession, revokedAt: new Date() },
      activeUser,
    );
    await expect(strategy.validate(payload)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('деактивированный пользователь отклоняется', async () => {
    const { strategy } = make(activeSession, {
      ...activeUser,
      isActive: false,
    });
    await expect(strategy.validate(payload)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('mfaPending без sid отклоняется (SESSION_REQUIRED)', async () => {
    const { strategy, prisma } = make(activeSession, activeUser);
    await expect(
      strategy.validate({ ...payload, sid: undefined }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.session.findUnique).not.toHaveBeenCalled();
  });
});
