// «Смены»: таблица с фильтрами, карточка с фото (SPEC §9 п. 4).
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { FaceTag, Notice } from '../components/bits';
import { PageHead } from '../components/Layout';
import { ShiftDrawer } from '../components/ShiftDrawer';
import { EVENT_LABEL, fmtDate, fmtMinutes, fmtTime, STATUS_LABEL, todayLocal } from '../lib/format';
import { supabase } from '../lib/supabase';
import type { ShiftOverview } from '../lib/types';

const VIOLATION_EVENTS = ['zone_exit', 'no_fix', 'signal_lost', 'suspicious_jump', 'clock_skew', 'gps_off', 'permission_revoked', 'mock_location'];

function monthStart(d: string) {
  return `${d.slice(0, 8)}01`;
}

export default function Shifts() {
  const today = todayLocal();
  const [from, setFrom] = useState(monthStart(today));
  const [to, setTo] = useState(today);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [face, setFace] = useState('');
  const [onlyViolations, setOnlyViolations] = useState(false);
  const [rows, setRows] = useState<ShiftOverview[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // ссылка из Telegram-алерта: /shifts?shift=<id> сразу открывает карточку смены
  const [params, setParams] = useSearchParams();
  const [drawer, setDrawerState] = useState<string | null>(params.get('shift'));
  const setDrawer = (id: string | null) => {
    setDrawerState(id);
    const next = new URLSearchParams(params);
    if (id) next.set('shift', id);
    else next.delete('shift');
    setParams(next, { replace: true });
  };

  useEffect(() => {
    let alive = true;
    let q = supabase.from('v_shift_overview').select('*').gte('work_date', from).lte('work_date', to)
      .order('started_at', { ascending: false }).limit(1000);
    if (status) q = q.eq('status', status);
    if (face === 'bad') q = q.in('face_status', ['mismatch', 'no_face', 'missing']);
    else if (face) q = q.eq('face_status', face);
    if (onlyViolations) q = q.eq('has_violations', true);
    // символы синтаксиса фильтров PostgREST из поиска убираем
    const needle = query.trim().replace(/[,()%*\\]/g, ' ').trim();
    if (needle) q = q.or(`full_name.ilike.%${needle}%,tab_number.ilike.%${needle}%`);
    q.then(({ data, error }) => {
      if (!alive) return;
      if (error) setError(error.message);
      else {
        setError(null);
        setRows(data as ShiftOverview[]);
      }
    });
    return () => {
      alive = false;
    };
  }, [from, to, query, status, face, onlyViolations]);

  return (
    <>
      <PageHead title="Смены" sub={rows ? `Найдено: ${rows.length}${rows.length === 1000 ? ' (показаны первые 1000, сузьте период)' : ''}` : undefined}>
        <div className="filters">
          <label className="field"><span>С</span><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="field"><span>По</span><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <label className="field"><span>Сотрудник</span><input className="input" placeholder="ФИО или табельный" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
          <label className="field"><span>Статус</span>
            <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Любой</option>
              <option value="active">Идёт</option>
              <option value="closed">Закрыта</option>
              <option value="auto_closed">Закрыта автоматически</option>
            </select>
          </label>
          <label className="field"><span>Лицо</span>
            <select className="select" value={face} onChange={(e) => setFace(e.target.value)}>
              <option value="">Любое</option>
              <option value="bad">Не подтверждено</option>
              <option value="mismatch">Не совпало</option>
              <option value="ok">Подтверждено</option>
              <option value="no_reference">Нет эталона</option>
              <option value="error">Сбой сверки</option>
            </select>
          </label>
          <label className="check"><input type="checkbox" checked={onlyViolations} onChange={(e) => setOnlyViolations(e.target.checked)} />Только с нарушениями</label>
        </div>
      </PageHead>
      <div className="page-body">
        {error ? <Notice kind="error">{error}</Notice> : null}
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Дата</th><th>Сотрудник</th><th>Табельный</th><th>Зона</th><th>Начало</th><th>Конец</th>
                <th className="num">Отработано</th><th className="num">Опоздание</th><th className="num">Ранний уход</th><th>Лицо</th><th>Нарушения</th>
              </tr>
            </thead>
            <tbody>
              {!rows ? <tr><td colSpan={11} className="empty">Загрузка…</td></tr> : rows.length === 0 ? (
                <tr><td colSpan={11} className="empty">За выбранный период смен нет</td></tr>
              ) : rows.map((r) => {
                const ev = VIOLATION_EVENTS.filter((t) => r.event_counts?.[t]);
                return (
                  <tr key={r.shift_id} className="clickable" onClick={() => setDrawer(r.shift_id)}>
                    <td>{fmtDate(r.work_date)}</td>
                    <td>{r.full_name}</td>
                    <td className="dim">{r.tab_number}</td>
                    <td>{r.zone_name ?? '—'}</td>
                    <td>{fmtTime(r.started_at)}</td>
                    <td>{r.status === 'active' ? <span className="tag tag-ok">{STATUS_LABEL.active}</span> : fmtTime(r.ended_at)}</td>
                    <td className="num">{fmtMinutes(r.worked_minutes)}</td>
                    <td className="num">{r.late_minutes ? <span className="tag tag-warn">{r.late_minutes} мин</span> : '—'}</td>
                    <td className="num">{r.early_leave_minutes ? <span className="tag tag-warn">{r.early_leave_minutes} мин</span> : '—'}</td>
                    <td><FaceTag status={r.face_status} /></td>
                    <td className="wrap">
                      <span className="tags">
                        {r.status === 'auto_closed' ? <span className="tag tag-neutral">автозакрытие</span> : null}
                        {ev.map((t) => <span key={t} className="tag tag-bad">{EVENT_LABEL[t]}{r.event_counts[t] > 1 ? ` ×${r.event_counts[t]}` : ''}</span>)}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      {drawer ? <ShiftDrawer shiftId={drawer} onClose={() => setDrawer(null)} /> : null}
    </>
  );
}
