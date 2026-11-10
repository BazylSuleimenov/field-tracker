import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Fixtures, HOME, makeFixtures, makeUser, makeWorkerWithDevice, north, one, pool, putObject, q, rpc, startShiftAt,
} from '../local/helpers';

let f: Fixtures;
beforeAll(async () => {
  f = await makeFixtures();
});
afterAll(() => pool.end());

describe('register_device', () => {
  it('выдаёт токен ≥32 символов и привязывает одно устройство', async () => {
    const u = await makeUser(f);
    const r = await rpc(u.id, 'register_device', { p_install_id: 'a', p_model: 'Pixel 7', p_os: '14', p_app_version: '0.1' });
    expect(r.ok).toBe(true);
    expect(r.device_token.length).toBeGreaterThanOrEqual(32);
    const active = await q(`select * from devices where employee_id = $1 and revoked_at is null`, [u.id]);
    expect(active).toHaveLength(1);
  });

  it('новый вход отзывает прежнее устройство; смена телефона даёт device_changed', async () => {
    const u = await makeUser(f);
    const first = await rpc(u.id, 'register_device', { p_install_id: 'phone-1', p_model: 'Samsung' });
    const second = await rpc(u.id, 'register_device', { p_install_id: 'phone-2', p_model: 'Xiaomi' });
    expect(first.device_token).not.toBe(second.device_token);
    const old = await one(`select revoked_at from devices where device_token = $1`, [first.device_token]);
    expect(old.revoked_at).not.toBeNull();
    const ev = await q(`select payload from shift_events where employee_id = $1 and type = 'device_changed'`, [u.id]);
    expect(ev).toHaveLength(1);
    expect(ev[0].payload.new_model).toBe('Xiaomi');
  });

  it('повторный вход на том же телефоне не даёт device_changed', async () => {
    const u = await makeUser(f);
    await rpc(u.id, 'register_device', { p_install_id: 'same' });
    await rpc(u.id, 'register_device', { p_install_id: 'same' });
    const ev = await q(`select 1 from shift_events where employee_id = $1 and type = 'device_changed'`, [u.id]);
    expect(ev).toHaveLength(0);
  });

  it('неактивный сотрудник не регистрирует устройство', async () => {
    const u = await makeUser(f);
    await q(`update employees set is_active = false where id = $1`, [u.id]);
    const r = await rpc(u.id, 'register_device', { p_install_id: 'x' });
    expect(r).toMatchObject({ ok: false, error: 'INACTIVE' });
  });
});

