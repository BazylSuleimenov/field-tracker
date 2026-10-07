// Проверка и запрос разрешений для экрана «Проверка настроек» (SPEC §4.2 п. 3).
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Camera } from 'expo-camera';
import { ActivityAction, startActivityAsync } from 'expo-intent-launcher';
import * as Location from 'expo-location';
import { PermissionsAndroid, Platform } from 'react-native';
import { manufacturer } from '@/lib/device';

export type CheckKey = 'location' | 'background' | 'activity' | 'notifications' | 'camera' | 'battery' | 'gps';

export interface CheckItem {
  key: CheckKey;
  title: string;
  why: string;
  ok: boolean;
  /** Блокирует ли старт смены (батарею проверить нельзя — только предупреждаем). */
  required: boolean;
}

const BATTERY_ACK = 'ft.battery_ack';
const sdk = typeof Platform.Version === 'number' ? Platform.Version : 0;

async function androidPermission(name: string): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  return PermissionsAndroid.check(name as any);
}

export async function checkAll(): Promise<CheckItem[]> {
  const [fg, bg, cam, gps, batteryAck] = await Promise.all([
    Location.getForegroundPermissionsAsync(),
    Location.getBackgroundPermissionsAsync(),
    Camera.getCameraPermissionsAsync(),
    Location.hasServicesEnabledAsync(),
    AsyncStorage.getItem(BATTERY_ACK),
  ]);
  const activity = sdk >= 29 ? await androidPermission(PermissionsAndroid.PERMISSIONS.ACTIVITY_RECOGNITION) : true;
  const notifications = sdk >= 33 ? await androidPermission(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS) : true;

  return [
    { key: 'location', title: 'Геолокация', why: 'Проверить, что вы в зоне работ при начале и конце смены.', ok: fg.granted, required: true },
    { key: 'background', title: 'Геолокация «Разрешить всегда»', why: 'Без этого трек не пишется при заблокированном экране.', ok: bg.granted, required: true },
    { key: 'activity', title: 'Физическая активность', why: 'Телефон понимает, идёте вы или стоите, и бережёт батарею.', ok: activity, required: true },
    { key: 'notifications', title: 'Уведомления', why: 'Во время смены в шторке висит уведомление «Смена идёт».', ok: notifications, required: true },
    { key: 'camera', title: 'Камера', why: 'Фото при начале и конце смены.', ok: cam.granted, required: true },
    { key: 'gps', title: 'GPS включён', why: 'Без GPS местоположение не определить.', ok: gps, required: true },
    { key: 'battery', title: 'Без ограничений батареи', why: 'Иначе система может остановить трек через несколько минут.', ok: batteryAck === '1', required: false },
  ];
}

/** Запрос разрешения или открытие нужных настроек. Возвращает true, если стало ок. */
export async function fix(key: CheckKey): Promise<boolean> {
  switch (key) {
    case 'location':
      return (await Location.requestForegroundPermissionsAsync()).granted;
    case 'background': {
      // На Android 11+ откроется системный экран — там нужно выбрать «Разрешить в любом режиме»
      const fg = await Location.requestForegroundPermissionsAsync();
      if (!fg.granted) return false;
      return (await Location.requestBackgroundPermissionsAsync()).granted;
    }
    case 'activity':
      if (sdk < 29) return true;
      return (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.ACTIVITY_RECOGNITION)) === 'granted';
    case 'notifications':
      if (sdk < 33) return true;
      return (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)) === 'granted';
    case 'camera':
      return (await Camera.requestCameraPermissionsAsync()).granted;
    case 'gps':
      try {
        await Location.enableNetworkProviderAsync();
      } catch {
        await startActivityAsync(ActivityAction.LOCATION_SOURCE_SETTINGS);
      }
      return Location.hasServicesEnabledAsync();
    case 'battery':
      try {
        await startActivityAsync(ActivityAction.IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
      } catch {
        await startActivityAsync(ActivityAction.APPLICATION_DETAILS_SETTINGS, { data: 'package:kz.kemeltech.fieldtracker' });
      }
      return false; // проверить программно нельзя — сотрудник подтверждает сам
  }
}

export const acknowledgeBattery = () => AsyncStorage.setItem(BATTERY_ACK, '1');

/** Короткие подсказки по производителю: где выключить ограничения батареи. */
export function batteryTips(): string {
  const m = manufacturer();
  if (m.includes('xiaomi') || m.includes('redmi') || m.includes('poco')) {
    return 'Xiaomi: Настройки → Приложения → «Контроль смен» → Контроль активности → «Нет ограничений». Там же включите «Автозапуск».';
  }
  if (m.includes('huawei') || m.includes('honor')) {
    return 'Huawei/Honor: Настройки → Батарея → Запуск приложений → «Контроль смен» → выключите «Автоматически», включите все три переключателя.';
  }
  if (m.includes('samsung')) {
    return 'Samsung: Настройки → Приложения → «Контроль смен» → Батарея → «Не ограничено». Уберите приложение из «Спящих приложений».';
  }
  if (m.includes('oppo') || m.includes('realme') || m.includes('oneplus')) {
    return 'Oppo/Realme: Настройки → Батарея → «Контроль смен» → разрешите фоновую активность и автозапуск.';
  }
  return 'Настройки → Приложения → «Контроль смен» → Батарея → «Без ограничений».';
}
