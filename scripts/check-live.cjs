/* Is production serving the code in this checkout?

   The Worker also serves the front end (platform/cloudflare/wrangler.git.toml:
   [assets] run_worker_first), so a failed build does not break the site - it
   freezes it. The old version keeps running, the dashboard keeps showing the
   last good deployment as "success", and nobody notices until a customer sees
   last month's page. That is exactly what happened between PR #43 and PR #46:
   every Workers Builds check was red and the site was serving older bytes.

   This compares the bytes production actually serves against the bytes in the
   working tree, file by file, and says which is which.

     node scripts/check-live.cjs                      # check the live origin
     node scripts/check-live.cjs --origin http://127.0.0.1:8080   # check a local server

   Exit codes: 0 = everything matches, 1 = production is stale, 2 = could not
   reach production (a network failure is NOT reported as "stale").
*/
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DEFAULT_ORIGIN = 'https://cloud.ktmenergyexperts.co.in';

/* The files that decide what a customer sees and what a price works out to.
   Add to this list rather than running the whole tree: a check that fetches 200
   files will be deleted the first time it is slow. */
const FILES = [
  'index.html',
  'dashboard.html',
  'field.html',
  'gallery.html',
  'quotation.html',
  'assets/js/dashboard.js',
  'assets/css/dashboard.css',
  'assets/js/field.js',
  'assets/css/field.css',
  'sw.js',
  'assets/js/estimate-calculator.js',
  'assets/js/equipment.js',
  'assets/js/finance.js',
  'assets/js/state.js'
];

/* Two files are not served byte for byte: field.html and sw.js. The packager
   (platform/cloudflare/sync-public.js, fieldBuild) writes the field app's build
   stamp into the copies it ships: the version in the page plus a short hash of
   the four field files. Phones compare that stamp with the server and load the
   new version when it changes. The same sum is done here, so the copies this
   checkout would ship can be compared like any other file.
   qa/field-build-stamp.test.cjs fails when the two stop agreeing. */
