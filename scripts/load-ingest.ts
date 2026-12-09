// Нагрузочный стенд ingest_point для Production-1.
// Работает только с локальной PostgreSQL: создаёт изолированные тестовые учётки/смены,
// отправляет точки через ту же SQL-функцию, собирает latency/результаты и удаляет данные.
// Полный профиль 8 часов: npm run load:ingest -- --devices 600 --points 960
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';

const args = process.argv.slice(2);
function value(name: string, fallback: string): string {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? (args[i + 1] ?? fallback) : fallback;
}
const flag = (name: string) => args.includes(`--${name}`);
const numberArg = (name: string, fallback: number, min: number, max: number) => {
  const n = Number(value(name, String(fallback)));
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`--${name}: ожидается число ${min}..${max}`);
  return Math.floor(n);
};

const devicesCount = numberArg('devices', 600, 1, 2000);
const pointsPerDevice = numberArg('points', 20, 1, 86_400); // максимум 30 суток при интервале 30 с
const concurrency = numberArg('concurrency', 40, 1, 200);
const rate = numberArg('rate', 0, 0, 10_000); // 0 = ускоренно; 20 = штатный поток 600 устройств
const duplicateEvery = numberArg('duplicate-every', 0, 0, 100_000);
const keep = flag('keep');
const ingestUrl = value('ingest-url', '');
const dbUrl = process.env.LOAD_DB_URL ?? process.env.LOCAL_DB_URL ??
  'postgres://postgres:postgres@127.0.0.1:5432/field_tracker_test';

const parsedUrl = new URL(dbUrl);
if (!['127.0.0.1', 'localhost', '::1'].includes(parsedUrl.hostname)) {
  throw new Error('Нагрузочный стенд намеренно работает только с локальной БД. Для staging нужен отдельный явный сценарий.');
}
if (ingestUrl) {
  const parsedIngest = new URL(ingestUrl);
  if (!['127.0.0.1', 'localhost', '::1'].includes(parsedIngest.hostname)) {
    throw new Error('--ingest-url пока разрешён только для локального Supabase-стенда.');
  }
}

const pool = new pg.Pool({ connectionString: dbUrl, max: concurrency });
const runId = randomUUID();
const scheduleId = randomUUID();
const zoneId = randomUUID();
const employeeIds = Array.from({ length: devicesCount }, () => randomUUID());
const shiftIds = Array.from({ length: devicesCount }, () => randomUUID());
const tabs = employeeIds.map((_, i) => `LOAD_${runId.slice(0, 8)}_${String(i + 1).padStart(4, '0')}`);
const tokens = employeeIds.map(() => randomBytes(24).toString('base64url'));
const intervalSeconds = 30;
const firstRecordedMs = Date.now() - pointsPerDevice * intervalSeconds * 1000 - 60_000;
const latencies: number[] = [];
const results = new Map<string, number>();
let requestSlot = 0;
const startedAt = performance.now();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitForRateSlot() {
  if (rate === 0) return;
  const slot = requestSlot++;
  const target = startedAt + slot * 1000 / rate;
  const wait = target - performance.now();
  if (wait > 0) await sleep(wait);
}

async function send(device: number, point: number): Promise<string> {
  await waitForRateSlot();
  const recorded = new Date(firstRecordedMs + point * intervalSeconds * 1000).toISOString();
  // Небольшое движение внутри зоны, чтобы выполнялись реальные PostGIS-триггеры без ложных скачков.
  const lat = 51.1282 + ((point % 20) - 10) * 0.000002;
  const lon = 71.4305 + ((device % 20) - 10) * 0.000002;
  const t0 = performance.now();
  let result: string;
  if (ingestUrl) {
    const body = new URLSearchParams({
      id: tokens[device], lat: String(lat), lon: String(lon), timestamp: String(Date.parse(recorded) / 1000),
      accuracy: '8', speed: '1', batt: '80', charge: 'false',
    });
    const response = await fetch(ingestUrl, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body,
    });
    result = await response.text();
    if (response.status >= 500) result = `http_${response.status}`;
  } else {
    const r = await pool.query(
      `select public.ingest_point(
         p_token => $1, p_lat => $2, p_lon => $3, p_timestamp => $4,
         p_accuracy => 8, p_speed_knots => 1, p_batt => 80, p_charge => false
       ) as result`,
      [tokens[device], lat, lon, recorded],
    );
    result = String(r.rows[0].result);
  }
  latencies.push(performance.now() - t0);
  results.set(result, (results.get(result) ?? 0) + 1);
  return result;
}

