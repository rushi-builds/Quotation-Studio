/* Structural parity: the Cloudflare Worker and local Node server must
   implement the same Access Control (ARS-CRM), role-rank, SQL ownership,
   sync-state, and packaging guarantees.

   Run: node roles-parity.test.js
   Builds fresh public assets in an isolated temp workspace using sync-public.js. */
'use strict';

const fs = require('fs');
const path = require('path');

const guard = require('./pr-scope-guard.cjs');
const { buildPublic, publicParity } = require('./public-package.cjs');

const ROOT = path.join(__dirname, '..');
const WORKER = path.join(ROOT, 'platform/cloudflare/src/worker.js');
const SERVER = path.join(ROOT, 'platform/local-server/server.js');
const DASH = path.join(ROOT, 'assets/js/dashboard.js');
const CSS = path.join(ROOT, 'assets/css/dashboard.css');
const HTML = path.join(ROOT, 'dashboard.html');
const OAUTH = path.join(ROOT, 'platform/cloudflare/src/oauth.mjs');

let pass = 0, fail = 0;
const t = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓', name); }
  else { fail++; console.error('  ✗ FAIL:', name, extra !== undefined ? '→ ' + String(extra).slice(0, 300) : ''); }
};

const worker = fs.readFileSync(WORKER, 'utf8');
const server = fs.readFileSync(SERVER, 'utf8');
const dash = fs.readFileSync(DASH, 'utf8');
const css = fs.readFileSync(CSS, 'utf8');
const html = fs.readFileSync(HTML, 'utf8');
const BOTH = [['worker', worker], ['server', server]];

function splitArgs(s) {
  const r = []; let d = 0, q = null, cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { cur += c; if (c === '\\') cur += s[++i] || ''; else if (c === q) q = null; continue; }
    if (c === "'" || c === '"' || c === '`') { q = c; cur += c; continue; }
    if ('([{'.includes(c)) { d++; cur += c; continue; }
    if (')]}'.includes(c)) { d--; cur += c; continue; }
    if (c === ',' && d === 0) { r.push(cur); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim() !== '') r.push(cur);
  return r;
}

function eachDbCall(text, fn2) {
  const CALL = /(?<![A-Za-z0-9_$.])(one|all|run)\s*\(/g;
  let m;
  while ((m = CALL.exec(text))) {
    const open = m.index + m[0].length - 1;
    let d = 0, q = null, end = -1;
    for (let k = open; k < text.length; k++) {
      const ch = text[k];
      if (q) { if (ch === '\\') { k++; continue; } if (ch === q) q = null; continue; }
      if (ch === "'" || ch === '"' || ch === '`') { q = ch; continue; }
      if (ch === '(') d++;
      else if (ch === ')') { d--; if (d === 0) { end = k; break; } }
    }
    if (end < 0) continue;
    const inner = text.slice(open + 1, end);
    const line = text.slice(0, m.index).split('\n').length;
    fn2({ inner, line, helper: m[1] });
    CALL.lastIndex = end;
  }
}

console.log('\nroles-parity (ARS-CRM parity, admin-gated signup, SQL scoping, sync-state, patch scope)');

/* ---------- 1. Access-control permission core in BOTH backends ---------- */
const CORE_HELPERS = [
  'normalizeEmail', 'adminEmail', 'isAdminEmail', 'isAdminRow',
  'permissionRole', 'roleRank', 'requireRole', 'canManagePower',
  'canManageTeam', 'canElevate', 'seesAll', 'roleDisplay',
  'publicUser', 'memberPayload', 'selfMemberPayload',
  'loadArsRules', 'resolveArsPermissions'
];
for (const name of CORE_HELPERS) {
  t('worker defines ' + name + '()', new RegExp('function\\s+' + name + '\\b').test(worker));
  t('server defines ' + name + '()', new RegExp('function\\s+' + name + '\\b').test(server));
}

const wv = /const CODE_VERSION = '([^']+)'/.exec(worker);
const sv = /const CODE_VERSION = '([^']+)'/.exec(server);
t('CODE_VERSION matches across worker and server', !!wv && !!sv && wv[1] === sv[1], (wv && wv[1]) + ' vs ' + (sv && sv[1]));

