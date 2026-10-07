import { supabase } from './supabase';

// ВАЖНО: тот же формат, что в supabase/functions/_shared/employee.ts — меняйте в обоих местах.
export const WORKER_EMAIL_DOMAIN = 'staff.example.com';
export const workerEmail = (tab: string) => `t-${tab.trim().toLowerCase()}@${WORKER_EMAIL_DOMAIN}`;

export const isValidTab = (tab: string) => /^[0-9A-Za-z_-]{1,20}$/.test(tab.trim());
export const isValidPin = (pin: string) => /^[0-9]{6}$/.test(pin);

export async function signIn(tab: string, pin: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const { error } = await supabase.auth.signInWithPassword({ email: workerEmail(tab), password: pin });
  if (!error) return { ok: true };
  if (/invalid login credentials/i.test(error.message)) return { ok: false, message: 'Неверный табельный номер или PIN' };
  if (/network|fetch/i.test(error.message)) return { ok: false, message: 'Нет связи с сервером. Проверьте интернет.' };
  return { ok: false, message: `Не удалось войти: ${error.message}` };
}
