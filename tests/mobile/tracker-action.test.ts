// Решение «запускать / перезапускать трекер» в мобилке (mobile/src/location/trackerAction.ts).
import { describe, expect, it } from 'vitest';
import { trackerAction } from '../../mobile/src/location/trackerAction';

const A = 'a'.repeat(48);
const B = 'b'.repeat(48);

describe('trackerAction', () => {
  it('нет токена устройства — ничего не делаем', () => {
    expect(trackerAction(false, null, null)).toBe('none');
    expect(trackerAction(true, A, null)).toBe('none');
  });

  it('трекер не идёт — запускаем', () => {
    expect(trackerAction(false, null, A)).toBe('start');
    expect(trackerAction(false, B, A)).toBe('start');
  });

  it('трекер идёт со старым токеном — перезапускаем', () => {
    expect(trackerAction(true, B, A)).toBe('restart');
  });

  it('трекер идёт, токен неизвестен (запущен прежней версией) — перезапускаем', () => {
    expect(trackerAction(true, null, A)).toBe('restart');
  });

  it('трекер идёт с текущим токеном — ничего не делаем', () => {
    expect(trackerAction(true, A, A)).toBe('none');
  });
});
