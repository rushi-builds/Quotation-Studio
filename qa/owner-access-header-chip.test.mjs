import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import worker from '../platform/cloudflare/src/worker.js';

const require = createRequire(import.meta.url);
const { JSDOM } = require('./node_modules/jsdom');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function openWorkerDb() {
  const sqlite = new DatabaseSync(':memory:');
  let schema = fs.readFileSync(path.join(ROOT, 'platform/schema.sql'), 'utf8');
  if (!schema.includes("'admin'")) {
    schema = schema.replace(
      "CHECK (role IN ('owner', 'sales', 'viewer', 'custom'))",
      "CHECK (role IN ('admin', 'owner', 'manager', 'sales', 'production', 'site_engineer', 'viewer', 'custom'))"
    );
  }
  if (!schema.includes('full_access')) {
    schema = schema.replace(
      'is_admin      INTEGER NOT NULL DEFAULT 0,',
      'is_admin      INTEGER NOT NULL DEFAULT 0,\n  full_access   INTEGER NOT NULL DEFAULT 0,'
    );
  }
  sqlite.exec(schema);
  sqlite.exec(fs.readFileSync(path.join(ROOT, 'platform/migrations/016-activity-log-sessions.sql'), 'utf8'));

  const DB = {
    prepare(sql) {
      let params = [];
      const stmt = sqlite.prepare(sql);
      return {
        bind(...args) { params = args; return this; },
        async first() { return stmt.get(...params) || null; },
        async all() { return { results: stmt.all(...params) }; },
        async run() {
          const r = stmt.run(...params);
          return { success: true, meta: { changes: Number(r.changes || 0) } };
        }
      };
    }
  };
  return { sqlite, DB };
}

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(pw, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function seedWorkerUsers(sqlite) {
  const now = '2026-11-21T10:00:00.000Z';
  const pwHash = hashPassword('TestPass!123');
  const rows = [
    { id: 'u-admin', email: 'rushidhumal.04@gmail.com', name: 'Rushi Dhumal', role: 'admin', department: 'Super Admin', is_admin: 1, full_access: 1 },
    { id: 'u-owner', email: 'owner@ktm.example', name: 'Workspace Owner', role: 'owner', department: 'Management', is_admin: 0, full_access: 1 },
    { id: 'u-manager', email: 'manager@ktm.example', name: 'Ops Manager', role: 'manager', department: 'Management', is_admin: 0, full_access: 0 },
    { id: 'u-sales-fa', email: 'ktmenergyexperts@gmail.com', name: 'KTM Civil Lead', role: 'sales', department: 'Civil Engineer', is_admin: 0, full_access: 1 },
    { id: 'u-sales-plain', email: 'sales@ktm.example', name: 'Sales Rep', role: 'sales', department: '', is_admin: 0, full_access: 0 },
    { id: 'u-viewer', email: 'viewer@ktm.example', name: 'Site Viewer', role: 'viewer', department: 'Site', is_admin: 0, full_access: 0 }
  ];
  const insUser = sqlite.prepare(
    `INSERT INTO users (id, email, name, password_hash, role, role_custom, is_admin, full_access, department, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`
  );
  const insSess = sqlite.prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)');
  for (const u of rows) {
    insUser.run(u.id, u.email, u.name, pwHash, u.role, u.is_admin, u.full_access, u.department, now, now);
    insSess.run('tok-' + u.id, u.id, '2099-01-01T00:00:00.000Z', now);
  }
  sqlite.prepare(
    `INSERT INTO proposals (id, owner_id, ref, title, status, customer_name, capacity, form_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'draft', ?, '10', '{}', ?, ?)`
  ).run('prop-owned-by-plain', 'u-sales-plain', 'KTM/2026/Solar/001', 'Plain Proposal', 'Client One', now, now);
  sqlite.prepare(
    `INSERT INTO proposals (id, owner_id, ref, title, status, customer_name, capacity, form_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'draft', ?, '15', '{}', ?, ?)`
  ).run('prop-owned-by-fa', 'u-sales-fa', 'KTM/2026/Solar/002', 'Civil Proposal', 'Client Two', now, now);
}

async function callWorker(DB, token, method, route, body, extraEnv = {}) {
  const env = {
    DB,
    ADMIN_EMAIL: 'rushidhumal.04@gmail.com',
    OWNER_EMAIL: 'ktmenergyexperts@gmail.com',
    ...extraEnv
  };
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['X-QS-Session'] = token;
  const req = new Request('https://studio.test/api/' + route.replace(/^\//, ''), {
    method,
    headers,
    ...(body !== undefined && method !== 'GET' ? { body: JSON.stringify(body) } : {})
  });
  const res = await worker.fetch(req, env);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

test('Cloudflare Worker enforces strict admin/owner team & role access even with stale full_access=1 on sales', async () => {
  const { sqlite, DB } = openWorkerDb();
  try {
    seedWorkerUsers(sqlite);

    const health = await callWorker(DB, null, 'GET', 'health');
    assert.equal(health.status, 200);
    assert.equal(health.json.codeVersion, 'master-upgrade-r7');

    // Non-owner sales account with full_access=1 and department="Civil Engineer" (aliased to canonical "Engineer")
    const meSalesFa = await callWorker(DB, 'tok-u-sales-fa', 'GET', 'auth/me');
    assert.equal(meSalesFa.status, 200);
    assert.equal(meSalesFa.json.user.canManageTeam, false);
    assert.equal(meSalesFa.json.user.isAdmin, false);
    assert.equal(meSalesFa.json.user.fullAccess, true);
    assert.equal(meSalesFa.json.user.seesAll, true);
    assert.equal(meSalesFa.json.user.department, 'Engineer');

    // Sees team proposals via full_access=1, but plain sales sees only own
    const faProps = await callWorker(DB, 'tok-u-sales-fa', 'GET', 'proposals');
    assert.equal(faProps.status, 200);
    assert.equal(faProps.json.proposals.length, 2);
    const plainProps = await callWorker(DB, 'tok-u-sales-plain', 'GET', 'proposals');
    assert.equal(plainProps.status, 200);
    assert.equal(plainProps.json.proposals.length, 1);

    // Every admin/team/role endpoint must return 403 for both sales+full_access=1 AND manager
    for (const actorTok of ['tok-u-sales-fa', 'tok-u-manager']) {
      const teamList = await callWorker(DB, actorTok, 'GET', 'team/members');
      assert.equal(teamList.status, 200);
      assert.equal(teamList.json.canManageTeam, false);
      const mgrRole = teamList.json.roles.find((r) => r.id === 'manager');
      assert.equal(mgrRole.canManageTeam, false);

      assert.equal((await callWorker(DB, actorTok, 'POST', 'team/role', { userId: 'u-viewer', role: 'owner' })).status, 403);
      assert.equal((await callWorker(DB, actorTok, 'POST', 'team/department', { userId: 'u-viewer', department: 'Design' })).status, 403);
      assert.equal((await callWorker(DB, actorTok, 'POST', 'team/access', { userId: 'u-viewer', fullAccess: true })).status, 403);
      assert.equal((await callWorker(DB, actorTok, 'POST', 'team/bulk', { userIds: ['u-viewer'], action: 'role', role: 'sales' })).status, 403);
      assert.equal((await callWorker(DB, actorTok, 'POST', 'team/reset-password', { userId: 'u-viewer', newPassword: 'NewPassword!123' })).status, 403);
      assert.equal((await callWorker(DB, actorTok, 'POST', 'auth/register', { email: 'x@ktm.example', name: 'X', password: 'Password!123', role: 'sales' })).status, 403);
      assert.equal((await callWorker(DB, actorTok, 'DELETE', 'team/members/u-viewer')).status, 403);
      assert.equal((await callWorker(DB, actorTok, 'GET', 'activity?limit=100')).status, 403);
      assert.equal((await callWorker(DB, actorTok, 'GET', 'admin/activity')).status, 403);
      assert.equal((await callWorker(DB, actorTok, 'GET', 'sessions')).status, 403);
      assert.equal((await callWorker(DB, actorTok, 'GET', 'admin/stats')).status, 403);
    }

    // Owner and Admin retain full team management, and demoting/changing role clears full_access=0
    const ownerMe = await callWorker(DB, 'tok-u-owner', 'GET', 'auth/me');
    assert.equal(ownerMe.json.user.canManageTeam, true);
    const ownerTeam = await callWorker(DB, 'tok-u-owner', 'GET', 'team/members');
    assert.equal(ownerTeam.status, 200);
    assert.equal(ownerTeam.json.canManageTeam, true);
    assert.equal((await callWorker(DB, 'tok-u-owner', 'GET', 'activity?limit=100')).status, 200);
    assert.equal((await callWorker(DB, 'tok-u-owner', 'GET', 'admin/activity')).status, 200);
    assert.equal((await callWorker(DB, 'tok-u-owner', 'GET', 'sessions')).status, 200);
    assert.equal((await callWorker(DB, 'tok-u-owner', 'GET', 'admin/stats')).status, 200);

    // Changing u-sales-fa's role clears stale full_access = 1 -> 0 automatically
    const roleChanged = await callWorker(DB, 'tok-u-owner', 'POST', 'team/role', { userId: 'u-sales-fa', role: 'manager' });
    assert.equal(roleChanged.status, 200);
    assert.equal(roleChanged.json.member.role, 'manager');
    assert.equal(roleChanged.json.member.fullAccess, false);
    assert.equal(roleChanged.json.member.canManageTeam, false);

    // Owner can explicitly grant fullAccess via POST /api/team/access and clear via bulk role change
    const granted = await callWorker(DB, 'tok-u-owner', 'POST', 'team/access', { userId: 'u-sales-plain', fullAccess: true });
    assert.equal(granted.status, 200);
    assert.equal(granted.json.fullAccess, true);

    const bulkRole = await callWorker(DB, 'tok-u-admin', 'POST', 'team/bulk', { userIds: ['u-sales-plain'], action: 'role', role: 'sales' });
    assert.equal(bulkRole.status, 200);
    const afterBulk = await callWorker(DB, 'tok-u-sales-plain', 'GET', 'auth/me');
    assert.equal(afterBulk.json.user.fullAccess, false);
    assert.equal(afterBulk.json.user.canManageTeam, false);
  } finally {
    sqlite.close();
  }
});

function hashLocalPassword(pw) {
  return hashPassword(pw);
}

async function startLocalServer(dataDir, extraEnv = {}) {
  const resv = net.createServer();
  await new Promise((r) => resv.listen(0, '127.0.0.1', r));
  const port = resv.address().port;
  await new Promise((r) => resv.close(r));

  const child = spawn(process.execPath, ['platform/local-server/server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      QS_DATA_DIR: dataDir,
      ADMIN_EMAIL: 'rushidhumal.04@gmail.com',
      OWNER_EMAIL: 'ktmenergyexperts@gmail.com',
      GEMINI_ENABLED: 'false',
      ...extraEnv
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('local-server startup timeout')), 15000);
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.stdout.on('data', (d) => {
      if (d.toString().includes('Quotation Studio platform')) {
        clearTimeout(t);
        resolve();
      }
    });
    child.once('exit', (code) => {
      clearTimeout(t);
      reject(new Error(`local-server exited ${code}: ${stderr}`));
    });
  });

  return { origin: `http://127.0.0.1:${port}`, child };
}

