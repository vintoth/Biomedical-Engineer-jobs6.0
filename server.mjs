// Biomedical Job Portal — backend server (zero framework, Node.js >= 22.5).
// Permanent server accounts: users/profiles/jobs/applications/messages live
// in Postgres (DATABASE_URL, e.g. Supabase) in production, or a local
// SQLite file for development. See README.md for setup.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, one } from './lib/db.mjs';
import { extractResumeText, parseResumeFields } from './lib/extract.mjs';
import { matchPercent, atsScore, buildAtsResume } from './lib/match.mjs';
import { parseExperience, experienceMatches } from './lib/experience.mjs';
import { buildAtsResumePdf } from './lib/pdf.mjs';
import {
  baseUrl, robotsTxt, sitemapXml, renderJobsIndex, renderJobPage,
  renderCompaniesIndex, renderCompanyPage, renderNotFound, esc as escHtml,
  renderLandingPage, LANDING_PAGES,
} from './lib/seo.mjs';
import { normalizeCountry, normalizeCategory } from './lib/normalize.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// --- tiny .env loader (no dependency) ---
try {
  for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env file: fine for local dev */ }

const PORT = Number(process.env.PORT || 3000);
const APP_URL = (process.env.APP_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const IS_PROD = process.env.NODE_ENV === 'production';
const db = await openDb();
const now = () => Date.now();
const uid = () => crypto.randomUUID();
const GULF = ['United Arab Emirates', 'UAE', 'Saudi Arabia', 'Qatar', 'Kuwait', 'Oman', 'Bahrain'];
const regionRank = (r) => r === 'India' ? 0 : r === 'Gulf' ? 1 : 2;
export function regionForCountry(country = '') {
  if (/^india$/i.test(String(country).trim())) return 'India';
  if (GULF.some(g => g.toLowerCase() === String(country).trim().toLowerCase())) return 'Gulf';
  return 'Worldwide';
}

// ---------------- auth helpers ----------------
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  const [, salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(candidate, Buffer.from(hash, 'hex'));
}
const token = () => crypto.randomBytes(32).toString('hex');

async function sendEmail(to, subject, text) {
  // Mailjet free plan: verified single sender can email any recipient
  // (200/day) without owning a domain. Preferred while Brevo reviews us.
  const mjKey = process.env.MAILJET_API_KEY, mjSecret = process.env.MAILJET_SECRET_KEY;
  if (mjKey && mjSecret) {
    const fromRaw = process.env.EMAIL_FROM || '';
    const m = fromRaw.match(/^(.*?)\s*<([^>]+)>$/);
    const from = m
      ? { Name: m[1].trim() || 'Biomedical Job Portal', Email: m[2].trim() }
      : { Name: 'Biomedical Job Portal', Email: fromRaw.trim() };
    try {
      const r = await fetch('https://api.mailjet.com/v3.1/send', {
        method: 'POST',
        headers: { Authorization: 'Basic ' + Buffer.from(mjKey + ':' + mjSecret).toString('base64'), 'Content-Type': 'application/json' },
        body: JSON.stringify({ Messages: [{ From: from, To: [{ Email: to }], Subject: subject, TextPart: text }] }),
      });
      if (!r.ok) { console.error('Mailjet email error', r.status, (await r.text()).slice(0,300)); }
      else return { delivered: true };
    } catch (e) { console.error('Mailjet email failed', e.message); }
    // fall through to Brevo/Resend on failure
  }
  // Brevo free plan: one verified sender address can email any recipient
  // (300/day) without owning a domain. Preferred when configured.
  const brevoKey = process.env.BREVO_API_KEY;
  if (brevoKey) {
    const fromRaw = process.env.EMAIL_FROM || '';
    const m = fromRaw.match(/^(.*?)\s*<([^>]+)>$/);
    const sender = m
      ? { name: m[1].trim() || 'Biomedical Job Portal', email: m[2].trim() }
      : { name: 'Biomedical Job Portal', email: fromRaw.trim() };
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': brevoKey, 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ sender, to: [{ email: to }], subject, textContent: text }),
    });
    if (!r.ok) { console.error('Brevo email error', r.status, (await r.text()).slice(0,300)); return { delivered: false }; }
    return { delivered: true };
  }
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    console.log(`[email not configured] To: ${to}\nSubject: ${subject}\n${text}\n`);
    return { delivered: false, dev: true };
  }
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.EMAIL_FROM || 'Biomedical Job Portal <onboarding@resend.dev>', to, subject, text }),
  });
  if (!r.ok) { console.error('Resend email error', r.status, (await r.text()).slice(0,300)); return { delivered: false }; }
  return { delivered: true };
}

async function makeAuthToken(userId, purpose, ttlMs) {
  const t = token();
  await db.run('INSERT INTO auth_tokens (token,user_id,purpose,expires_at) VALUES (?,?,?,?)',
    [t, userId, purpose, now() + ttlMs]);
  return t;
}

// ---------------- http helpers ----------------
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
const fail = (res, status, message) => sendJson(res, status, { error: message });

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 9 * 1024 * 1024) throw Object.assign(new Error('File too large. Please choose a smaller file (resume max 5 MB, photo max 2 MB).'), { status: 413 });
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('Invalid JSON body'), { status: 400 }); }
}
function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
async function currentUser(req) {
  const t = cookies(req).session;
  if (!t) return null;
  const row = await one(db,
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND s.expires_at > ?`, [t, now()]);
  return row || null;
}
function setSession(res, t) {
  res.setHeader('Set-Cookie',
    `session=${t}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${30 * 24 * 3600}${IS_PROD ? '; Secure' : ''}`);
}
const publicUser = (u) => u && ({ id: u.id, email: u.email, role: u.role, email_verified: !!u.email_verified });

// simple in-memory rate limit for auth endpoints
const attempts = new Map();
function rateLimited(key, max = 20, windowMs = 15 * 60 * 1000) {
  const t = now();
  const list = (attempts.get(key) || []).filter(x => t - x < windowMs);
  list.push(t);
  attempts.set(key, list);
  return list.length > max;
}
const clean = (v, max = 5000) => String(v ?? '').trim().slice(0, max);
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

// ---------------- seed sample jobs (clearly labelled) ----------------
async function seedSampleJobs() {
  if (process.env.SEED_SAMPLE_JOBS === 'false') { await db.run('DELETE FROM jobs WHERE is_sample=1'); return; }
  const existing = await one(db, 'SELECT COUNT(*) AS c FROM jobs');
  if (Number(existing.c) > 0) return;
  const day = 24 * 3600 * 1000;
  const samples = [
    ['Biomedical Engineer', 'Sample Hospital (SAMPLE)', 'Chennai', 'India', 'Biomedical Engineer', 'Full-time', '₹4–7 LPA (sample)', 'BE/BTech Biomedical Engineering', 'SAMPLE listing to show how the portal works. Maintain patient monitors, ventilators and infusion pumps; preventive maintenance and calibration.', 'patient monitor, ventilator, infusion pump, calibration, preventive maintenance', 0],
    ['Field Service Engineer — Medical Equipment', 'Sample MedTech (SAMPLE)', 'Dubai', 'United Arab Emirates', 'Field Service', 'Full-time', 'AED 6,000–9,000/month (sample)', 'Diploma/BE Biomedical or Electronics; UAE driving licence preferred', 'SAMPLE listing. Install and service ICU equipment across hospitals in the UAE.', 'field service, installation, icu, ventilator, troubleshooting', 0],
    ['Clinical Engineer', 'Sample Health System (SAMPLE)', 'Riyadh', 'Saudi Arabia', 'Clinical Support', 'Full-time', 'SAR 8,000–12,000/month (sample)', 'BSc Biomedical Engineering; SCFHS registration preferred', 'SAMPLE listing. Clinical engineering support, equipment evaluation and safety testing.', 'clinical engineering, hospital, calibration, scfhs', 2],
    ['Medical Equipment Technician', 'Sample Clinic Group (SAMPLE)', 'Bengaluru', 'India', 'Medical Equipment', 'Contract', '₹25,000–35,000/month (sample)', 'Diploma in Medical Electronics', 'SAMPLE listing. Repair and maintain ECG, defibrillators and syringe pumps.', 'ecg, defibrillator, syringe pump, troubleshooting', 3],
    ['Biomedical QA Engineer', 'Sample Devices Ltd (SAMPLE)', 'Singapore', 'Singapore', 'Manufacturing & QA', 'Full-time', 'SGD 4,500–6,500/month (sample)', 'Degree in Biomedical Engineering; ISO 13485 knowledge', 'SAMPLE listing. Quality assurance for medical device manufacturing.', 'iso 13485, quality assurance, regulatory, fda', 5],
  ];
  for (const [title, company, location, country, category, jobType, salary, qualification, description, keywords, daysAgo] of samples) {
    const posted = now() - daysAgo * day;
    await db.run(
      `INSERT INTO jobs (id,employer_id,title,company,location,country,region,category,job_type,salary,qualification,description,keywords,source_name,source_url,external,is_sample,status,posted_at,deadline_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [uid(), null, title, company, location, country, regionForCountry(country), category, jobType,
       salary, qualification, description, keywords, 'Sample data', '', 0, 1, 'open',
       posted, posted + 30 * day, now(), now()]);
  }
  console.log('Seeded SAMPLE jobs (labelled as sample in the UI).');
}
await seedSampleJobs();

// One-time (idempotent) cleanup of existing rows: normalize country codes /
// aliases / blanks inferred from location, remap generic categories from the
// title, and recompute region. Safe on Postgres + SQLite; reruns are no-ops
// once values are canonical.
async function normalizeExistingJobs() {
  try {
    const rows = await db.query('SELECT id,title,location,country,region,category FROM jobs');
    let changed = 0;
    for (const j of rows) {
      const country = normalizeCountry(j.country, j.location);
      const category = normalizeCategory(j.category, j.title);
      const region = regionForCountry(country);
      if (country !== (j.country || '') || category !== (j.category || '') || region !== j.region) {
        await db.run('UPDATE jobs SET country=?, category=?, region=? WHERE id=?',
          [country, category, region, j.id]);
        changed++;
      }
    }
    if (changed) console.log(`Normalized country/category/region on ${changed} existing job(s).`);
  } catch (e) { console.error('Job normalization migration failed:', e.message); }
}
await normalizeExistingJobs();

