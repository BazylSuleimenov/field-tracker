import { createClient } from '@supabase/supabase-js';

export const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL ?? '';
const KEY = import.meta.env.VITE_SUPABASE_ANON_KEY ?? '';

export const isConfigured = SUPABASE_URL.startsWith('http') && KEY.length > 20;

// Без сгенерированных типов БД: строки представлений типизированы вручную в types.ts.
export const supabase = createClient(SUPABASE_URL || 'https://not-configured.invalid', KEY || 'not-configured', {
  auth: { persistSession: true, autoRefreshToken: true },
});

/** Signed URL на 5 минут для фото из приватного бакета. */
export async function signedUrl(bucket: 'selfies' | 'face-references', path: string | null | undefined): Promise<string | null> {
  if (!path) return null;
  const { data } = await supabase.storage.from(bucket).createSignedUrl(path, 300);
  return data?.signedUrl ?? null;
}

/** RPC, возвращающая {ok, ...} или {ok:false, error}. */
export async function rpc<T = Record<string, unknown>>(fn: string, args: Record<string, unknown> = {}): Promise<{ ok: true } & T | { ok: false; error: string }> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) return { ok: false, error: error.message };
  return data as { ok: true } & T;
}
