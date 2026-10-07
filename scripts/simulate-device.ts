// Симулятор телефона: шлёт точки GPX в ingest ровно как Traccar SDK
// (POST form-urlencoded: id, lat, lon, timestamp в секундах, speed в узлах, accuracy, batt, charge).
//
// Полный сценарий в облаке (вход → устройство → старт смены → трек → конец):
//   npx tsx scripts/simulate-device.ts --gpx tests/fixtures/gpx/walk-with-exit.gpx --login 1001:123456 --consent --end
// Только трек в уже начатую смену:
//   npx tsx scripts/simulate-device.ts --gpx ... --token <device_token>
// Без облака, напрямую в локальную БД:
//   npx tsx scripts/simulate-device.ts --gpx ... --token <device_token> --local
//
// Опции: --every <сек> пауза между точками (по умолчанию 2), --offline <с какой точки>:<сколько> —
// копить точки и отправить пачкой (как очередь SDK после авиарежима), --heartbeats <n>, --garbage.
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';
import { toIngestArgs } from '../supabase/functions/_shared/osmand.ts';
import { arg, distanceM, flag, type LatLng } from './lib/geo';
import { loadEnv } from './lib/env';

loadEnv();
const args = process.argv.slice(2);
const gpxPath = arg(args, 'gpx');
if (!gpxPath) {
  console.error('Нужен --gpx <файл>. Сгенерировать: npx tsx scripts/make-gpx.ts --lat .. --lng ..');
  process.exit(1);
}
const every = Number(arg(args, 'every', '2'));
const local = flag(args, 'local');
const [offFrom, offCount] = (arg(args, 'offline') ?? '').split(':').map(Number);
const heartbeats = Number(arg(args, 'heartbeats', '0'));

const points: LatLng[] = [...readFileSync(gpxPath, 'utf8').matchAll(/<trkpt[^>]*lat="([-\d.]+)"[^>]*lon="([-\d.]+)"/g)]
  .map((m) => ({ lat: Number(m[1]), lng: Number(m[2]) }));
if (points.length === 0) throw new Error('В GPX нет точек');

const SUPABASE_URL = process.env.SUPABASE_URL ?? '';
const INGEST_URL = arg(args, 'url') ?? `${SUPABASE_URL}/functions/v1/ingest`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nowSec = () => Math.floor(Date.now() / 1000);

type Fields = Record<string, string | number | boolean | undefined>;

let pool: pg.Pool | null = null;
async function send(fields: Fields): Promise<string> {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) body.set(k, String(v));
  if (local) {
    // тот же разбор, что в Edge Function, затем прямой вызов SQL
    const a = toIngestArgs(body);
    pool ??= new pg.Pool({ connectionString: process.env.LOCAL_DB_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/field_tracker_test' });
    const r = await pool.query(
      `select public.ingest_point(p_token => $1, p_lat => $2, p_lon => $3, p_timestamp => $4, p_accuracy => $5,
         p_altitude => $6, p_speed_knots => $7, p_bearing => $8, p_batt => $9, p_charge => $10, p_alarm => $11) as r`,
      [a.p_token, a.p_lat, a.p_lon, a.p_timestamp, a.p_accuracy, a.p_altitude, a.p_speed_knots, a.p_bearing, a.p_batt, a.p_charge, a.p_alarm],
    );
    return r.rows[0].r;
  }
  const res = await fetch(INGEST_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  return `${res.status} ${await res.text()}`;
}

async function main() {
  let token = arg(args, 'token');
  let shiftId: string | null = null;
  // без сгенерированных типов БД: аргументы RPC проверяет сама БД
  let supabase: any = null;

  const login = arg(args, 'login');
  if (login) {
    if (local) throw new Error('--login работает только с облаком (без --local)');
    const [tab, pin] = login.split(':');
    supabase = createClient(SUPABASE_URL, process.env.SUPABASE_ANON_KEY ?? '', { auth: { persistSession: false } });
    const { error } = await supabase.auth.signInWithPassword({ email: `t-${tab.toLowerCase()}@staff.example.com`, password: pin });
    if (error) throw new Error(`Вход не удался: ${error.message}`);
    if (flag(args, 'consent')) {
      await supabase.rpc('accept_consent', { p_kind: 'pd' });
      await supabase.rpc('accept_consent', { p_kind: 'biometric' });
    }
    const reg = (await supabase.rpc('register_device', { p_install_id: 'simulator', p_model: 'Симулятор', p_os: 'node', p_app_version: 'sim' })).data as any;
    if (!reg?.ok) throw new Error(`register_device: ${JSON.stringify(reg)}`);
    token = reg.device_token;
    const start = (await supabase.rpc('start_shift', {
      p_lat: points[0].lat, p_lng: points[0].lng, p_accuracy: 10, p_is_mock: false,
      p_device_time: new Date().toISOString(), p_device_token: token, p_device: { simulator: true },
    })).data as any;
    if (!start?.ok) throw new Error(`start_shift: ${JSON.stringify(start)}`);
    shiftId = start.shift.id;
    console.log(`Смена начата: ${shiftId}`);
  }
  if (!token) throw new Error('Нужен --token <device_token> или --login <табельный>:<PIN>');

  if (flag(args, 'garbage')) console.log('мусор →', await send({ id: token, lat: 'abc', timestamp: 'вчера' }));

  const buffer: Fields[] = [];
  let prev: { p: LatLng; t: number } | null = null;
  for (let i = 0; i < points.length; i++) {
    // время записи — секунды, как у SDK; при быстрой прогонке не даём двум точкам одну секунду
    const t = Math.max(nowSec(), (prev?.t ?? 0) + 1);
    const p = points[i];
    const speedKnots = prev && t > prev.t ? (distanceM(prev.p, p) / (t - prev.t)) * 1.94384 : 0;
    const fields: Fields = {
      id: token, lat: p.lat.toFixed(7), lon: p.lng.toFixed(7), timestamp: t,
      accuracy: 8, speed: speedKnots.toFixed(2), batt: 80 - Math.floor(i / 10), charge: false,
    };
    prev = { p, t };
    const offline = Number.isFinite(offFrom) && i >= offFrom && i < offFrom + offCount;
    if (offline) {
      buffer.push(fields);
      console.log(`#${i} офлайн, в очереди ${buffer.length}`);
    } else {
      for (const b of buffer.splice(0)) console.log(`  из очереди → ${await send(b)}`);
      console.log(`#${i} ${p.lat.toFixed(5)},${p.lng.toFixed(5)} → ${await send(fields)}`);
    }
    if (i < points.length - 1) await sleep(every * 1000);
  }
  for (const b of buffer.splice(0)) console.log(`  из очереди → ${await send(b)}`);
  for (let h = 0; h < heartbeats; h++) {
    console.log(`heartbeat → ${await send({ id: token, timestamp: nowSec(), batt: 70 })}`);
    await sleep(every * 1000);
  }

  if (supabase && shiftId && flag(args, 'end')) {
    const last = points[points.length - 1];
    const end = (await supabase.rpc('end_shift', { p_shift_id: shiftId, p_lat: last.lat, p_lng: last.lng, p_accuracy: 10, p_is_mock: false })).data;
    console.log('Смена завершена:', JSON.stringify(end));
  }
  await pool?.end();
}

main().catch(async (e) => {
  console.error(e.message);
  await pool?.end();
  process.exit(1);
});
