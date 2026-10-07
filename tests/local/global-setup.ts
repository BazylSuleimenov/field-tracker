import { rebuildDatabase } from './db';

// Перед прогоном тестов БД пересоздаётся с нуля. Тесты функций БД не трогают, но им это не мешает.
export default async function setup() {
  if (process.env.SKIP_DB_REBUILD === '1') return;
  await rebuildDatabase();
}
