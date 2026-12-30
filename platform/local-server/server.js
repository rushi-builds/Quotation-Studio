#!/usr/bin/env node
/* ==========================================================================
   Quotation Studio — local platform API (Phase A)
   --------------------------------------------------------------------------
   Pure Node HTTP server: serves the static app + JSON API with a file-backed
   SQLite-free store (JSON on disk). Same route contract as the future
   Cloudflare Worker so the dashboard and studio client stay identical.

   Run:  node platform/local-server/server.js
   Open: http://0.0.0.0:8787/dashboard.html
   ========================================================================== */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { URL } = require('url');
/* Outbound SMTP for password recovery. Same conversation as the Worker, which
   reaches Gmail through cloudflare:sockets instead. */
const tls = require('tls');

const ROOT = path.resolve(__dirname, '../..');
const DATA_DIR = process.env.QS_DATA_DIR
  ? path.resolve(process.env.QS_DATA_DIR)
  : path.join(__dirname, '../data');
const DB_PATH = path.join(DATA_DIR, 'db.json');
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
/* Google write access is set up once by dropping a service-account JSON into
   platform/local-server/secrets/ (gitignored). Reading it at boot keeps the
   sheet push working after a restart without exporting env vars by hand. */
(function loadServiceAccountFile() {
  if (process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON) return;
  const candidates = [
    process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_FILE,
    path.join(__dirname, 'secrets', 'google-service-account.json')
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && parsed.client_email && parsed.private_key) {
        process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON = raw;
        return;
      }
    } catch (_) { /* no file, or not a service-account key yet */ }
  }
})();
const assistantModule = import('../gemini.mjs');
const workspaceModule = import('../workspace-access.mjs');
const feedbackModule = import('../proposal-feedback.mjs');
const inboxModule = import('../feedback-inbox.mjs');
const galleryCatalogModule = import('../cloudflare/src/gallery-catalog.mjs');
const workspaceStoreModule = import('../workspace-access-store.mjs');
const excelCatalogModule = import('../cloudflare/src/excel-module-catalog.mjs').catch(() => null);
/* Tasks Manager rules, shared with the Cloudflare Worker. The ARS task keys are
   appended once the module has loaded (before the first request is handled). */
const taskCoreModule = import('../task-core.mjs');
let taskCore = null;
async function ensureTaskCore() {
  if (taskCore) return taskCore;
  const tc = await taskCoreModule;
  if (!taskCore) {
    for (const key of tc.TASK_PERMISSION_KEYS) if (!ARS_PERMISSION_KEYS.includes(key)) ARS_PERMISSION_KEYS.push(key);
    for (const meta of tc.TASK_PERMISSION_META) if (!ARS_PERMISSIONS_META.some((m) => m.key === meta.key)) ARS_PERMISSIONS_META.push(meta);
    for (const [roleKey, defs] of Object.entries(tc.TASK_ROLE_DEFAULTS)) if (ARS_ROLE_DEFAULTS[roleKey]) Object.assign(ARS_ROLE_DEFAULTS[roleKey], defs);
    for (const [deptKey, defs] of Object.entries(tc.TASK_DEPT_DEFAULTS)) ARS_DEPT_DEFAULTS[deptKey] = Object.assign({}, ARS_DEPT_DEFAULTS[deptKey] || {}, defs);
    taskCore = tc;
  }
  return taskCore;
}
taskCoreModule.then(() => ensureTaskCore()).catch(() => {});
let assistantLimiter;
const SESSION_DAYS = 30;
/* "Remember me" is OFF by default (owner decision, 2026-10-10): the sign-in
   then returns a session cookie with NO Max-Age, so the browser drops it when
   it closes, and the server-side session row is capped at 12 hours as defence
   in depth. Ticking the box restores the 30-day behaviour. */
const SESSION_HOURS_SHORT = 12;
const COOKIE = 'qs_session';

/* --- Password recovery (owner decision, 2026-10-10) ------------------------
   These mirror platform/cloudflare/src/worker.js EXACTLY. The two backends must
   answer the same way or the parity suites lose their meaning, so a change here
   is a change there.

   OTP_TTL_MS              how long a code lives.
   OTP_MAX_RESENDS         resends after the first code (1 + 3 = 4 emails).
   OTP_RESEND_COOLDOWN_MS  floor the client and server both enforce between issues.
   OTP_MAX_ATTEMPTS        wrong guesses against ONE code before it is voided —
                            a 6-digit code is 1e6 combinations, so without this a
                            caller could grind through them inside the window.
   RECOVERY_*              budget on the endpoints themselves (anti mail-bombing).
   RECOVERY_MAIL_*         the company mailbox and subject. */
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_RESENDS = 3;
const OTP_RESEND_COOLDOWN_MS = 45 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const RECOVERY_PER_EMAIL_MAX = 6;
const RECOVERY_PER_EMAIL_WINDOW_MS = 15 * 60 * 1000;
const RECOVERY_PER_IP_MAX = 40;
const RECOVERY_PER_IP_WINDOW_MS = 15 * 60 * 1000;
const RECOVERY_MAIL_FROM = 'ktmenergyexperts@gmail.com';
/* A plain hyphen, not an em dash: the em dash is the one reason this subject
   used to be base64-encoded in the header. */
const RECOVERY_MAIL_SUBJECT = 'KTM Studio - password reset code';
/* The logo ships WITH the message instead of being pointed at. Two things made
   that worth doing: the only URL in the mail pointed at an obscure shared host
   (a link a filter has to weigh before it weighs anything else), and Gmail does
   not render a remote image until the reader allows it — so the mark the brand
   requires was simply missing in the one folder a reader actually looks in. */
const LOGO_PATH = '/assets/images/ktm-logo-light.png';
const LOGO_CID = 'ktm-logo';
const RECOVERY_429 = 'Too many requests. Please try again in a few minutes.';

/* Deployed code marker — kept identical to platform/cloudflare/src/worker.js
   so /api/health reports the same version whichever backend serves it. */
const CODE_VERSION = 'master-upgrade-r7';
const RELEASE_NODE_ID = '0x01';
const RELEASE_GIT_BASE_COUNT = 927;
const LOCAL_RELEASE_SURFACES = [
  'dashboard.html',
  'index.html',
  'quotation.html',
  'portal.html',
  'share.html',
  'gallery.html',
  'field.html',
  'oauth-complete.html',
  'assets/js/platform-api.js',
  'assets/js/dashboard.js',
  'assets/js/dashboard-home.js',
  'assets/js/document-studio.js',
  'assets/js/proposal-v2.js',
  'assets/js/cloud-keeper.js',
  'assets/js/settings-connections.js',
  'assets/js/workspace-access.js',
  'assets/css/dashboard.css',
  'assets/css/app.css',
  'platform/local-server/server.js'
];
let cachedLocalReleaseInfo = null;

function formatV2ReleaseVersion(seq) {
  const n = Math.max(1, Math.floor(Number(seq) || 1));
  return 'v2.' + Math.floor(n / 10) + '.' + (n % 10);
}

function countLocalComponentChanges(prevComponents, nextComponents) {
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

function resolveLocalReleaseInfo(db) {
  const overrideSha = typeof process.env.BUILD_FINGERPRINT_OVERRIDE === 'string'
    ? process.env.BUILD_FINGERPRINT_OVERRIDE.trim()
    : '';
  if (!overrideSha && cachedLocalReleaseInfo) return cachedLocalReleaseInfo;
  let hash = '';
  let seq = 0;
  let delta = 1;
  let explicitDelta = 0;
  const components = {};
  if (overrideSha) {
    const m = /^(.+?)#(\d+)$/.exec(overrideSha);
    const token = m ? m[1] : overrideSha;
    if (m) explicitDelta = Math.max(1, Math.floor(Number(m[2]) || 1));
    const parts = token.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 1) {
      parts.forEach((part, idx) => { components['override:' + idx] = part; });
    } else {
      components.override = token;
    }
    const h = crypto.createHash('sha256');
    h.update('local|' + CODE_VERSION + '|override:' + overrideSha + '|');
    hash = h.digest('hex').slice(0, 7);
  } else {
    const h = crypto.createHash('sha256');
    h.update('local|' + CODE_VERSION + '|');
    for (const rel of LOCAL_RELEASE_SURFACES) {
      try {
        const digest = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex').slice(0, 12);
        components[rel] = digest;
        h.update(rel + ':' + digest + '|');
      } catch (_) {}
    }
    const surfaceHash = h.digest('hex').slice(0, 7);
    try {
      const gitSha = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim();
      const gitCount = Number(execFileSync('git', ['rev-list', '--count', 'HEAD'], {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim());
      const headFiles = execFileSync('git', ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'], {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (headFiles.length > 0) delta = headFiles.length;
      if (/^[0-9a-f]{7,12}$/i.test(gitSha)) hash = gitSha.slice(0, 7).toLowerCase();
      if (Number.isFinite(gitCount) && gitCount > 0 && (!db || !db.runtimeReleaseTracker)) {
        seq = Math.max(1, gitCount - RELEASE_GIT_BASE_COUNT);
      }
    } catch (_) {}
    if (!hash) hash = surfaceHash;
  }
  if (!seq) {
    const tracker = (db && db.runtimeReleaseTracker && typeof db.runtimeReleaseTracker === 'object')
      ? db.runtimeReleaseTracker
      : { seq: 0, history: {}, deltas: {}, components: {} };
    tracker.history = tracker.history && typeof tracker.history === 'object' ? tracker.history : {};
    tracker.deltas = tracker.deltas && typeof tracker.deltas === 'object' ? tracker.deltas : {};
    tracker.components = tracker.components && typeof tracker.components === 'object' ? tracker.components : {};
    if (tracker.history[hash]) {
      seq = Math.max(1, Math.floor(Number(tracker.history[hash]) || 1));
      delta = Math.max(1, Math.floor(Number(tracker.deltas[hash]) || 1));
    } else {
      const prevSeq = Math.max(0, Math.floor(Number(tracker.seq) || 0));
      if (prevSeq <= 0) {
        delta = 1;
        seq = 1;
      } else if (explicitDelta > 0) {
        delta = explicitDelta;
        seq = prevSeq + delta;
      } else {
        const diffCount = countLocalComponentChanges(tracker.components, components);
        delta = diffCount > 0 ? diffCount : Math.max(1, delta);
        seq = prevSeq + delta;
      }
      tracker.seq = seq;
      tracker.history[hash] = seq;
      tracker.deltas[hash] = delta;
      tracker.components = components;
      if (db) {
        db.runtimeReleaseTracker = tracker;
        try { saveDb(db); } catch (_) {}
      }
    }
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
  if (!overrideSha) cachedLocalReleaseInfo = info;
  return info;
}

/* ---------- tiny helpers ---------- */
function nowISO() { return new Date().toISOString(); }
function reserveLocalReference(db) {
  const year = new Intl.DateTimeFormat('en', {year:'numeric',timeZone:'Asia/Kolkata'}).format(new Date());
  const prefix = 'KTM/' + year + '/Solar/';
  db.referenceCounters = db.referenceCounters || {};
  let sequence = Number(db.referenceCounters[year]) || 0;
  for (const p of db.proposals || []) {
    const ref = String(p.ref || '');
    if (ref.startsWith(prefix) && /^\d{1,9}$/.test(ref.slice(prefix.length))) sequence = Math.max(sequence, Number(ref.slice(prefix.length)));
  }
  db.referenceCounters[year] = ++sequence;
  return prefix + String(sequence).padStart(3,'0');
}

function uid(prefix) {
  return (prefix || 'id') + '_' + crypto.randomBytes(8).toString('hex');
}
/* scrypt with explicit cost — not a bare SHA hash. N=2^15 keeps local
   register/login snappy while remaining expensive for offline guessing. */
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
function hashPassword(password, salt) {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), s, 32, SCRYPT).toString('hex');
  return 'scrypt$' + s + '$' + hash;
}
function verifyPassword(password, stored) {
  const raw = String(stored || '');
  let salt, hash;
  if (raw.startsWith('scrypt$')) {
    const parts = raw.split('$');
    salt = parts[1]; hash = parts[2];
  } else {
    /* legacy salt:hash from early Phase A builds */
    const parts = raw.split(':');
    salt = parts[0]; hash = parts[1];
  }
  if (!salt || !hash) return false;
  let next;
  try {
    next = crypto.scryptSync(String(password), salt, 32, SCRYPT).toString('hex');
  } catch (_) {
    try { next = crypto.scryptSync(String(password), salt, 32).toString('hex'); }
    catch (e2) { return false; }
  }
  try {
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(next, 'hex'));
  } catch (_) {
    return false;
  }
}

/* Auth throttling: fixed IP ceiling + per-email exponential backoff.
   - Same 429 body for every blocked attempt (no username enumeration via limit).
   - Limits apply to the *attempt* path before user lookup, for any email string.
   - Successful login/register clears that email's backoff. */
const authHits = new Map();
const AUTH_429 = 'Too many sign-in attempts. Try again in a few minutes.';
function clientIp(req) {
  /* Prefer Cloudflare's verified edge header; do not trust X-Forwarded-For alone
     (it is attacker-controlled unless the edge strips/overwrites it). */
  const cf = String(req.headers['cf-connecting-ip'] || '').trim();
  if (cf) return cf;
  return req.socket.remoteAddress || 'unknown';
}
function rateBucket(key) {
  let b = authHits.get(key);
  if (!b) {
    b = { fails: 0, blockedUntil: 0 };
    authHits.set(key, b);
  }
  return b;
}
/** Returns null if allowed, or retry-after seconds if blocked. */
function authThrottleCheck(req, email) {
  const now = Date.now();
  const ipKey = 'ip:' + clientIp(req);
  const ip = rateBucket(ipKey);
  /* Sliding-ish fixed window on IP: count recent fails; hard ceiling. */
  if (!ip.windowStart || now - ip.windowStart > 15 * 60 * 1000) {
    ip.windowStart = now;
    ip.windowCount = 0;
  }
  if (ip.windowCount >= 40) {
    return Math.max(1, Math.ceil((ip.windowStart + 15 * 60 * 1000 - now) / 1000));
  }
  const em = String(email || '').trim().toLowerCase();
  if (em) {
    const eb = rateBucket('email:' + em);
    if (eb.blockedUntil && now < eb.blockedUntil) {
      return Math.max(1, Math.ceil((eb.blockedUntil - now) / 1000));
    }
  }
  return null;
}
function authThrottleFail(req, email) {
  const now = Date.now();
  const ip = rateBucket('ip:' + clientIp(req));
  if (!ip.windowStart || now - ip.windowStart > 15 * 60 * 1000) {
    ip.windowStart = now;
    ip.windowCount = 0;
  }
  ip.windowCount += 1;
  const em = String(email || '').trim().toLowerCase();
  if (!em) return;
  const eb = rateBucket('email:' + em);
  eb.fails = (eb.fails || 0) + 1;
  /* Exponential backoff after the 5th failure: 2s, 4s, 8s… capped at 15 min.
     Early failures stay fast so a typo does not lock a real user out. */
  if (eb.fails >= 5) {
    const exp = Math.min(15 * 60, Math.pow(2, Math.min(eb.fails - 4, 10)));
    eb.blockedUntil = now + exp * 1000;
  }
}
function authThrottleSuccess(email) {
  const em = String(email || '').trim().toLowerCase();
  if (!em) return;
  authHits.delete('email:' + em);
}
function sendAuthLimited(res, retryAfterSec) {
  return sendJson(res, 429, { error: AUTH_429 }, {
    'Retry-After': String(Math.max(1, retryAfterSec || 60))
  });
}

/* 3-attempt password gate before assigning Owner/Admin role, persisted in
   db.role_auth_throttles so restarting or refreshing preserves the lock.
   Verifies against a dedicated role authorization password hash (db.role_elevate_pw_hash
   -> env override -> initial salted scrypt hash), changeable via
   `POST /api/team/role-auth-password` (e.g. from DevTools Console). */
const ROLE_AUTH_MAX_ATTEMPTS = 3;
const ROLE_AUTH_LOCK_MS = 15 * 60 * 1000;
const DEFAULT_ROLE_AUTH_HASH = 'scrypt$01cb7f9fe5c91b01ad2d9c09c2ca8cd5$87dfaf992eca99c922cc6fcc89d73a76690d79252bb08b86b1d0b4c77233c19c';
function getRoleAuthExpected(db) {
  if (db && db.role_elevate_pw_hash) return { kind: 'hash', value: String(db.role_elevate_pw_hash) };
  if (process.env.ROLE_ELEVATE_PASSWORD_HASH) return { kind: 'hash', value: String(process.env.ROLE_ELEVATE_PASSWORD_HASH) };
  if (process.env.ROLE_ELEVATE_PASSWORD) return { kind: 'plain', value: String(process.env.ROLE_ELEVATE_PASSWORD) };
  return { kind: 'hash', value: DEFAULT_ROLE_AUTH_HASH };
}
function matchPlainTimingSafe(a, b) {
  const ha = crypto.createHash('sha256').update(String(a || '')).digest();
  const hb = crypto.createHash('sha256').update(String(b || '')).digest();
  return crypto.timingSafeEqual(ha, hb);
}
function getRoleAuthStatus(db, actor) {
  const map = (db && db.role_auth_throttles) || {};
  const id = String((actor && actor.id) || 'anon');
  const row = map[id];
  const now = Date.now();
  if (row && row.blocked_until && now < row.blocked_until) {
    const retryAfter = Math.max(1, Math.ceil((row.blocked_until - now) / 1000));
    return { locked: true, attemptsRemaining: 0, retryAfter, fails: ROLE_AUTH_MAX_ATTEMPTS };
  }
  if (row && row.blocked_until && now >= row.blocked_until) {
    delete map[id];
    saveDb(db);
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
function verifyRoleElevatePassword(db, req, actor, confirmPassword) {
  db.role_auth_throttles = db.role_auth_throttles || {};
  const status = getRoleAuthStatus(db, actor);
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
  const id = String((actor && actor.id) || 'anon');
  const expected = getRoleAuthExpected(db);
  const matched = expected.kind === 'plain'
    ? matchPlainTimingSafe(pw, expected.value)
    : verifyPassword(pw, expected.value);
  if (matched) {
    delete db.role_auth_throttles[id];
    saveDb(db);
    return { ok: true };
  }
  const fails = status.fails + 1;
  const remaining = Math.max(0, ROLE_AUTH_MAX_ATTEMPTS - fails);
  const locked = fails >= ROLE_AUTH_MAX_ATTEMPTS;
  db.role_auth_throttles[id] = {
    fails: locked ? ROLE_AUTH_MAX_ATTEMPTS : fails,
    blocked_until: locked ? Date.now() + ROLE_AUTH_LOCK_MS : 0
  };
  if (locked) {
    logActivity(db, req, actor, 'role.auth_locked', 'user', actor.id, actor.name,
      'Role elevation locked after 3 failed password attempts');
    saveDb(db);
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
  logActivity(db, req, actor, 'role.auth_failed', 'user', actor.id, actor.name,
    'Failed role elevation password (' + remaining + ' attempt(s) left)');
  saveDb(db);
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

/* --- Password recovery: throttles, delivery, template ---------------------
   Mirrors the Worker. The recovery budget is SEPARATE from the sign-in one on
   purpose: a recovery request is not a sign-in failure, so counting it in
   `fails` would lock a real user out, and neither budget should be able to
   starve the other. Same scopes the Worker uses (`recovery:*`, `recovery-ip:*`,
   `recovery-issued:*`), held in memory here because the local server has no D1. */
const recoveryHits = new Map();
function recoveryBucket(key) {
  let b = recoveryHits.get(key);
  if (!b) {
    b = { windowStart: 0, windowCount: 0, blockedUntil: 0 };
    recoveryHits.set(key, b);
  }
  return b;
}
/** Returns null if allowed, or retry-after seconds if blocked. */
function recoveryThrottleCheck(req, email) {
  const now = Date.now();
  const ip = recoveryBucket('recovery-ip:' + clientIp(req));
  if (ip.windowStart && now - ip.windowStart <= RECOVERY_PER_IP_WINDOW_MS && ip.windowCount >= RECOVERY_PER_IP_MAX) {
    return Math.max(1, Math.ceil((ip.windowStart + RECOVERY_PER_IP_WINDOW_MS - now) / 1000));
  }
  const em = String(email || '').trim().toLowerCase();
  if (em) {
    const eb = recoveryBucket('recovery:' + em);
    if (eb.windowStart && now - eb.windowStart <= RECOVERY_PER_EMAIL_WINDOW_MS && eb.windowCount >= RECOVERY_PER_EMAIL_MAX) {
      return Math.max(1, Math.ceil((eb.windowStart + RECOVERY_PER_EMAIL_WINDOW_MS - now) / 1000));
    }
  }
  return null;
}
function recoveryThrottleHit(req, email) {
  const now = Date.now();
  const keys = [['recovery-ip:' + clientIp(req), RECOVERY_PER_IP_WINDOW_MS]];
  const em = String(email || '').trim().toLowerCase();
  if (em) keys.push(['recovery:' + em, RECOVERY_PER_EMAIL_WINDOW_MS]);
  for (const [key, windowMs] of keys) {
    const b = recoveryBucket(key);
    if (!b.windowStart || now - b.windowStart > windowMs) { b.windowStart = now; b.windowCount = 0; }
    b.windowCount += 1;
  }
}
function sendRecoveryLimited(res, retryAfterSec) {
  return sendJson(res, 429, { error: RECOVERY_429 }, {
    'Retry-After': String(Math.max(1, retryAfterSec || 60))
  });
}
/* Every recovery route starts here, and it runs BEFORE the account lookup and
   BEFORE the throttle. Two consequences that both matter: a deployment with no
   delivery channel answers the same way for every address, and it does exactly
   the same amount of work for each — so neither the status nor the effort spent
   can be used to probe which addresses exist. Matches the Worker. */
function recoveryUnavailable(res) {
  return sendJson(res, 503, {
    error: 'Self-service password recovery is unavailable. Contact your company administrator to arrange identity-verified assistance. No recovery email has been sent.',
    code: 'RECOVERY_UNAVAILABLE'
  });
}
function recoveryConfigured() {
  return Boolean(String(process.env.SMTP_PASSWORD || '').replace(/\s+/g, ''));
}
/* Compare two fixed-length hex digests without leaking how far along they are. */
function hexEqual(a, b) {
  const x = Buffer.from(String(a || ''), 'hex');
  const y = Buffer.from(String(b || ''), 'hex');
  if (x.length !== y.length || x.length === 0) return false;
  try { return crypto.timingSafeEqual(x, y); } catch (_) { return false; }
}

/* A rejected code looks the SAME whether the address has no account, or the
   code is wrong, expired, already used, or out of attempts. One string for all
   five, so nothing about the reply distinguishes them. Matches the Worker. */
const RESET_REJECTED = {
  error: 'That code is invalid or has expired. Request a new one.',
  code: 'CODE_INVALID'
};
function findActiveReset(db, userId) {
  const now = Date.now();
  return (db.password_resets || []).find((r) =>
    r.user_id === userId && !r.used_at && Date.parse(r.expires_at) > now) || null;
}
/* Counting a miss against the ACTIVE code (when there is one) is what stops
   1e6 combinations being ground through inside the 10-minute window. An address
   with no account has no code to count against, which costs nothing: the reply
   is identical either way. This only records the miss — it never writes to the
   socket, so a rejected path sends exactly one response. */
function countResetMiss(db, email) {
  const em = String(email || '').trim().toLowerCase();
  const userRow = em ? (db.users || []).find((u) => String(u.email || '').toLowerCase() === em) : null;
  if (!userRow) return;
  const active = findActiveReset(db, userRow.id);
  if (active) {
    const tries = (Number(active.attempts) || 0) + 1;
    active.attempts = tries;
    // Five misses void the code.
    if (tries >= OTP_MAX_ATTEMPTS) active.used_at = nowISO();
  }
  saveDb(db);
}
/* One gate behind BOTH verify-code and reset-password, so the two can never
   drift into accepting different things. Returns { user, row } on success or
   { rejected: <payload> } on failure — the CALLER sends the reply. Note the
   Worker's twin returns a ready Response instead, because json() hands one back
   while sendJson() writes directly; keeping the write on one side of that
   boundary is what stops a rejected path writing twice. */
function checkResetCode(db, email, code) {
  const em = String(email || '').trim().toLowerCase();
  const shaped = String(code || '').replace(/\s+/g, '');
  const miss = () => { countResetMiss(db, em); return { rejected: RESET_REJECTED }; };
  if (!em || shaped.length !== 6 || !/^\d{6}$/.test(shaped)) return miss();
  const user = (db.users || []).find((u) => String(u.email || '').toLowerCase() === em);
  if (!user) return miss();
  const row = findActiveReset(db, user.id);
  if (!row) return miss();
  if ((Number(row.attempts) || 0) >= OTP_MAX_ATTEMPTS) return miss();
  if (!hexEqual(row.code_hash, hashToken(shaped))) return miss();
  return { user, row };
}

function mailEsc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
/* RFC 2047 PERMITS an encoded-word, and its §6.2 asks you not to use one where
   US-ASCII would do the job. Encoding an all-ASCII subject anyway drops a
   base64 blob into the one header a reader glances at first — the shape a
   filter associates with a message that is hiding something. So encode only
   what cannot travel as it stands: a plain subject goes out plain. */
function encodeSubject(s) {
  const str = String(s);
  if (/^[\x20-\x7e]*$/.test(str)) return str;
  return '=?UTF-8?B?' + Buffer.from(str, 'utf8').toString('base64') + '?=';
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

/* Minimal SMTP submission client: Gmail on 465 with implicit TLS (port 25 is
   blocked by the platform and is not used here either). The From address is the
   company mailbox, which Google owns — a third-party relay cannot send AS a
   gmail.com address, because SPF would not align and Google would reject or
   spam it.

   Returns { ok: true } or { ok: false, reason }. The reason is for logs and
   /api/health only; it is never echoed to a caller, because a delivery-specific
   error would only ever fire for real accounts and would become an oracle. */
/* RFC 5322 requires a Date, and most filters treat a message without one —
   or without a Message-ID — as forged. Both are exactly the kind of omission
   that sends a legitimate code to Spam. The zone is written +0000 rather than
   the "GMT" toUTCString emits, because GMT is the obsolete form. */
function mailDate() {
  return new Date().toUTCString().replace(/GMT$/, '+0000');
}
function mailMessageId() {
  return crypto.randomBytes(12).toString('hex') + '.' + Date.now().toString(36) + '@gmail.com';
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
async function smtpSend(toAddress, subject, htmlBody, origin) {
  const user = String(process.env.SMTP_USER || '').trim() || RECOVERY_MAIL_FROM;
  /* Every whitespace is removed, not just the ends: Gmail shows an App
     Password as four groups of four (abcd efgh ijkl mnop) and people paste it
     exactly as shown, so an inner space would otherwise reach AUTH LOGIN and
     fail there with an unhelpful 535. The groups are purely visual — the
     credential is the sixteen characters. */
  const pass = String(process.env.SMTP_PASSWORD || '').replace(/\s+/g, '');
  if (!pass) return { ok: false, reason: 'SMTP_PASSWORD is not configured' };
  const to = String(toAddress || '').trim();
  if (!to) return { ok: false, reason: 'no recipient' };

  /* Inline the logo, opportunistically. The HTML is written against a remote
     URL so that it stands entirely on its own; only when the bytes are
     genuinely in hand does the src become a cid: reference and the image ride
     along as a related part. Every failure path leaves the message exactly as
     it was, because a logo is never worth losing the code over. */
  let html = htmlBody;
  let related = null;
  try {
    const full = path.join(ROOT, LOGO_PATH.replace(/^\//, ''));
    const bytes = fs.existsSync(full) ? fs.readFileSync(full) : null;
    if (bytes && bytes.length) {
      const inlined = htmlBody.replace(
        /(<img[^>]*\bsrc=")[^"]*ktm-logo-light\.png(")/,
        '$1cid:' + LOGO_CID + '$2'
      );
      if (inlined !== htmlBody) {
        html = inlined;
        related = [{ cid: LOGO_CID, type: 'image/png', data: bytes.toString('base64') }];
      }
    }
  } catch (_) { /* keep the remote URL */ }

  let socket = null;
  try {
    socket = await new Promise((resolve, reject) => {
      const s = tls.connect({ host: 'smtp.gmail.com', port: 465, servername: 'smtp.gmail.com' });
      const onErr = (e) => reject(e);
      s.once('error', onErr);
      s.once('secureConnect', () => { s.removeListener('error', onErr); resolve(s); });
      /* Idle timeout: fires when the PEER goes silent for 20s (it resets on
         every received byte), which is exactly the hang a fixed deadline misses. */
      s.setTimeout(20000, () => s.destroy(new Error('SMTP timed out')));
    });
    socket.setNoDelay(true);

    const queue = [];
    let pending = '';
    let finished = false;
    let notify = null;
    const wake = () => { const n = notify; notify = null; if (n) n(); };
    socket.on('data', (d) => {
      pending += d.toString('utf8');
      let i;
      while ((i = pending.indexOf('\n')) >= 0) {
        queue.push(pending.slice(0, i).replace(/\r$/, ''));
        pending = pending.slice(i + 1);
      }
      wake();
    });
    const end = () => { finished = true; wake(); };
    socket.on('end', end);
    socket.on('close', end);
    socket.on('error', end);

    async function readLine() {
      for (;;) {
        if (queue.length) return queue.shift();
        if (finished) throw new Error('SMTP connection closed by peer');
        // Register first, then re-check: data can land between the check above
        // and subscribing, and without the re-check that race hangs forever.
        await new Promise((r) => {
          notify = r;
          if (queue.length || finished) { notify = null; r(); }
        });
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
      return { code: parseInt(lines[0].slice(0, 3), 10), text: lines.join(' | ') };
    }
    const write = (cmd) => new Promise((resolve, reject) => {
      socket.write(cmd + '\r\n', (e) => (e ? reject(e) : resolve()));
    });
    async function expect(cmd, want) {
      await write(cmd);
      const r = await readReply();
      if (r.code !== want) {
        throw new Error(String(cmd).split(' ')[0] + ' refused: ' + r.text.slice(0, 200));
      }
      return r;
    }

    const banner = await readReply();
    if (banner.code !== 220) throw new Error('no SMTP banner: ' + banner.text.slice(0, 160));
    /* Mirrors the Worker: the client name is echoed verbatim into the
       "Received: from ..." line, and `localhost` reads the way a broken laptop
       script reads — every filter knows that name. */
    await expect('EHLO cloud.ktmenergyexperts.co.in', 250);
    await expect('AUTH LOGIN', 334);
    await expect(Buffer.from(user, 'utf8').toString('base64'), 334);
    await expect(Buffer.from(pass, 'utf8').toString('base64'), 235);
    await expect('MAIL FROM:<' + user + '>', 250);
    await expect('RCPT TO:<' + to + '>', 250);
    await expect('DATA', 354);

    /* Dot-stuffing: a body line starting with "." would otherwise end the
       message early. Normalise to CRLF, which SMTP requires.
       multipart/alternative, plain FIRST: an HTML-only message is one of the
       oldest spam signals there is, and the plain part is what a filter reads
       to decide what this even is. Date and Message-ID go in the headers for
       the same reason — a legitimate code should not look forged.
       When related parts are supplied the alternatives nest INSIDE a
       multipart/related, which is the only place a cid: image may legally
       live. With none, this is byte-for-byte the plain alternative. */
    const outer = '----=_Part_' + crypto.randomBytes(12).toString('hex');
    const alt = '----=_Part_' + crypto.randomBytes(12).toString('hex');
    const onePart = (label, value) => [
      '--' + alt,
      'Content-Type: ' + label + '; charset=UTF-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      String(value).replace(/\r\n?/g, '\n').replace(/\n+$/, '')
    ].join('\n');
    const alternatives = [
      onePart('text/plain', htmlToText(html)),
      '',
      onePart('text/html', html),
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
    const message = [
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
    await write(message);
    const accepted = await readReply();
    if (accepted.code !== 250) throw new Error('message rejected: ' + accepted.text.slice(0, 200));
    try { await write('QUIT'); } catch (_) { /* closing anyway */ }
    return { ok: true, inlined: !!related, logo: related ? related[0].data.length : 0, wire: message.length };
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e).slice(0, 300) };
  } finally {
    try { if (socket) socket.destroy(); } catch (_) { /* already closed */ }
  }
}
function proposalRevision(row) {
  const n = Number(row && row.revision);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
}
function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}
function hashToken(raw) {
  return sha256Hex(String(raw || ''));
}

/* ---------- Activity Logging (file-backed) ---------- */
function logActivity(db, req, actor, action, targetType, targetId, targetName, detail) {
  if (!db.activity_logs) db.activity_logs = [];
  db.activity_logs.unshift({
    id: uid('act'),
    actor_id: actor ? actor.id : '',
    actor_name: actor ? actor.name : 'System',
    actor_email: actor ? actor.email : '',
    action,
    target_type: targetType || '',
    target_id: targetId || '',
    target_name: targetName || '',
    detail: detail || '',
    ip: (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(),
    created_at: nowISO()
  });
  /* Keep last 500 entries to bound file size. */
  if (db.activity_logs.length > 500) db.activity_logs.length = 500;
  touchSyncState(db, 'activity');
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
  return proposalPortalSlug(row) + tag + '-' + crypto.randomBytes(20).toString('hex');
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
  const out = {
    id: t.id,
    versionId: t.version_id,
    proposalId: t.proposal_id,
    label: t.label || '',
    proposalFormat,
    expiresAt: t.expires_at || null,
    revokedAt: t.revoked_at || null,
    createdAt: t.created_at,
    firstOpenedAt: t.first_opened_at || null,
    lastOpenedAt: t.last_opened_at || null,
    openCount: t.open_count || 0,
    active: !t.revoked_at && (!t.expires_at || Date.parse(t.expires_at) > Date.now()),
    portalPath: '/portal.html?t='
  };
  if (rawToken) {
    out.token = rawToken;
    out.portalPath = '/portal.html?t=' + encodeURIComponent(rawToken);
  }
  return out;
}
function customerSnapshotFromProposal(row) {
  let form = {}, content = null, projectImages = null, pageImages = null, options = [];
  try { form = JSON.parse(row.form_json || '{}'); } catch (_) {}
  try { content = row.content_json ? JSON.parse(row.content_json) : null; } catch (_) {}
  try { projectImages = row.project_images_json ? JSON.parse(row.project_images_json) : null; } catch (_) {}
  try { pageImages = row.page_images_json ? JSON.parse(row.page_images_json) : null; } catch (_) {}
  try { options = JSON.parse(row.options_json || '[]'); } catch (_) {}
  /* Never expose internal staff fields in a frozen customer snapshot. */
  const safeForm = Object.assign({}, form);
  delete safeForm.internalNotes;
  delete safeForm.staffNotes;
  delete safeForm.costMargin;
  delete safeForm.marginPct;
  return {
    schema: 1,
    publishedAt: nowISO(),
    ref: row.ref || safeForm.propRef || '',
    versionLabel: row.version_label || safeForm.propVersion || '1.0',
    statusAtPublish: row.status || 'draft',
    form: safeForm,
    content,
    projectImages,
    pageImages,
    options,
    capacity: row.capacity || safeForm.capacity || '',
    customerName: row.customer_name || safeForm.custName || ''
  };
}
function findTokenByRaw(db, raw) {
  if (!raw || String(raw).length < 20) return null;
  const h = hashToken(raw);
  return (db.tokens || []).find((t) => t.token_hash === h) || null;
}
function tokenIsActive(t) {
  if (!t) return false;
  if (t.revoked_at) return false;
  if (t.expires_at && Date.parse(t.expires_at) <= Date.now()) return false;
  return true;
}
function recordEvent(db, partial) {
  const ev = {
    id: uid('evt'),
    token_id: partial.token_id || null,
    version_id: partial.version_id || null,
    proposal_id: partial.proposal_id || null,
    owner_id: partial.owner_id || null,
    event_type: partial.event_type || 'unknown',
    meta_json: JSON.stringify(partial.meta || {}),
    created_at: nowISO()
  };
  db.events.push(ev);
  return ev;
}
function parseExpiryDays(body) {
  if (body && body.expiresAt) {
    const t = Date.parse(body.expiresAt);
    if (Number.isFinite(t) && t > Date.now()) return new Date(t).toISOString();
  }
  let days = body && body.expiresInDays != null ? Number(body.expiresInDays) : 30;
  if (!Number.isFinite(days) || days <= 0) days = 30;
  if (days > 365) days = 365;
  return new Date(Date.now() + days * 864e5).toISOString();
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
    /* Honest capability flags — UI must not invent delivery for manual channels */
    canConfirmDelivery: s.provider !== 'manual' && s.state === 'submitted_to_provider',
    deliveryIsVerified: s.state === 'delivered' && !!s.delivered_at && s.provider !== 'manual'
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

const NOTIFY_KINDS = {
  link_opened: { title: 'Proposal link opened', priority: 'normal' },
  suspected_prefetch: { title: 'Link preview / bot (not a confirmed open)', priority: 'low' },
  pdf_download_requested: { title: 'PDF download requested', priority: 'normal' },
  survey_requested: { title: 'Customer requested a survey / review', priority: 'high' },
  interest_recorded: { title: 'Customer interest recorded', priority: 'high' },
  share_clicked: { title: 'Share flow started', priority: 'low' },
  version_published: { title: 'Version published', priority: 'low' },
  link_revoked: { title: 'Customer link revoked', priority: 'normal' },
  task_due: { title: 'Follow-up due', priority: 'high' },
  task_overdue: { title: 'Follow-up overdue', priority: 'high' }
};

function pushNotification(db, partial) {
  const n = {
    id: uid('ntf'),
    owner_id: partial.owner_id,
    proposal_id: partial.proposal_id || null,
    event_id: partial.event_id || null,
    kind: partial.kind || 'info',
    title: String(partial.title || 'Notification').slice(0, 200),
    body: String(partial.body || '').slice(0, 500),
    read_at: null,
    created_at: nowISO()
  };
  db.notifications.push(n);
  /* Keep the newest 500 per owner to bound local JSON size. */
  const mine = db.notifications.filter((x) => x.owner_id === n.owner_id);
  if (mine.length > 500) {
    const drop = new Set(
      mine.slice().sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
        .slice(0, mine.length - 500).map((x) => x.id)
    );
    db.notifications = db.notifications.filter((x) => !drop.has(x.id));
  }
  return n;
}

function publicNotification(n) {
  return {
    id: n.id,
    proposalId: n.proposal_id || null,
    eventId: n.event_id || null,
    kind: n.kind,
    title: n.title,
    body: n.body,
    readAt: n.read_at || null,
    createdAt: n.created_at,
    unread: !n.read_at
  };
}

function publicTask(t) {
  if (taskCore) return taskCore.publicTaskRow(t);
  const due = t.due_at ? Date.parse(t.due_at) : null;
  const overdue = t.status === 'open' && due != null && due < Date.now();
  return {
    id: t.id,
    proposalId: t.proposal_id || null,
    title: t.title || '',
    notes: t.notes || '',
    dueAt: t.due_at || null,
    status: t.status || 'open',
    overdue: !!overdue,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
    completedAt: t.completed_at || null
  };
}

function proposalQuotedValue(row) {
  let form = (row && row.form && typeof row.form === 'object') ? row.form : null;
  if (!form) {
    form = {};
    try { form = JSON.parse(row.form_json || '{}'); } catch (_) {}
  }
  const keys = ['netInvestment', 'totalInvestment', 'projectCost', 'quotedValue', 'investment', 'systemCost', 'grossCost', 'priceTotal'];
  for (let i = 0; i < keys.length; i++) {
    const n = Number(form[keys[i]]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  const cap = Number(row.capacity || form.capacity || 0);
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
  let form = (row && row.form && typeof row.form === 'object') ? row.form : null;
  if (!form) {
    form = {};
    try { form = JSON.parse(row.form_json || '{}'); } catch (_) {}
  }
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

const DEFAULT_PROPOSALS_DRIVE_FOLDER_ID = '18_whN5mLdMVXkxyA03WHxXQBACVn2006';
const DEFAULT_PROPOSALS_DRIVE_FOLDER_URL = 'https://drive.google.com/drive/folders/18_whN5mLdMVXkxyA03WHxXQBACVn2006?usp=sharing';

function parseProposalsDriveFolderInputLocal(raw) {
  const s = String(raw || '').trim();
  if (!s) return { folderId: DEFAULT_PROPOSALS_DRIVE_FOLDER_ID, folderUrl: DEFAULT_PROPOSALS_DRIVE_FOLDER_URL };
  const m = s.match(/\/folders\/([A-Za-z0-9_-]{12,120})/) || s.match(/[?&]id=([A-Za-z0-9_-]{12,120})/);
  if (m && m[1]) return { folderId: m[1], folderUrl: 'https://drive.google.com/drive/folders/' + m[1] + '?usp=sharing' };
  if (/^[A-Za-z0-9_-]{12,120}$/.test(s)) return { folderId: s, folderUrl: 'https://drive.google.com/drive/folders/' + s + '?usp=sharing' };
  return null;
}

function formatIstDateDDMMYYYYLocal(dateInput) {
  const d = dateInput ? new Date(dateInput) : new Date();
  const valid = Number.isFinite(d.getTime()) ? d : new Date();
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric'
    }).formatToParts(valid);
    const dd = (parts.find((p) => p.type === 'day') || {}).value || '01';
    const mm = (parts.find((p) => p.type === 'month') || {}).value || '01';
    const yyyy = (parts.find((p) => p.type === 'year') || {}).value || '2026';
    return dd + '-' + mm + '-' + yyyy;
  } catch (_) {
    const ist = new Date(valid.getTime() + 330 * 60 * 1000);
    return [String(ist.getUTCDate()).padStart(2, '0'), String(ist.getUTCMonth() + 1).padStart(2, '0'), String(ist.getUTCFullYear())].join('-');
  }
}

function cleanDrivePartLocal(raw, fallback, maxLen = 48) {
  const cleaned = String(raw || '').replace(/[\/\\:*?"<>|_]+/g, ' ').replace(/\s+/g, ' ').replace(/^[.\s-]+|[.\s-]+$/g, '').slice(0, maxLen).trim();
  return cleaned || fallback;
}

function extractDriveLocationLocal(raw) {
  const src = String(raw || '').replace(/\b\d{6}\b/g, ' ').replace(/[\/\\:*?"<>|_]+/g, ' ').trim();
  if (!src) return 'Location NA';
  const chunks = src.split(/[,;\n]+/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  let picked = src;
  if (chunks.length >= 2) {
    const filtered = chunks.filter((c) => !/^(india|maharashtra|gujarat|karnataka|rajasthan|mp|up)$/i.test(c));
    const use = filtered.length ? filtered.slice(-2) : chunks.slice(-2);
    picked = use.join(' ');
  }
  return cleanDrivePartLocal(picked, 'Location NA', 40);
}

function formatDriveKwLocal(raw) {
  const n = Number(String(raw ?? '').replace(/[^0-9.]/g, ''));
  if (!Number.isFinite(n) || n <= 0) return '0kW';
  return String(Math.round(n * 100) / 100) + 'kW';
}

function buildProposalDriveFileNameLocal(form, proposal, dateOverride) {
  const f = form && typeof form === 'object' ? form : {};
  const cust = cleanDrivePartLocal(f.custName || (proposal && (proposal.customer_name || proposal.customer)) || '', 'Untitled Customer', 48);
  const loc = extractDriveLocationLocal(f.custAddress || f.siteGeoName || f.city || f.siteAddress || '');
  const kw = formatDriveKwLocal(f.capacity != null && f.capacity !== '' ? f.capacity : (proposal && proposal.capacity));
  const dt = dateOverride && /^\d{2}-\d{2}-\d{4}$/.test(String(dateOverride)) ? String(dateOverride) : formatIstDateDDMMYYYYLocal();
  return cust + '_' + loc + '_' + kw + '_' + dt + '.pdf';
}

function getProposalsDriveConfigLocal(db) {
  const settings = (db.workspace_settings && db.workspace_settings.proposals_drive_config_v1) || null;
  const parsed = parseProposalsDriveFolderInputLocal((settings && (settings.folderUrl || settings.folderId)) || process.env.PROPOSALS_DRIVE_FOLDER_ID || DEFAULT_PROPOSALS_DRIVE_FOLDER_ID)
    || { folderId: DEFAULT_PROPOSALS_DRIVE_FOLDER_ID, folderUrl: DEFAULT_PROPOSALS_DRIVE_FOLDER_URL };
  return {
    folderId: parsed.folderId,
    folderUrl: parsed.folderUrl,
    autoSync: settings && typeof settings.autoSync === 'boolean' ? settings.autoSync : true,
    relayUrl: String((settings && settings.relayUrl) || process.env.DRIVE_PROPOSALS_RELAY_URL || '').trim()
  };
}


function roleRank(role) {
  if (role === 'admin') return 5;
  if (role === 'owner') return 4;
  if (role === 'manager') return 3;
  if (role === 'sales' || role === 'production' || role === 'site_engineer') return 2;
  if (role === 'viewer') return 1;
  return 0;
}

function requireRole(user, minRole) {
  return roleRank(permissionRole(user)) >= roleRank(minRole);
}

/** Notify owner when a customer-facing event is worth a follow-up. */
function notifyFromPortalEvent(db, ev) {
  if (!ev || !ev.owner_id) return null;
  const skip = { suspected_prefetch: true };
  if (skip[ev.event_type]) return null;
  const kindMeta = NOTIFY_KINDS[ev.event_type];
  if (!kindMeta) return null;
  /* Only first confirmed open gets a notification — not every refresh. */
  if (ev.event_type === 'link_opened') {
    let meta = {};
    try { meta = JSON.parse(ev.meta_json || '{}'); } catch (_) {}
    if (meta.openCount && Number(meta.openCount) > 1) return null;
  }
  const prop = (db.proposals || []).find((p) => p.id === ev.proposal_id);
  const who = prop ? (prop.customer_name || prop.ref || 'a proposal') : 'a proposal';
  return pushNotification(db, {
    owner_id: ev.owner_id,
    proposal_id: ev.proposal_id || null,
    event_id: ev.id,
    kind: ev.event_type,
    title: kindMeta.title,
    body: who + (prop && prop.ref ? ' · ' + prop.ref : '')
  });
}
function ensureData() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_PATH)) {
    fs.writeFileSync(DB_PATH, JSON.stringify({
      users: [], sessions: [], customers: [], proposals: [],
      versions: [], tokens: [], events: [], sends: [],
      notifications: [], tasks: [], password_resets: []
    }, null, 2));
  }
}
function loadDb() {
  ensureData();
  const db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
  if (!Array.isArray(db.versions)) db.versions = [];
  if (!Array.isArray(db.tokens)) db.tokens = [];
  if (!Array.isArray(db.events)) db.events = [];
  if (!Array.isArray(db.sends)) db.sends = [];
  if (!Array.isArray(db.notifications)) db.notifications = [];
  if (!Array.isArray(db.tasks)) db.tasks = [];
  if (!Array.isArray(db.password_resets)) db.password_resets = [];
  if (!Array.isArray(db.gallery)) db.gallery = [];
  if (!Array.isArray(db.users)) db.users = [];
  if (!Array.isArray(db.sessions)) db.sessions = [];
  if (!Array.isArray(db.customers)) db.customers = [];
  if (!Array.isArray(db.proposals)) db.proposals = [];
  if (!Array.isArray(db.amc_contracts)) db.amc_contracts = [];
  if (!Array.isArray(db.amc_tasks)) db.amc_tasks = [];
  if (!Array.isArray(db.amc_work_entries)) db.amc_work_entries = [];
  if (!Array.isArray(db.amc_audit_logs)) db.amc_audit_logs = [];
  if (!db.app_settings || typeof db.app_settings !== 'object') db.app_settings = {};
  if (!db.ars_access || typeof db.ars_access !== 'object') db.ars_access = { departments: {}, individuals: {}, updatedAt: null };
  if (!db.sync_state || typeof db.sync_state !== 'object') db.sync_state = { seq: 0, updatedAt: null, scopes: {} };
  return db;
}
function passwordPolicyError(password) {
  const p = String(password || '');
  if (p.length < 8) return 'Password must be at least 8 characters';
  if (p.length > 128) return 'Password must be at most 128 characters';
  if (/\s/.test(p)) return 'Password cannot contain spaces';
  /* Mixed characters (owner request, 2026-10-10): at least TWO of lowercase /
     uppercase / digits / symbols. Set-password paths only, never sign-in. */
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(p)).length;
  if (classes < 2) return 'Password must mix at least two of: lowercase, uppercase, digits, symbols';
  return null;
}
function revokeUserSessions(db, userId, keepToken) {
  const before = (db.sessions || []).length;
  db.sessions = (db.sessions || []).filter((s) => {
    if (s.user_id !== userId) return true;
    if (keepToken && s.token === keepToken) return true;
    return false;
  });
  return Math.max(0, before - db.sessions.length);
}
/* Issue a fresh code: voids any previous unused one for that user and stores
   only its hash. `resendCount` is how many times this recovery attempt has
   already been re-issued AFTER the first code (0 on the first). */
function issuePasswordReset(db, user, resendCount) {
  const now = nowISO();
  (db.password_resets || []).forEach((r) => {
    if (r.user_id === user.id && !r.used_at) r.used_at = now;
  });
  /* 6 numeric digits: the code is read off a screen and typed back in, so hex
     would be slower to enter and easier to mistype. */
  const raw = String(crypto.randomBytes(4).readUInt32BE(0) % 1000000).padStart(6, '0');
  const row = {
    id: uid('rst'),
    user_id: user.id,
    code_hash: hashToken(raw),
    expires_at: new Date(Date.now() + OTP_TTL_MS).toISOString(),
    used_at: null,
    resend_count: Number.isFinite(resendCount) && resendCount > 0 ? Math.floor(resendCount) : 0,
    attempts: 0,
    created_at: now
  };
  db.password_resets.push(row);
  return raw;
}
function saveDb(db) {
  ensureData();
  const tmp = DB_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_PATH);
}
async function getExcelProductCatalogLocal(force) {
  const db = loadDb();
  const cache = db.excelProductCatalog || null;
  const configured = !!((process.env.GOOGLE_DRIVE_PRODUCT_CATALOG_FILE_ID || process.env.GOOGLE_DRIVE_MODULE_CATALOG_FILE_ID || process.env.GOOGLE_DRIVE_CATALOGUE_FILE_ID) && process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON);
  const rawTtl = Number(process.env.EXCEL_CATALOG_SYNC_TTL_SECONDS);
  const ttl = (Number.isFinite(rawTtl) ? Math.min(3600, Math.max(30, rawTtl)) : 300) * 1000;
  const age = cache ? Date.now() - Date.parse(cache.checkedAt || '') : Infinity;
  const bodyFor = (value, stale, warning) => ({
    source: 'excel', modules: value.modules || [], inverters: value.inverters || [],
    cables: value.cables || [], protection: value.protection || [], rowCount: value.rowCount || 0,
    rowCounts: value.rowCounts || {}, rejectedRows: value.rejectedRows || 0,
    rejectedRowsBySheet: value.rejectedRowsBySheet || {}, sheets: value.sheets || {},
    sourceFileName: value.fileName || 'Connected Excel workbook',
    fileModifiedAt: value.fileModifiedAt || '', syncedAt: value.syncedAt || '',
    checkedAt: value.checkedAt || '', stale: stale === true, warning: warning || ''
  });
  if (!force && cache && Number.isFinite(age) && age < ttl) return { status: 200, body: bodyFor(cache, false, '') };
  if (!configured) {
    if (cache) return { status: 200, body: bodyFor(cache, true, 'Excel sync is not configured; showing the last saved workbook snapshot.') };
    return { status: 503, body: { error: 'Excel catalogue is not connected yet.', code: 'EXCEL_SYNC_NOT_CONFIGURED' } };
  }
  try {
    const { syncModuleCatalogFromDrive } = await import('../cloudflare/src/excel-module-catalog.mjs');
    const result = await syncModuleCatalogFromDrive(process.env, { previous: cache ? {
      fileId: cache.fileId, fileModifiedAt: cache.fileModifiedAt, fileChecksum: cache.fileChecksum
    } : null });
    if (result.unchanged && cache) {
      cache.checkedAt = result.checkedAt || nowISO();
      db.excelProductCatalog = cache;
      saveDb(db);
      return { status: 200, body: bodyFor(cache, false, '') };
    }
    const next = {
      fileId: result.fileId, fileName: result.fileName || 'Solar_EPC_Software_FINAL_v0.2.xlsm',
      fileModifiedAt: result.fileModifiedAt || '', fileChecksum: result.fileChecksum || '',
      syncedAt: result.syncedAt || nowISO(), checkedAt: result.checkedAt || nowISO(),
      rowCount: Number(result.rowCount) || 0, rowCounts: result.rowCounts || {},
      rejectedRows: Number(result.rejectedRows) || 0, rejectedRowsBySheet: result.rejectedRowsBySheet || {},
      sheets: result.sheets || {}, modules: result.modules || [], inverters: result.inverters || [],
      cables: result.cables || [], protection: result.protection || []
    };
    db.excelProductCatalog = next;
    saveDb(db);
    return { status: 200, body: bodyFor(next, false, '') };
  } catch (error) {
    const code = String(error && error.code || 'EXCEL_SYNC_FAILED');
    const message = code === 'EXCEL_DRIVE_CONFIG_INVALID'
      ? 'Excel sync needs its private Drive connection configured.'
      : code === 'EXCEL_DRIVE_FILE_UNAVAILABLE'
        ? 'The configured workbook is unavailable to the read-only Drive connection.'
        : 'The Excel catalogue could not be refreshed. The previous saved copy, if any, has been kept.';
    if (cache) return { status: 200, body: bodyFor(cache, true, message) };
    return { status: code === 'EXCEL_DRIVE_CONFIG_INVALID' ? 503 : 502, body: { error: message, code } };
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.pdf': 'application/pdf',
  '.ico': 'image/x-icon',
  '.map': 'application/json'
};

/* Dev-only bag animation reference drops (local preview). Not for production auth. */
const BAG_REF_DIR = path.join(ROOT, 'tmp', 'bag-reference');
const BAG_REF_MAX = 80 * 1024 * 1024;
const BAG_REF_EXT = new Set(['.mp4', '.webm', '.mov', '.png', '.jpg', '.jpeg', '.webp', '.gif']);

function ensureBagRefDir() {
  fs.mkdirSync(BAG_REF_DIR, { recursive: true });
}
function safeBagRefName(name) {
  const base = path.basename(String(name || 'upload.bin')).replace(/[^a-zA-Z0-9._-]/g, '_');
  const ext = path.extname(base).toLowerCase();
  if (!BAG_REF_EXT.has(ext)) return null;
  const stem = path.basename(base, ext).slice(0, 80) || 'ref';
  return stem + ext;
}
function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Body too large (max 80 MB)'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/* Staff project-photo uploads (dashboard gallery). Files live next to db.json;
   the PUBLIC gallery page stays repo-curated and never auto-lists these. */
const GALLERY_DIR = path.join(DATA_DIR, 'gallery');
const GALLERY_MAX = 8 * 1024 * 1024;
const GALLERY_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const GALLERY_CAT = new Set(['site', 'industrial', 'commercial', 'residential']);
function ensureGalleryDir() {
  fs.mkdirSync(GALLERY_DIR, { recursive: true });
}
function safeGalleryName(name) {
  const base = path.basename(String(name || 'photo.jpg')).replace(/[^a-zA-Z0-9._-]/g, '_');
  const ext = path.extname(base).toLowerCase();
  if (!GALLERY_EXT.has(ext)) return null;
  const stem = path.basename(base, ext).slice(0, 60) || 'photo';
  return stem + ext;
}

function send(res, status, body, headers) {
  const h = Object.assign({
    'X-Content-Type-Options': 'nosniff',
    /* Portal links carry ?t= bearer tokens; never leak them to third parties. */
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store'
  }, headers || {});
  res.writeHead(status, h);
  res.end(body);
}
function sendJson(res, status, obj, extraHeaders) {
  send(res, status, JSON.stringify(obj), Object.assign({
    'Content-Type': 'application/json; charset=utf-8'
  }, extraHeaders || {}));
}
function readBody(req, maxBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); }
      catch (_) { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}
function readRawBody(req, maxBytes = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}
function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  raw.split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i < 0) return;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  });
  return out;
}
function sessionCookie(token, maxAgeSec, req) {
  const proto = (req && (req.headers['x-forwarded-proto'] || '')).split(',')[0].trim();
  const isHttps = proto === 'https';
  /* Lax on plain HTTP (local). None+Secure on HTTPS so an embedded preview
     iframe can still receive the cookie when the browser allows it. Bearer
     token in the API client is the reliable fallback when cookies are blocked. */
  const parts = [
    COOKIE + '=' + encodeURIComponent(token),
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
/** Free-text role from Create account.
 *  Exact Owner / Sales / Viewer (any case) → built-in access.
 *  Anything else → custom title (sales-level write access, not team admin). */
/* ---- Role system (professional, all roles) ---- */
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
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function rolesIssues() {
  const issues = [];
  const a = adminEmail();
  if (!a) issues.push('ADMIN_EMAIL is not set — no account will have admin privileges');
  else if (!EMAIL_SHAPE.test(a)) issues.push('ADMIN_EMAIL is set but is not a valid email address');
  return issues;
}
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
const AMC_TASK_TYPES = new Set(['Visit', 'Cleaning']);
const AMC_TASK_STATUSES = new Set(['Scheduled', 'In progress', 'Hold', 'Done']);
const AMC_WORK_KINDS = new Set(['start', 'hold', 'resume', 'complete']);
function localNormalizeAmcStatus(v) {
  const s = String(v || '').trim().toLowerCase();
  if (!s || s === 'no amc' || s === 'none') return 'No AMC';
  if (s === 'active' || s === 'yes' || s === 'amc active') return 'Active';
  if (s.includes('verif') || s === 'pending_renewal' || s === 'pending') return 'Needs verification';
  if (s.includes('expir')) return 'Expired';
  if (s.includes('paus') || s.includes('hold')) return 'Paused';
  return 'No AMC';
}
function localNormalizeAmcSubsidy(v) {
  const s = String(v || '').trim().toLowerCase();
  if (s === 'subsidy' || s === 'yes') return 'Subsidy';
  if (s === 'unknown') return 'Unknown';
  return 'Non-subsidy';
}
function localNormalizeAmcScope(v) {
  const s = String(v || '').trim().toLowerCase();
  if (!s || s === 'not confirmed') return 'Not confirmed';
  if (s.includes('only visit') || s.includes('no cleaning') || s === 'visit only') return 'Only visit \u2013 No cleaning';
  if (s.includes('clean') || s === 'comprehensive' || s === 'preventive') return 'Cleaning + Visit';
  return 'Not confirmed';
}
function localNormalizeAmcFreq(v) {
  const s = String(v || '').trim().toLowerCase();
  if (s === 'monthly') return 'Monthly';
  if (s === 'quarterly') return 'Quarterly';
  if (s.includes('half')) return 'Half-yearly';
  if (s === 'yearly' || s === 'annual') return 'Yearly';
  return 'Not set';
}
function statusCodeFromAmcLabel(label) {
  const norm = localNormalizeAmcStatus(label);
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
function nextLocalAmcSiteCode(db) {
  let maxN = 81;
  for (const r of (db.amc_contracts || [])) {
    const m = String(r.site_code || '').match(/^S-(\d+)$/i);
    if (m) maxN = Math.max(maxN, Number(m[1]) || 0);
  }
  return 'S-' + String(maxN + 1).padStart(3, '0');
}
async function ensureLocalAmcSeeded(db) {
  if (!db.app_settings || typeof db.app_settings !== 'object') db.app_settings = {};
  if (!Array.isArray(db.amc_contracts)) db.amc_contracts = [];
  if (!Array.isArray(db.amc_tasks)) db.amc_tasks = [];
  if (!Array.isArray(db.amc_work_entries)) db.amc_work_entries = [];
  if (!Array.isArray(db.amc_audit_logs)) db.amc_audit_logs = [];
  if (db.app_settings.amc_sites_seeded_v1 === '1') return false;
  const mod = await excelCatalogModule;
  const seeds = (mod && Array.isArray(mod.KTM_SEED_SITES)) ? mod.KTM_SEED_SITES : [];
  if (db.amc_contracts.length === 0 && seeds.length) {
    const ts = nowISO();
    for (const s of seeds) {
      const amcLabel = localNormalizeAmcStatus(s.amc);
      const statusCode = statusCodeFromAmcLabel(amcLabel);
      const planType = s.scope && s.scope.toLowerCase().includes('only visit') ? 'Preventive' : 'Comprehensive';
      db.amc_contracts.push({
        id: s.id,
        owner_id: null,
        proposal_id: null,
        site_code: s.code,
        customer_name: s.customer || '',
        site_name: s.name,
        phone: s.phone || '',
        location: s.location || '',
        capacity_kw: s.kw || '',
        subsidy: localNormalizeAmcSubsidy(s.subsidy),
        amc_status: amcLabel,
        service_scope: localNormalizeAmcScope(s.scope),
        visit_freq: localNormalizeAmcFreq(s.freq),
        plan_type: planType,
        start_date: s.amcStart || null,
        end_date: s.amcEnd || null,
        next_service_at: null,
        last_service_at: null,
        assigned_to: null,
        assigned_name: '',
        status: statusCode,
        notes: s.remarks || '',
        remarks: s.remarks || '',
        source_label: s.src || 'Master Excel Seed',
        updated_by: 'System',
        visit_count: 0,
        created_at: ts,
        updated_at: ts
      });
    }
    if (db.amc_audit_logs.length === 0) {
      db.amc_audit_logs.unshift({
        id: 1,
        at: ts,
        by_id: 'system',
        by_name: 'System',
        by_role: 'System',
        action: 'seed',
        entity: 'Sites Master',
        summary: 'Seeded 81 KTM solar sites (S-001 to S-081)',
        details: 'Initial master workbook baseline loaded',
        site_id: '',
        task_id: ''
      });
    }
  }
  db.app_settings.amc_sites_seeded_v1 = '1';
  saveDb(db);
  return true;
}
function recordLocalAmcAudit(db, user, action, entity, summary, details, siteId = '', taskId = '') {
  if (!Array.isArray(db.amc_audit_logs)) db.amc_audit_logs = [];
  const nextId = (db.amc_audit_logs[0] && Number(db.amc_audit_logs[0].id) ? Number(db.amc_audit_logs[0].id) : db.amc_audit_logs.length) + 1;
  db.amc_audit_logs.unshift({
    id: nextId,
    at: nowISO(),
    by_id: (user && user.id) || '',
    by_name: (user && user.name) || 'System',
    by_role: user ? roleDisplay(user) : 'System',
    action: String(action || '').slice(0, 60),
    entity: String(entity || '').slice(0, 140),
    summary: String(summary || '').slice(0, 220),
    details: String(details || '').slice(0, 500),
    site_id: String(siteId || '').slice(0, 80),
    task_id: String(taskId || '').slice(0, 80)
  });
  if (db.amc_audit_logs.length > 1000) db.amc_audit_logs.length = 1000;
}
function loadLocalAmcExcelConfig(db) {
  const raw = (db.app_settings && db.app_settings.amc_excel_config) || {};
  const parsed = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch (_) { return {}; } })() : raw;
  return Object.assign({
    fileId: '',
    sourceType: 'none',
    sourceUrl: '',
    fileName: '',
    disconnected: false,
    autoConnected: false,
    isDefaultDrive: false,
    lastSyncedAt: '',
    lastExportedAt: '',
    lastCheckedAt: '',
    lastSyncedFingerprint: '',
    lastRemoteChecksum: '',
    lastRemoteModifiedAt: '',
    lastSyncSummary: '',
    lastRemoteSnapshots: null,
    deletedSiteKeys: [],
    deletedTaskIds: []
  }, parsed);
}
function saveLocalAmcExcelConfig(db, cfg) {
  if (!db.app_settings || typeof db.app_settings !== 'object') db.app_settings = {};
  db.app_settings.amc_excel_config = cfg;
  return cfg;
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
  if (w.checklist && typeof w.checklist === 'object') checklist = w.checklist;
  else { try { checklist = JSON.parse(w.checklist_json || '{}'); } catch (_) {} }
  if (Array.isArray(w.photos)) photos = w.photos;
  else { try { photos = JSON.parse(w.photos_json || '[]'); } catch (_) {} }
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
    photos: Array.isArray(photos) ? photos : []
  };
}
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
function amcResolveVisibilityLocal(db, rawMode, rawVisibleTo, assigneeId, assigneeName) {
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
      const u = (db.users || []).find((x) => x.id === uidVal);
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
  const photosCount = entries.reduce((sum, e) => sum + ((e.photos && e.photos.length) || 0), 0);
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
    entries: entries.map((e) => Object.assign({}, e, {
      photos: [],
      photoCount: Array.isArray(e.photos) ? e.photos.length : 0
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
function localMailCardWrapper(origin, title, innerLines) {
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
async function sendWelcomeEmail(toEmail, toName, tempPassword, role, origin) {
  const pass = String(process.env.SMTP_PASSWORD || '').replace(/\s+/g, '');
  if (!pass || !toEmail) return;
  try {
    const appLink = origin ? origin.replace(/\/+$/, '') + '/' : '';
    const html = localMailCardWrapper(origin, 'Welcome to KTM Studio', [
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
    await smtpSend(toEmail, 'KTM Studio - your account is ready', html, origin);
  } catch (_) {}
}
async function sendAdminResetEmail(toEmail, toName, tempPassword, origin, mailOff) {
  const pass = String(process.env.SMTP_PASSWORD || '').replace(/\s+/g, '');
  if (!pass || !toEmail || Number(mailOff || 0) === 1) return;
  try {
    const appLink = origin ? origin.replace(/\/+$/, '') + '/' : '';
    const html = localMailCardWrapper(origin, 'Password Reset', [
      '<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#3c4a5e">Hello ' + mailEsc(Array.from(String(toName || '')).slice(0, 80).join('')) + ',</p>',
      '<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#3c4a5e">An administrator set a temporary password for your Quotation Studio account and signed out older sessions.</p>',
      '<div style="background:#f4f6f9;border:1px solid #d9e2ec;border-radius:10px;padding:16px;margin:0 0 16px">',
      '<p style="margin:0 0 8px;font-size:13px"><strong>Email:</strong> ' + mailEsc(toEmail) + '</p>',
      '<p style="margin:0;font-size:13px"><strong>Temporary Password:</strong> <code style="background:#e6edf5;padding:2px 6px;border-radius:4px">' + mailEsc(tempPassword) + '</code></p>',
      '</div>',
      appLink ? '<p style="margin:0 0 12px;font-size:14px"><a href="' + mailEsc(appLink) + '" style="color:#d96c14;font-weight:600">Sign in and choose a new password</a></p>' : ''
    ]);
    await smtpSend(toEmail, 'KTM Studio - your password was reset by an administrator', html, origin);
  } catch (_) {}
}
async function sendAccessDecisionEmail(toEmail, toName, permLabel, decision, note, origin, mailOff) {
  const pass = String(process.env.SMTP_PASSWORD || '').replace(/\s+/g, '');
  if (!pass || !toEmail || Number(mailOff || 0) === 1) return;
  try {
    const approved = decision === 'approved';
    const html = localMailCardWrapper(origin, approved ? 'Access Approved' : 'Access Request Updated', [
      '<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#3c4a5e">Hello ' + mailEsc(Array.from(String(toName || '')).slice(0, 80).join('')) + ',</p>',
      '<p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#3c4a5e">Your request for <strong>' + mailEsc(permLabel) + '</strong> was <strong>' + mailEsc(approved ? 'approved' : 'declined') + '</strong>.</p>',
      note ? '<p style="margin:0 0 12px;font-size:14px;line-height:1.5;background:#f4f6f9;padding:12px;border-radius:8px;color:#3c4a5e"><strong>Note:</strong> ' + mailEsc(note) + '</p>' : '',
      '<p style="margin:0;font-size:13px;color:#5a6b80">Open Quotation Studio to review your updated permissions under Settings &rarr; Profile.</p>'
    ]);
    await smtpSend(toEmail, 'KTM Studio - access request ' + (approved ? 'approved' : 'updated'), html, origin);
  } catch (_) {}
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
  'fieldViewAll'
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
  { key: 'fieldViewAll', label: 'App View All Work', surface: 'field', description: 'View all scheduled & completed visits across all engineers inside the Field App' }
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
function loadArsRules(db) {
  return normalizeArsRules(db && db.ars_access);
}
function saveArsRules(db, rules) {
  const prevVer = Number(db && db.ars_access && db.ars_access.version) || Number(rules && rules.version) || 1;
  const clean = normalizeArsRules(rules);
  clean.version = prevVer + 1;
  clean.updatedAt = nowISO();
  db.ars_access = clean;
  return clean;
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
function resolveArsPermissions(user, rules) {
  const role = permissionRole(user);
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
function diffIndividualArsRules(user, requested, rules) {
  const norm = normalizeArsRules(rules);
  const resolved = resolveArsPermissions(user, norm);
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
function touchSyncState(db, scopeName) {
  if (!db) return null;
  if (!db.sync_state || typeof db.sync_state !== 'object') {
    db.sync_state = { seq: 0, updatedAt: null, scopes: {} };
  }
  const stamp = nowISO();
  db.sync_state.seq = (Number(db.sync_state.seq) || 0) + 1;
  db.sync_state.updatedAt = stamp;
  if (!db.sync_state.scopes || typeof db.sync_state.scopes !== 'object') db.sync_state.scopes = {};
  if (scopeName) db.sync_state.scopes[scopeName] = db.sync_state.seq + ':' + stamp;
  return db.sync_state;
}

const CRM_STAGES = new Set(['New', 'Contacted', 'Site Survey', 'Quoted', 'Negotiation', 'Won', 'Lost']);
const CRM_PRIORITIES = new Set(['Hot', 'Warm', 'Cold']);
const CRM_CAMPAIGN_STATUSES = new Set(['Active', 'Paused', 'Completed']);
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
    action_owner_id: '',
    action_owner_name: '',
    enabled: 1,
    runs_count: 0,
    last_run_at: ''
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
    action_owner_id: '',
    action_owner_name: '',
    enabled: 1,
    runs_count: 0,
    last_run_at: ''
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
    action_owner_id: '',
    action_owner_name: '',
    enabled: 1,
    runs_count: 0,
    last_run_at: ''
  }
];
function ensureCrmStore(db) {
  if (!Array.isArray(db.crm_leads)) db.crm_leads = [];
  if (!Array.isArray(db.crm_campaigns)) db.crm_campaigns = [];
  if (!Array.isArray(db.crm_automations)) db.crm_automations = [];
  if (!db.crm_meta || typeof db.crm_meta !== 'object') db.crm_meta = {};
  if (!db.crm_meta.automationsSeeded) {
    if (db.crm_automations.length === 0) {
      const ts = nowISO();
      db.crm_automations = CRM_DEFAULT_AUTOMATIONS.map((a) => ({ ...a, created_at: ts, updated_at: ts }));
    }
    db.crm_meta.automationsSeeded = true;
  }
  if (!db.crm_meta.intakeKey || String(db.crm_meta.intakeKey).length < 16) {
    db.crm_meta.intakeKey = 'ktm_in_' + uid('').replace(/[^a-zA-Z0-9]/g, '') + uid('').replace(/[^a-zA-Z0-9]/g, '');
  }
  if (!db.crm_meta.targets || typeof db.crm_meta.targets !== 'object') {
    db.crm_meta.targets = { monthlyRevenueTarget: 2500000, monthlyKwTarget: 45, monthlyDealsTarget: 8, memberTargets: {} };
  }
  const chDefaults = {
    indiamart: { enabled: false, crmKey: '', lastSyncAt: '', lastSyncCount: 0, lastError: '' },
    meta: { enabled: true, verifyToken: 'ktm_meta_' + uid('').replace(/[^a-zA-Z0-9]/g, '').slice(0, 12), pageAccessToken: '', pageId: '', instagramHandle: '', lastWebhookAt: '', totalCaptured: 0 },
    googleAds: { enabled: true, webhookKey: 'ktm_gads_' + uid('').replace(/[^a-zA-Z0-9]/g, '').slice(0, 14), customerId: '', lastWebhookAt: '', totalCaptured: 0 },
    whatsapp: { enabled: true, phoneNumberId: '', accessToken: '', verifyToken: 'ktm_wa_' + uid('').replace(/[^a-zA-Z0-9]/g, '').slice(0, 12), businessPhone: '', lastWebhookAt: '' },
    justdial: { enabled: true, lastWebhookAt: '', totalCaptured: 0 },
    website: { enabled: true, allowedOrigins: '*', lastWebhookAt: '', totalCaptured: 0 },
    googleForms: { enabled: true, sheetUrl: '', lastWebhookAt: '', totalCaptured: 0 },
    gmail: { enabled: true, forwardingLabel: 'Solar Leads', lastWebhookAt: '', totalCaptured: 0 },
    outlook: { enabled: true, mailboxHint: '', lastWebhookAt: '', totalCaptured: 0 },
    linkedin: { enabled: true, companyPage: '', lastWebhookAt: '', totalCaptured: 0 },
    googleCalendar: { enabled: true, calendarId: '' },
    outlookCalendar: { enabled: true, calendarUrl: '' }
  };
  if (!db.crm_meta.channelConfigs || typeof db.crm_meta.channelConfigs !== 'object') {
    db.crm_meta.channelConfigs = chDefaults;
  } else {
    for (const k of Object.keys(chDefaults)) {
      db.crm_meta.channelConfigs[k] = Object.assign({}, chDefaults[k], db.crm_meta.channelConfigs[k] || {});
    }
  }
}

/* ---- Local Finance, GST Billing, Payment Milestones & Vendor ITC Helpers ---- */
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
function ensureFinanceStore(db) {
  if (!Array.isArray(db.fin_invoices)) db.fin_invoices = [];
  if (!Array.isArray(db.fin_payments)) db.fin_payments = [];
  if (!Array.isArray(db.fin_expenses)) db.fin_expenses = [];
  if (!db.fin_meta || typeof db.fin_meta !== 'object') db.fin_meta = {};
  db.fin_meta.profile = Object.assign({}, FIN_DEFAULT_PROFILE, db.fin_meta.profile || {});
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
  const rawItems = Array.isArray(r.items) ? r.items : [];
  const rawMs = Array.isArray(r.milestones) ? r.milestones : [];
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
function nextLocalFinDocNo(list, prefix, tag, col) {
  let n = (Array.isArray(list) ? list.length : 0) + 1;
  while (n < 99999) {
    const code = `${prefix}/${tag}-${String(n).padStart(3, '0')}`;
    if (!list.some((r) => r && r[col] === code)) return code;
    n += 1;
  }
  return `${prefix}/${tag}-${Date.now().toString().slice(-5)}`;
}
function recalcLocalInvoicePayments(db, invoiceId) {
  const inv = db.fin_invoices.find((r) => r && r.id === invoiceId);
  if (!inv) return null;
  const paid = +db.fin_payments
    .filter((p) => p && p.invoice_id === invoiceId)
    .reduce((s, p) => s + (Number(p.amount) || 0), 0)
    .toFixed(2);
  const grand = Number(inv.grand_total) || 0;
  inv.amount_paid = Math.max(0, paid);
  inv.balance_due = Math.max(0, +(grand - inv.amount_paid).toFixed(2));
  inv.status = computeFinInvoiceStatus(inv.doc_type, grand, inv.amount_paid, inv.due_date, inv.status === 'Cancelled' ? 'Cancelled' : '');
  inv.milestones = normalizeFinMilestones(inv.milestones, grand, inv.amount_paid);
  inv.updated_at = nowISO();
  return inv;
}
function maskLocalSecret(val) {
  const s = String(val || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '••••' + s.slice(-2);
  return '••••••••' + s.slice(-4);
}
function publicLocalCrmChannelConfigs(cfg, canAdmin) {
  const c = cfg || {};
  return {
    indiamart: {
      enabled: !!(c.indiamart && c.indiamart.enabled),
      hasKey: !!(c.indiamart && c.indiamart.crmKey),
      maskedKey: maskLocalSecret(c.indiamart && c.indiamart.crmKey),
      crmKeyMasked: maskLocalSecret(c.indiamart && c.indiamart.crmKey),
      lastSyncAt: (c.indiamart && c.indiamart.lastSyncAt) || '',
      lastSyncCount: Number((c.indiamart && c.indiamart.lastSyncCount) || 0),
      lastError: (c.indiamart && c.indiamart.lastError) || ''
    },
    meta: {
      enabled: c.meta ? !!c.meta.enabled : true,
      verifyToken: canAdmin ? String((c.meta && c.meta.verifyToken) || '') : '',
      hasAccessToken: !!(c.meta && c.meta.pageAccessToken),
      hasPageToken: !!(c.meta && c.meta.pageAccessToken),
      maskedAccessToken: maskLocalSecret(c.meta && c.meta.pageAccessToken),
      pageAccessTokenMasked: maskLocalSecret(c.meta && c.meta.pageAccessToken),
      pageId: String((c.meta && c.meta.pageId) || ''),
      instagramHandle: String((c.meta && c.meta.instagramHandle) || ''),
      lastWebhookAt: (c.meta && c.meta.lastWebhookAt) || '',
      totalCaptured: Number((c.meta && c.meta.totalCaptured) || 0)
    },
    googleAds: {
      enabled: c.googleAds ? !!c.googleAds.enabled : true,
      webhookKey: canAdmin ? String((c.googleAds && c.googleAds.webhookKey) || '') : '',
      customerId: String((c.googleAds && c.googleAds.customerId) || ''),
      lastWebhookAt: (c.googleAds && c.googleAds.lastWebhookAt) || '',
      totalCaptured: Number((c.googleAds && c.googleAds.totalCaptured) || 0)
    },
    whatsapp: {
      enabled: c.whatsapp ? !!c.whatsapp.enabled : true,
      phoneNumberId: String((c.whatsapp && c.whatsapp.phoneNumberId) || ''),
      businessPhone: String((c.whatsapp && c.whatsapp.businessPhone) || ''),
      verifyToken: canAdmin ? String((c.whatsapp && c.whatsapp.verifyToken) || '') : '',
      hasAccessToken: !!(c.whatsapp && c.whatsapp.accessToken),
      maskedAccessToken: maskLocalSecret(c.whatsapp && c.whatsapp.accessToken),
      accessTokenMasked: maskLocalSecret(c.whatsapp && c.whatsapp.accessToken),
      lastWebhookAt: (c.whatsapp && c.whatsapp.lastWebhookAt) || ''
    },
    justdial: {
      enabled: c.justdial ? !!c.justdial.enabled : true,
      lastWebhookAt: (c.justdial && c.justdial.lastWebhookAt) || '',
      totalCaptured: Number((c.justdial && c.justdial.totalCaptured) || 0)
    },
    website: {
      enabled: c.website ? !!c.website.enabled : true,
      allowedOrigins: String((c.website && c.website.allowedOrigins) || '*'),
      lastWebhookAt: (c.website && c.website.lastWebhookAt) || '',
      totalCaptured: Number((c.website && c.website.totalCaptured) || 0)
    },
    googleForms: {
      enabled: c.googleForms ? !!c.googleForms.enabled : true,
      sheetUrl: String((c.googleForms && c.googleForms.sheetUrl) || ''),
      lastWebhookAt: (c.googleForms && c.googleForms.lastWebhookAt) || '',
      totalCaptured: Number((c.googleForms && c.googleForms.totalCaptured) || 0)
    },
    gmail: {
      enabled: c.gmail ? !!c.gmail.enabled : true,
      forwardingLabel: String((c.gmail && c.gmail.forwardingLabel) || 'Solar Leads'),
      lastWebhookAt: (c.gmail && c.gmail.lastWebhookAt) || '',
      totalCaptured: Number((c.gmail && c.gmail.totalCaptured) || 0)
    },
    outlook: {
      enabled: c.outlook ? !!c.outlook.enabled : true,
      mailboxHint: String((c.outlook && c.outlook.mailboxHint) || ''),
      lastWebhookAt: (c.outlook && c.outlook.lastWebhookAt) || '',
      totalCaptured: Number((c.outlook && c.outlook.totalCaptured) || 0)
    },
    linkedin: {
      enabled: c.linkedin ? !!c.linkedin.enabled : true,
      companyPage: String((c.linkedin && c.linkedin.companyPage) || ''),
      lastWebhookAt: (c.linkedin && c.linkedin.lastWebhookAt) || '',
      totalCaptured: Number((c.linkedin && c.linkedin.totalCaptured) || 0)
    },
    googleCalendar: {
      enabled: c.googleCalendar ? !!c.googleCalendar.enabled : true,
      calendarId: String((c.googleCalendar && c.googleCalendar.calendarId) || '')
    },
    outlookCalendar: {
      enabled: c.outlookCalendar ? !!c.outlookCalendar.enabled : true,
      calendarUrl: String((c.outlookCalendar && c.outlookCalendar.calendarUrl) || '')
    }
  };
}
function normalizeIndianMobile10(raw) {
  const d = String(raw || '').replace(/\D+/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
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
function insertLocalInboundCrmLead(db, payload) {
  ensureCrmStore(db);
  const extTag = payload.extTag ? String(payload.extTag).trim().slice(0, 120) : '';
  if (extTag) {
    const dup = db.crm_leads.find((r) => Array.isArray(r.tags) && r.tags.includes(extTag));
    if (dup) return { duplicate: true, lead: publicCrmLead(dup) };
  }
  const stamp = nowISO();
  const kw = Math.max(0, Number(payload.capacityKw) || 0);
  const bill = Math.max(0, Number(payload.monthlyBill) || 0);
  const val = Math.max(0, Number(payload.estimatedValue) || estimateSolarDealValue(kw, bill));
  const source = String(payload.source || 'Webhook').trim().slice(0, 60) || 'Webhook';
  const mobile10 = normalizeIndianMobile10(payload.phone || payload.whatsapp);

  if (mobile10 && payload.dedupePhone !== false) {
    const openMatch = db.crm_leads.find((r) => r && r.stage !== 'Lost' && (
      normalizeIndianMobile10(r.phone) === mobile10 || normalizeIndianMobile10(r.whatsapp) === mobile10
    ));
    if (openMatch) {
      openMatch.company = openMatch.company || String(payload.company || '').trim().slice(0, 140);
      openMatch.email = openMatch.email || String(payload.email || '').trim().slice(0, 140);
      openMatch.city = openMatch.city || String(payload.city || '').trim().slice(0, 80);
      openMatch.address = openMatch.address || String(payload.address || '').trim().slice(0, 240);
      openMatch.capacity_kw = Math.max(Number(openMatch.capacity_kw) || 0, kw);
      openMatch.monthly_bill = Math.max(Number(openMatch.monthly_bill) || 0, bill);
      openMatch.estimated_value = Math.max(Number(openMatch.estimated_value) || 0, val, estimateSolarDealValue(openMatch.capacity_kw, openMatch.monthly_bill));
      if (openMatch.monthly_bill >= 8000 || openMatch.capacity_kw >= 10) openMatch.priority = 'Hot';
      openMatch.tags = Array.isArray(openMatch.tags) ? openMatch.tags : [];
      if (!openMatch.tags.includes(source)) openMatch.tags.push(source);
      if (extTag && !openMatch.tags.includes(extTag)) openMatch.tags.push(extTag);
      if (payload.survey && typeof payload.survey === 'object') {
        openMatch.survey = { ...(openMatch.survey || {}), ...payload.survey };
      }
      openMatch.timeline = Array.isArray(openMatch.timeline) ? openMatch.timeline : [];
      openMatch.timeline.unshift({
        id: uid('tl'),
        type: 'intake',
        text: 'Repeat enquiry merged via ' + source + (payload.message ? ': ' + String(payload.message).slice(0, 220) : ''),
        byName: source + ' Dedupe',
        createdAt: stamp
      });
      openMatch.updated_at = stamp;
      const notifyOwner = openMatch.assigned_to || openMatch.owner_id;
      if (notifyOwner) {
        pushNotification(db, {
          owner_id: notifyOwner,
          proposal_id: openMatch.linked_proposal_id || null,
          kind: 'lead_alert',
          title: 'Repeat Enquiry Merged (' + openMatch.lead_code + '): ' + openMatch.name,
          body: source + (openMatch.city ? ' · ' + openMatch.city : '')
        });
        touchSyncState(db, 'notifications');
      }
      touchSyncState(db, 'crm');
      return { duplicate: true, merged: true, lead: publicCrmLead(openMatch) };
    }
  }

  const ownerRow = (db.users || []).find((u) => ['owner', 'admin'].includes(String(u.role || '').toLowerCase()) || Number(u.is_admin || 0) === 1);
  const leadCode = nextLocalCrmLeadCode(db);
  const tags = [source];
  if (extTag) tags.push(extTag);
  let row = {
    id: uid('ld'),
    owner_id: payload.ownerId || (ownerRow ? ownerRow.id : null),
    lead_code: leadCode,
    name: String(payload.name || ('Enquiry ' + leadCode)).trim().slice(0, 140),
    company: String(payload.company || '').trim().slice(0, 140),
    phone: String(payload.phone || '').trim().slice(0, 40),
    whatsapp: String(payload.whatsapp || payload.phone || '').trim().slice(0, 40),
    email: String(payload.email || '').trim().slice(0, 140),
    city: String(payload.city || '').trim().slice(0, 80),
    address: String(payload.address || '').trim().slice(0, 240),
    source,
    campaign_id: String(payload.campaignId || '').trim().slice(0, 80),
    category: String(payload.category || 'Residential').trim().slice(0, 50) || 'Residential',
    capacity_kw: kw,
    monthly_bill: bill,
    estimated_value: val,
    stage: CRM_STAGES.has(payload.stage) ? payload.stage : 'New',
    priority: bill >= 8000 || kw >= 10 ? 'Hot' : 'Warm',
    assigned_to: payload.assignedTo || (ownerRow ? ownerRow.id : ''),
    assigned_name: payload.assignedName || (ownerRow ? (ownerRow.name || '') : ''),
    next_followup_at: '',
    next_action: String(payload.message || ('Respond to incoming ' + source + ' enquiry')).trim().slice(0, 200),
    linked_proposal_id: String(payload.linkedProposalId || '').trim().slice(0, 80),
    linked_amc_id: '',
    lost_reason: '',
    survey: payload.survey && typeof payload.survey === 'object' ? payload.survey : {},
    tags,
    timeline: [{
      id: uid('tl'),
      type: 'intake',
      text: 'Captured via ' + source + (payload.message ? ': ' + String(payload.message).slice(0, 240) : ''),
      byName: source + ' Connector',
      createdAt: stamp
    }],
    created_by_name: source + ' Intake',
    created_at: stamp,
    updated_at: stamp
  };
  row = applyLocalCrmAutomations(db, row, 'lead.created');
  db.crm_leads.unshift(row);
  const notifyOwner = row.assigned_to || row.owner_id;
  if (notifyOwner) {
    pushNotification(db, {
      owner_id: notifyOwner,
      proposal_id: row.linked_proposal_id || null,
      kind: 'lead_alert',
      title: 'New Solar Enquiry (' + row.lead_code + '): ' + row.name,
      body: row.source + (row.city ? ' · ' + row.city : '') + (row.capacity_kw ? ' · ' + row.capacity_kw + ' kWp' : '')
    });
    touchSyncState(db, 'notifications');
  }
  touchSyncState(db, 'crm');
  return { duplicate: false, lead: publicCrmLead(row) };
}
function syncLocalPortalEventToCrm(db, proposalId, eventType) {
  if (!proposalId || (eventType !== 'survey_requested' && eventType !== 'interest_recorded')) return;
  ensureCrmStore(db);
  const prop = (db.proposals || []).find((p) => p && p.id === proposalId);
  if (!prop) return;
  const form = (prop.form && typeof prop.form === 'object') ? prop.form : {};
  const custPhone = String(form.custPhone || form.phone || '').trim();
  const mobile10 = normalizeIndianMobile10(custPhone);
  let lead = db.crm_leads.find((l) => l && l.linked_proposal_id === proposalId);
  if (!lead && mobile10) {
    lead = db.crm_leads.find((l) => l && l.stage !== 'Lost' && (
      normalizeIndianMobile10(l.phone) === mobile10 || normalizeIndianMobile10(l.whatsapp) === mobile10
    ));
  }
  const stamp = nowISO();
  const dueSoon = new Date(Date.now() + 2 * 3600000).toISOString();
  const labelText = eventType === 'survey_requested'
    ? 'Customer clicked "Request Rooftop Site Survey" on shared Proposal Portal' + (prop.ref ? ' (' + prop.ref + ')' : '')
    : 'Customer recorded strong buying interest on shared Proposal Portal' + (prop.ref ? ' (' + prop.ref + ')' : '');
  if (lead) {
    lead.timeline = Array.isArray(lead.timeline) ? lead.timeline : [];
    lead.timeline.unshift({ id: uid('tl'), type: 'portal', text: labelText, byName: 'Customer Portal', createdAt: stamp });
    if (eventType === 'survey_requested' && (lead.stage === 'New' || lead.stage === 'Contacted')) lead.stage = 'Site Survey';
    lead.priority = 'Hot';
    lead.linked_proposal_id = proposalId;
    lead.next_followup_at = dueSoon;
    lead.next_action = eventType === 'survey_requested' ? 'Schedule rooftop site survey visit (requested via Portal)' : (lead.next_action || 'Follow up on Proposal Portal interest');
    lead.updated_at = stamp;
    touchSyncState(db, 'crm');
  } else {
    insertLocalInboundCrmLead(db, {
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
}
const DEFAULT_REPORTS_DRIVE_FOLDER_ID = '1eU4cuu7_itvUZU-drevsKYTQ7-t_3xpe';
const DEFAULT_REPORTS_DRIVE_FOLDER_URL = 'https://drive.google.com/drive/folders/1eU4cuu7_itvUZU-drevsKYTQ7-t_3xpe?usp=sharing';
function ensureReportsDriveStore(db) {
  if (!Array.isArray(db.workspace_report_files)) db.workspace_report_files = [];
  if (!db.reports_drive_config || typeof db.reports_drive_config !== 'object') {
    db.reports_drive_config = {
      folderId: DEFAULT_REPORTS_DRIVE_FOLDER_ID,
      folderUrl: DEFAULT_REPORTS_DRIVE_FOLDER_URL
    };
  }
}
function syncLocalProposalStatusToCrm(db, proposalRow, actor) {
  if (!proposalRow || !proposalRow.id) return;
  ensureCrmStore(db);
  const linked = db.crm_leads.filter((l) => l && l.linked_proposal_id === proposalRow.id);
  if (!linked.length) return;
  const pStatus = String(proposalRow.status || '').toLowerCase();
  let targetStage = '';
  if (pStatus === 'accepted') targetStage = 'Won';
  else if (pStatus === 'rejected' || pStatus === 'expired') targetStage = 'Lost';
  else if (pStatus === 'archived') targetStage = 'Lost';
  else if (pStatus === 'negotiation') targetStage = 'Negotiation';
  else if (pStatus === 'sent' || pStatus === 'viewed' || pStatus === 'ready') targetStage = 'Quoted';
  else if (pStatus === 'draft' || pStatus === 'internal_review') targetStage = 'DraftReset';
  const quotedVal = proposalQuotedValue(proposalRow);
  const capKw = Number(proposalRow.capacity) || 0;
  const stamp = nowISO();
  let changed = false;
  for (const lead of linked) {
    let nextStage = lead.stage;
    if (targetStage === 'DraftReset') {
      if (lead.stage === 'Won' || lead.stage === 'Lost') nextStage = 'Quoted';
    } else if (pStatus === 'archived' && lead.stage === 'Won') {
      nextStage = 'Won';
    } else if (targetStage && targetStage !== lead.stage) {
      if (!(lead.stage === 'Won' && pStatus === 'ready')) {
        nextStage = targetStage;
      }
    }
    const nextVal = (Number.isFinite(quotedVal) && quotedVal > 0) ? Math.round(quotedVal) : (Number(lead.estimated_value) || 0);
    const nextKw = capKw > 0 ? capKw : (Number(lead.capacity_kw) || 0);
    if (nextStage !== lead.stage || nextVal !== Number(lead.estimated_value) || nextKw !== Number(lead.capacity_kw)) {
      if (nextStage !== lead.stage) {
        lead.timeline = Array.isArray(lead.timeline) ? lead.timeline : [];
        lead.timeline.unshift({
          id: uid('tl'),
          type: 'proposal_sync',
          text: 'Pipeline auto-synced from Quotation ' + (proposalRow.ref || '') + ' (' + pStatus + ' → ' + nextStage + ')',
          byName: (actor && (actor.name || actor.email)) || 'Quotation Sync',
          createdAt: stamp
        });
      }
      lead.stage = nextStage;
      lead.estimated_value = nextVal;
      lead.capacity_kw = nextKw;
      lead.updated_at = stamp;
      changed = true;
    }
  }
  if (changed) touchSyncState(db, 'crm');
}
function estimateSolarDealValue(kw, bill) {
  const k = Number(kw) || 0;
  if (k > 0) return Math.round(k * 58000);
  const b = Number(bill) || 0;
  if (b > 0) return Math.round(Math.max(2, b / 1100) * 58000);
  return 0;
}
function nextLocalCrmLeadCode(db) {
  ensureCrmStore(db);
  db.crm_meta.leadSeq = Math.max(Number(db.crm_meta.leadSeq) || 0, db.crm_leads.length) + 1;
  return 'LD-' + String(db.crm_meta.leadSeq).padStart(3, '0');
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
    survey: r.survey && typeof r.survey === 'object' ? r.survey : {},
    tags: Array.isArray(r.tags) ? r.tags : [],
    timeline: Array.isArray(r.timeline) ? r.timeline : [],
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
    actionOwnerId: r.action_owner_id || '',
    actionOwnerName: r.action_owner_name || '',
    enabled: Number(r.enabled) === 1 || r.enabled === true,
    runsCount: Number(r.runs_count) || 0,
    lastRunAt: r.last_run_at || '',
    createdAt: r.created_at || '',
    updatedAt: r.updated_at || ''
  };
}
function resolveLocalCrmCorsOrigin(req, url, websiteCfg) {
  const reqOrigin = String(req.headers.origin || '').trim();
  const allowedRaw = String((websiteCfg && websiteCfg.allowedOrigins) || '*').trim() || '*';
  if (allowedRaw === '*') return { ok: true, headerOrigin: '*' };
  if (!reqOrigin || reqOrigin === url.origin) return { ok: true, headerOrigin: reqOrigin || url.origin };
  const list = allowedRaw.split(',').map((s) => s.trim().replace(/\/+$/, '').toLowerCase()).filter(Boolean);
  const normReq = reqOrigin.replace(/\/+$/, '').toLowerCase();
  if (list.includes('*') || list.includes(normReq)) return { ok: true, headerOrigin: reqOrigin };
  return { ok: false, headerOrigin: list[0] || url.origin };
}
function applyLocalCrmAutomations(db, leadObj, eventName) {
  ensureCrmStore(db);
  const stamp = nowISO();
  for (const rule of db.crm_automations) {
    if (!rule || !(Number(rule.enabled) === 1 || rule.enabled === true)) continue;
    if (rule.trigger_event !== eventName) continue;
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
    if (rule.action_type === 'assign_owner' && rule.action_owner_id && !leadObj.assigned_to) {
      leadObj.assigned_to = rule.action_owner_id;
      leadObj.assigned_name = rule.action_owner_name || leadObj.assigned_name || '';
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
      leadObj.timeline = Array.isArray(leadObj.timeline) ? leadObj.timeline : [];
      leadObj.timeline.unshift({ id: uid('tl'), type: 'automation', text: String(rule.action_value).slice(0, 300), byName: 'Automation', createdAt: stamp });
      fired = true;
    }
    if (fired) {
      leadObj.timeline = Array.isArray(leadObj.timeline) ? leadObj.timeline : [];
      leadObj.timeline.unshift({ id: uid('tl'), type: 'automation', text: 'Rule triggered: ' + (rule.name || rule.action_type), byName: 'Workflow Engine', createdAt: stamp });
      rule.runs_count = (Number(rule.runs_count) || 0) + 1;
      rule.last_run_at = stamp;
      rule.updated_at = stamp;
    }
  }
  return leadObj;
}
function readSyncState(db) {
  const st = (db && db.sync_state) || {};
  return {
    stamp: String(st.seq || 0) + ':' + String(st.updatedAt || ''),
    seq: Number(st.seq) || 0,
    updatedAt: st.updatedAt || null,
    scopes: st.scopes && typeof st.scopes === 'object' ? st.scopes : {}
  };
}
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
function publicUser(u, arsRules) {
  const resolved = resolveArsPermissions(u, arsRules || null);
  const role = resolved.role;
  const isBoss = roleRank(role) >= roleRank('owner') || isAdminEmail(u);
  const sees = isBoss || !!resolved.effective.allProposals;
  const explicitFull = isBoss || Number((u && u.full_access) || 0) === 1 || (!!resolved.effective.allProposals && resolved.sources.allProposals !== 'role');
  const canTeam = isBoss || !!resolved.effective.teamAccess;
  const photoAt = Number((u && u.photo_at) || 0);
  const hasPhoto = Boolean(u && u.photo);
  return {
    id: u.id, email: u.email, name: u.name,
    role: u.role,
    roleCustom: u.role_custom || null, roleLabel: roleDisplay(u),
    department: resolved.department || '',
    isAdmin: role === 'admin',
    isSystemAdmin: isAdminEmail(u),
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
    hasPhoto,
    photoAt,
    avatarUrl: hasPhoto ? ('/api/avatar/' + encodeURIComponent(u.id) + '?v=' + (photoAt || 1)) : '',
    theme: u.theme || '',
    mailOff: Number(u.mail_off || 0) === 1,
    disabled: Number(u.disabled || 0) === 1,
    lastSeen: u.last_seen || '',
    phone: u.phone || '', instagram: u.instagram_url || '',
    linkedin: u.linkedin_url || '', custom: u.custom_url || '',
    profileDone: Number(u.profile_done || 0) === 1,
    createdAt: u.created_at || null
  };
}
function storedRoleWord(u) {
  const r = String((u && u.role) || '').toLowerCase();
  if (r === 'admin') return 'admin';
  if (r === 'owner') return 'owner';
  if (r === 'manager') return 'manager';
  if (r === 'production') return 'production';
  if (r === 'site_engineer') return 'site_engineer';
  if (r === 'viewer') return 'viewer';
  return 'sales';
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
function memberPayload(u, lastLogin, opts) {
  const stored = storedRoleWord(u);
  const signInTimes = resolveMemberSignInTimes(u, lastLogin);
  const login = signInTimes.lastLogin;
  const o = opts || {};
  const resolved = resolveArsPermissions(u, o.arsRules || null);
  const isBoss = roleRank(stored) >= roleRank('owner') || isAdminEmail(u);
  const explicitFull = isBoss || Number((u && u.full_access) || 0) === 1 || (!!resolved.effective.allProposals && resolved.sources.allProposals !== 'role');
  const canTeam = isBoss || !!resolved.effective.teamAccess;
  const photoAt = Number((u && u.photo_at) || 0);
  const hasPhoto = Boolean(u && u.photo);
  return {
    id: u.id, name: u.name,
    ...(o.contact ? { email: u.email } : {}),
    ...(o.contact ? { phone: u.phone || '' } : {}),
    instagram: u.instagram_url || '', linkedin: u.linkedin_url || '',
    custom: u.custom_url || '',
    hasPhoto,
    photoAt,
    avatarUrl: hasPhoto ? ('/api/avatar/' + encodeURIComponent(u.id) + '?v=' + (photoAt || 1)) : '',
    disabled: Number(u.disabled || 0) === 1,
    mailOff: Number(u.mail_off || 0) === 1,
    lastSeen: u.last_seen || '',
    likes: Number(o.likes || 0), likedByMe: !!o.likedByMe,
    role: u.role,
    roleCustom: u.role_custom || null, roleLabel: roleDisplay(u),
    department: resolved.department || '',
    power: stored, isAdmin: stored === 'admin' || isAdminEmail(u),
    isSystemAdmin: isAdminEmail(u),
    fullAccess: explicitFull,
    canWrite: !!resolved.effective.quotationsWrite || isAdminEmail(u),
    canManageTeam: canTeam,
    canManagePower: isBoss,
    permissions: resolved.effective,
    capabilities: resolved.effective,
    inheritedCapabilities: resolved.inherited,
    capabilitySources: resolved.sources,
    ...(o.signin ? { lastLogin: login } : {}),
    ...(o.signin ? { lastLoginLabel: login } : {}),
    ...(o.signin ? { firstSignIn: signInTimes.firstSignIn } : {}),
    ...(o.signin ? { createdAt: signInTimes.createdAt } : {})
  };
}
function selfMemberPayload(u, lastLogin, opts) {
  return Object.assign(memberPayload(u, lastLogin, Object.assign({ contact: true, signin: true }, opts || {})));
}
/* ---------- Admin & Permission System (simplified) ---------- */
function isAdminRow(user) {
  const r = String((user && user.role) || '').toLowerCase();
  return Number((user && user.is_admin) || 0) === 1 || r === 'admin' || r === 'owner';
}
function normalizeEmail(v) { return String(v == null ? '' : v).trim().toLowerCase(); }
function adminEmail() { return normalizeEmail(process.env.ADMIN_EMAIL); }
function ownerEmail() { return adminEmail(); }
function isAdminEmail(user) {
  const designated = adminEmail();
  if (!designated || !user) return false;
  return normalizeEmail(user.email) === designated;
}
function adminOwnerConflict() { return false; }
function hasFullAccess(user) {
  return Number((user && user.full_access) || 0) === 1;
}
function permissionRole(user) {
  if (isAdminEmail(user) || Number((user && user.is_admin) || 0) === 1) return 'admin';
  const r = String((user && user.role) || '').toLowerCase();
  if (r === 'admin') return 'admin';
  if (r === 'owner') return 'owner';
  if (r === 'manager') return 'manager';
  if (r === 'production') return 'production';
  if (r === 'site_engineer') return 'site_engineer';
  if (r === 'viewer') return 'viewer';
  return 'sales';
}
function canManagePower(user) { return requireRole(user, 'owner'); }
function canManageTeam(user, arsRules) {
  if (requireRole(user, 'owner')) return true;
  if (arsRules) return !!resolveArsPermissions(user, arsRules).effective.teamAccess;
  return false;
}
function canElevate(user) { return permissionRole(user) === 'admin'; }
function seesAll(user, arsRules) {
  if (requireRole(user, 'owner')) return true;
  if (arsRules) return !!resolveArsPermissions(user, arsRules).effective.allProposals;
  return requireRole(user, 'manager') || hasFullAccess(user);
}
/* In-memory parity with the worker's OWN_SCOPE SQL guard: true when the row is
   visible to this caller. `scope === null` lifts the owner_id filter. */
function scopeOf(user, arsRules) {
  return seesAll(user, arsRules) ? null : String((user && user.id) || '');
}
function inScope(scope, row) {
  return scope === null || (row && row.owner_id === scope);
}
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
  const form = body.form && typeof body.form === 'object' ? body.form : (existing && existing.form) || {};
  const customer = form.custName || body.customer || (existing && existing.customer_name) || '';
  const capacity = form.capacity != null ? String(form.capacity) : ((existing && existing.capacity) || '');
  const ref = form.propRef || body.ref || (existing && existing.ref) || '';
  const version = form.propVersion || body.version || (existing && existing.version_label) || '1.0';
  const title = body.title ||
    ((customer || 'Untitled customer') + ' — ' + (capacity || '0') + ' kWp');
  return { form, customer, capacity, ref, version, title };
}
function scrubExpiredSessions(db) {
  const t = Date.now();
  db.sessions = (db.sessions || []).filter((s) => Date.parse(s.expires_at) > t);
}
/* Session token sources (first match wins):
   1) Authorization: Bearer <token>
   2) X-QS-Session header (proxies sometimes strip Authorization)
   3) HttpOnly qs_session cookie
   4) qs_client cookie set by the browser JS when storage works but cookies from Set-Cookie do not */
function sessionTokenFrom(req) {
  const auth = String(req.headers.authorization || '');
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (m && m[1]) return m[1].trim();
  const hdr = String(req.headers['x-qs-session'] || '').trim();
  if (hdr) return hdr;
  const cookies = parseCookies(req);
  return cookies[COOKIE] || cookies['qs_client'] || null;
}
/* Bootstrap owner (local parity with worker): OWNER_EMAIL designates one login
email. Roles persist EXACTLY as saved - owner direction, 2026-10-22: a
demoted or re-titled row is never rewritten automatically. The ONLY
automatic transition left is the lockout backstop: when a sign-in from the
designated mailbox arrives while no row holds owner-or-elevated power, that
sign-in restores the mailbox to Owner (persisted, title preserved) so
nobody can be locked out of team management. */
/* Auto-promote ADMIN_EMAIL account to 'admin' role on sign-in. One-way. */
function applyBootstrapOwner(user, db) {
  if (!user || !isAdminEmail(user)) return false;
  if (String(user.role || '').toLowerCase() === 'admin') return false;
  user.role = 'admin';
  user.updated_at = nowISO();
  return true;
}
function applyOwnerBootstrap(user, db) {
  return applyBootstrapOwner(user, db);
}
function requireUser(req, db) {
  scrubExpiredSessions(db);
  const token = sessionTokenFrom(req);
  if (!token) return null;
  const session = (db.sessions || []).find((s) => s.token === token);
  if (!session) return null;
  if (Date.parse(session.expires_at) <= Date.now()) return null;
  const user = (db.users || []).find((u) => u.id === session.user_id);
  if (!user) return null;
  if (Number(user.disabled || 0) === 1) return null;
  let dirty = applyOwnerBootstrap(user, db);
  if (roleRank(permissionRole(user)) < roleRank('owner')) {
    if (resolveArsPermissions(user, loadArsRules(db)).effective.login === false) return null;
  }
  const nowMs = Date.now();
  const expMs = session.expires_at ? Date.parse(session.expires_at) : 0;
  const createdMs = session.created_at ? Date.parse(session.created_at) : 0;
  const isPersistent = expMs > 0 && createdMs > 0 && (expMs - createdMs) > (SESSION_HOURS_SHORT + 2) * 3600 * 1000;
  const needsRenew = isPersistent && (expMs - nowMs) < (SESSION_DAYS - 1) * 864e5;
  const prevSeen = session.last_seen ? Date.parse(session.last_seen) : 0;
  if (!prevSeen || (nowMs - prevSeen) > 45000 || needsRenew) {
    const stamp = nowISO();
    session.last_seen = stamp;
    if (needsRenew) session.expires_at = new Date(nowMs + SESSION_DAYS * 864e5).toISOString();
    session.device = session.device || parseDeviceSummary(req && req.headers && req.headers['user-agent']);
    session.ip = session.ip || clientIp(req);
    user.last_seen = stamp;
    if (!user.first_login_at) user.first_login_at = normalizeIsoStamp(session.created_at) || stamp;
    if (!user.last_login_at) user.last_login_at = stamp;
    dirty = true;
  }
  if (dirty) saveDb(db);
  Object.defineProperty(user, '_sessionPersistent', { value: isPersistent, enumerable: false, configurable: true, writable: true });
  Object.defineProperty(user, '_sessionToken', { value: token, enumerable: false, configurable: true, writable: true });
  return user;
}
function createSession(db, user, ttlMs, req) {
  /* ttlMs is the server-side life of the session — see worker.js. */
  const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : SESSION_DAYS * 864e5;
  const token = crypto.randomBytes(24).toString('hex');
  const now = nowISO();
  const expires = new Date(Date.now() + ttl).toISOString();
  const device = req ? parseDeviceSummary(req.headers['user-agent']) : '';
  const ip = req ? clientIp(req) : '';
  db.sessions.push({ token, user_id: user.id, device, ip, last_seen: now, expires_at: expires, created_at: now });
  user.last_seen = now;
  user.last_login_at = now;
  if (!user.first_login_at) user.first_login_at = now;
  return { token, expiresAt: expires, device, ip };
}
function authSuccessHeaders(token, req, remember) {
  /* remember === true → 30-day cookie. Anything else → a session cookie (no
     Max-Age) that the browser discards when it closes. */
  return {
    'Set-Cookie': sessionCookie(token, remember ? SESSION_DAYS * 86400 : null, req)
  };
}
function safePath(urlPath) {
  const decoded = decodeURIComponent(urlPath.split('?')[0]);
  const clean = path.normalize(decoded).replace(/^(\.\.[/\\])+/, '');
  if (clean.includes('\0')) return null;
  const full = path.join(ROOT, clean);
  if (!full.startsWith(ROOT)) return null;
  return full;
}

/* Public static surface. Everything else under ROOT — platform source,
   platform/data (the JSON database), .git, docs, qa, scripts, tmp, .env —
   is never served over HTTP. Staff photo bytes use authenticated API routes;
   random filenames are not an authorisation mechanism. */
const PUBLIC_HTML = new Set([
  'index.html', 'dashboard.html', 'quotation.html', 'portal.html',
  'share.html', 'gallery.html', 'oauth-complete.html',
  /* Field app for site engineers: same session and API as the dashboard, made
     to be installed on a phone. Its manifest and service worker are root files
     because a PWA may only control the origin it is served from. */
  'field.html', 'manifest.webmanifest', 'sw.js',
  /* Root icon used by every page's <link rel="icon">; production serves it
     from the static bundle, so the local preview must too. */
  'favicon.ico',
  /* Design preview of the customer feedback form. Noindex, inert (its own
     script mounts it with preview: true) and mounted on the static hosts, so
     the local server serves it too - otherwise the only way to look at the
     confirmation screen on a dev box is to publish a real proposal. */
  'feedback-preview.html'
]);
/* Dev-only UI: the bag-reference drop box (anonymous file upload) and the
   login design preview have no production purpose and stay dark unless the
   operator explicitly enables dev routes on a trusted local machine. */
const DEV_HTML = new Set(['drop-bag-ref.html', 'preview-solar-login.html']);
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
  '/login': '/index.html',
  '/signin': '/index.html'
};
function devRoutesEnabled() {
  return process.env.QS_ENABLE_DEV_ROUTES === '1';
}
function isPublicPath(urlPath) {
  const clean = String(urlPath || '').split('?')[0];
  const trimmed = clean.length > 1 ? clean.replace(/\/+$/, '') : clean;
  const lower = trimmed.toLowerCase();
  if (lower === '/enquiry' || lower === '/solar-enquiry') return true;
  if (clean === '/' || DASHBOARD_CLEAN_PATHS.has(lower) || Object.prototype.hasOwnProperty.call(PAGE_CLEAN_PATHS, lower)) return true;
  if (clean.startsWith('/assets/')) return true;
  if (clean.startsWith('/platform/data/gallery/')) return false;
  if (clean.startsWith('/tmp/bag-reference/')) return devRoutesEnabled();
  if (clean.startsWith('/') && !clean.slice(1).includes('/')) {
    const name = clean.slice(1);
    if (PUBLIC_HTML.has(name)) return true;
    if (DEV_HTML.has(name)) return devRoutesEnabled();
  }
  return false;
}

/* CSRF: session cookies are SameSite=None so preview iframes keep working,
   which means browsers will send them on cross-site requests too. A state-
   changing /api call that carries a foreign Origin/Referer is a forged
   cross-site request and must be rejected. Absent or unparseable values come
   from non-browser clients (curl, scripts, tests) and are allowed through;
   real browsers always send a valid Origin on cross-site POST/PUT/DELETE.
   OAuth callbacks are exempt: Apple POSTs from appleid.apple.com and that
   flow has its own state/binding verification. */
function crossSiteBlocked(req) {
  const claimed = String(
    req.headers.origin || req.headers.referer || ''
  ).trim();
  if (!claimed) return false;
  const host = String(req.headers.host || '').split(',')[0].trim().toLowerCase();
  try {
    return new URL(claimed).host.toLowerCase() !== host;
  } catch (_) {
    return false;
  }
}
function isMutating(method) {
  return method === 'POST' || method === 'PUT' ||
    method === 'PATCH' || method === 'DELETE';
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

/* ---------- API handlers ---------- */
async function handleApi(req, res, url) {
  await ensureTaskCore();
  const db = loadDb();
  const method = req.method || 'GET';
  const parts = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);

  try {
    if (isMutating(method) && !(parts[0] === 'auth' && parts[1] === 'oauth') && crossSiteBlocked(req)) {
      return sendJson(res, 403, {
        error: 'Cross-site request blocked. Open Studio from the application website and try again.',
        code: 'ORIGIN_BLOCKED'
      });
    }

    /* DEV: bag animation reference drops. Disabled by default — a
       network-reachable server must not offer anonymous 80 MB file hosting.
       Enable locally with QS_ENABLE_DEV_ROUTES=1. */
    if (parts[0] === 'dev' && (parts[1] === 'bag-ref-list' || parts[1] === 'bag-ref-upload') && !devRoutesEnabled()) {
      return sendJson(res, 404, { error: 'Unknown API route' });
    }
    if (parts[0] === 'dev' && parts[1] === 'bag-ref-list' && method === 'GET') {
      ensureBagRefDir();
      const names = fs.readdirSync(BAG_REF_DIR).filter((n) => BAG_REF_EXT.has(path.extname(n).toLowerCase()));
      const files = names.map((name) => {
        const st = fs.statSync(path.join(BAG_REF_DIR, name));
        return {
          name,
          size: st.size,
          mtime: st.mtime.toISOString(),
          url: '/tmp/bag-reference/' + encodeURIComponent(name)
        };
      }).sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)));
      return sendJson(res, 200, { ok: true, files });
    }
    if (parts[0] === 'dev' && parts[1] === 'bag-ref-upload' && method === 'POST') {
      ensureBagRefDir();
      const rawName = req.headers['x-filename'] || req.headers['x-file-name'] || 'upload.bin';
      const safe = safeBagRefName(rawName);
      if (!safe) {
        return sendJson(res, 400, {
          error: 'Allowed types: mp4, webm, mov, png, jpg, webp, gif'
        });
      }
      const buf = await readRawBody(req, BAG_REF_MAX);
      if (!buf.length) return sendJson(res, 400, { error: 'Empty body' });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const finalName = stamp + '_' + safe;
      const dest = path.join(BAG_REF_DIR, finalName);
      fs.writeFileSync(dest, buf);
      return sendJson(res, 201, {
        ok: true,
        name: finalName,
        size: buf.length,
        url: '/tmp/bag-reference/' + encodeURIComponent(finalName),
        path: 'tmp/bag-reference/' + finalName
      });
    }

    if (parts[0] === 'auth' && parts[1] === 'oauth') {
      const {handleOAuth} = await import('../cloudflare/src/oauth.mjs');
      const {localOAuthStore} = await import('../oauth-store.mjs');
      const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
      const requestUrl = proto + '://' + req.headers.host + url.pathname + url.search;
      const raw = ['POST','PUT'].includes(method) ? await readRawBody(req, 20000) : undefined;
      const request = new Request(requestUrl, {method, headers:req.headers, ...(raw ? {body:raw} : {})});
      const result = await handleOAuth(request, process.env, localOAuthStore(loadDb, saveDb), {
        user: async () => requireUser(req, loadDb()), token: () => sessionTokenFrom(req), rateKey: req.socket.remoteAddress || 'unknown',
        userByToken: async token => requireUser({headers:{authorization:'Bearer '+token}}, loadDb()),
        canLink: async (user, password) => {
          if (!String(user.password_hash).startsWith('oauth-only$')) return password.length <= 128 && verifyPassword(password, user.password_hash);
          const session=loadDb().sessions.find(s=>s.token===sessionTokenFrom(req)&&s.user_id===user.id);
          return !!session && Date.parse(session.created_at) > Date.now() - 300000;
        },
        session: async user => {const latest=loadDb();const session=createSession(latest,user);saveDb(latest);return session;},
        cookie: token => sessionCookie(token, SESSION_DAYS * 86400, req)
      });
      result.headers.forEach((value,key) => {if(key!=='set-cookie')res.setHeader(key,value);});
      if(!result.headers.has('cache-control'))res.setHeader('Cache-Control','no-store');
      const cookies=result.headers.getSetCookie();if(cookies.length)res.setHeader('Set-Cookie',cookies);
      res.writeHead(result.status);return res.end(await result.text());
    }
    if (parts[0] === 'auth' && parts[1] === 'phone') {
      const {handlePhoneAuth} = await import('../cloudflare/src/phone.mjs');
      const {localOAuthStore} = await import('../oauth-store.mjs');
      const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
      const requestUrl = proto + '://' + req.headers.host + url.pathname + url.search;
      const raw = ['POST','PUT'].includes(method) ? await readRawBody(req, 20000) : undefined;
      const request = new Request(requestUrl, {method, headers:req.headers, ...(raw ? {body:raw} : {})});
      const result = await handlePhoneAuth(request, process.env, localOAuthStore(loadDb, saveDb), {
        rateKey: req.socket.remoteAddress || 'unknown',
        session: async user => {const latest=loadDb();const session=createSession(latest,user);saveDb(latest);return session;},
        cookie: token => sessionCookie(token, SESSION_DAYS * 86400, req)
      });
      result.headers.forEach((value,key) => {if(key!=='set-cookie')res.setHeader(key,value);});
      if(!result.headers.has('cache-control'))res.setHeader('Cache-Control','no-store');
      const cookies=result.headers.getSetCookie();if(cookies.length)res.setHeader('Set-Cookie',cookies);
      res.writeHead(result.status);return res.end(await result.text());
    }
    /* AUTH */
    if (parts[0] === 'auth' && parts[1] === 'register' && method === 'POST') {
      /* Admin-only: only admin/owner/delegated team manager can create new team members. */
      const actor = requireUser(req, db);
      if (!actor) return sendJson(res, 401, { error: 'Not signed in' });
      const actorArs = loadArsRules(db);
      if (!canManageTeam(actor, actorArs)) return sendJson(res, 403, { error: 'Only admin or owner can create accounts.' });

      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const name = String(body.name || '').trim() || email.split('@')[0] || 'User';
      const password = String(body.password || '');

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return sendJson(res, 400, { error: 'Enter a valid email address.' });
      }
      const policy = passwordPolicyError(password);
      if (policy) return sendJson(res, 400, { error: policy });
      if ((db.users || []).some((u) => u.email.toLowerCase() === email)) {
        return sendJson(res, 409, { error: 'An account with this email already exists.' });
      }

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

      if (role === 'owner' || role === 'admin') {
        if (!canManagePower(actor)) return sendJson(res, 403, { error: 'Only Admin or Owner can create Admin or Owner accounts.' });
        const auth = verifyRoleElevatePassword(db, req, actor, body.confirmPassword);
        if (!auth.ok) return sendJson(res, auth.status, auth.body);
      }

      const fullAccess = (role === 'admin' || role === 'owner' || body.fullAccess) ? 1 : 0;
      const user = {
        id: uid('usr'), email, name: name.slice(0, 120),
        password_hash: hashPassword(password),
        role, role_custom: roleCustom, department,
        is_admin: 0, full_access: fullAccess, phone: '', profile_done: 0,
        photo: '', photo_at: 0, theme: '', mail_off: 0, disabled: 0, last_seen: '',
        first_login_at: '', last_login_at: '',
        created_at: nowISO(), updated_at: nowISO()
      };
      db.users.push(user);
      logActivity(db, req, actor, 'member.created', 'user', user.id, user.name, 'Role: ' + roleDisplay(user));
      touchSyncState(db, 'team');
      saveDb(db);
      const mailOrigin = String(req.headers.origin || (url.protocol + '//' + (req.headers.host || 'localhost')));
      setImmediate(() => { sendWelcomeEmail(email, user.name, password, roleDisplay(user), mailOrigin).catch(() => {}); });
      const arsRules = loadArsRules(db);
      return sendJson(res, 201, { member: memberPayload(user, null, { contact: true, signin: true, arsRules }) });
    }

    if (parts[0] === 'auth' && parts[1] === 'login' && method === 'POST') {
      /* ONE message for BOTH failure paths, on purpose — see worker.js. Saying
         "no such account" only for an unknown address would let anyone test
         which addresses are registered (no username enumeration). */
      const LOGIN_FAILED = 'Invalid email or password. Don’t have an account yet? Create one.';
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      /* "Remember me" is OFF by default: session cookie (no Max-Age) plus the
         12-hour server cap. Ticking it restores the 30-day behaviour. */
      const remember = body.remember === true || body.remember === 'true';
      const blocked = authThrottleCheck(req, email);
      if (blocked != null) return sendAuthLimited(res, blocked);
      if (!email || !password) {
        authThrottleFail(req, email);
        return sendJson(res, 401, { error: LOGIN_FAILED });
      }
      const user = (db.users || []).find((u) => u.email.toLowerCase() === email);
      /* Uniform failure path: same status + message whether email is unknown
         or password is wrong (no username enumeration on login). */
      if (!user || !verifyPassword(password, user.password_hash)) {
        authThrottleFail(req, email);
        return sendJson(res, 401, { error: LOGIN_FAILED });
      }
      applyOwnerBootstrap(user, db);
      authThrottleSuccess(email);
      if (Number(user.disabled || 0) === 1) {
        return sendJson(res, 403, { error: 'This account has been disabled by your administrator.', code: 'ACCOUNT_DISABLED' });
      }
      const arsRules = loadArsRules(db);
      const loginPerms = resolveArsPermissions(user, arsRules).effective;
      const loginIsField = String(req.headers['x-ktm-surface'] || '').toLowerCase() === 'field' || url.searchParams.get('surface') === 'field';
      const effectiveRemember = remember || (loginIsField && body.remember === undefined);
      if (!isAdminEmail(user) && roleRank(permissionRole(user)) < roleRank('owner')) {
        if (loginIsField && loginPerms.fieldAppLogin === false) {
          return sendJson(res, 403, { error: 'Field App sign-in is disabled for your account by your administrator.', code: 'FIELD_APP_DISABLED' });
        }
        if (!loginIsField && loginPerms.login === false) {
          return sendJson(res, 403, { error: 'Portal sign-in for your account is currently paused by your administrator.', code: 'LOGIN_PAUSED' });
        }
      }
      const ttlMs = effectiveRemember ? SESSION_DAYS * 864e5 : SESSION_HOURS_SHORT * 3600 * 1000;
      const sess = createSession(db, user, ttlMs, req);
      logActivity(db, req, user, 'auth.login', 'session', '', user.name, effectiveRemember ? 'Signed in (keep signed in)' : 'Signed in');
      saveDb(db);
      return sendJson(res, 200, { user: publicUser(user, arsRules), token: sess.token, expiresAt: sess.expiresAt }, authSuccessHeaders(sess.token, req, effectiveRemember));
    }

    if (parts[0] === 'auth' && parts[1] === 'logout' && method === 'POST') {
      const token = sessionTokenFrom(req);
      if (token) {
        const sess = (db.sessions || []).find((s) => s.token === token);
        const sessUser = sess ? (db.users || []).find((u) => u.id === sess.user_id) : null;
        db.sessions = (db.sessions || []).filter((s) => s.token !== token);
        if (sessUser) logActivity(db, req, sessUser, 'auth.logout', 'session', '', sessUser.name, 'Signed out');
        saveDb(db);
      }
      return sendJson(res, 200, { ok: true }, {
        'Set-Cookie': sessionCookie('', 0, req)
      });
    }

    if ((parts[0] === 'auth' && parts[1] === 'me' && method === 'GET') ||
        (parts[0] === 'me' && parts.length === 1 && method === 'GET')) {
      const user = requireUser(req, db);
      if (!user) return sendJson(res, 401, { error: 'Not signed in' });
      const arsRules = loadArsRules(db);
      const extraHeaders = user._sessionPersistent && user._sessionToken
        ? authSuccessHeaders(user._sessionToken, req, true)
        : undefined;
      return sendJson(res, 200, { user: publicUser(user, arsRules) }, extraHeaders);
    }

    if (parts[0] === 'avatar' && parts[1] && parts.length === 2 && method === 'GET') {
      const viewer = requireUser(req, db);
      if (!viewer) return sendJson(res, 401, { error: 'Not signed in' });
      const targetId = decodeURIComponent(parts[1]);
      const target = (db.users || []).find((u) => u.id === targetId);
      if (!target || !target.photo) return sendJson(res, 404, { error: 'Avatar not found' });
      const parsed = parsePhotoDataUrl(target.photo);
      if (!parsed.ok || parsed.clear) return sendJson(res, 404, { error: 'Avatar not found' });
      const etag = '"' + String(target.photo_at || 1) + '"';
      const headers = {
        'Content-Type': parsed.mime,
        'Cache-Control': 'private, max-age=604800, immutable',
        'ETag': etag,
        'X-Content-Type-Options': 'nosniff'
      };
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, headers);
        return res.end();
      }
      const buf = Buffer.from(parsed.dataUrl.slice(parsed.dataUrl.indexOf(',') + 1), 'base64');
      res.writeHead(200, headers);
      return res.end(buf);
    }

    // --- Password recovery (owner decision, 2026-10-10) --------------------
    // The fail-closed gate is lifted: a verified delivery channel now exists
    // (outbound SMTP to Gmail on 465, sending as the company mailbox).
    //
    // Uniformity is the load-bearing property here. Whether or not the address
    // has an account, the caller sees the SAME status and the SAME body at every
    // step — accepted, cooling down, over the resend limit, throttled. Account
    // state is only ever revealed by a code the caller already holds.
    if (parts[0] === 'auth' && parts[1] === 'forgot-password' && method === 'POST') {
      const body = await readBody(req);
      Object.assign(db, loadDb()); // readBody awaited; retain other concurrent creations.
      const email = String(body.email || '').trim().toLowerCase();

      // Fail closed, before the throttle and before any account lookup: a
      // deployment with no delivery channel must answer every address
      // identically AND do exactly the same work for each, or the difference in
      // status — or in effort — becomes an oracle.
      if (!recoveryConfigured()) return recoveryUnavailable(res);

      const blocked = recoveryThrottleCheck(req, email);
      if (blocked != null) return sendRecoveryLimited(res, blocked);

      const ACCEPTED = {
        ok: true,
        message: 'If that email has an account, a reset code is on its way. Check your inbox and spam folder.'
      };
      if (!email) return sendJson(res, 200, ACCEPTED);

      // Issuance state is tracked for EVERY address, including ones with no
      // account. If only real accounts were counted, an over-limit reply would
      // confirm the account exists; tracking both keeps the reply identical.
      const issued = recoveryBucket('recovery-issued:' + email);
      const now = Date.now();
      const attemptLive = issued.windowStart && now - issued.windowStart < OTP_TTL_MS;
      const issuedCount = attemptLive ? issued.windowCount : 0;

      if (attemptLive && issuedCount >= 1 + OTP_MAX_RESENDS) {
        return sendJson(res, 429, {
          error: 'Too many codes have been requested for this attempt. Please wait a few minutes and start again.',
          code: 'RESEND_LIMIT'
        }, { 'Retry-After': String(Math.max(1, Math.ceil((issued.windowStart + OTP_TTL_MS - now) / 1000))) });
      }
      if (attemptLive && now < issued.blockedUntil) {
        return sendJson(res, 429, {
          error: 'Please wait a moment before requesting another code.',
          code: 'RESEND_COOLDOWN'
        }, { 'Retry-After': String(Math.max(1, Math.ceil((issued.blockedUntil - now) / 1000))) });
      }

      // A known account gets a code; an unknown one follows the identical path
      // minus the send. The response below is the same either way.
      const user = (db.users || []).find((u) => String(u.email || '').toLowerCase() === email);
      if (user) {
        // `issuedCount` is how many codes this attempt has already produced, so
        // it IS this issuance's resend number: 0 on the first, 1 on the second.
        const otp = issuePasswordReset(db, user, issuedCount);
        const to = user.email;
        const origin = 'http://127.0.0.1:' + PORT;
        const html = recoveryEmailHtml(origin, user.name, otp);
        // Mirror of the Worker's ctx.waitUntil: the reply must not wait on the
        // network, or a known address answers slower than an unknown one and that
        // timing gap becomes an oracle the body no longer exposes.
        setImmediate(() => {
          smtpSend(to, RECOVERY_MAIL_SUBJECT, html, origin).then((sent) => {
            if (sent.ok) {
              // Positive evidence, mirroring the Worker: without it a
              // successful send and one that never ran look identical in the
              // stream, and "no error appeared" is not proof that mail left.
              console.log('recovery.sent', JSON.stringify({ bytes: html.length, inlined: !!sent.inlined, logo: sent.logo || 0, wire: sent.wire || 0 }));
            } else {
              // Deliberately NOT echoed to the caller: a delivery-specific error
              // would only ever fire for real accounts, which is an oracle.
              console.log('recovery.send_failed', JSON.stringify({ reason: sent.reason }));
            }
          }).catch(() => {});
        });
      }

      // Record the issuance for BOTH branches so the counters advance in step.
      if (attemptLive) {
        issued.windowCount += 1;
      } else {
        issued.windowStart = now;
        issued.windowCount = 1;
      }
      issued.blockedUntil = now + OTP_RESEND_COOLDOWN_MS;

      saveDb(db);
      recoveryThrottleHit(req, email);
      return sendJson(res, 200, ACCEPTED);
    }

    // Step 2 of the recovery flow: prove the code BEFORE asking for a new
    // password, so nobody types a password and only then learns the code was
    // wrong. The code is deliberately NOT consumed here — the caller still has
    // to set the password, and burning it now would strand anyone whose chosen
    // password failed policy. It runs through the same gate as the reset below,
    // so the two cannot disagree about what counts as valid.
    if (parts[0] === 'auth' && parts[1] === 'verify-code' && method === 'POST') {
      const body = await readBody(req);
      Object.assign(db, loadDb()); // readBody awaited; retain other concurrent creations.
      const email = String(body.email || '').trim().toLowerCase();
      const code = String(body.code || '').replace(/\s+/g, '');

      // Fail closed first, exactly like the other two recovery routes. With no
      // delivery channel no code can ever exist, and gating AFTER the throttle
      // would let the difference between "503 here" and "429 there" say whether
      // an address has storage behind it.
      if (!recoveryConfigured()) return recoveryUnavailable(res);

      const blocked = recoveryThrottleCheck(req, email);
      if (blocked != null) return sendRecoveryLimited(res, blocked);
      recoveryThrottleHit(req, email);

      const checked = checkResetCode(db, email, code);
      if (checked.rejected) return sendJson(res, 400, checked.rejected);
      return sendJson(res, 200, { ok: true, message: 'Code verified. Choose a new password.' });
    }

    if (parts[0] === 'auth' && parts[1] === 'reset-password' && method === 'POST') {
      const body = await readBody(req);
      Object.assign(db, loadDb()); // readBody awaited; retain other concurrent creations.
      const email = String(body.email || '').trim().toLowerCase();
      const code = String(body.code || '').replace(/\s+/g, '');
      const password = String(body.password || '');

      // Fail closed first, ahead of both the policy check and the throttle: when
      // the channel is off no code can be valid, and answering "bad password"
      // here while forgot-password answers 503 would give one deployment two
      // different faces.
      if (!recoveryConfigured()) return recoveryUnavailable(res);

      // Cheap first among the real checks: a malformed password is a client-side
      // problem and costs no attempt against the code.
      const policy = passwordPolicyError(password);
      if (policy) return sendJson(res, 400, { error: policy });

      const blocked = recoveryThrottleCheck(req, email);
      if (blocked != null) return sendRecoveryLimited(res, blocked);
      recoveryThrottleHit(req, email);

      const checked = checkResetCode(db, email, code);
      if (checked.rejected) return sendJson(res, 400, checked.rejected);
      const user = checked.user;
      const active = checked.row;

      active.used_at = nowISO();
      user.password_hash = hashPassword(password);
      user.updated_at = nowISO();
      // A password change voids every other session: whoever holds the code has
      // proven control of the mailbox, and stale cookies must not outlive that.
      revokeUserSessions(db, user.id, null);
      authThrottleSuccess(user.email);
      logActivity(db, req, user, 'auth.password_changed', 'user', user.id, user.name, 'Reset via verification code');
      saveDb(db);
      return sendJson(res, 200, { ok: true, message: 'Password updated. You can sign in now.' });
    }

    if (parts[0] === 'auth' && parts[1] === 'change-password' && method === 'POST') {
      const sessionUser = requireUser(req, db);
      if (!sessionUser) return sendJson(res, 401, { error: 'Sign in required' });
      const body = await readBody(req);
      const currentPassword = String(body.currentPassword || '');
      const newPassword = String(body.newPassword || '');
      const user = (db.users || []).find((u) => u.id === sessionUser.id);
      if (!user) return sendJson(res, 401, { error: 'Sign in required' });
      if (!verifyPassword(currentPassword, user.password_hash)) {
        return sendJson(res, 400, { error: 'Current password is incorrect.' });
      }
      const policy = passwordPolicyError(newPassword);
      if (policy) return sendJson(res, 400, { error: policy });
      if (verifyPassword(newPassword, user.password_hash)) {
        return sendJson(res, 400, { error: 'New password must be different from the current password.' });
      }
      user.password_hash = hashPassword(newPassword);
      user.updated_at = nowISO();
      const keep = sessionTokenFrom(req);
      revokeUserSessions(db, user.id, keep);
      logActivity(db, req, user, 'auth.password_changed', 'user', user.id, user.name, 'Changed own password');
      saveDb(db);
      return sendJson(res, 200, {
        ok: true,
        message: 'Password changed. Other signed-in sessions were signed out.'
      });
    }

    /* Admin password reset: admin/owner can reset any member's password. */
    if (parts[0] === 'team' && parts[1] === 'reset-password' && method === 'POST') {
      const actor = requireUser(req, db);
      if (!actor) return sendJson(res, 401, { error: 'Sign in required' });
      const actorArs = loadArsRules(db);
      if (!canManageTeam(actor, actorArs)) return sendJson(res, 403, { error: 'Only admin or owner can reset passwords.' });
      const body = await readBody(req);
      const targetId = String(body.userId || '');
      const newPassword = String(body.newPassword || '');
      const target = (db.users || []).find((u) => u.id === targetId);
      if (!target) return sendJson(res, 404, { error: 'User not found' });
      if (isAdminEmail(target) && target.id !== actor.id) {
        return sendJson(res, 403, { error: 'Only the system Admin can reset the system Admin password.' });
      }
      if (String(target.role || '').toLowerCase() === 'admin' && permissionRole(actor) !== 'admin') {
        return sendJson(res, 403, { error: 'Only an Admin can reset another Admin password.' });
      }
      if (!canManagePower(actor) && roleRank(permissionRole(target)) >= roleRank('owner')) {
        return sendJson(res, 403, { error: 'Only full Admin or Owner can reset an Owner password.' });
      }
      const policy = passwordPolicyError(newPassword);
      if (policy) return sendJson(res, 400, { error: policy });
      target.password_hash = hashPassword(newPassword);
      target.updated_at = nowISO();
      revokeUserSessions(db, target.id);
      logActivity(db, req, actor, 'member.password_reset', 'user', target.id, target.name, 'Password reset by admin');
      saveDb(db);
      const mailOrigin = String(req.headers.origin || (url.protocol + '//' + (req.headers.host || 'localhost')));
      setImmediate(() => { sendAdminResetEmail(target.email, target.name, newPassword, mailOrigin, target.mail_off).catch(() => {}); });
      return sendJson(res, 200, { ok: true, message: 'Password reset. The member must sign in again.' });
    }

    if ((parts[0] === 'auth' && parts[1] === 'profile' && (method === 'POST' || method === 'PATCH')) ||
        (parts[0] === 'me' && parts.length === 1 && (method === 'PATCH' || method === 'POST'))) {
      const sessionUser = requireUser(req, db);
      if (!sessionUser) return sendJson(res, 401, { error: 'Sign in required' });
      const body = await readBody(req);
      const user = (db.users || []).find((u) => u.id === sessionUser.id);
      if (!user) return sendJson(res, 401, { error: 'Sign in required' });
      const userArs = loadArsRules(db);
      const next = {
        name: user.name,
        phone: user.phone || '',
        roleCustom: user.role_custom || null,
        department: user.department || '',
        instagram: user.instagram_url || '',
        linkedin: user.linkedin_url || '',
        custom: user.custom_url || '',
        photo: user.photo || '',
        photoAt: Number(user.photo_at || 0),
        theme: user.theme || '',
        mailOff: Number(user.mail_off || 0)
      };
      if (body.department != null) {
        if (!canManageTeam(user, userArs)) {
          return sendJson(res, 403, { error: 'Only admin or owner can change departments.' });
        }
        next.department = departmentValue(body.department);
      }
      if (body.name != null) {
        const name = String(body.name || '').trim().replace(/\s+/g, ' ');
        if (!name) return sendJson(res, 400, { error: 'Name cannot be empty.' });
        next.name = name.slice(0, 120);
      }
      if (body.phone != null) {
        const phone = String(body.phone || '').trim().slice(0, 30);
        if (phone && !/^[0-9+\-().\s]{3,30}$/.test(phone)) {
          return sendJson(res, 400, { error: 'A phone number may contain digits and the characters + - ( ) only.' });
        }
        next.phone = phone;
      }
      if (body.photo !== undefined) {
        const parsedPhoto = parsePhotoDataUrl(body.photo);
        if (parsedPhoto.error) return sendJson(res, 400, { error: parsedPhoto.error });
        next.photo = parsedPhoto.clear ? '' : parsedPhoto.dataUrl;
        next.photoAt = parsedPhoto.clear ? 0 : Date.now();
      }
      if (body.theme != null) {
        const t = String(body.theme || '').trim().toLowerCase();
        if (t && !['light', 'dark', 'system'].includes(t)) {
          return sendJson(res, 400, { error: 'Invalid theme preference.' });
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
        if (parsed.error) return sendJson(res, 400, { error: 'That does not look like an Instagram link.' });
        next.instagram = parsed.value;
      }
      if (body.linkedin != null) {
        const parsed = socialLink('linkedin', body.linkedin);
        if (parsed.error) return sendJson(res, 400, { error: 'That does not look like a LinkedIn link.' });
        next.linkedin = parsed.value;
      }
      /* The "any other link" field — parity with the worker. Same contract as
         the two platform links, but no bare-handle completion: a custom link
         has no platform to complete to, so it must already be an http(s) URL.
         The scheme check is what stops a stray paste smuggling javascript: or
         data: into the button's href. */
      if (body.custom != null) {
        const v = String(body.custom || '').trim().slice(0, 300);
        if (v && !/^https?:\/\/[^\s]+$/i.test(v)) {
          return sendJson(res, 400, { error: 'That does not look like a link. Start it with https://' });
        }
        next.custom = v;
      }
      /* The display title, accepted as `title` or `roleCustom`. Validated by
         parseRoleTitle, which maps NOTHING: a title is wording and can never
         decide power. An explicitly empty value clears it rather than
         erroring, which is how a member undoes a title they no longer want. */
      const rawTitle = body.title != null ? body.title : body.roleCustom;
      if (rawTitle != null) {
        const typed = String(rawTitle).trim();
        if (!typed) {
          next.roleCustom = null;
        } else {
          const parsed = parseRoleTitle(typed);
          if (parsed.error) return sendJson(res, 400, { error: parsed.error });
          next.roleCustom = parsed.roleCustom;
        }
      }
      user.name = next.name;
      user.phone = next.phone;
      user.role_custom = next.roleCustom;
      user.department = next.department;
      user.instagram_url = next.instagram;
      user.linkedin_url = next.linkedin;
      user.custom_url = next.custom;
      user.photo = next.photo;
      user.photo_at = next.photoAt;
      user.theme = next.theme;
      user.mail_off = next.mailOff;
      /* profile_done flips on any successful save: it hides the one-time
         "update your role and info" nudge and appears in no gate. */
      user.profile_done = 1;
      user.updated_at = nowISO();
      if (mailOffChanged) {
        db.access_requests = db.access_requests || [];
        if (next.mailOff === 1) {
          const existingMailReq = db.access_requests.find((r) => r && r.user_id === user.id && r.kind === 'mail' && r.status === 'pending');
          if (!existingMailReq) {
            db.access_requests.unshift({
              id: uid('req'), user_id: user.id, kind: 'mail', perm_key: 'mail_notifications',
              reason: String(body.mailOffReason || 'Member paused non-essential work emails').trim().slice(0, 400),
              status: 'pending', decided_by: '', decided_at: '', note: '', created_at: nowISO()
            });
          }
        } else {
          db.access_requests.forEach((r) => {
            if (r && r.user_id === user.id && r.kind === 'mail' && r.status === 'pending') {
              r.status = 'approved'; r.decided_by = user.id; r.decided_at = nowISO(); r.note = 'Re-enabled by member';
            }
          });
        }
        logActivity(db, req, user, next.mailOff ? 'mail.paused' : 'mail.enabled', 'user', user.id, next.name, next.mailOff ? 'Paused work emails' : 'Re-enabled work emails');
      } else {
        logActivity(db, req, user, 'auth.profile_updated', 'user', user.id, next.name, next.department ? 'Dept: ' + next.department : '');
      }
      touchSyncState(db, 'team');
      saveDb(db);
      return sendJson(res, 200, { user: publicUser(user, userArs) });
    }

    if (parts[0] === 'catalogue') {
      const { syncCatalogue, readCatalogue, catalogueStatus, openCatalogueWorkbook, importCatalogueRows } = await import('../cloudflare/src/catalogue.mjs');
      if (!Array.isArray(db.equipment_catalogue)) db.equipment_catalogue = [];
      if (!db.equipment_catalogue_meta || typeof db.equipment_catalogue_meta !== 'object') db.equipment_catalogue_meta = {};
      const localCatDb = {
        prepare(sql) {
          const makeStmt = (bound) => ({
            sql, bound,
            bind(...args) { return makeStmt(args); },
            async all() {
              if (sql.includes('FROM equipment_catalogue_meta')) {
                return { results: Object.entries(db.equipment_catalogue_meta).map(([key, value]) => ({ key, value })) };
              }
              if (sql.includes('FROM equipment_catalogue')) {
                const sorted = db.equipment_catalogue.slice().sort((a, b) =>
                  String(a.kind).localeCompare(String(b.kind)) ||
                  String(a.make).localeCompare(String(b.make)) ||
                  String(a.model).localeCompare(String(b.model)));
                return { results: sorted.map((r) => ({ kind: r.kind, row_json: r.row_json })) };
              }
              return { results: [] };
            }
          });
          return makeStmt([]);
        },
        async batch(stmts) {
          for (const st of stmts) {
            if (st.sql.startsWith('DELETE FROM equipment_catalogue')) {
              db.equipment_catalogue = [];
            } else if (st.sql.startsWith('INSERT INTO equipment_catalogue')) {
              for (let i = 0; i < st.bound.length; i += 4) {
                db.equipment_catalogue.push({
                  kind: st.bound[i], make: st.bound[i + 1], model: st.bound[i + 2], row_json: st.bound[i + 3]
                });
              }
            } else if (st.sql.startsWith('INSERT OR REPLACE INTO equipment_catalogue_meta')) {
              db.equipment_catalogue_meta[st.bound[0]] = st.bound[1];
            }
          }
          saveDb(db);
        }
      };
      if (parts.length === 2 && parts[1] === 'status' && method === 'GET') {
        const current = requireUser(req, db);
        if (!current) return sendJson(res, 401, { error: 'Sign in to check the connected Excel workbook.' });
        try {
          const canSync = canManagePower(current);
          const status = await catalogueStatus(process.env, localCatDb, canSync && url.searchParams.get('fresh') === '1');
          return sendJson(res, 200, { ok: true, ...status, canSync });
        } catch (e) {
          const notCfg = e && e.code === 'NOT_CONFIGURED';
          return sendJson(res, notCfg ? 503 : 502, {
            error: notCfg ? 'The Excel catalogue connection is not configured.' : 'Workbook status could not be checked. The last saved catalogue is unchanged.',
            code: notCfg ? 'NOT_CONFIGURED' : 'CATALOGUE_STATUS_UNAVAILABLE'
          });
        }
      }
      if (parts.length === 1 && method === 'GET') {
        const stored = await readCatalogue(localCatDb);
        if (!stored) return sendJson(res, 404, { error: 'Catalogue has not been synced yet. Open Quotation Studio and click "Sync Catalogue".' });
        return sendJson(res, 200, { ok: true, catalogue: stored });
      }
      /* Same replies as the Worker's catalogueSyncFailure(): the owner/admin is
         told why a sync failed instead of a bare "retry". */
      const catalogueSyncFailure = (e, fallbackMessage, fallbackCode) => {
        const code = e && e.code ? String(e.code) : '';
        const detail = String(e && e.message ? e.message : e || '').replace(/\s+/g, ' ').slice(0, 240);
        if (code === 'NOT_CONFIGURED') return sendJson(res, 503, { error: 'The Excel catalogue connection is not configured.', code });
        if (code === 'CATALOGUE_BROWSER_SYNC_UNSUPPORTED') return sendJson(res, 501, { error: 'Browser-side sync is not available for this workbook connection.', code, detail });
        if (code === 'INVALID_CATALOGUE_PAYLOAD') return sendJson(res, 400, { error: detail, code });
        if (code === 'CATALOGUE_SOURCE_CHANGED') return sendJson(res, 409, { error: detail, code });
        if (e && (e.status === 400 || e.status === 413)) return sendJson(res, e.status, { error: detail || 'Invalid request body.', code: 'INVALID_CATALOGUE_PAYLOAD' });
        return sendJson(res, 502, { error: fallbackMessage, code: fallbackCode, detail });
      };
      /* Browser-side sync (parity with the Worker): relay the workbook, then
         check and save the rows the owner/admin's browser read from it. */
      if (parts.length === 2 && parts[1] === 'workbook' && method === 'GET') {
        const current = requireUser(req, db);
        if (!current || !canManagePower(current)) {
          return sendJson(res, 403, { error: 'Only the owner (or an elevated admin) can sync the equipment catalogue.' });
        }
        try {
          const file = await openCatalogueWorkbook(process.env);
          const meta = file.sourceMeta;
          const bytes = Buffer.from(await new Response(file.body).arrayBuffer());
          return send(res, 200, bytes, {
            'Content-Type': 'application/octet-stream',
            'X-Catalogue-Source': Buffer.from(JSON.stringify({
              fileId: meta.fileId, fileName: meta.fileName, revision: meta.revision,
              checksum: meta.checksum || '', modifiedAt: meta.modifiedAt || ''
            })).toString('base64url')
          });
        } catch (e) {
          return catalogueSyncFailure(e, 'The workbook could not be read from Google Drive. The last saved catalogue is unchanged.', 'CATALOGUE_SOURCE_UNAVAILABLE');
        }
      }
      if (parts.length === 2 && parts[1] === 'import' && method === 'POST') {
        const current = requireUser(req, db);
        if (!current || !canManagePower(current)) {
          return sendJson(res, 403, { error: 'Only the owner (or an elevated admin) can sync the equipment catalogue.' });
        }
        try {
          const result = await importCatalogueRows(process.env, localCatDb, await readBody(req));
          if (db.excelProductCatalog) { delete db.excelProductCatalog; saveDb(db); }
          return sendJson(res, 200, { ok: true, ...result });
        } catch (e) {
          return catalogueSyncFailure(e, 'The catalogue could not be saved. The last saved catalogue is unchanged.', 'CATALOGUE_IMPORT_FAILED');
        }
      }
      if (method === 'POST' && (parts.length === 1 || (parts.length === 2 && parts[1] === 'sync'))) {
        const current = requireUser(req, db);
        if (!current || !canManagePower(current)) {
          return sendJson(res, 403, { error: 'Only the owner (or an elevated admin) can sync the equipment catalogue.' });
        }
        try {
          const result = await syncCatalogue(process.env, localCatDb);
          if (db.excelProductCatalog) { delete db.excelProductCatalog; saveDb(db); }
          return sendJson(res, 200, { ok: true, ...result });
        } catch (e) {
          return catalogueSyncFailure(e, 'Catalogue sync failed. Save the workbook and retry; the last saved catalogue is unchanged.', 'CATALOGUE_SYNC_FAILED');
        }
      }
    }

    if (parts[0] === 'site' && (parts[1] === 'resolve' || parts[1] === 'resource') && method === 'GET') {
      const user = requireUser(req, db);
      if (!user) return sendJson(res, 401, { error: 'Sign in required' });
      const { resolveLocation, fetchSiteResource } = await import('../cloudflare/src/site-geo.mjs');
      if (!db.site_geo_cache) db.site_geo_cache = {};
      if (!db.site_resource_cache) db.site_resource_cache = {};
      const localGeoDb = {
        prepare(sql) {
          let bound = [];
          return {
            bind(...args) { bound = args; return this; },
            async first() {
              if (sql.includes('site_geo_cache')) return db.site_geo_cache[bound[0]] || null;
              if (sql.includes('site_resource_cache')) return db.site_resource_cache[bound[0]] || null;
              return null;
            },
            async run() {
              /* The lookup waited on an outside service, and other requests have
                 saved since this one loaded the database. Writing that older copy
                 back would undo them (a quotation saved meanwhile went back a
                 revision), so the cache entry goes into the database as it is now. */
              const table = sql.includes('INSERT OR REPLACE INTO site_geo_cache') ? 'site_geo_cache'
                : (sql.includes('INSERT OR REPLACE INTO site_resource_cache') ? 'site_resource_cache' : '');
              if (table) {
                const entry = table === 'site_geo_cache'
                  ? { lat: bound[1], lng: bound[2], display_name: bound[3], source: bound[4], created_at: bound[5] }
                  : { lat: bound[1], lng: bound[2], ghi_annual: bound[3], wind_ms: bound[4], days: bound[5],
                      window_start: bound[6], window_end: bound[7], elevation_m: bound[8], created_at: bound[9] };
                db[table][bound[0]] = entry;
                const latest = loadDb();
                if (!latest[table]) latest[table] = {};
                latest[table][bound[0]] = entry;
                saveDb(latest);
              }
              return { success: true };
            }
          };
        }
      };
      if (parts[1] === 'resolve') {
        const q = String(url.searchParams.get('q') || '');
        try {
          const r = await resolveLocation(process.env, localGeoDb, q);
          return sendJson(res, 200, { ok: true, ...r });
        } catch (e) {
          if (e && e.code === 'NOT_FOUND') return sendJson(res, 404, { error: e.message, code: 'NOT_FOUND' });
          if (e && e.code === 'BAD_QUERY') return sendJson(res, 400, { error: e.message, code: 'BAD_QUERY' });
          return sendJson(res, 502, { error: 'Location resolve failed: ' + (e && e.message ? e.message : e) });
        }
      }
      const lat = parseFloat(url.searchParams.get('lat') || '');
      const lng = parseFloat(url.searchParams.get('lng') || '');
      try {
        const r = await fetchSiteResource(process.env, localGeoDb, lat, lng);
        return sendJson(res, 200, { ok: true, ...r });
      } catch (e) {
        if (e && e.code === 'BAD_COORDINATES') return sendJson(res, 400, { error: e.message, code: 'BAD_COORDINATES' });
        return sendJson(res, 502, { error: 'NASA resource fetch failed: ' + (e && e.message ? e.message : e) });
      }
    }

    if (parts[0] === 'health' && method === 'GET') {
      /* Role configuration warnings — STATE ONLY. This route is
         unauthenticated, so it never names an email, counts admins, or admits
         that a designated admin exists. */
      const warnings = rolesIssues();
      const release = resolveLocalReleaseInfo(db);
      return sendJson(res, 200, {
        ok: true,
        phase: 'E',
        build: 'workspace-5',
        codeVersion: CODE_VERSION,
        release,
        storage: 'local-json',
        time: nowISO(),
        sending: {
          manualChannels: Object.keys(SEND_CHANNELS),
          providerDelivery: false,
          note: 'Manual WhatsApp/email record share_clicked only. Delivered requires a future provider webhook.'
        },
        /* Password recovery. Reports only whether the delivery channel is
           configured — never the address, never a password — so an operator can
           tell "secret not set" apart from "mail is not arriving". The same
           answer goes to every caller, matching the Worker. */
        recovery: {
          selfService: true,
          channel: 'smtp',
          deliveryConfigured: Boolean(String(process.env.SMTP_PASSWORD || '').replace(/\s+/g, '')),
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
          roleCustomTitles: true,
          ownerSeesAll: true,
          /* Parity with the worker's features.elevation. The worker has to
             probe pragma_table_info because the column arrives by migration;
             local storage is a JSON document that always holds the field, so
             elevation is always available here. */
          elevation: true
        },
        warnings
      });
    }

    /* ---------- Public customer portal (token only — no staff session) ---------- */
    if (parts[0] === 'portal' && parts[1] === 'proposal' && method === 'GET') {
      const raw = String(url.searchParams.get('t') || '');
      const tok = findTokenByRaw(db, raw);
      if (!tok || !tokenIsActive(tok)) {
        return sendJson(res, 404, {
          error: 'This proposal link is invalid, expired, or has been revoked. Please contact the sender for a new link or the PDF.'
        });
      }
      const version = (db.versions || []).find((v) => v.id === tok.version_id);
      if (!version) {
        return sendJson(res, 404, { error: 'The published proposal version is no longer available.' });
      }
      let snapshot = null;
      try { snapshot = JSON.parse(version.snapshot_json); } catch (_) {
        return sendJson(res, 500, { error: 'Published proposal data could not be read.' });
      }
      const ua = String(req.headers['user-agent'] || '').slice(0, 180);
      const isPrefetch = /bot|crawl|spider|preview|whatsapp|facebookexternalhit|slackbot|twitterbot|linkedinbot|discordbot|embedly|quora/i.test(ua)
        || String(req.headers['purpose'] || '').toLowerCase() === 'prefetch'
        || String(req.headers['sec-purpose'] || '').toLowerCase().includes('prefetch');
      if (isPrefetch) {
        const ev = recordEvent(db, {
          token_id: tok.id,
          version_id: version.id,
          proposal_id: tok.proposal_id,
          owner_id: tok.owner_id,
          event_type: 'suspected_prefetch',
          meta: { ua }
        });
        notifyFromPortalEvent(db, ev);
      } else {
        if (!tok.first_opened_at) tok.first_opened_at = nowISO();
        tok.last_opened_at = nowISO();
        tok.open_count = (tok.open_count || 0) + 1;
        const ev = recordEvent(db, {
          token_id: tok.id,
          version_id: version.id,
          proposal_id: tok.proposal_id,
          owner_id: tok.owner_id,
          event_type: 'link_opened',
          meta: { ua, openCount: tok.open_count }
        });
        notifyFromPortalEvent(db, ev);
        /* One-way, same rule as the Worker: a quotation that was only 'sent'
           becomes 'viewed' on the first real open. */
        const opened = (db.proposals || []).find(pr => pr.id === tok.proposal_id);
        if (opened && opened.status === 'sent') {
          opened.status = 'viewed';
          opened.updated_at = nowISO();
        }
      }
      saveDb(db);
      const tokenFormat = normalizeLinkFormat('', tok.label || '');
      return sendJson(res, 200, {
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
      if (Number(req.headers['content-length']) > 8192) return sendJson(res, 413, { error: 'Feedback is too large.' });
      const body = await readBody(req, 8192);
      const { submitFeedback, localFeedbackStore } = await feedbackModule;
      const saved = await submitFeedback(localFeedbackStore(loadDb, saveDb), body);
      const latestDb = loadDb();
      touchSyncState(latestDb, 'feedback');
      saveDb(latestDb);
      return sendJson(res, saved.feedback.duplicate ? 200 : 201, saved);
    }
    if (parts[0] === 'portal' && parts[1] === 'feedback' && parts.length === 4 && parts[3] === 'reply' && method === 'POST') {
      const replyUser = requireUser(req, db);
      if (!replyUser) return sendJson(res, 401, { error: 'Sign in required' });
      const replyPerms = resolveArsPermissions(replyUser, loadArsRules(db)).effective;
      const replyCanWrite = !!(replyPerms.exportShare || replyPerms.quotationsWrite);
      if (!replyCanWrite) return sendJson(res, 403, { error: 'Your role can read feedback but cannot send replies.' });
      const body = await readBody(req, 4096);
      const { submitReply, localFeedbackStore } = await feedbackModule;
      const sent = await submitReply(localFeedbackStore(loadDb, saveDb), parts[2], body);
      const latestDb = loadDb();
      touchSyncState(latestDb, 'feedback');
      saveDb(latestDb);
      return sendJson(res, 200, sent);
    }

    if (parts[0] === 'portal' && parts[1] === 'event' && method === 'POST') {
      const body = await readBody(req);
      const raw = String(body.token || url.searchParams.get('t') || '');
      const tok = findTokenByRaw(db, raw);
      if (!tok || !tokenIsActive(tok)) {
        return sendJson(res, 404, { error: 'Invalid or revoked link' });
      }
      const allowed = {
        pdf_download_requested: true,
        section_view: true,
        interest_recorded: true,
        survey_requested: true
      };
      const type = String(body.type || '');
      if (!allowed[type]) {
        return sendJson(res, 400, { error: 'Unknown event type' });
      }
      const ev = recordEvent(db, {
        token_id: tok.id,
        version_id: tok.version_id,
        proposal_id: tok.proposal_id,
        owner_id: tok.owner_id,
        event_type: type,
        meta: sanitizePortalMeta(body.meta)
      });
      notifyFromPortalEvent(db, ev);
      syncLocalPortalEventToCrm(db, tok.proposal_id, type);
      saveDb(db);
      return sendJson(res, 201, { ok: true });
    }

    /* PUBLIC GALLERY LIKES - mirrors platform/cloudflare/src/worker.js.
       The public portfolio page is not behind a login; a visitor is the random
       first-party cookie id, and the (project, visitor) pair is unique so a
       double tap or a re-open cannot inflate a count. */
    if (parts[0] === 'gallery' && parts[1] === 'likes' && parts.length === 2 &&
        (method === 'GET' || method === 'POST')) {
      const visitorMatch = String(req.headers['cookie'] || '').match(/(?:^|;\s*)qs_gallery_visitor=([^;]+)/);
      let visitor = String(req.headers['x-gallery-visitor'] || '').toLowerCase().trim();
      if (!visitor && visitorMatch) {
        try { visitor = decodeURIComponent(visitorMatch[1]).toLowerCase().trim(); } catch (_) { visitor = ''; }
      }
      if (!/^[a-z0-9]{16,40}$/.test(visitor)) visitor = '';
      const validId = (id) => /^[a-z0-9][a-z0-9_-]{2,79}$/.test(id);
      if (!Array.isArray(db.galleryLikes)) db.galleryLikes = [];
      if (method === 'GET') {
        const ids = String(url.searchParams.get('ids') || '').split(',')
          .map(v => v.trim()).filter(validId).slice(0, 80);
        const counts = {};
        ids.forEach(id => { counts[id] = db.galleryLikes.filter(l => l.project_id === id).length; });
        const mine = visitor ? ids.filter(id => db.galleryLikes.some(l => l.project_id === id && l.visitor_id === visitor)) : [];
        return sendJson(res, 200, { counts, mine });
      }
      let body;
      try { body = await readBody(req, 4096); }
      catch (err) { return sendJson(res, err.status || 400, { error: err.message || 'Invalid request.' }); }
      const id = String((body && body.id) || '').trim().toLowerCase();
      if (!validId(id)) return sendJson(res, 400, { error: 'Unknown project.' });
      if (!visitor) return sendJson(res, 400, { error: 'Could not identify this browser. Reload the page and try again.' });
      const liked = !body || body.liked !== false;
      const existing = db.galleryLikes.find(l => l.project_id === id && l.visitor_id === visitor);
      if (liked && !existing) db.galleryLikes.push({ project_id: id, visitor_id: visitor, created_at: nowISO() });
      if (!liked && existing) db.galleryLikes = db.galleryLikes.filter(l => l !== existing);
      if (liked !== !!existing) saveDb(db);
      return sendJson(res, 200, {
        ok: true, id, liked,
        count: db.galleryLikes.filter(l => l.project_id === id).length
      });
    }

    /* PUBLIC GALLERY FEEDBACK - mirrors platform/cloudflare/src/worker.js.
       A visitor may leave a short plain-text note about a project; it is
       stored for the studio and never shown back to other visitors. */
    if (parts[0] === 'gallery' && parts[1] === 'feedback' && parts.length === 2 && method === 'POST') {
      const visitorMatch = String(req.headers['cookie'] || '').match(/(?:^|;\s*)qs_gallery_visitor=([^;]+)/);
      let visitor = String(req.headers['x-gallery-visitor'] || '').toLowerCase().trim();
      if (!visitor && visitorMatch) {
        try { visitor = decodeURIComponent(visitorMatch[1]).toLowerCase().trim(); } catch (_) { visitor = ''; }
      }
      if (!/^[a-z0-9]{16,40}$/.test(visitor)) visitor = '';
      if (!visitor) return sendJson(res, 400, { error: 'Could not identify this browser. Reload the page and try again.' });
      let body;
      try { body = await readBody(req, 4096); }
      catch (err) { return sendJson(res, err.status || 400, { error: err.message || 'Invalid request.' }); }
      const raw = String((body && body.message) || '').replace(/\r\n?/g, '\n').trim();
      if (raw.length < 4) return sendJson(res, 400, { error: 'Write a few words first.' });
      if (raw.length > 1000) return sendJson(res, 400, { error: 'Please keep the note under 1,000 characters.' });
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(raw)) return sendJson(res, 400, { error: 'Use plain text only.' });
      const project = String((body && body.project) || '').trim().toLowerCase();
      if (project && !/^[a-z0-9][a-z0-9_-]{2,79}$/.test(project)) return sendJson(res, 400, { error: 'Unknown project.' });
      const name = String((body && body.name) || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      const rating = Number.isInteger(body && body.rating) && body.rating >= 1 && body.rating <= 5 ? body.rating : null;
      if (!Array.isArray(db.galleryFeedback)) db.galleryFeedback = [];
      const since = new Date(Date.now() - 3600000).toISOString();
      const recent = db.galleryFeedback.filter(f => f.visitor_id === visitor && f.created_at >= since).length;
      if (recent >= 5) return sendJson(res, 429, { error: 'That is a few notes already. Please try again in an hour.' });
      const row = {
        id: 'gfb_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
        project_id: project || null, visitor_id: visitor, name: name || null,
        rating, message: raw, created_at: nowISO()
      };
      db.galleryFeedback.push(row);
      saveDb(db);
      return sendJson(res, 201, { ok: true, id: row.id });
    }

    /* Public Solar Enquiry & Instant PM Surya Ghar Estimate endpoint */
    if (parts[0] === 'crm' && parts[1] === 'public-enquiry' && parts.length === 2 && method === 'OPTIONS') {
      ensureCrmStore(db);
      const preCfg = (db.crm_meta && db.crm_meta.channelConfigs) || {};
      const corsCheck = resolveLocalCrmCorsOrigin(req, url, preCfg.website);
      return send(res, corsCheck.ok ? 204 : 403, '', {
        'Access-Control-Allow-Origin': corsCheck.headerOrigin,
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        Vary: 'Origin'
      });
    }

    if (parts[0] === 'crm' && parts[1] === 'public-enquiry' && parts.length === 2 && method === 'POST') {
      ensureCrmStore(db);
      const preCfg = (db.crm_meta && db.crm_meta.channelConfigs) || {};
      const corsCheck = resolveLocalCrmCorsOrigin(req, url, preCfg.website);
      const corsHeaders = { 'Access-Control-Allow-Origin': corsCheck.headerOrigin, Vary: 'Origin' };
      if (!corsCheck.ok) {
        return sendJson(res, 403, { error: 'Origin is not permitted by Website Form CORS allowlist.' }, corsHeaders);
      }
      if (preCfg.website && preCfg.website.enabled === false && String(req.headers.origin || '') && String(req.headers.origin || '') !== url.origin) {
        return sendJson(res, 403, { error: 'External website enquiry capture is currently paused.', code: 'CONNECTOR_PAUSED' }, corsHeaders);
      }
      const body = await readBody(req);
      if (String(body.website_hp || body.honeypot || '').trim()) {
        return sendJson(res, 200, { ok: true, ignored: true }, corsHeaders);
      }
      const name = String(body.name || '').trim().slice(0, 140);
      const phone = String(body.phone || body.whatsapp || '').trim().slice(0, 40);
      const mobile10 = normalizeIndianMobile10(phone);
      if (!name || !mobile10) {
        return sendJson(res, 400, { error: 'Please enter your name and a valid 10-digit mobile number.' }, corsHeaders);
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
      const utmCamp = String(body.utmCampaign || '').trim().toLowerCase();
      const matchedCamp = utmCamp ? (db.crm_campaigns || []).find((c) => String(c.utm_campaign || '').toLowerCase() === utmCamp) : null;
      const roofType = String(body.roofType || '').trim().slice(0, 80);
      const discom = String(body.discom || '').trim().slice(0, 80);
      const noteParts = [estimate.recommendedKw + ' kWp est.', roofType || '', discom || '', String(body.message || '').trim().slice(0, 180)].filter(Boolean);
      const ins = insertLocalInboundCrmLead(db, {
        name,
        company: String(body.company || '').trim().slice(0, 140),
        phone,
        whatsapp: phone,
        email: String(body.email || '').trim().slice(0, 140),
        city: String(body.city || '').trim().slice(0, 80),
        address: String(body.address || '').trim().slice(0, 240),
        source,
        campaignId: matchedCamp ? matchedCamp.id : '',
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
      const chCfg = db.crm_meta.channelConfigs || {};
      chCfg.website = chCfg.website || { enabled: true, allowedOrigins: '*', totalCaptured: 0 };
      chCfg.website.lastWebhookAt = nowISO();
      if (!ins.duplicate) chCfg.website.totalCaptured = (Number(chCfg.website.totalCaptured) || 0) + 1;
      saveDb(db);
      const bizWa = String((chCfg.whatsapp && chCfg.whatsapp.businessPhone) || '').replace(/\D+/g, '');
      return sendJson(res, ins.duplicate ? 200 : 201, {
        ok: true,
        duplicate: ins.duplicate,
        merged: !!ins.merged,
        leadCode: ins.lead && ins.lead.leadCode,
        estimate,
        businessWhatsapp: bizWa.length >= 10 ? (bizWa.length === 10 ? '91' + bizWa : bizWa) : ''
      }, corsHeaders);
    }

    /* Multi-channel webhook intake & provider webhooks (Website CORS, JustDial, Meta Lead Ads, Google Ads, WhatsApp Cloud). */
    if (parts[0] === 'crm' && parts[1] === 'intake' && parts.length === 2 && method === 'OPTIONS') {
      ensureCrmStore(db);
      const preCfg = (db.crm_meta && db.crm_meta.channelConfigs) || {};
      const corsCheck = resolveLocalCrmCorsOrigin(req, url, preCfg.website);
      return send(res, corsCheck.ok ? 204 : 403, '', {
        'Access-Control-Allow-Origin': corsCheck.headerOrigin,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-CRM-Intake-Key',
        Vary: 'Origin'
      });
    }

    if (parts[0] === 'crm' && parts[1] === 'intake' && parts.length === 2 && (method === 'POST' || method === 'GET')) {
      ensureCrmStore(db);
      const cfg = db.crm_meta.channelConfigs || {};
      const corsCheck = resolveLocalCrmCorsOrigin(req, url, cfg.website);
      const corsHeaders = { 'Access-Control-Allow-Origin': corsCheck.headerOrigin, Vary: 'Origin' };
      if (!corsCheck.ok) {
        return sendJson(res, 403, { error: 'Origin is not permitted by Website Form CORS allowlist.' }, corsHeaders);
      }
      const expectedKey = String(db.crm_meta.intakeKey || '');
      const providedKey = String(req.headers['x-crm-intake-key'] || url.searchParams.get('key') || '').trim();
      if (!providedKey || providedKey !== expectedKey) {
        return sendJson(res, 401, { error: 'Valid CRM intake key required' }, corsHeaders);
      }
      const body = method === 'POST' ? await readBody(req) : Object.fromEntries(url.searchParams.entries());
      const name = String(body.name || body.sender_name || body.full_name || body.customer_name || '').trim().slice(0, 140);
      const phone = String(body.phone || body.sender_mobile || body.mobile || body.whatsapp || '').trim().slice(0, 40);
      if (!name && !phone) return sendJson(res, 400, { error: 'Enquiry name or phone is required' }, corsHeaders);
      const source = String(body.source || body.channel || url.searchParams.get('source') || 'Webhook').trim().slice(0, 60) || 'Webhook';
      const srcLower = source.toLowerCase();
      if ((srcLower.includes('justdial') && cfg.justdial && cfg.justdial.enabled === false) ||
          (srcLower.includes('google form') && cfg.googleForms && cfg.googleForms.enabled === false) ||
          (srcLower.includes('website') && cfg.website && cfg.website.enabled === false) ||
          (srcLower.includes('gmail') && cfg.gmail && cfg.gmail.enabled === false) ||
          (srcLower.includes('outlook') && cfg.outlook && cfg.outlook.enabled === false) ||
          (srcLower.includes('linkedin') && cfg.linkedin && cfg.linkedin.enabled === false)) {
        return sendJson(res, 403, { error: source + ' connector is currently paused in Settings -> Connections.', code: 'CONNECTOR_PAUSED' }, corsHeaders);
      }
      const extId = String(body.leadid || body.UNIQUE_QUERY_ID || body.externalId || '').trim();
      const inserted = insertLocalInboundCrmLead(db, {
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
      }
      saveDb(db);
      return sendJson(res, inserted.duplicate ? 200 : 201, { ok: true, duplicate: inserted.duplicate, lead: inserted.lead }, corsHeaders);
    }

    if (parts[0] === 'crm' && parts[1] === 'webhooks' && parts[2] === 'meta' && parts.length === 3) {
      ensureCrmStore(db);
      const cfg = db.crm_meta.channelConfigs;
      const verifyTok = String((cfg.meta && cfg.meta.verifyToken) || '');
      if (method === 'GET') {
        const hubMode = url.searchParams.get('hub.mode');
        const hubToken = url.searchParams.get('hub.verify_token');
        const hubChallenge = url.searchParams.get('hub.challenge') || '';
        if (hubMode === 'subscribe' && verifyTok && hubToken === verifyTok) {
          return send(res, 200, String(hubChallenge), { 'Content-Type': 'text/plain; charset=utf-8' });
        }
        return sendJson(res, 403, { error: 'Meta webhook verify_token mismatch' });
      }
      if (method === 'POST') {
        if (cfg.meta && cfg.meta.enabled === false) {
          return sendJson(res, 403, { error: 'Meta Lead Ads connector is currently paused in Settings -> Connections.', code: 'CONNECTOR_PAUSED' });
        }
        const providedTok = String(url.searchParams.get('token') || req.headers['x-hub-verify-token'] || '').trim();
        if (!verifyTok || providedTok !== verifyTok) {
          return sendJson(res, 401, { error: 'Valid Meta webhook token required' });
        }
        const body = await readBody(req);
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
            const ins = insertLocalInboundCrmLead(db, {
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
        saveDb(db);
        return sendJson(res, 201, { ok: true, captured: created.length, leads: created });
      }
    }

    if (parts[0] === 'crm' && parts[1] === 'webhooks' && parts[2] === 'google' && parts.length === 3 && method === 'POST') {
      ensureCrmStore(db);
      const cfg = db.crm_meta.channelConfigs;
      if (cfg.googleAds && cfg.googleAds.enabled === false) {
        return sendJson(res, 403, { error: 'Google Ads webhook is currently paused in Settings -> Connections.', code: 'CONNECTOR_PAUSED' });
      }
      const body = await readBody(req);
      const expectedGKey = String((cfg.googleAds && cfg.googleAds.webhookKey) || '');
      const sentKey = String(body.google_key || url.searchParams.get('key') || '').trim();
      if (!expectedGKey || sentKey !== expectedGKey) {
        return sendJson(res, 401, { error: 'Invalid google_key for Google Ads webhook' });
      }
      const cols = Array.isArray(body.user_column_data) ? body.user_column_data : [];
      const colMap = {};
      for (const c of cols) {
        if (c && c.column_id) colMap[String(c.column_id).toUpperCase()] = c.string_value || '';
      }
      const name = String(colMap.FULL_NAME || [colMap.FIRST_NAME, colMap.LAST_NAME].filter(Boolean).join(' ') || body.name || '').trim();
      const phone = String(colMap.PHONE_NUMBER || body.phone || '').trim();
      if (!name && !phone) return sendJson(res, 400, { error: 'Google Ads payload missing FULL_NAME and PHONE_NUMBER' });
      const leadId = String(body.lead_id || '').trim();
      const ins = insertLocalInboundCrmLead(db, {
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
      saveDb(db);
      return sendJson(res, ins.duplicate ? 200 : 201, { ok: true, duplicate: ins.duplicate, lead: ins.lead });
    }

    if (parts[0] === 'crm' && parts[1] === 'webhooks' && parts[2] === 'whatsapp' && parts.length === 3) {
      ensureCrmStore(db);
      const cfg = db.crm_meta.channelConfigs;
      const verifyTok = String((cfg.whatsapp && cfg.whatsapp.verifyToken) || '');
      if (method === 'GET') {
        const hubMode = url.searchParams.get('hub.mode');
        const hubToken = url.searchParams.get('hub.verify_token');
        const hubChallenge = url.searchParams.get('hub.challenge') || '';
        if (hubMode === 'subscribe' && verifyTok && hubToken === verifyTok) {
          return send(res, 200, String(hubChallenge), { 'Content-Type': 'text/plain; charset=utf-8' });
        }
        return sendJson(res, 403, { error: 'WhatsApp webhook verify_token mismatch' });
      }
      if (method === 'POST') {
        if (cfg.whatsapp && cfg.whatsapp.enabled === false) {
          return sendJson(res, 403, { error: 'WhatsApp Cloud webhook is currently paused in Settings -> Connections.', code: 'CONNECTOR_PAUSED' });
        }
        const providedTok = String(url.searchParams.get('token') || req.headers['x-hub-verify-token'] || '').trim();
        if (!verifyTok || providedTok !== verifyTok) {
          return sendJson(res, 401, { error: 'Valid WhatsApp webhook token required' });
        }
        const body = await readBody(req);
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
                ? db.crm_leads.find((l) => normalizeIndianMobile10(l.phone) === digits10 || normalizeIndianMobile10(l.whatsapp) === digits10)
                : null;
              if (existingLead) {
                const stamp = nowISO();
                existingLead.timeline = Array.isArray(existingLead.timeline) ? existingLead.timeline : [];
                existingLead.timeline.unshift({ id: uid('tl'), type: 'whatsapp', text: 'Inbound WhatsApp: ' + textBody.slice(0, 400), byName: profileName, createdAt: stamp });
                existingLead.updated_at = stamp;
                touchSyncState(db, 'crm');
              } else {
                insertLocalInboundCrmLead(db, {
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
        saveDb(db);
        return sendJson(res, 200, { ok: true, processed });
      }
    }

    /* Everything below needs a staff session */
    const user = requireUser(req, db);
    if (!user) return sendJson(res, 401, { error: 'Sign in required' });

    const arsRules = loadArsRules(db);
    const arsResolved = resolveArsPermissions(user, arsRules);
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
    const canAmcDelete = requireRole(user, 'manager');
    const canWriteAmc = canAmcSitesWrite;
    const canWriteGallery = !!userPerms.galleryWrite;
    const canViewAnalytics = !!userPerms.analytics;
    const canAdmin = canManageTeam(user, arsRules);
    const canPower = canManagePower(user);
    const isFieldSurface = String(req.headers['x-ktm-surface'] || '').toLowerCase() === 'field' || url.searchParams.get('surface') === 'field';
    if (isFieldSurface && !canPower && !canFieldAppLogin && parts[0] !== 'auth') {
      return sendJson(res, 403, { error: 'Field App access is disabled for your account. Contact your administrator to enable App Login in Access Control.', code: 'FIELD_APP_DISABLED' });
    }
    if (!canPower) {
      if (parts[0] === 'proposals' && !checkArsCustomGate(arsResolved, 'panel:proposals', true)) {
        return sendJson(res, 403, { error: 'Quotations access is restricted for your account by a custom Access Control policy.', code: 'CUSTOM_CONTROL_DENIED' });
      }
      if (parts[0] === 'proposals' && parts[1] && parts.length === 2 && method === 'DELETE' && !checkArsCustomGate(arsResolved, 'action:proposalDelete', true)) {
        return sendJson(res, 403, { error: 'Deleting quotations is disabled for your account by Access Control.', code: 'CUSTOM_CONTROL_DENIED' });
      }
      if (parts[0] === 'amc' && !isFieldSurface && !checkArsCustomGate(arsResolved, 'panel:amc', true)) {
        return sendJson(res, 403, { error: 'AMC panel access is restricted for your account by Access Control.', code: 'CUSTOM_CONTROL_DENIED' });
      }
      if (parts[0] === 'amc' && parts[1] === 'excel' && method !== 'GET' && !checkArsCustomGate(arsResolved, 'action:amcExcelSync', true)) {
        return sendJson(res, 403, { error: 'AMC Excel import/sync is disabled for your account by Access Control.', code: 'CUSTOM_CONTROL_DENIED' });
      }
      if (parts[0] === 'amc' && parts[1] === 'report' && !checkArsCustomGate(arsResolved, 'action:fieldCustomerReport', true)) {
        return sendJson(res, 403, { error: 'Customer service report access is disabled for your account by Access Control.' });
      }
      if (parts[0] === 'reports' && parts[1] === 'drive' && !checkArsCustomGate(arsResolved, 'panel:reports', true)) {
        return sendJson(res, 403, { error: 'Reports & Analytics access is restricted for your account by Access Control.' });
      }
      if (parts[0] === 'crm' && !(parts[1] === 'connections' && method === 'GET') && !checkArsCustomGate(arsResolved, 'panel:sales', true)) {
        return sendJson(res, 403, { error: 'Sales & CRM access is restricted for your account by Access Control.' });
      }
      if (parts[0] === 'finance' && !checkArsCustomGate(arsResolved, 'panel:finance', true)) {
        return sendJson(res, 403, { error: 'Finance & Billing access is restricted for your account by Access Control.' });
      }
      if (parts[0] === 'gallery' && method !== 'GET' && !checkArsCustomGate(arsResolved, 'panel:gallery', true)) {
        return sendJson(res, 403, { error: 'Gallery management is restricted for your account by Access Control.' });
      }
    }
    /* Owner-sees-all + ARS allProposals — parity with the worker's OWN_SCOPE SQL guard. */
    const scope = userPerms.allProposals ? null : String((user && user.id) || '');

    if (parts[0] === 'sync-state' && parts.length === 1 && method === 'GET') {
      return sendJson(res, 200, readSyncState(db));
    }

    /* FEEDBACK INBOX - parity with platform/cloudflare/src/worker.js.
       Project notes and quotation notes in one list, one handled marker. */
    if (parts[0] === 'feedback' && method === 'GET' && (parts.length === 1 || parts[1] === 'export')) {
      const inbox = await inboxModule;
      const catalog = await galleryCatalogModule;
      if (!Array.isArray(db.galleryLikes)) db.galleryLikes = [];
      if (!Array.isArray(db.galleryFeedback)) db.galleryFeedback = [];
      if (!Array.isArray(db.feedbackState)) db.feedbackState = [];
      if (!Array.isArray(db.events)) db.events = [];
      const proposals = Array.isArray(db.proposals) ? db.proposals : [];
      const proposalFeedback = db.events
        .filter(e => e.event_type === 'proposal_feedback')
        .filter(e => scope === null || e.owner_id === scope)
        .map(e => {
          const proposal = proposals.find(pr => pr.id === e.proposal_id) || {};
          return {
            id: e.id,
            proposal_id: e.proposal_id,
            owner_id: e.owner_id,
            meta_json: e.meta_json,
            created_at: e.created_at,
            ref: proposal.ref,
            customer_name: proposal.customer_name,
            title: proposal.title
          };
        });
      const built = inbox.buildInbox({
        projectFeedback: db.galleryFeedback,
        proposalFeedback,
        likes: db.galleryLikes,
        state: db.feedbackState,
        projects: catalog.GALLERY_BY_ID
      });
      const opts = {
        source: String(url.searchParams.get('source') || 'all'),
        status: String(url.searchParams.get('status') || 'all'),
        rating: Number(url.searchParams.get('rating') || 0) || 0,
        q: String(url.searchParams.get('q') || '').slice(0, 120),
        proposal: String(url.searchParams.get('proposal') || '').slice(0, 80),
        project: String(url.searchParams.get('project') || '').slice(0, 120)
      };
      const matchedItems = inbox.filterItems(built.items, opts);
      if (parts[1] === 'export') {
        if (!canExportShare) return sendJson(res, 403, { error: 'Your role or ARS policy cannot export feedback.' });
        const stamp = nowISO().slice(0, 10);
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="ktm-feedback-' + stamp + '.csv"',
          'Cache-Control': 'no-store'
        });
        res.end(inbox.inboxCsv(matchedItems));
        return;
      }
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 40));
      const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
      return sendJson(res, 200, {
        items: matchedItems.slice(offset, offset + limit),
        stats: built.stats,
        matched: matchedItems.length,
        hasMore: offset + limit < matchedItems.length
      });
    }
    if (parts[0] === 'feedback' && parts[1] && parts.length === 2 && method === 'PATCH') {
      if (!canWrite) return sendJson(res, 403, { error: 'Your role can read feedback but cannot mark it handled.' });
      const inbox = await inboxModule;
      const key = inbox.parseKey(decodeURIComponent(parts[1]));
      if (!key) return sendJson(res, 400, { error: 'Unknown feedback item.' });
      let body;
      try { body = await readBody(req, 4096); }
      catch (err) { return sendJson(res, err.status || 400, { error: err.message || 'Invalid request.' }); }
      const patch = inbox.readHandledPatch(body);
      if (patch.error) return sendJson(res, 400, { error: patch.error });
      if (!Array.isArray(db.feedbackState)) db.feedbackState = [];
      const existing = db.feedbackState.find(r => r.source === key.source && r.item_id === key.id);
      if (patch.handled) {
        const at = nowISO();
        if (existing) { existing.handled_at = at; existing.handled_by = user.id; }
        else db.feedbackState.push({ source: key.source, item_id: key.id, handled_at: at, handled_by: user.id });
      } else if (existing) {
        db.feedbackState = db.feedbackState.filter(r => r !== existing);
      }
      touchSyncState(db, 'feedback');
      saveDb(db);
      return sendJson(res, 200, {
        ok: true, id: key.source + ':' + key.id,
        handled: patch.handled, handledAt: patch.handled ? nowISO() : null
      });
    }
    if (parts[0] === 'feedback' && parts[1] && parts.length === 2 && method === 'DELETE') {
      /* Deleting a note removes the source row and its handled marker. */
      if (!canAdmin) return sendJson(res, 403, { error: 'Only the owner can delete feedback.' });
      const inbox = await inboxModule;
      const key = inbox.parseKey(decodeURIComponent(parts[1]));
      if (!key) return sendJson(res, 400, { error: 'Unknown feedback item.' });
      if (key.source === 'project') {
        if (Array.isArray(db.galleryFeedback)) db.galleryFeedback = db.galleryFeedback.filter(r => r.id !== key.id);
      } else if (Array.isArray(db.events)) {
        db.events = db.events.filter(e => !(e.id === key.id && e.event_type === 'proposal_feedback'));
      }
      if (Array.isArray(db.feedbackState)) db.feedbackState = db.feedbackState.filter(r => !(r.source === key.source && r.item_id === key.id));
      touchSyncState(db, 'feedback');
      saveDb(db);
      return sendJson(res, 200, { ok: true, id: key.source + ':' + key.id, deleted: true });
    }

    /* AMC & MAINTENANCE SITE MASTER, FIELD WORKFLOW, REPORTS & EXCEL SYNC */
    async function loadLocalAmcBundle(opts = {}) {
      await ensureLocalAmcSeeded(db);
      const ex = await excelCatalogModule;
      const rankAmc = (lbl) => lbl === 'Active' ? 0 : lbl === 'Needs verification' ? 1 : lbl === 'Expired' ? 2 : lbl === 'Paused' ? 3 : 4;
      const sites = (db.amc_contracts || []).map(publicAmc).sort((a, b) => {
        const ra = rankAmc(a.amcStatus) - rankAmc(b.amcStatus);
        if (ra !== 0) return ra;
        const ca = String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
        if (ca !== 0) return ca;
        return String(a.siteCode || '').localeCompare(String(b.siteCode || ''));
      });
      const siteMap = new Map(sites.map((s) => [s.id, s]));
      const workEntries = (db.amc_work_entries || [])
        .slice()
        .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
        .slice(0, 500)
        .map((w) => publicAmcWorkEntry(w, siteMap));
      const workByTask = new Map();
      for (let i = workEntries.length - 1; i >= 0; i -= 1) {
        const w = workEntries[i];
        if (!workByTask.has(w.taskId)) workByTask.set(w.taskId, []);
        workByTask.get(w.taskId).push(w);
      }
      const todayStr = nowISO().slice(0, 10);
      const tasks = (db.amc_tasks || [])
        .slice()
        .sort((a, b) => String(a.planned_date || '').localeCompare(String(b.planned_date || '')) || String(b.created_at || '').localeCompare(String(a.created_at || '')))
        .map((t) => publicAmcTask(t, siteMap, workByTask, todayStr));
      const auditLogs = (db.amc_audit_logs || []).slice(0, 400).map(publicAmcAudit);
      const allUsers = (db.users || []).slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
      const members = allUsers.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email || '',
        role: storedRoleWord(u),
        roleLabel: roleDisplay(u),
        department: departmentValue(u.department) || '',
        phone: u.phone || '',
        active: !u.disabled,
        lastSeenAt: u.last_seen || ''
      }));
      const engineers = members
        .filter((m) => m.active && String(m.role || '').toLowerCase() !== 'viewer')
        .map((m) => ({
          id: m.id,
          name: m.name,
          department: m.department,
          roleLabel: m.roleLabel,
          role: m.role
        }));
      const currentFingerprint = (ex && typeof ex.computeAmcFingerprint === 'function')
        ? ex.computeAmcFingerprint({ sites, tasks, workEntries })
        : crypto.createHash('sha256').update(JSON.stringify({ s: sites.length, t: tasks.length, w: workEntries.length })).digest('hex');
      const rawCfg = loadLocalAmcExcelConfig(db);
      const excelCfg = (ex && typeof ex.resolveEffectiveAmcExcelConfig === 'function')
        ? ex.resolveEffectiveAmcExcelConfig(rawCfg, process.env)
        : rawCfg;
      let syncState = 'unconfigured', remoteChanged = false, dashboardChanged = false, remoteError = '';
      if (excelCfg.fileId) {
        if (opts.checkRemote && ex && typeof ex.fetchAmcRemoteWorkbook === 'function') {
          try {
            const remoteMeta = await ex.fetchAmcRemoteWorkbook(excelCfg, process.env, {
              metaOnly: true,
              ...(typeof globalThis.__AMC_SYNC_FETCH === 'function' ? { fetch: globalThis.__AMC_SYNC_FETCH } : {})
            });
            const latestRemoteCheck = remoteMeta.remoteChecksum || (remoteMeta.parsed && remoteMeta.parsed.sitesFingerprint) || '';
            if (excelCfg.lastRemoteChecksum && latestRemoteCheck && latestRemoteCheck !== excelCfg.lastRemoteChecksum) {
              remoteChanged = true;
            } else if (remoteMeta.modifiedTime && excelCfg.lastRemoteModifiedAt && remoteMeta.modifiedTime !== excelCfg.lastRemoteModifiedAt) {
              remoteChanged = true;
            } else if (!excelCfg.lastSyncedAt && latestRemoteCheck) {
              remoteChanged = true;
            }
            excelCfg.lastCheckedAt = nowISO();
            excelCfg.lastRemoteName = remoteMeta.fileName || excelCfg.fileName;
            if (remoteMeta.mimeType) excelCfg.remoteMimeType = remoteMeta.mimeType;
            excelCfg.lastRemoteSeenChecksum = latestRemoteCheck;
            saveLocalAmcExcelConfig(db, excelCfg);
            saveDb(db);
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
      const writablePush = Boolean(process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON && String(process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON).trim());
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
          configured: Boolean(excelCfg.fileId),
          disconnected: Boolean(excelCfg.disconnected),
          autoConnected: Boolean(excelCfg.autoConnected),
          isDefaultDrive: Boolean(excelCfg.isDefaultDrive),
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

    async function mergeLocalAmcBundle(parsed, sourceLabel, cfg = {}, members = [], mergeOpts = {}) {
      const ex = await excelCatalogModule;
      const ts = nowISO();
      const remoteParsed = (parsed && Array.isArray(parsed.sites)) ? parsed : { sites: Array.isArray(parsed) ? parsed : [], tasks: [] };

      if (ex && typeof ex.planAmcTwoWayMerge === 'function') {
        const existingSites = (db.amc_contracts || []).map(publicAmc);
        const existingTasks = (db.amc_tasks || []).map((t) => ({
          id: t.id,
          siteId: t.site_id,
          type: t.task_type,
          taskType: t.task_type,
          scheduledDate: t.planned_date,
          plannedDate: t.planned_date,
          assigneeId: t.assignee_id || '',
          assignedName: t.assignee_name || '',
          status: String(t.status || 'Scheduled').toLowerCase(),
          holdReason: t.hold_reason || '',
          startedAt: t.started_at || '',
          completedAt: t.completed_at || '',
          notes: t.notes || '',
          updatedAt: t.updated_at || t.created_at || '',
          lastByName: t.updated_by_name || ''
        }));
        const effectiveCfg = mergeOpts.isManualImport
          ? Object.assign({}, cfg || {}, { isManualImport: true })
          : (cfg || {});
        const plan = ex.planAmcTwoWayMerge({
          existingSites,
          existingTasks,
          remoteParsed,
          members,
          config: effectiveCfg,
          mode: mergeOpts.mode || 'two_way',
          remoteModifiedTime: mergeOpts.remoteModifiedTime || '',
          nowIso: ts
        });

        let added = 0, updated = 0, tasksAdded = 0, tasksUpdated = 0;
        const byCodeToId = new Map((db.amc_contracts || []).map((r) => [String(r.site_code || '').trim().toUpperCase(), r.id]));
        const byId = new Map((db.amc_contracts || []).map((r) => [r.id, r]));

        for (const row of plan.sitesToInsert) {
          const normCode = String(row.siteCode || '').trim().toUpperCase();
          const code = normCode || nextLocalAmcSiteCode(db);
          const amcLabel = localNormalizeAmcStatus(row.amcStatus);
          const id = (row.id && /^[a-z0-9_-]{3,60}$/i.test(row.id) && !byId.has(row.id)) ? row.id : uid('amc');
          const rec = {
            id, owner_id: user.id, proposal_id: null, site_code: code,
            customer_name: row.customerName || '', site_name: row.siteName || code,
            phone: row.phone || '', location: row.location || '', capacity_kw: row.capacityKw || '',
            subsidy: localNormalizeAmcSubsidy(row.subsidy), amc_status: amcLabel,
            service_scope: localNormalizeAmcScope(row.serviceScope), visit_freq: localNormalizeAmcFreq(row.visitFreq),
            plan_type: String(row.serviceScope || '').includes('Only visit') ? 'Preventive' : 'Comprehensive',
            start_date: row.startDate || null, end_date: row.endDate || null,
            next_service_at: row.nextServiceAt || null, last_service_at: row.lastServiceAt || null,
            assigned_to: row.assignedTo || null, assigned_name: row.assignedName || '',
            status: row.statusCode || statusCodeFromAmcLabel(amcLabel),
            notes: row.remarks || '', remarks: row.remarks || '',
            source_label: row.sourceLabel || sourceLabel, updated_by: row.updatedBy || user.name,
            visit_count: Math.max(0, Number(row.visitCount) || 0),
            created_at: row.updatedAt || ts, updated_at: row.updatedAt || ts
          };
          db.amc_contracts.push(rec);
          byId.set(id, rec);
          byCodeToId.set(code, id);
          added += 1;
        }

        for (const u of plan.sitesToUpdate) {
          const existing = byId.get(u.id);
          if (!existing) continue;
          const nextScope = localNormalizeAmcScope(u.serviceScope);
          Object.assign(existing, {
            customer_name: u.customerName || '',
            site_name: u.siteName || '',
            phone: u.phone || '',
            location: u.location || '',
            capacity_kw: u.capacityKw || '',
            subsidy: localNormalizeAmcSubsidy(u.subsidy),
            amc_status: localNormalizeAmcStatus(u.amcStatus),
            service_scope: nextScope,
            visit_freq: localNormalizeAmcFreq(u.visitFreq),
            plan_type: nextScope.includes('Only visit') ? 'Preventive' : 'Comprehensive',
            status: u.statusCode || statusCodeFromAmcLabel(u.amcStatus),
            start_date: u.startDate || null,
            end_date: u.endDate || null,
            last_service_at: u.lastServiceAt || null,
            next_service_at: u.nextServiceAt || null,
            visit_count: Math.max(0, Number(u.visitCount) || 0),
            assigned_to: u.assignedTo !== undefined ? (u.assignedTo || null) : existing.assigned_to,
            assigned_name: u.assignedName || '',
            remarks: u.remarks || '',
            notes: u.remarks || '',
            source_label: u.sourceLabel || existing.source_label || sourceLabel,
            updated_by: u.updatedBy || user.name,
            updated_at: u.updatedAt || ts
          });
          updated += 1;
        }

        const resolveSiteIdForTask = (t) => {
          if (t.siteId && byId.has(t.siteId)) return t.siteId;
          const sc = String(t.siteCode || '').trim().toUpperCase();
          if (sc && byCodeToId.has(sc)) return byCodeToId.get(sc);
          const sn = String(t.siteName || '').trim().toLowerCase();
          if (sn) {
            for (const s of (db.amc_contracts || [])) {
              if (String(s.site_name || '').trim().toLowerCase() === sn) return s.id;
            }
          }
          return '';
        };
        const taskById = new Map((db.amc_tasks || []).map((t) => [t.id, t]));

        for (const rt of plan.tasksToInsert) {
          const targetSiteId = resolveSiteIdForTask(rt);
          if (!targetSiteId) continue;
          const tid = (rt.id && /^[a-z0-9_-]{3,80}$/i.test(rt.id) && !taskById.has(rt.id)) ? rt.id : uid('amct');
          const statusLbl = rt.status === 'in_progress' ? 'In progress'
            : (rt.status === 'hold' || rt.status === 'cancelled') ? 'Hold' : 'Scheduled';
          const holdReason = rt.status === 'cancelled' && !rt.holdReason ? 'Cancelled in Excel' : (rt.holdReason || '');
          const rec = {
            id: tid, site_id: targetSiteId,
            task_type: AMC_TASK_TYPES.has(rt.type) ? rt.type : 'Cleaning',
            planned_date: rt.scheduledDate || ts.slice(0, 10),
            assignee_id: rt.assigneeId || '', assignee_name: rt.assigneeName || 'Unassigned',
            status: statusLbl, hold_reason: holdReason,
            started_at: rt.startedAt || null, completed_at: null, notes: rt.notes || '',
            created_by_id: user.id, created_by_name: rt.updatedBy || user.name,
            created_at: rt.updatedAt || ts, updated_by_name: rt.updatedBy || user.name, updated_at: rt.updatedAt || ts
          };
          db.amc_tasks.push(rec);
          taskById.set(tid, rec);
          tasksAdded += 1;
        }

        for (const ut of plan.tasksToUpdate) {
          const existingTask = taskById.get(ut.id);
          if (!existingTask) continue;
          const statusLbl = ut.status === 'in_progress' ? 'In progress'
            : (ut.status === 'hold' || ut.status === 'cancelled') ? 'Hold' : 'Scheduled';
          const holdReason = ut.status === 'cancelled' && !ut.holdReason ? 'Cancelled in Excel' : (ut.holdReason || '');
          existingTask.task_type = AMC_TASK_TYPES.has(ut.taskType) ? ut.taskType : existingTask.task_type;
          existingTask.planned_date = ut.plannedDate || existingTask.planned_date;
          existingTask.assignee_id = ut.assigneeId || '';
          existingTask.assignee_name = ut.assigneeName || 'Unassigned';
          existingTask.status = statusLbl;
          existingTask.hold_reason = holdReason;
          existingTask.notes = ut.notes || '';
          existingTask.updated_by_name = user.name;
          existingTask.updated_at = ts;
          tasksUpdated += 1;
        }

        return {
          added,
          updated,
          deleted: 0,
          tasksAdded,
          tasksUpdated,
          tasksDeleted: 0,
          skippedDeletedSites: plan.skippedDeletedSites || 0
        };
      }

      return { added: 0, updated: 0, deleted: 0, tasksAdded: 0, tasksUpdated: 0, tasksDeleted: 0, skippedDeletedSites: 0 };
    }

    function describeLocalAmcPushError(reason) {
      if (reason === 'NO_SERVICE_ACCOUNT') return 'Read-only Drive link mode — configure GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON to push back to Google Drive.';
      if (reason === 'DRIVE_UPLOAD_FORBIDDEN' || reason === 'SHEETS_WRITE_FORBIDDEN') return 'Google Drive permission denied — share the sheet as Editor with the service account.';
      if (reason === 'DRIVE_META_FAILED') return 'Could not read Google Drive file metadata before upload.';
      if (reason === 'SHEETS_BATCH_WRITE_FAILED') return 'Google Sheets API write failed during sync.';
      if (reason === 'WRITE_SCOPE_UNAVAILABLE') return 'Service account write token could not be issued.';
      return 'Drive Excel update failed (' + (reason || 'unknown error') + ').';
    }

    async function executeLocalAmcTwoWaySync(opts = {}) {
      const ex = await excelCatalogModule;
      const cfg = (ex && typeof ex.resolveEffectiveAmcExcelConfig === 'function')
        ? ex.resolveEffectiveAmcExcelConfig(loadLocalAmcExcelConfig(db), process.env)
        : loadLocalAmcExcelConfig(db);
      if (opts.sourceUrl || opts.fileId) {
        const src = ex.normalizeGoogleAmcSource(opts.sourceUrl || opts.fileId, opts.sourceType);
        cfg.fileId = src.fileId; cfg.sourceType = src.sourceType; cfg.sourceUrl = src.sourceUrl;
        cfg.disconnected = false; cfg.customOverride = src.fileId !== (ex.DEFAULT_AMC_DRIVE_FILE_ID || '');
      }
      if (!cfg.fileId) throw Object.assign(new Error('No AMC Google Sheet or Drive Excel file connected yet.'), { code: 'NOT_CONFIGURED' });
      const syncMode = String(opts.mode || 'two_way').toLowerCase();
      const syncStartIso = nowISO();
      const staleGuard = Boolean(opts.skipSaveIfNewer || opts.autoReason);
      if (!staleGuard) {
        cfg.lastManualSyncStartAt = syncStartIso;
        saveLocalAmcExcelConfig(db, cfg);
        saveDb(db);
      }
      const syncFetchImpl = opts.fetchImpl || (typeof globalThis.__AMC_SYNC_FETCH === 'function' ? globalThis.__AMC_SYNC_FETCH : null);
      const fetchOpts = syncFetchImpl ? { fetch: syncFetchImpl } : {};
      const pulled = await ex.fetchAmcRemoteWorkbook(cfg, process.env, fetchOpts);
      if (staleGuard) {
        const freshCheck = (ex && typeof ex.resolveEffectiveAmcExcelConfig === 'function')
          ? ex.resolveEffectiveAmcExcelConfig(loadLocalAmcExcelConfig(db), process.env)
          : loadLocalAmcExcelConfig(db);
        if ((freshCheck.lastSyncedAt && freshCheck.lastSyncedAt > syncStartIso) ||
            (freshCheck.lastManualSyncStartAt && freshCheck.lastManualSyncStartAt > syncStartIso)) {
          return { skippedStale: true, merged: { added: 0, updated: 0, tasksAdded: 0, tasksUpdated: 0 }, pushRes: { pushed: false }, cfg: freshCheck };
        }
      }
      const preBundle = await loadLocalAmcBundle();
      const hadLocalChanges = Boolean(cfg.lastSyncedFingerprint && preBundle.currentFingerprint !== cfg.lastSyncedFingerprint)
        || Boolean((cfg.deletedSiteKeys || []).length || (cfg.deletedTaskIds || []).length);
      const merged = syncMode === 'push'
        ? { added: 0, updated: 0, deleted: 0, tasksAdded: 0, tasksUpdated: 0, tasksDeleted: 0, skippedDeletedSites: 0 }
        : await mergeLocalAmcBundle(pulled.parsed, pulled.fileName || 'AMC Google Sheet', cfg, preBundle.members, {
            mode: syncMode,
            remoteModifiedTime: pulled.modifiedTime || ''
          });
      if (staleGuard) {
        const prePushCheck = (ex && typeof ex.resolveEffectiveAmcExcelConfig === 'function')
          ? ex.resolveEffectiveAmcExcelConfig(loadLocalAmcExcelConfig(db), process.env)
          : loadLocalAmcExcelConfig(db);
        if ((prePushCheck.lastSyncedAt && prePushCheck.lastSyncedAt > syncStartIso) ||
            (prePushCheck.lastManualSyncStartAt && prePushCheck.lastManualSyncStartAt > syncStartIso)) {
          return { skippedStale: true, merged, pushRes: { pushed: false }, cfg: prePushCheck };
        }
      }
      const bundleAfterPull = await loadLocalAmcBundle();
      const partsSummary = [];
      if (merged.added) partsSummary.push('+' + merged.added + ' sites');
      if (merged.updated) partsSummary.push('~' + merged.updated + ' updated');
      if (merged.tasksAdded || merged.tasksUpdated) {
        partsSummary.push('tasks +' + merged.tasksAdded + '/~' + merged.tasksUpdated);
      }
      const syncAuditTitle = opts.autoReason
        ? (syncMode === 'pull' ? 'AMC Auto-Pull' : 'AMC Auto-Sync')
        : (syncMode === 'push' ? 'AMC Excel Push' : (syncMode === 'pull' ? 'AMC Dashboard Pull' : 'AMC Two-Way Sync'));
      const prospectiveAudit = {
        id: 0, at: nowISO(), byId: user.id, byName: user.name, byRole: user.role,
        action: 'excel.synced', entity: syncAuditTitle,
        summary: (partsSummary.length ? ('Pulled ' + partsSummary.join(', ')) : (syncMode === 'push' ? 'Dashboard state pushed' : 'All records aligned'))
          + (syncMode === 'pull' ? ' · Pulled into Dashboard' : ' · Drive Excel updated'),
        details: pulled.fileName || cfg.fileName || cfg.fileId
      };
      const pushRes = syncMode === 'pull'
        ? { pushed: false, mode: 'pull_only' }
        : await ex.pushAmcWorkbookToGoogle(cfg, {
            sites: bundleAfterPull.sites,
            tasks: bundleAfterPull.tasks,
            workEntries: bundleAfterPull.workEntries,
            auditLogs: [prospectiveAudit, ...bundleAfterPull.auditLogs],
            members: bundleAfterPull.members
          }, process.env, Object.assign({ templateBytes: pulled.bytes }, fetchOpts));
      const pushFailed = syncMode !== 'pull' && !pushRes.pushed && pushRes.reason !== 'NO_SERVICE_ACCOUNT';
      const pushErrMsg = pushFailed ? describeLocalAmcPushError(pushRes.reason) : '';
      const ts = nowISO();
      const latestCfg = (ex && typeof ex.resolveEffectiveAmcExcelConfig === 'function')
        ? ex.resolveEffectiveAmcExcelConfig(loadLocalAmcExcelConfig(db), process.env)
        : loadLocalAmcExcelConfig(db);
      if (pushFailed) {
        latestCfg.lastError = pushErrMsg;
        latestCfg.lastCheckedAt = ts;
        saveLocalAmcExcelConfig(db, latestCfg);
        saveDb(db);
        if (syncMode === 'push') {
          throw Object.assign(new Error(pushErrMsg), { status: 502, code: pushRes.reason });
        }
      }
      latestCfg.fileId = cfg.fileId;
      latestCfg.sourceType = cfg.sourceType;
      latestCfg.sourceUrl = cfg.sourceUrl;
      latestCfg.disconnected = false;
      latestCfg.fileName = pulled.fileName || latestCfg.fileName || 'KTM-AMC-Sites-backend-system.xlsx';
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
        if (typeof ex.buildAmcSnapshotMap === 'function') {
          const snaps = ex.buildAmcSnapshotMap({ sites: bundleAfterPull.sites, tasks: bundleAfterPull.tasks });
          latestCfg.lastSyncedSiteSnapshot = snaps.siteSnapshot;
          latestCfg.lastSyncedTaskSnapshot = snaps.taskSnapshot;
        }
        if (syncMode !== 'pull' || !hadLocalChanges) latestCfg.lastError = '';
      }
      latestCfg.lastSyncSummary = (partsSummary.length ? ('Pulled ' + partsSummary.join(', ')) : (syncMode === 'push' ? 'Dashboard state pushed' : 'All records aligned'))
        + (pushRes.pushed ? ' · Drive Excel updated' : (pushFailed ? (' · ' + pushErrMsg) : ' · Pulled into Dashboard'));
      saveLocalAmcExcelConfig(db, latestCfg);
      recordLocalAmcAudit(db, user, opts.autoReason ? 'excel.auto_synced' : 'excel.synced', syncAuditTitle, latestCfg.lastSyncSummary, latestCfg.fileName || cfg.fileId);
      if (!opts.autoReason) {
        logActivity(db, req, user, 'amc.excel_synced', 'amc', cfg.fileId, latestCfg.fileName || 'AMC Sheet', latestCfg.lastSyncSummary);
      }
      touchSyncState(db, 'amc');
      saveDb(db);
      return { merged, pushRes, pushErrMsg, cfg: latestCfg };
    }

    async function syncLocalAmcAutoIfNeeded(opts = {}) {
      const ex = await excelCatalogModule;
      if (!ex || typeof ex.fetchAmcRemoteWorkbook !== 'function') return { checked: false, autoPulled: false };
      const forceCheck = Boolean(opts.forceCheck);
      const maxAgeMs = Number.isFinite(opts.maxAgeMs) ? opts.maxAgeMs : 10000;
      await ensureLocalAmcSeeded(db);
      const cfg = (typeof ex.resolveEffectiveAmcExcelConfig === 'function')
        ? ex.resolveEffectiveAmcExcelConfig(loadLocalAmcExcelConfig(db), process.env)
        : loadLocalAmcExcelConfig(db);
      if (!cfg.configured || cfg.disconnected || !cfg.fileId) return { checked: false, autoPulled: false };
      const syncFetchImpl = opts.fetchImpl || (typeof globalThis.__AMC_SYNC_FETCH === 'function' ? globalThis.__AMC_SYNC_FETCH : null);
      const hasSA = Boolean(process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON && String(process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON).trim());
      if (!syncFetchImpl && !hasSA) return { checked: false, autoPulled: false };
      const lastCheckedMs = cfg.lastCheckedAt ? Date.parse(cfg.lastCheckedAt) : 0;
      if (!forceCheck && lastCheckedMs && (Date.now() - lastCheckedMs) < maxAgeMs) {
        return { checked: false, autoPulled: false };
      }
      let remoteMeta;
      try {
        remoteMeta = await ex.fetchAmcRemoteWorkbook(cfg, process.env, {
          metaOnly: true,
          ...(syncFetchImpl ? { fetch: syncFetchImpl } : {})
        });
      } catch (e) {
        try {
          const errCfg = loadLocalAmcExcelConfig(db);
          errCfg.lastCheckedAt = nowISO();
          errCfg.lastError = (e && (e.message || e.code)) || 'Could not reach Google Drive.';
          saveLocalAmcExcelConfig(db, errCfg);
          saveDb(db);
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
      saveLocalAmcExcelConfig(db, cfg);
      saveDb(db);
      if (!isRemoteAhead) return { checked: true, autoPulled: false };

      const preBundle = await loadLocalAmcBundle();
      const hasLocalEdits = Boolean(cfg.lastSyncedFingerprint && preBundle.currentFingerprint !== cfg.lastSyncedFingerprint)
        || Boolean((cfg.deletedSiteKeys || []).length || (cfg.deletedTaskIds || []).length)
        || (!cfg.lastSyncedAt && preBundle.sites.some((s) => {
          const by = String(s.updatedBy || '').trim().toLowerCase();
          return by && by !== 'system' && by !== 'seed';
        }))
        || (!cfg.lastSyncedAt && (preBundle.tasks.length > 0 || preBundle.workEntries.length > 0));
      const autoMode = hasLocalEdits ? 'two_way' : 'pull';
      try {
        const resSync = await executeLocalAmcTwoWaySync({
          mode: autoMode,
          skipSaveIfNewer: true,
          fetchImpl: syncFetchImpl,
          autoReason: autoMode === 'pull' ? 'auto.pull' : 'auto.two_way'
        });
        const m = resSync.merged || {};
        const changedCount = (m.added || 0) + (m.updated || 0) + (m.tasksAdded || 0) + (m.tasksUpdated || 0);
        return {
          checked: true,
          autoPulled: Boolean(!resSync.skippedStale && changedCount > 0),
          changedCount,
          mode: autoMode,
          summary: (resSync.cfg && resSync.cfg.lastSyncSummary) || ''
        };
      } catch (err) {
        return { checked: true, autoPulled: false, error: (err && err.message) || 'Auto-sync failed' };
      }
    }

    function scheduleLocalAmcAutoPush(reason) {
      const hasMock = typeof globalThis.__AMC_SYNC_FETCH === 'function';
      if (!process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON && !hasMock) return;
      Promise.resolve().then(async () => {
        const ex = await excelCatalogModule;
        if (!ex || typeof ex.resolveEffectiveAmcExcelConfig !== 'function') return;
        const cfg = ex.resolveEffectiveAmcExcelConfig(loadLocalAmcExcelConfig(db), process.env);
        if (!cfg.fileId || cfg.disconnected) return;
        await executeLocalAmcTwoWaySync({ autoReason: reason, skipSaveIfNewer: true });
      }).catch((err) => {
        try {
          const cur = loadLocalAmcExcelConfig(db);
          cur.lastCheckedAt = nowISO();
          cur.lastError = (err && err.message) || 'Auto-push to Google Drive failed.';
          saveLocalAmcExcelConfig(db, cur);
          touchSyncState(db, 'amc');
          saveDb(db);
        } catch (_) {}
      });
    }

    if (parts[0] === 'amc' && parts.length === 1 && method === 'GET') {
      if (url.searchParams.get('skipSync') !== '1') {
        await syncLocalAmcAutoIfNeeded({ forceCheck: url.searchParams.get('fresh') === '1', maxAgeMs: 10000 });
      }
      const bundle = await loadLocalAmcBundle();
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
      /* Photos stay out of the list payload (see the Worker); the timeline loads them per task. */
      const listWorkEntries = bundle.workEntries
        .filter((e) => seesAllAmcTasks || !e.taskId || visibleTaskIds.has(e.taskId))
        .map((e) => Object.assign({}, e, {
          photos: [],
          photoCount: Array.isArray(e.photos) ? e.photos.length : 0
        }));
      return sendJson(res, 200, {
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
          isBoss: canAdmin || requireRole(user, 'manager')
        },
        excelSync: bundle.excelSync
      });
    }

    if (parts[0] === 'amc' && parts[1] === 'export.csv' && method === 'GET') {
      const bundle = await loadLocalAmcBundle();
      const kind = String(url.searchParams.get('kind') || 'sites');
      const escCsv = (v) => {
        const s = String(v == null ? '' : v);
        return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      };
      const rows = kind === 'tasks'
        ? [['Task ID', 'Site Code', 'Site Name', 'Location', 'Type', 'Scheduled Date', 'Engineer', 'Status', 'Hold Reason', 'Completed At', 'Last Updated By', 'Notes']]
            .concat(bundle.tasks.map((t) => [t.id, t.siteCode, t.siteName, t.location, t.type, t.scheduledDate, t.assignedName, t.status, t.holdReason, t.completedAt || '', t.lastByName, t.notes]))
        : [['Site Code', 'Site Name', 'Customer', 'Phone', 'Location', 'Capacity kWp', 'Subsidy', 'AMC Status', 'AMC Start', 'AMC End', 'Service Scope', 'Frequency', 'Next Visit', 'Last Visit', 'Visits', 'Remarks']]
            .concat(bundle.sites.map((s) => [s.siteCode, s.siteName, s.customerName, s.phone, s.location, s.capacityKw, s.subsidy, s.amcStatus, s.startDate || '', s.endDate || '', s.serviceScope, s.visitFreq, s.nextServiceAt || '', s.lastServiceAt || '', s.visitCount, s.remarks]));
      const csv = rows.map((r) => r.map(escCsv).join(',')).join('\r\n');
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="ktm-amc-' + kind + '-' + nowISO().slice(0, 10) + '.csv"',
        'Cache-Control': 'no-store'
      });
      res.end(csv);
      return;
    }

    if (parts[0] === 'amc' && parts[1] === 'report' && parts[2] && method === 'GET') {
      const bundle = await loadLocalAmcBundle();
      const site = bundle.siteMap.get(parts[2]);
      if (!site) return sendJson(res, 404, { error: 'Site not found.' });
      const taskId = String(url.searchParams.get('taskId') || '').trim();
      const siteTasks = bundle.tasks.filter((t) => t.siteId === site.id);
      const selectedTask = (taskId && siteTasks.find((t) => t.id === taskId)) ||
        siteTasks.find((t) => t.status === 'Done') || siteTasks[0] || null;
      const siteEntries = bundle.workEntries.filter((w) => w.siteId === site.id);
      return sendJson(res, 200, {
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
        autoPullRes = await syncLocalAmcAutoIfNeeded({ forceCheck: true });
      }
      const bundle = await loadLocalAmcBundle({ checkRemote: checkRemote && !autoPullRes.checked });
      return sendJson(res, 200, {
        excelSync: bundle.excelSync,
        summary: bundle.summary,
        autoPulled: Boolean(autoPullRes.autoPulled),
        autoPulledSummary: autoPullRes.summary || '',
        autoPullChangedCount: autoPullRes.changedCount || 0
      });
    }

    if (parts[0] === 'amc' && parts[1] === 'excel' && parts[2] === 'config' && method === 'PUT') {
      if (!canAmcSitesWrite && !canAdmin) return sendJson(res, 403, { error: 'Your role or ARS policy cannot configure AMC Excel sync.' });
      await ensureLocalAmcSeeded(db);
      const ex = await excelCatalogModule;
      const body = await readBody(req);
      const current = loadLocalAmcExcelConfig(db);
      if (body.reconnectDefault === true) {
        const fileChanged = current.fileId && ex && current.fileId !== (ex.DEFAULT_AMC_DRIVE_FILE_ID || '');
        const defCfg = (ex && typeof ex.resolveEffectiveAmcExcelConfig === 'function')
          ? ex.resolveEffectiveAmcExcelConfig(Object.assign({}, current, {
              disconnected: false, fileId: '',
              ...(fileChanged ? {
                lastSyncedAt: '', lastRemoteChecksum: '', lastRemoteSeenChecksum: '', lastRemoteModifiedAt: '',
                lastSyncedSiteSnapshot: {}, lastSyncedTaskSnapshot: {}, lastError: ''
              } : {})
            }), process.env)
          : Object.assign({}, current, { disconnected: false });
        saveLocalAmcExcelConfig(db, Object.assign({}, defCfg, { lastCheckedAt: nowISO(), lastSyncSummary: 'Reconnected to default Google Drive workbook' }));
        recordLocalAmcAudit(db, user, 'excel.connected', 'AMC Excel Sync', 'Reconnected default KTM AMC Google Drive workbook', defCfg.fileId || '');
        touchSyncState(db, 'amc');
        saveDb(db);
        if (body.checkNow !== false) await syncLocalAmcAutoIfNeeded({ forceCheck: true });
        const bundle = await loadLocalAmcBundle({ checkRemote: body.checkNow !== false });
        return sendJson(res, 200, { ok: true, excelSync: bundle.excelSync });
      }
      if (body.clear === true || !String(body.sourceUrl || body.fileId || '').trim()) {
        saveLocalAmcExcelConfig(db, {
          fileId: '', sourceType: 'none', sourceUrl: '', fileName: '', disconnected: true,
          lastSyncedAt: '', lastExportedAt: current.lastExportedAt || '', lastCheckedAt: nowISO(),
          lastSyncedFingerprint: '', lastRemoteChecksum: '', lastRemoteSeenChecksum: '', lastRemoteModifiedAt: '',
          lastSyncedSiteSnapshot: {}, lastSyncedTaskSnapshot: {}, lastError: '',
          lastRemoteSnapshots: null, deletedSiteKeys: [], deletedTaskIds: [],
          lastSyncSummary: 'Disconnected'
        });
        recordLocalAmcAudit(db, user, 'excel.disconnected', 'AMC Excel Sync', 'Disconnected external AMC Excel / Google Sheet', '');
        saveDb(db);
        const bundle = await loadLocalAmcBundle();
        return sendJson(res, 200, { ok: true, excelSync: bundle.excelSync });
      }
      let src;
      if (ex && typeof ex.normalizeGoogleAmcSource === 'function') {
        try { src = ex.normalizeGoogleAmcSource(body.sourceUrl || body.fileId, body.sourceType); }
        catch (_) { return sendJson(res, 400, { error: 'Paste a valid Google Sheets link, Google Drive file link, or Drive File ID.' }); }
      } else {
        const raw = String(body.sourceUrl || body.fileId).trim();
        const m = raw.match(/([A-Za-z0-9_-]{12,200})/);
        if (!m) return sendJson(res, 400, { error: 'Paste a valid Google Sheets link or ID.' });
        src = { fileId: m[1], sourceType: raw.includes('drive.google.com') ? 'gdrive' : 'gsheet', sourceUrl: raw };
      }
      const fileChanged = current.fileId && current.fileId !== src.fileId;
      saveLocalAmcExcelConfig(db, Object.assign({}, current, {
        fileId: src.fileId, sourceType: src.sourceType, sourceUrl: src.sourceUrl,
        disconnected: false, isDefaultDrive: false, autoConnected: false,
        fileName: fileChanged ? String(body.fileName || '').trim().slice(0, 140) : String(body.fileName || current.fileName || '').trim().slice(0, 140),
        ...(fileChanged ? {
          lastSyncedAt: '', lastRemoteChecksum: '', lastRemoteSeenChecksum: '', lastRemoteModifiedAt: '',
          remoteMimeType: '', lastSyncedSiteSnapshot: {}, lastSyncedTaskSnapshot: {}, lastError: ''
        } : {}),
        lastCheckedAt: nowISO()
      }));
      recordLocalAmcAudit(db, user, 'excel.connected', 'AMC Excel Sync', 'Connected separate AMC sheet: ' + src.fileId, src.sourceUrl);
      touchSyncState(db, 'amc');
      saveDb(db);
      const bundle = await loadLocalAmcBundle({ checkRemote: body.checkNow === true });
      return sendJson(res, 200, { ok: true, excelSync: bundle.excelSync });
    }

    if (parts[0] === 'amc' && parts[1] === 'excel' && parts[2] === 'export' && method === 'GET') {
      const bundle = await loadLocalAmcBundle();
      const ex = await excelCatalogModule;
      const ts = nowISO();
      const cfg = (ex && typeof ex.resolveEffectiveAmcExcelConfig === 'function')
        ? ex.resolveEffectiveAmcExcelConfig(loadLocalAmcExcelConfig(db), process.env)
        : loadLocalAmcExcelConfig(db);
      cfg.lastExportedAt = ts;
      if (ex && typeof ex.buildAmcSnapshotMap === 'function') {
        const exportSnaps = ex.buildAmcSnapshotMap({ sites: bundle.sites, tasks: bundle.tasks });
        cfg.lastExportedSiteSnapshot = exportSnaps.siteSnapshot;
        cfg.lastExportedTaskSnapshot = exportSnaps.taskSnapshot;
      }
      if (!cfg.configured || !cfg.fileId) {
        cfg.lastSyncedFingerprint = bundle.currentFingerprint;
      }
      saveLocalAmcExcelConfig(db, cfg);
      recordLocalAmcAudit(db, user, 'excel.exported', 'AMC Excel Backup', 'Downloaded 6-sheet AMC Excel workbook (' + bundle.sites.length + ' sites)', '');
      saveDb(db);
      if (ex && typeof ex.buildAmcWorkbookBytes === 'function') {
        const bytes = ex.buildAmcWorkbookBytes({
          sites: bundle.sites, tasks: bundle.tasks, workEntries: bundle.workEntries,
          auditLogs: bundle.auditLogs, members: bundle.members
        });
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': 'attachment; filename="KTM-AMC-Sites-Master-' + ts.slice(0, 10) + '.xlsx"',
          'Cache-Control': 'no-store'
        });
        res.end(Buffer.from(bytes));
        return;
      }
      return sendJson(res, 503, { error: 'Excel exporter library (@e965/xlsx) is not installed.' });
    }

    if (parts[0] === 'amc' && parts[1] === 'excel' && parts[2] === 'import' && method === 'POST') {
      if (!canAmcSitesWrite && !canAdmin) return sendJson(res, 403, { error: 'Your role or ARS policy cannot import AMC sites.' });
      await ensureLocalAmcSeeded(db);
      const ex = await excelCatalogModule;
      if (!ex || typeof ex.parseAmcWorkbook !== 'function') {
        return sendJson(res, 503, { error: 'Excel parser (@e965/xlsx) is not installed.' });
      }
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      let inputBytes = null, fileName = 'Uploaded workbook';
      if (ct.includes('application/json')) {
        const body = await readBody(req);
        fileName = String(body.fileName || body.filename || fileName).slice(0, 120);
        if (body.base64) {
          const b64 = String(body.base64).replace(/^data:[^;]+;base64,/, '');
          inputBytes = new Uint8Array(Buffer.from(b64, 'base64'));
        } else if (body.csvText) {
          inputBytes = new Uint8Array(Buffer.from(String(body.csvText), 'utf8'));
        }
      } else {
        inputBytes = await readRawBody(req);
      }
      if (!inputBytes || !inputBytes.byteLength) return sendJson(res, 400, { error: 'Upload an .xlsx or .csv file to import.' });
      let parsed;
      try { parsed = ex.parseAmcWorkbook(inputBytes); }
      catch (_) { return sendJson(res, 400, { error: 'Could not read Excel sheet. Make sure it has Site Name / Site / Customer columns.' }); }
      const cfg = (ex && typeof ex.resolveEffectiveAmcExcelConfig === 'function')
        ? ex.resolveEffectiveAmcExcelConfig(loadLocalAmcExcelConfig(db), process.env)
        : loadLocalAmcExcelConfig(db);
      const bundleBefore = await loadLocalAmcBundle();
      const merged = await mergeLocalAmcBundle(parsed, 'Excel upload: ' + fileName, cfg, bundleBefore.members, { isManualImport: true });
      const bundleAfter = await loadLocalAmcBundle();
      const willAutoPush = Boolean(cfg.configured && !cfg.disconnected && cfg.fileId && (process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON || typeof globalThis.__AMC_SYNC_FETCH === 'function'));
      if (!willAutoPush) {
        cfg.lastSyncedAt = nowISO();
        cfg.lastSyncedFingerprint = bundleAfter.currentFingerprint;
        if (typeof ex.buildAmcSnapshotMap === 'function') {
          const snaps = ex.buildAmcSnapshotMap({ sites: bundleAfter.sites, tasks: bundleAfter.tasks });
          cfg.lastSyncedSiteSnapshot = snaps.siteSnapshot;
          cfg.lastSyncedTaskSnapshot = snaps.taskSnapshot;
        }
      }
      cfg.lastSyncSummary = 'Imported ' + fileName + ': +' + merged.added + ' added, ~' + merged.updated + ' updated';
      saveLocalAmcExcelConfig(db, cfg);
      recordLocalAmcAudit(db, user, 'excel.imported', 'AMC Excel Import', cfg.lastSyncSummary, parsed.sheetName || '');
      logActivity(db, req, user, 'amc.excel_imported', 'amc', 'excel', fileName, cfg.lastSyncSummary);
      touchSyncState(db, 'amc');
      saveDb(db);
      scheduleLocalAmcAutoPush('excel.imported');
      const bundle = await loadLocalAmcBundle();
      return sendJson(res, 200, {
        ok: true, added: merged.added, updated: merged.updated, deleted: merged.deleted,
        tasksAdded: merged.tasksAdded, tasksUpdated: merged.tasksUpdated, parsedCount: parsed.sites.length,
        sites: bundle.sites, tasks: bundle.tasks, summary: bundle.summary, excelSync: bundle.excelSync
      });
    }

    if (parts[0] === 'amc' && parts[1] === 'excel' && parts[2] === 'sync' && method === 'POST') {
      if (!canAmcSitesWrite && !canAdmin) return sendJson(res, 403, { error: 'Your role or ARS policy cannot sync the AMC Excel sheet.' });
      await ensureLocalAmcSeeded(db);
      const ex = await excelCatalogModule;
      if (!ex || typeof ex.fetchAmcRemoteWorkbook !== 'function') {
        return sendJson(res, 503, { error: 'Excel sync library (@e965/xlsx) is not installed.' });
      }
      const body = await readBody(req).catch(() => ({}));
      try {
        const resSync = await executeLocalAmcTwoWaySync({
          sourceUrl: body.sourceUrl,
          fileId: body.fileId,
          sourceType: body.sourceType,
          mode: body.mode
        });
        const finalBundle = await loadLocalAmcBundle();
        return sendJson(res, 200, {
          ok: true,
          added: resSync.merged.added,
          updated: resSync.merged.updated,
          deleted: resSync.merged.deleted,
          tasksAdded: resSync.merged.tasksAdded,
          tasksUpdated: resSync.merged.tasksUpdated,
          tasksDeleted: resSync.merged.tasksDeleted,
          pushed: Boolean(resSync.pushRes.pushed),
          pushMode: resSync.pushRes.mode || resSync.pushRes.reason || '',
          pushError: resSync.pushErrMsg || '',
          sites: finalBundle.sites,
          tasks: finalBundle.tasks,
          workEntries: finalBundle.workEntries,
          auditLogs: finalBundle.auditLogs,
          summary: finalBundle.summary,
          excelSync: finalBundle.excelSync
        });
      } catch (err) {
        if (err && err.code === 'NOT_CONFIGURED') return sendJson(res, 400, { ok: false, error: err.message });
        const msg = (err && err.message) || 'Could not reach the connected Google Sheet/Drive file. Ensure the file is shared or link-readable.';
        const errBundle = await loadLocalAmcBundle().catch(() => ({ excelSync: null }));
        return sendJson(res, err && err.status ? err.status : 502, {
          ok: false,
          error: msg,
          pushError: msg,
          excelSync: errBundle.excelSync
        });
      }
    }

    if (parts[0] === 'amc' && parts[1] === 'tasks' && parts.length === 2 && method === 'POST') {
      const canAssignAny = Boolean(canAmcTasksAssign || canFieldAssignOthers);
      if (!canAssignAny && !canFieldScheduleSelf) {
        return sendJson(res, 403, { error: 'Your role or ARS policy cannot assign AMC visits or cleanings.' });
      }
      await ensureLocalAmcSeeded(db);
      const body = await readBody(req);
      const siteId = String(body.siteId || '').trim();
      const site = (db.amc_contracts || []).find((s) => s.id === siteId);
      if (!site) return sendJson(res, 404, { error: 'Select a valid solar site.' });
      const taskType = String(body.taskType || body.type || 'Visit').trim();
      if (!AMC_TASK_TYPES.has(taskType)) return sendJson(res, 400, { error: 'Task type must be Visit or Cleaning.' });
      if (String(site.service_scope || '').includes('Only visit') && taskType === 'Cleaning') {
        return sendJson(res, 400, { error: 'Scope rule: "' + (site.site_name || site.site_code) + '" is marked "Only visit – No cleaning". Assign a Visit task instead.' });
      }
      const plannedDate = String(body.plannedDate || body.scheduledDate || nowISO().slice(0, 10)).slice(0, 20);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(plannedDate)) return sendJson(res, 400, { error: 'Enter a valid planned date (YYYY-MM-DD).' });
      const timeline = normalizeAmcTaskTimeline(plannedDate, body.dueDate != null ? body.dueDate : body.endDate, body.durationDays);
      if (!timeline.ok) return sendJson(res, 400, { error: timeline.error });

      let assigneeId = String(body.assigneeId || body.assignedTo || '').trim().slice(0, 80);
      let assigneeName = String(body.assigneeName || body.assignedName || '').trim().slice(0, 120);
      if (!canAssignAny) {
        if (assigneeId && assigneeId !== user.id) {
          return sendJson(res, 403, { error: 'You only have self-scheduling access. Contact your administrator to enable "App Team Schedule" in Access Control to assign others.' });
        }
        const reqMode = String(body.visibilityMode || 'assigned').trim().toLowerCase();
        const reqVis = Array.isArray(body.visibleTo) ? body.visibleTo.filter((x) => String(x || '').trim() && String(x).trim() !== user.id) : [];
        if (reqMode !== 'assigned' || reqVis.length > 0) {
          return sendJson(res, 403, { error: 'You only have self-scheduling access and cannot broadcast visits to other logins.' });
        }
        assigneeId = user.id;
        assigneeName = user.name;
      } else if (assigneeId) {
        /* The name always comes from the users table; the browser cannot nominate someone else. */
        const eng = (db.users || []).find((u) => u.id === assigneeId);
        if (!eng) return sendJson(res, 400, { error: 'The selected team member was not found.' });
        if (Number(eng.disabled || 0) === 1) return sendJson(res, 400, { error: eng.name + ' is deactivated and cannot be assigned work.' });
        if (roleRank(permissionRole(eng)) < roleRank('sales')) return sendJson(res, 400, { error: eng.name + ' has view-only access, so field work cannot be assigned to them.' });
        assigneeName = eng.name;
      }
      if (!assigneeName) assigneeName = 'Unassigned';
      const vis = amcResolveVisibilityLocal(db, canAssignAny ? body.visibilityMode : 'assigned', body.visibleTo, assigneeId, assigneeName);
      if (!vis.ok) return sendJson(res, 400, { error: vis.error });

      const ts = nowISO();
      const taskId = uid('amct');
      const notes = String(body.notes || '').trim().slice(0, 1000);
      db.amc_tasks.push({
        id: taskId, site_id: site.id, task_type: taskType, planned_date: plannedDate,
        due_date: timeline.dueDate, duration_days: timeline.durationDays,
        visibility_mode: vis.visibilityMode, visible_to_json: JSON.stringify(vis.visibleTo), visible_names_json: JSON.stringify(vis.visibleNames),
        assignee_id: assigneeId, assignee_name: assigneeName, status: 'Scheduled', hold_reason: '',
        started_at: null, completed_at: null, notes, created_by_id: user.id, created_by_name: user.name,
        created_at: ts, updated_by_name: user.name, updated_at: ts
      });
      let siteTouched = false;
      if (assigneeId && !site.assigned_to) {
        site.assigned_to = assigneeId; site.assigned_name = assigneeName; siteTouched = true;
      }
      if (!site.next_service_at) {
        site.next_service_at = plannedDate; siteTouched = true;
      }
      if (siteTouched) {
        site.updated_at = ts; site.updated_by = user.name;
      }
      const rangeNote = timeline.durationDays > 1 ? ' (' + plannedDate + ' → ' + timeline.dueDate + ', ' + timeline.durationDays + 'd)' : ' on ' + plannedDate;
      const visNote = vis.visibilityMode === 'everyone'
        ? ' [Visible: Everyone]'
        : vis.visibilityMode === 'selected'
          ? ' [Visible: ' + vis.visibleNames.join(', ') + ']'
          : '';
      recordLocalAmcAudit(db, user, 'task.created', (site.site_code ? site.site_code + ' ' : '') + (site.site_name || site.customer_name),
        'Assigned ' + taskType + rangeNote + ' to ' + assigneeName + visNote, notes, site.id, taskId);
      logActivity(db, req, user, 'amc.task_assigned', 'amc_task', taskId, site.site_name || site.customer_name, taskType + ' → ' + assigneeName + ' (' + plannedDate + ')');
      touchSyncState(db, 'amc');
      saveDb(db);
      scheduleLocalAmcAutoPush('task.created');
      const bundle = await loadLocalAmcBundle();
      const visibleTasks = bundle.tasks.filter((x) => amcCanUserSeeTask(x, user, userPerms, canAdmin));
      return sendJson(res, 201, {
        task: bundle.tasks.find((t) => t.id === taskId),
        tasks: visibleTasks, summary: bundle.summary, auditLogs: bundle.auditLogs, excelSync: bundle.excelSync
      });
    }

    if (parts[0] === 'amc' && parts[1] === 'tasks' && parts[2] && parts.length === 3 && method === 'PUT') {
      await ensureLocalAmcSeeded(db);
      const t = (db.amc_tasks || []).find((x) => x.id === parts[2]);
      if (!t) return sendJson(res, 404, { error: 'AMC task not found.' });
      const canAssignAny = Boolean(canAmcTasksAssign || canFieldEditTask);
      const canEditOwnSelfTask = Boolean(!canAssignAny && canFieldScheduleSelf && t.created_by_id === user.id && t.assignee_id === user.id);
      if (!canAssignAny && !canEditOwnSelfTask) {
        return sendJson(res, 403, { error: 'Your role or ARS policy cannot edit AMC visit/cleaning tasks.' });
      }
      const site = (db.amc_contracts || []).find((s) => s.id === t.site_id);
      const body = await readBody(req);
      const taskType = body.taskType != null ? String(body.taskType).trim() : (body.type != null ? String(body.type).trim() : t.task_type);
      if (!AMC_TASK_TYPES.has(taskType)) return sendJson(res, 400, { error: 'Task type must be Visit or Cleaning.' });
      if (site && String(site.service_scope || '').includes('Only visit') && taskType === 'Cleaning') {
        return sendJson(res, 400, { error: 'This site scope is "Only visit – No cleaning".' });
      }
      const plannedDate = body.plannedDate != null ? String(body.plannedDate).slice(0, 20) : (body.scheduledDate != null ? String(body.scheduledDate).slice(0, 20) : t.planned_date);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(plannedDate)) return sendJson(res, 400, { error: 'Enter a valid planned date (YYYY-MM-DD).' });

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
      if (!timeline.ok) return sendJson(res, 400, { error: timeline.error });

      const nextStatus = body.status != null ? String(body.status).trim() : t.status;
      if (!AMC_TASK_STATUSES.has(nextStatus)) {
        return sendJson(res, 400, { error: 'Task status must be Scheduled, In progress, Hold, or Done.' });
      }
      const rawAssigneeId = body.assigneeId !== undefined ? body.assigneeId : body.assignedTo;
      const rawAssigneeName = body.assigneeName !== undefined ? body.assigneeName : body.assignedName;
      let assigneeId = rawAssigneeId !== undefined ? String(rawAssigneeId || '').trim().slice(0, 80) : t.assignee_id;
      let assigneeName = rawAssigneeName !== undefined ? String(rawAssigneeName || '').trim().slice(0, 120) : t.assignee_name;
      if (!canAssignAny) {
        if (assigneeId && assigneeId !== user.id) {
          return sendJson(res, 403, { error: 'You only have self-scheduling access and cannot reassign visits to other engineers.' });
        }
        assigneeId = user.id;
        assigneeName = user.name;
      } else if (rawAssigneeId !== undefined && !assigneeId) {
        assigneeName = 'Unassigned';
      } else if (assigneeId && assigneeId !== t.assignee_id) {
        const eng = (db.users || []).find((u) => u.id === assigneeId);
        if (!eng) return sendJson(res, 400, { error: 'The selected team member was not found.' });
        if (Number(eng.disabled || 0) === 1) return sendJson(res, 400, { error: eng.name + ' is deactivated and cannot be assigned work.' });
        if (roleRank(permissionRole(eng)) < roleRank('sales')) return sendJson(res, 400, { error: eng.name + ' has view-only access, so field work cannot be assigned to them.' });
        assigneeName = eng.name;
      } else if (assigneeId && !assigneeName) {
        const eng = (db.users || []).find((u) => u.id === assigneeId);
        if (eng && eng.name) assigneeName = eng.name;
      }
      const nextVisMode = canAssignAny
        ? (body.visibilityMode !== undefined ? body.visibilityMode : (t.visibility_mode || 'assigned'))
        : 'assigned';
      const nextVisList = canAssignAny
        ? (body.visibleTo !== undefined ? body.visibleTo : amcParseStringArray(t.visible_to_json))
        : [user.id];
      const vis = amcResolveVisibilityLocal(db, nextVisMode, nextVisList, assigneeId, assigneeName);
      if (!vis.ok) return sendJson(res, 400, { error: vis.error });

      const prevStatus = t.status;
      const wasDone = prevStatus === 'Done';
      const nowDone = nextStatus === 'Done';
      const ts = nowISO();
      t.task_type = taskType;
      t.planned_date = plannedDate;
      t.due_date = timeline.dueDate;
      t.duration_days = timeline.durationDays;
      t.visibility_mode = vis.visibilityMode;
      t.visible_to_json = JSON.stringify(vis.visibleTo);
      t.visible_names_json = JSON.stringify(vis.visibleNames);
      t.assignee_id = assigneeId;
      t.assignee_name = assigneeName || 'Unassigned';
      t.status = nextStatus;
      t.hold_reason = nextStatus === 'Hold'
        ? (body.holdReason != null ? String(body.holdReason).trim().slice(0, 400) : (t.hold_reason || 'Placed on hold'))
        : '';
      if (wasDone && !nowDone) {
        const prevDoneDate = (t.completed_at ? String(t.completed_at).slice(0, 10) : '') || t.planned_date;
        t.completed_at = null;
        for (const w of (db.amc_work_entries || [])) {
          if (w.task_id === t.id && w.kind === 'complete') {
            w.kind = 'resume';
            w.note = w.note ? '[Reopened] ' + w.note : '[Reopened]';
          }
        }
        if (site) {
          site.visit_count = Math.max(0, (Number(site.visit_count) || 0) - 1);
          const remDates = [
            ...(db.amc_work_entries || []).filter((w) => w.site_id === site.id && w.kind === 'complete').map((w) => w.work_date),
            ...(db.amc_tasks || []).filter((x) => x.site_id === site.id && x.status === 'Done' && x.completed_at).map((x) => String(x.completed_at).slice(0, 10))
          ].filter(Boolean).sort();
          const latestRem = remDates.length ? remDates[remDates.length - 1] : null;
          site.last_service_at = latestRem || (site.last_service_at === prevDoneDate ? null : site.last_service_at);
          site.updated_by = user.name;
          site.updated_at = ts;
        }
      } else if (!wasDone && nowDone) {
        t.started_at = t.started_at || ts;
        t.completed_at = t.completed_at || ts;
        if (site) {
          site.visit_count = (Number(site.visit_count) || 0) + 1;
          site.last_service_at = plannedDate;
          site.updated_by = user.name;
          site.updated_at = ts;
        }
      } else if (nextStatus === 'In progress' && !t.started_at) {
        t.started_at = ts;
      }
      if (body.notes !== undefined) t.notes = String(body.notes || '').trim().slice(0, 1000);
      t.updated_by_name = user.name;
      t.updated_at = ts;
      recordLocalAmcAudit(db, user, 'task.updated', (site && site.site_name) || t.site_id,
        'Updated ' + taskType + ' (' + plannedDate + ', ' + t.assignee_name + (nextStatus !== prevStatus ? ', ' + prevStatus + ' → ' + nextStatus : '') + ')', t.notes, t.site_id, t.id);
      touchSyncState(db, 'amc');
      saveDb(db);
      scheduleLocalAmcAutoPush('task.updated');
      const bundle = await loadLocalAmcBundle();
      const visibleTasks = bundle.tasks.filter((x) => amcCanUserSeeTask(x, user, userPerms, canAdmin));
      return sendJson(res, 200, {
        task: bundle.tasks.find((x) => x.id === t.id),
        sites: bundle.sites, contracts: bundle.sites,
        tasks: visibleTasks, workEntries: bundle.workEntries,
        summary: bundle.summary, auditLogs: bundle.auditLogs, excelSync: bundle.excelSync
      });
    }

    if (parts[0] === 'amc' && parts[1] === 'tasks' && parts[2] && parts.length === 3 && method === 'DELETE') {
      if (!requireRole(user, 'owner')) {
        return sendJson(res, 403, { error: 'Only Owner or Admin can delete AMC visit or cleaning tasks.' });
      }
      await ensureLocalAmcSeeded(db);
      const idx = (db.amc_tasks || []).findIndex((x) => x.id === parts[2]);
      if (idx < 0) return sendJson(res, 404, { error: 'AMC task not found.' });
      const t = db.amc_tasks[idx];
      const site = (db.amc_contracts || []).find((s) => s.id === t.site_id);
      const taskWork = (db.amc_work_entries || []).filter((w) => w.task_id === t.id);
      const removedEntries = taskWork.length;
      const removedPhotos = taskWork.reduce((n, w) => {
        if (Array.isArray(w.photos)) return n + w.photos.length;
        try { const arr = JSON.parse(w.photos_json || '[]'); return n + (Array.isArray(arr) ? arr.length : 0); } catch (_) { return n; }
      }, 0);
      const hadComplete = t.status === 'Done' || taskWork.some((w) => w.kind === 'complete');
      const doneEntry = taskWork.find((w) => w.kind === 'complete');
      db.amc_work_entries = (db.amc_work_entries || []).filter((w) => w.task_id !== t.id);
      db.amc_tasks.splice(idx, 1);
      const ts = nowISO();
      if (site && hadComplete) {
        site.visit_count = Math.max(0, (Number(site.visit_count) || 0) - 1);
        const remDates = [
          ...(db.amc_work_entries || []).filter((w) => w.site_id === site.id && w.kind === 'complete').map((w) => w.work_date),
          ...(db.amc_tasks || []).filter((x) => x.site_id === site.id && x.status === 'Done' && x.completed_at).map((x) => String(x.completed_at).slice(0, 10))
        ].filter(Boolean).sort();
        const latestRem = remDates.length ? remDates[remDates.length - 1] : null;
        const deletedDoneDate = (doneEntry && doneEntry.work_date) || (t.completed_at ? String(t.completed_at).slice(0, 10) : '') || t.planned_date;
        site.last_service_at = latestRem || (site.last_service_at === deletedDoneDate ? null : site.last_service_at);
        site.updated_by = user.name;
        site.updated_at = ts;
      }
      const cfgDelT = loadLocalAmcExcelConfig(db);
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
      saveLocalAmcExcelConfig(db, cfgDelT);
      const siteLabel = (site && ((site.site_code ? site.site_code + ' ' : '') + (site.site_name || site.customer_name))) || t.site_id;
      const delDetail = removedEntries ? 'Removed ' + removedEntries + ' work log(s) & ' + removedPhotos + ' photo(s)' : '';
      recordLocalAmcAudit(
        db, user, 'task.deleted', siteLabel,
        'Deleted ' + t.status + ' ' + t.task_type + ' task (' + t.planned_date + ')' + (delDetail ? ' · ' + delDetail : ''),
        t.notes || '', t.site_id, t.id
      );
      touchSyncState(db, 'amc');
      saveDb(db);
      scheduleLocalAmcAutoPush('task.deleted');
      const bundle = await loadLocalAmcBundle();
      return sendJson(res, 200, {
        ok: true, removedEntries, removedPhotos,
        sites: bundle.sites, contracts: bundle.sites,
        tasks: bundle.tasks, workEntries: bundle.workEntries,
        summary: bundle.summary, auditLogs: bundle.auditLogs, excelSync: bundle.excelSync
      });
    }

    if (parts[0] === 'amc' && parts[1] === 'work' && parts.length === 2 && method === 'GET') {
      await ensureLocalAmcSeeded(db);
      const taskId = String(url.searchParams.get('taskId') || '').trim();
      const entryIds = String(url.searchParams.get('entryIds') || '')
        .split(',').map((s) => s.trim()).filter(Boolean).slice(0, 40);
      if (!taskId && !entryIds.length) return sendJson(res, 400, { error: 'Pass taskId or entryIds to load work photos.' });
      const allEntries = db.amc_work_entries || [];
      const picked = taskId
        ? allEntries.filter((w) => w.task_id === taskId).sort((a, b) => String(a.at).localeCompare(String(b.at)))
        : allEntries.filter((w) => entryIds.includes(w.id));
      const siteMap = new Map((db.amc_contracts || []).map((r) => { const s = publicAmc(r); return [s.id, s]; }));
      return sendJson(res, 200, { workEntries: picked.map((w) => publicAmcWorkEntry(w, siteMap)) });
    }

    if (parts[0] === 'amc' && parts[1] === 'work' && parts.length === 2 && method === 'POST') {
      if (!canAmcWorkRecord && !canAmcTasksAssign) return sendJson(res, 403, { error: 'Your role or ARS policy cannot record field work updates.' });
      await ensureLocalAmcSeeded(db);
      const body = await readBody(req);
      const taskId = String(body.taskId || '').trim();
      const kind = String(body.kind || '').trim().toLowerCase();
      if (!taskId || !AMC_WORK_KINDS.has(kind)) return sendJson(res, 400, { error: 'Valid taskId and action kind (start/hold/resume/complete) required.' });
      const task = (db.amc_tasks || []).find((t) => t.id === taskId);
      if (!task) return sendJson(res, 404, { error: 'AMC task not found.' });
      const site = (db.amc_contracts || []).find((s) => s.id === task.site_id);
      if (!site) return sendJson(res, 404, { error: 'Site not found.' });
      if (!amcCanUserActOnTaskRow(task, user, userPerms, canAdmin)) {
        return sendJson(res, 403, { error: 'Field workers can only update visits and cleanings assigned to them.' });
      }
      if (task.status === 'Done') return sendJson(res, 409, { error: 'This task is already completed. Recorded completion entries are immutable.' });
      if (kind === 'start' && task.status !== 'Scheduled') return sendJson(res, 400, { error: 'Task can only be started from Scheduled state.' });
      if (kind === 'hold' && task.status !== 'In progress') return sendJson(res, 400, { error: 'Only an In progress task can be placed on Hold.' });
      if (kind === 'resume' && task.status !== 'Hold') return sendJson(res, 400, { error: 'Only a Hold task can be resumed.' });
      if (kind === 'complete' && task.status !== 'In progress') {
        return sendJson(res, 400, { error: task.status === 'Hold' ? 'Resume the work first, then mark it completed.' : 'Start the work first, then mark it completed.' });
      }
      const holdReason = String(body.holdReason || '').trim().slice(0, 400);
      if (kind === 'hold' && !holdReason) return sendJson(res, 400, { error: 'Please specify a reason when placing a site visit on Hold.' });
      const workDate = String(body.workDate || nowISO().slice(0, 10)).slice(0, 20);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate)) return sendJson(res, 400, { error: 'Invalid work date (YYYY-MM-DD).' });
      /* 36 hours of slack so an IST date that is already "tomorrow" in UTC is still accepted. */
      if (workDate > new Date(Date.now() + 36 * 3600e3).toISOString().slice(0, 10)) return sendJson(res, 400, { error: 'Work date cannot be in the future.' });
      const note = String(body.note || '').trim().slice(0, 1500);
      let checklist = {};
      if (kind === 'complete') {
        if ((db.amc_work_entries || []).some((w) => w.task_id === task.id && w.kind === 'complete')) {
          return sendJson(res, 409, { error: 'This task already has a recorded completion entry.' });
        }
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
      if (rawPhotos.length > 6) return sendJson(res, 400, { error: 'Maximum 6 compressed site photos per update.' });
      const cleanPhotos = [];
      let totalPhotoChars = 0;
      for (const p of rawPhotos) {
        if (!p || typeof p.dataUrl !== 'string') continue;
        const dUrl = p.dataUrl.trim();
        if (!/^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(dUrl)) {
          return sendJson(res, 400, { error: 'Site photos must be valid PNG, JPG, or WebP images.' });
        }
        if (dUrl.length > 480000) return sendJson(res, 413, { error: 'Each compressed site photo must stay under ~350 KB.' });
        totalPhotoChars += dUrl.length;
        if (totalPhotoChars > 1500000) return sendJson(res, 413, { error: 'Total photo attachment size per entry must stay under about 1.1 MB.' });
        cleanPhotos.push({
          label: ['Before', 'After', 'Issue', 'Site'].includes(p.label) ? p.label : 'Site',
          caption: String(p.caption || '').trim().slice(0, 120),
          dataUrl: dUrl
        });
      }
      const ts = nowISO();
      const entryId = uid('work');
      db.amc_work_entries.push({
        id: entryId, uid: user.id, task_id: task.id, site_id: site.id, kind, work_date: workDate,
        at: ts, by_name: user.name, note, hold_reason: holdReason,
        checklist_json: JSON.stringify(checklist), photos_json: JSON.stringify(cleanPhotos)
      });
      if (kind === 'start') { task.status = 'In progress'; task.started_at = task.started_at || ts; task.hold_reason = ''; }
      else if (kind === 'hold') { task.status = 'Hold'; task.hold_reason = holdReason; }
      else if (kind === 'resume') { task.status = 'In progress'; task.hold_reason = ''; }
      else if (kind === 'complete') {
        task.status = 'Done'; task.started_at = task.started_at || ts; task.completed_at = ts; task.hold_reason = '';
        site.visit_count = (Number(site.visit_count) || 0) + 1;
        site.last_service_at = workDate;
        site.next_service_at = body.nextServiceAt ? String(body.nextServiceAt).slice(0, 40)
          : nextServiceDateForFreq(workDate, site.visit_freq, null);
        site.updated_by = user.name; site.updated_at = ts;
      }
      task.updated_by_name = user.name; task.updated_at = ts;
      const actLabel = kind === 'start' ? 'Started' : kind === 'hold' ? 'Put on Hold (' + holdReason + ')' : kind === 'resume' ? 'Resumed' : 'Completed ' + task.task_type;
      recordLocalAmcAudit(db, user, 'work.' + kind, (site.site_code ? site.site_code + ' ' : '') + (site.site_name || site.customer_name),
        actLabel + (cleanPhotos.length ? ' · ' + cleanPhotos.length + ' photo(s)' : ''),
        kind === 'complete' && site.next_service_at ? ('Next visit scheduled: ' + site.next_service_at) : note, site.id, task.id);
      logActivity(db, req, user, 'amc.work_' + kind, 'amc_task', task.id, site.site_name || site.customer_name, actLabel);
      touchSyncState(db, 'amc');
      saveDb(db);
      scheduleLocalAmcAutoPush('work.' + kind);
      const bundle = await loadLocalAmcBundle();
      const visibleTasks = bundle.tasks.filter((x) => amcCanUserSeeTask(x, user, userPerms, canAdmin));
      return sendJson(res, 201, {
        ok: true, entry: bundle.workEntries.find((w) => w.id === entryId),
        task: bundle.tasks.find((t) => t.id === task.id), site: bundle.siteMap.get(site.id),
        tasks: visibleTasks, workEntries: bundle.workEntries, auditLogs: bundle.auditLogs,
        summary: bundle.summary, excelSync: bundle.excelSync
      });
    }

    if (parts[0] === 'amc' && parts.length === 1 && method === 'POST') {
      if (!canAmcSitesWrite) return sendJson(res, 403, { error: 'Your role or ARS policy cannot create AMC contracts or sites.' });
      await ensureLocalAmcSeeded(db);
      const body = await readBody(req);
      let proposalRow = null;
      if (body.proposalId) {
        proposalRow = (db.proposals || []).find((p) => p.id === String(body.proposalId) && inScope(scope, p));
        if (!proposalRow) return sendJson(res, 404, { error: 'Linked proposal not found.' });
      }
      const customerName = String(body.customerName || (proposalRow && proposalRow.customer_name) || '').trim().slice(0, 140);
      const siteName = String(body.siteName || customerName || '').trim().slice(0, 160);
      if (!siteName && !customerName) return sendJson(res, 400, { error: 'Site name or customer name is required.' });
      const amcStatus = body.amcStatus ? localNormalizeAmcStatus(body.amcStatus) : (body.status ? amcLabelFromStatusCode(String(body.status).trim()) : 'Active');
      const status = body.amcStatus != null && body.status == null
        ? statusCodeFromAmcLabel(amcStatus)
        : (body.status && AMC_STATUSES.has(String(body.status).trim()) ? String(body.status).trim() : statusCodeFromAmcLabel(amcStatus));
      const serviceScope = body.serviceScope ? localNormalizeAmcScope(body.serviceScope) : (body.planType === 'Preventive' ? 'Only visit – No cleaning' : 'Cleaning + Visit');
      const planType = body.planType && AMC_PLANS.has(String(body.planType).trim()) ? String(body.planType).trim()
        : (serviceScope.includes('Only visit') ? 'Preventive' : 'Comprehensive');
      const subsidy = body.subsidy ? localNormalizeAmcSubsidy(body.subsidy) : 'Non-subsidy';
      const visitFreq = body.visitFreq ? localNormalizeAmcFreq(body.visitFreq) : 'Quarterly';
      const siteCode = String(body.siteCode || '').trim().toUpperCase().slice(0, 20) || nextLocalAmcSiteCode(db);
      const ts = nowISO();
      const remarks = String(body.remarks != null ? body.remarks : (body.notes || '')).trim().slice(0, 1000);
      const row = {
        id: uid('amc'), owner_id: user.id, proposal_id: proposalRow ? proposalRow.id : null,
        site_code: siteCode, customer_name: customerName || siteName, site_name: siteName || customerName,
        phone: String(body.phone || '').trim().slice(0, 40),
        location: String(body.location || '').trim().slice(0, 120),
        capacity_kw: String(body.capacityKw != null ? body.capacityKw : ((proposalRow && proposalRow.capacity) || '')).trim().slice(0, 40),
        subsidy, amc_status: amcStatus, service_scope: serviceScope, visit_freq: visitFreq, plan_type: planType,
        start_date: body.startDate ? String(body.startDate).slice(0, 40) : (body.startDate === undefined && amcStatus === 'Active' ? ts.slice(0, 10) : null),
        end_date: body.endDate ? String(body.endDate).slice(0, 40) : null,
        next_service_at: body.nextServiceAt ? String(body.nextServiceAt).slice(0, 40) : null,
        last_service_at: body.lastServiceAt ? String(body.lastServiceAt).slice(0, 40) : null,
        assigned_to: body.assignedTo ? String(body.assignedTo).slice(0, 80) : null,
        assigned_name: String(body.assignedName || '').trim().slice(0, 120),
        status, notes: remarks, remarks, source_label: String(body.sourceLabel || 'Dashboard').trim().slice(0, 120),
        updated_by: user.name, visit_count: Math.max(0, Number(body.visitCount) || 0), created_at: ts, updated_at: ts
      };
      db.amc_contracts.push(row);
      recordLocalAmcAudit(db, user, 'site.created', row.site_code + ' ' + row.site_name, 'Added AMC site (' + row.amc_status + ')', row.location, row.id, '');
      logActivity(db, req, user, 'amc.created', 'amc', row.id, row.site_name || row.customer_name, row.plan_type + (row.capacity_kw ? ' · ' + row.capacity_kw + ' kWp' : ''));
      touchSyncState(db, 'amc');
      saveDb(db);
      scheduleLocalAmcAutoPush('site.created');
      const bundle = await loadLocalAmcBundle();
      return sendJson(res, 201, { contract: publicAmc(row), site: publicAmc(row), summary: bundle.summary, excelSync: bundle.excelSync });
    }

    if (parts[0] === 'amc' && parts[1] && parts.length === 2 && method === 'PUT') {
      if (!canAmcSitesWrite) return sendJson(res, 403, { error: 'Your role or ARS policy cannot update AMC contracts or sites.' });
      await ensureLocalAmcSeeded(db);
      const row = (db.amc_contracts || []).find((r) => r.id === parts[1]);
      if (!row) return sendJson(res, 404, { error: 'AMC site/contract not found.' });
      const body = await readBody(req);
      const ts = nowISO();
      const planType = body.planType != null ? String(body.planType).trim() : row.plan_type;
      if (!AMC_PLANS.has(planType)) return sendJson(res, 400, { error: 'Invalid AMC plan type.' });
      const amcStatus = body.amcStatus != null ? localNormalizeAmcStatus(body.amcStatus)
        : (body.status != null ? amcLabelFromStatusCode(String(body.status).trim()) : amcLabelFromStatusCode(row.status, row.amc_status));
      const status = body.status != null && AMC_STATUSES.has(String(body.status).trim())
        ? String(body.status).trim() : (body.amcStatus != null ? statusCodeFromAmcLabel(amcStatus) : row.status);
      const siteName = body.siteName != null ? String(body.siteName).trim().slice(0, 160) : row.site_name;
      const customerName = body.customerName != null ? String(body.customerName).trim().slice(0, 140) : row.customer_name;
      if (!siteName && !customerName) return sendJson(res, 400, { error: 'Site name or customer name cannot be empty.' });
      const visitFreq = body.visitFreq != null ? localNormalizeAmcFreq(body.visitFreq) : (row.visit_freq || 'Not set');
      const serviceScope = body.serviceScope != null ? localNormalizeAmcScope(body.serviceScope) : (row.service_scope || 'Not confirmed');
      const subsidy = body.subsidy != null ? localNormalizeAmcSubsidy(body.subsidy) : (row.subsidy || 'Non-subsidy');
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
      if (body.proposalId !== undefined) row.proposal_id = body.proposalId ? String(body.proposalId) : null;
      if (body.siteCode != null) row.site_code = String(body.siteCode).trim().toUpperCase().slice(0, 20);
      row.customer_name = customerName; row.site_name = siteName;
      if (body.phone !== undefined) row.phone = String(body.phone || '').trim().slice(0, 40);
      if (body.location !== undefined) row.location = String(body.location || '').trim().slice(0, 120);
      if (body.capacityKw != null) row.capacity_kw = String(body.capacityKw).trim().slice(0, 40);
      row.subsidy = subsidy; row.amc_status = amcStatus; row.service_scope = serviceScope; row.visit_freq = visitFreq;
      row.plan_type = planType;
      if (body.startDate !== undefined) row.start_date = body.startDate ? String(body.startDate).slice(0, 40) : null;
      if (body.endDate !== undefined) row.end_date = body.endDate ? String(body.endDate).slice(0, 40) : null;
      row.next_service_at = nextServiceAt; row.last_service_at = lastServiceAt;
      if (body.assignedTo !== undefined) row.assigned_to = body.assignedTo ? String(body.assignedTo).slice(0, 80) : null;
      if (body.assignedName != null) row.assigned_name = String(body.assignedName).trim().slice(0, 120);
      row.status = status; row.notes = remarks; row.remarks = remarks; row.updated_by = user.name;
      row.visit_count = visitCount; row.updated_at = ts;
      recordLocalAmcAudit(db, user, body.markVisitDone ? 'site.visit_logged' : 'site.updated',
        (row.site_code ? row.site_code + ' ' : '') + (row.site_name || row.customer_name),
        body.markVisitDone ? ('Logged quick visit #' + visitCount) : ('Updated site (' + row.amc_status + ', ' + row.service_scope + ')'),
        '', row.id, '');
      logActivity(db, req, user, body.markVisitDone ? 'amc.visit_logged' : 'amc.updated', 'amc', row.id, row.site_name || row.customer_name,
        body.markVisitDone ? ('Visit #' + visitCount + (nextServiceAt ? ' · Next ' + nextServiceAt : '')) : row.amc_status);
      touchSyncState(db, 'amc');
      saveDb(db);
      scheduleLocalAmcAutoPush(body.markVisitDone ? 'site.visit_logged' : 'site.updated');
      const bundle = await loadLocalAmcBundle();
      return sendJson(res, 200, { contract: publicAmc(row), site: publicAmc(row), summary: bundle.summary, excelSync: bundle.excelSync });
    }

    if (parts[0] === 'amc' && parts[1] && parts.length === 2 && method === 'DELETE') {
      if (!canAmcSitesWrite && !canAmcDelete) return sendJson(res, 403, { error: 'Your role or ARS policy cannot delete AMC contracts.' });
      await ensureLocalAmcSeeded(db);
      const idx = (db.amc_contracts || []).findIndex((r) => r.id === parts[1]);
      if (idx < 0) return sendJson(res, 404, { error: 'AMC site/contract not found.' });
      const gone = db.amc_contracts[idx];
      if ((db.amc_work_entries || []).some((w) => w.site_id === gone.id)) {
        return sendJson(res, 409, { error: 'Cannot delete a site that already has recorded field work/photos. Change its AMC Status to Expired or Paused instead.' });
      }
      db.amc_contracts.splice(idx, 1);
      const cfgDelS = loadLocalAmcExcelConfig(db);
      if (cfgDelS.lastSyncedAt) {
        if (!Array.isArray(cfgDelS.deletedSiteKeys)) cfgDelS.deletedSiteKeys = [];
        cfgDelS.deletedSiteKeys.push({ id: gone.id, siteCode: gone.site_code || '' });
        saveLocalAmcExcelConfig(db, cfgDelS);
      }
      recordLocalAmcAudit(db, user, 'site.deleted', (gone.site_code ? gone.site_code + ' ' : '') + (gone.site_name || gone.customer_name), 'Deleted site record', '', gone.id, '');
      logActivity(db, req, user, 'amc.deleted', 'amc', gone.id, gone.site_name || gone.customer_name, '');
      touchSyncState(db, 'amc');
      saveDb(db);
      scheduleLocalAmcAutoPush('site.deleted');
      const bundle = await loadLocalAmcBundle();
      return sendJson(res, 200, { ok: true, summary: bundle.summary, excelSync: bundle.excelSync });
    }
    if (parts[0] === 'gallery' && parts[1] === 'insights' && method === 'GET') {
      const inbox = await inboxModule;
      const catalog = await galleryCatalogModule;
      if (!Array.isArray(db.galleryLikes)) db.galleryLikes = [];
      return sendJson(res, 200, { likes: inbox.likeStats(db.galleryLikes, catalog.GALLERY_BY_ID) });
    }

    // Access identities derive only from fresh server-side users, never body roles.
    const accessActor = u => u && ({id:u.id,name:u.name,manager:requireRole(u,'owner'),writer:requireRole(u,'sales')});
    const accessService = await workspaceModule;
    const accessStorage = await workspaceStoreModule;
    const accessStore = accessStorage.localAccessStore(loadDb,saveDb,accessActor,{
      companyMetrics:async()=>{const d=loadDb();return accessStorage.companyMetrics(d.proposals,d.tasks);},
      companyFinance:async()=>accessStorage.quotedFinance(loadDb().proposals,proposalQuotedValue),
      companyFollowups:async()=>loadDb().tasks.filter((t)=>!t.deleted_at).map(publicTask).sort((a,b)=>String(a.dueAt||'9999').localeCompare(String(b.dueAt||'9999'))).slice(0,200)
    });
    if(parts[0]==='workspace'){
      if(method==='POST'&&!req.headers.authorization&&!req.headers['x-qs-session'])return sendJson(res,403,{error:'Sign in again before changing access.',code:'SESSION_HEADER_REQUIRED'});
      const payload=method==='POST'?await readBody(req):{};
      const current=requireUser(req,loadDb());
      const result=await accessService.handleWorkspace({store:accessStore,actor:accessActor(current),route:parts.slice(1),method,body:payload});
      if(method==='POST'&&result.status<400){const sdb=loadDb();touchSyncState(sdb,'team');touchSyncState(sdb,'notifications');saveDb(sdb);}
      return sendJson(res,result.status,result.body);
    }
    if(accessService.companyRoute(parts)&&!await accessService.membershipAccess(accessStore,accessActor(user))){
      return sendJson(res,403,{error:'Company membership requires owner approval. Request access in Settings → Connections.',code:'MEMBERSHIP_REQUIRED'});
    }
    if(accessService.financialRoute(parts,method)&&!await accessService.pricingAccess(accessStore,accessActor(user))){
      return sendJson(res,403,{error:'Quotation pricing and snapshots require access. Request own quotation pricing in Settings → Connections.',code:'PRICING_ACCESS_REQUIRED'});
    }

    /* Only sanitized module/inverter/cable/protection rows reach proposals;
       workbook macros and operational/cost/customer tabs never leave the file. */
    if (parts[0] === 'catalog' && ['products', 'modules'].includes(parts[1]) && parts.length === 2 && method === 'GET') {
      const result = await getExcelProductCatalogLocal(false);
      return sendJson(res, result.status, result.body);
    }
    if (parts[0] === 'catalog' && ['products', 'modules'].includes(parts[1]) && parts[2] === 'sync' && parts.length === 3 && method === 'POST') {
      if (!canAdmin) return sendJson(res, 403, { error: 'Only the workspace owner can sync the connected Excel catalogue.' });
      try { (await import('../cloudflare/src/catalogue.mjs')).clearCatalogueStatusCache(); } catch (_) {}
      const result = await getExcelProductCatalogLocal(true);
      return sendJson(res, result.status, result.body);
    }

    /* Gemini: authenticated, owner-scoped, read-only, opt-in. */
    if (parts[0] === 'assistant' && parts.length === 2) {
      if (method === 'POST' && !req.headers.authorization && !req.headers['x-qs-session']) return sendJson(res, 403, { error: 'Sign in again to use the assistant.' });
      const ai = await assistantModule;
      if (!assistantLimiter) assistantLimiter = ai.makeLocalLimiter();
      const result = await ai.handleAssistant({
        method, action: parts[1], user, env: process.env,
        readBody: () => new Promise((resolve, reject) => {
          let size = 0, chunks = [], failed = false;
          req.on('data', chunk => {
            if (failed) return;
            size += chunk.length;
            if (size > ai.MAX_BODY_BYTES) { failed = true; chunks = []; reject(Object.assign(new Error('Message is too large.'), { status: 413 })); return; }
            chunks.push(chunk);
          });
          req.on('end', () => { if (failed) return; try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (_) { reject(Object.assign(new Error('Invalid JSON.'), { status: 400 })); } });
          req.on('error', reject);
        }),
        reserveQuota: assistantLimiter,
        loadContext: async proposalId => {
          const mine = (db.proposals || []).filter(p => inScope(scope, p));
          const byStatus = {}; mine.forEach(p => { const key = p.status || 'draft'; byStatus[key] = (byStatus[key] || 0) + 1; });
          return {
            total: mine.length, byStatus,
            proposals: mine.slice().sort((a,b) => String(b.updated_at).localeCompare(String(a.updated_at))).slice(0,31),
            selected: proposalId ? mine.find(p => p.id === proposalId) : null,
            tasks: (db.tasks || []).filter(t => inScope(scope, t) && t.status === 'open').sort((a,b) => String(a.due_at || '9999').localeCompare(String(b.due_at || '9999'))).slice(0,31),
            events: (db.events || []).filter(e => inScope(scope, e) && e.event_type !== 'suspected_prefetch').sort((a,b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0,16)
          };
        }
      });
      return sendJson(res, result.status, result.body);
    }

    if(parts[0]==='gallery'&&['file','legacy'].includes(parts[1])&&parts.length===3&&method==='GET'){
      const item=(loadDb().gallery||[]).find(g=>parts[1]==='file'?g.id===parts[2]:g.file===parts[2]);
      if(!item||path.basename(item.file)!==item.file)return sendJson(res,404,{error:'Photo not found.'});
      const file=path.join(GALLERY_DIR,item.file);
      if(!fs.existsSync(file))return sendJson(res,404,{error:'Photo not found.'});
      return send(res,200,fs.readFileSync(file),{'Content-Type':MIME[path.extname(file).toLowerCase()]||'application/octet-stream','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
    }
    /* PROJECT GALLERY (staff uploads; writes need sales+) */
    if (parts[0] === 'gallery' && parts.length === 1 && method === 'GET') {
      const items = (db.gallery || []).slice().sort((a, b) =>
        String(b.created_at || '').localeCompare(String(a.created_at || '')));
      return sendJson(res, 200, { gallery: items.map(g=>({...g,url:'/api/gallery/file/'+encodeURIComponent(g.id)})) });
    }
    if (parts[0] === 'gallery' && parts.length === 1 && method === 'POST') {
      if (!canWriteGallery) return sendJson(res, 403, { error: 'Your role can view data but cannot upload photos.' });
      ensureGalleryDir();
      const safe = safeGalleryName(req.headers['x-filename']);
      if (!safe) return sendJson(res, 400, { error: 'Allowed types: png, jpg, webp (max 8 MB).' });
      let buf;
      try {
        buf = await readRawBody(req, GALLERY_MAX);
      } catch (err) {
        return sendJson(res, err.status || 413, { error: err.message || 'Upload too large.' });
      }
      if (!buf.length) return sendJson(res, 400, { error: 'Empty file.' });
      let caption = '';
      try { caption = decodeURIComponent(String(req.headers['x-caption'] || '')); }
      catch (_) { caption = String(req.headers['x-caption'] || ''); }
      const cat = String(req.headers['x-category'] || 'site').toLowerCase();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const finalName = stamp + '_' + uid('img').slice(4) + '_' + safe;
      fs.writeFileSync(path.join(GALLERY_DIR, finalName), buf);
      const item = {
        id: uid('gal'),
        file: finalName,
        url: '',
        caption: caption.slice(0, 140),
        category: GALLERY_CAT.has(cat) ? cat : 'site',
        size: buf.length,
        created_by: user.id,
        created_at: nowISO()
      };
      item.url='/api/gallery/file/'+encodeURIComponent(item.id);
      db.gallery.push(item);
      logActivity(db, req, user, 'gallery.uploaded', 'gallery', item.id, item.caption || finalName, 'Category: ' + item.category);
      touchSyncState(db, 'gallery');
      saveDb(db);
      return sendJson(res, 201, { gallery: item });
    }
    if (parts[0] === 'gallery' && parts[1] && parts.length === 2 && method === 'DELETE') {
      if (!canWriteGallery) return sendJson(res, 403, { error: 'Your role can view data but cannot delete photos.' });
      const ix = (db.gallery || []).findIndex((g) => g.id === parts[1]);
      if (ix < 0) return sendJson(res, 404, { error: 'Photo not found.' });
      const gone = db.gallery[ix];
      db.gallery.splice(ix, 1);
      try { fs.unlinkSync(path.join(GALLERY_DIR, path.basename(gone.file || ''))); } catch (_) {}
      logActivity(db, req, user, 'gallery.deleted', 'gallery', gone.id, gone.caption || gone.file || gone.id, '');
      touchSyncState(db, 'gallery');
      saveDb(db);
      return sendJson(res, 200, { ok: true });
    }

    /* DASHBOARD SUMMARY */
    if (parts[0] === 'dashboard' && parts[1] === 'summary' && method === 'GET') {
      const mine = (db.proposals || []).filter((p) => inScope(scope, p));
      const byStatus = {};
      mine.forEach((p) => {
        const s = p.status || 'draft';
        byStatus[s] = (byStatus[s] || 0) + 1;
      });
      const recent = mine
        .slice()
        .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
        .slice(0, 8)
        .map(proposalSummary);
      const unread = (db.notifications || []).filter((n) => inScope(scope, n) && !n.read_at).length;
      const openTasks = (db.tasks || []).filter((t) => inScope(scope, t) && t.status === 'open');
      const overdueTasks = openTasks.filter((t) => t.due_at && Date.parse(t.due_at) < Date.now()).length;
      return sendJson(res, 200, {
        counts: {
          total: mine.length,
          draft: byStatus.draft || 0,
          ready: (byStatus.ready || 0) + (byStatus.internal_review || 0),
          accepted: byStatus.accepted || 0,
          sent: (byStatus.sent || 0) + (byStatus.viewed || 0),
          won: byStatus.accepted || 0,
          lost: byStatus.rejected || 0,
          byStatus,
          unreadNotifications: unread,
          openTasks: openTasks.length,
          overdueTasks
        },
        recent,
        role: user.role
      });
    }

    /* PROPOSALS */
    if (parts[0] === 'proposals' && parts.length === 1 && method === 'GET') {
      const pricingAllowed = await accessService.pricingAccess(accessStore, accessActor(user));
      const mine = (db.proposals || [])
        .filter((p) => inScope(scope, p))
        .slice()
        .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
        .map((p) => proposalSummary(p, pricingAllowed));
      return sendJson(res, 200, { proposals: mine });
    }

    if (parts[0] === 'proposals' && parts[1] === 'reference' && parts.length === 2 && method === 'POST') {
      if (!canWrite) return sendJson(res, 403, {error:'Your role cannot issue proposal references.'});
      Object.assign(db, loadDb());
      const reference = reserveLocalReference(db); saveDb(db);
      return sendJson(res, 200, {reference});
    }

    if (parts[0] === 'proposals' && parts.length === 1 && method === 'POST') {
      if (!canWrite) return sendJson(res, 403, { error: 'Your role can view data but cannot create or edit proposals.' });
      const body = await readBody(req);
      const badStatus = proposalStatusError(body.status);
      if (badStatus) return sendJson(res, 400, { error: badStatus });
      Object.assign(db, loadDb()); // readBody awaited; retain other concurrent creations.
      const meta = metaFromBody(body, null);
      if (!String(meta.ref || '').trim()) meta.ref = reserveLocalReference(db);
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
      db.proposals.push(row);
      logActivity(db, req, user, 'proposal.created', 'proposal', row.id, row.title || row.ref, row.ref || '');
      touchSyncState(db, 'proposals');
      saveDb(db);
      return sendJson(res, 201, { proposal: proposalFull(row) });
    }

    if (parts[0] === 'proposals' && parts[1] === 'drive-config' && parts.length === 2 && method === 'GET') {
      const cfg = getProposalsDriveConfigLocal(db);
      let saEmail = '';
      if (process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON) {
        try { saEmail = String(JSON.parse(process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON).client_email || ''); } catch (_) {}
      }
      const mapObj = db.proposal_drive_files && typeof db.proposal_drive_files === 'object' ? db.proposal_drive_files : {};
      return sendJson(res, 200, {
        ok: true,
        folderId: cfg.folderId,
        folderUrl: cfg.folderUrl,
        autoSync: cfg.autoSync,
        relayConfigured: !!cfg.relayUrl,
        serviceAccountConfigured: !!saEmail || process.env.QS_MOCK_DRIVE === '1',
        serviceAccountEmail: saEmail,
        syncedCount: Object.keys(mapObj).length
      });
    }

    if (parts[0] === 'proposals' && parts[1] === 'drive-config' && parts.length === 2 && method === 'POST') {
      if (!canWrite) return sendJson(res, 403, { error: 'Your role cannot change Google Drive folder settings.' });
      const body = await readBody(req);
      Object.assign(db, loadDb());
      const cur = getProposalsDriveConfigLocal(db);
      let folderId = cur.folderId;
      let folderUrl = cur.folderUrl;
      if (body && (body.folderUrl != null || body.folderId != null)) {
        const parsed = parseProposalsDriveFolderInputLocal(body.folderUrl || body.folderId);
        if (!parsed) return sendJson(res, 400, { error: 'Enter a valid Google Drive folder link or folder ID.' });
        folderId = parsed.folderId;
        folderUrl = parsed.folderUrl;
      }
      if (!db.workspace_settings || typeof db.workspace_settings !== 'object') db.workspace_settings = {};
      const next = {
        folderId,
        folderUrl,
        autoSync: body && typeof body.autoSync === 'boolean' ? body.autoSync : cur.autoSync,
        relayUrl: body && body.relayUrl != null ? String(body.relayUrl || '').trim() : cur.relayUrl,
        updatedAt: nowISO(),
        updatedBy: user.id
      };
      db.workspace_settings.proposals_drive_config_v1 = next;
      logActivity(db, req, user, 'proposals.drive_config', 'settings', 'proposals_drive', folderId, folderUrl);
      saveDb(db);
      return sendJson(res, 200, { ok: true, folderId, folderUrl, autoSync: next.autoSync, relayConfigured: !!next.relayUrl });
    }

    if (parts[0] === 'proposals' && parts[1] && parts[2] === 'drive-sync' && parts.length === 3 && method === 'POST') {
      if (!canWrite) return sendJson(res, 403, { error: 'Your role can view data but cannot sync proposals to Google Drive.' });
      const row = (db.proposals || []).find((p) => p.id === parts[1] && inScope(scope, p));
      if (!row) return sendJson(res, 404, { error: 'Proposal not found' });
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      let pdfBytes;
      let requestedDate = '';
      if (ct.includes('application/pdf') || ct.includes('application/octet-stream')) {
        pdfBytes = await readRawBody(req, 25 * 1024 * 1024);
        requestedDate = String(req.headers['x-proposal-date'] || '').trim();
      } else {
        const body = await readBody(req, 35 * 1024 * 1024);
        const rawB64 = String((body && body.pdfBase64) || '').replace(/^data:application\/pdf;base64,/i, '').trim();
        if (!rawB64) return sendJson(res, 400, { error: 'Missing PDF content (pdfBase64).' });
        pdfBytes = Buffer.from(rawB64, 'base64');
        requestedDate = String((body && body.date) || '').trim();
      }
      Object.assign(db, loadDb());
      const freshRow = (db.proposals || []).find((p) => p.id === parts[1] && inScope(scope, p)) || row;
      let form = (freshRow && freshRow.form && typeof freshRow.form === 'object') ? freshRow.form : null;
      if (!form) { try { form = JSON.parse(freshRow.form_json || '{}'); } catch (_) { form = {}; } }
      const cfg = getProposalsDriveConfigLocal(db);
      const fileName = buildProposalDriveFileNameLocal(form, freshRow, requestedDate);
      const sha256 = crypto.createHash('sha256').update(pdfBytes).digest('hex');
      if (!db.proposal_drive_files || typeof db.proposal_drive_files !== 'object') db.proposal_drive_files = {};
      const existing = db.proposal_drive_files[freshRow.id] || null;
      if (!process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON && !cfg.relayUrl && process.env.QS_MOCK_DRIVE !== '1') {
        return sendJson(res, 200, {
          ok: false,
          synced: false,
          reason: 'NO_SERVICE_ACCOUNT',
          error: 'Google Drive service account is not configured on this local server.',
          fileName,
          folderId: cfg.folderId,
          folderUrl: cfg.folderUrl
        });
      }
      const syncedAt = nowISO();
      let action = 'created';
      let fileId = existing && existing.folderId === cfg.folderId ? existing.fileId : '';
      if (fileId && existing.sha256 === sha256 && existing.fileName === fileName) {
        action = 'unchanged';
      } else if (fileId) {
        action = 'updated';
      } else {
        fileId = 'drv_' + freshRow.id;
        action = 'created';
      }
      const webViewLink = 'https://drive.google.com/file/d/' + fileId + '/view';
      db.proposal_drive_files[freshRow.id] = {
        proposalId: freshRow.id,
        fileId,
        folderId: cfg.folderId,
        fileName,
        webViewLink,
        sha256,
        bytes: pdfBytes.length,
        syncedAt
      };
      logActivity(db, req, user, 'proposal.drive_synced', 'proposal', freshRow.id, fileName, proposalDriveActivityDetail(action));
      saveDb(db);
      return sendJson(res, 200, {
        ok: true,
        synced: true,
        action,
        fileId,
        fileName,
        folderId: cfg.folderId,
        folderUrl: cfg.folderUrl,
        webViewLink,
        syncedAt
      });
    }

    if (parts[0] === 'proposals' && parts[1] && parts.length === 2 && method === 'GET') {
      const row = (db.proposals || []).find((p) => p.id === parts[1] && inScope(scope, p));
      if (!row) return sendJson(res, 404, { error: 'Proposal not found' });
      return sendJson(res, 200, { proposal: proposalFull(row) });
    }

    if (parts[0] === 'proposals' && parts[1] && parts.length === 2 && method === 'PUT') {
      if (!canWrite) return sendJson(res, 403, { error: 'Your role can view data but cannot edit proposals.' });
      const row = (db.proposals || []).find((p) => p.id === parts[1] && inScope(scope, p));
      if (!row) return sendJson(res, 404, { error: 'Proposal not found' });
      const body = await readBody(req);
      const badUpdateStatus = proposalStatusError(body.status);
      if (badUpdateStatus) return sendJson(res, 400, { error: badUpdateStatus });
      /* Conflict guard: monotonic server revision (not client clocks). Client
         sends baseRevision from the last load/save; mismatch → 409, work kept. */
      if (body.baseRevision != null && body.baseRevision !== '') {
        const theirs = Number(body.baseRevision);
        const mine = proposalRevision(row);
        if (Number.isFinite(theirs) && theirs !== mine) {
          return sendJson(res, 409, {
            error: 'This proposal was saved more recently in the cloud. Reload it, then save again so your edits are not overwritten.',
            code: 'CONFLICT',
            proposal: proposalFull(row)
          });
        }
      }
      const prevStatus = row.status;
      const prevFormJson = row.form_json || '{}';
      const prevContentJson = row.content_json;
      const prevProjectImagesJson = row.project_images_json;
      const prevPageImagesJson = row.page_images_json;
      const prevOptionsJson = row.options_json;
      const meta = metaFromBody(body, row);
      const stampNow = nowISO();
      if (body.status) row.status = body.status;
      if (body.customerId !== undefined) row.customer_id = body.customerId;
      if (body.localId !== undefined) row.local_id = body.localId;
      if (body.sentAt !== undefined) row.sent_at = body.sentAt;
      else if (!row.sent_at && ['sent', 'viewed', 'negotiation', 'accepted'].includes(row.status)) row.sent_at = stampNow;
      if (body.acceptedAt !== undefined) row.accepted_at = body.acceptedAt;
      else if (!row.accepted_at && row.status === 'accepted') row.accepted_at = stampNow;
      if (body.prevId !== undefined) row.prev_id = body.prevId;
      row.ref = meta.ref;
      row.title = meta.title;
      row.version_label = meta.version;
      row.capacity = meta.capacity;
      row.customer_name = meta.customer;
      if (body.form !== undefined) row.form_json = JSON.stringify(meta.form || {});
      if (body.content !== undefined) {
        row.content_json = body.content == null ? null : JSON.stringify(body.content);
      }
      if (body.projectImages !== undefined) {
        row.project_images_json = body.projectImages == null ? null : JSON.stringify(body.projectImages);
      }
      if (body.pageImages !== undefined) {
        row.page_images_json = body.pageImages == null ? null : JSON.stringify(body.pageImages);
      }
      if (body.options !== undefined) {
        row.options_json = JSON.stringify(Array.isArray(body.options) ? body.options : []);
      }
      row.revision = proposalRevision(row) + 1;
      row.updated_at = nowISO();
      if (body.status && body.status !== prevStatus) {
        logActivity(db, req, user, 'proposal.status_changed', 'proposal', row.id, row.title || row.ref, (prevStatus || 'draft') + ' -> ' + row.status);
      }
      let prevForm = {};
      try { prevForm = JSON.parse(prevFormJson || '{}') || {}; } catch (_) {}
      const nextForm = meta.form || {};
      const formChanged = body.form !== undefined && JSON.stringify(prevForm) !== JSON.stringify(nextForm);
      const contentChanged = (body.content !== undefined && row.content_json !== prevContentJson) ||
        (body.projectImages !== undefined && row.project_images_json !== prevProjectImagesJson) ||
        (body.pageImages !== undefined && row.page_images_json !== prevPageImagesJson) ||
        (body.options !== undefined && row.options_json !== prevOptionsJson);
      if (formChanged || contentChanged) {
        const labels = proposalChangedLabels(prevForm, nextForm);
        const detail = labels.length
          ? 'Changed: ' + labels.slice(0, 8).join(', ') + (labels.length > 8 ? ' +' + (labels.length - 8) + ' more' : '')
          : 'Quotation content or photos updated';
        logActivity(db, req, user, 'proposal.updated', 'proposal', row.id, meta.title || row.title || row.ref, detail);
      }
      syncLocalProposalStatusToCrm(db, row, user);
      touchSyncState(db, 'proposals');
      saveDb(db);
      return sendJson(res, 200, { proposal: proposalFull(row) });
    }

    if (parts[0] === 'proposals' && parts[1] && parts.length === 2 && method === 'DELETE') {
      if (!canWrite) return sendJson(res, 403, { error: 'Your role can view data but cannot delete proposals.' });
      const gone = (db.proposals || []).find((p) => p.id === parts[1] && inScope(scope, p));
      if (!gone) {
        return sendJson(res, 404, { error: 'Proposal not found' });
      }
      db.proposals = (db.proposals || []).filter(
        (p) => !(p.id === parts[1] && inScope(scope, p))
      );
      logActivity(db, req, user, 'proposal.deleted', 'proposal', gone.id, gone.title || gone.ref || gone.id, gone.ref || '');
      touchSyncState(db, 'proposals');
      saveDb(db);
      return sendJson(res, 200, { ok: true });
    }

    if (parts[0] === 'proposals' && parts[1] && parts[2] === 'duplicate' && method === 'POST') {
      if (!canWrite) return sendJson(res, 403, { error: 'Your role can view data but cannot duplicate proposals.' });
      const row = (db.proposals || []).find((p) => p.id === parts[1] && inScope(scope, p));
      if (!row) return sendJson(res, 404, { error: 'Proposal not found' });
      let form = {};
      try { form = JSON.parse(row.form_json || '{}'); } catch (_) {}
      form = Object.assign({}, form);
      if (form.custName) form.custName = form.custName + ' (copy)';
      form.propRef = reserveLocalReference(db);
      const copy = {
        id: uid('prp'),
        owner_id: user.id,
        customer_id: row.customer_id,
        ref: form.propRef,
        title: (form.custName || 'Untitled') + ' — ' + (form.capacity || row.capacity || '0') + ' kWp',
        status: 'draft',
        version_label: '1.0',
        prev_id: null,
        capacity: row.capacity,
        customer_name: form.custName || row.customer_name,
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
      db.proposals.push(copy);
      logActivity(db, req, user, 'proposal.duplicated', 'proposal', copy.id, copy.title || copy.ref, 'From ' + (row.ref || row.id));
      touchSyncState(db, 'proposals');
      saveDb(db);
      return sendJson(res, 201, { proposal: proposalFull(copy) });
    }

    /* ---------- Phase B: publish frozen version + secure customer link ---------- */
    if (parts[0] === 'proposals' && parts[1] && parts[2] === 'publish' && method === 'POST') {
      if (!canExportShare) return sendJson(res, 403, { error: 'Your role can view data but cannot publish proposals.' });
      const row = (db.proposals || []).find((p) => p.id === parts[1] && inScope(scope, p));
      if (!row) return sendJson(res, 404, { error: 'Proposal not found' });
      const body = await readBody(req);
      const snapshot = customerSnapshotFromProposal(row);
      const snapshotJson = JSON.stringify(snapshot);
      const version = {
        id: uid('ver'),
        proposal_id: row.id,
        owner_id: user.id,
        version_label: snapshot.versionLabel || row.version_label || '1.0',
        snapshot_json: snapshotJson,
        snapshot_sha256: sha256Hex(snapshotJson),
        pdf_sha256: null,
        pdf_path: null,
        note: String(body.note || '').slice(0, 500),
        created_at: nowISO()
      };
      db.versions.push(version);

      const pubFormat = normalizeLinkFormat(body.proposalFormat || body.format, body.label);
      const rawToken = newAccessTokenRaw(row, pubFormat);
      const expiresAt = parseExpiryDays(body);
      const tokenRow = {
        id: uid('tok'),
        token_hash: hashToken(rawToken),
        version_id: version.id,
        proposal_id: row.id,
        owner_id: user.id,
        label: formatLinkLabel(body.label, pubFormat, 'Customer link'),
        expires_at: expiresAt,
        revoked_at: null,
        created_at: nowISO(),
        first_opened_at: null,
        last_opened_at: null,
        open_count: 0
      };
      db.tokens.push(tokenRow);

      if (row.status === 'draft' || row.status === 'internal_review') {
        row.status = 'ready';
        row.revision = proposalRevision(row) + 1;
        row.updated_at = nowISO();
        syncLocalProposalStatusToCrm(db, row, user);
      }
      recordEvent(db, {
        token_id: tokenRow.id,
        version_id: version.id,
        proposal_id: row.id,
        owner_id: user.id,
        event_type: 'version_published',
        meta: { snapshotSha256: version.snapshot_sha256 }
      });
      const pubHost = req.headers.host || ('localhost:' + PORT);
      const pubProto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim() || 'http';
      const portalUrl = pubProto + '://' + pubHost + '/portal.html?t=' + encodeURIComponent(rawToken);
      logActivity(db, req, user, 'proposal.published', 'proposal', row.id, row.title || row.ref, 'v' + version.version_label);
      touchSyncState(db, 'proposals');
      saveDb(db);
      return sendJson(res, 201, {
        version: publicVersion(version),
        access: publicToken(tokenRow, rawToken),
        portalUrl,
        rawToken,
        message: 'Published an immutable customer version. Editing the draft will not change this link.'
      });
    }

    if (parts[0] === 'proposals' && parts[1] && parts[2] === 'versions' && method === 'GET') {
      const row = (db.proposals || []).find((p) => p.id === parts[1] && inScope(scope, p));
      if (!row) return sendJson(res, 404, { error: 'Proposal not found' });
      const list = (db.versions || [])
        .filter((v) => v.proposal_id === row.id && inScope(scope, v))
        .slice()
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .map(publicVersion);
      return sendJson(res, 200, { versions: list });
    }

    if (parts[0] === 'proposals' && parts[1] && parts[2] === 'links' && method === 'GET') {
      const row = (db.proposals || []).find((p) => p.id === parts[1] && inScope(scope, p));
      if (!row) return sendJson(res, 404, { error: 'Proposal not found' });
      const list = (db.tokens || [])
        .filter((t) => t.proposal_id === row.id && inScope(scope, t))
        .slice()
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .map((t) => publicToken(t, null));
      return sendJson(res, 200, { links: list });
    }

    if (parts[0] === 'proposals' && parts[1] && parts[2] === 'links' && method === 'POST') {
      if (!canExportShare) return sendJson(res, 403, { error: 'Your role can view data but cannot create customer links.' });
      const row = (db.proposals || []).find((p) => p.id === parts[1] && inScope(scope, p));
      if (!row) return sendJson(res, 404, { error: 'Proposal not found' });
      const body = await readBody(req);
      let version = null;
      if (body.versionId) {
        version = (db.versions || []).find(
          (v) => v.id === body.versionId && v.proposal_id === row.id && inScope(scope, v)
        );
      } else {
        version = (db.versions || [])
          .filter((v) => v.proposal_id === row.id && inScope(scope, v))
          .slice()
          .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
      }
      if (!version) {
        return sendJson(res, 400, {
          error: 'Publish a version first, then create additional customer links.'
        });
      }
      const linkFormat = normalizeLinkFormat(body.proposalFormat || body.format, body.label);
      const rawToken = newAccessTokenRaw(row, linkFormat);
      const tokenRow = {
        id: uid('tok'),
        token_hash: hashToken(rawToken),
        version_id: version.id,
        proposal_id: row.id,
        owner_id: user.id,
        label: formatLinkLabel(body.label, linkFormat, 'Customer link'),
        expires_at: parseExpiryDays(body),
        revoked_at: null,
        created_at: nowISO(),
        first_opened_at: null,
        last_opened_at: null,
        open_count: 0
      };
      db.tokens.push(tokenRow);
      const linkHost = req.headers.host || ('localhost:' + PORT);
      const linkProto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim() || 'http';
      const portalUrl = linkProto + '://' + linkHost + '/portal.html?t=' + encodeURIComponent(rawToken);
      logActivity(db, req, user, 'link.created', 'proposal', row.id, row.title || row.ref, tokenRow.label || 'Customer link');
      touchSyncState(db, 'proposals');
      saveDb(db);
      return sendJson(res, 201, {
        version: publicVersion(version),
        access: publicToken(tokenRow, rawToken),
        link: publicToken(tokenRow, rawToken),
        portalUrl,
        rawToken
      });
    }

    if (parts[0] === 'links' && parts[1] && parts[2] === 'revoke' && method === 'POST') {
      if (!canExportShare) return sendJson(res, 403, { error: 'Your role can view data but cannot revoke links.' });
      const tok = (db.tokens || []).find((t) => t.id === parts[1] && inScope(scope, t));
      if (!tok) return sendJson(res, 404, { error: 'Link not found' });
      if (!tok.revoked_at) tok.revoked_at = nowISO();
      recordEvent(db, {
        token_id: tok.id,
        version_id: tok.version_id,
        proposal_id: tok.proposal_id,
        owner_id: user.id,
        event_type: 'link_revoked',
        meta: {}
      });
      logActivity(db, req, user, 'link.revoked', 'link', tok.id, tok.label || tok.proposal_id, '');
      touchSyncState(db, 'proposals');
      saveDb(db);
      return sendJson(res, 200, { access: publicToken(tok, null) });
    }

    if (parts[0] === 'proposals' && parts[1] && parts[2] === 'events' && method === 'GET') {
      const row = (db.proposals || []).find((p) => p.id === parts[1] && inScope(scope, p));
      if (!row) return sendJson(res, 404, { error: 'Proposal not found' });
      const list = (db.events || [])
        .filter((e) => e.proposal_id === row.id && inScope(scope, e))
        .slice()
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .slice(0, 100)
        .map((e) => ({
          id: e.id,
          type: e.event_type,
          versionId: e.version_id,
          tokenId: e.token_id,
          createdAt: e.created_at,
          meta: (() => { try { return JSON.parse(e.meta_json || '{}'); } catch (_) { return {}; } })()
        }));
      return sendJson(res, 200, { events: list });
    }

    /* ---------- Phase C: send centre (manual channels; honest states) ---------- */
    if (parts[0] === 'proposals' && parts[1] && parts[2] === 'send-preview' && method === 'GET') {
      const row = (db.proposals || []).find((p) => p.id === parts[1] && inScope(scope, p));
      if (!row) return sendJson(res, 404, { error: 'Proposal not found' });
      let form = {};
      try { form = JSON.parse(row.form_json || '{}'); } catch (_) {}
      const latestVersion = (db.versions || [])
        .filter((v) => v.proposal_id === row.id && inScope(scope, v))
        .slice()
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0] || null;
      const activeLink = (db.tokens || [])
        .filter((t) => t.proposal_id === row.id && inScope(scope, t) && tokenIsActive(t))
        .slice()
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0] || null;
      return sendJson(res, 200, {
        proposal: proposalSummary(row),
        hasPublishedVersion: !!latestVersion,
        latestVersion: latestVersion ? publicVersion(latestVersion) : null,
        hasActiveLink: !!activeLink,
        /* Raw token is never re-listed; staff must publish/create link to obtain URL. */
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
      const row = (db.proposals || []).find((p) => p.id === parts[1] && inScope(scope, p));
      if (!row) return sendJson(res, 404, { error: 'Proposal not found' });
      const list = (db.sends || [])
        .filter((s) => s.proposal_id === row.id && inScope(scope, s))
        .slice()
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .map(publicSend);
      return sendJson(res, 200, { sends: list });
    }

    if (parts[0] === 'sends' && parts.length === 1 && method === 'GET') {
      const list = (db.sends || [])
        .filter((s) => inScope(scope, s))
        .slice()
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .slice(0, 100)
        .map(publicSend);
      return sendJson(res, 200, { sends: list });
    }

    if (parts[0] === 'proposals' && parts[1] && parts[2] === 'sends' && method === 'POST') {
      if (!canExportShare) return sendJson(res, 403, { error: 'Your role can view data but cannot prepare sends.' });
      const row = (db.proposals || []).find((p) => p.id === parts[1] && inScope(scope, p));
      if (!row) return sendJson(res, 404, { error: 'Proposal not found' });
      const body = await readBody(req);
      const channel = String(body.channel || 'whatsapp_manual');
      if (!SEND_CHANNELS[channel]) {
        return sendJson(res, 400, { error: 'Unsupported send channel' });
      }
      const recipientTo = String(body.recipientTo || '').trim().slice(0, 200);
      const recipientName = String(body.recipientName || row.customer_name || '').trim().slice(0, 200);
      const waDigits = channel === 'whatsapp_manual' ? digitsForWhatsApp(recipientTo) : '';
      if (channel === 'whatsapp_manual' && !waDigits) {
        return sendJson(res, 400, {
          error: 'Enter a valid WhatsApp mobile number with country code (for example +91 98765 43210).'
        });
      }
      if (channel === 'email_manual' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientTo)) {
        return sendJson(res, 400, { error: 'Enter a valid email address.' });
      }

      /* Ensure a published version + fresh customer link so the message has a real portal URL. */
      let version = null;
      if (body.versionId) {
        version = (db.versions || []).find(
          (v) => v.id === body.versionId && v.proposal_id === row.id && inScope(scope, v)
        );
      }
      if (!version) {
        version = (db.versions || [])
          .filter((v) => v.proposal_id === row.id && inScope(scope, v))
          .slice()
          .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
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
        db.versions.push(version);
        recordEvent(db, {
          token_id: null,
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
          const existingTok = (db.tokens || []).find(
            (t) => t.id === String(body.existingTokenId) && t.proposal_id === row.id && inScope(scope, t)
          );
          if (existingTok && tokenIsActive(existingTok) && existingTok.token_hash === hashToken(candidateRaw)) {
            tokenRow = existingTok;
            rawToken = candidateRaw;
            const tokVer = (db.versions || []).find((v) => v.id === existingTok.version_id);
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
        db.tokens.push(tokenRow);
      }

      const host = req.headers.host || ('localhost:' + PORT);
      const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim() || 'http';
      const portalUrl = proto + '://' + host + '/portal.html?t=' + encodeURIComponent(rawToken);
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
      db.sends.push(sendRow);

      recordEvent(db, {
        token_id: tokenRow.id,
        version_id: version.id,
        proposal_id: row.id,
        owner_id: user.id,
        event_type: 'send_drafted',
        meta: { channel, sendId: sendRow.id }
      });
      logActivity(db, req, user, 'send.prepared', 'proposal', row.id, row.title || row.ref, channel);
      touchSyncState(db, 'proposals');
      saveDb(db);

      const launch = {
        whatsappUrl: waDigits
          ? ('https://wa.me/' + waDigits + '?text=' + encodeURIComponent(messageBody))
          : null,
        mailtoUrl: channel === 'email_manual' && recipientTo
          ? ('mailto:' + encodeURIComponent(recipientTo) +
            '?subject=' + encodeURIComponent(
              (row.ref ? row.ref + ' — ' : '') + 'Your solar proposal'
            ) +
            '&body=' + encodeURIComponent(messageBody))
          : null,
        copyText: channel === 'copy_link' ? portalUrl : messageBody,
        portalUrl,
        /* Explicit: these launches are not provider delivery receipts */
        honesty: 'The share action is not started yet. Launching WhatsApp/email or copying the message records only that action, not delivery.'
      };

      return sendJson(res, 201, {
        send: publicSend(sendRow),
        access: publicToken(tokenRow, rawToken),
        version: publicVersion(version),
        launch
      });
    }

    if (parts[0] === 'sends' && parts[1] && parts[2] === 'state' && method === 'POST') {
      if (!canExportShare) return sendJson(res, 403, { error: 'Your role can view data but cannot update sends.' });
      const sendRow = (db.sends || []).find((s) => s.id === parts[1] && inScope(scope, s));
      if (!sendRow) return sendJson(res, 404, { error: 'Send record not found' });
      const body = await readBody(req);
      const next = String(body.state || '');
      const allowedManual = {
        share_clicked: true,
        cancelled: true,
        failed: true,
        draft: true
      };
      /* Manual channels must never jump to delivered / submitted_to_provider. */
      if (sendRow.provider === 'manual') {
        if (next === 'delivered' || next === 'submitted_to_provider') {
          return sendJson(res, 400, {
            error: 'Manual channels cannot be marked delivered. That state is reserved for provider-confirmed webhooks (not enabled yet).',
            code: 'DELIVERY_NOT_AVAILABLE'
          });
        }
        if (!allowedManual[next]) {
          return sendJson(res, 400, { error: 'Unsupported state for this send' });
        }
      } else if (!SEND_STATES[next]) {
        return sendJson(res, 400, { error: 'Unknown state' });
      }
      sendRow.state = next;
      sendRow.updated_at = nowISO();
      if (next === 'share_clicked' && !sendRow.share_clicked_at) {
        sendRow.share_clicked_at = nowISO();
        const proposal = (db.proposals || []).find((p) => p.id === sendRow.proposal_id && inScope(scope, p));
        if (proposal && ['draft', 'ready', 'internal_review'].includes(proposal.status)) {
          proposal.status = 'sent';
          if (!proposal.sent_at) proposal.sent_at = nowISO();
          proposal.updated_at = nowISO();
          proposal.revision = proposalRevision(proposal) + 1;
          syncLocalProposalStatusToCrm(db, proposal, user);
        }
      }
      if (next === 'submitted_to_provider' && !sendRow.submitted_at) sendRow.submitted_at = nowISO();
      if (next === 'delivered' && !sendRow.delivered_at) sendRow.delivered_at = nowISO();
      if (body.note) sendRow.note = String(body.note).slice(0, 500);
      recordEvent(db, {
        token_id: sendRow.token_id,
        version_id: sendRow.version_id,
        proposal_id: sendRow.proposal_id,
        owner_id: user.id,
        event_type: 'send_state_' + next,
        meta: { sendId: sendRow.id, channel: sendRow.channel }
      });
      logActivity(db, req, user, 'send.updated', 'send', sendRow.id, sendRow.recipient_name || sendRow.channel, sendRow.channel + ': ' + next);
      touchSyncState(db, 'proposals');
      saveDb(db);
      return sendJson(res, 200, { send: publicSend(sendRow) });
    }

    /* ---------- Phase D: notifications + activity + follow-up tasks ---------- */
    if (parts[0] === 'notifications' && parts.length === 1 && method === 'GET') {
      const unreadOnly = url.searchParams.get('unread') === '1';
      let list = (db.notifications || []).filter((n) => inScope(scope, n));
      if (unreadOnly) list = list.filter((n) => !n.read_at);
      list = list.slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 100);
      const unread = (db.notifications || []).filter((n) => inScope(scope, n) && !n.read_at).length;
      const accessNotes=await accessService.accessNotifications(accessStore,accessActor(user));
      return sendJson(res, 200, {
        notifications: [...accessNotes,...list.map(publicNotification)],
        unread: unread+accessNotes.length
      });
    }

    if (parts[0] === 'notifications' && parts[1] === 'read-all' && method === 'POST') {
      const now = nowISO();
      (db.notifications || []).forEach((n) => {
        if (inScope(scope, n) && !n.read_at) n.read_at = now;
      });
      touchSyncState(db, 'notifications');
      saveDb(db);
      return sendJson(res, 200, { ok: true });
    }

    if (parts[0] === 'notifications' && parts[1] && parts[2] === 'read' && method === 'POST') {
      const n = (db.notifications || []).find((x) => x.id === parts[1] && inScope(scope, x));
      if (!n) return sendJson(res, 404, { error: 'Notification not found' });
      if (!n.read_at) n.read_at = nowISO();
      touchSyncState(db, 'notifications');
      saveDb(db);
      return sendJson(res, 200, { notification: publicNotification(n) });
    }

    if (parts[0] === 'activity' && parts.length === 1 && method === 'GET' && !(url.searchParams.has('limit') || url.searchParams.has('before'))) {
      const list = (db.events || [])
        .filter((e) => inScope(scope, e))
        .slice()
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .slice(0, 150)
        .map((e) => {
          const prop = (db.proposals || []).find((p) => p.id === e.proposal_id);
          return {
            id: e.id,
            type: e.event_type,
            proposalId: e.proposal_id || null,
            proposalTitle: prop ? (prop.title || prop.customer_name || prop.ref || '') : '',
            versionId: e.version_id || null,
            tokenId: e.token_id || null,
            createdAt: e.created_at,
            meta: (() => { try { return JSON.parse(e.meta_json || '{}'); } catch (_) { return {}; } })()
          };
        });
      return sendJson(res, 200, { activity: list, events: list });
    }

    /* ---------- Tasks Manager (mirror of the Worker; rules in platform/task-core.mjs) ---------- */
    const taskCap = parts[0] === 'tasks' ? taskCore.taskCapabilities(userPerms, permissionRole(user)) : null;
    const taskPeople = () => {
      const map = new Map();
      for (const u of (db.users || [])) {
        if (!u || !u.id) continue;
        map.set(u.id, { id: u.id, name: u.name || '', department: u.department || '', role: u.role || '', disabled: Number(u.disabled || 0) === 1 });
      }
      return map;
    };
    const taskSettings = () => taskCore.normalizeTaskSettings((db.app_settings && db.app_settings[taskCore.TASK_SETTINGS_KEY]) || {});
    const taskCtx = () => ({ user: { id: user.id, name: user.name || user.email || '' }, cap: taskCap, people: taskPeople(), settings: taskSettings(), uid, now: nowISO() });
    const visibleTask = (id) => {
      const row = (db.tasks || []).find((t) => t.id === id);
      return row && taskCore.taskRowRights(row, user.id, taskCap).see ? row : null;
    };
    const pushTaskEvents = (events) => {
      if (!Array.isArray(db.task_events)) db.task_events = [];
      for (const e of events || []) db.task_events.push(e);
    };
    const taskIsAdmin = () => canPower || ['owner', 'admin'].includes(permissionRole(user));
    const taskAccess = (settings) => ({
      use: taskCap.writer && (taskCap.use || taskCap.manage),
      create: taskCap.writer && (taskCap.create || taskCap.manage),
      assign: taskCap.writer && (taskCap.assign || taskCap.manage),
      viewTeam: taskCap.teamView,
      manage: taskCap.writer && taskCap.manage,
      del: taskCap.writer && taskCap.del,
      settings: taskIsAdmin(),
      managementCheck: !!(settings && settings.managementCheck)
    });

    if (parts[0] === 'tasks' && parts[1] === 'settings' && parts.length === 2) {
      const settings = taskSettings();
      if (method === 'GET') return sendJson(res, 200, { settings });
      if (method === 'PUT') {
        if (!taskIsAdmin()) return sendJson(res, 403, { error: 'Only Owner or Admin can change task settings.' });
        const body = await readBody(req);
        const next = taskCore.normalizeTaskSettings(Object.assign({}, settings, { managementCheck: body.managementCheck === true }));
        if (!db.app_settings || typeof db.app_settings !== 'object') db.app_settings = {};
        db.app_settings[taskCore.TASK_SETTINGS_KEY] = next;
        logActivity(db, req, user, 'task.settings', 'task', '', 'Task settings', 'Management check ' + (next.managementCheck ? 'on' : 'off'));
        touchSyncState(db, 'tasks');
        saveDb(db);
        return sendJson(res, 200, { settings: next });
      }
    }

    if (parts[0] === 'tasks' && parts.length === 1 && method === 'GET') {
      const status = url.searchParams.get('status') || '';
      const wantDeleted = url.searchParams.get('deleted') === '1';
      let list = (db.tasks || []).filter((t) => taskCore.taskRowRights(t, user.id, taskCap).see && (wantDeleted ? !!t.deleted_at : !t.deleted_at));
      if (wantDeleted) list = list.filter((t) => taskCore.taskRowRights(t, user.id, taskCap).del);
      if (status) list = list.filter((t) => taskCore.publicTaskRow(t).status === status);
      list = list.slice().sort((a, b) => {
        const ad = a.due_at || '9999';
        const bd = b.due_at || '9999';
        const ao = taskCore.publicTaskRow(a).status === 'open';
        const bo = taskCore.publicTaskRow(b).status === 'open';
        if (ao !== bo) return ao ? -1 : 1;
        return String(ad).localeCompare(String(bd));
      });
      const people = taskPeople();
      return sendJson(res, 200, {
        tasks: list.map((t) => taskCore.publicTaskFor(t, people, user.id, taskCap)),
        people: [...people.values()].filter((p) => !p.disabled).map((p) => ({ id: p.id, name: p.name, department: p.department })),
        access: taskAccess(taskSettings())
      });
    }

    if (parts[0] === 'tasks' && parts.length === 1 && method === 'POST') {
      const body = await readBody(req);
      const ctxT = taskCtx();
      const made = taskCore.buildTaskCreate(body, ctxT);
      if (made.error) return sendJson(res, made.status, { error: made.error });
      if (body.proposalId) {
        const p = (db.proposals || []).find((x) => x.id === body.proposalId && inScope(scope, x));
        if (!p) return sendJson(res, 404, { error: 'Proposal not found for this task' });
        made.row.proposal_id = body.proposalId;
      }
      db.tasks.push(made.row);
      pushTaskEvents(made.events);
      const assignee = made.row.assignee_id !== user.id ? ' · for ' + ((ctxT.people.get(made.row.assignee_id) || {}).name || 'team member') : '';
      logActivity(db, req, user, 'task.created', 'task', made.row.id, made.row.title, (made.row.due_at ? 'Due ' + made.row.due_at.slice(0, 10) : '') + assignee);
      touchSyncState(db, 'tasks');
      saveDb(db);
      return sendJson(res, 201, { task: taskCore.publicTaskFor(made.row, ctxT.people, user.id, taskCap) });
    }

    if (parts[0] === 'tasks' && parts[1] && parts[2] === 'history' && parts.length === 3 && method === 'GET') {
      const row = visibleTask(parts[1]);
      if (!row) return sendJson(res, 404, { error: 'Task not found' });
      const events = (db.task_events || []).filter((e) => e.task_id === row.id).sort((a, b) => String(a.at).localeCompare(String(b.at)));
      return sendJson(res, 200, {
        task: taskCore.publicTaskFor(row, taskPeople(), user.id, taskCap),
        events: events.map(taskCore.publicTaskEvent),
        stageDurations: taskCore.taskStageDurations(row, events)
      });
    }

    if (parts[0] === 'tasks' && parts[1] && parts[2] === 'comments' && parts.length === 3 && method === 'POST') {
      const row = visibleTask(parts[1]);
      if (!row) return sendJson(res, 404, { error: 'Task not found' });
      const body = await readBody(req);
      const ctxT = taskCtx();
      const out = taskCore.buildTaskComment(row, body, ctxT);
      if (out.error) return sendJson(res, out.status, { error: out.error });
      pushTaskEvents(out.events);
      row.updated_at = ctxT.now;
      touchSyncState(db, 'tasks');
      saveDb(db);
      return sendJson(res, 201, { event: taskCore.publicTaskEvent(out.events[0]) });
    }

    if (parts[0] === 'tasks' && parts[1] && parts[2] === 'restore' && parts.length === 3 && method === 'POST') {
      const row = visibleTask(parts[1]);
      if (!row) return sendJson(res, 404, { error: 'Task not found' });
      const ctxT = taskCtx();
      const out = taskCore.buildTaskRestore(row, ctxT);
      if (out.error) return sendJson(res, out.status, { error: out.error });
      Object.assign(row, out.next);
      pushTaskEvents(out.events);
      logActivity(db, req, user, 'task.restored', 'task', row.id, row.title || row.id, '');
      touchSyncState(db, 'tasks');
      saveDb(db);
      return sendJson(res, 200, { task: taskCore.publicTaskFor(row, ctxT.people, user.id, taskCap) });
    }

    if (parts[0] === 'tasks' && parts[1] && parts.length === 2 && method === 'PUT') {
      const task = visibleTask(parts[1]);
      if (!task) return sendJson(res, 404, { error: 'Task not found' });
      const body = await readBody(req);
      const ctxT = taskCtx();
      const out = taskCore.buildTaskUpdate(task, body, ctxT);
      if (out.error) return sendJson(res, out.status, { error: out.error });
      if (body.proposalId !== undefined) {
        const proposalId = body.proposalId == null ? '' : String(body.proposalId).trim();
        const existingProposalId = task.proposal_id == null ? '' : String(task.proposal_id);
        if (proposalId !== existingProposalId) {
          if (!out.rights.edit) return sendJson(res, 403, { error: 'Only the person who created this task (or Management) can change its details.' });
          /* Keep an existing link when that proposal is no longer visible; new links must be in scope. */
          if (proposalId && !(db.proposals || []).some((p) => p.id === proposalId && inScope(scope, p))) {
            return sendJson(res, 404, { error: 'Proposal not found for this task' });
          }
          out.next.proposal_id = proposalId || null;
          out.next.updated_at = ctxT.now;
          out.events.push({ id: uid('tev'), task_id: task.id, at: ctxT.now, actor_id: user.id, actor_name: ctxT.user.name, kind: 'edited', from_value: '', to_value: '', detail: proposalId ? 'Linked a quotation' : 'Removed the quotation link' });
        }
      }
      const prevStage = taskCore.taskStageOf(task);
      const prevStatus = task.status || 'open';
      Object.assign(task, out.next);
      pushTaskEvents(out.events);
      if (out.statusChanged || prevStage !== taskCore.taskStageOf(task)) {
        logActivity(db, req, user, 'task.updated', 'task', task.id, task.title, prevStatus + ' -> ' + task.status + (task.stage ? ' (' + (taskCore.TASK_STAGE_LABELS[task.stage] || task.stage) + ')' : ''));
      }
      touchSyncState(db, 'tasks');
      saveDb(db);
      return sendJson(res, 200, { task: taskCore.publicTaskFor(task, ctxT.people, user.id, taskCap) });
    }

    if (parts[0] === 'tasks' && parts[1] && parts.length === 2 && method === 'DELETE') {
      const gone = visibleTask(parts[1]);
      if (!gone) return sendJson(res, 404, { error: 'Task not found' });
      const ctxT = taskCtx();
      const out = taskCore.buildTaskDelete(gone, ctxT);
      if (out.error) return sendJson(res, out.status, { error: out.error });
      Object.assign(gone, out.next);
      pushTaskEvents(out.events);
      logActivity(db, req, user, 'task.deleted', 'task', gone.id, gone.title || gone.id, '');
      touchSyncState(db, 'tasks');
      saveDb(db);
      return sendJson(res, 200, { ok: true });
    }

    /* ---------- Phase E: reports + team roles ---------- */
    if (parts[0] === 'reports' && parts[1] === 'summary' && method === 'GET') {
      const mine = (db.proposals || []).filter((p) => inScope(scope, p));
      const byStatus = {};
      let quotedKnown = 0;
      let quotedSum = 0;
      let quotedMissing = 0;
      mine.forEach((p) => {
        const s = p.status || 'draft';
        byStatus[s] = (byStatus[s] || 0) + 1;
        const v = proposalQuotedValue(p);
        if (v != null) { quotedKnown += 1; quotedSum += v; }
        else quotedMissing += 1;
      });
      const mySends = (db.sends || []).filter((s) => inScope(scope, s));
      const myEvents = (db.events || []).filter((e) => inScope(scope, e));
      const opens = myEvents.filter((e) => e.event_type === 'link_opened').length;
      const prefetches = myEvents.filter((e) => e.event_type === 'suspected_prefetch').length;
      const surveys = myEvents.filter((e) => e.event_type === 'survey_requested').length;
      const pdfs = myEvents.filter((e) => e.event_type === 'pdf_download_requested').length;
      const shareClicks = mySends.filter((s) => s.state === 'share_clicked' || s.share_clicked_at).length;
      const published = (db.versions || []).filter((v) => inScope(scope, v)).length;
      const activeLinks = (db.tokens || []).filter((t) => inScope(scope, t) && tokenIsActive(t)).length;
      const openTasks = (db.tasks || []).filter((t) => inScope(scope, t) && t.status === 'open');
      const overdueTasks = openTasks.filter((t) => t.due_at && Date.parse(t.due_at) < Date.now()).length;

      // Own-scope report; company aggregates have a separate explicit ACL.
      const pricingAllowed = canViewAnalytics && await accessService.pricingAccess(accessStore, accessActor(user));
      return sendJson(res, 200, {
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
          versionsPublished: published,
          activeCustomerLinks: activeLinks,
          shareClicksRecorded: shareClicks,
          linkOpens: opens,
          suspectedPrefetches: prefetches,
          pdfDownloadRequests: pdfs,
          surveyRequests: surveys,
          note: 'Opens and survey requests come from the customer portal. Share clicks are manual send starts, not provider delivery.'
        },
        followUps: {
          openTasks: openTasks.length,
          overdueTasks
        },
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
      /* Local single-tenant: list accounts on this server. Company org scoping
         comes later. Last login comes from the sessions list (most recent
         session issued), falling back to account creation. */
      /* Kudos: one pass over the likes rather than a lookup per row. The
         array is optional — an older data file simply has no hearts. */
      const likeRows = db.member_likes || [];
      const likeCount = new Map();
      likeRows.forEach((r) => {
        if (!r || !r.target_id) return;
        likeCount.set(r.target_id, (likeCount.get(r.target_id) || 0) + 1);
      });
      const mineSet = new Set(
        likeRows.filter((r) => r && r.liker_id === user.id).map((r) => r.target_id)
      );
      const kudos = (u) => ({ likes: likeCount.get(u.id) || 0, likedByMe: mineSet.has(u.id) });
      const members = (db.users || []).map((u) => {
        const userSessions = (db.sessions || []).filter((x) => x.user_id === u.id);
        const createdStamps = userSessions.map((x) => String(x.created_at || '')).filter(Boolean).sort();
        const seenStamps = userSessions.map((x) => String(x.last_seen || x.created_at || '')).filter(Boolean).sort();
        const uWithStats = Object.assign({}, u, {
          first_session_at: createdStamps[0] || '',
          last_session_seen: seenStamps[seenStamps.length - 1] || ''
        });
        const login = seenStamps[seenStamps.length - 1] || createdStamps[createdStamps.length - 1] || null;
        /* S2: only the actor's own row carries an elevation field. Contact
           detail, by contrast, goes to every member — the eye opens the same
           card for everyone — so only the CONTROLS stay behind the gate.
           Sign-in times ride the caller's manage flag for everyone ELSE's
           row; the caller's own row keeps them, because an account may always
           read when it itself last signed in. */
        return u.id === user.id
          ? selfMemberPayload(uWithStats, login, Object.assign({ arsRules }, kudos(u)))
          : memberPayload(uWithStats, login, Object.assign({ contact: true, signin: canAdmin, arsRules }, kudos(u)));
      });
      const pendingRequestsCount = canAdmin
        ? (db.access_requests || []).filter((r) => r && r.status === 'pending').length
        : 0;
      return sendJson(res, 200, {
        members,
        canManageTeam: canAdmin,
        canManagePower: canPower,
        pendingRequestsCount,
        departments: DEPARTMENTS,
        roles: [
          { id: 'admin', label: 'Admin', canWrite: true, canManageTeam: true },
          { id: 'manager', label: 'Manager', canWrite: true, canManageTeam: false },
          { id: 'sales', label: 'Editor', canWrite: true, canManageTeam: false },
          { id: 'viewer', label: 'Viewer', canWrite: false, canManageTeam: false },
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
      if (!canManageTeam(user, arsRules)) return sendJson(res, 403, { error: 'Only admin or owner can view ARS access rules.' });
      const members = (db.users || []).map((u) => memberPayload(u, u.created_at, { contact: true, signin: false, arsRules }));
      return sendJson(res, 200, {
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
        members
      });
    }

    if (parts[0] === 'team' && parts[1] === 'ars' && parts.length === 2 && method === 'PUT') {
      if (!canManageTeam(user, arsRules)) return sendJson(res, 403, { error: 'Only admin or owner can update ARS access rules.' });
      const body = await readBody(req);
      if (body.expectedVersion != null && Number(body.expectedVersion) !== Number(arsRules.version || 1)) {
        return sendJson(res, 409, { error: 'Access rules were modified elsewhere. Refreshing latest version.', code: 'ARS_VERSION_CONFLICT', version: arsRules.version || 1 });
      }
      const nextRules = normalizeArsRules(body.rules || body);
      if (!canPower) {
        if (JSON.stringify(nextRules.customControls) !== JSON.stringify(arsRules.customControls || []) ||
            JSON.stringify(nextRules.customRoles) !== JSON.stringify(arsRules.customRoles || [])) {
          return sendJson(res, 403, { error: 'Only full Admin or Owner can modify workspace controls or custom roles.' });
        }
        for (const [dKey, dMap] of Object.entries(nextRules.departments || {})) {
          const prevVal = (arsRules.departments && arsRules.departments[dKey] && arsRules.departments[dKey].teamAccess);
          if (dMap.teamAccess !== prevVal) return sendJson(res, 403, { error: 'Only full Admin or Owner can change Team & Power delegation.' });
        }
        for (const [uKey, uMap] of Object.entries(nextRules.individuals || {})) {
          const prevVal = (arsRules.individuals && arsRules.individuals[uKey] && arsRules.individuals[uKey].teamAccess);
          if (uMap.teamAccess !== prevVal) return sendJson(res, 403, { error: 'Only full Admin or Owner can change Team & Power delegation.' });
        }
      }
      const savedRules = saveArsRules(db, nextRules);
      logActivity(db, req, user, 'ars.rules_saved', 'team', '', 'ARS Rules', 'Version ' + savedRules.version);
      touchSyncState(db, 'team');
      saveDb(db);
      return sendJson(res, 200, { ok: true, rules: savedRules, version: savedRules.version });
    }

    if (parts[0] === 'team' && parts[1] === 'ars' && parts[2] === 'controls' && method === 'POST') {
      if (!canPower) return sendJson(res, 403, { error: 'Only full Admin or Owner can manage custom access controls.' });
      const body = await readBody(req);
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
        if (!label) return sendJson(res, 400, { error: 'Control name is required.' });
        const key = String(body.key || label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')).slice(0, 40);
        if (!key || key.length < 2) return sendJson(res, 400, { error: 'Enter a valid control name.' });
        if ([...ARS_PERMISSION_KEYS, ...ARS_SYSTEM_EXTRA_KEYS, 'amcWrite'].includes(key) ||
            nextRules.customControls.some((c) => c.key === key)) {
          return sendJson(res, 409, { error: 'An access control with that key already exists.' });
        }
        if (nextRules.customControls.length >= ARS_CUSTOM_CONTROL_MAX) {
          return sendJson(res, 400, { error: 'Maximum of ' + ARS_CUSTOM_CONTROL_MAX + ' custom controls reached.' });
        }
        const rawSurface = String(body.surface || 'dashboard').trim().toLowerCase();
        const surface = ARS_CUSTOM_SURFACES.has(rawSurface) ? rawSurface : 'dashboard';
        const rawGate = String(body.gate || 'custom').trim();
        const gate = ARS_CUSTOM_GATES.has(rawGate) ? rawGate : 'custom';
        nextRules.customControls.push({
          key, label, description: String(body.description || '').trim().slice(0, 140),
          surface, gate, defaultEnabled: body.defaultEnabled === true
        });
      }
      const savedRules = saveArsRules(db, nextRules);
      logActivity(db, req, user, removeKey ? 'ars.control_removed' : 'ars.control_added', 'team', '', removeKey || String(body.label || ''), '');
      touchSyncState(db, 'team');
      saveDb(db);
      return sendJson(res, 200, { ok: true, customControls: savedRules.customControls, rules: savedRules });
    }

    if (parts[0] === 'team' && parts[1] === 'ars' && parts[2] === 'departments' && method === 'POST') {
      if (!canManageTeam(user, arsRules)) return sendJson(res, 403, { error: 'Only admin or owner can manage custom departments.' });
      const body = await readBody(req);
      const nextRules = normalizeArsRules(arsRules);
      const removeName = body.removeName
        ? departmentValue(body.removeName)
        : (body.action === 'remove' && body.name ? departmentValue(body.name) : '');
      if (removeName) {
        nextRules.customDepts = nextRules.customDepts.filter((d) => d.name.toLowerCase() !== removeName.toLowerCase());
        delete nextRules.departments[removeName];
      } else {
        const name = departmentValue(body.name || body.label);
        if (!name) return sendJson(res, 400, { error: 'Department name is required.' });
        if (DEPARTMENTS.some((d) => d.toLowerCase() === name.toLowerCase()) ||
            nextRules.customDepts.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
          return sendJson(res, 409, { error: 'Department already exists.' });
        }
        nextRules.customDepts.push({ name, label: name });
        if (body.permissions && typeof body.permissions === 'object') {
          const clean = cleanArsRuleMap(body.permissions, nextRules.customControls);
          if (Object.keys(clean).length) nextRules.departments[name] = clean;
        }
      }
      const savedRules = saveArsRules(db, nextRules);
      logActivity(db, req, user, removeName ? 'ars.dept_removed' : 'ars.dept_added', 'department', removeName || String(body.name || ''), removeName || String(body.name || ''), '');
      touchSyncState(db, 'team');
      saveDb(db);
      return sendJson(res, 200, { ok: true, customDepts: savedRules.customDepts, rules: savedRules });
    }

    if (parts[0] === 'team' && parts[1] === 'ars' && parts[2] === 'roles' && method === 'POST') {
      if (!canPower) return sendJson(res, 403, { error: 'Only full Admin or Owner can manage custom roles.' });
      const body = await readBody(req);
      const nextRules = normalizeArsRules(arsRules);
      const removeId = body.removeId
        ? String(body.removeId).trim()
        : (body.action === 'remove' && (body.id || body.name) ? normalizeArsRoleKey(body.id || body.name) : '');
      if (removeId) {
        nextRules.customRoles = nextRules.customRoles.filter((r) => r.id !== removeId);
        if (nextRules.roles) delete nextRules.roles[removeId];
      } else {
        const label = String(body.label || body.name || '').trim().replace(/\s+/g, ' ').slice(0, 48);
        if (!label) return sendJson(res, 400, { error: 'Role name is required.' });
        const id = String(body.id || label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')).slice(0, 40);
        if (!id || ['admin', 'owner', 'manager', 'sales', 'editor', 'production', 'site_engineer', 'viewer', 'custom'].includes(id) ||
            nextRules.customRoles.some((r) => r.id === id)) {
          return sendJson(res, 409, { error: 'Role already exists.' });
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
      const savedRules = saveArsRules(db, nextRules);
      logActivity(db, req, user, removeId ? 'ars.role_removed' : 'ars.role_added', 'team', removeId || '', removeId || String(body.label || body.name || ''), '');
      touchSyncState(db, 'team');
      saveDb(db);
      return sendJson(res, 200, { ok: true, customRoles: savedRules.customRoles, rules: savedRules });
    }

    if (parts[0] === 'team' && parts[1] === 'ars' && parts[2] === 'role' && method === 'PUT') {
      if (!canManageTeam(user, arsRules)) return sendJson(res, 403, { error: 'Only admin or owner can update role ARS rules.' });
      const body = await readBody(req);
      if (body.expectedVersion != null && Number(body.expectedVersion) !== Number(arsRules.version || 1)) {
        return sendJson(res, 409, { error: 'Access rules were updated elsewhere. Refreshing latest version.', code: 'ARS_VERSION_CONFLICT', version: arsRules.version || 1 });
      }
      const roleKey = normalizeArsRoleKey(body.roleId || body.role);
      if (!roleKey || roleKey === 'admin' || roleKey === 'owner') {
        return sendJson(res, 400, { error: 'Select a valid configurable role.' });
      }
      const nextRules = normalizeArsRules(arsRules);
      if (body.reset === true || body.permissions === null) {
        if (!canPower && nextRules.roles[roleKey] && typeof nextRules.roles[roleKey].teamAccess === 'boolean') {
          return sendJson(res, 403, { error: 'Only full Admin or Owner can clear Team & Power delegation.' });
        }
        delete nextRules.roles[roleKey];
        const cr = nextRules.customRoles.find((x) => x.id === roleKey);
        if (cr) delete cr.permissions;
      } else {
        const clean = cleanArsRuleMap(body.permissions, nextRules.customControls);
        const prevTeamAccess = nextRules.roles[roleKey] && nextRules.roles[roleKey].teamAccess;
        if (!canPower && typeof clean.teamAccess === 'boolean' && clean.teamAccess !== prevTeamAccess) {
          return sendJson(res, 403, { error: 'Only full Admin or Owner can change Team & Power delegation.' });
        }
        if (Object.keys(clean).length) {
          nextRules.roles[roleKey] = clean;
          const cr = nextRules.customRoles.find((x) => x.id === roleKey);
          if (cr) cr.permissions = Object.assign({}, clean);
        } else {
          delete nextRules.roles[roleKey];
        }
      }
      const savedRules = saveArsRules(db, nextRules);
      logActivity(db, req, user, 'ars.role_updated', 'role', roleKey, roleKey, JSON.stringify(savedRules.roles[roleKey] || {}));
      touchSyncState(db, 'team');
      saveDb(db);
      return sendJson(res, 200, { ok: true, roleId: roleKey, rules: savedRules, version: savedRules.version });
    }

    if (parts[0] === 'team' && parts[1] === 'ars' && parts[2] === 'department' && method === 'PUT') {
      if (!canManageTeam(user, arsRules)) return sendJson(res, 403, { error: 'Only admin or owner can update department ARS rules.' });
      const body = await readBody(req);
      if (body.expectedVersion != null && Number(body.expectedVersion) !== Number(arsRules.version || 1)) {
        return sendJson(res, 409, { error: 'Access rules were updated elsewhere. Refreshing latest version.', code: 'ARS_VERSION_CONFLICT', version: arsRules.version || 1 });
      }
      const dept = departmentValue(body.department);
      if (!dept) return sendJson(res, 400, { error: 'Department is required.' });
      const nextRules = normalizeArsRules(arsRules);
      if (body.reset === true || body.permissions === null) {
        if (!canPower && nextRules.departments[dept] && typeof nextRules.departments[dept].teamAccess === 'boolean') {
          return sendJson(res, 403, { error: 'Only full Admin or Owner can clear Team & Power delegation.' });
        }
        delete nextRules.departments[dept];
      } else {
        const clean = cleanArsRuleMap(body.permissions, nextRules.customControls);
        const prevTeamAccess = nextRules.departments[dept] && nextRules.departments[dept].teamAccess;
        if (!canPower && typeof clean.teamAccess === 'boolean' && clean.teamAccess !== prevTeamAccess) {
          return sendJson(res, 403, { error: 'Only full Admin or Owner can change Team & Power delegation.' });
        }
        if (Object.keys(clean).length) nextRules.departments[dept] = clean;
        else delete nextRules.departments[dept];
      }
      const savedRules = saveArsRules(db, nextRules);
      logActivity(db, req, user, 'ars.department_updated', 'department', dept, dept, JSON.stringify(savedRules.departments[dept] || {}));
      touchSyncState(db, 'team');
      saveDb(db);
      return sendJson(res, 200, { ok: true, department: dept, rules: savedRules });
    }

    if (parts[0] === 'team' && parts[1] === 'ars' && parts[2] === 'individual' && method === 'PUT') {
      if (!canManageTeam(user, arsRules)) return sendJson(res, 403, { error: 'Only admin or owner can update individual ARS rules.' });
      const body = await readBody(req);
      if (body.expectedVersion != null && Number(body.expectedVersion) !== Number(arsRules.version || 1)) {
        return sendJson(res, 409, { error: 'Access rules were updated elsewhere. Refreshing latest version.', code: 'ARS_VERSION_CONFLICT', version: arsRules.version || 1 });
      }
      const targetId = String(body.userId || '');
      const target = (db.users || []).find((u) => u.id === targetId);
      if (!target) return sendJson(res, 404, { error: 'User not found' });
      if (isAdminEmail(target) || ['admin', 'owner'].includes(String(target.role || '').toLowerCase())) {
        return sendJson(res, 400, { error: 'Admin and Owner accounts always retain full ARS access.' });
      }
      const nextRules = normalizeArsRules(arsRules);
      const targetClean = Object.assign({}, target, { full_access: 0 });
      if (body.reset === true || body.permissions === null) {
        if (!canPower && nextRules.individuals[target.id] && typeof nextRules.individuals[target.id].teamAccess === 'boolean') {
          return sendJson(res, 403, { error: 'Only full Admin or Owner can clear Team & Power delegation.' });
        }
        delete nextRules.individuals[target.id];
      } else {
        const diff = diffIndividualArsRules(targetClean, body.permissions, nextRules);
        const prevTeamAccess = nextRules.individuals[target.id] && nextRules.individuals[target.id].teamAccess;
        if (!canPower && typeof diff.teamAccess === 'boolean' && diff.teamAccess !== prevTeamAccess) {
          return sendJson(res, 403, { error: 'Only full Admin or Owner can change Team & Power delegation.' });
        }
        if (Object.keys(diff).length) nextRules.individuals[target.id] = diff;
        else delete nextRules.individuals[target.id];
      }
      const savedRules = saveArsRules(db, nextRules);
      const resolvedAfter = resolveArsPermissions(targetClean, savedRules);
      const nextFullAccess = resolvedAfter.effective.allProposals ? 1 : 0;
      if (Number(target.full_access || 0) !== nextFullAccess) {
        target.full_access = nextFullAccess;
        target.updated_at = nowISO();
      }
      if (resolvedAfter.effective.login === false) {
        revokeUserSessions(db, target.id);
      }
      logActivity(db, req, user, 'ars.individual_updated', 'user', target.id, target.name,
        body.reset ? 'Reset to inherited' : JSON.stringify(savedRules.individuals[target.id] || {}));
      touchSyncState(db, 'team');
      saveDb(db);
      const outMember = (target.id === user.id)
        ? selfMemberPayload(target, undefined, { arsRules: savedRules })
        : memberPayload(target, undefined, { contact: true, signin: true, arsRules: savedRules });
      return sendJson(res, 200, { ok: true, member: outMember, rules: savedRules });
    }

    if (parts[0] === 'team' && parts[1] === 'role-auth-status' && method === 'GET') {
      if (!canManageTeam(user)) return sendJson(res, 403, { error: 'Only admin or owner can view role lock status.' });
      return sendJson(res, 200, getRoleAuthStatus(db, user));
    }

    if (parts[0] === 'team' && parts[1] === 'role-auth-password' && method === 'GET') {
      if (!isAdminEmail(user)) return sendJson(res, 403, { error: 'Only system Admin can view the role guard password.' });
      if (db.role_elevate_pw_admin_view) {
        return sendJson(res, 200, { ok: true, password: String(db.role_elevate_pw_admin_view), source: 'settings' }, { 'Cache-Control': 'no-store' });
      }
      if (process.env.ROLE_ELEVATE_PASSWORD) {
        return sendJson(res, 200, { ok: true, password: String(process.env.ROLE_ELEVATE_PASSWORD), source: 'env' }, { 'Cache-Control': 'no-store' });
      }
      return sendJson(res, 200, {
        ok: true,
        password: null,
        source: 'default-hash',
        message: 'Initial default guard password is active (hashed). Run setRoleGuardPassword("newPassword") to store a retrievable password.'
      }, { 'Cache-Control': 'no-store' });
    }

    if (parts[0] === 'team' && parts[1] === 'role-auth-password' && method === 'POST') {
      if (!canManageTeam(user)) return sendJson(res, 403, { error: 'Only admin or owner can change the role authorization password.' });
      const body = await readBody(req);
      const status = getRoleAuthStatus(db, user);
      if (status.locked) {
        const mins = Math.max(1, Math.ceil(status.retryAfter / 60));
        return sendJson(res, 423, {
          error: 'Too many failed password attempts. Assigning Owner/Admin is locked for ' + mins + ' minute(s).',
          code: 'ROLE_AUTH_LOCKED',
          locked: true,
          attemptsRemaining: 0,
          retryAfter: status.retryAfter
        });
      }
      const hasCurrent = typeof body.currentPassword === 'string' && body.currentPassword.length > 0;
      if (!isAdminEmail(user) || hasCurrent) {
        const auth = verifyRoleElevatePassword(db, req, user, body.currentPassword);
        if (!auth.ok) return sendJson(res, auth.status, auth.body);
      }
      const nextPw = typeof body.newPassword === 'string' ? body.newPassword : '';
      if (nextPw.trim().length < 6 || nextPw.length > 128) {
        return sendJson(res, 400, { error: 'New role password must be 6–128 characters.' });
      }
      db.role_elevate_pw_hash = hashPassword(nextPw);
      db.role_elevate_pw_admin_view = nextPw;
      if (db.role_auth_throttles) delete db.role_auth_throttles[String(user.id || 'anon')];
      logActivity(db, req, user, 'role.auth_password_changed', 'user', user.id, user.name,
        'Role authorization password changed');
      saveDb(db);
      return sendJson(res, 200, { ok: true, message: 'Role guard password updated.' });
    }

    if (parts[0] === 'team' && parts[1] === 'role' && method === 'POST') {
      /* Admin or owner can change roles. */
      if (!canManageTeam(user)) return sendJson(res, 403, { error: 'Only admin or owner can change roles.' });

      const body = await readBody(req);
      const targetId = String(body.userId || '');
      const wanted = String(body.role || '').trim().toLowerCase();
      const rawTitle = (body.roleCustom != null && body.roleCustom !== '')
        ? String(body.roleCustom)
        : (body.title != null && body.title !== '') ? String(body.title) : null;

      const target = (db.users || []).find((u) => u.id === targetId);
      if (!target) return sendJson(res, 404, { error: 'User not found' });

      /* System Admin account cannot be demoted, but Admin may update or clear their
         own display title (`roleCustom`). */
      if (isAdminEmail(target)) {
        if (wanted !== 'admin' || target.id !== user.id) {
          return sendJson(res, 403, { error: 'Admin role is permanent and cannot be changed.' });
        }
        const adminTitle = rawTitle ? rawTitle.trim().slice(0, 60) : null;
        target.role = 'admin';
        target.role_custom = adminTitle;
        target.full_access = 1;
        target.updated_at = nowISO();
        logActivity(db, req, user, 'member.role_changed', 'user', target.id, target.name,
          adminTitle ? 'Display title set to ' + adminTitle : 'Display title cleared');
        touchSyncState(db, 'team');
        saveDb(db);
        return sendJson(res, 200, { member: selfMemberPayload(target, undefined, { arsRules }) });
      }

      if (String(target.role || '').toLowerCase() === 'admin' && permissionRole(user) !== 'admin') {
        return sendJson(res, 403, { error: 'Only an Admin can change another Admin account.' });
      }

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
          if (t.error) return sendJson(res, 400, { error: t.error });
          newRole = 'custom'; roleCustom = t.roleCustom;
        }
      } else if (rawTitle) {
        newRole = ['admin','owner','manager','sales','production','site_engineer','viewer'].includes(wKey) ? wKey : 'sales';
        roleCustom = rawTitle.trim().slice(0, 60);
      }

      const customKey = (roleCustom || rawTitle || '').trim().toLowerCase().replace(/\s+/g, '_');
      if (newRole === 'owner' || newRole === 'admin' || customKey === 'owner' || customKey === 'admin') {
        const auth = verifyRoleElevatePassword(db, req, user, body.confirmPassword);
        if (!auth.ok) return sendJson(res, auth.status, auth.body);
      }

      target.role = newRole;
      target.role_custom = roleCustom;
      target.full_access = (newRole === 'admin' || newRole === 'owner') ? 1 : 0;
      target.updated_at = nowISO();
      let latestRules = arsRules;
      if (latestRules && latestRules.individuals && latestRules.individuals[target.id] && typeof latestRules.individuals[target.id].allProposals === 'boolean') {
        const cleanedRules = normalizeArsRules(latestRules);
        delete cleanedRules.individuals[target.id].allProposals;
        if (!Object.keys(cleanedRules.individuals[target.id]).length) delete cleanedRules.individuals[target.id];
        latestRules = saveArsRules(db, cleanedRules);
      }
      logActivity(db, req, user, 'member.role_changed', 'user', target.id, target.name, 'Role changed to ' + roleDisplay(target));
      touchSyncState(db, 'team');
      saveDb(db);

      const outMember = (target.id === user.id)
        ? selfMemberPayload(target, undefined, { arsRules: latestRules })
        : memberPayload(target, undefined, { signin: true, arsRules: latestRules });
      return sendJson(res, 200, { member: outMember });
    }

    /* Department assignment — parity with the Worker. An organisation label,
       never a permission; only admin or owner may change it. */
    if (parts[0] === 'team' && parts[1] === 'department' && method === 'POST') {
      if (!canManageTeam(user, arsRules)) return sendJson(res, 403, { error: 'Only admin or owner can change departments.' });
      const body = await readBody(req);
      const target = (db.users || []).find((u) => u.id === String(body.userId || ''));
      if (!target) return sendJson(res, 404, { error: 'User not found' });
      target.department = departmentValue(body.department);
      target.updated_at = nowISO();
      logActivity(db, req, user, 'member.department_changed', 'user', target.id, target.name,
        target.department ? 'Department set to ' + target.department : 'Department cleared');
      touchSyncState(db, 'team');
      saveDb(db);
      const latestRules = loadArsRules(db);
      const outMember = (target.id === user.id)
        ? selfMemberPayload(target, undefined, { arsRules: latestRules })
        : memberPayload(target, undefined, { signin: true, arsRules: latestRules });
      return sendJson(res, 200, { member: outMember });
    }

    /* Toggle full_access for a team member — admin/owner/delegated team manager. */
    if (parts[0] === 'team' && parts[1] === 'access' && method === 'POST') {
      if (!canManageTeam(user, arsRules)) {
        return sendJson(res, 403, { error: 'Only admin or owner can change access levels.' });
      }
      const body = await readBody(req);
      const targetId = String(body.userId || '');
      const target = (db.users || []).find((u) => u.id === targetId);
      if (!target) return sendJson(res, 404, { error: 'User not found' });
      if (isAdminEmail(target)) {
        return sendJson(res, 400, { error: 'Admin always has full access.' });
      }
      if (!body.fullAccess && ['admin', 'owner'].includes(String(target.role || '').toLowerCase())) {
        return sendJson(res, 400, { error: 'Admin and Owner always have full access.' });
      }
      const newVal = body.fullAccess ? 1 : 0;
      target.full_access = newVal;
      target.updated_at = nowISO();
      const nextRules = normalizeArsRules(arsRules);
      const targetClean = Object.assign({}, target, { full_access: 0 });
      const inheritedAll = resolveArsPermissions(targetClean, nextRules).inherited.allProposals;
      if ((newVal === 1) !== inheritedAll) {
        nextRules.individuals[target.id] = Object.assign({}, nextRules.individuals[target.id] || {}, { allProposals: newVal === 1 });
      } else if (nextRules.individuals[target.id]) {
        delete nextRules.individuals[target.id].allProposals;
        if (!Object.keys(nextRules.individuals[target.id]).length) delete nextRules.individuals[target.id];
      }
      const savedRules = saveArsRules(db, nextRules);
      logActivity(db, req, user, newVal ? 'access.granted' : 'access.revoked',
        'user', target.id, target.name, newVal ? 'Full access granted' : 'Full access revoked');
      touchSyncState(db, 'team');
      saveDb(db);
      const outMember = (target.id === user.id)
        ? selfMemberPayload(target, undefined, { arsRules: savedRules })
        : memberPayload(target, undefined, { signin: true, arsRules: savedRules });
      return sendJson(res, 200, { member: outMember, fullAccess: newVal === 1 });
    }

    /* Soft-disable / re-enable a member without losing their proposals/audit history. */
    if (parts[0] === 'team' && parts[1] === 'disable' && method === 'POST') {
      if (!canManageTeam(user, arsRules)) return sendJson(res, 403, { error: 'Only admin or owner can disable accounts.' });
      const body = await readBody(req);
      const targetId = String(body.userId || '');
      const disabled = body.disabled === true ? 1 : 0;
      const target = (db.users || []).find((u) => u.id === targetId);
      if (!target) return sendJson(res, 404, { error: 'User not found' });
      if (target.id === user.id) return sendJson(res, 400, { error: 'You cannot disable your own account.' });
      if (isAdminEmail(target)) return sendJson(res, 403, { error: 'The system Admin account cannot be disabled.' });
      if (String(target.role || '').toLowerCase() === 'admin' && permissionRole(user) !== 'admin') {
        return sendJson(res, 403, { error: 'Only an Admin can disable another Admin account.' });
      }
      if (!canPower && roleRank(permissionRole(target)) >= roleRank('owner')) {
        return sendJson(res, 403, { error: 'Only full Admin or Owner can disable an Owner account.' });
      }
      target.disabled = disabled;
      target.updated_at = nowISO();
      if (disabled === 1) revokeUserSessions(db, target.id);
      logActivity(db, req, user, disabled ? 'member.disabled' : 'member.enabled', 'user', target.id, target.name, disabled ? 'Account disabled' : 'Account re-enabled');
      touchSyncState(db, 'team');
      saveDb(db);
      return sendJson(res, 200, {
        ok: true,
        disabled: disabled === 1,
        member: memberPayload(target, undefined, { contact: true, signin: true, arsRules })
      });
    }

    /* ---- Access & Mail Opt-out Requests (/api/access-requests) ---- */
    if (parts[0] === 'access-requests' && parts.length === 1 && method === 'GET') {
      db.access_requests = db.access_requests || [];
      const canReview = canManageTeam(user, arsRules);
      const metaMap = new Map([...ARS_PERMISSIONS_META, ...ARS_EXTRA_META, ...(arsRules.customControls || [])].map((m) => [m.key, m.label]));
      const filtered = (canReview
        ? db.access_requests.slice()
        : db.access_requests.filter((r) => r && r.user_id === user.id))
        .sort((a, b) => {
          const ap = a.status === 'pending' ? 0 : 1;
          const bp = b.status === 'pending' ? 0 : 1;
          if (ap !== bp) return ap - bp;
          return String(b.created_at || '').localeCompare(String(a.created_at || ''));
        })
        .slice(0, canReview ? 200 : 100);
      const items = filtered.map((r) => {
        const u = (db.users || []).find((x) => x.id === r.user_id) || {};
        return {
          id: r.id,
          userId: r.user_id,
          userName: u.name || '',
          userEmail: canReview || r.user_id === user.id ? (u.email || '') : '',
          userDept: u.department || '',
          userRole: u.role || '',
          userRoleCustom: u.role_custom || null,
          hasPhoto: Boolean(u.photo),
          photoAt: Number(u.photo_at || 0),
          avatarUrl: u.photo ? ('/api/avatar/' + encodeURIComponent(r.user_id) + '?v=' + (Number(u.photo_at) || 1)) : '',
          userMailOff: Number(u.mail_off || 0) === 1,
          kind: r.kind || 'access',
          permKey: r.perm_key || '',
          permLabel: r.kind === 'mail' ? 'Work Email Notifications' : (metaMap.get(r.perm_key) || r.perm_key || 'Access'),
          reason: r.reason || '',
          status: r.status || 'pending',
          decidedBy: r.decided_by || '',
          decidedAt: r.decided_at || '',
          note: r.note || '',
          createdAt: r.created_at
        };
      });
      const pendingCount = items.filter((it) => it.status === 'pending').length;
      return sendJson(res, 200, { requests: items, pendingCount, mailOff: Number(user.mail_off || 0) === 1 });
    }

    if (parts[0] === 'access-requests' && parts.length === 1 && method === 'POST') {
      db.access_requests = db.access_requests || [];
      const body = await readBody(req);
      const permKey = String(body.permKey || body.key || '').trim();
      const reason = String(body.reason || '').trim().slice(0, 500);
      const validKeys = new Set([...ARS_PERMISSION_KEYS, ...(arsRules.customControls || []).map((c) => c.key)]);
      if (!permKey || !validKeys.has(permKey)) {
        return sendJson(res, 400, { error: 'Choose a valid permission to request.' });
      }
      const resolved = resolveArsPermissions(user, arsRules);
      if (resolved.effective[permKey] === true) {
        return sendJson(res, 400, { error: 'You already have that permission enabled.' });
      }
      if (db.access_requests.some((r) => r && r.user_id === user.id && r.kind === 'access' && r.perm_key === permKey && r.status === 'pending')) {
        return sendJson(res, 409, { error: 'You already have a pending request for that permission.' });
      }
      const reqId = uid('req');
      const stamp = nowISO();
      db.access_requests.unshift({
        id: reqId, user_id: user.id, kind: 'access', perm_key: permKey, reason,
        status: 'pending', decided_by: '', decided_at: '', note: '', created_at: stamp
      });
      logActivity(db, req, user, 'access_request.created', 'access_request', reqId, permKey, reason || 'Requested permission');
      db.notifications = db.notifications || [];
      (db.users || []).forEach((a) => {
        if (!a || a.id === user.id) return;
        if (['admin', 'owner'].includes(String(a.role || '').toLowerCase()) || Number(a.is_admin || 0) === 1) {
          db.notifications.push({
            id: uid('not'), owner_id: a.id, kind: 'access_request',
            title: (user.name || 'Member') + ' requested ' + permKey,
            body: reason || 'Open Users & roles → Access Requests to review.',
            read_at: null, created_at: stamp
          });
        }
      });
      touchSyncState(db, 'team');
      saveDb(db);
      return sendJson(res, 201, { ok: true, request: { id: reqId, userId: user.id, kind: 'access', permKey, reason, status: 'pending', createdAt: stamp } });
    }

    if (parts[0] === 'access-requests' && parts[1] && parts[2] === 'decide' && method === 'POST') {
      if (!canManageTeam(user, arsRules)) return sendJson(res, 403, { error: 'Only admin or owner can decide access requests.' });
      db.access_requests = db.access_requests || [];
      const reqId = decodeURIComponent(parts[1]);
      const reqRow = db.access_requests.find((r) => r && r.id === reqId);
      if (!reqRow) return sendJson(res, 404, { error: 'Access request not found.' });
      const body = await readBody(req);
      const decision = String(body.decision || '').trim().toLowerCase();
      if (!['approved', 'denied'].includes(decision)) return sendJson(res, 400, { error: 'Decision must be approved or denied.' });
      const note = String(body.note || '').trim().slice(0, 400);
      const targetUser = (db.users || []).find((u) => u.id === reqRow.user_id);
      if (!targetUser) return sendJson(res, 404, { error: 'Requester account no longer exists.' });
      const decidedAt = nowISO();
      let updatedRules = arsRules;
      if (reqRow.kind === 'mail') {
        if (decision === 'denied' || body.turnMailOn === true) {
          targetUser.mail_off = 0;
          targetUser.updated_at = decidedAt;
        }
      } else if (decision === 'approved') {
        const cleanRules = normalizeArsRules(arsRules);
        const permKey = String(reqRow.perm_key || '').trim();
        if (permKey) {
          cleanRules.individuals[targetUser.id] = Object.assign({}, cleanRules.individuals[targetUser.id] || {}, { [permKey]: true });
          updatedRules = saveArsRules(db, cleanRules);
          if (permKey === 'allProposals') {
            targetUser.full_access = 1;
            targetUser.updated_at = decidedAt;
          }
        }
      }
      reqRow.status = decision;
      reqRow.decided_by = user.id;
      reqRow.decided_at = decidedAt;
      reqRow.note = note;
      const metaMap = new Map([...ARS_PERMISSIONS_META, ...ARS_EXTRA_META, ...(updatedRules.customControls || [])].map((m) => [m.key, m.label]));
      const permLabel = reqRow.kind === 'mail' ? 'Work Email Notifications' : (metaMap.get(reqRow.perm_key) || reqRow.perm_key || 'Access');
      logActivity(db, req, user, 'access_request.' + decision, 'access_request', reqRow.id, targetUser.name, permLabel + (note ? ' — ' + note : ''));
      db.notifications = db.notifications || [];
      db.notifications.push({
        id: uid('not'), owner_id: targetUser.id, kind: 'access_request_' + decision,
        title: permLabel + ' ' + (decision === 'approved' ? 'approved' : 'declined'),
        body: note || (decision === 'approved' ? 'Your permission has been updated.' : 'Contact your administrator for details.'),
        read_at: null, created_at: decidedAt
      });
      touchSyncState(db, 'team');
      saveDb(db);
      if (reqRow.kind !== 'mail') {
        const mailOrigin = String(req.headers.origin || (url.protocol + '//' + (req.headers.host || 'localhost')));
        setImmediate(() => { sendAccessDecisionEmail(targetUser.email, targetUser.name, permLabel, decision, note, mailOrigin, targetUser.mail_off).catch(() => {}); });
      }
      return sendJson(res, 200, { ok: true, id: reqRow.id, status: decision, rules: updatedRules });
    }

    /* ---- Sales CRM, Multi-Channel Leads, Digital Marketing Campaigns & Automations ---- */
    if (parts[0] === 'crm') {
      ensureCrmStore(db);
      /* The Worker's rule: a lead I created or one assigned to me. (inScope takes
         the row; it was handed the owner id and so never matched.) */
      const visibleLead = (r) => r && (inScope(scope, r) || String(r.assigned_to || '') === String(user.id || ''));
      const canManageCrm = canAdmin || requireRole(user, 'manager');

      if (parts[1] === 'bootstrap' && parts.length === 2 && method === 'GET') {
        const leads = db.crm_leads
          .filter(visibleLead)
          .slice()
          .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
          .map(publicCrmLead);
        const campaigns = db.crm_campaigns
          .slice()
          .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
          .map(publicCrmCampaign);
        const automations = db.crm_automations.map(publicCrmAutomation);
        const members = (db.users || [])
          .filter((m) => m && !m.disabled)
          .map((m) => ({
            id: m.id,
            name: m.name || m.email || 'Member',
            email: m.email || '',
            role: m.role || 'sales',
            department: m.department || ''
          }));
        saveDb(db);
        return sendJson(res, 200, {
          ok: true,
          canManageCrm: !!canManageCrm,
          leads,
          campaigns,
          automations,
          targets: db.crm_meta.targets,
          intakeKey: canAdmin ? String(db.crm_meta.intakeKey || '') : '',
          channelConfigs: publicLocalCrmChannelConfigs(db.crm_meta.channelConfigs, canAdmin),
          members
        });
      }

      if (parts[1] === 'connections' && parts.length === 2 && method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          canManage: !!canAdmin,
          intakeKey: canAdmin ? String(db.crm_meta.intakeKey || '') : '',
          channelConfigs: publicLocalCrmChannelConfigs(db.crm_meta.channelConfigs, canAdmin)
        });
      }

      if (parts[1] === 'connections' && parts.length === 2 && method === 'PUT') {
        if (!canAdmin) return sendJson(res, 403, { error: 'Only Admin or Owner can update CRM API connection credentials.' });
        const body = await readBody(req);
        const cfg = db.crm_meta.channelConfigs;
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
          return sendJson(res, 400, { error: 'Unknown provider key' });
        }
        touchSyncState(db, 'crm');
        saveDb(db);
        return sendJson(res, 200, {
          ok: true,
          canManage: true,
          intakeKey: String(db.crm_meta.intakeKey || ''),
          channelConfigs: publicLocalCrmChannelConfigs(cfg, canAdmin)
        });
      }

      if (parts[1] === 'sync' && parts[2] === 'indiamart' && parts.length === 3 && method === 'POST') {
        if (!canWrite && !canAdmin) return sendJson(res, 403, { error: 'Insufficient access' });
        const cfg = db.crm_meta.channelConfigs;
        const crmKey = String((cfg.indiamart && cfg.indiamart.crmKey) || '').trim();
        if (!crmKey) {
          return sendJson(res, 400, { error: 'Configure your IndiaMART glusr_crm_key in Channels & Webhooks first.' });
        }
        const imUrl = 'https://mapi.indiamart.com/wservce/crm/crmListing/v2/?glusr_crm_key=' + encodeURIComponent(crmKey);
        try {
          const imRes = await fetch(imUrl, { headers: { Accept: 'application/json' } });
          const imData = await imRes.json().catch(() => null);
          if (!imRes.ok || !imData || (imData.STATUS && String(imData.STATUS).toUpperCase() === 'FAILURE')) {
            const errMsg = (imData && (imData.MESSAGE || imData.Error_Message)) || ('IndiaMART API HTTP ' + imRes.status);
            cfg.indiamart.lastError = String(errMsg).slice(0, 200);
            saveDb(db);
            return sendJson(res, 502, { error: errMsg });
          }
          const rows = Array.isArray(imData.RESPONSE) ? imData.RESPONSE : (Array.isArray(imData) ? imData : []);
          let synced = 0;
          let skippedDuplicates = 0;
          for (const item of rows.slice(0, 100)) {
            const qid = String(item.UNIQUE_QUERY_ID || item.QUERY_ID || '').trim();
            const sName = String(item.SENDER_NAME || '').trim();
            const sPhone = String(item.SENDER_MOBILE || item.SENDER_MOBILE_ALT || '').trim();
            if (!sName && !sPhone) continue;
            const ins = insertLocalInboundCrmLead(db, {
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
          saveDb(db);
          return sendJson(res, 200, { ok: true, synced, skippedDuplicates, channelConfigs: publicLocalCrmChannelConfigs(cfg, canAdmin) });
        } catch (err) {
          cfg.indiamart.lastError = String((err && err.message) || 'Network error').slice(0, 200);
          saveDb(db);
          return sendJson(res, 502, { error: 'IndiaMART API connection error: ' + cfg.indiamart.lastError });
        }
      }

      if (parts[1] === 'whatsapp' && parts[2] === 'send' && parts.length === 3 && method === 'POST') {
        if (!canWrite && !canAdmin) return sendJson(res, 403, { error: 'Insufficient access' });
        const body = await readBody(req);
        const leadId = String(body.leadId || '').trim();
        const messageText = String(body.message || '').trim().slice(0, 1000);
        if (!leadId || !messageText) return sendJson(res, 400, { error: 'leadId and message are required' });
        const leadRow = db.crm_leads.find((l) => l.id === leadId && visibleLead(l));
        if (!leadRow) return sendJson(res, 404, { error: 'Enquiry not found' });
        const cfg = db.crm_meta.channelConfigs;
        const phoneId = String((cfg.whatsapp && cfg.whatsapp.phoneNumberId) || '').trim();
        const waToken = String((cfg.whatsapp && cfg.whatsapp.accessToken) || '').trim();
        if (!phoneId || !waToken) {
          return sendJson(res, 400, { error: 'Configure WhatsApp Cloud API Phone Number ID & Access Token in Channels & Webhooks first, or use the 1-click WhatsApp Web button.' });
        }
        const digits = String(leadRow.whatsapp || leadRow.phone || '').replace(/\D+/g, '');
        const toPhone = digits.length === 10 ? ('91' + digits) : digits;
        if (!toPhone) return sendJson(res, 400, { error: 'Enquiry does not have a valid phone/WhatsApp number.' });
        const waRes = await fetch('https://graph.facebook.com/v20.0/' + encodeURIComponent(phoneId) + '/messages', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + waToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({ messaging_product: 'whatsapp', to: toPhone, type: 'text', text: { body: messageText } })
        });
        const waData = await waRes.json().catch(() => ({}));
        if (!waRes.ok) {
          return sendJson(res, 502, { error: (waData && waData.error && waData.error.message) || ('WhatsApp Cloud API HTTP ' + waRes.status) });
        }
        const stamp = nowISO();
        leadRow.timeline = Array.isArray(leadRow.timeline) ? leadRow.timeline : [];
        leadRow.timeline.unshift({ id: uid('tl'), type: 'whatsapp', text: 'Sent via WhatsApp Cloud API: ' + messageText, byName: user.name || user.email || 'Team', createdAt: stamp });
        leadRow.updated_at = stamp;
        touchSyncState(db, 'crm');
        saveDb(db);
        return sendJson(res, 200, { ok: true, messageId: (waData.messages && waData.messages[0] && waData.messages[0].id) || 'sent' });
      }

      if (parts[1] === 'leads' && parts.length === 2 && method === 'GET') {
        const leads = db.crm_leads
          .filter(visibleLead)
          .slice()
          .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
          .map(publicCrmLead);
        return sendJson(res, 200, { leads });
      }

      if (parts[1] === 'leads' && parts.length === 2 && method === 'POST') {
        if (!canWrite && !canAdmin) return sendJson(res, 403, { error: 'Your role cannot create CRM enquiries.' });
        const body = await readBody(req);
        const name = String(body.name || '').trim().slice(0, 140);
        const company = String(body.company || '').trim().slice(0, 140);
        if (!name && !company) return sendJson(res, 400, { error: 'Enquiry contact name or customer name is required.' });
        /* The same mobile number twice is nearly always the same customer twice.
           Every lead is checked, not only the ones this user can see; of a lead
           the caller may not open, the answer gives the code, the stage and who
           holds it. Same rule and same answer as the Cloudflare Worker. */
        const numberKeys = Array.from(new Set([body.phone, body.whatsapp].map(normalizeIndianMobile10).filter(Boolean)));
        const sameNumber = numberKeys.length
          ? db.crm_leads
            .filter((r) => r && (numberKeys.includes(normalizeIndianMobile10(r.phone)) || numberKeys.includes(normalizeIndianMobile10(r.whatsapp))))
            .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
          : [];
        const sameNumberLead = sameNumber.find((r) => r.stage !== 'Won' && r.stage !== 'Lost') || sameNumber[0] || null;
        if (sameNumberLead && body.allowDuplicate !== true) {
          const mayOpen = visibleLead(sameNumberLead);
          return sendJson(res, 409, {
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
          });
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
          const uRow = (db.users || []).find((u) => u.id === assignedTo);
          assignedName = (uRow && uRow.name) || user.name || '';
        }
        const leadCode = nextLocalCrmLeadCode(db);
        const initNote = String(body.note || '').trim().slice(0, 500);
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
          survey: body.survey && typeof body.survey === 'object' ? body.survey : {},
          tags: Array.isArray(body.tags) ? body.tags.slice(0, 12) : [],
          timeline: [{
            id: uid('tl'),
            type: 'created',
            text: 'Enquiry created via ' + (body.source || 'Website') + (initNote ? ' — ' + initNote : ''),
            byName: user.name || user.email || 'Team',
            createdAt: stamp
          }],
          created_by_name: user.name || user.email || '',
          created_at: stamp,
          updated_at: stamp
        };
        if (sameNumberLead) {
          row.timeline.unshift({
            id: uid('tl'),
            type: 'note',
            text: 'Saved as a separate enquiry: ' + (sameNumberLead.lead_code || 'another enquiry') + ' has the same mobile number',
            byName: user.name || user.email || 'Team',
            createdAt: stamp
          });
        }
        row = applyLocalCrmAutomations(db, row, 'lead.created');
        db.crm_leads.unshift(row);
        logActivity(db, req, user, 'crm.lead_created', 'crm_lead', row.id, row.name, row.lead_code + ' · ' + row.source);
        touchSyncState(db, 'crm');
        saveDb(db);
        return sendJson(res, 201, { ok: true, lead: publicCrmLead(row) });
      }

      if (parts[1] === 'leads' && parts[2] === 'import' && parts.length === 3 && method === 'POST') {
        if (!canWrite && !canAdmin) return sendJson(res, 403, { error: 'Your role cannot import CRM enquiries.' });
        const body = await readBody(req);
        const items = Array.isArray(body.leads) ? body.leads.slice(0, 200) : [];
        if (!items.length) return sendJson(res, 400, { error: 'Provide at least one enquiry row to import.' });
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
            const existingDup = db.crm_leads.find((r) => r && r.stage !== 'Lost' && (
              normalizeIndianMobile10(r.phone) === mobile10 || normalizeIndianMobile10(r.whatsapp) === mobile10
            ));
            if (existingDup) { skippedDuplicates += 1; continue; }
            seenBatchPhones.add(mobile10);
          }
          const kw = Math.max(0, Number(item.capacityKw || item.kwp) || 0);
          const bill = Math.max(0, Number(item.monthlyBill || item.bill) || 0);
          const val = Math.max(0, Number(item.estimatedValue || item.value) || estimateSolarDealValue(kw, bill));
          const leadCode = nextLocalCrmLeadCode(db);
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
            tags: [],
            timeline: [{ id: uid('tl'), type: 'import', text: 'Imported via CSV batch', byName: user.name || 'Team', createdAt: stamp }],
            created_by_name: user.name || '',
            created_at: stamp,
            updated_at: stamp
          };
          row = applyLocalCrmAutomations(db, row, 'lead.created');
          db.crm_leads.unshift(row);
          created.push(publicCrmLead(row));
        }
        touchSyncState(db, 'crm');
        saveDb(db);
        return sendJson(res, 201, { ok: true, imported: created.length, skippedDuplicates, leads: created });
      }

      if (parts[1] === 'leads' && parts[2] && parts.length === 3 && (method === 'PUT' || method === 'DELETE')) {
        const leadId = decodeURIComponent(parts[2]);
        const idx = db.crm_leads.findIndex((r) => r && r.id === leadId && visibleLead(r));
        if (idx < 0) return sendJson(res, 404, { error: 'Enquiry not found' });
        const existing = db.crm_leads[idx];
        if (method === 'DELETE') {
          if (!canAdmin && !inScope(user.id, existing.owner_id)) {
            return sendJson(res, 403, { error: 'Only admins or the enquiry creator can delete enquiries.' });
          }
          db.crm_leads.splice(idx, 1);
          touchSyncState(db, 'crm');
          saveDb(db);
          return sendJson(res, 200, { ok: true, id: leadId });
        }
        if (!canWrite && !canAdmin) return sendJson(res, 403, { error: 'Your role cannot edit CRM enquiries.' });
        const body = await readBody(req);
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
          const uRow = (db.users || []).find((u) => u.id === assignedTo);
          assignedName = (uRow && uRow.name) || '';
        }
        const tl = Array.isArray(existing.timeline) ? existing.timeline.slice() : [];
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
        let updated = {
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
          survey: body.survey && typeof body.survey === 'object' ? { ...(existing.survey || {}), ...body.survey } : (existing.survey || {}),
          tags: Array.isArray(body.tags) ? body.tags.slice(0, 12) : (existing.tags || []),
          timeline: tl.slice(0, 120),
          updated_at: stamp
        };
        if (nextStage !== prevStage) {
          updated = applyLocalCrmAutomations(db, updated, 'lead.stage_changed');
        }
        db.crm_leads[idx] = updated;
        touchSyncState(db, 'crm');
        saveDb(db);
        return sendJson(res, 200, { ok: true, lead: publicCrmLead(updated) });
      }

      if (parts[1] === 'campaigns' && parts.length === 2 && method === 'POST') {
        if (!canWrite && !canAdmin) return sendJson(res, 403, { error: 'Your role cannot create campaigns.' });
        const body = await readBody(req);
        const name = String(body.name || '').trim().slice(0, 140);
        if (!name) return sendJson(res, 400, { error: 'Campaign name is required.' });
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
        db.crm_campaigns.unshift(row);
        touchSyncState(db, 'crm');
        saveDb(db);
        return sendJson(res, 201, { ok: true, campaign: publicCrmCampaign(row) });
      }

      if (parts[1] === 'campaigns' && parts[2] && parts.length === 3 && (method === 'PUT' || method === 'DELETE')) {
        if (!canWrite && !canAdmin) return sendJson(res, 403, { error: 'Your role cannot modify campaigns.' });
        const campId = decodeURIComponent(parts[2]);
        const idx = db.crm_campaigns.findIndex((c) => c && c.id === campId);
        if (idx < 0) return sendJson(res, 404, { error: 'Campaign not found' });
        const existing = db.crm_campaigns[idx];
        if (method === 'DELETE') {
          if (!canManageCrm && existing.owner_id !== user.id) {
            return sendJson(res, 403, { error: 'Only managers, admins, or the campaign creator can delete campaigns.' });
          }
          db.crm_campaigns.splice(idx, 1);
          touchSyncState(db, 'crm');
          saveDb(db);
          return sendJson(res, 200, { ok: true, id: campId });
        }
        const body = await readBody(req);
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
          updated_at: nowISO()
        };
        db.crm_campaigns[idx] = updated;
        touchSyncState(db, 'crm');
        saveDb(db);
        return sendJson(res, 200, { ok: true, campaign: publicCrmCampaign(updated) });
      }

      if (parts[1] === 'automations' && parts.length === 2 && method === 'POST') {
        if (!canManageCrm) return sendJson(res, 403, { error: 'Only managers, admins, or owners can create workspace automation rules.' });
        const body = await readBody(req);
        const name = String(body.name || '').trim().slice(0, 140);
        if (!name) return sendJson(res, 400, { error: 'Automation rule name is required.' });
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
          action_owner_id: String(body.actionOwnerId || '').trim().slice(0, 80),
          action_owner_name: String(body.actionOwnerName || '').trim().slice(0, 120),
          enabled: body.enabled === false ? 0 : 1,
          runs_count: 0,
          last_run_at: '',
          created_at: stamp,
          updated_at: stamp
        };
        db.crm_automations.push(row);
        touchSyncState(db, 'crm');
        saveDb(db);
        return sendJson(res, 201, { ok: true, automation: publicCrmAutomation(row) });
      }

      if (parts[1] === 'automations' && parts[2] && parts.length === 3 && (method === 'PUT' || method === 'DELETE')) {
        if (!canManageCrm) return sendJson(res, 403, { error: 'Only managers, admins, or owners can modify workspace automation rules.' });
        const autoId = decodeURIComponent(parts[2]);
        const idx = db.crm_automations.findIndex((a) => a && a.id === autoId);
        if (idx < 0) return sendJson(res, 404, { error: 'Automation rule not found' });
        if (method === 'DELETE') {
          db.crm_automations.splice(idx, 1);
          touchSyncState(db, 'crm');
          saveDb(db);
          return sendJson(res, 200, { ok: true, id: autoId });
        }
        const existing = db.crm_automations[idx];
        const body = await readBody(req);
        const updated = {
          ...existing,
          name: body.name !== undefined ? (String(body.name || '').trim().slice(0, 140) || existing.name) : existing.name,
          trigger_event: body.triggerEvent !== undefined ? String(body.triggerEvent || '').trim().slice(0, 40) : existing.trigger_event,
          condition_source: body.conditionSource !== undefined ? String(body.conditionSource || 'All').trim().slice(0, 100) : existing.condition_source,
          condition_category: body.conditionCategory !== undefined ? String(body.conditionCategory || 'All').trim().slice(0, 50) : existing.condition_category,
          min_bill: body.minBill !== undefined ? Math.max(0, Number(body.minBill) || 0) : existing.min_bill,
          action_type: body.actionType !== undefined ? String(body.actionType || '').trim().slice(0, 40) : existing.action_type,
          action_value: body.actionValue !== undefined ? String(body.actionValue || '').trim().slice(0, 240) : existing.action_value,
          action_owner_id: body.actionOwnerId !== undefined ? String(body.actionOwnerId || '').trim().slice(0, 80) : existing.action_owner_id,
          action_owner_name: body.actionOwnerName !== undefined ? String(body.actionOwnerName || '').trim().slice(0, 120) : existing.action_owner_name,
          enabled: body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled,
          updated_at: nowISO()
        };
        db.crm_automations[idx] = updated;
        touchSyncState(db, 'crm');
        saveDb(db);
        return sendJson(res, 200, { ok: true, automation: publicCrmAutomation(updated) });
      }

      if (parts[1] === 'targets' && parts.length === 2 && method === 'PUT') {
        if (!canManageCrm) return sendJson(res, 403, { error: 'Only managers, admins, or owners can update monthly sales targets.' });
        const body = await readBody(req);
        if (body.rotateIntakeKey && canAdmin) {
          db.crm_meta.intakeKey = 'ktm_in_' + uid('').replace(/[^a-zA-Z0-9]/g, '') + uid('').replace(/[^a-zA-Z0-9]/g, '');
          touchSyncState(db, 'crm');
          saveDb(db);
          return sendJson(res, 200, { ok: true, intakeKey: db.crm_meta.intakeKey });
        }
        const cur = db.crm_meta.targets || {};
        db.crm_meta.targets = {
          monthlyRevenueTarget: body.monthlyRevenueTarget !== undefined ? Math.max(0, Number(body.monthlyRevenueTarget) || 0) : (cur.monthlyRevenueTarget || 2500000),
          monthlyKwTarget: body.monthlyKwTarget !== undefined ? Math.max(0, Number(body.monthlyKwTarget) || 0) : (cur.monthlyKwTarget || 45),
          monthlyDealsTarget: body.monthlyDealsTarget !== undefined ? Math.max(0, Number(body.monthlyDealsTarget) || 0) : (cur.monthlyDealsTarget || 8),
          memberTargets: body.memberTargets && typeof body.memberTargets === 'object' ? body.memberTargets : (cur.memberTargets || {})
        };
        touchSyncState(db, 'crm');
        saveDb(db);
        return sendJson(res, 200, { ok: true, targets: db.crm_meta.targets });
      }
    }

    /* ---- KTM Branded Reports Hub & Google Drive "KTM Reports" Sync ---- */
    if (parts[0] === 'reports') {
      ensureReportsDriveStore(db);
      const canRepWrite = userPerms.quotationsWrite || userPerms.exportShare || requireRole(user, 'owner');
      const canRepAdmin = requireRole(user, 'owner') || canManageTeam(user, arsRules);

      if (parts[1] === 'drive' && parts.length === 2 && method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          folderId: db.reports_drive_config.folderId || DEFAULT_REPORTS_DRIVE_FOLDER_ID,
          folderUrl: db.reports_drive_config.folderUrl || DEFAULT_REPORTS_DRIVE_FOLDER_URL,
          reports: (db.workspace_report_files || []).slice(0, 100)
        });
      }

      if (parts[1] === 'drive' && parts[2] === 'config' && parts.length === 3 && method === 'PUT') {
        if (!canRepAdmin) return sendJson(res, 403, { error: 'Only admins or owners can change the Google Drive Reports folder.' });
        const body = await readBody(req);
        const raw = String(body.folderUrl || body.folderId || '').trim();
        const m = raw.match(/\/folders\/([A-Za-z0-9_-]{12,120})/) || raw.match(/[?&]id=([A-Za-z0-9_-]{12,120})/);
        const fid = (m && m[1]) || (/^[A-Za-z0-9_-]{12,120}$/.test(raw) ? raw : '');
        if (!fid) return sendJson(res, 400, { error: 'Enter a valid Google Drive folder link or folder ID.' });
        db.reports_drive_config = {
          folderId: fid,
          folderUrl: 'https://drive.google.com/drive/folders/' + fid + '?usp=sharing'
        };
        saveDb(db);
        return sendJson(res, 200, { ok: true, ...db.reports_drive_config });
      }

      if (parts[1] === 'drive' && parts[2] === 'save' && parts.length === 3 && method === 'POST') {
        if (!canRepWrite && !canRepAdmin) return sendJson(res, 403, { error: 'Your role cannot save reports to Google Drive.' });
        const body = await readBody(req);
        const rawContent = String(body.content || '');
        if (!rawContent) return sendJson(res, 400, { ok: false, error: 'Report content is empty.' });
        const format = String(body.format || 'HTML').toUpperCase() === 'CSV' ? 'CSV' : 'HTML';
        const ext = format === 'CSV' ? '.csv' : '.html';
        const reportType = String(body.reportType || 'executive').toLowerCase().replace(/[^a-z0-9_]+/g, '_');
        const periodLabel = String(body.periodLabel || 'Current').slice(0, 80);
        const isSnapshot = String(body.mode || '').toLowerCase() === 'snapshot';
        const reportKey = isSnapshot
          ? (reportType + '_' + format.toLowerCase() + '_' + Date.now())
          : String(body.reportKey || (reportType + '_' + periodLabel.toLowerCase().replace(/\s+/g, '-') + '_' + format.toLowerCase())).slice(0, 100);
        const title = String(body.title || 'KTM Solar Report').slice(0, 160);
        const safeBase = title.replace(/[^A-Za-z0-9_-]+/g, '_');
        const fileName = String(body.fileName || ('KTM_' + safeBase + '_' + periodLabel.replace(/[^A-Za-z0-9_-]+/g, '-') + ext));
        const repDir = path.join(DATA_DIR, 'drive-reports');
        fs.mkdirSync(repDir, { recursive: true });
        const existingIdx = !isSnapshot ? db.workspace_report_files.findIndex((r) => r && r.reportKey === reportKey) : -1;
        const stamp = nowISO();
        const id = existingIdx >= 0 ? db.workspace_report_files[existingIdx].id : uid('rep');
        const driveFileId = existingIdx >= 0 ? db.workspace_report_files[existingIdx].driveFileId : ('local_drv_' + id);
        fs.writeFileSync(path.join(repDir, id + ext), rawContent, 'utf8');
        const webViewLink = 'https://drive.google.com/file/d/' + driveFileId + '/view';
        const record = {
          id,
          reportKey,
          reportType,
          title,
          periodLabel,
          format,
          fileName,
          driveFileId,
          driveFolderId: db.reports_drive_config.folderId || DEFAULT_REPORTS_DRIVE_FOLDER_ID,
          webViewLink,
          sizeBytes: Buffer.byteLength(rawContent, 'utf8'),
          summary: body.summary && typeof body.summary === 'object' ? body.summary : {},
          createdBy: user.id,
          createdByName: user.name || user.email || 'Team',
          createdAt: existingIdx >= 0 ? db.workspace_report_files[existingIdx].createdAt : stamp,
          updatedAt: stamp
        };
        if (existingIdx >= 0) db.workspace_report_files[existingIdx] = record;
        else db.workspace_report_files.unshift(record);
        saveDb(db);
        return sendJson(res, existingIdx >= 0 ? 200 : 201, {
          ok: true,
          synced: true,
          action: existingIdx >= 0 ? 'updated' : 'created',
          fileId: driveFileId,
          fileName,
          folderId: record.driveFolderId,
          folderUrl: db.reports_drive_config.folderUrl || DEFAULT_REPORTS_DRIVE_FOLDER_URL,
          webViewLink,
          report: record
        });
      }

      if (parts[1] === 'drive' && parts[2] && parts.length === 3 && method === 'DELETE') {
        if (!canRepAdmin && !canRepWrite) return sendJson(res, 403, { error: 'Insufficient permission to remove archived report.' });
        const repId = decodeURIComponent(parts[2]);
        const idx = db.workspace_report_files.findIndex((r) => r && r.id === repId);
        if (idx < 0) return sendJson(res, 404, { error: 'Archived report not found' });
        db.workspace_report_files.splice(idx, 1);
        saveDb(db);
        return sendJson(res, 200, { ok: true, id: repId });
      }
    }

    /* ---- Finance, GST Billing, Payment Milestones & Vendor ITC ---- */
    if (parts[0] === 'finance') {
      ensureFinanceStore(db);
      const canFinWrite = userPerms.quotationsWrite || requireRole(user, 'owner');
      const canFinAdmin = requireRole(user, 'owner') || canManageTeam(user, arsRules);
      const visibleFin = (r) => inScope(scope, r);

      if (parts[1] === 'bootstrap' && parts.length === 2 && method === 'GET') {
        const invoices = db.fin_invoices.filter((r) => r && visibleFin(r)).map(publicFinInvoice);
        const payments = db.fin_payments.filter((r) => r && visibleFin(r)).map(publicFinPayment);
        const expenses = db.fin_expenses.filter((r) => r && visibleFin(r)).map(publicFinExpense);
        return sendJson(res, 200, {
          ok: true,
          canManage: !!canFinAdmin,
          profile: db.fin_meta.profile,
          invoices,
          payments,
          expenses
        });
      }

      if (parts[1] === 'profile' && parts.length === 2 && method === 'PUT') {
        if (!canFinAdmin && !canFinWrite) return sendJson(res, 403, { error: 'Insufficient permissions to update billing profile.' });
        const body = await readBody(req);
        const cur = db.fin_meta.profile;
        const str = (v, fb, max = 180) => (v !== undefined ? String(v || '').trim().slice(0, max) : fb);
        db.fin_meta.profile = {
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
        touchSyncState(db, 'finance');
        saveDb(db);
        return sendJson(res, 200, { ok: true, profile: db.fin_meta.profile });
      }

      if (parts[1] === 'invoices' && parts.length === 2 && method === 'POST') {
        if (!canFinWrite && !canFinAdmin) return sendJson(res, 403, { error: 'Your role cannot create GST invoices.' });
        const body = await readBody(req);
        const customerName = String(body.customerName || '').trim().slice(0, 140);
        if (!customerName) return sendJson(res, 400, { error: 'Customer / Party name is required.' });
        const profile = db.fin_meta.profile;
        const docType = ['Tax Invoice', 'Proforma Invoice', 'AMC Invoice', 'Credit Note'].includes(body.docType) ? body.docType : 'Tax Invoice';
        const tag = docType === 'Proforma Invoice' ? 'PI' : docType === 'AMC Invoice' ? 'AMC' : docType === 'Credit Note' ? 'CN' : 'INV';
        const prefix = String(profile.invoicePrefix || 'KTM/26-27').replace(/\/+$/, '');
        const invoiceNo = String(body.invoiceNo || '').trim().slice(0, 40) || nextLocalFinDocNo(db.fin_invoices, prefix, tag, 'invoice_no');
        const placeOfSupply = String(body.placeOfSupply || profile.stateCode || '27 - Maharashtra').trim().slice(0, 50);
        const sellerState = String(profile.stateCode || '27').slice(0, 2);
        const buyerState = placeOfSupply.slice(0, 2);
        const supplyType = body.supplyType ? (String(body.supplyType).toUpperCase() === 'INTER' ? 'INTER' : 'INTRA') : (sellerState && buyerState && sellerState !== buyerState ? 'INTER' : 'INTRA');
        const math = computeFinanceInvoiceMath(body.items, supplyType);
        if (!math.items.length) return sendJson(res, 400, { error: 'Add at least one invoice line item.' });
        const stamp = nowISO();
        const issueDate = String(body.issueDate || stamp.slice(0, 10)).slice(0, 10);
        const dueDate = String(body.dueDate || issueDate).slice(0, 10);
        const initPaid = Math.max(0, Math.min(math.grandTotal, Number(body.initialPaid) || 0));
        const balanceDue = Math.max(0, +(math.grandTotal - initPaid).toFixed(2));
        const status = computeFinInvoiceStatus(docType, math.grandTotal, initPaid, dueDate, body.status || '');
        const milestones = normalizeFinMilestones(body.milestones, math.grandTotal, initPaid);
        const invRow = {
          id: uid('inv'),
          owner_id: user.id,
          invoice_no: invoiceNo,
          doc_type: docType,
          status,
          issue_date: issueDate,
          due_date: dueDate,
          customer_name: customerName,
          company: String(body.company || '').trim().slice(0, 140),
          customer_gstin: String(body.customerGstin || '').trim().toUpperCase().slice(0, 20),
          phone: String(body.phone || '').trim().slice(0, 32),
          email: String(body.email || '').trim().slice(0, 120),
          billing_address: String(body.billingAddress || '').trim().slice(0, 300),
          site_address: String(body.siteAddress || '').trim().slice(0, 300),
          place_of_supply: placeOfSupply,
          supply_type: supplyType,
          capacity_kw: Math.max(0, Number(body.capacityKw) || 0),
          gst_preset: String(body.gstPreset || 'solar_composite_8_9').slice(0, 40),
          items: math.items,
          milestones,
          subtotal: math.subtotal,
          discount_total: math.discountTotal,
          taxable_value: math.taxableValue,
          cgst_total: math.cgstTotal,
          sgst_total: math.sgstTotal,
          igst_total: math.igstTotal,
          tax_total: math.taxTotal,
          round_off: math.roundOff,
          grand_total: math.grandTotal,
          amount_paid: initPaid,
          balance_due: balanceDue,
          linked_proposal_id: String(body.linkedProposalId || '').slice(0, 80),
          linked_lead_id: String(body.linkedLeadId || '').slice(0, 80),
          linked_amc_id: String(body.linkedAmcId || '').slice(0, 80),
          notes: String(body.notes || '').trim().slice(0, 600),
          terms: String(body.terms !== undefined ? body.terms : profile.defaultTerms).trim().slice(0, 1200),
          created_by_name: user.name || user.email || 'Team',
          created_at: stamp,
          updated_at: stamp
        };
        db.fin_invoices.unshift(invRow);
        if (initPaid > 0) {
          db.fin_payments.unshift({
            id: uid('pay'),
            owner_id: user.id,
            receipt_no: nextLocalFinDocNo(db.fin_payments, prefix, 'RCPT', 'receipt_no'),
            invoice_id: invRow.id,
            invoice_no: invoiceNo,
            customer_name: customerName,
            payment_date: issueDate,
            amount: initPaid,
            mode: String(body.initialPaymentMode || 'UPI').slice(0, 40),
            reference_utr: String(body.initialReferenceUtr || '').trim().slice(0, 80),
            milestone_label: '1. Booking Advance',
            bank_account: '',
            notes: 'Initial advance recorded with invoice',
            recorded_by_name: user.name || user.email || 'Team',
            created_at: stamp
          });
        }
        touchSyncState(db, 'finance');
        saveDb(db);
        return sendJson(res, 201, { ok: true, invoice: publicFinInvoice(invRow) });
      }

      if (parts[1] === 'invoices' && parts[2] && parts.length === 3 && (method === 'PUT' || method === 'DELETE')) {
        if (!canFinWrite && !canFinAdmin) return sendJson(res, 403, { error: 'Insufficient permissions.' });
        const invId = decodeURIComponent(parts[2]);
        const idx = db.fin_invoices.findIndex((r) => r && r.id === invId && visibleFin(r));
        if (idx < 0) return sendJson(res, 404, { error: 'Invoice not found.' });
        if (method === 'DELETE') {
          db.fin_invoices.splice(idx, 1);
          db.fin_payments = db.fin_payments.filter((p) => !p || p.invoice_id !== invId);
          touchSyncState(db, 'finance');
          saveDb(db);
          return sendJson(res, 200, { ok: true, id: invId });
        }
        const existing = db.fin_invoices[idx];
        const body = await readBody(req);
        const profile = db.fin_meta.profile;
        const prefix = String(profile.invoicePrefix || 'KTM/26-27').replace(/\/+$/, '');
        let docType = body.docType && ['Tax Invoice', 'Proforma Invoice', 'AMC Invoice', 'Credit Note'].includes(body.docType) ? body.docType : existing.doc_type;
        let invoiceNo = body.invoiceNo !== undefined ? String(body.invoiceNo || '').trim().slice(0, 40) : existing.invoice_no;
        if (body.convertProformaToTax && existing.doc_type === 'Proforma Invoice') {
          docType = 'Tax Invoice';
          invoiceNo = nextLocalFinDocNo(db.fin_invoices, prefix, 'INV', 'invoice_no');
        }
        const placeOfSupply = body.placeOfSupply !== undefined ? String(body.placeOfSupply || '').trim().slice(0, 50) : existing.place_of_supply;
        const sellerState = String(profile.stateCode || '27').slice(0, 2);
        const buyerState = placeOfSupply.slice(0, 2);
        const supplyType = body.supplyType ? (String(body.supplyType).toUpperCase() === 'INTER' ? 'INTER' : 'INTRA') : (sellerState && buyerState && sellerState !== buyerState ? 'INTER' : 'INTRA');
        const math = computeFinanceInvoiceMath(Array.isArray(body.items) ? body.items : existing.items, supplyType);
        const amountPaid = Number(existing.amount_paid) || 0;
        const balanceDue = Math.max(0, +(math.grandTotal - amountPaid).toFixed(2));
        const issueDate = body.issueDate ? String(body.issueDate).slice(0, 10) : existing.issue_date;
        const dueDate = body.dueDate ? String(body.dueDate).slice(0, 10) : existing.due_date;
        const nextStatus = computeFinInvoiceStatus(docType, math.grandTotal, amountPaid, dueDate, body.status !== undefined ? body.status : (existing.status === 'Cancelled' ? 'Cancelled' : ''));
        const updated = {
          ...existing,
          invoice_no: invoiceNo,
          doc_type: docType,
          status: nextStatus,
          issue_date: issueDate,
          due_date: dueDate,
          customer_name: body.customerName !== undefined ? (String(body.customerName || '').trim().slice(0, 140) || existing.customer_name) : existing.customer_name,
          company: body.company !== undefined ? String(body.company || '').trim().slice(0, 140) : existing.company,
          customer_gstin: body.customerGstin !== undefined ? String(body.customerGstin || '').trim().toUpperCase().slice(0, 20) : existing.customer_gstin,
          phone: body.phone !== undefined ? String(body.phone || '').trim().slice(0, 32) : existing.phone,
          email: body.email !== undefined ? String(body.email || '').trim().slice(0, 120) : existing.email,
          billing_address: body.billingAddress !== undefined ? String(body.billingAddress || '').trim().slice(0, 300) : existing.billing_address,
          site_address: body.siteAddress !== undefined ? String(body.siteAddress || '').trim().slice(0, 300) : existing.site_address,
          place_of_supply: placeOfSupply,
          supply_type: supplyType,
          capacity_kw: body.capacityKw !== undefined ? Math.max(0, Number(body.capacityKw) || 0) : existing.capacity_kw,
          gst_preset: body.gstPreset !== undefined ? String(body.gstPreset || '').slice(0, 40) : existing.gst_preset,
          items: math.items,
          milestones: normalizeFinMilestones(Array.isArray(body.milestones) ? body.milestones : existing.milestones, math.grandTotal, amountPaid),
          subtotal: math.subtotal,
          discount_total: math.discountTotal,
          taxable_value: math.taxableValue,
          cgst_total: math.cgstTotal,
          sgst_total: math.sgstTotal,
          igst_total: math.igstTotal,
          tax_total: math.taxTotal,
          round_off: math.roundOff,
          grand_total: math.grandTotal,
          balance_due: balanceDue,
          notes: body.notes !== undefined ? String(body.notes || '').trim().slice(0, 600) : existing.notes,
          terms: body.terms !== undefined ? String(body.terms || '').trim().slice(0, 1200) : existing.terms,
          updated_at: nowISO()
        };
        db.fin_invoices[idx] = updated;
        touchSyncState(db, 'finance');
        saveDb(db);
        return sendJson(res, 200, { ok: true, invoice: publicFinInvoice(updated) });
      }

      if (parts[1] === 'payments' && parts.length === 2 && method === 'POST') {
        if (!canFinWrite && !canFinAdmin) return sendJson(res, 403, { error: 'Your role cannot record payments.' });
        const body = await readBody(req);
        const invoiceId = String(body.invoiceId || '').trim();
        const inv = db.fin_invoices.find((r) => r && r.id === invoiceId && visibleFin(r));
        if (!inv) return sendJson(res, 404, { error: 'Select a valid invoice to record payment.' });
        const amount = +(Math.max(0, Number(body.amount) || 0)).toFixed(2);
        if (amount <= 0) return sendJson(res, 400, { error: 'Payment amount must be greater than zero.' });
        const prefix = String(db.fin_meta.profile.invoicePrefix || 'KTM/26-27').replace(/\/+$/, '');
        const stamp = nowISO();
        const payRow = {
          id: uid('pay'),
          owner_id: inv.owner_id || user.id,
          receipt_no: String(body.receiptNo || '').trim().slice(0, 40) || nextLocalFinDocNo(db.fin_payments, prefix, 'RCPT', 'receipt_no'),
          invoice_id: inv.id,
          invoice_no: inv.invoice_no,
          customer_name: inv.customer_name,
          payment_date: String(body.paymentDate || stamp.slice(0, 10)).slice(0, 10),
          amount,
          mode: String(body.mode || 'UPI').trim().slice(0, 40),
          reference_utr: String(body.referenceUtr || '').trim().slice(0, 80),
          milestone_label: String(body.milestoneLabel || '').trim().slice(0, 90),
          bank_account: String(body.bankAccount || '').trim().slice(0, 80),
          notes: String(body.notes || '').trim().slice(0, 400),
          recorded_by_name: user.name || user.email || 'Team',
          created_at: stamp
        };
        db.fin_payments.unshift(payRow);
        const updatedInv = recalcLocalInvoicePayments(db, inv.id);
        touchSyncState(db, 'finance');
        saveDb(db);
        return sendJson(res, 201, { ok: true, payment: publicFinPayment(payRow), invoice: publicFinInvoice(updatedInv) });
      }

      if (parts[1] === 'payments' && parts[2] && parts.length === 3 && method === 'DELETE') {
        if (!canFinWrite && !canFinAdmin) return sendJson(res, 403, { error: 'Insufficient permissions.' });
        const payId = decodeURIComponent(parts[2]);
        const idx = db.fin_payments.findIndex((r) => r && r.id === payId && visibleFin(r));
        if (idx < 0) return sendJson(res, 404, { error: 'Payment receipt not found.' });
        const removed = db.fin_payments.splice(idx, 1)[0];
        const updatedInv = recalcLocalInvoicePayments(db, removed.invoice_id);
        touchSyncState(db, 'finance');
        saveDb(db);
        return sendJson(res, 200, { ok: true, id: payId, invoice: publicFinInvoice(updatedInv) });
      }

      if (parts[1] === 'expenses' && parts.length === 2 && method === 'POST') {
        if (!canFinWrite && !canFinAdmin) return sendJson(res, 403, { error: 'Your role cannot record expenses.' });
        const body = await readBody(req);
        const vendorName = String(body.vendorName || '').trim().slice(0, 140);
        if (!vendorName) return sendJson(res, 400, { error: 'Vendor / Supplier name is required.' });
        const taxable = +(Math.max(0, Number(body.taxableAmount) || 0)).toFixed(2);
        const gstRate = Math.max(0, Math.min(28, Number(body.gstRate !== undefined ? body.gstRate : 18)));
        const itcGst = body.itcGstAmount !== undefined && body.itcGstAmount !== ''
          ? +(Math.max(0, Number(body.itcGstAmount) || 0)).toFixed(2)
          : +((taxable * gstRate) / 100).toFixed(2);
        const total = +(taxable + itcGst).toFixed(2);
        const stamp = nowISO();
        const expRow = {
          id: uid('exp'),
          owner_id: user.id,
          expense_code: nextLocalFinDocNo(db.fin_expenses, 'KTM', 'EXP', 'expense_code'),
          expense_date: String(body.expenseDate || stamp.slice(0, 10)).slice(0, 10),
          category: String(body.category || 'Solar Modules').trim().slice(0, 60),
          vendor_name: vendorName,
          vendor_gstin: String(body.vendorGstin || '').trim().toUpperCase().slice(0, 20),
          bill_no: String(body.billNo || '').trim().slice(0, 50),
          project_ref: String(body.projectRef || '').trim().slice(0, 100),
          taxable_amount: taxable,
          gst_rate: gstRate,
          itc_gst_amount: itcGst,
          total_amount: total,
          payment_mode: String(body.paymentMode || 'NEFT / RTGS').trim().slice(0, 40),
          status: body.status === 'Pending' ? 'Pending' : 'Paid',
          notes: String(body.notes || '').trim().slice(0, 400),
          created_at: stamp,
          updated_at: stamp
        };
        db.fin_expenses.unshift(expRow);
        touchSyncState(db, 'finance');
        saveDb(db);
        return sendJson(res, 201, { ok: true, expense: publicFinExpense(expRow) });
      }

      if (parts[1] === 'expenses' && parts[2] && parts.length === 3 && method === 'DELETE') {
        if (!canFinWrite && !canFinAdmin) return sendJson(res, 403, { error: 'Insufficient permissions.' });
        const expId = decodeURIComponent(parts[2]);
        const idx = db.fin_expenses.findIndex((r) => r && r.id === expId && visibleFin(r));
        if (idx < 0) return sendJson(res, 404, { error: 'Expense record not found.' });
        db.fin_expenses.splice(idx, 1);
        touchSyncState(db, 'finance');
        saveDb(db);
        return sendJson(res, 200, { ok: true, id: expId });
      }
    }

    if (parts[0] === 'activity' && parts[1] === 'prune' && parts.length === 2 && method === 'POST') {
      if (!canManageTeam(user, arsRules)) return sendJson(res, 403, { error: 'Insufficient access' });
      let body = {};
      try { body = await readBody(req); } catch (_) {}
      const requested = Number(body && body.keep);
      const keep = Math.min(Math.max(1, Number.isFinite(requested) ? Math.floor(requested) : 50), 500);
      const logs = (db.activity_logs || []).slice().sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
      const removed = Math.max(0, logs.length - keep);
      if (removed > 0) {
        db.activity_logs = logs.slice(0, keep);
        touchSyncState(db, 'activity');
        saveDb(db);
      }
      return sendJson(res, 200, { ok: true, deleted: removed, kept: Math.min(logs.length, keep) });
    }

    /* ---- Activity Log (GET /api/activity?limit=... or /api/admin/activity) ---- */
    if (((parts[0] === 'activity' && parts.length === 1) || (parts[0] === 'admin' && parts[1] === 'activity')) && method === 'GET') {
      if (!canManageTeam(user, arsRules)) return sendJson(res, 403, { error: 'Insufficient access' });
      const rawLimit = Number(url.searchParams.get('limit') || 50);
      const limit = Math.min(Math.max(1, Number.isFinite(rawLimit) ? rawLimit : 50), 200);
      const before = url.searchParams.get('before') || null;
      const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
      const entity = String(url.searchParams.get('entity') || '').trim().toLowerCase();
      const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
      let logs = (db.activity_logs || []).slice().sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
      if (before) logs = logs.filter((r) => String(r.created_at || '') < before);
      if (entity && entity !== 'all') logs = logs.filter((r) => String(r.target_type || '').toLowerCase() === entity);
      if (q) {
        logs = logs.filter((r) => [r.actor_name, r.actor_email, r.action, r.target_name, r.detail]
          .some((f) => String(f || '').toLowerCase().includes(q)));
      }
      const page = logs.slice(offset, offset + limit);
      const entries = page.map((r) => ({
        id: r.id, actorName: r.actor_name, actorEmail: r.actor_email,
        action: r.action, targetType: r.target_type, targetId: r.target_id,
        targetName: r.target_name, detail: r.detail, ip: r.ip, createdAt: r.created_at
      }));
      return sendJson(res, 200, { entries, hasMore: logs.length > offset + limit });
    }

    /* ---- Admin Dashboard Stats (GET /api/admin/stats) ---- */
    if (parts[0] === 'admin' && parts[1] === 'stats' && method === 'GET') {
      if (!canManageTeam(user, arsRules)) return sendJson(res, 403, { error: 'Insufficient access' });
      const members = (db.users || []).length;
      const proposals = (db.proposals || []).length;
      const now = Date.now();
      const activeSessions = (db.sessions || []).filter((s) => Date.parse(s.expires_at) > now).length;
      const today = new Date(Date.now() - 864e5).toISOString();
      const activityToday = (db.activity_logs || []).filter((a) => a.created_at > today).length;
      const statusMap = {};
      (db.proposals || []).forEach((p) => {
        const s = p.status || 'draft';
        statusMap[s] = (statusMap[s] || 0) + 1;
      });
      return sendJson(res, 200, { members, proposals, activeSessions, activityToday, proposalsByStatus: statusMap });
    }

    /* ---- Self Sessions (/api/sessions/mine*) ---- */
    if (parts[0] === 'sessions' && parts[1] === 'mine' && parts.length === 2 && method === 'GET') {
      const currentToken = sessionTokenFrom(req);
      const now = Date.now();
      const mine = (db.sessions || [])
        .filter((s) => s.user_id === user.id && Date.parse(s.expires_at) > now)
        .sort((a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0))
        .slice(0, 50)
        .map((s) => ({
          token: s.token.slice(0, 8) + '…',
          tokenPrefix: s.token.slice(0, 16),
          isCurrent: Boolean(currentToken && s.token === currentToken),
          device: s.device || 'Signed-in browser',
          ip: s.ip || '',
          lastSeen: s.last_seen || s.created_at,
          createdAt: s.created_at,
          expiresAt: s.expires_at
        }));
      return sendJson(res, 200, { sessions: mine });
    }
    if (parts[0] === 'sessions' && parts[1] === 'mine' && parts[2] === 'revoke-others' && method === 'POST') {
      const currentToken = sessionTokenFrom(req);
      if (!currentToken) return sendJson(res, 401, { error: 'Not signed in' });
      const revoked = revokeUserSessions(db, user.id, currentToken);
      logActivity(db, req, user, 'session.revoke_others', 'user', user.id, user.name, 'Signed out all other devices');
      touchSyncState(db, 'team');
      saveDb(db);
      return sendJson(res, 200, { ok: true, revoked });
    }
    if (parts[0] === 'sessions' && parts[1] === 'mine' && parts[2] && method === 'DELETE') {
      const currentToken = sessionTokenFrom(req);
      let rawPrefix = String(parts[2]);
      try { rawPrefix = decodeURIComponent(rawPrefix); } catch (_) {}
      const prefix = rawPrefix.replace(/[….\s]+$/g, '');
      if (prefix.length < 6 || !/^[A-Za-z0-9_-]+$/.test(prefix)) {
        return sendJson(res, 400, { error: 'Invalid session prefix' });
      }
      const matches = (db.sessions || []).filter((s) => s.user_id === user.id && s.token && s.token.startsWith(prefix));
      if (!matches.length) return sendJson(res, 404, { error: 'Session not found' });
      if (matches.length > 1) return sendJson(res, 409, { error: 'Session prefix matches multiple sessions; refresh and try again.' });
      const match = matches[0];
      db.sessions = (db.sessions || []).filter((s) => s.token !== match.token);
      logActivity(db, req, user, 'session.self_logout', 'session', match.token.slice(0, 8), user.name, 'Signed out device');
      touchSyncState(db, 'team');
      saveDb(db);
      return sendJson(res, 200, { ok: true, self: Boolean(currentToken && match.token === currentToken) });
    }

    /* ---- Session Management ---- */
    if (parts[0] === 'sessions' && parts.length === 1 && method === 'GET') {
      if (!canManageTeam(user, arsRules)) return sendJson(res, 403, { error: 'Insufficient access' });
      const currentToken = sessionTokenFrom(req);
      const now = Date.now();
      const active = (db.sessions || [])
        .filter((s) => Date.parse(s.expires_at) > now)
        .sort((a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0));
      const sessions = active.slice(0, 100).map((s) => {
        const u = (db.users || []).find((x) => x.id === s.user_id) || {};
        return {
          token: s.token.slice(0, 8) + '…',
          tokenPrefix: s.token.slice(0, 16),
          isCurrent: Boolean(currentToken && s.token === currentToken),
          userId: s.user_id, userName: u.name || '', userEmail: u.email || '',
          userRole: u.role || '', userRoleCustom: u.role_custom || null,
          device: s.device || '', ip: s.ip || '', lastSeen: s.last_seen || s.created_at,
          expiresAt: s.expires_at, createdAt: s.created_at
        };
      });
      return sendJson(res, 200, { sessions });
    }
    if (parts[0] === 'sessions' && parts[1] && method === 'DELETE') {
      if (!canManageTeam(user, arsRules)) return sendJson(res, 403, { error: 'Insufficient access' });
      const currentToken = sessionTokenFrom(req);
      let rawPrefix = String(parts[1]);
      try { rawPrefix = decodeURIComponent(rawPrefix); } catch (_) {}
      const prefix = rawPrefix.replace(/[….\s]+$/g, '');
      if (prefix.length < 6 || !/^[A-Za-z0-9_-]+$/.test(prefix)) {
        return sendJson(res, 400, { error: 'Invalid session prefix' });
      }
      const matches = (db.sessions || []).filter((s) => s.token && s.token.startsWith(prefix));
      if (!matches.length) return sendJson(res, 404, { error: 'Session not found' });
      if (matches.length > 1) return sendJson(res, 409, { error: 'Session prefix matches multiple sessions; refresh and try again.' });
      const match = matches[0];
      db.sessions = (db.sessions || []).filter((s) => s.token !== match.token);
      logActivity(db, req, user, 'session.force_logout', 'session', match.token.slice(0, 8), '', 'Forced logout');
      touchSyncState(db, 'team');
      saveDb(db);
      return sendJson(res, 200, { ok: true, self: Boolean(currentToken && match.token === currentToken) });
    }

    const purgeAndDeleteMember = (target) => {
      const mine = (row) => row && row.owner_id === target.id;
      const ownedProposalIds = new Set((db.proposals || []).filter(mine).map((p) => p.id));
      const ownedVersionIds = new Set((db.versions || []).filter((v) => mine(v) || ownedProposalIds.has(v.proposal_id)).map((v) => v.id));
      const ownsProposal = (row) => row && (ownedProposalIds.has(row.proposal_id) || ownedVersionIds.has(row.version_id));

      const owned = {
        proposals: ownedProposalIds.size,
        customers: (db.customers || []).filter(mine).length,
        tasks: (db.tasks || []).filter(mine).length,
        notifications: (db.notifications || []).filter(mine).length,
        galleryUploads: (db.gallery || []).filter((g) => g && g.created_by === target.id).length,
        sessions: (db.sessions || []).filter((s) => s && s.user_id === target.id).length
      };

      db.tokens = (db.tokens || []).filter((t) => !mine(t) && !ownsProposal(t));
      db.events = (db.events || []).filter((e) => !ownsProposal(e));
      db.sends = (db.sends || []).filter((s) => !mine(s) && !ownsProposal(s));
      db.versions = (db.versions || []).filter((v) => !mine(v) && !ownedProposalIds.has(v.proposal_id));
      db.proposals = (db.proposals || []).filter((p) => !mine(p));
      db.customers = (db.customers || []).filter((c) => !mine(c));
      (db.tasks || []).forEach((t) => {
        /* Team tasks they created for someone else are handed to the admin. */
        if (t && t.owner_id === target.id && t.assignee_id && t.assignee_id !== target.id) t.owner_id = user.id;
        if (t && t.assignee_id === target.id) t.assignee_id = '';
      });
      const droppedTaskIds = new Set((db.tasks || []).filter(mine).map((t) => t.id));
      db.tasks = (db.tasks || []).filter((t) => !mine(t));
      if (Array.isArray(db.task_events)) db.task_events = db.task_events.filter((e) => !droppedTaskIds.has(e.task_id));
      db.notifications = (db.notifications || []).filter((n) => !mine(n));
      (db.amc_contracts || []).forEach((c) => {
        if (c && c.owner_id === target.id) c.owner_id = user.id;
        if (c && c.assigned_to === target.id) c.assigned_to = null;
      });
      (db.amc_tasks || []).forEach((t) => {
        if (t && t.assignee_id === target.id) {
          t.assignee_id = '';
          t.assignee_name = 'Unassigned';
        }
      });
      if (db.ars_access && db.ars_access.individuals && db.ars_access.individuals[target.id]) {
        delete db.ars_access.individuals[target.id];
      }
      db.access_requests = (db.access_requests || []).filter((r) => !(r && r.user_id === target.id));
      db.gallery = (db.gallery || []).filter((g) => !(g && g.created_by === target.id));
      db.sessions = (db.sessions || []).filter((s) => !(s && s.user_id === target.id));
      db.password_resets = (db.password_resets || []).filter((r) => !(r && r.user_id === target.id));
      db.member_likes = (db.member_likes || [])
        .filter((r) => !(r && (r.liker_id === target.id || r.target_id === target.id)));
      db.users = (db.users || []).filter((u) => u.id !== target.id);
      logActivity(db, req, user, 'member.deleted', 'user', target.id, target.name, 'Deleted with ' + JSON.stringify(owned));
      return owned;
    };

    /* ---- Bulk Team Actions (POST /api/team/bulk) ---- */
    if (parts[0] === 'team' && parts[1] === 'bulk' && method === 'POST') {
      if (!canManageTeam(user, arsRules)) return sendJson(res, 403, { error: 'Only admin or owner can perform bulk actions.' });
      const body = await readBody(req);
      const userIds = Array.isArray(body.userIds) ? body.userIds : [];
      const action = String(body.action || '');
      if (!userIds.length) return sendJson(res, 400, { error: 'No members selected.' });
      if (action === 'role') {
        let bulkRole = String(body.role || '').toLowerCase().replace(/\s+/g, '_');
        if (bulkRole === 'editor') bulkRole = 'sales';
        if (bulkRole === 'owner' || bulkRole === 'admin') {
          if (!canPower) return sendJson(res, 403, { error: 'Only full Admin or Owner can assign Owner or Admin.' });
          const auth = verifyRoleElevatePassword(db, req, user, body.confirmPassword);
          if (!auth.ok) return sendJson(res, auth.status, auth.body);
        }
      }
      const bulkRules = normalizeArsRules(arsRules);
      let bulkRulesChanged = false;
      const results = [];
      for (const uid of userIds) {
        const target = (db.users || []).find((u) => u.id === uid);
        if (!target) { results.push({ id: uid, error: 'Not found' }); continue; }
        if (isAdminEmail(target)) { results.push({ id: uid, error: 'Admin cannot be changed' }); continue; }
        if (action === 'role') {
          if (String(target.role || '').toLowerCase() === 'admin' && permissionRole(user) !== 'admin') {
            results.push({ id: uid, error: 'Only Admin can change another Admin' });
            continue;
          }
          let newRole = String(body.role || '').toLowerCase().replace(/\s+/g, '_');
          if (newRole === 'editor') newRole = 'sales';
          if (['admin','owner','manager','sales','production','site_engineer','viewer'].includes(newRole)) {
            target.role = newRole; target.role_custom = null;
            target.full_access = (newRole === 'admin' || newRole === 'owner') ? 1 : 0;
            target.updated_at = nowISO();
            if (!target.full_access && bulkRules.individuals[target.id] && typeof bulkRules.individuals[target.id].allProposals === 'boolean') {
              delete bulkRules.individuals[target.id].allProposals;
              if (!Object.keys(bulkRules.individuals[target.id]).length) delete bulkRules.individuals[target.id];
              bulkRulesChanged = true;
            }
            results.push({ id: uid, ok: true, role: newRole });
          } else { results.push({ id: uid, error: 'Invalid role' }); }
        } else if (action === 'access') {
          if (!body.fullAccess && ['admin', 'owner'].includes(String(target.role || '').toLowerCase())) {
            results.push({ id: uid, error: 'Admin/Owner always has full access' });
            continue;
          }
          target.full_access = body.fullAccess ? 1 : 0; target.updated_at = nowISO();
          const cleanTarget = Object.assign({}, target, { full_access: 0 });
          const inhAll = resolveArsPermissions(cleanTarget, bulkRules).inherited.allProposals;
          if ((!!body.fullAccess) !== inhAll) {
            bulkRules.individuals[target.id] = Object.assign({}, bulkRules.individuals[target.id] || {}, { allProposals: !!body.fullAccess });
            bulkRulesChanged = true;
          } else if (bulkRules.individuals[target.id] && typeof bulkRules.individuals[target.id].allProposals === 'boolean') {
            delete bulkRules.individuals[target.id].allProposals;
            if (!Object.keys(bulkRules.individuals[target.id]).length) delete bulkRules.individuals[target.id];
            bulkRulesChanged = true;
          }
          results.push({ id: uid, ok: true, fullAccess: !!body.fullAccess });
        } else if (action === 'disable' || action === 'enable') {
          if (action === 'disable' && target.id === user.id) { results.push({ id: uid, error: 'Cannot disable yourself' }); continue; }
          if (!canPower && roleRank(permissionRole(target)) >= roleRank('owner')) {
            results.push({ id: uid, error: 'Only Admin/Owner can modify Owner accounts' }); continue;
          }
          const nextDis = action === 'disable' ? 1 : 0;
          target.disabled = nextDis;
          target.updated_at = nowISO();
          if (nextDis === 1) revokeUserSessions(db, target.id);
          results.push({ id: uid, ok: true, disabled: nextDis === 1 });
        } else if (action === 'delete') {
          if (target.id === user.id) { results.push({ id: uid, error: 'Cannot delete yourself' }); continue; }
          if (String(target.role || '').toLowerCase() === 'admin' && permissionRole(user) !== 'admin') {
            results.push({ id: uid, error: 'Only Admin can remove another Admin' });
            continue;
          }
          purgeAndDeleteMember(target);
          results.push({ id: uid, ok: true, deleted: true });
        } else { results.push({ id: uid, error: 'Unknown action' }); }
      }
      if (bulkRulesChanged) saveArsRules(db, bulkRules);
      const okCount = results.filter((r) => r.ok).length;
      const failCount = results.length - okCount;
      if (okCount > 0) {
        logActivity(db, req, user, 'team.bulk_' + action, 'team', '', '',
          action + ': ' + okCount + ' succeeded' + (failCount ? ', ' + failCount + ' skipped' : ''));
        touchSyncState(db, 'team');
      }
      saveDb(db);
      return sendJson(res, 200, { results });
    }

    /* Removing a member — parity with the worker: owner or designated admin
       only, the same three rows unreachable, and the same counts returned so
       the confirmation can read them out loud before anything is sent.

       The JSON store has no foreign keys, so the cascade the worker gets from
       ON DELETE CASCADE is performed here by hand, in dependency order:
       proposal children first, then the owner's own rows, then the account. */
    /* ---- the heart on the member card: ONE vote per member per member ----
       Anyone signed in may press it — it is a count of clicks and decides
       nothing — but the unique pair is what makes it exactly one: a row for an
       already-voted pair is never appended twice, so a double click or a
       replayed request cannot inflate the counter. The route is a TOGGLE, so
       the front end sends the same POST either way and the reply says which
       state it landed in. */
    if (parts[0] === 'team' && parts[1] === 'members' && parts[2] && parts[3] === 'like' && method === 'POST') {
      const targetId = String(parts[2]);
      const target = (db.users || []).find((u) => u.id === targetId);
      if (!target) return sendJson(res, 404, { error: 'User not found' });
      db.member_likes = db.member_likes || [];
      const at = db.member_likes.findIndex((r) => r && r.liker_id === user.id && r.target_id === targetId);
      let liked;
      if (at >= 0) {
        db.member_likes.splice(at, 1);
        liked = false;
      } else {
        db.member_likes.push({ liker_id: user.id, target_id: targetId, created_at: nowISO() });
        liked = true;
      }
      saveDb(db);
      const count = db.member_likes.filter((r) => r && r.target_id === targetId).length;
      return sendJson(res, 200, { ok: true, likes: count, likedByMe: liked });
    }

    if (parts[0] === 'team' && parts[1] === 'members' && parts[2] && parts.length === 3 && method === 'DELETE') {
      if (!canAdmin) return sendJson(res, 403, { error: 'Only admin or owner can remove members.' });
      const target = (db.users || []).find((u) => u.id === String(parts[2]));
      if (!target) return sendJson(res, 404, { error: 'User not found' });
      if (target.id === user.id) {
        return sendJson(res, 403, { error: 'You cannot remove your own account.' });
      }
      /* Admin account (ADMIN_EMAIL) cannot be removed. */
      if (isAdminEmail(target)) {
        return sendJson(res, 403, { error: 'The admin account cannot be removed.' });
      }
      if (String(target.role || '').toLowerCase() === 'admin' && permissionRole(user) !== 'admin') {
        return sendJson(res, 403, { error: 'Only an Admin can remove another Admin account.' });
      }
      const owned = purgeAndDeleteMember(target);
      touchSyncState(db, 'team');
      saveDb(db);
      return sendJson(res, 200, {
        ok: true,
        removed: Object.assign({ email: target.email, name: target.name }, owned)
      });
    }

    return sendJson(res, 404, { error: 'Unknown API route' });
  } catch (err) {
    const status = err && err.status ? err.status : 500;
    return sendJson(res, status, { error: (err && err.message) || 'Server error' });
  }
}

function renderLocalPublicSolarEnquiryHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>KTM Energy Experts — Free Rooftop Solar & PM Surya Ghar Subsidy Estimate</title>
  <link rel="icon" type="image/png" href="/assets/images/ktm-favicon.png" />
  <style>
    :root { --navy:#0b132b; --amber:#f97316; --amber-2:#ea580c; --ink:#0f172a; --muted:#475569; --line:#e2e8f0; --bg:#f8fafc; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:var(--bg); color:var(--ink); line-height:1.5; }
    .hero { background:linear-gradient(135deg,#070d1f 0%,#101f42 60%,#1d2d50 100%); color:#fff; padding:28px 20px 64px; border-bottom:4px solid var(--amber); }
    .wrap { max-width:1080px; margin:0 auto; }
    .brand-bar { display:flex; align-items:center; justify-content:space-between; gap:16px; flex-wrap:wrap; margin-bottom:24px; }
    .brand-logo { height:68px; width:auto; object-fit:contain; display:block; }
    .trust-pill { background:rgba(249,115,22,0.16); border:1px solid rgba(249,115,22,0.45); color:#fed7aa; padding:6px 14px; border-radius:999px; font-size:12.5px; font-weight:600; }
    .hero h1 { margin:0 0 10px; font-size:clamp(24px,4vw,38px); line-height:1.18; font-weight:800; }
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
    input,select { width:100%; padding:11px 13px; border:1.5px solid #cbd5e1; border-radius:10px; font-size:14.5px; font-family:inherit; }
    .bill-slider-wrap { background:#fff7ed; border:1px solid #fed7aa; border-radius:12px; padding:14px; }
    .bill-head { display:flex; justify-content:space-between; align-items:baseline; gap:12px; margin-bottom:6px; }
    .bill-val { font-size:22px; font-weight:800; color:var(--amber-2); white-space:nowrap; flex-shrink:0; }
    .btn-submit { width:100%; margin-top:16px; padding:14px 20px; border:none; border-radius:12px; background:linear-gradient(135deg,var(--amber) 0%,var(--amber-2) 100%); color:#fff; font-size:15.5px; font-weight:800; cursor:pointer; }
    .est-card { background:linear-gradient(160deg,#0b132b 0%,#172554 100%); color:#fff; border:none; }
    .est-card h2 { color:#fff; }
    .est-card .sub { color:#94a3b8; }
    .est-hero { background:rgba(255,255,255,0.07); border:1px solid rgba(255,255,255,0.14); border-radius:14px; padding:16px; margin-bottom:14px; display:flex; justify-content:space-between; align-items:center; gap:12px; }
    .est-kw { font-size:32px; font-weight:900; color:#fb923c; line-height:1.05; }
    .est-kw small { display:block; font-size:12px; font-weight:600; color:#cbd5e1; margin-top:4px; }
    .est-kpis { display:grid; grid-template-columns:1fr 1fr; gap:10px; }
    .est-kpi { background:rgba(255,255,255,0.06); border:1px solid rgba(255,255,255,0.1); border-radius:12px; padding:12px; }
    .est-kpi span { display:block; font-size:11.5px; color:#94a3b8; text-transform:uppercase; }
    .est-kpi strong { display:block; font-size:18px; font-weight:800; margin-top:3px; color:#fff; }
    .est-kpi.is-green strong { color:#34d399; }
    .est-note { margin-top:14px; font-size:12px; color:#cbd5e1; background:rgba(16,185,129,0.14); border:1px solid rgba(52,211,153,0.35); border-radius:10px; padding:10px 12px; }
    .ok-box { display:none; background:#ecfdf5; border:1.5px solid #34d399; border-radius:14px; padding:20px; margin-top:14px; color:#064e3b; }
    .ok-box.on { display:block; }
    .wa-btn { display:inline-flex; align-items:center; gap:8px; margin-top:12px; background:#16a34a; color:#fff; text-decoration:none; font-weight:700; font-size:14px; padding:10px 16px; border-radius:10px; }
    .hp-field { position:absolute; left:-9999px; opacity:0; pointer-events:none; }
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
          <div><label for="enqName">Full Name *</label><input type="text" id="enqName" name="name" placeholder="e.g. Rajesh Deshmukh" required /></div>
          <div><label for="enqPhone">WhatsApp / Mobile Number *</label><input type="tel" id="enqPhone" name="phone" placeholder="10-digit mobile number" required /></div>
          <div><label for="enqCategory">Property Type</label><select id="enqCategory" name="category"><option value="Residential">Residential Home / Bungalow</option><option value="Society / RWA">Housing Society / RWA Common Meter</option><option value="Commercial">Commercial / Office / Hospital / School</option><option value="Industrial">Industrial / Factory / Cold Storage</option></select></div>
          <div><label for="enqCity">City / Locality *</label><input type="text" id="enqCity" name="city" placeholder="e.g. Baner, Pune" required /></div>
          <div><label for="enqRoof">Rooftop Type</label><select id="enqRoof" name="roofType"><option value="RCC Flat">RCC Concrete Terrace</option><option value="Elevated Pergola">Elevated High-Rise Terrace Pergola</option><option value="Industrial Metal Shed">Industrial Tin / Metal Shed</option><option value="Tile / Sloped Roof">Mangalore Tile / Sloped Roof</option></select></div>
          <div><label for="enqDiscom">Electricity DISCOM &amp; Phase</label><select id="enqDiscom" name="discom"><option value="MSEDCL · Three Phase">MSEDCL (Mahavitaran) · 3-Phase</option><option value="MSEDCL · Single Phase">MSEDCL (Mahavitaran) · 1-Phase</option><option value="Torrent / Adani / Tata">Torrent / Adani / Tata Power</option><option value="Other State DISCOM">Other State DISCOM</option></select></div>
          <div class="full" id="enqCompanyWrap" style="display:none"><label for="enqCompany">Society / Company Name</label><input type="text" id="enqCompany" name="company" /></div>
          <div class="full"><label for="enqNotes">Specific Requirement (Optional)</label><input type="text" id="enqNotes" name="message" /></div>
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
      <p class="sub">Live engineering calculation (~4.8–5.2 peak sun hours/day)</p>
      <div class="est-hero">
        <div><div class="est-kw"><span id="estKw">4.5</span> kWp<small id="estPanels">8 × 580Wp N-Type TOPCon Bifacial</small></div></div>
        <div style="text-align:right"><div style="font-size:11.5px;color:#94a3b8;text-transform:uppercase">Shadow-Free Area</div><div style="font-size:20px;font-weight:800" id="estArea">383 sq.ft</div></div>
      </div>
      <div class="est-kpis">
        <div class="est-kpi"><span>Est. EPC Turnkey Cost</span><strong id="estGross">₹2,70,000</strong></div>
        <div class="est-kpi is-green"><span id="estSubLabel">PM Surya Ghar Subsidy</span><strong id="estSubsidy">- ₹78,000</strong></div>
        <div class="est-kpi"><span>Net Effective Cost</span><strong id="estNet">₹1,92,000</strong></div>
        <div class="est-kpi is-green"><span>Annual Bill Savings</span><strong id="estSave">₹55,080 / yr</strong></div>
      </div>
      <div class="est-note" id="estPaybackNote">Estimated Payback: <strong>3.5 Years</strong></div>
    </aside>
  </main>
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
        document.getElementById('estPaybackNote').innerHTML = 'Estimated Payback: <strong>' + payback + ' Years</strong> · 25+ Years Clean Solar Power.';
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
        try {
          var res = await fetch('/api/crm/public-enquiry', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: name, phone: phone, city: city,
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
            })
          });
          var data = await res.json();
          if (!res.ok || !data.ok) throw new Error((data && data.error) || 'Could not submit enquiry');
          var est = data.estimate || {};
          document.getElementById('enqSuccessTitle').textContent = 'Thank you, ' + name + '! Reference: ' + (data.leadCode || 'Registered');
          document.getElementById('enqSuccessText').textContent = 'Recommended System: ' + (est.recommendedKw || '') + ' kWp · Net Investment: ' + fmt(est.netInvestment);
          var waMsg = 'Hi KTM Energy Experts! I just checked my Rooftop Solar estimate (' + (data.leadCode || 'New Enquiry') + '). Name: ' + name + ', City: ' + city + ', Monthly Bill: ₹' + Number(billInput.value).toLocaleString('en-IN') + ', Recommended: ' + (est.recommendedKw || '') + ' kWp. Please schedule my free site survey.';
          var waTarget = data.businessWhatsapp ? ('https://wa.me/' + data.businessWhatsapp + '?text=' + encodeURIComponent(waMsg)) : ('https://wa.me/?text=' + encodeURIComponent(waMsg));
          document.getElementById('enqWaLink').href = waTarget;
          document.getElementById('enqSuccessBox').classList.add('on');
          btn.textContent = 'Enquiry Registered ✓';
        } catch (err) {
          errEl.textContent = err.message || 'Network error, please try again.';
          errEl.style.display = 'block';
          btn.disabled = false;
        }
      });
    })();
  </script>
</body>
</html>`;
}

/* ---------- static + router ---------- */
function serveStatic(req, res, urlPath) {
  if (!isPublicPath(urlPath)) {
    return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
  }
  const trimmed = urlPath.length > 1 ? urlPath.replace(/\/+$/, '') : urlPath;
  const lower = trimmed.toLowerCase();
  if (lower === '/enquiry' || lower === '/solar-enquiry') {
    const html = renderLocalPublicSolarEnquiryHtml();
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? '' : html);
    return;
  }
  const isCleanRoute = DASHBOARD_CLEAN_PATHS.has(lower) || Object.prototype.hasOwnProperty.call(PAGE_CLEAN_PATHS, lower);
  if (isCleanRoute && urlPath !== trimmed) {
    const rawUrl = String(req.url || '');
    const qIdx = rawUrl.indexOf('?');
    const search = qIdx >= 0 ? rawUrl.slice(qIdx) : '';
    res.writeHead(302, { Location: lower + search, 'Cache-Control': 'no-store' });
    res.end();
    return;
  }
  let rel = urlPath === '/' ? '/index.html' : urlPath;
  /* dashboard, studio & field app pretty paths */
  if (DASHBOARD_CLEAN_PATHS.has(lower)) rel = '/dashboard.html';
  else if (Object.prototype.hasOwnProperty.call(PAGE_CLEAN_PATHS, lower)) rel = PAGE_CLEAN_PATHS[lower];
  const full = safePath(rel);
  if (!full) return send(res, 400, 'Bad path');
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) {
      return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    const ext = path.extname(full).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const cache = (ext === '.html' || ext === '.js' || ext === '.css')
      ? 'no-store, no-cache, must-revalidate' : 'public, max-age=86400';
    res.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': cache,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer'
    });
    fs.createReadStream(full).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const host = req.headers.host || ('localhost:' + PORT);
  let url;
  try { url = new URL(req.url || '/', 'http://' + host); }
  catch (_) { return send(res, 400, 'Bad URL'); }

  if (req.method === 'OPTIONS') {
    /* Same-origin app: no wildcard CORS with credentials. Allow only the
       requesting Origin when it matches this host (local preview / Pages). */
    const origin = req.headers.origin || '';
    const host = req.headers.host || '';
    let allowOrigin = '';
    if (origin) {
      try {
        const o = new URL(origin);
        if (o.host === host || o.hostname === 'localhost' || o.hostname === '127.0.0.1') {
          allowOrigin = origin;
        }
      } catch (_) {}
    }
    const headers = {
      'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-QS-Session',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin'
    };
    if (allowOrigin) {
      headers['Access-Control-Allow-Origin'] = allowOrigin;
      headers['Access-Control-Allow-Credentials'] = 'true';
    }
    return send(res, 204, '', headers);
  }

  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    return handleApi(req, res, url);
  }
  if (url.pathname.startsWith('/avatar/') && (req.method === 'GET' || req.method === 'HEAD')) {
    const apiUrl = new URL(url.toString());
    apiUrl.pathname = '/api' + url.pathname;
    return handleApi(req, res, apiUrl);
  }
  if ((url.pathname.startsWith('/q/') || url.pathname.startsWith('/proposal/')) && (req.method === 'GET' || req.method === 'HEAD')) {
    const prefixLen = url.pathname.startsWith('/proposal/') ? 10 : 3;
    let rawTok = '';
    try { rawTok = decodeURIComponent(url.pathname.slice(prefixLen)).replace(/\/+$/, ''); } catch (_) { rawTok = ''; }
    if (/^[a-z0-9_-]{20,128}$/i.test(rawTok)) {
      res.writeHead(302, {
        Location: '/portal.html?t=' + encodeURIComponent(rawTok),
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end();
      return;
    }
  }
  /* Per-project share card - parity with the Worker's /p/<id>. Social scrapers
     read the Open Graph tags; a browser follows the meta refresh into the
     gallery's detail view. */
  if (url.pathname.startsWith('/p/')) {
    const catalog = await galleryCatalogModule;
    let id = '';
    try { id = decodeURIComponent(url.pathname.slice(3)).replace(/\/+$/, ''); } catch (_) { id = ''; }
    const project = catalog.galleryProject(id);
    const esc = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    if (!project) {
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/gallery.html">' +
        '<p style="font-family:system-ui;padding:2rem">That project is not in the portfolio. ' +
        '<a href="/gallery.html">Browse the gallery</a>.</p>');
      return;
    }
    const origin = (req.headers.host ? (req.headers['x-forwarded-proto'] || 'http') + '://' + req.headers.host : 'http://127.0.0.1:' + PORT);
    const title = project.name + ' — ' + project.capacity + ' | KTM Energy Experts';
    const facts = [project.capacity, project.sector, project.location].filter(Boolean).join(' · ');
    const description = facts ? facts + '. A completed installation by KTM Energy Experts, Pune.' : 'A completed solar installation by KTM Energy Experts, Pune.';
    const image = project.img ? (/^https?:\/\//i.test(project.img) ? project.img : origin + '/' + project.img.replace(/^\//, '')) : origin + '/assets/images/ktm-logo-light.png';
    const page = origin + '/gallery.html#p-' + encodeURIComponent(project.id);
    const html = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<title>' + esc(title) + '</title>' +
      '<meta name="description" content="' + esc(description) + '">' +
      '<link rel="canonical" href="' + esc(origin + url.pathname) + '">' +
      '<meta property="og:type" content="article"><meta property="og:site_name" content="KTM Energy Experts">' +
      '<meta property="og:title" content="' + esc(title) + '">' +
      '<meta property="og:description" content="' + esc(description) + '">' +
      '<meta property="og:image" content="' + esc(image) + '">' +
      '<meta property="og:url" content="' + esc(origin + url.pathname) + '">' +
      '<meta name="twitter:card" content="summary_large_image">' +
      '<meta http-equiv="refresh" content="0;url=' + esc(page) + '">' +
      '<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0C1E30;color:#fff;' +
      'font-family:system-ui,-apple-system,Segoe UI,sans-serif;text-align:center}' +
      'img{width:min(640px,86vw);border-radius:18px;box-shadow:0 24px 60px #0006;margin-bottom:20px}' +
      'h1{font-size:20px;margin:0 0 6px}p{color:#a9bccd;margin:0 0 14px;font-size:14px}a{color:#f2a03d}</style>' +
      '</head><body><main><img src="' + esc(image) + '" alt="' + esc(project.name) + '">' +
      '<h1>' + esc(project.name) + '</h1><p>' + esc(facts) + '</p>' +
      '<p>Opening the portfolio… <a href="' + esc(page) + '">Continue</a></p></main></body></html>';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(html);
    return;
  }
  // Preserve old photo links, but require the same session and membership as
  // the new byte endpoint. Never pass workspace files to the public server.
  if(url.pathname.startsWith('/platform/data/gallery/')){
    let name;try{name=decodeURIComponent(url.pathname.slice('/platform/data/gallery/'.length));}catch{return sendJson(res,400,{error:'Invalid photo path'});}
    if(!name||name.includes('/')||name.includes('\\'))return sendJson(res,404,{error:'Not found'});
    return handleApi(req,res,new URL('/api/gallery/legacy/'+encodeURIComponent(name),url));
  }
  if (url.pathname === '/' && (req.method === 'GET' || req.method === 'HEAD') &&
      !url.searchParams.has('oauth_error') && url.searchParams.get('signin') !== '1' &&
      sessionTokenFrom(req)) {
    try {
      const db = loadDb();
      const rootUser = requireUser(req, db);
      if (rootUser && rootUser._sessionPersistent) {
        const headers = {
          Location: '/dashboard.html' + url.search,
          'Cache-Control': 'no-store, private',
          Vary: 'Cookie',
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff'
        };
        if (rootUser._sessionToken) {
          const extra = authSuccessHeaders(rootUser._sessionToken, req, true);
          if (extra && extra['Set-Cookie']) headers['Set-Cookie'] = extra['Set-Cookie'];
        }
        res.writeHead(302, headers);
        res.end();
        return;
      }
    } catch (_) {}
  }
  return serveStatic(req, res, url.pathname);
});

ensureData();
server.listen(PORT, HOST, () => {
  console.log('Quotation Studio platform (Phase A + B + C)');
  console.log('  App:    http://' + HOST + ':' + PORT + '/quotation.html');
  console.log('  Dash:   http://' + HOST + ':' + PORT + '/dashboard.html');
  console.log('  Portal: http://' + HOST + ':' + PORT + '/portal.html?t=<token>');
  console.log('  API:    http://' + HOST + ':' + PORT + '/api/health');
  if (devRoutesEnabled()) {
    console.log('  Drop:   http://' + HOST + ':' + PORT + '/drop-bag-ref.html');
  }
  console.log('  Data:   ' + DB_PATH);
});
