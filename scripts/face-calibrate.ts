// Калибровка порога сходства лица: прогоняет все пары фото из tests/fixtures/faces через CompreFace.
//   npx tsx scripts/face-calibrate.ts [--dir tests/fixtures/faces]
// Нужны в .env: COMPREFACE_URL, COMPREFACE_API_KEY.
// Имена файлов: <человек>_<номер>.jpg (например, me_1.jpg, me_2.jpg, other_1.jpg).
// Пары одного человека — «свой», разных — «чужой». Порог берите между максимумом «чужих» и минимумом «своих».
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareFaces } from '../supabase/functions/_shared/compreface.ts';
import { arg } from './lib/geo';
import { loadEnv } from './lib/env';

loadEnv();
const dir = arg(process.argv.slice(2), 'dir', join(import.meta.dirname, '..', 'tests', 'fixtures', 'faces'))!;
const url = process.env.COMPREFACE_URL;
const apiKey = process.env.COMPREFACE_API_KEY;
if (!url || !apiKey) {
  console.error('Заполните COMPREFACE_URL и COMPREFACE_API_KEY в .env');
  process.exit(1);
}

const files = readdirSync(dir).filter((f) => /\.(jpe?g|png)$/i.test(f)).sort();
const person = (f: string) => f.replace(/_\d+\.\w+$/, '');

async function main() {
  const same: number[] = [];
  const other: number[] = [];
  console.log('эталон'.padEnd(22), 'селфи'.padEnd(22), 'лиц', 'сходство', 'тип');
  for (let i = 0; i < files.length; i++) {
    for (let j = 0; j < files.length; j++) {
      if (i === j) continue;
      const r = await compareFaces(readFileSync(join(dir, files[i])), readFileSync(join(dir, files[j])), { url: url!, apiKey: apiKey! });
      const kind = person(files[i]) === person(files[j]) ? 'свой' : 'чужой';
      if (r.similarity !== null && r.faces_count === 1) (kind === 'свой' ? same : other).push(r.similarity);
      console.log(files[i].padEnd(22), files[j].padEnd(22), String(r.faces_count ?? '-').padEnd(3),
        (r.similarity?.toFixed(3) ?? r.error ?? '-').padEnd(8), kind);
    }
  }
  const fmt = (a: number[]) => (a.length ? `мин ${Math.min(...a).toFixed(3)}, макс ${Math.max(...a).toFixed(3)}, n=${a.length}` : 'нет данных');
  console.log(`\nСвои:  ${fmt(same)}\nЧужие: ${fmt(other)}`);
  if (same.length && other.length) {
    const lo = Math.max(...other);
    const hi = Math.min(...same);
    console.log(hi > lo
      ? `Рекомендуемый порог: ${((lo + hi) / 2).toFixed(2)} (поменять в settings.face_similarity_threshold)`
      : 'Пересечение «своих» и «чужих» — нужно больше качественных фото (свет, ракурс).');
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
