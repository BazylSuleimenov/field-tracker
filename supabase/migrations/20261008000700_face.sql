-- Сверка лица (SPEC §4.2–4.5, §5, §6). Фото — биометрия: бакеты приватные.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('face-references', 'face-references', false, 5242880, array['image/jpeg', 'image/png']),
  ('selfies', 'selfies', false, 5242880, array['image/jpeg', 'image/png'])
on conflict (id) do nothing;

-- Сотрудник загружает только в свою папку и ничего не читает.
create policy "faces: worker uploads own reference" on storage.objects for insert to authenticated
  with check (bucket_id = 'face-references' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "faces: worker uploads own selfie" on storage.objects for insert to authenticated
  with check (bucket_id = 'selfies' and (storage.foldername(name))[1] = auth.uid()::text);

-- Админ загружает эталон любому сотруднику (из панели).
create policy "faces: admin uploads reference" on storage.objects for insert to authenticated
  with check (bucket_id = 'face-references' and public.is_admin());

-- Читают только супервайзер и админ (через signed URL в панели).
create policy "faces: staff read" on storage.objects for select to authenticated
  using (bucket_id in ('face-references', 'selfies') and public.is_staff());

-- Утверждение эталона супервайзером.
create function public.approve_face_reference(p_id uuid, p_approve boolean) returns jsonb
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_ref public.face_references%rowtype;
begin
  if not public.is_staff() then return public._err('FORBIDDEN'); end if;
  select * into v_ref from public.face_references where id = p_id for update;
  if not found then return public._err('NOT_FOUND'); end if;
  if v_ref.status <> 'pending' then return public._err('NOT_PENDING', jsonb_build_object('status', v_ref.status)); end if;

  if p_approve then
    update public.face_references set status = 'replaced'
    where employee_id = v_ref.employee_id and status = 'approved';
    update public.face_references set status = 'approved', reviewed_by = auth.uid(), reviewed_at = now()
    where id = p_id;
  else
    update public.face_references set status = 'rejected', reviewed_by = auth.uid(), reviewed_at = now()
    where id = p_id;
  end if;

  return jsonb_build_object('ok', true, 'status', case when p_approve then 'approved' else 'rejected' end);
end
$$;

-- Эталон, загруженный админом, сразу утверждён.
create function public.admin_add_face_reference(p_employee_id uuid, p_storage_path text) returns jsonb
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_id uuid;
begin
  if not public.is_admin() then return public._err('FORBIDDEN'); end if;
  if split_part(p_storage_path, '/', 1) <> p_employee_id::text then return public._err('BAD_PATH'); end if;
  if not exists (select 1 from storage.objects where bucket_id = 'face-references' and name = p_storage_path) then
    return public._err('FILE_NOT_FOUND');
  end if;
  update public.face_references set status = 'replaced'
  where employee_id = p_employee_id and status in ('approved', 'pending');
  insert into public.face_references (employee_id, storage_path, status, source, reviewed_by, reviewed_at)
  values (p_employee_id, p_storage_path, 'approved', 'admin_upload', auth.uid(), now())
  returning id into v_id;
  return jsonb_build_object('ok', true, 'reference_id', v_id);
end
$$;

-- Подготовка сверки (вызывает Edge Function verify-face под service_role, передавая uid из проверенного JWT).
create function public.face_verify_prepare(
  p_employee_id uuid,
  p_shift_id uuid,
  p_kind text,
  p_storage_path text
) returns jsonb
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_shift public.shifts%rowtype;
  v_check public.face_checks%rowtype;
  v_ref public.face_references%rowtype;
  v_max int := coalesce(public.setting_num('face_max_attempts'), 5)::int;
begin
  if p_kind not in ('start', 'end') then return public._err('BAD_KIND'); end if;

  select * into v_shift from public.shifts where id = p_shift_id and employee_id = p_employee_id;
  if not found then return public._err('FORBIDDEN'); end if;
  if p_kind = 'end' and v_shift.status = 'active' then return public._err('SHIFT_NOT_ENDED'); end if;

  if not exists (select 1 from public.employees where id = p_employee_id and bio_consent_at is not null) then
    return public._err('NO_CONSENT');
  end if;

  if p_storage_path is null or p_storage_path not like (p_employee_id::text || '/' || p_shift_id::text || '\_' || p_kind || '%') then
    return public._err('BAD_PATH');
  end if;
  if not exists (select 1 from storage.objects where bucket_id = 'selfies' and name = p_storage_path) then
    return public._err('FILE_NOT_FOUND');
  end if;

  select * into v_check from public.face_checks where shift_id = p_shift_id and kind = p_kind;
  if found then
    if v_check.status in ('match', 'mismatch', 'no_reference') then
      return public._err('ALREADY_FINAL', jsonb_build_object('status', v_check.status));
    end if;
    if v_check.attempt >= v_max then
      return public._err('TOO_MANY_ATTEMPTS', jsonb_build_object('status', v_check.status));
    end if;
  end if;

  select * into v_ref from public.face_references where employee_id = p_employee_id and status = 'approved';

  return jsonb_build_object(
    'ok', true,
    'reference_id', v_ref.id,
    'reference_path', v_ref.storage_path,
    'threshold', coalesce(public.setting_num('face_similarity_threshold'), 0.8)
  );
end
$$;

-- Запись результата сверки. Статус считает БД (calc_face_check_status), а не Edge Function.
create function public.face_verify_record(
  p_employee_id uuid,
  p_shift_id uuid,
  p_kind text,
  p_storage_path text,
  p_reference_id uuid,
  p_faces_count int,
  p_similarity numeric,
  p_error text,
  p_error_detail text default null
) returns jsonb
language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_shift public.shifts%rowtype;
  v_status text;
  v_attempt int;
  v_event_at timestamptz;
  v_late boolean;
  v_retake_max int := coalesce(public.setting_num('face_retake_max'), 2)::int;
begin
  select * into v_shift from public.shifts where id = p_shift_id and employee_id = p_employee_id;
  if not found then return public._err('FORBIDDEN'); end if;

  v_status := public.calc_face_check_status(
    p_faces_count, p_similarity, coalesce(public.setting_num('face_similarity_threshold'), 0.8), p_error);
  v_event_at := case when p_kind = 'start' then v_shift.started_at else coalesce(v_shift.ended_at, now()) end;
  v_late := now() > v_event_at + make_interval(mins => coalesce(public.setting_num('face_late_upload_minutes'), 15)::int);

  insert into public.face_checks as fc (
    shift_id, employee_id, kind, storage_path, reference_id, status, similarity, faces_count,
    attempt, late_upload, error_detail, checked_at
  ) values (
    p_shift_id, p_employee_id, p_kind, p_storage_path, p_reference_id, v_status, p_similarity, p_faces_count,
    1, v_late, left(p_error_detail, 500), now()
  )
  on conflict (shift_id, kind) do update set
    storage_path = excluded.storage_path,
    reference_id = excluded.reference_id,
    status = excluded.status,
    similarity = excluded.similarity,
    faces_count = excluded.faces_count,
    attempt = fc.attempt + 1,
    late_upload = excluded.late_upload,
    error_detail = excluded.error_detail,
    checked_at = now()
  where fc.status not in ('match', 'mismatch', 'no_reference')
  returning attempt into v_attempt;

  if v_attempt is null then
    return public._err('ALREADY_FINAL');
  end if;

  if v_status = 'mismatch' then
    insert into public.shift_events (shift_id, employee_id, type, payload)
    values (p_shift_id, p_employee_id, 'face_mismatch',
            jsonb_build_object('kind', p_kind, 'similarity', p_similarity));
  elsif v_status in ('no_face', 'multiple_faces') and v_attempt > v_retake_max then
    insert into public.shift_events (shift_id, employee_id, type, payload)
    values (p_shift_id, p_employee_id, 'face_no_face',
            jsonb_build_object('kind', p_kind, 'status', v_status, 'attempt', v_attempt));
  end if;

  perform public.refresh_shift_face_status(p_shift_id);

  return jsonb_build_object('ok', true, 'status', v_status, 'attempt', v_attempt);
end
$$;

revoke execute on function
  public.approve_face_reference(uuid, boolean),
  public.admin_add_face_reference(uuid, text),
  public.face_verify_prepare(uuid, uuid, text, text),
  public.face_verify_record(uuid, uuid, text, text, uuid, int, numeric, text, text)
from public, anon;

revoke execute on function
  public.face_verify_prepare(uuid, uuid, text, text),
  public.face_verify_record(uuid, uuid, text, text, uuid, int, numeric, text, text)
from authenticated;

grant execute on function
  public.approve_face_reference(uuid, boolean),
  public.admin_add_face_reference(uuid, text)
to authenticated;

grant execute on function
  public.face_verify_prepare(uuid, uuid, text, text),
  public.face_verify_record(uuid, uuid, text, text, uuid, int, numeric, text, text)
to service_role;