test('Local Node Server matches Worker owner-only team/role access & health codeVersion', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-owner-parity-'));
  const now = '2026-11-21T10:00:00.000Z';
  const pwHash = hashLocalPassword('TestPass!123');
  const dbJson = {
    users: [
      { id: 'u-admin', email: 'rushidhumal.04@gmail.com', name: 'Rushi Dhumal', password_hash: pwHash, role: 'admin', role_custom: null, department: 'Super Admin', is_admin: 1, full_access: 1, phone: '', profile_done: 1, created_at: now, updated_at: now },
      { id: 'u-owner', email: 'owner@ktm.example', name: 'Workspace Owner', password_hash: pwHash, role: 'owner', role_custom: null, department: 'Management', is_admin: 0, full_access: 1, phone: '', profile_done: 1, created_at: now, updated_at: now },
      { id: 'u-manager', email: 'manager@ktm.example', name: 'Ops Manager', password_hash: pwHash, role: 'manager', role_custom: null, department: 'Management', is_admin: 0, full_access: 0, phone: '', profile_done: 1, created_at: now, updated_at: now },
      { id: 'u-sales-fa', email: 'ktmenergyexperts@gmail.com', name: 'KTM Civil Lead', password_hash: pwHash, role: 'sales', role_custom: null, department: 'Civil Engineer', is_admin: 0, full_access: 1, phone: '', profile_done: 1, created_at: now, updated_at: now },
      { id: 'u-viewer', email: 'viewer@ktm.example', name: 'Site Viewer', password_hash: pwHash, role: 'viewer', role_custom: null, department: 'Site', is_admin: 0, full_access: 0, phone: '', profile_done: 1, created_at: now, updated_at: now }
    ],
    sessions: [
      { token: 'tok-u-admin', user_id: 'u-admin', expires_at: '2099-01-01T00:00:00.000Z', created_at: now },
      { token: 'tok-u-owner', user_id: 'u-owner', expires_at: '2099-01-01T00:00:00.000Z', created_at: now },
      { token: 'tok-u-manager', user_id: 'u-manager', expires_at: '2099-01-01T00:00:00.000Z', created_at: now },
      { token: 'tok-u-sales-fa', user_id: 'u-sales-fa', expires_at: '2099-01-01T00:00:00.000Z', created_at: now }
    ],
    proposals: [
      { id: 'p1', owner_id: 'u-viewer', ref: 'KTM/2026/Solar/001', title: 'P1', status: 'draft', form_json: '{}', created_at: now, updated_at: now }
    ],
    customers: [],
    tasks: [],
    notifications: [],
    activity_logs: []
  };
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify(dbJson, null, 2));

  const { origin, child } = await startLocalServer(dataDir);
  const hit = async (token, method, p, body) => {
    const res = await fetch(origin + '/api/' + p, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { 'X-QS-Session': token } : {}) },
      ...(body !== undefined && method !== 'GET' ? { body: JSON.stringify(body) } : {})
    });
    return { status: res.status, json: await res.json() };
  };

  try {
    const health = await hit(null, 'GET', 'health');
    assert.equal(health.json.codeVersion, 'master-upgrade-r7');

    const salesMe = await hit('tok-u-sales-fa', 'GET', 'auth/me');
    assert.equal(salesMe.json.user.canManageTeam, false);
    assert.equal(salesMe.json.user.seesAll, true);

    for (const tok of ['tok-u-sales-fa', 'tok-u-manager']) {
      assert.equal((await hit(tok, 'POST', 'team/role', { userId: 'u-viewer', role: 'owner' })).status, 403);
      assert.equal((await hit(tok, 'POST', 'team/access', { userId: 'u-viewer', fullAccess: true })).status, 403);
      assert.equal((await hit(tok, 'POST', 'team/reset-password', { userId: 'u-viewer', newPassword: 'NewPassword!123' })).status, 403);
      assert.equal((await hit(tok, 'GET', 'activity?limit=100')).status, 403);
      assert.equal((await hit(tok, 'GET', 'admin/activity')).status, 403);
      assert.equal((await hit(tok, 'GET', 'sessions')).status, 403);
      assert.equal((await hit(tok, 'GET', 'admin/stats')).status, 403);
    }

    assert.equal((await hit('tok-u-owner', 'POST', 'team/reset-password', { userId: 'u-viewer', newPassword: 'NewPassword!123' })).status, 200);

    assert.equal((await hit('tok-u-owner', 'POST', 'team/access', { userId: 'u-viewer', fullAccess: true })).status, 200);
    const demoted = await hit('tok-u-owner', 'POST', 'team/role', { userId: 'u-sales-fa', role: 'sales' });
    assert.equal(demoted.status, 200);
    assert.equal(demoted.json.member.fullAccess, false);
    assert.equal(demoted.json.member.canManageTeam, false);

    // Local server parity: /api/activity?limit=1 honors limit and /api/activity returns both { events, activity }
    const limitedLogs = await hit('tok-u-owner', 'GET', 'activity?limit=1');
    assert.equal(limitedLogs.status, 200);
    assert.equal(limitedLogs.json.entries.length, 1);
    const localPortalFeed = await hit('tok-u-owner', 'GET', 'activity');
    assert.equal(localPortalFeed.status, 200);
    assert.ok(Array.isArray(localPortalFeed.json.activity));
    assert.ok(Array.isArray(localPortalFeed.json.events));
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

async function mountDashboardDom({ userPayload, membersPayload = [], onApi = null }) {
  const html = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
  const dom = new JSDOM(html, { url: 'https://studio.test/dashboard.html', pretendToBeVisual: true, runScripts: 'outside-only' });
  const { window } = dom;
  const { document } = window;
  const bulkCalls = [];

  window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  window.scrollTo = () => {};
  window.confirm = () => { throw new Error('Legacy window.confirm should not be called for bulk access'); };

  for (const dlg of document.querySelectorAll('dialog')) {
    dlg.showModal = function () { this.open = true; this.setAttribute('open', ''); };
    dlg.close = function () { this.open = false; this.removeAttribute('open'); };
  }

  window.fetch = async (url, init = {}) => {
    const pathname = new URL(String(url), 'https://studio.test').pathname;
    const method = (init.method || 'GET').toUpperCase();
    const parsedBody = init.body ? (() => { try { return JSON.parse(init.body); } catch { return null; } })() : null;
    const jsonRes = (data, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => 'application/json' },
      async json() { return data; },
      async text() { return JSON.stringify(data); }
    });
    if (onApi) {
      const custom = await onApi(method, pathname, parsedBody, jsonRes);
      if (custom) return custom;
    }
    if (pathname === '/api/auth/me') return jsonRes({ user: userPayload });
    if (pathname === '/api/health') return jsonRes({ ok: true, codeVersion: 'activity-log-fix-r5', storage: 'd1', features: {} });
    if (pathname === '/api/proposals') return jsonRes({ proposals: [] });
    if (pathname === '/api/tasks') return jsonRes({ tasks: [] });
    if (pathname === '/api/notifications') return jsonRes({ notifications: [] });
    if (pathname === '/api/team/members') {
      const canManage = userPayload.role === 'owner' || userPayload.role === 'admin' || !!userPayload.isAdmin;
      return jsonRes({
        members: membersPayload,
        canManageTeam: canManage,
        departments: ['Super Admin', 'Management', 'Sales', 'Project Engineer', 'Site Engineer', 'Electrical Engineer', 'Civil Engineer'],
        roles: []
      });
    }
    if (pathname === '/api/team/bulk') {
      bulkCalls.push(JSON.parse(init.body || '{}'));
      return jsonRes({ ok: true, results: [{ id: 'm1', ok: true }] });
    }
    if (pathname === '/api/admin/stats') {
      if (userPayload.role !== 'owner' && userPayload.role !== 'admin' && !userPayload.isAdmin) {
        return jsonRes({ error: 'Only admin or owner can view stats.' }, 403);
      }
      return jsonRes({ totalUsers: membersPayload.length, totalProposals: 0, activeSessions: 1, recentActivity: 0 });
    }
    if (pathname === '/api/activity') return jsonRes({ events: [] });
    if (pathname === '/api/sessions') return jsonRes({ sessions: [] });
    if (pathname === '/api/feedback') return jsonRes({ items: [] });
    if (pathname === '/api/gallery') return jsonRes({ items: [] });
    if (pathname === '/api/connections' || pathname.startsWith('/api/workspace-access')) return jsonRes({ ok: true, connections: [], grants: [], requests: [] });
    return jsonRes({ ok: true });
  };

  for (const rel of [
    'assets/js/platform-api.js',
    'assets/js/dashboard.js',
    'assets/js/dashboard-home.js',
    'assets/js/pulse/pulse-data.js'
  ]) {
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    vm.runInContext(code, dom.getInternalVMContext(), { filename: rel });
  }

  // Wait for async boot + renderHome
  await new Promise((r) => setTimeout(r, 80));
  return { dom, window, document, bulkCalls };
}

test('Dashboard UI hides team/activity/sessions and shows department in header chip for sales+fullAccess (even against stale Worker canManageTeam:true)', async () => {
  const { dom, window, document } = await mountDashboardDom({
    userPayload: {
      id: 'u-sales-fa',
      name: 'KTM Civil Lead',
      email: 'ktmenergyexperts@gmail.com',
      role: 'sales',
      roleLabel: 'Editor',
      department: 'Civil Engineer',
      isAdmin: false,
      fullAccess: true,
      canWrite: true,
      // Deliberately simulate an old pre-deploy Worker sending stale canManageTeam: true
      canManageTeam: true,
      seesAll: true
    }
  });
  try {
    assert.equal(document.getElementById('chipRole').textContent.trim(), 'Civil Engineer');
    assert.equal(window.QSDash.canManage(), false);
    assert.equal(document.getElementById('navActivity').hidden, true);
    assert.equal(document.getElementById('navSessions').hidden, true);
    assert.equal(document.getElementById('settingsBtnTeam').hidden, true);
    assert.equal(document.getElementById('settingsBtnActivity').hidden, true);
    assert.equal(document.getElementById('settingsBtnSessions').hidden, true);
    assert.equal(document.getElementById('btnAddMember').hidden, true);
    assert.equal(document.getElementById('teamCard').hidden, true);
    assert.equal(document.getElementById('activityCard').hidden, true);
    assert.equal(document.getElementById('sessionsCard').hidden, true);
    assert.equal(document.getElementById('adminStatsWidget').hidden, true);

    // Direct showSettings('team' | 'activity' | 'sessions') must redirect back to profile
    for (const sec of ['team', 'activity', 'sessions']) {
      window.QSDash.showSettings(sec);
      assert.equal(document.getElementById('teamCard').hidden, true);
      assert.equal(document.querySelector('[data-settings-section="profile"]').hidden, false);
    }

    // Pulse governance role mapping never elevates sales to Admin even with stale canManageTeam: true
    assert.equal(window.PulseData.mapUser({
      id: 'u-sales-fa', name: 'KTM Civil Lead', role: 'sales', roleLabel: 'Editor', canWrite: true, canManageTeam: true
    }).role, 'Member');
  } finally {
    dom.window.close();
  }
});

test('Dashboard UI header chip never falls back to "Editor" when department is empty', async () => {
  const { dom, document } = await mountDashboardDom({
    userPayload: {
      id: 'u-sales-plain',
      name: 'Sales Rep',
      email: 'sales@ktm.example',
      role: 'sales',
      roleLabel: 'Editor',
      department: '',
      isAdmin: false,
      fullAccess: false,
      canWrite: true,
      canManageTeam: false,
      seesAll: false
    }
  });
  try {
    assert.equal(document.getElementById('chipRole').textContent.trim(), 'Sales');
    assert.notEqual(document.getElementById('chipRole').textContent.trim(), 'Editor');
  } finally {
    dom.window.close();
  }
});

