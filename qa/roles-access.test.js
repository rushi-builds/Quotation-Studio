/* Roles, Access Control (ARS-CRM), role-auth password & real-time sync tests
   against the local platform server.
   Run: node roles-access.test.js   (starts its own server on an ephemeral port) */
'use strict';

const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const SERVER = path.join(ROOT, 'platform/local-server/server.js');

const ADMIN_USER = 'admin-qa@ktm.example';
const OWNER_USER = 'owner-qa@ktm.example';
const MANAGER_USER = 'manager-qa@ktm.example';
const ENG_USER = 'eng-qa@ktm.example';
const VIEWER_USER = 'viewer-qa@ktm.example';
const PASSWORD = 'Password!123';

let pass = 0, fail = 0;
const t = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓', name); }
  else { fail++; console.error('  ✗ FAIL:', name, extra !== undefined ? '→ ' + String(extra).slice(0, 300) : ''); }
};

function req(port, method, urlPath, body, auth) {
  return new Promise((resolve, reject) => {
    const data = body != null ? JSON.stringify(body) : null;
    const headers = {
      'Content-Type': 'application/json',
      ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
      ...(auth ? { Authorization: 'Bearer ' + auth } : {})
    };
    const r = http.request({ hostname: '127.0.0.1', port, path: urlPath, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch (_) { json = { raw: text }; }
        resolve({ status: res.statusCode, json });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

function startServer(port, dataDir, env = {}) {
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  const child = spawn(process.execPath, [SERVER], {
    env: Object.assign({}, process.env, {
      PORT: String(port),
      HOST: '127.0.0.1',
      QS_DATA_DIR: dataDir,
      ADMIN_EMAIL: ADMIN_USER,
      ...env
    }),
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server start timeout')), 8000);
    child.stdout.on('data', (buf) => { if (String(buf).includes('Dash:')) { clearTimeout(timer); resolve(); } });
    child.stderr.on('data', (buf) => process.stderr.write(buf));
    child.on('exit', (code) => reject(new Error('server exited early ' + code)));
  });
  return { child, ready };
}

function seedAdmin(dataDir) {
  const dbPath = path.join(dataDir, 'db.json');
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = 'scrypt$' + salt + '$' + crypto.scryptSync(PASSWORD, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex');
  const tok = 'tok_admin_' + crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString();
  const db = {
    users: [{
      id: 'usr_admin_qa',
      email: ADMIN_USER,
      name: 'Primary Admin',
      password_hash: hash,
      role: 'admin',
      role_custom: null,
      department: 'Management',
      is_admin: 1,
      full_access: 1,
      phone: '',
      profile_done: 1,
      photo: '',
      photo_at: 0,
      theme: '',
      mail_off: 0,
      disabled: 0,
      last_seen: now,
      created_at: now,
      updated_at: now
    }],
    sessions: [{
      token: tok,
      user_id: 'usr_admin_qa',
      device: 'QA',
      ip: '127.0.0.1',
      last_seen: now,
      expires_at: new Date(Date.now() + 86400000).toISOString(),
      created_at: now
    }],
    proposals: [],
    proposal_versions: [],
    access_tokens: [],
    sends: [],
    portal_events: [],
    notifications: [],
    tasks: [],
    gallery: [],
    amc_contracts: [],
    amc_work_logs: [],
    activity_logs: [],
    access_requests: []
  };
  fs.writeFileSync(dbPath, JSON.stringify(db, null, 2));
  return tok;
}

async function login(port, email) {
  const r = await req(port, 'POST', '/api/auth/login', { email, password: PASSWORD });
  if (r.status !== 200) throw new Error('login failed for ' + email + ': ' + r.status + ' ' + JSON.stringify(r.json));
  return r.json;
}

async function main() {
  const PORT = 8991 + Math.floor(Math.random() * 90);
  const DATA = path.join(ROOT, 'platform/data-roles-test');
  const srv = startServer(PORT, DATA);
  await srv.ready;

  try {
    console.log('\nroles-access (Access Control / ARS-CRM, admin-gated accounts, sync state)');

    /* 1. Health & anonymous gate */
    const declaredVersion = (/const CODE_VERSION = '([^']+)'/.exec(fs.readFileSync(SERVER, 'utf8')) || [])[1];
    let r = await req(PORT, 'GET', '/api/health');
    t('health reports declared CODE_VERSION', r.status === 200 && r.json.codeVersion === declaredVersion, r.json && r.json.codeVersion);

    r = await req(PORT, 'POST', '/api/auth/register', { email: VIEWER_USER, name: 'Anon', password: PASSWORD, role: 'Viewer' });
    t('anonymous registration rejected (401)', r.status === 401, r.status);

    /* 2. Seed admin + set role-auth password */
    const adminTok = seedAdmin(DATA);
    r = await req(PORT, 'POST', '/api/team/role-auth-password', { newPassword: 'RoleSecret!99' }, adminTok);
    t('admin sets role-auth password (200)', r.status === 200, r.status);

    /* 3. Create users across roles & departments */
    r = await req(PORT, 'POST', '/api/auth/register', { email: OWNER_USER, name: 'Company Owner', password: PASSWORD, role: 'owner', department: 'Management' }, adminTok);
    t('creating owner without confirmPassword rejected', r.status === 400 || r.status === 403, r.status);

    r = await req(PORT, 'POST', '/api/auth/register', {
      email: OWNER_USER, name: 'Company Owner', password: PASSWORD, role: 'owner', department: 'Management', confirmPassword: 'RoleSecret!99'
    }, adminTok);
    t('admin creates owner with confirmPassword (201)', r.status === 201 && r.json.member && r.json.member.role === 'owner' && !r.json.token, r.status);

    r = await req(PORT, 'POST', '/api/auth/register', { email: MANAGER_USER, name: 'Team Manager', password: PASSWORD, role: 'manager', department: 'Projects' }, adminTok);
    t('admin creates manager (201)', r.status === 201 && r.json.member.role === 'manager', r.status);

    r = await req(PORT, 'POST', '/api/auth/register', { email: ENG_USER, name: 'Field Engineer', password: PASSWORD, role: 'sales', department: 'Engineer' }, adminTok);
    t('admin creates sales engineer in Engineer dept (201)', r.status === 201 && r.json.member.role === 'sales' && r.json.member.department === 'Engineer', r.status);

    r = await req(PORT, 'POST', '/api/auth/register', { email: VIEWER_USER, name: 'Plain Viewer', password: PASSWORD, role: 'viewer', department: 'Sales' }, adminTok);
    t('admin creates plain viewer (201)', r.status === 201 && r.json.member.role === 'viewer', r.status);

    const ownerSess = await login(PORT, OWNER_USER);
    const managerSess = await login(PORT, MANAGER_USER);
    const engSess = await login(PORT, ENG_USER);
    const viewerSess = await login(PORT, VIEWER_USER);

    r = await req(PORT, 'POST', '/api/auth/register', { email: 'blocked@ktm.example', name: 'NoPower', password: PASSWORD, role: 'viewer' }, viewerSess.token);
    t('viewer cannot register new accounts (403)', r.status === 403, r.status);

    /* 4. Owner vs Admin rank protection */
    const teamList = await req(PORT, 'GET', '/api/team/members', null, ownerSess.token);
    const adminRow = teamList.json.members.find((m) => m.email === ADMIN_USER);
    const viewerRow = teamList.json.members.find((m) => m.email === VIEWER_USER);
    const engRow = teamList.json.members.find((m) => m.email === ENG_USER);
    const mgrRow = teamList.json.members.find((m) => m.email === MANAGER_USER);
    t('owner can list team and receives canManageTeam: true', teamList.status === 200 && teamList.json.canManageTeam === true && !!adminRow);

    r = await req(PORT, 'POST', '/api/team/role', { userId: adminRow.id, role: 'viewer' }, ownerSess.token);
    t('owner cannot demote or touch admin account (403)', r.status === 403, r.status);
    r = await req(PORT, 'DELETE', '/api/team/members/' + adminRow.id, null, ownerSess.token);
    t('owner cannot delete admin account (403)', r.status === 403, r.status);

    /* 5. Viewer read-only enforcement & sign-in privacy */
    const unapprovedTeam = await req(PORT, 'GET', '/api/team/members', null, viewerSess.token);
    t('unapproved viewer cannot read directory until workspace membership granted (403)', unapprovedTeam.status === 403, unapprovedTeam.status);
    const wsBefore = await req(PORT, 'GET', '/api/workspace', null, adminTok);
    await req(PORT, 'POST', '/api/workspace/grant', {
      revision: wsBefore.json.revision, userId: viewerRow.id, resource: 'workspace', permission: 'member', decision: 'allow', days: 30, reason: 'QA directory access'
    }, adminTok);
    const viewerTeam = await req(PORT, 'GET', '/api/team/members', null, viewerSess.token);
    t('viewer sees canManageTeam: false and no lastLogin on others',
      viewerTeam.status === 200 && viewerTeam.json.canManageTeam === false &&
      !viewerTeam.json.members.filter((m) => m.email !== VIEWER_USER).some((m) => 'lastLogin' in m), viewerTeam.status);
    r = await req(PORT, 'POST', '/api/proposals', { form: { custName: 'Blocked', capacity: '5' } }, viewerSess.token);
    t('viewer cannot create proposal (403)', r.status === 403, r.status);

    /* 6. ARS department & individual rules */
    r = await req(PORT, 'PUT', '/api/team/ars/department', {
      department: 'Engineer',
      permissions: { quotationsWrite: true, exportShare: false }
    }, adminTok);
    t('admin saves Engineer department ARS permissions', r.status === 200, r.status);

    const engProp = await req(PORT, 'POST', '/api/proposals', { form: { custName: 'Eng Solar', capacity: '15' } }, engSess.token);
    t('Engineer dept ARS quotationsWrite=true allows creating proposal', engProp.status === 201, engProp.status);
    const engPub = await req(PORT, 'POST', '/api/proposals/' + engProp.json.proposal.id + '/publish', {}, engSess.token);
    t('Engineer dept ARS exportShare=false blocks publish (403)', engPub.status === 403, engPub.status);

    r = await req(PORT, 'PUT', '/api/team/ars/individual', {
      userId: engRow.id,
      permissions: { exportShare: true }
    }, adminTok);
    t('individual ARS override grants exportShare=true over dept rule', r.status === 200, r.status);
    const engPub2 = await req(PORT, 'POST', '/api/proposals/' + engProp.json.proposal.id + '/publish', {}, engSess.token);
    t('individual override unlocks publish (201)', engPub2.status === 201, engPub2.status);

    /* 7. Delegated teamAccess manager cannot touch owner/admin or custom controls */
    r = await req(PORT, 'PUT', '/api/team/ars/individual', {
      userId: mgrRow.id,
      permissions: { teamAccess: true }
    }, adminTok);
    t('admin delegates teamAccess to manager', r.status === 200, r.status);
    r = await req(PORT, 'PUT', '/api/team/ars', {
      customControls: [{ key: 'sneakyControl', label: 'Sneaky', description: 'Should fail' }],
      customRoles: []
    }, managerSess.token);
    t('delegated manager cannot add customControls (403)', r.status === 403, r.status);

    /* 8. Access request + real-time sync-state tokens */
    const syncBefore = (await req(PORT, 'GET', '/api/sync-state', null, adminTok)).json.scopes || {};
    r = await req(PORT, 'POST', '/api/access-requests', { permKey: 'quotationsWrite', reason: 'Need quote write' }, viewerSess.token);
    t('viewer can submit access request (201)', r.status === 201, r.status);
    const reqId = r.json.request.id;
    const reqList = await req(PORT, 'GET', '/api/access-requests', null, adminTok);
    t('admin sees pending access request', reqList.status === 200 && reqList.json.requests.some((x) => x.id === reqId && x.status === 'pending'));
    r = await req(PORT, 'POST', '/api/access-requests/' + reqId + '/decide', { decision: 'approved', note: 'Approved' }, adminTok);
    t('admin approves access request -> viewer gains quotationsWrite', r.status === 200 && r.json.status === 'approved', r.status);
    const syncAfter = (await req(PORT, 'GET', '/api/sync-state', null, adminTok)).json.scopes || {};
    t('activity and team sync-state tokens advance after access workflow',
      syncAfter.activity !== syncBefore.activity && syncAfter.team !== syncBefore.team,
      JSON.stringify({ syncBefore, syncAfter }));

    /* 9. Account disable blocks login & existing session */
    r = await req(PORT, 'POST', '/api/team/disable', { userId: viewerRow.id, disabled: true }, adminTok);
    t('admin disables viewer account (200)', r.status === 200, r.status);
    r = await req(PORT, 'GET', '/api/auth/me', null, viewerSess.token);
    t('disabled account existing session rejected', r.status === 401 || r.status === 403, r.status);

    /* 10. Role-auth lockout after repeated bad confirmPassword attempts */
    let locked = null;
    for (let i = 0; i < 6; i++) {
      locked = await req(PORT, 'POST', '/api/team/role', { userId: engRow.id, role: 'owner', confirmPassword: 'wrong-secret' }, ownerSess.token);
      if (locked.status === 423) break;
    }
    t('repeated invalid role confirmPassword triggers 423 lockout', locked && locked.status === 423, locked && locked.status);
  } finally {
    srv.child.kill('SIGTERM');
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (_) {}
  }

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
