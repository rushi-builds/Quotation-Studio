/* Sync repo front-end into ./public for Workers Assets (Windows + Mac + Linux). */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const HERE = __dirname;
const ROOT = path.resolve(HERE, '../..');
fs.writeFileSync(path.join(ROOT,'platform/studio-knowledge.mjs'),require('../../scripts/build-assistant-knowledge.cjs').generate());
/* The Worker's project catalogue is generated from the gallery's own list. */
require('../../scripts/build-gallery-catalog.cjs');
const PUB = path.join(HERE, 'public');

function rm(p) {
  if (!fs.existsSync(p)) return;
  fs.rmSync(p, { recursive: true, force: true });
}
function mkdir(p) {
  fs.mkdirSync(p, { recursive: true });
}
const TEXT_EXT = /\.(html?|css|m?js|cjs|json|txt|svg|xml|map|csv|webmanifest)$/i;
function copyFile(src, dest) {
  mkdir(path.dirname(dest));
  /* A Windows checkout (core.autocrlf=true) hands us CRLF files, while every
     committed blob is LF and Workers Builds (Linux) ships LF. Normalise text
     assets to LF on copy so a local `wrangler deploy` is byte-identical to CI
     instead of shipping platform-specific line endings. Binary files
     (images, fonts, wasm) are copied untouched. */
  if (TEXT_EXT.test(src)) {
    const text = fs.readFileSync(src, 'utf8').replace(/\r\n/g, '\n');
    fs.writeFileSync(dest, text, 'utf8');
  } else {
    fs.copyFileSync(src, dest);
  }
}
function copyDir(src, dest) {
  if (!fs.existsSync(src)) return;
  mkdir(dest);
  for (const name of fs.readdirSync(src)) {
    if (name === 'node_modules' || name === '.git') continue;
    const s = path.join(src, name);
    const d = path.join(dest, name);
    const st = fs.statSync(s);
    if (st.isDirectory()) copyDir(s, d);
    else copyFile(s, d);
  }
}

rm(PUB);
mkdir(path.join(PUB, 'assets'));

const files = [
  'favicon.ico', 'index.html', 'dashboard.html', 'quotation.html',
  'portal.html', 'feedback-preview.html', 'share.html', 'gallery.html', 'oauth-complete.html',
  'field.html', 'manifest.webmanifest', 'sw.js'
];
for (const f of files) {
  const src = path.join(ROOT, f);
  if (fs.existsSync(src)) copyFile(src, path.join(PUB, f));
}
copyDir(path.join(ROOT, 'assets'), path.join(PUB, 'assets'));
/* The field app carries one build stamp. Phones reload when it changes, so it
   must change only with the field app itself: the version in field.html plus a
   short hash of the four field files. Other pages merge all day and never
   move it, and no timestamp or counter can drift between two builds. */
function fieldBuild() {
  const metaPath = path.join(PUB, 'field.html');
  const swPath = path.join(PUB, 'sw.js');
  /* qa/public-package.cjs builds a package without the field app: skip it. */
  if (!fs.existsSync(metaPath) || !fs.existsSync(swPath)) return null;
  const parts = [
    path.join(ROOT, 'field.html'),
    path.join(ROOT, 'assets/js/field.js'),
    path.join(ROOT, 'assets/css/field.css'),
    path.join(ROOT, 'sw.js')
  ];
  const hash = crypto.createHash('sha1');
  for (const p of parts) {
    /* A Windows checkout and the Linux build are the same app, so the stamp
       ignores CR: line endings must never move it. */
    const body = fs.existsSync(p) ? fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') : '';
    hash.update(body, 'utf8');
    hash.update('|');
  }
  const meta = fs.readFileSync(metaPath, 'utf8');
  const found = /<meta name="app-build" content="([^"]+)">/.exec(meta);
  const base = (found && found[1] ? found[1] : 'v0').split('-')[0];
  return base + '-' + hash.digest('hex').slice(0, 6);
}

function stampFieldBuild() {
  try {
    const value = fieldBuild();
    if (!value) return;
    const metaPath = path.join(PUB, 'field.html');
    const html = fs.readFileSync(metaPath, 'utf8')
      .replace(/(<meta name="app-build" content=")[^"]*(")/, '$1' + value + '$2')
      .replace(/(<span id="appBuild"[^>]*>)[^<]*(<\/span>)/, '$1' + value + '$2');
    fs.writeFileSync(metaPath, html, 'utf8');
    const swPath = path.join(PUB, 'sw.js');
    const sw = fs.readFileSync(swPath, 'utf8').split('__FIELD_BUILD__').join(value);
    fs.writeFileSync(swPath, sw, 'utf8');
  } catch (_) { /* the stamp is a nicety: never break a build over it */ }
}

stampFieldBuild();


/* Workers Static Assets honours a Pages-style _headers file. Portal links
   carry ?t= bearer tokens: never send them as Referer to third parties, and
   never let browsers MIME-sniff responses. frame-ancestors is intentionally
   omitted so the app keeps working inside preview iframes; cross-site API
   mutations are blocked by the Worker's own Origin check instead. */
fs.writeFileSync(path.join(PUB, '_headers'),
  '/*\n' +
  '  X-Content-Type-Options: nosniff\n' +
  '  Referrer-Policy: no-referrer\n' +
  '/*.html\n' +
  '  Cache-Control: public, max-age=0, must-revalidate\n' +
  '/assets/vendor/*\n' +
  '  Cache-Control: public, max-age=604800, stale-while-revalidate=86400\n' +
  '/assets/fonts/*\n' +
  '  Cache-Control: public, max-age=604800, stale-while-revalidate=86400\n' +
  '/assets/images/*\n' +
  '  Cache-Control: public, max-age=86400, stale-while-revalidate=86400\n' +
  '/assets/*\n' +
  '  Cache-Control: public, max-age=300, stale-while-revalidate=86400\n' +
  /* The field app's script and stylesheet are checked with the server on every
     load, so a phone never runs a new page with an older script. When two rules
     match one file their values are joined into one header, so the value from
     /assets/* is taken off first ("! "). That only works below that rule. */
  '/assets/js/field.js\n' +
  '  ! Cache-Control\n' +
  '  Cache-Control: no-cache\n' +
  '/assets/css/field.css\n' +
  '  ! Cache-Control\n' +
  '  Cache-Control: no-cache\n' +
  '/\n' +
  '  Cache-Control: public, max-age=0, must-revalidate\n');

function countFiles(dir) {
  let n = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) n += countFiles(p);
    else n += 1;
  }
  return n;
}
console.log('Synced public/ from repo root (' + countFiles(PUB) + ' files)');
