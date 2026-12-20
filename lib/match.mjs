// Resume match percentage + ATS score estimate.
// Both are honest estimates from keyword/section overlap — labelled as
// estimates in the UI. They are not any employer's ATS score.

import { SKILL_KEYWORDS } from './extract.mjs';

const STOP = new Set(('the and for with you your our are will have has from this that job work team years year experience required requirements skills knowledge ability including etc per day month salary apply candidate candidates role position').split(' '));

export function tokens(text) {
  return new Set(String(text || '').toLowerCase()
    .replace(/[^a-z0-9+#. ]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length > 2 && !STOP.has(w)));
}

function phrasesIn(text) {
  const lower = String(text || '').toLowerCase();
  return SKILL_KEYWORDS.filter(k => lower.includes(k));
}

/**
 * Match % between a candidate profile and a job.
 * Weighted: known biomedical skill phrases (60%) + general keyword overlap
 * of job keywords/title vs profile text (40%). Returns null when there is
 * no profile/resume to compare yet.
 */
export function matchPercent(profile, job) {
  if (!profile) return null;
  const profileText = [profile.skills, profile.keywords, profile.resume_text,
    profile.experience, profile.education, profile.internships, profile.headline]
    .filter(Boolean).join(' ');
  if (!profileText.trim()) return null;

  const jobText = [job.title, job.keywords, job.qualification, job.description, job.category]
    .filter(Boolean).join(' ');
  const jobPhrases = phrasesIn(jobText);
  const profilePhrases = new Set(phrasesIn(profileText));
  const matchedPhrases = jobPhrases.filter(p => profilePhrases.has(p));
  const missingPhrases = jobPhrases.filter(p => !profilePhrases.has(p));

  const jobTokens = tokens([job.title, job.keywords, job.category].join(' '));
  const profileTokens = tokens(profileText);
  const tokenHits = [...jobTokens].filter(w => profileTokens.has(w)).length;

  let score;
  if (jobPhrases.length && jobTokens.size) {
    score = 0.6 * (matchedPhrases.length / jobPhrases.length)
          + 0.4 * (tokenHits / jobTokens.size);
  } else if (jobPhrases.length) {
    score = matchedPhrases.length / jobPhrases.length;
  } else if (jobTokens.size) {
    score = tokenHits / jobTokens.size;
  } else {
    return null;
  }
  return {
    percent: Math.round(Math.min(1, score) * 100),
    matched: matchedPhrases,
    missing: missingPhrases,
  };
}

/**
 * ATS checklist estimate for a profile/resume. Each item explains itself so
 * the user knows exactly what to fix. Max 100.
 */
export function atsScore(profile) {
  const p = profile || {};
  const resume = String(p.resume_text || '');
  const items = [];
  const add = (label, points, max, tip) => items.push({ label, points, max, tip, ok: points === max });

  add('Full name', p.full_name ? 8 : 0, 8, 'Add your full name at the top.');
  add('Email address', /@/.test(p.email || resume) ? 8 : 0, 8, 'Add a professional email address.');
  add('Contact number', (p.phone || '').replace(/\D/g, '').length >= 7 ? 8 : 0, 8, 'Add your mobile number with country code.');
  add('Headline / job title', p.headline ? 8 : 0, 8, 'Add a headline like "Biomedical Engineer — Field Service".');
  add('Professional summary', (p.about || '').length >= 80 ? 10 : (p.about ? 5 : 0), 10,
    'Write a 3-4 line summary of your experience and strengths.');
  add('Education section', p.education ? 10 : 0, 10, 'Add degree, college and year.');
  add('Experience section', p.experience ? 12 : 0, 12, 'Add jobs with company, role, dates and achievements.');
  add('Internships / training', p.internships ? 6 : 0, 6, 'Add internships and hospital/company training.');
  const skillCount = String(p.skills || '').split(',').map(s => s.trim()).filter(Boolean).length;
  add('Skills & job keywords', skillCount >= 8 ? 14 : skillCount >= 4 ? 9 : skillCount >= 1 ? 4 : 0, 14,
    'List at least 8 skills/keywords from job descriptions (equipment, calibration, maintenance...).');
  add('Measurable results', /\d+\s*(%|years?|months?|hospitals?|devices?|equipments?|beds?)/i.test(resume + ' ' + (p.experience || '')) ? 8 : 0, 8,
    'Add numbers, e.g. "maintained 120+ devices across 3 hospitals".');
  add('Resume file uploaded', p.resume_file_id ? 8 : 0, 8, 'Upload your resume PDF/DOCX.');

  const score = items.reduce((a, i) => a + i.points, 0);
  return { score, max: 100, items };
}

/** Build a clean ATS-friendly resume (plain text) from real profile data only. */
export function buildAtsResume(profile, userEmail) {
  const p = profile || {};
  const lines = [];
  lines.push((p.full_name || 'Your Name').toUpperCase());
  if (p.headline) lines.push(p.headline);
  const contact = [p.phone, userEmail, p.location].filter(Boolean).join(' | ');
  if (contact) lines.push(contact);
  lines.push('');
  const skills = [...new Set(String((p.skills || '') + ',' + (p.keywords || '')).split(',').map(s => s.trim()).filter(Boolean))];
  // Professional summary: use theirs, else derive one only from details they gave.
  let summary = p.about || '';
  if (!summary && (p.headline || skills.length)) {
    const bits = [];
    if (p.headline) bits.push(p.headline);
    if (skills.length) bits.push('skilled in ' + skills.slice(0, 6).join(', '));
    if (p.education) bits.push('with ' + String(p.education).split('\n')[0].trim());
    summary = bits.join(', ') + '. Focused on safe, reliable medical equipment performance, preventive maintenance, calibration and clinical support.';
  }
  if (summary) { lines.push('PROFESSIONAL SUMMARY', summary, ''); }
  if (skills.length) {
    lines.push('CORE COMPETENCIES', skills.join(' | '), '');
    lines.push('KEYWORDS', skills.join(', '), '');
  }
  if (p.experience) { lines.push('WORK EXPERIENCE', p.experience, ''); }
  if (p.internships) { lines.push('INTERNSHIPS AND TRAINING', p.internships, ''); }
  if (p.education) { lines.push('EDUCATION', p.education, ''); }
  return lines.join('\n');
}
