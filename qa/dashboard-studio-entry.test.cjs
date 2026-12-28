'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

const html = read('dashboard.html');
const dashboard = read('assets/js/dashboard.js');
const home = read('assets/js/dashboard-home.js');

assert.match(html, /id="sideOpenStudioLink" href="quotation\.html\?new=1"/,
  'sidebar Open quotation studio must have a blank-route fallback');
assert.match(dashboard, /function openBlankStudio\(\)[\s\S]*?sessionStorage\.removeItem\('qs\.cloudOpenId'\)[\s\S]*?sessionStorage\.removeItem\('qs\.cloudOpenSeed'\)[\s\S]*?window\.location\.href = 'quotation\.html\?new=1'/,
  'workspace shortcut must clear stale cloud handoff and open a fresh canvas');
assert.match(dashboard, /openStudio: \(\) => openBlankStudio\(\)/,
  'home/dashboard commands must use the blank Studio route');
assert.doesNotMatch(dashboard, /openLatestInStudio/,
  'generic Studio entry must not silently reopen the last quotation');
assert.match(dashboard, /function openInStudio\(id, seedProposal\)[\s\S]*?quotation\.html\?cloud=/,
  'an explicitly chosen quotation must still open its cloud record for editing');
assert.match(dashboard, /btnNewFromHome'\)\.addEventListener\('click', createBlankAndOpen\)/,
  'the explicit New quotation action must still create a cloud draft');
assert.match(home, /Blank editor[^\n]+quotation\.html\?new=1/,
  'command-palette fallback must also open the blank route');

console.log('PASS: generic Dashboard Studio entry opens a clean canvas; explicit New/Edit workflows remain separate.');