describe('start_shift', () => {
  it('успех в зоне: серверное время, опоздание по графику, расхождение часов записано', async () => {
    const w = await makeWorkerWithDevice(f);
    const before = Date.now();
    const r = await startShiftAt(w.id, w.token);
    expect(r.ok).toBe(true);
    expect(r.shift.status).toBe('active');
    expect(r.shift.zone_name).toBe('Зона А');
    expect(r.shift).not.toHaveProperty('face_status'); // сотруднику статус лица не показываем
    const s = await one(`select * from shifts where id = $1`, [r.shift.id]);
    expect(new Date(s.started_at).getTime()).toBeGreaterThanOrEqual(before - 2000);
    const expectedLate = await one(
      `select public.calc_late_minutes($1, $2, '08:00', '{1,2,3,4,5}', 10, 'Asia/Almaty') as v`,
      [s.started_at, s.work_date],
    );
    expect(s.late_minutes).toBe(expectedLate.v);
    expect(Math.abs(s.clock_skew_s)).toBeLessThan(5);
    expect(s.face_status).toBe('no_reference');
  });

  it('буфер зоны: в 60 м за границей — можно, в 300 м — нельзя', async () => {
    const w1 = await makeWorkerWithDevice(f);
    // граница зоны в 250 м к северу от центра, буфер 100 м
    expect((await startShiftAt(w1.id, w1.token, north(310))).ok).toBe(true);
    const w2 = await makeWorkerWithDevice(f);
    const r = await startShiftAt(w2.id, w2.token, north(550));
    expect(r).toMatchObject({ ok: false, error: 'OUT_OF_ZONE' });
    expect(r.details.zone_name).toBe('Зона А');
    expect(r.details.distance_m).toBeGreaterThan(250);
    expect(r.details.distance_m).toBeLessThan(350);
    const ev = await q(`select payload from shift_events where employee_id = $1 and type = 'start_rejected'`, [w2.id]);
    expect(ev[0].payload.reason).toBe('OUT_OF_ZONE');
  });

  it('вне зоны далеко — OUT_OF_ZONE с расстоянием в км', async () => {
    const w = await makeWorkerWithDevice(f, { zoneId: f.zoneB });
    const r = await startShiftAt(w.id, w.token, HOME);
    expect(r.error).toBe('OUT_OF_ZONE');
    expect(r.details.distance_m).toBeGreaterThan(2500);
  });

  it('низкая точность — LOW_ACCURACY', async () => {
    const w = await makeWorkerWithDevice(f);
    const r = await startShiftAt(w.id, w.token, HOME, { p_accuracy: 250 });
    expect(r).toMatchObject({ ok: false, error: 'LOW_ACCURACY', details: { accuracy_m: 250, required_m: 100 } });
  });

  it('подмена GPS — MOCK_LOCATION, и событие сохраняется', async () => {
    const w = await makeWorkerWithDevice(f);
    const r = await startShiftAt(w.id, w.token, HOME, { p_is_mock: true });
    expect(r.error).toBe('MOCK_LOCATION');
    const ev = await q(`select * from shift_events where employee_id = $1 and type = 'mock_location'`, [w.id]);
    expect(ev).toHaveLength(1);
    expect(await q(`select 1 from shifts where employee_id = $1`, [w.id])).toHaveLength(0);
  });

  it('вторая смена — ACTIVE_SHIFT_EXISTS', async () => {
    const w = await makeWorkerWithDevice(f);
    const first = await startShiftAt(w.id, w.token);
    const second = await startShiftAt(w.id, w.token);
    expect(second).toMatchObject({ ok: false, error: 'ACTIVE_SHIFT_EXISTS', details: { shift_id: first.shift.id } });
  });

  it('без согласий — NO_CONSENT', async () => {
    const w = await makeWorkerWithDevice(f, { consents: false });
    expect((await startShiftAt(w.id, w.token)).error).toBe('NO_CONSENT');
    await rpc(w.id, 'accept_consent', { p_kind: 'pd' });
    expect((await startShiftAt(w.id, w.token)).error).toBe('NO_CONSENT');
    await rpc(w.id, 'accept_consent', { p_kind: 'biometric' });
    expect((await startShiftAt(w.id, w.token)).ok).toBe(true);
  });

  it('с отозванного устройства — NO_DEVICE', async () => {
    const w = await makeWorkerWithDevice(f);
    await rpc(w.id, 'register_device', { p_install_id: 'другой телефон' });
    expect((await startShiftAt(w.id, w.token)).error).toBe('NO_DEVICE');
  });

  it('без зоны — NO_ZONE', async () => {
    const w = await makeWorkerWithDevice(f, { zoneId: null });
    expect((await startShiftAt(w.id, w.token)).error).toBe('NO_ZONE');
  });

  it('часы телефона на 10 минут вперёд — clock_skew', async () => {
    const w = await makeWorkerWithDevice(f);
    const r = await startShiftAt(w.id, w.token, HOME, { p_device_time: new Date(Date.now() + 10 * 60_000).toISOString() });
    expect(r.ok).toBe(true);
    const ev = await one(`select payload from shift_events where shift_id = $1 and type = 'clock_skew'`, [r.shift.id]);
    expect(ev.payload.skew_s).toBeGreaterThan(590);
  });
});

