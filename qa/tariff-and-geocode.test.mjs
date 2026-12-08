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
} finally {
  globalThis.fetch = realFetch;
}

console.log('PASS: MSEDCL FY 2026-27 tariff per category + geocode ladder (coordinates, colony name, street, outage, not-found).');
