// Resume text extraction + field heuristics.
// Supports TXT, PDF (text-based), DOCX. Photo/scan resumes are stored and
// the user fills details manually (OCR needs an external provider; the hook
// is documented in README). Extraction is a starting point for the user to
// review and edit — it is never treated as verified truth.

import zlib from 'node:zlib';

export const SKILL_KEYWORDS = [
  'biomedical', 'clinical engineering', 'medical equipment', 'field service',
  'ventilator', 'patient monitor', 'ecg', 'eeg', 'defibrillator', 'infusion pump',
  'syringe pump', 'dialysis', 'anesthesia', 'anaesthesia', 'x-ray', 'ct scanner',
  'mri', 'ultrasound', 'mammography', 'c-arm', 'endoscopy', 'laparoscopy',
  'sterilizer', 'autoclave', 'laboratory', 'analyzer', 'analyser', 'calibration',
  'preventive maintenance', 'corrective maintenance', 'installation', 'commissioning',
  'troubleshooting', 'hospital', 'icu', 'operation theatre', 'nabl', 'nabh',
  'iso 13485', 'iec 60601', 'quality assurance', 'regulatory', 'fda', 'ce marking',
  'embedded', 'microcontroller', 'arduino', 'matlab', 'python', 'signal processing',
  'medical imaging', 'pacs', 'dicom', 'hl7', 'telemedicine', 'wearable',
  'prosthetics', 'orthotics', 'rehabilitation', 'biomechanics', 'tissue engineering',
  'gulf', 'dha', 'haad', 'moh', 'scfhs', 'prometric', 'dataflow',
];

