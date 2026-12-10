/* Browser-side Excel catalogue sync, end to end in a real browser.
   Run: node qa/catalogue-browser-sync-browser.test.cjs
        (QA_EXECUTABLE_PATH=/path/to/chrome to choose the browser)

   The page, its scripts and the workbook reader are the shipped files. The
   /api/catalogue* requests are answered by the REAL Worker code (run in this
   process) against a disposable in-memory database and a stand-in Google
   Drive, so nothing here touches a live account, workbook or service.

   It proves what the owner sees on a host where the server cannot read the
   workbook itself (Cloudflare Workers Free, 10 ms CPU per request):
     - pressing Sync reads the workbook in the browser and saves it: one
       relay request, one small save request, no server-side workbook read;
     - a failure is explained in words on the card, not just "Retry sync";
     - an older back end without the new routes still syncs the original way. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createHash, generateKeyPairSync } = require('node:crypto');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const FIXTURE = fs.readFileSync(path.join(__dirname, 'fixtures', 'catalogue-fixture.xlsm'));
const FILE_ID = 'exact-fixture-workbook';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.webmanifest': 'application/manifest+json' };
const md5 = (bytes) => createHash('md5').update(bytes).digest('hex');

let pass = 0, fail = 0;
const check = (name, condition, detail) => {
  if (condition) { pass += 1; console.log('  ok', name); }
  else { fail += 1; console.error('  FAIL', name, detail === undefined ? '' : '-> ' + String(detail).slice(0, 300)); }
};

(async () => {
  const { memDb } = await import('./catalogue-db-fixture.mjs');
  const worker = (await import('../platform/cloudflare/src/worker.js')).default;
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const db = memDb();
  const env = { DB: db, GOOGLE_DRIVE_PRODUCT_CATALOG_FILE_ID: FILE_ID,
    GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: 'catalogue@example.test', private_key: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) }) };

  /* Stand-in Google Drive for the Worker code running in this process. */
  const drive = { bytes: FIXTURE, name: 'Exact catalogue.xlsm', downloads: 0 };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const u = new URL(String(url));
    if (u.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'disposable-test-token' });
    if (u.hostname !== 'www.googleapis.com') return realFetch(url, options);
    if (u.searchParams.get('alt') === 'media') { drive.downloads += 1; return new Response(drive.bytes); }
    return Response.json({ id: FILE_ID, name: drive.name, md5Checksum: md5(drive.bytes), modifiedTime: '2026-12-10T05:00:00Z', version: '7', size: drive.bytes.length });
  };

  /* mode: 'current' = back end with the browser-sync routes; 'older' = a back
     end deployed before them; 'older-1102' = that older back end on a plan
     whose CPU limit stops the one-request sync (what production did). */
  const state = { mode: 'current', changeBeforeImport: false, seen: [] };
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const json = (status, body) => { response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify(body)); };
    if (url.pathname.startsWith('/api/')) {
      if (!url.pathname.startsWith('/api/catalogue')) return json(404, { error: 'Disposable QA: endpoint not connected' });
      const chunks = []; for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const route = request.method + ' ' + url.pathname;
      state.seen.push(route + (body.length ? ' (' + body.length + ' bytes)' : ''));
      const browserRoute = url.pathname === '/api/catalogue/workbook' || url.pathname === '/api/catalogue/import';
      if (browserRoute && state.mode !== 'current') return json(404, { error: 'Not found' });
      if (route === 'POST /api/catalogue/sync' && state.mode === 'older-1102') {
        response.writeHead(503, { 'content-type': 'text/plain; charset=UTF-8' }); return response.end('error code: 1102');
      }
      if (route === 'POST /api/catalogue/import' && state.changeBeforeImport) drive.bytes = Buffer.concat([FIXTURE, Buffer.from('saved again while the browser was reading')]);
      try {
        const reply = await worker.fetch(new Request('http://workspace.test' + url.pathname + url.search, {
          method: request.method, headers: { 'X-QS-Session': request.headers['x-qs-session'] || '', 'Content-Type': 'application/json', Origin: 'http://workspace.test' },
          body: request.method === 'GET' ? undefined : body
        }), env);
        const headers = {}; reply.headers.forEach((value, key) => { headers[key] = value; });
        response.writeHead(reply.status, headers);
        return response.end(Buffer.from(await reply.arrayBuffer()));
      } catch (error) { return json(500, { error: String(error && error.message || error) }); }
    }
    const relative = url.pathname === '/' ? '/quotation.html' : decodeURIComponent(url.pathname);
    const file = path.normalize(path.join(ROOT, relative));
    if (!file.startsWith(ROOT)) { response.writeHead(403); return response.end(); }
    if (relative === '/assets/js/catalogue-reader.js') state.seen.push('GET reader script');
    fs.readFile(file, (error, buffer) => {
      if (error) { response.writeHead(404); return response.end('not found'); }
      response.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
      response.end(buffer);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;

  let executablePath = process.env.QA_EXECUTABLE_PATH, args = ['--no-sandbox', '--disable-dev-shm-usage'];
  if (!executablePath) {
    try { const chrome = (await import('@sparticuz/chromium')).default; executablePath = await chrome.executablePath(); args = chrome.args.filter((a) => a !== '--single-process'); } catch (_) { executablePath = ''; }
  }
  const browser = await chromium.launch(executablePath ? { executablePath, args, headless: true } : { channel: process.env.QA_CHANNEL || 'chrome', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await context.addInitScript(() => { try { localStorage.setItem('qs.sessionToken', 'owner-token'); localStorage.setItem('qs.keepSignedIn', '1'); } catch (_) {} });
    await context.route('https://drive.google.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<title>Disposable workbook fixture</title>' }));
    const page = await context.newPage();
    const errors = []; page.on('pageerror', (error) => errors.push(error.message)); page.on('dialog', (dialog) => dialog.accept());
    const ui = () => page.evaluate(() => {
      const detail = document.getElementById('catalogueSyncDetail'), stored = JSON.parse(localStorage.getItem('qsCloudCatalogue') || 'null');
      return { state: catalogueStatusLink.dataset.state, label: catalogueSyncStatus.textContent, detailShown: !!detail && !detail.hidden, detail: detail ? detail.textContent : null,
        sha: stored && stored.sha, models: EquipmentStore.cat().modules.map((m) => m.model), buttonEnabled: !syncCatalogueBtn.disabled };
    });
    const press = async (expected) => {
      state.seen.length = 0;
      await page.click('#syncCatalogueBtn');
      await page.waitForFunction((want) => catalogueStatusLink.dataset.state === want && !syncCatalogueBtn.disabled, expected, { timeout: 20000 });
      return ui();
    };
    const only = (prefix) => state.seen.filter((entry) => entry.startsWith(prefix));

    await page.goto(base + '/quotation.html');
    await page.waitForFunction(() => window.ExcelCatalogue && window.Render && Render.lastState && document.querySelector('.studio-ready') && catalogueStatusLink.dataset.state === 'not-synced', null, { timeout: 30000 });
    check('reader script is not loaded just by opening the Studio', !state.seen.includes('GET reader script') && await page.evaluate(() => !window.CatalogueReader));
    await page.click('#catalogueStatusLink');
    check('card opens; nothing is synced by navigation', await page.evaluate(() => excelCataloguePanel.open) && db.batches.length === 0 && drive.downloads === 0);

    /* ---------- 1. the sync that production could not finish ---------- */
    let view = await press('up-to-date');
    check('Sync ends "System up to date"', view.label === 'System up to date', view.label);
    check('workbook relayed once, rows saved once, one-request server sync never called',
      only('GET /api/catalogue/workbook').length === 1 && only('POST /api/catalogue/import').length === 1 && only('POST /api/catalogue/sync').length === 0, state.seen.join(' | '));
    check('reader script fetched on demand, once', only('GET reader script').length === 1);
    check('server downloaded the workbook only to relay it', drive.downloads === 1, drive.downloads);
    check('rows saved in one atomic batch', db.batches.length === 1 && db.rows.length === 5, db.batches.length + ' batches / ' + db.rows.length + ' rows');
    check('saved revision is the one the browser read', db.meta.get('sourceRevision') === md5(FIXTURE) && db.meta.get('sha') === createHash('sha256').update(FIXTURE).digest('hex'));
    check('browser fingerprint equals the server-stored one', view.sha === db.meta.get('sha'), view.sha);
    check('workbook models are selectable in the Studio', view.models.includes('Bi-55-520') && view.models.includes('Bi-55-545'), view.models.join(','));
    check('no failure text after a good sync', view.detailShown === false);
    const savedBody = only('POST /api/catalogue/import')[0] || '';
    check('save request is small (rows only, never the workbook)', Number((/\((\d+) bytes\)/.exec(savedBody) || [])[1]) < FIXTURE.length * 3, savedBody);

    /* ---------- 2. a failure is explained on the card ---------- */
    const good = JSON.stringify({ rows: db.rows, meta: [...db.meta] });
    state.changeBeforeImport = true;
    view = await press('error');
    state.changeBeforeImport = false;
    check('failed sync shows "Retry sync"', view.label === 'Retry sync', view.label);
    check('...and says why, in words, on the card', view.detailShown && /Excel changed during sync/.test(view.detail), view.detail);
    check('last good catalogue kept on the server', JSON.stringify({ rows: db.rows, meta: [...db.meta] }) === good);
    check('last good catalogue kept in the browser', view.sha === createHash('sha256').update(FIXTURE).digest('hex'));
    check('Sync can be pressed again', view.buttonEnabled === true);
    view = await press('up-to-date');
    check('retry succeeds and the failure text is gone', view.detailShown === false && view.sha === createHash('sha256').update(drive.bytes).digest('hex'), view.detail);

    /* ---------- 3. an older back end (new routes missing) still syncs ---------- */
    state.mode = 'older';
    drive.bytes = Buffer.concat([FIXTURE, Buffer.from('third revision')]);
    await page.evaluate(() => ExcelCatalogue.refresh(true));
    await page.waitForFunction(() => catalogueStatusLink.dataset.state === 'outdated');
    view = await press('up-to-date');
    check('older back end: falls back to the one-request sync', only('POST /api/catalogue/sync').length === 1 && only('POST /api/catalogue/import').length === 0, state.seen.join(' | '));
    check('older back end: catalogue updated', view.sha === createHash('sha256').update(drive.bytes).digest('hex'));

    /* ---------- 4. what production showed, now with the reason ---------- */
    state.mode = 'older-1102';
    drive.bytes = Buffer.concat([FIXTURE, Buffer.from('fourth revision')]);
    await page.evaluate(() => ExcelCatalogue.refresh(true));
    await page.waitForFunction(() => catalogueStatusLink.dataset.state === 'outdated');
    const beforeSha = view.sha;
    view = await press('error');
    check('CPU-limit failure is named (Cloudflare error 1102)', view.detailShown && /1102/.test(view.detail) && /CPU limit/.test(view.detail), view.detail);
    check('...and says the server update is not live yet', /not live on the server yet/.test(view.detail), view.detail);
    check('catalogue untouched by the stopped request', view.sha === beforeSha);

    /* ---------- 5. the same workbook, once the back end has the routes ---------- */
    state.mode = 'current';
    view = await press('up-to-date');
    check('same workbook syncs once the routes exist', view.sha === createHash('sha256').update(drive.bytes).digest('hex') && only('POST /api/catalogue/sync').length === 0);
    check('failure text cleared', view.detailShown === false);

    /* ---------- layout: the reason line must not break the compact card ---------- */
    state.changeBeforeImport = true; await press('error'); state.changeBeforeImport = false;
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const box = await page.evaluate(() => { const card = document.getElementById('eqCatalog').getBoundingClientRect(), line = document.getElementById('catalogueSyncDetail').getBoundingClientRect();
        return { inside: line.left >= card.left - 0.5 && line.right <= card.right + 0.5, height: line.height, overflow: document.documentElement.scrollWidth > innerWidth + 1 }; });
      check('reason line stays inside the card at ' + width + 'px', box.inside && box.height > 0 && box.height < 90 && !box.overflow, JSON.stringify(box));
    }
    fs.mkdirSync(path.join(__dirname, 'shots', 'excel-catalogue'), { recursive: true });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.locator('#excelCataloguePanel').screenshot({ path: path.join(__dirname, 'shots', 'excel-catalogue', 'sync-failure-reason.png') });

    check('no page errors', errors.length === 0, errors.join(' | '));
    console.log(fail === 0
      ? 'PASS (' + pass + '): workbook read in the browser, relayed and saved without a server-side read; failures explained on the card; older back ends still sync'
      : 'FAILED: ' + fail + ' of ' + (pass + fail));
  } finally {
    await browser.close();
    server.close();
    globalThis.fetch = realFetch;
  }
  assert.equal(fail, 0);
})().catch((error) => { console.error(error); process.exit(1); });
