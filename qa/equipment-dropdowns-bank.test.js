/* Styled rounded equipment dropdowns, Custom optimizer entry, and
   Auto / Manual mixed-rating inverter bank sizing + health checks. */
'use strict';
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer-core');

let passed = 0;
const check = (name, ok) => { assert(ok, name); passed++; console.log('  ✓ ' + name); };

(async () => {
  const { default: chromium } = await import('@sparticuz/chromium');
  const useSparticuz = !process.env.PUPPETEER_EXECUTABLE_PATH;
  const browser = await puppeteer.launch({
    executablePath: useSparticuz ? await chromium.executablePath() : process.env.PUPPETEER_EXECUTABLE_PATH,
    args: useSparticuz ? chromium.args.filter((a) => a !== '--single-process') : ['--no-sandbox', '--disable-dev-shm-usage'],
    headless: true,
  });

  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const base = process.env.QA_BASE || 'http://127.0.0.1:8080';

    await page.setViewport({ width: 1440, height: 1100 });
    await page.goto(base + '/quotation.html', { waitUntil: 'networkidle0' });
    await page.evaluate(() => document.fonts.ready);
    await page.click('[data-section="moduleMake"] > summary');

    check('equipment selects keep CustomWrap right after select while adding rounded .qs-dd-trigger before select', await page.evaluate(() => {
      const ids = ['moduleMake', 'moduleModel', 'moduleTech', 'inverterMake', 'inverterModel', 'optimizerModel', 'mountMake', 'cableMake', 'roofType'];
      return ids.every((id) => {
        const el = document.getElementById(id);
        const wrap = document.getElementById(id + 'CustomWrap');
        const trig = el.previousElementSibling;
        return el && wrap && el.nextElementSibling === wrap && trig && trig.classList.contains('qs-dd-trigger');
      });
    }));

    // Rich 2-line Optimizer system menu
    await page.click('#optimizerSystem');
    await page.waitForSelector('.qs-dd-menu .qs-dd-item');
    const optMenu = await page.evaluate(() => {
      const menu = document.querySelector('.qs-dd-menu');
      return {
        radius: parseFloat(getComputedStyle(menu).borderRadius),
        items: [...menu.querySelectorAll('.qs-dd-item')].map((b) => ({
          title: b.querySelector('strong')?.textContent || '',
          sub: b.querySelector('small')?.textContent || '',
          selected: b.classList.contains('is-selected'),
        })),
      };
    });
    check('Optimizer system opens rounded popover menu with clear 2-line labels', optMenu.radius >= 10 &&
      optMenu.items.length === 3 &&
      optMenu.items[0].title === 'None' &&
      optMenu.items[1].title === 'Auto - Inverter paired' &&
      optMenu.items[2].title === 'Manual - Pick model' &&
      optMenu.items.every((i) => i.sub.length > 0));

    // Choose Manual - Pick model via menu
    await page.evaluate(() => document.querySelectorAll('.qs-dd-menu .qs-dd-item')[2].click());
    await page.waitForFunction(() => !document.getElementById('optimizerModelField').hidden);
    check('Manual - Pick model enables optimizer dropdown and Custom… last option', await page.evaluate(() => {
      const sel = document.getElementById('optimizerModel');
      const last = sel.options[sel.options.length - 1];
      return !sel.disabled && last.hasAttribute('data-custom') && last.text === 'Custom…';
    }));

    // Click Custom… in rounded menu -> focuses #optimizerModelCustom -> live sync
    await page.click('#optimizerModel');
    await page.waitForSelector('.qs-dd-menu .qs-dd-item.is-custom-opt');
    await page.evaluate(() => document.querySelector('.qs-dd-menu .qs-dd-item.is-custom-opt').click());
    await page.waitForFunction(() => document.activeElement?.id === 'optimizerModelCustom');
    await page.type('#optimizerModelCustom', 'Tigo TS4-A-O');
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => window.Render.lastState.optimizerModel === 'Tigo TS4-A-O');
    check('Custom optimizer entry updates rounded trigger label, Render state, and honest preflight note', await page.evaluate(() => {
      const trigText = document.getElementById('optimizerModel')._qsTrigger.querySelector('.qs-dd-label').textContent;
      const adv = (window.__qsPreflight?.issues()?.advisory || []).map((i) => i.message).join(' ');
      return trigText === 'Custom: Tigo TS4-A-O' && adv.includes('Tigo TS4-A-O');
    }));

    // Auto mode with SolarEdge pairs and locks trigger
    await page.select('#inverterMake', 'SolarEdge');
    await page.select('#optimizerSystem', 'auto');
    check('Auto - Inverter paired fills SolarEdge optimizer and marks trigger disabled', await page.evaluate(() => {
      const sel = document.getElementById('optimizerModel');
      const trig = sel._qsTrigger;
      return sel.disabled && trig.classList.contains('is-disabled') && trig.querySelector('.qs-dd-label').textContent.includes(sel.value);
    }));

    // New proposal resets custom optimizer back to None and hides custom box
    await page.evaluate(() => { StateStore.applyForm(StateStore.DEFAULTS); Render.renderAll(); });
    check('applyForm(DEFAULTS) cleanly resets optimizer mode and custom wrap', await page.evaluate(() =>
      document.getElementById('optimizerSystem').value === 'none' &&
      document.getElementById('optimizerModelField').hidden &&
      document.getElementById('optimizerModelCustomWrap').hidden &&
      document.getElementById('optimizerModelCustom').disabled
    ));

    // Mixed-rating bank Auto splitting on 25 kW Sungrow
    await page.evaluate(() => {
      const cap = document.getElementById('capacity');
      cap.value = '25';
      cap.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.click('#inverterMixed');
    await page.waitForFunction(() => !document.getElementById('inverterBankField').hidden);
    await page.click('#inverterBankAdd');
    await page.waitForFunction(() => document.querySelectorAll('#inverterBankEditor .inverter-bank-row').length === 2);

    check('Auto bank splits 25 kW array across 2 Sungrow units summing to 25 kW with ok health card', await page.evaluate(() => {
      const plan = Engineering.inverterBankPlan(Render.readState());
      const warn = document.getElementById('inverterBankWarning');
      return document.getElementById('inverterBankMode').value === 'auto' &&
        document.getElementById('inverterBankModeAuto').classList.contains('is-active') &&
        plan.ok && plan.totalKw === 25 && plan.phase === 3 &&
        warn.dataset.status === 'ok' && !warn.hidden;
    }));

    // Pin one unit in Auto mode -> companion balances automatically
    await page.evaluate(() => {
      const sels = document.querySelectorAll('#inverterBankEditor .inverter-bank-model');
      sels[1].value = 'SG5.0RT';
      sels[1].dispatchEvent(new Event('change', { bubbles: true }));
    });
    check('Adjusting one row in Auto mode pins that unit and re-balances companion to 25 kW', await page.evaluate(() => {
      const plan = Engineering.inverterBankPlan(Render.readState());
      return document.getElementById('inverterBankMode').value === 'auto' &&
        plan.totalKw === 25 &&
        plan.units.some((u) => u.kw === 5) &&
        plan.units.some((u) => u.kw === 20);
    }));

    // Explicit Manual mode exposes DC/AC & phase mismatch health alerts, and Auto heals back
    await page.click('#inverterBankModeManual');
    await page.evaluate(() => {
      const makes = document.querySelectorAll('#inverterBankEditor .inverter-bank-make');
      makes[1].value = 'Fronius';
      makes[1].dispatchEvent(new Event('change', { bubbles: true }));
      const models = document.querySelectorAll('#inverterBankEditor .inverter-bank-model');
      const sp = [...models[1].options].find((o) => o.value.includes('Primo'));
      models[1].value = sp.value;
      models[1].dispatchEvent(new Event('change', { bubbles: true }));
    });
    check('Manual single+three phase mix triggers error health card naming phase mismatch', await page.evaluate(() => {
      const warn = document.getElementById('inverterBankWarning');
      return document.getElementById('inverterBankMode').value === 'manual' &&
        warn.dataset.status === 'error' &&
        warn.textContent.toLowerCase().includes('phase');
    }));

    await page.click('#inverterBankModeAuto');
    check('Clicking Auto pill restores matched 3-phase 25 kW split and ok status card', await page.evaluate(() => {
      const plan = Engineering.inverterBankPlan(Render.readState());
      const warn = document.getElementById('inverterBankWarning');
      return document.getElementById('inverterBankMode').value === 'auto' &&
        plan.ok && plan.totalKw === 25 && plan.phases.length === 1 && warn.dataset.status === 'ok';
    }));

    // Legacy saved bank without inverterBankMode stays manual and keeps saved rows intact
    await page.evaluate(() => {
      StateStore.applyForm({
        capacity: '50',
        inverterMixed: true,
        inverterBank: JSON.stringify([
          { make: 'Sungrow', model: 'SG20RT', qty: 1 },
          { make: 'Sungrow', model: 'SG17RT', qty: 1 },
        ]),
      });
      Render.renderAll();
    });
    check('Legacy saved inverterBank without inverterBankMode defaults to manual and preserves exact units', await page.evaluate(() => {
      const plan = Engineering.inverterBankPlan(Render.readState());
      return document.getElementById('inverterBankMode').value === 'manual' && plan.totalKw === 37;
    }));

    // Mobile 360px layout check + search exclusion
    await page.setViewport({ width: 360, height: 800, hasTouch: true, isMobile: true });
    check('Bank editor and styled dropdown triggers fit 360px mobile viewport without overflow', await page.evaluate(() => {
      const triggers = [...document.querySelectorAll('.inverter-bank-row .qs-dd-trigger')];
      return document.documentElement.scrollWidth <= window.innerWidth &&
        document.querySelectorAll('.inverter-bank-row').length === 2 &&
        triggers.length === 4 &&
        triggers.every((r) => r.getBoundingClientRect().width >= 65 && r.getBoundingClientRect().height >= 36);
    }));

    check('no runtime page errors during dropdown and bank suite', errors.length === 0);
    console.log(`\n${passed} passed, 0 failed`);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
