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

type PreparedRow = {
  baseData: {
    email: string;
    firstName: string;
    lastName: string;
    department: string | null;
    position: string | null;
  };
  isActive?: boolean;
  parsedCustom: Record<string, unknown>;
  groupNames: string[];
};

const IMPORT_BATCH_SIZE = 500;

// Пакетное обновление разных значений одним SQL-запросом ($1 — JSON-параметр, без
// интерполяции значений). isActive = NULL означает «ячейка пустая — не менять статус».
const BATCH_UPDATE_EMPLOYEES_SQL = `
UPDATE "employees" AS e
SET "firstName" = v."firstName",
    "lastName" = v."lastName",
    department = v.department,
    position = v.position,
    "customFields" = v."customFields"::jsonb,
    "isActive" = COALESCE(v."isActive"::boolean, e."isActive"),
    "updatedAt" = NOW()
FROM jsonb_to_recordset($1::jsonb) AS v(
  "email" text,
  "firstName" text,
  "lastName" text,
  "department" text,
  "position" text,
  "customFields" text,
  "isActive" text
)
WHERE e.email = v.email
`;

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
    const validRows: PreparedRow[] = [];
    const hasGroupColumn =
      headers.includes('groupName') || headers.includes('groupNames');
    const shouldSyncGroups = syncGroups && hasGroupColumn;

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
      validRows.push({
        baseData: {
          email,
          firstName: row.firstName.trim(),
          lastName: row.lastName.trim(),
          department: row.department?.trim() || null,
          position: row.position?.trim() || null,
        },
        isActive,
        parsedCustom,
        groupNames,
      });
    }

    // Батчирование: одна транзакция и пакетные запросы на пачку из 500 строк вместо
    // транзакции + findUnique + upsert групп + history.create на каждую строку.
    for (let start = 0; start < validRows.length; start += IMPORT_BATCH_SIZE) {
      const batch = validRows.slice(start, start + IMPORT_BATCH_SIZE);
      const emails = batch.map((r) => r.baseData.email);
      const groupNamesInBatch = [
        ...new Set(batch.flatMap((r) => r.groupNames)),
      ];

      const batchStats = await this.prisma.$transaction(
        async (tx: any) => {
          const existingRows = await tx.employee.findMany({
            where: { email: { in: emails } },
          });
          const existingByEmail = new Map<string, any>(
            existingRows.map((e: any) => [e.email, e]),
          );

          const groupIdByName = new Map<string, string>();
          let groupsCreated = 0;
          if (groupNamesInBatch.length > 0) {
            let groups = await tx.group.findMany({
              where: { name: { in: groupNamesInBatch } },
            });
            const knownNames = new Set(groups.map((g: any) => g.name));
            const missingNames = groupNamesInBatch.filter(
              (n) => !knownNames.has(n),
            );
            if (missingNames.length > 0) {
              const createdGroups = await tx.group.createMany({
                data: missingNames.map((name) => ({ name, source: 'csv' })),
                skipDuplicates: true,
              });
              groupsCreated = createdGroups.count;
              groups = await tx.group.findMany({
                where: { name: { in: groupNamesInBatch } },
              });
            }
            for (const g of groups) groupIdByName.set(g.name, g.id);
          }

          const dataByEmail = new Map<string, any>();
          const updatePayload: Array<Record<string, string | null>> = [];
          for (const item of batch) {
            const email = item.baseData.email;
            const existing = existingByEmail.get(email);
            const existingCustom =
              existing &&
              existing.customFields &&
              typeof existing.customFields === 'object'
                ? (existing.customFields as Record<string, unknown>)
                : {};
            const customFields = { ...existingCustom, ...item.parsedCustom };
            dataByEmail.set(email, {
              ...item.baseData,
              ...(item.isActive !== undefined
                ? { isActive: item.isActive }
                : {}),
              customFields,
            });
            if (existing) {
              updatePayload.push({
                email,
                firstName: item.baseData.firstName,
                lastName: item.baseData.lastName,
                department: item.baseData.department,
                position: item.baseData.position,
                customFields: JSON.stringify(customFields),
                isActive:
                  item.isActive !== undefined ? String(item.isActive) : null,
              });
            }
          }

          const createData = batch
            .filter((i) => !existingByEmail.has(i.baseData.email))
            .map((i) => dataByEmail.get(i.baseData.email));

          const employeeIdByEmail = new Map<string, string>();
          if (createData.length > 0) {
            const createdRows = await tx.employee.createManyAndReturn({
              data: createData,
            });
            for (const e of createdRows) employeeIdByEmail.set(e.email, e.id);
          }
          if (updatePayload.length > 0) {
            await tx.$executeRawUnsafe(
              BATCH_UPDATE_EMPLOYEES_SQL,
              JSON.stringify(updatePayload),
            );
            for (const row of updatePayload) {
              employeeIdByEmail.set(
                row.email!,
                existingByEmail.get(row.email!)!.id,
              );
            }
          }

          await tx.employeeHistory.createMany({
            data: batch.map((item) => ({
              employeeId: employeeIdByEmail.get(item.baseData.email)!,
              changedBy: actorUserId,
              changeType: 'imported',
              diff: dataByEmail.get(item.baseData.email),
            })),
          });

          const pairs = new Map<
            string,
            { employeeId: string; groupId: string }
          >();
          for (const item of batch) {
            const employeeId = employeeIdByEmail.get(item.baseData.email)!;
            for (const name of item.groupNames) {
              const groupId = groupIdByName.get(name);
              if (groupId) {
                pairs.set(`${employeeId}:${groupId}`, { employeeId, groupId });
              }
            }
          }
          if (pairs.size > 0) {
            await tx.employeeGroup.createMany({
              data: [...pairs.values()],
              skipDuplicates: true,
            });
          }

          if (shouldSyncGroups) {
            const byKept = new Map<
              string,
              { employeeIds: string[]; keptGroupIds: string[] }
            >();
            for (const item of batch) {
              const keptGroupIds = item.groupNames
                .map((n) => groupIdByName.get(n))
                .filter((id): id is string => Boolean(id));
              const key = [...keptGroupIds].sort().join(' ');
              const entry = byKept.get(key) ?? {
                employeeIds: [],
                keptGroupIds,
              };
              entry.employeeIds.push(
                employeeIdByEmail.get(item.baseData.email)!,
              );
              byKept.set(key, entry);
            }
            for (const { employeeIds, keptGroupIds } of byKept.values()) {
              await tx.employeeGroup.deleteMany({
                where: {
                  employeeId: { in: employeeIds },
                  ...(keptGroupIds.length
                    ? { groupId: { notIn: keptGroupIds } }
                    : {}),
                },
              });
            }
          }

          return {
            created: createData.length,
            updated: updatePayload.length,
            groupsCreated,
            groupsAssigned: batch.reduce(
              (sum, item) => sum + item.groupNames.length,
              0,
            ),
          };
        },
        { timeout: 60_000 },
      );

      result.created += batchStats.created;
      result.updated += batchStats.updated;
      result.groupsCreated += batchStats.groupsCreated;
      result.groupsAssigned += batchStats.groupsAssigned;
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
