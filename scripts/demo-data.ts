// Демо-данные для показа заказчику и проверки панели: ~3 недели смен 8 сотрудников с треками,
// опозданиями, ранними уходами, выходами из зоны, проверками лица и сегодняшними активными сменами.
//
//   npx tsx scripts/demo-data.ts --lat 51.1282 --lng 71.4305            # создать (пересоздать) демо
//   npx tsx scripts/demo-data.ts --clean                                 # удалить демо полностью
// Опции: --days 15 (рабочих дней назад), --workers 8 (до 8).
// Нужны в .env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. Только для dev-проекта: реальных людей тут нет,
// «фото» — силуэты-заглушки из scripts/demo-assets. Табельные демо-сотрудников: 9001–9008.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { DateTime } from 'luxon';
import { loadEnv } from './lib/env';
import { arg, distanceM, flag, type LatLng, offset, parseLatLng, squarePolygon, toWkt } from './lib/geo';

loadEnv();
const args = process.argv.slice(2);
const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('Заполните SUPABASE_URL и SUPABASE_SERVICE_ROLE_KEY в .env');
  process.exit(1);
}
const supabase: any = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

const TZ = 'Asia/Almaty';
const NAMES = [
  'Ахметов Ерлан', 'Серикова Айгерим', 'Иванов Дмитрий', 'Нурланов Данияр',
  'Ким Виктория', 'Жумабаев Арман', 'Петренко Ольга', 'Сапаров Тимур',
];
const TABS = NAMES.map((_, i) => String(9001 + i));
const ZONE_PREFIX = 'Демо: ';
const PAST_STEP_S = 120; // шаг точек в прошлых сменах (меньше строк)
const TODAY_STEP_S = 30; // сегодня — как настоящий SDK
const avatars = Array.from({ length: 8 }, (_, i) =>
  readFileSync(join(import.meta.dirname, 'demo-assets', `avatar-${i + 1}.jpg`)));

async function must<T = any>(p: PromiseLike<{ data: T; error: any }>, what: string): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
}

/** Детерминированный ГСЧ: одинаковые данные при повторном запуске в тот же день. */
function rng(seed: string) {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 3432918353), (h = (h << 13) | (h >>> 19));
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}
const between = (r: () => number, a: number, b: number) => a + (b - a) * r();

// ---------------------------------------------------------------------------------------------------
async function clean() {
  const people = await must(supabase.from('employees').select('id, tab_number').in('tab_number', TABS), 'демо-сотрудники');
  for (const p of people) {
    for (const bucket of ['face-references', 'selfies']) {
      const files = await must(supabase.storage.from(bucket).list(p.id, { limit: 1000 }), `файлы ${bucket}`);
      if (files.length) await must(supabase.storage.from(bucket).remove(files.map((f: any) => `${p.id}/${f.name}`)), `удаление ${bucket}`);
    }
    const { error } = await supabase.auth.admin.deleteUser(p.id);
    if (error) throw new Error(`удаление ${p.tab_number}: ${error.message}`);
  }
  await must(supabase.from('work_zones').delete().like('name', `${ZONE_PREFIX}%`), 'демо-зоны');
  console.log(`Удалено демо-сотрудников: ${people.length}`);
}

// ---------------------------------------------------------------------------------------------------
interface Zone { id: string; center: LatLng; side: number; buffer: number }

