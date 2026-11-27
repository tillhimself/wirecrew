'use strict';
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const SCHEMA_VERSION = 1;

function openDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin','leader','worker')),
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      temp_password TEXT,            -- shown to the admin until the person sets their own
      active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS crews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      leader_id INTEGER REFERENCES users(id),
      archived INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    -- A person belongs to at most one crew at a time.
    CREATE TABLE IF NOT EXISTS crew_members (
      user_id INTEGER PRIMARY KEY REFERENCES users(id),
      crew_id INTEGER NOT NULL REFERENCES crews(id),
      joined_at INTEGER NOT NULL
    );

    -- Full audit of crew moves (rebalancing history)
    CREATE TABLE IF NOT EXISTS crew_moves (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      from_crew_id INTEGER REFERENCES crews(id),
      to_crew_id INTEGER REFERENCES crews(id),
      moved_by INTEGER REFERENCES users(id),
      moved_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fixtures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      size TEXT NOT NULL DEFAULT '',
      ind INTEGER NOT NULL DEFAULT 0,
      run INTEGER NOT NULL DEFAULT 0,
      mounting_type TEXT NOT NULL DEFAULT '',
      time_per_item REAL,            -- optional planned minutes per item
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      so_number TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      worker_id INTEGER REFERENCES users(id),
      crew_id INTEGER REFERENCES crews(id),
      planned_minutes REAL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','done')),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      completed_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS job_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id INTEGER NOT NULL REFERENCES jobs(id),
      fixture_id INTEGER NOT NULL REFERENCES fixtures(id),
      qty INTEGER NOT NULL CHECK (qty > 0),
      planned_minutes REAL,
      done INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id INTEGER NOT NULL REFERENCES jobs(id),
      job_item_id INTEGER NOT NULL REFERENCES job_items(id),
      owner_crew_id INTEGER REFERENCES crews(id),
      owner_worker_id INTEGER REFERENCES users(id),
      started_by INTEGER NOT NULL REFERENCES users(id),
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      qty_completed INTEGER,
      notes TEXT NOT NULL DEFAULT '',
      photo TEXT
    );

    CREATE TABLE IF NOT EXISTS run_participants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL REFERENCES runs(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      joined_at INTEGER NOT NULL,
      left_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      expires_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_items_job ON job_items(job_id);
    CREATE INDEX IF NOT EXISTS idx_runs_item ON runs(job_item_id);
    CREATE INDEX IF NOT EXISTS idx_runs_open ON runs(ended_at);
    CREATE INDEX IF NOT EXISTS idx_part_run ON run_participants(run_id);
    CREATE INDEX IF NOT EXISTS idx_part_user ON run_participants(user_id);
  `);
  db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES ('schema_version', ?)").run(String(SCHEMA_VERSION));
  return db;
}

module.exports = { openDb };
