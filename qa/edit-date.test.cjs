/* A quotation that is changed on a later day carries that day's date.
   Run: node qa/edit-date.test.cjs      (CHROMIUM_PATH=/path/to/chrome to choose the browser)

   Before this, a quotation written on 20 November and revised on 10 December
   was saved, shared and printed as "20th November ... Valid Until 5th
   December": the customer received a revised offer that had already expired.

   What the owner asked for is one rule - change a quotation, and it is dated
   today - and this file holds the rule to both of its halves in a real
   browser, with real pointer and key events, against a disposable local
   server and a fixed clock (so it reads the same on any day it runs):

     - a real change dates the quotation today, in the very save that carries
       the change, everywhere the date is shown and in what the cloud stores;
     - nothing else does: opening, reading, clicking around, searching,
       re-picking the same value, typing a letter and taking it back, saving,
       downloading the PDF, sharing, or a value the program itself changes;
     - a date the user chose by hand is theirs for the rest of that day, a date
       in the future is never pulled back, and "today" is the user's calendar
       day (India), not the UTC one;
     - it is the same on a phone, where the person's events are touches. */
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium, devices } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const OLD = '2026-11-20', OLD_TEXT = '20th November 2026';
const DAY1 = '2026-12-10', DAY1_TEXT = '10th December 2026';
const DAY2 = '2026-12-11', DAY2_TEXT = '11th December 2026';
const FUTURE = '2027-03-01';
const istTime = (day, time) => new Date(day + 'T' + time + ':00+05:30');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let pass = 0, fail = 0;
const check = (name, condition, detail) => {
  if (condition) { pass += 1; console.log('  ok   ' + name); }
  else { fail += 1; console.error('  FAIL ' + name + (detail === undefined ? '' : ' -> ' + JSON.stringify(detail).slice(0, 400))); }
};

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
    probe.on('error', reject);
  });
}
async function waitHealthy(base) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try { if ((await fetch(base + '/api/health')).ok) return; } catch (_) {}
    await sleep(150);
  }
  throw new Error('The disposable local server did not start at ' + base);
}

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-edit-date-'));
  const dbPath = path.join(dataDir, 'db.json');
  const base = 'http://127.0.0.1:' + await freePort();
  const server = spawn(process.execPath, [path.join(ROOT, 'platform/local-server/server.js')], {
    cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, HOST: '127.0.0.1', PORT: base.split(':').pop(), QS_DATA_DIR: dataDir }
  });
  const readDb = () => JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  const writeDb = (db) => fs.writeFileSync(dbPath, JSON.stringify(db));

  let executablePath = process.env.CHROMIUM_PATH || process.env.QA_EXECUTABLE_PATH;
  let args = ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'];
  if (!executablePath) {
    const bundle = (await import('@sparticuz/chromium')).default;
    executablePath = await bundle.executablePath();
    args = bundle.args.filter((a) => a !== '--single-process');
  }
  const browser = await chromium.launch({ executablePath, args, headless: true });
  const pageErrors = [];

  /* One Studio tab: India's time zone, day-month-year typing, and a clock held
     at `time` (timers and performance.now() keep running). */
  async function openStudio(url, options = {}) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 }, ...(options.device || {}),
      timezoneId: 'Asia/Kolkata', locale: 'en-GB', acceptDownloads: true
    });
    if (options.token) {
      await context.addInitScript((token) => { try { localStorage.setItem('qs.sessionToken', token); } catch (_) {} }, options.token);
    }
    const page = await context.newPage();
    await page.clock.setFixedTime(options.time || istTime(DAY1, '10:00'));
    const saves = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('request', (request) => {
      if (request.method() !== 'PUT' || !/\/api\/proposals\/[^/]+$/.test(request.url())) return;
      let body = null; try { body = JSON.parse(request.postData() || 'null'); } catch (_) {}
      saves.push(body && body.form ? body.form.propDate : null);
    });
    await page.goto(base + url, { waitUntil: 'domcontentloaded' });
    await ready(page);
    return { context, page, saves };
  }
  async function ready(page) {
    await page.waitForFunction(() => window.__qsBooted && window.Render && Render.lastState && document.querySelector('.studio-ready'), null, { timeout: 45000 });
    await page.evaluate(() => document.fonts.ready);
  }
  const state = (page) => page.evaluate(() => {
    const text = (id) => (document.getElementById(id) || {}).textContent || '';
    const toast = document.getElementById('studioToast');
    return {
      date: document.getElementById('propDate').value,
      stored: ((window.Proposals.active() || {}).form || {}).propDate,
      cover: text('v_coverDate'), valid: text('v_coverValid'),
      header: (document.querySelector('[data-head-ref]') || {}).textContent || '',
      note: text('propDateNote'),
      toast: toast && toast.classList.contains('is-visible') ? toast.textContent : ''
    };
  });
  /* The autosave fires 400 ms after the last change and the pages are redrawn
     after it. Wait for both to have happened rather than for a fixed time, so a
     slow machine gives the same answer as a fast one. */
  async function settle(page) {
    await page.waitForTimeout(550);
    await page.waitForFunction(() => document.getElementById('saveIndicator').dataset.state !== 'saving', null, { timeout: 30000 });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 80)))));
  }
  /* A change is expected: wait until the pages show the new date. */
  async function dated(page, dayText) {
    await page.waitForFunction((text) => document.getElementById('v_coverDate').textContent === text &&
      ((document.querySelector('[data-head-ref]') || {}).textContent || '').includes(text), dayText, { timeout: 30000 }).catch(() => {});
    return state(page);
  }
  /* Every copy of the open quotation that reaches browser storage: [customer, address, date]. */
  const recordSaves = (page) => page.evaluate(() => {
    window.__qaSaves = [];
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === window.localStorage && key === 'qstudio.proposal.' + window.Proposals.activeId()) {
        try { const form = JSON.parse(value).form; window.__qaSaves.push([form.custName, form.custAddress, form.propDate]); } catch (_) {}
      }
      return write.apply(this, arguments);
    };
  });
  const savesSoFar = (page) => page.evaluate(() => window.__qaSaves.slice());
  const openSections = (page) => page.evaluate(() => {
    document.getElementById('modeAll').click();
    document.querySelectorAll('#quoteForm details').forEach((d) => { d.open = true; });
  });
  const show = (page, selector) => page.evaluate((s) => document.querySelector(s).scrollIntoView({ block: 'center' }), selector);
  async function typeAtEnd(page, selector, text) {
    await show(page, selector);
    await page.click(selector);
    await page.keyboard.press('End');
    await page.keyboard.type(text);
  }
  /* Switch quotations the way the app does, without a person's event. */
  async function use(page, id) {
    await page.evaluate((target) => {
      const select = document.getElementById('proposalSelect');
      if (![...select.options].some((o) => o.value === target)) select.add(new Option(target, target));
      select.value = target;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }, id);
    await page.waitForFunction((target) => window.Proposals.activeId() === target, id);
    await openSections(page);
    await page.waitForTimeout(350);
  }
  const untouched = (s) => s.date === OLD && s.stored === OLD && s.cover === OLD_TEXT && !s.note;
  const datedToday = (s, day, dayText) => s.date === day && s.stored === day && s.cover === dayText && s.header.includes(dayText);

  try {
    await waitHealthy(base);

    /* =================== 1. Browser-only quotations =================== */
    console.log('\nA quotation written on ' + OLD_TEXT + ', opened on ' + DAY1_TEXT);
    const local = await openStudio('/quotation.html');
    const page = local.page;
    const ids = await page.evaluate(({ OLD, FUTURE }) => {
      const template = window.StateStore.collectForm(), made = {};
      'abcdefghijklm'.split('').forEach((key, i) => {
        made[key] = window.Proposals.create({ ...template, custName: 'Customer ' + key.toUpperCase(), custAddress: 'Baner, Pune',
          propDate: OLD, propRef: 'KTM/2026/Solar/9' + String(i).padStart(2, '0') }).id;
      });
      made.future = window.Proposals.create({ ...template, custName: 'Customer Later', propDate: FUTURE, propRef: 'KTM/2026/Solar/990' }).id;
      return made;
    }, { OLD, FUTURE });

    /* --- reading it changes nothing --- */
    await use(page, ids.a);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await ready(page);
    await openSections(page);
    let s = await state(page);
    check('opening it leaves the date and the validity as they were written', untouched(s) && s.valid === '5th December 2026', s);

    await page.click('.nav-chip >> nth=4');
    await show(page, '#custName');
    await page.click('#custName');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await settle(page);
    check('clicking, focusing fields and moving between pages is not a change', untouched(await state(page)));

    /* The program changing a value just after the person clicked something is
       still the program: this is what a catalogue refresh or a share link looks like. */
    await page.click('#custName');
    await page.evaluate(() => {
      const field = document.getElementById('monthlyBill');
      field.value = '4321';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle(page);
    s = await state(page);
    check('a value the program changes is saved but does not re-date the quotation',
      untouched(s) && await page.evaluate(() => window.Proposals.active().form.monthlyBill === '4321'), s);

    await show(page, '#roofType');
    await page.click('#roofType');
    await page.locator('.qs-dd-menu .qs-dd-item', { hasText: 'RCC Terrace' }).first().click();
    await settle(page);
    check('picking the value it already had is not a change', untouched(await state(page)));

    await recordSaves(page);
    await typeAtEnd(page, '#custAddress', 'x');
    await page.keyboard.press('Backspace');
    await settle(page);
    /* On a machine slow enough for the autosave to catch the stray letter, the
       letter really was saved, and this is no longer the case being tested. */
    const strayLetterSaved = (await savesSoFar(page)).some(([, address]) => /x$/.test(address));
    check('typing a letter and taking it straight back is not a change' + (strayLetterSaved ? ' (not exercised: the letter was autosaved first)' : ''),
      strayLetterSaved || untouched(await state(page)));

    await page.keyboard.press('Control+s');
    await settle(page);
    check('Ctrl+S on an unchanged quotation is not a change', untouched(await state(page)));

    await page.evaluate(() => { document.getElementById('advancedPanel').open = true; });
    await show(page, '#docTextSearch');
    await page.click('#docTextSearch');
    await page.keyboard.type('solar');
    await settle(page);
    check('searching the page text is not a change', untouched(await state(page)));

    await show(page, '#downloadBtn');
    const download = page.waitForEvent('download', { timeout: 120000 }).catch(() => null);
    await page.click('#downloadBtn');
    const file = await download;
    await settle(page);
    check('downloading the PDF is not a change', !!file && untouched(await state(page)), { downloaded: !!file });

    /* --- a real change dates it today --- */
    console.log('\nThe same quotation, changed');
    await page.evaluate(() => { window.__qaSaves.length = 0; });
    await typeAtEnd(page, '#custName', ' (revised)');
    await page.waitForFunction(() => window.Proposals.active().form.custName === 'Customer A (revised)', null, { timeout: 30000 });
    const told = await page.evaluate(() => document.getElementById('studioToast').textContent);
    s = await dated(page, DAY1_TEXT);
    check('a changed quotation is dated today - field, saved copy, cover and page headers', datedToday(s, DAY1, DAY1_TEXT), s);
    const changedCopies = (await savesSoFar(page)).filter(([customer]) => customer !== 'Customer A');
    check('the date is part of the very save that carries the change',
      changedCopies.length > 0 && changedCopies.every(([, , date]) => date === DAY1), changedCopies);
    check('"Valid Until" is counted from today', s.valid === '25th December 2026', s.valid);
    check('the user is told, and shown the way back',
      /Proposal date set to today/.test(told) && told.includes(DAY1_TEXT) && /Keep 20th November 2026/.test(s.note), { told, note: s.note });
    await typeAtEnd(page, '#custAddress', ' 411045');
    await settle(page);
    s = await state(page);
    check('further changes the same day leave it at today', datedToday(s, DAY1, DAY1_TEXT), s);

    /* --- every kind of change counts, not only typing in a field --- */
    console.log('\nEvery way of changing a quotation');
    await use(page, ids.b);
    await show(page, '#roofType');
    await page.click('#roofType');
    await page.locator('.qs-dd-menu .qs-dd-item', { hasText: 'Tin / Metal Sheet' }).first().click();
    check('a different value picked from a dropdown', datedToday(await dated(page, DAY1_TEXT), DAY1, DAY1_TEXT));

    await use(page, ids.c);
    const png = path.join(dataDir, 'photo.png');
    fs.writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC', 'base64'));
    await show(page, 'label[for=up_cover]');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('label[for=up_cover]').first().click()]);
    await chooser.setFiles(png);
    check('a photograph uploaded (the file is read after the click)', datedToday(await dated(page, DAY1_TEXT), DAY1, DAY1_TEXT));

    /* The preset asks "are you sure?" first. However long the user reads that,
       the answer is still theirs. */
    await use(page, ids.d);
    const slowAnswer = async (dialog) => { await sleep(5600); await dialog.accept(); };
    page.once('dialog', slowAnswer);
    await show(page, '.qp-btn[data-preset="5kw"]');
    await page.click('.qp-btn[data-preset="5kw"]');
    check('a preset applied after a slowly answered confirmation', datedToday(await dated(page, DAY1_TEXT), DAY1, DAY1_TEXT));

    await use(page, ids.e);
    await page.evaluate(() => {
      document.getElementById('advancedPanel').open = true;
      const box = document.querySelector('#documentStudio textarea:not([readonly])');
      box.setAttribute('data-qa-wording', '');
      box.scrollIntoView({ block: 'center' });
    });
    await page.click('[data-qa-wording]');
    await page.keyboard.press('End');
    await page.keyboard.type(' Updated wording.');
    check('page wording edited in "Pages, sections & text"', datedToday(await dated(page, DAY1_TEXT), DAY1, DAY1_TEXT));

    await use(page, ids.f);
    await page.evaluate(() => {
      document.querySelectorAll('#advContainer details').forEach((d) => { d.open = true; });
      const box = document.querySelector('#advContainer textarea, #advContainer input[type=text]');
      box.setAttribute('data-qa-brochure', '');
      box.scrollIntoView({ block: 'center' });
    });
    await page.click('[data-qa-brochure]');
    await page.keyboard.press('End');
    await page.keyboard.type(' +');
    check('brochure text edited in the advanced editor', datedToday(await dated(page, DAY1_TEXT), DAY1, DAY1_TEXT));

    await use(page, ids.g);
    await show(page, '#validityDays');
    await page.click('#validityDays');
    await page.keyboard.press('Control+a');
    await page.keyboard.type('30');
    s = await dated(page, DAY1_TEXT);
    check('the validity period changed: 30 days counted from today', datedToday(s, DAY1, DAY1_TEXT) && s.valid === '9th January 2027', s);

    await use(page, ids.k);
    await show(page, '#propVersion');
    await page.click('#propVersion');
    await page.keyboard.press('Control+a');
    await page.keyboard.type('2.0');
    s = await dated(page, DAY1_TEXT);
    check('a new version number typed by hand', datedToday(s, DAY1, DAY1_TEXT) && s.header.includes('v2.0'), s);

    await use(page, ids.h);
    await typeAtEnd(page, '#custName', ' W');
    await use(page, ids.i);   /* leave before the autosave has fired */
    const left = await page.evaluate((id) => window.Proposals.get(id).form, ids.h);
    check('a change still pending when the user leaves is saved with today\'s date', left.custName === 'Customer H W' && left.propDate === DAY1, left.propDate);
    check('the quotation they moved to is left alone', untouched(await state(page)));

    /* --- the user's own date is the user's --- */
    console.log('\nA date the user chose');
    /* Arrow-down steps the focused part of the date back by one, whichever part
       this browser puts first - so the result is an earlier date in any locale. */
    await show(page, '#propDate');
    await page.focus('#propDate');
    await page.keyboard.press('ArrowDown');
    await settle(page);
    s = await state(page);
    const chosen = s.date;
    check('the date can be set by hand to another day', /^\d{4}-\d{2}-\d{2}$/.test(chosen) && chosen < OLD && s.stored === chosen && !s.note, s);
    await typeAtEnd(page, '#custName', ' Jr');
    await settle(page);
    s = await state(page);
    check('a date chosen by hand survives later changes that day', s.date === chosen && s.stored === chosen && !s.note, s);

    await use(page, ids.j);
    await typeAtEnd(page, '#custName', ' Z');
    await page.waitForSelector('#propDateNote button', { state: 'attached', timeout: 30000 });
    await show(page, '#propDateNote');
    await page.click('#propDateNote button');
    await settle(page);
    s = await state(page);
    check('"Keep" puts the original date back everywhere', untouched(s) && s.valid === '5th December 2026', s);
    await typeAtEnd(page, '#custAddress', ' 411045');
    await settle(page);
    check('and it stays kept through later changes', untouched(await state(page)));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await ready(page);
    await openSections(page);
    await typeAtEnd(page, '#custAddress', ' MH');
    await settle(page);
    check('also after the Studio is closed and reopened the same day', untouched(await state(page)));

    await use(page, ids.future);
    await typeAtEnd(page, '#custName', ' X');
    await settle(page);
    s = await state(page);
    check('a date in the future is never pulled back to today', s.date === FUTURE && s.stored === FUTURE && !s.note, s);

    /* --- the next day, and whose day it is --- */
    console.log('\nThe next day, 1 a.m. in India (still ' + DAY1_TEXT + ' in UTC)');
    await use(page, ids.j);
    await page.clock.setFixedTime(istTime(DAY2, '01:00'));
    await typeAtEnd(page, '#custAddress', ' IN');
    s = await dated(page, DAY2_TEXT);
    check('yesterday\'s kept date has lapsed: a new change dates it the new day', datedToday(s, DAY2, DAY2_TEXT), s);
    check('"today" is the user\'s calendar day, not the UTC one', s.date === DAY2 && s.date !== DAY1, s.date);
    await use(page, ids.a);
    await typeAtEnd(page, '#custAddress', ' again');
    s = await dated(page, DAY2_TEXT);
    check('yesterday\'s revision, changed again today, moves to today', datedToday(s, DAY2, DAY2_TEXT) && /Keep 10th December 2026/.test(s.note), s);
    await local.context.close();

    /* --- a phone: the person's events are touches --- */
    console.log('\nOn a phone');
    const phone = await openStudio('/quotation.html', { device: devices['Pixel 7'] });
    const phoneId = await phone.page.evaluate((OLD) => window.Proposals.create({ ...window.StateStore.collectForm(),
      custName: 'Phone Customer', custAddress: 'Wakad, Pune', propDate: OLD, propRef: 'KTM/2026/Solar/991' }).id, OLD);
    await use(phone.page, phoneId);
    await show(phone.page, '#custAddress');
    await phone.page.tap('#custAddress');
    await settle(phone.page);
    check('tapping a field is not a change', untouched(await state(phone.page)));
    await phone.page.keyboard.press('End');
    await phone.page.keyboard.type(' 411057');
    s = await dated(phone.page, DAY1_TEXT);
    check('typing after a tap dates it today', datedToday(s, DAY1, DAY1_TEXT), s);
    await show(phone.page, '#propDateNote');
    await phone.page.tap('#propDateNote button');
    await settle(phone.page);
    check('"Keep" works by touch', untouched(await state(phone.page)));
    await phone.context.close();

    /* =================== 2. Cloud quotations =================== */
    console.log('\nThe same rule for a quotation kept in the cloud');
    const token = 'tok_edit_date_' + crypto.randomBytes(16).toString('hex');
    const stamp = new Date().toISOString();
    const db = readDb();
    db.users = (db.users || []).concat([{ id: 'usr_edit_date_qa', email: 'edit-date-qa@example.test', name: 'Date QA Owner', password_hash: '',
      role: 'owner', role_custom: null, department: 'Management', is_admin: 0, full_access: 1, phone: '', profile_done: 1, photo: '', photo_at: 0,
      theme: '', mail_off: 0, disabled: 0, last_seen: stamp, created_at: stamp, updated_at: stamp }]);
    db.sessions = (db.sessions || []).concat([{ token, user_id: 'usr_edit_date_qa', device: 'QA', ip: '127.0.0.1', last_seen: stamp,
      expires_at: new Date(Date.now() + 86400000).toISOString(), created_at: stamp }]);
    writeDb(db);

    /* Written three weeks ago in the Studio, saved to the cloud ... */
    const author = await openStudio('/quotation.html?new=1', { token, time: istTime(OLD, '11:00') });
    await author.page.waitForFunction(() => !document.getElementById('cloudSaveBtn').hidden, null, { timeout: 20000 });
    await openSections(author.page);
    await author.page.fill('#custName', 'Meera Joshi');
    await author.page.fill('#custAddress', 'Kothrud, Pune');
    await settle(author.page);
    const cloudId = await author.page.evaluate(async () => { const r = await window.CloudBridge.saveToCloud(); return r && r.proposal && r.proposal.id; });
    assert.ok(cloudId, 'the quotation must reach the disposable cloud');
    await settle(author.page);
    await author.context.close();
    const serverRow = () => readDb().proposals.find((p) => p.id === cloudId);
    const serverForm = () => JSON.parse(serverRow().form_json);
    const aged = readDb();
    aged.proposals.find((p) => p.id === cloudId).updated_at = '2026-11-20T05:30:00.000Z';
    writeDb(aged);
    check('it is stored in the cloud dated the day it was written', serverForm().propDate === OLD, serverForm().propDate);

    /* ... and opened today from the Dashboard on another computer. */
    const cloud = await openStudio('/quotation.html?cloud=' + cloudId, { token });
    const tab = cloud.page;
    await tab.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } }); });
    await tab.waitForFunction(() => !window.CloudBridge.isOpening() && document.getElementById('custName').value === 'Meera Joshi', null, { timeout: 30000 });
    await openSections(tab);
    await tab.waitForTimeout(2500);
    s = await state(tab);
    check('opening it from the cloud changes nothing and saves nothing',
      untouched(s) && cloud.saves.length === 0 && serverRow().updated_at === '2026-11-20T05:30:00.000Z', { s, saves: cloud.saves });

    await tab.click('#cloudSaveBtn');
    await tab.waitForFunction(() => /Saved to cloud/.test(document.getElementById('statusMsg').textContent), null, { timeout: 20000 });
    s = await state(tab);
    check('"Save Quotation" on an unchanged quotation keeps its date', untouched(s) && serverForm().propDate === OLD, { s, saves: cloud.saves });

    await tab.click('#studioShareBtn');
    await tab.waitForSelector('#studioSharePopover:visible');
    await tab.click('[data-share-act="generate"][data-format="full"]');
    await tab.waitForFunction(() => !document.getElementById('studioShareFullReady').hidden, null, { timeout: 30000 });
    await tab.waitForTimeout(1500);
    s = await state(tab);
    const firstVersion = readDb().versions.filter((v) => v.proposal_id === cloudId);
    check('sharing an unchanged quotation keeps its date, in the Studio and in the published copy',
      untouched(s) && serverForm().propDate === OLD && firstVersion.length === 1 && JSON.parse(firstVersion[0].snapshot_json).form.propDate === OLD,
      { s, server: serverForm().propDate });
    await tab.mouse.click(900, 300);

    const before = cloud.saves.length;
    await show(tab, '#capacity');
    await tab.click('#capacity');
    await tab.keyboard.press('Control+a');
    await tab.keyboard.type('9');
    await tab.waitForFunction(() => document.getElementById('cloudChip').textContent === 'Saved in cloud', null, { timeout: 30000 });
    s = await dated(tab, DAY1_TEXT);
    await settle(tab);
    const after = cloud.saves.slice(before);
    check('changing it dates it today in the Studio', datedToday(s, DAY1, DAY1_TEXT) && s.valid === '25th December 2026', s);
    check('the change and its date reach the cloud together, in one save', after.length === 1 && after[0] === DAY1, after);
    check('the cloud copy now carries today\'s date and the change',
      serverForm().propDate === DAY1 && serverForm().capacity === '9' && serverRow().updated_at > '2026-12', serverForm().propDate);

    await tab.click('#studioShareBtn');
    await tab.waitForFunction(() => !document.getElementById('studioShareStaleBar').hidden, null, { timeout: 20000 });
    await tab.click('#studioSharePublishLatest');
    await tab.waitForFunction(() => document.getElementById('studioShareSyncPill').textContent.includes('v1.1'), null, { timeout: 30000 });
    await tab.waitForTimeout(2500);
    s = await state(tab);
    const versions = readDb().versions.filter((v) => v.proposal_id === cloudId)
      .map((v) => v.version_label + ' dated ' + JSON.parse(v.snapshot_json).form.propDate).sort();
    check('the customer link published after the change is dated today; the earlier one keeps its own date',
      versions.join(' | ') === '1.0 dated ' + OLD + ' | 1.1 dated ' + DAY1, versions);
    check('publishing does not leave the link looking out of date again',
      await tab.evaluate(() => document.getElementById('studioShareStaleBar').hidden) && s.date === DAY1 && serverForm().propDate === DAY1, s);
    await cloud.context.close();

    /* The Dashboard's "Download quotation" runs the Studio unattended. */
    const robot = await openStudio('/quotation.html?cloud=' + cloudId + '&autoDownloadDrive=1', { token, time: istTime(DAY2, '09:00') });
    const exported = await robot.page.waitForEvent('download', { timeout: 120000 }).catch(() => null);
    await robot.page.waitForTimeout(1500);
    s = await state(robot.page);
    check('an unattended download the next day does not re-date it', !!exported && s.date === DAY1 && serverForm().propDate === DAY1 &&
      robot.saves.every((date) => date === DAY1), { exported: !!exported, s, saves: robot.saves });
    await robot.context.close();

    check('no script errors in any of it', pageErrors.length === 0, pageErrors.slice(0, 3));
  } finally {
    await browser.close();
    server.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  if (fail) process.exit(1);
})().catch((error) => { console.error(error); process.exit(1); });
