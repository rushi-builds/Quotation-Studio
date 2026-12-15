/* ==========================================================================
   KTM CRM, Sales, Leads, Digital Marketing & Automations — Full-Stack E2E
   Covers:
     1) Cloudflare Worker D1 SQLite (/api/crm/bootstrap, leads, intake,
        campaigns, automations, targets, ARS scoping & automation execution)
     2) Local Node Server + Playwright Chromium UI across all 6 CRM tabs,
        New Lead modal, Kanban Pipeline, Customer 360°, Campaign Manager,
        Channel Webhook Intake, and 1-click Lead -> Solar Quotation handoff.
   ========================================================================== */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import worker from '../platform/cloudflare/src/worker.js';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');

function makeD1(sqlite) {
  const prep = (sql) => {
    let bound = [];
    const stmt = {
      bind(...vals) {
        bound = vals.map((v) => (v === undefined ? null : v));
        return stmt;
      },
      async first(col) {
        const row = sqlite.prepare(sql).get(...bound) || null;
        if (!row) return null;
        return col ? row[col] : row;
      },
      async all() {
        const results = sqlite.prepare(sql).all(...bound);
        return { results };
      },
      async run() {
        const info = sqlite.prepare(sql).run(...bound);
        return { success: true, meta: { changes: Number(info.changes || 0) } };
      }
    };
    return stmt;
  };
  return {
    prepare: prep,
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
    async exec(rawSql) {
      sqlite.exec(rawSql);
      return { count: 1 };
    }
  };
}

