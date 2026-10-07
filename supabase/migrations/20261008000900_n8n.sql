-- Функции для n8n (SPEC §10). Вся логика в SQL, n8n только оркеструет и шлёт сообщения.
-- Роль n8n_service создаётся без пароля: пароль задаётся вручную в SQL Editor, не в миграции.

do $$
begin
  if not exists (select from pg_roles where rolname = 'n8n_service') then
    create role n8n_service login noinherit;
  end if;
end $$;

-- Детектор событий, которые видит только сервер: нет GPS, пропал сигнал, нет фото.
-- Один раз на эпизод: событие не повторяется, пока не придёт новая точка/запрос/фото.
create function public.n8n_detect_events() returns int
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_no_fix int := coalesce(public.setting_num('no_fix_minutes'), 10)::int;
  v_lost int := coalesce(public.setting_num('signal_lost_minutes'), 15)::int;
  v_face int := coalesce(public.setting_num('face_missing_minutes'), 15)::int;
  v_count int := 0;
  v_n int;
  r record;
begin
  -- Пропал сигнал: нет вообще ничего
  insert into public.shift_events (shift_id, employee_id, type, payload)
  select s.id, s.employee_id, 'signal_lost',
         jsonb_build_object('last_seen_at', greatest(s.last_seen_at, s.last_point_at, s.started_at),
                            'minutes_silent', floor(extract(epoch from now() - greatest(s.last_seen_at, s.last_point_at, s.started_at)) / 60))
  from public.shifts s
  where s.status = 'active'
    and greatest(s.last_seen_at, s.last_point_at, s.started_at) < now() - make_interval(mins => v_lost)
    and not exists (
      select 1 from public.shift_events se
      where se.shift_id = s.id and se.type = 'signal_lost'
        and se.occurred_at > greatest(s.last_seen_at, s.last_point_at, s.started_at));
  get diagnostics v_n = row_count;
  v_count := v_count + v_n;

  -- Нет GPS: телефон жив (heartbeat), но точек нет
  insert into public.shift_events (shift_id, employee_id, type, payload)
  select s.id, s.employee_id, 'no_fix',
         jsonb_build_object('last_point_at', s.last_point_at,
                            'minutes_without_gps', floor(extract(epoch from now() - coalesce(s.last_point_at, s.started_at)) / 60))
  from public.shifts s
  where s.status = 'active'
    and s.last_seen_at > now() - make_interval(mins => v_lost)
    and coalesce(s.last_point_at, s.started_at) < now() - make_interval(mins => v_no_fix)
    and not exists (
      select 1 from public.shift_events se
      where se.shift_id = s.id and se.type = 'no_fix'
        and se.occurred_at > coalesce(s.last_point_at, s.started_at));
  get diagnostics v_n = row_count;
  v_count := v_count + v_n;

  -- Нет фото старта / конца
  for r in
    select s.id, s.employee_id, k.kind
    from public.shifts s
    cross join lateral (values ('start'), ('end')) k(kind)
    where s.started_at > now() - interval '2 days'
      and (
        (k.kind = 'start' and s.started_at < now() - make_interval(mins => v_face))
        or (k.kind = 'end' and s.status = 'closed' and s.ended_at < now() - make_interval(mins => v_face))
      )
      and not exists (
        select 1 from public.face_checks fc
        where fc.shift_id = s.id and fc.kind = k.kind and fc.status <> 'pending')
      and not exists (
        select 1 from public.shift_events se
        where se.shift_id = s.id and se.type = 'face_missing' and se.payload ->> 'kind' = k.kind)
  loop
    insert into public.shift_events (shift_id, employee_id, type, payload)
    values (r.id, r.employee_id, 'face_missing', jsonb_build_object('kind', r.kind));
    perform public.refresh_shift_face_status(r.id);
    v_count := v_count + 1;
  end loop;

  return v_count;
end
$$;

create function public.n8n_pending_alerts(p_types text[])
returns table (
  id bigint, type text, occurred_at timestamptz, shift_id uuid, employee_id uuid,
  full_name text, tab_number text, zone_name text, shift_started_at timestamptz, payload jsonb
)
language sql stable security definer
set search_path = public, extensions
as $$
  select se.id, se.type, se.occurred_at, se.shift_id, se.employee_id,
         e.full_name, e.tab_number, z.name, s.started_at, se.payload
  from public.shift_events se
  join public.employees e on e.id = se.employee_id
  left join public.shifts s on s.id = se.shift_id
  left join public.work_zones z on z.id = s.zone_id
  where se.notified_at is null
    and se.type = any (p_types)
    and se.occurred_at > now() - interval '2 days'
  order by se.occurred_at
  limit 100
$$;

create function public.n8n_mark_notified(p_ids bigint[]) returns int
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_n int;
begin
  update public.shift_events set notified_at = now() where id = any (p_ids) and notified_at is null;
  get diagnostics v_n = row_count;
  return v_n;
end
$$;

create function public.n8n_auto_close_shifts()
returns table (shift_id uuid, full_name text, tab_number text, started_at timestamptz, ended_at timestamptz)
language plpgsql security definer
set search_path = public, extensions
as $$
#variable_conflict use_column
declare
  v_hours int := coalesce(public.setting_num('auto_close_hours'), 14)::int;
  v_tz text := coalesce(public.setting_text('timezone'), 'Asia/Almaty');
  r record;
  v_end timestamptz;
