import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asService, asUser, Fixtures, HOME, ingest, makeFixtures, makeUser, makeWorkerWithDevice, nowSec, one, pool, putObject,
  q, rpc, startShiftAt,
} from '../local/helpers';

let f: Fixtures;
let sup: { id: string };
let admin: { id: string };
beforeAll(async () => {
  f = await makeFixtures();
  sup = await makeUser(f, { role: 'supervisor' });
  admin = await makeUser(f, { role: 'admin' });
});
afterAll(() => pool.end());

const asN8n = <T>(sql: string, params: unknown[] = []) =>
  asUser(null, async (c) => (await c.query(sql, params)).rows as T[], 'n8n_service');

/** Смена «из прошлого» напрямую в таблицу (для табеля). */
async function pastShift(emp: string, startLocal: string, endLocal: string | null, extra: Record<string, unknown> = {}) {
  const cols = {
    employee_id: emp, zone_id: f.zoneA, schedule_id: f.scheduleId,
    status: endLocal ? 'closed' : 'active',
    work_date: startLocal.slice(0, 10),
    started_at: `${startLocal}+05:00`,
    ended_at: endLocal ? `${endLocal}+05:00` : null,
    late_minutes: 0, early_leave_minutes: 0,
    worked_minutes: endLocal ? Math.round((Date.parse(`${endLocal}+05:00`) - Date.parse(`${startLocal}+05:00`)) / 60000) : null,
    face_status: 'ok',
    ...extra,
  };
  const keys = Object.keys(cols);
  const row = await one<{ id: string }>(
    `insert into shifts (${keys.join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')}) returning id`,
    Object.values(cols),
  );
  return row.id;
}

describe('timesheet', () => {
  it('коды Я / ОП / РУ+ЛН / Н / пусто в выходной / АЗ и суммы', async () => {
    const w = await makeUser(f, { createdAt: '2026-08-01T00:00:00+05:00' });
    await pastShift(w.id, '2026-09-01T08:00:00', '2026-09-01T17:00:00');
    await pastShift(w.id, '2026-09-02T08:25:00', '2026-09-02T17:00:00', { late_minutes: 25 });
    await pastShift(w.id, '2026-09-03T08:00:00', '2026-09-03T16:30:00', { early_leave_minutes: 30, face_status: 'mismatch' });
    await pastShift(w.id, '2026-09-07T08:00:00', '2026-09-07T12:00:00', { status: 'auto_closed' });

    const rows = await asUser(sup.id, async (c) =>
      (await c.query(`select * from public.timesheet('2026-09-15') where employee_id = $1 order by day`, [w.id])).rows);
    expect(rows).toHaveLength(30);
    const codes = (d: string) => rows.find((r) => fmt(r.day) === d)!.codes;
    expect(codes('2026-09-01')).toEqual(['Я']);
    expect(codes('2026-09-02')).toEqual(['ОП']);
    expect(codes('2026-09-03')).toEqual(['РУ', 'ЛН']);
    expect(codes('2026-09-04')).toEqual(['Н']);
    expect(codes('2026-09-05')).toEqual([]);
    expect(codes('2026-09-07')).toEqual(['АЗ']);
    expect(rows.find((r) => fmt(r.day) === '2026-09-01')!.worked_minutes).toBe(540);
  });

  it('до даты создания сотрудника неявок нет', async () => {
    const w = await makeUser(f, { createdAt: '2026-09-20T00:00:00+05:00' });
    const rows = await asUser(sup.id, async (c) =>
      (await c.query(`select day, codes from public.timesheet('2026-09-01') where employee_id = $1`, [w.id])).rows);
    expect(rows.filter((r) => fmt(r.day) < '2026-09-20').every((r) => r.codes.length === 0)).toBe(true);
    expect(rows.find((r) => fmt(r.day) === '2026-09-21')!.codes).toEqual(['Н']);
  });
});

