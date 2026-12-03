import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import worker from '../platform/cloudflare/src/worker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function createSqliteD1(dbPath = ':memory:') {
  const sqlite = new DatabaseSync(dbPath);
  const schema = fs.readFileSync(path.join(ROOT, 'platform/schema.sql'), 'utf8');
  sqlite.exec(schema);
  function makeStmt(sql, bound = []) {
    return {
      bind(...args) {
        return makeStmt(sql, args);
      },
      async first() {
        const st = sqlite.prepare(sql);
        return st.get(...bound) ?? null;
      },
      async all() {
        const st = sqlite.prepare(sql);
        return { results: st.all(...bound) };
      },
      async run() {
        const st = sqlite.prepare(sql);
        const r = st.run(...bound);
        return { success: true, meta: { changes: Number(r.changes || 0), last_row_id: Number(r.lastInsertRowid || 0) } };
      }
    };
  }
  return {
    sqlite,
    prepare(sql) {
      return makeStmt(sql, []);
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    }
  };
}

test('Cloudflare Worker: Payback in quoteSnap + Google Drive non-duplicate PDF sync (create -> unchanged -> rename PATCH + quota slot fallback)', async () => {
  const db = createSqliteD1();
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const saJson = JSON.stringify({
    client_email: 'quotation-studio-drive-reader@ktm-quotation-studio.iam.gserviceaccount.com',
    private_key: pem
  });

  /* Mock Google OAuth + Google Drive v3 endpoints in-memory */
  const driveFiles = new Map();
  let simulateQuotaExceededOnPost = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (urlInput, init = {}) => {
    const u = String(urlInput);
    if (u === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'mock_drive_tok_123', expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    if (u.startsWith('https://www.googleapis.com/drive/v3/files/')) {
      const parsedMetaUrl = new URL(u);
      const idPart = decodeURIComponent(u.split('/drive/v3/files/')[1].split('?')[0]);
      const rec = driveFiles.get(idPart);
      if (!rec) return new Response(JSON.stringify({ error: { message: 'Not found' } }), { status: 404 });
      if ((init.method || 'GET').toUpperCase() === 'PATCH') {
        const body = init.body ? JSON.parse(String(init.body || '{}')) : {};
        Object.assign(rec, body);
        const addParents = (parsedMetaUrl.searchParams.get('addParents') || '').split(',').filter(Boolean);
        const removeParents = new Set((parsedMetaUrl.searchParams.get('removeParents') || '').split(',').filter(Boolean));
        if (addParents.length || removeParents.size) {
          const nextParents = (rec.parents || []).filter((p) => !removeParents.has(p));
          for (const ap of addParents) if (!nextParents.includes(ap)) nextParents.push(ap);
          rec.parents = nextParents;
        }
      }
      return new Response(JSON.stringify(rec), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.startsWith('https://www.googleapis.com/drive/v3/files?')) {
      const q = decodeURIComponent((new URL(u).searchParams.get('q')) || '');
      const parentMatch = q.match(/'([^']+)' in parents/);
      const list = [...driveFiles.values()].filter((f) => {
        if (f.trashed) return false;
        if (parentMatch && !(f.parents || []).includes(parentMatch[1])) return false;
        if (q.includes('__qs_slot_')) return f.name.includes('__qs_slot_');
        const idMatch = q.match(/qsProposalId' and value='([^']+)'/);
        const nameMatch = q.match(/name = '([^']+)'/);
        return (idMatch && f.appProperties && f.appProperties.qsProposalId === idMatch[1]) ||
          (nameMatch && f.name === nameMatch[1]);
      });
      return new Response(JSON.stringify({ files: list }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.startsWith('https://www.googleapis.com/upload/drive/v3/files')) {
      const method = (init.method || 'POST').toUpperCase();
      const rawBuf = Buffer.from(init.body);
      const rawStr = rawBuf.toString('latin1');
      const jsonMatch = rawStr.match(/Content-Type:\s*application\/json[^\r\n]*\r\n\r\n([\s\S]*?)\r\n--/);
      assert.ok(jsonMatch, 'Multipart upload contains metadata JSON part');
      const meta = JSON.parse(Buffer.from(jsonMatch[1], 'latin1').toString('utf8'));
      assert.ok(rawStr.includes('%PDF-1.4'), 'Multipart upload preserves binary PDF header');

      if (method === 'POST') {
        if (simulateQuotaExceededOnPost) {
          return new Response(JSON.stringify({
            error: { code: 403, errors: [{ reason: 'storageQuotaExceeded' }], message: 'Service Accounts do not have storage quota.' }
          }), { status: 403, headers: { 'Content-Type': 'application/json' } });
        }
        const id = 'gdrive_' + (driveFiles.size + 1);
        const created = {
          id,
          name: meta.name,
          parents: meta.parents || [],
          appProperties: meta.appProperties || {},
          trashed: false,
          webViewLink: 'https://drive.google.com/file/d/' + id + '/view',
          modifiedTime: new Date().toISOString()
        };
        driveFiles.set(id, created);
        return new Response(JSON.stringify(created), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (method === 'PATCH') {
        const parsedPatchUrl = new URL(u);
        const idPart = decodeURIComponent(u.split('/upload/drive/v3/files/')[1].split('?')[0]);
        const existing = driveFiles.get(idPart);
        assert.ok(existing, 'PATCH targets existing Google Drive file');
        existing.name = meta.name || existing.name;
        existing.appProperties = Object.assign({}, existing.appProperties, meta.appProperties || {});
        const addParents = (parsedPatchUrl.searchParams.get('addParents') || '').split(',').filter(Boolean);
        const removeParents = new Set((parsedPatchUrl.searchParams.get('removeParents') || '').split(',').filter(Boolean));
        if (addParents.length || removeParents.size) {
          const nextParents = (existing.parents || []).filter((p) => !removeParents.has(p));
          for (const ap of addParents) if (!nextParents.includes(ap)) nextParents.push(ap);
          existing.parents = nextParents;
        }
        existing.modifiedTime = new Date().toISOString();
        return new Response(JSON.stringify(existing), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
    }
    return origFetch(urlInput, init);
  };

  try {
    const env = {
      DB: db,
      ADMIN_EMAIL: 'owner@ktm.solar',
      GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON: saJson
    };
    const call = async (method, p, body, token, extraHeaders = {}) => {
      const headers = Object.assign({}, extraHeaders);
      if (token) headers.Authorization = 'Bearer ' + token;
      let payload = body;
      if (body && !(body instanceof Uint8Array) && !headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
      }
      const req = new Request('https://cloud.ktmenergyexperts.co.in' + p, { method, headers, body: payload });
      const res = await worker.fetch(req, env, { waitUntil() {} });
      const data = await res.json();
      return { status: res.status, data };
    };

    /* Seed owner & session in D1 */
    const nowTs = new Date().toISOString();
    const expTs = new Date(Date.now() + 86400000).toISOString();
    db.sqlite.prepare(`INSERT INTO users (id, email, name, password_hash, role, is_admin, department, full_access, profile_done, created_at, updated_at) VALUES (?, ?, ?, 'x', 'owner', 1, 'Management', 1, 1, ?, ?)`).run('u-owner', 'owner@ktm.solar', 'Rushi Owner', nowTs, nowTs);
    db.sqlite.prepare(`INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, 'u-owner', ?, ?)`).run('tok-owner-drive', expTs, nowTs);
    const token = 'tok-owner-drive';

    /* Check default Google Drive folder config */
    const cfgRes = await call('GET', '/api/proposals/drive-config', null, token);
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.data.folderId, '18_whN5mLdMVXkxyA03WHxXQBACVn2006');
    assert.equal(cfgRes.data.folderUrl, 'https://drive.google.com/drive/folders/18_whN5mLdMVXkxyA03WHxXQBACVn2006?usp=sharing');
    assert.equal(cfgRes.data.serviceAccountConfigured, true);

    /* Create commercial 20 kWp proposal & verify paybackYears in quoteSnap */
    const created = await call('POST', '/api/proposals', {
      status: 'draft',
      form: {
        custName: 'Apex Precision Pvt Ltd',
        custAddress: 'Bhosari MIDC, Pune, Maharashtra 411026',
        customerType: 'commercial',
        capacity: '20',
        costPerWp: '50',
        gstPercent: '8.9',
        tariff: '11',
        moduleMake: 'Waaree Energies',
        moduleModel: 'Bi-55-550',
        moduleWattage: '550',
        inverterMake: 'Sungrow',
        inverterModel: 'SG20RT'
      }
    }, token);
    assert.equal(created.status, 201);
    const prop = created.data.proposal;
    assert.ok(prop.quoteSnap, 'quoteSnap returned on proposal');
    assert.ok(Number.isFinite(prop.quoteSnap.paybackYears) && prop.quoteSnap.paybackYears > 2 && prop.quoteSnap.paybackYears < 6, 'paybackYears calculated accurately: ' + prop.quoteSnap.paybackYears);
    assert.ok(Number.isFinite(prop.quoteSnap.annualSavings) && prop.quoteSnap.annualSavings > 300000, 'annualSavings calculated accurately');

    /* 1st PDF Sync -> creates 1 file in folder 18_whN5mLdMVXkxyA03WHxXQBACVn2006 */
    const pdfBytes1 = new TextEncoder().encode('%PDF-1.4\n%Mock KTM Quotation v1\n%%EOF');
    const sync1 = await call('POST', `/api/proposals/${prop.id}/drive-sync`, pdfBytes1, token, {
      'Content-Type': 'application/pdf',
      'X-Proposal-Date': '30-11-2026'
    });
    assert.equal(sync1.status, 200);
    assert.equal(sync1.data.synced, true);
    assert.equal(sync1.data.action, 'created');
    assert.equal(sync1.data.fileName, 'Apex Precision Pvt Ltd_Bhosari MIDC Pune_20kW_30-11-2026.pdf');
    assert.equal(driveFiles.size, 1, 'Exactly 1 file created in Google Drive');
    const firstDriveId = sync1.data.fileId;

    /* 2nd PDF Sync with identical bytes -> unchanged, still 1 file */
    const sync2 = await call('POST', `/api/proposals/${prop.id}/drive-sync`, pdfBytes1, token, {
      'Content-Type': 'application/pdf',
      'X-Proposal-Date': '30-11-2026'
    });
    assert.equal(sync2.status, 200);
    assert.equal(sync2.data.action, 'unchanged');
    assert.equal(sync2.data.fileId, firstDriveId);
    assert.equal(driveFiles.size, 1, 'Zero duplicates on repeat save');

    /* Update proposal capacity 20 -> 25 kW and sync updated PDF -> PATCHes in place! */
    const upd = await call('PUT', `/api/proposals/${prop.id}`, {
      form: Object.assign({}, prop.form, { capacity: '25' })
    }, token);
    assert.equal(upd.status, 200);
    const pdfBytes2 = new TextEncoder().encode('%PDF-1.4\n%Mock KTM Quotation v2 25kW\n%%EOF');
    const sync3 = await call('POST', `/api/proposals/${prop.id}/drive-sync`, pdfBytes2, token, {
      'Content-Type': 'application/pdf',
      'X-Proposal-Date': '01-12-2026'
    });
    assert.equal(sync3.status, 200);
    assert.equal(sync3.data.action, 'updated');
    assert.equal(sync3.data.fileId, firstDriveId, 'Same Google Drive file updated in place');
    assert.equal(sync3.data.fileName, 'Apex Precision Pvt Ltd_Bhosari MIDC Pune_25kW_01-12-2026.pdf');
    assert.equal(driveFiles.size, 1, 'Still strictly 1 file in Google Drive after rename + edit');

    /* Quota-exceeded slot claim fallback test */
    simulateQuotaExceededOnPost = true;
    driveFiles.set('slot_owner_01', {
      id: 'slot_owner_01',
      name: '__qs_slot_001.pdf',
      parents: ['18_whN5mLdMVXkxyA03WHxXQBACVn2006'],
      appProperties: {},
      trashed: false,
      webViewLink: 'https://drive.google.com/file/d/slot_owner_01/view'
    });
    const prop2 = (await call('POST', '/api/proposals', {
      status: 'draft',
      form: { custName: 'Kothrud Residency', custAddress: 'Kothrud, Pune', capacity: '10', costPerWp: '58' }
    }, token)).data.proposal;
    const syncSlot = await call('POST', `/api/proposals/${prop2.id}/drive-sync`, pdfBytes2, token, {
      'Content-Type': 'application/pdf',
      'X-Proposal-Date': '01-12-2026'
    });
    assert.equal(syncSlot.status, 200);
    assert.equal(syncSlot.data.synced, true);
    assert.equal(syncSlot.data.fileId, 'slot_owner_01', 'Claimed owner-backed slot file seamlessly on 403 storageQuotaExceeded');
    assert.equal(driveFiles.get('slot_owner_01').name, 'Kothrud Residency_Kothrud Pune_10kW_01-12-2026.pdf');

    /* Reserve pool (.qs-proposal-sync-pool) slot-claim + atomic move into folderId */
    driveFiles.set('slot_pool_02', {
      id: 'slot_pool_02',
      name: '__qs_slot_002.pdf',
      parents: ['1fLkJO0UVrUlxcpyAYwuJLAIOwYxbQSnl'],
      appProperties: {},
      trashed: false,
      webViewLink: 'https://drive.google.com/file/d/slot_pool_02/view'
    });
    const prop3 = (await call('POST', '/api/proposals', {
      status: 'draft',
      form: { custName: 'Aundh Heights', custAddress: 'Aundh, Pune', capacity: '12', costPerWp: '56' }
    }, token)).data.proposal;
    const syncPoolSlot = await call('POST', `/api/proposals/${prop3.id}/drive-sync`, pdfBytes2, token, {
      'Content-Type': 'application/pdf',
      'X-Proposal-Date': '01-12-2026'
    });
    assert.equal(syncPoolSlot.status, 200);
    assert.equal(syncPoolSlot.data.synced, true);
    assert.equal(syncPoolSlot.data.fileId, 'slot_pool_02', 'Claimed slot from .qs-proposal-sync-pool when target folder has 0 slots');
    assert.deepEqual(driveFiles.get('slot_pool_02').parents, ['18_whN5mLdMVXkxyA03WHxXQBACVn2006'], 'Moved claimed slot out of pool and into KTM All Proposals');
    assert.equal(driveFiles.get('slot_pool_02').name, 'Aundh Heights_Aundh Pune_12kW_01-12-2026.pdf');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Chromium E2E: First-open Studio sync (zero stale data), Payback KPIs in Studio & Quick Summary, and 3-dots Download + Drive sync', async (t) => {
  const { chromium } = await import('playwright');
  let executablePath;
  let extraArgs = [];
  try {
    const sp = await import('@sparticuz/chromium');
    const c = sp.default || sp;
    executablePath = await c.executablePath();
    extraArgs = c.args.filter((a) => a !== '--single-process');
  } catch (_) {}

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-drive-e2e-'));
  const port = 19400 + Math.floor(Math.random() * 400);
  const baseUrl = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(ROOT, 'platform/local-server/server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      QS_DATA_DIR: tmpDir,
      ADMIN_EMAIL: 'studio-e2e@ktm.solar',
      QS_MOCK_DRIVE: '1'
    },
    stdio: 'ignore'
  });

  let browser;
  try {
    for (let i = 0; i < 30; i++) {
      const ok = await fetch(`${baseUrl}/api/health`).then((r) => r.ok).catch(() => false);
      if (ok) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    /* Seed disposable owner in db.json + login */
    await fetch(`${baseUrl}/api/health`);
    const storePath = path.join(tmpDir, 'db.json');
    const store = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = 'scrypt$' + salt + '$' + crypto.scryptSync('StrongPassword!123', salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex');
    const nowIso = new Date().toISOString();
    store.users = store.users || [];
    store.users.push({
      id: 'usr_drive_owner', email: 'studio-e2e@ktm.solar', name: 'Studio E2E', password_hash: hash,
      role: 'owner', department: 'Management', is_admin: 1, full_access: 1, profile_done: 1, created_at: nowIso, updated_at: nowIso
    });
    fs.writeFileSync(storePath, JSON.stringify(store, null, 2));

    const bootRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'studio-e2e@ktm.solar', password: 'StrongPassword!123' })
    }).then((r) => r.json());
    const token = bootRes.token;
    assert.ok(token, 'Owner logged in');

    const seeded = await fetch(`${baseUrl}/api/proposals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        status: 'sent',
        form: {
          custName: 'Baner Tech Park',
          custAddress: 'Baner, Pune',
          customerType: 'commercial',
          capacity: '15',
          costPerWp: '52',
          gstPercent: '8.9',
          tariff: '10.5',
          moduleMake: 'Adani Solar',
          moduleModel: 'ASB-M10-144-550',
          moduleWattage: '550',
          inverterMake: 'Sungrow',
          inverterModel: 'SG15RT',
          inverterKw: '15'
        }
      })
    }).then((r) => r.json());
    const seededId = seeded.proposal.id;

    const envWithLib = Object.assign({}, process.env);
    if (fs.existsSync('/tmp/al2023/lib')) {
      envWithLib.LD_LIBRARY_PATH = '/tmp/al2023/lib' + (envWithLib.LD_LIBRARY_PATH ? ':' + envWithLib.LD_LIBRARY_PATH : '');
    }
    try {
      browser = await chromium.launch({
        ...(executablePath ? { executablePath, args: extraArgs, env: envWithLib } : {}),
        headless: true
      });
    } catch (launchErr) {
      if (/shared libraries|Executable doesn't exist/i.test(String(launchErr && launchErr.message))) {
        t.skip('Bundled Chromium shared libs unavailable on this runner');
        return;
      }
      throw launchErr;
    }
    const context = await browser.newContext({ viewport: { width: 1440, height: 920 }, acceptDownloads: true });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));

    /* Step 1: Open standalone Studio and create an OLD local proposal ("Stale Local Customer", 88 kWp)
       to reproduce the exact real-world browser state where localStorage already has an old quotation! */
    await page.goto(`${baseUrl}/quotation.html`, { waitUntil: 'networkidle' });
    await page.evaluate((tok) => {
      window.PlatformAPI.setSessionToken(tok);
    }, token);
    await page.$eval('#custName', (el) => { el.value = 'STALE OLD CUSTOMER'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.$eval('#capacity', (el) => { el.value = '88'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.waitForTimeout(500);

    /* Verify Payback Period metric is live in Studio LIVE QUOTATION bar */
    const studioPayback = await page.locator('[data-metric="payback"]').innerText();
    assert.match(studioPayback, /^\d+\.\d yrs$/, 'Studio LIVE QUOTATION displays live Payback Period: ' + studioPayback);

    /* Step 2: Go to Dashboard -> Quotations -> verify Proposals Drive link + Quick Quotation Summary Payback KPI */
    await page.goto(`${baseUrl}/dashboard.html?panel=proposals`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#propTableBody tr');
    const driveHref = await page.locator('#btnProposalsDriveFolder').getAttribute('href');
    assert.equal(driveHref, 'https://drive.google.com/drive/folders/18_whN5mLdMVXkxyA03WHxXQBACVn2006?usp=sharing');

    /* Open Quick Quotation Summary on Baner Tech Park */
    await page.locator('#propTableBody [data-qs-summary]').first().click();
    await page.waitForSelector('#qsInsights[open]');
    const summaryText = await page.locator('#qsSummaryOverview').innerText();
    assert.match(summaryText, /Payback period/i, 'Quick Quotation Summary shows Payback period KPI card');
    assert.match(summaryText, /\d+\.\d\s*yrs/i, 'Quick Quotation Summary shows computed payback years');
    assert.match(summaryText, /Estimated payback period/i, 'Price breakdown includes Estimated payback period row');
    await page.keyboard.press('Escape');

    /* Step 3: Click "Edit in Studio" on Baner Tech Park — MUST load 15 kWp & Adani Solar on FIRST OPEN with ZERO reload! */
    await page.click(`#propTableBody .row-actions [data-act="open"][data-id="${seededId}"]`);
    await page.waitForURL('**/quotation.html?cloud=*');
    await page.waitForFunction(() => document.querySelector('#custName')?.value === 'Baner Tech Park', null, { timeout: 10000 });
    const firstOpenState = await page.evaluate(() => ({
      custName: document.querySelector('#custName').value,
      capacityInput: document.querySelector('#capacity').value,
      metricCap: document.querySelector('[data-metric="capacity"]').textContent.trim(),
      metricPayback: document.querySelector('[data-metric="payback"]').textContent.trim(),
      coverCust: document.querySelector('#v_coverCustName').textContent.trim(),
      coverCap: document.querySelector('#v_coverCapacity').textContent.trim(),
      proposalSel: document.querySelector('#proposalSelect')?.selectedOptions?.[0]?.textContent || '',
      driveLink: document.querySelector('#studioDriveFolderLink')?.getAttribute('href') || ''
    }));
    assert.equal(firstOpenState.custName, 'Baner Tech Park');
    assert.equal(firstOpenState.capacityInput, '15');
    assert.equal(firstOpenState.metricCap, '15 kWp', 'Left panel LIVE QUOTATION synced on FIRST OPEN without reload');
    assert.match(firstOpenState.metricPayback, /^\d+\.\d yrs$/, 'Payback synced on FIRST OPEN');
    assert.equal(firstOpenState.coverCust, 'Baner Tech Park', 'A4 Cover customer synced on FIRST OPEN without reload');
    assert.equal(firstOpenState.coverCap, '15 kWp', 'A4 Cover capacity synced on FIRST OPEN without reload');
    assert.ok(firstOpenState.proposalSel.includes('Baner Tech Park'), 'Proposal dropdown synced on FIRST OPEN');
    assert.equal(firstOpenState.driveLink, 'https://drive.google.com/drive/folders/18_whN5mLdMVXkxyA03WHxXQBACVn2006?usp=sharing');

    /* Step 4: Return to Dashboard and click "+ New quotation" — MUST open clean blank quotation on FIRST OPEN (never STALE OLD CUSTOMER or Baner Tech Park!) */
    await page.goto(`${baseUrl}/dashboard.html?panel=proposals`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#btnNewProposal:not([disabled])');
    await page.click('#btnNewProposal');
    await page.waitForURL('**/quotation.html?cloud=*');
    await page.waitForFunction(() => document.querySelector('#cloudChip')?.dataset.state === 'on', null, { timeout: 10000 });
    const newBlankState = await page.evaluate(() => ({
      custName: document.querySelector('#custName').value,
      capacityInput: document.querySelector('#capacity').value,
      metricCap: document.querySelector('[data-metric="capacity"]').textContent.trim()
    }));
    assert.equal(newBlankState.custName, '', 'New quotation starts with blank customer name (zero stale data)');
    assert.equal(newBlankState.capacityInput, '7', 'New quotation starts with clean 7 kWp default (not 88 or 15)');
    assert.equal(newBlankState.metricCap, '7 kWp', 'LIVE QUOTATION matches clean 7 kWp default on first open');

    /* Step 4b: Verify 0px layout shift on left Studio panel (.form-panel, #studioCloudBar, #quoteForm, #custName) */
    const shiftSamples = await page.evaluate(async () => {
      const readBox = () => {
        const fp = document.querySelector('.form-panel');
        const cb = document.getElementById('studioCloudBar');
        const qf = document.getElementById('quoteForm');
        const cn = document.getElementById('custName');
        return {
          fpW: Math.round(fp.getBoundingClientRect().width),
          cbH: Math.round(cb.getBoundingClientRect().height),
          qfTop: Math.round(qf.getBoundingClientRect().top),
          cnTop: Math.round(cn.getBoundingClientRect().top)
        };
      };
      const first = readBox();
      await new Promise((r) => setTimeout(r, 700));
      const second = readBox();
      return { first, second };
    });
    assert.equal(shiftSamples.first.fpW, 438, 'Desktop Studio panel width locked at 438px');
    assert.equal(shiftSamples.first.cbH, 36, 'Studio cloud bar locked at single-row 36px height');
    assert.deepEqual(shiftSamples.second, shiftSamples.first, 'Zero left-panel layout shift across async hydration');

    /* Step 5: Return to Dashboard -> Quotations -> 3-dots menu -> click "Download quotation" on Baner Tech Park! */
    await page.goto(`${baseUrl}/dashboard.html?panel=proposals`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#propTableBody tr');
    const dlSelector = `#propTableBody [data-act="dl"][data-id="${seededId}"]`;
    await page.locator(dlSelector).evaluate((el) => { el.closest('details').open = true; });
    const downloadPromise = page.waitForEvent('download', { timeout: 45000 });
    await page.click(dlSelector);
    const download = await downloadPromise;
    const suggested = download.suggestedFilename();
    assert.match(suggested, /^Baner Tech Park_Baner Pune_15kW_\d{2}-\d{2}-\d{4}\.pdf$/, 'Downloaded PDF uses exact <Customer>_<Location>_<Capacity>kW_<DD-MM-YYYY>.pdf filename: ' + suggested);

    /* Wait for Drive sync completion postMessage & check server syncedCount === 1 (zero duplicates) */
    await page.waitForFunction(async () => {
      const r = await window.PlatformAPI.proposalsDriveConfig();
      return r && r.syncedCount === 1;
    }, null, { timeout: 15000 });

    /* Trigger Download quotation a SECOND time on the same quotation -> syncedCount MUST stay 1 (no duplicate!) */
    await page.waitForTimeout(1600);
    await page.locator(dlSelector).evaluate((el) => { el.closest('details').open = true; });
    const downloadPromise2 = page.waitForEvent('download', { timeout: 45000 });
    await page.click(dlSelector);
    await downloadPromise2;
    await page.waitForTimeout(800);
    const driveCfgAfter2 = await page.evaluate(() => window.PlatformAPI.proposalsDriveConfig());
    assert.equal(driveCfgAfter2.syncedCount, 1, 'Second download updates in place with ZERO duplicate Drive entries');

    assert.deepEqual(pageErrors, [], 'Zero uncaught browser page errors');
  } finally {
    if (browser) await browser.close();
    srv.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