test('Worker D1 CRM endpoints: leads, webhook intake, campaigns, automations & ARS scope', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const schema = fs.readFileSync(path.join(ROOT, 'platform/schema.sql'), 'utf8');
  sqlite.exec(schema);
  const env = { DB: makeD1(sqlite) };
  const ctx = { waitUntil() {} };

  const call = async (method, urlPath, body, token = '') => {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const req = new Request('https://studio.ktm.test' + urlPath, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined
    });
    const res = await worker.fetch(req, env, ctx);
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  };

  /* Seed owner & sales rep in D1 */
  const nowTs = new Date().toISOString();
  const expTs = new Date(Date.now() + 86400000).toISOString();
  sqlite.prepare(`INSERT INTO users (id, email, name, password_hash, role, is_admin, department, full_access, profile_done, created_at, updated_at) VALUES (?, ?, ?, 'x', 'owner', 1, 'Management', 1, 1, ?, ?)`).run('u-owner', 'owner@ktm.solar', 'Rushi Owner', nowTs, nowTs);
  sqlite.prepare(`INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, 'u-owner', ?, ?)`).run('tok-owner', expTs, nowTs);
  sqlite.prepare(`INSERT INTO users (id, email, name, password_hash, role, is_admin, department, full_access, profile_done, created_at, updated_at) VALUES (?, ?, ?, 'x', 'sales', 0, 'Sales', 0, 1, ?, ?)`).run('u-sales', 'rep@ktm.solar', 'Kabir Sales', nowTs, nowTs);
  sqlite.prepare(`INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, 'u-sales', ?, ?)`).run('tok-sales', expTs, nowTs);
  const ownerToken = 'tok-owner';

  /* 1. Bootstrap initializes CRM schema, default automations & intakeKey */
  const boot1 = await call('GET', '/api/crm/bootstrap', null, ownerToken);
  assert.equal(boot1.status, 200);
  assert.equal(boot1.json.ok, true);
  assert.ok(boot1.json.automations.length >= 3, 'Seeds 3 default solar workflow automations');
  assert.ok(boot1.json.intakeKey.startsWith('ktm_in_'), 'Generates secure CRM intake key');

  /* 2. Unauthenticated intake without key -> 401 */
  const badIntake = await call('POST', '/api/crm/intake', { name: 'Intruder', phone: '9999999999' });
  assert.equal(badIntake.status, 401);

  /* 3. Valid IndiaMART webhook intake -> 201 + triggers 2h follow-up & Hot escalation */
  const goodIntake = await call('POST', '/api/crm/intake?key=' + encodeURIComponent(boot1.json.intakeKey), {
    sender_name: 'Anil Patil',
    sender_company: 'Patil Cold Storage',
    sender_mobile: '+91 98220 55443',
    sender_city: 'Chakan, Pune',
    source: 'IndiaMART',
    category: 'Industrial',
    capacity_kw: 40,
    monthly_bill: 52000,
    subject: '40 kWp industrial rooftop solar enquiry'
  });
  assert.equal(goodIntake.status, 201);
  assert.equal(goodIntake.json.lead.leadCode, 'LD-001');
  assert.equal(goodIntake.json.lead.priority, 'Hot');
  assert.ok(goodIntake.json.lead.nextFollowupAt, 'IndiaMART 2h automation scheduled nextFollowupAt');

  /* 4. Create campaign + create attributed lead + move stage */
  const campRes = await call('POST', '/api/crm/campaigns', {
    name: 'Pune PM Surya Ghar Meta Lead Form',
    channel: 'Facebook Ads',
    status: 'Active',
    budget: 30000,
    spend: 12000,
    impressions: 45000,
    clicks: 980,
    utmSource: 'facebook',
    utmCampaign: 'pune_suryaghar'
  }, ownerToken);
  assert.equal(campRes.status, 201);
  const campId = campRes.json.campaign.id;

  const leadRes = await call('POST', '/api/crm/leads', {
    name: 'Sneha Joshi',
    company: 'Baner Residency',
    phone: '+91 98231 11223',
    city: 'Baner, Pune',
    source: 'Facebook Ads',
    campaignId: campId,
    category: 'Residential',
    capacityKw: 5,
    monthlyBill: 5800
  }, ownerToken);
  assert.equal(leadRes.status, 201);
  assert.equal(leadRes.json.lead.leadCode, 'LD-002');
  assert.ok(leadRes.json.lead.estimatedValue > 0, 'Auto-estimates solar deal value from kWp');

  const updRes = await call('PUT', '/api/crm/leads/' + leadRes.json.lead.id, {
    stage: 'Quoted',
    timelineEntry: { type: 'call', text: 'Discussed 5 kWp TOPCon + ₹78,000 subsidy' }
  }, ownerToken);
  assert.equal(updRes.status, 200);
  assert.equal(updRes.json.lead.stage, 'Quoted');
  assert.ok(updRes.json.lead.timeline.some((t) => t.text.includes('78,000')), 'Appends Customer 360 timeline entry');

  /* 5. Official Meta Lead Ads Webhook: GET hub.challenge + POST leadgen */
  const metaTok = boot1.json.channelConfigs.meta.verifyToken;
  const metaGetReq = new Request(`https://studio.ktm.test/api/crm/webhooks/meta?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(metaTok)}&hub.challenge=meta_ok_991`);
  const metaGetRes = await worker.fetch(metaGetReq, env, ctx);
  assert.equal(metaGetRes.status, 200);
  assert.equal(await metaGetRes.text(), 'meta_ok_991');

  const metaBadPost = await call('POST', '/api/crm/webhooks/meta', { entry: [] });
  assert.equal(metaBadPost.status, 401, 'Meta webhook rejects missing verify token');

  const metaGoodPost = await call('POST', `/api/crm/webhooks/meta?token=${encodeURIComponent(metaTok)}`, {
    object: 'page',
    entry: [{
      changes: [{
        value: {
          leadgen_id: 'lg_881122',
          ad_name: 'PM Surya Ghar ₹78k Subsidy Ad',
          field_data: [
            { name: 'full_name', values: ['Rohan Gokhale'] },
            { name: 'phone_number', values: ['+919822991100'] },
            { name: 'city', values: ['Wakad, Pune'] },
            { name: 'monthly_bill', values: ['9200'] }
          ]
        }
      }]
    }]
  });
  assert.equal(metaGoodPost.status, 201);
  assert.equal(metaGoodPost.json.captured, 1);
  assert.equal(metaGoodPost.json.leads[0].source, 'Facebook Ads');
  assert.equal(metaGoodPost.json.leads[0].priority, 'Hot', 'Meta lead ran through workflow automation rules');

  /* 6. Official Google Ads Lead Form Webhook */
  const gKey = boot1.json.channelConfigs.googleAds.webhookKey;
  const gBad = await call('POST', '/api/crm/webhooks/google', { google_key: 'wrong', user_column_data: [] });
  assert.equal(gBad.status, 401);

  const gGood = await call('POST', '/api/crm/webhooks/google', {
    google_key: gKey,
    lead_id: 'gads_5511',
    campaign_id: 90012,
    user_column_data: [
      { column_id: 'FULL_NAME', string_value: 'Meera Nair' },
      { column_id: 'PHONE_NUMBER', string_value: '+91 97650 12345' },
      { column_id: 'CITY', string_value: 'Aundh, Pune' }
    ]
  });
  assert.equal(gGood.status, 201);
  assert.equal(gGood.json.lead.source, 'Google Ads');

  /* 7. Official WhatsApp Cloud API Inbound Webhook -> appends to existing lead timeline by phone */
  const waTok = boot1.json.channelConfigs.whatsapp.verifyToken;
  const waIn = await call('POST', `/api/crm/webhooks/whatsapp?token=${encodeURIComponent(waTok)}`, {
    entry: [{
      changes: [{
        value: {
          contacts: [{ profile: { name: 'Rohan Gokhale' } }],
          messages: [{ id: 'wamid.123', from: '919822991100', text: { body: 'Please share 6 kWp quotation PDF' } }]
        }
      }]
    }]
  });
  assert.equal(waIn.status, 200);
  assert.equal(waIn.json.processed, 1);
  const bootAfterWa = await call('GET', '/api/crm/bootstrap', null, ownerToken);
  const rohanLead = bootAfterWa.json.leads.find((l) => l.name === 'Rohan Gokhale');
  assert.ok(rohanLead.timeline.some((t) => t.text.includes('Please share 6 kWp quotation PDF')), 'WhatsApp Cloud inbound message appended to matching lead timeline');

  /* 8. Bidirectional Proposal <-> CRM Pipeline Sync (Proposal accepted -> CRM Lead auto-moves to Won) */
  const propCreate = await call('POST', '/api/proposals', {
    status: 'sent',
    title: 'Sneha Joshi — 5 kWp',
    form: { custName: 'Sneha Joshi', capacity: '5', costPerKwp: '54000', gstPercent: '8.9', customerType: 'residential' }
  }, ownerToken);
  assert.equal(propCreate.status, 201);
  const propId = propCreate.json.proposal.id;
  await call('PUT', '/api/crm/leads/' + leadRes.json.lead.id, { linkedProposalId: propId }, ownerToken);

  const propAccept = await call('PUT', '/api/proposals/' + propId, {
    status: 'accepted',
    form: { custName: 'Sneha Joshi', capacity: '6', costPerKwp: '54000', gstPercent: '8.9', customerType: 'residential' }
  }, ownerToken);
  assert.equal(propAccept.status, 200);

  const bootAfterWin = await call('GET', '/api/crm/bootstrap', null, ownerToken);
  const snehaAfter = bootAfterWin.json.leads.find((l) => l.id === leadRes.json.lead.id);
  assert.equal(snehaAfter.stage, 'Won', 'Accepting linked Solar Quotation automatically synced CRM lead stage to Won');
  assert.equal(snehaAfter.capacityKw, 6, 'Synced updated kWp capacity from Quotation back to CRM lead');
  assert.ok(snehaAfter.timeline.some((t) => t.type === 'proposal_sync'), 'Logged bidirectional Quotation -> CRM sync on timeline');

  /* 9. Connector pause (enabled === false), CORS allowlist, clearSecret, RBAC & lostReason reopen clearing */
  const pauseMeta = await call('PUT', '/api/crm/connections', { provider: 'meta', enabled: false }, ownerToken);
  assert.equal(pauseMeta.status, 200);
  const metaPausedPost = await call('POST', `/api/crm/webhooks/meta?token=${encodeURIComponent(metaTok)}`, { object: 'page', entry: [] });
  assert.equal(metaPausedPost.status, 403, 'Paused Meta connector blocks inbound webhook');
  assert.equal(metaPausedPost.json.code, 'CONNECTOR_PAUSED');

  await call('PUT', '/api/crm/connections', { provider: 'website', enabled: true, allowedOrigins: 'https://ktmenergyexperts.co.in' }, ownerToken);
  const blockedCorsReq = new Request('https://studio.ktm.test/api/crm/public-enquiry', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://unauthorized-site.example' },
    body: JSON.stringify({ name: 'Cors Blocked', phone: '9881100223', city: 'Pune', monthlyBill: 4000 })
  });
  const blockedCorsRes = await worker.fetch(blockedCorsReq, env, ctx);
  assert.equal(blockedCorsRes.status, 403, 'Disallowed CORS origin rejected');
  await call('PUT', '/api/crm/connections', { provider: 'website', enabled: true, allowedOrigins: '*' }, ownerToken);

  const igEnq = await call('POST', '/api/crm/public-enquiry', {
    name: 'Aarti Deshpande',
    phone: '9823445566',
    city: 'Kalyani Nagar, Pune',
    monthlyBill: 8500,
    category: 'Residential',
    utmSource: 'instagram',
    utmCampaign: 'pune_reels_q4'
  });
  assert.equal(igEnq.status, 201);
  const bootIg = await call('GET', '/api/crm/bootstrap', null, ownerToken);
  const aarti = bootIg.json.leads.find((l) => l.name === 'Aarti Deshpande');
  assert.equal(aarti.source, 'Instagram', 'Instagram UTM maps to canonical Instagram source');
  assert.equal(aarti.survey.utmCampaign, 'pune_reels_q4', 'Preserves utmCampaign in survey');

  await call('PUT', '/api/crm/connections', { provider: 'indiamart', crmKey: 'im_live_secret_991122', enabled: true }, ownerToken);
  const clearedIm = await call('PUT', '/api/crm/connections', { provider: 'indiamart', clearSecret: true, enabled: false }, ownerToken);
  assert.equal(clearedIm.json.channelConfigs.indiamart.hasKey, false, 'clearSecret removes stored IndiaMART secret');

  const markLost = await call('PUT', '/api/crm/leads/' + aarti.id, { stage: 'Lost', lostReason: 'Chose Lower-Price Local EPC' }, ownerToken);
  assert.equal(markLost.json.lead.lostReason, 'Chose Lower-Price Local EPC');
  const reopenLead = await call('PUT', '/api/crm/leads/' + aarti.id, { stage: 'Negotiation' }, ownerToken);
  assert.equal(reopenLead.json.lead.lostReason, '', 'Reopening Lost lead clears stale lostReason');

  const repTargets = await call('PUT', '/api/crm/targets', { monthlyRevenueTarget: 999999 }, 'tok-sales');
  assert.equal(repTargets.status, 403, 'Sales rep cannot overwrite workspace monthly targets');
  const repAuto = await call('POST', '/api/crm/automations', { name: 'Rep Rule' }, 'tok-sales');
  assert.equal(repAuto.status, 403, 'Sales rep cannot create workspace automation rules');

  sqlite.close();
});

