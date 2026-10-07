// Генератор тестовых маршрутов вокруг точки полевого теста.
//   npx tsx scripts/make-gpx.ts --lat 51.1282 --lng 71.4305
// Пишет в tests/fixtures/gpx/:
//   walk-with-exit.gpx — 20 мин внутри зоны А (квадрат 500 м), из них 5 мин за границей
//   outside.gpx        — 10 мин в 1,5 км от зоны
//   jump.gpx           — нормальная ходьба и скачок на 2 км за 30 с
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type LatLng, offset, parseLatLng } from './lib/geo';

const center = parseLatLng(process.argv.slice(2));
const STEP_S = 30;
const outDir = join(import.meta.dirname, '..', 'tests', 'fixtures', 'gpx');
mkdirSync(outDir, { recursive: true });

function gpx(name: string, points: LatLng[]): string {
  const t0 = Date.parse('2026-01-01T03:00:00Z');
  const pts = points
    .map((p, i) => `      <trkpt lat="${p.lat.toFixed(7)}" lon="${p.lng.toFixed(7)}"><time>${new Date(t0 + i * STEP_S * 1000).toISOString()}</time></trkpt>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="field-tracker make-gpx" xmlns="http://www.topografix.com/GPX/1/1">
  <trk><name>${name}</name><trkseg>
${pts}
  </trkseg></trk>
</gpx>
`;
}

// Прогулка по кругу радиусом 120 м: 15 мин внутри, затем 5 мин на север за границу (до 500 м) и обратно.
// Граница зоны — 250 м от центра, буфер 100 м: точки дальше 350 м считаются вне зоны.
const walk: LatLng[] = [];
for (let i = 0; i < 30; i++) {
  const a = (i / 30) * 2 * Math.PI;
  walk.push(offset(center, 120 * Math.cos(a), 120 * Math.sin(a)));
}
for (let i = 1; i <= 5; i++) walk.push(offset(center, 0, 120 + i * 76)); // выход до 500 м
for (let i = 4; i >= 0; i--) walk.push(offset(center, 0, 120 + i * 76)); // возврат
writeFileSync(join(outDir, 'walk-with-exit.gpx'), gpx('Прогулка с выходом из зоны', walk));

const outside: LatLng[] = [];
const far = offset(center, 1500, 0);
for (let i = 0; i < 20; i++) outside.push(offset(far, 20 * i, 0));
writeFileSync(join(outDir, 'outside.gpx'), gpx('Вне зоны', outside));

const jump: LatLng[] = [];
for (let i = 0; i < 6; i++) jump.push(offset(center, 30 * i, 0));
for (let i = 0; i < 6; i++) jump.push(offset(center, 150 + 30 * i, 2000));
writeFileSync(join(outDir, 'jump.gpx'), gpx('Скачок 2 км', jump));

console.log(`Готово: ${outDir}/{walk-with-exit,outside,jump}.gpx`);
