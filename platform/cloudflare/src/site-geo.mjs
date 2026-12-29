/* Site location resolve + NASA POWER resource numbers.
   Mirrors the Excel workbook's flow: forward geocode of the location text
   (Google when a key exists, else Open-Meteo + Nominatim + India Post PIN
   fallback) and then NASA POWER for the measured resource values. Both are
   cached in D1 so repeated resolves for the same site never re-hit the
   upstream APIs. */

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const NOMINATIM_REVERSE_URL = 'https://nominatim.openstreetmap.org/reverse';
const NOMINATIM_UA = 'QuotationStudio/1.0 (KTM Energy Experts; solar quotation tool; single-user)';
const OPEN_METEO_GEOCODE_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const POSTAL_PIN_URL = 'https://api.postalpincode.in/pincode/';
const NASA_DAILY_URL = 'https://power.larc.nasa.gov/api/temporal/daily/point';
const GEO_TTL_MS = 1000 * 60 * 60 * 24 * 180;
const RESOURCE_TTL_MS = 1000 * 60 * 60 * 24 * 30;
const UPSTREAM_TIMEOUT_MS = 8000;

let lastNominatimAt = 0;

async function fetchWithTimeout(url, init = {}, timeoutMs = UPSTREAM_TIMEOUT_MS) {
  if (typeof AbortController === 'undefined') return fetch(url, init);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('Upstream timeout')), timeoutMs);
  if (timer && typeof timer.unref === 'function') timer.unref();
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/* Parses decimal coordinates, degree/cardinal coordinates, WhatsApp/Google DMS
   pins (18°31'13.4"N 73°51'24.1"E), and Google Maps URLs (!3d/!4d, @lat,lng, ?q=). */
