# Biomedical Job Portal — backend version

A real job-portal website for **biomedical engineering, clinical engineering,
medical equipment and field service jobs** in **India, Gulf countries and
worldwide** — with permanent server accounts, candidate profiles, employer
job posting, applications, messaging, resume match % and ATS tools.

It is designed to feel familiar like the big job platforms (search feed,
profile pages, easy apply, company pages, saved jobs, alerts, application
tracking, employer messaging) with original design and branding.

> **Why this version exists:** the public static page could not save accounts.
> Refreshing lost the resume and applications. In this backend version,
> accounts, profiles, resumes, jobs, applications and messages are stored in
> a **server database**. A candidate can register today, come back years
> later, sign in with email + password, and their profile is still there.
> Employers (hospitals, companies, clinics) post jobs and view the profiles
> of people who applied.

---

## What is inside

**Candidates**
- Sign up / sign in / register with email + password, email verification,
  password reset.
- Professional profile: photo, headline, about, education, experience,
  internships, skills, job keywords. Public/private switch, and a switch for
  sharing with employers you apply to.
- Resume upload (PDF, DOCX, TXT, or photo). Name, contact number, email,
  education, experience, internships and skills are filled automatically
  for you to review and save. (Photo/scan resumes are stored; automatic
  reading of photos needs an OCR provider — see "Known limits".)
- Job search with keyword, region (India / Gulf / Worldwide), country-wise,
  category and job-type filters; newest / best-match / deadline sorting.
- **Match % on top of every job card** (e.g. "70% matched"), estimated from
  your resume/profile keywords vs the job.
- Two apply options on separate pages:
  1. **Apply Link** — goes directly to the original external posting.
  2. **Detail Apply** — full-screen job detail first (post, company,
     qualification, description, salary, keywords, source, posting date,
     deadline), then **Apply Next** opens a separate page with your details
     pre-filled from your profile; submit records the application.
- Dashboard (25% profile sidebar + 75% main area): **Today's jobs /
  Previous jobs / Applied jobs** in three columns, applied / pending /
  in-process / replied counts, saved jobs, job alerts, messages.
- **Increase your resume ATS score** (last profile option): estimated ATS
  score with a checklist of what lowers it, and a generated ATS-friendly
  resume download built only from your real details, aiming 90+/95+ on the
  tool's checklist. It never invents experience or qualifications.

**Employers**
- Employer account + company/hospital profile page.
- Post, edit and close jobs. Applicants list per job.
- View applicant profiles and resumes (only for your own jobs).
- Update application status (pending → in process → replied → shortlisted /
  rejected / hired) and message candidates. Candidates see status + replies.

**Jobs data**
- Employer-posted jobs (apply inside the portal).
- External listings imported by the **twice-daily scan** from feeds you are
  allowed to read, with source name, original link, posting date and
  deadline shown. We do **not** scrape Indeed/Jobstreet/etc. against their
  terms — see "Job feeds" below.
- Clearly labelled **SAMPLE** jobs on first run so you can see how it works
  (turn off with `SEED_SAMPLE_JOBS=false`, delete them before real launch).

**SEO** — title/meta targeting "Biomedical Job Portal", Open Graph tags,
structured data, `robots.txt`, `sitemap.xml`. No one can guarantee a #1
Google ranking; good content, fresh jobs, backlinks and your own domain
help over time.

---

## Tech stack (and why)

| Part | Choice | Why |
|---|---|---|
| Server | Node.js (built-in HTTP, no framework) | Runs anywhere, no build step, easy to maintain |
| Database | Postgres in production (Supabase/Neon free tier), SQLite file locally | Permanent accounts independent of the web server's disk; local dev needs zero setup |
| Frontend | Plain HTML/CSS/JS single-page app | Fast on mobile, no build tools |
| Email | Resend API (free tier) | Verification + password-reset emails |
| Hosting | Render / Railway / Fly.io / any Docker host | Free tiers exist; `render.yaml` + `Dockerfile` included |
| Schedule | GitHub Actions cron (free) | Calls the scan endpoint twice a day |

Only one npm dependency (`pg`, the Postgres driver). Passwords are hashed
with scrypt; sessions are HttpOnly cookies; file downloads are
access-controlled (a resume is visible only to its owner and to employers
the candidate applied to; contact details are hidden on public profiles).

---

