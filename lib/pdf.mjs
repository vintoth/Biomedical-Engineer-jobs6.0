// Minimal hand-rolled PDF generator (no dependency) for the ATS resume.
// Single column, standard headings, real selectable text (Helvetica),
// A4, multi-page. Text is WinAnsi-safe: unsupported characters are mapped
// to plain equivalents so the file always opens cleanly.

function pdfSafe(s) {
  return String(s ?? '')
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-').replace(/•/g, '-').replace(/₹/g, 'Rs. ')
    .replace(/[^\x20-\x7E\xA0-\xFF\n]/g, '')
    .replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}
function wrap(text, maxChars) {
  const out = [];
  for (const rawLine of String(text || '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    let cur = '';
    for (const word of line.split(/\s+/)) {
      if (cur && (cur + ' ' + word).length > maxChars) { out.push(cur); cur = word; }
      else cur = cur ? cur + ' ' + word : word;
      while (cur.length > maxChars) { out.push(cur.slice(0, maxChars)); cur = cur.slice(maxChars); }
    }
    if (cur) out.push(cur);
  }
  return out;
}

// blocks: [{text, size, bold, gapBefore, rule}] -> PDF Buffer
export function buildPdf(blocks, title = 'Resume') {
  const PAGE_W = 595, PAGE_H = 842, MARGIN = 48, BOTTOM = 48;
  const pages = [];
  let ops = [], y = PAGE_H - MARGIN;
  const newPage = () => { pages.push(ops.join('\n')); ops = []; y = PAGE_H - MARGIN; };
  for (const block of blocks) {
    const size = block.size || 10.5;
    const leading = size * 1.35;
    const maxChars = Math.floor((PAGE_W - MARGIN * 2) / (size * 0.52));
    y -= block.gapBefore || 0;
    for (const line of wrap(block.text, maxChars)) {
      if (y - leading < BOTTOM) newPage();
      y -= leading;
      ops.push(`BT /${block.bold ? 'F2' : 'F1'} ${size} Tf ${MARGIN} ${y.toFixed(1)} Td (${pdfSafe(line)}) Tj ET`);
    }
    if (block.rule) {
      if (y - 8 < BOTTOM) newPage();
      y -= 6;
      ops.push(`0.5 w ${MARGIN} ${y.toFixed(1)} m ${PAGE_W - MARGIN} ${y.toFixed(1)} l S`);
      y -= 4;
    }
  }
  pages.push(ops.join('\n'));

  const objects = [];
  const add = (body) => { objects.push(body); return objects.length; }; // 1-based
  const catalogId = 1, pagesId = 2, fontId = 3, fontBoldId = 4;
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[fontId - 1] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[fontBoldId - 1] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  const pageIds = [];
  for (const content of pages) {
    const contentId = add(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
    const pageId = add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
      `/Resources << /Font << /F1 ${fontId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    pageIds.push(pageId);
  }
  const infoId = add(`<< /Title (${pdfSafe(title)}) /Producer (Biomedical Job Portal) >>`);
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map(id => id + ' 0 R').join(' ')}] /Count ${pageIds.length} >>`;

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((body, i) => {
    offsets[i + 1] = Buffer.byteLength(pdf, 'latin1');
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefAt = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

// ATS-friendly resume PDF from real profile data only (nothing invented).
export function buildAtsResumePdf(profile, userEmail) {
  const p = profile || {};
  const blocks = [
    { text: (p.full_name || 'Your Name').toUpperCase(), size: 18, bold: true },
  ];
  if (p.headline) blocks.push({ text: p.headline, size: 11.5, bold: true, gapBefore: 2 });
  const contact = [p.phone, userEmail, p.location].filter(Boolean).join(' | ');
  if (contact) blocks.push({ text: contact, size: 10, gapBefore: 2 });
  const section = (heading, body) => {
    if (!body || !String(body).trim()) return;
    blocks.push({ text: heading, size: 12, bold: true, gapBefore: 14, rule: true });
    blocks.push({ text: body, size: 10.5, gapBefore: 4 });
  };
  section('PROFESSIONAL SUMMARY', p.about);
  const skills = [...new Map(String((p.skills || '') + ',' + (p.keywords || ''))
    .split(',').map(s => s.trim()).filter(Boolean)
    .map(s => [s.toLowerCase(), s])).values()];
  section('SKILLS', skills.join(', '));
  section('WORK EXPERIENCE', p.experience);
  section('INTERNSHIPS AND TRAINING', p.internships);
  section('EDUCATION', p.education);
  return buildPdf(blocks, `${p.full_name || 'Resume'} - Resume`);
}
