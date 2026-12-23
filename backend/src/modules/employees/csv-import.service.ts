import { Injectable } from '@nestjs/common';
import { parse } from 'csv-parse/sync';
import { PrismaService } from '../../prisma/prisma.service';

export interface CsvImportRowError {
  row: number;
  email?: string;
  reason: string;
}

export interface CsvImportResult {
  totalRows: number;
  created: number;
  updated: number;
  skipped: number;
  groupsCreated: number;
  groupsAssigned: number;
  errors: CsvImportRowError[];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const REQUIRED_COLUMNS = ['email', 'firstName', 'lastName'];
const STANDARD_COLUMNS = new Set([
  'email',
  'firstName',
  'lastName',
  'department',
  'position',
  'groupName',
  'groupNames',
  'isActive',
]);
const MAX_ROWS = 20_000; // shortcut: защита от случайной загрузки гигантского файла, поднять при реальной потребности

type CustomFieldDef = {
  key: string;
  type: 'STRING' | 'NUMBER' | 'BOOLEAN' | 'ENUM';
  options: unknown;
};

@Injectable()
export class CsvImportService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Импортирует сотрудников из CSV (ADR-0011). Колонки: email, firstName, lastName
   * (обязательные), department, position, groupName (несколько групп через `;`),
   * а также колонки, совпадающие с ключами дополнительных полей (CustomFieldDef) —
   * значения валидируются по типу поля. Невалидные строки не прерывают импорт.
   */
  async importFromBuffer(
    buffer: Buffer,
    actorUserId: string | null,
    opts: { syncGroups?: boolean } = {},
  ): Promise<CsvImportResult> {
    const syncGroups = opts.syncGroups === true;
    const result: CsvImportResult = {
      totalRows: 0,
      created: 0,
      updated: 0,
      skipped: 0,
      groupsCreated: 0,
      groupsAssigned: 0,
      errors: [],
    };

    let records: Record<string, string>[];
    try {
      records = parse(buffer, {
        columns: true,
        skip_empty_lines: true,
        trim: true,
        bom: true,
      });
    } catch (e: any) {
      result.errors.push({
        row: 0,
        reason: `Не удалось разобрать CSV: ${e.message}`,
      });
      return result;
    }

    if (records.length === 0) {
      result.errors.push({
        row: 0,
        reason: 'Файл пуст или не содержит строк данных',
      });
      return result;
    }
    if (records.length > MAX_ROWS) {
      result.errors.push({
        row: 0,
        reason: `Файл содержит более ${MAX_ROWS} строк — импортируйте частями`,
      });
      return result;
    }

    const headers = Object.keys(records[0]);
    const missingColumns = REQUIRED_COLUMNS.filter((c) => !headers.includes(c));
    if (missingColumns.length > 0) {
      result.errors.push({
        row: 0,
        reason: `Отсутствуют обязательные колонки: ${missingColumns.join(', ')}`,
      });
      return result;
    }

    const defs =
      (await this.prisma.customFieldDef.findMany()) as CustomFieldDef[];
    const defByKey = new Map(defs.map((d) => [d.key, d]));
    const customHeaders = headers.filter(
      (h) => !STANDARD_COLUMNS.has(h) && defByKey.has(h),
    );

    result.totalRows = records.length;
    const seenEmails = new Set<string>();

    for (let i = 0; i < records.length; i++) {
      const rowNum = i + 2; // +1 заголовок, +1 для человекочитаемой нумерации с 1
      const row = records[i];
      const email = row.email?.trim().toLowerCase();

      if (!email || !EMAIL_RE.test(email)) {
        result.errors.push({
          row: rowNum,
          email,
          reason: 'Некорректный или пустой email',
        });
        result.skipped++;
        continue;
      }
      if (seenEmails.has(email)) {
        result.errors.push({
          row: rowNum,
          email,
          reason: 'Дублирующийся email в самом файле',
        });
        result.skipped++;
        continue;
      }
      if (!row.firstName?.trim() || !row.lastName?.trim()) {
        result.errors.push({
          row: rowNum,
          email,
          reason: 'Пустое имя или фамилия',
        });
        result.skipped++;
        continue;
      }

      let isActive: boolean | undefined;
      if (headers.includes('isActive')) {
        const rawActive = row.isActive?.trim() ?? '';
        if (rawActive !== '') {
          const normalized = rawActive.toLowerCase();
          if (['true', '1', 'да', 'yes'].includes(normalized)) {
            isActive = true;
          } else if (['false', '0', 'нет', 'no'].includes(normalized)) {
            isActive = false;
          } else {
            result.errors.push({
              row: rowNum,
              email,
              reason: 'Некорректное значение isActive: ожидается true/false',
            });
            result.skipped++;
            continue;
          }
        }
      }

      // Дополнительные поля: валидация по типу из CustomFieldDef.
      const parsedCustom: Record<string, unknown> = {};
      let customError: string | null = null;
      for (const key of customHeaders) {
        const rawValue = row[key]?.trim() ?? '';
        if (rawValue === '') continue;
        const def = defByKey.get(key)!;
        const parsed = parseCustomValue(def, rawValue);
        if (parsed.error) {
          customError = `Поле «${key}»: ${parsed.error}`;
          break;
        }
        parsedCustom[key] = parsed.value;
      }
      if (customError) {
        result.errors.push({ row: rowNum, email, reason: customError });
        result.skipped++;
        continue;
      }

      // Группы: groupName/groupNames, несколько значений через `;` или `|`.
      const groupRaw = (row.groupName || row.groupNames || '').trim();
      const groupNames = [
        ...new Set(
          groupRaw
            .split(/[;|]/)
            .map((g) => g.trim())
            .filter(Boolean),
        ),
      ];
      if (groupNames.some((g) => g.length > 200)) {
        result.errors.push({
          row: rowNum,
          email,
          reason: 'Название группы длиннее 200 символов',
        });
        result.skipped++;
        continue;
      }

      seenEmails.add(email);
      const baseData = {
        email,
        firstName: row.firstName.trim(),
        lastName: row.lastName.trim(),
        department: row.department?.trim() || null,
        position: row.position?.trim() || null,
      };

      const existing = await this.prisma.employee.findUnique({
        where: { email },
      });
      const existingCustom =
        existing &&
        existing.customFields &&
        typeof existing.customFields === 'object'
          ? (existing.customFields as Record<string, unknown>)
          : {};
      const customFields = { ...existingCustom, ...parsedCustom };
      const data = {
        ...baseData,
        ...(isActive !== undefined ? { isActive } : {}),
        customFields: customFields as never,
      };
      const hasGroupColumn =
        headers.includes('groupName') || headers.includes('groupNames');
      const shouldSyncGroups = syncGroups && hasGroupColumn;

      let rowGroupsCreated = 0;
      let rowGroupsAssigned = 0;
      await this.prisma.$transaction(async (tx: any) => {
        let employeeId: string;
        if (existing) {
          await tx.employee.update({ where: { email }, data });
          await tx.employeeHistory.create({
            data: {
              employeeId: existing.id,
              changedBy: actorUserId,
              changeType: 'imported',
              diff: data,
            },
          });
          employeeId = existing.id;
          result.updated++;
        } else {
          const created = await tx.employee.create({ data });
          await tx.employeeHistory.create({
            data: {
              employeeId: created.id,
              changedBy: actorUserId,
              changeType: 'imported',
              diff: data,
            },
          });
          employeeId = created.id;
          result.created++;
        }

        const keptGroupIds: string[] = [];
        for (const groupName of groupNames) {
          let group = await tx.group.findUnique({
            where: { name: groupName },
          });
          if (!group) {
            group = await tx.group.create({
              data: { name: groupName, source: 'csv' },
            });
            rowGroupsCreated++;
          }
          keptGroupIds.push(group.id);
          await tx.employeeGroup.upsert({
            where: { employeeId_groupId: { employeeId, groupId: group.id } },
            create: { employeeId, groupId: group.id },
            update: {},
          });
          rowGroupsAssigned++;
        }
        if (shouldSyncGroups) {
          await tx.employeeGroup.deleteMany({
            where: {
              employeeId,
              ...(keptGroupIds.length
                ? { groupId: { notIn: keptGroupIds } }
                : {}),
            },
          });
        }
      });
      result.groupsCreated += rowGroupsCreated;
      result.groupsAssigned += rowGroupsAssigned;
    }

    return result;
  }
}

function parseCustomValue(
  def: CustomFieldDef,
  rawValue: string,
): { value?: unknown; error?: string } {
  switch (def.type) {
    case 'NUMBER': {
      const num = Number(rawValue.replace(',', '.'));
      if (!Number.isFinite(num)) return { error: 'ожидается число' };
      return { value: num };
    }
    case 'BOOLEAN': {
      const v = rawValue.toLowerCase();
      if (['true', '1', 'да', 'yes'].includes(v)) return { value: true };
      if (['false', '0', 'нет', 'no'].includes(v)) return { value: false };
      return { error: 'ожидается да/нет (true/false)' };
    }
    case 'ENUM': {
      const options = Array.isArray(def.options) ? def.options.map(String) : [];
      if (options.length > 0 && !options.includes(rawValue)) {
        return { error: `допустимые значения: ${options.join(', ')}` };
      }
      return { value: rawValue };
    }
    default:
      return { value: rawValue };
  }
}
