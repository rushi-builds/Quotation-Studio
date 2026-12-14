/* The field app's build stamp, as the production packager writes it.

   A phone compares the stamp in the page it runs with the one the server
   sends, and reloads when they differ. So the stamp has to move with the field
   app and with nothing else, be the same in the page and in the service
   worker, and never reach the source files. On 14 December 2026 the stamp
   lived in a counter on one laptop: the copy built from this repository had no
   stamp at all, and the field app on the live site changed with whichever copy
   was deployed last.

   Everything here is built in a temporary copy. The repository's own public/
   folder and source files are not touched. */
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const { execFileSync } = require('child_process');
const { buildPublic } = require('./public-package.cjs');
const live = require('../scripts/check-live.cjs');

const root = path.resolve(__dirname, '..');
const FIELD_INPUTS = ['field.html', 'sw.js', 'manifest.webmanifest'];
const FIELD_FILES = ['field.html', 'assets/js/field.js', 'assets/css/field.css', 'sw.js'];
const META = /<meta name="app-build" content="([^"]*)">/;
const BADGE = /<span id="appBuild"[^>]*>([^<]*)<\/span>/;

let passed = 0;
function check(name, condition) { assert.ok(condition, name); passed++; console.log('  ok - ' + name); }
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const lf = (text) => text.replace(/\r\n/g, '\n');

function stampsOf(publicRoot) {
  const html = read(publicRoot, 'field.html');
  const sw = read(publicRoot, 'sw.js');
  return {
    meta: (META.exec(html) || [])[1],
    badge: (BADGE.exec(html) || [])[1],
    worker: (/var BUILD = '([^']*)';/.exec(sw) || [])[1],
    html,
    sw
  };
}
function rebuild(workspace) {
  execFileSync(process.execPath, [path.join(workspace, 'platform/cloudflare/sync-public.js')], {
    cwd: workspace, encoding: 'utf8', timeout: 30000
  });
  return stampsOf(path.join(workspace, 'platform/cloudflare/public'));
}
function allThreeAgree(s) { return Boolean(s.meta) && s.badge === s.meta && s.worker === s.meta; }

