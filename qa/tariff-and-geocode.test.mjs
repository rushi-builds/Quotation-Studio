/* MSEDCL tariff model + site geocode ladder.
   Run: node qa/tariff-and-geocode.test.mjs

   Asserts the two things a quotation cannot get wrong:
     1. the ₹/unit it offers comes from the published FY 2026-27 schedule
        (MERC Case 75 of 2025), category by category, duty included;
     2. a location typed the way a dealer types it — a colony, a village, a
        bare landmark, pasted coordinates — resolves, and a provider outage is
        reported as an outage instead of "place not found".
   Pure Node, no dependencies, so it runs without the worker's node_modules. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const T = require('../assets/js/tariff-model.js');
const { resolveLocation } = await import('../platform/cloudflare/src/site-geo.mjs');

/* ---------- tariff ---------- */
assert.equal(T.FY, 'FY 2026-27');
assert.match(T.ORDER, /Case No\. 75 of 2025/);

/* LT-I(B) marginal unit: 17.53 energy + 1.60 wheeling = 19.13, +16% duty */
const resTop = T.suggestFor('residential');
assert.equal(resTop.value, 22.19, 'residential marginal unit = 17.53 + 1.60 + 16% duty');
assert.match(resTop.label, /above 500 units/);

/* The next slab down, and the flat commercial / industrial rates. */
assert.equal(T.presets('residential')[1].value, 19.29, '301–500 slab = 15.03 + 1.60 + 16%');
assert.equal(T.suggestFor('commercial').value, 12.52, 'LT-II(A) = 8.51 + 1.60 + 21% duty + ₹0.29 ToSE');
assert.equal(T.suggestFor('commercial-b').value, 17.13, 'LT-II(B) = 12.40 + 1.52 + 21% + ToSE');
assert.equal(T.suggestFor('commercial-c').value, 20.15, 'LT-II(C) = 14.89 + 1.52 + 21% + ToSE');
assert.equal(T.suggestFor('industrial').value, 9.25, 'HT I(A) = 8.44 + 0.81, duty left to the bill');

/* A housing society is priced on the same residential ladder. */
assert.equal(T.suggestFor('rwa').value, resTop.value);
assert.equal(T.suggestFor('society').value, resTop.value);

/* Telescopic blending, so a bill can be reconstructed from units. */
const blended = T.blendedRate('residential', 600);
assert.ok(Math.abs(blended - 8275 / 600) < 1e-9, '600 units blend to ₹13.79 before duty');
assert.ok(Math.abs(T.monthlyBill('residential', 600) - (100 * 5.56 + 200 * 12.40 + 200 * 16.63 + 100 * 19.13) * 1.16) < 1e-6);

/* ToD and the grid support charge are published, not hidden. */
assert.equal(T.GRID_SUPPORT_CHARGE.lt, 1.96);
assert.equal(T.GRID_SUPPORT_CHARGE.appliesAboveSanctionedKw, 10);
assert.equal(T.TOD.solarRebatePct.octToMar, 25);

/* ---------- geocode ladder ---------- */
const realFetch = globalThis.fetch;
const calls = [];
function stub(handler) {
  calls.length = 0;
  globalThis.fetch = async (url, init) => { calls.push(String(url)); return handler(String(url), init); };
}
const ok = (body) => new Response(JSON.stringify(body), { status: 200 });
const noCache = { prepare: () => ({ bind() { return { first: async () => null, run: async () => ({ success: true }) }; } }) };

