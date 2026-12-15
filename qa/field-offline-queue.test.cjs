/* The field app without network.

   Runs the shipped field.html and assets/js/field.js in jsdom. The server is a
   small stand-in that follows the same rules as POST /api/amc/work (a visit is
   started from Scheduled, completed from In progress, and so on) and can be
   switched off like a phone that leaves coverage.

   What an engineer must be able to rely on:
     1. A visit can be started AND completed without network. Both steps wait
        on the phone and reach the office in the order they were made.
     2. A waiting step moves the visit on in the app at once, so the same step
        is not offered twice.
     3. An update the office refuses stays listed with its reason, can be
        removed, and never makes the app call the server in a loop.
     4. When the phone has no room to store an update, the app says so and
        keeps the form with its note and photos. It never claims "saved".

   Run: node qa/field-offline-queue.test.cjs */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
let passed = 0;
let failed = 0;
const check = (name, cond, extra) => {
  if (cond) { passed += 1; console.log('  ok - ' + name); return; }
  failed += 1;
  console.log('  FAIL - ' + name + (extra !== undefined ? ' -> ' + String(extra).slice(0, 400) : ''));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PHOTO = 'data:image/jpeg;base64,' + 'A'.repeat(600);

/* ---- the office: same state rules as the Worker and the local server ---- */
function makeOffice() {
  const today = new Date().toISOString().slice(0, 10);
  const task = (id, code, name) => ({
    id, siteId: 's-' + id, siteCode: code, siteName: name, type: 'Visit', status: 'Scheduled',
    scheduledDate: today, dueDate: today, durationDays: 1, assignedTo: 'u1', assignedName: 'Test Engineer',
    visibilityMode: 'assigned', visibleTo: [], holdReason: '', startedAt: null, completedAt: null, photosCount: 0
  });
  const office = {
    online: true,
    tasks: [task('t1', 'S-001', 'Alpha Site'), task('t2', 'S-002', 'Beta Site'), task('t3', 'S-003', 'Gamma Site')],
    entries: [],
    calls: { amc: 0, work: 0, total: 0 },
    failNext: 0,
    slow: null
  };
  const RULE = { start: ['Scheduled', 'In progress'], hold: ['In progress', 'Hold'], resume: ['Hold', 'In progress'], complete: ['In progress', 'Done'] };
  const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  office.fetch = async (url, init = {}) => {
    const u = String(url);
    /* A real request takes a turn of the event loop. Without this a request
       loop in the app would starve the test's own timers and hang the run. */
    await new Promise((r) => setImmediate(r));
    office.calls.total += 1;
    if (office.calls.total > 400) {
      console.log('  FAIL - the app calls the server in a loop (' + office.calls.amc + ' fetches of the work list)');
      console.log('RESULT: ' + passed + ' passed, ' + (failed + 1) + ' failed');
      process.exit(1);
    }
    if (!office.online) throw new TypeError('Failed to fetch');
    if (u.startsWith('/field.html')) return { ok: true, status: 200, text: async () => office.pageHtml, json: async () => ({}) };
    if (u === '/api/auth/me') return reply(200, { user: { id: 'u1', name: 'Test Engineer', email: 'eng@example.test' } });
    if (u === '/api/amc') {
      office.calls.amc += 1;
      return reply(200, {
        tasks: office.tasks.map((t) => ({ ...t })),
        sites: office.tasks.map((t) => ({ id: t.siteId, city: 'Pune' })),
        workEntries: office.entries.map((e) => ({ ...e, photos: [], photoCount: e.photos.length })),
        engineers: [], permissions: { canFieldScheduleSelf: false }
      });
    }
    if (u === '/api/amc/work' && init.method === 'POST') {
      office.calls.work += 1;
      if (office.failNext > 0) { office.failNext -= 1; return reply(503, { error: 'Service unavailable' }); }
      const body = JSON.parse(init.body);
      if (office.slow && office.slow.kind === body.kind) await sleep(office.slow.ms);
      const t = office.tasks.find((x) => x.id === body.taskId);
      const rule = RULE[body.kind];
      if (!t || !rule) return reply(400, { error: 'Unknown visit or step.' });
      if (t.status !== rule[0]) return reply(400, { error: 'Not allowed from ' + t.status + '.' });
      t.status = rule[1];
      if (body.kind === 'complete') t.completedAt = new Date().toISOString();
      office.entries.push({ id: 'e' + (office.entries.length + 1), taskId: t.id, kind: body.kind, at: new Date().toISOString(), byName: 'Test Engineer', note: body.note || '', holdReason: body.holdReason || '', photos: body.photos || [] });
      return reply(200, { ok: true });
    }
    return reply(404, { error: 'not found' });
  };
  return office;
}

/* ---- the phone ---- */
async function openApp(office, store) {
  const html = fs.readFileSync(path.join(ROOT, 'field.html'), 'utf8');
  office.pageHtml = html;
  const dom = new JSDOM(html, { url: 'https://field.test/field.html', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  const errors = [];
  window.addEventListener('error', (e) => errors.push(String(e.message)));
  window.addEventListener('unhandledrejection', (e) => errors.push('unhandled: ' + String(e.reason && e.reason.message || e.reason)));
  /* Opened from the home screen icon, permissions already given. */
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => office.online });
  window.fetch = (url, init) => office.fetch(url, init);
  window.confirm = () => true;
  window.scrollTo = () => {};
  for (const [k, v] of Object.entries(store || {})) window.localStorage.setItem(k, v);
  window.localStorage.setItem('ktmFieldPerms.v1', JSON.stringify({ done: true }));
  window.eval(fs.readFileSync(path.join(ROOT, 'assets/js/field.js'), 'utf8'));
  const doc = window.document;
  const phone = {
    window, doc, errors,
    q: () => JSON.parse(window.localStorage.getItem('ktmFieldQueue.v1') || '[]'),
    kinds: () => phone.q().map((x) => x.payload.kind + (x.error ? '!' : '')).join(','),
    tab: async (name) => { doc.querySelector('.tab[data-tab="' + name + '"]').click(); await sleep(5); },
    chips: (id) => { const c = doc.querySelector('#list [data-task="' + id + '"]'); return c ? [...c.querySelectorAll('.chips .chip')].map((x) => x.textContent).join('|') : null; },
    open: async (id) => {
      for (const name of ['today', 'done']) {
        await phone.tab(name);
        const c = doc.querySelector('#list [data-task="' + id + '"]');
        if (c) { c.click(); await sleep(5); return name; }
      }
      throw new Error('visit ' + id + ' is not listed');
    },
    acts: () => [...doc.querySelectorAll('#sheetActions [data-act]')].map((b) => b.getAttribute('data-act')).join(','),
    act: async (name) => { doc.querySelector('#sheet [data-act="' + name + '"]').click(); await sleep(30); },
    sheetOpen: () => !doc.getElementById('sheet').hidden,
    toast: () => (doc.getElementById('toast').hidden ? '' : doc.getElementById('toast').textContent),
    setNetwork: async (on) => { office.online = on; window.dispatchEvent(new window.Event(on ? 'online' : 'offline')); await sleep(60); },
    store: () => { const out = {}; for (let i = 0; i < window.localStorage.length; i += 1) { const k = window.localStorage.key(i); out[k] = window.localStorage.getItem(k); } return out; },
    close: () => window.close()
  };
  for (let i = 0; i < 100 && doc.getElementById('app').hidden; i += 1) await sleep(10);
  await sleep(30);
  return phone;
}
const statusOf = (office, id) => office.tasks.find((t) => t.id === id).status;
const entriesOf = (office, id) => office.entries.filter((e) => e.taskId === id).map((e) => e.kind).join(',');

(async () => {
  /* ------------------------------------------------------------------ 1+2 */
  console.log('# start and complete without network');
  const office = makeOffice();
  let phone = await openApp(office);
  check('the app opens on today\'s visits', !phone.doc.getElementById('app').hidden && phone.chips('t1') !== null, phone.doc.body.textContent.slice(0, 120));

  await phone.setNetwork(false);
  await phone.open('t1');
  check('a scheduled visit offers Start', phone.acts() === 'start', phone.acts());
  await phone.act('start');
  check('offline Start: the form closes like a sent one', !phone.sheetOpen());
  check('offline Start: it waits on the phone', phone.kinds() === 'start', phone.kinds());
  check('offline Start: the office has not seen it', statusOf(office, 't1') === 'Scheduled');
  await phone.tab('today');
  check('offline Start: the card reads In progress and Waiting to sync', /In progress/.test(phone.chips('t1')) && /Waiting to sync/.test(phone.chips('t1')), phone.chips('t1'));
  await phone.open('t1');
  check('offline Start: the visit now offers Complete and Hold, not Start again', phone.acts() === 'complete,hold', phone.acts());
  check('offline Start: the visit sheet says the step is saved on the phone', /Saved on this phone/.test(phone.doc.getElementById('sheetBody').textContent));

  await phone.act('complete');
  phone.doc.getElementById('workNote').value = 'Done without network.';
  await phone.act('submit-complete');
  check('offline Complete: both steps wait in the order they were made', phone.kinds() === 'start,complete', phone.kinds());
  check('offline Complete: the form closes', !phone.sheetOpen());
  await phone.tab('done');
  check('offline Complete: listed under Done, Waiting to sync', /Done/.test(phone.chips('t1') || '') && /Waiting to sync/.test(phone.chips('t1') || ''), phone.chips('t1'));
  await phone.tab('today');
  check('offline Complete: no longer under Today', phone.chips('t1') === null);
  await phone.open('t1');
  check('a visit completed on the phone offers no further step', phone.acts() === '', phone.acts());
  phone.doc.querySelector('#sheet [data-close]').click();

  /* hold and resume wait in the same way */
  await phone.open('t2');
  await phone.act('start');
  await phone.open('t2');
  await phone.act('hold');
  phone.doc.getElementById('holdReason').value = 'Gate locked';
  await phone.act('submit-hold');
  await phone.open('t2');
  check('offline Hold: the visit offers Resume', phone.acts() === 'resume', phone.acts());
  check('offline Hold: the reason is shown', /Gate locked/.test(phone.doc.getElementById('sheetBody').textContent));
  await phone.act('resume');
  await phone.open('t2');
  check('offline Resume: the visit offers Complete again', phone.acts() === 'complete,hold', phone.acts());
  phone.doc.querySelector('#sheet [data-close]').click();
  check('five steps wait, in order', phone.kinds() === 'start,complete,start,hold,resume', phone.kinds());
  check('the office has still seen nothing', office.calls.work === 0 && statusOf(office, 't1') === 'Scheduled');

  /* the app is closed and opened again, still without network */
  const kept = phone.store();
  phone.close();
  phone = await openApp(office, kept);
  check('reopened offline: the waiting steps are still there', phone.kinds() === 'start,complete,start,hold,resume', phone.kinds());
  await phone.tab('done');
  check('reopened offline: the completed visit still reads Done', /Done/.test(phone.chips('t1') || ''), phone.chips('t1'));
  await phone.tab('today');
  check('reopened offline: the other visit reads In progress', /In progress/.test(phone.chips('t2') || ''), phone.chips('t2'));

  /* network back; the completion (it carries the photos) is slow to upload */
  office.calls.amc = 0;
  office.slow = { kind: 'complete', ms: 300 };
  await phone.setNetwork(true);
  for (let i = 0; i < 100 && office.calls.work < 2; i += 1) await sleep(10);
  await sleep(40);
  await phone.tab('today');
  const midToday = phone.chips('t1');
  await phone.tab('done');
  check('while the second step uploads, the visit does not fall back to Scheduled', midToday === null && /Done/.test(phone.chips('t1') || ''),
    'today: ' + midToday + ' / done: ' + phone.chips('t1') + ' / waiting: ' + phone.kinds());
  /* The engineer taps "Try again" and the phone reports the network once
     more while that upload is still running: nothing may be sent twice. */
  phone.doc.getElementById('retryQueue').click();
  phone.window.dispatchEvent(new phone.window.Event('online'));
  await sleep(40);
  office.slow = null;
  for (let i = 0; i < 200 && phone.q().length; i += 1) await sleep(10);
  await sleep(80);
  check('network back: everything is sent by itself', phone.q().length === 0, phone.kinds());
  check('network back: the office has the visit Done, start before completion', statusOf(office, 't1') === 'Done' && entriesOf(office, 't1') === 'start,complete', statusOf(office, 't1') + ' ' + entriesOf(office, 't1'));
  check('network back: the note arrived', office.entries.some((e) => e.taskId === 't1' && e.kind === 'complete' && e.note === 'Done without network.'));
  check('network back: start, hold and resume arrived in order', statusOf(office, 't2') === 'In progress' && entriesOf(office, 't2') === 'start,hold,resume', entriesOf(office, 't2'));
  check('network back: each step was sent once, also with a second try during the upload', office.calls.work === 5, office.calls.work + ' requests for 5 steps');
  check('network back: the work list was fetched a few times, not in a loop', office.calls.amc >= 1 && office.calls.amc <= 4, office.calls.amc);
  await phone.tab('done');
  check('after the sync the Waiting mark is gone', /Done/.test(phone.chips('t1') || '') && !/Waiting to sync/.test(phone.chips('t1') || ''), phone.chips('t1'));

  /* -------------------------------------------------------------------- 3 */
  console.log('# an update the office refuses');
  /* The office completed t2 meanwhile; the phone still has a Hold waiting. */
  await phone.setNetwork(false);
  await phone.open('t2');
  await phone.act('hold');
  phone.doc.getElementById('holdReason').value = 'Rain';
  await phone.act('submit-hold');
  office.tasks.find((t) => t.id === 't2').status = 'Done';
  office.calls.amc = 0; office.calls.work = 0;
  await phone.setNetwork(true);
  await sleep(400);
  check('refused: it stays in the list with the reason', phone.kinds() === 'hold!' && /Not allowed from Done/.test(phone.doc.getElementById('queueList').textContent), phone.kinds() + ' / ' + phone.doc.getElementById('queueList').textContent);
  check('refused: it is sent once and not again', office.calls.work === 1, office.calls.work);
  check('refused: the app does not fetch the work list in a loop', office.calls.amc <= 3, 'GET /api/amc x ' + office.calls.amc + ' in 0.4 s');
  check('refused: the visit shows what the office says, not the refused step', /Done/.test((await phone.tab('done'), phone.chips('t2')) || ''), phone.chips('t2'));
  check('refused: the top bar does not say it is still waiting to sync', phone.doc.getElementById('netbar').hidden, phone.doc.getElementById('netbar').textContent);
  phone.doc.getElementById('retryQueue').click();
  await sleep(100);
  check('refused: "Try again" does not send it again', office.calls.work === 1, office.calls.work);
  const drop = phone.doc.querySelector('#queueList [data-drop]');
  check('refused: it has a Remove button', !!drop);
  if (drop) { drop.click(); await sleep(20); }
  check('refused: Remove takes it off the phone', phone.q().length === 0 && phone.doc.getElementById('queueBox').hidden);

  /* a server fault is not a refusal: the step stays and is sent later */
  await phone.open('t3');
  office.failNext = 1;
  await phone.act('start');
  await sleep(60);
  check('server fault: the step is kept, not marked refused', phone.kinds() === 'start', phone.kinds());
  await phone.tab('today');
  check('server fault: the visit still moves on in the app', /In progress/.test(phone.chips('t3') || ''), phone.chips('t3'));
  phone.doc.getElementById('retryQueue').click();
  for (let i = 0; i < 100 && phone.q().length; i += 1) await sleep(10);
  check('server fault: "Try again" delivers it', phone.q().length === 0 && statusOf(office, 't3') === 'In progress', phone.kinds() + ' ' + statusOf(office, 't3'));

  /* -------------------------------------------------------------------- 4 */
  console.log('# the phone has no room left');
  await sleep(80);
  await phone.setNetwork(false);
  await phone.open('t3');
  await phone.act('complete');
  phone.doc.getElementById('workNote').value = 'Phone was full.';
  /* a photo already attached to the open visit, kept as a draft */
  phone.window.localStorage.setItem('ktmFieldDraft.t3', JSON.stringify({ at: new Date().toISOString(), photos: [PHOTO], note: 'Phone was full.', checklist: {} }));
  phone.doc.querySelector('#sheet [data-close]').click();
  await phone.open('t3');
  await phone.act('complete');
  check('the draft comes back when the visit is opened again', phone.doc.getElementById('workNote').value === 'Phone was full.' && phone.doc.querySelectorAll('#sheet .photo img').length === 1,
    phone.doc.getElementById('workNote').value + ' / photos ' + phone.doc.querySelectorAll('#sheet .photo img').length);
  const realSet = phone.window.Storage.prototype.setItem;
  phone.window.Storage.prototype.setItem = function (k, v) {
    if (k === 'ktmFieldQueue.v1') throw new phone.window.DOMException('The quota has been exceeded.', 'QuotaExceededError');
    return realSet.call(this, k, v);
  };
  await phone.act('submit-complete');
  check('phone full: the app says so', /storage is full/i.test(phone.toast()), phone.toast());
  check('phone full: nothing is listed as waiting', phone.q().length === 0, phone.kinds());
  check('phone full: the form stays open with the note and the photo', phone.sheetOpen() && phone.doc.getElementById('workNote').value === 'Phone was full.' && phone.doc.querySelectorAll('#sheet .photo img').length === 1);
  const draft = JSON.parse(phone.window.localStorage.getItem('ktmFieldDraft.t3') || 'null');
  check('phone full: the draft is written back, so closing the app loses nothing', draft && draft.note === 'Phone was full.' && draft.photos.length === 1, JSON.stringify(draft).slice(0, 120));
  phone.window.Storage.prototype.setItem = realSet;
  await phone.act('submit-complete');
  check('room again: the same form is stored on the next try', phone.kinds() === 'complete' && !phone.sheetOpen(), phone.kinds());
  check('room again: the draft is dropped once the visit waits in the queue', phone.window.localStorage.getItem('ktmFieldDraft.t3') === null);
  await phone.setNetwork(true);
  for (let i = 0; i < 100 && phone.q().length; i += 1) await sleep(10);
  check('room again: the visit reaches the office with its photo', statusOf(office, 't3') === 'Done' && office.entries.some((e) => e.taskId === 't3' && e.kind === 'complete' && e.photos.length === 1), statusOf(office, 't3'));

  /* a refusal while online keeps the form too */
  console.log('# the office refuses a step while the phone is online');
  const office2 = makeOffice();
  const phone2 = await openApp(office2);
  await phone2.open('t1');
  await phone2.act('start');
  await sleep(60);
  await phone2.open('t1');
  await phone2.act('complete');
  phone2.doc.getElementById('workNote').value = 'Typed before the refusal.';
  office2.tasks.find((t) => t.id === 't1').status = 'Hold';
  await phone2.act('submit-complete');
  await sleep(40);
  check('online refusal: the reason is shown', /Not allowed from Hold/.test(phone2.toast()), phone2.toast());
  check('online refusal: nothing is queued', phone2.q().length === 0);
  check('online refusal: the form stays open with what was typed', phone2.sheetOpen() && phone2.doc.getElementById('workNote').value === 'Typed before the refusal.');
  const d2 = JSON.parse(phone2.window.localStorage.getItem('ktmFieldDraft.t1') || 'null');
  check('online refusal: the note is kept as a draft', d2 && d2.note === 'Typed before the refusal.', JSON.stringify(d2));

  check('no script errors on the first phone', phone.errors.length === 0, phone.errors.join(' | '));
  check('no script errors on the second phone', phone2.errors.length === 0, phone2.errors.join(' | '));
  phone.close(); phone2.close();

  console.log('RESULT: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
