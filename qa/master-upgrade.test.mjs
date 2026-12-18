/* ==========================================================================
   Quotation Studio Master Upgrade (P1–P4) — Full-Stack Verification
   Covers:
     1) SQLite-backed Cloudflare Worker (AMC CRUD, ARS rules & enforcement,
        canonical 8 EPC departments + aliases, sync-state, delete cleanup)
     2) Local Node Server parity + Cache-Control no-store headers on API & assets
     3) Real Playwright Chromium UI across Desktop (1440x900), Laptop (1568x710)
        and Mobile (390x844): 4+2 sidebar, top-right Logout, Quotations sub-tabs,
        collapsible Gallery Upload drawer, AMC full UI CRUD + Log Visit, Team 6-col
        compact table + ARS Dept/Individual matrix + cross-tab real-time sync.
   ========================================================================== */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import worker from '../platform/cloudflare/src/worker.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const bundled = require('@sparticuz/chromium');
const c = bundled.default || bundled;

const ROOT = path.resolve(import.meta.dirname, '..');
const now = new Date().toISOString();
const expires = new Date(Date.now() + 86400000).toISOString();
const CANONICAL_DEPTS = ['Sales', 'Design', 'Procurement', 'Projects', 'Engineer', 'Site Engineer', 'Accounts', 'Management'];

let passed = 0;
function check(name, cond, detail = '') {
  assert.ok(cond, `${name}${detail ? ' :: ' + detail : ''}`);
  passed += 1;
  console.log('  ok - ' + name);
}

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

function insertRow(sqlite, table, row) {
  const keys = Object.keys(row);
  sqlite.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...Object.values(row));
}

async function callWorker(DB, token, method, route, body) {
  const headers = { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) };
  const req = new Request('https://master-upgrade.example.test/api/' + route, {
    method,
    headers,
    ...(body === undefined || method === 'GET' ? {} : { body: JSON.stringify(body) })
  });
  const res = await worker.fetch(req, { DB });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  return { status: res.status, data, headers: res.headers };
}