const FIELD_STAMP_FILES = ['field.html', 'assets/js/field.js', 'assets/css/field.css', 'sw.js'];
const FIELD_META_RE = /(<meta name="app-build" content=")([^"]*)(">)/;
const FIELD_BADGE_RE = /(<span id="appBuild"[^>]*>)[^<]*(<\/span>)/;
const FIELD_PLACEHOLDER = '__FIELD_BUILD__';

function fieldBuildStamp(root) {
  const base = root || ROOT;
  const hash = crypto.createHash('sha1');
  for (const file of FIELD_STAMP_FILES) {
    const p = path.join(base, file);
    hash.update(fs.existsSync(p) ? fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') : '', 'utf8');
    hash.update('|');
  }
  const page = path.join(base, 'field.html');
  const found = fs.existsSync(page) ? FIELD_META_RE.exec(fs.readFileSync(page, 'utf8')) : null;
  return ((found && found[2]) || 'v0').split('-')[0] + '-' + hash.digest('hex').slice(0, 6);
}

function stampFieldHtml(text, stamp) {
  return String(text).replace(/\r\n/g, '\n')
    .replace(FIELD_META_RE, '$1' + stamp + '$3')
    .replace(FIELD_BADGE_RE, '$1' + stamp + '$2');
}

function stampServiceWorker(text, stamp) {
  return String(text).replace(/\r\n/g, '\n').split(FIELD_PLACEHOLDER).join(stamp);
}

/* The copy of a file that a deploy ships, or null when it ships as it is. */
function shippedCopy(file, bytes, stamp) {
  if (file === 'field.html') return Buffer.from(stampFieldHtml(bytes.toString('utf8'), stamp), 'utf8');
  if (file === 'sw.js') return Buffer.from(stampServiceWorker(bytes.toString('utf8'), stamp), 'utf8');
  return null;
}

/* The field page is fetched fresh on every open. Its script and stylesheet
   have no version in their address, so they must be checked with the server on
   every load as well: a phone that reuses a stored copy runs the new page with
   the old script. Only the response header of production can show that. */
const FIELD_NO_REUSE = ['assets/js/field.js', 'assets/css/field.css'];

function reusableWithoutAsking(cacheControl) {
  const cc = String(cacheControl || '').toLowerCase();
  if (!cc.trim()) return true;
  if (/(^|[\s,])no-(cache|store)([\s,]|$)/.test(cc)) return false;
  const age = /max-age=(\d+)/.exec(cc);
  return !age || Number(age[1]) > 0 || /stale-while-revalidate=[1-9]/.test(cc);
}

function argv(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const origin = (argv('origin', process.env.LIVE_ORIGIN || DEFAULT_ORIGIN)).replace(/\/+$/, '');
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function isLocalHost(hostname) {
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

async function verifyHttpsEnforcement(httpsOrigin) {
  let u;
  try { u = new URL(httpsOrigin); } catch (_) { return { skipped: true }; }
  if (u.protocol !== 'https:' || isLocalHost(u.hostname)) return { skipped: true };
  const httpRoot = 'http://' + u.host + '/';
  const httpsRoot = 'https://' + u.host + '/';
  try {
    const httpRes = await fetch(httpRoot, { redirect: 'manual', cache: 'no-store' });
    const loc = String(httpRes.headers.get('location') || '');
    if ((httpRes.status !== 301 && httpRes.status !== 308) || !loc.startsWith('https://' + u.host)) {
      return {
        ok: false,
        reason: 'HTTP -> HTTPS redirect missing on ' + httpRoot + ' (status ' + httpRes.status + ', location ' + (loc || '<none>') + ')'
      };
    }
    const httpsRes = await fetch(httpsRoot, { redirect: 'manual', cache: 'no-store' });
    const hsts = String(httpsRes.headers.get('strict-transport-security') || '');
    if (!/max-age=\d+/i.test(hsts)) {
      return {
        ok: false,
        reason: 'Strict-Transport-Security missing on ' + httpsRoot
      };
    }
    return { ok: true, redirectStatus: httpRes.status, location: loc, hsts };
  } catch (e) {
    return { unreachable: true, reason: e && e.message };
  }
}

async function main() {
  console.log('live freshness — ' + origin);
  const rows = [];
  const cacheRows = [];
  let networkErrors = 0;

  const tlsCheck = await verifyHttpsEnforcement(origin);
  if (tlsCheck.ok) {
    console.log('  HTTPS OK        http -> ' + tlsCheck.redirectStatus + ' ' + tlsCheck.location + ' | HSTS ' + tlsCheck.hsts);
  } else if (!tlsCheck.skipped && !tlsCheck.unreachable) {
    console.log('  HTTPS FAIL      ' + tlsCheck.reason);
  }

  const fieldStamp = fieldBuildStamp(ROOT);
  let servesWorkingTree = false;
  try { servesWorkingTree = isLocalHost(new URL(origin).hostname); } catch (_) {}
  console.log('  field app build this checkout ships: ' + fieldStamp);

  for (const file of FILES) {
    const localPath = path.join(ROOT, file);
    if (!fs.existsSync(localPath)) {
      rows.push({ file, state: 'MISSING LOCALLY', local: '-', live: '-' });
      continue;
    }
    const bytes = fs.readFileSync(localPath);
    let local = sha(bytes);
    /* What may be served for this file. A stamped file goes out stamped; only
       a local server, which serves the working tree as it is, may send it bare. */
    const accepted = [local];
    const shipped = shippedCopy(file, bytes, fieldStamp);
    if (shipped) {
      if (!servesWorkingTree) accepted.length = 0;
      local = sha(shipped);
      accepted.push(local);
    }
    let live = '';
    try {
      /* The query string defeats a cached copy; static assets ignore it. */
      const res = await fetch(origin + '/' + file + '?live-check=' + Date.now(), {
        cache: 'no-store',
        redirect: 'follow',
        headers: { 'cache-control': 'no-cache' }
      });
      if (!res.ok) {
        rows.push({ file, state: 'HTTP ' + res.status, local: local.slice(0, 12), live: '-' });
        continue;
      }
      live = sha(Buffer.from(await res.arrayBuffer()));
      if (FIELD_NO_REUSE.includes(file)) {
        const cacheControl = res.headers.get('cache-control') || '';
        cacheRows.push({ file, cacheControl, ok: !reusableWithoutAsking(cacheControl) });
      }
    } catch (e) {
      networkErrors++;
      rows.push({ file, state: 'UNREACHABLE', local: local.slice(0, 12), live: '-' });
      continue;
    }
    rows.push({
      file,
      state: accepted.includes(live) ? 'FRESH' : 'STALE',
      local: (accepted.includes(live) ? live : local).slice(0, 12),
      live: live.slice(0, 12)
    });
  }

  const width = Math.max(...rows.map((r) => r.file.length));
  for (const r of rows) {
    console.log('  ' + r.state.padEnd(15) + r.file.padEnd(width + 2) + 'repo ' + r.local + '  live ' + r.live);
  }

  for (const c of cacheRows) {
    console.log('  ' + (c.ok ? 'ASKS SERVER' : 'REUSES COPY').padEnd(15) + c.file.padEnd(width + 2) + 'cache-control: ' + (c.cacheControl || '<none>'));
  }

  const stale = rows.filter((r) => r.state === 'STALE');
  const broken = rows.filter((r) => r.state !== 'FRESH' && r.state !== 'STALE');
  const tlsFailed = !tlsCheck.skipped && !tlsCheck.unreachable && !tlsCheck.ok;
  const reused = cacheRows.filter((c) => !c.ok);

  if (stale.length || broken.length || tlsFailed || reused.length) {
    console.log('');
    if (reused.length) {
      console.log('FIELD APP CACHE: ' + reused.length + ' field file(s) may be reused by a phone without asking the server.');
      console.log('        A phone can then run the new field page with an older script.');
      console.log('        The rule is written by platform/cloudflare/sync-public.js (_headers).');
    }
    if (tlsFailed) {
      console.log('HTTPS ENFORCEMENT FAILED: ' + tlsCheck.reason);
    }
    if (stale.length) {
      console.log('STALE: production is serving ' + stale.length + ' of ' + FILES.length + ' checked files from an older build.');
      console.log('        The Worker is up, so the site looks fine — it is simply not this code.');
      console.log('        The live site is built from main. If main has this code, look at the');
      console.log('        Cloudflare build of the last merge: docs/cloudflare-deploy.md.');
      console.log('        Never deploy a checkout that is behind main: it takes newer pages off the site.');
    }
    if (broken.length) console.log('INCOMPLETE: ' + broken.length + ' file(s) could not be compared (see the state column).');
    process.exitCode = (networkErrors === rows.length && !tlsFailed) ? 2 : 1;
    return;
  }

  console.log('\nFRESH: production is serving this checkout, file for file.');
}

if (require.main === module) {
  main().catch((e) => {
    console.error('live check failed:', e && e.message);
    process.exitCode = 2;
  });
}

module.exports = { FILES, FIELD_NO_REUSE, fieldBuildStamp, stampFieldHtml, stampServiceWorker, reusableWithoutAsking };
