jest.mock('../auth/auth.service', () => ({
  AuthService: class AuthService {},
}));

import { ConflictException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AddBlocklistDto } from './blocklist.controller';
import { BlocklistService } from './blocklist.service';

describe('BlocklistService — нормализация и массовое добавление', () => {
  const prisma: any = {
    blocklistEntry: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      createMany: jest.fn(),
      delete: jest.fn(),
    },
  };
  const auth: any = { audit: jest.fn(async () => undefined) };
  const service = new BlocklistService(prisma, auth);

  beforeEach(() => jest.clearAllMocks());

  it('addBulk: парсит пробелы/запятые/переводы строк, lower-case, skipDuplicates и пишет один аудит', async () => {
    prisma.blocklistEntry.createMany.mockResolvedValueOnce({ count: 2 });
    const text =
      ' A@Example.org, b@EXAMPLE.org\na@example.org  bad-email ; C@example.org ';
    const res = await service.addBulk(
      text,
      ' фишинг-отправитель ',
      'admin-1',
      '127.0.0.1',
    );
    // Токены: A@..., b@..., a@..., bad-email, C@... = 5; валидных уникальных = 3; создалось 2 → skipped = 3
    expect(res).toEqual({ created: 2, skipped: 3, total: 5 });
    expect(prisma.blocklistEntry.createMany).toHaveBeenCalledTimes(1);
    expect(prisma.blocklistEntry.createMany).toHaveBeenCalledWith({
      data: [
        {
          email: 'a@example.org',
          reason: 'фишинг-отправитель',
          createdBy: 'admin-1',
        },
        {
          email: 'b@example.org',
          reason: 'фишинг-отправитель',
          createdBy: 'admin-1',
        },
        {
          email: 'c@example.org',
          reason: 'фишинг-отправитель',
          createdBy: 'admin-1',
        },
      ],
      skipDuplicates: true,
    });
    expect(auth.audit).toHaveBeenCalledTimes(1);
    expect(auth.audit).toHaveBeenCalledWith(
      'admin-1',
      'blocklist.bulk_added',
      'BlocklistEntry',
      null,
      { created: 2, skipped: 3, total: 5 },
      '127.0.0.1',
    );
  });

  it('addBulk: пустой/только мусор ввод не вызывает createMany и не падает', async () => {
    const empty = await service.addBulk('   ', undefined, 'admin-1');
    expect(empty).toEqual({ created: 0, skipped: 0, total: 0 });
    expect(prisma.blocklistEntry.createMany).not.toHaveBeenCalled();

    const garbage = await service.addBulk('not-an-email', undefined, 'admin-1');
    expect(garbage).toEqual({ created: 0, skipped: 1, total: 1 });
    expect(prisma.blocklistEntry.createMany).not.toHaveBeenCalled();
  });

  it('AddBlocklistDto нормализует пробелы и регистр до проверки IsEmail; add пишет lower-case', async () => {
    const dto = plainToInstance(AddBlocklistDto, {
      email: '  Boss@Example.ORG  ',
    });
    expect(dto.email).toBe('boss@example.org');
    expect(await validate(dto)).toEqual([]);

    prisma.blocklistEntry.findUnique.mockResolvedValueOnce(null);
    prisma.blocklistEntry.create.mockResolvedValueOnce({
      id: 'b1',
      email: 'boss@example.org',
    });
    await service.add(dto.email, undefined, 'admin-1');
    expect(prisma.blocklistEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ email: 'boss@example.org' }),
      }),
    );

    prisma.blocklistEntry.findUnique.mockResolvedValueOnce({ id: 'b1' });
    await expect(
      service.add('BOSS@example.org', undefined, 'admin-1'),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
