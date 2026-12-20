// Derive required experience (years) from a job's qualification/description
// text. Jobs rarely carry a structured experience field in feeds, so this
// parses common phrasings ("2+ years", "3-5 years experience",
// "minimum 5 years", "fresher / entry level"). When nothing is stated it
// returns nulls and label "Not stated" — never invents a number.

export const EXPERIENCE_BUCKETS = {
  fresher: { min: 0, max: 1, label: 'Fresher (0-1 years)' },
  '0-1': { min: 0, max: 1, label: 'Fresher (0-1 years)' },
  '1-3': { min: 1, max: 3, label: '1-3 years' },
  '3-5': { min: 3, max: 5, label: '3-5 years' },
  '5+': { min: 5, max: Infinity, label: '5+ years' },
  '5plus': { min: 5, max: Infinity, label: '5+ years' },
};

const plausible = (n) => Number.isFinite(n) && n >= 0 && n <= 40;

export function parseExperience(job = {}) {
  const text = `${job.qualification || ''} ${job.description || ''}`
    .replace(/\s+/g, ' ');
  const lower = text.toLowerCase();

  // Explicit fresher / entry-level wording (only if no years figure wins below).
  const fresher = /\b(fresher|freshers|entry[ -]?level|no (prior )?experience (required|needed|necessary)|0\s*[-–]\s*1\s*(years?|yrs?))\b/i
    .test(text);

  // Candidate patterns, most specific first. Each yields {min, max|null, index}.
  const candidates = [];
  const add = (re, fn) => {
    for (const m of text.matchAll(re)) {
      const v = fn(m);
      if (v && plausible(v.min) && (v.max === null || (plausible(v.max) && v.max >= v.min))) {
        candidates.push({ ...v, index: m.index });
      }
    }
  };
  // "3-5 years (of) experience" / "experience: 3 to 5 years"
  add(/(\d{1,2})\s*(?:[-–—]|to)\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b/gi,
    m => ({ min: +m[1], max: +m[2] }));
  // "2+ years", "5+ yrs experience"
  add(/(\d{1,2})\s*\+\s*(?:years?|yrs?)\b/gi,
    m => ({ min: +m[1], max: null }));
  // "minimum/at least 5 years", "min. 3 yrs"
  add(/\b(?:minimum|min\.?|at least|atleast)\s*(?:of\s*)?(\d{1,2})\s*(?:years?|yrs?)\b/gi,
    m => ({ min: +m[1], max: null }));
  // "5 years of experience", "3 years experience", "experience of 4 years"
  add(/(\d{1,2})\s*(?:years?|yrs?)(?:\s+of)?\s+(?:relevant\s+|related\s+|work\s+|working\s+|professional\s+|hands-on\s+)?experience\b/gi,
    m => ({ min: +m[1], max: +m[1] }));
  add(/\bexperience\s*(?:of|:|-)?\s*(\d{1,2})\s*(?:years?|yrs?)\b/gi,
    m => ({ min: +m[1], max: +m[1] }));

  // Keep only figures in an experience context (word nearby, or a "+" form),
  // so "10 years ago" / "warranty 5 years" do not count.
  const qualLen = String(job.qualification || '').length;
  const inContext = candidates.filter(c => {
    if (c.index < qualLen) return true; // stated in the qualification field
    const around = lower.slice(Math.max(0, c.index - 60), c.index + 60);
    return /experienc|fresher|entry[ -]?level/.test(around) || c.max === null;
  });
  inContext.sort((a, b) => a.index - b.index);

  if (inContext.length) {
    const { min, max } = inContext[0];
    const label = max === null ? `${min}+ years`
      : min === max ? `${min} year${min === 1 ? '' : 's'}`
      : `${min}-${max} years`;
    return { experience_min: min, experience_max: max, experience_label: label };
  }
  if (fresher) return { experience_min: 0, experience_max: 1, experience_label: 'Fresher (0-1 years)' };
  return { experience_min: null, experience_max: null, experience_label: 'Not stated' };
}

// Does a parsed experience overlap the requested bucket? Unknown experience
// only matches "All" (no bucket), never a specific range.
export function experienceMatches(exp, bucketKey) {
  if (!bucketKey || bucketKey === 'All') return true;
  const bucket = EXPERIENCE_BUCKETS[String(bucketKey).toLowerCase()];
  if (!bucket) return true; // unknown param value: ignore rather than hide all
  if (!exp || exp.experience_min === null || exp.experience_min === undefined) return false;
  const jobMax = exp.experience_max === null || exp.experience_max === undefined
    ? Infinity : exp.experience_max;
  return exp.experience_min <= bucket.max && jobMax >= bucket.min;
}
