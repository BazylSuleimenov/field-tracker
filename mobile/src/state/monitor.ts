// Контроль во время смены при каждом возврате приложения на экран (SPEC §4.4, §4.6).
// Событие пишется один раз за эпизод: флаг эпизода хранится до восстановления условия.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import { type ClientEvent, logEvent, type WorkerShift } from '@/api/rpc';
import { flushPending } from '@/face/selfie';
import { locationProvider, trackerToken } from '@/location';
import { quickMockCheck } from '@/location/fix';
import { trackerAction } from '@/location/trackerAction';

export interface Problems {
  gpsOff: boolean;
  noBackground: boolean;
  trackerStopped: boolean;
  mocked: boolean;
}

const key = (shiftId: string, type: ClientEvent) => `ft.episode.${shiftId}.${type}`;

async function episode(shiftId: string, type: ClientEvent, active: boolean, payload: Record<string, unknown> = {}) {
  const k = key(shiftId, type);
  const logged = (await AsyncStorage.getItem(k)) === '1';
  if (active && !logged) {
    const res = await logEvent(shiftId, type, payload);
    if (res.ok) await AsyncStorage.setItem(k, '1');
  } else if (!active && logged) {
    await AsyncStorage.removeItem(k);
  }
}

export const timeLabel = (iso: string) =>
  new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Almaty' });

/** Возвращает проблемы для плашек на главной. */
export async function runForegroundChecks(shift: WorkerShift | null, deviceToken: string | null): Promise<Problems> {
  void flushPending();
  const problems: Problems = { gpsOff: false, noBackground: false, trackerStopped: false, mocked: false };

  const running = await locationProvider.isRunning();
  if (!shift) {
    // смены нет, а трекер работает (например, смену закрыли автоматически) — останавливаем
    if (running) await locationProvider.stop();
    return problems;
  }

  const action = trackerAction(running, await trackerToken(), deviceToken);
  if (action !== 'none' && deviceToken) {
    try {
      // при смене токена останавливаем трекер: новый deviceId должен точно примениться
      if (action === 'restart') await locationProvider.stop();
      await locationProvider.start(deviceToken, timeLabel(shift.started_at));
      await logEvent(shift.id, 'app_restarted', { reason: action === 'start' ? 'tracker_not_running' : 'token_changed' });
    } catch {
      problems.trackerStopped = true;
    }
  }
  problems.trackerStopped = problems.trackerStopped || !(await locationProvider.isRunning());

  const gps = await Location.hasServicesEnabledAsync();
  problems.gpsOff = !gps;
  await episode(shift.id, 'gps_off', !gps);

  const bg = await Location.getBackgroundPermissionsAsync();
  problems.noBackground = !bg.granted;
  await episode(shift.id, 'permission_revoked', !bg.granted, { permission: 'background_location' });

  if (gps) {
    const mocked = await quickMockCheck();
    if (mocked !== null) {
      problems.mocked = mocked;
      await episode(shift.id, 'mock_location', mocked, { stage: 'foreground_check' });
    }
  }
  return problems;
}
