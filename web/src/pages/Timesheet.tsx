// «Табель»: сотрудники × дни месяца, коды и часы, итоги, экспорт CSV (SPEC §7, §9 п. 6).
import { useEffect, useMemo, useState } from 'react';
import { Notice } from '../components/bits';
import { PageHead } from '../components/Layout';
import { ShiftDrawer } from '../components/ShiftDrawer';
import { downloadCsv } from '../lib/csv';
import { fmtDayMonth, fmtHM, todayLocal } from '../lib/format';
import { supabase } from '../lib/supabase';
import type { TimesheetRow } from '../lib/types';

const CODE_HINT: Record<string, string> = {
  Я: 'явка без нарушений',
  ОП: 'опоздание',
  РУ: 'ранний уход',
  Н: 'неявка',
  АЗ: 'смена закрыта автоматически',
  ЛН: 'лицо не подтверждено',
};
const WEEKDAY = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

interface PersonRow {
  employee_id: string;
  tab_number: string;
  full_name: string;
  days: TimesheetRow[];
  totals: { days: number; minutes: number; late: number; absent: number; face: number };
}

function group(rows: TimesheetRow[]): PersonRow[] {
  const map = new Map<string, PersonRow>();
  for (const r of rows) {
    let p = map.get(r.employee_id);
    if (!p) {
      p = { employee_id: r.employee_id, tab_number: r.tab_number, full_name: r.full_name, days: [], totals: { days: 0, minutes: 0, late: 0, absent: 0, face: 0 } };
      map.set(r.employee_id, p);
    }
    p.days.push(r);
    if (r.shift_ids.length) p.totals.days += 1;
    p.totals.minutes += r.worked_minutes;
    p.totals.late += r.late_minutes;
    if (r.codes.includes('Н')) p.totals.absent += 1;
    if (r.codes.includes('ЛН')) p.totals.face += 1;
  }
  return [...map.values()];
}

export default function Timesheet() {
  const [month, setMonth] = useState(todayLocal().slice(0, 7));
  const [rows, setRows] = useState<TimesheetRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    supabase.rpc('timesheet', { p_month: `${month}-01` }).then(({ data, error }) => {
      if (!alive) return;
      if (error) setError(error.message);
      else {
        setError(null);
        setRows(data as TimesheetRow[]);
      }
    });
    return () => {
      alive = false;
    };
  }, [month]);

  const people = useMemo(() => group(rows ?? []), [rows]);
  const days = people[0]?.days.map((d) => d.day) ?? [];
  const weekday = (d: string) => new Date(`${d}T12:00:00+05:00`).getUTCDay();

  function exportCsv() {
    const header = ['Табельный', 'ФИО', ...days.map((d) => d.slice(8)), 'Дней', 'Часов', 'Опоздания, мин', 'Неявки', 'Лицо не подтверждено'];
    const body = people.map((p) => [
      p.tab_number,
      p.full_name,
      ...p.days.map((d) => [d.codes.join(' '), d.worked_minutes ? fmtHM(d.worked_minutes) : ''].filter(Boolean).join(' ')),
      p.totals.days,
      fmtHM(p.totals.minutes),
      p.totals.late,
      p.totals.absent,
      p.totals.face,
    ]);
    downloadCsv(`tabel-${month}.csv`, [header, ...body]);
  }

  return (
    <>
      <PageHead title="Табель" sub="Коды и отработанные часы по дням. Нажмите на ячейку, чтобы открыть смену.">
        <div className="filters">
          <label className="field"><span>Месяц</span><input className="input" type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
          <button type="button" className="btn" onClick={exportCsv} disabled={!people.length}>Скачать CSV для Excel</button>
        </div>
      </PageHead>
      <div className="page-body">
        {error ? <Notice kind="error">{error}</Notice> : null}
        <div className="codes-legend">
          {Object.entries(CODE_HINT).map(([c, t]) => (
            <span key={c}><b className={`cell-${c}`}>{c}</b>{t}</span>
          ))}
        </div>
        <div className="roster-wrap">
          {!rows ? <div className="empty">Загрузка…</div> : people.length === 0 ? <div className="empty">Нет сотрудников с ролью «сотрудник»</div> : (
            <table className="roster">
              <thead>
                <tr>
                  <th className="who">Сотрудник</th>
                  {days.map((d) => (
                    <th key={d} className={[0, 6].includes(weekday(d)) ? 'weekend' : ''} title={fmtDayMonth(d)}>
                      {Number(d.slice(8))}<br /><span style={{ fontWeight: 400 }}>{WEEKDAY[weekday(d)]}</span>
                    </th>
                  ))}
                  <th className="total">Дней</th><th className="total">Часов</th><th className="total">Опозд.</th><th className="total">Неявки</th><th className="total">ЛН</th>
                </tr>
              </thead>
              <tbody>
                {people.map((p) => (
                  <tr key={p.employee_id}>
                    <td className="who">{p.full_name}<small>{p.tab_number}</small></td>
                    {p.days.map((d) => {
                      const main = d.codes.includes('Н') ? 'Н' : d.codes.includes('ЛН') ? 'ЛН' : d.codes.includes('ОП') ? 'ОП' : d.codes.includes('РУ') ? 'РУ' : d.codes.includes('АЗ') ? 'АЗ' : d.codes[0];
                      const title = `${fmtDayMonth(d.day)}: ${d.codes.map((c) => CODE_HINT[c] ?? c).join(', ') || 'нет смены'}${d.worked_minutes ? `, отработано ${fmtHM(d.worked_minutes)}` : ''}${d.late_minutes ? `, опоздание ${d.late_minutes} мин` : ''}`;
                      return (
                        <td key={d.day} className={`day${[0, 6].includes(weekday(d.day)) && !d.codes.length ? ' weekend' : ''}`} title={title}
                          onClick={() => d.shift_ids[0] && setDrawer(d.shift_ids[0])} style={{ cursor: d.shift_ids.length ? 'pointer' : 'default' }}>
                          {d.codes.length ? (
                            <div className={`cell cell-${main}`}>
                              <span className="code">{d.codes.join(' ')}</span>
                              {d.worked_minutes ? <span className="hours">{fmtHM(d.worked_minutes)}</span> : null}
                            </div>
                          ) : null}
                        </td>
                      );
                    })}
                    <td className="total">{p.totals.days}</td>
                    <td className="total">{fmtHM(p.totals.minutes)}</td>
                    <td className="total">{p.totals.late ? `${p.totals.late} мин` : '—'}</td>
                    <td className="total">{p.totals.absent || '—'}</td>
                    <td className="total">{p.totals.face || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
      {drawer ? <ShiftDrawer shiftId={drawer} onClose={() => setDrawer(null)} /> : null}
    </>
  );
}
