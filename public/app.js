'use strict';
/* Biomedical Job Portal frontend — original design, familiar job-platform
   workflows (search feed, profile, easy apply, employer pages, messaging). */
const app = document.getElementById('app');
let me = null;          // signed-in user {id,email,role,email_verified}
let myProfile = null;   // candidate profile cache
let myCompany = null;
let unreadNotifications = 0;
let myAlertCount = 0;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (ms) => ms ? new Date(ms).toLocaleDateString('en-GB',
  { day: 'numeric', month: 'short', year: 'numeric' }) : 'Not stated';
const isToday = (ms) => { const d = new Date(ms), t = new Date();
  return d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() && d.getDate() === t.getDate(); };

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg; el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 3400);
}
async function api(path, opts = {}) {
  const r = await fetch(path, {
    method: opts.method || 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const error = new Error(data.error || `Request failed (${r.status})`);
    error.status = r.status;
    throw error;
  }
  return data;
}
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
const initials = (name, email) => (name || email || '?').trim().split(/\s+/)
  .map(w => w[0]).slice(0, 2).join('').toUpperCase();
function avatarHtml(photoId, name, email, cls = 'avatar') {
  if (photoId) return `<span class="${cls}"><img src="/api/files/${photoId}" alt=""></span>`;
  return `<span class="${cls}" aria-hidden="true">${esc(initials(name, email))}</span>`;
}
// Share links always point to the crawlable /jobs/<id> page, never a hash route.
function shareButtons(job) {
  const url = `${location.origin}/jobs/${job.id}`;
  const placeText = [job.location, job.country].filter(Boolean).join(', ');
  const text = `${job.title} at ${job.company}${placeText ? ' — ' + placeText : ''} | Biomedical Job Portal`;
  const wa = `https://wa.me/?text=${encodeURIComponent(text + '\n' + url)}`;
  const tg = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
  return `<span class="share-links">
    <a class="btn ghost small-btn" href="${esc(wa)}" target="_blank" rel="noopener noreferrer" title="Share on WhatsApp">WhatsApp</a>
    <a class="btn ghost small-btn" href="${esc(tg)}" target="_blank" rel="noopener noreferrer" title="Share on Telegram">Telegram</a>
    <button type="button" class="btn ghost small-btn" data-copy-link="${esc(url)}" title="Copy job link">Copy link</button>
  </span>`;
}
function bindShareButtons(root = app) {
  root.querySelectorAll('[data-copy-link]').forEach(btn => {
    if (btn.dataset.bound) return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(btn.dataset.copyLink); toast('Job link copied ✓'); }
      catch { toast(btn.dataset.copyLink); }
    });
  });
}
// Slow first load (free hosting wake-up): explain instead of looking broken.
function loadingHtml(text = 'Loading jobs…') {
  return `<p class="loading">${esc(text)}<span class="loading-hint" hidden><br>
    <span class="small muted">First load can take up to ~30 seconds while the server wakes up. Please wait…</span></span></p>`;
}
function armLoadingHint(root = app) {
  const hint = root.querySelector('.loading-hint');
  if (hint) setTimeout(() => { hint.hidden = false; }, 4000);
}
function matchBadge(job) {
  if (job.match_percent === null || job.match_percent === undefined) return '';
  const cls = job.match_percent >= 70 ? '' : job.match_percent >= 45 ? 'mid' : 'low';
  return `<span class="match-badge ${cls}" title="Estimated match with your resume/profile">${job.match_percent}% matched</span>`;
}
function jobCard(job) {
  return `<article class="card job-card">
    <div class="job-top">
      <div>
        ${job.is_sample ? '<span class="chip gold">SAMPLE</span>' : ''}
        <span class="chip">${esc(job.region)}</span>
        <span class="chip grey">${esc(job.category)}</span>
        <span class="chip grey" title="Experience required">Exp: ${esc(job.experience_label || 'Not stated')}</span>
        <h3><a href="#/job/${job.id}">${esc(job.title)}</a></h3>
        <div class="job-meta"><strong>${esc(job.company)}</strong> · ${esc(job.location)}${job.country ? ', ' + esc(job.country) : ''} · ${esc(job.job_type)}</div>
        ${job.salary ? `<div class="job-meta">💰 ${esc(job.salary)}</div>` : ''}
      </div>
      ${matchBadge(job)}
    </div>
    <p class="source-line">Source: <strong>${esc(job.source_name)}</strong> ·
      Posted: ${fmtDate(job.posted_at)}${isToday(job.posted_at) ? ' (today)' : ''} ·
      <span class="deadline">Deadline: ${fmtDate(job.deadline_at)}</span></p>
    ${job.description ? `<p class="job-desc">${esc(String(job.description).replace(/\s+/g, ' ').slice(0, 180))}${String(job.description).length > 180 ? '…' : ''}</p>` : ''}
    ${job.matched_skills?.length ? `<div class="matched-skills">${job.matched_skills.slice(0, 6).map(s => `<span class="chip green">${esc(s)}</span>`).join('')}</div>` : ''}
    <div class="job-actions">
      ${job.external && job.source_url
        ? `<a class="btn" href="${esc(job.source_url)}" target="_blank" rel="noopener noreferrer" data-apply-link="${job.id}" data-applied="${job.applied ? 1 : 0}">Apply Link ↗</a>`
        : `<a class="btn" href="#/job/${job.id}/apply">Apply</a>`}
      <a class="btn secondary" href="#/job/${job.id}">Detail Apply</a>
      ${me?.role === 'candidate' ? `<button class="btn ghost small-btn" data-save="${job.id}">${job.saved ? '♥ Saved' : '♡ Save'}</button>` : ''}
      ${job.applied ? '<span class="chip green">Applied ✓</span>' : ''}
    </div>
    <div class="job-share">${shareButtons(job)}</div>
  </article>`;
}
// Application status chip shown in Applied jobs. "pending" = submitted ✓
// (employer on this portal can view the profile; for external jobs it only
// means tracked here — labelled separately, never faked as received).
const STATUS_CHIP = {
  pending: ['Submitted ✓', 'green'], in_process: ['In process', ''],
  shortlisted: ['Shortlisted ✓', 'green'], replied: ['Replied 💬', 'green'],
  hired: ['Hired 🎉', 'green'], rejected: ['Rejected', 'gold'],
};
function statusChip(a) {
  const [label, cls] = STATUS_CHIP[a.status] || [String(a.status || '').replace('_', ' '), ''];
  return `<span class="chip ${cls}">${esc(label)}</span>`;
}

// Apply Link (external site): after the click, ask whether they actually
// submitted there; only a Yes records it as applied/tracked with a tick.
function bindApplyLinkConfirm(root = app) {
  root.querySelectorAll('[data-apply-link]').forEach(link => {
    if (link.dataset.bound) return;
    link.dataset.bound = '1';
    link.addEventListener('click', () => {
      if (me?.role !== 'candidate' || link.dataset.applied === '1') return;
      const jobId = link.dataset.applyLink;
      const host = link.closest('.job-actions') || link.parentElement;
      if (!host || host.querySelector('.apply-confirm')) return;
      const bar = document.createElement('div');
      bar.className = 'apply-confirm';
      bar.innerHTML = `<span>Did you submit on the original website?</span>
        <button type="button" class="btn small-btn" data-confirm-yes>Yes, track it ✓</button>
        <button type="button" class="btn ghost small-btn" data-confirm-no>Not yet</button>`;
      host.appendChild(bar);
      bar.querySelector('[data-confirm-no]').addEventListener('click', () => bar.remove());
      bar.querySelector('[data-confirm-yes]').addEventListener('click', async () => {
        try {
          await api(`/api/jobs/${jobId}/apply`, { method: 'POST', body: {} });
          link.dataset.applied = '1';
          bar.innerHTML = '<span class="chip green">Applied ✓</span> ' +
            '<span class="small muted">Tracked in your Applied jobs. Employer confirmation comes from the original website.</span>';
          toast('Application tracked ✓');
        } catch (e) { toast(e.message); }
      });
    });
  });
}
function bindSaveButtons(root = app) {
  root.querySelectorAll('[data-save]').forEach(btn => {
    if (btn.dataset.bound) return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', async () => {
      try {
        const r = await api(`/api/jobs/${btn.dataset.save}/save`, { method: 'POST' });
        btn.textContent = r.saved ? '♥ Saved' : '♡ Save';
        toast(r.saved ? 'Job saved.' : 'Removed from saved jobs.');
      } catch (e) { toast(e.message); }
    });
  });
  bindApplyLinkConfirm(root);
  bindShareButtons(root);
}

const PAGE_SIZE = 10;
function renderPaged(el, items, renderItem = jobCard, emptyHtml = '', pageSize = PAGE_SIZE) {
  if (!el) return;
  if (!items.length) { el.innerHTML = emptyHtml; return; }
  let shown = 0;
  el.innerHTML = '<div class="paged-items"></div>';
  const box = el.querySelector('.paged-items');
  const moreBtn = document.createElement('button');
  moreBtn.className = 'btn secondary block show-more-btn';
  moreBtn.type = 'button';
  const draw = () => {
    const next = items.slice(shown, shown + pageSize);
    box.insertAdjacentHTML('beforeend', next.map(renderItem).join(''));
    shown += next.length;
    bindSaveButtons(box);
    if (shown < items.length) {
      moreBtn.textContent = `Show more jobs (${items.length - shown} more)`;
      el.appendChild(moreBtn);
    } else moreBtn.remove();
  };
  moreBtn.addEventListener('click', draw);
  draw();
}

