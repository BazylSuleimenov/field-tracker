// verify-face: обработчик на настоящих SQL-функциях локальной БД, CompreFace — подменён.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compareFaces, type FaceResult, interpretVerification } from '../../supabase/functions/_shared/compreface.ts';
import { makeVerifyFaceHandler } from '../../supabase/functions/_shared/verify-face-handler.ts';
import { asService, Fixtures, makeFixtures, makeUser, makeWorkerWithDevice, one, pool, putObject, q, rpc, startShiftAt } from '../local/helpers';

let f: Fixtures;
let sup: { id: string };
beforeAll(async () => {
  f = await makeFixtures();
  sup = await makeUser(f, { role: 'supervisor' });
});
afterAll(() => pool.end());

function handlerFor(uid: string | null, compareResult: FaceResult, opts: { missingFile?: boolean } = {}) {
  const calls: string[] = [];
  const handler = makeVerifyFaceHandler({
    getUserId: async () => uid,
    rpc: (fn, args) => asService(async (c) => {
      const names = Object.keys(args);
      const r = await c.query(`select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`, Object.values(args));
      return r.rows[0].r;
    }),
    download: async (bucket, path) => {
      calls.push(`${bucket}/${path}`);
      return opts.missingFile && bucket === 'selfies' ? null : new Uint8Array([1, 2, 3]);
    },
    compare: async () => compareResult,
  });
  return { handler, calls };
}

const post = (body: unknown) => new Request('https://x/verify-face', { method: 'POST', body: JSON.stringify(body) });

async function workerOnShift(withReference = true) {
  const w = await makeWorkerWithDevice(f);
  if (withReference) {
    await putObject('face-references', `${w.id}/ref.jpg`);
    const s = await rpc(w.id, 'submit_face_reference', { p_storage_path: `${w.id}/ref.jpg` });
    await rpc(sup.id, 'approve_face_reference', { p_id: s.reference_id, p_approve: true });
  }
  const r = await startShiftAt(w.id, w.token);
  const path = `${w.id}/${r.shift.id}_start_1.jpg`;
  await putObject('selfies', path);
  return { ...w, shiftId: r.shift.id as string, path };
}

describe('verify-face (обработчик)', () => {
  it('совпадение и несовпадение выглядят для сотрудника одинаково — accepted', async () => {
    const a = await workerOnShift();
    const ok = await handlerFor(a.id, { faces_count: 1, similarity: 0.95, error: null }).handler(post({ shift_id: a.shiftId, kind: 'start', storage_path: a.path }));
    expect(await ok.json()).toEqual({ status: 'accepted' });

    const b = await workerOnShift();
    const bad = await handlerFor(b.id, { faces_count: 1, similarity: 0.3, error: null }).handler(post({ shift_id: b.shiftId, kind: 'start', storage_path: b.path }));
    expect(await bad.json()).toEqual({ status: 'accepted' });
    expect((await one(`select status from face_checks where shift_id = $1`, [b.shiftId])).status).toBe('mismatch');
  });

  it('нет лица → retake; сервис упал → error (можно повторить)', async () => {
    const a = await workerOnShift();
    const r1 = await handlerFor(a.id, { faces_count: 0, similarity: null, error: null }).handler(post({ shift_id: a.shiftId, kind: 'start', storage_path: a.path }));
    expect(await r1.json()).toEqual({ status: 'retake' });
    const r2 = await handlerFor(a.id, { faces_count: null, similarity: null, error: 'timeout' }).handler(post({ shift_id: a.shiftId, kind: 'start', storage_path: a.path }));
    expect(await r2.json()).toEqual({ status: 'error' });
    expect((await one(`select status, attempt from face_checks where shift_id = $1`, [a.shiftId]))).toEqual({ status: 'error', attempt: 2 });
  });

  it('без эталона → accepted, в БД no_reference, CompreFace не вызывается', async () => {
    const a = await workerOnShift(false);
    const { handler, calls } = handlerFor(a.id, { faces_count: 1, similarity: 0.99, error: null });
    const res = await handler(post({ shift_id: a.shiftId, kind: 'start', storage_path: a.path }));
    expect(await res.json()).toEqual({ status: 'accepted' });
    expect(calls).toEqual([]);
    expect((await one(`select status from face_checks where shift_id = $1`, [a.shiftId])).status).toBe('no_reference');
  });

  it('файл не скачался → error', async () => {
    const a = await workerOnShift();
    const res = await handlerFor(a.id, { faces_count: 1, similarity: 0.9, error: null }, { missingFile: true })
      .handler(post({ shift_id: a.shiftId, kind: 'start', storage_path: a.path }));
    expect(await res.json()).toEqual({ status: 'error' });
  });

  it('без JWT → 401; чужая смена → 403; кривой запрос → 400', async () => {
    const a = await workerOnShift();
    const other = await makeWorkerWithDevice(f);
    expect((await handlerFor(null, { faces_count: 1, similarity: 1, error: null }).handler(post({}))).status).toBe(401);
    expect((await handlerFor(other.id, { faces_count: 1, similarity: 1, error: null }).handler(post({ shift_id: a.shiftId, kind: 'start', storage_path: a.path }))).status).toBe(403);
    expect((await handlerFor(a.id, { faces_count: 1, similarity: 1, error: null }).handler(post({ shift_id: a.shiftId, kind: 'middle', storage_path: a.path }))).status).toBe(400);
    const notJson = new Request('https://x', { method: 'POST', body: 'nope' });
    expect((await handlerFor(a.id, { faces_count: 1, similarity: 1, error: null }).handler(notJson)).status).toBe(400);
    // проверка не создалась
    expect(await q(`select 1 from face_checks where shift_id = $1`, [a.shiftId])).toHaveLength(0);
  });
});