export function parseCoordinates(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;

  /* 1. Google Maps exact pin (!3dLAT!4dLNG) takes priority over viewport @lat,lng. */
  const pin3d = raw.match(/!3d(-?\d{1,3}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/);
  if (pin3d) {
    const lat = Number(pin3d[1]), lng = Number(pin3d[2]);
    if (isValidLatLng(lat, lng)) return { lat, lng };
  }

  /* 2. Google Maps query/ll/center or /@lat,lng URL forms. */
  if (/^https?:\/\//i.test(raw) || /google\.[a-z.]+\/maps|maps\.google/i.test(raw)) {
    const qParam = raw.match(/[?&](?:q|ll|query|center|daddr|saddr)=(-?\d{1,3}(?:\.\d+)?)\s*(?:,|%2C)\s*(-?\d{1,3}(?:\.\d+)?)/i);
    if (qParam) {
      const lat = Number(qParam[1]), lng = Number(qParam[2]);
      if (isValidLatLng(lat, lng)) return { lat, lng };
    }
    const atPath = raw.match(/\/@(-?\d{1,3}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)/);
    if (atPath) {
      const lat = Number(atPath[1]), lng = Number(atPath[2]);
      if (isValidLatLng(lat, lng)) return { lat, lng };
    }
  }

  /* 3. DMS coordinates (e.g. 18°31'13.4"N 73°51'24.1"E). */
  const dmsRe = /(\d{1,3})\s*°\s*(\d{1,2})\s*[′'’]\s*(\d{1,2}(?:\.\d+)?)\s*(?:[″"”]|'')?\s*([NSns])\s*[,;/\s]+\s*(\d{1,3})\s*°\s*(\d{1,2})\s*[′'’]\s*(\d{1,2}(?:\.\d+)?)\s*(?:[″"”]|'')?\s*([EWew])/;
  const dms = raw.match(dmsRe);
  if (dms) {
    let lat = Number(dms[1]) + Number(dms[2]) / 60 + Number(dms[3]) / 3600;
    let lng = Number(dms[5]) + Number(dms[6]) / 60 + Number(dms[7]) / 3600;
    if (/s/i.test(dms[4])) lat = -lat;
    if (/w/i.test(dms[8])) lng = -lng;
    lat = Math.round(lat * 1e6) / 1e6;
    lng = Math.round(lng * 1e6) / 1e6;
    if (isValidLatLng(lat, lng)) return { lat, lng };
  }

  /* 4. Decimal degrees with optional ° and N/S/E/W (e.g. 18.5204° N, 73.8567° E). */
  const decCard = raw.match(/^\s*(-?\d{1,3}(?:\.\d+)?)\s*°?\s*([NSns])?\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*°?\s*([EWew])?\s*$/);
  if (decCard) {
    let lat = Number(decCard[1]), lng = Number(decCard[3]);
    if (decCard[2] && /s/i.test(decCard[2]) && lat > 0) lat = -lat;
    if (decCard[4] && /w/i.test(decCard[4]) && lng > 0) lng = -lng;
    if (isValidLatLng(lat, lng)) return { lat, lng };
  }

  return null;
}

/* Extracts place text from a full Google Maps /maps/place/<Name>/ URL if no coordinates are embedded. */
function extractPlaceFromMapsUrl(raw) {
  const m = String(raw || '').match(/\/maps\/(?:place|search)\/([^/?#]+)/i);
  if (!m) return '';
  try {
    return normalizeQuery(decodeURIComponent(m[1].replace(/\+/g, ' ')));
  } catch (_) {
    return normalizeQuery(m[1].replace(/\+/g, ' '));
  }
}

/* Strictly allowlisted short-link expander for official WhatsApp/Google Maps links ONLY. */
async function expandGoogleShortMapsUrl(raw) {
  const m = String(raw || '').trim().match(/^https:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps)\/[A-Za-z0-9_-]+\/?(?:\?[^\s]*)?$/i);
  if (!m) return null;
  try {
    const res = await fetchWithTimeout(m[0], {
      method: 'GET',
      redirect: 'manual',
      headers: { 'User-Agent': NOMINATIM_UA }
    }, 5000);
    const loc = res && res.headers ? res.headers.get('location') : '';
    if (loc) return loc;
  } catch (_) {
    /* Fall through cleanly if redirect lookup fails. */
  }
  return null;
}

/* Official Maharashtra / India city & district renamings + common EPC abbreviations.
   GeoNames (Open-Meteo) and OpenStreetMap index a mix of new and historical names,
   so generating both variants guarantees zero misses regardless of which spelling the
   dealer or MSEB electricity bill uses. */
const PLACE_ALIASES = [
  [/\bchhatrapati\s+sambhaji\s*nagar\b|\bchh\.?\s*sambhaji\s*nagar\b|\bsambhaji\s*nagar\b/i, ['Chhatrapati Sambhajinagar', 'Aurangabad']],
  [/\baurangabad\b/i, ['Aurangabad', 'Chhatrapati Sambhajinagar']],
  [/\bahilyanagar\b|\bahilya\s+nagar\b/i, ['Ahilyanagar', 'Ahmednagar']],
  [/\bahmednagar\b|\bahmadnagar\b/i, ['Ahmednagar', 'Ahilyanagar']],
  [/\bdharashiv\b/i, ['Dharashiv', 'Osmanabad']],
  [/\bosmanabad\b/i, ['Osmanabad', 'Dharashiv']],
  [/\bpcmc\b/i, ['Pimpri-Chinchwad', 'Pimpri']],
  [/\bpimpri[\s\-]+chinchwad\b/i, ['Pimpri-Chinchwad', 'Pimpri', 'Chinchwad']],
  [/\bhinjewadi\b|\bhinjawadi\b/i, ['Hinjawadi', 'Hinjewadi']],
  [/\buran\s+islampur\b|\burun\s+islampur\b|\bislampur\b/i, ['Uran Islampur', 'Islampur']]
];

function expandPlaceVariants(name) {
  const clean = normalizeQuery(name);
  if (!clean) return [];
  const out = [clean];
  for (const [re, replacements] of PLACE_ALIASES) {
    if (re.test(clean)) {
      for (const rep of replacements) {
        const replaced = normalizeQuery(clean.replace(re, rep));
        if (replaced && !out.some((x) => x.toLowerCase() === replaced.toLowerCase())) out.push(replaced);
        if (!out.some((x) => x.toLowerCase() === rep.toLowerCase())) out.push(rep);
      }
    }
  }
  return out;
}

export function extractIndianPin(q) {
  const m = String(q || '').match(/(?:^|[\s,\-:/(])([1-8]\d{5})(?:$|[\s,.\-)/])/);
  return m ? m[1] : null;
}

const BUILDING_OR_LANDMARK_RE = /\b(?:society|co-?op|chs|apartments?|apt\.?|residency|heights|towers?|complex|enclave|arcade|plaza|chambers|bungalows?|villas?|mansion|park|garden|view|pride|crest|classic|empire|icon|landmark|hospital|school|college|temple|mandir|masjid|church|bank|petrol\s+pump|hotel|chowk|bridge|naka|phata|corner|gate)\b/i;
const LANDMARK_LEAD_RE = /^(?:near|opp\.?|opposite|behind|beside|next\s+to|in\s+front\s+of|above|below|adj\.?|adjacent\s+to)\b/i;
const PURE_ADMIN_STATE_COUNTRY_RE = /^(?:maharashtra|maharastra|mh|india|bharat|in)$/i;
const OTHER_INDIAN_STATES_RE = /\b(?:gujarat|karnataka|goa|madhya\s+pradesh|telangana|andhra\s+pradesh|tamil\s+nadu|kerala|rajasthan|delhi|uttar\s+pradesh|bihar|west\s+bengal|odisha|chhattisgarh|punjab|haryana|assam|jharkhand|uttarakhand|himachal)\b/i;

/* Cleans one comma-separated segment of a customer address into a bare place candidate. */
function cleanAddressSegment(seg) {
  let s = String(seg || '').trim();
  if (!s) return { text: '', isBuilding: false };
  const isBuilding = BUILDING_OR_LANDMARK_RE.test(s) || LANDMARK_LEAD_RE.test(s);

  /* Remove PIN codes ("- 411041", "Pin: 410501"). */
  s = s.replace(/\b(?:pin(?:\s*code)?\s*[:\-]?\s*)?[1-8]\d{5}\b/gi, ' ');
  /* Remove survey / plot / flat / gate / shop / house designators ONLY when followed by "No." or a number/code containing a digit. */
  s = s.replace(/\b(?:(?:flat|shop|office|unit|room|house|bldg|building|door|plot|gat|gut|survey|cts|ward|lane|galli)\s*(?:no\.?|number|#)?\s*[:\-]?\s*[a-z]*\d[a-z0-9\/\-]*|(?:sr\.?|s\.?|h\.?|c\.t\.s\.?)\s*no\.?\s*[:\-]?\s*[a-z0-9\/\-]+|(?:plot|flat|shop|office|gat|gut)\s+[a-z]\s*-\s*\d+[a-z0-9\/\-]*)\b/gi, ' ');
  /* Remove standalone wing / floor / phase / sector / stage markers. */
  s = s.replace(/\b(?:[a-z0-9]+\s*-\s*wing|wing\s*[:\-]?\s*[a-z0-9]+|floor\s+\d+|\d+(?:st|nd|rd|th)\s+floor|phase\s*[:\-]?\s*(?:[ivx]+|\d+)|sector\s*[:\-]?\s*[a-z0-9\-]+|stage\s+\d+|part\s+\d+)\b/gi, ' ');
  /* Remove landmark prepositions if any remain. */
  s = s.replace(/^(?:near|opp\.?|opposite|behind|beside|next\s+to|in\s+front\s+of|adj\.?)\s+/i, '');
  /* Strip administrative prefixes while preserving the town/taluka/district name! */
  s = s.replace(/\b(?:at\s*\.?\s*post|a\s*\/\s*p\.?|a\.p\.|post(?:\s+office)?|p\.o\.|mouje|mauje|village|vill\.?|taluka|tal\.?|tahsil|tehsil|tq\.?|dist\.?|district|sub\s*dist\.?)\s*[:\-]?\s*/gi, ' ');
  /* Drop generic industrial-zone-only words ("MIDC Area", "Industrial Estate") if no town name accompanies them. */
  s = s.replace(/[()[\]#]/g, ' ').replace(/^[\s,\-:;/]+|[\s,\-:;/]+$/g, '').replace(/\s+/g, ' ').trim();
  if (/^(?:m\.?i\.?d\.?c\.?|industrial|area|estate|zone|idc|sez|\s)+$/i.test(s)) s = '';
  if (/^[\d\W]+$/.test(s)) s = '';
  return { text: s, isBuilding };
}

/* Strips industrial/colony suffixes ("Baramati MIDC" -> "Baramati", "MIDC Waluj" -> "Waluj",
   "Sai Nagar Phaltan" -> "Phaltan") so Open-Meteo can match the underlying town. */
function stripAreaAffixes(text) {
  const out = [];
  const clean = normalizeQuery(text);
  if (!clean) return out;
  const noMidc = normalizeQuery(clean.replace(/\b(?:m\.?i\.?d\.?c\.?(?:\s+area)?|industrial\s+(?:area|estate)|idc|sez)\b/gi, ' '));
  if (noMidc && noMidc.toLowerCase() !== clean.toLowerCase()) out.push(noMidc);
  const noColonyPrefix = normalizeQuery(clean.replace(/^[a-z]+\s+(?:nagar|colony|vasti|wadi|peth|pada|layout|extension|extn)\s+/i, ''));
  if (noColonyPrefix && noColonyPrefix.toLowerCase() !== clean.toLowerCase()) out.push(noColonyPrefix);
  const noColonySuffix = normalizeQuery(clean.replace(/\s+(?:nagar|colony|vasti|wadi|peth|pada|layout|extension|extn|road|rd|phata|naka)$/i, ''));
  if (noColonySuffix && noColonySuffix.toLowerCase() !== clean.toLowerCase()) out.push(noColonySuffix);
  return out;
}

/* Builds clean place-name candidates specifically shaped for Open-Meteo's GeoNames
   index (1–3 words, no commas, no PIN codes, no building/plot prefixes), ordered
   from specific locality -> town -> taluka -> district/city. */
export function openMeteoLadder(q) {
  const seen = new Set();
  const out = [];
  const push = (s, minLen = 3) => {
    for (const variant of expandPlaceVariants(s)) {
      const v = normalizeQuery(variant.replace(/,/g, ' '));
      if (!v || v.length < minLen) continue;
      if (/^\d+$/.test(v)) continue;
      if (PURE_ADMIN_STATE_COUNTRY_RE.test(v)) continue;
      const k = v.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(v);
    }
  };

  /* Short 1–2 word queries ("Kothrud Pune", "Baramati MIDC", "Phaltan"): try raw & stripped first. */
  const rawNoPin = normalizeQuery(String(q || '').replace(/\b[1-8]\d{5}\b/g, ' ').replace(/[-–—]/g, ' '));
  const rawWords = rawNoPin.replace(/,/g, ' ').split(/\s+/).filter(Boolean);
  if (rawWords.length <= 3 && !q.includes(',')) {
    push(rawNoPin, 3);
    for (const stripped of stripAreaAffixes(rawNoPin)) push(stripped, 3);
  }

  /* Comma / semicolon / newline / " - " separated address segments:
     Extract geographic segments (skipping pure Flat/Plot/Society/Landmark segments)
     and push from most-specific locality towards Taluka/District! */
  const rawSegments = String(q || '').split(/[,;\n]+|\s+[-–—]\s+/).map((s) => s.trim()).filter(Boolean);
  const geoSegments = [];
  for (const seg of rawSegments) {
    const cleaned = cleanAddressSegment(seg);
    if (!cleaned.text || PURE_ADMIN_STATE_COUNTRY_RE.test(cleaned.text)) continue;
    if (!cleaned.isBuilding) {
      geoSegments.push(cleaned.text);
    }
  }

  for (const seg of geoSegments) {
    /* Remove trailing state/country words inside a segment ("Pune Maharashtra" -> "Pune"). */
    const bare = normalizeQuery(seg.replace(/\b(?:maharashtra|maharastra|india)\b/gi, ' '));
    const target = bare || seg;
    const wCount = target.split(/\s+/).filter(Boolean).length;
    if (wCount <= 4) push(target, 3);
    for (const stripped of stripAreaAffixes(target)) {
      if (stripped.split(/\s+/).length <= 3) push(stripped, 3);
    }
    /* If a segment still has 2–4 words (e.g. "Kothrud Pune" or "Ranjangaon Ganpati"),
       also offer its individual place-length tokens. */
    const segWords = target.split(/\s+/).filter((w) => w.length >= 4 && !PURE_ADMIN_STATE_COUNTRY_RE.test(w));
    if (segWords.length >= 2 && segWords.length <= 4) {
      push(segWords[0], 4);
      push(segWords[segWords.length - 1], 4);
    }
  }

  /* Word-trimming fallback for un-comma'd multi-word queries ("Sai Nagar Phaltan Satara"). */
  const cleanedWhole = cleanAddressSegment(q).text;
  const words = cleanedWhole
    .replace(/,/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !PURE_ADMIN_STATE_COUNTRY_RE.test(w));
  if (words.length >= 2 && words.length <= 6) {
    for (let k = Math.min(3, words.length); k >= 1; k--) {
      push(words.slice(0, k).join(' '), 4);
      push(words.slice(-k).join(' '), 4);
    }
  } else if (words.length > 6) {
    /* Long un-comma'd string: take the trailing locality/taluka/city tokens! */
    push(words.slice(-3).join(' '), 4);
    push(words.slice(-2).join(' '), 4);
    push(words[words.length - 1], 4);
    push(words[words.length - 2], 4);
  }

  /* Fallback if every segment looked like a landmark/society (e.g. "Powai Naka, Satara"). */
  if (out.length === 0) {
    push(rawNoPin, 3);
    for (const seg of rawSegments) {
      const c = cleanAddressSegment(seg).text;
      if (c) push(c, 3);
    }
  }

  const trimmed = out.slice(0, 8);
  if (!/maharashtra|maharastra|india/i.test(q) && !OTHER_INDIAN_STATES_RE.test(q)) {
    for (const base of trimmed.slice(0, 2)) {
      const withState = base + ' Maharashtra';
      if (!seen.has(withState.toLowerCase())) {
        seen.add(withState.toLowerCase());
        trimmed.push(withState);
      }
    }
  }
  return trimmed.slice(0, 10);
}

/* Extracts context tokens (district, taluka, state, PIN) from the full query so
   Open-Meteo can disambiguate identically named towns (e.g. Karjat in Ahmednagar vs
   Karjat in Raigad; Khed in Pune vs Khed in Ratnagiri). */
/* Canonical Indian state / UT names. A query that names a state must never
   resolve to a same-named village in another state (e.g. Charoli in Himachal
   or Madhya Pradesh for "Charoli, Pune, Maharashtra"). */
const INDIAN_STATES = [
  ['Maharashtra', /maharastra|maharashtra/i],
  ['Madhya Pradesh', /madhya\s+pradesh/i],
  ['Himachal Pradesh', /himachal\s+pradesh/i],
  ['Andhra Pradesh', /andhra\s+pradesh/i],
  ['Arunachal Pradesh', /arunachal\s+pradesh/i],
  ['Uttar Pradesh', /uttar\s+pradesh/i],
  ['Tamil Nadu', /tamil\s+nadu/i],
  ['West Bengal', /west\s+bengal/i],
  ['Odisha', /odisha|orissa/i],
  ['Uttarakhand', /uttarakhand|uttaranchal/i],
  ['Jammu and Kashmir', /jammu\s*(?:and|&)\s*kashmir/i],
  ['Andaman and Nicobar', /andaman\s*(?:and|&)?\s*nicobar/i],
  ['Dadra and Nagar Haveli', /dadra\s*(?:and|&)?\s*nagar\s*haveli/i],
  ['Daman and Diu', /daman\s*(?:and|&)?\s*diu/i],
  ['Gujarat', /gujarat/i],
  ['Karnataka', /karnataka/i],
  ['Goa', /\bgoa\b/i],
  ['Telangana', /telangana/i],
  ['Kerala', /kerala/i],
  ['Rajasthan', /rajasthan/i],
  ['Delhi', /\bdelhi\b/i],
  ['Bihar', /\bbihar\b/i],
  ['Chhattisgarh', /chhattisgarh|chattisgarh/i],
  ['Punjab', /\bpunjab\b/i],
  ['Haryana', /\bharyana\b/i],
  ['Assam', /\bassam\b/i],
  ['Jharkhand', /\bjharkhand\b/i],
  ['Ladakh', /\bladakh\b/i],
  ['Chandigarh', /\bchandigarh\b/i],
  ['Puducherry', /puducherry|pondicherry/i],
  ['Lakshadweep', /\blakshadweep\b/i],
  ['Sikkim', /\bsikkim\b/i],
  ['Manipur', /\bmanipur\b/i],
  ['Meghalaya', /\bmeghalaya\b/i],
  ['Mizoram', /\bmizoram\b/i],
  ['Nagaland', /\bnagaland\b/i],
  ['Tripura', /\btripura\b/i]
];
const STATE_WORD_STOP = new Set(
  INDIAN_STATES.flatMap(([name]) => name.toLowerCase().split(/\s+/))
    .concat(['and', 'nagar', 'india', 'bharat', 'pradesh', 'maharastra',
      'midc', 'industrial', 'estate', 'area', 'zone', 'phase', 'sector', 'stage', 'plant', 'works', 'unit'])
);

function queryState(q) {
  const text = String(q || '');
  for (const [name, re] of INDIAN_STATES) {
    if (re.test(text)) return name;
  }
  return '';
}

/* True when the text either names the wanted state or does not contradict it.
   When a state is wanted, a missing state in the result is rejected so an
   ambiguous locality cannot slip through. */
function stateMatchesText(text, wanted) {
  if (!wanted) return true;
  const s = String(text || '');
  if (!s) return false;
  const wantedEntry = INDIAN_STATES.find(([name]) => name === wanted);
  if (wantedEntry && wantedEntry[1].test(s)) return true;
  for (const [name, re] of INDIAN_STATES) {
    if (name !== wanted && re.test(s)) return false;
  }
  return false;
}

function hitStateMatches(hit, wanted) {
  if (!wanted) return true;
  return stateMatchesText([hit && hit.state, hit && hit.admin1, hit && hit.displayName]
    .filter(Boolean).join(', '), wanted);
}

function hitLooksPinned(hit, pin) {
  if (!hit || !pin) return false;
  return Boolean(hit.pinVerified || String(hit.postcode || '') === pin ||
    String(hit.displayName || '').includes(pin));
}

function hitSecondaryMatches(hit, ctx) {
  const toks = (ctx && ctx.secondaryTokens) || [];
  if (!toks.length) return false;
  const blob = [hit.name, hit.state, hit.admin1, hit.admin2, hit.admin3, hit.displayName]
    .filter(Boolean).join(' ').toLowerCase();
  return toks.some((tok) =>
    new RegExp('\\b' + tok.replace(/[^a-z0-9]/g, '') + '\\b').test(blob));
}

function hitContextAllows(hit, ctx) {
  if (!hit || !ctx) return true;
  if (!hitStateMatches(hit, ctx.state)) return false;
  if (ctx.pin) {
    /* A PIN is the strongest local signal: trust a hit that carries the exact
       PIN regardless of how the provider labels the district. If every PIN
       provider is down, fall back only to a result in the same state that
       also matches the typed town/district (never a locality-only namesake). */
    if (hitLooksPinned(hit, ctx.pin)) return true;
    if (hit.postcode && String(hit.postcode) !== String(ctx.pin)) return false;
    return hitSecondaryMatches(hit, ctx);
  }
  if (ctx.secondaryTokens && ctx.secondaryTokens.length && !hitSecondaryMatches(hit, ctx)) {
    return false;
  }
  return true;
}

/* Tokens from the town / taluka / district part of the address (everything
   after the first locality). Used to reject a same-named locality in a
   different district even within the same state. */
function secondaryContextTokens(q) {
  const rawSegments = String(q || '').split(/[,;\n]+|\s+[-–—]\s+/).map((s) => s.trim()).filter(Boolean);
  const geoSegments = [];
  for (const seg of rawSegments) {
    const cleaned = cleanAddressSegment(seg);
    if (cleaned.text && !PURE_ADMIN_STATE_COUNTRY_RE.test(cleaned.text)) geoSegments.push(cleaned.text);
  }
  let secondary = '';
  if (geoSegments.length >= 2) {
    secondary = geoSegments.slice(1).join(' ');
  } else if (geoSegments.length === 1) {
    const words = geoSegments[0].replace(/\b(?:maharashtra|maharastra|india)\b/gi, ' ')
      .split(/\s+/).filter(Boolean);
    if (words.length >= 2) secondary = words.slice(1).join(' ');
  }
  if (!secondary) return [];
  const expanded = expandPlaceVariants(secondary.replace(/\b[1-8]\d{5}\b/g, ' ')).join(' ');
  return Array.from(new Set(expanded.toLowerCase().replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STATE_WORD_STOP.has(w) && !/^\d+$/.test(w))));
}

function extractContextHints(q) {
  const pin = extractIndianPin(q);
  const state = queryState(q);
  const expanded = expandPlaceVariants(q).join(' ');
  const tokens = expanded
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !/^(?:flat|plot|shop|near|behind|road|nagar|colony|midc|phase|maharashtra|india)$/.test(w));
  const mentionsOtherState = OTHER_INDIAN_STATES_RE.test(q);
  return {
    pin, state, tokens: Array.from(new Set(tokens)),
    secondaryTokens: secondaryContextTokens(q),
    preferMaharashtra: !mentionsOtherState
  };
}

/* Compact candidate list for Nominatim (street/colony-level fallback):
   strips noisy Flat/Plot/Gat prefixes that cause Nominatim free-form search to return []
   while keeping Colony/Road + Locality + City + State. */
export function nominatimLadder(q, allowForeign) {
  const seen = new Set();
  const out = [];
  const push = (s) => {
    for (const variant of expandPlaceVariants(s)) {
      const v = normalizeQuery(variant);
      if (!v || v.length < 3) continue;
      const k = v.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(v);
    }
  };

  const qualify = (s) => (!allowForeign && !/maharashtra|maharastra|india/i.test(s) && !OTHER_INDIAN_STATES_RE.test(s)
    ? s + ', Maharashtra, India'
    : s);

  /* Clean noisy plot/flat/Tal./Dist. prefixes across comma segments. */
  const rawParts = String(q || '').split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
  const cleanedParts = rawParts
    .map((p) => cleanAddressSegment(p).text)
    .filter((p) => p && !PURE_ADMIN_STATE_COUNTRY_RE.test(p));

  if (cleanedParts.length >= 2) {
    push(qualify(cleanedParts.slice(-3).join(', ')));
    push(qualify(cleanedParts.slice(-2).join(', ')));
  } else if (cleanedParts.length === 1) {
    push(cleanedParts[0]);
    push(qualify(cleanedParts[0]));
  }

  push(q);
  push(qualify(q));
  return out.slice(0, 4);
}

/* Legacy export alias kept if any external caller imports queryLadder. */
export function queryLadder(q) {
  return openMeteoLadder(q);
}

/* A quotation is for a site in India unless the dealer explicitly typed a
   foreign country. Namesakes abroad ("Midco, California", "Pune, Timor-Leste")
   must never win — across Google, Open-Meteo, Nominatim, OR stale D1 cache. */
const FOREIGN_QUERY = /\b(usa|u\.s\.a|united states|california|uk|england|london|uae|dubai|abu dhabi|nepal|sri lanka|bangladesh|bhutan|oman|qatar|saudi|kuwait|singapore|malaysia|australia|canada|germany|france|europe|africa|kenya|nigeria|timor)\b/i;
function foreignAllowed(q) { return FOREIGN_QUERY.test(q); }

function inIndiaBounds(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) &&
    lat >= 5.5 && lat <= 37.6 && lng >= 67.5 && lng <= 98.0;
}

function isIndian(hit) {
  if (!hit) return false;
  const code = String(hit.countryCode || '').trim().toUpperCase();
  if (code) return code === 'IN';
  const lat = Number(hit.lat), lng = Number(hit.lng);
  const dn = String(hit.displayName || '');
  if (/\bIndia\b/i.test(dn)) return Number.isFinite(lat) ? inIndiaBounds(lat, lng) : true;
  return inIndiaBounds(lat, lng);
}

async function geocodeGoogle(q, gKey, allowForeign, ctx) {
  const url = 'https://maps.googleapis.com/maps/api/geocode/json?address=' +
    encodeURIComponent(q) +
    (!allowForeign ? '&region=in' : '') +
    '&key=' + encodeURIComponent(gKey);
  const res = await fetchWithTimeout(url);
  if (!res.ok) throw new Error('Google geocoding failed (' + res.status + ')');
  const data = await res.json().catch(() => ({}));
  if (data.status === 'ZERO_RESULTS') return { okEmpty: true, hit: null };
  if (data.status !== 'OK' || !Array.isArray(data.results) || !data.results.length) {
    throw new Error('Google geocoding returned ' + (data.status || 'no result'));
  }
  for (const item of data.results) {
    const lat = Number(item.geometry && item.geometry.location && item.geometry.location.lat);
    const lng = Number(item.geometry && item.geometry.location && item.geometry.location.lng);
    if (!isValidLatLng(lat, lng)) continue;
    const comps = Array.isArray(item.address_components) ? item.address_components : [];
    const compByType = (type) => comps.find((c) => Array.isArray(c.types) && c.types.includes(type));
    const countryComp = compByType('country');
    const stateComp = compByType('administrative_area_level_1');
    const postalComp = compByType('postal_code');
    const countryCode = String((countryComp && countryComp.short_name) || '').toUpperCase();
    const displayName = String(item.formatted_address || q);
    const candidate = {
      lat, lng, displayName, source: 'Google Geocoding API', countryCode,
      state: String((stateComp && stateComp.long_name) || ''),
      postcode: String((postalComp && postalComp.long_name) || '')
    };
    if ((allowForeign || isIndian(candidate)) && hitContextAllows(candidate, ctx)) return { okEmpty: false, hit: candidate };
  }
  return { okEmpty: true, hit: null };
}

async function geocodeOpenMeteo(q, hints, allowForeign) {
  const url = OPEN_METEO_GEOCODE_URL + '?name=' + encodeURIComponent(q) +
    '&count=10&language=en&format=json';
  const res = await fetchWithTimeout(url, { headers: { 'User-Agent': NOMINATIM_UA } });
  if (!res.ok) throw new Error('Open-Meteo geocoding failed (' + res.status + ')');
  const data = await res.json().catch(() => ({}));
  const results = (data && Array.isArray(data.results) ? data.results : []);
  if (!results.length) return null;

  const pool = (allowForeign
    ? results
    : results.filter((r) => {
        const cc = String(r.country_code || '').toUpperCase();
        if (cc) return cc === 'IN';
        return inIndiaBounds(Number(r.latitude), Number(r.longitude));
      })).filter((r) => {
    if (!hints || !hints.state) return true;
    return stateMatchesText([r.admin1, r.admin2, r.admin3, r.name].filter(Boolean).join(', '), hints.state);
  });
  if (!pool.length) return null;

  /* Score candidates using district/taluka/PIN/Maharashtra context from the full address. */
  let best = pool[0];
  let bestScore = -Infinity;
  const candLower = String(q || '').toLowerCase();
  for (const r of pool) {
    let score = 0;
    const adminBlob = [r.name, r.admin3, r.admin2, r.admin1].filter(Boolean).join(' ').toLowerCase();
    if (hints && hints.pin && Array.isArray(r.postcodes) && r.postcodes.includes(hints.pin)) {
      score += 25;
    }
    if (hints && Array.isArray(hints.tokens)) {
      for (const tok of hints.tokens) {
        if (tok === candLower) continue;
        if (adminBlob.includes(tok)) score += 10;
      }
    }
    if (!allowForeign && hints && hints.preferMaharashtra && /maharashtra/i.test(String(r.admin1 || ''))) {
      score += 4;
    }
    if (typeof r.population === 'number' && r.population > 0) {
      score += Math.min(2, Math.log10(r.population + 1) * 0.3);
    }
    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }

  const lat = Number(best.latitude), lng = Number(best.longitude);
  if (!isValidLatLng(lat, lng)) return null;
  const label = [best.name, best.admin3, best.admin2, best.admin1, best.country]
    .filter((v, idx, arr) => v && arr.indexOf(v) === idx)
    .join(', ');
  return {
    lat, lng,
    displayName: label || q,
    source: 'Open-Meteo Geocoding',
    countryCode: String(best.country_code || '').toUpperCase(),
    state: String(best.admin1 || ''),
    admin2: String(best.admin2 || ''),
    admin3: String(best.admin3 || ''),
    name: String(best.name || ''),
    postcode: Array.isArray(best.postcodes) && best.postcodes.length ? String(best.postcodes[0]) : '',
    postcodes: Array.isArray(best.postcodes) ? best.postcodes.map(String) : []
  };
}

async function throttleNominatim() {
  const waitMs = 1100 - (Date.now() - lastNominatimAt);
  if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
  lastNominatimAt = Date.now();
}

/* Short readable place label for a pasted coordinate pair. Returns '' when
   the lookup fails so the caller can fall back to the honest coordinate text. */
async function reverseGeocodeLabel(lat, lng) {
  try {
    await throttleNominatim();
    const url = NOMINATIM_REVERSE_URL + '?lat=' + encodeURIComponent(lat) +
      '&lon=' + encodeURIComponent(lng) + '&format=jsonv2&zoom=14&addressdetails=1';
    const res = await fetchWithTimeout(url, { headers: { 'User-Agent': NOMINATIM_UA, 'Accept-Language': 'en' } });
    if (!res.ok) return '';
    const data = await res.json().catch(() => ({}));
    const a = (data && data.address) || {};
    const locality = a.village || a.town || a.city || a.municipality || a.suburb ||
      a.neighbourhood || a.hamlet || a.county || '';
    const state = a.state || '';
    const parts = [];
    if (locality) parts.push(String(locality));
    if (state && state.toLowerCase() !== String(locality).toLowerCase()) parts.push(String(state));
    if (parts.length) return parts.join(', ');
    return String(data.display_name || '').split(',').slice(0, 3).join(',').trim();
  } catch (_) {
    return '';
  }
}

async function geocodeNominatim(q, allowForeign, ctx) {
  await throttleNominatim();
  const url = NOMINATIM_URL + '?q=' + encodeURIComponent(q) +
    (!allowForeign ? '&countrycodes=in' : '') +
    '&format=jsonv2&limit=10&addressdetails=1';
  const res = await fetchWithTimeout(url, { headers: { 'User-Agent': NOMINATIM_UA, 'Accept-Language': 'en' } });
  if (!res.ok) throw new Error('Nominatim geocoding failed (' + res.status + ')');
  const data = await res.json().catch(() => []);
  const hits = Array.isArray(data) ? data : [];
  /* The top hit can be a nearby road with a different PIN. Walk the results
     and keep the first one that matches the typed state / PIN / district. */
  for (const hit of hits) {
    const lat = Number(hit.lat), lng = Number(hit.lon);
    if (!isValidLatLng(lat, lng)) continue;
    const countryCode = String((hit.address && hit.address.country_code) || '').toUpperCase();
    const candidate = {
      lat, lng, displayName: String(hit.display_name || q), source: 'OpenStreetMap Nominatim', countryCode,
      state: String((hit.address && hit.address.state) || ''),
      postcode: String((hit.address && hit.address.postcode) || '')
    };
    if (!ctx || hitContextAllows(candidate, ctx)) return candidate;
  }
  return null;
}

async function geocodeNominatimPostal(pin) {
  await throttleNominatim();
  const url = NOMINATIM_URL + '?postalcode=' + encodeURIComponent(pin) +
    '&countrycodes=in&format=jsonv2&limit=1&addressdetails=1';
  const res = await fetchWithTimeout(url, { headers: { 'User-Agent': NOMINATIM_UA, 'Accept-Language': 'en' } });
  if (!res.ok) throw new Error('Nominatim postal geocoding failed (' + res.status + ')');
  const data = await res.json().catch(() => []);
  const hit = (Array.isArray(data) ? data : [])[0];
  if (!hit) return null;
  const lat = Number(hit.lat), lng = Number(hit.lon);
  if (!isValidLatLng(lat, lng)) return null;
  const countryCode = String((hit.address && hit.address.country_code) || '').toUpperCase();
  return {
    lat, lng, displayName: String(hit.display_name || ('PIN ' + pin + ', India')), source: 'OpenStreetMap Nominatim', countryCode,
    state: String((hit.address && hit.address.state) || ''),
    postcode: String((hit.address && hit.address.postcode) || pin),
    pinVerified: true
  };
}

/* Resolves rural 6-digit Indian PIN codes via India Post's directory into Taluka + District + State,
   then geocodes that exact Taluka/District through Open-Meteo. */
async function resolveViaIndiaPostPin(pin, hints) {
  try {
    const res = await fetchWithTimeout(POSTAL_PIN_URL + encodeURIComponent(pin), {
      headers: { 'User-Agent': NOMINATIM_UA }
    }, 5000);
    if (!res.ok) return null;
    const arr = await res.json().catch(() => []);
    const first = Array.isArray(arr) ? arr[0] : null;
    const po = first && Array.isArray(first.PostOffice) ? first.PostOffice[0] : null;
    if (!po) return null;
    const pinHints = {
      pin,
      state: hints && hints.state ? hints.state : queryState([po.District, po.State].filter(Boolean).join(' ')),
      tokens: [po.Block, po.District, po.State]
        .filter(Boolean)
        .map((s) => String(s).toLowerCase()),
      preferMaharashtra: /maharashtra/i.test(String(po.State || '')) || !!(hints && hints.preferMaharashtra)
    };
    const candidates = [po.Name, po.Block, po.Division, po.District]
      .filter((s) => s && s !== 'NA')
      .flatMap((s) => expandPlaceVariants(String(s).replace(/\s*\([^)]*\)\s*/g, ' ').trim()));
    for (const c of candidates) {
      if (!c || c.length < 3) continue;
      const hit = await geocodeOpenMeteo(c, pinHints, false);
      if (hit && isIndian(hit) && hitStateMatches(hit, pinHints.state)) {
        return {
          ...hit,
          state: hit.state || String(po.State || ''),
          postcode: pin,
          pinVerified: true,
          displayName: [po.Name, po.Block, po.District, po.State, pin].filter(Boolean).join(', ')
        };
      }
    }
  } catch (_) {
    /* Non-fatal fallback. */
  }
  return null;
}

function normalizeQuery(q) {
  return String(q || '').trim().replace(/\s+/g, ' ');
}

function geoKey(q) {
  /* v2 invalidates older cache rows that could hold a same-named place from
     another state. */
  return 'v2:' + normalizeQuery(q).toLowerCase();
}

function isValidLatLng(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) &&
    Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
}

function cacheFresh(row, ttlMs) {
  if (!row || !row.created_at) return false;
  const age = Date.now() - new Date(row.created_at).getTime();
  return Number.isFinite(age) && age < ttlMs;
}

async function geoCacheGet(db, key) {
  if (!db) return null;
  try {
    return await db.prepare(
      'SELECT lat, lng, display_name, source, created_at FROM site_geo_cache WHERE query_key = ?'
    ).bind(key).first();
  } catch (_) { return null; }
}

async function geoCachePut(db, key, lat, lng, displayName, source) {
  if (!db) return;
  try {
    await db.prepare(
      'INSERT OR REPLACE INTO site_geo_cache (query_key, lat, lng, display_name, source, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(key, lat, lng, displayName, source, new Date().toISOString()).run();
  } catch (_) { /* migration may not have run yet; live result still returned */ }
}

async function resourceCacheGet(db, gridKey) {
  if (!db) return null;
  try {
    return await db.prepare(
      'SELECT lat, lng, ghi_annual, wind_ms, days, window_start, window_end, elevation_m, created_at FROM site_resource_cache WHERE grid_key = ?'
    ).bind(gridKey).first();
  } catch (_) { return null; }
}

async function resourceCachePut(db, gridKey, rec) {
  if (!db) return;
  try {
    await db.prepare(
      'INSERT OR REPLACE INTO site_resource_cache (grid_key, lat, lng, ghi_annual, wind_ms, days, window_start, window_end, elevation_m, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(
      gridKey, rec.lat, rec.lng, rec.ghiAnnualKwhM2, rec.windMeanMs, rec.days,
      rec.windowStart, rec.windowEnd, rec.elevationM, new Date().toISOString()
    ).run();
  } catch (_) { /* see geoCachePut */ }
}

export async function resolveLocation(env, db, query) {
  let q = normalizeQuery(query);
  if (!q || q.length < 3 || q.length > 600) {
    const e = new Error('Enter a location name, address, PIN code, or coordinates (3–600 characters).');
    e.code = 'BAD_QUERY';
    throw e;
  }

  /* 1. Direct coordinates, DMS pins, or Google Maps URLs with coordinates skip geocoding completely. */
  const directCoords = parseCoordinates(q);
  if (directCoords) {
    /* A Google Maps link often carries both a place name and coordinates.
       Keep the human-readable place name for the address/cover page when it
       is present; otherwise the honest coordinate label is used. */
    const placeName = extractPlaceFromMapsUrl(q);
    let displayName = (placeName && placeName.length >= 3) ? placeName : '';
    if (!displayName) displayName = await reverseGeocodeLabel(directCoords.lat, directCoords.lng);
    if (!displayName) displayName = 'Coordinates ' + directCoords.lat.toFixed(4) + ', ' + directCoords.lng.toFixed(4);
    return { lat: directCoords.lat, lng: directCoords.lng, displayName, source: 'Coordinates', cached: false, matchedQuery: q };
  }

  /* 2. Expand official WhatsApp/Google Maps short links (strictly host-allowlisted). */
  if (/^https:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps)\//i.test(q)) {
    const expanded = await expandGoogleShortMapsUrl(q);
    if (expanded) {
      const expandedCoords = parseCoordinates(expanded);
      if (expandedCoords) {
        const placeName = extractPlaceFromMapsUrl(expanded);
        let displayName = (placeName && placeName.length >= 3) ? placeName : '';
        if (!displayName) displayName = await reverseGeocodeLabel(expandedCoords.lat, expandedCoords.lng);
        if (!displayName) displayName = 'Coordinates ' + expandedCoords.lat.toFixed(4) + ', ' + expandedCoords.lng.toFixed(4);
        return { lat: expandedCoords.lat, lng: expandedCoords.lng, displayName, source: 'Google Maps Link', cached: false, matchedQuery: q };
      }
      const placeFromShort = extractPlaceFromMapsUrl(expanded);
      if (placeFromShort) q = placeFromShort;
    }
    if (/^https?:\/\//i.test(q)) {
      const e = new Error('Short Google Maps link could not be expanded automatically — paste the address, PIN code, or coordinates (e.g. 18.5204, 73.8567).');
      e.code = 'BAD_QUERY';
      throw e;
    }
  } else if (/^https?:\/\//i.test(q)) {
    const placeText = extractPlaceFromMapsUrl(q);
    if (placeText && placeText.length >= 3) {
      q = placeText;
    } else {
      const e = new Error('URL does not contain map coordinates — paste the site address, PIN code, or coordinates (e.g. 18.5204, 73.8567).');
      e.code = 'BAD_QUERY';
      throw e;
    }
  }

  const key = geoKey(q);
  const allowForeign = foreignAllowed(q);
  const hints = extractContextHints(q);
  const ctx = { state: hints.state, pin: hints.pin, secondaryTokens: hints.secondaryTokens };
  let anyProviderResponded = false;
  let lastUpstreamErr = null;

  const cached = await geoCacheGet(db, key);
  if (cached && cacheFresh(cached, GEO_TTL_MS)) {
    const cachedHit = { lat: Number(cached.lat), lng: Number(cached.lng), displayName: cached.display_name };
    if (isValidLatLng(cachedHit.lat, cachedHit.lng) && (allowForeign || isIndian(cachedHit)) &&
        hitContextAllows(cachedHit, ctx)) {
      return {
        lat: cached.lat, lng: cached.lng,
        displayName: cached.display_name, source: cached.source, cached: true
      };
    }
  }

  const finalizeHit = async (hit, matchedQuery) => {
    let displayName = String(hit.displayName || q);
    /* Keep the PIN visible on the hit so a cached row still proves its PIN. */
    if (hints.pin && !displayName.includes(hints.pin) &&
        (hitLooksPinned(hit, hints.pin) || hit.postcode === hints.pin)) {
      displayName += ', ' + hints.pin;
    }
    await geoCachePut(db, key, hit.lat, hit.lng, displayName, hit.source);
    return { ...hit, displayName, cached: false, matchedQuery };
  };

  /* 3a. Nominatim full address first: for a real street / village + city +
     state + PIN address it is the most precise provider. Open-Meteo's
     locality-only namesakes come later and must pass the state/PIN context. */
  const hasCommaOrPin = /[,\n;]/.test(q) || Boolean(hints.pin);
  if (hasCommaOrPin) {
    try {
      const full = await geocodeNominatim(q, allowForeign, ctx);
      anyProviderResponded = true;
      if (full && (allowForeign || isIndian(full)) && hitContextAllows(full, ctx)) {
        return await finalizeHit(full, q);
      }
    } catch (err) {
      lastUpstreamErr = err;
    }
  }

  /* 3b. Google Geocoding API (when GOOGLE_GEOCODING_API_KEY is configured). */
  const gKey = String((env && env.GOOGLE_GEOCODING_API_KEY) || '').trim();
  if (gKey) {
    try {
      const googleCandidates = [q];
      const cleanedTail = nominatimLadder(q, allowForeign)[0];
      if (cleanedTail && cleanedTail.toLowerCase() !== q.toLowerCase()) googleCandidates.push(cleanedTail);
      if (!allowForeign && !/maharashtra|maharastra|india/i.test(q)) {
        googleCandidates.push(q + ', Maharashtra, India');
      }
      for (const gq of googleCandidates) {
        const gRes = await geocodeGoogle(gq, gKey, allowForeign, ctx);
        if (gRes && gRes.hit) {
          return await finalizeHit(gRes.hit, gq);
        }
      }
    } catch (_) {
      /* A key-restricted / denied Google key degrades cleanly to Open-Meteo + Nominatim. */
    }
  }

  /* 3c. Explicit PIN: structured PIN lookup and India Post directory run
     before any locality-name search. This keeps rural and newly added
     localities anchored to the PIN the dealer actually typed. */
  if (!allowForeign && hints.pin) {
    try {
      const pinHit = await geocodeNominatimPostal(hints.pin);
      anyProviderResponded = true;
      if (pinHit && isIndian(pinHit) && hitContextAllows(pinHit, ctx)) {
        return await finalizeHit(pinHit, hints.pin);
      }
    } catch (err) {
      lastUpstreamErr = err;
    }
    const postHit = await resolveViaIndiaPostPin(hints.pin, hints);
    if (postHit && isIndian(postHit) && hitContextAllows(postHit, ctx)) {
      return await finalizeHit(postHit, hints.pin);
    }
  }

  /* 4. Phase 1: Open-Meteo across clean geographic tokens (fast, unthrottled, context-scored). */
  const omCandidates = openMeteoLadder(q);
  for (const candidate of omCandidates) {
    try {
      const om = await geocodeOpenMeteo(candidate, hints, allowForeign);
      anyProviderResponded = true;
      if (om && (allowForeign || isIndian(om)) && hitContextAllows(om, ctx)) {
        return await finalizeHit(om, candidate);
      }
    } catch (err) {
      lastUpstreamErr = err;
    }
  }

  /* 5. Phase 2: Nominatim street/colony-level search ladder. */
  const nomCandidates = nominatimLadder(q, allowForeign);
  for (const candidate of nomCandidates) {
    try {
      const nom = await geocodeNominatim(candidate, allowForeign, ctx);
      anyProviderResponded = true;
      if (nom && (allowForeign || isIndian(nom)) && hitContextAllows(nom, ctx)) {
        return await finalizeHit(nom, candidate);
      }
    } catch (err) {
      lastUpstreamErr = err;
    }
  }

  /* Only report 502 outage when EVERY provider request failed; if at least one
     geocoder answered 200 with no Indian match, report honest 404 NOT_FOUND. */
  if (!anyProviderResponded && lastUpstreamErr) throw lastUpstreamErr;
  const e = new Error('No coordinates found for "' + q + '". Add the town/city or 6-digit PIN code, or paste coordinates (e.g. 18.52, 73.85).');
  e.code = 'NOT_FOUND';
  throw e;
}

function lastMonthWindow() {
  const now = new Date();
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
  const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 11, 1));
  const fmt = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');
  return { start: fmt(start), end: fmt(end), startISO: start.toISOString().slice(0, 10), endISO: end.toISOString().slice(0, 10) };
}

/* NASA POWER daily point API for the site's grid point. Returns the annual
   GHI (kWh/m2/yr), the mean wind speed (m/s) and the traceable window. */
export async function fetchSiteResource(env, db, lat, lng) {
  if (!isValidLatLng(lat, lng)) {
    const e = new Error('Valid latitude (-90..90) and longitude (-180..180) are required.');
    e.code = 'BAD_COORDINATES';
    throw e;
  }
  const gridKey = Number(lat).toFixed(3) + ',' + Number(lng).toFixed(3);
  const cached = await resourceCacheGet(db, gridKey);
  if (cached && cacheFresh(cached, RESOURCE_TTL_MS)) {
    return {
      lat: cached.lat, lng: cached.lng, ghiAnnualKwhM2: cached.ghi_annual,
      windMeanMs: cached.wind_ms, days: cached.days,
      windowStart: cached.window_start, windowEnd: cached.window_end,
      elevationM: cached.elevation_m, cached: true,
      source: 'NASA POWER Daily Point API (community=RE)'
    };
  }

  const window = lastMonthWindow();
  const url = NASA_DAILY_URL + '?parameters=ALLSKY_SFC_SW_DWN,WS10M&community=RE' +
    '&longitude=' + encodeURIComponent(Number(lng).toFixed(4)) +
    '&latitude=' + encodeURIComponent(Number(lat).toFixed(4)) +
    '&start=' + window.start + '&end=' + window.end + '&format=JSON';
  const res = await fetchWithTimeout(url, { headers: { 'User-Agent': NOMINATIM_UA } });
  if (!res.ok) throw new Error('NASA POWER request failed (' + res.status + ')');
  const data = await res.json().catch(() => ({}));
  const props = data.properties && data.properties.parameter ? data.properties.parameter : {};
  const ghiDays = props.ALLSKY_SFC_SW_DWN || {};
  const windDays = props.WS10M || {};
  const keys = Object.keys(ghiDays).filter((k) => /^\d{8}$/.test(k));
  if (!keys.length) throw new Error('NASA POWER returned no daily data for this location');

  let ghiSum = 0, ghiCount = 0, windSum = 0, windCount = 0;
  for (const k of keys) {
    const g = Number(ghiDays[k]), w = Number(windDays[k]);
    /* NASA fill value is -999; skip it instead of averaging it in. */
    if (Number.isFinite(g) && g >= 0 && g <= 12) { ghiSum += g; ghiCount++; }
    if (Number.isFinite(w) && w >= 0 && w <= 150) { windSum += w; windCount++; }
  }
  if (!ghiCount) throw new Error('NASA POWER returned no valid daily irradiance for this location');
  const ghiAnnualKwhM2 = Math.round((ghiSum / ghiCount) * 365.2425 * 100) / 100;
  const windMeanMs = windCount ? Math.round((windSum / windCount) * 100) / 100 : null;
  const gridLat = data.geometry && data.geometry.coordinates ? Number(data.geometry.coordinates[1]) : Number(lat);
  const gridLng = data.geometry && data.geometry.coordinates ? Number(data.geometry.coordinates[0]) : Number(lng);
  const elevationM = data.geometry && typeof data.geometry.elevation === 'number' ? data.geometry.elevation : null;
  const rec = {
    lat: gridLat, lng: gridLng, ghiAnnualKwhM2, windMeanMs,
    days: keys.length, windowStart: window.startISO, windowEnd: window.endISO, elevationM
  };
  await resourceCachePut(db, gridKey, rec);
  return { ...rec, cached: false, source: 'NASA POWER Daily Point API (community=RE)' };
}