function pageButtons(el, page, totalPages, onPage) {
  if (!el || totalPages <= 1) { if (el) el.innerHTML = ''; return; }
  const nums = [];
  for (let i = 1; i <= totalPages; i++) {
    if (i === 1 || i === totalPages || Math.abs(i - page) <= 2) nums.push(i);
    else if (nums[nums.length - 1] !== '…') nums.push('…');
  }
  el.innerHTML = `<nav class="pagination" aria-label="Job pages">
    <button class="btn ghost small-btn" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>← Prev</button>
    ${nums.map(n => n === '…' ? '<span class="muted">…</span>'
      : `<button class="btn ${n === page ? '' : 'ghost'} small-btn" data-page="${n}" ${n === page ? 'aria-current="page"' : ''}>${n}</button>`).join('')}
    <button class="btn ghost small-btn" data-page="${page + 1}" ${page >= totalPages ? 'disabled' : ''}>Next →</button>
  </nav>`;
  el.querySelectorAll('button[data-page]').forEach(b => b.addEventListener('click', () => {
    const p = Number(b.dataset.page);
    if (p >= 1 && p <= totalPages && p !== page) onPage(p);
  }));
}
async function loadMe() {
  // Render the signed-in account only after the session check succeeds.
  // Render's free instance can briefly return a transient error while waking;
  // never mistake a temporary server/network failure for a signed-out user.
  let account;
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      account = await api('/api/me');
      lastError = null;
      break;
    } catch (err) {
      lastError = err;
      if (err.status === 401 || err.status === 403) {
        account = { user: null, is_admin: false };
        lastError = null;
        break;
      }
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 700 * (attempt + 1)));
    }
  }
  if (lastError) throw lastError;

  me = account.user || null;
  window.__isAdmin = !!account.is_admin;
  myProfile = null;
  myCompany = null;
  unreadNotifications = 0;
  myAlertCount = 0;

  if (me) {
    const tasks = [];
    if (me.role === 'candidate') tasks.push(api('/api/profile'));
    if (me.role === 'employer') tasks.push(api('/api/company'));
    tasks.push(api('/api/notifications'));
    if (me.role === 'candidate') tasks.push(api('/api/alerts'));

    const results = await Promise.allSettled(tasks);
    let i = 0;
    if (me.role === 'candidate') {
      const profile = results[i++];
      if (profile.status === 'fulfilled') myProfile = profile.value.profile || null;
    }
    if (me.role === 'employer') {
      const company = results[i++];
      if (company.status === 'fulfilled') myCompany = company.value.company || null;
    }
    const notifications = results[i++];
    if (notifications?.status === 'fulfilled') unreadNotifications = notifications.value.unread || 0;
    if (me.role === 'candidate') {
      const alerts = results[i++];
      if (alerts?.status === 'fulfilled') myAlertCount = (alerts.value.alerts || []).length;
    }
  }
  renderTopActions();
}
function renderTopActions() {
  const el = document.getElementById('topActions');
  if (!me) {
    el.innerHTML = `<a class="btn ghost small-btn" href="#/signin">Sign in</a>
                    <a class="btn small-btn" href="#/signup">Register</a>`;
    return;
  }
  const name = myProfile?.full_name || myCompany?.name || me.email;
  const photo = myProfile?.photo_file_id || myCompany?.logo_file_id;
  el.innerHTML = `
    ${window.__isAdmin ? '<a class="btn small-btn" href="#/admin">Admin report</a>' : ''}
    ${me.role === 'employer' ? '<a class="btn small-btn" href="#/post-job">Post a job</a>' : ''}
    <a class="btn ghost small-btn" href="#/notifications" title="Job alert notifications">🔔 Alerts${unreadNotifications ? ` (${unreadNotifications})` : ''}</a>
    <a href="#/${me.role === 'employer' ? 'employer' : 'profile'}" title="My profile">${avatarHtml(photo, name, me.email)}</a>
    <button class="btn ghost small-btn" id="logoutBtn">Sign out</button>`;
  document.getElementById('logoutBtn').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    me = null; myProfile = null; myCompany = null; renderTopActions();
    location.hash = '#/'; toast('Signed out.');
  });
}
function profileSidebar(counts) {
  if (!me) return `<aside class="sidebar"><section class="card profile-card">
    <div class="profile-cover"></div>
    <div class="profile-photo">?</div>
    <h2>Your profile</h2>
    <p class="headline">Sign in to see your resume match %, saved jobs and applications.</p>
    <a class="btn" href="#/signup">Create free account</a>
    <p class="small muted">Candidates and employers (hospitals, companies, clinics) can register.</p>
  </section></aside>`;
  if (me.role === 'employer') return `<aside class="sidebar"><section class="card profile-card">
    <div class="profile-cover"></div>
    <div class="profile-photo">${myCompany?.logo_file_id ? `<img src="/api/files/${myCompany.logo_file_id}" alt="">` : esc(initials(myCompany?.name, me.email))}</div>
    <h2>${esc(myCompany?.name || 'Your company')}</h2>
    <p class="headline">${esc(myCompany?.industry || 'Employer account')}</p>
    <p><a class="btn secondary small-btn" href="#/employer">Company & applicants</a></p>
    <p><a class="btn small-btn" href="#/post-job">Post a job</a></p>
  </section></aside>`;
  const p = myProfile || {};
  return `<aside class="sidebar"><section class="card profile-card">
    <div class="profile-cover"></div>
    <a href="#/profile" aria-label="Open my profile"><div class="profile-photo">${p.photo_file_id ? `<img src="/api/files/${p.photo_file_id}" alt="">` : esc(initials(p.full_name, me.email))}</div></a>
    <h2><a href="#/profile" style="color:inherit">${esc(p.full_name || 'Complete your profile')}</a></h2>
    <p class="headline">${esc(p.headline || 'Add a headline, e.g. Biomedical Engineer')}</p>
    ${counts ? `<div class="stat-row">
      <div><b>${counts.total}</b><span>Applied</span></div>
      <div><b>${counts.pending}</b><span>Pending</span></div>
      <div><b>${counts.replied}</b><span>Replied</span></div>
    </div>` : ''}
    <p style="margin-top:12px"><a class="btn secondary small-btn" href="#/profile">View / edit profile</a></p>
    ${onboardingChecklist(p)}
  </section>
</aside>`;
}

function onboardingChecklist(p) {
  const steps = [
    [!!p.photo_file_id, 'Add profile photo', '#/profile'],
    [!!p.resume_file_id, 'Upload resume (for match %)', '#/profile'],
    [myAlertCount > 0, 'Create a job alert', '#/dashboard'],
  ];
  const done = steps.filter(([ok]) => ok).length;
  const pct = Math.round(done / steps.length * 100);
  if (pct === 100) return '<p class="small muted">Profile complete ✓ — job alerts are on.</p>';
  return `<div class="onboarding">
    <p class="small"><strong>Profile ${pct}% complete</strong></p>
    <div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
    <ul class="checklist">${steps.map(([ok, label, href]) =>
      `<li>${ok ? '✅' : '⬜'} ${ok ? esc(label) : `<a href="${href}">${esc(label)}</a>`}</li>`).join('')}</ul>
  </div>`;
}

// ---------------- pages: home + job search ----------------
const CATEGORIES = ['Biomedical Engineer', 'Field Service', 'Medical Equipment', 'Clinical Support',
  'Research', 'Manufacturing & QA', 'Healthcare Technology'];
