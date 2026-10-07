-- Базовые расширения и настройки (SPEC §3)

create schema if not exists extensions;
create extension if not exists postgis with schema extensions;
create extension if not exists pgcrypto with schema extensions;

create table public.settings (
  key text primary key,
  value jsonb not null,
  description text not null default '',
  updated_at timestamptz not null default now()
);

comment on table public.settings is 'Параметры заказчика (SPEC §3). Меняются без миграций.';

insert into public.settings (key, value, description) values
  ('timezone',                  '"Asia/Almaty"', 'Часовой пояс табеля и отображения'),
  ('min_start_accuracy_m',      '100',  'Мин. точность GPS для старта смены, м'),
  ('no_fix_minutes',            '10',   'Порог «нет GPS»: heartbeat идут, точек нет, мин'),
  ('signal_lost_minutes',       '15',   'Порог «пропал сигнал»: нет никаких запросов, мин'),
  ('track_gap_minutes',         '10',   'Порог разрыва трека в табеле, мин'),
  ('jump_speed_kmh',            '150',  'Порог скорости «скачка» между соседними точками, км/ч'),
  ('jump_min_distance_m',       '500',  'Мин. расстояние скачка, чтобы не ловить шум GPS, м'),
  ('clock_skew_max_minutes',    '5',    'Допустимое расхождение часов телефона при старте, мин'),
  ('future_tolerance_minutes',  '5',    'Насколько точка может быть «из будущего» по часам телефона, мин'),
  ('auto_close_hours',          '14',   'Автозакрытие забытой смены, ч'),
  ('face_similarity_threshold', '0.80', 'Порог сходства лица (0..1)'),
  ('face_mode',                 '"flag"', 'flag — не блокировать смену; block — зарезервировано'),
  ('face_retake_max',           '2',    'Пересъёмок, если лицо не найдено'),
  ('face_missing_minutes',      '15',   'Через сколько минут после старта/конца нет фото = face_missing'),
  ('face_late_upload_minutes',  '15',   'Фото загружено позже — помечается как late_upload'),
  ('face_max_attempts',         '5',    'Жёсткий лимит попыток сверки на одну проверку'),
  ('selfie_retention_days',     '90',   'Срок хранения селфи, дней');

create function public.setting_text(p_key text) returns text
language sql stable
set search_path = public, extensions
as $$
  select value #>> '{}' from public.settings where key = p_key
$$;

create function public.setting_num(p_key text) returns numeric
language sql stable
set search_path = public, extensions
as $$
  select (value #>> '{}')::numeric from public.settings where key = p_key
$$;
