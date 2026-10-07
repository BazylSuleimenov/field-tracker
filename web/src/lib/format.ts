// Форматирование: всё время — в Asia/Almaty (SPEC §7).
export const TZ = 'Asia/Almaty';

const timeFmt = new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
const dateFmt = new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' });
const dayMonthFmt = new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, day: 'numeric', month: 'long' });

export const fmtTime = (iso: string | null | undefined) => (iso ? timeFmt.format(new Date(iso)) : '—');
export const fmtDate = (iso: string | null | undefined) => (iso ? dateFmt.format(new Date(iso.length === 10 ? `${iso}T12:00:00+05:00` : iso)) : '—');
export const fmtDayMonth = (isoDate: string) => dayMonthFmt.format(new Date(`${isoDate}T12:00:00+05:00`));
export const fmtDateTime = (iso: string | null | undefined) => (iso ? `${fmtDate(iso)} ${fmtTime(iso)}` : '—');

/** 125 → «2 ч 05 мин», 0 → «—». */
export function fmtMinutes(min: number | null | undefined): string {
  if (!min) return '—';
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h} ч ${String(m).padStart(2, '0')} мин` : `${m} мин`;
}

/** 125 → «2:05». */
export const fmtHM = (min: number) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;

export function fmtAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'нет данных';
  const min = Math.floor((now - Date.parse(iso)) / 60000);
  if (min < 1) return 'только что';
  if (min < 60) return `${min} мин назад`;
  const h = Math.floor(min / 60);
  return h < 24 ? `${h} ч ${min % 60} мин назад` : fmtDateTime(iso);
}

export const fmtDistance = (m: number | null | undefined) =>
  m == null ? '—' : m < 1000 ? `${Math.round(m)} м` : `${(m / 1000).toFixed(1).replace('.', ',')} км`;

export const fmtPercent = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(Number(v) * 100)}%`);

/** Сегодня по Asia/Almaty в виде YYYY-MM-DD. */
export function todayLocal(): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return parts;
}

export const FACE_LABEL: Record<string, string> = {
  ok: 'Подтверждено',
  match: 'Совпало',
  mismatch: 'Не совпало',
  no_face: 'Лицо не найдено',
  multiple_faces: 'Несколько лиц',
  missing: 'Нет фото',
  no_reference: 'Нет эталона',
  error: 'Сбой сверки',
  pending: 'Ожидает',
};

export const EVENT_LABEL: Record<string, string> = {
  zone_exit: 'Вышел из зоны',
  zone_enter: 'Вернулся в зону',
  no_fix: 'Нет GPS',
  signal_lost: 'Пропал сигнал',
  suspicious_jump: 'Скачок координат',
  clock_skew: 'Неверное время на телефоне',
  auto_closed: 'Смена закрыта автоматически',
  gps_off: 'GPS выключен',
  permission_revoked: 'Отозвано разрешение',
  mock_location: 'Подмена GPS',
  app_restarted: 'Перезапуск приложения',
  device_changed: 'Смена телефона',
  start_rejected: 'Отказ в старте',
  face_mismatch: 'Лицо не совпало',
  face_no_face: 'Лицо не найдено',
  face_missing: 'Нет фото',
};

export const STATUS_LABEL: Record<string, string> = {
  active: 'Идёт',
  closed: 'Закрыта',
  auto_closed: 'Закрыта автоматически',
};
