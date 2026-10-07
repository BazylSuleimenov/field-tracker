-- Приём трека от Traccar SDK (SPEC §6, CLAUDE.md «Ловушки → Traccar SDK»).
-- Функцию вызывает только Edge Function ingest под service_role.
-- Она НИКОГДА не бросает исключение на плохих данных: любой окончательный отказ
-- возвращается строкой 'rejected:<причина>' и пишется в ingest_rejects, а Edge Function отвечает 200.
-- Иначе очередь SDK на телефоне встанет навсегда.

create function public._ingest_reject(p_token text, p_reason text, p_payload jsonb) returns text
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  insert into public.ingest_rejects (token_suffix, reason, payload)
  values (right(coalesce(p_token, ''), 4), p_reason, coalesce(p_payload, '{}'::jsonb));
  return 'rejected:' || p_reason;
end
$$;

create function public.ingest_point(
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

  -- 5. Смена по времени записи (а не по «текущей»): поздние точки попадают в свою смену
  select * into v_shift from public.shifts s
  where s.employee_id = v_dev.employee_id
    and v_recorded >= s.started_at - interval '1 minute'
    and v_recorded <= coalesce(s.ended_at + interval '1 minute', now() + make_interval(mins => v_future_min::int))
  order by s.started_at desc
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

-- Зона: in_zone считается с тем же буфером, что и при старте смены.
create function public._track_point_set_in_zone() returns trigger
language plpgsql security definer
set search_path = public, extensions
as $$
begin
  select extensions.st_dwithin(z.area, new.point, z.buffer_m)
  into new.in_zone
  from public.shifts s
  join public.work_zones z on z.id = s.zone_id
  where s.id = new.shift_id;
  return new;
end
$$;

-- События выхода и возврата — только при смене состояния. Старт смены всегда в зоне.
create function public._track_point_zone_events() returns trigger
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_prev boolean;
begin
  if new.in_zone is null then return null; end if;
  select tp.in_zone into v_prev
  from public.track_points tp
  where tp.shift_id = new.shift_id and tp.recorded_at < new.recorded_at and tp.in_zone is not null
  order by tp.recorded_at desc
  limit 1;
  v_prev := coalesce(v_prev, true);
  if v_prev and not new.in_zone then
    insert into public.shift_events (shift_id, employee_id, type, occurred_at, payload)
    values (new.shift_id, new.employee_id, 'zone_exit', new.recorded_at, jsonb_build_object('point_id', new.id));
  elsif not v_prev and new.in_zone then
    insert into public.shift_events (shift_id, employee_id, type, occurred_at, payload)
    values (new.shift_id, new.employee_id, 'zone_enter', new.recorded_at, jsonb_build_object('point_id', new.id));
  end if;
  return null;
end
$$;

create trigger track_points_in_zone before insert on public.track_points
  for each row execute function public._track_point_set_in_zone();
create trigger track_points_zone_events after insert on public.track_points
  for each row execute function public._track_point_zone_events();

revoke execute on function
  public._ingest_reject(text, text, jsonb),
  public.ingest_point(text, double precision, double precision, text, double precision, double precision,
                      double precision, double precision, double precision, boolean, text),
  public._track_point_set_in_zone(),
  public._track_point_zone_events()
from public, anon, authenticated;

grant execute on function
  public.ingest_point(text, double precision, double precision, text, double precision, double precision,
                      double precision, double precision, double precision, boolean, text)
to service_role;
