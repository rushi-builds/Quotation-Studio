/* End-to-end regression suite for Quotation Studio edit persistence & reopen:
   1. Dashboard sidebar "Open Studio" and Home "Open Studio" reopen the user's
      active/latest cloud quotation instead of wiping the Studio with ?new=1.
   2. Cookie-authenticated sessions (Google OAuth HttpOnly qs_session cookie
      with no localStorage Bearer token) deliver tab-close / navigation saves
      via keepalive PUT with credentials: 'same-origin'.
   3. ProposalV2 equipment-synced brochure lines (30-Year / 25-Year warranty,
      IS 875 Part 3 mounting structure, Page 6 spec card values) are editable
      in DocumentStudio and survive catalogue load-order timing across reload,
      Dashboard reopen, and customer portal links.
   4. Custom Page 6 section opener (#v_tsGroupsLabel) in Template wording or
      DocumentStudio is preserved instead of overwritten by ProposalV2.techSpec.
   5. upgradeProposalContent() preserves CONTENT.documentStudio verbatim.
   6. Manual #cloudSaveBtn ("Save Quotation") transparently rebases status-only
      revision advances (e.g. share link published or viewed by customer).
   7. Direct /quotation.html reopen refreshes a clean linked local copy when
      newer wording exists in the cloud. */
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, timeout = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const v = await fn();
    if (v) return v;
    await wait(80);
  }
  return false;
}

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-persist-reopen-'));
  const dbPath = path.join(dataDir, 'db.json');
  const port = await freePort();
  const base = 'http://127.0.0.1:' + port;
  const server = spawn(process.execPath, [path.join(ROOT, 'platform/local-server/server.js')], {
    cwd: ROOT,
    stdio: 'ignore',
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), QS_DATA_DIR: dataDir }
  });

  let executablePath = process.env.CHROMIUM_PATH || process.env.QA_EXECUTABLE_PATH;
  let args = ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'];
  if (!executablePath) {
    const bundle = (await import('@sparticuz/chromium')).default;
    executablePath = await bundle.executablePath();
    args = bundle.args.filter((a) => a !== '--single-process');
  }

  const browser = await chromium.launch({ executablePath, args, headless: true });
  const pageErrors = [];
  let pass = 0;
  function check(name, ok, detail) {
    assert.ok(ok, name + (detail ? ' — ' + JSON.stringify(detail) : ''));
    pass += 1;
    console.log('  ✓ ' + name);
  }

  try {
    await until(async () => {
      try { const r = await fetch(base + '/api/health'); return r.ok; } catch (_) { return false; }
    });

    const token = 'tok_oauth_cookie_' + crypto.randomBytes(16).toString('hex');
    const nowIso = new Date().toISOString();
    const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    db.users = [{
      id: 'usr_owner_persist',
      email: 'owner@ktm.test',
      name: 'KTM Owner',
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
    }];
    db.sessions = [{
      token,
      user_id: 'usr_owner_persist',
      device: 'QA OAuth Cookie',
      ip: '127.0.0.1',
      last_seen: nowIso,
      expires_at: new Date(Date.now() + 86400_000).toISOString(),
      created_at: nowIso
    }];
    fs.writeFileSync(dbPath, JSON.stringify(db));

    const readProposal = (id) => JSON.parse(fs.readFileSync(dbPath, 'utf8')).proposals.find((p) => p.id === id);

    /* Context 1: Pure HttpOnly cookie session (exact Google OAuth production mode:
       no localStorage/sessionStorage qs.sessionToken). */
    const ctxCookie = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await ctxCookie.addCookies([{
      name: 'qs_session',
      value: token,
      url: base,
      httpOnly: true,
      sameSite: 'Lax'
    }]);

    /* 1. Empty workspace: Dashboard "Open Studio" opens ?new=1 when no proposals exist yet. */
    const dashEmpty = await ctxCookie.newPage();
    dashEmpty.on('pageerror', (e) => pageErrors.push(e.message));
    await dashEmpty.goto(base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await dashEmpty.waitForFunction(() => {
      const a = document.getElementById('authScreen');
      return a && (a.hidden || getComputedStyle(a).display === 'none');
    });
    await dashEmpty.click('#sideOpenStudioLink');
    await dashEmpty.waitForURL('**/quotation.html?cloud=*');
    await dashEmpty.waitForFunction(() => window.__qsBooted && window.CloudBridge && !CloudBridge.isOpening() && window.CloudKeeper && CloudKeeper.state().ready);
    check('when workspace has zero proposals, Dashboard "Open Studio" creates and opens a cloud-linked draft (?cloud=...)',
      /\/quotation\.html\?cloud=/.test(dashEmpty.url()));

    /* 2. Edit customer name, ProposalV2 dynamic lines, Page 6 opener, and a legacy-key string. */
    await dashEmpty.evaluate(() => {
      document.querySelectorAll('#quoteForm details.studio-section').forEach((d) => { d.open = true; });
    });
    await dashEmpty.fill('#custName', 'deshmukh solar');
    await dashEmpty.click('#cloudSaveBtn');
    await dashEmpty.waitForFunction(() => CloudKeeper.state().phase === 'saved' && !!CloudBridge.cloudIdFor(Proposals.activeId()));
    const cloudId = await dashEmpty.evaluate(() => CloudBridge.cloudIdFor(Proposals.activeId()));
    check('cloud save persists customer name under cookie-only OAuth session', !!cloudId);

    const editSummary = await dashEmpty.evaluate(() => {
      /* Verify ProposalV2 dynamic brochure items are unlocked in DocumentStudio */
      const execItems = DocumentStudio.scan(document.getElementById('pageExec'), 'pageExec').texts;
      const solItems = DocumentStudio.scan(document.getElementById('pageSolution'), 'pageSolution').texts;
      const techItems = DocumentStudio.scan(document.getElementById('pageTechSpec'), 'pageTechSpec').texts;
      const warrItems = DocumentStudio.scan(document.getElementById('pageWarranty'), 'pageWarranty').texts;

      const execWarr = execItems.find((t) => /Year.*Performance Warranty/i.test(t.label));
      const solMount = solItems.find((t) => /IS 875/i.test(t.label));
      const techWarr = techItems.find((t) => /Year Module Performance Warranty/i.test(t.label));
      const warrPerf = warrItems.find((t) => /Year Linear Performance Warranty/i.test(t.label));
      const footerLeak = execItems.find((t) => t.node.parentElement.closest('.proposal-value-footer'));

      if (!execWarr || execWarr.locked) return { error: 'execWarr locked or missing', execWarr };
      if (!solMount || solMount.locked) return { error: 'solMount locked or missing', solMount };
      if (!techWarr || techWarr.locked) return { error: 'techWarr locked or missing', techWarr };
      if (!warrPerf || warrPerf.locked) return { error: 'warrPerf locked or missing', warrPerf };
      if (footerLeak && footerLeak.locked) return { error: 'proposal-value-footer should be presentation-editable' };

      DocumentStudio.setText('pageExec', execWarr.key, '32-Year Premier Module Warranty');
      DocumentStudio.setText('pageSolution', solMount.key, 'Heavy-duty hot-dip GI structure engineered to IS 875 wind zone');
      DocumentStudio.setText('pageTechSpec', techWarr.key, '32-Year Linear Output Guarantee');
      /* Use a string from CONTENT_COPY_UPDATES inside documentStudio to prove upgradeProposalContent leaves it intact */
      DocumentStudio.setText('pageWarranty', warrPerf.key, 'String Inverter');

      /* Custom Page 6 section opener via CONTENT.pageTechSpec.groupsLabel */
      CONTENT.pageTechSpec.groupsLabel = 'Verified component schedule for Deshmukh residence';
      Render.renderAll();
      window.__qsScheduleSave({ isTrusted: true });
      window.__qsSaveNow();
      return {
        ok: true,
        storedToken: PlatformAPI.getStoredToken(),
        openerText: document.getElementById('v_tsGroupsLabel').textContent.trim()
      };
    });
    check('ProposalV2 dynamic brochure lines are unlocked in DocumentStudio and .proposal-value-footer is protected chrome',
      editSummary && editSummary.ok === true && editSummary.storedToken === '', editSummary);
    check('custom Page 6 section opener renders instead of default ProposalV2 spec-intro',
      editSummary.openerText === 'Verified component schedule for Deshmukh residence', editSummary);

    /* Immediately navigate to Dashboard (<60ms after edit) to test cookie-only leaving() keepalive PUT! */
    await wait(40);
    await dashEmpty.goto(base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    const cookieLeaveSaved = await until(() => {
      const row = readProposal(cloudId);
      const raw = JSON.stringify((row && row.content_json) || '');
      return raw.includes('32-Year Premier Module Warranty') &&
        raw.includes('Verified component schedule for Deshmukh residence') &&
        raw.includes('String Inverter');
    });
    check('cookie-only OAuth session saves edits on immediate navigation to Dashboard (leaving() keepalive)',
      cookieLeaveSaved);

    /* 3. Clicking Dashboard sidebar "Open Studio" (#sideOpenStudioLink) reopens the saved cloud quotation, NOT ?new=1! */
    await dashEmpty.waitForFunction(() => {
      const a = document.getElementById('authScreen');
      return a && (a.hidden || getComputedStyle(a).display === 'none') && document.body.textContent.toLowerCase().includes('deshmukh solar');
    });
    await dashEmpty.click('#sideOpenStudioLink');
    await dashEmpty.waitForURL('**/quotation.html?cloud=' + cloudId);
    await dashEmpty.waitForFunction(() => window.__qsBooted && window.CloudBridge && !CloudBridge.isOpening());
    const reopened = await dashEmpty.evaluate(() => ({
      custName: document.getElementById('custName').value,
      execText: document.getElementById('pageExec').textContent,
      solText: document.getElementById('pageSolution').textContent,
      techText: document.getElementById('pageTechSpec').textContent,
      warrText: document.getElementById('pageWarranty').textContent,
      opener: document.getElementById('v_tsGroupsLabel').textContent.trim()
    }));
    check('Dashboard sidebar "Open Studio" reopens active cloud quotation (?cloud=...) instead of ?new=1',
      /deshmukh solar/i.test(reopened.custName));
    check('all ProposalV2 dynamic edits, Page 6 opener, and CONTENT_COPY_UPDATES-matching override survive reopen',
      reopened.execText.includes('32-Year Premier Module Warranty') &&
      reopened.solText.includes('Heavy-duty hot-dip GI structure engineered to IS 875 wind zone') &&
      reopened.techText.includes('32-Year Linear Output Guarantee') &&
      reopened.warrText.includes('String Inverter') &&
      reopened.opener === 'Verified component schedule for Deshmukh residence',
      reopened);

    /* Also verify Home screen "Open Studio" button (#homeBody [data-href="quotation.html"]) */
    await dashEmpty.goto(base + '/dashboard.html', { waitUntil: 'domcontentloaded' });
    await dashEmpty.waitForFunction(() => !!document.querySelector('#homeBody [data-href="quotation.html"]'));
    await dashEmpty.click('#homeBody [data-href="quotation.html"]');
    await dashEmpty.waitForURL('**/quotation.html?cloud=' + cloudId);
    await dashEmpty.waitForFunction(() => window.__qsBooted && window.CloudBridge && !CloudBridge.isOpening());
    check('Dashboard Home "Open Studio" button also reopens the latest cloud quotation',
      dashEmpty.url().includes('/quotation.html?cloud=' + cloudId));

    /* 4. Manual #cloudSaveBtn ("Save Quotation") after server status/revision advances (e.g. customer viewed link). */
    {
      const curDb = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
      const pRow = curDb.proposals.find((p) => p.id === cloudId);
      pRow.status = 'viewed';
      pRow.revision = (pRow.revision || 1) + 1;
      fs.writeFileSync(dbPath, JSON.stringify(curDb));
    }
    await dashEmpty.evaluate(() => {
      document.querySelectorAll('#quoteForm details.studio-section').forEach((d) => { d.open = true; });
    });
    await dashEmpty.fill('#prepName', 'Rushi Engineer');
    const manualSave = await dashEmpty.evaluate(() => CloudBridge.saveToCloud(false));
    check('manual Save Quotation (#cloudSaveBtn) transparently rebases status-only 409 without error',
      manualSave && manualSave.ok === true && readProposal(cloudId).status === 'viewed',
      { manualSave, status: readProposal(cloudId).status });

    /* 5. Publish customer share link via real Studio Share popover and verify portal.html shows every edit cleanly. */
    await dashEmpty.click('#studioShareBtn');
    await dashEmpty.waitForSelector('#studioSharePopover:visible');
    await dashEmpty.click('[data-share-act="generate"][data-format="full"]');
    await dashEmpty.waitForFunction(() => !document.querySelector('#studioShareFullReady').hidden, null, { timeout: 30000 });
    await wait(300);
    const shareUrl = await dashEmpty.evaluate(() => {
      const box = document.querySelector('#studioShareFullReady');
      const input = box.querySelector('input');
      const anchor = box.querySelector('a[href]');
      return (input && input.value) || (anchor && anchor.href) || '';
    });
    assert.ok(/\/portal\.html\?t=/.test(shareUrl), 'share link created: ' + shareUrl);
    const customerCtx = await browser.newContext({ viewport: { width: 1280, height: 960 } });
    const portalPage = await customerCtx.newPage();
    portalPage.on('pageerror', (e) => pageErrors.push(e.message));
    await portalPage.goto(shareUrl.startsWith('http') ? shareUrl : base + shareUrl, { waitUntil: 'domcontentloaded' });
    await portalPage.waitForFunction(() => window.Render && Render.lastState && !document.getElementById('portalMain').hidden);
    await wait(1200);
    const portalView = await portalPage.evaluate(() => ({
      execText: document.getElementById('pageExec').textContent,
      solText: document.getElementById('pageSolution').textContent,
      techText: document.getElementById('pageTechSpec').textContent,
      opener: document.getElementById('v_tsGroupsLabel').textContent.trim(),
      prep: document.getElementById('v_coverPrepBy').textContent.trim()
    }));
    check('customer portal link displays all edited ProposalV2 brochure lines, custom Page 6 opener, and preparer',
      portalView.execText.includes('32-Year Premier Module Warranty') &&
      portalView.solText.includes('Heavy-duty hot-dip GI structure engineered to IS 875 wind zone') &&
      portalView.techText.includes('32-Year Linear Output Guarantee') &&
      portalView.opener === 'Verified component schedule for Deshmukh residence' &&
      portalView.prep === 'Rushi Engineer',
      portalView);
    await customerCtx.close();

    /* 6. Direct /quotation.html reopen refreshes a clean linked local copy when another device updated the cloud. */
    const ctxOtherDevice = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await ctxOtherDevice.addCookies([{ name: 'qs_session', value: token, url: base, httpOnly: true, sameSite: 'Lax' }]);
    const otherPage = await ctxOtherDevice.newPage();
    otherPage.on('pageerror', (e) => pageErrors.push(e.message));
    await otherPage.goto(base + '/quotation.html?cloud=' + cloudId, { waitUntil: 'domcontentloaded' });
    await otherPage.waitForFunction(() => window.__qsBooted && window.CloudBridge && !CloudBridge.isOpening());
    await otherPage.evaluate(() => {
      document.querySelectorAll('#quoteForm details.studio-section').forEach((d) => { d.open = true; });
    });
    await otherPage.fill('#prepName', 'Updated From Laptop B');
    await until(() => {
      const r = readProposal(cloudId);
      const f = typeof r.form_json === 'string' ? JSON.parse(r.form_json) : r.form_json;
      return f && f.prepName === 'Updated From Laptop B';
    });
    await ctxOtherDevice.close();

    /* Now reopen plain /quotation.html (no ?cloud=) in ctxCookie where the local copy is clean */
    await dashEmpty.goto(base + '/quotation.html', { waitUntil: 'domcontentloaded' });
    const syncedDirect = await until(async () => {
      try { return (await dashEmpty.inputValue('#prepName')) === 'Updated From Laptop B'; } catch (_) { return false; }
    });
    check('opening /quotation.html directly refreshes a clean linked copy to newer cloud changes from another device',
      syncedDirect);

    await ctxCookie.close();
    check('zero uncaught browser errors across Studio, Dashboard, and Portal', pageErrors.length === 0, pageErrors);
    console.log('\n==== RESULT: ' + pass + ' passed, 0 failed ====');
  } finally {
    await browser.close().catch(() => {});
    server.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
})();
