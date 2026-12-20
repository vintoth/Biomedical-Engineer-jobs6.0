// Job data normalization: country names + portal category taxonomy.
// Imported feeds mix ISO codes ("CA"), aliases ("UAE", "UK") and blanks,
// and generic categories ("Engineering", "Healthcare"). Normalizing at
// import (plus a startup migration for existing rows) keeps the country
// filter deduped and categories inside the portal taxonomy.

export const TAXONOMY = [
  'Biomedical Engineer', 'Field Service', 'Medical Equipment',
  'Clinical Support', 'Research', 'Manufacturing & QA', 'Healthcare Technology',
];

const COUNTRY_CODES = {
  IN: 'India', AE: 'United Arab Emirates', SA: 'Saudi Arabia', QA: 'Qatar',
  KW: 'Kuwait', OM: 'Oman', BH: 'Bahrain', US: 'United States',
  USA: 'United States', GB: 'United Kingdom', UK: 'United Kingdom',
  CA: 'Canada', ES: 'Spain', JP: 'Japan', KR: 'South Korea', IE: 'Ireland',
  IT: 'Italy', SG: 'Singapore', MY: 'Malaysia', AU: 'Australia',
  DE: 'Germany', FR: 'France', NL: 'Netherlands', CH: 'Switzerland',
  CN: 'China', PK: 'Pakistan', BD: 'Bangladesh', LK: 'Sri Lanka',
  NP: 'Nepal', PH: 'Philippines', ID: 'Indonesia', TH: 'Thailand',
  VN: 'Vietnam', NZ: 'New Zealand', ZA: 'South Africa', NG: 'Nigeria',
  KE: 'Kenya', EG: 'Egypt', TR: 'Turkey', PL: 'Poland', SE: 'Sweden',
  NO: 'Norway', DK: 'Denmark', FI: 'Finland', BE: 'Belgium',
  AT: 'Austria', PT: 'Portugal', GR: 'Greece', CZ: 'Czech Republic',
  HU: 'Hungary', RO: 'Romania', IL: 'Israel', JO: 'Jordan',
  LB: 'Lebanon', IQ: 'Iraq', IR: 'Iran', BR: 'Brazil', MX: 'Mexico',
  AR: 'Argentina', CL: 'Chile', CO: 'Colombia', PE: 'Peru',
  HK: 'Hong Kong', TW: 'Taiwan', RU: 'Russia', UA: 'Ukraine',
  UG: 'Uganda', TZ: 'Tanzania', ET: 'Ethiopia', GH: 'Ghana',
};

const COUNTRY_ALIASES = {
  'uae': 'United Arab Emirates',
  'united arab emirates (uae)': 'United Arab Emirates',
  'ksa': 'Saudi Arabia',
  'kingdom of saudi arabia': 'Saudi Arabia',
  'usa': 'United States',
  'united states of america': 'United States',
  'u.s.': 'United States',
  'u.s.a.': 'United States',
  'uk': 'United Kingdom',
  'great britain': 'United Kingdom',
  'england': 'United Kingdom',
  'scotland': 'United Kingdom',
  'wales': 'United Kingdom',
  'korea': 'South Korea',
  'republic of korea': 'South Korea',
  'holland': 'Netherlands',
  'the netherlands': 'Netherlands',
  'viet nam': 'Vietnam',
  'russian federation': 'Russia',
  'czechia': 'Czech Republic',
};

