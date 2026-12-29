/* What the owner saved in the Studio is what the customer's link shows.
   Run: node qa/customer-link-edits.test.cjs     (CHROMIUM_PATH=/path/to/chrome to choose the browser)

   The owner changed "5-Year Standard Warranty" to "8-Year" in "Pages, sections
   & text", saved, and sent the link. The Studio and its PDF said 8. The link
   the customer opened said 5 - and still showed a page the owner had removed,
   without the section the owner had added, and without the cover's system type
   and "Prepared by". portal.html had never loaded the document layer that
   applies those edits; it only carried its stylesheet.

   A second, smaller hole sat inside the Studio itself: eleven lines whose
   standard wording follows the equipment (the inverter's name, the module's
   product warranty, the mounting material, the subsidy lines) were put back to
   the standard text on the very next render, so an edit to them never showed.

   Held here, in a real browser against a disposable local server:
     - a customer opening the published link sees the reworded line, not the
       removed page, the added section, the cover's system type and preparer;
     - the Short Proposal link shows an edit made to a Short page;
     - the customer's own "Download PDF" still produces a file;
     - an unedited quotation shows the customer the same pages as before;
     - every line the editor offers as editable on the five pages concerned
       shows the edit in the Studio, and one of the eleven shows it to the
       customer too. */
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
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let pass = 0, fail = 0;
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
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-customer-link-'));
  const dbPath = path.join(dataDir, 'db.json');
  const base = 'http://127.0.0.1:' + await freePort();
  const server = spawn(process.execPath, [path.join(ROOT, 'platform/local-server/server.js')], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, HOST: '127.0.0.1', PORT: base.split(':').pop(), QS_DATA_DIR: dataDir }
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

  try {
    for (let i = 0; i < 130; i++) {
      try { if ((await fetch(base + '/api/health')).ok) break; } catch (_) {}
      await sleep(150);
    }
    const token = 'tok_customer_link_' + crypto.randomBytes(16).toString('hex');
    const stamp = new Date().toISOString();
    const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    db.users = (db.users || []).concat([{ id: 'usr_customer_link_qa', email: 'customer-link-qa@example.test', name: 'Link QA Owner', password_hash: '',
      role: 'owner', role_custom: null, department: 'Management', is_admin: 0, full_access: 1, phone: '', profile_done: 1, photo: '', photo_at: 0,
      theme: '', mail_off: 0, disabled: 0, last_seen: stamp, created_at: stamp, updated_at: stamp }]);
    db.sessions = (db.sessions || []).concat([{ token, user_id: 'usr_customer_link_qa', device: 'QA', ip: '127.0.0.1', last_seen: stamp,
      expires_at: new Date(Date.now() + 86400000).toISOString(), created_at: stamp }]);
    fs.writeFileSync(dbPath, JSON.stringify(db));

    /* The owner: write a quotation in the Studio, optionally edit its pages,
       publish it and hand back the link the customer receives. */
    async function publish(name, edit, format) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Asia/Kolkata', locale: 'en-GB' });
      await context.addInitScript((t) => { try { localStorage.setItem('qs.sessionToken', t); } catch (_) {} }, token);
      const page = await context.newPage();
      page.on('pageerror', (error) => pageErrors.push('studio: ' + error.message));
      await page.goto(base + '/quotation.html?new=1', { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.__qsBooted && window.Render && Render.lastState && document.querySelector('.studio-ready') &&
        !document.getElementById('cloudSaveBtn').hidden, null, { timeout: 45000 });
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } });
        document.getElementById('modeAll').click();
        document.querySelectorAll('#quoteForm details').forEach((d) => { d.open = true; });
      });
      await page.fill('#custName', name);
      await page.fill('#prepName', 'Rushi D');
      await page.waitForTimeout(700);
      if (edit) await page.evaluate(edit);
      await page.waitForTimeout(700);
      const studio = await page.evaluate(() => ({
        pages: Render.lastVisible.map((p) => p.id),
        inverter: [...document.querySelectorAll('#v_wrWarranties .warr-card')][1].textContent.replace(/\s+/g, ' ').trim(),
        systemType: document.getElementById('v_coverSystemTypeName').textContent
      }));
      await page.click('#cloudSaveBtn');
      await page.waitForFunction(() => /Saved to cloud/.test(document.getElementById('statusMsg').textContent), null, { timeout: 30000 });
      await page.click('#studioShareBtn');
      await page.waitForSelector('#studioSharePopover:visible');
      const ready = format === 'power' ? '#studioShareShortReady' : '#studioShareFullReady';
      await page.click('[data-share-act="generate"][data-format="' + (format || 'full') + '"]');
      await page.waitForFunction((sel) => !document.querySelector(sel).hidden, ready, { timeout: 45000 });
      await page.waitForTimeout(600);
      const link = await page.evaluate((sel) => {
        const box = document.querySelector(sel), input = box.querySelector('input'), anchor = box.querySelector('a[href]');
        return (input && input.value) || (anchor && anchor.href) || '';
      }, ready);
      await context.close();
      assert.ok(/\/portal\.html\?t=/.test(link), 'the Studio must hand out a customer link, got ' + link);
      return { link, studio };
    }
    /* The customer: another browser, not signed in. */
    async function openAsCustomer(link) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, acceptDownloads: true });
      const page = await context.newPage();
      page.on('pageerror', (error) => pageErrors.push('customer: ' + error.message));
      await page.goto(link, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.Render && Render.lastState && !document.getElementById('portalMain').hidden &&
        document.querySelector('#v_wrWarranties .warr-card'), null, { timeout: 45000 });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(1500);
      return { context, page };
    }
    const customerSees = (page) => page.evaluate(() => {
      const shown = [...document.querySelectorAll('#sharePages .page-wrap')]
        .filter((w) => getComputedStyle(w).display !== 'none' && !w.dataset.portalFormatHidden);
      const text = (id) => (document.getElementById(id) || {}).textContent || '';
      return {
        pages: shown.map((w) => (w.querySelector('.page') || {}).id),
        navigator: document.getElementById('portalPageSelect').options.length,
        cards: [...document.querySelectorAll('#v_wrWarranties .warr-card')].map((c) => c.textContent.replace(/\s+/g, ' ').trim()),
        terms: (document.getElementById('pageTerms') || {}).textContent || '',
        systemType: text('v_coverSystemTypeName'), systemTypeShown: !document.getElementById('v_coverSystemType').hidden,
        preparer: text('v_coverPrepBy'), preparerShown: !!document.getElementById('v_coverPrepRow').offsetParent
      };
    });

    /* =================== 1. An edited quotation =================== */
    console.log('\nThe owner edits the pages, saves and sends the link');
    const edited = await publish('Asha Patil', () => {
      const line = (label) => {
        const item = DocumentStudio.scan(pageWarranty, 'pageWarranty').texts.find((t) => t.label === label);
        if (!item) throw new Error('not on the warranty page: ' + label);
        return item.key;
      };
      DocumentStudio.setText('pageWarranty', line('5-Year Standard Warranty'), '8-Year Standard Warranty');
      /* one of the lines whose standard wording follows the equipment */
      DocumentStudio.setText('pageWarranty', line('10-Year Product Warranty'), '12-Year Product Warranty');
      DocumentStudio.excludePage('pageWhyKtm', true);
      DocumentStudio.addTextBlock('pageTerms', 'Special term', 'Free cleaning kit with this order.');
    });
    check('the Studio shows the owner the edit', /8-Year Standard Warranty/.test(edited.studio.inverter) && !edited.studio.pages.includes('pageWhyKtm'), edited.studio);

    const first = await openAsCustomer(edited.link);
    let seen = await customerSees(first.page);
    check('the customer reads "8-Year Standard Warranty", not the standard 5', /8-Year Standard Warranty/.test(seen.cards[1]) && !/5-Year/.test(seen.cards[1]), seen.cards);
    check('a line that follows the equipment keeps the owner\'s wording for the customer too', /12-Year Product Warranty/.test(seen.cards[0]), seen.cards);
    check('a page the owner removed is not shown to the customer', !seen.pages.includes('pageWhyKtm') && seen.pages.includes('pageWarranty'), seen.pages);
    check('the customer sees exactly the pages the Studio shows', JSON.stringify(seen.pages) === JSON.stringify(edited.studio.pages), { customer: seen.pages, studio: edited.studio.pages });
    check('the page list the customer jumps with matches', seen.navigator === seen.pages.length, { navigator: seen.navigator, pages: seen.pages.length });
    check('a section the owner added is there', /Special term/.test(seen.terms) && /Free cleaning kit with this order\./.test(seen.terms));
    check('the cover names the system type, as in the Studio', seen.systemTypeShown && seen.systemType === edited.studio.systemType && !!seen.systemType, seen);
    check('the cover says who prepared it', seen.preparerShown && seen.preparer === 'Rushi D', seen);

    const [download] = await Promise.all([first.page.waitForEvent('download', { timeout: 120000 }), first.page.click('#sharePrint')]);
    const pdfBytes = fs.statSync(await download.path()).size;
    check('the customer\'s own "Download PDF" produces the document', /\.pdf$/i.test(download.suggestedFilename()) && pdfBytes > 200000, { name: download.suggestedFilename(), pdfBytes });
    await first.context.close();

    /* =================== 2. The Short Proposal link =================== */
    console.log('\nThe same for the Short Proposal link');
    const short = await publish('Meera Joshi', () => {
      DocumentStudio.overview('power');                       /* builds the Short pages so they can be edited */
      const item = DocumentStudio.inventory('power2').texts.find((t) => !t.locked && t.label.trim().length > 12);
      if (!item) throw new Error('no editable line on Short page 2');
      window.__qaShort = item.label;
      DocumentStudio.setText('power2', item.key, 'Reworded for this customer by the owner.');
    }, 'power');
    const second = await openAsCustomer(short.link);
    await second.page.waitForFunction(() => document.querySelectorAll('#portalPowerPages .power-page').length > 0, null, { timeout: 30000 });
    const shortText = await second.page.evaluate(() => document.getElementById('portalPowerPages').textContent);
    check('an edit to a Short page reaches the customer', /Reworded for this customer by the owner\./.test(shortText));
    await second.context.close();

    /* =================== 3. A quotation nobody edited =================== */
    console.log('\nA quotation whose pages were never edited');
    const plain = await publish('Plain Customer', null);
    const third = await openAsCustomer(plain.link);
    seen = await customerSees(third.page);
    check('it shows the customer the same pages as the Studio', JSON.stringify(seen.pages) === JSON.stringify(plain.studio.pages) && seen.navigator === seen.pages.length, seen.pages);
    check('with the standard wording', /5-Year Standard Warranty/.test(seen.cards[1]), seen.cards);
    check('and the cover\'s system type and preparer', seen.systemTypeShown && seen.systemType === plain.studio.systemType && seen.preparerShown, seen);
    await third.context.close();

    /* =================== 4. Every editable line shows its edit =================== */
    console.log('\nEvery line the editor offers on the pages whose wording follows the equipment');
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    page.on('pageerror', (error) => pageErrors.push('studio: ' + error.message));
    await page.goto(base + '/quotation.html', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__qsBooted && window.DocumentStudio && Render.lastState && document.querySelector('.studio-ready'), null, { timeout: 45000 });
    await page.evaluate(() => document.fonts.ready);
    const closingStable = await page.evaluate(() => {
      const page = document.getElementById('pageClosing');
      const before = {
        pages: Render.lastVisible.length,
        image: document.getElementById('img_closing')?.getAttribute('src'),
        children: [...page.children].map((n) => n.className)
      };
      const item = DocumentStudio.inventory('pageClosing').texts.find((t) => !t.locked && t.label.trim().length > 5);
      if (!item) return { error: 'no editable Contact/Closing wording', before };
      DocumentStudio.setText('pageClosing', item.key, 'A small customer-specific wording change.');
      const after = {
        pages: Render.lastVisible.length,
        image: document.getElementById('img_closing')?.getAttribute('src'),
        children: [...page.children].map((n) => n.className),
        flow: page.classList.contains('doc-flow') || page.classList.contains('doc-split'),
        continuations: document.querySelectorAll('[id^="pageClosing-continuation-"]').length,
        changed: page.textContent.includes('A small customer-specific wording change.')
      };
      DocumentStudio.restorePage('pageClosing');
      return { before, after };
    });
    check('editing Contact wording leaves its artwork and fixed page template exactly in place',
      !closingStable.error && closingStable.after.changed && !closingStable.after.flow && closingStable.after.continuations === 0
      && closingStable.after.pages === closingStable.before.pages && closingStable.after.image === closingStable.before.image
      && JSON.stringify(closingStable.after.children) === JSON.stringify(closingStable.before.children), closingStable);
    const techFrameStable = await page.evaluate(() => {
      const shape = (page) => ({
        classes: page.className,
        body: [...(page.querySelector(':scope > .pg-body')?.children || [])].map(n => n.className)
      });
      const source = document.getElementById('pageTechSpec');
      const beforeSource = shape(source);
      const beforePowerHost = DocumentStudio.powerDocument();
      const beforePower = shape(beforePowerHost.querySelector('[data-source-page="pageTechSpec"]'));
      beforePowerHost.remove();
      const item = DocumentStudio.inventory('pageTechSpec').texts.find(t => !t.locked && t.label.trim().length > 5);
      if (!item) return { error: 'no editable Technical Specification wording' };
      DocumentStudio.setText('pageTechSpec', item.key, 'Customer-specific technical wording.');
      const afterSource = shape(document.getElementById('pageTechSpec'));
      const afterPowerHost = DocumentStudio.powerDocument();
      const powerPage = afterPowerHost.querySelector('[data-source-page="pageTechSpec"]');
      const afterPower = shape(powerPage);
      const changed = powerPage.textContent.includes('Customer-specific technical wording.');
      afterPowerHost.remove();
      DocumentStudio.restorePage('pageTechSpec');
      return { beforeSource, afterSource, beforePower, afterPower, changed };
    });
    check('editing Technical Specification wording preserves both Detailed and Power page formats',
      !techFrameStable.error && techFrameStable.changed
      && JSON.stringify(techFrameStable.beforeSource) === JSON.stringify(techFrameStable.afterSource)
      && JSON.stringify(techFrameStable.beforePower) === JSON.stringify(techFrameStable.afterPower), techFrameStable);
    const allPowerFrames = await page.evaluate(() => {
      const signature = page => [page.className, ...[...page.querySelectorAll('*')].map(n => n.tagName + '|' + n.className + '|' + (n.getAttribute('style') || ''))];
      const out = { total: Experience.POWER_PAGE_COUNT, tried: 0, changed: [], reformatted: [] };
      for (let i = 1; i <= out.total; i++) {
        const id = 'power' + i, beforeHost = DocumentStudio.powerDocument(), beforePage = beforeHost.querySelector('[data-doc-key="' + id + '"]');
        const before = signature(beforePage); beforeHost.remove();
        const item = DocumentStudio.inventory(id).texts.find(t => !t.locked && t.label.trim().length > 2);
        if (!item) continue;
        const value = item.from.trim() ? item.from + ' X' : 'Edited';
        DocumentStudio.setText(id, item.key, value); out.tried++;
        const afterHost = DocumentStudio.powerDocument(), afterPage = afterHost.querySelector('[data-doc-key="' + id + '"]');
        if (!afterPage.textContent.includes(value.trim())) out.changed.push(id);
        if (JSON.stringify(before) !== JSON.stringify(signature(afterPage))) out.reformatted.push(id);
        afterHost.remove(); DocumentStudio.restorePage(id);
      }
      return out;
    });
    check('ordinary wording edits keep all Power Proposal page frames immutable',
      allPowerFrames.tried === allPowerFrames.total && allPowerFrames.changed.length === 0 && allPowerFrames.reformatted.length === 0, allPowerFrames);
    const sticking = await page.evaluate(() => {
      const out = { tried: 0, lost: [], reflowed: [] };
      for (const id of ['pageExec', 'pageWhySolar', 'pageScope', 'pageInvestment', 'pageWarranty']) {
        const items = DocumentStudio.inventory(id).texts.filter((t) => !t.locked).map((t) => ({ key: t.key, label: t.label }));
        /* Reword every line of the page, one edit after another as a person
           would, then read the page (and any sheet it continued on) once. */
        items.forEach((item, i) => { DocumentStudio.setText(id, item.key, 'Edited line ' + id + ' ' + i + '.'); out.tried += 1; });
        const text = [...document.querySelectorAll('.preview-panel .page')]
          .filter((p) => p.id === id || p.id.startsWith(id + '-continuation')).map((p) => p.textContent).join('\n');
        items.forEach((item, i) => { if (!text.includes('Edited line ' + id + ' ' + i + '.')) out.lost.push(id + ': ' + item.label.slice(0, 60)); });
        const source = document.getElementById(id);
        if (source?.classList.contains('doc-flow') || source?.classList.contains('doc-split') || document.querySelector('[id^="' + id + '-continuation-"]')) out.reflowed.push(id);
        DocumentStudio.restorePage(id);
      }
      return out;
    });
    check('all ' + sticking.tried + ' of them show the edit without rearranging their approved page templates', sticking.tried > 100 && sticking.lost.length === 0 && sticking.reflowed.length === 0, sticking);
    const followsEquipment = await page.evaluate(() => {
      /* Nothing is edited now: the inverter's name must still follow the equipment. */
      const title = () => document.querySelector('#v_wrWarranties .warr-card:nth-child(2) .warr-t').textContent;
      return { marked: document.querySelectorAll('[data-doc-edited]').length, title: title() };
    });
    check('with the edits taken back nothing stays marked, and the standard wording returns', followsEquipment.marked === 0 && !!followsEquipment.title, followsEquipment);
    await context.close();

    check('no script error in the Studio or on the customer\'s page', pageErrors.length === 0, pageErrors.slice(0, 4));
  } catch (error) {
    fail += 1;
    console.error('  FAIL (stopped) ' + (error && error.stack ? error.stack : error));
  } finally {
    await browser.close().catch(() => {});
    server.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
