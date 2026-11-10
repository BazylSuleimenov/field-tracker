-- 1. ingest_point: окно смены учитывает расхождение часов телефона (shifts.clock_skew_s).
--    Раньше окно было started_at − 1 мин … ended_at + 1 мин по времени телефона, и при отстающих
--    или спешащих часах точки в начале и в конце смены отклонялись как no_shift.
-- 2. get_my_profile(p_device_token): поле device_active — приложение узнаёт, что его устройство отозвано
--    (сброс PIN, «Отозвать устройство» в панели), и не шлёт трек с мёртвым токеном.

insert into public.settings (key, value, description) values
  ('clock_skew_window_max_minutes', '60', 'Максимальное расширение окна смены на расхождение часов телефона, мин')
on conflict (key) do nothing;

create or replace function public.ingest_point(
  p_token text,
  p_lat double precision,
  p_lon double precision,
  p_timestamp text,
  p_accuracy double precision default null,
  p_altitude double precision default null,
  p_speed_knots double precision default null,
  p_bearing double precision default null,
  p_batt double precision default null,
  p_charge boolean default null,
  p_alarm text default null
) returns text
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_payload jsonb := jsonb_build_object(
    'lat', p_lat, 'lon', p_lon, 'timestamp', p_timestamp, 'accuracy', p_accuracy,
    'speed', p_speed_knots, 'batt', p_batt, 'alarm', p_alarm);
  v_dev public.devices%rowtype;
  v_recorded timestamptz;
  v_ts_num numeric;
  v_future_min numeric := coalesce(public.setting_num('future_tolerance_minutes'), 5);
  v_skew_cap_s numeric := coalesce(public.setting_num('clock_skew_window_max_minutes'), 60) * 60;
  v_shift public.shifts%rowtype;
  v_point extensions.geography;
  v_id bigint;
  v_prev record;
  v_dist numeric;
  v_dt numeric;
  v_kmh numeric;
begin
  -- 1. Токен → устройство
  if p_token is null or length(p_token) < 32 then
    return public._ingest_reject(p_token, 'bad_token', v_payload);
  end if;
  select * into v_dev from public.devices where device_token = p_token;
  if not found then
    return public._ingest_reject(p_token, 'unknown_token', v_payload);
  end if;

  -- 2. Время записи точки. SDK шлёт секунды; на всякий случай понимаем миллисекунды и ISO.
  begin
    if p_timestamp ~ '^\s*[0-9]+(\.[0-9]+)?\s*$' then
      v_ts_num := p_timestamp::numeric;
      if v_ts_num > 100000000000 then v_ts_num := v_ts_num / 1000; end if;
      v_recorded := to_timestamp(v_ts_num::double precision);
    else
      v_recorded := p_timestamp::timestamptz;
    end if;
  exception when others then
    return public._ingest_reject(p_token, 'bad_timestamp', v_payload);
  end;
  if v_recorded is null or v_recorded < now() - interval '30 days' then
    return public._ingest_reject(p_token, 'bad_timestamp', v_payload);
  end if;
  if v_recorded > now() + make_interval(mins => v_future_min::int) then
    return public._ingest_reject(p_token, 'future_timestamp', v_payload);
  end if;

  -- 3. Отозванный токен принимаем только для точек, записанных до отзыва
  if v_dev.revoked_at is not null and v_recorded > v_dev.revoked_at then
    return public._ingest_reject(p_token, 'revoked_token', v_payload);
  end if;

  -- 4. Heartbeat (без координат): телефон жив
  if p_lat is null or p_lon is null then
    update public.shifts set last_seen_at = greatest(coalesce(last_seen_at, now()), now())
    where employee_id = v_dev.employee_id and status = 'active';
    if found then return 'heartbeat'; end if;
    return 'heartbeat_no_shift';
  end if;

  if p_lat not between -90 and 90 or p_lon not between -180 and 180 or (p_lat = 0 and p_lon = 0) then
    return public._ingest_reject(p_token, 'bad_coords', v_payload);
  end if;

  -- 5. Смена по времени записи (а не по «текущей»): поздние точки попадают в свою смену.
  --    Время записи — по часам телефона, поэтому окно расширяем на расхождение часов, измеренное
  --    при старте (clock_skew_s = время телефона − время сервера), но не больше clock_skew_window_max_minutes.
  --    Если в расширенные окна попали две смены, выбираем ту, в чьё обычное окно попадает время,
  --    исправленное на расхождение.
  select s.* into v_shift
  from public.shifts s
  cross join lateral (
    select make_interval(secs => 60 + least(abs(coalesce(s.clock_skew_s, 0)), v_skew_cap_s)::double precision) as tol,
           v_recorded - make_interval(secs => coalesce(s.clock_skew_s, 0)::double precision) as corrected
  ) w
  where s.employee_id = v_dev.employee_id
    and v_recorded >= s.started_at - w.tol
    and v_recorded <= coalesce(s.ended_at + w.tol, now() + make_interval(mins => v_future_min::int) + w.tol)
  order by
    (w.corrected >= s.started_at - interval '1 minute'
      and w.corrected <= coalesce(s.ended_at + interval '1 minute', 'infinity'::timestamptz)) desc,
    s.started_at desc
  limit 1;
  if not found then
    return public._ingest_reject(p_token, 'no_shift', v_payload);
  end if;

  v_point := extensions.st_setsrid(extensions.st_makepoint(p_lon, p_lat), 4326)::extensions.geography;

  insert into public.track_points (
    shift_id, employee_id, recorded_at, point, accuracy_m, altitude_m, speed_mps, bearing, battery_pct, charging
  ) values (
    v_shift.id, v_dev.employee_id, v_recorded, v_point,
    case when p_accuracy >= 0 then p_accuracy end,
    p_altitude,
    case when p_speed_knots >= 0 then round((p_speed_knots / 1.94384)::numeric, 2) end,
    p_bearing,
    case when p_batt between 0 and 100 then p_batt end,
    p_charge
  )
  on conflict (shift_id, recorded_at) do nothing
  returning id into v_id;

  if v_id is null then
    return 'duplicate';
  end if;

  update public.shifts set
    last_point_at = greatest(coalesce(last_point_at, v_recorded), v_recorded),
    last_seen_at = greatest(coalesce(last_seen_at, now()), now())
  where id = v_shift.id;

  -- 6. Скачок относительно предыдущей точки
  select tp.recorded_at, tp.point into v_prev
  from public.track_points tp
  where tp.shift_id = v_shift.id and tp.recorded_at < v_recorded
  order by tp.recorded_at desc
  limit 1;
  if found then
    v_dist := extensions.st_distance(v_prev.point, v_point);
    v_dt := extract(epoch from v_recorded - v_prev.recorded_at);
    if v_dt > 0 and v_dist >= coalesce(public.setting_num('jump_min_distance_m'), 500) then
      v_kmh := v_dist / v_dt * 3.6;
      if v_kmh > coalesce(public.setting_num('jump_speed_kmh'), 150) then
        insert into public.shift_events (shift_id, employee_id, type, occurred_at, payload)
        values (v_shift.id, v_dev.employee_id, 'suspicious_jump', v_recorded,
                jsonb_build_object('distance_m', round(v_dist), 'seconds', round(v_dt), 'speed_kmh', round(v_kmh)));
      end if;
    end if;
  end if;

  return 'accepted';
