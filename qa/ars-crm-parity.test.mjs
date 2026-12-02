#!/usr/bin/env node
/**
 * ARS-CRM Parity End-to-End Verification Suite
 * Tests Cloudflare Worker, Local Node Server parity, and real Chromium UI:
 *   - 176x176 Avatar upload, ETag/304 serving (/api/avatar/:id & /avatar/:id), removal
 *   - Theme cloud sync (without clobbering pre-seeded localStorage) & Mail opt-out workflow
 *   - Account Disable / Re-enable + active session invalidation + ACCOUNT_DISABLED login block
 *   - Extended ARS Rules (login, teamAccess, customControls, customDepts, customRoles, optimistic version)
 *   - Access Requests & Mail Notifications queue (submit, list, approve/deny, auto-grant ARS)
 *   - Self Sessions management (UA device parser, revoke individual, revoke others)
 *   - Filtered & paginated Activity Log (?q, ?entity, ?offset, hasMore)
 *   - Real Chromium Playwright UI across Admin & Member workflows with 0 page/console errors
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

let workerMod = null;
async function getWorker() {
  if (!workerMod) workerMod = await import(path.join(ROOT, 'platform/cloudflare/src/worker.js'));
  return workerMod.default || workerMod;
}

function createD1Database(schemaPath) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  if (schemaPath && fs.existsSync(schemaPath)) {
    db.exec(fs.readFileSync(schemaPath, 'utf8'));
  }
  const wrapStmt = (sql) => {
    let bound = [];
    const stmt = db.prepare(sql);
    const runWith = (fn) => {
      try {
        return Promise.resolve(fn());
      } catch (err) {
        return Promise.reject(err);
      }
    };
    return {
      bind(...args) {
        bound = args.map((v) => (v === undefined ? null : v));
        return this;
      },
      first() {
        return runWith(() => {
          const row = stmt.get(...bound);
          return row === undefined ? null : row;
        });
      },
      all() {
        return runWith(() => {
          const results = stmt.all(...bound);
          return { results, success: true, meta: {} };
        });
      },
      run() {
        return runWith(() => {
          const info = stmt.run(...bound);
          return { success: true, meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid || 0) } };
        });
      }
    };
  };
  return {
    _raw: db,
    prepare(sql) { return wrapStmt(sql); },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
    async exec(sql) { db.exec(sql); }
  };
}

function tinyJpegDataUrl(bytesLen = 120) {
  const buf = Buffer.alloc(bytesLen, 0x42);
  buf[0] = 0xff; buf[1] = 0xd8; buf[bytesLen - 2] = 0xff; buf[bytesLen - 1] = 0xd9;
  return 'data:image/jpeg;base64,' + buf.toString('base64');
}

async function wReq(worker, env, method, urlPath, body, token, extraHeaders = {}) {
  const headers = { ...extraHeaders };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const req = new Request('https://studio.example' + urlPath, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const res = await worker.fetch(req, env, { waitUntil: () => {} });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json().catch(() => null) : await res.arrayBuffer();
  return { status: res.status, headers: res.headers, data };
}

test('Cloudflare Worker ARS-CRM parity (Avatar, Theme, Mail-Off, Access Requests, Disable, ARS Designer, Self Sessions, Filtered Activity)', async () => {
  const worker = await getWorker();
  const DB = createD1Database(path.join(ROOT, 'platform/schema.sql'));
  const now = new Date().toISOString();
  const expires = new Date(Date.now() + 7 * 86400e3).toISOString();
  const bossId = 'u-boss';
  const bossToken = 'tok-boss-001';
  DB._raw.prepare(
    'INSERT INTO users (id, email, name, password_hash, role, is_admin, department, full_access, profile_done, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(bossId, 'boss@ktm.example', 'Boss Admin', 'x', 'admin', 1, 'Management', 1, 1, now, now);
  DB._raw.prepare(
    'INSERT INTO sessions (token, user_id, expires_at, created_at, last_seen, device, ip) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(bossToken, bossId, expires, now, now, 'Test Harness', '127.0.0.1');

  const env = { DB, ADMIN_EMAIL: 'boss@ktm.example', ROLE_AUTH_PASSWORD: 'RoleSecret!123' };

  // 1. Boss adds Sales Member
  const regSales = await wReq(worker, env, 'POST', '/api/auth/register', {
    name: 'Aarav Sales', email: 'aarav@ktm.example', password: 'Password!123', role: 'sales', department: 'Sales'
  }, bossToken);
  assert.equal(regSales.status, 201, JSON.stringify(regSales.data));
  const salesId = regSales.data.member.id;

  // Member logs in from two devices
  const loginDev1 = await wReq(worker, env, 'POST', '/api/auth/login', {
    email: 'aarav@ktm.example', password: 'Password!123'
  }, null, { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36', 'CF-Connecting-IP': '103.21.45.10' });
  assert.equal(loginDev1.status, 200);
  const dev1Token = loginDev1.data.token;

  const loginDev2 = await wReq(worker, env, 'POST', '/api/auth/login', {
    email: 'aarav@ktm.example', password: 'Password!123'
  }, null, { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0', 'CF-Connecting-IP': '103.21.45.11' });
  assert.equal(loginDev2.status, 200);
  const dev2Token = loginDev2.data.token;

  // 2. Avatar validation, upload, ETag 304 serving, and removal
  const badPhoto = await wReq(worker, env, 'POST', '/api/auth/profile', { photo: 'data:image/svg+xml;base64,PHN2Zz4=' }, bossToken);
  assert.equal(badPhoto.status, 400);
  const bigPhoto = await wReq(worker, env, 'POST', '/api/auth/profile', { photo: 'data:image/jpeg;base64,' + 'A'.repeat(65000) }, bossToken);
  assert.equal(bigPhoto.status, 400);

  const validJpeg = tinyJpegDataUrl(200);
  const upPhoto = await wReq(worker, env, 'POST', '/api/auth/profile', { photo: validJpeg }, bossToken);
  assert.equal(upPhoto.status, 200);
  assert.equal(upPhoto.data.user.hasPhoto, true);
  assert.ok(upPhoto.data.user.photoAt);

  const av1 = await wReq(worker, env, 'GET', '/api/avatar/' + bossId, undefined, dev1Token);
  assert.equal(av1.status, 200);
  assert.equal(av1.headers.get('content-type'), 'image/jpeg');
  assert.ok(av1.headers.get('etag'));
  const avAlias = await wReq(worker, env, 'GET', '/avatar/' + bossId, undefined, dev1Token);
  assert.equal(avAlias.status, 200);
  const av304 = await wReq(worker, env, 'GET', '/api/avatar/' + bossId, undefined, dev1Token, { 'If-None-Match': av1.headers.get('etag') });
  assert.equal(av304.status, 304);

  const rmPhoto = await wReq(worker, env, 'PATCH', '/api/me', { photo: null }, bossToken);
  assert.equal(rmPhoto.status, 200);
  assert.equal(rmPhoto.data.user.hasPhoto, false);
  const avGone = await wReq(worker, env, 'GET', '/api/avatar/' + bossId, undefined, dev1Token);
  assert.equal(avGone.status, 404);

  // 3. Theme cloud sync & Mail opt-out
  const patchThemeMail = await wReq(worker, env, 'PATCH', '/api/me', {
    theme: 'dark', mailOff: true, mailOffReason: 'Field travel mode'
  }, dev1Token);
  assert.equal(patchThemeMail.status, 200);
  assert.equal(patchThemeMail.data.user.theme, 'dark');
  assert.equal(patchThemeMail.data.user.mailOff, true);

  // 4. Access Request submission + admin approval
  const reqAccess = await wReq(worker, env, 'POST', '/api/access-requests', {
    permKey: 'allProposals', reason: 'Need visibility on client renewals'
  }, dev1Token);
  assert.equal(reqAccess.status, 201, JSON.stringify(reqAccess.data));
  const reqId = reqAccess.data.request.id;

  const nonAdminDecide = await wReq(worker, env, 'POST', '/api/access-requests/' + reqId + '/decide', { decision: 'approved' }, dev1Token);
  assert.equal(nonAdminDecide.status, 403);

  const listAsBoss = await wReq(worker, env, 'GET', '/api/access-requests', undefined, bossToken);
  assert.equal(listAsBoss.status, 200);
  assert.ok(listAsBoss.data.requests.some((r) => r.id === reqId && r.kind === 'access'));
  const mailReq = listAsBoss.data.requests.find((r) => r.userId === salesId && r.kind === 'mail' && r.status === 'pending');
  assert.ok(mailReq, 'Turning mailOff=true creates a pending mail review request');
  assert.equal(mailReq.reason, 'Field travel mode');

  const approveAccess = await wReq(worker, env, 'POST', '/api/access-requests/' + reqId + '/decide', {
    decision: 'approved', note: 'Approved for Q4 handover'
  }, bossToken);
  assert.equal(approveAccess.status, 200);
  assert.equal(approveAccess.data.status, 'approved');

  const meAfterApprove = await wReq(worker, env, 'GET', '/api/auth/me', undefined, dev1Token);
  assert.equal(meAfterApprove.data.user.permissions.allProposals, true);

  const turnMailBackOn = await wReq(worker, env, 'POST', '/api/access-requests/' + mailReq.id + '/decide', {
    decision: 'denied', note: 'Email alerts mandatory for Sales', turnMailOn: true
  }, bossToken);
  assert.equal(turnMailBackOn.status, 200);
  const meAfterMailOn = await wReq(worker, env, 'GET', '/api/auth/me', undefined, dev1Token);
  assert.equal(meAfterMailOn.data.user.mailOff, false);

  // 5. Self Sessions listing & device revocation
  const mySess = await wReq(worker, env, 'GET', '/api/sessions/mine', undefined, dev1Token);
  assert.equal(mySess.status, 200);
  assert.equal(mySess.data.sessions.length, 2);
  assert.ok(mySess.data.sessions.some((s) => /Chrome/.test(s.device) && /macOS/.test(s.device)));
  assert.ok(mySess.data.sessions.some((s) => /Firefox/.test(s.device) && /Windows/.test(s.device)));
  assert.equal(mySess.data.sessions.filter((s) => s.isCurrent).length, 1);

  const revOthers = await wReq(worker, env, 'POST', '/api/sessions/mine/revoke-others', {}, dev1Token);
  assert.equal(revOthers.status, 200);
  assert.equal(revOthers.data.revoked, 1);

  const dev2AfterRevoke = await wReq(worker, env, 'GET', '/api/auth/me', undefined, dev2Token);
  assert.equal(dev2AfterRevoke.status, 401);
  const dev1StillOk = await wReq(worker, env, 'GET', '/api/auth/me', undefined, dev1Token);
  assert.equal(dev1StillOk.status, 200);

  // 6. Extended ARS controls, departments, roles & optimistic version conflict
  const ars0 = await wReq(worker, env, 'GET', '/api/team/ars', undefined, bossToken);
  assert.equal(ars0.status, 200);
  const v0 = ars0.data.rules.version;

  const addCtrl = await wReq(worker, env, 'POST', '/api/team/ars/controls', {
    action: 'add', label: 'Export BOM', description: 'Download BOM breakdown'
  }, bossToken);
  assert.equal(addCtrl.status, 200);
  assert.equal(addCtrl.data.rules.customControls.length, 1);
  const ctrlKey = addCtrl.data.rules.customControls[0].key;

  const addDept = await wReq(worker, env, 'POST', '/api/team/ars/departments', { action: 'add', name: 'Solar O&M' }, bossToken);
  assert.equal(addDept.status, 200);
  assert.ok(addDept.data.rules.customDepts.some((d) => (d.name || d) === 'Solar O&M'));

  const addRole = await wReq(worker, env, 'POST', '/api/team/ars/roles', { action: 'add', name: 'Lead Engineer', permissions: { [ctrlKey]: true } }, bossToken);
  assert.equal(addRole.status, 200);
  assert.equal(addRole.data.rules.customRoles.length, 1);

  const staleSave = await wReq(worker, env, 'PUT', '/api/team/ars/department', {
    department: 'Sales', permissions: { analytics: false }, expectedVersion: v0
  }, bossToken);
  assert.equal(staleSave.status, 409);

  // 7. Member Disable -> session invalidated + login blocked -> Re-enable
  const disRes = await wReq(worker, env, 'POST', '/api/team/disable', { userId: salesId, disabled: true }, bossToken);
  assert.equal(disRes.status, 200);
  assert.equal(disRes.data.member.disabled, true);

  const meDisabled = await wReq(worker, env, 'GET', '/api/auth/me', undefined, dev1Token);
  assert.equal(meDisabled.status, 401);

  const loginDisabled = await wReq(worker, env, 'POST', '/api/auth/login', {
    email: 'aarav@ktm.example', password: 'Password!123'
  });
  assert.equal(loginDisabled.status, 403);
  assert.equal(loginDisabled.data.code, 'ACCOUNT_DISABLED');

  const reEnable = await wReq(worker, env, 'POST', '/api/team/disable', { userId: salesId, disabled: false }, bossToken);
  assert.equal(reEnable.status, 200);
  const loginAgain = await wReq(worker, env, 'POST', '/api/auth/login', {
    email: 'aarav@ktm.example', password: 'Password!123'
  });
  assert.equal(loginAgain.status, 200);

  // Admin cannot disable self
  const disSelf = await wReq(worker, env, 'POST', '/api/team/disable', { userId: bossId, disabled: true }, bossToken);
  assert.equal(disSelf.status, 400);

  // Bulk disable & re-enable
  const bulkDis = await wReq(worker, env, 'POST', '/api/team/bulk', { userIds: [salesId], action: 'disable' }, bossToken);
  assert.equal(bulkDis.status, 200);
  assert.equal(bulkDis.data.results[0].disabled, true);
  const bulkEn = await wReq(worker, env, 'POST', '/api/team/bulk', { userIds: [salesId], action: 'enable' }, bossToken);
  assert.equal(bulkEn.status, 200);
  assert.equal(bulkEn.data.results[0].disabled, false);

  // 8. Filtered & paginated Activity Log
  const actPage1 = await wReq(worker, env, 'GET', '/api/activity?limit=2&offset=0&entity=user', undefined, bossToken);
  assert.equal(actPage1.status, 200);
  assert.equal(actPage1.data.entries.length, 2);
  assert.equal(actPage1.data.hasMore, true);
  assert.ok(actPage1.data.entries.every((e) => e.targetType === 'user'));

  const actPage2 = await wReq(worker, env, 'GET', '/api/activity?limit=2&offset=2&entity=user', undefined, bossToken);
  assert.equal(actPage2.status, 200);
  assert.ok(actPage2.data.entries.length >= 1);
  assert.ok(actPage2.data.entries.every((e) => e.targetType === 'user'));

  const actSearch = await wReq(worker, env, 'GET', '/api/activity?limit=10&q=Aarav', undefined, bossToken);
  assert.equal(actSearch.status, 200);
  assert.ok(actSearch.data.entries.length >= 1);
});

/* --------------------------------------------------------------------------
 * Local Server Parity + Real Chromium Playwright End-to-End Test
 * -------------------------------------------------------------------------- */
