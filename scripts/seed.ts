// Тестовые данные в облачный dev-проект Supabase (только тестовые, без реальных людей).
//   npx tsx scripts/seed.ts --lat 51.1282 --lng 71.4305
// Нужны в .env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
// Создаёт: график 08–17 пн–пт, зону А (квадрат 500 м вокруг точки), зону Б (3,5 км севернее),
// админа, супервайзера и сотрудников 1001–1003. У 1001–1002 согласия приняты, у 1003 — нет.
// Повторный запуск ничего не дублирует. Логины и пароли пишутся в .env.local (он в .gitignore).
import { randomInt, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { arg, offset, parseLatLng, squarePolygon } from './lib/geo';
import { loadEnv } from './lib/env';

loadEnv();
const args = process.argv.slice(2);
const center = parseLatLng(args);
const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('Заполните SUPABASE_URL и SUPABASE_SERVICE_ROLE_KEY в .env');
  process.exit(1);
}
// без сгенерированных типов БД
const supabase: any = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const workerEmail = (tab: string) => `t-${tab.toLowerCase()}@staff.example.com`;

async function must<T = any>(p: PromiseLike<{ data: T; error: any }>, what: string): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
}

async function upsertZone(name: string, poly: ReturnType<typeof squarePolygon>, buffer: number): Promise<string> {
  const existing = await must(supabase.from('work_zones').select('id').eq('name', name).maybeSingle(), `зона ${name}`);
  const wkt = `SRID=4326;POLYGON((${poly.coordinates[0].map(([x, y]) => `${x} ${y}`).join(',')}))`;
  if (existing) {
    await must(supabase.from('work_zones').update({ area: wkt, buffer_m: buffer, is_active: true }).eq('id', existing.id), `зона ${name}`);
    return existing.id;
  }
  const row = await must(supabase.from('work_zones').insert({ name, area: wkt, buffer_m: buffer }).select('id').single(), `зона ${name}`);
  return row.id;
}

interface Person {
  tab: string;
  name: string;
  role: 'worker' | 'supervisor' | 'admin';
  email: string;
  password: string;
  consents: boolean;
}

async function ensureUser(p: Person, scheduleId: string, zoneId: string): Promise<'created' | 'exists'> {
  const existing = await must(supabase.from('employees').select('id').eq('tab_number', p.tab).maybeSingle(), `сотрудник ${p.tab}`);
  if (existing) return 'exists';
  const { data, error } = await supabase.auth.admin.createUser({ email: p.email, password: p.password, email_confirm: true });
  if (error || !data.user) throw new Error(`auth ${p.tab}: ${error?.message}`);
  const now = new Date().toISOString();
  await must(supabase.from('employees').insert({
    id: data.user.id, tab_number: p.tab, full_name: p.name, role: p.role,
    schedule_id: p.role === 'worker' ? scheduleId : null, zone_id: p.role === 'worker' ? zoneId : null,
    pd_consent_at: p.consents ? now : null, bio_consent_at: p.consents ? now : null,
  }), `сотрудник ${p.tab}`);
  return 'created';
}

async function main() {
  let schedule = await must(supabase.from('schedules').select('id').eq('name', 'Стандарт 08:00–17:00').maybeSingle(), 'график');
  schedule ??= await must(supabase.from('schedules').insert({
    name: 'Стандарт 08:00–17:00', start_time: '08:00', end_time: '17:00', workdays: [1, 2, 3, 4, 5],
    late_tolerance_min: 10, early_leave_tolerance_min: 10,
  }).select('id').single(), 'график');

  const zoneA = await upsertZone('Зона А (тест)', squarePolygon(center, 500), 100);
  await upsertZone('Зона Б (тест, далеко)', squarePolygon(offset(center, 0, 3500), 500), 100);

  const pin = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
  const pwd = () => randomBytes(9).toString('base64url');
  const adminEmail = arg(args, 'admin-email', process.env.SEED_ADMIN_EMAIL ?? 'admin@example.com')!;
  const people: Person[] = [
    { tab: 'A1', name: 'Админ Тестовый', role: 'admin', email: adminEmail, password: pwd(), consents: true },
    { tab: 'S1', name: 'Супервайзер Тестовый', role: 'supervisor', email: 'supervisor@example.com', password: pwd(), consents: true },
    { tab: '1001', name: 'Сотрудник Первый', role: 'worker', email: workerEmail('1001'), password: pin(), consents: true },
    { tab: '1002', name: 'Сотрудник Второй', role: 'worker', email: workerEmail('1002'), password: pin(), consents: true },
    { tab: '1003', name: 'Сотрудник Третий', role: 'worker', email: workerEmail('1003'), password: pin(), consents: false },
  ];

  const created: Person[] = [];
  for (const p of people) {
    const r = await ensureUser(p, schedule.id, zoneA);
    console.log(`${p.tab.padEnd(5)} ${p.role.padEnd(10)} ${r === 'created' ? 'создан' : 'уже есть'}`);
    if (r === 'created') created.push(p);
  }

  if (created.length) {
    const envFile = join(import.meta.dirname, '..', '.env.local');
    const lines = created.map((p) =>
      p.role === 'worker'
        ? `SEED_${p.tab}_PIN=${p.password}`
        : `SEED_${p.role.toUpperCase()}_EMAIL=${p.email}\nSEED_${p.role.toUpperCase()}_PASSWORD=${p.password}`);
    const prev = existsSync(envFile) ? readFileSync(envFile, 'utf8') : '';
    writeFileSync(envFile, `${prev}${prev && !prev.endsWith('\n') ? '\n' : ''}# seed ${new Date().toISOString()}\n${lines.join('\n')}\n`);
    console.log('\nДоступы новых учёток (также записаны в .env.local):');
    for (const p of created) {
      console.log(p.role === 'worker' ? `  табельный ${p.tab}, PIN ${p.password}` : `  ${p.role}: ${p.email} / ${p.password}`);
    }
  }
  console.log('\nГотово.');
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
