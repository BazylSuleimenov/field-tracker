-- Production-1: месячное партиционирование GPS-точек по recorded_at (UTC).
-- Миграция выполняется до пилота. На время копирования блокирует запись в track_points.

-- Представление хранит зависимость от OID старой таблицы; пересоздадим после переключения.
drop view public.v_last_positions;

lock table public.track_points in access exclusive mode;
alter table public.track_points rename to track_points_legacy;
alter table public.track_points_legacy rename constraint track_points_pkey to track_points_legacy_pkey;
alter table public.track_points_legacy rename constraint track_points_shift_id_recorded_at_key to track_points_legacy_shift_recorded_key;
alter index public.track_points_employee_recorded_idx rename to track_points_legacy_employee_recorded_idx;
alter index public.track_points_point_idx rename to track_points_legacy_point_idx;
alter sequence public.track_points_id_seq rename to track_points_legacy_id_seq;

create table public.track_points (
  id bigint generated always as identity,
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
  primary key (id, recorded_at),
  unique (shift_id, recorded_at)
) partition by range (recorded_at);

create index track_points_employee_recorded_idx on public.track_points (employee_id, recorded_at desc);
create index track_points_point_idx on public.track_points using gist (point);

-- Создаём разделы для всех существующих данных и запас на три месяца вперёд.
do $$
declare
  v_month timestamptz;
  v_last timestamptz := date_trunc('month', now(), 'UTC') + interval '3 months';
begin
  select least(
    coalesce(date_trunc('month', min(recorded_at), 'UTC'), date_trunc('month', now(), 'UTC')),
    date_trunc('month', now(), 'UTC') - interval '1 month'
  ) into v_month
  from public.track_points_legacy;

  while v_month <= v_last loop
    execute format(
      'create table public.%I partition of public.track_points for values from (%L) to (%L)',
      'track_points_' || to_char(v_month at time zone 'UTC', 'YYYYMM'),
      v_month,
      v_month + interval '1 month'
    );
    v_month := v_month + interval '1 month';
  end loop;
end
$$;

-- Последняя страховка: ingest не должен потерять точку, если обслуживание разделов пропущено.
create table public.track_points_default partition of public.track_points default;

insert into public.track_points (
  id, shift_id, employee_id, recorded_at, received_at, point, accuracy_m, altitude_m,
  speed_mps, bearing, battery_pct, charging, in_zone
)
overriding system value
select
  id, shift_id, employee_id, recorded_at, received_at, point, accuracy_m, altitude_m,
  speed_mps, bearing, battery_pct, charging, in_zone
from public.track_points_legacy
order by recorded_at, id;

do $$
declare
  v_old bigint;
  v_new bigint;
  v_max bigint;
begin
  select count(*), max(id) into v_old, v_max from public.track_points_legacy;
  select count(*) into v_new from public.track_points;
  if v_old <> v_new then
    raise exception 'track_points migration count mismatch: old %, new %', v_old, v_new;
  end if;
  perform setval(
    pg_get_serial_sequence('public.track_points', 'id'),
    greatest(coalesce(v_max, 1), 1),
    v_max is not null
  );
end
$$;

alter table public.track_points enable row level security;
create policy track_points_select on public.track_points for select to authenticated using (public.is_staff());
grant select on public.track_points to authenticated;
revoke insert, update, delete on public.track_points from authenticated;

create trigger track_points_in_zone before insert on public.track_points
  for each row execute function public._track_point_set_in_zone();
create trigger track_points_zone_events after insert on public.track_points
  for each row execute function public._track_point_zone_events();

-- Перепривязываем объекты, которые зависели от старой таблицы.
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

revoke all on public.v_last_positions from public, anon;
grant select on public.v_last_positions to authenticated;

create or replace function public.get_shift_track(p_shift_id uuid)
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

drop table public.track_points_legacy;

-- Создаёт недостающие будущие разделы. Если в default уже есть строки нужного месяца,
-- ничего не перемещает автоматически: возвращает default_not_empty для ручного разбора.
create function public.ensure_track_points_partitions(p_months_ahead int default 3) returns jsonb
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_month timestamptz := date_trunc('month', now(), 'UTC');
  v_last timestamptz := v_month + make_interval(months => greatest(0, least(coalesce(p_months_ahead, 3), 12)));
  v_name text;
  v_has_default boolean;
  v_created text[] := '{}';
  v_skipped text[] := '{}';
begin
  -- Эту служебную функцию вызывает только service_role; JWT пользователя здесь недопустим.
  if auth.uid() is not null then raise exception 'FORBIDDEN'; end if;

  while v_month <= v_last loop
    v_name := 'track_points_' || to_char(v_month at time zone 'UTC', 'YYYYMM');
    if to_regclass('public.' || v_name) is null then
      execute 'select exists (select 1 from public.track_points_default where recorded_at >= $1 and recorded_at < $2)'
        into v_has_default using v_month, v_month + interval '1 month';
      if v_has_default then
        v_skipped := array_append(v_skipped, v_name || ':default_not_empty');
      else
        execute format(
          'create table public.%I partition of public.track_points for values from (%L) to (%L)',
          v_name, v_month, v_month + interval '1 month'
        );
        v_created := array_append(v_created, v_name);
      end if;
    end if;
    v_month := v_month + interval '1 month';
  end loop;

  return jsonb_build_object(
    'ok', cardinality(v_skipped) = 0,
    'created', to_jsonb(v_created),
    'skipped', to_jsonb(v_skipped),
    'default_rows', (select count(*) from public.track_points_default)
  );
end
$$;

create function public.track_points_partition_status()
returns table (partition_name text, partition_bound text, estimated_rows bigint)
language plpgsql stable security definer
set search_path = public, extensions
as $$
begin
  if auth.uid() is not null then raise exception 'FORBIDDEN'; end if;
  return query
  select c.relname::text, pg_get_expr(c.relpartbound, c.oid), greatest(c.reltuples, 0)::bigint
  from pg_inherits i
  join pg_class p on p.oid = i.inhparent
  join pg_class c on c.oid = i.inhrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and p.relname = 'track_points'
  order by c.relname;
end
$$;

revoke execute on function public.ensure_track_points_partitions(int), public.track_points_partition_status()
from public, anon, authenticated;
grant execute on function public.ensure_track_points_partitions(int), public.track_points_partition_status()
to service_role;