const builds = [];
try {
  const sourceHtml = lf(read(root, 'field.html'));
  const sourceSw = lf(read(root, 'sw.js'));
  const version = (META.exec(sourceHtml) || [])[1] || '';

  check('source page carries a plain version and no hash', /^v\d+\.\d+$/.test(version));
  check('source badge shows the same version as the meta', (BADGE.exec(sourceHtml) || [])[1] === version);
  check('source service worker carries the placeholder exactly once', sourceSw.split('__FIELD_BUILD__').length === 2);
  check('the page reads its own stamp from the meta', /meta\[name="app-build"\]/.test(read(root, 'assets/js/field.js')));

  const fixture = buildPublic(root, { extra: FIELD_INPUTS });
  builds.push(fixture);
  const first = stampsOf(fixture.publicRoot);

  check('built page is stamped version-hash',
    first.meta === version + '-' + (first.meta || '').slice(-6) && /^[0-9a-f]{6}$/.test((first.meta || '').slice(-6)));
  check('badge and service worker carry the same stamp as the meta', allThreeAgree(first));
  check('no placeholder reaches the package', !first.sw.includes('__FIELD_BUILD__') && !first.html.includes('__FIELD_BUILD__'));
  check('cache name moves with the stamp', first.sw.includes("var CACHE = 'ktm-field-v5-' + BUILD;"));
  check('the build does not write into the source files',
    lf(read(fixture.workspace, 'field.html')) === sourceHtml && lf(read(fixture.workspace, 'sw.js')) === sourceSw);
  check('the stamp is the only difference between the built page and its source',
    first.html.split(first.meta).join(version) === sourceHtml);
  check('the stamp is the only difference between the built worker and its source',
    first.sw.split(first.meta).join('__FIELD_BUILD__') === sourceSw);

  /* scripts/check-live.cjs compares production with this checkout. It has to
     expect the stamped page, or it would call every healthy deploy stale. */
  check('live check works out the same stamp', live.fieldBuildStamp(root) === first.meta);
  check('live check reproduces the built page byte for byte', live.stampFieldHtml(read(root, 'field.html'), first.meta) === first.html);
  check('live check reproduces the built service worker byte for byte', live.stampServiceWorker(read(root, 'sw.js'), first.meta) === first.sw);
  check('live check covers the field page, its code and its service worker',
    ['field.html', 'assets/js/field.js', 'assets/css/field.css', 'sw.js'].every((f) => live.FILES.includes(f)));
  check('live check reads the cache header of the field script and stylesheet',
    live.FIELD_NO_REUSE.join() === 'assets/js/field.js,assets/css/field.css');
  /* What a phone may do with each header. The second line is what Cloudflare
     sent for the field script before the "! " lines: it asks the server, but
     only because no-cache outranks the rest. */
  const asks = ['no-cache', 'public, max-age=300, stale-while-revalidate=86400, no-cache',
    'no-store, no-cache, must-revalidate', 'public, max-age=0, must-revalidate'];
  const reuses = ['', 'public, max-age=300, stale-while-revalidate=86400', 'public, max-age=86400',
    'max-age=0, stale-while-revalidate=60', 'public'];
  check('live check knows which headers make a phone ask the server',
    asks.every((h) => !live.reusableWithoutAsking(h)) && reuses.every((h) => live.reusableWithoutAsking(h)));

  check('a second build of the same files gives the same stamp', rebuild(fixture.workspace).meta === first.meta);

  /* Other pages merge many times a day. None of that may reload a phone. */
  fs.appendFileSync(path.join(fixture.workspace, 'index.html'), '\n<!-- another page changed -->\n');
  fs.appendFileSync(path.join(fixture.workspace, 'quotation.html'), '\n<!-- another page changed -->\n');
  fs.appendFileSync(path.join(fixture.workspace, 'assets/js/dashboard.js'), '\n/* another page changed */\n');
  fs.appendFileSync(path.join(fixture.workspace, 'assets/css/dashboard.css'), '\n/* another page changed */\n');
  check('changes to other pages leave the stamp alone', rebuild(fixture.workspace).meta === first.meta);

  /* A Windows checkout hands the packager CRLF files; the Linux build gets LF. */
  for (const file of FIELD_FILES) {
    const p = path.join(fixture.workspace, file);
    fs.writeFileSync(p, lf(fs.readFileSync(p, 'utf8')).replace(/\n/g, '\r\n'));
  }
  const windows = rebuild(fixture.workspace);
  check('CRLF line endings leave the stamp alone', windows.meta === first.meta && allThreeAgree(windows));
  check('CRLF sources still ship LF files', !windows.html.includes('\r') && !windows.sw.includes('\r'));
  for (const file of FIELD_FILES) {
    const p = path.join(fixture.workspace, file);
    fs.writeFileSync(p, lf(fs.readFileSync(p, 'utf8')));
  }

  const seen = new Set([first.meta]);
  for (const file of FIELD_FILES) {
    const p = path.join(fixture.workspace, file);
    const before = fs.readFileSync(p, 'utf8');
    fs.writeFileSync(p, before + (file.endsWith('.html') ? '\n<!-- field app changed -->\n' : '\n/* field app changed */\n'));
    const moved = rebuild(fixture.workspace);
    check('a change to ' + file + ' moves the stamp', !seen.has(moved.meta) && allThreeAgree(moved) && moved.meta.startsWith(version + '-'));
    seen.add(moved.meta);
    fs.writeFileSync(p, before);
  }
  check('putting the files back gives the first stamp again', rebuild(fixture.workspace).meta === first.meta);

  const pagePath = path.join(fixture.workspace, 'field.html');
  fs.writeFileSync(pagePath, fs.readFileSync(pagePath, 'utf8').split(version).join('v9.99'));
  const bumped = rebuild(fixture.workspace);
  check('a higher version number shows in the stamp', /^v9\.99-[0-9a-f]{6}$/.test(bumped.meta || '') && allThreeAgree(bumped));

  /* Cloudflare joins the values of every rule that matches a file. Without the
     "! " line the field script goes out as "public, max-age=300,
     stale-while-revalidate=86400, no-cache": two answers in one header. The
     "! " line only removes what a rule above it has set. */
  const headers = read(fixture.publicRoot, '_headers');
  const assetsRule = headers.indexOf('\n/assets/*\n');
  for (const file of ['/assets/js/field.js', '/assets/css/field.css']) {
    const block = '\n' + file + '\n  ! Cache-Control\n  Cache-Control: no-cache\n';
    check(file + ' is checked with the server on every load', headers.includes(block));
    check(file + ' drops the caching of /assets/* instead of adding to it', assetsRule > -1 && headers.indexOf(block) > assetsRule);
  }
  check('other assets keep their caching',
    headers.includes('\n/assets/*\n  Cache-Control: public, max-age=300, stale-while-revalidate=86400\n') &&
    headers.includes('\n/assets/images/*\n  Cache-Control: public, max-age=86400, stale-while-revalidate=86400\n') &&
    headers.includes('\n/assets/vendor/*\n  Cache-Control: public, max-age=604800, stale-while-revalidate=86400\n'));
  check('pages are still revalidated', headers.includes('\n/*.html\n  Cache-Control: public, max-age=0, must-revalidate\n'));

  /* The default fixture has no field app. The stamp must stay out of its way. */
  const plain = buildPublic(root);
  builds.push(plain);
  check('a package without the field app still builds',
    /Synced public/.test(plain.log) && !fs.existsSync(path.join(plain.publicRoot, 'field.html')));
} finally {
  for (const result of builds.reverse()) result.cleanup();
}
check('all temporary build folders removed', builds.every((result) => !fs.existsSync(result.workspace)));
console.log(`RESULT: ${passed} passed, 0 failed`);
