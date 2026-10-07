// Разовая точка высокой точности для старта и конца смены. Заодно — флаг подмены GPS (только Android).
import * as Location from 'expo-location';
import type { Fix } from '@/api/rpc';

export interface FixProgress {
  accuracy: number | null;
  secondsLeft: number;
}

/**
 * Ждём точку не хуже requiredAccuracy метров, но не дольше timeoutMs.
 * Возвращаем лучшую из полученных (сервер сам откажет, если точность плохая) или null, если точек не было.
 * mocked = true, если хоть одна полученная точка была помечена системой как фиктивная.
 */
export async function getAccurateFix(
  requiredAccuracy: number,
  timeoutMs: number,
  onProgress?: (p: FixProgress) => void,
): Promise<Fix | null> {
  let best: Location.LocationObject | null = null;
  let anyMocked = false;
  const started = Date.now();

  return new Promise<Fix | null>((resolve) => {
    let sub: Location.LocationSubscription | null = null;
    let done = false;

    const finish = () => {
      if (done) return;
      done = true;
      clearInterval(ticker);
      clearTimeout(timer);
      sub?.remove();
      if (!best) return resolve(null);
      resolve({
        lat: best.coords.latitude,
        lng: best.coords.longitude,
        accuracy: Math.round(best.coords.accuracy ?? 9999),
        mocked: anyMocked || Boolean(best.mocked),
      });
    };

    const timer = setTimeout(finish, timeoutMs);
    const ticker = setInterval(() => {
      onProgress?.({
        accuracy: best?.coords.accuracy ? Math.round(best.coords.accuracy) : null,
        secondsLeft: Math.max(0, Math.ceil((timeoutMs - (Date.now() - started)) / 1000)),
      });
    }, 1000);

    Location.watchPositionAsync(
      { accuracy: Location.Accuracy.Highest, timeInterval: 1000, distanceInterval: 0 },
      (loc) => {
        if (loc.mocked) anyMocked = true;
        const acc = loc.coords.accuracy ?? Number.POSITIVE_INFINITY;
        if (!best || acc < (best.coords.accuracy ?? Number.POSITIVE_INFINITY)) best = loc;
        if (acc <= requiredAccuracy) finish();
      },
    )
      .then((s) => {
        if (done) s.remove();
        else sub = s;
      })
      .catch(() => finish());
  });
}

/** Быстрая проверка подмены при возврате в приложение (до 6 с, без требований к точности). */
export async function quickMockCheck(): Promise<boolean | null> {
  try {
    const loc = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      new Promise<null>((r) => setTimeout(() => r(null), 6000)),
    ]);
    return loc ? Boolean(loc.mocked) : null;
  } catch {
    return null;
  }
}
