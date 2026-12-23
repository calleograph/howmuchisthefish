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
        deleteMany: jest.fn(async ({ where }: any) => {
          let count = 0;
          for (const key of [...memberships]) {
            const [employeeId, groupId] = key.split(':');
            if (employeeId !== where.employeeId) continue;
            if (where.groupId?.notIn && where.groupId.notIn.includes(groupId))
              continue;
            memberships.delete(key);
            count++;
          }
          return { count };
        }),
      },
      $transaction: jest.fn(async (cb: any) => cb(prisma)),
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

  it('isActive: false деактивирует существующего, пустая ячейка не меняет статус', async () => {
    employees.set('old@example.org', {
      id: 'e-old',
      email: 'old@example.org',
      firstName: 'Старое',
      lastName: 'Имя',
      isActive: true,
      customFields: {},
    });
    const csv = [
      'email,firstName,lastName,isActive',
      'old@example.org,Новое,Имя,false',
      'empty@example.org,Пусто,Значение,',
    ].join('\n');
    const res = await service.importFromBuffer(Buffer.from(csv, 'utf8'), null);
    expect(res.errors).toEqual([]);
    expect(employees.get('old@example.org').isActive).toBe(false);
    expect(employees.get('empty@example.org').isActive).toBeUndefined();
  });

  it('isActive: неверное значение пропускает строку с ошибкой и не меняет БД', async () => {
    employees.set('old@example.org', {
      id: 'e-old',
      email: 'old@example.org',
      firstName: 'Старое',
      lastName: 'Имя',
      isActive: true,
      customFields: {},
    });
    const csv = [
      'email,firstName,lastName,isActive',
      'old@example.org,Новое,Имя,может быть',
      'ok@example.org,Хороший,Сотрудник,да',
    ].join('\n');
    const res = await service.importFromBuffer(Buffer.from(csv, 'utf8'), null);
    expect(res.skipped).toBe(1);
    expect(res.errors).toEqual([
      {
        row: 2,
        email: 'old@example.org',
        reason: 'Некорректное значение isActive: ожидается true/false',
      },
    ]);
    expect(employees.get('old@example.org').firstName).toBe('Старое');
    expect(employees.get('old@example.org').isActive).toBe(true);
    expect(employees.get('ok@example.org').isActive).toBe(true);
  });

  it('syncGroups: true заменяет группы, пустая ячейка при наличии колонки очищает, без колонки — не трогает', async () => {
    employees.set('old@example.org', {
      id: 'e-old',
      email: 'old@example.org',
      firstName: 'Старое',
      lastName: 'Имя',
      customFields: {},
    });
    groups.set('Старая', { id: 'g-old', name: 'Старая' });
    memberships.add('e-old:g-old');

    // без опции по умолчанию только добавляет, старую группу не удаляет
    await service.importFromBuffer(
      Buffer.from(
        'email,firstName,lastName,groupName\nold@example.org,Старое,Имя,Новая',
        'utf8',
      ),
      null,
    );
    const firstGroupId = groups.get('Новая').id;
    expect([...memberships].sort()).toEqual(
      [`e-old:${firstGroupId}`, 'e-old:g-old'].sort(),
    );

    // syncGroups=true с колонкой: старая группа удаляется
    await service.importFromBuffer(
      Buffer.from(
        'email,firstName,lastName,groupName\nold@example.org,Старое,Имя,Новая2',
        'utf8',
      ),
      null,
      { syncGroups: true },
    );
    const secondGroupId = groups.get('Новая2').id;
    expect([...memberships]).toEqual([`e-old:${secondGroupId}`]);

    // пустая ячейка при наличии колонки очищает группы
    await service.importFromBuffer(
      Buffer.from(
        'email,firstName,lastName,groupName\nold@example.org,Старое,Имя,',
        'utf8',
      ),
      null,
      { syncGroups: true },
    );
    expect(memberships.size).toBe(0);

    // колонки групп нет вообще — существующие группы не очищаются
    memberships.add('e-old:g-keep');
    await service.importFromBuffer(
      Buffer.from(
        'email,firstName,lastName\nold@example.org,Старое,Имя',
        'utf8',
      ),
      null,
      { syncGroups: true },
    );
    expect([...memberships]).toEqual(['e-old:g-keep']);
  });
});
