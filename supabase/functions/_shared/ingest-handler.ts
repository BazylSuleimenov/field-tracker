// Обработчик Edge Function ingest. Зависимости внедряются — так его можно тестировать без Supabase.
//
// ГЛАВНОЕ ПРАВИЛО: 200 на любой окончательный отказ. Traccar SDK держит FIFO-очередь и повторяет
// первую точку, пока не получит 2xx; ответ 4xx заблокировал бы телефон навсегда.
// 503 — только когда БД недоступна (временная ошибка): SDK повторит позже, и это правильно.

import { collectParams, type IngestArgs, toIngestArgs, tokenSuffix } from './osmand.ts';

export interface IngestDeps {
  /** Вызов SQL-функции ingest_point под service_role. Бросает исключение, если БД недоступна. */
  ingestPoint: (args: IngestArgs) => Promise<string>;
  log?: (msg: string) => void;
}

const PUBLIC_RESULTS = new Set(['accepted', 'duplicate', 'heartbeat']);

/** Что отдаём в теле ответа: известный вид результата или «rejected». */
export function responseBody(result: string): string {
  if (PUBLIC_RESULTS.has(result)) return result;
  if (result === 'heartbeat_no_shift') return 'heartbeat';
  return 'rejected';
}

export function makeIngestHandler(deps: IngestDeps) {
  const log = deps.log ?? (() => {});
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST' && req.method !== 'GET') {
      return new Response('rejected', { status: 200 });
    }

    let args: IngestArgs;
    try {
      args = toIngestArgs(await collectParams(req));
    } catch (e) {
      log(`ingest unparsable: ${(e as Error).message}`);
      return new Response('rejected', { status: 200 });
    }

    try {
      const result = await deps.ingestPoint(args);
      if (result.startsWith('rejected:')) {
        log(`ingest ${tokenSuffix(args.p_token)} ${result}`);
      }
      // Тело — только вид результата (accepted / duplicate / heartbeat / rejected), без причины отказа:
      // причина видна в ingest_rejects, наружу её не отдаём.
      return new Response(responseBody(result), { status: 200 });
    } catch (e) {
      log(`ingest ${tokenSuffix(args.p_token)} db_error: ${(e as Error).message}`);
      return new Response('retry', { status: 503 });
    }
  };
}
