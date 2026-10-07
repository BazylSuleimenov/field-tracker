// Геометрия для сида, генератора GPX и симулятора.

export interface LatLng {
  lat: number;
  lng: number;
}

const M_PER_DEG_LAT = 111_320;
const mPerDegLng = (lat: number) => 111_320 * Math.cos((lat * Math.PI) / 180);

/** Сдвиг точки на dx метров на восток и dy метров на север. */
export function offset(p: LatLng, dxEast: number, dyNorth: number): LatLng {
  return { lat: p.lat + dyNorth / M_PER_DEG_LAT, lng: p.lng + dxEast / mPerDegLng(p.lat) };
}

/** Квадрат со стороной side метров вокруг центра — GeoJSON Polygon. */
export function squarePolygon(center: LatLng, side = 500) {
  const h = side / 2;
  const ring = [offset(center, -h, -h), offset(center, h, -h), offset(center, h, h), offset(center, -h, h), offset(center, -h, -h)];
  return { type: 'Polygon' as const, coordinates: [ring.map((p) => [round(p.lng), round(p.lat)])] };
}

export function toWkt(polygon: { coordinates: number[][][] }): string {
  return `SRID=4326;POLYGON((${polygon.coordinates[0].map(([x, y]) => `${x} ${y}`).join(',')}))`;
}

export function distanceM(a: LatLng, b: LatLng): number {
  const R = 6_371_000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

const round = (n: number) => Math.round(n * 1e7) / 1e7;

export function parseLatLng(args: string[], fallback?: LatLng): LatLng {
  const get = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? Number(args[i + 1]) : NaN;
  };
  const lat = get('lat');
  const lng = get('lng');
  if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
  if (fallback) return fallback;
  throw new Error('Укажите координаты точки полевого теста: --lat 51.1282 --lng 71.4305');
}

export function arg(args: string[], name: string, fallback?: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
}

export const flag = (args: string[], name: string) => args.includes(`--${name}`);