async function seed() {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(
      `insert into public.schedules (id, name, start_time, end_time, workdays)
       values ($1, $2, '00:00', '23:59', '{1,2,3,4,5,6,7}')`,
      [scheduleId, `LOAD ${runId}`],
    );
    await client.query(
      `insert into public.work_zones (id, name, area, buffer_m)
       values ($1, $2, extensions.st_geomfromtext(
         'POLYGON((71.42 51.12,71.44 51.12,71.44 51.14,71.42 51.14,71.42 51.12))', 4326
       )::extensions.geography, 100)`,
      [zoneId, `LOAD ${runId}`],
    );
    await client.query(
      `insert into auth.users (id, email)
       select u.id, u.tab || '@load.test'
       from unnest($1::uuid[], $2::text[]) as u(id, tab)`,
      [employeeIds, tabs],
    );
    await client.query(
      `insert into public.employees
         (id, tab_number, full_name, role, schedule_id, zone_id, pd_consent_at, bio_consent_at)
       select u.id, u.tab, 'Нагрузка ' || u.tab, 'worker', $3, $4, now(), now()
       from unnest($1::uuid[], $2::text[]) as u(id, tab)`,
      [employeeIds, tabs, scheduleId, zoneId],
    );
    await client.query(
      `insert into public.devices (employee_id, device_token, install_id, model, os_version, app_version)
       select u.id, u.token, 'load-' || u.id::text, 'Load device', 'test', 'load'
       from unnest($1::uuid[], $2::text[]) as u(id, token)`,
      [employeeIds, tokens],
    );
    await client.query(
      `insert into public.shifts
         (id, employee_id, device_id, zone_id, schedule_id, status, work_date, started_at, start_point,
          start_accuracy_m, start_distance_m, device_info)
       select s.shift_id, s.employee_id, d.id, $3, $4, 'active',
              (to_timestamp($5 / 1000.0) at time zone 'Asia/Almaty')::date,
              to_timestamp($5 / 1000.0) - interval '1 minute',
              extensions.st_setsrid(extensions.st_makepoint(71.4305, 51.1282), 4326)::extensions.geography,
              8, 0, jsonb_build_object('load_run', $6::text)
       from unnest($1::uuid[], $2::uuid[]) as s(employee_id, shift_id)
       join public.devices d on d.employee_id = s.employee_id and d.revoked_at is null`,
      [employeeIds, shiftIds, zoneId, scheduleId, firstRecordedMs, runId],
    );
    await client.query('commit');
  } catch (e) {
    await client.query('rollback');
    throw e;
  } finally {
    client.release();
  }
}

async function cleanup() {
  await pool.query(`delete from auth.users where id = any($1::uuid[])`, [employeeIds]);
  await pool.query(`delete from public.schedules where id = $1`, [scheduleId]);
  await pool.query(`delete from public.work_zones where id = $1`, [zoneId]);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
}

async function main() {
  console.log(`Нагрузка: devices=${devicesCount}, points/device=${pointsPerDevice}, requests=${devicesCount * pointsPerDevice}, rate=${rate || 'max'}, concurrency=${concurrency}`);
  await seed();
  try {
    await Promise.all(employeeIds.map(async (_, device) => {
      for (let point = 0; point < pointsPerDevice; point++) {
        await send(device, point);
        if (duplicateEvery > 0 && (point + 1) % duplicateEvery === 0) await send(device, point);
      }
    }));

    const elapsedSeconds = (performance.now() - startedAt) / 1000;
    const sorted = latencies.toSorted((a, b) => a - b);
    const partitions = await pool.query(
      `select tableoid::regclass::text as partition, count(*)::int as points
       from public.track_points where employee_id = any($1::uuid[])
       group by tableoid order by tableoid::regclass::text`,
      [employeeIds],
    );
    const report = {
      run_id: runId,
      target: ingestUrl || 'database:ingest_point',
      devices: devicesCount,
      points_per_device: pointsPerDevice,
      requests: latencies.length,
      elapsed_seconds: Number(elapsedSeconds.toFixed(2)),
      throughput_rps: Number((latencies.length / elapsedSeconds).toFixed(2)),
      latency_ms: {
        p50: Number(percentile(sorted, 0.50).toFixed(2)),
        p95: Number(percentile(sorted, 0.95).toFixed(2)),
        p99: Number(percentile(sorted, 0.99).toFixed(2)),
        max: Number((sorted.at(-1) ?? 0).toFixed(2)),
      },
      results: Object.fromEntries([...results.entries()].sort()),
      partitions: partitions.rows,
    };
    console.log(JSON.stringify(report, null, 2));

    const unexpected = [...results.entries()].filter(([key]) => key !== 'accepted' && key !== 'duplicate');
    if (unexpected.length > 0) process.exitCode = 1;
  } finally {
    if (keep) console.log(`Тестовые данные оставлены: run_id=${runId}`);
    else await cleanup();
    await pool.end();
  }
}

main().catch(async (e) => {
  console.error(e instanceof Error ? e.message : String(e));
  try { if (!keep) await cleanup(); } catch { /* исходная ошибка важнее */ }
  await pool.end().catch(() => {});
  process.exit(1);
});