// ---------------- domain helpers ----------------
async function getProfile(userId) {
  return one(db, 'SELECT * FROM profiles WHERE user_id = ?', [userId]);
}
async function ensureProfile(userId, name = '') {
  let p = await getProfile(userId);
  if (!p) {
    await db.run('INSERT INTO profiles (user_id,full_name,updated_at) VALUES (?,?,?)', [userId, name, now()]);
    p = await getProfile(userId);
  }
  return p;
}
async function ensureCompany(userId, name = '') {
  let c = await one(db, 'SELECT * FROM companies WHERE user_id = ?', [userId]);
  if (!c) {
    await db.run('INSERT INTO companies (user_id,name,updated_at) VALUES (?,?,?)', [userId, name, now()]);
    c = await one(db, 'SELECT * FROM companies WHERE user_id = ?', [userId]);
  }
  return c;
}
function jobView(job, profile, extra = {}) {
  const m = profile ? matchPercent(profile, job) : null;
  return {
    ...job,
    ...parseExperience(job),
    external: !!job.external, is_sample: !!job.is_sample,
    match_percent: m ? m.percent : null,
    matched_skills: m ? m.matched : [],
    missing_skills: m ? m.missing : [],
    ...extra,
  };
}
async function saveFile(ownerId, kind, filename, mime, buffer) {
  const id = uid();
  await db.run('INSERT INTO files (id,owner_id,kind,filename,mime,size,data_base64,created_at) VALUES (?,?,?,?,?,?,?,?)',
    [id, ownerId, kind, filename, mime, buffer.length, buffer.toString('base64'), now()]);
  return id;
}
const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp'];
const RESUME_MIMES = ['application/pdf', 'text/plain',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'image/png', 'image/jpeg', 'image/webp'];
const EXT_MIMES = {
  '.pdf': 'application/pdf', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.txt': 'text/plain', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.png': 'image/png', '.webp': 'image/webp',
};
function decodeUpload(body, allowedMimes, maxBytes) {
  const filename = clean(body.filename, 200) || 'upload';
  let mime = clean(body.mime, 100).toLowerCase().split(';')[0].trim();
  // Android Chrome often sends an empty or generic mime for picked files;
  // fall back to the filename extension in that case.
  if (!mime || mime === 'application/octet-stream' || mime === 'binary/octet-stream') {
    mime = EXT_MIMES[path.extname(filename).toLowerCase()] || mime;
  }
  if (!allowedMimes.includes(mime)) {
    throw Object.assign(new Error(
      `File type not allowed${mime ? `: ${mime}` : ''}. Please upload a PDF, DOCX, TXT or photo (JPG/PNG) file.`),
      { status: 400 });
  }
  const buffer = Buffer.from(String(body.dataBase64 || ''), 'base64');
  if (!buffer.length) throw Object.assign(new Error('Empty file'), { status: 400 });
  if (buffer.length > maxBytes) throw Object.assign(new Error(`File too large (max ${Math.round(maxBytes / 1024 / 1024)} MB)`), { status: 413 });
  return { filename, mime, buffer };
}

