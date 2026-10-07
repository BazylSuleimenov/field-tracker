// «Трек»: сотрудник + дата → линия, старт и финиш, зона, события (SPEC §9 п. 3).
// Участки вне зоны — красным, разрывы дольше порога — пунктиром.
import L from 'leaflet';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { CircleMarker, GeoJSON, Polyline, Tooltip, useMap } from 'react-leaflet';
import { Notice } from '../components/bits';
import { PageHead } from '../components/Layout';
import { MapBase, ROUTE_GAP, ROUTE_IN, ROUTE_OUT, ZONE_STYLE } from '../components/MapBase';
import { ShiftDrawer } from '../components/ShiftDrawer';
import { EVENT_LABEL, fmtMinutes, fmtTime, todayLocal } from '../lib/format';
import { supabase } from '../lib/supabase';
import type { Employee, ShiftEvent, ShiftOverview, TrackPoint, Zone } from '../lib/types';

interface Segment {
  kind: 'in' | 'out' | 'gap';
  points: [number, number][];
}

/** Режем трек на участки: в зоне / вне зоны / разрыв. */
export function splitTrack(points: TrackPoint[], gapMinutes: number): Segment[] {
  const segs: Segment[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const ll: [number, number] = [p.lat, p.lng];
    const kind: Segment['kind'] = p.in_zone === false ? 'out' : 'in';
    if (i > 0) {
      const prev = points[i - 1];
      const gap = (Date.parse(p.recorded_at) - Date.parse(prev.recorded_at)) / 60000 > gapMinutes;
      if (gap) segs.push({ kind: 'gap', points: [[prev.lat, prev.lng], ll] });
      const last = segs[segs.length - 1];
      if (!gap && last && last.kind === kind) {
        last.points.push(ll);
        continue;
      }
      segs.push({ kind, points: gap ? [ll] : [[prev.lat, prev.lng], ll] });
    } else {
      segs.push({ kind, points: [ll] });
    }
  }
  return segs;
}

function Fit({ points }: { points: [number, number][] }) {
  const map = useMap();
  useEffect(() => {
    if (points.length) map.fitBounds(L.latLngBounds(points), { padding: [40, 40], maxZoom: 17 });
  }, [points, map]);
  return null;
}

interface Loaded {
  shifts: ShiftOverview[];
  points: Record<string, TrackPoint[]>;
  events: (ShiftEvent & { shift_id: string })[];
  zones: Zone[];
}

