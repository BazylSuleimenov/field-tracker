import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { TEST_URL } from './db';

export const pool = new pg.Pool({ connectionString: TEST_URL, max: 4 });

// Тестовая точка (Астана) и зоны вокруг неё
export const HOME = { lat: 51.1282, lng: 71.4305 };
// ~500×500 м: 0.00225° широты ≈ 250 м, 0.0036° долготы ≈ 250 м на этой широте
const DLAT = 0.00225;
const DLNG = 0.0036;

export function squareWkt(lat: number, lng: number, dlat = DLAT, dlng = DLNG): string {
  const p = [
    [lng - dlng, lat - dlat],
    [lng + dlng, lat - dlat],
    [lng + dlng, lat + dlat],
    [lng - dlng, lat + dlat],
    [lng - dlng, lat - dlat],
  ];
  return `SRID=4326;POLYGON((${p.map(([x, y]) => `${x} ${y}`).join(',')}))`;
}

/** Точка в метрах к северу от центра. */
export function north(meters: number, base = HOME) {
  return { lat: base.lat + meters / 111_320, lng: base.lng };
}

export async function q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

export async function one<T = any>(sql: string, params: unknown[] = []): Promise<T> {
  const rows = await q<T>(sql, params);
  if (rows.length !== 1) throw new Error(`Ожидалась 1 строка, получено ${rows.length}: ${sql}`);
  return rows[0];
}

/** Выполнить fn от имени пользователя (как PostgREST: роль authenticated + JWT-клеймы). */
export async function asUser<T>(uid: string | null, fn: (c: pg.PoolClient) => Promise<T>, role = 'authenticated'): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify(uid ? { sub: uid, role } : { role }),
    ]);
    await c.query(`set local role ${role}`);
    const result = await fn(c);
    await c.query('commit');
    return result;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export const asAnon = <T>(fn: (c: pg.PoolClient) => Promise<T>) => asUser(null, fn, 'anon');
export const asService = <T>(fn: (c: pg.PoolClient) => Promise<T>) => asUser(null, fn, 'service_role');

/** Вызов RPC, возвращающей jsonb/скаляр, от имени пользователя. */
export async function rpc(uid: string, fn: string, args: Record<string, unknown> = {}): Promise<any> {
  const names = Object.keys(args);
  const sql = `select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`;
  return asUser(uid, async (c) => (await c.query(sql, Object.values(args))).rows[0].r);
}

let tabSeq = Math.floor(Math.random() * 100000);
export function nextTab(): string {
  tabSeq += 1;
  return `T${tabSeq}`;
}

export interface Fixtures {
  scheduleId: string;
  zoneA: string;
  zoneB: string;
}

export async function makeFixtures(): Promise<Fixtures> {
  const sched = await one<{ id: string }>(
    `insert into schedules (name, start_time, end_time, workdays, late_tolerance_min, early_leave_tolerance_min)
     values ('Тест 08–17', '08:00', '17:00', '{1,2,3,4,5}', 10, 10) returning id`,
  );
  const zoneA = await one<{ id: string }>(
    `insert into work_zones (name, area, buffer_m) values ('Зона А', $1::extensions.geography, 100) returning id`,
    [squareWkt(HOME.lat, HOME.lng)],
  );
  const far = north(3500);
  const zoneB = await one<{ id: string }>(
    `insert into work_zones (name, area, buffer_m) values ('Зона Б', $1::extensions.geography, 100) returning id`,
    [squareWkt(far.lat, far.lng)],
  );
  return { scheduleId: sched.id, zoneA: zoneA.id, zoneB: zoneB.id };
}

export interface UserOpts {
  role?: 'worker' | 'supervisor' | 'admin';
  zoneId?: string | null;
  scheduleId?: string | null;
  consents?: boolean;
  createdAt?: string;
}

export async function makeUser(f: Fixtures, opts: UserOpts = {}): Promise<{ id: string; tab: string }> {
  const id = randomUUID();
  const tab = nextTab();
  await q(`insert into auth.users (id, email) values ($1, $2)`, [id, `${tab.toLowerCase()}@test.local`]);
  await q(
    `insert into employees (id, tab_number, full_name, role, zone_id, schedule_id, pd_consent_at, bio_consent_at, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $7, coalesce($8::timestamptz, now()))`,
    [
      id,
      tab,
      `Сотрудник ${tab}`,
      opts.role ?? 'worker',
      opts.zoneId === undefined ? f.zoneA : opts.zoneId,
      opts.scheduleId === undefined ? f.scheduleId : opts.scheduleId,
      opts.consents === false ? null : new Date().toISOString(),
      opts.createdAt ?? null,
    ],
  );
  return { id, tab };
}

/** Сотрудник с привязанным устройством. */
export async function makeWorkerWithDevice(f: Fixtures, opts: UserOpts = {}) {
  const u = await makeUser(f, opts);
  const reg = await rpc(u.id, 'register_device', { p_install_id: `inst-${u.tab}`, p_model: 'Pixel', p_os: '14', p_app_version: '0.1.0' });
  return { ...u, token: reg.device_token as string };
}

export async function startShiftAt(uid: string, token: string, point = HOME, extra: Record<string, unknown> = {}) {
  return rpc(uid, 'start_shift', {
    p_lat: point.lat,
    p_lng: point.lng,
    p_accuracy: 15,
    p_is_mock: false,
    p_device_time: new Date().toISOString(),
    p_device_token: token,
    p_device: {},
    ...extra,
  });
}

export async function putObject(bucket: string, name: string): Promise<void> {
  await q(`insert into storage.objects (bucket_id, name) values ($1, $2) on conflict do nothing`, [bucket, name]);
}

export async function ingest(args: {
  token: string;
  lat?: number | null;
  lon?: number | null;
  ts: string | number;
  accuracy?: number;
  speed?: number;
  batt?: number;
}): Promise<string> {
  return asService(async (c) => {
    const r = await c.query(
      `select public.ingest_point(p_token => $1, p_lat => $2, p_lon => $3, p_timestamp => $4,
         p_accuracy => $5, p_speed_knots => $6, p_batt => $7) as r`,
      [args.token, args.lat ?? null, args.lon ?? null, String(args.ts), args.accuracy ?? 10, args.speed ?? null, args.batt ?? 80],
    );
    return r.rows[0].r as string;
  });
}

export const nowSec = (offsetSec = 0) => Math.floor(Date.now() / 1000) + offsetSec;
