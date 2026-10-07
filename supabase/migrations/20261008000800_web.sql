-- Данные для веб-панели (SPEC §9). Представления — security_invoker, поэтому действует RLS (только staff).

-- Онлайн: последняя точка каждой активной смены и «свежесть».
create view public.v_last_positions with (security_invoker = true) as
select
  s.id as shift_id,
  s.employee_id,
  e.full_name,
  e.tab_number,
  z.name as zone_name,
  s.started_at,
  s.late_minutes,
  s.last_point_at,
  s.last_seen_at,
  s.face_status,
  extensions.st_y(lp.point::extensions.geometry) as lat,
  extensions.st_x(lp.point::extensions.geometry) as lng,
  lp.accuracy_m,
  lp.battery_pct,
  lp.in_zone,
  case
    when s.last_point_at is null and s.last_seen_at is null then 'lost'
    when s.last_point_at is not null and s.last_point_at > now() - interval '5 minutes' then 'fresh'
    when s.last_seen_at is not null
         and s.last_seen_at > now() - make_interval(mins => coalesce(public.setting_num('signal_lost_minutes'), 15)::int)
         and coalesce(s.last_point_at, s.started_at) < now() - make_interval(mins => coalesce(public.setting_num('no_fix_minutes'), 10)::int)
      then 'no_fix'
    when s.last_point_at is not null
         and s.last_point_at > now() - make_interval(mins => coalesce(public.setting_num('signal_lost_minutes'), 15)::int)
      then 'stale'
    else 'lost'
  end as freshness
from public.shifts s
join public.employees e on e.id = s.employee_id
left join public.work_zones z on z.id = s.zone_id
left join lateral (
  select tp.point, tp.accuracy_m, tp.battery_pct, tp.in_zone
  from public.track_points tp
  where tp.shift_id = s.id
  order by tp.recorded_at desc
  limit 1
) lp on true
where s.status = 'active';

-- Обзор смен для таблицы и карточки.
create view public.v_shift_overview with (security_invoker = true) as
select
  s.id as shift_id,
  s.employee_id,
  e.full_name,
  e.tab_number,
  s.zone_id,
  z.name as zone_name,
  s.status,
  s.work_date,
  s.started_at,
  s.ended_at,
  s.worked_minutes,
  s.late_minutes,
  s.early_leave_minutes,
  s.face_status,
  s.clock_skew_s,
  s.start_distance_m,
  s.last_point_at,
  fs.status as face_start_status,
  fs.similarity as face_start_similarity,
  fs.storage_path as face_start_path,
  fs.late_upload as face_start_late,
  fe.status as face_end_status,
  fe.similarity as face_end_similarity,
  fe.storage_path as face_end_path,
  fe.late_upload as face_end_late,
  coalesce(ev.counts, '{}'::jsonb) as event_counts,
  (
    s.late_minutes > 0 or s.early_leave_minutes > 0 or s.status = 'auto_closed'
    or s.face_status in ('mismatch', 'no_face', 'missing')
    or coalesce(ev.counts, '{}'::jsonb) ?| array['zone_exit', 'no_fix', 'signal_lost', 'suspicious_jump',
                                                 'clock_skew', 'gps_off', 'permission_revoked', 'mock_location']
  ) as has_violations
from public.shifts s
join public.employees e on e.id = s.employee_id
left join public.work_zones z on z.id = s.zone_id
left join public.face_checks fs on fs.shift_id = s.id and fs.kind = 'start'
left join public.face_checks fe on fe.shift_id = s.id and fe.kind = 'end'
left join lateral (
  select jsonb_object_agg(t.type, t.cnt) as counts
  from (
    select se.type, count(*) as cnt
    from public.shift_events se
    where se.shift_id = s.id
    group by se.type
  ) t
) ev on true;

-- Зоны с геометрией в GeoJSON (для карты и редактора).
create view public.v_zones with (security_invoker = true) as
select
  z.id, z.name, z.buffer_m, z.is_active, z.created_at,
  extensions.st_asgeojson(z.area)::jsonb as geojson,
  (select count(*) from public.employees e where e.zone_id = z.id and e.is_active) as employees_count
from public.work_zones z;

-- Трек смены: lat/lng числами (PostgREST иначе вернёт geography в hex).
create function public.get_shift_track(p_shift_id uuid)
returns table (
  recorded_at timestamptz, lat double precision, lng double precision, accuracy_m numeric,
  speed_mps numeric, battery_pct numeric, in_zone boolean
)
language sql stable security invoker
set search_path = public, extensions
as $$
  select tp.recorded_at,
         extensions.st_y(tp.point::extensions.geometry),
         extensions.st_x(tp.point::extensions.geometry),
         tp.accuracy_m, tp.speed_mps, tp.battery_pct, tp.in_zone
  from public.track_points tp
  where tp.shift_id = p_shift_id
  order by tp.recorded_at
$$;