export default function Track() {
  const [params, setParams] = useSearchParams();
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [gapMinutes, setGapMinutes] = useState(10);
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<string | null>(null);
  const employee = params.get('employee') ?? '';
  const date = params.get('date') ?? todayLocal();

  useEffect(() => {
    supabase.from('employees').select('*').eq('role', 'worker').order('full_name').then(({ data }) => setEmployees((data ?? []) as Employee[]));
    supabase.from('settings').select('value').eq('key', 'track_gap_minutes').maybeSingle()
      .then(({ data }) => data && setGapMinutes(Number(data.value)));
  }, []);

  useEffect(() => {
    if (!employee) return;
    let alive = true;
    (async () => {
      setError(null);
      const { data: shifts, error: e1 } = await supabase.from('v_shift_overview').select('*')
        .eq('employee_id', employee).eq('work_date', date).order('started_at');
      if (e1) return alive && setError(e1.message);
      const list = (shifts ?? []) as ShiftOverview[];
      const ids = list.map((s) => s.shift_id);
      const tracks = await Promise.all(ids.map((id) => supabase.rpc('get_shift_track', { p_shift_id: id })));
      const [{ data: events }, { data: zones }] = await Promise.all([
        ids.length ? supabase.from('shift_events').select('id, shift_id, type, occurred_at, payload').in('shift_id', ids).order('occurred_at') : Promise.resolve({ data: [] }),
        supabase.from('v_zones').select('*').in('id', list.map((s) => s.zone_id).filter(Boolean) as string[]),
      ]);
      if (!alive) return;
      setData({
        shifts: list,
        points: Object.fromEntries(ids.map((id, i) => [id, (tracks[i].data ?? []) as TrackPoint[]])),
        events: (events ?? []) as Loaded['events'],
        zones: (zones ?? []) as Zone[],
      });
    })();
    return () => {
      alive = false;
    };
  }, [employee, date]);

  const allPoints = useMemo(() => Object.values(data?.points ?? {}).flat().map((p) => [p.lat, p.lng] as [number, number]), [data]);
  const segments = useMemo(
    () => Object.entries(data?.points ?? {}).flatMap(([id, pts]) => splitTrack(pts, gapMinutes).map((s, i) => ({ ...s, key: `${id}-${i}` }))),
    [data, gapMinutes],
  );
  const eventMarkers = useMemo(() => {
    if (!data) return [];
    return data.events
      .filter((e) => ['zone_exit', 'zone_enter', 'suspicious_jump', 'no_fix', 'signal_lost', 'gps_off', 'mock_location'].includes(e.type))
      .map((e) => {
        const pts = data.points[e.shift_id] ?? [];
        const t = Date.parse(e.occurred_at);
        const near = pts.reduce<TrackPoint | null>((best, p) =>
          !best || Math.abs(Date.parse(p.recorded_at) - t) < Math.abs(Date.parse(best.recorded_at) - t) ? p : best, null);
        return near ? { e, at: [near.lat, near.lng] as [number, number] } : null;
      })
      .filter(Boolean) as { e: ShiftEvent; at: [number, number] }[];
  }, [data]);

  const update = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    next.set(k, v);
    setParams(next, { replace: true });
  };

  return (
    <>
      <PageHead title="Трек" sub="Путь сотрудника за день">
        <div className="filters">
          <label className="field"><span>Сотрудник</span>
            <select className="select" value={employee} onChange={(e) => update('employee', e.target.value)} style={{ minWidth: 240 }}>
              <option value="">Выберите…</option>
              {employees.map((e) => <option key={e.id} value={e.id}>{e.full_name} ({e.tab_number})</option>)}
            </select>
          </label>
          <label className="field"><span>Дата</span>
            <input className="input" type="date" value={date} onChange={(e) => update('date', e.target.value)} />
          </label>
        </div>
      </PageHead>
      {error ? <div className="page-body"><Notice kind="error">{error}</Notice></div> : null}
      <div className="map-page">
        <MapBase>
          {data?.zones.map((z) => <GeoJSON key={z.id} data={z.geojson} style={() => ZONE_STYLE} />)}
          {segments.map((s) => (
            <Polyline
              key={s.key}
              positions={s.points}
              pathOptions={{
                color: s.kind === 'in' ? ROUTE_IN : s.kind === 'out' ? ROUTE_OUT : ROUTE_GAP,
                weight: s.kind === 'gap' ? 3 : 4,
                dashArray: s.kind === 'gap' ? '2 8' : undefined,
                lineCap: 'round',
              }}
            />
          ))}
          {Object.entries(data?.points ?? {}).map(([id, pts]) => pts.length ? (
            <Fragment key={id}>
              <CircleMarker center={[pts[0].lat, pts[0].lng]} radius={7} pathOptions={{ color: '#fff', weight: 2, fillColor: ROUTE_IN, fillOpacity: 1 }}>
                <Tooltip>Начало трека {fmtTime(pts[0].recorded_at)}</Tooltip>
              </CircleMarker>
              <CircleMarker center={[pts[pts.length - 1].lat, pts[pts.length - 1].lng]} radius={7} pathOptions={{ color: '#fff', weight: 2, fillColor: '#1f2c31', fillOpacity: 1 }}>
                <Tooltip>Последняя точка {fmtTime(pts[pts.length - 1].recorded_at)}</Tooltip>
              </CircleMarker>
            </Fragment>
          ) : null)}
          {eventMarkers.map(({ e, at }) => (
            <CircleMarker key={e.id} center={at} radius={5} pathOptions={{ color: '#e3a21a', weight: 3, fillColor: '#fff', fillOpacity: 1 }}>
              <Tooltip>{fmtTime(e.occurred_at)} {EVENT_LABEL[e.type] ?? e.type}</Tooltip>
            </CircleMarker>
          ))}
          <Fit points={allPoints} />
        </MapBase>
        <aside className="side">
          <div className="side-head legend">
            <span><i style={{ background: ROUTE_IN }} />в зоне</span>
            <span><i style={{ background: ROUTE_OUT }} />вне зоны</span>
            <span><i style={{ background: `repeating-linear-gradient(90deg, ${ROUTE_GAP} 0 3px, transparent 3px 7px)` }} />разрыв дольше {gapMinutes} мин</span>
          </div>
          {!employee ? <div className="empty">Выберите сотрудника и дату</div> : !data ? <div className="empty">Загрузка…</div> : data.shifts.length === 0 ? (
            <div className="empty">В этот день смен не было</div>
          ) : data.shifts.map((s) => (
            <div key={s.shift_id} style={{ borderBottom: '1px solid var(--line)' }}>
              <button type="button" className="side-item" onClick={() => setDrawer(s.shift_id)}>
                <span className={`dot dot-${s.status === 'active' ? 'fresh' : 'no_fix'}`} />
                <span className="who">{s.status === 'active' ? `с ${fmtTime(s.started_at)}, идёт` : `${fmtTime(s.started_at)}–${fmtTime(s.ended_at)}`}</span>
                <span className="dim" style={{ fontSize: 12 }}>{(data.points[s.shift_id] ?? []).length} точек</span>
                <span className="meta">{s.zone_name}{s.worked_minutes ? `, отработано ${fmtMinutes(s.worked_minutes)}` : ''}</span>
              </button>
              <ol className="timeline" style={{ padding: '0 16px 12px' }}>
                {data.events.filter((e) => e.shift_id === s.shift_id).map((e) => (
                  <li key={e.id}><time>{fmtTime(e.occurred_at)}</time><span>{EVENT_LABEL[e.type] ?? e.type}</span></li>
                ))}
              </ol>
            </div>
          ))}
        </aside>
      </div>
      {drawer ? <ShiftDrawer shiftId={drawer} onClose={() => setDrawer(null)} /> : null}
    </>
  );
}
