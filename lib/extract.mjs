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
// Subset-font PDFs (LibreOffice, Word, Canva…) do NOT store ASCII: strings
// hold glyph codes (often 1-byte, e.g. <010203> = "VIN") and each font's
// /ToUnicode CMap maps codes back to Unicode. So: parse ToUnicode CMaps
// (bfchar + bfrange), resolve /Fx resource names -> font -> CMap, track the
// current font via Tf while walking content streams, and decode with it.
function pdfStringDecode(x) {
  return x
    .replace(/\\([0-7]{1,3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)))
    .replace(/\\n/g, '\n').replace(/\\r/g, '').replace(/\\t/g, ' ')
    .replace(/\\([()\\])/g, '$1');
}
const MAX_STREAM_BYTES = 1024 * 1024; // decompressed cap per stream
const MAX_EXTRACT_CHARS = 200000;
const MAX_CMAP_ENTRIES = 70000;

// ToUnicode destination hex is UTF-16BE (may be several code units, e.g.
// ligatures / surrogate pairs); short forms are a single code point.
function cmapDstDecode(hex) {
  if (hex.length >= 4 && hex.length % 4 === 0) {
    let out = '';
    for (let i = 0; i < hex.length; i += 4) out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
    return out;
  }
  const cp = parseInt(hex, 16);
  return cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
}
function parseToUnicode(s) {
  let codeLen = 2;
  const cs = s.match(/begincodespacerange([\s\S]*?)endcodespacerange/);
  const first = cs && cs[1].match(/<([0-9A-Fa-f]+)>/);
  if (first) codeLen = Math.max(1, Math.min(4, first[1].length / 2));
  const map = new Map();
  for (const block of s.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const e of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      if (map.size >= MAX_CMAP_ENTRIES) break;
      map.set(parseInt(e[1], 16), cmapDstDecode(e[2]));
      if (e[1].length / 2 > codeLen) codeLen = e[1].length / 2;
    }
  }
  for (const block of s.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const e of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(\[[\s\S]*?\]|<[0-9A-Fa-f]+>)/g)) {
      const lo = parseInt(e[1], 16), hi = parseInt(e[2], 16);
      if (hi < lo || hi - lo > MAX_CMAP_ENTRIES) continue;
      if (e[1].length / 2 > codeLen) codeLen = e[1].length / 2;
      if (e[3].startsWith('[')) { // array form: one destination per code
        const dsts = [...e[3].matchAll(/<([0-9A-Fa-f]+)>/g)];
        dsts.forEach((d, i) => { if (map.size < MAX_CMAP_ENTRIES) map.set(lo + i, cmapDstDecode(d[1])); });
      } else { // range form: destination increments with the code
        const baseHex = e[3].slice(1, -1);
        const base = cmapDstDecode(baseHex);
        for (let code = lo; code <= hi && map.size < MAX_CMAP_ENTRIES; code++) {
          map.set(code, base.slice(0, -1) +
            String.fromCharCode(base.charCodeAt(base.length - 1) + (code - lo)));
        }
      }
    }
  }
  return map.size ? { codeLen, map } : null;
}
function decodeWithCmap(bytes, cmap) {
  let out = '';
  for (let i = 0; i + cmap.codeLen <= bytes.length; i += cmap.codeLen) {
    let code = 0;
    for (let j = 0; j < cmap.codeLen; j++) code = code * 256 + bytes[i + j];
    out += cmap.map.get(code) ?? '';
  }
  return out;
}

