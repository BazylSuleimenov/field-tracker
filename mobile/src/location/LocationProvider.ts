// Трекинг спрятан за интерфейсом (CLAUDE.md, правило 9): основная реализация — Traccar SDK,
// запасная — expo-location. Остальной код знает только этот интерфейс.

export interface LocationProvider {
  /** Запустить трек для токена устройства. Разрешения должны быть уже выданы (экран «Проверка настроек»). */
  start(deviceToken: string, startedAtLabel: string): Promise<void>;
  stop(): Promise<void>;
  isRunning(): Promise<boolean>;
  /** Последние строки журнала (экран «Диагностика»). */
  logs(limit?: number): Promise<{ time: number; message: string }[]>;
}
