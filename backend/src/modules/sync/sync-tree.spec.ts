jest.mock('pg-boss', () => ({ PgBoss: class PgBoss {} }));
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('../crypto/crypto.service', () => ({
  CryptoService: class CryptoService {},
}));
jest.mock('../auth/auth.service', () => ({
  AuthService: class AuthService {},
}));
jest.mock('ldapts', () => ({ Client: class Client {} }));

import { SyncService } from './sync.service';

describe('SyncService.syncTree — REST-синхронизация дерева', () => {
  let prisma: any;
  let auth: any;
  let service: SyncService;
  let employees: Map<string, any>;
  let groups: Map<string, any>;
  let memberships: Set<string>;
  let seq = 0;

  beforeEach(() => {
    employees = new Map();
    groups = new Map();
    memberships = new Set();
    seq = 0;
    prisma = {
      syncSource: {
        findFirst: jest.fn(async () => null),
        create: jest.fn(async ({ data }: any) => ({
          id: 'src-tree-1',
          ...data,
        })),
        update: jest.fn(async ({ data }: any) => data),
      },
      syncRun: {
        create: jest.fn(async ({ data }: any) => ({
          id: `run-${++seq}`,
          ...data,
        })),
      },
      group: {
        findUnique: jest.fn(
          async ({ where }: any) => groups.get(where.name) ?? null,
        ),
        create: jest.fn(async ({ data }: any) => {
          const g = { id: `g${++seq}`, parentGroupId: null, ...data };
          groups.set(data.name, g);
          return g;
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const g = [...groups.values()].find((x) => x.id === where.id);
          Object.assign(g, data);
          return g;
        }),
      },
      employee: {
        findUnique: jest.fn(
          async ({ where }: any) => employees.get(where.email) ?? null,
        ),
        upsert: jest.fn(async ({ where, create, update }: any) => {
          const existing = employees.get(where.email);
          if (existing) {
            Object.assign(existing, update);
            return existing;
          }
          const e = { id: `e${++seq}`, ...create };
          employees.set(where.email, e);
          return e;
        }),
        findMany: jest.fn(async ({ where }: any) =>
          [...employees.values()].filter(
            (e) =>
              e.source === where.source &&
              e.sourceId === where.sourceId &&
              e.isActive === where.isActive &&
              !where.email.notIn.includes(e.email),
          ),
        ),
        updateMany: jest.fn(async ({ where, data }: any) => {
          let count = 0;
          for (const e of employees.values()) {
            if (where.id.in.includes(e.id)) {
              Object.assign(e, data);
              count++;
            }
          }
          return { count };
        }),
      },
      employeeGroup: {
        upsert: jest.fn(async ({ create }: any) => {
          memberships.add(`${create.employeeId}:${create.groupId}`);
          return create;
        }),
        deleteMany: jest.fn(async ({ where }: any) => {
          for (const key of [...memberships]) {
            if (where.employeeId.in.includes(key.split(':')[0]))
              memberships.delete(key);
          }
          return { count: 1 };
        }),
      },
    };
    auth = { audit: jest.fn() };
    service = new SyncService(prisma, {} as any, auth);
  });

  it('создаёт иерархию групп, пользователей и связи, пишет SyncRun и аудит', async () => {
    const res = await service.syncTree(
      {
        sourceId: 'hr',
        groups: [
          { key: 'root', name: 'Компания' },
          { key: 'it', name: 'ИТ', parentKey: 'root' },
        ],
        users: [
          {
            email: 'Ivan@Example.org',
            firstName: 'Иван',
            lastName: 'Иванов',
            groupKeys: ['it'],
          },
          { email: 'olga@example.org', lastName: 'Петрова' },
        ],
        relations: [{ userEmail: 'olga@example.org', groupKey: 'root' }],
        strategy: 'add',
      },
      'admin-1',
      '127.0.0.1',
    );
    expect(res.status).toBe('SUCCESS');
    expect(res.stats).toEqual(
      expect.objectContaining({
        created: 2,
        updated: 0,
        groupsCreated: 2,
        groupsUpdated: 0,
        relationsAdded: 2,
        deactivated: 0,
      }),
    );
    expect(groups.get('ИТ').parentGroupId).toBe(groups.get('Компания').id);
    expect(employees.get('ivan@example.org')).toEqual(
      expect.objectContaining({
        source: 'api',
        sourceId: 'hr',
        firstName: 'Иван',
      }),
    );
    expect(memberships.size).toBe(2);
    expect(prisma.syncRun.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sourceId: 'src-tree-1',
          status: 'SUCCESS',
        }),
      }),
    );
    expect(auth.audit).toHaveBeenCalledWith(
      'admin-1',
      'sync.tree',
      'SyncSource',
      'src-tree-1',
      expect.objectContaining({ status: 'SUCCESS' }),
      '127.0.0.1',
    );
  });

  it('strategy=replace деактивирует отсутствующих сотрудников источника и снимает членство', async () => {
    employees.set('old@example.org', {
      id: 'e-old',
      email: 'old@example.org',
      source: 'api',
      sourceId: 'hr',
      isActive: true,
    });
    employees.set('keep@example.org', {
      id: 'e-keep',
      email: 'keep@example.org',
      source: 'api',
      sourceId: 'hr',
      isActive: true,
    });
    memberships.add('e-old:g1');
    memberships.add('e-keep:g1');

    const res = await service.syncTree(
      {
        sourceId: 'hr',
        users: [
          { email: 'keep@example.org', firstName: 'Кирилл', lastName: 'Жуков' },
        ],
        strategy: 'replace',
      },
      'admin-1',
    );
    expect(res.status).toBe('SUCCESS');
    expect(res.stats).toEqual(
      expect.objectContaining({ updated: 1, deactivated: 1 }),
    );
    expect(employees.get('old@example.org').isActive).toBe(false);
    expect(employees.get('keep@example.org').isActive).toBe(true);
    expect([...memberships].filter((m) => m.startsWith('e-old:'))).toEqual([]);
  });

  it('сообщает об ошибках связей и дублях, статус PARTIAL', async () => {
    const res = await service.syncTree(
      {
        users: [{ email: 'a@example.org' }, { email: 'a@example.org' }],
        relations: [{ userEmail: 'a@example.org', groupKey: 'нет-такой' }],
      },
      null,
    );
    expect(res.status).toBe('PARTIAL');
    expect((res.stats as any).errors.length).toBeGreaterThanOrEqual(2);
    expect(res.stats).toEqual(
      expect.objectContaining({ created: 1, skipped: 1 }),
    );
  });

  it('защита от пустой выгрузки: strategy=replace с users=[] не деактивирует никого и возвращает FAILED', async () => {
    employees.set('old@example.org', {
      id: 'e-old',
      email: 'old@example.org',
      source: 'api',
      sourceId: 'hr',
      isActive: true,
    });
    memberships.add('e-old:g1');
    const res = await service.syncTree(
      { sourceId: 'hr', users: [], groups: [], strategy: 'replace' },
      'admin-1',
    );
    expect(res.status).toBe('FAILED');
    expect(res.stats.deactivated).toBe(0);
    expect(employees.get('old@example.org').isActive).toBe(true);
    expect(memberships.has('e-old:g1')).toBe(true);
  });

  it('защита от частично битой выгрузки: strategy=replace с ошибками строк пропускает деактивацию', async () => {
    employees.set('old@example.org', {
      id: 'e-old',
      email: 'old@example.org',
      source: 'api',
      sourceId: 'hr',
      isActive: true,
    });
    const res = await service.syncTree(
      {
        sourceId: 'hr',
        users: [
          { email: 'keep@example.org', firstName: 'К', lastName: 'Ж' },
          { email: '', firstName: 'Пустой', lastName: 'Email' },
        ],
        strategy: 'replace',
      },
      'admin-1',
    );
    expect(res.status).toBe('PARTIAL');
    expect(res.stats.deactivated).toBe(0);
    expect(employees.get('old@example.org').isActive).toBe(true);
  });
});
