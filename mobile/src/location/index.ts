import AsyncStorage from '@react-native-async-storage/async-storage';
import { TraccarProvider } from './TraccarProvider';
import type { LocationProvider } from './LocationProvider';

const TRACKER_TOKEN_KEY = 'ft.tracker_token';

/** Обёртка над любой реализацией: запоминает, с каким токеном устройства запущен трекер. */
function withTokenMemory(impl: LocationProvider): LocationProvider {
  return {
    ...impl,
    async start(deviceToken, startedAtLabel) {
      await impl.start(deviceToken, startedAtLabel);
      await AsyncStorage.setItem(TRACKER_TOKEN_KEY, deviceToken);
    },
    async stop() {
      await impl.stop();
      await AsyncStorage.removeItem(TRACKER_TOKEN_KEY);
    },
  };
}

// Единственное место, где выбирается реализация трекинга.
export const locationProvider: LocationProvider = withTokenMemory(TraccarProvider);

/** Токен, с которым запущен трекер (null — не запускался этой версией приложения или остановлен). */
export const trackerToken = () => AsyncStorage.getItem(TRACKER_TOKEN_KEY);

export type { LocationProvider };