const EXPERIENCE_OPTIONS = [
  ['', 'All experience'], ['fresher', 'Fresher (0-1 years)'],
  ['1-3', '1-3 years'], ['3-5', '3-5 years'], ['5+', '5+ years'],
];
function experienceSelect(f = {}) {
  return `<select name="experience" aria-label="Experience">
      ${EXPERIENCE_OPTIONS.map(([v, label]) =>
        `<option value="${v}" ${f.experience === v ? 'selected' : ''}>${label}</option>`).join('')}
    </select>`;
}
// Prominent Country / Category / Experience filters for home + dashboard.
// Changing any select calls onChange(filters) immediately (no submit needed).
function savedFilters() {
  try { return JSON.parse(localStorage.getItem('jobFilters') || '{}'); } catch { return {}; }
}
function saveFilters(f) {
  try { localStorage.setItem('jobFilters', JSON.stringify(f || {})); } catch {}
}
function quickFilterBar(f = {}, countries = [], locations = []) {
  return `<form class="quick-filters" aria-label="Filter jobs">
    <div><label>🌍 Country</label>
      <select name="country" aria-label="Country">
        <option value="">All countries</option>
        ${countries.map(c => { const n = c.name || c; return `<option value="${esc(n)}" ${f.country === n ? 'selected' : ''}>${esc(n)}${c.count ? ` (${c.count})` : ''}</option>`; }).join('')}
      </select></div>
    <div><label>📍 Location</label>
      <select name="location" aria-label="Location" ${locations.length ? '' : 'disabled'}>
        <option value="">${f.country ? 'All locations' : 'Choose country first'}</option>
        ${locations.map(l => `<option value="${esc(l.name)}" ${f.location === l.name ? 'selected' : ''}>${esc(l.name)} (${l.count})</option>`).join('')}
      </select></div>
    <div><label>🩺 Category</label>
      <select name="category" aria-label="Category">
        <option value="">All categories</option>
        ${CATEGORIES.map(c => `<option ${f.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
      </select></div>
    <div><label>💼 Experience</label>${experienceSelect(f)}</div>
    <div><label>&nbsp;</label><button class="btn ghost small-btn" type="button" data-clear-filters>Clear filters</button></div>
  </form>`;
}
function bindQuickFilters(root, onChange) {
  const form = root.querySelector('.quick-filters');
  if (!form) return;
  form.addEventListener('submit', e => e.preventDefault());
  form.addEventListener('change', () => {
    const fd = new FormData(form);
    onChange(Object.fromEntries([...fd.entries()].filter(([, v]) => v)));
  });
  form.querySelector('[data-clear-filters]')?.addEventListener('click', () => onChange({}));
}
function filterBar(f = {}, countries = [], locations = []) {
  return `<form class="filters" id="filterForm" aria-label="Job filters">
    <input name="q" type="search" placeholder="Job title, skill, company…" value="${esc(f.q || '')}" aria-label="Search keywords">
    <select name="region" aria-label="Region">
      ${['All', 'India', 'Gulf', 'Worldwide'].map(r => `<option ${f.region === r ? 'selected' : ''}>${r}</option>`).join('')}
    </select>
    <select name="country" aria-label="Country">
      <option value="All">All countries</option>
      ${countries.map(c => { const n = c.name || c; return `<option value="${esc(n)}" ${f.country === n ? 'selected' : ''}>${esc(n)}${c.count ? ` (${c.count})` : ''}</option>`; }).join('')}
    </select>
    <select name="location" aria-label="Location">
      <option value="All">${f.country && f.country !== 'All' ? 'All locations' : 'Choose country first'}</option>
      ${locations.map(l => `<option value="${esc(l.name)}" ${f.location === l.name ? 'selected' : ''}>${esc(l.name)} (${l.count})</option>`).join('')}
    </select>
    <select name="category" aria-label="Category">
      <option value="All">All categories</option>
      ${CATEGORIES.map(c => `<option ${f.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
    </select>
    ${experienceSelect(f)}
    <select name="type" aria-label="Job type">
      ${['All', 'Full-time', 'Part-time', 'Contract', 'Internship'].map(t => `<option value="${t}" ${f.type === t ? 'selected' : ''}>${t === 'All' ? 'All types' : t}</option>`).join('')}
    </select>
    <select name="sort" aria-label="Sort">
      <option value="new" ${f.sort === 'new' ? 'selected' : ''}>Newest first</option>
      <option value="match" ${f.sort === 'match' ? 'selected' : ''}>Best match</option>
      <option value="deadline" ${f.sort === 'deadline' ? 'selected' : ''}>Deadline soon</option>
    </select>
    <button class="btn" type="submit">Search jobs</button>
  </form>`;
}
async function fetchJobs(f = {}) {
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v && v !== 'All'));
  if (f.bucket === 'today' || f.bucket === 'previous') {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    qs.set('tz', timeZone);
  }
  return api('/api/jobs?' + qs.toString());
}
async function pageHome() {
  app.innerHTML = `<section class="hero">
      <h1>Biomedical engineering jobs, in one place.</h1>
      <p>Clinical engineering, medical equipment and field service jobs in <strong>India</strong>,
      <strong>Gulf countries</strong> and <strong>worldwide</strong>. Create your profile once,
      see your resume match on every job, and track every application.</p>
      <form class="searchbar" id="heroSearch">
        <input name="q" type="search" placeholder="Biomedical Engineer, FSE, Technician…" aria-label="Job search">
        <input name="where" type="search" placeholder="City or country (Dubai, Chennai, India…)" aria-label="Location">
        <button class="btn" type="submit">Find jobs</button>
      </form>
      <p class="hero-counts" id="heroCounts"></p>
    </section>
    <div class="layout"><div id="side">${profileSidebar()}</div>
      <section><h2>Latest biomedical jobs</h2><div id="homeFilters"></div>
      <div id="jobList">${loadingHtml()}</div></section>
    </div>
    <section class="card employer-cta">
      <h2>For Employers — post a job free</h2>
      <p>Hospitals, clinics and medical device companies: post your biomedical
      vacancy free and see matched candidate profiles with resumes. Applications
      and replies happen right here on the portal.</p>
      <p><a class="btn" href="#/signup?role=employer">Register as an employer</a>
      <a class="btn secondary" href="/companies">See companies hiring</a></p>
    </section>`;
  document.getElementById('heroSearch').addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const q = [fd.get('q'), fd.get('where')].filter(Boolean).join(' ');
    location.hash = '#/jobs?q=' + encodeURIComponent(q);
  });
  armLoadingHint();
  const sort = me?.role === 'candidate' ? 'match' : 'new';
  const loadHomeJobs = async (f = savedFilters(), page = 1) => {
    saveFilters(f);
    let data;
    try {
      data = await fetchJobs({ sort, limit: 30, offset: (page - 1) * 30, ...f });
    } catch (err) {
      const list = document.getElementById('jobList');
      if (list) {
        list.innerHTML = `<section class="card"><h3>Jobs could not be loaded</h3>
          <p class="muted">${esc(err.message || 'Please check your connection and try again.')}</p>
          <button class="btn" type="button" id="retryHomeJobs">Try again</button></section>`;
        document.getElementById('retryHomeJobs')?.addEventListener('click', () => loadHomeJobs(f, page));
      }
      return;
    }
    const { jobs = [], total, countries = [], locations = [], last_scan, stats } = data || {};
    const hc = document.getElementById('heroCounts');
    if (hc && stats) {
      hc.innerHTML = `<strong>${stats.india}</strong> India · <strong>${stats.gulf}</strong> Gulf · ` +
        `<strong>${stats.total}</strong> jobs worldwide` +
        (stats.last_scan || stats.last_updated
          ? ` · updated ${fmtDate(stats.last_scan || stats.last_updated)} (scanned twice a day)` : '');
    }
    const box = document.getElementById('homeFilters');
    if (box) {
      box.innerHTML = quickFilterBar(f, countries, locations || []);
      bindQuickFilters(box, (nf) => { if (nf.country !== f.country) delete nf.location; loadHomeJobs(nf); });
    }
    const list = document.getElementById('jobList');
    if (!list) return;
    const totalJobs = total ?? jobs.length;
    const totalPages = Math.max(1, Math.ceil(totalJobs / 30));
    list.innerHTML =
      `<p class="small muted">${last_scan ? `Job sources last scanned: ${fmtDate(last_scan.finished_at || last_scan.started_at)} (scan runs twice a day). ` : ''}${totalJobs} job(s) · page ${page} of ${totalPages} · 30 jobs per page.</p>` +
      '<div id="latestJobs"></div><div id="homePages"></div>';
    renderPaged(document.getElementById('latestJobs'), jobs, jobCard,
      '<section class="card"><h3>No matching jobs</h3><p class="muted">Try another country, category or experience — or clear the filters to see all jobs.</p></section>', jobs.length || 30);
    pageButtons(document.getElementById('homePages'), page, totalPages, (p) => {
      loadHomeJobs(f, p);
      document.getElementById('jobList')?.scrollIntoView({ behavior: 'smooth' });
    });
  };
  await loadHomeJobs();
}
async function pageJobs(params) {
  const f = Object.fromEntries(params.entries());
  app.innerHTML = `<h1>Search biomedical jobs</h1><div id="filters"></div>
    <div class="layout"><div id="side">${profileSidebar()}</div>
    <section id="results">${loadingHtml('Searching…')}</section></div>`;
  armLoadingHint();
  const data = await fetchJobs(f);
  document.getElementById('filters').innerHTML = filterBar(f, data.countries, data.locations || []);
  document.getElementById('filterForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const qs = new URLSearchParams([...fd.entries()].filter(([, v]) => v && v !== 'All'));
    location.hash = '#/jobs?' + qs.toString();
  });
  const totalPages = Math.max(1, Math.ceil(data.jobs.length / 30));
  document.getElementById('results').innerHTML =
    `<p class="muted">${data.jobs.length} job(s) found · 30 jobs per page${me?.role === 'candidate' && myProfile?.resume_file_id ? ' · match % is an estimate from your resume/profile keywords' : ''}</p><div id="searchJobs"></div><div id="searchPages"></div>`;
  const drawSearch = (page) => {
    renderPaged(document.getElementById('searchJobs'), data.jobs.slice((page - 1) * 30, page * 30), jobCard,
      '<section class="card"><h3>No matching jobs</h3><p class="muted">Try a broader keyword, another country, or clear filters. Create a job alert on your dashboard to be notified.</p></section>', 30);
    pageButtons(document.getElementById('searchPages'), page, totalPages, (p) => {
      drawSearch(p);
      document.getElementById('results')?.scrollIntoView({ behavior: 'smooth' });
    });
  };
  drawSearch(1);
}

