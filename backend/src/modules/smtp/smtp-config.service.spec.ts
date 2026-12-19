jest.mock('pg-boss', () => ({ PgBoss: class PgBoss {} }));
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('../auth/auth.service', () => ({
  AuthService: class AuthService {},
}));

import { BadRequestException } from '@nestjs/common';
import { SmtpConfigService } from './smtp-config.service';

describe('SmtpConfigService — TLS-политика и секреты', () => {
  let prisma: any;
  let crypto: any;
  let auth: any;
  let service: SmtpConfigService;
  const oldEnv = process.env.SMTP_ALLOW_INSECURE;

  beforeEach(() => {
    delete process.env.SMTP_ALLOW_INSECURE;
    prisma = {
      smtpConfig: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(async ({ data }: any) => ({ id: 's1', ...data })),
        update: jest.fn(async ({ data }: any) => ({ id: 's1', ...data })),
        updateMany: jest.fn(),
        delete: jest.fn(),
        count: jest.fn(),
      },
      campaign: { count: jest.fn().mockResolvedValue(0) },
    };
    crypto = {
      encrypt: jest.fn((v: string) => `enc(${v})`),
      decrypt: jest.fn((v: string) => v.replace(/^enc\((.*)\)$/, '$1')),
    };
    auth = { audit: jest.fn() };
    service = new SmtpConfigService(prisma, crypto, auth);
  });

  afterEach(() => {
    if (oldEnv === undefined) delete process.env.SMTP_ALLOW_INSECURE;
    else process.env.SMTP_ALLOW_INSECURE = oldEnv;
  });

  it('запрещает создавать SMTP без TLS по умолчанию', async () => {
    await expect(
      service.create({
        name: 'x',
        host: 'smtp.example.org',
        port: 25,
        secure: false,
        fromAddress: 'a@example.org',
      } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.smtpConfig.create).not.toHaveBeenCalled();
  });

  it('разрешает secure=false только при SMTP_ALLOW_INSECURE=true (dev/Mailpit)', async () => {
    process.env.SMTP_ALLOW_INSECURE = 'true';
    const created = await service.create({
      name: 'mailpit',
      host: 'mailpit',
      port: 1025,
      secure: false,
      fromAddress: 'a@example.org',
    } as any);
    expect(created.secure).toBe(false);
  });

  it('шифрует пароль и не возвращает passwordEnc в API', async () => {
    const created = await service.create({
      name: 'relay',
      host: 'smtp.example.org',
      port: 587,
      fromAddress: 'a@example.org',
      password: 'example-pass-123',
    } as any);
    expect(crypto.encrypt).toHaveBeenCalledWith('example-pass-123');
    expect(created).not.toHaveProperty('passwordEnc');
    expect(created).toEqual(expect.objectContaining({ hasPassword: true }));
  });

  it('getTransportForCampaign отказывает для профиля без TLS вне dev', async () => {
    prisma.smtpConfig.findUnique.mockResolvedValue({
      id: 's1',
      host: 'h',
      port: 25,
      secure: false,
      passwordEnc: null,
      username: null,
    });
    await expect(service.getTransportForCampaign('s1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('не удаляет SMTP, используемый кампаниями', async () => {
    prisma.smtpConfig.findUnique.mockResolvedValue({ id: 's1', name: 'x' });
    prisma.campaign.count.mockResolvedValue(2);
    await expect(service.remove('s1')).rejects.toThrow(
      'используется кампаниями',
    );
  });
});