/* One mobile number is one customer, however the number was typed. Before this
   the Worker compared the stored text, so "+91 98220 12345" and "9822012345"
   were two people: the website form, a second manual entry and a colleague
   each made their own lead for the same customer. */
test('Worker: the same mobile number never makes a second lead by accident', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(fs.readFileSync(path.join(ROOT, 'platform/schema.sql'), 'utf8'));
  const env = { DB: makeD1(sqlite) };
  const ctx = { waitUntil() {} };
  const call = async (method, urlPath, body, token = 'tok-owner') => {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const res = await worker.fetch(new Request('https://studio.ktm.test' + urlPath, { method, headers, body: body ? JSON.stringify(body) : undefined }), env, ctx);
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  const nowTs = new Date().toISOString();
  const expTs = new Date(Date.now() + 86400000).toISOString();
  const addUser = (id, name, role, admin, token) => {
    sqlite.prepare(`INSERT INTO users (id, email, name, password_hash, role, is_admin, department, full_access, profile_done, created_at, updated_at) VALUES (?, ?, ?, 'x', ?, ?, 'Sales', ?, 1, ?, ?)`).run(id, id + '@ktm.solar', name, role, admin, admin, nowTs, nowTs);
    sqlite.prepare(`INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`).run(token, id, expTs, nowTs);
  };
  addUser('u-owner', 'Rushi Owner', 'owner', 1, 'tok-owner');
  addUser('u-sales', 'Kabir Sales', 'sales', 0, 'tok-sales');
  const leadCount = () => sqlite.prepare('SELECT COUNT(*) AS n FROM crm_leads').get().n;

  const boot = await call('GET', '/api/crm/bootstrap');
  const first = await call('POST', '/api/crm/leads', { name: 'Rajesh Kulkarni', phone: '+91 98220 12345', source: 'WhatsApp', capacityKw: 5 });
  assert.equal(first.status, 201);
  assert.equal(leadCount(), 1);

  /* The website form, with the number typed plain: joins the lead that exists. */
  const intake = await call('POST', '/api/crm/intake?key=' + encodeURIComponent(boot.json.intakeKey), { name: 'Rajesh K', phone: '9822012345', source: 'Website', monthlyBill: 6000 }, '');
  assert.equal(intake.json.duplicate, true, 'A website enquiry with the same number joins the existing lead');
  assert.equal(leadCount(), 1);

  /* Added by hand again, typed a third way: refused, and the answer names the lead. */
  const again = await call('POST', '/api/crm/leads', { name: 'R Kulkarni', phone: '98220-12345' });
  assert.equal(again.status, 409);
  assert.equal(again.json.code, 'duplicate_lead');
  assert.deepEqual(
    { id: again.json.duplicate.id, leadCode: again.json.duplicate.leadCode, name: again.json.duplicate.name, stage: again.json.duplicate.stage },
    { id: first.json.lead.id, leadCode: 'LD-001', name: 'Rajesh Kulkarni', stage: 'New' }
  );

  /* The number in the WhatsApp box only, with a leading zero. */
  const viaWhatsapp = await call('POST', '/api/crm/leads', { name: 'R Kulkarni', phone: '', whatsapp: '09822012345' });
  assert.equal(viaWhatsapp.status, 409, 'The WhatsApp number is compared as well');

  /* A colleague who cannot open that lead is told it exists and who holds it -
     its code, stage and owner - and nothing about the customer. */
  const colleague = await call('POST', '/api/crm/leads', { name: 'Mr Kulkarni', phone: '9822012345' }, 'tok-sales');
  assert.equal(colleague.status, 409);
  assert.equal(colleague.json.duplicate.leadCode, 'LD-001');
  assert.equal(colleague.json.duplicate.id, '', 'No id of a lead the caller may not open');
  assert.equal(colleague.json.duplicate.name, '', 'No customer name of a lead the caller may not open');
  assert.equal(leadCount(), 1, 'Nothing was saved by any refused request');

  /* A second lead is still possible - a different person on a shared phone -
     but only as a decision, and the timeline says so. */
  const separate = await call('POST', '/api/crm/leads', { name: 'Mr Kulkarni', phone: '9822012345', allowDuplicate: true }, 'tok-sales');
  assert.equal(separate.status, 201);
  assert.ok(separate.json.lead.timeline.some((t) => /separate enquiry: LD-001/.test(t.text)), 'The timeline records that a second lead was chosen');
  assert.equal(leadCount(), 2);

  /* Import: the known number is skipped, the new one is taken. */
  const imported = await call('POST', '/api/crm/leads/import', { leads: [{ name: 'R Kulkarni', phone: '+91-98220-12345' }, { name: 'New Person', phone: '9000011111' }] });
  assert.equal(imported.json.imported, 1);
  assert.equal(imported.json.skippedDuplicates, 1);

  /* Numbers too short to be a mobile are never "the same". */
  assert.equal((await call('POST', '/api/crm/leads', { name: 'Landline', phone: '020 2567' })).status, 201);
  assert.equal((await call('POST', '/api/crm/leads', { name: 'Landline again', phone: '0202567' })).status, 201);

  sqlite.close();
});