// ---------------- job detail (full screen) + apply next page ----------------
async function pageJobDetail(id) {
  const { job } = await api('/api/jobs/' + id);
  document.title = `${job.title} at ${job.company} — Biomedical Job Portal`;
  app.innerHTML = `<p><a href="#/jobs">← Back to jobs</a></p>
  <article class="card detail-hero">
    <div class="job-top"><div>
      ${job.is_sample ? '<span class="chip gold">SAMPLE LISTING</span>' : ''}
      <span class="chip">${esc(job.region)}</span> <span class="chip grey">${esc(job.category)}</span>
      <h1>${esc(job.title)}</h1>
      <p class="job-meta"><strong>${esc(job.company)}</strong> · ${esc(job.location)}${job.country ? ', ' + esc(job.country) : ''}</p>
    </div>${matchBadge(job)}</div>
    <dl class="kv">
      <dt>Source portal</dt><dd>${esc(job.source_name)}${job.external ? ' (external posting)' : ''}</dd>
      <dt>Posted date</dt><dd>${fmtDate(job.posted_at)}</dd>
      <dt>Application deadline</dt><dd class="deadline">${fmtDate(job.deadline_at)}</dd>
      <dt>Job type</dt><dd>${esc(job.job_type)}</dd>
      <dt>Experience</dt><dd>${esc(job.experience_label || 'Not stated')}</dd>
      ${job.salary ? `<dt>Salary</dt><dd>${esc(job.salary)}</dd>` : ''}
      ${job.qualification ? `<dt>Qualification</dt><dd>${esc(job.qualification)}</dd>` : ''}
      ${job.keywords ? `<dt>Keywords</dt><dd>${job.keywords.split(',').map(k => `<span class="chip">${esc(k.trim())}</span>`).join('')}</dd>` : ''}
      ${job.matched_skills?.length ? `<dt>Your matched skills</dt><dd>${job.matched_skills.map(s => `<span class="chip green">${esc(s)}</span>`).join('')}</dd>` : ''}
      ${job.missing_skills?.length ? `<dt>Skills to add</dt><dd>${job.missing_skills.map(s => `<span class="chip gold">${esc(s)}</span>`).join('')}</dd>` : ''}
    </dl>
    <h2>Job description</h2>
    <p style="white-space:pre-wrap">${esc(job.description || 'No description provided. Check the original posting.')}</p>
    <div class="job-actions">
      ${job.external && job.source_url
        ? `<a class="btn" href="${esc(job.source_url)}" target="_blank" rel="noopener noreferrer" data-apply-link="${job.id}" data-applied="${job.applied ? 1 : 0}">Apply Link — original site ↗</a>` : ''}
      <a class="btn ${job.external ? 'secondary' : ''}" href="#/job/${job.id}/apply">Apply Next →</a>
      ${me?.role === 'candidate' ? `<button class="btn ghost" data-save="${job.id}">${job.saved ? '♥ Saved' : '♡ Save job'}</button>` : ''}
    </div>
    <div class="job-share"><span class="small muted">Share this job:</span> ${shareButtons(job)}</div>
    ${job.external ? `<div class="notice">This job is from <strong>${esc(job.source_name)}</strong>.
      “Apply Next” records your application here for tracking and shows your details;
      final submission happens on the original site via Apply Link.</div>` : ''}
  </article>`;
  bindSaveButtons();
}
async function pageApply(id) {
  if (!me) { location.hash = '#/signin?next=' + encodeURIComponent('#/job/' + id + '/apply'); return; }
  if (me.role !== 'candidate') {
    app.innerHTML = '<section class="card"><h1>Candidate account needed</h1><p>Employer accounts cannot apply for jobs. Register as a candidate to apply.</p></section>';
    return;
  }
  const { job } = await api('/api/jobs/' + id);
  const p = myProfile || (await api('/api/profile')).profile;
  myProfile = p;
  app.innerHTML = `<p><a href="#/job/${job.id}">← Back to job detail</a></p>
  <section class="card">
    <h1>Your details</h1>
    <p class="muted">Applying for <strong>${esc(job.title)}</strong> at <strong>${esc(job.company)}</strong>
    ${job.match_percent !== null && job.match_percent !== undefined ? `· <span class="match-badge">${job.match_percent}% matched</span>` : ''}</p>
    <form id="applyForm">
      <div class="form-row">
        <div><label for="full_name">Full name</label><input id="full_name" name="full_name" value="${esc(p.full_name)}" required></div>
        <div><label for="phone">Contact number</label><input id="phone" name="phone" value="${esc(p.phone)}" required></div>
      </div>
      <label for="email">Email</label><input id="email" value="${esc(me.email)}" disabled>
      <label>Headline</label><input value="${esc(p.headline)}" disabled>
      <label>Skills / keywords</label><textarea disabled>${esc(p.skills)}</textarea>
      <label>Resume</label>
      <p>${p.resume_file_id ? `📄 ${esc(p.resume_name || 'Resume uploaded')} — <a href="/api/files/${p.resume_file_id}" target="_blank" rel="noopener">view</a>`
        : 'No resume uploaded yet. <a href="#/profile">Upload your resume</a> first for a stronger application.'}</p>
      <label for="cover_note">Cover note (optional)</label>
      <textarea id="cover_note" name="cover_note" placeholder="Why are you a good fit for this job?"></textarea>
      <p class="small muted">By submitting, you agree to share your profile and resume with this employer
      ${job.external ? 'for tracking here; you must also submit on the original site' : ''}.</p>
      <button class="btn" type="submit">Submit application</button>
      ${job.external && job.source_url ? `<a class="btn secondary" href="${esc(job.source_url)}" target="_blank" rel="noopener noreferrer" data-apply-link="${job.id}" data-applied="${job.applied ? 1 : 0}">Apply Link — original site ↗</a>` : ''}
    </form>
    <div id="applyResult"></div>
  </section>`;
  document.getElementById('applyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const r = await api(`/api/jobs/${job.id}/apply`, {
        method: 'POST',
        body: { full_name: fd.get('full_name'), phone: fd.get('phone'), cover_note: fd.get('cover_note') },
      });
      const appliedDate = fmtDate(r.application?.created_at || Date.now());
      app.innerHTML = `<section class="card success-screen">
        <div class="success-tick" aria-hidden="true">✓</div>
        <h1>${r.already_applied ? 'Already applied ✓'
          : r.external ? 'Saved ✓ — one more step'
          : 'Application submitted ✓'}</h1>
        <p><strong>${esc(r.job_title || job.title)}</strong> at <strong>${esc(r.company || job.company)}</strong></p>
        <p class="muted">Applied on ${appliedDate} · Status: ${statusChip(r.application || { status: 'pending' })}</p>
        <div class="${r.employer_visible ? 'success-box' : 'notice'}">
          ${r.employer_visible
            ? '✅ <strong>Employer can now view your profile</strong> and resume on this portal. ' +
              'If they reply, it will appear in your Messages and Applied jobs status.'
            : '📌 <strong>Not yet received by the employer.</strong> This job came from ' +
              `${esc(r.source_name || 'another website')}, so your details are only saved here for tracking. ` +
              'Tap the button below, submit on the original website, and their confirmation ' +
              'screen/email is the proof they received it.'}
        </div>
        <p>
          ${r.external && r.source_url ? `<a class="btn" href="${esc(r.source_url)}" target="_blank" rel="noopener noreferrer">Finish on ${esc(r.source_name)} ↗</a> ` : ''}
          <a class="btn ${r.external ? 'secondary' : ''}" href="#/dashboard">Go to my Applied jobs</a>
          <a class="btn ghost" href="#/jobs">Find more jobs</a>
        </p>
      </section>`;
      window.scrollTo(0, 0);
      toast('Application submitted ✓');
    } catch (err) { toast(err.message); }
  });
}

// ---------------- auth pages ----------------
function authShell(title, inner) {
  app.innerHTML = `<section class="card auth-wrap"><h1>${title}</h1>${inner}
    <p class="small muted">Your account and profile are saved on the server — sign in from any
    device, any time, and your details will be here.</p></section>`;
}
function pageSignIn(params) {
  authShell('Sign in', `<form id="authForm">
    <label for="email">Email ID</label><input id="email" name="email" type="email" required autocomplete="email">
    <label for="password">Password</label><input id="password" name="password" type="password" required autocomplete="current-password">
    <p><button class="btn block" type="submit">Sign in</button></p>
    <p class="small"><a href="#/forgot">Forgot password?</a> · New here? <a href="#/signup">Register / Sign up</a></p>
  </form>`);
  document.getElementById('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const r = await api('/api/auth/login', { method: 'POST', body: Object.fromEntries(fd) });
      me = r.user; await loadMe(); toast('Welcome back!');
      location.hash = params.get('next') || '#/dashboard';
    } catch (err) { toast(err.message); }
  });
}
function pageSignUp(params) {
  authShell('Create your account', `<form id="authForm">
    <label>I am a…</label>
    <div class="tabs" role="radiogroup" aria-label="Account type">
      <button type="button" class="tab active" data-role="candidate">Candidate (job seeker)</button>
      <button type="button" class="tab" data-role="employer">Employer (hospital / company)</button>
    </div>
    <label for="name" id="nameLabel">Full name</label><input id="name" name="name" required autocomplete="name">
    <label for="email">Email ID</label><input id="email" name="email" type="email" required autocomplete="email">
    <label for="password">Password (minimum 8 characters)</label>
    <input id="password" name="password" type="password" required minlength="8" autocomplete="new-password">
    <p><button class="btn block" type="submit">Sign up / Register</button></p>
    <p class="small">Already have an account? <a href="#/signin">Sign in</a></p>
  </form>`);
  let role = params?.get('role') === 'employer' ? 'employer' : 'candidate';
  if (role === 'employer') {
    app.querySelectorAll('[data-role]').forEach(b => b.classList.toggle('active', b.dataset.role === 'employer'));
    document.getElementById('nameLabel').textContent = 'Company / hospital name';
  }
  app.querySelectorAll('[data-role]').forEach(btn => btn.addEventListener('click', () => {
    role = btn.dataset.role;
    app.querySelectorAll('[data-role]').forEach(b => b.classList.toggle('active', b === btn));
    document.getElementById('nameLabel').textContent = role === 'employer' ? 'Company / hospital name' : 'Full name';
  }));
  document.getElementById('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const r = await api('/api/auth/register', { method: 'POST', body: { ...Object.fromEntries(fd), role } });
      me = r.user; await loadMe(); toast(r.message);
      location.hash = role === 'employer' ? '#/employer' : '#/profile';
    } catch (err) { toast(err.message); }
  });
}
function pageForgot() {
  authShell('Forgot password', `<form id="authForm">
    <label for="email">Email ID</label><input id="email" name="email" type="email" required>
    <p><button class="btn block" type="submit">Send reset link</button></p></form>`);
  document.getElementById('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const r = await api('/api/auth/forgot', { method: 'POST', body: Object.fromEntries(fd) });
    toast(r.message);
  });
}
async function pageReset(params) {
  authShell('Set a new password', `<form id="authForm">
    <label for="password">New password (minimum 8 characters)</label>
    <input id="password" name="password" type="password" required minlength="8" autocomplete="new-password">
    <p><button class="btn block" type="submit">Change password</button></p></form>`);
  document.getElementById('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const r = await api('/api/auth/reset', { method: 'POST', body: { token: params.get('token'), password: fd.get('password') } });
      toast(r.message); location.hash = '#/signin';
    } catch (err) { toast(err.message); }
  });
}
async function pageVerify(params) {
  app.innerHTML = '<section class="card auth-wrap"><h1>Verifying your email…</h1></section>';
  try {
    const r = await api('/api/auth/verify', { method: 'POST', body: { token: params.get('token') } });
    await loadMe();
    app.innerHTML = `<section class="card auth-wrap"><h1>Email verified ✓</h1>
      <p>${esc(r.message)}</p><p><a class="btn" href="#/dashboard">Go to dashboard</a></p></section>`;
  } catch (err) {
    app.innerHTML = `<section class="card auth-wrap"><h1>Verification failed</h1>
      <div class="error-box">${esc(err.message)}</div><p><a href="#/signin">Sign in</a></p></section>`;
  }
}

function renderAlertRows(items = []) {
  return items.length ? items.map(a => `<p class="small">${esc(a.keyword || "All jobs")} · ${esc(a.region || "All regions")} ${esc(a.country || "")}
    <button class="btn ghost small-btn" type="button" data-del-alert="${a.id}">Delete</button></p>`).join("")
    : '<p class="muted small">No alerts yet.</p>';
}

