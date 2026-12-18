/* Tasks Manager (Phase 1): Cloudflare Worker + shared rules.
   Run: node qa/tasks-manager.test.mjs
   Drives the real Worker against in-memory SQLite (D1-shaped adapter) and the
   pure rules in platform/task-core.mjs. Covers: who sees which task, Access
   Control toggles, the status flow (hold needs a reason, Management check,
   closed-task lock), soft delete + restore, append-only history, and that the
   legacy `status` field keeps its open | done | cancelled meaning. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import * as core from '../platform/task-core.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const entry = await import('../platform/cloudflare/src/worker.js');

let pass = 0;
const t = (name, cond, extra) => {
  assert.ok(cond, `FAIL: ${name}${extra !== undefined ? ' → ' + String(extra).slice(0, 400) : ''}`);
  pass++;
  console.log('  ✓', name);
};

/* Minimal D1 binding over node:sqlite. Anonymous ? params only, like D1. */
function d1Over(sqlite) {
  const stmt = (sql, params) => {
    const text = String(sql);
    const verb = text.trim().split(/\s+/)[0].toUpperCase();
    /* D1 .first()/.all() also work on INSERT/UPDATE/DELETE ... RETURNING
       (reference allocation relies on it); node:sqlite needs .get()/.all(). */
    const returnsRows = verb === 'SELECT' || verb === 'WITH' || verb === 'PRAGMA' ||
      verb === 'EXPLAIN' || /\bRETURNING\b/i.test(text);
    if (returnsRows) {
      return {
        run: async () => {
          const rows = sqlite.prepare(sql).all(...params);
          return { success: true, meta: { changes: rows.length, last_row_id: 0 } };
        },
        first: async () => sqlite.prepare(sql).get(...params) ?? null,
        all: async () => ({ results: sqlite.prepare(sql).all(...params) })
      };
    }
    return {
      run: async () => {
        const info = sqlite.prepare(sql).run(...params);
        return {
          success: true,
          meta: {
            changes: Number(info.changes || 0),
            last_row_id: Number(info.lastInsertRowid || 0)
          }
        };
      },
      first: async () => null,
      all: async () => ({ results: [] })
    };
  };
  return {
    prepare(sql) {
      /* D1 permits .run()/.first()/.all() with no .bind() for param-less SQL. */
      return { bind: (...params) => stmt(sql, params), ...stmt(sql, []) };
    },
    async batch(stmts) {
      return Promise.all(stmts.map((s) => s.run()));
    },
    async exec(sql) {
      sqlite.exec(sql);
      return { success: true };
    }
  };
}


const call = (entry, db, method, urlPath, { body, headers = {}, ip = '10.9.9.9', appUrl = 'https://studio.test' } = {}) =>
  entry.default.fetch(
    new Request('https://studio.test' + urlPath, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': ip,
        ...headers
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    }),
    { DB: db, APP_URL: appUrl },
    {}
  );

async function asJson(res) {
  let jsonBody = null;
  try { jsonBody = await res.clone().json(); } catch (_) { /* non-JSON */ }
  return { status: res.status, json: jsonBody, headers: res.headers };
}

function freshDb() {
  const sqlite = new DatabaseSync(':memory:');
  /* An OLD tasks table (before the Tasks Manager) proves the runtime migration. */
  const schema = fs.readFileSync(path.join(ROOT, 'platform/schema.sql'), 'utf8')
    .replace(/completed_at  TEXT,[\s\S]*?checklist_json   TEXT NOT NULL DEFAULT '\[\]'\n\);/, 'completed_at  TEXT\n);')
    .replace(/CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks\(assignee_id\);/, '')
    .replace(/CREATE TABLE IF NOT EXISTS task_events \([\s\S]*?\);\nCREATE INDEX IF NOT EXISTS idx_task_events_task ON task_events\(task_id, at\);/, '');
  assert.ok(!/stage_changed_at|task_events/.test(schema), 'test schema must be the pre-Tasks-Manager shape');
  sqlite.exec(schema);
  return { db: d1Over(sqlite), sqlite };
}

