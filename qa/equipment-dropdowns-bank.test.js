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

    // Fix this one-click engineering fix on 7 kW oversized 14 kW bank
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
        warn.textContent.includes('SG4.0RT + SG3.0RT');
    }));
    await page.click('#inverterBankFix');
    await page.waitForFunction(() => document.getElementById('inverterBankWarning').dataset.status === 'ok');
    check('Clicking Fix this updates bank units to SG4.0RT + SG3.0RT (7 kW) and clears warning to All OK', await page.evaluate(() => {
      const plan = Engineering.inverterBankPlan(Render.readState());
      const st = Engineering.string(Render.readState(), { moduleCount: 13 });
      return plan.ok && plan.totalKw === 7 &&
        st.ok && st.inverterBank.unplaced === 0 &&
        st.inverterBank.units.every((u) => u.strings >= 1) &&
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

    // Multi-row pinning + 3-unit Auto solve (10 -> 10+15 -> 10+10+5) on 25 kW
    await page.setViewport({ width: 1440, height: 900 });
    await page.evaluate(() => {
      StateStore.applyForm(StateStore.DEFAULTS);
      const cap = document.getElementById('capacity');
      cap.value = '25';
      cap.dispatchEvent(new Event('input', { bubbles: true }));
      Render.renderAll();
      document.querySelector('[data-section="moduleMake"]').open = true;
    });
    await page.select('#inverterMixedSelect', 'yes');
    await page.evaluate(() => {
      const m0 = document.querySelector('#inverterBankEditor .inverter-bank-model');
      m0.value = 'SG10RT';
      m0.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.click('#inverterBankAdd');
    await page.waitForFunction(() => document.querySelectorAll('#inverterBankEditor .inverter-bank-row').length === 2);
    check('25 kW: pinning Row 1 at 10 kW and adding unit 2 auto-solves to 10 + 15 kW with pin badge', await page.evaluate(() => {
      const plan = Engineering.inverterBankPlan(Render.readState());
      const rows = JSON.parse(document.getElementById('inverterBank').value || '[]');
      const pinBadge = document.querySelector('.inverter-bank-row .bank-pin-badge')?.textContent || '';
      return plan.ok && plan.totalKw === 25 &&
        rows.length === 2 &&
        rows[0].model === 'SG10RT' && !!rows[0].pinned &&
        rows[1].model === 'SG15RT' && !rows[1].pinned &&
        pinBadge.includes('10 kW');
    }));
    await page.click('#inverterBankAdd');
    await page.waitForFunction(() => document.querySelectorAll('#inverterBankEditor .inverter-bank-row').length === 3);
    check('25 kW: adding unit 3 keeps Row 1 pinned at 10 kW and splits remaining 15 kW cleanly into 10 + 5 kW', await page.evaluate(() => {
      const plan = Engineering.inverterBankPlan(Render.readState());
      const rows = JSON.parse(document.getElementById('inverterBank').value || '[]');
      const kws = rows.map((r) => EquipmentStore.resolveBankUnit(r).row.kw);
      return plan.ok && plan.totalKw === 25 &&
        rows.length === 3 &&
        rows[0].model === 'SG10RT' && !!rows[0].pinned &&
        kws[0] === 10 && kws[1] === 10 && kws[2] === 5 &&
        document.getElementById('inverterBankWarning').dataset.status === 'ok';
    }));
    await page.evaluate(() => {
      const models = document.querySelectorAll('#inverterBankEditor .inverter-bank-model');
      models[1].value = 'SG8.0RT';
      models[1].dispatchEvent(new Event('change', { bubbles: true }));
    });
    check('25 kW: picking Row 2 = 8 kW pins both Row 1 (10) & Row 2 (8) and solves Row 3 to 7 kW', await page.evaluate(() => {
      const plan = Engineering.inverterBankPlan(Render.readState());
      const rows = JSON.parse(document.getElementById('inverterBank').value || '[]');
      const kws = rows.map((r) => EquipmentStore.resolveBankUnit(r).row.kw);
      return plan.ok && plan.totalKw === 25 &&
        !!rows[0].pinned && !!rows[1].pinned && !rows[2].pinned &&
        kws[0] === 10 && kws[1] === 8 && kws[2] === 7;
    }));
    await page.click('.inverter-bank-row .bank-row-unpin');
    check('Unpin button releases Row 1 pin and keeps Auto bank balanced at 25 kW', await page.evaluate(() => {
      const plan = Engineering.inverterBankPlan(Render.readState());
      const rows = JSON.parse(document.getElementById('inverterBank').value || '[]');
      return plan.ok && plan.totalKw === 25 && !rows[0].pinned;
    }));

    // Custom... make & model in bank rows + kW shorthand (10kw) + live non-focus-stealing typing
    await page.evaluate(() => {
      StateStore.applyForm({
        capacity: '25',
        inverterMixed: true,
        inverterBankMode: 'auto',
        inverterBank: JSON.stringify([
          { make: 'Sungrow', model: 'SG15RT', qty: 1 },
          { make: 'Sungrow', model: 'SG10RT', qty: 1 },
        ]),
      });
      Render.renderAll();
    });
    await page.evaluate(() => {
      const model0 = document.querySelector('#inverterBankEditor .inverter-bank-model');
      model0._qsTrigger.click();
      model0.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    });
    await page.waitForSelector('.qs-dd-menu .qs-dd-item.is-custom-opt');
    await page.click('.qs-dd-menu .qs-dd-item.is-custom-opt');
    await page.waitForSelector('.inverter-bank-row .inverter-bank-model-custom');
    const focusAfterCustomPick = await page.evaluate(() =>
      document.activeElement && document.activeElement.classList.contains('inverter-bank-model-custom')
    );
    await page.keyboard.type('10kw');
    const afterTypingCustomKw = await page.evaluate(() => {
      const row0 = document.querySelectorAll('#inverterBankEditor .inverter-bank-row')[0];
      const chip = row0.querySelector('.bank-custom-chip')?.textContent || '';
      const kwVal = row0.querySelector('.inverter-bank-kw')?.value || '';
      const trigText = row0.querySelector('.inverter-bank-model')?._qsTrigger?.querySelector('.qs-dd-label')?.textContent || '';
      const plan = Engineering.inverterBankPlan(Render.readState());
      const rows = JSON.parse(document.getElementById('inverterBank').value || '[]');
      return {
        stillFocused: document.activeElement && document.activeElement.classList.contains('inverter-bank-model-custom'),
        chip,
        kwVal,
        trigText,
        applyLabel: row0.querySelector('.bank-row-apply')?.textContent || '',
        applyHidden: row0.querySelector('.bank-row-apply')?.hidden,
        totalKw: plan.totalKw,
        companionModel: rows[1] && rows[1].model,
        status: document.getElementById('inverterBankWarning').dataset.status,
      };
    });
    check('Custom... in bank model keeps focus while typing 10kw, surfaces SG10RT · 10 kW in top dropdown, and auto-balances companion to 15 kW',
      focusAfterCustomPick &&
      afterTypingCustomKw.stillFocused &&
      afterTypingCustomKw.chip.includes('SG10RT') &&
      afterTypingCustomKw.kwVal === '10' &&
      afterTypingCustomKw.trigText === 'SG10RT · 10 kW' &&
      afterTypingCustomKw.applyHidden === false &&
      afterTypingCustomKw.applyLabel === 'Use SG10RT' &&
      afterTypingCustomKw.totalKw === 25 &&
      afterTypingCustomKw.companionModel === 'SG15RT' &&
      afterTypingCustomKw.status === 'ok'
    );

    // Pressing Enter promotes the matched Excel model and closes the custom panel
    await page.keyboard.press('Enter');
    const afterPromoteEnter = await page.evaluate(() => {
      const row0 = document.querySelectorAll('#inverterBankEditor .inverter-bank-row')[0];
      const rows = JSON.parse(document.getElementById('inverterBank').value || '[]');
      return {
        customPanelCount: row0.querySelectorAll('.bank-custom-panel').length,
        hasCustomClass: row0.classList.contains('has-custom'),
        trigText: row0.querySelector('.inverter-bank-model')?._qsTrigger?.querySelector('.qs-dd-label')?.textContent || '',
        model: rows[0] && rows[0].model,
        customFlag: !!(rows[0] && rows[0].custom),
      };
    });
    check('Enter on Excel-matched custom kW promotes straight to SG10RT and closes custom panel',
      afterPromoteEnter.customPanelCount === 0 &&
      !afterPromoteEnter.hasCustomClass &&
      afterPromoteEnter.trigText === 'SG10RT · 10 kW' &&
      afterPromoteEnter.model === 'SG10RT' &&
      afterPromoteEnter.customFlag === false
    );

    // Manual mode: (a) typing 5kw + selecting another catalogue model closes custom panel cleanly;
    // (b) typing 10 in the right kW box matches SG10RT directly; (c) 11kw stays Custom: 11kw
    await page.evaluate(() => {
      StateStore.applyForm({
        capacity: '115',
        inverterMixed: true,
        inverterBankMode: 'manual',
        inverterBank: JSON.stringify([
          { make: 'Sungrow', model: 'SG5.0RT', qty: 1 },
        ]),
      });
      Render.renderAll();
    });
    await page.evaluate(() => {
      const model0 = document.querySelector('#inverterBankEditor .inverter-bank-model');
      model0._qsTrigger.click();
      model0.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    });
    await page.waitForSelector('.qs-dd-menu .qs-dd-item.is-custom-opt');
    await page.click('.qs-dd-menu .qs-dd-item.is-custom-opt');
    await page.waitForSelector('.inverter-bank-row .inverter-bank-model-custom');
    await page.keyboard.type('5kw');
    const manual5kwMatch = await page.evaluate(() => {
      const row0 = document.querySelectorAll('#inverterBankEditor .inverter-bank-row')[0];
      return {
        trigText: row0.querySelector('.inverter-bank-model')?._qsTrigger?.querySelector('.qs-dd-label')?.textContent || '',
        kwPlaceholder: row0.querySelector('.inverter-bank-kw')?.placeholder || '',
      };
    });
    await page.evaluate(() => {
      const model0 = document.querySelector('#inverterBankEditor .inverter-bank-model');
      model0._qsTrigger.click();
      model0.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    });
    await page.waitForSelector('.qs-dd-menu .qs-dd-item');
    await page.evaluate(() => {
      const item = [...document.querySelectorAll('.qs-dd-menu .qs-dd-item')].find((b) => (b.textContent || '').includes('SG110CX'));
      if (item) item.click();
    });
    const afterSelectOtherInManual = await page.evaluate(() => {
      const row0 = document.querySelectorAll('#inverterBankEditor .inverter-bank-row')[0];
      const rows = JSON.parse(document.getElementById('inverterBank').value || '[]');
      return {
        customPanels: document.querySelectorAll('#inverterBankEditor .bank-custom-panel').length,
        hasCustomClass: row0.classList.contains('has-custom'),
        trigText: row0.querySelector('.inverter-bank-model')?._qsTrigger?.querySelector('.qs-dd-label')?.textContent || '',
        model: rows[0] && rows[0].model,
        customFlag: !!(rows[0] && rows[0].custom),
        kwField: rows[0] && rows[0].kw,
      };
    });
    // Also test typing into kW input directly + non-catalogue 11kw staying Custom: 11kw
    await page.evaluate(() => {
      const model0 = document.querySelector('#inverterBankEditor .inverter-bank-model');
      model0._qsTrigger.click();
      model0.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    });
    await page.waitForSelector('.qs-dd-menu .qs-dd-item.is-custom-opt');
    await page.click('.qs-dd-menu .qs-dd-item.is-custom-opt');
    await page.waitForSelector('.inverter-bank-row .inverter-bank-kw');
    await page.focus('.inverter-bank-row .inverter-bank-kw');
    await page.keyboard.type('10');
    const afterKwBoxOnly = await page.evaluate(() => {
      const row0 = document.querySelectorAll('#inverterBankEditor .inverter-bank-row')[0];
      return {
        trigText: row0.querySelector('.inverter-bank-model')?._qsTrigger?.querySelector('.qs-dd-label')?.textContent || '',
        chip: row0.querySelector('.bank-custom-chip')?.textContent || '',
        applyLabel: row0.querySelector('.bank-row-apply')?.textContent || '',
      };
    });
    await page.evaluate(() => {
      const inp = document.querySelector('.inverter-bank-row .inverter-bank-model-custom');
      const kwInp = document.querySelector('.inverter-bank-row .inverter-bank-kw');
      if (kwInp) kwInp.value = '';
      if (inp) {
        inp.focus();
        inp.value = '11kw';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    const afterCustom11kw = await page.evaluate(() => {
      const row0 = document.querySelectorAll('#inverterBankEditor .inverter-bank-row')[0];
      return {
        trigText: row0.querySelector('.inverter-bank-model')?._qsTrigger?.querySelector('.qs-dd-label')?.textContent || '',
        applyHidden: row0.querySelector('.bank-row-apply')?.hidden,
        panelOpen: row0.querySelectorAll('.bank-custom-panel').length === 1,
      };
    });
    check('Manual Custom... fixes: 5kw matches SG5.0RT, re-selecting catalogue SG110CX cancels/closes panel, kW-only 10 matches SG10RT, 11kw stays Custom: 11kw',
      manual5kwMatch.trigText === 'SG5.0RT · 5 kW' &&
      manual5kwMatch.kwPlaceholder === '0' &&
      afterSelectOtherInManual.customPanels === 0 &&
      !afterSelectOtherInManual.hasCustomClass &&
      afterSelectOtherInManual.trigText === 'SG110CX · 110 kW' &&
      afterSelectOtherInManual.model === 'SG110CX' &&
      !afterSelectOtherInManual.customFlag &&
      afterSelectOtherInManual.kwField == null &&
      afterKwBoxOnly.trigText === 'SG10RT · 10 kW' &&
      afterKwBoxOnly.chip.includes('SG10RT') &&
      afterKwBoxOnly.applyLabel === 'Use SG10RT' &&
      afterCustom11kw.trigText === 'Custom: 11kw' &&
      afterCustom11kw.applyHidden === true &&
      afterCustom11kw.panelOpen
    );

    // Switching Make back from Custom... to a catalogue make in Manual mode also cancels/closes custom panel,
    // and leaving focus after typing 10kw promotes to SG10RT cleanly
    await page.evaluate(() => {
      const make0 = document.querySelector('#inverterBankEditor .inverter-bank-make');
      make0._qsTrigger.click();
      make0.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    });
    await page.waitForSelector('.qs-dd-menu .qs-dd-item.is-custom-opt');
    await page.click('.qs-dd-menu .qs-dd-item.is-custom-opt');
    await page.waitForSelector('.inverter-bank-row .inverter-bank-make-custom');
    await page.evaluate(() => {
      const make0 = document.querySelector('#inverterBankEditor .inverter-bank-make');
      make0._qsTrigger.click();
      make0.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    });
    await page.waitForSelector('.qs-dd-menu .qs-dd-item');
    await page.evaluate(() => {
      const item = [...document.querySelectorAll('.qs-dd-menu .qs-dd-item')].find((b) => (b.textContent || '').includes('Sungrow'));
      if (item) item.click();
    });
    const afterMakeSwitch = await page.evaluate(() => ({
      customPanels: document.querySelectorAll('#inverterBankEditor .bank-custom-panel').length,
      make: JSON.parse(document.getElementById('inverterBank').value || '[]')[0]?.make || '',
    }));
    await page.evaluate(() => {
      const model0 = document.querySelector('#inverterBankEditor .inverter-bank-model');
      model0._qsTrigger.click();
      model0.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    });
    await page.waitForSelector('.qs-dd-menu .qs-dd-item.is-custom-opt');
    await page.click('.qs-dd-menu .qs-dd-item.is-custom-opt');
    await page.waitForSelector('.inverter-bank-row .inverter-bank-model-custom');
    await page.keyboard.type('10kw');
    await page.click('#inverterBankModeManual');
    await new Promise((r) => setTimeout(r, 80));
    const afterBlurPromote = await page.evaluate(() => ({
      customPanels: document.querySelectorAll('#inverterBankEditor .bank-custom-panel').length,
      row0: JSON.parse(document.getElementById('inverterBank').value || '[]')[0] || null,
    }));
    check('Switching Make closes custom panel in Manual mode & blurring 10kw promotes to SG10RT',
      afterMakeSwitch.customPanels === 0 &&
      afterMakeSwitch.make === 'Sungrow' &&
      afterBlurPromote.customPanels === 0 &&
      afterBlurPromote.row0 &&
      afterBlurPromote.row0.model === 'SG10RT' &&
      !afterBlurPromote.row0.custom
    );

    // Custom make + explicit custom kW + optional Specs rendering on Tech Spec & 360px mobile safety
    await page.evaluate(() => {
      StateStore.applyForm({
        capacity: '25',
        inverterMixed: true,
        inverterBankMode: 'manual',
        inverterBank: JSON.stringify([
          { make: 'Solis', model: 'S5-GR3P12.5K', kw: 12.5, phase: 3, mppt: 2, maxDcKw: 18, vmaxDc: 1100, mpptMin: 180, mpptMax: 1000, maxIscA: '40', efficiency: 98.4, custom: true, customMake: true, qty: 1 },
          { make: 'Sungrow', model: 'SG12RT', qty: 1 },
        ]),
      });
      Render.renderAll();
    });
    await page.setViewport({ width: 360, height: 800, hasTouch: true, isMobile: true });
    const customRowDiag = await page.evaluate(() => {
      const plan = Engineering.inverterBankPlan(Render.readState());
      const tsText = document.getElementById('v_tsTable')?.textContent || '';
      const row0 = document.querySelectorAll('#inverterBankEditor .inverter-bank-row')[0];
      const makeInp = row0 && row0.querySelector('.inverter-bank-make-custom');
      const kwInp = row0 && row0.querySelector('.inverter-bank-kw');
      return {
        planOk: !!plan.ok,
        totalKw: plan.totalKw,
        hasCustom: !!plan.hasCustomUnits,
        tsHasSolis: tsText.includes('Solis'),
        tsHasModel: tsText.includes('S5-GR3P12.5K'),
        status: document.getElementById('inverterBankWarning').dataset.status,
        makeVal: makeInp && makeInp.value,
        kwVal: kwInp && kwInp.value,
        noOverflow: document.documentElement.scrollWidth <= window.innerWidth,
        scrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
      };
    });
    if (!customRowDiag.planOk || customRowDiag.totalKw !== 24.5 || !customRowDiag.hasCustom ||
        !customRowDiag.tsHasSolis || !customRowDiag.tsHasModel || customRowDiag.status !== 'ok' ||
        customRowDiag.makeVal !== 'Solis' || customRowDiag.kwVal !== '12.5' || !customRowDiag.noOverflow) {
      console.error('customRowDiag:', customRowDiag);
    }
    check('Custom make/model + Specs row renders cleanly in Tech Spec, passes engineering, and fits 360px viewport',
      customRowDiag.planOk && customRowDiag.totalKw === 24.5 && customRowDiag.hasCustom &&
      customRowDiag.tsHasSolis && customRowDiag.tsHasModel &&
      customRowDiag.status === 'ok' &&
      customRowDiag.makeVal === 'Solis' && customRowDiag.kwVal === '12.5' &&
      customRowDiag.noOverflow
    );

    // Healthy-unit-preserving smart Fix when one unit is unknown/broken
    await page.setViewport({ width: 1440, height: 900 });
    await page.evaluate(() => {
      StateStore.applyForm({
        capacity: '25',
        inverterMixed: true,
        inverterBankMode: 'manual',
        inverterBank: JSON.stringify([
          { make: 'Sungrow', model: 'SG10RT', qty: 1 },
          { make: 'Sungrow', model: 'SG999RT', qty: 1 },
        ]),
      });
      Render.renderAll();
    });
    await page.click('#inverterBankFix');
    await page.waitForFunction(() => document.getElementById('inverterBankWarning').dataset.status === 'ok');
    check('Fix this preserves healthy Row 1 (SG10RT) and repairs broken Row 2 (SG999RT -> SG15RT)', await page.evaluate(() => {
      const plan = Engineering.inverterBankPlan(Render.readState());
      const rows = JSON.parse(document.getElementById('inverterBank').value || '[]');
      return plan.ok && plan.totalKw === 25 &&
        rows[0].model === 'SG10RT' && rows[1].model === 'SG15RT';
    }));

    // Fix this still appears on oversized 35 kW / 25 kW bank even when Manual optimizer (S440 / P850) mismatches
    for (const optModel of ['S440', 'P850']) {
      await page.evaluate((m) => {
        StateStore.applyForm(StateStore.DEFAULTS);
        document.querySelector('[data-section="moduleMake"]').open = true;
        StateStore.applyForm({
          capacity: '25',
          optimizerSystem: 'manual',
          optimizerModel: m,
          inverterMixed: true,
          inverterBankMode: 'manual',
          inverterBank: JSON.stringify([
            { make: 'Sungrow', model: 'SG20RT', qty: 1 },
            { make: 'Sungrow', model: 'SG15RT', qty: 1 },
          ]),
        });
        Render.renderAll();
      }, optModel);
      const fixDiag = await page.evaluate(() => {
        const warn = document.getElementById('inverterBankWarning');
        const btn = document.getElementById('inverterBankFix');
        const fixHint = warn.querySelector('.bank-status-fix')?.textContent || '';
        const t0 = performance.now();
        const f = EquipmentStore.bankSmartFix();
        const ms = performance.now() - t0;
        return {
          status: warn.dataset.status,
          msg: warn.querySelector('.bank-status-msg')?.textContent || '',
          hasBtn: !!btn,
          fixHint,
          summary: f?.summary || '',
          ms,
        };
      });
      check(`25 kW oversized 35 kW bank shows Verified fix + Fix this under manual ${optModel} optimizer`,
        fixDiag.status === 'warn' &&
        fixDiag.msg.includes('Oversized bank: 35 kW inverter for 25 kW system') &&
        fixDiag.hasBtn &&
        fixDiag.fixHint.includes('Verified fix: SG15RT + SG10RT (25 kW') &&
        fixDiag.fixHint.includes('also update optimizer ' + optModel)
      );
      if (optModel === 'S440') {
        check('Manual S440 fast-path keeps bankSmartFix responsive (< 50 ms)', fixDiag.ms < 50);
      }
      await page.click('#inverterBankFix');
      await page.waitForFunction(() => document.getElementById('inverterBankWarning').dataset.status === 'ok');
      check(`Clicking Fix this resolves 35 kW bank to 25 kW (SG15RT + SG10RT) under manual ${optModel}`, await page.evaluate(() => {
        const plan = Engineering.inverterBankPlan(Render.readState());
        return document.getElementById('inverterBankMode').value === 'auto' &&
          plan.ok && plan.totalKw === 25 &&
          document.getElementById('inverterBankWarning').dataset.status === 'ok' &&
          !document.getElementById('inverterBankFix');
      }));
    }

    // Manual 25 kW (10 + 10 + 5 kW): Fix this preserves exact unit wattages (10 + 10 + 5), unit count (3),
    // and Manual mode when repairing wrong/incompatible model choices
    for (const scenario of [
      {
        label: 'wrong 1-phase 5 kW model (SG5.0RS -> SG5.0RT)',
        rows: [
          { make: 'Sungrow', model: 'SG10RT', qty: 1 },
          { make: 'Sungrow', model: 'SG10RT', qty: 1 },
          { make: 'Sungrow', model: 'SG5.0RS', qty: 1 },
        ],
      },
      {
        label: 'wrong 3-phase 10 kW model failing MPPT floor (SE10K -> SG10RT)',
        rows: [
          { make: 'Sungrow', model: 'SG10RT', qty: 1 },
          { make: 'SolarEdge', model: 'SE10K', qty: 1 },
          { make: 'Sungrow', model: 'SG5.0RT', qty: 1 },
        ],
      },
      {
        label: 'two wrong models across 10 + 10 + 5 kW (SE10K + Primo 5.0-1)',
        rows: [
          { make: 'Sungrow', model: 'SG10RT', qty: 1 },
          { make: 'SolarEdge', model: 'SE10K', qty: 1 },
          { make: 'Fronius', model: 'Primo 5.0-1', qty: 1 },
        ],
      },
    ]) {
      await page.evaluate((rws) => {
        StateStore.applyForm(StateStore.DEFAULTS);
        StateStore.applyForm({
          capacity: '25',
          inverterMixed: true,
          inverterBankMode: 'manual',
          inverterBank: JSON.stringify(rws),
        });
        Render.renderAll();
      }, scenario.rows);
      const before = await page.evaluate(() => ({
        status: document.getElementById('inverterBankWarning').dataset.status,
        hint: document.getElementById('inverterBankWarning').querySelector('.bank-status-fix')?.textContent || '',
        hasBtn: !!document.getElementById('inverterBankFix'),
      }));
      await page.click('#inverterBankFix');
      await page.waitForFunction(() => document.getElementById('inverterBankWarning').dataset.status === 'ok');
      const after = await page.evaluate(() => {
        const rows = JSON.parse(document.getElementById('inverterBank').value || '[]');
        const kws = rows.map((r) => EquipmentStore.resolveBankUnit(r).row?.kw || 0);
        const plan = Engineering.inverterBankPlan(Render.readState());
        return {
          mode: document.getElementById('inverterBankMode').value,
          count: rows.length,
          kws,
          models: rows.map((r) => r.model),
          totalKw: plan.totalKw,
          status: document.getElementById('inverterBankWarning').dataset.status,
        };
      });
      check(`Manual 10+10+5 Fix this keeps [10,10,5] kW & Manual mode for ${scenario.label}`,
        (before.status === 'error' || before.status === 'warn') &&
        before.hasBtn &&
        before.hint.includes('keeps your unit wattages') &&
        after.mode === 'manual' &&
        after.count === 3 &&
        after.kws[0] === 10 && after.kws[1] === 10 && after.kws[2] === 5 &&
        after.totalKw === 25 &&
        after.status === 'ok'
      );
    }

    // Catalogue integrity, strictMinNum maxIscA, duplicate-model rating-bin disambiguation,
    // mixed-bank inverterCount normalization, and mixed-bank Saved Options parity
    const auditChecks = await page.evaluate(() => {
      const cat = window.CATALOGUE_DATA;
      const modKeys = new Set(cat.modules.map((m) => m.make + '|' + m.model));
      const renew = cat.modules.filter((m) => m.make === 'RenewSys');
      const avaada = cat.modules.filter((m) => m.make === 'Avaada Electro');
      const ctrl = cat.cables.find((c) => c.category === 'Control');
      const catOk = cat.modules.length === 248 &&
        modKeys.size === 248 &&
        renew.length === 34 &&
        renew.some((m) => m.model === 'DESERV Extreme 144X 565') &&
        avaada.length === 42 &&
        avaada.some((m) => m.model === 'AVN72M10G 585') &&
        ctrl && ctrl.size === 2.5 && ctrl.core === '2C' && ctrl.material === 'Cu' && ctrl.ampacity === null;

      // strictMinNum on split MPPT Isc ("41.25 / 22" -> "22")
      StateStore.applyForm(StateStore.DEFAULTS);
      StateStore.applyForm({ inverterMake: 'Fronius', inverterModel: 'Primo GEN24 3.0' });
      const invSel = document.getElementById('inverterModel');
      invSel.dispatchEvent(new Event('change', { bubbles: true }));
      const strictIscOk = document.getElementById('inverterMaxCurrentA').value === '22';

      // Mixed-bank inverterCount='1' in readState even when engString.ok is false
      StateStore.applyForm({
        capacity: '25',
        inverterCount: '2',
        inverterMixed: true,
        inverterBankMode: 'manual',
        inverterBank: JSON.stringify([
          { make: 'Sungrow', model: 'SG10RT', qty: 2 },
          { make: 'Sungrow', model: 'SG5.0RT', qty: 1 },
        ]),
        moduleVoc: '',
      });
      const rs = Render.readState();
      const fin = Finance.compute(rs);
      const bankCountOk = rs.inverterKw === '25' && rs.inverterCount === '1' && fin.inverterKw === 25;

      // Saved Options preserve inverterMixed / inverterBank independently
      StateStore.applyForm(StateStore.DEFAULTS);
      window.__qsOptions = [];
      document.getElementById('optName').value = 'Single 10';
      StateStore.applyForm({ capacity: '10', inverterMake: 'Sungrow', inverterModel: 'SG10RT', inverterKw: '10', inverterMixed: false });
      document.getElementById('optSave').click();
      document.getElementById('optName').value = 'Bank 25';
      StateStore.applyForm({
        capacity: '25',
        inverterMixed: true,
        inverterBankMode: 'manual',
        inverterBank: JSON.stringify([
          { make: 'Sungrow', model: 'SG10RT', qty: 2 },
          { make: 'Sungrow', model: 'SG5.0RT', qty: 1 },
        ]),
      });
      document.getElementById('optSave').click();
      Render.renderAll();
      const applyBtns = [...document.querySelectorAll('#optList button[data-act="apply"]')];
      applyBtns[0].click();
      const opt0Fin = Finance.compute(Render.readState());
      const opt0Mixed = document.getElementById('inverterMixed').checked;
      applyBtns[1].click();
      const opt1Fin = Finance.compute(Render.readState());
      const opt1Mixed = document.getElementById('inverterMixed').checked;
      const optOk = window.__qsOptions.length === 2 &&
        window.__qsOptions[0].fields.inverterMixed === false &&
        window.__qsOptions[1].fields.inverterMixed === true &&
        !opt0Mixed && opt0Fin.inverterKw === 10 &&
        opt1Mixed && opt1Fin.inverterKw === 25 &&
        document.querySelectorAll('#v_opTable tbody tr').length === 10;

      // Duplicate model names in an imported cloud catalogue disambiguate by rating
      EquipmentStore.importCloud({
        modules: cat.modules.concat([
          { make: 'DupMake', series: 'X', model: 'DUP-MOD', wp: 565, voc: 50.1, vmp: 42.1, isc: 14.1, imp: 13.42, lengthMm: 2278, widthMm: 1134, tempCoefVoc: -0.25 },
          { make: 'DupMake', series: 'X', model: 'DUP-MOD', wp: 600, voc: 52.8, vmp: 44.6, isc: 14.4, imp: 13.45, lengthMm: 2278, widthMm: 1134, tempCoefVoc: -0.25 }
        ]),
        inverters: cat.inverters,
        cables: cat.cables,
        optimizers: cat.optimizers,
      });
      StateStore.applyForm({ moduleMake: 'DupMake', moduleModel: 'DUP-MOD', moduleWattage: '600' });
      const modSel = document.getElementById('moduleModel');
      const dupInitOk = modSel.selectedIndex >= 0 &&
        modSel.options[modSel.selectedIndex].textContent.includes('600 Wp') &&
        EquipmentStore.datasheetRow('modules', 'DupMake', 'DUP-MOD', 600)?.wp === 600;
      const opt565 = [...modSel.options].find((o) => o.textContent.includes('565 Wp'));
      if (opt565) { opt565.selected = true; modSel.dispatchEvent(new Event('change', { bubbles: true })); }
      const dupPickOk = document.getElementById('moduleWattage').value === '565' && document.getElementById('moduleVoc').value === '50.1';
      EquipmentStore.importCloud({ modules: cat.modules, inverters: cat.inverters, cables: cat.cables, optimizers: cat.optimizers });
      localStorage.removeItem(EquipmentStore.CLOUD_KEY);

      return { catOk, strictIscOk, bankCountOk, optOk, dupInitOk, dupPickOk };
    });
    check('built-in catalogue clean (248 modules, 0 collisions, unshifted Control cables)', auditChecks.catOk);
    check('Fronius split maxIscA uses strictMinNum (22 A, not 41.25 A)', auditChecks.strictIscOk);
    check('mixed-bank readState resets inverterCount=1 even when engString.ok is false', auditChecks.bankCountOk);
    check('saved options preserve single vs mixed-bank inverter ratings independently', auditChecks.optOk);
    check('duplicate model names across rating bins resolve exact option row by wattage', auditChecks.dupInitOk && auditChecks.dupPickOk);

    // Custom bank row layout metrics (no input padding/height clipping) and SolarEdge SE25K + Auto P605 bank status
    await page.evaluate(() => {
      StateStore.applyForm(StateStore.DEFAULTS);
      StateStore.applyForm({
        capacity: '25',
        inverterMixed: true,
        inverterBankMode: 'manual',
        inverterBank: JSON.stringify([{ make: 'SolarEdge', model: 'SE-CUSTOM-25', custom: true, kw: 25, qty: 1 }]),
        optimizerSystem: 'auto',
      });
      Render.renderAll();
    });
    const customUiMetrics = await page.evaluate(() => {
      const wrap = document.querySelector('#inverterBankEditor .bank-custom-kw-wrap');
      const kwInp = document.querySelector('#inverterBankEditor .inverter-bank-kw');
      const modInp = document.querySelector('#inverterBankEditor .inverter-bank-model-custom');
      const qtyInp = document.querySelector('#inverterBankEditor .inverter-bank-qty');
      const phBtn = document.querySelector('#inverterBankEditor .inverter-bank-phase');
      const kwCs = kwInp ? getComputedStyle(kwInp) : null;
      const modCs = modInp ? getComputedStyle(modInp) : null;
      const qtyCs = qtyInp ? getComputedStyle(qtyInp) : null;
      const phCs = phBtn ? getComputedStyle(phBtn) : null;
      const wrapRect = wrap ? wrap.getBoundingClientRect() : null;
      const fixText = document.getElementById('inverterBankWarning')?.querySelector('.bank-status-fix')?.textContent || '';
      return {
        wrapWidth: wrapRect ? wrapRect.width : 0,
        kwPadL: kwCs ? parseFloat(kwCs.paddingLeft) : -1,
        kwPadR: kwCs ? parseFloat(kwCs.paddingRight) : -1,
        modHeight: modCs ? parseFloat(modCs.height) : -1,
        phHeight: phCs ? parseFloat(phCs.height) : -1,
        qtyPadL: qtyCs ? parseFloat(qtyCs.paddingLeft) : -1,
        fixText,
      };
    });
    check('custom bank kW wrapper keeps zero inner padding, >=72px width, and aligned 32px row controls',
      customUiMetrics.wrapWidth >= 72 &&
      customUiMetrics.kwPadL === 0 &&
      customUiMetrics.kwPadR === 0 &&
      Math.abs(customUiMetrics.modHeight - customUiMetrics.phHeight) <= 1 &&
      customUiMetrics.qtyPadL === 0
    );
    check('SolarEdge 25 kW custom Fix this recommends SE25K when optimizerSystem=auto',
      customUiMetrics.fixText.includes('SE25K')
    );
    await page.click('#inverterBankFix');
    await page.waitForFunction(() => document.getElementById('inverterBankWarning').dataset.status === 'ok');
    const se25Status = await page.evaluate(() => ({
      rows: JSON.parse(document.getElementById('inverterBank').value || '[]'),
      status: document.getElementById('inverterBankWarning').dataset.status,
      iscTile: [...document.querySelectorAll('#inverterBankSummary .bank-limit-tile')].find((t) =>
        t.querySelector('.bank-limit-k')?.textContent === 'ISC LIMIT'
      )?.querySelector('.bank-limit-v')?.textContent || '',
    }));
    check('SolarEdge SE25K + P605 passes mixed bank with 15 A / MPPT limit and zero blocking error',
      se25Status.rows[0]?.model === 'SE25K' &&
      se25Status.status === 'ok' &&
      se25Status.iscTile === '15 A / MPPT'
    );

    const sSeriesCheck = await page.evaluate(() => {
      StateStore.applyForm(StateStore.DEFAULTS);
      StateStore.applyForm({
        capacity: '33',
        inverterMixed: true,
        inverterBankMode: 'manual',
        inverterBank: JSON.stringify([{ make: 'SolarEdge', model: 'SE33.3K', qty: 1 }]),
        optimizerSystem: 'manual',
        optimizerModel: 'S1200',
      });
      Render.renderAll();
      const opts = [...document.getElementById('optimizerModel').options].map((o) => o.value);
      return {
        hasS1000: opts.includes('S1000'),
        hasS1200: opts.includes('S1200'),
        status: document.getElementById('inverterBankWarning')?.dataset.status,
        iscTile: [...document.querySelectorAll('#inverterBankSummary .bank-limit-tile')].find((t) =>
          t.querySelector('.bank-limit-k')?.textContent === 'ISC LIMIT'
        )?.querySelector('.bank-limit-v')?.textContent || '',
      };
    });
    check('SolarEdge S1000 & S1200 appear in optimizer selector and SE33.3K + S1200 passes mixed bank (20 A / MPPT)',
      sSeriesCheck.hasS1000 &&
      sSeriesCheck.hasS1200 &&
      sSeriesCheck.status === 'ok' &&
      sSeriesCheck.iscTile === '20 A / MPPT'
    );

    check('no runtime page errors during dropdown and bank suite', errors.length === 0);
    console.log(`\n${passed} passed, 0 failed`);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
