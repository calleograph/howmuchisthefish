import { BadRequestException } from '@nestjs/common';
import { parsePeriodQuery } from './period';

describe('parsePeriodQuery', () => {
  it('date-only: from в начале UTC-суток, to в конце UTC-суток', () => {
    const p = parsePeriodQuery('2026-12-01', '2026-12-30');
    expect(p.from?.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(p.to?.toISOString()).toBe('2026-12-30T23:59:59.999Z');
    expect(p.fromIso).toBe('2026-12-01T00:00:00.000Z');
    expect(p.toIso).toBe('2026-12-30T23:59:59.999Z');
    expect(p.days).toBe(30);
  });

  it('ISO datetime с таймзоной и без неё (UTC)', () => {
    const p = parsePeriodQuery('2026-12-01T10:20:30Z', '2026-12-01T12:20:30');
    expect(p.fromIso).toBe('2026-12-01T10:20:30.000Z');
    expect(p.toIso).toBe('2026-12-01T12:20:30.000Z');
    expect(p.days).toBe(1);

    const offset = parsePeriodQuery('2026-12-01T12:00:00+03:00', undefined);
    expect(offset.fromIso).toBe('2026-12-01T09:00:00.000Z');
    expect(offset.to).toBeNull();
  });

  it('невалидные даты и from > to → 400', () => {
    expect(() => parsePeriodQuery('2026-02-31', undefined)).toThrow(
      BadRequestException,
    );
    expect(() => parsePeriodQuery('not-a-date', undefined)).toThrow(
      BadRequestException,
    );
    expect(() => parsePeriodQuery('2026-13-01', undefined)).toThrow(
      BadRequestException,
    );
    expect(() => parsePeriodQuery('2026-12-02', '2026-12-01')).toThrow(
      BadRequestException,
    );
  });

  it('пустой период без defaultDays → all-time', () => {
    const p = parsePeriodQuery(undefined, '');
    expect(p).toEqual({
      from: null,
      to: null,
      fromIso: null,
      toIso: null,
      days: null,
      previous: null,
    });
  });

  it('defaultDays: [now - days, now] и предшествующий период', () => {
    const now = new Date('2026-12-20T12:00:00.000Z');
    const p = parsePeriodQuery(undefined, undefined, {
      defaultDays: 30,
      now,
    });
    expect(p.toIso).toBe('2026-12-20T12:00:00.000Z');
    expect(p.fromIso).toBe('2026-11-20T12:00:00.000Z');
    expect(p.days).toBe(30);
    expect(p.previous?.to.toISOString()).toBe('2026-11-20T11:59:59.999Z');
    expect(p.previous?.from.toISOString()).toBe('2026-10-21T11:59:59.999Z');
  });

  it('previous равен по длине и смежен текущему периоду', () => {
    const p = parsePeriodQuery('2026-12-01', '2026-12-30');
    expect(p.previous?.to.toISOString()).toBe('2026-11-30T23:59:59.999Z');
    expect(p.previous?.from.toISOString()).toBe('2026-11-01T00:00:00.000Z');
  });

  it('previous только когда заданы оба from и to', () => {
    expect(parsePeriodQuery('2026-12-01', undefined).previous).toBeNull();
    expect(parsePeriodQuery(undefined, '2026-12-01').previous).toBeNull();
  });
});

describe('parsePeriodQuery — защита от повторяющихся query-параметров', () => {
  it('массивы from/to не приводят к 500 и трактуются как отсутствие периода', () => {
    const p = parsePeriodQuery(
      ['2026-01-01', '2026-01-02'] as unknown as string,
      ['2026-01-03'] as unknown as string,
    );
    expect(p.from).toBeNull();
    expect(p.to).toBeNull();
  });
});
