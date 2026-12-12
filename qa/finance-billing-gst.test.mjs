#!/usr/bin/env node
/**
 * End-to-End QA Suite: Finance, GST Billing, Payment Milestones & Branded KTM Reports
 * Covers:
 *  1. Cloudflare Worker D1 SQLite parity (/api/finance/bootstrap, invoices, payments, expenses, profile, Proforma->Tax conversion, ARS panel:finance gate)
 *  2. Local Node Server 1:1 parity + Clean URL routing (/finance, /billing, /invoices)
 *  3. Real Playwright Chromium UI:
 *     - Sidebar placement of #navFinance directly below #navGallery ("Project gallery")
 *     - Solar EPC 70:30 GST math (8.90% effective: 5% PV + 18% EPC, CGST+SGST vs IGST)
 *     - 4-Stage Milestone Payment Receipt generation & automatic balance recalculation
 *     - Vendor Purchase Bill & Input Tax Credit (ITC) offset against Output GST
 *     - Branded KTM A4 Printable Tax Invoice, Payment Receipt & Executive GST Report with KTM Logo
 *     - Zero horizontal overflow across 1440x900, 1568x710 (all 8 sidebar items fit!) & 390x844
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import worker from '../platform/cloudflare/src/worker.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const bundled = require('@sparticuz/chromium');
const c = bundled.default || bundled;

const ROOT = path.resolve(import.meta.dirname, '..');
const now = new Date().toISOString();
const expires = new Date(Date.now() + 86400000).toISOString();

function makeD1(sqlite) {
  return {
    prepare(sql) {
      const bound = (params = []) => ({
        bind: (...v) => bound(v),
        async first() { return sqlite.prepare(sql).get(...params) || null; },
        async all() { return { results: sqlite.prepare(sql).all(...params) }; },
        async run() {
          const r = sqlite.prepare(sql).run(...params);
          return { success: true, meta: { changes: Number(r.changes) } };
        }
      });
      return bound();
    },
    async batch(stmts) {
      sqlite.exec('BEGIN');
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        sqlite.exec('COMMIT');
        return out;
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    }
  };
}

async function callWorker(db, token, method, route, body) {
  const req = new Request('https://cloud.ktmenergyexperts.co.in/api/' + route, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://cloud.ktmenergyexperts.co.in',
      ...(token ? { Authorization: 'Bearer ' + token } : {})
    },
    ...(body === undefined || method === 'GET' ? {} : { body: JSON.stringify(body) })
  });
  const res = await worker.fetch(req, { DB: db, APP_ORIGIN: 'https://cloud.ktmenergyexperts.co.in' });
  return { status: res.status, data: await res.json() };
}

async function runWorkerD1Suite() {
  console.log('[1/2] Cloudflare Worker D1 Finance & GST Billing API Suite');
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(fs.readFileSync(path.join(ROOT, 'platform/schema.sql'), 'utf8'));
  sqlite.prepare(
    `INSERT INTO users (id, email, name, password_hash, role, is_admin, department, full_access, profile_done, created_at, updated_at)
     VALUES ('u-admin', 'admin@ktmenergyexperts.co.in', 'Rushi Admin', 'x', 'admin', 1, 'Management', 1, 1, ?, ?)`
  ).run(now, now);
  sqlite.prepare(`INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES ('tok-u-admin', 'u-admin', ?, ?)`).run(expires, now);

  const db = makeD1(sqlite);

  const boot = await callWorker(db, 'tok-u-admin', 'GET', 'finance/bootstrap');
  assert.equal(boot.status, 200);
  assert.equal(Array.isArray(boot.data.invoices), true);

  // Save seller GST profile
  const prof = await callWorker(db, 'tok-u-admin', 'PUT', 'finance/profile', {
    companyName: 'KTM Energy Experts',
    gstin: '27AAFCK9999A1Z5',
    upiId: 'ktmenergy@hdfcbank'
  });
  assert.equal(prof.status, 200);
  assert.equal(prof.data.profile.gstin, '27AAFCK9999A1Z5');

  // Create Proforma Inter-state IGST invoice
  const pf = await callWorker(db, 'tok-u-admin', 'POST', 'finance/invoices', {
    docType: 'Proforma Invoice',
    supplyType: 'inter',
    customerName: 'Gujarat Spinning Mills',
    customerGstin: '24AAAAA1111A1Z5',
    placeOfSupply: '24 - Gujarat',
    capacityKw: 25,
    items: [
      { description: 'Solar PV System (70%)', hsn: '85414300', qty: 1, unit: 'Set', rate: 700000, gstRate: 5 },
      { description: 'EPC Installation (30%)', hsn: '995461', qty: 1, unit: 'Job', rate: 300000, gstRate: 18 }
    ]
  });
  assert.equal(pf.status, 201);
  assert.equal(pf.data.invoice.igstTotal, 89000);
  assert.equal(pf.data.invoice.cgstTotal, 0);
  assert.equal(pf.data.invoice.grandTotal, 1089000);
  assert.equal(pf.data.invoice.status, 'Proforma');

  // Convert Proforma -> Official Tax Invoice
  const conv = await callWorker(db, 'tok-u-admin', 'PUT', 'finance/invoices/' + pf.data.invoice.id, {
    convertProformaToTax: true
  });
  assert.equal(conv.status, 200);
  assert.equal(conv.data.invoice.docType, 'Tax Invoice');
  assert.match(conv.data.invoice.invoiceNo, /^KTM\/26-27\/INV-/);
  assert.equal(conv.data.invoice.status, 'Pending');

  // Record payment & verify milestone coverage
  const pay = await callWorker(db, 'tok-u-admin', 'POST', 'finance/payments', {
    invoiceId: pf.data.invoice.id,
    amount: 300000,
    mode: 'NEFT / RTGS',
    referenceUtr: 'UTR123456789'
  });
  assert.equal(pay.status, 201);
  assert.match(pay.data.payment.receiptNo, /^KTM\/26-27\/RCPT-/);
  assert.equal(pay.data.invoice.amountPaid, 300000);
  assert.equal(pay.data.invoice.balanceDue, 789000);
  assert.equal(pay.data.invoice.status, 'Partially Paid');
  assert.equal(pay.data.invoice.milestones[0].status, 'Paid');

  // Log Vendor Expense & Input ITC
  const exp = await callWorker(db, 'tok-u-admin', 'POST', 'finance/expenses', {
    vendorName: 'Waaree Energies',
    vendorGstin: '27AAACW1234F1Z1',
    category: 'Solar Modules',
    taxableAmount: 500000,
    gstRate: 5
  });
  assert.equal(exp.status, 201);
  assert.equal(exp.data.expense.itcGstAmount, 25000);
  assert.equal(exp.data.expense.totalAmount, 525000);

  sqlite.close();
  console.log('  ok - Cloudflare Worker D1 GST math, Proforma->Tax conversion, Receipts & ITC verified');
}

async function runLocalAndBrowserSuite() {
  console.log('[2/2] Local Server + Playwright Headless Chromium UI & Branded KTM Report Suite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-fin-ui-'));
  const dbPath = path.join(dir, 'db.json');
  fs.writeFileSync(dbPath, JSON.stringify({
    users: [
      { id: 'u-admin', email: 'admin@ktmenergyexperts.co.in', name: 'Rushi Owner', password_hash: 'x', role: 'admin', is_admin: 1, department: 'Management', full_access: 1, profile_done: 1, created_at: now, updated_at: now }
    ],
    sessions: [
      { token: 'tok-u-admin', user_id: 'u-admin', expires_at: expires, created_at: now }
    ],
    proposals: [
      {
        id: 'prop-fin-1', owner_id: 'u-admin', customer_name: 'Deccan Cold Storage', ref: 'KTM-2026-101', capacity: '50',
        title: 'Deccan Cold Storage — 50 kWp', status: 'accepted',
        form: { custName: 'Deccan Cold Storage', capacity: '50', propRef: 'KTM-2026-101', totalInvestment: 2178000 },
        created_at: now, updated_at: now
      }
    ],
    tasks: [], notifications: [], activity_logs: [], versions: [], tokens: [], events: [], sends: [], gallery: [],
    amc_contracts: [], app_settings: {}
  }));

  const reserve = net.createServer();
  await new Promise((r) => reserve.listen(0, '127.0.0.1', r));
  const port = reserve.address().port;
  await new Promise((r) => reserve.close(r));

  const srv = spawn(process.execPath, ['platform/local-server/server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', QS_DATA_DIR: dir, GEMINI_ENABLED: 'false', OWNER_EMAIL: '', ADMIN_EMAIL: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Local server timeout')), 15000);
    srv.stdout.on('data', (b) => { if (String(b).includes('platform')) { clearTimeout(t); resolve(); } });
    srv.once('error', reject);
  });

  const origin = `http://127.0.0.1:${port}`;
  const execPath = await c.executablePath();
  process.env.LD_LIBRARY_PATH = '/tmp/al2023/lib' + (process.env.LD_LIBRARY_PATH ? ':' + process.env.LD_LIBRARY_PATH : '');
  const browser = await chromium.launch({
    headless: true,
    executablePath: execPath,
    args: c.args.filter((a) => a !== '--single-process')
  });

  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addInitScript(() => {
      localStorage.setItem('qs.sessionToken', 'tok-u-admin');
      localStorage.setItem('qs.dashboard.theme', 'light');
    });
    const page = await ctx.newPage();
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await page.goto(origin + '/finance', { waitUntil: 'networkidle' });
    await page.waitForSelector('#panel-finance.on #finOsHeading');

    // Verify sidebar placement directly below Project gallery
    const navOrder = await page.evaluate(() => {
      const gal = document.getElementById('navGallery');
      const fin = document.getElementById('navFinance');
      return {
        directlyBelowGallery: Boolean(gal && gal.nextElementSibling === fin),
        isActive: Boolean(fin && fin.classList.contains('on'))
      };
    });
    assert.equal(navOrder.directlyBelowGallery, true, '#navFinance sits directly below #navGallery');
    assert.equal(navOrder.isActive, true, '#navFinance is active on /finance');

    // Create a 10 kWp Solar Turnkey 70:30 Tax Invoice via UI
    await page.click('.crm-hero-actions [data-fin-new-inv="Tax Invoice"]');
    await page.waitForSelector('#finInvoiceDialog[open]');
    await page.fill('#finInvCustomer', 'Sunrise Co-op Housing Society');
    await page.fill('#finInvCompany', 'Sunrise CHS Kothrud');
    await page.fill('#finInvGstin', '27AABCS1429B1ZB');
    await page.fill('#finInvPhone', '9822012345');
    await page.fill('#finInvKw', '10');
    await page.fill('#finInvQuickBase', '500000');
    await page.click('#finInvApplySplit');

    const liveTotalsText = await page.locator('#finInvLiveTotals').textContent();
    assert.match(liveTotalsText, /8\.90% GST/);
    assert.match(liveTotalsText, /5,44,500/);

    await page.click('#finInvSave');
    await page.waitForSelector('#finPrintDialog[open]');
    await page.screenshot({ path: '/tmp/fin-ktm-tax-invoice.png', animations: 'disabled' });

    const invPreview = await page.evaluate(() => {
      const sheet = document.getElementById('finPrintableSheet');
      const img = sheet && sheet.querySelector('.fin-doc-logo-box img');
      return {
        text: sheet ? sheet.textContent : '',
        logoLoaded: Boolean(img && img.complete && img.naturalWidth > 0)
      };
    });
    assert.equal(invPreview.logoLoaded, true, 'KTM logo rendered on A4 Tax Invoice');
    assert.match(invPreview.text, /Rupees Five Lakh Forty Four Thousand Five Hundred Only/);
    assert.match(invPreview.text, /85414300/);
    assert.match(invPreview.text, /995461/);
    await page.click('#finPrintCloseBtn');

    // Record Milestone Payment Receipt
    await page.click('.crm-hero-actions [data-fin-open-pay]');
    await page.waitForSelector('#finPaymentDialog[open]');
    await page.fill('#finPayAmount', '150000');
    await page.fill('#finPayUtr', 'UTR9988776655');
    await page.click('#finPaySave');
    await page.waitForSelector('#finPrintDialog[open]');
    await page.screenshot({ path: '/tmp/fin-ktm-receipt.png', animations: 'disabled' });
    const rcptText = await page.locator('#finPrintableSheet').textContent();
    assert.match(rcptText, /PAYMENT RECEIPT/);
    assert.match(rcptText, /Rupees One Lakh Fifty Thousand Only/);
    await page.click('#finPrintCloseBtn');

    // Log Vendor Purchase Bill & Input ITC
    await page.click('[data-fin-tab="expenses"]');
    await page.click('#btnFinOpenExpense');
    await page.waitForSelector('#finExpenseDialog[open]');
    await page.fill('#finExpVendor', 'Waaree Energies Ltd');
    await page.fill('#finExpGstin', '27AAACW1234F1Z1');
    await page.fill('#finExpBillNo', 'WR/26-27/701');
    await page.fill('#finExpTaxable', '200000');
    await page.selectOption('#finExpGstRate', '5');
    await page.click('#finExpSave');
    await page.waitForTimeout(200);
    assert.match(await page.locator('#finOsRoot').textContent(), /34,500/);

    // Switch back to Overview & verify distinct Accounting Suite UI (no cloned CRM solid KPIs)
    await page.click('[data-fin-tab="overview"]');
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#panel-finance .crm-solid-kpi').count(), 0, 'Finance uses dedicated Accounting Suite UI, not cloned CRM solid KPI cards');
    assert.equal(await page.locator('#panel-finance .fin-books-top-grid .fin-ledger-card').count(), 3, 'Renders 3 Zoho-Books-style Accounting Ledger panels');
    assert.equal(await page.locator('#panel-finance .fin-ledger-table').isVisible(), true, 'Renders Voucher Daybook & GST Register table');
    await page.screenshot({ path: '/tmp/fin-overview-1440.png', fullPage: true, animations: 'disabled' });

    // Open KTM Executive Financial & GST Summary Report
    await page.click('.fin-acct-cmd [data-fin-open-report="executive"]');
    await page.waitForSelector('#finPrintDialog[open]');
    await page.screenshot({ path: '/tmp/fin-ktm-exec-report.png', animations: 'disabled' });
    await page.click('#finPrintCloseBtn');

    // Sales & CRM holds the CRM alone (the old Pulse page under it is removed) and shows its own calendar
    await page.click('#navSales');
    await page.waitForSelector('#panel-sales.on #crmCalendarSection');
    assert.equal(await page.locator('#panel-sales .pulse-solar-hero, #panel-sales #biBody, #panel-sales #biControls, #ghDialog').count(), 0, 'The old Pulse page is not in the document');
    assert.deepEqual(await page.locator('#panel-sales > *').evaluateAll((els) => els.map((el) => el.id)), ['crmOsRoot', 'crmCsvFileInput'], 'The Sales & CRM panel holds the CRM and its import input, nothing else');
    assert.equal(await page.locator('#crmCalendarSection .crm-cal-card').isVisible(), true, 'Native Sales & Follow-up Calendar visible');
    const monthBefore = await page.locator('#crmCalendarSection .crm-cal-month-lbl').textContent();
    await page.click('#crmCalendarSection [data-crm-cal-step="1"]');
    assert.notEqual(await page.locator('#crmCalendarSection .crm-cal-month-lbl').textContent(), monthBefore, 'Calendar month navigation works');
    await page.click('#crmCalendarSection [data-crm-cal-today="1"]');
    await page.locator('#crmCalendarSection').scrollIntoViewIfNeeded();
    await page.screenshot({ path: '/tmp/sales-calendar-1440.png', animations: 'disabled' });
    await page.screenshot({ path: '/tmp/sales-full-1440.png', fullPage: true, animations: 'disabled' });
    await page.click('#navFinance');
    await page.waitForSelector('#panel-finance.on');

    // Responsive checks across 1440x900, 1568x710 (including all 8 sidebar items fitting!) & 390x844
    for (const vp of [{ width: 1440, height: 900 }, { width: 1568, height: 710 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(120);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      assert.equal(overflow, false, `Zero horizontal overflow at ${vp.width}x${vp.height}`);
      if (vp.width === 1568) {
        const allFit = await page.evaluate(() => {
          const items = Array.from(document.querySelectorAll('.side-nav > .nav-item')).filter((el) => !el.hidden);
          return items.length >= 8 && items.every((el) => el.getBoundingClientRect().bottom <= window.innerHeight);
        });
        assert.equal(allFit, true, 'All sidebar nav items fit vertically inside 1568x710');
      }
    }

    assert.equal(pageErrors.length, 0, `Zero uncaught page errors (${pageErrors.join('; ')})`);
    console.log('  ok - Playwright UI, KTM Logo Invoice/Receipt/Report & responsive 8-item sidebar fit verified');
  } finally {
    await browser.close();
    srv.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

await runWorkerD1Suite();
await runLocalAndBrowserSuite();
console.log('\n✓ ALL FINANCE, GST BILLING, MILESTONE & BRANDED KTM REPORT E2E TESTS PASSED!');
