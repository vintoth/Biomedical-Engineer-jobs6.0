import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCountry, normalizeCategory, categoryFromTitle, TAXONOMY }
  from '../lib/normalize.mjs';
import { renderLandingPage, LANDING_PAGES, shareLinksHtml } from '../lib/seo.mjs';

test('country codes and aliases normalize to full names', () => {
  assert.equal(normalizeCountry('CA'), 'Canada');
  assert.equal(normalizeCountry('ES'), 'Spain');
  assert.equal(normalizeCountry('JP'), 'Japan');
  assert.equal(normalizeCountry('KR'), 'South Korea');
  assert.equal(normalizeCountry('IE'), 'Ireland');
  assert.equal(normalizeCountry('IT'), 'Italy');
  assert.equal(normalizeCountry('IN'), 'India');
  assert.equal(normalizeCountry('AE'), 'United Arab Emirates');
  assert.equal(normalizeCountry('UAE'), 'United Arab Emirates');
  assert.equal(normalizeCountry('SA'), 'Saudi Arabia');
  assert.equal(normalizeCountry('QA'), 'Qatar');
  assert.equal(normalizeCountry('UK'), 'United Kingdom');
  assert.equal(normalizeCountry('GB'), 'United Kingdom');
  assert.equal(normalizeCountry('US'), 'United States');
  assert.equal(normalizeCountry('Canada'), 'Canada');
  assert.equal(normalizeCountry('india'), 'India');
  assert.equal(normalizeCountry('South Korea'), 'South Korea');
});

test('blank country inferred from location text', () => {
  assert.equal(normalizeCountry('', 'Chennai'), 'India');
  assert.equal(normalizeCountry('', 'Dubai'), 'United Arab Emirates');
  assert.equal(normalizeCountry('', 'Riyadh'), 'Saudi Arabia');
  assert.equal(normalizeCountry('', 'Doha'), 'Qatar');
  assert.equal(normalizeCountry('', 'Kuwait City'), 'Kuwait');
  assert.equal(normalizeCountry('', 'Muscat'), 'Oman');
  assert.equal(normalizeCountry('', 'Manama'), 'Bahrain');
  assert.equal(normalizeCountry('', 'Bengaluru, Karnataka'), 'India');
  assert.equal(normalizeCountry('', 'Remote'), '');
  assert.equal(normalizeCountry('', ''), '');
  // Indiana must not become India.
  assert.notEqual(normalizeCountry('', 'Indianapolis, Indiana'), 'India');
});

test('generic categories remap from title; taxonomy kept untouched', () => {
  assert.equal(normalizeCategory('Engineering', 'Field Service Engineer'), 'Field Service');
  assert.equal(normalizeCategory('Healthcare', 'Clinical Support Specialist'), 'Clinical Support');
  assert.equal(normalizeCategory('', 'Biomedical Engineer'), 'Biomedical Engineer');
  assert.equal(normalizeCategory('Engineering', 'Quality Assurance Engineer'), 'Manufacturing & QA');
  assert.equal(normalizeCategory('Healthcare', 'Research Scientist'), 'Research');
  assert.equal(normalizeCategory('Field Service', 'Anything'), 'Field Service');
  assert.equal(normalizeCategory('field service', 'Anything'), 'Field Service');
  assert.ok(TAXONOMY.includes(categoryFromTitle('Medical Equipment Technician')));
});

const landingJob = {
  id: '11111111-2222-3333-4444-555555555555', title: 'Biomedical Engineer <x>',
  company: 'Test & Co', location: 'Chennai', country: 'India', region: 'India',
  category: 'Biomedical Engineer', job_type: 'Full-time', posted_at: Date.UTC(2026, 11, 20),
};

test('landing pages render with canonical, count, escaped jobs, internal links', () => {
  assert.equal(LANDING_PAGES.length, 6);
  for (const l of LANDING_PAGES) {
    const html = renderLandingPage(l, [landingJob], 'https://example.com');
    assert.ok(html.includes(`rel="canonical" href="https://example.com/${l.slug}"`), l.slug);
    assert.ok(html.includes('1 open job'), l.slug);
    assert.ok(html.includes('&lt;x&gt;'), l.slug);
    assert.ok(html.includes('og:image'), l.slug);
    assert.ok(html.includes('/jobs-in-india') || l.slug === 'jobs-in-india', l.slug);
  }
  const india = LANDING_PAGES.find(l => l.slug === 'jobs-in-india');
  assert.ok(india.match(landingJob));
  assert.ok(!india.match({ ...landingJob, region: 'Gulf', country: 'Qatar' }));
});

test('share links use crawlable /jobs/<id> URL', () => {
  const html = shareLinksHtml(landingJob, 'https://example.com');
  assert.ok(html.includes('wa.me'));
  assert.ok(html.includes('t.me/share/url'));
  assert.ok(html.includes(encodeURIComponent(`https://example.com/jobs/${landingJob.id}`)));
  assert.ok(!html.includes('#/job/'));
});
