// Клиент сервиса Verification CompreFace. Чистый модуль (fetch внедряется).
// API: POST {url}/api/v1/verification/verify, multipart: source_image, target_image; заголовок x-api-key.
// source_image = эталон, target_image = селфи. Число элементов result[0].face_matches = число лиц на селфи.

export interface FaceResult {
  faces_count: number | null;
  similarity: number | null;
  /** null — сверка состоялась; 'no_face' — на фото нет лица; иное — техническая ошибка */
  error: string | null;
  error_detail?: string;
}

/** Разбор ответа CompreFace в сырые данные для face_verify_record. */
export function interpretVerification(status: number, body: unknown): FaceResult {
  const b = (body ?? {}) as Record<string, unknown>;
  if (status >= 200 && status < 300) {
    const result = Array.isArray(b.result) ? (b.result as Record<string, unknown>[]) : [];
    const matches = result.length > 0 && Array.isArray(result[0].face_matches)
      ? (result[0].face_matches as Record<string, unknown>[])
      : [];
    if (matches.length === 0) return { faces_count: 0, similarity: null, error: null };
    // при нескольких лицах берём наибольшее сходство (статус всё равно будет multiple_faces)
    const sims = matches.map((m) => Number(m.similarity)).filter((n) => Number.isFinite(n));
    return { faces_count: matches.length, similarity: sims.length ? Math.max(...sims) : null, error: null };
  }
  const message = String(b.message ?? b.error ?? '');
  // CompreFace отвечает 400 «No face is found in the given image» — для эталона или селфи
  if (status === 400 && /no face/i.test(message)) {
    return { faces_count: 0, similarity: null, error: 'no_face', error_detail: message.slice(0, 200) };
  }
  return { faces_count: null, similarity: null, error: `http_${status}`, error_detail: message.slice(0, 200) };
}

export interface CompareOptions {
  url: string;
  apiKey: string;
  timeoutMs?: number;
  retries?: number;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** Сверка эталона и селфи. Повторяет только при сетевых ошибках и 5xx. */
export async function compareFaces(reference: Uint8Array, selfie: Uint8Array, opts: CompareOptions): Promise<FaceResult> {
  const fetchFn = opts.fetchFn ?? fetch;
  const retries = opts.retries ?? 2;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const endpoint = `${opts.url.replace(/\/+$/, '')}/api/v1/verification/verify`;
  let last: FaceResult = { faces_count: null, similarity: null, error: 'unknown' };

  for (let attempt = 0; attempt <= retries; attempt++) {
    const form = new FormData();
    // копия в новый Uint8Array гарантирует обычный ArrayBuffer (требование типов Blob)
    form.append('source_image', new Blob([new Uint8Array(reference)], { type: 'image/jpeg' }), 'reference.jpg');
    form.append('target_image', new Blob([new Uint8Array(selfie)], { type: 'image/jpeg' }), 'selfie.jpg');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 8000);
    try {
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: { 'x-api-key': opts.apiKey },
        body: form,
        signal: ctrl.signal,
      });
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        body = null;
      }
      last = interpretVerification(res.status, body);
      if (res.status < 500) return last;
    } catch (e) {
      last = {
        faces_count: null,
        similarity: null,
        error: (e as Error).name === 'AbortError' ? 'timeout' : 'network',
        error_detail: String((e as Error).message ?? '').slice(0, 200),
      };
    } finally {
      clearTimeout(timer);
    }
    if (attempt < retries) await sleep(500 * (attempt + 1));
  }
  return last;
}