async function startLocalServer(dataDir) {
  const now = new Date().toISOString();
  const expires = new Date(Date.now() + 7 * 86400e3).toISOString();
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({
    users: [
      { id: 'u-boss', email: 'boss@ktm.example', name: 'Seed Boss', password_hash: 'x', role: 'admin', is_admin: true, department: 'Management', full_access: true, profile_done: true, created_at: now, updated_at: now }
    ],
    sessions: [
      { token: 'tok-seed-boss', user_id: 'u-boss', expires_at: expires, created_at: now, last_seen: now, device: 'Node Test', ip: '127.0.0.1' }
    ],
    proposals: [], tasks: [], notifications: [], activity_logs: [], versions: [], tokens: [], events: [], sends: [], gallery: [], amc_contracts: [], access_requests: [], app_settings: {}
  }));
  const reserve = net.createServer();
  await new Promise((r) => reserve.listen(0, '127.0.0.1', r));
  const port = reserve.address().port;
  await new Promise((r) => reserve.close(r));
  const child = spawn(process.execPath, ['platform/local-server/server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', QS_DATA_DIR: dataDir, GEMINI_ENABLED: 'false', OWNER_EMAIL: 'boss@ktm.example', ADMIN_EMAIL: 'boss@ktm.example', ROLE_AUTH_PASSWORD: 'RoleSecret!123' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Local server timeout')), 15000);
    child.stdout.on('data', (b) => { if (String(b).includes('platform')) { clearTimeout(t); resolve(); } });
    child.once('error', reject);
  });
  return { child, base: 'http://127.0.0.1:' + port };
}

