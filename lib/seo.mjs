// Server-rendered, crawlable pages for search engines (Google etc.).
// The SPA uses hash routes (#/job/<id>) which crawlers cannot index as
// separate pages, so jobs/companies also get real URLs:
//   /jobs            latest jobs index
//   /jobs/<id>       one job, with JobPosting structured data
//   /companies       company index
//   /companies/<id>  one company + its open jobs
// plus a dynamic /sitemap.xml and /robots.txt (wired in server.mjs).

export const esc = (v) => String(v ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export const escXml = esc;

const SITE = 'Biomedical Job Portal';

// Absolute base URL for canonical/sitemap links: APP_URL env wins,
// otherwise the request's own host (Render sets x-forwarded-proto).
export function baseUrl(req) {
  const env = (process.env.APP_URL || '').replace(/\/$/, '');
  if (env) return env;
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  return `${proto}://${req.headers.host || 'localhost'}`;
}

const iso = (ms) => {
  const n = Number(ms);
  return n > 0 ? new Date(n).toISOString() : null;
};
const isoDate = (ms) => iso(ms)?.slice(0, 10) || null;
const humanDate = (ms) => {
  const n = Number(ms);
  return n > 0
    ? new Date(n).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    : '';
};

function employmentType(jobType = '') {
  const t = String(jobType).toLowerCase();
  if (t.includes('part')) return 'PART_TIME';
  if (t.includes('contract')) return 'CONTRACTOR';
  if (t.includes('intern')) return 'INTERN';
  if (t.includes('temp')) return 'TEMPORARY';
  if (t.includes('full')) return 'FULL_TIME';
  return undefined;
}

// Best-effort salary parse for JobPosting.baseSalary. Only emits a value
// when currency + amount are unambiguous; otherwise omits it (never invent).
export function parseSalary(salary = '') {
  const s = String(salary);
  if (!s || /sample/i.test(s)) return null;
  const cur = /₹|\bINR\b|\bRs\.?\b|LPA/i.test(s) ? 'INR'
    : /\bAED\b/i.test(s) ? 'AED'
    : /\bSAR\b/i.test(s) ? 'SAR'
    : /\bQAR\b/i.test(s) ? 'QAR'
    : /\bKWD\b/i.test(s) ? 'KWD'
    : /\bOMR\b/i.test(s) ? 'OMR'
    : /\bBHD\b/i.test(s) ? 'BHD'
    : /\bSGD\b/i.test(s) ? 'SGD'
    : /\$|\bUSD\b/i.test(s) ? 'USD'
    : /£|\bGBP\b/i.test(s) ? 'GBP'
    : /€|\bEUR\b/i.test(s) ? 'EUR' : null;
  if (!cur) return null;
  const nums = [...s.replace(/,/g, '').matchAll(/(\d+(?:\.\d+)?)\s*(k)?/gi)]
    .map(m => Number(m[1]) * (m[2] ? 1000 : 1))
    .filter(n => n > 0);
  if (!nums.length) return null;
  let unitText = /month|\/mo\b|per month/i.test(s) ? 'MONTH'
    : /hour|\/hr\b/i.test(s) ? 'HOUR' : 'YEAR';
  let [min, max] = [Math.min(...nums), Math.max(...nums)];
  if (/LPA|lakh/i.test(s)) { min *= 100000; max *= 100000; unitText = 'YEAR'; }
  const value = { '@type': 'QuantitativeValue', unitText };
  if (min === max) value.value = min;
  else { value.minValue = min; value.maxValue = max; }
  return { '@type': 'MonetaryAmount', currency: cur, value };
}

export function jobPostingJsonLd(job, base) {
  const desc = [job.description, job.qualification && `Qualification: ${job.qualification}`,
    job.keywords && `Skills: ${job.keywords}`].filter(Boolean).join('\n\n');
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: job.title,
    description: desc || `${job.title} at ${job.company}`,
    datePosted: isoDate(job.posted_at) || isoDate(job.created_at),
    employmentType: employmentType(job.job_type),
    hiringOrganization: { '@type': 'Organization', name: job.company },
    jobLocation: {
      '@type': 'Place',
      address: {
        '@type': 'PostalAddress',
        addressLocality: job.location || undefined,
        addressCountry: job.country || undefined,
      },
    },
    identifier: { '@type': 'PropertyValue', name: SITE, value: job.id },
    url: `${base}/jobs/${job.id}`,
    directApply: !job.external,
  };
  const validThrough = iso(job.deadline_at);
  if (validThrough) ld.validThrough = validThrough;
  const salary = parseSalary(job.salary);
  if (salary) ld.baseSalary = salary;
  if (/remote/i.test(`${job.location} ${job.job_type}`)) {
    ld.jobLocationType = 'TELECOMMUTE';
  }
  return ld;
}

