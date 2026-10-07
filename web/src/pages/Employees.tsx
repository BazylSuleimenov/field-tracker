// «Сотрудники»: список, создание и правка, сброс PIN, отвязка устройства, графики (SPEC §9 п. 8).
import { useCallback, useEffect, useState } from 'react';
import { Notice } from '../components/bits';
import { PageHead } from '../components/Layout';
import { useAuth } from '../lib/auth';
import { fmtDate } from '../lib/format';
import { rpc, supabase } from '../lib/supabase';
import type { Device, Employee, Role, Schedule, Zone } from '../lib/types';

const ROLE_LABEL: Record<Role, string> = { worker: 'сотрудник', supervisor: 'супервайзер', admin: 'администратор' };
const WD = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
const ERR: Record<string, string> = {
  BAD_TAB_NUMBER: 'Табельный номер: буквы, цифры, «-» и «_», до 20 символов',
  BAD_FULL_NAME: 'Укажите ФИО',
  BAD_PIN: 'PIN — ровно 6 цифр',
  BAD_EMAIL: 'Некорректный email',
  BAD_PASSWORD: 'Пароль — не меньше 8 символов',
  TAB_NUMBER_TAKEN: 'Такой табельный номер уже есть',
  EMAIL_TAKEN: 'Такой email уже зарегистрирован',
  FORBIDDEN: 'Недостаточно прав',
};

async function invoke(fn: string, body: Record<string, unknown>): Promise<string | null> {
  const { error } = await supabase.functions.invoke(fn, { body });
  if (!error) return null;
  try {
    const j = await (error as { context?: Response }).context?.json();
    return ERR[j?.error] ?? j?.detail ?? j?.error ?? error.message;
  } catch {
    return error.message;
  }
}

const randomPin = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');

interface Form {
  id: string | null;
  tab_number: string;
  full_name: string;
  role: Role;
  pin: string;
  email: string;
  password: string;
  schedule_id: string;
  zone_id: string;
  supervisor_id: string;
  is_active: boolean;
}

const emptyForm = (): Form => ({
  id: null, tab_number: '', full_name: '', role: 'worker', pin: randomPin(), email: '', password: '',
  schedule_id: '', zone_id: '', supervisor_id: '', is_active: true,
});

