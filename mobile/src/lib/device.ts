// Идентификатор установки и токен устройства (для Traccar SDK). Храним в SecureStore.
import * as Application from 'expo-application';
import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const INSTALL_ID_KEY = 'ft.install_id';
const DEVICE_TOKEN_KEY = 'ft.device_token';

/** Случайный ID этой установки: переживает выход из аккаунта, но не переустановку. */
export async function getInstallId(): Promise<string> {
  const existing = await SecureStore.getItemAsync(INSTALL_ID_KEY);
  if (existing) return existing;
  const id = Crypto.randomUUID();
  await SecureStore.setItemAsync(INSTALL_ID_KEY, id);
  return id;
}

export const getDeviceToken = () => SecureStore.getItemAsync(DEVICE_TOKEN_KEY);
export const setDeviceToken = (token: string) => SecureStore.setItemAsync(DEVICE_TOKEN_KEY, token);
export const clearDeviceToken = () => SecureStore.deleteItemAsync(DEVICE_TOKEN_KEY);

export function deviceInfo() {
  return {
    model: [Device.manufacturer, Device.modelName].filter(Boolean).join(' ') || 'unknown',
    os: `${Platform.OS} ${Device.osVersion ?? ''}`.trim(),
    app_version: Application.nativeApplicationVersion ?? '0.0.0',
    brand: Device.brand ?? null,
  };
}

/** Производитель для подсказок по батарее. */
export function manufacturer(): string {
  return (Device.manufacturer ?? Device.brand ?? '').toLowerCase();
}

/** Последние 4 символа — единственное, что показываем и логируем. */
export const tokenSuffix = (t: string | null) => (t ? `…${t.slice(-4)}` : '—');
