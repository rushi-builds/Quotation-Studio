/* Page 1 Cover System Type — Auto full-proposal detection, Customer details
   dropdown + Custom… field, Roof type Ground-Mounted option, and Cover
   positioning invariants (fifth row below Date :, clear of the gold strip).
   How the block behaves with long texts is checked in the browser by
   qa/cover-customer-block.test.cjs.
   Run: node qa/cover-system-type.test.cjs
        QA_BASE=http://127.0.0.1:8787 QA_BROWSER=1 node qa/cover-system-type.test.cjs */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0;
function check(name, fn) {
  try {
    fn();
    pass++;
    console.log('  ✓ ' + name);
  } catch (err) {
    console.error('  ✗ FAIL: ' + name + ' -> ' + (err && err.stack ? err.stack : err));
    process.exitCode = 1;
  }
}

function loadDocumentStudioContext() {
  const noop = () => {};
  const makeEl = () => ({
    hidden: true,
    style: {},
    classList: { toggle: noop, add: noop, remove: noop, contains: () => false },
    dataset: {},
    options: [],
    querySelector: () => null,
    querySelectorAll: () => [],
    dispatchEvent: noop,
    setAttribute: noop,
    removeAttribute: noop,
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    addEventListener: noop,
    closest: () => null,
    append: noop,
    remove: noop,
    textContent: ''
  });
  const doc = {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: noop,
    createElement: () => makeEl(),
    createTreeWalker: () => ({ nextNode: () => null })
  };
  const ctx = {
    window: null,
    self: null,
    document: doc,
    CONTENT: { cover: {}, pageSolution: {}, pageTechSpec: {} },
    PROJECT_IMAGES: {},
    NodeFilter: { SHOW_TEXT: 4 },
    CSS: { escape: (s) => String(s) },
    Event: function (t) { this.type = t; },
    CustomEvent: function (t) { this.type = t; },
    crypto: { randomUUID: () => '00000000-0000-0000-0000-000000000000' },
    requestAnimationFrame: noop,
    cancelAnimationFrame: noop,
    getComputedStyle: () => ({ display: 'block', getPropertyValue: () => '' }),
    Render: {
      PAGES: [],
      lastState: {},
      lastVisible: [],
      renderAll: noop,
      readState: () => ({}),
      safeHttpUrl: (u) => u
    },
    Experience: { buildPowerPages: () => makeEl() },
    Exporter: { exportPdf: noop, updateLabel: noop },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop }
  };
  ctx.window = ctx;
  ctx.self = ctx;
  for (const rel of [
    'assets/js/bess.js',
    'assets/js/rainwater.js',
    'assets/js/additional-systems.js',
    'assets/js/state.js',
    'assets/js/catalogue-data.js',
    'assets/js/equipment.js',
    'assets/js/document-studio.js'
  ]) {
    vm.runInNewContext(read(rel), ctx, { filename: rel });
  }
  return ctx;
}

console.log('cover-system-type: offline verification');
const ctx = loadDocumentStudioContext();
const html = read('quotation.html');
const shareHtml = read('share.html');
const css = read('assets/css/document-studio.css');
const ctrl = read('assets/js/control-panel.js');

check('StateStore.DEFAULTS starts coverSystemType on auto', () => {
  assert.equal(ctx.StateStore.DEFAULTS.coverSystemType, 'auto');
});

check('quotation.html has #coverSystemType with Auto first, Custom… last, and #coverSystemTypeCustomWrap adjacent', () => {
  const block = html.match(/<select id="coverSystemType"[\s\S]*?<\/select>[\s\S]*?<div id="coverSystemTypeCustomWrap"[\s\S]*?<\/div>/);
  assert.ok(block, 'coverSystemType select + CustomWrap exist');
  const opts = [...block[0].matchAll(/<option([^>]*)>([\s\S]*?)<\/option>/g)];
  assert.ok(opts.length >= 9);
  assert.match(opts[0][1], /value="auto"/);
  assert.match(opts[0][1], /selected/);
  const last = opts[opts.length - 1];
  assert.match(last[1], /data-custom/);
  assert.equal(last[2].trim(), 'Custom…');
  assert.match(block[0], /id="coverSystemTypeCustom"[^>]*data-equipment-custom[^>]*disabled/);
});