export default function Employees() {
  const { isAdmin } = useAuth();
  const [employees, setEmployees] = useState<Employee[] | null>(null);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [zones, setZones] = useState<Zone[]>([]);
  const [devices, setDevices] = useState<Record<string, Device>>({});
  const [form, setForm] = useState<Form | null>(null);
  const [newPin, setNewPin] = useState('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [sched, setSched] = useState({ name: '', start_time: '08:00', end_time: '17:00', workdays: [1, 2, 3, 4, 5], late: 10, early: 10, lunch: 0 });

  const load = useCallback(async () => {
    const [e, s, z, d] = await Promise.all([
      supabase.from('employees').select('*').order('full_name'),
      supabase.from('schedules').select('*').order('name'),
      supabase.from('v_zones').select('id, name, buffer_m, is_active, employees_count').order('name'),
      supabase.from('devices').select('employee_id, model, os_version, app_version, registered_at, revoked_at').is('revoked_at', null),
    ]);
    setEmployees((e.data ?? []) as Employee[]);
    setSchedules((s.data ?? []) as Schedule[]);
    setZones((z.data ?? []) as Zone[]);
    setDevices(Object.fromEntries(((d.data ?? []) as Device[]).map((x) => [x.employee_id, x])));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const filtered = (employees ?? []).filter((e) => !query.trim() || `${e.full_name} ${e.tab_number}`.toLowerCase().includes(query.trim().toLowerCase()));
  const supervisors = (employees ?? []).filter((e) => e.role !== 'worker' && e.is_active);

  function edit(e: Employee) {
    setMsg(null);
    setNewPin(randomPin());
    setForm({
      id: e.id, tab_number: e.tab_number, full_name: e.full_name, role: e.role, pin: '', email: '', password: '',
      schedule_id: e.schedule_id ?? '', zone_id: e.zone_id ?? '', supervisor_id: e.supervisor_id ?? '', is_active: e.is_active,
    });
  }

  async function save() {
    if (!form) return;
    setBusy(true);
    setMsg(null);
    let err: string | null;
    if (!form.id) {
      err = await invoke('create-employee', {
        tab_number: form.tab_number, full_name: form.full_name, role: form.role,
        pin: form.role === 'worker' ? form.pin : undefined,
        email: form.role !== 'worker' ? form.email : undefined,
        password: form.role !== 'worker' ? form.password : undefined,
        schedule_id: form.schedule_id || null, zone_id: form.zone_id || null, supervisor_id: form.supervisor_id || null,
      });
    } else {
      const { error } = await supabase.from('employees').update({
        full_name: form.full_name.trim(), role: form.role, schedule_id: form.schedule_id || null, zone_id: form.zone_id || null,
        supervisor_id: form.supervisor_id || null, is_active: form.is_active,
      }).eq('id', form.id);
      err = error?.message ?? null;
    }
    setBusy(false);
    if (err) return setMsg({ kind: 'error', text: err });
    setMsg({
      kind: 'ok',
      text: !form.id && form.role === 'worker'
        ? `Сотрудник создан. Передайте ему: табельный ${form.tab_number}, PIN ${form.pin}`
        : 'Сохранено',
    });
    setForm(null);
    await load();
  }

  async function resetPin() {
    if (!form?.id) return;
    setBusy(true);
    const worker = form.role === 'worker';
    const err = await invoke('reset-pin', worker ? { employee_id: form.id, pin: newPin } : { employee_id: form.id, password: newPin });
    setBusy(false);
    setMsg(err ? { kind: 'error', text: err } : { kind: 'ok', text: worker ? `Новый PIN: ${newPin}. Телефон отвязан — сотруднику нужно войти заново.` : 'Пароль изменён' });
    await load();
  }

  async function unbind(id: string) {
    const res = await rpc('revoke_device', { p_employee_id: id });
    setMsg(res.ok ? { kind: 'ok', text: 'Устройство отвязано. Сотрудник войдёт заново на нужном телефоне.' } : { kind: 'error', text: res.error });
    await load();
  }

  async function addSchedule() {
    const { error } = await supabase.from('schedules').insert({
      name: sched.name.trim(), start_time: sched.start_time, end_time: sched.end_time, workdays: sched.workdays,
      late_tolerance_min: sched.late, early_leave_tolerance_min: sched.early, lunch_minutes: sched.lunch,
    });
    setMsg(error ? { kind: 'error', text: error.message } : { kind: 'ok', text: 'График добавлен' });
    if (!error) setSched({ ...sched, name: '' });
    await load();
  }

  return (
    <>
      <PageHead title="Сотрудники" sub={employees ? `Всего ${employees.length}, активных ${employees.filter((e) => e.is_active).length}` : undefined}>
        <div className="filters">
          <label className="field"><span>Поиск</span><input className="input" placeholder="ФИО или табельный" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
          {isAdmin ? <button type="button" className="btn btn-primary" onClick={() => { setMsg(null); setForm(emptyForm()); }}>Добавить сотрудника</button> : null}
        </div>
      </PageHead>
      <div className="page-body split">
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>Сотрудник</th><th>Роль</th><th>Зона и график</th><th>Телефон</th><th>Статус</th></tr></thead>
            <tbody>
              {!employees ? <tr><td colSpan={5} className="empty">Загрузка…</td></tr> : filtered.map((e) => {
                const dev = devices[e.id];
                return (
                  <tr key={e.id} className={`${isAdmin ? 'clickable' : ''}${form?.id === e.id ? ' selected' : ''}`} onClick={() => isAdmin && edit(e)}>
                    <td>{e.full_name}<div className="dim" style={{ fontSize: 12 }}>табельный {e.tab_number}</div></td>
                    <td>{ROLE_LABEL[e.role]}</td>
                    <td>
                      {e.role !== 'worker' ? <span className="dim">—</span> : (
                        <>
                          {zones.find((z) => z.id === e.zone_id)?.name ?? <span className="dim">зона не назначена</span>}
                          <div className="dim" style={{ fontSize: 12 }}>{schedules.find((s) => s.id === e.schedule_id)?.name ?? 'без графика'}</div>
                        </>
                      )}
                    </td>
                    <td>{e.role !== 'worker' ? <span className="dim">—</span> : dev ? <>{dev.model}<div className="dim" style={{ fontSize: 12 }}>с {fmtDate(dev.registered_at)}</div></> : <span className="dim">не привязан</span>}</td>
                    <td>{e.is_active ? <span className="tag tag-ok">активен</span> : <span className="tag tag-neutral">отключён</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {msg ? <Notice kind={msg.kind}>{msg.text}</Notice> : null}
          {form ? (
            <section className="panel">
              <h2>{form.id ? form.full_name : 'Новый сотрудник'}</h2>
              <div className="grid-2">
                <label className="field"><span>Табельный номер</span>
                  <input className="input" value={form.tab_number} disabled={!!form.id} onChange={(e) => setForm({ ...form, tab_number: e.target.value })} />
                </label>
                <label className="field"><span>Роль</span>
                  <select className="select" value={form.role} disabled={!!form.id && form.role === 'worker'} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
                    {(['worker', 'supervisor', 'admin'] as Role[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                  </select>
                </label>
              </div>
              <label className="field"><span>ФИО</span>
                <input className="input" value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} />
              </label>
              {!form.id && form.role === 'worker' ? (
                <label className="field"><span>PIN для входа в приложение</span>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input className="input" value={form.pin} maxLength={6} inputMode="numeric" onChange={(e) => setForm({ ...form, pin: e.target.value.replace(/\D/g, '') })} style={{ flex: 1 }} />
                    <button type="button" className="btn" onClick={() => setForm({ ...form, pin: randomPin() })}>Другой</button>
                  </div>
                </label>
              ) : null}
              {!form.id && form.role !== 'worker' ? (
                <div className="grid-2">
                  <label className="field"><span>Email для панели</span><input className="input" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
                  <label className="field"><span>Пароль (от 8 символов)</span><input className="input" type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
                </div>
              ) : null}
              {form.role === 'worker' ? (
                <>
                  <div className="grid-2">
                    <label className="field"><span>Зона работ</span>
                      <select className="select" value={form.zone_id} onChange={(e) => setForm({ ...form, zone_id: e.target.value })}>
                        <option value="">Не назначена</option>
                        {zones.filter((z) => z.is_active || z.id === form.zone_id).map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
                      </select>
                    </label>
                    <label className="field"><span>График</span>
                      <select className="select" value={form.schedule_id} onChange={(e) => setForm({ ...form, schedule_id: e.target.value })}>
                        <option value="">Без графика</option>
                        {schedules.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                      </select>
                    </label>
                  </div>
                  <label className="field"><span>Руководитель</span>
                    <select className="select" value={form.supervisor_id} onChange={(e) => setForm({ ...form, supervisor_id: e.target.value })}>
                      <option value="">Не указан</option>
                      {supervisors.map((s) => <option key={s.id} value={s.id}>{s.full_name}</option>)}
                    </select>
                  </label>
                </>
              ) : null}
              {form.id ? <label className="check"><input type="checkbox" checked={form.is_active} onChange={(e) => setForm({ ...form, is_active: e.target.checked })} />Активен (может входить и начинать смены)</label> : null}
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>{form.id ? 'Сохранить' : 'Создать'}</button>
                <button type="button" className="btn" onClick={() => setForm(null)}>Отмена</button>
              </div>
              {form.id ? (
                <div style={{ borderTop: '1px solid var(--line)', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <label className="field"><span>{form.role === 'worker' ? 'Новый PIN' : 'Новый пароль'}</span>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input className="input" value={newPin} onChange={(e) => setNewPin(form.role === 'worker' ? e.target.value.replace(/\D/g, '').slice(0, 6) : e.target.value)} style={{ flex: 1 }} />
                      <button type="button" className="btn" disabled={busy} onClick={() => void resetPin()}>{form.role === 'worker' ? 'Сбросить PIN' : 'Сменить пароль'}</button>
                    </div>
                  </label>
                  {form.role === 'worker' && devices[form.id] ? (
                    <button type="button" className="btn btn-danger" onClick={() => void unbind(form.id!)}>Отвязать телефон ({devices[form.id].model})</button>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

          <section className="panel">
            <h2>Графики работы</h2>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
              {schedules.map((s) => (
                <li key={s.id}>{s.name}: {s.start_time.slice(0, 5)}–{s.end_time.slice(0, 5)}, {s.workdays.map((d) => WD[d - 1]).join(' ')}, допуск {s.late_tolerance_min} мин{s.lunch_minutes ? `, обед ${s.lunch_minutes} мин` : ''}</li>
              ))}
              {schedules.length === 0 ? <li className="dim">Графиков пока нет</li> : null}
            </ul>
            {isAdmin ? (
              <>
                <label className="field"><span>Новый график</span><input className="input" placeholder="Название" value={sched.name} onChange={(e) => setSched({ ...sched, name: e.target.value })} /></label>
                <div className="grid-2">
                  <label className="field"><span>Начало</span><input className="input" type="time" value={sched.start_time} onChange={(e) => setSched({ ...sched, start_time: e.target.value })} /></label>
                  <label className="field"><span>Конец</span><input className="input" type="time" value={sched.end_time} onChange={(e) => setSched({ ...sched, end_time: e.target.value })} /></label>
                  <label className="field"><span>Допуск опоздания, мин</span><input className="input" type="number" min={0} value={sched.late} onChange={(e) => setSched({ ...sched, late: Number(e.target.value) })} /></label>
                  <label className="field"><span>Обед, мин</span><input className="input" type="number" min={0} value={sched.lunch} onChange={(e) => setSched({ ...sched, lunch: Number(e.target.value) })} /></label>
                </div>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  {WD.map((d, i) => (
                    <label key={d} className="check" style={{ height: 'auto' }}>
                      <input type="checkbox" checked={sched.workdays.includes(i + 1)}
                        onChange={(e) => setSched({ ...sched, workdays: e.target.checked ? [...sched.workdays, i + 1].sort() : sched.workdays.filter((x) => x !== i + 1) })} />{d}
                    </label>
                  ))}
                </div>
                <button type="button" className="btn" disabled={!sched.name.trim() || sched.workdays.length === 0} onClick={() => void addSchedule()}>Добавить график</button>
              </>
            ) : null}
          </section>
        </div>
      </div>
    </>
  );
}
