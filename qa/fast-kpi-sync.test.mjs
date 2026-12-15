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
  w.scrollTo = () => {};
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

  // Verify 5 Quotations KPI cards (#propStats) render, count-up, and filter cleanly
  w.QSDash.setProposals([
    { id: 'q1', ref: 'KTM-01', customer: 'A', status: 'draft', capacity: '5', createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z' },
    { id: 'q2', ref: 'KTM-02', customer: 'B', status: 'ready', capacity: '8', createdAt: '2026-11-02T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z' },
    { id: 'q3', ref: 'KTM-03', customer: 'C', status: 'sent', capacity: '10', createdAt: '2026-11-03T00:00:00Z', updatedAt: '2026-11-03T00:00:00Z' },
    { id: 'q4', ref: 'KTM-04', customer: 'D', status: 'accepted', capacity: '12', createdAt: '2026-11-04T00:00:00Z', updatedAt: '2026-11-04T00:00:00Z' },
    { id: 'q5', ref: 'KTM-05', customer: 'E', status: 'archived', capacity: '6', createdAt: '2026-11-05T00:00:00Z', updatedAt: '2026-11-05T00:00:00Z' },
    { id: 'q6', ref: 'KTM-06', customer: 'F', status: 'draft', capacity: '15', createdAt: '2026-11-06T00:00:00Z', updatedAt: '2026-11-06T00:00:00Z' }
  ]);
  w.QSDash.show('proposals');
  const quoteCards = w.document.querySelectorAll('#propStats .quote-kpi-card');
  assert.equal(quoteCards.length, 5, 'Quotations renders 5 KPI cards');
  assert.ok(w.document.getElementById('propStats').textContent.includes('Showing 6 of 6'), 'Total card pill shows Showing 6 of 6');
  assert.ok(w.document.getElementById('propStats').textContent.includes('Drafting'), 'In progress card pill shows Drafting');
  assert.ok(w.document.getElementById('propStats').textContent.includes('Sent for review'), 'With customer card pill shows Sent for review');
  assert.ok(w.document.getElementById('propStats').textContent.includes('Approved'), 'Accepted card pill shows Approved');
  assert.ok(w.document.getElementById('propStats').textContent.includes('Archived'), 'Closed card pill shows Archived');

  for (let step = 1; step <= 70; step++) {
    nowMs += 20;
    const batch = rafQueue.splice(0, rafQueue.length).filter((x) => !x.cancelled);
    for (const item of batch) item.cb(nowMs);
  }
  assert.equal(w.document.getElementById('quoteStatTotal').textContent, '6');
  assert.equal(w.document.getElementById('quoteStatInProgress').textContent, '3');
  assert.equal(w.document.getElementById('quoteStatWithCustomer').textContent, '1');
  assert.equal(w.document.getElementById('quoteStatAccepted').textContent, '1');
  assert.equal(w.document.getElementById('quoteStatClosed').textContent, '1');

  // Clicking "In progress" card filters table to 3 rows while keeping all 5 card totals visible
  w.document.querySelector('#propStats [data-quote-kpi="in_progress"]').click();
  assert.equal(w.document.getElementById('filterStatus').value, 'in_progress');
  assert.ok(w.document.getElementById('propStats').textContent.includes('Showing 3 of 6'), 'Total card pill updates to Showing 3 of 6 when filtered');

  dom.window.close();
});

