-- Biomedical Job Portal database schema.
-- The server creates these tables automatically on first start;
-- this file is for reference / manual setup in Supabase SQL editor.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('candidate','employer','admin')),
  email_verified INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_tokens (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  purpose TEXT NOT NULL CHECK (purpose IN ('verify','reset')),
  expires_at INTEGER NOT NULL,
  used_at INTEGER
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
  updated_at INTEGER NOT NULL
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
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data_base64 TEXT NOT NULL,
  created_at INTEGER NOT NULL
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
  posted_at INTEGER NOT NULL,
  deadline_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  candidate_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'pending',
  cover_note TEXT DEFAULT '',
  snapshot TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (job_id, candidate_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  application_id TEXT REFERENCES applications(id),
  from_user_id TEXT NOT NULL REFERENCES users(id),
  to_user_id TEXT NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS saved_jobs (
  user_id TEXT NOT NULL REFERENCES users(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  created_at INTEGER NOT NULL,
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
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS scan_runs (
  id TEXT PRIMARY KEY,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  sources TEXT DEFAULT '',
  found INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0,
  notes TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_jobs_posted ON jobs (posted_at);
CREATE INDEX IF NOT EXISTS idx_jobs_region ON jobs (region);
CREATE INDEX IF NOT EXISTS idx_apps_candidate ON applications (candidate_id);
CREATE INDEX IF NOT EXISTS idx_apps_job ON applications (job_id);
CREATE INDEX IF NOT EXISTS idx_messages_to ON messages (to_user_id);
