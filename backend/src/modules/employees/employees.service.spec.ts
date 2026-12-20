import { Test } from '@nestjs/testing';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { EmployeesService } from './employees.service';
import { PrismaService } from '../../prisma/prisma.service';
import { CustomFieldsService } from '../custom-fields/custom-fields.service';

// Регрессия: массовые операции с сотрудниками отсутствовали и в UI, и в API
// (docs/FUNCTIONAL_GAP_MATRIX.md §13, кроме уже существовавшего
// bulkAssignGroup) — эти методы повторяют его $transaction-паттерн.
describe('EmployeesService — массовые операции и экспорт', () => {
  let service: EmployeesService;
  let prisma: any;
  let customFields: any;

  beforeEach(async () => {
    prisma = {
      employee: {
        updateMany: jest.fn().mockResolvedValue({ count: 2 }),
        findMany: jest.fn(),
      },
      employeeHistory: {
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
    };
    customFields = { list: jest.fn().mockResolvedValue([]) };

    const moduleRef = await Test.createTestingModule({
      providers: [
        EmployeesService,
        { provide: PrismaService, useValue: prisma },
        { provide: CustomFieldsService, useValue: customFields },
      ],
    }).compile();
    service = moduleRef.get(EmployeesService);
  });

  describe('bulkDeactivate()', () => {
    it('деактивирует всех переданных сотрудников и пишет историю на каждого', async () => {
      const result = await service.bulkDeactivate(['e1', 'e2'], 'admin-1');

      expect(prisma.employee.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['e1', 'e2'] } },
        data: { isActive: false },
      });
      expect(prisma.employeeHistory.createMany).toHaveBeenCalledWith({
        data: [
          {
            employeeId: 'e1',
            changedBy: 'admin-1',
            changeType: 'deactivated',
            diff: {},
          },
          {
            employeeId: 'e2',
            changedBy: 'admin-1',
            changeType: 'deactivated',
            diff: {},
          },
        ],
      });
      expect(result).toEqual({ deactivated: 2 });
    });
  });

  describe('bulkUpdateFields()', () => {
    it('обновляет department/position у всех переданных сотрудников', async () => {
      await service.bulkUpdateFields(
        ['e1', 'e2'],
        { department: 'IT' },
        'admin-1',
      );

      expect(prisma.employee.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['e1', 'e2'] } },
        data: { department: 'IT' },
      });
    });

    it('валидирует customFields перед массовым обновлением', async () => {
      customFields.list.mockResolvedValue([{ key: 'office', type: 'STRING' }]);

      await expect(
        service.bulkUpdateFields(
          ['e1'],
          { customFields: { office: 123 } },
          'admin-1',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.employee.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('exportCsv()', () => {
    it('формирует CSV с заголовком и экранированием запятых', async () => {
      prisma.employee.findMany.mockResolvedValue([
        {
          email: 'ivan@example.com',
          firstName: 'Иван',
          lastName: 'Петров',
          department: 'IT, Support', // запятая — проверяем экранирование
          position: 'Инженер',
          isActive: true,
        },
      ]);

      const csv = await service.exportCsv();

      expect(csv).toContain(
        'email,firstName,lastName,department,position,isActive',
      );
      expect(csv).toContain('"IT, Support"');
      expect(csv).toContain('ivan@example.com');
    });
  });
});

describe('EmployeesService — ручной CRUD, группы и история', () => {
  let service: EmployeesService;
  let prisma: any;
  let customFields: any;

  beforeEach(async () => {
    prisma = {
      employee: {
        findUnique: jest.fn(),
        create: jest.fn().mockResolvedValue({ id: 'e1' }),
        update: jest.fn().mockResolvedValue({ id: 'e1' }),
      },
      employeeHistory: {
        create: jest.fn().mockResolvedValue({ id: 'h1' }),
      },
      group: {
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    customFields = { list: jest.fn().mockResolvedValue([]) };

    const moduleRef = await Test.createTestingModule({
      providers: [
        EmployeesService,
        { provide: PrismaService, useValue: prisma },
        { provide: CustomFieldsService, useValue: customFields },
      ],
    }).compile();
    service = moduleRef.get(EmployeesService);
  });

  it('create: отклоняет несуществующую группу с 400, не создавая сотрудника', async () => {
    prisma.employee.findUnique.mockResolvedValue(null);
    prisma.group.findMany.mockResolvedValue([]);

    await expect(
      service.create(
        {
          email: 'a@example.com',
          firstName: 'А',
          lastName: 'Б',
          groupIds: ['00000000-0000-4000-8000-000000000001'],
        },
        'admin-1',
      ),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.employee.create).not.toHaveBeenCalled();
  });

  it('create: не пробрасывает groupIds в data и создаёт связи групп', async () => {
    prisma.employee.findUnique.mockResolvedValue(null);
    prisma.group.findMany.mockResolvedValue([{ id: 'g1' }]);

    await service.create(
      {
        email: 'a@example.com',
        firstName: 'А',
        lastName: 'Б',
        groupIds: ['g1'],
      },
      'admin-1',
    );

    const data = prisma.employee.create.mock.calls[0][0].data;
    expect(data.groupIds).toBeUndefined();
    expect(data.groups).toEqual({ create: [{ groupId: 'g1' }] });
    expect(prisma.employeeHistory.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        changeType: 'created',
        diff: expect.objectContaining({ groupIds: ['g1'] }),
      }),
    });
  });

  it('update: смена email на занятый другим сотрудником — 409 Conflict', async () => {
    prisma.employee.findUnique.mockImplementation(
      ({ where }: { where: { id?: string; email?: string } }) =>
        where.id
          ? Promise.resolve({
              id: 'e1',
              email: 'old@example.com',
              isActive: true,
              groups: [],
            })
          : Promise.resolve({ id: 'e2', email: 'taken@example.com' }),
    );

    await expect(
      service.update('e1', { email: 'taken@example.com' }, 'admin-1'),
    ).rejects.toThrow(ConflictException);
    expect(prisma.employee.update).not.toHaveBeenCalled();
  });

  it('update: false→true пишет changeType reactivated, true→false — deactivated', async () => {
    const existing = {
      id: 'e1',
      email: 'old@example.com',
      isActive: false,
      groups: [],
    };
    prisma.employee.findUnique.mockResolvedValue(existing);

    await service.update('e1', { isActive: true }, 'admin-1');
    expect(prisma.employee.update).toHaveBeenCalledWith({
      where: { id: 'e1' },
      data: expect.objectContaining({ isActive: true }),
    });
    expect(prisma.employeeHistory.create).toHaveBeenLastCalledWith({
      data: expect.objectContaining({
        changeType: 'reactivated',
        diff: { isActive: true },
      }),
    });

    prisma.employee.findUnique.mockResolvedValue({
      ...existing,
      isActive: true,
    });
    await service.update('e1', { isActive: false }, 'admin-1');
    expect(prisma.employeeHistory.create).toHaveBeenLastCalledWith({
      data: expect.objectContaining({ changeType: 'deactivated' }),
    });

    await service.update('e1', { firstName: 'Новое' }, 'admin-1');
    expect(prisma.employeeHistory.create).toHaveBeenLastCalledWith({
      data: expect.objectContaining({ changeType: 'updated' }),
    });
  });

  it('update: переданный groupIds заменяет состав групп через deleteMany/create', async () => {
    prisma.employee.findUnique.mockResolvedValue({
      id: 'e1',
      email: 'old@example.com',
      isActive: true,
      groups: [],
    });
    prisma.group.findMany.mockResolvedValue([{ id: 'g2' }]);

    await service.update('e1', { groupIds: ['g2'] }, 'admin-1');

    const data = prisma.employee.update.mock.calls[0][0].data;
    expect(data.groupIds).toBeUndefined();
    expect(data.groups).toEqual({
      deleteMany: {},
      create: [{ groupId: 'g2' }],
    });
  });

  it('update: гонка по уникальному email (P2002) превращается в 409', async () => {
    prisma.employee.findUnique.mockResolvedValue({
      id: 'e1',
      email: 'old@example.com',
      isActive: true,
      groups: [],
    });
    prisma.employee.update.mockRejectedValue({ code: 'P2002' });

    await expect(
      service.update('e1', { email: 'race@example.com' }, 'admin-1'),
    ).rejects.toThrow(ConflictException);
  });
});