// ---------------- job scan / import ----------------
function parseRss(xml, sourceName) {
  const items = [];
  for (const block of xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || []) {
    const get = (tag) => {
      const m = block.match(new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`, 'i'));
      return m ? m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';
    };
    const title = get('title');
    if (!title) continue;
    items.push({
      title, company: get('company') || sourceName, location: get('location'),
      country: get('country'), category: get('category') || 'Biomedical Engineer',
      description: get('description').slice(0, 4000), source_url: get('link'),
      posted_at: Date.parse(get('pubDate')) || now(),
    });
  }
  return items;
}
async function importJobs(list, sourceName) {
  let added = 0;
  const newJobs = [];
  for (const j of list) {
    const title = clean(j.title, 300);
    const company = clean(j.company, 200) || sourceName;
    if (!title) continue;
    const sourceUrl = clean(j.source_url || j.url || '', 1000);
    const dupe = sourceUrl
      ? await one(db, 'SELECT id FROM jobs WHERE source_url = ?', [sourceUrl])
      : await one(db, 'SELECT id FROM jobs WHERE title = ? AND company = ?', [title, company]);
    if (dupe) continue;
    const location = clean(j.location, 200);
    const country = normalizeCountry(clean(j.country, 100), location);
    const category = normalizeCategory(clean(j.category, 100), title);
    const region = regionForCountry(country);
    const posted = Number(j.posted_at) || Date.parse(j.posted_at) || now();
    const jobId = uid();
    await db.run(
      `INSERT INTO jobs (id,employer_id,title,company,location,country,region,category,job_type,salary,qualification,description,keywords,source_name,source_url,external,is_sample,status,posted_at,deadline_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [jobId, null, title, company, location, country,
       region, category,
       clean(j.job_type, 50) || 'Full-time', clean(j.salary, 200), clean(j.qualification, 1000),
       clean(j.description, 6000), clean(j.keywords, 1000), clean(j.source_name, 200) || sourceName,
       sourceUrl, sourceUrl ? 1 : 0, 0, 'open', posted,
       j.deadline_at ? (Number(j.deadline_at) || Date.parse(j.deadline_at) || null) : null, now(), now()]);
    added++;
    newJobs.push({ id: jobId, title, company, location,
      country, region, category,
      description: clean(j.description, 6000), keywords: clean(j.keywords, 1000),
      qualification: clean(j.qualification, 1000) });
  }
  return { added, jobs: newJobs };
}

// Job alerts: when a scan/import adds NEW jobs, notify candidate users whose
// profile/resume match is >=80% and/or who saved a matching job alert.
// In-website notification always; email via Resend only when configured
// (sendEmail logs and reports not-delivered otherwise). One notification
// per user+job ever (UNIQUE + existence check), capped per scan.
async function notifyNewJobs(newJobs) {
  if (!newJobs.length) return { notifications: 0, emails_sent: 0, emails_skipped: 0 };
  const candidates = await db.query(
    `SELECT u.id, u.email, p.* FROM users u LEFT JOIN profiles p ON p.user_id = u.id
     WHERE u.role = 'candidate'`);
  if (!candidates.length) return { notifications: 0, emails_sent: 0, emails_skipped: 0 };
  const alerts = await db.query('SELECT * FROM job_alerts');
  const alertsByUser = new Map();
  for (const a of alerts) {
    if (!alertsByUser.has(a.user_id)) alertsByUser.set(a.user_id, []);
    alertsByUser.get(a.user_id).push(a);
  }
  const alertMatches = (a, job) => {
    const hay = `${job.title} ${job.company} ${job.keywords || ''} ${job.category || ''}`.toLowerCase();
    if (a.keyword && !hay.includes(String(a.keyword).toLowerCase())) return false;
    if (a.region && a.region !== job.region) return false;
    if (a.country && String(a.country).toLowerCase() !== String(job.country || '').toLowerCase()) return false;
    if (a.category && String(a.category).toLowerCase() !== String(job.category || '').toLowerCase()) return false;
    return true;
  };
  let notifications = 0, emailsSent = 0, emailsSkipped = 0;
  const perUser = new Map();
  for (const job of newJobs) {
    for (const cand of candidates) {
      if ((perUser.get(cand.id) || 0) >= 20) continue;
      const m = matchPercent(cand, job);
      const byMatch = m && m.percent >= 80;
      const byAlert = (alertsByUser.get(cand.id) || []).some(a => alertMatches(a, job));
      if (!byMatch && !byAlert) continue;
      const exists = await one(db, 'SELECT id FROM notifications WHERE user_id=? AND job_id=?', [cand.id, job.id]);
      if (exists) continue;
      const id = uid();
      const reason = byMatch && byAlert ? 'match+alert' : byMatch ? 'match' : 'alert';
      await db.run(
        'INSERT INTO notifications (id,user_id,job_id,match_percent,reason,created_at) VALUES (?,?,?,?,?,?)',
        [id, cand.id, job.id, m ? m.percent : null, reason, now()]);
      notifications++;
      perUser.set(cand.id, (perUser.get(cand.id) || 0) + 1);
      const link = `${APP_URL}/#/job/${job.id}`;
      try {
        const mail = await sendEmail(cand.email,
          `New job match: ${job.title} at ${job.company}`,
          `A new job matching your profile was just posted on Biomedical Job Portal.\n\n` +
          `${job.title}\n${job.company} — ${job.location || ''}${job.country ? ', ' + job.country : ''}\n` +
          (m ? `Estimated resume match: ${m.percent}%\n` : '') +
          `\nView and apply: ${link}\n`);
        await db.run('UPDATE notifications SET email_status=? WHERE id=?',
          [mail.delivered ? 'sent' : 'skipped_no_email_config', id]);
        if (mail.delivered) emailsSent++; else emailsSkipped++;
      } catch (e) {
        await db.run('UPDATE notifications SET email_status=? WHERE id=?', ['failed', id]);
        emailsSkipped++;
        console.log(`[job alert email failed] ${cand.email}: ${e.message}`);
      }
    }
  }
  return { notifications, emails_sent: emailsSent, emails_skipped: emailsSkipped };
}
// Built-in verified public feeds (fetched and checked 2026-12-20). These are
// public JSON APIs published for reuse with attribution/link-back; we keep the
// source name on every job and Apply Link goes to the original listing.
// JOB_FEED_URLS adds more RSS/JSON feeds; DISABLE_DEFAULT_FEEDS=1 turns these off.
const DEFAULT_FEEDS = [
  // Medical-device / healthcare company career feeds via Jobs Every Hour's
  // free public API (link back required; source name shown on each job).
  ...['medtronic', 'ge-healthcare', 'abbott', 'baxter', 'danaher', 'qiagen',
      'illumina', 'globus-medical', 'solventum',
      // Added 2026-12-20 (verified live feeds with relevant roles):
      // Fujifilm (imaging service), Agilent (India field service),
      // Sysmex (field service/clinical applications), Johnson & Johnson
      // MedTech (Gulf clinical specialists), DaVita (dialysis/biomed),
      // Zeiss (microscopy/medical), Medline (medical supplies/devices).
      'fujifilm', 'agilent-technologies', 'sysmex', 'johnson-johnson',
      'davita', 'zeiss', 'medline',
      // Added 2026-12-20 round 3 (user company list 31-63 + Indian/Gulf
      // check): Werfen, PerkinElmer (19 India-located), Hamilton Medical
      // (ventilators), ZOLL Medical (defibrillators, 4 India-located),
      // Waters and Hamilton (lab/medical field service).
      'werfen', 'perkinelmer', 'hamilton-medical', 'zoll-medical',
      'waters', 'hamilton',
      'cleveland-clinic', 'mayo-clinic'].map(slug => ({
    name: 'Jobs Every Hour', kind: 'jobseveryhour',
    url: `https://jobseveryhour.com/api/v1/companies/${slug}.json`,
  })),
  // Intuitive (da Vinci surgical robots) via SmartRecruiters public API.
  { name: 'SmartRecruiters (Intuitive)', kind: 'smartrecruiters', slug: 'Intuitive',
    url: 'https://api.smartrecruiters.com/v1/companies/Intuitive/postings?limit=100' },
  // NMC Healthcare (UAE hospital group) SmartRecruiters public board,
  // verified 2026-12-20: 5 Abu Dhabi postings, 1 relevant today; future
  // biomedical roles there will flow in automatically.
  { name: 'SmartRecruiters (NMC Healthcare)', kind: 'smartrecruiters', slug: 'NMCHealthcare',
    url: 'https://api.smartrecruiters.com/v1/companies/NMCHealthcare/postings?limit=100' },
  // Jobs Every Hour location/skill feeds (free, link back, <=1 fetch/hour;
  // scan runs twice a day): India newest + medical-devices newest, strict
  // biomedical title filtering applies. Helps Tamil Nadu/India coverage.
  { name: 'Jobs Every Hour', kind: 'jobseveryhour',
    url: 'https://jobseveryhour.com/api/v1/locations/india.json' },
  { name: 'Jobs Every Hour', kind: 'jobseveryhour',
    url: 'https://jobseveryhour.com/api/v1/skills/medical-devices.json' },
  // Dev Global Jobs free display API (attribution: source name shown).
  ...['biomedical engineer', 'clinical engineer', 'medical device',
      'medical equipment', 'field service engineer'].map(q => ({
    name: 'Dev Global Jobs', kind: 'devglobaljobs',
    url: `https://devglobaljobs.com/api/v1/jobs?limit=100&search=${encodeURIComponent(q)}`,
  })),
  // (Arbeitnow's free API was verified 2026-12-20 but had 0 biomedical-
  // relevant titles in its first 600 jobs, so it is not a default feed.
  // Fresenius Medical Care, Nipro, Nikkiso, Philips, Siemens Healthineers,
  // BD, Stryker, Boston Scientific, Edwards, Zimmer Biomet, Olympus,
  // Canon Medical, Dräger, Getinge, B. Braun, Terumo, Asahi Kasei,
  // Thermo Fisher, Roche, bioMérieux and Mindray were also checked
  // Round 3 (2026-12-20): Phoenix Medical Systems, Trivitron, BPL Medical,
  // Skanray, Poly Medicure, Sahajanand, Meril, Transasia, CPC, Agappe,
  // Allengers, Blue Star, Aster DM, NMC, Mediclinic, Burjeel, Saudi
  // German, Apollo/Fortis/Manipal/Max/Narayana/Medanta hospitals, Penlon,
  // Allied Healthcare, Arjo, Beckman Coulter, Siemens Diagnostics, HORIBA,
  // Ortho/QuidelOrtho, Radiometer, Löwenstein, Fisher & Paykel, Vyaire,
  // Schiller, Cardiac Science, Physio-Control, Nihon Kohden, Spacelabs,
  // Hillrom, Steris, Belimed: no Jobs Every Hour feed, no usable public
  // ATS board, Dev Global Jobs company search empty/irrelevant.
  // Beckman Coulter + Radiometer are Danaher companies; their roles may
  // appear inside the Danaher feed already added (no separate feed).
  // 2026-12-20: no Jobs Every Hour feed and no usable public
  // SmartRecruiters/Greenhouse/Lever/Ashby board found, so they cannot be
  // added without a partner/API arrangement. Fresenius Kabi has a feed
  // but 0 relevant titles; Hitachi's feed is mostly non-medical.)
];
// Only biomedical-relevant roles are imported from broad company feeds.
const RELEVANT_TITLE = /\b(biomedical|clinical engineer|clinical specialist|clinical support|field service|service engineer|customer support engineer|medical device|medical equipment|healthcare technolog|imaging engineer|equipment (engineer|technician|specialist)|application specialist|maintenance engineer|quality engineer|manufacturing engineer|validation engineer|regulatory (affairs )?(engineer|specialist)|product specialist|systems engineer|hardware engineer|r&d engineer|design engineer|process engineer|test engineer|supplier quality|sterilization|dialysis|ventilator|ultrasound|radiology|endoscopy|surgical (technologist|technician)|biomed|htm|clinical applications)\b/i;
const STRICT_TITLE = /\b(biomedical|clinical engineer|clinical specialist|field service|medical device|medical equipment|healthcare technolog|biomed)\b/i;
// Strong biomedical-only filter (2026-12-26): generic titles (field service,
// quality, test, systems...) only pass with medical context in company or
// description; known non-medical companies/fields never pass.
const MEDICAL_CONTEXT = /\b(biomedical|bio-medical|medical|healthcare|health care|hospital|clinic|clinical|patient|dialysis|surgical|surgery|imaging|radiology|ultrasound|ventilator|defibrillator|ecg|mri|ct scan|endoscopy|steriliz|pharma|diagnostic|laboratory|life science|medtech|health system)\b/i;
const NON_MEDICAL = /\b(wabtec|vonage|graphcore|texas instruments|everpure|stow group|hozah|tomra|voip|silicon|semiconductor|recycling|mining|waste|railway|locomotive|telecom)\b/i;
const KNOWN_MEDICAL_COMPANY = /\b(medtronic|ge healthcare|abbott|baxter|danaher|qiagen|illumina|globus|solventum|fujifilm|agilent|sysmex|johnson|davita|zeiss|medline|werfen|perkinelmer|hamilton|zoll|waters|cleveland clinic|mayo clinic|intuitive|nmc|adaptHealth|brainlab|fresenius|philips|siemens|stryker|olympus|mindray|drager|getinge|terumo|roche|thermo|becton|cardinal|henry schein)\b/i;
function isBiomedicalJob(j) {
  const title = String(j.title || ''), company = String(j.company || '');
  const desc = String(j.description || '');
  if (!title || NON_MEDICAL.test(title + ' ' + company)) return false;
  if (/\b(biomedical|bio-medical|clinical engineer|clinical specialist|clinical support|medical device|medical equipment|healthcare technolog|dialysis|ventilator|ultrasound|radiology|endoscopy|sterilization|biomed|clinical applications)\b/i.test(title)) return true;
  if (!RELEVANT_TITLE.test(title)) return false;
  // Generic engineering title: needs medical company or medical description.
  return KNOWN_MEDICAL_COMPANY.test(company) || MEDICAL_CONTEXT.test(company + ' ' + desc.slice(0, 1500));
}
const COUNTRY_ALIASES = { 'united states of america': 'United States', 'usa': 'United States', 'us': 'United States', 'uae': 'United Arab Emirates', 'ae': 'United Arab Emirates', 'sa': 'Saudi Arabia', 'qa': 'Qatar', 'kw': 'Kuwait', 'om': 'Oman', 'bh': 'Bahrain', 'in': 'India', 'uk': 'United Kingdom', 'gb': 'United Kingdom', 'cn': 'China', 'de': 'Germany', 'dk': 'Denmark', 'se': 'Sweden', 'korea': 'South Korea', 'türkiye': 'Turkey' };
const US_STATES = new Set(['alabama','alaska','arizona','arkansas','california','colorado','connecticut','delaware','florida','georgia','hawaii','idaho','illinois','indiana','iowa','kansas','kentucky','louisiana','maine','maryland','massachusetts','michigan','minnesota','mississippi','missouri','montana','nebraska','nevada','new hampshire','new jersey','new mexico','new york','north carolina','north dakota','ohio','oklahoma','oregon','pennsylvania','rhode island','south carolina','south dakota','tennessee','texas','utah','vermont','virginia','washington','west virginia','wisconsin','wyoming']);
const KNOWN_COUNTRIES = ['India','United Arab Emirates','Saudi Arabia','Qatar','Kuwait','Oman','Bahrain','United States','United Kingdom','Germany','France','Ireland','Switzerland','Netherlands','Singapore','Australia','Canada','Japan','China','South Korea','Brazil','Mexico','Spain','Italy','Poland','Sweden','Denmark','Norway','Finland','Belgium','Austria','Portugal','Czech Republic','Hungary','Romania','Turkey','Israel','Egypt','South Africa','Malaysia','Thailand','Vietnam','Indonesia','Philippines','New Zealand'];
function countryFromLocation(location = '') {
  const text = String(location);
  for (const c of KNOWN_COUNTRIES) if (new RegExp(`\\b${c}\\b`, 'i').test(text)) return c;
  if (/\b(uae|dubai|abu dhabi)\b/i.test(text)) return 'United Arab Emirates';
  if (/\b(riyadh|jeddah|saudi)\b/i.test(text)) return 'Saudi Arabia';
  if (/\b(doha|qatar)\b/i.test(text)) return 'Qatar';
  if (/\b(bangalore|bengaluru|hyderabad|chennai|mumbai|delhi|pune|kolkata|ahmedabad|kochi|gurugram|noida)\b/i.test(text)) return 'India';
  const parts = text.split(/[;]/)[0].split(',').map(x => x.trim()).filter(Boolean);
  let last = parts[parts.length - 1] || '';
  if (US_STATES.has(last.toLowerCase()) || /^[A-Z]{2}$/.test(last)) return 'United States';
  return '';
}
function stripHtml(t = '') { return String(t).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); }
function normalizeFeed(feed, data) {
  let list = [];
  if (feed.kind === 'jobseveryhour') {
    list = (data.jobs || []).map(j => ({
      title: j.title, company: j.company, location: j.location,
      country: countryFromLocation(j.location), category: j.category || 'Biomedical Engineer',
      salary: j.salary || '', source_url: j.url, source_name: 'Jobs Every Hour',
      posted_at: Date.parse(j.posted_at || j.posted) || now(),
      keywords: 'medical device, biomedical, clinical engineering',
    }));
  } else if (feed.kind === 'smartrecruiters') {
    list = (data.content || []).map(j => ({
      title: j.name, company: j.company?.name || feed.slug || 'Company',
      location: j.location?.fullLocation || [j.location?.city, j.location?.country].filter(Boolean).join(', '),
      country: countryFromLocation(j.location?.fullLocation || ''),
      category: j.function?.label || 'Biomedical Engineer',
      source_url: `https://jobs.smartrecruiters.com/${feed.slug || 'Intuitive'}/${j.id}`,
      source_name: feed.name || 'SmartRecruiters',
      posted_at: Date.parse(j.releasedDate) || now(),
      keywords: 'medical device, surgical robotics, biomedical',
    }));
  } else if (feed.kind === 'devglobaljobs') {
    list = (data.jobs || []).map(j => ({
      title: j.title, company: j.organization, location: j.location || '',
      country: COUNTRY_ALIASES[String(j.country || '').toLowerCase()] || j.country || '',
      category: 'Biomedical Engineer', salary: j.salary || '',
      description: stripHtml(j.descriptionExcerpt || '').slice(0, 4000),
      source_url: j.url, source_name: 'Dev Global Jobs',
      posted_at: Date.parse(j.postedAt) || now(),
      deadline_at: j.closingDate ? Date.parse(j.closingDate) : null,
      keywords: 'biomedical, clinical engineering, medical device',
    }));
  } else if (feed.kind === 'arbeitnow') {
    list = (data.data || []).map(j => ({
      title: j.title, company: j.company_name, location: j.location || '',
      country: countryFromLocation(j.location || ''),
      category: 'Biomedical Engineer',
      description: stripHtml(j.description || '').slice(0, 4000),
      source_url: j.url, source_name: 'Arbeitnow',
      posted_at: (j.created_at ? j.created_at * 1000 : now()),
      keywords: (j.tags || []).join(', '),
    }));
  } else {
    list = Array.isArray(data) ? data : (data.jobs || data.items || data.data || []);
  }
  // Relevance filter + India/Gulf first, then newest; cap per feed so one
  // big company cannot flood the portal.
  const rank = j => regionForCountry(j.country) === 'India' ? 0 : regionForCountry(j.country) === 'Gulf' ? 1 : 2;
  return list
    .filter(j => isBiomedicalJob(j))
    .sort((a, b) => rank(a) - rank(b) || (b.posted_at || 0) - (a.posted_at || 0))
    .slice(0, 40);
}
async function runScan() {
  const runId = uid();
  const extraUrls = String(process.env.JOB_FEED_URLS || '').split(',').map(s => s.trim()).filter(Boolean);
  const feeds = [
    ...(process.env.DISABLE_DEFAULT_FEEDS === '1' ? [] : DEFAULT_FEEDS),
    ...extraUrls.map(url => ({ name: (() => { try { return new URL(url).hostname; } catch { return url; } })(), kind: 'generic', url })),
  ];
  await db.run('INSERT INTO scan_runs (id,started_at,sources) VALUES (?,?,?)', [runId, now(), feeds.map(f => f.url).join(', ')]);
  await db.run("UPDATE jobs SET status='closed', updated_at=? WHERE status='open' AND deadline_at IS NOT NULL AND deadline_at < ?", [now(), now()]).catch(() => {});
  let found = 0, added = 0;
  const newJobsAll = [];
  const notes = [];
  if (!feeds.length) notes.push('No feeds configured. Add feeds you are allowed to read (hospital/company career feeds, partner job APIs). We do not scrape sites against their terms.');
  for (const feed of feeds) {
    try {
      const r = await fetch(feed.url, { headers: { 'User-Agent': 'BiomedicalJobPortal/1.0 (+job feed reader)' }, signal: AbortSignal.timeout(30000) });
      if (!r.ok) { notes.push(`${feed.name} ${feed.url}: HTTP ${r.status}`); continue; }
      const text = await r.text();
      let list;
      if (text.trim().startsWith('{') || text.trim().startsWith('[')) {
        list = normalizeFeed(feed, JSON.parse(text));
      } else {
        list = parseRss(text, feed.name).filter(j => isBiomedicalJob(j));
      }
      found += list.length;
      const r2 = await importJobs(list, feed.name);
      added += r2.added;
      newJobsAll.push(...r2.jobs);
      notes.push(`${feed.name}: ${list.length} relevant, ${r2.added} new`);
    } catch (e) {
      notes.push(`${feed.name} ${feed.url}: ${e.message}`);
    }
  }
  const alertResult = await notifyNewJobs(newJobsAll);
  if (alertResult.notifications) {
    notes.push(`Job alerts: ${alertResult.notifications} notifications, ${alertResult.emails_sent} emails sent, ${alertResult.emails_skipped} emails skipped (email not configured or failed)`);
  }
  await db.run('UPDATE scan_runs SET finished_at=?, found=?, added=?, notes=? WHERE id=?',
    [now(), found, added, notes.join(' | '), runId]);
  return { found, added, notes, sources: feeds.length, ...alertResult };
}

// ---------------- API ----------------
function startOfDayEpochInTimeZone(timeZone) {
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
  } catch {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
  }
  const now = new Date();
  const parts = Object.fromEntries(formatter.formatToParts(now).map(p => [p.type, p.value]));
  const year = Number(parts.year), month = Number(parts.month), day = Number(parts.day);
  const wallClockAsUtc = Date.UTC(year, month - 1, day,
    Number(parts.hour), Number(parts.minute), Number(parts.second));
  const nowRounded = Math.floor(now.getTime() / 1000) * 1000;
  const offsetMs = wallClockAsUtc - nowRounded;
  return Date.UTC(year, month - 1, day) - offsetMs;
}

