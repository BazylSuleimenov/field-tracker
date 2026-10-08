// Сквозная проверка задеплоенного бэкенда — ровно теми вызовами, что делают телефон, Traccar SDK и веб-панель.
//   npx tsx scripts/e2e-smoke.ts
// Нужны в .env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, CRON_SECRET.
// Создаёт своих тестовых пользователей (табельные E2E-…), зону и график, а в конце удаляет их вместе с фото.
// E2E_KEEP=1 — ничего не удалять (посмотреть результат в панели).
// E2E_FACE_MOCK=1 — CompreFace подменён (локальный стенд): проверяются match/mismatch.
// Без него проверяется только, что сверка отвечает (на тестовых «фото» без лица CompreFace вернёт «переснимите»).
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { loadEnv } from './lib/env';
import { offset, squarePolygon } from './lib/geo';

loadEnv();
const URL = process.env.SUPABASE_URL!;
const ANON = process.env.SUPABASE_ANON_KEY!;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const CRON = process.env.CRON_SECRET ?? '';
const FACE_MOCK = process.env.E2E_FACE_MOCK === '1';
if (!URL || !ANON || !SERVICE) {
  console.error('Заполните SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY в .env');
  process.exit(1);
}

const CENTER = { lat: 51.1282, lng: 71.4305 };
const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const admin: any = createClient(URL, SERVICE, opts);
const results: { ok: boolean; name: string; info?: string }[] = [];
const garbage = { users: [] as string[], zone: '', sched: '' };

/** Удаляет всё, что создал прогон: фото, пользователей (каскадом — сотрудников, смены, точки), зону, график. */
async function cleanup() {
  if (process.env.E2E_KEEP === '1') return console.log('E2E_KEEP=1 — тестовые данные оставлены');
  for (const id of garbage.users) {
    for (const bucket of ['face-references', 'selfies']) {
      const { data } = await admin.storage.from(bucket).list(id, { limit: 1000 });
      if (data?.length) await admin.storage.from(bucket).remove(data.map((f: any) => `${id}/${f.name}`));
    }
    await admin.auth.admin.deleteUser(id);
  }
  if (garbage.zone) await admin.from('work_zones').delete().eq('id', garbage.zone);
  if (garbage.sched) await admin.from('schedules').delete().eq('id', garbage.sched);
  console.log('Тестовые данные прогона удалены');
}

