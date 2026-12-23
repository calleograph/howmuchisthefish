import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CustomFieldsService } from '../custom-fields/custom-fields.service';
import { CreateEmployeeDto } from './dto/create-employee.dto';
import { UpdateEmployeeDto } from './dto/update-employee.dto';
import { csvCell } from '../../common/csv';

@Injectable()
export class EmployeesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly customFields: CustomFieldsService,
  ) {}

  // Сверяет переданные customFields со схемой полей (тип/допустимые значения
  // для ENUM) — без этого произвольный JSON в JSONB-колонке быстро превращается
  // в неконтролируемую свалку несовместимых значений под одним ключом.
  private async validateCustomFields(values: Record<string, unknown>) {
    if (Object.keys(values).length === 0) return;
    const defs = await this.customFields.list();
    const defByKey = new Map(defs.map((d) => [d.key, d]));
    for (const [key, value] of Object.entries(values)) {
      const def = defByKey.get(key);
      if (!def) {
        throw new BadRequestException(`Неизвестное доп. поле: ${key}`);
      }
      if (value === null || value === undefined) continue;
      switch (def.type) {
        case 'STRING':
          if (typeof value !== 'string')
            throw new BadRequestException(
              `Поле ${def.label} должно быть строкой`,
            );
          break;
        case 'NUMBER':
          if (typeof value !== 'number')
            throw new BadRequestException(
              `Поле ${def.label} должно быть числом`,
            );
          break;
        case 'BOOLEAN':
          if (typeof value !== 'boolean')
            throw new BadRequestException(
              `Поле ${def.label} должно быть true/false`,
            );
          break;
        case 'ENUM': {
          const options = (def.options as string[] | null) ?? [];
          if (!options.includes(value as string))
            throw new BadRequestException(
              `Поле ${def.label} должно быть одним из: ${options.join(', ')}`,
            );
          break;
        }
      }
    }
  }

  private async expandGroupHierarchy(rootGroupId: string): Promise<string[]> {
    const visited = new Set<string>([rootGroupId]);
    let frontier = [rootGroupId];
    while (frontier.length > 0) {
      const children = await this.prisma.group.findMany({
        where: { parentGroupId: { in: frontier } },
        select: { id: true },
      });
      const next = children.map((c) => c.id).filter((id) => !visited.has(id));
      next.forEach((id) => visited.add(id));
      frontier = next;
    }
    return [...visited];
  }

  private async buildListWhere(params: {
    search?: string;
    groupId?: string;
    isActive?: string | boolean;
    includeSubgroups?: string | boolean;
  }) {
    const { search, groupId, isActive, includeSubgroups } = params;
    const where: any = {};
    if (search) {
      where.OR = [
        { email: { contains: search, mode: 'insensitive' } },
        { firstName: { contains: search, mode: 'insensitive' } },
        { lastName: { contains: search, mode: 'insensitive' } },
      ];
    }
    if (isActive === true || isActive === 'true') where.isActive = true;
    else if (isActive === false || isActive === 'false') where.isActive = false;
    if (groupId) {
      const withSubgroups =
        includeSubgroups !== false && includeSubgroups !== 'false';
      where.groups = withSubgroups
        ? {
            some: {
              groupId: { in: await this.expandGroupHierarchy(groupId) },
            },
          }
        : { some: { groupId } };
    }
    return where;
  }

  async list(params: {
    search?: string;
    groupId?: string;
    isActive?: string | boolean;
    includeSubgroups?: string | boolean;
    page: number;
    pageSize: number;
  }) {
    const { page, pageSize } = params;
    const where = await this.buildListWhere(params);
    const [items, total] = await Promise.all([
      this.prisma.employee.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { lastName: 'asc' },
        include: { groups: { include: { group: true } } },
      }),
      this.prisma.employee.count({ where }),
    ]);
    return { items, total, page, pageSize };
  }

  async get(id: string) {
    const employee = await this.prisma.employee.findUnique({
      where: { id },
      include: { groups: { include: { group: true } } },
    });
    if (!employee) throw new NotFoundException('Сотрудник не найден');
    return employee;
  }

  // Группы при создании/редактировании сотрудника передаются как groupIds:
  // Prisma не знает такого поля, поэтому его нельзя пробрасывать в data —
  // сначала проверяем существование, связь пишем через groups.create/deleteMany.
  private async assertGroupsExist(groupIds: string[]) {
    const unique = [...new Set(groupIds)];
    if (unique.length === 0) return;
    const found = await this.prisma.group.findMany({
      where: { id: { in: unique } },
      select: { id: true },
    });
    const foundIds = new Set(found.map((g) => g.id));
    const missing = unique.filter((id) => !foundIds.has(id));
    if (missing.length > 0) {
      throw new BadRequestException(`Группы не найдены: ${missing.join(', ')}`);
    }
  }

  async create(dto: CreateEmployeeDto, actorUserId: string | null) {
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.employee.findUnique({
      where: { email },
    });
    if (existing)
      throw new ConflictException('Сотрудник с таким email уже существует');
    if (dto.customFields) await this.validateCustomFields(dto.customFields);
    const { groupIds, ...data } = dto;
    data.email = email;
    if (groupIds?.length) await this.assertGroupsExist(groupIds);

    let employee;
    try {
      employee = await this.prisma.employee.create({
        data: {
          ...data,
          customFields: data.customFields as Prisma.InputJsonValue | undefined,
          ...(groupIds?.length
            ? {
                groups: {
                  create: [...new Set(groupIds)].map((groupId) => ({
                    groupId,
                  })),
                },
              }
            : {}),
        },
      });
    } catch (err) {
      // Гонка двух одновременных create с одним email: уникальный индекс → 409.
      if ((err as { code?: string })?.code === 'P2002') {
        throw new ConflictException('Сотрудник с таким email уже существует');
      }
      throw err;
    }
    await this.prisma.employeeHistory.create({
      data: {
        employeeId: employee.id,
        changedBy: actorUserId,
        changeType: 'created',
        diff: { ...dto, email } as Prisma.InputJsonValue,
      },
    });
    return employee;
  }

  async update(id: string, dto: UpdateEmployeeDto, actorUserId: string | null) {
    const existing = await this.get(id);
    const email = dto.email?.trim().toLowerCase();
    if (email && email !== existing.email) {
      const duplicate = await this.prisma.employee.findUnique({
        where: { email },
      });
      if (duplicate && duplicate.id !== id)
        throw new ConflictException('Сотрудник с таким email уже существует');
    }
    if (dto.customFields) await this.validateCustomFields(dto.customFields);
    const { groupIds, ...data } = dto;
    if (email) data.email = email;
    if (groupIds !== undefined) await this.assertGroupsExist(groupIds);

    const changeType =
      dto.isActive !== undefined && dto.isActive !== existing.isActive
        ? dto.isActive
          ? 'reactivated'
          : 'deactivated'
        : 'updated';

    let employee;
    try {
      employee = await this.prisma.employee.update({
        where: { id },
        data: {
          ...data,
          customFields: data.customFields as Prisma.InputJsonValue | undefined,
          ...(groupIds !== undefined
            ? {
                groups: {
                  deleteMany: {},
                  ...(groupIds.length
                    ? {
                        create: [...new Set(groupIds)].map((groupId) => ({
                          groupId,
                        })),
                      }
                    : {}),
                },
              }
            : {}),
        },
      });
    } catch (err) {
      if ((err as { code?: string })?.code === 'P2002') {
        throw new ConflictException('Сотрудник с таким email уже существует');
      }
      throw err;
    }
    await this.prisma.employeeHistory.create({
      data: {
        employeeId: id,
        changedBy: actorUserId,
        changeType,
        diff: { ...dto } as Prisma.InputJsonValue,
      },
    });
    return employee;
  }

  async deactivate(id: string, actorUserId: string | null) {
    await this.get(id);
    const employee = await this.prisma.employee.update({
      where: { id },
      data: { isActive: false },
    });
    await this.prisma.employeeHistory.create({
      data: {
        employeeId: id,
        changedBy: actorUserId,
        changeType: 'deactivated',
        diff: {},
      },
    });
    return employee;
  }

  async bulkAssignGroup(employeeIds: string[], groupId: string) {
    const group = await this.prisma.group.findUnique({
      where: { id: groupId },
    });
    if (!group) throw new NotFoundException('Группа не найдена');

    await this.prisma.$transaction(
      employeeIds.map((employeeId) =>
        this.prisma.employeeGroup.upsert({
          where: { employeeId_groupId: { employeeId, groupId } },
          create: { employeeId, groupId },
          update: {},
        }),
      ),
    );
    return { assigned: employeeIds.length };
  }

  // Массовые операции кроме assign-group отсутствовали и в UI, и в API
  // (docs/FUNCTIONAL_GAP_MATRIX.md §13) — тот же паттерн $transaction, что
  // и bulkAssignGroup выше. Деактивация, не удаление: сотрудник остаётся
  // в истории кампаний (CampaignTarget.employeeId), жёсткое удаление
  // сломало бы отчётность по прошлым рассылкам.
  async bulkDeactivate(employeeIds: string[], actorUserId: string | null) {
    await this.prisma.$transaction([
      this.prisma.employee.updateMany({
        where: { id: { in: employeeIds } },
        data: { isActive: false },
      }),
      this.prisma.employeeHistory.createMany({
        data: employeeIds.map((employeeId) => ({
          employeeId,
          changedBy: actorUserId,
          changeType: 'deactivated',
          diff: {},
        })),
      }),
    ]);
    return { deactivated: employeeIds.length };
  }

  // customFields — произвольный JSON по ключам CustomFieldDef, значения
  // приводятся к строке так же, как при персонализации писем
  // (mailer-queue.service.ts) — тот же тип данных, та же проблема.
  async bulkUpdateFields(
    employeeIds: string[],
    fields: {
      department?: string;
      position?: string;
      customFields?: Record<string, unknown>;
    },
    actorUserId: string | null,
  ) {
    if (fields.customFields)
      await this.validateCustomFields(fields.customFields);
    const data: Prisma.EmployeeUpdateManyMutationInput = {};
    if (fields.department !== undefined) data.department = fields.department;
    if (fields.position !== undefined) data.position = fields.position;
    if (fields.customFields !== undefined) {
      data.customFields = fields.customFields as Prisma.InputJsonValue;
    }

    await this.prisma.$transaction([
      this.prisma.employee.updateMany({
        where: { id: { in: employeeIds } },
        data,
      }),
      this.prisma.employeeHistory.createMany({
        data: employeeIds.map((employeeId) => ({
          employeeId,
          changedBy: actorUserId,
          changeType: 'updated',
          diff: fields as Prisma.InputJsonValue,
        })),
      }),
    ]);
    return { updated: employeeIds.length };
  }

  /** Экспорт сотрудников в CSV — симметрично импорту (csv-import.service.ts). */
  async exportCsv(
    params: {
      search?: string;
      groupId?: string;
      isActive?: string | boolean;
      includeSubgroups?: string | boolean;
    } = {},
  ): Promise<string> {
    const where = await this.buildListWhere(params);
    const [employees, customDefs] = await Promise.all([
      this.prisma.employee.findMany({
        where,
        orderBy: { lastName: 'asc' },
        include: {
          groups: { include: { group: { select: { name: true } } } },
        },
      }),
      this.prisma.customFieldDef.findMany({
        select: { key: true },
        orderBy: { key: 'asc' },
      }),
    ]);
    const baseColumns = [
      'email',
      'firstName',
      'lastName',
      'department',
      'position',
      'groupNames',
      'isActive',
    ];
    const baseSet = new Set(baseColumns);
    const customKeys = customDefs
      .map((d: { key: string }) => d.key)
      .filter((key: string) => !baseSet.has(key));
    const header =
      [...baseColumns, ...customKeys].map(csvCell).join(',') + '\n';
    const rows = employees
      .map((e: any) => {
        const cf =
          e.customFields && typeof e.customFields === 'object'
            ? (e.customFields as Record<string, unknown>)
            : {};
        const groupNames = (e.groups ?? [])
          .map((g: any) => g.group?.name)
          .filter(Boolean)
          .sort()
          .join(';');
        const customValues = customKeys.map((key) => {
          const v = cf[key];
          if (v === null || v === undefined) return '';
          if (typeof v === 'boolean') return v ? 'true' : 'false';
          return typeof v === 'object' ? JSON.stringify(v) : String(v);
        });
        return [
          csvCell(e.email),
          csvCell(e.firstName),
          csvCell(e.lastName),
          csvCell(e.department ?? ''),
          csvCell(e.position ?? ''),
          csvCell(groupNames),
          e.isActive ? 'true' : 'false',
          ...customValues.map(csvCell),
        ].join(',');
      })
      .join('\n');
    return header + (rows ? `${rows}\n` : '');
  }

  async history(employeeId: string) {
    return this.prisma.employeeHistory.findMany({
      where: { employeeId },
      orderBy: { createdAt: 'desc' },
    });
  }
}
