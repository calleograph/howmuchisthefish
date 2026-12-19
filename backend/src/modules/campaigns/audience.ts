import { BadRequestException } from '@nestjs/common';

export interface AudienceRule {
  mode: 'all' | 'selected';
  includedGroupIds: string[];
  includedUserIds: string[];
  excludedGroupIds: string[];
  excludedUserIds: string[];
}

const MAX_AUDIENCE_IDS = 10_000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeIds(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value))
    throw new BadRequestException(`${field}: ожидается массив UUID`);
  const unique = [...new Set(value.map((v) => String(v)))];
  if (unique.some((id) => !UUID_RE.test(id))) {
    throw new BadRequestException(`${field}: содержит некорректный UUID`);
  }
  return unique;
}

/** Валидирует расширенную аудиторию (ADR-0011). */
export function normalizeAudience(input: unknown): AudienceRule {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequestException('audience: ожидается объект');
  }
  const raw = input as Record<string, unknown>;
  const mode = raw.mode;
  if (mode !== 'all' && mode !== 'selected') {
    throw new BadRequestException('audience.mode: допустимо all или selected');
  }
  const rule: AudienceRule = {
    mode,
    includedGroupIds: normalizeIds(
      raw.includedGroupIds,
      'audience.includedGroupIds',
    ),
    includedUserIds: normalizeIds(
      raw.includedUserIds,
      'audience.includedUserIds',
    ),
    excludedGroupIds: normalizeIds(
      raw.excludedGroupIds,
      'audience.excludedGroupIds',
    ),
    excludedUserIds: normalizeIds(
      raw.excludedUserIds,
      'audience.excludedUserIds',
    ),
  };
  const total =
    rule.includedGroupIds.length +
    rule.includedUserIds.length +
    rule.excludedGroupIds.length +
    rule.excludedUserIds.length;
  if (total > MAX_AUDIENCE_IDS) {
    throw new BadRequestException(
      `audience: не более ${MAX_AUDIENCE_IDS} идентификаторов`,
    );
  }
  const conflictUser = rule.includedUserIds.find((id) =>
    rule.excludedUserIds.includes(id),
  );
  if (conflictUser)
    throw new BadRequestException(
      'audience: пользователь не может быть одновременно включён и исключён',
    );
  const conflictGroup = rule.includedGroupIds.find((id) =>
    rule.excludedGroupIds.includes(id),
  );
  if (conflictGroup)
    throw new BadRequestException(
      'audience: группа не может быть одновременно включена и исключена',
    );
  if (
    mode === 'selected' &&
    rule.includedGroupIds.length === 0 &&
    rule.includedUserIds.length === 0
  ) {
    throw new BadRequestException(
      'audience: для режима selected укажите includedGroupIds или includedUserIds',
    );
  }
  return rule;
}