function check(name: string, ok: boolean, info?: unknown) {
  results.push({ ok, name, info: ok ? undefined : JSON.stringify(info)?.slice(0, 300) });
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `  → ${JSON.stringify(info)?.slice(0, 300)}`}`);
}

async function client(email: string, password: string): Promise<any> {
  const c = createClient(URL, ANON, opts);
  const { error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`вход ${email}: ${error.message}`);
  return c;
}

/** Точка так, как её шлёт Traccar SDK: POST form-urlencoded, timestamp в секундах, скорость в узлах. */
async function sdkPoint(token: string, p: { lat?: number; lng?: number; t: number; acc?: number }): Promise<string> {
  const form = new URLSearchParams({ id: token, timestamp: String(p.t), batt: '77', charge: 'false' });
  if (p.lat !== undefined && p.lng !== undefined) {
    form.set('lat', String(p.lat));
    form.set('lon', String(p.lng));
    form.set('accuracy', String(p.acc ?? 12));
    form.set('speed', '1.94');
  }
  const r = await fetch(`${URL}/functions/v1/ingest`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form,
  });
  return `${r.status}:${await r.text()}`;
}

async function upload(c: SupabaseClient, bucket: string, path: string, marker: string) {
  const bytes = new TextEncoder().encode(`\xff\xd8\xff\xe0 fake jpeg ${marker} ${randomUUID()}`);
  return c.storage.from(bucket).upload(path, bytes, { contentType: 'image/jpeg', upsert: false });
}

async function main() {
  const run = randomBytes(3).toString('hex').toUpperCase();
  const tab = (n: number) => `E2E-${run}-${n}`;
  console.log(`Прогон ${run} → ${URL}\n`);

  // --- справочники (как админ в панели) ---------------------------------------------------------
  const sched = (await admin.from('schedules').insert({
    name: `E2E ${run}`, start_time: '00:00', end_time: '23:59', workdays: [1, 2, 3, 4, 5, 6, 7],
    late_tolerance_min: 10, early_leave_tolerance_min: 10,
  }).select('id').single()).data;
  const poly = squarePolygon(CENTER, 500);
  const wkt = `SRID=4326;POLYGON((${poly.coordinates[0].map(([x, y]: number[]) => `${x} ${y}`).join(',')}))`;
  const zone = (await admin.from('work_zones').insert({ name: `E2E зона ${run}`, area: wkt, buffer_m: 100 }).select('id').single()).data;
  garbage.sched = sched?.id ?? '';
  garbage.zone = zone?.id ?? '';
  check('справочники: график и зона созданы', !!sched?.id && !!zone?.id);

  // --- учётки: админ и супервайзер (seed-способом), сотрудник — через create-employee -------------
  const mk = async (role: 'admin' | 'supervisor', n: number) => {
    const email = `e2e-${run.toLowerCase()}-${role}@example.com`;
    const password = randomBytes(12).toString('base64url');
    const { data } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    garbage.users.push(data.user.id);
    await admin.from('employees').insert({ id: data.user.id, tab_number: tab(n), full_name: `E2E ${role}`, role });
    return { id: data.user.id as string, email, password };
  };
  const adm = await mk('admin', 1);
  const sup = await mk('supervisor', 2);
  const admC = await client(adm.email, adm.password);
  const supC = await client(sup.email, sup.password);

  const pin = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const created = await admC.functions.invoke('create-employee', {
    body: { tab_number: tab(3), full_name: 'E2E Сотрудник', role: 'worker', pin, schedule_id: sched.id, zone_id: zone.id },
  });
  check('create-employee: админ создал сотрудника', created.data?.ok === true, created.error?.message ?? created.data);
  const denied = await supC.functions.invoke('create-employee', {
    body: { tab_number: tab(9), full_name: 'Не должен', role: 'worker', pin },
  });
  check('create-employee: супервайзеру запрещено', !!denied.error, denied.data);

  // --- телефон: вход, устройство, согласия, эталон ------------------------------------------------
  const workerEmail = `t-${tab(3).toLowerCase()}@staff.example.com`;
  const w = await client(workerEmail, pin);
  const workerId = created.data.id as string;
  garbage.users.push(workerId);
  const dev = (await w.rpc('register_device', {
    p_install_id: randomUUID(), p_model: 'E2E Phone', p_os: 'Android 14', p_app_version: '0.0.0-e2e',
  })).data;
  check('register_device: токен выдан', dev?.ok === true && String(dev.device_token).length >= 32, dev);
  const token = dev.device_token as string;

  const noConsent = (await w.rpc('start_shift', {
    p_lat: CENTER.lat, p_lng: CENTER.lng, p_accuracy: 10, p_is_mock: false,
    p_device_time: new Date().toISOString(), p_device_token: token, p_device: {},
  })).data;
  check('start_shift без согласий → NO_CONSENT', noConsent?.error === 'NO_CONSENT', noConsent);
  for (const kind of ['pd', 'biometric']) await w.rpc('accept_consent', { p_kind: kind });

  const refPath = `${workerId}/${randomUUID()}.jpg`;
  const up = await upload(w, 'face-references', refPath, 'ME');
  check('Storage: сотрудник загрузил эталон в свою папку', !up.error, up.error?.message);
  const foreign = await upload(w, 'face-references', `${sup.id}/${randomUUID()}.jpg`, 'ME');
  check('Storage: в чужую папку загрузить нельзя', !!foreign.error);
  const ref = (await w.rpc('submit_face_reference', { p_storage_path: refPath })).data;
  check('submit_face_reference → pending', ref?.ok === true, ref);
  const appr = (await supC.rpc('approve_face_reference', { p_id: ref.reference_id, p_approve: true })).data;
  check('approve_face_reference: супервайзер утвердил', appr?.ok === true, appr);

  // --- старт смены ---------------------------------------------------------------------------------
  const far = offset(CENTER, 0, 3000);
  const out = (await w.rpc('start_shift', {
    p_lat: far.lat, p_lng: far.lng, p_accuracy: 10, p_is_mock: false,
    p_device_time: new Date().toISOString(), p_device_token: token, p_device: {},
  })).data;
  check('start_shift в 3 км → OUT_OF_ZONE с расстоянием', out?.error === 'OUT_OF_ZONE' && out.details?.distance_m > 2000, out);
  const mock = (await w.rpc('start_shift', {
    p_lat: CENTER.lat, p_lng: CENTER.lng, p_accuracy: 10, p_is_mock: true,
    p_device_time: new Date().toISOString(), p_device_token: token, p_device: {},
  })).data;
  check('start_shift с подменой GPS → MOCK_LOCATION', mock?.error === 'MOCK_LOCATION', mock);
  const st = (await w.rpc('start_shift', {
    p_lat: CENTER.lat, p_lng: CENTER.lng, p_accuracy: 10, p_is_mock: false,
    p_device_time: new Date().toISOString(), p_device_token: token, p_device: { model: 'E2E Phone' },
  })).data;
  check('start_shift в зоне → смена создана', st?.ok === true && !!st.shift?.id, st);
  const shiftId = st.shift.id as string;

  const selfie = async (kind: 'start' | 'end', attempt: number, marker: string) => {
    const path = `${workerId}/${shiftId}_${kind}_${attempt}.jpg`;
    const u = await upload(w, 'selfies', path, marker);
    if (u.error) return { upload: u.error.message };
    const r = await w.functions.invoke('verify-face', { body: { shift_id: shiftId, kind, storage_path: path } });
    return r.data ?? { error: r.error?.message };
  };
  const s1 = await selfie('start', 1, FACE_MOCK ? 'ME' : 'ANY');
  check(FACE_MOCK ? 'verify-face старт (своё лицо) → accepted' : 'verify-face старт отвечает',
    FACE_MOCK ? s1?.status === 'accepted' : ['accepted', 'retake', 'error'].includes(s1?.status), s1);

  // --- трек как Traccar SDK -----------------------------------------------------------------------
  // Смена только что началась, поэтому точки идут с шагом 1 с (а не 30 с), иначе они оказались бы «в будущем».
  const t0 = Math.floor(Date.now() / 1000);
  const answers: string[] = [];
  for (let i = 1; i <= 6; i++) answers.push(await sdkPoint(token, { ...offset(CENTER, 3 * i, 0), t: t0 + i }));
  answers.push(await sdkPoint(token, { ...offset(CENTER, 18, 0), t: t0 + 1 })); // дубль по времени
  answers.push(await sdkPoint(token, { t: t0 + 7 })); // heartbeat без координат
  const junk = await fetch(`${URL}/functions/v1/ingest`, { method: 'POST', body: 'garbage=1' });
  check('ingest: все ответы 200 (очередь SDK не блокируется)', answers.every((a) => a.startsWith('200')) && junk.status === 200, answers);
  check('ingest: дубль распознан', answers[6].includes('duplicate'), answers[6]);
  check('ingest: heartbeat распознан', answers[7].includes('heartbeat'), answers[7]);

  // --- сотрудник не видит лишнего -----------------------------------------------------------------
  const direct = await w.from('shifts').select('id');
  check('RLS: сотрудник не читает shifts напрямую', (direct.data ?? []).length === 0, direct.data);
  const ownSelfie = await w.storage.from('selfies').createSignedUrl(`${workerId}/${shiftId}_start_1.jpg`, 60);
  check('Storage: сотрудник не открывает даже своё селфи', !!ownSelfie.error, ownSelfie.data);

  // --- конец смены с чужим лицом -------------------------------------------------------------------
  // Поздняя точка: записана телефоном до завершения смены (t0 + 8), а дошла после него.
  while (Date.now() / 1000 < t0 + 10) await new Promise((r) => setTimeout(r, 250));
  const en = (await w.rpc('end_shift', { p_shift_id: shiftId, p_lat: CENTER.lat, p_lng: CENTER.lng, p_accuracy: 9, p_is_mock: false })).data;
  check('end_shift → смена закрыта', en?.ok === true && en.shift?.status === 'closed', en);
  const s2 = await selfie('end', 1, FACE_MOCK ? 'OTHER' : 'ANY');
  check(FACE_MOCK ? 'verify-face конец (чужое лицо) → сотруднику тоже «accepted»' : 'verify-face конец отвечает',
    FACE_MOCK ? s2?.status === 'accepted' : ['accepted', 'retake', 'error'].includes(s2?.status), s2);
  const late = await sdkPoint(token, { ...offset(CENTER, 21, 0), t: t0 + 8 });
  check('ingest: точка из очереди, пришедшая после завершения, принята в смену', late.includes('accepted'), late);

  // --- веб-панель (супервайзер) ---------------------------------------------------------------------
  const ov = (await supC.from('v_shift_overview').select('*').eq('shift_id', shiftId).single()).data;
  check('панель: смена видна супервайзеру', !!ov, ov);
  if (FACE_MOCK) check('панель: статус лица смены = mismatch', ov?.face_status === 'mismatch', ov?.face_status);
  const pts = (await supC.from('track_points').select('id').eq('shift_id', shiftId)).data ?? [];
  check('панель: 7 точек трека (6 + поздняя), без дубля', pts.length === 7, pts.length);
  const signed = await supC.storage.from('selfies').createSignedUrl(`${workerId}/${shiftId}_start_1.jpg`, 300);
  const img = signed.data ? await fetch(signed.data.signedUrl) : null;
  check('Storage: супервайзер открывает селфи по signed URL', img?.status === 200, signed.error?.message ?? img?.status);
  const ev = (await supC.from('shift_events').select('type').eq('shift_id', shiftId)).data ?? [];
  if (FACE_MOCK) check('события: face_mismatch записан', ev.some((e: any) => e.type === 'face_mismatch'), ev);
  const month = new Date().toISOString().slice(0, 10);
  const ts = await supC.rpc('timesheet', { p_month: month });
  const mine = (ts.data ?? []).filter((r: any) => r.employee_id === workerId && (r.codes ?? []).length > 0);
  check('табель: строка сотрудника с кодами', mine.length > 0 && (!FACE_MOCK || mine.some((r: any) => r.codes.includes('ЛН'))), mine);

  // --- админские функции ----------------------------------------------------------------------------
  const newPin = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const rp = await admC.functions.invoke('reset-pin', { body: { employee_id: workerId, pin: newPin } });
  check('reset-pin: PIN сменён', rp.data?.ok === true, rp.error?.message ?? rp.data);
  const relog = await createClient(URL, ANON, opts).auth.signInWithPassword({ email: workerEmail, password: newPin });
  check('вход с новым PIN', !relog.error, relog.error?.message);
  const revoked = await sdkPoint(token, { ...CENTER, t: Math.floor(Date.now() / 1000) + 5 });
  check('после сброса PIN старый токен устройства отозван', revoked.includes('rejected'), revoked);

  const bad = await fetch(`${URL}/functions/v1/cleanup-selfies`, { method: 'POST', headers: { 'x-cron-secret': 'wrong-secret-0000' } });
  check('cleanup-selfies: чужой секрет → 403', bad.status === 403, bad.status);
  if (CRON) {
    const good = await fetch(`${URL}/functions/v1/cleanup-selfies`, { method: 'POST', headers: { 'x-cron-secret': CRON } });
    const body = await good.json().catch(() => null);
    check('cleanup-selfies: верный секрет → ok', good.status === 200 && body?.ok === true, body);
  }

  await cleanup();
  const failed = results.filter((r) => !r.ok);
  console.log(`\nИтого: ${results.length - failed.length} из ${results.length} проверок пройдено.`);
  if (failed.length) process.exit(1);
}

main().catch(async (e) => {
  console.error('Сбой прогона:', e.message);
  await cleanup().catch(() => {});
  process.exit(1);
});