begin
  for r in
    select s.*, sc.start_time, sc.end_time, sc.workdays, sc.early_leave_tolerance_min, sc.lunch_minutes,
           e.full_name as emp_name, e.tab_number as emp_tab
    from public.shifts s
    join public.employees e on e.id = s.employee_id
    left join public.schedules sc on sc.id = s.schedule_id
    where s.status = 'active' and s.started_at < now() - make_interval(hours => v_hours)
    for update of s
  loop
    v_end := greatest(coalesce(r.last_point_at, r.started_at), r.started_at);
    update public.shifts set
      status = 'auto_closed',
      ended_at = v_end,
      early_leave_minutes = public.calc_early_leave_minutes(
        v_end, r.work_date, r.start_time, r.end_time, r.workdays, r.early_leave_tolerance_min, v_tz),
      worked_minutes = public.calc_worked_minutes(r.started_at, v_end, coalesce(r.lunch_minutes, 0))
    where id = r.id;
    insert into public.shift_events (shift_id, employee_id, type, payload)
    values (r.id, r.employee_id, 'auto_closed', jsonb_build_object('ended_at', v_end));
    perform public.refresh_shift_face_status(r.id);

    shift_id := r.id; full_name := r.emp_name; tab_number := r.emp_tab;
    started_at := r.started_at; ended_at := v_end;
    return next;
  end loop;
end
$$;

-- Дайджест за день по Asia/Almaty: один JSON с разделами.
create function public.n8n_daily_digest(p_date date) returns jsonb
language sql stable security definer
set search_path = public, extensions
as $$
  with tz as (select coalesce(public.setting_text('timezone'), 'Asia/Almaty') as v),
  day_shifts as (
    select s.*, e.full_name, e.tab_number
    from public.shifts s join public.employees e on e.id = s.employee_id
    where s.work_date = p_date
  ),
  day_events as (
    select se.*, e.full_name, e.tab_number
    from public.shift_events se join public.employees e on e.id = se.employee_id
    where (se.occurred_at at time zone (select v from tz))::date = p_date
  )
  select jsonb_build_object(
    'date', p_date,
    'late', coalesce((select jsonb_agg(jsonb_build_object('full_name', full_name, 'tab_number', tab_number,
              'minutes', late_minutes) order by late_minutes desc) from day_shifts where late_minutes > 0), '[]'),
    'early_leave', coalesce((select jsonb_agg(jsonb_build_object('full_name', full_name, 'tab_number', tab_number,
              'minutes', early_leave_minutes) order by early_leave_minutes desc) from day_shifts where early_leave_minutes > 0), '[]'),
    'absent', coalesce((
      select jsonb_agg(jsonb_build_object('full_name', e.full_name, 'tab_number', e.tab_number) order by e.full_name)
      from public.employees e
      join public.schedules sc on sc.id = e.schedule_id
      where e.role = 'worker' and e.is_active
        and extract(isodow from p_date)::int = any (sc.workdays)
        and (e.created_at at time zone (select v from tz))::date <= p_date
        and not exists (select 1 from public.shifts s where s.employee_id = e.id and s.work_date = p_date)), '[]'),
    'face_not_confirmed', coalesce((select jsonb_agg(jsonb_build_object('full_name', full_name, 'tab_number', tab_number,
              'face_status', face_status, 'shift_id', id)) from day_shifts where face_status in ('mismatch', 'no_face', 'missing')), '[]'),
    'auto_closed', coalesce((select jsonb_agg(jsonb_build_object('full_name', full_name, 'tab_number', tab_number))
              from day_shifts where status = 'auto_closed'), '[]'),
    'device_changed', coalesce((select jsonb_agg(jsonb_build_object('full_name', full_name, 'tab_number', tab_number,
              'new_model', payload ->> 'new_model')) from day_events where type = 'device_changed'), '[]'),
    'suspicious_jump', coalesce((select jsonb_agg(jsonb_build_object('full_name', full_name, 'tab_number', tab_number,
              'distance_m', payload -> 'distance_m', 'speed_kmh', payload -> 'speed_kmh')) from day_events where type = 'suspicious_jump'), '[]'),
    'clock_skew', coalesce((select jsonb_agg(jsonb_build_object('full_name', full_name, 'tab_number', tab_number,
              'skew_s', payload -> 'skew_s')) from day_events where type = 'clock_skew'), '[]'),
    'ingest_internal_errors', (select count(*) from public.ingest_rejects r
              where r.reason like 'internal:%' and (r.received_at at time zone (select v from tz))::date = p_date)
  )
$$;

-- Пути селфи старше срока хранения (удаляет Edge Function cleanup-selfies через Storage API).
create function public.expired_selfie_paths(p_limit int default 500) returns setof text
language sql stable security definer
set search_path = public, extensions
as $$
  select o.name from storage.objects o
  where o.bucket_id = 'selfies'
    and o.created_at < now() - make_interval(days => coalesce(public.setting_num('selfie_retention_days'), 90)::int)
  order by o.created_at
  limit greatest(1, least(coalesce(p_limit, 500), 1000))
$$;

revoke execute on function
  public.n8n_detect_events(),
  public.n8n_pending_alerts(text[]),
  public.n8n_mark_notified(bigint[]),
  public.n8n_auto_close_shifts(),
  public.n8n_daily_digest(date),
  public.expired_selfie_paths(int)
from public, anon, authenticated;

grant usage on schema public to n8n_service;
grant execute on function
  public.n8n_detect_events(),
  public.n8n_pending_alerts(text[]),
  public.n8n_mark_notified(bigint[]),
  public.n8n_auto_close_shifts(),
  public.n8n_daily_digest(date)
to n8n_service;

grant execute on function public.expired_selfie_paths(int) to service_role;