// JSON-LD safe to inline in <script>: escape </script> breakouts.
const jsonLdScript = (obj) =>
  `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, '\\u003c')}</script>`;

function shell({ title, description, canonical, base, body, jsonLd, noindex = false }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${noindex ? '<meta name="robots" content="noindex">\n' : ''}<link rel="canonical" href="${esc(canonical)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${SITE}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:image" content="${esc(base)}/og-image.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${esc(base)}/og-image.png">
<meta name="theme-color" content="#7c3aed">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Crect width='100' height='100' rx='20' fill='%237c3aed'/%3E%3Cpath d='M15 55h18l8-25 14 40 9-15h21' stroke='white' stroke-width='8' fill='none' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E">
<link rel="stylesheet" href="/styles.css?v=quick1">
${jsonLd ? jsonLdScript(jsonLd) + '\n' : ''}</head>
<body>
<header class="topbar">
  <a class="brand" href="/" aria-label="${SITE} home">
    <span class="brand-mark" aria-hidden="true">∿</span>
    <span>Biomedical <strong>Job Portal</strong></span>
  </a>
  <nav class="topnav" aria-label="Main">
    <a href="/jobs">Jobs</a>
    <a href="/companies">Companies</a>
    <a href="/#/dashboard">Dashboard</a>
  </nav>
</header>
<main>
${body}
</main>
<footer class="footer">
  <p><strong>${SITE}</strong> — biomedical engineering, clinical engineering and
  medical equipment jobs in India, Gulf countries and worldwide.</p>
  <p><a href="/jobs">Search jobs</a> · <a href="/companies">Companies</a> ·
  <a href="/jobs-in-india">Jobs in India</a> · <a href="/jobs-in-uae">Jobs in UAE</a> ·
  <a href="/#/about">About</a> · <a href="/#/privacy">Privacy</a> · <a href="/#/terms">Terms</a> ·
  <a href="/#/signup?role=employer">For Employers — post a job free</a></p>
  <p>Contact: <a href="mailto:vinothvinoth34474@gmail.com">vinothvinoth34474@gmail.com</a></p>
  <p class="muted">Jobs from external sources link to the original posting and show their source.
  Always check details on the original posting before applying.</p>
</footer>
</body>
</html>
`;
}

const place = (job) => [job.location, job.country].filter(Boolean).join(', ');
const metaDesc = (job) => {
  const bits = `${job.title} at ${job.company}${place(job) ? ` in ${place(job)}` : ''}. ` +
    `${job.category ? job.category + ' job. ' : ''}${job.salary ? 'Salary: ' + job.salary + '. ' : ''}` +
    String(job.description || '').replace(/\s+/g, ' ').trim();
  return bits.slice(0, 300);
};

function jobListItem(job) {
  return `<article class="card">
  <h3 style="margin:0 0 4px"><a href="/jobs/${esc(job.id)}">${esc(job.title)}</a></h3>
  <p class="muted" style="margin:0">${esc(job.company)}${place(job) ? ' · ' + esc(place(job)) : ''}` +
    `${job.category ? ' · ' + esc(job.category) : ''}${job.job_type ? ' · ' + esc(job.job_type) : ''}` +
    `${job.posted_at ? ' · Posted ' + esc(humanDate(job.posted_at)) : ''}</p>
</article>`;
}

// Share links always use the crawlable /jobs/<id> URL (never a hash route).
export function shareLinksHtml(job, base) {
  const url = `${base}/jobs/${job.id}`;
  const placeText = [job.location, job.country].filter(Boolean).join(', ');
  const text = `${job.title} at ${job.company}${placeText ? ' — ' + placeText : ''} | ${SITE}`;
  const wa = `https://wa.me/?text=${encodeURIComponent(text + '\n' + url)}`;
  const tg = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
  return `<span class="share-links">
    <a class="btn ghost small-btn" href="${esc(wa)}" target="_blank" rel="noopener noreferrer">Share on WhatsApp</a>
    <a class="btn ghost small-btn" href="${esc(tg)}" target="_blank" rel="noopener noreferrer">Telegram</a>
    <a class="btn ghost small-btn" href="${esc(url)}">Copy link: ${esc(url)}</a>
  </span>`;
}

