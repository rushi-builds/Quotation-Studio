/* Tasks Manager — shared rules.

   One module, imported by the Cloudflare Worker and by the local Node server,
   so both backends decide who may do what to a task in exactly the same way.
   Pure functions only: no database, no network. Each backend loads the rows,
   calls these helpers, then writes what they return.

   Storage contract (table `tasks`, grown by runtime migrations):
   - `status` keeps its original meaning (open | done | cancelled) so every older
     query, report and test keeps working. It is derived from `stage`.
   - `stage` is the detailed flow: todo → in_progress → on_hold → done → closed,
     plus cancelled. Rows from before the Tasks Manager have an empty stage and
     are read from `status`.
   - Delete is soft: `deleted_at` is set and `status` becomes cancelled (so the
     open/done counters drop it at once); `stage` is kept for restore.
   - Every change writes an append-only row to `task_events` (the history). */

export const TASK_STAGES = ['todo', 'in_progress', 'on_hold', 'done', 'closed', 'cancelled'];
export const TASK_OPEN_STAGES = ['todo', 'in_progress', 'on_hold'];
export const TASK_STAGE_LABELS = {
  todo: 'To do',
  in_progress: 'In progress',
  on_hold: 'On hold',
  done: 'Done',
  closed: 'Closed',
  cancelled: 'Cancelled'
};
export const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent'];
export const TASK_TYPES = {
  general: 'General',
  enquiry_followup: 'Enquiry follow-up',
  site_survey: 'Site survey',
  quotation: 'Quotation',
  installation: 'Installation',
  net_metering: 'Net-metering',
  payment: 'Payment',
  amc_visit: 'AMC visit'
};

/* ---------- Access Control (ARS) keys ---------- */
export const TASK_PERMISSION_KEYS = ['tasksUse', 'tasksCreate', 'tasksAssign', 'tasksViewTeam', 'tasksManage', 'tasksDelete'];
export const TASK_PERMISSION_META = [
  { key: 'tasksUse', label: 'Tasks: Use', surface: 'dashboard', description: 'Work on tasks assigned to you or created by you: start, hold, mark done, notes & checklist' },
  { key: 'tasksCreate', label: 'Tasks: Create', surface: 'dashboard', description: 'Add new tasks for yourself' },
  { key: 'tasksAssign', label: 'Tasks: Assign', surface: 'dashboard', description: 'Create tasks for other team members and reassign tasks' },
  { key: 'tasksViewTeam', label: 'Tasks: View team', surface: 'dashboard', description: 'See everyone’s tasks, the team board and per-person task reports' },
  { key: 'tasksManage', label: 'Tasks: Manage', surface: 'dashboard', description: 'Edit, reassign, reschedule, close or reopen any task & do the Management check' },
  { key: 'tasksDelete', label: 'Tasks: Delete', surface: 'dashboard', description: 'Delete tasks and restore them from the deleted list' }
];
const ALL_TASK = { tasksUse: true, tasksCreate: true, tasksAssign: true, tasksViewTeam: true, tasksManage: true, tasksDelete: true };
const MGMT_TASK = { tasksUse: true, tasksCreate: true, tasksAssign: true, tasksViewTeam: true, tasksManage: true, tasksDelete: false };
const STAFF_TASK = { tasksUse: true, tasksCreate: true, tasksAssign: false, tasksViewTeam: false, tasksManage: false, tasksDelete: false };
const NO_TASK = { tasksUse: false, tasksCreate: false, tasksAssign: false, tasksViewTeam: false, tasksManage: false, tasksDelete: false };
export const TASK_ROLE_DEFAULTS = {
  admin: ALL_TASK,
  owner: ALL_TASK,
  /* Legacy role kept only for members who still carry it. The office runs on
     the Management department, which gets the same task defaults below. */
  manager: MGMT_TASK,
  sales: STAFF_TASK,
  production: STAFF_TASK,
  site_engineer: STAFF_TASK,
  viewer: NO_TASK
};
export const TASK_DEPT_DEFAULTS = {
  Management: MGMT_TASK,
  'Site Engineer': STAFF_TASK
};

