-- Чистые функции расчёта (SPEC §7). Покрыты тестами tests/db/calc.test.ts.

-- Опоздание: если старт позже начала графика + допуск, считаем минуты от начала графика (допуск не вычитается).
create function public.calc_late_minutes(
  p_started_at timestamptz,
  p_work_date date,
  p_start_time time,
  p_workdays int[],
  p_tolerance int,
  p_tz text
) returns int
language sql immutable
set search_path = public, extensions
as $$
  select case
    when p_started_at is null or p_start_time is null or p_work_date is null then 0
    when not (extract(isodow from p_work_date)::int = any (coalesce(p_workdays, '{}'))) then 0
    when p_started_at > ((p_work_date + p_start_time) at time zone p_tz) + make_interval(mins => coalesce(p_tolerance, 0))
      then floor(extract(epoch from p_started_at - ((p_work_date + p_start_time) at time zone p_tz)) / 60)::int
    else 0
  end
$$;

-- Ранний уход: если конец раньше конца графика − допуск, считаем минуты до конца графика.
-- Ночной график (конец <= начала) заканчивается на следующий день.
create function public.calc_early_leave_minutes(
  p_ended_at timestamptz,
  p_work_date date,
  p_start_time time,
  p_end_time time,
  p_workdays int[],
  p_tolerance int,
  p_tz text
) returns int
language sql immutable
set search_path = public, extensions
as $$
  with s as (
    select (((p_work_date + case when p_end_time <= p_start_time then 1 else 0 end) + p_end_time)
             at time zone p_tz) as end_ts
  )
  select case
    when p_ended_at is null or p_end_time is null or p_start_time is null or p_work_date is null then 0
    when not (extract(isodow from p_work_date)::int = any (coalesce(p_workdays, '{}'))) then 0
    when p_ended_at < (select end_ts from s) - make_interval(mins => coalesce(p_tolerance, 0))
      then floor(extract(epoch from (select end_ts from s) - p_ended_at) / 60)::int
    else 0
  end
$$;

-- Отработано = конец − начало − обед, не меньше нуля.
create function public.calc_worked_minutes(p_started_at timestamptz, p_ended_at timestamptz, p_lunch int)
returns int
language sql immutable
set search_path = public, extensions
as $$
  select case
    when p_started_at is null or p_ended_at is null then null
    else greatest(0, floor(extract(epoch from p_ended_at - p_started_at) / 60)::int - coalesce(p_lunch, 0))
  end
$$;

-- Статус одной проверки лица по ответу CompreFace.
create function public.calc_face_check_status(
  p_faces_count int,
  p_similarity numeric,
  p_threshold numeric,
  p_error text
) returns text
language sql immutable
set search_path = public, extensions
as $$
  select case
    when p_error = 'no_reference' then 'no_reference'
    when p_error = 'no_face' then 'no_face'
    when p_error is not null then 'error'
    when coalesce(p_faces_count, 0) = 0 then 'no_face'
    when p_faces_count > 1 then 'multiple_faces'
    when p_similarity is null then 'error'
    when p_similarity >= p_threshold then 'match'
    else 'mismatch'
  end
$$;

-- Статус лица всей смены, по приоритету SPEC §7.
-- p_start / p_end — статусы проверок (null — проверки нет), *_due — срок появления фото прошёл.
create function public.calc_face_status(
  p_start text,
  p_end text,
  p_start_due boolean,
  p_end_due boolean,
  p_shift_ended boolean,
  p_has_reference boolean
) returns text
language plpgsql immutable
set search_path = public, extensions
as $$
declare
  v_start text := nullif(p_start, 'pending');
  v_end text := nullif(p_end, 'pending');
  v_all text[] := array_remove(array[v_start, v_end], null);
begin
  if 'mismatch' = any (v_all) then return 'mismatch'; end if;
  if 'no_face' = any (v_all) or 'multiple_faces' = any (v_all) then return 'no_face'; end if;
  if (v_start is null and coalesce(p_start_due, false)) or (v_end is null and coalesce(p_end_due, false)) then
    return 'missing';
  end if;
  if not coalesce(p_has_reference, false) or 'no_reference' = any (v_all) then return 'no_reference'; end if;
  if 'error' = any (v_all) then return 'error'; end if;
  if v_start = 'match' and (v_end = 'match' or not coalesce(p_shift_ended, false)) then return 'ok'; end if;
  return 'pending';
end
$$;

-- Пересчёт face_status смены по данным (не чистая: читает таблицы и now()).
create function public.refresh_shift_face_status(p_shift_id uuid) returns text
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_shift public.shifts%rowtype;
  v_start text;
  v_end text;
  v_has_ref boolean;
  v_due_min numeric := coalesce(public.setting_num('face_missing_minutes'), 15);
  v_status text;
begin
  select * into v_shift from public.shifts where id = p_shift_id;
  if not found then return null; end if;

  select status into v_start from public.face_checks where shift_id = p_shift_id and kind = 'start';
  select status into v_end from public.face_checks where shift_id = p_shift_id and kind = 'end';
  select exists (
    select 1 from public.face_references where employee_id = v_shift.employee_id and status = 'approved'
  ) into v_has_ref;

  -- Селфи конца ждём только у смены, закрытой сотрудником.
  -- Автозакрытая смена его не ждёт: его не будет по определению (смена и так получает код АЗ).
  v_status := public.calc_face_status(
    v_start,
    v_end,
    now() > v_shift.started_at + make_interval(mins => v_due_min::int),
    v_shift.status = 'closed' and now() > v_shift.ended_at + make_interval(mins => v_due_min::int),
    v_shift.status = 'closed',
    v_has_ref
  );

  update public.shifts set face_status = v_status where id = p_shift_id and face_status is distinct from v_status;
  return v_status;
end
$$;

revoke execute on function public.refresh_shift_face_status(uuid) from public, anon, authenticated;
grant execute on function public.refresh_shift_face_status(uuid) to service_role;