// SEO landing pages for common search intent. match() runs server-side over
// open jobs; counts shown are the real filtered counts.
export const LANDING_PAGES = [
  {
    slug: 'jobs-in-india', h1: 'Biomedical Engineering Jobs in India',
    title: `Biomedical Engineering Jobs in India | ${SITE}`,
    description: 'Biomedical engineer, clinical engineering, medical equipment and field service jobs in India — Chennai, Bengaluru, Hyderabad, Mumbai, Delhi and more. Free profile, resume match % and job alerts.',
    intro: 'Biomedical engineering jobs across India: hospitals, medical device companies and service providers hiring biomedical engineers, clinical engineers, medical equipment technicians and field service engineers. Create a free profile, upload your resume and see your match percentage on every job.',
    match: (j) => j.region === 'India' || /^india$/i.test(j.country || ''),
  },
  {
    slug: 'jobs-in-uae', h1: 'Biomedical Engineering Jobs in UAE (Dubai, Abu Dhabi)',
    title: `Biomedical Engineering Jobs in UAE — Dubai & Abu Dhabi | ${SITE}`,
    description: 'Biomedical engineer and medical equipment jobs in the UAE — Dubai, Abu Dhabi, Sharjah and across the Emirates. Field service, clinical support and hospital engineering roles.',
    intro: 'Biomedical and medical equipment jobs in the United Arab Emirates, including Dubai, Abu Dhabi and Sharjah. Roles include field service engineers, biomedical engineers in hospitals, and clinical application specialists.',
    match: (j) => /united arab emirates/i.test(j.country || ''),
  },
  {
    slug: 'jobs-in-saudi-arabia', h1: 'Biomedical Engineering Jobs in Saudi Arabia',
    title: `Biomedical Engineering Jobs in Saudi Arabia | ${SITE}`,
    description: 'Biomedical engineer, clinical engineering and medical equipment jobs in Saudi Arabia — Riyadh, Jeddah, Dammam and Khobar. Hospital and medical device roles.',
    intro: 'Biomedical engineering jobs in Saudi Arabia: hospitals and medical device companies in Riyadh, Jeddah, Dammam and Khobar hiring biomedical engineers, clinical engineers and field service engineers.',
    match: (j) => /saudi arabia/i.test(j.country || ''),
  },
  {
    slug: 'jobs-in-qatar', h1: 'Biomedical Engineering Jobs in Qatar (Doha)',
    title: `Biomedical Engineering Jobs in Qatar — Doha | ${SITE}`,
    description: 'Biomedical engineer and medical equipment jobs in Qatar, mainly Doha. Hospital biomedical engineering, field service and clinical support roles.',
    intro: 'Biomedical and medical equipment jobs in Qatar, mainly Doha: hospital biomedical engineering, field service and clinical support roles with healthcare providers and device companies.',
    match: (j) => /qatar/i.test(j.country || ''),
  },
  {
    slug: 'field-service-engineer-jobs', h1: 'Field Service Engineer Jobs — Medical Equipment',
    title: `Field Service Engineer Jobs (Medical Equipment) | ${SITE}`,
    description: 'Field service engineer jobs for medical equipment and devices in India, Gulf countries and worldwide. Installation, maintenance and repair roles with leading device companies.',
    intro: 'Field service engineer jobs for medical equipment: installation, preventive maintenance, calibration and repair of patient monitors, ventilators, imaging systems and laboratory analysers, in India, the Gulf and worldwide.',
    match: (j) => j.category === 'Field Service' || /field service/i.test(j.title || ''),
  },
  {
    slug: 'biomedical-engineer-jobs', h1: 'Biomedical Engineer Jobs — India, Gulf & Worldwide',
    title: `Biomedical Engineer Jobs in India, Gulf & Worldwide | ${SITE}`,
    description: 'Biomedical engineer jobs in India, Gulf countries (UAE, Saudi Arabia, Qatar, Kuwait, Oman, Bahrain) and worldwide. Free candidate profile with resume match percentage.',
    intro: 'Biomedical engineer jobs in India, Gulf countries and worldwide — hospital biomedical engineering, clinical engineering and medical device roles. Upload your resume once and see your match percentage on every posting.',
    match: (j) => j.category === 'Biomedical Engineer' || /biomedical/i.test(j.title || ''),
  },
];

