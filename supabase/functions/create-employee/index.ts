// Создание сотрудника из веб-панели. Только admin. service_role используется только здесь, внутри функции.
import { validateNewEmployee } from '../_shared/employee.ts';
import { json, roleOf, serviceClient, userIdFromRequest, withCors } from '../_shared/supabase.ts';

const supabase = serviceClient();

Deno.serve(withCors(async (req) => {
  if (req.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
  const uid = await userIdFromRequest(supabase, req);
  if (!uid) return json({ error: 'UNAUTHORIZED' }, 401);
  if ((await roleOf(supabase, uid)) !== 'admin') return json({ error: 'FORBIDDEN' }, 403);

  let input: Record<string, unknown>;
  try {
    input = await req.json();
  } catch {
    return json({ error: 'BAD_REQUEST' }, 400);
  }
  const v = validateNewEmployee(input);
  if (!v.ok) return json({ error: v.error }, 400);
  const e = v.value;

  const { data: exists } = await supabase.from('employees').select('id').eq('tab_number', e.tab_number).maybeSingle();
  if (exists) return json({ error: 'TAB_NUMBER_TAKEN' }, 409);

  const { data: created, error: authError } = await supabase.auth.admin.createUser({
    email: e.email,
    password: e.password,
    email_confirm: true,
    user_metadata: { tab_number: e.tab_number },
  });
  if (authError || !created.user) {
    const msg = authError?.message ?? '';
    return json({ error: /already/i.test(msg) ? 'EMAIL_TAKEN' : 'AUTH_ERROR', detail: msg }, 400);
  }

  const { error: insError } = await supabase.from('employees').insert({
    id: created.user.id,
    tab_number: e.tab_number,
    full_name: e.full_name,
    role: e.role,
    schedule_id: e.schedule_id,
    zone_id: e.zone_id,
    supervisor_id: e.supervisor_id,
  });
  if (insError) {
    // не оставляем «осиротевшего» пользователя auth
    await supabase.auth.admin.deleteUser(created.user.id);
    return json({ error: 'DB_ERROR', detail: insError.message }, 400);
  }

  return json({ ok: true, id: created.user.id });
}));