// ---------------- dashboard: 25% profile + 75% three columns ----------------
async function pageDashboard() {
  if (!me) { location.hash = '#/signin?next=' + encodeURIComponent('#/dashboard'); return; }
  if (me.role === 'employer') return pageEmployer();
  const [today, previous, mine, alerts] = await Promise.all([
    fetchJobs({ bucket: 'today', sort: 'match' }),
    fetchJobs({ bucket: 'previous', sort: 'match' }),
    api('/api/my/applications'),
    api('/api/alerts'),
  ]);
  const col = (key, title, inner) => `<section class="dash-col" data-dash-col="${key}"><h2>${title}</h2>${inner}</section>`;
  const appliedCard = (a) => `
    <article class="card">
      <div class="job-top"><h3 style="margin:0"><a href="#/job/${a.job_id}">${esc(a.title)}</a></h3>
      ${statusChip(a)}</div>
      <p class="job-meta">${esc(a.company)} · ${esc(a.location || '')} ${esc(a.country || '')}</p>
      ${a.external ? '<p><span class="chip gold">External — confirm on source site</span></p>' : ''}
      <p class="source-line">Applied ${fmtDate(a.created_at)} · Source: ${esc(a.source_name)} ·
      <span class="deadline">Deadline: ${fmtDate(a.deadline_at)}</span>
      ${a.unread ? ` · <strong>${a.unread} new message(s)</strong>` : ''}</p>
      <p><a class="btn secondary small-btn" href="#/messages">Messages</a>
      ${a.external && a.source_url ? `<a class="btn ghost small-btn" href="${esc(a.source_url)}" target="_blank" rel="noopener noreferrer">Original posting ↗</a>` : ''}</p>
    </article>`;
  app.innerHTML = `<h1>My dashboard</h1>
    ${me.email_verified ? '' : '<div class="notice">Please verify your email using the link we sent you.</div>'}
    <div class="layout">
      <div>${profileSidebar(mine.counts)}
        <section class="card blh-profile-card" aria-label="Biomedical Learning Hub Instagram profile">
          <div class="blh-profile-cover"></div>
          <img class="blh-profile-logo" src="/biomedical-learning-hub-logo.svg" alt="Biomedical Learning Hub logo">
          <div class="blh-profile-copy">
            <p class="blh-eyebrow">LEARN • GROW • SUCCEED</p>
            <h2>BIOMEDICAL LEARNING HUB</h2>
            <p class="blh-handle">@biomedicallearninghub</p>
            <p class="blh-bio">BUILDING SKILLED BIOMEDICAL ENGINEERS.<br>Practical Knowledge · Hospital Exposure<br>Medical Technology · Career Guidance.</p>
            <a class="blh-follow-btn" href="https://www.instagram.com/biomedicallearninghub/" target="_blank" rel="noopener noreferrer">View Instagram Profile ↗</a>
          </div>
        </section>
        <details class="card job-alerts">
          <summary><strong>Job alerts</strong><span id="alertCount" class="muted small"> ${alerts.alerts.length ? `(${alerts.alerts.length} saved)` : "(set once)"}</span></summary>
          <div class="job-alerts-content">
            <div id="alertList">${renderAlertRows(alerts.alerts)}</div>
            <form id="alertForm">
              <label for="alertKeyword">Keyword</label><input id="alertKeyword" name="keyword" placeholder="ventilator, field service…">
              <label for="alertRegion">Region</label>
              <select id="alertRegion" name="region"><option value="">All regions</option><option>India</option><option>Gulf</option><option>Worldwide</option></select>
              <p><button class="btn secondary small-btn" type="submit">Create alert</button></p>
            </form>
          </div>
        </details>
      </div>
      <div>
        <div id="dashFilters">${quickFilterBar({}, today.countries || [])}</div>
        <div class="dash-tabs" role="tablist" aria-label="Dashboard job lists">
          <button type="button" class="dash-tab active" data-dash-tab="today" role="tab" id="tabToday">Today's (${today.jobs.length})</button>
          <button type="button" class="dash-tab" data-dash-tab="previous" role="tab" id="tabPrevious">Previous (${previous.jobs.length})</button>
          <button type="button" class="dash-tab" data-dash-tab="applied" role="tab">Applied (${mine.counts.total})</button>
        </div>
        <div class="columns3 dash-columns">
          ${col('today', `<span id="headToday">Today's jobs (${today.jobs.length})</span>`, '<div id="dashToday"></div>')}
          ${col('previous', `<span id="headPrevious">Previous jobs (${previous.jobs.length})</span>`, '<div id="dashPrevious"></div>')}
          ${col('applied', `Applied jobs (${mine.counts.total})`, `<section class="card"><div class="stat-row">
              <div><b>${mine.counts.total}</b><span>Applied</span></div>
              <div><b>${mine.counts.pending}</b><span>Pending</span></div>
              <div><b>${mine.counts.in_process}</b><span>In process</span></div>
              <div><b>${mine.counts.replied}</b><span>Replied</span></div>
            </div></section><div id="dashApplied"></div>`)}
        </div>
      </div>
    </div>`;
  const renderDashJobs = (t, pr) => {
    document.getElementById('tabToday').textContent = `Today's (${t.length})`;
    document.getElementById('tabPrevious').textContent = `Previous (${pr.length})`;
    document.getElementById('headToday').textContent = `Today's jobs (${t.length})`;
    document.getElementById('headPrevious').textContent = `Previous jobs (${pr.length})`;
    renderPaged(document.getElementById('dashToday'), t, jobCard,
      '<section class="card"><p class="muted">No matching jobs posted today. Try clearing the country / category / experience filters.</p></section>');
    renderPaged(document.getElementById('dashPrevious'), pr, jobCard,
      '<section class="card"><p class="muted">No matching previous jobs. Try clearing the filters.</p></section>');
  };
  renderDashJobs(today.jobs, previous.jobs);
  bindQuickFilters(document.getElementById('dashFilters'), async (f) => {
    const [t, pr] = await Promise.all([
      fetchJobs({ bucket: 'today', sort: 'match', ...f }),
      fetchJobs({ bucket: 'previous', sort: 'match', ...f }),
    ]);
    renderDashJobs(t.jobs, pr.jobs);
  });
  renderPaged(document.getElementById('dashApplied'), mine.applications, appliedCard,
    '<section class="card"><p class="muted">No applications yet. Find a job and apply — it will appear here with its status.</p></section>');
  app.querySelectorAll('[data-dash-tab]').forEach(btn => btn.addEventListener('click', () => {
    app.querySelectorAll('[data-dash-tab]').forEach(b => b.classList.toggle('active', b === btn));
    app.querySelectorAll('[data-dash-col]').forEach(c =>
      c.classList.toggle('dash-active', c.dataset.dashCol === btn.dataset.dashTab));
  }));
  document.querySelector('[data-dash-col="today"]')?.classList.add('dash-active');
  const alertDetails = app.querySelector('.job-alerts');
  const refreshAlertList = (items) => {
    myAlertCount = items.length;
    document.getElementById('alertCount').textContent = items.length ? `(${items.length} saved)` : '(set once)';
    document.getElementById('alertList').innerHTML = renderAlertRows(items);
  };
  document.getElementById('alertForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      await api('/api/alerts', { method: 'POST', body: Object.fromEntries(new FormData(form)) });
      const updated = await api('/api/alerts');
      refreshAlertList(updated.alerts || []);
      form.reset();
      alertDetails.open = false;
      toast('Job alert created.');
    } catch (err) {
      toast(err.message || 'Could not create job alert.');
    } finally {
      submit.disabled = false;
    }
  });
  app.querySelector('#alertList').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-del-alert]');
    if (!btn) return;
    btn.disabled = true;
    try {
      await api('/api/alerts/' + btn.dataset.delAlert, { method: 'DELETE' });
      const updated = await api('/api/alerts');
      refreshAlertList(updated.alerts || []);
      toast('Job alert deleted.');
    } catch (err) {
      btn.disabled = false;
      toast(err.message || 'Could not delete job alert.');
    }
  });
}

// LinkedIn-familiar professional profile display (original design/branding).
// Shows exactly the details the candidate entered; empty sections are hidden.
function profileDisplay(p, opts = {}) {
  const section = (title, body) => body && String(body).trim()
    ? `<section class="card profile-section"><h2>${title}</h2>${body}</section>` : '';
  const text = (v) => `<p style="white-space:pre-wrap">${esc(v)}</p>`;
  const contact = [p.location, opts.email || p.email, opts.phone ?? p.phone]
    .filter(Boolean).map(esc).join(' · ');
  const skills = String(p.skills || '').split(',').map(x => x.trim()).filter(Boolean);
  return `<div class="profile-display">
    <section class="card profile-hero-card">
      <div class="profile-banner"></div>
      <div class="profile-hero-body">
        <div class="profile-photo-lg">${p.photo_file_id
          ? `<img src="/api/files/${p.photo_file_id}" alt="Profile photo">`
          : esc(initials(p.full_name, opts.email || p.email))}</div>
        <div class="profile-hero-text">
          <h1>${esc(p.full_name || 'Your name')}</h1>
          ${p.headline ? `<p class="profile-headline">${esc(p.headline)}</p>` : ''}
          ${contact ? `<p class="profile-contact">${contact}</p>` : ''}
        </div>
        ${opts.edit ? '<button class="btn secondary small-btn" id="editProfileBtn" type="button">✎ Edit profile</button>' : ''}
        ${opts.resume && p.resume_file_id
          ? `<a class="btn secondary small-btn" href="/api/files/${p.resume_file_id}" target="_blank" rel="noopener">View resume</a>` : ''}
      </div>
    </section>
    ${section('About', p.about ? text(p.about) : '')}
    ${section('Experience', p.experience ? text(p.experience) : '')}
    ${section('Education', p.education ? text(p.education) : '')}
    ${section('Internships & training', p.internships ? text(p.internships) : '')}
    ${section('Skills', skills.length
      ? `<p class="skill-chips">${skills.map(x => `<span class="chip">${esc(x)}</span>`).join('')}</p>` : '')}
  </div>`;
}