test('Playwright Chromium E2E: AtMyTip-style CRM, Kanban, Campaigns, Channels & Lead->Quote conversion', async (t) => {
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

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-crm-e2e-'));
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
    assert.ok(loginRes.token, 'Logged in disposable CRM owner');

    browser = await chromium.launch(launchOpts);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => { console.error('PAGEERROR:', err.message); pageErrors.push(err.message); });

    await page.goto(origin + '/index.html');
    await page.waitForFunction(() => !!window.PlatformAPI);
    await page.evaluate((tok) => window.PlatformAPI.setSessionToken(tok), loginRes.token);
    await page.goto(origin + '/dashboard.html');
    await page.waitForSelector('#navSales');
    await page.click('#navSales');
    await page.waitForSelector('#panel-sales.on #crmOsRoot .crm-solid-kpi');

    /* Four summary cards that say what they count, four status chips, and no
       second row of shortcuts repeating the buttons in the page header. */
    assert.equal(await page.locator('#crmOsRoot .crm-solid-kpi').count(), 4);
    assert.deepEqual(
      await page.locator('#crmOsRoot .crm-solid-kpi .crm-solid-kpi-label').allTextContents(),
      ['Total Enquiries', 'Open Deals', 'Won', 'Lost']
    );
    assert.equal(await page.locator('#crmOsRoot .crm-micro-card').count(), 4);
    assert.equal(await page.locator('#crmOsRoot .crm-quick-tile').count(), 0);
    const noOverflowDesktop = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    assert.equal(noOverflowDesktop, true, 'Zero horizontal overflow on 1440x900');

    /* Verify no "demo" or "sample data" leakage inside #panel-sales */
    const panelTxt = await page.locator('#panel-sales').textContent();
    assert.equal(/demo/i.test(panelTxt), false, 'Zero demo string leakage');
    assert.equal(/sample data/i.test(panelTxt), false, 'Zero sample data string leakage');

    /* Add a new lead via modal */
    await page.click('[data-crm-action="new-lead"]');
    await page.waitForSelector('#crmLeadDialog[open]');
    await page.fill('#crmLeadName', 'Prakash Kulkarni');
    await page.fill('#crmLeadCompany', 'Kothrud Pride Society');
    await page.fill('#crmLeadPhone', '+91 98220 77889');
    await page.fill('#crmLeadCity', 'Kothrud, Pune');
    await page.selectOption('#crmLeadSource', 'Facebook Ads');
    await page.selectOption('#crmLeadCategory', 'Society / RWA');
    await page.fill('#crmLeadKw', '20');
    await page.fill('#crmLeadBill', '26000');
    await page.click('#crmLeadSave');
    await page.waitForFunction(() => document.querySelector('#crmOsRoot .crm-solid-kpi.is-orange .crm-solid-kpi-val')?.textContent === '1');

    const shotDir = path.join(dataDir, 'shots');
    fs.mkdirSync(shotDir, { recursive: true });
    await page.screenshot({ path: path.join(shotDir, 'crm-overview.png'), fullPage: false });

    /* Switch to Leads & Kanban, verify draggable Kanban cards & drag-drop to Site Survey */
    await page.click('[data-crm-tab="leads"]');
    await page.waitForSelector('.crm-kanban-scroll .crm-kcard[draggable="true"]');
    await page.dragAndDrop(
      '.crm-kanban-col[data-crm-stage-col="New"] .crm-kcard',
      '.crm-kanban-col[data-crm-stage-col="Site Survey"]'
    );
    await page.waitForSelector('.crm-kanban-col[data-crm-stage-col="Site Survey"] .crm-kcard');
    await page.screenshot({ path: path.join(shotDir, 'crm-kanban.png'), fullPage: false });

    /* Switch to Digital Marketing & launch a campaign */
    await page.click('[data-crm-tab="marketing"]');
    await page.click('[data-crm-action="new-campaign"]');
    await page.waitForSelector('#crmCampaignDialog[open]');
    await page.fill('#crmCampName', 'Pune Housing Society Solar Meta Ads');
    await page.fill('#crmCampBudget', '40000');
    await page.fill('#crmCampSpend', '14500');
    await page.fill('#crmCampImpressions', '62000');
    await page.fill('#crmCampClicks', '1340');
    await page.click('#crmCampSave');
    await page.waitForFunction(() => document.querySelector('#crmOsRoot')?.textContent.includes('Pune Housing Society Solar Meta Ads'));
    await page.screenshot({ path: path.join(shotDir, 'crm-marketing.png'), fullPage: false });

    /* Switch to Channels -> jump to Settings -> Connections (Solar Enquiry, KTM Reports Drive, Instagram, Outlook, Gmail, Meta) */
    await page.click('[data-crm-tab="channels"]');
    await page.locator('[data-crm-config-provider="meta"]').first().click();
    await page.waitForSelector('#panel-settings.on #settingsConnections:not([hidden])');
    await page.waitForSelector('#connectionDetails[open] #scProviderForm');
    assert.ok(await page.locator('#settingsConnections [data-service="solar-enquiry"]').count() === 1, 'Solar Enquiry (/enquiry) card present in Settings -> Connections');
    assert.ok(await page.locator('#settingsConnections [data-service="drive-reports"]').count() === 1, 'Google Drive KTM Reports card present in Settings -> Connections');
    assert.ok(await page.locator('#settingsConnections [data-service="instagram"]').count() === 1, 'Instagram card present in Settings -> Connections');
    assert.ok(await page.locator('#settingsConnections [data-service="indiamart"]').count() === 1, 'IndiaMART card present in Settings -> Connections');
    assert.ok(await page.locator('#settingsConnections [data-service="justdial"]').count() === 1, 'JustDial card present in Settings -> Connections');
    assert.ok(await page.locator('#settingsConnections [data-service="outlook"]').count() === 1, 'Outlook card present in Settings -> Connections');
    assert.ok(await page.locator('#settingsConnections [data-service="gmail"]').count() === 1, 'Gmail free parser card present in Settings -> Connections');
    await page.fill('#scProviderForm input[name="pageAccessToken"]', 'EAAG_live_meta_token_998877');
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/crm/connections') && r.request().method() === 'PUT' && r.ok()),
      page.click('#scProviderForm button[type="submit"]')
    ]);
    await page.waitForFunction(() => !document.querySelector('#connectionDetails')?.open && document.querySelector('#settingsConnections [data-service="facebook"]')?.textContent.includes('Meta Graph API Connected'));

    /* Submit public /enquiry calculator lead & verify 10-digit deduplication */
    const pubEnqRes = await fetch(origin + '/api/crm/public-enquiry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Sneha Joshi', phone: '9890112233', city: 'Wakad, Pune', monthlyBill: 5200, category: 'Residential', utmSource: 'instagram' })
    }).then((r) => r.json());
    assert.equal(pubEnqRes.ok, true, 'Public /enquiry submission succeeded');
    const pubDupRes = await fetch(origin + '/api/crm/public-enquiry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Sneha Joshi', phone: '+91 98901 12233', city: 'Wakad, Pune', monthlyBill: 5500, category: 'Residential' })
    }).then((r) => r.json());
    assert.equal(pubDupRes.duplicate === true && pubDupRes.merged === true, true, '10-digit mobile deduplication merged repeat enquiry');

    /* Open Branded KTM Reports Hub (#navReports) & save branded HTML report to Drive archive */
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/reports/drive') && r.request().method() === 'GET' && r.ok()),
      page.click('#navReports')
    ]);
    await page.waitForFunction(() => {
      const img = document.querySelector('#panel-exec-reports.on #execReportPrintSheet .ktm-rpt-logo');
      return !!(img && img.complete && img.naturalWidth > 50);
    });
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/reports/drive/save') && r.request().method() === 'POST' && r.ok()),
      page.click('[data-rpt-action="save-drive"]')
    ]);
    await page.waitForFunction(() => document.querySelector('#execReportsRoot')?.textContent.includes('Open in Drive'));
    await page.screenshot({ path: path.join(shotDir, 'ktm-reports-hub.png'), fullPage: false });

    /* Return to Sales & CRM -> Customer 360° -> save Rooftop Site Survey -> Convert lead to Solar Quotation */
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/crm/bootstrap') && r.ok()),
      page.click('#navSales')
    ]);
    await page.waitForFunction(() => document.querySelector('#panel-sales.on [data-crm-tab="leads"] .crm-nav-badge')?.textContent === '2');
    await page.click('[data-crm-tab="leads"]');
    await page.waitForSelector('.crm-lead-card .crm-lead-name');
    await page.locator('.crm-lead-card .crm-lead-name').first().click();
    await page.waitForSelector('#crm360Dialog[open] #crm360SurveyForm', { timeout: 8000 });
    await page.fill('#svArea', '480');
    await page.fill('#svSanctioned', '6');
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/api/crm/leads/') && r.request().method() === 'PUT' && r.ok()),
      page.click('#crm360SurveyForm button[type="submit"]')
    ]);
    await page.waitForFunction(() => document.querySelector('#crm360Dialog')?.textContent.includes('Saved rooftop survey specs'));
    await page.screenshot({ path: path.join(shotDir, 'crm-360.png'), fullPage: false });

    await page.click('#crm360Dialog [data-crm-convert]');
    await page.waitForURL('**/quotation.html?cloud=*', { timeout: 15000 });

    assert.equal(pageErrors.length, 0, 'Zero runtime page errors: ' + pageErrors.join('; '));
  } finally {
    if (browser) await browser.close().catch(() => {});
    child.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
