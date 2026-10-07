// Удаление старых селфи через Storage API (удалять строки storage.objects напрямую нельзя — файлы останутся).
// verify_jwt = false; защита — заголовок x-cron-secret = секрет CRON_SECRET.
import { makeCleanupHandler } from '../_shared/cleanup-handler.ts';
import { serviceClient } from '../_shared/supabase.ts';

const supabase = serviceClient();

Deno.serve(makeCleanupHandler({
  secret: Deno.env.get('CRON_SECRET') ?? '',
  expiredPaths: async (limit) => {
    const { data, error } = await supabase.rpc('expired_selfie_paths', { p_limit: limit });
    if (error) throw new Error(error.message);
    return (data ?? []) as string[];
  },
  remove: async (paths) => {
    const { error } = await supabase.storage.from('selfies').remove(paths);
    if (error) throw new Error(error.message);
  },
}));
