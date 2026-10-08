// Разбор запроса Traccar SDK (протокол OsmAnd). Чистый модуль: работает и в Deno, и в Node (тесты).
// Поля проверены по исходникам traccar-client-sdk v1.1.1 (HttpUploader.kt):
// id, lat, lon, timestamp (секунды), accuracy, altitude, speed (узлы), bearing, batt, charge, alarm.

export interface IngestArgs {
  p_token: string;
  p_lat: number | null;
  p_lon: number | null;
  p_timestamp: string;
  p_accuracy: number | null;
  p_altitude: number | null;
  p_speed_knots: number | null;
  p_bearing: number | null;
  p_batt: number | null;
  p_charge: boolean | null;
  p_alarm: string | null;
}

function num(v: string | null): number | null {
  if (v === null || v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function bool(v: string | null): boolean | null {
  if (v === null) return null;
  const s = v.trim().toLowerCase();
  if (s === 'true' || s === '1') return true;
  if (s === 'false' || s === '0') return false;
  return null;
}

/** Собирает параметры из query и тела (form-urlencoded). Тело важнее query. */
export async function collectParams(req: Request): Promise<URLSearchParams> {
  const url = new URL(req.url);
  const params = new URLSearchParams(url.search);
  if (req.method === 'POST') {
    const type = req.headers.get('content-type') ?? '';
    const text = await req.text();
    if (type.includes('application/json')) {
      try {
        const obj = JSON.parse(text) as Record<string, unknown>;
        for (const [k, v] of Object.entries(obj)) if (v !== null && v !== undefined) params.set(k, String(v));
      } catch {
        // мусорное тело — разберём то, что есть в query
      }
    } else if (text) {
      for (const [k, v] of new URLSearchParams(text)) params.set(k, v);
    }
  }
  return params;
}

/** Координата: пусто — нет координаты (heartbeat), мусор — ошибка (это не heartbeat). */
function coord(v: string | null): number | null {
  if (v === null || v.trim() === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error('bad_coords');
  return n;
}

export function toIngestArgs(params: URLSearchParams): IngestArgs {
  return {
    p_token: (params.get('id') ?? params.get('deviceid') ?? '').trim(),
    p_lat: coord(params.get('lat')),
    p_lon: coord(params.get('lon')),
    p_timestamp: (params.get('timestamp') ?? '').trim(),
    p_accuracy: num(params.get('accuracy')),
    p_altitude: num(params.get('altitude')),
    p_speed_knots: num(params.get('speed')),
    p_bearing: num(params.get('bearing') ?? params.get('heading')),
    p_batt: num(params.get('batt')),
    p_charge: bool(params.get('charge')),
    p_alarm: params.get('alarm'),
  };
}

/** Последние 4 символа токена — единственное, что можно писать в логи. */
export function tokenSuffix(token: string): string {
  return token.length >= 4 ? `…${token.slice(-4)}` : '…';
}
