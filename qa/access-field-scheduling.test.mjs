/* ==========================================================================
   Access Control Designer + Field App RBAC, Multi-Member Visibility & Timelines
   Covers:
     1) Custom Departments (+ Custom...), Custom Roles (+ Custom... + PUT /ars/role
        + customRole:<id> assignment), and Custom Access Cards with live API/UI
        gate enforcement & clean removal.
     2) Field App (app.ktmenergyexperts.co.in) surface gate (X-KTM-Surface: field):
        fieldAppLogin (403 FIELD_APP_DISABLED), fieldScheduleSelf (self-only),
        fieldAssignOthers (team/selected/everyone), and fieldViewAll.
     3) Multi-member & Everyone task visibility (assigned | selected | everyone)
        enforced across GET /api/amc and POST /api/amc/work in both Worker & Local.
     4) Task timeline durationDays & dueDate (Complete By / Last Date) synced with
        plannedDate and used for active window & overdue detection.
     5) Real Headless Chromium UI verification of Dashboard Access Control + AMC
        Scheduling Dialog AND KTM Field App (+ Schedule sheet & 403 gate).
   ========================================================================== */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import worker from '../platform/cloudflare/src/worker.js';
import fieldWorker from '../platform/field-app/src/worker.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);

function makeD1(sqlite) {
  return {
    prepare(sql) {
      let params = [];
      const stmt = {
        bind(...args) { params = args; return stmt; },
        async first(col) {
          const row = sqlite.prepare(sql).get(...params) || null;
          if (!row) return null;
          return col ? row[col] : row;
        },
        async all() {
          const results = sqlite.prepare(sql).all(...params);
          return { results };
        },
        async run() {
          const info = sqlite.prepare(sql).run(...params);
          return { success: true, meta: { changes: info.changes, last_row_id: info.lastInsertRowid } };
        }
      };
      return stmt;
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    }
  };
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function addDaysIso(iso, days) {
  const ms = Date.parse(iso + 'T00:00:00Z');
  return new Date(ms + days * 86400000).toISOString().slice(0, 10);
}

function todayIsoOffset(days) {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
}

test('Cloudflare Worker + Field App Proxy: Custom Depts/Roles/Cards, Field App RBAC, Multi-Member Visibility & Timelines', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(fs.readFileSync(path.join(ROOT, 'platform/schema.sql'), 'utf8'));
  const DB = makeD1(sqlite);
  const env = { DB, ADMIN_EMAIL: 'admin@ktm.test' };
  const now = new Date().toISOString();
  const expires = new Date(Date.now() + 86400000).toISOString();

  const users = [
    ['u-admin', 'admin@ktm.test', 'Admin Boss', 'admin', 1, 'Management'],
    ['u-eng-a', 'enga@ktm.test', 'Rohan Engineer', 'site_engineer', 0, 'Site Engineer'],
    ['u-eng-b', 'engb@ktm.test', 'Amit Technician', 'site_engineer', 0, 'Site Engineer'],
    ['u-eng-c', 'engc@ktm.test', 'Vikram Helper', 'site_engineer', 0, 'Site Engineer'],
    ['u-sales', 'sales@ktm.test', 'Neha Sales', 'sales', 0, 'Sales']
  ];
  for (const [id, email, name, role, isAdmin, dept] of users) {
    sqlite.prepare(
      `INSERT INTO users (id, email, name, password_hash, role, is_admin, department, full_access, profile_done, created_at, updated_at)
       VALUES (?, ?, ?, 'x', ?, ?, ?, ?, 1, ?, ?)`
    ).run(id, email, name, role, isAdmin, dept, isAdmin, now, now);
    sqlite.prepare(
      `INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`
    ).run('tok-' + id, id, now, expires);
  }

  const callStudio = async (method, urlPath, token, body, extraHeaders) => {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, extraHeaders || {});
    if (token) headers.Authorization = 'Bearer ' + token;
    const req = new Request('https://studio.ktm.test' + urlPath, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const res = await worker.fetch(req, env, { waitUntil() {} });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  };

  const callFieldProxy = async (method, urlPath, token, body) => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (destUrl, init) => {
      const forwardedReq = new Request(destUrl, init);
      return worker.fetch(forwardedReq, env, { waitUntil() {} });
    };
    try {
      const headers = { 'Content-Type': 'application/json', Origin: 'https://app.ktm.test' };
      if (token) headers.Authorization = 'Bearer ' + token;
      const req = new Request('https://app.ktm.test' + urlPath, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
      const res = await fieldWorker.fetch(req, { CORE_ORIGIN: 'https://studio.ktm.test' });
      const data = await res.json().catch(() => ({}));
      return { status: res.status, data };
    } finally {
      globalThis.fetch = realFetch;
    }
  };

  // 1) Custom Department + Custom Role + Custom Access Card (Gate Enforcement + Delete)
  let r = await callStudio('POST', '/api/team/ars/departments', 'tok-u-admin', { action: 'add', name: 'Solar O&M' });
  assert.equal(r.status, 200);
  assert.ok(r.data.customDepts.some((d) => d.name === 'Solar O&M'));

  r = await callStudio('POST', '/api/team/ars/roles', 'tok-u-admin', {
    action: 'add',
    name: 'AMC Field Lead',
    baseRole: 'site_engineer',
    permissions: {
      fieldAppLogin: true,
      fieldScheduleSelf: true,
      fieldAssignOthers: true,
      fieldViewAll: true,
      amcWorkRecord: true
    }
  });
  assert.equal(r.status, 200);
  const leadRole = r.data.customRoles.find((cr) => cr.label === 'AMC Field Lead');
  assert.ok(leadRole, 'custom role AMC Field Lead created');

  r = await callStudio('POST', '/api/team/role', 'tok-u-admin', {
    userId: 'u-eng-b',
    role: 'customRole:' + leadRole.id
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.member.role, 'custom');
  assert.equal(r.data.member.roleCustom, 'AMC Field Lead');
  assert.equal(r.data.member.permissions.fieldAssignOthers, true);
  assert.equal(r.data.member.permissions.fieldViewAll, true);

  r = await callStudio('PUT', '/api/team/ars/role', 'tok-u-admin', {
    roleId: leadRole.id,
    permissions: {
      fieldAppLogin: true,
      fieldScheduleSelf: true,
      fieldAssignOthers: false,
      fieldViewAll: true,
      amcWorkRecord: true
    }
  });
  assert.equal(r.status, 200);
  const meEngB = await callStudio('GET', '/api/auth/me', 'tok-u-eng-b');
  assert.equal(meEngB.data.user.permissions.fieldAssignOthers, false);
  assert.equal(meEngB.data.user.permissions.fieldViewAll, true);

  const propRes = await callStudio('POST', '/api/proposals', 'tok-u-sales', {
    title: '50 kWp Rooftop',
    customerName: 'Apex Mills',
    capacity: '50',
    status: 'draft',
    form: { custName: 'Apex Mills', capacity: '50' }
  });
  assert.equal(propRes.status, 201);
  const propId = propRes.data.proposal.id;

  const ctrlAdd = await callStudio('POST', '/api/team/ars/controls', 'tok-u-admin', {
    action: 'add',
    label: 'Delete Quotations Gate',
    description: 'Controls who may permanently delete quotations',
    surface: 'dashboard',
    gate: 'action:proposalDelete',
    defaultEnabled: false
  });
  assert.equal(ctrlAdd.status, 200);
  const ctrlKey = ctrlAdd.data.customControls[0].key;
  assert.equal(ctrlAdd.data.customControls[0].gate, 'action:proposalDelete');

  const blockedDel = await callStudio('DELETE', '/api/proposals/' + propId, 'tok-u-sales');
  assert.equal(blockedDel.status, 403);
  assert.equal(blockedDel.data.code, 'CUSTOM_CONTROL_DENIED');

  await callStudio('PUT', '/api/team/ars/department', 'tok-u-admin', {
    department: 'Sales',
    permissions: { [ctrlKey]: true }
  });
  const allowedDel = await callStudio('DELETE', '/api/proposals/' + propId, 'tok-u-sales');
  assert.equal(allowedDel.status, 200);

  const ctrlDel = await callStudio('POST', '/api/team/ars/controls', 'tok-u-admin', {
    action: 'remove',
    key: ctrlKey
  });
  assert.equal(ctrlDel.status, 200);
  assert.equal(ctrlDel.data.customControls.length, 0);

  // 2) Field App Surface Gate & Self vs Others Scheduling
  await callStudio('PUT', '/api/team/ars/department', 'tok-u-admin', {
    department: 'Sales',
    permissions: { fieldAppLogin: false }
  });
  const salesFieldTry = await callFieldProxy('GET', '/api/amc', 'tok-u-sales');
  assert.equal(salesFieldTry.status, 403);
  assert.equal(salesFieldTry.data.code, 'FIELD_APP_DISABLED');
  const salesDashTry = await callStudio('GET', '/api/amc', 'tok-u-sales');
  assert.equal(salesDashTry.status, 200);

  await callStudio('PUT', '/api/team/ars/individual', 'tok-u-admin', {
    userId: 'u-eng-c',
    permissions: { fieldAppLogin: false, amcWorkRecord: true }
  });
  const engCBlocked = await callFieldProxy('GET', '/api/amc', 'tok-u-eng-c');
  assert.equal(engCBlocked.status, 403);
  assert.equal(engCBlocked.data.code, 'FIELD_APP_DISABLED');

  await callStudio('PUT', '/api/team/ars/individual', 'tok-u-admin', {
    userId: 'u-eng-c',
    reset: true
  });
  const engCOk = await callFieldProxy('GET', '/api/amc', 'tok-u-eng-c');
  assert.equal(engCOk.status, 200);
  const firstSiteId = engCOk.data.contracts[0].id;

  await callStudio('PUT', '/api/team/ars/individual', 'tok-u-admin', {
    userId: 'u-eng-a',
    permissions: { fieldAppLogin: true, amcWorkRecord: true, fieldScheduleSelf: true, fieldAssignOthers: false }
  });

  const selfCannotAssignOther = await callFieldProxy('POST', '/api/amc/tasks', 'tok-u-eng-a', {
    siteId: firstSiteId,
    type: 'Visit',
    plannedDate: todayIsoOffset(0),
    assignedTo: 'u-eng-b',
    visibilityMode: 'everyone'
  });
  assert.equal(selfCannotAssignOther.status, 403);

  const startToday = todayIsoOffset(0);
  const selfTaskRes = await callFieldProxy('POST', '/api/amc/tasks', 'tok-u-eng-a', {
    siteId: firstSiteId,
    type: 'Visit',
    plannedDate: startToday,
    durationDays: 3,
    assignedTo: 'u-eng-a'
  });
  assert.equal(selfTaskRes.status, 201);
  assert.equal(selfTaskRes.data.task.assignedTo, 'u-eng-a');
  assert.equal(selfTaskRes.data.task.durationDays, 3);
  assert.equal(selfTaskRes.data.task.dueDate, addDaysIso(startToday, 2));
  assert.equal(selfTaskRes.data.task.visibilityMode, 'assigned');

  // 3) Multi-Member & Everyone Visibility Enforcement
  const selfTaskId = selfTaskRes.data.task.id;
  const engCList1 = await callFieldProxy('GET', '/api/amc', 'tok-u-eng-c');
  assert.ok(!engCList1.data.tasks.some((t) => t.id === selfTaskId), 'assigned-only task hidden from Engineer C');
  const engCActDenied = await callFieldProxy('POST', '/api/amc/work', 'tok-u-eng-c', {
    taskId: selfTaskId,
    kind: 'start',
    workDate: startToday
  });
  assert.equal(engCActDenied.status, 403);

  await callStudio('PUT', '/api/team/ars/individual', 'tok-u-admin', {
    userId: 'u-eng-a',
    permissions: { fieldAppLogin: true, amcWorkRecord: true, fieldScheduleSelf: true, fieldAssignOthers: true }
  });
  await callStudio('POST', '/api/team/role', 'tok-u-admin', { userId: 'u-eng-b', role: 'site_engineer' });

  const selectedRes = await callFieldProxy('POST', '/api/amc/tasks', 'tok-u-eng-a', {
    siteId: firstSiteId,
    type: 'Visit',
    plannedDate: startToday,
    durationDays: 4,
    assignedTo: 'u-eng-a',
    visibilityMode: 'selected',
    visibleTo: ['u-eng-a', 'u-eng-c']
  });
  assert.equal(selectedRes.status, 201);
  const selectedId = selectedRes.data.task.id;

  const engBList = await callFieldProxy('GET', '/api/amc', 'tok-u-eng-b');
  const engCList2 = await callFieldProxy('GET', '/api/amc', 'tok-u-eng-c');
  assert.ok(!engBList.data.tasks.some((t) => t.id === selectedId), 'unselected Engineer B cannot see selected task');
  assert.ok(engCList2.data.tasks.some((t) => t.id === selectedId), 'selected Engineer C sees selected task');

  const engCStartShared = await callFieldProxy('POST', '/api/amc/work', 'tok-u-eng-c', {
    taskId: selectedId,
    kind: 'start',
    workDate: startToday
  });
  assert.equal(engCStartShared.status, 201);

  const everyoneRes = await callFieldProxy('POST', '/api/amc/tasks', 'tok-u-eng-a', {
    siteId: firstSiteId,
    type: 'Visit',
    plannedDate: startToday,
    dueDate: addDaysIso(startToday, 6),
    assignedTo: 'u-eng-a',
    visibilityMode: 'everyone'
  });
  assert.equal(everyoneRes.status, 201);
  assert.equal(everyoneRes.data.task.durationDays, 7);
  const everyoneId = everyoneRes.data.task.id;

  const engBListAfter = await callFieldProxy('GET', '/api/amc', 'tok-u-eng-b');
  assert.ok(engBListAfter.data.tasks.some((t) => t.id === everyoneId), 'Engineer B sees Everyone task');

  // 4) Timeline Active Window vs Overdue check
  const activeWindowRes = await callStudio('POST', '/api/amc/tasks', 'tok-u-admin', {
    siteId: firstSiteId,
    type: 'Visit',
    plannedDate: todayIsoOffset(-2),
    durationDays: 5,
    assignedTo: 'u-eng-b',
    visibilityMode: 'assigned'
  });
  assert.equal(activeWindowRes.status, 201);
  assert.equal(activeWindowRes.data.task.isOverdue, false);

  const expiredWindowRes = await callStudio('POST', '/api/amc/tasks', 'tok-u-admin', {
    siteId: firstSiteId,
    type: 'Visit',
    plannedDate: todayIsoOffset(-5),
    durationDays: 2,
    assignedTo: 'u-eng-b',
    visibilityMode: 'assigned'
  });
  assert.equal(expiredWindowRes.status, 201);
  assert.equal(expiredWindowRes.data.task.isOverdue, true);
  sqlite.close();
});

test('Local Server Parity + Optional Chromium E2E: Dashboard Access Control/AMC & KTM Field App', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-access-field-local-'));
  const now = new Date().toISOString();
  const expires = new Date(Date.now() + 86400000).toISOString();
  fs.writeFileSync(path.join(tmpDir, 'db.json'), JSON.stringify({
    users: [
      { id: 'u-admin', email: 'admin@local.test', name: 'Local Admin', password_hash: 'x', role: 'admin', is_admin: 1, department: 'Management', full_access: 1, profile_done: 1, created_at: now, updated_at: now },
      { id: 'u-eng1', email: 'eng1@local.test', name: 'Eng One', password_hash: 'x', role: 'site_engineer', is_admin: 0, department: 'Site Engineer', full_access: 0, profile_done: 1, created_at: now, updated_at: now },
      { id: 'u-eng2', email: 'eng2@local.test', name: 'Eng Two', password_hash: 'x', role: 'site_engineer', is_admin: 0, department: 'Site Engineer', full_access: 0, profile_done: 1, created_at: now, updated_at: now },
      { id: 'u-sales', email: 'sales@local.test', name: 'Sales Rep', password_hash: 'x', role: 'sales', is_admin: 0, department: 'Sales', full_access: 0, profile_done: 1, created_at: now, updated_at: now }
    ],
    sessions: [
      { token: 'tok-admin', user_id: 'u-admin', created_at: now, expires_at: expires },
      { token: 'tok-eng1', user_id: 'u-eng1', created_at: now, expires_at: expires },
      { token: 'tok-eng2', user_id: 'u-eng2', created_at: now, expires_at: expires },
      { token: 'tok-sales', user_id: 'u-sales', created_at: now, expires_at: expires }
    ],
    proposals: [], tasks: [], notifications: [], activity_logs: [], versions: [], tokens: [], events: [], sends: [], gallery: [],
    amc_contracts: [], app_settings: {}
  }));

  const port = await getFreePort();
  const proc = spawn(process.execPath, [path.join(ROOT, 'platform/local-server/server.js')], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port),
      HOST: '127.0.0.1',
      QS_DATA_DIR: tmpDir,
      GEMINI_ENABLED: 'false',
      OWNER_EMAIL: '',
      ADMIN_EMAIL: 'admin@local.test'
    }),
    stdio: 'ignore'
  });

  const base = 'http://127.0.0.1:' + port;
  const callLocal = async (method, urlPath, token, body, extraHeaders) => {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, extraHeaders || {});
    if (token) headers.Authorization = 'Bearer ' + token;
    const res = await fetch(base + urlPath, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  };

  let fieldHttp = null;
  let browser = null;
  try {
    for (let i = 0; i < 40; i += 1) {
      try {
        const h = await fetch(base + '/api/health');
        if (h.ok) break;
      } catch (_) {}
      await new Promise((r) => setTimeout(r, 100));
    }

    // Disable Field App access for Sales department -> Sales blocked on Field App surface while Dashboard works
    await callLocal('PUT', '/api/team/ars/department', 'tok-admin', {
      department: 'Sales',
      permissions: { fieldAppLogin: false }
    });
    const salesBlocked = await callLocal('GET', '/api/amc', 'tok-sales', undefined, { 'X-KTM-Surface': 'field' });
    assert.equal(salesBlocked.status, 403);
    assert.equal(salesBlocked.data.code, 'FIELD_APP_DISABLED');

    const amcInit = await callLocal('GET', '/api/amc', 'tok-admin');
    assert.equal(amcInit.status, 200);
    const siteId = amcInit.data.contracts[0].id;
    const start = todayIsoOffset(0);
    const created = await callLocal('POST', '/api/amc/tasks', 'tok-admin', {
      siteId,
      type: 'Visit',
      plannedDate: start,
      durationDays: 3,
      assignedTo: 'u-eng1',
      visibilityMode: 'selected',
      visibleTo: ['u-eng1', 'u-eng2']
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.task.dueDate, addDaysIso(start, 2));

    const eng2View = await callLocal('GET', '/api/amc', 'tok-eng2', undefined, { 'X-KTM-Surface': 'field' });
    assert.equal(eng2View.status, 200);
    assert.ok(eng2View.data.tasks.some((t) => t.id === created.data.task.id), 'Local server shows selected task to Eng Two');

    const roleAdd = await callLocal('POST', '/api/team/ars/roles', 'tok-admin', {
      action: 'add',
      name: 'O&M Coordinator',
      baseRole: 'site_engineer',
      permissions: { fieldAppLogin: true, fieldAssignOthers: true, amcWorkRecord: true }
    });
    assert.equal(roleAdd.status, 200);
    const crId = roleAdd.data.customRoles[0].id;
    const assignRole = await callLocal('POST', '/api/team/role', 'tok-admin', {
      userId: 'u-eng1',
      role: 'customRole:' + crId
    });
    assert.equal(assignRole.status, 200);
    assert.equal(assignRole.data.member.permissions.fieldAssignOthers, true);

    // Optional Headless Chromium E2E across Dashboard + standalone Field App
    let chromiumMod = null;
    let execPath = '';
    let launchArgs = [];
    try {
      const pw = require('playwright');
      chromiumMod = pw.chromium;
      try {
        const bundled = require('@sparticuz/chromium');
        const c = bundled.default || bundled;
        execPath = await c.executablePath();
        launchArgs = (c.args || []).filter((a) => a !== '--single-process');
      } catch (_) {}
      browser = await chromiumMod.launch({
        headless: true,
        ...(execPath ? { executablePath: execPath, args: launchArgs } : {})
      });
    } catch (_) {
      browser = null;
    }

    if (browser) {
      // Spin up standalone Field App HTTP server backed by platform/field-app/src/worker.js -> Local Server
      const fieldPort = await getFreePort();
      const fieldPublicDir = path.join(ROOT, 'platform/field-app/public');
      const mimeMap = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
      fieldHttp = http.createServer(async (req, res) => {
        const fullUrl = 'http://127.0.0.1:' + fieldPort + req.url;
        const chunks = [];
        for await (const ch of req) chunks.push(ch);
        const bodyBuf = Buffer.concat(chunks);
        const webReq = new Request(fullUrl, {
          method: req.method,
          headers: req.headers,
          body: ['GET', 'HEAD'].includes(req.method) ? undefined : bodyBuf
        });
        const webRes = await fieldWorker.fetch(webReq, {
          CORE_ORIGIN: base,
          ASSETS: {
            fetch: async (assetReq) => {
              const p = new URL(assetReq.url).pathname;
              const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
              const fp = path.join(fieldPublicDir, rel);
              if (!fs.existsSync(fp) || !fs.statSync(fp).isFile()) return new Response('Not found', { status: 404 });
              const ext = path.extname(fp);
              return new Response(fs.readFileSync(fp), { status: 200, headers: { 'Content-Type': mimeMap[ext] || 'application/octet-stream' } });
            }
          }
        });
        res.statusCode = webRes.status;
        webRes.headers.forEach((v, k) => res.setHeader(k, v));
        res.end(Buffer.from(await webRes.arrayBuffer()));
      });
      await new Promise((r) => fieldHttp.listen(fieldPort, '127.0.0.1', r));
      const fieldOrigin = 'http://127.0.0.1:' + fieldPort;

      // A) Dashboard UI verification
      const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await adminCtx.addCookies([{ name: 'qs_session', value: 'tok-admin', url: base }]);
      const page = await adminCtx.newPage();
      await page.goto(base + '/dashboard.html');
      await page.waitForSelector('.kpi2');

      // Navigate to Users & roles -> Access Control
      await page.click('#navUsers');
      await page.waitForSelector('#teamCard:not([hidden])');
      await page.click('#teamTabArs');
      await page.waitForSelector('#arsCardBody:not([hidden])');

      // Verify clean header: no Role dropdown (#arsDesignerRole) and no bottom button row (#btnArsAddDept / #btnArsAddRole)
      assert.equal(await page.locator('#arsDesignerRole').count(), 0, 'Role dropdown removed from Access Control header');
      assert.equal(await page.locator('#btnArsAddDept, #btnArsAddRole, .ars-designer-actions').count(), 0, 'Bottom action button row removed');

      // Verify Department custom dropdown opens & has custom department typing input at the bottom
      await page.click('#arsDeptDropdownBtn');
      await page.waitForSelector('#arsDeptDropdownMenu:not([hidden])');
      const deptOptTexts = await page.locator('#arsDeptDropdownList .ars-dept-opt-name').allTextContents();
      assert.ok(!deptOptTexts.some((t) => t.includes('[object Object]')), 'Zero [object Object] in Department dropdown');
      await page.fill('#arsDeptCustomInput', 'Solar O&M');
      await page.click('#arsDeptCustomAddBtn');
      await page.waitForFunction(() => document.getElementById('arsDeptDropdownLabel')?.textContent?.trim() === 'Solar O&M');
      assert.equal(await page.inputValue('#arsDesignerDept'), 'Solar O&M');

      // Verify Platform defaults to Dashboard (cloud.ktmenergyexperts.co.in) and updates everything when switched to Field App
      assert.equal(await page.inputValue('#arsDesignerSurface'), 'dashboard');
      assert.ok((await page.locator('#arsPlatformContextBar').textContent()).includes('cloud.ktmenergyexperts.co.in'));
      assert.equal(await page.locator('#arsDesignerSwitches [data-designer-key="quotationsWrite"]').count(), 1);
      assert.equal(await page.locator('#arsDesignerSwitches [data-designer-key="fieldAppLogin"]').count(), 0);

      // Switch Platform to Field App -> cards, context bar, and blank add-access card all update immediately
      await page.selectOption('#arsDesignerSurface', 'field');
      assert.ok((await page.locator('#arsPlatformContextBar').textContent()).includes('app.ktmenergyexperts.co.in'));
      assert.equal(await page.locator('#arsDesignerSwitches [data-designer-key="fieldAppLogin"]').count(), 1);
      assert.equal(await page.locator('#arsDesignerSwitches [data-designer-key="fieldAssignOthers"]').count(), 1);
      assert.equal(await page.locator('#arsDesignerSwitches [data-designer-key="quotationsWrite"]').count(), 0);
      assert.ok((await page.locator('#arsDesignerSwitches #btnArsAddControl').textContent()).includes('Field App'));

      // Switch back to Dashboard & click the blank last card (#btnArsAddControl) inside #arsDesignerSwitches -> inline add & delete
      await page.selectOption('#arsDesignerSurface', 'dashboard');
      await page.click('#arsDesignerSwitches #btnArsAddControl');
      await page.waitForSelector('#arsDesignerSwitches #arsInlineAddCard #arsNewCtrlLabel');
      await page.fill('#arsNewCtrlLabel', 'Gallery Gate');
      await page.fill('#arsNewCtrlDesc', 'Restricts gallery panel');
      await page.selectOption('#arsNewCtrlGate', 'panel:gallery');
      await page.click('#arsInlineSaveBtn');
      await page.waitForSelector('#arsDesignerSwitches [data-del-ctrl]');
      // Switching to Field App hides the Dashboard-scoped custom card; switching back shows it
      await page.selectOption('#arsDesignerSurface', 'field');
      assert.equal(await page.locator('#arsDesignerSwitches [data-del-ctrl]').count(), 0);
      await page.selectOption('#arsDesignerSurface', 'dashboard');
      assert.equal(await page.locator('#arsDesignerSwitches [data-del-ctrl]').count(), 1);
      await page.click('#arsDesignerSwitches [data-del-ctrl]');
      await page.waitForFunction(() => document.querySelectorAll('#arsDesignerSwitches [data-del-ctrl]').length === 0);

      // Open AMC & Maintenance -> Assign Visit / Cleaning with 5-day timeline chip & Everyone visibility
      await page.click('.side-nav > .nav-item[data-panel="amc"]');
      await page.waitForSelector('#amcTableBody tr[data-amc-id]');
      await page.click('#btnAmcAssignTask');
      await page.waitForSelector('#amcTaskDialog[open]');
      await page.selectOption('#amcTaskType', 'Visit');
      await page.click('#amcTaskDialog .amc-dur-chip[data-dur-days="5"]');
      assert.equal(await page.inputValue('#amcTaskDuration'), '5');
      await page.selectOption('#amcTaskVisibility', 'everyone');
      await page.click('#amcTaskSave');
      await page.waitForSelector('#amcTasksCards .amc-dur-badge');
      assert.ok((await page.locator('#amcTasksCards').textContent()).includes('5d window'));
      assert.ok((await page.locator('#amcTasksCards').textContent()).includes('Visible: Everyone'));
      await adminCtx.close();

      // B) KTM Field App (app.ktmenergyexperts.co.in) UI verification
      // Sales Rep token is rejected with Field App disabled message!
      const salesCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const salesPage = await salesCtx.newPage();
      await salesPage.addInitScript((tok) => { localStorage.setItem('ktm.field.token', tok); }, 'tok-sales');
      await salesPage.goto(fieldOrigin + '/');
      await salesPage.waitForSelector('#login-view:not([hidden])');
      assert.ok((await salesPage.locator('#login-error').textContent()).toLowerCase().includes('field app access is disabled'));
      await salesCtx.close();

      // Eng One (who has O&M Coordinator custom role with fieldAssignOthers=true) can open + Schedule in Field App!
      const engCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const engPage = await engCtx.newPage();
      await engPage.addInitScript((tok) => { localStorage.setItem('ktm.field.token', tok); }, 'tok-eng1');
      await engPage.goto(fieldOrigin + '/');
      await engPage.waitForSelector('#list-view:not([hidden])');
      await engPage.waitForSelector('#schedule-btn:not([hidden])');
      await engPage.click('#schedule-btn');
      await engPage.waitForSelector('#schedule-dialog[open]');
      await engPage.selectOption('#sched-type', 'Visit');
      await engPage.click('#sched-dur-chips [data-dur="3"]');
      assert.equal(await engPage.inputValue('#sched-duration'), '3');
      await engPage.selectOption('#sched-visibility', 'everyone');
      await engPage.click('#schedule-submit');
      await engPage.waitForFunction(() => !document.getElementById('schedule-dialog')?.open);
      const listHtml = await engPage.locator('#task-list').textContent();
      assert.ok(listHtml.includes('Everyone'), 'Field App renders Everyone chip on scheduled card');
      assert.ok(listHtml.includes('3d'), 'Field App renders 3d timeline window on scheduled card');
      await engCtx.close();
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (fieldHttp) await new Promise((r) => fieldHttp.close(r));
    proc.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
