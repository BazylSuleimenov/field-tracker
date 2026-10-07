import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

export const ROOT = join(import.meta.dirname, '..', '..');
export const TEST_DB = process.env.LOCAL_DB_NAME ?? 'field_tracker_test';
const ADMIN_URL = process.env.LOCAL_DB_ADMIN_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/postgres';
export const TEST_URL = process.env.LOCAL_DB_URL ?? `postgres://postgres:postgres@127.0.0.1:5432/${TEST_DB}`;

export function migrationFiles(): string[] {
  const dir = join(ROOT, 'supabase', 'migrations');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => join(dir, f));
}

/** Пересоздаёт тестовую БД: заглушки Supabase + все миграции по порядку. */
export async function rebuildDatabase(): Promise<void> {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()`, [TEST_DB]);
  await admin.query(`drop database if exists ${TEST_DB}`);
  await admin.query(`create database ${TEST_DB}`);
  await admin.end();

  const db = new pg.Client({ connectionString: TEST_URL });
  await db.connect();
  try {
    await db.query(readFileSync(join(ROOT, 'tests', 'local', 'supabase-stubs.sql'), 'utf8'));
    for (const file of migrationFiles()) {
      try {
        await db.query(readFileSync(file, 'utf8'));
      } catch (e) {
        throw new Error(`Миграция ${file} упала: ${(e as Error).message}`);
      }
    }
  } finally {
    await db.end();
  }
}
