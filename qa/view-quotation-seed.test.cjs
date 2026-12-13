/* ==========================================================================
   View quotation fix — verifies the storage contract the dashboard relies on.
   dashboard.html does NOT load model.js, so viewProposal seeds the proposal
   directly into localStorage['qstudio.proposal.<id>']. share.html (which DOES
   load model.js) reads it via window.Proposals.get(id). This test asserts that
   exact contract using the REAL model.js, so a "Proposal not found" cannot
   occur once the key is written. Run: node qa/view-quotation-seed.test.cjs
   ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function check(name, fn) { try { fn(); pass++; console.log('  ✓ ' + name); } catch (e) { fail++; console.error('  ✗ FAIL: ' + name + ' → ' + e.message); } }
const assert = require('node:assert/strict');

const dom = new JSDOM('<!DOCTYPE html><html><head></head><body></body></html>', {
  url: 'http://localhost/dashboard.html',
  runScripts: 'dangerously',
  beforeParse(w) { w.localStorage.clear(); }
});
const { window } = dom;
// Load model.js as a real <script> so `self` resolves to the window global, exactly
// as it does in share.html. This defines window.Proposals backed by localStorage.
const src = fs.readFileSync(path.join(ROOT, 'assets/js/model.js'), 'utf8');
const script = window.document.createElement('script');
script.textContent = src;
window.document.head.appendChild(script);

const ID = 'qs_test_view_proposal';
const sample = { id: ID, status: 'ready', version: '1.0', form: { custName: 'Asha Patil', capacity: '6', propRef: 'KTM/2026/Solar/042' }, content: null, projectImages: null };

console.log('- Storage contract for View quotation -');
check('window.Proposals is defined (as it is in share.html)', () => assert.ok(window.Proposals && typeof window.Proposals.get === 'function'));

check('seeding localStorage[qstudio.proposal.<id>] makes Proposals.get(id) resolve it', () => {
  // This is precisely what dashboard.js viewProposal() does.
  window.localStorage.setItem('qstudio.proposal.' + ID, JSON.stringify(sample));
  const got = window.Proposals.get(ID);
  assert.ok(got, 'proposal should be found');
  assert.equal(got.form.custName, 'Asha Patil', 'customer name should round-trip');
  assert.equal(got.status, 'ready');
});

check('share.html boot would NOT show "Proposal not found" for this seed', () => {
  const blob = window.Proposals.get(ID);
  // share.js boot(): const blob = id ? window.Proposals.get(id) : null; if (!blob) { ... 'Proposal not found' }
  assert.ok(blob, 'blob present → viewer renders instead of "Proposal not found"');
  assert.equal(blob.form && typeof blob.form === 'object' && Object.keys(blob.form).length > 0, true);
});

check('a missing seed yields the "Proposal not found" branch (regression guard)', () => {
  const missing = window.Proposals.get('qs_does_not_exist');
  assert.equal(missing, null, 'unchanged behaviour for genuinely absent proposals');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
