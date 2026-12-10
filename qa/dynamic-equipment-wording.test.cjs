'use strict';
/* End-to-end verification for dynamic inverter, optimizer, hybrid/BESS, module
   warranty, mounting material, and sector-specific subsidy/DISCOM wording across
   Detailed Proposal (15 pages), Short Power Proposal (9 pages), Share View, and
   Customer Portal. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const { spawn } = require('node:child_process');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..');
const SHOTS_DIR = path.join(__dirname, 'shots', 'dynamic-equipment-wording');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function seedLocalDb(dataDir) {
  const dbPath = path.join(dataDir, 'db.json');
  let db = {};
  try { db = JSON.parse(fs.readFileSync(dbPath, 'utf8')); } catch (_) {}
  if (!Array.isArray(db.users)) db.users = [];
  if (!Array.isArray(db.sessions)) db.sessions = [];
  const userId = 'usr_eq_wording_qa';
  const rawSessionToken = 'tok_eq_wording_' + crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString();
  const expires = new Date(Date.now() + 86400 * 1000).toISOString();
  db.users.push({
    id: userId,
    email: 'rushi.wording@ktmsolar.in',
    name: 'Rushi',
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
    last_seen: now,
    created_at: now,
    updated_at: now
  });
  db.sessions.push({
    token: rawSessionToken,
    user_id: userId,
    device: 'QA',
    ip: '127.0.0.1',
    last_seen: now,
    expires_at: expires,
    created_at: now
  });
  fs.writeFileSync(dbPath, JSON.stringify(db));
  return { rawSessionToken };
}

function waitServerReady(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      http.get(url + '/api/health', (res) => {
        res.resume();
        if (res.statusCode === 200) resolve();
        else if (Date.now() < deadline) setTimeout(attempt, 150);
        else reject(new Error('Health check returned ' + res.statusCode));
      }).on('error', (err) => {
        if (Date.now() < deadline) setTimeout(attempt, 150);
        else reject(err);
      });
    };
    attempt();
  });
}

async function launchBrowser() {
  const { default: chromium } = await import('@sparticuz/chromium');
  const execPath = process.env.PUPPETEER_EXECUTABLE_PATH || await chromium.executablePath();
  const args = process.env.PUPPETEER_EXECUTABLE_PATH
    ? ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
    : [...chromium.args.filter((a) => a !== '--single-process'), '--disable-dev-shm-usage'];
  return puppeteer.launch({ executablePath: execPath, args, headless: true });
}

test('Dynamic inverter, optimizer, hybrid, module warranty & sector wording across Studio, Short PDF, Share & Portal', async () => {
  /* 0. Static check: content.js and experience.js contain zero hardcoded Hybrid/String Inverter */
  const contentJs = fs.readFileSync(path.join(ROOT, 'assets/js/content.js'), 'utf8');
  assert.ok(!/hybrid\/string inverter/i.test(contentJs.split('CONTENT_COPY_UPDATES')[0]),
    'CONTENT defaults must not hardcode Hybrid/String Inverter');

  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-eq-wording-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const serverProc = spawn(process.execPath, [path.join(ROOT, 'platform/local-server/server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', QS_DATA_DIR: tmpDir },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let browser;
  try {
    await waitServerReady(baseUrl);
    const { rawSessionToken } = seedLocalDb(tmpDir);
    browser = await launchBrowser();
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setCookie({
      name: 'qs_session',
      value: rawSessionToken,
      domain: '127.0.0.1',
      path: '/',
      httpOnly: true
    });
    await page.setViewport({ width: 1440, height: 960 });
    await page.goto(baseUrl + '/index.html', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.PlatformAPI);
    await page.evaluate((tok) => window.PlatformAPI.setSessionToken(tok), rawSessionToken);
    await page.goto(baseUrl + '/quotation.html', { waitUntil: 'networkidle2' });
    await page.waitForSelector('#pageSolution.pv2-solution', { timeout: 15000 });
    await page.evaluate(() => document.fonts && document.fonts.ready);

    const readSnapshot = () => page.evaluate(() => {
      const txt = (sel, root = document) => (root.querySelector(sel)?.textContent || '').replace(/\s+/g, ' ').trim();
      const specMap = {};
      let grp = '';
      [...(document.getElementById('v_tsTable')?.rows || [])].forEach((tr) => {
        if (tr.classList.contains('spec-group')) { grp = tr.textContent.trim().toUpperCase(); specMap[grp] = {}; return; }
        const k = tr.querySelector('.spec-k')?.textContent.trim();
        const v = tr.querySelector('.spec-v')?.textContent.trim();
        if (grp && k) specMap[grp][k] = v;
      });
      const pv2InvCard = [...document.querySelectorAll('#pageTechSpec .pv2-card')][1]?.textContent.replace(/\s+/g, ' ').trim() || '';
      const host = window.Experience.buildPowerPages(window.Render.lastState);
      const shortP4 = host.querySelector('#powerPage4');
      const shortScope0 = shortP4 ? [...shortP4.querySelectorAll('.sw-scope-card .sw-card-detail')][0]?.textContent.trim() : '';
      const shortScope4Title = shortP4 ? [...shortP4.querySelectorAll('.sw-scope-card .sw-card-title')][4]?.textContent.trim() : '';
      const shortWarr0 = shortP4 ? [...shortP4.querySelectorAll('.sw-warranty-card')][0]?.textContent.replace(/\s+/g, ' ').trim() : '';
      const shortWarr1Title = shortP4 ? [...shortP4.querySelectorAll('.sw-warranty-card .sw-card-title')][1]?.textContent.trim() : '';
      const shortWarr2 = shortP4 ? [...shortP4.querySelectorAll('.sw-warranty-card')][2]?.textContent.replace(/\s+/g, ' ').trim() : '';
      const shortMilestone2 = shortP4 ? [...shortP4.querySelectorAll('.sw-journey-card .sw-card-detail')][2]?.textContent.trim() : '';
      const allShortText = host.textContent.replace(/\s+/g, ' ');
      host.remove();
      const visibleBodyText = [...document.querySelectorAll('.preview-panel .page')]
        .filter((p) => {
          if (p.id === 'pageCover') return false;
          const w = p.closest('.page-wrap');
          return !w || getComputedStyle(w).display !== 'none';
        })
        .map((p) => p.textContent.replace(/\s+/g, ' '))
        .join('\n');
      return {
        coverType: txt('#v_coverSystemTypeName'),
        exInvTitle: txt('#v_exIncluded .inc-item:nth-child(2) .inc-t'),
        exInvDesc: txt('#v_exIncluded .inc-item:nth-child(2) .inc-d'),
        exWarrTitle: txt('#v_exIncluded .inc-item:nth-child(7) .inc-t'),
        exSubTitle: txt('#v_exIncluded .inc-item:nth-child(8) .inc-t'),
        whyCard6Title: txt('#v_wsBenefits .benefit-card:nth-child(6) .card-title'),
        solInvTitle: txt('#v_soSpecs .spec-card:nth-child(4) .spec-t'),
        solInvDesc: txt('#v_soSpecs .spec-card:nth-child(4) .card-desc'),
        solSubTitle: txt('#v_soSpecs .spec-card:nth-child(7) .spec-t'),
        solWarrDesc: txt('#v_soSpecs .spec-card:nth-child(8) .card-desc'),
        flowInvTitle: txt('#pageSolution .pv2-node.is-inv b'),
        flowInvSub: txt('#pageSolution .pv2-node.is-inv small'),
        tsInvType: specMap.INVERTER && specMap.INVERTER.Type,
        tsModWarr: specMap['SOLAR MODULES'] && specMap['SOLAR MODULES']['Performance Warranty'],
        pv2InvCard,
        scDeliv0: txt('#v_scDeliverables .deliv-box:nth-child(1) .deliv-t'),
        scDeliv4: txt('#v_scDeliverables .deliv-box:nth-child(5) .deliv-t'),
        inInc1: txt('#v_inIncludes .inc-item:nth-child(2) .inc-t'),
        wrMod: txt('#v_wrWarranties .warr-card:nth-child(1)'),
        wrInvTitle: txt('#v_wrWarranties .warr-card:nth-child(2) .warr-t'),
        wrMount: txt('#v_wrWarranties .warr-card:nth-child(3)'),
        shortScope0, shortScope4Title, shortWarr0, shortWarr1Title, shortWarr2, shortMilestone2,
        visibleBodyText, allShortText,
        overflow: window.__qsPageOverflow || []
      };
    });

    /* 1. Default system (Sungrow String Inverter, No Battery, Optimizer=None, Residential) */
    const s1 = await readSnapshot();
    assert.equal(s1.coverType, 'Rooftop Solar');
    assert.equal(s1.exInvTitle, 'String Inverter');
    assert.match(s1.exInvDesc, /Sungrow - grid-tied string inverter\./);
    assert.equal(s1.solInvTitle, 'String Inverter');
    assert.equal(s1.solInvDesc, 'High-efficiency string inverter with real-time Wi-Fi monitoring');
    assert.equal(s1.flowInvTitle, 'String Inverter');
    assert.equal(s1.tsInvType, 'Grid-tied string inverter · Three-phase');
    assert.match(s1.pv2InvCard, /Grid-tied string inverter · Three-phase/);
    assert.equal(s1.scDeliv0, 'Supply of Solar Modules, String Inverter, Module Mounting Structure & Balance of System (BOS)');
    assert.equal(s1.inInc1, 'String Inverter');
    assert.equal(s1.wrInvTitle, 'String Inverter');
    assert.equal(s1.shortWarr1Title, 'String Inverter');
    assert.equal(s1.shortScope0, 'Solar modules, string inverter, mounting structure and balance of system.');
    assert.equal(s1.shortMilestone2, 'Modules · string inverter · balance of system');
    /* Waaree Bi-55-545 has warrantyYr: 30 in catalogue-data.js */
    assert.equal(s1.exWarrTitle, '30-Year Performance Warranty');
    assert.equal(s1.tsModWarr, '30-Year Module Performance Warranty');
    assert.match(s1.wrMod, /30-Year Linear Performance Warranty/);
    assert.match(s1.shortWarr0, /30-Year Linear Performance Warranty/);
    /* STRICT RULE: Zero "Hybrid" anywhere on normal non-battery quote */
    assert.ok(!/\bhybrid\b/i.test(s1.visibleBodyText), 'No "Hybrid" allowed in Full Proposal when battery is off');
    assert.ok(!/\bhybrid\b/i.test(s1.allShortText), 'No "Hybrid" allowed in Short Proposal when battery is off');
    assert.deepEqual(s1.overflow, [], 'Zero page overflow on default String Inverter quote');

    const shot = async (sel, file) => {
      await page.setViewport({ width: 900, height: 1200 });
      await page.evaluate((s) => {
        const src = document.querySelector(s);
        if (!src) return;
        const clone = src.cloneNode(true);
        clone.style.cssText = 'position:fixed!important;left:0!important;top:0!important;z-index:999999!important;transform:none!important;margin:0!important;';
        clone.setAttribute('data-qa-shot', '1');
        document.body.appendChild(clone);
      }, sel);
      const el = await page.$('[data-qa-shot="1"]');
      assert.ok(el, 'Element missing for screenshot: ' + sel);
      await el.screenshot({ path: path.join(SHOTS_DIR, file) });
      await page.evaluate(() => document.querySelector('[data-qa-shot="1"]')?.remove());
      await page.setViewport({ width: 1440, height: 960 });
    };

    await shot('#pageSolution', '01-normal-page5-solution.png');
    await shot('#pageWarranty', '02-normal-page13-warranty.png');

    /* 2. Fronius Primo GEN24 Plus 5.0 (catalogue invType='Hybrid') WITHOUT Battery -> MUST stay String Inverter */
    await page.evaluate(() => {
      window.StateStore.applyForm({
        capacity: '5',
        inverterMake: 'Fronius',
        inverterModel: 'Primo GEN24 Plus 5.0',
        inverterKw: '5',
        optimizerSystem: 'none',
        bessEnabled: false
      });
      window.Render.renderAll();
    });
    const s2 = await readSnapshot();
    assert.equal(s2.solInvTitle, 'String Inverter', 'Hybrid-capable inverter without BESS must still say String Inverter');
    assert.equal(s2.wrInvTitle, 'String Inverter');
    assert.equal(s2.tsInvType, 'Grid-tied string inverter · Single-phase');
    assert.ok(!/\bhybrid\b/i.test(s2.visibleBodyText), 'Zero Hybrid wording on body pages when BESS is not selected');

    /* 3. Optimizer-Based String Inverter (SolarEdge SE15K + optimizerSystem=auto, No Battery) */
    await page.evaluate(() => {
      window.StateStore.applyForm({
        capacity: '15',
        inverterMake: 'SolarEdge',
        inverterModel: 'SE15K',
        inverterKw: '15',
        optimizerSystem: 'auto',
        bessEnabled: false
      });
      window.Render.renderAll();
    });
    const s3 = await readSnapshot();
    assert.equal(s3.coverType, 'Rooftop Solar (Optimizer-Based)');
    assert.equal(s3.exInvTitle, 'String Inverter (Optimizer-Based)');
    assert.match(s3.exInvDesc, /power optimizers/i);
    assert.equal(s3.solInvTitle, 'String Inverter (Optimizer-Based)');
    assert.match(s3.solInvDesc, /module-level power optimizers/i);
    assert.equal(s3.flowInvTitle, 'String Inverter');
    assert.match(s3.flowInvSub, /15 kW · Optimizers/);
    assert.equal(s3.tsInvType, 'String inverter (Optimizer-Based) · Three-phase');
    assert.equal(s3.scDeliv0, 'Supply of Solar Modules, String Inverter (Optimizer-Based), Power Optimizers, Mounting Structure & BOS');
    assert.equal(s3.inInc1, 'String Inverter (Optimizer-Based)');
    assert.equal(s3.wrInvTitle, 'String Inverter (Optimizer-Based)');
    assert.equal(s3.shortWarr1Title, 'String Inverter (Optimizer-Based)');
    assert.equal(s3.shortScope0, 'Solar modules, string inverter (optimizer-based), power optimizers, mounting structure and BOS.');
    assert.equal(s3.shortMilestone2, 'Modules · inverter & optimizers · BOS');
    assert.ok(!/\bhybrid\b/i.test(s3.visibleBodyText), 'Zero Hybrid wording on Optimizer-only system');
    assert.deepEqual(s3.overflow, [], 'Zero page overflow on Optimizer-Based String Inverter quote');

    await shot('#pageSolution', '03-optimizer-page5-solution.png');
    await shot('#pageTechSpec', '04-optimizer-page6-techspec.png');

    /* 4. Hybrid Inverter + Battery Storage (bessEnabled=true, bessCoupling=dc, optimizerSystem=none) */
    await page.evaluate(() => {
      window.StateStore.applyForm({
        capacity: '10',
        inverterMake: 'Deye',
        inverterModel: 'SUN-10K-SG04LP3-EU',
        inverterKw: '10',
        optimizerSystem: 'none',
        bessEnabled: true,
        bessInclude: true,
        bessCoupling: 'dc',
        bessCapacity: '10',
        bessPower: '5'
      });
      window.Render.renderAll();
    });
    const s4 = await readSnapshot();
    assert.equal(s4.coverType, 'Hybrid Rooftop Solar + BESS');
    assert.equal(s4.exInvTitle, 'Hybrid Inverter');
    assert.equal(s4.solInvTitle, 'Hybrid Inverter');
    assert.match(s4.solInvDesc, /hybrid inverter with battery storage interface/i);
    assert.equal(s4.flowInvTitle, 'Hybrid Inverter');
    assert.match(s4.tsInvType, /^Hybrid inverter/);
    assert.equal(s4.scDeliv0, 'Supply of Solar Modules, Hybrid Inverter, Module Mounting Structure & Balance of System (BOS)');
    assert.equal(s4.inInc1, 'Hybrid Inverter');
    assert.equal(s4.wrInvTitle, 'Hybrid Inverter');
    assert.equal(s4.shortWarr1Title, 'Hybrid Inverter');
    assert.equal(s4.shortScope0, 'Solar modules, hybrid inverter, mounting structure and balance of system.');
    assert.deepEqual(s4.overflow, [], 'Zero page overflow on Hybrid + Battery quote');

    await shot('#pageSolution', '05-hybrid-page5-solution.png');

    /* 5. Hybrid + Battery + Optimizer (bessEnabled=true + optimizerSystem=manual) */
    await page.evaluate(() => {
      window.StateStore.applyForm({
        optimizerSystem: 'manual',
        optimizerModel: 'SolarEdge S440',
        bessEnabled: true,
        bessInclude: true,
        bessCoupling: 'dc'
      });
      window.Render.renderAll();
    });
    const s5 = await readSnapshot();
    assert.equal(s5.solInvTitle, 'Hybrid Inverter (Optimizer-Based)');
    assert.equal(s5.wrInvTitle, 'Hybrid Inverter (Optimizer-Based)');
    assert.equal(s5.shortWarr1Title, 'Hybrid Inverter (Optimizer-Based)');
    assert.match(s5.tsInvType, /^Hybrid inverter \(Optimizer-Based\)/);

    /* 6. Commercial sector (no subsidy) + 25-Yr module + Aluminium mount, then restore Residential */
    await page.evaluate(() => {
      window.StateStore.applyForm({
        customerType: 'commercial',
        subsidy: '0',
        bessEnabled: false,
        optimizerSystem: 'auto',
        inverterMake: 'SolarEdge',
        inverterModel: 'SE15K',
        inverterKw: '15',
        moduleMake: 'Custom Tier-1 Make',
        moduleModel: 'Custom 540',
        moduleWattage: '540',
        mountMake: 'Anodised Aluminium Rail'
      });
      window.Render.renderAll();
    });
    const s6 = await readSnapshot();
    assert.equal(s6.exSubTitle, 'Net-Metering & DISCOM Liaisoning');
    assert.equal(s6.whyCard6Title, 'Tax Depreciation & Net Metering');
    assert.equal(s6.solSubTitle, 'DISCOM Net Metering & Approvals');
    assert.equal(s6.scDeliv4, 'Net Metering Arrangement & DISCOM Liaisoning');
    assert.equal(s6.shortScope4Title, 'Net metering & DISCOM approvals');
    assert.equal(s6.exWarrTitle, '25-Year Performance Warranty');
    assert.equal(s6.tsModWarr, '25-Year Module Performance Warranty');
    assert.match(s6.wrMod, /25-Year Linear Performance Warranty/);
    assert.match(s6.wrMount, /Structural-grade aluminium/);
    assert.match(s6.shortWarr2, /Structural-grade aluminium/);

    /* Capture Short Page 4 screenshot to verify clean visual fit */
    await page.evaluate(() => {
      const host = window.Experience.buildPowerPages(window.Render.lastState);
      host.id = '__qaShortHost';
      host.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;background:#fff;';
      [...host.children].forEach((ch, idx) => { if (idx !== 3) ch.style.display = 'none'; });
    });
    await shot('#__qaShortHost #powerPage4', '06-short-page4-scope-warranty.png');
    await page.evaluate(() => document.getElementById('__qaShortHost')?.remove());

    /* Switch back to Residential -> subsidy wording cleanly restores */
    await page.evaluate(() => {
      window.StateStore.applyForm({
        customerType: 'residential',
        subsidy: '78000',
        mountMake: 'ARS / GI Hot-Dip Galvanized'
      });
      window.Render.renderAll();
    });
    const s6b = await readSnapshot();
    assert.equal(s6b.exSubTitle, 'Net-Metering & Subsidy Procedure');
    assert.equal(s6b.whyCard6Title, 'Government Subsidy & Net Metering');
    assert.equal(s6b.solSubTitle, 'Net Metering & Government Subsidy');
    assert.equal(s6b.scDeliv4, 'Net Metering Arrangement & Subsidy Procedure');
    assert.match(s6b.wrMount, /Hot-dip galvanized GI/);

    /* 7. User-customised CONTENT override respected + Cross-Surface Parity on Share & Portal */
    await page.evaluate(() => {
      window.CONTENT.pageWarranty.warranties[1].title = 'Custom Bespoke Inverter';
      window.Render.renderAll();
    });
    const sCustom = await readSnapshot();
    assert.equal(sCustom.wrInvTitle, 'Custom Bespoke Inverter', 'User-edited CONTENT title must not be overwritten');
    await page.evaluate(() => {
      window.CONTENT.pageWarranty.warranties[1].title = 'String Inverter';
      window.StateStore.applyForm({
        custName: 'Optimizer Portal Client',
        capacity: '15',
        inverterMake: 'SolarEdge',
        inverterModel: 'SE15K',
        inverterKw: '15',
        optimizerSystem: 'auto',
        bessEnabled: false,
        moduleMake: 'Waaree',
        moduleModel: 'Bi-55-545',
        moduleWattage: '545'
      });
      window.Render.renderAll();
      window.__qsSaveNow && window.__qsSaveNow();
    });

    /* Verify share.html parity */
    const activeId = await page.evaluate(() => window.Proposals.activeId());
    const sharePage = await browser.newPage();
    sharePage.on('pageerror', (err) => pageErrors.push('share: ' + err.message));
    await sharePage.goto(baseUrl + '/share.html?p=' + encodeURIComponent(activeId), { waitUntil: 'networkidle2' });
    await sharePage.waitForSelector('#pageTechSpec .pv2-card', { timeout: 15000 });
    const shareSnap = await sharePage.evaluate(() => ({
      solInv: document.querySelector('#v_soSpecs .spec-card:nth-child(4) .spec-t')?.textContent.trim(),
      wrInv: document.querySelector('#v_wrWarranties .warr-card:nth-child(2) .warr-t')?.textContent.trim(),
      wrMod: document.querySelector('#v_wrWarranties .warr-card:nth-child(1)')?.textContent.replace(/\s+/g, ' ').trim(),
      hasHybrid: /\bhybrid\b/i.test(document.getElementById('sharePages')?.textContent || '')
    }));
    assert.equal(shareSnap.solInv, 'String Inverter (Optimizer-Based)');
    assert.equal(shareSnap.wrInv, 'String Inverter (Optimizer-Based)');
    assert.match(shareSnap.wrMod, /30-Year Linear Performance Warranty/);
    assert.equal(shareSnap.hasHybrid, false);
    await sharePage.close();

    /* Publish Full + Short links via Share Link popover & verify Customer Portal parity */
    await page.click('#studioShareBtn');
    await page.waitForFunction(() => document.getElementById('studioShareMenu')?.open, { timeout: 10000 });
    await page.click('[data-share-act="generate"][data-format="full"]');
    await page.waitForFunction(() => !document.getElementById('studioShareFullReady').hidden, { timeout: 15000 });
    await page.click('[data-share-act="generate"][data-format="power"]');
    await page.waitForFunction(() => !document.getElementById('studioShareShortReady').hidden, { timeout: 15000 });
    const { fullUrl, shortUrl } = await page.evaluate(() => ({
      fullUrl: document.getElementById('studioShareFullInput').value,
      shortUrl: document.getElementById('studioShareShortInput').value
    }));

    const custCtx = await browser.createBrowserContext();
    const portalFull = await custCtx.newPage();
    portalFull.on('pageerror', (err) => pageErrors.push('portalFull: ' + err.message));
    await portalFull.goto(fullUrl, { waitUntil: 'networkidle2' });
    await portalFull.waitForFunction(() => !document.getElementById('portalMain').hidden && !!window.Render?.lastState, { timeout: 15000 });
    const pfSnap = await portalFull.evaluate(() => ({
      solInv: document.querySelector('#sharePages #v_soSpecs .spec-card:nth-child(4) .spec-t')?.textContent.trim(),
      wrInv: document.querySelector('#sharePages #v_wrWarranties .warr-card:nth-child(2) .warr-t')?.textContent.trim(),
      wrMod: document.querySelector('#sharePages #v_wrWarranties .warr-card:nth-child(1)')?.textContent.replace(/\s+/g, ' ').trim(),
      tsCard: [...document.querySelectorAll('#sharePages #pageTechSpec .pv2-card')][1]?.textContent.replace(/\s+/g, ' ').trim(),
      hasHybrid: /\bhybrid\b/i.test([...document.querySelectorAll('#sharePages .page')].filter((p) => p.id !== 'pageCover' && !p.hidden).map((p) => p.textContent).join(' '))
    }));
    assert.equal(pfSnap.solInv, 'String Inverter (Optimizer-Based)');
    assert.equal(pfSnap.wrInv, 'String Inverter (Optimizer-Based)');
    assert.match(pfSnap.wrMod, /30-Year Linear Performance Warranty/, 'Portal loads catalogue-data.js for 30-Year module warranty parity');
    assert.match(pfSnap.tsCard, /String inverter \(Optimizer-Based\) · Three-phase/);
    assert.equal(pfSnap.hasHybrid, false);
    await portalFull.close();

    const portalShort = await custCtx.newPage();
    portalShort.on('pageerror', (err) => pageErrors.push('portalShort: ' + err.message));
    await portalShort.goto(shortUrl, { waitUntil: 'networkidle2' });
    await portalShort.waitForFunction(() => !document.getElementById('portalMain').hidden && !document.getElementById('portalPowerPages').hidden, { timeout: 15000 });
    const psSnap = await portalShort.evaluate(() => ({
      warrInv: [...document.querySelectorAll('#portalPowerPages #powerPage4 .sw-warranty-card .sw-card-title')][1]?.textContent.trim(),
      scope0: [...document.querySelectorAll('#portalPowerPages #powerPage4 .sw-scope-card .sw-card-detail')][0]?.textContent.trim(),
      hasHybrid: /\bhybrid\b/i.test(document.getElementById('portalPowerPages')?.textContent || '')
    }));
    assert.equal(psSnap.warrInv, 'String Inverter (Optimizer-Based)');
    assert.equal(psSnap.scope0, 'Solar modules, string inverter (optimizer-based), power optimizers, mounting structure and BOS.');
    assert.equal(psSnap.hasHybrid, false);
    await portalShort.close();
    await custCtx.close();

    assert.deepEqual(pageErrors, [], 'Zero runtime page errors across Studio, Share, and Portal');
  } finally {
    if (browser) await browser.close().catch(() => {});
    serverProc.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(SHOTS_DIR, { recursive: true, force: true });
  }
});