describe('end_shift и log_event', () => {
  it('закрывает смену, считает отработанное, повторно закрыть нельзя', async () => {
    const w = await makeWorkerWithDevice(f);
    const r = await startShiftAt(w.id, w.token);
    await q(`update shifts set started_at = now() - interval '125 minutes' where id = $1`, [r.shift.id]);
    const end = await rpc(w.id, 'end_shift', { p_shift_id: r.shift.id, p_lat: HOME.lat, p_lng: HOME.lng, p_accuracy: 10, p_is_mock: false });
    expect(end.ok).toBe(true);
    expect(end.shift.status).toBe('closed');
    expect(end.shift.worked_minutes).toBe(125);
    const again = await rpc(w.id, 'end_shift', { p_shift_id: r.shift.id, p_lat: HOME.lat, p_lng: HOME.lng, p_accuracy: 10, p_is_mock: false });
    expect(again.error).toBe('NOT_ACTIVE');
  });

  it('чужую смену закрыть нельзя', async () => {
    const a = await makeWorkerWithDevice(f);
    const b = await makeWorkerWithDevice(f);
    const r = await startShiftAt(a.id, a.token);
    const end = await rpc(b.id, 'end_shift', { p_shift_id: r.shift.id, p_lat: null, p_lng: null, p_accuracy: null, p_is_mock: false });
    expect(end.error).toBe('NOT_FOUND');
  });

  it('log_event принимает только клиентские типы и только в свою смену', async () => {
    const a = await makeWorkerWithDevice(f);
    const b = await makeWorkerWithDevice(f);
    const r = await startShiftAt(a.id, a.token);
    expect((await rpc(a.id, 'log_event', { p_shift_id: r.shift.id, p_type: 'gps_off' })).ok).toBe(true);
    expect((await rpc(a.id, 'log_event', { p_shift_id: r.shift.id, p_type: 'face_mismatch' })).error).toBe('BAD_TYPE');
    expect((await rpc(b.id, 'log_event', { p_shift_id: r.shift.id, p_type: 'gps_off' })).error).toBe('NOT_FOUND');
  });
});

describe('get_my_profile и эталон', () => {
  it('профиль: зона, график, статус эталона, активная смена', async () => {
    const w = await makeWorkerWithDevice(f);
    let p = await rpc(w.id, 'get_my_profile');
    expect(p.ok).toBe(true);
    expect(p.zone.name).toBe('Зона А');
    expect(p.zone.center.lat).toBeCloseTo(HOME.lat, 3);
    expect(p.schedule.start_time).toBe('08:00:00');
    expect(p.face_reference_status).toBeNull();
    expect(p.active_shift).toBeNull();

    const path = `${w.id}/ref-1.jpg`;
    await putObject('face-references', path);
    const sub = await rpc(w.id, 'submit_face_reference', { p_storage_path: path });
    expect(sub).toMatchObject({ ok: true, status: 'pending' });
    await startShiftAt(w.id, w.token);
    p = await rpc(w.id, 'get_my_profile');
    expect(p.face_reference_status).toBe('pending');
    expect(p.active_shift.status).toBe('active');
  });

  it('device_active: свой активный токен, отозванный, чужой, без токена', async () => {
    const w = await makeWorkerWithDevice(f);
    const other = await makeWorkerWithDevice(f);
    expect((await rpc(w.id, 'get_my_profile', { p_device_token: w.token })).device_active).toBe(true);
    expect((await rpc(w.id, 'get_my_profile', { p_device_token: other.token })).device_active).toBe(false);
    expect((await rpc(w.id, 'get_my_profile')).device_active).toBeNull();
    // вход с другого телефона отзывает прежний токен
    const second = await rpc(w.id, 'register_device', { p_install_id: 'another-phone' });
    expect((await rpc(w.id, 'get_my_profile', { p_device_token: w.token })).device_active).toBe(false);
    expect((await rpc(w.id, 'get_my_profile', { p_device_token: second.device_token })).device_active).toBe(true);
  });

  it('эталон: чужая папка и несуществующий файл отклоняются', async () => {
    const w = await makeWorkerWithDevice(f);
    const other = await makeUser(f);
    await putObject('face-references', `${other.id}/x.jpg`);
    expect((await rpc(w.id, 'submit_face_reference', { p_storage_path: `${other.id}/x.jpg` })).error).toBe('BAD_PATH');
    expect((await rpc(w.id, 'submit_face_reference', { p_storage_path: `${w.id}/nope.jpg` })).error).toBe('FILE_NOT_FOUND');
  });
});