// Location-text hints when country is blank. Checked in order; word-boundary
// matches so "Indiana" does not become India, etc.
const LOCATION_HINTS = [
  ['India', /\b(india|chennai|bengaluru|bangalore|hyderabad|mumbai|delhi|new delhi|pune|kolkata|ahmedabad|coimbatore|kochi|trivandrum|thiruvananthapuram|madurai|jaipur|lucknow|kanpur|nagpur|indore|bhopal|visakhapatnam|vizag|surat|vadodara|mysuru|mysore|tiruchirappalli|trichy|cuddalore|salem|pondicherry|puducherry|gurugram|gurgaon|noida|ghaziabad|faridabad|chandigarh|patna|ranchi|guwahati|bhubaneswar|thiruvananthapuram|ernakulam|thrissur|kottayam|vellore|tamil nadu|kerala|karnataka|maharashtra|telangana|andhra pradesh)\b/i],
  ['United Arab Emirates', /\b(united arab emirates|uae|dubai|abu dhabi|sharjah|ajman|ras al khaimah|fujairah|al ain)\b/i],
  ['Saudi Arabia', /\b(saudi arabia|riyadh|jeddah|dammam|khobar|al khobar|dhahran|makkah|mecca|madinah|medina|tabuk|abha|jubail|yanbu)\b/i],
  ['Qatar', /\b(qatar|doha|lusail|al wakrah|al khor)\b/i],
  ['Kuwait', /\b(kuwait|kuwait city|salmiya|hawalli|farwaniya)\b/i],
  ['Oman', /\b(oman|muscat|salalah|sohar|nizwa)\b/i],
  ['Bahrain', /\b(bahrain|manama|riffa|muharraq)\b/i],
  ['Singapore', /\bsingapore\b/i],
  ['Malaysia', /\b(malaysia|kuala lumpur|penang|johor|selangor|petaling jaya|shah alam)\b/i],
  ['United Kingdom', /\b(united kingdom|london|manchester|birmingham|leeds|glasgow|edinburgh|liverpool|bristol|sheffield|cardiff|belfast)\b/i],
  ['Canada', /\b(canada|toronto|vancouver|montreal|calgary|ottawa|edmonton|winnipeg)\b/i],
  ['Australia', /\b(australia|sydney|melbourne|brisbane|perth|adelaide|canberra)\b/i],
  ['Germany', /\b(germany|berlin|munich|hamburg|frankfurt|stuttgart|cologne|dusseldorf|düsseldorf)\b/i],
  ['China', /\b(china|shanghai|beijing|shenzhen|guangzhou|suzhou)\b/i],
  ['Japan', /\b(japan|tokyo|osaka|kyoto|yokohama)\b/i],
  ['United States', /\b(united states|usa|new york|los angeles|chicago|houston|phoenix|philadelphia|san antonio|san diego|dallas|austin|seattle|denver|boston|atlanta|miami|minneapolis|cleveland|rochester|baltimore|pittsburgh|st\. louis|saint louis|cincinnati|columbus|indianapolis|charlotte|nashville|memphis|portland|las vegas|detroit|milwaukee|kansas city|sacramento|salt lake city|san francisco|san jose|irvine|orange county)\b/i],
];

export function normalizeCountry(raw, location = '') {
  const c = String(raw ?? '').trim();
  if (c) {
    const upper = c.toUpperCase();
    if (COUNTRY_CODES[upper]) return COUNTRY_CODES[upper];
    const alias = COUNTRY_ALIASES[c.toLowerCase()];
    if (alias) return alias;
    // Title-case-ish cleanup only for all-upper/all-lower multiword values;
    // otherwise keep the source spelling (e.g. "South Korea").
    if (c === upper || c === c.toLowerCase()) {
      return c.toLowerCase().replace(/\b[a-z]/g, (m) => m.toUpperCase());
    }
    return c;
  }
  const loc = String(location ?? '');
  for (const [country, re] of LOCATION_HINTS) {
    if (re.test(loc)) return country;
  }
  return '';
}

// Category from job title keywords. Order matters: specific roles first.
const CATEGORY_RULES = [
  ['Field Service', /\b(field service|service engineer|field engineer|installation engineer|technical support engineer|support engineer|repair technician|maintenance engineer|maintenance technician)\b/i],
  ['Clinical Support', /\b(clinical (support|specialist|application|educator|trainer)|application specialist|clinical engineer|clinical engineering)\b/i],
  ['Manufacturing & QA', /\b(quality|qa\b|qc\b|regulatory|manufacturing|production|validation|compliance|iso 13485|gmp)\b/i],
  ['Research', /\b(research|scientist|phd|postdoc|laboratory scientist|r&d|research and development)\b/i],
  ['Medical Equipment', /\b(medical equipment|equipment technician|biomedical technician|medical device technician|device technician|imaging technician|radiology technician|sterilization|cssd)\b/i],
  ['Healthcare Technology', /\b(healthcare technology|health informatics|medical imaging|imaging engineer|pacs|healthtech|digital health|software engineer|data engineer)\b/i],
  ['Biomedical Engineer', /\b(biomedical|bio-medical|medical device|clinical|hospital engineer|healthcare engineer)\b/i],
];

export function categoryFromTitle(title = '') {
  const t = String(title);
  for (const [cat, re] of CATEGORY_RULES) {
    if (re.test(t)) return cat;
  }
  return 'Biomedical Engineer';
}

const GENERIC = new Set(['', 'engineering', 'healthcare', 'health care', 'other',
  'general', 'medical', 'technology', 'science', 'operations', 'technical']);

// Keep employer/feed categories already in the taxonomy untouched; remap
// generic/unknown ones from the title.
export function normalizeCategory(raw, title = '') {
  const c = String(raw ?? '').trim();
  const inTaxonomy = TAXONOMY.find(t => t.toLowerCase() === c.toLowerCase());
  if (inTaxonomy) return inTaxonomy;
  if (GENERIC.has(c.toLowerCase())) return categoryFromTitle(title);
  // Unknown but specific label (e.g. "Imaging"): map from title too, so the
  // filter list stays inside the taxonomy.
  return categoryFromTitle(title);
}
