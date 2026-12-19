import { BadRequestException } from '@nestjs/common';
import {
  isInsideWindow,
  nextAllowedTime,
  normalizeSendWindow,
  scheduleSendTimes,
  zonedParts,
  zonedTimeToUtc,
} from './send-window';

describe('Окна рассылки (send-window)', () => {
  it('normalizeSendWindow валидирует поля и нормализует дни', () => {
    const w = normalizeSendWindow({
      days: [5, 1, 1, 3],
      timeFrom: '09:00',
      timeTo: '18:00',
      timezone: 'Asia/Yekaterinburg',
    });
    expect(w).toEqual({
      days: [1, 3, 5],
      timeFrom: '09:00',
      timeTo: '18:00',
      timezone: 'Asia/Yekaterinburg',
    });
    expect(normalizeSendWindow(null)).toBeNull();
    expect(() =>
      normalizeSendWindow({
        days: [],
        timeFrom: '09:00',
        timeTo: '18:00',
        timezone: 'UTC',
      }),
    ).toThrow(BadRequestException);
    expect(() =>
      normalizeSendWindow({
        days: [8],
        timeFrom: '09:00',
        timeTo: '18:00',
        timezone: 'UTC',
      }),
    ).toThrow(BadRequestException);
    expect(() =>
      normalizeSendWindow({
        days: [1],
        timeFrom: '18:00',
        timeTo: '09:00',
        timezone: 'UTC',
      }),
    ).toThrow(BadRequestException);
    expect(() =>
      normalizeSendWindow({
        days: [1],
        timeFrom: '9:00',
        timeTo: '18:00',
        timezone: 'UTC',
      }),
    ).toThrow(BadRequestException);
    expect(() =>
      normalizeSendWindow({
        days: [1],
        timeFrom: '09:00',
        timeTo: '18:00',
        timezone: 'Mars/Olympus',
      }),
    ).toThrow(BadRequestException);
  });

  it('zonedTimeToUtc корректно переводит локальное время (UTC+5 и UTC-5)', () => {
    // 2026-01-15 09:00 в Екатеринбурге (UTC+5) = 04:00 UTC
    expect(
      zonedTimeToUtc(2026, 1, 15, 9, 0, 'Asia/Yekaterinburg').toISOString(),
    ).toBe('2026-01-15T04:00:00.000Z');
    // 2026-01-15 09:00 в Нью-Йорке (EST, UTC-5) = 14:00 UTC
    expect(
      zonedTimeToUtc(2026, 1, 15, 9, 0, 'America/New_York').toISOString(),
    ).toBe('2026-01-15T14:00:00.000Z');
    // летнее время Нью-Йорка (EDT, UTC-4): 2026-07-15 09:00 = 13:00 UTC
    expect(
      zonedTimeToUtc(2026, 7, 15, 9, 0, 'America/New_York').toISOString(),
    ).toBe('2026-07-15T13:00:00.000Z');
    expect(
      zonedParts(new Date('2026-01-15T04:00:00Z'), 'Asia/Yekaterinburg'),
    ).toEqual(
      expect.objectContaining({
        year: 2026,
        month: 1,
        day: 15,
        hour: 9,
        minute: 0,
        weekday: 4,
      }),
    );
  });

  it('isInsideWindow проверяет дни недели и интервал [from, to)', () => {
    const w = normalizeSendWindow({
      days: [1, 2, 3, 4, 5],
      timeFrom: '09:00',
      timeTo: '18:00',
      timezone: 'Asia/Yekaterinburg',
    })!;
    // Четверг 15.01.2026 12:00 местного (07:00 UTC) — внутри
    expect(isInsideWindow(new Date('2026-01-15T07:00:00Z'), w)).toBe(true);
    // 09:00 ровно — внутри, 18:00 ровно — уже нет
    expect(isInsideWindow(new Date('2026-01-15T04:00:00Z'), w)).toBe(true);
    expect(isInsideWindow(new Date('2026-01-15T13:00:00Z'), w)).toBe(false);
    // Суббота 17.01.2026 12:00 местного — выходной
    expect(isInsideWindow(new Date('2026-01-17T07:00:00Z'), w)).toBe(false);
    expect(isInsideWindow(new Date('2026-01-15T01:00:00Z'), w)).toBe(false);
  });

  it('nextAllowedTime переносит на начало следующего рабочего окна', () => {
    const w = normalizeSendWindow({
      days: [1, 2, 3, 4, 5],
      timeFrom: '09:00',
      timeTo: '18:00',
      timezone: 'Asia/Yekaterinburg',
    })!;
    // Пятница 18:10 местного (13:10 UTC) — уже после окна, перенос на понедельник 09:00 (04:00 UTC)
    const fridayEvening = new Date('2026-01-16T13:10:00Z');
    expect(nextAllowedTime(fridayEvening, w).toISOString()).toBe(
      '2026-01-19T04:00:00.000Z',
    );
    // Внутри окна время не меняется (пятница 17:50 местного)
    const fridayWork = new Date('2026-01-16T12:50:00Z');
    expect(nextAllowedTime(fridayWork, w)).toBe(fridayWork);
    // Утро понедельника 08:00 местного → 09:00 местного
    expect(
      nextAllowedTime(new Date('2026-01-19T03:00:00Z'), w).toISOString(),
    ).toBe('2026-01-19T04:00:00.000Z');
  });

  it('scheduleSendTimes без окна распределяет равномерно по ratePerMinute', () => {
    const start = new Date('2026-01-15T10:00:00Z');
    const times = scheduleSendTimes({
      count: 3,
      startAt: start,
      ratePerMinute: 2,
    });
    expect(times.map((t) => t.toISOString())).toEqual([
      '2026-01-15T10:00:00.000Z',
      '2026-01-15T10:00:30.000Z',
      '2026-01-15T10:01:00.000Z',
    ]);
  });

  it('scheduleSendTimes с окном не ставит письма в нерабочие часы и переносит через выходные', () => {
    const w = normalizeSendWindow({
      days: [1, 2, 3, 4, 5],
      timeFrom: '09:00',
      timeTo: '18:00',
      timezone: 'Asia/Yekaterinburg',
    })!;
    // Пятница 17:59:00 местного = 12:59 UTC, 3 письма с интервалом 1 минута
    const times = scheduleSendTimes({
      count: 3,
      startAt: new Date('2026-01-16T12:59:00Z'),
      ratePerMinute: 1,
      window: w,
    });
    expect(times.map((t) => t.toISOString())).toEqual([
      '2026-01-16T12:59:00.000Z', // пт 17:59 местного
      '2026-01-19T04:00:00.000Z', // пн 09:00 местного (04:00 UTC)
      '2026-01-19T04:01:00.000Z', // пн 09:01 местного
    ]);
    // Если старт в субботу — первое письмо в понедельник 09:00
    const fromWeekend = scheduleSendTimes({
      count: 2,
      startAt: new Date('2026-01-17T10:00:00Z'),
      ratePerMinute: 1,
      window: w,
    });
    expect(fromWeekend.map((t) => t.toISOString())).toEqual([
      '2026-01-19T04:00:00.000Z',
      '2026-01-19T04:01:00.000Z',
    ]);
  });

  it('учитывает переход на летнее время (America/New_York)', () => {
    const w = normalizeSendWindow({
      days: [7],
      timeFrom: '09:00',
      timeTo: '12:00',
      timezone: 'America/New_York',
    })!;
    // Воскресенье 8 марта 2026 — переход на летнее время в 02:00; окно 09:00-12:00 EDT (13:00-16:00 UTC)
    const t = nextAllowedTime(new Date('2026-03-08T10:00:00Z'), w);
    expect(t.toISOString()).toBe('2026-03-08T13:00:00.000Z');
  });
});
