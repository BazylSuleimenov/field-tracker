import type { ConfigContext, ExpoConfig } from 'expo/config';

// Значения EXPO_PUBLIC_* попадают в сборку. Для EAS их задают через `npx eas-cli env:create` (docs/LAUNCH.md).

// ID проекта EAS: выполните `npx eas-cli init` и вставьте сюда то, что он выдаст.
// Конфиг динамический (app.config.ts), поэтому сам EAS вписать его не может.
const EAS_PROJECT_ID = '';

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'Контроль смен',
  slug: 'field-tracker',
  scheme: 'fieldtracker',
  version: '0.1.0',
  orientation: 'portrait',
  icon: './assets/icon.png',
  userInterfaceStyle: 'light',
  android: {
    package: 'kz.kemeltech.fieldtracker',
    versionCode: 1,
    adaptiveIcon: {
      backgroundColor: '#E6F4FE',
      foregroundImage: './assets/android-icon-foreground.png',
      backgroundImage: './assets/android-icon-background.png',
      monochromeImage: './assets/android-icon-monochrome.png',
    },
    predictiveBackGestureEnabled: false,
    // Лишнего на личном телефоне не просим: микрофон (селфи без звука) и доступ к файлам не нужны
    blockedPermissions: [
      'android.permission.RECORD_AUDIO',
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
    ],
  },
  ios: {
    bundleIdentifier: 'kz.kemeltech.fieldtracker',
    supportsTablet: false,
  },
  plugins: [
    'expo-router',
    'expo-secure-store',
    [
      'expo-build-properties',
      {
        android: {
          // Traccar SDK требует compileSdk 37+ (README пакета). Android 10+ по SPEC §11.
          compileSdkVersion: 37,
          targetSdkVersion: 36,
          minSdkVersion: 29,
        },
      },
    ],
    [
      'expo-location',
      {
        locationAlwaysAndWhenInUsePermission:
          'Приложение передаёт ваше местоположение только во время смены, в том числе при заблокированном экране.',
        locationWhenInUsePermission: 'Нужно, чтобы проверить, что вы в зоне работ при начале и конце смены.',
        isAndroidBackgroundLocationEnabled: true,
        // Фоновый трек ведёт свой foreground service Traccar SDK, сервис expo-location не нужен
        isAndroidForegroundServiceEnabled: false,
      },
    ],
    [
      'expo-camera',
      {
        cameraPermission: 'Камера нужна для фото при начале и конце смены.',
        recordAudioAndroid: false,
      },
    ],
    './plugins/with-traccar',
  ],
  experiments: {
    typedRoutes: false,
  },
  extra: {
    eas: {
      projectId: process.env.EAS_PROJECT_ID || EAS_PROJECT_ID || undefined,
    },
  },
});
