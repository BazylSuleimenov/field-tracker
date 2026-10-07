// Удаление селфи старше срока хранения (вызывает n8n раз в сутки). Чистый модуль с внедрёнными зависимостями.

export interface CleanupDeps {
  secret: string;
  expiredPaths: (limit: number) => Promise<string[]>;
  remove: (paths: string[]) => Promise<void>;
}

/** Сравнение без утечки по времени. */
export function safeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export function makeCleanupHandler(deps: CleanupDeps) {
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });
    const given = req.headers.get('x-cron-secret') ?? '';
    if (!deps.secret || deps.secret.length < 16 || !safeEqual(given, deps.secret)) {
      return new Response(JSON.stringify({ error: 'FORBIDDEN' }), { status: 403 });
    }
    let deleted = 0;
    // не больше 10 пачек за вызов, чтобы уложиться во время жизни функции
    for (let round = 0; round < 10; round++) {
      const paths = await deps.expiredPaths(100);
      if (paths.length === 0) break;
      await deps.remove(paths);
      deleted += paths.length;
      if (paths.length < 100) break;
    }
    return new Response(JSON.stringify({ ok: true, deleted }), { headers: { 'content-type': 'application/json' } });
  };
}