test('Owner sees Team & roles, All proposals badge, Engineer dept options, and Bulk Access modal handles cancel cleanly', async () => {
  const membersPayload = [
    { id: 'u-owner', name: 'Workspace Owner', email: 'owner@ktm.example', role: 'owner', roleLabel: 'Owner', department: 'Management', isAdmin: false, fullAccess: true, canManageTeam: true },
    { id: 'm-fa', name: 'Field Sales', email: 'field@ktm.example', role: 'sales', roleLabel: 'Editor', department: 'Sales', isAdmin: false, fullAccess: true, canManageTeam: false },
    { id: 'm-plain', name: 'Site Viewer', email: 'viewer@ktm.example', role: 'viewer', roleLabel: 'Viewer', department: 'Site Engineer', isAdmin: false, fullAccess: false, canManageTeam: false }
  ];
  const { dom, window, document, bulkCalls } = await mountDashboardDom({
    userPayload: {
      id: 'u-owner',
      name: 'Workspace Owner',
      email: 'owner@ktm.example',
      role: 'owner',
      roleLabel: 'Owner',
      department: 'Management',
      isAdmin: false,
      fullAccess: true,
      canWrite: true,
      canManageTeam: true,
      seesAll: true
    },
    membersPayload
  });
  try {
    assert.equal(window.QSDash.canManage(), true);
    assert.equal(document.getElementById('chipRole').textContent.trim(), 'Management');
    assert.equal(document.getElementById('navActivity').hidden, false);
    assert.equal(document.getElementById('navSessions').hidden, false);
    assert.equal(document.getElementById('settingsBtnTeam').hidden, false);
    assert.equal(document.getElementById('settingsBtnActivity').hidden, false);
    assert.equal(document.getElementById('settingsBtnSessions').hidden, false);
    assert.equal(document.getElementById('btnAddMember').hidden, false);

    // Cards remain hidden until that settings sub-section is opened
    assert.equal(document.getElementById('activityCard').hidden, true);
    assert.equal(document.getElementById('sessionsCard').hidden, true);

    window.QSDash.showSettings('team');
    await new Promise((r) => setTimeout(r, 60));

    assert.equal(document.getElementById('teamCard').hidden, false);
    assert.equal(document.getElementById('teamAccessPill').textContent.trim(), 'Admin access');

    // "All proposals" badge renders ONLY on non-owner rows with fullAccess: true
    const faBadgeOwner = document.querySelector('tr[data-member="u-owner"] .badge-full-view');
    const faBadgeMember = document.querySelector('tr[data-member="m-fa"] .badge-full-view');
    const faBadgePlain = document.querySelector('tr[data-member="m-plain"] .badge-full-view');
    assert.equal(faBadgeOwner, null);
    assert.ok(faBadgeMember && faBadgeMember.textContent.trim() === 'All proposals');
    assert.equal(faBadgePlain, null);

    // Add Member department options include canonical 8 EPC departments
    const amDepts = [...document.querySelectorAll('#amDepartment option')].map((o) => o.value);
    for (const dept of ['Sales', 'Design', 'Procurement', 'Projects', 'Engineer', 'Site Engineer', 'Accounts', 'Management']) {
      assert.ok(amDepts.includes(dept), 'Missing option ' + dept);
    }

    // Select a member and click Toggle Access -> Cancel must NOT call bulk API
    const cb = document.querySelector('input.team-bulk-check[data-bulk-id="m-fa"]');
    cb.checked = true;
    cb.dispatchEvent(new window.Event('change', { bubbles: true }));
    const toggleBtn = document.querySelector('[data-bulk-action="access"]');
    toggleBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(document.getElementById('bulkAccessDialog').hasAttribute('open'), true);
    document.getElementById('baCancel').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(bulkCalls.length, 0);

    // Confirming "Own proposals only" submits fullAccess: false cleanly
    toggleBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    document.getElementById('bulkAccessSelect').value = 'revoke';
    document.getElementById('baApply').click();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(bulkCalls.length, 1);
    assert.equal(bulkCalls[0].action, 'access');
    assert.equal(bulkCalls[0].fullAccess, false);
  } finally {
    dom.window.close();
  }
});

test('Cloudflare Worker enforces 3-attempt password gate + lock + runtime password rotation when assigning Owner/Admin', async () => {
  const { sqlite, DB } = openWorkerDb();
  const gateEnv = { ROLE_ELEVATE_PASSWORD_HASH: hashPassword('GateTest!2026') };
  try {
    seedWorkerUsers(sqlite);

    // 1. Even Admin cannot set Owner without password -> 403 ROLE_AUTH_REQUIRED (3 attempts left)
    const st0 = await callWorker(DB, 'tok-u-admin', 'GET', 'team/role-auth-status', undefined, gateEnv);
    assert.equal(st0.status, 200);
    assert.equal(st0.json.locked, false);
    assert.equal(st0.json.attemptsRemaining, 3);

    const noPw = await callWorker(DB, 'tok-u-admin', 'POST', 'team/role', { userId: 'u-sales-plain', role: 'owner' }, gateEnv);
    assert.equal(noPw.status, 403);
    assert.equal(noPw.json.code, 'ROLE_AUTH_REQUIRED');
    assert.equal(noPw.json.attemptsRemaining, 3);

    // Account password is NOT accepted if it does not match the role authorization password
    const bad1 = await callWorker(DB, 'tok-u-admin', 'POST', 'team/role', { userId: 'u-sales-plain', role: 'owner', confirmPassword: 'TestPass!123' }, gateEnv);
    assert.equal(bad1.status, 403);
    assert.equal(bad1.json.code, 'ROLE_AUTH_INVALID');
    assert.equal(bad1.json.attemptsRemaining, 2);

    const bad2 = await callWorker(DB, 'tok-u-admin', 'POST', 'team/bulk', { userIds: ['u-sales-plain'], action: 'role', role: 'owner', confirmPassword: 'wrong-2' }, gateEnv);
    assert.equal(bad2.status, 403);
    assert.equal(bad2.json.code, 'ROLE_AUTH_INVALID');
    assert.equal(bad2.json.attemptsRemaining, 1);

    const bad3 = await callWorker(DB, 'tok-u-admin', 'POST', 'auth/register', { name: 'New Owner', email: 'newowner@ktm.example', password: 'NewUser!123', role: 'owner', confirmPassword: 'wrong-3' }, gateEnv);
    assert.equal(bad3.status, 423);
    assert.equal(bad3.json.code, 'ROLE_AUTH_LOCKED');
    assert.equal(bad3.json.locked, true);
    assert.equal(bad3.json.attemptsRemaining, 0);

    // 3. Once locked, even the RIGHT password is blocked with 423 across role, bulk, register, rotate, and custom 'Owner' title
    const stLocked = await callWorker(DB, 'tok-u-admin', 'GET', 'team/role-auth-status', undefined, gateEnv);
    assert.equal(stLocked.json.locked, true);
    assert.equal(stLocked.json.attemptsRemaining, 0);

    for (const [p, payload] of [
      ['team/role', { userId: 'u-sales-plain', role: 'owner', confirmPassword: 'GateTest!2026' }],
      ['team/role', { userId: 'u-sales-plain', role: 'custom', roleCustom: 'Owner', confirmPassword: 'GateTest!2026' }],
      ['team/bulk', { userIds: ['u-sales-plain'], action: 'role', role: 'owner', confirmPassword: 'GateTest!2026' }],
      ['auth/register', { name: 'Blocked Owner', email: 'blocked@ktm.example', password: 'NewUser!123', role: 'owner', confirmPassword: 'GateTest!2026' }],
      ['team/role-auth-password', { currentPassword: 'GateTest!2026', newPassword: 'Rotated!999' }]
    ]) {
      const blocked = await callWorker(DB, 'tok-u-admin', 'POST', p, payload, gateEnv);
      assert.equal(blocked.status, 423);
      assert.equal(blocked.json.locked, true);
    }

    // 4. Non-Owner role edits and Admin editing own display title still work normally while elevation is locked
    const normalChange = await callWorker(DB, 'tok-u-admin', 'POST', 'team/role', { userId: 'u-viewer', role: 'sales' }, gateEnv);
    assert.equal(normalChange.status, 200);
    const adminTitle = await callWorker(DB, 'tok-u-admin', 'POST', 'team/role', { userId: 'u-admin', role: 'admin', roleCustom: 'Founder' }, gateEnv);
    assert.equal(adminTitle.status, 200);
    assert.equal(adminTitle.json.member.roleCustom, 'Founder');

    // 5. Separate actor (Workspace Owner) can verify, rotate password, and verify with the NEW password
    const ownerBad1 = await callWorker(DB, 'tok-u-owner', 'POST', 'team/role', { userId: 'u-sales-plain', role: 'owner', confirmPassword: 'nope' }, gateEnv);
    assert.equal(ownerBad1.status, 403);
    assert.equal(ownerBad1.json.attemptsRemaining, 2);

    // Non-admin/non-owner cannot rotate password
    assert.equal((await callWorker(DB, 'tok-u-manager', 'POST', 'team/role-auth-password', { currentPassword: 'GateTest!2026', newPassword: 'Rotated!999' }, gateEnv)).status, 403);

    // Rotate password from GateTest!2026 -> Rotated!999
    const rotated = await callWorker(DB, 'tok-u-owner', 'POST', 'team/role-auth-password', { currentPassword: 'GateTest!2026', newPassword: 'Rotated!999' }, gateEnv);
    assert.equal(rotated.status, 200);
    assert.equal(rotated.json.ok, true);

    // Old password no longer works; new password works!
    const oldRejected = await callWorker(DB, 'tok-u-owner', 'POST', 'team/role', { userId: 'u-sales-plain', role: 'owner', confirmPassword: 'GateTest!2026' }, gateEnv);
    assert.equal(oldRejected.status, 403);
    assert.equal(oldRejected.json.attemptsRemaining, 2);

    const ownerOk = await callWorker(DB, 'tok-u-owner', 'POST', 'team/role', { userId: 'u-sales-plain', role: 'owner', confirmPassword: 'Rotated!999' }, gateEnv);
    assert.equal(ownerOk.status, 200);
    assert.equal(ownerOk.json.member.role, 'owner');

    const ownerStatusAfter = await callWorker(DB, 'tok-u-owner', 'GET', 'team/role-auth-status', undefined, gateEnv);
    assert.equal(ownerStatusAfter.json.attemptsRemaining, 3);
    assert.equal(ownerStatusAfter.json.locked, false);

    // Assigning 'admin' requires password verification and promotes cleanly with fullAccess + admin permissions
    const adminAttemptNoPw = await callWorker(DB, 'tok-u-owner', 'POST', 'team/role', { userId: 'u-viewer', role: 'admin' }, gateEnv);
    assert.equal(adminAttemptNoPw.status, 403);
    assert.equal(adminAttemptNoPw.json.code, 'ROLE_AUTH_REQUIRED');
    const adminAttemptWithPw = await callWorker(DB, 'tok-u-owner', 'POST', 'team/role', { userId: 'u-viewer', role: 'admin', confirmPassword: 'Rotated!999' }, gateEnv);
    assert.equal(adminAttemptWithPw.status, 200);
    assert.equal(adminAttemptWithPw.json.member.role, 'admin');
    assert.equal(adminAttemptWithPw.json.member.isAdmin, true);
    assert.equal(adminAttemptWithPw.json.member.isSystemAdmin, false);
    assert.equal(adminAttemptWithPw.json.member.fullAccess, true);
    assert.equal(adminAttemptWithPw.json.member.canManageTeam, true);
    // Owner cannot demote, reset password, or remove a promoted Admin; cannot revoke fullAccess on Admin/Owner
    assert.equal((await callWorker(DB, 'tok-u-owner', 'POST', 'team/role', { userId: 'u-viewer', role: 'sales' }, gateEnv)).status, 403);
    assert.equal((await callWorker(DB, 'tok-u-owner', 'POST', 'team/reset-password', { userId: 'u-viewer', newPassword: 'Hijack!999' }, gateEnv)).status, 403);
    assert.equal((await callWorker(DB, 'tok-u-owner', 'DELETE', 'team/members/u-viewer', undefined, gateEnv)).status, 403);
    assert.equal((await callWorker(DB, 'tok-u-admin', 'POST', 'team/access', { userId: 'u-viewer', fullAccess: false }, gateEnv)).status, 400);
    // Promoted Admin CANNOT read role-auth-password (System Admin only)
    assert.equal((await callWorker(DB, 'tok-u-viewer', 'GET', 'team/role-auth-password', undefined, gateEnv)).status, 403);
    // Demote u-viewer back to viewer as System Admin
    assert.equal((await callWorker(DB, 'tok-u-admin', 'POST', 'team/role', { userId: 'u-viewer', role: 'viewer' }, gateEnv)).status, 200);

    // 6. GET /api/team/role-auth-password is Admin-only (403 for Owner & Manager; returns rotated password for Admin)
    assert.equal((await callWorker(DB, 'tok-u-owner', 'GET', 'team/role-auth-password', undefined, gateEnv)).status, 403);
    assert.equal((await callWorker(DB, 'tok-u-manager', 'GET', 'team/role-auth-password', undefined, gateEnv)).status, 403);
    const adminGet = await callWorker(DB, 'tok-u-admin', 'GET', 'team/role-auth-password', undefined, gateEnv);
    assert.equal(adminGet.status, 200);
    assert.equal(adminGet.json.password, 'Rotated!999');

    // Clear Admin lock and test 1-arg setRoleGuardPassword('AdminSet!777') for Admin
    sqlite.prepare('DELETE FROM auth_throttles WHERE scope = ?').run('role-elevate:u-admin');
    const adminOneArg = await callWorker(DB, 'tok-u-admin', 'POST', 'team/role-auth-password', { newPassword: 'AdminSet!777' }, gateEnv);
    assert.equal(adminOneArg.status, 200);
    assert.equal((await callWorker(DB, 'tok-u-admin', 'GET', 'team/role-auth-password', undefined, gateEnv)).json.password, 'AdminSet!777');
    assert.equal((await callWorker(DB, 'tok-u-owner', 'POST', 'team/role', { userId: 'u-viewer', role: 'owner', confirmPassword: 'AdminSet!777' }, gateEnv)).status, 200);
    // Owner still cannot call 1-arg setRoleGuardPassword without currentPassword
    assert.equal((await callWorker(DB, 'tok-u-owner', 'POST', 'team/role-auth-password', { newPassword: 'Hijack!123' }, gateEnv)).status, 403);
  } finally {
    sqlite.close();
  }
});

