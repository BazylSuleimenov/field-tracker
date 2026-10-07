// Сверка селфи с утверждённым эталоном через CompreFace. Требует JWT сотрудника.
// Секреты: COMPREFACE_URL, COMPREFACE_API_KEY (supabase secrets set ...).
import { compareFaces } from '../_shared/compreface.ts';
import { serviceClient, userIdFromRequest, withCors } from '../_shared/supabase.ts';
import { makeVerifyFaceHandler } from '../_shared/verify-face-handler.ts';

const supabase = serviceClient();
const COMPREFACE_URL = Deno.env.get('COMPREFACE_URL') ?? '';
const COMPREFACE_API_KEY = Deno.env.get('COMPREFACE_API_KEY') ?? '';

const handler = makeVerifyFaceHandler({
  getUserId: (req) => userIdFromRequest(supabase, req),
  rpc: async (fn, args) => {
    const { data, error } = await supabase.rpc(fn, args);
    if (error) throw new Error(error.message);
    return data;
  },
  download: async (bucket, path) => {
    const { data, error } = await supabase.storage.from(bucket).download(path);
    if (error || !data) return null;
    return new Uint8Array(await data.arrayBuffer());
  },
  compare: (reference, selfie) => {
    if (!COMPREFACE_URL || !COMPREFACE_API_KEY) {
      return Promise.resolve({ faces_count: null, similarity: null, error: 'not_configured' });
    }
    return compareFaces(reference, selfie, { url: COMPREFACE_URL, apiKey: COMPREFACE_API_KEY, timeoutMs: 8000, retries: 2 });
  },
  log: (msg) => console.log(msg),
});

Deno.serve(withCors(handler));