/* ---------- 1. pure rules ---------- */
console.log('— task-core rules —');
{
  t('legacy rows read their stage from status', core.taskStageOf({ status: 'done' }) === 'done' && core.taskStageOf({ status: 'open' }) === 'todo' && core.taskStageOf({ status: 'cancelled' }) === 'cancelled');
  t('stage maps back to the legacy status', core.taskStatusForStage('on_hold') === 'open' && core.taskStatusForStage('closed') === 'done' && core.taskStatusForStage('cancelled') === 'cancelled');
  t('a status-only legacy write wins over a stale stage', core.taskStageOf({ status: 'done', stage: 'in_progress' }) === 'done');
  const staff = core.taskCapabilities({ tasksUse: true, tasksCreate: true }, 'sales');
  const viewer = core.taskCapabilities({ tasksUse: true, tasksCreate: true, tasksManage: true }, 'viewer');
  t('viewer role stays read-only whatever the toggles say', viewer.writer === false && core.taskRowRights({ owner_id: 'v', assignee_id: 'v' }, 'v', viewer).work === false);
  const row = { id: 'x', owner_id: 'boss', assignee_id: 'me', status: 'open', stage: 'todo' };
  const r = core.taskRowRights(row, 'me', staff);
  t('assignee can work on but not edit someone else’s task', r.see && r.work && !r.edit && !r.del && !r.cancel);
  t('stranger without View team cannot see the task', !core.taskRowRights(row, 'other', staff).see);
  t('personal tasks can be deleted by their maker without the Delete toggle', core.taskRowRights({ owner_id: 'me', assignee_id: 'me', status: 'open' }, 'me', staff).del);
  t('every role default has all six task keys', Object.values(core.TASK_ROLE_DEFAULTS).every((d) => core.TASK_PERMISSION_KEYS.every((k) => typeof d[k] === 'boolean')));
  t('Management department gets everything except Delete', core.TASK_DEPT_DEFAULTS.Management.tasksManage && !core.TASK_DEPT_DEFAULTS.Management.tasksDelete);
  const durations = core.taskStageDurations({ created_at: '2026-01-01T00:00:00Z' }, [
    { kind: 'created', at: '2026-01-01T00:00:00Z', to_value: 'todo' },
    { kind: 'stage', at: '2026-01-02T00:00:00Z', from_value: 'todo', to_value: 'in_progress' },
    { kind: 'stage', at: '2026-01-04T00:00:00Z', from_value: 'in_progress', to_value: 'done' }
  ]);
  t('time in each stage is measured from the history', durations.todo === 864e5 && durations.in_progress === 2 * 864e5 && !durations.done);
}

/* ---------- 2. Worker routes ---------- */
console.log('— worker routes —');
const { db, sqlite } = freshDb();
const now = new Date().toISOString();
await db.prepare(`INSERT INTO users (id, email, name, password_hash, role, full_access, profile_done, created_at, updated_at) VALUES ('usr_seed', 'seed@example.test', 'Seed Owner', 'x', 'owner', 1, 1, ?, ?)`).bind(now, now).run();
await db.prepare(`INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES ('tok_seed', 'usr_seed', ?, ?)`).bind(new Date(Date.now() + 864e5).toISOString(), now).run();
async function makeUser(email, name, role, department) {
  const reg = await asJson(await call(entry, db, 'POST', '/api/auth/register', {
    headers: { Authorization: 'Bearer tok_seed' },
    body: { email, name, password: 'Tasks-pass-9', role: 'Viewer' }
  }));
  assert.equal(reg.status, 201, JSON.stringify(reg.json));
  await db.prepare('UPDATE users SET role = ?, department = ? WHERE id = ?').bind(role, department || '', reg.json.member.id).run();
  const login = await asJson(await call(entry, db, 'POST', '/api/auth/login', { body: { email, password: 'Tasks-pass-9' } }));
  assert.equal(login.status, 200, 'login ' + email);
  return { id: reg.json.member.id, auth: { Authorization: 'Bearer ' + login.json.token } };
}
const owner = await makeUser('owner@tasks.test', 'Olivia Owner', 'owner', 'Management');
const mgmt = await makeUser('mgmt@tasks.test', 'Manish Management', 'sales', 'Management');
const s1 = await makeUser('s1@tasks.test', 'Sana Sales', 'sales', 'Sales');
const s2 = await makeUser('s2@tasks.test', 'Sohan Sales', 'sales', 'Sales');
const viewer = await makeUser('viewer@tasks.test', 'Vik Viewer', 'viewer', 'Sales');
const api = async (who, method, url, body) => asJson(await call(entry, db, method, url, { headers: who.auth, body }));

