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
  schema = schema.replace(
    "CHECK (role IN ('owner', 'sales', 'viewer', 'custom'))",
    "CHECK (role IN ('admin', 'owner', 'manager', 'sales', 'production', 'site_engineer', 'viewer', 'custom'))"
  );
  schema = schema.replace(
    'is_admin      INTEGER NOT NULL DEFAULT 0,',
    'is_admin      INTEGER NOT NULL DEFAULT 0,\n  full_access   INTEGER NOT NULL DEFAULT 0,'
  );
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

function seedWorkerUsers(sqlite) {
  const now = '2026-11-21T10:00:00.000Z';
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
     VALUES (?, ?, ?, 'unused', ?, NULL, ?, ?, ?, ?, ?)`
  );
  const insSess = sqlite.prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)');
  for (const u of rows) {
    insUser.run(u.id, u.email, u.name, u.role, u.is_admin, u.full_access, u.department, now, now);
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

async function callWorker(DB, token, method, route, body) {
  const env = {
    DB,
    ADMIN_EMAIL: 'rushidhumal.04@gmail.com',
    OWNER_EMAIL: 'ktmenergyexperts@gmail.com'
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
    assert.equal(health.json.codeVersion, 'roles-owner-only-r1');

    // Non-owner sales account with full_access=1 and department="Civil Engineer"
    const meSalesFa = await callWorker(DB, 'tok-u-sales-fa', 'GET', 'auth/me');
    assert.equal(meSalesFa.status, 200);
    assert.equal(meSalesFa.json.user.canManageTeam, false);
    assert.equal(meSalesFa.json.user.isAdmin, false);
    assert.equal(meSalesFa.json.user.fullAccess, true);
    assert.equal(meSalesFa.json.user.seesAll, true);
    assert.equal(meSalesFa.json.user.department, 'Civil Engineer');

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
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(pw, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$32768$8$1$${salt.toString('hex')}$${derived.toString('hex')}`;
}

async function startLocalServer(dataDir) {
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
      GEMINI_ENABLED: 'false'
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
    assert.equal(health.json.codeVersion, 'roles-owner-only-r1');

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
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

async function mountDashboardDom({ userPayload, membersPayload = [] }) {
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
    const jsonRes = (data, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => 'application/json' },
      async json() { return data; },
      async text() { return JSON.stringify(data); }
    });
    if (pathname === '/api/auth/me') return jsonRes({ user: userPayload });
    if (pathname === '/api/health') return jsonRes({ ok: true, codeVersion: 'roles-owner-only-r1', storage: 'd1', features: {} });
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

    // Add Member department options include EPC engineer roles
    const amDepts = [...document.querySelectorAll('#amDepartment option')].map((o) => o.value);
    for (const dept of ['Project Engineer', 'Site Engineer', 'Electrical Engineer', 'Civil Engineer']) {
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
