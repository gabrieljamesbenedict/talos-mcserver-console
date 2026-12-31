import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS: Array<{ id: number; name: string; sql: string }> = [
  {
    id: 1,
    name: 'initial_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        loader TEXT NOT NULL,
        mc_version TEXT NOT NULL,
        directory TEXT NOT NULL UNIQUE,
        port INTEGER NOT NULL,
        ram_min_mb INTEGER NOT NULL DEFAULT 1024,
        ram_max_mb INTEGER NOT NULL DEFAULT 2048,
        java_path TEXT,
        jvm_preset TEXT NOT NULL DEFAULT 'default',
        auto_start INTEGER NOT NULL DEFAULT 0,
        auto_restart INTEGER NOT NULL DEFAULT 1,
        idle_sleep_minutes INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL DEFAULT 'stopped',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        last_seen_at TEXT,
        last_ip TEXT
      );

      CREATE TABLE IF NOT EXISTS pairing_sessions (
        id TEXT PRIMARY KEY,
        pin_hash TEXT NOT NULL,
        role TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        locked INTEGER NOT NULL DEFAULT 0,
        expires_at TEXT NOT NULL,
        claimed_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS backups (
        id TEXT PRIMARY KEY,
        server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
        filename TEXT NOT NULL,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        note TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS schedules (
        id TEXT PRIMARY KEY,
        server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        cron TEXT NOT NULL,
        only_if_empty INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        steps_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS webhooks (
        id TEXT PRIMARY KEY,
        server_id TEXT REFERENCES servers(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        url TEXT NOT NULL,
        events_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id TEXT,
        action TEXT NOT NULL,
        target TEXT,
        details_json TEXT,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    id: 2,
    name: 'backups_label_and_file_path',
    sql: `
      DROP TABLE IF EXISTS backups;
      CREATE TABLE backups (
        id TEXT PRIMARY KEY,
        server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
        label TEXT,
        file_path TEXT NOT NULL,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    id: 3,
    name: 'schedules_align_schema',
    sql: `
      DROP TABLE IF EXISTS schedules;
      CREATE TABLE schedules (
        id TEXT PRIMARY KEY,
        server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
        cron TEXT NOT NULL,
        action TEXT NOT NULL,
        payload TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_run_at TEXT,
        created_at TEXT NOT NULL
      );
    `,
  },
];

export function initDatabase(dataDir: string): DatabaseSync {
  const dbPath = path.join(dataDir, 'core.db');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db.prepare('SELECT id FROM schema_migrations').all() as Array<{ id: number }>;
  const applied = new Set(appliedRows.map((r) => r.id));

  for (const migration of MIGRATIONS) {
    if (!applied.has(migration.id)) {
      db.exec('BEGIN;');
      try {
        db.exec(migration.sql);
        db.prepare(
          'INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)',
        ).run(migration.id, migration.name, new Date().toISOString());
        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }
    }
  }

  return db;
}

export function reconcileServerStates(db: DatabaseSync): number {
  const stmt = db.prepare(`
    UPDATE servers
    SET state = 'stopped', updated_at = ?
    WHERE state IN ('starting', 'running', 'stopping', 'backing_up')
  `);
  const result = stmt.run(new Date().toISOString());
  return Number(result.changes);
}
