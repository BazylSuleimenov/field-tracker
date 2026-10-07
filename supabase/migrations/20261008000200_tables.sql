-- Таблицы (SPEC §5)

create table public.schedules (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  start_time time not null,
  end_time time not null,
  workdays int[] not null default '{1,2,3,4,5}',
  late_tolerance_min int not null default 10 check (late_tolerance_min >= 0),
  early_leave_tolerance_min int not null default 10 check (early_leave_tolerance_min >= 0),
  lunch_minutes int not null default 0 check (lunch_minutes >= 0),
  created_at timestamptz not null default now(),
  check (workdays <@ array[1, 2, 3, 4, 5, 6, 7])
);

create table public.work_zones (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  area extensions.geography(Polygon, 4326) not null,
  buffer_m int not null default 100 check (buffer_m between 0 and 5000),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);
create index work_zones_area_idx on public.work_zones using gist (area);

create table public.employees (
  id uuid primary key references auth.users (id) on delete cascade,
  tab_number text not null unique check (tab_number ~ '^[0-9A-Za-z_-]{1,20}$'),
  full_name text not null,
  role text not null default 'worker' check (role in ('worker', 'supervisor', 'admin')),
  schedule_id uuid references public.schedules (id) on delete set null,
  zone_id uuid references public.work_zones (id) on delete set null,
  supervisor_id uuid references public.employees (id) on delete set null,
  is_active boolean not null default true,
  pd_consent_at timestamptz,
  bio_consent_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.devices (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees (id) on delete cascade,
  device_token text not null unique check (length(device_token) >= 32),
  install_id text,
  model text,
  os_version text,
  app_version text,
  registered_at timestamptz not null default now(),
  revoked_at timestamptz
);
create unique index devices_one_active_idx on public.devices (employee_id) where revoked_at is null;

create table public.shifts (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees (id) on delete cascade,
  device_id uuid references public.devices (id) on delete set null,
  zone_id uuid references public.work_zones (id) on delete set null,
  schedule_id uuid references public.schedules (id) on delete set null,
  status text not null default 'active' check (status in ('active', 'closed', 'auto_closed')),
  work_date date not null,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  start_point extensions.geography(Point, 4326),
  end_point extensions.geography(Point, 4326),
  start_accuracy_m numeric,
  start_distance_m numeric,
  start_is_mock boolean not null default false,
  end_is_mock boolean,
  clock_skew_s int,
  late_minutes int not null default 0,
  early_leave_minutes int not null default 0,
  worked_minutes int,
  last_point_at timestamptz,
  last_seen_at timestamptz,
  face_status text not null default 'pending'
    check (face_status in ('ok', 'mismatch', 'no_face', 'missing', 'no_reference', 'error', 'pending')),
  device_info jsonb not null default '{}',
  created_at timestamptz not null default now(),
  check (ended_at is null or ended_at >= started_at),
  check ((status = 'active') = (ended_at is null))
);
create unique index shifts_one_active_idx on public.shifts (employee_id) where status = 'active';
create index shifts_employee_started_idx on public.shifts (employee_id, started_at desc);
create index shifts_work_date_idx on public.shifts (work_date);

create table public.track_points (
  id bigint generated always as identity primary key,
  shift_id uuid not null references public.shifts (id) on delete cascade,
  employee_id uuid not null references public.employees (id) on delete cascade,
  recorded_at timestamptz not null,
  received_at timestamptz not null default now(),
  point extensions.geography(Point, 4326) not null,
  accuracy_m numeric,
  altitude_m numeric,
  speed_mps numeric,
  bearing numeric,
  battery_pct numeric,
  charging boolean,
  in_zone boolean,
  unique (shift_id, recorded_at)
);
create index track_points_employee_recorded_idx on public.track_points (employee_id, recorded_at desc);
create index track_points_point_idx on public.track_points using gist (point);

create table public.shift_events (
  id bigint generated always as identity primary key,
  shift_id uuid references public.shifts (id) on delete cascade,
  employee_id uuid not null references public.employees (id) on delete cascade,
  type text not null check (type in (
    'zone_exit', 'zone_enter', 'no_fix', 'signal_lost', 'suspicious_jump', 'clock_skew', 'auto_closed',
    'gps_off', 'permission_revoked', 'mock_location', 'app_restarted',
    'device_changed', 'start_rejected',
    'face_mismatch', 'face_no_face', 'face_missing'
  )),
  occurred_at timestamptz not null default now(),
  payload jsonb not null default '{}',
  notified_at timestamptz,
  created_at timestamptz not null default now()
);
create index shift_events_shift_idx on public.shift_events (shift_id, occurred_at);
create index shift_events_employee_idx on public.shift_events (employee_id, occurred_at desc);
create index shift_events_pending_idx on public.shift_events (type, occurred_at) where notified_at is null;

create table public.face_references (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees (id) on delete cascade,
  storage_path text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'replaced')),
  source text not null default 'selfie' check (source in ('selfie', 'admin_upload')),
  created_at timestamptz not null default now(),
  reviewed_by uuid references public.employees (id) on delete set null,
  reviewed_at timestamptz
);
create unique index face_references_one_approved_idx on public.face_references (employee_id) where status = 'approved';
create index face_references_employee_idx on public.face_references (employee_id, created_at desc);

create table public.face_checks (
  id uuid primary key default gen_random_uuid(),
  shift_id uuid not null references public.shifts (id) on delete cascade,
  employee_id uuid not null references public.employees (id) on delete cascade,
  kind text not null check (kind in ('start', 'end')),
  storage_path text not null,
  reference_id uuid references public.face_references (id) on delete set null,
  status text not null default 'pending'
    check (status in ('pending', 'match', 'mismatch', 'no_face', 'multiple_faces', 'no_reference', 'error')),
  similarity numeric,
  faces_count int,
  attempt int not null default 1,
  late_upload boolean not null default false,
  error_detail text,
  checked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (shift_id, kind)
);

create table public.ingest_rejects (
  id bigint generated always as identity primary key,
  received_at timestamptz not null default now(),
  token_suffix text,
  reason text not null,
  payload jsonb not null default '{}'
);
create index ingest_rejects_received_idx on public.ingest_rejects (received_at desc);