let r = await api(s1, 'GET', '/api/auth/me');
const perms = (r.json && (r.json.user || r.json).permissions) || {};
t('signed-in user carries the six task permissions', core.TASK_PERMISSION_KEYS.every((k) => typeof perms[k] === 'boolean') && perms.tasksUse && perms.tasksCreate && !perms.tasksAssign && !perms.tasksDelete, JSON.stringify(perms));
r = await api(mgmt, 'GET', '/api/auth/me');
const mperms = (r.json && (r.json.user || r.json).permissions) || {};
t('Management department member can assign, view team and manage, but not delete', mperms.tasksAssign && mperms.tasksViewTeam && mperms.tasksManage && !mperms.tasksDelete, JSON.stringify(mperms));

r = await api(s1, 'POST', '/api/tasks', { title: 'Call Patil about roof', dueInDays: 2, priority: 'high', type: 'enquiry_followup' });
t('sales member creates a task for self', r.status === 201 && r.json.task.assigneeId === s1.id && r.json.task.stage === 'todo' && r.json.task.status === 'open' && r.json.task.priority === 'high', JSON.stringify(r.json));
const own = r.json.task;
r = await api(s1, 'POST', '/api/tasks', { title: 'For Sohan', assigneeId: s2.id });
t('assigning to someone else needs Tasks: Assign', r.status === 403, r.status);
r = await api(mgmt, 'POST', '/api/tasks', { title: 'Site survey at Baner', assigneeId: s1.id, dueAt: new Date(Date.now() + 3 * 864e5).toISOString(), estDays: 2, type: 'site_survey' });
t('Management assigns a task to a sales member', r.status === 201 && r.json.task.assigneeId === s1.id && r.json.task.assignedById === mgmt.id && r.json.task.assigneeName === 'Sana Sales', JSON.stringify(r.json));
const assigned = r.json.task;
r = await api(mgmt, 'POST', '/api/tasks', { title: 'Ghost', assigneeId: 'usr_nobody' });
t('cannot assign to someone who is not a team member', r.status === 400, r.status);

r = await api(s1, 'GET', '/api/tasks');
t('assignee sees own and assigned tasks', r.status === 200 && r.json.tasks.some((x) => x.id === own.id) && r.json.tasks.some((x) => x.id === assigned.id));
t('list response carries people and access flags', Array.isArray(r.json.people) && r.json.people.some((p) => p.id === s2.id) && r.json.access && r.json.access.create === true && r.json.access.assign === false && r.json.access.viewTeam === false);
r = await api(s2, 'GET', '/api/tasks');
t('other sales member does not see them', r.status === 200 && !r.json.tasks.some((x) => x.id === own.id || x.id === assigned.id));
r = await api(mgmt, 'GET', '/api/tasks');
t('Management sees the whole team', r.json.tasks.some((x) => x.id === own.id) && r.json.tasks.some((x) => x.id === assigned.id));
r = await api(s2, 'PUT', '/api/tasks/' + assigned.id, { stage: 'done' });
t('outsider cannot touch a task they cannot see', r.status === 404, r.status);

