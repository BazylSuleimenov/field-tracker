// Карточка смены: факты, эталон и селфи рядом, события. Открывается с «Онлайн» и «Смен».
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { EVENT_LABEL, fmtDate, fmtDistance, fmtMinutes, fmtPercent, fmtTime, STATUS_LABEL } from '../lib/format';
import { supabase } from '../lib/supabase';
import type { ShiftEvent, ShiftOverview } from '../lib/types';
import { FaceTag, Notice, Photo } from './bits';

interface Check {
  kind: 'start' | 'end';
  status: string;
  similarity: number | null;
  storage_path: string;
  late_upload: boolean;
  attempt: number;
  reference: { storage_path: string } | null;
}

function eventDetail(e: ShiftEvent): string {
  const p = e.payload as Record<string, unknown>;
  if (e.type === 'suspicious_jump') return `${fmtDistance(Number(p.distance_m))} за ${p.seconds} с (${p.speed_kmh} км/ч)`;
  if (e.type === 'clock_skew') return `расхождение ${Math.round(Number(p.skew_s) / 60)} мин`;
  if (e.type === 'face_mismatch') return typeof p.similarity === 'number' ? `сходство ${fmtPercent(p.similarity)}` : '';
  if (e.type === 'signal_lost') return `${p.minutes_silent} мин без связи`;
  if (e.type === 'no_fix') return `${p.minutes_without_gps} мин без координат`;
  if (e.type === 'face_missing' || e.type === 'face_no_face') return p.kind === 'end' ? 'конец смены' : 'начало смены';
  return '';
}

export function ShiftDrawer({ shiftId, onClose }: { shiftId: string; onClose: () => void }) {
  const [shift, setShift] = useState<ShiftOverview | null>(null);
  const [checks, setChecks] = useState<Check[]>([]);
  const [events, setEvents] = useState<ShiftEvent[]>([]);
  const [refPath, setRefPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      const [s, c, e] = await Promise.all([
        supabase.from('v_shift_overview').select('*').eq('shift_id', shiftId).single(),
        supabase.from('face_checks').select('kind, status, similarity, storage_path, late_upload, attempt, reference:face_references(storage_path)').eq('shift_id', shiftId),
        supabase.from('shift_events').select('id, type, occurred_at, payload').eq('shift_id', shiftId).order('occurred_at'),
      ]);
      if (!alive) return;
      if (s.error) return setError(s.error.message);
      setShift(s.data as ShiftOverview);
      setChecks((c.data ?? []) as unknown as Check[]);
      setEvents((e.data ?? []) as ShiftEvent[]);
      const fromCheck = ((c.data ?? []) as unknown as Check[]).find((x) => x.reference)?.reference?.storage_path ?? null;
      if (fromCheck) setRefPath(fromCheck);
      else {
        const { data } = await supabase.from('face_references').select('storage_path')
          .eq('employee_id', (s.data as ShiftOverview).employee_id).eq('status', 'approved').maybeSingle();
        if (alive) setRefPath(data?.storage_path ?? null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [shiftId]);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => ev.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const start = checks.find((c) => c.kind === 'start');
  const end = checks.find((c) => c.kind === 'end');
  const simTag = (c?: Check) => (c?.similarity != null ? <span className="dim">{fmtPercent(c.similarity)}</span> : null);

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Карточка смены">
        <div className="drawer-head">
          <div>
            <h2>{shift?.full_name ?? 'Смена'}</h2>
            {shift ? <div className="dim">Табельный {shift.tab_number}, {fmtDate(shift.work_date)}</div> : null}
          </div>
          <button type="button" className="btn btn-small close" onClick={onClose}>Закрыть</button>
        </div>
        {error ? <div className="drawer-section"><Notice kind="error">{error}</Notice></div> : null}
        {shift ? (
          <>
            <section className="drawer-section">
              <dl className="facts">
                <dt>Статус</dt><dd>{STATUS_LABEL[shift.status]}</dd>
                <dt>Зона</dt><dd>{shift.zone_name ?? '—'}</dd>
                <dt>Начало</dt><dd>{fmtTime(shift.started_at)}{shift.late_minutes > 0 ? <span className="tag tag-warn" style={{ marginLeft: 8 }}>опоздание {fmtMinutes(shift.late_minutes)}</span> : null}</dd>
                <dt>Конец</dt><dd>{fmtTime(shift.ended_at)}{shift.early_leave_minutes > 0 ? <span className="tag tag-warn" style={{ marginLeft: 8 }}>ранний уход {fmtMinutes(shift.early_leave_minutes)}</span> : null}</dd>
                <dt>Отработано</dt><dd>{fmtMinutes(shift.worked_minutes)}</dd>
                <dt>Лицо</dt><dd><FaceTag status={shift.face_status} /></dd>
                {shift.clock_skew_s && Math.abs(shift.clock_skew_s) > 300 ? (<><dt>Часы телефона</dt><dd>расходятся на {Math.round(shift.clock_skew_s / 60)} мин</dd></>) : null}
              </dl>
              <div style={{ marginTop: 12 }}>
                <Link to={`/track?employee=${shift.employee_id}&date=${shift.work_date}`}>Открыть трек за день</Link>
              </div>
            </section>
            <section className="drawer-section">
              <h3>Фото</h3>
              <div className="photos">
                <Photo bucket="face-references" path={refPath} caption="Эталон" />
                <Photo bucket="selfies" path={start?.storage_path} caption="Начало" aside={simTag(start)}
                  footer={start ? <FaceTag status={start.status} /> : null} />
                <Photo bucket="selfies" path={end?.storage_path} caption="Конец" aside={simTag(end)}
                  footer={end ? <FaceTag status={end.status} /> : null} />
              </div>
              {start?.late_upload || end?.late_upload ? (
                <div className="tags" style={{ marginTop: 10 }}><span className="tag tag-warn">фото загружено с опозданием</span></div>
              ) : null}
            </section>
            <section className="drawer-section">
              <h3>События</h3>
              {events.length === 0 ? <div className="dim">Событий нет</div> : (
                <ol className="timeline">
                  {events.map((e) => (
                    <li key={e.id}>
                      <time>{fmtTime(e.occurred_at)}</time>
                      <span>{EVENT_LABEL[e.type] ?? e.type} <span className="dim">{eventDetail(e)}</span></span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </>
        ) : null}
      </aside>
    </>
  );
}