function cleanText(t) {
  return String(t || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// --- PDF: extract text from FlateDecode streams (Tj / TJ / hex strings) ---
function pdfStringDecode(x) {
  return x
    .replace(/\\([0-7]{1,3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)))
    .replace(/\\n/g, '\n').replace(/\\r/g, '').replace(/\\t/g, ' ')
    .replace(/\\([()\\])/g, '$1');
}
const MAX_STREAM_BYTES = 1024 * 1024; // decompressed cap per stream
const MAX_EXTRACT_CHARS = 200000;
function extractPdfText(buf) {
  const raw = buf.toString('latin1');
  const parts = [];
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m, streams = 0, totalChars = 0;
  while ((m = streamRe.exec(raw)) !== null) {
    // Bound the work: real resumes have a handful of content streams; font /
    // image / object streams in big PDFs must not hang or crash extraction.
    if (++streams > 200 || totalChars > MAX_EXTRACT_CHARS) break;
    let data = Buffer.from(m[1], 'latin1');
    if (data.length > 4 * 1024 * 1024) continue;
    try { data = zlib.inflateSync(data, { maxOutputLength: MAX_STREAM_BYTES }); }
    catch {
      // Not flate (or decompresses past the cap): only use it raw if small.
      if (data.length > MAX_STREAM_BYTES) continue;
    }
    const s = data.toString('latin1');
    if (!s.includes('BT')) continue;
    // Content streams are printable text; binary (font/image) streams that
    // merely contain the bytes "BT" are skipped.
    let control = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if ((c < 9 || (c > 13 && c < 32) || c === 127) && ++control > s.length * 0.05) break;
    }
    if (control > s.length * 0.05) continue;
    // Walk the content stream in order: literal (text) and hex <74657874>
    // strings, TJ kerning gaps become spaces, Td/TD/T* become line breaks.
    const tokenRe = /\((?:\\.|[^\\()])*\)|<([0-9A-Fa-f\s]+)>|(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+T[dD]\b|\bT\*|\bET\b/g;
    let t, line = '', tokens = 0;
    const flush = () => { if (line.trim()) { parts.push(line.trim()); totalChars += line.length; } line = ''; };
    while ((t = tokenRe.exec(s)) !== null) {
      if (++tokens > 100000 || totalChars > MAX_EXTRACT_CHARS) break;
      if (line.length > 2000) flush();
      if (t[0].startsWith('(')) {
        line += pdfStringDecode(t[0].slice(1, -1));
      } else if (t[1] !== undefined) {
        const hex = t[1].replace(/\s+/g, '');
        // Skip colour/ID hex blobs: only decode plausible text (even length).
        if (hex.length >= 2 && hex.length % 2 === 0) {
          let decoded = '';
          for (let i = 0; i < hex.length; i += 2) decoded += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
          if (/^[\x20-\x7E]+$/.test(decoded)) line += decoded;
        }
      } else if (t[2] !== undefined) {
        if (Math.abs(parseFloat(t[3])) > 1) flush(); // vertical move = new line
        else if (line && !line.endsWith(' ')) line += ' ';
      } else { flush(); }
    }
    flush();
    if (parts.length) parts.push('');
  }
  return cleanText(parts.join('\n'));
}

// --- DOCX: unzip word/document.xml (stored or deflated entries) ---
function extractDocxText(buf) {
  // Find End Of Central Directory
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66000; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return '';
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const count = Math.min(buf.readUInt16LE(eocd + 10), 1000);
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (name === 'word/document.xml') {
      if (localOffset + 30 > buf.length || compSize > 8 * 1024 * 1024) return '';
      const lNameLen = buf.readUInt16LE(localOffset + 26);
      const lExtraLen = buf.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + lNameLen + lExtraLen;
      const comp = buf.subarray(start, start + compSize);
      const xml = (method === 8
        ? zlib.inflateRawSync(comp, { maxOutputLength: 4 * 1024 * 1024 })
        : comp).toString('utf8');
      return cleanText(xml
        .replace(/<w:p[ >]/g, '\n<w:p ')
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&apos;/g, "'"));
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return '';
}

export function extractResumeText(buffer, filename = '', mime = '') {
  const name = filename.toLowerCase();
  try {
    if (name.endsWith('.pdf') || mime === 'application/pdf') return extractPdfText(buffer);
    if (name.endsWith('.docx') || mime.includes('wordprocessingml')) return extractDocxText(buffer);
    if (name.endsWith('.txt') || mime.startsWith('text/')) return cleanText(buffer.toString('utf8'));
  } catch { return ''; }
  return ''; // photo/scan or unknown: stored, manual entry / OCR hook
}

// --- section detection ---
// Resumes vary a lot: "EDUCATION", "Educational Qualification:", "1. Education",
// "Academic Background", headings merged with content ("Education: BE ..."),
// bullets/decoration around headings. Normalise each line, then classify.
const SECTION_ALIASES = [
  ['education', ['education', 'educational qualification', 'educational qualifications',
    'academic background', 'academic qualification', 'academic qualifications',
    'qualification', 'qualifications', 'educational details', 'academic details',
    'education and training', 'studies']],
  ['experience', ['work experience', 'professional experience', 'employment history',
    'employment', 'work history', 'career history', 'professional background',
    'experience', 'job experience', 'relevant experience']],
  ['internships', ['internships and training', 'internship and training', 'internships',
    'internship', 'industrial training', 'inplant training', 'in-plant training',
    'training', 'internship experience', 'clinical training', 'hospital training']],
  ['skills', ['technical skills', 'key skills', 'core skills', 'skills and abilities',
    'skills', 'competencies', 'core competencies', 'technical expertise',
    'areas of expertise', 'expertise', 'software skills', 'computer skills']],
  ['about', ['professional summary', 'career summary', 'summary', 'profile summary',
    'career objective', 'objective', 'about me', 'about', 'profile']],
  ['other', ['projects', 'project', 'certifications', 'certification', 'certificates',
    'achievements', 'awards', 'publications', 'references', 'languages', 'interests',
    'hobbies', 'personal details', 'personal information', 'declaration',
    'strengths', 'key strengths', 'roles and responsibilities', 'responsibilities']],
];
function normaliseLine(line) {
  return String(line || '')
    .replace(/^[\s•·▪◦\-–—=_*|#]+/, '')
    .replace(/^\d{1,2}[.)]\s*/, '')
    .replace(/[\s•·\-–—=_*|#]+$/, '')
    .trim();
}
// Returns {section, rest} when a line is (or starts with) a known heading.
function classifyHeading(rawLine) {
  const line = normaliseLine(rawLine);
  if (!line || line.length > 90) return null;
  const lower = line.toLowerCase();
  for (const [section, aliases] of SECTION_ALIASES) {
    for (const alias of aliases) {
      if (lower === alias || lower === alias + ':') return { section, rest: '' };
      // "Education: BE Biomedical, XYZ College" — heading + inline content
      if (lower.startsWith(alias + ':') || lower.startsWith(alias + ' -') ||
          lower.startsWith(alias + ' –')) {
        const rest = line.slice(alias.length).replace(/^[:\-–\s]+/, '').trim();
        if (rest) return { section, rest };
        return { section, rest: '' };
      }
      // Short heading with trailing words, e.g. "EDUCATION DETAILS" handled by
      // aliases; "Work Experience (2020-2024)" style:
      if (lower.startsWith(alias + ' (') && line.length < 55) return { section, rest: '' };
    }
  }
  return null;
}
function splitSections(text) {
  const sections = {};
  let current = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const heading = classifyHeading(line);
    if (heading) {
      current = heading.section;
      sections[current] = sections[current] || [];
      if (heading.rest) sections[current].push(heading.rest);
      continue;
    }
    if (current && sections[current].length < 25) sections[current].push(normaliseLine(line) || line);
  }
  return Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, v.join('\n').trim()]));
}

const TITLE_RE = /\b(biomedical engineer|clinical engineer|field service engineer|service engineer|medical equipment technician|biomedical technician|clinical support|application specialist|sales engineer|quality engineer|maintenance engineer|hospital engineer|technician|engineer)\b/i;
const DEGREE_RE = /\b(b\.?\s?e\.?|b\.?\s?tech|b\.?\s?sc|m\.?\s?e\.?|m\.?\s?tech|m\.?\s?sc|diploma|bachelor|master|degree|ph\.?\s?d)\b/i;
const INSTITUTION_RE = /\b(college|university|institute|institution|school|academy|polytechnic)\b/i;

export function parseResumeFields(text) {
  const t = cleanText(String(text || '').slice(0, 60000));
  const email = (t.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i) || [''])[0];
  const phoneCandidates = t.match(/\+?\d[\d\s()-]{7,20}\d/g) || [];
  const phone = (phoneCandidates.find(c => {
    const digits = c.replace(/\D/g, '');
    return digits.length >= 10 && digits.length <= 15;
  }) || '').trim();
  const lines = t.split('\n').map(l => normaliseLine(l)).filter(Boolean);

  // Name: first name-like line near the top (not a title/heading/contact line).
  let fullName = '', headline = '';
  for (const line of lines.slice(0, 8)) {
    if (/resume|curriculum|\bcv\b/i.test(line)) continue;
    if (/@|https?:|www\.|\d{4,}/.test(line)) continue;
    if (classifyHeading(line)) continue;
    if (!fullName && TITLE_RE.test(line) && line.split(/\s+/).length <= 6) { headline = headline || line; continue; }
    if (!fullName && /^[A-Za-z][A-Za-z.'-]+(?: [A-Za-z][A-Za-z.'-]+){0,3}$/.test(line)
        && !TITLE_RE.test(line)) { fullName = line; continue; }
    if (fullName && !headline && TITLE_RE.test(line) && line.length <= 70) headline = line;
  }
  if (!headline) {
    const titleLine = lines.slice(0, 10).find(l => TITLE_RE.test(l) && l.length <= 70
      && !/@|\d{4,}/.test(l) && l !== fullName);
    if (titleLine) headline = titleLine;
  }
  // Title-case an ALL-CAPS name for display.
  if (fullName && fullName === fullName.toUpperCase()) {
    fullName = fullName.toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
  }

  const sections = splitSections(t);

  // Fallbacks when no heading was recognised: verbatim lines that clearly
  // belong to education / experience (never invented, just relocated).
  let education = sections.education || '';
  if (!education) {
    const eduLines = lines.filter(l => (DEGREE_RE.test(l) || INSTITUTION_RE.test(l))
      && l.length <= 160 && !/@/.test(l));
    education = [...new Set(eduLines)].slice(0, 6).join('\n');
  }
  let experience = sections.experience || '';
  if (!experience) {
    const expLines = lines.filter(l =>
      (/\b(19|20)\d{2}\s*[-–—]\s*((19|20)\d{2}|present|till date|current)\b/i.test(l)
        || (TITLE_RE.test(l) && /\b(at|hospital|clinic|medical|healthcare|technologies|solutions|service)\b/i.test(l)))
      && l.length <= 200 && !/@/.test(l) && l !== headline);
    experience = [...new Set(expLines)].slice(0, 8).join('\n');
  }

  const lower = t.toLowerCase();
  const detected = SKILL_KEYWORDS.filter(k => lower.includes(k));
  const skillSection = (sections.skills || '').replace(/\n/g, ', ')
    .split(',').map(s => s.trim()).filter(s => s && s.length <= 60);
  const skills = [...new Set([...skillSection, ...detected])].join(', ');

  return {
    full_name: fullName,
    headline,
    email,
    phone,
    about: sections.about || '',
    education,
    experience,
    internships: sections.internships || '',
    skills,
    keywords: detected.join(', '),
  };
}