test('Local Node Server matches 3-attempt password gate + rotation + persistent lock for Owner/Admin assignment', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-role-auth-local-'));
  const now = '2026-11-21T10:00:00.000Z';
  const pwHash = hashLocalPassword('TestPass!123');
  const dbJson = {
    users: [
      { id: 'u-admin', email: 'rushidhumal.04@gmail.com', name: 'Rushi Dhumal', password_hash: pwHash, role: 'admin', role_custom: null, department: 'Super Admin', is_admin: 1, full_access: 1, phone: '', profile_done: 1, created_at: now, updated_at: now },
      { id: 'u-owner', email: 'owner@ktm.example', name: 'Workspace Owner', password_hash: pwHash, role: 'owner', role_custom: null, department: 'Management', is_admin: 0, full_access: 1, phone: '', profile_done: 1, created_at: now, updated_at: now },
      { id: 'u-sales', email: 'sales@ktm.example', name: 'Sales Rep', password_hash: pwHash, role: 'sales', role_custom: null, department: 'Sales', is_admin: 0, full_access: 0, phone: '', profile_done: 1, created_at: now, updated_at: now }
    ],
    sessions: [
      { token: 'tok-u-admin', user_id: 'u-admin', expires_at: '2099-01-01T00:00:00.000Z', created_at: now },
      { token: 'tok-u-owner', user_id: 'u-owner', expires_at: '2099-01-01T00:00:00.000Z', created_at: now }
    ],
    proposals: [], customers: [], tasks: [], notifications: [], activity_logs: []
  };
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify(dbJson, null, 2));

  const { origin, child } = await startLocalServer(dataDir, { ROLE_ELEVATE_PASSWORD_HASH: hashPassword('GateTest!2026') });
  const hit = async (token, method, p, body) => {
    const res = await fetch(origin + '/api/' + p, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { 'X-QS-Session': token } : {}) },
      ...(body !== undefined && method !== 'GET' ? { body: JSON.stringify(body) } : {})
    });
    return { status: res.status, json: await res.json() };
  };

  try {
    // Admin can set 1-arg password and read it via GET /api/team/role-auth-password; Owner cannot read it
    assert.equal((await hit('tok-u-owner', 'GET', 'team/role-auth-password')).status, 403);
    assert.equal((await hit('tok-u-admin', 'POST', 'team/role-auth-password', { newPassword: 'LocalAdmin!1' })).status, 200);
    assert.equal((await hit('tok-u-admin', 'GET', 'team/role-auth-password')).json.password, 'LocalAdmin!1');

    // Owner rotates password via 2-arg API and promotes sales to owner using the new password
    assert.equal((await hit('tok-u-owner', 'POST', 'team/role', { userId: 'u-sales', role: 'owner', confirmPassword: 'bad' })).status, 403);
    assert.equal((await hit('tok-u-owner', 'POST', 'team/role-auth-password', { currentPassword: 'LocalAdmin!1', newPassword: 'Rotated!999' })).status, 200);
    const ok = await hit('tok-u-owner', 'POST', 'team/role', { userId: 'u-sales', role: 'owner', confirmPassword: 'Rotated!999' });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.member.role, 'owner');

    // Admin fails 3 times -> locked (423) and stays locked even with right password
    assert.equal((await hit('tok-u-admin', 'POST', 'team/role', { userId: 'u-sales', role: 'owner', confirmPassword: 'b1' })).json.attemptsRemaining, 2);
    assert.equal((await hit('tok-u-admin', 'POST', 'team/bulk', { userIds: ['u-sales'], action: 'role', role: 'owner', confirmPassword: 'b2' })).json.attemptsRemaining, 1);
    const locked = await hit('tok-u-admin', 'POST', 'auth/register', { name: 'New', email: 'n@ktm.example', password: 'NewUser!123', role: 'owner', confirmPassword: 'b3' });
    assert.equal(locked.status, 423);
    assert.equal(locked.json.locked, true);
    assert.equal((await hit('tok-u-admin', 'GET', 'team/role-auth-status')).json.locked, true);
    assert.equal((await hit('tok-u-admin', 'POST', 'team/role', { userId: 'u-sales', role: 'owner', confirmPassword: 'Rotated!999' })).status, 423);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Dashboard UI opens #roleAuthDialog on Owner assignment, supports QSRoleAuth.setPassword, counts 3 attempts -> locks', async () => {
  let fails = 0;
  let locked = false;
  let activeGatePw = 'Secret!123';
  const membersPayload = [
    { id: 'u-owner', name: 'Workspace Owner', email: 'owner@ktm.example', role: 'owner', roleLabel: 'Owner', department: 'Management', isAdmin: false, fullAccess: true, canManageTeam: true },
    { id: 'm-sales', name: 'Sales Rep', email: 'sales@ktm.example', role: 'sales', roleLabel: 'Editor', department: 'Sales', isAdmin: false, fullAccess: false, canManageTeam: false },
    { id: 'm-viewer', name: 'Field Viewer', email: 'viewer@ktm.example', role: 'viewer', roleLabel: 'Viewer', department: 'Site Engineer', isAdmin: false, fullAccess: false, canManageTeam: false }
  ];
  const roleCalls = [];
  const registerCalls = [];

  const { dom, window, document, bulkCalls } = await mountDashboardDom({
    userPayload: {
      id: 'u-owner',
      name: 'Workspace Owner',
      email: 'owner@ktm.example',
      role: 'owner',
      roleLabel: 'Owner',
      department: 'Management',
      isAdmin: false,
      fullAccess: true,
      canWrite: true,
      canManageTeam: true,
      seesAll: true
    },
    membersPayload,
    onApi: async (method, pathname, body, jsonRes) => {
      const checkPw = (val) => {
        if (locked) {
          return jsonRes({ error: 'Too many failed password attempts. Assigning Owner/Admin is locked for 15 minutes.', code: 'ROLE_AUTH_LOCKED', locked: true, attemptsRemaining: 0, retryAfter: 900 }, 423);
        }
        if (!val) {
          return jsonRes({ error: 'Password required', code: 'ROLE_AUTH_REQUIRED', requiresPassword: true, locked: false, attemptsRemaining: 3 - fails }, 403);
        }
        if (val === activeGatePw) {
          fails = 0;
          return null;
        }
        fails += 1;
        const rem = Math.max(0, 3 - fails);
        if (rem === 0) {
          locked = true;
          return jsonRes({ error: 'Too many failed password attempts. Assigning Owner/Admin is locked for 15 minutes.', code: 'ROLE_AUTH_LOCKED', locked: true, attemptsRemaining: 0, retryAfter: 900 }, 423);
        }
        return jsonRes({ error: 'Incorrect password. ' + rem + ' attempt(s) left before lock.', code: 'ROLE_AUTH_INVALID', locked: false, attemptsRemaining: rem }, 403);
      };

      if (pathname === '/api/team/role-auth-status') {
        return jsonRes({ locked, attemptsRemaining: locked ? 0 : (3 - fails), retryAfter: locked ? 900 : 0, fails });
      }
      if (pathname === '/api/team/role-auth-password' && method === 'GET') {
        return jsonRes({ ok: true, password: activeGatePw, source: 'settings' });
      }
      if (pathname === '/api/team/role-auth-password' && method === 'POST') {
        if (body && body.currentPassword != null) {
          const authFail = checkPw(body.currentPassword);
          if (authFail) return authFail;
        }
        activeGatePw = body.newPassword;
        return jsonRes({ ok: true, message: 'Role guard password updated.' });
      }
      if (pathname === '/api/team/role' && method === 'POST') {
        if (body.role === 'owner' || body.role === 'admin') {
          const authFail = checkPw(body && body.confirmPassword);
          if (authFail) return authFail;
        }
        roleCalls.push(body);
        const m = membersPayload.find((x) => x.id === body.userId) || membersPayload[1];
        m.role = body.role;
        m.roleLabel = body.role === 'owner' ? 'Owner' : 'Editor';
        return jsonRes({ member: m });
      }
      if (pathname === '/api/auth/register' && method === 'POST') {
        if (body.role === 'owner' || body.role === 'admin') {
          const authFail = checkPw(body && body.confirmPassword);
          if (authFail) return authFail;
        }
        registerCalls.push(body);
        return jsonRes({ member: { id: 'm-new', ...body } }, 201);
      }
      if (pathname === '/api/team/bulk' && method === 'POST') {
        if (body.action === 'role' && (body.role === 'owner' || body.role === 'admin')) {
          const authFail = checkPw(body && body.confirmPassword);
          if (authFail) return authFail;
        }
        bulkCalls.push(body);
        return jsonRes({ ok: true, results: body.userIds.map((id) => ({ id, ok: true })) });
      }
      if (pathname === '/api/auth/profile' && method === 'POST') {
        return jsonRes({ user: { id: 'u-owner', name: body.name || 'Workspace Owner', email: 'owner@ktm.example', role: 'owner', roleLabel: 'Owner', department: body.department || 'Management', isAdmin: false, fullAccess: true, canWrite: true, canManageTeam: true, seesAll: true } });
      }
      return null;
    }
  });

  try {
    window.QSDash.showSettings('team');
    await new Promise((r) => setTimeout(r, 60));

    // 0. DevTools Console helpers getRoleGuardPassword() & setRoleGuardPassword('newPassword')
    assert.equal(await window.getRoleGuardPassword(), 'Secret!123');
    const rot1 = await window.setRoleGuardPassword('AdminPass!789');
    assert.equal(rot1.ok, true);
    assert.equal(await window.getRoleGuardPassword(), 'AdminPass!789');
    const rot = await window.QSRoleAuth.setPassword('AdminPass!789', 'Updated!456');
    assert.equal(rot.ok, true);
    assert.equal(activeGatePw, 'Updated!456');

    // 1. Selecting 'admin' in team row opens #roleAuthDialog; cancelling reverts select back to 'sales'
    const sel = document.querySelector('select.team-role-select[data-team-user="m-sales"]');
    sel.value = 'admin';
    sel.dispatchEvent(new window.Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 30));
    const dlg = document.getElementById('roleAuthDialog');
    assert.equal(dlg.hasAttribute('open'), true);
    assert.equal(document.getElementById('raAttemptsBadge').textContent.trim(), '3 attempts left');
    document.getElementById('raCancel').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(dlg.hasAttribute('open'), false);
    assert.equal(sel.value, 'sales');
    assert.equal(roleCalls.length, 0);

    // 2. Owner profile save changing ONLY name/department skips #roleAuthDialog
    document.getElementById('profileName').value = 'Workspace Owner Updated';
    document.getElementById('btnSaveProfile').click();
    await new Promise((r) => setTimeout(r, 20));
    document.getElementById('cfOk').click();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(dlg.hasAttribute('open'), false);

    // 3. Re-select 'admin', 1 wrong password -> "2 attempts left", then new rotated password succeeds!
    const sel2 = document.querySelector('select.team-role-select[data-team-user="m-sales"]');
    sel2.value = 'admin';
    sel2.dispatchEvent(new window.Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 30));
    document.getElementById('raPassword').value = 'wrong-1';
    document.getElementById('raConfirm').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(dlg.hasAttribute('open'), true);
    assert.equal(document.getElementById('raAttemptsBadge').textContent.trim(), '2 attempts left');
    document.getElementById('raPassword').value = 'Updated!456';
    document.getElementById('raConfirm').click();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(dlg.hasAttribute('open'), false);
    assert.equal(roleCalls.length, 1);
    assert.equal(roleCalls[0].confirmPassword, 'Updated!456');

    // 4. Add Member with 'admin' opens #roleAuthDialog and passes confirmPassword
    document.getElementById('btnAddMember').click();
    document.getElementById('amName').value = 'Second Admin';
    document.getElementById('amEmail').value = 'admin2@ktm.example';
    document.getElementById('amPassword').value = 'MemberPass!123';
    document.getElementById('amRole').value = 'admin';
    document.getElementById('amSave').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(dlg.hasAttribute('open'), true);
    document.getElementById('raPassword').value = 'Updated!456';
    document.getElementById('raConfirm').click();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(registerCalls.length, 1);
    assert.equal(registerCalls[0].confirmPassword, 'Updated!456');

    // 5. Bulk Role -> 'admin' fails 3 times -> popup enters LOCKED state and hides password input
    const cb = document.querySelector('input.team-bulk-check[data-bulk-id="m-viewer"]');
    cb.checked = true;
    cb.dispatchEvent(new window.Event('change', { bubbles: true }));
    document.querySelector('[data-bulk-action="role"]').click();
    await new Promise((r) => setTimeout(r, 20));
    document.getElementById('bulkRoleSelect').value = 'admin';
    document.getElementById('brApply').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(dlg.hasAttribute('open'), true);

    for (const [pw, expectedBadge] of [['x1', '2 attempts left'], ['x2', '1 attempt left'], ['x3', 'Locked']]) {
      document.getElementById('raPassword').value = pw;
      document.getElementById('raConfirm').click();
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(document.getElementById('raAttemptsBadge').textContent.trim(), expectedBadge);
    }
    assert.equal(document.getElementById('raInputRow').hidden, true);
    assert.equal(document.getElementById('raConfirm').hidden, true);
    assert.equal(bulkCalls.length, 0);
    document.getElementById('raCancel').click();
    await new Promise((r) => setTimeout(r, 20));

    // 6. Opening again after lock immediately shows locked screen
    const sel3 = document.querySelector('select.team-role-select[data-team-user="m-viewer"]');
    sel3.value = 'admin';
    sel3.dispatchEvent(new window.Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(dlg.hasAttribute('open'), true);
    assert.equal(document.getElementById('raAttemptsBadge').textContent.trim(), 'Locked');
    assert.equal(document.getElementById('raInputRow').hidden, true);
    document.getElementById('raCancel').click();
  } finally {
    dom.window.close();
  }
});