/* ---------- schema ---------- */
export const TASK_MIGRATE_COLS = [
  ['assignee_id', "TEXT NOT NULL DEFAULT ''"],
  ['assigned_by', "TEXT NOT NULL DEFAULT ''"],
  ['stage', "TEXT NOT NULL DEFAULT ''"],
  ['priority', "TEXT NOT NULL DEFAULT 'normal'"],
  ['task_type', "TEXT NOT NULL DEFAULT 'general'"],
  ['start_at', 'TEXT'],
  ['est_days', 'INTEGER'],
  ['hold_reason', "TEXT NOT NULL DEFAULT ''"],
  ['stage_changed_at', 'TEXT'],
  ['closed_at', 'TEXT'],
  ['closed_by', "TEXT NOT NULL DEFAULT ''"],
  ['deleted_at', 'TEXT'],
  ['deleted_by', "TEXT NOT NULL DEFAULT ''"],
  ['checklist_json', "TEXT NOT NULL DEFAULT '[]'"]
];
export const TASK_ROW_COLUMNS = [
  'id', 'owner_id', 'proposal_id', 'title', 'notes', 'due_at', 'status', 'created_at', 'updated_at', 'completed_at',
  ...TASK_MIGRATE_COLS.map((c) => c[0])
];
export const TASK_EVENTS_DDL = `CREATE TABLE IF NOT EXISTS task_events (
  id          TEXT PRIMARY KEY,
  task_id     TEXT NOT NULL,
  at          TEXT NOT NULL,
  actor_id    TEXT NOT NULL DEFAULT '',
  actor_name  TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL,
  from_value  TEXT NOT NULL DEFAULT '',
  to_value    TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT ''
)`;
export const TASK_SCHEMA_STATEMENTS = [
  'CREATE INDEX IF NOT EXISTS idx_task_events_task ON task_events(task_id, at)',
  'CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee_id)',
  "CREATE TRIGGER IF NOT EXISTS task_events_no_update BEFORE UPDATE ON task_events BEGIN SELECT RAISE(ABORT, 'Task history cannot be changed'); END",
  "CREATE TRIGGER IF NOT EXISTS task_events_no_delete BEFORE DELETE ON task_events BEGIN SELECT RAISE(ABORT, 'Task history cannot be deleted'); END",
  /* Backfill rows from before the Tasks Manager. Idempotent. */
  "UPDATE tasks SET assignee_id = owner_id WHERE assignee_id = '' OR assignee_id IS NULL",
  "UPDATE tasks SET stage = CASE status WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'cancelled' ELSE 'todo' END WHERE stage = '' OR stage IS NULL"
];
export const TASK_SETTINGS_KEY = 'tasks_settings_v1';
export function normalizeTaskSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return { managementCheck: src.managementCheck === true };
}