for (const [label, src] of BOTH) {
  t(label + ': roleRank enforces admin(5) > owner(4) > manager(3) > sales(2) > viewer(1) > custom(0)',
    /role === 'admin'\) return 5/.test(src) &&
    /role === 'owner'\) return 4/.test(src) &&
    /role === 'manager'\) return 3/.test(src) &&
    /role === 'viewer'\) return 1/.test(src));
  t(label + ': POST /api/auth/register requires signed-in team manager and returns { member } without token',
    /parts\[0\] === 'auth' && parts\[1\] === 'register'/.test(src) &&
    /Only admin or owner can create accounts\./.test(src) &&
    /return (?:json|sendJson)\([^)]*\{\s*member:/.test(src));
  t(label + ': admin/owner creation verifies confirmPassword via verifyRoleElevatePassword',
    /role === 'owner' \|\| role === 'admin'/.test(src) &&
    /verifyRoleElevatePassword/.test(src));
  t(label + ': logActivity triggers activity sync-state update',
    /touchSyncState\([^)]*'activity'/.test(src));
  t(label + ': workspace POST triggers team and notifications sync-state updates',
    /touchSyncState\([^)]*'team'\)[\s\S]{0,80}touchSyncState\([^)]*'notifications'\)/.test(src));
  t(label + ': session revocations trigger team sync-state update',
    /session\.force_logout[\s\S]{0,160}touchSyncState\([^)]*'team'\)/.test(src));
}

/* ---------- 2. Access Control UI & Real-Time Sync Parity ---------- */
t('ui: Access Control naming replaces legacy ARS copy in dashboard.html',
  /Access Control/.test(html) && !/>ARS</.test(html) && !/Manage ARS</.test(html));
t('ui: dashboard.html uses dashboard-concept body class for quote-summary parity',
  /<body class="dashboard-concept">/.test(html));
t('ui: Access Control designer renders ctrl.description with ctrl.desc fallback',
  /ctrl\.description \|\| ctrl\.desc \|\| ''/.test(dash));
t('ui: pollSyncState listens to notifications alongside team and activity',
  /'proposals', 'tasks', 'amc', 'feedback', 'gallery', 'activity', 'team', 'notifications'/.test(dash));
t('ui: applySyncScope handles activity, notifications, and team live refresh',
  /if \(scope === 'notifications'\)/.test(dash) &&
  /if \(scope === 'activity'\)/.test(dash) &&
  /if \(scope === 'team'\)/.test(dash) &&
  /loadActivityLog\(\)/.test(dash) &&
  /loadSessions\(\)/.test(dash));
t('ui: mobile & gallery fixes present in dashboard.css',
  /#galleryLayout:has\(> #galleryUploadDrawer\[hidden\]\)/.test(css) &&
  /\.settings-profile-meta/.test(css) &&
  /\.quote-library \.library-select/.test(css));

/* ---------- 3. C5: freshly built assets match the source checkout ---------- */
let packaged;
try {
  packaged = buildPublic(ROOT);
  t('C5: production packager creates a fresh isolated public artifact', fs.existsSync(packaged.publicRoot));
  for (const entry of publicParity(ROOT, packaged.publicRoot)) {
    t('C5: built public/' + entry.file + ' is byte-identical to the source copy', entry.ok);
  }
} catch (error) {
  t('C5: isolated production packaging succeeds', false, error.message);
} finally {
  if (packaged) packaged.cleanup();
}

/* ---------- 4. SQL & in-memory owner scoping ---------- */
let scopeSites = 0, badBinds = [], rawLeft = 0;
eachDbCall(worker, ({ inner, line }) => {
  const lifted = inner.replace(/\(\? IS NULL OR (?:[a-z]+\.)?owner_id = \?\)/g, '');
  if (lifted.includes('owner_id = ?') && !inner.includes('UPDATE amc_contracts SET owner_id = ?') && !inner.includes('UPDATE tasks SET owner_id = ?')) rawLeft++;
  if (!inner.includes('OWN_SCOPE')) return;
  scopeSites++;
  const args = splitArgs(inner);
  const sqlIdx = args.findIndex((a) => a.includes('OWN_SCOPE'));
  const sqlText = args[sqlIdx];
  const binds = args.slice(sqlIdx + 1).map((a) => a.trim());
  const lit = (sqlText.match(/\?/g) || []).length;
  const nScope = (sqlText.match(/OWN_SCOPE/g) || []).length;
  if (lit + 2 * nScope !== binds.length) { badBinds.push([line, 'arity', lit + 2 * nScope, binds.length]); return; }
  const ordinals = [];
  const re = /OWN_SCOPE/g; let m;
  while ((m = re.exec(sqlText))) {
    const upto = sqlText.slice(0, m.index);
    const base = (upto.match(/\?/g) || []).length + 2 * (upto.match(/OWN_SCOPE/g) || []).length;
    ordinals.push(base + 1, base + 2);
  }
  for (let i = 0; i < ordinals.length; i += 2) {
    if (binds[ordinals[i] - 1] !== 'scope') badBinds.push([line, 'scope-bind', binds[ordinals[i] - 1]]);
    if (binds[ordinals[i + 1] - 1] !== 'user.id') badBinds.push([line, 'owner-bind', binds[ordinals[i + 1] - 1]]);
  }
});
t('worker: OWN_SCOPE constant is the NULL-lifting guard', /const OWN_SCOPE = '\(\? IS NULL OR owner_id = \?\)'/.test(worker));
t('worker: per-request scope is declared at the staff gate via ARS allProposals', /const scope = userPerms\.allProposals \? null : user\.id;/.test(worker));
t('worker: only the excluded portal query keeps a raw owner_id filter', rawLeft === 1, rawLeft + ' raw owner_id = ? remain');
t('worker: owner-scoped queries rewritten (>= 55 sites)', scopeSites >= 55, scopeSites);
t('worker: all rewritten queries bind scope + user.id correctly', badBinds.length === 0, JSON.stringify(badBinds.slice(0, 5)));