function fmt(d: Date | string): string {
  if (typeof d === 'string') return d.slice(0, 10);
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

describe('онлайн и трек', () => {
  it('v_last_positions: fresh / stale / no_fix / lost', async () => {
    const mk = async (pointAgoMin: number | null, seenAgoMin: number | null) => {
      const w = await makeWorkerWithDevice(f);
      const r = await startShiftAt(w.id, w.token);
      await q(`update shifts set started_at = now() - interval '60 minutes' where id = $1`, [r.shift.id]);
      if (pointAgoMin !== null) await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: nowSec(-pointAgoMin * 60) });
      await q(
        `update shifts set last_point_at = case when $2::int is null then null else now() - make_interval(mins => $2::int) end,
                           last_seen_at = case when $3::int is null then null else now() - make_interval(mins => $3::int) end
         where id = $1`,
        [r.shift.id, pointAgoMin, seenAgoMin],
      );
      return r.shift.id as string;
    };
    const fresh = await mk(2, 2);
    const stale = await mk(8, 8);
    const noFix = await mk(12, 1);
    const lost = await mk(20, 20);
    const rows = await asUser(sup.id, async (c) =>
      (await c.query(`select shift_id, freshness, lat from v_last_positions where shift_id = any($1)`, [[fresh, stale, noFix, lost]])).rows);
    const by = Object.fromEntries(rows.map((r) => [r.shift_id, r.freshness]));
    expect(by).toEqual({ [fresh]: 'fresh', [stale]: 'stale', [noFix]: 'no_fix', [lost]: 'lost' });
    expect(rows[0].lat).toBeCloseTo(HOME.lat, 4);
  });

  it('get_shift_track и v_shift_overview', async () => {
    const w = await makeWorkerWithDevice(f);
    const r = await startShiftAt(w.id, w.token);
    await q(`update shifts set started_at = now() - interval '30 minutes' where id = $1`, [r.shift.id]);
    await ingest({ token: w.token, lat: HOME.lat, lon: HOME.lng, ts: nowSec(-600) });
    await ingest({ token: w.token, lat: HOME.lat + 0.001, lon: HOME.lng, ts: nowSec(-570) });
    const track = await asUser(sup.id, async (c) => (await c.query(`select * from public.get_shift_track($1)`, [r.shift.id])).rows);
    expect(track).toHaveLength(2);
    expect(track[1].lat).toBeCloseTo(HOME.lat + 0.001, 5);
    const ov = await asUser(sup.id, async (c) => (await c.query(`select * from v_shift_overview where shift_id = $1`, [r.shift.id])).rows[0]);
    expect(ov.zone_name).toBe('Зона А');
    expect(ov.face_status).toBe('no_reference');
    // сотруднику обзор недоступен
    const own = await asUser(w.id, async (c) => (await c.query(`select * from v_shift_overview`)).rows);
    expect(own).toHaveLength(0);
  });

  it('upsert_zone: админ создаёт зону из GeoJSON, кривую геометрию отклоняет', async () => {
    const geo = {
      type: 'Polygon',
      coordinates: [[[71.40, 51.10], [71.41, 51.10], [71.41, 51.11], [71.40, 51.11], [71.40, 51.10]]],
    };
    const ok = await rpc(admin.id, 'upsert_zone', { p_id: null, p_name: 'Новая', p_geojson: geo, p_buffer_m: 50 });
    expect(ok.ok).toBe(true);
    const z = await asUser(admin.id, async (c) => (await c.query(`select geojson, buffer_m from v_zones where id = $1`, [ok.id])).rows[0]);
    expect(z.geojson.type).toBe('Polygon');
    expect(z.buffer_m).toBe(50);
    const bad = await rpc(admin.id, 'upsert_zone', { p_id: null, p_name: 'Кривая', p_geojson: { type: 'Point', coordinates: [71, 51] }, p_buffer_m: 50 });
    expect(bad.error).toBe('BAD_GEOMETRY');
    expect((await rpc(sup.id, 'upsert_zone', { p_id: null, p_name: 'X', p_geojson: geo, p_buffer_m: 50 })).error).toBe('FORBIDDEN');
  });
});