/* ---------- reading a row ---------- */
export function taskStageOf(t) {
  if (!t) return 'todo';
  const s = String(t.stage || '');
  const status = String(t.status || 'open');
  if (TASK_STAGES.includes(s)) {
    if (t.deleted_at) return s;
    /* A legacy writer (older client, direct SQL) may have moved `status` alone. */
    if (status === 'done' && s !== 'done' && s !== 'closed') return 'done';
    if (status === 'cancelled' && s !== 'cancelled') return 'cancelled';
    if (status === 'open' && !TASK_OPEN_STAGES.includes(s)) return 'todo';
    return s;
  }
  return status === 'done' ? 'done' : status === 'cancelled' ? 'cancelled' : 'todo';
}
export function taskStatusForStage(stage) {
  if (stage === 'done' || stage === 'closed') return 'done';
  if (stage === 'cancelled') return 'cancelled';
  return 'open';
}
export function taskAssigneeId(t) {
  return String((t && (t.assignee_id || t.owner_id)) || '');
}
function parseChecklist(raw) {
  let list = raw;
  if (typeof raw === 'string') {
    try { list = JSON.parse(raw || '[]'); } catch (_) { list = []; }
  }
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const text = String((item && (item.text != null ? item.text : item)) || '').trim().slice(0, 140);
    if (!text) continue;
    out.push({ text, done: !!(item && item.done) });
    if (out.length >= 30) break;
  }
  return out;
}
const DAY_MS = 864e5;
export function publicTaskRow(t, people) {
  const stage = taskStageOf(t);
  const status = t.deleted_at ? 'cancelled' : taskStatusForStage(stage);
  const due = t.due_at ? Date.parse(t.due_at) : NaN;
  const overdue = status === 'open' && !t.deleted_at && Number.isFinite(due) && due < Date.now();
  const name = (id) => {
    if (!id) return '';
    const p = people && typeof people.get === 'function' ? people.get(id) : null;
    return (p && p.name) || '';
  };
  const assigneeId = taskAssigneeId(t);
  const created = Date.parse(t.created_at || '');
  const finishedAt = t.completed_at || t.closed_at || null;
  const endMs = finishedAt ? Date.parse(finishedAt) : Date.now();
  const daysOpen = Number.isFinite(created) && Number.isFinite(endMs)
    ? Math.max(0, Math.round(((endMs - created) / DAY_MS) * 10) / 10)
    : null;
  let onTime = null;
  if (finishedAt && Number.isFinite(due)) onTime = Date.parse(finishedAt) <= due;
  const estDays = t.est_days == null || t.est_days === '' ? null : Number(t.est_days);
  return {
    id: t.id,
    title: t.title || '',
    notes: t.notes || '',
    proposalId: t.proposal_id || null,
    dueAt: t.due_at || null,
    status,
    stage,
    stageLabel: TASK_STAGE_LABELS[stage] || stage,
    priority: TASK_PRIORITIES.includes(t.priority) ? t.priority : 'normal',
    type: Object.prototype.hasOwnProperty.call(TASK_TYPES, t.task_type) ? t.task_type : 'general',
    ownerId: t.owner_id || '',
    ownerName: name(t.owner_id),
    assigneeId,
    assigneeName: name(assigneeId),
    assignedById: t.assigned_by || '',
    assignedByName: name(t.assigned_by),
    startAt: t.start_at || null,
    estDays: Number.isFinite(estDays) ? estDays : null,
    holdReason: t.hold_reason || '',
    stageChangedAt: t.stage_changed_at || null,
    checklist: parseChecklist(t.checklist_json),
    overdue: !!overdue,
    daysOpen,
    onTime,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
    completedAt: t.completed_at || null,
    closedAt: t.closed_at || null,
    closedById: t.closed_by || '',
    deletedAt: t.deleted_at || null,
    deletedById: t.deleted_by || ''
  };
}

/* ---------- permissions ---------- */
/* perms = the resolved ARS map for the signed-in user. role = permissionRole().
   Read-only members (viewer) can only look, whatever the toggles say. */
export function taskCapabilities(perms, role) {
  const p = perms || {};
  const writer = String(role || '') !== 'viewer';
  const manage = !!p.tasksManage;
  const viewTeam = !!p.tasksViewTeam;
  return {
    writer,
    use: !!p.tasksUse,
    create: !!p.tasksCreate,
    assign: !!p.tasksAssign,
    viewTeam,
    manage,
    del: !!p.tasksDelete,
    /* "All Quotes" has always meant team-wide quotations AND tasks — keep that. */
    teamView: viewTeam || manage || !!p.allProposals
  };
}
export function taskRowRights(t, userId, cap) {
  const c = cap || {};
  const stage = taskStageOf(t);
  const creator = !!userId && t.owner_id === userId;
  const assignee = !!userId && taskAssigneeId(t) === userId;
  const deleted = !!t.deleted_at;
  const closed = stage === 'closed';
  const see = !!(c.teamView || creator || assignee);
  const manage = !!(c.writer && c.manage);
  const base = !!(c.writer && (c.use || c.manage) && see);
  return {
    see,
    creator,
    assignee,
    work: !deleted && (manage || (base && (creator || assignee) && !closed)),
    edit: !deleted && (manage || (base && creator && !closed)),
    reassign: !deleted && (manage || (base && c.assign && (creator || assignee) && !closed)),
    cancel: !deleted && (manage || (base && creator && !closed)),
    close: !deleted && manage,
    reopenClosed: !deleted && manage,
    comment: !deleted && base,
    /* Personal tasks (made by you, for you) can always be binned by their maker. */
    del: !!(c.writer && see && (c.del || (base && creator && assignee && !closed)))
  };
}