test('Worker & Local Server support assignable Admin role, auto fullAccess, custom Admin/Owner normalization, and hierarchy protection', async () => {
  const { sqlite, DB } = openWorkerDb();
  const gateEnv = { ROLE_ELEVATE_PASSWORD_HASH: hashPassword('GateTest!2026') };
  try {
    seedWorkerUsers(sqlite);

    // Health + team/members advertise assignable 'admin' role
    const health = await callWorker(DB, null, 'GET', 'health', undefined, gateEnv);
    assert.ok(health.json.features.roles.includes('admin'));
    const team = await callWorker(DB, 'tok-u-admin', 'GET', 'team/members', undefined, gateEnv);
    assert.ok(team.json.roles.some((r) => r.id === 'admin' && r.canManageTeam === true));
    assert.equal(team.json.members.find((m) => m.id === 'u-admin').isSystemAdmin, true);
    assert.equal(team.json.members.find((m) => m.id === 'u-owner').isSystemAdmin, false);

    // Registering a new member with role='admin' requires confirmPassword and grants fullAccess + admin permissions
    assert.equal((await callWorker(DB, 'tok-u-admin', 'POST', 'auth/register', { name: 'New Admin', email: 'newadmin@ktm.example', password: 'Password!123', role: 'admin', department: 'Management' }, gateEnv)).status, 403);
    const regAdmin = await callWorker(DB, 'tok-u-admin', 'POST', 'auth/register', { name: 'New Admin', email: 'newadmin@ktm.example', password: 'Password!123', role: 'admin', department: 'Management', confirmPassword: 'GateTest!2026' }, gateEnv);
    assert.equal(regAdmin.status, 201);
    assert.equal(regAdmin.json.member.role, 'admin');
    assert.equal(regAdmin.json.member.isAdmin, true);
    assert.equal(regAdmin.json.member.isSystemAdmin, false);
    assert.equal(regAdmin.json.member.fullAccess, true);
    assert.equal(regAdmin.json.member.canManageTeam, true);

    // Typing custom title 'Admin' normalizes to role='admin' after password verification
    const customAdmin = await callWorker(DB, 'tok-u-admin', 'POST', 'team/role', { userId: 'u-sales-plain', role: 'custom', title: 'Admin', confirmPassword: 'GateTest!2026' }, gateEnv);
    assert.equal(customAdmin.status, 200);
    assert.equal(customAdmin.json.member.role, 'admin');
    assert.equal(customAdmin.json.member.roleCustom, null);
    assert.equal(customAdmin.json.member.fullAccess, true);

    // Promoted Admin can see all proposals & manage team, and System Admin can demote via bulk
    const promotedProps = await callWorker(DB, 'tok-u-sales-plain', 'GET', 'proposals', undefined, gateEnv);
    assert.equal(promotedProps.json.proposals.length, 2);
    const bulkDemote = await callWorker(DB, 'tok-u-admin', 'POST', 'team/bulk', { userIds: ['u-sales-plain'], action: 'role', role: 'sales' }, gateEnv);
    assert.equal(bulkDemote.status, 200);
    assert.equal(bulkDemote.json.results[0].ok, true);

    // Bulk promote to 'admin' requires password and succeeds with fullAccess=true
    const bulkAdminFail = await callWorker(DB, 'tok-u-admin', 'POST', 'team/bulk', { userIds: ['u-sales-plain'], action: 'role', role: 'admin' }, gateEnv);
    assert.equal(bulkAdminFail.status, 403);
    const bulkAdminOk = await callWorker(DB, 'tok-u-admin', 'POST', 'team/bulk', { userIds: ['u-sales-plain'], action: 'role', role: 'admin', confirmPassword: 'GateTest!2026' }, gateEnv);
    assert.equal(bulkAdminOk.status, 200);
    assert.equal((await callWorker(DB, 'tok-u-sales-plain', 'GET', 'auth/me', undefined, gateEnv)).json.user.fullAccess, true);

    // Owner cannot demote, bulk-change, delete, or reset password on promoted Admin
    assert.equal((await callWorker(DB, 'tok-u-owner', 'POST', 'team/bulk', { userIds: ['u-sales-plain'], action: 'role', role: 'viewer' }, gateEnv)).json.results[0].error, 'Only Admin can change another Admin');
    assert.equal((await callWorker(DB, 'tok-u-owner', 'POST', 'team/bulk', { userIds: ['u-sales-plain'], action: 'delete' }, gateEnv)).json.results[0].error, 'Only Admin can remove another Admin');
  } finally {
    sqlite.close();
  }

  // Local Server parity check
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-admin-assign-local-'));
  const now = '2026-11-21T10:00:00.000Z';
  const pwHash = hashLocalPassword('TestPass!123');
  const dbJson = {
    users: [
      { id: 'u-admin', email: 'rushidhumal.04@gmail.com', name: 'Rushi Dhumal', password_hash: pwHash, role: 'admin', role_custom: null, department: 'Super Admin', is_admin: 1, full_access: 1, phone: '', profile_done: 1, created_at: now, updated_at: now },
      { id: 'u-owner', email: 'owner@ktm.example', name: 'Workspace Owner', password_hash: pwHash, role: 'owner', role_custom: null, department: 'Management', is_admin: 0, full_access: 1, phone: '', profile_done: 1, created_at: now, updated_at: now },
      { id: 'u-sales', email: 'sales@ktm.example', name: 'Sales Rep', password_hash: pwHash, role: 'sales', role_custom: null, department: 'Civil Engineer', is_admin: 0, full_access: 0, phone: '', profile_done: 1, created_at: now, updated_at: now }
    ],
    sessions: [
      { token: 'tok-u-admin', user_id: 'u-admin', expires_at: '2099-01-01T00:00:00.000Z', created_at: now },
      { token: 'tok-u-owner', user_id: 'u-owner', expires_at: '2099-01-01T00:00:00.000Z', created_at: now }
    ],
    proposals: [], customers: [], tasks: [], notifications: [], activity_logs: []
  };
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify(dbJson, null, 2));

  const { origin, child } = await startLocalServer(dataDir, { ROLE_ELEVATE_PASSWORD_HASH: hashPassword('GateTest!2026') });
  const hit = async (token, method, p, body) => {
    const res = await fetch(origin + '/api/' + p, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { 'X-QS-Session': token } : {}) },
      ...(body !== undefined && method !== 'GET' ? { body: JSON.stringify(body) } : {})
    });
    return { status: res.status, json: await res.json() };
  };
  try {
    const reg = await hit('tok-u-admin', 'POST', 'auth/register', { name: 'Local Admin', email: 'la@ktm.example', password: 'Password!123', role: 'admin', department: 'Technical', confirmPassword: 'GateTest!2026' });
    assert.equal(reg.status, 201);
    assert.equal(reg.json.member.role, 'admin');
    assert.equal(reg.json.member.fullAccess, true);
    assert.equal(reg.json.member.isSystemAdmin, false);

    assert.equal((await hit('tok-u-owner', 'POST', 'team/role', { userId: reg.json.member.id, role: 'sales' })).status, 403);
    assert.equal((await hit('tok-u-owner', 'POST', 'team/reset-password', { userId: reg.json.member.id, newPassword: 'Hijack!999' })).status, 403);
    assert.equal((await hit('tok-u-admin', 'POST', 'team/role', { userId: reg.json.member.id, role: 'sales' })).status, 200);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Dashboard UI renders Admin option, role+dept cells, Admin header chip with dept, and auto-checks Full Access', async () => {
  const accessCalls = [];
  const registerCalls = [];
  const membersPayload = [
    { id: 'u-sysadmin', name: 'Rushi Dhumal', email: 'rushidhumal.04@gmail.com', role: 'admin', roleLabel: 'Admin', department: 'Super Admin', isAdmin: true, isSystemAdmin: true, fullAccess: true, canManageTeam: true },
    { id: 'u-promoted', name: 'Civil Admin', email: 'cadmin@ktm.example', role: 'admin', roleLabel: 'Admin', department: 'Civil Engineer', isAdmin: true, isSystemAdmin: false, fullAccess: true, canManageTeam: true },
    { id: 'u-sales-fa', name: 'Field Sales', email: 'field@ktm.example', role: 'sales', roleLabel: 'Editor', department: 'Sales', isAdmin: false, isSystemAdmin: false, fullAccess: true, canManageTeam: false }
  ];

  // 1. Promoted Admin logs in: header chip displays 'Admin · Civil Engineer' and Team table keeps promoted Admin editable while System Admin stays permanent
  const { dom, window, document } = await mountDashboardDom({
    userPayload: {
      id: 'u-promoted',
      name: 'Civil Admin',
      email: 'cadmin@ktm.example',
      role: 'admin',
      roleLabel: 'Admin',
      department: 'Civil Engineer',
      isAdmin: true,
      isSystemAdmin: false,
      fullAccess: true,
      canWrite: true,
      canManageTeam: true,
      seesAll: true
    },
    membersPayload,
    onApi: async (method, pathname, body, jsonRes) => {
      if (pathname === '/api/auth/register' && method === 'POST') {
        registerCalls.push(body);
        return jsonRes({ member: { id: 'm-admin-new', ...body, role: 'admin', isAdmin: true, isSystemAdmin: false, fullAccess: true } }, 201);
      }
      if (pathname === '/api/team/access' && method === 'POST') {
        accessCalls.push(body);
        return jsonRes({ ok: true, fullAccess: !!body.fullAccess });
      }
      if (pathname === '/api/team/role-auth-status') {
        return jsonRes({ locked: false, attemptsRemaining: 3, retryAfter: 0 });
      }
      return null;
    }
  });
  try {
    assert.equal(document.getElementById('chipRole').textContent.trim(), 'Admin · Civil Engineer');
    window.QSDash.showSettings('team');
    await new Promise((r) => setTimeout(r, 60));

    // Both Add Member and Bulk Role selects include 'admin'
    assert.ok([...document.querySelectorAll('#amRole option')].some((o) => o.value === 'admin'));
    assert.ok([...document.querySelectorAll('#bulkRoleSelect option')].some((o) => o.value === 'admin'));

    // System Admin shows 'Admin (permanent)' and stays locked; promoted Admin is editable for Admin viewer
    assert.equal(document.querySelector('tr[data-member="u-sysadmin"] .team-perm-label').textContent.trim(), 'Admin (permanent)');
    const promotedRoleSel = document.querySelector('tr[data-member="u-promoted"] .team-role-select');
    assert.ok(promotedRoleSel);
    assert.equal(promotedRoleSel.value, 'admin');

    // Role column renders true role badge + department sub-label cleanly (and skips redundant All proposals on Admin)
    const promotedCell = document.querySelector('tr[data-member="u-promoted"] .team-role-cell');
    assert.equal(promotedCell.querySelector('.badge-dept').textContent.trim(), 'Admin');
    assert.equal(promotedCell.querySelector('.team-dept-sub').textContent.trim(), 'Civil Engineer');
    assert.equal(promotedCell.querySelector('.badge-full-view'), null);

    const salesFaCell = document.querySelector('tr[data-member="u-sales-fa"] .team-role-cell');
    assert.equal(salesFaCell.querySelector('.badge-dept').textContent.trim(), 'Editor');
    assert.equal(salesFaCell.querySelector('.team-dept-sub').textContent.trim(), 'Sales');
    assert.ok(salesFaCell.querySelector('.badge-full-view'));

    // Add Member: picking 'admin' auto-checks and disables #amFullAccess and skips redundant setTeamAccess
    document.getElementById('btnAddMember').click();
    const amRole = document.getElementById('amRole');
    const amFa = document.getElementById('amFullAccess');
    amRole.value = 'admin';
    amRole.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(amFa.checked, true);
    assert.equal(amFa.disabled, true);

    document.getElementById('amName').value = 'Third Admin';
    document.getElementById('amEmail').value = 'a3@ktm.example';
    document.getElementById('amPassword').value = 'MemberPass!123';
    document.getElementById('amSave').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.match(document.getElementById('raSub').textContent, /Assigning Admin role/);
    document.getElementById('raPassword').value = 'GateTest!2026';
    document.getElementById('raConfirm').click();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(registerCalls.length, 1);
    assert.equal(registerCalls[0].role, 'admin');
    assert.equal(accessCalls.length, 0);
  } finally {
    dom.window.close();
  }

  // 2. Owner cannot edit promoted Admin in UI -> shows 'Admin (Admin only)'
  const { dom: ownerDom, window: ownerWin, document: ownerDoc } = await mountDashboardDom({
    userPayload: {
      id: 'u-owner',
      name: 'Workspace Owner',
      email: 'owner@ktm.example',
      role: 'owner',
      roleLabel: 'Owner',
      department: 'Management',
      isAdmin: false,
      isSystemAdmin: false,
      fullAccess: true,
      canWrite: true,
      canManageTeam: true,
      seesAll: true
    },
    membersPayload
  });
  try {
    ownerWin.QSDash.showSettings('team');
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(ownerDoc.querySelector('tr[data-member="u-promoted"] .team-perm-label').textContent.trim(), 'Admin (Admin only)');
    assert.equal(ownerDoc.querySelector('tr[data-member="u-sysadmin"] .team-perm-label').textContent.trim(), 'Admin (permanent)');
  } finally {
    ownerDom.window.close();
  }
});

