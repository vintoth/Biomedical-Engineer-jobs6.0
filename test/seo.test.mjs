import test from 'node:test';
import assert from 'node:assert/strict';
import {
  jobPostingJsonLd, parseSalary, renderJobPage, robotsTxt, sitemapXml,
} from '../lib/seo.mjs';

const job = {
  id: '11111111-2222-3333-4444-555555555555', title: 'Biomedical Engineer <x>',
  company: 'Test & Co', location: 'Dubai', country: 'United Arab Emirates',
  region: 'Gulf', category: 'Field Service', job_type: 'Full-time',
  salary: 'AED 6,000-9,000/month', qualification: 'BE Biomedical',
  description: 'Maintain ventilators.', keywords: 'ventilator',
  source_name: 'Biomedical Job Portal', source_url: '', external: 0,
  is_sample: 0, status: 'open', posted_at: Date.UTC(2026, 11, 20),
  deadline_at: Date.UTC(2027, 0, 19), created_at: Date.UTC(2026, 11, 20),
};

test('JobPosting JSON-LD parses with salary, dates, country', () => {
  const ld = jobPostingJsonLd(job, 'https://example.com');
  assert.equal(ld['@type'], 'JobPosting');
  assert.equal(ld.employmentType, 'FULL_TIME');
  assert.equal(ld.datePosted, '2026-12-20');
  assert.ok(ld.validThrough.startsWith('2027-01-19'));
  assert.equal(ld.jobLocation.address.addressCountry, 'United Arab Emirates');
  assert.equal(ld.baseSalary.currency, 'AED');
  assert.equal(ld.baseSalary.value.minValue, 6000);
  assert.equal(ld.url, `https://example.com/jobs/${job.id}`);
});

test('salary parser: LPA and unknown', () => {
  const lpa = parseSalary('₹4-7 LPA');
  assert.equal(lpa.currency, 'INR');
  assert.equal(lpa.value.minValue, 400000);
  assert.equal(parseSalary('Competitive'), null);
  assert.equal(parseSalary('₹4–7 LPA (sample)'), null);
});

test('job page escapes HTML and has canonical', () => {
  const html = renderJobPage(job, 'https://example.com');
  assert.ok(html.includes('&lt;x&gt;'));
  assert.ok(!html.includes('<title>Biomedical Engineer <x>'));
  assert.ok(html.includes(`rel="canonical" href="https://example.com/jobs/${job.id}"`));
  const m = html.match(/application\/ld\+json">(.*?)<\/script>/s);
  assert.equal(JSON.parse(m[1])['@type'], 'JobPosting');
});

test('robots + sitemap', () => {
  const r = robotsTxt('https://example.com');
  assert.ok(r.includes('Disallow: /api/'));
  assert.ok(r.includes('Sitemap: https://example.com/sitemap.xml'));
  const x = sitemapXml([{ loc: 'https://example.com/jobs/1', lastmod: Date.UTC(2026, 11, 20) }]);
  assert.ok(x.includes('<loc>https://example.com/jobs/1</loc><lastmod>2026-12-20</lastmod>'));
});
