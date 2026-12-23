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
        findMany: jest.fn(async ({ where }: any) => {
          const inList = where?.email?.in as string[] | undefined;
          return [...employees.values()].filter(
            (e) => !inList || inList.includes(e.email),
          );
        }),
        createManyAndReturn: jest.fn(async ({ data }: any) =>
          data.map((d: any) => {
            const e = { id: `e${++seq}`, ...d };
            employees.set(d.email, e);
            return e;
          }),
        ),
        update: jest.fn(async ({ where, data }: any) => {
          const e = { ...employees.get(where.email), ...data };
          employees.set(where.email, e);
          return e;
        }),
      },
      employeeHistory: {
        createMany: jest.fn(async ({ data }: any) => {
          for (const d of data) history.push(d);
          return { count: data.length };
        }),
      },
      group: {
        findMany: jest.fn(async ({ where }: any) => {
          const inList = where?.name?.in as string[] | undefined;
          return [...groups.values()].filter(
            (g) => !inList || inList.includes(g.name),
          );
        }),
        createMany: jest.fn(async ({ data }: any) => {
          let count = 0;
          for (const d of data) {
            if (!groups.has(d.name)) {
              const g = { id: `g${++seq}`, ...d };
              groups.set(d.name, g);
              count++;
            }
          }
          return { count };
        }),
      },
      employeeGroup: {
        createMany: jest.fn(async ({ data }: any) => {
          let count = 0;
          for (const d of data) {
            const key = `${d.employeeId}:${d.groupId}`;
            if (!memberships.has(key)) {
              memberships.add(key);
              count++;
            }
          }
          return { count };
        }),
        deleteMany: jest.fn(async ({ where }: any) => {
          let count = 0;
          const ids: string[] | undefined = Array.isArray(where.employeeId?.in)
            ? where.employeeId.in
            : undefined;
          for (const key of [...memberships]) {
            const [employeeId, groupId] = key.split(':');
            if (
              ids ? !ids.includes(employeeId) : employeeId !== where.employeeId
            )
              continue;
            if (where.groupId?.notIn && where.groupId.notIn.includes(groupId))
              continue;
            memberships.delete(key);
            count++;
          }
          return { count };
        }),
      },
      $executeRawUnsafe: jest.fn(async (_sql: string, json: string) => {
        const rows = JSON.parse(json) as Array<Record<string, string | null>>;
        for (const r of rows) {
          const cur = employees.get(r.email);
          if (!cur) continue;
          cur.firstName = r.firstName;
          cur.lastName = r.lastName;
          cur.department = r.department;
          cur.position = r.position;
          cur.customFields = JSON.parse(r.customFields!);
          if (r.isActive !== null) cur.isActive = r.isActive === 'true';
        }
        return rows.length;
      }),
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

  it('батчирует большой импорт: одна транзакция на 500 строк и пакетные запросы вместо per-row', async () => {
    const header = 'email,firstName,lastName,groupName';
    const rows = Array.from(
      { length: 1200 },
      (_, i) => `user${i}@example.org,Имя${i},Фамилия${i},Группа${i % 3};Общая`,
    );
    const res = await service.importFromBuffer(
      Buffer.from([header, ...rows].join('\n'), 'utf8'),
      'admin-1',
    );
    expect(res.errors).toEqual([]);
    expect(res.created).toBe(1200);
    expect(res.groupsCreated).toBe(4);
    expect(res.groupsAssigned).toBe(2400);
    expect(history).toHaveLength(1200);
    expect(memberships.size).toBe(1200 * 2);
    expect(prisma.$transaction).toHaveBeenCalledTimes(3); // 500 + 500 + 200
    expect(prisma.employee.createManyAndReturn).toHaveBeenCalledTimes(3);
    expect(prisma.employeeGroup.createMany).toHaveBeenCalledTimes(3);
  });
});
