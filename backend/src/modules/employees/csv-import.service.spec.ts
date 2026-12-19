import { CsvImportService } from './csv-import.service';

describe('CsvImportService — доп. поля и группы', () => {
  let service: CsvImportService;
  let prisma: any;
  let employees: Map<string, any>;
  let groups: Map<string, any>;
  let memberships: Set<string>;
  let history: any[];

  const defs = [
    { key: 'office', type: 'STRING', options: null },
    { key: 'badge', type: 'NUMBER', options: null },
    { key: 'vip', type: 'BOOLEAN', options: null },
    { key: 'level', type: 'ENUM', options: ['junior', 'senior'] },
  ];

  beforeEach(() => {
    employees = new Map();
    groups = new Map();
    memberships = new Set();
    history = [];
    let seq = 0;
    prisma = {
      customFieldDef: { findMany: jest.fn(async () => defs) },
      employee: {
        findUnique: jest.fn(
          async ({ where }: any) => employees.get(where.email) ?? null,
        ),
        create: jest.fn(async ({ data }: any) => {
          const e = { id: `e${++seq}`, ...data };
          employees.set(data.email, e);
          return e;
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const e = { ...employees.get(where.email), ...data };
          employees.set(where.email, e);
          return e;
        }),
      },
      employeeHistory: {
        create: jest.fn(async ({ data }: any) => history.push(data)),
      },
      group: {
        findUnique: jest.fn(
          async ({ where }: any) => groups.get(where.name) ?? null,
        ),
        create: jest.fn(async ({ data }: any) => {
          const g = { id: `g${++seq}`, ...data };
          groups.set(data.name, g);
          return g;
        }),
      },
      employeeGroup: {
        upsert: jest.fn(async ({ create }: any) => {
          memberships.add(`${create.employeeId}:${create.groupId}`);
          return create;
        }),
      },
    };
    service = new CsvImportService(prisma);
  });

  it('импортирует доп. поля по типам и несколько групп через `;`, создаёт группы один раз', async () => {
    const csv = [
      'email,firstName,lastName,department,position,groupName,office,badge,vip,level',
      'anna@example.org,Анна,Иванова,ИТ,Инженер,Разработка; Москва,Москва,42,да,senior',
      'boris@example.org,Борис,Петров,ИТ,Тестировщик,Разработка,СПб,7,false,junior',
    ].join('\n');
    const res = await service.importFromBuffer(
      Buffer.from(csv, 'utf8'),
      'admin-1',
    );
    expect(res.errors).toEqual([]);
    expect(res.created).toBe(2);
    expect(res.groupsCreated).toBe(2); // Разработка + Москва
    expect(res.groupsAssigned).toBe(3);
    expect(employees.get('anna@example.org').customFields).toEqual({
      office: 'Москва',
      badge: 42,
      vip: true,
      level: 'senior',
    });
    expect(employees.get('boris@example.org').customFields).toMatchObject({
      badge: 7,
      vip: false,
      level: 'junior',
    });
    expect(memberships.size).toBe(3);
  });

  it('отклоняет строку с невалидным значением доп. поля, не ломая импорт остальных', async () => {
    const csv = [
      'email,firstName,lastName,badge,level,vip',
      'good@example.org,Хороший,Сотрудник,12,senior,true',
      'bad@example.org,Плохой,Сотрудник,не-число,senior,true',
      'bad2@example.org,Плохой2,Сотрудник,5,unknown,true',
    ].join('\n');
    const res = await service.importFromBuffer(Buffer.from(csv, 'utf8'), null);
    expect(res.created).toBe(1);
    expect(res.skipped).toBe(2);
    expect(res.errors.map((e) => e.email)).toEqual([
      'bad@example.org',
      'bad2@example.org',
    ]);
    expect(res.errors[0].reason).toContain('badge');
    expect(res.errors[1].reason).toContain('level');
  });

  it('обновляет существующего сотрудника, сохраняя прежние доп. поля и дополняя новыми', async () => {
    employees.set('old@example.org', {
      id: 'e-old',
      email: 'old@example.org',
      firstName: 'Старое',
      lastName: 'Имя',
      customFields: { office: 'Казань', oldKey: 'keep' },
    });
    const csv = [
      'email,firstName,lastName,badge',
      'old@example.org,Новое,Имя,99',
    ].join('\n');
    const res = await service.importFromBuffer(Buffer.from(csv, 'utf8'), null);
    expect(res.updated).toBe(1);
    expect(employees.get('old@example.org').customFields).toEqual({
      office: 'Казань',
      oldKey: 'keep',
      badge: 99,
    });
    expect(employees.get('old@example.org').firstName).toBe('Новое');
  });

  it('возвращает ошибку при отсутствии обязательных колонок и пустом файле', async () => {
    const empty = await service.importFromBuffer(
      Buffer.from('email,firstName\nx@example.org,Имя', 'utf8'),
      null,
    );
    expect(empty.errors[0].reason).toContain(
      'Отсутствуют обязательные колонки',
    );
    const noData = await service.importFromBuffer(
      Buffer.from('email,firstName,lastName\n', 'utf8'),
      null,
    );
    expect(noData.errors.length).toBeGreaterThan(0);
  });
});
