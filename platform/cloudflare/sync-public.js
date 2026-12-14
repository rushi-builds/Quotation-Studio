/* Sync repo front-end into ./public for Workers Assets (Windows + Mac + Linux). */
'use strict';
const fs = require('fs');
const path = require('path');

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
  'index.html', 'dashboard.html', 'quotation.html',
  'portal.html', 'feedback-preview.html', 'share.html', 'gallery.html', 'oauth-complete.html',
  'field.html', 'manifest.webmanifest', 'sw.js'
];
for (const f of files) {
  const src = path.join(ROOT, f);
  if (fs.existsSync(src)) copyFile(src, path.join(PUB, f));
}
copyDir(path.join(ROOT, 'assets'), path.join(PUB, 'assets'));

/* Stamp a fresh build id into the dashboard footer on every build so the
   version line always reflects what is actually deployed. */
const BUILD_ID = (process.env.QS_BUILD_ID || new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 13)).toUpperCase();
for (const name of ['dashboard.html']) {
  const p = path.join(PUB, name);
  if (!fs.existsSync(p)) continue;
  const html = fs.readFileSync(p, 'utf8').replace(/<span class="build-label">[^<]*<\/span>/, '<span class="build-label">BUILD · ' + BUILD_ID + '</span>');
  fs.writeFileSync(p, html, 'utf8');
}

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
  '/assets/*\n' +
  '  Cache-Control: public, max-age=0, must-revalidate\n' +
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