// ---------------- candidate profile + ATS ----------------
async function pageProfile() {
  if (!me) { location.hash = '#/signin?next=' + encodeURIComponent('#/profile'); return; }
  if (me.role !== 'candidate') { location.hash = '#/employer'; return; }
  const { profile: p, ats } = await api('/api/profile');
  myProfile = p;
  const field = (name, label, value, attrs = '') =>
    `<div><label for="${name}">${label}</label><input id="${name}" name="${name}" value="${esc(value)}" ${attrs}></div>`;
  const area = (name, label, value, hint = '') =>
    `<label for="${name}">${label}</label><textarea id="${name}" name="${name}" placeholder="${esc(hint)}">${esc(value)}</textarea>`;
  app.innerHTML = `<h1>My profile</h1>
  ${profileDisplay(p, { email: me.email, phone: p.phone, edit: true, resume: true })}
  <div id="profileEditArea" hidden>
    <section class="card">
      <h2>Photo & resume</h2>
      <div class="form-row">
        <div>
          <label for="photoInput">Profile photo</label>
          <input id="photoInput" type="file" accept="image/png,image/jpeg,image/webp">
          <p class="small muted">PNG/JPG/WebP, max 2 MB.</p>
        </div>
        <div>
          <label for="resumeInput">Resume (PDF, DOCX, TXT or photo)</label>
          <input id="resumeInput" type="file" accept=".pdf,.docx,.txt,image/png,image/jpeg,image/webp">
          <p class="small muted">${p.resume_file_id ? `Current: 📄 ${esc(p.resume_name)}` : 'Max 5 MB. Details are filled automatically for you to review.'}</p>
        </div>
      </div>
      <div id="uploadResult"></div>
    </section>
    <form id="profileForm" class="card"><h2 id="profileFormTitle">Edit details</h2>
      <div class="form-row">
        ${field('full_name', 'Full name', p.full_name, 'required')}
        ${field('headline', 'Headline', p.headline, 'placeholder="Biomedical Engineer — Field Service"')}
        ${field('phone', 'Contact number', p.phone)}
        ${field('location', 'Location', p.location, 'placeholder="Chennai, India"')}
      </div>
      ${area('about', 'About / professional summary', p.about, '3-4 lines about your experience and strengths')}
      ${area('education', 'Education', p.education, 'BE Biomedical Engineering, College name, 2022')}
      ${area('experience', 'Work experience', p.experience, 'Job title, company, dates, achievements with numbers')}
      ${area('internships', 'Internships & training', p.internships, 'Hospital/company internships and training')}
      ${area('skills', 'Skills (comma separated)', p.skills, 'ventilator, patient monitor, calibration…')}
      ${area('keywords', 'Job keywords (comma separated)', p.keywords, 'field service, clinical engineering, gulf…')}
      <label><input type="checkbox" name="profile_public" style="width:auto" ${p.profile_public ? 'checked' : ''}>
        Make my profile public (anyone can view, without contact details)</label>
      <label><input type="checkbox" name="share_with_employers" style="width:auto" ${p.share_with_employers ? 'checked' : ''}>
        Allow employers I apply to to view my full profile and resume</label>
      <p><button class="btn" type="submit">Save profile</button></p>
      <p class="small muted">Saved on the server — your profile stays here when you sign in again, from any device.</p>
    </form>
    <section class="card" id="atsCard">
      <h2>Increase your resume ATS score</h2>
      <div style="display:flex;gap:18px;align-items:center;flex-wrap:wrap">
        <div><div class="ats-score">${ats.score}<span style="font-size:20px;color:var(--muted)">/100</span></div>
        <div class="small muted">Estimated score (our checklist)</div></div>
        <div style="flex:1;min-width:220px"><div class="progress"><div style="width:${ats.score}%"></div></div>
        <p class="small muted">Aim for 90+. Every employer's ATS is different, so this is an estimate, not a guarantee.</p></div>
      </div>
      <ul class="checklist">
        ${ats.items.map(i => `<li><span class="${i.ok ? 'ok' : 'no'}">${i.ok ? '✓' : '✗'}</span>
          <span><strong>${esc(i.label)}</strong> (${i.points}/${i.max})${i.ok ? '' : `<br><span class="muted small">${esc(i.tip)}</span>`}</span></li>`).join('')}
      </ul>
      <p><button class="btn" id="atsGenerate">Generate ATS-friendly resume</button>
         <a class="btn secondary" href="/api/profile/ats-resume">Download ATS resume (PDF)</a></p>
      <div id="atsPreview"></div>
    </section>
  </div>`;

  document.getElementById('editProfileBtn')?.addEventListener('click', () => {
    const area = document.getElementById('profileEditArea');
    if (area) area.hidden = false;
    area?.scrollIntoView({ behavior: 'smooth' });
    document.getElementById('full_name')?.focus({ preventScroll: true });
  });
  document.getElementById('photoInput').addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    try {
      await api('/api/profile/photo', { method: 'POST', body: {
        filename: file.name, mime: file.type, dataBase64: await fileToBase64(file) } });
      toast('Photo saved.'); await loadMe(); pageProfile();
    } catch (err) { toast(err.message); }
  });
  document.getElementById('resumeInput').addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    const box = document.getElementById('uploadResult');
    if (file.size > 5 * 1024 * 1024) {
      box.innerHTML = '<div class="error-box">Resume file is too large (max 5 MB). Please choose a smaller PDF.</div>';
      return;
    }
    box.innerHTML = '<p class="muted">Reading your resume…</p>';
    try {
      const r = await api('/api/profile/resume', { method: 'POST', body: {
        filename: file.name, mime: file.type || '', dataBase64: await fileToBase64(file) } });
      if (r.fields) {
        // Fill every extracted field (education, experience, headline, ...)
        // so the user reviews the resume values before saving. Nothing is
        // saved until they tap Save profile.
        const form = document.getElementById('profileForm');
        let filled = 0;
        for (const [k, v] of Object.entries(r.fields)) {
          if (v && form.elements[k]) { form.elements[k].value = v; filled++; }
        }
        if (filled) toast(`Resume details filled (${filled} fields) — please review and save.`);
      }
      box.innerHTML = `<div class="${r.extracted ? 'success-box' : 'notice'}">${esc(r.message)}</div>`;
    } catch (err) { box.innerHTML = `<div class="error-box">${esc(err.message)}</div>`; }
  });
  document.getElementById('profileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = Object.fromEntries(fd);
    body.profile_public = !!fd.get('profile_public');
    body.share_with_employers = !!fd.get('share_with_employers');
    try {
      const r = await api('/api/profile', { method: 'PUT', body });
      myProfile = r.profile; renderTopActions(); toast('Profile saved.');
      pageProfile();
    } catch (err) { toast(err.message); }
  });
  document.getElementById('atsGenerate').addEventListener('click', async () => {
    const text = await (await fetch('/api/profile/ats-resume?format=text')).text();
    document.getElementById('atsPreview').innerHTML =
      `<h3>Your ATS-friendly resume (from your real details only)</h3><pre class="resume">${esc(text)}</pre>
       <p class="small muted">Review it, then download and use it for applications. Nothing was invented — add missing details in your profile above to raise the score.</p>`;
  });
}

