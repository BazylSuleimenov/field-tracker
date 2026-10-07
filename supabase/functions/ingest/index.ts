// Приём точек Traccar SDK (протокол OsmAnd). Публичная функция: verify_jwt = false (config.toml).
// Сотрудника узнаём по параметру id = device_token. Логика — в SQL ingest_point.
import { makeIngestHandler } from '../_shared/ingest-handler.ts';
import { serviceClient } from '../_shared/supabase.ts';

const supabase = serviceClient();

const handler = makeIngestHandler({
  ingestPoint: async (args) => {
    const { data, error } = await supabase.rpc('ingest_point', args);
    if (error) throw new Error(error.message);
    return String(data);
  },
  log: (msg) => console.log(msg),
});

Deno.serve(handler);
