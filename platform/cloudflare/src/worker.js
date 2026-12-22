/* ============================================================================
   Quotation Studio — Cloudflare Worker (D1)
   NEW project: quotation-studio  —  do NOT use solar-epc-relay
   --------------------------------------------------------------------------
   Same /api/* contract as platform/local-server/server.js so dashboard.html
   and platform-api.js work unchanged on Pages/Workers assets.
   ============================================================================ */
'use strict';

import * as accessService from '../../workspace-access.mjs';
import { d1AccessStore, companyMetrics, quotedFinance } from '../../workspace-access-store.mjs';
import { reserveCloudReference } from '../../reference-numbers.mjs';
import { submitFeedback, d1FeedbackStore } from '../../proposal-feedback.mjs';
import * as taskCore from '../../task-core.mjs';
import { GALLERY_BY_ID, GALLERY_PROJECTS, galleryProject } from './gallery-catalog.mjs';
import { buildInbox, filterItems, inboxCsv, parseKey, readHandledPatch, likeStats } from '../../feedback-inbox.mjs';
import { handleOAuth } from './oauth.mjs';
import { handlePhoneAuth } from './phone.mjs';
import { d1OAuthStore } from '../../oauth-store.mjs';
import {
  syncModuleCatalogFromDrive,
  KTM_SEED_SITES,
  DEFAULT_AMC_DRIVE_FILE_ID,
  DEFAULT_AMC_DRIVE_FILE_NAME,
  DEFAULT_AMC_DRIVE_URL,
  resolveEffectiveAmcExcelConfig,
  planAmcTwoWayMerge,
  buildAmcSnapshotMap,
  parseAmcWorkbook,
  buildAmcWorkbookBytes,
  normalizeGoogleAmcSource,
  computeAmcFingerprint,
  fetchAmcRemoteWorkbook,
  pushAmcWorkbookToGoogle,
  normalizeAmcStatusLabel,
  normalizeAmcSubsidy,
  normalizeAmcScope,
  normalizeAmcFreq
} from './excel-module-catalog.mjs';

import { handleAssistant, boundedJson, quotaWindows } from '../../gemini.mjs';

import { syncCatalogue, readCatalogue, catalogueStatus, clearCatalogueStatusCache, openCatalogueWorkbook, importCatalogueRows } from './catalogue.mjs';
import { resolveLocation, fetchSiteResource } from './site-geo.mjs';

import { scryptSync, randomBytes, createHash, timingSafeEqual } from 'node:crypto';
/* Outbound SMTP for password recovery. Port 25 is blocked by the platform;
   Gmail submission uses 465 with implicit TLS, which is supported here.
   The socket module is pulled in LAZILY inside smtpSend() rather than here:
   `cloudflare:sockets` exists only inside a Worker, and three of the test
   suites import this file directly under plain Node — a static import would
   make every one of them throw at load time, before a single assertion ran. */

const SESSION_DAYS = 30;
/* "Remember me" is OFF by default (owner decision, 2026-10-10): the sign-in
   then returns a session cookie with NO Max-Age, so the browser drops it when
   it closes, and the server-side session row is capped at 12 hours as defence
   in depth. Ticking the box restores the 30-day behaviour. */
const SESSION_HOURS_SHORT = 12;
/* --- Password recovery (owner decision, 2026-10-10) -----------------------
   The fail-closed gate is lifted now that a verified delivery channel exists:
   outbound SMTP over cloudflare:sockets, sending as the company mailbox so the
   From address is one Google actually owns (a relay cannot send AS a gmail.com
   address — SPF would not align and Google would reject or spam it).

   OTP_TTL_MS   how long a code lives.
   OTP_MAX_RESENDS  resends allowed after the first code (1 + 3 = 4 emails).
   OTP_RESEND_COOLDOWN_MS  minimum gap the client must wait between resends.
   OTP_MAX_ATTEMPTS  wrong guesses against ONE code before it is voided.
                     A 6-digit code is 1e6 combinations; without this a caller
                     could grind through them inside the window.
   RECOVERY_*    limits on the endpoints themselves (anti mail-bombing). */
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_RESENDS = 3;
const OTP_RESEND_COOLDOWN_MS = 45 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const RECOVERY_PER_EMAIL_MAX = 3;
const RECOVERY_PER_EMAIL_WINDOW_MS = 15 * 60 * 1000;
const RECOVERY_PER_IP_MAX = 20;
const RECOVERY_PER_IP_WINDOW_MS = 15 * 60 * 1000;
/* The company mailbox. SMTP_USER overrides it; this is the default so a
   deployment that has only set the password still sends from the right place. */
const RECOVERY_MAIL_FROM = 'ktmenergyexperts@gmail.com';
/* Subject and brand. The product is wider than the quotation builder, so the
   email carries the studio name, not just "Quotation Studio". */
/* A plain hyphen, not an em dash: the em dash is the one reason this subject
   used to be base64-encoded in the header. */
const RECOVERY_MAIL_SUBJECT = 'KTM Studio - password reset code';
/* The client name handed to Gmail in the EHLO. It is echoed verbatim into the
   "Received: from ..." line the reader eventually sees, and `localhost` reads
   the way a broken laptop script reads: every filter on earth knows that
   name, and no mail server in production ever introduces itself with it. This
   is the host that actually sends this mail. */
const SMTP_HELO = 'cloud.ktmenergyexperts.co.in';
/* The logo ships WITH the message instead of being pointed at. Two things made
   that worth doing: the only URL in the mail pointed at an obscure shared host
   (a link a filter has to weigh before it weighs anything else), and Gmail does
   not render a remote image until the reader allows it — so the mark the brand
   requires was simply missing in the one folder a reader actually looks in. */
const LOGO_PATH = '/assets/images/ktm-logo-light.png';
const LOGO_CID = 'ktm-logo';
const COOKIE = 'qs_session';
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

/* Deployed code marker. /api/health reports it so an operator can prove the
   running Worker is actually the build that contains the role changes,
   instead of inferring it from behaviour. Bump on every behaviour change. */
const CODE_VERSION = 'master-upgrade-r7';

/* 8 canonical EPC departments (plus legacy alias mapping for older rows). */
const DEPARTMENTS = [
  'Sales',
  'Design',
  'Procurement',
  'Projects',
  'Engineer',
  'Site Engineer',
  'Accounts',
  'Management'
];
const DEPARTMENT_ALIASES = {
  'super admin': 'Management',
  'hr & admin': 'Management',
  'hr and admin': 'Management',
  'hr': 'Management',
  'admin': 'Management',
  'management': 'Management',
  'civil engineer': 'Engineer',
  'electrical engineer': 'Engineer',
  'engineer': 'Engineer',
  'project engineer': 'Projects',
  'production': 'Projects',
  'quality': 'Projects',
  'dispatch': 'Projects',
  'projects': 'Projects',
  'site': 'Site Engineer',
  'site engineer': 'Site Engineer',
  'technical': 'Design',
  'design': 'Design',
  'estimation': 'Sales',
  'sales': 'Sales',
  'stores': 'Procurement',
  'procurement': 'Procurement',
  'accounts': 'Accounts'
};
function departmentValue(raw) {
  const cleaned = String(raw == null ? '' : raw).trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!cleaned) return '';
  return DEPARTMENT_ALIASES[cleaned.toLowerCase()] || cleaned;
}

const AMC_PLANS = new Set(['Comprehensive', 'Preventive', 'Cleaning']);
const AMC_STATUSES = new Set(['active', 'pending_renewal', 'paused', 'expired', 'completed']);
const AMC_STATUS_LABELS = new Set(['Active', 'No AMC', 'Needs verification', 'Expired', 'Paused']);
const AMC_SUBSIDIES = new Set(['Subsidy', 'Non-subsidy', 'Unknown']);
const AMC_SCOPES = new Set(['Cleaning + Visit', 'Only visit – No cleaning', 'Not confirmed']);
const AMC_FREQS = new Set(['Monthly', 'Quarterly', 'Half-yearly', 'Yearly', 'Not set']);
const AMC_TASK_TYPES = new Set(['Visit', 'Cleaning']);
const AMC_TASK_STATUSES = new Set(['Scheduled', 'In progress', 'Hold', 'Done']);
const AMC_WORK_KINDS = new Set(['start', 'hold', 'resume', 'complete']);
const AMC_TABLE_DDL = `CREATE TABLE IF NOT EXISTS amc_contracts (
  id              TEXT PRIMARY KEY,
  owner_id        TEXT REFERENCES users(id) ON DELETE SET NULL,
  proposal_id     TEXT REFERENCES proposals(id) ON DELETE SET NULL,
  site_code       TEXT NOT NULL DEFAULT '',
  customer_name   TEXT NOT NULL DEFAULT '',
  site_name       TEXT NOT NULL DEFAULT '',
  phone           TEXT NOT NULL DEFAULT '',
  location        TEXT NOT NULL DEFAULT '',
  capacity_kw     TEXT NOT NULL DEFAULT '',
  subsidy         TEXT NOT NULL DEFAULT 'Non-subsidy',
  amc_status      TEXT NOT NULL DEFAULT 'No AMC',
  service_scope   TEXT NOT NULL DEFAULT 'Not confirmed',
  visit_freq      TEXT NOT NULL DEFAULT 'Not set',
  plan_type       TEXT NOT NULL DEFAULT 'Comprehensive'
                  CHECK (plan_type IN ('Comprehensive', 'Preventive', 'Cleaning')),
  start_date      TEXT,
  end_date        TEXT,
  next_service_at TEXT,
  last_service_at TEXT,
  assigned_to     TEXT,
  assigned_name   TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'active'
                  CHECK (status IN ('active', 'pending_renewal', 'paused', 'expired', 'completed')),
  notes           TEXT NOT NULL DEFAULT '',
  remarks         TEXT NOT NULL DEFAULT '',
  source_label    TEXT NOT NULL DEFAULT '',
  updated_by      TEXT NOT NULL DEFAULT '',
  visit_count     INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
)`;
const AMC_TASKS_DDL = `CREATE TABLE IF NOT EXISTS amc_tasks (
  id                 TEXT PRIMARY KEY,
  site_id            TEXT NOT NULL REFERENCES amc_contracts(id) ON DELETE CASCADE,
  task_type          TEXT NOT NULL DEFAULT 'Visit' CHECK (task_type IN ('Visit', 'Cleaning')),
  planned_date       TEXT NOT NULL,
  due_date           TEXT NOT NULL DEFAULT '',
  duration_days      INTEGER NOT NULL DEFAULT 1,
  visibility_mode    TEXT NOT NULL DEFAULT 'assigned',
  visible_to_json    TEXT NOT NULL DEFAULT '[]',
  visible_names_json TEXT NOT NULL DEFAULT '[]',
  assignee_id        TEXT NOT NULL DEFAULT '',
  assignee_name      TEXT NOT NULL DEFAULT '',
  status             TEXT NOT NULL DEFAULT 'Scheduled' CHECK (status IN ('Scheduled', 'In progress', 'Hold', 'Done')),
  hold_reason        TEXT NOT NULL DEFAULT '',
  started_at         TEXT,
  completed_at       TEXT,
  notes              TEXT NOT NULL DEFAULT '',
  created_by_id      TEXT NOT NULL DEFAULT '',
  created_by_name    TEXT NOT NULL DEFAULT '',
  created_at         TEXT NOT NULL,
  updated_by_name    TEXT NOT NULL DEFAULT '',
  updated_at         TEXT NOT NULL
)`;
const AMC_WORK_DDL = `CREATE TABLE IF NOT EXISTS amc_work_entries (
  id              TEXT PRIMARY KEY,
  uid             TEXT NOT NULL,
  task_id         TEXT NOT NULL REFERENCES amc_tasks(id) ON DELETE CASCADE,
  site_id         TEXT NOT NULL DEFAULT '',
  kind            TEXT NOT NULL CHECK (kind IN ('start', 'hold', 'resume', 'complete')),
  work_date       TEXT NOT NULL,
  at              TEXT NOT NULL,
  by_name         TEXT NOT NULL,
  note            TEXT NOT NULL DEFAULT '',
  hold_reason     TEXT NOT NULL DEFAULT '',
  checklist_json  TEXT NOT NULL DEFAULT '{}',
  photos_json     TEXT NOT NULL DEFAULT '[]',
  photo_count     INTEGER
)`;
const AMC_AUDIT_DDL = `CREATE TABLE IF NOT EXISTS amc_audit_logs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  at              TEXT NOT NULL,
  by_id           TEXT NOT NULL DEFAULT '',
  by_name         TEXT NOT NULL DEFAULT '',
  by_role         TEXT NOT NULL DEFAULT '',
  action          TEXT NOT NULL,
  entity          TEXT NOT NULL DEFAULT '',
  summary         TEXT NOT NULL DEFAULT '',
  details         TEXT NOT NULL DEFAULT '',
  site_id         TEXT NOT NULL DEFAULT '',
  task_id         TEXT NOT NULL DEFAULT ''
)`;
const AMC_INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_amc_owner ON amc_contracts(owner_id)',
  'CREATE INDEX IF NOT EXISTS idx_amc_status ON amc_contracts(status)',
  'CREATE INDEX IF NOT EXISTS idx_amc_next_service ON amc_contracts(next_service_at)',
  'CREATE INDEX IF NOT EXISTS idx_amc_site_code ON amc_contracts(site_code)',
  'CREATE INDEX IF NOT EXISTS idx_amc_tasks_site ON amc_tasks(site_id)',
  'CREATE INDEX IF NOT EXISTS idx_amc_tasks_assignee ON amc_tasks(assignee_id)',
  'CREATE INDEX IF NOT EXISTS idx_amc_tasks_planned ON amc_tasks(planned_date)',
  'CREATE INDEX IF NOT EXISTS idx_amc_tasks_status ON amc_tasks(status)',
  "CREATE UNIQUE INDEX IF NOT EXISTS one_complete_per_amc_task ON amc_work_entries(task_id) WHERE kind='complete'",
  'CREATE INDEX IF NOT EXISTS idx_amc_work_task ON amc_work_entries(task_id)',
  'CREATE INDEX IF NOT EXISTS idx_amc_work_site ON amc_work_entries(site_id)',
  'CREATE INDEX IF NOT EXISTS idx_amc_audit_at ON amc_audit_logs(at DESC)',
  "CREATE TRIGGER IF NOT EXISTS amc_work_no_update BEFORE UPDATE ON amc_work_entries BEGIN SELECT RAISE(ABORT, 'Recorded work cannot be changed'); END",
  "CREATE TRIGGER IF NOT EXISTS amc_work_no_delete BEFORE DELETE ON amc_work_entries BEGIN SELECT RAISE(ABORT, 'Recorded work cannot be deleted'); END",
  "CREATE TRIGGER IF NOT EXISTS amc_audit_no_update BEFORE UPDATE ON amc_audit_logs BEGIN SELECT RAISE(ABORT, 'Audit log cannot be changed'); END",
  "CREATE TRIGGER IF NOT EXISTS amc_audit_no_delete BEFORE DELETE ON amc_audit_logs BEGIN SELECT RAISE(ABORT, 'Audit log cannot be deleted'); END"
];
const AMC_MIGRATE_COLS = [
  ['amc_contracts', 'site_code', "TEXT NOT NULL DEFAULT ''"],
  ['amc_contracts', 'phone', "TEXT NOT NULL DEFAULT ''"],
  ['amc_contracts', 'location', "TEXT NOT NULL DEFAULT ''"],
  ['amc_contracts', 'subsidy', "TEXT NOT NULL DEFAULT 'Non-subsidy'"],
  ['amc_contracts', 'amc_status', "TEXT NOT NULL DEFAULT 'No AMC'"],
  ['amc_contracts', 'service_scope', "TEXT NOT NULL DEFAULT 'Not confirmed'"],
  ['amc_contracts', 'visit_freq', "TEXT NOT NULL DEFAULT 'Not set'"],
  ['amc_contracts', 'remarks', "TEXT NOT NULL DEFAULT ''"],
  ['amc_contracts', 'source_label', "TEXT NOT NULL DEFAULT ''"],
  ['amc_contracts', 'updated_by', "TEXT NOT NULL DEFAULT ''"],
  ['amc_tasks', 'status', "TEXT NOT NULL DEFAULT 'Scheduled'"],
  ['amc_tasks', 'hold_reason', "TEXT NOT NULL DEFAULT ''"],
  ['amc_tasks', 'started_at', 'TEXT'],
  ['amc_tasks', 'completed_at', 'TEXT'],
  ['amc_tasks', 'due_date', "TEXT NOT NULL DEFAULT ''"],
  ['amc_tasks', 'duration_days', 'INTEGER NOT NULL DEFAULT 1'],
  ['amc_tasks', 'visibility_mode', "TEXT NOT NULL DEFAULT 'assigned'"],
  ['amc_tasks', 'visible_to_json', "TEXT NOT NULL DEFAULT '[]'"],
  ['amc_tasks', 'visible_names_json', "TEXT NOT NULL DEFAULT '[]'"],
  ['amc_work_entries', 'site_id', "TEXT NOT NULL DEFAULT ''"],
  ['amc_work_entries', 'hold_reason', "TEXT NOT NULL DEFAULT ''"],
  /* How many photos the entry carries. Lets the work list count photos without
     reading the photos themselves. Empty on entries made before the column. */
  ['amc_work_entries', 'photo_count', 'INTEGER'],
  ['amc_audit_logs', 'by_role', "TEXT NOT NULL DEFAULT ''"],
  ['amc_audit_logs', 'entity', "TEXT NOT NULL DEFAULT ''"],
  ['amc_audit_logs', 'summary', "TEXT NOT NULL DEFAULT ''"],
  ['amc_audit_logs', 'details', "TEXT NOT NULL DEFAULT ''"]
];
const AMC_VISIBILITY_MODES = new Set(['assigned', 'selected', 'everyone']);
function amcIsoAddDays(isoDate, deltaDays) {
  const ms = Date.parse(String(isoDate || '') + 'T00:00:00Z');
  if (!Number.isFinite(ms)) return String(isoDate || '');
  return new Date(ms + (Number(deltaDays) || 0) * 86400000).toISOString().slice(0, 10);
}
function normalizeAmcTaskTimeline(plannedDate, rawDueDate, rawDurationDays) {
  const dueClean = rawDueDate != null ? String(rawDueDate).trim().slice(0, 20) : '';
  if (dueClean) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueClean)) {
      return { ok: false, error: 'Enter a valid last completion date (YYYY-MM-DD).' };
    }
    if (dueClean < plannedDate) {
      return { ok: false, error: 'Last completion date cannot be earlier than the planned start date.' };
    }
    const startMs = Date.parse(plannedDate + 'T00:00:00Z');
    const dueMs = Date.parse(dueClean + 'T00:00:00Z');
    const days = Math.max(1, Math.round((dueMs - startMs) / 86400000) + 1);
    if (days > 365) return { ok: false, error: 'Task timeline cannot exceed 365 days.' };
    return { ok: true, dueDate: dueClean, durationDays: days };
  }
  if (rawDurationDays != null && rawDurationDays !== '') {
    const n = Math.round(Number(rawDurationDays));
    if (!Number.isFinite(n) || n < 1 || n > 365) {
      return { ok: false, error: 'Timeline duration must be between 1 and 365 days.' };
    }
    return { ok: true, dueDate: amcIsoAddDays(plannedDate, n - 1), durationDays: n };
  }
  return { ok: true, dueDate: plannedDate, durationDays: 1 };
}
/* An AMC visit may only be assigned to a real, active team member who is allowed to do field work.
   The name always comes from the users table, never from what the browser sent. */
async function amcResolveAssignee(db, env, assigneeId) {
  const u = await one(db, 'SELECT * FROM users WHERE id = ?', assigneeId);
  if (!u) return { ok: false, error: 'The selected team member was not found.' };
  if (Number(u.disabled || 0) === 1) return { ok: false, error: u.name + ' is deactivated and cannot be assigned work.' };
  if (roleRank(permissionRole(u, env)) < roleRank('sales')) return { ok: false, error: u.name + ' has view-only access, so field work cannot be assigned to them.' };
  return { ok: true, name: u.name };
}
async function amcResolveVisibility(db, env, rawMode, rawVisibleTo, assigneeId, assigneeName) {
  const modeStr = String(rawMode || 'assigned').trim().toLowerCase();
  const mode = AMC_VISIBILITY_MODES.has(modeStr) ? modeStr : 'assigned';
  if (mode === 'everyone') {
    return { ok: true, visibilityMode: 'everyone', visibleTo: [], visibleNames: [] };
  }
  if (mode === 'selected') {
    const incoming = Array.isArray(rawVisibleTo) ? rawVisibleTo : [];
    const wantedIds = [];
    const seen = new Set();
    if (assigneeId) { seen.add(assigneeId); wantedIds.push(assigneeId); }
    for (const rawId of incoming) {
      const cleanId = String(rawId || '').trim().slice(0, 80);
      if (!cleanId || seen.has(cleanId)) continue;
      seen.add(cleanId);
      wantedIds.push(cleanId);
      if (wantedIds.length >= 40) break;
    }
    if (!wantedIds.length) {
      return { ok: false, error: 'Select at least one team member who should see this visit.' };
    }
    const visibleTo = [];
    const visibleNames = [];
    for (const uidVal of wantedIds) {
      const u = await one(db, 'SELECT * FROM users WHERE id = ?', uidVal);
      if (!u || Number(u.disabled || 0) === 1) continue;
      visibleTo.push(u.id);
      visibleNames.push(u.name);
    }
    if (!visibleTo.length) {
      return { ok: false, error: 'Selected team members were not found or are deactivated.' };
    }
    return { ok: true, visibilityMode: 'selected', visibleTo, visibleNames };
  }
  return {
    ok: true,
    visibilityMode: 'assigned',
    visibleTo: assigneeId ? [assigneeId] : [],
    visibleNames: assigneeId && assigneeName && assigneeName !== 'Unassigned' ? [assigneeName] : []
  };
}
function amcParseStringArray(raw) {
  if (Array.isArray(raw)) return raw.map((x) => String(x || '').trim()).filter(Boolean);
  if (!raw || typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((x) => String(x || '').trim()).filter(Boolean) : [];
  } catch (_) {
    return [];
  }
}
function amcCanUserSeeTask(pubTask, user, userPerms, canAdmin) {
  if (!pubTask || !user) return false;
  if (canAdmin || (userPerms && (userPerms.amcTasksAssign || userPerms.fieldViewAll || userPerms.fieldAssignOthers))) return true;
  const mode = pubTask.visibilityMode || 'assigned';
  if (mode === 'everyone') return true;
  if (pubTask.assignedTo && pubTask.assignedTo === user.id) return true;
  if (pubTask.createdById && pubTask.createdById === user.id) return true;
  if (Array.isArray(pubTask.visibleTo) && pubTask.visibleTo.includes(user.id)) return true;
  return false;
}
function amcCanUserActOnTaskRow(taskRow, user, userPerms, canAdmin) {
  if (!taskRow || !user) return false;
  if (canAdmin || (userPerms && (userPerms.amcTasksAssign || userPerms.fieldAssignOthers))) return true;
  if (!userPerms || !userPerms.amcWorkRecord) return false;
  const mode = String(taskRow.visibility_mode || 'assigned');
  if (mode === 'everyone') return true;
  if (taskRow.assignee_id && taskRow.assignee_id === user.id) return true;
  if (mode === 'selected') {
    const list = amcParseStringArray(taskRow.visible_to_json);
    if (list.includes(user.id)) return true;
  }
  return false;
}
const amcSchemasReady = new WeakSet();
/* Databases where amc_work_entries.photo_count is known to exist. A column
   that could not be added must not take the AMC screens down with it. */
const amcPhotoCountReady = new WeakSet();
async function ensureAmcSchema(db) {
  if (amcSchemasReady.has(db)) return;
  await run(db, AMC_TABLE_DDL);
  await run(db, AMC_TASKS_DDL);
  await run(db, AMC_WORK_DDL);
  await run(db, AMC_AUDIT_DDL);
  const colCache = {};
  for (const [tbl, col, ddl] of AMC_MIGRATE_COLS) {
    if (!colCache[tbl]) {
      const info = await all(db, 'PRAGMA table_info(' + tbl + ')');
      colCache[tbl] = new Set((info || []).map((r) => r.name));
    }
    if (!colCache[tbl].has(col)) {
      try { await run(db, 'ALTER TABLE ' + tbl + ' ADD COLUMN ' + col + ' ' + ddl); } catch (_) {}
      colCache[tbl].add(col);
    }
  }
  for (const idx of AMC_INDEXES) await run(db, idx);
  try {
    const workCols = await all(db, 'PRAGMA table_info(amc_work_entries)');
    if ((workCols || []).some((r) => r.name === 'photo_count')) amcPhotoCountReady.add(db);
  } catch (_) {}
  amcSchemasReady.add(db);
}

function statusCodeFromAmcLabel(label) {
  const norm = normalizeAmcStatusLabel(label);
  if (norm === 'Active') return 'active';
  if (norm === 'Needs verification') return 'pending_renewal';
  if (norm === 'Expired') return 'expired';
  return 'paused';
}
function amcLabelFromStatusCode(code, explicitLabel) {
  if (explicitLabel && AMC_STATUS_LABELS.has(explicitLabel)) return explicitLabel;
  if (code === 'active') return 'Active';
  if (code === 'pending_renewal') return 'Needs verification';
  if (code === 'expired' || code === 'completed') return 'Expired';
  if (code === 'paused') return 'No AMC';
  return 'No AMC';
}
function nextServiceDateForFreq(workDate, freq, fallbackNext) {
  const base = Date.parse((workDate || nowISO().slice(0, 10)) + 'T00:00:00Z');
  if (!Number.isFinite(base)) return fallbackNext || null;
  const f = String(freq || '').toLowerCase();
  const d = new Date(base);
  if (f === 'monthly') d.setUTCMonth(d.getUTCMonth() + 1);
  else if (f === 'quarterly') d.setUTCMonth(d.getUTCMonth() + 3);
  else if (f === 'half-yearly' || f === 'half yearly') d.setUTCMonth(d.getUTCMonth() + 6);
  else if (f === 'yearly' || f === 'annual') d.setUTCFullYear(d.getUTCFullYear() + 1);
  else return fallbackNext || new Date(base + 90 * 864e5).toISOString().slice(0, 10);
  return d.toISOString().slice(0, 10);
}
async function nextAmcSiteCode(db) {
  const rows = await all(db, "SELECT site_code FROM amc_contracts WHERE site_code LIKE 'S-%'");
  let maxN = 81;
  for (const r of rows) {
    const m = String(r.site_code || '').match(/^S-(\d+)$/i);
    if (m) maxN = Math.max(maxN, Number(m[1]) || 0);
  }
  return 'S-' + String(maxN + 1).padStart(3, '0');
}
const amcSeededDbs = new WeakSet();
async function ensureAmcSeeded(db, actorName) {
  if (amcSeededDbs.has(db)) return false;
  await ensureAmcSchema(db);
  await ensureAppSettings(db);
  const flag = await one(db, 'SELECT value FROM app_settings WHERE key = ?', 'amc_sites_seeded_v1');
  if (flag && flag.value === '1') {
    amcSeededDbs.add(db);
    return false;
  }
  const cntRow = await one(db, 'SELECT COUNT(*) AS c FROM amc_contracts');
  const existingCount = Number(cntRow && cntRow.c) || 0;
  const ts = nowISO();
  if (existingCount === 0) {
    for (const s of KTM_SEED_SITES) {
      const amcLabel = normalizeAmcStatusLabel(s.amc);
      const statusCode = statusCodeFromAmcLabel(amcLabel);
      const planType = s.scope && s.scope.toLowerCase().includes('only visit') ? 'Preventive' : 'Comprehensive';
      await run(
        db,
        `INSERT OR IGNORE INTO amc_contracts (
          id, owner_id, proposal_id, site_code, customer_name, site_name, phone, location,
          capacity_kw, subsidy, amc_status, service_scope, visit_freq, plan_type,
          start_date, end_date, next_service_at, last_service_at, assigned_to, assigned_name,
          status, notes, remarks, source_label, updated_by, visit_count, created_at, updated_at
        ) VALUES (?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, '', ?, ?, ?, ?, ?, 0, ?, ?)`,
        s.id, s.code, s.customer || '', s.name, s.phone || '', s.location || '',
        s.kw || '', normalizeAmcSubsidy(s.subsidy), amcLabel, normalizeAmcScope(s.scope), normalizeAmcFreq(s.freq), planType,
        s.amcStart || null, s.amcEnd || null, statusCode, s.remarks || '', s.remarks || '',
        s.src || 'Master Excel Seed', actorName || 'System', ts, ts
      );
    }
    const auditCnt = await one(db, 'SELECT COUNT(*) AS c FROM amc_audit_logs');
    if (!Number(auditCnt && auditCnt.c)) {
      await run(
        db,
        `INSERT INTO amc_audit_logs (at, by_id, by_name, by_role, action, entity, summary, details, site_id, task_id)
         VALUES (?, 'system', 'System', 'System', 'seed', 'Sites Master', 'Seeded 81 KTM solar sites (S-001 to S-081)', 'Initial master workbook baseline loaded', '', '')`,
        ts
      );
    }
  }
  await run(
    db,
    `INSERT INTO app_settings (key, value, updated_at) VALUES ('amc_sites_seeded_v1', '1', ?)
     ON CONFLICT(key) DO UPDATE SET value='1', updated_at=excluded.updated_at`,
    ts
  );
  amcSeededDbs.add(db);
  return true;
}
async function recordAmcAudit(db, user, action, entity, summary, details, siteId = '', taskId = '') {
  try {
    await run(
      db,
      `INSERT INTO amc_audit_logs (at, by_id, by_name, by_role, action, entity, summary, details, site_id, task_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      nowISO(),
      (user && user.id) || '',
      (user && user.name) || 'System',
      user ? roleDisplay(user) : 'System',
      String(action || '').slice(0, 60),
      String(entity || '').slice(0, 140),
      String(summary || '').slice(0, 220),
      String(details || '').slice(0, 500),
      String(siteId || '').slice(0, 80),
      String(taskId || '').slice(0, 80)
    );
  } catch (_) {}
}
async function loadAmcExcelConfig(db, env = {}) {
  await ensureAppSettings(db);
  const row = await one(db, 'SELECT value FROM app_settings WHERE key = ?', 'amc_excel_config');
  let raw = {};
  if (row && row.value) { try { raw = JSON.parse(row.value); } catch (_) { raw = {}; } }
  return resolveEffectiveAmcExcelConfig(raw, env);
}
async function saveAmcExcelConfig(db, nextCfg) {
  await ensureAppSettings(db);
  const ts = nowISO();
  await run(
    db,
    `INSERT INTO app_settings (key, value, updated_at) VALUES ('amc_excel_config', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
    JSON.stringify(nextCfg), ts
  );
  return nextCfg;
}

const ARS_PERMISSION_KEYS = [
  'allProposals',
  'quotationsWrite',
  'exportShare',
  'amcSitesWrite',
  'amcTasksAssign',
  'amcWorkRecord',
  'galleryWrite',
  'analytics',
  'fieldAppLogin',
  'fieldScheduleSelf',
  'fieldAssignOthers',
  'fieldViewAll',
  ...taskCore.TASK_PERMISSION_KEYS
];
const ARS_SYSTEM_EXTRA_KEYS = ['login', 'teamAccess'];
const ARS_CUSTOM_CONTROL_MAX = 24;
const ARS_CUSTOM_SURFACES = new Set(['dashboard', 'field', 'both']);
const ARS_CUSTOM_GATES = new Set([
  'custom',
  'panel:proposals',
  'panel:amc',
  'panel:sales',
  'panel:finance',
  'panel:reports',
  'panel:gallery',
  'action:amcExcelSync',
  'action:proposalDelete',
  'action:fieldEditTask',
  'action:fieldCustomerReport'
]);
const ARS_EXTRA_META = [
  { key: 'login', label: 'Portal Access', surface: 'dashboard', description: 'Allow signing in to Quotation Studio Dashboard (cloud.ktmenergyexperts.co.in)' },
  { key: 'teamAccess', label: 'Team Delegate', surface: 'dashboard', description: 'Allow delegating team list, departments & access approvals (Admins/Owners retain power & role guard control)' }
];
const ARS_PERMISSIONS_META = [
  { key: 'allProposals', label: 'All Quotes', surface: 'dashboard', description: 'View team-wide quotations, tasks & reports instead of own records only' },
  { key: 'quotationsWrite', label: 'Quotes Write', surface: 'dashboard', description: 'Create, edit, duplicate, update statuses & manage follow-ups' },
  { key: 'exportShare', label: 'Share / PDF', surface: 'dashboard', description: 'Publish versions, create customer links, send & export feedback CSV' },
  { key: 'amcSitesWrite', label: 'AMC Sites', surface: 'dashboard', description: 'Add & edit AMC sites, contracts & sync the AMC Excel/Google Sheet' },
  { key: 'amcTasksAssign', label: 'Assign Visits', surface: 'dashboard', description: 'Assign, edit & schedule cleaning/visit tasks for field engineers on Dashboard' },
  { key: 'amcWorkRecord', label: 'Field Work & Photos', surface: 'both', description: 'Start, hold, resume & complete assigned visits/cleanings & upload site photos' },
  { key: 'galleryWrite', label: 'Gallery Write', surface: 'dashboard', description: 'Upload & delete project gallery photos' },
  { key: 'analytics', label: 'Analytics', surface: 'dashboard', description: 'View Sales & CRM analytics & quoted revenue totals' },
  { key: 'fieldAppLogin', label: 'App Login', surface: 'field', description: 'Sign in & open the KTM Field App (app.ktmenergyexperts.co.in)' },
  { key: 'fieldScheduleSelf', label: 'App Self-Schedule', surface: 'field', description: 'Create & schedule new visit/cleaning tasks for self inside the Field App' },
  { key: 'fieldAssignOthers', label: 'App Team Schedule', surface: 'field', description: 'Schedule visits for other engineers, selected logins, or Everyone from the Field App' },
  { key: 'fieldViewAll', label: 'App View All Work', surface: 'field', description: 'View all scheduled & completed visits across all engineers inside the Field App' },
  ...taskCore.TASK_PERMISSION_META
];
const ARS_ROLE_DEFAULTS = {
  admin:         { allProposals: true,  quotationsWrite: true,  exportShare: true,  amcSitesWrite: true,  amcTasksAssign: true,  amcWorkRecord: true,  galleryWrite: true,  analytics: true,  fieldAppLogin: true,  fieldScheduleSelf: true,  fieldAssignOthers: true,  fieldViewAll: true,  login: true, teamAccess: true  },
  owner:         { allProposals: true,  quotationsWrite: true,  exportShare: true,  amcSitesWrite: true,  amcTasksAssign: true,  amcWorkRecord: true,  galleryWrite: true,  analytics: true,  fieldAppLogin: true,  fieldScheduleSelf: true,  fieldAssignOthers: true,  fieldViewAll: true,  login: true, teamAccess: true  },
  manager:       { allProposals: true,  quotationsWrite: true,  exportShare: true,  amcSitesWrite: true,  amcTasksAssign: true,  amcWorkRecord: true,  galleryWrite: true,  analytics: true,  fieldAppLogin: true,  fieldScheduleSelf: true,  fieldAssignOthers: true,  fieldViewAll: true,  login: true, teamAccess: false },
  sales:         { allProposals: false, quotationsWrite: true,  exportShare: true,  amcSitesWrite: true,  amcTasksAssign: true,  amcWorkRecord: true,  galleryWrite: true,  analytics: true,  fieldAppLogin: true,  fieldScheduleSelf: true,  fieldAssignOthers: false, fieldViewAll: false, login: true, teamAccess: false },
  production:    { allProposals: false, quotationsWrite: true,  exportShare: true,  amcSitesWrite: true,  amcTasksAssign: true,  amcWorkRecord: true,  galleryWrite: true,  analytics: false, fieldAppLogin: true,  fieldScheduleSelf: true,  fieldAssignOthers: false, fieldViewAll: false, login: true, teamAccess: false },
  site_engineer: { allProposals: false, quotationsWrite: false, exportShare: false, amcSitesWrite: false, amcTasksAssign: false, amcWorkRecord: true,  galleryWrite: true,  analytics: false, fieldAppLogin: true,  fieldScheduleSelf: true,  fieldAssignOthers: false, fieldViewAll: false, login: true, teamAccess: false },
  viewer:        { allProposals: false, quotationsWrite: false, exportShare: false, amcSitesWrite: false, amcTasksAssign: false, amcWorkRecord: false, galleryWrite: false, analytics: false, fieldAppLogin: false, fieldScheduleSelf: false, fieldAssignOthers: false, fieldViewAll: false, login: true, teamAccess: false }
};
const ARS_DEPT_DEFAULTS = {
  'Site Engineer': { allProposals: false, quotationsWrite: false, exportShare: false, amcSitesWrite: false, amcTasksAssign: false, amcWorkRecord: true, galleryWrite: true, analytics: false, fieldAppLogin: true, fieldScheduleSelf: true, fieldAssignOthers: false, fieldViewAll: false }
};
/* Tasks Manager defaults (see platform/task-core.mjs). Management is a
   department here, not a role: it only overrides the task keys. */
for (const [roleKey, taskDefaults] of Object.entries(taskCore.TASK_ROLE_DEFAULTS)) {
  if (ARS_ROLE_DEFAULTS[roleKey]) Object.assign(ARS_ROLE_DEFAULTS[roleKey], taskDefaults);
}
for (const [deptKey, taskDefaults] of Object.entries(taskCore.TASK_DEPT_DEFAULTS)) {
  ARS_DEPT_DEFAULTS[deptKey] = Object.assign({}, ARS_DEPT_DEFAULTS[deptKey] || {}, taskDefaults);
}
function normalizeCustomControls(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set([...ARS_PERMISSION_KEYS, ...ARS_SYSTEM_EXTRA_KEYS, 'amcWrite']);
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rawKey = String(item.key || item.id || '').trim();
    const key = rawKey.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
    if (!key || key.length < 2 || seen.has(key)) continue;
    seen.add(key);
    const label = String(item.label || key).trim().slice(0, 48) || key;
    const description = String(item.description || '').trim().slice(0, 140);
    const inferredSurface = key.startsWith('fld_') ? 'field' : key.startsWith('all_') ? 'both' : 'dashboard';
    const rawSurface = String(item.surface || inferredSurface).trim().toLowerCase();
    const surface = ARS_CUSTOM_SURFACES.has(rawSurface) ? rawSurface : inferredSurface;
    const rawGate = String(item.gate || 'custom').trim();
    const gate = ARS_CUSTOM_GATES.has(rawGate) ? rawGate : 'custom';
    out.push({ key, label, description, surface, gate, defaultEnabled: item.defaultEnabled === true });
    if (out.length >= ARS_CUSTOM_CONTROL_MAX) break;
  }
  return out;
}
function normalizeCustomDepts(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set(DEPARTMENTS.map((d) => d.toLowerCase()));
  const out = [];
  for (const item of list) {
    const raw = typeof item === 'string' ? item : (item && (item.name || item.label || item.id));
    const name = String(raw || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({ name, label: name });
    if (out.length >= 24) break;
  }
  return out;
}
function normalizeCustomRoles(list, customControls) {
  if (!Array.isArray(list)) return [];
  const reserved = new Set(['admin', 'owner', 'manager', 'sales', 'editor', 'production', 'site_engineer', 'viewer', 'custom']);
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const label = String(item.label || item.name || '').trim().replace(/\s+/g, ' ').slice(0, 48);
    if (!label) continue;
    const rawId = String(item.id || label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')).slice(0, 40);
    if (!rawId || reserved.has(rawId) || seen.has(rawId)) continue;
    seen.add(rawId);
    const baseRole = ['manager', 'sales', 'site_engineer', 'viewer'].includes(String(item.baseRole || '').toLowerCase())
      ? String(item.baseRole).toLowerCase()
      : 'sales';
    const entry = { id: rawId, label, baseRole, description: String(item.description || '').trim().slice(0, 140) };
    if (item.permissions && typeof item.permissions === 'object') {
      const cleanPerms = cleanArsRuleMap(item.permissions, customControls);
      if (Object.keys(cleanPerms).length) entry.permissions = cleanPerms;
    }
    out.push(entry);
    if (out.length >= 24) break;
  }
  return out;
}
function cleanArsRuleMap(v, customControls) {
  const clean = {};
  if (!v || typeof v !== 'object') return clean;
  if (typeof v.amcWrite === 'boolean') {
    if (typeof v.amcSitesWrite !== 'boolean') clean.amcSitesWrite = v.amcWrite;
    if (typeof v.amcTasksAssign !== 'boolean') clean.amcTasksAssign = v.amcWrite;
    if (typeof v.amcWorkRecord !== 'boolean') clean.amcWorkRecord = v.amcWrite;
  }
  for (const p of ARS_PERMISSION_KEYS) {
    if (typeof v[p] === 'boolean') clean[p] = v[p];
  }
  for (const p of ARS_SYSTEM_EXTRA_KEYS) {
    if (typeof v[p] === 'boolean') clean[p] = v[p];
  }
  if (Array.isArray(customControls)) {
    for (const cc of customControls) {
      if (cc && cc.key && typeof v[cc.key] === 'boolean') clean[cc.key] = v[cc.key];
    }
  }
  return clean;
}
function normalizeArsRoleKey(raw) {
  const cleaned = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  if (cleaned === 'editor') return 'sales';
  return cleaned;
}
function normalizeArsRules(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const customControls = normalizeCustomControls(src.customControls);
  const customDepts = normalizeCustomDepts(src.customDepts);
  const customRoles = normalizeCustomRoles(src.customRoles, customControls);
  const roles = {};
  const srcRoles = src.roles && typeof src.roles === 'object' ? src.roles : {};
  for (const [rk, rv] of Object.entries(srcRoles)) {
    const rKey = normalizeArsRoleKey(rk);
    if (!rKey || rKey === 'admin' || rKey === 'owner' || !rv || typeof rv !== 'object') continue;
    const clean = cleanArsRuleMap(rv, customControls);
    if (Object.keys(clean).length) roles[rKey] = clean;
  }
  for (const cr of customRoles) {
    if (cr.permissions && !roles[cr.id]) {
      roles[cr.id] = Object.assign({}, cr.permissions);
    }
  }
  const departments = {};
  const srcDepts = src.departments && typeof src.departments === 'object' ? src.departments : {};
  for (const [k, v] of Object.entries(srcDepts)) {
    const dept = departmentValue(k);
    if (!dept || !v || typeof v !== 'object') continue;
    const clean = cleanArsRuleMap(v, customControls);
    if (Object.keys(clean).length) departments[dept] = clean;
  }
  const individuals = {};
  const srcInd = src.individuals && typeof src.individuals === 'object' ? src.individuals : {};
  for (const [uidKey, v] of Object.entries(srcInd)) {
    if (!uidKey || !v || typeof v !== 'object') continue;
    const clean = cleanArsRuleMap(v, customControls);
    if (Object.keys(clean).length) individuals[uidKey] = clean;
  }
  const ver = Number(src.version);
  return {
    version: Number.isFinite(ver) && ver >= 1 ? Math.floor(ver) : 1,
    roles,
    departments,
    individuals,
    customControls,
    customDepts,
    customRoles,
    updatedAt: src.updatedAt || null
  };
}
function matchUserCustomRole(user, normRules) {
  if (!user || !normRules || !Array.isArray(normRules.customRoles)) return null;
  const rawRole = String(user.role || '').trim().toLowerCase();
  const rawCustom = String(user.role_custom || user.roleCustom || '').trim();
  if (rawRole && rawRole !== 'custom') {
    const byId = normRules.customRoles.find((cr) => cr.id === rawRole);
    if (byId) return byId;
  }
  if (rawCustom) {
    const slug = normalizeArsRoleKey(rawCustom);
    return normRules.customRoles.find((cr) => cr.id === slug || cr.label.toLowerCase() === rawCustom.toLowerCase()) || null;
  }
  return null;
}
function resolveArsPermissions(user, rules, env) {
  const role = permissionRole(user, env);
  const dept = departmentValue(user && user.department);
  const norm = normalizeArsRules(rules);
  const matchedCustom = role !== 'admin' && role !== 'owner' ? matchUserCustomRole(user, norm) : null;
  const effectiveRoleKey = matchedCustom ? matchedCustom.id : normalizeArsRoleKey(role);
  const baseRoleKey = matchedCustom ? matchedCustom.baseRole : role;
  const baseRoleDef = ARS_ROLE_DEFAULTS[baseRoleKey] || ARS_ROLE_DEFAULTS.sales;
  const deptPreset = (!matchedCustom && role !== 'admin' && role !== 'owner' && role !== 'manager' && dept && ARS_DEPT_DEFAULTS[dept]) || null;
  const roleDef = deptPreset ? Object.assign({}, baseRoleDef, deptPreset) : baseRoleDef;
  const roleRule = (effectiveRoleKey && norm.roles && norm.roles[effectiveRoleKey]) || (matchedCustom && matchedCustom.permissions) || {};
  const deptRule = (dept && norm.departments[dept]) || {};
  const indivRule = (user && user.id && norm.individuals[user.id]) || {};
  const isBoss = roleRank(role) >= roleRank('owner');
  const effective = {};
  const inherited = {};
  const sources = {};
  for (const key of ARS_PERMISSION_KEYS) {
    if (isBoss) {
      inherited[key] = true;
      effective[key] = true;
      sources[key] = 'role';
      continue;
    }
    let inh = Boolean(roleDef[key]);
    let inhSource = 'role';
    if (typeof roleRule[key] === 'boolean') {
      inh = roleRule[key];
      inhSource = 'role';
    }
    if (typeof deptRule[key] === 'boolean') {
      inh = deptRule[key];
      inhSource = 'department';
    }
    inherited[key] = inh;
    if (typeof indivRule[key] === 'boolean') {
      effective[key] = indivRule[key];
      sources[key] = 'individual';
    } else if (key === 'allProposals' && hasFullAccess(user)) {
      effective[key] = true;
      sources[key] = 'individual';
    } else {
      effective[key] = inh;
      sources[key] = inhSource;
    }
  }
  for (const key of ARS_SYSTEM_EXTRA_KEYS) {
    const defVal = key === 'login' ? true : isBoss;
    if (isBoss) {
      inherited[key] = true;
      effective[key] = true;
      sources[key] = 'role';
      continue;
    }
    let inh = defVal;
    let inhSource = 'role';
    if (typeof roleRule[key] === 'boolean') {
      inh = roleRule[key];
      inhSource = 'role';
    }
    if (typeof deptRule[key] === 'boolean') {
      inh = deptRule[key];
      inhSource = 'department';
    }
    inherited[key] = inh;
    if (typeof indivRule[key] === 'boolean') {
      effective[key] = indivRule[key];
      sources[key] = 'individual';
    } else {
      effective[key] = inh;
      sources[key] = inhSource;
    }
  }
  for (const cc of norm.customControls) {
    const key = cc.key;
    if (isBoss) {
      inherited[key] = true;
      effective[key] = true;
      sources[key] = 'role';
      continue;
    }
    let inh = Boolean(cc.defaultEnabled);
    let inhSource = 'role';
    if (typeof roleRule[key] === 'boolean') {
      inh = roleRule[key];
      inhSource = 'role';
    }
    if (typeof deptRule[key] === 'boolean') {
      inh = deptRule[key];
      inhSource = 'department';
    }
    inherited[key] = inh;
    if (typeof indivRule[key] === 'boolean') {
      effective[key] = indivRule[key];
      sources[key] = 'individual';
    } else {
      effective[key] = inh;
      sources[key] = inhSource;
    }
  }
  const gates = {};
  for (const cc of norm.customControls) {
    if (!cc.gate || cc.gate === 'custom') continue;
    const allowed = Boolean(effective[cc.key]);
    if (gates[cc.gate] === undefined) gates[cc.gate] = allowed;
    else gates[cc.gate] = gates[cc.gate] && allowed;
  }
  inherited.amcWrite = Boolean(inherited.amcSitesWrite || inherited.amcTasksAssign || inherited.amcWorkRecord);
  effective.amcWrite = Boolean(effective.amcSitesWrite || effective.amcTasksAssign || effective.amcWorkRecord);
  sources.amcWrite = sources.amcSitesWrite || sources.amcWorkRecord || 'role';
  return { effective, inherited, sources, gates, customControls: norm.customControls, role, roleId: effectiveRoleKey, department: dept };
}
function checkArsCustomGate(resolved, gateName, baseAllowed = true) {
  if (!resolved || !resolved.gates || resolved.gates[gateName] === undefined) return baseAllowed;
  return Boolean(resolved.gates[gateName]);
}
function diffIndividualArsRules(user, requested, rules, env) {
  const norm = normalizeArsRules(rules);
  const resolved = resolveArsPermissions(user, norm, env);
  const out = {};
  const src = cleanArsRuleMap(requested, norm.customControls);
  const allKeys = [...ARS_PERMISSION_KEYS, ...ARS_SYSTEM_EXTRA_KEYS, ...norm.customControls.map((c) => c.key)];
  for (const key of allKeys) {
    if (typeof src[key] === 'boolean' && src[key] !== resolved.inherited[key]) {
      out[key] = src[key];
    }
  }
  return out;
}
function amcSiteMissingFields(c) {
  const missing = [];
  if (c.amcStatus === 'Needs verification') missing.push('Verify AMC');
  if (!String(c.customerName || '').trim()) missing.push('Customer');
  if (!String(c.phone || '').trim()) missing.push('Phone');
  if (!String(c.capacityKw || '').trim()) missing.push('Capacity');
  if (c.serviceScope === 'Not confirmed') missing.push('Scope');
  if (c.visitFreq === 'Not set') missing.push('Visit freq');
  return missing;
}
function amcSiteMissingDetails(c) {
  return amcSiteMissingFields(c).length > 0;
}
function publicAmc(r) {
  const amcStatus = amcLabelFromStatusCode(r.status, r.amc_status);
  const dto = {
    id: r.id,
    ownerId: r.owner_id || null,
    proposalId: r.proposal_id || null,
    siteCode: r.site_code || '',
    customerName: r.customer_name || '',
    siteName: r.site_name || '',
    phone: r.phone || '',
    location: r.location || '',
    capacityKw: r.capacity_kw || '',
    subsidy: r.subsidy || 'Non-subsidy',
    amcStatus,
    serviceScope: r.service_scope || 'Not confirmed',
    visitFreq: r.visit_freq || 'Not set',
    planType: r.plan_type || 'Comprehensive',
    startDate: r.start_date || null,
    endDate: r.end_date || null,
    nextServiceAt: r.next_service_at || null,
    lastServiceAt: r.last_service_at || null,
    assignedTo: r.assigned_to || null,
    assignedName: r.assigned_name || '',
    status: r.status || 'active',
    notes: r.notes || '',
    remarks: r.remarks || r.notes || '',
    sourceLabel: r.source_label || '',
    updatedBy: r.updated_by || '',
    visitCount: Number(r.visit_count) || 0,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
  const missingFields = amcSiteMissingFields(dto);
  dto.missingFields = missingFields;
  dto.missingDetails = missingFields.length > 0;
  return dto;
}
function publicAmcWorkEntry(w, siteLookup) {
  let checklist = {}, photos = [];
  try { checklist = JSON.parse(w.checklist_json || '{}'); } catch (_) {}
  try { photos = JSON.parse(w.photos_json || '[]'); } catch (_) {}
  const site = (siteLookup && siteLookup.get(w.site_id)) || null;
  const actionLabel = w.kind === 'start' ? 'Started' : w.kind === 'hold' ? 'Hold' : w.kind === 'resume' ? 'Resumed' : 'Completed';
  return {
    id: w.id,
    uid: w.uid,
    taskId: w.task_id,
    siteId: w.site_id || (site && site.id) || '',
    siteCode: (site && site.siteCode) || '',
    siteName: (site && site.siteName) || '',
    kind: w.kind,
    action: actionLabel,
    workDate: w.work_date,
    at: w.at,
    byName: w.by_name,
    note: w.note || '',
    summary: w.note || (w.hold_reason ? 'Hold: ' + w.hold_reason : actionLabel),
    holdReason: w.hold_reason || '',
    checklist,
    photos: Array.isArray(photos) ? photos : [],
    /* The work list is read without the photos (loadAmcBundle); the number
       then comes from the query. */
    photoCount: (Array.isArray(photos) && photos.length) || Number(w.photo_count) || 0
  };
}
function publicAmcTask(t, siteLookup, workByTask, todayStr) {
  const site = (siteLookup && siteLookup.get(t.site_id)) || {};
  const entries = (workByTask && workByTask.get(t.id)) || [];
  const lastEntry = entries.length ? entries[entries.length - 1] : null;
  const status = t.status || 'Scheduled';
  const planned = String(t.planned_date || '');
  const dueDate = String(t.due_date || planned || '');
  const durationDays = Math.max(1, Number(t.duration_days) || (dueDate && planned && dueDate >= planned
    ? Math.round((Date.parse(dueDate + 'T00:00:00Z') - Date.parse(planned + 'T00:00:00Z')) / 86400000) + 1
    : 1));
  const visibilityMode = AMC_VISIBILITY_MODES.has(String(t.visibility_mode || '')) ? String(t.visibility_mode) : 'assigned';
  const visibleTo = amcParseStringArray(t.visible_to_json);
  const visibleNames = amcParseStringArray(t.visible_names_json);
  const effectiveDue = dueDate || planned;
  const isOverdue = Boolean(effectiveDue && effectiveDue < todayStr && status !== 'Done');
  const photosCount = entries.reduce((sum, e) => sum + (Number(e.photoCount) || (e.photos && e.photos.length) || 0), 0);
  return {
    id: t.id,
    siteId: t.site_id,
    siteCode: site.siteCode || '',
    siteName: site.siteName || '',
    customerName: site.customerName || '',
    phone: site.phone || '',
    location: site.location || '',
    capacityKw: site.capacityKw || '',
    serviceScope: site.serviceScope || 'Not confirmed',
    visitFreq: site.visitFreq || 'Not set',
    type: t.task_type || 'Visit',
    scheduledDate: planned,
    dueDate,
    durationDays,
    visibilityMode,
    visibleTo,
    visibleNames,
    assignedTo: t.assignee_id || '',
    assignedName: t.assignee_name || '',
    status,
    holdReason: t.hold_reason || '',
    startedAt: t.started_at || null,
    completedAt: t.completed_at || null,
    notes: t.notes || '',
    createdById: t.created_by_id || '',
    createdByName: t.created_by_name || '',
    createdAt: t.created_at,
    lastByName: (lastEntry && lastEntry.byName) || t.updated_by_name || t.created_by_name || '',
    updatedAt: t.updated_at,
    isOverdue,
    photosCount,
    /* The same entries already travel in the photo-free work list; keep this copy light too. */
    entries: entries.map((e) => Object.assign({}, e, {
      photos: [],
      photoCount: Number(e.photoCount) || (Array.isArray(e.photos) ? e.photos.length : 0)
    }))
  };
}
function publicAmcAudit(a) {
  return {
    id: a.id,
    at: a.at,
    byId: a.by_id || '',
    byName: a.by_name || '',
    byRole: a.by_role || '',
    action: a.action,
    entity: a.entity || a.action,
    summary: a.summary || '',
    details: a.details || '',
    siteId: a.site_id || '',
    taskId: a.task_id || ''
  };
}
function summarizeAmcList(list, tasks = [], workEntries = [], viewerUserId = '') {
  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const monthStart = Date.UTC(y, m, 1);
  const monthEnd = Date.UTC(y, m + 1, 1);
  const soonCutoff = now.getTime() + 30 * 864e5;
  let tasksScheduled = 0, tasksInProgress = 0, tasksHold = 0, tasksDone = 0, tasksOverdue = 0, myTasksOpen = 0;
  let cleaningsDone = 0, visitsDone = 0;
  const overdueTaskSiteIds = new Set();
  const overdueTaskSiteCodes = new Set();
  for (const t of tasks) {
    if (t.status === 'Scheduled') tasksScheduled += 1;
    else if (t.status === 'In progress') tasksInProgress += 1;
    else if (t.status === 'Hold') tasksHold += 1;
    else if (t.status === 'Done') {
      tasksDone += 1;
      if (t.type === 'Cleaning') cleaningsDone += 1;
      else visitsDone += 1;
    }
    if (t.status !== 'Done') {
      const effectiveDue = String(t.dueDate || t.scheduledDate || t.plannedDate || '').trim().slice(0, 10);
      if (effectiveDue && effectiveDue < todayStr) {
        tasksOverdue += 1;
        if (t.siteId) overdueTaskSiteIds.add(t.siteId);
        if (t.siteCode) overdueTaskSiteCodes.add(String(t.siteCode).trim().toUpperCase());
      }
      if (viewerUserId && t.assignedTo === viewerUserId) myTasksOpen += 1;
    }
  }
  let active = 0, noAmc = 0, needsVerification = 0, expired = 0, paused = 0, missingDetails = 0, missingActiveDetails = 0;
  let serviceDueThisMonth = 0, overdueSites = 0, expiringSoon = 0;
  for (const c of list) {
    const lbl = c.amcStatus || amcLabelFromStatusCode(c.status);
    if (lbl === 'Active') active += 1;
    else if (lbl === 'Needs verification') needsVerification += 1;
    else if (lbl === 'Expired') expired += 1;
    else if (lbl === 'Paused') paused += 1;
    else noAmc += 1;
    const isMissing = Boolean(c.missingDetails != null ? c.missingDetails : amcSiteMissingDetails(c));
    if (isMissing) {
      missingDetails += 1;
      if (lbl === 'Active' || lbl === 'Needs verification') missingActiveDetails += 1;
    }
    if (c.status === 'active' || c.status === 'pending_renewal' || lbl === 'Active' || lbl === 'Needs verification') {
      const nextRaw = String(c.nextServiceAt || '').trim();
      const nextIso = nextRaw.slice(0, 10);
      const nextMs = nextRaw ? Date.parse(nextRaw) : NaN;
      const isNextPast = /^\d{4}-\d{2}-\d{2}$/.test(nextIso)
        ? nextIso < todayStr
        : (Number.isFinite(nextMs) && nextMs < now.getTime());
      const coveredByOverdueTask = (c.id && overdueTaskSiteIds.has(c.id)) ||
        (c.siteCode && overdueTaskSiteCodes.has(String(c.siteCode).trim().toUpperCase()));
      if (isNextPast && !coveredByOverdueTask) overdueSites += 1;
      if (Number.isFinite(nextMs) && nextMs >= monthStart && nextMs < monthEnd) serviceDueThisMonth += 1;
      const endMs = c.endDate ? Date.parse(c.endDate) : NaN;
      if (Number.isFinite(endMs) && endMs <= soonCutoff && endMs >= now.getTime() - 864e5) {
        expiringSoon += 1;
      }
    }
  }
  const overdueVisits = tasksOverdue + overdueSites;
  const openTasks = tasksScheduled + tasksInProgress + tasksHold;
  return {
    total: list.length,
    totalSites: list.length,
    active,
    activeAmc: active,
    noAmc,
    needsVerification,
    expired,
    paused,
    missingDetails,
    missingActiveDetails,
    serviceDueThisMonth,
    overdueVisits,
    overdueSites,
    expiringSoon,
    tasksTotal: tasks.length,
    tasksScheduled,
    tasksInProgress,
    tasksHold,
    tasksDone,
    tasksOverdue,
    openTasks,
    inProgressTasks: tasksInProgress,
    holdTasks: tasksHold,
    doneTasks: tasksDone,
    myTasksOpen,
    workEntriesTotal: workEntries.length,
    cleaningsDone,
    visitsDone
  };
}
async function loadArsRules(db) {
  try {
    await ensureAppSettings(db);
    const row = await one(db, 'SELECT value FROM app_settings WHERE key = ?', 'ars_access_rules');
    if (row && row.value) return normalizeArsRules(JSON.parse(row.value));
  } catch (_) {}
  return normalizeArsRules({});
}
async function saveArsRules(db, rules, opts) {
  await ensureAppSettings(db);
  const existing = opts && opts.skipVersionRead ? null : await one(db, 'SELECT value FROM app_settings WHERE key = ?', 'ars_access_rules');
  let prevVer = Number(rules && rules.version) || 1;
  if (existing && existing.value) {
    try {
      const parsed = JSON.parse(existing.value);
      if (parsed && Number.isFinite(Number(parsed.version))) prevVer = Number(parsed.version);
    } catch (_) {}
  }
  const clean = normalizeArsRules(rules);
  clean.version = (opts && opts.keepVersion) ? prevVer : (prevVer + 1);
  clean.updatedAt = nowISO();
  await run(
    db,
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    'ars_access_rules', JSON.stringify(clean), clean.updatedAt
  );
  return clean;
}
async function touchSyncState(db, scopeName) {
  try {
    await ensureAppSettings(db);
    const row = await one(db, 'SELECT value FROM app_settings WHERE key = ?', 'workspace_sync_state');
    let state = { seq: 0, updatedAt: nowISO(), scopes: {} };
    if (row && row.value) {
      try {
        const parsed = JSON.parse(row.value);
        if (parsed && typeof parsed === 'object') {
          state = {
            seq: Number(parsed.seq) || 0,
            updatedAt: parsed.updatedAt || nowISO(),
            scopes: parsed.scopes && typeof parsed.scopes === 'object' ? parsed.scopes : {}
          };
        }
      } catch (_) {}
    }
    const stamp = nowISO();
    state.seq += 1;
    state.updatedAt = stamp;
    if (scopeName) state.scopes[scopeName] = state.seq + ':' + stamp;
    const payload = JSON.stringify(state);
    await run(
      db,
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      'workspace_sync_state', payload, stamp
    );
    return state;
  } catch (_) {
    return null;
  }
}
async function readSyncState(db) {
  try {
    await ensureAppSettings(db);
    const row = await one(db, 'SELECT value FROM app_settings WHERE key = ?', 'workspace_sync_state');
    if (row && row.value) {
      const parsed = JSON.parse(row.value);
      return {
        stamp: String(parsed.seq || 0) + ':' + String(parsed.updatedAt || ''),
        seq: Number(parsed.seq) || 0,
        updatedAt: parsed.updatedAt || null,
        scopes: parsed.scopes && typeof parsed.scopes === 'object' ? parsed.scopes : {}
      };
    }
  } catch (_) {}
  return { stamp: '0:init', seq: 0, updatedAt: null, scopes: {} };
}

const SEND_CHANNELS = {
  whatsapp_manual: { label: 'WhatsApp (manual)', provider: 'manual' },
  email_manual: { label: 'Email (manual)', provider: 'manual' },
  copy_link: { label: 'Copy link only', provider: 'manual' },
  other: { label: 'Other / offline', provider: 'manual' }
};
const SEND_STATES = {
  draft: 'Draft (not shared)',
  share_clicked: 'Share action started (not delivery-confirmed)',
  submitted_to_provider: 'Submitted to provider',
  delivered: 'Delivered (provider-confirmed only)',
  failed: 'Failed',
  cancelled: 'Cancelled'
};

const NOTIFY_KINDS = {
  link_opened: { kind: 'open', title: 'Customer opened proposal' },
  survey_requested: { kind: 'survey', title: 'Survey requested' },
  pdf_download_requested: { kind: 'pdf', title: 'PDF download requested' }
};

/* ---------- tiny helpers ---------- */
function nowISO() { return new Date().toISOString(); }
function uid(prefix) {
  return (prefix || 'id') + '_' + randomBytes(8).toString('hex');
}
function sha256Hex(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}
function hashToken(raw) { return sha256Hex(String(raw).toLowerCase()); }
function proposalPortalSlug(row) {
  let form = {};
  if (row && typeof row.form_json === 'string' && row.form_json) {
    try { form = JSON.parse(row.form_json); } catch (_) {}
  } else if (row && row.form && typeof row.form === 'object') {
    form = row.form;
  }
  const primary = String((row && row.customer_name) || form.custName || '').trim();
  const fallbackTitle = String((row && row.title) || '')
    .replace(/\bproposal\b\s*#?\s*\S*/ig, '')
    .replace(/\bquotation\b\s*#?\s*\S*/ig, '')
    .trim();
  const source = primary || fallbackTitle;
  const words = (source.toLowerCase().match(/[a-z]+/g) || []).filter((w) => w !== 'copy');
  let slug = words.join('-').slice(0, 36).replace(/^-+|-+$/g, '');
  if (slug.length < 3) slug = 'solar-proposal';
  return slug;
}
function normalizeLinkFormat(value, label) {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'power' || v === 'short') return 'power';
  if (v === 'full' || v === 'detailed') return 'full';
  const lbl = String(label || '').trim();
  if (/\b(short\s+proposal|power\s+proposal|short\s*\(9[- ]?page\)|9[- ]page\s+report)\b/i.test(lbl) || /\[short\]/i.test(lbl)) return 'power';
  if (/\b(full\s+proposal|detailed\s+proposal|full\s*\(detailed\))\b/i.test(lbl) || /\[full\]/i.test(lbl)) return 'full';
  return null;
}
function formatLinkLabel(rawLabel, format, fallback) {
  const trimmed = String(rawLabel || '').trim();
  if (format === 'power') {
    if (!trimmed) return 'Short Proposal (9-Page)';
    return normalizeLinkFormat('', trimmed) === 'power' ? trimmed.slice(0, 120) : (trimmed + ' · Short (9-Page)').slice(0, 120);
  }
  if (format === 'full') {
    if (!trimmed) return 'Full Proposal (Detailed)';
    return normalizeLinkFormat('', trimmed) === 'full' ? trimmed.slice(0, 120) : (trimmed + ' · Full (Detailed)').slice(0, 120);
  }
  return (trimmed || (fallback != null ? fallback : '')).slice(0, 120);
}
function extractPortalRawToken(portalUrl) {
  const s = String(portalUrl || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s, 'https://portal.local');
    return String(u.searchParams.get('t') || '').trim();
  } catch (_) {
    return '';
  }
}
function newAccessTokenRaw(row, format) {
  const tag = format === 'power' ? '-short' : (format === 'full' ? '-full' : '');
  return proposalPortalSlug(row) + tag + '-' + randomBytes(20).toString('hex');
}

/* ---------- Activity Logging ---------- */
const ACTIVITY_LOG_TABLE_DDL = `CREATE TABLE IF NOT EXISTS activity_logs (
  id          TEXT PRIMARY KEY,
  actor_id    TEXT NOT NULL DEFAULT '',
  actor_name  TEXT NOT NULL DEFAULT '',
  actor_email TEXT NOT NULL DEFAULT '',
  action      TEXT NOT NULL,
  target_type TEXT NOT NULL DEFAULT '',
  target_id   TEXT NOT NULL DEFAULT '',
  target_name TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT '',
  ip          TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL
)`;
const ACTIVITY_LOG_INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_activity_actor ON activity_logs(actor_id)',
  'CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_logs(created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_activity_action ON activity_logs(action)'
];
const activityLogSchemasReady = new WeakSet();
async function ensureActivityLogSchema(db) {
  if (activityLogSchemasReady.has(db)) return;
  await run(db, ACTIVITY_LOG_TABLE_DDL);
  /* Repair legacy 016 schema whose `actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE SET NULL`
     breaks deleting a user with activity rows or inserting logs without a user row. */
  try {
    const meta = await one(db, "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'activity_logs'");
    const sql = String((meta && meta.sql) || '');
    if (/actor_id\s+TEXT[^,]*\bNOT\s+NULL\b[^,]*\bREFERENCES\b/i.test(sql) || /\bREFERENCES\s+["']?users_old["']?/i.test(sql)) {
      await run(db, 'DROP TABLE IF EXISTS activity_logs_v2');
      await run(db, `CREATE TABLE activity_logs_v2 (
        id          TEXT PRIMARY KEY,
        actor_id    TEXT NOT NULL DEFAULT '',
        actor_name  TEXT NOT NULL DEFAULT '',
        actor_email TEXT NOT NULL DEFAULT '',
        action      TEXT NOT NULL,
        target_type TEXT NOT NULL DEFAULT '',
        target_id   TEXT NOT NULL DEFAULT '',
        target_name TEXT NOT NULL DEFAULT '',
        detail      TEXT NOT NULL DEFAULT '',
        ip          TEXT NOT NULL DEFAULT '',
        created_at  TEXT NOT NULL
      )`);
      await run(db, `INSERT INTO activity_logs_v2 (id, actor_id, actor_name, actor_email, action, target_type, target_id, target_name, detail, ip, created_at)
        SELECT id, COALESCE(actor_id, ''), COALESCE(actor_name, ''), COALESCE(actor_email, ''), action,
          COALESCE(target_type, ''), COALESCE(target_id, ''), COALESCE(target_name, ''),
          COALESCE(detail, ''), COALESCE(ip, ''), created_at
        FROM activity_logs`);
      await run(db, 'DROP TABLE activity_logs');
      await run(db, 'ALTER TABLE activity_logs_v2 RENAME TO activity_logs');
    }
  } catch (_) {}
  for (const idx of ACTIVITY_LOG_INDEXES) {
    await run(db, idx);
  }
  activityLogSchemasReady.add(db);
}

async function logActivity(db, request, actor, action, targetType, targetId, targetName, detail) {
  try {
    await ensureActivityLogSchema(db);
    await run(db,
      `INSERT INTO activity_logs (id, actor_id, actor_name, actor_email, action, target_type, target_id, target_name, detail, ip, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      uid('act'),
      actor && actor.id ? String(actor.id) : '',
      actor ? (actor.name || 'System') : 'System',
      actor ? (actor.email || '') : '',
      action,
      targetType || '',
      targetId || '',
      targetName || '',
      detail || '',
      clientIp(request),
      nowISO()
    );
    await touchSyncState(db, 'activity');
  } catch (_) { /* keep primary workflow non-fatal if mock DB rejects DDL */ }
}

const PROPOSAL_ACTIVITY_FIELD_LABELS = {
  custName: 'Customer name', custPhone: 'Customer phone', custEmail: 'Customer email', custAddress: 'Site address', customerType: 'Customer type',
  capacity: 'Capacity', costPerWp: 'Cost per Wp', gstPercent: 'GST %', propRef: 'Proposal reference', propVersion: 'Version', propDate: 'Proposal date', validityDays: 'Validity days',
  payMilestoneCount: 'Payment blocks', payAdvance: 'Advance %', payDispatch: 'After delivery %', payCompletion: 'On completion %', payFourth: 'Fourth milestone %',
  payLabel1: 'Block 1 name', payLabel2: 'Block 2 name', payLabel3: 'Block 3 name', payLabel4: 'Block 4 name',
  durationText: 'Delivery term', jurisdiction: 'Jurisdiction', surveyWindow: 'Survey window', systemEnabled: 'Advanced system', systemTemplate: 'System template'
};
function proposalChangedLabels(prevForm, nextForm) {
  const before = prevForm && typeof prevForm === 'object' ? prevForm : {};
  const after = nextForm && typeof nextForm === 'object' ? nextForm : {};
  const labels = [];
  for (const key of Object.keys(after)) {
    if (JSON.stringify(before[key] === undefined ? '' : before[key]) !== JSON.stringify(after[key] === undefined ? '' : after[key])) {
      if (PROPOSAL_ACTIVITY_FIELD_LABELS[key]) labels.push(PROPOSAL_ACTIVITY_FIELD_LABELS[key]);
    }
  }
  return labels;
}
function proposalDriveActivityDetail(action) {
  const k = String(action || '').toLowerCase();
  if (k === 'created' || k === 'new' || k === 'uploaded') return 'New PDF saved to Google Drive';
  if (k === 'updated' || k === 'replaced' || k === 'overwritten') return 'Existing PDF updated in Google Drive';
  if (k === 'unchanged' || k === 'skipped') return 'PDF already up to date in Google Drive';
  return 'PDF synced to Google Drive';
}

const PHOTO_MAX_CHARS = 60000;
function parsePhotoDataUrl(raw) {
  if (raw === null || raw === '') return { ok: true, clear: true, dataUrl: '', mime: '' };
  if (typeof raw !== 'string') return { error: 'Photo must be a JPEG, PNG or WebP image.' };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, clear: true, dataUrl: '', mime: '' };
  const m = trimmed.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) return { error: 'Photo must be a valid base64 JPEG, PNG or WebP image.' };
  if (trimmed.length > PHOTO_MAX_CHARS) return { error: 'Photo is too large. Keep it under 60 KB compressed.' };
  const mime = m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase();
  return { ok: true, clear: false, dataUrl: 'data:' + mime + ';base64,' + m[2], mime };
}
function parseDeviceSummary(ua) {
  const s = String(ua || '');
  if (!s) return 'API client';
  let browser = 'Browser';
  if (/Edg\//i.test(s)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(s)) browser = 'Opera';
  else if (/CriOS|Chrome\//i.test(s)) browser = 'Chrome';
  else if (/FxiOS|Firefox\//i.test(s)) browser = 'Firefox';
  else if (/Safari\//i.test(s)) browser = 'Safari';
  let os = 'Desktop';
  if (/iPhone|iPad|iPod/i.test(s)) os = 'iOS';
  else if (/Android/i.test(s)) os = 'Android';
  else if (/Macintosh|Mac OS/i.test(s)) os = 'macOS';
  else if (/Windows/i.test(s)) os = 'Windows';
  else if (/Linux/i.test(s)) os = 'Linux';
  return browser + ' · ' + os;
}
function runBackground(ctx, promise) {
  const p = Promise.resolve(promise).catch(() => {});
  if (ctx && typeof ctx.waitUntil === 'function') {
    try { ctx.waitUntil(p); } catch (_) {}
  }
  return p;
}

const USER_EXTRA_COLUMNS = [
  ['role_custom', 'TEXT'],
  ['is_admin', 'INTEGER NOT NULL DEFAULT 0'],
  ['full_access', 'INTEGER NOT NULL DEFAULT 0'],
  ['phone', "TEXT NOT NULL DEFAULT ''"],
  ['profile_done', 'INTEGER NOT NULL DEFAULT 0'],
  ['instagram_url', "TEXT NOT NULL DEFAULT ''"],
  ['linkedin_url', "TEXT NOT NULL DEFAULT ''"],
  ['custom_url', "TEXT NOT NULL DEFAULT ''"],
  ['department', "TEXT NOT NULL DEFAULT ''"],
  ['photo', "TEXT NOT NULL DEFAULT ''"],
  ['photo_at', 'INTEGER NOT NULL DEFAULT 0'],
  ['theme', "TEXT NOT NULL DEFAULT ''"],
  ['mail_off', 'INTEGER NOT NULL DEFAULT 0'],
  ['disabled', 'INTEGER NOT NULL DEFAULT 0'],
  ['last_seen', "TEXT NOT NULL DEFAULT ''"],
  ['first_login_at', "TEXT NOT NULL DEFAULT ''"],
  ['last_login_at', "TEXT NOT NULL DEFAULT ''"]
];
const usersSchemaReadyDbs = new WeakSet();
async function ensureUsersSchema(db) {
  if (usersSchemaReadyDbs.has(db)) return;
  try {
    const cols = await all(db, 'PRAGMA table_info(users)');
    if (!Array.isArray(cols) || !cols.some((c) => c && c.name)) {
      usersSchemaReadyDbs.add(db);
      return;
    }
    const have = new Set(cols.map((c) => String(c.name || '').toLowerCase()));
    for (const [col, def] of USER_EXTRA_COLUMNS) {
      if (!have.has(col)) {
        try { await run(db, `ALTER TABLE users ADD COLUMN ${col} ${def}`); } catch (_) {}
      }
    }
    usersSchemaReadyDbs.add(db);
  } catch (_) { /* keep non-fatal on mock DBs or unsupported dialects */ }
}

const SESSION_EXTRA_COLUMNS = [
  ['device', "TEXT NOT NULL DEFAULT ''"],
  ['ip', "TEXT NOT NULL DEFAULT ''"],
  ['last_seen', "TEXT NOT NULL DEFAULT ''"]
];
const sessionsSchemaReadyDbs = new WeakSet();
async function ensureSessionsSchema(db) {
  if (sessionsSchemaReadyDbs.has(db)) return;
  try {
    const cols = await all(db, 'PRAGMA table_info(sessions)');
    if (!Array.isArray(cols) || !cols.some((c) => c && c.name)) {
      sessionsSchemaReadyDbs.add(db);
      return;
    }
    const have = new Set(cols.map((c) => String(c.name || '').toLowerCase()));
    for (const [col, def] of SESSION_EXTRA_COLUMNS) {
      if (!have.has(col)) {
        try { await run(db, `ALTER TABLE sessions ADD COLUMN ${col} ${def}`); } catch (_) {}
      }
    }
    sessionsSchemaReadyDbs.add(db);
  } catch (_) {}
}

const ACCESS_REQUESTS_DDL = `CREATE TABLE IF NOT EXISTS access_requests (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL DEFAULT 'access' CHECK (kind IN ('access', 'mail')),
  perm_key    TEXT NOT NULL DEFAULT '',
  reason      TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied')),
  decided_by  TEXT NOT NULL DEFAULT '',
  decided_at  TEXT NOT NULL DEFAULT '',
  note        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL
)`;
const accessRequestsSchemaReadyDbs = new WeakSet();
async function ensureAccessRequestsSchema(db) {
  if (accessRequestsSchemaReadyDbs.has(db)) return;
  await run(db, ACCESS_REQUESTS_DDL);
  await run(db, 'CREATE INDEX IF NOT EXISTS idx_access_requests_user ON access_requests(user_id)');
  await run(db, 'CREATE INDEX IF NOT EXISTS idx_access_requests_status ON access_requests(status)');
  accessRequestsSchemaReadyDbs.add(db);
}

/* ---------- Sales CRM, Multi-Channel Leads, Digital Marketing & Automations ---------- */
const CRM_STAGES = new Set(['New', 'Contacted', 'Site Survey', 'Quoted', 'Negotiation', 'Won', 'Lost']);
const CRM_PRIORITIES = new Set(['Hot', 'Warm', 'Cold']);
const CRM_CAMPAIGN_STATUSES = new Set(['Active', 'Paused', 'Completed']);
const CRM_LEADS_DDL = `CREATE TABLE IF NOT EXISTS crm_leads (
  id                 TEXT PRIMARY KEY,
  owner_id           TEXT REFERENCES users(id) ON DELETE SET NULL,
  lead_code          TEXT NOT NULL DEFAULT '',
  name               TEXT NOT NULL DEFAULT '',
  company            TEXT NOT NULL DEFAULT '',
  phone              TEXT NOT NULL DEFAULT '',
  whatsapp           TEXT NOT NULL DEFAULT '',
  email              TEXT NOT NULL DEFAULT '',
  city               TEXT NOT NULL DEFAULT '',
  address            TEXT NOT NULL DEFAULT '',
  source             TEXT NOT NULL DEFAULT 'Website',
  campaign_id        TEXT NOT NULL DEFAULT '',
  category           TEXT NOT NULL DEFAULT 'Residential',
  capacity_kw        REAL NOT NULL DEFAULT 0,
  monthly_bill       REAL NOT NULL DEFAULT 0,
  estimated_value    REAL NOT NULL DEFAULT 0,
  stage              TEXT NOT NULL DEFAULT 'New',
  priority           TEXT NOT NULL DEFAULT 'Warm',
  assigned_to        TEXT NOT NULL DEFAULT '',
  assigned_name      TEXT NOT NULL DEFAULT '',
  next_followup_at   TEXT NOT NULL DEFAULT '',
  next_action        TEXT NOT NULL DEFAULT '',
  linked_proposal_id TEXT NOT NULL DEFAULT '',
  linked_amc_id      TEXT NOT NULL DEFAULT '',
  lost_reason        TEXT NOT NULL DEFAULT '',
  survey_json        TEXT NOT NULL DEFAULT '{}',
  tags_json          TEXT NOT NULL DEFAULT '[]',
  timeline_json      TEXT NOT NULL DEFAULT '[]',
  created_by_name    TEXT NOT NULL DEFAULT '',
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
)`;
const CRM_CAMPAIGNS_DDL = `CREATE TABLE IF NOT EXISTS crm_campaigns (
  id            TEXT PRIMARY KEY,
  owner_id      TEXT REFERENCES users(id) ON DELETE SET NULL,
  name          TEXT NOT NULL DEFAULT '',
  channel       TEXT NOT NULL DEFAULT 'Facebook Ads',
  status        TEXT NOT NULL DEFAULT 'Active',
  objective     TEXT NOT NULL DEFAULT 'Lead Generation',
  budget        REAL NOT NULL DEFAULT 0,
  spend         REAL NOT NULL DEFAULT 0,
  impressions   INTEGER NOT NULL DEFAULT 0,
  clicks        INTEGER NOT NULL DEFAULT 0,
  start_date    TEXT NOT NULL DEFAULT '',
  end_date      TEXT NOT NULL DEFAULT '',
  utm_source    TEXT NOT NULL DEFAULT '',
  utm_medium    TEXT NOT NULL DEFAULT 'cpc',
  utm_campaign  TEXT NOT NULL DEFAULT '',
  landing_url   TEXT NOT NULL DEFAULT '',
  notes         TEXT NOT NULL DEFAULT '',
  owner_name    TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
)`;
const CRM_AUTOMATIONS_DDL = `CREATE TABLE IF NOT EXISTS crm_automations (
  id                 TEXT PRIMARY KEY,
  name               TEXT NOT NULL DEFAULT '',
  trigger_event      TEXT NOT NULL DEFAULT 'lead.created',
  condition_source   TEXT NOT NULL DEFAULT 'All',
  condition_category TEXT NOT NULL DEFAULT 'All',
  min_bill           REAL NOT NULL DEFAULT 0,
  action_type        TEXT NOT NULL DEFAULT 'set_followup_hours',
  action_value       TEXT NOT NULL DEFAULT '4',
  action_assignee_id TEXT NOT NULL DEFAULT '',
  action_assignee_name TEXT NOT NULL DEFAULT '',
  enabled            INTEGER NOT NULL DEFAULT 1,
  runs_count         INTEGER NOT NULL DEFAULT 0,
  last_run_at        TEXT NOT NULL DEFAULT '',
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
)`;
const CRM_DEFAULT_AUTOMATIONS = [
  {
    id: 'cauto_marketplace_fast',
    name: 'Meta Ads, Google Ads & Solar Enquiry 2-Hour Fast SLA',
    trigger_event: 'lead.created',
    condition_source: 'Instagram,Instagram Ads,Facebook Ads,Google Ads,Website,Solar Enquiry Page,WhatsApp,JustDial,IndiaMART',
    condition_category: 'All',
    min_bill: 0,
    action_type: 'set_followup_hours',
    action_value: '2',
    enabled: 1
  },
  {
    id: 'cauto_high_bill_hot',
    name: 'High Electricity Bill (₹8,000+) Escalate to Hot Priority',
    trigger_event: 'lead.created',
    condition_source: 'All',
    condition_category: 'All',
    min_bill: 8000,
    action_type: 'set_priority_hot',
    action_value: 'Hot',
    enabled: 1
  },
  {
    id: 'cauto_quoted_nudge',
    name: 'Proposal Sent 48-Hour Decision Follow-up',
    trigger_event: 'lead.stage_changed',
    condition_source: 'All',
    condition_category: 'All',
    min_bill: 0,
    action_type: 'set_followup_hours',
    action_value: '48',
    enabled: 1
  }
];
const crmSchemaReadyDbs = new WeakSet();
async function ensureCrmSchema(db) {
  if (crmSchemaReadyDbs.has(db)) return;
  await ensureAppSettings(db);
  await run(db, CRM_LEADS_DDL);
  try { await run(db, "ALTER TABLE crm_leads ADD COLUMN survey_json TEXT NOT NULL DEFAULT '{}'"); } catch (_) {}
  await run(db, 'CREATE INDEX IF NOT EXISTS idx_crm_leads_owner ON crm_leads(owner_id)');
  await run(db, 'CREATE INDEX IF NOT EXISTS idx_crm_leads_assigned ON crm_leads(assigned_to)');
  await run(db, 'CREATE INDEX IF NOT EXISTS idx_crm_leads_stage ON crm_leads(stage)');
  await run(db, 'CREATE INDEX IF NOT EXISTS idx_crm_leads_source ON crm_leads(source)');
  await run(db, 'CREATE INDEX IF NOT EXISTS idx_crm_leads_followup ON crm_leads(next_followup_at)');
  await run(db, CRM_CAMPAIGNS_DDL);
  await run(db, 'CREATE INDEX IF NOT EXISTS idx_crm_campaigns_channel ON crm_campaigns(channel)');
  await run(db, 'CREATE INDEX IF NOT EXISTS idx_crm_campaigns_status ON crm_campaigns(status)');
  await run(db, CRM_AUTOMATIONS_DDL);
  try {
    await run(
      db,
      "UPDATE crm_automations SET name = ?, condition_source = ? WHERE id = 'cauto_marketplace_fast' AND name LIKE 'IndiaMART%'",
      'Meta Ads, Google Ads & Solar Enquiry 2-Hour Fast SLA',
      'Instagram,Instagram Ads,Facebook Ads,Google Ads,Website,Solar Enquiry Page,WhatsApp,JustDial,IndiaMART'
    );
  } catch (_) {}
  const seeded = await one(db, 'SELECT value FROM app_settings WHERE key = ?', 'crm_automations_seeded_v1');
  if (!seeded || seeded.value !== '1') {
    const cnt = await one(db, 'SELECT COUNT(*) AS c FROM crm_automations');
    if ((Number(cnt && cnt.c) || 0) === 0) {
      const ts = nowISO();
      for (const a of CRM_DEFAULT_AUTOMATIONS) {
        await run(
          db,
          `INSERT OR IGNORE INTO crm_automations (
            id, name, trigger_event, condition_source, condition_category, min_bill,
            action_type, action_value, action_assignee_id, action_assignee_name, enabled, runs_count, last_run_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, 0, '', ?, ?)`,
          a.id, a.name, a.trigger_event, a.condition_source, a.condition_category, a.min_bill,
          a.action_type, a.action_value, a.enabled, ts, ts
        );
      }
    }
    await run(
      db,
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, '1', ?)
       ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = excluded.updated_at`,
      'crm_automations_seeded_v1', nowISO()
    );
  }
  crmSchemaReadyDbs.add(db);
}
function estimateSolarDealValue(kw, bill) {
  const k = Number(kw) || 0;
  if (k > 0) return Math.round(k * 58000);
  const b = Number(bill) || 0;
  if (b > 0) return Math.round(Math.max(2, b / 1100) * 58000);
  return 0;
}
function normalizeIndianMobile10(raw) {
  const d = String(raw || '').replace(/\D+/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
}
/* Leads that carry this mobile number in Phone or WhatsApp, however it was
   typed: "+91 98220 12345", "098220-12345", "9822012345". Matching the stored
   text with LIKE '%9822012345' found only numbers saved without a space, so a
   lead typed the way the Add Lead dialog suggests was never recognised and the
   same customer was added again. SQL narrows the rows - the ten digits in
   order, anything between them - and the digits are then compared exactly.
   Newest first. `skipLost` leaves out Lost leads: a customer who comes back
   after being lost starts a new lead. */
async function findCrmLeadsByMobile(db, numbers, opts = {}) {
  const keys = Array.from(new Set((Array.isArray(numbers) ? numbers : [numbers]).map(normalizeIndianMobile10).filter(Boolean)));
  const found = new Map();
  for (const key of keys) {
    const pattern = '%' + key.split('').join('%') + '%';
    const rows = await all(db, 'SELECT * FROM crm_leads WHERE phone LIKE ? OR whatsapp LIKE ? ORDER BY updated_at DESC', pattern, pattern);
    for (const r of rows) {
      if (found.has(r.id) || (opts.skipLost && r.stage === 'Lost')) continue;
      if (normalizeIndianMobile10(r.phone) === key || normalizeIndianMobile10(r.whatsapp) === key) found.set(r.id, r);
    }
  }
  return Array.from(found.values()).sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
}
function computeSolarInstantEstimate(input = {}) {
  const bill = Math.max(500, Number(input.monthlyBill) || 0);
  const category = String(input.category || 'Residential').trim();
  const tariff = category === 'Commercial' ? 11.5 : category === 'Industrial' ? 9.5 : category === 'Society / RWA' ? 9.0 : 8.5;
  const monthlyUnits = bill / tariff;
  const rawKw = Number(input.capacityKw) > 0 ? Number(input.capacityKw) : Math.max(1, Math.round((monthlyUnits / 120) * 2) / 2);
  const recommendedKw = Math.min(500, Math.max(1, +rawKw.toFixed(1)));
  const panelsCount = Math.max(2, Math.ceil((recommendedKw * 1000) / 580));
  const roofAreaSqft = Math.round(recommendedKw * 85);
  const perKwRate = recommendedKw >= 20 ? 48000 : recommendedKw >= 10 ? 52000 : recommendedKw >= 5 ? 55000 : 60000;
  const grossCost = Math.round(recommendedKw * perKwRate);
  let subsidyInr = 0;
  if (category === 'Residential') {
    if (recommendedKw <= 2) subsidyInr = Math.round(recommendedKw * 30000);
    else if (recommendedKw < 3) subsidyInr = Math.round(60000 + (recommendedKw - 2) * 18000);
    else subsidyInr = 78000;
  } else if (category === 'Society / RWA') {
    subsidyInr = Math.round(Math.min(recommendedKw, 500) * 18000);
  }
  const netInvestment = Math.max(0, grossCost - subsidyInr);
  const annualUnits = Math.round(recommendedKw * 1440);
  const monthlySavings = Math.round((annualUnits / 12) * tariff);
  const annualSavings = monthlySavings * 12;
  const paybackYears = +(netInvestment / Math.max(1, annualSavings)).toFixed(1);
  return {
    recommendedKw,
    panelsCount,
    panelWattPeak: 580,
    roofAreaSqft,
    grossCost,
    subsidyInr,
    netInvestment,
    monthlySavings,
    annualSavings,
    paybackYears,
    taxBenefitNote: (category === 'Commercial' || category === 'Industrial') ? 'Eligible for 40% Accelerated Depreciation tax shield' : 'PM Surya Ghar Central DBT Subsidy'
  };
}
function parseSafeJsonArray(raw) {
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v : [];
  } catch (_) {
    return [];
  }
}
function parseSafeJsonObject(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  try {
    const v = JSON.parse(raw || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (_) {
    return {};
  }
}

/* ---- Finance, GST Billing, Payment Milestones & Vendor ITC Schema + Helpers ---- */
const FIN_INVOICES_DDL = `CREATE TABLE IF NOT EXISTS fin_invoices (
  id                 TEXT PRIMARY KEY,
  owner_id           TEXT NOT NULL,
  invoice_no         TEXT NOT NULL DEFAULT '',
  doc_type           TEXT NOT NULL DEFAULT 'Tax Invoice',
  status             TEXT NOT NULL DEFAULT 'Pending',
  issue_date         TEXT NOT NULL DEFAULT '',
  due_date           TEXT NOT NULL DEFAULT '',
  customer_name      TEXT NOT NULL DEFAULT '',
  company            TEXT NOT NULL DEFAULT '',
  customer_gstin     TEXT NOT NULL DEFAULT '',
  phone              TEXT NOT NULL DEFAULT '',
  email              TEXT NOT NULL DEFAULT '',
  billing_address    TEXT NOT NULL DEFAULT '',
  site_address       TEXT NOT NULL DEFAULT '',
  place_of_supply    TEXT NOT NULL DEFAULT '27 - Maharashtra',
  supply_type        TEXT NOT NULL DEFAULT 'INTRA',
  capacity_kw        REAL NOT NULL DEFAULT 0,
  gst_preset         TEXT NOT NULL DEFAULT 'solar_composite_8_9',
  items_json         TEXT NOT NULL DEFAULT '[]',
  milestones_json    TEXT NOT NULL DEFAULT '[]',
  subtotal           REAL NOT NULL DEFAULT 0,
  discount_total     REAL NOT NULL DEFAULT 0,
  taxable_value      REAL NOT NULL DEFAULT 0,
  cgst_total         REAL NOT NULL DEFAULT 0,
  sgst_total         REAL NOT NULL DEFAULT 0,
  igst_total         REAL NOT NULL DEFAULT 0,
  tax_total          REAL NOT NULL DEFAULT 0,
  round_off          REAL NOT NULL DEFAULT 0,
  grand_total        REAL NOT NULL DEFAULT 0,
  amount_paid        REAL NOT NULL DEFAULT 0,
  balance_due        REAL NOT NULL DEFAULT 0,
  linked_proposal_id TEXT NOT NULL DEFAULT '',
  linked_lead_id     TEXT NOT NULL DEFAULT '',
  linked_amc_id      TEXT NOT NULL DEFAULT '',
  notes              TEXT NOT NULL DEFAULT '',
  terms              TEXT NOT NULL DEFAULT '',
  created_by_name    TEXT NOT NULL DEFAULT '',
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
)`;
const FIN_PAYMENTS_DDL = `CREATE TABLE IF NOT EXISTS fin_payments (
  id               TEXT PRIMARY KEY,
  owner_id         TEXT NOT NULL,
  receipt_no       TEXT NOT NULL DEFAULT '',
  invoice_id       TEXT NOT NULL DEFAULT '',
  invoice_no       TEXT NOT NULL DEFAULT '',
  customer_name    TEXT NOT NULL DEFAULT '',
  payment_date     TEXT NOT NULL DEFAULT '',
  amount           REAL NOT NULL DEFAULT 0,
  mode             TEXT NOT NULL DEFAULT 'UPI',
  reference_utr    TEXT NOT NULL DEFAULT '',
  milestone_label  TEXT NOT NULL DEFAULT '',
  bank_account     TEXT NOT NULL DEFAULT '',
  notes            TEXT NOT NULL DEFAULT '',
  recorded_by_name TEXT NOT NULL DEFAULT '',
  created_at       TEXT NOT NULL
)`;
const FIN_EXPENSES_DDL = `CREATE TABLE IF NOT EXISTS fin_expenses (
  id             TEXT PRIMARY KEY,
  owner_id       TEXT NOT NULL,
  expense_code   TEXT NOT NULL DEFAULT '',
  expense_date   TEXT NOT NULL DEFAULT '',
  category       TEXT NOT NULL DEFAULT 'Solar Modules',
  vendor_name    TEXT NOT NULL DEFAULT '',
  vendor_gstin   TEXT NOT NULL DEFAULT '',
  bill_no        TEXT NOT NULL DEFAULT '',
  project_ref    TEXT NOT NULL DEFAULT '',
  taxable_amount REAL NOT NULL DEFAULT 0,
  gst_rate       REAL NOT NULL DEFAULT 18,
  itc_gst_amount REAL NOT NULL DEFAULT 0,
  total_amount   REAL NOT NULL DEFAULT 0,
  payment_mode   TEXT NOT NULL DEFAULT 'NEFT / RTGS',
  status         TEXT NOT NULL DEFAULT 'Paid',
  notes          TEXT NOT NULL DEFAULT '',
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
)`;
const finSchemaReadyDbs = new WeakSet();
async function ensureFinanceSchema(db) {
  if (finSchemaReadyDbs.has(db)) return;
  await ensureAppSettings(db);
  await run(db, FIN_INVOICES_DDL);
  await run(db, 'CREATE INDEX IF NOT EXISTS idx_fin_invoices_owner ON fin_invoices(owner_id)');
  await run(db, 'CREATE INDEX IF NOT EXISTS idx_fin_invoices_status ON fin_invoices(status)');
  await run(db, 'CREATE INDEX IF NOT EXISTS idx_fin_invoices_date ON fin_invoices(issue_date)');
  await run(db, FIN_PAYMENTS_DDL);
  await run(db, 'CREATE INDEX IF NOT EXISTS idx_fin_payments_invoice ON fin_payments(invoice_id)');
  await run(db, 'CREATE INDEX IF NOT EXISTS idx_fin_payments_date ON fin_payments(payment_date)');
  await run(db, FIN_EXPENSES_DDL);
  await run(db, 'CREATE INDEX IF NOT EXISTS idx_fin_expenses_date ON fin_expenses(expense_date)');
  finSchemaReadyDbs.add(db);
}
const FIN_DEFAULT_PROFILE = {
  companyName: 'KTM Energy Experts',
  tagline: 'Solar EPC · Design · Engineering · Procurement · Commissioning & O&M',
  gstin: '',
  pan: '',
  stateCode: '27 - Maharashtra',
  address: 'Pune, Maharashtra, India',
  phone: '+91 98220 00000',
  email: 'enquiry@ktmenergyexperts.com',
  website: 'www.ktmenergyexperts.com',
  bankName: '',
  accountName: 'KTM Energy Experts',
  accountNo: '',
  ifsc: '',
  branch: '',
  upiId: '',
  invoicePrefix: 'KTM/26-27',
  defaultTerms: '1. Goods once sold will not be taken back.\n2. Solar PV Modules & Inverters carry manufacturer warranty as per datasheet.\n3. Payment as per agreed Solar EPC milestones.\n4. Subject to Pune, Maharashtra jurisdiction.'
};
async function loadFinBillingProfile(db) {
  await ensureAppSettings(db);
  const row = await one(db, 'SELECT value FROM app_settings WHERE key = ?', 'fin_billing_profile_v1');
  if (row && row.value) {
    try {
      const p = JSON.parse(row.value);
      if (p && typeof p === 'object') return Object.assign({}, FIN_DEFAULT_PROFILE, p);
    } catch (_) {}
  }
  return Object.assign({}, FIN_DEFAULT_PROFILE);
}
function computeFinanceInvoiceMath(rawItems, supplyType) {
  const isInter = String(supplyType || 'INTRA').toUpperCase() === 'INTER';
  const items = (Array.isArray(rawItems) ? rawItems : []).slice(0, 40).map((it, idx) => {
    const qty = Math.max(0, Number(it && it.qty) || 0) || 1;
    const rate = Math.max(0, Number(it && it.rate) || 0);
    const discount = Math.max(0, Number(it && it.discount) || 0);
    const gross = +(qty * rate).toFixed(2);
    const taxableValue = +Math.max(0, gross - discount).toFixed(2);
    const gstRate = Math.max(0, Math.min(28, Number(it && it.gstRate !== undefined ? it.gstRate : 5)));
    const taxAmt = +((taxableValue * gstRate) / 100).toFixed(2);
    const cgst = isInter ? 0 : +(taxAmt / 2).toFixed(2);
    const sgst = isInter ? 0 : +(taxAmt - cgst).toFixed(2);
    const igst = isInter ? taxAmt : 0;
    const total = +(taxableValue + cgst + sgst + igst).toFixed(2);
    return {
      lineNo: idx + 1,
      description: String((it && it.description) || 'Solar PV Power System').trim().slice(0, 260),
      hsnSac: String((it && (it.hsnSac || it.hsn)) || '85414300').trim().slice(0, 24),
      hsn: String((it && (it.hsnSac || it.hsn)) || '85414300').trim().slice(0, 24),
      qty,
      unit: String((it && it.unit) || 'Set').trim().slice(0, 20),
      rate,
      discount,
      taxableValue,
      gstRate,
      cgst,
      sgst,
      igst,
      total
    };
  });
  const subtotal = +items.reduce((s, i) => s + i.qty * i.rate, 0).toFixed(2);
  const discountTotal = +items.reduce((s, i) => s + i.discount, 0).toFixed(2);
  const taxableValue = +items.reduce((s, i) => s + i.taxableValue, 0).toFixed(2);
  const cgstTotal = +items.reduce((s, i) => s + i.cgst, 0).toFixed(2);
  const sgstTotal = +items.reduce((s, i) => s + i.sgst, 0).toFixed(2);
  const igstTotal = +items.reduce((s, i) => s + i.igst, 0).toFixed(2);
  const taxTotal = +(cgstTotal + sgstTotal + igstTotal).toFixed(2);
  const exactTotal = +(taxableValue + taxTotal).toFixed(2);
  const grandTotal = Math.round(exactTotal);
  const roundOff = +(grandTotal - exactTotal).toFixed(2);
  return { items, subtotal, discountTotal, taxableValue, cgstTotal, sgstTotal, igstTotal, taxTotal, roundOff, grandTotal };
}
function normalizeFinMilestones(rawMilestones, grandTotal, amountPaid) {
  const list = Array.isArray(rawMilestones) && rawMilestones.length ? rawMilestones : [
    { stage: '1. Booking Advance', percent: 20 },
    { stage: '2. Solar Modules & Inverter Dispatch', percent: 50 },
    { stage: '3. Installation & MSEDCL Net-Metering', percent: 20 },
    { stage: '4. Commissioning & Handover', percent: 10 }
  ];
  let remPaid = Math.max(0, Number(amountPaid) || 0);
  return list.slice(0, 10).map((m) => {
    const pct = Math.max(0, Math.min(100, Number(m && m.percent) || 0));
    const amt = m && m.amount !== undefined && !pct ? Math.max(0, Number(m.amount) || 0) : Math.round((grandTotal * pct) / 100);
    const covered = Math.min(amt, remPaid);
    remPaid = Math.max(0, +(remPaid - covered).toFixed(2));
    const status = amt > 0 && covered >= amt - 0.5 ? 'Paid' : (covered > 0 ? 'Partial' : 'Pending');
    return {
      stage: String((m && m.stage) || 'Milestone').trim().slice(0, 90),
      percent: pct,
      amount: amt,
      paidAmount: +covered.toFixed(2),
      status,
      dueDate: String((m && m.dueDate) || '').trim().slice(0, 20)
    };
  });
}
function computeFinInvoiceStatus(docType, grandTotal, amountPaid, dueDate, requestedStatus) {
  if (requestedStatus === 'Cancelled') return 'Cancelled';
  if (requestedStatus === 'Draft') return 'Draft';
  if (docType === 'Proforma Invoice' && (!amountPaid || amountPaid <= 0)) return 'Proforma';
  if (grandTotal > 0 && amountPaid >= grandTotal - 0.5) return 'Paid';
  const today = new Date().toISOString().slice(0, 10);
  if (amountPaid > 0 && amountPaid < grandTotal) {
    return (dueDate && dueDate < today) ? 'Overdue' : 'Partially Paid';
  }
  if (dueDate && dueDate < today && grandTotal > 0) return 'Overdue';
  return 'Pending';
}
function publicFinInvoice(r) {
  if (!r) return null;
  const grandTotal = Number(r.grand_total) || 0;
  const amountPaid = Number(r.amount_paid) || 0;
  const balanceDue = Math.max(0, +(grandTotal - amountPaid).toFixed(2));
  const rawItems = typeof r.items_json === 'string' ? parseSafeJsonArray(r.items_json) : (Array.isArray(r.items) ? r.items : []);
  const rawMs = typeof r.milestones_json === 'string' ? parseSafeJsonArray(r.milestones_json) : (Array.isArray(r.milestones) ? r.milestones : []);
  const status = computeFinInvoiceStatus(r.doc_type, grandTotal, amountPaid, r.due_date, r.status);
  return {
    id: r.id,
    ownerId: r.owner_id || '',
    invoiceNo: r.invoice_no || '',
    docType: r.doc_type || 'Tax Invoice',
    status,
    issueDate: r.issue_date || '',
    dueDate: r.due_date || '',
    customerName: r.customer_name || '',
    company: r.company || '',
    customerGstin: r.customer_gstin || '',
    phone: r.phone || '',
    email: r.email || '',
    billingAddress: r.billing_address || '',
    siteAddress: r.site_address || '',
    placeOfSupply: r.place_of_supply || '27 - Maharashtra',
    supplyType: r.supply_type || 'INTRA',
    capacityKw: Number(r.capacity_kw) || 0,
    gstPreset: r.gst_preset || 'solar_composite_8_9',
    items: rawItems,
    milestones: normalizeFinMilestones(rawMs, grandTotal, amountPaid),
    subtotal: Number(r.subtotal) || 0,
    discountTotal: Number(r.discount_total) || 0,
    taxableValue: Number(r.taxable_value) || 0,
    cgstTotal: Number(r.cgst_total) || 0,
    sgstTotal: Number(r.sgst_total) || 0,
    igstTotal: Number(r.igst_total) || 0,
    taxTotal: Number(r.tax_total) || 0,
    roundOff: Number(r.round_off) || 0,
    grandTotal,
    amountPaid,
    balanceDue,
    linkedProposalId: r.linked_proposal_id || '',
    linkedLeadId: r.linked_lead_id || '',
    linkedAmcId: r.linked_amc_id || '',
    notes: r.notes || '',
    terms: r.terms || '',
    createdByName: r.created_by_name || '',
    createdAt: r.created_at || '',
    updatedAt: r.updated_at || ''
  };
}
function publicFinPayment(r) {
  if (!r) return null;
  return {
    id: r.id,
    ownerId: r.owner_id || '',
    receiptNo: r.receipt_no || '',
    invoiceId: r.invoice_id || '',
    invoiceNo: r.invoice_no || '',
    customerName: r.customer_name || '',
    paymentDate: r.payment_date || '',
    amount: Number(r.amount) || 0,
    mode: r.mode || 'UPI',
    referenceUtr: r.reference_utr || '',
    milestoneLabel: r.milestone_label || '',
    bankAccount: r.bank_account || '',
    notes: r.notes || '',
    recordedByName: r.recorded_by_name || '',
    createdAt: r.created_at || ''
  };
}
function publicFinExpense(r) {
  if (!r) return null;
  return {
    id: r.id,
    ownerId: r.owner_id || '',
    expenseCode: r.expense_code || '',
    expenseDate: r.expense_date || '',
    category: r.category || 'Solar Modules',
    vendorName: r.vendor_name || '',
    vendorGstin: r.vendor_gstin || '',
    billNo: r.bill_no || '',
    projectRef: r.project_ref || '',
    taxableAmount: Number(r.taxable_amount) || 0,
    gstRate: Number(r.gst_rate) || 0,
    itcGstAmount: Number(r.itc_gst_amount) || 0,
    totalAmount: Number(r.total_amount) || 0,
    paymentMode: r.payment_mode || 'NEFT / RTGS',
    status: r.status || 'Paid',
    notes: r.notes || '',
    createdAt: r.created_at || '',
    updatedAt: r.updated_at || ''
  };
}
async function nextFinDocNumberD1(db, prefix, tag, table, col) {
  const cntRow = await one(db, `SELECT COUNT(*) AS c FROM ${table}`);
  let n = (Number(cntRow && cntRow.c) || 0) + 1;
  while (n < 99999) {
    const code = `${prefix}/${tag}-${String(n).padStart(3, '0')}`;
    const clash = await one(db, `SELECT id FROM ${table} WHERE ${col} = ?`, code);
    if (!clash) return code;
    n += 1;
  }
  return `${prefix}/${tag}-${Date.now().toString().slice(-5)}`;
}
async function recalcInvoicePaymentsD1(db, invoiceId) {
  if (!invoiceId) return null;
  const inv = await one(db, 'SELECT * FROM fin_invoices WHERE id = ?', invoiceId);
  if (!inv) return null;
  const sumRow = await one(db, 'SELECT COALESCE(SUM(amount), 0) AS paid FROM fin_payments WHERE invoice_id = ?', invoiceId);
  const paid = Math.max(0, +(Number(sumRow && sumRow.paid) || 0).toFixed(2));
  const grand = Number(inv.grand_total) || 0;
  const bal = Math.max(0, +(grand - paid).toFixed(2));
  const nextStatus = computeFinInvoiceStatus(inv.doc_type, grand, paid, inv.due_date, inv.status === 'Cancelled' ? 'Cancelled' : '');
  const nextMs = normalizeFinMilestones(parseSafeJsonArray(inv.milestones_json), grand, paid);
  const stamp = nowISO();
  await run(
    db,
    'UPDATE fin_invoices SET amount_paid = ?, balance_due = ?, status = ?, milestones_json = ?, updated_at = ? WHERE id = ?',
    paid, bal, nextStatus, JSON.stringify(nextMs), stamp, invoiceId
  );
  return one(db, 'SELECT * FROM fin_invoices WHERE id = ?', invoiceId);
}
function publicCrmLead(r) {
  if (!r) return null;
  return {
    id: r.id,
    ownerId: r.owner_id || '',
    leadCode: r.lead_code || '',
    name: r.name || '',
    company: r.company || '',
    phone: r.phone || '',
    whatsapp: r.whatsapp || r.phone || '',
    email: r.email || '',
    city: r.city || '',
    address: r.address || '',
    source: r.source || 'Website',
    campaignId: r.campaign_id || '',
    category: r.category || 'Residential',
    capacityKw: Number(r.capacity_kw) || 0,
    monthlyBill: Number(r.monthly_bill) || 0,
    estimatedValue: Number(r.estimated_value) || 0,
    stage: CRM_STAGES.has(r.stage) ? r.stage : 'New',
    priority: CRM_PRIORITIES.has(r.priority) ? r.priority : 'Warm',
    assignedTo: r.assigned_to || '',
    assignedName: r.assigned_name || '',
    nextFollowupAt: r.next_followup_at || '',
    nextAction: r.next_action || '',
    linkedProposalId: r.linked_proposal_id || '',
    linkedAmcId: r.linked_amc_id || '',
    lostReason: r.lost_reason || '',
    survey: parseSafeJsonObject(r.survey_json),
    tags: parseSafeJsonArray(r.tags_json),
    timeline: parseSafeJsonArray(r.timeline_json),
    createdByName: r.created_by_name || '',
    createdAt: r.created_at || '',
    updatedAt: r.updated_at || ''
  };
}
function publicCrmCampaign(r) {
  if (!r) return null;
  return {
    id: r.id,
    ownerId: r.owner_id || '',
    name: r.name || '',
    channel: r.channel || 'Facebook Ads',
    status: CRM_CAMPAIGN_STATUSES.has(r.status) ? r.status : 'Active',
    objective: r.objective || 'Lead Generation',
    budget: Number(r.budget) || 0,
    spend: Number(r.spend) || 0,
    impressions: Number(r.impressions) || 0,
    clicks: Number(r.clicks) || 0,
    startDate: r.start_date || '',
    endDate: r.end_date || '',
    utmSource: r.utm_source || '',
    utmMedium: r.utm_medium || 'cpc',
    utmCampaign: r.utm_campaign || '',
    landingUrl: r.landing_url || '',
    notes: r.notes || '',
    ownerName: r.owner_name || '',
    createdAt: r.created_at || '',
    updatedAt: r.updated_at || ''
  };
}
function publicCrmAutomation(r) {
  if (!r) return null;
  return {
    id: r.id,
    name: r.name || '',
    triggerEvent: r.trigger_event || 'lead.created',
    conditionSource: r.condition_source || 'All',
    conditionCategory: r.condition_category || 'All',
    minBill: Number(r.min_bill) || 0,
    actionType: r.action_type || 'set_followup_hours',
    actionValue: r.action_value || '',
    actionOwnerId: r.action_assignee_id || '',
    actionOwnerName: r.action_assignee_name || '',
    enabled: Number(r.enabled) === 1,
    runsCount: Number(r.runs_count) || 0,
    lastRunAt: r.last_run_at || '',
    createdAt: r.created_at || '',
    updatedAt: r.updated_at || ''
  };
}
async function getOrCreateCrmIntakeKey(db, rotate = false) {
  await ensureAppSettings(db);
  if (!rotate) {
    const row = await one(db, 'SELECT value FROM app_settings WHERE key = ?', 'crm_intake_key_v1');
    if (row && row.value && String(row.value).length >= 16) return String(row.value);
  }
  const fresh = 'ktm_in_' + uid('').replace(/[^a-zA-Z0-9]/g, '') + uid('').replace(/[^a-zA-Z0-9]/g, '');
  await run(
    db,
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    'crm_intake_key_v1', fresh, nowISO()
  );
  return fresh;
}
async function loadCrmTargets(db) {
  await ensureAppSettings(db);
  const row = await one(db, 'SELECT value FROM app_settings WHERE key = ?', 'crm_sales_targets_v1');
  const defaults = { monthlyRevenueTarget: 2500000, monthlyKwTarget: 45, monthlyDealsTarget: 8, memberTargets: {} };
  if (!row || !row.value) return defaults;
  try {
    const parsed = JSON.parse(row.value);
    return {
      monthlyRevenueTarget: Math.max(0, Number(parsed.monthlyRevenueTarget) || defaults.monthlyRevenueTarget),
      monthlyKwTarget: Math.max(0, Number(parsed.monthlyKwTarget) || defaults.monthlyKwTarget),
      monthlyDealsTarget: Math.max(0, Number(parsed.monthlyDealsTarget) || defaults.monthlyDealsTarget),
      memberTargets: parsed.memberTargets && typeof parsed.memberTargets === 'object' ? parsed.memberTargets : {}
    };
  } catch (_) {
    return defaults;
  }
}
async function nextCrmLeadCode(db) {
  await ensureAppSettings(db);
  const row = await one(db, 'SELECT value FROM app_settings WHERE key = ?', 'crm_lead_seq_v1');
  let seq = Number(row && row.value) || 0;
  if (!seq) {
    const cnt = await one(db, 'SELECT COUNT(*) AS c FROM crm_leads');
    seq = Number(cnt && cnt.c) || 0;
  }
  seq += 1;
  await run(
    db,
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    'crm_lead_seq_v1', String(seq), nowISO()
  );
  return 'LD-' + String(seq).padStart(3, '0');
}
async function applyCrmAutomationsToLead(db, leadObj, eventName) {
  const rules = await all(db, 'SELECT * FROM crm_automations WHERE enabled = 1 AND trigger_event = ?', eventName);
  if (!rules || !rules.length) return leadObj;
  const stamp = nowISO();
  for (const rule of rules) {
    const srcCond = String(rule.condition_source || 'All').trim();
    if (srcCond && srcCond.toLowerCase() !== 'all') {
      const allowedSources = srcCond.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      const leadSrc = String(leadObj.source || '').trim().toLowerCase();
      const leadSrcNorm = leadSrc === 'instagram ads' ? 'instagram' : leadSrc;
      if (allowedSources.length && !allowedSources.includes(leadSrc) && !allowedSources.includes(leadSrcNorm)) continue;
    }
    const catCond = String(rule.condition_category || 'All').trim();
    if (catCond && catCond.toLowerCase() !== 'all') {
      if (String(leadObj.category || '').toLowerCase() !== catCond.toLowerCase()) continue;
    }
    const minBill = Number(rule.min_bill) || 0;
    if (minBill > 0 && (Number(leadObj.monthly_bill) || 0) < minBill) continue;
    if (eventName === 'lead.stage_changed' && rule.id === 'cauto_quoted_nudge' && leadObj.stage !== 'Quoted') continue;

    let fired = false;
    if (rule.action_type === 'assign_owner' && rule.action_assignee_id && !leadObj.assigned_to) {
      leadObj.assigned_to = rule.action_assignee_id;
      leadObj.assigned_name = rule.action_assignee_name || leadObj.assigned_name || '';
      fired = true;
    } else if (rule.action_type === 'set_followup_hours') {
      const hrs = Math.max(1, Number(rule.action_value) || 4);
      if (!leadObj.next_followup_at || eventName === 'lead.stage_changed') {
        leadObj.next_followup_at = new Date(Date.now() + hrs * 3600000).toISOString();
        if (!leadObj.next_action) leadObj.next_action = eventName === 'lead.stage_changed' ? 'Follow up on sent quotation' : 'Initial qualification call';
        fired = true;
      }
    } else if (rule.action_type === 'set_priority_hot' && leadObj.priority !== 'Hot') {
      leadObj.priority = 'Hot';
      fired = true;
    } else if (rule.action_type === 'add_timeline_note' && rule.action_value) {
      const tl = parseSafeJsonArray(leadObj.timeline_json);
      tl.unshift({ id: uid('tl'), type: 'automation', text: String(rule.action_value).slice(0, 300), byName: 'Automation', createdAt: stamp });
      leadObj.timeline_json = JSON.stringify(tl.slice(0, 120));
      fired = true;
    }
    if (fired) {
      const tl = parseSafeJsonArray(leadObj.timeline_json);
      tl.unshift({ id: uid('tl'), type: 'automation', text: 'Rule triggered: ' + (rule.name || rule.action_type), byName: 'Workflow Engine', createdAt: stamp });
      leadObj.timeline_json = JSON.stringify(tl.slice(0, 120));
      await run(db, 'UPDATE crm_automations SET runs_count = runs_count + 1, last_run_at = ?, updated_at = ? WHERE id = ?', stamp, stamp, rule.id);
    }
  }
  return leadObj;
}
function maskSecret(val) {
  const s = String(val || '').trim();
  if (!s) return '';
  if (s.length <= 6) return '••••••';
  return '••••••••' + s.slice(-4);
}
async function loadCrmChannelConfigs(db) {
  await ensureAppSettings(db);
  const row = await one(db, 'SELECT value FROM app_settings WHERE key = ?', 'crm_channel_configs_v1');
  let parsed = {};
  if (row && row.value) {
    try { parsed = JSON.parse(row.value) || {}; } catch (_) { parsed = {}; }
  }
  const defToken = (prefix) => prefix + '_' + uid('').replace(/[^a-zA-Z0-9]/g, '').slice(0, 14);
  let dirty = false;
  if (!parsed.meta || typeof parsed.meta !== 'object') {
    parsed.meta = { enabled: true, verifyToken: defToken('ktm_meta'), pageId: '', instagramHandle: '', pageAccessToken: '', lastWebhookAt: '', totalCaptured: 0 };
    dirty = true;
  } else if (!parsed.meta.verifyToken) { parsed.meta.verifyToken = defToken('ktm_meta'); dirty = true; }
  if (!parsed.googleAds || typeof parsed.googleAds !== 'object') {
    parsed.googleAds = { enabled: true, webhookKey: defToken('ktm_gads'), customerId: '', lastWebhookAt: '', totalCaptured: 0 };
    dirty = true;
  } else if (!parsed.googleAds.webhookKey) { parsed.googleAds.webhookKey = defToken('ktm_gads'); dirty = true; }
  if (!parsed.indiamart || typeof parsed.indiamart !== 'object') {
    parsed.indiamart = { enabled: false, crmKey: '', lastSyncAt: '', lastSyncCount: 0, lastError: '' };
    dirty = true;
  }
  if (!parsed.whatsapp || typeof parsed.whatsapp !== 'object') {
    parsed.whatsapp = { enabled: true, verifyToken: defToken('ktm_waba'), phoneNumberId: '', accessToken: '', businessPhone: '', lastWebhookAt: '' };
    dirty = true;
  } else if (!parsed.whatsapp.verifyToken) { parsed.whatsapp.verifyToken = defToken('ktm_waba'); dirty = true; }
  if (!parsed.justdial || typeof parsed.justdial !== 'object') {
    parsed.justdial = { enabled: true, lastWebhookAt: '', totalCaptured: 0 };
    dirty = true;
  }
  if (!parsed.website || typeof parsed.website !== 'object') {
    parsed.website = { enabled: true, allowedOrigins: '*', lastWebhookAt: '', totalCaptured: 0 };
    dirty = true;
  }
  if (!parsed.googleForms || typeof parsed.googleForms !== 'object') {
    parsed.googleForms = { enabled: true, sheetUrl: '', lastWebhookAt: '', totalCaptured: 0 };
    dirty = true;
  }
  if (!parsed.gmail || typeof parsed.gmail !== 'object') {
    parsed.gmail = { enabled: true, forwardingLabel: 'Solar Leads', lastWebhookAt: '', totalCaptured: 0 };
    dirty = true;
  }
  if (!parsed.outlook || typeof parsed.outlook !== 'object') {
    parsed.outlook = { enabled: true, mailboxHint: '', lastWebhookAt: '', totalCaptured: 0 };
    dirty = true;
  }
  if (!parsed.linkedin || typeof parsed.linkedin !== 'object') {
    parsed.linkedin = { enabled: true, companyPage: '', lastWebhookAt: '', totalCaptured: 0 };
    dirty = true;
  }
  if (!parsed.googleCalendar || typeof parsed.googleCalendar !== 'object') {
    parsed.googleCalendar = { enabled: true, calendarId: '' };
    dirty = true;
  }
  if (!parsed.outlookCalendar || typeof parsed.outlookCalendar !== 'object') {
    parsed.outlookCalendar = { enabled: true, calendarUrl: '' };
    dirty = true;
  }
  if (dirty) {
    await saveCrmChannelConfigs(db, parsed);
  }
  return parsed;
}
async function saveCrmChannelConfigs(db, cfg) {
  await ensureAppSettings(db);
  await run(
    db,
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    'crm_channel_configs_v1', JSON.stringify(cfg || {}), nowISO()
  );
  return cfg;
}
function publicCrmChannelConfigs(cfg, isAdminUser) {
  const c = cfg || {};
  return {
    indiamart: {
      enabled: !!(c.indiamart && c.indiamart.enabled),
      hasKey: !!(c.indiamart && c.indiamart.crmKey),
      maskedKey: c.indiamart && c.indiamart.crmKey ? maskSecret(c.indiamart.crmKey) : '',
      crmKeyMasked: c.indiamart && c.indiamart.crmKey ? maskSecret(c.indiamart.crmKey) : '',
      lastSyncAt: (c.indiamart && c.indiamart.lastSyncAt) || '',
      lastSyncCount: Number(c.indiamart && c.indiamart.lastSyncCount) || 0,
      lastError: (c.indiamart && c.indiamart.lastError) || ''
    },
    meta: {
      enabled: c.meta ? !!c.meta.enabled : true,
      verifyToken: isAdminUser ? ((c.meta && c.meta.verifyToken) || '') : '',
      pageId: (c.meta && c.meta.pageId) || '',
      instagramHandle: (c.meta && c.meta.instagramHandle) || '',
      hasAccessToken: !!(c.meta && c.meta.pageAccessToken),
      hasPageToken: !!(c.meta && c.meta.pageAccessToken),
      maskedAccessToken: c.meta && c.meta.pageAccessToken ? maskSecret(c.meta.pageAccessToken) : '',
      pageAccessTokenMasked: c.meta && c.meta.pageAccessToken ? maskSecret(c.meta.pageAccessToken) : '',
      lastWebhookAt: (c.meta && c.meta.lastWebhookAt) || '',
      totalCaptured: Number(c.meta && c.meta.totalCaptured) || 0
    },
    googleAds: {
      enabled: c.googleAds ? !!c.googleAds.enabled : true,
      webhookKey: isAdminUser ? ((c.googleAds && c.googleAds.webhookKey) || '') : '',
      customerId: (c.googleAds && c.googleAds.customerId) || '',
      lastWebhookAt: (c.googleAds && c.googleAds.lastWebhookAt) || '',
      totalCaptured: Number(c.googleAds && c.googleAds.totalCaptured) || 0
    },
    whatsapp: {
      enabled: c.whatsapp ? !!c.whatsapp.enabled : true,
      verifyToken: isAdminUser ? ((c.whatsapp && c.whatsapp.verifyToken) || '') : '',
      phoneNumberId: (c.whatsapp && c.whatsapp.phoneNumberId) || '',
      businessPhone: (c.whatsapp && c.whatsapp.businessPhone) || '',
      hasAccessToken: !!(c.whatsapp && c.whatsapp.accessToken),
      maskedAccessToken: c.whatsapp && c.whatsapp.accessToken ? maskSecret(c.whatsapp.accessToken) : '',
      accessTokenMasked: c.whatsapp && c.whatsapp.accessToken ? maskSecret(c.whatsapp.accessToken) : '',
      lastWebhookAt: (c.whatsapp && c.whatsapp.lastWebhookAt) || ''
    },
    justdial: {
      enabled: c.justdial ? !!c.justdial.enabled : true,
      lastWebhookAt: (c.justdial && c.justdial.lastWebhookAt) || '',
      totalCaptured: Number(c.justdial && c.justdial.totalCaptured) || 0
    },
    website: {
      enabled: c.website ? !!c.website.enabled : true,
      allowedOrigins: (c.website && c.website.allowedOrigins) || '*',
      lastWebhookAt: (c.website && c.website.lastWebhookAt) || '',
      totalCaptured: Number(c.website && c.website.totalCaptured) || 0
    },
    googleForms: {
      enabled: c.googleForms ? !!c.googleForms.enabled : true,
      sheetUrl: (c.googleForms && c.googleForms.sheetUrl) || '',
      lastWebhookAt: (c.googleForms && c.googleForms.lastWebhookAt) || '',
      totalCaptured: Number(c.googleForms && c.googleForms.totalCaptured) || 0
    },
    gmail: {
      enabled: c.gmail ? !!c.gmail.enabled : true,
      forwardingLabel: (c.gmail && c.gmail.forwardingLabel) || 'Solar Leads',
      lastWebhookAt: (c.gmail && c.gmail.lastWebhookAt) || '',
      totalCaptured: Number(c.gmail && c.gmail.totalCaptured) || 0
    },
    outlook: {
      enabled: c.outlook ? !!c.outlook.enabled : true,
      mailboxHint: (c.outlook && c.outlook.mailboxHint) || '',
      lastWebhookAt: (c.outlook && c.outlook.lastWebhookAt) || '',
      totalCaptured: Number(c.outlook && c.outlook.totalCaptured) || 0
    },
    linkedin: {
      enabled: c.linkedin ? !!c.linkedin.enabled : true,
      companyPage: (c.linkedin && c.linkedin.companyPage) || '',
      lastWebhookAt: (c.linkedin && c.linkedin.lastWebhookAt) || '',
      totalCaptured: Number(c.linkedin && c.linkedin.totalCaptured) || 0
    },
    googleCalendar: {
      enabled: c.googleCalendar ? !!c.googleCalendar.enabled : true,
      calendarId: (c.googleCalendar && c.googleCalendar.calendarId) || ''
    },
    outlookCalendar: {
      enabled: c.outlookCalendar ? !!c.outlookCalendar.enabled : true,
      calendarUrl: (c.outlookCalendar && c.outlookCalendar.calendarUrl) || ''
    }
  };
}
function resolveCrmPublicCorsOrigin(request, url, websiteCfg) {
  const reqOrigin = String(request.headers.get('Origin') || '').trim();
  const allowedRaw = String((websiteCfg && websiteCfg.allowedOrigins) || '*').trim() || '*';
  if (allowedRaw === '*') return { ok: true, headerOrigin: '*' };
  if (!reqOrigin || reqOrigin === url.origin) return { ok: true, headerOrigin: reqOrigin || url.origin };
  const list = allowedRaw.split(',').map((s) => s.trim().replace(/\/+$/, '').toLowerCase()).filter(Boolean);
  const normReq = reqOrigin.replace(/\/+$/, '').toLowerCase();
  if (list.includes('*') || list.includes(normReq)) return { ok: true, headerOrigin: reqOrigin };
  return { ok: false, headerOrigin: list[0] || url.origin };
}
async function notifyCrmLeadArrival(db, leadRow, titleText, bodyText) {
  try {
    const targetOwner = String((leadRow && (leadRow.assigned_to || leadRow.owner_id)) || '').trim();
    if (!targetOwner) return;
    await pushNotification(db, {
      owner_id: targetOwner,
      proposal_id: (leadRow && leadRow.linked_proposal_id) || null,
      kind: 'lead_alert',
      title: String(titleText || 'New Solar Enquiry').slice(0, 180),
      body: String(bodyText || '').slice(0, 280)
    });
    await touchSyncState(db, 'notifications');
  } catch (_) {}
}
async function insertInboundCrmLead(db, item) {
  await ensureCrmSchema(db);
  const extTag = item.extTag ? String(item.extTag).trim().slice(0, 100) : '';
  if (extTag) {
    const dup = await one(db, "SELECT * FROM crm_leads WHERE tags_json LIKE ? LIMIT 1", '%' + extTag.replace(/[\\%_]/g, '') + '%');
    if (dup) return { duplicate: true, lead: publicCrmLead(dup) };
  }
  const stamp = nowISO();
  const kw = Math.max(0, Number(item.capacityKw) || 0);
  const bill = Math.max(0, Number(item.monthlyBill) || 0);
  const val = Math.max(0, Number(item.estimatedValue) || estimateSolarDealValue(kw, bill));
  const source = String(item.source || 'Webhook').trim().slice(0, 60) || 'Webhook';
  const mobile10 = normalizeIndianMobile10(item.phone || item.whatsapp);

  /* 10-digit Indian mobile deduplication: merge repeat enquiries into open lead instead of creating duplicates */
  if (mobile10 && item.dedupePhone !== false) {
    const openMatch = (await findCrmLeadsByMobile(db, mobile10, { skipLost: true }))[0] || null;
    if (openMatch) {
      const mergedKw = Math.max(Number(openMatch.capacity_kw) || 0, kw);
      const mergedBill = Math.max(Number(openMatch.monthly_bill) || 0, bill);
      const mergedVal = Math.max(Number(openMatch.estimated_value) || 0, val, estimateSolarDealValue(mergedKw, mergedBill));
      const mergedPriority = (mergedBill >= 8000 || mergedKw >= 10 || openMatch.priority === 'Hot') ? 'Hot' : (openMatch.priority || 'Warm');
      const existingTags = parseSafeJsonArray(openMatch.tags_json);
      if (!existingTags.includes(source)) existingTags.push(source);
      if (extTag && !existingTags.includes(extTag)) existingTags.push(extTag);
      const existingSurvey = parseSafeJsonObject(openMatch.survey_json);
      const mergedSurvey = item.survey && typeof item.survey === 'object' ? { ...existingSurvey, ...item.survey } : existingSurvey;
      const tl = parseSafeJsonArray(openMatch.timeline_json);
      tl.unshift({
        id: uid('tl'),
        type: 'intake',
        text: 'Repeat enquiry merged via ' + source + (item.message ? ': ' + String(item.message).slice(0, 220) : ''),
        byName: source + ' Dedupe',
        createdAt: stamp
      });
      await run(
        db,
        `UPDATE crm_leads SET
          company = ?, email = ?, city = ?, address = ?, capacity_kw = ?, monthly_bill = ?, estimated_value = ?,
          priority = ?, survey_json = ?, tags_json = ?, timeline_json = ?, updated_at = ?
         WHERE id = ?`,
        openMatch.company || String(item.company || '').trim().slice(0, 140),
        openMatch.email || String(item.email || '').trim().slice(0, 140),
        openMatch.city || String(item.city || '').trim().slice(0, 80),
        openMatch.address || String(item.address || '').trim().slice(0, 240),
        mergedKw, mergedBill, mergedVal, mergedPriority,
        JSON.stringify(mergedSurvey),
        JSON.stringify(existingTags.slice(0, 16)),
        JSON.stringify(tl.slice(0, 120)),
        stamp, openMatch.id
      );
      const refreshed = await one(db, 'SELECT * FROM crm_leads WHERE id = ?', openMatch.id);
      await notifyCrmLeadArrival(
        db,
        refreshed,
        'Repeat Enquiry Merged (' + refreshed.lead_code + '): ' + refreshed.name,
        source + (refreshed.city ? ' · ' + refreshed.city : '') + (mergedKw ? ' · ' + mergedKw + ' kWp' : '')
      );
      await touchSyncState(db, 'crm');
      return { duplicate: true, merged: true, lead: publicCrmLead(refreshed) };
    }
  }

  const ownerRow = await one(db, "SELECT id, name FROM users WHERE LOWER(role) IN ('owner', 'admin') OR is_admin = 1 ORDER BY created_at ASC LIMIT 1");
  const leadCode = await nextCrmLeadCode(db);
  const tags = [source];
  if (extTag) tags.push(extTag);
  const surveyObj = item.survey && typeof item.survey === 'object' ? parseSafeJsonObject(item.survey) : {};
  let row = {
    id: uid('ld'),
    owner_id: item.ownerId || (ownerRow ? ownerRow.id : null),
    lead_code: leadCode,
    name: String(item.name || ('Enquiry ' + leadCode)).trim().slice(0, 140),
    company: String(item.company || '').trim().slice(0, 140),
    phone: String(item.phone || '').trim().slice(0, 40),
    whatsapp: String(item.whatsapp || item.phone || '').trim().slice(0, 40),
    email: String(item.email || '').trim().slice(0, 140),
    city: String(item.city || '').trim().slice(0, 80),
    address: String(item.address || '').trim().slice(0, 240),
    source,
    campaign_id: String(item.campaignId || '').trim().slice(0, 80),
    category: String(item.category || 'Residential').trim().slice(0, 50) || 'Residential',
    capacity_kw: kw,
    monthly_bill: bill,
    estimated_value: val,
    stage: CRM_STAGES.has(item.stage) ? item.stage : 'New',
    priority: bill >= 8000 || kw >= 10 ? 'Hot' : 'Warm',
    assigned_to: item.assignedTo || (ownerRow ? ownerRow.id : ''),
    assigned_name: item.assignedName || (ownerRow ? (ownerRow.name || '') : ''),
    next_followup_at: '',
    next_action: String(item.message || ('Respond to incoming ' + source + ' enquiry')).trim().slice(0, 200),
    linked_proposal_id: String(item.linkedProposalId || '').trim().slice(0, 80),
    linked_amc_id: '',
    lost_reason: '',
    survey_json: JSON.stringify(surveyObj),
    tags_json: JSON.stringify(tags),
    timeline_json: JSON.stringify([{
      id: uid('tl'),
      type: 'intake',
      text: 'Captured via ' + source + (item.message ? ': ' + String(item.message).slice(0, 240) : ''),
      byName: source + ' Connector',
      createdAt: stamp
    }]),
    created_by_name: source + ' API',
    created_at: stamp,
    updated_at: stamp
  };
  row = await applyCrmAutomationsToLead(db, row, 'lead.created');
  await run(
    db,
    `INSERT INTO crm_leads (
      id, owner_id, lead_code, name, company, phone, whatsapp, email, city, address,
      source, campaign_id, category, capacity_kw, monthly_bill, estimated_value,
      stage, priority, assigned_to, assigned_name, next_followup_at, next_action,
      linked_proposal_id, linked_amc_id, lost_reason, survey_json, tags_json, timeline_json,
      created_by_name, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.id, row.owner_id, row.lead_code, row.name, row.company, row.phone, row.whatsapp, row.email, row.city, row.address,
    row.source, row.campaign_id, row.category, row.capacity_kw, row.monthly_bill, row.estimated_value,
    row.stage, row.priority, row.assigned_to, row.assigned_name, row.next_followup_at, row.next_action,
    row.linked_proposal_id, row.linked_amc_id, row.lost_reason, row.survey_json, row.tags_json, row.timeline_json,
    row.created_by_name, row.created_at, row.updated_at
  );
  await notifyCrmLeadArrival(
    db,
    row,
    'New Solar Enquiry (' + row.lead_code + '): ' + row.name,
    row.source + (row.city ? ' · ' + row.city : '') + (row.capacity_kw ? ' · ' + row.capacity_kw + ' kWp' : '')
  );
  await touchSyncState(db, 'crm');
  return { duplicate: false, lead: publicCrmLead(row) };
}
async function syncPortalEventToCrm(db, proposalId, eventType, meta) {
  if (!proposalId || (eventType !== 'survey_requested' && eventType !== 'interest_recorded')) return;
  try {
    await ensureCrmSchema(db);
    const prop = await one(db, 'SELECT * FROM proposals WHERE id = ?', proposalId);
    if (!prop) return;
    let form = {};
    try { form = JSON.parse(prop.form_json || '{}') || {}; } catch (_) {}
    const custPhone = String(form.custPhone || form.phone || '').trim();
    const mobile10 = normalizeIndianMobile10(custPhone);
    let lead = await one(db, 'SELECT * FROM crm_leads WHERE linked_proposal_id = ? LIMIT 1', proposalId);
    if (!lead && mobile10) {
      lead = (await findCrmLeadsByMobile(db, mobile10, { skipLost: true }))[0] || null;
    }
    const stamp = nowISO();
    const dueSoon = new Date(Date.now() + 2 * 3600000).toISOString();
    const labelText = eventType === 'survey_requested'
      ? 'Customer clicked "Request Rooftop Site Survey" on shared Proposal Portal' + (prop.ref ? ' (' + prop.ref + ')' : '')
      : 'Customer recorded strong buying interest on shared Proposal Portal' + (prop.ref ? ' (' + prop.ref + ')' : '');
    if (lead) {
      const tl = parseSafeJsonArray(lead.timeline_json);
      tl.unshift({ id: uid('tl'), type: 'portal', text: labelText, byName: 'Customer Portal', createdAt: stamp });
      const nextStage = (eventType === 'survey_requested' && (lead.stage === 'New' || lead.stage === 'Contacted')) ? 'Site Survey' : lead.stage;
      const nextAction = eventType === 'survey_requested' ? 'Schedule rooftop site survey visit (requested via Portal)' : (lead.next_action || 'Follow up on Proposal Portal interest');
      await run(
        db,
        `UPDATE crm_leads SET stage = ?, priority = 'Hot', linked_proposal_id = ?, next_followup_at = ?, next_action = ?, timeline_json = ?, updated_at = ? WHERE id = ?`,
        nextStage, proposalId, dueSoon, nextAction, JSON.stringify(tl.slice(0, 120)), stamp, lead.id
      );
      await touchSyncState(db, 'crm');
    } else {
      await insertInboundCrmLead(db, {
        ownerId: prop.owner_id,
        assignedTo: prop.owner_id,
        name: String(prop.customer_name || form.custName || prop.title || 'Portal Customer').trim(),
        company: String(form.companyName || '').trim(),
        phone: custPhone,
        email: String(form.custEmail || '').trim(),
        city: String(form.custAddress || form.city || '').trim(),
        source: 'Proposal Portal',
        stage: eventType === 'survey_requested' ? 'Site Survey' : 'Quoted',
        capacityKw: Number(prop.capacity || form.capacity || 0) || 0,
        estimatedValue: proposalQuotedValue(prop),
        linkedProposalId: proposalId,
        message: labelText,
        dedupePhone: true
      });
    }
  } catch (_) {}
}
async function syncProposalStatusToCrm(db, propRow, actorUser) {
  if (!propRow || !propRow.id) return;
  try {
    await ensureCrmSchema(db);
    const linked = await one(db, 'SELECT * FROM crm_leads WHERE linked_proposal_id = ? LIMIT 1', propRow.id);
    if (!linked) return;
    const pStatus = String(propRow.status || '').toLowerCase();
    let targetStage = linked.stage;
    if (pStatus === 'accepted') targetStage = 'Won';
    else if (pStatus === 'rejected' || pStatus === 'expired') targetStage = 'Lost';
    else if (pStatus === 'archived' && linked.stage !== 'Won') targetStage = 'Lost';
    else if (pStatus === 'negotiation') targetStage = 'Negotiation';
    else if ((pStatus === 'sent' || pStatus === 'viewed') && ['New', 'Contacted', 'Site Survey', 'Won', 'Lost'].includes(linked.stage)) targetStage = 'Quoted';
    else if (pStatus === 'ready' && ['New', 'Contacted', 'Site Survey'].includes(linked.stage)) targetStage = 'Quoted';
    else if ((pStatus === 'draft' || pStatus === 'internal_review') && ['Won', 'Lost'].includes(linked.stage)) targetStage = 'Quoted';

    const quotedVal = Number(proposalQuotedValue(propRow)) || 0;
    const nextVal = quotedVal > 0 ? quotedVal : (Number(linked.estimated_value) || 0);
    const nextKw = parseFloat(String(propRow.capacity || '').replace(/[^0-9.]/g, '')) || Number(linked.capacity_kw) || 0;
    const stamp = nowISO();
    const tl = parseSafeJsonArray(linked.timeline_json);
    if (targetStage !== linked.stage) {
      tl.unshift({
        id: uid('tl'),
        type: 'proposal_sync',
        text: 'Quotation ' + (propRow.ref || propRow.title || '') + ' marked ' + pStatus + ' — Pipeline synced to ' + targetStage,
        byName: (actorUser && (actorUser.name || actorUser.email)) || 'Proposal Studio',
        createdAt: stamp
      });
    }
    await run(
      db,
      'UPDATE crm_leads SET stage = ?, estimated_value = ?, capacity_kw = ?, timeline_json = ?, updated_at = ? WHERE id = ?',
      targetStage, nextVal, nextKw, JSON.stringify(tl.slice(0, 120)), stamp, linked.id
    );
    await touchSyncState(db, 'crm');
  } catch (_) {}
}

/* ---------- Transactional Staff Emails ---------- */
function mailCardWrapper(origin, title, innerLines) {
  const logoUrl = origin ? origin.replace(/\/+$/, '') + LOGO_PATH : '';
  const logo = logoUrl
    ? '<img src="' + mailEsc(logoUrl) + '" width="150" alt="KTM Energy Experts" style="display:block;border:0;height:auto;width:150px;max-width:100%">'
    : '';
  return [
    '<!doctype html><html lang="en"><body style="margin:0;padding:0;background:#f4f6f9;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#17304a">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6f9;padding:24px 12px"><tr><td align="center">',
    '<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden">',
    '<tr><td style="padding:24px 30px 16px;border-bottom:1px solid #eef2f7">' + logo + '</td></tr>',
    '<tr><td style="padding:24px 30px 10px">',
    '<h1 style="margin:0 0 14px;font-size:20px;line-height:1.35;font-weight:700;color:#17304a">' + mailEsc(title) + '</h1>',
    ...innerLines,
    '</td></tr>',
    '<tr><td style="padding:16px 30px 24px;border-top:1px solid #eef2f7">',
    '<p style="margin:0;font-size:12px;line-height:1.6;color:#8494a8">KTM Studio · KTM Energy Experts<br>Automated account notice.</p>',
    '</td></tr></table></td></tr></table></body></html>'
  ].join('\n');
}
async function sendWelcomeEmail(env, toEmail, toName, tempPassword, role, origin) {
  const pass = String(env.SMTP_PASSWORD || '').replace(/\s+/g, '');
  if (!pass || !toEmail) return;
  try {
    const appLink = origin ? origin.replace(/\/+$/, '') + '/' : '';
    const subject = 'KTM Studio - your account is ready';
    const html = mailCardWrapper(origin, 'Welcome to KTM Studio', [
      '<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#3c4a5e">Hello ' + mailEsc(Array.from(String(toName || '')).slice(0, 80).join('')) + ',</p>',
      '<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#3c4a5e">Your administrator has created your Quotation Studio workspace account.</p>',
      '<div style="background:#f4f6f9;border:1px solid #d9e2ec;border-radius:10px;padding:16px;margin:0 0 16px">',
      '<p style="margin:0 0 8px;font-size:13px"><strong>Email:</strong> ' + mailEsc(toEmail) + '</p>',
      '<p style="margin:0 0 8px;font-size:13px"><strong>Temporary Password:</strong> <code style="background:#e6edf5;padding:2px 6px;border-radius:4px">' + mailEsc(tempPassword) + '</code></p>',
      '<p style="margin:0;font-size:13px"><strong>Role:</strong> ' + mailEsc(role) + '</p>',
      '</div>',
      appLink ? '<p style="margin:0 0 12px;font-size:14px"><a href="' + mailEsc(appLink) + '" style="color:#d96c14;font-weight:600">Sign in to KTM Studio</a></p>' : '',
      '<p style="margin:0 0 8px;font-size:13px;color:#5a6b80">Please change your password after signing in via Settings &rarr; Security.</p>'
    ]);
    await smtpSend(env, toEmail, subject, html, origin);
  } catch (_) {}
}
async function sendAdminResetEmail(env, toEmail, toName, tempPassword, origin, mailOff) {
  const pass = String(env.SMTP_PASSWORD || '').replace(/\s+/g, '');
  if (!pass || !toEmail || Number(mailOff || 0) === 1) return;
  try {
    const appLink = origin ? origin.replace(/\/+$/, '') + '/' : '';
    const subject = 'KTM Studio - your password was reset by an administrator';
    const html = mailCardWrapper(origin, 'Password Reset', [
      '<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#3c4a5e">Hello ' + mailEsc(Array.from(String(toName || '')).slice(0, 80).join('')) + ',</p>',
      '<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#3c4a5e">An administrator set a temporary password for your Quotation Studio account and signed out older sessions.</p>',
      '<div style="background:#f4f6f9;border:1px solid #d9e2ec;border-radius:10px;padding:16px;margin:0 0 16px">',
      '<p style="margin:0 0 8px;font-size:13px"><strong>Email:</strong> ' + mailEsc(toEmail) + '</p>',
      '<p style="margin:0;font-size:13px"><strong>Temporary Password:</strong> <code style="background:#e6edf5;padding:2px 6px;border-radius:4px">' + mailEsc(tempPassword) + '</code></p>',
      '</div>',
      appLink ? '<p style="margin:0 0 12px;font-size:14px"><a href="' + mailEsc(appLink) + '" style="color:#d96c14;font-weight:600">Sign in and choose a new password</a></p>' : ''
    ]);
    await smtpSend(env, toEmail, subject, html, origin);
  } catch (_) {}
}
async function sendAccessDecisionEmail(env, toEmail, toName, permLabel, decision, note, origin, mailOff) {
  const pass = String(env.SMTP_PASSWORD || '').replace(/\s+/g, '');
  if (!pass || !toEmail || Number(mailOff || 0) === 1) return;
  try {
    const approved = decision === 'approved';
    const subject = 'KTM Studio - access request ' + (approved ? 'approved' : 'updated');
    const html = mailCardWrapper(origin, approved ? 'Access Approved' : 'Access Request Updated', [
      '<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#3c4a5e">Hello ' + mailEsc(Array.from(String(toName || '')).slice(0, 80).join('')) + ',</p>',
      '<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#3c4a5e">Your request for <strong>' + mailEsc(permLabel) + '</strong> was <strong>' + mailEsc(approved ? 'approved' : 'declined') + '</strong>.</p>',
      note ? '<p style="margin:0 0 12px;font-size:14px;line-height:1.5;background:#f4f6f9;padding:12px;border-radius:8px;color:#3c4a5e"><strong>Note:</strong> ' + mailEsc(note) + '</p>' : '',
      '<p style="margin:0;font-size:13px;color:#5a6b80">Open Quotation Studio to review your updated permissions under Settings &rarr; Profile.</p>'
    ]);
    await smtpSend(env, toEmail, subject, html, origin);
  } catch (_) {}
}
function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...headers
    }
  });
}
/* Catalogue sync failures. Only the owner / elevated admin can reach these
   routes, and "retry" with no reason left them guessing, so the reply names
   the cause. `detail` is this module's own wording (or the runtime's error
   text), never a credential: tokens and keys are not part of any message. */
function catalogueSyncFailure(e, fallbackMessage, fallbackCode) {
  const code = e && e.code ? String(e.code) : '';
  const detail = String(e && e.message ? e.message : e || '').replace(/\s+/g, ' ').slice(0, 240);
  if (code === 'NOT_CONFIGURED') return json({ error: 'The Excel catalogue connection is not configured.', code }, 503);
  if (code === 'CATALOGUE_BROWSER_SYNC_UNSUPPORTED') return json({ error: 'Browser-side sync is not available for this workbook connection.', code, detail }, 501);
  if (code === 'INVALID_CATALOGUE_PAYLOAD') return json({ error: detail, code }, 400);
  if (code === 'CATALOGUE_SOURCE_CHANGED') return json({ error: detail, code }, 409);
  if (e && (e.status === 400 || e.status === 413)) return json({ error: detail || 'Invalid request body.', code: 'INVALID_CATALOGUE_PAYLOAD' }, e.status);
  return json({ error: fallbackMessage, code: fallbackCode, detail }, 502);
}
function withNoStore(res) {
  if (!res || !res.headers) return res;
  const h = new Headers(res.headers);
  if (!h.has('Cache-Control')) h.set('Cache-Control', 'no-store');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}
function text(body, status = 200, headers = {}) {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      ...headers
    }
  });
}
const MAX_JSON_BYTES = 8 * 1024 * 1024; /* same bound as the local server */
async function readBody(request) {
  const declared = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(declared) && declared > MAX_JSON_BYTES) {
    const e = new Error('Body too large');
    e.status = 413;
    throw e;
  }
  const t = await request.text();
  if (t.length > MAX_JSON_BYTES) {
    const e = new Error('Body too large');
    e.status = 413;
    throw e;
  }
  if (!t) return {};
  try { return JSON.parse(t); }
  catch (_) {
    const e = new Error('Invalid JSON');
    e.status = 400;
    throw e;
  }
}

/* CSRF: session cookies are SameSite=None so preview iframes keep working,
   which means browsers will send them on cross-site requests too. A state-
   changing /api call that carries a foreign Origin/Referer is a forged
   cross-site request and must be rejected. Absent or unparseable values come
   from non-browser clients (curl, scripts, tests) and are allowed through;
   real browsers always send a valid Origin on cross-site POST/PUT/DELETE.
   OAuth callbacks are exempt: Apple POSTs from appleid.apple.com and that
   flow has its own state/binding verification. */
function allowedAppHost(env) {
  try { return new URL(env && env.APP_URL).host.toLowerCase(); }
  catch (_) { return ''; }
}
function crossSiteBlocked(request, url, env) {
  const claimed = String(
    request.headers.get('Origin') || request.headers.get('Referer') || ''
  ).trim();
  if (!claimed) return false;
  try {
    const host = new URL(claimed).host.toLowerCase();
    return host !== url.host.toLowerCase() && host !== allowedAppHost(env);
  } catch (_) {
    return false;
  }
}

/* Customer portal event metadata is untrusted bearer-token input. Strict
   allowlist + per-field caps so a shared link cannot bloat the database or
   smuggle payloads into notification emails. Keys mirror what portal.js
   actually sends (format/stage/wants/loc) plus note/section fields. */
function sanitizePortalMeta(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return {};
  const out = {};
  if (typeof meta.note === 'string' && meta.note) {
    out.note = meta.note.slice(0, 500);
  }
  for (const key of ['sectionId', 'choice', 'label', 'format', 'stage', 'wants', 'loc']) {
    if (typeof meta[key] === 'string' && meta[key]) {
      out[key] = meta[key].slice(0, 120);
    }
  }
  for (const key of ['index', 'progress', 'sectionIndex']) {
    if (typeof meta[key] === 'number' && Number.isFinite(meta[key])) {
      out[key] = meta[key];
    }
  }
  return out;
}

const PROPOSAL_STATUSES = new Set([
  'draft', 'internal_review', 'ready', 'sent', 'viewed',
  'negotiation', 'accepted', 'rejected', 'expired', 'archived'
]);
function proposalStatusError(status) {
  if (status == null || status === '') return null;
  return PROPOSAL_STATUSES.has(status) ? null : 'Unknown proposal status';
}
function parseCookies(request) {
  const out = {};
  const raw = request.headers.get('Cookie') || '';
  raw.split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i < 0) return;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) {
      try { out[k] = decodeURIComponent(v); }
      catch (_) { out[k] = v; }
    }
  });
  return out;
}
function sessionTokenFrom(request) {
  const auth = String(request.headers.get('Authorization') || '');
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (m && m[1]) return m[1].trim();
  const hdr = String(request.headers.get('X-QS-Session') || '').trim();
  if (hdr) return hdr;
  const cookies = parseCookies(request);
  return cookies[COOKIE] || cookies.qs_client || null;
}
function sessionCookie(token, maxAgeSec, request) {
  const url = new URL(request.url);
  const isHttps = url.protocol === 'https:' && !isPlainHttpRequest(request, url);
  const parts = [
    COOKIE + '=' + encodeURIComponent(token || ''),
    'Path=/',
    'HttpOnly',
    'SameSite=' + (isHttps ? 'None' : 'Lax')
  ];
  /* maxAgeSec === null means "session cookie": no Max-Age, so the browser
     discards it when it closes. That is what makes "Remember me" being OFF
     mean anything. 0 is still emitted — logout relies on it to clear. */
  if (maxAgeSec !== null && maxAgeSec !== undefined) parts.push('Max-Age=' + String(maxAgeSec));
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}
function authHeaders(token, request, remember) {
  /* remember === true → 30-day cookie. Anything else → a session cookie (no
     Max-Age) that the browser discards when it closes. */
  return {
    'Set-Cookie': sessionCookie(token, remember ? SESSION_DAYS * 86400 : null, request)
  };
}

function hashPassword(password, salt) {
  const s = salt || randomBytes(16).toString('hex');
  const hash = scryptSync(String(password), s, 32, SCRYPT).toString('hex');
  return 'scrypt$' + s + '$' + hash;
}
function verifyPassword(password, stored) {
  const raw = String(stored || '');
  let salt, hash;
  if (raw.startsWith('scrypt$')) {
    const parts = raw.split('$');
    salt = parts[1]; hash = parts[2];
  } else {
    const parts = raw.split(':');
    salt = parts[0]; hash = parts[1];
  }
  if (!salt || !hash) return false;
  let next;
  try {
    next = scryptSync(String(password), salt, 32, SCRYPT).toString('hex');
  } catch (_) {
    try { next = scryptSync(String(password), salt, 32).toString('hex'); }
    catch (e2) { return false; }
  }
  try {
    return timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(next, 'hex'));
  } catch (_) {
    return false;
  }
}
function passwordPolicyError(password) {
  const p = String(password || '');
  if (p.length < 8) return 'Password must be at least 8 characters.';
  if (p.length > 128) return 'Password must be at most 128 characters.';
  if (/\s/.test(p)) return 'Password cannot contain spaces.';
  /* Mixed characters (owner request, 2026-10-10): at least TWO of lowercase /
     uppercase / digits / symbols. Two, not three — the policy applies only to
     passwords being SET (sign-up and change-password), never to sign-in, so no
     existing account can be locked out by it. */
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(p)).length;
  if (classes < 2) return 'Password must mix at least two of: lowercase, uppercase, digits, symbols.';
  return null;
}

/* ---- Role system (professional, all roles) ----
   Roles: admin > owner > manager > sales = production = site_engineer > viewer
   Plus 'custom' for typed titles.
   System Admin is designated by ADMIN_EMAIL (permanent); additional Admins can
   be assigned after passing the dedicated role authorization password. */
function parseSignupRole(raw) {
  const typed = String(raw || '').trim().replace(/\s+/g, ' ');
  if (!typed) return { error: 'Select a role.' };
  if (typed.length > 60) return { error: 'Role must be at most 60 characters.' };
  const key = typed.toLowerCase().replace(/\s+/g, '_');
  if (key === 'admin') return { role: 'admin', roleCustom: null, roleLabel: 'Admin' };
  if (key === 'owner') return { role: 'owner', roleCustom: null, roleLabel: 'Owner' };
  if (key === 'manager') return { role: 'manager', roleCustom: null, roleLabel: 'Manager' };
  if (key === 'editor' || key === 'sales') return { role: 'sales', roleCustom: null, roleLabel: 'Editor' };
  if (key === 'production') return { role: 'production', roleCustom: null, roleLabel: 'Editor' };
  if (key === 'site_engineer' || key === 'site engineer') return { role: 'site_engineer', roleCustom: null, roleLabel: 'Editor' };
  if (key === 'viewer') return { role: 'viewer', roleCustom: null, roleLabel: 'Viewer' };
  return { role: 'custom', roleCustom: typed, roleLabel: typed };
}
/* Role configuration diagnostics — reports malformed ADMIN_EMAIL.
   Never returns an email address: this route is public. */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function rolesIssues(env) {
  const issues = [];
  const a = adminEmail(env);
  if (!a) issues.push('ADMIN_EMAIL is not set — no account will have admin privileges');
  else if (!EMAIL_SHAPE.test(a)) issues.push('ADMIN_EMAIL is set but is not a valid email address, so no account can be admin');
  return issues;
}
/* Typed title for custom roles. Power is decided by the role field, never
   by this string. */
function parseRoleTitle(raw) {
  const typed = String(raw || '').trim().replace(/\s+/g, ' ');
  if (!typed) return { error: 'Enter a title (for example Project lead).' };
  if (typed.length > 60) return { error: 'Role must be at most 60 characters.' };
  return { role: 'custom', roleCustom: typed, roleLabel: typed };
}
function roleDisplay(u) {
  if (!u) return '';
  const r = String(u.role || '').toLowerCase();
  if (r === 'admin') return 'Admin';
  if (r === 'owner') return 'Owner';
  if (r === 'manager') return 'Manager';
  if (r === 'sales' || r === 'editor' || r === 'production' || r === 'site_engineer') return 'Editor';
  if (r === 'viewer') return 'Viewer';
  if (u.role_custom) return String(u.role_custom);
  return u.role || '';
}
function publicUser(u, env, arsRules) {
  const resolved = resolveArsPermissions(u, arsRules || null, env);
  const role = resolved.role;
  const isBoss = roleRank(role) >= roleRank('owner') || isAdminEmail(u, env);
  const sees = isBoss || !!resolved.effective.allProposals;
  const explicitFull = isBoss || Number((u && u.full_access) || 0) === 1 || (!!resolved.effective.allProposals && resolved.sources.allProposals !== 'role');
  const canTeam = isBoss || !!resolved.effective.teamAccess;
  const photoAt = Number((u && u.photo_at) || 0);
  const hasPhoto = Boolean(u && u.photo);
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    roleCustom: u.role_custom || null,
    roleLabel: roleDisplay(u),
    department: resolved.department || '',
    /* Capability flags + ARS effective capabilities. */
    isAdmin: role === 'admin',
    isSystemAdmin: isAdminEmail(u, env),
    fullAccess: explicitFull,
    canWrite: !!resolved.effective.quotationsWrite,
    canManageTeam: canTeam,
    canManagePower: isBoss,
    canManageArs: canTeam,
    seesAll: sees,
    permissions: resolved.effective,
    capabilities: resolved.effective,
    arsGates: resolved.gates || {},
    customControls: resolved.customControls || [],
    /* Avatar, preferences, and status flags. */
    hasPhoto,
    photoAt,
    avatarUrl: hasPhoto ? ('/api/avatar/' + encodeURIComponent(u.id) + '?v=' + (photoAt || 1)) : '',
    theme: u.theme || '',
    mailOff: Number(u.mail_off || 0) === 1,
    disabled: Number(u.disabled || 0) === 1,
    lastSeen: u.last_seen || '',
    /* Contact number and the profile-nudge flag. */
    phone: u.phone || '',
    instagram: u.instagram_url || '',
    linkedin: u.linkedin_url || '',
    custom: u.custom_url || '',
    profileDone: Number(u.profile_done || 0) === 1,
    createdAt: u.created_at || null
  };
}
/* The badge word for a row. */
function storedRoleWord(u) {
  const r = String((u && u.role) || '').toLowerCase();
  if (r === 'admin') return 'admin';
  if (r === 'owner') return 'owner';
  if (r === 'manager') return 'manager';
  if (r === 'production') return 'production';
  if (r === 'site_engineer') return 'site_engineer';
  if (r === 'viewer') return 'viewer';
  return 'sales'; /* sales + custom */
}
function normalizeIsoStamp(raw) {
  if (!raw) return null;
  let s = String(raw).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(s)) {
    s = s.replace(' ', 'T') + 'Z';
  }
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}
function resolveMemberSignInTimes(u, lastLogin) {
  if (!u) return { firstSignIn: null, lastLogin: null, createdAt: null };
  const createdIso = normalizeIsoStamp(u.created_at);
  const lastCandidates = [
    u.last_seen,
    u.last_login_at,
    u.last_session_seen,
    u.last_login,
    lastLogin
  ].map(normalizeIsoStamp).filter(Boolean);
  let latestMs = 0;
  let latestIso = null;
  for (const iso of lastCandidates) {
    const ms = Date.parse(iso);
    if (ms > latestMs) { latestMs = ms; latestIso = iso; }
  }
  const firstCandidates = [
    u.first_login_at,
    u.first_session_at
  ].map(normalizeIsoStamp).filter(Boolean);
  let earliestMs = Infinity;
  let earliestIso = null;
  for (const iso of firstCandidates) {
    const ms = Date.parse(iso);
    if (ms < earliestMs) { earliestMs = ms; earliestIso = iso; }
  }
  if (!earliestIso && latestIso) {
    if (createdIso && Date.parse(createdIso) <= latestMs) earliestIso = createdIso;
    else earliestIso = latestIso;
  }
  return {
    firstSignIn: earliestIso,
    lastLogin: latestIso,
    createdAt: createdIso || (u.created_at || null)
  };
}
/* One team-panel row. Shared by GET /api/team/members and the response of
   POST /api/team/role so the two can never drift apart. */
function memberPayload(u, env, lastLogin, opts) {
  const stored = storedRoleWord(u);
  const signInTimes = resolveMemberSignInTimes(u, lastLogin);
  const login = signInTimes.lastLogin;
  const o = opts || {};
  const resolved = resolveArsPermissions(u, o.arsRules || null, env);
  const isBoss = roleRank(stored) >= roleRank('owner') || isAdminEmail(u, env);
  const explicitFull = isBoss || Number((u && u.full_access) || 0) === 1 || (!!resolved.effective.allProposals && resolved.sources.allProposals !== 'role');
  const canTeam = isBoss || !!resolved.effective.teamAccess;
  const photoAt = Number((u && u.photo_at) || 0);
  const hasPhoto = Boolean(u && u.photo);
  return {
    id: u.id,
    name: u.name,
    /* Contact detail for admin/owner only. */
    ...(o.contact ? { email: u.email } : {}),
    ...(o.contact ? { phone: u.phone || '' } : {}),
    /* Profile links and kudos are TEAM-visible by design. */
    instagram: u.instagram_url || '',
    linkedin: u.linkedin_url || '',
    custom: u.custom_url || '',
    hasPhoto,
    photoAt,
    avatarUrl: hasPhoto ? ('/api/avatar/' + encodeURIComponent(u.id) + '?v=' + (photoAt || 1)) : '',
    disabled: Number(u.disabled || 0) === 1,
    mailOff: Number(u.mail_off || 0) === 1,
    lastSeen: u.last_seen || '',
    likes: Number(o.likes || 0),
    likedByMe: !!o.likedByMe,
    role: u.role,
    roleCustom: u.role_custom || null,
    roleLabel: roleDisplay(u),
    department: resolved.department || '',
    power: stored,
    isAdmin: stored === 'admin' || isAdminEmail(u, env),
    isSystemAdmin: isAdminEmail(u, env),
    fullAccess: explicitFull,
    canWrite: !!resolved.effective.quotationsWrite || isAdminEmail(u, env),
    canManageTeam: canTeam,
    canManagePower: isBoss,
    permissions: resolved.effective,
    capabilities: resolved.effective,
    inheritedCapabilities: resolved.inherited,
    capabilitySources: resolved.sources,
    /* Sign-in times for admin/owner. */
    ...(o.signin ? { lastLogin: login } : {}),
    ...(o.signin ? { lastLoginLabel: login } : {}),
    ...(o.signin ? { firstSignIn: signInTimes.firstSignIn } : {}),
    ...(o.signin ? { createdAt: signInTimes.createdAt } : {})
  };
}
/* The actor's OWN row: the same payload plus own contact detail and sign-in
   times — an account may always read when IT last signed in. */
function selfMemberPayload(u, env, lastLogin, opts) {
  return Object.assign(memberPayload(u, env, lastLogin, Object.assign({ contact: true, signin: true }, opts || {})));
}
/* ---------- Admin & Permission System (simplified) ----------
   ADMIN_EMAIL env var designates the admin account. On sign-in, if the email
   matches, the user is auto-promoted to role='admin'. No hidden mechanisms.

   Roles (visible, straightforward):
     admin    → god mode (designated by ADMIN_EMAIL)
     manager  → team management + all proposals
     sales    → create/edit proposals (write access)
     viewer   → read-only (labeled "Engineer" in UI) */
function normalizeEmail(v) {
  return String(v == null ? '' : v).trim().toLowerCase();
}
function adminEmail(env) {
  return normalizeEmail(env && env.ADMIN_EMAIL);
}
function isAdminEmail(user, env) {
  const designated = adminEmail(env);
  if (!designated || !user) return false;
  return normalizeEmail(user.email) === designated;
}
/* Keep ownerEmail for backward compat with any code that references it. */
function ownerEmail(env) {
  return normalizeEmail(env && env.OWNER_EMAIL) || adminEmail(env);
}
/* Backward compat: some code still calls these. */
function adminOwnerConflict() { return false; }
function isAdminRow(user) {
  const r = String((user && user.role) || '').toLowerCase();
  return Number((user && user.is_admin) || 0) === 1 || r === 'admin' || r === 'owner';
}
/* Single source of truth for permission.
   ADMIN_EMAIL → admin (rank 5). 'owner' role → rank 4. 'manager' → rank 3.
   Production, site_engineer, sales → rank 2 (write). Viewer → rank 1.
   full_access=1 grants proposal visibility (seesAll) only, never team/role admin. */
function hasFullAccess(user) {
  return Number((user && user.full_access) || 0) === 1;
}
function permissionRole(user, env) {
  if (isAdminEmail(user, env) || Number((user && user.is_admin) || 0) === 1) return 'admin';
  const r = String((user && user.role) || '').toLowerCase();
  if (r === 'admin') return 'admin';
  if (r === 'owner') return 'owner';
  if (r === 'manager') return 'manager';
  if (r === 'production') return 'production';
  if (r === 'site_engineer') return 'site_engineer';
  if (r === 'viewer') return 'viewer';
  return 'sales'; /* sales + custom */
}
function roleRank(role) {
  if (role === 'admin') return 5;
  if (role === 'owner') return 4;
  if (role === 'manager') return 3;
  if (role === 'sales' || role === 'production' || role === 'site_engineer') return 2;
  if (role === 'viewer') return 1;
  return 0;
}
function requireRole(user, minRole, env) {
  return roleRank(permissionRole(user, env)) >= roleRank(minRole);
}
/* Only admin + owner manage power (role escalation, guard password, power rules);
   teamAccess delegates may manage non-power team settings when passed arsRules. */
function canManagePower(user, env) {
  return requireRole(user, 'owner', env);
}
function canManageTeam(user, env, arsRules) {
  if (requireRole(user, 'owner', env)) return true;
  if (arsRules) return !!resolveArsPermissions(user, arsRules, env).effective.teamAccess;
  return false;
}
function canElevate(user, env) {
  return permissionRole(user, env) === 'admin';
}
/* Admin + owner + manager + full_access + ARS allProposals see all proposals; others scoped to own. */
function seesAll(user, env, arsRules) {
  if (requireRole(user, 'owner', env)) return true;
  if (arsRules) return !!resolveArsPermissions(user, arsRules, env).effective.allProposals;
  return requireRole(user, 'manager', env) || hasFullAccess(user);
}
/* Auto-promote ADMIN_EMAIL to 'admin' role on sign-in (one-way, permanent). */
async function ensureAdminRole(db, env, user) {
  if (!user || !isAdminEmail(user, env)) return;
  const r = String(user.role || '').toLowerCase();
  if (r === 'admin') return; /* already admin */
  await run(db, 'UPDATE users SET role = ?, updated_at = ? WHERE id = ?', 'admin', nowISO(), user.id);
  user.role = 'admin';
}
/* Owner-sees-all SQL guard. Bound TWICE with the same value (plain `?`, no
   numbered params — D1 binds positionally). When the first bind is NULL the
   owner_id test short-circuits and every row is returned; when it is a user id
   the query behaves exactly like the old `owner_id = ?`. */
const OWN_SCOPE = '(? IS NULL OR owner_id = ?)';
/* The inbox joins portal_events to proposals and both carry owner_id, so the
   unqualified constant would be ambiguous there. Same NULL-lifting shape,
   qualified on the event table only. */
const OWN_SCOPE_EVENT = '(? IS NULL OR e.owner_id = ?)';
function proposalRevision(row) {
  return Number(row.revision) || 1;
}
const PROPOSAL_SUMMARY_COLS = 'id, ref, title, status, version_label, revision, capacity, customer_name, customer_id, local_id, form_json, created_at, updated_at, sent_at, accepted_at';
function proposalSummary(p, withSnap) {
  const out = {
    id: p.id,
    ref: p.ref || '',
    title: p.title || 'Untitled',
    status: p.status || 'draft',
    version: p.version_label || '1.0',
    revision: proposalRevision(p),
    capacity: p.capacity || '',
    customer: p.customer_name || '',
    customerId: p.customer_id || null,
    localId: p.local_id || null,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    sentAt: p.sent_at || null,
    acceptedAt: p.accepted_at || null
  };
  if (withSnap === true) out.quoteSnap = proposalQuoteSnap(p);
  return out;
}
function proposalFull(p) {
  let form = {}, content = null, projectImages = null, pageImages = null, options = [];
  try { form = JSON.parse(p.form_json || '{}'); } catch (_) {}
  try { content = p.content_json ? JSON.parse(p.content_json) : null; } catch (_) {}
  try { projectImages = p.project_images_json ? JSON.parse(p.project_images_json) : null; } catch (_) {}
  try { pageImages = p.page_images_json ? JSON.parse(p.page_images_json) : null; } catch (_) {}
  try { options = JSON.parse(p.options_json || '[]'); } catch (_) {}
  return Object.assign(proposalSummary(p, true), {
    form, content, projectImages, pageImages, options,
    prevId: p.prev_id || null
  });
}
function metaFromBody(body, existing) {
  const form = body.form && typeof body.form === 'object' ? body.form : (existing && (() => {
    try { return JSON.parse(existing.form_json || '{}'); } catch (_) { return {}; }
  })()) || {};
  const customer = form.custName || body.customer || (existing && existing.customer_name) || '';
  const capacity = form.capacity != null ? String(form.capacity) : ((existing && existing.capacity) || '');
  const ref = form.propRef || body.ref || (existing && existing.ref) || '';
  const version = form.propVersion || body.version || (existing && existing.version_label) || '1.0';
  const title = body.title ||
    ((customer || 'Untitled customer') + ' — ' + (capacity || '0') + ' kWp');
  return { form, customer, capacity, ref, version, title };
}
function publicVersion(v) {
  return {
    id: v.id,
    proposalId: v.proposal_id,
    versionLabel: v.version_label || '1.0',
    snapshotSha256: v.snapshot_sha256 || '',
    pdfSha256: v.pdf_sha256 || null,
    note: v.note || '',
    createdAt: v.created_at
  };
}
function publicToken(t, rawToken) {
  const proposalFormat = normalizeLinkFormat('', t.label || '');
  return {
    id: t.id,
    label: t.label || '',
    proposalFormat,
    versionId: t.version_id,
    proposalId: t.proposal_id,
    expiresAt: t.expires_at || null,
    revokedAt: t.revoked_at || null,
    createdAt: t.created_at,
    firstOpenedAt: t.first_opened_at || null,
    lastOpenedAt: t.last_opened_at || null,
    openCount: t.open_count || 0,
    portalPath: rawToken ? '/portal.html?t=' + encodeURIComponent(rawToken) : '/portal.html?t=',
    token: rawToken || undefined,
    active: !t.revoked_at && (!t.expires_at || Date.parse(t.expires_at) > Date.now())
  };
}
function publicSend(s) {
  return {
    id: s.id,
    proposalId: s.proposal_id,
    versionId: s.version_id || null,
    tokenId: s.token_id || null,
    channel: s.channel,
    channelLabel: (SEND_CHANNELS[s.channel] || {}).label || s.channel,
    state: s.state,
    stateLabel: SEND_STATES[s.state] || s.state,
    recipientName: s.recipient_name || '',
    recipientTo: s.recipient_to || '',
    messageBody: s.message_body || '',
    portalUrl: s.portal_url || '',
    provider: s.provider || 'manual',
    providerMessageId: s.provider_message_id || null,
    note: s.note || '',
    createdAt: s.created_at,
    updatedAt: s.updated_at,
    shareClickedAt: s.share_clicked_at || null,
    submittedAt: s.submitted_at || null,
    deliveredAt: s.delivered_at || null,
    canConfirmDelivery: s.provider !== 'manual' && s.state === 'submitted_to_provider',
    deliveryIsVerified: s.state === 'delivered' && !!s.delivered_at && s.provider !== 'manual'
  };
}
function publicNotification(n) {
  return {
    id: n.id,
    kind: n.kind,
    title: n.title,
    body: n.body,
    proposalId: n.proposal_id || null,
    readAt: n.read_at || null,
    createdAt: n.created_at
  };
}
function publicTask(t, people) {
  return taskCore.publicTaskRow(t, people);
}
/* ---------- Tasks Manager (rules live in platform/task-core.mjs) ---------- */
const tasksSchemaReady = new WeakSet();
async function ensureTasksSchema(db) {
  if (tasksSchemaReady.has(db)) return;
  try {
    const info = await all(db, 'PRAGMA table_info(tasks)');
    const have = new Set((info || []).map((r) => r && r.name));
    if (have.size) {
      for (const [col, ddl] of taskCore.TASK_MIGRATE_COLS) {
        if (!have.has(col)) {
          try { await run(db, 'ALTER TABLE tasks ADD COLUMN ' + col + ' ' + ddl); } catch (_) {}
        }
      }
    }
    await run(db, taskCore.TASK_EVENTS_DDL);
    for (const stmt of taskCore.TASK_SCHEMA_STATEMENTS) {
      try { await run(db, stmt); } catch (_) {}
    }
    tasksSchemaReady.add(db);
  } catch (_) { /* never take the task list down over a migration */ }
}
async function loadTaskPeople(db) {
  let rows = [];
  try {
    rows = await all(db, 'SELECT id, name, department, role, disabled FROM users ORDER BY name COLLATE NOCASE');
  } catch (_) {
    try { rows = await all(db, 'SELECT id, name, role FROM users ORDER BY name'); } catch (__) { rows = []; }
  }
  const map = new Map();
  for (const u of rows || []) {
    if (!u || !u.id) continue;
    map.set(u.id, { id: u.id, name: u.name || '', department: u.department || '', role: u.role || '', disabled: Number(u.disabled || 0) === 1 });
  }
  return map;
}
async function loadTaskSettings(db) {
  try {
    await ensureAppSettings(db);
    const row = await one(db, 'SELECT value FROM app_settings WHERE key = ?', taskCore.TASK_SETTINGS_KEY);
    if (row && row.value) return taskCore.normalizeTaskSettings(JSON.parse(row.value));
  } catch (_) {}
  return taskCore.normalizeTaskSettings({});
}
async function saveTaskRow(db, next) {
  const cols = taskCore.TASK_ROW_COLUMNS.filter((c) => c !== 'id' && c !== 'owner_id' && c !== 'created_at');
  await run(db, 'UPDATE tasks SET ' + cols.map((c) => c + ' = ?').join(', ') + ' WHERE id = ?', ...cols.map((c) => (next[c] === undefined ? null : next[c])), next.id);
}
async function insertTaskRow(db, row) {
  const cols = taskCore.TASK_ROW_COLUMNS;
  await run(db, 'INSERT INTO tasks (' + cols.join(', ') + ') VALUES (' + cols.map(() => '?').join(', ') + ')', ...cols.map((c) => (row[c] === undefined ? null : row[c])));
}
async function insertTaskEvents(db, events) {
  for (const e of events || []) {
    try {
      await run(db, 'INSERT INTO task_events (id, task_id, at, actor_id, actor_name, kind, from_value, to_value, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        e.id, e.task_id, e.at, e.actor_id, e.actor_name, e.kind, e.from_value, e.to_value, e.detail);
    } catch (_) { /* history is best effort; the task change itself already stands */ }
  }
}
function proposalQuotedValue(row) {
  let form = {};
  try { form = JSON.parse(row.form_json || '{}'); } catch (_) {}
  const explicitKeys = ['netInvestment', 'totalInvestment', 'projectCost', 'quotedValue', 'investment', 'systemCost', 'grossCost', 'priceTotal'];
  for (let i = 0; i < explicitKeys.length; i++) {
    const explicit = Number(form[explicitKeys[i]]);
    if (Number.isFinite(explicit) && explicit > 0) return explicit;
  }
  const cap = Number(form.capacity || row.capacity || 0);
  const rate = Number(form.ratePerKwp || form.pricePerKwp || form.epcRate || 0);
  if (Number.isFinite(cap) && cap > 0 && Number.isFinite(rate) && rate > 0) return cap * rate;
  const hasKwp = form.costPerKwp !== '' && form.costPerKwp != null && Number.isFinite(Number(form.costPerKwp)) && Number(form.costPerKwp) > 0;
  const wp = Number(form.costPerWp || 0);
  const studioKwpRate = hasKwp ? Number(form.costPerKwp) : (wp > 0 ? wp * 1000 : 0);
  if (Number.isFinite(cap) && cap > 0 && studioKwpRate > 0) {
    const base = cap * studioKwpRate;
    const gst = form.gstPercent !== '' && form.gstPercent != null && Number.isFinite(Number(form.gstPercent)) ? Number(form.gstPercent) : 8.9;
    return Math.round(base * (1 + Math.max(0, gst) / 100));
  }
  return null;
}
function proposalQuoteSnap(row) {
  let form = {};
  try { form = JSON.parse(row.form_json || '{}'); } catch (_) {}
  const hasEquip = Boolean(form.moduleMake || form.inverterMake || form.mountMake || form.cableMake);
  const gross = proposalQuotedValue(row);
  if (!hasEquip && !(Number.isFinite(gross) && gross > 0)) return null;
  const cap = Number(form.capacity || row.capacity || 0);
  const modWp = Number(form.moduleWattage || 0);
  const reqMods = modWp > 0 && cap > 0 ? (cap * 1000) / modWp : 0;
  const modCount = reqMods > 0 ? Math.ceil(reqMods - 2 * Number.EPSILON * reqMods) : 0;
  const installedKwp = modCount > 0 && modWp > 0 ? Math.round(modCount * modWp) / 1000 : (cap > 0 ? cap : 0);
  const invKw = Number(form.inverterKw || 0) || (cap > 0 ? cap : 0);
  const invCount = parseInt(form.inverterCount, 10) > 0 ? parseInt(form.inverterCount, 10) : 1;
  const hasKwp = form.costPerKwp !== '' && form.costPerKwp != null && Number.isFinite(Number(form.costPerKwp)) && Number(form.costPerKwp) > 0;
  const wp = Number(form.costPerWp || 0);
  const studioKwpRate = hasKwp ? Number(form.costPerKwp) : (wp > 0 ? wp * 1000 : 0);
  const gstPct = form.gstPercent !== '' && form.gstPercent != null && Number.isFinite(Number(form.gstPercent)) ? Math.max(0, Number(form.gstPercent)) : 8.9;
  const basePrice = cap > 0 && studioKwpRate > 0 ? Math.round(cap * studioKwpRate) : null;
  const gstAmount = basePrice != null ? Math.round(basePrice * gstPct / 100) : null;
  const finalGross = basePrice != null && gstAmount != null ? (basePrice + gstAmount) : (Number.isFinite(gross) && gross > 0 ? gross : null);
  const ratePerWp = basePrice != null && cap > 0 ? basePrice / (cap * 1000) : (finalGross != null && cap > 0 ? finalGross / (cap * 1000) : null);
  const grossRatePerWp = finalGross != null && cap > 0 ? finalGross / (cap * 1000) : null;
  const cType = String(form.customerType || 'residential').toLowerCase();
  const subKw = installedKwp > 0 ? installedKwp : cap;
  let subsidy = 0;
  if (form.subsidyOverride !== '' && form.subsidyOverride != null && Number.isFinite(Number(form.subsidyOverride))) {
    subsidy = Math.max(0, Math.round(Number(form.subsidyOverride)));
  } else if (basePrice != null && cType === 'residential' && subKw > 0) {
    const pm = subKw <= 2 ? 30000 * subKw : subKw < 3 ? 60000 + 18000 * (subKw - 2) : 78000;
    const topUp = Number(form.stateTopUp) > 0 ? Number(form.stateTopUp) : 0;
    subsidy = Math.round(pm + topUp);
  } else if (basePrice != null && cType === 'rwa' && subKw > 0) {
    const rwaLim = form.rwaEligibleKwp !== '' && form.rwaEligibleKwp != null && Number.isFinite(Number(form.rwaEligibleKwp))
      ? Math.max(0, Math.min(subKw, 500, Number(form.rwaEligibleKwp)))
      : Math.min(subKw, 500);
    subsidy = Math.round(rwaLim * 18000);
  }
  const netPrice = finalGross != null ? Math.max(0, finalGross - subsidy) : null;
  const numOr = (v, d) => {
    if (v === '' || v == null) return d;
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  };
  const genFactor = numOr(form.genFactor, 1460);
  const defTariff = (cType === 'rwa' || cType === 'society') ? 15 : ((cType === 'commercial' || cType === 'industrial') ? 10 : 9.5);
  const tariff = numOr(form.tariff, defTariff);
  const escalation = numOr(form.escalation, 4) / 100;
  const degradation = numOr(form.degradation, 0.5) / 100;
  const annualGen = subKw > 0 && genFactor > 0 ? Math.round(subKw * genFactor) : null;
  const annualSavings = subKw > 0 && genFactor > 0 && tariff > 0 ? Math.round(subKw * genFactor * tariff) : null;
  let paybackYears = null;
  if (subKw > 0 && genFactor > 0 && tariff > 0 && netPrice != null && netPrice > 0) {
    let gen = subKw * genFactor;
    let t = tariff;
    let cum = 0;
    for (let y = 1; y <= 25; y++) {
      const ys = gen * t;
      const prev = cum;
      cum += ys;
      if (cum >= netPrice && ys > 0) {
        paybackYears = Math.round(((y === 1 ? (netPrice / ys) : ((y - 1) + (netPrice - prev) / ys))) * 100) / 100;
        break;
      }
      gen *= (1 - degradation);
      t *= (1 + escalation);
    }
  }
  return {
    customer: String(form.custName || row.customer_name || '').trim(),
    location: String(form.custAddress || form.city || form.siteAddress || '').trim(),
    customerType: cType,
    capacity: cap > 0 ? cap : 0,
    installedKwp,
    moduleMake: String(form.moduleMake || '').trim(),
    moduleModel: String(form.moduleModel || '').trim(),
    moduleWattage: modWp > 0 ? modWp : null,
    moduleTech: String(form.moduleTech || '').trim(),
    moduleCount: modCount > 0 ? modCount : null,
    inverterMake: String(form.inverterMake || '').trim(),
    inverterModel: String(form.inverterModel || '').trim(),
    inverterKw: invKw > 0 ? invKw : null,
    inverterCount: invCount,
    mountMake: String(form.mountMake || '').trim(),
    roofType: String(form.roofType || '').trim(),
    cableMake: String(form.cableMake || '').trim(),
    ratePerWp,
    grossRatePerWp,
    basePrice,
    gstPercent: basePrice != null ? gstPct : null,
    gstAmount,
    grossPrice: finalGross,
    subsidy,
    netPrice,
    annualGen,
    annualSavings,
    paybackYears,
    tariff: tariff > 0 ? tariff : null,
    bess: form.bessEnabled ? {
      make: String(form.bessMake || 'BESS Storage').trim(),
      kwh: Number(form.bessCapacityKwh || 0) || null,
      price: Number(form.bessPrice || 0) || null,
      included: !!form.bessInclude
    } : null
  };
}

/* ---------------- Proposals Google Drive PDF Sync (Zero-Duplicate) ---------------- */
const DEFAULT_PROPOSALS_DRIVE_FOLDER_ID = '18_whN5mLdMVXkxyA03WHxXQBACVn2006';
const DEFAULT_PROPOSALS_DRIVE_FOLDER_URL = 'https://drive.google.com/drive/folders/18_whN5mLdMVXkxyA03WHxXQBACVn2006?usp=sharing';
const DEFAULT_PROPOSALS_DRIVE_POOL_FOLDER_ID = '1fLkJO0UVrUlxcpyAYwuJLAIOwYxbQSnl';
const PROPOSALS_DRIVE_SETTINGS_KEY = 'proposals_drive_config_v1';
const MAX_PROPOSAL_PDF_BYTES = 50 * 1024 * 1024;
const proposalsDriveTokenCache = { key: '', token: '', expiresAt: 0 };

function parseProposalsDriveFolderInput(raw) {
  const s = String(raw || '').trim();
  if (!s) return { folderId: DEFAULT_PROPOSALS_DRIVE_FOLDER_ID, folderUrl: DEFAULT_PROPOSALS_DRIVE_FOLDER_URL };
  const m = s.match(/\/folders\/([A-Za-z0-9_-]{12,120})/) || s.match(/[?&]id=([A-Za-z0-9_-]{12,120})/);
  if (m && m[1]) {
    return {
      folderId: m[1],
      folderUrl: 'https://drive.google.com/drive/folders/' + m[1] + '?usp=sharing'
    };
  }
  if (/^[A-Za-z0-9_-]{12,120}$/.test(s)) {
    return {
      folderId: s,
      folderUrl: 'https://drive.google.com/drive/folders/' + s + '?usp=sharing'
    };
  }
  return null;
}

function formatIstDateDDMMYYYY(dateInput) {
  const d = dateInput ? new Date(dateInput) : new Date();
  const valid = Number.isFinite(d.getTime()) ? d : new Date();
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    }).formatToParts(valid);
    const dd = (parts.find((p) => p.type === 'day') || {}).value || '01';
    const mm = (parts.find((p) => p.type === 'month') || {}).value || '01';
    const yyyy = (parts.find((p) => p.type === 'year') || {}).value || '2026';
    return dd + '-' + mm + '-' + yyyy;
  } catch (_) {
    const ist = new Date(valid.getTime() + 330 * 60 * 1000);
    return [
      String(ist.getUTCDate()).padStart(2, '0'),
      String(ist.getUTCMonth() + 1).padStart(2, '0'),
      String(ist.getUTCFullYear())
    ].join('-');
  }
}

function cleanDriveFilenamePart(raw, fallback, maxLen = 48) {
  const cleaned = String(raw || '')
    .replace(/[\/\\:*?"<>|_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
    .slice(0, maxLen)
    .trim();
  return cleaned || fallback;
}

function extractDriveLocationPart(raw) {
  const src = String(raw || '')
    .replace(/\b\d{6}\b/g, ' ')
    .replace(/[\/\\:*?"<>|_]+/g, ' ')
    .trim();
  if (!src) return 'Location NA';
  const chunks = src.split(/[,;\n]+/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  let picked = src;
  if (chunks.length >= 2) {
    const filtered = chunks.filter((c) => !/^(india|maharashtra|gujarat|karnataka|rajasthan|mp|up)$/i.test(c));
    const use = filtered.length ? filtered.slice(-2) : chunks.slice(-2);
    picked = use.join(' ');
  }
  return cleanDriveFilenamePart(picked, 'Location NA', 40);
}

function formatDriveKwPart(raw) {
  const n = Number(String(raw ?? '').replace(/[^0-9.]/g, ''));
  if (!Number.isFinite(n) || n <= 0) return '0kW';
  const rounded = Math.round(n * 100) / 100;
  return String(rounded) + 'kW';
}

function buildProposalDriveFileName(form, proposal, dateOverride) {
  const f = form && typeof form === 'object' ? form : {};
  const cust = cleanDriveFilenamePart(f.custName || (proposal && (proposal.customer_name || proposal.customer)) || '', 'Untitled Customer', 48);
  const loc = extractDriveLocationPart(f.custAddress || f.siteGeoName || f.city || f.siteAddress || '');
  const kw = formatDriveKwPart(f.capacity != null && f.capacity !== '' ? f.capacity : (proposal && proposal.capacity));
  const dt = dateOverride && /^\d{2}-\d{2}-\d{4}$/.test(String(dateOverride))
    ? String(dateOverride)
    : formatIstDateDDMMYYYY();
  return cust + '_' + loc + '_' + kw + '_' + dt + '.pdf';
}

let proposalsDriveSchemaReady = false;
async function ensureProposalsDriveTable(db) {
  if (proposalsDriveSchemaReady) return;
  await run(
    db,
    `CREATE TABLE IF NOT EXISTS proposal_drive_files (
      proposal_id     TEXT PRIMARY KEY,
      drive_file_id   TEXT NOT NULL,
      drive_folder_id TEXT NOT NULL,
      file_name       TEXT NOT NULL,
      web_view_link   TEXT NOT NULL DEFAULT '',
      sha256          TEXT NOT NULL DEFAULT '',
      synced_at       TEXT NOT NULL
    )`
  );
  await run(db, 'CREATE INDEX IF NOT EXISTS idx_proposal_drive_folder ON proposal_drive_files(drive_folder_id)');
  proposalsDriveSchemaReady = true;
}

async function getProposalsDriveConfig(db, env) {
  let saved = null;
  try {
    const row = await one(db, 'SELECT value_json FROM workspace_settings WHERE key = ?', PROPOSALS_DRIVE_SETTINGS_KEY);
    if (row && row.value_json) saved = JSON.parse(row.value_json);
  } catch (_) { saved = null; }
  const parsed = parseProposalsDriveFolderInput((saved && (saved.folderUrl || saved.folderId)) || (env && env.PROPOSALS_DRIVE_FOLDER_ID) || DEFAULT_PROPOSALS_DRIVE_FOLDER_ID)
    || { folderId: DEFAULT_PROPOSALS_DRIVE_FOLDER_ID, folderUrl: DEFAULT_PROPOSALS_DRIVE_FOLDER_URL };
  return {
    folderId: parsed.folderId,
    folderUrl: parsed.folderUrl,
    autoSync: saved && typeof saved.autoSync === 'boolean' ? saved.autoSync : true,
    relayUrl: String((saved && saved.relayUrl) || (env && env.DRIVE_PROPOSALS_RELAY_URL) || '').trim()
  };
}

async function saveProposalsDriveConfig(db, patch, userId) {
  const current = await getProposalsDriveConfig(db, {});
  let folderId = current.folderId;
  let folderUrl = current.folderUrl;
  if (patch && (patch.folderUrl != null || patch.folderId != null)) {
    const parsed = parseProposalsDriveFolderInput(patch.folderUrl || patch.folderId);
    if (!parsed) {
      const e = new Error('Enter a valid Google Drive folder link or folder ID.');
      e.status = 400;
      throw e;
    }
    folderId = parsed.folderId;
    folderUrl = parsed.folderUrl;
  }
  const next = {
    folderId,
    folderUrl,
    autoSync: patch && typeof patch.autoSync === 'boolean' ? patch.autoSync : current.autoSync,
    relayUrl: patch && patch.relayUrl != null ? String(patch.relayUrl || '').trim() : current.relayUrl,
    updatedAt: nowISO(),
    updatedBy: userId || ''
  };
  await run(
    db,
    `INSERT INTO workspace_settings (key, value_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    PROPOSALS_DRIVE_SETTINGS_KEY,
    JSON.stringify(next),
    next.updatedAt
  );
  return next;
}

function driveAbortSignal(ms) {
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);
  return c.signal;
}

function parseDriveServiceAccount(env) {
  if (!env || !env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON) return null;
  try {
    const sa = JSON.parse(String(env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON));
    if (sa && sa.client_email && sa.private_key) return sa;
  } catch (_) {}
  return null;
}

async function mintProposalsDriveToken(sa, fetchImpl) {
  const email = String(sa.client_email || '').trim();
  const pem = String(sa.private_key || '');
  const cacheKey = email + '|' + createHash('sha256').update(pem).digest('hex').slice(0, 16);
  if (proposalsDriveTokenCache.key === cacheKey && proposalsDriveTokenCache.token && proposalsDriveTokenCache.expiresAt > Date.now()) {
    return proposalsDriveTokenCache.token;
  }
  const b64u = (v) => Buffer.from(v).toString('base64url');
  const body = pem.replace(/\\n/g, '\n').replace(/-----BEGIN [^-]+-----|-----END [^-]+-----/g, '').replace(/\s/g, '');
  if (!email || !body) throw new Error('Google Drive service account credentials are incomplete.');
  const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' + b64u(JSON.stringify({
    iss: email,
    scope: 'https://www.googleapis.com/auth/drive',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  }));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
  const assertion = unsigned + '.' + Buffer.from(new Uint8Array(sig)).toString('base64url');
  const res = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    signal: driveAbortSignal(12000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error('Google Drive token mint failed (' + res.status + '): ' + (data.error_description || data.error || 'unknown'));
  }
  const ttl = Math.max(60, Number(data.expires_in || 3600) - 300) * 1000;
  proposalsDriveTokenCache.key = cacheKey;
  proposalsDriveTokenCache.token = data.access_token;
  proposalsDriveTokenCache.expiresAt = Date.now() + ttl;
  return data.access_token;
}

function buildDriveMultipartRelated(metadataObj, pdfBytes) {
  const boundary = 'qs_drive_pdf_' + randomBytes(12).toString('hex');
  const enc = new TextEncoder();
  const preamble = enc.encode(
    '--' + boundary + '\r\n' +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadataObj) + '\r\n' +
    '--' + boundary + '\r\n' +
    'Content-Type: application/pdf\r\n\r\n'
  );
  const epilogue = enc.encode('\r\n--' + boundary + '--\r\n');
  const combined = new Uint8Array(preamble.length + pdfBytes.length + epilogue.length);
  combined.set(preamble, 0);
  combined.set(pdfBytes, preamble.length);
  combined.set(epilogue, preamble.length + pdfBytes.length);
  return {
    contentType: 'multipart/related; boundary=' + boundary,
    body: combined
  };
}

function escapeDriveQueryStr(v) {
  return String(v || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function readPdfUploadRequest(request) {
  const ct = String(request.headers.get('Content-Type') || '').toLowerCase();
  const declared = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(declared) && declared > MAX_PROPOSAL_PDF_BYTES) {
    const e = new Error('PDF file exceeds maximum upload limit (25 MB).');
    e.status = 413;
    throw e;
  }
  if (ct.includes('application/pdf') || ct.includes('application/octet-stream')) {
    const ab = await request.arrayBuffer();
    const bytes = new Uint8Array(ab);
    if (bytes.length > MAX_PROPOSAL_PDF_BYTES) {
      const e = new Error('PDF file exceeds maximum upload limit (25 MB).');
      e.status = 413;
      throw e;
    }
    let headerName = '';
    try {
      headerName = decodeURIComponent(request.headers.get('X-Proposal-Filename') || '');
    } catch (_) {
      headerName = String(request.headers.get('X-Proposal-Filename') || '');
    }
    let headerDate = '';
    try { headerDate = String(request.headers.get('X-Proposal-Date') || '').trim(); } catch (_) {}
    return { bytes, requestedFileName: headerName, requestedDate: headerDate };
  }
  const text = await request.text();
  if (text.length > Math.ceil(MAX_PROPOSAL_PDF_BYTES * 1.4)) {
    const e = new Error('PDF payload exceeds maximum upload limit.');
    e.status = 413;
    throw e;
  }
  let parsed = {};
  try { parsed = text ? JSON.parse(text) : {}; } catch (_) {
    const e = new Error('Invalid JSON payload.');
    e.status = 400;
    throw e;
  }
  const rawB64 = String(parsed.pdfBase64 || '').replace(/^data:application\/pdf;base64,/i, '').trim();
  if (!rawB64) {
    const e = new Error('Missing PDF content (pdfBase64).');
    e.status = 400;
    throw e;
  }
  const buf = Buffer.from(rawB64, 'base64');
  const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  if (bytes.length > MAX_PROPOSAL_PDF_BYTES) {
    const e = new Error('PDF file exceeds maximum upload limit (25 MB).');
    e.status = 413;
    throw e;
  }
  return {
    bytes,
    requestedFileName: String(parsed.fileName || '').trim(),
    requestedDate: String(parsed.date || '').trim()
  };
}

async function syncProposalPdfToGoogleDrive(db, env, proposalRow, pdfBytes, opts = {}) {
  await ensureProposalsDriveTable(db);
  const fetchImpl = opts.fetch || fetch;
  const config = await getProposalsDriveConfig(db, env);
  const folderId = config.folderId;
  const folderUrl = config.folderUrl;
  let form = {};
  try { form = JSON.parse(proposalRow.form_json || '{}'); } catch (_) {}
  const canonicalName = buildProposalDriveFileName(form, proposalRow, opts.requestedDate);
  const fileName = canonicalName;
  const sha256 = createHash('sha256').update(pdfBytes).digest('hex');

  const existingMapRow = await one(db, 'SELECT * FROM proposal_drive_files WHERE proposal_id = ?', proposalRow.id);

  if (config.relayUrl && !parseDriveServiceAccount(env)) {
    const relayRes = await fetchImpl(config.relayUrl, {
      method: 'POST',
      signal: driveAbortSignal(25000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        key: String((env && env.DRIVE_RELAY_KEY) || ''),
        action: 'upsertProposalPdf',
        folderId,
        proposalId: proposalRow.id,
        proposalRef: proposalRow.ref || '',
        existingFileId: (existingMapRow && existingMapRow.drive_file_id) || '',
        fileName,
        pdfBase64: Buffer.from(pdfBytes).toString('base64')
      })
    });
    const relayJson = await relayRes.json().catch(() => ({}));
    if (!relayRes.ok || !relayJson.fileId) {
      return {
        ok: false,
        synced: false,
        reason: 'DRIVE_RELAY_FAILED',
        error: relayJson.error || ('Google Drive relay returned ' + relayRes.status),
        fileName,
        folderId,
        folderUrl
      };
    }
    const syncedAt = nowISO();
    const webViewLink = relayJson.webViewLink || ('https://drive.google.com/file/d/' + relayJson.fileId + '/view');
    await run(
      db,
      `INSERT INTO proposal_drive_files (proposal_id, drive_file_id, drive_folder_id, file_name, web_view_link, sha256, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(proposal_id) DO UPDATE SET
         drive_file_id = excluded.drive_file_id,
         drive_folder_id = excluded.drive_folder_id,
         file_name = excluded.file_name,
         web_view_link = excluded.web_view_link,
         sha256 = excluded.sha256,
         synced_at = excluded.synced_at`,
      proposalRow.id, relayJson.fileId, folderId, fileName, webViewLink, sha256, syncedAt
    );
    return { ok: true, synced: true, action: relayJson.action || 'synced', fileId: relayJson.fileId, fileName, folderId, folderUrl, webViewLink, syncedAt };
  }

  const sa = parseDriveServiceAccount(env);
  if (!sa) {
    return {
      ok: false,
      synced: false,
      reason: 'NO_SERVICE_ACCOUNT',
      error: 'Google Drive service account is not configured on this server.',
      fileName,
      folderId,
      folderUrl
    };
  }

  let token;
  try {
    token = await mintProposalsDriveToken(sa, fetchImpl);
  } catch (err) {
    return {
      ok: false,
      synced: false,
      reason: 'DRIVE_AUTH_FAILED',
      error: err.message || 'Could not authenticate with Google Drive.',
      fileName,
      folderId,
      folderUrl
    };
  }

  const authHeaders = { Authorization: 'Bearer ' + token };
  let targetFileId = '';
  let targetWebViewLink = '';

  /* 1. Verify mapped Drive file ID if recorded in D1 */
  if (existingMapRow && existingMapRow.drive_file_id && existingMapRow.drive_folder_id === folderId) {
    const checkUrl = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(existingMapRow.drive_file_id) +
      '?supportsAllDrives=true&fields=id,name,trashed,webViewLink';
    const checkRes = await fetchImpl(checkUrl, { headers: authHeaders, signal: driveAbortSignal(10000) }).catch(() => null);
    if (checkRes && checkRes.ok) {
      const meta = await checkRes.json().catch(() => ({}));
      if (meta && meta.id && !meta.trashed) {
        targetFileId = meta.id;
        targetWebViewLink = meta.webViewLink || existingMapRow.web_view_link || '';
      }
    }
  }

  /* 2. Search folder by appProperties.qsProposalId OR exact filename (prevents any duplicate across devices/renames) */
  const q = "'" + escapeDriveQueryStr(folderId) + "' in parents and trashed = false and mimeType = 'application/pdf' and (" +
    "appProperties has { key='qsProposalId' and value='" + escapeDriveQueryStr(proposalRow.id) + "' } or " +
    "name = '" + escapeDriveQueryStr(fileName) + "'" +
    (proposalRow.ref ? " or appProperties has { key='qsProposalRef' and value='" + escapeDriveQueryStr(proposalRow.ref) + "' }" : '') +
    ")";
  const searchUrl = 'https://www.googleapis.com/drive/v3/files?q=' + encodeURIComponent(q) +
    '&supportsAllDrives=true&includeItemsFromAllDrives=true&orderBy=modifiedTime%20desc&pageSize=10&fields=files(id,name,webViewLink,appProperties,modifiedTime)';
  const searchRes = await fetchImpl(searchUrl, { headers: authHeaders, signal: driveAbortSignal(10000) }).catch(() => null);
  const foundFiles = [];
  if (searchRes && searchRes.ok) {
    const sData = await searchRes.json().catch(() => ({}));
    if (Array.isArray(sData.files)) foundFiles.push(...sData.files);
  }
  if (!targetFileId && foundFiles.length) {
    targetFileId = foundFiles[0].id;
    targetWebViewLink = foundFiles[0].webViewLink || '';
  }

  /* Clean up any accidental extra duplicates for the same proposal ID */
  if (targetFileId && foundFiles.length > 1) {
    for (const extra of foundFiles) {
      if (extra.id !== targetFileId && extra.appProperties && extra.appProperties.qsProposalId === proposalRow.id) {
        await fetchImpl('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(extra.id) + '?supportsAllDrives=true', {
          method: 'PATCH',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ trashed: true }),
          signal: driveAbortSignal(8000)
        }).catch(() => null);
      }
    }
  }

  /* 3. Fast idempotent short-circuit if exact bytes & filename are already live in Drive */
  if (
    targetFileId &&
    existingMapRow &&
    existingMapRow.drive_file_id === targetFileId &&
    existingMapRow.sha256 === sha256 &&
    existingMapRow.file_name === fileName
  ) {
    const link = targetWebViewLink || ('https://drive.google.com/file/d/' + targetFileId + '/view');
    return {
      ok: true,
      synced: true,
      action: 'unchanged',
      fileId: targetFileId,
      fileName,
      folderId,
      folderUrl,
      webViewLink: link,
      syncedAt: existingMapRow.synced_at || nowISO()
    };
  }

  const appProperties = {
    qsProposalId: String(proposalRow.id || '').slice(0, 100),
    qsProposalRef: String(proposalRow.ref || '').slice(0, 100)
  };

  let finalMeta = null;
  let action = targetFileId ? 'updated' : 'created';

  if (targetFileId) {
    const mp = buildDriveMultipartRelated({ name: fileName, appProperties }, pdfBytes);
    const patchUrl = 'https://www.googleapis.com/upload/drive/v3/files/' + encodeURIComponent(targetFileId) +
      '?uploadType=multipart&supportsAllDrives=true&fields=id,name,webViewLink,modifiedTime';
    const patchRes = await fetchImpl(patchUrl, {
      method: 'PATCH',
      headers: { ...authHeaders, 'Content-Type': mp.contentType },
      body: mp.body,
      signal: driveAbortSignal(55000)
    });
    if (patchRes.ok) {
      finalMeta = await patchRes.json().catch(() => ({ id: targetFileId, name: fileName }));
    } else {
      const errBody = await patchRes.json().catch(() => ({}));
      return {
        ok: false,
        synced: false,
        reason: 'DRIVE_UPDATE_FAILED',
        error: (errBody.error && errBody.error.message) || ('Google Drive update failed (' + patchRes.status + ')'),
        fileName,
        folderId,
        folderUrl
      };
    }
  } else {
    const mp = buildDriveMultipartRelated({
      name: fileName,
      parents: [folderId],
      mimeType: 'application/pdf',
      appProperties
    }, pdfBytes);
    const createUrl = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,webViewLink,modifiedTime';
    const createRes = await fetchImpl(createUrl, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': mp.contentType },
      body: mp.body,
      signal: driveAbortSignal(55000)
    });
    if (createRes.ok) {
      finalMeta = await createRes.json().catch(() => ({}));
    } else {
      const errBody = await createRes.json().catch(() => ({}));
      const errMsg = String((errBody.error && errBody.error.message) || '');
      const quotaErr = createRes.status === 403 && (/storageQuotaExceeded|do not have storage quota/i.test(errMsg) ||
        JSON.stringify(errBody).includes('storageQuotaExceeded'));
      let slotClaimError = '';
      /* Fallback 1: claim a pre-allocated owner-backed slot file (in folder or reserve pool) */
      if (quotaErr) {
        const poolFolderId = String(
          (config && config.poolFolderId) ||
          (env && env.PROPOSALS_DRIVE_POOL_FOLDER_ID) ||
          DEFAULT_PROPOSALS_DRIVE_POOL_FOLDER_ID
        ).trim();
        const candidateParents = [folderId];
        if (poolFolderId && poolFolderId !== folderId) candidateParents.push(poolFolderId);
        let slotFile = null;
        let slotParentId = '';
        for (const parentCandidate of candidateParents) {
          const slotQ = "'" + escapeDriveQueryStr(parentCandidate) + "' in parents and trashed = false and name contains '__qs_slot_'";
          const slotRes = await fetchImpl(
            'https://www.googleapis.com/drive/v3/files?q=' + encodeURIComponent(slotQ) +
            '&supportsAllDrives=true&includeItemsFromAllDrives=true&orderBy=createdTime%20asc&pageSize=1&fields=files(id,name,webViewLink)',
            { headers: authHeaders, signal: driveAbortSignal(10000) }
          ).catch(() => null);
          const slotData = slotRes && slotRes.ok ? await slotRes.json().catch(() => ({})) : {};
          const found = Array.isArray(slotData.files) && slotData.files[0];
          if (found && found.id) {
            slotFile = found;
            slotParentId = parentCandidate;
            break;
          }
        }
        if (slotFile && slotFile.id) {
          let movedAlready = !slotParentId || slotParentId === folderId;
          if (!movedAlready) {
            const moveRes = await fetchImpl(
              'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(slotFile.id) +
              '?supportsAllDrives=true&addParents=' + encodeURIComponent(folderId) +
              '&removeParents=' + encodeURIComponent(slotParentId) + '&fields=id,parents',
              {
                method: 'PATCH',
                headers: { ...authHeaders, 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: fileName, appProperties }),
                signal: driveAbortSignal(15000)
              }
            ).catch(() => null);
            if (moveRes && moveRes.ok) {
              movedAlready = true;
            } else if (moveRes) {
              const moveErrBody = await moveRes.json().catch(() => ({}));
              slotClaimError = String((moveErrBody.error && moveErrBody.error.message) || ('slot move HTTP ' + moveRes.status));
            }
          }
          const slotMp = buildDriveMultipartRelated({ name: fileName, appProperties }, pdfBytes);
          const moveQuery = !movedAlready && slotParentId && slotParentId !== folderId
            ? '&addParents=' + encodeURIComponent(folderId) + '&removeParents=' + encodeURIComponent(slotParentId)
            : '';
          const claimRes = await fetchImpl(
            'https://www.googleapis.com/upload/drive/v3/files/' + encodeURIComponent(slotFile.id) +
            '?uploadType=multipart&supportsAllDrives=true' + moveQuery + '&fields=id,name,webViewLink,modifiedTime',
            {
              method: 'PATCH',
              headers: { ...authHeaders, 'Content-Type': slotMp.contentType },
              body: slotMp.body,
              signal: driveAbortSignal(55000)
            }
          ).catch(() => null);
          if (claimRes && claimRes.ok) {
            finalMeta = await claimRes.json().catch(() => ({ id: slotFile.id, name: fileName }));
            action = 'created';
          } else if (claimRes) {
            const claimErrBody = await claimRes.json().catch(() => ({}));
            slotClaimError = String((claimErrBody.error && claimErrBody.error.message) || slotClaimError || ('slot upload HTTP ' + claimRes.status));
          }
        }
      }
      /* Fallback 2: relay URL if configured */
      if (!finalMeta && config.relayUrl) {
        const relayRes = await fetchImpl(config.relayUrl, {
          method: 'POST',
          signal: driveAbortSignal(55000),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            key: String((env && env.DRIVE_RELAY_KEY) || ''),
            action: 'upsertProposalPdf',
            folderId,
            proposalId: proposalRow.id,
            proposalRef: proposalRow.ref || '',
            fileName,
            pdfBase64: Buffer.from(pdfBytes).toString('base64')
          })
        }).catch(() => null);
        if (relayRes && relayRes.ok) {
          const rj = await relayRes.json().catch(() => ({}));
          if (rj && rj.fileId) finalMeta = { id: rj.fileId, name: fileName, webViewLink: rj.webViewLink };
        }
      }
      if (!finalMeta) {
        const baseErr = errMsg || ('Google Drive upload failed (' + createRes.status + ')');
        return {
          ok: false,
          synced: false,
          reason: quotaErr ? 'DRIVE_SA_STORAGE_QUOTA' : 'DRIVE_CREATE_FAILED',
          error: slotClaimError ? (baseErr + ' | ' + slotClaimError) : baseErr,
          fileName,
          folderId,
          folderUrl
        };
      }
    }
  }

  const syncedAt = nowISO();
  const savedFileId = String(finalMeta.id || targetFileId);
  const webViewLink = finalMeta.webViewLink || targetWebViewLink || ('https://drive.google.com/file/d/' + savedFileId + '/view');
  await run(
    db,
    `INSERT INTO proposal_drive_files (proposal_id, drive_file_id, drive_folder_id, file_name, web_view_link, sha256, synced_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(proposal_id) DO UPDATE SET
       drive_file_id = excluded.drive_file_id,
       drive_folder_id = excluded.drive_folder_id,
       file_name = excluded.file_name,
       web_view_link = excluded.web_view_link,
       sha256 = excluded.sha256,
       synced_at = excluded.synced_at`,
    proposalRow.id, savedFileId, folderId, fileName, webViewLink, sha256, syncedAt
  );
  return {
    ok: true,
    synced: true,
    action,
    fileId: savedFileId,
    fileName,
    folderId,
    folderUrl,
    webViewLink,
    syncedAt
  };
}

async function probeProposalsDriveReadiness(db, env) {
  try {
    const config = await getProposalsDriveConfig(db, env);
    const folderId = config.folderId || DEFAULT_PROPOSALS_DRIVE_FOLDER_ID;
    const poolFolderId = String((env && env.PROPOSALS_DRIVE_POOL_FOLDER_ID) || DEFAULT_PROPOSALS_DRIVE_POOL_FOLDER_ID).trim();
    const sa = parseDriveServiceAccount(env);
    if (!sa) {
      return { configured: Boolean(config.relayUrl), relayConfigured: Boolean(config.relayUrl), tokenOk: false };
    }
    const token = await mintProposalsDriveToken(sa, fetch);
    const authHeaders = { Authorization: 'Bearer ' + token };
    const aboutRes = await fetch('https://www.googleapis.com/drive/v3/about?fields=storageQuota', {
      headers: authHeaders,
      signal: driveAbortSignal(8000)
    }).catch(() => null);
    const aboutJson = aboutRes && aboutRes.ok ? await aboutRes.json().catch(() => ({})) : {};
    const sq = aboutJson && aboutJson.storageQuota ? aboutJson.storageQuota : {};
    const quotaLimit = sq.limit != null ? Number(sq.limit) : null;
    const quotaUsage = sq.usage != null ? Number(sq.usage) : null;
    const canCreateDirectly = quotaLimit === null ? true : (quotaLimit > 0 && (quotaLimit - (quotaUsage || 0)) > 5 * 1024 * 1024);

    const folderRes = await fetch(
      'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(folderId) +
      '?supportsAllDrives=true&fields=id,capabilities(canAddChildren,canEdit)',
      { headers: authHeaders, signal: driveAbortSignal(8000) }
    ).catch(() => null);
    const folderJson = folderRes && folderRes.ok ? await folderRes.json().catch(() => ({})) : null;

    const folderSlotQ = "'" + escapeDriveQueryStr(folderId) + "' in parents and trashed = false and name contains '__qs_slot_'";
    const folderSlotsRes = await fetch(
      'https://www.googleapis.com/drive/v3/files?q=' + encodeURIComponent(folderSlotQ) +
      '&supportsAllDrives=true&includeItemsFromAllDrives=true&pageSize=50&fields=files(id,capabilities(canEdit,canRename,canMoveItemWithinDrive))',
      { headers: authHeaders, signal: driveAbortSignal(8000) }
    ).catch(() => null);
    const folderSlotsJson = folderSlotsRes && folderSlotsRes.ok ? await folderSlotsRes.json().catch(() => ({})) : {};
    const folderSlots = Array.isArray(folderSlotsJson.files) ? folderSlotsJson.files : [];

    let poolSlots = [];
    if (poolFolderId && poolFolderId !== folderId) {
      const poolSlotQ = "'" + escapeDriveQueryStr(poolFolderId) + "' in parents and trashed = false and name contains '__qs_slot_'";
      const poolSlotsRes = await fetch(
        'https://www.googleapis.com/drive/v3/files?q=' + encodeURIComponent(poolSlotQ) +
        '&supportsAllDrives=true&includeItemsFromAllDrives=true&pageSize=50&fields=files(id,capabilities(canEdit,canRename,canMoveItemWithinDrive))',
        { headers: authHeaders, signal: driveAbortSignal(8000) }
      ).catch(() => null);
      const poolSlotsJson = poolSlotsRes && poolSlotsRes.ok ? await poolSlotsRes.json().catch(() => ({})) : {};
      poolSlots = Array.isArray(poolSlotsJson.files) ? poolSlotsJson.files : [];
    }
    const sampleSlot = folderSlots[0] || poolSlots[0] || null;
    const slotCaps = (sampleSlot && sampleSlot.capabilities) || {};
    return {
      configured: true,
      tokenOk: true,
      quotaLimit,
      quotaUsage,
      canCreateDirectly,
      folderAccessible: Boolean(folderJson && folderJson.id),
      folderCanAddChildren: Boolean(folderJson && folderJson.capabilities && folderJson.capabilities.canAddChildren),
      folderSlotsVisible: folderSlots.length,
      poolSlotsVisible: poolSlots.length,
      slotCanEdit: Boolean(slotCaps.canEdit),
      slotCanMoveWithinDrive: Boolean(slotCaps.canMoveItemWithinDrive)
    };
  } catch (err) {
    return {
      configured: false,
      tokenOk: false,
      errorCode: 'PROBE_FAILED'
    };
  }
}

/* ---------------- KTM Branded Reports -> Google Drive Sync ("KTM Reports") ---------------- */
const DEFAULT_REPORTS_DRIVE_FOLDER_ID = '1eU4cuu7_itvUZU-drevsKYTQ7-t_3xpe';
const DEFAULT_REPORTS_DRIVE_FOLDER_URL = 'https://drive.google.com/drive/folders/1eU4cuu7_itvUZU-drevsKYTQ7-t_3xpe?usp=sharing';
const DEFAULT_REPORTS_DRIVE_POOL_FOLDER_ID = '1lpfiN-U2A1JJ-abM34WBVV7fDffqyHK3';
const REPORTS_DRIVE_SETTINGS_KEY = 'reports_drive_config_v1';
const MAX_REPORT_UPLOAD_BYTES = 12 * 1024 * 1024;

let reportsDriveSchemaReady = false;
async function ensureReportsDriveTable(db) {
  if (reportsDriveSchemaReady) return;
  await run(
    db,
    `CREATE TABLE IF NOT EXISTS workspace_report_files (
      id              TEXT PRIMARY KEY,
      report_key      TEXT NOT NULL DEFAULT '',
      report_type     TEXT NOT NULL DEFAULT 'executive',
      title           TEXT NOT NULL DEFAULT '',
      period_label    TEXT NOT NULL DEFAULT '',
      format          TEXT NOT NULL DEFAULT 'HTML',
      file_name       TEXT NOT NULL DEFAULT '',
      drive_file_id   TEXT NOT NULL DEFAULT '',
      drive_folder_id TEXT NOT NULL DEFAULT '',
      web_view_link   TEXT NOT NULL DEFAULT '',
      size_bytes      INTEGER NOT NULL DEFAULT 0,
      summary_json    TEXT NOT NULL DEFAULT '{}',
      created_by      TEXT NOT NULL DEFAULT '',
      created_by_name TEXT NOT NULL DEFAULT '',
      created_at      TEXT NOT NULL,
      updated_at      TEXT NOT NULL
    )`
  );
  await run(db, 'CREATE INDEX IF NOT EXISTS idx_workspace_report_key ON workspace_report_files(report_key)');
  await run(db, 'CREATE INDEX IF NOT EXISTS idx_workspace_report_updated ON workspace_report_files(updated_at DESC)');
  reportsDriveSchemaReady = true;
}

async function getReportsDriveConfig(db, env) {
  let saved = null;
  try {
    const row = await one(db, 'SELECT value_json FROM workspace_settings WHERE key = ?', REPORTS_DRIVE_SETTINGS_KEY);
    if (row && row.value_json) saved = JSON.parse(row.value_json);
  } catch (_) { saved = null; }
  const parsed = parseProposalsDriveFolderInput(
    (saved && (saved.folderUrl || saved.folderId)) ||
    (env && env.REPORTS_DRIVE_FOLDER_ID) ||
    DEFAULT_REPORTS_DRIVE_FOLDER_ID
  ) || { folderId: DEFAULT_REPORTS_DRIVE_FOLDER_ID, folderUrl: DEFAULT_REPORTS_DRIVE_FOLDER_URL };
  return {
    folderId: parsed.folderId,
    folderUrl: parsed.folderUrl,
    poolFolderId: String((saved && saved.poolFolderId) || (env && env.REPORTS_DRIVE_POOL_FOLDER_ID) || DEFAULT_REPORTS_DRIVE_POOL_FOLDER_ID).trim()
  };
}

async function saveReportsDriveConfig(db, patch, userId) {
  const current = await getReportsDriveConfig(db, {});
  const parsed = parseProposalsDriveFolderInput((patch && (patch.folderUrl || patch.folderId)) || current.folderId);
  if (!parsed) {
    const e = new Error('Enter a valid Google Drive folder link or folder ID.');
    e.status = 400;
    throw e;
  }
  const next = {
    folderId: parsed.folderId,
    folderUrl: parsed.folderUrl,
    poolFolderId: current.poolFolderId || DEFAULT_REPORTS_DRIVE_POOL_FOLDER_ID,
    updatedAt: nowISO(),
    updatedBy: userId || ''
  };
  await run(
    db,
    `INSERT INTO workspace_settings (key, value_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    REPORTS_DRIVE_SETTINGS_KEY,
    JSON.stringify(next),
    next.updatedAt
  );
  return next;
}

function publicWorkspaceReportFile(r) {
  if (!r) return null;
  return {
    id: r.id,
    reportKey: r.report_key || '',
    reportType: r.report_type || 'executive',
    title: r.title || '',
    periodLabel: r.period_label || '',
    format: r.format || 'HTML',
    fileName: r.file_name || '',
    driveFileId: r.drive_file_id || '',
    driveFolderId: r.drive_folder_id || '',
    webViewLink: r.web_view_link || '',
    sizeBytes: Number(r.size_bytes) || 0,
    summary: parseSafeJsonObject(r.summary_json),
    createdBy: r.created_by || '',
    createdByName: r.created_by_name || '',
    createdAt: r.created_at || '',
    updatedAt: r.updated_at || ''
  };
}

function buildDriveMultipartGeneric(metadataObj, fileBytes, contentMime) {
  const boundary = 'qs_drive_rep_' + randomBytes(12).toString('hex');
  const enc = new TextEncoder();
  const mime = String(contentMime || 'text/html; charset=utf-8').trim();
  const preamble = enc.encode(
    '--' + boundary + '\r\n' +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadataObj) + '\r\n' +
    '--' + boundary + '\r\n' +
    'Content-Type: ' + mime + '\r\n\r\n'
  );
  const epilogue = enc.encode('\r\n--' + boundary + '--\r\n');
  const combined = new Uint8Array(preamble.length + fileBytes.length + epilogue.length);
  combined.set(preamble, 0);
  combined.set(fileBytes, preamble.length);
  combined.set(epilogue, preamble.length + fileBytes.length);
  return {
    contentType: 'multipart/related; boundary=' + boundary,
    body: combined
  };
}

async function syncReportFileToGoogleDrive(db, env, payload, actor, opts = {}) {
  await ensureReportsDriveTable(db);
  const fetchImpl = opts.fetch || fetch;
  const config = await getReportsDriveConfig(db, env);
  const folderId = config.folderId;
  const folderUrl = config.folderUrl;
  const poolFolderId = config.poolFolderId || DEFAULT_REPORTS_DRIVE_POOL_FOLDER_ID;
  const reportType = cleanDriveFilenamePart(payload.reportType || 'executive', 'executive', 32).toLowerCase().replace(/\s+/g, '_');
  const format = String(payload.format || 'HTML').toUpperCase() === 'CSV' ? 'CSV' : 'HTML';
  const ext = format === 'CSV' ? '.csv' : '.html';
  const contentMime = format === 'CSV' ? 'text/csv; charset=utf-8' : 'text/html; charset=utf-8';
  const baseTitle = cleanDriveFilenamePart(payload.title || 'KTM Solar Report', 'KTM Solar Report', 64).replace(/\s+/g, '_');
  const periodClean = cleanDriveFilenamePart(payload.periodLabel || formatIstDateDDMMYYYY(), 'Current', 28).replace(/\s+/g, '-');
  const isSnapshot = String(payload.mode || '').toLowerCase() === 'snapshot';
  const reportKey = isSnapshot
    ? (reportType + '_' + format.toLowerCase() + '_' + Date.now())
    : String(payload.reportKey || (reportType + '_' + periodClean.toLowerCase() + '_' + format.toLowerCase())).slice(0, 100);
  const rawName = String(payload.fileName || '').trim();
  const fileName = rawName
    ? (rawName.toLowerCase().endsWith(ext) ? rawName : (rawName + ext))
    : ('KTM_' + baseTitle + '_' + periodClean + '_' + formatIstDateDDMMYYYY() + ext);

  const rawContent = String(payload.content || '');
  if (!rawContent) {
    const e = new Error('Report content is empty.');
    e.status = 400;
    throw e;
  }
  const fileBytes = new TextEncoder().encode(rawContent);
  if (fileBytes.length > MAX_REPORT_UPLOAD_BYTES) {
    const e = new Error('Report payload exceeds maximum upload size (12 MB).');
    e.status = 413;
    throw e;
  }

  const existingRow = !isSnapshot
    ? await one(db, 'SELECT * FROM workspace_report_files WHERE report_key = ? ORDER BY updated_at DESC LIMIT 1', reportKey)
    : null;

  /* Test / local mock mode when REPORTS_MOCK_DRIVE=1 */
  if (env && String(env.REPORTS_MOCK_DRIVE || '') === '1') {
    const stamp = nowISO();
    const id = existingRow ? existingRow.id : uid('rep');
    const mockDriveId = existingRow ? existingRow.drive_file_id : ('mock_drv_' + uid('f'));
    const webViewLink = 'https://drive.google.com/file/d/' + mockDriveId + '/view';
    const summaryStr = JSON.stringify(parseSafeJsonObject(payload.summary));
    if (existingRow) {
      await run(
        db,
        `UPDATE workspace_report_files SET title = ?, period_label = ?, format = ?, file_name = ?, size_bytes = ?, summary_json = ?, updated_at = ? WHERE id = ?`,
        String(payload.title || baseTitle).slice(0, 160), String(payload.periodLabel || '').slice(0, 80), format, fileName,
        fileBytes.length, summaryStr, stamp, existingRow.id
      );
    } else {
      await run(
        db,
        `INSERT INTO workspace_report_files (
          id, report_key, report_type, title, period_label, format, file_name,
          drive_file_id, drive_folder_id, web_view_link, size_bytes, summary_json,
          created_by, created_by_name, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, reportKey, reportType, String(payload.title || baseTitle).slice(0, 160), String(payload.periodLabel || '').slice(0, 80),
        format, fileName, mockDriveId, folderId, webViewLink, fileBytes.length, summaryStr,
        (actor && actor.id) || '', (actor && (actor.name || actor.email)) || 'Team', stamp, stamp
      );
    }
    const saved = await one(db, 'SELECT * FROM workspace_report_files WHERE id = ?', id);
    return { ok: true, synced: true, action: existingRow ? 'updated' : 'created', folderId, folderUrl, webViewLink, report: publicWorkspaceReportFile(saved) };
  }

  const sa = parseDriveServiceAccount(env);
  if (!sa) {
    return {
      ok: false,
      synced: false,
      reason: 'NO_SERVICE_ACCOUNT',
      error: 'Google Drive service account is not configured on this server.',
      folderId,
      folderUrl
    };
  }

  let token;
  try {
    token = await mintProposalsDriveToken(sa, fetchImpl);
  } catch (err) {
    return {
      ok: false,
      synced: false,
      reason: 'DRIVE_AUTH_FAILED',
      error: err.message || 'Could not authenticate with Google Drive.',
      folderId,
      folderUrl
    };
  }

  const authHeaders = { Authorization: 'Bearer ' + token };
  let targetFileId = '';
  let targetWebViewLink = '';

  if (existingRow && existingRow.drive_file_id && existingRow.drive_folder_id === folderId) {
    const checkRes = await fetchImpl(
      'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(existingRow.drive_file_id) +
      '?supportsAllDrives=true&fields=id,name,trashed,webViewLink',
      { headers: authHeaders, signal: driveAbortSignal(10000) }
    ).catch(() => null);
    if (checkRes && checkRes.ok) {
      const meta = await checkRes.json().catch(() => ({}));
      if (meta && meta.id && !meta.trashed) {
        targetFileId = meta.id;
        targetWebViewLink = meta.webViewLink || existingRow.web_view_link || '';
      }
    }
  }

  if (!targetFileId && !isSnapshot) {
    const q = "'" + escapeDriveQueryStr(folderId) + "' in parents and trashed = false and (" +
      "appProperties has { key='qsReportKey' and value='" + escapeDriveQueryStr(reportKey) + "' } or " +
      "name = '" + escapeDriveQueryStr(fileName) + "')";
    const sRes = await fetchImpl(
      'https://www.googleapis.com/drive/v3/files?q=' + encodeURIComponent(q) +
      '&supportsAllDrives=true&includeItemsFromAllDrives=true&orderBy=modifiedTime%20desc&pageSize=5&fields=files(id,name,webViewLink)',
      { headers: authHeaders, signal: driveAbortSignal(10000) }
    ).catch(() => null);
    if (sRes && sRes.ok) {
      const sData = await sRes.json().catch(() => ({}));
      if (Array.isArray(sData.files) && sData.files[0]) {
        targetFileId = sData.files[0].id;
        targetWebViewLink = sData.files[0].webViewLink || '';
      }
    }
  }

  const appProperties = {
    qsReportKey: reportKey.slice(0, 100),
    qsReportType: reportType.slice(0, 60)
  };

  let finalMeta = null;
  let action = targetFileId ? 'updated' : 'created';

  if (targetFileId) {
    const mp = buildDriveMultipartGeneric({ name: fileName, mimeType: format === 'CSV' ? 'text/csv' : 'text/html', appProperties }, fileBytes, contentMime);
    const patchRes = await fetchImpl(
      'https://www.googleapis.com/upload/drive/v3/files/' + encodeURIComponent(targetFileId) +
      '?uploadType=multipart&supportsAllDrives=true&fields=id,name,webViewLink,modifiedTime',
      {
        method: 'PATCH',
        headers: { ...authHeaders, 'Content-Type': mp.contentType },
        body: mp.body,
        signal: driveAbortSignal(45000)
      }
    );
    if (patchRes.ok) {
      finalMeta = await patchRes.json().catch(() => ({ id: targetFileId, name: fileName }));
    } else {
      const errBody = await patchRes.json().catch(() => ({}));
      return {
        ok: false,
        synced: false,
        reason: 'DRIVE_UPDATE_FAILED',
        error: (errBody.error && errBody.error.message) || ('Google Drive report update failed (' + patchRes.status + ')'),
        folderId,
        folderUrl
      };
    }
  } else {
    const mp = buildDriveMultipartGeneric({
      name: fileName,
      parents: [folderId],
      mimeType: format === 'CSV' ? 'text/csv' : 'text/html',
      appProperties
    }, fileBytes, contentMime);
    const createRes = await fetchImpl(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,webViewLink,modifiedTime',
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': mp.contentType },
        body: mp.body,
        signal: driveAbortSignal(45000)
      }
    );
    if (createRes.ok) {
      finalMeta = await createRes.json().catch(() => ({}));
    } else {
      const errBody = await createRes.json().catch(() => ({}));
      const errMsg = String((errBody.error && errBody.error.message) || '');
      const quotaErr = createRes.status === 403 && (/storageQuotaExceeded|do not have storage quota/i.test(errMsg) || JSON.stringify(errBody).includes('storageQuotaExceeded'));
      let slotClaimError = '';
      if (quotaErr) {
        const candidateParents = [folderId];
        if (poolFolderId && poolFolderId !== folderId) candidateParents.push(poolFolderId);
        let slotFile = null;
        let slotParentId = '';
        for (const parentCandidate of candidateParents) {
          const slotQ = "'" + escapeDriveQueryStr(parentCandidate) + "' in parents and trashed = false and (name contains '__qs_report_slot_' or name contains '__qs_slot_')";
          const slotRes = await fetchImpl(
            'https://www.googleapis.com/drive/v3/files?q=' + encodeURIComponent(slotQ) +
            '&supportsAllDrives=true&includeItemsFromAllDrives=true&orderBy=createdTime%20asc&pageSize=1&fields=files(id,name,webViewLink)',
            { headers: authHeaders, signal: driveAbortSignal(10000) }
          ).catch(() => null);
          const slotData = slotRes && slotRes.ok ? await slotRes.json().catch(() => ({})) : {};
          const found = Array.isArray(slotData.files) && slotData.files[0];
          if (found && found.id) {
            slotFile = found;
            slotParentId = parentCandidate;
            break;
          }
        }
        if (slotFile && slotFile.id) {
          let movedAlready = !slotParentId || slotParentId === folderId;
          if (!movedAlready) {
            const moveRes = await fetchImpl(
              'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(slotFile.id) +
              '?supportsAllDrives=true&addParents=' + encodeURIComponent(folderId) +
              '&removeParents=' + encodeURIComponent(slotParentId) + '&fields=id,parents',
              {
                method: 'PATCH',
                headers: { ...authHeaders, 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: fileName, appProperties }),
                signal: driveAbortSignal(15000)
              }
            ).catch(() => null);
            if (moveRes && moveRes.ok) movedAlready = true;
          }
          const slotMp = buildDriveMultipartGeneric({ name: fileName, mimeType: format === 'CSV' ? 'text/csv' : 'text/html', appProperties }, fileBytes, contentMime);
          const moveQuery = !movedAlready && slotParentId && slotParentId !== folderId
            ? '&addParents=' + encodeURIComponent(folderId) + '&removeParents=' + encodeURIComponent(slotParentId)
            : '';
          const claimRes = await fetchImpl(
            'https://www.googleapis.com/upload/drive/v3/files/' + encodeURIComponent(slotFile.id) +
            '?uploadType=multipart&supportsAllDrives=true' + moveQuery + '&fields=id,name,webViewLink,modifiedTime',
            {
              method: 'PATCH',
              headers: { ...authHeaders, 'Content-Type': slotMp.contentType },
              body: slotMp.body,
              signal: driveAbortSignal(45000)
            }
          ).catch(() => null);
          if (claimRes && claimRes.ok) {
            finalMeta = await claimRes.json().catch(() => ({ id: slotFile.id, name: fileName }));
            action = 'created';
          } else if (claimRes) {
            const claimErr = await claimRes.json().catch(() => ({}));
            slotClaimError = String((claimErr.error && claimErr.error.message) || ('slot upload HTTP ' + claimRes.status));
          }
        } else {
          slotClaimError = 'No free report sync slots left in .qs-report-sync-pool';
        }
      }
      if (!finalMeta) {
        return {
          ok: false,
          synced: false,
          reason: quotaErr ? 'DRIVE_SA_STORAGE_QUOTA' : 'DRIVE_CREATE_FAILED',
          error: slotClaimError ? (errMsg + ' | ' + slotClaimError) : (errMsg || 'Google Drive upload failed'),
          folderId,
          folderUrl
        };
      }
    }
  }

  const stamp = nowISO();
  const savedFileId = String(finalMeta.id || targetFileId);
  const webViewLink = finalMeta.webViewLink || targetWebViewLink || ('https://drive.google.com/file/d/' + savedFileId + '/view');
  const summaryStr = JSON.stringify(parseSafeJsonObject(payload.summary));
  const rowId = existingRow ? existingRow.id : uid('rep');
  if (existingRow) {
    await run(
      db,
      `UPDATE workspace_report_files SET
        title = ?, period_label = ?, format = ?, file_name = ?, drive_file_id = ?, drive_folder_id = ?,
        web_view_link = ?, size_bytes = ?, summary_json = ?, updated_at = ?
       WHERE id = ?`,
      String(payload.title || baseTitle).slice(0, 160),
      String(payload.periodLabel || '').slice(0, 80),
      format, fileName, savedFileId, folderId, webViewLink, fileBytes.length, summaryStr, stamp, existingRow.id
    );
  } else {
    await run(
      db,
      `INSERT INTO workspace_report_files (
        id, report_key, report_type, title, period_label, format, file_name,
        drive_file_id, drive_folder_id, web_view_link, size_bytes, summary_json,
        created_by, created_by_name, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      rowId, reportKey, reportType,
      String(payload.title || baseTitle).slice(0, 160),
      String(payload.periodLabel || '').slice(0, 80),
      format, fileName, savedFileId, folderId, webViewLink, fileBytes.length, summaryStr,
      (actor && actor.id) || '', (actor && (actor.name || actor.email)) || 'Team', stamp, stamp
    );
  }
  const savedRow = await one(db, 'SELECT * FROM workspace_report_files WHERE id = ?', rowId);
  return {
    ok: true,
    synced: true,
    action,
    fileId: savedFileId,
    fileName,
    folderId,
    folderUrl,
    webViewLink,
    report: publicWorkspaceReportFile(savedRow)
  };
}

async function recycleReportSlotInGoogleDrive(db, env, reportRow) {
  if (!reportRow || !reportRow.drive_file_id || String(reportRow.drive_file_id).startsWith('mock_drv_')) return;
  try {
    const sa = parseDriveServiceAccount(env);
    if (!sa) return;
    const config = await getReportsDriveConfig(db, env);
    const poolFolderId = config.poolFolderId || DEFAULT_REPORTS_DRIVE_POOL_FOLDER_ID;
    const curFolderId = reportRow.drive_folder_id || config.folderId;
    const token = await mintProposalsDriveToken(sa, fetch);
    const recycledBytes = new TextEncoder().encode('<!doctype html><title>KTM Report Slot</title>');
    const slotName = '__qs_report_slot_recycled_' + Date.now() + '.html';
    const mp = buildDriveMultipartGeneric({ name: slotName, mimeType: 'text/html', appProperties: { qsReportKey: '', qsReportType: '' } }, recycledBytes, 'text/html; charset=utf-8');
    const moveQ = (poolFolderId && curFolderId && poolFolderId !== curFolderId)
      ? ('&addParents=' + encodeURIComponent(poolFolderId) + '&removeParents=' + encodeURIComponent(curFolderId))
      : '';
    await fetch(
      'https://www.googleapis.com/upload/drive/v3/files/' + encodeURIComponent(reportRow.drive_file_id) +
      '?uploadType=multipart&supportsAllDrives=true' + moveQ,
      {
        method: 'PATCH',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': mp.contentType },
        body: mp.body,
        signal: driveAbortSignal(15000)
      }
    ).catch(() => null);
  } catch (_) {}
}

/* ---------------- AMC field photos -> Google Drive ----------------
   Every photo an engineer attaches to a visit is also saved as an image file in
   the company Drive folder "KTM Field Photos". The copy in the database stays:
   the dashboard and the field app read it, and a later retry is made from it.

   Who uploads:
   1. The company Google account, when its sign-in is configured as the secrets
      GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET and
      GOOGLE_OAUTH_REFRESH_TOKEN. There is no limit then.
   2. Otherwise the service account. Google gives a service account no storage
      in a personal Drive, so it cannot create a file with content. It takes an
      empty file that a person made in the pool folder (a "slot"), writes the
      photo into it and moves it to the photo folder. One slot per photo; when
      none is left the photo waits, and nothing is lost.

   Only one upload run works at a time. It holds a lease row, so two requests
   never fill the same slot. A run is short and is started in the background:
   after a visit update with photos, and from the work-list request when
   something waits. After a fault that will not go away by itself it pauses. */
const DEFAULT_FIELD_PHOTOS_DRIVE_FOLDER_ID = '1WzBad32QNnY_QE0ZedaKRFelGeQkXpOb';
const DEFAULT_FIELD_PHOTOS_DRIVE_POOL_FOLDER_ID = '1ql9h_kYPQ_w4BbnwGbvY0pTuO4lhwU7x';
const FIELD_PHOTO_SLOT_PREFIX = '__qs_photo_slot_';
const FIELD_PHOTOS_LEASE_MS = 120 * 1000;
const FIELD_PHOTOS_RUN_BUDGET_MS = 20 * 1000;
const FIELD_PHOTOS_MAX_PER_RUN = 8;
const FIELD_PHOTOS_MAX_ATTEMPTS = 5;
const FIELD_PHOTOS_POLL_GAP_MS = 60 * 1000;
const FIELD_PHOTOS_SEED_BATCH = 40;
const FIELD_PHOTOS_DDL = [
  `CREATE TABLE IF NOT EXISTS amc_photo_drive_files (
    entry_id      TEXT NOT NULL,
    photo_index   INTEGER NOT NULL,
    status        TEXT NOT NULL DEFAULT 'pending',
    drive_file_id TEXT NOT NULL DEFAULT '',
    file_name     TEXT NOT NULL DEFAULT '',
    web_view_link TEXT NOT NULL DEFAULT '',
    error         TEXT NOT NULL DEFAULT '',
    attempts      INTEGER NOT NULL DEFAULT 0,
    entry_at      TEXT NOT NULL DEFAULT '',
    updated_at    TEXT NOT NULL,
    PRIMARY KEY (entry_id, photo_index)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_amc_photo_drive_status ON amc_photo_drive_files(status, entry_at)',
  `CREATE TABLE IF NOT EXISTS amc_photo_drive_state (
    id             INTEGER PRIMARY KEY CHECK (id = 1),
    lease_until    TEXT NOT NULL DEFAULT '',
    cooldown_until TEXT NOT NULL DEFAULT '',
    seeded_at      TEXT NOT NULL DEFAULT '',
    last_run_at    TEXT NOT NULL DEFAULT '',
    last_synced_at TEXT NOT NULL DEFAULT '',
    last_error     TEXT NOT NULL DEFAULT '',
    last_error_at  TEXT NOT NULL DEFAULT '',
    slots_only     INTEGER NOT NULL DEFAULT 0
  )`,
  'INSERT OR IGNORE INTO amc_photo_drive_state (id) VALUES (1)'
];
const fieldPhotosSchemaReady = new WeakSet();
const driveUserTokenCache = { key: '', token: '', expiresAt: 0 };
let fieldPhotosLastPollMs = 0;

function fieldPhotosDriveConfig(env) {
  const pick = (value, fallback) => {
    const s = String(value || '').trim();
    return /^[A-Za-z0-9_-]{10,200}$/.test(s) ? s : fallback;
  };
  const folderId = pick(env && env.GOOGLE_DRIVE_PHOTO_FOLDER_ID, DEFAULT_FIELD_PHOTOS_DRIVE_FOLDER_ID);
  return {
    folderId,
    folderUrl: 'https://drive.google.com/drive/folders/' + folderId,
    poolFolderId: pick(env && env.FIELD_PHOTOS_DRIVE_POOL_FOLDER_ID, DEFAULT_FIELD_PHOTOS_DRIVE_POOL_FOLDER_ID)
  };
}

function driveUserOAuthConfig(env) {
  const clientId = String((env && env.GOOGLE_OAUTH_CLIENT_ID) || '').trim();
  const clientSecret = String((env && env.GOOGLE_OAUTH_CLIENT_SECRET) || '').trim();
  const refreshToken = String((env && env.GOOGLE_OAUTH_REFRESH_TOKEN) || '').trim();
  return clientId && clientSecret && refreshToken ? { clientId, clientSecret, refreshToken } : null;
}

/* 'user' = the company account uploads, 'service_account' = slots, 'off' = no Drive access at all. */
function fieldPhotosDriveMode(env) {
  if (env && env.FIELD_PHOTOS_DRIVE_DISABLED === '1') return 'off';
  if (driveUserOAuthConfig(env)) return 'user';
  if (parseDriveServiceAccount(env)) return 'service_account';
  return 'off';
}

async function mintDriveUserToken(cfg, fetchImpl) {
  const cacheKey = cfg.clientId + '|' + createHash('sha256').update(cfg.refreshToken).digest('hex').slice(0, 16);
  if (driveUserTokenCache.key === cacheKey && driveUserTokenCache.token && driveUserTokenCache.expiresAt > Date.now()) {
    return driveUserTokenCache.token;
  }
  const res = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    signal: driveAbortSignal(12000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      refresh_token: cfg.refreshToken,
      grant_type: 'refresh_token'
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error('Google sign-in for Drive failed (' + res.status + '): ' + (data.error_description || data.error || 'unknown'));
  }
  driveUserTokenCache.key = cacheKey;
  driveUserTokenCache.token = data.access_token;
  driveUserTokenCache.expiresAt = Date.now() + Math.max(60, Number(data.expires_in || 3600) - 300) * 1000;
  return data.access_token;
}

async function ensureFieldPhotosTable(db) {
  if (fieldPhotosSchemaReady.has(db)) return;
  for (const sql of FIELD_PHOTOS_DDL) await run(db, sql);
  fieldPhotosSchemaReady.add(db);
}

/* Photos are named so that the folder sorts by site, then by day:
   S-011_P-P-Bafna-158-KW_2026-12-15_1047_After.jpg (date and time in IST). */
function buildFieldPhotoFileName(meta) {
  const at = new Date(meta && meta.at ? meta.at : Date.now());
  const ist = new Date((Number.isFinite(at.getTime()) ? at.getTime() : Date.now()) + 330 * 60 * 1000);
  const two = (n) => String(n).padStart(2, '0');
  const date = ist.getUTCFullYear() + '-' + two(ist.getUTCMonth() + 1) + '-' + two(ist.getUTCDate());
  const time = two(ist.getUTCHours()) + two(ist.getUTCMinutes());
  const code = String((meta && meta.siteCode) || '').replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'SITE';
  const site = String((meta && meta.siteName) || '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'Site';
  const label = String((meta && meta.label) || '').replace(/[^A-Za-z]+/g, '') || 'Site';
  const n = (Number(meta && meta.index) || 0) + 1;
  const mime = String((meta && meta.mime) || '');
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  return code + '_' + site + '_' + date + '_' + time + '_' + label + (n > 1 ? '-' + n : '') + '.' + ext;
}

function decodeFieldPhotoDataUrl(dataUrl) {
  const m = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(String(dataUrl || '').trim());
  if (!m) return null;
  const mime = m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase();
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > 6 * 1024 * 1024) return null;
  return { mime, bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) };
}

async function driveErrorText(res) {
  const body = res ? await res.json().catch(() => ({})) : {};
  const message = String((body && body.error && (body.error.message || body.error_description)) || '');
  return { message: message || (res ? 'HTTP ' + res.status : 'no answer'), raw: JSON.stringify(body || {}) };
}

/* One photo. Returns { ok: true, fileId, webViewLink, fileName, via } or
   { ok: false, reason, error, stop }. stop = the same fault will meet every
   other photo too, so the run ends and nothing is counted against this one. */
async function uploadFieldPhotoToDrive(env, auth, photo, meta, opts = {}) {
  const fetchImpl = opts.fetch || fetch;
  const cfg = fieldPhotosDriveConfig(env);
  const authHeaders = { Authorization: 'Bearer ' + auth.token };
  const fileName = buildFieldPhotoFileName(Object.assign({}, meta, { mime: photo.mime }));
  const appProperties = {
    qsSource: 'ktm-field',
    qsEntryId: String(meta.entryId || ''),
    qsPhotoIndex: String(Number(meta.index) || 0),
    qsSiteCode: String(meta.siteCode || '').slice(0, 60)
  };
  const description = [
    [meta.siteCode, meta.siteName].filter(Boolean).join(' '),
    meta.action || '',
    meta.byName ? 'by ' + meta.byName : '',
    meta.caption || ''
  ].filter(Boolean).join(' · ').slice(0, 400);
  const fileFields = 'id,name,webViewLink,size';
  const done = (file, via) => ({
    ok: true,
    fileId: String(file.id),
    fileName: file.name || fileName,
    webViewLink: file.webViewLink || ('https://drive.google.com/file/d/' + file.id + '/view'),
    via
  });
  const uploadInto = async (fileId, moveQuery) => {
    const mp = buildDriveMultipartGeneric({ name: fileName, mimeType: photo.mime, description, appProperties }, photo.bytes, photo.mime);
    return fetchImpl(
      'https://www.googleapis.com/upload/drive/v3/files/' + encodeURIComponent(fileId) +
      '?uploadType=multipart&supportsAllDrives=true' + (moveQuery || '') + '&fields=' + fileFields,
      { method: 'PATCH', headers: { ...authHeaders, 'Content-Type': mp.contentType }, body: mp.body, signal: driveAbortSignal(20000) }
    ).catch(() => null);
  };

  /* 1. Already there? A run can end after the upload and before the note in the
        database. A file with our marks and no content is a slot that was moved
        but never filled: it is filled now instead of taking a second one. */
  const q = "'" + escapeDriveQueryStr(cfg.folderId) + "' in parents and trashed = false and " +
    "appProperties has { key='qsEntryId' and value='" + escapeDriveQueryStr(appProperties.qsEntryId) + "' } and " +
    "appProperties has { key='qsPhotoIndex' and value='" + escapeDriveQueryStr(appProperties.qsPhotoIndex) + "' }";
  const seenRes = await fetchImpl(
    'https://www.googleapis.com/drive/v3/files?q=' + encodeURIComponent(q) +
    '&supportsAllDrives=true&includeItemsFromAllDrives=true&pageSize=5&fields=files(' + fileFields + ')',
    { headers: authHeaders, signal: driveAbortSignal(10000) }
  ).catch(() => null);
  if (!seenRes) return { ok: false, reason: 'DRIVE_UNREACHABLE', error: 'Google Drive did not answer.', stop: true };
  if (!seenRes.ok) {
    const e = await driveErrorText(seenRes);
    return {
      ok: false,
      reason: seenRes.status === 401 ? 'DRIVE_AUTH_FAILED' : seenRes.status === 404 ? 'DRIVE_FOLDER_NOT_FOUND' : 'DRIVE_LIST_FAILED',
      error: e.message,
      stop: true
    };
  }
  const seen = await seenRes.json().catch(() => ({}));
  const seenFiles = Array.isArray(seen.files) ? seen.files : [];
  const filled = seenFiles.find((f) => f && f.id && Number(f.size || 0) > 0);
  if (filled) return done(filled, 'found');
  const hollow = seenFiles.find((f) => f && f.id);
  if (hollow) {
    const res = await uploadInto(hollow.id, '');
    if (res && res.ok) return done(await res.json().catch(() => ({ id: hollow.id })), 'refilled');
    const e = await driveErrorText(res);
    return { ok: false, reason: 'DRIVE_SLOT_FAILED', error: e.message, stop: true };
  }

  /* 2. Create the file. The company account can; a service account cannot. */
  if (!opts.slotsOnly) {
    const mp = buildDriveMultipartGeneric(
      { name: fileName, parents: [cfg.folderId], mimeType: photo.mime, description, appProperties },
      photo.bytes, photo.mime
    );
    const res = await fetchImpl(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=' + fileFields,
      { method: 'POST', headers: { ...authHeaders, 'Content-Type': mp.contentType }, body: mp.body, signal: driveAbortSignal(20000) }
    ).catch(() => null);
    if (!res) return { ok: false, reason: 'DRIVE_UNREACHABLE', error: 'Google Drive did not answer.', stop: true };
    if (res.ok) {
      const created = await res.json().catch(() => ({}));
      if (created && created.id) return done(created, 'created');
      return { ok: false, reason: 'DRIVE_CREATE_FAILED', error: 'Google Drive returned no file id.', stop: false };
    }
    const e = await driveErrorText(res);
    const noStorage = res.status === 403 && (/storageQuotaExceeded|do not have storage quota/i.test(e.message) || e.raw.includes('storageQuotaExceeded'));
    if (!noStorage) {
      return {
        ok: false,
        reason: res.status === 401 ? 'DRIVE_AUTH_FAILED' : res.status === 404 ? 'DRIVE_FOLDER_NOT_FOUND' : 'DRIVE_CREATE_FAILED',
        error: e.message,
        stop: res.status === 401 || res.status === 403 || res.status === 404 || res.status === 429 || res.status >= 500
      };
    }
    if (auth.mode === 'user') {
      return { ok: false, reason: 'DRIVE_STORAGE_FULL', error: 'The Google account has no storage left. ' + e.message, stop: true };
    }
  }

  /* 3. Service account: fill an empty file from the pool and move it over.
        Same two requests as the proposal and report sync. */
  const slotQ = "'" + escapeDriveQueryStr(cfg.poolFolderId) + "' in parents and trashed = false and name contains '" + FIELD_PHOTO_SLOT_PREFIX + "'";
  const slotRes = await fetchImpl(
    'https://www.googleapis.com/drive/v3/files?q=' + encodeURIComponent(slotQ) +
    '&supportsAllDrives=true&includeItemsFromAllDrives=true&orderBy=createdTime%20asc&pageSize=1&fields=files(id,name)',
    { headers: authHeaders, signal: driveAbortSignal(10000) }
  ).catch(() => null);
  if (!slotRes || !slotRes.ok) {
    const e = await driveErrorText(slotRes);
    return { ok: false, reason: 'DRIVE_POOL_UNREADABLE', error: e.message, stop: true, slotsOnly: true };
  }
  const slotData = await slotRes.json().catch(() => ({}));
  const slot = Array.isArray(slotData.files) && slotData.files[0];
  if (!slot || !slot.id) {
    return {
      ok: false,
      reason: 'NO_FREE_SLOT',
      error: 'No empty photo file is left in the Drive pool folder. Photos wait in the database until more are added or the company Google account is connected.',
      stop: true,
      slotsOnly: true
    };
  }
  const moveParams = '&addParents=' + encodeURIComponent(cfg.folderId) + '&removeParents=' + encodeURIComponent(cfg.poolFolderId);
  const moveRes = await fetchImpl(
    'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(slot.id) + '?supportsAllDrives=true' + moveParams + '&fields=id,parents',
    {
      method: 'PATCH',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: fileName, description, appProperties }),
      signal: driveAbortSignal(15000)
    }
  ).catch(() => null);
  const moved = Boolean(moveRes && moveRes.ok);
  const claimRes = await uploadInto(slot.id, moved ? '' : moveParams);
  if (claimRes && claimRes.ok) {
    const out = done(await claimRes.json().catch(() => ({ id: slot.id })), 'slot');
    out.slotsOnly = true;
    return out;
  }
  const e = await driveErrorText(claimRes);
  return { ok: false, reason: 'DRIVE_SLOT_FAILED', error: e.message, stop: true, slotsOnly: true };
}

/* Lists the photos of work entries that have no row yet, newest first. New
   entries get their rows when they are saved; this covers the photos taken
   before the Drive copy existed and any entry whose rows were not written. */
async function seedFieldPhotoRows(db, limit) {
  /* Entries saved since the count column exist are found by the number alone;
     only older ones need a look at their photos. */
  const counted = amcPhotoCountReady.has(db);
  const rows = await all(
    db,
    `SELECT e.id, e.at,
            ${counted ? 'COALESCE(e.photo_count, ' : '('}CASE WHEN e.photos_json IS NULL OR e.photos_json IN ('', '[]') THEN 0
                 ELSE COALESCE(json_array_length(e.photos_json), 0) END) AS n
       FROM amc_work_entries e
      WHERE NOT EXISTS (SELECT 1 FROM amc_photo_drive_files f WHERE f.entry_id = e.id)
        AND ${counted ? "(e.photo_count > 0 OR (e.photo_count IS NULL AND e.photos_json NOT IN ('', '[]')))" : "e.photos_json NOT IN ('', '[]')"}
      ORDER BY e.at DESC
      LIMIT ?`,
    limit
  );
  for (const r of rows) await enqueueFieldPhotoRows(db, r.id, Number(r.n) || 0, r.at);
  return rows.length;
}

async function enqueueFieldPhotoRows(db, entryId, count, entryAt) {
  await ensureFieldPhotosTable(db);
  const n = Math.min(6, Math.max(0, Number(count) || 0));
  if (!n) return;
  const ts = nowISO();
  const stmts = [];
  for (let i = 0; i < n; i += 1) {
    stmts.push(db.prepare(
      `INSERT OR IGNORE INTO amc_photo_drive_files (entry_id, photo_index, status, entry_at, updated_at)
       VALUES (?, ?, 'pending', ?, ?)`
    ).bind(entryId, i, entryAt || ts, ts));
  }
  await db.batch(stmts);
}

/* One upload run. opts.force = also run during a pause (the "Sync now" button).
   opts.poll = called from a plain read; it must cost next to nothing when
   there is no work, so it looks before it takes the lease. */
async function drainFieldPhotosToDrive(db, env, opts = {}) {
  const mode = fieldPhotosDriveMode(env);
  if (mode === 'off') return { ran: false, reason: 'NOT_CONFIGURED' };
  const fetchImpl = opts.fetch || (env && env.FIELD_PHOTOS_FETCH) || fetch;
  await ensureFieldPhotosTable(db);
  const startedMs = Date.now();
  const now = new Date(startedMs).toISOString();
  /* Entries whose rows were never written are looked for once a day. */
  const dayAgo = new Date(startedMs - 24 * 3600 * 1000).toISOString();
  const waitingSql = "SELECT entry_id, photo_index, attempts FROM amc_photo_drive_files " +
    "WHERE status = 'pending' OR (status = 'failed' AND attempts < ?) " +
    'ORDER BY entry_at DESC, entry_id ASC, photo_index ASC LIMIT ?';

  if (opts.poll) {
    const st = await one(db, 'SELECT seeded_at, cooldown_until, lease_until FROM amc_photo_drive_state WHERE id = 1');
    if (st && (st.lease_until > now || st.cooldown_until > now)) return { ran: false, reason: 'BUSY_OR_PAUSED' };
    if (st && st.seeded_at > dayAgo) {
      const any = await all(db, waitingSql, FIELD_PHOTOS_MAX_ATTEMPTS, 1);
      if (!any.length) return { ran: false, reason: 'NOTHING_WAITING' };
    }
  }

  const lease = await run(
    db,
    'UPDATE amc_photo_drive_state SET lease_until = ? WHERE id = 1 AND lease_until < ? AND (cooldown_until < ? OR ? = 1)',
    new Date(startedMs + FIELD_PHOTOS_LEASE_MS).toISOString(), now, now, opts.force ? 1 : 0
  );
  if (!(lease && lease.meta && Number(lease.meta.changes) > 0)) return { ran: false, reason: 'BUSY_OR_PAUSED' };

  const out = { ran: true, mode, uploaded: 0, failed: 0, listed: 0, stopped: '', error: '' };
  let fault = null;
  let slotsOnly = false;
  let seededAll = false;
  try {
    const state = await one(db, 'SELECT seeded_at, slots_only FROM amc_photo_drive_state WHERE id = 1');
    slotsOnly = mode === 'service_account' && Boolean(state && Number(state.slots_only));
    if (!(state && state.seeded_at > dayAgo)) {
      out.listed = await seedFieldPhotoRows(db, FIELD_PHOTOS_SEED_BATCH);
      seededAll = out.listed < FIELD_PHOTOS_SEED_BATCH;
    }

    const limit = Math.max(1, Math.min(FIELD_PHOTOS_MAX_PER_RUN, Number(opts.limit) || FIELD_PHOTOS_MAX_PER_RUN));
    const waiting = await all(db, waitingSql, FIELD_PHOTOS_MAX_ATTEMPTS, limit);
    if (waiting.length) {
      let auth = null;
      try {
        const user = driveUserOAuthConfig(env);
        auth = user
          ? { token: await mintDriveUserToken(user, fetchImpl), mode: 'user' }
          : { token: await mintProposalsDriveToken(parseDriveServiceAccount(env), fetchImpl), mode: 'service_account' };
      } catch (err) {
        /* No answer from Google is tried again soon. An answer that says no
           (expired sign-in, bad key) needs a person, so the pause is long. */
        const said = (err && err.message) || 'Could not sign in to Google Drive.';
        const noAnswer = Boolean(err) && (err.name === 'AbortError' || err.name === 'TypeError' || /network|fetch failed|aborted|timed? ?out/i.test(said));
        fault = { reason: noAnswer ? 'DRIVE_UNREACHABLE' : 'DRIVE_AUTH_FAILED', error: said, longPause: !noAnswer };
      }
      const entryCache = new Map();
      for (const w of auth ? waiting : []) {
        if (Date.now() - startedMs > FIELD_PHOTOS_RUN_BUDGET_MS) { out.stopped = 'TIME'; break; }
        let entry = entryCache.get(w.entry_id);
        if (entry === undefined) {
          const row = await one(
            db,
            `SELECT e.id, e.kind, e.at, e.by_name, e.photos_json, s.site_code, s.site_name, s.customer_name
               FROM amc_work_entries e LEFT JOIN amc_contracts s ON s.id = e.site_id
              WHERE e.id = ?`,
            w.entry_id
          );
          let photos = [];
          try { photos = row ? JSON.parse(row.photos_json || '[]') : []; } catch (_) { photos = []; }
          entry = row ? { row, photos: Array.isArray(photos) ? photos : [] } : null;
          entryCache.set(w.entry_id, entry);
        }
        const stamp = nowISO();
        if (!entry) {
          /* The visit was deleted in the office: nothing to upload any more. */
          await run(db, 'DELETE FROM amc_photo_drive_files WHERE entry_id = ?', w.entry_id);
          continue;
        }
        const raw = entry.photos[Number(w.photo_index)];
        const photo = raw ? decodeFieldPhotoDataUrl(raw.dataUrl) : null;
        if (!photo) {
          await run(
            db,
            "UPDATE amc_photo_drive_files SET status = 'failed', attempts = ?, error = ?, updated_at = ? WHERE entry_id = ? AND photo_index = ?",
            FIELD_PHOTOS_MAX_ATTEMPTS, 'The stored photo cannot be read.', stamp, w.entry_id, w.photo_index
          );
          out.failed += 1;
          continue;
        }
        const res = await uploadFieldPhotoToDrive(env, auth, photo, {
          entryId: entry.row.id,
          index: Number(w.photo_index),
          at: entry.row.at,
          siteCode: entry.row.site_code || '',
          siteName: entry.row.site_name || entry.row.customer_name || '',
          label: raw.label || 'Site',
          caption: raw.caption || '',
          action: entry.row.kind === 'complete' ? 'Completed' : entry.row.kind === 'start' ? 'Started' : entry.row.kind === 'hold' ? 'On hold' : 'Resumed',
          byName: entry.row.by_name || ''
        }, { fetch: fetchImpl, slotsOnly });
        if (res.slotsOnly) slotsOnly = true;
        if (res.ok) {
          await run(
            db,
            `UPDATE amc_photo_drive_files
                SET status = 'synced', drive_file_id = ?, file_name = ?, web_view_link = ?, error = '', updated_at = ?
              WHERE entry_id = ? AND photo_index = ?`,
            res.fileId, res.fileName, res.webViewLink, stamp, w.entry_id, w.photo_index
          );
          out.uploaded += 1;
          continue;
        }
        if (res.stop) {
          fault = { reason: res.reason, error: res.error, longPause: res.reason === 'NO_FREE_SLOT' || res.reason === 'DRIVE_AUTH_FAILED' || res.reason === 'DRIVE_STORAGE_FULL' || res.reason === 'DRIVE_FOLDER_NOT_FOUND' };
          break;
        }
        await run(
          db,
          "UPDATE amc_photo_drive_files SET status = 'failed', attempts = attempts + 1, error = ?, updated_at = ? WHERE entry_id = ? AND photo_index = ?",
          String(res.reason + ': ' + (res.error || '')).slice(0, 300), stamp, w.entry_id, w.photo_index
        );
        out.failed += 1;
      }
    }
  } catch (err) {
    fault = { reason: 'RUN_FAILED', error: (err && err.message) || 'The photo upload run failed.', longPause: false };
  }

  /* Give the lease back and write down how it went. A fault that needs a
     person (no slot left, sign-in refused) pauses for 30 minutes, any other
     for 5, so a broken setup is not retried on every request. */
  const endedMs = Date.now();
  const ended = new Date(endedMs).toISOString();
  if (fault) { out.stopped = fault.reason; out.error = fault.error || ''; }
  try {
    await run(
      db,
      `UPDATE amc_photo_drive_state
          SET lease_until = '',
              last_run_at = ?,
              seeded_at = CASE WHEN ? = 1 THEN ? ELSE seeded_at END,
              slots_only = ?,
              last_synced_at = CASE WHEN ? > 0 THEN ? ELSE last_synced_at END,
              cooldown_until = ?,
              last_error = ?,
              last_error_at = CASE WHEN ? <> '' THEN ? ELSE last_error_at END
        WHERE id = 1`,
      ended,
      seededAll ? 1 : 0, ended,
      slotsOnly ? 1 : 0,
      out.uploaded, ended,
      fault ? new Date(endedMs + (fault.longPause ? 30 : 5) * 60 * 1000).toISOString() : '',
      fault ? String(fault.reason + ': ' + (fault.error || '')).slice(0, 400) : '',
      fault ? fault.reason : '', ended
    );
  } catch (_) {}
  return out;
}

/* What the office sees: how many photos are in Drive, how many wait, and why. */
async function fieldPhotosDriveStatus(db, env) {
  const mode = fieldPhotosDriveMode(env);
  const cfg = fieldPhotosDriveConfig(env);
  const status = {
    mode,
    configured: mode !== 'off',
    folderUrl: cfg.folderUrl,
    synced: 0,
    waiting: 0,
    failed: 0,
    lastSyncedAt: '',
    lastError: '',
    lastErrorAt: '',
    pausedUntil: ''
  };
  if (mode === 'off') return status;
  try {
    await ensureFieldPhotosTable(db);
    const counts = await all(
      db,
      `SELECT CASE WHEN status = 'synced' THEN 'synced'
                   WHEN status = 'failed' AND attempts >= ? THEN 'failed'
                   ELSE 'waiting' END AS bucket, COUNT(*) AS n
         FROM amc_photo_drive_files GROUP BY bucket`,
      FIELD_PHOTOS_MAX_ATTEMPTS
    );
    for (const c of counts) status[c.bucket] = Number(c.n) || 0;
    const st = await one(db, 'SELECT * FROM amc_photo_drive_state WHERE id = 1');
    if (st) {
      status.lastSyncedAt = st.last_synced_at || '';
      status.lastError = st.last_error || '';
      status.lastErrorAt = st.last_error ? (st.last_error_at || '') : '';
      status.pausedUntil = st.cooldown_until > nowISO() ? st.cooldown_until : '';
    }
  } catch (_) {}
  return status;
}

function renderPublicSolarEnquiryHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>KTM Energy Experts — Free Rooftop Solar & PM Surya Ghar Subsidy Estimate</title>
  <meta name="description" content="Calculate your rooftop solar capacity, PM Surya Ghar ₹78,000 subsidy, monthly savings and book a free engineering site survey with KTM Energy Experts." />
  <link rel="icon" type="image/png" href="/assets/images/ktm-favicon.png" />
  <style>
    :root { --navy:#0b132b; --navy-2:#14213d; --amber:#f97316; --amber-2:#ea580c; --ink:#0f172a; --muted:#475569; --line:#e2e8f0; --bg:#f8fafc; --ok:#059669; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background:var(--bg); color:var(--ink); line-height:1.5; }
    .hero { background:linear-gradient(135deg, #070d1f 0%, #101f42 60%, #1d2d50 100%); color:#fff; padding:28px 20px 64px; border-bottom:4px solid var(--amber); }
    .wrap { max-width:1080px; margin:0 auto; }
    .brand-bar { display:flex; align-items:center; justify-content:space-between; gap:16px; flex-wrap:wrap; margin-bottom:24px; }
    .brand-logo { height:68px; width:auto; object-fit:contain; display:block; }
    .trust-pill { background:rgba(249,115,22,0.16); border:1px solid rgba(249,115,22,0.45); color:#fed7aa; padding:6px 14px; border-radius:999px; font-size:12.5px; font-weight:600; letter-spacing:0.02em; }
    .hero h1 { margin:0 0 10px; font-size:clamp(24px, 4vw, 38px); line-height:1.18; font-weight:800; letter-spacing:-0.02em; }
    .hero p { margin:0; max-width:680px; color:#cbd5e1; font-size:15.5px; }
    .grid { max-width:1080px; margin:-40px auto 48px; padding:0 16px; display:grid; grid-template-columns:1.12fr 0.88fr; gap:22px; align-items:start; }
    @media (max-width:860px) { .grid { grid-template-columns:1fr; margin-top:-28px; } }
    .card { background:#fff; border:1px solid var(--line); border-radius:18px; box-shadow:0 16px 38px rgba(15,23,42,0.08); padding:24px; }
    .card h2 { margin:0 0 6px; font-size:19px; font-weight:800; color:var(--navy); }
    .sub { margin:0 0 18px; font-size:13.5px; color:var(--muted); }
    .form-grid { display:grid; grid-template-columns:1fr 1fr; gap:14px; }
    @media (max-width:560px) { .form-grid { grid-template-columns:1fr; } }
    .full { grid-column:1 / -1; }
    label { display:block; font-size:12.5px; font-weight:700; color:#334155; margin-bottom:5px; }
    input, select, textarea { width:100%; padding:11px 13px; border:1.5px solid #cbd5e1; border-radius:10px; font-size:14.5px; font-family:inherit; color:var(--ink); background:#fff; transition:border-color .15s, box-shadow .15s; }
    input:focus, select:focus, textarea:focus { outline:none; border-color:var(--amber); box-shadow:0 0 0 3px rgba(249,115,22,0.15); }
    .bill-slider-wrap { background:#fff7ed; border:1px solid #fed7aa; border-radius:12px; padding:14px; }
    .bill-head { display:flex; justify-content:space-between; align-items:baseline; gap:12px; margin-bottom:6px; }
    .bill-val { font-size:22px; font-weight:800; color:var(--amber-2); white-space:nowrap; flex-shrink:0; }
    input[type="range"] { padding:0; border:none; background:transparent; accent-color:var(--amber); cursor:pointer; }
    .btn-submit { width:100%; margin-top:16px; padding:14px 20px; border:none; border-radius:12px; background:linear-gradient(135deg, var(--amber) 0%, var(--amber-2) 100%); color:#fff; font-size:15.5px; font-weight:800; cursor:pointer; box-shadow:0 8px 20px rgba(234,88,12,0.28); transition:transform .12s; }
    .btn-submit:hover { transform:translateY(-1px); }
    .btn-submit:disabled { opacity:.65; cursor:wait; }
    .est-card { background:linear-gradient(160deg, #0b132b 0%, #172554 100%); color:#fff; border:none; position:sticky; top:18px; }
    .est-card h2 { color:#fff; }
    .est-card .sub { color:#94a3b8; }
    .est-hero { background:rgba(255,255,255,0.07); border:1px solid rgba(255,255,255,0.14); border-radius:14px; padding:16px; margin-bottom:14px; display:flex; justify-content:space-between; align-items:center; gap:12px; }
    .est-kw { font-size:32px; font-weight:900; color:#fb923c; line-height:1.05; }
    .est-kw small { display:block; font-size:12px; font-weight:600; color:#cbd5e1; margin-top:4px; }
    .est-kpis { display:grid; grid-template-columns:1fr 1fr; gap:10px; }
    .est-kpi { background:rgba(255,255,255,0.06); border:1px solid rgba(255,255,255,0.1); border-radius:12px; padding:12px; }
    .est-kpi span { display:block; font-size:11.5px; color:#94a3b8; text-transform:uppercase; letter-spacing:0.04em; }
    .est-kpi strong { display:block; font-size:18px; font-weight:800; margin-top:3px; color:#fff; }
    .est-kpi.is-green strong { color:#34d399; }
    .est-note { margin-top:14px; font-size:12px; color:#cbd5e1; background:rgba(16,185,129,0.14); border:1px solid rgba(52,211,153,0.35); border-radius:10px; padding:10px 12px; }
    .ok-box { display:none; background:#ecfdf5; border:1.5px solid #34d399; border-radius:14px; padding:20px; margin-top:14px; color:#064e3b; }
    .ok-box.on { display:block; }
    .wa-btn { display:inline-flex; align-items:center; gap:8px; margin-top:12px; background:#16a34a; color:#fff; text-decoration:none; font-weight:700; font-size:14px; padding:10px 16px; border-radius:10px; }
    .hp-field { position:absolute; left:-9999px; opacity:0; pointer-events:none; }
    footer { text-align:center; padding:20px; font-size:12.5px; color:var(--muted); }
    footer a { color:var(--navy); font-weight:600; text-decoration:none; }
  </style>
</head>
<body>
  <header class="hero">
    <div class="wrap">
      <div class="brand-bar">
        <img src="/assets/images/ktm-report-logo-dark.png" alt="KTM Energy Experts" class="brand-logo" />
        <span class="trust-pill">MNRE &amp; PM Surya Ghar Turnkey Solar EPC</span>
      </div>
      <h1>Get Your Instant Rooftop Solar &amp; ₹78,000 Subsidy Estimate</h1>
      <p>Engineered with Tier-1 N-Type TOPCon Bifacial modules, zero-leakage elevated structures &amp; complete DISCOM net-metering by KTM Energy Experts.</p>
    </div>
  </header>

  <main class="grid">
    <section class="card">
      <h2>Book Your Free Solar Site Survey &amp; Custom Proposal</h2>
      <p class="sub">Enter your monthly electricity bill and site details — our engineering team will prepare your exact 3D layout &amp; ROI sheet.</p>
      <form id="solarEnqForm" novalidate>
        <input type="text" name="website_hp" class="hp-field" tabindex="-1" autocomplete="off" />
        <div class="form-grid">
          <div class="full bill-slider-wrap">
            <div class="bill-head">
              <label for="enqBill" style="margin:0">Average Monthly Electricity Bill (₹)</label>
              <span class="bill-val" id="enqBillLabel">₹4,500 / mo</span>
            </div>
            <input type="range" id="enqBillRange" min="1200" max="150000" step="300" value="4500" />
            <input type="number" id="enqBill" name="monthlyBill" min="500" max="5000000" value="4500" style="margin-top:8px" required />
          </div>
          <div>
            <label for="enqName">Full Name *</label>
            <input type="text" id="enqName" name="name" placeholder="e.g. Rajesh Deshmukh" required />
          </div>
          <div>
            <label for="enqPhone">WhatsApp / Mobile Number *</label>
            <input type="tel" id="enqPhone" name="phone" placeholder="10-digit mobile number" required />
          </div>
          <div>
            <label for="enqCategory">Property Type</label>
            <select id="enqCategory" name="category">
              <option value="Residential">Residential Home / Bungalow</option>
              <option value="Society / RWA">Housing Society / RWA Common Meter</option>
              <option value="Commercial">Commercial / Office / Hospital / School</option>
              <option value="Industrial">Industrial / Factory / Cold Storage</option>
            </select>
          </div>
          <div>
            <label for="enqCity">City / Locality *</label>
            <input type="text" id="enqCity" name="city" placeholder="e.g. Baner, Pune" required />
          </div>
          <div>
            <label for="enqRoof">Rooftop Type</label>
            <select id="enqRoof" name="roofType">
              <option value="RCC Flat">RCC Concrete Terrace</option>
              <option value="Elevated Pergola">Elevated High-Rise Terrace Pergola</option>
              <option value="Industrial Metal Shed">Industrial Tin / Metal Shed</option>
              <option value="Tile / Sloped Roof">Mangalore Tile / Sloped Roof</option>
            </select>
          </div>
          <div>
            <label for="enqDiscom">Electricity DISCOM &amp; Phase</label>
            <select id="enqDiscom" name="discom">
              <option value="MSEDCL · Three Phase">MSEDCL (Mahavitaran) · 3-Phase</option>
              <option value="MSEDCL · Single Phase">MSEDCL (Mahavitaran) · 1-Phase</option>
              <option value="Torrent / Adani / Tata">Torrent / Adani / Tata Power</option>
              <option value="Other State DISCOM">Other State DISCOM</option>
            </select>
          </div>
          <div class="full" id="enqCompanyWrap" style="display:none">
            <label for="enqCompany">Society / Company Name</label>
            <input type="text" id="enqCompany" name="company" placeholder="e.g. Green Valley Co-op Housing Society" />
          </div>
          <div class="full">
            <label for="enqNotes">Specific Requirement (Optional)</label>
            <input type="text" id="enqNotes" name="message" placeholder="e.g. Want 8 ft elevated structure so terrace stays usable" />
          </div>
        </div>
        <button type="submit" class="btn-submit" id="enqSubmitBtn">Get Official Quote &amp; Book Free Rooftop Survey →</button>
        <div id="enqErr" style="color:#dc2626;font-size:13px;font-weight:600;margin-top:10px;display:none"></div>
      </form>
      <div class="ok-box" id="enqSuccessBox">
        <strong style="font-size:16px;display:block;margin-bottom:4px" id="enqSuccessTitle">Enquiry Registered!</strong>
        <div id="enqSuccessText" style="font-size:13.5px"></div>
        <a id="enqWaLink" class="wa-btn" href="#" target="_blank" rel="noopener">Share Estimate on WhatsApp</a>
      </div>
    </section>

    <aside class="card est-card">
      <h2>Instant Solar Sizing Preview</h2>
      <p class="sub">Live engineering calculation for Indian solar irradiation (~4.8–5.2 peak sun hours/day)</p>
      <div class="est-hero">
        <div>
          <div class="est-kw"><span id="estKw">3.5</span> kWp<small id="estPanels">6 × 580Wp N-Type TOPCon Bifacial</small></div>
        </div>
        <div style="text-align:right">
          <div style="font-size:11.5px;color:#94a3b8;text-transform:uppercase">Shadow-Free Area</div>
          <div style="font-size:20px;font-weight:800" id="estArea">298 sq.ft</div>
        </div>
      </div>
      <div class="est-kpis">
        <div class="est-kpi">
          <span>Est. EPC Turnkey Cost</span>
          <strong id="estGross">₹2,10,000</strong>
        </div>
        <div class="est-kpi is-green">
          <span id="estSubLabel">PM Surya Ghar Subsidy</span>
          <strong id="estSubsidy">- ₹78,000</strong>
        </div>
        <div class="est-kpi">
          <span>Net Effective Cost</span>
          <strong id="estNet">₹1,32,000</strong>
        </div>
        <div class="est-kpi is-green">
          <span>Annual Bill Savings</span>
          <strong id="estSave">₹51,408 / yr</strong>
        </div>
      </div>
      <div class="est-note" id="estPaybackNote">
        Estimated Payback: <strong>2.6 Years</strong> · 25+ Years Free Clean Power · Zero-Cost EMI &amp; Nationalized Bank Solar Loan assistance available.
      </div>
    </aside>
  </main>

  <footer>
    © KTM Energy Experts · Turnkey Rooftop Solar EPC · <a href="/gallery">View Installed Solar Portfolio</a>
  </footer>

  <script>
    (function () {
      var fmt = function (n) { return '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN'); };
      var billRange = document.getElementById('enqBillRange');
      var billInput = document.getElementById('enqBill');
      var billLabel = document.getElementById('enqBillLabel');
      var catSel = document.getElementById('enqCategory');
      var compWrap = document.getElementById('enqCompanyWrap');

      function calc() {
        var bill = Math.max(500, Number(billInput.value) || 4500);
        var cat = catSel.value;
        compWrap.style.display = cat === 'Residential' ? 'none' : 'block';
        billLabel.textContent = fmt(bill) + ' / mo';
        var tariff = cat === 'Commercial' ? 11.5 : cat === 'Industrial' ? 9.5 : cat === 'Society / RWA' ? 9.0 : 8.5;
        var kw = Math.min(500, Math.max(1, Math.round(((bill / tariff) / 120) * 2) / 2));
        var panels = Math.max(2, Math.ceil((kw * 1000) / 580));
        var area = Math.round(kw * 85);
        var rate = kw >= 20 ? 48000 : kw >= 10 ? 52000 : kw >= 5 ? 55000 : 60000;
        var gross = Math.round(kw * rate);
        var sub = 0;
        if (cat === 'Residential') sub = kw <= 2 ? Math.round(kw * 30000) : kw < 3 ? Math.round(60000 + (kw - 2) * 18000) : 78000;
        else if (cat === 'Society / RWA') sub = Math.round(Math.min(kw, 500) * 18000);
        var net = Math.max(0, gross - sub);
        var annualSave = Math.round(kw * 120 * tariff) * 12;
        var payback = (net / Math.max(1, annualSave)).toFixed(1);
        document.getElementById('estKw').textContent = kw;
        document.getElementById('estPanels').textContent = panels + ' × 580Wp N-Type TOPCon Bifacial';
        document.getElementById('estArea').textContent = area.toLocaleString('en-IN') + ' sq.ft';
        document.getElementById('estGross').textContent = fmt(gross);
        document.getElementById('estSubLabel').textContent = (cat === 'Commercial' || cat === 'Industrial') ? 'Tax Depreciation' : 'PM Surya Ghar Subsidy';
        document.getElementById('estSubsidy').textContent = sub > 0 ? ('- ' + fmt(sub)) : '40% AD Shield';
        document.getElementById('estNet').textContent = fmt(net);
        document.getElementById('estSave').textContent = fmt(annualSave) + ' / yr';
        document.getElementById('estPaybackNote').innerHTML = 'Estimated Payback: <strong>' + payback + ' Years</strong> · 25+ Years Clean Solar Power · Complete MSEDCL Net-Metering &amp; Subsidy Paperwork Handled.';
        return { kw: kw, net: net, sub: sub, annualSave: annualSave };
      }
      billRange.addEventListener('input', function () { billInput.value = billRange.value; calc(); });
      billInput.addEventListener('input', function () { billRange.value = Math.min(150000, Math.max(1200, Number(billInput.value) || 4500)); calc(); });
      catSel.addEventListener('change', calc);
      calc();

      var params = new URLSearchParams(window.location.search);
      document.getElementById('solarEnqForm').addEventListener('submit', async function (ev) {
        ev.preventDefault();
        var errEl = document.getElementById('enqErr');
        errEl.style.display = 'none';
        var name = document.getElementById('enqName').value.trim();
        var phone = document.getElementById('enqPhone').value.trim();
        var city = document.getElementById('enqCity').value.trim();
        if (!name || phone.replace(/\\D+/g, '').length < 10 || !city) {
          errEl.textContent = 'Please enter your name, valid 10-digit WhatsApp/mobile number, and city.';
          errEl.style.display = 'block';
          return;
        }
        var btn = document.getElementById('enqSubmitBtn');
        btn.disabled = true;
        btn.textContent = 'Submitting Your Solar Enquiry...';
        try {
          var payload = {
            name: name,
            phone: phone,
            city: city,
            company: document.getElementById('enqCompany').value.trim(),
            category: catSel.value,
            monthlyBill: Number(billInput.value) || 4500,
            roofType: document.getElementById('enqRoof').value,
            discom: document.getElementById('enqDiscom').value,
            message: document.getElementById('enqNotes').value.trim(),
            website_hp: document.querySelector('[name="website_hp"]').value,
            utmSource: params.get('utm_source') || '',
            utmMedium: params.get('utm_medium') || '',
            utmCampaign: params.get('utm_campaign') || ''
          };
          var res = await fetch('/api/crm/public-enquiry', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });
          var data = await res.json();
          if (!res.ok || !data.ok) throw new Error((data && data.error) || 'Could not submit enquiry');
          var est = data.estimate || {};
          document.getElementById('enqSuccessTitle').textContent = 'Thank you, ' + name + '! Reference: ' + (data.leadCode || 'Registered');
          document.getElementById('enqSuccessText').textContent =
            'Recommended System: ' + (est.recommendedKw || '') + ' kWp (' + (est.panelsCount || '') + ' TOPCon panels) · Net Investment: ' + fmt(est.netInvestment) +
            (est.subsidyInr ? (' after ' + fmt(est.subsidyInr) + ' subsidy') : '') + '. Our KTM Solar Engineer will reach out shortly to schedule your free site survey.';
          var waText = 'Hi KTM Energy Experts! I just calculated my rooftop solar estimate (' + (data.leadCode || '') + '): ' +
            (est.recommendedKw || '') + ' kWp in ' + city + ' (Monthly bill ' + fmt(payload.monthlyBill) + '). Please schedule my free site survey.';
          var waTarget = data.businessWhatsapp ? ('https://wa.me/' + data.businessWhatsapp + '?text=' + encodeURIComponent(waText)) : ('https://wa.me/?text=' + encodeURIComponent(waText));
          document.getElementById('enqWaLink').href = waTarget;
          document.getElementById('enqSuccessBox').classList.add('on');
          btn.textContent = 'Enquiry Registered ✓';
        } catch (err) {
          errEl.textContent = err.message || 'Network error, please try again.';
          errEl.style.display = 'block';
          btn.disabled = false;
          btn.textContent = 'Get Official Quote & Book Free Rooftop Survey →';
        }
      });
    })();
  </script>
</body>
</html>`;
}

function tokenIsActive(t) {
  if (!t || t.revoked_at) return false;
  if (t.expires_at && Date.parse(t.expires_at) <= Date.now()) return false;
  return true;
}
function customerSnapshotFromProposal(row) {
  let form = {}, content = null, projectImages = null, pageImages = null, options = [];
  try { form = JSON.parse(row.form_json || '{}'); } catch (_) {}
  try { content = row.content_json ? JSON.parse(row.content_json) : null; } catch (_) {}
  try { projectImages = row.project_images_json ? JSON.parse(row.project_images_json) : null; } catch (_) {}
  try { pageImages = row.page_images_json ? JSON.parse(row.page_images_json) : null; } catch (_) {}
  try { options = JSON.parse(row.options_json || '[]'); } catch (_) {}
  const safeForm = Object.assign({}, form);
  delete safeForm.internalNotes;
  delete safeForm.staffNotes;
  return {
    form: safeForm,
    content,
    projectImages,
    pageImages,
    options,
    ref: row.ref || '',
    title: row.title || '',
    capacity: row.capacity || '',
    version: row.version_label || '1.0',
    customerName: row.customer_name || safeForm.custName || ''
  };
}
function buildDefaultMessage(row, portalUrl) {
  let form = {};
  try { form = JSON.parse(row.form_json || '{}'); } catch (_) {}
  const company = form.companyName || 'KTM Energy Experts';
  const cust = row.customer_name || form.custName || 'there';
  const cap = row.capacity || form.capacity || '';
  const ref = row.ref || form.propRef || '';
  const lines = [
    'Dear ' + cust + ',',
    '',
    'Please find your personalised rooftop solar proposal from ' + company +
      (cap ? (' for ' + cap + ' kWp') : '') +
      (ref ? (' (reference ' + ref + ')') : '') + '.',
    '',
    'Secure proposal link (read-only):',
    portalUrl || '[link will appear after publish]',
    '',
    'You can review the system design, savings summary and next steps in your browser.',
    'A PDF can be downloaded from the same page. This link does not require a password.',
    '',
    'If you have questions or would like a site survey, reply on this chat or use the request form inside the proposal.',
    '',
    'Kind regards,',
    company,
    form.companyPhone ? String(form.companyPhone) : '',
    form.companyEmail ? String(form.companyEmail) : ''
  ].filter((line, i, arr) => !(line === '' && arr[i - 1] === ''));
  return lines.join('\n');
}
function messageWithPortalLink(value, row, portalUrl) {
  const placeholder = '[A secure link will be inserted when you prepare the send]';
  const linkedUrl = /https?:\/\/[^\s"'<>]*\/portal\.html\?t=[^\s"'<>]*/g;
  let message = String(value || '').trim() || buildDefaultMessage(row, portalUrl);
  message = message.replaceAll(placeholder, portalUrl);
  if (linkedUrl.test(message)) message = message.replace(linkedUrl, portalUrl);
  if (!message.includes(portalUrl)) {
    const suffix = '\n\nSecure proposal link (read-only):\n' + portalUrl;
    message = message.slice(0, Math.max(0, 4000 - suffix.length)).trimEnd() + suffix;
  }
  if (message.length > 4000) {
    const linkAt = message.lastIndexOf(portalUrl);
    message = linkAt >= 0 && linkAt + portalUrl.length > 4000
      ? message.slice(0, Math.max(0, 4000 - portalUrl.length - 1)).trimEnd() + '\n' + portalUrl
      : message.slice(0, 4000);
  }
  return message;
}
function digitsForWhatsApp(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  let digits = raw.replace(/\D/g, '');
  if (/^[6-9]\d{9}$/.test(digits)) digits = '91' + digits;
  return /^[1-9]\d{10,14}$/.test(digits) ? digits : '';
}
function publicAppOrigin(env, requestUrl) {
  try {
    const reqOrigin = requestUrl && requestUrl.origin ? requestUrl.origin : '';
    const reqHost = requestUrl && requestUrl.hostname ? requestUrl.hostname.toLowerCase() : '';
    if (env && env.APP_URL) {
      const cfg = new URL(env.APP_URL);
      if (cfg.hostname.toLowerCase().endsWith('.workers.dev') && reqHost && !reqHost.endsWith('.workers.dev') && reqHost !== 'localhost' && reqHost !== '127.0.0.1') {
        return reqOrigin;
      }
      return cfg.origin;
    }
    return reqOrigin;
  } catch (_) {
    return requestUrl.origin;
  }
}
function parseExpiryDays(body) {
  /* Same defensive defaults as the local server: explicit future dates win,
     anything invalid falls back to 30 days, capped at 365. Never silently
     mint a non-expiring link from bad input. */
  if (body && body.expiresAt) {
    const t = Date.parse(body.expiresAt);
    if (Number.isFinite(t) && t > Date.now()) return new Date(t).toISOString();
  }
  let days = body && body.expiresInDays != null ? Number(body.expiresInDays) : 30;
  if (!Number.isFinite(days) || days <= 0) days = 30;
  if (days > 365) days = 365;
  return new Date(Date.now() + days * 864e5).toISOString();
}

const assistantSchemasReady = new WeakSet();
async function ensureAssistantSchema(db) {
  if (assistantSchemasReady.has(db)) return;
  await run(db, `CREATE TABLE IF NOT EXISTS assistant_usage (
    scope TEXT NOT NULL, bucket TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL, PRIMARY KEY(scope,bucket)
  )`);
  assistantSchemasReady.add(db);
}

/* ---------- D1 helpers ---------- */
async function one(db, sql, ...binds) {
  return db.prepare(sql).bind(...binds).first();
}
async function all(db, sql, ...binds) {
  const r = await db.prepare(sql).bind(...binds).all();
  return (r && r.results) || [];
}
async function run(db, sql, ...binds) {
  return db.prepare(sql).bind(...binds).run();
}

const EXCEL_PRODUCT_CATALOG_DDL = `CREATE TABLE IF NOT EXISTS excel_product_catalog_cache (
  catalog_key TEXT PRIMARY KEY,
  file_id TEXT NOT NULL,
  file_name TEXT NOT NULL DEFAULT '',
  file_modified_at TEXT NOT NULL DEFAULT '',
  file_checksum TEXT NOT NULL DEFAULT '',
  synced_at TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  row_count INTEGER NOT NULL DEFAULT 0,
  rejected_rows INTEGER NOT NULL DEFAULT 0,
  products_json TEXT NOT NULL
)`;
const excelProductCatalogSchemasReady = new WeakSet();
async function ensureExcelProductCatalogSchema(db) {
  if (excelProductCatalogSchemasReady.has(db)) return;
  await run(db, EXCEL_PRODUCT_CATALOG_DDL);
  excelProductCatalogSchemasReady.add(db);
}
function excelProductCatalogBody(cache, stale, warning) {
  let products = {};
  try { products = JSON.parse(cache.products_json || '{}'); } catch (_) {}
  const modules = Array.isArray(products.modules) ? products.modules : [];
  const inverters = Array.isArray(products.inverters) ? products.inverters : [];
  const cables = Array.isArray(products.cables) ? products.cables : [];
  const protection = Array.isArray(products.protection) ? products.protection : [];
  return {
    source: 'excel', modules, inverters, cables, protection,
    rowCount: Number(cache.row_count) || modules.length,
    rowCounts: products.rowCounts || { modules: modules.length, inverters: inverters.length, cables: cables.length, protection: protection.length },
    rejectedRows: Number(cache.rejected_rows) || 0,
    rejectedRowsBySheet: products.rejectedRowsBySheet || {},
    sheets: products.sheets || {},
    sourceFileName: cache.file_name || 'Connected Excel workbook',
    fileModifiedAt: cache.file_modified_at || '',
    syncedAt: cache.synced_at || '',
    checkedAt: cache.checked_at || '',
    stale: stale === true,
    warning: warning || ''
  };
}
function excelProductCatalogErrorMessage(code) {
  if (code === 'EXCEL_DRIVE_CONFIG_INVALID') return 'Excel sync needs its private Drive connection configured.';
  if (code === 'EXCEL_DRIVE_FILE_UNAVAILABLE') return 'The configured workbook is unavailable to the read-only Drive connection.';
  if (/^EXCEL_(MODULE|INVERTER|CABLE|PROTECTION)_SHEET_(MISSING|INVALID)$/.test(code) ||
      /^EXCEL_(MODULE|INVERTER|CABLE|PROTECTION)_HEADERS_INVALID$/.test(code)) {
    return 'A required product tab or its columns changed. The last saved catalogue snapshot was kept.';
  }
  if (/^EXCEL_(MODULE|INVERTER|CABLE|PROTECTION)_CATALOG_EMPTY$/.test(code)) {
    return 'A required product tab has no usable product rows. The last saved catalogue snapshot was kept.';
  }
  return 'The Excel catalogue could not be refreshed. The previous saved copy, if any, has been kept.';
}
async function getExcelProductCatalog(db, env, force) {
  await ensureExcelProductCatalogSchema(db);
  let cached = await one(db, 'SELECT * FROM excel_product_catalog_cache WHERE catalog_key = ?', 'products');
  const now = Date.now();
  const configured = !!((env.GOOGLE_DRIVE_PRODUCT_CATALOG_FILE_ID || env.GOOGLE_DRIVE_MODULE_CATALOG_FILE_ID || env.GOOGLE_DRIVE_CATALOGUE_FILE_ID) && env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON);
  const configuredTtl = Number(env.EXCEL_CATALOG_SYNC_TTL_SECONDS);
  const ttlSeconds = Number.isFinite(configuredTtl) ? Math.min(3600, Math.max(30, configuredTtl)) : 300;
  const checked = cached ? Date.parse(cached.checked_at || '') : NaN;
  const fresh = cached && Number.isFinite(checked) && now - checked < ttlSeconds * 1000;
  if (!force && fresh) return { status: 200, body: excelProductCatalogBody(cached, false, '') };
  if (!configured) {
    if (cached) return { status: 200, body: excelProductCatalogBody(cached, true, 'Excel sync is not configured; showing the last saved workbook snapshot.') };
    return { status: 503, body: { error: 'Excel catalogue is not connected yet.', code: 'EXCEL_SYNC_NOT_CONFIGURED' } };
  }
  try {
    const result = await syncModuleCatalogFromDrive(env, {
      previous: cached ? {
        fileId: cached.file_id,
        fileModifiedAt: cached.file_modified_at,
        fileChecksum: cached.file_checksum
      } : null
    });
    if (result.unchanged && cached) {
      await run(db, 'UPDATE excel_product_catalog_cache SET checked_at = ? WHERE catalog_key = ?', result.checkedAt || nowISO(), 'products');
      cached.checked_at = result.checkedAt || nowISO();
      return { status: 200, body: excelProductCatalogBody(cached, false, '') };
    }
    const syncedAt = result.syncedAt || nowISO();
    const checkedAt = result.checkedAt || syncedAt;
    const productsJson = JSON.stringify({
      modules: result.modules || [], inverters: result.inverters || [],
      cables: result.cables || [], protection: result.protection || [],
      rowCounts: result.rowCounts || {}, rejectedRowsBySheet: result.rejectedRowsBySheet || {},
      sheets: result.sheets || {}
    });
    await run(db,
      `INSERT INTO excel_product_catalog_cache
       (catalog_key,file_id,file_name,file_modified_at,file_checksum,synced_at,checked_at,row_count,rejected_rows,products_json)
       VALUES (?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(catalog_key) DO UPDATE SET
       file_id=excluded.file_id,file_name=excluded.file_name,file_modified_at=excluded.file_modified_at,
       file_checksum=excluded.file_checksum,synced_at=excluded.synced_at,checked_at=excluded.checked_at,
       row_count=excluded.row_count,rejected_rows=excluded.rejected_rows,products_json=excluded.products_json`,
      'products', result.fileId, result.fileName || 'Solar_EPC_Software_FINAL_v0.2.xlsm', result.fileModifiedAt || '',
      result.fileChecksum || '', syncedAt, checkedAt, Number(result.rowCount) || 0,
      Number(result.rejectedRows) || 0, productsJson
    );
    cached = await one(db, 'SELECT * FROM excel_product_catalog_cache WHERE catalog_key = ?', 'products');
    return { status: 200, body: excelProductCatalogBody(cached, false, '') };
  } catch (error) {
    const code = String(error && error.code || 'EXCEL_SYNC_FAILED');
    if (cached) return { status: 200, body: excelProductCatalogBody(cached, true, excelProductCatalogErrorMessage(code)) };
    const status = code === 'EXCEL_DRIVE_CONFIG_INVALID' ? 503 : 502;
    return { status, body: { error: excelProductCatalogErrorMessage(code), code } };
  }
}

async function requireUser(request, db, env) {
  const token = sessionTokenFrom(request);
  if (!token) return null;
  const session = await one(
    db,
    'SELECT * FROM sessions WHERE token = ? AND expires_at > ?',
    token,
    nowISO()
  );
  if (!session) return null;
  const user = await one(db, 'SELECT * FROM users WHERE id = ?', session.user_id);
  if (!user) return null;
  if (Number(user.disabled || 0) === 1) return null;
  await applyOwnerBootstrap(db, env, user);
  if (roleRank(permissionRole(user, env)) < roleRank('owner')) {
    try {
      const arsRules = await loadArsRules(db);
      if (resolveArsPermissions(user, arsRules, env).effective.login === false) return null;
    } catch (_) {}
  }
  const nowMs = Date.now();
  const expMs = session.expires_at ? Date.parse(session.expires_at) : 0;
  const createdMs = session.created_at ? Date.parse(session.created_at) : 0;
  const isPersistent = expMs > 0 && createdMs > 0 && (expMs - createdMs) > (SESSION_HOURS_SHORT + 2) * 3600 * 1000;
  const needsRenew = isPersistent && (expMs - nowMs) < (SESSION_DAYS - 1) * 864e5;
  const prevSeen = session.last_seen ? Date.parse(session.last_seen) : 0;
  if (!prevSeen || (nowMs - prevSeen) > 45000 || needsRenew) {
    const stamp = nowISO();
    const firstHint = normalizeIsoStamp(session.created_at) || stamp;
    const nextExp = needsRenew ? new Date(nowMs + SESSION_DAYS * 864e5).toISOString() : session.expires_at;
    const dev = session.device || parseDeviceSummary(request.headers.get('User-Agent'));
    const ip = session.ip || clientIp(request);
    try {
      await ensureUsersSchema(db);
      await ensureSessionsSchema(db);
      await run(db, 'UPDATE sessions SET last_seen = ?, expires_at = ?, device = ?, ip = ? WHERE token = ?', stamp, nextExp, dev, ip, token);
      await run(
        db,
        `UPDATE users SET
           last_seen = ?,
           first_login_at = CASE WHEN COALESCE(first_login_at, '') = '' THEN ? ELSE first_login_at END,
           last_login_at = CASE WHEN COALESCE(last_login_at, '') = '' THEN ? ELSE last_login_at END
         WHERE id = ?`,
        stamp, firstHint, stamp, user.id
      );
      user.last_seen = stamp;
      if (!user.first_login_at) user.first_login_at = firstHint;
      if (!user.last_login_at) user.last_login_at = stamp;
      session.expires_at = nextExp;
    } catch (_) {
      if (needsRenew) {
        try {
          await run(db, 'UPDATE sessions SET expires_at = ? WHERE token = ?', nextExp, token);
          session.expires_at = nextExp;
        } catch (_) {}
      }
    }
  }
  Object.defineProperty(user, '_sessionPersistent', { value: isPersistent, enumerable: false, configurable: true, writable: true });
  Object.defineProperty(user, '_sessionToken', { value: token, enumerable: false, configurable: true, writable: true });
  return user;
}
/* On every authenticated request: ensure ADMIN_EMAIL account has 'admin' role.
   One-way promotion: once admin, always admin. The admin cannot be demoted
   through the team panel — only by changing the ADMIN_EMAIL env var. */
async function applyOwnerBootstrap(db, env, user) {
  await ensureAdminRole(db, env, user);
}
async function createSession(db, user, ttlMs, request) {
  /* ttlMs is the server-side life of the session. The sign-in route passes the
     30-day value when "Remember me" is ticked and SESSION_HOURS_SHORT otherwise;
     callers with no such control keep the long default. */
  const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : SESSION_DAYS * 864e5;
  const token = randomBytes(24).toString('hex');
  const now = nowISO();
  const expires = new Date(Date.now() + ttl).toISOString();
  const device = request ? parseDeviceSummary(request.headers.get('User-Agent')) : '';
  const ip = request ? clientIp(request) : '';
  try {
    await ensureUsersSchema(db);
    await ensureSessionsSchema(db);
    await run(
      db,
      'INSERT INTO sessions (token, user_id, device, ip, last_seen, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      token, user.id, device, ip, now, expires, now
    );
    await run(
      db,
      `UPDATE users SET
         last_seen = ?,
         last_login_at = ?,
         first_login_at = CASE WHEN COALESCE(first_login_at, '') = '' THEN ? ELSE first_login_at END
       WHERE id = ?`,
      now, now, now, user.id
    );
    user.last_seen = now;
    user.last_login_at = now;
    if (!user.first_login_at) user.first_login_at = now;
  } catch (_) {
    await run(
      db,
      'INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)',
      token, user.id, expires, now
    );
  }
  return { token, expiresAt: expires, device, ip };
}
async function revokeUserSessions(db, userId, keepToken) {
  const row = keepToken
    ? await one(db, 'SELECT COUNT(*) AS c FROM sessions WHERE user_id = ? AND token != ?', userId, keepToken)
    : await one(db, 'SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?', userId);
  const count = Number((row && row.c) || 0);
  if (keepToken) {
    await run(db, 'DELETE FROM sessions WHERE user_id = ? AND token != ?', userId, keepToken);
  } else {
    await run(db, 'DELETE FROM sessions WHERE user_id = ?', userId);
  }
  return count;
}

/* Auth throttling: fixed IP ceiling + per-email exponential backoff, stored in
   D1 so every Worker isolate shares the same counters. Same semantics and
   response body as the local server: the 429 body never reveals whether an
   account exists, and limits apply on the attempt path before user lookup.
   The table self-creates on first use (also declared in schema.sql), so no
   manual D1 migration is required. Concurrent same-millisecond failures may
   undercount by a little; the IP ceiling bounds total abuse regardless. */
const AUTH_429_BODY = 'Too many sign-in attempts. Try again in a few minutes.';
const AUTH_THROTTLE_DDL = `CREATE TABLE IF NOT EXISTS auth_throttles (
  scope TEXT PRIMARY KEY,
  fails INTEGER NOT NULL DEFAULT 0,
  blocked_until INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL DEFAULT 0,
  window_count INTEGER NOT NULL DEFAULT 0
)`;
const throttleReadyDbs = new WeakSet();
async function ensureAuthThrottle(db) {
  if (throttleReadyDbs.has(db)) return;
  await run(db, AUTH_THROTTLE_DDL);
  throttleReadyDbs.add(db);
}
function clientIp(request) {
  /* Prefer Cloudflare's verified edge header; do not trust X-Forwarded-For
     alone (it is attacker-controlled unless the edge strips/overwrites it). */
  return String(request.headers.get('CF-Connecting-IP') || '').trim() || 'unknown';
}
/** Returns null if allowed, or retry-after seconds if blocked. */
async function authThrottleCheck(db, request, email) {
  await ensureAuthThrottle(db);
  const now = Date.now();
  const ip = await one(db, 'SELECT * FROM auth_throttles WHERE scope = ?', 'ip:' + clientIp(request));
  if (ip && ip.window_start && now - ip.window_start <= 15 * 60 * 1000 && ip.window_count >= 40) {
    return Math.max(1, Math.ceil((ip.window_start + 15 * 60 * 1000 - now) / 1000));
  }
  const em = String(email || '').trim().toLowerCase();
  if (em) {
    const eb = await one(db, 'SELECT * FROM auth_throttles WHERE scope = ?', 'email:' + em);
    if (eb && eb.blocked_until && now < eb.blocked_until) {
      return Math.max(1, Math.ceil((eb.blocked_until - now) / 1000));
    }
  }
  return null;
}
async function authThrottleFail(db, request, email) {
  await ensureAuthThrottle(db);
  const now = Date.now();
  const ipKey = 'ip:' + clientIp(request);
  const ip = await one(db, 'SELECT * FROM auth_throttles WHERE scope = ?', ipKey);
  let ws = (ip && ip.window_start) || 0;
  let wc = (ip && ip.window_count) || 0;
  if (!ws || now - ws > 15 * 60 * 1000) { ws = now; wc = 0; }
  wc += 1;
  await run(
    db,
    `INSERT INTO auth_throttles (scope, fails, blocked_until, window_start, window_count)
     VALUES (?, 0, 0, ?, ?)
     ON CONFLICT(scope) DO UPDATE SET window_start = excluded.window_start, window_count = excluded.window_count`,
    ipKey, ws, wc
  );
  const em = String(email || '').trim().toLowerCase();
  if (!em) return;
  const eb = await one(db, 'SELECT * FROM auth_throttles WHERE scope = ?', 'email:' + em);
  const fails = ((eb && eb.fails) || 0) + 1;
  let blocked = (eb && eb.blocked_until) || 0;
  /* Exponential backoff after the 5th failure: 2s, 4s, 8s… capped at 15 min. */
  if (fails >= 5) {
    blocked = now + Math.min(15 * 60, Math.pow(2, Math.min(fails - 4, 10))) * 1000;
  }
  await run(
    db,
    `INSERT INTO auth_throttles (scope, fails, blocked_until, window_start, window_count)
     VALUES (?, ?, ?, 0, 0)
     ON CONFLICT(scope) DO UPDATE SET fails = excluded.fails, blocked_until = excluded.blocked_until`,
    'email:' + em, fails, blocked
  );
}
async function authThrottleSuccess(db, email) {
  const em = String(email || '').trim().toLowerCase();
  if (!em) return;
  await ensureAuthThrottle(db);
  await run(db, 'DELETE FROM auth_throttles WHERE scope = ?', 'email:' + em);
}
function authLimited(retryAfterSec) {
  return json({ error: AUTH_429_BODY }, 429, {
    'Retry-After': String(Math.max(1, retryAfterSec || 60))
  });
}

/* 3-attempt password gate before assigning Owner/Admin role. Stored in D1
   `auth_throttles` under `'role-elevate:' + actor.id` so refreshing or switching
   isolates never resets the 3-attempt lock. Verifies against a dedicated role
   authorization password hash (D1 `app_settings` -> Worker secret/env -> initial
   salted scrypt hash) changeable at runtime via `POST /api/team/role-auth-password`. */
const ROLE_AUTH_MAX_ATTEMPTS = 3;
const ROLE_AUTH_LOCK_MS = 15 * 60 * 1000;
const DEFAULT_ROLE_AUTH_HASH = 'scrypt$01cb7f9fe5c91b01ad2d9c09c2ca8cd5$87dfaf992eca99c922cc6fcc89d73a76690d79252bb08b86b1d0b4c77233c19c';
const APP_SETTINGS_DDL = `CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`;
const appSettingsReadyDbs = new WeakSet();
async function ensureAppSettings(db) {
  if (appSettingsReadyDbs.has(db)) return;
  await run(db, APP_SETTINGS_DDL);
  appSettingsReadyDbs.add(db);
}

const RELEASE_NODE_ID = '0x01';
const RELEASE_LEGACY_MIGRATION_DELTA = 5;
const RELEASE_ASSETS_PROBED = [
  '/dashboard.html',
  '/index.html',
  '/quotation.html',
  '/portal.html',
  '/share.html',
  '/gallery.html',
  '/field.html',
  '/oauth-complete.html',
  '/assets/js/platform-api.js',
  '/assets/js/dashboard.js',
  '/assets/js/dashboard-home.js',
  '/assets/js/document-studio.js',
  '/assets/js/proposal-v2.js',
  '/assets/js/cloud-keeper.js',
  '/assets/js/settings-connections.js',
  '/assets/js/workspace-access.js',
  '/assets/css/dashboard.css',
  '/assets/css/app.css'
];
let cachedNoAssetsSnapshot = null;
const cachedSnapshotByAssets = new WeakMap();
const releaseInfoByDb = new WeakMap();

function formatV2ReleaseVersion(seq) {
  const n = Math.max(1, Math.floor(Number(seq) || 1));
  return 'v2.' + Math.floor(n / 10) + '.' + (n % 10);
}

function countReleaseComponentChanges(prevComponents, nextComponents) {
  if (!prevComponents || typeof prevComponents !== 'object') return 0;
  const prevKeys = Object.keys(prevComponents);
  if (!prevKeys.length) return 0;
  const next = nextComponents && typeof nextComponents === 'object' ? nextComponents : {};
  const keys = new Set([...prevKeys, ...Object.keys(next)]);
  let changed = 0;
  for (const k of keys) {
    if (String(prevComponents[k] || '') !== String(next[k] || '')) changed += 1;
  }
  return Math.max(1, changed);
}

async function computeWorkerBuildSnapshot(env, requestUrl) {
  const overrideSha = env && typeof env.BUILD_FINGERPRINT_OVERRIDE === 'string'
    ? env.BUILD_FINGERPRINT_OVERRIDE.trim()
    : '';
  const assets = getAssets(env);
  const canProbeAssets = !!(assets && typeof assets.fetch === 'function');
  if (!overrideSha) {
    if (canProbeAssets) {
      const hit = cachedSnapshotByAssets.get(assets);
      if (hit) return hit;
    } else if (cachedNoAssetsSnapshot) {
      return cachedNoAssetsSnapshot;
    }
  }
  const h = createHash('sha256');
  const components = {};
  let explicitDelta = 0;
  h.update('worker|' + CODE_VERSION + '|');
  if (overrideSha) {
    const m = /^(.+?)#(\d+)$/.exec(overrideSha);
    const token = m ? m[1] : overrideSha;
    if (m) explicitDelta = Math.max(1, Math.floor(Number(m[2]) || 1));
    h.update('override:' + overrideSha + '|');
    const parts = token.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 1) {
      parts.forEach((part, idx) => { components['override:' + idx] = part; });
    } else {
      components.override = token;
    }
  } else {
    const ciSha = String(
      (env && (env.WORKERS_CI_COMMIT_SHA || env.CF_PAGES_COMMIT_SHA)) ||
      (env && env.CF_VERSION_METADATA && env.CF_VERSION_METADATA.id) ||
      ''
    ).trim();
    if (ciSha) h.update('ci:' + ciSha + '|');
    components['worker:api'] = sha256Hex(String(handleApi)).slice(0, 12);
    components['worker:router'] = sha256Hex(String(serve) + '|' + String(serveCore)).slice(0, 12);
    components['worker:oauth'] = sha256Hex(String(handleOAuth)).slice(0, 12);
    components['worker:assistant'] = sha256Hex(String(handleAssistant)).slice(0, 12);
    components['worker:catalogue'] = sha256Hex(String(syncCatalogue) + '|' + String(readCatalogue)).slice(0, 12);
    h.update(
      components['worker:api'] + ':' +
      components['worker:router'] + ':' +
      components['worker:oauth'] + ':' +
      components['worker:assistant'] + ':' +
      components['worker:catalogue'] + '|'
    );
    if (canProbeAssets) {
      const origin = (requestUrl && requestUrl.origin) || 'https://studio.internal';
      const probed = await Promise.all(RELEASE_ASSETS_PROBED.map(async (p) => {
        try {
          const res = await assets.fetch(new Request(new URL(p, origin).toString(), { method: 'GET' }));
          if (res && res.ok) {
            const etag = res.headers.get('ETag') || res.headers.get('etag') || '';
            if (etag) {
              if (res.body && typeof res.body.cancel === 'function') await res.body.cancel().catch(() => {});
              return [p, sha256Hex(etag).slice(0, 12)];
            }
            const txt = await res.text();
            return [p, sha256Hex(txt).slice(0, 12)];
          }
        } catch (_) {}
        return null;
      }));
      for (const item of probed) {
        if (!item) continue;
        components[item[0]] = item[1];
        h.update(item[0] + ':' + item[1] + '|');
      }
    }
  }
  const snapshot = {
    hash: h.digest('hex').slice(0, 7),
    components,
    explicitDelta,
    isOverride: !!overrideSha
  };
  if (!overrideSha) {
    if (canProbeAssets) cachedSnapshotByAssets.set(assets, snapshot);
    else cachedNoAssetsSnapshot = snapshot;
  }
  return snapshot;
}

async function resolveWorkerReleaseInfo(db, env, requestUrl) {
  const snap = await computeWorkerBuildSnapshot(env, requestUrl);
  const hash = snap.hash;
  const cached = releaseInfoByDb.get(db);
  if (cached && cached.hash === hash) return cached;
  let seq = 1;
  let delta = 1;
  try {
    await ensureAppSettings(db);
    const row = await one(db, 'SELECT value FROM app_settings WHERE key = ?', 'runtime_release_tracker');
    let state = { seq: 0, currentHash: '', history: {}, deltas: {}, components: {} };
    if (row && row.value) {
      try {
        const parsed = JSON.parse(row.value);
        if (parsed && typeof parsed === 'object') {
          state = {
            seq: Math.max(0, Math.floor(Number(parsed.seq) || 0)),
            currentHash: String(parsed.currentHash || ''),
            history: parsed.history && typeof parsed.history === 'object' ? parsed.history : {},
            deltas: parsed.deltas && typeof parsed.deltas === 'object' ? parsed.deltas : {},
            components: parsed.components && typeof parsed.components === 'object' ? parsed.components : {}
          };
        }
      } catch (_) {}
    }
    if (state.history[hash] && Number.isFinite(Number(state.history[hash]))) {
      seq = Math.max(1, Math.floor(Number(state.history[hash])));
      delta = Math.max(1, Math.floor(Number(state.deltas[hash]) || 1));
    } else {
      if (state.seq <= 0) {
        delta = 1;
        seq = 1;
      } else if (snap.explicitDelta > 0) {
        delta = snap.explicitDelta;
        seq = state.seq + delta;
      } else {
        const diffCount = countReleaseComponentChanges(state.components, snap.components);
        if (diffCount > 0) {
          delta = diffCount;
        } else if (!snap.isOverride && Object.keys(snap.components).length > 2) {
          delta = RELEASE_LEGACY_MIGRATION_DELTA;
        } else {
          delta = 1;
        }
        seq = Math.max(1, state.seq + delta);
      }
      const nextHistory = Object.fromEntries(Object.entries(state.history).slice(-49));
      nextHistory[hash] = seq;
      const nextDeltas = Object.fromEntries(Object.entries(state.deltas).slice(-49));
      nextDeltas[hash] = delta;
      const nextState = {
        seq,
        currentHash: hash,
        history: nextHistory,
        deltas: nextDeltas,
        components: snap.components
      };
      await run(
        db,
        `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        'runtime_release_tracker',
        JSON.stringify(nextState),
        nowISO()
      );
    }
  } catch (_) {
    seq = 1;
    delta = 1;
  }
  const version = formatV2ReleaseVersion(seq);
  const info = {
    node: RELEASE_NODE_ID,
    version,
    hash,
    seq,
    delta,
    label: 'NODE · ' + RELEASE_NODE_ID + ' · ' + version + ' · ' + hash
  };
  releaseInfoByDb.set(db, info);
  return info;
}
async function getRoleAuthExpected(db, env) {
  await ensureAppSettings(db);
  const row = await one(db, 'SELECT value FROM app_settings WHERE key = ?', 'role_elevate_pw_hash');
  if (row && row.value) return { kind: 'hash', value: String(row.value) };
  if (env && env.ROLE_ELEVATE_PASSWORD_HASH) return { kind: 'hash', value: String(env.ROLE_ELEVATE_PASSWORD_HASH) };
  if (env && env.ROLE_ELEVATE_PASSWORD) return { kind: 'plain', value: String(env.ROLE_ELEVATE_PASSWORD) };
  return { kind: 'hash', value: DEFAULT_ROLE_AUTH_HASH };
}
function matchPlainTimingSafe(a, b) {
  const ha = createHash('sha256').update(String(a || '')).digest();
  const hb = createHash('sha256').update(String(b || '')).digest();
  return timingSafeEqual(ha, hb);
}
function roleAuthScope(actor) {
  return 'role-elevate:' + String((actor && actor.id) || 'anon');
}
async function getRoleAuthStatus(db, actor) {
  await ensureAuthThrottle(db);
  const now = Date.now();
  const scope = roleAuthScope(actor);
  const row = await one(db, 'SELECT * FROM auth_throttles WHERE scope = ?', scope);
  if (row && row.blocked_until && now < row.blocked_until) {
    const retryAfter = Math.max(1, Math.ceil((row.blocked_until - now) / 1000));
    return { locked: true, attemptsRemaining: 0, retryAfter, fails: ROLE_AUTH_MAX_ATTEMPTS };
  }
  if (row && row.blocked_until && now >= row.blocked_until) {
    await run(db, 'DELETE FROM auth_throttles WHERE scope = ?', scope);
    return { locked: false, attemptsRemaining: ROLE_AUTH_MAX_ATTEMPTS, retryAfter: 0, fails: 0 };
  }
  const fails = Number((row && row.fails) || 0);
  return {
    locked: false,
    attemptsRemaining: Math.max(0, ROLE_AUTH_MAX_ATTEMPTS - fails),
    retryAfter: 0,
    fails
  };
}
async function verifyRoleElevatePassword(db, request, actor, confirmPassword, env) {
  const status = await getRoleAuthStatus(db, actor);
  if (status.locked) {
    const mins = Math.max(1, Math.ceil(status.retryAfter / 60));
    return {
      ok: false,
      status: 423,
      body: {
        error: 'Too many failed password attempts. Assigning Owner/Admin is locked for ' + mins + ' minute(s).',
        code: 'ROLE_AUTH_LOCKED',
        locked: true,
        attemptsRemaining: 0,
        retryAfter: status.retryAfter
      }
    };
  }
  const pw = typeof confirmPassword === 'string' ? confirmPassword : '';
  if (!pw) {
    return {
      ok: false,
      status: 403,
      body: {
        error: 'Role authorization password is required to assign Owner or Admin role.',
        code: 'ROLE_AUTH_REQUIRED',
        requiresPassword: true,
        locked: false,
        attemptsRemaining: status.attemptsRemaining
      }
    };
  }
  const expected = await getRoleAuthExpected(db, env);
  const matched = expected.kind === 'plain'
    ? matchPlainTimingSafe(pw, expected.value)
    : verifyPassword(pw, expected.value);
  if (matched) {
    await run(db, 'DELETE FROM auth_throttles WHERE scope = ?', roleAuthScope(actor));
    return { ok: true };
  }
  const fails = status.fails + 1;
  const remaining = Math.max(0, ROLE_AUTH_MAX_ATTEMPTS - fails);
  const locked = fails >= ROLE_AUTH_MAX_ATTEMPTS;
  const blockedUntil = locked ? Date.now() + ROLE_AUTH_LOCK_MS : 0;
  await run(
    db,
    `INSERT INTO auth_throttles (scope, fails, blocked_until, window_start, window_count)
     VALUES (?, ?, ?, 0, 0)
     ON CONFLICT(scope) DO UPDATE SET fails = excluded.fails, blocked_until = excluded.blocked_until`,
    roleAuthScope(actor), locked ? ROLE_AUTH_MAX_ATTEMPTS : fails, blockedUntil
  );
  if (locked) {
    await logActivity(db, request, actor, 'role.auth_locked', 'user', actor.id, actor.name,
      'Role elevation locked after 3 failed password attempts');
    return {
      ok: false,
      status: 423,
      body: {
        error: 'Too many failed password attempts. Assigning Owner/Admin is locked for 15 minutes.',
        code: 'ROLE_AUTH_LOCKED',
        locked: true,
        attemptsRemaining: 0,
        retryAfter: Math.ceil(ROLE_AUTH_LOCK_MS / 1000)
      }
    };
  }
  await logActivity(db, request, actor, 'role.auth_failed', 'user', actor.id, actor.name,
    'Failed role elevation password (' + remaining + ' attempt(s) left)');
  return {
    ok: false,
    status: 403,
    body: {
      error: 'Incorrect password. ' + remaining + ' attempt(s) left before lock.',
      code: 'ROLE_AUTH_INVALID',
      locked: false,
      attemptsRemaining: remaining
    }
  };
}

/* Password recovery has its OWN budget. Reusing the sign-in throttle would be
   wrong on both counts: a recovery REQUEST is not a failure, so counting it in
   `fails` would lock the address out for legitimate use, and a failed CODE check
   would be a recovery concern, not a sign-in one. Same table, different scopes
   (`recovery:*` / `recovery-ip:*`), so the two budgets never contaminate each
   other and neither can be used to starve the other. */
async function recoveryThrottleCheck(db, request, email) {
  await ensureAuthThrottle(db);
  const now = Date.now();
  const ip = await one(db, 'SELECT * FROM auth_throttles WHERE scope = ?', 'recovery-ip:' + clientIp(request));
  if (ip && ip.window_start && now - ip.window_start <= RECOVERY_PER_IP_WINDOW_MS && ip.window_count >= RECOVERY_PER_IP_MAX) {
    return Math.max(1, Math.ceil((ip.window_start + RECOVERY_PER_IP_WINDOW_MS - now) / 1000));
  }
  const em = String(email || '').trim().toLowerCase();
  if (em) {
    const eb = await one(db, 'SELECT * FROM auth_throttles WHERE scope = ?', 'recovery:' + em);
    if (eb && eb.window_start && now - eb.window_start <= RECOVERY_PER_EMAIL_WINDOW_MS && eb.window_count >= RECOVERY_PER_EMAIL_MAX) {
      return Math.max(1, Math.ceil((eb.window_start + RECOVERY_PER_EMAIL_WINDOW_MS - now) / 1000));
    }
  }
  return null;
}
async function recoveryThrottleHit(db, request, email) {
  await ensureAuthThrottle(db);
  const now = Date.now();
  const em = String(email || '').trim().toLowerCase();
  const keys = [['recovery-ip:' + clientIp(request), RECOVERY_PER_IP_WINDOW_MS]];
  if (em) keys.push(['recovery:' + em, RECOVERY_PER_EMAIL_WINDOW_MS]);
  for (const [key, windowMs] of keys) {
    const row = await one(db, 'SELECT * FROM auth_throttles WHERE scope = ?', key);
    let ws = (row && row.window_start) || 0;
    let wc = (row && row.window_count) || 0;
    if (!ws || now - ws > windowMs) { ws = now; wc = 0; }
    wc += 1;
    await run(
      db,
      `INSERT INTO auth_throttles (scope, fails, blocked_until, window_start, window_count)
       VALUES (?, 0, 0, ?, ?)
       ON CONFLICT(scope) DO UPDATE SET window_start = excluded.window_start, window_count = excluded.window_count`,
      key, ws, wc
    );
  }
}
/* Compare two fixed-length hex digests without leaking how far along they are.
   The throw guards a length mismatch (timingSafeEqual throws on different
   lengths), which is not a secret: a 6-digit code and its hash are never the
   same length anyway. */
function hexEqual(a, b) {
  const x = Buffer.from(String(a || ''), 'hex');
  const y = Buffer.from(String(b || ''), 'hex');
  if (x.length !== y.length || x.length === 0) return false;
  try { return timingSafeEqual(x, y); } catch (_) { return false; }
}
const RECOVERY_429_BODY = 'Too many requests. Please try again in a few minutes.';
function recoveryLimited(retryAfterSec) {
  return json({ error: RECOVERY_429_BODY }, 429, {
    'Retry-After': String(Math.max(1, retryAfterSec || 60))
  });
}
/* Every recovery route starts here, and it runs BEFORE the account lookup and
   BEFORE the throttle (which itself touches storage). Two consequences that both
   matter: a deployment with no delivery channel answers the same way for every
   address, and it does exactly the same amount of work for each — so neither
   the status nor the effort spent can be used to probe which addresses exist. */
function recoveryUnavailable() {
  return json({
    error: 'Self-service password recovery is unavailable. Contact your company administrator to arrange identity-verified assistance. No recovery email has been sent.',
    code: 'RECOVERY_UNAVAILABLE'
  }, 503);
}
function recoveryConfigured(env) {
  return Boolean(String(env.SMTP_PASSWORD || '').replace(/\s+/g, ''));
}

/* A rejected code looks the SAME whether the address has no account, or the
   code is wrong, expired, already used, or out of attempts. One string for all
   five, so nothing about the reply distinguishes them. */
const RESET_REJECTED = {
  error: 'That code is invalid or has expired. Request a new one.',
  code: 'CODE_INVALID'
};
async function findActiveReset(db, userId) {
  return one(
    db,
    'SELECT * FROM password_resets WHERE user_id = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1',
    userId, nowISO()
  );
}
/* Counting a miss against the ACTIVE code (when there is one) is what stops
   1e6 combinations being ground through inside the 10-minute window. An address
   with no account has no code to count against, which costs nothing: the reply
   is identical either way. */
async function rejectResetCode(db, email) {
  const em = String(email || '').trim().toLowerCase();
  const userRow = em ? await one(db, 'SELECT * FROM users WHERE email = ? COLLATE NOCASE', em) : null;
  if (userRow) {
    const active = await findActiveReset(db, userRow.id);
    if (active) {
      const tries = (Number(active.attempts) || 0) + 1;
      await run(
        db,
        'UPDATE password_resets SET attempts = ?, used_at = ? WHERE id = ?',
        tries, tries >= OTP_MAX_ATTEMPTS ? nowISO() : active.used_at, active.id
      );
    }
  }
  return json(RESET_REJECTED, 400);
}
/* One gate behind BOTH verify-code and reset-password, so the two can never
   drift into accepting different things. On success returns { user, row }; on
   failure returns { rejected } already counted and ready to send. */
async function checkResetCode(db, email, code) {
  const em = String(email || '').trim().toLowerCase();
  const shaped = String(code || '').replace(/\s+/g, '');
  if (!em || shaped.length !== 6 || !/^\d{6}$/.test(shaped)) return { rejected: await rejectResetCode(db, em) };
  const user = await one(db, 'SELECT * FROM users WHERE email = ? COLLATE NOCASE', em);
  if (!user) return { rejected: await rejectResetCode(db, em) };
  const row = await findActiveReset(db, user.id);
  if (!row) return { rejected: await rejectResetCode(db, em) };
  if ((Number(row.attempts) || 0) >= OTP_MAX_ATTEMPTS) return { rejected: await rejectResetCode(db, em) };
  if (!hexEqual(row.code_hash, hashToken(shaped))) return { rejected: await rejectResetCode(db, em) };
  return { user, row };
}
/* --- Outbound mail --------------------------------------------------------
   Password recovery needs a verified delivery channel. Outbound SMTP runs over
   cloudflare:sockets to Gmail's submission port (465, implicit TLS — port 25 is
   blocked by the platform and is not used here).

   The From address is the company mailbox, which Google actually owns. A
   third-party relay cannot send AS a gmail.com address: SPF would not align and
   Google would reject or spam it. Sending through Google keeps the whole hop
   inside Google.

   Returns { ok: true } or { ok: false, reason }. The reason is for /api/health
   and logs only — it is never echoed to the caller, because telling a caller
   that a delivery path worked for one address and not another would leak
   account state. */

function mailEsc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function b64utf8(s) {
  const bytes = new TextEncoder().encode(String(s));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
/* Bytes to base64 — the same btoa trick, applied to raw octets, for the image
   part of the message. */
function b64bytes(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
/* RFC 2047 PERMITS an encoded-word, and its §6.2 asks you not to use one where
   US-ASCII would do the job. Encoding an all-ASCII subject anyway drops a
   base64 blob into the one header a reader glances at first — the shape a
   filter associates with a message that is hiding something. So encode only
   what cannot travel as it stands: a plain subject goes out plain. */
function encodeSubject(s) {
  const str = String(s);
  if (/^[\x20-\x7e]*$/.test(str)) return str;
  return '=?UTF-8?B?' + b64utf8(str) + '?=';
}

/* RFC 5322 requires a Date, and most filters treat a message without one —
   or without a Message-ID — as forged. Both are exactly the kind of omission
   that sends a legitimate code to Spam. The zone is written +0000 rather than
   the "GMT" toUTCString emits, because GMT is the obsolete form. */
function mailDate() {
  return new Date().toUTCString().replace(/GMT$/, '+0000');
}
function mailMessageId() {
  return randomBytes(12).toString('hex') + '.' + Date.now().toString(36) + '@gmail.com';
}
/* The plain-text alternative is DERIVED from the HTML rather than written a
   second time. Two copies of this copy would drift, and the OTP is the one
   line that must never be allowed to go stale in one of them. */
function htmlToText(html) {
  return String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<img[^>]*\balt="([^"]*)"[^>]*>/gi, '$1')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|tr|td|h[1-6]|li|table)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&mdash;|&#8212;/g, '\u2014')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .split('\n')
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n')
    .trim();
}
/* The DATA payload, built and returned rather than sent, so the exact bytes
   on the wire are something a test can read. */
function buildMailMessage(user, to, subject, htmlBody, related) {
  /* Dot-stuffing: a body line starting with "." would otherwise end the
     message early. Normalise to CRLF, which SMTP requires.
     multipart/alternative, plain FIRST: an HTML-only message is one of the
     oldest spam signals there is, and the plain part is what a filter reads
     to decide what this even is. Date and Message-ID go in the headers for
     the same reason — a legitimate code should not look forged.
     When related parts are supplied the alternatives nest INSIDE a
     multipart/related, which is the only place a cid: image may legally live.
     With none, this is byte-for-byte the plain alternative it always was. */
  const outer = '----=_Part_' + randomBytes(12).toString('hex');
  const alt = '----=_Part_' + randomBytes(12).toString('hex');
  const onePart = (label, value) => [
    '--' + alt,
    'Content-Type: ' + label + '; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    String(value).replace(/\r\n?/g, '\n').replace(/\n+$/, '')
  ].join('\n');
  const alternatives = [
    onePart('text/plain', htmlToText(htmlBody)),
    '',
    onePart('text/html', htmlBody),
    '',
    '--' + alt + '--'
  ].join('\n');
  const hasRelated = Array.isArray(related) && related.length > 0;
  const data = hasRelated
    ? [
        '--' + outer,
        'Content-Type: multipart/alternative; boundary="' + alt + '"',
        '',
        alternatives,
        related.map((r) => [
          '--' + outer,
          'Content-Type: ' + r.type,
          'Content-ID: <' + r.cid + '>',
          'Content-Transfer-Encoding: base64',
          '',
          /* RFC 2045 stops base64 lines at 76 characters. */
          String(r.data).replace(/(.{76})/g, '$1\n').replace(/\n$/, '')
        ].join('\n')).join('\n'),
        '--' + outer + '--'
      ].join('\n')
    : alternatives;
  const contentType = hasRelated
    ? 'multipart/related; boundary="' + outer + '"'
    : 'multipart/alternative; boundary="' + alt + '"';
  const stuffed = data.split('\n').map((l) => (l.charAt(0) === '.' ? '.' + l : l)).join('\n');
  return [
    'From: KTM Studio <' + user + '>',
    'To: <' + to + '>',
    'Subject: ' + encodeSubject(subject),
    'Date: ' + mailDate(),
    'Message-ID: <' + mailMessageId() + '>',
    'MIME-Version: 1.0',
    'Content-Type: ' + contentType,
    'X-Auto-Response-Suppress: All',
    'Auto-Submitted: auto-generated',
    '',
    stuffed.replace(/\n/g, '\r\n')
  ].join('\r\n') + '\r\n.\r\n';
}
/* Point the logo's src at a cid: reference. Returns null when this message
   carries no such image, so the caller knows it has nothing to attach. The
   HTML is deliberately written against a remote URL so that it always stands
   alone — this is the one place that decides whether it gets to stop. */
function inlineLogo(html) {
  const next = String(html).replace(
    /(<img[^>]*\bsrc=")[^"]*ktm-logo-light\.png(")/,
    '$1cid:' + LOGO_CID + '$2'
  );
  return next === String(html) ? null : next;
}
async function smtpSend(env, toAddress, subject, htmlBody, origin) {
  const user = String(env.SMTP_USER || '').trim() || RECOVERY_MAIL_FROM;
  /* Every whitespace is removed, not just the ends: Gmail shows an App
     Password as four groups of four (abcd efgh ijkl mnop) and people paste it
     exactly as shown, so an inner space would otherwise reach AUTH LOGIN and
     fail there with an unhelpful 535. The groups are purely visual — the
     credential is the sixteen characters. */
  const pass = String(env.SMTP_PASSWORD || '').replace(/\s+/g, '');
  if (!pass) return { ok: false, reason: 'SMTP_PASSWORD is not configured' };
  const to = String(toAddress || '').trim();
  if (!to) return { ok: false, reason: 'no recipient' };

  /* Inline the logo, opportunistically. Only when the bytes are genuinely in
     hand does the src become a cid: reference and the image ride along as a
     related part. Every failure path — no ASSETS binding, a missing file, an
     unrecognised src — leaves the message exactly as it was, because a logo
     is never worth losing the code over. This runs inside waitUntil, so it
     adds nothing to the response time an attacker could measure. */
  let html = htmlBody;
  let related = null;
  try {
    const inlined = inlineLogo(htmlBody);
    if (inlined) {
      const assets = getAssets(env);
      const logoUrl = new URL(LOGO_PATH, String(origin || '').trim() || 'https://assets.local');
      const res = assets ? await assets.fetch(new Request(logoUrl.toString())) : null;
      const bytes = res && res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
      if (bytes && bytes.length) {
        html = inlined;
        related = [{ cid: LOGO_CID, type: 'image/png', data: b64bytes(bytes) }];
      }
    }
  } catch (_) { /* keep the remote URL */ }

  let socket = null;
  try {
    /* Lazy, and deliberately so: `cloudflare:sockets` is a Worker built-in that
       plain Node cannot resolve. Importing it here — only on a path that runs
       after the config gate, inside a Worker — keeps this module loadable by the
       test suites while leaving production behaviour identical. */
    const { connect } = await import('cloudflare:sockets');
    socket = connect({ hostname: 'smtp.gmail.com', port: 465 }, { secureTransport: 'on' });
    await socket.opened;

    const reader = socket.readable.getReader();
    const decoder = new TextDecoder();
    const writer = socket.writable.getWriter();
    const out = new TextEncoder();
    const deadline = Date.now() + 20000;
    let buffer = '';

    async function readLine() {
      for (;;) {
        const i = buffer.indexOf('\n');
        if (i >= 0) {
          const line = buffer.slice(0, i);
          buffer = buffer.slice(i + 1);
          return line.replace(/\r$/, '');
        }
        const left = deadline - Date.now();
        if (left <= 0) throw new Error('SMTP read timed out');
        // Race the read against the remaining deadline. A peer that simply stops
        // talking would otherwise leave reader.read() pending forever, and the
        // check above would never run again to break the wait — turning a slow
        // server into a hung request rather than an error.
        const read = reader.read();
        read.catch(() => {}); // also handled on this path, so a timeout cannot strand it
        let timer = null;
        const timeoutPromise = new Promise((_, rej) => {
          timer = setTimeout(() => rej(new Error('SMTP read timed out')), left);
        });
        let chunk;
        try {
          chunk = await Promise.race([read, timeoutPromise]);
        } catch (e) {
          if (timer) clearTimeout(timer);
          // Stop the still-pending read so it cannot resolve after this
          // request's execution context has ended (cross-request promise).
          try { await reader.cancel(); } catch (_) {}
          throw e;
        }
        if (timer) clearTimeout(timer);
        if (chunk.done) throw new Error('SMTP connection closed by peer');
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    }
    /* SMTP replies can span lines: "250-…" then a final "250 …". */
    async function readReply() {
      const lines = [];
      for (;;) {
        const line = await readLine();
        if (line.length < 4) continue;
        lines.push(line);
        if (line[3] === ' ') break;
        if (line[3] !== '-') break;
        if (lines.length > 40) break;
      }
      if (!lines.length) throw new Error('empty SMTP reply');
      return { code: parseInt(lines[0].slice(0, 3), 10), lines, text: lines.join(' | ') };
    }
    async function expect(cmd, want) {
      await writer.write(out.encode(cmd + '\r\n'));
      const r = await readReply();
      if (r.code !== want) {
        throw new Error(String(cmd).split(' ')[0] + ' refused: ' + r.text.slice(0, 200));
      }
      return r;
    }

    const banner = await readReply();
    if (banner.code !== 220) throw new Error('no SMTP banner: ' + banner.text.slice(0, 160));
    /* The client name handed to Gmail in the EHLO. It is echoed verbatim into
       the "Received: from ..." line the reader eventually sees, and `localhost`
       reads the way a broken laptop script reads: every filter on earth knows
       that name, and no mail server in production ever introduces itself with
       it. This is the host that actually sends this mail. */
    await expect('EHLO ' + SMTP_HELO, 250);
    await expect('AUTH LOGIN', 334);
    await expect(b64utf8(user), 334);
    await expect(b64utf8(pass), 235);
    await expect('MAIL FROM:<' + user + '>', 250);
    await expect('RCPT TO:<' + to + '>', 250);
    await expect('DATA', 354);

    const message = buildMailMessage(user, to, subject, html, related);
    await writer.write(out.encode(message));
    const accepted = await readReply();
    if (accepted.code !== 250) throw new Error('message rejected: ' + accepted.text.slice(0, 200));
    try { await writer.write(out.encode('QUIT\r\n')); } catch (_) { /* closing anyway */ }
    return { ok: true, inlined: !!related, logo: related ? related[0].data.length : 0, wire: message.length };
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e).slice(0, 300) };
  } finally {
    try { if (socket) socket.close(); } catch (_) { /* already closed */ }
  }
}

/* The recovery email. Table layout and inline styles only: Gmail strips most
   <style> blocks. The logo is an ABSOLUTE url because email has no origin —
   Gmail blocks remote images until the reader allows them, which is why the
   code itself is plain text and never lives inside an image. */
function recoveryEmailHtml(origin, displayName, otp) {
  const logoUrl = origin
    ? origin.replace(/\/+$/, '') + '/assets/images/ktm-logo-light.png'
    : '';
  const logo = logoUrl
    ? '<img src="' + mailEsc(logoUrl) + '" width="150" alt="KTM Energy Experts" ' +
      'style="display:block;border:0;height:auto;width:150px;max-width:100%">'
    : '';
  /* The name is user-typed, so it is clipped before it reaches the line: an
     unbounded name would push the greeting past the 998-octet cap that RFC
     5322 places on every line of a message. Eighty characters is already far
     past any name anyone types. */
  const nameForMail = Array.from(String(displayName || '')).slice(0, 80).join('');
  const greeting = nameForMail ? 'Hello ' + mailEsc(nameForMail) + ',' : 'Hello,';
  /* Joined by a NEWLINE, not by nothing. Concatenating these elements collapsed
     the whole template into one ~2,600-octet line: past that same 998-octet
     cap, and the exact shape of a base64 spam blob. Every boundary below falls
     after a closing tag or between block elements, where HTML collapses the
     newline back into whitespace that is already there — the reader sees
     nothing. The body style is written as ONE string so the break can never
     land inside an attribute value. */
  return [
    '<!doctype html><html lang="en"><body style="margin:0;padding:0;background:#f4f6f9;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#17304a">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6f9;padding:24px 12px"><tr><td align="center">',
    '<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden">',
    '<tr><td style="padding:26px 32px 18px;border-bottom:1px solid #eef2f7">' + logo + '</td></tr>',
    '<tr><td style="padding:26px 32px 8px">',
    '<h1 style="margin:0 0 16px;font-size:20px;line-height:1.35;font-weight:700;color:#17304a">Reset your KTM Studio password</h1>',
    '<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#3c4a5e">' + greeting + '</p>',
    '<p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#3c4a5e">We received a request to reset the password for your KTM Studio account. Enter the code below to continue.</p>',
    '<p style="margin:0 0 20px;text-align:center"><span style="display:inline-block;font-size:30px;letter-spacing:9px;font-weight:700;color:#17304a;background:#f4f6f9;border:1px dashed #c9d3e0;border-radius:10px;padding:15px 10px 15px 19px">' + mailEsc(otp) + '</span></p>',
    '<p style="margin:0 0 10px;font-size:14px;line-height:1.6;color:#3c4a5e">This code expires in <strong>10 minutes</strong> and can be used <strong>only once</strong>.</p>',
    '<p style="margin:0 0 10px;font-size:14px;line-height:1.6;color:#3c4a5e">If you did not request this, simply ignore this email &mdash; your password has not changed.</p>',
    '<p style="margin:0;font-size:14px;line-height:1.6;color:#3c4a5e">Please do not share this code. KTM Energy Experts will never ask for it.</p>',
    '</td></tr>',
    '<tr><td style="padding:18px 32px 26px;border-top:1px solid #eef2f7">',
    '<p style="margin:0;font-size:12px;line-height:1.7;color:#8494a8">This is an automatically generated email from KTM Energy Experts.<br>Please do not reply to this message.</p>',
    '</td></tr></table>',
    '</td></tr></table></body></html>'
  ].join('\n');
}

/* Issue a fresh code: voids any previous unused one, stores only its hash.
   resendCount is how many times this recovery attempt has already been
   re-issued AFTER the first code (0 on the first). */
async function issuePasswordReset(db, user, resendCount) {
  const raw = String(randomBytes(4).readUInt32BE(0) % 1000000).padStart(6, '0');
  const id = uid('pwr');
  const resend = Number.isFinite(resendCount) && resendCount > 0 ? Math.floor(resendCount) : 0;
  await run(
    db,
    'UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL',
    nowISO(), user.id
  );
  await run(
    db,
    `INSERT INTO password_resets
       (id, user_id, code_hash, expires_at, used_at, resend_count, attempts, created_at)
     VALUES (?, ?, ?, ?, NULL, ?, 0, ?)`,
    id, user.id, hashToken(raw),
    new Date(Date.now() + OTP_TTL_MS).toISOString(),
    resend, nowISO()
  );
  return raw;
}
async function pushNotification(db, partial) {
  const id = uid('ntf');
  await run(
    db,
    `INSERT INTO notifications (id, owner_id, proposal_id, event_id, kind, title, body, read_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    id,
    partial.owner_id,
    partial.proposal_id || null,
    partial.event_id || null,
    partial.kind || 'info',
    partial.title || '',
    partial.body || '',
    nowISO()
  );
  return id;
}
async function recordEvent(db, partial) {
  const id = uid('evt');
  await run(
    db,
    `INSERT INTO portal_events (id, token_id, version_id, proposal_id, owner_id, event_type, meta_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    partial.token_id || null,
    partial.version_id || null,
    partial.proposal_id || null,
    partial.owner_id || null,
    partial.event_type,
    JSON.stringify(partial.meta || {}),
    nowISO()
  );
  return { id, ...partial, created_at: nowISO() };
}
async function notifyFromPortalEvent(db, ev) {
  if (!ev || !ev.owner_id) return null;
  if (ev.event_type === 'suspected_prefetch') return null;
  const kindMeta = NOTIFY_KINDS[ev.event_type];
  if (!kindMeta) return null;
  if (ev.event_type === 'link_opened') {
    const prev = await one(
      db,
      `SELECT id FROM portal_events
       WHERE proposal_id = ? AND owner_id = ? AND event_type = 'link_opened' AND id != ?
       LIMIT 1`,
      ev.proposal_id, ev.owner_id, ev.id
    );
    if (prev) return null;
  }
  const prop = ev.proposal_id
    ? await one(db, 'SELECT customer_name, ref FROM proposals WHERE id = ?', ev.proposal_id)
    : null;
  const who = prop ? (prop.customer_name || prop.ref || 'a proposal') : 'a proposal';
  return pushNotification(db, {
    owner_id: ev.owner_id,
    proposal_id: ev.proposal_id || null,
    event_id: ev.id,
    kind: kindMeta.kind,
    title: kindMeta.title,
    body: who + ' — ' + (ev.event_type || 'event')
  });
}

/* Resolve bindings even if the dashboard renamed them (must still be D1 / Assets). */
function getDb(env) {
  if (env && env.DB && typeof env.DB.prepare === 'function') return env.DB;
  if (!env || typeof env !== 'object') return null;
  for (const key of Object.keys(env)) {
    const v = env[key];
    if (v && typeof v.prepare === 'function' && typeof v.batch === 'function') return v;
  }
  for (const key of Object.keys(env)) {
    const v = env[key];
    if (v && typeof v.prepare === 'function') return v;
  }
  return null;
}
function getAssets(env) {
  if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function') return env.ASSETS;
  if (!env || typeof env !== 'object') return null;
  for (const key of Object.keys(env)) {
    const v = env[key];
    if (v && typeof v.fetch === 'function' && key !== 'DB') {
      /* Workers Assets binding exposes fetch(); skip obvious non-assets */
      if (typeof v.prepare === 'function') continue;
      return v;
    }
  }
  return null;
}
function bindingNames(env) {
  try { return env && typeof env === 'object' ? Object.keys(env).sort() : []; }
  catch (_) { return []; }
}

/* Staff gallery: photo bytes as D1 BLOBs (free tier forever — no R2, no card).
   Browser auto-compresses uploads under ~900 KB so rows stay small.
   Public page stays repo-curated. */
const GALLERY_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const GALLERY_CAT = new Set(['site', 'industrial', 'commercial', 'residential']);
const GALLERY_MAX_BYTES = 900 * 1024;
function safeGalleryName(name) {
  const base = String(name || 'photo.jpg').split('/').pop().replace(/[^a-zA-Z0-9._-]/g, '_');
  const dot = base.lastIndexOf('.');
  const ext = dot >= 0 ? base.slice(dot).toLowerCase() : '';
  const type = GALLERY_MIME[ext];
  if (!type) return null;
  const stem = (dot >= 0 ? base.slice(0, dot) : base).slice(0, 60) || 'photo';
  return { name: stem + ext, type };
}
function publicGallery(g) {
  return {
    id: g.id,
    url: '/api/gallery/file/' + encodeURIComponent(g.id),
    caption: g.caption || '',
    category: g.category || 'site',
    size: g.size || 0,
    created_at: g.created_at
  };
}

/* ---------- API ---------- */
/* ---------- public gallery likes ----------
   The public portfolio page needs real, saved counts without an account.
   A visitor is a random id the page keeps in a first-party cookie (or sends
   as X-Gallery-Visitor); the primary key makes one like per visitor per
   project a database rule, so a double tap or a re-open cannot inflate it and
   a second visit cannot like the same project twice. Nothing personal is
   stored: no user id, no email, no IP. */
const GALLERY_LIKES_DDL = `CREATE TABLE IF NOT EXISTS gallery_likes (
  project_id TEXT NOT NULL,
  visitor_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, visitor_id)
)`;
const galleryLikesSchemasReady = new WeakSet();
async function ensureGalleryLikesSchema(db) {
  if (galleryLikesSchemasReady.has(db)) return;
  await run(db, GALLERY_LIKES_DDL);
  galleryLikesSchemasReady.add(db);
}
/* Project ids are slugs built by the page (name + capacity); anything else is
   not a project we publish, so it is rejected instead of creating rows. */
const GALLERY_PROJECT_ID = /^[a-z0-9][a-z0-9_-]{2,79}$/;
function galleryVisitorId(request) {
  let id = String(request.headers.get('X-Gallery-Visitor') || '').toLowerCase().trim();
  if (!id) {
    const cookie = String(request.headers.get('Cookie') || '');
    const match = cookie.match(/(?:^|;\s*)qs_gallery_visitor=([^;]+)/);
    if (match) {
      try { id = decodeURIComponent(match[1]).toLowerCase().trim(); } catch (_) { id = ''; }
    }
  }
  return /^[a-z0-9]{16,40}$/.test(id) ? id : '';
}
async function handleGalleryLikes(request, db, url, method) {
  await ensureGalleryLikesSchema(db);
  const visitor = galleryVisitorId(request);
  if (method === 'GET') {
    const ids = String(url.searchParams.get('ids') || '')
      .split(',').map(s => s.trim())
      .filter(id => GALLERY_PROJECT_ID.test(id)).slice(0, 80);
    if (!ids.length) return json({ counts: {}, mine: [] });
    const marks = ids.map(() => '?').join(',');
    const counts = {};
    const rows = await all(db,
      'SELECT project_id, COUNT(*) AS n FROM gallery_likes WHERE project_id IN (' + marks + ') GROUP BY project_id',
      ...ids);
    rows.forEach(row => { counts[row.project_id] = Number(row.n) || 0; });
    let mine = [];
    if (visitor) {
      const liked = await all(db,
        'SELECT project_id FROM gallery_likes WHERE visitor_id = ? AND project_id IN (' + marks + ')',
        visitor, ...ids);
      mine = liked.map(row => row.project_id);
    }
    return json({ counts, mine });
  }
  if (method === 'POST') {
    if (!visitor) return json({ error: 'Could not identify this browser. Reload the page and try again.' }, 400);
    const body = await readBody(request);
    const id = String(body.id || '').trim().toLowerCase();
    if (!GALLERY_PROJECT_ID.test(id)) return json({ error: 'Unknown project.' }, 400);
    const liked = body.liked !== false;
    if (liked) {
      await run(db,
        'INSERT OR IGNORE INTO gallery_likes (project_id, visitor_id, created_at) VALUES (?, ?, ?)',
        id, visitor, new Date().toISOString());
    } else {
      await run(db, 'DELETE FROM gallery_likes WHERE project_id = ? AND visitor_id = ?', id, visitor);
    }
    const row = await one(db, 'SELECT COUNT(*) AS n FROM gallery_likes WHERE project_id = ?', id);
    return json({ ok: true, id, liked, count: Number(row && row.n) || 0 });
  }
  return json({ error: 'Method not allowed' }, 405);
}

/* ---------- public gallery feedback ----------
   The portfolio page lets a visitor leave a short note about a project (or
   about the page itself). Like the likes, this is public: the visitor id is a
   random first-party cookie, no account, no email required. A note is plain
   text, capped, rate-limited per visitor, and never rendered back to other
   visitors - the studio reads it. */
const GALLERY_FEEDBACK_DDL = `CREATE TABLE IF NOT EXISTS gallery_feedback (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  visitor_id TEXT NOT NULL,
  name TEXT,
  rating INTEGER,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL
)`;
const galleryFeedbackSchemasReady = new WeakSet();
async function ensureGalleryFeedbackSchema(db) {
  if (galleryFeedbackSchemasReady.has(db)) return;
  await run(db, GALLERY_FEEDBACK_DDL);
  galleryFeedbackSchemasReady.add(db);
}
const GALLERY_FEEDBACK_MAX = 1000;
const GALLERY_FEEDBACK_PER_HOUR = 5;
async function handleGalleryFeedback(request, db, body) {
  await ensureGalleryFeedbackSchema(db);
  const visitor = galleryVisitorId(request);
  if (!visitor) return json({ error: 'Could not identify this browser. Reload the page and try again.' }, 400);
  const raw = String((body && body.message) || '').replace(/\r\n?/g, '\n').trim();
  if (raw.length < 4) return json({ error: 'Write a few words first.' }, 400);
  if (raw.length > GALLERY_FEEDBACK_MAX) return json({ error: 'Please keep the note under 1,000 characters.' }, 400);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(raw)) return json({ error: 'Use plain text only.' }, 400);
  const project = String((body && body.project) || '').trim().toLowerCase();
  if (project && !GALLERY_PROJECT_ID.test(project)) return json({ error: 'Unknown project.' }, 400);
  const name = String((body && body.name) || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const rating = Number.isInteger(body && body.rating) && body.rating >= 1 && body.rating <= 5 ? body.rating : null;
  const since = new Date(Date.now() - 3600000).toISOString();
  const recent = await one(db,
    'SELECT COUNT(*) AS n FROM gallery_feedback WHERE visitor_id = ? AND created_at >= ?', visitor, since);
  if (Number(recent && recent.n) >= GALLERY_FEEDBACK_PER_HOUR) {
    return json({ error: 'That is a few notes already. Please try again in an hour.' }, 429);
  }
  const id = uid('gfb');
  await run(db,
    'INSERT INTO gallery_feedback (id, project_id, visitor_id, name, rating, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id, project || null, visitor, name || null, rating, raw, new Date().toISOString());
  return json({ ok: true, id }, 201);
}

/* ---------- feedback inbox (staff) ----------
   The two public feedback sources - project notes and customer notes on a
   shared quotation - are read together and marked handled in one place. The
   marker lives in its own table so neither source table is rewritten and a
   note can be re-opened without losing the original text. */
const FEEDBACK_STATE_DDL = `CREATE TABLE IF NOT EXISTS feedback_state (
  source TEXT NOT NULL,
  item_id TEXT NOT NULL,
  handled_at TEXT,
  handled_by TEXT,
  PRIMARY KEY (source, item_id)
)`;
const feedbackStateSchemasReady = new WeakSet();
async function ensureFeedbackStateSchema(db) {
  if (feedbackStateSchemasReady.has(db)) return;
  await run(db, FEEDBACK_STATE_DDL);
  feedbackStateSchemasReady.add(db);
}

/* Owner-sees-all applies to quotation feedback exactly as it does to the
   quotation itself: a member reads only their own customers' notes, while the
   public project notes belong to the workspace and are read by everyone. */
async function loadFeedbackInbox(db, scope, user) {
  await ensureGalleryFeedbackSchema(db);
  await ensureFeedbackStateSchema(db);
  const [projectFeedback, proposalFeedback, likes, state] = await Promise.all([
    all(db, 'SELECT id, project_id, name, rating, message, created_at FROM gallery_feedback ORDER BY created_at DESC LIMIT 1000'),
    all(db,
      `SELECT e.id, e.proposal_id, e.owner_id, e.meta_json, e.created_at,
              p.ref, p.customer_name, p.title
         FROM portal_events e LEFT JOIN proposals p ON p.id = e.proposal_id
        WHERE e.event_type = 'proposal_feedback' AND ${OWN_SCOPE_EVENT}
        ORDER BY e.created_at DESC LIMIT 1000`,
      scope, user.id),
    all(db, 'SELECT project_id, created_at FROM gallery_likes ORDER BY created_at DESC LIMIT 5000'),
    all(db, 'SELECT source, item_id, handled_at FROM feedback_state')
  ]);
  return buildInbox({ projectFeedback, proposalFeedback, likes, state, projects: GALLERY_BY_ID });
}

/* One filter vocabulary for the list, the export and the dashboard. */
function feedbackQuery(url) {
  return {
    source: String(url.searchParams.get('source') || 'all'),
    status: String(url.searchParams.get('status') || 'all'),
    rating: Number(url.searchParams.get('rating') || 0) || 0,
    q: String(url.searchParams.get('q') || '').slice(0, 120),
    proposal: String(url.searchParams.get('proposal') || '').slice(0, 80),
    project: String(url.searchParams.get('project') || '').slice(0, 120)
  };
}

async function handleApi(request, env, url, ctx) {
  const db = getDb(env);
  if (!db) {
    return json({
      error: 'D1 database binding is missing.',
      hint: 'In Cloudflare → Workers → quotation-studio → Settings → Bindings, add D1 with variable name DB pointing at quotation-studio-db. Or run: cd platform/cloudflare && npx wrangler deploy',
      bindingNames: bindingNames(env)
    }, 500);
  }

  const method = request.method || 'GET';
  const parts = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);

  try {
    await ensureUsersSchema(db);
    await ensureSessionsSchema(db);
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' &&
        !(parts[0] === 'auth' && parts[1] === 'oauth') && crossSiteBlocked(request, url, env)) {
      return json({
        error: 'Cross-site request blocked. Open Studio from the application website and try again.',
        code: 'ORIGIN_BLOCKED'
      }, 403);
    }
    if (parts[0] === 'auth' && parts[1] === 'oauth') {
      /* The `await` is not decoration: `return somePromise` inside a try block
         does NOT route that promise's rejection through the catch below. An
         error thrown anywhere in the OAuth flow would have escaped handleApi,
         rejected the fetch handler itself, and Cloudflare would answer the
         browser with a bare 502 carrying no JSON — which is exactly what the
         dashboard renders as "Request failed (502)". Awaited, the rejection
         lands in the catch and the client gets JSON with a real status. */
      return withNoStore(await handleOAuth(request, env, d1OAuthStore(db), {
        user: r => requireUser(r, db, env), token: sessionTokenFrom, rateKey: request.headers.get('CF-Connecting-IP') || 'unknown',
        userByToken: token => requireUser(new Request(request.url, {headers:{Authorization:'Bearer '+token}}), db, env),
        canLink: async (user, password, r) => {
          if (!String(user.password_hash).startsWith('oauth-only$')) return password.length <= 128 && verifyPassword(password, user.password_hash);
          const session = await one(db, 'SELECT created_at FROM sessions WHERE token = ? AND user_id = ?', sessionTokenFrom(r), user.id);
          return !!session && Date.parse(session.created_at) > Date.now() - 300000;
        },
        session: user => createSession(db, user, undefined, request),
        cookie: (token, r) => sessionCookie(token, SESSION_DAYS * 86400, r)
      }));
    }
    if (parts[0] === 'auth' && parts[1] === 'phone') {
      /* Same reason as the OAuth call above: without the await a rejection in
         the phone flow bypasses the catch and reaches Cloudflare as a bare
         502. */
      return withNoStore(await handlePhoneAuth(request, env, d1OAuthStore(db), {
        rateKey: request.headers.get('CF-Connecting-IP') || 'unknown',
        session: user => createSession(db, user, undefined, request),
        cookie: (token, r) => sessionCookie(token, SESSION_DAYS * 86400, r)
      }));
    }
    /* PUBLIC GALLERY LIKES - no session: the public portfolio page is not
       behind a login, and the counts are the same for every reader. */
    if (parts[0] === 'gallery' && parts[1] === 'likes' && parts.length === 2 && (method === 'GET' || method === 'POST')) {
      return await handleGalleryLikes(request, db, url, method);
    }
    /* PUBLIC GALLERY FEEDBACK - also no session; the studio reads the notes. */
    if (parts[0] === 'gallery' && parts[1] === 'feedback' && parts.length === 2 && method === 'POST') {
      const body = await readBody(request);
      return await handleGalleryFeedback(request, db, body);
    }
    /* AUTH */
    if (parts[0] === 'auth' && parts[1] === 'register' && method === 'POST') {
      /* Admin-only: only admin/owner/delegated team manager can create new team members.
         Public self-registration is disabled for security. */
      const actor = await requireUser(request, db, env);
      if (!actor) return json({ error: 'Not signed in' }, 401);
      const actorArs = await loadArsRules(db);
      if (!canManageTeam(actor, env, actorArs)) return json({ error: 'Only admin or owner can create accounts.' }, 403);

      const body = await readBody(request);
      const email = String(body.email || '').trim().toLowerCase();
      const name = String(body.name || '').trim() || email.split('@')[0] || 'User';
      const password = String(body.password || '');

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return json({ error: 'Enter a valid email address (for example name@company.com).' }, 400);
      }
      const policy = passwordPolicyError(password);
      if (policy) return json({ error: policy }, 400);

      const existing = await one(db, 'SELECT id FROM users WHERE email = ? COLLATE NOCASE', email);
      if (existing) {
        return json({ error: 'An account with this email already exists.' }, 409);
      }

      /* Admin or Owner can assign any role; Admin/Owner require role guard password. */
      const department = departmentValue(body.department);
      const roleKey = String(body.role || 'sales').trim().toLowerCase().replace(/\s+/g, '_');
      let role = 'sales', roleCustom = null;
      if (roleKey === 'admin') role = 'admin';
      else if (roleKey === 'owner') role = 'owner';
      else if (roleKey === 'manager') role = 'manager';
      else if (roleKey === 'sales' || roleKey === 'editor') role = 'sales';
      else if (roleKey === 'production') role = 'production';
      else if (roleKey === 'site_engineer') role = 'site_engineer';
      else if (roleKey === 'viewer') role = 'viewer';
      else { role = 'custom'; roleCustom = String(body.role || '').trim(); }

      const customKey = (roleCustom || '').trim().toLowerCase().replace(/\s+/g, '_');
      if (role === 'custom' && (customKey === 'admin' || customKey === 'owner')) {
        role = customKey;
        roleCustom = null;
      }

      /* Require full Admin/Owner + 3-attempt verified role authorization password whenever creating Admin or Owner. */
      if (role === 'owner' || role === 'admin') {
        if (!canManagePower(actor, env)) {
          return json({ error: 'Only Admin or Owner can create Admin or Owner accounts.' }, 403);
        }
        const auth = await verifyRoleElevatePassword(db, request, actor, body.confirmPassword, env);
        if (!auth.ok) return json(auth.body, auth.status);
      }

      const fullAccess = (role === 'admin' || role === 'owner' || body.fullAccess) ? 1 : 0;
      const user = {
        id: uid('usr'),
        email,
        name: name.slice(0, 120),
        password_hash: hashPassword(password),
        role,
        role_custom: roleCustom,
        full_access: fullAccess,
        department,
        created_at: nowISO(),
        updated_at: nowISO()
      };
      await run(
        db,
        `INSERT INTO users (id, email, name, password_hash, role, role_custom, full_access, department, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        user.id, user.email, user.name, user.password_hash, user.role, user.role_custom,
        user.full_access, user.department, user.created_at, user.updated_at
      );
      await logActivity(db, request, actor, 'member.created', 'user', user.id, user.name,
        'Role: ' + roleDisplay(user));
      await touchSyncState(db, 'team');
      /* Send welcome email in background with temporary password. */
      runBackground(ctx, sendWelcomeEmail(env, email, user.name, password, roleDisplay(user), url.origin));
      const arsRules = await loadArsRules(db);
      return json({ member: memberPayload(user, env, null, { contact: true, signin: true, arsRules }) }, 201);
    }

    if (parts[0] === 'auth' && parts[1] === 'login' && method === 'POST') {
      /* ONE message for BOTH failure paths, on purpose. Saying "no such
         account" only for an unknown address would let anyone test which
         addresses are registered (user enumeration). Attaching the create-account
         hint to the shared failure keeps the guidance and leaks nothing. */
      const LOGIN_FAILED = 'Invalid email or password. Contact your administrator or administration team for account access.';
      const body = await readBody(request);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      /* "Remember me" is OFF by default: session cookie (no Max-Age) plus the
         12-hour server cap. Ticking it restores the 30-day behaviour. */
      const remember = body.remember === true || body.remember === 'true';
      const loginBlocked = await authThrottleCheck(db, request, email);
      if (loginBlocked != null) return authLimited(loginBlocked);
      if (!email || !password) {
        await authThrottleFail(db, request, email);
        return json({ error: LOGIN_FAILED }, 401);
      }
      const user = await one(db, 'SELECT * FROM users WHERE email = ? COLLATE NOCASE', email);
      if (!user || !verifyPassword(password, user.password_hash)) {
        await authThrottleFail(db, request, email);
        return json({ error: LOGIN_FAILED }, 401);
      }
      await authThrottleSuccess(db, email);
      await applyOwnerBootstrap(db, env, user);
      if (Number(user.disabled || 0) === 1) {
        return json({ error: 'This account has been disabled by your administrator.', code: 'ACCOUNT_DISABLED' }, 403);
      }
      const arsRules = await loadArsRules(db);
      const loginPerms = resolveArsPermissions(user, arsRules, env).effective;
      const loginIsField = request.headers.get('X-KTM-Surface') === 'field' || url.searchParams.get('surface') === 'field';
      const effectiveRemember = remember || (loginIsField && body.remember === undefined);
      if (!isAdminEmail(user, env) && roleRank(permissionRole(user, env)) < roleRank('owner')) {
        if (loginIsField && loginPerms.fieldAppLogin === false) {
          return json({ error: 'Field App sign-in is disabled for your account by your administrator.', code: 'FIELD_APP_DISABLED' }, 403);
        }
        if (!loginIsField && loginPerms.login === false) {
          return json({ error: 'Portal sign-in for your account is currently paused by your administrator.', code: 'LOGIN_PAUSED' }, 403);
        }
      }
      const ttlMs = effectiveRemember ? SESSION_DAYS * 864e5 : SESSION_HOURS_SHORT * 3600 * 1000;
      const sess = await createSession(db, user, ttlMs, request);
      await logActivity(db, request, user, 'auth.login', 'session', '', user.name, effectiveRemember ? 'Signed in (keep signed in)' : 'Signed in');
      return json(
        { user: publicUser(user, env, arsRules), token: sess.token, expiresAt: sess.expiresAt },
        200,
        authHeaders(sess.token, request, effectiveRemember)
      );
    }

    if (parts[0] === 'auth' && parts[1] === 'logout' && method === 'POST') {
      const token = sessionTokenFrom(request);
      if (token) {
        let sessUser = null;
        try {
          sessUser = await one(db, 'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?', token);
        } catch (_) {}
        await run(db, 'DELETE FROM sessions WHERE token = ?', token);
        if (sessUser) await logActivity(db, request, sessUser, 'auth.logout', 'session', '', sessUser.name, 'Signed out');
      }
      return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0, request) });
    }

    if ((parts[0] === 'auth' && parts[1] === 'me' && method === 'GET') ||
        (parts[0] === 'me' && parts.length === 1 && method === 'GET')) {
      const user = await requireUser(request, db, env);
      if (!user) return json({ error: 'Not signed in' }, 401);
      const arsRules = await loadArsRules(db);
      const extraHeaders = user._sessionPersistent && user._sessionToken
        ? authHeaders(user._sessionToken, request, true)
        : undefined;
      return json({ user: publicUser(user, env, arsRules) }, 200, extraHeaders);
    }

    if (parts[0] === 'avatar' && parts[1] && parts.length === 2 && method === 'GET') {
      const viewer = await requireUser(request, db, env);
      if (!viewer) return json({ error: 'Not signed in' }, 401);
      const targetId = decodeURIComponent(parts[1]);
      const target = await one(db, 'SELECT id, photo, photo_at FROM users WHERE id = ?', targetId);
      if (!target || !target.photo) return json({ error: 'Avatar not found' }, 404);
      const parsed = parsePhotoDataUrl(target.photo);
      if (!parsed.ok || parsed.clear) return json({ error: 'Avatar not found' }, 404);
      const etag = '"' + String(target.photo_at || 1) + '"';
      const cacheHeaders = {
        'Content-Type': parsed.mime,
        'Cache-Control': 'private, max-age=604800, immutable',
        'ETag': etag,
        'X-Content-Type-Options': 'nosniff'
      };
      if (request.headers.get('If-None-Match') === etag) {
        return new Response(null, { status: 304, headers: cacheHeaders });
      }
      const b64 = parsed.dataUrl.slice(parsed.dataUrl.indexOf(',') + 1);
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      return new Response(bytes, { status: 200, headers: cacheHeaders });
    }

    // --- Password recovery (owner decision, 2026-10-10) --------------------
    // The fail-closed gate is lifted: a verified delivery channel now exists
    // (outbound SMTP over cloudflare:sockets, sending as the company mailbox).
    //
    // Uniformity is the load-bearing property here. Whether or not the address
    // has an account, the caller sees the SAME status and the SAME body at every
    // step — accepted, cooling down, over the resend limit, throttled. Account
    // state is only ever revealed by a code the caller already holds.
    if (parts[0] === 'auth' && parts[1] === 'forgot-password' && method === 'POST') {
      const body = await readBody(request);
      const email = String(body.email || '').trim().toLowerCase();

      // Fail closed, before the throttle (which touches storage) and before any
      // account lookup: a deployment with no delivery channel must answer every
      // address identically AND do exactly the same work for each, or the
      // difference in status — or in effort — becomes an oracle.
      if (!recoveryConfigured(env)) return recoveryUnavailable();

      const blocked = await recoveryThrottleCheck(db, request, email);
      if (blocked != null) return recoveryLimited(blocked);

      const ACCEPTED = {
        ok: true,
        message: 'If that email has an account, a reset code is on its way. Check your inbox and spam folder.'
      };

      // Empty/malformed input is not a lookup and spends no budget — but it
      // still returns the same body, so a probe learns nothing either way.
      if (!email) return json(ACCEPTED, 200);

      // Issuance state is tracked for EVERY address, including ones with no
      // account. If only real accounts were counted, an over-limit reply would
      // confirm the account exists; tracking both keeps the reply identical.
      const issuance = await one(db, 'SELECT * FROM auth_throttles WHERE scope = ?', 'recovery-issued:' + email);
      const now = Date.now();
      const windowStart = (issuance && issuance.window_start) || 0;
      const issuedCount = (issuance && issuance.window_count) || 0;
      const nextAllowed = (issuance && issuance.blocked_until) || 0;
      const attemptLive = windowStart && now - windowStart < OTP_TTL_MS;

      if (attemptLive && issuedCount >= 1 + OTP_MAX_RESENDS) {
        return json({
          error: 'Too many codes have been requested for this attempt. Please wait a few minutes and start again.',
          code: 'RESEND_LIMIT'
        }, 429, { 'Retry-After': String(Math.ceil((windowStart + OTP_TTL_MS - now) / 1000)) });
      }
      if (attemptLive && now < nextAllowed) {
        return json({
          error: 'Please wait a moment before requesting another code.',
          code: 'RESEND_COOLDOWN'
        }, 429, { 'Retry-After': String(Math.max(1, Math.ceil((nextAllowed - now) / 1000))) });
      }

      // A known account gets a code; an unknown one follows the identical path
      // minus the send. The response below is the same either way.
      const user = await one(db, 'SELECT * FROM users WHERE email = ? COLLATE NOCASE', email);
      if (user) {
        // `issuedCount` is how many codes this attempt has already produced, so
        // it IS this issuance's resend number: 0 on the first, 1 on the second.
        const otp = await issuePasswordReset(db, user, attemptLive ? issuedCount : 0);
        const origin = String(env.PUBLIC_ORIGIN || env.OAUTH_PUBLIC_ORIGIN || '').trim();
        const html = recoveryEmailHtml(origin, user.name, otp);
        const to = user.email;
        // The send runs AFTER the reply. Awaiting it here would make a known
        // address answer measurably slower than an unknown one, and that timing
        // gap would become an oracle the body no longer exposes. waitUntil keeps
        // the isolate alive until it settles, so nothing is dropped either.
        ctx.waitUntil(smtpSend(env, to, RECOVERY_MAIL_SUBJECT, html, origin).then((sent) => {
          if (sent.ok) {
            // Positive evidence for wrangler tail. Without it a successful
            // send and a send that never ran would look identical in the
            // stream, and "no error appeared" is not proof that mail left.
            // The recipient and the code are deliberately absent: the log is
            // read by the account owner, but neither belongs in one.
            console.log('recovery.sent', JSON.stringify({ bytes: html.length, inlined: !!sent.inlined, logo: sent.logo || 0, wire: sent.wire || 0 }));
          } else {
            // For wrangler tail and /api/health. Never echoed to the caller: a
            // delivery-specific error only ever fires for real accounts.
            console.log('recovery.send_failed', JSON.stringify({ reason: sent.reason }));
          }
        }));
      }

      // Record the issuance for BOTH branches so the counters advance in step.
      if (attemptLive) {
        await run(
          db,
          `UPDATE auth_throttles SET window_count = ?, blocked_until = ? WHERE scope = ?`,
          issuedCount + 1, now + OTP_RESEND_COOLDOWN_MS, 'recovery-issued:' + email
        );
      } else {
        await run(
          db,
          `INSERT INTO auth_throttles (scope, fails, blocked_until, window_start, window_count)
           VALUES (?, 0, ?, ?, 1)
           ON CONFLICT(scope) DO UPDATE SET blocked_until = excluded.blocked_until,
             window_start = excluded.window_start, window_count = excluded.window_count`,
          'recovery-issued:' + email, now + OTP_RESEND_COOLDOWN_MS, now
        );
      }
      await recoveryThrottleHit(db, request, email);
      return json(ACCEPTED, 200);
    }

    // Step 2 of the recovery flow: prove the code BEFORE asking for a new
    // password, so nobody types a password and only then learns the code was
    // wrong. The code is deliberately NOT consumed here — the caller still has
    // to set the password, and burning it now would strand anyone whose chosen
    // password failed policy. It runs through the same gate as the reset below,
    // so the two cannot disagree about what counts as valid.
    if (parts[0] === 'auth' && parts[1] === 'verify-code' && method === 'POST') {
      const body = await readBody(request);
      const email = String(body.email || '').trim().toLowerCase();
      const code = String(body.code || '').replace(/\s+/g, '');

      // Fail closed first, exactly like the other two recovery routes. With no
      // delivery channel no code can ever exist, and gating AFTER the throttle
      // would let the difference between "503 here" and "429 there" say whether
      // an address has storage behind it.
      if (!recoveryConfigured(env)) return recoveryUnavailable();

      const blocked = await recoveryThrottleCheck(db, request, email);
      if (blocked != null) return recoveryLimited(blocked);
      await recoveryThrottleHit(db, request, email);

      const checked = await checkResetCode(db, email, code);
      if (checked.rejected) return checked.rejected;
      return json({ ok: true, message: 'Code verified. Choose a new password.' }, 200);
    }

    if (parts[0] === 'auth' && parts[1] === 'reset-password' && method === 'POST') {
      const body = await readBody(request);
      const email = String(body.email || '').trim().toLowerCase();
      const code = String(body.code || '').replace(/\s+/g, '');
      const password = String(body.password || '');

      // Fail closed first, ahead of both the policy check and the throttle: when
      // the channel is off no code can be valid, and answering "bad password"
      // here while forgot-password answers 503 would give one deployment two
      // different faces.
      if (!recoveryConfigured(env)) return recoveryUnavailable();

      // Cheap first among the real checks: a malformed password is a client-side
      // problem and costs no attempt against the code.
      const policy = passwordPolicyError(password);
      if (policy) return json({ error: policy }, 400);

      const blocked = await recoveryThrottleCheck(db, request, email);
      if (blocked != null) return recoveryLimited(blocked);
      await recoveryThrottleHit(db, request, email);

      const checked = await checkResetCode(db, email, code);
      if (checked.rejected) return checked.rejected;
      const { user, row } = checked;

      await run(db, 'UPDATE password_resets SET used_at = ? WHERE id = ?', nowISO(), row.id);
      await run(db, 'UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hashPassword(password), nowISO(), user.id);
      // A password change voids every other session: whoever holds the code
      // has proven control of the mailbox, and stale cookies must not outlive
      // that decision.
      await revokeUserSessions(db, user.id, null);
      await authThrottleSuccess(db, user.email);
      await logActivity(db, request, user, 'auth.password_changed', 'user', user.id, user.name, 'Reset via verification code');
      return json({ ok: true, message: 'Password updated. You can sign in now.' }, 200);
    }

    if (parts[0] === 'auth' && parts[1] === 'change-password' && method === 'POST') {
      const sessionUser = await requireUser(request, db, env);
      if (!sessionUser) return json({ error: 'Sign in required' }, 401);
      const body = await readBody(request);
      const currentPassword = String(body.currentPassword || '');
      const newPassword = String(body.newPassword || '');
      if (!verifyPassword(currentPassword, sessionUser.password_hash)) {
        return json({ error: 'Current password is incorrect.' }, 400);
      }
      const policy = passwordPolicyError(newPassword);
      if (policy) return json({ error: policy }, 400);
      if (verifyPassword(newPassword, sessionUser.password_hash)) {
        return json({ error: 'New password must be different from the current password.' }, 400);
      }
      await run(
        db,
        'UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?',
        hashPassword(newPassword), nowISO(), sessionUser.id
      );
      const keep = sessionTokenFrom(request);
      await revokeUserSessions(db, sessionUser.id, keep);
      await logActivity(db, request, sessionUser, 'auth.password_changed', 'user', sessionUser.id, sessionUser.name, 'Changed own password');
      return json({
        ok: true,
        message: 'Password changed. Other signed-in sessions were signed out.'
      });
    }

    /* Admin password reset: admin/owner can reset any team member's password. */
    if (parts[0] === 'team' && parts[1] === 'reset-password' && method === 'POST') {
      const actor = await requireUser(request, db, env);
      if (!actor) return json({ error: 'Sign in required' }, 401);
      const actorArs = await loadArsRules(db);
      if (!canManageTeam(actor, env, actorArs)) return json({ error: 'Only admin or owner can reset passwords.' }, 403);
      const body = await readBody(request);
      const targetId = String(body.userId || '');
      const newPassword = String(body.newPassword || '');
      const target = await one(db, 'SELECT * FROM users WHERE id = ?', targetId);
      if (!target) return json({ error: 'User not found' }, 404);
      if (isAdminEmail(target, env) && target.id !== actor.id) {
        return json({ error: 'Only the system Admin can reset the system Admin password.' }, 403);
      }
      if (String(target.role || '').toLowerCase() === 'admin' && permissionRole(actor, env) !== 'admin') {
        return json({ error: 'Only an Admin can reset another Admin password.' }, 403);
      }
      if (!canManagePower(actor, env) && roleRank(permissionRole(target, env)) >= roleRank('owner')) {
        return json({ error: 'Only full Admin or Owner can reset an Owner password.' }, 403);
      }
      const policy = passwordPolicyError(newPassword);
      if (policy) return json({ error: policy }, 400);
      await run(db, 'UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?',
        hashPassword(newPassword), nowISO(), target.id);
      /* Revoke all sessions for the target user — they must sign in again. */
      await revokeUserSessions(db, target.id);
      await logActivity(db, request, actor, 'member.password_reset', 'user', target.id, target.name, 'Password reset by admin');
      runBackground(ctx, sendAdminResetEmail(env, target.email, target.name, newPassword, url.origin, target.mail_off));
      return json({ ok: true, message: 'Password reset. The member must sign in again.' });
    }

    if ((parts[0] === 'auth' && parts[1] === 'profile' && (method === 'POST' || method === 'PATCH')) ||
        (parts[0] === 'me' && parts.length === 1 && (method === 'PATCH' || method === 'POST'))) {
      const sessionUser = await requireUser(request, db, env);
      if (!sessionUser) return json({ error: 'Sign in required' }, 401);
      const body = await readBody(request);
      const sessionArs = await loadArsRules(db);
      /* Display data + personal preferences: name, phone, social links, photo, theme, mailOff. */
      const next = {
        name: sessionUser.name,
        phone: sessionUser.phone || '',
        roleCustom: sessionUser.role_custom || null,
        department: sessionUser.department || '',
        instagram: sessionUser.instagram_url || '',
        linkedin: sessionUser.linkedin_url || '',
        custom: sessionUser.custom_url || '',
        photo: sessionUser.photo || '',
        photoAt: Number(sessionUser.photo_at || 0),
        theme: sessionUser.theme || '',
        mailOff: Number(sessionUser.mail_off || 0)
      };
      if (body.department != null) {
        if (!canManageTeam(sessionUser, env, sessionArs)) {
          return json({ error: 'Only admin or owner can change departments.' }, 403);
        }
        next.department = departmentValue(body.department);
      }
      if (body.name != null) {
        const name = String(body.name || '').trim().replace(/\s+/g, ' ');
        if (!name) return json({ error: 'Name cannot be empty.' }, 400);
        next.name = name.slice(0, 120);
      }
      if (body.phone != null) {
        const phone = String(body.phone || '').trim().slice(0, 30);
        if (phone && !/^[0-9+\-().\s]{3,30}$/.test(phone)) {
          return json({ error: 'A phone number may contain digits and the characters + - ( ) only.' }, 400);
        }
        next.phone = phone;
      }
      if (body.photo !== undefined) {
        const parsedPhoto = parsePhotoDataUrl(body.photo);
        if (parsedPhoto.error) return json({ error: parsedPhoto.error }, 400);
        next.photo = parsedPhoto.clear ? '' : parsedPhoto.dataUrl;
        next.photoAt = parsedPhoto.clear ? 0 : Date.now();
      }
      if (body.theme != null) {
        const t = String(body.theme || '').trim().toLowerCase();
        if (t && !['light', 'dark', 'system'].includes(t)) {
          return json({ error: 'Invalid theme preference.' }, 400);
        }
        next.theme = t || 'system';
      }
      const mailOffChanged = typeof body.mailOff === 'boolean' && (body.mailOff ? 1 : 0) !== next.mailOff;
      if (typeof body.mailOff === 'boolean') {
        next.mailOff = body.mailOff ? 1 : 0;
      }
      /* Social profile links. Display data only — shown as buttons on the
         member card, team-wide, because a social profile is public anyway and
         the point is reaching the person. An empty value simply means "not
         shared", never an error. A bare handle is completed to that platform's
         own URL; anything else must already be an http(s) URL, so a stray paste
         cannot smuggle a javascript: or data: scheme into an <a href>. */
      const socialLink = (kind, raw) => {
        const v = String(raw || '').trim().slice(0, 300);
        if (!v) return { value: '' };
        const base = kind === 'instagram' ? 'https://instagram.com/' : 'https://www.linkedin.com/in/';
        const url = v.charAt(0) === '@'
          ? base + v.replace(/^@+/, '')
          : (/^https?:\/\//i.test(v) ? v : base + v.replace(/^\/+/, ''));
        if (!/^https?:\/\/[^\s]+$/i.test(url)) return { error: true };
        return { value: url };
      };
      if (body.instagram != null) {
        const parsed = socialLink('instagram', body.instagram);
        if (parsed.error) return json({ error: 'That does not look like an Instagram link.' }, 400);
        next.instagram = parsed.value;
      }
      if (body.linkedin != null) {
        const parsed = socialLink('linkedin', body.linkedin);
        if (parsed.error) return json({ error: 'That does not look like a LinkedIn link.' }, 400);
        next.linkedin = parsed.value;
      }
      /* The "any other link" field. Same contract as the two platform links —
         display data, team-visible, empty means "not shared" rather than an
         error — but with NO bare-handle completion, because a custom link has
         no platform to complete to: it must already be an http(s) URL. The
         scheme check is what stops a stray paste smuggling javascript: or
         data: into the button's href. */
      if (body.custom != null) {
        const v = String(body.custom || '').trim().slice(0, 300);
        if (v && !/^https?:\/\/[^\s]+$/i.test(v)) {
          return json({ error: 'That does not look like a link. Start it with https://' }, 400);
        }
        next.custom = v;
      }
      /* The display title, accepted as `title` or `roleCustom`. Validated by
         parseRoleTitle, which maps NOTHING: a title is wording and can never
         decide power, so typing "owner" or "admin" here changes a label. An
         explicitly empty value clears the title rather than erroring, which is
         how a member undoes a title they no longer want. */
      const rawTitle = body.title != null ? body.title : body.roleCustom;
      if (rawTitle != null) {
        const typed = String(rawTitle).trim();
        if (!typed) {
          next.roleCustom = null;
        } else {
          const parsed = parseRoleTitle(typed);
          if (parsed.error) return json({ error: parsed.error }, 400);
          next.roleCustom = parsed.roleCustom;
        }
      }
      /* profile_done flips on any successful save. It is what hides the
         one-time "update your role and info" nudge, and it is a display flag:
         it appears in no gate and no query that decides permission. */
      await run(
        db,
        `UPDATE users SET name = ?, phone = ?, role_custom = ?, department = ?, instagram_url = ?, linkedin_url = ?, custom_url = ?, photo = ?, photo_at = ?, theme = ?, mail_off = ?, profile_done = 1, updated_at = ? WHERE id = ?`,
        next.name, next.phone, next.roleCustom, next.department, next.instagram, next.linkedin, next.custom, next.photo, next.photoAt, next.theme, next.mailOff, nowISO(), sessionUser.id
      );
      sessionUser.name = next.name;
      sessionUser.phone = next.phone;
      sessionUser.role_custom = next.roleCustom;
      sessionUser.department = next.department;
      sessionUser.instagram_url = next.instagram;
      sessionUser.linkedin_url = next.linkedin;
      sessionUser.custom_url = next.custom;
      sessionUser.photo = next.photo;
      sessionUser.photo_at = next.photoAt;
      sessionUser.theme = next.theme;
      sessionUser.mail_off = next.mailOff;
      sessionUser.profile_done = 1;
      if (mailOffChanged) {
        await ensureAccessRequestsSchema(db);
        if (next.mailOff === 1) {
          const existingMailReq = await one(
            db,
            "SELECT id FROM access_requests WHERE user_id = ? AND kind = 'mail' AND status = 'pending'",
            sessionUser.id
          );
          if (!existingMailReq) {
            await run(
              db,
              `INSERT INTO access_requests (id, user_id, kind, perm_key, reason, status, decided_by, decided_at, note, created_at)
               VALUES (?, ?, 'mail', 'mail_notifications', ?, 'pending', '', '', '', ?)`,
              uid('req'), sessionUser.id,
              String(body.mailOffReason || 'Member paused non-essential work emails').trim().slice(0, 400),
              nowISO()
            );
          }
        } else {
          await run(
            db,
            "UPDATE access_requests SET status = 'approved', decided_by = ?, decided_at = ?, note = 'Re-enabled by member' WHERE user_id = ? AND kind = 'mail' AND status = 'pending'",
            sessionUser.id, nowISO(), sessionUser.id
          );
        }
        await logActivity(db, request, sessionUser, next.mailOff ? 'mail.paused' : 'mail.enabled', 'user', sessionUser.id, next.name, next.mailOff ? 'Paused work emails' : 'Re-enabled work emails');
      } else {
        await logActivity(db, request, sessionUser, 'auth.profile_updated', 'user', sessionUser.id, next.name, next.department ? 'Dept: ' + next.department : '');
      }
      await touchSyncState(db, 'team');
      return json({ user: publicUser(sessionUser, env, sessionArs) });
    }

    /* Excel-first equipment catalogue: status checks are read-only; data sync
       remains an explicit owner/admin action. Preserve the legacy POST alias. */
    if (parts[0] === 'catalogue') {
      if (parts.length === 2 && parts[1] === 'status' && method === 'GET') {
        const current = await requireUser(request, db, env);
        if (!current) return json({ error: 'Sign in to check the connected Excel workbook.' }, 401);
        try {
          const canSync = canManagePower(current, env);
          // Returning from an explicit Excel edit can bypass metadata cache,
          // never the existing sync permission or the manual data-sync step.
          const status = await catalogueStatus(env, db, canSync && url.searchParams.get('fresh') === '1');
          return json({ ok: true, ...status, canSync });
        } catch (e) {
          console.error('[catalogue/status]', e && e.message ? e.message : e);
          return json({ error: e && e.code === 'NOT_CONFIGURED' ? 'The Excel catalogue connection is not configured.' : 'Workbook status could not be checked. The last saved catalogue is unchanged.',
            code: e && e.code === 'NOT_CONFIGURED' ? 'NOT_CONFIGURED' : 'CATALOGUE_STATUS_UNAVAILABLE' }, e && e.code === 'NOT_CONFIGURED' ? 503 : 502);
        }
      }
      if (parts.length === 1 && method === 'GET') {
        const stored = await readCatalogue(db);
        if (!stored) return json({ error: 'Catalogue has not been synced yet. Open Quotation Studio and click "Sync Catalogue".' }, 404);
        return json({ ok: true, catalogue: stored });
      }
      /* Browser-side sync, for hosts where one request cannot afford to read
         the workbook (Workers Free: 10 ms CPU). Same owner/admin gate as the
         one-request sync below. Step 1 relays the exact file without touching
         its bytes; step 2 checks and saves the rows that browser read from it. */
      if (parts.length === 2 && parts[1] === 'workbook' && method === 'GET') {
        const current = await requireUser(request, db, env);
        if (!current || !canManagePower(current, env)) {
          return json({ error: 'Only the owner (or an elevated admin) can sync the equipment catalogue.' }, 403);
        }
        try {
          const file = await openCatalogueWorkbook(env);
          const meta = file.sourceMeta;
          const sourceHeader = Buffer.from(JSON.stringify({
            fileId: meta.fileId, fileName: meta.fileName, revision: meta.revision,
            checksum: meta.checksum || '', modifiedAt: meta.modifiedAt || ''
          })).toString('base64url');
          return new Response(file.body, { status: 200, headers: {
            'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
            'X-Catalogue-Source': sourceHeader
          } });
        } catch (e) {
          console.error('[catalogue/workbook]', e && e.message ? e.message : e);
          return catalogueSyncFailure(e, 'The workbook could not be read from Google Drive. The last saved catalogue is unchanged.', 'CATALOGUE_SOURCE_UNAVAILABLE');
        }
      }
      if (parts.length === 2 && parts[1] === 'import' && method === 'POST') {
        const current = await requireUser(request, db, env);
        if (!current || !canManagePower(current, env)) {
          return json({ error: 'Only the owner (or an elevated admin) can sync the equipment catalogue.' }, 403);
        }
        try {
          const result = await importCatalogueRows(env, db, await readBody(request));
          try { await run(db, 'DELETE FROM excel_product_catalog_cache WHERE catalog_key = ?', 'products'); } catch (_) {}
          return json({ ok: true, ...result });
        } catch (e) {
          console.error('[catalogue/import]', e && e.message ? e.message : e);
          return catalogueSyncFailure(e, 'The catalogue could not be saved. The last saved catalogue is unchanged.', 'CATALOGUE_IMPORT_FAILED');
        }
      }
      if (method === 'POST' && (parts.length === 1 || (parts.length === 2 && parts[1] === 'sync'))) {
        const current = await requireUser(request, db, env);
        if (!current || !canManagePower(current, env)) {
          return json({ error: 'Only the owner (or an elevated admin) can sync the equipment catalogue.' }, 403);
        }
        try {
          const result = await syncCatalogue(env, db);
          try { await run(db, 'DELETE FROM excel_product_catalog_cache WHERE catalog_key = ?', 'products'); } catch (_) {}
          return json({ ok: true, ...result });
        } catch (e) {
          console.error('[catalogue/sync]', e && e.message ? e.message : e);
          return catalogueSyncFailure(e, 'Catalogue sync failed. Save the workbook and retry; the last saved catalogue is unchanged.', 'CATALOGUE_SYNC_FAILED');
        }
      }
    }

    /* Site location resolve + NASA resource — same flow as the Excel
       workbook (forward geocode of the location text, then NASA POWER),
       server-side so no API key or token ever reaches the browser. Any
       signed-in user may resolve; results are cached in D1. */
    if (parts[0] === 'site' && parts[1] === 'resolve' && method === 'GET') {
      const user = await requireUser(request, db, env);
      if (!user) return json({ error: 'Sign in required' }, 401);
      const q = String(url.searchParams.get('q') || '');
      try {
        const r = await resolveLocation(env, db, q);
        return json({ ok: true, ...r });
      } catch (e) {
        if (e && e.code === 'NOT_FOUND') return json({ error: e.message, code: 'NOT_FOUND' }, 404);
        if (e && e.code === 'BAD_QUERY') return json({ error: e.message, code: 'BAD_QUERY' }, 400);
        return json({ error: 'Location resolve failed: ' + (e && e.message ? e.message : e) }, 502);
      }
    }
    if (parts[0] === 'site' && parts[1] === 'resource' && method === 'GET') {
      const user = await requireUser(request, db, env);
      if (!user) return json({ error: 'Sign in required' }, 401);
      const lat = parseFloat(url.searchParams.get('lat') || '');
      const lng = parseFloat(url.searchParams.get('lng') || '');
      try {
        const r = await fetchSiteResource(env, db, lat, lng);
        return json({ ok: true, ...r });
      } catch (e) {
        if (e && e.code === 'BAD_COORDINATES') return json({ error: e.message, code: 'BAD_COORDINATES' }, 400);
        return json({ error: 'NASA resource fetch failed: ' + (e && e.message ? e.message : e) }, 502);
      }
    }

    if (parts[0] === 'health' && method === 'GET') {
      /* Role configuration warnings (P1 conflict + malformed values).
         Deliberately reports STATE ONLY: no email address, no count of admins,
         and no hint that a designated admin exists — this route is
         unauthenticated, so anything it says is public. */
      const warnings = rolesIssues(env);
      /* The elevation column arrives by migration, not implicitly. Until it is
         applied, elevation cannot work and every read of it has to be
         defensive — so say so here rather than let an operator discover it by
         watching a dropdown do nothing. One row, no user data returned. */
      let hasElevationColumn = true;
      try {
        const col = await one(
          db,
          "SELECT name FROM pragma_table_info('users') WHERE name = 'is_admin'"
        );
        hasElevationColumn = !!col;
      } catch (_) {
        hasElevationColumn = false;
      }
      if (!hasElevationColumn) {
        warnings.push(
          'The users.is_admin column is missing, so elevation is unavailable. Apply platform/migrations/005-is-admin.sql (back up the users table first), then verify with 005-is-admin-verify.sql.'
        );
      }
      const release = await resolveWorkerReleaseInfo(db, env, url);
      return json({
        ok: true,
        phase: 'E',
        build: 'workspace-5',
        codeVersion: CODE_VERSION,
        release,
        storage: 'cloudflare-d1',
        time: nowISO(),
        project: 'quotation-studio',
        bindings: bindingNames(env),
        hasDb: true,
        hasAssets: !!getAssets(env),
        sending: {
          manualChannels: Object.keys(SEND_CHANNELS),
          providerDelivery: false,
          note: 'Manual WhatsApp/email record share_clicked only. Delivered requires a future provider webhook.'
        },
        /* Password recovery. Reports only whether the delivery channel is
           configured — never the address, never a password — so an operator can
           tell "secret not set" apart from "mail is not arriving". The same
           answer goes to every caller. */
        recovery: {
          selfService: true,
          channel: 'smtp',
          deliveryConfigured: Boolean(String(env.SMTP_PASSWORD || '').replace(/\s+/g, '')),
          codeTtlMinutes: Math.round(OTP_TTL_MS / 60000),
          resendLimit: OTP_MAX_RESENDS,
          verifyAttempts: OTP_MAX_ATTEMPTS
        },
        features: {
          notifications: true,
          tasks: true,
          reports: true,
          amc: true,
          amcFieldTracking: true,
          amcExcelSync: true,
          ars: true,
          syncState: true,
          roles: ['admin', 'owner', 'manager', 'sales', 'viewer', 'custom'],
          /* Power levels, exposed as capabilities rather than titles. */
          roleCustomTitles: true,
          ownerSeesAll: true,
          elevation: hasElevationColumn
        },
        ...(url.searchParams.get('driveProbe') === '1'
          ? { proposalsDriveProbe: await probeProposalsDriveReadiness(db, env) }
          : {}),
        warnings
      });
    }

    /* Public customer portal (token only) */
    /* GET snapshot for portal.js — same contract as the local server. */
    if (parts[0] === 'portal' && parts[1] === 'proposal' && method === 'GET') {
      const raw = String(url.searchParams.get('t') || '').trim();
      const tok = await one(db, 'SELECT * FROM access_tokens WHERE token_hash = ?', hashToken(raw));
      if (!raw || !tok || !tokenIsActive(tok)) {
        return json({ error: 'This proposal link is invalid, expired, or has been revoked. Please contact the sender for a new link or the PDF.' }, 404);
      }
      const version = await one(db, 'SELECT * FROM proposal_versions WHERE id = ?', tok.version_id);
      if (!version) return json({ error: 'The published proposal version is no longer available.' }, 404);
      let snapshot;
      try { snapshot = JSON.parse(version.snapshot_json); }
      catch (_) { return json({ error: 'Published proposal data could not be read.' }, 500); }
      const ua = (request.headers.get('user-agent') || '').slice(0, 180);
      const isPrefetch = /bot|crawl|spider|preview|whatsapp|facebookexternalhit|slackbot|twitterbot|linkedinbot|discordbot|embedly|quora/i.test(ua)
        || String(request.headers.get('purpose') || '').toLowerCase() === 'prefetch'
        || String(request.headers.get('sec-purpose') || '').toLowerCase().includes('prefetch');
      const now = nowISO();
      if (isPrefetch) {
        const ev = await recordEvent(db, {
          token_id: tok.id,
          version_id: version.id,
          proposal_id: tok.proposal_id,
          owner_id: tok.owner_id,
          event_type: 'suspected_prefetch',
          meta: { ua }
        });
        await notifyFromPortalEvent(db, ev);
      } else {
        await run(
          db,
          `UPDATE access_tokens SET
             open_count = open_count + 1,
             first_opened_at = COALESCE(first_opened_at, ?),
             last_opened_at = ?
           WHERE id = ?`,
          now, now, tok.id
        );
        tok.open_count = (tok.open_count || 0) + 1;
        const ev = await recordEvent(db, {
          token_id: tok.id,
          version_id: version.id,
          proposal_id: tok.proposal_id,
          owner_id: tok.owner_id,
          event_type: 'link_opened',
          meta: { ua, openCount: tok.open_count }
        });
        await notifyFromPortalEvent(db, ev);
        /* The customer has actually looked at it: a quotation that was only
           'sent' moves to 'viewed' on the first real open. The WHERE clause
           keeps it one-way - a reply, an accepted or a rejected proposal is
           never dragged back, and a prefetch above never triggers it. */
        const viewedRes = await run(
          db,
          "UPDATE proposals SET status = 'viewed', updated_at = ?, revision = COALESCE(revision, 1) + 1 WHERE id = ? AND status = 'sent'",
          now, tok.proposal_id
        );
        if (viewedRes && viewedRes.meta && viewedRes.meta.changes > 0) {
          const viewedRow = await one(db, 'SELECT * FROM proposals WHERE id = ?', tok.proposal_id);
          if (viewedRow) await syncProposalStatusToCrm(db, viewedRow, null);
          await touchSyncState(db, 'proposals');
        }
      }
      const tokenFormat = normalizeLinkFormat('', tok.label || '');
      return json({
        version: publicVersion(version),
        snapshot,
        access: {
          expiresAt: tok.expires_at || null,
          openCount: tok.open_count || 0,
          feedbackAvailable: true,
          label: tok.label || '',
          proposalFormat: tokenFormat,
          formatLocked: tokenFormat === 'full' || tokenFormat === 'power',
          privacyNote: 'Opening this link may be recorded so the sender can follow up. No payment data is collected here.'
        }
      });
    }

    if (parts[0] === 'portal' && parts[1] === 'feedback' && parts.length === 2 && method === 'POST') {
      if (Number(request.headers.get('content-length')) > 8192) return json({ error: 'Feedback is too large.' }, 413);
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).length > 8192) return json({ error: 'Feedback is too large.' }, 413);
      let body; try { body = JSON.parse(rawBody); } catch (_) { return json({ error: 'Invalid JSON.' }, 400); }
      const saved = await submitFeedback(d1FeedbackStore(db), body);
      await touchSyncState(db, 'feedback');
      return json(saved, saved.feedback.duplicate ? 200 : 201);
    }

    if (parts[0] === 'portal' && parts[1] === 'feedback' && parts.length === 4 && parts[3] === 'reply' && method === 'POST') {
      const replyUser = await requireUser(request, db, env);
      if (!replyUser) return json({ error: 'Sign in required' }, 401);
      const replyPerms = resolveArsPermissions(replyUser, await loadArsRules(db), env).effective;
      const replyCanWrite = !!(replyPerms.exportShare || replyPerms.quotationsWrite);
      if (!replyCanWrite) return json({ error: 'Your role can read feedback but cannot send replies.' }, 403);
      const rawBody = await request.text();
      let body; try { body = JSON.parse(rawBody); } catch (_) { return json({ error: 'Invalid JSON.' }, 400); }
      const sent = await submitReply(d1FeedbackStore(db), parts[2], body);
      await touchSyncState(db, 'feedback');
      return json(sent, 200);
    }

    if (parts[0] === 'portal' && parts[1] === 'event' && method === 'POST') {
      const body = await readBody(request);
      const raw = String(body.token || body.t || '').trim();
      const eventType = String(body.eventType || body.type || '').trim();
      if (!raw || !eventType) return json({ error: 'token and eventType required' }, 400);
      /* Same allowlist as the local server. */
      const allowed = {
        pdf_download_requested: true,
        section_view: true,
        interest_recorded: true,
        survey_requested: true
      };
      if (!allowed[eventType]) return json({ error: 'Unsupported portal event' }, 400);
      const tok = await one(db, 'SELECT * FROM access_tokens WHERE token_hash = ?', hashToken(raw));
      if (!tok || !tokenIsActive(tok)) return json({ error: 'Invalid token' }, 404);
      const ev = await recordEvent(db, {
        token_id: tok.id,
        version_id: tok.version_id,
        proposal_id: tok.proposal_id,
        owner_id: tok.owner_id,
        event_type: eventType,
        meta: sanitizePortalMeta(body.meta)
      });
      await notifyFromPortalEvent(db, ev);
      await syncPortalEventToCrm(db, tok.proposal_id, eventType, sanitizePortalMeta(body.meta));
      return json({ ok: true });
    }

    /* Public Solar Enquiry & Instant PM Surya Ghar Estimate endpoint (rate-safe, honeypot-guarded, no secret key in browser JS). */
    if (parts[0] === 'crm' && parts[1] === 'public-enquiry' && parts.length === 2 && method === 'OPTIONS') {
      await ensureCrmSchema(db);
      const preCfg = await loadCrmChannelConfigs(db);
      const corsCheck = resolveCrmPublicCorsOrigin(request, url, preCfg.website);
      return new Response(null, {
        status: corsCheck.ok ? 204 : 403,
        headers: {
          'Access-Control-Allow-Origin': corsCheck.headerOrigin,
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          Vary: 'Origin'
        }
      });
    }

    if (parts[0] === 'crm' && parts[1] === 'public-enquiry' && parts.length === 2 && method === 'POST') {
      await ensureCrmSchema(db);
      const preCfg = await loadCrmChannelConfigs(db);
      const corsCheck = resolveCrmPublicCorsOrigin(request, url, preCfg.website);
      const corsHeaders = { 'Access-Control-Allow-Origin': corsCheck.headerOrigin, Vary: 'Origin' };
      if (!corsCheck.ok) {
        return json({ error: 'Origin is not permitted by Website Form CORS allowlist.' }, 403, corsHeaders);
      }
      if (preCfg.website && preCfg.website.enabled === false && String(request.headers.get('Origin') || '') && String(request.headers.get('Origin') || '') !== url.origin) {
        return json({ error: 'External website enquiry capture is currently paused.', code: 'CONNECTOR_PAUSED' }, 403, corsHeaders);
      }
      const body = await readBody(request);
      if (String(body.website_hp || body.honeypot || '').trim()) {
        return json({ ok: true, ignored: true }, 200, corsHeaders);
      }
      const name = String(body.name || '').trim().slice(0, 140);
      const phone = String(body.phone || body.whatsapp || '').trim().slice(0, 40);
      const mobile10 = normalizeIndianMobile10(phone);
      if (!name || !mobile10) {
        return json({ error: 'Please enter your name and a valid 10-digit mobile number.' }, 400, corsHeaders);
      }
      const category = String(body.category || 'Residential').trim().slice(0, 50) || 'Residential';
      const bill = Math.max(500, Number(body.monthlyBill) || 0);
      const estimate = computeSolarInstantEstimate({ monthlyBill: bill, category, capacityKw: body.capacityKw });
      const utmSource = String(body.utmSource || '').trim().toLowerCase();
      let source = 'Solar Enquiry Page';
      if (utmSource.includes('insta') || utmSource === 'ig') source = 'Instagram';
      else if (utmSource.includes('fb') || utmSource.includes('facebook') || utmSource.includes('meta')) source = 'Facebook Ads';
      else if (utmSource.includes('google') || utmSource.includes('gads')) source = 'Google Ads';
      else if (utmSource.includes('whatsapp') || utmSource === 'wa') source = 'WhatsApp';
      else if (utmSource.includes('linkedin')) source = 'LinkedIn';
      else if (utmSource.includes('indiamart')) source = 'IndiaMART';
      else if (utmSource.includes('justdial')) source = 'JustDial';

      let matchedCampId = '';
      const utmCamp = String(body.utmCampaign || '').trim().toLowerCase();
      if (utmCamp) {
        const cRow = await one(db, 'SELECT id FROM crm_campaigns WHERE LOWER(utm_campaign) = ? LIMIT 1', utmCamp);
        if (cRow && cRow.id) matchedCampId = cRow.id;
      }

      const roofType = String(body.roofType || '').trim().slice(0, 80);
      const discom = String(body.discom || '').trim().slice(0, 80);
      const noteParts = [
        estimate.recommendedKw + ' kWp est.',
        roofType || '',
        discom || '',
        String(body.message || '').trim().slice(0, 180)
      ].filter(Boolean);

      const ins = await insertInboundCrmLead(db, {
        name,
        company: String(body.company || '').trim().slice(0, 140),
        phone,
        whatsapp: phone,
        email: String(body.email || '').trim().slice(0, 140),
        city: String(body.city || '').trim().slice(0, 80),
        address: String(body.address || '').trim().slice(0, 240),
        source,
        campaignId: matchedCampId,
        category,
        capacityKw: estimate.recommendedKw,
        monthlyBill: bill,
        estimatedValue: estimate.grossCost,
        message: noteParts.join(' · '),
        survey: {
          roofType: roofType || 'RCC Flat',
          discom: discom || 'MSEDCL · Three Phase',
          recommendedKw: estimate.recommendedKw,
          shadowFreeSqft: estimate.roofAreaSqft,
          subsidyEligibleInr: estimate.subsidyInr,
          utmSource: String(body.utmSource || '').slice(0, 60),
          utmCampaign: String(body.utmCampaign || '').slice(0, 80)
        }
      });
      const cfg = await loadCrmChannelConfigs(db);
      cfg.website = cfg.website || { enabled: true, allowedOrigins: '*', totalCaptured: 0 };
      cfg.website.lastWebhookAt = nowISO();
      if (!ins.duplicate) cfg.website.totalCaptured = (Number(cfg.website.totalCaptured) || 0) + 1;
      await saveCrmChannelConfigs(db, cfg);
      const bizWa = String((cfg.whatsapp && cfg.whatsapp.businessPhone) || '').replace(/\D+/g, '');
      return json({
        ok: true,
        duplicate: ins.duplicate,
        merged: !!ins.merged,
        leadCode: ins.lead && ins.lead.leadCode,
        estimate,
        businessWhatsapp: bizWa.length >= 10 ? (bizWa.length === 10 ? '91' + bizWa : bizWa) : ''
      }, ins.duplicate ? 200 : 201, corsHeaders);
    }

    /* Multi-channel webhook intake & provider webhooks (Website CORS, JustDial, Meta Lead Ads, Google Ads, WhatsApp Cloud). */
    if (parts[0] === 'crm' && parts[1] === 'intake' && parts.length === 2 && method === 'OPTIONS') {
      await ensureCrmSchema(db);
      const preCfg = await loadCrmChannelConfigs(db);
      const corsCheck = resolveCrmPublicCorsOrigin(request, url, preCfg.website);
      return new Response(null, {
        status: corsCheck.ok ? 204 : 403,
        headers: {
          'Access-Control-Allow-Origin': corsCheck.headerOrigin,
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-CRM-Intake-Key',
          Vary: 'Origin'
        }
      });
    }

    if (parts[0] === 'crm' && parts[1] === 'intake' && parts.length === 2 && (method === 'POST' || method === 'GET')) {
      await ensureCrmSchema(db);
      const cfg = await loadCrmChannelConfigs(db);
      const corsCheck = resolveCrmPublicCorsOrigin(request, url, cfg.website);
      const corsHeaders = { 'Access-Control-Allow-Origin': corsCheck.headerOrigin, Vary: 'Origin' };
      if (!corsCheck.ok) {
        return json({ error: 'Origin is not permitted by Website Form CORS allowlist.' }, 403, corsHeaders);
      }
      const expectedKey = await getOrCreateCrmIntakeKey(db, false);
      const providedKey = String(request.headers.get('X-CRM-Intake-Key') || url.searchParams.get('key') || '').trim();
      if (!providedKey || providedKey !== expectedKey) {
        return json({ error: 'Valid CRM intake key required' }, 401, corsHeaders);
      }
      const body = method === 'POST' ? await readBody(request) : Object.fromEntries(url.searchParams.entries());
      const name = String(body.name || body.sender_name || body.full_name || body.customer_name || '').trim().slice(0, 140);
      const phone = String(body.phone || body.sender_mobile || body.mobile || body.whatsapp || '').trim().slice(0, 40);
      if (!name && !phone) return json({ error: 'Enquiry name or phone is required' }, 400, corsHeaders);
      const source = String(body.source || body.channel || url.searchParams.get('source') || 'Webhook').trim().slice(0, 60) || 'Webhook';
      const srcLower = source.toLowerCase();
      if ((srcLower.includes('justdial') && cfg.justdial && cfg.justdial.enabled === false) ||
          (srcLower.includes('google form') && cfg.googleForms && cfg.googleForms.enabled === false) ||
          (srcLower.includes('website') && cfg.website && cfg.website.enabled === false) ||
          (srcLower.includes('gmail') && cfg.gmail && cfg.gmail.enabled === false) ||
          (srcLower.includes('outlook') && cfg.outlook && cfg.outlook.enabled === false) ||
          (srcLower.includes('linkedin') && cfg.linkedin && cfg.linkedin.enabled === false)) {
        return json({ error: source + ' connector is currently paused in Settings -> Connections.', code: 'CONNECTOR_PAUSED' }, 403, corsHeaders);
      }
      const extId = String(body.leadid || body.UNIQUE_QUERY_ID || body.externalId || '').trim();
      const inserted = await insertInboundCrmLead(db, {
        name,
        company: body.company || body.sender_company || '',
        phone,
        whatsapp: body.whatsapp || phone,
        email: body.email || body.sender_email || '',
        city: body.city || body.sender_city || body.area || '',
        address: body.address || body.location || '',
        source,
        campaignId: body.campaignId || body.campaign_id || '',
        category: body.category || 'Residential',
        capacityKw: body.capacityKw || body.capacity_kw || body.kwp || 0,
        monthlyBill: body.monthlyBill || body.monthly_bill || body.bill || 0,
        estimatedValue: body.estimatedValue || body.estimated_value || 0,
        message: body.message || body.subject || body.note || '',
        extTag: extId ? (source.toLowerCase().replace(/\s+/g, '') + ':' + extId) : ''
      });
      const hitProvider = srcLower.includes('justdial') ? 'justdial'
        : srcLower.includes('google form') ? 'googleForms'
        : srcLower.includes('gmail') ? 'gmail'
        : srcLower.includes('outlook') ? 'outlook'
        : srcLower.includes('linkedin') ? 'linkedin'
        : srcLower.includes('website') ? 'website'
        : '';
      if (hitProvider && cfg[hitProvider]) {
        cfg[hitProvider].lastWebhookAt = nowISO();
        if (!inserted.duplicate) cfg[hitProvider].totalCaptured = (Number(cfg[hitProvider].totalCaptured) || 0) + 1;
        await saveCrmChannelConfigs(db, cfg);
      }
      return json({ ok: true, duplicate: inserted.duplicate, lead: inserted.lead }, inserted.duplicate ? 200 : 201, corsHeaders);
    }

    /* Official Meta (Facebook & Instagram Lead Ads) Webhook: GET verification + POST leadgen */
    if (parts[0] === 'crm' && parts[1] === 'webhooks' && parts[2] === 'meta' && parts.length === 3) {
      await ensureCrmSchema(db);
      const cfg = await loadCrmChannelConfigs(db);
      const verifyTok = String((cfg.meta && cfg.meta.verifyToken) || '');
      if (method === 'GET') {
        const hubMode = url.searchParams.get('hub.mode');
        const hubToken = url.searchParams.get('hub.verify_token');
        const hubChallenge = url.searchParams.get('hub.challenge') || '';
        if (hubMode === 'subscribe' && verifyTok && hubToken === verifyTok) {
          return new Response(String(hubChallenge), { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
        }
        return json({ error: 'Meta webhook verify_token mismatch' }, 403);
      }
      if (method === 'POST') {
        if (cfg.meta && cfg.meta.enabled === false) {
          return json({ error: 'Meta Lead Ads connector is currently paused in Settings -> Connections.', code: 'CONNECTOR_PAUSED' }, 403);
        }
        const providedTok = String(url.searchParams.get('token') || request.headers.get('X-Hub-Verify-Token') || '').trim();
        if (!verifyTok || providedTok !== verifyTok) {
          return json({ error: 'Valid Meta webhook token required' }, 401);
        }
        const body = await readBody(request);
        const entries = Array.isArray(body.entry) ? body.entry : [];
        const created = [];
        for (const entry of entries) {
          const changes = Array.isArray(entry && entry.changes) ? entry.changes : [];
          for (const ch of changes) {
            const val = (ch && ch.value) || {};
            const leadgenId = String(val.leadgen_id || val.id || '').trim();
            let fieldData = Array.isArray(val.field_data) ? val.field_data : [];
            if (!fieldData.length && leadgenId && cfg.meta && cfg.meta.pageAccessToken) {
              try {
                const gRes = await fetch('https://graph.facebook.com/v20.0/' + encodeURIComponent(leadgenId) + '?access_token=' + encodeURIComponent(cfg.meta.pageAccessToken));
                if (gRes.ok) {
                  const gJson = await gRes.json();
                  if (Array.isArray(gJson.field_data)) fieldData = gJson.field_data;
                }
              } catch (_) {}
            }
            const fMap = {};
            for (const f of fieldData) {
              if (f && f.name) fMap[String(f.name).toLowerCase()] = Array.isArray(f.values) ? f.values[0] : f.value;
            }
            const name = String(fMap.full_name || fMap.name || val.full_name || '').trim();
            const phone = String(fMap.phone_number || fMap.phone || val.phone_number || '').trim();
            if (!name && !phone && !leadgenId) continue;
            const isIg = String(val.platform || body.object || '').toLowerCase().includes('ig') || String(body.object || '').toLowerCase() === 'instagram';
            const ins = await insertInboundCrmLead(db, {
              name: name || ('Meta Enquiry ' + leadgenId.slice(-6)),
              company: fMap.company_name || fMap.company || '',
              phone,
              email: fMap.email || '',
              city: fMap.city || '',
              source: isIg ? 'Instagram' : 'Facebook Ads',
              category: fMap.segment || 'Residential',
              monthlyBill: Number(fMap.monthly_bill || fMap.electricity_bill || 0) || 0,
              capacityKw: Number(fMap.capacity_kw || 0) || 0,
              message: val.ad_name ? ('Meta Ad: ' + val.ad_name) : 'Captured via Meta Lead Ads webhook',
              extTag: leadgenId ? ('meta:' + leadgenId) : ''
            });
            created.push(ins.lead);
          }
        }
        cfg.meta.lastWebhookAt = nowISO();
        cfg.meta.totalCaptured = (Number(cfg.meta.totalCaptured) || 0) + created.length;
        await saveCrmChannelConfigs(db, cfg);
        return json({ ok: true, captured: created.length, leads: created }, 201);
      }
    }

    /* Official Google Ads Lead Form Extension Webhook: POST /api/crm/webhooks/google */
    if (parts[0] === 'crm' && parts[1] === 'webhooks' && parts[2] === 'google' && parts.length === 3 && method === 'POST') {
      await ensureCrmSchema(db);
      const cfg = await loadCrmChannelConfigs(db);
      if (cfg.googleAds && cfg.googleAds.enabled === false) {
        return json({ error: 'Google Ads webhook is currently paused in Settings -> Connections.', code: 'CONNECTOR_PAUSED' }, 403);
      }
      const body = await readBody(request);
      const expectedGKey = String((cfg.googleAds && cfg.googleAds.webhookKey) || '');
      const sentKey = String(body.google_key || url.searchParams.get('key') || '').trim();
      if (!expectedGKey || sentKey !== expectedGKey) {
        return json({ error: 'Invalid google_key for Google Ads webhook' }, 401);
      }
      const cols = Array.isArray(body.user_column_data) ? body.user_column_data : [];
      const colMap = {};
      for (const c of cols) {
        if (c && c.column_id) colMap[String(c.column_id).toUpperCase()] = c.string_value || '';
      }
      const name = String(colMap.FULL_NAME || [colMap.FIRST_NAME, colMap.LAST_NAME].filter(Boolean).join(' ') || body.name || '').trim();
      const phone = String(colMap.PHONE_NUMBER || body.phone || '').trim();
      if (!name && !phone) return json({ error: 'Google Ads payload missing FULL_NAME and PHONE_NUMBER' }, 400);
      const leadId = String(body.lead_id || '').trim();
      const ins = await insertInboundCrmLead(db, {
        name: name || 'Google Ads Enquiry',
        company: colMap.COMPANY_NAME || '',
        phone,
        email: colMap.EMAIL || colMap.WORK_EMAIL || '',
        city: colMap.CITY || colMap.POSTAL_CODE || '',
        source: 'Google Ads',
        message: body.campaign_id ? ('Google Ads Campaign #' + body.campaign_id) : 'Google Ads Lead Form',
        extTag: leadId ? ('gads:' + leadId) : ''
      });
      cfg.googleAds.lastWebhookAt = nowISO();
      if (!ins.duplicate) cfg.googleAds.totalCaptured = (Number(cfg.googleAds.totalCaptured) || 0) + 1;
      await saveCrmChannelConfigs(db, cfg);
      return json({ ok: true, duplicate: ins.duplicate, lead: ins.lead }, ins.duplicate ? 200 : 201);
    }

    /* Official WhatsApp Cloud API Webhook: GET verification + POST inbound customer message */
    if (parts[0] === 'crm' && parts[1] === 'webhooks' && parts[2] === 'whatsapp' && parts.length === 3) {
      await ensureCrmSchema(db);
      const cfg = await loadCrmChannelConfigs(db);
      const verifyTok = String((cfg.whatsapp && cfg.whatsapp.verifyToken) || '');
      if (method === 'GET') {
        const hubMode = url.searchParams.get('hub.mode');
        const hubToken = url.searchParams.get('hub.verify_token');
        const hubChallenge = url.searchParams.get('hub.challenge') || '';
        if (hubMode === 'subscribe' && verifyTok && hubToken === verifyTok) {
          return new Response(String(hubChallenge), { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
        }
        return json({ error: 'WhatsApp webhook verify_token mismatch' }, 403);
      }
      if (method === 'POST') {
        if (cfg.whatsapp && cfg.whatsapp.enabled === false) {
          return json({ error: 'WhatsApp Cloud webhook is currently paused in Settings -> Connections.', code: 'CONNECTOR_PAUSED' }, 403);
        }
        const providedTok = String(url.searchParams.get('token') || request.headers.get('X-Hub-Verify-Token') || '').trim();
        if (!verifyTok || providedTok !== verifyTok) {
          return json({ error: 'Valid WhatsApp webhook token required' }, 401);
        }
        const body = await readBody(request);
        const entries = Array.isArray(body.entry) ? body.entry : [];
        let processed = 0;
        for (const entry of entries) {
          for (const ch of (entry.changes || [])) {
            const val = (ch && ch.value) || {};
            const contacts = Array.isArray(val.contacts) ? val.contacts : [];
            const messages = Array.isArray(val.messages) ? val.messages : [];
            for (let i = 0; i < messages.length; i++) {
              const msg = messages[i];
              const fromPhone = String(msg.from || '').trim();
              const profileName = String((contacts[i] && contacts[i].profile && contacts[i].profile.name) || (contacts[0] && contacts[0].profile && contacts[0].profile.name) || 'WhatsApp Contact').trim();
              const textBody = String((msg.text && msg.text.body) || msg.type || 'WhatsApp message').trim();
              if (!fromPhone) continue;
              const digits10 = fromPhone.replace(/\D+/g, '').slice(-10);
              const existingLead = digits10.length === 10
                ? ((await findCrmLeadsByMobile(db, digits10))[0] || null)
                : null;
              if (existingLead) {
                const stamp = nowISO();
                const tl = parseSafeJsonArray(existingLead.timeline_json);
                tl.unshift({ id: uid('tl'), type: 'whatsapp', text: 'Inbound WhatsApp: ' + textBody.slice(0, 400), byName: profileName, createdAt: stamp });
                await run(db, 'UPDATE crm_leads SET timeline_json = ?, updated_at = ? WHERE id = ?', JSON.stringify(tl.slice(0, 120)), stamp, existingLead.id);
                await touchSyncState(db, 'crm');
              } else {
                await insertInboundCrmLead(db, {
                  name: profileName,
                  phone: '+' + fromPhone.replace(/^\+/, ''),
                  whatsapp: '+' + fromPhone.replace(/^\+/, ''),
                  source: 'WhatsApp',
                  message: textBody,
                  extTag: msg.id ? ('waba:' + msg.id) : ''
                });
              }
              processed++;
            }
          }
        }
        cfg.whatsapp.lastWebhookAt = nowISO();
        await saveCrmChannelConfigs(db, cfg);
        return json({ ok: true, processed }, 200);
      }
    }

    /* Staff session required below */
    const user = await requireUser(request, db, env);
    if (!user) return json({ error: 'Sign in required' }, 401);
    const arsRules = await loadArsRules(db);
    const arsResolved = resolveArsPermissions(user, arsRules, env);
    const userPerms = arsResolved.effective;
    const canWrite = !!userPerms.quotationsWrite;
    const canExportShare = !!userPerms.exportShare;
    const canAmcSitesWrite = !!userPerms.amcSitesWrite;
    const canAmcTasksAssign = !!userPerms.amcTasksAssign;
    const canAmcWorkRecord = !!userPerms.amcWorkRecord;
    const canFieldAppLogin = userPerms.fieldAppLogin !== false;
    const canFieldScheduleSelf = !!userPerms.fieldScheduleSelf;
    const canFieldAssignOthers = !!userPerms.fieldAssignOthers;
    const canFieldViewAll = !!userPerms.fieldViewAll;
    const canFieldEditTask = canAmcTasksAssign || canFieldAssignOthers || (arsResolved.gates && arsResolved.gates['action:fieldEditTask'] === true);
    const canAmcDelete = requireRole(user, 'manager', env);
    const canWriteAmc = canAmcSitesWrite;
    const canWriteGallery = !!userPerms.galleryWrite;
    const canViewAnalytics = !!userPerms.analytics;
    const canAdmin = canManageTeam(user, env, arsRules);
    const canPower = canManagePower(user, env);
    const isFieldSurface = request.headers.get('X-KTM-Surface') === 'field' || url.searchParams.get('surface') === 'field';
    if (isFieldSurface && !canPower && !canFieldAppLogin && parts[0] !== 'auth') {
      return json({ error: 'Field App access is disabled for your account. Contact your administrator to enable App Login in Access Control.', code: 'FIELD_APP_DISABLED' }, 403);
    }
    if (!canPower) {
      if (parts[0] === 'proposals' && !checkArsCustomGate(arsResolved, 'panel:proposals', true)) {
        return json({ error: 'Quotations access is restricted for your account by a custom Access Control policy.', code: 'CUSTOM_CONTROL_DENIED' }, 403);
      }
      if (parts[0] === 'proposals' && parts[1] && parts.length === 2 && method === 'DELETE' && !checkArsCustomGate(arsResolved, 'action:proposalDelete', true)) {
        return json({ error: 'Deleting quotations is disabled for your account by Access Control.', code: 'CUSTOM_CONTROL_DENIED' }, 403);
      }
      if (parts[0] === 'amc' && !isFieldSurface && !checkArsCustomGate(arsResolved, 'panel:amc', true)) {
        return json({ error: 'AMC panel access is restricted for your account by Access Control.', code: 'CUSTOM_CONTROL_DENIED' }, 403);
      }
      if (parts[0] === 'amc' && parts[1] === 'excel' && method !== 'GET' && !checkArsCustomGate(arsResolved, 'action:amcExcelSync', true)) {
        return json({ error: 'AMC Excel import/sync is disabled for your account by Access Control.', code: 'CUSTOM_CONTROL_DENIED' }, 403);
      }
      if (parts[0] === 'amc' && parts[1] === 'report' && !checkArsCustomGate(arsResolved, 'action:fieldCustomerReport', true)) {
        return json({ error: 'Customer service report access is disabled for your account by Access Control.' }, 403);
      }
      if (parts[0] === 'reports' && parts[1] === 'drive' && !checkArsCustomGate(arsResolved, 'panel:reports', true)) {
        return json({ error: 'Reports & Analytics access is restricted for your account by Access Control.' }, 403);
      }
      if (parts[0] === 'crm' && !(parts[1] === 'connections' && method === 'GET') && !checkArsCustomGate(arsResolved, 'panel:sales', true)) {
        return json({ error: 'Sales & CRM access is restricted for your account by Access Control.' }, 403);
      }
      if (parts[0] === 'finance' && !checkArsCustomGate(arsResolved, 'panel:finance', true)) {
        return json({ error: 'Finance & Billing access is restricted for your account by Access Control.' }, 403);
      }
      if (parts[0] === 'gallery' && method !== 'GET' && !checkArsCustomGate(arsResolved, 'panel:gallery', true)) {
        return json({ error: 'Gallery management is restricted for your account by Access Control.' }, 403);
      }
    }
    /* Owner-sees-all + ARS allProposals. Bound into every OWN_SCOPE guard below. */
    const scope = userPerms.allProposals ? null : user.id;

    if (parts[0] === 'sync-state' && parts.length === 1 && method === 'GET') {
      return json(await readSyncState(db));
    }

    const accessActor=u=>u&&({id:u.id,name:u.name,manager:requireRole(u,'owner',env),writer:requireRole(u,'sales',env)});
    const accessStore=d1AccessStore(db,accessActor,{
      companyMetrics:async()=>companyMetrics(await all(db,'SELECT status FROM proposals'),await all(db,'SELECT status,due_at FROM tasks')),
      companyFinance:async()=>quotedFinance(await all(db,'SELECT status, capacity, form_json FROM proposals'),proposalQuotedValue),
      companyFollowups:async()=>(await all(db,"SELECT * FROM tasks ORDER BY due_at IS NULL,due_at ASC LIMIT 200")).filter((r)=>!r.deleted_at).map(publicTask)
    });
    if(parts[0]==='workspace'){
      if(method==='POST'&&!request.headers.get('Authorization')&&!request.headers.get('X-QS-Session'))return json({error:'Sign in again before changing access.',code:'SESSION_HEADER_REQUIRED'},403);
      const payload=method==='POST'?await boundedJson(request):{};
      const current=await requireUser(request,db,env);
      const result=await accessService.handleWorkspace({store:accessStore,actor:accessActor(current),route:parts.slice(1),method,body:payload});
      if(method==='POST'&&result.status<400){await touchSyncState(db,'team');await touchSyncState(db,'notifications');}
      return json(result.body,result.status);
    }
    if(accessService.companyRoute(parts)&&!await accessService.membershipAccess(accessStore,accessActor(user))){
      return json({error:'Company membership requires owner approval. Request access in Settings → Connections.',code:'MEMBERSHIP_REQUIRED'},403);
    }
    if(accessService.financialRoute(parts,method)&&!await accessService.pricingAccess(accessStore,accessActor(user))){
      return json({error:'Quotation pricing and snapshots require access. Request own quotation pricing in Settings → Connections.',code:'PRICING_ACCESS_REQUIRED'},403);
    }

    /* Excel-backed product catalogue. Only sanitized module/inverter/cable/
       protection product rows are exposed; operational and cost sheets never leave the workbook. */
    if (parts[0] === 'catalog' && ['products', 'modules'].includes(parts[1]) && parts.length === 2 && method === 'GET') {
      const result = await getExcelProductCatalog(db, env, false);
      return json(result.body, result.status);
    }
    if (parts[0] === 'catalog' && ['products', 'modules'].includes(parts[1]) && parts[2] === 'sync' && parts.length === 3 && method === 'POST') {
      if (!canAdmin) return json({ error: 'Only the workspace owner can sync the connected Excel catalogue.' }, 403);
      clearCatalogueStatusCache();
      const result = await getExcelProductCatalog(db, env, true);
      return json(result.body, result.status);
    }

    /* Gemini: no browser-supplied context or mutation tools. */
    if (parts[0] === 'assistant' && parts.length === 2) {
      if (method === 'POST' && !request.headers.get('Authorization') && !request.headers.get('X-QS-Session')) return json({ error: 'Sign in again to use the assistant.' }, 403);
      const result = await handleAssistant({
        method, action: parts[1], user, env,
        readBody: () => boundedJson(request),
        reserveQuota: async userId => {
          // Additive, idempotent bootstrap: no manual D1 migration or destructive reset.
          await ensureAssistantSchema(db);
          // Atomic conditional UPSERTs enforce limits across Worker isolates.
          await run(db, 'DELETE FROM assistant_usage WHERE expires_at < ?', Date.now());
          for (const w of quotaWindows(userId)) {
            const row = await one(db,
              `INSERT INTO assistant_usage (scope,bucket,count,expires_at) VALUES (?,?,1,?)
               ON CONFLICT(scope,bucket) DO UPDATE SET count=count+1 WHERE count < ? RETURNING count`,
              w.scope,w.bucket,w.expires,w.limit);
            if (!row) return false;
          }
          return true;
        },
        loadContext: async proposalId => {
          const [counts, proposals, tasks, events, selected] = await Promise.all([
            all(db, 'SELECT status, COUNT(*) AS count FROM proposals WHERE ' + OWN_SCOPE + ' GROUP BY status', scope, user.id),
            all(db, 'SELECT id,owner_id,ref,title,status,capacity,customer_name,updated_at,created_at,form_json FROM proposals WHERE ' + OWN_SCOPE + ' ORDER BY updated_at DESC LIMIT 31', scope, user.id),
            all(db, "SELECT id,owner_id,proposal_id,title,due_at,status FROM tasks WHERE " + OWN_SCOPE + " AND status = 'open' ORDER BY due_at IS NULL,due_at ASC LIMIT 31", scope, user.id),
            all(db, "SELECT owner_id,proposal_id,event_type,created_at FROM portal_events WHERE " + OWN_SCOPE + " AND event_type != 'suspected_prefetch' ORDER BY created_at DESC LIMIT 16", scope, user.id),
            proposalId ? one(db, 'SELECT * FROM proposals WHERE id = ? AND ' + OWN_SCOPE, proposalId, scope, user.id) : null
          ]);
          const byStatus = {}; counts.forEach(r => { byStatus[r.status || 'draft'] = Number(r.count) || 0; });
          return { total: counts.reduce((sum,r) => sum + Number(r.count),0), byStatus, proposals,tasks,events,selected };
        }
      });
      return json(result.body, result.status);
    }

    /* FEEDBACK INBOX - project notes and quotation notes in one list.
       Stats are always computed from everything; the filter only changes what
       is listed, so "12 notes, 4.3 average" never depends on the open tab. */
    if (parts[0] === 'feedback' && parts[1] === 'export' && method === 'GET') {
      if (!canExportShare) return json({ error: 'Your role or ARS policy cannot export feedback.' }, 403);
      const inbox = await loadFeedbackInbox(db, scope, user);
      const rows = filterItems(inbox.items, feedbackQuery(url));
      const stamp = nowISO().slice(0, 10);
      return new Response(inboxCsv(rows), {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="ktm-feedback-' + stamp + '.csv"',
          'Cache-Control': 'no-store'
        }
      });
    }
    if (parts[0] === 'feedback' && parts.length === 1 && method === 'GET') {
      const inbox = await loadFeedbackInbox(db, scope, user);
      const matched = filterItems(inbox.items, feedbackQuery(url));
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 40));
      const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
      return json({
        items: matched.slice(offset, offset + limit),
        stats: inbox.stats,
        matched: matched.length,
        hasMore: offset + limit < matched.length
      });
    }
    if (parts[0] === 'feedback' && parts[1] && parts.length === 2 && method === 'DELETE') {
      /* Deleting a note removes the source row and its handled marker. This is
         an owner-level capability: the UI disables the same action for every
         other role, and the wording states a rule, never a hidden role name. */
      if (!canManageTeam(user, env)) return json({ error: 'Only the owner can delete feedback.' }, 403);
      const key = parseKey(decodeURIComponent(parts[1]));
      if (!key) return json({ error: 'Unknown feedback item.' }, 400);
      if (key.source === 'project') {
        await run(db, 'DELETE FROM gallery_feedback WHERE id = ?', key.id);
      } else {
        await run(db, "DELETE FROM portal_events WHERE id = ? AND event_type = 'proposal_feedback'", key.id);
      }
      await ensureFeedbackStateSchema(db);
      await run(db, 'DELETE FROM feedback_state WHERE source = ? AND item_id = ?', key.source, key.id);
      await touchSyncState(db, 'feedback');
      return json({ ok: true, id: key.source + ':' + key.id, deleted: true });
    }
    if (parts[0] === 'feedback' && parts[1] && parts.length === 2 && method === 'PATCH') {
      if (!canWrite) return json({ error: 'Your role can read feedback but cannot mark it handled.' }, 403);
      const key = parseKey(decodeURIComponent(parts[1]));
      if (!key) return json({ error: 'Unknown feedback item.' }, 400);
      const patch = readHandledPatch(await readBody(request));
      if (patch.error) return json({ error: patch.error }, 400);
      await ensureFeedbackStateSchema(db);
      if (patch.handled) {
        const at = nowISO();
        await run(db,
          `INSERT INTO feedback_state (source, item_id, handled_at, handled_by) VALUES (?, ?, ?, ?)
           ON CONFLICT(source, item_id) DO UPDATE SET handled_at = excluded.handled_at, handled_by = excluded.handled_by`,
          key.source, key.id, at, user.id);
        await touchSyncState(db, 'feedback');
        return json({ ok: true, id: key.source + ':' + key.id, handled: true, handledAt: at });
      }
      await run(db, 'DELETE FROM feedback_state WHERE source = ? AND item_id = ?', key.source, key.id);
      await touchSyncState(db, 'feedback');
      return json({ ok: true, id: key.source + ':' + key.id, handled: false, handledAt: null });
    }

    /* AMC & MAINTENANCE SITE MASTER, FIELD WORKFLOW, REPORTS & EXCEL SYNC */
    async function loadAmcBundle(opts = {}) {
      await ensureAmcSeeded(db, user.name);
      const [siteRows, taskRows, workRows, auditRows, teamRows, excelCfg] = await Promise.all([
        all(
          db,
          `SELECT * FROM amc_contracts
           ORDER BY
             CASE amc_status WHEN 'Active' THEN 0 WHEN 'Needs verification' THEN 1 WHEN 'Expired' THEN 2 WHEN 'Paused' THEN 3 ELSE 4 END,
             created_at DESC,
             site_code ASC`
        ),
        all(db, 'SELECT * FROM amc_tasks ORDER BY planned_date ASC, created_at DESC'),
        /* Without photos_json. Each entry can carry about 1 MB of photos, and
           this list is read on every AMC request: 500 entries with their photos
           do not fit in a Worker's memory. Photos are fetched per visit by
           GET /api/amc/work. Only the count is needed here. */
        all(
          db,
          `SELECT id, uid, task_id, site_id, kind, work_date, at, by_name, note, hold_reason, checklist_json,
                  '[]' AS photos_json,
                  ${amcPhotoCountReady.has(db) ? 'COALESCE(photo_count, ' : '('}CASE WHEN photos_json IS NULL OR photos_json IN ('', '[]') THEN 0
                       ELSE COALESCE(json_array_length(photos_json), 0) END) AS photo_count
             FROM amc_work_entries ORDER BY at DESC LIMIT 500`
        ),
        all(db, 'SELECT * FROM amc_audit_logs ORDER BY id DESC LIMIT 400'),
        all(db, 'SELECT * FROM users ORDER BY name ASC'),
        loadAmcExcelConfig(db, env)
      ]);
      const sites = siteRows.map(publicAmc);
      const siteMap = new Map(sites.map((s) => [s.id, s]));
      const workEntries = workRows.map((w) => publicAmcWorkEntry(w, siteMap));
      const workByTask = new Map();
      for (let i = workEntries.length - 1; i >= 0; i -= 1) {
        const w = workEntries[i];
        if (!workByTask.has(w.taskId)) workByTask.set(w.taskId, []);
        workByTask.get(w.taskId).push(w);
      }
      const todayStr = nowISO().slice(0, 10);
      const tasks = taskRows.map((t) => publicAmcTask(t, siteMap, workByTask, todayStr));
      const auditLogs = auditRows.map(publicAmcAudit);
      const members = teamRows.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email || '',
        phone: u.phone || '',
        department: departmentValue(u.department) || '',
        roleLabel: roleDisplay(u),
        role: storedRoleWord(u),
        active: !u.disabled,
        joinedOn: u.created_at || '',
        lastSeen: u.last_seen || ''
      }));
      const engineers = members.filter((m) => String(m.role || '').toLowerCase() !== 'viewer');
      const currentFingerprint = computeAmcFingerprint({ sites, tasks, workEntries });
      let syncState = 'unconfigured';
      let remoteChanged = false;
      let dashboardChanged = false;
      let remoteError = '';
      if (excelCfg.configured && excelCfg.fileId) {
        if (opts.checkRemote) {
          try {
            const remoteMeta = await fetchAmcRemoteWorkbook(excelCfg, env, {
              fetch: opts.fetchImpl || env.AMC_SYNC_FETCH || fetch,
              metaOnly: true
            });
            const latestRemoteCheck = remoteMeta.remoteChecksum || '';
            if (excelCfg.lastRemoteChecksum && latestRemoteCheck && latestRemoteCheck !== excelCfg.lastRemoteChecksum) {
              remoteChanged = true;
            } else if (remoteMeta.modifiedTime && excelCfg.lastRemoteModifiedAt && remoteMeta.modifiedTime !== excelCfg.lastRemoteModifiedAt) {
              remoteChanged = true;
            } else if (!excelCfg.lastSyncedAt && latestRemoteCheck) {
              remoteChanged = true;
            }
            excelCfg.lastCheckedAt = nowISO();
            if (remoteMeta.fileName) excelCfg.lastRemoteName = remoteMeta.fileName;
            if (remoteMeta.mimeType) excelCfg.remoteMimeType = remoteMeta.mimeType;
            if (latestRemoteCheck) excelCfg.lastRemoteSeenChecksum = latestRemoteCheck;
            await saveAmcExcelConfig(db, excelCfg);
          } catch (e) {
            remoteError = (e && (e.code || e.message)) || 'REMOTE_CHECK_FAILED';
          }
        }
        if (!remoteChanged && excelCfg.lastRemoteSeenChecksum && excelCfg.lastRemoteChecksum && excelCfg.lastRemoteSeenChecksum !== excelCfg.lastRemoteChecksum) {
          remoteChanged = true;
        }
        dashboardChanged = Boolean(excelCfg.lastSyncedFingerprint && currentFingerprint !== excelCfg.lastSyncedFingerprint);
        if (remoteChanged && dashboardChanged) syncState = 'both_changed';
        else if (remoteChanged) syncState = 'excel_ahead';
        else if (dashboardChanged) syncState = 'dashboard_ahead';
        else if (excelCfg.lastSyncedAt) syncState = 'synced';
        else syncState = 'connected';
      } else if (excelCfg.lastSyncedFingerprint && currentFingerprint !== excelCfg.lastSyncedFingerprint) {
        dashboardChanged = true;
        syncState = 'dashboard_ahead';
      } else if (excelCfg.lastExportedAt) {
        syncState = 'exported';
      }
      const writablePush = Boolean(env && env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON && String(env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON).trim());
      const driveEditUrl = excelCfg.fileId
        ? ('https://docs.google.com/spreadsheets/d/' + excelCfg.fileId + '/edit')
        : '';
      const isGoogleSheet = excelCfg.sourceType === 'gsheet' || excelCfg.remoteMimeType === 'application/vnd.google-apps.spreadsheet';
      return {
        sites,
        siteMap,
        tasks,
        workEntries,
        auditLogs,
        members,
        engineers,
        currentFingerprint,
        excelCfg,
        excelSync: {
          configured: Boolean(excelCfg.configured && excelCfg.fileId),
          autoConnected: Boolean(excelCfg.autoConnected),
          isDefaultDrive: Boolean(excelCfg.isDefaultDrive),
          disconnected: Boolean(excelCfg.disconnected),
          writablePush,
          sourceType: excelCfg.sourceType || 'none',
          mimeType: excelCfg.remoteMimeType || '',
          isGoogleSheet,
          fileId: excelCfg.fileId || '',
          fileName: excelCfg.fileName || excelCfg.lastRemoteName || '',
          sourceUrl: excelCfg.sourceUrl || driveEditUrl,
          driveEditUrl,
          status: syncState,
          remoteChanged,
          dashboardChanged,
          lastSyncedAt: excelCfg.lastSyncedAt || null,
          lastExportedAt: excelCfg.lastExportedAt || null,
          lastCheckedAt: excelCfg.lastCheckedAt || null,
          lastRemoteModifiedAt: excelCfg.lastRemoteModifiedAt || null,
          lastRemoteChecksum: excelCfg.lastRemoteChecksum || '',
          lastSyncSummary: excelCfg.lastSyncSummary || '',
          lastError: excelCfg.lastError || '',
          errorHint: remoteError || excelCfg.lastError || ''
        },
        summary: summarizeAmcList(sites, tasks, workEntries, user.id)
      };
    }

    async function mergeImportedAmcBundle(remoteParsed, sourceLabel, cfg, mergeOpts = {}) {
      const ts = nowISO();
      const [existingRows, taskRows, teamRows] = await Promise.all([
        all(db, 'SELECT * FROM amc_contracts'),
        all(db, 'SELECT * FROM amc_tasks'),
        all(db, 'SELECT id, name FROM users')
      ]);
      const existingSites = existingRows.map((r) => ({
        ...publicAmc(r),
        createdAt: r.created_at || '',
        updatedAt: r.updated_at || '',
        updatedBy: r.updated_by || ''
      }));
      const siteCodeById = new Map(existingRows.map((r) => [r.id, r.site_code || '']));
      const existingTasks = taskRows.map((t) => ({
        id: t.id,
        siteId: t.site_id,
        siteCode: siteCodeById.get(t.site_id) || '',
        taskType: t.task_type || 'Cleaning',
        plannedDate: t.planned_date || '',
        assigneeId: t.assignee_id || '',
        assigneeName: t.assignee_name || '',
        status: t.status || 'Scheduled',
        holdReason: t.hold_reason || '',
        startedAt: t.started_at || '',
        completedAt: t.completed_at || '',
        notes: t.notes || '',
        updatedAt: t.updated_at || '',
        lastByName: t.updated_by_name || ''
      }));
      const effectivePlanCfg = mergeOpts.isManualImport
        ? Object.assign({}, cfg || {}, { isManualImport: true })
        : (cfg || {});
      const plan = planAmcTwoWayMerge({
        existingSites,
        existingTasks,
        remoteParsed: remoteParsed || { sites: [], tasks: [] },
        members: teamRows,
        config: effectivePlanCfg,
        mode: mergeOpts.mode || 'two_way',
        remoteModifiedTime: mergeOpts.remoteModifiedTime || '',
        nowIso: ts
      });

      const insertedSiteByCode = new Map();
      const insertedSiteByName = new Map();
      const usedSiteIds = new Set(existingRows.map((x) => x.id));
      for (const row of plan.sitesToInsert) {
        const code = row.siteCode || await nextAmcSiteCode(db);
        const id = (row.id && /^[a-z0-9_-]{3,60}$/i.test(row.id) && !usedSiteIds.has(row.id))
          ? row.id : uid('amc');
        usedSiteIds.add(id);
        const planType = String(row.serviceScope || '').includes('Only visit') ? 'Preventive' : 'Comprehensive';
        await run(
          db,
          `INSERT INTO amc_contracts (
            id, owner_id, proposal_id, site_code, customer_name, site_name, phone, location,
            capacity_kw, subsidy, amc_status, service_scope, visit_freq, plan_type,
            start_date, end_date, next_service_at, last_service_at, assigned_to, assigned_name,
            status, notes, remarks, source_label, updated_by, visit_count, created_at, updated_at
          ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, user.id, code, row.customerName || '', row.siteName || code, row.phone || '', row.location || '',
          row.capacityKw || '', normalizeAmcSubsidy(row.subsidy), row.amcStatus, normalizeAmcScope(row.serviceScope),
          normalizeAmcFreq(row.visitFreq), planType, row.startDate || null, row.endDate || null,
          row.nextServiceAt || null, row.lastServiceAt || null, row.assignedTo || null, row.assignedName || '',
          row.statusCode, row.remarks || '', row.remarks || '',
          row.sourceLabel || sourceLabel, row.updatedBy || user.name, Number(row.visitCount || 0),
          row.updatedAt || ts, row.updatedAt || ts
        );
        insertedSiteByCode.set(code, id);
        if (row.siteName) insertedSiteByName.set(row.siteName.toLowerCase(), id);
      }

      for (const u of plan.sitesToUpdate) {
        await run(
          db,
          `UPDATE amc_contracts SET
            customer_name=?, site_name=?, phone=?, location=?, capacity_kw=?,
            subsidy=?, amc_status=?, service_scope=?, visit_freq=?, status=?,
            start_date=?, end_date=?, last_service_at=?, next_service_at=?,
            visit_count=?, assigned_to=?, assigned_name=?, remarks=?, notes=?,
            source_label=?, updated_by=?, updated_at=?
           WHERE id=?`,
          u.customerName, u.siteName, u.phone, u.location, u.capacityKw,
          u.subsidy, u.amcStatus, u.serviceScope, u.visitFreq, u.statusCode,
          u.startDate || null, u.endDate || null, u.lastServiceAt || null, u.nextServiceAt || null,
          Number(u.visitCount || 0), u.assignedTo || null, u.assignedName || '',
          u.remarks, u.remarks,
          u.sourceLabel || sourceLabel, u.updatedBy || user.name, u.updatedAt || ts, u.id
        );
      }

      const usedTaskIds = new Set(taskRows.map((x) => x.id));
      for (const rt of plan.tasksToInsert) {
        const resolvedSiteId = rt.siteId
          || (rt.siteCode && insertedSiteByCode.get(rt.siteCode))
          || (rt.siteName && insertedSiteByName.get(rt.siteName.toLowerCase()))
          || '';
        if (!resolvedSiteId) continue;
        const tid = (rt.id && /^[a-z0-9_-]{3,60}$/i.test(rt.id) && !usedTaskIds.has(rt.id))
          ? rt.id : uid('amct');
        usedTaskIds.add(tid);
        const statusLbl = rt.status === 'in_progress' ? 'In progress'
          : (rt.status === 'hold' || rt.status === 'cancelled') ? 'Hold' : 'Scheduled';
        const holdReason = rt.status === 'cancelled' && !rt.holdReason ? 'Cancelled in Excel' : (rt.holdReason || '');
        const planned = rt.scheduledDate || ts.slice(0, 10);
        await run(
          db,
          `INSERT INTO amc_tasks (
            id, site_id, task_type, planned_date, assignee_id, assignee_name,
            status, hold_reason, started_at, completed_at, notes,
            created_by_id, created_by_name, created_at, updated_by_name, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
          tid, resolvedSiteId, rt.type || 'Cleaning', planned, rt.assigneeId || '', rt.assigneeName || 'Unassigned',
          statusLbl, holdReason, rt.startedAt || null, rt.notes || '',
          user.id, rt.updatedBy || user.name, rt.updatedAt || ts, rt.updatedBy || user.name, rt.updatedAt || ts
        );
      }

      for (const ut of plan.tasksToUpdate) {
        const statusLbl = ut.status === 'in_progress' ? 'In progress'
          : (ut.status === 'hold' || ut.status === 'cancelled') ? 'Hold' : 'Scheduled';
        const holdReason = ut.status === 'cancelled' && !ut.holdReason ? 'Cancelled in Excel' : (ut.holdReason || '');
        await run(
          db,
          'UPDATE amc_tasks SET task_type=?, planned_date=?, assignee_id=?, assignee_name=?, status=?, hold_reason=?, notes=?, updated_by_name=?, updated_at=? WHERE id=?',
          ut.taskType, ut.plannedDate, ut.assigneeId || '', ut.assigneeName || 'Unassigned',
          statusLbl, holdReason, ut.notes || '', user.name, ts, ut.id
        );
      }

      return {
        added: plan.added,
        updated: plan.updated,
        tasksAdded: plan.tasksAdded,
        tasksUpdated: plan.tasksUpdated,
        skippedDeletedSites: plan.skippedDeletedSites
      };
    }

    function describeAmcPushError(reason) {
      if (reason === 'NO_SERVICE_ACCOUNT') return 'Read-only Drive link mode — configure GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON to push back to Google Drive.';
      if (reason === 'DRIVE_UPLOAD_FORBIDDEN' || reason === 'SHEETS_WRITE_FORBIDDEN') return 'Google Drive permission denied — share the sheet as Editor with the service account.';
      if (reason === 'DRIVE_META_FAILED') return 'Could not read Google Drive file metadata before upload.';
      if (reason === 'SHEETS_BATCH_WRITE_FAILED') return 'Google Sheets API write failed during sync.';
      if (reason === 'WRITE_SCOPE_UNAVAILABLE') return 'Service account write token could not be issued.';
      return 'Drive Excel update failed (' + (reason || 'unknown error') + ').';
    }

    async function executeAmcTwoWaySync(opts = {}) {
      const fetchImpl = opts.fetchImpl || (env && env.AMC_SYNC_FETCH) || fetch;
      const cfg = await loadAmcExcelConfig(db, env);
      if (opts.sourceUrl || opts.fileId) {
        const src = normalizeGoogleAmcSource(opts.sourceUrl || opts.fileId, opts.sourceType);
        cfg.fileId = src.fileId;
        cfg.sourceType = src.sourceType;
        cfg.sourceUrl = src.sourceUrl;
        cfg.disconnected = false;
        cfg.customOverride = src.fileId !== DEFAULT_AMC_DRIVE_FILE_ID;
      }
      if (!cfg.configured || !cfg.fileId) {
        const err = new Error('No separate AMC Google Sheet or Drive Excel file connected yet.');
        err.status = 400;
        throw err;
      }
      const syncMode = String(opts.mode || 'two_way').toLowerCase();
      const syncStartIso = nowISO();
      if (!opts.skipSaveIfNewer) {
        cfg.lastManualSyncStartAt = syncStartIso;
        await saveAmcExcelConfig(db, cfg);
      }
      let pulled;
      try {
        pulled = await fetchAmcRemoteWorkbook(cfg, env, { fetch: fetchImpl });
      } catch (e) {
        const err = new Error('Could not reach the connected Google Sheet/Drive file. Ensure the sheet is shared with the service account or link-readable.');
        err.status = 502;
        throw err;
      }
      if (opts.skipSaveIfNewer) {
        const freshCheck = await loadAmcExcelConfig(db, env);
        if ((freshCheck.lastSyncedAt && freshCheck.lastSyncedAt > syncStartIso) ||
            (freshCheck.lastManualSyncStartAt && freshCheck.lastManualSyncStartAt > syncStartIso)) {
          const skipBundle = await loadAmcBundle();
          return { ok: true, skippedStale: true, added: 0, updated: 0, tasksAdded: 0, tasksUpdated: 0, pushed: false, sites: skipBundle.sites, tasks: skipBundle.tasks, auditLogs: skipBundle.auditLogs, summary: skipBundle.summary, excelSync: skipBundle.excelSync };
        }
      }
      const bundleBeforePull = await loadAmcBundle();
      const hadLocalChanges = Boolean(cfg.lastSyncedFingerprint && bundleBeforePull.currentFingerprint !== cfg.lastSyncedFingerprint)
        || Boolean((cfg.deletedSiteKeys || []).length || (cfg.deletedTaskIds || []).length);
      const merged = syncMode === 'push'
        ? { added: 0, updated: 0, tasksAdded: 0, tasksUpdated: 0, skippedDeletedSites: 0 }
        : await mergeImportedAmcBundle(pulled.parsed, pulled.fileName || DEFAULT_AMC_DRIVE_FILE_NAME, cfg, {
            mode: syncMode,
            remoteModifiedTime: pulled.modifiedTime || ''
          });
      if (opts.skipSaveIfNewer) {
        const prePushCfg = await loadAmcExcelConfig(db, env);
        if ((prePushCfg.lastSyncedAt && prePushCfg.lastSyncedAt > syncStartIso) ||
            (prePushCfg.lastManualSyncStartAt && prePushCfg.lastManualSyncStartAt > syncStartIso)) {
          const skipBundle = await loadAmcBundle();
          return { ok: true, skippedStale: true, added: merged.added, updated: merged.updated, tasksAdded: merged.tasksAdded, tasksUpdated: merged.tasksUpdated, pushed: false, sites: skipBundle.sites, tasks: skipBundle.tasks, auditLogs: skipBundle.auditLogs, summary: skipBundle.summary, excelSync: skipBundle.excelSync };
        }
      }
      const bundleAfterPull = await loadAmcBundle();
      const partsSummary = [
        merged.added ? ('+' + merged.added + ' sites') : '',
        merged.updated ? ('~' + merged.updated + ' sites') : '',
        merged.tasksAdded ? ('+' + merged.tasksAdded + ' tasks') : '',
        merged.tasksUpdated ? ('~' + merged.tasksUpdated + ' tasks') : ''
      ].filter(Boolean).join(', ') || (syncMode === 'push' ? 'Dashboard state pushed' : 'All records aligned');
      const syncAuditTitle = opts.autoReason
        ? (syncMode === 'pull' ? 'AMC Auto-Pull' : 'AMC Auto-Sync')
        : (syncMode === 'push' ? 'AMC Excel Push' : (syncMode === 'pull' ? 'AMC Dashboard Pull' : 'AMC Two-Way Sync'));
      const prospectiveAudit = {
        id: 0,
        at: nowISO(),
        byId: user.id,
        byName: user.name,
        byRole: roleDisplay(user),
        action: 'excel.synced',
        entity: syncAuditTitle,
        summary: partsSummary + (syncMode === 'pull' ? ' · Pulled into Dashboard' : ' · Drive Excel updated'),
        details: pulled.fileName || cfg.fileName || cfg.fileId,
        siteId: '',
        taskId: ''
      };
      const pushRes = syncMode === 'pull'
        ? { pushed: false, mode: 'pull_only' }
        : await pushAmcWorkbookToGoogle(cfg, {
            sites: bundleAfterPull.sites,
            members: bundleAfterPull.members,
            tasks: bundleAfterPull.tasks,
            workEntries: bundleAfterPull.workEntries,
            auditLogs: [prospectiveAudit, ...bundleAfterPull.auditLogs]
          }, env, { fetch: fetchImpl, templateBytes: pulled.bytes });

      const pushFailed = syncMode !== 'pull' && !pushRes.pushed && pushRes.reason !== 'NO_SERVICE_ACCOUNT';
      const pushErrMsg = pushFailed ? describeAmcPushError(pushRes.reason) : '';
      const ts = nowISO();
      const latestCfg = await loadAmcExcelConfig(db, env);

      if (pushFailed) {
        latestCfg.lastError = pushErrMsg;
        latestCfg.lastCheckedAt = ts;
        await saveAmcExcelConfig(db, latestCfg);
        if (syncMode === 'push') {
          const err = new Error(pushErrMsg);
          err.status = 502;
          throw err;
        }
      }

      const snaps = buildAmcSnapshotMap({ sites: bundleAfterPull.sites, tasks: bundleAfterPull.tasks });
      const summaryText = partsSummary + (
        pushRes.pushed ? ' · Drive Excel updated'
          : (pushFailed ? (' · ' + pushErrMsg)
            : (syncMode === 'push' && pushRes.reason === 'NO_SERVICE_ACCOUNT' ? ' · Aligned (read-only link mode)' : ' · Pulled into Dashboard'))
      );

      latestCfg.fileId = cfg.fileId;
      latestCfg.sourceType = cfg.sourceType;
      latestCfg.sourceUrl = cfg.sourceUrl;
      latestCfg.disconnected = false;
      latestCfg.fileName = pulled.fileName || latestCfg.fileName || DEFAULT_AMC_DRIVE_FILE_NAME;
      latestCfg.remoteMimeType = pushRes.mimeType || pulled.mimeType || latestCfg.remoteMimeType || '';
      latestCfg.lastCheckedAt = ts;
      if (!pushFailed) {
        latestCfg.lastSyncedAt = ts;
        if (syncMode !== 'pull' || !hadLocalChanges) {
          latestCfg.lastSyncedFingerprint = bundleAfterPull.currentFingerprint;
          latestCfg.deletedSiteKeys = [];
          latestCfg.deletedTaskIds = [];
        }
        latestCfg.lastRemoteChecksum = pushRes.remoteChecksum || pulled.remoteChecksum || pulled.parsed.sitesFingerprint || '';
        latestCfg.lastRemoteSeenChecksum = latestCfg.lastRemoteChecksum;
        latestCfg.lastRemoteModifiedAt = pushRes.modifiedTime || pulled.modifiedTime || '';
        latestCfg.lastSyncedSiteSnapshot = snaps.siteSnapshot;
        latestCfg.lastSyncedTaskSnapshot = snaps.taskSnapshot;
        if (syncMode !== 'pull' || !hadLocalChanges) latestCfg.lastError = '';
      }
      latestCfg.lastSyncSummary = summaryText;
      await saveAmcExcelConfig(db, latestCfg);
      await recordAmcAudit(db, user, 'excel.synced', syncAuditTitle, summaryText, latestCfg.fileName || cfg.fileId);
      if (!opts.quietLog) {
        await logActivity(db, request, user, 'amc.excel_synced', 'amc', cfg.fileId, latestCfg.fileName || 'AMC Sheet', summaryText);
      }
      await touchSyncState(db, 'amc');
      const finalBundle = await loadAmcBundle();
      return {
        ok: true,
        added: merged.added,
        updated: merged.updated,
        tasksAdded: merged.tasksAdded,
        tasksUpdated: merged.tasksUpdated,
        pushed: Boolean(pushRes.pushed),
        pushMode: pushRes.mode || pushRes.reason || '',
        pushError: pushErrMsg || '',
        sites: finalBundle.sites,
        tasks: finalBundle.tasks,
        auditLogs: finalBundle.auditLogs,
        summary: finalBundle.summary,
        excelSync: finalBundle.excelSync
      };
    }

    async function syncAmcAutoIfNeeded(opts = {}) {
      const forceCheck = Boolean(opts.forceCheck);
      const maxAgeMs = Number.isFinite(opts.maxAgeMs) ? opts.maxAgeMs : 10000;
      const fetchImpl = opts.fetchImpl || (env && env.AMC_SYNC_FETCH) || fetch;
      await ensureAmcSeeded(db, user.name);
      const cfg = await loadAmcExcelConfig(db, env);
      if (!cfg.configured || cfg.disconnected || !cfg.fileId) return { checked: false, autoPulled: false };
      const hasMock = Boolean(env && env.AMC_SYNC_FETCH);
      const hasSA = Boolean(env && env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON && String(env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON).trim());
      if (!hasMock && !hasSA) return { checked: false, autoPulled: false };
      const lastCheckedMs = cfg.lastCheckedAt ? Date.parse(cfg.lastCheckedAt) : 0;
      if (!forceCheck && lastCheckedMs && (Date.now() - lastCheckedMs) < maxAgeMs) {
        return { checked: false, autoPulled: false };
      }
      let remoteMeta;
      try {
        remoteMeta = await fetchAmcRemoteWorkbook(cfg, env, { fetch: fetchImpl, metaOnly: true });
      } catch (e) {
        try {
          const errCfg = await loadAmcExcelConfig(db, env);
          errCfg.lastCheckedAt = nowISO();
          errCfg.lastError = (e && (e.message || e.code)) || 'Could not reach Google Drive.';
          await saveAmcExcelConfig(db, errCfg);
        } catch (_) {}
        return { checked: true, autoPulled: false, error: (e && (e.code || e.message)) || 'REMOTE_CHECK_FAILED' };
      }
      const latestRemoteCheck = remoteMeta.remoteChecksum || '';
      const metaModified = remoteMeta.modifiedTime || '';
      const isRemoteAhead = Boolean(
        (cfg.lastRemoteChecksum && latestRemoteCheck && latestRemoteCheck !== cfg.lastRemoteChecksum) ||
        (metaModified && cfg.lastRemoteModifiedAt && metaModified !== cfg.lastRemoteModifiedAt) ||
        (cfg.lastRemoteSeenChecksum && cfg.lastRemoteChecksum && cfg.lastRemoteSeenChecksum !== cfg.lastRemoteChecksum) ||
        (!cfg.lastSyncedAt && (latestRemoteCheck || metaModified))
      );
      cfg.lastCheckedAt = nowISO();
      if (remoteMeta.fileName) cfg.lastRemoteName = remoteMeta.fileName;
      if (remoteMeta.mimeType) cfg.remoteMimeType = remoteMeta.mimeType;
      if (latestRemoteCheck) cfg.lastRemoteSeenChecksum = latestRemoteCheck;
      await saveAmcExcelConfig(db, cfg);
      if (!isRemoteAhead) return { checked: true, autoPulled: false };

      const preBundle = await loadAmcBundle();
      const hasLocalEdits = Boolean(cfg.lastSyncedFingerprint && preBundle.currentFingerprint !== cfg.lastSyncedFingerprint)
        || Boolean((cfg.deletedSiteKeys || []).length || (cfg.deletedTaskIds || []).length)
        || (!cfg.lastSyncedAt && preBundle.sites.some((s) => {
          const by = String(s.updatedBy || '').trim().toLowerCase();
          return by && by !== 'system' && by !== 'seed';
        }))
        || (!cfg.lastSyncedAt && (preBundle.tasks.length > 0 || preBundle.workEntries.length > 0));
      const autoMode = hasLocalEdits ? 'two_way' : 'pull';
      try {
        const res = await executeAmcTwoWaySync({
          mode: autoMode,
          quietLog: true,
          skipSaveIfNewer: true,
          fetchImpl,
          autoReason: autoMode === 'pull' ? 'auto.pull' : 'auto.two_way'
        });
        const changedCount = (res.added || 0) + (res.updated || 0) + (res.tasksAdded || 0) + (res.tasksUpdated || 0);
        return {
          checked: true,
          autoPulled: Boolean(!res.skippedStale && changedCount > 0),
          changedCount,
          mode: autoMode,
          summary: (res.excelSync && res.excelSync.lastSyncSummary) || ''
        };
      } catch (err) {
        return { checked: true, autoPulled: false, error: (err && err.message) || 'Auto-sync failed' };
      }
    }

    /* Field photos -> Drive, after the answer has left. 'poll' comes from a
       plain read and is let through once a minute per running Worker. */
    function scheduleFieldPhotosDrain(reason) {
      if (!ctx || typeof ctx.waitUntil !== 'function') return;
      if (fieldPhotosDriveMode(env) === 'off') return;
      /* Outside the Workers runtime (the automated tests run the Worker in
         Node) a request must not start calls to Google by itself. There the
         run starts only when a stand-in for Google is passed in. */
      const onWorkers = typeof navigator !== 'undefined' && navigator && navigator.userAgent === 'Cloudflare-Workers';
      if (!onWorkers && !(env && env.FIELD_PHOTOS_FETCH)) return;
      const poll = reason === 'poll';
      if (poll) {
        const gap = env && env.FIELD_PHOTOS_POLL_GAP_MS != null ? Number(env.FIELD_PHOTOS_POLL_GAP_MS) || 0 : FIELD_PHOTOS_POLL_GAP_MS;
        if (Date.now() - fieldPhotosLastPollMs < gap) return;
        fieldPhotosLastPollMs = Date.now();
      }
      /* Starts a moment later, so the answer to this request is built first. */
      const wait = env && env.FIELD_PHOTOS_START_DELAY_MS != null ? Number(env.FIELD_PHOTOS_START_DELAY_MS) || 0 : 250;
      const later = (async () => {
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        return drainFieldPhotosToDrive(db, env, { poll });
      })().catch(() => {});
      try { ctx.waitUntil(later); } catch (_) {}
    }

    function scheduleAmcAutoPush(reason) {
      if (!env || (!env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON && !env.AMC_SYNC_FETCH)) return;
      if (!ctx || typeof ctx.waitUntil !== 'function') return;
      ctx.waitUntil((async () => {
        try {
          const cfg = await loadAmcExcelConfig(db, env);
          if (!cfg.configured || cfg.disconnected || !cfg.fileId) return;
          await executeAmcTwoWaySync({ quietLog: true, skipSaveIfNewer: true, autoReason: reason, reason });
        } catch (err) {
          try {
            const cur = await loadAmcExcelConfig(db, env);
            cur.lastCheckedAt = nowISO();
            cur.lastError = (err && err.message) || 'Auto-push to Google Drive failed.';
            await saveAmcExcelConfig(db, cur);
            await touchSyncState(db, 'amc');
          } catch (_) {}
        }
      })());
    }

    if (parts[0] === 'amc' && parts.length === 1 && method === 'GET') {
      if (url.searchParams.get('skipSync') !== '1') {
        await syncAmcAutoIfNeeded({ forceCheck: url.searchParams.get('fresh') === '1', maxAgeMs: 10000 });
      }
      const bundle = await loadAmcBundle();
      scheduleFieldPhotosDrain('poll');
      const statusQ = String(url.searchParams.get('status') || '').trim();
      const amcQ = String(url.searchParams.get('amc') || '').trim();
      const planQ = String(url.searchParams.get('plan') || '').trim();
      const subsidyQ = String(url.searchParams.get('subsidy') || '').trim();
      const missingQ = url.searchParams.get('missing') === '1';
      const searchQ = String(url.searchParams.get('search') || '').trim().toLowerCase();
      const contracts = bundle.sites.filter((c) => {
        if (statusQ && c.status !== statusQ) return false;
        if (amcQ && c.amcStatus !== amcQ) return false;
        if (planQ && c.planType !== planQ) return false;
        if (subsidyQ && String(c.subsidy || 'Unknown') !== subsidyQ) return false;
        if (missingQ && !amcSiteMissingDetails(c)) return false;
        if (searchQ) {
          const hay = (c.siteCode + ' ' + c.customerName + ' ' + c.siteName + ' ' + c.location + ' ' + c.phone + ' ' + c.capacityKw + ' ' + (c.subsidy || '') + ' ' + c.assignedName + ' ' + c.remarks).toLowerCase();
          if (!hay.includes(searchQ)) return false;
        }
        return true;
      });
      const visibleTasks = bundle.tasks.filter((t) => amcCanUserSeeTask(t, user, userPerms, canAdmin));
      const visibleTaskIds = new Set(visibleTasks.map((t) => t.id));
      const seesAllAmcTasks = Boolean(canAdmin || canAmcTasksAssign || canFieldViewAll || canFieldAssignOthers);
      /* Photos stay out of the list payload: they dominate the response once entries
         accumulate. Each entry keeps its count, and the timeline loads images on
         demand from GET /api/amc/work. */
      const listWorkEntries = bundle.workEntries
        .filter((e) => seesAllAmcTasks || !e.taskId || visibleTaskIds.has(e.taskId))
        .map((e) => Object.assign({}, e, {
          photos: [],
          photoCount: Number(e.photoCount) || (Array.isArray(e.photos) ? e.photos.length : 0)
        }));
      const drivePhotos = await fieldPhotosDriveStatus(db, env);
      return json({
        drivePhotos,
        contracts,
        sites: contracts,
        tasks: visibleTasks,
        workEntries: listWorkEntries,
        auditLogs: bundle.auditLogs,
        engineers: bundle.engineers,
        summary: bundle.summary,
        filteredCount: contracts.length,
        canWrite: canAmcSitesWrite,
        permissions: {
          canSitesWrite: canAmcSitesWrite,
          canTasksAssign: canAmcTasksAssign,
          canWorkRecord: canAmcWorkRecord,
          canFieldAppLogin,
          canFieldScheduleSelf,
          canFieldAssignOthers,
          canFieldViewAll,
          canFieldEditTask,
          canDelete: canAmcDelete,
          isBoss: canAdmin || requireRole(user, 'manager', env)
        },
        excelSync: bundle.excelSync
      });
    }

    if (parts[0] === 'amc' && parts[1] === 'export.csv' && method === 'GET') {
      const bundle = await loadAmcBundle();
      const kind = String(url.searchParams.get('kind') || 'sites');
      const escCsv = (v) => {
        const s = String(v == null ? '' : v);
        return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      };
      let rows;
      if (kind === 'tasks') {
        rows = [['Task ID', 'Site Code', 'Site Name', 'Location', 'Type', 'Scheduled Date', 'Engineer', 'Status', 'Hold Reason', 'Completed At', 'Last Updated By', 'Notes']]
          .concat(bundle.tasks.map((t) => [t.id, t.siteCode, t.siteName, t.location, t.type, t.scheduledDate, t.assignedName, t.status, t.holdReason, t.completedAt || '', t.lastByName, t.notes]));
      } else {
        rows = [['Site Code', 'Site Name', 'Customer', 'Phone', 'Location', 'Capacity kWp', 'Subsidy', 'AMC Status', 'AMC Start', 'AMC End', 'Service Scope', 'Frequency', 'Next Visit', 'Last Visit', 'Visits', 'Remarks']]
          .concat(bundle.sites.map((s) => [s.siteCode, s.siteName, s.customerName, s.phone, s.location, s.capacityKw, s.subsidy, s.amcStatus, s.startDate || '', s.endDate || '', s.serviceScope, s.visitFreq, s.nextServiceAt || '', s.lastServiceAt || '', s.visitCount, s.remarks]));
      }
      const csv = rows.map((r) => r.map(escCsv).join(',')).join('\r\n');
      return new Response(csv, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="ktm-amc-' + kind + '-' + nowISO().slice(0, 10) + '.csv"',
          'Cache-Control': 'no-store'
        }
      });
    }

    if (parts[0] === 'amc' && parts[1] === 'report' && parts[2] && method === 'GET') {
      const bundle = await loadAmcBundle();
      const site = bundle.siteMap.get(parts[2]);
      if (!site) return json({ error: 'Site not found.' }, 404);
      const taskId = String(url.searchParams.get('taskId') || '').trim();
      const siteTasks = bundle.tasks.filter((t) => t.siteId === site.id);
      const selectedTask = (taskId && siteTasks.find((t) => t.id === taskId)) ||
        siteTasks.find((t) => t.status === 'Done') || siteTasks[0] || null;
      const siteEntries = bundle.workEntries.filter((w) => w.siteId === site.id);
      return json({
        generatedAt: nowISO(),
        reportNo: 'KTM-SR-' + (site.siteCode || site.id).replace(/[^A-Z0-9]/gi, '') + '-' + nowISO().slice(0, 10).replace(/-/g, ''),
        site,
        selectedTask,
        tasks: siteTasks,
        workEntries: siteEntries
      });
    }

    if (parts[0] === 'amc' && parts[1] === 'excel' && parts[2] === 'status' && method === 'GET') {
      const checkRemote = url.searchParams.get('fresh') === '1';
      let autoPullRes = { checked: false, autoPulled: false };
      if (checkRemote && url.searchParams.get('autoPull') !== '0') {
        autoPullRes = await syncAmcAutoIfNeeded({ forceCheck: true });
      }
      const bundle = await loadAmcBundle({ checkRemote: checkRemote && !autoPullRes.checked });
      return json({
        excelSync: bundle.excelSync,
        summary: bundle.summary,
        autoPulled: Boolean(autoPullRes.autoPulled),
        autoPulledSummary: autoPullRes.summary || '',
        autoPullChangedCount: autoPullRes.changedCount || 0
      });
    }

    if (parts[0] === 'amc' && parts[1] === 'excel' && parts[2] === 'config' && method === 'PUT') {
      if (!canAmcSitesWrite && !canAdmin) return json({ error: 'Your role or ARS policy cannot configure AMC Excel sync.' }, 403);
      await ensureAmcSeeded(db, user.name);
      const body = await readBody(request);
      const current = await loadAmcExcelConfig(db, env);
      if (body.reconnectDefault === true) {
        const fileChanged = current.fileId && current.fileId !== DEFAULT_AMC_DRIVE_FILE_ID;
        const reconnected = resolveEffectiveAmcExcelConfig({
          ...current,
          fileId: '',
          sourceType: 'none',
          sourceUrl: '',
          fileName: '',
          disconnected: false,
          customOverride: false,
          ...(fileChanged ? {
            lastSyncedAt: '',
            lastRemoteChecksum: '',
            lastRemoteSeenChecksum: '',
            lastRemoteModifiedAt: '',
            lastSyncedSiteSnapshot: {},
            lastSyncedTaskSnapshot: {},
            lastError: ''
          } : {}),
          lastCheckedAt: nowISO()
        }, env);
        await saveAmcExcelConfig(db, reconnected);
        await recordAmcAudit(db, user, 'excel.connected', 'AMC Excel Sync', 'Re-connected default Google Drive workbook', reconnected.fileName || reconnected.fileId);
        await touchSyncState(db, 'amc');
        if (body.checkNow === true) await syncAmcAutoIfNeeded({ forceCheck: true });
        const bundle = await loadAmcBundle({ checkRemote: body.checkNow === true });
        return json({ ok: true, excelSync: bundle.excelSync, config: reconnected });
      }
      if (body.clear === true || !String(body.sourceUrl || body.fileId || '').trim()) {
        const cleared = await saveAmcExcelConfig(db, {
          fileId: '', sourceType: 'none', sourceUrl: '', fileName: '',
          disconnected: true, customOverride: false,
          lastSyncedAt: '', lastExportedAt: current.lastExportedAt || '', lastCheckedAt: nowISO(),
          lastSyncedFingerprint: '', lastRemoteChecksum: '', lastRemoteSeenChecksum: '', lastRemoteModifiedAt: '',
          lastSyncedSiteSnapshot: {}, lastSyncedTaskSnapshot: {}, lastError: '',
          lastSyncSummary: 'Disconnected'
        });
        await recordAmcAudit(db, user, 'excel.disconnected', 'AMC Excel Sync', 'Disconnected external AMC Excel / Google Sheet', '');
        const bundle = await loadAmcBundle();
        return json({ ok: true, excelSync: bundle.excelSync, config: cleared });
      }
      let src;
      try {
        src = normalizeGoogleAmcSource(body.sourceUrl || body.fileId, body.sourceType);
      } catch (e) {
        return json({ error: 'Paste a valid Google Sheets link, Google Drive file link, or Drive File ID.' }, 400);
      }
      const fileChanged = current.fileId && current.fileId !== src.fileId;
      const next = Object.assign({}, current, {
        fileId: src.fileId,
        sourceType: src.sourceType,
        sourceUrl: src.sourceUrl,
        disconnected: false,
        customOverride: src.fileId !== DEFAULT_AMC_DRIVE_FILE_ID,
        fileName: fileChanged ? String(body.fileName || '').trim().slice(0, 140) : String(body.fileName || current.fileName || '').trim().slice(0, 140),
        ...(fileChanged ? {
          lastSyncedAt: '',
          lastRemoteChecksum: '',
          lastRemoteSeenChecksum: '',
          lastRemoteModifiedAt: '',
          remoteMimeType: '',
          lastSyncedSiteSnapshot: {},
          lastSyncedTaskSnapshot: {},
          lastError: ''
        } : {}),
        lastCheckedAt: nowISO()
      });
      await saveAmcExcelConfig(db, next);
      await recordAmcAudit(db, user, 'excel.connected', 'AMC Excel Sync', 'Connected separate AMC sheet: ' + src.fileId, src.sourceUrl);
      await touchSyncState(db, 'amc');
      const bundle = await loadAmcBundle({ checkRemote: body.checkNow === true });
      return json({ ok: true, excelSync: bundle.excelSync });
    }

    if (parts[0] === 'amc' && parts[1] === 'excel' && parts[2] === 'export' && method === 'GET') {
      const bundle = await loadAmcBundle();
      const bytes = buildAmcWorkbookBytes({
        sites: bundle.sites,
        members: bundle.members,
        tasks: bundle.tasks,
        workEntries: bundle.workEntries,
        auditLogs: bundle.auditLogs
      });
      const ts = nowISO();
      const cfg = await loadAmcExcelConfig(db, env);
      const exportSnaps = buildAmcSnapshotMap({ sites: bundle.sites, tasks: bundle.tasks });
      cfg.lastExportedAt = ts;
      cfg.lastExportedSiteSnapshot = exportSnaps.siteSnapshot;
      cfg.lastExportedTaskSnapshot = exportSnaps.taskSnapshot;
      if (!cfg.configured || !cfg.fileId) {
        cfg.lastSyncedFingerprint = bundle.currentFingerprint;
      }
      await saveAmcExcelConfig(db, cfg);
      await recordAmcAudit(db, user, 'excel.exported', 'AMC Excel Backup', 'Downloaded 6-sheet AMC Excel workbook (' + bundle.sites.length + ' sites)', '');
      return new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': 'attachment; filename="KTM-AMC-Sites-Master-' + ts.slice(0, 10) + '.xlsx"',
          'Cache-Control': 'no-store'
        }
      });
    }

    if (parts[0] === 'amc' && parts[1] === 'excel' && parts[2] === 'import' && method === 'POST') {
      if (!canAmcSitesWrite && !canAdmin) return json({ error: 'Your role or ARS policy cannot import AMC sites.' }, 403);
      await ensureAmcSeeded(db, user.name);
      const ct = String(request.headers.get('content-type') || '').toLowerCase();
      let inputBytes = null;
      let fileName = 'Uploaded workbook';
      if (ct.includes('application/json')) {
        const body = await readBody(request);
        fileName = String(body.fileName || body.filename || fileName).slice(0, 120);
        if (body.base64) {
          const b64 = String(body.base64).replace(/^data:[^;]+;base64,/, '');
          const bin = atob(b64);
          const u8 = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) u8[i] = bin.charCodeAt(i);
          inputBytes = u8;
        } else if (body.csvText) {
          inputBytes = new TextEncoder().encode(String(body.csvText));
        }
      } else {
        const buf = await request.arrayBuffer();
        inputBytes = new Uint8Array(buf);
      }
      if (!inputBytes || !inputBytes.byteLength) return json({ error: 'Upload an .xlsx or .csv file to import.' }, 400);
      let parsed;
      try {
        parsed = parseAmcWorkbook(inputBytes);
      } catch (e) {
        return json({ error: 'Could not read Excel sheet. Make sure it has Site Name / Site / Customer columns.' }, 400);
      }
      const cfg = await loadAmcExcelConfig(db, env);
      const merged = await mergeImportedAmcBundle(parsed, 'Excel upload: ' + fileName, cfg, { isManualImport: true });
      const bundle = await loadAmcBundle();
      const willAutoPush = Boolean(cfg.configured && !cfg.disconnected && cfg.fileId && ((env && env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON) || (env && env.AMC_SYNC_FETCH)));
      if (!willAutoPush) {
        cfg.lastSyncedAt = nowISO();
        cfg.lastSyncedFingerprint = bundle.currentFingerprint;
        const snaps = buildAmcSnapshotMap({ sites: bundle.sites, tasks: bundle.tasks });
        cfg.lastSyncedSiteSnapshot = snaps.siteSnapshot;
        cfg.lastSyncedTaskSnapshot = snaps.taskSnapshot;
      }
      cfg.lastSyncSummary = 'Imported ' + fileName + ': +' + merged.added + ' added, ~' + merged.updated + ' updated';
      await saveAmcExcelConfig(db, cfg);
      await recordAmcAudit(db, user, 'excel.imported', 'AMC Excel Import', cfg.lastSyncSummary, parsed.sheetName || '');
      await logActivity(db, request, user, 'amc.excel_imported', 'amc', 'excel', fileName, cfg.lastSyncSummary);
      await touchSyncState(db, 'amc');
      scheduleAmcAutoPush('excel.import');
      return json({
        ok: true,
        added: merged.added,
        updated: merged.updated,
        tasksAdded: merged.tasksAdded,
        tasksUpdated: merged.tasksUpdated,
        parsedCount: parsed.sites.length,
        sites: bundle.sites,
        tasks: bundle.tasks,
        summary: bundle.summary,
        excelSync: bundle.excelSync
      });
    }

    if (parts[0] === 'amc' && parts[1] === 'excel' && parts[2] === 'sync' && method === 'POST') {
      if (!canAmcSitesWrite && !canAdmin) return json({ error: 'Your role or ARS policy cannot sync the AMC Excel sheet.' }, 403);
      await ensureAmcSeeded(db, user.name);
      const body = await readBody(request).catch(() => ({}));
      try {
        const res = await executeAmcTwoWaySync({
          sourceUrl: body.sourceUrl,
          fileId: body.fileId,
          sourceType: body.sourceType,
          mode: body.mode
        });
        return json(res);
      } catch (err) {
        const msg = (err && err.message) || 'AMC sync failed.';
        const errBundle = await loadAmcBundle().catch(() => ({ excelSync: null }));
        return json({ ok: false, error: msg, pushError: msg, excelSync: errBundle.excelSync }, (err && err.status) || 502);
      }
    }

    if (parts[0] === 'amc' && parts[1] === 'tasks' && parts.length === 2 && method === 'POST') {
      const canAssignAny = Boolean(canAmcTasksAssign || canFieldAssignOthers);
      if (!canAssignAny && !canFieldScheduleSelf) {
        return json({ error: 'Your role or ARS policy cannot assign AMC visits or cleanings.' }, 403);
      }
      await ensureAmcSeeded(db, user.name);
      const body = await readBody(request);
      const siteId = String(body.siteId || '').trim();
      const site = siteId ? await one(db, 'SELECT * FROM amc_contracts WHERE id = ?', siteId) : null;
      if (!site) return json({ error: 'Select a valid solar site.' }, 404);
      const taskType = String(body.taskType || body.type || 'Visit').trim();
      if (!AMC_TASK_TYPES.has(taskType)) return json({ error: 'Task type must be Visit or Cleaning.' }, 400);
      if (String(site.service_scope || '').includes('Only visit') && taskType === 'Cleaning') {
        return json({ error: 'Scope rule: "' + (site.site_name || site.site_code) + '" is marked "Only visit – No cleaning". Assign a Visit task instead.' }, 400);
      }
      const plannedDate = String(body.plannedDate || body.scheduledDate || nowISO().slice(0, 10)).slice(0, 20);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(plannedDate)) return json({ error: 'Enter a valid planned date (YYYY-MM-DD).' }, 400);
      const timeline = normalizeAmcTaskTimeline(plannedDate, body.dueDate != null ? body.dueDate : body.endDate, body.durationDays);
      if (!timeline.ok) return json({ error: timeline.error }, 400);

      let assigneeId = String(body.assigneeId || body.assignedTo || '').trim().slice(0, 80);
      let assigneeName = String(body.assigneeName || body.assignedName || '').trim().slice(0, 120);
      if (!canAssignAny) {
        if (assigneeId && assigneeId !== user.id) {
          return json({ error: 'You only have self-scheduling access. Contact your administrator to enable "App Team Schedule" in Access Control to assign others.' }, 403);
        }
        const reqMode = String(body.visibilityMode || 'assigned').trim().toLowerCase();
        const reqVis = Array.isArray(body.visibleTo) ? body.visibleTo.filter((x) => String(x || '').trim() && String(x).trim() !== user.id) : [];
        if (reqMode !== 'assigned' || reqVis.length > 0) {
          return json({ error: 'You only have self-scheduling access and cannot broadcast visits to other logins.' }, 403);
        }
        assigneeId = user.id;
        assigneeName = user.name;
      } else if (assigneeId) {
        const a = await amcResolveAssignee(db, env, assigneeId);
        if (!a.ok) return json({ error: a.error }, 400);
        assigneeName = a.name;
      }
      if (!assigneeName) assigneeName = 'Unassigned';

      const vis = await amcResolveVisibility(db, env, canAssignAny ? body.visibilityMode : 'assigned', body.visibleTo, assigneeId, assigneeName);
      if (!vis.ok) return json({ error: vis.error }, 400);

      const ts = nowISO();
      const taskId = uid('amct');
      const notes = String(body.notes || '').trim().slice(0, 1000);
      await run(
        db,
        `INSERT INTO amc_tasks (
          id, site_id, task_type, planned_date, due_date, duration_days,
          visibility_mode, visible_to_json, visible_names_json,
          assignee_id, assignee_name,
          status, hold_reason, started_at, completed_at, notes,
          created_by_id, created_by_name, created_at, updated_by_name, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Scheduled', '', NULL, NULL, ?, ?, ?, ?, ?, ?)`,
        taskId, site.id, taskType, plannedDate, timeline.dueDate, timeline.durationDays,
        vis.visibilityMode, JSON.stringify(vis.visibleTo), JSON.stringify(vis.visibleNames),
        assigneeId, assigneeName,
        notes, user.id, user.name, ts, user.name, ts
      );
      const patchFields = [];
      const patchVals = [];
      if (assigneeId && !site.assigned_to) {
        patchFields.push('assigned_to=?', 'assigned_name=?');
        patchVals.push(assigneeId, assigneeName);
      }
      if (!site.next_service_at) {
        patchFields.push('next_service_at=?');
        patchVals.push(plannedDate);
      }
      if (patchFields.length) {
        patchFields.push('updated_at=?', 'updated_by=?');
        patchVals.push(ts, user.name, site.id);
        await run(db, 'UPDATE amc_contracts SET ' + patchFields.join(', ') + ' WHERE id=?', ...patchVals);
      }
      const rangeNote = timeline.durationDays > 1 ? ' (' + plannedDate + ' → ' + timeline.dueDate + ', ' + timeline.durationDays + 'd)' : ' on ' + plannedDate;
      const visNote = vis.visibilityMode === 'everyone'
        ? ' [Visible: Everyone]'
        : vis.visibilityMode === 'selected'
          ? ' [Visible: ' + vis.visibleNames.join(', ') + ']'
          : '';
      await recordAmcAudit(db, user, 'task.created', (site.site_code ? site.site_code + ' ' : '') + (site.site_name || site.customer_name),
        'Assigned ' + taskType + rangeNote + ' to ' + assigneeName + visNote, notes, site.id, taskId);
      await logActivity(db, request, user, 'amc.task_assigned', 'amc_task', taskId, site.site_name || site.customer_name, taskType + ' → ' + assigneeName + ' (' + plannedDate + ')');
      await touchSyncState(db, 'amc');
      scheduleAmcAutoPush('task.created');
      const bundle = await loadAmcBundle();
      const visibleTasks = bundle.tasks.filter((x) => amcCanUserSeeTask(x, user, userPerms, canAdmin));
      return json({
        task: bundle.tasks.find((t) => t.id === taskId),
        tasks: visibleTasks,
        summary: bundle.summary,
        auditLogs: bundle.auditLogs,
        excelSync: bundle.excelSync
      }, 201);
    }

    if (parts[0] === 'amc' && parts[1] === 'tasks' && parts[2] && parts.length === 3 && method === 'PUT') {
      await ensureAmcSeeded(db, user.name);
      const t = await one(db, 'SELECT * FROM amc_tasks WHERE id = ?', parts[2]);
      if (!t) return json({ error: 'AMC task not found.' }, 404);
      const canAssignAny = Boolean(canAmcTasksAssign || canFieldEditTask);
      const canEditOwnSelfTask = Boolean(!canAssignAny && canFieldScheduleSelf && t.created_by_id === user.id && t.assignee_id === user.id);
      if (!canAssignAny && !canEditOwnSelfTask) {
        return json({ error: 'Your role or ARS policy cannot edit AMC visit/cleaning tasks.' }, 403);
      }
      const site = await one(db, 'SELECT * FROM amc_contracts WHERE id = ?', t.site_id);
      const body = await readBody(request);
      const taskType = body.taskType != null ? String(body.taskType).trim() : (body.type != null ? String(body.type).trim() : t.task_type);
      if (!AMC_TASK_TYPES.has(taskType)) return json({ error: 'Task type must be Visit or Cleaning.' }, 400);
      if (site && String(site.service_scope || '').includes('Only visit') && taskType === 'Cleaning') {
        return json({ error: 'This site scope is "Only visit – No cleaning".' }, 400);
      }
      const plannedDate = body.plannedDate != null ? String(body.plannedDate).slice(0, 20) : (body.scheduledDate != null ? String(body.scheduledDate).slice(0, 20) : t.planned_date);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(plannedDate)) return json({ error: 'Enter a valid planned date (YYYY-MM-DD).' }, 400);

      let dueInput = body.dueDate !== undefined ? body.dueDate : body.endDate;
      let durInput = body.durationDays;
      if (dueInput === undefined && durInput === undefined) {
        if (t.due_date && t.due_date >= plannedDate && plannedDate === t.planned_date) {
          dueInput = t.due_date;
        } else {
          durInput = Math.max(1, Number(t.duration_days) || 1);
        }
      }
      const timeline = normalizeAmcTaskTimeline(plannedDate, dueInput, durInput);
      if (!timeline.ok) return json({ error: timeline.error }, 400);

      const nextStatus = body.status != null ? String(body.status).trim() : t.status;
      if (!AMC_TASK_STATUSES.has(nextStatus)) {
        return json({ error: 'Task status must be Scheduled, In progress, Hold, or Done.' }, 400);
      }
      const rawAssigneeId = body.assigneeId !== undefined ? body.assigneeId : body.assignedTo;
      const rawAssigneeName = body.assigneeName !== undefined ? body.assigneeName : body.assignedName;
      let assigneeId = rawAssigneeId !== undefined ? String(rawAssigneeId || '').trim().slice(0, 80) : t.assignee_id;
      let assigneeName = rawAssigneeName !== undefined ? String(rawAssigneeName || '').trim().slice(0, 120) : t.assignee_name;
      if (!canAssignAny) {
        if (assigneeId && assigneeId !== user.id) {
          return json({ error: 'You only have self-scheduling access and cannot reassign visits to other engineers.' }, 403);
        }
        assigneeId = user.id;
        assigneeName = user.name;
      } else if (rawAssigneeId !== undefined && !assigneeId) {
        assigneeName = 'Unassigned';
      } else if (assigneeId && assigneeId !== t.assignee_id) {
        const a = await amcResolveAssignee(db, env, assigneeId);
        if (!a.ok) return json({ error: a.error }, 400);
        assigneeName = a.name;
      } else if (assigneeId && !assigneeName) {
        const eng = await one(db, 'SELECT name FROM users WHERE id = ?', assigneeId);
        if (eng && eng.name) assigneeName = eng.name;
      }

      const nextVisMode = canAssignAny
        ? (body.visibilityMode !== undefined ? body.visibilityMode : (t.visibility_mode || 'assigned'))
        : 'assigned';
      const nextVisList = canAssignAny
        ? (body.visibleTo !== undefined ? body.visibleTo : amcParseStringArray(t.visible_to_json))
        : [user.id];
      const vis = await amcResolveVisibility(db, env, nextVisMode, nextVisList, assigneeId, assigneeName);
      if (!vis.ok) return json({ error: vis.error }, 400);

      const notes = body.notes !== undefined ? String(body.notes || '').trim().slice(0, 1000) : t.notes;
      const ts = nowISO();
      let startedAt = t.started_at || null;
      let completedAt = t.completed_at || null;
      let holdReason = t.hold_reason || '';
      if (nextStatus === 'Hold') {
        holdReason = body.holdReason != null ? String(body.holdReason).trim().slice(0, 400) : (holdReason || 'Placed on hold');
      } else {
        holdReason = '';
      }
      const wasDone = t.status === 'Done';
      const nowDone = nextStatus === 'Done';
      if (wasDone && !nowDone) {
        completedAt = null;
        await db.batch([
          db.prepare('DROP TRIGGER IF EXISTS amc_work_no_update'),
          db.prepare("UPDATE amc_work_entries SET kind = 'resume', note = CASE WHEN note = '' THEN '[Reopened]' ELSE '[Reopened] ' || note END WHERE task_id = ? AND kind = 'complete'").bind(t.id),
          db.prepare("CREATE TRIGGER IF NOT EXISTS amc_work_no_update BEFORE UPDATE ON amc_work_entries BEGIN SELECT RAISE(ABORT, 'Recorded work cannot be changed'); END"),
          db.prepare('UPDATE amc_tasks SET task_type=?, planned_date=?, due_date=?, duration_days=?, visibility_mode=?, visible_to_json=?, visible_names_json=?, assignee_id=?, assignee_name=?, status=?, hold_reason=?, started_at=?, completed_at=?, notes=?, updated_by_name=?, updated_at=? WHERE id=?')
            .bind(taskType, plannedDate, timeline.dueDate, timeline.durationDays, vis.visibilityMode, JSON.stringify(vis.visibleTo), JSON.stringify(vis.visibleNames), assigneeId, assigneeName || 'Unassigned', nextStatus, holdReason, startedAt, completedAt, notes, user.name, ts, t.id)
        ]);
        if (site) {
          const nextVisits = Math.max(0, (Number(site.visit_count) || 0) - 1);
          const remWork = await one(db, "SELECT MAX(work_date) AS latest FROM amc_work_entries WHERE site_id = ? AND kind = 'complete'", site.id);
          const remTask = await one(db, "SELECT MAX(substr(completed_at, 1, 10)) AS latest FROM amc_tasks WHERE site_id = ? AND status = 'Done'", site.id);
          const latestRem = [remWork && remWork.latest, remTask && remTask.latest].filter(Boolean).sort().pop() || null;
          const prevDoneDate = (t.completed_at ? String(t.completed_at).slice(0, 10) : '') || t.planned_date;
          const nextLastService = latestRem || (site.last_service_at === prevDoneDate ? null : site.last_service_at);
          await run(db, 'UPDATE amc_contracts SET visit_count=?, last_service_at=?, updated_by=?, updated_at=? WHERE id=?', nextVisits, nextLastService, user.name, ts, site.id);
        }
      } else {
        if (!wasDone && nowDone) {
          startedAt = startedAt || ts;
          completedAt = completedAt || ts;
        } else if (nextStatus === 'In progress' && !startedAt) {
          startedAt = ts;
        }
        await run(
          db,
          'UPDATE amc_tasks SET task_type=?, planned_date=?, due_date=?, duration_days=?, visibility_mode=?, visible_to_json=?, visible_names_json=?, assignee_id=?, assignee_name=?, status=?, hold_reason=?, started_at=?, completed_at=?, notes=?, updated_by_name=?, updated_at=? WHERE id=?',
          taskType, plannedDate, timeline.dueDate, timeline.durationDays, vis.visibilityMode, JSON.stringify(vis.visibleTo), JSON.stringify(vis.visibleNames), assigneeId, assigneeName || 'Unassigned', nextStatus, holdReason, startedAt, completedAt, notes, user.name, ts, t.id
        );
        if (!wasDone && nowDone && site) {
          const nextVisits = (Number(site.visit_count) || 0) + 1;
          await run(db, 'UPDATE amc_contracts SET visit_count=?, last_service_at=?, updated_by=?, updated_at=? WHERE id=?', nextVisits, plannedDate, user.name, ts, site.id);
        }
      }
      await recordAmcAudit(db, user, 'task.updated', (site && site.site_name) || t.site_id,
        'Updated ' + taskType + ' (' + plannedDate + (timeline.durationDays > 1 ? ' → ' + timeline.dueDate : '') + ', ' + (assigneeName || 'Unassigned') + (nextStatus !== t.status ? ', ' + t.status + ' → ' + nextStatus : '') + ')', notes, t.site_id, t.id);
      await touchSyncState(db, 'amc');
      scheduleAmcAutoPush('task.updated');
      const bundle = await loadAmcBundle();
      const visibleTasks = bundle.tasks.filter((x) => amcCanUserSeeTask(x, user, userPerms, canAdmin));
      return json({
        task: bundle.tasks.find((x) => x.id === t.id),
        sites: bundle.sites,
        contracts: bundle.sites,
        tasks: visibleTasks,
        workEntries: bundle.workEntries,
        summary: bundle.summary,
        auditLogs: bundle.auditLogs,
        excelSync: bundle.excelSync
      });
    }

    if (parts[0] === 'amc' && parts[1] === 'tasks' && parts[2] && parts.length === 3 && method === 'DELETE') {
      if (!requireRole(user, 'owner', env)) {
        return json({ error: 'Only Owner or Admin can delete AMC visit or cleaning tasks.' }, 403);
      }
      await ensureAmcSeeded(db, user.name);
      const t = await one(db, 'SELECT * FROM amc_tasks WHERE id = ?', parts[2]);
      if (!t) return json({ error: 'AMC task not found.' }, 404);
      const site = await one(db, 'SELECT * FROM amc_contracts WHERE id = ?', t.site_id);
      const workRows = await all(
        db,
        `SELECT id, kind, work_date,
                CASE WHEN photos_json IS NULL OR photos_json IN ('', '[]') THEN 0
                     ELSE COALESCE(json_array_length(photos_json), 0) END AS photo_count
           FROM amc_work_entries WHERE task_id = ?`,
        t.id
      );
      const removedEntries = workRows.length;
      const removedPhotos = workRows.reduce((n, r) => n + (Number(r.photo_count) || 0), 0);
      const hadComplete = t.status === 'Done' || workRows.some((r) => r.kind === 'complete');
      const doneEntry = workRows.find((r) => r.kind === 'complete');
      await db.batch([
        db.prepare('DROP TRIGGER IF EXISTS amc_work_no_delete'),
        db.prepare('DELETE FROM amc_work_entries WHERE task_id = ?').bind(t.id),
        db.prepare('DELETE FROM amc_tasks WHERE id = ?').bind(t.id),
        db.prepare("CREATE TRIGGER IF NOT EXISTS amc_work_no_delete BEFORE DELETE ON amc_work_entries BEGIN SELECT RAISE(ABORT, 'Recorded work cannot be deleted'); END")
      ]);
      const ts = nowISO();
      if (site && hadComplete) {
        const nextVisits = Math.max(0, (Number(site.visit_count) || 0) - 1);
        const remWork = await one(db, "SELECT MAX(work_date) AS latest FROM amc_work_entries WHERE site_id = ? AND kind = 'complete'", site.id);
        const remTask = await one(db, "SELECT MAX(substr(completed_at, 1, 10)) AS latest FROM amc_tasks WHERE site_id = ? AND status = 'Done'", site.id);
        const latestRem = [remWork && remWork.latest, remTask && remTask.latest].filter(Boolean).sort().pop() || null;
        const deletedDoneDate = (doneEntry && doneEntry.work_date) || (t.completed_at ? String(t.completed_at).slice(0, 10) : '') || t.planned_date;
        const nextLastService = latestRem || (site.last_service_at === deletedDoneDate ? null : site.last_service_at);
        await run(db, 'UPDATE amc_contracts SET visit_count=?, last_service_at=?, updated_by=?, updated_at=? WHERE id=?', nextVisits, nextLastService, user.name, ts, site.id);
      }
      const cfgDelT = await loadAmcExcelConfig(db, env);
      if (!Array.isArray(cfgDelT.deletedTaskIds)) cfgDelT.deletedTaskIds = [];
      const tombstones = [t.id];
      const siteNaturalKey = String((site && site.site_code) || t.site_id || '').trim().toUpperCase();
      const tpLower = String(t.task_type || '').trim().toLowerCase();
      const dtKey = String(t.planned_date || '').trim();
      const asgLower = String(t.assignee_name || '').trim().toLowerCase();
      if (siteNaturalKey && dtKey) {
        tombstones.push('nk:' + siteNaturalKey + '|' + tpLower + '|' + dtKey + '|' + asgLower);
      }
      for (const tb of tombstones) {
        if (tb && !cfgDelT.deletedTaskIds.includes(tb)) cfgDelT.deletedTaskIds.push(tb);
      }
      await saveAmcExcelConfig(db, cfgDelT);
      const siteLabel = (site && ((site.site_code ? site.site_code + ' ' : '') + (site.site_name || site.customer_name))) || t.site_id;
      const delDetail = removedEntries
        ? 'Removed ' + removedEntries + ' work log(s) & ' + removedPhotos + ' photo(s)'
        : '';
      await recordAmcAudit(
        db, user, 'task.deleted', siteLabel,
        'Deleted ' + t.status + ' ' + t.task_type + ' task (' + t.planned_date + ')' + (delDetail ? ' · ' + delDetail : ''),
        t.notes || '', t.site_id, t.id
      );
      await logActivity(db, request, user, 'amc.task_deleted', 'amc_task', t.id, (site && (site.site_name || site.customer_name)) || t.site_id, t.task_type + ' (' + t.planned_date + ')');
      await touchSyncState(db, 'amc');
      scheduleAmcAutoPush('task.deleted');
      const bundle = await loadAmcBundle();
      return json({
        ok: true,
        removedEntries,
        removedPhotos,
        sites: bundle.sites,
        contracts: bundle.sites,
        tasks: bundle.tasks,
        workEntries: bundle.workEntries,
        summary: bundle.summary,
        auditLogs: bundle.auditLogs,
        excelSync: bundle.excelSync
      });
    }

    /* Field photos -> Drive: run one upload batch now and say how it went. */
    if (parts[0] === 'amc' && parts[1] === 'drive' && parts[2] === 'photos' && parts[3] === 'sync' && parts.length === 4 && method === 'POST') {
      if (!canAdmin && !canAmcSitesWrite) return json({ error: 'Your role cannot start the Drive photo sync.' }, 403);
      await ensureAmcSeeded(db, user.name);
      const runResult = await drainFieldPhotosToDrive(db, env, { force: true });
      return json({ ok: true, run: runResult, drivePhotos: await fieldPhotosDriveStatus(db, env) });
    }

    /* Work photos load on demand per task or entryIds so GET /api/amc stays lean. */
    if (parts[0] === 'amc' && parts[1] === 'work' && parts.length === 2 && method === 'GET') {
      await ensureAmcSeeded(db, user.name);
      const taskId = String(url.searchParams.get('taskId') || '').trim();
      const entryIds = String(url.searchParams.get('entryIds') || '')
        .split(',').map((s) => s.trim()).filter(Boolean).slice(0, 40);
      if (!taskId && !entryIds.length) return json({ error: 'Pass taskId or entryIds to load work photos.' }, 400);
      let rows = [];
      if (taskId) {
        rows = await all(db, 'SELECT * FROM amc_work_entries WHERE task_id = ? ORDER BY at ASC', taskId);
      } else {
        rows = await all(
          db,
          `SELECT * FROM amc_work_entries WHERE id IN (${entryIds.map(() => '?').join(',')}) ORDER BY at DESC`,
          ...entryIds
        );
      }
      const siteRows = await all(db, 'SELECT * FROM amc_contracts');
      const siteLookup = new Map(siteRows.map((r) => { const s = publicAmc(r); return [s.id, s]; }));
      const workEntries = rows.map((w) => publicAmcWorkEntry(w, siteLookup));
      /* Where each photo sits in Drive, once it has been copied there. */
      if (workEntries.length && fieldPhotosDriveMode(env) !== 'off') {
        try {
          await ensureFieldPhotosTable(db);
          const ids = workEntries.map((w) => w.id);
          const links = await all(
            db,
            `SELECT entry_id, photo_index, web_view_link, file_name FROM amc_photo_drive_files
              WHERE status = 'synced' AND entry_id IN (${ids.map(() => '?').join(',')})
              ORDER BY photo_index ASC`,
            ...ids
          );
          for (const w of workEntries) {
            w.drivePhotos = links.filter((l) => l.entry_id === w.id)
              .map((l) => ({ index: Number(l.photo_index) || 0, url: l.web_view_link, name: l.file_name }));
          }
        } catch (_) {}
      }
      return json({ workEntries });
    }

    if (parts[0] === 'amc' && parts[1] === 'work' && parts.length === 2 && method === 'POST') {
      if (!canAmcWorkRecord && !canAmcTasksAssign) return json({ error: 'Your role or ARS policy cannot record field work updates.' }, 403);
      await ensureAmcSeeded(db, user.name);
      const body = await readBody(request);
      const taskId = String(body.taskId || '').trim();
      const kind = String(body.kind || '').trim().toLowerCase();
      if (!taskId || !AMC_WORK_KINDS.has(kind)) return json({ error: 'Valid taskId and action kind (start/hold/resume/complete) required.' }, 400);
      const task = await one(db, 'SELECT * FROM amc_tasks WHERE id = ?', taskId);
      if (!task) return json({ error: 'AMC task not found.' }, 404);
      const site = await one(db, 'SELECT * FROM amc_contracts WHERE id = ?', task.site_id);
      if (!site) return json({ error: 'Site not found.' }, 404);
      if (!amcCanUserActOnTaskRow(task, user, userPerms, canAdmin)) {
        return json({ error: 'Field workers can only update visits and cleanings assigned to them.' }, 403);
      }
      if (task.status === 'Done') {
        return json({ error: 'This task is already completed. Recorded completion entries are immutable.' }, 409);
      }
      if (kind === 'start' && task.status !== 'Scheduled') {
        return json({ error: 'Task can only be started from Scheduled state.' }, 400);
      }
      if (kind === 'hold' && task.status !== 'In progress') {
        return json({ error: 'Only an In progress task can be placed on Hold.' }, 400);
      }
      if (kind === 'resume' && task.status !== 'Hold') {
        return json({ error: 'Only a Hold task can be resumed.' }, 400);
      }
      if (kind === 'complete' && task.status !== 'In progress') {
        return json({ error: task.status === 'Hold' ? 'Resume the work first, then mark it completed.' : 'Start the work first, then mark it completed.' }, 400);
      }
      const holdReason = String(body.holdReason || '').trim().slice(0, 400);
      if (kind === 'hold' && !holdReason) {
        return json({ error: 'Please specify a reason when placing a site visit on Hold.' }, 400);
      }
      const workDate = String(body.workDate || nowISO().slice(0, 10)).slice(0, 20);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate)) return json({ error: 'Invalid work date (YYYY-MM-DD).' }, 400);
      /* 36 hours of slack so an IST date that is already "tomorrow" in UTC is still accepted. */
      if (workDate > new Date(Date.now() + 36 * 3600e3).toISOString().slice(0, 10)) return json({ error: 'Work date cannot be in the future.' }, 400);
      const note = String(body.note || '').trim().slice(0, 1500);

      let checklist = {};
      if (kind === 'complete') {
        const rawChk = body.checklist && typeof body.checklist === 'object' ? body.checklist : {};
        const allowCleaning = task.task_type === 'Cleaning' && !String(site.service_scope || '').includes('Only visit');
        checklist = {
          modules: allowCleaning ? String(rawChk.modules || 'Checked – OK').slice(0, 80) : 'N/A (Visit only)',
          inverter: String(rawChk.inverter || 'Checked – OK').slice(0, 80),
          acdb: String(rawChk.acdb || 'Checked – OK').slice(0, 80),
          earthing: String(rawChk.earthing || 'Checked – OK').slice(0, 80)
        };
      }

      const rawPhotos = Array.isArray(body.photos) ? body.photos : [];
      if (rawPhotos.length > 6) return json({ error: 'Maximum 6 compressed site photos per update.' }, 400);
      const cleanPhotos = [];
      let totalPhotoChars = 0;
      for (const p of rawPhotos) {
        if (!p || typeof p.dataUrl !== 'string') continue;
        const dUrl = p.dataUrl.trim();
        if (!/^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(dUrl)) {
          return json({ error: 'Site photos must be valid PNG, JPG, or WebP images.' }, 400);
        }
        if (dUrl.length > 480000) {
          return json({ error: 'Each compressed site photo must stay under ~350 KB.' }, 413);
        }
        totalPhotoChars += dUrl.length;
        if (totalPhotoChars > 1500000) {
          return json({ error: 'Total photo attachment size per entry must stay under about 1.1 MB.' }, 413);
        }
        cleanPhotos.push({
          label: ['Before', 'After', 'Issue', 'Site'].includes(p.label) ? p.label : 'Site',
          caption: String(p.caption || '').trim().slice(0, 120),
          dataUrl: dUrl
        });
      }

      const ts = nowISO();
      const entryId = uid('work');
      let nextStatus = task.status;
      let nextHoldReason = task.hold_reason || '';
      let startedAt = task.started_at || null;
      let completedAt = task.completed_at || null;
      if (kind === 'start') {
        nextStatus = 'In progress';
        startedAt = startedAt || ts;
        nextHoldReason = '';
      } else if (kind === 'hold') {
        nextStatus = 'Hold';
        nextHoldReason = holdReason;
      } else if (kind === 'resume') {
        nextStatus = 'In progress';
        nextHoldReason = '';
      } else if (kind === 'complete') {
        nextStatus = 'Done';
        startedAt = startedAt || ts;
        completedAt = ts;
        nextHoldReason = '';
      }

      /* One atomic batch: the status change only applies if the task is still in the state we read (so two
         simultaneous taps cannot both succeed), and the immutable entry is written only if that change landed. */
      try {
        const batchRes = await db.batch([
          db.prepare('UPDATE amc_tasks SET status=?, hold_reason=?, started_at=?, completed_at=?, updated_by_name=?, updated_at=? WHERE id=? AND status=?')
            .bind(nextStatus, nextHoldReason, startedAt, completedAt, user.name, ts, task.id, task.status),
          amcPhotoCountReady.has(db)
            ? db.prepare(`INSERT INTO amc_work_entries (id, uid, task_id, site_id, kind, work_date, at, by_name, note, hold_reason, checklist_json, photos_json, photo_count)
                      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() > 0`)
              .bind(entryId, user.id, task.id, site.id, kind, workDate, ts, user.name, note, holdReason, JSON.stringify(checklist), JSON.stringify(cleanPhotos), cleanPhotos.length)
            : db.prepare(`INSERT INTO amc_work_entries (id, uid, task_id, site_id, kind, work_date, at, by_name, note, hold_reason, checklist_json, photos_json)
                      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() > 0`)
              .bind(entryId, user.id, task.id, site.id, kind, workDate, ts, user.name, note, holdReason, JSON.stringify(checklist), JSON.stringify(cleanPhotos))
        ]);
        const changed = batchRes && batchRes[0] && batchRes[0].meta ? Number(batchRes[0].meta.changes || 0) : 0;
        if (!changed) return json({ error: 'This task was just updated by someone else. Please refresh and try again.' }, 409);
      } catch (e) {
        if (String(e && e.message || '').includes('one_complete_per_amc_task') || String(e && e.message || '').includes('UNIQUE')) {
          return json({ error: 'This task already has a recorded completion entry.' }, 409);
        }
        throw e;
      }

      let autoNextDate = site.next_service_at || null;
      if (kind === 'complete') {
        const nextVisits = (Number(site.visit_count) || 0) + 1;
        autoNextDate = body.nextServiceAt ? String(body.nextServiceAt).slice(0, 40)
          : nextServiceDateForFreq(workDate, site.visit_freq, null);
        await run(
          db,
          'UPDATE amc_contracts SET visit_count=?, last_service_at=?, next_service_at=?, updated_by=?, updated_at=? WHERE id=?',
          nextVisits, workDate, autoNextDate, user.name, ts, site.id
        );
      }

      const actLabel = kind === 'start' ? 'Started' : kind === 'hold' ? 'Put on Hold (' + holdReason + ')' : kind === 'resume' ? 'Resumed' : 'Completed ' + task.task_type;
      await recordAmcAudit(db, user, 'work.' + kind, (site.site_code ? site.site_code + ' ' : '') + (site.site_name || site.customer_name),
        actLabel + (cleanPhotos.length ? ' · ' + cleanPhotos.length + ' photo(s)' : ''),
        kind === 'complete' && autoNextDate ? ('Next visit scheduled: ' + autoNextDate) : note, site.id, task.id);
      await logActivity(db, request, user, 'amc.work_' + kind, 'amc_task', task.id, site.site_name || site.customer_name, actLabel);
      await touchSyncState(db, 'amc');
      scheduleAmcAutoPush('work.' + kind);
      if (cleanPhotos.length) {
        /* The visit is saved. The Drive copy must never fail it. */
        try { await enqueueFieldPhotoRows(db, entryId, cleanPhotos.length, ts); } catch (_) {}
        scheduleFieldPhotosDrain('work');
      }

      const bundle = await loadAmcBundle();
      const visibleTasks = bundle.tasks.filter((x) => amcCanUserSeeTask(x, user, userPerms, canAdmin));
      return json({
        ok: true,
        entry: bundle.workEntries.find((w) => w.id === entryId),
        task: bundle.tasks.find((t) => t.id === task.id),
        site: bundle.siteMap.get(site.id),
        tasks: visibleTasks,
        workEntries: bundle.workEntries,
        auditLogs: bundle.auditLogs,
        summary: bundle.summary,
        excelSync: bundle.excelSync
      }, 201);
    }

    if (parts[0] === 'amc' && parts.length === 1 && method === 'POST') {
      if (!canAmcSitesWrite) return json({ error: 'Your role or ARS policy cannot create AMC contracts or sites.' }, 403);
      await ensureAmcSeeded(db, user.name);
      const body = await readBody(request);
      let proposalRow = null;
      if (body.proposalId) {
        proposalRow = await one(db, 'SELECT * FROM proposals WHERE id = ? AND ' + OWN_SCOPE, String(body.proposalId), scope, user.id);
        if (!proposalRow) return json({ error: 'Linked proposal not found.' }, 404);
      }
      const customerName = String(body.customerName || (proposalRow && proposalRow.customer_name) || '').trim().slice(0, 140);
      const siteName = String(body.siteName || customerName || '').trim().slice(0, 160);
      if (!siteName && !customerName) return json({ error: 'Site name or customer name is required.' }, 400);
      const amcStatus = body.amcStatus ? normalizeAmcStatusLabel(body.amcStatus) : (body.status ? amcLabelFromStatusCode(String(body.status).trim()) : 'Active');
      const status = body.amcStatus != null && body.status == null
        ? statusCodeFromAmcLabel(amcStatus)
        : (body.status && AMC_STATUSES.has(String(body.status).trim()) ? String(body.status).trim() : statusCodeFromAmcLabel(amcStatus));
      const serviceScope = body.serviceScope ? normalizeAmcScope(body.serviceScope) : (body.planType === 'Preventive' ? 'Only visit – No cleaning' : 'Cleaning + Visit');
      const planType = body.planType && AMC_PLANS.has(String(body.planType).trim()) ? String(body.planType).trim()
        : (serviceScope.includes('Only visit') ? 'Preventive' : 'Comprehensive');
      const subsidy = body.subsidy ? normalizeAmcSubsidy(body.subsidy) : 'Non-subsidy';
      const visitFreq = body.visitFreq ? normalizeAmcFreq(body.visitFreq) : 'Quarterly';
      const siteCode = String(body.siteCode || '').trim().toUpperCase().slice(0, 20) || await nextAmcSiteCode(db);
      const ts = nowISO();
      const remarks = String(body.remarks != null ? body.remarks : (body.notes || '')).trim().slice(0, 1000);
      const row = {
        id: uid('amc'),
        owner_id: user.id,
        proposal_id: proposalRow ? proposalRow.id : null,
        site_code: siteCode,
        customer_name: customerName || siteName,
        site_name: siteName || customerName,
        phone: String(body.phone || '').trim().slice(0, 40),
        location: String(body.location || '').trim().slice(0, 120),
        capacity_kw: String(body.capacityKw != null ? body.capacityKw : ((proposalRow && proposalRow.capacity) || '')).trim().slice(0, 40),
        subsidy,
        amc_status: amcStatus,
        service_scope: serviceScope,
        visit_freq: visitFreq,
        plan_type: planType,
        start_date: body.startDate ? String(body.startDate).slice(0, 40) : (body.startDate === undefined && amcStatus === 'Active' ? ts.slice(0, 10) : null),
        end_date: body.endDate ? String(body.endDate).slice(0, 40) : null,
        next_service_at: body.nextServiceAt ? String(body.nextServiceAt).slice(0, 40) : null,
        last_service_at: body.lastServiceAt ? String(body.lastServiceAt).slice(0, 40) : null,
        assigned_to: body.assignedTo ? String(body.assignedTo).slice(0, 80) : null,
        assigned_name: String(body.assignedName || '').trim().slice(0, 120),
        status,
        notes: remarks,
        remarks,
        source_label: String(body.sourceLabel || 'Dashboard').trim().slice(0, 120),
        updated_by: user.name,
        visit_count: Math.max(0, Number(body.visitCount) || 0),
        created_at: ts,
        updated_at: ts
      };
      await run(
        db,
        `INSERT INTO amc_contracts (
          id, owner_id, proposal_id, site_code, customer_name, site_name, phone, location,
          capacity_kw, subsidy, amc_status, service_scope, visit_freq, plan_type,
          start_date, end_date, next_service_at, last_service_at, assigned_to, assigned_name,
          status, notes, remarks, source_label, updated_by, visit_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        row.id, row.owner_id, row.proposal_id, row.site_code, row.customer_name, row.site_name, row.phone, row.location,
        row.capacity_kw, row.subsidy, row.amc_status, row.service_scope, row.visit_freq, row.plan_type,
        row.start_date, row.end_date, row.next_service_at, row.last_service_at, row.assigned_to, row.assigned_name,
        row.status, row.notes, row.remarks, row.source_label, row.updated_by, row.visit_count, row.created_at, row.updated_at
      );
      await recordAmcAudit(db, user, 'site.created', row.site_code + ' ' + row.site_name, 'Added AMC site (' + row.amc_status + ')', row.location, row.id, '');
      await logActivity(db, request, user, 'amc.created', 'amc', row.id, row.site_name || row.customer_name, row.plan_type + (row.capacity_kw ? ' · ' + row.capacity_kw + ' kWp' : ''));
      await touchSyncState(db, 'amc');
      scheduleAmcAutoPush('site.created');
      const bundle = await loadAmcBundle();
      return json({ contract: publicAmc(row), site: publicAmc(row), summary: bundle.summary, excelSync: bundle.excelSync }, 201);
    }

    if (parts[0] === 'amc' && parts[1] && parts.length === 2 && method === 'PUT') {
      if (!canAmcSitesWrite) return json({ error: 'Your role or ARS policy cannot update AMC contracts or sites.' }, 403);
      await ensureAmcSeeded(db, user.name);
      const row = await one(db, 'SELECT * FROM amc_contracts WHERE id = ?', parts[1]);
      if (!row) return json({ error: 'AMC site/contract not found.' }, 404);
      const body = await readBody(request);
      const ts = nowISO();
      const planType = body.planType != null ? String(body.planType).trim() : row.plan_type;
      if (!AMC_PLANS.has(planType)) return json({ error: 'Invalid AMC plan type.' }, 400);
      const amcStatus = body.amcStatus != null ? normalizeAmcStatusLabel(body.amcStatus)
        : (body.status != null ? amcLabelFromStatusCode(String(body.status).trim()) : amcLabelFromStatusCode(row.status, row.amc_status));
      const status = body.status != null && AMC_STATUSES.has(String(body.status).trim())
        ? String(body.status).trim() : (body.amcStatus != null ? statusCodeFromAmcLabel(amcStatus) : row.status);
      const siteName = body.siteName != null ? String(body.siteName).trim().slice(0, 160) : row.site_name;
      const customerName = body.customerName != null ? String(body.customerName).trim().slice(0, 140) : row.customer_name;
      if (!siteName && !customerName) return json({ error: 'Site name or customer name cannot be empty.' }, 400);
      const visitFreq = body.visitFreq != null ? normalizeAmcFreq(body.visitFreq) : (row.visit_freq || 'Not set');
      const serviceScope = body.serviceScope != null ? normalizeAmcScope(body.serviceScope) : (row.service_scope || 'Not confirmed');
      const subsidy = body.subsidy != null ? normalizeAmcSubsidy(body.subsidy) : (row.subsidy || 'Non-subsidy');
      let visitCount = body.visitCount != null ? Math.max(0, Number(body.visitCount) || 0) : (Number(row.visit_count) || 0);
      let lastServiceAt = body.lastServiceAt !== undefined ? (body.lastServiceAt ? String(body.lastServiceAt).slice(0, 40) : null) : row.last_service_at;
      let nextServiceAt = body.nextServiceAt !== undefined ? (body.nextServiceAt ? String(body.nextServiceAt).slice(0, 40) : null) : row.next_service_at;
      if (body.markVisitDone) {
        visitCount += 1;
        lastServiceAt = body.lastServiceAt ? String(body.lastServiceAt).slice(0, 40) : ts.slice(0, 10);
        if (body.nextServiceAt === undefined) {
          nextServiceAt = nextServiceDateForFreq(lastServiceAt, visitFreq, new Date(Date.now() + 90 * 864e5).toISOString().slice(0, 10));
        }
      }
      const remarks = body.remarks !== undefined ? String(body.remarks || '').trim().slice(0, 1000)
        : (body.notes !== undefined ? String(body.notes || '').trim().slice(0, 1000) : (row.remarks || row.notes || ''));
      const next = {
        proposal_id: body.proposalId !== undefined ? (body.proposalId ? String(body.proposalId) : null) : row.proposal_id,
        site_code: body.siteCode != null ? String(body.siteCode).trim().toUpperCase().slice(0, 20) : (row.site_code || ''),
        customer_name: customerName,
        site_name: siteName,
        phone: body.phone !== undefined ? String(body.phone || '').trim().slice(0, 40) : (row.phone || ''),
        location: body.location !== undefined ? String(body.location || '').trim().slice(0, 120) : (row.location || ''),
        capacity_kw: body.capacityKw != null ? String(body.capacityKw).trim().slice(0, 40) : row.capacity_kw,
        subsidy,
        amc_status: amcStatus,
        service_scope: serviceScope,
        visit_freq: visitFreq,
        plan_type: planType,
        start_date: body.startDate !== undefined ? (body.startDate ? String(body.startDate).slice(0, 40) : null) : row.start_date,
        end_date: body.endDate !== undefined ? (body.endDate ? String(body.endDate).slice(0, 40) : null) : row.end_date,
        next_service_at: nextServiceAt,
        last_service_at: lastServiceAt,
        assigned_to: body.assignedTo !== undefined ? (body.assignedTo ? String(body.assignedTo).slice(0, 80) : null) : row.assigned_to,
        assigned_name: body.assignedName != null ? String(body.assignedName).trim().slice(0, 120) : row.assigned_name,
        status,
        notes: remarks,
        remarks,
        updated_by: user.name,
        visit_count: visitCount,
        updated_at: ts
      };
      await run(
        db,
        `UPDATE amc_contracts SET
          proposal_id=?, site_code=?, customer_name=?, site_name=?, phone=?, location=?,
          capacity_kw=?, subsidy=?, amc_status=?, service_scope=?, visit_freq=?, plan_type=?,
          start_date=?, end_date=?, next_service_at=?, last_service_at=?,
          assigned_to=?, assigned_name=?, status=?, notes=?, remarks=?, updated_by=?, visit_count=?, updated_at=?
         WHERE id=?`,
        next.proposal_id, next.site_code, next.customer_name, next.site_name, next.phone, next.location,
        next.capacity_kw, next.subsidy, next.amc_status, next.service_scope, next.visit_freq, next.plan_type,
        next.start_date, next.end_date, next.next_service_at, next.last_service_at,
        next.assigned_to, next.assigned_name, next.status, next.notes, next.remarks, next.updated_by, next.visit_count, next.updated_at,
        row.id
      );
      const updatedRow = await one(db, 'SELECT * FROM amc_contracts WHERE id = ?', row.id);
      await recordAmcAudit(db, user, body.markVisitDone ? 'site.visit_logged' : 'site.updated',
        (next.site_code ? next.site_code + ' ' : '') + (next.site_name || next.customer_name),
        body.markVisitDone ? ('Logged quick visit #' + visitCount) : ('Updated site (' + next.amc_status + ', ' + next.service_scope + ')'),
        '', row.id, '');
      await logActivity(db, request, user, body.markVisitDone ? 'amc.visit_logged' : 'amc.updated', 'amc', row.id, next.site_name || next.customer_name,
        body.markVisitDone ? ('Visit #' + visitCount + (nextServiceAt ? ' · Next ' + nextServiceAt : '')) : next.amc_status);
      await touchSyncState(db, 'amc');
      scheduleAmcAutoPush(body.markVisitDone ? 'site.visit_logged' : 'site.updated');
      const bundle = await loadAmcBundle();
      return json({ contract: publicAmc(updatedRow), site: publicAmc(updatedRow), summary: bundle.summary, excelSync: bundle.excelSync });
    }

    if (parts[0] === 'amc' && parts[1] && parts.length === 2 && method === 'DELETE') {
      if (!canAmcSitesWrite && !canAmcDelete) return json({ error: 'Your role or ARS policy cannot delete AMC contracts.' }, 403);
      await ensureAmcSeeded(db, user.name);
      const gone = await one(db, 'SELECT id, site_code, site_name, customer_name FROM amc_contracts WHERE id = ?', parts[1]);
      if (!gone) return json({ error: 'AMC site/contract not found.' }, 404);
      const workCnt = await one(db, 'SELECT COUNT(*) AS c FROM amc_work_entries WHERE site_id = ?', parts[1]);
      if (Number(workCnt && workCnt.c) > 0) {
        return json({ error: 'Cannot delete a site that already has recorded field work/photos. Change its AMC Status to Expired or Paused instead.' }, 409);
      }
      await run(db, 'DELETE FROM amc_contracts WHERE id = ?', parts[1]);
      const cfgDelS = await loadAmcExcelConfig(db, env);
      if (cfgDelS.lastSyncedAt) {
        if (!Array.isArray(cfgDelS.deletedSiteKeys)) cfgDelS.deletedSiteKeys = [];
        cfgDelS.deletedSiteKeys.push({ id: gone.id, siteCode: gone.site_code || '' });
        await saveAmcExcelConfig(db, cfgDelS);
      }
      await recordAmcAudit(db, user, 'site.deleted', (gone.site_code ? gone.site_code + ' ' : '') + (gone.site_name || gone.customer_name), 'Deleted site record', '', gone.id, '');
      await logActivity(db, request, user, 'amc.deleted', 'amc', gone.id, gone.site_name || gone.customer_name, '');
      await touchSyncState(db, 'amc');
      scheduleAmcAutoPush('site.deleted');
      const bundle = await loadAmcBundle();
      return json({ ok: true, summary: bundle.summary, excelSync: bundle.excelSync });
    }
    /* Likes leaderboard, for the gallery panel and the Pulse cards. */
    if (parts[0] === 'gallery' && parts[1] === 'insights' && method === 'GET') {
      await ensureGalleryLikesSchema(db);
      const rows = await all(db, 'SELECT project_id, created_at FROM gallery_likes ORDER BY created_at DESC LIMIT 5000');
      return json({ likes: likeStats(rows, GALLERY_BY_ID) });
    }

    /* PROJECT GALLERY (staff uploads; writes need sales+) */
    if (parts[0] === 'gallery' && parts.length === 1 && method === 'GET') {
      const rows = await all(db, 'SELECT * FROM gallery ORDER BY created_at DESC');
      return json({ gallery: rows.map(publicGallery) });
    }
    if (parts[0] === 'gallery' && parts.length === 1 && method === 'POST') {
      if (!canWriteGallery) return json({ error: 'Your role can view data but cannot upload photos.' }, 403);
      const safe = safeGalleryName(request.headers.get('X-Filename'));
      if (!safe) return json({ error: 'Allowed types: png, jpg, webp.' }, 400);
      const declaredUpload = Number(request.headers.get('Content-Length'));
      if (Number.isFinite(declaredUpload) && declaredUpload > GALLERY_MAX_BYTES) {
        return json({ error: 'Photo must stay under ~900 KB so storage stays on the free tier forever.' }, 413);
      }
      const buf = await request.arrayBuffer();
      if (!buf || !buf.byteLength) return json({ error: 'Empty file.' }, 400);
      if (buf.byteLength > GALLERY_MAX_BYTES) {
        return json({ error: 'Photo must stay under ~900 KB so storage stays on the free tier forever.' }, 413);
      }
      let caption = '';
      try { caption = decodeURIComponent(request.headers.get('X-Caption') || ''); }
      catch (_) { caption = request.headers.get('X-Caption') || ''; }
      caption = caption.slice(0, 140);
      const cat = String(request.headers.get('X-Category') || 'site').toLowerCase();
      const category = GALLERY_CAT.has(cat) ? cat : 'site';
      const id = uid('gal');
      const now = nowISO();
      await run(
        db,
        'INSERT INTO gallery (id, store_key, file_name, mime, caption, category, size, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, '', safe.name, safe.type, caption, category, buf.byteLength, user.id, now
      );
      await run(db, 'INSERT INTO gallery_blobs (id, data) VALUES (?, ?)', id, buf);
      await logActivity(db, request, user, 'gallery.uploaded', 'gallery', id, caption || safe.name, 'Category: ' + category);
      await touchSyncState(db, 'gallery');
      return json({ gallery: publicGallery({ id, caption, category, size: buf.byteLength, created_at: now }) }, 201);
    }
    if (parts[0] === 'gallery' && parts[1] === 'file' && parts[2] && method === 'GET') {
      const row = await one(
        db,
        'SELECT g.mime AS mime, b.data AS data FROM gallery g JOIN gallery_blobs b ON b.id = g.id WHERE g.id = ?',
        parts[2]
      );
      if (!row || !row.data) return json({ error: 'Photo not found.' }, 404);
      return new Response(row.data, {
        headers: {
          'Content-Type': row.mime || 'application/octet-stream',
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff'
        }
      });
    }
    if (parts[0] === 'gallery' && parts[1] && parts.length === 2 && method === 'DELETE') {
      if (!canWriteGallery) return json({ error: 'Your role can view data but cannot delete photos.' }, 403);
      const row = await one(db, 'SELECT id, caption, file_name FROM gallery WHERE id = ?', parts[1]);
      if (!row) return json({ error: 'Photo not found.' }, 404);
      await run(db, 'DELETE FROM gallery_blobs WHERE id = ?', parts[1]);
      await run(db, 'DELETE FROM gallery WHERE id = ?', parts[1]);
      await logActivity(db, request, user, 'gallery.deleted', 'gallery', parts[1], row.caption || row.file_name || parts[1], '');
      await touchSyncState(db, 'gallery');
      return json({ ok: true });
    }

    if (parts[0] === 'dashboard' && parts[1] === 'summary' && method === 'GET') {
      const [mine, unreadRow, openTasks] = await Promise.all([
        all(db, 'SELECT ' + PROPOSAL_SUMMARY_COLS + ' FROM proposals WHERE ' + OWN_SCOPE, scope, user.id),
        one(db, 'SELECT COUNT(*) AS c FROM notifications WHERE ' + OWN_SCOPE + ' AND read_at IS NULL', scope, user.id),
        all(db, "SELECT due_at FROM tasks WHERE " + OWN_SCOPE + " AND status = 'open'", scope, user.id)
      ]);
      const counts = { total: mine.length, draft: 0, ready: 0, accepted: 0, sent: 0, won: 0, lost: 0, byStatus: {} };
      mine.forEach((p) => {
        const s = p.status || 'draft';
        counts.byStatus[s] = (counts.byStatus[s] || 0) + 1;
        if (s === 'draft') counts.draft++;
        if (s === 'ready') counts.ready++;
        if (s === 'accepted') { counts.accepted++; counts.won++; }
        if (s === 'rejected') counts.lost++;
        if (s === 'sent' || s === 'viewed' || s === 'negotiation') counts.sent++;
      });
      const overdue = openTasks.filter((t) => t.due_at && Date.parse(t.due_at) < Date.now()).length;
      counts.unreadNotifications = Number(unreadRow && unreadRow.c) || 0;
      counts.openTasks = openTasks.length;
      counts.overdueTasks = overdue;
      const recent = mine
        .slice()
        .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
        .slice(0, 8)
        .map(proposalSummary);
      return json({ counts, recent, role: user.role, roleLabel: roleDisplay(user) });
    }

    if (parts[0] === 'proposals' && parts.length === 1 && method === 'GET') {
      const [list, pricingAllowed] = await Promise.all([
        all(
          db,
          'SELECT ' + PROPOSAL_SUMMARY_COLS + ' FROM proposals WHERE ' + OWN_SCOPE + ' ORDER BY updated_at DESC',
          scope, user.id
        ),
        accessService.pricingAccess(accessStore, accessActor(user))
      ]);
      return json({ proposals: list.map((p) => proposalSummary(p, pricingAllowed)) });
    }

    if (parts[0] === 'proposals' && parts[1] === 'reference' && parts.length === 2 && method === 'POST') {
      if (!canWrite) return json({ error: 'Your role cannot issue proposal references.' }, 403);
      return json({ reference: await reserveCloudReference(db) });
    }

    if (parts[0] === 'proposals' && parts.length === 1 && method === 'POST') {
      if (!canWrite) return json({ error: 'Your role can view data but cannot create or edit proposals.' }, 403);
      const body = await readBody(request);
      const badStatus = proposalStatusError(body.status);
      if (badStatus) return json({ error: badStatus }, 400);
      const meta = metaFromBody(body, null);
      if (!String(meta.ref || '').trim()) meta.ref = await reserveCloudReference(db);
      meta.form = { ...meta.form, propRef: meta.ref };
      const row = {
        id: uid('prp'),
        owner_id: user.id,
        customer_id: body.customerId || null,
        ref: meta.ref,
        title: meta.title,
        status: body.status || 'draft',
        version_label: meta.version,
        prev_id: body.prevId || null,
        capacity: meta.capacity,
        customer_name: meta.customer,
        form_json: JSON.stringify(meta.form || {}),
        content_json: body.content != null ? JSON.stringify(body.content) : null,
        project_images_json: body.projectImages != null ? JSON.stringify(body.projectImages) : null,
        page_images_json: body.pageImages != null ? JSON.stringify(body.pageImages) : null,
        options_json: JSON.stringify(Array.isArray(body.options) ? body.options : []),
        local_id: body.localId || null,
        sent_at: body.sentAt || null,
        accepted_at: body.acceptedAt || null,
        revision: 1,
        created_at: nowISO(),
        updated_at: nowISO()
      };
      await run(
        db,
        `INSERT INTO proposals (
          id, owner_id, customer_id, ref, title, status, version_label, prev_id,
          capacity, customer_name, form_json, content_json, project_images_json,
          page_images_json, options_json, local_id, sent_at, accepted_at, revision,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        row.id, row.owner_id, row.customer_id, row.ref, row.title, row.status, row.version_label,
        row.prev_id, row.capacity, row.customer_name, row.form_json, row.content_json,
        row.project_images_json, row.page_images_json, row.options_json, row.local_id,
        row.sent_at, row.accepted_at, row.revision, row.created_at, row.updated_at
      );
      await logActivity(db, request, user, 'proposal.created', 'proposal', row.id, row.title || row.ref, row.ref || '');
      await touchSyncState(db, 'proposals');
      return json({ proposal: proposalFull(row) }, 201);
    }

    if (parts[0] === 'proposals' && parts[1] === 'drive-config' && parts.length === 2 && method === 'GET') {
      await ensureProposalsDriveTable(db);
      const cfg = await getProposalsDriveConfig(db, env);
      const sa = parseDriveServiceAccount(env);
      const cntRow = await one(db, 'SELECT COUNT(*) AS cnt FROM proposal_drive_files', ...(/** @type {any[]} */ ([])));
      return json({
        ok: true,
        folderId: cfg.folderId,
        folderUrl: cfg.folderUrl,
        autoSync: cfg.autoSync,
        relayConfigured: !!cfg.relayUrl,
        serviceAccountConfigured: !!sa,
        serviceAccountEmail: sa ? String(sa.client_email || '') : '',
        syncedCount: Number((cntRow && cntRow.cnt) || 0)
      });
    }

    if (parts[0] === 'proposals' && parts[1] === 'drive-config' && parts.length === 2 && method === 'POST') {
      if (!canWrite) return json({ error: 'Your role cannot change Google Drive folder settings.' }, 403);
      await ensureProposalsDriveTable(db);
      const body = await readBody(request);
      const saved = await saveProposalsDriveConfig(db, body || {}, user.id);
      await logActivity(db, request, user, 'proposals.drive_config', 'settings', 'proposals_drive', saved.folderId, saved.folderUrl);
      return json({
        ok: true,
        folderId: saved.folderId,
        folderUrl: saved.folderUrl,
        autoSync: saved.autoSync,
        relayConfigured: !!saved.relayUrl
      });
    }

    if (parts[0] === 'proposals' && parts[1] && parts[2] === 'drive-sync' && parts.length === 3 && method === 'POST') {
      if (!canWrite) return json({ error: 'Your role can view data but cannot sync proposals to Google Drive.' }, 403);
      const row = await one(db, 'SELECT * FROM proposals WHERE id = ? AND ' + OWN_SCOPE, parts[1], scope, user.id);
      if (!row) return json({ error: 'Proposal not found' }, 404);
      const upload = await readPdfUploadRequest(request);
      const result = await syncProposalPdfToGoogleDrive(db, env, row, upload.bytes, {
        requestedFileName: upload.requestedFileName,
        requestedDate: upload.requestedDate
      });
      if (result.synced) {
        await logActivity(db, request, user, 'proposal.drive_synced', 'proposal', row.id, result.fileName, proposalDriveActivityDetail(result.action || 'synced'));
      }
      return json(result, 200);
    }

    if (parts[0] === 'proposals' && parts[1] && parts.length === 2 && method === 'GET') {
      const row = await one(db, 'SELECT * FROM proposals WHERE id = ? AND ' + OWN_SCOPE, parts[1], scope, user.id);
      if (!row) return json({ error: 'Proposal not found' }, 404);
      return json({ proposal: proposalFull(row) });
    }

    if (parts[0] === 'proposals' && parts[1] && parts.length === 2 && method === 'PUT') {
      if (!canWrite) return json({ error: 'Your role can view data but cannot edit proposals.' }, 403);
      const row = await one(db, 'SELECT * FROM proposals WHERE id = ? AND ' + OWN_SCOPE, parts[1], scope, user.id);
      if (!row) return json({ error: 'Proposal not found' }, 404);
      const body = await readBody(request);
      const badUpdateStatus = proposalStatusError(body.status);
      if (badUpdateStatus) return json({ error: badUpdateStatus }, 400);
      /* Match the local-server optimistic concurrency contract. A stale Studio
         tab must not overwrite a newer save or a share-state status change. */
      if (body.baseRevision != null && body.baseRevision !== '') {
        const theirs = Number(body.baseRevision);
        const mine = proposalRevision(row);
        if (Number.isFinite(theirs) && theirs !== mine) {
          return json({
            error: 'This proposal was saved more recently in the cloud. Reload it, then save again so your edits are not overwritten.',
            code: 'CONFLICT',
            proposal: proposalFull(row)
          }, 409);
        }
      }
      const meta = metaFromBody(body, row);
      const status = body.status != null ? body.status : row.status;
      const customerId = body.customerId !== undefined ? body.customerId : row.customer_id;
      const localId = body.localId !== undefined ? body.localId : row.local_id;
      const updated = nowISO();
      const sentAt = body.sentAt !== undefined
        ? body.sentAt
        : (row.sent_at || (['sent', 'viewed', 'negotiation', 'accepted'].includes(status) ? updated : null));
      const acceptedAt = body.acceptedAt !== undefined
        ? body.acceptedAt
        : (row.accepted_at || (status === 'accepted' ? updated : null));
      const prevId = body.prevId !== undefined ? body.prevId : row.prev_id;
      const formJson = body.form !== undefined ? JSON.stringify(meta.form || {}) : row.form_json;
      const contentJson = body.content !== undefined
        ? (body.content == null ? null : JSON.stringify(body.content))
        : row.content_json;
      const projectImagesJson = body.projectImages !== undefined
        ? (body.projectImages == null ? null : JSON.stringify(body.projectImages))
        : row.project_images_json;
      const pageImagesJson = body.pageImages !== undefined
        ? (body.pageImages == null ? null : JSON.stringify(body.pageImages))
        : row.page_images_json;
      const optionsJson = body.options !== undefined
        ? JSON.stringify(Array.isArray(body.options) ? body.options : [])
        : row.options_json;
      const revision = proposalRevision(row) + 1;
      await run(
        db,
        `UPDATE proposals SET
          customer_id=?, ref=?, title=?, status=?, version_label=?, prev_id=?,
          capacity=?, customer_name=?, form_json=?, content_json=?, project_images_json=?,
          page_images_json=?, options_json=?, local_id=?, sent_at=?, accepted_at=?,
          revision=?, updated_at=?
         WHERE id=? AND ` + OWN_SCOPE,
        customerId, meta.ref, meta.title, status, meta.version, prevId,
        meta.capacity, meta.customer, formJson, contentJson, projectImagesJson,
        pageImagesJson, optionsJson, localId, sentAt, acceptedAt,
        revision, updated, row.id, scope, user.id
      );
      const next = await one(db, 'SELECT * FROM proposals WHERE id = ?', row.id);
      if (status !== row.status) {
        await logActivity(db, request, user, 'proposal.status_changed', 'proposal', row.id, meta.title || row.title || row.ref, (row.status || 'draft') + ' -> ' + status);
      }
      const prevForm = (() => { try { return JSON.parse(row.form_json || '{}') || {}; } catch (_) { return {}; } })();
      const nextForm = meta.form || {};
      const formChanged = body.form !== undefined && JSON.stringify(prevForm) !== JSON.stringify(nextForm);
      const contentChanged = (body.content !== undefined && contentJson !== row.content_json) ||
        (body.projectImages !== undefined && projectImagesJson !== row.project_images_json) ||
        (body.pageImages !== undefined && pageImagesJson !== row.page_images_json) ||
        (body.options !== undefined && optionsJson !== row.options_json);
      if (formChanged || contentChanged) {
        const labels = proposalChangedLabels(prevForm, nextForm);
        const detail = labels.length
          ? 'Changed: ' + labels.slice(0, 8).join(', ') + (labels.length > 8 ? ' +' + (labels.length - 8) + ' more' : '')
          : 'Quotation content or photos updated';
        await logActivity(db, request, user, 'proposal.updated', 'proposal', row.id, meta.title || row.title || row.ref, detail);
      }
      await syncProposalStatusToCrm(db, next, user);
      await touchSyncState(db, 'proposals');
      return json({ proposal: proposalFull(next) });
    }

    if (parts[0] === 'proposals' && parts[1] && parts.length === 2 && method === 'DELETE') {
      if (!canWrite) return json({ error: 'Your role can view data but cannot delete proposals.' }, 403);
      const gone = await one(db, 'SELECT id, title, ref FROM proposals WHERE id = ? AND ' + OWN_SCOPE, parts[1], scope, user.id);
      if (!gone) return json({ error: 'Proposal not found' }, 404);
      const r = await run(db, 'DELETE FROM proposals WHERE id = ? AND ' + OWN_SCOPE, parts[1], scope, user.id);
      if (!r.meta || r.meta.changes === 0) return json({ error: 'Proposal not found' }, 404);
      await logActivity(db, request, user, 'proposal.deleted', 'proposal', gone.id, gone.title || gone.ref || gone.id, gone.ref || '');
      await touchSyncState(db, 'proposals');
      return json({ ok: true });
    }

    if (parts[0] === 'proposals' && parts[1] && parts[2] === 'duplicate' && method === 'POST') {
      if (!canWrite) return json({ error: 'Your role can view data but cannot duplicate proposals.' }, 403);
      const row = await one(db, 'SELECT * FROM proposals WHERE id = ? AND ' + OWN_SCOPE, parts[1], scope, user.id);
      if (!row) return json({ error: 'Proposal not found' }, 404);
      let form = {};
      try { form = JSON.parse(row.form_json || '{}'); } catch (_) {}
      form = Object.assign({}, form);
      if (form.custName) form.custName = form.custName + ' (copy)';
      form.propRef = await reserveCloudReference(db);
      const copy = {
        id: uid('prp'),
        owner_id: user.id,
        customer_id: row.customer_id,
        ref: form.propRef,
        title: (form.custName || 'Untitled') + ' — ' + (form.capacity || row.capacity || '0') + ' kWp',
        status: 'draft',
        version_label: '1.0',
        prev_id: null,
        capacity: form.capacity || row.capacity || '',
        customer_name: form.custName || row.customer_name || '',
        form_json: JSON.stringify(form),
        content_json: row.content_json,
        project_images_json: row.project_images_json,
        page_images_json: row.page_images_json,
        options_json: row.options_json,
        local_id: null,
        sent_at: null,
        accepted_at: null,
        revision: 1,
        created_at: nowISO(),
        updated_at: nowISO()
      };
      await run(
        db,
        `INSERT INTO proposals (
          id, owner_id, customer_id, ref, title, status, version_label, prev_id,
          capacity, customer_name, form_json, content_json, project_images_json,
          page_images_json, options_json, local_id, sent_at, accepted_at, revision,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        copy.id, copy.owner_id, copy.customer_id, copy.ref, copy.title, copy.status,
        copy.version_label, copy.prev_id, copy.capacity, copy.customer_name, copy.form_json,
        copy.content_json, copy.project_images_json, copy.page_images_json, copy.options_json,
        copy.local_id, copy.sent_at, copy.accepted_at, copy.revision, copy.created_at, copy.updated_at
      );
      await logActivity(db, request, user, 'proposal.duplicated', 'proposal', copy.id, copy.title || copy.ref, 'From ' + (row.ref || row.id));
      await touchSyncState(db, 'proposals');
      return json({ proposal: proposalFull(copy) }, 201);
    }

    if (parts[0] === 'proposals' && parts[1] && parts[2] === 'publish' && method === 'POST') {
      if (!canExportShare) return json({ error: 'Your role can view data but cannot publish proposals.' }, 403);
      const row = await one(db, 'SELECT * FROM proposals WHERE id = ? AND ' + OWN_SCOPE, parts[1], scope, user.id);
      if (!row) return json({ error: 'Proposal not found' }, 404);
      const body = await readBody(request);
      const snapshot = customerSnapshotFromProposal(row);
      const snapshotJson = JSON.stringify(snapshot);
      const version = {
        id: uid('ver'),
        proposal_id: row.id,
        owner_id: user.id,
        version_label: body.versionLabel || row.version_label || '1.0',
        snapshot_json: snapshotJson,
        snapshot_sha256: sha256Hex(snapshotJson),
        pdf_sha256: body.pdfSha256 || null,
        pdf_path: null,
        note: String(body.note || '').slice(0, 500),
        created_at: nowISO()
      };
      await run(
        db,
        `INSERT INTO proposal_versions (
          id, proposal_id, owner_id, version_label, snapshot_json, snapshot_sha256,
          pdf_sha256, pdf_path, note, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        version.id, version.proposal_id, version.owner_id, version.version_label,
        version.snapshot_json, version.snapshot_sha256, version.pdf_sha256,
        version.pdf_path, version.note, version.created_at
      );
      const pubFormat = normalizeLinkFormat(body.proposalFormat || body.format, body.label);
      const raw = newAccessTokenRaw(row, pubFormat);
      const tok = {
        id: uid('tok'),
        token_hash: hashToken(raw),
        version_id: version.id,
        proposal_id: row.id,
        owner_id: user.id,
        label: formatLinkLabel(body.label, pubFormat, 'Customer link'),
        expires_at: parseExpiryDays(body),
        revoked_at: null,
        created_at: nowISO(),
        first_opened_at: null,
        last_opened_at: null,
        open_count: 0
      };
      await run(
        db,
        `INSERT INTO access_tokens (
          id, token_hash, version_id, proposal_id, owner_id, label, expires_at,
          revoked_at, created_at, first_opened_at, last_opened_at, open_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, 0)`,
        tok.id, tok.token_hash, tok.version_id, tok.proposal_id, tok.owner_id,
        tok.label, tok.expires_at, tok.created_at
      );
      if (row.status === 'draft' || row.status === 'internal_review') {
        await run(
          db,
          "UPDATE proposals SET status = 'ready', updated_at = ?, revision = COALESCE(revision, 1) + 1 WHERE id = ?",
          nowISO(), row.id
        );
        const readyRow = await one(db, 'SELECT * FROM proposals WHERE id = ?', row.id);
        if (readyRow) await syncProposalStatusToCrm(db, readyRow, user);
      }
      await recordEvent(db, {
        token_id: tok.id,
        version_id: version.id,
        proposal_id: row.id,
        owner_id: user.id,
        event_type: 'published',
        meta: { version: version.version_label }
      });
      const origin = publicAppOrigin(env, url);
      const portalUrl = origin + '/portal.html?t=' + encodeURIComponent(raw);
      await logActivity(db, request, user, 'proposal.published', 'proposal', row.id, row.title || row.ref, 'v' + version.version_label);
      await touchSyncState(db, 'proposals');
      return json({
        version: publicVersion(version),
        access: publicToken(tok, raw),
        portalUrl,
        rawToken: raw
      }, 201);
    }

    if (parts[0] === 'proposals' && parts[1] && parts[2] === 'versions' && method === 'GET') {
      const row = await one(db, 'SELECT id FROM proposals WHERE id = ? AND ' + OWN_SCOPE, parts[1], scope, user.id);
      if (!row) return json({ error: 'Proposal not found' }, 404);
      const list = await all(
        db,
        'SELECT * FROM proposal_versions WHERE proposal_id = ? AND ' + OWN_SCOPE + ' ORDER BY created_at DESC',
        parts[1], scope, user.id
      );
      return json({ versions: list.map(publicVersion) });
    }

    if (parts[0] === 'proposals' && parts[1] && parts[2] === 'links' && method === 'GET') {
      const row = await one(db, 'SELECT id FROM proposals WHERE id = ? AND ' + OWN_SCOPE, parts[1], scope, user.id);
      if (!row) return json({ error: 'Proposal not found' }, 404);
      const list = await all(
        db,
        'SELECT * FROM access_tokens WHERE proposal_id = ? AND ' + OWN_SCOPE + ' ORDER BY created_at DESC',
        parts[1], scope, user.id
      );
      return json({ links: list.map((t) => publicToken(t)) });
    }

    if (parts[0] === 'proposals' && parts[1] && parts[2] === 'links' && method === 'POST') {
      if (!canExportShare) return json({ error: 'Your role can view data but cannot create customer links.' }, 403);
      const row = await one(db, 'SELECT * FROM proposals WHERE id = ? AND ' + OWN_SCOPE, parts[1], scope, user.id);
      if (!row) return json({ error: 'Proposal not found' }, 404);
      const body = await readBody(request);
      let version = null;
      if (body.versionId) {
        version = await one(
          db,
          'SELECT * FROM proposal_versions WHERE id = ? AND proposal_id = ? AND ' + OWN_SCOPE,
          body.versionId, row.id, scope, user.id
        );
      } else {
        version = await one(
          db,
          'SELECT * FROM proposal_versions WHERE proposal_id = ? AND ' + OWN_SCOPE + ' ORDER BY created_at DESC LIMIT 1',
          row.id, scope, user.id
        );
      }
      if (!version) return json({ error: 'Publish a version before creating a customer link.' }, 400);
      const linkFormat = normalizeLinkFormat(body.proposalFormat || body.format, body.label);
      const raw = newAccessTokenRaw(row, linkFormat);
      const tok = {
        id: uid('tok'),
        token_hash: hashToken(raw),
        version_id: version.id,
        proposal_id: row.id,
        owner_id: user.id,
        label: formatLinkLabel(body.label, linkFormat, ''),
        expires_at: parseExpiryDays(body),
        revoked_at: null,
        created_at: nowISO(),
        first_opened_at: null,
        last_opened_at: null,
        open_count: 0
      };
      await run(
        db,
        `INSERT INTO access_tokens (
          id, token_hash, version_id, proposal_id, owner_id, label, expires_at,
          revoked_at, created_at, first_opened_at, last_opened_at, open_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, 0)`,
        tok.id, tok.token_hash, tok.version_id, tok.proposal_id, tok.owner_id,
        tok.label, tok.expires_at, tok.created_at
      );
      const origin = publicAppOrigin(env, url);
      const portalUrl = origin + '/portal.html?t=' + encodeURIComponent(raw);
      await logActivity(db, request, user, 'link.created', 'proposal', row.id, row.title || row.ref, tok.label || 'Customer link');
      await touchSyncState(db, 'proposals');
      return json({ link: publicToken(tok, raw), portalUrl, rawToken: raw }, 201);
    }

    if (parts[0] === 'links' && parts[1] && parts[2] === 'revoke' && method === 'POST') {
      if (!canExportShare) return json({ error: 'Your role can view data but cannot revoke links.' }, 403);
      const tok = await one(db, 'SELECT * FROM access_tokens WHERE id = ? AND ' + OWN_SCOPE, parts[1], scope, user.id);
      if (!tok) return json({ error: 'Link not found' }, 404);
      await run(db, 'UPDATE access_tokens SET revoked_at = ? WHERE id = ?', nowISO(), tok.id);
      await logActivity(db, request, user, 'link.revoked', 'link', tok.id, tok.label || tok.proposal_id, '');
      await touchSyncState(db, 'proposals');
      return json({ ok: true });
    }

    if (parts[0] === 'proposals' && parts[1] && parts[2] === 'events' && method === 'GET') {
      const row = await one(db, 'SELECT id FROM proposals WHERE id = ? AND ' + OWN_SCOPE, parts[1], scope, user.id);
      if (!row) return json({ error: 'Proposal not found' }, 404);
      const list = await all(
        db,
        'SELECT * FROM portal_events WHERE proposal_id = ? AND ' + OWN_SCOPE + ' ORDER BY created_at DESC LIMIT 200',
        parts[1], scope, user.id
      );
      return json({
        events: list.map((e) => ({
          id: e.id,
          type: e.event_type,
          createdAt: e.created_at,
          meta: (() => { try { return JSON.parse(e.meta_json || '{}'); } catch (_) { return {}; } })()
        }))
      });
    }

    if (parts[0] === 'proposals' && parts[1] && parts[2] === 'send-preview' && method === 'GET') {
      const row = await one(db, 'SELECT * FROM proposals WHERE id = ? AND ' + OWN_SCOPE, parts[1], scope, user.id);
      if (!row) return json({ error: 'Proposal not found' }, 404);
      let form = {};
      try { form = JSON.parse(row.form_json || '{}'); } catch (_) {}
      const versions = await all(
        db,
        'SELECT * FROM proposal_versions WHERE proposal_id = ? AND ' + OWN_SCOPE + ' ORDER BY created_at DESC',
        row.id, scope, user.id
      );
      const links = await all(
        db,
        'SELECT * FROM access_tokens WHERE proposal_id = ? AND ' + OWN_SCOPE,
        row.id, scope, user.id
      );
      const active = links.filter(tokenIsActive);
      return json({
        proposal: proposalSummary(row),
        hasPublishedVersion: !!versions[0],
        latestVersion: versions[0] ? publicVersion(versions[0]) : null,
        hasActiveLink: active.length > 0,
        needsNewLinkForUrl: true,
        defaultRecipientName: row.customer_name || form.custName || '',
        defaultWhatsApp: form.custPhone || form.customerPhone || '',
        defaultEmail: form.custEmail || form.customerEmail || '',
        companyWhatsApp: form.companyPhone || '',
        channels: Object.keys(SEND_CHANNELS).map((id) => ({
          id,
          label: SEND_CHANNELS[id].label,
          provider: SEND_CHANNELS[id].provider,
          recordsAs: 'draft',
          deliveryVerified: false
        })),
        honestyNote: 'Preparing a message does not mark it shared. A WhatsApp, email or copy action records only that you started sharing; delivery is unconfirmed.'
      });
    }

    if (parts[0] === 'proposals' && parts[1] && parts[2] === 'sends' && method === 'GET') {
      const row = await one(db, 'SELECT id FROM proposals WHERE id = ? AND ' + OWN_SCOPE, parts[1], scope, user.id);
      if (!row) return json({ error: 'Proposal not found' }, 404);
      const list = await all(
        db,
        'SELECT * FROM sends WHERE proposal_id = ? AND ' + OWN_SCOPE + ' ORDER BY created_at DESC',
        parts[1], scope, user.id
      );
      return json({ sends: list.map(publicSend) });
    }

    if (parts[0] === 'sends' && parts.length === 1 && method === 'GET') {
      const list = await all(
        db,
        'SELECT * FROM sends WHERE ' + OWN_SCOPE + ' ORDER BY created_at DESC LIMIT 100',
        scope, user.id
      );
      return json({ sends: list.map(publicSend) });
    }

    if (parts[0] === 'proposals' && parts[1] && parts[2] === 'sends' && method === 'POST') {
      if (!canExportShare) return json({ error: 'Your role can view data but cannot prepare sends.' }, 403);
      const row = await one(db, 'SELECT * FROM proposals WHERE id = ? AND ' + OWN_SCOPE, parts[1], scope, user.id);
      if (!row) return json({ error: 'Proposal not found' }, 404);
      const body = await readBody(request);
      const channel = String(body.channel || 'whatsapp_manual');
      if (!SEND_CHANNELS[channel]) return json({ error: 'Unsupported send channel' }, 400);
      const recipientTo = String(body.recipientTo || '').trim().slice(0, 200);
      const recipientName = String(body.recipientName || row.customer_name || '').trim().slice(0, 200);
      const waDigits = channel === 'whatsapp_manual' ? digitsForWhatsApp(recipientTo) : '';
      if (channel === 'whatsapp_manual' && !waDigits) {
        return json({ error: 'Enter a valid WhatsApp mobile number with country code (for example +91 98765 43210).' }, 400);
      }
      if (channel === 'email_manual' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientTo)) {
        return json({ error: 'Enter a valid email address.' }, 400);
      }

      let version = null;
      if (body.versionId) {
        version = await one(
          db,
          'SELECT * FROM proposal_versions WHERE id = ? AND proposal_id = ? AND ' + OWN_SCOPE,
          body.versionId, row.id, scope, user.id
        );
      } else {
        version = await one(
          db,
          'SELECT * FROM proposal_versions WHERE proposal_id = ? AND ' + OWN_SCOPE + ' ORDER BY created_at DESC LIMIT 1',
          row.id, scope, user.id
        );
      }
      if (!version || body.publishFirst) {
        const snapshot = customerSnapshotFromProposal(row);
        const snapshotJson = JSON.stringify(snapshot);
        version = {
          id: uid('ver'),
          proposal_id: row.id,
          owner_id: user.id,
          version_label: snapshot.versionLabel || row.version_label || '1.0',
          snapshot_json: snapshotJson,
          snapshot_sha256: sha256Hex(snapshotJson),
          pdf_sha256: null,
          pdf_path: null,
          note: String(body.note || 'Published for customer send').slice(0, 500),
          created_at: nowISO()
        };
        await run(
          db,
          `INSERT INTO proposal_versions (
            id, proposal_id, owner_id, version_label, snapshot_json, snapshot_sha256,
            pdf_sha256, pdf_path, note, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          version.id, version.proposal_id, version.owner_id, version.version_label,
          version.snapshot_json, version.snapshot_sha256, version.pdf_sha256,
          version.pdf_path, version.note, version.created_at
        );
        await recordEvent(db, {
          version_id: version.id,
          proposal_id: row.id,
          owner_id: user.id,
          event_type: 'version_published',
          meta: { snapshotSha256: version.snapshot_sha256, via: 'send' }
        });
      }

      const sendFormat = normalizeLinkFormat(body.proposalFormat || body.format, body.linkLabel);
      let rawToken = '';
      let tokenRow = null;
      if (body.existingTokenId && body.existingPortalUrl) {
        const candidateRaw = extractPortalRawToken(body.existingPortalUrl);
        if (candidateRaw) {
          const existingTok = await one(
            db,
            'SELECT * FROM access_tokens WHERE id = ? AND proposal_id = ? AND ' + OWN_SCOPE,
            String(body.existingTokenId), row.id, scope, user.id
          );
          if (existingTok && tokenIsActive(existingTok) && existingTok.token_hash === hashToken(candidateRaw)) {
            tokenRow = existingTok;
            rawToken = candidateRaw;
            const tokVer = await one(db, 'SELECT * FROM proposal_versions WHERE id = ?', existingTok.version_id);
            if (tokVer) version = tokVer;
          }
        }
      }
      if (!tokenRow) {
        rawToken = newAccessTokenRaw(row, sendFormat);
        tokenRow = {
          id: uid('tok'),
          token_hash: hashToken(rawToken),
          version_id: version.id,
          proposal_id: row.id,
          owner_id: user.id,
          label: formatLinkLabel(body.linkLabel, sendFormat, 'Send link'),
          expires_at: parseExpiryDays(body),
          revoked_at: null,
          created_at: nowISO(),
          first_opened_at: null,
          last_opened_at: null,
          open_count: 0
        };
        await run(
          db,
          `INSERT INTO access_tokens (
            id, token_hash, version_id, proposal_id, owner_id, label, expires_at,
            revoked_at, created_at, first_opened_at, last_opened_at, open_count
          ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, 0)`,
          tokenRow.id, tokenRow.token_hash, tokenRow.version_id, tokenRow.proposal_id,
          tokenRow.owner_id, tokenRow.label, tokenRow.expires_at, tokenRow.created_at
        );
      }

      const portalUrl = publicAppOrigin(env, url) + '/portal.html?t=' + encodeURIComponent(rawToken);
      const messageBody = messageWithPortalLink(body.messageBody || body.message, row, portalUrl);
      const sendRow = {
        id: uid('snd'),
        proposal_id: row.id,
        version_id: version.id,
        token_id: tokenRow.id,
        owner_id: user.id,
        channel,
        state: 'draft',
        recipient_name: recipientName,
        recipient_to: recipientTo,
        message_body: messageBody,
        portal_url: portalUrl,
        provider: 'manual',
        provider_message_id: null,
        note: String(body.note || '').slice(0, 500),
        created_at: nowISO(),
        updated_at: nowISO(),
        share_clicked_at: null,
        submitted_at: null,
        delivered_at: null
      };
      await run(
        db,
        `INSERT INTO sends (
          id, proposal_id, version_id, token_id, owner_id, channel, state,
          recipient_name, recipient_to, message_body, portal_url, provider,
          provider_message_id, note, created_at, updated_at, share_clicked_at,
          submitted_at, delivered_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, NULL)`,
        sendRow.id, sendRow.proposal_id, sendRow.version_id, sendRow.token_id, sendRow.owner_id,
        sendRow.channel, sendRow.state, sendRow.recipient_name, sendRow.recipient_to,
        sendRow.message_body, sendRow.portal_url, sendRow.provider, sendRow.note,
        sendRow.created_at, sendRow.updated_at, sendRow.share_clicked_at
      );
      await recordEvent(db, {
        token_id: tokenRow.id,
        version_id: version.id,
        proposal_id: row.id,
        owner_id: user.id,
        event_type: 'send_drafted',
        meta: { channel, sendId: sendRow.id }
      });
      await logActivity(db, request, user, 'send.prepared', 'proposal', row.id, row.title || row.ref, channel);
      await touchSyncState(db, 'proposals');
      const wa = channel === 'whatsapp_manual'
        ? 'https://wa.me/' + waDigits + '?text=' + encodeURIComponent(messageBody)
        : null;
      const mailto = channel === 'email_manual'
        ? 'mailto:' + encodeURIComponent(recipientTo) +
          '?subject=' + encodeURIComponent(
            (row.ref ? row.ref + ' — ' : '') + 'Your solar proposal'
          ) +
          '&body=' + encodeURIComponent(messageBody)
        : null;
      const launch = {
        whatsappUrl: wa,
        mailtoUrl: mailto,
        copyText: channel === 'copy_link' ? portalUrl : messageBody,
        portalUrl,
        honesty: 'The share action is not started yet. Launching WhatsApp/email or copying the message records only that action, not delivery.'
      };
      return json({
        send: publicSend(sendRow),
        access: publicToken(tokenRow, rawToken),
        version: publicVersion(version),
        launch
      }, 201);
    }

    if (parts[0] === 'sends' && parts[1] && parts[2] === 'state' && method === 'POST') {
      if (!canExportShare) return json({ error: 'Your role can view data but cannot update sends.' }, 403);
      const sendRow = await one(db, 'SELECT * FROM sends WHERE id = ? AND ' + OWN_SCOPE, parts[1], scope, user.id);
      if (!sendRow) return json({ error: 'Send record not found' }, 404);
      const body = await readBody(request);
      const state = String(body.state || '');
      /* Manual channels cannot claim provider delivery. A send remains a draft
         until the user actually launches a channel or copies the message. */
      if (sendRow.provider === 'manual' && (state === 'delivered' || state === 'submitted_to_provider')) {
        return json({
          error: 'Manual channels cannot be marked delivered. That state is reserved for provider-confirmed webhooks (not enabled yet).',
          code: 'DELIVERY_NOT_AVAILABLE'
        }, 400);
      }
      if (sendRow.provider === 'manual' && !['draft', 'share_clicked', 'cancelled', 'failed'].includes(state)) {
        return json({ error: 'Unsupported state for this send' }, 400);
      }
      if (sendRow.provider !== 'manual' && !SEND_STATES[state]) {
        return json({ error: 'Unknown state' }, 400);
      }
      const updatedAt = nowISO();
      const shareClickedAt = state === 'share_clicked'
        ? (sendRow.share_clicked_at || updatedAt) : (sendRow.share_clicked_at || null);
      const submittedAt = state === 'submitted_to_provider'
        ? (sendRow.submitted_at || updatedAt) : (sendRow.submitted_at || null);
      const deliveredAt = state === 'delivered'
        ? (sendRow.delivered_at || updatedAt) : (sendRow.delivered_at || null);
      await run(
        db,
        `UPDATE sends SET state=?, note=COALESCE(?, note), updated_at=?,
          share_clicked_at=?, submitted_at=?, delivered_at=? WHERE id=?`,
        state,
        body.note != null ? String(body.note).slice(0, 500) : null,
        updatedAt, shareClickedAt, submittedAt, deliveredAt, sendRow.id
      );
      if (state === 'share_clicked' && !sendRow.share_clicked_at) {
        const proposal = await one(
          db,
          'SELECT * FROM proposals WHERE id = ? AND ' + OWN_SCOPE,
          sendRow.proposal_id, scope, user.id
        );
        if (proposal && ['draft', 'ready', 'internal_review'].includes(proposal.status)) {
          await run(
            db,
            "UPDATE proposals SET status='sent', sent_at=COALESCE(sent_at, ?), updated_at=?, revision=COALESCE(revision, 1)+1 WHERE id=?",
            updatedAt, updatedAt, proposal.id
          );
          const sentProp = await one(db, 'SELECT * FROM proposals WHERE id = ?', proposal.id);
          if (sentProp) await syncProposalStatusToCrm(db, sentProp, user);
        }
      }
      await recordEvent(db, {
        token_id: sendRow.token_id,
        version_id: sendRow.version_id,
        proposal_id: sendRow.proposal_id,
        owner_id: user.id,
        event_type: 'send_state_' + state,
        meta: { sendId: sendRow.id, channel: sendRow.channel }
      });
      const next = await one(db, 'SELECT * FROM sends WHERE id = ?', sendRow.id);
      await logActivity(db, request, user, 'send.updated', 'send', sendRow.id, sendRow.recipient_name || sendRow.channel, sendRow.channel + ': ' + state);
      await touchSyncState(db, 'proposals');
      return json({ send: publicSend(next) });
    }

    if (parts[0] === 'notifications' && parts.length === 1 && method === 'GET') {
      const unreadOnly = url.searchParams.get('unread') === '1';
      let list;
      if (unreadOnly) {
        list = await all(
          db,
          'SELECT * FROM notifications WHERE ' + OWN_SCOPE + ' AND read_at IS NULL ORDER BY created_at DESC LIMIT 100',
          scope, user.id
        );
      } else {
        list = await all(
          db,
          'SELECT * FROM notifications WHERE ' + OWN_SCOPE + ' ORDER BY created_at DESC LIMIT 100',
          scope, user.id
        );
      }
      const unreadRow = await one(
        db,
        'SELECT COUNT(*) AS c FROM notifications WHERE ' + OWN_SCOPE + ' AND read_at IS NULL',
        scope, user.id
      );
      const accessNotes=await accessService.accessNotifications(accessStore,accessActor(user));
      return json({
        notifications: [...accessNotes,...list.map(publicNotification)],
        unread: (Number(unreadRow && unreadRow.c)||0)+accessNotes.length
      });
    }

    if (parts[0] === 'notifications' && parts[1] === 'read-all' && method === 'POST') {
      await run(
        db,
        'UPDATE notifications SET read_at = ? WHERE ' + OWN_SCOPE + ' AND read_at IS NULL',
        nowISO(), scope, user.id
      );
      await touchSyncState(db, 'notifications');
      return json({ ok: true });
    }

    if (parts[0] === 'notifications' && parts[1] && parts[2] === 'read' && method === 'POST') {
      await run(
        db,
        'UPDATE notifications SET read_at = ? WHERE id = ? AND ' + OWN_SCOPE,
        nowISO(), parts[1], scope, user.id
      );
      await touchSyncState(db, 'notifications');
      return json({ ok: true });
    }

    if (parts[0] === 'activity' && parts.length === 1 && method === 'GET' && !(new URL(request.url).searchParams.has('limit') || new URL(request.url).searchParams.has('before'))) {
      const list = await all(
        db,
        `SELECT e.*, p.title AS proposal_title, p.customer_name AS proposal_customer, p.ref AS proposal_ref
         FROM portal_events e
         LEFT JOIN proposals p ON p.id = e.proposal_id
         WHERE ` + OWN_SCOPE_EVENT + `
         ORDER BY e.created_at DESC LIMIT 100`,
        scope, user.id
      );
      const events = list.map((e) => ({
        id: e.id,
        type: e.event_type,
        proposalId: e.proposal_id,
        proposalTitle: e.proposal_title || e.proposal_customer || e.proposal_ref || '',
        createdAt: e.created_at,
        meta: (() => { try { return JSON.parse(e.meta_json || '{}'); } catch (_) { return {}; } })()
      }));
      return json({ events, activity: events });
    }

    /* ---------- Tasks Manager ----------
       Who may do what is decided in platform/task-core.mjs (shared with the
       local server). Visibility: your own tasks (created by you or assigned to
       you); everyone's with Tasks: View team / Tasks: Manage / All Quotes. */
    if (parts[0] === 'tasks') {
      await ensureTasksSchema(db);
    }
    const taskCap = parts[0] === 'tasks' ? taskCore.taskCapabilities(userPerms, permissionRole(user, env)) : null;
    const taskCtx = async () => ({
      user: { id: user.id, name: user.name || user.email || '' },
      cap: taskCap,
      people: await loadTaskPeople(db),
      settings: await loadTaskSettings(db),
      uid,
      now: nowISO()
    });
    const loadVisibleTask = async (id) => {
      const row = await one(db, 'SELECT * FROM tasks WHERE id = ?', id);
      if (!row) return null;
      return taskCore.taskRowRights(row, user.id, taskCap).see ? row : null;
    };
    const taskAccessPayload = (settings) => ({
      use: taskCap.writer && (taskCap.use || taskCap.manage),
      create: taskCap.writer && (taskCap.create || taskCap.manage),
      assign: taskCap.writer && (taskCap.assign || taskCap.manage),
      viewTeam: taskCap.teamView,
      manage: taskCap.writer && taskCap.manage,
      del: taskCap.writer && taskCap.del,
      settings: canPower || permissionRole(user, env) === 'owner' || permissionRole(user, env) === 'admin',
      managementCheck: !!(settings && settings.managementCheck)
    });

    if (parts[0] === 'tasks' && parts[1] === 'settings' && parts.length === 2) {
      const settings = await loadTaskSettings(db);
      if (method === 'GET') return json({ settings });
      if (method === 'PUT') {
        const role = permissionRole(user, env);
        if (!(canPower || role === 'owner' || role === 'admin')) return json({ error: 'Only Owner or Admin can change task settings.' }, 403);
        const body = await readBody(request);
        const next = taskCore.normalizeTaskSettings(Object.assign({}, settings, { managementCheck: body.managementCheck === true }));
        await ensureAppSettings(db);
        await run(db, `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, taskCore.TASK_SETTINGS_KEY, JSON.stringify(next), nowISO());
        await logActivity(db, request, user, 'task.settings', 'task', '', 'Task settings', 'Management check ' + (next.managementCheck ? 'on' : 'off'));
        await touchSyncState(db, 'tasks');
        return json({ settings: next });
      }
    }

    if (parts[0] === 'tasks' && parts.length === 1 && method === 'GET') {
      const status = url.searchParams.get('status');
      const wantDeleted = url.searchParams.get('deleted') === '1';
      const where = [];
      const binds = [];
      if (!taskCap.teamView) {
        where.push('(owner_id = ? OR assignee_id = ?)');
        binds.push(user.id, user.id);
      }
      where.push(wantDeleted ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL');
      if (status) { where.push('status = ?'); binds.push(status); }
      const rows = await all(db, 'SELECT * FROM tasks WHERE ' + where.join(' AND ') + ' ORDER BY due_at IS NULL, due_at ASC, created_at DESC', ...binds);
      const [people, settings] = await Promise.all([loadTaskPeople(db), loadTaskSettings(db)]);
      const visible = wantDeleted ? rows.filter((r) => taskCore.taskRowRights(r, user.id, taskCap).del) : rows;
      return json({
        tasks: visible.map((r) => taskCore.publicTaskFor(r, people, user.id, taskCap)),
        people: [...people.values()].filter((p) => !p.disabled).map((p) => ({ id: p.id, name: p.name, department: p.department })),
        access: taskAccessPayload(settings)
      });
    }

    if (parts[0] === 'tasks' && parts.length === 1 && method === 'POST') {
      const body = await readBody(request);
      const ctxT = await taskCtx();
      const made = taskCore.buildTaskCreate(body, ctxT);
      if (made.error) return json({ error: made.error }, made.status);
      if (body.proposalId) {
        const linked = await one(db, 'SELECT id FROM proposals WHERE id = ? AND ' + OWN_SCOPE, body.proposalId, scope, user.id);
        if (!linked) return json({ error: 'Proposal not found for this task' }, 404);
        made.row.proposal_id = body.proposalId;
      }
      await insertTaskRow(db, made.row);
      await insertTaskEvents(db, made.events);
      const assignee = made.row.assignee_id !== user.id ? ' · for ' + ((ctxT.people.get(made.row.assignee_id) || {}).name || 'team member') : '';
      await logActivity(db, request, user, 'task.created', 'task', made.row.id, made.row.title, (made.row.due_at ? 'Due ' + made.row.due_at.slice(0, 10) : '') + assignee);
      await touchSyncState(db, 'tasks');
      return json({ task: taskCore.publicTaskFor(made.row, ctxT.people, user.id, taskCap) }, 201);
    }

    if (parts[0] === 'tasks' && parts[1] && parts[2] === 'history' && parts.length === 3 && method === 'GET') {
      const row = await loadVisibleTask(parts[1]);
      if (!row) return json({ error: 'Task not found' }, 404);
      const events = await all(db, 'SELECT * FROM task_events WHERE task_id = ? ORDER BY at ASC, id ASC', row.id);
      const people = await loadTaskPeople(db);
      return json({
        task: taskCore.publicTaskFor(row, people, user.id, taskCap),
        events: events.map(taskCore.publicTaskEvent),
        stageDurations: taskCore.taskStageDurations(row, events)
      });
    }

    if (parts[0] === 'tasks' && parts[1] && parts[2] === 'comments' && parts.length === 3 && method === 'POST') {
      const row = await loadVisibleTask(parts[1]);
      if (!row) return json({ error: 'Task not found' }, 404);
      const body = await readBody(request);
      const ctxT = await taskCtx();
      const out = taskCore.buildTaskComment(row, body, ctxT);
      if (out.error) return json({ error: out.error }, out.status);
      await insertTaskEvents(db, out.events);
      await run(db, 'UPDATE tasks SET updated_at = ? WHERE id = ?', ctxT.now, row.id);
      await touchSyncState(db, 'tasks');
      return json({ event: taskCore.publicTaskEvent(out.events[0]) }, 201);
    }

    if (parts[0] === 'tasks' && parts[1] && parts[2] === 'restore' && parts.length === 3 && method === 'POST') {
      const row = await loadVisibleTask(parts[1]);
      if (!row) return json({ error: 'Task not found' }, 404);
      const ctxT = await taskCtx();
      const out = taskCore.buildTaskRestore(row, ctxT);
      if (out.error) return json({ error: out.error }, out.status);
      await saveTaskRow(db, out.next);
      await insertTaskEvents(db, out.events);
      await logActivity(db, request, user, 'task.restored', 'task', row.id, row.title || row.id, '');
      await touchSyncState(db, 'tasks');
      return json({ task: taskCore.publicTaskFor(out.next, ctxT.people, user.id, taskCap) });
    }

    if (parts[0] === 'tasks' && parts[1] && parts.length === 2 && method === 'PUT') {
      const task = await loadVisibleTask(parts[1]);
      if (!task) return json({ error: 'Task not found' }, 404);
      const body = await readBody(request);
      const ctxT = await taskCtx();
      const out = taskCore.buildTaskUpdate(task, body, ctxT);
      if (out.error) return json({ error: out.error }, out.status);
      if (body.proposalId !== undefined) {
        let proposalId = body.proposalId == null ? '' : String(body.proposalId).trim();
        const existingProposalId = task.proposal_id == null ? '' : String(task.proposal_id);
        if (proposalId !== existingProposalId) {
          if (!out.rights.edit) return json({ error: 'Only the person who created this task (or Management) can change its details.' }, 403);
          if (proposalId) {
            /* Keep an existing link when that proposal is no longer visible; new links must be in scope. */
            const linked = await one(db, 'SELECT id FROM proposals WHERE id = ? AND ' + OWN_SCOPE, proposalId, scope, user.id);
            if (!linked) return json({ error: 'Proposal not found for this task' }, 404);
          }
          out.next.proposal_id = proposalId || null;
          out.next.updated_at = ctxT.now;
          out.events.push({ id: uid('tev'), task_id: task.id, at: ctxT.now, actor_id: user.id, actor_name: ctxT.user.name, kind: 'edited', from_value: '', to_value: '', detail: proposalId ? 'Linked a quotation' : 'Removed the quotation link' });
        }
      }
      await saveTaskRow(db, out.next);
      await insertTaskEvents(db, out.events);
      if (out.statusChanged || taskCore.taskStageOf(task) !== taskCore.taskStageOf(out.next)) {
        await logActivity(db, request, user, 'task.updated', 'task', task.id, out.next.title, (task.status || 'open') + ' -> ' + out.next.status + (out.next.stage ? ' (' + (taskCore.TASK_STAGE_LABELS[out.next.stage] || out.next.stage) + ')' : ''));
      }
      await touchSyncState(db, 'tasks');
      return json({ task: taskCore.publicTaskFor(out.next, ctxT.people, user.id, taskCap) });
    }

    if (parts[0] === 'tasks' && parts[1] && parts.length === 2 && method === 'DELETE') {
      const gone = await loadVisibleTask(parts[1]);
      if (!gone) return json({ error: 'Task not found' }, 404);
      const ctxT = await taskCtx();
      const out = taskCore.buildTaskDelete(gone, ctxT);
      if (out.error) return json({ error: out.error }, out.status);
      await saveTaskRow(db, out.next);
      await insertTaskEvents(db, out.events);
      await logActivity(db, request, user, 'task.deleted', 'task', gone.id, gone.title || gone.id, '');
      await touchSyncState(db, 'tasks');
      return json({ ok: true });
    }

    if (parts[0] === 'reports' && parts[1] === 'summary' && method === 'GET') {
      const [mine, mySends, myEvents, published, tokens, openTasks, pricingAllowed] = await Promise.all([
        all(db, 'SELECT status, capacity, form_json FROM proposals WHERE ' + OWN_SCOPE, scope, user.id),
        all(db, 'SELECT state, share_clicked_at FROM sends WHERE ' + OWN_SCOPE, scope, user.id),
        all(db, 'SELECT event_type FROM portal_events WHERE ' + OWN_SCOPE, scope, user.id),
        one(db, 'SELECT COUNT(*) AS c FROM proposal_versions WHERE ' + OWN_SCOPE, scope, user.id),
        all(db, 'SELECT revoked_at, expires_at FROM access_tokens WHERE ' + OWN_SCOPE, scope, user.id),
        all(db, "SELECT due_at FROM tasks WHERE " + OWN_SCOPE + " AND status = 'open'", scope, user.id),
        canViewAnalytics ? accessService.pricingAccess(accessStore, accessActor(user)) : Promise.resolve(false)
      ]);
      const byStatus = {};
      let quotedKnown = 0, quotedSum = 0, quotedMissing = 0;
      mine.forEach((p) => {
        const s = p.status || 'draft';
        byStatus[s] = (byStatus[s] || 0) + 1;
        const v = proposalQuotedValue(p);
        if (v != null) { quotedKnown += 1; quotedSum += v; }
        else quotedMissing += 1;
      });
      const opens = myEvents.filter((e) => e.event_type === 'link_opened').length;
      const prefetches = myEvents.filter((e) => e.event_type === 'suspected_prefetch').length;
      const surveys = myEvents.filter((e) => e.event_type === 'survey_requested').length;
      const pdfs = myEvents.filter((e) => e.event_type === 'pdf_download_requested').length;
      const shareClicks = mySends.filter((s) => s.state === 'share_clicked' || s.share_clicked_at).length;
      const activeLinks = tokens.filter(tokenIsActive).length;
      const overdueTasks = openTasks.filter((t) => t.due_at && Date.parse(t.due_at) < Date.now()).length;
      return json({
        generatedAt: nowISO(),
        role: user.role,
        proposals: {
          total: mine.length,
          byStatus,
          accepted: byStatus.accepted || 0,
          rejected: byStatus.rejected || 0,
          sentOrOut: (byStatus.sent || 0) + (byStatus.viewed || 0) + (byStatus.negotiation || 0)
        },
        value: pricingAllowed ? {
          currency: 'INR',
          quotedSum,
          proposalsWithValue: quotedKnown,
          proposalsMissingValue: quotedMissing,
          note: 'Quoted value uses explicit investment fields when present, otherwise capacity × rate when both exist. Missing values are counted separately — never invented.'
        } : null,
        pricingRestricted: !pricingAllowed,
        engagement: {
          versionsPublished: Number(published && published.c) || 0,
          activeCustomerLinks: activeLinks,
          shareClicksRecorded: shareClicks,
          linkOpens: opens,
          suspectedPrefetches: prefetches,
          pdfDownloadRequests: pdfs,
          surveyRequests: surveys,
          note: 'Opens and survey requests come from the customer portal. Share clicks are manual send starts, not provider delivery.'
        },
        followUps: { openTasks: openTasks.length, overdueTasks },
        honesty: [
          'No provider-confirmed email/WhatsApp delivery counts are included.',
          'Prefetch / link-unfurl bots are listed separately from human opens.',
          'Accepted / rejected statuses are staff-marked unless a future verified workflow is added.'
        ]
      });
    }

    if (parts[0] === 'team' && parts[1] === 'members' && method === 'GET') {
      /* Every signed-in member may READ the team panel; only an owner or the
         designated admin may change anything (POST /api/team/role keeps its own
         gate) and only they receive contact detail. `canManageTeam` tells the
         front end which of the two to render. */
      /* Last sign-in & activity combine users.last_seen / last_login_at with
         session timestamps so 30-day "Keep me signed in" sessions and logged-out
         accounts report accurate timestamps, while never-logged-in accounts stay null. */
      await ensureUsersSchema(db);
      await ensureSessionsSchema(db);
      let members;
      try {
        members = await all(
          db,
          `SELECT u.*,
             (SELECT MIN(s.created_at) FROM sessions s WHERE s.user_id = u.id) AS first_session_at,
             (SELECT MAX(s.created_at) FROM sessions s WHERE s.user_id = u.id) AS last_login,
             (SELECT MAX(NULLIF(s.last_seen, '')) FROM sessions s WHERE s.user_id = u.id) AS last_session_seen
           FROM users u ORDER BY u.created_at ASC`
        );
      } catch (_) {
        members = await all(
          db,
          `SELECT u.*, (SELECT MAX(s.created_at) FROM sessions s WHERE s.user_id = u.id) AS last_login
           FROM users u ORDER BY u.created_at ASC`
        );
      }
      /* Kudos: one aggregate for the panel and one set for the caller, rather
         than a query per row. Both are wrapped because 007 may not have been
         applied yet — the panel must still open, with empty hearts. */
      let likeCount = new Map();
      let mine = new Set();
      try {
        const likeRows = await all(db, 'SELECT target_id, COUNT(*) AS n FROM member_likes GROUP BY target_id');
        likeCount = new Map(likeRows.map((r) => [r.target_id, Number(r.n) || 0]));
        const mineRows = await all(db, 'SELECT target_id FROM member_likes WHERE liker_id = ?', user.id);
        mine = new Set(mineRows.map((r) => r.target_id));
      } catch (e) {
        likeCount = new Map();
        mine = new Set();
      }
      const kudos = (u) => ({ likes: likeCount.get(u.id) || 0, likedByMe: mine.has(u.id) });
      let pendingRequestsCount = 0;
      if (canAdmin) {
        try {
          await ensureAccessRequestsSchema(db);
          const pr = await one(db, "SELECT COUNT(*) AS n FROM access_requests WHERE status = 'pending'");
          pendingRequestsCount = Number((pr && pr.n) || 0);
        } catch (_) {}
      }
      return json({
        /* S2: only the actor's own row carries an elevation field. Sign-in
           times ride the caller's manage flag for everyone ELSE's row, while
           the caller's own row keeps them unconditionally — an account may
           always read when it itself last signed in. */
        members: members.map((u) => (u.id === user.id
          ? selfMemberPayload(u, env, u.last_login, Object.assign({ arsRules }, kudos(u)))
          : memberPayload(u, env, u.last_login, Object.assign({ contact: true, signin: canAdmin, arsRules }, kudos(u))))),
        canManageTeam: canAdmin,
        canManagePower: canPower,
        pendingRequestsCount,
        departments: DEPARTMENTS,
        roles: [
          { id: 'admin', label: 'Admin', canWrite: true, canManageTeam: true },
          { id: 'manager', label: 'Manager', canWrite: true, canManageTeam: false },
          { id: 'sales', label: 'Editor', canWrite: true, canManageTeam: false },
          { id: 'viewer', label: 'Viewer', canWrite: false, canManageTeam: false },
          /* A custom entry is editor-level write access plus whatever title the
             member typed. Titles are unrestricted — the power badge above is
             the truth, so no blocklist is needed or wanted. */
          { id: 'custom', label: 'Custom title', canWrite: true, canManageTeam: false, acceptsTitle: true }
        ],
        ars: {
          version: arsRules.version || 1,
          permissions: ARS_PERMISSIONS_META,
          extraPermissions: ARS_EXTRA_META,
          customControls: arsRules.customControls || [],
          customDepts: arsRules.customDepts || [],
          customRoles: arsRules.customRoles || [],
          roleDefaults: ARS_ROLE_DEFAULTS,
          deptDefaults: ARS_DEPT_DEFAULTS,
          rules: arsRules
        }
      });
    }

    if (parts[0] === 'team' && parts[1] === 'ars' && parts.length === 2 && method === 'GET') {
      if (!canManageTeam(user, env, arsRules)) return json({ error: 'Only admin or owner can view ARS access rules.' }, 403);
      const members = await all(db, 'SELECT * FROM users ORDER BY created_at ASC');
      return json({
        departments: DEPARTMENTS,
        permissions: ARS_PERMISSIONS_META,
        extraPermissions: ARS_EXTRA_META,
        customControls: arsRules.customControls || [],
        customDepts: arsRules.customDepts || [],
        customRoles: arsRules.customRoles || [],
        version: arsRules.version || 1,
        roleDefaults: ARS_ROLE_DEFAULTS,
        deptDefaults: ARS_DEPT_DEFAULTS,
        rules: arsRules,
        members: members.map((u) => memberPayload(u, env, u.created_at, { contact: true, signin: false, arsRules }))
      });
    }

    if (parts[0] === 'team' && parts[1] === 'ars' && parts.length === 2 && method === 'PUT') {
      if (!canManageTeam(user, env, arsRules)) return json({ error: 'Only admin or owner can update ARS access rules.' }, 403);
      const body = await readBody(request);
      if (body.expectedVersion != null && Number(body.expectedVersion) !== Number(arsRules.version || 1)) {
        return json({
          error: 'Access rules were modified elsewhere. Refreshing latest version.',
          code: 'ARS_VERSION_CONFLICT',
          version: arsRules.version || 1
        }, 409);
      }
      const nextRules = normalizeArsRules(body.rules || body);
      if (!canPower) {
        if (JSON.stringify(nextRules.customControls) !== JSON.stringify(arsRules.customControls || []) ||
            JSON.stringify(nextRules.customRoles) !== JSON.stringify(arsRules.customRoles || [])) {
          return json({ error: 'Only full Admin or Owner can modify workspace controls or custom roles.' }, 403);
        }
        for (const [dKey, dMap] of Object.entries(nextRules.departments || {})) {
          const prevVal = (arsRules.departments && arsRules.departments[dKey] && arsRules.departments[dKey].teamAccess);
          if (dMap.teamAccess !== prevVal) return json({ error: 'Only full Admin or Owner can change Team & Power delegation.' }, 403);
        }
        for (const [uKey, uMap] of Object.entries(nextRules.individuals || {})) {
          const prevVal = (arsRules.individuals && arsRules.individuals[uKey] && arsRules.individuals[uKey].teamAccess);
          if (uMap.teamAccess !== prevVal) return json({ error: 'Only full Admin or Owner can change Team & Power delegation.' }, 403);
        }
      }
      const savedRules = await saveArsRules(db, nextRules);
      await logActivity(db, request, user, 'ars.rules_saved', 'team', '', 'ARS Rules', 'Version ' + savedRules.version);
      await touchSyncState(db, 'team');
      return json({ ok: true, rules: savedRules, version: savedRules.version });
    }

    if (parts[0] === 'team' && parts[1] === 'ars' && parts[2] === 'controls' && method === 'POST') {
      if (!canPower) return json({ error: 'Only full Admin or Owner can manage custom access controls.' }, 403);
      const body = await readBody(request);
      const nextRules = normalizeArsRules(arsRules);
      const removeKey = body.removeKey
        ? String(body.removeKey).trim()
        : (body.action === 'remove' && body.key ? String(body.key).trim() : '');
      if (removeKey) {
        nextRules.customControls = nextRules.customControls.filter((c) => c.key !== removeKey);
        for (const r of Object.values(nextRules.roles || {})) delete r[removeKey];
        for (const d of Object.values(nextRules.departments)) delete d[removeKey];
        for (const i of Object.values(nextRules.individuals)) delete i[removeKey];
      } else {
        const label = String(body.label || '').trim().slice(0, 48);
        if (!label) return json({ error: 'Control name is required.' }, 400);
        const key = String(body.key || label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')).slice(0, 40);
        if (!key || key.length < 2) return json({ error: 'Enter a valid control name.' }, 400);
        if ([...ARS_PERMISSION_KEYS, ...ARS_SYSTEM_EXTRA_KEYS, 'amcWrite'].includes(key) ||
            nextRules.customControls.some((c) => c.key === key)) {
          return json({ error: 'An access control with that key already exists.' }, 409);
        }
        if (nextRules.customControls.length >= ARS_CUSTOM_CONTROL_MAX) {
          return json({ error: 'Maximum of ' + ARS_CUSTOM_CONTROL_MAX + ' custom controls reached.' }, 400);
        }
        const rawSurface = String(body.surface || 'dashboard').trim().toLowerCase();
        const surface = ARS_CUSTOM_SURFACES.has(rawSurface) ? rawSurface : 'dashboard';
        const rawGate = String(body.gate || 'custom').trim();
        const gate = ARS_CUSTOM_GATES.has(rawGate) ? rawGate : 'custom';
        nextRules.customControls.push({
          key,
          label,
          description: String(body.description || '').trim().slice(0, 140),
          surface,
          gate,
          defaultEnabled: body.defaultEnabled === true
        });
      }
      const savedRules = await saveArsRules(db, nextRules);
      await logActivity(db, request, user, removeKey ? 'ars.control_removed' : 'ars.control_added', 'team', '', removeKey || String(body.label || ''), '');
      await touchSyncState(db, 'team');
      return json({ ok: true, customControls: savedRules.customControls, rules: savedRules });
    }

    if (parts[0] === 'team' && parts[1] === 'ars' && parts[2] === 'departments' && method === 'POST') {
      if (!canManageTeam(user, env, arsRules)) return json({ error: 'Only admin or owner can manage custom departments.' }, 403);
      const body = await readBody(request);
      const nextRules = normalizeArsRules(arsRules);
      const removeName = body.removeName
        ? departmentValue(body.removeName)
        : (body.action === 'remove' && body.name ? departmentValue(body.name) : '');
      if (removeName) {
        nextRules.customDepts = nextRules.customDepts.filter((d) => d.name.toLowerCase() !== removeName.toLowerCase());
        delete nextRules.departments[removeName];
      } else {
        const name = departmentValue(body.name || body.label);
        if (!name) return json({ error: 'Department name is required.' }, 400);
        if (DEPARTMENTS.some((d) => d.toLowerCase() === name.toLowerCase()) ||
            nextRules.customDepts.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
          return json({ error: 'Department already exists.' }, 409);
        }
        nextRules.customDepts.push({ name, label: name });
        if (body.permissions && typeof body.permissions === 'object') {
          const clean = cleanArsRuleMap(body.permissions, nextRules.customControls);
          if (Object.keys(clean).length) nextRules.departments[name] = clean;
        }
      }
      const savedRules = await saveArsRules(db, nextRules);
      await logActivity(db, request, user, removeName ? 'ars.dept_removed' : 'ars.dept_added', 'department', removeName || String(body.name || ''), removeName || String(body.name || ''), '');
      await touchSyncState(db, 'team');
      return json({ ok: true, customDepts: savedRules.customDepts, rules: savedRules });
    }

    if (parts[0] === 'team' && parts[1] === 'ars' && parts[2] === 'roles' && method === 'POST') {
      if (!canPower) return json({ error: 'Only full Admin or Owner can manage custom roles.' }, 403);
      const body = await readBody(request);
      const nextRules = normalizeArsRules(arsRules);
      const removeId = body.removeId
        ? String(body.removeId).trim()
        : (body.action === 'remove' && (body.id || body.name) ? normalizeArsRoleKey(body.id || body.name) : '');
      if (removeId) {
        nextRules.customRoles = nextRules.customRoles.filter((r) => r.id !== removeId);
        if (nextRules.roles) delete nextRules.roles[removeId];
      } else {
        const label = String(body.label || body.name || '').trim().replace(/\s+/g, ' ').slice(0, 48);
        if (!label) return json({ error: 'Role name is required.' }, 400);
        const id = String(body.id || label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')).slice(0, 40);
        if (!id || ['admin', 'owner', 'manager', 'sales', 'editor', 'production', 'site_engineer', 'viewer', 'custom'].includes(id) ||
            nextRules.customRoles.some((r) => r.id === id)) {
          return json({ error: 'Role already exists.' }, 409);
        }
        const baseRole = ['manager', 'sales', 'site_engineer', 'viewer'].includes(String(body.baseRole || '').toLowerCase())
          ? String(body.baseRole).toLowerCase()
          : 'sales';
        const cleanPerms = body.permissions && typeof body.permissions === 'object'
          ? cleanArsRuleMap(body.permissions, nextRules.customControls)
          : {};
        const roleObj = { id, label, baseRole, description: String(body.description || '').trim().slice(0, 140) };
        if (Object.keys(cleanPerms).length) {
          roleObj.permissions = cleanPerms;
          nextRules.roles[id] = Object.assign({}, cleanPerms);
        }
        nextRules.customRoles.push(roleObj);
      }
      const savedRules = await saveArsRules(db, nextRules);
      await logActivity(db, request, user, removeId ? 'ars.role_removed' : 'ars.role_added', 'team', removeId || '', removeId || String(body.label || body.name || ''), '');
      await touchSyncState(db, 'team');
      return json({ ok: true, customRoles: savedRules.customRoles, rules: savedRules });
    }

    if (parts[0] === 'team' && parts[1] === 'ars' && parts[2] === 'role' && method === 'PUT') {
      if (!canManageTeam(user, env, arsRules)) return json({ error: 'Only admin or owner can update role ARS rules.' }, 403);
      const body = await readBody(request);
      if (body.expectedVersion != null && Number(body.expectedVersion) !== Number(arsRules.version || 1)) {
        return json({ error: 'Access rules were updated elsewhere. Refreshing latest version.', code: 'ARS_VERSION_CONFLICT', version: arsRules.version || 1 }, 409);
      }
      const roleKey = normalizeArsRoleKey(body.roleId || body.role);
      if (!roleKey || roleKey === 'admin' || roleKey === 'owner') {
        return json({ error: 'Select a valid configurable role.' }, 400);
      }
      const nextRules = normalizeArsRules(arsRules);
      if (body.reset === true || body.permissions === null) {
        if (!canPower && nextRules.roles[roleKey] && typeof nextRules.roles[roleKey].teamAccess === 'boolean') {
          return json({ error: 'Only full Admin or Owner can clear Team & Power delegation.' }, 403);
        }
        delete nextRules.roles[roleKey];
        const cr = nextRules.customRoles.find((x) => x.id === roleKey);
        if (cr) delete cr.permissions;
      } else {
        const clean = cleanArsRuleMap(body.permissions, nextRules.customControls);
        const prevTeamAccess = nextRules.roles[roleKey] && nextRules.roles[roleKey].teamAccess;
        if (!canPower && typeof clean.teamAccess === 'boolean' && clean.teamAccess !== prevTeamAccess) {
          return json({ error: 'Only full Admin or Owner can change Team & Power delegation.' }, 403);
        }
        if (Object.keys(clean).length) {
          nextRules.roles[roleKey] = clean;
          const cr = nextRules.customRoles.find((x) => x.id === roleKey);
          if (cr) cr.permissions = Object.assign({}, clean);
        } else {
          delete nextRules.roles[roleKey];
        }
      }
      const savedRules = await saveArsRules(db, nextRules);
      await logActivity(db, request, user, 'ars.role_updated', 'role', roleKey, roleKey, JSON.stringify(savedRules.roles[roleKey] || {}));
      await touchSyncState(db, 'team');
      return json({ ok: true, roleId: roleKey, rules: savedRules, version: savedRules.version });
    }

    if (parts[0] === 'team' && parts[1] === 'ars' && parts[2] === 'department' && method === 'PUT') {
      if (!canManageTeam(user, env, arsRules)) return json({ error: 'Only admin or owner can update department ARS rules.' }, 403);
      const body = await readBody(request);
      if (body.expectedVersion != null && Number(body.expectedVersion) !== Number(arsRules.version || 1)) {
        return json({ error: 'Access rules were updated elsewhere. Refreshing latest version.', code: 'ARS_VERSION_CONFLICT', version: arsRules.version || 1 }, 409);
      }
      const dept = departmentValue(body.department);
      if (!dept) return json({ error: 'Department is required.' }, 400);
      const nextRules = normalizeArsRules(arsRules);
      if (body.reset === true || body.permissions === null) {
        if (!canPower && nextRules.departments[dept] && typeof nextRules.departments[dept].teamAccess === 'boolean') {
          return json({ error: 'Only full Admin or Owner can clear Team & Power delegation.' }, 403);
        }
        delete nextRules.departments[dept];
      } else {
        const clean = cleanArsRuleMap(body.permissions, nextRules.customControls);
        const prevTeamAccess = nextRules.departments[dept] && nextRules.departments[dept].teamAccess;
        if (!canPower && typeof clean.teamAccess === 'boolean' && clean.teamAccess !== prevTeamAccess) {
          return json({ error: 'Only full Admin or Owner can change Team & Power delegation.' }, 403);
        }
        if (Object.keys(clean).length) nextRules.departments[dept] = clean;
        else delete nextRules.departments[dept];
      }
      const savedRules = await saveArsRules(db, nextRules);
      await logActivity(db, request, user, 'ars.department_updated', 'department', dept, dept, JSON.stringify(savedRules.departments[dept] || {}));
      await touchSyncState(db, 'team');
      return json({ ok: true, department: dept, rules: savedRules });
    }

    if (parts[0] === 'team' && parts[1] === 'ars' && parts[2] === 'individual' && method === 'PUT') {
      if (!canManageTeam(user, env, arsRules)) return json({ error: 'Only admin or owner can update individual ARS rules.' }, 403);
      const body = await readBody(request);
      if (body.expectedVersion != null && Number(body.expectedVersion) !== Number(arsRules.version || 1)) {
        return json({ error: 'Access rules were updated elsewhere. Refreshing latest version.', code: 'ARS_VERSION_CONFLICT', version: arsRules.version || 1 }, 409);
      }
      const targetId = String(body.userId || '');
      const target = await one(db, 'SELECT * FROM users WHERE id = ?', targetId);
      if (!target) return json({ error: 'User not found' }, 404);
      if (isAdminEmail(target, env) || ['admin', 'owner'].includes(String(target.role || '').toLowerCase())) {
        return json({ error: 'Admin and Owner accounts always retain full ARS access.' }, 400);
      }
      const nextRules = normalizeArsRules(arsRules);
      const targetClean = Object.assign({}, target, { full_access: 0 });
      if (body.reset === true || body.permissions === null) {
        if (!canPower && nextRules.individuals[target.id] && typeof nextRules.individuals[target.id].teamAccess === 'boolean') {
          return json({ error: 'Only full Admin or Owner can clear Team & Power delegation.' }, 403);
        }
        delete nextRules.individuals[target.id];
      } else {
        const diff = diffIndividualArsRules(targetClean, body.permissions, nextRules, env);
        const prevTeamAccess = nextRules.individuals[target.id] && nextRules.individuals[target.id].teamAccess;
        if (!canPower && typeof diff.teamAccess === 'boolean' && diff.teamAccess !== prevTeamAccess) {
          return json({ error: 'Only full Admin or Owner can change Team & Power delegation.' }, 403);
        }
        if (Object.keys(diff).length) nextRules.individuals[target.id] = diff;
        else delete nextRules.individuals[target.id];
      }
      const savedRules = await saveArsRules(db, nextRules);
      const resolvedAfter = resolveArsPermissions(targetClean, savedRules, env);
      const nextFullAccess = resolvedAfter.effective.allProposals ? 1 : 0;
      if (Number(target.full_access || 0) !== nextFullAccess) {
        await run(db, 'UPDATE users SET full_access = ?, updated_at = ? WHERE id = ?', nextFullAccess, nowISO(), target.id);
        target.full_access = nextFullAccess;
      }
      if (resolvedAfter.effective.login === false) {
        await revokeUserSessions(db, target.id);
      }
      await logActivity(db, request, user, 'ars.individual_updated', 'user', target.id, target.name,
        body.reset ? 'Reset to inherited' : JSON.stringify(savedRules.individuals[target.id] || {}));
      await touchSyncState(db, 'team');
      const outMember = (target.id === user.id)
        ? selfMemberPayload(target, env, undefined, { arsRules: savedRules })
        : memberPayload(target, env, undefined, { contact: true, signin: true, arsRules: savedRules });
      return json({ ok: true, member: outMember, rules: savedRules });
    }

    if (parts[0] === 'team' && parts[1] === 'role-auth-status' && method === 'GET') {
      if (!canManageTeam(user, env)) return json({ error: 'Only admin or owner can view role lock status.' }, 403);
      return json(await getRoleAuthStatus(db, user));
    }

    if (parts[0] === 'team' && parts[1] === 'role-auth-password' && method === 'GET') {
      if (!isAdminEmail(user, env)) return json({ error: 'Only system Admin can view the role guard password.' }, 403);
      await ensureAppSettings(db);
      const row = await one(db, 'SELECT value FROM app_settings WHERE key = ?', 'role_elevate_pw_admin_view');
      if (row && row.value) {
        return json({ ok: true, password: String(row.value), source: 'settings' }, 200, { 'Cache-Control': 'no-store' });
      }
      if (env && env.ROLE_ELEVATE_PASSWORD) {
        return json({ ok: true, password: String(env.ROLE_ELEVATE_PASSWORD), source: 'env' }, 200, { 'Cache-Control': 'no-store' });
      }
      return json({
        ok: true,
        password: null,
        source: 'default-hash',
        message: 'Initial default guard password is active (hashed). Run setRoleGuardPassword("newPassword") to store a retrievable password.'
      }, 200, { 'Cache-Control': 'no-store' });
    }

    if (parts[0] === 'team' && parts[1] === 'role-auth-password' && method === 'POST') {
      if (!canManageTeam(user, env)) return json({ error: 'Only admin or owner can change the role authorization password.' }, 403);
      const body = await readBody(request);
      const status = await getRoleAuthStatus(db, user);
      if (status.locked) {
        const mins = Math.max(1, Math.ceil(status.retryAfter / 60));
        return json({
          error: 'Too many failed password attempts. Assigning Owner/Admin is locked for ' + mins + ' minute(s).',
          code: 'ROLE_AUTH_LOCKED',
          locked: true,
          attemptsRemaining: 0,
          retryAfter: status.retryAfter
        }, 423);
      }
      const hasCurrent = typeof body.currentPassword === 'string' && body.currentPassword.length > 0;
      if (!isAdminEmail(user, env) || hasCurrent) {
        const auth = await verifyRoleElevatePassword(db, request, user, body.currentPassword, env);
        if (!auth.ok) return json(auth.body, auth.status);
      }
      const nextPw = typeof body.newPassword === 'string' ? body.newPassword : '';
      if (nextPw.trim().length < 6 || nextPw.length > 128) {
        return json({ error: 'New role password must be 6–128 characters.' }, 400);
      }
      await ensureAppSettings(db);
      const nextHash = hashPassword(nextPw);
      const stamp = nowISO();
      await run(
        db,
        `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        'role_elevate_pw_hash', nextHash, stamp
      );
      await run(
        db,
        `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        'role_elevate_pw_admin_view', nextPw, stamp
      );
      await run(db, 'DELETE FROM auth_throttles WHERE scope = ?', roleAuthScope(user));
      await logActivity(db, request, user, 'role.auth_password_changed', 'user', user.id, user.name,
        'Role authorization password changed');
      return json({ ok: true, message: 'Role guard password updated.' });
    }

    if (parts[0] === 'team' && parts[1] === 'role' && method === 'POST') {
      /* Admin or owner can change roles. Admin role itself cannot be changed
         by anyone — it's permanent for the ADMIN_EMAIL account. */
      if (!canManageTeam(user, env)) return json({ error: 'Only admin or owner can change roles.' }, 403);

      const body = await readBody(request);
      const targetId = String(body.userId || '');
      const wanted = String(body.role || '').trim().toLowerCase();
      const rawTitle = (body.roleCustom != null && body.roleCustom !== '')
        ? String(body.roleCustom)
        : (body.title != null && body.title !== '') ? String(body.title) : null;

      const target = await one(db, 'SELECT * FROM users WHERE id = ?', targetId);
      if (!target) return json({ error: 'User not found' }, 404);

      /* System Admin account (ADMIN_EMAIL) cannot be demoted, but the Admin may
         update or clear their own display title (`roleCustom`). */
      if (isAdminEmail(target, env)) {
        if (wanted !== 'admin' || target.id !== user.id) {
          return json({ error: 'Admin role is permanent and cannot be changed.' }, 403);
        }
        const adminTitle = rawTitle ? rawTitle.trim().slice(0, 60) : null;
        await run(
          db,
          'UPDATE users SET role = ?, role_custom = ?, full_access = 1, updated_at = ? WHERE id = ?',
          'admin', adminTitle, nowISO(), target.id
        );
        target.role = 'admin';
        target.role_custom = adminTitle;
        target.full_access = 1;
        await logActivity(db, request, user, 'member.role_changed', 'user', target.id, target.name,
          adminTitle ? 'Display title set to ' + adminTitle : 'Display title cleared');
        await touchSyncState(db, 'team');
        return json({ member: selfMemberPayload(target, env, undefined, { arsRules }) });
      }

      /* Non-system Admin rows can only be modified by an Admin (not a lower Owner). */
      if (String(target.role || '').toLowerCase() === 'admin' && permissionRole(user, env) !== 'admin') {
        return json({ error: 'Only an Admin can change another Admin account.' }, 403);
      }

      /* Parse the role. */
      const wKey = wanted.replace(/\s+/g, '_').replace(/^customrole:/i, '');
      const matchedCustomRole = (arsRules && Array.isArray(arsRules.customRoles))
        ? arsRules.customRoles.find((cr) => cr.id === wKey)
        : null;
      let newRole = 'sales', roleCustom = null;
      if (wKey === 'admin') newRole = 'admin';
      else if (wKey === 'owner') newRole = 'owner';
      else if (wKey === 'manager') newRole = 'manager';
      else if (wKey === 'sales' || wKey === 'editor') newRole = 'sales';
      else if (wKey === 'production') newRole = 'production';
      else if (wKey === 'site_engineer') newRole = 'site_engineer';
      else if (wKey === 'viewer') newRole = 'viewer';
      else if (matchedCustomRole) {
        newRole = 'custom';
        roleCustom = matchedCustomRole.label;
      }
      else if (wKey === 'custom' && rawTitle) {
        const customNorm = rawTitle.trim().toLowerCase().replace(/\s+/g, '_');
        if (customNorm === 'admin' || customNorm === 'owner') {
          newRole = customNorm;
          roleCustom = null;
        } else {
          const t = parseRoleTitle(rawTitle);
          if (t.error) return json({ error: t.error }, 400);
          newRole = 'custom';
          roleCustom = t.roleCustom;
        }
      }
      else if (rawTitle) {
        newRole = ['admin','owner','manager','sales','production','site_engineer','viewer'].includes(wKey) ? wKey : 'sales';
        roleCustom = rawTitle.trim().slice(0, 60);
      }

      /* Assigning Admin or Owner always requires verifying the role authorization password
         (max 3 failed attempts before 15-min lock), even for Admin/Owner. */
      const customKey = (roleCustom || rawTitle || '').trim().toLowerCase().replace(/\s+/g, '_');
      if (newRole === 'owner' || newRole === 'admin' || customKey === 'owner' || customKey === 'admin') {
        const auth = await verifyRoleElevatePassword(db, request, user, body.confirmPassword, env);
        if (!auth.ok) return json(auth.body, auth.status);
      }

      /* Admin and Owner always receive full_access = 1 automatically; other
         roles clear leftover full_access = 0 so demotions never keep stale reach. */
      const nextFullAccess = (newRole === 'admin' || newRole === 'owner') ? 1 : 0;
      await run(
        db,
        'UPDATE users SET role = ?, role_custom = ?, full_access = ?, updated_at = ? WHERE id = ?',
        newRole, roleCustom, nextFullAccess, nowISO(), target.id
      );
      target.role = newRole;
      target.role_custom = roleCustom;
      target.full_access = nextFullAccess;
      let latestRules = arsRules;
      if (latestRules && latestRules.individuals && latestRules.individuals[target.id] && typeof latestRules.individuals[target.id].allProposals === 'boolean') {
        const cleanedRules = normalizeArsRules(latestRules);
        delete cleanedRules.individuals[target.id].allProposals;
        if (!Object.keys(cleanedRules.individuals[target.id]).length) delete cleanedRules.individuals[target.id];
        latestRules = await saveArsRules(db, cleanedRules);
      }
      await logActivity(db, request, user, 'member.role_changed', 'user', target.id, target.name,
        'Role changed to ' + roleDisplay(target));
      await touchSyncState(db, 'team');
      const outMember = (target.id === user.id)
        ? selfMemberPayload(target, env, undefined, { arsRules: latestRules })
        : memberPayload(target, env, undefined, { signin: true, arsRules: latestRules });
      return json({ member: outMember });
    }

    /* Department assignment. Team admins/owners can set it; the value is an
       organisation label and never changes a role or permission. Empty clears
       it. The typed name is accepted, so a workspace is not limited to the
       seeded list. */
    if (parts[0] === 'team' && parts[1] === 'department' && method === 'POST') {
      if (!canManageTeam(user, env, arsRules)) return json({ error: 'Only admin or owner can change departments.' }, 403);
      const body = await readBody(request);
      const targetId = String(body.userId || '');
      const target = await one(db, 'SELECT * FROM users WHERE id = ?', targetId);
      if (!target) return json({ error: 'User not found' }, 404);
      const department = departmentValue(body.department);
      await run(db, 'UPDATE users SET department = ?, updated_at = ? WHERE id = ?',
        department, nowISO(), target.id);
      target.department = department;
      await logActivity(db, request, user, 'member.department_changed', 'user', target.id, target.name,
        department ? 'Department set to ' + department : 'Department cleared');
      await touchSyncState(db, 'team');
      const latestRules = await loadArsRules(db);
      const outMember = (target.id === user.id)
        ? selfMemberPayload(target, env, undefined, { arsRules: latestRules })
        : memberPayload(target, env, undefined, { signin: true, arsRules: latestRules });
      return json({ member: outMember });
    }

    /* Toggle full_access for a team member — admin/owner/delegated team manager.
       full_access=1 grants proposal visibility (seesAll) only; team & role
       management stays admin/owner only. */
    if (parts[0] === 'team' && parts[1] === 'access' && method === 'POST') {
      if (!canManageTeam(user, env, arsRules)) {
        return json({ error: 'Only admin or owner can change access levels.' }, 403);
      }
      const body = await readBody(request);
      const targetId = String(body.userId || '');
      const target = await one(db, 'SELECT * FROM users WHERE id = ?', targetId);
      if (!target) return json({ error: 'User not found' }, 404);
      if (isAdminEmail(target, env)) {
        return json({ error: 'Admin always has full access.' }, 400);
      }
      if (!body.fullAccess && ['admin', 'owner'].includes(String(target.role || '').toLowerCase())) {
        return json({ error: 'Admin and Owner always have full access.' }, 400);
      }
      const newVal = body.fullAccess ? 1 : 0;
      await run(db, 'UPDATE users SET full_access = ?, updated_at = ? WHERE id = ?',
        newVal, nowISO(), target.id);
      target.full_access = newVal;
      const nextRules = normalizeArsRules(arsRules);
      const targetClean = Object.assign({}, target, { full_access: 0 });
      const inheritedAll = resolveArsPermissions(targetClean, nextRules, env).inherited.allProposals;
      if ((newVal === 1) !== inheritedAll) {
        nextRules.individuals[target.id] = Object.assign({}, nextRules.individuals[target.id] || {}, { allProposals: newVal === 1 });
      } else if (nextRules.individuals[target.id]) {
        delete nextRules.individuals[target.id].allProposals;
        if (!Object.keys(nextRules.individuals[target.id]).length) delete nextRules.individuals[target.id];
      }
      const savedRules = await saveArsRules(db, nextRules);
      await logActivity(db, request, user, newVal ? 'access.granted' : 'access.revoked',
        'user', target.id, target.name, newVal ? 'Full access granted' : 'Full access revoked');
      await touchSyncState(db, 'team');
      const outMember = (target.id === user.id)
        ? selfMemberPayload(target, env, undefined, { arsRules: savedRules })
        : memberPayload(target, env, undefined, { signin: true, arsRules: savedRules });
      return json({ member: outMember, fullAccess: newVal === 1 });
    }

    /* Soft-disable / re-enable a member without losing their proposals/audit history. */
    if (parts[0] === 'team' && parts[1] === 'disable' && method === 'POST') {
      if (!canManageTeam(user, env, arsRules)) return json({ error: 'Only admin or owner can disable accounts.' }, 403);
      const body = await readBody(request);
      const targetId = String(body.userId || '');
      const disabled = body.disabled === true ? 1 : 0;
      const target = await one(db, 'SELECT * FROM users WHERE id = ?', targetId);
      if (!target) return json({ error: 'User not found' }, 404);
      if (target.id === user.id) return json({ error: 'You cannot disable your own account.' }, 400);
      if (isAdminEmail(target, env)) return json({ error: 'The system Admin account cannot be disabled.' }, 403);
      if (String(target.role || '').toLowerCase() === 'admin' && permissionRole(user, env) !== 'admin') {
        return json({ error: 'Only an Admin can disable another Admin account.' }, 403);
      }
      if (!canPower && roleRank(permissionRole(target, env)) >= roleRank('owner')) {
        return json({ error: 'Only full Admin or Owner can disable an Owner account.' }, 403);
      }
      await run(db, 'UPDATE users SET disabled = ?, updated_at = ? WHERE id = ?', disabled, nowISO(), target.id);
      target.disabled = disabled;
      if (disabled === 1) await revokeUserSessions(db, target.id);
      await logActivity(db, request, user, disabled ? 'member.disabled' : 'member.enabled', 'user', target.id, target.name, disabled ? 'Account disabled' : 'Account re-enabled');
      await touchSyncState(db, 'team');
      return json({
        ok: true,
        disabled: disabled === 1,
        member: memberPayload(target, env, undefined, { contact: true, signin: true, arsRules })
      });
    }

    /* ---- Access & Mail Opt-out Requests (/api/access-requests) ---- */
    if (parts[0] === 'access-requests' && parts.length === 1 && method === 'GET') {
      await ensureAccessRequestsSchema(db);
      const canReview = canManageTeam(user, env, arsRules);
      const rows = canReview
        ? await all(
            db,
            `SELECT r.*, u.name AS user_name, u.email AS user_email, u.department AS user_dept, u.role AS user_role,
                    u.role_custom AS user_role_custom, u.photo AS user_photo, u.photo_at AS user_photo_at, u.mail_off AS user_mail_off
               FROM access_requests r JOIN users u ON u.id = r.user_id
              ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.created_at DESC LIMIT 200`
          )
        : await all(
            db,
            `SELECT r.*, u.name AS user_name, u.email AS user_email, u.department AS user_dept, u.role AS user_role,
                    u.role_custom AS user_role_custom, u.photo AS user_photo, u.photo_at AS user_photo_at, u.mail_off AS user_mail_off
               FROM access_requests r JOIN users u ON u.id = r.user_id
              WHERE r.user_id = ?
              ORDER BY r.created_at DESC LIMIT 100`,
            user.id
          );
      const metaMap = new Map([...ARS_PERMISSIONS_META, ...ARS_EXTRA_META, ...(arsRules.customControls || [])].map((m) => [m.key, m.label]));
      const items = rows.map((r) => ({
        id: r.id,
        userId: r.user_id,
        userName: r.user_name || '',
        userEmail: canReview || r.user_id === user.id ? (r.user_email || '') : '',
        userDept: r.user_dept || '',
        userRole: r.user_role || '',
        userRoleCustom: r.user_role_custom || null,
        hasPhoto: Boolean(r.user_photo),
        photoAt: Number(r.user_photo_at || 0),
        avatarUrl: r.user_photo ? ('/api/avatar/' + encodeURIComponent(r.user_id) + '?v=' + (Number(r.user_photo_at) || 1)) : '',
        userMailOff: Number(r.user_mail_off || 0) === 1,
        kind: r.kind || 'access',
        permKey: r.perm_key || '',
        permLabel: r.kind === 'mail' ? 'Work Email Notifications' : (metaMap.get(r.perm_key) || r.perm_key || 'Access'),
        reason: r.reason || '',
        status: r.status || 'pending',
        decidedBy: r.decided_by || '',
        decidedAt: r.decided_at || '',
        note: r.note || '',
        createdAt: r.created_at
      }));
      const pendingCount = items.filter((it) => it.status === 'pending').length;
      return json({ requests: items, pendingCount, mailOff: Number(user.mail_off || 0) === 1 });
    }

    if (parts[0] === 'access-requests' && parts.length === 1 && method === 'POST') {
      await ensureAccessRequestsSchema(db);
      const body = await readBody(request);
      const permKey = String(body.permKey || body.key || '').trim();
      const reason = String(body.reason || '').trim().slice(0, 500);
      const validKeys = new Set([...ARS_PERMISSION_KEYS, ...(arsRules.customControls || []).map((c) => c.key)]);
      if (!permKey || !validKeys.has(permKey)) {
        return json({ error: 'Choose a valid permission to request.' }, 400);
      }
      const resolved = resolveArsPermissions(user, arsRules, env);
      if (resolved.effective[permKey] === true) {
        return json({ error: 'You already have that permission enabled.' }, 400);
      }
      const dup = await one(
        db,
        "SELECT id FROM access_requests WHERE user_id = ? AND kind = 'access' AND perm_key = ? AND status = 'pending'",
        user.id, permKey
      );
      if (dup) {
        return json({ error: 'You already have a pending request for that permission.' }, 409);
      }
      const reqId = uid('req');
      const stamp = nowISO();
      await run(
        db,
        `INSERT INTO access_requests (id, user_id, kind, perm_key, reason, status, decided_by, decided_at, note, created_at)
         VALUES (?, ?, 'access', ?, ?, 'pending', '', '', '', ?)`,
        reqId, user.id, permKey, reason, stamp
      );
      await logActivity(db, request, user, 'access_request.created', 'access_request', reqId, permKey, reason || 'Requested permission');
      try {
        const admins = await all(db, "SELECT id FROM users WHERE role IN ('admin', 'owner') OR is_admin = 1");
        for (const a of admins) {
          if (!a || a.id === user.id) continue;
          await createNotification(db, {
            owner_id: a.id,
            kind: 'access_request',
            title: (user.name || 'Member') + ' requested ' + permKey,
            body: reason || 'Open Users & roles → Access Requests to review.'
          });
        }
      } catch (_) {}
      await touchSyncState(db, 'team');
      return json({
        ok: true,
        request: {
          id: reqId, userId: user.id, kind: 'access', permKey, reason, status: 'pending', createdAt: stamp
        }
      }, 201);
    }

    if (parts[0] === 'access-requests' && parts[1] && parts[2] === 'decide' && method === 'POST') {
      if (!canManageTeam(user, env, arsRules)) return json({ error: 'Only admin or owner can decide access requests.' }, 403);
      await ensureAccessRequestsSchema(db);
      const reqId = decodeURIComponent(parts[1]);
      const reqRow = await one(db, 'SELECT * FROM access_requests WHERE id = ?', reqId);
      if (!reqRow) return json({ error: 'Access request not found.' }, 404);
      const body = await readBody(request);
      const decision = String(body.decision || '').trim().toLowerCase();
      if (!['approved', 'denied'].includes(decision)) {
        return json({ error: 'Decision must be approved or denied.' }, 400);
      }
      const note = String(body.note || '').trim().slice(0, 400);
      const targetUser = await one(db, 'SELECT * FROM users WHERE id = ?', reqRow.user_id);
      if (!targetUser) return json({ error: 'Requester account no longer exists.' }, 404);
      const decidedAt = nowISO();
      let updatedRules = arsRules;
      if (reqRow.kind === 'mail') {
        if (decision === 'denied' || body.turnMailOn === true) {
          await run(db, 'UPDATE users SET mail_off = 0, updated_at = ? WHERE id = ?', decidedAt, targetUser.id);
          targetUser.mail_off = 0;
        }
      } else if (decision === 'approved') {
        const cleanRules = normalizeArsRules(arsRules);
        const permKey = String(reqRow.perm_key || '').trim();
        if (permKey) {
          cleanRules.individuals[targetUser.id] = Object.assign({}, cleanRules.individuals[targetUser.id] || {}, { [permKey]: true });
          updatedRules = await saveArsRules(db, cleanRules);
          if (permKey === 'allProposals') {
            await run(db, 'UPDATE users SET full_access = 1, updated_at = ? WHERE id = ?', decidedAt, targetUser.id);
          }
        }
      }
      await run(
        db,
        'UPDATE access_requests SET status = ?, decided_by = ?, decided_at = ?, note = ? WHERE id = ?',
        decision, user.id, decidedAt, note, reqRow.id
      );
      const metaMap = new Map([...ARS_PERMISSIONS_META, ...ARS_EXTRA_META, ...(updatedRules.customControls || [])].map((m) => [m.key, m.label]));
      const permLabel = reqRow.kind === 'mail' ? 'Work Email Notifications' : (metaMap.get(reqRow.perm_key) || reqRow.perm_key || 'Access');
      await logActivity(db, request, user, 'access_request.' + decision, 'access_request', reqRow.id, targetUser.name, permLabel + (note ? ' — ' + note : ''));
      try {
        await createNotification(db, {
          owner_id: targetUser.id,
          kind: 'access_request_' + decision,
          title: permLabel + ' ' + (decision === 'approved' ? 'approved' : 'declined'),
          body: note || (decision === 'approved' ? 'Your permission has been updated.' : 'Contact your administrator for details.')
        });
      } catch (_) {}
      if (reqRow.kind !== 'mail') {
        runBackground(ctx, sendAccessDecisionEmail(env, targetUser.email, targetUser.name, permLabel, decision, note, url.origin, targetUser.mail_off));
      }
      await touchSyncState(db, 'team');
      return json({ ok: true, id: reqRow.id, status: decision, rules: updatedRules });
    }

    /* ---- Sales CRM, Multi-Channel Leads, Digital Marketing Campaigns & Automations ---- */
    if (parts[0] === 'crm') {
      await ensureCrmSchema(db);
      const canManageCrm = canAdmin || requireRole(user, 'manager', env);

      if (parts[1] === 'bootstrap' && parts.length === 2 && method === 'GET') {
        const [leadRows, campRows, autoRows, targets, memberRows, rawChannelCfg] = await Promise.all([
          all(
            db,
            'SELECT * FROM crm_leads WHERE (' + OWN_SCOPE + ' OR assigned_to = ?) ORDER BY updated_at DESC',
            scope, user.id, user.id
          ),
          all(db, 'SELECT * FROM crm_campaigns ORDER BY updated_at DESC'),
          all(db, 'SELECT * FROM crm_automations ORDER BY created_at ASC'),
          loadCrmTargets(db),
          all(db, 'SELECT id, name, email, role, department FROM users WHERE COALESCE(disabled, 0) = 0 ORDER BY name ASC'),
          loadCrmChannelConfigs(db)
        ]);
        const intakeKey = canAdmin ? await getOrCreateCrmIntakeKey(db, false) : '';
        return json({
          ok: true,
          canManageCrm: !!canManageCrm,
          leads: leadRows.map(publicCrmLead),
          campaigns: campRows.map(publicCrmCampaign),
          automations: autoRows.map(publicCrmAutomation),
          targets,
          intakeKey,
          channelConfigs: publicCrmChannelConfigs(rawChannelCfg, canAdmin),
          members: memberRows.map((m) => ({
            id: m.id,
            name: m.name || m.email || 'Member',
            email: m.email || '',
            role: m.role || 'sales',
            department: m.department || ''
          }))
        });
      }

      if (parts[1] === 'connections' && parts.length === 2 && method === 'GET') {
        const cfg = await loadCrmChannelConfigs(db);
        const intakeKey = canAdmin ? await getOrCreateCrmIntakeKey(db, false) : '';
        return json({ ok: true, canManage: !!canAdmin, intakeKey, channelConfigs: publicCrmChannelConfigs(cfg, canAdmin) });
      }

      if (parts[1] === 'connections' && parts.length === 2 && method === 'PUT') {
        if (!canAdmin) return json({ error: 'Only Admin or Owner can update CRM API connection credentials.' }, 403);
        const body = await readBody(request);
        const cfg = await loadCrmChannelConfigs(db);
        const provider = String(body.provider || '').trim();
        if (provider === 'indiamart') {
          if (body.enabled !== undefined) cfg.indiamart.enabled = !!body.enabled;
          if (body.crmKey !== undefined && String(body.crmKey).trim() && !String(body.crmKey).startsWith('••')) {
            cfg.indiamart.crmKey = String(body.crmKey).trim().slice(0, 200);
            cfg.indiamart.enabled = true;
          }
          if (body.clearSecret) cfg.indiamart.crmKey = '';
        } else if (provider === 'meta') {
          if (body.enabled !== undefined) cfg.meta.enabled = !!body.enabled;
          if (body.pageId !== undefined) cfg.meta.pageId = String(body.pageId || '').trim().slice(0, 80);
          if (body.instagramHandle !== undefined) cfg.meta.instagramHandle = String(body.instagramHandle || '').trim().slice(0, 80);
          if (body.verifyToken !== undefined && String(body.verifyToken).trim()) cfg.meta.verifyToken = String(body.verifyToken).trim().slice(0, 120);
          if (body.pageAccessToken !== undefined && String(body.pageAccessToken).trim() && !String(body.pageAccessToken).startsWith('••')) {
            cfg.meta.pageAccessToken = String(body.pageAccessToken).trim().slice(0, 400);
            cfg.meta.enabled = true;
          }
          if (body.clearSecret) cfg.meta.pageAccessToken = '';
        } else if (provider === 'googleAds') {
          if (body.enabled !== undefined) cfg.googleAds.enabled = !!body.enabled;
          if (body.customerId !== undefined) cfg.googleAds.customerId = String(body.customerId || '').trim().slice(0, 60);
          if (body.webhookKey !== undefined && String(body.webhookKey).trim()) cfg.googleAds.webhookKey = String(body.webhookKey).trim().slice(0, 120);
          if (body.clearSecret) cfg.googleAds.webhookKey = '';
        } else if (provider === 'whatsapp') {
          if (body.enabled !== undefined) cfg.whatsapp.enabled = !!body.enabled;
          if (body.phoneNumberId !== undefined) cfg.whatsapp.phoneNumberId = String(body.phoneNumberId || '').trim().slice(0, 80);
          if (body.businessPhone !== undefined) cfg.whatsapp.businessPhone = String(body.businessPhone || '').trim().slice(0, 40);
          if (body.verifyToken !== undefined && String(body.verifyToken).trim()) cfg.whatsapp.verifyToken = String(body.verifyToken).trim().slice(0, 120);
          if (body.accessToken !== undefined && String(body.accessToken).trim() && !String(body.accessToken).startsWith('••')) {
            cfg.whatsapp.accessToken = String(body.accessToken).trim().slice(0, 400);
            cfg.whatsapp.enabled = true;
          }
          if (body.clearSecret) cfg.whatsapp.accessToken = '';
        } else if (provider === 'justdial') {
          if (body.enabled !== undefined) cfg.justdial.enabled = !!body.enabled;
        } else if (provider === 'website') {
          if (body.enabled !== undefined) cfg.website.enabled = !!body.enabled;
          if (body.allowedOrigins !== undefined) cfg.website.allowedOrigins = String(body.allowedOrigins || '*').trim().slice(0, 240);
        } else if (provider === 'googleForms') {
          if (body.enabled !== undefined) cfg.googleForms.enabled = !!body.enabled;
          if (body.sheetUrl !== undefined) cfg.googleForms.sheetUrl = String(body.sheetUrl || '').trim().slice(0, 300);
        } else if (provider === 'gmail') {
          if (body.enabled !== undefined) cfg.gmail.enabled = !!body.enabled;
          if (body.forwardingLabel !== undefined) cfg.gmail.forwardingLabel = String(body.forwardingLabel || 'Solar Leads').trim().slice(0, 80);
        } else if (provider === 'outlook') {
          if (body.enabled !== undefined) cfg.outlook.enabled = !!body.enabled;
          if (body.mailboxHint !== undefined) cfg.outlook.mailboxHint = String(body.mailboxHint || '').trim().slice(0, 120);
        } else if (provider === 'linkedin') {
          if (body.enabled !== undefined) cfg.linkedin.enabled = !!body.enabled;
          if (body.companyPage !== undefined) cfg.linkedin.companyPage = String(body.companyPage || '').trim().slice(0, 200);
        } else if (provider === 'googleCalendar') {
          if (body.enabled !== undefined) cfg.googleCalendar.enabled = !!body.enabled;
          if (body.calendarId !== undefined) cfg.googleCalendar.calendarId = String(body.calendarId || '').trim().slice(0, 140);
        } else if (provider === 'outlookCalendar') {
          if (body.enabled !== undefined) cfg.outlookCalendar.enabled = !!body.enabled;
          if (body.calendarUrl !== undefined) cfg.outlookCalendar.calendarUrl = String(body.calendarUrl || '').trim().slice(0, 240);
        } else {
          return json({ error: 'Unknown provider key' }, 400);
        }
        await saveCrmChannelConfigs(db, cfg);
        await touchSyncState(db, 'crm');
        const intakeKey = await getOrCreateCrmIntakeKey(db, false);
        return json({ ok: true, canManage: true, intakeKey, channelConfigs: publicCrmChannelConfigs(cfg, canAdmin) });
      }

      /* Live IndiaMART CRM Pull API v2 Sync */
      if (parts[1] === 'sync' && parts[2] === 'indiamart' && parts.length === 3 && method === 'POST') {
        if (!canWrite && !canAdmin) return json({ error: 'Insufficient access' }, 403);
        const cfg = await loadCrmChannelConfigs(db);
        const crmKey = String((cfg.indiamart && cfg.indiamart.crmKey) || '').trim();
        if (!crmKey) {
          return json({ error: 'Configure your IndiaMART glusr_crm_key in Channels & Webhooks first.' }, 400);
        }
        const imUrl = 'https://mapi.indiamart.com/wservce/crm/crmListing/v2/?glusr_crm_key=' + encodeURIComponent(crmKey);
        try {
          const imRes = await fetch(imUrl, { headers: { Accept: 'application/json' } });
          const imData = await imRes.json().catch(() => null);
          if (!imRes.ok || !imData || (imData.STATUS && String(imData.STATUS).toUpperCase() === 'FAILURE')) {
            const errMsg = (imData && (imData.MESSAGE || imData.Error_Message)) || ('IndiaMART API HTTP ' + imRes.status);
            cfg.indiamart.lastError = String(errMsg).slice(0, 200);
            await saveCrmChannelConfigs(db, cfg);
            return json({ error: errMsg }, 502);
          }
          const rows = Array.isArray(imData.RESPONSE) ? imData.RESPONSE : (Array.isArray(imData) ? imData : []);
          let synced = 0;
          let skippedDuplicates = 0;
          for (const item of rows.slice(0, 100)) {
            const qid = String(item.UNIQUE_QUERY_ID || item.QUERY_ID || '').trim();
            const sName = String(item.SENDER_NAME || '').trim();
            const sPhone = String(item.SENDER_MOBILE || item.SENDER_MOBILE_ALT || '').trim();
            if (!sName && !sPhone) continue;
            const ins = await insertInboundCrmLead(db, {
              name: sName || 'IndiaMART Buyer',
              company: item.SENDER_COMPANY || '',
              phone: sPhone,
              email: item.SENDER_EMAIL || '',
              city: item.SENDER_CITY || item.SENDER_STATE || '',
              address: item.SENDER_ADDRESS || '',
              source: 'IndiaMART',
              category: item.SENDER_COMPANY ? 'Commercial' : 'Residential',
              message: [item.SUBJECT, item.QUERY_PRODUCT_NAME, item.QUERY_MESSAGE].filter(Boolean).join(' — '),
              extTag: qid ? ('indiamart:' + qid) : ''
            });
            if (ins.duplicate) skippedDuplicates++;
            else synced++;
          }
          cfg.indiamart.lastSyncAt = nowISO();
          cfg.indiamart.lastSyncCount = synced;
          cfg.indiamart.lastError = '';
          cfg.indiamart.enabled = true;
          await saveCrmChannelConfigs(db, cfg);
          return json({ ok: true, synced, skippedDuplicates, channelConfigs: publicCrmChannelConfigs(cfg, canAdmin) });
        } catch (err) {
          cfg.indiamart.lastError = String((err && err.message) || 'Network error').slice(0, 200);
          await saveCrmChannelConfigs(db, cfg);
          return json({ error: 'IndiaMART API connection error: ' + cfg.indiamart.lastError }, 502);
        }
      }

      /* Live Outbound WhatsApp Business Cloud API Send */
      if (parts[1] === 'whatsapp' && parts[2] === 'send' && parts.length === 3 && method === 'POST') {
        if (!canWrite && !canAdmin) return json({ error: 'Insufficient access' }, 403);
        const body = await readBody(request);
        const leadId = String(body.leadId || '').trim();
        const messageText = String(body.message || '').trim().slice(0, 1000);
        if (!leadId || !messageText) return json({ error: 'leadId and message are required' }, 400);
        const leadRow = await one(db, 'SELECT * FROM crm_leads WHERE id = ? AND (' + OWN_SCOPE + ' OR assigned_to = ?)', leadId, scope, user.id, user.id);
        if (!leadRow) return json({ error: 'Enquiry not found' }, 404);
        const cfg = await loadCrmChannelConfigs(db);
        const phoneId = String((cfg.whatsapp && cfg.whatsapp.phoneNumberId) || '').trim();
        const waToken = String((cfg.whatsapp && cfg.whatsapp.accessToken) || '').trim();
        if (!phoneId || !waToken) {
          return json({ error: 'Configure WhatsApp Cloud API Phone Number ID & Access Token in Channels & Webhooks first, or use the 1-click WhatsApp Web button.' }, 400);
        }
        const digits = String(leadRow.whatsapp || leadRow.phone || '').replace(/\D+/g, '');
        const toPhone = digits.length === 10 ? ('91' + digits) : digits;
        if (!toPhone) return json({ error: 'Enquiry does not have a valid phone/WhatsApp number.' }, 400);
        const waRes = await fetch('https://graph.facebook.com/v20.0/' + encodeURIComponent(phoneId) + '/messages', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + waToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({ messaging_product: 'whatsapp', to: toPhone, type: 'text', text: { body: messageText } })
        });
        const waData = await waRes.json().catch(() => ({}));
        if (!waRes.ok) {
          return json({ error: (waData && waData.error && waData.error.message) || ('WhatsApp Cloud API HTTP ' + waRes.status) }, 502);
        }
        const stamp = nowISO();
        const tl = parseSafeJsonArray(leadRow.timeline_json);
        tl.unshift({ id: uid('tl'), type: 'whatsapp', text: 'Sent via WhatsApp Cloud API: ' + messageText, byName: user.name || user.email || 'Team', createdAt: stamp });
        await run(db, 'UPDATE crm_leads SET timeline_json = ?, updated_at = ? WHERE id = ?', JSON.stringify(tl.slice(0, 120)), stamp, leadRow.id);
        await touchSyncState(db, 'crm');
        return json({ ok: true, messageId: (waData.messages && waData.messages[0] && waData.messages[0].id) || 'sent' });
      }

      if (parts[1] === 'leads' && parts.length === 2 && method === 'GET') {
        const leadRows = await all(
          db,
          'SELECT * FROM crm_leads WHERE (' + OWN_SCOPE + ' OR assigned_to = ?) ORDER BY updated_at DESC',
          scope, user.id, user.id
        );
        return json({ leads: leadRows.map(publicCrmLead) });
      }

      if (parts[1] === 'leads' && parts.length === 2 && method === 'POST') {
        if (!canWrite && !canAdmin) return json({ error: 'Your role cannot create CRM enquiries.' }, 403);
        const body = await readBody(request);
        const name = String(body.name || '').trim().slice(0, 140);
        const company = String(body.company || '').trim().slice(0, 140);
        if (!name && !company) return json({ error: 'Enquiry contact name or customer name is required.' }, 400);
        /* The same mobile number twice is nearly always the same customer twice.
           Every lead is checked, not only the ones this user can see: two people
           working one customer is the case this is here for. The answer names the
           lead that exists; of a lead the caller may not open it gives the code,
           the stage and who holds it, and nothing else. The caller repeats the
           request with allowDuplicate once the user has chosen a second lead. */
        const sameNumber = await findCrmLeadsByMobile(db, [body.phone, body.whatsapp]);
        const sameNumberLead = sameNumber.find((r) => r.stage !== 'Won' && r.stage !== 'Lost') || sameNumber[0] || null;
        if (sameNumberLead && body.allowDuplicate !== true) {
          const mayOpen = scope === null || sameNumberLead.owner_id === user.id || sameNumberLead.assigned_to === user.id;
          return json({
            error: 'This mobile number is already on enquiry ' + (sameNumberLead.lead_code || '') +
              (mayOpen
                ? '. Open that enquiry, or save this one as a separate enquiry.'
                : (sameNumberLead.assigned_name ? ', with ' + sameNumberLead.assigned_name : '') + '. Speak to them, or save this one as a separate enquiry.'),
            code: 'duplicate_lead',
            duplicate: {
              id: mayOpen ? sameNumberLead.id : '',
              leadCode: sameNumberLead.lead_code || '',
              name: mayOpen ? (sameNumberLead.name || '') : '',
              stage: sameNumberLead.stage || 'New',
              assignedName: sameNumberLead.assigned_name || ''
            }
          }, 409);
        }
        const stamp = nowISO();
        const kw = Math.max(0, Number(body.capacityKw) || 0);
        const bill = Math.max(0, Number(body.monthlyBill) || 0);
        const val = Math.max(0, Number(body.estimatedValue) || estimateSolarDealValue(kw, bill));
        const stage = CRM_STAGES.has(body.stage) ? body.stage : 'New';
        const priority = CRM_PRIORITIES.has(body.priority) ? body.priority : (bill >= 8000 || kw >= 10 ? 'Hot' : 'Warm');
        const assignedTo = String(body.assignedTo || user.id || '').trim();
        let assignedName = String(body.assignedName || '').trim();
        if (assignedTo && !assignedName) {
          const uRow = await one(db, 'SELECT name FROM users WHERE id = ?', assignedTo);
          assignedName = (uRow && uRow.name) || user.name || '';
        }
        const leadCode = await nextCrmLeadCode(db);
        const initNote = String(body.note || '').trim().slice(0, 500);
        const initTimeline = [{
          id: uid('tl'),
          type: 'created',
          text: 'Enquiry created via ' + (body.source || 'Website') + (initNote ? ' — ' + initNote : ''),
          byName: user.name || user.email || 'Team',
          createdAt: stamp
        }];
        if (sameNumberLead) {
          initTimeline.unshift({
            id: uid('tl'),
            type: 'note',
            text: 'Saved as a separate enquiry: ' + (sameNumberLead.lead_code || 'another enquiry') + ' has the same mobile number',
            byName: user.name || user.email || 'Team',
            createdAt: stamp
          });
        }
        let row = {
          id: uid('ld'),
          owner_id: user.id,
          lead_code: leadCode,
          name: name || company,
          company,
          phone: String(body.phone || '').trim().slice(0, 40),
          whatsapp: String(body.whatsapp || body.phone || '').trim().slice(0, 40),
          email: String(body.email || '').trim().slice(0, 140),
          city: String(body.city || '').trim().slice(0, 80),
          address: String(body.address || '').trim().slice(0, 240),
          source: String(body.source || 'Website').trim().slice(0, 60) || 'Website',
          campaign_id: String(body.campaignId || '').trim().slice(0, 80),
          category: String(body.category || 'Residential').trim().slice(0, 50) || 'Residential',
          capacity_kw: kw,
          monthly_bill: bill,
          estimated_value: val,
          stage,
          priority,
          assigned_to: assignedTo,
          assigned_name: assignedName,
          next_followup_at: String(body.nextFollowupAt || '').trim().slice(0, 40),
          next_action: String(body.nextAction || '').trim().slice(0, 200),
          linked_proposal_id: String(body.linkedProposalId || '').trim().slice(0, 80),
          linked_amc_id: String(body.linkedAmcId || '').trim().slice(0, 80),
          lost_reason: String(body.lostReason || '').trim().slice(0, 200),
          survey_json: JSON.stringify(parseSafeJsonObject(body.survey)),
          tags_json: JSON.stringify(Array.isArray(body.tags) ? body.tags.slice(0, 12) : []),
          timeline_json: JSON.stringify(initTimeline),
          created_by_name: user.name || user.email || '',
          created_at: stamp,
          updated_at: stamp
        };
        row = await applyCrmAutomationsToLead(db, row, 'lead.created');
        await run(
          db,
          `INSERT INTO crm_leads (
            id, owner_id, lead_code, name, company, phone, whatsapp, email, city, address,
            source, campaign_id, category, capacity_kw, monthly_bill, estimated_value,
            stage, priority, assigned_to, assigned_name, next_followup_at, next_action,
            linked_proposal_id, linked_amc_id, lost_reason, survey_json, tags_json, timeline_json,
            created_by_name, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          row.id, row.owner_id, row.lead_code, row.name, row.company, row.phone, row.whatsapp, row.email, row.city, row.address,
          row.source, row.campaign_id, row.category, row.capacity_kw, row.monthly_bill, row.estimated_value,
          row.stage, row.priority, row.assigned_to, row.assigned_name, row.next_followup_at, row.next_action,
          row.linked_proposal_id, row.linked_amc_id, row.lost_reason, row.survey_json, row.tags_json, row.timeline_json,
          row.created_by_name, row.created_at, row.updated_at
        );
        await logActivity(db, request, user, 'crm.lead_created', 'crm_lead', row.id, row.name, row.lead_code + ' · ' + row.source);
        await touchSyncState(db, 'crm');
        return json({ ok: true, lead: publicCrmLead(row) }, 201);
      }

      if (parts[1] === 'leads' && parts[2] === 'import' && parts.length === 3 && method === 'POST') {
        if (!canWrite && !canAdmin) return json({ error: 'Your role cannot import CRM enquiries.' }, 403);
        const body = await readBody(request);
        const items = Array.isArray(body.leads) ? body.leads.slice(0, 200) : [];
        if (!items.length) return json({ error: 'Provide at least one enquiry row to import.' }, 400);
        const created = [];
        let skippedDuplicates = 0;
        const stamp = nowISO();
        const seenBatchPhones = new Set();
        for (const item of items) {
          const name = String(item.name || item.customer || '').trim().slice(0, 140);
          const phone = String(item.phone || item.mobile || '').trim().slice(0, 40);
          if (!name && !phone) continue;
          const mobile10 = normalizeIndianMobile10(phone || item.whatsapp);
          if (mobile10) {
            if (seenBatchPhones.has(mobile10)) { skippedDuplicates += 1; continue; }
            const existingDup = (await findCrmLeadsByMobile(db, mobile10, { skipLost: true }))[0];
            if (existingDup) { skippedDuplicates += 1; continue; }
            seenBatchPhones.add(mobile10);
          }
          const kw = Math.max(0, Number(item.capacityKw || item.kwp) || 0);
          const bill = Math.max(0, Number(item.monthlyBill || item.bill) || 0);
          const val = Math.max(0, Number(item.estimatedValue || item.value) || estimateSolarDealValue(kw, bill));
          const leadCode = await nextCrmLeadCode(db);
          let row = {
            id: uid('ld'),
            owner_id: user.id,
            lead_code: leadCode,
            name: name || ('Enquiry ' + leadCode),
            company: String(item.company || '').trim().slice(0, 140),
            phone,
            whatsapp: String(item.whatsapp || phone).trim().slice(0, 40),
            email: String(item.email || '').trim().slice(0, 140),
            city: String(item.city || '').trim().slice(0, 80),
            address: String(item.address || '').trim().slice(0, 240),
            source: String(item.source || 'CSV Import').trim().slice(0, 60) || 'CSV Import',
            campaign_id: String(item.campaignId || '').trim().slice(0, 80),
            category: String(item.category || 'Residential').trim().slice(0, 50) || 'Residential',
            capacity_kw: kw,
            monthly_bill: bill,
            estimated_value: val,
            stage: CRM_STAGES.has(item.stage) ? item.stage : 'New',
            priority: CRM_PRIORITIES.has(item.priority) ? item.priority : (bill >= 8000 || kw >= 10 ? 'Hot' : 'Warm'),
            assigned_to: user.id,
            assigned_name: user.name || '',
            next_followup_at: '',
            next_action: 'Imported enquiry qualification',
            linked_proposal_id: '',
            linked_amc_id: '',
            lost_reason: '',
            survey_json: '{}',
            tags_json: '[]',
            timeline_json: JSON.stringify([{ id: uid('tl'), type: 'import', text: 'Imported via CSV batch', byName: user.name || 'Team', createdAt: stamp }]),
            created_by_name: user.name || '',
            created_at: stamp,
            updated_at: stamp
          };
          row = await applyCrmAutomationsToLead(db, row, 'lead.created');
          await run(
            db,
            `INSERT INTO crm_leads (
              id, owner_id, lead_code, name, company, phone, whatsapp, email, city, address,
              source, campaign_id, category, capacity_kw, monthly_bill, estimated_value,
              stage, priority, assigned_to, assigned_name, next_followup_at, next_action,
              linked_proposal_id, linked_amc_id, lost_reason, survey_json, tags_json, timeline_json,
              created_by_name, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            row.id, row.owner_id, row.lead_code, row.name, row.company, row.phone, row.whatsapp, row.email, row.city, row.address,
            row.source, row.campaign_id, row.category, row.capacity_kw, row.monthly_bill, row.estimated_value,
            row.stage, row.priority, row.assigned_to, row.assigned_name, row.next_followup_at, row.next_action,
            row.linked_proposal_id, row.linked_amc_id, row.lost_reason, row.survey_json, row.tags_json, row.timeline_json,
            row.created_by_name, row.created_at, row.updated_at
          );
          created.push(publicCrmLead(row));
        }
        await touchSyncState(db, 'crm');
        return json({ ok: true, imported: created.length, skippedDuplicates, leads: created }, 201);
      }

      if (parts[1] === 'leads' && parts[2] && parts.length === 3 && (method === 'PUT' || method === 'DELETE')) {
        const leadId = decodeURIComponent(parts[2]);
        const existing = await one(
          db,
          'SELECT * FROM crm_leads WHERE id = ? AND (' + OWN_SCOPE + ' OR assigned_to = ?)',
          leadId, scope, user.id, user.id
        );
        if (!existing) return json({ error: 'Enquiry not found' }, 404);
        if (method === 'DELETE') {
          if (!canAdmin && existing.owner_id !== user.id) return json({ error: 'Only admins or the enquiry creator can delete enquiries.' }, 403);
          await run(db, 'DELETE FROM crm_leads WHERE id = ?', leadId);
          await touchSyncState(db, 'crm');
          return json({ ok: true, id: leadId });
        }
        if (!canWrite && !canAdmin) return json({ error: 'Your role cannot edit CRM enquiries.' }, 403);
        const body = await readBody(request);
        const stamp = nowISO();
        const prevStage = existing.stage;
        const nextStage = body.stage && CRM_STAGES.has(body.stage) ? body.stage : existing.stage;
        const kw = body.capacityKw !== undefined ? Math.max(0, Number(body.capacityKw) || 0) : (Number(existing.capacity_kw) || 0);
        const bill = body.monthlyBill !== undefined ? Math.max(0, Number(body.monthlyBill) || 0) : (Number(existing.monthly_bill) || 0);
        const val = body.estimatedValue !== undefined
          ? Math.max(0, Number(body.estimatedValue) || 0)
          : ((Number(existing.estimated_value) || 0) || estimateSolarDealValue(kw, bill));
        let assignedTo = body.assignedTo !== undefined ? String(body.assignedTo || '').trim() : (existing.assigned_to || '');
        let assignedName = body.assignedName !== undefined ? String(body.assignedName || '').trim() : (existing.assigned_name || '');
        if (body.assignedTo !== undefined && assignedTo && !body.assignedName) {
          const uRow = await one(db, 'SELECT name FROM users WHERE id = ?', assignedTo);
          assignedName = (uRow && uRow.name) || '';
        }
        const tl = parseSafeJsonArray(existing.timeline_json);
        if (nextStage !== prevStage) {
          tl.unshift({
            id: uid('tl'),
            type: 'stage',
            text: 'Stage moved from ' + prevStage + ' to ' + nextStage,
            byName: user.name || user.email || 'Team',
            createdAt: stamp
          });
        }
        if (body.timelineEntry && typeof body.timelineEntry === 'object' && String(body.timelineEntry.text || '').trim()) {
          tl.unshift({
            id: uid('tl'),
            type: String(body.timelineEntry.type || 'note').slice(0, 24),
            text: String(body.timelineEntry.text).trim().slice(0, 600),
            byName: user.name || user.email || 'Team',
            createdAt: stamp
          });
        }
        let updatedRow = {
          ...existing,
          name: body.name !== undefined ? String(body.name || '').trim().slice(0, 140) || existing.name : existing.name,
          company: body.company !== undefined ? String(body.company || '').trim().slice(0, 140) : existing.company,
          phone: body.phone !== undefined ? String(body.phone || '').trim().slice(0, 40) : existing.phone,
          whatsapp: body.whatsapp !== undefined ? String(body.whatsapp || '').trim().slice(0, 40) : existing.whatsapp,
          email: body.email !== undefined ? String(body.email || '').trim().slice(0, 140) : existing.email,
          city: body.city !== undefined ? String(body.city || '').trim().slice(0, 80) : existing.city,
          address: body.address !== undefined ? String(body.address || '').trim().slice(0, 240) : existing.address,
          source: body.source !== undefined ? (String(body.source || '').trim().slice(0, 60) || existing.source) : existing.source,
          campaign_id: body.campaignId !== undefined ? String(body.campaignId || '').trim().slice(0, 80) : existing.campaign_id,
          category: body.category !== undefined ? (String(body.category || '').trim().slice(0, 50) || existing.category) : existing.category,
          capacity_kw: kw,
          monthly_bill: bill,
          estimated_value: val,
          stage: nextStage,
          priority: body.priority && CRM_PRIORITIES.has(body.priority) ? body.priority : existing.priority,
          assigned_to: assignedTo,
          assigned_name: assignedName,
          next_followup_at: body.nextFollowupAt !== undefined ? String(body.nextFollowupAt || '').trim().slice(0, 40) : existing.next_followup_at,
          next_action: body.nextAction !== undefined ? String(body.nextAction || '').trim().slice(0, 200) : existing.next_action,
          linked_proposal_id: body.linkedProposalId !== undefined ? String(body.linkedProposalId || '').trim().slice(0, 80) : existing.linked_proposal_id,
          linked_amc_id: body.linkedAmcId !== undefined ? String(body.linkedAmcId || '').trim().slice(0, 80) : existing.linked_amc_id,
          lost_reason: body.lostReason !== undefined
            ? String(body.lostReason || '').trim().slice(0, 200)
            : (nextStage !== 'Lost' ? '' : existing.lost_reason),
          survey_json: body.survey && typeof body.survey === 'object'
            ? JSON.stringify({ ...parseSafeJsonObject(existing.survey_json), ...parseSafeJsonObject(body.survey) })
            : (existing.survey_json || '{}'),
          tags_json: Array.isArray(body.tags) ? JSON.stringify(body.tags.slice(0, 12)) : existing.tags_json,
          timeline_json: JSON.stringify(tl.slice(0, 120)),
          updated_at: stamp
        };
        if (nextStage !== prevStage) {
          updatedRow = await applyCrmAutomationsToLead(db, updatedRow, 'lead.stage_changed');
        }
        await run(
          db,
          `UPDATE crm_leads SET
            name = ?, company = ?, phone = ?, whatsapp = ?, email = ?, city = ?, address = ?,
            source = ?, campaign_id = ?, category = ?, capacity_kw = ?, monthly_bill = ?, estimated_value = ?,
            stage = ?, priority = ?, assigned_to = ?, assigned_name = ?, next_followup_at = ?, next_action = ?,
            linked_proposal_id = ?, linked_amc_id = ?, lost_reason = ?, survey_json = ?, tags_json = ?, timeline_json = ?, updated_at = ?
           WHERE id = ?`,
          updatedRow.name, updatedRow.company, updatedRow.phone, updatedRow.whatsapp, updatedRow.email,
          updatedRow.city, updatedRow.address, updatedRow.source, updatedRow.campaign_id, updatedRow.category,
          updatedRow.capacity_kw, updatedRow.monthly_bill, updatedRow.estimated_value, updatedRow.stage,
          updatedRow.priority, updatedRow.assigned_to, updatedRow.assigned_name, updatedRow.next_followup_at,
          updatedRow.next_action, updatedRow.linked_proposal_id, updatedRow.linked_amc_id, updatedRow.lost_reason,
          updatedRow.survey_json, updatedRow.tags_json, updatedRow.timeline_json, updatedRow.updated_at, leadId
        );
        await touchSyncState(db, 'crm');
        return json({ ok: true, lead: publicCrmLead(updatedRow) });
      }

      if (parts[1] === 'campaigns' && parts.length === 2 && method === 'POST') {
        if (!canWrite && !canAdmin) return json({ error: 'Your role cannot create campaigns.' }, 403);
        const body = await readBody(request);
        const name = String(body.name || '').trim().slice(0, 140);
        if (!name) return json({ error: 'Campaign name is required.' }, 400);
        const stamp = nowISO();
        const row = {
          id: uid('cmp'),
          owner_id: user.id,
          name,
          channel: String(body.channel || 'Facebook Ads').trim().slice(0, 60) || 'Facebook Ads',
          status: CRM_CAMPAIGN_STATUSES.has(body.status) ? body.status : 'Active',
          objective: String(body.objective || 'Lead Generation').trim().slice(0, 80),
          budget: Math.max(0, Number(body.budget) || 0),
          spend: Math.max(0, Number(body.spend) || 0),
          impressions: Math.max(0, Math.round(Number(body.impressions) || 0)),
          clicks: Math.max(0, Math.round(Number(body.clicks) || 0)),
          start_date: String(body.startDate || '').trim().slice(0, 20),
          end_date: String(body.endDate || '').trim().slice(0, 20),
          utm_source: String(body.utmSource || '').trim().slice(0, 60),
          utm_medium: String(body.utmMedium || 'cpc').trim().slice(0, 60),
          utm_campaign: String(body.utmCampaign || '').trim().slice(0, 100),
          landing_url: String(body.landingUrl || '').trim().slice(0, 300),
          notes: String(body.notes || '').trim().slice(0, 400),
          owner_name: user.name || user.email || '',
          created_at: stamp,
          updated_at: stamp
        };
        await run(
          db,
          `INSERT INTO crm_campaigns (
            id, owner_id, name, channel, status, objective, budget, spend, impressions, clicks,
            start_date, end_date, utm_source, utm_medium, utm_campaign, landing_url, notes,
            owner_name, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          row.id, row.owner_id, row.name, row.channel, row.status, row.objective, row.budget, row.spend,
          row.impressions, row.clicks, row.start_date, row.end_date, row.utm_source, row.utm_medium,
          row.utm_campaign, row.landing_url, row.notes, row.owner_name, row.created_at, row.updated_at
        );
        await touchSyncState(db, 'crm');
        return json({ ok: true, campaign: publicCrmCampaign(row) }, 201);
      }

      if (parts[1] === 'campaigns' && parts[2] && parts.length === 3 && (method === 'PUT' || method === 'DELETE')) {
        if (!canWrite && !canAdmin) return json({ error: 'Your role cannot modify campaigns.' }, 403);
        const campId = decodeURIComponent(parts[2]);
        const existing = await one(db, 'SELECT * FROM crm_campaigns WHERE id = ?', campId);
        if (!existing) return json({ error: 'Campaign not found' }, 404);
        if (method === 'DELETE') {
          if (!canManageCrm && existing.owner_id !== user.id) {
            return json({ error: 'Only managers, admins, or the campaign creator can delete campaigns.' }, 403);
          }
          await run(db, 'DELETE FROM crm_campaigns WHERE id = ?', campId);
          await touchSyncState(db, 'crm');
          return json({ ok: true, id: campId });
        }
        const body = await readBody(request);
        const stamp = nowISO();
        const updated = {
          ...existing,
          name: body.name !== undefined ? (String(body.name || '').trim().slice(0, 140) || existing.name) : existing.name,
          channel: body.channel !== undefined ? (String(body.channel || '').trim().slice(0, 60) || existing.channel) : existing.channel,
          status: body.status && CRM_CAMPAIGN_STATUSES.has(body.status) ? body.status : existing.status,
          objective: body.objective !== undefined ? String(body.objective || '').trim().slice(0, 80) : existing.objective,
          budget: body.budget !== undefined ? Math.max(0, Number(body.budget) || 0) : existing.budget,
          spend: body.spend !== undefined ? Math.max(0, Number(body.spend) || 0) : existing.spend,
          impressions: body.impressions !== undefined ? Math.max(0, Math.round(Number(body.impressions) || 0)) : existing.impressions,
          clicks: body.clicks !== undefined ? Math.max(0, Math.round(Number(body.clicks) || 0)) : existing.clicks,
          start_date: body.startDate !== undefined ? String(body.startDate || '').trim().slice(0, 20) : existing.start_date,
          end_date: body.endDate !== undefined ? String(body.endDate || '').trim().slice(0, 20) : existing.end_date,
          utm_source: body.utmSource !== undefined ? String(body.utmSource || '').trim().slice(0, 60) : existing.utm_source,
          utm_medium: body.utmMedium !== undefined ? String(body.utmMedium || '').trim().slice(0, 60) : existing.utm_medium,
          utm_campaign: body.utmCampaign !== undefined ? String(body.utmCampaign || '').trim().slice(0, 100) : existing.utm_campaign,
          landing_url: body.landingUrl !== undefined ? String(body.landingUrl || '').trim().slice(0, 300) : existing.landing_url,
          notes: body.notes !== undefined ? String(body.notes || '').trim().slice(0, 400) : existing.notes,
          updated_at: stamp
        };
        await run(
          db,
          `UPDATE crm_campaigns SET
            name = ?, channel = ?, status = ?, objective = ?, budget = ?, spend = ?, impressions = ?, clicks = ?,
            start_date = ?, end_date = ?, utm_source = ?, utm_medium = ?, utm_campaign = ?, landing_url = ?, notes = ?, updated_at = ?
           WHERE id = ?`,
          updated.name, updated.channel, updated.status, updated.objective, updated.budget, updated.spend,
          updated.impressions, updated.clicks, updated.start_date, updated.end_date, updated.utm_source,
          updated.utm_medium, updated.utm_campaign, updated.landing_url, updated.notes, updated.updated_at, campId
        );
        await touchSyncState(db, 'crm');
        return json({ ok: true, campaign: publicCrmCampaign(updated) });
      }

      if (parts[1] === 'automations' && parts.length === 2 && method === 'POST') {
        if (!canManageCrm) return json({ error: 'Only managers, admins, or owners can create workspace automation rules.' }, 403);
        const body = await readBody(request);
        const name = String(body.name || '').trim().slice(0, 140);
        if (!name) return json({ error: 'Automation rule name is required.' }, 400);
        const stamp = nowISO();
        const row = {
          id: uid('cauto'),
          name,
          trigger_event: String(body.triggerEvent || 'lead.created').trim().slice(0, 40),
          condition_source: String(body.conditionSource || 'All').trim().slice(0, 100),
          condition_category: String(body.conditionCategory || 'All').trim().slice(0, 50),
          min_bill: Math.max(0, Number(body.minBill) || 0),
          action_type: String(body.actionType || 'set_followup_hours').trim().slice(0, 40),
          action_value: String(body.actionValue || '4').trim().slice(0, 240),
          action_assignee_id: String(body.actionOwnerId || '').trim().slice(0, 80),
          action_assignee_name: String(body.actionOwnerName || '').trim().slice(0, 120),
          enabled: body.enabled === false ? 0 : 1,
          runs_count: 0,
          last_run_at: '',
          created_at: stamp,
          updated_at: stamp
        };
        await run(
          db,
          `INSERT INTO crm_automations (
            id, name, trigger_event, condition_source, condition_category, min_bill,
            action_type, action_value, action_assignee_id, action_assignee_name, enabled, runs_count, last_run_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', ?, ?)`,
          row.id, row.name, row.trigger_event, row.condition_source, row.condition_category, row.min_bill,
          row.action_type, row.action_value, row.action_assignee_id, row.action_assignee_name, row.enabled, row.created_at, row.updated_at
        );
        await touchSyncState(db, 'crm');
        return json({ ok: true, automation: publicCrmAutomation(row) }, 201);
      }

      if (parts[1] === 'automations' && parts[2] && parts.length === 3 && (method === 'PUT' || method === 'DELETE')) {
        if (!canManageCrm) return json({ error: 'Only managers, admins, or owners can modify workspace automation rules.' }, 403);
        const autoId = decodeURIComponent(parts[2]);
        const existing = await one(db, 'SELECT * FROM crm_automations WHERE id = ?', autoId);
        if (!existing) return json({ error: 'Automation rule not found' }, 404);
        if (method === 'DELETE') {
          await run(db, 'DELETE FROM crm_automations WHERE id = ?', autoId);
          await touchSyncState(db, 'crm');
          return json({ ok: true, id: autoId });
        }
        const body = await readBody(request);
        const stamp = nowISO();
        const updated = {
          ...existing,
          name: body.name !== undefined ? (String(body.name || '').trim().slice(0, 140) || existing.name) : existing.name,
          trigger_event: body.triggerEvent !== undefined ? String(body.triggerEvent || '').trim().slice(0, 40) : existing.trigger_event,
          condition_source: body.conditionSource !== undefined ? String(body.conditionSource || 'All').trim().slice(0, 100) : existing.condition_source,
          condition_category: body.conditionCategory !== undefined ? String(body.conditionCategory || 'All').trim().slice(0, 50) : existing.condition_category,
          min_bill: body.minBill !== undefined ? Math.max(0, Number(body.minBill) || 0) : existing.min_bill,
          action_type: body.actionType !== undefined ? String(body.actionType || '').trim().slice(0, 40) : existing.action_type,
          action_value: body.actionValue !== undefined ? String(body.actionValue || '').trim().slice(0, 240) : existing.action_value,
          action_assignee_id: body.actionOwnerId !== undefined ? String(body.actionOwnerId || '').trim().slice(0, 80) : existing.action_assignee_id,
          action_assignee_name: body.actionOwnerName !== undefined ? String(body.actionOwnerName || '').trim().slice(0, 120) : existing.action_assignee_name,
          enabled: body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled,
          updated_at: stamp
        };
        await run(
          db,
          `UPDATE crm_automations SET
            name = ?, trigger_event = ?, condition_source = ?, condition_category = ?, min_bill = ?,
            action_type = ?, action_value = ?, action_assignee_id = ?, action_assignee_name = ?, enabled = ?, updated_at = ?
           WHERE id = ?`,
          updated.name, updated.trigger_event, updated.condition_source, updated.condition_category, updated.min_bill,
          updated.action_type, updated.action_value, updated.action_assignee_id, updated.action_assignee_name, updated.enabled, updated.updated_at, autoId
        );
        await touchSyncState(db, 'crm');
        return json({ ok: true, automation: publicCrmAutomation(updated) });
      }

      if (parts[1] === 'targets' && parts.length === 2 && method === 'PUT') {
        if (!canManageCrm) return json({ error: 'Only managers, admins, or owners can update monthly sales targets.' }, 403);
        const body = await readBody(request);
        if (body.rotateIntakeKey && canAdmin) {
          const intakeKey = await getOrCreateCrmIntakeKey(db, true);
          await touchSyncState(db, 'crm');
          return json({ ok: true, intakeKey });
        }
        const cur = await loadCrmTargets(db);
        const nextTargets = {
          monthlyRevenueTarget: body.monthlyRevenueTarget !== undefined ? Math.max(0, Number(body.monthlyRevenueTarget) || 0) : cur.monthlyRevenueTarget,
          monthlyKwTarget: body.monthlyKwTarget !== undefined ? Math.max(0, Number(body.monthlyKwTarget) || 0) : cur.monthlyKwTarget,
          monthlyDealsTarget: body.monthlyDealsTarget !== undefined ? Math.max(0, Number(body.monthlyDealsTarget) || 0) : cur.monthlyDealsTarget,
          memberTargets: body.memberTargets && typeof body.memberTargets === 'object' ? body.memberTargets : cur.memberTargets
        };
        await run(
          db,
          `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
          'crm_sales_targets_v1', JSON.stringify(nextTargets), nowISO()
        );
        await touchSyncState(db, 'crm');
        return json({ ok: true, targets: nextTargets });
      }
    }

    /* ---- KTM Branded Reports Hub & Google Drive "KTM Reports" Sync ---- */
    if (parts[0] === 'reports') {
      await ensureReportsDriveTable(db);
      const canRepWrite = userPerms.quotationsWrite || userPerms.exportShare || requireRole(user, 'owner', env);
      const canRepAdmin = requireRole(user, 'owner', env) || canManageTeam(user, env, arsRules);

      if (parts[1] === 'drive' && parts.length === 2 && method === 'GET') {
        const [cfg, rows] = await Promise.all([
          getReportsDriveConfig(db, env),
          all(db, 'SELECT * FROM workspace_report_files ORDER BY updated_at DESC LIMIT 100')
        ]);
        return json({
          ok: true,
          folderId: cfg.folderId,
          folderUrl: cfg.folderUrl,
          reports: rows.map(publicWorkspaceReportFile)
        });
      }

      if (parts[1] === 'drive' && parts[2] === 'config' && parts.length === 3 && method === 'PUT') {
        if (!canRepAdmin) return json({ error: 'Only admins or owners can change the Google Drive Reports folder.' }, 403);
        const body = await readBody(request);
        try {
          const next = await saveReportsDriveConfig(db, body, user.id);
          await logActivity(db, request, user, 'reports.drive_config', 'settings', 'reports_drive', 'Google Drive Reports Folder', next.folderId);
          return json({ ok: true, folderId: next.folderId, folderUrl: next.folderUrl });
        } catch (err) {
          return json({ error: err.message || 'Invalid Drive folder URL' }, err.status || 400);
        }
      }

      if (parts[1] === 'drive' && parts[2] === 'save' && parts.length === 3 && method === 'POST') {
        if (!canRepWrite && !canRepAdmin) return json({ error: 'Your role cannot save reports to Google Drive.' }, 403);
        const body = await readBody(request);
        try {
          const result = await syncReportFileToGoogleDrive(db, env, body, user);
          if (!result.ok) {
            return json(result, result.reason === 'NO_SERVICE_ACCOUNT' ? 503 : 502);
          }
          await logActivity(db, request, user, 'reports.drive_saved', 'report', result.report && result.report.id, result.fileName, result.action + ' in KTM Reports Drive');
          return json(result, result.action === 'created' ? 201 : 200);
        } catch (err) {
          return json({ ok: false, error: err.message || 'Failed to save report to Google Drive' }, err.status || 500);
        }
      }

      if (parts[1] === 'drive' && parts[2] && parts.length === 3 && method === 'DELETE') {
        if (!canRepAdmin && !canRepWrite) return json({ error: 'Insufficient permission to remove archived report.' }, 403);
        const repId = decodeURIComponent(parts[2]);
        const row = await one(db, 'SELECT * FROM workspace_report_files WHERE id = ?', repId);
        if (!row) return json({ error: 'Archived report not found' }, 404);
        await recycleReportSlotInGoogleDrive(db, env, row);
        await run(db, 'DELETE FROM workspace_report_files WHERE id = ?', repId);
        return json({ ok: true, id: repId });
      }
    }

    /* ---- Finance, GST Billing, Payment Milestones & Vendor ITC ---- */
    if (parts[0] === 'finance') {
      await ensureFinanceSchema(db);
      const canFinWrite = userPerms.quotationsWrite || requireRole(user, 'owner', env);
      const canFinAdmin = requireRole(user, 'owner', env) || canManageTeam(user, env, arsRules);

      if (parts[1] === 'bootstrap' && parts.length === 2 && method === 'GET') {
        const [invRows, payRows, expRows, profile] = await Promise.all([
          all(db, 'SELECT * FROM fin_invoices WHERE (' + OWN_SCOPE + ') ORDER BY issue_date DESC, created_at DESC', scope, user.id),
          all(db, 'SELECT * FROM fin_payments WHERE (' + OWN_SCOPE + ') ORDER BY payment_date DESC, created_at DESC', scope, user.id),
          all(db, 'SELECT * FROM fin_expenses WHERE (' + OWN_SCOPE + ') ORDER BY expense_date DESC, created_at DESC', scope, user.id),
          loadFinBillingProfile(db)
        ]);
        return json({
          ok: true,
          canManage: !!canFinAdmin,
          profile,
          invoices: invRows.map(publicFinInvoice),
          payments: payRows.map(publicFinPayment),
          expenses: expRows.map(publicFinExpense)
        });
      }

      if (parts[1] === 'profile' && parts.length === 2 && method === 'PUT') {
        if (!canFinAdmin && !canFinWrite) return json({ error: 'Insufficient permissions to update billing profile.' }, 403);
        const body = await readBody(request);
        const cur = await loadFinBillingProfile(db);
        const str = (v, fb, max = 180) => (v !== undefined ? String(v || '').trim().slice(0, max) : fb);
        const nextProfile = {
          companyName: str(body.companyName, cur.companyName, 140) || 'KTM Energy Experts',
          tagline: str(body.tagline, cur.tagline, 200),
          gstin: str(body.gstin, cur.gstin, 20).toUpperCase(),
          pan: str(body.pan, cur.pan, 16).toUpperCase(),
          stateCode: str(body.stateCode, cur.stateCode, 50) || '27 - Maharashtra',
          address: str(body.address, cur.address, 300),
          phone: str(body.phone, cur.phone, 40),
          email: str(body.email, cur.email, 120),
          website: str(body.website, cur.website, 120),
          bankName: str(body.bankName, cur.bankName, 120),
          accountName: str(body.accountName, cur.accountName, 120),
          accountNo: str(body.accountNo, cur.accountNo, 40),
          ifsc: str(body.ifsc, cur.ifsc, 20).toUpperCase(),
          branch: str(body.branch, cur.branch, 120),
          upiId: str(body.upiId, cur.upiId, 100),
          invoicePrefix: str(body.invoicePrefix, cur.invoicePrefix, 24) || 'KTM/26-27',
          defaultTerms: str(body.defaultTerms, cur.defaultTerms, 1200)
        };
        await run(
          db,
          `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
          'fin_billing_profile_v1', JSON.stringify(nextProfile), nowISO()
        );
        await touchSyncState(db, 'finance');
        return json({ ok: true, profile: nextProfile });
      }

      if (parts[1] === 'invoices' && parts.length === 2 && method === 'POST') {
        if (!canFinWrite && !canFinAdmin) return json({ error: 'Your role cannot create GST invoices.' }, 403);
        const body = await readBody(request);
        const customerName = String(body.customerName || '').trim().slice(0, 140);
        if (!customerName) return json({ error: 'Customer / Party name is required.' }, 400);
        const profile = await loadFinBillingProfile(db);
        const docType = ['Tax Invoice', 'Proforma Invoice', 'AMC Invoice', 'Credit Note'].includes(body.docType) ? body.docType : 'Tax Invoice';
        const tag = docType === 'Proforma Invoice' ? 'PI' : docType === 'AMC Invoice' ? 'AMC' : docType === 'Credit Note' ? 'CN' : 'INV';
        const prefix = String(profile.invoicePrefix || 'KTM/26-27').replace(/\/+$/, '');
        const invoiceNo = String(body.invoiceNo || '').trim().slice(0, 40) || await nextFinDocNumberD1(db, prefix, tag, 'fin_invoices', 'invoice_no');
        const placeOfSupply = String(body.placeOfSupply || profile.stateCode || '27 - Maharashtra').trim().slice(0, 50);
        const sellerState = String(profile.stateCode || '27').slice(0, 2);
        const buyerState = placeOfSupply.slice(0, 2);
        const supplyType = body.supplyType ? (String(body.supplyType).toUpperCase() === 'INTER' ? 'INTER' : 'INTRA') : (sellerState && buyerState && sellerState !== buyerState ? 'INTER' : 'INTRA');
        const math = computeFinanceInvoiceMath(body.items, supplyType);
        if (!math.items.length) return json({ error: 'Add at least one invoice line item.' }, 400);
        const stamp = nowISO();
        const issueDate = String(body.issueDate || stamp.slice(0, 10)).slice(0, 10);
        const dueDate = String(body.dueDate || issueDate).slice(0, 10);
        const initPaid = Math.max(0, Math.min(math.grandTotal, Number(body.initialPaid) || 0));
        const balanceDue = Math.max(0, +(math.grandTotal - initPaid).toFixed(2));
        const status = computeFinInvoiceStatus(docType, math.grandTotal, initPaid, dueDate, body.status || '');
        const milestones = normalizeFinMilestones(body.milestones, math.grandTotal, initPaid);
        const invId = uid('inv');
        await run(
          db,
          `INSERT INTO fin_invoices (
            id, owner_id, invoice_no, doc_type, status, issue_date, due_date, customer_name, company, customer_gstin,
            phone, email, billing_address, site_address, place_of_supply, supply_type, capacity_kw, gst_preset,
            items_json, milestones_json, subtotal, discount_total, taxable_value, cgst_total, sgst_total, igst_total,
            tax_total, round_off, grand_total, amount_paid, balance_due, linked_proposal_id, linked_lead_id, linked_amc_id,
            notes, terms, created_by_name, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          invId, user.id, invoiceNo, docType, status, issueDate, dueDate, customerName,
          String(body.company || '').trim().slice(0, 140),
          String(body.customerGstin || '').trim().toUpperCase().slice(0, 20),
          String(body.phone || '').trim().slice(0, 32),
          String(body.email || '').trim().slice(0, 120),
          String(body.billingAddress || '').trim().slice(0, 300),
          String(body.siteAddress || '').trim().slice(0, 300),
          placeOfSupply, supplyType, Math.max(0, Number(body.capacityKw) || 0),
          String(body.gstPreset || 'solar_composite_8_9').slice(0, 40),
          JSON.stringify(math.items), JSON.stringify(milestones),
          math.subtotal, math.discountTotal, math.taxableValue, math.cgstTotal, math.sgstTotal, math.igstTotal,
          math.taxTotal, math.roundOff, math.grandTotal, initPaid, balanceDue,
          String(body.linkedProposalId || '').slice(0, 80),
          String(body.linkedLeadId || '').slice(0, 80),
          String(body.linkedAmcId || '').slice(0, 80),
          String(body.notes || '').trim().slice(0, 600),
          String(body.terms !== undefined ? body.terms : profile.defaultTerms).trim().slice(0, 1200),
          user.name || user.email || 'Team', stamp, stamp
        );
        if (initPaid > 0) {
          const rcptNo = await nextFinDocNumberD1(db, prefix, 'RCPT', 'fin_payments', 'receipt_no');
          await run(
            db,
            `INSERT INTO fin_payments (
              id, owner_id, receipt_no, invoice_id, invoice_no, customer_name, payment_date, amount, mode,
              reference_utr, milestone_label, bank_account, notes, recorded_by_name, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            uid('pay'), user.id, rcptNo, invId, invoiceNo, customerName, issueDate, initPaid,
            String(body.initialPaymentMode || 'UPI').slice(0, 40),
            String(body.initialReferenceUtr || '').trim().slice(0, 80),
            '1. Booking Advance', '', 'Initial advance recorded with invoice', user.name || user.email || 'Team', stamp
          );
        }
        const saved = await one(db, 'SELECT * FROM fin_invoices WHERE id = ?', invId);
        await touchSyncState(db, 'finance');
        return json({ ok: true, invoice: publicFinInvoice(saved) }, 201);
      }

      if (parts[1] === 'invoices' && parts[2] && parts.length === 3 && (method === 'PUT' || method === 'DELETE')) {
        if (!canFinWrite && !canFinAdmin) return json({ error: 'Insufficient permissions.' }, 403);
        const invId = decodeURIComponent(parts[2]);
        const existing = await one(db, 'SELECT * FROM fin_invoices WHERE id = ? AND (' + OWN_SCOPE + ')', invId, scope, user.id);
        if (!existing) return json({ error: 'Invoice not found.' }, 404);
        if (method === 'DELETE') {
          await run(db, 'DELETE FROM fin_payments WHERE invoice_id = ?', invId);
          await run(db, 'DELETE FROM fin_invoices WHERE id = ?', invId);
          await touchSyncState(db, 'finance');
          return json({ ok: true, id: invId });
        }
        const body = await readBody(request);
        const profile = await loadFinBillingProfile(db);
        const prefix = String(profile.invoicePrefix || 'KTM/26-27').replace(/\/+$/, '');
        let docType = body.docType && ['Tax Invoice', 'Proforma Invoice', 'AMC Invoice', 'Credit Note'].includes(body.docType) ? body.docType : existing.doc_type;
        let invoiceNo = body.invoiceNo !== undefined ? String(body.invoiceNo || '').trim().slice(0, 40) : existing.invoice_no;
        if (body.convertProformaToTax && existing.doc_type === 'Proforma Invoice') {
          docType = 'Tax Invoice';
          invoiceNo = await nextFinDocNumberD1(db, prefix, 'INV', 'fin_invoices', 'invoice_no');
        }
        const placeOfSupply = body.placeOfSupply !== undefined ? String(body.placeOfSupply || '').trim().slice(0, 50) : existing.place_of_supply;
        const sellerState = String(profile.stateCode || '27').slice(0, 2);
        const buyerState = placeOfSupply.slice(0, 2);
        const supplyType = body.supplyType ? (String(body.supplyType).toUpperCase() === 'INTER' ? 'INTER' : 'INTRA') : (sellerState && buyerState && sellerState !== buyerState ? 'INTER' : 'INTRA');
        const rawItems = Array.isArray(body.items) ? body.items : parseSafeJsonArray(existing.items_json);
        const math = computeFinanceInvoiceMath(rawItems, supplyType);
        const amountPaid = Number(existing.amount_paid) || 0;
        const balanceDue = Math.max(0, +(math.grandTotal - amountPaid).toFixed(2));
        const issueDate = body.issueDate ? String(body.issueDate).slice(0, 10) : existing.issue_date;
        const dueDate = body.dueDate ? String(body.dueDate).slice(0, 10) : existing.due_date;
        const nextStatus = computeFinInvoiceStatus(docType, math.grandTotal, amountPaid, dueDate, body.status !== undefined ? body.status : (existing.status === 'Cancelled' ? 'Cancelled' : ''));
        const nextMilestones = normalizeFinMilestones(Array.isArray(body.milestones) ? body.milestones : parseSafeJsonArray(existing.milestones_json), math.grandTotal, amountPaid);
        const stamp = nowISO();
        await run(
          db,
          `UPDATE fin_invoices SET
            invoice_no = ?, doc_type = ?, status = ?, issue_date = ?, due_date = ?, customer_name = ?, company = ?,
            customer_gstin = ?, phone = ?, email = ?, billing_address = ?, site_address = ?, place_of_supply = ?, supply_type = ?,
            capacity_kw = ?, gst_preset = ?, items_json = ?, milestones_json = ?, subtotal = ?, discount_total = ?,
            taxable_value = ?, cgst_total = ?, sgst_total = ?, igst_total = ?, tax_total = ?, round_off = ?, grand_total = ?,
            balance_due = ?, notes = ?, terms = ?, updated_at = ?
           WHERE id = ?`,
          invoiceNo, docType, nextStatus, issueDate, dueDate,
          body.customerName !== undefined ? (String(body.customerName || '').trim().slice(0, 140) || existing.customer_name) : existing.customer_name,
          body.company !== undefined ? String(body.company || '').trim().slice(0, 140) : existing.company,
          body.customerGstin !== undefined ? String(body.customerGstin || '').trim().toUpperCase().slice(0, 20) : existing.customer_gstin,
          body.phone !== undefined ? String(body.phone || '').trim().slice(0, 32) : existing.phone,
          body.email !== undefined ? String(body.email || '').trim().slice(0, 120) : existing.email,
          body.billingAddress !== undefined ? String(body.billingAddress || '').trim().slice(0, 300) : existing.billing_address,
          body.siteAddress !== undefined ? String(body.siteAddress || '').trim().slice(0, 300) : existing.site_address,
          placeOfSupply, supplyType,
          body.capacityKw !== undefined ? Math.max(0, Number(body.capacityKw) || 0) : existing.capacity_kw,
          body.gstPreset !== undefined ? String(body.gstPreset || '').slice(0, 40) : existing.gst_preset,
          JSON.stringify(math.items), JSON.stringify(nextMilestones),
          math.subtotal, math.discountTotal, math.taxableValue, math.cgstTotal, math.sgstTotal, math.igstTotal,
          math.taxTotal, math.roundOff, math.grandTotal, balanceDue,
          body.notes !== undefined ? String(body.notes || '').trim().slice(0, 600) : existing.notes,
          body.terms !== undefined ? String(body.terms || '').trim().slice(0, 1200) : existing.terms,
          stamp, invId
        );
        const updated = await one(db, 'SELECT * FROM fin_invoices WHERE id = ?', invId);
        await touchSyncState(db, 'finance');
        return json({ ok: true, invoice: publicFinInvoice(updated) });
      }

      if (parts[1] === 'payments' && parts.length === 2 && method === 'POST') {
        if (!canFinWrite && !canFinAdmin) return json({ error: 'Your role cannot record payments.' }, 403);
        const body = await readBody(request);
        const invoiceId = String(body.invoiceId || '').trim();
        const inv = await one(db, 'SELECT * FROM fin_invoices WHERE id = ? AND (' + OWN_SCOPE + ')', invoiceId, scope, user.id);
        if (!inv) return json({ error: 'Select a valid invoice to record payment.' }, 404);
        const amount = +(Math.max(0, Number(body.amount) || 0)).toFixed(2);
        if (amount <= 0) return json({ error: 'Payment amount must be greater than zero.' }, 400);
        const profile = await loadFinBillingProfile(db);
        const prefix = String(profile.invoicePrefix || 'KTM/26-27').replace(/\/+$/, '');
        const receiptNo = String(body.receiptNo || '').trim().slice(0, 40) || await nextFinDocNumberD1(db, prefix, 'RCPT', 'fin_payments', 'receipt_no');
        const stamp = nowISO();
        const payId = uid('pay');
        await run(
          db,
          `INSERT INTO fin_payments (
            id, owner_id, receipt_no, invoice_id, invoice_no, customer_name, payment_date, amount, mode,
            reference_utr, milestone_label, bank_account, notes, recorded_by_name, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          payId, inv.owner_id || user.id, receiptNo, inv.id, inv.invoice_no, inv.customer_name,
          String(body.paymentDate || stamp.slice(0, 10)).slice(0, 10),
          amount,
          String(body.mode || 'UPI').trim().slice(0, 40),
          String(body.referenceUtr || '').trim().slice(0, 80),
          String(body.milestoneLabel || '').trim().slice(0, 90),
          String(body.bankAccount || '').trim().slice(0, 80),
          String(body.notes || '').trim().slice(0, 400),
          user.name || user.email || 'Team', stamp
        );
        const updatedInv = await recalcInvoicePaymentsD1(db, inv.id);
        const payRow = await one(db, 'SELECT * FROM fin_payments WHERE id = ?', payId);
        await touchSyncState(db, 'finance');
        return json({ ok: true, payment: publicFinPayment(payRow), invoice: publicFinInvoice(updatedInv) }, 201);
      }

      if (parts[1] === 'payments' && parts[2] && parts.length === 3 && method === 'DELETE') {
        if (!canFinWrite && !canFinAdmin) return json({ error: 'Insufficient permissions.' }, 403);
        const payId = decodeURIComponent(parts[2]);
        const payRow = await one(db, 'SELECT * FROM fin_payments WHERE id = ? AND (' + OWN_SCOPE + ')', payId, scope, user.id);
        if (!payRow) return json({ error: 'Payment receipt not found.' }, 404);
        await run(db, 'DELETE FROM fin_payments WHERE id = ?', payId);
        const updatedInv = await recalcInvoicePaymentsD1(db, payRow.invoice_id);
        await touchSyncState(db, 'finance');
        return json({ ok: true, id: payId, invoice: publicFinInvoice(updatedInv) });
      }

      if (parts[1] === 'expenses' && parts.length === 2 && method === 'POST') {
        if (!canFinWrite && !canFinAdmin) return json({ error: 'Your role cannot record expenses.' }, 403);
        const body = await readBody(request);
        const vendorName = String(body.vendorName || '').trim().slice(0, 140);
        if (!vendorName) return json({ error: 'Vendor / Supplier name is required.' }, 400);
        const taxable = +(Math.max(0, Number(body.taxableAmount) || 0)).toFixed(2);
        const gstRate = Math.max(0, Math.min(28, Number(body.gstRate !== undefined ? body.gstRate : 18)));
        const itcGst = body.itcGstAmount !== undefined && body.itcGstAmount !== ''
          ? +(Math.max(0, Number(body.itcGstAmount) || 0)).toFixed(2)
          : +((taxable * gstRate) / 100).toFixed(2);
        const total = +(taxable + itcGst).toFixed(2);
        const stamp = nowISO();
        const expCode = await nextFinDocNumberD1(db, 'KTM', 'EXP', 'fin_expenses', 'expense_code');
        const expId = uid('exp');
        await run(
          db,
          `INSERT INTO fin_expenses (
            id, owner_id, expense_code, expense_date, category, vendor_name, vendor_gstin, bill_no, project_ref,
            taxable_amount, gst_rate, itc_gst_amount, total_amount, payment_mode, status, notes, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          expId, user.id, expCode,
          String(body.expenseDate || stamp.slice(0, 10)).slice(0, 10),
          String(body.category || 'Solar Modules').trim().slice(0, 60),
          vendorName,
          String(body.vendorGstin || '').trim().toUpperCase().slice(0, 20),
          String(body.billNo || '').trim().slice(0, 50),
          String(body.projectRef || '').trim().slice(0, 100),
          taxable, gstRate, itcGst, total,
          String(body.paymentMode || 'NEFT / RTGS').trim().slice(0, 40),
          body.status === 'Pending' ? 'Pending' : 'Paid',
          String(body.notes || '').trim().slice(0, 400),
          stamp, stamp
        );
        const saved = await one(db, 'SELECT * FROM fin_expenses WHERE id = ?', expId);
        await touchSyncState(db, 'finance');
        return json({ ok: true, expense: publicFinExpense(saved) }, 201);
      }

      if (parts[1] === 'expenses' && parts[2] && parts.length === 3 && method === 'DELETE') {
        if (!canFinWrite && !canFinAdmin) return json({ error: 'Insufficient permissions.' }, 403);
        const expId = decodeURIComponent(parts[2]);
        const row = await one(db, 'SELECT * FROM fin_expenses WHERE id = ? AND (' + OWN_SCOPE + ')', expId, scope, user.id);
        if (!row) return json({ error: 'Expense record not found.' }, 404);
        await run(db, 'DELETE FROM fin_expenses WHERE id = ?', expId);
        await touchSyncState(db, 'finance');
        return json({ ok: true, id: expId });
      }
    }

    if (parts[0] === 'activity' && parts[1] === 'prune' && parts.length === 2 && method === 'POST') {
      if (!canManageTeam(user, env, arsRules)) return json({ error: 'Insufficient access' }, 403);
      const body = await readBody(request);
      const requested = Number(body && body.keep);
      const keep = Math.min(Math.max(1, Number.isFinite(requested) ? Math.floor(requested) : 50), 500);
      await ensureActivityLogSchema(db);
      const countRow = await one(db, 'SELECT COUNT(*) AS n FROM activity_logs');
      const total = Number(countRow && countRow.n) || 0;
      if (total > keep) {
        await run(db, 'DELETE FROM activity_logs WHERE id NOT IN (SELECT id FROM activity_logs ORDER BY created_at DESC, id DESC LIMIT ?)', keep);
        await touchSyncState(db, 'activity');
      }
      const remainRow = await one(db, 'SELECT COUNT(*) AS n FROM activity_logs');
      const kept = Number(remainRow && remainRow.n) || 0;
      return json({ ok: true, deleted: Math.max(0, total - kept), kept });
    }

    /* ---- Activity Log (GET /api/activity?limit=... or /api/admin/activity) ----
       Admin/owner only can read the admin audit trail. Filterable & paginated, newest first. */
    if (((parts[0] === 'activity' && parts.length === 1) || (parts[0] === 'admin' && parts[1] === 'activity')) && method === 'GET') {
      if (!canManageTeam(user, env, arsRules)) return json({ error: 'Insufficient access' }, 403);
      const rawLimit = Number(url.searchParams.get('limit') || 50);
      const limit = Math.min(Math.max(1, Number.isFinite(rawLimit) ? rawLimit : 50), 200);
      const before = url.searchParams.get('before') || null;
      const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
      const entity = String(url.searchParams.get('entity') || '').trim().toLowerCase();
      const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
      try {
        await ensureActivityLogSchema(db);
        const clauses = [];
        const binds = [];
        if (before) { clauses.push('created_at < ?'); binds.push(before); }
        if (entity && entity !== 'all') { clauses.push('LOWER(target_type) = ?'); binds.push(entity); }
        if (q) {
          const like = '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
          clauses.push("(LOWER(actor_name) LIKE ? ESCAPE '\\' OR LOWER(actor_email) LIKE ? ESCAPE '\\' OR LOWER(action) LIKE ? ESCAPE '\\' OR LOWER(target_name) LIKE ? ESCAPE '\\' OR LOWER(detail) LIKE ? ESCAPE '\\')");
          binds.push(like, like, like, like, like);
        }
        const whereSql = clauses.length ? ('WHERE ' + clauses.join(' AND ')) : '';
        const rows = await all(
          db,
          `SELECT * FROM activity_logs ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
          ...binds, limit + 1, offset
        );
        const hasMore = rows.length > limit;
        const page = hasMore ? rows.slice(0, limit) : rows;
        return json({
          entries: page.map((r) => ({
            id: r.id, actorName: r.actor_name, actorEmail: r.actor_email,
            action: r.action, targetType: r.target_type, targetId: r.target_id,
            targetName: r.target_name, detail: r.detail, ip: r.ip, createdAt: r.created_at
          })),
          hasMore
        });
      } catch (e) {
        return json({ entries: [], hasMore: false, error: 'Activity log not available yet.' });
      }
    }

    /* ---- Admin Dashboard Stats (GET /api/admin/stats) ---- */
    if (parts[0] === 'admin' && parts[1] === 'stats' && method === 'GET') {
      if (!canManageTeam(user, env, arsRules)) return json({ error: 'Insufficient access' }, 403);
      try {
        const nowIsoStr = nowISO();
        const sinceIsoStr = new Date(Date.now() - 864e5).toISOString();
        const [memberCount, proposalCount, activeSessions, activityToday, proposalsByStatus] = await Promise.all([
          one(db, 'SELECT COUNT(*) AS n FROM users'),
          one(db, 'SELECT COUNT(*) AS n FROM proposals'),
          one(db, "SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?", nowIsoStr),
          (async () => {
            try {
              await ensureActivityLogSchema(db);
              const r = await one(db, 'SELECT COUNT(*) AS n FROM activity_logs WHERE created_at > ?', sinceIsoStr);
              return Number((r && r.n) || 0);
            } catch (_) { return 0; }
          })(),
          all(db, 'SELECT status, COUNT(*) AS n FROM proposals GROUP BY status')
        ]);
        const statusMap = {};
        (proposalsByStatus || []).forEach((r) => { statusMap[r.status] = r.n; });
        return json({
          members: Number((memberCount && memberCount.n) || 0),
          proposals: Number((proposalCount && proposalCount.n) || 0),
          activeSessions: Number((activeSessions && activeSessions.n) || 0),
          activityToday,
          proposalsByStatus: statusMap
        });
      } catch (e) {
        return json({ members: 0, proposals: 0, activeSessions: 0, activityToday: 0, proposalsByStatus: {} });
      }
    }

    /* ---- Self Sessions (/api/sessions/mine*) ---- */
    if (parts[0] === 'sessions' && parts[1] === 'mine' && parts.length === 2 && method === 'GET') {
      const currentToken = sessionTokenFrom(request);
      const rows = await all(
        db,
        `SELECT token, device, ip, last_seen, created_at, expires_at
           FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC LIMIT 50`,
        user.id, nowISO()
      );
      return json({
        sessions: rows.map((r) => ({
          token: r.token.slice(0, 8) + '…',
          tokenPrefix: r.token.slice(0, 16),
          isCurrent: Boolean(currentToken && r.token === currentToken),
          device: r.device || 'Signed-in browser',
          ip: r.ip || '',
          lastSeen: r.last_seen || r.created_at,
          createdAt: r.created_at,
          expiresAt: r.expires_at
        }))
      });
    }
    if (parts[0] === 'sessions' && parts[1] === 'mine' && parts[2] === 'revoke-others' && method === 'POST') {
      const currentToken = sessionTokenFrom(request);
      if (!currentToken) return json({ error: 'Not signed in' }, 401);
      const revoked = await revokeUserSessions(db, user.id, currentToken);
      await logActivity(db, request, user, 'session.revoke_others', 'user', user.id, user.name, 'Signed out all other devices');
      await touchSyncState(db, 'team');
      return json({ ok: true, revoked });
    }
    if (parts[0] === 'sessions' && parts[1] === 'mine' && parts[2] && method === 'DELETE') {
      const currentToken = sessionTokenFrom(request);
      let rawPrefix = String(parts[2]);
      try { rawPrefix = decodeURIComponent(rawPrefix); } catch (_) {}
      const tokenPrefix = rawPrefix.replace(/[….\s]+$/g, '');
      if (tokenPrefix.length < 6 || !/^[A-Za-z0-9_-]+$/.test(tokenPrefix)) {
        return json({ error: 'Invalid session prefix' }, 400);
      }
      const escaped = tokenPrefix.replace(/[\\%_]/g, '\\$&');
      const matches = await all(db, "SELECT token FROM sessions WHERE user_id = ? AND token LIKE ? ESCAPE '\\' LIMIT 2", user.id, escaped + '%');
      if (!matches.length) return json({ error: 'Session not found' }, 404);
      if (matches.length > 1) return json({ error: 'Session prefix matches multiple sessions; refresh and try again.' }, 409);
      const targetToken = matches[0].token;
      await run(db, 'DELETE FROM sessions WHERE token = ? AND user_id = ?', targetToken, user.id);
      await logActivity(db, request, user, 'session.self_logout', 'session', targetToken.slice(0, 8), user.name, 'Signed out device');
      await touchSyncState(db, 'team');
      return json({ ok: true, self: Boolean(currentToken && targetToken === currentToken) });
    }

    /* ---- Session Management (GET /api/sessions, DELETE /api/sessions/:id) ---- */
    if (parts[0] === 'sessions' && parts.length === 1 && method === 'GET') {
      if (!canManageTeam(user, env, arsRules)) return json({ error: 'Insufficient access' }, 403);
      try {
        const currentToken = sessionTokenFrom(request);
        const rows = await all(db,
          `SELECT s.token, s.user_id, s.device, s.ip, s.last_seen, s.expires_at, s.created_at, u.name, u.email, u.role, u.role_custom
           FROM sessions s JOIN users u ON s.user_id = u.id
           WHERE s.expires_at > ? ORDER BY s.created_at DESC LIMIT 100`, nowISO());
        return json({ sessions: rows.map((r) => ({
          token: r.token.slice(0, 8) + '…',
          tokenPrefix: r.token.slice(0, 16),
          isCurrent: Boolean(currentToken && r.token === currentToken),
          userId: r.user_id, userName: r.name, userEmail: r.email,
          userRole: r.role, userRoleCustom: r.role_custom || null,
          device: r.device || '',
          ip: r.ip || '',
          lastSeen: r.last_seen || r.created_at,
          expiresAt: r.expires_at, createdAt: r.created_at
        }))});
      } catch (e) {
        return json({ sessions: [] });
      }
    }
    if (parts[0] === 'sessions' && parts[1] && method === 'DELETE') {
      if (!canManageTeam(user, env, arsRules)) return json({ error: 'Insufficient access' }, 403);
      const currentToken = sessionTokenFrom(request);
      let rawPrefix = String(parts[1]);
      try { rawPrefix = decodeURIComponent(rawPrefix); } catch (_) {}
      const tokenPrefix = rawPrefix.replace(/[….\s]+$/g, '');
      if (tokenPrefix.length < 6 || !/^[A-Za-z0-9_-]+$/.test(tokenPrefix)) {
        return json({ error: 'Invalid session prefix' }, 400);
      }
      const escaped = tokenPrefix.replace(/[\\%_]/g, '\\$&');
      const matches = await all(db, "SELECT token FROM sessions WHERE token LIKE ? ESCAPE '\\' LIMIT 2", escaped + '%');
      if (!matches.length) return json({ error: 'Session not found' }, 404);
      if (matches.length > 1) return json({ error: 'Session prefix matches multiple sessions; refresh and try again.' }, 409);
      const targetToken = matches[0].token;
      await run(db, 'DELETE FROM sessions WHERE token = ?', targetToken);
      await logActivity(db, request, user, 'session.force_logout', 'session', targetToken.slice(0, 8), '', 'Forced logout');
      await touchSyncState(db, 'team');
      return json({ ok: true, self: Boolean(currentToken && targetToken === currentToken) });
    }

    const purgeAndDeleteMember = async (target) => {
      const countOwned = async (table, column) => {
        const r = await one(db, 'SELECT COUNT(*) AS n FROM ' + table + ' WHERE ' + column + ' = ?', target.id);
        return Number((r && r.n) || 0);
      };
      const owned = {
        proposals: await countOwned('proposals', 'owner_id'),
        customers: await countOwned('customers', 'owner_id'),
        tasks: await countOwned('tasks', 'owner_id'),
        notifications: await countOwned('notifications', 'owner_id'),
        galleryUploads: await countOwned('gallery', 'created_by'),
        sessions: await countOwned('sessions', 'user_id')
      };
      await ensureAuthThrottle(db);
      await run(db, 'DELETE FROM auth_throttles WHERE scope = ?', 'email:' + normalizeEmail(target.email));
      try {
        await run(db, 'DELETE FROM member_likes WHERE liker_id = ? OR target_id = ?', target.id, target.id);
      } catch (e) { /* 007 not applied */ }
      try {
        await run(db, 'DELETE FROM access_requests WHERE user_id = ?', target.id);
      } catch (e) { /* table not created yet */ }
      await run(db, 'DELETE FROM gallery WHERE created_by = ?', target.id);
      await run(db, 'DELETE FROM sessions WHERE user_id = ?', target.id);
      try {
        await run(db, 'DELETE FROM password_resets WHERE user_id = ?', target.id);
      } catch (e) { /* Table not present */ }
      try {
        await run(db, 'UPDATE amc_contracts SET owner_id = ?, assigned_to = CASE WHEN assigned_to = ? THEN NULL ELSE assigned_to END WHERE owner_id = ? OR assigned_to = ?', user.id, target.id, target.id, target.id);
        await run(db, "UPDATE amc_tasks SET assignee_id = '', assignee_name = 'Unassigned' WHERE assignee_id = ?", target.id);
      } catch (e) { /* amc tables not present yet */ }
      try {
        /* Team tasks this person created for someone else stay (handed to the admin);
           tasks assigned to them become unassigned instead of pointing at nobody. */
        await run(db, "UPDATE tasks SET owner_id = ? WHERE owner_id = ? AND assignee_id <> '' AND assignee_id <> ?", user.id, target.id, target.id);
        await run(db, "UPDATE tasks SET assignee_id = '' WHERE assignee_id = ?", target.id);
      } catch (e) { /* task columns not migrated yet */ }
      try {
        const curRules = await loadArsRules(db);
        if (curRules.individuals && curRules.individuals[target.id]) {
          delete curRules.individuals[target.id];
          await saveArsRules(db, curRules);
        }
      } catch (e) { /* non-fatal */ }
      const removed = await run(db, 'DELETE FROM users WHERE id = ?', target.id);
      if (!removed.meta || removed.meta.changes === 0) return null;
      await logActivity(db, request, user, 'member.deleted', 'user', target.id, target.name,
        'Deleted with ' + JSON.stringify(owned));
      return owned;
    };

    /* ---- Bulk Team Actions (POST /api/team/bulk) ---- */
    if (parts[0] === 'team' && parts[1] === 'bulk' && method === 'POST') {
      if (!canManageTeam(user, env, arsRules)) return json({ error: 'Only admin or owner can perform bulk actions.' }, 403);
      const body = await readBody(request);
      const userIds = Array.isArray(body.userIds) ? body.userIds : [];
      const action = String(body.action || '');
      if (!userIds.length) return json({ error: 'No members selected.' }, 400);
      if (action === 'role') {
        let bulkRole = String(body.role || '').toLowerCase().replace(/\s+/g, '_');
        if (bulkRole === 'editor') bulkRole = 'sales';
        if (bulkRole === 'owner' || bulkRole === 'admin') {
          if (!canPower) return json({ error: 'Only full Admin or Owner can assign Owner or Admin.' }, 403);
          const auth = await verifyRoleElevatePassword(db, request, user, body.confirmPassword, env);
          if (!auth.ok) return json(auth.body, auth.status);
        }
      }
      const bulkRules = normalizeArsRules(arsRules);
      let bulkRulesChanged = false;
      const results = [];
      for (const uid of userIds) {
        const target = await one(db, 'SELECT * FROM users WHERE id = ?', uid);
        if (!target) { results.push({ id: uid, error: 'Not found' }); continue; }
        if (isAdminEmail(target, env)) { results.push({ id: uid, error: 'Admin cannot be changed' }); continue; }
        if (action === 'role') {
          if (String(target.role || '').toLowerCase() === 'admin' && permissionRole(user, env) !== 'admin') {
            results.push({ id: uid, error: 'Only Admin can change another Admin' });
            continue;
          }
          let newRole = String(body.role || '').toLowerCase().replace(/\s+/g, '_');
          if (newRole === 'editor') newRole = 'sales';
          if (['admin','owner','manager','sales','production','site_engineer','viewer'].includes(newRole)) {
            const nextFullAccess = (newRole === 'admin' || newRole === 'owner') ? 1 : 0;
            await run(db, 'UPDATE users SET role = ?, role_custom = NULL, full_access = ?, updated_at = ? WHERE id = ?', newRole, nextFullAccess, nowISO(), target.id);
            if (!nextFullAccess && bulkRules.individuals[target.id] && typeof bulkRules.individuals[target.id].allProposals === 'boolean') {
              delete bulkRules.individuals[target.id].allProposals;
              if (!Object.keys(bulkRules.individuals[target.id]).length) delete bulkRules.individuals[target.id];
              bulkRulesChanged = true;
            }
            results.push({ id: uid, ok: true, role: newRole });
          } else {
            results.push({ id: uid, error: 'Invalid role' });
          }
        } else if (action === 'access') {
          if (!body.fullAccess && ['admin', 'owner'].includes(String(target.role || '').toLowerCase())) {
            results.push({ id: uid, error: 'Admin/Owner always has full access' });
            continue;
          }
          const val = body.fullAccess ? 1 : 0;
          await run(db, 'UPDATE users SET full_access = ?, updated_at = ? WHERE id = ?', val, nowISO(), target.id);
          const cleanTarget = Object.assign({}, target, { full_access: 0 });
          const inhAll = resolveArsPermissions(cleanTarget, bulkRules, env).inherited.allProposals;
          if ((val === 1) !== inhAll) {
            bulkRules.individuals[target.id] = Object.assign({}, bulkRules.individuals[target.id] || {}, { allProposals: val === 1 });
            bulkRulesChanged = true;
          } else if (bulkRules.individuals[target.id] && typeof bulkRules.individuals[target.id].allProposals === 'boolean') {
            delete bulkRules.individuals[target.id].allProposals;
            if (!Object.keys(bulkRules.individuals[target.id]).length) delete bulkRules.individuals[target.id];
            bulkRulesChanged = true;
          }
          results.push({ id: uid, ok: true, fullAccess: val === 1 });
        } else if (action === 'disable' || action === 'enable') {
          if (action === 'disable' && target.id === user.id) {
            results.push({ id: uid, error: 'Cannot disable yourself' }); continue;
          }
          if (!canPower && roleRank(permissionRole(target, env)) >= roleRank('owner')) {
            results.push({ id: uid, error: 'Only Admin/Owner can modify Owner accounts' }); continue;
          }
          const nextDis = action === 'disable' ? 1 : 0;
          await run(db, 'UPDATE users SET disabled = ?, updated_at = ? WHERE id = ?', nextDis, nowISO(), target.id);
          if (nextDis === 1) await revokeUserSessions(db, target.id);
          results.push({ id: uid, ok: true, disabled: nextDis === 1 });
        } else if (action === 'delete') {
          if (target.id === user.id) { results.push({ id: uid, error: 'Cannot delete yourself' }); continue; }
          if (String(target.role || '').toLowerCase() === 'admin' && permissionRole(user, env) !== 'admin') {
            results.push({ id: uid, error: 'Only Admin can remove another Admin' });
            continue;
          }
          const owned = await purgeAndDeleteMember(target);
          if (!owned) { results.push({ id: uid, error: 'Not found' }); continue; }
          results.push({ id: uid, ok: true, deleted: true });
        } else {
          results.push({ id: uid, error: 'Unknown action' });
        }
      }
      if (bulkRulesChanged) await saveArsRules(db, bulkRules);
      const okCount = results.filter((r) => r.ok).length;
      const failCount = results.length - okCount;
      if (okCount > 0) {
        await logActivity(db, request, user, 'team.bulk_' + action, 'team', '', '',
          action + ': ' + okCount + ' succeeded' + (failCount ? ', ' + failCount + ' skipped' : ''));
        await touchSyncState(db, 'team');
      }
      return json({ results });
    }

    /* Removing a member — owner or designated admin only.

       What goes: the account row, every session it holds, its provider
       sign-in links and its failed-sign-in throttle, plus everything it owns
       (customers, proposals and their versions/links/sends, tasks,
       notifications and gallery uploads) — the schema declares ON DELETE
       CASCADE on all of them, so one statement removes the set rather than
       leaving orphaned rows behind. auth_throttles is keyed by scope instead
       of by user id, and gallery.created_by is SET NULL, so those two are
       handled explicitly.

       What does NOT go: three rows are unreachable — your own, the
       OWNER_EMAIL backstop, and an elevated row unless the designated admin
       is removing it. Each answers with the same shape as its neighbours, so
       a refusal never discloses which of the three it hit.

       This is irreversible from the product, so the counts are returned and
       the confirmation dialog reads them out loud BEFORE the request is sent. */
    /* ---- the heart on the member card: ONE vote per member per member ----
       Anyone signed in may press it — it is a count of clicks and decides
       nothing — but the composite PRIMARY KEY is what makes it exactly one:
       an insert for an already-voted pair is refused by SQLite, so a double
       click or a replayed request cannot inflate the counter. The route is a
       TOGGLE, so the front end sends the same POST either way and the reply
       says which state it landed in. */
    if (parts[0] === 'team' && parts[1] === 'members' && parts[2] && parts[3] === 'like' && method === 'POST') {
      const targetId = String(parts[2]);
      const target = await one(db, 'SELECT id FROM users WHERE id = ?', targetId);
      if (!target) return json({ error: 'User not found' }, 404);
      let liked;
      try {
        const existing = await one(
          db, 'SELECT liker_id FROM member_likes WHERE liker_id = ? AND target_id = ?', user.id, targetId
        );
        if (existing) {
          await run(db, 'DELETE FROM member_likes WHERE liker_id = ? AND target_id = ?', user.id, targetId);
          liked = false;
        } else {
          await run(db, 'INSERT INTO member_likes (liker_id, target_id, created_at) VALUES (?, ?, ?)',
            user.id, targetId, nowISO());
          liked = true;
        }
      } catch (e) {
        /* 007 not applied yet: say so plainly rather than pretending it counted. */
        return json({ error: 'Kudos are not available on this workspace yet.' }, 503);
      }
      const c = await one(db, 'SELECT COUNT(*) AS n FROM member_likes WHERE target_id = ?', targetId);
      return json({ ok: true, likes: Number((c && c.n) || 0), likedByMe: liked });
    }

    if (parts[0] === 'team' && parts[1] === 'members' && parts[2] && parts.length === 3 && method === 'DELETE') {
      if (!canAdmin) return json({ error: 'Only admin or owner can remove members.' }, 403);
      const target = await one(db, 'SELECT * FROM users WHERE id = ?', String(parts[2]));
      if (!target) return json({ error: 'User not found' }, 404);
      if (target.id === user.id) {
        return json({ error: 'You cannot remove your own account.' }, 403);
      }
      /* Admin account (ADMIN_EMAIL) cannot be removed. */
      if (isAdminEmail(target, env)) {
        return json({ error: 'The admin account cannot be removed.' }, 403);
      }
      if (String(target.role || '').toLowerCase() === 'admin' && permissionRole(user, env) !== 'admin') {
        return json({ error: 'Only an Admin can remove another Admin account.' }, 403);
      }
      const owned = await purgeAndDeleteMember(target);
      if (!owned) return json({ error: 'User not found' }, 404);
      await touchSyncState(db, 'team');
      return json({ ok: true, removed: Object.assign({ email: target.email, name: target.name }, owned) });
    }

    return json({ error: 'Unknown API route' }, 404);
  } catch (err) {
    /* The status is CLAMPED, and the clamp is the whole point. This catch is
       the last line of defence: if constructing its own Response were to throw,
       nothing downstream could recover and the browser would get Cloudflare's
       bare 502 with no JSON body — the "Request failed (502)" the dashboard
       shows. A thrown error may carry a `.status` that is not a legal HTTP
       status at all (a string, a float, an out-of-range value), and
       `new Response()` rejects every one of those with a RangeError. Anything
       that is not an integer in 400..599 becomes a 500 instead. */
    const raw = Number(err && err.status);
    const status = (Number.isInteger(raw) && raw >= 400 && raw <= 599) ? raw : 500;
    try {
      return json({ error: (err && err.message) || 'Server error' }, status);
    } catch (_) {
      /* Even this response can fail: JSON.stringify refuses a circular
         structure or a BigInt, so building the error body throws for exactly
         the payloads most likely to be broken. A body made of literals cannot
         throw, and 500 beats Cloudflare's bare 502. */
      return new Response('{"error":"Server error","code":"RESPONSE_FAILED"}', {
        status: 500,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff'
        }
      });
    }
  }
}

/* ---------- HTTPS enforcement + HSTS / CSP security headers ---------- */
const HSTS_HEADER_VALUE = 'max-age=31536000; includeSubDomains; preload';

function isLocalDevHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '[::1]' ||
    h === '::1' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.test') ||
    h.endsWith('.internal')
  );
}

function isPlainHttpRequest(request, url) {
  if (url.protocol === 'http:') return true;
  const headers = request && request.headers;
  if (!headers || typeof headers.get !== 'function') return false;
  const xfp = String(headers.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  if (xfp === 'http') return true;
  const cfv = String(headers.get('cf-visitor') || '');
  if (/"scheme"\s*:\s*"http"/i.test(cfv)) return true;
  return false;
}

function withHttpsSecurityHeaders(res, url) {
  if (!res || isLocalDevHost(url.hostname) || url.protocol !== 'https:') return res;
  if (res.status === 101 || res.webSocket) return res;
  const headers = new Headers(res.headers);
  if (!headers.has('Strict-Transport-Security')) {
    headers.set('Strict-Transport-Security', HSTS_HEADER_VALUE);
  }
  if (!headers.has('X-Content-Type-Options')) {
    headers.set('X-Content-Type-Options', 'nosniff');
  }
  const ct = String(headers.get('Content-Type') || '').toLowerCase();
  if (ct.includes('text/html')) {
    const existingCsp = headers.get('Content-Security-Policy');
    if (!existingCsp) {
      headers.set('Content-Security-Policy', 'upgrade-insecure-requests');
    } else if (!/\bupgrade-insecure-requests\b/i.test(existingCsp)) {
      headers.set('Content-Security-Policy', existingCsp.replace(/;\s*$/, '') + '; upgrade-insecure-requests');
    }
    if (!headers.has('Cache-Control')) {
      headers.set('Cache-Control', 'no-cache');
    }
  }
  const nullBodyStatus = res.status === 204 || res.status === 205 || res.status === 304;
  return new Response(nullBodyStatus ? null : res.body, {
    status: res.status,
    statusText: res.statusText,
    headers
  });
}

/* ---------- fetch handler ---------- */
async function serve(request, env, ctx) {
    const url = new URL(request.url);
    if (!isLocalDevHost(url.hostname) && isPlainHttpRequest(request, url)) {
      const method = String(request.method || 'GET').toUpperCase();
      const httpsUrl = new URL(url.toString());
      httpsUrl.protocol = 'https:';
      httpsUrl.port = '';
      const isReadMethod = method === 'GET' || method === 'HEAD';
      return new Response(null, {
        status: isReadMethod ? 301 : 308,
        headers: {
          Location: httpsUrl.toString(),
          'Cache-Control': isReadMethod ? 'public, max-age=86400' : 'no-store',
          'X-Content-Type-Options': 'nosniff'
        }
      });
    }
    const res = await serveCore(request, env, ctx, url);
    return withHttpsSecurityHeaders(res, url);
}

async function serveCore(request, env, ctx, url) {

    if (request.method === 'OPTIONS') {
      const origin = request.headers.get('Origin') || '';
      const headers = {
        'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-QS-Session',
        'Access-Control-Max-Age': '86400',
        Vary: 'Origin'
      };
      if (origin) {
        try {
          const o = new URL(origin);
          if (o.host === url.host || o.host.toLowerCase() === allowedAppHost(env)) {
            headers['Access-Control-Allow-Origin'] = origin;
            headers['Access-Control-Allow-Credentials'] = 'true';
          }
        } catch (_) {}
      }
      return new Response(null, { status: 204, headers });
    }

    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      /* `ctx` is not decoration: password recovery schedules its SMTP send with
         ctx.waitUntil so the reply can leave before the network round-trip.
         Without the parameter that call throws — but only once a mailbox is
         actually configured, because the config gate sits in front of it. */
      return handleApi(request, env, url, ctx);
    }

    if (url.pathname.startsWith('/avatar/') && (request.method === 'GET' || request.method === 'HEAD')) {
      const apiUrl = new URL(url.toString());
      apiUrl.pathname = '/api' + url.pathname;
      return handleApi(new Request(apiUrl.toString(), request), env, apiUrl, ctx);
    }

    /* Branded customer quotation short-link: /q/<slug-token> or /proposal/<slug-token>.
       Redirects to /portal.html?t=<token> with no-referrer so relative assets in
       portal.html resolve cleanly while bearer tokens never leak via Referer. */
    if ((url.pathname.startsWith('/q/') || url.pathname.startsWith('/proposal/')) && (request.method === 'GET' || request.method === 'HEAD')) {
      const prefixLen = url.pathname.startsWith('/proposal/') ? 10 : 3;
      let rawTok = '';
      try { rawTok = decodeURIComponent(url.pathname.slice(prefixLen)).replace(/\/+$/, ''); } catch (_) { rawTok = ''; }
      if (/^[a-z0-9_-]{20,128}$/i.test(rawTok)) {
        const dest = new URL('/portal.html?t=' + encodeURIComponent(rawTok) + (url.hash || ''), url.origin);
        return new Response(null, {
          status: 302,
          headers: {
            Location: dest.toString(),
            'Referrer-Policy': 'no-referrer',
            'Cache-Control': 'no-store'
          }
        });
      }
    }

    /* Per-project share card: /p/<project id>.
       WhatsApp, LinkedIn and iMessage read the Open Graph tags below, and the
       visitor lands on that project's detail view. The page is a small HTML
       document with a meta refresh rather than a 302, because link scrapers
       follow the refresh and still read the tags. */
    if (url.pathname.startsWith('/p/') && (request.method === 'GET' || request.method === 'HEAD')) {
      const id = decodeURIComponent(url.pathname.slice(3)).replace(/\/+$/, '');
      const project = galleryProject(id);
      if (!project) {
        return new Response('<!DOCTYPE html><meta charset="utf-8"><title>Project not found</title>' +
          '<meta http-equiv="refresh" content="0;url=/gallery.html">' +
          '<p style="font-family:system-ui;padding:2rem">That project is not in the portfolio. <a href="/gallery.html">Browse the gallery</a>.</p>',
          { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
      }
      const title = project.name + ' — ' + project.capacity + ' | KTM Energy Experts';
      const facts = [project.capacity, project.sector, project.location].filter(Boolean).join(' · ');
      const description = facts
        ? facts + '. A completed installation by KTM Energy Experts, Pune.'
        : 'A completed solar installation by KTM Energy Experts, Pune.';
      /* Relative asset paths become absolute here: a scraper ignores a relative
         og:image, and the same card is served from any hostname. */
      const image = project.img
        ? (/^https?:\/\//i.test(project.img) ? project.img : url.origin + '/' + project.img.replace(/^\//, ''))
        : url.origin + '/assets/images/ktm-logo-light.png';
      const page = url.origin + '/gallery.html#p-' + encodeURIComponent(project.id);
      const esc = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const html = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<title>' + esc(title) + '</title>' +
        '<meta name="description" content="' + esc(description) + '">' +
        '<link rel="canonical" href="' + esc(url.origin + url.pathname) + '">' +
        '<meta property="og:type" content="article">' +
        '<meta property="og:site_name" content="KTM Energy Experts">' +
        '<meta property="og:title" content="' + esc(title) + '">' +
        '<meta property="og:description" content="' + esc(description) + '">' +
        '<meta property="og:image" content="' + esc(image) + '">' +
        '<meta property="og:image:alt" content="' + esc(project.name + ' · ' + project.capacity) + '">' +
        '<meta property="og:url" content="' + esc(url.origin + url.pathname) + '">' +
        '<meta name="twitter:card" content="summary_large_image">' +
        '<meta name="twitter:title" content="' + esc(title) + '">' +
        '<meta name="twitter:description" content="' + esc(description) + '">' +
        '<meta name="twitter:image" content="' + esc(image) + '">' +
        '<meta http-equiv="refresh" content="0;url=' + esc(page) + '">' +
        '<link rel="icon" href="/favicon.ico?v=20261130-transparent-max" type="image/x-icon">' +
        '<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0C1E30;' +
        'color:#fff;font-family:system-ui,-apple-system,Segoe UI,sans-serif;text-align:center}' +
        'img{width:min(640px,86vw);border-radius:18px;box-shadow:0 24px 60px #0006;margin-bottom:20px}' +
        'h1{font-size:20px;margin:0 0 6px}p{color:#a9bccd;margin:0 0 14px;font-size:14px}' +
        'a{color:#f2a03d}</style></head><body><main>' +
        '<img src="' + esc(image) + '" alt="' + esc(project.name + ' · ' + project.capacity) + '">' +
        '<h1>' + esc(project.name) + '</h1><p>' + esc(facts) + '</p>' +
        '<p>Opening the portfolio… <a href="' + esc(page) + '">Continue</a></p>' +
        '</main></body></html>';
      return new Response(request.method === 'HEAD' ? null : html, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=3600' }
      });
    }

    /* Public KTM Solar Enquiry & Instant PM Surya Ghar Estimate Page (/enquiry & /solar-enquiry) */
    const cleanPathLower = url.pathname.replace(/\/+$/, '') || '/';
    if ((cleanPathLower === '/enquiry' || cleanPathLower === '/solar-enquiry') && (request.method === 'GET' || request.method === 'HEAD')) {
      const enqHtml = renderPublicSolarEnquiryHtml();
      return new Response(request.method === 'HEAD' ? null : enqHtml, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300' }
      });
    }

    /* Static assets from Workers Assets (./public via wrangler [assets]).
       Pass-through (no path rewrite): Assets resolves '/' to index.html
       itself. Rewriting '/' -> '/index.html' causes ERR_TOO_MANY_REDIRECTS
       because Assets canonicalizes /index.html back to '/'. Same-origin
       asset redirects are followed server-side so browsers never loop. */
    const DASHBOARD_CLEAN_PATHS = new Set([
      '/dashboard', '/home', '/overview',
      '/proposals', '/quotations', '/quotes',
      '/amc',
      '/sales', '/growth', '/pulse',
      '/finance', '/billing', '/invoices',
      '/reports-hub',
      '/tasks', '/followups',
      '/activity', '/feedback',
      '/send', '/publish',
      '/reports', '/analytics',
      '/project-gallery',
      '/settings', '/profile', '/security', '/connections',
      '/users', '/team', '/sessions'
    ]);
    const PAGE_CLEAN_PATHS = {
      '/quotation': '/quotation.html',
      '/studio': '/quotation.html',
      '/gallery': '/gallery.html',
      '/field': '/field.html',
      '/portal': '/portal.html',
      '/share': '/share.html',
      '/oauth-complete': '/oauth-complete.html',
      '/login': '/',
      '/signin': '/'
    };
    const assets = getAssets(env);
    if (assets) {
      const method = request.method === 'HEAD' ? 'HEAD' : 'GET';
      const get = (pathname) => (pathname === url.pathname)
        ? assets.fetch(request)
        : assets.fetch(new Request(new URL(pathname, url.origin).toString(), { method, headers: request.headers }));
      const follow = async (res) => {
        for (let i = 0; i < 3 && res && res.status >= 300 && res.status < 400; i++) {
          const loc = res.headers.get('Location');
          if (!loc) break;
          const next = new URL(loc, url.origin);
          if (next.origin !== url.origin) break;
          res = await assets.fetch(new Request(next.toString(), { method, headers: request.headers }));
        }
        return res;
      };
      const rawPath = url.pathname;
      const trimmedPath = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;
      const lowerPath = trimmedPath.toLowerCase();
      if (rawPath === '/' && (method === 'GET' || method === 'HEAD') &&
          !url.searchParams.has('oauth_error') && url.searchParams.get('signin') !== '1' &&
          env && env.DB && sessionTokenFrom(request)) {
        try {
          const rootUser = await requireUser(request, env.DB, env);
          if (rootUser && rootUser._sessionPersistent) {
            const redirectHeaders = new Headers({
              Location: new URL('/dashboard.html' + url.search, url.origin).toString(),
              'Cache-Control': 'no-store, private',
              Vary: 'Cookie',
              'Referrer-Policy': 'no-referrer',
              'X-Content-Type-Options': 'nosniff'
            });
            if (rootUser._sessionToken) {
              const extra = authHeaders(rootUser._sessionToken, request, true);
              if (extra && extra['Set-Cookie']) redirectHeaders.set('Set-Cookie', extra['Set-Cookie']);
            }
            return new Response(null, { status: 302, headers: redirectHeaders });
          }
        } catch (_) {}
      }
      const isCleanRoute = DASHBOARD_CLEAN_PATHS.has(lowerPath) || Object.prototype.hasOwnProperty.call(PAGE_CLEAN_PATHS, lowerPath);
      if (isCleanRoute && rawPath !== trimmedPath) {
        return Response.redirect(new URL(lowerPath + url.search, url.origin).toString(), 302);
      }
      let path = rawPath;
      if (DASHBOARD_CLEAN_PATHS.has(lowerPath)) path = '/dashboard.html';
      else if (Object.prototype.hasOwnProperty.call(PAGE_CLEAN_PATHS, lowerPath)) path = PAGE_CLEAN_PATHS[lowerPath];
      let res = await follow(await get(path));
      if (res.status === 404 && path === '/') {
        res = await follow(await get('/index.html'));
      }
      if (res.status === 404) {
        const isAssetFile = path.startsWith('/assets/') || (/\.[a-z0-9]{1,8}$/i.test(path) && !/\.html?$/i.test(path));
        if (isAssetFile) return res;
        const rootCheck = path === '/' ? res : await follow(await get('/'));
        const assetsEmpty = !rootCheck || rootCheck.status === 404;
        const safePathText = path.replace(/[&<>"]/g, '');
        if (assetsEmpty) {
          return new Response(
            '<!DOCTYPE html><html><body style="font-family:system-ui;padding:2rem;background:#111;color:#eee">' +
            '<h1>File not in ASSETS</h1>' +
            '<p>Path: <code>' + safePathText + '</code></p>' +
            '<p>Run on your laptop:</p>' +
            '<pre style="background:#222;padding:1rem;border-radius:8px">cd platform/cloudflare\nnpm run deploy</pre>' +
            '<p>That syncs HTML/CSS/JS into <code>./public</code> and uploads ASSETS.</p>' +
            '<p><a href="/api/health" style="color:#F2811D">/api/health</a></p>' +
            '</body></html>',
            { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
          );
        }
        return new Response(
          '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page not found — Quotation Studio</title></head>' +
          '<body style="margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#0c1e30;color:#f4f7fa;padding:1.5rem;text-align:center">' +
          '<main style="max-width:420px">' +
          '<h1 style="font-size:1.5rem;margin:0 0 0.5rem">Page not found</h1>' +
          '<p style="color:#9fb3c8;margin:0 0 1.25rem;font-size:0.95rem">No page exists at <code>' + safePathText + '</code>.</p>' +
          '<div style="display:flex;gap:0.75rem;justify-content:center;flex-wrap:wrap">' +
          '<a href="/home" style="padding:0.6rem 1.1rem;border-radius:8px;background:#F2811D;color:#111;font-weight:600;text-decoration:none">Open Dashboard</a>' +
          '<a href="/" style="padding:0.6rem 1.1rem;border-radius:8px;border:1px solid #2b4560;color:#f4f7fa;text-decoration:none">Sign in</a>' +
          '</div></main></body></html>',
          { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
        );
      }
      return res;
    }

    return new Response(
      '<!DOCTYPE html><html><body style="font-family:system-ui;padding:2rem;background:#111;color:#eee">' +
      '<h1>ASSETS binding missing</h1>' +
      '<p>Worker is live, but static files were not uploaded.</p>' +
      '<pre style="background:#222;padding:1rem;border-radius:8px">cd Quotation-Studio/platform/cloudflare\ngit pull\nnpm install\nnpm run deploy</pre>' +
      '<p>Bindings seen: <code>' + bindingNames(env).join(', ') + '</code></p>' +
      '<p><a href="/api/health" style="color:#F2811D">/api/health</a></p>' +
      '</body></html>',
      { status: 500, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
    );
}

/* A response for anything that escaped `serve`.
   Built from literals and never from the offending object: a body that tried
   to render the error could throw again and hand the problem straight back to
   Cloudflare, which is the outcome this whole wrapper exists to prevent. */
function workerEscape(request, err) {
  let isApi = false;
  try {
    const u = new URL(request.url);
    isApi = u.pathname === '/api' || u.pathname.startsWith('/api/');
  } catch (_) { /* the URL itself was the thing that broke */ }
  const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' };
  if (isApi) {
    return new Response('{"error":"Server error","code":"WORKER_ERROR"}', {
      status: 500,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
    });
  }
  return new Response(
    '<!DOCTYPE html><html><body style="font-family:system-ui;padding:2rem;background:#111;color:#eee">' +
    '<h1>Something went wrong</h1>' +
    '<p>Reload the page. If this keeps happening, quote the error code <code>WORKER_ERROR</code>.</p>' +
    '</body></html>',
    { status: 500, headers }
  );
}

/* THE GUARD AGAINST 502.
   An exception that escapes this handler does not become a 500 — Cloudflare
   catches it at the edge and answers with their bare 502 ("Error 1101:
   Worker threw exception"), which the dashboard renders as "Request failed
   (502)" with no status, no body and nothing to act on. Every earlier defence
   closes one specific hole: the awaited OAuth and phone calls route their
   rejections into handleApi's catch, the status clamp keeps a bad err.status
   from turning that catch into a RangeError, and the literal-body fallback
   keeps JSON.stringify from doing the same. Those are all fixes for known
   paths. This is the property that covers the paths nobody has hit yet —
   `getDb` and `bindingNames` sit outside handleApi's own try, the assets
   block has no handler of its own, and any future line can throw. Nothing
   below is allowed to reject; a bug degrades to a readable 500. */
export default {
  async fetch(request, env, ctx) {
    try {
      return await serve(request, env, ctx);
    } catch (err) {
      return workerEscape(request, err);
    }
  }
};

/* Named exports for the mail test. The recovery message has to be inspectable
   without opening a socket: "it is on the wire somewhere" is not proof that
   the Date and Message-ID are in it, and those two are what put the code in
   Spam when they are missing. */
export { buildMailMessage, htmlToText, recoveryEmailHtml, inlineLogo };
