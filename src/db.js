'use strict';
const fs = require('fs');
const path = require('path');

// Database adapter: durable Postgres (Neon) in production, SQLite locally.
//
//   DATABASE_URL=postgres://...  -> Postgres via `pg` Pool (production/Neon)
//   otherwise                    -> SQLite via node:sqlite (local dev + tests)
//
// All SQL in src/app.js is written once with `?` placeholders and goes
// through this async helper (get/all/run/exec). For Postgres the
// placeholders are converted to $1..$n and result rows are normalised
// (COUNT(*) comes back as a string from PG, rowCount -> changes).

const ADDITIVE_COLUMNS = [
  ['notebooks', 'icon', "TEXT DEFAULT '📓'"],
  ['notebooks', 'color', "TEXT DEFAULT '#4f46e5'"],
  ['notebooks', 'collection', "TEXT DEFAULT ''"],
  ['notebooks', 'custom_instructions', "TEXT DEFAULT ''"],
  ['notebooks', 'output_language', "TEXT DEFAULT 'English'"],
  ['notebooks', 'answer_style', "TEXT DEFAULT 'balanced'"],
  ['notebooks', 'public_token_hash', 'TEXT'],
  ['notes', 'data_json', 'TEXT'],
];

function schemaSql() {
  return `
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      password_hash TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL, expires_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS notebooks (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      icon TEXT DEFAULT '📓', color TEXT DEFAULT '#4f46e5', collection TEXT DEFAULT '',
      custom_instructions TEXT DEFAULT '', output_language TEXT DEFAULT 'English',
      answer_style TEXT DEFAULT 'balanced', public_token_hash TEXT
    );
    CREATE TABLE IF NOT EXISTS sources (
      id TEXT PRIMARY KEY, notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL, origin TEXT,
      text TEXT NOT NULL, char_count INTEGER NOT NULL, selected INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chunks (
      id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
      notebook_id TEXT NOT NULL, user_id TEXT NOT NULL, idx INTEGER NOT NULL, text TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chunks_nb ON chunks(notebook_id);
    CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY, notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
      mode TEXT, citations_json TEXT, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY, notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL,
      mode TEXT, data_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shares (
      notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('viewer','editor')),
      created_at TEXT NOT NULL,
      PRIMARY KEY (notebook_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS user_settings (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      gemini_key_enc TEXT, updated_at TEXT NOT NULL
    );
  `;
}

// Convert SQLite-style `?` placeholders to Postgres $1..$n.
// `?` inside single/double-quoted literals is left alone.
function toPostgresSql(sql) {
  let out = '';
  let n = 0;
  let quote = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (quote) {
      out += ch;
      if (ch === quote) {
        if (sql[i + 1] === quote) { out += sql[++i]; } // escaped '' or ""
        else quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; out += ch; continue; }
    if (ch === '?') { out += '$' + (++n); continue; }
    out += ch;
  }
  return out;
}

// PG returns COUNT(*) (int8) as a string; coerce count-like columns to
// numbers so the API/UI see the same types as SQLite. Also normalise
// undefined params to null (pg rejects undefined).
function normalizeRow(row) {
  if (!row || typeof row !== 'object') return row;
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === 'string' && (k === 'count' || k.endsWith('_count')) && /^-?\d+$/.test(v)) {
      row[k] = Number(v);
    }
  }
  return row;
}
const cleanParams = params => params.map(p => (p === undefined ? null : p));

function openSqlite(dbPath) {
  const { DatabaseSync } = require('node:sqlite');
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const raw = new DatabaseSync(dbPath);
  raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  raw.exec(schemaSql());
  // Additive migrations for databases created before these columns existed
  const cols = t => raw.prepare(`PRAGMA table_info(${t})`).all().map(r => r.name);
  for (const [t, c, def] of ADDITIVE_COLUMNS) {
    if (!cols(t).includes(c)) raw.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`);
  }
  return {
    type: 'sqlite',
    ready: Promise.resolve(),
    async get(sql, ...params) { return normalizeRow(raw.prepare(sql).get(...cleanParams(params))); },
    async all(sql, ...params) { return raw.prepare(sql).all(...cleanParams(params)).map(normalizeRow); },
    async run(sql, ...params) {
      const r = raw.prepare(sql).run(...cleanParams(params));
      return { changes: Number(r.changes || 0) };
    },
    async exec(sql) { raw.exec(sql); },
    async close() { raw.close(); },
  };
}

function openPostgres(databaseUrl) {
  const { Pool } = require('pg');
  let parsed;
  try { parsed = new URL(databaseUrl); } catch { throw new Error('DATABASE_URL is not a valid URL'); }
  if (!/^postgres(ql)?:$/.test(parsed.protocol)) {
    throw new Error('DATABASE_URL must start with postgres:// or postgresql://');
  }
  const config = {
    connectionString: databaseUrl,
    max: 5, // small pool: Neon free tier + Render free instance
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000,
  };
  // SSL: if the URL carries sslmode (Neon's default sslmode=require), let
  // `pg` honour it — require/verify-full verify the certificate
  // (rejectUnauthorized defaults to true). If a Neon URL somehow has no
  // sslmode, force verified SSL ourselves; Neon requires SSL.
  const sslmode = parsed.searchParams.get('sslmode');
  if (!sslmode && /(^|\.)neon\.tech$/i.test(parsed.hostname)) {
    config.ssl = { rejectUnauthorized: true };
  }
  const pool = new Pool(config);
  pool.on('error', err => {
    // Idle-client errors must not crash the process; never log the URL.
    console.error('Postgres pool error:', String(err.message || err).replace(/postgres(ql)?:\/\/\S+/gi, '[redacted]'));
  });
  const query = (sql, params) => pool.query(toPostgresSql(sql), cleanParams(params));
  const ready = (async () => {
    await pool.query(schemaSql());
    for (const [t, c, def] of ADDITIVE_COLUMNS) {
      await pool.query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS ${c} ${def}`);
    }
  })();
  ready.catch(() => {}); // awaiters still see the rejection; avoid unhandled-rejection crash if ignored
  return {
    type: 'postgres',
    ready,
    async get(sql, ...params) { const r = await query(sql, params); return normalizeRow(r.rows[0]); },
    async all(sql, ...params) { const r = await query(sql, params); return r.rows.map(normalizeRow); },
    async run(sql, ...params) { const r = await query(sql, params); return { changes: r.rowCount || 0 }; },
    async exec(sql) { await pool.query(sql); },
    async close() { await pool.end(); },
  };
}

// opts: { dbPath } forces SQLite (tests/local); { databaseUrl } forces PG.
// With neither, DATABASE_URL (postgres) wins, else local SQLite file.
function openDb(opts = {}) {
  if (typeof opts === 'string') opts = { dbPath: opts };
  if (opts.dbPath) return openSqlite(opts.dbPath);
  const url = opts.databaseUrl || process.env.DATABASE_URL;
  if (url) return openPostgres(url);
  const dbPath = process.env.DATABASE_PATH || path.join(__dirname, '..', 'data', 'citenote.db');
  return openSqlite(dbPath);
}

module.exports = { openDb, toPostgresSql, normalizeRow };
