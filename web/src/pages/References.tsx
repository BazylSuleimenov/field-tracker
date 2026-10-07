// «Эталоны лиц»: очередь на проверку и загрузка эталона админом (SPEC §9 п. 5).
import { useCallback, useEffect, useState } from 'react';
import { Notice, Photo } from '../components/bits';
import { PageHead } from '../components/Layout';
import { useAuth } from '../lib/auth';
import { fmtDateTime } from '../lib/format';
import { rpc, supabase } from '../lib/supabase';
import type { Employee, FaceReference } from '../lib/types';

type Row = FaceReference & { employee: Pick<Employee, 'full_name' | 'tab_number'> | null };

export default function References() {
  const { isAdmin } = useAuth();
  const [pending, setPending] = useState<Row[] | null>(null);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [approvedIds, setApprovedIds] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [uploadFor, setUploadFor] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [{ data: refs }, { data: emps }, { data: approved }] = await Promise.all([
      supabase.from('face_references').select('*, employee:employees!face_references_employee_id_fkey(full_name, tab_number)').eq('status', 'pending').order('created_at'),
      supabase.from('employees').select('*').eq('role', 'worker').eq('is_active', true).order('full_name'),
      supabase.from('face_references').select('employee_id').eq('status', 'approved'),
    ]);
    setPending((refs ?? []) as Row[]);
    setEmployees((emps ?? []) as Employee[]);
    setApprovedIds(new Set((approved ?? []).map((r) => r.employee_id as string)));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function decide(id: string, approve: boolean) {
    setBusy(id);
    const res = await rpc('approve_face_reference', { p_id: id, p_approve: approve });
    setBusy(null);
    setMsg(res.ok ? { kind: 'ok', text: approve ? 'Эталон утверждён' : 'Эталон отклонён — сотрудник увидит просьбу переснять' } : { kind: 'error', text: res.error });
    await load();
  }

  async function upload() {
    if (!uploadFor || !file) return;
    if (!['image/jpeg', 'image/png'].includes(file.type)) return setMsg({ kind: 'error', text: 'Нужен файл JPEG или PNG' });
    if (file.size > 5 * 1024 * 1024) return setMsg({ kind: 'error', text: 'Файл больше 5 МБ' });
    setBusy('upload');
    const path = `${uploadFor}/${crypto.randomUUID()}.${file.type === 'image/png' ? 'png' : 'jpg'}`;
    const up = await supabase.storage.from('face-references').upload(path, file, { contentType: file.type });
    if (up.error) {
      setBusy(null);
      return setMsg({ kind: 'error', text: `Не удалось загрузить: ${up.error.message}` });
    }
    const res = await rpc('admin_add_face_reference', { p_employee_id: uploadFor, p_storage_path: path });
    setBusy(null);
    setMsg(res.ok ? { kind: 'ok', text: 'Эталон загружен и утверждён' } : { kind: 'error', text: res.error });
    setFile(null);
    await load();
  }

  const withoutReference = employees.filter((e) => !approvedIds.has(e.id));

  return (
    <>
      <PageHead title="Эталоны лиц" sub="С эталоном сравниваются селфи при начале и конце смены. Утверждайте фото, только если узнаёте сотрудника." />
      <div className="page-body split">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {msg ? <Notice kind={msg.kind}>{msg.text}</Notice> : null}
          <h2 style={{ margin: 0, fontSize: 15 }}>На проверке{pending ? `: ${pending.length}` : ''}</h2>
          {!pending ? <div className="empty">Загрузка…</div> : pending.length === 0 ? (
            <div className="table-wrap"><div className="empty">Новых эталонов нет</div></div>
          ) : (
            <div className="ref-grid">
              {pending.map((r) => (
                <article key={r.id} className="ref-card">
                  <Photo bucket="face-references" path={r.storage_path} caption="" />
                  <div className="body">
                    <div><b>{r.employee?.full_name ?? '—'}</b><div className="dim">Табельный {r.employee?.tab_number}, {fmtDateTime(r.created_at)}</div></div>
                    {approvedIds.has(r.employee_id) ? <div className="dim" style={{ fontSize: 12 }}>Заменит текущий утверждённый эталон</div> : null}
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button type="button" className="btn btn-primary btn-small" disabled={busy === r.id} onClick={() => void decide(r.id, true)}>Утвердить</button>
                      <button type="button" className="btn btn-danger btn-small" disabled={busy === r.id} onClick={() => void decide(r.id, false)}>Отклонить</button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {isAdmin ? (
            <section className="panel">
              <h2>Загрузить эталон</h2>
              <p className="dim" style={{ margin: 0, fontSize: 13 }}>Например, фото из личного дела. Загруженный админом эталон утверждается сразу.</p>
              <label className="field"><span>Сотрудник</span>
                <select className="select" value={uploadFor} onChange={(e) => setUploadFor(e.target.value)}>
                  <option value="">Выберите…</option>
                  {employees.map((e) => <option key={e.id} value={e.id}>{e.full_name} ({e.tab_number})</option>)}
                </select>
              </label>
              <label className="field"><span>Фото (JPEG или PNG, до 5 МБ)</span>
                <input type="file" accept="image/jpeg,image/png" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              </label>
              <button type="button" className="btn btn-primary" disabled={!uploadFor || !file || busy === 'upload'} onClick={() => void upload()}>
                {busy === 'upload' ? 'Загружаем…' : 'Загрузить и утвердить'}
              </button>
            </section>
          ) : null}
          <section className="panel">
            <h2>Без утверждённого эталона: {withoutReference.length}</h2>
            {withoutReference.length === 0 ? <div className="dim">У всех сотрудников есть эталон</div> : (
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                {withoutReference.map((e) => <li key={e.id}>{e.full_name} <span className="dim">{e.tab_number}</span></li>)}
              </ul>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
