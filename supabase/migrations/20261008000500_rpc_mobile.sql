-- RPC для мобильного приложения (SPEC §6).
-- Ошибки возвращаются как {"ok": false, "error": "<CODE>", "details": {...}}, а не исключением:
-- так в той же транзакции сохраняются события (например, попытка старта с подменой GPS).

create function public._err(p_code text, p_details jsonb default '{}') returns jsonb
language sql immutable
set search_path = public, extensions
as $$
  select jsonb_build_object('ok', false, 'error', p_code, 'details', coalesce(p_details, '{}'::jsonb))
$$;

-- Смена глазами сотрудника: без статуса лица и без служебных полей.
create function public._worker_shift_json(p_shift_id uuid) returns jsonb
language sql stable security definer
set search_path = public, extensions
as $$
  select jsonb_build_object(
    'id', s.id,
    'status', s.status,
    'work_date', s.work_date,
    'started_at', s.started_at,
    'ended_at', s.ended_at,
    'late_minutes', s.late_minutes,
    'early_leave_minutes', s.early_leave_minutes,
    'worked_minutes', s.worked_minutes,
    'zone_name', z.name
  )
  from public.shifts s
  left join public.work_zones z on z.id = s.zone_id
  where s.id = p_shift_id
$$;

revoke execute on function public._err(text, jsonb), public._worker_shift_json(uuid) from public, anon, authenticated;

-- Привязка устройства. Новый токен при каждом входе; прежнее устройство отзывается.
create function public.register_device(
  p_install_id text,
  p_model text default null,
  p_os text default null,
  p_app_version text default null
) returns jsonb
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_emp public.employees%rowtype;
  v_prev public.devices%rowtype;
  v_token text;
begin
  if v_uid is null then return public._err('NOT_AUTHENTICATED'); end if;
  select * into v_emp from public.employees where id = v_uid;
  if not found or not v_emp.is_active then return public._err('INACTIVE'); end if;

  select * into v_prev from public.devices where employee_id = v_uid and revoked_at is null for update;
  if found then
    update public.devices set revoked_at = now() where id = v_prev.id;
  end if;

  v_token := encode(extensions.gen_random_bytes(24), 'hex');
  insert into public.devices (employee_id, device_token, install_id, model, os_version, app_version)
  values (v_uid, v_token, p_install_id, left(p_model, 100), left(p_os, 50), left(p_app_version, 30));

  if v_prev.id is not null and coalesce(v_prev.install_id, '') is distinct from coalesce(p_install_id, '') then
    insert into public.shift_events (employee_id, type, payload)
    values (v_uid, 'device_changed', jsonb_build_object('old_model', v_prev.model, 'new_model', p_model));
  end if;

  return jsonb_build_object('ok', true, 'device_token', v_token);
end
$$;

create function public.accept_consent(p_kind text) returns jsonb
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then return public._err('NOT_AUTHENTICATED'); end if;
  if p_kind = 'pd' then
    update public.employees set pd_consent_at = coalesce(pd_consent_at, now()) where id = v_uid;
  elsif p_kind = 'biometric' then
    update public.employees set bio_consent_at = coalesce(bio_consent_at, now()) where id = v_uid;
  else
    return public._err('BAD_KIND');
  end if;
  if not found then return public._err('INACTIVE'); end if;
  return jsonb_build_object('ok', true);
end
$$;

-- Эталон лица: файл уже загружен приложением в face-references/{uid}/...
create function public.submit_face_reference(p_storage_path text) returns jsonb
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
begin
  if v_uid is null then return public._err('NOT_AUTHENTICATED'); end if;
  if not exists (select 1 from public.employees where id = v_uid and is_active) then
    return public._err('INACTIVE');
  end if;
  if p_storage_path is null or split_part(p_storage_path, '/', 1) <> v_uid::text then
    return public._err('BAD_PATH');
  end if;
  if not exists (select 1 from storage.objects where bucket_id = 'face-references' and name = p_storage_path) then
    return public._err('FILE_NOT_FOUND');
  end if;

  update public.face_references set status = 'replaced'
  where employee_id = v_uid and status = 'pending';

  insert into public.face_references (employee_id, storage_path, status, source)
  values (v_uid, p_storage_path, 'pending', 'selfie')
  returning id into v_id;

  return jsonb_build_object('ok', true, 'reference_id', v_id, 'status', 'pending');
end
$$;

