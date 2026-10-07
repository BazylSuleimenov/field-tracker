import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asService, Fixtures, HOME, makeFixtures, makeUser, makeWorkerWithDevice, one, pool, putObject, q, rpc, startShiftAt,
} from '../local/helpers';

let f: Fixtures;
let sup: { id: string };
let admin: { id: string };
beforeAll(async () => {
  f = await makeFixtures();
  sup = await makeUser(f, { role: 'supervisor' });
  admin = await makeUser(f, { role: 'admin' });
});
afterAll(() => pool.end());

const svc = (sql: string, params: unknown[]) => asService(async (c) => (await c.query(sql, params)).rows[0].r);
const prepare = (emp: string, shift: string, kind: string, path: string) =>
  svc(`select public.face_verify_prepare($1, $2, $3, $4) as r`, [emp, shift, kind, path]);
const record = (emp: string, shift: string, kind: string, path: string, ref: string | null, faces: number | null, sim: number | null, err: string | null = null) =>
  svc(`select public.face_verify_record($1, $2, $3, $4, $5, $6, $7, $8) as r`, [emp, shift, kind, path, ref, faces, sim, err]);

async function workerWithApprovedReference() {
  const w = await makeWorkerWithDevice(f);
  const refPath = `${w.id}/ref.jpg`;
  await putObject('face-references', refPath);
  const sub = await rpc(w.id, 'submit_face_reference', { p_storage_path: refPath });
  const ap = await rpc(sup.id, 'approve_face_reference', { p_id: sub.reference_id, p_approve: true });
  expect(ap.ok).toBe(true);
  const r = await startShiftAt(w.id, w.token);
  return { ...w, shiftId: r.shift.id as string, refId: sub.reference_id as string };
}

describe('эталоны', () => {
  it('сотрудник не может утвердить свой эталон; супервайзер может; новый утверждённый заменяет старый', async () => {
    const w = await makeWorkerWithDevice(f);
    await putObject('face-references', `${w.id}/1.jpg`);
    const s1 = await rpc(w.id, 'submit_face_reference', { p_storage_path: `${w.id}/1.jpg` });
    expect((await rpc(w.id, 'approve_face_reference', { p_id: s1.reference_id, p_approve: true })).error).toBe('FORBIDDEN');
    await rpc(sup.id, 'approve_face_reference', { p_id: s1.reference_id, p_approve: true });
    await putObject('face-references', `${w.id}/2.jpg`);
    const s2 = await rpc(w.id, 'submit_face_reference', { p_storage_path: `${w.id}/2.jpg` });
    await rpc(sup.id, 'approve_face_reference', { p_id: s2.reference_id, p_approve: true });
    const rows = await q(`select id, status from face_references where employee_id = $1 order by created_at`, [w.id]);
    expect(rows.map((r) => r.status)).toEqual(['replaced', 'approved']);
  });

  it('админ загружает эталон — он сразу утверждён', async () => {
    const w = await makeWorkerWithDevice(f);
    await putObject('face-references', `${w.id}/admin.jpg`);
    const r = await rpc(admin.id, 'admin_add_face_reference', { p_employee_id: w.id, p_storage_path: `${w.id}/admin.jpg` });
    expect(r.ok).toBe(true);
    expect((await rpc(sup.id, 'admin_add_face_reference', { p_employee_id: w.id, p_storage_path: `${w.id}/admin.jpg` })).error).toBe('FORBIDDEN');
    const ref = await one(`select status, source from face_references where id = $1`, [r.reference_id]);
    expect(ref).toEqual({ status: 'approved', source: 'admin_upload' });
  });
});

