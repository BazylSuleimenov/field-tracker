import { describe, expect, it } from 'vitest';
import { makeCleanupHandler, safeEqual } from '../../supabase/functions/_shared/cleanup-handler.ts';
import { isValidPin, validateNewEmployee, workerEmail } from '../../supabase/functions/_shared/employee.ts';

describe('учётки сотрудников', () => {
  it('синтетический email по табельному', () => {
    expect(workerEmail(' A-1001 ')).toBe('t-a-1001@staff.example.com');
  });

  it('PIN — ровно 6 цифр', () => {
    expect(isValidPin('123456')).toBe(true);
    for (const bad of ['12345', '1234567', '12a456', '', null, 123456]) expect(isValidPin(bad)).toBe(false);
  });

  it('сотрудник: табельный + ФИО + PIN', () => {
    const v = validateNewEmployee({ tab_number: '1001', full_name: 'Иванов Иван', pin: '482910' });
    expect(v).toMatchObject({ ok: true, value: { role: 'worker', email: 't-1001@staff.example.com', password: '482910', zone_id: null } });
    expect(validateNewEmployee({ tab_number: '1001', full_name: 'Иванов Иван', pin: '12' })).toEqual({ ok: false, error: 'BAD_PIN' });
    expect(validateNewEmployee({ tab_number: '10 01', full_name: 'Иванов', pin: '123456' })).toEqual({ ok: false, error: 'BAD_TAB_NUMBER' });
    expect(validateNewEmployee({ tab_number: '1', full_name: 'Ив', pin: '123456', zone_id: 'not-a-uuid' }).ok).toBe(false);
  });

  it('супервайзер: настоящий email и пароль от 8 символов', () => {
    expect(validateNewEmployee({ tab_number: 'S1', full_name: 'Петров Пётр', role: 'supervisor', email: 'Boss@Firm.kz', password: 'longenough' }))
      .toMatchObject({ ok: true, value: { email: 'boss@firm.kz', role: 'supervisor' } });
    expect(validateNewEmployee({ tab_number: 'S1', full_name: 'Петров Пётр', role: 'admin', email: 'x', password: 'longenough' }))
      .toEqual({ ok: false, error: 'BAD_EMAIL' });
    expect(validateNewEmployee({ tab_number: 'S1', full_name: 'Петров Пётр', role: 'admin', email: 'a@b.kz', password: 'short' }))
      .toEqual({ ok: false, error: 'BAD_PASSWORD' });
  });
});

describe('cleanup-selfies', () => {
  const SECRET = 's'.repeat(32);

  it('без верного секрета — 403', async () => {
    const h = makeCleanupHandler({ secret: SECRET, expiredPaths: async () => [], remove: async () => {} });
    expect((await h(new Request('https://x', { method: 'POST' }))).status).toBe(403);
    expect((await h(new Request('https://x', { method: 'POST', headers: { 'x-cron-secret': 'wrong' } }))).status).toBe(403);
    const weak = makeCleanupHandler({ secret: 'short', expiredPaths: async () => [], remove: async () => {} });
    expect((await weak(new Request('https://x', { method: 'POST', headers: { 'x-cron-secret': 'short' } }))).status).toBe(403);
  });

  it('удаляет пачками по 100', async () => {
    let left = 250;
    const removed: number[] = [];
    const h = makeCleanupHandler({
      secret: SECRET,
      expiredPaths: async (limit) => Array.from({ length: Math.min(limit, left) }, (_, i) => `p${i}`),
      remove: async (paths) => { removed.push(paths.length); left -= paths.length; },
    });
    const res = await h(new Request('https://x', { method: 'POST', headers: { 'x-cron-secret': SECRET } }));
    expect(await res.json()).toEqual({ ok: true, deleted: 250 });
    expect(removed).toEqual([100, 100, 50]);
  });

  it('safeEqual', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});
