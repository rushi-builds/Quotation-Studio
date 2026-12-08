/* Site location resolve + NASA POWER resource numbers.
   Mirrors the Excel workbook's flow exactly: forward geocode of the location
   text (Google when a key exists, else Nominatim) and then NASA POWER for the
   measured resource values. Both are cached in D1 so repeated resolves for
   the same site never re-hit the upstream APIs. */

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const NOMINATIM_UA = 'QuotationStudio/1.0 (KTM Energy Experts; solar quotation tool; single-user)';
const NASA_DAILY_URL = 'https://power.larc.nasa.gov/api/temporal/daily/point';
const GEO_TTL_MS = 1000 * 60 * 60 * 24 * 180;
const RESOURCE_TTL_MS = 1000 * 60 * 60 * 24 * 30;

let lastNominatimAt = 0;

/* ---- forward geocode helpers -------------------------------------------
   The dealer types what is on the bill: a village, a colony, a building or a
   society name, sometimes the whole address with a house number. Nominatim's
   free-form search returns nothing for many of those, which is why the studio
   appeared to "not fetch" locations at all. Three fixes live here:

     1. coordinates pasted as "18.52, 73.85" are used as they are;
     2. a provider that understands bare Indian place names (Open-Meteo's
        geocoder) is tried before giving up;
     3. the query is retried in progressively simpler forms — last 3 address
        parts, last 2, the locality alone — with "Maharashtra, India" added
        when the text carries no state, because a bare colony name is
        ambiguous worldwide but not in Maharashtra.
   Every attempt is bounded and cached under the ORIGINAL query, so a repeat
   resolve for the same address costs nothing. */
const OPEN_METEO_GEOCODE_URL = 'https://geocoding-api.open-meteo.com/v1/search';

function parseCoordinates(text) {
  const m = String(text || '').match(/^\s*(-?\d{1,3}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/);
  if (!m) return null;
  const lat = Number(m[1]), lng = Number(m[2]);
  return isValidLatLng(lat, lng) ? { lat, lng } : null;
}

/* The same text in the forms a geocoder can actually match, best first.
   Dealers type "Kothrud Pune", "Sai Nagar Phaltan", "Baramati MIDC" — no
   commas, a locality in front and often a suffix (Nagar, MIDC, Colony,
   Vasti) behind. So the ladder keeps shortening the text from BOTH ends,
   longest first, and always prefers a word that is long enough to be a place
   name on its own. */
function queryLadder(q) {
  const seen = new Set();
  const out = [];
  const push = (s, minLen) => {
    const v = normalizeQuery(s);
    if (!v || v.length < (minLen || 4)) return;
    const k = v.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push(v);
  };
  push(q, 3);
  const parts = q.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length > 1) {
    push(parts.slice(-3).join(', '));
    push(parts.slice(-2).join(', '));
    push(parts[parts.length - 1]);
  }
  const words = q.replace(/,/g, ' ').split(/\s+/).filter(Boolean);
  if (words.length > 1) {
    /* "Baramati MIDC" → "Baramati" before "MIDC": the leading word names the
       town, the trailing one is usually the suffix. */
    for (let k = words.length - 1; k >= 1; k--) {
      push(words.slice(0, k).join(' '));
      push(words.slice(-k).join(' '));
    }
  }
  /* Finally, the state: a bare colony name is ambiguous worldwide but not in
     Maharashtra, and this is the form providers index most reliably. */
  if (!/maharashtra|maharastra|india/i.test(q)) {
    const bases = out.slice(0, 4);
    for (const b of bases) push(b + ', Maharashtra, India', 3);
  }
  return out.slice(0, 8);
}

/* A quotation is for a site in India. A namesake abroad — "Midco" in
   California, "Pune" in Timor-Leste — is a wrong answer, not a match, so a
   foreign hit is skipped unless the dealer typed a foreign country. */