function extractPdfText(buf) {
  const raw = buf.toString('latin1');

  // Object dictionaries (text before each object's stream/endobj): find font
  // objects, their /ToUnicode refs, and /Fx resource-name -> font mappings.
  const dicts = [];
  for (const m of raw.matchAll(/(?:^|\n)(\d+)\s+\d+\s+obj\b/g)) {
    const start = m.index + m[0].length;
    const slice = raw.slice(start, start + 20000);
    const end = slice.search(/\bstream\r?\n|\bendobj\b/);
    dicts.push([Number(m[1]), end >= 0 ? slice.slice(0, end) : slice]);
    if (dicts.length > 5000) break;
  }
  const fontToUnicode = new Map(); // font obj -> ToUnicode obj (or null)
  for (const [obj, dict] of dicts) {
    if (/\/Type\s*\/Font\b|\/BaseFont\b/.test(dict)) {
      const tu = dict.match(/\/ToUnicode\s+(\d+)\s+\d+\s+R/);
      fontToUnicode.set(obj, tu ? Number(tu[1]) : null);
    }
  }

  // Collect bounded, decompressed streams with their object numbers.
  const streams = [];
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m;
  while ((m = streamRe.exec(raw)) !== null && streams.length <= 200) {
    let data = Buffer.from(m[1], 'latin1');
    if (data.length > 4 * 1024 * 1024) continue;
    try { data = zlib.inflateSync(data, { maxOutputLength: MAX_STREAM_BYTES }); }
    catch {
      // Not flate (or decompresses past the cap): only use it raw if small.
      if (data.length > MAX_STREAM_BYTES) continue;
    }
    const before = raw.slice(Math.max(0, m.index - 2000), m.index);
    const headers = [...before.matchAll(/(?:^|\n)(\d+)\s+\d+\s+obj\b/g)];
    streams.push({ obj: headers.length ? Number(headers[headers.length - 1][1]) : -1,
      text: data.toString('latin1') });
  }

  const cmapByObj = new Map();
  for (const st of streams) {
    if (st.text.includes('begincmap')) {
      const cmap = parseToUnicode(st.text);
      if (cmap) cmapByObj.set(st.obj, cmap);
    }
  }
  // /Fx name -> CMap (null = known font without ToUnicode: plain encoding).
  const fontNameCmap = new Map();
  for (const [, dict] of dicts) {
    for (const r of dict.matchAll(/\/([A-Za-z][\w]*)\s+(\d+)\s+\d+\s+R/g)) {
      const fontObj = Number(r[2]);
      if (fontToUnicode.has(fontObj)) {
        const tu = fontToUnicode.get(fontObj);
        fontNameCmap.set(r[1], tu !== null ? (cmapByObj.get(tu) || null) : null);
      }
    }
  }
  // Fallback when a Tf name cannot be resolved: merged CMaps, but only if
  // they share a code length (otherwise decoding would be guesswork).
  let mergedCmap = null;
  const allCmaps = [...cmapByObj.values()];
  if (allCmaps.length && allCmaps.every(c => c.codeLen === allCmaps[0].codeLen)) {
    const map = new Map();
    for (const c of allCmaps) for (const [k, v] of c.map) if (!map.has(k)) map.set(k, v);
    mergedCmap = { codeLen: allCmaps[0].codeLen, map };
  }

  const parts = [];
  let totalChars = 0;
  for (const st of streams) {
    const s = st.text;
    if (totalChars > MAX_EXTRACT_CHARS) break;
    if (!s.includes('BT') || s.includes('begincmap')) continue;
    // Content streams are printable text; binary (font/image) streams that
    // merely contain the bytes "BT" are skipped.
    let control = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if ((c < 9 || (c > 13 && c < 32) || c === 127) && ++control > s.length * 0.05) break;
    }
    if (control > s.length * 0.05) continue;
    // Walk in order: Tf selects the font/CMap; literal (text) and hex
    // <74657874> strings decode through it; TJ kerning gaps become spaces;
    // a new y (Td/Tm) starts a new line, fragments on the same y join
    // (LibreOffice splits words/headings across BT blocks at the same y).
    const tokenRe = /\/([A-Za-z][\w]*)\s+-?[\d.]+\s+Tf\b|(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+Tm\b|(-?[\d.]+)\s+(-?[\d.]+)\s+T[dD]\b|\bBT\b|\bET\b|\bT\*|\((?:\\.|[^\\()])*\)|<([0-9A-Fa-f\s]+)>|(-?\d+(?:\.\d+)?)(?=\s*[<(\]])/g;
    let t, line = '', tokens = 0;
    let cmap = mergedCmap, posSetInBT = false, curY = null, lastFragX = null;
    const flush = () => { if (line.trim()) { parts.push(line.trim()); totalChars += line.length; } line = ''; };
    const moveTo = (x, y) => { // absolute position (first Td/Tm inside BT)
      if (line.trim() && curY !== null && Math.abs(y - curY) > 2) flush();
      else if (line && !line.endsWith(' ') && lastFragX !== null &&
               Math.abs(x - lastFragX) > 2 && curY !== null && Math.abs(y - curY) <= 2) line += ' ';
      curY = y; lastFragX = x;
    };
    while ((t = tokenRe.exec(s)) !== null) {
      if (++tokens > 100000 || totalChars > MAX_EXTRACT_CHARS) break;
      if (line.length > 2000) flush();
      if (t[1] !== undefined) { // /Fx size Tf
        cmap = fontNameCmap.has(t[1]) ? fontNameCmap.get(t[1]) : mergedCmap;
      } else if (t[2] !== undefined) { // Tm: e f = position
        moveTo(parseFloat(t[6]), parseFloat(t[7])); posSetInBT = true;
      } else if (t[8] !== undefined) { // Td / TD
        const dx = parseFloat(t[8]), dy = parseFloat(t[9]);
        if (!posSetInBT) { moveTo(dx, dy); posSetInBT = true; }
        else if (Math.abs(dy) > 1) { flush(); curY = (curY ?? 0) + dy; lastFragX = dx; }
        else if (line && !line.endsWith(' ') && dx > 2) line += ' ';
      } else if (t[0] === 'BT') { posSetInBT = false; }
      else if (t[0] === 'ET') { posSetInBT = false; }
      else if (t[0] === 'T*') { flush(); }
      else if (t[0].startsWith('(')) {
        const str = pdfStringDecode(t[0].slice(1, -1));
        line += cmap
          ? decodeWithCmap([...str].map(c => c.charCodeAt(0) & 0xff), cmap)
          : str;
      } else if (t[10] !== undefined) {
        let hex = t[10].replace(/\s+/g, '');
        if (hex.length % 2) hex += '0';
        if (hex.length >= 2) {
          const bytes = [];
          for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
          if (cmap) line += decodeWithCmap(bytes, cmap);
          else {
            const decoded = String.fromCharCode(...bytes);
            // Skip colour/ID hex blobs: only keep plausible text.
            if (/^[\x20-\x7E]+$/.test(decoded)) line += decoded;
          }
        }
      } else if (t[11] !== undefined) { // TJ kerning number
        if (parseFloat(t[11]) <= -120 && line && !line.endsWith(' ')) line += ' ';
      }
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
  ['skills', ['technical skills', 'soft skills', 'key skills', 'core skills', 'skills and abilities',
    'skills', 'competencies', 'core competencies', 'technical expertise',
    'areas of expertise', 'expertise', 'software skills', 'computer skills']],
  ['about', ['professional summary', 'career summary', 'summary', 'profile summary',
    'career objective', 'objective', 'about me', 'about', 'profile']],
  ['other', ['projects', 'project', 'certifications', 'certification', 'certificates',
    'achievements', 'awards', 'publications', 'references', 'languages', 'interests',
    'hobbies', 'personal details', 'personal information', 'declaration',
    'strengths', 'key strengths', 'roles and responsibilities', 'responsibilities',
    'tools & equipment', 'tools and equipment', 'extra curricular activities',
    'extracurricular activities']],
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
    if (!fullName && /^[A-Za-z][A-Za-z.'-]*(?: [A-Za-z][A-Za-z.'-]*){0,3}$/.test(line)
        && !TITLE_RE.test(line)) { fullName = line; continue; }
    if (fullName && !headline && TITLE_RE.test(line) && line.length <= 70) headline = line;
  }
  if (!headline) {
    const titleLine = lines.slice(0, 10).find(l => TITLE_RE.test(l) && l.length <= 70
      && !/@|\d{4,}/.test(l) && l !== fullName);
    if (titleLine) headline = titleLine;
  }
  if (!headline) {
    // No title line, but the summary names the role ("Motivated Biomedical
    // Engineer with 1+ year…"): use that role phrase as the headline.
    for (const line of lines.slice(0, 12)) {
      const m = line.match(TITLE_RE);
      if (m && line !== fullName && !/@/.test(line)) {
        headline = m[0].toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
        break;
      }
    }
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
