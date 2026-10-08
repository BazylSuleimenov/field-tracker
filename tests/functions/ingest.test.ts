// Edge Function ingest «по-настоящему»: HTTP-запрос как от Traccar SDK → разбор → SQL ingest_point на локальной БД.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeIngestHandler } from '../../supabase/functions/_shared/ingest-handler.ts';
import type { IngestArgs } from '../../supabase/functions/_shared/osmand.ts';
import { asService, Fixtures, HOME, makeFixtures, makeWorkerWithDevice, nowSec, one, pool, q, startShiftAt } from '../local/helpers';

let f: Fixtures;
const logs: string[] = [];

const realHandler = makeIngestHandler({
  ingestPoint: (a: IngestArgs) =>
    asService(async (c) => {
      const r = await c.query(
        `select public.ingest_point(p_token => $1, p_lat => $2, p_lon => $3, p_timestamp => $4, p_accuracy => $5,
           p_altitude => $6, p_speed_knots => $7, p_bearing => $8, p_batt => $9, p_charge => $10, p_alarm => $11) as r`,
        [a.p_token, a.p_lat, a.p_lon, a.p_timestamp, a.p_accuracy, a.p_altitude, a.p_speed_knots, a.p_bearing, a.p_batt, a.p_charge, a.p_alarm],
      );
      return r.rows[0].r as string;
    }),
  log: (m) => logs.push(m),
});

/** Ровно то, что шлёт HttpUploader.kt: POST application/x-www-form-urlencoded. */
function sdkRequest(fields: Record<string, string | number | boolean>) {
  const body = new URLSearchParams(Object.entries(fields).map(([k, v]) => [k, String(v)])).toString();
  return new Request('https://x.supabase.co/functions/v1/ingest', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
}

beforeAll(async () => {
  f = await makeFixtures();
});
afterAll(() => pool.end());

describe('ingest (HTTP)', () => {
  it('форма от SDK → 200 и точка в БД; токен целиком в логи не попадает', async () => {
    const w = await makeWorkerWithDevice(f);
    const r = await startShiftAt(w.id, w.token);
    await q(`update shifts set started_at = now() - interval '10 minutes' where id = $1`, [r.shift.id]);
    const res = await realHandler(sdkRequest({
      id: w.token, lat: HOME.lat, lon: HOME.lng, timestamp: nowSec(-30), accuracy: 8.5, altitude: 350,
      speed: 2.1, bearing: 90, batt: 76, charge: false,
    }));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('accepted');
    const p = await one(`select battery_pct, charging, bearing from track_points where shift_id = $1`, [r.shift.id]);
    expect(p).toMatchObject({ charging: false });
    expect(Number(p.battery_pct)).toBe(76);

    const dup = await realHandler(sdkRequest({ id: w.token, lat: HOME.lat, lon: HOME.lng, timestamp: nowSec(-30), batt: 76 }));
    expect(dup.status).toBe(200);
    expect(await dup.text()).toBe('duplicate');

    const bad = await realHandler(sdkRequest({ id: w.token, lat: 'abc', lon: HOME.lng, timestamp: nowSec(-20) }));
    expect(bad.status).toBe(200);
    expect(await bad.text()).toBe('rejected');
    expect(logs.join('\n')).not.toContain(w.token);
  });

  it('heartbeat без координат → 200', async () => {
    const w = await makeWorkerWithDevice(f);
    await startShiftAt(w.id, w.token);
    const res = await realHandler(sdkRequest({ id: w.token, timestamp: nowSec(), batt: 50 }));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('heartbeat');
  });

  it('мусор, пустой запрос, JSON, GET — всегда 200', async () => {
    for (const req of [
      new Request('https://x/ingest', { method: 'POST', body: '%%%garbage', headers: { 'content-type': 'application/x-www-form-urlencoded' } }),
      new Request('https://x/ingest', { method: 'POST' }),
      new Request('https://x/ingest', { method: 'POST', body: '{not json', headers: { 'content-type': 'application/json' } }),
      new Request(`https://x/ingest?id=${'z'.repeat(40)}&lat=51&lon=71&timestamp=${nowSec()}`),
      new Request('https://x/ingest', { method: 'PUT' }),
    ]) {
      expect((await realHandler(req)).status).toBe(200);
    }
    const rejects = await q(`select reason from ingest_rejects where reason in ('bad_token', 'unknown_token')`);
    expect(rejects.length).toBeGreaterThan(0);
  });

  it('БД недоступна → 503 (SDK повторит позже)', async () => {
    const down = makeIngestHandler({ ingestPoint: async () => { throw new Error('connection refused'); } });
    const res = await down(sdkRequest({ id: 'x'.repeat(48), lat: 51, lon: 71, timestamp: nowSec() }));
    expect(res.status).toBe(503);
  });
});
