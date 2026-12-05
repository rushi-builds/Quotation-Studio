/* ==========================================================================
   Reconcile (rendered) - the pages must DISPLAY what the engine computed
   --------------------------------------------------------------------------
   companion to reconcile.test.js, which proves the engine's arithmetic.
   This file boots the real app in jsdom, changes capacity through the real
   input element, and reads each figure back out of the DOM, so a renderer
   that drifts from the engine fails here even when the engine is correct.

   Every displayed value is checked against an independent recomputation -
   the form's own defaults are read at runtime rather than assumed.

   Run: node qa/reconcile-render.test.js
   ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.error('  ✗ FAIL: ' + name + ' → ' + e.message); }
}
const assert = require('node:assert/strict');

/* ---------- canvas stub (same approach as the project's jsdom harness) ---------- */
function mockCtx() {
  const gradient = { addColorStop() {} };
  return new Proxy({}, {
    get(target, prop) {
      if (prop === 'measureText') return () => ({ width: 42 });
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => gradient;
      if (prop === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
      if (typeof prop === 'string') {
        if (!(prop in target)) target[prop] = () => {};
        return target[prop];
      }
      return undefined;
    },
    set() { return true; }
  });
}

const pageErrors = [];
function bootApp() {
  let html = fs.readFileSync(path.join(ROOT, 'quotation.html'), 'utf8')
    .replace(/<script[^>]*src=[^>]*><\/script>/g, '');
  /* jsdom fetches nothing, so inline every stylesheet the page links: layout
     rules (the sticky summary bar) only exist for a style-aware assertion. */
  html = html.replace(/<link[^>]*rel=["']stylesheet["'][^>]*>/gi, (tag) => {
    const href = /href=["']([^"']+)["']/i.exec(tag);
    if (!href || /^https?:/i.test(href[1])) return tag;
    const file = path.join(ROOT, href[1].split(/[?#]/)[0]);
    if (!fs.existsSync(file)) return tag;
    return '<style data-from="' + href[1] + '">' + fs.readFileSync(file, 'utf8') + '</style>';
  });
  const dom = new JSDOM(html, {
    url: 'http://localhost/quotation.html',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.HTMLCanvasElement.prototype.getContext = function () { return mockCtx(); };
      window.Element.prototype.scrollIntoView = function () {};
      Object.defineProperty(window.HTMLImageElement.prototype, 'complete', { get: () => true });
      Object.defineProperty(window.HTMLImageElement.prototype, 'naturalWidth', { get: () => 100 });
      Object.defineProperty(window.HTMLImageElement.prototype, 'naturalHeight', { get: () => 100 });
      window.devicePixelRatio = 2;
      window.confirm = () => true;
      window.addEventListener('error', (e) => pageErrors.push(e.message));
    }
  });
  const { window } = dom;
  /* the order matches quotation.html, so page wiring behaves as it does live */
  const src = ['content.js', 'engineering.js', 'finance.js', 'storage-catalog.js', 'bess.js', 'rainwater.js', 'additional-systems.js',
    'supplement-design.js', 'icons.js', 'charts.js', 'model.js', 'state.js', 'catalogue-data.js', 'equipment.js',
    'render.js', 'editor.js', 'experience.js', 'salutation.js', 'briefing.js', 'export.js', 'workspace-prefs.js',
    'app.js', 'control-panel.js']
    .map((f) => fs.readFileSync(path.join(ROOT, 'assets/js', f), 'utf8')).join('\n;\n');
  window.eval(src);
  window.document.dispatchEvent(new window.Event('DOMContentLoaded', { bubbles: true }));
  return window;
}

/* ---------- independent arithmetic (shares nothing with finance.js) ---------- */
function expected(cap, cfg) {
  const ratio = Math.round(((cap * 1000) / cfg.wattage) * 1e6) / 1e6;
  const count = Math.ceil(ratio);
  const installed = count * cfg.wattage / 1000;
  const cost = cap * cfg.rate;
  const gross = cost + cost * cfg.gstPct / 100;
  let subsidy = 30000 * Math.min(installed, 2);
  if (installed > 2) subsidy += 18000 * Math.min(installed - 2, 1);
  subsidy = Math.min(subsidy, 78000);
  const net = gross - subsidy;
  const annualGen = installed * cfg.genFactor;
  let cum = 0, payback = NaN;
  for (let y = 0; y < 25; y++) {
    const before = cum;
    cum += annualGen * Math.pow(1 - cfg.deg / 100, y) * cfg.tariff * Math.pow(1 + cfg.esc / 100, y);
    if (Number.isNaN(payback) && cum >= net) payback = y + (net - before) / (cum - before);
  }
  return { count, installed, cost, gross, subsidy, net, annualGen, annualSaving: annualGen * cfg.tariff, lifetime: cum, payback };
}

const inr = (n) => '₹' + Math.round(n).toLocaleString('en-IN');
const num = (n) => Math.round(n).toLocaleString('en-IN');
function short(n) {
  const a = Math.abs(n);
  if (a >= 1e7) return '₹' + (Math.round((n / 1e7) * 100) / 100) + ' Cr';
  if (a >= 1e5) return '₹' + (Math.round((n / 1e5) * 100) / 100) + ' L';
  return inr(n);
}
const digit = (text) => parseFloat(String(text).replace(/[^\d.]/g, ''));

/* =============================================================== run ===== */
const w = bootApp();
const d = w.document;
const txt = (id) => (d.getElementById(id) || {}).textContent || '';
const setInput = (id, value) => {
  const el = d.getElementById(id);
  el.value = String(value);
  el.dispatchEvent(new w.Event('input', { bubbles: true }));
};

/* read the shipping defaults out of the form instead of assuming them */
const cfg = {
  genFactor: digit(d.getElementById('genFactor').value),
  /* the form quotes ₹/Wp; the engine and this expectation work in ₹/kWp */
  rate: digit(d.getElementById('costPerWp').value) * 1000,
  gstPct: digit(d.getElementById('gstPercent').value),
  tariff: digit(d.getElementById('tariff').value),
  esc: digit(d.getElementById('escalation').value),
  deg: digit(d.getElementById('degradation').value),
  /* The clearance is no longer a literal default: it is derived from these
     two, so they are what the defaults pin. */
  tilt: digit(d.getElementById('tiltDeg').value),
  latitude: digit(d.getElementById('latitudeDeg').value),
  wattage: digit(d.getElementById('moduleWattage').value)
};

let bootErrors = pageErrors.length;

console.log('- Reconcile (rendered): the shipped defaults are pinned -');
/* Two different things seed the form, and they disagreeing is a real risk:
     · StateStore.DEFAULTS (state.js) - applied on boot and when resuming a proposal
     · the HTML value attributes      - applied by "New proposal"
   Reading the live value alone is tautological (the test would simply follow
   whatever the default became), so BOTH sources are pinned explicitly. */
const REVIEWED = {
  capacity: '7', genFactor: '1460', costPerWp: '63.6', gstPercent: '8.9',
  tariff: '9.5', escalation: '4', degradation: '0.5',
  co2Factor: '0.71', treeFactor: '22', moduleWattage: '545',
  moduleLengthMm: '2272', moduleWidthMm: '1133',
  /* Waaree Bi-55-545 datasheet figures - the shipped template module */
  moduleVoc: '49.76', moduleVmp: '41.9', moduleIsc: '13.9', moduleImp: '13.02',
  moduleVocBetaPct: '-0.25', moduleVmpBetaPct: '-0.36',
  /* Sungrow SG7.0RT datasheet figures - the shipped template inverter */
  inverterVmaxDc: '1100', mpptMinV: '160', mpptMaxV: '1000', inverterMaxCurrentA: '54',
  /* engineering design basis - the assumptions the whole engineering section
     stands on, so they are pinned here rather than left to drift */
  tiltDeg: '15', latitudeDeg: '18.52', shadeHalfWindowHours: '3', roofSetbackM: '0.6',
  windSpeed: '39', buildingHeightM: '10', windK1: '1', windK3: '1', windK4: '1',
  netUpliftCp: '1.2', anchorsPerModule: '4',
  minAmbientC: '0', maxCellC: '65',
  electrodeLengthM: '3', electrodeDiaM: '0.05', electrodeEfficiency: '0.75',
  thunderstormDays: '30', moduleWeightKg: '28', rackKgPerM2: '2.5',
  roofLoadBenchmarkKgM2: '60'
};
const authored = (id) => d.getElementById(id).getAttribute('value');
/* the shipped default, read once - restore points must not hardcode a rate */
const DEFAULT_RATE = authored('costPerWp');
for (const [id, want] of Object.entries(REVIEWED)) {
  check(id + ' = ' + want + ' in StateStore.DEFAULTS (used on boot)', () => {
    assert.equal(w.StateStore.DEFAULTS[id], want);
  });
  check(id + ' = ' + want + ' as the HTML default (used by "New proposal")', () => {
    assert.equal(authored(id), want);
  });
}
check('live form values match the authored defaults', () => {
  for (const [id, want] of Object.entries(REVIEWED)) {
    assert.equal(d.getElementById(id).value, want, id + ' live value');
  }
});
check('every authored default satisfies its own step and min', () => {
  /* A default in the step's own terms is not a free choice: 63.6 against
     step="0.5" is a step mismatch, which flags the field and makes the spinners
     snap to 63.5/64. Guard the whole sheet, not just the rate. */
  for (const input of d.querySelectorAll('input[type="number"][value]')) {
    const step = input.getAttribute('step');
    if (!step || step === 'any') continue;
    assert.equal(input.validity.stepMismatch, false,
      input.id + ' default ' + input.value + ' does not fit step ' + step);
    assert.equal(input.validity.rangeUnderflow, false, input.id + ' is below min');
    assert.equal(input.validity.rangeOverflow, false, input.id + ' is above max');
  }
});
check('the 8.9 % default matches the 70:30 composite rule, not the pre-reform 12 %', () => {
  assert.equal(Math.round((0.7 * 5 + 0.3 * 18) * 10) / 10, 8.9);
  assert.notEqual(w.StateStore.DEFAULTS.gstPercent, '12');
});
check('roof clearance factor is present, editable, and blank means derive', () => {
  const el = d.getElementById('roofClearanceFactor');
  assert.equal(el.disabled, false);
  assert.equal(el.value, '', 'blank by default so the geometry decides');
  assert.equal(authored('roofClearanceFactor'), null, 'no authored default to fall back on');
});

console.log('- Reconcile (rendered): ₹/Wp form rate maps to the ₹/kWp engine -');
check('the form quotes ₹/Wp and the legacy ₹/kWp field is gone', () => {
  assert.ok(d.getElementById('costPerWp'), 'costPerWp input must exist');
  assert.equal(d.getElementById('costPerKwp'), null, 'the old ₹/kWp input must be removed');
});
check('₹90/Wp becomes ₹90,000/kWp for the engine', () => {
  setInput('costPerWp', 90);
  setInput('capacity', 7);
  assert.equal(w.Render.lastState.costPerKwp, '90000', 'engine input');
  assert.equal(w.Finance.compute(w.Render.lastState).projectCost, 630000, 'project cost');
});
check('editing the ₹/Wp rate moves the quoted price', () => {
  setInput('costPerWp', 75);
  assert.equal(w.Finance.compute(w.Render.lastState).projectCost, 525000, '7 kWp × ₹75/Wp');
  assert.equal(txt('v_inCostNet'), inr(525000 * 1.089 - 78000), 'exec hero follows the rate');
  setInput('costPerWp', DEFAULT_RATE);
  assert.equal(w.Finance.compute(w.Render.lastState).projectCost, 7 * DEFAULT_RATE * 1000, 'restored');
});
check('a fractional ₹/Wp rate is preserved, not rounded', () => {
  setInput('costPerWp', 88.5);
  assert.equal(w.Render.lastState.costPerKwp, '88500');
  setInput('costPerWp', DEFAULT_RATE);
});
check('a proposal saved with the old ₹/kWp field still resumes its own price', () => {
  /* legacy blob: form.costPerKwp only, no costPerWp */
  w.StateStore.applyForm({ costPerKwp: '64500' });
  assert.equal(d.getElementById('costPerWp').value, '64.5', '₹64,500/kWp must resume as ₹64.5/Wp');
  setInput('costPerWp', DEFAULT_RATE);
});
check('a fresh ₹/Wp value is never re-converted when the form is re-applied', () => {
  w.StateStore.applyForm({ costPerWp: '88' });
  assert.equal(d.getElementById('costPerWp').value, '88');
  setInput('costPerWp', DEFAULT_RATE);
});
check('saving an option captures ₹/Wp and it survives the round trip', () => {
  setInput('capacity', 7);
  setInput('costPerWp', 90);
  d.getElementById('optName').value = 'QA ₹/Wp option';
  d.getElementById('optSave').click();
  const saved = (w.__qsOptions || [])[0];
  assert.ok(saved, 'an option must be saved');
  assert.equal(saved.fields.costPerWp, '90', 'the option snapshot carries ₹/Wp');
  assert.equal(saved.fields.costPerKwp, undefined, 'no ₹/kWp in a new snapshot');
  /* clean up so later page-count assertions are unaffected */
  const del = d.getElementById('optDelete') || d.querySelector('[data-opt-delete]');
  if (del) del.click();
  setInput('costPerWp', DEFAULT_RATE);
});

console.log('- Reconcile (rendered): the panel reports derived totals while typing -');
check('the generation field explains its own derived total', () => {
  setInput('capacity', 7);
  setInput('genFactor', 1460);
  const hint = txt('hintGenFactor');
  assert.ok(hint.includes(num(10344.1) + ' kWh'), 'hint must show the year-1 total, got: ' + hint);
  assert.ok(hint.includes('7.085 kWp installed'), 'hint must name the installed array, got: ' + hint);
});
check('the generation hint follows a capacity change with no preview scrolling', () => {
  setInput('capacity', 10);
  assert.ok(txt('hintGenFactor').includes(num(10.355 * 1460) + ' kWh'), txt('hintGenFactor'));
  assert.ok(txt('hintGenFactor').includes('10.355 kWp installed'), txt('hintGenFactor'));
  setInput('capacity', 7);
});
check('the cost field explains the project cost it produces', () => {
  setInput('capacity', 7);
  setInput('costPerWp', 90);
  const hint = txt('hintCostPerWp');
  assert.ok(hint.includes(inr(630000)), 'hint must show ex-GST cost, got: ' + hint);
  assert.ok(hint.includes(inr(630000 * 1.089)), 'hint must show the GST-inclusive total, got: ' + hint);
  assert.ok(hint.includes('ex-GST') && hint.includes('with GST'), 'hint must label both, got: ' + hint);
});
check('both hints follow a rate change', () => {
  setInput('costPerWp', 80);
  assert.ok(txt('hintCostPerWp').includes(inr(560000)), txt('hintCostPerWp'));
  setInput('costPerWp', 90);
});
check('the hints report the shipped default rate', () => {
  setInput('costPerWp', DEFAULT_RATE);
  assert.ok(txt('hintCostPerWp').includes(inr(7 * DEFAULT_RATE * 1000)),
    'default rate hint: ' + txt('hintCostPerWp'));
});
check('the hints degrade honestly with no capacity instead of showing ₹0', () => {
  setInput('capacity', 0);
  assert.ok(/capacity/i.test(txt('hintGenFactor')), txt('hintGenFactor'));
  setInput('capacity', 7);
});
check('the live summary is pinned inside a sticky bar', () => {
  const bar = d.querySelector('.studio-overview-bar');
  assert.ok(bar, 'sticky wrapper must exist');
  assert.ok(bar.contains(d.querySelector('.studio-overview')), 'the summary lives inside the bar');
  assert.equal(w.getComputedStyle(bar).position, 'sticky', 'the bar must be sticky');
  assert.equal(w.getComputedStyle(bar).backgroundColor, 'rgb(255, 255, 255)',
    'the bar needs an opaque backdrop or the fields scroll through it');
});
check('the sticky bar releases on a narrow screen so it cannot cover fields', () => {
  const css = fs.readFileSync(path.join(ROOT, 'assets/css/control-panel.css'), 'utf8');
  /* pull the max-width:1100px block out by balancing braces - the sheet is minified-ish */
  const at = /@media\s*\(\s*max-width:\s*1100px\s*\)\s*\{/.exec(css);
  assert.ok(at, 'a narrow-screen override must exist');
  let i = at.index + at[0].length - 1, depth = 0, block = '';
  for (; i < css.length; i++) {
    const ch = css[i];
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) { i++; break; } }
    if (depth > 0) block += ch;
  }
  const rule = /\.studio-overview-bar\s*\{([^}]*)\}/.exec(block);
  assert.ok(rule, 'the bar must be restyled in that block');
  assert.match(rule[1], /position:\s*static/, 'the bar must fall back to static below 1100px');
});
check('the live summary still updates from the capacity input', () => {
  setInput('capacity', 3);
  assert.equal(d.querySelector('[data-metric="capacity"]').textContent, '3 kWp');
  assert.equal(d.querySelector('[data-metric="energy"]').textContent, num(3.27 * 1460) + ' kWh');
  setInput('capacity', 7);
  assert.equal(d.querySelector('[data-metric="energy"]').textContent, num(7.085 * 1460) + ' kWh');
});

/* the sweep below renders from the shipped defaults, so the rate must be back */
setInput('costPerWp', DEFAULT_RATE);
setInput('capacity', 7);

console.log('- Reconcile (rendered): capacity sweep across the pages -');
for (const cap of [1, 2, 2.5, 3, 7, 10, 25, 100]) {
  check(cap + ' kWp renders consistently on every page', () => {
    setInput('capacity', cap);
    const e = expected(cap, cfg);

    /* cover */
    assert.equal(txt('v_coverCapacity'), cap + ' kWp', 'cover capacity');
    assert.equal(txt('v_coverBadgeGen'), inr(e.annualSaving), 'cover annual savings badge');
    assert.equal(txt('v_inCostSub'), '− ' + inr(e.subsidy), 'investment subsidy');
    assert.equal(txt('v_exHeroLifetime'), '24/7', 'summary monitoring highlight');
    assert.equal(txt('v_exHeroSave'), w.Finance.compute(w.Render.lastState).installedKwp.toLocaleString('en-IN', {maximumFractionDigits:3}) + ' kWp', 'installed capacity precision');

    /* executive summary */
    assert.equal(txt('v_inCostNet'), inr(e.net), 'exec net investment');
    assert.equal(txt('v_exHeroNet'), num(e.annualGen / 12) + ' kWh', 'summary monthly generation');
    assert.equal(txt('v_inPayback'), e.payback.toFixed(1) + ' years', 'investment payback from existing projection');
    assert.ok(txt('v_exKpis').includes(num(e.annualGen) + ' kWh'), 'exec generation KPI');

    /* technical specification */
    const ts = txt('v_tsTable');
    assert.ok(ts.includes(e.count + ' modules'), 'tech spec module count');
    assert.ok(ts.includes('Installed Array Size'), 'tech spec array-size row present');
    const shownKw = parseFloat((ts.match(/([\d.]+) kWp/) || [])[1]);
    assert.ok(Math.abs(shownKw - e.installed) < 0.0005, 'tech spec installed array ' + shownKw + ' vs ' + e.installed);
    if (Math.abs(e.installed - cap) > 1e-9) {
      assert.ok(ts.includes('contracted ' + cap + ' kWp'), 'tech spec must name the contracted capacity');
    }
    const moduleArea = e.count * (digit(d.getElementById('moduleLengthMm').value) / 1000) *
      (digit(d.getElementById('moduleWidthMm').value) / 1000);
    assert.ok(ts.includes(Math.round(moduleArea) + ' m²'), 'tech spec module area');
    /* DC/AC is installed array over the WHOLE inverter bank, so read that
       bank off this same table and make the two printed figures agree. */
    const ratedText = (/Rated Output(.*?)Max\. DC Input/.exec(ts) || [])[1] || '';
    /* "21 kW total (3 × 7 kW)" for a bank, plain "7 kW" for one unit - the
       first figure is the whole AC output either way. */
    const bankTotal = parseFloat(ratedText);
    assert.ok(bankTotal > 0, 'tech spec must print a Rated Output (' + ratedText + ')');
    const dcac = (e.installed / bankTotal).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    assert.ok(ts.includes(dcac + ' : 1'), 'tech spec DC/AC ratio must use the installed array over the inverter bank');

    /* generation & savings */
    assert.equal(txt('v_svChipGen'), num(e.annualGen) + ' kWh', 'savings page generation chip');
    assert.ok(txt('v_svAssumptions').includes(cfg.genFactor + ' kWh/kWp/yr'), 'assumptions strip generation basis');

    /* investment */
    assert.equal(txt('v_inCostNet'), inr(e.net), 'investment net cost');
    assert.equal(txt('v_inCostSub'), '− ' + inr(e.subsidy), 'investment subsidy');
    /* the page prints the rate to one decimal, so read it back as a number and
       hold it to that print precision rather than to any rounding call */
    const shownRate = parseFloat(txt('v_inRate').replace(/[^\d.]/g, ''));
    assert.ok(Math.abs(shownRate - e.cost / (cap * 1000)) <= 0.05,
      'investment ₹/Wp showed ' + shownRate + ' for ' + (e.cost / (cap * 1000)));

    /* the multiplication a customer would do by hand must agree with the page */
    assert.ok(Math.abs(digit(txt('v_svChipGen')) - e.installed * cfg.genFactor) < 1,
      'shown generation must equal shown installed array × generation factor');
  });
}

console.log('- Reconcile (rendered): subsidy follows installed DC capacity -');
for (const [cap, want] of [[1, 32700], [2, 63240], [2.5, 73050], [3, 78000], [10, 78000]]) {
  check(cap + ' kWp shows the installed-capacity subsidy ' + inr(want), () => {
    setInput('capacity', cap);
    assert.equal(txt('v_inCostSub'), '− ' + inr(want));
  });
}
check('a lower figure than the installed basis is never shown below the 3 kW slab', () => {
  /* guard against a regression to contracted-capacity subsidy */
  for (const [cap, contracted] of [[2, 60000], [2.5, 69000]]) {
    setInput('capacity', cap);
    const shown = digit(txt('v_inCostSub'));
    assert.ok(shown > contracted, cap + ' kWp showed ' + shown + ', expected more than ' + contracted);
  }
});

console.log('- Reconcile (rendered): roof clearance drives the fit verdict -');
check('the same roof flips verdict when the clearance factor changes', () => {
  setInput('capacity', 7);
  setInput('availableArea', 40);
  setInput('roofClearanceFactor', 1.1);
  assert.ok(!txt('v_tsTable').includes('exceeds available area') && txt('v_tsTable').includes('subject to site verification'), 'estimated space is sufficient at ×1.1, not a verified design');
  assert.ok(txt('v_tsTable').includes(Math.ceil(w.Finance.compute(w.Render.lastState).requiredArea)+' m²'), 'indicative area must follow the entered factor');
  setInput('roofClearanceFactor', 1.4);
  assert.ok(txt('v_tsTable').includes('exceeds available area'), 'should not fit at ×1.4');
  assert.ok(txt('v_tsTable').includes(Math.ceil(w.Finance.compute(w.Render.lastState).requiredArea)+' m²'), 'indicative area must follow the entered factor');
  setInput('availableArea', '');
});

console.log('- Reconcile (rendered): commercial customers -');
check('commercial shows nil subsidy and gross investment', () => {
  setInput('capacity', 25);
  const typeEl = d.getElementById('customerType');
  typeEl.value = 'commercial';
  typeEl.dispatchEvent(new w.Event('change', { bubbles: true }));
  assert.equal(txt('v_inCostSub'), '− ₹0', 'commercial subsidy must be nil');
  assert.ok(txt('v_inCostSubCap').includes('Not applicable'), 'subsidy caption must explain why');
  const gross = 25 * cfg.rate * (1 + cfg.gstPct / 100);
  assert.equal(txt('v_inCostNet'), inr(gross), 'commercial net equals gross');
  typeEl.value = 'residential';
  typeEl.dispatchEvent(new w.Event('change', { bubbles: true }));
});

console.log('- Reconcile (rendered): the pages agree with each other -');
check('opening summary is non-financial while cover shows annual savings and investment retains pricing', () => {
  setInput('capacity', 7);
  const f = w.Finance.compute(w.Render.lastState);
  const net = inr(f.netInvestment);
  assert.equal(txt('v_coverBadgeGen'), inr(f.annualSaving), 'cover shows annual savings');
  assert.ok(!/Payback|Estimated IRR|Net Investment|Effective Solar Cost|Estimated Subsidy/i.test(txt('pageCover') + txt('pageExec')));
  assert.ok(!/₹/i.test(txt('pageExec')));
  assert.equal(txt('v_exHeroNet'), num(f.annualGen / 12) + ' kWh');
  assert.equal(txt('v_exEffectiveHint'), '');
  assert.equal(txt('v_inCostNet'), net, 'investment card must match the summary');
  assert.equal(txt('v_inCostSub'), '− ₹78,000', '7 kWp is above the subsidy cap');
});
check('generation is identical on the summary, savings page and assumptions strip', () => {
  setInput('capacity', 7);
  const gen = num(expected(7, cfg).annualGen) + ' kWh';
  assert.ok(txt('v_exKpis').includes(gen), 'summary KPI');
  assert.equal(txt('v_svChipGen'), gen, 'savings chip');
});
console.log('- Reconcile (rendered): inverter bank and optimizers on the tech spec -');
const invBlock = (ts) => ts.slice(ts.indexOf('INVERTER'));
check('one inverter keeps the plain rating and no unit count', () => {
  setInput('capacity', 7);
  setInput('inverterCount', '');
  const ts = txt('v_tsTable');
  const rated = (/Rated Output(.*?)Max\. DC Input/.exec(ts) || [])[1] || '';
  assert.ok(/^[\d.]+ kW$/.test(rated.trim()), 'single unit rated output: ' + rated);
  assert.ok(!/×\s*\d+\s*units/.test(invBlock(ts)), 'no unit count on a single inverter');
});
check('a bank rides on the existing rows: model × units, total output, no extra rows', () => {
  setInput('inverterCount', '3');
  const ts = txt('v_tsTable');
  const block = invBlock(ts);
  const model = (/Model(.*?)Type/.exec(block) || [])[1] || '';
  const rated = (/Rated Output(.*?)Max\. DC Input/.exec(block) || [])[1] || '';
  const f = w.Finance.compute(w.Render.lastState);
  assert.equal(f.inverterUnits, 3, 'the design must bank three units');
  assert.ok(model.includes('× 3 units'), 'model row states the bank: ' + model);
  assert.ok(rated.includes(f.inverterKw + ' kW total (' + f.inverterUnits + ' × ' + f.inverterUnitKw + ' kW)'),
    'rated output states total and unit size: ' + rated);
  assert.ok(!/Inverter 2|Unit 2/.test(block), 'the bank adds no per-unit rows');
  setInput('inverterCount', '');
});
check('optimizers print only when used, named by model with no per-unit wording', () => {
  /* Simulate a synced catalogue: the Excel optimizer block plus the pairing
     columns on the Sungrow row. Resolved through the store's own merge, so
     the page reads it exactly like a real workbook. */
  const cat = w.EquipmentStore.cat();
  const inv = cat.inverters.find((r) => String(r.make) === 'Sungrow' && String(r.model) === 'SG7.0RT');
  assert.ok(inv, 'shipped Sungrow row must exist');
  cat.optimizers.push({ model: 'P505', type: 'P-Series (1 module)', ratedW: 505, maxIoutA: 15, minPo3ph: 8, maxPo3ph: 22, maxKwStr3ph: 8.5, source: 'qa stub' });
  inv.optModel = 'P505'; inv.optRatedW = 505; inv.optMin = 8; inv.optMax = 22; inv.optMaxKw = 8.5; inv.optBusV = 400;
  const mode = d.getElementById('optimizerSystem');
  mode.value = 'auto';
  mode.dispatchEvent(new w.Event('change', { bubbles: true }));
  setInput('capacity', 7);
  /* banked too: the customer page must still show one optimizer line */
  setInput('inverterCount', '3');
  const ts = txt('v_tsTable');
  const block = invBlock(ts);
  const f = w.Finance.compute(w.Render.lastState);
  const st = w.Engineering.string(w.Render.lastState, { moduleCount: f.moduleCount });
  assert.ok(st && st.ok && st.optimizerCounts && st.optimizerCounts.total > 0, 'engine must derive an optimizer count');
  const line = st.optimizerCounts.total + ' × ' + st.optimizer.model + ' power optimizers';
  assert.ok(block.includes('Optimizers'), 'optimizer row present once the design uses them');
  assert.ok(block.includes(line), 'optimizer row names the model ("' + line + '"), got: ' +
    (/Optimizers(.*?)(Protection|Monitoring|Organisation)/.exec(block) || [])[1]);
  assert.ok(!/per string|modules? each/i.test(block), 'no per-unit wording on the customer page');
  /* switching the system off removes the row and touches nothing else */
  mode.value = 'none';
  mode.dispatchEvent(new w.Event('change', { bubbles: true }));
  setInput('inverterCount', '');
  setInput('capacity', 7);
  assert.ok(!invBlock(txt('v_tsTable')).includes('Optimizers'), 'no optimizer row when the design does not use them');
  cat.optimizers.pop();
  delete inv.optModel; delete inv.optRatedW; delete inv.optMin; delete inv.optMax; delete inv.optMaxKw; delete inv.optBusV;
});
check('mixed bank: 20 + 17 + 10 kW units drive one total and the strictest limits', () => {
  const toggle = d.getElementById('inverterMixed');
  toggle.checked = true;
  toggle.dispatchEvent(new w.Event('change', { bubbles: true }));
  assert.equal(d.getElementById('inverterBankField').hidden, false, 'the bank editor opens');
  assert.ok(d.getElementById('inverterBankEditor').querySelectorAll('.inverter-bank-row').length >= 1,
    'checking the box seeds the first unit from the single-inverter selection');
  assert.equal(d.getElementById('inverterModel').closest('.field').hidden, true,
    'the single-model controls step aside while the bank governs');

  const bank = [
    { make: 'Sungrow', model: 'SG20RT', qty: 1 },
    { make: 'Sungrow', model: 'SG17RT', qty: 1 },
    { make: 'Sungrow', model: 'SG10RT', qty: 1 }
  ];
  d.getElementById('inverterBank').value = JSON.stringify(bank);
  w.EquipmentStore.bankRender();
  assert.equal(d.getElementById('inverterBankEditor').querySelectorAll('.inverter-bank-row').length, 3,
    'one editor row per bank unit');
  assert.ok(/TOTAL POWER\s*47 kW|47 kW total/.test(txt('inverterBankSummary')), 'summary states the bank total: ' + txt('inverterBankSummary'));

  setInput('capacity', 50);
  const state = w.Render.lastState;
  const plan = w.Engineering.inverterBankPlan(state);
  assert.ok(plan && plan.ok, 'every unit resolves to a catalogue row');
  assert.equal(plan.count, 3);
  assert.equal(plan.totalKw, 47);
  assert.equal(plan.mpptTotal, 6, 'MPPT inputs add up across the units');
  assert.equal(plan.vmax, 1100);
  assert.equal(plan.mpptMin, 160);
  assert.equal(plan.maxIscA, 32, 'the shared Isc limit is the strictest unit');
  assert.equal(plan.phase, 3);

  /* The frozen finance module forms the rating as unit × count, so the mixed
     bank must arrive there as the true total on a single "unit". */
  assert.equal(state.inverterMixed, true);
  assert.equal(state.inverterKw, '47');
  const f = w.Finance.compute(state);
  assert.equal(f.inverterUnits, 1, 'the bank must not be multiplied by a typed count');
  assert.equal(f.inverterKw, 47);
  assert.equal(f.inverterUnitKw, 47, 'no averaged unit is invented');

  const st = w.Engineering.string(state, { moduleCount: f.moduleCount });
  assert.ok(st.ok, 'the bank supplies the DC window the single fields no longer do');
  const pool = st.inverterBank.units;
  assert.equal(pool.length, 3);
  assert.equal(st.inverterBank.unplaced, 0, 'every string fits inside the bank');
  pool.forEach((u) => assert.ok(u.cap === null || u.kwp <= u.cap + 1e-9,
    u.model + ' carries ' + u.kwp.toFixed(2) + ' kWp, above its ' + u.cap + ' kW maximum DC input'));
  assert.ok(pool.filter((u) => u.strings > 0).length >= 2, 'strings are shared across the units');

  const ts = txt('v_tsTable');
  const block = invBlock(ts);
  const make = (/Make([\s\S]*?)Model/.exec(block) || [])[1] || '';
  const model = (/Model([\s\S]*?)Type/.exec(block) || [])[1] || '';
  const type = (/Type([\s\S]*?)Rated Output/.exec(block) || [])[1] || '';
  const rated = (/Rated Output([\s\S]*?)Max\. DC Input/.exec(block) || [])[1] || '';
  const mppt = (/MPPT \/ DC-AC Ratio([\s\S]*?)Protection/.exec(block) || [])[1] || '';
  assert.ok(make.includes('Sungrow'), 'make row: ' + make);
  assert.ok(model.includes('SG20RT') && model.includes('SG17RT') && model.includes('SG10RT'),
    'model row names every unit: ' + model);
  assert.ok(type.includes('inverters') && type.includes('Three-phase'), 'type row: ' + type);
  assert.ok(rated.includes('47 kW total (20 + 17 + 10 kW)'), 'rated output: ' + rated);
  assert.ok(mppt.includes('6 MPPT inputs total'), 'MPPT row: ' + mppt);
  assert.ok(!/Inverter 2|Unit 2/.test(block), 'the mixed bank adds no per-unit rows');

  /* Custom units & kW shorthand parsing resolve cleanly while keeping unknown non-custom models rejected. */
  const kwMatch = w.EquipmentStore.datasheetRow('inverters', 'Sungrow', '10kw');
  assert.ok(kwMatch && kwMatch.model === 'SG10RT', '10kw shorthand matches Sungrow SG10RT');
  const fronius3ph = w.EquipmentStore.datasheetRow('inverters', 'Fronius', '10kw', { phase: 3 });
  const fronius1ph = w.EquipmentStore.datasheetRow('inverters', 'Fronius', '10kw', { phase: 1 });
  assert.equal(fronius3ph && fronius3ph.phase, 3, 'phase-hinted Fronius 10kw picks 3-phase Symo');
  assert.equal(fronius1ph && fronius1ph.phase, 1, 'phase-hinted Fronius 10kw picks 1-phase Primo');
  assert.equal(w.EquipmentStore.strictMinNum('41.25 / 22'), 22, 'slash maxIscA uses strict minimum input');
  assert.equal(w.EquipmentStore.strictMinNum('40.5/24.8'), 24.8, 'compact slash maxIscA uses strict minimum input');

  const mixedCustomState = Object.assign({}, w.Render.lastState, {
    capacity: '25',
    inverterMixed: true,
    inverterBank: JSON.stringify([
      { make: 'Sungrow', model: '10kw', kw: 10, custom: true, qty: 1 },
      { make: 'Solis', model: 'S5-15K', kw: 15, phase: 3, mppt: 2, maxDcKw: 22.5, vmaxDc: 1100, mpptMin: 180, mpptMax: 1000, maxIscA: '40', custom: true, customMake: true, qty: 1 }
    ])
  });
  const mixedCustomPlan = w.Engineering.inverterBankPlan(mixedCustomState);
  assert.equal(mixedCustomPlan.ok, true);
  assert.equal(mixedCustomPlan.totalKw, 25);
  assert.equal(mixedCustomPlan.phase, 3);
  assert.equal(mixedCustomPlan.units[0].model, 'SG10RT', 'Sungrow 10kw resolves to full Excel SG10RT specs');
  assert.equal(mixedCustomPlan.units[1].make, 'Solis');
  assert.equal(mixedCustomPlan.hasCustomUnits, true);

  /* An unknown unit must not silently replace the single inverter. */
  d.getElementById('inverterBank').value = JSON.stringify([{ make: 'Sungrow', model: 'SG999RT', qty: 1 }]);
  w.EquipmentStore.bankRender();
  setInput('capacity', 50);
  assert.equal(w.Render.lastState.inverterMixed, false, 'an unresolved unit falls back to the single path');
  assert.ok(/Not in the catalogue/.test(txt('inverterBankWarning')), 'the editor says which unit is unknown');

  /* Switching the bank off restores the single-inverter controls. */
  toggle.checked = false;
  toggle.dispatchEvent(new w.Event('change', { bubbles: true }));
  d.getElementById('inverterBank').value = '';
  setInput('capacity', 7);
  assert.equal(d.getElementById('inverterBankField').hidden, true);
  assert.equal(d.getElementById('inverterModel').closest('.field').hidden, false, 'single-model controls return');
  const back = w.Render.lastState;
  assert.equal(back.inverterMixed, false);
  assert.notEqual(back.inverterKw, '47', 'the single inverter rating is used again');
});
check('no runtime errors during the whole sweep', () => {
  assert.equal(pageErrors.length, bootErrors, pageErrors.join(' | '));
});

/* =================================================================== report */
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