describe('CompreFace клиент', () => {
  const okBody = (sims: number[]) => ({ result: [{ source_image_face: {}, face_matches: sims.map((s) => ({ similarity: s })) }] });

  it('interpretVerification: одно лицо, несколько лиц, ни одного, 400 no face, 500', () => {
    expect(interpretVerification(200, okBody([0.97]))).toEqual({ faces_count: 1, similarity: 0.97, error: null });
    expect(interpretVerification(200, okBody([0.2, 0.9]))).toEqual({ faces_count: 2, similarity: 0.9, error: null });
    expect(interpretVerification(200, okBody([]))).toEqual({ faces_count: 0, similarity: null, error: null });
    expect(interpretVerification(400, { message: 'No face is found in the given image', code: 28 }).error).toBe('no_face');
    expect(interpretVerification(500, { message: 'boom' }).error).toBe('http_500');
    expect(interpretVerification(401, null).error).toBe('http_401');
  });

  it('compareFaces: шлёт multipart с x-api-key, повторяет на 5xx и сетевых ошибках', async () => {
    const seen: { url: string; key: string | null; fields: string[] }[] = [];
    let call = 0;
    const fetchFn = (async (url: string, init: RequestInit) => {
      call += 1;
      const form = init.body as FormData;
      seen.push({ url, key: new Headers(init.headers).get('x-api-key'), fields: [...form.keys()] });
      if (call === 1) throw new Error('ECONNRESET');
      if (call === 2) return new Response(JSON.stringify({ message: 'busy' }), { status: 503 });
      return new Response(JSON.stringify(okBody([0.91])), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await compareFaces(new Uint8Array([1]), new Uint8Array([2]), {
      url: 'https://face.example.kz/', apiKey: 'k', fetchFn, retries: 2, sleep: async () => {},
    });
    expect(r).toEqual({ faces_count: 1, similarity: 0.91, error: null });
    expect(seen[0]).toEqual({ url: 'https://face.example.kz/api/v1/verification/verify', key: 'k', fields: ['source_image', 'target_image'] });
    expect(call).toBe(3);
  });

  it('compareFaces: 4xx не повторяет; таймаут → timeout', async () => {
    let calls = 0;
    const fetch400 = (async () => { calls += 1; return new Response(JSON.stringify({ message: 'No face is found' }), { status: 400 }); }) as unknown as typeof fetch;
    expect((await compareFaces(new Uint8Array(), new Uint8Array(), { url: 'u', apiKey: 'k', fetchFn: fetch400, sleep: async () => {} })).error).toBe('no_face');
    expect(calls).toBe(1);

    const hang = ((_u: string, init: RequestInit) => new Promise((_, rej) => {
      init.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    })) as unknown as typeof fetch;
    const r = await compareFaces(new Uint8Array(), new Uint8Array(), { url: 'u', apiKey: 'k', fetchFn: hang, timeoutMs: 20, retries: 0 });
    expect(r.error).toBe('timeout');
  });
});
