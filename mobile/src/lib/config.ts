// Настройки приложения. EXPO_PUBLIC_* подставляются при сборке.
import Constants from 'expo-constants';

export const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
export const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';

/** Куда Traccar SDK шлёт точки. */
export const INGEST_URL = `${SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/ingest`;

export const APP_VERSION = Constants.expoConfig?.version ?? '0.0.0';

/** Параметры трека (CLAUDE.md «Ловушки → Traccar SDK», SPEC §3). */
export const TRACKING = {
  accuracy: 'HIGH' as const,
  intervalSeconds: 30,
  distanceMeters: 50,
  // GPS не засыпает: точки идут, даже когда сотрудник стоит (это подтверждение присутствия)
  stopDetection: false,
  heartbeatIntervalSeconds: 300,
  wakeLock: true,
  buffer: true,
};

/** Сколько ждём точную точку при старте смены. */
export const FIX_TIMEOUT_START_MS = 20_000;
export const FIX_TIMEOUT_END_MS = 10_000;

export const isConfigured = () => SUPABASE_URL.startsWith('https://') && SUPABASE_ANON_KEY.length > 20;