try {
  /* 1. Pasted coordinates never touch a geocoder. */
  stub(() => { throw new Error('should not fetch'); });
  const c = await resolveLocation({}, noCache, '18.52, 73.85');
  assert.equal(c.source, 'Coordinates');
  assert.equal(c.lat, 18.52);
  assert.equal(c.lng, 73.85);
  assert.equal(calls.length, 0, 'coordinates resolve offline');

  /* 2. A colony name Nominatim cannot match is found by Open-Meteo. */
  /* The full address misses (an unmapped colony), so only the retry that adds
     the state may answer — exactly the case that used to fail silently. */
  stub((url) => {
    if (url.includes('geocoding-api.open-meteo.com')) {
      if (!decodeURIComponent(url).includes('Maharashtra')) return ok({});
      return ok({ results: [{ latitude: 17.99, longitude: 74.43, name: 'Phaltan', admin1: 'Maharashtra', country: 'India' }] });
    }
    return ok([]);
  });
  const g = await resolveLocation({}, noCache, 'Sai Nagar, Phaltan, Satara');
  assert.equal(g.source, 'Open-Meteo Geocoding');
  assert.equal(g.lat, 17.99);
  assert.match(g.displayName, /Phaltan/);
  assert.ok(calls.some((u) => decodeURIComponent(u).includes('Maharashtra')), 'a bare address is retried with the state');
  assert.ok(calls.length > 2, 'the ladder actually walked more than one candidate');

  /* 3. Street-level text still falls through to Nominatim when Open-Meteo misses. */
  stub((url) => {
    if (url.includes('geocoding-api.open-meteo.com')) {
      /* Only the town alone is in the dataset, as it is in reality. */
      if (/name=Pune(&|$)/.test(url)) {
        return ok({ results: [{ latitude: 18.52, longitude: 73.86, name: 'Pune', country_code: 'IN', admin1: 'Maharashtra', country: 'India' }] });
      }
      return ok({});
    }
    return ok([]);
  });
  const bare = await resolveLocation({}, noCache, 'Kothrud Pune');
  assert.equal(bare.lat, 18.52, 'a comma-less "area town" resolves on the town');
  assert.match(bare.displayName, /Pune/);

  /* 3b. A foreign namesake never wins over the Indian place. */
  stub(() => ok({ results: [
    { latitude: -9.36, longitude: 124.31, name: 'Pune', country_code: 'TL', admin1: 'Oecusse', country: 'Timor-Leste' },
    { latitude: 18.52, longitude: 73.86, name: 'Pune', country_code: 'IN', admin1: 'Maharashtra', country: 'India' }
  ] }));
  const indian = await resolveLocation({}, noCache, 'Pune');
  assert.equal(indian.lat, 18.52, 'Indian result preferred over the foreign namesake');

  /* 3c. And when ONLY a foreign namesake exists ("MIDC" → Midco, California)
     the answer is "not found", never a quotation priced on a US grid point. */
  stub((url) => (url.includes('open-meteo')
    ? ok({ results: [{ latitude: 34.93, longitude: -120.46, name: 'Midco', country_code: 'US', admin1: 'California', country: 'United States' }] })
    : ok([])));
  await assert.rejects(() => resolveLocation({}, noCache, 'Baramati MIDC'), (e) => e.code === 'NOT_FOUND');

  /* 3d. …unless the dealer really did type a foreign site. */
  stub((url) => (url.includes('open-meteo')
    ? ok({ results: [{ latitude: 34.93, longitude: -120.46, name: 'Midco', country_code: 'US', admin1: 'California', country: 'United States' }] })
    : ok([])));
  const foreign = await resolveLocation({}, noCache, 'Midco, California, USA');
  assert.equal(foreign.lat, 34.93, 'an explicitly foreign query is allowed through');

  /* 4. Street-level text still falls through to Nominatim when Open-Meteo misses. */
  stub((url) => {
    if (url.includes('nominatim.openstreetmap.org')) {
      return ok([{ lat: '17.68', lon: '74.01', display_name: 'Satara, Maharashtra, India' }]);
    }
    return ok({});
  });
  const n = await resolveLocation({}, noCache, 'Plot 12, Powai Naka, Satara');
  assert.equal(n.source, 'OpenStreetMap Nominatim');
  assert.equal(n.lat, 17.68);

  /* 4. Both providers down is an outage, not "no such place". */
  stub(() => new Response('boom', { status: 503 }));
  await assert.rejects(() => resolveLocation({}, noCache, 'Kothrud, Pune'), /geocoding failed/);

  /* 5. Genuinely unknown text is NOT_FOUND. */
  stub(() => ok([]));
  await assert.rejects(() => resolveLocation({}, noCache, 'Qzxvville'), (e) => e.code === 'NOT_FOUND');

  /* 6. Capacity & monthly-bill aware tariff selection (commercial LT-II A/B/C + residential slabs). */
  assert.equal(T.suggestFor('commercial', 10).value, 12.52, 'commercial <=20 kW -> LT-II(A) ₹12.52');
  assert.equal(T.suggestFor('commercial', 30).value, 17.13, 'commercial 20–50 kW -> LT-II(B) ₹17.13');
  assert.equal(T.suggestFor('commercial', 75).value, 20.15, 'commercial >50 kW -> LT-II(C) ₹20.15');
  assert.match(T.suggestFor('commercial', 30).gridSupportNote || '', /1\.96/);

  assert.equal(T.suggestFor('residential', { capacityKw: 2, genFactor: 1500 }).value, 14.38, '2 kW home (~250 u/mo) -> 101–300 slab ₹14.38');
  assert.equal(T.suggestFor('residential', { capacityKw: 3, genFactor: 1500 }).value, 19.29, '3 kW home (~375 u/mo) -> 301–500 slab ₹19.29');
  assert.equal(T.suggestFor('residential', { capacityKw: 5, genFactor: 1500 }).value, 22.19, '5 kW home (~625 u/mo) -> >500 slab ₹22.19');

  const exactBill260 = T.monthlyBill('residential', 260) + 130 * 1.16;
  assert.ok(Math.abs(T.unitsFromBill('residential', exactBill260, 2) - 260) < 1e-6, 'unitsFromBill inverts monthlyBill + fixed charge');
  assert.equal(T.suggestFor('residential', { capacityKw: 5, monthlyBill: exactBill260 }).value, 14.38, 'actual monthly bill overrides plant-size slab');

  /* 7. Google Geocoding API also enforces India-guard (never caches California on bare MIDC). */
  stub((url) => {
    if (url.includes('maps.googleapis.com')) {
      return ok({
        status: 'OK',
        results: [{
          formatted_address: 'Midco, CA, USA',
          address_components: [{ short_name: 'US', types: ['country'] }],
          geometry: { location: { lat: 34.93, lng: -120.46 } }
        }]
      });
    }
    return ok([]);
  });
  await assert.rejects(
    () => resolveLocation({ GOOGLE_GEOCODING_API_KEY: 'live-key' }, noCache, 'Baramati MIDC'),
    (e) => e.code === 'NOT_FOUND',
    'Google foreign hit rejected when dealer did not specify a foreign country'
  );

  /* 8. Stale foreign D1 cache entry self-heals instead of returning California for 180 days. */
  const poisonedDb = {
    saved: null,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes('site_geo_cache')) {
                return {
                  lat: 34.93, lng: -120.46,
                  display_name: 'Midco, California, United States',
                  source: 'Open-Meteo Geocoding',
                  created_at: new Date().toISOString()
                };
              }
              return null;
            },
            async run() { poisonedDb.saved = args; return { success: true }; }
          };
        }
      };
    }
  };
  stub((url) => {
    if (url.includes('geocoding-api.open-meteo.com') && decodeURIComponent(url).includes('Baramati')) {
      return ok({ results: [{ latitude: 18.15, longitude: 74.58, name: 'Baramati', country_code: 'IN', admin1: 'Maharashtra', country: 'India' }] });
    }
    return ok([]);
  });
  const healed = await resolveLocation({}, poisonedDb, 'Baramati MIDC');
  assert.equal(healed.lat, 18.15, 'poisoned foreign cache bypassed and healed with Indian coordinates');
  assert.equal(healed.cached, false);

  /* 9. Partial provider failure (Open-Meteo 503 while Nominatim responds 200 []) is NOT_FOUND, not false 502. */
  stub((url) => (url.includes('open-meteo') ? new Response('down', { status: 503 }) : ok([])));
  await assert.rejects(() => resolveLocation({}, noCache, 'Unknown Colony Xyz'), (e) => e.code === 'NOT_FOUND');

  /* 10. quotation.html wires site-estimate.js, tariff-model.js, and app.js in order,
     and clicking Lookup renders NASA POWER generation + inline slab selector + Apply button
     that locks tariffMode to manual so subsequent capacity changes do not overwrite it. */
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const qHtml = fs.readFileSync(path.join(root, 'quotation.html'), 'utf8');
  const idxSiteEst = qHtml.indexOf('assets/js/site-estimate.js');
  const idxTariff = qHtml.indexOf('assets/js/tariff-model.js');
  const idxApp = qHtml.indexOf('assets/js/app.js');
  assert.ok(idxSiteEst > 0 && idxTariff > 0 && idxSiteEst < idxApp && idxTariff < idxApp,
    'quotation.html loads site-estimate.js and tariff-model.js before app.js');

  const localSrv = fs.readFileSync(path.join(root, 'platform/local-server/server.js'), 'utf8');
  assert.ok(
    localSrv.includes("parts[0] === 'site'") && localSrv.includes("parts[1] === 'resolve'") && localSrv.includes("parts[1] === 'resource'"),
    'local-server/server.js exposes /api/site/resolve and /api/site/resource parity'
  );

  const { JSDOM } = require('jsdom');
  const dom = new JSDOM(qHtml.replace(/<script[^>]*src=[^>]*><\/script>/g, ''), {
    url: 'http://localhost/quotation.html',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    beforeParse(window) {
      const gradient = { addColorStop() {} };
      window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, {
        get(target, prop) {
          if (prop === 'measureText') return () => ({ width: 42 });
          if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => gradient;
          if (prop === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
          if (typeof prop === 'string') return target[prop] || (target[prop] = () => {});
          return undefined;
        },
        set() { return true; }
      });
      window.Element.prototype.scrollIntoView = () => {};
      Object.defineProperty(window.HTMLImageElement.prototype, 'complete', { get: () => true });
      Object.defineProperty(window.HTMLImageElement.prototype, 'naturalWidth', { get: () => 100 });
      Object.defineProperty(window.HTMLImageElement.prototype, 'naturalHeight', { get: () => 100 });
      window.fetch = async (url) => {
        const u = String(url);
        if (u.startsWith('/api/site/resolve')) {
          return ok({ ok: true, lat: 18.5074, lng: 73.8077, displayName: 'Kothrud, Pune, Maharashtra, India', source: 'Open-Meteo Geocoding', cached: false });
        }
        if (u.startsWith('/api/site/resource')) {
          return ok({
            ok: true, lat: 18.5, lng: 73.8, ghiAnnualKwhM2: 2007.5, windMeanMs: 3.1,
            days: 365, windowStart: '2025-11-01', windowEnd: '2026-10-31', elevationM: 560,
            source: 'NASA POWER Daily Point API (community=RE)', cached: false
          });
        }
        return new Response('{}', { status: 404 });
      };
    }
  });
  const scripts = [
    'content.js', 'engineering.js', 'finance.js', 'storage-catalog.js', 'bess.js', 'rainwater.js',
    'additional-systems.js', 'supplement-design.js', 'icons.js', 'proposal-marks.js', 'charts.js',
    'model.js', 'rate-model.js', 'tariff-model.js', 'site-estimate.js', 'state.js', 'catalogue-data.js',
    'equipment.js', 'render.js', 'editor.js', 'experience.js', 'export.js', 'app.js', 'pricing-auto.js'
  ].map((f) => fs.readFileSync(path.join(root, 'assets/js', f), 'utf8')).join('\n;\n');
  dom.window.eval(scripts);
  dom.window.document.dispatchEvent(new dom.window.Event('DOMContentLoaded', { bubbles: true }));

  const doc = dom.window.document;
  const addrInput = doc.getElementById('custAddress');
  const capInput = doc.getElementById('capacity');
  capInput.value = '2';
  capInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  addrInput.value = 'Kothrud, Pune';
  doc.getElementById('siteFetchBtn').click();
  await new Promise((r) => setTimeout(r, 80));

  const meta = doc.getElementById('siteFetchStatus');
  assert.match(meta.textContent, /2007\.5 kWh\/m²\/yr GHI × PR 0\.828 = 1662 kWh\/kWp\/yr \(applied\)/,
    'NASA POWER GHI × SiteEstimate.DEFAULT_PR (0.828) = 1662 applied automatically');
  assert.equal(doc.getElementById('genFactor').value, '1662', 'genFactor auto-applied to 1662');

  const slabSel = meta.querySelector('select[aria-label="MSEDCL tariff slab"]');
  const applyTariffBtn = meta.querySelector('button.link-btn');
  assert.ok(slabSel && applyTariffBtn, 'inline slab selector and Apply button rendered');
  assert.equal(applyTariffBtn.textContent, 'Apply ₹14.38/unit', '2 kW residential suggests 101–300 slab ₹14.38');

  /* Dealer switches slab dropdown to 301–500 units (index 1, ₹19.29) and clicks Apply. */
  slabSel.value = '1';
  slabSel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.equal(applyTariffBtn.textContent, 'Apply ₹19.29/unit', 'dropdown updates Apply button rate');
  applyTariffBtn.click();
  assert.equal(doc.getElementById('tariff').value, '19.29', 'Apply writes MSEDCL rate to #tariff');

  /* Subsequent capacity edit does NOT clobber the applied MSEDCL rate because applyForm locked tariffMode=manual. */
  capInput.value = '8';
  capInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(doc.getElementById('tariff').value, '19.29', 'applied MSEDCL tariff survives subsequent capacity edit');
} finally {
  globalThis.fetch = realFetch;
}

console.log('PASS: MSEDCL FY 2026-27 tariff per category + geocode ladder + Studio end-to-end UI.');