create function public.start_shift(
  p_lat double precision,
  p_lng double precision,
  p_accuracy double precision,
  p_is_mock boolean,
  p_device_time timestamptz,
  p_device_token text,
  p_device jsonb default '{}'
) returns jsonb
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_emp public.employees%rowtype;
  v_dev public.devices%rowtype;
  v_zone public.work_zones%rowtype;
  v_sched public.schedules%rowtype;
  v_tz text := coalesce(public.setting_text('timezone'), 'Asia/Almaty');
  v_min_acc numeric := coalesce(public.setting_num('min_start_accuracy_m'), 100);
  v_point extensions.geography;
  v_dist numeric;
  v_shift_id uuid;
  v_skew int;
  v_work_date date;
  v_existing uuid;
begin
  if v_uid is null then return public._err('NOT_AUTHENTICATED'); end if;

  select * into v_emp from public.employees where id = v_uid;
  if not found or not v_emp.is_active then return public._err('INACTIVE'); end if;

  select * into v_dev from public.devices
  where employee_id = v_uid and revoked_at is null and device_token = p_device_token;
  if not found then return public._err('NO_DEVICE'); end if;

  if v_emp.pd_consent_at is null or v_emp.bio_consent_at is null then return public._err('NO_CONSENT'); end if;

  select * into v_zone from public.work_zones where id = v_emp.zone_id and is_active;
  if not found then return public._err('NO_ZONE'); end if;

  select id into v_existing from public.shifts where employee_id = v_uid and status = 'active';
  if found then return public._err('ACTIVE_SHIFT_EXISTS', jsonb_build_object('shift_id', v_existing)); end if;

  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    return public._err('BAD_LOCATION');
  end if;

  if coalesce(p_is_mock, false) then
    insert into public.shift_events (employee_id, type, payload)
    values (v_uid, 'mock_location', jsonb_build_object('stage', 'start', 'lat', p_lat, 'lng', p_lng));
    return public._err('MOCK_LOCATION');
  end if;

  if p_accuracy is null or p_accuracy > v_min_acc then
    return public._err('LOW_ACCURACY', jsonb_build_object('accuracy_m', round(p_accuracy::numeric), 'required_m', v_min_acc));
  end if;

  v_point := extensions.st_setsrid(extensions.st_makepoint(p_lng, p_lat), 4326)::extensions.geography;
  v_dist := extensions.st_distance(v_zone.area, v_point);
  if v_dist > v_zone.buffer_m then
    insert into public.shift_events (employee_id, type, payload)
    values (v_uid, 'start_rejected',
            jsonb_build_object('reason', 'OUT_OF_ZONE', 'distance_m', round(v_dist), 'zone_id', v_zone.id));
    return public._err('OUT_OF_ZONE', jsonb_build_object('distance_m', round(v_dist), 'zone_name', v_zone.name));
  end if;

  select * into v_sched from public.schedules where id = v_emp.schedule_id;
  v_work_date := (now() at time zone v_tz)::date;
  v_skew := case when p_device_time is null then null
                 else extract(epoch from (p_device_time - now()))::int end;

  begin
    insert into public.shifts (
      employee_id, device_id, zone_id, schedule_id, status, work_date, started_at,
      start_point, start_accuracy_m, start_distance_m, start_is_mock, clock_skew_s,
      late_minutes, last_seen_at, device_info
    ) values (
      v_uid, v_dev.id, v_zone.id, v_sched.id, 'active', v_work_date, now(),
      v_point, p_accuracy, round(v_dist), false, v_skew,
      public.calc_late_minutes(now(), v_work_date, v_sched.start_time, v_sched.workdays, v_sched.late_tolerance_min, v_tz),
      now(), coalesce(p_device, '{}'::jsonb)
    ) returning id into v_shift_id;
  exception when unique_violation then
    return public._err('ACTIVE_SHIFT_EXISTS');
  end;

  if v_skew is not null and abs(v_skew) > coalesce(public.setting_num('clock_skew_max_minutes'), 5) * 60 then
    insert into public.shift_events (shift_id, employee_id, type, payload)
    values (v_shift_id, v_uid, 'clock_skew', jsonb_build_object('skew_s', v_skew));
  end if;

  perform public.refresh_shift_face_status(v_shift_id);

  return jsonb_build_object('ok', true, 'shift', public._worker_shift_json(v_shift_id));
end
$$;