describe('n8n', () => {
  it('n8n_service: только свои функции, таблицы недоступны', async () => {
    await expect(asN8n(`select * from employees`)).rejects.toThrow(/permission denied/);
    await expect(asN8n(`select public.get_my_profile()`)).rejects.toThrow(/permission denied/);
    const r = await asN8n<{ n: number }>(`select public.n8n_detect_events() as n`);
    expect(typeof r[0].n).toBe('number');
  });

  it('detect_events: пропал сигнал, нет GPS, нет фото — по одному разу на эпизод', async () => {
    const lostW = await makeWorkerWithDevice(f);
    const lost = (await startShiftAt(lostW.id, lostW.token)).shift.id;
    await q(`update shifts set started_at = now() - interval '2 hours', last_point_at = now() - interval '20 minutes',
             last_seen_at = now() - interval '20 minutes' where id = $1`, [lost]);

    const noFixW = await makeWorkerWithDevice(f);
    const noFix = (await startShiftAt(noFixW.id, noFixW.token)).shift.id;
    await q(`update shifts set started_at = now() - interval '2 hours', last_point_at = now() - interval '12 minutes',
             last_seen_at = now() - interval '1 minute' where id = $1`, [noFix]);

    await asN8n(`select public.n8n_detect_events()`);
    await asN8n(`select public.n8n_detect_events()`);

    const ev = await q(`select shift_id, type, payload from shift_events where shift_id = any($1) and type in ('signal_lost','no_fix','face_missing')`, [[lost, noFix]]);
    const types = (id: string) => ev.filter((e) => e.shift_id === id).map((e) => e.type).sort();
    expect(types(lost)).toEqual(['face_missing', 'signal_lost']);
    expect(types(noFix)).toEqual(['face_missing', 'no_fix']);
    expect((await one(`select face_status from shifts where id = $1`, [lost])).face_status).toBe('missing');

    // Новый эпизод: первое событие было 40 мин назад, потом пришла точка (25 мин назад), потом снова тишина.
    await q(`update shift_events set occurred_at = now() - interval '40 minutes' where shift_id = $1 and type = 'signal_lost'`, [lost]);
    await q(`update shifts set last_point_at = now() - interval '25 minutes', last_seen_at = now() - interval '25 minutes' where id = $1`, [lost]);
    await asN8n(`select public.n8n_detect_events()`);
    expect(await q(`select 1 from shift_events where shift_id = $1 and type = 'signal_lost'`, [lost])).toHaveLength(2);
  });

  it('pending_alerts + mark_notified', async () => {
    const w = await makeWorkerWithDevice(f);
    const s = (await startShiftAt(w.id, w.token)).shift.id;
    await q(`insert into shift_events (shift_id, employee_id, type) values ($1, $2, 'face_mismatch')`, [s, w.id]);
    const alerts = await asN8n<any>(`select * from public.n8n_pending_alerts(array['face_mismatch'])`);
    const mine = alerts.filter((a) => a.shift_id === s);
    expect(mine).toHaveLength(1);
    expect(mine[0].full_name).toContain('Сотрудник');
    expect(mine[0].zone_name).toBe('Зона А');
    await asN8n(`select public.n8n_mark_notified($1)`, [[mine[0].id]]);
    const again = await asN8n<any>(`select * from public.n8n_pending_alerts(array['face_mismatch'])`);
    expect(again.filter((a) => a.shift_id === s)).toHaveLength(0);
  });

  it('auto_close: забытая смена закрывается временем последней точки', async () => {
    const w = await makeWorkerWithDevice(f);
    const s = (await startShiftAt(w.id, w.token)).shift.id;
    await q(`update shifts set started_at = now() - interval '15 hours', last_point_at = now() - interval '10 hours' where id = $1`, [s]);
    const closed = await asN8n<any>(`select * from public.n8n_auto_close_shifts()`);
    expect(closed.map((c) => c.shift_id)).toContain(s);
    const row = await one(`select status, worked_minutes, ended_at, last_point_at from shifts where id = $1`, [s]);
    expect(row.status).toBe('auto_closed');
    expect(new Date(row.ended_at).getTime()).toBe(new Date(row.last_point_at).getTime());
    expect(row.worked_minutes).toBe(300);
    expect(await q(`select 1 from shift_events where shift_id = $1 and type = 'auto_closed'`, [s])).toHaveLength(1);
  });

  it('daily_digest: разделы собираются за дату', async () => {
    const w = await makeUser(f, { createdAt: '2026-08-01T00:00:00+05:00' });
    await pastShift(w.id, '2026-09-08T08:40:00', '2026-09-08T17:00:00', { late_minutes: 40, face_status: 'missing' });
    const d = await asN8n<any>(`select public.n8n_daily_digest('2026-09-08') as d`);
    const digest = d[0].d;
    expect(digest.late.some((x: any) => x.tab_number === w.tab && x.minutes === 40)).toBe(true);
    expect(digest.face_not_confirmed.some((x: any) => x.tab_number === w.tab)).toBe(true);
    expect(Array.isArray(digest.absent)).toBe(true);
  });

  it('expired_selfie_paths: только старше срока хранения', async () => {
    await putObject('selfies', 'old/old_start_1.jpg');
    await q(`update storage.objects set created_at = now() - interval '100 days' where name = 'old/old_start_1.jpg'`);
    await putObject('selfies', 'new/new_start_1.jpg');
    const paths = await asService(async (c) => (await c.query(`select * from public.expired_selfie_paths(100) as p`)).rows.map((r) => r.p));
    expect(paths).toContain('old/old_start_1.jpg');
    expect(paths).not.toContain('new/new_start_1.jpg');
  });
});