async function api(req, res, url) {
  const p = url.pathname;
  const method = req.method;
  const user = await currentUser(req);
  const requireUser = () => { if (!user) { fail(res, 401, 'Please sign in first.'); return false; } return true; };
  const requireRole = (role) => {
    if (!requireUser()) return false;
    if (user.role !== role && user.role !== 'admin') { fail(res, 403, `Only ${role} accounts can do this.`); return false; }
    return true;
  };

  // Enforce authentication on the server, not just in the browser UI.
  // Only account creation/sign-in/recovery, session bootstrap, health,
  // anonymous visit counting and secret-protected scheduled imports are public.
  const publicApiPaths = new Set([
    '/api/health', '/api/me', '/api/track', '/api/stats', '/api/jobs',
    '/api/auth/register', '/api/auth/login', '/api/auth/logout',
    '/api/auth/verify', '/api/auth/forgot', '/api/auth/reset',
    '/api/admin/scan', '/api/admin/import-jobs',
  ]);
  const isPublicJobDetail = method === 'GET' && /^\/api\/jobs\/[0-9a-f-]{36}$/i.test(p);
  if (!user && !publicApiPaths.has(p) && !isPublicJobDetail) {
    return fail(res, 401, 'Please sign in with your email and password to continue.');
  }

  if (p === '/api/health') return sendJson(res, 200, { ok: true, db: db.kind, time: now() });
  const adminEmails = (process.env.ADMIN_EMAILS || 'vinothvinoth34474@gmail.com')
    .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  const isAdmin = !!user && (user.role === 'admin' || adminEmails.includes(String(user.email).toLowerCase()));
  if (p === '/api/me') return sendJson(res, 200, { user: publicUser(user), is_admin: isAdmin });
  if (p === '/api/track' && method === 'POST') {
    const b = await readBody(req).catch(() => ({}));
    await db.run('INSERT INTO page_views (id,path,user_id,created_at) VALUES (?,?,?,?)',
      [crypto.randomUUID(), clean(b.path, 120) || '/', user?.id || null, now()]).catch(() => {});
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/admin/report' && method === 'GET') {
    if (!requireUser()) return;
    if (!isAdmin) return fail(res, 403, 'Admin only.');
    const dayMs = 24 * 60 * 60 * 1000;
    const startToday = new Date(); startToday.setHours(0, 0, 0, 0);
    const count = async (sql, args = []) => Number((await one(db, sql, args))?.c || 0);
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const from = startToday.getTime() - i * dayMs;
      const to = from + dayMs;
      days.push({
        date: new Date(from).toISOString().slice(0, 10),
        visits: await count('SELECT COUNT(*) AS c FROM page_views WHERE created_at>=? AND created_at<?', [from, to]),
        logins: await count('SELECT COUNT(*) AS c FROM sessions WHERE created_at>=? AND created_at<?', [from, to]),
        signups: await count('SELECT COUNT(*) AS c FROM users WHERE created_at>=? AND created_at<?', [from, to]),
        applications: await count('SELECT COUNT(*) AS c FROM applications WHERE created_at>=? AND created_at<?', [from, to]),
      });
    }
    const recentVisitors = await db.query(
      `SELECT pv.created_at, pv.path, pr.full_name AS name, u.email FROM page_views pv
       LEFT JOIN users u ON u.id = pv.user_id LEFT JOIN profiles pr ON pr.user_id = u.id ORDER BY pv.created_at DESC LIMIT 50`);
    const recentLogins = await db.query(
      `SELECT s.created_at, pr.full_name AS name, u.email, u.role FROM sessions s
       JOIN users u ON u.id = s.user_id LEFT JOIN profiles pr ON pr.user_id = u.id ORDER BY s.created_at DESC LIMIT 50`);
    const recentSignups = await db.query(
      `SELECT u.created_at, pr.full_name AS name, u.email, u.role FROM users u LEFT JOIN profiles pr ON pr.user_id = u.id ORDER BY u.created_at DESC LIMIT 50`);
    const recentApplications = await db.query(
      `SELECT a.created_at, a.status, pr.full_name AS name, u.email, j.title, j.company
       FROM applications a JOIN users u ON u.id = a.candidate_id LEFT JOIN profiles pr ON pr.user_id = u.id
       JOIN jobs j ON j.id = a.job_id ORDER BY a.created_at DESC LIMIT 50`);
    return sendJson(res, 200, {
      recent: { visitors: recentVisitors, logins: recentLogins, signups: recentSignups, applications: recentApplications },
      today: days[days.length - 1],
      days,
      totals: {
        users: await count('SELECT COUNT(*) AS c FROM users'),
        candidates: await count("SELECT COUNT(*) AS c FROM users WHERE role='candidate'"),
        employers: await count("SELECT COUNT(*) AS c FROM users WHERE role='employer'"),
        applications: await count('SELECT COUNT(*) AS c FROM applications'),
        jobs: await count("SELECT COUNT(*) AS c FROM jobs WHERE status='open' AND is_sample=0"),
        visits: await count('SELECT COUNT(*) AS c FROM page_views'),
      },
    });
  }

  // ----- auth -----
  if (p === '/api/auth/register' && method === 'POST') {
    if (rateLimited('register:' + req.socket.remoteAddress)) return fail(res, 429, 'Too many attempts. Try again later.');
    const b = await readBody(req);
    const email = clean(b.email, 200).toLowerCase();
    const password = String(b.password || '');
    const role = b.role === 'employer' ? 'employer' : 'candidate';
    if (!validEmail(email)) return fail(res, 400, 'Enter a valid email address.');
    if (password.length < 8) return fail(res, 400, 'Password must be at least 8 characters.');
    if (await one(db, 'SELECT id FROM users WHERE email = ?', [email])) return fail(res, 409, 'An account with this email already exists. Please sign in.');
    const id = uid();
    await db.run('INSERT INTO users (id,email,password_hash,role,email_verified,created_at) VALUES (?,?,?,?,0,?)',
      [id, email, hashPassword(password), role, now()]);
    if (role === 'candidate') await ensureProfile(id, clean(b.name, 120));
    else await ensureCompany(id, clean(b.company || b.name, 200));
    const vt = await makeAuthToken(id, 'verify', 24 * 3600 * 1000);
    const link = `${APP_URL}/#/verify?token=${vt}`;
    const mail = await sendEmail(email, 'Verify your Biomedical Job Portal account',
      `Welcome to Biomedical Job Portal.\n\nVerify your email: ${link}\n\nThis link works for 24 hours.`);
    const session = token();
    await db.run('INSERT INTO sessions (token,user_id,expires_at,created_at) VALUES (?,?,?,?)',
      [session, id, now() + 30 * 24 * 3600 * 1000, now()]);
    setSession(res, session);
    return sendJson(res, 201, {
      user: publicUser(await one(db, 'SELECT * FROM users WHERE id = ?', [id])),
      message: mail.delivered ? 'Account created. Please check your email to verify.' : 'Account created. (Email not configured on this server yet — verification link printed to server console.)',
      ...(IS_PROD ? {} : { dev_verification_link: link }),
    });
  }
  if (p === '/api/auth/login' && method === 'POST') {
    if (rateLimited('login:' + req.socket.remoteAddress)) return fail(res, 429, 'Too many attempts. Try again later.');
    const b = await readBody(req);
    const email = clean(b.email, 200).toLowerCase();
    const row = await one(db, 'SELECT * FROM users WHERE email = ?', [email]);
    if (!row || !verifyPassword(String(b.password || ''), row.password_hash)) {
      return fail(res, 401, 'Email or password is incorrect.');
    }
    const session = token();
    await db.run('INSERT INTO sessions (token,user_id,expires_at,created_at) VALUES (?,?,?,?)',
      [session, row.id, now() + 30 * 24 * 3600 * 1000, now()]);
    setSession(res, session);
    return sendJson(res, 200, { user: publicUser(row) });
  }
  if (p === '/api/auth/logout' && method === 'POST') {
    const t = cookies(req).session;
    if (t) await db.run('DELETE FROM sessions WHERE token = ?', [t]);
    res.setHeader('Set-Cookie', 'session=; HttpOnly; Path=/; Max-Age=0');
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/auth/verify' && method === 'POST') {
    const b = await readBody(req);
    const row = await one(db, "SELECT * FROM auth_tokens WHERE token=? AND purpose='verify' AND expires_at>? AND used_at IS NULL",
      [clean(b.token, 200), now()]);
    if (!row) return fail(res, 400, 'Verification link is invalid or expired.');
    await db.run('UPDATE users SET email_verified=1 WHERE id=?', [row.user_id]);
    await db.run('UPDATE auth_tokens SET used_at=? WHERE token=?', [now(), row.token]);
    return sendJson(res, 200, { ok: true, message: 'Email verified. You can now sign in.' });
  }
  if (p === '/api/auth/forgot' && method === 'POST') {
    if (rateLimited('forgot:' + req.socket.remoteAddress)) return fail(res, 429, 'Too many attempts. Try again later.');
    const b = await readBody(req);
    const email = clean(b.email, 200).toLowerCase();
    const row = await one(db, 'SELECT * FROM users WHERE email = ?', [email]);
    let devLink;
    if (row) {
      const rt = await makeAuthToken(row.id, 'reset', 3600 * 1000);
      devLink = `${APP_URL}/#/reset?token=${rt}`;
      await sendEmail(email, 'Reset your Biomedical Job Portal password',
        `Reset your password: ${devLink}\n\nThis link works for 1 hour. If you did not ask for this, ignore this email.`);
    }
    // Same response either way, so emails cannot be probed.
    return sendJson(res, 200, { ok: true, message: 'If that email has an account, a reset link has been sent.', ...(IS_PROD ? {} : { dev_reset_link: devLink }) });
  }
  if (p === '/api/auth/reset' && method === 'POST') {
    const b = await readBody(req);
    if (String(b.password || '').length < 8) return fail(res, 400, 'Password must be at least 8 characters.');
    const row = await one(db, "SELECT * FROM auth_tokens WHERE token=? AND purpose='reset' AND expires_at>? AND used_at IS NULL",
      [clean(b.token, 200), now()]);
    if (!row) return fail(res, 400, 'Reset link is invalid or expired.');
    await db.run('UPDATE users SET password_hash=? WHERE id=?', [hashPassword(String(b.password)), row.user_id]);
    await db.run('UPDATE auth_tokens SET used_at=? WHERE token=?', [now(), row.token]);
    await db.run('DELETE FROM sessions WHERE user_id=?', [row.user_id]);
    return sendJson(res, 200, { ok: true, message: 'Password changed. Please sign in.' });
  }

  // ----- candidate profile -----
  if (p === '/api/profile' && method === 'GET') {
    if (!requireRole('candidate')) return;
    const profile = await ensureProfile(user.id);
    return sendJson(res, 200, { profile, ats: atsScore({ ...profile, email: user.email }) });
  }
  if (p === '/api/profile' && method === 'PUT') {
    if (!requireRole('candidate')) return;
    const b = await readBody(req);
    await ensureProfile(user.id);
    const fields = ['full_name', 'headline', 'phone', 'location', 'about', 'education',
      'experience', 'internships', 'skills', 'keywords'];
    const sets = fields.map(f => `${f}=?`).join(',');
    await db.run(`UPDATE profiles SET ${sets}, profile_public=?, share_with_employers=?, updated_at=? WHERE user_id=?`,
      [...fields.map(f => clean(b[f], f === 'about' || f === 'experience' ? 6000 : 2000)),
       b.profile_public ? 1 : 0, b.share_with_employers === false ? 0 : 1, now(), user.id]);
    const profile = await getProfile(user.id);
    return sendJson(res, 200, { profile, ats: atsScore({ ...profile, email: user.email }) });
  }
  if (p === '/api/profile/photo' && method === 'POST') {
    if (!requireRole('candidate')) return;
    const b = await readBody(req);
    const up = decodeUpload(b, IMAGE_MIMES, 2 * 1024 * 1024);
    await ensureProfile(user.id);
    const fileId = await saveFile(user.id, 'photo', up.filename, up.mime, up.buffer);
    await db.run('UPDATE profiles SET photo_file_id=?, updated_at=? WHERE user_id=?', [fileId, now(), user.id]);
    return sendJson(res, 200, { photo_file_id: fileId });
  }
  if (p === '/api/profile/resume' && method === 'POST') {
    if (!requireRole('candidate')) return;
    const b = await readBody(req);
    const up = decodeUpload(b, RESUME_MIMES, 5 * 1024 * 1024);
    await ensureProfile(user.id);
    const fileId = await saveFile(user.id, 'resume', up.filename, up.mime, up.buffer);
    // Extraction must never fail the upload: a malformed/compressed PDF still
    // saves, the user just fills details manually.
    let text = '', fields = null;
    try {
      text = String(extractResumeText(up.buffer, up.filename, up.mime) || '');
      fields = text ? parseResumeFields(text) : null;
    } catch (e) {
      console.error(`Resume extraction failed for ${up.filename}: ${e.message}`);
      text = ''; fields = null;
    }
    await db.run('UPDATE profiles SET resume_file_id=?, resume_name=?, resume_text=?, updated_at=? WHERE user_id=?',
      [fileId, up.filename, text.slice(0, 60000), now(), user.id]);
    return sendJson(res, 200, {
      resume_file_id: fileId, extracted: !!text, fields,
      message: text
        ? 'Resume read. Please review the filled details and save your profile.'
        : 'Resume saved, but text could not be read automatically (photo/scan resumes need manual entry or an OCR provider). Please fill your details below.',
    });
  }
  if (p === '/api/profile/ats-resume' && method === 'GET') {
    if (!requireRole('candidate')) return;
    const profile = await ensureProfile(user.id);
    if (url.searchParams.get('format') === 'text') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(buildAtsResume(profile, user.email));
    }
    const pdf = buildAtsResumePdf(profile, user.email);
    const safeName = (profile.full_name || 'resume').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'resume';
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Length': pdf.length,
      'Content-Disposition': `attachment; filename="${safeName}-ATS-Resume.pdf"`,
    });
    return res.end(pdf);
  }
  const candidateMatch = p.match(/^\/api\/candidates\/([0-9a-f-]{36})$/);
  if (candidateMatch && method === 'GET') {
    const targetId = candidateMatch[1];
    const profile = await getProfile(targetId);
    if (!profile) return fail(res, 404, 'Profile not found.');
    let allowed = user && (user.id === targetId || user.role === 'admin' || !!profile.profile_public);
    if (!allowed && user && user.role === 'employer' && profile.share_with_employers) {
      // Employer may view profiles of people who applied to their jobs.
      const rel = await one(db,
        `SELECT a.id FROM applications a JOIN jobs j ON j.id=a.job_id
         WHERE a.candidate_id=? AND j.employer_id=? LIMIT 1`, [targetId, user.id]);
      allowed = !!rel;
    }
    if (!allowed) return fail(res, 403, 'This profile is private.');
    const owner = await one(db, 'SELECT email FROM users WHERE id=?', [targetId]);
    const showContact = user && (user.id === targetId || user.role === 'employer' || user.role === 'admin');
    return sendJson(res, 200, {
      profile: { ...profile, resume_text: undefined, phone: showContact ? profile.phone : '',
        email: showContact ? owner?.email : '' },
    });
  }

  // ----- employer company -----
  if (p === '/api/company' && method === 'GET') {
    if (!requireRole('employer')) return;
    return sendJson(res, 200, { company: await ensureCompany(user.id) });
  }
  if (p === '/api/company' && method === 'PUT') {
    if (!requireRole('employer')) return;
    const b = await readBody(req);
    await ensureCompany(user.id);
    await db.run('UPDATE companies SET name=?,industry=?,location=?,country=?,website=?,about=?,updated_at=? WHERE user_id=?',
      [clean(b.name, 200), clean(b.industry, 200), clean(b.location, 200), clean(b.country, 100),
       clean(b.website, 500), clean(b.about, 4000), now(), user.id]);
    return sendJson(res, 200, { company: await one(db, 'SELECT * FROM companies WHERE user_id=?', [user.id]) });
  }
  if (p === '/api/companies' && method === 'GET') {
    const rows = await db.query(
      `SELECT c.*, (SELECT COUNT(*) FROM jobs j WHERE j.employer_id=c.user_id AND j.status='open') AS open_jobs
       FROM companies c WHERE c.name <> '' ORDER BY c.name`);
    return sendJson(res, 200, { companies: rows });
  }
  const companyMatch = p.match(/^\/api\/companies\/([0-9a-f-]{36})$/);
  if (companyMatch && method === 'GET') {
    const company = await one(db, 'SELECT * FROM companies WHERE user_id=?', [companyMatch[1]]);
    if (!company) return fail(res, 404, 'Company not found.');
    const jobs = await db.query("SELECT * FROM jobs WHERE employer_id=? AND status='open' ORDER BY posted_at DESC", [companyMatch[1]]);
    const profile = user && user.role === 'candidate' ? await getProfile(user.id) : null;
    return sendJson(res, 200, { company, jobs: jobs.map(j => jobView(j, profile)) });
  }

  // ----- files (access controlled) -----
  const fileMatch = p.match(/^\/api\/files\/([0-9a-f-]{36})$/);
  if (fileMatch && method === 'GET') {
    const file = await one(db, 'SELECT * FROM files WHERE id=?', [fileMatch[1]]);
    if (!file) return fail(res, 404, 'File not found.');
    let allowed = user && (user.id === file.owner_id || user.role === 'admin');
    if (!allowed && file.kind === 'photo') {
      const prof = await one(db, 'SELECT profile_public FROM profiles WHERE photo_file_id=?', [file.id]);
      allowed = !!prof?.profile_public;
    }
    if (!allowed && file.kind === 'logo') allowed = true;
    if (!allowed && user && user.role === 'employer') {
      const rel = await one(db,
        `SELECT a.id FROM applications a JOIN jobs j ON j.id=a.job_id
         WHERE a.candidate_id=? AND j.employer_id=? LIMIT 1`, [file.owner_id, user.id]);
      allowed = !!rel;
    }
    if (!allowed) return fail(res, 403, 'You do not have access to this file.');
    const buf = Buffer.from(file.data_base64, 'base64');
    res.writeHead(200, {
      'Content-Type': file.mime, 'Content-Length': buf.length,
      'Content-Disposition': `inline; filename="${file.filename.replace(/"/g, '')}"`,
      'Cache-Control': 'private, max-age=300',
    });
    return res.end(buf);
  }

  // ----- jobs -----
  if (p === '/api/stats' && method === 'GET') {
    return sendJson(res, 200, { stats: await jobStats() });
  }
  if (p === '/api/jobs' && method === 'GET') {
    const q = clean(url.searchParams.get('q'), 200).toLowerCase();
    const region = clean(url.searchParams.get('region'), 50);
    const country = clean(url.searchParams.get('country'), 100);
    const category = clean(url.searchParams.get('category'), 100);
    const type = clean(url.searchParams.get('type'), 50);
    const bucket = clean(url.searchParams.get('bucket'), 20); // today | previous | all
    const experience = clean(url.searchParams.get('experience'), 20); // fresher | 1-3 | 3-5 | 5+
    const location = clean(url.searchParams.get('location'), 150);
    const sort = clean(url.searchParams.get('sort'), 20);
    const limit = Math.min(2000, Math.max(1, parseInt(url.searchParams.get('limit'), 10) || 2000));
    const offset = Math.max(0, parseInt(url.searchParams.get('offset'), 10) || 0);
    let rows = await db.query("SELECT * FROM jobs WHERE status='open' ORDER BY posted_at DESC LIMIT 2000");
    const timeZone = clean(url.searchParams.get('tz'), 80) || 'UTC';
    const startOfToday = startOfDayEpochInTimeZone(timeZone);
    rows = rows.filter(j => {
      if (!j.employer_id && !isBiomedicalJob(j)) return false;
      if (j.deadline_at && Number(j.deadline_at) < now()) return false;
      if (region && region !== 'All' && j.region !== region) return false;
      if (country && country !== 'All' && j.country !== country) return false;
      if (location && location !== 'All' && !(j.location || '').toLowerCase().includes(location.toLowerCase())) return false;
      if (category && category !== 'All' && j.category !== category) return false;
      if (type && type !== 'All' && j.job_type !== type) return false;
      if (!experienceMatches(parseExperience(j), experience)) return false;
      if (bucket === 'today' && j.posted_at < startOfToday) return false;
      if (bucket === 'previous' && j.posted_at >= startOfToday) return false;
      if (q) {
        const hay = `${j.title} ${j.company} ${j.location} ${j.country} ${j.category} ${j.keywords} ${j.description}`.toLowerCase();
        if (!q.split(/\s+/).every(w => hay.includes(w))) return false;
      }
      return true;
    });
    // Hide exact duplicates (same title + company + location), keep newest.
    const seenJobs = new Set();
    rows = rows.filter(j => {
      const k = [j.title, j.company, j.location].map(v => String(v || '').trim().toLowerCase()).join('|');
      if (seenJobs.has(k)) return false;
      seenJobs.add(k); return true;
    });
    const profile = user && user.role === 'candidate' ? await getProfile(user.id) : null;
    let saved = new Set(), applied = new Set();
    if (user) {
      saved = new Set((await db.query('SELECT job_id FROM saved_jobs WHERE user_id=?', [user.id])).map(r => r.job_id));
      applied = new Set((await db.query('SELECT job_id FROM applications WHERE candidate_id=?', [user.id])).map(r => r.job_id));
    }
    let views = rows.map(j => jobView(j, profile, { saved: saved.has(j.id), applied: applied.has(j.id) }));
    if (sort === 'match') views.sort((a, b) => (b.match_percent ?? -1) - (a.match_percent ?? -1));
    else if (sort === 'deadline') views.sort((a, b) => (a.deadline_at ?? Infinity) - (b.deadline_at ?? Infinity));
    else if (!region || region === 'All') {
      // Default/newest: India first, Gulf second, worldwide after;
      // newest within each group (rows already posted_at DESC).
      views.sort((a, b) => regionRank(a.region) - regionRank(b.region)
        || (b.posted_at || 0) - (a.posted_at || 0));
    }
    const allOpen = await db.query("SELECT country, location, title, company FROM jobs WHERE status='open' AND is_sample=0");
    const seenAll = new Set();
    const countryCounts = new Map(); const locationCounts = new Map();
    for (const r of allOpen) {
      const k = [r.title, r.company, r.location].map(v => String(v || '').trim().toLowerCase()).join('|');
      if (seenAll.has(k)) continue;
      seenAll.add(k);
      const c = normalizeCountry(r.country);
      if (c) countryCounts.set(c, (countryCounts.get(c) || 0) + 1);
      if (country && country !== 'All' && c === country && r.location)
        locationCounts.set(r.location, (locationCounts.get(r.location) || 0) + 1);
    }
    const countries = [...countryCounts.entries()].map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const locations = [...locationCounts.entries()].map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 60);
    const lastScan = await one(db, 'SELECT * FROM scan_runs ORDER BY started_at DESC LIMIT 1');
    return sendJson(res, 200, { jobs: views.slice(offset, offset + limit), total: views.length, offset, countries, locations, last_scan: lastScan, stats: await jobStats() });
  }
  const jobMatch = p.match(/^\/api\/jobs\/([0-9a-f-]{36})$/);
  if (jobMatch && method === 'GET') {
    const job = await one(db, 'SELECT * FROM jobs WHERE id=?', [jobMatch[1]]);
    if (!job) return fail(res, 404, 'Job not found.');
    const profile = user && user.role === 'candidate' ? await getProfile(user.id) : null;
    let saved = false, applied = false;
    if (user) {
      saved = !!(await one(db, 'SELECT job_id FROM saved_jobs WHERE user_id=? AND job_id=?', [user.id, job.id]));
      applied = !!(await one(db, 'SELECT id FROM applications WHERE candidate_id=? AND job_id=?', [user.id, job.id]));
    }
    return sendJson(res, 200, { job: jobView(job, profile, { saved, applied }) });
  }
  if (p === '/api/jobs' && method === 'POST') {
    if (!requireRole('employer')) return;
    const b = await readBody(req);
    const company = await ensureCompany(user.id);
    const title = clean(b.title, 300);
    if (!title) return fail(res, 400, 'Job title is required.');
    const country = normalizeCountry(clean(b.country, 100) || company.country || '', clean(b.location, 200));
    const id = uid();
    const deadline = b.deadline_at ? Date.parse(b.deadline_at) || null : null;
    await db.run(
      `INSERT INTO jobs (id,employer_id,title,company,location,country,region,category,job_type,salary,qualification,description,keywords,source_name,source_url,external,is_sample,status,posted_at,deadline_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, user.id, title, clean(b.company, 200) || company.name || 'Employer',
       clean(b.location, 200), country, regionForCountry(country),
       normalizeCategory(clean(b.category, 100), title), clean(b.job_type, 50) || 'Full-time',
       clean(b.salary, 200), clean(b.qualification, 2000), clean(b.description, 8000),
       clean(b.keywords, 1000), 'Biomedical Job Portal', '', 0, 0, 'open', now(), deadline, now(), now()]);
    return sendJson(res, 201, { job: await one(db, 'SELECT * FROM jobs WHERE id=?', [id]) });
  }
  if (jobMatch && (method === 'PUT' || method === 'DELETE')) {
    if (!requireRole('employer')) return;
    const job = await one(db, 'SELECT * FROM jobs WHERE id=?', [jobMatch[1]]);
    if (!job) return fail(res, 404, 'Job not found.');
    if (job.employer_id !== user.id && user.role !== 'admin') return fail(res, 403, 'This is not your job posting.');
    if (method === 'DELETE') {
      await db.run("UPDATE jobs SET status='closed', updated_at=? WHERE id=?", [now(), job.id]);
      return sendJson(res, 200, { ok: true, message: 'Job closed.' });
    }
    const b = await readBody(req);
    const country = normalizeCountry(clean(b.country, 100) || job.country, clean(b.location, 200) || job.location);
    await db.run(
      `UPDATE jobs SET title=?,location=?,country=?,region=?,category=?,job_type=?,salary=?,qualification=?,description=?,keywords=?,deadline_at=?,updated_at=? WHERE id=?`,
      [clean(b.title, 300) || job.title, clean(b.location, 200), country, regionForCountry(country),
       normalizeCategory(clean(b.category, 100) || job.category, clean(b.title, 300) || job.title), clean(b.job_type, 50), clean(b.salary, 200),
       clean(b.qualification, 2000), clean(b.description, 8000), clean(b.keywords, 1000),
       b.deadline_at ? Date.parse(b.deadline_at) || null : job.deadline_at, now(), job.id]);
    return sendJson(res, 200, { job: await one(db, 'SELECT * FROM jobs WHERE id=?', [job.id]) });
  }
  if (p === '/api/my/jobs' && method === 'GET') {
    if (!requireRole('employer')) return;
    const rows = await db.query(
      `SELECT j.*, (SELECT COUNT(*) FROM applications a WHERE a.job_id=j.id) AS applicants
       FROM jobs j WHERE j.employer_id=? ORDER BY j.posted_at DESC`, [user.id]);
    return sendJson(res, 200, { jobs: rows });
  }

  // ----- saved jobs, applications, messages, alerts -----
  const saveMatch = p.match(/^\/api\/jobs\/([0-9a-f-]{36})\/save$/);
  if (saveMatch && method === 'POST') {
    if (!requireRole('candidate')) return;
    const existing = await one(db, 'SELECT * FROM saved_jobs WHERE user_id=? AND job_id=?', [user.id, saveMatch[1]]);
    if (existing) {
      await db.run('DELETE FROM saved_jobs WHERE user_id=? AND job_id=?', [user.id, saveMatch[1]]);
      return sendJson(res, 200, { saved: false });
    }
    await db.run('INSERT INTO saved_jobs (user_id,job_id,created_at) VALUES (?,?,?)', [user.id, saveMatch[1], now()]);
    return sendJson(res, 200, { saved: true });
  }
  const applyMatch = p.match(/^\/api\/jobs\/([0-9a-f-]{36})\/apply$/);
  if (applyMatch && method === 'POST') {
    if (!requireRole('candidate')) return;
    const job = await one(db, 'SELECT * FROM jobs WHERE id=?', [applyMatch[1]]);
    if (!job || job.status !== 'open') return fail(res, 404, 'This job is not open.');
    const b = await readBody(req);
    const profile = await ensureProfile(user.id);
    const snapshot = JSON.stringify({
      full_name: clean(b.full_name, 200) || profile.full_name,
      email: user.email, phone: clean(b.phone, 50) || profile.phone,
      headline: profile.headline, skills: profile.skills,
      resume_file_id: profile.resume_file_id, photo_file_id: profile.photo_file_id,
    });
    const existing = await one(db, 'SELECT * FROM applications WHERE job_id=? AND candidate_id=?', [job.id, user.id]);
    // Honest confirmation: employer_visible is true ONLY for jobs posted by
    // an employer on this portal. External jobs are tracking-only here;
    // receipt confirmation can only come from the original website.
    const confirmation = {
      external: !!job.external, source_name: job.source_name, source_url: job.source_url,
      employer_visible: !job.external && !!job.employer_id,
      job_title: job.title, company: job.company,
      message: job.external
        ? 'Saved in your Applied jobs. Final submission happens on the original website — employer confirmation comes from them, not this portal.'
        : 'Employer can now view your profile and resume on this portal.',
    };
    if (existing) return sendJson(res, 200, { application: existing, already_applied: true, ...confirmation });
    const id = uid();
    await db.run('INSERT INTO applications (id,job_id,candidate_id,status,cover_note,snapshot,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      [id, job.id, user.id, 'pending', clean(b.cover_note, 3000), snapshot, now(), now()]);
    // Email the employer who posted this job on the portal, so they see the
    // application in their inbox as well as in the portal. External jobs
    // have no portal employer; receipt there is on the original website.
    let employerEmailSent = false;
    if (!job.external && job.employer_id) {
      try {
        const employer = await one(db, 'SELECT email FROM users WHERE id=?', [job.employer_id]);
        if (employer?.email) {
          const snap = JSON.parse(snapshot);
          const mail = await sendEmail(employer.email,
            `New application: ${job.title} — ${snap.full_name || 'Candidate'}`,
            `A candidate just applied to your job on Biomedical Job Portal.\n\n` +
            `Job: ${job.title} at ${job.company}\n` +
            `Candidate: ${snap.full_name || ''}\n` +
            (snap.headline ? `Headline: ${snap.headline}\n` : '') +
            `Email: ${snap.email}\n` +
            (snap.phone ? `Phone: ${snap.phone}\n` : '') +
            (snap.skills ? `Skills: ${snap.skills}\n` : '') +
            (clean(b.cover_note, 3000) ? `\nCover note:\n${clean(b.cover_note, 3000)}\n` : '') +
            `\nView the full profile and resume in your employer dashboard:\n${APP_URL}/#/employer/applications\n`);
          employerEmailSent = !!mail.delivered;
        }
      } catch (e) { console.log(`[employer application email failed] job ${job.id}: ${e.message}`); }
    }
    // Confirmation email to the candidate with a track-your-application link.
    let candidateEmailSent = false;
    try {
      const snap = JSON.parse(snapshot);
      const mail = await sendEmail(user.email,
        job.external
          ? `Application saved: ${job.title} at ${job.company} — one more step`
          : `Your application is submitted: ${job.title} at ${job.company}`,
        `Hi ${snap.full_name || 'there'},\n\n` +
        (job.external
          ? `Your application for ${job.title} at ${job.company} is saved in your Applied jobs.\n` +
            `This job came from ${job.source_name || 'another website'}, so please also submit on the ` +
            `original website to finish applying:\n${job.source_url || ''}\n`
          : `Your application is submitted ✓\n\n${job.title} at ${job.company}\n` +
            `The employer can now view your profile and resume on Biomedical Job Portal.\n`) +
        `\nTrack your application here:\n${APP_URL}/#/dashboard\n\n` +
        `We will notify you when the employer replies or your status changes.\n`);
      candidateEmailSent = !!mail.delivered;
    } catch (e) { console.log(`[candidate application email failed] job ${job.id}: ${e.message}`); }
    return sendJson(res, 201, {
      application: await one(db, 'SELECT * FROM applications WHERE id=?', [id]),
      already_applied: false, employer_email_sent: employerEmailSent,
      candidate_email_sent: candidateEmailSent, ...confirmation,
    });
  }
  if (p === '/api/my/applications' && method === 'GET') {
    if (!requireRole('candidate')) return;
    const rows = await db.query(
      `SELECT a.*, j.title, j.company, j.location, j.country, j.source_name, j.source_url, j.external, j.deadline_at,
              (SELECT COUNT(*) FROM messages m WHERE m.application_id=a.id AND m.to_user_id=? AND m.read_at IS NULL) AS unread
       FROM applications a JOIN jobs j ON j.id=a.job_id
       WHERE a.candidate_id=? ORDER BY a.created_at DESC`, [user.id, user.id]);
    const counts = { total: rows.length, pending: 0, in_process: 0, replied: 0, shortlisted: 0, rejected: 0, hired: 0 };
    for (const r of rows) if (counts[r.status] !== undefined) counts[r.status]++;
    return sendJson(res, 200, { applications: rows, counts });
  }
  if (p === '/api/employer/applications' && method === 'GET') {
    if (!requireRole('employer')) return;
    const jobId = clean(url.searchParams.get('job_id'), 100);
    const rows = await db.query(
      `SELECT a.*, j.title, j.company, pr.full_name, pr.headline, pr.location AS candidate_location,
              pr.skills, pr.photo_file_id, u.email AS candidate_email
       FROM applications a JOIN jobs j ON j.id=a.job_id
       LEFT JOIN profiles pr ON pr.user_id=a.candidate_id
       JOIN users u ON u.id=a.candidate_id
       WHERE j.employer_id=? ${jobId ? 'AND a.job_id=?' : ''} ORDER BY a.created_at DESC`,
      jobId ? [user.id, jobId] : [user.id]);
    return sendJson(res, 200, { applications: rows });
  }
  const statusMatch = p.match(/^\/api\/applications\/([0-9a-f-]{36})\/status$/);
  if (statusMatch && method === 'PUT') {
    if (!requireRole('employer')) return;
    const b = await readBody(req);
    const allowed = ['pending', 'in_process', 'replied', 'shortlisted', 'rejected', 'hired'];
    if (!allowed.includes(b.status)) return fail(res, 400, 'Invalid status.');
    const app = await one(db,
      `SELECT a.*, j.title, j.company, u.email AS candidate_email
       FROM applications a JOIN jobs j ON j.id=a.job_id JOIN users u ON u.id=a.candidate_id
       WHERE a.id=? AND j.employer_id=?`,
      [statusMatch[1], user.id]);
    if (!app) return fail(res, 404, 'Application not found for your jobs.');
    await db.run('UPDATE applications SET status=?, updated_at=? WHERE id=?', [b.status, now(), app.id]);
    if (app.status !== b.status && app.candidate_email) {
      const label = { pending: 'Submitted', in_process: 'In process', replied: 'Employer replied',
        shortlisted: 'Shortlisted ✓', rejected: 'Not selected', hired: 'Hired 🎉' }[b.status] || b.status;
      try {
        await sendEmail(app.candidate_email,
          `Application update: ${label} — ${app.title} at ${app.company}`,
          `Your application status changed.\n\n${app.title} at ${app.company}\nNew status: ${label}\n\n` +
          `Track your application here:\n${APP_URL}/#/dashboard\n`);
      } catch (e) { console.log(`[status email failed] application ${app.id}: ${e.message}`); }
    }
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/messages' && method === 'GET') {
    if (!requireUser()) return;
    const rows = await db.query(
      `SELECT m.*, j.title AS job_title, j.company,
              CASE WHEN m.from_user_id=? THEN 'me' ELSE 'them' END AS direction
       FROM messages m LEFT JOIN applications a ON a.id=m.application_id
       LEFT JOIN jobs j ON j.id=a.job_id
       WHERE m.from_user_id=? OR m.to_user_id=? ORDER BY m.created_at DESC LIMIT 200`,
      [user.id, user.id, user.id]);
    await db.run('UPDATE messages SET read_at=? WHERE to_user_id=? AND read_at IS NULL', [now(), user.id]);
    return sendJson(res, 200, { messages: rows });
  }
  if (p === '/api/messages' && method === 'POST') {
    if (!requireUser()) return;
    const b = await readBody(req);
    const body = clean(b.body, 4000);
    if (!body) return fail(res, 400, 'Message is empty.');
    const app = await one(db,
      `SELECT a.*, j.employer_id FROM applications a JOIN jobs j ON j.id=a.job_id WHERE a.id=?`,
      [clean(b.application_id, 100)]);
    if (!app) return fail(res, 404, 'Application not found.');
    let toUserId;
    if (user.id === app.candidate_id) toUserId = app.employer_id;
    else if (user.id === app.employer_id) toUserId = app.candidate_id;
    else return fail(res, 403, 'You are not part of this application.');
    if (!toUserId) return fail(res, 400, 'This job came from an external source; message the employer on the original portal.');
    const id = uid();
    await db.run('INSERT INTO messages (id,application_id,from_user_id,to_user_id,body,created_at) VALUES (?,?,?,?,?,?)',
      [id, app.id, user.id, toUserId, body, now()]);
    if (user.role === 'employer') {
      await db.run("UPDATE applications SET status='replied', updated_at=? WHERE id=? AND status IN ('pending','in_process')", [now(), app.id]);
    }
    return sendJson(res, 201, { message: await one(db, 'SELECT * FROM messages WHERE id=?', [id]) });
  }
  if (p === '/api/alerts' && method === 'GET') {
    if (!requireUser()) return;
    return sendJson(res, 200, { alerts: await db.query('SELECT * FROM job_alerts WHERE user_id=? ORDER BY created_at DESC', [user.id]) });
  }
  if (p === '/api/alerts' && method === 'POST') {
    if (!requireUser()) return;
    const b = await readBody(req);
    const id = uid();
    await db.run('INSERT INTO job_alerts (id,user_id,keyword,region,country,category,frequency,created_at) VALUES (?,?,?,?,?,?,?,?)',
      [id, user.id, clean(b.keyword, 200), clean(b.region, 50), clean(b.country, 100),
       clean(b.category, 100), b.frequency === 'twice_daily' ? 'twice_daily' : 'daily', now()]);
    return sendJson(res, 201, { alert: await one(db, 'SELECT * FROM job_alerts WHERE id=?', [id]) });
  }
  const alertMatch = p.match(/^\/api\/alerts\/([0-9a-f-]{36})$/);
  if (alertMatch && method === 'DELETE') {
    if (!requireUser()) return;
    await db.run('DELETE FROM job_alerts WHERE id=? AND user_id=?', [alertMatch[1], user.id]);
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/notifications' && method === 'GET') {
    if (!requireUser()) return;
    const rows = await db.query(
      `SELECT n.*, j.title, j.company, j.location, j.country, j.region
       FROM notifications n JOIN jobs j ON j.id = n.job_id
       WHERE n.user_id=? ORDER BY n.created_at DESC LIMIT 50`, [user.id]);
    const unread = rows.filter(r => !r.read_at).length;
    return sendJson(res, 200, { notifications: rows, unread });
  }
  if (p === '/api/notifications/read' && method === 'POST') {
    if (!requireUser()) return;
    const b = await readBody(req).catch(() => ({}));
    if (b.id) {
      await db.run('UPDATE notifications SET read_at=? WHERE id=? AND user_id=? AND read_at IS NULL',
        [now(), clean(b.id, 100), user.id]);
    } else {
      await db.run('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL', [now(), user.id]);
    }
    return sendJson(res, 200, { ok: true });
  }

  // ----- scheduled scan + import (protected by CRON_SECRET) -----
  const cronOk = () => {
    const secret = process.env.CRON_SECRET || '';
    return secret && secret !== 'change-me-to-a-long-random-secret' &&
      (req.headers['x-cron-secret'] === secret || url.searchParams.get('secret') === secret);
  };
  if (p === '/api/admin/scan' && method === 'POST') {
    if (!cronOk() && !(user && user.role === 'admin')) return fail(res, 403, 'Invalid cron secret.');
    return sendJson(res, 200, await runScan());
  }
  if (p === '/api/admin/import-jobs' && method === 'POST') {
    if (!cronOk() && !(user && user.role === 'admin')) return fail(res, 403, 'Invalid cron secret.');
    const b = await readBody(req);
    const list = Array.isArray(b) ? b : (b.jobs || []);
    const r2 = await importJobs(list, clean(b.source_name, 200) || 'Imported');
    const alertResult = await notifyNewJobs(r2.jobs);
    return sendJson(res, 200, { received: list.length, added: r2.added, ...alertResult });
  }
  if (p === '/api/scan-status' && method === 'GET') {
    const last = await one(db, 'SELECT * FROM scan_runs ORDER BY started_at DESC LIMIT 1');
    return sendJson(res, 200, { last_scan: last, feeds_configured: (process.env.DISABLE_DEFAULT_FEEDS === '1' ? 0 : DEFAULT_FEEDS.length) + String(process.env.JOB_FEED_URLS || '').split(',').filter(s => s.trim()).length });
  }

  return fail(res, 404, 'Not found.');
}

