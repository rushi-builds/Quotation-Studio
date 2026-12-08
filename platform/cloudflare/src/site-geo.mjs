/* Site location resolve + NASA POWER resource numbers.
   Mirrors the Excel workbook's flow: forward geocode of the location text
   (Google when a key exists, else Open-Meteo + Nominatim) and then NASA POWER
   for the measured resource values. Both are cached in D1 so repeated resolves
   for the same site never re-hit the upstream APIs. */

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const NOMINATIM_UA = 'QuotationStudio/1.0 (KTM Energy Experts; solar quotation tool; single-user)';
const OPEN_METEO_GEOCODE_URL = 'https://geocoding-api.open-meteo.com/v1/search';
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
    for (let k = words.length - 1; k >= 1; k--) {
      push(words.slice(0, k).join(' '));
      push(words.slice(-k).join(' '));
    }
  }
  if (!/maharashtra|maharastra|india/i.test(q)) {
    const bases = out.slice(0, 4);
    for (const b of bases) push(b + ', Maharashtra, India', 3);
  }
  return out.slice(0, 8);
}

/* Compact candidate list for Nominatim (street-level fallback): avoids firing
   8 sequential 1.1s-throttled requests for a single resolve while still
   covering full street text + state-qualified locality. */
function nominatimLadder(q, allowForeign) {
  const seen = new Set();
  const out = [];
  const push = (s) => {
    const v = normalizeQuery(s);
    if (!v || v.length < 3) return;
    const k = v.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push(v);
  };
  push(q);
  if (!allowForeign && !/maharashtra|maharastra|india/i.test(q)) {
    push(q + ', Maharashtra, India');
  }
  const parts = q.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length > 1) {
    const tail = parts.slice(-2).join(', ');
    push(!allowForeign && !/india/i.test(tail) ? tail + ', Maharashtra, India' : tail);
  }
  return out.slice(0, 3);
}

/* A quotation is for a site in India unless the dealer explicitly typed a
   foreign country. Namesakes abroad ("Midco, California", "Pune, Timor-Leste")
   must never win — across Google, Open-Meteo, Nominatim, OR stale D1 cache. */
const FOREIGN_QUERY = /\b(usa|u\.s\.a|united states|uk|england|uae|dubai|abu dhabi|nepal|sri lanka|bangladesh|bhutan|oman|qatar|saudi|kuwait|singapore|malaysia|australia|canada|germany|africa|kenya|timor)\b/i;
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

async function geocodeGoogle(q, gKey, allowForeign) {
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
    const countryComp = Array.isArray(item.address_components)
      ? item.address_components.find((c) => Array.isArray(c.types) && c.types.includes('country'))
      : null;
    const countryCode = String((countryComp && countryComp.short_name) || '').toUpperCase();
    const displayName = String(item.formatted_address || q);
    const candidate = { lat, lng, displayName, source: 'Google Geocoding API', countryCode };
    if (allowForeign || isIndian(candidate)) return { okEmpty: false, hit: candidate };
  }
  return { okEmpty: true, hit: null };
}

async function geocodeOpenMeteo(q) {
  const url = OPEN_METEO_GEOCODE_URL + '?name=' + encodeURIComponent(q) +
    '&count=5&language=en&format=json';
  const res = await fetchWithTimeout(url, { headers: { 'User-Agent': NOMINATIM_UA } });
  if (!res.ok) throw new Error('Open-Meteo geocoding failed (' + res.status + ')');
  const data = await res.json().catch(() => ({}));
  const results = (data && Array.isArray(data.results) ? data.results : []);
  const hit = results.find((r) => String(r.country_code || '').toUpperCase() === 'IN') || results[0];
  if (!hit) return null;
  const lat = Number(hit.latitude), lng = Number(hit.longitude);
  if (!isValidLatLng(lat, lng)) return null;
  const label = [hit.name, hit.admin2, hit.admin1, hit.country].filter(Boolean).join(', ');
  return {
    lat, lng,
    displayName: label || q,
    source: 'Open-Meteo Geocoding',
    countryCode: String(hit.country_code || '').toUpperCase()
  };
}

