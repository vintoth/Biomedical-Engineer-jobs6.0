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
  ({ '&': '&', '<': '&lt;', '>': '&gt;', '"': '"', "'": ''' }[c]));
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
    headers: { 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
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
  root.querySelectorAll('[data-save]').forEach(btn => btn.addEventListener('click', async () => {
    try {
      const r = await api(`/api/jobs/${btn.dataset.save}/save`, { method: 'POST' });
      btn.textContent = r.saved ? '♥ Saved' : '♡ Save';
      toast(r.saved ? 'Job saved.' : 'Removed from saved jobs.');
    } catch (e) { toast(e.message); }
  }));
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
  try { const r = await api('/api/me'); me = r.user; window.__isAdmin = !!r.is_admin; } catch { me = null; }
  if (me?.role === 'candidate') {
    try { myProfile = (await api('/api/profile')).profile; } catch { myProfile = null; }
  }
  if (me?.role === 'employer') {
    try { myCompany = (await api('/api/company')).company; } catch { myCompany = null; }
  }
  if (me) {
    try { unreadNotifications = (await api('/api/notifications')).unread || 0; }
    catch { unreadNotifications = 0; }
  } else unreadNotifications = 0;
  if (me?.role === 'candidate') {
    try { myAlertCount = ((await api('/api/alerts')).alerts || []).length; }
    catch { myAlertCount = 0; }
  } else myAlertCount = 0;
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
function instagramSidebarCard() {
  return `<section class="card profile-card" style="text-align:left;padding:16px">
    <h3 style="margin:0 0 4px;font-size:16px;">Biomedical Learning Hub</h3>
    <p class="small muted" style="margin:0 0 8px;">For more biomedical-related videos or job inquiries, please follow this page.</p>
    <p style="margin:0 0 10px;"><a href="https://www.instagram.com/biomedicallearninghub" target="_blank" rel="noopener noreferrer" style="color:var(--blue);font-weight:600;">@biomedicallearninghub</a></p>
    <a class="btn secondary block small-btn" href="https://www.instagram.com/biomedicallearninghub" target="_blank" rel="noopener noreferrer">Instagram Profile Link</a>
  </section>`;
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
  </section>${instagramSidebarCard()}</aside>`;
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
    <div><label> </label><button class="btn ghost small-btn" type="button" data-clear-filters>Clear filters</button></div>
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
      ${countries.map(c => { const n = c.name || c; return `<option value="${esc(n)}" ${f.country ==