describe('сверка лица', () => {
  it('своё лицо → match, статус смены ok', async () => {
    const w = await workerWithApprovedReference();
    const path = `${w.id}/${w.shiftId}_start_1.jpg`;
    await putObject('selfies', path);
    const prep = await prepare(w.id, w.shiftId, 'start', path);
    expect(prep).toMatchObject({ ok: true, reference_id: w.refId, reference_path: `${w.id}/ref.jpg` });
    expect(Number(prep.threshold)).toBe(0.8);
    const res = await record(w.id, w.shiftId, 'start', path, w.refId, 1, 0.93);
    expect(res).toMatchObject({ ok: true, status: 'match', attempt: 1 });
    expect((await one(`select face_status from shifts where id = $1`, [w.shiftId])).face_status).toBe('ok');
  });

  it('чужое лицо → mismatch, событие face_mismatch, повторная сверка запрещена', async () => {
    const w = await workerWithApprovedReference();
    const path = `${w.id}/${w.shiftId}_start_1.jpg`;
    await putObject('selfies', path);
    const res = await record(w.id, w.shiftId, 'start', path, w.refId, 1, 0.41);
    expect(res.status).toBe('mismatch');
    expect(await q(`select 1 from shift_events where shift_id = $1 and type = 'face_mismatch'`, [w.shiftId])).toHaveLength(1);
    expect((await one(`select face_status from shifts where id = $1`, [w.shiftId])).face_status).toBe('mismatch');

    // попытка «переснять своё лицо» после несовпадения
    const path2 = `${w.id}/${w.shiftId}_start_2.jpg`;
    await putObject('selfies', path2);
    expect((await prepare(w.id, w.shiftId, 'start', path2)).error).toBe('ALREADY_FINAL');
    expect((await record(w.id, w.shiftId, 'start', path2, w.refId, 1, 0.99)).error).toBe('ALREADY_FINAL');
  });

  it('нет лица → можно переснять; событие face_no_face только после исчерпания пересъёмок', async () => {
    const w = await workerWithApprovedReference();
    for (let i = 1; i <= 3; i++) {
      const p = `${w.id}/${w.shiftId}_start_${i}.jpg`;
      await putObject('selfies', p);
      expect((await prepare(w.id, w.shiftId, 'start', p)).ok).toBe(true);
      const res = await record(w.id, w.shiftId, 'start', p, w.refId, 0, null);
      expect(res).toMatchObject({ status: 'no_face', attempt: i });
      const ev = await q(`select 1 from shift_events where shift_id = $1 and type = 'face_no_face'`, [w.shiftId]);
      expect(ev).toHaveLength(i === 3 ? 1 : 0);
    }
  });

  it('без утверждённого эталона → no_reference', async () => {
    const w = await makeWorkerWithDevice(f);
    const r = await startShiftAt(w.id, w.token);
    const path = `${w.id}/${r.shift.id}_start_1.jpg`;
    await putObject('selfies', path);
    const prep = await prepare(w.id, r.shift.id, 'start', path);
    expect(prep.ok).toBe(true);
    expect(prep.reference_id).toBeNull();
    expect((await record(w.id, r.shift.id, 'start', path, null, null, null, 'no_reference')).status).toBe('no_reference');
  });

  it('чужая смена, чужой путь, фото конца у идущей смены — отказ', async () => {
    const w = await workerWithApprovedReference();
    const other = await makeWorkerWithDevice(f);
    const path = `${w.id}/${w.shiftId}_start_1.jpg`;
    await putObject('selfies', path);
    expect((await prepare(other.id, w.shiftId, 'start', path)).error).toBe('FORBIDDEN');
    expect((await prepare(w.id, w.shiftId, 'start', `${w.id}/other_start_1.jpg`)).error).toBe('BAD_PATH');
    expect((await prepare(w.id, w.shiftId, 'start', `${w.id}/${w.shiftId}_start_9.jpg`)).error).toBe('FILE_NOT_FOUND');
    expect((await prepare(w.id, w.shiftId, 'end', `${w.id}/${w.shiftId}_end_1.jpg`)).error).toBe('SHIFT_NOT_ENDED');
  });

  it('фото конца после закрытия смены; позднее фото помечается late_upload', async () => {
    const w = await workerWithApprovedReference();
    await rpc(w.id, 'end_shift', { p_shift_id: w.shiftId, p_lat: HOME.lat, p_lng: HOME.lng, p_accuracy: 10, p_is_mock: false });
    await q(`update shifts set ended_at = now() - interval '40 minutes', started_at = now() - interval '5 hours' where id = $1`, [w.shiftId]);
    const path = `${w.id}/${w.shiftId}_end_1.jpg`;
    await putObject('selfies', path);
    expect((await prepare(w.id, w.shiftId, 'end', path)).ok).toBe(true);
    await record(w.id, w.shiftId, 'end', path, w.refId, 1, 0.9);
    const chk = await one(`select status, late_upload from face_checks where shift_id = $1 and kind = 'end'`, [w.shiftId]);
    expect(chk).toEqual({ status: 'match', late_upload: true });
  });
});
