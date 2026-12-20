// Unit tests: resume extraction (Vinoth-style structure), ATS PDF,
// experience parsing/filtering.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseResumeFields, extractResumeText } from '../lib/extract.mjs';
import { buildPdf, buildAtsResumePdf } from '../lib/pdf.mjs';
import { atsScore } from '../lib/match.mjs';
import { parseExperience, experienceMatches } from '../lib/experience.mjs';

// Resembling Vinoth's structure: name + title on top, college/education in
// its own section, work experience separate, variant heading names.
const RESUME = [
  'VINOTH KUMAR',
  'Biomedical Engineer',
  'Chennai, India | +91 98765 43210 | vinoth@example.com',
  '',
  'Professional Summary',
  'Biomedical engineer with 3 years of hospital equipment maintenance experience.',
  '',
  'Educational Qualification',
  'BE Biomedical Engineering',
  'ABC College of Engineering, Anna University, Chennai (2018-2022)',
  'CGPA 8.4',
  '',
  'Work Experience',
  'Biomedical Engineer, City Hospital, Chennai (2022 - Present)',
  'Maintained 150+ devices across 3 hospitals: ventilators, patient monitors, infusion pumps.',
  'Preventive maintenance and calibration of ICU equipment.',
  '',
  'Internship',
  'Intern, MedTech Service Centre, 6 months',
  '',
  'Technical Skills',
  'ventilator, patient monitor, calibration, preventive maintenance, ecg, infusion pump, defibrillator, field service',
].join('\n');

test('resume extraction fills name, headline, education, experience', () => {
  const f = parseResumeFields(RESUME);
  assert.equal(f.full_name, 'Vinoth Kumar');
  assert.equal(f.headline, 'Biomedical Engineer');
  assert.equal(f.email, 'vinoth@example.com');
  assert.match(f.phone, /98765/);
  assert.match(f.education, /ABC College of Engineering/);
  assert.match(f.education, /BE Biomedical/);
  assert.match(f.experience, /City Hospital/);
  assert.match(f.experience, /150\+ devices/);
  assert.match(f.internships, /MedTech/);
  assert.match(f.skills, /ventilator/);
  assert.match(f.about, /3 years/);
});

test('inline and numbered headings also extract', () => {
  const f = parseResumeFields([
    'Vinoth Kumar', 'Field Service Engineer', 'vinoth@example.com', '+91 98765 43210',
    '1. Education: BE Biomedical Engineering, XYZ College, 2022',
    '2. Professional Experience',
    'Field Service Engineer at MedServe, Dubai, 2023-2025',
  ].join('\n'));
  assert.match(f.education, /XYZ College/);
  assert.match(f.experience, /MedServe/);
  assert.equal(f.headline, 'Field Service Engineer');
});

test('PDF resume text extraction round-trips into fields', () => {
  const pdf = buildPdf(RESUME.split('\n').filter(Boolean).map(text => ({ text })));
  const text = extractResumeText(pdf, 'resume.pdf', 'application/pdf');
  const f = parseResumeFields(text);
  assert.match(f.education, /ABC College/);
  assert.match(f.experience, /City Hospital/);
  assert.equal(f.headline, 'Biomedical Engineer');
});

test('ATS resume is a real PDF and complete profile scores 90+', () => {
  const profile = {
    full_name: 'Vinoth Kumar', headline: 'Biomedical Engineer',
    phone: '+91 98765 43210', location: 'Chennai, India',
    about: 'Biomedical engineer with 3 years of hospital equipment maintenance experience across ICU devices.',
    education: 'BE Biomedical Engineering, ABC College, 2022',
    experience: 'Biomedical Engineer, City Hospital, 2022-2025. Maintained 150+ devices across 3 hospitals.',
    internships: 'Intern, MedTech Service Centre, 6 months',
    skills: 'ventilator, patient monitor, calibration, preventive maintenance, ecg, infusion pump, defibrillator, field service',
    keywords: 'biomedical, clinical engineering',
    resume_file_id: 'x', email: 'vinoth@example.com',
  };
  const pdf = buildAtsResumePdf(profile, 'vinoth@example.com');
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.match(pdf.toString('latin1'), /%%EOF/);
  assert.match(pdf.toString('latin1'), /WORK EXPERIENCE/);
  assert.ok(atsScore(profile).score >= 90, `score ${atsScore(profile).score}`);
  // selectable text: our own extractor can read it back
  assert.match(extractResumeText(pdf, 'ats.pdf', 'application/pdf'), /VINOTH KUMAR/);
});

test('experience parsing + bucket filtering', () => {
  assert.equal(parseExperience({ qualification: 'BE, 2+ years experience' }).experience_label, '2+ years');
  assert.equal(parseExperience({ description: 'Requires 3-5 years experience in ICU.' }).experience_label, '3-5 years');
  assert.equal(parseExperience({ description: 'Minimum 5 years in field service.' }).experience_label, '5+ years');
  assert.equal(parseExperience({ description: 'Freshers can apply. Entry level role.' }).experience_label, 'Fresher (0-1 years)');
  assert.equal(parseExperience({ description: 'Great team, founded 10 years ago.' }).experience_label, 'Not stated');
  assert.equal(experienceMatches(parseExperience({ description: '2+ years experience' }), '1-3'), true);
  assert.equal(experienceMatches(parseExperience({ description: 'Minimum 5 years experience' }), '1-3'), false);
  assert.equal(experienceMatches(parseExperience({ description: 'No figure here' }), 'fresher'), false);
  assert.equal(experienceMatches(parseExperience({ description: 'No figure here' }), ''), true);
});

test('malformed / compressed / truncated PDFs never throw', async () => {
  const zlib = await import('node:zlib');
  const content = 'BT /F1 12 Tf (Vinoth Kumar) Tj ET';
  const flate = Buffer.from('%PDF-1.4\n1 0 obj<</Filter/FlateDecode>>stream\n' +
    zlib.deflateSync(content).toString('latin1') + '\nendstream endobj %%EOF', 'latin1');
  assert.match(extractResumeText(flate, 'r.pdf', 'application/pdf'), /Vinoth Kumar/);
  const cases = [
    Buffer.from('%PDF-1.7 garbage \x00\xff stream\n' + 'x'.repeat(1000) + '\nendstream'),
    Buffer.from('%PDF-1.4\n1 0 obj<</Length 999>>stream\nBT (Vinoth) Tj'), // truncated
    Buffer.from('%PDF-1.5\n5 0 obj<</Type/ObjStm/Filter/FlateDecode>>stream\n' +
      zlib.deflateSync(Buffer.alloc(5000, 65)).toString('latin1') + '\nendstream endobj', 'latin1'),
    // decompression bomb-ish: ~14 MB of content-stream text, must stay bounded
    Buffer.from('%PDF-1.4 stream\n' +
      zlib.deflateSync('BT ' + '(a) Tj '.repeat(2000000) + ' ET').toString('latin1') +
      '\nendstream', 'latin1'),
    Buffer.alloc(0),
  ];
  for (const b of cases) {
    const txt = extractResumeText(b, 'Copy of Vinoth_S.pdf', 'application/octet-stream');
    assert.equal(typeof txt, 'string');
    if (txt) assert.equal(typeof parseResumeFields(txt).full_name, 'string');
  }
  // malformed DOCX also returns empty instead of throwing
  assert.equal(extractResumeText(Buffer.from('PK\x03\x04' + 'y'.repeat(500)), 'r.docx', ''), '');
});