export function renderLandingPage(landing, jobs, base) {
  const others = LANDING_PAGES.filter(l => l.slug !== landing.slug);
  const body = `<section class="hero">
  <h1>${esc(landing.h1)}</h1>
  <p>${esc(landing.intro)}</p>
  <p><strong>${jobs.length} open job${jobs.length === 1 ? '' : 's'}</strong> listed below, updated from allowed sources twice a day.</p>
  <p><a class="btn" href="/#/jobs">Search &amp; filter all jobs</a>
  <a class="btn secondary" href="/#/signup">Create free profile</a></p>
</section>
<h2>Open jobs</h2>
${jobs.length ? jobs.map(jobListItem).join('\n') : '<p>No open jobs in this list right now. New jobs are scanned twice a day — create a free profile and job alert to be notified.</p>'}
<section class="card">
  <h2>More biomedical job lists</h2>
  <p>${others.map(l => `<a href="/${l.slug}">${esc(l.h1)}</a>`).join(' · ')}</p>
  <p><a href="/jobs">All latest biomedical jobs</a> · <a href="/companies">Companies hiring</a></p>
</section>
<section class="card">
  <h2>For Employers</h2>
  <p>Post a job free and see matched candidate profiles with resumes.</p>
  <p><a class="btn" href="/#/signup?role=employer">Register as an employer</a></p>
</section>`;
  return shell({
    title: landing.title, description: landing.description,
    canonical: `${base}/${landing.slug}`, base, body,
    jsonLd: {
      '@context': 'https://schema.org', '@type': 'ItemList',
      name: landing.h1,
      itemListElement: jobs.slice(0, 50).map((j, i) => ({
        '@type': 'ListItem', position: i + 1, url: `${base}/jobs/${j.id}`, name: j.title,
      })),
    },
  });
}

export function renderJobsIndex(jobs, base) {
  const body = `<section class="hero">
  <h1>Biomedical Engineering Jobs in India, Gulf &amp; Worldwide</h1>
  <p>Latest biomedical engineer, clinical engineering, medical equipment and field
  service jobs. Create a free profile, upload your resume, see your match
  percentage and apply.</p>
  <p><a class="btn" href="/#/jobs">Search &amp; filter jobs</a>
  <a class="btn secondary" href="/#/register">Create free profile</a></p>
</section>
<h2>Latest jobs</h2>
${jobs.length ? jobs.map(jobListItem).join('\n') : '<p>No open jobs right now. Please check back soon.</p>'}`;
  return shell({
    title: `Biomedical Engineering Jobs in India, Gulf & Worldwide | ${SITE}`,
    description: 'Latest biomedical engineering, clinical engineering, medical equipment and field service jobs in India, Gulf countries (UAE, Saudi Arabia, Qatar, Kuwait, Oman, Bahrain) and worldwide.',
    canonical: `${base}/jobs`, base, body,
    jsonLd: {
      '@context': 'https://schema.org', '@type': 'ItemList',
      name: 'Latest biomedical jobs',
      itemListElement: jobs.slice(0, 50).map((j, i) => ({
        '@type': 'ListItem', position: i + 1, url: `${base}/jobs/${j.id}`, name: j.title,
      })),
    },
  });
}

export function renderJobPage(job, base, related = []) {
  const title = `${job.title} at ${job.company}${place(job) ? ' – ' + place(job) : ''} | ${SITE}`;
  const applyHref = job.external && job.source_url ? job.source_url : `/#/job/${job.id}/apply`;
  const rows = [
    ['Company', job.company], ['Location', place(job)], ['Region', job.region],
    ['Category', job.category], ['Job type', job.job_type], ['Salary', job.salary],
    ['Qualification', job.qualification],
    ['Posted', humanDate(job.posted_at)],
    ['Apply by', job.deadline_at ? humanDate(job.deadline_at) : ''],
    ['Source', job.source_name],
  ].filter(([, v]) => v);
  const body = `<p><a href="/jobs">← All jobs</a></p>
<article class="card">
  <h1 style="margin-top:0">${esc(job.title)}</h1>
  <p class="muted"><strong>${esc(job.company)}</strong>${place(job) ? ' · ' + esc(place(job)) : ''}</p>
  <p>${job.category ? `<span class="chip">${esc(job.category)}</span> ` : ''}` +
    `${job.region ? `<span class="chip grey">${esc(job.region)}</span> ` : ''}` +
    `${job.job_type ? `<span class="chip grey">${esc(job.job_type)}</span>` : ''}</p>
  <table>${rows.map(([k, v]) =>
    `<tr><th style="text-align:left;padding:4px 14px 4px 0;vertical-align:top">${esc(k)}</th><td style="padding:4px 0">${esc(v)}</td></tr>`).join('')}
  </table>
  ${job.description ? `<h2>Job description</h2><p style="white-space:pre-wrap">${esc(job.description)}</p>` : ''}
  ${job.keywords ? `<h2>Skills</h2><p>${esc(job.keywords)}</p>` : ''}
  <p style="margin-top:20px">
    <a class="btn" href="${esc(applyHref)}"${job.external && job.source_url ? ' rel="noopener"' : ''}>Apply now</a>
    <a class="btn secondary" href="/#/job/${esc(job.id)}">View on ${SITE}</a>
  </p>
  <p>${shareLinksHtml(job, base)}</p>
  ${job.external ? `<p class="muted small">This job was collected from ${esc(job.source_name || 'an external source')}; ` +
    `the final application is completed on the original posting.</p>` : ''}
</article>
${related.length ? `<h2>More biomedical jobs</h2>\n${related.map(jobListItem).join('\n')}` : ''}`;
  return shell({
    title, description: metaDesc(job), canonical: `${base}/jobs/${job.id}`,
    base, body, jsonLd: jobPostingJsonLd(job, base),
    noindex: job.status !== 'open' || !!job.is_sample,
  });
}

