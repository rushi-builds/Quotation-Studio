/* The pricing block's "auto rate": follows the band, yield to the dealer, and
   come back on reset.

   Owner's requirement (2026-11-05): in the quotation's pricing block, next to
   the faint "auto" the subsidy field already shows, the rate should offer the
   band's own price — the dealer can type his own and save it, and a reset puts
   the percentage logic back in charge. The rate a saved proposal carries must
   never move because a later capacity edit or a later model change says so.

   Runs the real quotation.html, the real rate-model.js, state.js and
   pricing-auto.js in jsdom — no browser, no server, so it belongs in the
   required npm test chain.

   Run: node qa/pricing-auto.test.cjs
*/
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
let pass = 0;
const t = (name, fn) => {
  try { fn(); } catch (e) { console.error('  ✗ FAIL:', name, '→', e.message); throw e; }
  pass++;
  console.log('  ✓', name);
};

function page() {
  const html = fs.readFileSync(path.join(ROOT, 'quotation.html'), 'utf8')
    .replace(/<script[^>]*src=[^>]*><\/script>/g, '');
  const dom = new JSDOM(html, { url: 'https://quote.test/quotation.html', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.Element.prototype.scrollIntoView = function () {};
  w.Bess = { DEFAULTS: {}, enabled: (v) => !!v.bessEnabled };
  w.AdditionalSystems = { DEFAULTS: {} };
  for (const file of ['rate-model.js', 'state.js', 'pricing-auto.js']) {
    w.eval(fs.readFileSync(path.join(ROOT, 'assets/js', file), 'utf8'));
  }
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  return { w, d: w.document };
}

const rate = (w, type, kwp) => w.RateModel.ratePerWp(type, kwp);

function set(ctx, id, value, events) {
  const el = ctx.d.getElementById(id);
  el.value = String(value);
  for (const name of events || ['input', 'change']) el.dispatchEvent(new ctx.w.Event(name, { bubbles: true }));
  return el;
}

console.log('quotation pricing — auto rate, manual override, reset');

const ctx = page();
const { w, d } = ctx;
const field = () => d.getElementById('costPerWp');
const mode = () => d.getElementById('rateMode').value;

t('a new proposal is not repriced before a capacity is chosen', () => {
  /* The template ships ₹63.6/Wp; opening the page must not move it. The band is
     shown beside the field and takes over on the first capacity/type edit. */
  assert.equal(mode(), 'auto');
  assert.equal(field().value, '63.6');
  const expected = rate(w, 'residential', d.getElementById('capacity').value);
  assert.match(d.getElementById('rateAutoPrice').textContent, new RegExp('₹' + expected.toFixed(2)));
});

t('the block states the auto price, its capacity and its band', () => {
  const text = d.getElementById('rateAutoPrice').textContent;
  assert.match(text, /Auto ₹\d+\.\d\d\/Wp/);
  assert.match(text, /kWp/);
  assert.match(text, /residential \(subsidy\)/);
});

t('changing the capacity moves an auto rate with it', () => {
  set(ctx, 'capacity', '100');
  assert.equal(mode(), 'auto');
  assert.ok(Math.abs(parseFloat(field().value) - 60) < 0.01, '100 kWp residential must sit on the ₹60 floor, got ' + field().value);
});

t('changing the customer type moves it too — subsidy and non-subsidy are different bands', () => {
  set(ctx, 'customerType', 'commercial');
  assert.ok(Math.abs(parseFloat(field().value) - 45) < 0.01, '100 kWp commercial must sit on the ₹45 floor, got ' + field().value);
  assert.match(d.getElementById('rateAutoPrice').textContent, /commercial \(no subsidy\)/);
  set(ctx, 'capacity', '20');
  const auto = parseFloat(field().value);
  assert.ok(auto > 55, 'a 20 kW commercial rate must still be well above the floor, got ' + auto);
});

t('a society quotation uses the subsidy band, spelled rwa in this form', () => {
  set(ctx, 'customerType', 'rwa');
  set(ctx, 'capacity', '100');
  assert.ok(Math.abs(parseFloat(field().value) - 60) < 0.01, 'RWA must follow the subsidy floor, got ' + field().value);
  set(ctx, 'customerType', 'residential');
});

t('typing a rate takes the field over and the band stops touching it', () => {
  set(ctx, 'capacity', '30');
  const auto = parseFloat(field().value);
  set(ctx, 'costPerWp', '58.25');
  assert.equal(mode(), 'manual', 'typing must switch the proposal to manual');
  assert.match(d.getElementById('rateAutoHint').textContent, /Your rate/);
  set(ctx, 'capacity', '60');
  assert.equal(field().value, '58.25', 'a manual rate must survive a capacity change');
  set(ctx, 'customerType', 'commercial');
  assert.equal(field().value, '58.25', 'a manual rate must survive a customer-type change');
  void auto;
});

t('reset puts the percentage logic back in charge', () => {
  set(ctx, 'capacity', '100');
  set(ctx, 'customerType', 'commercial');
  d.getElementById('rateAutoReset').click();
  assert.equal(mode(), 'auto');
  assert.ok(Math.abs(parseFloat(field().value) - 45) < 0.01, 'reset must land on the band rate, got ' + field().value);
  set(ctx, 'capacity', '50');
  assert.ok(Math.abs(parseFloat(field().value) - rate(w, 'commercial', 50)) < 0.01, 'auto must keep following after a reset');
});

t('a rate typed below ₹45 is flagged, not silently kept', () => {
  set(ctx, 'customerType', 'commercial');
  set(ctx, 'capacity', '100');
  set(ctx, 'costPerWp', '40');
  assert.equal(field().value, '40', 'the dealer\'s number is never overwritten');
  assert.equal(d.getElementById('rateAutoBox').dataset.warn, 'below-floor');
  assert.match(d.getElementById('rateAutoHint').textContent, /Below the ₹45\.00\/Wp floor/);
  set(ctx, 'costPerWp', '45.5');
  assert.equal(d.getElementById('rateAutoBox').dataset.warn, '', 'a rate back inside the band clears the warning');
  /* A curated residential rate under the band's own ₹60 floor is the dealer's
     call - only ₹45 is hard. */
  set(ctx, 'customerType', 'residential');
  set(ctx, 'costPerWp', '58');
  assert.equal(d.getElementById('rateAutoBox').dataset.warn, '', '₹58 is above the absolute floor');
  d.getElementById('rateAutoReset').click();
  assert.equal(mode(), 'auto', 'back on the band for the next check');
});

t('the button only offers itself when the field is off the band', () => {
  const button = d.getElementById('rateAutoReset');
  set(ctx, 'customerType', 'commercial');
  set(ctx, 'capacity', '100');
  assert.ok(Math.abs(parseFloat(field().value) - 45) < 0.01, 'precondition: on the band');
  assert.equal(button.hidden, true, 'a field already on the band has nothing to reset');
  set(ctx, 'costPerWp', '61');
  assert.equal(button.hidden, false, 'a manual rate must offer the way back');
  assert.equal(button.textContent, 'Reset to auto');
});

t('a proposal saved before auto existed opens as manual and is never re-priced', () => {
  const legacy = { custName: 'Legacy Customer', capacity: '7', customerType: 'residential', costPerWp: '63.6' };
  w.StateStore.applyForm(legacy);
  assert.equal(mode(), 'manual', 'an old proposal carries an agreed price, not a mode');
  assert.equal(field().value, '63.6');
  set(ctx, 'capacity', '50');
  assert.equal(field().value, '63.6', 'opening an old quotation must never re-price it');
});

t('a proposal saved on auto reopens on auto, on the price it was saved with', () => {
  w.StateStore.applyForm({ capacity: '100', customerType: 'industrial', costPerWp: '45.00', rateMode: 'auto' });
  assert.equal(mode(), 'auto');
  assert.equal(field().value, '45.00', 'loading a proposal must not rewrite its price');
  set(ctx, 'capacity', '20');
  assert.ok(Math.abs(parseFloat(field().value) - rate(w, 'industrial', 20)) < 0.01,
    'the next capacity edit must apply the band, got ' + field().value);
});

t('the mode travels with the proposal, so a save keeps it', () => {
  assert.equal(w.StateStore.collectForm().rateMode, 'auto');
  set(ctx, 'costPerWp', '59.5');
  assert.equal(w.StateStore.collectForm().rateMode, 'manual');
  assert.equal(w.StateStore.collectForm().costPerWp, '59.5');
});

t('the auto rate can never leave the band, whatever the capacity', () => {
  w.StateStore.applyForm({ rateMode: 'auto' });
  for (const [kwp, type] of [['1', 'residential'], ['3', 'residential'], ['100', 'commercial'], ['500', 'industrial'], ['5000', 'commercial']]) {
    set(ctx, 'customerType', type);
    set(ctx, 'capacity', kwp);
    const value = parseFloat(field().value);
    const floor = w.RateModel.bands[w.RateModel.bandOf(type)].floor;
    assert.ok(value >= floor - 0.01 && value <= w.RateModel.anchor + 0.01,
      kwp + ' kWp ' + type + ' priced at ' + value + ', outside ' + floor + '–' + w.RateModel.anchor);
  }
});

t('the pricing-info copy states the rate basis once, correctly', () => {
  const html = fs.readFileSync(path.join(ROOT, 'quotation.html'), 'utf8');
  const start = html.indexOf('Pricing info');
  const info = html.slice(start, html.indexOf('</details>', start));
  assert.doesNotMatch(info, /GST included/);
  assert.match(info, /ex-GST/);
  assert.match(info, /100 kW/);
  assert.doesNotMatch(info, /by 20 kW|by 3 kW/);
});

/* ---------- MSEDCL Maharashtra / Pune capacity-slab auto tariff checks ---------- */
console.log('\nquotation tariff — MSEDCL Pune/Maharashtra capacity slabs, manual override, reset');

const tCtx = page();
const tField = () => tCtx.d.getElementById('tariff');
const tMode = () => tCtx.d.getElementById('tariffMode').value;

t('a new untouched proposal keeps its shipped ₹9.5/unit default while offering the MSEDCL slab', () => {
  assert.equal(tMode(), 'auto');
  assert.equal(tField().value, '9.5');
  assert.match(tCtx.d.getElementById('tariffAutoPrice').textContent, /Auto ₹14\.5\/unit · 7 kWp · MSEDCL LT-I/);
  assert.equal(tCtx.d.getElementById('tariffAutoReset').hidden, false);
  assert.equal(tCtx.d.getElementById('tariffAutoReset').textContent, 'Use auto');
});

t('changing capacity or customer type updates an auto tariff across MSEDCL Pune/Maharashtra slabs', () => {
  set(tCtx, 'capacity', '1');
  assert.equal(tField().value, '8.5');
  assert.match(tCtx.d.getElementById('tariffAutoPrice').textContent, /Auto ₹8\.5\/unit · 1 kWp · MSEDCL LT-I ≤1\.5 kW/);

  set(tCtx, 'capacity', '3');
  assert.equal(tField().value, '12.5');
  assert.match(tCtx.d.getElementById('tariffAutoPrice').textContent, /Auto ₹12\.5\/unit · 3 kWp · MSEDCL LT-I >2\.5–4\.5 kW/);

  set(tCtx, 'capacity', '5');
  assert.equal(tField().value, '14.5');

  set(tCtx, 'capacity', '10');
  assert.equal(tField().value, '16.5');

  set(tCtx, 'customerType', 'commercial');
  assert.equal(tField().value, '11');
  assert.match(tCtx.d.getElementById('tariffAutoPrice').textContent, /Auto ₹11\/unit · 10 kWp · MSEDCL LT-II\(A\)/);

  set(tCtx, 'capacity', '30');
  assert.equal(tField().value, '14.5');
  assert.match(tCtx.d.getElementById('tariffAutoPrice').textContent, /MSEDCL LT-II\(B\)/);

  set(tCtx, 'capacity', '75');
  assert.equal(tField().value, '16.5');
  assert.match(tCtx.d.getElementById('tariffAutoPrice').textContent, /MSEDCL LT-II\(C\)/);

  set(tCtx, 'capacity', '200');
  assert.equal(tField().value, '15');
  assert.match(tCtx.d.getElementById('tariffAutoPrice').textContent, /MSEDCL HT-II/);

  set(tCtx, 'customerType', 'industrial');
  assert.equal(tField().value, '9.5');
  assert.match(tCtx.d.getElementById('tariffAutoPrice').textContent, /MSEDCL HT-I/);

  set(tCtx, 'capacity', '15');
  assert.equal(tField().value, '8.5');
  assert.match(tCtx.d.getElementById('tariffAutoPrice').textContent, /MSEDCL LT-V\(A\)/);

  set(tCtx, 'capacity', '50');
  assert.equal(tField().value, '10');
  assert.match(tCtx.d.getElementById('tariffAutoPrice').textContent, /MSEDCL LT-V\(B\)/);

  set(tCtx, 'customerType', 'rwa');
  assert.equal(tField().value, '18');
  assert.match(tCtx.d.getElementById('tariffAutoPrice').textContent, /MSEDCL LT-I society >20 kW/);

  set(tCtx, 'capacity', '10');
  assert.equal(tField().value, '16.5');

  set(tCtx, 'customerType', 'residential');
  assert.equal(tField().value, '16.5');
});

t('typing a custom tariff switches to manual and survives both capacity and customer-type edits', () => {
  set(tCtx, 'tariff', '11.75');
  assert.equal(tMode(), 'manual');
  assert.equal(tCtx.d.getElementById('tariffAutoReset').hidden, false);
  assert.equal(tCtx.d.getElementById('tariffAutoReset').textContent, 'Reset to auto');
  assert.match(tCtx.d.getElementById('tariffAutoHint').textContent, /Your tariff/);
  set(tCtx, 'capacity', '3');
  assert.equal(tField().value, '11.75', 'manual tariff must survive capacity edits');
  set(tCtx, 'customerType', 'rwa');
  assert.equal(tField().value, '11.75', 'manual tariff must survive customer-type edits');
});

t('clicking Reset to auto restores the active MSEDCL capacity-slab tariff', () => {
  set(tCtx, 'capacity', '10');
  set(tCtx, 'customerType', 'rwa');
  tCtx.d.getElementById('tariffAutoReset').click();
  assert.equal(tMode(), 'auto');
  assert.equal(tField().value, '16.5', 'reset on 10 kWp rwa must restore ₹16.5/unit');
  assert.equal(tCtx.d.getElementById('tariffAutoReset').hidden, true);
  set(tCtx, 'customerType', 'commercial');
  assert.equal(tField().value, '11', 'subsequent category change keeps following auto');
  set(tCtx, 'capacity', '40');
  assert.equal(tField().value, '14.5', 'subsequent capacity change keeps following auto');
});

t('a legacy proposal with a saved tariff opens as manual and never re-tariffs', () => {
  tCtx.w.StateStore.applyForm({ custName: 'Legacy Tariff', capacity: '7', customerType: 'residential', tariff: '10' });
  assert.equal(tMode(), 'manual');
  assert.equal(tField().value, '10');
  set(tCtx, 'capacity', '25');
  assert.equal(tField().value, '10', 'opening an older proposal must never overwrite its saved tariff on capacity edit');
  set(tCtx, 'customerType', 'rwa');
  assert.equal(tField().value, '10', 'opening an older proposal must never overwrite its saved tariff on type edit');
});

t('a saved auto-tariff proposal reopens on auto and persists tariffMode', () => {
  tCtx.w.StateStore.applyForm({ capacity: '10', customerType: 'rwa', tariff: '16.5', tariffMode: 'auto' });
  assert.equal(tMode(), 'auto');
  assert.equal(tField().value, '16.5');
  assert.equal(tCtx.w.StateStore.collectForm().tariffMode, 'auto');
  set(tCtx, 'capacity', '3');
  set(tCtx, 'customerType', 'residential');
  assert.equal(tField().value, '12.5');
  assert.equal(tCtx.w.StateStore.collectForm().tariff, '12.5');
});

/* ---------- 2-way Total Project Price & Savings assumptions checks ---------- */
console.log('\nquotation total project price — 2-way sync with Finance.compute');

const Finance = require('../assets/js/finance.js');
const pCtx = page();
const totalEl = () => pCtx.d.getElementById('totalProjectPrice');
const rateEl = () => pCtx.d.getElementById('costPerWp');
const gstEl = () => pCtx.d.getElementById('gstPercent');
const capEl = () => pCtx.d.getElementById('capacity');
const rateModeEl = () => pCtx.d.getElementById('rateMode');

t('boot syncs totalProjectPrice to default grossTotal without mutating rate or form state', () => {
  assert.equal(rateModeEl().value, 'auto');
  assert.equal(rateEl().value, '63.6');
  assert.equal(totalEl().value, '484823');
  assert.equal('totalProjectPrice' in pCtx.w.StateStore.collectForm(), false);
  const f = Finance.compute({
    capacity: capEl().value,
    costPerKwp: String(parseFloat(rateEl().value) * 1000),
    gstPercent: gstEl().value
  });
  assert.equal(Math.round(f.grossTotal), 484823);
});

t('typing totalProjectPrice syncs costPerWp with zero rupee discrepancy in Finance.compute', () => {
  const cases = [
    { cap: '5', gst: '8.9', total: 325000 },
    { cap: '7', gst: '8.9', total: 480000 },
    { cap: '3', gst: '12', total: 215000 },
    { cap: '25', gst: '8.9', total: 1350000 },
    { cap: '100', gst: '8.9', total: 5445000 },
    { cap: '500', gst: '5', total: 25500000 }
  ];
  for (const c of cases) {
    set(pCtx, 'capacity', c.cap);
    set(pCtx, 'gstPercent', c.gst);
    set(pCtx, 'totalProjectPrice', String(c.total));
    assert.equal(rateModeEl().value, 'manual');
    assert.equal(totalEl().value, String(c.total), 'typed total preserved');
    const f = Finance.compute({
      capacity: capEl().value,
      costPerKwp: String(parseFloat(rateEl().value) * 1000),
      gstPercent: gstEl().value
    });
    assert.equal(Math.round(f.grossTotal), c.total, `${c.cap} kWp @ ${c.gst}% GST -> expected ₹${c.total}, got ${f.grossTotal}`);
  }
});

t('typing a total below the ₹45/Wp floor triggers the below-floor warning and Reset to auto restores band total', () => {
  set(pCtx, 'customerType', 'commercial');
  set(pCtx, 'capacity', '5');
  set(pCtx, 'gstPercent', '8.9');
  set(pCtx, 'totalProjectPrice', '200000');
  assert.equal(pCtx.d.getElementById('rateAutoBox').dataset.warn, 'below-floor');
  pCtx.d.getElementById('rateAutoReset').click();
  assert.equal(rateModeEl().value, 'auto');
  assert.equal(pCtx.d.getElementById('rateAutoBox').dataset.warn, '');
  const expectedGross = Math.round(parseFloat(rateEl().value) * 5 * 1000 * 1.089);
  assert.equal(totalEl().value, String(expectedGross));
});

t('editing costPerWp, gstPercent, capacity or loading a proposal updates totalProjectPrice', () => {
  set(pCtx, 'capacity', '10');
  set(pCtx, 'gstPercent', '8.9');
  set(pCtx, 'costPerWp', '60');
  assert.equal(totalEl().value, String(Math.round(10 * 60 * 1000 * 1.089)));
  set(pCtx, 'gstPercent', '12');
  assert.equal(totalEl().value, String(Math.round(10 * 60 * 1000 * 1.12)));
  set(pCtx, 'capacity', '0');
  assert.equal(totalEl().disabled, true);
  assert.equal(totalEl().value, '');
  pCtx.w.StateStore.applyForm({ capacity: '5', gstPercent: '8.9', costPerWp: '59.687787', rateMode: 'manual' });
  assert.equal(totalEl().disabled, false);
  assert.equal(totalEl().value, '325000');
});

t('tariff label is renamed to Electricity Unit Rate (₹/unit) and genFactor stays 1460', () => {
  const tariffLabel = pCtx.d.querySelector('label[for="tariff"]');
  assert.ok(tariffLabel, 'tariff label exists');
  assert.equal(tariffLabel.textContent.trim(), 'Electricity Unit Rate (₹/unit)');
  assert.equal(pCtx.d.getElementById('genFactor').value, '1460');
});

console.log(`\n${pass} pricing auto checks passed.`);