## Run it on your own computer (5 minutes)

You need [Node.js 22.5 or newer](https://nodejs.org).

```bash
cd biomedical-job-portal-backend
npm install
npm start
```

Open http://localhost:3000 — register as a candidate, upload a resume,
apply to a sample job. Register a second account as an employer (use a
different email / private window), post a job, and see the applicant.

Local data is saved in `data/portal.sqlite`. Email links (verify/reset) are
printed in the terminal because no email provider is configured locally.

Run the automated test (full candidate + employer flow + restart
persistence):

```bash
npm test
npm run check   # syntax check
```

---

## Put it online (step by step)

You will create **your own free accounts** — nobody else should hold your
passwords. Total cost to start: **₹0** on free tiers (limits below).

### 1. Database — Supabase (free)
1. Go to https://supabase.com → sign up → **New project**.
2. Choose a name and a strong database password. Save the password safely.
3. In the project: **Connect** (top bar) → copy the **connection string**
   (URI). Replace `[YOUR-PASSWORD]` with your database password.
   It looks like:
   `postgresql://postgres:YOUR_PASSWORD@db.abcdefgh.supabase.co:5432/postgres`
4. That whole string is your `DATABASE_URL`. The server creates all tables
   automatically on first start. (Schema reference: `db/schema.postgres.sql`.)

Free tier notes: 500 MB database, projects pause after ~1 week of no
activity on the free plan (open the Supabase dashboard to wake it). For a
serious launch, the paid tier (~US$25/month) removes pausing and adds
backups. Neon (https://neon.tech) is a similar free Postgres alternative.

### 2. Code hosting — GitHub (free)
1. Sign up at https://github.com, create a **private** repository.
2. Upload this whole folder to it (GitHub website: "uploading an existing
   file", or use git). Do **not** upload `.env` or `node_modules`.

### 3. Web hosting — Render (free)
1. Sign up at https://render.com with your GitHub account.
2. **New → Web Service** → connect your repository. Render reads
   `render.yaml`. (Or set manually: Build `npm install --omit=dev`,
   Start `npm start`.)
3. In **Environment**, set:
   - `DATABASE_URL` = your Supabase connection string
   - `APP_URL` = your Render URL, e.g. `https://biomedical-job-portal.onrender.com`
   - `CRON_SECRET` = a long random value (Render can generate it)
   - `NODE_ENV` = `production`
   - `SEED_SAMPLE_JOBS` = `true` for the first look, later `false`
4. Deploy. Open your Render URL and register.

Free tier notes: the service **sleeps after ~15 minutes** of no visits
(first visit then takes ~30–60 seconds to wake) and has **no permanent
disk** — that is exactly why the database must be Supabase, not a local
file. Paid tier (~US$7/month) removes sleeping.

Alternatives: Railway, Fly.io, or any small VPS with Docker
(`docker build -t portal . && docker run -p 3000:3000 --env-file .env portal`).

### 4. Email — Resend (free)
1. Sign up at https://resend.com, create an **API key**.
2. Set `RESEND_API_KEY` in Render. Set `EMAIL_FROM` to a sender on a domain
   you verify in Resend (the shared `onboarding@resend.dev` sender only
   delivers to your own email — fine for testing, not for real users).
3. Free tier: 3,000 emails/month, 100/day.

Without email configured, verification/reset links are only printed to the
server log — real users could not verify or reset. Configure email before
inviting users.

### 5. Twice-daily job scan — GitHub Actions (free)
The workflow `.github/workflows/job-scan.yml` already runs automatically at 8:00 AM and
12:00 noon India time (02:30 and 06:30 UTC). In your GitHub repo → **Settings → Secrets and variables
→ Actions**, add:
- `PORTAL_URL` = your site URL
- `CRON_SECRET` = the same value as on Render

Then set `JOB_FEED_URLS` on Render (see "Job feeds"). You can also trigger
a scan manually from the repo's **Actions** tab.

### 6. Your own domain (recommended, ~₹800–1,200/year)
Buy a domain (e.g. from Cloudflare Registrar / Namecheap / Hostinger),
then in Render: **Settings → Custom Domains**, and add the DNS records
Render shows you. Update `APP_URL` to your domain. A real domain helps
trust, email delivery and Google ranking.

---

## Job feeds — getting real listings honestly

The scan runs automatically twice a day (8:00 AM and 12:00 noon India time)
and reads **built-in verified public feeds** by default: medical-device
company career feeds via the Jobs Every Hour free API (Medtronic, GE
HealthCare, Abbott, Baxter, Danaher, Cleveland Clinic, Mayo Clinic and
more), Intuitive via the SmartRecruiters public API, Dev Global Jobs search
API — each job keeps its source name and original link, and
only biomedical-relevant titles are imported (India/Gulf jobs first).
`JOB_FEED_URLS` (comma-separated RSS/JSON) adds more feeds;
`DISABLE_DEFAULT_FEEDS=1` turns the built-ins off. Good extra sources:
- Hospital/company career pages that publish RSS/JSON feeds.
- Partner job APIs you have an agreement/key for.
- Your own employer-posted jobs (built in — no feed needed).

**Indeed, Jobstreet, Gulf portals etc.:** their terms generally do not
allow scraping or reposting without a partner agreement. Do not add
scrapers that bypass their restrictions. Options: apply for their
publisher/partner programmes, use official APIs where offered, or invite
employers to post directly on your portal. External listings imported from
allowed feeds always show the source name and link back to the original
posting; "Apply Link" sends the candidate there, and in-portal submit is
labelled as tracking — we never fake a submission into another portal.

You can also import listings manually:
```bash
curl -X POST "$APP_URL/api/admin/import-jobs" \
  -H "x-cron-secret: $CRON_SECRET" -H "Content-Type: application/json" \
  -d '{"source_name":"Example Feed","jobs":[{"title":"Biomedical Engineer","company":"City Hospital","country":"India","location":"Chennai","source_url":"https://example.org/job/1","keywords":"ventilator, calibration"}]}'
```

## Environment variables

See `.env.example` — every variable is explained there. Never commit `.env`
or share `DATABASE_URL` / API keys / `CRON_SECRET` with anyone.

## Project structure

```
server.mjs            API + auth + scan + static hosting
lib/db.mjs            Postgres/SQLite data layer + schema
lib/extract.mjs       Resume text extraction (PDF/DOCX/TXT) + field parsing
lib/match.mjs         Match % + ATS score + ATS resume builder
public/               Frontend (index.html, styles.css, app.js)
db/                   Schema SQL for reference/manual setup
test/                 Integration test (npm test)
.github/workflows/    Twice-daily scan schedule
render.yaml           Render hosting blueprint
Dockerfile            Container deploy anywhere
SETUP_CHECKLIST.md    Tick-box list for going live
```

## Known limits (honest list)

- **Photo/scan resume OCR** is not built in (needs a paid/free OCR API key).
  The file is stored; the user fills details manually. Hook: call an OCR
  provider in `/api/profile/resume` when `extracted` is false.
- **Email** needs Resend (or swap `sendEmail` in `server.mjs` for SMTP).
- **Job alerts** are saved preferences; sending alert emails on scan is a
  small addition once email is configured.
- **Admin/moderation UI** is minimal (close jobs, scan/import via secret).
  Before public launch add: employer verification, spam/fake-job review,
  report buttons, and an admin account role check on moderation actions.
- **Payments** (featured jobs, employer plans) are not included.
- **Scale:** this MVP comfortably serves a niche portal (thousands of
  users) on free/small tiers. Growing toward Indeed/LinkedIn level needs:
  paid always-on hosting + database backups, a CDN, search indexing
  (e.g. Meilisearch/Typesense), queue-based email/alerts, file storage
  (S3/Supabase Storage) instead of database blobs, rate limiting/WAF,
  monitoring, legal review (privacy/terms are placeholders), support and
  moderation staff, and — hardest of all — employers and candidates
  actually joining. The software is the easy part; the marketplace is not.
- Privacy/terms pages are **placeholders** — get them reviewed for your
  country/audience before launch.

## Security notes

- Passwords: scrypt-hashed, never stored or emailed in plain text.
- Sessions: random tokens, HttpOnly cookies, 30-day expiry, invalidated on
  password reset.
- Access rules enforced server-side on every request (not just hidden in
  the UI): candidates see their own data; employers see only applicants to
  their jobs; resumes/photos are access-controlled downloads.
- Upload validation: type allow-list + size limits (photo 2 MB, resume 5 MB).
- Keep `CRON_SECRET`, `DATABASE_URL` and API keys secret; rotate if leaked.