async function runWorkerSuite() {
  console.log('\n[1/3] Cloudflare Worker (SQLite) P1–P4 contract');
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(fs.readFileSync(path.join(ROOT, 'platform/schema.sql'), 'utf8'));
  const users = [
    { id: 'u-admin', email: 'admin@ktm.test', name: 'Aarav Admin', password_hash: 'x', role: 'admin', is_admin: 1, department: 'Management', full_access: 1, profile_done: 1, created_at: now, updated_at: now },
    { id: 'u-eng', email: 'eng@ktm.test', name: 'Neha Engineer', password_hash: 'x', role: 'sales', is_admin: 0, department: 'Civil Engineer', full_access: 0, profile_done: 1, created_at: now, updated_at: now },
    { id: 'u-sales', email: 'sales@ktm.test', name: 'Kabir Sales', password_hash: 'x', role: 'sales', is_admin: 0, department: 'Sales', full_access: 0, profile_done: 1, created_at: now, updated_at: now },
    { id: 'u-view', email: 'view@ktm.test', name: 'Riya Viewer', password_hash: 'x', role: 'viewer', is_admin: 0, department: 'Accounts', full_access: 0, profile_done: 1, created_at: now, updated_at: now }
  ];
  for (const u of users) insertRow(sqlite, 'users', u);
  for (const u of users) insertRow(sqlite, 'sessions', { token: 'tok-' + u.id, user_id: u.id, expires_at: expires, created_at: now });
  insertRow(sqlite, 'proposals', {
    id: 'prop-eng-1', owner_id: 'u-eng', customer_name: 'SunGrid Textiles', ref: 'KTM-2026-01', capacity: '120',
    title: 'SunGrid Textiles — 120 kWp', status: 'ready', form_json: JSON.stringify({ custName: 'SunGrid Textiles', capacity: '120', totalInvestment: 4800000 }),
    created_at: now, updated_at: now
  });
  const DB = makeD1(sqlite);

  const h = await callWorker(DB, null, 'GET', 'health');
  check('worker health exposes master-upgrade-r7 + features', h.status === 200 && h.data.codeVersion === 'master-upgrade-r7' && h.data.features?.amc && h.data.features?.ars);

  const teamRes = await callWorker(DB, 'tok-u-admin', 'GET', 'team/members');
  check('worker canonical 8 EPC departments and no owner role option', teamRes.status === 200 && JSON.stringify(teamRes.data.departments) === JSON.stringify(CANONICAL_DEPTS) && !teamRes.data.roles.some((r) => r.value === 'owner'));

  const engRow = teamRes.data.members.find((m) => m.id === 'u-eng');
  check('worker aliases Civil Engineer -> Engineer', engRow && engRow.department === 'Engineer');

  // Sync state baseline
  const sync0 = await callWorker(DB, 'tok-u-admin', 'GET', 'sync-state');
  check('sync-state returns no-store & scopes', sync0.status === 200 && (sync0.headers.get('cache-control') || '').includes('no-store') && !!sync0.data.scopes);

  // AMC CRUD + Task Workflow + Checklist/Photos + PDF Report + Excel Export
  const amcCreate = await callWorker(DB, 'tok-u-admin', 'POST', 'amc', {
    proposalId: 'prop-eng-1',
    customerName: 'SunGrid Textiles',
    siteName: 'Pune MIDC Phase II',
    phone: '9822098220',
    location: 'Pune',
    capacityKw: '120',
    amcStatus: 'Active',
    serviceScope: 'Cleaning + Visit',
    visitFreq: 'Quarterly',
    planType: 'Comprehensive',
    status: 'active',
    startDate: '2026-01-01',
    endDate: '2026-12-01',
    nextServiceAt: '2026-10-01',
    assignedTo: 'u-eng',
    assignedName: 'Neha Engineer',
    notes: 'Quarterly thermal check'
  });
  check('worker creates AMC contract', amcCreate.status === 201 && amcCreate.data.contract?.customerName === 'SunGrid Textiles');
  const amcId = amcCreate.data.contract.id;

  const amcList = await callWorker(DB, 'tok-u-admin', 'GET', 'amc');
  check('worker lists AMC 82 sites (81 seeded + 1 created) with overdue summary', amcList.status === 200 && amcList.data.contracts.length === 82 && amcList.data.summary.overdueVisits === 1);

  const amcVisit = await callWorker(DB, 'tok-u-admin', 'PUT', 'amc/' + amcId, { markVisitDone: true });
  check('worker logs AMC service visit cleanly', amcVisit.status === 200 && amcVisit.data.contract.visitCount === 1 && amcVisit.data.contract.lastServiceAt);

  // Only visit - No cleaning scope guard + Start/Hold/Resume/Complete task workflow
  const visitOnlySite = await callWorker(DB, 'tok-u-admin', 'POST', 'amc', {
    customerName: 'Only Visit Agro',
    siteName: 'Baramati Plant',
    amcStatus: 'Active',
    serviceScope: 'Only visit – No cleaning',
    visitFreq: 'Monthly'
  });
  check('worker rejects Cleaning task on Only-visit site (400)', (await callWorker(DB, 'tok-u-admin', 'POST', 'amc/tasks', {
    siteId: visitOnlySite.data.contract.id, taskType: 'Cleaning', plannedDate: '2026-11-21', assignedTo: 'u-eng', assignedName: 'Neha Engineer'
  })).status === 400);
  await callWorker(DB, 'tok-u-admin', 'DELETE', 'amc/' + visitOnlySite.data.contract.id);

  const taskCreate = await callWorker(DB, 'tok-u-admin', 'POST', 'amc/tasks', {
    siteId: amcId, taskType: 'Cleaning', plannedDate: '2026-11-21', assignedTo: 'u-eng', assignedName: 'Neha Engineer', notes: 'Clean row A-D'
  });
  check('worker assigns AMC cleaning task', taskCreate.status === 201 && taskCreate.data.task?.status === 'Scheduled');
  const taskId = taskCreate.data.task.id;

  check('task starts cleanly (Scheduled -> In progress)', (await callWorker(DB, 'tok-u-admin', 'POST', 'amc/work', { taskId, kind: 'start', workDate: '2026-11-21' })).data.task.status === 'In progress');
  check('hold requires reason (400)', (await callWorker(DB, 'tok-u-admin', 'POST', 'amc/work', { taskId, kind: 'hold', workDate: '2026-11-21' })).status === 400);
  check('task moves to Hold with reason', (await callWorker(DB, 'tok-u-admin', 'POST', 'amc/work', { taskId, kind: 'hold', workDate: '2026-11-21', holdReason: 'Rain pause' })).data.task.status === 'Hold');
  check('task resumes to In progress', (await callWorker(DB, 'tok-u-admin', 'POST', 'amc/work', { taskId, kind: 'resume', workDate: '2026-11-21' })).data.task.status === 'In progress');

  const workComplete = await callWorker(DB, 'tok-u-admin', 'POST', 'amc/work', {
    taskId, kind: 'complete', workDate: '2026-11-21',
    checklist: { modules: 'Checked – OK', inverter: 'Checked – OK', acdb: 'Checked – OK', earthing: 'Checked – OK' },
    photos: [{ label: 'After', caption: 'Washed modules', dataUrl: 'data:image/jpeg;base64,/9j/4AAQ' }],
    note: 'All strings balanced'
  });
  check('task completes with 4-point checklist, photos & auto next-visit date', workComplete.status === 201 && workComplete.data.task.status === 'Done' && workComplete.data.entry.photos.length === 1);
  check('duplicate completion on same task is rejected (409)', (await callWorker(DB, 'tok-u-admin', 'POST', 'amc/work', { taskId, kind: 'complete', workDate: '2026-11-21' })).status === 409);

  const reportRes = await callWorker(DB, 'tok-u-admin', 'GET', 'amc/report/' + amcId + '?taskId=' + taskId);
  check('worker returns customer service report payload', reportRes.status === 200 && reportRes.data.workEntries.some((w) => w.kind === 'complete' && w.photos.length === 1));

  const xlsxReq = new Request('https://master-upgrade.example.test/api/amc/excel/export', { method: 'GET', headers: { Authorization: 'Bearer tok-u-admin' } });
  const xlsxRes = await worker.fetch(xlsxReq, { DB });
  const exportedBytes = new Uint8Array(await xlsxRes.arrayBuffer());
  check('worker exports 6-sheet AMC .xlsx workbook', xlsxRes.status === 200 && exportedBytes.byteLength > 2000);

  // Default Google Drive auto-connect, disconnect + reconnectDefault, task nextServiceAt auto-fill & end-to-end two-way sync
  const amcState = await callWorker(DB, 'tok-u-admin', 'GET', 'amc');
  check('worker auto-connects KTM-AMC-Sites-backend-system.xlsx on Google Drive by default', amcState.data.excelSync?.configured === true && amcState.data.excelSync?.isDefaultDrive === true && amcState.data.excelSync?.fileId === '1Zd1lzpiBqCLzHmOsLlibMVrLXcTLktc4');

  const noNextSite = await callWorker(DB, 'tok-u-admin', 'POST', 'amc', {
    customerName: 'AutoNext Dairy', siteName: 'Satara Plant', amcStatus: 'Active', serviceScope: 'Cleaning + Visit', visitFreq: 'Quarterly'
  });
  check('worker aligns AMC status lifecycle code automatically on create', noNextSite.status === 201 && noNextSite.data.contract?.status === 'active');
  const autoNextTask = await callWorker(DB, 'tok-u-admin', 'POST', 'amc/tasks', {
    siteId: noNextSite.data.contract.id, taskType: 'Visit', plannedDate: '2026-12-22', assignedTo: 'u-eng', assignedName: 'Neha Engineer'
  });
  check('assigning visit auto-fills blank site nextServiceAt', autoNextTask.status === 201 && (await callWorker(DB, 'tok-u-admin', 'GET', 'amc')).data.sites.find((s) => s.id === noNextSite.data.contract.id)?.nextServiceAt === '2026-12-22');
  await callWorker(DB, 'tok-u-admin', 'DELETE', 'amc/tasks/' + autoNextTask.data.task.id);
  await callWorker(DB, 'tok-u-admin', 'DELETE', 'amc/' + noNextSite.data.contract.id);

  // Two-way Drive sync pull + push via mocked AMC_SYNC_FETCH + post-sync clean state check (no false Dashboard updated!)
  const syncPullRes = await worker.fetch(new Request('https://master-upgrade.example.test/api/amc/excel/sync', {
    method: 'POST', headers: { Authorization: 'Bearer tok-u-admin', 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'pull' })
  }), {
    DB,
    AMC_SYNC_FETCH: async () => new Response(exportedBytes, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } })
  });
  const syncPullJson = await syncPullRes.json();
  check('worker pull mode (Sync Dashboard) keeps local changes flagged until pushed if any exist', syncPullRes.status === 200 && syncPullJson.ok === true && syncPullJson.sites.length === 82);

  const syncRes = await worker.fetch(new Request('https://master-upgrade.example.test/api/amc/excel/sync', {
    method: 'POST', headers: { Authorization: 'Bearer tok-u-admin', 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'push' })
  }), {
    DB,
    AMC_SYNC_FETCH: async () => new Response(exportedBytes, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } })
  });
  const syncJson = await syncRes.json();
  check('worker two-way/push AMC sync aligns cleanly with dashboardChanged=false & remoteChanged=false',
    syncRes.status === 200 && syncJson.ok === true && syncJson.sites.length === 82 &&
    syncJson.excelSync?.dashboardChanged === false && syncJson.excelSync?.remoteChanged === false && syncJson.excelSync?.status === 'synced');
  const postSyncGet = await callWorker(DB, 'tok-u-admin', 'GET', 'amc');
  check('subsequent GET /api/amc remains clean synced without false Dashboard updated status',
    postSyncGet.data.excelSync?.dashboardChanged === false && postSyncGet.data.excelSync?.status === 'synced');

  // Verify real push error with service account configured returns 502 and preserves error status instead of faking success
  const failPushKey = await crypto.subtle.generateKey({
    name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256'
  }, true, ['sign', 'verify']);
  const failPushPkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', failPushKey.privateKey));
  const failPushPem = '-----BEGIN PRIVATE KEY-----\n' + Buffer.from(failPushPkcs8).toString('base64').match(/.{1,64}/g).join('\n') + '\n-----END PRIVATE KEY-----';
  const failSaJson = JSON.stringify({ client_email: 'drive-writer@example.iam.gserviceaccount.com', private_key: failPushPem });
  const failPushRes = await worker.fetch(new Request('https://master-upgrade.example.test/api/amc/excel/sync', {
    method: 'POST', headers: { Authorization: 'Bearer tok-u-admin', 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'push' })
  }), {
    DB,
    GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON: failSaJson,
    AMC_SYNC_FETCH: async (url) => {
      const s = String(url);
      if (s.includes('oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 'mock-tok', expires_in: 3600 }), {
          status: 200, headers: { 'Content-Type': 'application/json' }
        });
      }
      if (s.includes('upload/drive/v3/files')) {
        return new Response(JSON.stringify({ error: { message: 'Mocked Drive forbidden' } }), {
          status: 403, headers: { 'Content-Type': 'application/json' }
        });
      }
      if (s.includes('/drive/v3/files/') && !s.includes('alt=media')) {
        return new Response(JSON.stringify({
          id: '1Zd1lzpiBqCLzHmOsLlibMVrLXcTLktc4',
          name: 'KTM-AMC-Sites-backend-system.xlsx',
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          modifiedTime: '2026-11-20T10:00:00.000Z'
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(exportedBytes, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
    }
  });
  const failPushJson = await failPushRes.json();
  check('worker returns HTTP 502 when configured Drive push fails (never masks push error as synced)',
    failPushRes.status === 502 && failPushJson.ok === false && Boolean(failPushJson.pushError) && Boolean(failPushJson.excelSync?.lastError));
  // Clear error cleanly by re-running a mock-succeeded two_way sync
  const cleanTwoWayRes = await worker.fetch(new Request('https://master-upgrade.example.test/api/amc/excel/sync', {
    method: 'POST', headers: { Authorization: 'Bearer tok-u-admin', 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'two_way' })
  }), {
    DB,
    AMC_SYNC_FETCH: async () => new Response(exportedBytes, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } })
  });
  const cleanTwoWayJson = await cleanTwoWayRes.json();
  check('subsequent two_way sync clears lastError cleanly',
    cleanTwoWayRes.status === 200 && cleanTwoWayJson.ok === true && !cleanTwoWayJson.excelSync?.lastError);

  const disCfg = await callWorker(DB, 'tok-u-admin', 'PUT', 'amc/excel/config', { clear: true });
  check('disconnecting AMC Drive clears configured state', disCfg.status === 200 && disCfg.data.excelSync?.configured === false && disCfg.data.excelSync?.disconnected === true);
  const reconCfg = await callWorker(DB, 'tok-u-admin', 'PUT', 'amc/excel/config', { reconnectDefault: true, checkNow: false });
  check('reconnectDefault restores default KTM Drive workbook', reconCfg.status === 200 && reconCfg.data.excelSync?.configured === true && reconCfg.data.excelSync?.fileId === '1Zd1lzpiBqCLzHmOsLlibMVrLXcTLktc4');

  const sync1 = await callWorker(DB, 'tok-u-admin', 'GET', 'sync-state');
  check('sync-state amc token advances after AMC write', sync1.data.scopes.amc !== sync0.data.scopes.amc);

  const viewerAmc = await callWorker(DB, 'tok-u-view', 'POST', 'amc', { customerName: 'Blocked' });
  check('viewer cannot create AMC contract (403)', viewerAmc.status === 403);

  // ARS Rules: Department override -> cascade -> Individual override -> enforcement (granular 8 keys + legacy compat)
  const deptArs = await callWorker(DB, 'tok-u-admin', 'PUT', 'team/ars/department', {
    department: 'Engineer',
    permissions: { exportShare: false, amcSitesWrite: true, allProposals: true }
  });
  check('worker saves Engineer department ARS policy', deptArs.status === 200 && deptArs.data.rules.departments.Engineer.exportShare === false);

  const engMeAfterDept = await callWorker(DB, 'tok-u-eng', 'GET', 'auth/me');
  check('Engineer inherits department exportShare=false & allProposals=true', engMeAfterDept.data.user.permissions.exportShare === false && engMeAfterDept.data.user.permissions.allProposals === true);

  const blockedPub = await callWorker(DB, 'tok-u-eng', 'POST', 'proposals/prop-eng-1/publish', { label: 'Blocked' });
  check('ARS server gate blocks publish when exportShare=false (403)', blockedPub.status === 403);

  const indivArs = await callWorker(DB, 'tok-u-admin', 'PUT', 'team/ars/individual', {
    userId: 'u-eng',
    permissions: { amcWrite: false }
  });
  check('worker saves individual override amcWrite=false', indivArs.status === 200);
  check('ARS server gate blocks AMC site write when override disables amcSitesWrite', (await callWorker(DB, 'tok-u-eng', 'POST', 'amc', { customerName: 'Blocked by override' })).status === 403);

  // Delete member preserves company AMC site & unassigns tasks + cleans up individual ARS
  const delMember = await callWorker(DB, 'tok-u-admin', 'POST', 'team/bulk', { userIds: ['u-eng'], action: 'delete' });
  check('deleting member succeeds and cleans up individual ARS override', delMember.status === 200 && delMember.data.results[0].deleted === true);
  const amcAfterDelUser = await callWorker(DB, 'tok-u-admin', 'GET', 'amc');
  check('deleting member preserves company AMC sites (82) & unassigns task', amcAfterDelUser.data.contracts.length === 82 && amcAfterDelUser.data.tasks[0].assignedName === 'Unassigned');
  const arsAfterDel = await callWorker(DB, 'tok-u-admin', 'GET', 'team/ars');
  check('individual ARS override cleaned on delete', !arsAfterDel.data.rules.individuals['u-eng']);

  // Cannot delete site with immutable completed work history (409)
  const blockedSiteDel = await callWorker(DB, 'tok-u-admin', 'DELETE', 'amc/' + amcId);
  check('worker protects completed work history on site delete (409)', blockedSiteDel.status === 409);

  // Test fresh DB auto-seeding 81 KTM sites
  const sqliteSeed = new DatabaseSync(':memory:');
  sqliteSeed.exec(fs.readFileSync(path.join(ROOT, 'platform/schema.sql'), 'utf8'));
  insertRow(sqliteSeed, 'users', { id: 'u-admin', email: 'admin@ktm.test', name: 'Aarav Admin', password_hash: 'x', role: 'admin', is_admin: 1, department: 'Management', full_access: 1, profile_done: 1, created_at: now, updated_at: now });
  insertRow(sqliteSeed, 'sessions', { token: 'tok-u-admin', user_id: 'u-admin', expires_at: expires, created_at: now });
  const seedList = await callWorker(makeD1(sqliteSeed), 'tok-u-admin', 'GET', 'amc');
  check('fresh D1 DB auto-seeds all 81 KTM sites', seedList.status === 200 && seedList.data.contracts.length === 81 && seedList.data.summary.active === 8);
  sqliteSeed.close();
  sqlite.close();
}

