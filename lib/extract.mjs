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

// --- PDF: extract text from FlateDecode streams (Tj / TJ operators) ---
function extractPdfText(buf) {
  const raw = buf.toString('latin1');
  const parts = [];
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m;
  while ((m = streamRe.exec(raw)) !== null) {
    let data = Buffer.from(m[1], 'latin1');
    try { data = zlib.inflateSync(data); } catch { /* uncompressed stream */ }
    const s = data.toString('latin1');
    if (!s.includes('BT')) continue;
    // (text) Tj  and  [(te) 10 (xt)] TJ
    const tjRe = /\((?:\\.|[^\\()])*\)\s*Tj|\[(?:[^\]])*\]\s*TJ/g;
    let t;
    while ((t = tjRe.exec(s)) !== null) {
      const strings = t[0].match(/\((?:\\.|[^\\()])*\)/g) || [];
      const line = strings.map(x => x.slice(1, -1)
        .replace(/\\n/g, '\n').replace(/\\r/g, '').replace(/\\t/g, ' ')
        .replace(/\\([()\\])/g, '$1')).join('');
      if (line.trim()) parts.push(line);
    }
    // Td / T* line breaks: approximate with newlines between text blocks
    if (parts.length) parts.push('\n');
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
  const count = buf.readUInt16LE(eocd + 10);
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (name === 'word/document.xml') {
      const lNameLen = buf.readUInt16LE(localOffset + 26);
      const lExtraLen = buf.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + lNameLen + lExtraLen;
      const comp = buf.subarray(start, start + compSize);
      const xml = (method === 8 ? zlib.inflateRawSync(comp) : comp).toString('utf8');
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

function section(text, headings) {
  const lines = text.split('\n');
  const isHeading = (line) => {
    const l = line.trim().toLowerCase().replace(/[:\-]+$/, '');
    return l.length > 2 && l.length < 45 && headings.some(h => l === h || l.startsWith(h + ' '));
  };
  const anyHeading = /^(education|experience|work experience|employment|internships?|training|skills|technical skills|projects|certifications?|summary|objective|profile|achievements|publications|references|languages|interests)\b/i;
  let collecting = false;
  const out = [];
  for (const line of lines) {
    if (isHeading(line)) { collecting = true; continue; }
    if (collecting && anyHeading.test(line.trim())) break;
    if (collecting && line.trim()) out.push(line.trim());
    if (out.length >= 12) break;
  }
  return out.join('\n');
}

export function parseResumeFields(text) {
  const t = cleanText(text);
  const email = (t.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i) || [''])[0];
  const phoneCandidates = t.match(/\+?\d[\d\s()-]{7,}\d/g) || [];
  const phone = (phoneCandidates.find(c => {
    const digits = c.replace(/\D/g, '');
    return digits.length >= 10 && digits.length <= 15;
  }) || '').trim();
  const lines = t.split('\n').map(l => l.trim()).filter(Boolean);
  let fullName = '';
  for (const line of lines.slice(0, 6)) {
    if (/resume|curriculum|cv\b|profile/i.test(line)) continue;
    if (/@|https?:|www\.|\d{5,}/.test(line)) continue;
    if (/^[A-Za-z][A-Za-z.'-]+(?: [A-Za-z][A-Za-z.'-]+){1,3}$/.test(line)) { fullName = line; break; }
  }
  const lower = t.toLowerCase();
  const skills = SKILL_KEYWORDS.filter(k => lower.includes(k));
  return {
    full_name: fullName,
    email,
    phone,
    education: section(t, ['education', 'academic background', 'qualifications']),
    experience: section(t, ['experience', 'work experience', 'employment history', 'professional experience']),
    internships: section(t, ['internship', 'internships', 'training', 'industrial training']),
    skills: skills.join(', '),
    keywords: skills.join(', '),
  };
}
