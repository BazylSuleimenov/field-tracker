// Обработчик Edge Function verify-face. Зависимости внедряются — так его можно тестировать без Supabase.
//
// Сотруднику НЕ сообщаем, совпало лицо или нет (SPEC §4.3 п. 5). Ответ приложению:
//   accepted — фото принято (совпало, не совпало, нет эталона — неважно);
//   retake   — лицо не найдено или лиц несколько: попросить переснять;
//   error    — временная ошибка: приложение повторит позже.

import type { FaceResult } from './compreface.ts';

export type ClientStatus = 'accepted' | 'retake' | 'error';

export interface VerifyFaceDeps {
  getUserId: (req: Request) => Promise<string | null>;
  rpc: (fn: string, args: Record<string, unknown>) => Promise<any>;
  download: (bucket: string, path: string) => Promise<Uint8Array | null>;
  compare: (reference: Uint8Array, selfie: Uint8Array) => Promise<FaceResult>;
  log?: (msg: string) => void;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function toClientStatus(dbStatus: string): ClientStatus {
  if (dbStatus === 'no_face' || dbStatus === 'multiple_faces') return 'retake';
  if (dbStatus === 'error' || dbStatus === 'pending') return 'error';
  return 'accepted';
}

export function makeVerifyFaceHandler(deps: VerifyFaceDeps) {
  const log = deps.log ?? (() => {});
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405);

    const uid = await deps.getUserId(req);
    if (!uid) return json({ error: 'UNAUTHORIZED' }, 401);

    let body: { shift_id?: string; kind?: string; storage_path?: string };
    try {
      body = await req.json();
    } catch {
      return json({ error: 'BAD_REQUEST' }, 400);
    }
    const { shift_id, kind, storage_path } = body;
    if (!shift_id || (kind !== 'start' && kind !== 'end') || !storage_path) {
      return json({ error: 'BAD_REQUEST' }, 400);
    }

    const base = { p_employee_id: uid, p_shift_id: shift_id, p_kind: kind, p_storage_path: storage_path };
    const prep = await deps.rpc('face_verify_prepare', base);
    if (!prep?.ok) {
      const code = prep?.error ?? 'UNKNOWN';
      if (code === 'FORBIDDEN') return json({ error: code }, 403);
      // окончательный результат уже есть — для сотрудника это просто «принято»
      if (code === 'ALREADY_FINAL' || code === 'TOO_MANY_ATTEMPTS') return json({ status: 'accepted' });
      return json({ error: code }, 400);
    }

    const record = async (r: FaceResult, referenceId: string | null) => {
      const res = await deps.rpc('face_verify_record', {
        ...base,
        p_reference_id: referenceId,
        p_faces_count: r.faces_count,
        p_similarity: r.similarity,
        p_error: r.error,
        p_error_detail: r.error_detail ?? null,
      });
      if (!res?.ok) return json({ status: 'accepted' });
      return json({ status: toClientStatus(res.status) });
    };

    if (!prep.reference_id) {
      return record({ faces_count: null, similarity: null, error: 'no_reference' }, null);
    }

    const [reference, selfie] = await Promise.all([
      deps.download('face-references', prep.reference_path),
      deps.download('selfies', storage_path),
    ]);
    if (!reference || !selfie) {
      log(`verify-face download_failed shift=${shift_id} kind=${kind}`);
      return record({ faces_count: null, similarity: null, error: 'download_failed' }, prep.reference_id);
    }

    const result = await deps.compare(reference, selfie);
    if (result.error && result.error !== 'no_face') {
      log(`verify-face compreface ${result.error} shift=${shift_id} kind=${kind}`);
    }
    return record(result, prep.reference_id);
  };
}