const FOREIGN_QUERY = /\b(usa|u\.s\.a|united states|uk|england|uae|dubai|abu dhabi|nepal|sri lanka|bangladesh|bhutan|oman|qatar|saudi|kuwait|singapore|malaysia|australia|canada|germany|africa|kenya|timor)\b/i;
function foreignAllowed(q) { return FOREIGN_QUERY.test(q); }
function isIndian(hit) {
  const code = String(hit && hit.countryCode || '').toUpperCase();
  return code ? code === 'IN' : true; /* no code offered: the text check below decides */
}


async function geocodeOpenMeteo(q) {
  const url = OPEN_METEO_GEOCODE_URL + '?name=' + encodeURIComponent(q) +
    '&count=5&language=en&format=json';
  const res = await fetch(url, { headers: { 'User-Agent': NOMINATIM_UA } });
  if (!res.ok) throw new Error('Open-Meteo geocoding failed (' + res.status + ')');
  const data = await res.json().catch(() => ({}));
  const results = (data && Array.isArray(data.results) ? data.results : []);
  /* "Pune" also exists in Timor-Leste and "Phaltan" is not unique either. An
     Indian quote must not land on a foreign grid point, so an Indian hit wins
     whenever the provider offers one. */
  const hit = results.find((r) => String(r.country_code || '').toUpperCase() === 'IN') || results[0];
  if (!hit) return null;
  const lat = Number(hit.latitude), lng = Number(hit.longitude);
  if (!isValidLatLng(lat, lng)) return null;
  const label = [hit.name, hit.admin2, hit.admin1, hit.country].filter(Boolean).join(', ');
  return { lat, lng, displayName: label || q, source: 'Open-Meteo Geocoding', countryCode: String(hit.country_code || '').toUpperCase() };
}

async function geocodeNominatim(q) {
  /* Nominatim policy: identifying User-Agent, max 1 request/second. */
  const waitMs = 1100 - (Date.now() - lastNominatimAt);
  if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
  lastNominatimAt = Date.now();
  const url = NOMINATIM_URL + '?q=' + encodeURIComponent(q) + '&format=jsonv2&limit=1&addressdetails=1';
  const res = await fetch(url, { headers: { 'User-Agent': NOMINATIM_UA, 'Accept-Language': 'en' } });
  if (!res.ok) throw new Error('Nominatim geocoding failed (' + res.status + ')');
  const data = await res.json().catch(() => []);
  const hit = (Array.isArray(data) ? data : [])[0];
  if (!hit) return null;
  const lat = Number(hit.lat), lng = Number(hit.lon);
  if (!isValidLatLng(lat, lng)) return null;
  const countryCode = String((hit.address && hit.address.country_code) || '').toUpperCase();
  return { lat, lng, displayName: String(hit.display_name || q), source: 'OpenStreetMap Nominatim', countryCode };
}

function normalizeQuery(q) {
  return String(q || '').trim().replace(/\s+/g, ' ');
}

function geoKey(q) {
  return normalizeQuery(q).toLowerCase();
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
  try {
    return await db.prepare(
      'SELECT lat, lng, display_name, source, created_at FROM site_geo_cache WHERE query_key = ?'
    ).bind(key).first();
  } catch (_) {
    return null;
  }
}