/* ---------- writing ---------- */
function parseDate(value, label) {
  if (value === undefined) return { skip: true };
  if (value === null || value === '') return { value: null };
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return { error: 'Invalid ' + label };
  return { value: new Date(t).toISOString() };
}
function parseEstDays(value) {
  if (value === undefined) return { skip: true };
  if (value === null || value === '') return { value: null };
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 365) return { error: 'Estimated days must be between 0 and 365' };
  return { value: Math.round(n * 10) / 10 };
}
function personName(people, id) {
  const p = people && people.get ? people.get(id) : null;
  return (p && p.name) || id || '';
}
function event(ctx, taskId, kind, from, to, detail) {
  return {
    id: ctx.uid('tev'),
    task_id: taskId,
    at: ctx.now,
    actor_id: (ctx.user && ctx.user.id) || '',
    actor_name: (ctx.user && ctx.user.name) || '',
    kind,
    from_value: String(from == null ? '' : from).slice(0, 200),
    to_value: String(to == null ? '' : to).slice(0, 200),
    detail: String(detail == null ? '' : detail).slice(0, 500)
  };
}
const fail = (status, error) => ({ status, error });

/* ctx = { user:{id,name}, cap, people: Map(id -> {name}), uid(prefix), now } */
export function buildTaskCreate(body, ctx) {
  const b = body || {};
  const cap = ctx.cap || {};
  if (!cap.writer || !(cap.create || cap.manage)) return fail(403, 'Your role can view tasks but cannot create them.');
  const title = String(b.title || '').trim();
  if (!title) return fail(400, 'Task title is required');
  const userId = ctx.user.id;
  const assigneeId = String(b.assigneeId || '').trim() || userId;
  if (assigneeId !== userId) {
    if (!(cap.assign || cap.manage)) return fail(403, 'You can add tasks for yourself. Assigning to others needs the “Tasks: Assign” access.');
    if (ctx.people && ctx.people.size && !ctx.people.has(assigneeId)) return fail(400, 'Pick a team member to assign this task to.');
  }
  let dueAt = null;
  if (b.dueAt) {
    const d = parseDate(b.dueAt, 'due date');
    if (d.error) return fail(400, d.error);
    dueAt = d.value;
  } else if (b.dueInDays != null) {
    const n = Number(b.dueInDays);
    if (!Number.isFinite(n) || n < 0) return fail(400, 'Invalid dueInDays');
    dueAt = new Date(Date.now() + n * DAY_MS).toISOString();
  }
  const start = parseDate(b.startAt, 'start date');
  if (start.error) return fail(400, start.error);
  const est = parseEstDays(b.estDays);
  if (est.error) return fail(400, est.error);
  const priority = b.priority == null || b.priority === '' ? 'normal' : String(b.priority);
  if (!TASK_PRIORITIES.includes(priority)) return fail(400, 'Invalid priority');
  const type = b.type == null || b.type === '' ? 'general' : String(b.type);
  if (!Object.prototype.hasOwnProperty.call(TASK_TYPES, type)) return fail(400, 'Invalid task type');
  const stage = b.stage == null || b.stage === '' ? 'todo' : String(b.stage);
  if (stage !== 'todo' && stage !== 'in_progress') return fail(400, 'A new task starts as To do or In progress');
  const row = {
    id: ctx.uid('tsk'),
    owner_id: userId,
    proposal_id: null,
    title: title.slice(0, 200),
    notes: String(b.notes || '').slice(0, 2000),
    due_at: dueAt,
    status: 'open',
    created_at: ctx.now,
    updated_at: ctx.now,
    completed_at: null,
    assignee_id: assigneeId,
    assigned_by: assigneeId !== userId ? userId : '',
    stage,
    priority,
    task_type: type,
    start_at: start.skip ? null : start.value,
    est_days: est.skip ? null : est.value,
    hold_reason: '',
    stage_changed_at: ctx.now,
    closed_at: null,
    closed_by: '',
    deleted_at: null,
    deleted_by: '',
    checklist_json: JSON.stringify(parseChecklist(b.checklist))
  };
  const events = [event(ctx, row.id, 'created', '', stage, row.title)];
  if (assigneeId !== userId) events.push(event(ctx, row.id, 'assigned', '', personName(ctx.people, assigneeId), ''));
  return { row, events };
}

