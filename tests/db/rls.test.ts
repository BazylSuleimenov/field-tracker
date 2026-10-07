import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asAnon, asService, asUser, Fixtures, HOME, ingest, makeFixtures, makeUser, makeWorkerWithDevice, nowSec, pool, putObject,
  q, startShiftAt,
} from '../local/helpers';

let f: Fixtures;
let a: Awaited<ReturnType<typeof makeWorkerWithDevice>> & { shiftId: string };
let b: Awaited<ReturnType<typeof makeWorkerWithDevice>>;
let sup: { id: string };
let admin: { id: string };

beforeAll(async () => {
  f = await makeFixtures();
  const wa = await makeWorkerWithDevice(f);
  const r = await startShiftAt(wa.id, wa.token);
  a = { ...wa, shiftId: r.shift.id };
  await ingest({ token: a.token, lat: HOME.lat, lon: HOME.lng, ts: nowSec(-5) });
  b = await makeWorkerWithDevice(f);
  sup = await makeUser(f, { role: 'supervisor' });
  admin = await makeUser(f, { role: 'admin' });
});
afterAll(() => pool.end());

const count = (uid: string, table: string) =>
  asUser(uid, async (c) => (await c.query(`select count(*)::int as n from ${table}`)).rows[0].n as number);

describe('RLS: сотрудник', () => {
  it('не читает смены, точки, события и проверки лица — даже свои', async () => {
    for (const t of ['shifts', 'track_points', 'shift_events', 'face_checks', 'devices', 'ingest_rejects']) {
      expect(await count(a.id, t), t).toBe(0);
    }
  });

  it('видит только свою строку в employees и только свою зону', async () => {
    expect(await count(a.id, 'employees')).toBe(1);
    const zones = await asUser(a.id, async (c) => (await c.query(`select id from work_zones`)).rows);
    expect(zones.map((z) => z.id)).toEqual([f.zoneA]);
  });

  it('не может писать в track_points, shifts и менять себе роль', async () => {
    await expect(asUser(a.id, (c) => c.query(
      `insert into track_points (shift_id, employee_id, recorded_at, point) values ($1, $2, now(), 'SRID=4326;POINT(71 51)')`,
      [a.shiftId, a.id]))).rejects.toThrow(/permission denied/);
    await expect(asUser(a.id, (c) => c.query(`update shifts set late_minutes = 0 where id = $1`, [a.shiftId])))
      .rejects.toThrow(/permission denied/);
    const upd = await asUser(a.id, (c) => c.query(`update employees set role = 'admin' where id = $1`, [a.id]));
    expect(upd.rowCount).toBe(0);
  });

  it('не может вызвать служебные функции', async () => {
    for (const sql of [
      `select public.ingest_point('x', 1, 1, '1')`,
      `select public.face_verify_record($1, $1, 'start', 'p', null, 1, 0.9, null)`,
      `select public.n8n_detect_events()`,
      `select public.refresh_shift_face_status($1)`,
    ]) {
      await expect(asUser(a.id, (c) => c.query(sql, sql.includes('$1') ? [a.shiftId] : [])), sql).rejects.toThrow(/permission denied/);
    }
  });

  it('timesheet и чужие админские RPC недоступны', async () => {
    await expect(asUser(a.id, (c) => c.query(`select * from public.timesheet(current_date)`))).rejects.toThrow(/FORBIDDEN/);
    const r = await asUser(a.id, async (c) => (await c.query(`select public.revoke_device($1) as r`, [b.id])).rows[0].r);
    expect(r.error).toBe('FORBIDDEN');
  });
});

describe('RLS: аноним', () => {
  it('ничего не читает и не вызывает RPC', async () => {
    await expect(asAnon((c) => c.query(`select * from employees`))).rejects.toThrow(/permission denied/);
    await expect(asAnon((c) => c.query(`select public.get_my_profile()`))).rejects.toThrow(/permission denied/);
    await expect(asAnon((c) => c.query(`select public.ingest_point('x', 1, 1, '1')`))).rejects.toThrow(/permission denied/);
  });
});

describe('RLS: супервайзер и админ', () => {
  it('супервайзер видит всё, но не меняет справочники', async () => {
    expect(await count(sup.id, 'shifts')).toBeGreaterThan(0);
    expect(await count(sup.id, 'track_points')).toBeGreaterThan(0);
    const upd = await asUser(sup.id, (c) => c.query(`update work_zones set buffer_m = 1 where id = $1`, [f.zoneA]));
    expect(upd.rowCount).toBe(0);
    expect(await count(sup.id, 'ingest_rejects')).toBe(0); // журнал отказов — только админу
  });

  it('админ меняет справочники', async () => {
    const upd = await asUser(admin.id, (c) => c.query(`update work_zones set buffer_m = 100 where id = $1`, [f.zoneA]));
    expect(upd.rowCount).toBe(1);
  });

  it('service_role вызывает ingest_point', async () => {
    const r = await asService(async (c) => (await c.query(`select public.ingest_point('short', 1, 1, '1') as r`)).rows[0].r);
    expect(r).toBe('rejected:bad_token');
  });
});

describe('Storage', () => {
  const insertObject = (uid: string, bucket: string, name: string) =>
    asUser(uid, (c) => c.query(`insert into storage.objects (bucket_id, name, owner) values ($1, $2, $3)`, [bucket, name, uid]));
  const visible = (uid: string, bucket: string) =>
    asUser(uid, async (c) => (await c.query(`select name from storage.objects where bucket_id = $1`, [bucket])).rows.map((r) => r.name));

  it('сотрудник загружает селфи и эталон только в свою папку', async () => {
    await insertObject(a.id, 'selfies', `${a.id}/${a.shiftId}_start_1.jpg`);
    await insertObject(a.id, 'face-references', `${a.id}/ref.jpg`);
    await expect(insertObject(a.id, 'selfies', `${b.id}/fake.jpg`)).rejects.toThrow(/row-level security/);
    await expect(insertObject(a.id, 'face-references', `${b.id}/fake.jpg`)).rejects.toThrow(/row-level security/);
  });

  it('сотрудник не читает фото, даже свои; супервайзер читает', async () => {
    await putObject('selfies', `${b.id}/x_start_1.jpg`);
    expect(await visible(a.id, 'selfies')).toEqual([]);
    expect(await visible(b.id, 'selfies')).toEqual([]);
    expect((await visible(sup.id, 'selfies')).length).toBeGreaterThanOrEqual(2);
  });

  it('админ загружает эталон любому сотруднику', async () => {
    await insertObject(admin.id, 'face-references', `${b.id}/by-admin.jpg`);
    const rows = await q(`select 1 from storage.objects where name = $1`, [`${b.id}/by-admin.jpg`]);
    expect(rows).toHaveLength(1);
  });
});