create function public.end_shift(
  p_shift_id uuid,
  p_lat double precision,
  p_lng double precision,
  p_accuracy double precision,
  p_is_mock boolean
) returns jsonb
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_shift public.shifts%rowtype;
  v_sched public.schedules%rowtype;
  v_tz text := coalesce(public.setting_text('timezone'), 'Asia/Almaty');
  v_point extensions.geography;
begin
  if v_uid is null then return public._err('NOT_AUTHENTICATED'); end if;

  select * into v_shift from public.shifts where id = p_shift_id and employee_id = v_uid for update;
  if not found then return public._err('NOT_FOUND'); end if;
  if v_shift.status <> 'active' then return public._err('NOT_ACTIVE'); end if;

  if p_lat is not null and p_lng is not null and p_lat between -90 and 90 and p_lng between -180 and 180 then
    v_point := extensions.st_setsrid(extensions.st_makepoint(p_lng, p_lat), 4326)::extensions.geography;
  end if;

  select * into v_sched from public.schedules where id = v_shift.schedule_id;

  update public.shifts set
    status = 'closed',
    ended_at = now(),
    end_point = v_point,
    end_is_mock = coalesce(p_is_mock, false),
    early_leave_minutes = public.calc_early_leave_minutes(
      now(), v_shift.work_date, v_sched.start_time, v_sched.end_time, v_sched.workdays,
      v_sched.early_leave_tolerance_min, v_tz),
    worked_minutes = public.calc_worked_minutes(v_shift.started_at, now(), coalesce(v_sched.lunch_minutes, 0)),
    last_seen_at = now()
  where id = p_shift_id;

  if coalesce(p_is_mock, false) then
    insert into public.shift_events (shift_id, employee_id, type, payload)
    values (p_shift_id, v_uid, 'mock_location', jsonb_build_object('stage', 'end', 'lat', p_lat, 'lng', p_lng));
  end if;

  perform public.refresh_shift_face_status(p_shift_id);

  return jsonb_build_object('ok', true, 'shift', public._worker_shift_json(p_shift_id));
end
$$;

-- События с клиента: только то, что видит только телефон.
create function public.log_event(
  p_shift_id uuid,
  p_type text,
  p_occurred_at timestamptz default null,
  p_payload jsonb default '{}'
) returns jsonb
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_uid uuid := auth.uid();
  v_id bigint;
  v_at timestamptz := p_occurred_at;
begin
  if v_uid is null then return public._err('NOT_AUTHENTICATED'); end if;
  if p_type not in ('gps_off', 'permission_revoked', 'mock_location', 'app_restarted') then
    return public._err('BAD_TYPE');
  end if;
  if p_shift_id is not null and not exists (
    select 1 from public.shifts where id = p_shift_id and employee_id = v_uid
  ) then
    return public._err('NOT_FOUND');
  end if;
  if v_at is null or v_at > now() + interval '5 minutes' or v_at < now() - interval '2 days' then
    v_at := now();
  end if;

  insert into public.shift_events (shift_id, employee_id, type, occurred_at, payload)
  values (p_shift_id, v_uid, p_type, v_at, coalesce(p_payload, '{}'::jsonb) || jsonb_build_object('source', 'app'))
  returning id into v_id;

  return jsonb_build_object('ok', true, 'id', v_id);
end
$$;

create function public.get_active_shift() returns jsonb
language sql stable security definer
set search_path = public, extensions
as $$
  select public._worker_shift_json(s.id)
  from public.shifts s
  where s.employee_id = auth.uid() and s.status = 'active'
  limit 1
$$;

-- Всё, что нужно главному экрану, одним вызовом.
create function public.get_my_profile() returns jsonb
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

revoke execute on function
  public.register_device(text, text, text, text),
  public.accept_consent(text),
  public.submit_face_reference(text),
  public.start_shift(double precision, double precision, double precision, boolean, timestamptz, text, jsonb),
  public.end_shift(uuid, double precision, double precision, double precision, boolean),
  public.log_event(uuid, text, timestamptz, jsonb),
  public.get_active_shift(),
  public.get_my_profile()
from public, anon;

grant execute on function
  public.register_device(text, text, text, text),
  public.accept_consent(text),
  public.submit_face_reference(text),
  public.start_shift(double precision, double precision, double precision, boolean, timestamptz, text, jsonb),
  public.end_shift(uuid, double precision, double precision, double precision, boolean),
  public.log_event(uuid, text, timestamptz, jsonb),
  public.get_active_shift(),
  public.get_my_profile()
to authenticated;