/** Трек: прогулка по точкам внутри зоны, иногда — выход за границу. */
function makeTrack(r: () => number, z: Zone, from: DateTime, to: DateTime, step: number, exit: boolean) {
  const pts: { t: DateTime; p: LatLng; acc: number; batt: number; speed: number }[] = [];
  const inner = z.side * 0.4;
  let pos = offset(z.center, between(r, -inner, inner), between(r, -inner, inner));
  let target = pos;
  let pause = 0;
  const total = to.diff(from, 'seconds').seconds;
  const exitStart = exit ? between(r, 0.25, 0.65) * total : -1;
  const exitLen = between(r, 600, 1500);
  const exitTarget = offset(z.center, z.side / 2 + z.buffer + between(r, 120, 300), between(r, -inner, inner));
  for (let s = 0; s <= total; s += step) {
    const outside = exit && s >= exitStart && s <= exitStart + exitLen;
    if (pause > 0) pause -= step;
    else {
      const goal = outside ? exitTarget : target;
      const d = distanceM(pos, goal);
      const move = between(r, 0.8, 1.5) * step;
      if (d <= move) {
        pos = goal;
        if (!outside) {
          target = offset(z.center, between(r, -inner, inner), between(r, -inner, inner));
          if (r() < 0.5) pause = between(r, 300, 1500);
        }
      } else {
        pos = { lat: pos.lat + ((goal.lat - pos.lat) * move) / d, lng: pos.lng + ((goal.lng - pos.lng) * move) / d };
      }
    }
    const jitter = offset(pos, between(r, -4, 4), between(r, -4, 4));
    pts.push({
      t: from.plus({ seconds: s }), p: jitter, acc: Math.round(between(r, 4, 18)),
      batt: Math.max(15, Math.round(96 - (s / 3600) * between(r, 4, 6))), speed: pause > 0 ? 0 : between(r, 0.8, 1.5),
    });
  }
  return pts;
}

function lateMinutes(start: DateTime, day: DateTime): number {
  const sched = day.set({ hour: 8, minute: 0, second: 0, millisecond: 0 });
  return start > sched.plus({ minutes: 10 }) ? Math.floor(start.diff(sched, 'minutes').minutes) : 0;
}
function earlyMinutes(end: DateTime, day: DateTime): number {
  const sched = day.set({ hour: 17, minute: 0, second: 0, millisecond: 0 });
  return end < sched.minus({ minutes: 10 }) ? Math.floor(sched.diff(end, 'minutes').minutes) : 0;
}

async function upload(bucket: string, path: string, bytes: Buffer) {
  await must(supabase.storage.from(bucket).upload(path, bytes, { contentType: 'image/jpeg', upsert: true }), `фото ${path}`);
}

async function insertChunks(table: string, rows: any[], size = 1000) {
  for (let i = 0; i < rows.length; i += size) await must(supabase.from(table).insert(rows.slice(i, i + size)), table);
}