async function geocodeNominatim(q, allowForeign) {
  /* Nominatim policy: identifying User-Agent, max 1 request/second. */
  const waitMs = 1100 - (Date.now() - lastNominatimAt);
  if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
  lastNominatimAt = Date.now();
  const url = NOMINATIM_URL + '?q=' + encodeURIComponent(q) +
    (!allowForeign ? '&countrycodes=in' : '') +
    '&format=jsonv2&limit=1&addressdetails=1';
  const res = await fetchWithTimeout(url, { headers: { 'User-Agent': NOMINATIM_UA, 'Accept-Language': 'en' } });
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
   Excel SETTINGS sheet holds), else fast Open-Meteo place ladder followed by
   targeted Nominatim street-level fallback. */
export async function resolveLocation(env, db, query) {
  const q = normalizeQuery(query);
  if (!q || q.length < 3 || q.length > 200) {
    const e = new Error('Provide a location text between 3 and 200 characters.');
    e.code = 'BAD_QUERY';
    throw e;
  }
  const key = geoKey(q);
  const allowForeign = foreignAllowed(q);

  /* Coordinates pasted straight from Google Maps skip geocoding entirely. */
  const coords = parseCoordinates(q);
  if (coords) {
    const displayName = 'Coordinates ' + coords.lat.toFixed(4) + ', ' + coords.lng.toFixed(4);
    return { lat: coords.lat, lng: coords.lng, displayName, source: 'Coordinates', cached: false, matchedQuery: q };
  }

  const cached = await geoCacheGet(db, key);
  if (cached && cacheFresh(cached, GEO_TTL_MS)) {
    const cachedHit = { lat: Number(cached.lat), lng: Number(cached.lng), displayName: cached.display_name };
    if (isValidLatLng(cachedHit.lat, cachedHit.lng) && (allowForeign || isIndian(cachedHit))) {
      return {
        lat: cached.lat, lng: cached.lng,
        displayName: cached.display_name, source: cached.source, cached: true
      };
    }
  }

  const gKey = String((env && env.GOOGLE_GEOCODING_API_KEY) || '').trim();
  if (gKey) {
    try {
      const googleCandidates = [q];
      if (!allowForeign && !/maharashtra|maharastra|india/i.test(q)) {
        googleCandidates.push(q + ', Maharashtra, India');
      }
      for (const gq of googleCandidates) {
        const gRes = await geocodeGoogle(gq, gKey, allowForeign);
        if (gRes && gRes.hit) {
          await geoCachePut(db, key, gRes.hit.lat, gRes.hit.lng, gRes.hit.displayName, gRes.hit.source);
          return {
            lat: gRes.hit.lat, lng: gRes.hit.lng,
            displayName: gRes.hit.displayName, source: gRes.hit.source, cached: false
          };
        }
      }
    } catch (_) {
      /* A key-restricted / denied Google key degrades cleanly to Open-Meteo + Nominatim. */
    }
  }

  /* Two-stage ladder:
     1. Open-Meteo across all candidates first (fast, unthrottled, excels at
        Indian villages/towns/talukas/districts).
     2. Nominatim only if Open-Meteo found nothing, on up to 3 targeted street/
        locality forms so a single search never stalls for 9+ seconds. */
  const attempts = queryLadder(q);
  let anyProviderResponded = false;
  let lastUpstreamErr = null;

  for (const candidate of attempts) {
    try {
      const om = await geocodeOpenMeteo(candidate);
      anyProviderResponded = true;
      if (om && (allowForeign || isIndian(om))) {
        await geoCachePut(db, key, om.lat, om.lng, om.displayName, om.source);
        return { ...om, cached: false, matchedQuery: candidate };
      }
    } catch (err) {
      lastUpstreamErr = err;
    }
  }

  const nomAttempts = nominatimLadder(q, allowForeign);
  for (const candidate of nomAttempts) {
    try {
      const nom = await geocodeNominatim(candidate, allowForeign);
      anyProviderResponded = true;
      if (nom && (allowForeign || isIndian(nom))) {
        await geoCachePut(db, key, nom.lat, nom.lng, nom.displayName, nom.source);
        return { ...nom, cached: false, matchedQuery: candidate };
      }
    } catch (err) {
      lastUpstreamErr = err;
    }
  }

  /* Only report 502 outage when EVERY provider request failed; if at least one
     geocoder answered 200 with no Indian match, report honest 404 NOT_FOUND. */
  if (!anyProviderResponded && lastUpstreamErr) throw lastUpstreamErr;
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
