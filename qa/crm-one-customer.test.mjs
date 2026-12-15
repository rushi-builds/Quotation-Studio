/* ==========================================================================
   Sales & CRM - one customer counted once

   What this page got wrong, and what holds it right now:

     1. A lead and the quotation made for it were two deals, so one customer
        was counted twice and the pipeline value doubled.
     2. A quotation was valued at its size times a fixed rate, not at its price.
     3. The same mobile number, typed with spaces, made a second lead.
     4. Editing a lead moved its follow-up time 5 h 30 min earlier each save.
     5. Every channel said "Active" whether or not anything had ever arrived.
     6. On a phone the page and the customer sheet scrolled sideways.
     7. The old Business Pulse page sat under the CRM, hidden from view but
        loaded on every visit. It is removed; old links to it open the CRM.
        Its script also loaded the dashboard a second time, and a returning
        user's Home took its records from that second load. Home now gets
        them from the first.

   Runs the real dashboard in Chromium against the local server, in India time
   (point 4 does not show in UTC).
   ========================================================================== */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');

/* The same short form the page prints: ₹3.27 L, ₹1.52 Cr, ₹58,000. */
function inr(num) {
  const n = Number(num) || 0;
  if (n >= 10000000) return '₹' + (n / 10000000).toFixed(2).replace(/\.00$/, '') + ' Cr';
  if (n >= 100000) return '₹' + (n / 100000).toFixed(2).replace(/\.00$/, '') + ' L';
  return '₹' + Math.round(n).toLocaleString('en-IN');
}