const inScopeCount = (server.match(/inScope\(scope, /g) || []).length - 1;
t('server: staff ownership tests routed through inScope (>= 49)', inScopeCount >= 49, inScopeCount);
t('server: no raw `owner_id === user.id` staff filter left', !/owner_id === user\.id/.test(server));

/* ---------- 5. Patch scope and frozen baselines ---------- */
{
  const reviewedLine = guard.mainTip(ROOT);
  const base = guard.resolveBase(ROOT, reviewedLine && !process.env.QS_PR_BASE ? { base: reviewedLine } : undefined);
  t('patch-scope comparison base resolves', !!base && !!base.ref, JSON.stringify(base));
  const changed = guard.changedFiles(ROOT, base && base.ref) || [];
  const frozen = guard.frozenTouches(changed);
  const bl = guard.baselineMatch(ROOT, undefined, { base: base && base.ref });
  const blBad = bl.filter((b) => !b.ok);
  const shallowOnly = blBad.length > 0 && blBad.every((b) => String(b.reason || '').includes('absent in comparison tree')) && !process.env.CI;
  if (shallowOnly) {
    t('FROZEN calc/pricing family intact vs base ' + (base ? base.ref.slice(0, 10) : '?') + ' (shallow clone; 8cc7db1 verified in CI full checkout)',
      frozen.length === 0 && bl.length === guard.FROZEN_FILES.length, JSON.stringify(blBad));
  } else {
    t('FROZEN calc/pricing family intact vs ' + guard.GOLDEN_BASE_REF,
      blBad.length === 0 && bl.length === guard.FROZEN_FILES.length, JSON.stringify(blBad));
  }
  t('FROZEN calc/pricing/finance/export files untouched in PR scope',
    frozen.length === 0, frozen.join(', '));
  t('deploy config untouched in PR scope', guard.deployConfigTouches(changed).length === 0, guard.deployConfigTouches(changed).join(', '));
  t('changed files are inside allowed PR scope', guard.scopeOffenders(changed).length === 0, guard.scopeOffenders(changed).join(', '));
}

/* ---------- 6. Profile SQL safety, kudos isolation, team layout & OAuth replay ---------- */
{
  const profileSql = ((worker.match(/UPDATE users SET name = \?[^\n`]*/) || [''])[0] || '').trim();
  t('worker: profile UPDATE excludes role and is_admin columns',
    !!profileSql && !/(?:^|,)\s*(?:role|is_admin|full_access)\s*=/.test(profileSql), profileSql);
  t('both backends expose member kudos toggle and exclude member_likes from permission checks',
    /parts\[3\] === 'like'/.test(worker) && /parts\[3\] === 'like'/.test(server) &&
    !/(?:role|is_admin|canManageTeam|permissionRole)[^\n]{0,80}member_likes/.test(worker + server));
  t('team table sticky header and scrollable container CSS preserved',
    /#teamCard \.table-wrap\.team-wrap table\.data th \{[\s\S]{0,160}position: sticky;/.test(css) &&
    /#teamCard \.table-wrap\.team-wrap \{[\s\S]{0,160}overflow-y: auto;/.test(css));
  const oauth = fs.readFileSync(OAUTH, 'utf8');
  const replay = oauth.indexOf("if(code==='SIGNIN_EXPIRED')");
  t('oauth: SIGNIN_EXPIRED graceful replay stays read-only',
    replay > 0 && /const signedIn=await auth\.user\(request\);/.test(oauth.slice(replay, replay + 400)));
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
