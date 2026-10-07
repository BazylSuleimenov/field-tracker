// Реализация трекинга на react-native-traccar-client-sdk (v1.1.1).
// Ловушки (CLAUDE.md): init() идемпотентен — для смены токена/текста используем setConfig();
// после перезагрузки SDK сам возобновит трек, поэтому stop() обязателен при конце смены и выходе.
import * as Traccar from 'react-native-traccar-client-sdk';
import { INGEST_URL, TRACKING } from '@/lib/config';
import type { LocationProvider } from './LocationProvider';

function buildConfig(deviceToken: string, startedAtLabel: string): Traccar.Config {
  return {
    serverUrl: INGEST_URL,
    deviceId: deviceToken,
    location: {
      accuracy: TRACKING.accuracy,
      intervalSeconds: TRACKING.intervalSeconds,
      distanceMeters: TRACKING.distanceMeters,
      stopDetection: TRACKING.stopDetection,
      heartbeatIntervalSeconds: TRACKING.heartbeatIntervalSeconds,
    },
    wakeLock: TRACKING.wakeLock,
    buffer: TRACKING.buffer,
    notification: { text: `Смена идёт с ${startedAtLabel}` },
  };
}

let initialized = false;

export const TraccarProvider: LocationProvider = {
  async start(deviceToken, startedAtLabel) {
    const config = buildConfig(deviceToken, startedAtLabel);
    if (!initialized) {
      await Traccar.init(config);
      initialized = true;
    }
    // init() не меняет конфиг уже установленного трекера — всегда применяем актуальный
    await Traccar.setConfig(config);
    await Traccar.start();
  },

  async stop() {
    try {
      await Traccar.stop();
    } catch {
      // трекер ещё не инициализирован — останавливать нечего
    }
  },

  async isRunning() {
    try {
      return await Traccar.isTracking();
    } catch {
      return false;
    }
  },

  async logs(limit = 50) {
    try {
      const all = await Traccar.getLogs();
      return all.slice(-limit);
    } catch {
      return [];
    }
  },
};