// ---------------- employer pages ----------------
async function pageEmployer() {
  if (!me) { location.hash = '#/signin?next=' + encodeURIComponent('#/employer'); return; }
  if (me.role !== 'employer') { location.hash = '#/dashboard'; return; }
  const [{ company }, mine, apps] = await Promise.all([
    api('/api/company'), api('/api/my/jobs'), api('/api/employer/applications')]);
  myCompany = company;
  app.innerHTML = `<h1>Employer dashboard</h1>
  <div class="layout"><div>${profileSidebar()}</div><div>
    <form id="companyForm" class="card"><h2>Company / hospital profile</h2>
      <div class="form-row">
        <div><label for="cname">Name</label><input id="cname" name="name" value="${esc(company.name)}" required></div>
        <div><label for="cindustry">Industry</label><input id="cindustry" name="industry" value="${esc(company.industry)}" placeholder="Hospital / Medical devices / Clinic"></div>
        <div><label for="clocation">Location</label><input id="clocation" name="location" value="${esc(company.location)}"></div>
        <div><label for="ccountry">Country</label><input id="ccountry" name="country" value="${esc(company.country)}"></div>
      </div>
      <label for="cwebsite">Website</label><input id="cwebsite" name="website" value="${esc(company.website)}">
      <label for="cabout">About</label><textarea id="cabout" name="about">${esc(company.about)}</textarea>
      <p><button class="btn" type="submit">Save company profile</button>
         <a class="btn secondary" href="#/post-job">Post a job</a></p>
    </form>
    <section class="card"><h2>My job postings (${mine.jobs.length})</h2>
      ${mine.jobs.length ? `<table><thead><tr><th>Job</th><th>Posted</th><th>Deadline</th><th>Applicants</th><th>Status</th><th></th></tr></thead>
        <tbody>${mine.jobs.map(j => `<tr>
          <td><a href="#/job/${j.id}">${esc(j.title)}</a><br><span class="muted small">${esc(j.location)}, ${esc(j.country)}</span></td>
          <td>${fmtDate(j.posted_at)}</td><td>${fmtDate(j.deadline_at)}</td>
          <td><strong>${j.applicants}</strong></td><td>${esc(j.status)}</td>
          <td>${j.status === 'open' ? `<button class="btn danger small-btn" data-close-job="${j.id}">Close</button>` : ''}</td>
        </tr>`).join('')}</tbody></table>`
      : '<p class="muted">No jobs posted yet.</p>'}
    </section>
    <section class="card"><h2>Applicants (${apps.applications.length})</h2>
      ${apps.applications.length ? apps.applications.map(a => `
        <article class="card" style="box-shadow:none">
          <div class="job-top">
            <div style="display:flex;gap:12px;align-items:center">${avatarHtml(a.photo_file_id, a.full_name, a.candidate_email)}
              <div><strong><a href="#/candidate/${a.candidate_id}">${esc(a.full_name || a.candidate_email)}</a></strong>
              <div class="muted small">${esc(a.headline || '')} · ${esc(a.candidate_location || '')}</div>
              <div class="small">Applied for <strong>${esc(a.title)}</strong> on ${fmtDate(a.created_at)}</div></div>
            </div>
            <span class="chip">${esc(a.status.replace('_', ' '))}</span>
          </div>
          ${a.skills ? `<p>${a.skills.split(',').slice(0, 8).map(s => `<span class="chip">${esc(s.trim())}</span>`).join('')}</p>` : ''}
          ${a.cover_note ? `<p class="small">“${esc(a.cover_note)}”</p>` : ''}
          <div class="filters">
            <select data-status-for="${a.id}" aria-label="Application status">
              ${['pending', 'in_process', 'replied', 'shortlisted', 'rejected', 'hired']
                .map(s => `<option value="${s}" ${a.status === s ? 'selected' : ''}>${s.replace('_', ' ')}</option>`).join('')}
            </select>
            <input data-msg-for="${a.id}" placeholder="Message this candidate…" aria-label="Message">
            <button class="btn small-btn" data-send-msg="${a.id}">Send message</button>
          </div>
        </article>`).join('')
      : '<p class="muted">No applicants yet. When candidates apply to your jobs, their profiles appear here.</p>'}
    </section>
  </div></div>`;
  document.getElementById('companyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await api('/api/company', { method: 'PUT', body: Object.fromEntries(new FormData(e.target)) });
    myCompany = r.company; renderTopActions(); toast('Company profile saved.');
  });
  app.querySelectorAll('[data-close-job]').forEach(btn => btn.addEventListener('click', async () => {
    await api('/api/jobs/' + btn.dataset.closeJob, { method: 'DELETE' }); toast('Job closed.'); pageEmployer();
  }));
  app.querySelectorAll('[data-status-for]').forEach(sel => sel.addEventListener('change', async () => {
    await api(`/api/applications/${sel.dataset.statusFor}/status`, { method: 'PUT', body: { status: sel.value } });
    toast('Status updated. The candidate can see it on their dashboard.');
  }));
  app.querySelectorAll('[data-send-msg]').forEach(btn => btn.addEventListener('click', async () => {
    const input = app.querySelector(`[data-msg-for="${btn.dataset.sendMsg}"]`);
    if (!input.value.trim()) return toast('Write a message first.');
    await api('/api/messages', { method: 'POST', body: { application_id: btn.dataset.sendMsg, body: input.value } });
    input.value = ''; toast('Message sent.');
  }));
}
async function pagePostJob() {
  if (!me) { location.hash = '#/signin?next=' + encodeURIComponent('#/post-job'); return; }
  if (me.role !== 'employer') {
    app.innerHTML = '<section class="card"><h1>Employer account needed</h1><p>Register as an employer (hospital/company/clinic) to post jobs.</p></section>';
    return;
  }
  app.innerHTML = `<section class="card" style="max-width:760px;margin:auto"><h1>Post a job</h1>
  <form id="jobForm">
    <label for="title">Job title *</label><input id="title" name="title" required placeholder="Biomedical Engineer">
    <div class="form-row">
      <div><label for="location">Location (city)</label><input id="location" name="location" placeholder="Dubai"></div>
      <div><label for="country">Country</label><input id="country" name="country" placeholder="United Arab Emirates" value="${esc(myCompany?.country || '')}"></div>
      <div><label for="category">Category</label><select id="category" name="category">${CATEGORIES.map(c => `<option>${esc(c)}</option>`).join('')}</select></div>
      <div><label for="job_type">Job type</label><select id="job_type" name="job_type"><option>Full-time</option><option>Part-time</option><option>Contract</option><option>Internship</option></select></div>
      <div><label for="salary">Salary</label><input id="salary" name="salary" placeholder="AED 6,000–9,000/month"></div>
      <div><label for="deadline_at">Application deadline</label><input id="deadline_at" name="deadline_at" type="date"></div>
    </div>
    <label for="qualification">Qualification</label><input id="qualification" name="qualification" placeholder="BE Biomedical Engineering, 2+ years experience">
    <label for="keywords">Keywords (comma separated)</label><input id="keywords" name="keywords" placeholder="ventilator, patient monitor, calibration">
    <label for="description">Job description</label><textarea id="description" name="description" style="min-height:150px"></textarea>
    <p><button class="btn" type="submit">Publish job</button></p>
  </form></section>`;
  document.getElementById('jobForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api('/api/jobs', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
      toast('Job published.'); location.hash = '#/job/' + r.job.id;
    } catch (err) { toast(err.message); }
  });
}
async function pageCandidate(id) {
  try {
    const { profile: p } = await api('/api/candidates/' + id);
    app.innerHTML = profileDisplay(p, { resume: true });
  } catch (err) {
    app.innerHTML = `<section class="card"><h1>Profile unavailable</h1><p>${esc(err.message)}</p></section>`;
  }
}
async function pageCompanies() {
  const { companies } = await api('/api/companies');
  app.innerHTML = `<h1>Companies & hospitals</h1>
    ${companies.length ? `<div class="grid2">${companies.map(c => `
      <article class="card"><h3><a href="#/company/${c.user_id}">${esc(c.name)}</a></h3>
      <p class="muted">${esc(c.industry || '')} · ${esc(c.location || '')} ${esc(c.country || '')}</p>
      <p><span class="chip green">${c.open_jobs} open job(s)</span></p>
      <p class="small">${esc((c.about || '').slice(0, 220))}</p></article>`).join('')}</div>`
    : '<section class="card"><p class="muted">No employer profiles yet. Hospitals and companies can register and post jobs.</p></section>'}`;
}
async function pageCompany(id) {
  const { company: c, jobs } = await api('/api/companies/' + id);
  app.innerHTML = `<section class="card detail-hero"><h1>${esc(c.name)}</h1>
    <p class="muted">${esc(c.industry || '')} · ${esc(c.location || '')} ${esc(c.country || '')}
    ${c.website ? `· <a href="${esc(c.website)}" target="_blank" rel="noopener noreferrer">${esc(c.website)}</a>` : ''}</p>
    <p style="white-space:pre-wrap">${esc(c.about || '')}</p></section>
    <h2>Open jobs at ${esc(c.name)}</h2>
    <div id="companyJobs"></div>`;
  renderPaged(document.getElementById('companyJobs'), jobs, jobCard,
    '<section class="card"><p class="muted">No open jobs right now.</p></section>');
  bindSaveButtons();
}
async function pageMessages() {
  if (!me) { location.hash = '#/signin?next=' + encodeURIComponent('#/messages'); return; }
  const { messages } = await api('/api/messages');
  app.innerHTML = `<h1>Messages</h1>
    ${messages.length ? messages.map(m => `<div class="msg ${m.direction}">
      <p style="margin:0">${esc(m.body)}</p>
      <p class="small muted" style="margin:4px 0 0">${m.direction === 'me' ? 'You' : 'Them'} ·
      ${new Date(m.created_at).toLocaleString()} ${m.job_title ? `· ${esc(m.job_title)} at ${esc(m.company || '')}` : ''}</p>
    </div>`).join('')
    : '<section class="card"><p class="muted">No messages yet. Employer replies to your applications will appear here.</p></section>'}
    <p class="small muted">Reply from your ${me.role === 'employer' ? '<a href="#/employer">applicants list</a>' : '<a href="#/dashboard">dashboard</a>'}.</p>`;
}
function pageStatic(kind) {
  const contact = '<a href="mailto:vinothvinoth34474@gmail.com">vinothvinoth34474@gmail.com</a>';
  if (kind === 'privacy') {
    app.innerHTML = `<section class="card legal"><h1>Privacy policy</h1>
    <p class="muted small">Last updated: 20 December 2026</p>
    <h2>What we collect</h2>
    <p>When you register we store your email address and a securely hashed password
    (never the password itself). Candidates may add a profile: name, photo, headline,
    phone, location, education, experience, internships, skills and an uploaded resume.
    Employers add company details and job postings. We also store your saved jobs,
    applications, messages, job alerts and notifications so the portal works when you
    sign in again.</p>
    <h2>How it is used</h2>
    <p>Your profile and resume are used to show your estimated match percentage for jobs,
    send job-alert notifications and emails, and — when you apply to a job posted on this
    portal — to let that employer view your profile and resume and reply to you. If you
    turn off “share with employers” in your profile settings, employers cannot view your
    profile except where needed to process an application you sent.</p>
    <h2>External job listings</h2>
    <p>Many listings are collected from allowed external sources and show their source.
    Applying to those jobs is completed on the original website; we only save your
    application here for your own tracking and do not send your details to that external
    site.</p>
    <h2>Cookies and sessions</h2>
    <p>We use one essential session cookie to keep you signed in. We do not sell your
    personal data, and we do not use your data for third-party advertising.</p>
    <h2>Email</h2>
    <p>We send account verification, password reset, application confirmation, employer
    reply/status and job-alert emails to the address you registered with.</p>
    <h2>Your choices and deletion</h2>
    <p>You can edit your profile at any time. To delete your account and personal data,
    or to ask any privacy question, email ${contact} from your registered address and we
    will delete your account, profile, resume and applications.</p>
    <h2>Contact</h2><p>${contact}</p></section>`;
  } else if (kind === 'terms') {
    app.innerHTML = `<section class="card legal"><h1>Terms of use</h1>
    <p class="muted small">Last updated: 20 December 2026</p>
    <h2>Using the portal</h2>
    <p>Biomedical Job Portal helps biomedical engineers and related professionals find
    jobs in India, Gulf countries and worldwide, and helps employers post vacancies and
    review applicants. Accounts are free for candidates and employers.</p>
    <h2>Job listings</h2>
    <p>Listings come from employers posting directly here and from allowed external
    sources, which are named on each listing. External listings belong to their original
    posters; details such as salary and deadlines can change, so always verify on the
    original posting before applying. We do not guarantee that any listing is still open
    or that applying will lead to a job. Sample listings, if shown, are labelled SAMPLE.</p>
    <h2>Your responsibilities</h2>
    <p>Provide accurate profile, resume and company information. Do not post false jobs,
    false profiles, spam, or content that breaks the law. Employers must only use
    candidate details for genuine recruitment for the job applied to.</p>
    <h2>Match percentage and ATS score</h2>
    <p>Match percentages and ATS scores are estimates from keyword overlap to help you
    prioritise applications. They are not a guarantee of shortlisting, and every
    employer’s screening system is different.</p>
    <h2>Availability</h2>
    <p>The portal is provided as-is. We may update features, remove listings or accounts
    that break these terms, and the service may occasionally be unavailable for
    maintenance or hosting reasons.</p>
    <h2>Contact</h2><p>Questions about these terms: ${contact}</p></section>`;
  } else {
    app.innerHTML = `<section class="card legal"><h1>About Biomedical Job Portal</h1>
    <p>Biomedical Job Portal is built for biomedical engineers, clinical engineers,
    medical equipment technicians and field service engineers — especially job seekers
    in India looking at opportunities in India, Gulf countries (UAE, Saudi Arabia,
    Qatar, Kuwait, Oman, Bahrain) and worldwide, where the right postings are often
    hard to find in one place.</p>
    <h2>What you can do here</h2>
    <p>Create a free permanent profile, upload your resume once, see an estimated match
    percentage on every job, improve your resume with the ATS score tool, apply, track
    every application, and get notified when new matching jobs arrive. Employers can
    post jobs free and review matched candidate profiles.</p>
    <h2>Where jobs come from</h2>
    <p>Job sources are scanned twice a day (8 AM and 12 noon IST). We only collect
    listings from sources that allow it — employer and company career feeds and public
    job APIs — and every external listing names its source and links to the original
    posting. We do not scrape websites against their terms. Employers can also post
    jobs directly on this portal; for those, applications, employer replies and status
    updates happen here.</p>
    <h2>Contact</h2>
    <p>Questions, corrections, or a job you would like listed: ${contact}</p>
    <p><a class="btn" href="#/jobs">Browse jobs</a>
    <a class="btn secondary" href="#/signup?role=employer">For Employers — post a job free</a></p></section>`;
  }
}

