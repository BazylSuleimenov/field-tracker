-- Роли, RLS и права (CLAUDE.md «Безопасность»)
-- Принцип: сотрудник почти ничего не читает напрямую, всё получает через RPC.
-- Это нужно, чтобы он не видел статус сверки лица и чужие данные.

create function public.app_role() returns text
language sql stable security definer
set search_path = public, extensions
as $$
  select role from public.employees where id = auth.uid() and is_active
$$;

create function public.is_staff() returns boolean
language sql stable security definer
set search_path = public, extensions
as $$
  select coalesce(public.app_role() in ('supervisor', 'admin'), false)
$$;

create function public.is_admin() returns boolean
language sql stable security definer
set search_path = public, extensions
as $$
  select coalesce(public.app_role() = 'admin', false)
$$;

revoke execute on function public.app_role(), public.is_staff(), public.is_admin() from public, anon;
grant execute on function public.app_role(), public.is_staff(), public.is_admin() to authenticated, service_role;

-- RLS везде
alter table public.settings enable row level security;
alter table public.schedules enable row level security;
alter table public.work_zones enable row level security;
alter table public.employees enable row level security;
alter table public.devices enable row level security;
alter table public.shifts enable row level security;
alter table public.track_points enable row level security;
alter table public.shift_events enable row level security;
alter table public.face_references enable row level security;
alter table public.face_checks enable row level security;
alter table public.ingest_rejects enable row level security;

-- Анонимам таблицы не нужны вообще
revoke all on all tables in schema public from anon;

-- Таблицы, в которые клиенты не пишут никогда (только RPC / Edge Functions)
revoke insert, update, delete on public.devices, public.shifts, public.track_points, public.shift_events,
  public.face_references, public.face_checks, public.ingest_rejects from authenticated;

-- settings: читают все вошедшие, меняет админ
create policy settings_select on public.settings for select to authenticated using (true);
create policy settings_admin_update on public.settings for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke insert, delete on public.settings from authenticated;

-- schedules
create policy schedules_select on public.schedules for select to authenticated using (true);
create policy schedules_admin_insert on public.schedules for insert to authenticated with check (public.is_admin());
create policy schedules_admin_update on public.schedules for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy schedules_admin_delete on public.schedules for delete to authenticated using (public.is_admin());

-- work_zones: сотрудник видит только свою зону
create policy work_zones_select on public.work_zones for select to authenticated
  using (public.is_staff() or id = (select e.zone_id from public.employees e where e.id = auth.uid()));
create policy work_zones_admin_insert on public.work_zones for insert to authenticated with check (public.is_admin());
create policy work_zones_admin_update on public.work_zones for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy work_zones_admin_delete on public.work_zones for delete to authenticated using (public.is_admin());

-- employees: свою строку видит каждый, всех — staff, меняет админ
create policy employees_select on public.employees for select to authenticated
  using (id = auth.uid() or public.is_staff());
create policy employees_admin_update on public.employees for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke insert, delete on public.employees from authenticated;

-- Только staff
create policy devices_select on public.devices for select to authenticated using (public.is_staff());
create policy shifts_select on public.shifts for select to authenticated using (public.is_staff());
create policy track_points_select on public.track_points for select to authenticated using (public.is_staff());
create policy shift_events_select on public.shift_events for select to authenticated using (public.is_staff());
create policy face_checks_select on public.face_checks for select to authenticated using (public.is_staff());
create policy ingest_rejects_select on public.ingest_rejects for select to authenticated using (public.is_admin());

-- Эталоны: свой статус сотрудник видит (на проверке / утверждён / отклонён)
create policy face_references_select on public.face_references for select to authenticated
  using (employee_id = auth.uid() or public.is_staff());
