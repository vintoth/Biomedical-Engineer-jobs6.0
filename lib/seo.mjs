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
<meta name="twitter:card" content="summary">
<meta name="theme-color" content="#7c3aed">
<link rel="stylesheet" href="/styles.css?v=seo1">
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
  <a href="/#/privacy">Privacy</a> · <a href="/#/terms">Terms</a></p>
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
