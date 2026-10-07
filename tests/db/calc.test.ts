import { afterAll, describe, expect, it } from 'vitest';
import { one, pool } from '../local/helpers';

afterAll(() => pool.end());

const TZ = 'Asia/Almaty';
const WORKDAYS = '{1,2,3,4,5}';
// 2026-10-07 — среда; 2026-10-10 — суббота. Asia/Almaty = UTC+5.
const late = (started: string, date = '2026-10-07', tol = 10, workdays = WORKDAYS) =>
  one<{ v: number }>(
    `select public.calc_late_minutes($1::timestamptz, $2::date, '08:00'::time, $3::int[], $4, $5) as v`,
    [started, date, workdays, tol, TZ],
  ).then((r) => r.v);

const early = (ended: string, date = '2026-10-07', start = '08:00', end = '17:00', tol = 10) =>
  one<{ v: number }>(
    `select public.calc_early_leave_minutes($1::timestamptz, $2::date, $3::time, $4::time, $5::int[], $6, $7) as v`,
    [ended, date, start, end, WORKDAYS, tol, TZ],
  ).then((r) => r.v);

describe('calc_late_minutes', () => {
  it.each([
    ['2026-10-07T07:55:00+05:00', 0, 'пришёл раньше'],
    ['2026-10-07T08:10:00+05:00', 0, 'ровно на границе допуска — не опоздание'],
    ['2026-10-07T08:10:30+05:00', 10, 'чуть позже допуска — считаем от начала графика'],
    ['2026-10-07T08:25:00+05:00', 25, 'опоздание 25 мин'],
    ['2026-10-07T03:25:00Z', 25, 'тот же момент в UTC'],
  ])('%s → %i (%s)', async (started, expected) => {
    expect(await late(started)).toBe(expected);
  });

  it('выходной по графику — не опоздание', async () => {
    expect(await late('2026-10-10T09:00:00+05:00', '2026-10-10')).toBe(0);
  });

  it('нулевой допуск', async () => {
    expect(await late('2026-10-07T08:01:00+05:00', '2026-10-07', 0)).toBe(1);
  });
});

describe('calc_early_leave_minutes', () => {
  it.each([
    ['2026-10-07T17:05:00+05:00', 0, 'ушёл позже'],
    ['2026-10-07T16:50:00+05:00', 0, 'ровно на границе допуска'],
    ['2026-10-07T16:49:00+05:00', 11, 'чуть раньше допуска'],
    ['2026-10-07T15:00:00+05:00', 120, 'на два часа раньше'],
  ])('%s → %i (%s)', async (ended, expected) => {
    expect(await early(ended)).toBe(expected);
  });

  it('ночной график 20:00–08:00 заканчивается на следующий день', async () => {
    expect(await early('2026-10-08T07:00:00+05:00', '2026-10-07', '20:00', '08:00')).toBe(60);
    expect(await early('2026-10-08T08:00:00+05:00', '2026-10-07', '20:00', '08:00')).toBe(0);
  });
});

describe('calc_worked_minutes', () => {
  it('конец − начало − обед, не меньше нуля', async () => {
    const r = await one<{ a: number; b: number; c: number | null }>(
      `select public.calc_worked_minutes('2026-10-07T08:00:00+05:00', '2026-10-07T17:00:00+05:00', 60) as a,
              public.calc_worked_minutes('2026-10-07T08:00:00+05:00', '2026-10-07T08:20:00+05:00', 60) as b,
              public.calc_worked_minutes('2026-10-07T08:00:00+05:00', null, 0) as c`,
    );
    expect(r).toEqual({ a: 480, b: 0, c: null });
  });
});

describe('calc_face_check_status', () => {
  it.each([
    [1, 0.95, null, 'match'],
    [1, 0.8, null, 'match'],
    [1, 0.79, null, 'mismatch'],
    [0, null, null, 'no_face'],
    [2, 0.9, null, 'multiple_faces'],
    [null, null, 'no_face', 'no_face'],
    [null, null, 'no_reference', 'no_reference'],
    [null, null, 'timeout', 'error'],
  ] as [number | null, number | null, string | null, string][])('faces=%s sim=%s err=%s → %s', async (faces, sim, err, expected) => {
    const r = await one<{ v: string }>(`select public.calc_face_check_status($1, $2, 0.80, $3) as v`, [faces, sim, err]);
    expect(r.v).toBe(expected);
  });
});

describe('calc_face_status', () => {
  // (start, end, start_due, end_due, shift_ended, has_reference) → status
  it.each([
    ['match', null, true, false, false, true, 'ok', 'смена идёт, старт подтверждён'],
    ['match', 'match', true, true, true, true, 'ok', 'обе проверки совпали'],
    ['match', null, true, false, true, true, 'pending', 'смена закрыта, ждём фото конца'],
    ['match', null, true, true, true, true, 'missing', 'фото конца так и не пришло'],
    [null, null, false, false, false, true, 'pending', 'фото старта ещё в пути'],
    [null, null, true, false, false, true, 'missing', 'фото старта не пришло'],
    ['pending', null, true, false, false, true, 'missing', 'загружено, но не сверено в срок'],
    ['match', 'mismatch', true, true, true, true, 'mismatch', 'несовпадение важнее всего'],
    ['no_face', 'mismatch', true, true, true, true, 'mismatch', 'mismatch приоритетнее no_face'],
    ['multiple_faces', null, true, false, false, true, 'no_face', 'несколько лиц = no_face'],
    ['no_reference', null, true, false, false, false, 'no_reference', 'нет эталона'],
    ['error', null, true, false, false, true, 'error', 'сбой сервиса'],
  ] as [string | null, string | null, boolean, boolean, boolean, boolean, string, string][])('%s/%s → %s (%s)', async (s, e, sd, ed, ended, ref, expected) => {
    const r = await one<{ v: string }>(`select public.calc_face_status($1, $2, $3, $4, $5, $6) as v`, [s, e, sd, ed, ended, ref]);
    expect(r.v).toBe(expected);
  });
});
