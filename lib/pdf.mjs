// Minimal hand-rolled PDF generator (no dependency) for the ATS resume.
// Single column, standard headings, real selectable text (Helvetica),
// A4, multi-page. Purple header band + purple section headings with rules,
// footer on every page. Text is WinAnsi-safe: unsupported characters are
// mapped to plain equivalents so the file always opens cleanly.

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

const PURPLE = '0.427 0.157 0.851';      // #6d28d9
const PURPLE_DARK = '0.298 0.114 0.584'; // #4c1d95
const INK = '0.13 0.13 0.16';
const GREY = '0.45 0.45 0.50';
const LAVENDER = '0.88 0.83 0.98';

// blocks: [{text, size, bold, gapBefore, rule, color, bullet}]
// header: {name, headline, contact} drawn as a purple band on page 1.
export function buildPdf(blocks, title = 'Resume', header = null) {
  const PAGE_W = 595, PAGE_H = 842, MARGIN = 48, BOTTOM = 56;
  const pages = [];
  let ops = [], y = PAGE_H - MARGIN;
  const textOp = (str, x, yy, size, bold, color) =>
    `BT ${color} rg /${bold ? 'F2' : 'F1'} ${size} Tf ${x} ${yy.toFixed(1)} Td (${pdfSafe(str)}) Tj ET`;
  const footer = (pageNo, total) => {
    ops.push(`0.5 w 0.85 0.82 0.92 RG ${MARGIN} 44 m ${PAGE_W - MARGIN} 44 l S`);
    ops.push(textOp('Generated via Biomedical Job Portal', MARGIN, 32, 8, false, GREY));
    const label = total > 1 ? `Page ${pageNo} of ${total}` : '';
    if (label) ops.push(textOp(label, PAGE_W - MARGIN - label.length * 4.2, 32, 8, false, GREY));
  };
  const newPage = () => { pages.push(ops); ops = []; y = PAGE_H - MARGIN; };

  if (header) {
    const bandH = header.contact ? 112 : 92;
    ops.push(`${PURPLE_DARK} rg 0 ${PAGE_H - bandH} ${PAGE_W} ${bandH} re f`);
    ops.push(`${PURPLE} rg 0 ${PAGE_H - bandH} ${PAGE_W} 5 re f`);
    let hy = PAGE_H - 44;
    for (const line of wrap(header.name || 'Your Name', 34)) {
      ops.push(textOp(line, MARGIN, hy, 22, true, '1 1 1')); hy -= 24;
    }
    if (header.headline) { ops.push(textOp(header.headline, MARGIN, hy + 6, 12, true, LAVENDER)); hy -= 17; }
    if (header.contact) ops.push(textOp(header.contact, MARGIN, hy + 4, 9.5, false, LAVENDER));
    y = PAGE_H - bandH - 22;
  }

  for (const block of blocks) {
    const size = block.size || 10.5;
    const leading = size * 1.42;
    const indent = block.bullet ? 14 : 0;
    const maxChars = Math.floor((PAGE_W - MARGIN * 2 - indent) / (size * 0.5));
    y -= block.gapBefore || 0;
    const lines = block.bullet
      ? String(block.text || '').split('\n').map(s => s.trim()).filter(Boolean)
          .flatMap(item => wrap(item.replace(/^[-*•]\s*/, ''), maxChars - 2)
            .map((l, i) => (i === 0 ? '•  ' + l : '   ' + l)))
      : wrap(block.text, maxChars);
    for (const line of lines) {
      if (y - leading < BOTTOM) newPage();
      y -= leading;
      ops.push(textOp(line, MARGIN + indent, y, size, block.bold, block.color || INK));
    }
    if (block.rule) {
      if (y - 10 < BOTTOM) newPage();
      y -= 5;
      ops.push(`0.9 w ${PURPLE} RG ${MARGIN} ${y.toFixed(1)} m ${PAGE_W - MARGIN} ${y.toFixed(1)} l S`);
      y -= 5;
    }
  }
  pages.push(ops);
  const total = pages.length;
  const pageContents = pages.map((pageOps, i) => {
    ops = pageOps; footer(i + 1, total); return pageOps.join('\n');
  });

  const objects = [];
  const add = (body) => { objects.push(body); return objects.length; }; // 1-based
  const catalogId = 1, pagesId = 2, fontId = 3, fontBoldId = 4;
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[fontId - 1] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[fontBoldId - 1] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  const pageIds = [];
  for (const content of pageContents) {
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
  const blocks = [];
  const section = (heading, body, bullet = false) => {
    if (!body || !String(body).trim()) return;
    blocks.push({ text: heading, size: 12.5, bold: true, gapBefore: 16, rule: true, color: PURPLE_DARK });
    blocks.push({ text: body, size: 10.5, gapBefore: 3, bullet });
  };
  section('PROFESSIONAL SUMMARY', p.about);
  const skills = [...new Map(String((p.skills || '') + ',' + (p.keywords || ''))
    .split(',').map(s => s.trim()).filter(Boolean)
    .map(s => [s.toLowerCase(), s])).values()];
  section('SKILLS', skills.join(' | '));
  section('WORK EXPERIENCE', p.experience, true);
  section('INTERNSHIPS AND TRAINING', p.internships, true);
  section('EDUCATION', p.education, true);
  const header = {
    name: p.full_name || 'Your Name',
    headline: p.headline || '',
    contact: [p.phone, userEmail || p.email, p.location].filter(Boolean).join('  |  '),
  };
  return buildPdf(blocks, `${p.full_name || 'Resume'} - Resume`, header);
}
