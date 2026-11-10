import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Fixtures, HOME, ingest, makeFixtures, makeWorkerWithDevice, north, nowSec, one, pool, q, rpc, startShiftAt,
} from '../local/helpers';

let f: Fixtures;
beforeAll(async () => {
  f = await makeFixtures();
});
afterAll(() => pool.end());

async function workerOnShift() {
  const w = await makeWorkerWithDevice(f);
  const r = await startShiftAt(w.id, w.token);
  // сдвигаем начало смены на 30 мин назад, чтобы было куда класть точки «из прошлого»
  await q(`update shifts set started_at = now() - interval '30 minutes' where id = $1`, [r.shift.id]);
  return { ...w, shiftId: r.shift.id as string };
}

describe('ingest_point', () => {
  it('точка ложится в смену; скорость из узлов → м/с; last_point_at обновлён', async () => {
    const w = await workerOnShift();
    const ts = nowSec(-60);
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts, speed: 10 })).toBe('accepted');
    const p = await one(`select * from track_points where shift_id = $1`, [w.shiftId]);
    expect(Number(p.speed_mps)).toBeCloseTo(5.14, 2);
    expect(p.in_zone).toBe(true);
    expect(new Date(p.recorded_at).getTime()).toBe(ts * 1000);
    const s = await one(`select last_point_at from shifts where id = $1`, [w.shiftId]);
    expect(new Date(s.last_point_at).getTime()).toBe(ts * 1000);
  });

  it('дубль → duplicate, точка одна', async () => {
    const w = await workerOnShift();
    const ts = nowSec(-120);
    await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts });
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts })).toBe('duplicate');
    expect(await q(`select 1 from track_points where shift_id = $1`, [w.shiftId])).toHaveLength(1);
  });

  it('heartbeat без координат обновляет last_seen_at и не создаёт точку', async () => {
    const w = await workerOnShift();
    await q(`update shifts set last_seen_at = now() - interval '20 minutes' where id = $1`, [w.shiftId]);
    expect(await ingest({ token: w.token, lat: null, lon: null, ts: nowSec() })).toBe('heartbeat');
    const s = await one(`select last_seen_at from shifts where id = $1`, [w.shiftId]);
    expect(Date.now() - new Date(s.last_seen_at).getTime()).toBeLessThan(5000);
    expect(await q(`select 1 from track_points where shift_id = $1`, [w.shiftId])).toHaveLength(0);
  });

  it('миллисекунды и ISO тоже понимаем', async () => {
    const w = await workerOnShift();
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: Date.now() - 200_000 })).toBe('accepted');
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: new Date(Date.now() - 300_000).toISOString() })).toBe('accepted');
  });

  it('мусор → rejected с причиной, без исключения', async () => {
    const w = await workerOnShift();
    expect(await ingest({ token: 'short', lat: 1, lon: 1, ts: nowSec() })).toBe('rejected:bad_token');
    expect(await ingest({ token: 'x'.repeat(48), lat: 1, lon: 1, ts: nowSec() })).toBe('rejected:unknown_token');
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: 'вчера' })).toBe('rejected:bad_timestamp');
    expect(await ingest({ token: w.token, lat: 95, lon: HOME.lng, ts: nowSec() })).toBe('rejected:bad_coords');
    expect(await ingest({ token: w.token, lat: 0, lon: 0, ts: nowSec() })).toBe('rejected:bad_coords');
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: nowSec(3600) })).toBe('rejected:future_timestamp');
    const rej = await q(`select token_suffix, reason, payload from ingest_rejects where token_suffix = right($1, 4)`, [w.token]);
    expect(rej.length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(rej)).not.toContain(w.token); // полный токен не логируем
  });

  it('точка вне окна смены → no_shift', async () => {
    const w = await workerOnShift();
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: nowSec(-3 * 3600) })).toBe('rejected:no_shift');
  });

  it('точка, записанная до конца смены, но пришедшая после, попадает в эту смену', async () => {
    const w = await workerOnShift();
    await rpc(w.id, 'end_shift', { p_shift_id: w.shiftId, p_lat: HOME.lat, p_lng: HOME.lng, p_accuracy: 10, p_is_mock: false });
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: nowSec(-300) })).toBe('accepted');
    const p = await one(`select shift_id from track_points where employee_id = $1`, [w.id]);
    expect(p.shift_id).toBe(w.shiftId);
    // а записанная после конца (+ минута допуска) — уже нет
    await q(`update shifts set ended_at = now() - interval '10 minutes' where id = $1`, [w.shiftId]);
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: nowSec(-60) })).toBe('rejected:no_shift');
  });

  it('часы телефона отстают на 3 мин: первые точки смены попадают в смену', async () => {
    const w = await workerOnShift();
    const s = await one(`select extract(epoch from started_at)::int as t0 from shifts where id = $1`, [w.shiftId]);
    // без учёта расхождения точка за 150 с до начала по часам телефона — вне окна
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: s.t0 - 150 })).toBe('rejected:no_shift');
    await q(`update shifts set clock_skew_s = -180 where id = $1`, [w.shiftId]);
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: s.t0 - 150 })).toBe('accepted');
    // но не дальше, чем 1 мин + расхождение
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: s.t0 - 300 })).toBe('rejected:no_shift');
    const p = await one(`select shift_id from track_points where employee_id = $1`, [w.id]);
    expect(p.shift_id).toBe(w.shiftId);
  });

  it('часы телефона спешат на 3 мин: последние точки закрытой смены попадают в неё', async () => {
    const w = await workerOnShift();
    await rpc(w.id, 'end_shift', { p_shift_id: w.shiftId, p_lat: HOME.lat, p_lng: HOME.lng, p_accuracy: 10, p_is_mock: false });
    await q(`update shifts set ended_at = now() - interval '10 minutes', clock_skew_s = 180 where id = $1`, [w.shiftId]);
    const s = await one(`select extract(epoch from ended_at)::int as t1 from shifts where id = $1`, [w.shiftId]);
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: s.t1 + 150 })).toBe('accepted');
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: s.t1 + 300 })).toBe('rejected:no_shift');
  });

  it('расширение окна ограничено clock_skew_window_max_minutes', async () => {
    const w = await workerOnShift();
    await q(`update shifts set clock_skew_s = -36000 where id = $1`, [w.shiftId]); // 10 ч
    const s = await one(`select extract(epoch from started_at)::int as t0 from shifts where id = $1`, [w.shiftId]);
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: s.t0 - 50 * 60 })).toBe('accepted');
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: s.t0 - 2 * 3600 })).toBe('rejected:no_shift');
  });

  it('две смены подряд: точка уходит в ту, к которой относится по исправленному времени', async () => {
    const w = await workerOnShift();
    await rpc(w.id, 'end_shift', { p_shift_id: w.shiftId, p_lat: HOME.lat, p_lng: HOME.lng, p_accuracy: 10, p_is_mock: false });
    await q(`update shifts set started_at = now() - interval '60 minutes', ended_at = now() - interval '20 minutes',
             clock_skew_s = 180 where id = $1`, [w.shiftId]);
    const second = (await startShiftAt(w.id, w.token)).shift.id as string;
    await q(`update shifts set started_at = now() - interval '19 minutes', clock_skew_s = 180 where id = $1`, [second]);
    // телефон спешит на 3 мин: по серверу точка записана за 30 с до конца первой смены,
    // по часам телефона — уже во второй. Должна попасть в первую.
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: nowSec(-20 * 60 - 30 + 180) })).toBe('accepted');
    // а точка, записанная в середине второй смены, — во вторую
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: nowSec(-10 * 60 + 180) })).toBe('accepted');
    const pts = await q(`select shift_id from track_points where employee_id = $1 order by recorded_at`, [w.id]);
    expect(pts.map((p) => p.shift_id)).toEqual([w.shiftId, second]);
  });

  it('отозванный токен: точка до отзыва принимается, после — нет', async () => {
    const w = await workerOnShift();
    await q(`update devices set revoked_at = now() - interval '5 minutes' where device_token = $1`, [w.token]);
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: nowSec(-600) })).toBe('accepted');
    expect(await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: nowSec(-60) })).toBe('rejected:revoked_token');
  });

  it('скачок 2 км за 30 с → suspicious_jump; обычная ходьба — нет', async () => {
    const w = await workerOnShift();
    const t0 = nowSec(-600);
    await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: t0 });
    const walk = north(40);
    await ingest({ token: w.token, lat: walk.lat, lon: walk.lng, ts: t0 + 30 });
    const jump = north(2040);
    await ingest({ token: w.token, lat: jump.lat, lon: jump.lng, ts: t0 + 60 });
    const ev = await q(`select payload from shift_events where shift_id = $1 and type = 'suspicious_jump'`, [w.shiftId]);
    expect(ev).toHaveLength(1);
    expect(ev[0].payload.speed_kmh).toBeGreaterThan(200);
  });

  it('выход из зоны и возврат → zone_exit и zone_enter по одному разу', async () => {
    const w = await workerOnShift();
    const t0 = nowSec(-1200);
    const out = north(600);
    const pts = [HOME, north(100), out, north(620), north(100), HOME];
    for (let i = 0; i < pts.length; i++) {
      await ingest({ token: w.token, lat: pts[i].lat, lon: pts[i].lng, ts: t0 + i * 60 });
    }
    const ev = await q(`select type from shift_events where shift_id = $1 and type like 'zone_%' order by occurred_at`, [w.shiftId]);
    expect(ev.map((e) => e.type)).toEqual(['zone_exit', 'zone_enter']);
  });
});
