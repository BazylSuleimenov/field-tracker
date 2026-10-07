import 'leaflet/dist/leaflet.css';
import { type ReactNode } from 'react';
import { MapContainer, TileLayer } from 'react-leaflet';

const TILE_URL = import.meta.env.VITE_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_ATTR = import.meta.env.VITE_TILE_ATTRIBUTION || '© OpenStreetMap';

// Астана по умолчанию; карты сами подстраиваются под данные (fitBounds).
export const DEFAULT_CENTER: [number, number] = [51.1282, 71.4305];

export function MapBase({ children, center = DEFAULT_CENTER, zoom = 12 }: { children?: ReactNode; center?: [number, number]; zoom?: number }) {
  return (
    <MapContainer center={center} zoom={zoom} scrollWheelZoom preferCanvas>
      <TileLayer url={TILE_URL} attribution={TILE_ATTR} maxZoom={19} />
      {children}
    </MapContainer>
  );
}

export const STATUS_COLOR = {
  fresh: '#0e7a6e',
  stale: '#e3a21a',
  lost: '#c23a2e',
  no_fix: '#8796a0',
} as const;

export const ROUTE_IN = '#0e7a6e';
export const ROUTE_OUT = '#c23a2e';
export const ROUTE_GAP = '#8796a0';
export const ZONE_STYLE = { color: '#1f2c31', weight: 1.5, fillColor: '#e3a21a', fillOpacity: 0.08, dashArray: '4 4' };
