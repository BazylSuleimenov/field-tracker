// Сброс PIN сотрудника (или пароля супервайзера/админа). Только admin.
// Заодно отвязывает устройство: на телефоне придётся войти заново.
import { isValidPin } from '../_shared/employee.ts';
import { json, roleOf, serviceClient, userIdFromRequest, withCors } from '../_shared/supabase.ts';

const supabase = serviceClient();

Deno.serve(withCors(async (req) => {
  if (req.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
  const uid = await userIdFromRequest(supabase, req);
  if (!uid) return json({ error: 'UNAUTHORIZED' }, 401);
  if ((await roleOf(supabase, uid)) !== 'admin') return json({ error: 'FORBIDDEN' }, 403);

  let body: { employee_id?: string; pin?: string; password?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: 'BAD_REQUEST' }, 400);
  }
  if (!body.employee_id) return json({ error: 'BAD_REQUEST' }, 400);

  const { data: emp } = await supabase.from('employees').select('id, role').eq('id', body.employee_id).maybeSingle();
  if (!emp) return json({ error: 'NOT_FOUND' }, 404);

  let password: string;
  if (emp.role === 'worker') {
    if (!isValidPin(body.pin)) return json({ error: 'BAD_PIN' }, 400);
    password = body.pin;
  } else {
    if (typeof body.password !== 'string' || body.password.length < 8) return json({ error: 'BAD_PASSWORD' }, 400);
    password = body.password;
  }

  const { error } = await supabase.auth.admin.updateUserById(emp.id, { password });
  if (error) return json({ error: 'AUTH_ERROR', detail: error.message }, 400);

  await supabase.from('devices').update({ revoked_at: new Date().toISOString() })
    .eq('employee_id', emp.id).is('revoked_at', null);

  return json({ ok: true });
}));
