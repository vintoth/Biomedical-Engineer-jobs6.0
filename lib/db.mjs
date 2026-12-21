// Database layer.
//
// Two modes, same SQL:
//  - DATABASE_URL set  -> Postgres (Supabase / Neon / any Postgres). This is
//    the production mode: accounts and profiles live in the server database
//    permanently, independent of the web server's disk.
//  - DATABASE_URL empty -> local SQLite file (built into Node.js). Used for
//    local development and tests. On a server with a persistent disk this
//    also keeps data permanently; on ephemeral free hosting it does not,
//    which is why production should use Postgres.
//
// All ids are UUID text, all timestamps are epoch milliseconds (BIGINT; Postgres INTEGER is 32-bit and overflows),
// JSON values are stored as TEXT. That keeps one SQL dialect for both.

import fs from 'node:fs';
import path from 'node:path';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('candidate','employer','admin')),
  email_verified INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_tokens (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  purpose TEXT NOT NULL CHECK (purpose IN ('verify','reset')),
  expires_at BIGINT NOT NULL,
  used_at BIGINT
);
CREATE TABLE IF NOT EXISTS profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  full_name TEXT DEFAULT '',
  headline TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  location TEXT DEFAULT '',
  about TEXT DEFAULT '',
  education TEXT DEFAULT '',
  experience TEXT DEFAULT '',
  internships TEXT DEFAULT '',
  skills TEXT DEFAULT '',
  keywords TEXT DEFAULT '',
  resume_text TEXT DEFAULT '',
  photo_file_id TEXT,
  resume_file_id TEXT,
  resume_name TEXT DEFAULT '',
  profile_public INTEGER NOT NULL DEFAULT 0,
  share_with_employers INTEGER NOT NULL DEFAULT 1,
  updated_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS companies (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  name TEXT DEFAULT '',
  industry TEXT DEFAULT '',
  location TEXT DEFAULT '',
  country TEXT DEFAULT '',
  website TEXT DEFAULT '',
  about TEXT DEFAULT '',
  logo_file_id TEXT,
  updated_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size BIGINT NOT NULL,
  data_base64 TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  employer_id TEXT REFERENCES users(id),
  title TEXT NOT NULL,
  company TEXT NOT NULL,
  location TEXT DEFAULT '',
  country TEXT DEFAULT '',
  region TEXT NOT NULL DEFAULT 'Worldwide',
  category TEXT DEFAULT '',
  job_type TEXT DEFAULT 'Full-time',
  salary TEXT DEFAULT '',
  qualification TEXT DEFAULT '',
  description TEXT DEFAULT '',
  keywords TEXT DEFAULT '',
  source_name TEXT NOT NULL DEFAULT 'Biomedical Job Portal',
  source_url TEXT DEFAULT '',
  external INTEGER NOT NULL DEFAULT 0,
  is_sample INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  posted_at BIGINT NOT NULL,
  deadline_at BIGINT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  candidate_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'pending',
  cover_note TEXT DEFAULT '',
  snapshot TEXT DEFAULT '',
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  UNIQUE (job_id, candidate_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  application_id TEXT REFERENCES applications(id),
  from_user_id TEXT NOT NULL REFERENCES users(id),
  to_user_id TEXT NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  read_at BIGINT,
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS saved_jobs (
  user_id TEXT NOT NULL REFERENCES users(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  created_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, job_id)
);
CREATE TABLE IF NOT EXISTS job_alerts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  keyword TEXT DEFAULT '',
  region TEXT DEFAULT '',
  country TEXT DEFAULT '',
  category TEXT DEFAULT '',
  frequency TEXT NOT NULL DEFAULT 'daily',
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  match_percent INTEGER,
  reason TEXT DEFAULT '',
  email_status TEXT DEFAULT 'pending',
  read_at BIGINT,
  created_at BIGINT NOT NULL,
  UNIQUE (user_id, job_id)
);
CREATE TABLE IF NOT EXISTS scan_runs (
  id TEXT PRIMARY KEY,
  started_at BIGINT NOT NULL,
  finished_at BIGINT,
  sources TEXT DEFAULT '',
  found INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0,
  notes TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS page_views (
  id TEXT PRIMARY KEY,
  path TEXT DEFAULT '/',
  user_id TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_views_created ON page_views (created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_posted ON jobs (posted_at);
CREATE INDEX IF NOT EXISTS idx_jobs_region ON jobs (region);
CREATE INDEX IF NOT EXISTS idx_apps_candidate ON applications (candidate_id);
CREATE INDEX IF NOT EXISTS idx_apps_job ON applications (job_id);
CREATE INDEX IF NOT EXISTS idx_messages_to ON messages (to_user_id);
`;

function toPg(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

export async function openDb() {
  const url = process.env.DATABASE_URL || '';
  if (url) {
    const { default: pg } = await import('pg');
    // Epoch-millisecond BIGINTs come back as JS numbers, not strings.
    pg.types.setTypeParser(20, (v) => Number(v));
    const pool = new pg.Pool({
      connectionString: url,
      ssl: /supabase|neon|render|amazonaws/.test(url) ? { rejectUnauthorized: false } : undefined,
      max: 5,
    });
    const db = {
      kind: 'postgres',
      async query(sql, params = []) {
        const r = await pool.query(toPg(sql), params);
        return r.rows;
      },
      async run(sql, params = []) {
        const r = await pool.query(toPg(sql), params);
        return { changes: r.rowCount };
      },
      async close() { await pool.end(); },
    };
    for (const stmt of SCHEMA.split(';').map(s => s.trim()).filter(Boolean)) {
      await pool.query(stmt);
    }
    // Migration for databases created before timestamps became BIGINT:
    // Postgres INTEGER is 32-bit, so epoch milliseconds overflow it (22003).
    const bigintColumns = [
      ['users', 'created_at'],
      ['sessions', 'expires_at'], ['sessions', 'created_at'],
      ['auth_tokens', 'expires_at'], ['auth_tokens', 'used_at'],
      ['profiles', 'updated_at'],
      ['companies', 'updated_at'],
      ['files', 'size'], ['files', 'created_at'],
      ['jobs', 'posted_at'], ['jobs', 'deadline_at'],
      ['jobs', 'created_at'], ['jobs', 'updated_at'],
      ['applications', 'created_at'], ['applications', 'updated_at'],
      ['messages', 'read_at'], ['messages', 'created_at'],
      ['saved_jobs', 'created_at'],
      ['job_alerts', 'created_at'],
      ['notifications', 'read_at'], ['notifications', 'created_at'],
      ['scan_runs', 'started_at'], ['scan_runs', 'finished_at'],
    ];
    // Check column types in one metadata query. Avoid running dozens of
    // ALTER TABLE statements on every cold start when the schema is current.
    const predicates = bigintColumns.map((_, i) =>
      `(table_name = ${i * 2 + 1} AND column_name = ${i * 2 + 2})`).join(' OR ');
    const existingTypes = await pool.query(
      `SELECT table_name, column_name, data_type
         FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND (${predicates})`,
      bigintColumns.flat()
    );
    const typeByColumn = new Map(existingTypes.rows.map(r =>
      [`${r.table_name}.${r.column_name}`, r.data_type]));
    for (const [table, column] of bigintColumns) {
      if (typeByColumn.get(`${table}.${column}`) !== 'bigint') {
        await pool.query(`ALTER TABLE ${table} ALTER COLUMN ${column} TYPE BIGINT`);
      }
    }
    return db;
  }

  const { DatabaseSync } = await import('node:sqlite');
  const file = process.env.SQLITE_PATH || './data/portal.sqlite';
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const sqlite = new DatabaseSync(file);
  sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  sqlite.exec(SCHEMA);
  return {
    kind: 'sqlite',
    async query(sql, params = []) {
      return sqlite.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      const r = sqlite.prepare(sql).run(...params);
      return { changes: Number(r.changes) };
    },
    async close() { sqlite.close(); },
  };
}

export async function one(db, sql, params = []) {
  const rows = await db.query(sql, params);
  return rows[0] || null;
}
