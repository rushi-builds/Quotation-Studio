/* Regression: portal.html starts with #portalMain[hidden] while applying the
   snapshot; hidden chart canvases must preserve their pristine HTML sizes and
   re-render at exact A4 height once revealed so #pageSavings and #powerPage5
   never overflow the footer. */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const pkg = require('@sparticuz/chromium');

const bundle = pkg.default || pkg;
const ROOT = path.resolve(__dirname, '..');
const BASE = process.env.QA_BASE || 'http://127.0.0.1:8787';

(async () => {
  /* 1. Cache-buster parity for charts.js across proposal entrypoints. */
  const versions = ['quotation.html', 'portal.html', 'share.html'].map((name) => {
    const html = fs.readFileSync(path.join(ROOT, name), 'utf8');
    const match = html.match(/assets\/js\/charts\.js(\?[^"']+)?/);
    return { name, src: match ? match[0] : '' };
  });
  assert(versions.every((v) => v.src && v.src === versions[0].src),
    'charts.js cache-buster must match across entrypoints: ' + JSON.stringify(versions));
  console.log('PASS: charts.js cache-buster matches across quotation/portal/share:', versions[0].src);

  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || await bundle.executablePath(),
    args: bundle.args.filter((a) => a !== '--single-process'),
    headless: true
  });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.route('**/api/portal/proposal*', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        access: { feedbackAvailable: true },
        snapshot: {
          id: 'portal-fit-qa',
          ref: 'KTM/2026/Solar/777',
          options: [
            { id: 'a', name: 'Option A', fields: { capacity: '10' } },
            { id: 'b', name: 'Option B', fields: { capacity: '12' } }
          ],
          form: {
            custName: 'Portal Savings QA',
            custAddress: 'Baner, Pune',
            customerType: 'commercial',
            capacity: '25',
            costPerWp: '55',
            loanAmt: '500000',
            loanRate: '9',
            loanYears: '5',
            bomModules: '600000',
            bomInverter: '150000',
            bomStructure: '150000',
            bomBos: '100000',
            bomInstall: '100000',
            bomLiaison: '50000',
            pvsystUrl: 'https://example.com/pv.pdf',
            arkaUrl: 'https://example.com/arka'
          }
        }
      })
    }));

    await page.goto(BASE + '/portal.html?t=portal-fit-token', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !!window.Render?.lastState && !document.getElementById('portalMain')?.hidden);
    await page.evaluate(() => document.fonts.ready);

    const checkHidden = await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.setAttribute('width', '718');
      c.setAttribute('height', '224');
      document.body.appendChild(c);
      c.style.display = 'none';
      const f = Finance.compute(Render.lastState);
      Charts.cumulative(c, f);
      const inlineAfterHidden = { w: c.style.width, h: c.style.height, attrH: c.dataset.qsAttrH };
      c.remove();
      return inlineAfterHidden;
    });
    assert.equal(checkHidden.attrH, '224');
    assert.equal(checkHidden.w, '');
    assert.equal(checkHidden.h, '');
    console.log('PASS: hidden canvas uses pristine HTML height and never pins inline fallback size');

    const mainPages = await page.evaluate(() => {
      const visible = [...document.querySelectorAll('.page')].filter((pg) => pg.checkVisibility());
      return visible.map((pg) => {
        const b = pg.querySelector(':scope > .pg-body');
        const f = pg.querySelector(':scope > .pg-foot, :scope > footer');
        const lim = f ? f.getBoundingClientRect().top : 99999;
        const coll = b ? [...b.children]
          .filter((k) => k.checkVisibility() && k.getBoundingClientRect().bottom > lim + 1.5)
          .map((k) => (k.id || k.className) + ' (+' + Math.round(k.getBoundingClientRect().bottom - lim) + 'px)') : [];
        return { id: pg.id, sh: pg.scrollHeight, ch: pg.clientHeight, coll };
      });
    });

    assert(mainPages.length >= 16, 'expected all portal pages visible: ' + mainPages.length);
    for (const pg of mainPages) {
      assert(pg.sh <= 1125, `${pg.id} overflowed on portal.html: scrollHeight=${pg.sh}`);
      assert.deepEqual(pg.coll, [], `${pg.id} collided with footer on portal.html: ${JSON.stringify(pg.coll)}`);
    }
    const cumBox = await page.evaluate(() => ({
      cumH: document.getElementById('chartCum')?.clientHeight,
      annH: document.getElementById('chartAnnual')?.clientHeight
    }));
    assert.equal(cumBox.cumH, 224);
    assert.equal(cumBox.annH, 160);
    console.log('PASS: all', mainPages.length, 'portal.html main pages fit 1123px A4 cleanly (#chartCum=224px, #chartAnnual=160px)');

    const powerPages = await page.evaluate(() => {
      const host = Experience.buildPowerPages(Render.lastState);
      const list = [...host.querySelectorAll('.power-page')].map((pg) => {
        const b = pg.querySelector(':scope > .pg-body');
        const f = pg.querySelector(':scope > .pg-foot, :scope > footer');
        const lim = f ? f.getBoundingClientRect().top : 99999;
        const coll = b ? [...b.children]
          .filter((k) => k.checkVisibility() && k.getBoundingClientRect().bottom > lim + 1.5)
          .map((k) => (k.id || k.className) + ' (+' + Math.round(k.getBoundingClientRect().bottom - lim) + 'px)') : [];
        return { id: pg.id, src: pg.dataset.sourcePage, sh: pg.scrollHeight, ch: pg.clientHeight, coll };
      });
      host.remove();
      return list;
    });

    assert.equal(powerPages.length, 9);
    for (const pg of powerPages) {
      assert(pg.sh <= 1125, `${pg.id} (${pg.src}) overflowed on portal.html: scrollHeight=${pg.sh}`);
      assert.deepEqual(pg.coll, [], `${pg.id} (${pg.src}) collided with footer on portal.html`);
    }
    console.log('PASS: all 9 portal.html Power Proposal pages fit 1123px A4 cleanly');
    assert.deepEqual(errors, [], 'no runtime errors: ' + errors.join('; '));
  } finally {
    await browser.close();
  }
})();