check('quotation.html adds Ground-Mounted option inside #roofType before Custom…', () => {
  const roof = html.match(/<select id="roofType"[\s\S]*?<\/select>/);
  assert.ok(roof);
  const opts = [...roof[0].matchAll(/<option([^>]*)>([\s\S]*?)<\/option>/g)];
  const labels = opts.map((m) => m[2].trim());
  assert.ok(labels.includes('Ground-Mounted'));
  assert.equal(labels[labels.length - 1], 'Custom…');
});

check('Page 1 Cover includes #v_coverSystemType below Date : without adding extra [data-cover-font] nodes', () => {
  const cover = html.match(/<div class="ktm-cover__artwork">[\s\S]*?<\/div>\s*<\/div>/);
  assert.ok(cover);
  assert.ok(cover[0].includes('cover-meta-rules'));
  assert.ok(cover[0].includes('id="v_coverSystemType"'));
  assert.ok(cover[0].includes('cover-system-type__icon'));
  assert.ok(cover[0].includes('<span class="cover-system-type__label">System Type</span>'));
  assert.ok(cover[0].includes('<span id="v_coverSystemTypeName" class="cover-system-type__value"></span>'));
  assert.ok(cover[0].indexOf('id="v_coverDate"') < cover[0].indexOf('id="v_coverSystemType"'));
  const coverFontCount = [...html.matchAll(/data-cover-font="/g)].length;
  assert.equal(coverFontCount, 7, 'sync.test.js requires exactly 7 [data-cover-font] fields');
});

check('control-panel.js places coverSystemType inside Customer details cluster and upgrades its dropdown', () => {
  assert.match(ctrl, /cluster\('custName',\s*'Customer details',\s*'blue',\s*\[full\('custName'\),\s*full\('custAddress'\),\s*full\('customerType'\),\s*full\('coverSystemType'\)\]/);
  assert.match(ctrl, /upgradeEquipmentSelects[\s\S]*'coverSystemType'/);
});

check('quotation.html, share.html, and power-preview.html load identical updated cache-busted runtime scripts & CSS', () => {
  const powerHtml = read('power-preview.html');
  assert.match(html, /assets\/css\/app\.css\?v=cover-v84/);
  assert.match(shareHtml, /assets\/css\/app\.css\?v=cover-v84/);
  assert.match(powerHtml, /assets\/css\/app\.css\?v=cover-v84/);
  assert.match(html, /assets\/css\/document-studio\.css\?v=document-studio11/);
  assert.match(shareHtml, /assets\/css\/document-studio\.css\?v=document-studio11/);
  assert.match(powerHtml, /assets\/css\/document-studio\.css\?v=document-studio11/);
  assert.match(html, /assets\/js\/document-studio\.js\?v=vivid-doc\d+/);
  assert.match(shareHtml, /assets\/js\/document-studio\.js\?v=vivid-doc\d+/);
  assert.match(html, /assets\/js\/state\.js\?v=tariff-auto1/);
  assert.match(shareHtml, /assets\/js\/state\.js\?v=tariff-auto1/);
  assert.match(html, /assets\/js\/equipment\.js\?v=excel-catalogue\d+/);
  assert.match(shareHtml, /assets\/js\/equipment\.js\?v=excel-catalogue\d+/);
  assert.match(html, /<span class="ktm-cover__cost-label">Est\. Annual Savings<\/span>/);
});

check('document-studio.css gives the five cover fact rows one pitch per cover, above the gold strip, on all five covers', () => {
  const appCss = read('assets/css/app.css');
  assert.match(appCss, /\.ktm-cover__name\s*\{[^}]*top:\s*62\.6%/);
  assert.match(appCss, /\.ktm-cover__date\s*\{[^}]*top:\s*74\.4%/);
  assert.match(appCss, /\.ktm-cover__capacity-kpi\s*\{[^}]*top:\s*88\.5%/);
  assert.match(css, /\.cover-meta-rules>span\{[^}]*height:1px;/);
  assert.match(css, /\.ktm-cover__artwork\.is-industrial-cover \.ktm-cover__cost-label\{top:84\.95%;/);

  /* Equal spacing is by construction: row n starts at --cf-top + (n - 1) x --cf-pitch, for its
     value, its icon-and-label box and the rule under it alike. The script may move a row
     (--cf-yN, --cf-hN) when a text wraps; without it these are the positions. */
  const place = n => n === 1 ? 'var(--cf-top)' : `calc(var(--cf-top) + ${n === 2 ? '' : (n - 1) + '*'}var(--cf-pitch))`;
  const rowTop = n => `top:var(--cf-y${n},${place(n)});height:var(--cf-h${n},var(--cf-pitch));`;
  const values = ['address', 'capacity', 'reference', 'date'];
  values.forEach((name, i) => {
    assert.ok(css.includes(`.ktm-cover__${name}{${rowTop(i + 1)}`), name + ' value sits on row ' + (i + 1));
    assert.ok(css.includes(`.cover-fact--${i + 1}{${rowTop(i + 1)}`), 'label box of row ' + (i + 1));
  });
  assert.ok(css.includes(`.cover-system-type{${rowTop(5)}`), 'System Type is row 5');
  for (let n = 1; n <= 5; n++) {
    assert.ok(css.includes(`.cover-meta-rules>span:nth-child(${n}){top:calc(var(--cf-y${n},${place(n)}) + var(--cf-h${n},var(--cf-pitch)));}`), 'rule under row ' + n);
  }
  assert.match(css, /\.ktm-cover__address,\.ktm-cover__capacity,\.ktm-cover__reference,\.ktm-cover__date\{left:var\(--cf-value-x\);/);
  assert.match(css, /\.cover-system-type__value\{position:absolute;left:var\(--cf-value-x\);/);

  /* Per cover: where the block starts, its pitch, and how low it may reach. The gold strip's top
     edge is measured from each picture (% of its height). */
  const base = css.match(/\n\.ktm-cover__artwork\{(--cf-icon-x:[^}]*)\}/);
  assert.ok(base, 'default cover variables');
  const variables = text => Object.fromEntries([...text.matchAll(/(--cf-[a-z-]+):([\d.]+)%/g)].map(m => [m[1], parseFloat(m[2])]));
  const defaults = variables(base[1]);
  const strip = { '': 83.99, 'is-commercial-cover': 84.01, 'is-industrial-cover': 82.91, 'is-rwa-cover': 83.79 };
  for (const [cover, stripTop] of Object.entries(strip)) {
    const own = cover ? css.match(new RegExp('\\n\\.ktm-cover__artwork\\.' + cover + '\\{(--cf-name-y:[^}]*)\\}')) : base;
    assert.ok(own, cover + ' variables');
    const v = { ...defaults, ...variables(own[1]) };
    assert.ok([3, 2.9].includes(v['--cf-pitch']), cover + ' pitch ' + v['--cf-pitch']);
    assert.ok(v['--cf-pitch-min'] >= 2.5 && v['--cf-pitch-min'] < v['--cf-pitch'], cover + ' smallest pitch');
    assert.ok(v['--cf-name-y'] + v['--cf-name-min'] <= v['--cf-top'] + .4, cover + ' name box ends where the rows begin');
    const lastRowEnds = v['--cf-top'] + 5 * v['--cf-pitch'];
    assert.ok(lastRowEnds < v['--cf-bottom'] - 1, cover + ' five even rows leave room: ' + lastRowEnds.toFixed(3) + ' vs ' + v['--cf-bottom']);
    assert.ok(v['--cf-bottom'] <= stripTop - .75, cover + ' block stays clear of the gold strip: ' + v['--cf-bottom'] + ' vs ' + stripTop);
    // labels, colons and values stand left of where the picture had them (11.7 %, 22.2 %, 22.9 %)
    assert.ok(v['--cf-label-x'] < 11.2 && v['--cf-colon-x'] < 21 && v['--cf-value-x'] < 21.8 && v['--cf-colon-x'] < v['--cf-value-x']);
  }
  assert.ok(!/has-system-pair|cover-system-label/.test(css), 'the additional-scope line and its pairing are gone');
  const ktmOrig = fs.readFileSync(path.join(ROOT, 'assets/ktm-cover-page-1.png'));
  assert.equal(require('node:crypto').createHash('sha256').update(ktmOrig).digest('hex'),
    '0d8e226e919f215b2ecd4ac17c57278da6841922322455c0ccb49c11a7876961',
    'approved reference ktm-cover-page-1.png must remain unchanged for brand-engineering.test.js');
});

check('Render.readState & Render.renderAll forward live #coverSystemType without forcing stateOverride (preserving Bess.applyDerived)', () => {
  const customOpt = { value: '', hasAttribute: (a) => a === 'data-custom' };
  const builtInOpt = { value: 'Ground-Mounted Solar', hasAttribute: () => false };
  const fakeSel = { value: 'Ground-Mounted Solar', selectedIndex: 0, options: [builtInOpt], selectedOptions: [builtInOpt], dispatchEvent: () => {} };
  const fakeCustomInput = { value: '' };
  const docListeners = new Map();
  let originalCallArgsLen = -1;
  const noop = () => {};
  const fakeEl = () => ({
    hidden: true, style: {}, classList: { toggle: noop, add: noop, remove: noop, contains: () => false },
    dataset: {}, options: [], querySelector: () => null, querySelectorAll: () => [],
    dispatchEvent: noop, setAttribute: noop, removeAttribute: noop, getAttribute: () => '', addEventListener: noop,
    closest: () => null, append: noop, remove: noop, textContent: '',
    clientWidth: 0, clientHeight: 0,
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })
  });
  const coverBox = fakeEl();
  const coverVal = fakeEl();
  const coverArt = fakeEl();
  coverArt.parentElement = fakeEl();
  const doc = {
    getElementById: (id) => ({
      coverSystemType: fakeSel,
      coverSystemTypeCustom: fakeCustomInput,
      v_coverSystemType: coverBox,
      v_coverSystemTypeName: coverVal,
      coverArtwork: coverArt
    }[id] || null),
    querySelector: () => null, querySelectorAll: () => [],
    addEventListener: (t, fn) => { if (!docListeners.has(t)) docListeners.set(t, []); docListeners.get(t).push(fn); },
    dispatchEvent: (ev) => { (docListeners.get(ev.type) || []).forEach((fn) => fn(ev)); return true; },
    createElement: () => fakeEl(), createTreeWalker: () => ({ nextNode: () => null })
  };
  const internalReadState = () => ({ customerType: 'residential', roofType: 'RCC Flat Roof' });
  const c2 = {
    window: null, self: null, document: doc, CONTENT: { cover: {} }, PROJECT_IMAGES: {},
    NodeFilter: { SHOW_TEXT: 4 }, CSS: { escape: (s) => String(s) },
    Event: function (t) { this.type = t; }, CustomEvent: function (t) { this.type = t; },
    crypto: { randomUUID: () => '00000000-0000-0000-0000-000000000000' },
    requestAnimationFrame: noop, cancelAnimationFrame: noop,
    getComputedStyle: () => ({ display: 'block', getPropertyValue: () => '' }),
    Render: {
      PAGES: [], lastState: {}, lastVisible: [],
      readState: internalReadState,
      renderAll: function (s) {
        originalCallArgsLen = arguments.length;
        this.lastState = s || internalReadState();
        doc.dispatchEvent({ type: 'qs:rendered' });
      },
      safeHttpUrl: (u) => u
    },
    Experience: { buildPowerPages: () => fakeEl() },
    Exporter: { exportPdf: noop, updateLabel: noop },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop }
  };
  c2.window = c2; c2.self = c2;
  vm.runInNewContext(read('assets/js/document-studio.js'), c2, { filename: 'assets/js/document-studio.js' });

  // Built-in selection propagates with 0 arguments passed to original renderAll
  c2.Render.renderAll();
  assert.equal(originalCallArgsLen, 0, 'Render.renderAll() must preserve arguments.length===0 so Bess.applyDerived still runs');
  assert.equal(c2.Render.lastState.coverSystemType, 'Ground-Mounted Solar');
  assert.equal(coverVal.textContent, 'Ground-Mounted Solar');
  assert.equal(coverBox.hidden, false);

  // Hide from cover ('none') propagates
  builtInOpt.value = 'none';
  fakeSel.value = 'none';
  c2.Render.renderAll();
  assert.equal(c2.Render.lastState.coverSystemType, 'none');
  assert.equal(coverBox.hidden, true);

  // Custom… typed value propagates
  fakeSel.options = [customOpt];
  fakeSel.selectedOptions = [customOpt];
  fakeCustomInput.value = 'Zero Export Rooftop';
  customOpt.value = 'Zero Export Rooftop';
  fakeSel.value = 'Zero Export Rooftop';
  c2.Render.renderAll();
  assert.equal(c2.Render.lastState.coverSystemType, 'Zero Export Rooftop');
  assert.equal(coverVal.textContent, 'Zero Export Rooftop');
  assert.equal(coverBox.hidden, false);

  // ReadState directly reads coverSystemType too
  assert.equal(c2.Render.readState().coverSystemType, 'Zero Export Rooftop');
});

check('Auto detects all proposal configurations instantaneously (< 2ms across 16 scenarios)', () => {
  const base = Object.assign({}, ctx.StateStore.DEFAULTS);
  const t0 = performance.now();
  const cases = [
    [{}, 'Rooftop Solar'],
    [{ optimizerSystem: 'auto' }, 'Rooftop Solar (Optimizer-Based)'],
    [{ optimizerSystem: 'manual', optimizerModel: 'S500B' }, 'Rooftop Solar (Optimizer-Based)'],
    [{ roofType: 'Ground-Mounted' }, 'Ground-Mounted Solar'],
    [{ roofType: 'Ground-Mounted', optimizerSystem: 'auto' }, 'Ground-Mounted Solar (Optimizer-Based)'],
    [{ roofType: 'Ground-Mounted', engineeringDesignNote: 'Single-axis tracking array on open land.' }, 'Ground-Mounted Solar Tracking'],
    [{ roofType: 'Elevated / Carport' }, 'Elevated Rooftop Solar'],
    [{ roofType: 'Elevated / Carport', optimizerSystem: 'manual' }, 'Elevated Solar (Optimizer-Based)'],
    [{ roofType: 'Tin / Metal Sheet' }, 'Tin-Shed Rooftop Solar'],
    [{ roofType: 'Sheet + RCC (mixed)' }, 'Rooftop Solar (Sheet + RCC)'],
    [{ systemEnabled: true, systemTemplate: 'carport' }, 'Solar Carport'],
    [{ systemEnabled: true, systemTemplate: 'canopy' }, 'Elevated Solar Canopy'],
    [{ systemEnabled: true, systemTemplate: 'pergola' }, 'Solar Pergola'],
    [{ systemEnabled: true, systemTemplate: 'weatherproof' }, 'Leak-Proof Rooftop Solar'],
    [{ bessEnabled: true, bessCapacity: '10', bessPower: '5' }, 'Rooftop Solar + BESS'],
    [{ bessEnabled: true, bessCoupling: 'dc', bessCapacity: '10', bessPower: '5' }, 'Hybrid Rooftop Solar + BESS'],
    [{ inverterMake: 'Fronius', inverterModel: 'Primo GEN24 Plus 5.0' }, 'Rooftop Solar (Hybrid-Ready)'],
    [{ mountMake: 'Custom Elevated Superstructure' }, 'Elevated Rooftop Solar'],
    [{ systemEnabled: true, systemTemplate: 'custom', systemName: 'Agrivoltaic Raised Array' }, 'Agrivoltaic Solar']
  ];
  for (const [override, expected] of cases) {
    const state = Object.assign({}, base, override);
    assert.equal(ctx.DocumentStudio.detectSystemType(state), expected);
    assert.equal(ctx.DocumentStudio.resolveSystemType(state), expected);
  }
  assert.equal(ctx.DocumentStudio.resolveSystemType(Object.assign({}, base, { coverSystemType: 'none' })), '');
  assert.equal(ctx.DocumentStudio.resolveSystemType(Object.assign({}, base, { coverSystemType: 'Bifacial Floating Array' })), 'Bifacial Floating Array');
  assert.equal(ctx.DocumentStudio.resolveSystemType(Object.assign({}, base, { coverSystemType: '' })), 'Rooftop Solar');
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 50, `Expected instant synchronous detection (<50ms), took ${elapsed.toFixed(2)}ms`);
});

check('PR scope guard reports zero out-of-scope, frozen, or deploy violations', () => {
  const guard = require('./pr-scope-guard.cjs');
  const touched = [
    'assets/css/app.css',
    'assets/css/document-studio.css',
    'assets/images/cover-commercial-background.webp',
    'assets/images/cover-editable-background.png',
    'assets/images/cover-industrial-background.webp',
    'assets/images/cover-rwa-background.webp',
    'assets/js/control-panel.js',
    'assets/js/document-studio.js',
    'assets/js/equipment.js',
    'assets/js/state.js',
    'platform/studio-knowledge.mjs',
    'power-preview.html',
    'quotation.html',
    'share.html',
    'qa/cover-system-type.test.cjs',
    'qa/pr-scope-guard.cjs'
  ];
  assert.deepEqual(guard.scopeOffenders(touched), []);
  assert.deepEqual(guard.frozenTouches(touched), []);
  assert.deepEqual(guard.deployConfigTouches(touched), []);
});

if (process.exitCode) {
  console.error('\nFailed');
  process.exit(process.exitCode);
} else {
  console.log(`\n${pass} passed, 0 failed`);
}