test('Worker repairs legacy 016 activity_logs FK trap, ensures schema on missing DBs, logs workspace actions, and returns portal events parity', async () => {
  const { sqlite, DB } = openWorkerDb();
  try {
    seedWorkerUsers(sqlite);
    // Simulate a production D1 DB that had migration 016's broken NOT NULL REFERENCES users(id) ON DELETE SET NULL
    sqlite.exec('DROP TABLE IF EXISTS activity_logs');
    sqlite.exec(`
      CREATE TABLE activity_logs (
        id          TEXT PRIMARY KEY,
        actor_id    TEXT NOT NULL REFERENCES users(id) ON DELETE SET NULL,
        actor_name  TEXT NOT NULL DEFAULT '',
        actor_email TEXT NOT NULL DEFAULT '',
        action      TEXT NOT NULL,
        target_type TEXT NOT NULL DEFAULT '',
        target_id   TEXT NOT NULL DEFAULT '',
        target_name TEXT NOT NULL DEFAULT '',
        detail      TEXT NOT NULL DEFAULT '',
        ip          TEXT NOT NULL DEFAULT '',
        created_at  TEXT NOT NULL
      )
    `);
    sqlite.prepare(`
      INSERT INTO activity_logs (id, actor_id, actor_name, actor_email, action, target_type, target_id, target_name, detail, ip, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('act_legacy_1', 'u-sales-plain', 'Plain Sales', 'sales@ktm.example', 'proposal.created', 'proposal', 'p-1', 'Legacy Quote', 'Ref 1', '127.0.0.1', '2026-11-20T10:00:00.000Z');

    // Also confirm creating a proposal + status update + task works & writes activity_logs without breaking user deletion
    const createdProp = await callWorker(DB, 'tok-u-sales-plain', 'POST', 'proposals', {
      title: 'Solar Plant 15 kWp',
      customerName: 'Apex Steel',
      capacity: 15
    });
    assert.equal(createdProp.status, 201);
    const propId = createdProp.json.proposal.id;

    // Deleting the user who had a legacy activity_logs row MUST NOT fail with NOT NULL constraint error
    const delUser = await callWorker(DB, 'tok-u-owner', 'DELETE', 'team/members/u-sales-plain');
    assert.equal(delUser.status, 200);
    assert.equal(delUser.json.ok, true);

    // Owner checks /api/activity?limit=50 (Settings -> Activity Log) — preserves legacy row AND new proposal row
    const audit = await callWorker(DB, 'tok-u-owner', 'GET', 'activity?limit=50');
    assert.equal(audit.status, 200);
    assert.equal(audit.json.error, undefined);
    assert.ok(audit.json.entries.some((e) => e.id === 'act_legacy_1'));
    assert.ok(audit.json.entries.some((e) => e.action === 'proposal.created' && e.targetId === propId));
    assert.ok(audit.json.entries.some((e) => e.action === 'member.deleted' && e.targetId === 'u-sales-plain'));

    // Sales user must be denied admin activity log (403), while Customer activity works
    const forbidden = await callWorker(DB, 'tok-u-sales-fa', 'GET', 'activity?limit=50');
    assert.equal(forbidden.status, 403);

    // Publish a version & open portal link on an owner proposal so real portal_events exist
    const ownerProp = await callWorker(DB, 'tok-u-owner', 'POST', 'proposals', {
      title: 'Apex Steel 25 kWp',
      customerName: 'Apex Steel',
      capacity: 25
    });
    assert.equal(ownerProp.status, 201);
    const ownerPropId = ownerProp.json.proposal.id;
    const pubRes = await callWorker(DB, 'tok-u-owner', 'POST', `proposals/${ownerPropId}/publish`, { versionLabel: '1.0' });
    assert.equal(pubRes.status, 201);
    const linkRes = await callWorker(DB, 'tok-u-owner', 'POST', `proposals/${ownerPropId}/links`, { label: 'Primary link' });
    assert.equal(linkRes.status, 201);
    const portalOpen = await callWorker(DB, null, 'GET', `portal/proposal?t=${encodeURIComponent(linkRes.json.rawToken)}`);
    assert.equal(portalOpen.status, 200);
    const portalFeed = await callWorker(DB, 'tok-u-owner', 'GET', 'activity');
    assert.equal(portalFeed.status, 200);
    assert.ok(Array.isArray(portalFeed.json.events));
    assert.ok(Array.isArray(portalFeed.json.activity));
    assert.equal(portalFeed.json.events.length, portalFeed.json.activity.length);
    const ev = portalFeed.json.events.find((x) => x.proposalId === ownerPropId && x.type === 'published');
    assert.ok(ev);
    assert.match(ev.proposalTitle, /Apex Steel|Solar/);

    // Admin stats work cleanly even if activity_logs was previously missing/repaired
    const stats = await callWorker(DB, 'tok-u-owner', 'GET', 'admin/stats');
    assert.equal(stats.status, 200);
    assert.ok(stats.json.members >= 3);
    assert.ok(stats.json.activityToday >= 3);
  } finally {
    sqlite.close();
  }
});

test('Dashboard separates Customer activity (#activityBody) from Settings Activity Log (#activityLogBody) without duplicate IDs or nav hijacking', async () => {
  let activityLogRequested = 0;
  const { dom, document } = await mountDashboardDom({
    userPayload: {
      id: 'u-owner',
      name: 'Workspace Owner',
      email: 'owner@ktm.example',
      role: 'owner',
      roleLabel: 'Owner',
      department: 'Management',
      isAdmin: false,
      fullAccess: true,
      canWrite: true,
      canManageTeam: true,
      seesAll: true
    },
    onApi: async (method, urlPath, _body, jsonRes) => {
      if (urlPath === '/api/activity') {
        return jsonRes({
          events: [
            {
              id: 'ev_cust_1',
              type: 'link_opened',
              proposalId: 'prp_demo',
              proposalTitle: 'Sharma Solar 10 kWp',
              createdAt: '2026-11-21T09:15:00.000Z',
              meta: {}
            }
          ]
        });
      }
      return null;
    }
  });
  try {
    // 1. No duplicate #activityBody or duplicate data-panel="activity" in DOM
    assert.equal(document.querySelectorAll('#activityBody').length, 1);
    assert.equal(document.querySelectorAll('#activityLogBody').length, 1);
    assert.equal(document.querySelectorAll('.nav-item[data-panel="activity"]').length, 1);
    assert.equal(document.querySelectorAll('.nav-item[data-settings-nav="activity"]').length, 1);

    // Override fetch to distinguish /api/activity?limit=100 vs /api/activity
    const origFetch = dom.window.fetch;
    dom.window.fetch = async (url, init = {}) => {
      const u = new URL(String(url), 'https://studio.test');
      if (u.pathname === '/api/activity' && u.searchParams.has('limit')) {
        activityLogRequested += 1;
        const payload = {
          entries: [
            {
              id: 'act_ui_1',
              actorName: 'Workspace Owner',
              actorEmail: 'owner@ktm.example',
              action: 'proposal.published',
              targetName: 'Sharma Solar 10 kWp',
              detail: 'v1.0',
              ip: '203.0.113.5',
              createdAt: '2026-11-21T09:20:00.000Z'
            }
          ]
        };
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          async json() { return payload; },
          async text() { return JSON.stringify(payload); }
        };
      }
      return origFetch(url, init);
    };

    // 2. Clicking Customer activity opens #panel-activity and renders #activityBody (NOT Settings)
    const customerNav = document.querySelector('.nav-item[data-panel="activity"]');
    customerNav.click();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(document.getElementById('panel-activity').classList.contains('on'), true);
    assert.equal(document.getElementById('panel-settings').classList.contains('on'), false);
    assert.match(document.getElementById('activityBody').textContent, /Link opened/);
    assert.match(document.getElementById('activityBody').textContent, /Sharma Solar 10 kWp/);
    assert.equal(activityLogRequested, 0);

    // 3. Clicking #navActivity opens Settings -> Activity Log (#activityCard) and renders #activityLogBody
    const adminLogNav = document.getElementById('navActivity');
    adminLogNav.click();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(document.getElementById('panel-settings').classList.contains('on'), true);
    assert.equal(document.getElementById('activityCard').hidden, false);
    assert.equal(adminLogNav.classList.contains('on'), true);
    assert.equal(customerNav.classList.contains('on'), false);
    assert.equal(activityLogRequested, 1);
    assert.match(document.getElementById('activityLogBody').textContent, /Quotation published/);
    assert.match(document.getElementById('activityLogBody').textContent, /Sharma Solar 10 kWp/);
    assert.equal(document.getElementById('activityPill').textContent.trim(), '1 entry');

    // 4. Overview Latest Customer Signals receives events when backend only returns { events }
    assert.match(document.getElementById('homeBody').textContent, /Opened the quotation/);
  } finally {
    dom.window.close();
  }

  // 5. Non-manager (sales) clicking Customer activity also opens #panel-activity cleanly
  const { dom: salesDom, document: salesDoc } = await mountDashboardDom({
    userPayload: {
      id: 'u-sales-act',
      name: 'Sales Rep',
      email: 'sales.act@ktm.example',
      role: 'sales',
      roleLabel: 'Sales',
      department: 'Sales',
      isAdmin: false,
      fullAccess: false,
      canWrite: true,
      canManageTeam: false,
      seesAll: false
    },
    onApi: async (_m, urlPath, _b, jsonRes) => {
      if (urlPath === '/api/activity') {
        return jsonRes({
          events: [{ id: 'ev_s1', type: 'pdf_download_requested', proposalId: 'p1', proposalTitle: 'Sales Deal 5 kWp', createdAt: '2026-11-21T10:00:00.000Z', meta: {} }]
        });
      }
      return null;
    }
  });
  try {
    salesDoc.querySelector('.nav-item[data-panel="activity"]').click();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(salesDoc.getElementById('panel-activity').classList.contains('on'), true);
    assert.match(salesDoc.getElementById('activityBody').textContent, /PDF download requested/);
    assert.match(salesDoc.getElementById('activityBody').textContent, /Sales Deal 5 kWp/);
  } finally {
    salesDom.window.close();
  }
});

test('Worker auto-creates activity_logs on unmigrated DB, repairs users_old FK ref, and ignores proposal autosaves without status change', async () => {
  const { sqlite, DB } = openWorkerDb();
  try {
    seedWorkerUsers(sqlite);
    sqlite.exec('DROP TABLE IF EXISTS activity_logs');

    // Stats & audit read work even when activity_logs table did not exist yet
    const stats0 = await callWorker(DB, 'tok-u-owner', 'GET', 'admin/stats');
    assert.equal(stats0.status, 200);
    assert.equal(stats0.json.activityToday, 0);

    const created = await callWorker(DB, 'tok-u-owner', 'POST', 'proposals', { title: 'Autosave Test 5 kWp', customerName: 'Rao Solar', capacity: 5 });
    assert.equal(created.status, 201);
    const id = created.json.proposal.id;

    // Autosave PUT without status change should NOT spam activity_logs
    const autosave = await callWorker(DB, 'tok-u-owner', 'PUT', `proposals/${id}`, { title: 'Autosave Test 6 kWp' });
    assert.equal(autosave.status, 200);

    // Explicit status change SHOULD log proposal.status_changed
    const statusChange = await callWorker(DB, 'tok-u-owner', 'PUT', `proposals/${id}`, { status: 'ready' });
    assert.equal(statusChange.status, 200);

    const logs = await callWorker(DB, 'tok-u-owner', 'GET', 'activity?limit=50');
    assert.equal(logs.status, 200);
    assert.equal(logs.json.entries.filter((e) => e.action === 'proposal.status_changed').length, 1);
    assert.equal(logs.json.entries.filter((e) => e.targetId === id).length, 2); // created + status_changed only

    // Also test repairing a table that still points to "users_old" (from migration 015 rename)
    const { sqlite: s2, DB: db2 } = openWorkerDb();
    try {
      seedWorkerUsers(s2);
      s2.exec('DROP TABLE IF EXISTS activity_logs');
      s2.exec(`CREATE TABLE activity_logs (
        id TEXT PRIMARY KEY,
        actor_id TEXT DEFAULT '' REFERENCES "users_old"(id) ON DELETE SET NULL,
        actor_name TEXT NOT NULL DEFAULT '',
        actor_email TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL,
        target_type TEXT NOT NULL DEFAULT '',
        target_id TEXT NOT NULL DEFAULT '',
        target_name TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT '',
        ip TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      )`);
      const repairedProp = await callWorker(db2, 'tok-u-owner', 'POST', 'proposals', { title: 'Repaired FK Quote', customerName: 'FK Test', capacity: 3 });
      assert.equal(repairedProp.status, 201);
      const repairedLogs = await callWorker(db2, 'tok-u-owner', 'GET', 'activity?limit=10');
      assert.equal(repairedLogs.status, 200);
      assert.ok(repairedLogs.json.entries.some((e) => e.action === 'proposal.created' && e.targetId === repairedProp.json.proposal.id));
    } finally {
      s2.close();
    }
  } finally {
    sqlite.close();
  }
});

test('14. Active Sessions Force Logout works cleanly across Worker & Local Server (including legacy ellipsis & prefix validation)', async () => {
  // Worker tests
  const { sqlite, DB } = openWorkerDb();
  try {
    seedWorkerUsers(sqlite);
    sqlite.prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run('abcdef1234567890abcdef1234567890', 'u-viewer', '2099-01-01T00:00:00.000Z', '2026-11-21T11:00:00.000Z');
    sqlite.prepare("UPDATE users SET role = 'custom', role_custom = 'CAD Lead' WHERE id = 'u-sales-plain'").run();

    // Non-manager denied
    assert.equal((await callWorker(DB, 'tok-u-sales-plain', 'GET', 'sessions')).status, 403);
    assert.equal((await callWorker(DB, 'tok-u-sales-plain', 'DELETE', 'sessions/abcdef1234567890')).status, 403);

    const list = await callWorker(DB, 'tok-u-owner', 'GET', 'sessions');
    assert.equal(list.status, 200);
    const selfSess = list.json.sessions.find((s) => s.userId === 'u-owner');
    const customSess = list.json.sessions.find((s) => s.userId === 'u-sales-plain');
    const viewerLongSess = list.json.sessions.find((s) => s.tokenPrefix === 'abcdef1234567890');
    assert.equal(selfSess.isCurrent, true);
    assert.equal(customSess.isCurrent, false);
    assert.equal(customSess.userRoleCustom, 'CAD Lead');
    assert.ok(viewerLongSess, 'long session returns 16-char tokenPrefix');
    assert.equal(viewerLongSess.token, 'abcdef12…');

    // Validation & ambiguity guards
    assert.equal((await callWorker(DB, 'tok-u-owner', 'DELETE', 'sessions/abc')).status, 400);
    assert.equal((await callWorker(DB, 'tok-u-owner', 'DELETE', 'sessions/deadbeef99')).status, 404);
    assert.equal((await callWorker(DB, 'tok-u-owner', 'DELETE', 'sessions/tok-u-')).status, 409);

    // Delete via tokenPrefix works
    const delPrefix = await callWorker(DB, 'tok-u-owner', 'DELETE', `sessions/${encodeURIComponent(viewerLongSess.tokenPrefix)}`);
    assert.equal(delPrefix.status, 200);
    assert.equal(delPrefix.json.ok, true);
    assert.equal(delPrefix.json.self, false);

    // Delete via legacy ellipsis-suffixed display token also works
    const delEllipsis = await callWorker(DB, 'tok-u-owner', 'DELETE', 'sessions/' + encodeURIComponent('tok-u-viewer…'));
    assert.equal(delEllipsis.status, 200);
    assert.equal(delEllipsis.json.ok, true);

    const remaining = await callWorker(DB, 'tok-u-owner', 'GET', 'sessions');
    assert.equal(remaining.json.sessions.filter((s) => s.userId === 'u-viewer').length, 0);
  } finally {
    sqlite.close();
  }

  // Local server parity
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-sessions-local-'));
  const now = '2026-11-21T10:00:00.000Z';
  const pwHash = hashPassword('TestPass!123');
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({
    users: [
      { id: 'u-owner', email: 'owner@ktm.example', name: 'Owner', password_hash: pwHash, role: 'owner', role_custom: null, is_admin: 0, full_access: 1, created_at: now, updated_at: now },
      { id: 'u-viewer', email: 'viewer@ktm.example', name: 'Viewer', password_hash: pwHash, role: 'viewer', role_custom: 'Trainee', is_admin: 0, full_access: 0, created_at: now, updated_at: now }
    ],
    sessions: [
      { token: 'owner-sess-111122223333', user_id: 'u-owner', expires_at: '2099-01-01T00:00:00.000Z', created_at: now },
      { token: 'viewer-sess-aaaa1111bbbb', user_id: 'u-viewer', expires_at: '2099-01-01T00:00:00.000Z', created_at: '2026-11-21T11:00:00.000Z' }
    ],
    proposals: [], customers: [], versions: [], tokens: [], events: [], sends: [], tasks: [], notifications: [], gallery: [], activity_logs: []
  }));
  const { origin, child } = await startLocalServer(dataDir);
  try {
    const listRes = await fetch(`${origin}/api/sessions`, {
      headers: { Authorization: 'Bearer owner-sess-111122223333' }
    });
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.sessions.length, 2);
    assert.equal(listJson.sessions[0].userId, 'u-viewer'); // newest first
    assert.equal(listJson.sessions[0].userRoleCustom, 'Trainee');
    assert.equal(listJson.sessions[0].isCurrent, false);
    assert.equal(listJson.sessions[1].isCurrent, true);

    const delRes = await fetch(`${origin}/api/sessions/${encodeURIComponent(listJson.sessions[0].token)}`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer owner-sess-111122223333' }
    });
    assert.equal(delRes.status, 200);
    assert.equal((await delRes.json()).ok, true);

    const afterList = await (await fetch(`${origin}/api/sessions`, {
      headers: { Authorization: 'Bearer owner-sess-111122223333' }
    })).json();
    assert.equal(afterList.sessions.length, 1);
    assert.equal(afterList.sessions[0].isCurrent, true);
  } finally {
    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('15. Bulk delete cleans up owned records/kudos, Departments list matches frontend, and legacy users schema self-heals', async () => {
  // Worker tests
  const { sqlite, DB } = openWorkerDb();
  try {
    seedWorkerUsers(sqlite);
    const now = '2026-11-21T10:00:00.000Z';
    sqlite.prepare('INSERT INTO member_likes (liker_id, target_id, created_at) VALUES (?, ?, ?)').run('u-sales-plain', 'u-viewer', now);
    sqlite.prepare('INSERT INTO member_likes (liker_id, target_id, created_at) VALUES (?, ?, ?)').run('u-owner', 'u-sales-plain', now);
    sqlite.prepare("INSERT INTO gallery (id, store_key, file_name, mime, caption, category, size, created_by, created_at) VALUES ('gal-1', 'k1', 'x.jpg', 'image/jpeg', 'Site', 'site', 10, 'u-sales-plain', ?)").run(now);
    sqlite.prepare("INSERT INTO password_resets (id, user_id, code_hash, expires_at, created_at) VALUES ('pr-1', 'u-sales-plain', 'h', '2099-01-01T00:00:00.000Z', ?)").run(now);

    // Departments include canonical 8 EPC departments
    const teamRes = await callWorker(DB, 'tok-u-owner', 'GET', 'team/members');
    assert.equal(teamRes.status, 200);
    for (const dept of ['Sales', 'Design', 'Procurement', 'Projects', 'Engineer', 'Site Engineer', 'Accounts', 'Management']) {
      assert.ok(teamRes.json.departments.includes(dept), `Worker departments includes ${dept}`);
    }

    // Bulk delete removes u-sales-plain + its likes/gallery/resets/sessions and protects self/admin
    const bulkDel = await callWorker(DB, 'tok-u-owner', 'POST', 'team/bulk', {
      userIds: ['u-owner', 'u-admin', 'u-sales-plain'],
      action: 'delete'
    });
    assert.equal(bulkDel.status, 200);
    assert.equal(bulkDel.json.results[0].error, 'Cannot delete yourself');
    assert.equal(bulkDel.json.results[1].error, 'Admin cannot be changed');
    assert.equal(bulkDel.json.results[2].deleted, true);

    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM member_likes WHERE liker_id = 'u-sales-plain' OR target_id = 'u-sales-plain'").get().n, 0);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gallery WHERE created_by = 'u-sales-plain'").get().n, 0);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM password_resets WHERE user_id = 'u-sales-plain'").get().n, 0);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = 'u-sales-plain'").get().n, 0);

    const logs = await callWorker(DB, 'tok-u-owner', 'GET', 'activity?limit=20');
    assert.ok(logs.json.entries.some((e) => e.action === 'member.deleted' && e.targetId === 'u-sales-plain'));
    assert.ok(logs.json.entries.some((e) => e.action === 'team.bulk_delete' && /1 succeeded/.test(e.detail)));

    // Legacy users table missing department & full_access auto-heals via ensureUsersSchema
    const { sqlite: legacySqlite, DB: legacyDb } = openWorkerDb();
    try {
      legacySqlite.exec(`
        DROP TABLE IF EXISTS sessions;
        DROP TABLE IF EXISTS users;
        CREATE TABLE users (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL UNIQUE COLLATE NOCASE,
          name TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'sales',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE sessions (
          token TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
      legacySqlite.prepare("INSERT INTO users (id, email, name, password_hash, role, created_at, updated_at) VALUES ('u-leg', 'owner@ktm.example', 'Legacy Owner', 'h', 'owner', ?, ?)").run(now, now);
      legacySqlite.prepare("INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES ('tok-leg-owner', 'u-leg', '2099-01-01T00:00:00.000Z', ?)").run(now);

      const healedTeam = await callWorker(legacyDb, 'tok-leg-owner', 'GET', 'team/members');
      assert.equal(healedTeam.status, 200);
      assert.equal(healedTeam.json.members[0].fullAccess, true);
      const deptSet = await callWorker(legacyDb, 'tok-leg-owner', 'POST', 'team/department', { userId: 'u-leg', department: 'Management' });
      assert.equal(deptSet.status, 200);
      assert.equal(deptSet.json.member.department, 'Management');
    } finally {
      legacySqlite.close();
    }
  } finally {
    sqlite.close();
  }

  // Local server bulk delete cascade + departments parity
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-bulk-local-'));
  const now = '2026-11-21T10:00:00.000Z';
  const pwHash = hashPassword('TestPass!123');
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({
    users: [
      { id: 'u-owner', email: 'owner@ktm.example', name: 'Owner', password_hash: pwHash, role: 'owner', role_custom: null, is_admin: 0, full_access: 1, created_at: now, updated_at: now },
      { id: 'u-doomed', email: 'doomed@ktm.example', name: 'Doomed User', password_hash: pwHash, role: 'sales', role_custom: null, is_admin: 0, full_access: 0, created_at: now, updated_at: now }
    ],
    sessions: [
      { token: 'tok-owner-1234', user_id: 'u-owner', expires_at: '2099-01-01T00:00:00.000Z', created_at: now },
      { token: 'tok-doomed-1234', user_id: 'u-doomed', expires_at: '2099-01-01T00:00:00.000Z', created_at: now }
    ],
    proposals: [{ id: 'p-doomed', owner_id: 'u-doomed', title: 'X', status: 'draft', form: {}, created_at: now, updated_at: now }],
    customers: [{ id: 'c-doomed', owner_id: 'u-doomed', name: 'Cust' }],
    tasks: [{ id: 't-doomed', owner_id: 'u-doomed', title: 'Task' }],
    notifications: [{ id: 'n-doomed', owner_id: 'u-doomed', title: 'Note' }],
    member_likes: [{ liker_id: 'u-owner', target_id: 'u-doomed', created_at: now }],
    versions: [], tokens: [], events: [], sends: [], gallery: [], activity_logs: []
  }));
  const { origin, child } = await startLocalServer(dataDir);
  try {
    const teamJson = await (await fetch(`${origin}/api/team/members`, {
      headers: { Authorization: 'Bearer tok-owner-1234' }
    })).json();
    assert.ok(teamJson.departments.includes('Site Engineer'));
    assert.ok(teamJson.departments.includes('Engineer'));

    const res = await fetch(`${origin}/api/team/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-owner-1234' },
      body: JSON.stringify({ userIds: ['u-doomed'], action: 'delete' })
    });
    assert.equal(res.status, 200);
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8'));
    assert.equal(saved.users.length, 1);
    assert.equal(saved.proposals.length, 0);
    assert.equal(saved.customers.length, 0);
    assert.equal(saved.tasks.length, 0);
    assert.equal(saved.notifications.length, 0);
    assert.equal(saved.member_likes.length, 0);
  } finally {
    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('16. Dashboard Sessions UI uses tokenPrefix, protects current session, handles Force Logout, Refresh, and Error Retry', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
  const apiJs = fs.readFileSync(path.join(ROOT, 'assets/js/platform-api.js'), 'utf8');
  const dashJs = fs.readFileSync(path.join(ROOT, 'assets/js/dashboard.js'), 'utf8');

  let sessions = [
    { token: 'own12345…', tokenPrefix: 'own123456789abcd', isCurrent: true, userId: 'u-owner', userName: 'Owner User', userEmail: 'owner@ktm.example', userRole: 'owner', createdAt: '2026-11-21T10:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z' },
    { token: 'oth98765…', tokenPrefix: 'oth987654321wxyz', isCurrent: false, userId: 'u-sales', userName: 'CAD Lead', userEmail: 'cad@ktm.example', userRole: 'custom', userRoleCustom: 'CAD Lead', createdAt: '2026-11-21T10:05:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z' }
  ];
  let failSessions = false;
  let adminStatsHits = 0;
  const deletedUrls = [];

  const dom = new JSDOM(html, { url: 'https://studio.test/dashboard.html', runScripts: 'outside-only' });
  try {
  const jsonRes = (body, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify(body),
    json: async () => body
  });
  dom.window.fetch = async (url, opts = {}) => {
    const u = new URL(url, 'https://studio.test');
    const pathname = u.pathname;
    const method = String(opts.method || 'GET').toUpperCase();
    if (pathname === '/api/health') return jsonRes({ ok: true });
    if (pathname === '/api/auth/me') return jsonRes({ user: { id: 'u-owner', name: 'Owner User', email: 'owner@ktm.example', role: 'owner', roleLabel: 'Owner', canManageTeam: true, canWrite: true, profileDone: true } });
    if (pathname === '/api/proposals') return jsonRes({ proposals: [] });
    if (pathname === '/api/tasks') return jsonRes({ tasks: [] });
    if (pathname === '/api/notifications') return jsonRes({ notifications: [], unread: 0 });
    if (pathname === '/api/gallery') return jsonRes({ gallery: [] });
    if (pathname === '/api/feedback') return jsonRes({ items: [], stats: {} });
    if (pathname === '/api/team/members') return jsonRes({ members: [], departments: [], canManageTeam: true });
    if (pathname === '/api/team/role-auth-status') return jsonRes({ locked: false, attemptsRemaining: 3, passwordConfigured: true });
    if (pathname === '/api/admin/stats') { adminStatsHits++; return jsonRes({ members: 2, proposals: 0, activeSessions: sessions.length, activityToday: 1 }); }
    if (pathname === '/api/sessions' && method === 'GET') {
      if (failSessions) return jsonRes({ error: 'Sessions store offline' }, 500);
      return jsonRes({ sessions });
    }
    if (pathname.startsWith('/api/sessions/') && method === 'DELETE') {
      deletedUrls.push(pathname);
      const prefix = decodeURIComponent(pathname.slice('/api/sessions/'.length));
      sessions = sessions.filter((s) => !s.tokenPrefix.startsWith(prefix));
      return jsonRes({ ok: true, self: false });
    }
    return jsonRes({});
  };

  dom.window.eval(apiJs);
  dom.window.eval(dashJs);
  await new Promise((r) => setTimeout(r, 80));

  const document = dom.window.document;
  document.getElementById('navSessions').click();
  await new Promise((r) => setTimeout(r, 80));

  const bodyHtml = document.getElementById('sessionsBody').innerHTML;
  assert.ok(bodyHtml.includes('This session'), 'current session shows safe indicator instead of Force Logout');
  assert.ok(bodyHtml.includes('CAD Lead'), 'custom role title renders in Sessions table');
  const logoutBtn = document.querySelector('#sessionsBody .session-logout');
  assert.ok(logoutBtn, 'other session renders Force Logout button');
  assert.equal(logoutBtn.getAttribute('data-token'), 'oth987654321wxyz', 'button carries full tokenPrefix without ellipsis');

  const statsBefore = adminStatsHits;
  logoutBtn.click();
  await new Promise((r) => setTimeout(r, 80));

  assert.equal(deletedUrls[0], '/api/sessions/oth987654321wxyz');
  assert.equal(document.getElementById('sessionsPill').textContent, '1 active');
  assert.ok(adminStatsHits > statsBefore, 'forcing logout refreshes admin stats');

  // Error + Retry + Refresh
  failSessions = true;
  document.getElementById('btnRefreshSessions').click();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(document.getElementById('sessionsPill').textContent, 'Unavailable');
  const retryBtn = document.querySelector('#sessionsBody [data-sessions-retry]');
  assert.ok(retryBtn, 'sessions load failure shows Retry button');

  failSessions = false;
  retryBtn.click();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(document.getElementById('sessionsPill').textContent, '1 active');
  } finally {
    dom.window.close();
  }
});





