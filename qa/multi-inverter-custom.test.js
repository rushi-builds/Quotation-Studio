/* ==========================================================================
   Multi-inverter + Custom bank: save / resolve / download, and the
   "Auto Fix" + "Download with issues" pre-flight actions (standard and
   DocumentStudio-edited flows). Run: node qa/multi-inverter-custom.test.js
   ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const runtimeErrors = [];
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.error('  ✗ FAIL: ' + name + ' → ' + e.message); }
}
const assert = require('node:assert/strict');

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

function bootApp() {
  let html = fs.readFileSync(path.join(ROOT, 'quotation.html'), 'utf8')
    .replace(/<script[^>]*src=[^>]*><\/script>/g, '');
  html = html.replace(/<link[^>]*rel=["']stylesheet["'][^>]*>/gi, (tag) => {
    const href = /href=["']([^"']+)["']/i.exec(tag);
    if (!href || /^https?:/i.test(href[1])) return tag;
    const file = path.join(ROOT, href[1]);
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
      if (!window.CSS) window.CSS = { escape: (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, (c) => '\\' + c) };
      if (!window.document.fonts) window.document.fonts = { ready: Promise.resolve(), forEach() {} };
      window.HTMLImageElement.prototype.decode = function () { return Promise.resolve(); };
      window.addEventListener('error', (e) => runtimeErrors.push(e.message));
      const proto = window.HTMLDialogElement && window.HTMLDialogElement.prototype;
      if (proto && typeof proto.showModal !== 'function') {
        proto.showModal = function () { if (!this.open) this.open = true; };
        proto.close = function (value) {
          if (!this.open) return;
          this.open = false;
          if (value !== undefined) this.returnValue = value;
          this.dispatchEvent(new window.Event('close'));
        };
      }
    }
  });
  const { window } = dom;
  const src = ['content.js', 'engineering.js', 'finance.js', 'storage-catalog.js', 'bess.js', 'rainwater.js', 'additional-systems.js',
    'supplement-design.js', 'icons.js', 'proposal-marks.js', 'charts.js', 'model.js', 'state.js', 'catalogue-data.js', 'equipment.js',
    'render.js', 'editor.js', 'experience.js', 'salutation.js', 'briefing.js', 'export.js', 'workspace-prefs.js',
    'document-studio.js', 'app.js', 'control-panel.js']
    .map((f) => fs.readFileSync(path.join(ROOT, 'assets/js', f), 'utf8')).join('\n;\n');
  window.eval(src);
  window.document.dispatchEvent(new window.Event('DOMContentLoaded', { bubbles: true }));
  return window;
}

const w = bootApp();
const d = w.document;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const fire = (el, type = 'input') => el.dispatchEvent(new w.Event(type, { bubbles: true }));
const setInput = (id, value) => { const el = d.getElementById(id); el.value = String(value); fire(el); };
const txt = (id) => (d.getElementById(id) || {}).textContent || '';
const dlg = () => d.getElementById('exportCheckDialog');
const actionButtons = () => Array.from((dlg() || d).querySelectorAll('.qs-dialog-actions .qs-btn'));
const actionMatching = (re) => actionButtons().find((b) => re.test(b.textContent));
const clickDownload = () => d.getElementById('downloadBtn').click();

let savedName = '';
let saveThrows = null;
w.html2canvas = async () => ({ toDataURL: () => 'data:image/jpeg;base64,AAAA' });
w.jspdf = { jsPDF: class { constructor() { this.internal = { pageSize: { getWidth: () => 794, getHeight: () => 1123 } }; } addPage() {} addImage() {} setProperties() {} save(n) { if (saveThrows) throw saveThrows; savedName = n; } } };

const reset = () => { w.StateStore.applyForm(w.StateStore.DEFAULTS); w.Render.renderAll(); };

function setBank(capacity, rows) {
  w.StateStore.applyForm(Object.assign({}, w.StateStore.DEFAULTS, {
    custName: 'QA Customer', capacity: String(capacity), moduleWattage: '545',
    inverterMixed: true, inverterBank: JSON.stringify(rows)
  }));
  const s = w.Render.readState();
  return s;
}

(async () => {
  console.log('- Custom inverter model code parsing -');
  const pr = (code) => w.EquipmentStore.parseRatingInput('inverters', code);
  check('SUN-5K parses to 5 kW', () => assert.equal(pr('SUN-5K'), 5));
  check('SUN-5K-SG04LP3 parses to 5 kW', () => assert.equal(pr('SUN-5K-SG04LP3'), 5));
  check('bare 5K parses to 5 kW', () => assert.equal(pr('5K'), 5));
  check('10KTL parses to 10 kW', () => assert.equal(pr('10KTL'), 10));
  check('5000W parses to 5 kW', () => assert.equal(pr('5000W'), 5));
  check('SG5.0RS parses to 5 kW', () => assert.equal(pr('SG5.0RS'), 5));
  check('Waaree 5kW parses to 5 kW', () => assert.equal(pr('Waaree 5kW'), 5));
  check('a plain 8 parses to 8 kW', () => assert.equal(pr('8'), 8));

  console.log('- Multi-inverter custom bank resolves as ok (no inverterMixed flip) -');
  check('6 kW + 2 kW custom bank resolves ok', () => {
    const s = setBank(8, [
      { make: 'Custom', model: 'SUN-6K', qty: 1, custom: true },
      { make: 'Custom', model: 'My-2kW', qty: 1, custom: true, kw: 2 }
    ]);
    const plan = w.Engineering.inverterBankPlan(s);
    assert.equal(s.inverterMixed, true, 'inverterMixed must stay true');
    assert.equal(plan.ok, true, 'plan should be ok: ' + JSON.stringify(plan));
  });
  check('5 kW + 5 kW custom bank (SUN-5K / SG5.0RS) resolves ok', () => {
    const s = setBank(10, [
      { make: 'Custom', model: 'SUN-5K', qty: 1, custom: true },
      { make: 'Custom', model: 'SG5.0RS', qty: 1, custom: true }
    ]);
    const plan = w.Engineering.inverterBankPlan(s);
    assert.equal(s.inverterMixed, true);
    assert.equal(plan.ok, true, 'plan should be ok: ' + JSON.stringify(plan));
  });
  check('25 kW + 25 kW custom bank resolves ok (enough MPPTs)', () => {
    const s = setBank(50, [
      { make: 'Custom', model: 'SUN-25K', qty: 1, custom: true },
      { make: 'Custom', model: 'SUN-25K', qty: 1, custom: true }
    ]);
    const plan = w.Engineering.inverterBankPlan(s);
    assert.equal(s.inverterMixed, true);
    assert.equal(plan.ok, true, 'plan should be ok: ' + JSON.stringify(plan));
    assert.ok(plan.mpptTotal >= 4, 'should have at least 4 MPPTs, got ' + plan.mpptTotal);
  });
  check('blank-kW custom rows are inferred from the bank target', () => {
    const s = setBank(10, [
      { make: 'Custom', model: 'UnitA', qty: 1, custom: true },
      { make: 'Custom', model: 'UnitB', qty: 1, custom: true }
    ]);
    const plan = w.Engineering.inverterBankPlan(s);
    assert.equal(plan.ok, true, 'plan should be ok via inferred kW: ' + JSON.stringify(plan));
  });

  console.log('- Standard flow: Auto Fix + Download with issues -');
  await (async () => {
    reset();
    savedName = '';
    setInput('custName', '');
    clickDownload();
    await wait(80);
    check('blocking dialog opens', () => assert.equal(dlg().open, true));
    check('offers Auto Fix', () => assert.ok(actionMatching(/Auto Fix/), actionButtons().map(b => b.textContent).join(' | ')));
    check('offers Download with issues', () => assert.ok(actionMatching(/Download with issues/), actionButtons().map(b => b.textContent).join(' | ')));
    check('no Download anyway on a blocking sheet', () => assert.equal(actionMatching(/Download anyway/), undefined));
    check('still has Close', () => assert.ok(actionMatching(/^Close$/)));
    const dl = actionMatching(/Download with issues/);
    savedName = '';
    dl.click();
    await waitFor(() => savedName !== '', 8000);
    check('Download with issues produces the PDF', () => assert.ok(/^Proposal_/.test(savedName), savedName));
    reset();
  })();

  console.log('- Standard flow: Auto Fix clears a payment-schedule blocker -');
  await (async () => {
    reset();
    savedName = '';
    setInput('payAdvance', '10'); setInput('payDispatch', '10'); setInput('payCompletion', '10'); // sums to 30, not 100
    const before = w.__qsPreflight.issues().blocking.some(i => /100%/.test(i.message));
    assert.ok(before, 'expected a payment blocker before Auto Fix');
    const changed = w.__qsPreflight.autoFix();
    const after = w.__qsPreflight.issues().blocking.some(i => /100%/.test(i.message));
    check('Auto Fix reports a change', () => assert.equal(changed, true));
    check('Auto Fix clears the payment blocker', () => assert.equal(after, false));
    reset();
  })();

  console.log('- DocumentStudio flow: Download with issues bypasses the gate -');
  await (async () => {
    reset();
    w.__qsPageOverflow = ['pageSolution'];
    // A real DocumentStudio edit turns on the edited-flow gate (hasEdits() is a
    // closure, so it must be made true the supported way).
    let editKey = null;
    try { editKey = w.DocumentStudio.addTextBlock('pageCover', 'QA Note', 'edited for test'); } catch (e) { /* ignore */ }
    assert.ok(editKey !== null || w.DocumentStudio.hasEdits(), 'should register an edit');
    savedName = '';
    clickDownload();
    await wait(120);
    const rev = d.getElementById('docExportReview');
    check('review dialog opens in edited flow', () => assert.equal(!!rev && rev.open, true));
    check('review offers Download with issues', () => {
      const btn = Array.from(rev.querySelectorAll('button')).find(b => /Download with issues/.test(b.textContent));
      assert.ok(btn, Array.from(rev.querySelectorAll('button')).map(b => b.textContent).join(' | '));
    });
    savedName = '';
    const dl = Array.from(rev.querySelectorAll('button')).find(b => /Download with issues/.test(b.textContent));
    dl.click();
    const got = await waitFor(() => savedName !== '', 8000);
    if (!got) console.log('    edited-flow status: ' + txt('statusMsg'));
    check('Download with issues produces the PDF in edited flow', () => assert.ok(/^Proposal_/.test(savedName), savedName || txt('statusMsg')));
    w.__qsPageOverflow = [];
    reset();
  })();

  check('no runtime errors during the whole run', () => assert.deepEqual(runtimeErrors, []));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();

async function waitFor(predicate, ms = 15000) {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (predicate()) return true;
    await wait(25);
  }
  return false;
}
