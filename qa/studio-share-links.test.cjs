/* End-to-end verification: Studio Footer Share Link (Option A primary split),
 * separate Full (Detailed) vs Short (9-Page) customer portal links, Cloud &
 * Dashboard sync (versions, links, sends, open counts, revocation), and
 * boxed "Save, backup & reset" with outside-click / Escape dismissal.
 * Runs against an isolated disposable local server + temp data dir. */
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const SHOTS = path.join(__dirname, 'shots', 'studio-share-links');
fs.mkdirSync(SHOTS, { recursive: true });

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

async function waitHealth(base, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(base + '/api/health');
      if (r.ok) return;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('Local test server did not become healthy at ' + base);
}

(async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-share-qa-'));
  const port = await freePort();
  const base = 'http://127.0.0.1:' + port;
  const proc = spawn(process.execPath, [path.join(ROOT, 'platform/local-server/server.js')], {
    cwd: ROOT,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), QS_DATA_DIR: tmpDir },
    stdio: 'ignore'
  });

  const pkg = await import('@sparticuz/chromium');
  const bundle = pkg.default || pkg;
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || await bundle.executablePath(),
    args: bundle.args.filter((a) => a !== '--single-process'),
    headless: true
  });

  try {
    await waitHealth(base);
    const staffCtx = await browser.newContext({ viewport: { width: 1440, height: 1020 } });
    const page = await staffCtx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    // Seed disposable test owner session into isolated temp db.json.
    const dbPath = path.join(tmpDir, 'db.json');
    let store = {};
    try { store = JSON.parse(fs.readFileSync(dbPath, 'utf8')); } catch (_) {}
    if (!Array.isArray(store.users)) store.users = [];
    if (!Array.isArray(store.sessions)) store.sessions = [];
    const qaTok = 'tok_share_qa_' + crypto.randomBytes(16).toString('hex');
    const nowIso = new Date().toISOString();
    store.users.push({
      id: 'usr_share_qa',
      email: 'share-qa@example.test',
      name: 'Share QA Owner',
      password_hash: '',
      role: 'owner',
      role_custom: null,
      department: 'Management',
      is_admin: 0,
      full_access: 1,
      phone: '',
      profile_done: 1,
      photo: '',
      photo_at: 0,
      theme: '',
      mail_off: 0,
      disabled: 0,
      last_seen: nowIso,
      created_at: nowIso,
      updated_at: nowIso
    });
    store.sessions.push({
      token: qaTok,
      user_id: 'usr_share_qa',
      device: 'QA',
      ip: '127.0.0.1',
      last_seen: nowIso,
      expires_at: new Date(Date.now() + 86400000).toISOString(),
      created_at: nowIso
    });
    fs.writeFileSync(dbPath, JSON.stringify(store));

    await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.PlatformAPI);
    await page.evaluate((tok) => {
      window.PlatformAPI.setSessionToken(tok);
    }, qaTok);

    await page.goto(base + '/quotation.html', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.Render?.lastState && document.querySelector('.studio-ready'));
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (txt) => { window.__qsCopied = txt; } }
      });
    });

    // 1. Verify Option A primary split + boxed Save, backup & reset geometry.
    const layout = await page.evaluate(() => {
      const dl = document.getElementById('downloadBtn').getBoundingClientRect();
      const sh = document.getElementById('studioShareBtn').getBoundingClientRect();
      const cv = document.getElementById('custViewBtn').getBoundingClientRect();
      const tl = document.querySelector('.studio-tools > summary');
      const tlr = tl.getBoundingClientRect();
      const tls = getComputedStyle(tl);
      return {
        primarySameRow: Math.abs(dl.top - sh.top) <= 2 && Math.abs(dl.height - sh.height) <= 2 && sh.left > dl.right,
        secondarySameRow: Math.abs(cv.top - tlr.top) <= 2 && Math.abs(cv.height - tlr.height) <= 2 && tlr.left > cv.right,
        toolsBorderPx: parseFloat(tls.borderTopWidth),
        toolsRadiusPx: parseFloat(tls.borderTopLeftRadius),
        toolsBg: tls.backgroundColor
      };
    });
    assert(layout.primarySameRow, 'Download PDF and Share link must sit side-by-side on the primary row');
    assert(layout.secondarySameRow, 'Customer view and Save, backup & reset must sit side-by-side on the secondary row');
    assert(layout.toolsBorderPx >= 1, 'Save, backup & reset must have a visible border box');
    assert(layout.toolsRadiusPx >= 6, 'Save, backup & reset must have rounded button corners');
    assert.equal(layout.toolsBg, 'rgb(255, 255, 255)', 'Save, backup & reset must have a crisp white surface');
    console.log('PASS: footer layout (Option A primary split + twin boxed secondary buttons) verified');

    // Capture clean closed footer screenshot.
    await page.locator('.form-actions').screenshot({ path: path.join(SHOTS, 'footer-closed.png') });

    // 2. Verify outside-click & Escape dismissal on both .studio-tools and #studioShareMenu.
    await page.click('.studio-tools > summary');
    assert.equal(await page.evaluate(() => document.querySelector('.studio-tools').open), true);
    await page.locator('.form-panel').screenshot({ path: path.join(SHOTS, 'tools-open.png') });
    await page.mouse.click(900, 300); // Click outside on the A4 preview panel
    assert.equal(await page.evaluate(() => document.querySelector('.studio-tools').open), false, 'Outside click must close Save, backup & reset');

    await page.click('.studio-tools > summary');
    assert.equal(await page.evaluate(() => document.querySelector('.studio-tools').open), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.querySelector('.studio-tools').open), false, 'Escape must close Save, backup & reset');

    await page.click('#studioShareBtn');
    assert.equal(await page.evaluate(() => document.getElementById('studioShareMenu').open), true);
    // Mutual exclusion: clicking .studio-tools closes #studioShareMenu
    await page.click('.studio-tools > summary');
    assert.equal(await page.evaluate(() => document.getElementById('studioShareMenu').open), false, 'Opening tools must close Share menu');
    assert.equal(await page.evaluate(() => document.querySelector('.studio-tools').open), true);
    await page.mouse.click(900, 300);
    assert.equal(await page.evaluate(() => document.querySelector('.studio-tools').open), false);
    console.log('PASS: outside-click, Escape, and mutual-exclusion dismissal verified');

    // 3. Generate separate Full Proposal Link and Short Proposal (9-Page) Link.
    await page.fill('#custName', 'Shri Rajesh Kulkarni');
    await page.fill('#capacity', '15');
    await page.waitForFunction(() => window.Render?.lastState?.custName === 'Shri Rajesh Kulkarni');

    await page.click('#studioShareBtn');
    await page.waitForSelector('#studioSharePopover:visible');
    await page.click('[data-share-act="generate"][data-format="full"]');
    await page.waitForFunction(() => !document.getElementById('studioShareFullReady').hidden);
    const fullUrl = await page.inputValue('#studioShareFullInput');
    assert.match(fullUrl, /\/portal\.html\?t=.*-full-[0-9a-f]{40}$/i, 'Full link must have its own dedicated -full- token');
    assert.equal(await page.evaluate(() => window.__qsCopied), fullUrl, 'Generating Full link copies it to clipboard');

    await page.click('[data-share-act="generate"][data-format="power"]');
    await page.waitForFunction(() => !document.getElementById('studioShareShortReady').hidden);
    const shortUrl = await page.inputValue('#studioShareShortInput');
    assert.match(shortUrl, /\/portal\.html\?t=.*-short-[0-9a-f]{40}$/i, 'Short link must have its own dedicated -short- token');
    assert.notEqual(fullUrl, shortUrl, 'Full and Short proposal links must be distinct tokens');
    assert.equal(await page.evaluate(() => window.__qsCopied), shortUrl, 'Generating Short link copies it to clipboard');
    assert.equal(await page.evaluate(() => document.getElementById('studioShareDot').hidden), false, 'Active link indicator dot must light up');

    await page.locator('.form-panel').screenshot({ path: path.join(SHOTS, 'share-popover-both-links.png') });
    console.log('PASS: separate Full (-full-) and Short (-short-) links generated & copied');

    // 4. Verify Customer Portal opens Full link in Detailed mode (locked) and Short link directly in 9-Page mode (locked).
    const custCtx = await browser.newContext({ viewport: { width: 1360, height: 960 } });
    const fullPortal = await custCtx.newPage();
    await fullPortal.goto(fullUrl, { waitUntil: 'networkidle' });
    await fullPortal.waitForFunction(() => !document.getElementById('portalMain').hidden && !!window.Render?.lastState);
    const fullPortalState = await fullPortal.evaluate(() => ({
      powerHidden: document.getElementById('portalPowerPages').hidden,
      toggleHidden: document.querySelector('.sb-view-toggle').hidden,
      badge: document.getElementById('portalLockedFormatBadge')?.textContent?.trim(),
      fmtVal: document.getElementById('pdfFormat').value,
      visiblePages: [...document.querySelectorAll('#sharePages .page')].filter((p) => !p.hidden).length
    }));
    assert.equal(fullPortalState.powerHidden, true);
    assert.equal(fullPortalState.toggleHidden, true);
    assert.equal(fullPortalState.badge, 'Detailed Proposal');
    assert.equal(fullPortalState.fmtVal, 'full');
    assert(fullPortalState.visiblePages >= 14, 'Full link must render all Detailed pages: ' + fullPortalState.visiblePages);
    await fullPortal.close();

    const shortPortal = await custCtx.newPage();
    await shortPortal.goto(shortUrl, { waitUntil: 'networkidle' });
    await shortPortal.waitForFunction(() => !document.getElementById('portalMain').hidden && !document.getElementById('portalPowerPages').hidden);
    const shortPortalState = await shortPortal.evaluate(() => ({
      powerHidden: document.getElementById('portalPowerPages').hidden,
      powerSheetCount: document.querySelectorAll('#portalPowerPages .power-page').length,
      toggleDisplay: getComputedStyle(document.querySelector('.sb-view-toggle')).display,
      badge: document.getElementById('portalLockedFormatBadge')?.textContent?.trim(),
      fmtVal: document.getElementById('pdfFormat').value
    }));
    assert.equal(shortPortalState.powerHidden, false);
    assert.equal(shortPortalState.powerSheetCount, 9, 'Short link must open directly on the 9-page Power Proposal');
    assert.equal(shortPortalState.toggleDisplay, 'none');
    assert.equal(shortPortalState.badge, 'Short Proposal · 9 Pages');
    assert.equal(shortPortalState.fmtVal, 'power');
    await shortPortal.screenshot({ path: path.join(SHOTS, 'portal-short-9p.png') });
    await shortPortal.close();
    await custCtx.close();
    console.log('PASS: Customer Portal opens Full link in Detailed mode and Short link directly in 9-Page mode');

    // 5. Verify open counts & stale-edit banner + Dashboard sync (including cross-device URL hydration & revocation).
    await page.mouse.click(900, 300); // close popover
    await page.click('#studioShareBtn'); // re-open to refresh from cloud
    await page.waitForFunction(() => document.getElementById('studioShareFullOpens').textContent === '1 open');
    assert.equal(await page.textContent('#studioShareShortOpens'), '1 open');
    console.log('PASS: Studio Share popover syncs live customer open counts for both Full & Short links');

    // Edit capacity -> verify stale notice appears -> Publish latest -> bumps to v1.1
    await page.mouse.click(900, 300);
    await page.fill('#capacity', '20');
    await page.waitForFunction(() => window.Render?.lastState?.capacity === '20');
    await page.click('#studioShareBtn');
    await page.waitForFunction(() => !document.getElementById('studioShareStaleBar').hidden);
    await page.locator('.form-panel').screenshot({ path: path.join(SHOTS, 'share-popover-stale-update.png') });
    await page.click('#studioSharePublishLatest');
    await page.waitForFunction(() => document.getElementById('studioShareSyncPill').textContent.includes('v1.1'));
    const updatedFullUrl = await page.inputValue('#studioShareFullInput');
    const updatedShortUrl = await page.inputValue('#studioShareShortInput');
    assert.notEqual(updatedFullUrl, fullUrl);
    assert.notEqual(updatedShortUrl, shortUrl);
    console.log('PASS: Publish latest bumps to v1.1 and refreshes both Full & Short links');

    // Verify Dashboard Versions & Links deep-link + D1 sends URL hydration (even with local linkUrls cleared!) + Revoke sync back to Studio.
    const dashHref = await page.getAttribute('#studioShareDashLink', 'href');
    assert.match(dashHref, /dashboard\.html\?panel=publish&proposal=/);
    await page.evaluate(() => {
      localStorage.removeItem('qstudio.linkUrls');
      localStorage.removeItem('qstudio.portalFormats');
    });
    const dashPage = await staffCtx.newPage();
    dashPage.on('dialog', (d) => d.accept());
    await dashPage.goto(base + '/' + dashHref, { waitUntil: 'networkidle' });
    await dashPage.waitForSelector('#panel-publish.on');
    await dashPage.waitForSelector('#linksBody .dash-link-fmt.is-short');
    await dashPage.waitForSelector('#linksBody .dash-link-fmt.is-full');
    const copyBtns = await dashPage.locator('#linksBody [data-act="copy-known-link"]').count();
    assert(copyBtns >= 2, 'Dashboard must hydrate Copy buttons from cloud sends even when localStorage was cleared');
    await dashPage.locator('#panel-publish').screenshot({ path: path.join(SHOTS, 'dashboard-links-synced.png') });

    // Revoke the active v1.1 Short link in Dashboard and verify Studio reflects revocation immediately.
    const shortRowRevoke = dashPage.locator('#linksBody tr', { hasText: 'Short Proposal (9-Page)' }).first().locator('[data-act="revoke"]');
    await shortRowRevoke.click();
    await dashPage.waitForFunction(() => {
      const firstShort = [...document.querySelectorAll('#linksBody tr')].find((tr) => tr.textContent.includes('Short Proposal (9-Page)'));
      return firstShort && firstShort.textContent.includes('Revoked');
    });
    await dashPage.close();

    // Back in Studio: close & re-open Share link -> Short card resets to Generate while Full stays active!
    await page.mouse.click(900, 300);
    await page.click('#studioShareBtn');
    await page.waitForFunction(() => document.getElementById('studioShareShortReady').hidden === true);
    assert.equal(await page.evaluate(() => document.getElementById('studioShareFullReady').hidden), false, 'Full link remains active after revoking only Short link');
    console.log('PASS: Dashboard deep-link, cross-device URL hydration, format badges, and Revoke -> Studio sync verified');

    assert.deepEqual(errors, [], 'Zero runtime errors: ' + errors.join('; '));
    await staffCtx.close();
  } finally {
    await browser.close();
    proc.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
})();
