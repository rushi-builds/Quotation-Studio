import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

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

async function callWorker(DB, env, reqPath, { method = 'GET', token = '', body } = {}) {
  const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0' };
  if (token) headers.Authorization = 'Bearer ' + token;
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const req = new Request('https://studio.test' + reqPath, { method, headers, body: payload });
  const res = await worker.fetch(req, { DB, ...env });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

test('Worker tracks distinct firstSignIn/lastLogin, keeps null before first login, and preserves sign-in timestamps across logout', async () => {
  const { sqlite, DB } = openWorkerDb();
  const env = { ADMIN_EMAIL: 'admin@ktm.test', ROLE_AUTH_PASSWORD: 'GatePassword!1' };

  const nowIso = '2026-10-01T08:00:00.000Z';
  sqlite.prepare(
    `INSERT INTO users (id, email, name, password_hash, role, department, is_admin, full_access, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'admin', 'Management', 1, 1, ?, ?)`
  ).run('u-admin', 'admin@ktm.test', 'Admin User', 'oauth-only$seed', nowIso, nowIso);
  sqlite.prepare(
    `INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`
  ).run('tok-admin-1', 'u-admin', '2099-01-01T00:00:00.000Z', '2026-10-02T09:00:00.000Z');

  // Create Member A (never signs in) and Member B (signs in, then logs out)
  const regA = await callWorker(DB, env, '/api/auth/register', {
    method: 'POST',
    token: 'tok-admin-1',
    body: { email: 'never@ktm.test', name: 'Never Signed', password: 'Password!123', role: 'viewer', department: 'Sales' }
  });
  assert.equal(regA.status, 201);
  assert.equal(regA.json.member.lastLogin, null);
  assert.equal(regA.json.member.firstSignIn, null);

  const regB = await callWorker(DB, env, '/api/auth/register', {
    method: 'POST',
    token: 'tok-admin-1',
    body: { email: 'active@ktm.test', name: 'Active Editor', password: 'Password!123', role: 'sales', department: 'Management', fullAccess: true }
  });
  assert.equal(regB.status, 201);

  const loginB = await callWorker(DB, env, '/api/auth/login', {
    method: 'POST',
    body: { email: 'active@ktm.test', password: 'Password!123', remember: true }
  });
  assert.equal(loginB.status, 200);
  const bToken = loginB.json.token;
  assert.ok(bToken);

  const logoutB = await callWorker(DB, env, '/api/auth/logout', { method: 'POST', token: bToken });
  assert.equal(logoutB.status, 200);

  const teamRes = await callWorker(DB, env, '/api/team/members', { token: 'tok-admin-1' });
  assert.equal(teamRes.status, 200);

  const rowNever = teamRes.json.members.find((m) => m.email === 'never@ktm.test');
  const rowActive = teamRes.json.members.find((m) => m.email === 'active@ktm.test');
  assert.equal(rowNever.lastLogin, null, 'never-logged-in user has null lastLogin');
  assert.equal(rowNever.firstSignIn, null, 'never-logged-in user has null firstSignIn');
  assert.ok(rowActive.firstSignIn, 'logged-out user retains firstSignIn');
  assert.ok(rowActive.lastLogin, 'logged-out user retains lastLogin');
});

test('Team & Member Profile UI removes Job title & All proposals badge, shows admin/owner copy, formats UTC timestamps, and aligns contact icon slots', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'assets', 'css', 'dashboard.css'), 'utf8');

  assert.ok(!html.includes('id="miTitle"'), '#miTitle Job title element removed from dashboard.html');
  assert.ok(!/Only admin or manager can manage members/i.test(html), 'legacy admin or manager copy removed');
  assert.match(html, /Only admin or owner can manage members\./, 'updated admin or owner copy present');
  assert.match(css, /\.team-member-head\s*\{[^}]*grid-template-columns:\s*34px\s+minmax\(0,\s*1fr\)/s);
  assert.match(css, /\.contact-row\s*\{[^}]*grid-template-columns:\s*34px\s+minmax\(0,\s*1fr\)/s);
  assert.match(css, /:is\(html\[data-theme="dark"\],\s*html\[data-appearance="dark"\]\)\s+#teamCard/);

  const dom = new JSDOM(html, { url: 'https://studio.test/dashboard.html', pretendToBeVisual: true, runScripts: 'outside-only' });
  const { window } = dom;
  const { document } = window;
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  window.HTMLElement.prototype.scrollIntoView = function () {};
  if (window.HTMLDialogElement) {
    window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  }

  const adminUser = {
    id: 'u-admin',
    name: 'Rushikesh Dhumal',
    email: 'rushidhumal.04@gmail.com',
    role: 'admin',
    power: 'admin',
    department: 'Management',
    isAdmin: true,
    canManageTeam: true,
    canManagePower: true,
    canWrite: true
  };
  const membersFixture = [
    {
      ...adminUser,
      phone: '+919518735528',
      isSystemAdmin: true,
      fullAccess: true,
      firstSignIn: '2026-10-03 12:32:00',
      lastLogin: new Date(Date.now() - 120000).toISOString(),
      createdAt: '2026-10-03 12:32:00'
    },
    {
      id: 'u-owner',
      name: 'Ketan Thakare',
      email: 'sales@ktmenergyexperts.com',
      phone: '',
      role: 'owner',
      roleCustom: 'Director',
      power: 'owner',
      department: 'Owner',
      isAdmin: false,
      isSystemAdmin: false,
      fullAccess: true,
      canWrite: true,
      canManageTeam: true,
      canManagePower: true,
      firstSignIn: '2026-10-03 07:02:00',
      lastLogin: '2026-11-29 13:15:00',
      createdAt: '2026-10-03 07:02:00'
    },
    {
      id: 'u-editor',
      name: 'Pritam Bakal',
      email: 'pritambakal05@gmail.com',
      phone: '+919822334455',
      role: 'sales',
      power: 'sales',
      department: 'Management',
      isAdmin: false,
      isSystemAdmin: false,
      fullAccess: true,
      canWrite: true,
      canManageTeam: false,
      canManagePower: false,
      firstSignIn: '2026-11-10T09:00:00.000Z',
      lastLogin: '2026-11-30T05:21:00.000Z',
      createdAt: '2026-11-10T09:00:00.000Z'
    },
    {
      id: 'u-never',
      name: 'Komal Patil',
      email: 'komal@ktmenergyexperts.com',
      phone: '',
      role: 'viewer',
      power: 'viewer',
      department: 'Sales',
      isAdmin: false,
      isSystemAdmin: false,
      fullAccess: false,
      canWrite: false,
      canManageTeam: false,
      canManagePower: false,
      firstSignIn: null,
      lastLogin: null,
      createdAt: '2026-11-30T10:00:00.000Z'
    }
  ];

  const jsonRes = (obj, status = 200) => new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });

  window.fetch = async (input) => {
    const u = new URL(typeof input === 'string' ? input : input.url, 'https://studio.test');
    const p = u.pathname;
    if (p === '/api/auth/me') return jsonRes({ user: adminUser });
    if (p === '/api/health') return jsonRes({ ok: true, storage: 'd1', features: {} });
    if (p === '/api/proposals') return jsonRes({ proposals: [] });
    if (p === '/api/tasks') return jsonRes({ tasks: [] });
    if (p === '/api/notifications') return jsonRes({ notifications: [] });
    if (p === '/api/team/members') {
      return jsonRes({
        members: membersFixture,
        canManageTeam: true,
        departments: ['Sales', 'Design', 'Procurement', 'Projects', 'Engineer', 'Site Engineer', 'Accounts', 'Management'],
        ars: { customDepts: [], customRoles: [] }
      });
    }
    if (p === '/api/admin/stats') return jsonRes({ totalUsers: 4, totalProposals: 0, activeSessions: 1, recentActivity: 0 });
    if (p === '/api/activity') return jsonRes({ events: [] });
    if (p === '/api/sessions' || p === '/api/auth/sessions') return jsonRes({ sessions: [] });
    if (p === '/api/feedback' || p === '/api/gallery') return jsonRes({ items: [] });
    return jsonRes({ ok: true, scopes: {}, requests: [] });
  };

  for (const rel of ['assets/js/platform-api.js', 'assets/js/dashboard.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), dom.getInternalVMContext(), { filename: rel });
  }
  document.dispatchEvent(new window.Event('DOMContentLoaded'));
  await new Promise((r) => setTimeout(r, 120));

  document.getElementById('navUsers').click();
  await new Promise((r) => setTimeout(r, 120));

  assert.equal(document.querySelectorAll('#teamBody .badge-full-view').length, 0);

  const rushiRow = document.querySelector('tr[data-member="u-admin"]');
  assert.ok(rushiRow.querySelector('.team-member-block .team-member-head .team-mini-av'));
  assert.equal(rushiRow.querySelectorAll('.contact-row .contact-ico-slot .contact-svg').length, 2);
  assert.match(rushiRow.querySelector('.team-signin-cell').textContent, /Active/);

  const ketanRoleOpt = document.querySelector('tr[data-member="u-owner"] select.team-role-select option[value="owner"]');
  assert.ok(ketanRoleOpt);
  assert.equal(ketanRoleOpt.textContent, 'Owner');

  const neverRow = document.querySelector('tr[data-member="u-never"]');
  assert.equal(neverRow.querySelector('.team-signin-cell').textContent.trim(), 'Not signed in yet');

  document.querySelector('button.team-info-btn[data-info="u-owner"]').click();
  assert.equal(document.getElementById('miSubtitle').textContent, 'Owner');
  assert.notEqual(document.getElementById('miFirst').textContent, document.getElementById('miLast').textContent);
  assert.ok(!document.getElementById('miFirst').textContent.includes('Not signed in yet'));

  document.querySelector('button.team-info-btn[data-info="u-never"]').click();
  assert.equal(document.getElementById('miStatus').textContent, 'Not signed in yet');
  assert.equal(document.getElementById('miFirst').textContent, 'Not signed in yet');
  assert.equal(document.getElementById('miLast').textContent, 'Not signed in yet');

  dom.window.close();
});