// ---------------- static site + SEO files ----------------
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json' };

const sendHtml = (res, status, html) => {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'public, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
  });
  return res.end(html);
};


// App icon PNGs generated in code (purple rounded square + white pulse line).
import zlib from 'node:zlib';
function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = [];
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function appIconPng(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const pulse = [[0.15,0.55],[0.33,0.55],[0.41,0.30],[0.55,0.70],[0.64,0.55],[0.85,0.55]];
  const distToSeg = (x,y,x1,y1,x2,y2) => {
    const dx=x2-x1, dy=y2-y1; const t=Math.max(0,Math.min(1,((x-x1)*dx+(y-y1)*dy)/(dx*dx+dy*dy)));
    return Math.hypot(x-(x1+t*dx), y-(y1+t*dy));
  };
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      let d = 1;
      for (let i = 0; i < pulse.length - 1; i++)
        d = Math.min(d, distToSeg(u, v, ...pulse[i], ...pulse[i+1]));
      const white = d < 0.045;
      const o = row + 1 + x * 4;
      raw[o] = white ? 255 : 124; raw[o+1] = white ? 255 : 58;
      raw[o+2] = white ? 255 : 237; raw[o+3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137,80,78,71,13,10,26,10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
const iconCache = new Map();

// Honest live counts for the hero (open, non-sample jobs only).
async function jobStats() {
  const rows = await db.query(
    "SELECT region, COUNT(*) AS c, MAX(posted_at) AS latest FROM jobs WHERE status='open' AND is_sample=0 AND (deadline_at IS NULL OR deadline_at >= ?) GROUP BY region", [now()]);
  const stats = { india: 0, gulf: 0, worldwide: 0, total: 0, last_updated: null };
  for (const r of rows) {
    const c = Number(r.c) || 0;
    if (r.region === 'India') stats.india = c;
    else if (r.region === 'Gulf') stats.gulf = c;
    else stats.worldwide += c;
    stats.total += c;
    const latest = Number(r.latest) || 0;
    if (latest && (!stats.last_updated || latest > stats.last_updated)) stats.last_updated = latest;
  }
  const scan = await one(db, 'SELECT finished_at, started_at FROM scan_runs ORDER BY started_at DESC LIMIT 1').catch(() => null);
  if (scan) stats.last_scan = scan.finished_at || scan.started_at || null;
  return stats;
}

// Homepage HTML with crawlable fallback content (h1, description, latest
// job links) inside #app; the SPA replaces it as soon as it loads.
async function homepageHtml(req) {
  // Visitors can browse jobs without an account; login is only for
  // apply/profile/dashboard. Fallback stays generic for crawlers.
  const base = baseUrl(req);
  let html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  html = html.replace('</head>',
    `<link rel="canonical" href="${base}/">\n<meta property="og:url" content="${base}/">\n` +
    `<meta property="og:image" content="${base}/og-image.png">\n` +
    `<meta name="twitter:image" content="${base}/og-image.png">\n</head>`);
  const fallback = `<section class="hero">
    <h1>Biomedical Engineering Jobs in India, Gulf &amp; Worldwide</h1>
    <p>Browse biomedical engineer, clinical engineering, medical equipment and field
    service jobs. Create a free profile to see your resume match % and apply.</p>
    <p><a class="btn" href="/#/jobs">Browse latest jobs</a>
    <a class="btn secondary" href="/#/signup">Create free profile</a></p>
  </section>`;
  return html.replace('<p class="loading">Loading…</p>', fallback);
}

async function serveStatic(req, res, url) {
  const base = baseUrl(req);

  // Job/company/SEO pages are public so visitors and Google can browse;
  // account-only actions still require a session in the API.

  if (url.pathname === '/robots.txt') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
    return res.end(robotsTxt(base));
  }
  if (url.pathname === '/sitemap.xml') {
    const jobs = await db.query(
      "SELECT id, updated_at, posted_at FROM jobs WHERE status='open' AND is_sample=0 ORDER BY posted_at DESC LIMIT 20000");
    const companies = await db.query(
      "SELECT user_id, updated_at FROM companies WHERE name <> '' ORDER BY name LIMIT 1000");
    const newest = jobs[0]?.updated_at || jobs[0]?.posted_at;
    const entries = [
      { loc: `${base}/`, lastmod: newest, changefreq: 'daily', priority: '1.0' },
      { loc: `${base}/jobs`, lastmod: newest, changefreq: 'daily', priority: '0.9' },
      { loc: `${base}/companies`, changefreq: 'weekly', priority: '0.7' },
      ...LANDING_PAGES.map(l => ({
        loc: `${base}/${l.slug}`, lastmod: newest, changefreq: 'daily', priority: '0.85',
      })),
      ...jobs.map(j => ({
        loc: `${base}/jobs/${j.id}`, lastmod: j.updated_at || j.posted_at,
        changefreq: 'weekly', priority: '0.8',
      })),
      ...companies.map(c => ({
        loc: `${base}/companies/${c.user_id}`, lastmod: c.updated_at,
        changefreq: 'weekly', priority: '0.6',
      })),
    ];
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
    return res.end(sitemapXml(entries));
  }
  // Server-rendered crawlable pages (real URLs, no hash).
  const landing = LANDING_PAGES.find(l => url.pathname === `/${l.slug}` || url.pathname === `/${l.slug}/`);
  if (landing) {
    const all = await db.query(
      "SELECT * FROM jobs WHERE status='open' AND is_sample=0 ORDER BY posted_at DESC LIMIT 2000");
    const jobs = all.filter(j => landing.match(j))
      .sort((a, b) => regionRank(a.region) - regionRank(b.region) || (b.posted_at || 0) - (a.posted_at || 0))
      .slice(0, 100);
    return sendHtml(res, 200, renderLandingPage(landing, jobs, base));
  }
  if (url.pathname === '/jobs' || url.pathname === '/jobs/') {
    const jobs = await db.query(
      "SELECT * FROM jobs WHERE status='open' AND is_sample=0 ORDER BY posted_at DESC LIMIT 100");
    return sendHtml(res, 200, renderJobsIndex(jobs, base));
  }
  const jobPage = url.pathname.match(/^\/jobs\/([0-9a-f-]{36})\/?$/);
  if (jobPage) {
    const job = await one(db, 'SELECT * FROM jobs WHERE id=?', [jobPage[1]]);
    if (!job) return sendHtml(res, 404, renderNotFound(base, 'Job'));
    const related = await db.query(
      `SELECT * FROM jobs WHERE status='open' AND is_sample=0 AND id<>?
       ORDER BY (category=?) DESC, (country=?) DESC, posted_at DESC LIMIT 6`,
      [job.id, job.category || '', job.country || '']);
    return sendHtml(res, 200, renderJobPage(job, base, related));
  }
  if (url.pathname === '/companies' || url.pathname === '/companies/') {
    const companies = await db.query(
      `SELECT c.*, (SELECT COUNT(*) FROM jobs j WHERE j.employer_id=c.user_id AND j.status='open') AS open_jobs
       FROM companies c WHERE c.name <> '' ORDER BY c.name`);
    return sendHtml(res, 200, renderCompaniesIndex(companies, base));
  }
  const companyPage = url.pathname.match(/^\/companies\/([0-9a-f-]{36})\/?$/);
  if (companyPage) {
    const company = await one(db, 'SELECT * FROM companies WHERE user_id=?', [companyPage[1]]);
    if (!company || !company.name) return sendHtml(res, 404, renderNotFound(base, 'Company'));
    const jobs = await db.query(
      "SELECT * FROM jobs WHERE employer_id=? AND status='open' ORDER BY posted_at DESC LIMIT 100",
      [companyPage[1]]);
    return sendHtml(res, 200, renderCompanyPage(company, jobs, base));
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, {
      'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
    });
    return res.end(await homepageHtml(req));
  }
  const iconMatch = url.pathname.match(/^\/icon-(192|512)\.png$/);
  if (iconMatch) {
    const size = Number(iconMatch[1]);
    if (!iconCache.has(size)) iconCache.set(size, appIconPng(size));
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
    return res.end(iconCache.get(size));
  }
  const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\//, '');
  const filePath = path.join(ROOT, 'public', rel);
  if (!filePath.startsWith(path.join(ROOT, 'public')) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // SPA fallback (with crawlable homepage content)
    res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
    return res.end(await homepageHtml(req));
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
    'Cache-Control': rel === 'index.html' ? 'no-cache' : 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
  });
  return res.end(fs.readFileSync(filePath));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; " +
    "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'");
  if (IS_PROD) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  try {
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else await serveStatic(req, res, url);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) fail(res, e.status || 500, e.status ? e.message : 'Something went wrong. Please try again.');
  }
});
server.listen(PORT, () => {
  console.log(`Biomedical Job Portal running at http://localhost:${PORT} (database: ${db.kind})`);
});
