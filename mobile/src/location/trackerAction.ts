// Что сделать с трекером во время смены. Чистая функция без зависимостей от React Native — её тестирует vitest
// (tests/mobile/tracker-action.test.ts).
//
// Трекер запоминает токен, с которым его запустили. Если токен сменился (повторный вход выдал новый),
// а трекер всё ещё шлёт точки со старым, сервер отклоняет их как revoked_token — трек молча пропадает.

export type TrackerAction = 'none' | 'start' | 'restart';

export function trackerAction(running: boolean, trackerToken: string | null, deviceToken: string | null): TrackerAction {
  if (!deviceToken) return 'none';
  if (!running) return 'start';
  // null — трекер запущен версией приложения, которая ещё не запоминала токен: перезапускаем на всякий случай
  if (trackerToken !== deviceToken) return 'restart';
  return 'none';
}
