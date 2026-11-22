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
      }) && document.getElementById('inverterMixedSelect').previousElementSibling.classList.contains('qs-dd-trigger');
    }));

    // Tone-matched ultra-light dropdown colours per card (no loud global orange)
    await page.click('#moduleMake');
    await page.waitForSelector('.qs-dd-menu .qs-dd-item.is-selected');
    const toneCheck = await page.evaluate(() => {
      const trig = document.getElementById('moduleMake')._qsTrigger;
      const menu = document.querySelector('.qs-dd-menu');
      const sel = menu.querySelector('.qs-dd-item.is-selected');
      return {
        trigTone: trig.dataset.tone,
        menuTone: menu.dataset.tone,
        bg: getComputedStyle(sel).backgroundColor,
        color: getComputedStyle(sel).color,
        optTone: document.getElementById('optimizerSystem')._qsTrigger.dataset.tone,
        mountTone: document.getElementById('mountMake')._qsTrigger.dataset.tone,
        cableTone: document.getElementById('cableMake')._qsTrigger.dataset.tone,
      };
    });
    await page.keyboard.press('Escape');
    check('dropdowns inherit ultra-light card tone instead of uniform orange',
      toneCheck.trigTone === 'mint' &&
      toneCheck.menuTone === 'mint' &&
      toneCheck.bg === 'rgb(229, 243, 237)' &&
      toneCheck.optTone === 'blue' &&
      toneCheck.mountTone === 'sand' &&
      toneCheck.cableTone === 'lavender'
    );

    // Rich 2-line Optimizer system menu
    await page.click('#optimizerSystem');
    await page.waitForSelector('.qs-dd-menu .qs-dd-item');
    const optMenu = await page.evaluate(() => {
      const menu = document.querySelector('.qs-dd-menu');
      return {
        radius: parseFloat(getComputedStyle(menu).borderRadius),
        tone: menu.dataset.tone,
        items: [...menu.querySelectorAll('.qs-dd-item')].map((b) => ({
          title: b.querySelector('strong')?.textContent || '',
          sub: b.querySelector('small')?.textContent || '',
          selected: b.classList.contains('is-selected'),
        })),
      };
    });
    check('Optimizer system opens tone-matched rounded menu with clear 2-line labels', optMenu.radius >= 10 &&
      optMenu.tone === 'blue' &&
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
    check('applyForm(DEFAULTS) cleanly resets optimizer mode, Multi inverters dropdown, and custom wrap', await page.evaluate(() =>
      document.getElementById('optimizerSystem').value === 'none' &&
      document.getElementById('inverterMixedSelect').value === 'no' &&
      !document.getElementById('inverterMixed').checked &&
      document.getElementById('optimizerModelField').hidden &&
      document.getElementById('optimizerModelCustomWrap').hidden &&
      document.getElementById('optimizerModelCustom').disabled
    ));

    // Multi inverters Yes / No dropdown matching Optimizer system style
    await page.evaluate(() => {
      const cap = document.getElementById('capacity');
      cap.value = '25';
      cap.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.click('#inverterMixedSelect');
    await page.waitForSelector('.qs-dd-menu .qs-dd-item');
    const mixedMenu = await page.evaluate(() => {
      const menu = document.querySelector('.qs-dd-menu');
      return {
        tone: menu.dataset.tone,
        items: [...menu.querySelectorAll('.qs-dd-item')].map((b) => ({
          title: b.querySelector('strong')?.textContent || '',
          sub: b.querySelector('small')?.textContent || '',
        })),
      };
    });
    await page.evaluate(() => document.querySelectorAll('.qs-dd-menu .qs-dd-item')[1].click());
    await page.waitForFunction(() => !document.getElementById('inverterBankField').hidden);
    const mixedState = await page.evaluate(() => ({
      selVal: document.getElementById('inverterMixedSelect').value,
      chk: document.getElementById('inverterMixed').checked,
    }));
    check('Multi inverters Yes/No dropdown uses blue 2-line styling and enables bank cleanly',
      mixedMenu.tone === 'blue' &&
      mixedMenu.items.length === 2 &&
      mixedMenu.items[0].title === 'No' &&
      mixedMenu.items[1].title === 'Yes' &&
      mixedState.selVal === 'yes' &&
      mixedState.chk
    );

    await page.click('#inverterBankAdd');
    await page.waitForFunction(() => document.querySelectorAll('#inverterBankEditor .inverter-bank-row').length === 2);

    check('Auto bank splits 25 kW array across 2 Sungrow units summing to 25 kW with ok health card', await page.evaluate(() => {
      const plan = Engineering.inverterBankPlan(Render.readState());
      const warn = document.getElementById('inverterBankWarning');
      return document.getElementById('inverterBankMode').value === 'auto' &&
        document.getElementById('inverterBankModeAuto').classList.contains('is-active') &&
        plan.ok && plan.totalKw === 25 && plan.phase === 3 &&
        warn.dataset.status === 'ok' && !warn.hidden &&
        !document.getElementById('inverterBankFix');
    }));

    // Fix this one-click engineering fix on 7 kW oversized 14 kW bank (image-8 scenario)
    await page.evaluate(() => {
      StateStore.applyForm({
        capacity: '7',
        inverterMixed: true,
        inverterBankMode: 'manual',
        inverterBank: JSON.stringify([
          { make: 'Sungrow', model: 'SG7.0RT', qty: 1 },
          { make: 'Sungrow', model: 'SG7.0RT', qty: 1 },
        ]),
      });
      Render.renderAll();
    });
    check('7 kW oversized 14 kW bank shows Fix this inside warning with verified multi-unit solution', await page.evaluate(() => {
      const warn = document.getElementById('inverterBankWarning');
      const fixBtn = document.getElementById('inverterBankFix');
      return warn.dataset.status === 'warn' &&
        warn.textContent.includes('Oversized bank') &&
        fixBtn && fixBtn.textContent.trim() === 'Fix this' &&
        warn.textContent.includes('SG5.0RT + SG3.0RT');
    }));
    await page.click('#inverterBankFix');
    await page.waitForFunction(() => document.getElementById('inverterBankWarning').dataset.status === 'ok');
    check('Clicking Fix this updates bank units to SG5.0RT + SG3.0RT (8 kW) and clears warning to All OK', await page.evaluate(() => {
      const plan = Engineering.inverterBankPlan(Render.readState());
      return plan.ok && plan.totalKw === 8 &&
        document.getElementById('inverterBankMode').value === 'auto' &&
        document.getElementById('inverterBankWarning').dataset.status === 'ok' &&
        !document.getElementById('inverterBankFix');
    }));

    // Fix this falls back cleanly to Single inverter when multi-unit is impossible (3 kW + 2 Sungrow units)
    await page.evaluate(() => {
      StateStore.applyForm({
        capacity: '3',
        inverterMixed: true,
        inverterBankMode: 'manual',
        inverterBank: JSON.stringify([
          { make: 'Sungrow', model: 'SG3.0RT', qty: 1 },
          { make: 'Sungrow', model: 'SG3.0RT', qty: 1 },
        ]),
      });
      Render.renderAll();
    });
    await page.click('#inverterBankFix');
    await page.waitForFunction(() => document.getElementById('inverterMixedSelect').value === 'no');
    check('Fix this switches Multi inverters to No and selects single SG3.0RT when bank sizing cannot fit 3 kW', await page.evaluate(() => {
      const st = Render.readState();
      return !st.inverterMixed &&
        !document.getElementById('inverterMixed').checked &&
        document.getElementById('inverterMixedSelect')._qsTrigger.querySelector('.qs-dd-label').textContent === 'No' &&
        document.getElementById('inverterBankField').hidden &&
        st.inverterModel === 'SG3.0RT';
    }));

    // Re-enable 25 kW bank and verify pinning + Manual phase error + Auto healing
    await page.evaluate(() => {
      const cap = document.getElementById('capacity');
      cap.value = '25';
      cap.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.select('#inverterMixedSelect', 'yes');
    await page.click('#inverterBankAdd');
    await page.waitForFunction(() => document.querySelectorAll('#inverterBankEditor .inverter-bank-row').length === 2);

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
    check('Manual single+three phase mix triggers error health card with Fix this button', await page.evaluate(() => {
      const warn = document.getElementById('inverterBankWarning');
      return document.getElementById('inverterBankMode').value === 'manual' &&
        warn.dataset.status === 'error' &&
        warn.textContent.toLowerCase().includes('phase') &&
        !!document.getElementById('inverterBankFix');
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

    // Coalesced non-blocking dropdown picks + scroll-resilient menu open
    await page.setViewport({ width: 1440, height: 900 });
    await page.evaluate(() => {
      StateStore.applyForm(StateStore.DEFAULTS);
      Render.renderAll();
      document.querySelector('[data-section="moduleMake"]').open = true;
    });
    const perfCheck = await page.evaluate(async () => {
      const orig = window.Render.renderAll.bind(window.Render);
      let renders = 0;
      window.Render.renderAll = function (...args) {
        renders++;
        return orig(...args);
      };
      try {
        const sel = document.getElementById('moduleMake');
        sel.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
        const pick = [...document.querySelectorAll('.qs-dd-menu .qs-dd-item')]
          .find((b) => !b.classList.contains('is-selected') && !b.classList.contains('is-custom-opt') && b.textContent.trim() === 'Adani');
        if (!pick) return { ok: false };
        const t0 = performance.now();
        pick.click();
        const clickMs = performance.now() - t0;
        const syncState = {
          menuClosed: !document.querySelector('.qs-dd-menu'),
          val: sel.value,
          trig: sel._qsTrigger.querySelector('.qs-dd-label').textContent,
          rendersDuringClick: renders,
          clickMs: +clickMs.toFixed(2),
        };
        await new Promise((r) => setTimeout(r, 450));
        return {
          ok: syncState.menuClosed &&
            syncState.val === 'Adani' &&
            syncState.trig === 'Adani' &&
            syncState.rendersDuringClick === 0 &&
            renders === 1 &&
            window.Render.lastState.moduleMake === 'Adani',
          syncState,
          rendersAfter: renders,
        };
      } finally {
        window.Render.renderAll = orig;
      }
    });
    check('dropdown pick updates UI immediately and coalesces preview work into 1 deferred render', perfCheck.ok);

    await page.evaluate(() => {
      document.querySelector('.form-panel').scrollTop = 1380;
    });
    await page.click('#inverterMake');
    await page.waitForSelector('.qs-dd-menu .qs-dd-item');
    const bottomEdgeOpen = await page.evaluate(() => !!document.querySelector('.qs-dd-menu .qs-dd-item'));
    await page.keyboard.press('Escape');
    check('clicking a dropdown near the sidebar bottom edge keeps its menu open reliably', bottomEdgeOpen);

    // Stepper +/- controls, shared limit KPI tiles, and zero label truncation on desktop
    await page.evaluate(() => {
      document.querySelector('[data-section="moduleMake"]').open = true;
      StateStore.applyForm({
        capacity: '7',
        inverterMixed: true,
        inverterBankMode: 'auto',
        inverterBank: JSON.stringify([
          { make: 'Sungrow', model: 'SG3.0RT', qty: 1 },
          { make: 'Sungrow', model: 'SG3.0RT', qty: 1 },
          { make: 'Sungrow', model: 'SG3.0RT', qty: 1 },
        ]),
      });
      Render.renderAll();
    });
    const bankCardCheck = await page.evaluate(() => {
      const dec0 = document.querySelector('.inverter-bank-row .bank-qty-dec');
      const tiles = [...document.querySelectorAll('#inverterBankSummary .bank-limit-tile')].map((t) => ({
        k: t.querySelector('.bank-limit-k')?.textContent || '',
        v: t.querySelector('.bank-limit-v')?.textContent || '',
        clipped: (() => {
          const vEl = t.querySelector('.bank-limit-v');
          return !vEl || vEl.scrollWidth > vEl.clientWidth + 1;
        })(),
      }));
      const labels = [...document.querySelectorAll('.inverter-bank-row .qs-dd-label')];
      const noTruncate = labels.every((l) => l.scrollWidth <= l.clientWidth + 1);
      return {
        decDisabledAt1: !!dec0?.disabled,
        tiles,
        limitHeading: document.querySelector('#inverterBankSummary .bank-limits-label')?.textContent || '',
        targetDotMode: document.getElementById('inverterBankTarget')?.dataset.mode,
        targetHasMiddot: document.getElementById('inverterBankTarget')?.textContent.includes('Auto mode · Target 7 kW · Selected 9 kW'),
        noTruncate,
      };
    });
    await page.click('.inverter-bank-row .bank-qty-inc');
    const afterInc = await page.evaluate(() => ({
      qty: document.querySelector('.inverter-bank-row .inverter-bank-qty')?.value,
      decDisabled: !!document.querySelector('.inverter-bank-row .bank-qty-dec')?.disabled,
      powerVal: [...document.querySelectorAll('#inverterBankSummary .bank-limit-tile')].map((t) => t.textContent).join(' | '),
    }));
    await page.click('.inverter-bank-row .bank-qty-dec');
    const afterDec = await page.evaluate(() => ({
      qty: document.querySelector('.inverter-bank-row .inverter-bank-qty')?.value,
      decDisabled: !!document.querySelector('.inverter-bank-row .bank-qty-dec')?.disabled,
    }));
    check('bank card renders 3x2 shared limit KPI tiles, Auto dot line, and untruncated unit rows',
      bankCardCheck.decDisabledAt1 &&
      bankCardCheck.targetDotMode === 'auto' &&
      bankCardCheck.targetHasMiddot &&
      bankCardCheck.limitHeading === 'STRICTEST SHARED LIMITS' &&
      bankCardCheck.tiles.length === 6 &&
      bankCardCheck.tiles.some((t) => t.k === 'UNITS' && t.v === '3') &&
      bankCardCheck.tiles.some((t) => t.k === 'TOTAL POWER' && t.v === '9 kW') &&
      bankCardCheck.tiles.some((t) => t.k === 'MPPT INPUTS' && t.v === '6') &&
      bankCardCheck.tiles.every((t) => !t.clipped) &&
      bankCardCheck.noTruncate
    );
    check('bank stepper +/- buttons increment/decrement quantity and keep summary synced',
      afterInc.qty === '2' && !afterInc.decDisabled && afterInc.powerVal.includes('12 kW') &&
      afterDec.qty === '1' && afterDec.decDisabled
    );

    // Mobile 360px layout check + search exclusion
    await page.setViewport({ width: 360, height: 800, hasTouch: true, isMobile: true });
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
    check('Bank editor, KPI tiles, and styled dropdown triggers fit 360px mobile viewport without overflow or clipping', await page.evaluate(() => {
      const triggers = [...document.querySelectorAll('.inverter-bank-row .qs-dd-trigger')];
      const labels = [...document.querySelectorAll('.inverter-bank-row .qs-dd-label')];
      const tileVals = [...document.querySelectorAll('#inverterBankSummary .bank-limit-v')];
      return document.documentElement.scrollWidth <= window.innerWidth &&
        document.querySelectorAll('.inverter-bank-row').length === 2 &&
        triggers.length === 4 &&
        triggers.every((r) => r.getBoundingClientRect().width >= 65 && r.getBoundingClientRect().height >= 36) &&
        labels.every((l) => l.scrollWidth <= l.clientWidth + 1) &&
        tileVals.every((v) => v.scrollWidth <= v.clientWidth + 1);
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