async function geoCachePut(db, key, lat, lng, displayName, source) {
  try {
    await db.prepare(
      'INSERT OR REPLACE INTO site_geo_cache (query_key, lat, lng, display_name, source, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(key, lat, lng, displayName.slice(0, 500), source, new Date().toISOString()).run();
  } catch (_) { /* cache failure never blocks the answer */ }
}

async function resourceCacheGet(db, key) {
  try {
    return await db.prepare(
      'SELECT lat, lng, ghi_annual, wind_ms, days, window_start, window_end, elevation_m, created_at FROM site_resource_cache WHERE grid_key = ?'
    ).bind(key).first();
  } catch (_) {
    return null;
  }
}

async function resourceCachePut(db, key, rec) {
  try {
    await db.prepare(
      'INSERT OR REPLACE INTO site_resource_cache (grid_key, lat, lng, ghi_annual, wind_ms, days, window_start, window_end, elevation_m, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(key, rec.lat, rec.lng, rec.ghiAnnualKwhM2, rec.windMeanMs, rec.days,
      rec.windowStart, rec.windowEnd, rec.elevationM, new Date().toISOString()).run();
  } catch (_) { /* cache failure never blocks the answer */ }
}

/* Forward geocode. Google when GOOGLE_GEOCODING_API_KEY is set (same key the
   Excel SETTINGS sheet holds), else OpenStreetMap Nominatim. */
export async function resolveLocation(env, db, query) {
  const q = normalizeQuery(query);
  if (!q || q.length < 3 || q.length > 200) {
    const e = new Error('Provide a location text between 3 and 200 characters.');
    e.code = 'BAD_QUERY';
    throw e;
  }
  const key = geoKey(q);
  /* Coordinates pasted straight from Google Maps skip geocoding entirely. */
  const coords = parseCoordinates(q);
  if (coords) {
    const displayName = 'Coordinates ' + coords.lat.toFixed(4) + ', ' + coords.lng.toFixed(4);
    return { lat: coords.lat, lng: coords.lng, displayName, source: 'Coordinates', cached: false, matchedQuery: q };
  }
  const cached = await geoCacheGet(db, key);
  if (cached && cacheFresh(cached, GEO_TTL_MS)) {
    return {
      lat: cached.lat, lng: cached.lng,
      displayName: cached.display_name, source: cached.source, cached: true
    };
  }

  const gKey = String(env.GOOGLE_GEOCODING_API_KEY || '').trim();
  if (gKey) {
    try {
      const url = 'https://maps.googleapis.com/maps/api/geocode/json?address=' +
        encodeURIComponent(q) + '&key=' + encodeURIComponent(gKey);
      const res = await fetch(url);
      if (!res.ok) throw new Error('Google geocoding failed (' + res.status + ')');
      const data = await res.json().catch(() => ({}));
      const hit = (data.results || [])[0];
      if (data.status !== 'OK' || !hit) throw new Error('Google geocoding returned ' + (data.status || 'no result'));
      const lat = Number(hit.geometry && hit.geometry.location && hit.geometry.location.lat);
      const lng = Number(hit.geometry && hit.geometry.location && hit.geometry.location.lng);
      if (!isValidLatLng(lat, lng)) throw new Error('Google geocoding returned invalid coordinates');
      const displayName = String(hit.formatted_address || q);
      await geoCachePut(db, key, lat, lng, displayName, 'Google Geocoding API');
      return { lat, lng, displayName, source: 'Google Geocoding API', cached: false };
    } catch (_) {
      /* A key-restricted / denied Google key falls back to Nominatim, matching
         the workbook's "Google when a key exists, else Nominatim" flow. */
    }
  }

  /* Walk the ladder. Open-Meteo first: it is built for place names and needs no
     key, so "Sai Nagar, Phaltan" resolves where Nominatim's free-form search
     often returns nothing. Nominatim follows for street-level and landmark
     text. The first hit wins; a failed provider never throws past the ladder. */
  const attempts = queryLadder(q);
  let upstream = null;
  const allowForeign = foreignAllowed(q);
  for (const candidate of attempts) {
    const om = await geocodeOpenMeteo(candidate).catch((err) => { upstream = err; return null; });
    if (om && (allowForeign || isIndian(om))) {
      await geoCachePut(db, key, om.lat, om.lng, om.displayName, om.source);
      return { ...om, cached: false, matchedQuery: candidate };
    }
    const nom = await geocodeNominatim(candidate).catch((err) => { upstream = err; return null; });
    if (nom && (allowForeign || isIndian(nom))) {
      await geoCachePut(db, key, nom.lat, nom.lng, nom.displayName, nom.source);
      return { ...nom, cached: false, matchedQuery: candidate };
    }
  }
  /* Every provider refused the request — that is an outage, not "no such
     place", and the dealer must be told which one it was. */
  if (upstream) throw upstream;
  const e = new Error('No coordinates found for "' + q + '". Tried ' + attempts.length +
    ' forms of the address. Type a nearby town, or paste the latitude and longitude (18.52, 73.85).');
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
  const res = await fetch(url, { headers: { 'User-Agent': NOMINATIM_UA } });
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
