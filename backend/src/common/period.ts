import { BadRequestException } from '@nestjs/common';

export interface ParsedPeriod {
  from: Date | null;
  to: Date | null;
  fromIso: string | null;
  toIso: string | null;
  days: number | null;
  previous: { from: Date; to: Date } | null;
}

export const PERIOD_DAY_MS = 86_400_000;

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?$/;

function isValidDateParts(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const probe = new Date(Date.UTC(y, m - 1, d));
  return (
    probe.getUTCFullYear() === y &&
    probe.getUTCMonth() === m - 1 &&
    probe.getUTCDate() === d
  );
}

function parseBound(raw: string, bound: 'from' | 'to'): Date {
  const s = raw.trim();
  const dateOnly = DATE_ONLY_RE.exec(s);
  if (dateOnly) {
    const y = Number(dateOnly[1]);
    const m = Number(dateOnly[2]);
    const d = Number(dateOnly[3]);
    if (!isValidDateParts(y, m, d)) {
      throw new BadRequestException(
        `Некорректная дата периода (${bound}): ${raw}`,
      );
    }
    const suffix = bound === 'from' ? 'T00:00:00.000Z' : 'T23:59:59.999Z';
    return new Date(`${s}${suffix}`);
  }
  const dt = DATETIME_RE.exec(s);
  if (!dt) {
    throw new BadRequestException(
      `Некорректная дата периода (${bound}): ${raw}`,
    );
  }
  const y = Number(dt[1]);
  const m = Number(dt[2]);
  const d = Number(dt[3]);
  const hh = Number(dt[4]);
  const mm = Number(dt[5]);
  const ss = dt[6] !== undefined ? Number(dt[6]) : 0;
  if (!isValidDateParts(y, m, d) || hh > 23 || mm > 59 || ss > 59) {
    throw new BadRequestException(
      `Некорректная дата периода (${bound}): ${raw}`,
    );
  }
  // ISO datetime без таймзоны трактуем как UTC, чтобы не зависеть от TZ сервера.
  const normalized = dt[8] ? s : `${s}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestException(
      `Некорректная дата периода (${bound}): ${raw}`,
    );
  }
  return date;
}

/**
 * Единый разбор периода `from/to` для аналитики и отчётов.
 * - date-only from → 00:00:00.000Z, to → 23:59:59.999Z (UTC);
 * - невалидные даты и from > to → 400;
 * - пустой период: при defaultDays — [now-defaultDays, now], иначе all-time;
 * - previous — равный по длине смежный предшествующий период (включительно).
 */
export function parsePeriodQuery(
  fromRaw?: string | null,
  toRaw?: string | null,
  opts: { defaultDays?: number | null; now?: Date } = {},
): ParsedPeriod {
  // Повторяющийся query-параметр Express отдаёт массивом — не роняем 500.
  const fromStr =
    typeof fromRaw === 'string' ? fromRaw.trim() || undefined : undefined;
  const toStr =
    typeof toRaw === 'string' ? toRaw.trim() || undefined : undefined;

  let from: Date | null = null;
  let to: Date | null = null;

  if (!fromStr && !toStr) {
    const defaultDays = opts.defaultDays;
    if (defaultDays != null && defaultDays > 0) {
      const now = opts.now ?? new Date();
      to = new Date(now.getTime());
      from = new Date(now.getTime() - defaultDays * PERIOD_DAY_MS);
    }
  } else {
    if (fromStr) from = parseBound(fromStr, 'from');
    if (toStr) to = parseBound(toStr, 'to');
  }

  if (from && to && from.getTime() > to.getTime()) {
    throw new BadRequestException('Дата начала периода позже даты окончания');
  }

  const days =
    from && to
      ? Math.max(1, Math.ceil((to.getTime() - from.getTime()) / PERIOD_DAY_MS))
      : null;

  let previous: { from: Date; to: Date } | null = null;
  if (from && to) {
    const length = to.getTime() - from.getTime();
    const prevTo = new Date(from.getTime() - 1);
    const prevFrom = new Date(prevTo.getTime() - length);
    previous = { from: prevFrom, to: prevTo };
  }

  return {
    from,
    to,
    fromIso: from ? from.toISOString() : null,
    toIso: to ? to.toISOString() : null,
    days,
    previous,
  };
}
