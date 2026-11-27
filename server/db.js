// SQLite via Node's built-in driver (Node >= 22.13). One file, no native deps.
import { DatabaseSync } from 'node:sqlite';

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS players (
      id          INTEGER PRIMARY KEY,
      name        TEXT NOT NULL,
      token_hash  TEXT NOT NULL UNIQUE,          -- sha256 of the bearer token; the token itself is never stored
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS progress (
      player_id   INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      city        TEXT NOT NULL,
      xp          INTEGER NOT NULL DEFAULT 0,
      coins       INTEGER NOT NULL DEFAULT 0,
      data        TEXT NOT NULL DEFAULT '{}',    -- JSON: collected ids, owned rides, streak, position...
      updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (player_id, city)
    );

    CREATE TABLE IF NOT EXISTS places (
      id            INTEGER PRIMARY KEY,
      city          TEXT NOT NULL,
      source_id     TEXT,                        -- e.g. scraped place_id, used to de-duplicate re-imports
      name          TEXT NOT NULL,
      category      TEXT,
      lat           REAL NOT NULL,
      lon           REAL NOT NULL,
      rating        REAL,
      review_count  INTEGER,
      UNIQUE (city, source_id)
    );
    CREATE INDEX IF NOT EXISTS places_city ON places(city);
  `);
  return db;
}
