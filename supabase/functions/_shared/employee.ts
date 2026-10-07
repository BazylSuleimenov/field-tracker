// Учётки сотрудников. Чистый модуль.
//
// Сотрудник входит по табельному номеру и PIN. Под капотом — Supabase Auth с синтетическим email.
// Домен example.com зарезервирован IANA: письма на него никогда не уйдут, а валидацию email он проходит.
// ВАЖНО: тот же формат продублирован в mobile/src/lib/auth.ts — меняйте в обоих местах.

export const WORKER_EMAIL_DOMAIN = 'staff.example.com';

export function workerEmail(tabNumber: string): string {
  return `t-${tabNumber.trim().toLowerCase()}@${WORKER_EMAIL_DOMAIN}`;
}

export type Role = 'worker' | 'supervisor' | 'admin';

export interface NewEmployeeInput {
  tab_number?: string;
  full_name?: string;
  role?: Role;
  pin?: string;
  email?: string;
  password?: string;
  schedule_id?: string | null;
  zone_id?: string | null;
  supervisor_id?: string | null;
}

export interface NewEmployee {
  tab_number: string;
  full_name: string;
  role: Role;
  email: string;
  password: string;
  schedule_id: string | null;
  zone_id: string | null;
  supervisor_id: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const optUuid = (v: string | null | undefined) => (v ? (UUID.test(v) ? v : undefined) : null);

export const isValidPin = (pin: unknown): pin is string => typeof pin === 'string' && /^[0-9]{6}$/.test(pin);

export function validateNewEmployee(input: NewEmployeeInput): { ok: true; value: NewEmployee } | { ok: false; error: string } {
  const tab = (input.tab_number ?? '').trim();
  const name = (input.full_name ?? '').trim();
  const role: Role = input.role ?? 'worker';
  if (!/^[0-9A-Za-z_-]{1,20}$/.test(tab)) return { ok: false, error: 'BAD_TAB_NUMBER' };
  if (name.length < 3 || name.length > 200) return { ok: false, error: 'BAD_FULL_NAME' };
  if (!['worker', 'supervisor', 'admin'].includes(role)) return { ok: false, error: 'BAD_ROLE' };

  const schedule_id = optUuid(input.schedule_id);
  const zone_id = optUuid(input.zone_id);
  const supervisor_id = optUuid(input.supervisor_id);
  if (schedule_id === undefined || zone_id === undefined || supervisor_id === undefined) {
    return { ok: false, error: 'BAD_REFERENCE' };
  }

  if (role === 'worker') {
    if (!isValidPin(input.pin)) return { ok: false, error: 'BAD_PIN' };
    return {
      ok: true,
      value: { tab_number: tab, full_name: name, role, email: workerEmail(tab), password: input.pin, schedule_id, zone_id, supervisor_id },
    };
  }

  const email = (input.email ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: 'BAD_EMAIL' };
  if (typeof input.password !== 'string' || input.password.length < 8) return { ok: false, error: 'BAD_PASSWORD' };
  return {
    ok: true,
    value: { tab_number: tab, full_name: name, role, email, password: input.password, schedule_id, zone_id, supervisor_id },
  };
}