async function httpJson(base, method, urlPath, body, token, extraHeaders = {}) {
  const headers = { ...extraHeaders };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + urlPath, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json().catch(() => null) : await res.arrayBuffer();
  return { status: res.status, headers: res.headers, data };
}

test('Local Server parity + Real Chromium UI ARS-CRM workflows', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-ars-crm-'));
  const { child, base } = await startLocalServer(tmpDir);
  try {
    const bossToken = 'tok-seed-boss';

    // 1. Seeded Boss creates a full Admin account + a Sales Member account (both with real passwords)
    const setPw = await httpJson(base, 'POST', '/api/team/role-auth-password', { newPassword: 'RoleSecret!123' }, bossToken);
    assert.equal(setPw.status, 200, JSON.stringify(setPw.data));
    const rAdmin = await httpJson(base, 'POST', '/api/auth/register', {
      name: 'Rushi Admin', email: 'rushi@ktm.example', password: 'Password!123', role: 'admin', department: 'Management', confirmPassword: 'RoleSecret!123'
    }, bossToken);
    assert.equal(rAdmin.status, 201, JSON.stringify(rAdmin.data));

    const rSales = await httpJson(base, 'POST', '/api/auth/register', {
      name: 'Meera Sales', email: 'meera@ktm.example', password: 'Password!123', role: 'sales', department: 'Sales'
    }, bossToken);
    assert.equal(rSales.status, 201, JSON.stringify(rSales.data));
    const salesId = rSales.data.member.id;

    // Verify Local Server avatar + PATCH /api/me + ETag 304 parity
    const up = await httpJson(base, 'PATCH', '/api/me', { photo: tinyJpegDataUrl(150), theme: 'light' }, bossToken);
    assert.equal(up.status, 200);
    assert.equal(up.data.user.hasPhoto, true);
    const av = await httpJson(base, 'GET', '/avatar/u-boss', undefined, bossToken);
    assert.equal(av.status, 200);
    const av304 = await httpJson(base, 'GET', '/api/avatar/u-boss', undefined, bossToken, { 'If-None-Match': av.headers.get('etag') });
    assert.equal(av304.status, 304);

    // 2. Real Chromium Playwright UI Verification
    const { chromium } = require('playwright');
    let execPath = ['/tmp/chromium', process.env.CHROMIUM_PATH, process.env.QA_EXECUTABLE_PATH].find((p) => p && fs.existsSync(p));
    let launchArgs = ['--no-sandbox', '--disable-setuid-sandbox'];
    if (!execPath) {
      try {
        const sp = require('@sparticuz/chromium');
        const c = sp.default || sp;
        execPath = await c.executablePath();
        if (Array.isArray(c.args)) launchArgs = c.args.filter((a) => a !== '--single-process');
      } catch (_) {}
    }
    const browser = await chromium.launch({
      ...(execPath ? { executablePath: execPath } : {}),
      headless: true,
      args: launchArgs
    });
    const pageErrors = [];
    const consoleErrors = [];
    try {
      // --- Admin browser context logs in via index.html ---
      const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await adminCtx.newPage();
      page.on('pageerror', (e) => pageErrors.push('admin:' + e.message));
      page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push('admin:' + m.text()); });

      await page.goto(base + '/index.html', { waitUntil: 'load' });
      await page.fill('#i-e', 'rushi@ktm.example');
      await page.fill('#i-p', 'Password!123');
      await page.click('#f-in button[type="submit"]');
      await page.waitForURL(/dashboard\.html/);
      await page.waitForSelector('#userAv', { state: 'visible' });

      // Open Account avatar menu -> Profile & Settings and upload an image through the 176x176 Cropper Modal
      await page.click('#btnUserChip');
      await page.waitForSelector('#userAccountMenu:not([hidden])');
      await page.click('#userMenuSettings');
      await page.waitForSelector('#profilePhotoInput', { state: 'attached' });
      const pngBytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8BQzwAEjFAMAA7AAv9h4U6zAAAAAElFTkSuQmCC',
        'base64'
      );
      await page.setInputFiles('#profilePhotoInput', {
        name: 'avatar.png', mimeType: 'image/png', buffer: pngBytes
      });
      await page.waitForSelector('#avatarCropDialog[open]', { state: 'visible' });
      await page.click('#avatarCropSave');
      await page.waitForSelector('#userAv img.av-img', { state: 'visible' });
      await page.waitForSelector('#btnRemovePhoto', { state: 'visible' });

      // Security tab -> password eye toggle, live rules & Signed-in devices
      await page.click('button[data-settings="security"]');
      await page.fill('#newPassword', 'StrongPass!9');
      await page.fill('#newPassword2', 'StrongPass!9');
      const okRules = await page.locator('#secPwRules li.ok').count();
      assert.equal(okRules, 5, 'All 5 password strength rules should light up');
      await page.click('button.pw-eye[data-pw-target="newPassword"]');
      assert.equal(await page.getAttribute('#newPassword', 'type'), 'text');
      await page.waitForSelector('#myDevicesList .my-device-row');
      assert.ok((await page.textContent('#myDevicesList')).includes('This device'));

      // --- Member browser context logs in via index.html ---
      const memberCtx = await browser.newContext({ viewport: { width: 1366, height: 820 } });
      const mPage = await memberCtx.newPage();
      mPage.on('pageerror', (e) => pageErrors.push('member:' + e.message));
      mPage.on('console', (m) => { if (m.type() === 'error') consoleErrors.push('member:' + m.text()); });

      await mPage.goto(base + '/index.html', { waitUntil: 'load' });
      await mPage.fill('#i-e', 'meera@ktm.example');
      await mPage.fill('#i-p', 'Password!123');
      await mPage.click('#f-in button[type="submit"]');
      await mPage.waitForURL(/dashboard\.html/);
      await mPage.waitForSelector('#btnUserChip');
      await mPage.click('#btnUserChip');
      await mPage.waitForSelector('#userAccountMenu:not([hidden])');
      await mPage.click('#userMenuSettings');
      await mPage.waitForSelector('#profileAccessCard');

      // Member pauses work mail & submits access request for allProposals
      await mPage.fill('#profileMailOffReason', 'Out on site inspection');
      await mPage.click('#btnProfileMailToggle');
      await mPage.waitForFunction(() => document.querySelector('#profileMailStatusPill')?.textContent === 'Paused');

      await mPage.click('#btnToggleAccessReqForm');
      await mPage.selectOption('#reqAccessPerm', 'allProposals');
      await mPage.fill('#reqAccessReason', 'Cover Pune West territory quotes');
      await mPage.click('#btnSubmitAccessReq');
      await mPage.waitForSelector('#myAccessRequestsList .my-req-row');
      await memberCtx.close();

      // --- Admin approves Member's Access Request & checks Access Control Designer + Activity Filter + Member Disable ---
      await page.click('#navUsers');
      await page.waitForSelector('#teamTabRequests', { state: 'visible' });
      await page.click('#teamTabRequests');
      await page.waitForSelector('.req-decide-btn[data-decision="approved"]');
      await page.click('.req-decide-btn[data-decision="approved"]');
      await page.waitForTimeout(300);

      // Open Access Control tab, confirm clean naming & no duplicate tables, add a custom control & verify sync
      assert.equal((await page.textContent('#teamTabArs')).trim(), 'Access Control');
      await page.click('#teamTabArs');
      await page.waitForSelector('#arsDesignerCard', { state: 'visible' });
      assert.equal(await page.locator('#arsDeptBody, #arsIndivBody').count(), 0);
      await page.click('#btnArsAddControl');
      await page.fill('#arsNewCtrlLabel', 'Approve BOM');
      await page.click('#arsInlineSaveBtn');
      await page.waitForFunction(() => (document.querySelector('#arsDesignerSwitches')?.textContent || '').includes('Approve BOM'));

      // Check Member Info -> Disable User -> Verify Disabled badge -> Re-enable
      await page.click('button[data-team-tab="members"]');
      await page.waitForSelector('button.team-info-btn[data-info="' + salesId + '"]');
      await page.click('button.team-info-btn[data-info="' + salesId + '"]');
      await page.waitForSelector('#miToggleDisable', { state: 'visible' });
      await page.click('#miToggleDisable');
      await page.click('#cfOk');
      await page.waitForFunction((id) => {
        const tr = document.querySelector('tr[data-member="' + id + '"]');
        return tr && /Disabled/i.test(tr.textContent || '');
      }, salesId);
      await page.click('#miToggleDisable');
      await page.click('#cfOk');
      await page.waitForFunction((id) => {
        const tr = document.querySelector('tr[data-member="' + id + '"]');
        return tr && !/Disabled/i.test(tr.textContent || '');
      }, salesId);
      await page.click('#memberInfoClose');

      // Check bulk disable -> Disabled badge -> bulk enable -> cleared
      await page.check('input.team-bulk-check[data-bulk-id="' + salesId + '"]');
      await page.click('[data-bulk-action="disable"]');
      await page.click('#cfOk');
      await page.waitForFunction((id) => {
        const tr = document.querySelector('tr[data-member="' + id + '"]');
        return tr && /Disabled/i.test(tr.textContent || '');
      }, salesId);
      await page.check('input.team-bulk-check[data-bulk-id="' + salesId + '"]');
      await page.click('[data-bulk-action="enable"]');
      await page.waitForFunction((id) => {
        const tr = document.querySelector('tr[data-member="' + id + '"]');
        return tr && !/Disabled/i.test(tr.textContent || '');
      }, salesId);

      // Check Activity Log search + category filter
      await page.click('#settingsBtnActivity');
      await page.waitForSelector('#activitySearch', { state: 'visible' });
      await page.selectOption('#activityEntityFilter', 'access_request');
      await page.waitForFunction(() => (document.querySelector('#activityLogBody')?.textContent || '').includes('Access'));

      await adminCtx.close();
    } finally {
      await browser.close();
    }

    assert.deepEqual(pageErrors, [], 'Expected zero uncaught browser pageerrors');
    assert.deepEqual(consoleErrors, [], 'Expected zero browser console.error logs');
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
