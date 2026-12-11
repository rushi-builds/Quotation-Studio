/* A change the Studio has saved is in the cloud, stays there, and the label says where it is.
   Run: node qa/cloud-keeper.test.cjs     (CHROMIUM_PATH=/path/to/chrome to choose the browser)

   The Studio saved to the browser first and sent the cloud copy after it. The
   label read "Saved in this browser" either way, and the second step could
   stop without a word. Each case below left the newer wording in one browser
   while the Dashboard, another device and the customer's link kept the older
   one; each is reproduced against a disposable local server and must now end
   with the change in the cloud:

     - a second change typed while the first save was still travelling;
     - the tab closed, or the Dashboard opened, a moment after the change;
     - the connection gone when the tab was closed (sent on the next visit,
       from the Dashboard link and from the Studio alike);
     - the connection dropping and returning; the sign-in running out and
       coming back;
     - the cloud copy moving on by itself (a customer opened the link, so its
       status became "viewed") - the save used to be refused from then on;
     - moving to another quotation right after a change.

   And what must not happen:
     - when the wording really was changed on another device, nothing is
       overwritten: the user is told and chooses, both ways;
     - opening or looking at a quotation saves nothing;
     - the label never reads "Saved in cloud" for a change that is not there. */
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let pass = 0, fail = 0;
let diagnosis = '';
const check = (name, condition, detail) => {
  if (condition) { pass += 1; console.log('  ok   ' + name); }
  else { fail += 1; console.error('  FAIL ' + name + (detail === undefined ? '' : ' -> ' + JSON.stringify(detail).slice(0, 500))); }
};
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
    probe.on('error', reject);
  });
}

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-cloud-keeper-'));
  const dbPath = path.join(dataDir, 'db.json');
  const base = 'http://127.0.0.1:' + await freePort();
  const server = spawn(process.execPath, [path.join(ROOT, 'platform/local-server/server.js')], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, HOST: '127.0.0.1', PORT: base.split(':').pop(), QS_DATA_DIR: dataDir }
  });
  const readDb = () => JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  /* Written whole and then swapped in, the way the server writes it. A plain
     write empties the file first; a request that arrives in that instant reads
     half a file, the local server stops on it, and every later step fails
     with "connection refused" - about one run in seven. */
  const writeDb = (db) => {
    const whole = dbPath + '.qa-tmp';
    fs.writeFileSync(whole, JSON.stringify(db));
    fs.renameSync(whole, dbPath);
  };
  let executablePath = process.env.CHROMIUM_PATH || process.env.QA_EXECUTABLE_PATH;
  let args = ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'];
  if (!executablePath) {
    const bundle = (await import('@sparticuz/chromium')).default;
    executablePath = await bundle.executablePath();
    args = bundle.args.filter((a) => a !== '--single-process');
  }
  const browser = await chromium.launch({ executablePath, args, headless: true });
  const pageErrors = [];
  const token = 'tok_cloud_keeper_' + crypto.randomBytes(16).toString('hex');

  /* What the cloud holds for one quotation. */
  const row = (id) => readDb().proposals.find((p) => p.id === id);
  const cloud = (id) => {
    const r = row(id), content = JSON.parse(r.content_json || 'null'), form = JSON.parse(r.form_json || '{}');
    const texts = (((((content || {}).documentStudio || {}).pages || {}).pageWarranty || {}).variants || {}).default;
    return { revision: r.revision, status: r.status, updatedAt: r.updated_at, preparer: form.prepName || '',
      wording: Object.values((texts && texts.texts) || {}).map((t) => t.value) };
  };
  async function until(test, ms = 15000) {
    const end = Date.now() + ms;
    while (Date.now() < end) { try { if (test()) return true; } catch (_) {} await sleep(100); }
    return false;
  }

  /* One Studio tab. `context` reuses a browser profile (the same browser later). */
  async function studio(url, options = {}) {
    const context = options.context || await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Asia/Kolkata', locale: 'en-GB' });
    if (!options.context && options.token !== null) {
      await context.addInitScript((t) => { try { if (!sessionStorage.getItem('qa.keepToken')) { localStorage.setItem('qs.sessionToken', t); sessionStorage.setItem('qa.keepToken', '1'); } } catch (_) {} }, token);
    }
    if (!options.context) {
      await context.addInitScript(() => {
        try {
          if (localStorage.getItem('qa.noCloud') !== '1') return;
          const send = window.fetch;
          window.fetch = (url, opts) => (/\/api\//.test(String(url)) ? Promise.reject(new TypeError('Failed to fetch')) : send(url, opts));
        } catch (_) {}
      });
    }
    if (options.init) await context.addInitScript(options.init);
    const page = await context.newPage();
    const writes = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('request', (request) => {
      if (request.method() === 'GET' || !/\/api\/proposals(\/[^/]+)?$/.test(request.url())) return;
      let body = null; try { body = JSON.parse(request.postData() || 'null'); } catch (_) {}
      writes.push({ method: request.method(), keys: Object.keys(body || {}) });
    });
    await page.goto(base + url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__qsBooted && window.Render && Render.lastState && document.querySelector('.studio-ready'), null, { timeout: 45000 });
    await page.evaluate(() => document.fonts.ready);
    return { context, page, writes };
  }
  const keeperReady = (page) => page.waitForFunction(() => window.CloudKeeper && CloudKeeper.state().ready, null, { timeout: 30000 });
  const phaseIs = (page, phase, ms = 30000) => page.waitForFunction((p) => window.CloudKeeper && CloudKeeper.state().phase === p, phase, { timeout: ms }).then(() => true, () => false);
  const shown = (page) => page.evaluate(() => {
    const label = document.getElementById('saveIndicator'), note = document.getElementById('cloudKeepNote');
    return { label: label.textContent, cloud: label.dataset.cloud || '', chip: document.getElementById('cloudChip').textContent,
      note: note ? note.textContent : '', status: document.getElementById('statusMsg').textContent,
      phase: window.CloudKeeper ? CloudKeeper.state().phase : 'off' };
  });
  /* Wait for the label to read something (a slow machine reaches it later, never differently). */
  const labelReads = (page, pattern, ms = 15000) => page.waitForFunction((source) => new RegExp(source).test(document.getElementById('saveIndicator').textContent),
    pattern.source, { timeout: ms }).then(() => true, () => false);
  const inverter = (page) => page.evaluate(() => [...document.querySelectorAll('#v_wrWarranties .warr-card')][1].textContent.replace(/\s+/g, ' ').trim());
  /* Reword one line of the warranty page, the way "Pages, sections & text" stores it. */
  const reword = (page, from, to) => page.evaluate(([a, b]) => {
    const item = DocumentStudio.scan(pageWarranty, 'pageWarranty').texts.find((t) => t.label === a);
    if (!item) throw new Error('not on the warranty page: ' + a);
    DocumentStudio.setText('pageWarranty', item.key, b);
  }, [from, to]);
  const eightYears = (page) => reword(page, '5-Year Standard Warranty', '8-Year Standard Warranty');
  /* No connection, as the page meets it: every request fails at once. The test
     browser's own offline switch and request interception are not used for
     this - on the CI browser a request then sometimes hangs instead of
     failing, which tests the browser and not the Studio. */
  const cutConnection = (page) => page.evaluate(() => {
    if (!window.__qaFetch) window.__qaFetch = window.fetch;
    window.fetch = () => Promise.reject(new TypeError('Failed to fetch'));
  });
  const restoreConnection = (page) => page.evaluate(() => { window.fetch = window.__qaFetch; window.dispatchEvent(new Event('online')); });
  const openSections = (page) => page.evaluate(() => {
    document.getElementById('modeAll').click();
    document.querySelectorAll('#quoteForm details').forEach((d) => { d.open = true; });
  });
  /* A quotation written in the Studio and saved to the cloud once. */
  async function quotation(name) {
    const tab = await studio('/quotation.html?new=1');
    await tab.page.waitForFunction(() => !document.getElementById('cloudSaveBtn').hidden, null, { timeout: 30000 });
    await keeperReady(tab.page);
    await openSections(tab.page);
    await tab.page.fill('#custName', name);          /* (no address: changing one starts a site lookup on outside services) */
    await tab.page.waitForTimeout(600);
    await labelReads(tab.page, / \u00b7 \d{2}:\d{2}$/);        /* the browser's own save has finished */
    const fresh = await shown(tab.page);
    await tab.page.click('#cloudSaveBtn');
    await tab.page.waitForFunction(() => /Saved to cloud/.test(document.getElementById('statusMsg').textContent), null, { timeout: 30000 });
    const id = await tab.page.evaluate(() => CloudBridge.cloudIdFor(Proposals.activeId()));
    await phaseIs(tab.page, 'saved');
    return { ...tab, id, fresh };
  }
  const reopenFromDashboard = async (context, id, name) => {
    const tab = await studio('/quotation.html?cloud=' + id, { context });
    await tab.page.waitForFunction((n) => !CloudBridge.isOpening() && document.getElementById('custName').value === n, name, { timeout: 30000 });
    await keeperReady(tab.page);
    return tab;
  };
  const SAVED = /^Saved in cloud( · \d{2}:\d{2})?$/;

  try {
    for (let i = 0; i < 130; i++) {
      try { if ((await fetch(base + '/api/health')).ok) break; } catch (_) {}
      await sleep(150);
    }
    const stamp = new Date().toISOString();
    const db = readDb();
    db.users = (db.users || []).concat([{ id: 'usr_cloud_keeper_qa', email: 'cloud-keeper-qa@example.test', name: 'Keeper QA Owner', password_hash: '',
      role: 'owner', role_custom: null, department: 'Management', is_admin: 0, full_access: 1, phone: '', profile_done: 1, photo: '', photo_at: 0,
      theme: '', mail_off: 0, disabled: 0, last_seen: stamp, created_at: stamp, updated_at: stamp }]);
    const session = { token, user_id: 'usr_cloud_keeper_qa', device: 'QA', ip: '127.0.0.1', last_seen: stamp,
      expires_at: new Date(Date.now() + 86400000).toISOString(), created_at: stamp };
    db.sessions = (db.sessions || []).concat([session]);
    writeDb(db);

    /* =================== 1. The label says where the quotation is =================== */
    console.log('\nThe label says where the quotation is saved');
    let q = await quotation('Label One');
    check('a new quotation of a signed-in user reads "This browser only", not yet "cloud"',
      /^This browser only · \d{2}:\d{2}$/.test(q.fresh.label) && q.fresh.cloud === 'local', q.fresh);
    let s = await shown(q.page);
    check('after "Save Quotation" it reads "Saved in cloud"', SAVED.test(s.label) && s.cloud === 'saved', s);
    const menuLine = await q.page.evaluate(() => document.getElementById('backupScope').textContent);
    check('and the line in "Save, backup & reset" no longer says "Saves stay in this browser"',
      /kept in your cloud workspace/.test(menuLine) && !/stay in this browser/.test(menuLine) && /not the whole workspace/.test(menuLine), menuLine);
    await q.context.close();

    const guest = await studio('/quotation.html', { token: null });
    await guest.page.waitForTimeout(1500);
    const guestLabel = await labelReads(guest.page, /^Saved in this browser · \d{2}:\d{2}$/);
    s = await shown(guest.page);
    check('without a sign-in the label is the browser\'s own, as before', guestLabel && s.cloud === '', s);
    await guest.context.close();

    const typed = await studio('/quotation.html?new=1');
    await typed.page.waitForFunction(() => !document.getElementById('cloudSaveBtn').hidden, null, { timeout: 30000 });
    await keeperReady(typed.page);
    await openSections(typed.page);
    await typed.page.fill('#custName', 'Ctrl S Customer');
    await typed.page.waitForTimeout(600);
    await labelReads(typed.page, / \u00b7 \d{2}:\d{2}$/);
    await typed.page.keyboard.press('Control+s');
    const stored = await until(() => readDb().proposals.some((p) => p.customer_name === 'Ctrl S Customer'));
    await typed.page.waitForFunction(() => /cloud workspace at/.test(document.getElementById('statusMsg').textContent), null, { timeout: 20000 }).catch(() => {});
    s = await shown(typed.page);
    check('Ctrl+S stores a new quotation in the cloud and says so', stored && /Saved to your cloud workspace at/.test(s.status) && SAVED.test(s.label), s);
    await typed.context.close();

    /* =================== 2. Changes that used to stay in one browser =================== */
    console.log('\nChanges that used to stay behind in one browser');
    q = await quotation('Slow Two');
    await q.page.evaluate(() => {          /* a slow connection: every save takes 2.2 s longer to leave */
      const send = window.fetch;
      window.__qaPuts = [];
      window.fetch = (url, options) => {
        if (!(options && options.method === 'PUT' && /\/api\/proposals\//.test(String(url)))) return send(url, options);
        const entry = { at: Math.round(performance.now()), end: '' };
        window.__qaPuts.push(entry);
        return new Promise((resolve) => setTimeout(resolve, 2200)).then(() => send(url, options)).then(
          (res) => { entry.end = String(res.status); return res; }, (err) => { entry.end = 'x' + String(err && err.message).slice(0, 12); throw err; });
      };
    });
    q.writes.length = 0;
    await eightYears(q.page);
    const travelling = await labelReads(q.page, /^Saving to cloud\u2026$/);
    s = await shown(q.page);
    check('while a save is travelling the label reads "Saving to cloud"', travelling && s.cloud === 'pending', s);
    await reword(q.page, 'Extendable to 10 Years', 'Extendable to 12 Years');
    const both = await until(() => cloud(q.id).wording.includes('8-Year Standard Warranty') && cloud(q.id).wording.includes('Extendable to 12 Years'), 30000);
    await phaseIs(q.page, 'saved', both ? 30000 : 1000);
    if (!both) {
      /* Say what the Studio was doing, in one short line a CI annotation can carry. */
      diagnosis = await q.page.evaluate(() => {
        const k = window.CloudKeeper.state(), rec = k.record || {};
        return 'DIAG ph=' + k.phase + ' rec=' + rec.r + ' d=' + (rec.d || 0) + ' un=' + (window.CloudBridge.hasUnsavedChanges() ? 1 : 0) +
          ' vis=' + document.visibilityState + ' n=' + window.Proposals.list().length +
          ' puts=' + (window.__qaPuts || []).map((x) => x.at + ':' + x.end).join(',') + ' tr=' + k.trace;
      }).catch((e) => 'DIAG failed ' + e.message.slice(0, 60));
    }
    if (diagnosis) diagnosis += ' srv=' + cloud(q.id).revision;
    check('a second change made during the first save reaches the cloud as well', both && SAVED.test((await shown(q.page)).label), cloud(q.id));
    const sent = q.writes.filter((w) => w.method === 'PUT').length;
    await q.page.waitForTimeout(2500);
    check('with one save per change at most, and none while nothing changes',
      sent >= 1 && sent <= 2 && q.writes.filter((w) => w.method === 'PUT').length === sent, { sent, writes: q.writes.map((w) => w.method) });
    await q.context.close();

    q = await quotation('Closed Three');
    await eightYears(q.page);
    await q.page.waitForTimeout(100);
    /* Closing a tab: the page is told it is going (pagehide) and is gone at
       once. The event is dispatched here rather than left to the test
       browser, which does not always deliver it when a page is closed by
       remote control; the page really is destroyed straight after. */
    await q.page.evaluate(() => { window.dispatchEvent(new Event('pagehide')); });
    await q.page.close({ runBeforeUnload: false });
    /* The request sent on leaving normally arrives by itself (the next case
       holds that strictly). A page destroyed by remote control may take it
       down with it; then the next visit must deliver it. Either way: */
    const byItself = await until(() => cloud(q.id).wording.includes('8-Year Standard Warranty'), 4000);
    let again = await reopenFromDashboard(q.context, q.id, 'Closed Three');
    await until(() => cloud(q.id).wording.includes('8-Year Standard Warranty'));
    await again.page.waitForTimeout(1200);
    check('a tab closed a moment after the change does not lose it: the Dashboard link reads 8 years and so does the cloud',
      /8-Year Standard Warranty/.test(await inverter(again.page)) && cloud(q.id).wording.includes('8-Year Standard Warranty'), cloud(q.id));
    check('and it is sent once, not twice', again.writes.length === (byItself ? 0 : 1), { byItself, writes: again.writes });
    await q.context.close();

    q = await quotation('Dashboard Four');
    await eightYears(q.page);
    await q.page.waitForTimeout(60);
    await q.page.goto(base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    check('opening the Dashboard straight after a change delivers it too', await until(() => cloud(q.id).wording.includes('8-Year Standard Warranty')), cloud(q.id));
    await q.context.close();

    q = await quotation('Offline Five');
    await cutConnection(q.page);
    await eightYears(q.page);
    await q.page.waitForTimeout(900);
    await labelReads(q.page, /^Not in cloud yet/);
    await q.page.evaluate(() => { window.dispatchEvent(new Event('pagehide')); });
    await q.page.close({ runBeforeUnload: false });
    check('(with no connection when the tab closes, the cloud cannot have it yet)', cloud(q.id).wording.length === 0, cloud(q.id));
    again = await reopenFromDashboard(q.context, q.id, 'Offline Five');
    await phaseIs(again.page, 'saved');
    check('the next visit from the Dashboard sends it first and shows 8 years',
      cloud(q.id).wording.includes('8-Year Standard Warranty') && /8-Year Standard Warranty/.test(await inverter(again.page)), cloud(q.id));
    const recovery = again.writes[0] || { keys: [] };
    check('sending only what changed - the photographs are not uploaded again',
      again.writes.length === 1 && recovery.keys.includes('content') && !recovery.keys.includes('pageImages') && !recovery.keys.includes('projectImages') && recovery.keys.includes('baseRevision'), again.writes);
    await q.context.close();

    q = await quotation('Offline Six');
    await cutConnection(q.page);
    await eightYears(q.page);
    await q.page.waitForTimeout(900);
    await labelReads(q.page, /^Not in cloud yet/);
    await q.page.close({ runBeforeUnload: false });
    again = await studio('/quotation.html', { context: q.context });
    await keeperReady(again.page);
    const resumed = await until(() => cloud(q.id).wording.includes('8-Year Standard Warranty'));
    check('so does opening the Studio itself', resumed && await labelReads(again.page, SAVED), cloud(q.id));
    await q.context.close();

    q = await quotation('Unreachable Six-B');
    await q.page.evaluate(() => localStorage.setItem('qa.noCloud', '1'));   /* a whole visit during which the cloud never answers */
    await q.page.close();
    again = await studio('/quotation.html', { context: q.context });
    await eightYears(again.page);
    await again.page.waitForTimeout(900);
    const ownLabel = await labelReads(again.page, /^Saved in this browser · \d{2}:\d{2}$/);
    s = await shown(again.page);
    check('(a visit during which the cloud never answers keeps the browser\'s own label)', ownLabel && cloud(q.id).wording.length === 0, s);
    await again.page.evaluate(() => localStorage.removeItem('qa.noCloud'));
    await again.page.close({ runBeforeUnload: false });
    again = await studio('/quotation.html', { context: q.context });
    await keeperReady(again.page);
    check('and what was changed then is sent on the next visit', await until(() => cloud(q.id).wording.includes('8-Year Standard Warranty')), cloud(q.id));
    await q.context.close();

    q = await quotation('Blip Seven');
    await cutConnection(q.page);
    await eightYears(q.page);
    await phaseIs(q.page, 'waiting');
    const waitingLabel = await labelReads(q.page, /^Not in cloud yet \u00b7 retrying$/);
    s = await shown(q.page);
    check('with the connection gone the label reads "Not in cloud yet", never "Saved in cloud"', waitingLabel && s.chip !== 'Saved in cloud' && cloud(q.id).wording.length === 0, s);
    await restoreConnection(q.page);
    check('and when it returns the change is sent without another keystroke', await until(() => cloud(q.id).wording.includes('8-Year Standard Warranty')) && await labelReads(q.page, SAVED), cloud(q.id));
    await q.context.close();

    q = await quotation('Signed Out Eight');
    let live = readDb(); live.sessions = []; writeDb(live);
    await eightYears(q.page);
    await phaseIs(q.page, 'signedout');
    s = await shown(q.page);
    check('signed out, the label and the cloud chip say so and a note explains', s.label === 'Not in cloud \u00b7 sign in' && s.chip === 'Sign in on Dashboard' && /signed out/i.test(s.note) && cloud(q.id).wording.length === 0, s);
    live = readDb(); live.sessions = [session]; writeDb(live);
    await q.page.evaluate((t) => {      /* signing in again in another tab writes the token back */
      localStorage.setItem('qs.sessionToken', t); sessionStorage.setItem('qs.sessionToken', t);
      window.dispatchEvent(new StorageEvent('storage', { key: 'qs.sessionToken', newValue: t }));
    }, token);
    check('after signing in again the change is sent by itself', await phaseIs(q.page, 'saved') && cloud(q.id).wording.includes('8-Year Standard Warranty') && !(await shown(q.page)).note, await shown(q.page));
    await q.context.close();

    q = await quotation('Viewed Nine');
    live = readDb();
    const viewed = live.proposals.find((p) => p.id === q.id);     /* what the server does when the customer opens the link */
    viewed.status = 'viewed'; viewed.revision = (viewed.revision || 1) + 1; viewed.updated_at = new Date().toISOString();
    writeDb(live);
    await eightYears(q.page);
    const arrived = await until(() => cloud(q.id).wording.includes('8-Year Standard Warranty'));
    await phaseIs(q.page, 'saved');
    s = await shown(q.page);
    check('after a customer opened the link (status "viewed") a change is still saved', arrived && SAVED.test(s.label) && !s.note, { cloud: cloud(q.id), s });
    check('and the status the cloud had moved to is kept', cloud(q.id).status === 'viewed', cloud(q.id));
    await q.context.close();

    /* The same, when the change is delivered late: by the next visit instead of by this tab. */
    for (const way of ['the Dashboard link', 'the Studio']) {
      q = await quotation('Viewed Late ' + way.split(' ').pop());
      live = readDb();
      const seenByCustomer = live.proposals.find((p) => p.id === q.id);
      seenByCustomer.status = 'viewed'; seenByCustomer.revision = (seenByCustomer.revision || 1) + 1; seenByCustomer.updated_at = new Date().toISOString();
      writeDb(live);
      await cutConnection(q.page);
      await eightYears(q.page);
      await q.page.waitForTimeout(900);
      await labelReads(q.page, /^Not in cloud yet/);
      await q.page.close({ runBeforeUnload: false });
      again = way === 'the Studio' ? await studio('/quotation.html', { context: q.context }) : await reopenFromDashboard(q.context, q.id, 'Viewed Late ' + way.split(' ').pop());
      await keeperReady(again.page);
      const late = await until(() => cloud(q.id).wording.includes('8-Year Standard Warranty'));
      await reword(again.page, 'Extendable to 10 Years', 'Extendable to 12 Years');
      const later = await until(() => cloud(q.id).wording.includes('Extendable to 12 Years'));
      check('sent by the next visit through ' + way + ', the status "viewed" is still kept - also by the save after it',
        late && later && cloud(q.id).status === 'viewed', cloud(q.id));
      await q.context.close();
    }

    q = await quotation('Reload Nine-B');
    await q.page.evaluate(async () => {
      window.__qsLoadActive();                      /* the Studio loads the quotation again (it does after numbering a new one) ... */
      await Promise.resolve(); await Promise.resolve();
      const item = DocumentStudio.scan(pageWarranty, 'pageWarranty').texts.find((t) => t.label === '5-Year Standard Warranty');
      DocumentStudio.setText('pageWarranty', item.key, '8-Year Standard Warranty');   /* ... and the next keystroke is handled before any timer */
    });
    check('a change made the instant a quotation has been loaded is not mistaken for its loaded state',
      await until(() => cloud(q.id).wording.includes('8-Year Standard Warranty')), { cloud: cloud(q.id), s: await shown(q.page) });
    await q.context.close();

    q = await quotation('Switch Ten');
    const other = await q.page.evaluate(() => Proposals.list().find((p) => p.id !== Proposals.activeId()).id);
    await eightYears(q.page);
    await q.page.evaluate((id) => {
      const select = document.getElementById('proposalSelect');
      if (![...select.options].some((o) => o.value === id)) select.add(new Option(id, id));
      select.value = id; select.dispatchEvent(new Event('change', { bubbles: true }));
    }, other);
    check('moving to another quotation right after a change still delivers it', await until(() => cloud(q.id).wording.includes('8-Year Standard Warranty')), cloud(q.id));
    await q.context.close();

    /* =================== 3. What must not happen =================== */
    console.log('\nWhat must not happen');
    q = await quotation('Quiet Eleven');
    await q.page.close();
    const before = JSON.stringify(cloud(q.id));
    again = await studio('/quotation.html', { context: q.context });
    await keeperReady(again.page);
    await again.page.waitForTimeout(2000);
    await again.page.evaluate(() => { window.dispatchEvent(new Event('pagehide')); });
    await again.page.waitForTimeout(1200);
    check('opening the Studio on a saved quotation and leaving it sends nothing', again.writes.length === 0 && JSON.stringify(cloud(q.id)) === before, again.writes);
    await again.page.close();
    again = await reopenFromDashboard(q.context, q.id, 'Quiet Eleven');
    await again.page.waitForTimeout(2000);
    await again.page.evaluate(() => { window.dispatchEvent(new Event('pagehide')); });
    await again.page.waitForTimeout(1200);
    check('nor does opening it from the Dashboard', again.writes.length === 0 && JSON.stringify(cloud(q.id)) === before, again.writes);
    await q.context.close();

    /* The wording really changed on another device. */
    async function changedElsewhere(name) {
      const mine = await quotation(name);
      const theirs = await studio('/quotation.html?cloud=' + mine.id);
      await theirs.page.waitForFunction((n) => !CloudBridge.isOpening() && document.getElementById('custName').value === n, name, { timeout: 30000 });
      await openSections(theirs.page);
      await theirs.page.fill('#prepName', 'Other Device');
      await until(() => cloud(mine.id).preparer === 'Other Device');
      await theirs.context.close();
      await eightYears(mine.page);
      await phaseIs(mine.page, 'conflict');
      return mine;
    }
    q = await changedElsewhere('Conflict Twelve');
    s = await shown(q.page);
    check('changed on another device: this tab\'s version does not replace it', cloud(q.id).preparer === 'Other Device' && cloud(q.id).wording.length === 0, cloud(q.id));
    check('the label and a note say so, with both choices',
      s.label === 'Not in cloud \u00b7 changed elsewhere' && /changed somewhere else/.test(s.note) && /Save my version to cloud/.test(s.note) && /Open the cloud version/.test(s.note), s);
    await q.page.click('#cloudKeepNote button:has-text("Save my version to cloud")');
    await phaseIs(q.page, 'saved');
    check('"Save my version to cloud" puts this tab\'s version there', cloud(q.id).preparer === '' && cloud(q.id).wording.includes('8-Year Standard Warranty') && !(await shown(q.page)).note, cloud(q.id));
    await q.context.close();

    q = await changedElsewhere('Conflict Thirteen');
    const copies = await q.page.evaluate(() => Proposals.list().length);
    await q.page.click('#cloudKeepNote button:has-text("Open the cloud version")');
    await q.page.waitForFunction(() => document.getElementById('prepName').value === 'Other Device', null, { timeout: 30000 }).catch(() => {});
    await phaseIs(q.page, 'saved');
    s = await shown(q.page);
    check('"Open the cloud version" shows the other device\'s version and leaves the cloud alone',
      await q.page.inputValue('#prepName') === 'Other Device' && /5-Year Standard Warranty/.test(await inverter(q.page)) && cloud(q.id).wording.length === 0 && !s.note, { s, cloud: cloud(q.id) });
    check('this tab\'s own version is kept in the browser, not thrown away', await q.page.evaluate(() => Proposals.list().length) === copies + 1);
    await q.context.close();

    q = await quotation('Diverged Fourteen');
    await cutConnection(q.page);
    await eightYears(q.page);
    await q.page.waitForTimeout(900);
    await labelReads(q.page, /^Not in cloud yet/);
    await q.page.close({ runBeforeUnload: false });
    const elsewhere = await studio('/quotation.html?cloud=' + q.id);
    await elsewhere.page.waitForFunction(() => !CloudBridge.isOpening() && document.getElementById('custName').value === 'Diverged Fourteen', null, { timeout: 30000 });
    await openSections(elsewhere.page);
    await elsewhere.page.fill('#prepName', 'Other Device');
    await until(() => cloud(q.id).preparer === 'Other Device');
    await elsewhere.context.close();
    again = await reopenFromDashboard(q.context, q.id, 'Diverged Fourteen');
    await again.page.waitForFunction(() => /never reached the cloud/.test(document.getElementById('statusMsg').textContent), null, { timeout: 15000 }).catch(() => {});
    await again.page.waitForTimeout(1200);
    s = await shown(again.page);
    check('a change left behind is not sent once another device has changed the quotation',
      again.writes.length === 0 && cloud(q.id).preparer === 'Other Device' && cloud(q.id).wording.length === 0 && /never reached the cloud/.test(s.status), { writes: again.writes, s });
    await q.context.close();

    /* =================== 4. Switched off =================== */
    console.log('\nSwitched off for one browser');
    const off = await studio('/quotation.html?new=1', { init: () => { try { localStorage.setItem('qstudio.cloudKeeper', 'off'); } catch (_) {} } });
    await off.page.waitForFunction(() => !document.getElementById('cloudSaveBtn').hidden, null, { timeout: 30000 });
    await openSections(off.page);
    await off.page.fill('#custName', 'Switched Off');
    await off.page.click('#cloudSaveBtn');
    await off.page.waitForFunction(() => /Saved to cloud/.test(document.getElementById('statusMsg').textContent), null, { timeout: 30000 });
    const offId = await off.page.evaluate(() => CloudBridge.cloudIdFor(Proposals.activeId()));
    await eightYears(off.page);
    s = await shown(off.page);
    check('the earlier behaviour remains: the keeper is absent, the label is the browser\'s, a change is still sent once',
      s.phase === 'off' && await until(() => cloud(offId).wording.includes('8-Year Standard Warranty')) && await labelReads(off.page, /^Saved in this browser · \d{2}:\d{2}$/), s);
    await off.context.close();

    check('no script error in any Studio tab', pageErrors.length === 0, pageErrors.slice(0, 4));
  } catch (error) {
    fail += 1;
    console.error('  FAIL (stopped) ' + (error && error.stack ? error.stack : error));
  } finally {
    await browser.close().catch(() => {});
    server.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  if (diagnosis) console.error(diagnosis);
  process.exitCode = fail ? 1 : 0;
})();