function legacyStatusToStage(status, cur) {
  if (status === 'open') return TASK_OPEN_STAGES.includes(cur) ? cur : 'todo';
  if (status === 'done') return cur === 'closed' ? 'closed' : 'done';
  if (status === 'cancelled') return 'cancelled';
  return null;
}

/* ctx also carries settings: { managementCheck } */
export function buildTaskUpdate(row, body, ctx) {
  const b = body || {};
  const rights = taskRowRights(row, ctx.user.id, ctx.cap);
  if (!rights.see) return fail(404, 'Task not found');
  if (row.deleted_at) return fail(409, 'This task is deleted. Restore it first.');
  const next = Object.assign({}, row);
  const events = [];
  const editedFields = [];
  const needEdit = () => fail(403, 'Only the person who created this task (or Management) can change its details.');

  if (b.title != null) {
    const title = String(b.title).trim().slice(0, 200);
    if (!title) return fail(400, 'Task title cannot be empty');
    if (title !== row.title) {
      if (!rights.edit) return needEdit();
      next.title = title;
      editedFields.push('title');
    }
  }
  if (b.notes != null) {
    const notes = String(b.notes).slice(0, 2000);
    if (notes !== (row.notes || '')) {
      if (!rights.work && !rights.edit) return fail(403, 'You can only update tasks assigned to you or created by you.');
      next.notes = notes;
      editedFields.push('notes');
    }
  }
  if (b.checklist !== undefined) {
    const list = JSON.stringify(parseChecklist(b.checklist));
    if (list !== (row.checklist_json || '[]')) {
      if (!rights.work && !rights.edit) return fail(403, 'You can only update tasks assigned to you or created by you.');
      next.checklist_json = list;
      editedFields.push('checklist');
    }
  }
  const due = parseDate(b.dueAt, 'due date');
  if (due.error) return fail(400, due.error);
  if (!due.skip && due.value !== (row.due_at || null)) {
    if (!rights.edit) return needEdit();
    next.due_at = due.value;
    events.push(event(ctx, row.id, 'due', row.due_at ? row.due_at.slice(0, 10) : 'none', due.value ? due.value.slice(0, 10) : 'none', ''));
  }
  const start = parseDate(b.startAt, 'start date');
  if (start.error) return fail(400, start.error);
  if (!start.skip && start.value !== (row.start_at || null)) {
    if (!rights.edit) return needEdit();
    next.start_at = start.value;
    editedFields.push('start date');
  }
  const est = parseEstDays(b.estDays);
  if (est.error) return fail(400, est.error);
  if (!est.skip && est.value !== (row.est_days == null ? null : Number(row.est_days))) {
    if (!rights.edit) return needEdit();
    next.est_days = est.value;
    editedFields.push('estimated days');
  }
  if (b.priority != null && b.priority !== '') {
    const priority = String(b.priority);
    if (!TASK_PRIORITIES.includes(priority)) return fail(400, 'Invalid priority');
    if (priority !== (row.priority || 'normal')) {
      if (!rights.edit) return needEdit();
      next.priority = priority;
      events.push(event(ctx, row.id, 'priority', row.priority || 'normal', priority, ''));
    }
  }
  if (b.type != null && b.type !== '') {
    const type = String(b.type);
    if (!Object.prototype.hasOwnProperty.call(TASK_TYPES, type)) return fail(400, 'Invalid task type');
    if (type !== (row.task_type || 'general')) {
      if (!rights.edit) return needEdit();
      next.task_type = type;
      editedFields.push('type');
    }
  }
  if (b.assigneeId != null && b.assigneeId !== '') {
    const target = String(b.assigneeId).trim();
    const cur = taskAssigneeId(row);
    if (target !== cur) {
      if (!rights.reassign) return fail(403, 'Reassigning tasks needs the “Tasks: Assign” access.');
      if (ctx.people && ctx.people.size && !ctx.people.has(target)) return fail(400, 'Pick a team member to assign this task to.');
      next.assignee_id = target;
      next.assigned_by = ctx.user.id;
      events.push(event(ctx, row.id, 'assigned', personName(ctx.people, cur), personName(ctx.people, target), ''));
    }
  }

  const cur = taskStageOf(row);
  let target = null;
  if (b.stage != null && b.stage !== '') {
    target = String(b.stage);
    if (!TASK_STAGES.includes(target)) return fail(400, 'Invalid task stage');
  } else if (b.status) {
    target = legacyStatusToStage(String(b.status), cur);
    if (!target) return fail(400, 'Invalid task status');
  }
  if (target && target !== cur) {
    if (cur === 'closed' && !rights.reopenClosed) return fail(403, 'This task is closed. Only Management can reopen it.');
    if (target === 'closed') {
      if (!rights.close) return fail(403, 'Only Management can close a task.');
    } else if (target === 'cancelled') {
      if (!rights.cancel) return fail(403, 'Only the person who created this task (or Management) can cancel it.');
    } else if (!rights.work && !(cur === 'closed' && rights.reopenClosed)) {
      return fail(403, 'You can only update tasks assigned to you or created by you.');
    }
    let reason = '';
    if (target === 'on_hold') {
      reason = String(b.holdReason || '').trim().slice(0, 300);
      if (!reason) return fail(400, 'Add a reason for putting this task on hold.');
    }
    next.stage = target;
    next.status = taskStatusForStage(target);
    next.hold_reason = reason;
    next.stage_changed_at = ctx.now;
    if (target === 'done') {
      next.completed_at = cur === 'closed' && row.completed_at ? row.completed_at : ctx.now;
      next.closed_at = null;
      next.closed_by = '';
    } else if (target === 'closed') {
      next.completed_at = row.completed_at || ctx.now;
      next.closed_at = ctx.now;
      next.closed_by = ctx.user.id;
    } else if (target === 'cancelled') {
      next.closed_at = null;
      next.closed_by = '';
    } else {
      next.completed_at = null;
      next.closed_at = null;
      next.closed_by = '';
    }
    const reopened = !TASK_OPEN_STAGES.includes(cur) && TASK_OPEN_STAGES.includes(target);
    events.push(event(ctx, row.id, reopened ? 'reopened' : 'stage', cur, target, reason));
  } else if (target === 'on_hold' && cur === 'on_hold' && b.holdReason != null) {
    const reason = String(b.holdReason || '').trim().slice(0, 300);
    if (!reason) return fail(400, 'Add a reason for putting this task on hold.');
    if (reason !== row.hold_reason) {
      if (!rights.work) return fail(403, 'You can only update tasks assigned to you or created by you.');
      next.hold_reason = reason;
      events.push(event(ctx, row.id, 'stage', cur, cur, reason));
    }
  }

  if (editedFields.length) events.push(event(ctx, row.id, 'edited', '', '', 'Changed ' + editedFields.join(', ')));
  const comment = String(b.comment || '').trim().slice(0, 500);
  if (comment) {
    if (!rights.comment) return fail(403, 'You cannot comment on this task.');
    events.push(event(ctx, row.id, 'comment', '', '', comment));
  }
  const statusChanged = next.status !== row.status;
  if (events.length || statusChanged) next.updated_at = ctx.now;
  return { next, events, statusChanged, rights };
}