r = await api(s1, 'PUT', '/api/tasks/' + assigned.id, { stage: 'on_hold' });
t('On hold needs a reason', r.status === 400 && /reason/i.test(r.json.error), r.status);
r = await api(s1, 'PUT', '/api/tasks/' + assigned.id, { stage: 'on_hold', holdReason: 'Customer travelling' });
t('assignee puts the task on hold with a reason', r.status === 200 && r.json.task.stage === 'on_hold' && r.json.task.status === 'open' && r.json.task.holdReason === 'Customer travelling');
r = await api(s1, 'PUT', '/api/tasks/' + assigned.id, { dueAt: new Date(Date.now() + 9 * 864e5).toISOString() });
t('assignee cannot move the due date of a task given to them', r.status === 403, r.status);
r = await api(s1, 'PUT', '/api/tasks/' + assigned.id, { assigneeId: s2.id });
t('assignee cannot reassign without Tasks: Assign', r.status === 403, r.status);
r = await api(s1, 'PUT', '/api/tasks/' + assigned.id, { stage: 'cancelled' });
t('assignee cannot cancel a task someone else created', r.status === 403, r.status);
r = await api(s1, 'PUT', '/api/tasks/' + assigned.id, { notes: 'Will call Monday', stage: 'in_progress' });
t('assignee resumes work and adds notes', r.status === 200 && r.json.task.stage === 'in_progress' && r.json.task.holdReason === '' && r.json.task.notes === 'Will call Monday');
r = await api(s1, 'POST', '/api/tasks/' + assigned.id + '/comments', { comment: 'Roof photos received' });
t('assignee can comment', r.status === 201 && r.json.event.kind === 'comment');
r = await api(s1, 'PUT', '/api/tasks/' + assigned.id, { status: 'done' });
t('legacy status=done still completes the task', r.status === 200 && r.json.task.stage === 'done' && r.json.task.status === 'done' && !!r.json.task.completedAt);

r = await api(s1, 'PUT', '/api/tasks/settings', { managementCheck: true });
t('only Owner/Admin can switch on the Management check', r.status === 403, r.status);
r = await api(owner, 'PUT', '/api/tasks/settings', { managementCheck: true });
t('Owner switches on the Management check', r.status === 200 && r.json.settings.managementCheck === true);
r = await api(s1, 'GET', '/api/tasks');
t('access flags report the Management check', r.json.access.managementCheck === true);
r = await api(s1, 'PUT', '/api/tasks/' + assigned.id, { stage: 'closed' });
t('assignee cannot close (Management check)', r.status === 403, r.status);
r = await api(mgmt, 'PUT', '/api/tasks/' + assigned.id, { stage: 'closed' });
t('Management closes a done task', r.status === 200 && r.json.task.stage === 'closed' && r.json.task.status === 'done' && r.json.task.closedById === mgmt.id);
r = await api(s1, 'PUT', '/api/tasks/' + assigned.id, { status: 'open' });
t('closed tasks are locked for everyone but Management', r.status === 403, r.status);
r = await api(mgmt, 'PUT', '/api/tasks/' + assigned.id, { status: 'open' });
t('Management can reopen a closed task', r.status === 200 && r.json.task.stage === 'todo' && r.json.task.status === 'open' && r.json.task.completedAt === null);