await test('Overview #homeBody renders multi-pillar Solar EPC Command Center (Solar Sites/AMC, Sales/Marketing, Inverters/PV/BESS, Alerts & AI)', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
  const dom = new JSDOM(html, { url: 'http://localhost:8788/dashboard.html', pretendToBeVisual: true, runScripts: 'outside-only' });
  const w = dom.window;
  let now = 3000;
  w.performance.now = () => now;
  const rafQueue = [];
  w.requestAnimationFrame = (cb) => { rafQueue.push(cb); return rafQueue.length; };
  w.cancelAnimationFrame = () => {};
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.scrollTo = () => {};
  w.fetch = async () => ({ status: 200, ok: true, headers: { get: () => 'application/json' }, text: async () => '{}' });
  w.PlatformAPI = {
    getStoredToken: () => 'tok',
    setToken: () => {},
    me: async () => ({ authenticated: true, user: { id: 'u1', email: 'owner@example.com', name: 'Owner', role: 'owner' } }),
    listProposals: async () => ({ proposals: [] }),
    listNotifications: async () => ({ unread: 1, notifications: [{ id: 'n1', title: 'Inverter warranty check', unread: true }] }),
    listTasks: async () => ({ tasks: [{ id: 't1', proposalId: 'p1', status: 'open', title: 'Site commissioning call', dueAt: '2099-01-01T10:00:00Z' }] }),
    listActivity: async () => ({ activity: [
      { id: 'a1', type: 'link_opened', proposalTitle: 'SunGrid Corp', proposalId: 'p1', createdAt: '2026-11-30T09:00:00Z' },
      { id: 'a2', type: 'pdf_download_requested', proposalTitle: 'SunGrid Corp', proposalId: 'p1', createdAt: '2026-11-30T09:30:00Z' },
    ] }),
    reportSummary: async () => ({
      value: { quotedSum: 9876, proposalsWithValue: 2 },
      engagement: { linkOpens: 4, pdfDownloadRequests: 2, surveyRequests: 1 },
    }),
    health: async () => ({ ok: true }),
    syncState: async () => ({ serverTime: 1, scopes: {} }),
  };
  w.EquipmentStore = {
    cat: () => ({
      modules: [{ id: 'm1', brand: 'Waaree', model: 'TOPCon 580Wp' }],
      inverters: [{ id: 'i1', brand: 'Sungrow', model: 'SG50CX-P2' }],
      batteries: [{ id: 'b1', brand: 'LFP', model: '10kWh BESS' }],
      structures: [{ id: 's1', type: 'Elevated GI' }],
    }),
  };

  w.eval(fs.readFileSync(path.join(ROOT, 'assets/js/dashboard.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(ROOT, 'assets/js/dashboard-home.js'), 'utf8'));
  await new Promise((r) => setTimeout(r, 40));

  w.QSDash.setProposals([
    { id: 'p1', status: 'sent', customer: 'SunGrid Corp', capacity: 50, ref: 'KTM-501', updatedAt: '2026-11-30T10:00:00Z' },
    { id: 'p2', status: 'accepted', customer: 'Apex Mills', capacity: 120, ref: 'KTM-502', updatedAt: '2026-11-30T11:00:00Z' },
  ]);
  await w.QSDashHome.refresh(true);

  while (rafQueue.length) {
    now += 1400;
    const batch = rafQueue.splice(0, rafQueue.length);
    batch.forEach((fn) => fn(now));
  }

  const home = w.document.getElementById('homeBody');
  assert.equal(home.querySelectorAll('.kpi2').length, 4, 'Overview preserves exact 4 .kpi2 cards');
  assert.equal(home.querySelectorAll('.cmd-tile').length, 6, 'Overview renders 6 cross-business Command Hub cards');
  assert.equal(home.querySelectorAll('.hc').length, 4, 'Overview preserves exact 4 .hc intelligence cards');

  const text = home.textContent;
  assert.ok(text.includes('Solar Sites & AMC Fleet'), 'Includes Solar Sites & AMC Fleet module');
  assert.ok(text.includes('Sales, Enquiries & Channels'), 'Includes Sales, Leads & Channels module');
  assert.ok(text.includes('Inverters, PV & BESS Tech'), 'Includes Inverters, PV & BESS Tech clean-tech module');
  assert.ok(text.includes('Project Gallery & Reviews'), 'Includes Project Gallery & Reviews module');
  assert.ok(text.includes('Studio AI & Live Alerts'), 'Includes Studio AI & Live Alerts module');
  assert.ok(text.includes('Waaree'), 'Renders PV module brands');
  assert.ok(text.includes('Sungrow'), 'Renders Inverter brands');
  assert.ok(text.includes('Total quotations'), '2nd KPI card displays Total quotations');
  const secondKpiNum = home.querySelectorAll('.kpi2 span b')[1];
  assert.equal(secondKpiNum.textContent, '2', 'Total quotations KPI shows count 2 instead of dash');
  assert.ok(text.includes('9,876'), 'Preserves Indian-formatted quoted pipeline value');
  assert.ok(text.includes('Opened the quotation'), 'Preserves customer activity event labels');
  assert.ok(text.includes('SunGrid Corp'), 'Renders recent active project customer');

  // Navigation from Command Hub tiles switches active workspace panel cleanly
  home.querySelector('.cmd-tile[data-go="amc"]').click();
  assert.equal(w.document.getElementById('panel-amc').classList.contains('on'), true, 'Clicking Solar Sites & AMC tile opens AMC panel');
  home.querySelector('.cmd-tile[data-go="sales"]').click();
  assert.equal(w.document.getElementById('panel-sales').classList.contains('on'), true, 'Clicking Sales, Leads & Channels tile opens Sales panel');

  dom.window.close();
});

await test('Quotation See Summary modal renders real customer, location, kWp, modules, inverter, rate & GST price', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
  const dom = new JSDOM(html, { url: 'http://localhost:8788/dashboard.html', pretendToBeVisual: true, runScripts: 'outside-only' });
  const w = dom.window;
  w.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
  w.cancelAnimationFrame = () => {};
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.scrollTo = () => {};
  if (w.HTMLElement && !w.HTMLElement.prototype.showModal) {
    w.HTMLElement.prototype.showModal = function () { this.open = true; this.setAttribute('open', ''); };
    w.HTMLElement.prototype.close = function () { this.open = false; this.removeAttribute('open'); };
  }
  w.fetch = async () => ({ status: 200, ok: true, headers: { get: () => 'application/json' }, text: async () => '{}' });
  w.PlatformAPI = {
    getStoredToken: () => 'tok',
    setToken: () => {},
    currentUser: async () => ({ id: 'u1', email: 'owner@example.com', name: 'Owner', role: 'owner', canWrite: true }),
    isAvailable: async () => true,
    me: async () => ({ authenticated: true, user: { id: 'u1', email: 'owner@example.com', name: 'Owner', role: 'owner' } }),
    listProposals: async () => ({ proposals: [] }),
    listNotifications: async () => ({ unread: 0, notifications: [] }),
    listTasks: async () => ({ tasks: [] }),
    listActivity: async () => ({ activity: [] }),
    listFeedback: async () => ({ feedback: [] }),
    listAmc: async () => ({ contracts: [] }),
    amcSummary: async () => ({}),
    listAmcTasks: async () => ({ tasks: [] }),
    amcExcelSyncStatus: async () => ({ configured: false }),
    financeSummary: async () => ({}),
    listInvoices: async () => ({ invoices: [] }),
    listPayments: async () => ({ payments: [] }),
    listExpenses: async () => ({ expenses: [] }),
    crmSummary: async () => ({}),
    listLeads: async () => ({ leads: [] }),
    listCampaigns: async () => ({ campaigns: [] }),
    listAutomations: async () => ({ automations: [] }),
    reportSummary: async () => ({ value: { quotedSum: 0, proposalsWithValue: 0 }, engagement: {} }),
    health: async () => ({ ok: true }),
    syncState: async () => ({ serverTime: 1, scopes: {} }),
  };

  w.eval(fs.readFileSync(path.join(ROOT, 'assets/js/dashboard.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(ROOT, 'assets/js/pulse/quote-summary.js'), 'utf8'));
  await new Promise((r) => setTimeout(r, 40));

  w.QSDash.setProposals([
    {
      id: 'p_real',
      status: 'sent',
      customer: 'SunGrid Corp',
      capacity: '50',
      ref: 'KTM-501',
      version: '1.2',
      updatedAt: '2026-11-30T10:00:00Z',
      form: {
        custName: 'SunGrid Corp',
        custAddress: 'Chakan MIDC, Pune',
        customerType: 'commercial',
        capacity: '50',
        moduleMake: 'Waaree',
        moduleModel: 'TOPCon 580',
        moduleWattage: '580',
        moduleTech: 'TOPCon Bifacial',
        inverterMake: 'Sungrow',
        inverterModel: 'SG50CX-P2',
        inverterKw: '50',
        mountMake: 'Hot-Dip GI',
        roofType: 'Industrial Shed',
        cableMake: 'Polycab',
        costPerWp: '46.5',
        gstPercent: '8.9'
      }
    }
  ]);
  await new Promise((r) => setTimeout(r, 30));

  // Table SOLAR EPC cell populates with real gross price (50 * 46500 * 1.089 = 25,31,925)
  const priceCell = w.document.querySelector('#propTableBody .qs-list-price');
  assert.ok(priceCell && priceCell.textContent.includes('25,31,925'), 'Quotations table SOLAR EPC column shows ₹25,31,925');

  // Opening See summary renders modules, customer, location, kWp, rate & price
  w.QuoteSummary.open('p_real');
  const modalText = w.document.getElementById('qsInsights').textContent;
  assert.ok(modalText.includes('SunGrid Corp'), 'Summary shows customer name');
  assert.ok(modalText.includes('Chakan MIDC, Pune'), 'Summary shows customer site location');
  assert.ok(modalText.includes('50'), 'Summary shows kWp capacity');
  assert.ok(modalText.includes('Waaree · TOPCon 580'), 'Summary shows selected PV module make & model');
  assert.ok(modalText.includes('580 Wp · TOPCon Bifacial'), 'Summary shows module wattage & tech');
  assert.ok(modalText.includes('87 Nos'), 'Summary shows calculated module count (87 Nos)');
  assert.ok(modalText.includes('Sungrow · SG50CX-P2'), 'Summary shows selected inverter make & model');
  assert.ok(modalText.includes('₹46.50'), 'Summary shows quoted ₹/Wp rate');
  assert.ok(modalText.includes('25,31,925'), 'Summary shows total Solar EPC incl. GST');

  // Verify 3-dots menu structure & stacked KPI CSS contract
  const dashCss = fs.readFileSync(path.join(ROOT, 'assets/css/dashboard.css'), 'utf8');
  assert.match(dashCss, /\.quote-kpi-bottom\s*\{[^}]*flex-direction:\s*column/, 'All 5 quotation KPI cards stack subtitle pill underneath count');
  const menuEl = w.document.querySelector('#propTableBody details.row-menu .row-menu-list');
  assert.ok(menuEl, 'Quotation row renders 3-dots .row-menu-list');
  const menuButtons = [...menuEl.querySelectorAll('button[data-act]')].map((b) => b.getAttribute('data-act'));
  assert.equal(menuButtons[0], 'view', 'View quotation is at the top of 3-dots menu');
  assert.equal(menuButtons[1], 'dl', 'Download quotation comes right after View quotation');
  assert.equal(menuButtons[menuButtons.length - 1], 'del', 'Delete quotation is at the bottom of 3-dots menu');
  assert.ok(!menuButtons.includes('pub'), 'Manage versions & links clutter is removed from 3-dots menu');
  const statusSel = menuEl.querySelector('select.row-status-select[data-row-status-id="p_real"]');
  assert.ok(statusSel && statusSel.value === 'sent', '3-dots menu includes inline quotation status selector synced to current status');

  dom.window.close();
});

await test('Sidebar runtime build label starts on v2 and auto-updates from /api/health release metadata', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
  assert.ok(!html.includes('v1.0.0') && !html.includes('0c388be'), 'Hardcoded v1.0.0 · 0c388be removed from dashboard.html');
  assert.match(html, /id="sidebarBuildLabel"[^>]*>NODE · 0x01 · v2\./, 'Sidebar build label starts on v2');

  const dom = new JSDOM(html, { url: 'http://localhost:8788/dashboard.html?panel=home', pretendToBeVisual: true, runScripts: 'outside-only' });
  const w = dom.window;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.scrollTo = () => {};
  w.fetch = async () => ({ status: 200, ok: true, headers: { get: () => 'application/json' }, text: async () => '{}' });
  w.PlatformAPI = {
    getStoredToken: () => 'tok',
    setToken: () => {},
    currentUser: async () => ({ id: 'u1', email: 'owner@example.com', name: 'Owner', role: 'owner' }),
    isAvailable: async () => true,
    health: async () => ({
      ok: true,
      phase: 'E',
      codeVersion: 'master-upgrade-r7',
      release: {
        node: '0x01',
        version: 'v2.0.4',
        hash: 'a91f3c2',
        seq: 4,
        label: 'NODE · 0x01 · v2.0.4 · a91f3c2'
      }
    }),
    listProposals: async () => ({ proposals: [] }),
    listNotifications: async () => ({ unread: 0, notifications: [] }),
    listTasks: async () => ({ tasks: [] }),
    listActivity: async () => ({ activity: [] }),
    listFeedback: async () => ({ feedback: [] }),
    listAmc: async () => ({ contracts: [] }),
    amcSummary: async () => ({}),
    listAmcTasks: async () => ({ tasks: [] }),
    amcExcelSyncStatus: async () => ({ configured: false }),
    financeSummary: async () => ({}),
    listInvoices: async () => ({ invoices: [] }),
    listPayments: async () => ({ payments: [] }),
    listExpenses: async () => ({ expenses: [] }),
    crmSummary: async () => ({}),
    listLeads: async () => ({ leads: [] }),
    listCampaigns: async () => ({ campaigns: [] }),
    listAutomations: async () => ({ automations: [] }),
    syncState: async () => ({ version: 1 })
  };

  w.eval(fs.readFileSync(path.join(ROOT, 'assets/js/dashboard.js'), 'utf8'));
  await new Promise((r) => setTimeout(r, 50));

  const buildEl = w.document.getElementById('sidebarBuildLabel');
  assert.equal(buildEl.textContent, 'NODE · 0x01 · v2.0.4 · a91f3c2', 'Sidebar build label hydrates live v2 version + hash from /api/health');
  assert.equal(w.localStorage.getItem('qs.sidebarBuildLabel'), 'NODE · 0x01 · v2.0.4 · a91f3c2', 'Sidebar build label caches v2 label in localStorage');

  dom.window.close();
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