exception when others then
  -- Неожиданная ошибка в данных не должна блокировать очередь телефона.
  -- Временные ошибки соединения до сюда не доходят: их увидит Edge Function и ответит 503.
  return public._ingest_reject(p_token, 'internal:' || sqlstate, v_payload || jsonb_build_object('error', sqlerrm));
end
$$;

-- create or replace сохраняет права, но повторим явно — на случай ручного пересоздания.
revoke execute on function
  public.ingest_point(text, double precision, double precision, text, double precision, double precision,
                      double precision, double precision, double precision, boolean, text)
from public, anon, authenticated;
grant execute on function
  public.ingest_point(text, double precision, double precision, text, double precision, double precision,
                      double precision, double precision, double precision, boolean, text)
to service_role;

-- get_my_profile: меняется сигнатура, поэтому drop + create (иначе появятся две перегрузки).
drop function public.get_my_profile();

create function public.get_my_profile(p_device_token text default null) returns jsonb
language plpgsql stable security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_result jsonb;
begin
  if v_uid is null then return public._err('NOT_AUTHENTICATED'); end if;

  select jsonb_build_object(
    'ok', true,
    'employee', jsonb_build_object(
      'id', e.id, 'tab_number', e.tab_number, 'full_name', e.full_name, 'role', e.role, 'is_active', e.is_active,
      'pd_consent', e.pd_consent_at is not null, 'bio_consent', e.bio_consent_at is not null
    ),
    'zone', case when z.id is null then null else jsonb_build_object(
      'id', z.id, 'name', z.name, 'buffer_m', z.buffer_m,
      'center', jsonb_build_object(
        'lat', extensions.st_y(extensions.st_centroid(z.area::extensions.geometry)),
        'lng', extensions.st_x(extensions.st_centroid(z.area::extensions.geometry)))
    ) end,
    'schedule', case when sc.id is null then null else jsonb_build_object(
      'name', sc.name, 'start_time', sc.start_time, 'end_time', sc.end_time, 'workdays', sc.workdays
    ) end,
    'face_reference_status', (
      select fr.status from public.face_references fr
      where fr.employee_id = e.id and fr.status in ('approved', 'pending', 'rejected')
      order by (fr.status = 'approved') desc, fr.created_at desc
      limit 1
    ),
    'active_shift', public.get_active_shift(),
    -- null — токен не передан; false — токен не этого сотрудника или отозван
    'device_active', case when p_device_token is null then null else exists (
      select 1 from public.devices d
      where d.employee_id = e.id and d.device_token = p_device_token and d.revoked_at is null
    ) end,
    'settings', jsonb_build_object(
      'min_start_accuracy_m', public.setting_num('min_start_accuracy_m'),
      'face_retake_max', public.setting_num('face_retake_max')
    )
  ) into v_result
  from public.employees e
  left join public.work_zones z on z.id = e.zone_id
  left join public.schedules sc on sc.id = e.schedule_id
  where e.id = v_uid;

  return coalesce(v_result, public._err('INACTIVE'));
end
$$;

revoke execute on function public.get_my_profile(text) from public, anon;
grant execute on function public.get_my_profile(text) to authenticated;
