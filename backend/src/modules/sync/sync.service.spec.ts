// @nestjs/config публикует ESM, который ts-jest не транспилирует (как в domains.service.spec.ts).
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {
    get = jest.fn();
  },
}));
// AuthService тянет @nestjs/jwt (ESM) — для юнит-теста достаточно токена DI.
jest.mock('../auth/auth.service', () => ({
  AuthService: class AuthService {},
}));

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { SyncService } from './sync.service';
import * as odataAdapter from './odata.adapter';
import * as ldapAdapter from './ldap.adapter';

describe('SyncService', () => {
  let service: SyncService;
  let prisma: any;
  let crypto: any;
  let auth: any;

  beforeEach(() => {
    prisma = {
      syncSource: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
        delete: jest.fn(),
      },
      syncRun: {
        create: jest.fn(async ({ data }: any) => ({ id: 'run-1', ...data })),
        findMany: jest.fn(),
      },
      employee: { findUnique: jest.fn(), upsert: jest.fn() },
      group: { findUnique: jest.fn(), create: jest.fn() },
      employeeGroup: { upsert: jest.fn().mockResolvedValue({}) },
    };
    crypto = {
      encrypt: jest.fn((s: string) => `enc:${s}`),
      decrypt: jest.fn((s: string) => s.replace(/^enc:/, '')),
    };
    auth = { audit: jest.fn().mockResolvedValue(undefined) };
    service = new SyncService(prisma, crypto, auth);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('CRUD', () => {
    it('list скрывает secretEnc и выставляет hasSecret', async () => {
      prisma.syncSource.findMany.mockResolvedValue([
        { id: 's1', name: 'A', secretEnc: 'enc:x' },
        { id: 's2', name: 'B', secretEnc: null },
      ]);
      const result = await service.list();
      expect(result).toEqual([
        { id: 's1', name: 'A', hasSecret: true },
        { id: 's2', name: 'B', hasSecret: false },
      ]);
    });

    it('get бросает NotFoundException для неизвестного id', async () => {
      prisma.syncSource.findUnique.mockResolvedValue(null);
      await expect(service.get('nope')).rejects.toThrow(NotFoundException);
    });

    it('create шифрует секрет, пишет аудит и не возвращает secretEnc', async () => {
      prisma.syncSource.create.mockImplementation(async ({ data }: any) => ({
        id: 's1',
        ...data,
      }));
      const result = await service.create(
        {
          name: ' AD ',
          type: 'ODATA',
          config: { url: 'https://x' },
          secret: 'tok',
        },
        'admin-1',
        '127.0.0.1',
      );
      expect(crypto.encrypt).toHaveBeenCalledWith('tok');
      expect(prisma.syncSource.create).toHaveBeenCalledWith({
        data: {
          name: 'AD',
          type: 'ODATA',
          config: { url: 'https://x' },
          secretEnc: 'enc:tok',
          isActive: true,
        },
      });
      expect(auth.audit).toHaveBeenCalledWith(
        'admin-1',
        'sync.created',
        'SyncSource',
        's1',
        { name: 'AD', type: 'ODATA' },
        '127.0.0.1',
      );
      expect(result).toMatchObject({ id: 's1', hasSecret: true });
      expect(result).not.toHaveProperty('secretEnc');
    });

    it('update меняет секрет только если он передан', async () => {
      prisma.syncSource.findUnique.mockResolvedValue({
        id: 's1',
        name: 'Old',
        secretEnc: 'enc:old',
      });
      prisma.syncSource.update.mockImplementation(async ({ data }: any) => ({
        id: 's1',
        name: 'New',
        ...data,
      }));

      await service.update('s1', { name: 'New' }, 'admin-1');
      expect(crypto.encrypt).not.toHaveBeenCalled();
      expect(prisma.syncSource.update).toHaveBeenCalledWith({
        where: { id: 's1' },
        data: { name: 'New' },
      });
      expect(auth.audit).toHaveBeenCalledWith(
        'admin-1',
        'sync.updated',
        'SyncSource',
        's1',
        { fields: ['name'] },
        undefined,
      );

      await service.update('s1', { secret: 'new', isActive: false }, 'admin-1');
      expect(crypto.encrypt).toHaveBeenCalledWith('new');
      expect(prisma.syncSource.update).toHaveBeenLastCalledWith({
        where: { id: 's1' },
        data: { isActive: false, secretEnc: 'enc:new' },
      });
      expect(auth.audit).toHaveBeenLastCalledWith(
        'admin-1',
        'sync.updated',
        'SyncSource',
        's1',
        { fields: ['isActive', 'secret'] },
        undefined,
      );
    });

    it('remove удаляет и пишет аудит sync.deleted', async () => {
      prisma.syncSource.findUnique.mockResolvedValue({ id: 's1', name: 'AD' });
      const result = await service.remove('s1', 'admin-1', '::1');
      expect(prisma.syncSource.delete).toHaveBeenCalledWith({
        where: { id: 's1' },
      });
      expect(auth.audit).toHaveBeenCalledWith(
        'admin-1',
        'sync.deleted',
        'SyncSource',
        's1',
        { name: 'AD' },
        '::1',
      );
      expect(result).toEqual({ ok: true });
    });

    it('listRuns возвращает последние 50 запусков и проверяет существование источника', async () => {
      prisma.syncSource.findUnique.mockResolvedValue(null);
      await expect(service.listRuns('x')).rejects.toThrow(NotFoundException);

      prisma.syncSource.findUnique.mockResolvedValue({ id: 's1' });
      prisma.syncRun.findMany.mockResolvedValue([{ id: 'r1' }]);
      const runs = await service.listRuns('s1');
      expect(prisma.syncRun.findMany).toHaveBeenCalledWith({
        where: { sourceId: 's1' },
        orderBy: { startedAt: 'desc' },
        take: 50,
      });
      expect(runs).toEqual([{ id: 'r1' }]);
    });
  });

  describe('run', () => {
    const source = {
      id: 's1',
      type: 'ODATA',
      config: { url: 'https://odata.example.com/users' },
      secretEnc: 'enc:secret',
    };

    it('бросает NotFoundException, если источника нет', async () => {
      prisma.syncSource.findUnique.mockResolvedValue(null);
      await expect(service.run('nope')).rejects.toThrow(NotFoundException);
    });

    it('OData: создаёт/обновляет сотрудников и группы, статус SUCCESS', async () => {
      prisma.syncSource.findUnique.mockResolvedValue(source);
      const spy = jest
        .spyOn(odataAdapter, 'fetchODataUsers')
        .mockResolvedValue({
          users: [
            {
              email: 'new@example.com',
              firstName: '',
              lastName: '',
              department: 'IT',
              groupName: 'Staff',
            },
            { email: 'old@example.com', firstName: 'Old', lastName: 'One' },
          ],
          errors: [],
          pages: 1,
          skipped: 2,
        });
      prisma.employee.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'emp-old' });
      prisma.employee.upsert
        .mockResolvedValueOnce({ id: 'emp-new' })
        .mockResolvedValueOnce({ id: 'emp-old' });
      prisma.group.findUnique.mockResolvedValueOnce(null);
      prisma.group.create.mockResolvedValueOnce({ id: 'g1', name: 'Staff' });

      const result = await service.run('s1', 'admin-1', '127.0.0.1');

      expect(spy).toHaveBeenCalledWith(source.config, 'secret');
      expect(prisma.employee.upsert).toHaveBeenNthCalledWith(1, {
        where: { email: 'new@example.com' },
        create: {
          email: 'new@example.com',
          firstName: 'new',
          lastName: 'new',
          department: 'IT',
          position: null,
          source: 'odata',
          sourceId: 'new@example.com',
        },
        update: {
          firstName: 'new',
          lastName: 'new',
          source: 'odata',
          sourceId: 'new@example.com',
          department: 'IT',
        },
      });
      expect(prisma.group.create).toHaveBeenCalledWith({
        data: { name: 'Staff', source: 'odata', sourceId: 'Staff' },
      });
      expect(prisma.employeeGroup.upsert).toHaveBeenCalledWith({
        where: { employeeId_groupId: { employeeId: 'emp-new', groupId: 'g1' } },
        create: { employeeId: 'emp-new', groupId: 'g1' },
        update: {},
      });
      expect(prisma.syncRun.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            sourceId: 's1',
            status: 'SUCCESS',
            stats: {
              created: 1,
              updated: 1,
              skipped: 2,
              total: 2,
              groupsCreated: 1,
              errors: [],
            },
          }),
        }),
      );
      expect(prisma.syncSource.update).toHaveBeenCalledWith({
        where: { id: 's1' },
        data: {
          lastRunAt: expect.any(Date),
          lastStatus: 'SUCCESS',
          lastError: null,
        },
      });
      expect(auth.audit).toHaveBeenCalledWith(
        'admin-1',
        'sync.run',
        'SyncSource',
        's1',
        { runId: 'run-1', status: 'SUCCESS', created: 1, updated: 1 },
        '127.0.0.1',
      );
      expect(result).toMatchObject({ runId: 'run-1', status: 'SUCCESS' });
      expect(result.stats).toEqual({
        created: 1,
        updated: 1,
        skipped: 2,
        total: 2,
        groupsCreated: 1,
        errors: [],
      });
    });

    it('LDAP: ошибки строк дают PARTIAL и сохраняют lastError', async () => {
      prisma.syncSource.findUnique.mockResolvedValue({
        ...source,
        type: 'LDAP',
      });
      jest.spyOn(ldapAdapter, 'fetchLdapUsers').mockResolvedValue({
        users: [
          { email: 'ok@example.com', firstName: 'O', lastName: 'K' },
          { email: 'bad@example.com', firstName: 'B', lastName: 'D' },
        ],
        errors: ['page 2 failed'],
        pages: 1,
        skipped: 0,
      });
      prisma.employee.findUnique.mockResolvedValue(null);
      prisma.employee.upsert
        .mockResolvedValueOnce({ id: 'e1' })
        .mockRejectedValueOnce(new Error('db constraint'));

      const result = await service.run('s1');

      expect(result.status).toBe('PARTIAL');
      expect(result.stats).toMatchObject({
        created: 1,
        updated: 0,
        total: 2,
        errors: ['page 2 failed', 'bad@example.com: db constraint'],
      });
      expect(prisma.syncSource.update).toHaveBeenCalledWith({
        where: { id: 's1' },
        data: {
          lastRunAt: expect.any(Date),
          lastStatus: 'PARTIAL',
          lastError: 'page 2 failed; bad@example.com: db constraint',
        },
      });
    });

    it('ошибки адаптера без обработанных пользователей дают FAILED без исключения', async () => {
      prisma.syncSource.findUnique.mockResolvedValue(source);
      jest.spyOn(odataAdapter, 'fetchODataUsers').mockResolvedValue({
        users: [],
        errors: ['HTTP 500'],
        pages: 0,
        skipped: 0,
      });

      const result = await service.run('s1');
      expect(result.status).toBe('FAILED');
      expect(prisma.syncRun.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'FAILED' }),
        }),
      );
      expect(prisma.syncSource.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            lastStatus: 'FAILED',
            lastError: 'HTTP 500',
          }),
        }),
      );
    });

    it('падение адаптера записывает FAILED-запуск и бросает BadRequestException', async () => {
      prisma.syncSource.findUnique.mockResolvedValue(source);
      jest
        .spyOn(odataAdapter, 'fetchODataUsers')
        .mockRejectedValue(new Error('сеть недоступна'));

      await expect(service.run('s1', 'admin-1')).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.syncRun.create).toHaveBeenCalledWith({
        data: {
          sourceId: 's1',
          status: 'FAILED',
          stats: {
            created: 0,
            updated: 0,
            skipped: 0,
            total: 0,
            groupsCreated: 0,
            errors: ['сеть недоступна'],
          },
          startedAt: expect.any(Date),
          finishedAt: expect.any(Date),
        },
      });
      expect(prisma.syncSource.update).toHaveBeenCalledWith({
        where: { id: 's1' },
        data: {
          lastRunAt: expect.any(Date),
          lastStatus: 'FAILED',
          lastError: 'сеть недоступна',
        },
      });
      expect(auth.audit).toHaveBeenCalledWith(
        'admin-1',
        'sync.run',
        'SyncSource',
        's1',
        { runId: 'run-1', status: 'FAILED' },
        undefined,
      );
    });

    it('ошибка расшифровки секрета приводит к FAILED-запуску', async () => {
      prisma.syncSource.findUnique.mockResolvedValue(source);
      crypto.decrypt.mockImplementation(() => {
        throw new Error('bad key');
      });
      await expect(service.run('s1')).rejects.toThrow(/bad key/);
      expect(prisma.syncRun.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'FAILED' }),
        }),
      );
    });
  });
});
