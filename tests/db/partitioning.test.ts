import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asService, Fixtures, HOME, makeFixtures, makeWorkerWithDevice, one, pool, q, startShiftAt,
} from '../local/helpers';

let f: Fixtures;
let worker: Awaited<ReturnType<typeof makeWorkerWithDevice>>;
let shiftId: string;

beforeAll(async () => {
  f = await makeFixtures();
  worker = await makeWorkerWithDevice(f);
  const started = await startShiftAt(worker.id, worker.token);
  shiftId = started.shift.id as string;
});
afterAll(() => pool.end());

async function insertPoint(recordedAt: string): Promise<{ id: string; partition: string }> {
  return asService(async (c) => {
    const r = await c.query(
      `insert into public.track_points (shift_id, employee_id, recorded_at, point, accuracy_m)
       values ($1, $2, $3, extensions.st_setsrid(extensions.st_makepoint($4, $5), 4326)::extensions.geography, 10)
       returning id::text, tableoid::regclass::text as partition`,
      [shiftId, worker.id, recordedAt, HOME.lng, HOME.lat],
    );
    return r.rows[0];
  });
}

describe('track_points: месячные партиции', () => {
  it('родитель разделён по recorded_at, PK и unique включают ключ раздела', async () => {
    const parent = await one<{ relkind: string }>(`select relkind from pg_class where oid = 'public.track_points'::regclass`);
    expect(parent.relkind).toBe('p');

    const constraints = await q<{ name: string; definition: string }>(
      `select conname as name, pg_get_constraintdef(oid) as definition
       from pg_constraint where conrelid = 'public.track_points'::regclass and contype in ('p', 'u')
       order by contype`,
    );
    expect(constraints.map((x) => x.definition)).toContain('PRIMARY KEY (id, recorded_at)');
    expect(constraints.map((x) => x.definition)).toContain('UNIQUE (shift_id, recorded_at)');
  });

  it('текущий и предыдущий месяцы маршрутизируются в разные разделы', async () => {
    const rows = await asService(async (c) => (await c.query(
      `select
         to_char(date_trunc('month', now(), 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SSOF') as current_start,
         to_char(date_trunc('month', now(), 'UTC') - interval '1 second', 'YYYY-MM-DD"T"HH24:MI:SSOF') as previous_end,
         to_char(date_trunc('month', now(), 'UTC'), 'YYYYMM') as current_name,
         to_char(date_trunc('month', now(), 'UTC') - interval '1 month', 'YYYYMM') as previous_name`,
    )).rows[0]);

    const previous = await insertPoint(rows.previous_end);
    const current = await insertPoint(rows.current_start);
    expect(previous.partition).toBe(`track_points_${rows.previous_name}`);
    expect(current.partition).toBe(`track_points_${rows.current_name}`);
  });

  it('дубликат shift_id + recorded_at запрещён независимо от id', async () => {
    const ts = new Date(Date.now() - 12_345).toISOString();
    await insertPoint(ts);
    await expect(insertPoint(ts)).rejects.toThrow(/duplicate key/);
  });

  it('default сохраняет точку пропущенного месяца, а обслуживание сообщает о ней', async () => {
    const future = await one<{ ts: string; partition_name: string }>(
      `select
         (date_trunc('month', now(), 'UTC') + interval '5 months 1 day')::text as ts,
         'track_points_' || to_char(date_trunc('month', now(), 'UTC') + interval '5 months', 'YYYYMM') as partition_name`,
    );
    const point = await insertPoint(future.ts);
    expect(point.partition).toBe('track_points_default');

    const blocked = await asService(async (c) => (await c.query(
      `select public.ensure_track_points_partitions(5) as r`,
    )).rows[0].r);
    expect(blocked.ok).toBe(false);
    expect(blocked.skipped).toContain(`${future.partition_name}:default_not_empty`);

    await q(`delete from public.track_points where id = $1`, [point.id]);
    const created = await asService(async (c) => (await c.query(
      `select public.ensure_track_points_partitions(5) as r`,
    )).rows[0].r);
    expect(created.ok).toBe(true);
    expect(created.created).toContain(future.partition_name);

    const routed = await insertPoint(future.ts);
    expect(routed.partition).toBe(future.partition_name);
  });

  it('служебный статус доступен service_role и перечисляет default', async () => {
    const rows = await asService(async (c) => (await c.query(
      `select * from public.track_points_partition_status()`,
    )).rows);
    expect(rows.some((r) => r.partition_name === 'track_points_default')).toBe(true);
  });
});
