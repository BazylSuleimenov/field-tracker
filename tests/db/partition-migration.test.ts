import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { migrationFiles, ROOT } from '../local/db';

const ADMIN_URL = process.env.LOCAL_DB_ADMIN_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/postgres';
const DB_NAME = 'field_tracker_partition_migration_test';

function databaseUrl(name: string) {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  return url.toString();
}

describe('миграция существующих track_points', () => {
  it('сохраняет строки, id, view и RPC при переходе на разделы', async () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()`, [DB_NAME]);
    await admin.query(`drop database if exists ${DB_NAME}`);
    await admin.query(`create database ${DB_NAME}`);

    const db = new pg.Client({ connectionString: databaseUrl(DB_NAME) });
    await db.connect();
    try {
      await db.query(readFileSync(join(ROOT, 'tests/local/supabase-stubs.sql'), 'utf8'));
      const migrations = migrationFiles();
      const partitionMigration = migrations.at(-1)!;
      expect(partitionMigration).toMatch(/20261209000100_track_points_partitioning\.sql$/);
      for (const file of migrations.slice(0, -1)) await db.query(readFileSync(file, 'utf8'));

      const seeded = await db.query(
        `with u as (
           insert into auth.users (email) values ('migration@test.local') returning id
         ), sc as (
           insert into public.schedules (name, start_time, end_time) values ('Migration', '00:00', '23:59') returning id
         ), z as (
           insert into public.work_zones (name, area) values (
             'Migration', extensions.st_geomfromtext(
               'POLYGON((71.42 51.12,71.44 51.12,71.44 51.14,71.42 51.14,71.42 51.12))', 4326
             )::extensions.geography
           ) returning id
         ), e as (
           insert into public.employees (id, tab_number, full_name, schedule_id, zone_id)
           select u.id, 'MIGRATION', 'Migration Worker', sc.id, z.id from u, sc, z returning id, schedule_id, zone_id
         ), s as (
           insert into public.shifts (employee_id, schedule_id, zone_id, work_date, started_at, start_point)
           select e.id, e.schedule_id, e.zone_id, current_date, now() - interval '1 day',
             extensions.st_setsrid(extensions.st_makepoint(71.4305, 51.1282), 4326)::extensions.geography
           from e returning id, employee_id
         )
         insert into public.track_points (shift_id, employee_id, recorded_at, point, accuracy_m)
         select s.id, s.employee_id, now() - interval '12 hours',
           extensions.st_setsrid(extensions.st_makepoint(71.4305, 51.1282), 4326)::extensions.geography, 9
         from s returning id, shift_id, recorded_at`,
      );
      const before = seeded.rows[0];

      await db.query(readFileSync(partitionMigration, 'utf8'));

      const after = await db.query(
        `select id::text, shift_id::text, recorded_at, tableoid::regclass::text as partition
         from public.track_points`,
      );
      expect(after.rowCount).toBe(1);
      expect(after.rows[0].id).toBe(String(before.id));
      expect(after.rows[0].shift_id).toBe(String(before.shift_id));
      expect(after.rows[0].partition).toMatch(/^track_points_\d{6}$/);

      const view = await db.query(`select lat, lng from public.v_last_positions where shift_id = $1`, [before.shift_id]);
      expect(view.rowCount).toBe(1);
      expect(Number(view.rows[0].lat)).toBeCloseTo(51.1282, 4);

      const rpc = await db.query(`select * from public.get_shift_track($1)`, [before.shift_id]);
      expect(rpc.rowCount).toBe(1);

      const next = await db.query(
        `insert into public.track_points (shift_id, employee_id, recorded_at, point)
         select shift_id, employee_id, recorded_at + interval '1 minute', point from public.track_points
         returning id`,
      );
      expect(Number(next.rows[0].id)).toBeGreaterThan(Number(before.id));
    } finally {
      await db.end().catch(() => {});
      await admin.query(`select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()`, [DB_NAME]);
      await admin.query(`drop database if exists ${DB_NAME}`);
      await admin.end();
    }
  }, 60_000);
});
