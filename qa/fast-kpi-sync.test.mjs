import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { JSDOM } = require('./node_modules/jsdom');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let pass = 0;
let fail = 0;
async function test(name, fn) {
  try {
    await fn();
    pass++;
    console.log('  ok - ' + name);
  } catch (err) {
    fail++;
    console.error('  FAIL - ' + name + ' :: ' + (err && err.stack ? err.stack : err));
  }
}

await test('worker.js eliminates SELECT * FROM proposals on summary/list/report routes', () => {
  const worker = fs.readFileSync(path.join(ROOT, 'platform/cloudflare/src/worker.js'), 'utf8');
  assert.ok(worker.includes('const PROPOSAL_SUMMARY_COLS ='), 'PROPOSAL_SUMMARY_COLS defined');
  assert.ok(worker.includes("'SELECT ' + PROPOSAL_SUMMARY_COLS + ' FROM proposals WHERE ' + OWN_SCOPE + ' ORDER BY updated_at DESC'"), 'GET /api/proposals projects summary cols only');
  assert.ok(worker.includes("'SELECT status, capacity, form_json FROM proposals WHERE ' + OWN_SCOPE"), 'GET /api/reports/summary projects pricing cols only');
  assert.ok(worker.includes("const amcSeededDbs = new WeakSet();"), 'ensureAmcSeeded uses isolate WeakSet cache');
});

await test('platform-api.js coalesces concurrent identical GET requests without caching sequential calls', async () => {
  let fetchCalls = 0;
  const selfObj = {};
  const ctx = {
    self: selfObj,
    location: { hostname: 'cloud.ktmenergyexperts.co.in', protocol: 'https:' },
    fetch: async (url) => {
      fetchCalls++;
      await new Promise((r) => setTimeout(r, 20));
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ proposals: [{ id: 'p1' }], call: fetchCalls, url })
      };
    },
    setTimeout,
    clearTimeout,
    AbortController,
    URL
  };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'assets/js/platform-api.js'), 'utf8'), ctx);
  const [a, b, c, d] = await Promise.all([
    selfObj.PlatformAPI.listProposals(),
    selfObj.PlatformAPI.listProposals(),
    selfObj.PlatformAPI.listProposals(),
    selfObj.PlatformAPI.listProposals()
  ]);
  assert.equal(fetchCalls, 1, '4 concurrent GETs share 1 HTTP call');
  assert.equal(a.call, 1);
  assert.equal(d.call, 1);

  const e = await selfObj.PlatformAPI.listProposals();
  assert.equal(fetchCalls, 2, 'subsequent call after settlement fetches fresh data');
  assert.equal(e.call, 2);
});