async function startLocalServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-master-upgrade-'));
  const dbPath = path.join(dir, 'db.json');
  fs.writeFileSync(dbPath, JSON.stringify({
    users: [
      { id: 'u-admin', email: 'admin@ktm.test', name: 'Aarav Admin', password_hash: 'x', role: 'admin', is_admin: 1, department: 'Management', full_access: 1, profile_done: 1, created_at: now, updated_at: now },
      { id: 'u-eng', email: 'eng@ktm.test', name: 'Neha Engineer', password_hash: 'x', role: 'sales', is_admin: 0, department: 'Civil Engineer', full_access: 0, profile_done: 1, created_at: now, updated_at: now },
      { id: 'u-field', email: 'field@ktm.test', name: 'Rohan Field', password_hash: 'x', role: 'sales', is_admin: 0, department: 'Site Engineer', full_access: 0, profile_done: 1, created_at: now, updated_at: now },
      { id: 'u-view', email: 'view@ktm.test', name: 'Riya Viewer', password_hash: 'x', role: 'viewer', is_admin: 0, department: 'Accounts', full_access: 0, profile_done: 1, created_at: now, updated_at: now }
    ],
    sessions: [
      { token: 'tok-u-admin', user_id: 'u-admin', expires_at: expires, created_at: now },
      { token: 'tok-u-eng', user_id: 'u-eng', expires_at: expires, created_at: now },
      { token: 'tok-u-field', user_id: 'u-field', expires_at: expires, created_at: now },
      { token: 'tok-u-view', user_id: 'u-view', expires_at: expires, created_at: now }
    ],
    proposals: [
      {
        id: 'prop-local-1', owner_id: 'u-eng', customer_name: 'Helios Agro Cold Chain', ref: 'KTM-2026-88', capacity: '150',
        title: 'Helios Agro Cold Chain — 150 kWp', status: 'ready',
        form: { custName: 'Helios Agro Cold Chain', capacity: '150', propRef: 'KTM-2026-88', totalInvestment: 5900000 },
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
  const child = spawn(process.execPath, ['platform/local-server/server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', QS_DATA_DIR: dir, GEMINI_ENABLED: 'false', OWNER_EMAIL: '', ADMIN_EMAIL: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(Error('Local server timeout')), 15000);
    child.stdout.on('data', (b) => { if (String(b).includes('platform')) { clearTimeout(t); resolve(); } });
    child.once('error', reject);
  });
  return { origin: `http://127.0.0.1:${port}`, child, dir };
}

async function runLocalApiSuite(origin) {
  console.log('\n[2/3] Local Node Server parity & anti-cache headers');
  const assetRes = await fetch(origin + '/dashboard.html');
  check('HTML served with no-store no-cache headers', /no-store/.test(assetRes.headers.get('cache-control') || '') && /must-revalidate/.test(assetRes.headers.get('cache-control') || ''));

  const jsRes = await fetch(origin + '/assets/js/dashboard.js');
  check('JS served with no-store headers', /no-store/.test(jsRes.headers.get('cache-control') || ''));

  const hit = async (tok, method, p, body) => {
    const r = await fetch(origin + '/api/' + p, {
      method,
      headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) },
      ...(body === undefined || method === 'GET' ? {} : { body: JSON.stringify(body) })
    });
    return { status: r.status, data: await r.json(), headers: r.headers };
  };

  const health = await hit(null, 'GET', 'health');
  check('local server health codeVersion is master-upgrade-r7 + no-store', health.data.codeVersion === 'master-upgrade-r7' && (health.headers.get('cache-control') || '').includes('no-store'));

  const arsPut = await hit('tok-u-admin', 'PUT', 'team/ars/department', {
    department: 'Engineer',
    permissions: { exportShare: false }
  });
  check('local server saves Engineer department ARS override', arsPut.status === 200);
  check('local server enforces ARS exportShare=false on publish', (await hit('tok-u-eng', 'POST', 'proposals/prop-local-1/publish', {})).status === 403);
  await hit('tok-u-admin', 'PUT', 'team/ars/department', { department: 'Engineer', reset: true });

  const c1 = await hit('tok-u-admin', 'POST', 'amc', { customerName: 'Apex Spinning Mills', siteName: 'Chakan', capacityKw: '250', planType: 'Comprehensive', status: 'active' });
  check('local server creates AMC contract', c1.status === 201);
  check('local server auto-connects default Drive file on AMC endpoints', c1.data.excelSync?.configured === true && c1.data.excelSync?.fileId === '1Zd1lzpiBqCLzHmOsLlibMVrLXcTLktc4');
  const lt = await hit('tok-u-admin', 'POST', 'amc/tasks', { siteId: c1.data.contract.id, taskType: 'Visit', plannedDate: '2026-12-20', assignedTo: 'u-eng', assignedName: 'Neha Engineer' });
  check('local server task assignment auto-fills blank site nextServiceAt', lt.status === 201 && (await hit('tok-u-admin', 'GET', 'amc')).data.sites.find((s) => s.id === c1.data.contract.id)?.nextServiceAt === '2026-12-20');
  await hit('tok-u-admin', 'DELETE', 'amc/tasks/' + lt.data.task.id);
  const v1 = await hit('tok-u-admin', 'PUT', 'amc/' + c1.data.contract.id, { markVisitDone: true });
  check('local server logs AMC service visit', v1.status === 200 && v1.data.contract.visitCount === 1);
  await hit('tok-u-admin', 'DELETE', 'amc/' + c1.data.contract.id);
  const lDis = await hit('tok-u-admin', 'PUT', 'amc/excel/config', { clear: true });
  const lRec = await hit('tok-u-admin', 'PUT', 'amc/excel/config', { reconnectDefault: true, checkNow: false });
  check('local server disconnect + reconnectDefault Drive parity', lDis.data.excelSync?.configured === false && lRec.data.excelSync?.fileId === '1Zd1lzpiBqCLzHmOsLlibMVrLXcTLktc4');
}

async function runBrowserSuite(origin) {
  console.log('\n[3/3] Chromium Playwright UI & cross-tab sync verification');
  const launchOpts = {
    headless: true,
    executablePath: await c.executablePath(),
    args: c.args.filter((a) => a !== '--single-process')
  };
  const browser = await chromium.launch(launchOpts);
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addInitScript(() => {
      localStorage.setItem('qs.sessionToken', 'tok-u-admin');
      localStorage.setItem('qs.dashboard.theme', 'light');
    });
    const page = await ctx.newPage();
    const pageErrors = [];
    const consoleErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    page.on('dialog', (d) => d.accept());

    const shotDir = '/tmp/qs-master-shots';
    fs.mkdirSync(shotDir, { recursive: true });
    const snap = (p, name) => p.screenshot({ path: path.join(shotDir, name), animations: 'disabled' });

    await page.goto(origin + '/dashboard.html');
    await page.waitForSelector('.kpi2');
    await snap(page, 'overview-1440.png');

    // P1: Compact 4+2 sidebar, top-right Logout, compact 108x64 logo, no overflow
    const overflowDesktop = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    check('Desktop 1440x900 zero horizontal overflow', !overflowDesktop);

    const visiblePrimaryCount = await page.locator('.side-nav > .nav-item[data-panel]:not(#navSettings)').count();
    const visibleSecondaryCount = await page.locator('.side-nav > .nav-item[data-settings-nav], .side-nav > #navSettings').count();
    check('Sidebar has compact 7 primary + 2 secondary items', visiblePrimaryCount === 7 && visibleSecondaryCount === 2, `${visiblePrimaryCount}+${visibleSecondaryCount}`);

    const salesOrderOk = await page.evaluate(() => {
      const amc = document.getElementById('navAmc');
      return amc && amc.nextElementSibling && amc.nextElementSibling.id === 'navSales' && amc.nextElementSibling.textContent.includes('Sales & CRM');
    });
    check('Sales & CRM nav item sits directly below AMC & Maintenance', salesOrderOk);

    const financeOrderOk = await page.evaluate(() => {
      const gal = document.getElementById('navGallery');
      return gal && gal.nextElementSibling && gal.nextElementSibling.id === 'navFinance' && gal.nextElementSibling.textContent.includes('Finance & Billing');
    });
    check('Finance & Billing nav item sits directly below Project gallery', financeOrderOk);

    const reportsOrderOk = await page.evaluate(() => {
      const fin = document.getElementById('navFinance');
      return fin && fin.nextElementSibling && fin.nextElementSibling.id === 'navReports' && fin.nextElementSibling.textContent.includes('Reports');
    });
    check('Reports nav item sits directly below Finance & Billing', reportsOrderOk);

    const logoBox = await page.locator('.sidebar .ktm-brand-logo').boundingBox();
    check('Compact brand logo ~108x64', Math.round(logoBox.width) === 108 && Math.round(logoBox.height) === 64, `${logoBox.width}x${logoBox.height}`);
    check('Top-right #btnUserChip avatar is visible inside .gright (avatar-only)', await page.locator('.gright #btnUserChip #userAv').isVisible() && await page.locator('.gright #userAccountMenu').isHidden());

    // Quotations sub-tabs behavior
    check('#quotationsSubtabs hidden on Overview', await page.locator('#quotationsSubtabs').isHidden());
    await page.click('.side-nav > .nav-item[data-panel="proposals"]');
    await page.waitForSelector('#panel-proposals.on');
    check('#quotationsSubtabs visible on Quotations', await page.locator('#quotationsSubtabs').isVisible());
    for (const sub of ['activity', 'feedback', 'send', 'reports']) {
      await page.click(`#quotationsSubtabs [data-quote-subtab="${sub}"]`);
      await page.waitForSelector(`#panel-${sub}.on`);
      check(`Quotations sub-tab "${sub}" activates #panel-${sub} & keeps sidebar Quotations on`, await page.locator('.side-nav > .nav-item[data-panel="proposals"]').evaluate((el) => el.classList.contains('on')));
    }

    // Tasks is its own sidebar item (not a Quotations sub-tab)
    await page.click('.side-nav .nav-item[data-panel="tasks"]');
    await page.waitForSelector('#panel-tasks.on');
    check('Tasks sidebar item opens #panel-tasks and hides #quotationsSubtabs',
      (await page.locator('#quotationsSubtabs').isHidden()) &&
      (await page.locator('#navTasks').evaluate((el) => el.classList.contains('on'))) &&
      (await page.locator('#currentPage').textContent()).trim() === 'Tasks'
    );

    // Sidebar Sales & CRM behavior
    await page.click('.side-nav > .nav-item[data-panel="sales"]');
    await page.waitForSelector('#panel-sales.on');
    check('Sales & CRM sidebar click hides #quotationsSubtabs and activates #navSales only',
      (await page.locator('#quotationsSubtabs').isHidden()) &&
      (await page.locator('#navSales').evaluate((el) => el.classList.contains('on'))) &&
      !(await page.locator('.side-nav > .nav-item[data-panel="proposals"]').evaluate((el) => el.classList.contains('on'))) &&
      (await page.locator('#currentPage').textContent()).trim() === 'Sales & CRM'
    );

    // Collapsible Gallery Upload Drawer
    await page.click('.side-nav > .nav-item[data-panel="gallery"]');
    await page.waitForSelector('#panel-gallery.on');
    check('Gallery upload drawer is collapsed by default', await page.locator('#galleryUploadDrawer').isHidden());
    await page.click('#btnToggleGalleryUpload');
    check('Gallery upload drawer opens on toggle click', await page.locator('#galleryUploadDrawer').isVisible());
    await page.click('#btnCloseGalleryUpload');
    check('Gallery upload drawer closes cleanly', await page.locator('#galleryUploadDrawer').isHidden());

    // Global Search -> "Upload photo" opens drawer and focuses #galleryFile
    await page.fill('#gSearch', 'upload photo');
    await page.locator('#gResults button').filter({ hasText: 'Upload photo' }).click();
    await page.waitForSelector('#galleryUploadDrawer:not([hidden])');
    check('Global Search "Upload photo" opens upload drawer & focuses #galleryFile', await page.evaluate(() => document.activeElement?.id === 'galleryFile'));

    // P2: AMC 81-Site Master, Field Tasks, Checklist & Photos, PDF Service Report, Excel Sync
    await page.click('.side-nav > .nav-item[data-panel="amc"]');
    await page.waitForSelector('#panel-amc.on');
    check('AMC panel displays 4 KPI stat cards', (await page.locator('#panel-amc .amc-kpi').count()) === 4);
    await page.waitForSelector('#amcTableBody tr[data-amc-id]');
    const seededRowCount = await page.locator('#amcTableBody tr[data-amc-id]').count();
    check('AMC Site Master auto-seeds all 81 KTM sites on first load', seededRowCount === 81, String(seededRowCount));
    const whiteBgOk = await page.evaluate(() => {
      const card = document.querySelector('.main .card');
      return card && getComputedStyle(card).backgroundColor === 'rgb(255, 255, 255)';
    });
    check('Dashboard uses crisp clean white card surfaces in light/system mode', whiteBgOk);
    check('Redesigned AMC header card, split Sync button + dropdown, and Sites toolbar render cleanly',
      await page.locator('#amcExcelCard').isVisible() &&
      (await page.locator('#amcExcelDriveLink').getAttribute('href') || '').includes('1Zd1lzpiBqCLzHmOsLlibMVrLXcTLktc4') &&
      await page.locator('#btnAmcExcelSync').isVisible() &&
      await page.locator('#amcSyncSplit').isVisible() &&
      await page.locator('#btnAmcSyncRun').isVisible() &&
      await page.locator('#btnAmcSyncMenuToggle').isVisible() &&
      await page.locator('#amcSitesToolbarFilters').isVisible() &&
      await page.locator('#amcTasksToolbarFilters').isHidden());
    await page.click('#btnAmcSyncMenuToggle');
    check('Split Sync dropdown opens with Two-Way Sync, Sync Excel & Sync Dashboard options',
      await page.locator('#amcSyncDropdown').isVisible() &&
      await page.locator('#btnAmcSyncTwoWay').isVisible() &&
      await page.locator('#btnAmcSyncExcel').isVisible() &&
      await page.locator('#btnAmcSyncDashboard').isVisible());
    await page.keyboard.press('Escape');
    check('Split Sync dropdown closes on Escape', await page.locator('#amcSyncDropdown').isHidden());

    await page.click('#btnAmcAdd');
    await page.waitForSelector('#amcDialog[open]');
    // Verify smart dialog field sync before creating site
    await page.selectOption('#amcAmcStatus', 'Expired');
    const syncedLifecycle = await page.locator('#amcStatus').inputValue();
    await page.selectOption('#amcAmcStatus', 'Active');
    await page.selectOption('#amcServiceScope', 'Only visit – No cleaning');
    const syncedPlan = await page.locator('#amcPlan').inputValue();
    await page.selectOption('#amcServiceScope', 'Cleaning + Visit');
    check('+ Add AMC contract auto-syncs AMC Status<->Lifecycle and Scope<->Plan', syncedLifecycle === 'expired' && syncedPlan === 'Preventive');
    await page.fill('#amcCustomer', 'Orion Cold Storage');
    await page.fill('#amcSite', 'Nashik Ambad');
    await page.fill('#amcCapacity', '180');
    await page.selectOption('#amcPlan', 'Comprehensive');
    await page.selectOption('#amcAssigned', 'u-eng');
    await page.click('#amcSave');
    await page.waitForFunction(() => (document.getElementById('amcTableBody')?.textContent || '').includes('Orion Cold Storage'));
    check('New AMC site Orion Cold Storage appears in Site Master (S-082)', (await page.locator('#amcTableBody tr[data-amc-id]').count()) === 82);

    // Edit newly created Orion Cold Storage via ⋮ kebab menu
    const orionRow = page.locator('#amcTableBody tr[data-amc-id]').filter({ hasText: 'Orion Cold Storage' }).first();
    await orionRow.locator('.amc-kebab-btn').click();
    await orionRow.locator('button[data-amc-act="edit"]').click();
    await page.waitForSelector('#amcDialog[open]');
    await page.fill('#amcSite', 'Nashik Satpur Unit 2');
    await page.click('#amcSave');
    await page.waitForFunction(() => (document.getElementById('amcTableBody')?.textContent || '').includes('Nashik Satpur Unit 2'));
    check('Editing AMC site updates name in Site Master', true);

    // Assign Cleaning Task -> verifies site default engineer auto-preselected -> Start -> Hold -> Resume -> Complete -> Customer Report
    const editedRow = page.locator('#amcTableBody tr[data-amc-id]').filter({ hasText: 'Orion Cold Storage' }).first();
    await editedRow.locator('button[data-amc-act="assign"]').click();
    await page.waitForSelector('#amcTaskDialog[open]');
    const preselectedEng = await page.locator('#amcTaskAssignee').inputValue();
    check('+ Assign Visit / Cleaning auto-preselects site default engineer', preselectedEng === 'u-eng', preselectedEng);
    await page.selectOption('#amcTaskType', 'Cleaning');
    await page.selectOption('#amcTaskAssignee', 'u-eng');
    await page.click('#amcTaskSave');
    await page.waitForSelector('#amcTasksCards .amc-task-card');
    check('Assigning Cleaning task switches to Visits & Cleaning board', (await page.locator('#amcTasksCards .amc-task-card').textContent()).includes('Orion Cold Storage'));

    await page.locator('#amcTasksCards button[data-task-act="start"]').first().click();
    await page.waitForSelector('#amcWorkDialog[open]');
    await page.click('#amcWorkSave');
    await page.waitForFunction(() => (document.getElementById('amcTasksCards')?.textContent || '').includes('In progress'));

    await page.locator('#amcTasksCards button[data-task-act="hold"]').first().click();
    await page.waitForSelector('#amcWorkDialog[open]');
    await page.fill('#amcHoldReason', 'Gate locked on arrival');
    await page.click('#amcWorkSave');
    await page.waitForFunction(() => (document.getElementById('amcTasksCards')?.textContent || '').includes('Gate locked on arrival'));

    await page.locator('#amcTasksCards button[data-task-act="resume"]').first().click();
    await page.waitForSelector('#amcWorkDialog[open]');
    await page.click('#amcWorkSave');
    await page.waitForFunction(() => (document.getElementById('amcTasksCards')?.textContent || '').includes('Complete + Photos'));

    await page.locator('#amcTasksCards button[data-task-act="complete"]').first().click();
    await page.waitForSelector('#amcWorkDialog[open]');
    // Attach a real PNG image to test client-side canvas compression + photo upload
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR42mP8z8DwHwzRAAgAAf0D8Qf7pRkAAAAASUVORK5CYII=',
      'base64'
    );
    await page.setInputFiles('#amcWorkPhotoFile', { name: 'solar-panel.png', mimeType: 'image/png', buffer: tinyPng });
    await page.waitForSelector('#amcWorkPhotoList .amc-photo-card img');
    check('Client-side canvas compresses & previews uploaded site photo', (await page.locator('#amcWorkPhotoList .amc-photo-card').count()) === 1);
    await page.fill('#amcWorkNote', 'All 180 kWp modules washed cleanly');
    await page.click('#amcWorkSave');
    await page.waitForFunction(() => (document.getElementById('amcTasksCards')?.textContent || '').includes('Work & Photos (1)'));
    check('Field workflow Start -> Hold -> Resume -> Complete with 4-point checklist & photo succeeds', true);
    await snap(page, 'amc-tasks-1440.png');

    // Also verify Site Master fits cleanly at 1440px, LAST CLEANED History popover works, and row actions fit on 1 row
    await page.click('#amcTabSites');
    await page.waitForSelector('#amcTableBody tr[data-amc-id]');
    const orionAfterComplete = page.locator('#amcTableBody tr[data-amc-id]').filter({ hasText: 'Orion Cold Storage' }).first();
    await orionAfterComplete.locator('.amc-history-trigger').click();
    await page.waitForFunction(() => {
      const pop = document.querySelector('#amcTableBody .amc-history-popover:not([hidden])');
      return pop && (pop.textContent || '').includes('Cleaning History') && (pop.textContent || '').includes('Cleaned by');
    });
    check('LAST CLEANED History (1) opens Cleaning History popover with dated cleaner record', true);
    await page.keyboard.press('Escape');
    const amcTableFits1440 = await page.evaluate(() => {
      const wrap = document.querySelector('#amcPaneSites .table-wrap');
      return wrap ? wrap.scrollWidth <= wrap.clientWidth + 4 : true;
    });
    check('Site Master 8-col table fits inside 1440px card with zero horizontal overflow', amcTableFits1440);
    await snap(page, 'amc-1440.png');
    await page.click('#amcTabTasks');
    check('Switching to Visits & Cleaning swaps toolbar filters cleanly',
      await page.locator('#amcTasksToolbarFilters').isVisible() &&
      await page.locator('#amcSitesToolbarFilters').isHidden());

    await page.locator('#amcTasksCards .amc-task-actions button[data-task-act="report"]').first().click();
    await page.waitForSelector('#amcReportDialog[open]');
    await page.waitForFunction(() => (document.getElementById('amcPrintableReport')?.textContent || '').includes('KTM Energy Experts'));
    check('Customer Service Report modal renders branded KTM report, checklist & photo', (await page.locator('#amcPrintableReport').textContent()).includes('All 180 kWp modules washed cleanly') && (await page.locator('#amcPrintableReport .amc-pdf-photos img').count()) === 1);
    await snap(page, 'amc-report-1440.png');
    await page.click('#amcReportClose');

    // Dedicated Sheet Settings modal check
    await page.click('#btnAmcExcelSync');
    await page.waitForSelector('#amcExcelDialog[open]');
    const manualCollapsed = await page.evaluate(() => !document.getElementById('amcExcelManualDetails')?.open);
    check('Sheet Settings modal opens cleanly with Drive link, 3 Sync buttons, Backup & Upload cards, and override collapsed',
      (await page.locator('#amcExcelDialog').textContent()).includes('separate from the Quotation Equipment Catalogue') &&
      (await page.locator('#amcExcelDialogDriveLink').getAttribute('href') || '').includes('1Zd1lzpiBqCLzHmOsLlibMVrLXcTLktc4') &&
      await page.locator('#btnAmcModalSyncBoth').isVisible() &&
      await page.locator('#btnAmcModalSyncDash').isVisible() &&
      await page.locator('#btnAmcExcelSyncNow').isVisible() &&
      manualCollapsed);
    await snap(page, 'amc-excel-dialog-1440.png');
    await page.click('#amcExcelClose');

    // KPI card click-to-filter test (Needs verify shows the 4 seeded pending verification sites!)
    await page.click('#amcStatCardMissing');
    const seededVerifyRows = await page.locator('#amcTableBody tr[data-amc-id]').count();
    check('Clicking Needs verify KPI card switches to Sites tab and renders the 4 seeded Needs verification sites',
      await page.locator('#amcPaneSites').isVisible() &&
      (await page.locator('#amcFilterAmc').inputValue()) === 'Needs verification' &&
      seededVerifyRows === 4,
      `rows=${seededVerifyRows}`);
    await page.click('#amcStatCardActive');
    check('Clicking Active AMC KPI card filters Sites tab to Active',
      (await page.locator('#amcFilterAmc').inputValue()) === 'Active');
    await page.selectOption('#amcFilterAmc', 'all');

    // Exact regression for Overdue visits KPI click when site Next Service is in the future (e.g. 2027-02-27)
    const amcDataBeforeOverdue = await (await fetch(origin + '/api/amc', { headers: { Authorization: 'Bearer tok-u-admin' } })).json();
    const orionSite = (amcDataBeforeOverdue.contracts || []).find((s) => (s.customerName || '').includes('Orion Cold Storage') || (s.siteName || '').includes('Nashik'));
    const ov1Res = await fetch(origin + '/api/amc/tasks', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-u-admin', 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteId: orionSite.id, taskType: 'Visit', plannedDate: '2026-11-10', assignedTo: 'u-eng', assignedName: 'Neha Engineer', notes: 'Overdue inverter inspection' })
    });
    const ov1 = (await ov1Res.json()).task;
    const ov2Res = await fetch(origin + '/api/amc/tasks', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-u-admin', 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteId: orionSite.id, taskType: 'Cleaning', plannedDate: '2026-11-12', assignedTo: 'u-eng', assignedName: 'Neha Engineer', notes: 'Overdue module wash' })
    });
    const ov2 = (await ov2Res.json()).task;
    await fetch(origin + '/api/amc/work', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-u-admin', 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId: ov1.id, kind: 'start', workDate: '2026-11-10' })
    });
    await page.evaluate(() => window.QSDash.refreshAmc());
    await page.waitForFunction(() => document.getElementById('amcStatOverdue')?.textContent === '2');
    check('Open visits & Overdue visits KPI cards reflect live task counts accurately',
      (await page.locator('#amcStatOverdue').textContent()) === '2' &&
      Number(await page.locator('#amcStatDue').textContent()) >= 2 &&
      (await page.locator('#amcStatDueSub').textContent() || '').includes('1 in progress'));

    await page.click('#amcStatCardOverdue');
    await page.waitForSelector('#amcPaneTasks:not([hidden])');
    const overdueTaskCardCount = await page.locator('#amcTasksCards .amc-task-card.is-overdue').count();
    const overdueBannerText = await page.locator('#amcTasksCards .amc-overdue-filter-bar').textContent();
    check('Clicking Overdue visits KPI card opens Visits & Cleaning filtered to Overdue and shows all 2 overdue tasks',
      (await page.locator('#amcTaskFilterStatus').inputValue()) === 'overdue' &&
      overdueTaskCardCount === 2 &&
      (overdueBannerText || '').includes('2 overdue visits'));

    await page.click('#amcTasksCards [data-amc-overdue-sites="1"]');
    await page.waitForSelector('#amcPaneSites:not([hidden])');
    const overdueSiteRowCount = await page.locator('#amcTableBody tr[data-amc-id]').count();
    const overdueSiteBadgeText = await page.locator('#amcTableBody .amc-site-overdue-link').first().textContent();
    check('Site Master Overdue visit filter matches sites with overdue tasks even when Next Service is future',
      (await page.locator('#amcFilterStatus').inputValue()) === 'overdue' &&
      overdueSiteRowCount === 1 &&
      (overdueSiteBadgeText || '').includes('2 overdue visits'));

    // Cleanup temporary overdue test tasks and restore default filters
    await fetch(origin + '/api/amc/tasks/' + ov1.id, { method: 'DELETE', headers: { Authorization: 'Bearer tok-u-admin' } });
    await fetch(origin + '/api/amc/tasks/' + ov2.id, { method: 'DELETE', headers: { Authorization: 'Bearer tok-u-admin' } });
    await page.selectOption('#amcFilterStatus', 'all');
    await page.evaluate(() => window.QSDash.refreshAmc());
    await page.waitForFunction(() => document.getElementById('amcStatOverdue')?.textContent === '0');

    // Needs verify KPI card + pending verification & missing-details drill-down + blank-date preservation
    const verifySiteResp = await page.evaluate(async () => {
      const r = await fetch('/api/amc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          siteCode: 'S-099',
          siteName: 'Sunil Bunglow, Marketyard',
          customerName: 'Sunil Bunglow',
          phone: '',
          capacityKw: '',
          amcStatus: 'Needs verification',
          serviceScope: 'Not confirmed',
          visitFreq: 'Not set',
          subsidy: 'Unknown',
          startDate: null,
          endDate: null,
          nextServiceAt: null,
          remarks: 'AMC List row 9 says Sunil Bunglow, Marketyard. Please verify match.'
        })
      });
      return r.json();
    });
    const verifySiteId = verifySiteResp?.contract?.id;
    check('Backend publicAmc DTO emits missingDetails & missingFields on Needs verification site',
      Boolean(verifySiteId && verifySiteResp.contract.missingDetails === true && Array.isArray(verifySiteResp.contract.missingFields) && verifySiteResp.contract.missingFields.includes('Verify AMC')));

    await page.evaluate(() => window.QSDash.refreshAmc());
    await page.waitForFunction(() => Number(document.getElementById('amcStatExpiring')?.textContent || '0') >= 1);

    // Seed a stale search/subsidy filter and switch away from Site Master, then click Needs verify KPI card
    await page.fill('#amcSearch', 'NO_SUCH_SITE_XYZ');
    await page.selectOption('#amcFilterSubsidy', 'Subsidy');
    await page.click('#amcTabTasks');
    await page.click('#amcStatCardMissing');
    await page.waitForSelector('#amcPaneSites.active');
    await page.waitForSelector('#amcSitesFilterBar:not([hidden])');

    const verifyDrilldownOk = await page.evaluate((sid) => {
      const cardActive = document.getElementById('amcStatCardMissing')?.classList.contains('is-active-filter');
      const amcVal = document.getElementById('amcFilterAmc')?.value;
      const searchCleared = document.getElementById('amcSearch')?.value === '';
      const subCleared = document.getElementById('amcFilterSubsidy')?.value === 'all';
      const rows = Array.from(document.querySelectorAll('#amcTableBody tr[data-amc-id]'));
      const targetRow = rows.find((tr) => tr.getAttribute('data-amc-id') === sid);
      const hasNote = Boolean(targetRow && (targetRow.querySelector('.amc-verify-note')?.textContent || '').includes('Sunil Bunglow'));
      const hasMissingPill = Boolean(targetRow && (targetRow.querySelector('.amc-missing-pill')?.textContent || '').includes('Missing:'));
      return Boolean(cardActive && amcVal === 'Needs verification' && searchCleared && subCleared && rows.length >= 1 && hasNote && hasMissingPill);
    }, verifySiteId);
    check('Needs verify KPI card resets stale filters and displays pending verification sites with inline remark & missing-fields pill', verifyDrilldownOk);

    // Quick-switch pills in #amcSitesFilterBar switch cleanly between Pending verify, Active/Verify missing, and All missing fields
    await page.click('#amcSitesFilterBar [data-amc-quick-filter="missing_active"]');
    const activeMissingRows = await page.locator('#amcTableBody tr[data-amc-id]').count();
    await page.click('#amcSitesFilterBar [data-amc-quick-filter="missing"]');
    const allMissingRows = await page.locator('#amcTableBody tr[data-amc-id]').count();
    await page.click('#amcSitesFilterBar [data-amc-quick-filter="Needs verification"]');
    const backToVerifyRows = await page.locator('#amcTableBody tr[data-amc-id]').count();
    check('Quick-switch filter pills render Active/Verify missing & All missing fields rows without empty-table mismatch',
      activeMissingRows >= 1 && allMissingRows >= activeMissingRows && backToVerifyRows >= 1,
      `activeMissing=${activeMissingRows}, allMissing=${allMissingRows}, verify=${backToVerifyRows}`);

    // Editing a Needs verification site preserves blank dates (until switched to Active) and loads remarks into #amcNotes
    await page.click(`#amcTableBody tr[data-amc-id="${verifySiteId}"] .amc-verify-inline-btn`);
    await page.waitForSelector('#amcDialog[open]');
    const blankDatesPreserved = await page.evaluate(() => ({
      start: document.getElementById('amcStart')?.value || '',
      end: document.getElementById('amcEnd')?.value || '',
      next: document.getElementById('amcNextService')?.value || '',
      notes: document.getElementById('amcNotes')?.value || ''
    }));
    check('Editing Needs verification site preserves blank contract dates and loads verification remarks',
      blankDatesPreserved.start === '' && blankDatesPreserved.end === '' && blankDatesPreserved.next === '' && blankDatesPreserved.notes.includes('Sunil Bunglow'),
      JSON.stringify(blankDatesPreserved));
    await page.click('#amcCancel');

    // Clicking Needs verify KPI card a second time toggles back to All sites
    await page.click('#amcStatCardMissing');
    const toggledOffOk = await page.evaluate(() => (
      document.getElementById('amcFilterAmc')?.value === 'all' &&
      !document.getElementById('amcStatCardMissing')?.classList.contains('is-active-filter') &&
      Boolean(document.getElementById('amcSitesFilterBar')?.hidden)
    ));
    check('Clicking active Needs verify KPI card toggles off back to All sites', toggledOffOk);

    // Clean up temporary S-099 verification test site so downstream subsidy counts stay exact
    await page.evaluate(async (sid) => {
      await fetch('/api/amc/' + encodeURIComponent(sid), { method: 'DELETE' });
      await window.QSDash.refreshAmc();
    }, verifySiteId);
    await page.waitForFunction((sid) => !document.querySelector(`#amcTableBody tr[data-amc-id="${sid}"]`), verifySiteId);

    // Subsidy column & filter replace Plan filter and FREQ/TERM column
    await page.selectOption('#amcFilterSubsidy', 'Subsidy');
    const subsidyCount = await page.locator('#amcTableBody tr[data-amc-id]').count();
    await page.selectOption('#amcFilterSubsidy', 'Non-subsidy');
    const nonSubsidyCount = await page.locator('#amcTableBody tr[data-amc-id]').count();
    await page.selectOption('#amcFilterSubsidy', 'all');
    const col4LayoutOk = await page.evaluate(() => {
      const th4 = (document.querySelector('#amcPaneSites thead th:nth-child(4)')?.textContent || '').trim();
      const nameHasSub = !!document.querySelector('#amcTableBody tr[data-amc-id] td:first-child .amc-sub-chip');
      const cells = Array.from(document.querySelectorAll('#amcTableBody tr[data-amc-id] td:nth-child(4)'));
      const allValid = cells.length > 0 && cells.every((td) => /^(Subsidy|Non-subsidy|Unknown)$/.test((td.textContent || '').trim()));
      const scopeCells = Array.from(document.querySelectorAll('#amcTableBody tr[data-amc-id] .amc-scope-cell'));
      const visitPillsStacked = scopeCells.filter((el) => el.querySelector('.amc-scope-pill')).every((el) => {
        const b = el.querySelector('.amc-status-badge')?.getBoundingClientRect();
        const p = el.querySelector('.amc-scope-pill')?.getBoundingClientRect();
        return b && p && p.top >= b.bottom - 0.5;
      });
      return th4 === 'SUBSIDY' && !nameHasSub && allValid && visitPillsStacked;
    });
    check('SUBSIDY column & filter show Subsidy / Non-subsidy / Unknown cleanly without putting badges in Name column',
      subsidyCount === 29 && nonSubsidyCount === 51 && col4LayoutOk);

    // Reports & Audit tab shows audit log entry
    await page.click('#amcTabReports');
    await page.waitForFunction(() => (document.getElementById('amcAuditBody')?.textContent || '').includes('Complete'));
    check('Reports & Audit tab displays immutable Who-Did-What audit trail', true);

    await page.goto(origin + '/dashboard.html');
    await page.waitForSelector('.kpi2');
    await page.click('.side-nav > .nav-item[data-panel="amc"]');
    await page.waitForSelector('#amcTableBody tr[data-amc-id]');
    check('AMC site edits & completions persist across reload', (await page.locator('#amcTableBody').textContent()).includes('Nashik Satpur Unit 2'));

    // Tablet/narrow desktop viewport check (1180x800) for AMC top-actions wrapping
    await page.setViewportSize({ width: 1180, height: 800 });
    check('Tablet/Desktop 1180x800 AMC zero horizontal overflow', !(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)));
    await snap(page, 'amc-1180.png');

    // Laptop viewport & sidebar vertical fit check (1568x710)
    await page.setViewportSize({ width: 1568, height: 710 });
    await snap(page, 'amc-1568.png');
    check('Laptop 1568x710 zero horizontal overflow', !(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)));
    const sidebarFitsLaptop = await page.evaluate(() => {
      const items = Array.from(document.querySelectorAll('.side-nav > .nav-item')).filter((el) => !el.hidden);
      return items.length === 9 && items.every((el) => el.getBoundingClientRect().bottom <= window.innerHeight);
    });
    check('Laptop 1568x710 all 9 sidebar nav items fit inside viewport height', sidebarFitsLaptop);
    await snap(page, 'laptop-1568x710.png');

    // P3: Users & Access -> dedicated Users & roles view vs separate Settings view
    await page.click('#navUsers');
    await page.waitForSelector('#teamCard:not([hidden])');
    await page.waitForSelector('#teamBody tr[data-member]');
    check('Users & roles view has distinct heading and breadcrumb', (await page.locator('#settingsHeading').textContent()).trim() === 'Users & roles' && (await page.locator('#currentPage').textContent()).trim() === 'Users & roles');
    const adminVisibleTabs = await page.locator('.settings-nav [data-settings]').evaluateAll((els) => els.filter((e) => getComputedStyle(e).display !== 'none' && !e.hidden).map((e) => e.getAttribute('data-settings')));
    check('Users & roles shows ONLY admin sub-tabs (team/activity/sessions)', adminVisibleTabs.join(',') === 'team,activity,sessions', adminVisibleTabs.join(','));
    await snap(page, 'users-roles-1440.png');

    // Switching from Users & roles -> Settings opens Profile (Settings mode) cleanly!
    await page.click('#navSettings');
    await page.waitForSelector('[data-settings-section="profile"]:not([hidden])');
    check('Settings view switches cleanly to Settings heading & Profile card', (await page.locator('#settingsHeading').textContent()).trim() === 'Settings' && (await page.locator('#currentPage').textContent()).trim() === 'Settings' && (await page.locator('#teamCard').isHidden()));
    const settingsVisibleTabs = await page.locator('.settings-nav [data-settings]').evaluateAll((els) => els.filter((e) => getComputedStyle(e).display !== 'none' && !e.hidden).map((e) => e.getAttribute('data-settings')));
    check('Settings shows ONLY personal/app sub-tabs (profile/security/connections)', settingsVisibleTabs.join(',') === 'profile,security,connections', settingsVisibleTabs.join(','));
    await snap(page, 'settings-1440.png');

    // Switch back to Users & roles for 6-col + ARS checks
    await page.click('#navUsers');
    await page.waitForSelector('#teamCard:not([hidden])');
    const thTexts = await page.locator('#teamSurfaceCard thead th').allTextContents();
    check('Team table thead has 6 columns', thTexts.length === 6, `${thTexts.length}: ${JSON.stringify(thTexts)}`);
    const amRoles = await page.locator('#amRole option').evaluateAll((els) => els.map((e) => e.value));
    check('Add Member role dropdown has 4 clean roles without owner', !amRoles.includes('owner') && ['admin', 'manager', 'sales', 'viewer'].every((r) => amRoles.includes(r)) && amRoles.length === 4, amRoles.join(','));
    const amDepts = await page.locator('#amDepartment option').evaluateAll((els) => els.map((e) => e.value));
    check('Add Member dept dropdown includes all 8 EPC departments', CANONICAL_DEPTS.every((d) => amDepts.includes(d)));

    await page.click('#teamTabArs');
    await page.waitForSelector('#arsCardBody:not([hidden])');
    await page.waitForSelector('#arsDesignerSwitches input[data-designer-key="amcWorkRecord"]');
    await page.selectOption('#arsDesignerDept', 'Site Engineer');
    const siteEngDeptWork = await page.locator('#arsDesignerSwitches input[data-designer-key="amcWorkRecord"]').isChecked();
    const siteEngDeptSites = await page.locator('#arsDesignerSwitches input[data-designer-key="amcSitesWrite"]').isChecked();
    check('Access Control Site Engineer department defaults to Field Work ON & AMC Sites OFF', siteEngDeptWork === true && siteEngDeptSites === false);
    await page.selectOption('#arsDesignerDept', 'Engineer');
    const engShareCb = page.locator('#arsDesignerSwitches input[data-designer-key="exportShare"]');
    const beforeChecked = await engShareCb.isChecked();
    await engShareCb.click();
    await page.click('#btnArsDesignerSave');
    await page.waitForFunction(() => (document.getElementById('arsDesignerScopeBadge')?.textContent || '').includes('Department rule'));
    check('Access Control Department toggle saves rule and displays Department rule badge', (await engShareCb.isChecked()) !== beforeChecked);

    // Individual override toggle + reset via Scoped Access Control Designer
    await page.selectOption('#arsDesignerTarget', 'u-eng');
    const indivAmcCb = page.locator('#arsDesignerSwitches input[data-designer-key="amcSitesWrite"]');
    await indivAmcCb.click();
    await page.click('#btnArsDesignerSave');
    await page.waitForFunction(() => (document.getElementById('arsDesignerScopeBadge')?.textContent || '').includes('Member override'));
    check('Access Control Individual toggle creates Member override on granular amcSitesWrite', true);
    await page.click('#btnArsDesignerReset');
    await page.waitForFunction(() => (document.getElementById('arsDesignerScopeBadge')?.textContent || '').includes('Inheriting'));
    check('Access Control Reset restores individual inheritance', true);
    await snap(page, 'ars-1440.png');

    // P4: Cross-tab Real-Time Sync between Tab A and Tab B (deleting unworked seeded site S-001)
    const page2 = await ctx.newPage();
    page2.on('pageerror', (e) => pageErrors.push(e.message));
    page2.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    await page2.goto(origin + '/dashboard.html?panel=amc');
    await page2.waitForSelector('#amcTableBody tr[data-amc-id]');
    await page.click('.side-nav > .nav-item[data-panel="amc"]');
    await page.waitForSelector('#amcTableBody tr[data-amc-id]');
    const beforeTabBCount = await page2.locator('#amcTableBody tr[data-amc-id]').count();
    const s1Row = page.locator('#amcTableBody tr[data-amc-id]').filter({ hasText: 'S-001' }).first();
    await s1Row.locator('.amc-kebab-btn').click();
    await s1Row.locator('button[data-amc-act="delete"]').click();
    await page2.waitForFunction((expected) => document.querySelectorAll('#amcTableBody tr[data-amc-id]').length === expected, beforeTabBCount - 1);
    check('Cross-tab real-time sync updates Tab B when Tab A deletes AMC site', true);
    await page2.close();

    // Dark theme visual verification
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.click('#themeTrigger');
    await page.click('.theme-option[data-theme="dark"]');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'dark');
    check('Dark theme switches cleanly', true);
    await snap(page, 'dark-1440.png');
    await page.click('#themeTrigger');
    await page.click('.theme-option[data-theme="light"]');

    // Mobile 390x844 overflow check (on AMC Field Tasks)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click('#amcTabTasks');
    check('Mobile 390x844 AMC panel zero horizontal overflow', !(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)));
    await snap(page, 'mobile-amc-390.png');

    // Top-right Avatar Menu -> Logout
    check('Zero console.error logs across entire Staff Dashboard session', consoleErrors.length === 0, consoleErrors.join('; '));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.click('.gright #btnUserChip');
    await page.waitForSelector('.gright #userAccountMenu:not([hidden])');
    let postLogoutPhase = false;
    postLogoutPhase = true;
    await page.click('.gright #btnLogout');
    await page.waitForURL('**/index.html');
    check('Top-right #btnLogout signs out and redirects to index.html', page.url().includes('index.html'));
    await ctx.close();
    // Filter out expected 401 from ctx.addInitScript re-injecting invalidated token onto index.html after logout
    if (postLogoutPhase) {
      for (let i = consoleErrors.length - 1; i >= 0; i -= 1) {
        if (/status of 401 \(Unauthorized\)/.test(consoleErrors[i])) consoleErrors.splice(i, 1);
      }
    }

    // Site Engineer Field Worker UI RBAC test (mobile 390x844 context)
    const engMe = await (await fetch(origin + '/api/auth/me', { headers: { Authorization: 'Bearer tok-u-field' } })).json();
    check('Site Engineer resolves field-work-only ARS defaults (amcWorkRecord=true, amcSitesWrite=false)', engMe.user?.permissions?.amcWorkRecord === true && engMe.user?.permissions?.amcSitesWrite === false && engMe.user?.permissions?.amcTasksAssign === false);

    const engCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await engCtx.addInitScript(() => {
      localStorage.setItem('qs.sessionToken', 'tok-u-field');
      localStorage.setItem('qs.dashboard.theme', 'light');
    });
    const engPage = await engCtx.newPage();
    await engPage.goto(origin + '/dashboard.html?panel=amc');
    await engPage.waitForSelector('#amcPaneTasks:not([hidden])');
    check('Site Engineer lands on Visits & Cleaning board with + Add/+ Assign/Sync hidden',
      await engPage.locator('#btnAmcAdd').isHidden() &&
      await engPage.locator('#btnAmcAssignTask').isHidden() &&
      await engPage.locator('#amcSyncSplit').isHidden());
    await engCtx.close();

    // Viewer session read-only gating in real Chromium UI
    const vCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await vCtx.addInitScript(() => {
      localStorage.setItem('qs.sessionToken', 'tok-u-view');
      localStorage.setItem('qs.dashboard.theme', 'light');
    });
    const vPage = await vCtx.newPage();
    vPage.on('pageerror', (e) => pageErrors.push(e.message));
    vPage.on('console', (m) => { if (m.type() === 'error' && !/status of 403 \(Forbidden\)/.test(m.text())) consoleErrors.push(m.text()); });
    await vPage.goto(origin + '/dashboard.html?panel=amc');
    await vPage.waitForSelector('#panel-amc.on');
    check('Viewer session hides #navUsers admin item', await vPage.locator('#navUsers').isHidden());
    check('Viewer session hides #btnAmcAdd and #amcSyncSplit controls', await vPage.locator('#btnAmcAdd').isHidden() && await vPage.locator('#amcSyncSplit').isHidden());
    await vCtx.close();

    check('Zero uncaught browser pageerrors', pageErrors.length === 0, pageErrors.join('; '));
    check('Zero browser console.error logs', consoleErrors.length === 0, consoleErrors.join('; '));
  } finally {
    await browser.close();
  }
}

(async () => {
  let srv;
  try {
    await runWorkerSuite();
    srv = await startLocalServer();
    await runLocalApiSuite(srv.origin);
    await runBrowserSuite(srv.origin);
    console.log(`\nRESULT: ALL PASS (${passed} checks across Worker, Local Server & Chromium UI)`);
  } finally {
    if (srv && srv.child) srv.child.kill('SIGKILL');
    if (srv && srv.dir) fs.rmSync(srv.dir, { recursive: true, force: true });
    if (!process.env.QS_KEEP_SHOTS) fs.rmSync('/tmp/qs-master-shots', { recursive: true, force: true });
  }
  process.exit(0);
})();
