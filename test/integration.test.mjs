// Integration test: boots the real server on a temp SQLite DB and drives
// the full flow — register (candidate + employer), resume extraction,
// profile save, job post, match %, apply, employer view/status/message,
// ATS, scan auth, and persistence across a server restart.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 3199;
const BASE = `http://localhost:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bjp-test-'));
let server;

function startServer() {
  server = spawn('node', ['server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), SQLITE_PATH: path.join(tmp, 'test.sqlite'),
      CRON_SECRET: 'test-secret-123', NODE_ENV: 'test', APP_URL: BASE , DISABLE_DEFAULT_FEEDS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start')), 15000);
    server.stdout.on('data', d => { if (String(d).includes('running at')) { clearTimeout(timer); resolve(); } });
    server.stderr.on('data', d => process.stderr.write(d));
  });
}
async function stopServer() {
  if (!server) return;
  server.kill('SIGTERM');
  await new Promise(r => server.on('exit', r));
  server = null;
}
function client() {
  let cookie = '';
  return async (pathName, opts = {}) => {
    const r = await fetch(BASE + pathName, {
      method: opts.method || 'GET',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(opts.headers || {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const setCookie = r.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data };
  };
}

before(startServer);
after(async () => { await stopServer(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('full candidate + employer flow with persistence', async () => {
  const cand = client(), emp = client(), anon = client();

  // health + seeded sample jobs labelled
  let r = await anon('/api/health');
  assert.equal(r.status, 200);
  r = await anon('/api/jobs');
  assert.ok(r.data.jobs.length >= 5, 'sample jobs seeded');
  assert.ok(r.data.jobs.every(j => j.is_sample), 'samples labelled');

  // register candidate + verify email via dev link
  r = await cand('/api/auth/register', { method: 'POST', body: {
    email: 'vinoth@example.com', password: 'password123', role: 'candidate', name: 'Vinoth Kumar' } });
  assert.equal(r.status, 201);
  const verifyToken = new URL(r.data.dev_verification_link.replace('/#/', '/')).searchParams.get('token');
  r = await cand('/api/auth/verify', { method: 'POST', body: { token: verifyToken } });
  assert.equal(r.status, 200);

  // resume upload (TXT) -> auto-extraction
  const resume = [
    'VINOTH KUMAR', 'Biomedical Engineer',
    'Chennai, India | +91 98765 43210 | vinoth@example.com',
    'Educational Qualification', 'BE Biomedical Engineering',
    'ABC College of Engineering, Anna University, Chennai (2018-2022)',
    'Work Experience', 'Biomedical Engineer, City Hospital, Chennai (2022 - Present)',
    'Maintained 150+ devices across 3 hospitals.',
    'Internship', 'Intern, MedTech Service Centre, 6 months',
    'Technical Skills', 'ventilator, patient monitor, calibration, preventive maintenance, ecg, infusion pump',
  ].join('\n');
  r = await cand('/api/profile/resume', { method: 'POST', body: {
    filename: 'resume.txt', mime: 'text/plain',
    dataBase64: Buffer.from(resume).toString('base64') } });
  assert.equal(r.status, 200);
  assert.equal(r.data.extracted, true);
  assert.equal(r.data.fields.full_name, 'Vinoth Kumar');
  assert.equal(r.data.fields.headline, 'Biomedical Engineer');
  assert.match(r.data.fields.education, /ABC College of Engineering/);
  assert.match(r.data.fields.experience, /City Hospital/);
  assert.match(r.data.fields.skills, /ventilator/);

  // save profile from extracted fields
  r = await cand('/api/profile', { method: 'PUT', body: {
    full_name: 'Vinoth Kumar', headline: 'Biomedical Engineer — Field Service',
    phone: '+91 98765 43210', location: 'Chennai, India',
    about: 'Biomedical engineer with 3 years of hospital equipment maintenance experience across ICU and operation theatre devices.',
    education: r.data?.education || 'BE Biomedical Engineering, Anna University, 2022',
    experience: 'Biomedical Engineer, City Hospital, 2022-2025. Maintained 150+ devices across 3 hospitals.',
    internships: 'Intern, MedTech Service Centre, 6 months',
    skills: 'ventilator, patient monitor, calibration, preventive maintenance, ecg, infusion pump, defibrillator, field service',
    keywords: 'biomedical, clinical engineering, hospital, gulf',
    profile_public: true, share_with_employers: true } });
  assert.equal(r.status, 200);
  assert.ok(r.data.ats.score >= 80, `ATS estimate should be high, got ${r.data.ats.score}`);

  // ATS resume download is a real PDF; text preview contains real details
  r = await cand('/api/profile/ats-resume');
  assert.equal(r.status, 200);
  assert.match(String(r.data).slice(0, 20), /%PDF-/);
  r = await cand('/api/profile/ats-resume?format=text');
  assert.match(r.data, /VINOTH KUMAR/);
  assert.match(r.data, /ventilator/);
  assert.ok(r.data.includes('WORK EXPERIENCE') && r.data.includes('EDUCATION'));

  // regression: malformed PDF + Android-style generic mime must not 500 —
  // file saves, extraction reports extracted:false
  const malformedPdf = Buffer.concat([
    Buffer.from('%PDF-1.7\n5 0 obj<</Type/ObjStm/Filter/FlateDecode>>stream\n'),
    Buffer.from([0x78, 0x9c, 0x00, 0xff, 0x13, 0x37, 0xde, 0xad, 0xbe, 0xef]),
    Buffer.from('\nendstream endobj\ntrailer<</Root 1 0 R>>\n%%EOF (truncated'),
  ]);
  r = await cand('/api/profile/resume', { method: 'POST', body: {
    filename: 'Copy of Vinoth_S.pdf', mime: 'application/octet-stream',
    dataBase64: malformedPdf.toString('base64') } });
  assert.equal(r.status, 200, `malformed PDF upload should not 500, got ${r.status}: ${JSON.stringify(r.data)}`);
  assert.equal(r.data.extracted, false);
  assert.ok(r.data.resume_file_id, 'malformed PDF still saved');
  assert.match(r.data.message, /Resume saved/);

  // filters: country + category + experience via API
  r = await anon('/api/jobs?country=India&category=Biomedical%20Engineer');
  assert.ok(r.data.jobs.length >= 1 && r.data.jobs.every(j => j.country === 'India'));
  assert.ok(r.data.jobs.every(j => 'experience_label' in j));
  r = await anon('/api/jobs?experience=5%2B');
  assert.ok(r.data.jobs.every(j => j.experience_min >= 5 || j.experience_max === null && j.experience_min >= 3));

  // match % present on job cards
  r = await cand('/api/jobs?region=India');
  assert.ok(r.data.jobs.length >= 1);
  assert.ok(r.data.jobs.some(j => typeof j.match_percent === 'number' && j.match_percent > 0),
    'match % computed');

  // employer registers, posts a job
  r = await emp('/api/auth/register', { method: 'POST', body: {
    email: 'hr@samplehospital.example', password: 'password123', role: 'employer', name: 'Sample Hospital' } });
  assert.equal(r.status, 201);
  await emp('/api/company', { method: 'PUT', body: {
    name: 'Sample Hospital', industry: 'Hospital', location: 'Dubai',
    country: 'United Arab Emirates', about: 'A sample hospital for testing.' } });
  r = await emp('/api/jobs', { method: 'POST', body: {
    title: 'Biomedical Engineer', location: 'Dubai', country: 'United Arab Emirates',
    category: 'Biomedical Engineer', job_type: 'Full-time', salary: 'AED 7,000/month',
    qualification: 'BE Biomedical Engineering',
    description: 'Maintain ventilators and patient monitors in ICU.',
    keywords: 'ventilator, patient monitor, calibration, icu' } });
  assert.equal(r.status, 201);
  const jobId = r.data.job.id;
  assert.equal(r.data.job.region, 'Gulf');

  // candidate applies (Detail Apply -> candidate details -> submit)
  r = await cand(`/api/jobs/${jobId}/apply`, { method: 'POST', body: { cover_note: 'I have 3 years ICU equipment experience.' } });
  assert.equal(r.status, 201);
  const appId = r.data.application.id;

  // employer sees applicant + profile, updates status, messages
  r = await emp('/api/employer/applications');
  assert.equal(r.data.applications.length, 1);
  assert.equal(r.data.applications[0].full_name, 'Vinoth Kumar');
  r = await emp(`/api/candidates/${r.data.applications[0].candidate_id}`);
  assert.equal(r.status, 200);
  assert.match(r.data.profile.skills, /ventilator/);
  r = await emp(`/api/applications/${appId}/status`, { method: 'PUT', body: { status: 'in_process' } });
  assert.equal(r.status, 200);
  r = await emp('/api/messages', { method: 'POST', body: { application_id: appId, body: 'Hello Vinoth, are you available for an interview?' } });
  assert.equal(r.status, 201);

  // candidate dashboard counts + message received
  r = await cand('/api/my/applications');
  assert.equal(r.data.counts.total, 1);
  assert.equal(r.data.counts.replied, 1);
  r = await cand('/api/messages');
  assert.match(r.data.messages[0].body, /interview/);

  // privacy: anonymous cannot read private profile data / resume file
  const profile = (await cand('/api/profile')).data.profile;
  r = await anon(`/api/files/${profile.resume_file_id}`);
  assert.equal(r.status, 403);

  // scan endpoint requires secret; defaults disabled in test, so no feeds run
  r = await anon('/api/admin/scan', { method: 'POST' });
  assert.equal(r.status, 403);
  r = await anon('/api/admin/scan', { method: 'POST', headers: { 'x-cron-secret': 'test-secret-123' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.added, 0);

  // import jobs (feed mechanism) with dedupe
  const feed = [{ title: 'Clinical Engineer', company: 'Feed Hospital', country: 'Qatar',
    location: 'Doha', source_url: 'https://example.org/jobs/1', keywords: 'clinical engineering, hospital' }];
  r = await anon('/api/admin/import-jobs', { method: 'POST', headers: { 'x-cron-secret': 'test-secret-123' }, body: { jobs: feed, source_name: 'Example Feed' } });
  assert.equal(r.data.added, 1);
  r = await anon('/api/admin/import-jobs', { method: 'POST', headers: { 'x-cron-secret': 'test-secret-123' }, body: { jobs: feed, source_name: 'Example Feed' } });
  assert.equal(r.data.added, 0, 'dedupe by source_url');

  // ---- persistence across restart: account + profile + application survive ----
  await stopServer();
  await startServer();
  const cand2 = client();
  r = await cand2('/api/auth/login', { method: 'POST', body: { email: 'vinoth@example.com', password: 'password123' } });
  assert.equal(r.status, 200, 'login after restart');
  r = await cand2('/api/profile');
  assert.equal(r.data.profile.full_name, 'Vinoth Kumar');
  assert.ok(r.data.profile.resume_file_id, 'resume still stored');
  r = await cand2('/api/my/applications');
  assert.equal(r.data.counts.total, 1, 'application still stored');
});
