// «Зоны»: список, рисование и правка полигона, буфер (SPEC §9 п. 7).
import '@geoman-io/leaflet-geoman-free';
import '@geoman-io/leaflet-geoman-free/dist/leaflet-geoman.css';
import L from 'leaflet';
import { useCallback, useEffect, useRef, useState } from 'react';
import { GeoJSON, Tooltip, useMap } from 'react-leaflet';
import { Notice } from '../components/bits';
import { PageHead } from '../components/Layout';
import { MapBase, ZONE_STYLE } from '../components/MapBase';
import { useAuth } from '../lib/auth';
import { rpc, supabase } from '../lib/supabase';
import type { Zone } from '../lib/types';

interface Draft {
  id: string | null;
  name: string;
  buffer_m: number;
  is_active: boolean;
  geojson: GeoJSON.Polygon | null;
}

const EDIT_STYLE = { color: '#e3a21a', weight: 3, fillColor: '#e3a21a', fillOpacity: 0.15 };

/** Редактируемый слой: существующий полигон или режим рисования нового. */
function Editor({ draft, drawing, onGeometry }: { draft: Draft | null; drawing: boolean; onGeometry: (g: GeoJSON.Polygon) => void }) {
  const map = useMap();
  const layerRef = useRef<L.Polygon | null>(null);

  useEffect(() => {
    layerRef.current?.remove();
    layerRef.current = null;
    if (!draft?.geojson) return;
    const ring = draft.geojson.coordinates[0].map(([lng, lat]) => L.latLng(lat, lng));
    const poly = L.polygon(ring.slice(0, -1), EDIT_STYLE).addTo(map);
    layerRef.current = poly;
    poly.pm.enable({ allowSelfIntersection: false });
    const emit = () => onGeometry((poly.toGeoJSON() as GeoJSON.Feature<GeoJSON.Polygon>).geometry);
    poly.on('pm:edit', emit);
    map.fitBounds(poly.getBounds(), { padding: [60, 60], maxZoom: 17 });
    return () => {
      poly.off('pm:edit', emit);
      poly.remove();
    };
    // перерисовываем только при смене зоны, а не при каждом изменении геометрии
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.id, draft === null, drawing]);

  useEffect(() => {
    if (!drawing) return;
    map.pm.enableDraw('Polygon', { allowSelfIntersection: false, templineStyle: EDIT_STYLE, pathOptions: EDIT_STYLE });
    const onCreate = (e: { layer: L.Layer }) => {
      const geo = ((e.layer as L.Polygon).toGeoJSON() as GeoJSON.Feature<GeoJSON.Polygon>).geometry;
      e.layer.remove();
      onGeometry(geo);
    };
    map.on('pm:create', onCreate);
    return () => {
      map.pm.disableDraw();
      map.off('pm:create', onCreate);
    };
  }, [drawing, map, onGeometry]);

  return null;
}

function FitZones({ zones, skip }: { zones: Zone[]; skip: boolean }) {
  const map = useMap();
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (done || skip || zones.length === 0) return;
    const b = L.latLngBounds(zones.flatMap((z) => z.geojson.coordinates[0].map(([lng, lat]) => [lat, lng] as [number, number])));
    map.fitBounds(b, { padding: [40, 40], maxZoom: 16 });
    setDone(true);
  }, [zones, skip, done, map]);
  return null;
}