async function pageNotifications() {
  if (!me) { location.hash = '#/signin?next=/notifications'; return; }
  const r = await api('/api/notifications');
  app.innerHTML = `<section class="card"><h1>Job alert notifications</h1>
    <p class="muted">New jobs matching your resume (75%+) or your saved job alerts appear here after each scan (8 AM &amp; 12 noon IST). Email alerts also arrive when email is configured.</p>
    ${r.notifications.length ? r.notifications.map(n => `
      <article class="card job-card" style="${n.read_at ? 'opacity:.75' : 'border-left:4px solid var(--blue)'}">
        <div class="job-top"><div>
          <h3><a href="#/job/${n.job_id}">${esc(n.title)}</a></h3>
          <div class="job-meta"><strong>${esc(n.company)}</strong> · ${esc(n.location || '')}${n.country ? ', ' + esc(n.country) : ''} · ${esc(n.region || '')}</div>
          <p class="source-line">${fmtDate(n.created_at)}${n.read_at ? '' : ' · <strong>New</strong>'}</p>
        </div>
        ${n.match_percent !== null && n.match_percent !== undefined ? `<span class="match-badge">${n.match_percent}% matched</span>` : ''}
        </div>
      </article>`).join('') : '<p class="muted">No notifications yet. Complete your profile and upload your resume so we can match new jobs to you.</p>'}
    </section>`;
  if (r.unread) {
    await api('/api/notifications/read', { method: 'POST', body: {} }).catch(() => {});
    unreadNotifications = 0; renderTopActions();
  }
}

// ---------------- router ----------------
let accountReady = false;
async function route() {
  if (!accountReady) {
    app.innerHTML = loadingHtml('Restoring your profile…');
    armLoadingHint();
    return;
  }
  document.title = 'Biomedical Job Portal — Biomedical Engineering Jobs in India, Gulf & Worldwide';
  const hash = location.hash || '#/';
  const [pathPart, queryPart] = hash.slice(1).split('?');
  const params = new URLSearchParams(queryPart || '');
  const seg = pathPart.split('/').filter(Boolean);

  // Login wall: only authentication and legal-information pages are public.
  // Every dashboard, job, company and profile route requires a valid session.
  const publicRoutes = new Set(['signin', 'signup', 'forgot', 'reset', 'verify', 'privacy', 'terms', 'about']);
  if (!me && (seg.length === 0 || !publicRoutes.has(seg[0]))) {
    // First-time visitors must register before seeing any portal content.
    // Returning users can choose Sign in from the registration screen.
    const next = seg.length === 0 ? '#/dashboard' : hash;
    const signUpParams = new URLSearchParams({ next });
    location.hash = '#/signup?' + signUpParams.toString();
    return pageSignUp(signUpParams);
  }

  app.innerHTML = loadingHtml('Loading…'); armLoadingHint();
  try {
    if (seg.length === 0) {
      // Restore the signed-in landing experience: candidates return to their dashboard,
      // employers return to their workspace, and visitors keep the public homepage.
      if (me?.role === 'candidate') return await pageDashboard();
      if (me?.role === 'employer') return await pageEmployer();
      return await pageHome();
    }
    if (seg[0] === 'jobs') return await pageJobs(params);
    if (seg[0] === 'job' && seg[1] && seg[2] === 'apply') return await pageApply(seg[1]);
    if (seg[0] === 'job' && seg[1]) return await pageJobDetail(seg[1]);
    if (seg[0] === 'signin') return pageSignIn(params);
    if (seg[0] === 'signup') return pageSignUp(params);
    if (seg[0] === 'forgot') return pageForgot();
    if (seg[0] === 'reset') return await pageReset(params);
    if (seg[0] === 'verify') return await pageVerify(params);
    if (seg[0] === 'dashboard') return await pageDashboard();
    if (seg[0] === 'profile') return await pageProfile();
    if (seg[0] === 'employer') return await pageEmployer();
    if (seg[0] === 'post-job') return await pagePostJob();
    if (seg[0] === 'candidate' && seg[1]) return await pageCandidate(seg[1]);
    if (seg[0] === 'companies') return await pageCompanies();
    if (seg[0] === 'company' && seg[1]) return await pageCompany(seg[1]);
    if (seg[0] === 'messages') return await pageMessages();
    if (seg[0] === 'notifications') return await pageNotifications();
    if (seg[0] === 'admin') return await pageAdmin();
    if (seg[0] === 'privacy' || seg[0] === 'terms' || seg[0] === 'about') return pageStatic(seg[0]);
    app.innerHTML = '<section class="card"><h1>Page not found</h1><p><a href="#/">Go home</a></p></section>';
  } catch (err) {
    app.innerHTML = `<section class="card"><h1>Something went wrong</h1>
      <div class="error-box">${esc(err.message)}</div><p><a href="#/">Go home</a></p></section>`;
  }
}
window.addEventListener('hashchange', route);
// Restore the account and profile before rendering the first page. This prevents
// the signed-out/public view flashing briefly before the signed-in dashboard.
app.innerHTML = loadingHtml('Restoring your profile…');
armLoadingHint();
loadMe().then(() => {
  accountReady = true;
  route();
}).catch((err) => {
  console.error('Account bootstrap failed:', err);
  app.innerHTML = `<section class="card"><h2>Connecting to your account…</h2>
    <p class="muted">Your login and profile have not been changed. The server may be waking up.</p>
    <button class="btn" id="retryAccountRestore" type="button">Try again</button></section>`;
  document.getElementById('retryAccountRestore')?.addEventListener('click', async () => {
    app.innerHTML = loadingHtml('Restoring your profile…');
    try {
      await loadMe();
      accountReady = true;
      route();
    } catch (retryError) {
      console.error('Account restore retry failed:', retryError);
      app.innerHTML = `<section class="card"><h2>Still connecting…</h2><p class="muted">Please try again in a moment. Your account data is safe.</p><button class="btn" id="retryAccountRestore" type="button">Try again</button></section>`;
      document.getElementById('retryAccountRestore')?.addEventListener('click', () => location.reload());
    }
  });
});

// Installable app (PWA): register the worker and provide a helpful fallback
// when the browser does not expose beforeinstallprompt (e.g. some mobile browsers).
const installButton = document.getElementById('installAppBtn');
const appIsInstalled = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
if (appIsInstalled && installButton) installButton.hidden = true;
else if (installButton) installButton.hidden = false;

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.error('Service worker registration failed:', err);
    });
  });
}
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstall = e;
  if (installButton) installButton.hidden = false;
});
installButton?.addEventListener('click', async () => {
  if (deferredInstall) {
    deferredInstall.prompt();
    const choice = await deferredInstall.userChoice.catch(() => null);
    deferredInstall = null;
    if (choice?.outcome === 'accepted' && installButton) installButton.hidden = true;
    return;
  }
  toast('To install: open Chrome ⋮ menu and choose “Install app” or “Add to Home screen”.');
});
window.addEventListener('appinstalled', () => {
  if (installButton) installButton.hidden = true;
  deferredInstall = null;
});

async function pageAdmin() {
  if (!me) { location.hash = '#/signin'; return; }
  let r;
  try { r = await api('/api/admin/report'); }
  catch (e) { app.innerHTML = `<section class="card"><h1>Admin report</h1><div class="error-box">${esc(e.message)}</div></section>`; return; }
  const t = r.today, tot = r.totals;
  app.innerHTML = `<section class="card"><h1>Admin report</h1>
    <p class="muted">Only you can see this page.</p>
    <div class="stats-row">
      <button class="stat" type="button" data-admin-list="visitors"><strong>${t.visits}</strong><span>Visits today — tap to see who</span></button>
      <button class="stat" type="button" data-admin-list="logins"><strong>${t.logins}</strong><span>Logins today — tap to see emails</span></button>
      <button class="stat" type="button" data-admin-list="signups"><strong>${t.signups}</strong><span>New signups today — tap to see emails</span></button>
      <button class="stat" type="button" data-admin-list="applications"><strong>${t.applications}</strong><span>Applications today — tap to see who</span></button>
    </div>
    <div id="adminList"></div>
    <h2>Last 7 days</h2>
    <table class="report-table"><thead><tr><th>Date</th><th>Visits</th><th>Logins</th><th>Signups</th><th>Applications</th></tr></thead>
    <tbody>${r.days.map((d) => `<tr><td>${esc(d.date)}</td><td>${d.visits}</td><td>${d.logins}</td><td>${d.signups}</td><td>${d.applications}</td></tr>`).join('')}</tbody></table>
    <h2>Totals</h2>
    <p>Users: <strong>${tot.users}</strong> (candidates ${tot.candidates}, employers ${tot.employers}) ·
    Applications: <strong>${tot.applications}</strong> · Open jobs: <strong>${tot.jobs}</strong> · All visits: <strong>${tot.visits}</strong></p>
  </section>`;
  const fmtWhen = (ts) => ts ? new Date(Number(ts)).toLocaleString() : '';
  const lists = {
    visitors: ['Recent visitors', (r.recent?.visitors || []).map((v) =>
      `<li><strong>${esc(v.name || 'Guest visitor')}</strong>${v.email ? ' · ' + esc(v.email) : ''} · ${esc(v.path || '/')} · <span class="muted">${esc(fmtWhen(v.created_at))}</span></li>`)],
    logins: ['Recent logins', (r.recent?.logins || []).map((v) =>
      `<li><strong>${esc(v.name || '')}</strong> · ${esc(v.email || '')} · ${esc(v.role || '')} · <span class="muted">${esc(fmtWhen(v.created_at))}</span></li>`)],
    signups: ['Recent signups', (r.recent?.signups || []).map((v) =>
      `<li><strong>${esc(v.name || '')}</strong> · ${esc(v.email || '')} · ${esc(v.role || '')} · <span class="muted">${esc(fmtWhen(v.created_at))}</span></li>`)],
    applications: ['Recent applications', (r.recent?.applications || []).map((v) =>
      `<li><strong>${esc(v.name || '')}</strong> · ${esc(v.email || '')} → ${esc(v.title || '')} at ${esc(v.company || '')} · ${esc(v.status || '')} · <span class="muted">${esc(fmtWhen(v.created_at))}</span></li>`)],
  };
  document.querySelectorAll('[data-admin-list]').forEach((btn) => btn.addEventListener('click', () => {
    const [title, items] = lists[btn.dataset.adminList] || ['', []];
    document.getElementById('adminList').innerHTML =
      `<h2>${esc(title)}</h2>` + (items.length ? `<ul class="admin-list">${items.join('')}</ul>` : '<p class="muted">Nothing yet.</p>');
    document.getElementById('adminList').scrollIntoView({ behavior: 'smooth' });
  }));
}
// Count one visit per page load (no personal data stored).
fetch('/api/track', { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ path: location.hash || '/' }) }).catch(() => {});
