// Загрузка .env и .env.local без зависимостей (значения из окружения важнее файлов).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function loadEnv(root = join(import.meta.dirname, '..', '..')): void {
  for (const name of ['.env.local', '.env']) {
    const file = join(root, name);
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!m || line.trim().startsWith('#')) continue;
      const value = m[2].replace(/^["']|["']$/g, '');
      if (process.env[m[1]] === undefined) process.env[m[1]] = value;
    }
  }
}