export default function Zones() {
  const { isAdmin } = useAuth();
  const [zones, setZones] = useState<Zone[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('v_zones').select('*').order('name');
    if (error) setMsg({ kind: 'error', text: error.message });
    setZones((data ?? []) as Zone[]);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const onGeometry = useCallback((g: GeoJSON.Polygon) => {
    setDrawing(false);
    setDraft((d) => (d ? { ...d, geojson: g } : d));
  }, []);

  function startNew() {
    setMsg(null);
    setDraft({ id: null, name: '', buffer_m: 100, is_active: true, geojson: null });
    setDrawing(true);
  }

  async function save() {
    if (!draft?.geojson) return;
    setBusy(true);
    const res = await rpc<{ id: string }>('upsert_zone', {
      p_id: draft.id, p_name: draft.name, p_geojson: draft.geojson, p_buffer_m: draft.buffer_m, p_is_active: draft.is_active,
    });
    setBusy(false);
    if (!res.ok) {
      const text = res.error === 'BAD_GEOMETRY' ? 'Полигон некорректный: стороны не должны пересекаться' : res.error === 'BAD_NAME' ? 'Укажите название зоны' : res.error;
      return setMsg({ kind: 'error', text });
    }
    setMsg({ kind: 'ok', text: 'Зона сохранена' });
    setDraft(null);
    await load();
  }

  return (
    <>
      <PageHead title="Зоны работ" sub="Смену можно начать только внутри зоны с учётом буфера.">
        {isAdmin ? <button type="button" className="btn btn-primary" onClick={startNew}>Новая зона</button> : null}
      </PageHead>
      <div className="page-body split">
        <div className="zone-map">
          <MapBase>
            {(zones ?? []).filter((z) => z.id !== draft?.id).map((z) => (
              <GeoJSON key={`${z.id}-${z.buffer_m}-${z.name}`} data={z.geojson} style={() => ({ ...ZONE_STYLE, opacity: z.is_active ? 1 : 0.4 })}
                eventHandlers={{ click: () => isAdmin && !drawing && setDraft({ id: z.id, name: z.name, buffer_m: z.buffer_m, is_active: z.is_active, geojson: z.geojson }) }}>
                <Tooltip sticky>{z.name}</Tooltip>
              </GeoJSON>
            ))}
            {isAdmin ? <Editor draft={draft} drawing={drawing} onGeometry={onGeometry} /> : null}
            <FitZones zones={zones ?? []} skip={!!draft} />
          </MapBase>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {msg ? <Notice kind={msg.kind}>{msg.text}</Notice> : null}
          {draft ? (
            <section className="panel">
              <h2>{draft.id ? 'Правка зоны' : 'Новая зона'}</h2>
              {drawing ? <Notice kind="info">Кликайте по карте, чтобы поставить углы. Замкните контур кликом по первой точке.</Notice> : null}
              {!drawing && draft.geojson ? <div className="dim" style={{ fontSize: 13 }}>Углы можно перетаскивать на карте.</div> : null}
              <label className="field"><span>Название</span>
                <input className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Например, Сарыарка, участок 3" />
              </label>
              <label className="field"><span>Буфер вокруг зоны, м</span>
                <input className="input" type="number" min={0} max={5000} value={draft.buffer_m} onChange={(e) => setDraft({ ...draft, buffer_m: Number(e.target.value) })} />
              </label>
              <label className="check"><input type="checkbox" checked={draft.is_active} onChange={(e) => setDraft({ ...draft, is_active: e.target.checked })} />Зона активна</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn btn-primary" disabled={!draft.geojson || !draft.name.trim() || busy} onClick={() => void save()}>Сохранить</button>
                {draft.id && !drawing ? <button type="button" className="btn" onClick={() => setDrawing(true)}>Нарисовать заново</button> : null}
                <button type="button" className="btn" onClick={() => { setDraft(null); setDrawing(false); }}>Отмена</button>
              </div>
            </section>
          ) : null}
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Зона</th><th className="num">Буфер</th><th className="num">Людей</th></tr></thead>
              <tbody>
                {!zones ? <tr><td colSpan={3} className="empty">Загрузка…</td></tr> : zones.length === 0 ? (
                  <tr><td colSpan={3} className="empty">Зон пока нет{isAdmin ? ' — нажмите «Новая зона»' : ''}</td></tr>
                ) : zones.map((z) => (
                  <tr key={z.id} className={`${isAdmin ? 'clickable' : ''}${draft?.id === z.id ? ' selected' : ''}`}
                    onClick={() => isAdmin && setDraft({ id: z.id, name: z.name, buffer_m: z.buffer_m, is_active: z.is_active, geojson: z.geojson })}>
                    <td>{z.name}{z.is_active ? null : <span className="tag tag-neutral" style={{ marginLeft: 8 }}>выключена</span>}</td>
                    <td className="num">{z.buffer_m} м</td>
                    <td className="num">{z.employees_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </>
  );
}