/* Needs no browser, so it also runs where Chromium is not installed. */
test('the dashboard names no file that is missing, and nothing of the old Pulse page', () => {
  const html = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
  const named = [...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((url) => !/^(?:[a-z]+:)?\/\//i.test(url) && !url.startsWith('data:'))
    .map((url) => url.split(/[?#]/)[0]);
  assert.ok(named.length > 20, 'The page names its scripts and stylesheets');
  assert.deepEqual(named.filter((file) => !fs.existsSync(path.join(ROOT, file))), [], 'Every script, stylesheet and icon the page names is in the repository');

  /* Two files of the old folder are still used by other pages; the rest of the folder is gone. */
  assert.deepEqual(named.filter((file) => file.includes('/pulse/')).sort(), ['assets/js/pulse/pulse-brand.js', 'assets/js/pulse/quote-summary.js']);
  assert.deepEqual(fs.readdirSync(path.join(ROOT, 'assets/js/pulse')).sort(), ['brand-icons', 'pulse-brand.js', 'quote-summary.js']);
  for (const gone of ['id="biBody"', 'id="biControls"', 'id="ghTabs"', 'id="ghDialog"', 'pulse-solar-hero', 'growth-hub', 'bi-workspace']) {
    assert.equal(html.includes(gone), false, 'dashboard.html no longer has ' + gone);
  }
});

test('Sales & CRM: one customer once, real prices, no second lead by accident, steady follow-up time', async (t) => {
  let chromium;
  let launchOpts = { headless: true };
  try {
    ({ chromium } = require('playwright'));
    const spRaw = require('@sparticuz/chromium');
    const sp = spRaw.default || spRaw;
    process.env.LD_LIBRARY_PATH = '/tmp/al2023/lib' + (process.env.LD_LIBRARY_PATH ? ':' + process.env.LD_LIBRARY_PATH : '');
    launchOpts = {
      executablePath: await sp.executablePath(),
      args: sp.args.filter((a) => a !== '--single-process'),
      headless: true
    };
  } catch (_) {
    t.skip('Playwright / bundled Chromium not available in this environment');
    return;
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-crm-once-'));
  const srvPort = await new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
  const origin = `http://127.0.0.1:${srvPort}`;
  const child = spawn(process.execPath, ['platform/local-server/server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(srvPort), HOST: '127.0.0.1', QS_DATA_DIR: dataDir, GEMINI_ENABLED: 'false' },
    stdio: ['ignore', 'pipe', 'inherit']
  });

  let browser;
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Local server startup timeout')), 15000);
      child.stdout.on('data', (chunk) => {
        if (chunk.toString().includes('platform')) { clearTimeout(timer); resolve(); }
      });
      child.once('error', reject);
    });
    await fetch(origin + '/api/health');

    /* A disposable owner, signed in the ordinary way. */
    const crypto = require('node:crypto');
    const storePath = path.join(dataDir, 'db.json');
    const store = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = 'scrypt$' + salt + '$' + crypto.scryptSync('StrongPassword!123', salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex');
    const nowIso = new Date().toISOString();
    store.users = store.users || [];
    store.users.push({
      id: 'usr_crm_owner', email: 'crm-owner@ktm.solar', name: 'Rushi KTM', password_hash: hash,
      role: 'owner', department: 'Management', is_admin: 1, full_access: 1, profile_done: 1, created_at: nowIso, updated_at: nowIso
    });
    fs.writeFileSync(storePath, JSON.stringify(store, null, 2));
    const loginRes = await fetch(origin + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'crm-owner@ktm.solar', password: 'StrongPassword!123' })
    }).then((r) => r.json());
    assert.ok(loginRes.token, 'Signed in a disposable owner');

    const api = async (method, urlPath, body) => {
      const res = await fetch(origin + urlPath, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + loginRes.token },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      return { status: res.status, json: await res.json().catch(() => null) };
    };
    const leadsOnServer = async () => (await api('GET', '/api/crm/bootstrap')).json.leads;

    /* The workspace: one customer with a lead and a quotation that nobody
       linked, and a second lead with a follow-up at 11:00 in India. */
    const followUp = new Date(Date.now() + 2 * 86400000);
    followUp.setUTCHours(5, 30, 0, 0);
    const asha = (await api('POST', '/api/crm/leads', {
      name: 'Asha Patil', phone: '+91 98505 22110', city: 'Wakad, Pune', source: 'Referral',
      category: 'Residential', capacityKw: 5, stage: 'Quoted'
    })).json.lead;
    const meera = (await api('POST', '/api/crm/leads', {
      name: 'Meera Joshi', phone: '+91 98900 77889', city: 'Aundh, Pune', source: 'Website',
      category: 'Residential', capacityKw: 7, stage: 'Contacted', nextFollowupAt: followUp.toISOString()
    })).json.lead;
    const quote = (await api('POST', '/api/proposals', {
      status: 'sent',
      form: { custName: 'Asha Patil', capacity: '5', propRef: 'KTM/2026/Solar/501', custAddress: 'Pune', costPerWp: '60', gstPercent: '8.9', customerType: 'residential' }
    })).json.proposal;
    const quotePrice = Number(quote.quoteSnap && quote.quoteSnap.grossPrice) || 0;
    assert.ok(quotePrice > 0, 'The quotation carries its own price');
    const ashaEstimate = 5 * 58000;
    const meeraEstimate = 7 * 58000;
    assert.notEqual(quotePrice, ashaEstimate, 'The price differs from the size estimate, so the test can tell them apart');

    browser = await chromium.launch(launchOpts);
    const pageErrors = [];
    const newPage = async (viewport, extra = {}) => {
      const context = await browser.newContext({ viewport, timezoneId: 'Asia/Kolkata', locale: 'en-GB', ...extra });
      await context.addInitScript((tok) => { try { localStorage.setItem('qs.sessionToken', tok); } catch (_) {} }, loginRes.token);
      const page = await context.newPage();
      page.on('pageerror', (err) => { console.error('PAGEERROR:', err.message); pageErrors.push(err.message); });
      return page;
    };
    const openCrm = async (page) => {
      await page.goto(origin + '/dashboard.html?panel=sales');
      await page.waitForSelector('#panel-sales.on #crmOsRoot .crm-solid-kpi');
      /* The first paint can come from the cache; wait for the server's answer. */
      await page.waitForFunction((n) => document.querySelector('#crmOsRoot .crm-solid-kpi.is-orange .crm-solid-kpi-val')?.textContent.trim() === String(n), (await leadsOnServer()).length);
    };
    const card = (page, label) => page.evaluate((wanted) => {
      const el = [...document.querySelectorAll('#crmOsRoot .crm-solid-kpi')].find((c) => c.querySelector('.crm-solid-kpi-label')?.textContent.trim() === wanted);
      if (!el) return null;
      const text = (sel) => (el.querySelector(sel)?.textContent || '').replace(/\s+/g, ' ').trim();
      return { value: text('.crm-solid-kpi-val'), sub: text('.crm-solid-kpi-sub'), note: text('.crm-solid-kpi-note') };
    }, label);
    const goTab = async (page, tab) => {
      await page.click('#crmOsRoot [data-crm-tab="' + tab + '"]');
      await page.waitForSelector('#crmOsRoot [data-crm-tab="' + tab + '"].is-active');
    };

    const page = await newPage({ width: 1440, height: 900 });

    await t.test('a lead and its quotation are one deal, at the quotation\'s price', async () => {
      await openCrm(page);

      /* Not linked yet: the page says so instead of quietly counting twice. */
      const before = await card(page, 'Open Deals');
      assert.equal(before.value, '3');
      assert.equal(before.sub, inr(ashaEstimate + meeraEstimate + quotePrice) + ' pipeline');
      assert.equal(before.note, '2 enquiries + 1 quotation with no enquiry');
      const notice = page.locator('#crmOsRoot .crm-notice');
      assert.match(await notice.textContent(), /1 quotation carries the same customer name as an enquiry/);

      /* "Review & link" leads to the row; linking asks first. */
      await notice.locator('button').click();
      await page.waitForSelector('#crmOsRoot [data-crm-tab="sales"].is-active');
      const linkBtn = page.locator('#crmOsRoot [data-crm-link-quote="' + quote.id + '"]');
      assert.equal(await linkBtn.count(), 1);
      assert.equal((await linkBtn.textContent()).trim(), 'Link this quotation');

      await linkBtn.click();
      await page.waitForSelector('#confirmBox[open]');
      assert.match(await page.locator('#cfBody').textContent(), /KTM\/2026\/Solar\/501 .* will be linked to .*Asha Patil, and the two will count as one deal/);
      await page.click('#cfCancel');
      await page.waitForFunction(() => !document.querySelector('#confirmBox')?.open);
      assert.equal((await leadsOnServer()).find((l) => l.id === asha.id).linkedProposalId || '', '', 'Cancel links nothing');

      await linkBtn.click();
      await page.waitForSelector('#confirmBox[open]');
      await Promise.all([
        page.waitForResponse((r) => r.url().includes('/api/crm/leads/' + asha.id) && r.request().method() === 'PUT' && r.ok()),
        page.click('#cfOk')
      ]);
      await page.waitForFunction((id) => !document.querySelector('#crmOsRoot [data-crm-link-quote="' + id + '"]'), quote.id);
      assert.equal((await leadsOnServer()).find((l) => l.id === asha.id).linkedProposalId, quote.id);

      /* One customer, one deal, one value: the quotation's price. */
      await goTab(page, 'overview');
      const after = await card(page, 'Open Deals');
      assert.equal(after.value, '2');
      assert.equal(after.sub, inr(quotePrice + meeraEstimate) + ' pipeline');
      assert.equal(after.note, '', 'No quotation is left without a lead');
      assert.equal(await page.locator('#crmOsRoot .crm-notice').count(), 0);

      /* The same figure on the card, in the list and in the customer sheet. */
      await goTab(page, 'leads');
      const ashaCard = page.locator('#crmOsRoot .crm-kcard', { hasText: 'Asha Patil' });
      assert.match((await ashaCard.textContent()).replace(/\s+/g, ' '), new RegExp(inr(quotePrice).replace(/[.₹]/g, '\\$&')));
      assert.equal((await ashaCard.locator('[data-crm-convert]').textContent()).trim(), 'Open quotation');
      await ashaCard.locator('.crm-lead-name').click();
      await page.waitForSelector('#crm360Dialog[open]');
      const sheet = (await page.locator('#crm360Dialog').textContent()).replace(/\s+/g, ' ');
      assert.match(sheet, new RegExp('Quoted Price: ?' + inr(quotePrice).replace(/[.₹]/g, '\\$&')));
      assert.match(sheet, /KTM\/2026\/Solar\/501/);
      assert.equal(await page.locator('#crm360Dialog [data-crm-unlink-lead]').count(), 1, 'A link made by mistake can be undone');
      await page.click('#crm360Close');
    });

    await t.test('"Create quotation" does not add a second deal', async () => {
      await openCrm(page);
      await goTab(page, 'leads');
      const meeraCard = page.locator('#crmOsRoot .crm-kcard', { hasText: 'Meera Joshi' });
      assert.equal((await meeraCard.locator('[data-crm-convert]').textContent()).trim(), 'Create quotation');
      await meeraCard.locator('[data-crm-convert]').click();
      await page.waitForURL('**/quotation.html?cloud=*', { timeout: 20000 });

      const linked = (await leadsOnServer()).find((l) => l.id === meera.id);
      assert.ok(linked.linkedProposalId, 'The new quotation is linked to its lead');
      assert.equal(linked.stage, 'Quoted');

      await openCrm(page);
      const open = await card(page, 'Open Deals');
      assert.equal(open.value, '2', 'Still two customers, two deals');
      assert.equal(open.note, '');
      assert.equal(await page.locator('#crmOsRoot .crm-notice').count(), 0);
      /* Every button that leads to a quotation says which of the two it does. */
      await goTab(page, 'leads');
      const labels = (await page.locator('#crmOsRoot [data-crm-convert]').allTextContents()).map((s) => s.trim());
      assert.deepEqual([...new Set(labels)], ['Open quotation']);
    });

    await t.test('the month\'s targets count what was won this month', async () => {
      await api('PUT', '/api/proposals/' + quote.id, { status: 'accepted' });
      await openCrm(page);
      const won = await card(page, 'Won');
      assert.equal(won.value, '1');
      assert.match(won.sub, new RegExp('^' + inr(quotePrice).replace(/[.₹]/g, '\\$&') + ' · 50% of all deals$'));
      const rows = (await page.locator('#crmOsRoot .crm-target-row').allTextContents()).map((s) => s.replace(/\s+/g, ' ').trim());
      assert.equal(rows.length, 3);
      assert.match(rows[0], new RegExp('^Won revenue ?' + inr(quotePrice).replace(/[.₹]/g, '\\$&') + ' / '));
      assert.match(rows[1], /^Capacity won ?5 kWp \/ /);
      assert.match(rows[2], /^Deals won ?1 \/ /);
      /* The pipeline strip adds up to the cards. */
      await goTab(page, 'sales');
      const steps = (await page.locator('#crmOsRoot .crm-flow-step').allTextContents()).map((s) => s.replace(/\s+/g, ' ').trim());
      assert.equal(steps.length, 5);
      assert.match(steps[3], /1 quoted or negotiating$/);
      assert.match(steps[4], /1 order won$/);
    });

    await t.test('the same mobile number asks before it makes a second lead', async () => {
      await openCrm(page);
      const before = (await leadsOnServer()).length;
      await page.click('#crmOsRoot [data-crm-action="new-lead"]');
      await page.waitForSelector('#crmLeadDialog[open]');
      await page.fill('#crmLeadName', 'Meera J');

      /* Told while typing, however the number is written. */
      await page.fill('#crmLeadPhone', '098900-77889');
      await page.waitForSelector('#crmLeadDupAlert:not([hidden])');
      assert.match((await page.locator('#crmLeadDupAlert').textContent()).replace(/\s+/g, ' '), /already on an enquiry.*Meera Joshi/);
      await page.fill('#crmLeadPhone', '90000 11111');
      await page.waitForSelector('#crmLeadDupAlert[hidden]', { state: 'attached' });
      await page.fill('#crmLeadWhatsapp', '+91 98900 77889');
      await page.waitForSelector('#crmLeadDupAlert:not([hidden])');

      /* Save does not save; it asks. */
      await page.click('#crmLeadSave');
      await page.waitForSelector('#crmLeadDupAlert [data-crm-dup-allow]');
      assert.equal(await page.locator('#crmLeadDialog').evaluate((d) => d.open), true);
      assert.equal((await leadsOnServer()).length, before, 'Nothing was saved yet');
      assert.deepEqual(
        (await page.locator('#crmLeadDupAlert button').allTextContents()).map((s) => s.trim()),
        ['Open that enquiry', 'Save as a separate enquiry']
      );

      /* A second lead is a decision, and the timeline keeps it. */
      await Promise.all([
        page.waitForResponse((r) => r.url().endsWith('/api/crm/leads') && r.request().method() === 'POST' && r.status() === 201),
        page.click('#crmLeadDupAlert [data-crm-dup-allow]')
      ]);
      await page.waitForFunction(() => !document.querySelector('#crmLeadDialog')?.open);
      const after = await leadsOnServer();
      assert.equal(after.length, before + 1);
      const separate = after.find((l) => l.name === 'Meera J');
      assert.ok(separate.timeline.some((e) => /Saved as a separate enquiry: .* has the same mobile number/.test(e.text)));

      /* "Open that lead" goes to the customer instead. */
      await page.click('#crmOsRoot [data-crm-action="new-lead"]');
      await page.waitForSelector('#crmLeadDialog[open]');
      await page.fill('#crmLeadName', 'Asha P');
      await page.fill('#crmLeadPhone', '9850522110');
      await page.click('#crmLeadSave');
      await page.click('#crmLeadDupAlert [data-crm-dup-open]');
      await page.waitForSelector('#crm360Dialog[open]');
      assert.equal(await page.locator('#crmLeadDialog').evaluate((d) => d.open), false);
      assert.match(await page.locator('#crm360Title').textContent(), /Asha Patil/);
      assert.equal((await leadsOnServer()).length, before + 1, 'Opening the existing lead saves nothing');
      await page.click('#crm360Close');
    });

    await t.test('editing a lead leaves its follow-up time where it was', async () => {
      /* A lead no automation rule touches: the default rules set a follow-up
         of their own on some channels and when a lead becomes Quoted. */
      const sunil = (await api('POST', '/api/crm/leads', {
        name: 'Sunil Pawar', phone: '+91 97650 33445', city: 'Hadapsar, Pune', source: 'Referral',
        category: 'Residential', capacityKw: 3, stage: 'Contacted', nextFollowupAt: followUp.toISOString()
      })).json.lead;
      assert.equal(new Date(sunil.nextFollowupAt).toISOString(), followUp.toISOString());
      await openCrm(page);
      await goTab(page, 'leads');
      for (let round = 1; round <= 2; round += 1) {
        await page.locator('#crmOsRoot .crm-kcard[data-crm-open-360="' + sunil.id + '"] .crm-lead-name').click();
        await page.waitForSelector('#crm360Dialog[open]');
        assert.match((await page.locator('#crm360Dialog').textContent()).replace(/\s+/g, ' '), /Next Follow-up: ?\d{1,2} \w{3} \d{4}, 11:00 am/, 'Shown as 11:00 in India, round ' + round);
        await page.click('#crm360Dialog [data-crm-edit-lead]');
        await page.waitForSelector('#crmLeadDialog[open]');
        assert.match(await page.inputValue('#crmLeadFollowup'), /T11:00$/, 'The edit box shows 11:00, round ' + round);
        await Promise.all([
          page.waitForResponse((r) => r.url().includes('/api/crm/leads/' + sunil.id) && r.request().method() === 'PUT' && r.ok()),
          page.click('#crmLeadSave')
        ]);
        await page.waitForFunction(() => !document.querySelector('#crmLeadDialog')?.open);
        const saved = (await leadsOnServer()).find((l) => l.id === sunil.id).nextFollowupAt;
        assert.equal(new Date(saved).toISOString(), followUp.toISOString(), 'Saved untouched, round ' + round);
        await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
      }
    });

    await t.test('the customer opens from the keyboard, in the board and in the list', async () => {
      await openCrm(page);
      await goTab(page, 'leads');
      const name = page.locator('#crmOsRoot .crm-kcard .crm-lead-name').first();
      const who = (await name.textContent()).trim();
      await name.focus();
      await page.keyboard.press('Enter');
      await page.waitForSelector('#crm360Dialog[open]');
      assert.ok((await page.locator('#crm360Title').textContent()).includes(who));
      await page.click('#crm360Close');
      await page.click('#crmOsRoot [data-crm-view="table"]');
      const link = page.locator('#crmOsRoot .crm-leads-table .crm-lead-link').first();
      assert.equal(await link.evaluate((el) => el.tagName), 'BUTTON');
      await link.focus();
      await page.keyboard.press('Enter');
      await page.waitForSelector('#crm360Dialog[open]');
      await page.click('#crm360Close');
      await page.click('#crmOsRoot [data-crm-view="kanban"]');
    });

    await t.test('a channel is not called active before anything has arrived', async () => {
      await openCrm(page);
      await goTab(page, 'channels');
      const pills = (await page.locator('#crmOsRoot .crm-channel-card .crm-conn-pill').allTextContents()).map((s) => s.trim());
      assert.ok(pills.length >= 8, 'Every channel shows a status');
      const allowed = new Set(['Entered by hand', 'Page is live', 'Switched off', 'API connected', 'Click-to-chat only', 'Receiving enquiries', 'Connected', 'Not connected', 'Not receiving yet']);
      pills.forEach((p) => assert.ok(allowed.has(p), 'Unexpected channel status: ' + p));
      assert.equal(pills.includes('Active'), false);
      const google = page.locator('#crmOsRoot .crm-channel-card', { hasText: 'Google Ads Lead Form Webhook' });
      assert.equal((await google.locator('.crm-conn-pill').textContent()).trim(), 'Not receiving yet');
      /* The intake key is not printed in full on the page. */
      const key = (await api('GET', '/api/crm/bootstrap')).json.intakeKey;
      assert.equal((await page.locator('#crmOsRoot').textContent()).includes(key), false);
    });

    await t.test('on a phone nothing scrolls sideways and nothing is too small to tap', async () => {
      const phone = await newPage({ width: 390, height: 844 }, { isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      await openCrm(phone);
      const fits = () => phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
      const smallControls = () => phone.evaluate(() => [...document.querySelectorAll('#crmOsRoot button, #crmOsRoot a[href], #crmOsRoot select, #crmOsRoot input')]
        .filter((el) => el.getClientRects().length && el.type !== 'checkbox')
        .filter((el) => el.getBoundingClientRect().height < 30)
        .map((el) => (el.textContent.trim() || el.getAttribute('aria-label') || el.tagName).slice(0, 24)));
      for (const tab of ['overview', 'leads', 'sales', 'marketing', 'channels', 'automations']) {
        await phone.click('#crmOsRoot [data-crm-tab="' + tab + '"]');
        await phone.waitForSelector('#crmOsRoot [data-crm-tab="' + tab + '"].is-active');
        assert.equal(await fits(), true, 'No sideways scroll on the ' + tab + ' tab');
        assert.deepEqual(await smallControls(), [], 'No control under 30 px on the ' + tab + ' tab');
      }
      await phone.click('#crmOsRoot [data-crm-tab="leads"]');
      await phone.click('#crmOsRoot [data-crm-view="table"]');
      await phone.waitForSelector('#crmOsRoot .crm-leads-table');
      assert.equal(await fits(), true, 'No sideways scroll in the lead list');
      const tableFits = await phone.evaluate(() => {
        const wrap = document.querySelector('#crmOsRoot .crm-leads-table').parentElement;
        return wrap.scrollWidth <= wrap.clientWidth + 1;
      });
      assert.equal(tableFits, true, 'The lead list fits the phone without its own sideways scroll');

      /* The customer sheet: the survey form used to run off the right edge. */
      await phone.locator('#crmOsRoot .crm-leads-table .crm-lead-link').first().click();
      await phone.waitForSelector('#crm360Dialog[open] #crm360SurveyForm');
      const sheet = await phone.evaluate(() => {
        const d = document.querySelector('#crm360Dialog');
        const box = d.getBoundingClientRect();
        const out = [...d.querySelectorAll('#crm360SurveyForm input, #crm360SurveyForm select')].filter((el) => el.getBoundingClientRect().right > box.right).length;
        return { scrollWidth: d.scrollWidth, clientWidth: d.clientWidth, out };
      });
      assert.ok(sheet.scrollWidth <= sheet.clientWidth + 1, 'The customer sheet does not scroll sideways');
      assert.equal(sheet.out, 0, 'Every survey box is inside the sheet');
      await phone.context().close();
    });

    await t.test('the page holds the CRM alone, and an old link to it still opens it', async () => {
      const fresh = await newPage({ width: 1440, height: 900 });
      const failed = [];
      const companyCard = [];
      fresh.on('response', (res) => {
        const file = new URL(res.url()).pathname;
        if (res.status() >= 400 && /\.(?:js|css|png|jpe?g|svg|webp|woff2?)$/.test(file)) failed.push(res.status() + ' ' + file);
      });
      fresh.on('request', (req) => {
        const route = new URL(req.url()).pathname;
        if (/^\/api\/workspace\/(?:pulse|finance|followups)$/.test(route)) companyCard.push(route);
      });

      /* "growth" is the name older links use for this page; the old script used to redirect it. */
      for (const name of ['growth', 'sales']) {
        await fresh.goto(origin + '/dashboard.html?panel=' + name);
        await fresh.waitForSelector('#panel-sales.on #crmOsRoot .crm-solid-kpi');
        assert.deepEqual(await fresh.locator('.panel.on').evaluateAll((els) => els.map((el) => el.id)), ['panel-sales'], '?panel=' + name + ' opens Sales & CRM and nothing else');
        assert.equal((await fresh.locator('#currentPage').textContent()).trim(), 'Sales & CRM', '?panel=' + name + ' names the page');
      }
      await fresh.waitForLoadState('networkidle');

      assert.deepEqual(await fresh.locator('#panel-sales > *').evaluateAll((els) => els.map((el) => el.id)), ['crmOsRoot', 'crmCsvFileInput'], 'The panel holds the CRM and its import input, nothing else');
      assert.equal(await fresh.locator('#biBody, #biControls, #ghTabs, #ghDialog, .pulse-solar-hero, #workspacePulse').count(), 0, 'Nothing of the old page is in the document');
      assert.deepEqual(await fresh.evaluate(() => ['__businessPulseReady', 'BusinessEngine', 'PulseData', 'PulseOperations', 'PulseGovernance', 'PulseGovernanceUI', 'PulseAccess', 'PulseCustomer', 'PulseUI'].filter((name) => name in window)), [], 'None of the old page\'s scripts ran');
      assert.deepEqual(failed, [], 'Nothing the page asks for is missing');
      assert.deepEqual(companyCard, [], 'The three requests of the old page\'s company card are not made');

      /* The two helpers that stayed in the old folder still serve their pages. */
      assert.deepEqual(await fresh.evaluate(() => [typeof window.PulseBrand, typeof window.QuoteSummary, typeof window.StudioConnections?.openProvider, typeof window.StudioWorkspaceAccess?.open]), ['object', 'object', 'function', 'function']);
      await fresh.evaluate(() => window.QSDash.showSettings('connections'));
      await fresh.waitForSelector('#settingsConnections .sc-service');
      const marks = await fresh.evaluate(() => {
        const cards = [...document.querySelectorAll('#settingsConnections .sc-service')];
        const drawn = cards.filter((card) => {
          const mark = card.querySelector('.pulse-provider-mark');
          return mark && mark.getBoundingClientRect().width > 0 && mark.getBoundingClientRect().height > 0;
        });
        return { cards: cards.length, drawn: drawn.length };
      });
      assert.ok(marks.cards > 0 && marks.drawn === marks.cards, 'Every service in Settings - Connections shows its brand mark: ' + JSON.stringify(marks));

      /* The quotation analytics page keeps the name the old script used to give it. */
      await fresh.goto(origin + '/dashboard.html?panel=reports');
      await fresh.waitForSelector('#panel-reports.on');
      assert.equal((await fresh.locator('#currentPage').textContent()).trim(), 'Quotations · Analytics');
      await fresh.context().close();
    });

    await t.test('Home has its records when the first page hands the signed-in user over', async () => {
      /* A returning user opens the first page. It finds the session and passes the user on, so the dashboard starts
         without a request of its own, before Home's script has run. The old Pulse script loaded the dashboard a
         second time, and on this way in that second load was the one that filled Home. */
      const open = (await leadsOnServer()).filter((lead) => lead.stage !== 'Won' && lead.stage !== 'Lost').length;
      assert.ok(open > 0, 'There are open leads for Home to count');
      const returning = await newPage({ width: 1440, height: 900 });
      /* The hand-over is good for six seconds. A clock that stands still keeps a slow machine inside them. */
      await returning.clock.setFixedTime(new Date());
      let onDashboard = false;
      const askedWho = [];
      returning.on('framenavigated', (frame) => { if (frame === returning.mainFrame() && /dashboard\.html/.test(frame.url())) onDashboard = true; });
      returning.on('request', (req) => { if (onDashboard && new URL(req.url()).pathname === '/api/auth/me') askedWho.push(req.url()); });

      await returning.goto(origin + '/index.html');
      await returning.waitForURL(/dashboard\.html/);
      await returning.waitForFunction((count) => {
        const badge = document.getElementById('salesNavBadge');
        return !!document.querySelector('#homeBody .hgrid') && !!badge && !badge.hidden && badge.textContent.trim() === String(count);
      }, open);
      assert.match(await returning.locator('#homeBody').innerText(), new RegExp('\\b' + open + ' open enquiries\\b'), 'Home counts the open leads');
      assert.deepEqual(askedWho, [], 'The dashboard took the user from the first page; it did not ask who is signed in');
      await returning.context().close();
    });

    assert.equal(pageErrors.length, 0, 'Zero runtime page errors: ' + pageErrors.join('; '));
  } finally {
    if (browser) await browser.close().catch(() => {});
    child.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