export function buildTaskDelete(row, ctx) {
  const rights = taskRowRights(row, ctx.user.id, ctx.cap);
  if (!rights.see) return fail(404, 'Task not found');
  if (row.deleted_at) return fail(404, 'Task not found');
  if (!rights.del) return fail(403, 'Deleting this task needs the “Tasks: Delete” access.');
  const next = Object.assign({}, row, {
    deleted_at: ctx.now,
    deleted_by: ctx.user.id,
    status: 'cancelled',
    stage: taskStageOf(row),
    updated_at: ctx.now
  });
  return { next, events: [event(ctx, row.id, 'deleted', taskStageOf(row), '', '')] };
}

export function buildTaskRestore(row, ctx) {
  if (!row.deleted_at) return fail(409, 'This task is not deleted.');
  const rights = taskRowRights(row, ctx.user.id, ctx.cap);
  if (!rights.see) return fail(404, 'Task not found');
  if (!rights.del) return fail(403, 'Restoring tasks needs the “Tasks: Delete” access.');
  const stage = TASK_STAGES.includes(row.stage) ? row.stage : 'todo';
  const next = Object.assign({}, row, {
    deleted_at: null,
    deleted_by: '',
    stage,
    status: taskStatusForStage(stage),
    updated_at: ctx.now
  });
  return { next, events: [event(ctx, row.id, 'restored', '', stage, '')] };
}