r = await api(s1, 'DELETE', '/api/tasks/' + assigned.id);
t('assignee cannot delete a task given to them', r.status === 403, r.status);
r = await api(mgmt, 'DELETE', '/api/tasks/' + assigned.id);
t('Management (no Delete toggle) cannot delete someone else’s task', r.status === 403, r.status);
r = await api(s1, 'DELETE', '/api/tasks/' + own.id);
t('maker deletes a personal task', r.status === 200 && r.json.ok === true);
r = await api(s1, 'GET', '/api/tasks');
t('deleted task leaves the list', !r.json.tasks.some((x) => x.id === own.id));
const raw = sqlite.prepare('SELECT status, deleted_at, stage FROM tasks WHERE id = ?').get(own.id);
t('delete is soft: row kept, counted as cancelled, stage kept', raw && raw.status === 'cancelled' && !!raw.deleted_at && raw.stage === 'todo', JSON.stringify(raw));
r = await api(s1, 'GET', '/api/tasks?deleted=1');
t('deleted list shows it to its maker', r.json.tasks.some((x) => x.id === own.id && x.deletedAt));
r = await api(s1, 'PUT', '/api/tasks/' + own.id, { title: 'Edit while deleted' });
t('deleted tasks cannot be edited', r.status === 409, r.status);
r = await api(s1, 'POST', '/api/tasks/' + own.id + '/restore');
t('restore brings it back as it was', r.status === 200 && r.json.task.stage === 'todo' && r.json.task.status === 'open' && !r.json.task.deletedAt);
r = await api(owner, 'DELETE', '/api/tasks/' + assigned.id);
t('Owner can delete any task', r.status === 200);

r = await api(owner, 'GET', '/api/tasks/' + assigned.id + '/history');
const kinds = (r.json.events || []).map((e) => e.kind);
t('history records every step with who did it', r.status === 200 && ['created', 'assigned', 'stage', 'comment', 'reopened', 'deleted'].every((k) => kinds.includes(k)) && r.json.events.every((e) => e.actorId), kinds.join(','));
t('history shows the hold reason', r.json.events.some((e) => e.to === 'on_hold' && e.detail === 'Customer travelling'));
t('history returns time spent per stage', r.json.stageDurations && typeof r.json.stageDurations === 'object');
let blocked = false;
try { sqlite.prepare("UPDATE task_events SET detail = 'tampered'").run(); } catch (_) { blocked = true; }
let blockedDelete = false;
try { sqlite.prepare('DELETE FROM task_events').run(); } catch (_) { blockedDelete = true; }
t('history cannot be edited or deleted', blocked && blockedDelete);

r = await api(viewer, 'POST', '/api/tasks', { title: 'Viewer task' });
t('read-only viewer cannot create tasks', r.status === 403, r.status);
r = await api(viewer, 'GET', '/api/tasks');
t('read-only viewer can still open the list', r.status === 200 && r.json.access.create === false);

/* Access Control: an individual override is honoured by the task routes. */
await db.prepare(`INSERT INTO app_settings (key, value, updated_at) VALUES ('ars_access_rules', ?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(JSON.stringify({ version: 2, individuals: { [s2.id]: { tasksAssign: true, tasksViewTeam: true } } }), now).run();
r = await api(s2, 'POST', '/api/tasks', { title: 'Delegated by Sohan', assigneeId: s1.id });
t('Access Control override lets a member assign', r.status === 201 && r.json.task.assigneeId === s1.id, r.status);
r = await api(s2, 'GET', '/api/tasks');
t('Access Control View team shows team tasks', r.json.tasks.some((x) => x.id === own.id));
r = await api(owner, 'GET', '/api/team/ars');
t('ARS designer lists the six task controls', r.status === 200 && core.TASK_PERMISSION_KEYS.every((k) => (r.json.permissions || []).some((p) => p.key === k)), r.status);
t('ARS designer ships the Management department task defaults', r.json.deptDefaults && r.json.deptDefaults.Management && r.json.deptDefaults.Management.tasksManage === true);

const statuses = sqlite.prepare('SELECT DISTINCT status FROM tasks').all().map((x) => x.status);
t('stored status never leaves open | done | cancelled', statuses.every((s) => ['open', 'done', 'cancelled'].includes(s)), statuses.join(','));

console.log(`${pass} passed, 0 failed`);
