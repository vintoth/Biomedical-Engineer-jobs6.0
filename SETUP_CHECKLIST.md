# Setup checklist for Vinoth

Tick each box. Full instructions are in README.md. **Create every account
yourself with your own email and password — do not share passwords or keys
with anyone, including in chat.**

## Try it on your computer first
- [ ] Install Node.js 22.5+ from https://nodejs.org
- [ ] `cd biomedical-job-portal-backend && npm install && npm start`
- [ ] Open http://localhost:3000 — register as candidate, upload resume,
      check match %, apply to a sample job
- [ ] Register as employer (different email), post a job, view the applicant,
      send a message, change status
- [ ] Run `npm test` — all tests pass

## Accounts to create (all free to start)
- [ ] GitHub — https://github.com (private repository, upload this folder,
      never upload `.env`)
- [ ] Supabase — https://supabase.com (new project → copy connection string
      = `DATABASE_URL`)
- [ ] Render — https://render.com (web service from your GitHub repo)
- [ ] Resend — https://resend.com (API key for verification/reset emails)

## Environment variables on Render
- [ ] `DATABASE_URL` = Supabase connection string (with your DB password)
- [ ] `APP_URL` = your site URL, e.g. https://biomedical-job-portal.onrender.com
- [ ] `CRON_SECRET` = long random value
- [ ] `NODE_ENV` = `production`
- [ ] `RESEND_API_KEY` = your Resend key
- [ ] `EMAIL_FROM` = sender on a domain verified in Resend
- [ ] `SEED_SAMPLE_JOBS` = `true` first, change to `false` + delete samples
      before real launch
- [ ] `JOB_FEED_URLS` = only feeds you are allowed to read (optional)

## Twice-daily job scan
- [ ] GitHub repo → Settings → Secrets → Actions: add `PORTAL_URL`
- [ ] Add `CRON_SECRET` (same value as Render)
- [ ] Actions tab → "Twice-daily job scan" → Run workflow once to test

## Before inviting real users
- [ ] Register, verify email arrives, reset password works
- [ ] Upload a real resume PDF — details fill correctly, match % shows
- [ ] Employer posts a job; candidate applies; employer sees profile,
      replies; candidate sees status + message
- [ ] Refresh / sign out / sign in — profile and applications still there
- [ ] Replace privacy + terms placeholder pages with reviewed text
- [ ] Decide how employers are verified (avoid fake job postings)
- [ ] Buy your own domain and connect it in Render (recommended)
- [ ] Update `APP_URL` to your domain
- [ ] Share your link — this is now the permanent-account website

## Costs
- Start: ₹0 (free tiers; site sleeps when idle, database may pause —
  see README "free tier notes")
- Comfortable small launch: roughly US$7–32/month (always-on hosting +
  database) + domain ~₹800–1,200/year
