// Общие помощники для Edge Functions (только Deno).
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

/** Секретный ключ: новые проекты дают SUPABASE_SECRET_KEYS (JSON-словарь), старые — SUPABASE_SERVICE_ROLE_KEY.
 * Новый ключ берём первым: в проекте с отключёнными legacy-ключами старый уже не работает. */
function secretKey(): string | undefined {
  const dict = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (dict) {
    try {
      const parsed = JSON.parse(dict) as Record<string, string>;
      const key = parsed.default ?? Object.values(parsed)[0];
      if (key) return key;
    } catch {
      // не JSON — пробуем legacy-ключ
    }
  }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? undefined;
}

export function serviceClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL');
  const key = secretKey();
  if (!url || !key) throw new Error('SUPABASE_URL / секретный ключ не заданы');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** uid пользователя из заголовка Authorization (JWT проверяет сервер Auth). */
export async function userIdFromRequest(client: SupabaseClient, req: Request): Promise<string | null> {
  const header = req.headers.get('Authorization') ?? '';
  const token = header.replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;
  const { data, error } = await client.auth.getUser(token);
  if (error || !data.user) return null;
  return data.user.id;
}

/** Роль вызывающего из employees (только активные). */
export async function roleOf(client: SupabaseClient, uid: string): Promise<string | null> {
  const { data } = await client.from('employees').select('role, is_active').eq('id', uid).maybeSingle();
  return data && data.is_active ? (data.role as string) : null;
}

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'content-type': 'application/json' },
  });
}

/** Обёртка: CORS preflight и перехват неожиданных ошибок. */
export function withCors(handler: (req: Request) => Promise<Response>) {
  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
    try {
      const res = await handler(req);
      for (const [k, v] of Object.entries(corsHeaders)) res.headers.set(k, v);
      return res;
    } catch (e) {
      console.error('unhandled', (e as Error).message);
      return json({ error: 'INTERNAL' }, 500);
    }
  };
}
