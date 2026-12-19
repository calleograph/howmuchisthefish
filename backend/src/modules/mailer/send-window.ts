import { BadRequestException } from '@nestjs/common';

export interface SendWindow {
  /** 1 = понедельник … 7 = воскресенье */
  days: number[];
  timeFrom: string;
  timeTo: string;
  timezone: string;
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const WEEKDAY_MAP: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

function parseTime(value: string, field: string): [number, number] {
  const match = TIME_RE.exec(value);
  if (!match) {
    throw new BadRequestException(`${field}: время в формате HH:MM`);
  }
  return [Number(match[1]), Number(match[2])];
}

/** Валидирует и нормализует окно рассылки; null/undefined → null (без ограничений). */
export function normalizeSendWindow(input: unknown): SendWindow | null {
  if (input === null || input === undefined) return null;
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequestException('sendWindow: ожидается объект');
  }
  const raw = input as Record<string, unknown>;
  if (!Array.isArray(raw.days) || raw.days.length === 0) {
    throw new BadRequestException(
      'sendWindow.days: укажите хотя бы один день недели',
    );
  }
  const days = [...new Set(raw.days.map((d) => Number(d)))].sort(
    (a, b) => a - b,
  );
  if (days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) {
    throw new BadRequestException(
      'sendWindow.days: дни недели от 1 (пн) до 7 (вс)',
    );
  }
  const timeFrom = String(raw.timeFrom ?? '');
  const timeTo = String(raw.timeTo ?? '');
  const [fromH, fromM] = parseTime(timeFrom, 'sendWindow.timeFrom');
  const [toH, toM] = parseTime(timeTo, 'sendWindow.timeTo');
  if (fromH * 60 + fromM >= toH * 60 + toM) {
    throw new BadRequestException(
      'sendWindow: timeFrom должен быть раньше timeTo',
    );
  }
  const timezone = String(raw.timezone ?? 'UTC');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date());
  } catch {
    throw new BadRequestException(
      `sendWindow.timezone: неизвестный часовой пояс ${timezone}`,
    );
  }
  return { days, timeFrom, timeTo, timezone };
}

/** Попытка нормализовать сохранённое окно; повреждённые данные трактуются как «без окна». */
export function normalizeSendWindowSafe(input: unknown): SendWindow | null {
  try {
    return normalizeSendWindow(input);
  } catch {
    return null;
  }
}

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
}

export function zonedParts(date: Date, timeZone: string): ZonedParts {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  });
  const parts: Record<string, string> = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: WEEKDAY_MAP[parts.weekday] ?? 1,
  };
}

/** Локальное «настенное» время в часовом поясе → UTC-момент (итеративно, с учётом DST). */
export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const targetLocalAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  let guess = targetLocalAsUtc;
  for (let i = 0; i < 4; i++) {
    const p = zonedParts(new Date(guess), timeZone);
    const localAsUtc = Date.UTC(
      p.year,
      p.month - 1,
      p.day,
      p.hour,
      p.minute,
      p.second,
    );
    const offset = localAsUtc - guess;
    const next = targetLocalAsUtc - offset;
    if (next === guess) break;
    guess = next;
  }
  return new Date(guess);
}

export function isInsideWindow(date: Date, window: SendWindow): boolean {
  const p = zonedParts(date, window.timezone);
  if (!window.days.includes(p.weekday)) return false;
  const [fromH, fromM] = parseTime(window.timeFrom, 'timeFrom');
  const [toH, toM] = parseTime(window.timeTo, 'timeTo');
  const minutes = p.hour * 60 + p.minute;
  return minutes >= fromH * 60 + fromM && minutes < toH * 60 + toM;
}

/** Ближайший момент >= date, попадающий в окно (по локальному времени и дням недели). */
export function nextAllowedTime(date: Date, window: SendWindow): Date {
  if (isInsideWindow(date, window)) return date;
  const [fromH, fromM] = parseTime(window.timeFrom, 'timeFrom');
  const [toH, toM] = parseTime(window.timeTo, 'timeTo');
  const base = zonedParts(date, window.timezone);
  for (let offset = 0; offset <= 8; offset++) {
    const civil = new Date(
      Date.UTC(base.year, base.month - 1, base.day + offset),
    );
    const weekday = civil.getUTCDay() === 0 ? 7 : civil.getUTCDay();
    if (!window.days.includes(weekday)) continue;
    const y = civil.getUTCFullYear();
    const m = civil.getUTCMonth() + 1;
    const d = civil.getUTCDate();
    const start = zonedTimeToUtc(y, m, d, fromH, fromM, window.timezone);
    const end = zonedTimeToUtc(y, m, d, toH, toM, window.timezone);
    if (date.getTime() < start.getTime()) return start;
    if (date.getTime() < end.getTime()) return date;
  }
  return date;
}

export interface ScheduleParams {
  count: number;
  startAt: Date;
  ratePerMinute: number;
  window?: SendWindow | null;
}

/**
 * Равномерно распределяет count писем с шагом 60/ratePerMinute секунд,
 * пропуская «тихие часы» и неактивные дни недели (ADR-0011).
 */
export function scheduleSendTimes({
  count,
  startAt,
  ratePerMinute,
  window,
}: ScheduleParams): Date[] {
  if (count <= 0) return [];
  const intervalMs = 60_000 / Math.max(1, ratePerMinute);
  const times: Date[] = [];
  let cursor = startAt.getTime();
  for (let i = 0; i < count; i++) {
    if (i > 0) cursor += intervalMs;
    if (window) cursor = nextAllowedTime(new Date(cursor), window).getTime();
    times.push(new Date(cursor));
  }
  return times;
}