await test('dashboard.js uses non-blocking skipSync AMC load, 4s sync poll, and animates ONLY card numbers cleanly', async () => {
  const dashSrc = fs.readFileSync(path.join(ROOT, 'assets/js/dashboard.js'), 'utf8');
  assert.ok(dashSrc.includes("const listParams = (opts && opts.fresh) ? { fresh: true } : { skipSync: '1' };"), 'AMC panel loads D1 immediately via skipSync=1');
  assert.ok(dashSrc.includes('setInterval(resync, 4000);'), 'sync poll tightened to 4s');

  const html = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
  const rafQueue = [];
  let nowMs = 1000;

  const dom = new JSDOM(html, {
    url: 'https://cloud.ktmenergyexperts.co.in/home',
    runScripts: 'outside-only',
    pretendToBeVisual: true
  });
  const w = dom.window;
  Object.defineProperty(w.navigator, 'webdriver', { value: false, configurable: true });
  Object.defineProperty(w.navigator, 'userAgent', {
    value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36',
    configurable: true
  });
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.performance.now = () => nowMs;
  w.requestAnimationFrame = (cb) => {
    const id = rafQueue.length + 1;
    rafQueue.push({ id, cb, cancelled: false });
    return id;
  };
  w.cancelAnimationFrame = (id) => {
    const item = rafQueue.find((x) => x.id === id);
    if (item) item.cancelled = true;
  };
  w.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/auth/me')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ user: { id: 'u1', name: 'Rushi', email: 'rushi@test.in', role: 'owner', isAdmin: true, fullAccess: true } }) };
    }
    if (u.includes('/api/proposals')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ proposals: Array.from({ length: 10 }, (_, i) => ({ id: 'p' + i, ref: 'KTM-10' + i, customer: 'Client ' + i, status: 'sent', capacity: '10', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })) }) };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({}) };
  };

  w.eval(fs.readFileSync(path.join(ROOT, 'assets/js/platform-api.js'), 'utf8'));
  w.eval(dashSrc);

  const panelHome = w.document.getElementById('panel-home');
  panelHome.classList.add('on');
  const homeBody = w.document.getElementById('homeBody');
  homeBody.innerHTML =
    '<div class="kpis">' +
      '<button type="button" class="kpi2 c-blue"><span class="kic"></span><span><i>Active quotations</i><b id="testKpiInt">10</b><em>total</em></span></button>' +
      '<button type="button" class="kpi2 c-violet"><span class="kic"></span><span><i>Quoted value</i><b id="testKpiInr">₹18.5 L</b><em>priced</em></span></button>' +
    '</div>' +
    '<table class="data"><tbody><tr><td id="testTableCell">10</td><td id="testRefCell">KTM-2026-010</td></tr></tbody></table>';

  w.QSDash.animateCards(homeBody);

  const kpiInt = w.document.getElementById('testKpiInt');
  const kpiInr = w.document.getElementById('testKpiInr');
  const tableCell = w.document.getElementById('testTableCell');
  const refCell = w.document.getElementById('testRefCell');

  assert.equal(tableCell.textContent, '10', 'table cell number is NOT animated');
  assert.equal(refCell.textContent, 'KTM-2026-010', 'reference cell is NOT animated');
  assert.equal(kpiInt.textContent, '0', 'KPI card integer starts counting from 0');
  assert.equal(kpiInr.textContent, '₹0.0 L', 'KPI card INR starts counting from ₹0.0 L');

  const seenSteps = [kpiInt.textContent];
  // At 500ms (~halfway), animation must STILL be rolling (not finished in 0.4s)
  for (let step = 1; step <= 25; step++) {
    nowMs += 20;
    const batch = rafQueue.splice(0, rafQueue.length).filter((x) => !x.cancelled);
    for (const item of batch) item.cb(nowMs);
    if (seenSteps[seenSteps.length - 1] !== kpiInt.textContent) {
      seenSteps.push(kpiInt.textContent);
    }
  }
  assert.notEqual(kpiInt.textContent, '10', 'KPI card is still smoothly rolling at 500ms');
  assert.notEqual(kpiInr.textContent, '₹18.5 L', 'INR card is still smoothly rolling at 500ms');

  for (let step = 26; step <= 70; step++) {
    nowMs += 20;
    const batch = rafQueue.splice(0, rafQueue.length).filter((x) => !x.cancelled);
    for (const item of batch) item.cb(nowMs);
    if (seenSteps[seenSteps.length - 1] !== kpiInt.textContent) {
      seenSteps.push(kpiInt.textContent);
    }
  }
  assert.equal(kpiInt.textContent, '10', 'KPI card integer finishes at exact target 10');
  assert.equal(kpiInr.textContent, '₹18.5 L', 'KPI card INR finishes at exact target ₹18.5 L');
  assert.equal(seenSteps.join(','), '0,1,2,3,4,5,6,7,8,9,10', 'every single integer 0..10 is visibly stepped in order');

  // Re-running animateCards without value change must NOT reset to 0 on background sync
  w.QSDash.animateCards(homeBody);
  assert.equal(kpiInt.textContent, '10', 'unchanged card number stays steady on background sync');

  dom.window.close();
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