export function buildTaskComment(row, body, ctx) {
  const rights = taskRowRights(row, ctx.user.id, ctx.cap);
  if (!rights.see || row.deleted_at) return fail(404, 'Task not found');
  if (!rights.comment) return fail(403, 'You cannot comment on this task.');
  const text = String((body && (body.comment || body.text)) || '').trim().slice(0, 500);
  if (!text) return fail(400, 'Write a comment first.');
  return { events: [event(ctx, row.id, 'comment', '', '', text)] };
}

export function publicTaskEvent(e) {
  return {
    id: e.id,
    taskId: e.task_id,
    at: e.at,
    actorId: e.actor_id || '',
    actorName: e.actor_name || '',
    kind: e.kind,
    from: e.from_value || '',
    to: e.to_value || '',
    detail: e.detail || ''
  };
}

/* Time spent in each stage, from the history. Open stage runs until now. */
export function taskStageDurations(row, events) {
  const list = (events || []).filter((e) => e.kind === 'stage' || e.kind === 'reopened' || e.kind === 'created')
    .slice().sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const out = {};
  let stage = null;
  let since = null;
  for (const e of list) {
    const at = Date.parse(e.at);
    if (!Number.isFinite(at)) continue;
    if (stage && since != null) out[stage] = (out[stage] || 0) + Math.max(0, at - since);
    stage = e.kind === 'created' ? (e.to_value || 'todo') : e.to_value;
    since = at;
  }
  if (stage && since != null && TASK_OPEN_STAGES.includes(stage)) out[stage] = (out[stage] || 0) + Math.max(0, Date.now() - since);
  if (!stage && row) {
    const created = Date.parse(row.created_at || '');
    if (Number.isFinite(created)) out[taskStageOf(row)] = Math.max(0, Date.now() - created);
  }
  return out;
}

/* The row the API returns to a signed-in user: the public fields plus what
   THIS user may do with it, so the UI never guesses a button the server
   would refuse. */
export function publicTaskFor(row, people, userId, cap) {
  const out = publicTaskRow(row, people);
  const r = taskRowRights(row, userId, cap);
  out.can = { work: r.work, edit: r.edit, reassign: r.reassign, cancel: r.cancel, close: r.close, del: r.del, comment: r.comment };
  return out;
}
