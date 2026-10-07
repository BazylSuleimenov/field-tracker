// «Онлайн»: активные смены на карте, обновление раз в 30 с (SPEC §9 п. 2).
import L from 'leaflet';
import { useEffect, useMemo, useState } from 'react';
import { CircleMarker, GeoJSON, Tooltip, useMap } from 'react-leaflet';
import { FaceTag, Notice, usePolling } from '../components/bits';
import { PageHead } from '../components/Layout';
import { MapBase, STATUS_COLOR, ZONE_STYLE } from '../components/MapBase';
import { ShiftDrawer } from '../components/ShiftDrawer';
import { fmtAgo, fmtTime } from '../lib/format';
import { supabase } from '../lib/supabase';
import type { Freshness, LastPosition, Zone } from '../lib/types';

const FRESH_LABEL: Record<Freshness, string> = {
  fresh: 'на связи',
  stale: 'нет точек 5–15 мин',
  no_fix: 'телефон на связи, GPS нет',
  lost: 'пропал сигнал',
};

function FitOnce({ points }: { points: [number, number][] }) {
  const map = useMap();
  const [done, setDone] = useState(false);
  useEffect(() => {
    // ждём, пока придут и точки, и зоны (первая выборка)
    if (done || points.length === 0) return;
    map.fitBounds(L.latLngBounds(points), { padding: [48, 48], maxZoom: 15 });
    setDone(true);
  }, [points, done, map]);
  return null;
}

function FlyTo({ target }: { target: [number, number] | null }) {
  const map = useMap();
  useEffect(() => {
    if (target) map.flyTo(target, Math.max(map.getZoom(), 15), { duration: 0.6 });
  }, [target, map]);
  return null;
}

type Filter = 'all' | 'problems';

export default function Online() {
  const [now, setNow] = useState(() => Date.now());
  const { data, error } = usePolling(async () => {
    setNow(Date.now());
    const { data, error } = await supabase.from('v_last_positions').select('*').order('full_name');
    if (error) throw error;
    return data as LastPosition[];
  }, 30_000);
  const zones = usePolling(async () => {
    const { data } = await supabase.from('v_zones').select('*').eq('is_active', true);
    return (data ?? []) as Zone[];
  }, 300_000);

  const [filter, setFilter] = useState<Filter>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<string | null>(null);

  const rows = useMemo(() => (data ?? []).filter((r) => filter === 'all' || r.freshness !== 'fresh' || r.in_zone === false), [data, filter]);
  const pts = useMemo(() => [
    ...(data ?? []).filter((r) => r.lat != null).map((r) => [r.lat!, r.lng!] as [number, number]),
    ...(zones.data ?? []).flatMap((z) => z.geojson.coordinates[0].map(([lng, lat]) => [lat, lng] as [number, number])),
  ], [data, zones.data]);
  const counts = useMemo(() => {
    const c: Record<Freshness, number> = { fresh: 0, stale: 0, no_fix: 0, lost: 0 };
    for (const r of data ?? []) c[r.freshness] += 1;
    return c;
  }, [data]);
  const target = useMemo(() => {
    const r = data?.find((x) => x.shift_id === selected);
    return r?.lat != null ? ([r.lat, r.lng!] as [number, number]) : null;
  }, [selected, data]);

  return (
    <>
      <PageHead
        title="Онлайн"
        sub={data ? `На смене ${data.length}: на связи ${counts.fresh}, без точек ${counts.stale}, без GPS ${counts.no_fix}, пропали ${counts.lost}` : 'Загрузка…'}
      >
        <div className="legend">
          {(Object.keys(FRESH_LABEL) as Freshness[]).map((f) => (
            <span key={f}><span className={`dot dot-${f}`} />{FRESH_LABEL[f]}</span>
          ))}
        </div>
      </PageHead>
      {error ? <div className="page-body"><Notice kind="error">{error}</Notice></div> : null}
      <div className="map-page">
        <MapBase>
          {(zones.data ?? []).map((z) => (
            <GeoJSON key={z.id} data={z.geojson} style={() => ZONE_STYLE}>
              <Tooltip sticky>{z.name}</Tooltip>
            </GeoJSON>
          ))}
          {(data ?? []).filter((r) => r.lat != null).map((r) => (
            <CircleMarker
              key={r.shift_id}
              center={[r.lat!, r.lng!]}
              radius={r.shift_id === selected ? 11 : 8}
              pathOptions={{ color: '#ffffff', weight: 2, fillColor: STATUS_COLOR[r.freshness], fillOpacity: 1 }}
              eventHandlers={{ click: () => { setSelected(r.shift_id); setDrawer(r.shift_id); } }}
            >
              <Tooltip direction="top" offset={[0, -8]}>{r.full_name}, {fmtAgo(r.last_point_at, now)}</Tooltip>
            </CircleMarker>
          ))}
          <FitOnce points={data && zones.data ? pts : []} />
          <FlyTo target={target} />
        </MapBase>
        <aside className="side" aria-label="Сотрудники на смене">
          <div className="side-head">
            <div className="seg" role="group" aria-label="Фильтр">
              <button type="button" className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>Все</button>
              <button type="button" className={filter === 'problems' ? 'on' : ''} onClick={() => setFilter('problems')}>Требуют внимания</button>
            </div>
          </div>
          {rows.length === 0 ? (
            <div className="empty">{data ? (filter === 'all' ? 'Сейчас никто не на смене' : 'Все на связи и в зоне') : 'Загрузка…'}</div>
          ) : rows.map((r) => (
            <button
              type="button"
              key={r.shift_id}
              className={`side-item${r.shift_id === selected ? ' selected' : ''}`}
              onClick={() => setSelected(r.shift_id)}
              onDoubleClick={() => setDrawer(r.shift_id)}
            >
              <span className={`dot dot-${r.freshness}`} />
              <span className="who">{r.full_name}</span>
              <span className="dim" style={{ fontSize: 12 }}>{fmtAgo(r.last_point_at, now)}</span>
              <span className="meta">
                {r.zone_name ?? 'без зоны'}, с {fmtTime(r.started_at)}
                {r.late_minutes > 0 ? `, опоздание ${r.late_minutes} мин` : ''}
                {r.in_zone === false ? ', вне зоны' : ''}
                {r.battery_pct != null ? `, батарея ${Math.round(Number(r.battery_pct))}%` : ''}
              </span>
              {r.face_status !== 'ok' && r.face_status !== 'pending' ? <span className="meta"><FaceTag status={r.face_status} /></span> : null}
            </button>
          ))}
          {selected ? (
            <div style={{ padding: 16 }}>
              <button type="button" className="btn btn-primary" onClick={() => setDrawer(selected)}>Открыть карточку смены</button>
            </div>
          ) : null}
        </aside>
      </div>
      {drawer ? <ShiftDrawer shiftId={drawer} onClose={() => setDrawer(null)} /> : null}
    </>
  );
}