export function renderCompaniesIndex(companies, base) {
  const body = `<h1>Biomedical Companies Hiring</h1>
<p>Employers posting biomedical engineering, clinical engineering and medical
equipment jobs on ${SITE}.</p>
${companies.length ? companies.map(c => `<article class="card">
  <h3 style="margin:0 0 4px"><a href="/companies/${esc(c.user_id)}">${esc(c.name)}</a></h3>
  <p class="muted" style="margin:0">${[c.industry, c.location, c.country].filter(Boolean).map(esc).join(' · ')}` +
    `${c.open_jobs ? ` · ${Number(c.open_jobs)} open job${Number(c.open_jobs) === 1 ? '' : 's'}` : ''}</p>
</article>`).join('\n') : '<p>No company profiles yet.</p>'}`;
  return shell({
    title: `Biomedical Companies Hiring | ${SITE}`,
    description: 'Companies hiring biomedical engineers, clinical engineers and medical equipment specialists in India, Gulf countries and worldwide.',
    canonical: `${base}/companies`, base, body,
  });
}

export function renderCompanyPage(company, jobs, base) {
  const title = `${company.name} — Biomedical Jobs | ${SITE}`;
  const body = `<p><a href="/companies">← All companies</a></p>
<article class="card">
  <h1 style="margin-top:0">${esc(company.name)}</h1>
  <p class="muted">${[company.industry, company.location, company.country].filter(Boolean).map(esc).join(' · ')}</p>
  ${company.about ? `<p style="white-space:pre-wrap">${esc(company.about)}</p>` : ''}
  ${company.website ? `<p><a href="${esc(company.website)}" rel="noopener">Company website</a></p>` : ''}
</article>
<h2>Open jobs at ${esc(company.name)}</h2>
${jobs.length ? jobs.map(jobListItem).join('\n') : '<p>No open jobs right now.</p>'}`;
  return shell({
    title,
    description: `${company.name} biomedical jobs${company.country ? ' in ' + company.country : ''}. ` +
      String(company.about || '').replace(/\s+/g, ' ').trim().slice(0, 220),
    canonical: `${base}/companies/${company.user_id}`, base, body,
    jsonLd: {
      '@context': 'https://schema.org', '@type': 'Organization',
      name: company.name,
      ...(company.website ? { url: company.website } : {}),
      ...(company.country ? { address: { '@type': 'PostalAddress', addressLocality: company.location || undefined, addressCountry: company.country } } : {}),
    },
  });
}

export function renderNotFound(base, what = 'Page') {
  return shell({
    title: `${what} not found | ${SITE}`,
    description: 'This page could not be found. Browse the latest biomedical jobs.',
    canonical: `${base}/jobs`, base, noindex: true,
    body: `<article class="card"><h1>${esc(what)} not found</h1>
<p>It may have been filled or removed. <a href="/jobs">Browse latest biomedical jobs</a>.</p></article>`,
  });
}

export function robotsTxt(base) {
  return `User-agent: *
Allow: /
Disallow: /api/
Disallow: /#/dashboard
Disallow: /#/profile
Disallow: /#/messages
Disallow: /#/admin

Sitemap: ${base}/sitemap.xml
`;
}

// entries: [{loc, lastmod(ms), changefreq, priority}]
export function sitemapXml(entries) {
  const urls = entries.map(e => {
    const lm = isoDate(e.lastmod);
    return `  <url><loc>${escXml(e.loc)}</loc>` +
      (lm ? `<lastmod>${lm}</lastmod>` : '') +
      (e.changefreq ? `<changefreq>${e.changefreq}</changefreq>` : '') +
      (e.priority ? `<priority>${e.priority}</priority>` : '') + '</url>';
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}