// ---------------------------------------------------------------------------------------------------
async function create() {
  const center = parseLatLng(args, { lat: 51.1282, lng: 71.4305 });
  const days = Number(arg(args, 'days', '15'));
  const count = Math.min(8, Number(arg(args, 'workers', '8')));
  await clean();

  let schedule = await must(supabase.from('schedules').select('id').eq('name', 'Стандарт 08:00–17:00').maybeSingle(), 'график');
  schedule ??= await must(supabase.from('schedules').insert({
    name: 'Стандарт 08:00–17:00', start_time: '08:00', end_time: '17:00', workdays: [1, 2, 3, 4, 5],
    late_tolerance_min: 10, early_leave_tolerance_min: 10,
  }).select('id').single(), 'график');

  const zones: Zone[] = [];
  for (const [name, dx, dy] of [['участок Север', 1500, 450], ['участок Юг', 1500, -450]] as const) {
    const zc = offset(center, dx, dy);
    const row = await must(supabase.from('work_zones').insert({
      name: `${ZONE_PREFIX}${name}`, area: toWkt(squarePolygon(zc, 700)), buffer_m: 100,
    }).select('id').single(), `зона ${name}`);
    zones.push({ id: row.id, center: zc, side: 700, buffer: 100 });
  }

  const now = DateTime.now().setZone(TZ);
  const workdays: DateTime[] = [];
  for (let d = now.startOf('day'); workdays.length < days + 1; d = d.minus({ days: 1 })) {
    if (d.weekday <= 5) workdays.unshift(d);
  }
  const firstDay = workdays[0];

  let totalPoints = 0;
  let totalShifts = 0;
  for (let i = 0; i < count; i++) {
    const tab = TABS[i];
    const zone = zones[i % 2];
    const { data: au, error } = await supabase.auth.admin.createUser({
      email: `demo-${tab}@staff.example.com`, password: randomBytes(12).toString('base64url'), email_confirm: true,
    });
    if (error || !au.user) throw new Error(`auth ${tab}: ${error?.message}`);
    const id = au.user.id;
    await must(supabase.from('employees').insert({
      id, tab_number: tab, full_name: NAMES[i], role: 'worker', schedule_id: schedule.id, zone_id: zone.id,
      pd_consent_at: firstDay.toISO(), bio_consent_at: firstDay.toISO(), created_at: firstDay.minus({ days: 3 }).toISO(),
    }), `сотрудник ${tab}`);
    const device = await must(supabase.from('devices').insert({
      employee_id: id, device_token: randomBytes(32).toString('base64url'), install_id: `demo-${tab}`,
      model: ['Samsung A54', 'Xiaomi Redmi Note 13', 'Honor X8', 'Samsung A34'][i % 4], os_version: 'Android 14', app_version: '0.1.0',
      registered_at: firstDay.minus({ days: 2 }).toISO(),
    }).select('id').single(), `устройство ${tab}`);

    await upload('face-references', `${id}/demo.jpg`, avatars[i]);
    const ref = await must(supabase.from('face_references').insert({
      employee_id: id, storage_path: `${id}/demo.jpg`, status: 'approved', source: 'admin_upload',
      reviewed_at: firstDay.minus({ days: 2 }).toISO(),
    }).select('id').single(), `эталон ${tab}`);

    for (const day of workdays) {
      const r = rng(`${tab}-${day.toISODate()}`);
      const isToday = day.hasSame(now, 'day');
      // особые роли сегодня: 9006 — пропал сигнал, 9007 — нет GPS, 9008 — не вышел
      if (isToday && i === 7) continue;
      if (!isToday && r() < 0.05) continue; // неявка

      const late = r() < 0.15;
      const start = day.set({ hour: 7, minute: 0 }).plus({ minutes: late ? between(r, 76, 110) : between(r, 42, 66) });
      if (isToday && start > now.minus({ minutes: 5 })) continue;
      const early = r() < 0.1;
      const autoClosed = !isToday && i === 4 && day.equals(workdays[Math.floor(workdays.length / 2)]);
      let end: DateTime | null = day.set({ hour: 16, minute: 0 }).plus({ minutes: early ? between(r, 5, 40) : between(r, 61, 82) });
      if (autoClosed) end = day.set({ hour: 15, minute: 20 });
      let trackEnd = end;
      if (isToday) {
        if (end <= now) { /* смена сегодня уже закрыта */ } else {
          end = null;
          trackEnd = now.minus({ seconds: Math.round(between(r, 5, 90)) });
          if (i === 5) trackEnd = now.minus({ minutes: 25 });
          if (i === 6) trackEnd = now.minus({ minutes: 14 });
        }
      }

      const exit = r() < 0.22;
      const track = makeTrack(r, zone, start, trackEnd!, isToday ? TODAY_STEP_S : PAST_STEP_S, exit);
      const startPoint = track[0].p;
      const face = r();
      const startStatus = face < 0.04 ? 'mismatch' : face < 0.07 ? 'no_face' : 'match';
      const endStatus = end && !autoClosed ? (r() < 0.03 ? 'mismatch' : 'match') : null;
      const faceStatus = [startStatus, endStatus].includes('mismatch') ? 'mismatch'
        : [startStatus, endStatus].includes('no_face') ? 'no_face' : 'ok';
      const last = track[track.length - 1];

      const shift = await must(supabase.from('shifts').insert({
        employee_id: id, device_id: device.id, zone_id: zone.id, schedule_id: schedule.id,
        status: end ? (autoClosed ? 'auto_closed' : 'closed') : 'active',
        work_date: day.toISODate(), started_at: start.toISO(), ended_at: end?.toISO() ?? null,
        start_point: `SRID=4326;POINT(${startPoint.lng} ${startPoint.lat})`,
        end_point: end ? `SRID=4326;POINT(${last.p.lng} ${last.p.lat})` : null,
        start_accuracy_m: track[0].acc, start_distance_m: 0, start_is_mock: false, end_is_mock: end ? false : null,
        clock_skew_s: Math.round(between(r, -3, 3)),
        late_minutes: lateMinutes(start, day),
        early_leave_minutes: end && !autoClosed ? earlyMinutes(end, day) : 0,
        worked_minutes: end ? Math.floor(end.diff(start, 'minutes').minutes) : null,
        last_point_at: last.t.toISO(),
        last_seen_at: isToday && i === 6 ? now.toISO() : last.t.toISO(),
        face_status: faceStatus,
        device_info: { demo: true },
      }).select('id').single(), `смена ${tab} ${day.toISODate()}`);
      totalShifts++;

      await insertChunks('track_points', track.map((pt) => ({
        shift_id: shift.id, employee_id: id, recorded_at: pt.t.toISO(), received_at: pt.t.plus({ seconds: 2 }).toISO(),
        point: `SRID=4326;POINT(${pt.p.lng} ${pt.p.lat})`, accuracy_m: pt.acc, speed_mps: Math.round(pt.speed * 100) / 100,
        battery_pct: pt.batt, charging: false,
      })));
      totalPoints += track.length;

      const checks: any[] = [];
      const events: any[] = [];
      for (const [kind, status, at] of [['start', startStatus, start], ['end', endStatus, end]] as const) {
        if (!status || !at) continue;
        const path = `${id}/${shift.id}_${kind}_1.jpg`;
        const other = avatars[(i + 3) % avatars.length];
        await upload('selfies', path, status === 'mismatch' ? other : avatars[i]);
        const similarity = status === 'match' ? Math.round(between(r, 0.86, 0.97) * 1000) / 1000
          : status === 'mismatch' ? Math.round(between(r, 0.28, 0.52) * 1000) / 1000 : null;
        checks.push({
          shift_id: shift.id, employee_id: id, kind, storage_path: path, reference_id: ref.id, status, similarity,
          faces_count: status === 'no_face' ? 0 : 1, checked_at: at.plus({ seconds: 4 }).toISO(),
        });
        if (status !== 'match') {
          events.push({
            shift_id: shift.id, employee_id: id, type: status === 'mismatch' ? 'face_mismatch' : 'face_no_face',
            occurred_at: at.plus({ seconds: 4 }).toISO(),
            payload: status === 'mismatch' ? { kind, similarity, demo: true } : { kind, demo: true },
            notified_at: isToday ? null : at.plus({ minutes: 3 }).toISO(),
          });
        }
      }
      if (autoClosed) {
        events.push({
          shift_id: shift.id, employee_id: id, type: 'auto_closed', occurred_at: day.set({ hour: 22 }).toISO(),
          payload: { demo: true }, notified_at: day.set({ hour: 22 }).toISO(),
        });
      }
      if (checks.length) await must(supabase.from('face_checks').insert(checks), 'проверки лица');
      if (events.length) await must(supabase.from('shift_events').insert(events), 'события');
    }
    process.stdout.write(`  ${tab} ${NAMES[i]} — готово\n`);
  }

  // Старые события выхода из зоны уже «отправлены», чтобы n8n не прислал пачку алертов из прошлого.
  const demoIds = (await must(supabase.from('employees').select('id').in('tab_number', TABS), 'id')).map((e: any) => e.id);
  await must(supabase.from('shift_events').update({ notified_at: now.toISO() })
    .in('employee_id', demoIds).is('notified_at', null).lt('occurred_at', now.startOf('day').toISO()), 'события');

  console.log(`\nДемо готово: ${count} сотрудников, ${totalShifts} смен, ${totalPoints} точек.`);
  console.log('Сегодня: у 9006 «пропал сигнал», у 9007 «нет GPS», 9008 не вышел на смену.');
}

(flag(args, 'clean') ? clean() : create()).catch((e) => {
  console.error(e.message);
  process.exit(1);
});