-- Сохранение зоны из редактора: GeoJSON Polygon в WGS84.
create function public.upsert_zone(
  p_id uuid,
  p_name text,
  p_geojson jsonb,
  p_buffer_m int,
  p_is_active boolean default true
) returns jsonb
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_geom extensions.geometry;
  v_id uuid;
begin
  if not public.is_admin() then return public._err('FORBIDDEN'); end if;
  if coalesce(trim(p_name), '') = '' then return public._err('BAD_NAME'); end if;
  begin
    v_geom := extensions.st_setsrid(extensions.st_geomfromgeojson(p_geojson::text), 4326);
  exception when others then
    return public._err('BAD_GEOMETRY');
  end;
  if extensions.geometrytype(v_geom) <> 'POLYGON' or not extensions.st_isvalid(v_geom) then
    return public._err('BAD_GEOMETRY');
  end if;

  if p_id is null then
    insert into public.work_zones (name, area, buffer_m, is_active)
    values (trim(p_name), v_geom::extensions.geography, coalesce(p_buffer_m, 100), coalesce(p_is_active, true))
    returning id into v_id;
  else
    update public.work_zones
    set name = trim(p_name), area = v_geom::extensions.geography,
        buffer_m = coalesce(p_buffer_m, buffer_m), is_active = coalesce(p_is_active, is_active)
    where id = p_id
    returning id into v_id;
    if v_id is null then return public._err('NOT_FOUND'); end if;
  end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end
$$;

create function public.revoke_device(p_employee_id uuid) returns jsonb
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  if not public.is_admin() then return public._err('FORBIDDEN'); end if;
  update public.devices set revoked_at = now() where employee_id = p_employee_id and revoked_at is null;
  return jsonb_build_object('ok', true, 'revoked', found);
end
$$;

-- Табель за месяц: сотрудники × дни (SPEC §7).
create function public.timesheet(p_month date)
returns table (
  employee_id uuid,
  tab_number text,
  full_name text,
  day date,
  codes text[],
  worked_minutes int,
  late_minutes int,
  early_leave_minutes int,
  shift_ids uuid[]
)
language plpgsql stable security definer
set search_path = public, extensions
as $$
#variable_conflict use_column
declare
  v_tz text := coalesce(public.setting_text('timezone'), 'Asia/Almaty');
  v_from date := date_trunc('month', p_month)::date;
  v_to date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_today date := (now() at time zone v_tz)::date;
begin
  if not public.is_staff() then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  return query
  with emp as (
    select e.id, e.tab_number, e.full_name, e.created_at, sc.workdays
    from public.employees e
    left join public.schedules sc on sc.id = e.schedule_id
    where e.role = 'worker' and (e.is_active or exists (
      select 1 from public.shifts s where s.employee_id = e.id and s.work_date between v_from and v_to))
  ),
  days as (
    select d::date as day from generate_series(v_from, v_to, interval '1 day') d
  ),
  agg as (
    select
      s.employee_id,
      s.work_date,
      sum(coalesce(s.worked_minutes, 0))::int as worked,
      sum(s.late_minutes)::int as late,
      sum(s.early_leave_minutes)::int as early,
      bool_or(s.status = 'auto_closed') as auto_closed,
      bool_or(s.face_status in ('mismatch', 'no_face', 'missing')) as face_bad,
      array_agg(s.id order by s.started_at) as ids
    from public.shifts s
    where s.work_date between v_from and v_to
    group by s.employee_id, s.work_date
  )
  select
    emp.id,
    emp.tab_number,
    emp.full_name,
    days.day,
    case
      when agg.employee_id is null then
        case
          when days.day <= v_today
               and days.day >= (emp.created_at at time zone v_tz)::date
               and extract(isodow from days.day)::int = any (coalesce(emp.workdays, '{}'))
            then array['Н']
          else array[]::text[]
        end
      else
        coalesce(nullif(array_remove(array[
          case when agg.late > 0 then 'ОП' end,
          case when agg.early > 0 then 'РУ' end,
          case when agg.auto_closed then 'АЗ' end,
          case when agg.face_bad then 'ЛН' end
        ], null), '{}'), array['Я'])
    end,
    coalesce(agg.worked, 0),
    coalesce(agg.late, 0),
    coalesce(agg.early, 0),
    coalesce(agg.ids, array[]::uuid[])
  from emp
  cross join days
  left join agg on agg.employee_id = emp.id and agg.work_date = days.day
  order by emp.full_name, days.day;
end
$$;

revoke all on public.v_last_positions, public.v_shift_overview, public.v_zones from anon;
revoke execute on function
  public.get_shift_track(uuid),
  public.upsert_zone(uuid, text, jsonb, int, boolean),
  public.revoke_device(uuid),
  public.timesheet(date)
from public, anon;
grant execute on function
  public.get_shift_track(uuid),
  public.upsert_zone(uuid, text, jsonb, int, boolean),
  public.revoke_device(uuid),
  public.timesheet(date)
to authenticated;
