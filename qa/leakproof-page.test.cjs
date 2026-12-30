/* The Leak-Proof Solar Roof page (#pageSystemLeakproof), lower half.

   Until 2026-12-13 the lower half was two specification boxes that repeated the rest of the
   proposal (module and inverter, "Price to be confirmed", "Survey-confirmed area") and a note
   that repeated the top of the same page. It is now three facts, the comparison with an ordinary
   elevated structure, and one scope block, with four marks above the footer like the other pages.
   docs/leakproof-page.md gives the reasons and the source of every figure.

   This file holds that:
     - the old boxes are gone and nothing from the solar specification is repeated;
     - the rain figure multiplies out from the area printed under it, typed or worked out;
     - the cooling fact prints what the cited study measured (by day), not its modelled percentage,
       and every fact stays within two lines so the usual page keeps its open layout;
     - a price is said once, and only when there is one; no warranty period or guarantee is invented;
     - what the preparer typed about the site shows, and an empty box prints nothing;
     - the page fits its A4 sheet with short and with very long input, and the four marks never
       sit on the text: they show when there is room and are left out when there is not;
     - a copy of the page (PDF export, Power Proposal) looks like the page on screen, and is fitted
       by its own rule even when the page on screen was not;
     - a newly chosen leak-proof roof starts as "included in the solar price", saved proposals
       keep what they say, and switching away from an untouched roof asks nothing;
     - the Terms page no longer contradicts an included roof;
     - Document Studio locks the values and offers the wording, and the comparison keeps the
       block path that saved proposals may have hidden.

   Needs a server that serves the repository (the CI job uses the local server):
     QA_BASE=http://127.0.0.1:8787 node qa/leakproof-page.test.cjs */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
let pass = 0, fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.error('  ✗ FAIL:', name, '→', e.message); }
};

const BASE_FORM = { custName: 'Amar Paradigm', custAddress: 'Baner, Pune', propRef: 'KTM/2026/Solar/084', propDate: '2026-12-13', customerType: 'commercial', systemEnabled: true, systemTemplate: 'weatherproof' };
const LONG_DRAIN = 'Two 110 mm downpipes on the north parapet run to the existing stormwater chamber near the lift room; a third outlet on the east side discharges to the society recharge pit through a first-flush diverter. Route and pipe sizes will be fixed during the survey with the society committee members.';
const LONG_NOTE = 'LED strip lights and two ceiling fan points below the roof are part of this offer. The society has asked for a perforated side screen on the west edge and for the existing water tank platform to stay accessible; both are shown in the layout drawing. Painting of the existing parapet and the lift room is not part of this offer, and the access ladder to the terrace is to be kept free during the work at all times please.';
const CASES = {
  included: { ...BASE_FORM, systemPriceMode: 'included' },
  unpriced: { ...BASE_FORM },
  priced: { ...BASE_FORM, systemPrice: '250000' },
  filled: { ...BASE_FORM, systemPrice: '250000', systemAreaM2: '120', systemHeightM: '3', systemWarranty: '5 years on structure and sealing', systemAdditions: 'LED strip lights below the roof are part of this offer.' },
  longest: { ...BASE_FORM, custName: 'Shree Siddhivinayak Co-operative Housing Society Limited', customerType: 'rwa', capacity: '118', systemPrice: '1250000', systemAreaM2: '1240.5', systemHeightM: '3.25', systemDrainage: LONG_DRAIN, systemWarranty: "5 years on structure and sealing workmanship; module and inverter warranties as per the manufacturers' terms", systemAdditions: LONG_NOTE },
  rainwater: { ...BASE_FORM, customerType: 'residential', systemPriceMode: 'included', systemWaterEnabled: true, systemWaterRoute: 'storage' },
  small: { ...BASE_FORM, customerType: 'residential', capacity: '1' }
};

/* The same script and stylesheet tags on every page that draws the proposal, or one of them
   shows the new page with old rules from the browser cache. */
check('quotation, share and portal load the same versions of the four files this page needs', () => {
  const tag = (file, name) => (read(file).match(new RegExp(name.replace('.', '\\.') + '\\?v=([\\w.-]+)')) || [])[1];
  for (const name of ['document-studio.js', 'proposal-values.js', 'proposal-marks.js', 'bess.css']) {
    const tags = ['quotation.html', 'share.html', 'portal.html'].map(file => tag(file, name));
    assert.ok(tags[0], name + ' is loaded with a version tag');
    assert.deepEqual(tags, [tags[0], tags[0], tags[0]], name + ' tags: ' + tags.join(', '));
  }
  assert.equal(tag('power-preview.html', 'bess.css'), tag('quotation.html', 'bess.css'), 'power-preview.html bess.css tag');
});

(async () => {
  setTimeout(() => { console.error('leakproof-page: no result after 10 minutes'); process.exit(1); }, 600000).unref();
  const { default: bundle } = await import('@sparticuz/chromium');
  const browser = await chromium.launch({ executablePath: await bundle.executablePath(), args: bundle.args.filter(a => a !== '--single-process'), headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
    const page = await context.newPage();
    const errors = [];
    let dialogs = 0;
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => { dialogs++; dialog.accept(); });
    const base = process.env.QA_BASE || 'http://127.0.0.1:8080';
    await page.goto(base + '/quotation.html');
    await page.waitForFunction(() => !!window.Render?.lastState && !!window.DocumentStudio && !!window.ProposalValueFooters && !!window.Exporter && !!window.jspdf);
    await page.evaluate(() => document.fonts.ready);

    const show = form => page.evaluate(async form => {
      StateStore.applyForm({ ...StateStore.DEFAULTS, ...form });
      Render.renderAll();
      await document.fonts.ready;
      await Promise.all([...document.getElementById('pageSystemLeakproof').querySelectorAll('img')].map(img => img.decode().catch(() => {})));
      Render.renderAll();
    }, form);

    /* Everything a check needs to know about the page, in page pixels (the preview is scaled). */
    const measure = () => page.evaluate(() => {
      const el = document.getElementById('pageSystemLeakproof'), body = el.querySelector('.pg-body');
      const rect = el.getBoundingClientRect(), scale = rect.width / el.offsetWidth;
      const px = v => Math.round((v - rect.top) / scale * 10) / 10;
      const text = n => (n ? n.textContent.replace(/\s+/g, ' ').trim() : '');
      const shown = n => !!n && n.getClientRects().length > 0;
      const kids = [...body.children].filter(shown);
      const row = el.querySelector(':scope > .proposal-value-footer');
      const lines = n => { const range = document.createRange(); range.selectNodeContents(n); return new Set([...range.getClientRects()].map(r => Math.round(r.top))).size; };
      const facts = [...body.querySelectorAll('.lp-fact')].map(f => ({ figure: text(f.querySelector('.lp-fact-copy > b')), line: text(f.querySelector('.lp-fact-copy > p')), basis: text(f.querySelector('.lp-fact-copy > small')),
        lines: [lines(f.querySelector('.lp-fact-copy > b')), lines(f.querySelector('.lp-fact-copy > p')), lines(f.querySelector('.lp-fact-copy > small'))] }));
      return {
        visible: Render.lastVisible.some(p => p.id === 'pageSystemLeakproof'),
        order: kids.map(n => n.tagName.toLowerCase() + '.' + n.className.split(' ')[0]),
        blocks: kids.map(n => [px(n.getBoundingClientRect().top), px(n.getBoundingClientRect().bottom)]),
        contentBottom: Math.max(...kids.map(n => px(n.getBoundingClientRect().bottom))),
        footTop: px(el.querySelector('footer').getBoundingClientRect().top),
        scroll: el.scrollHeight - el.clientHeight,
        fit: [...el.classList].filter(c => /^lp-fit-/.test(c)).join(' '),
        row: shown(row) && !row.hidden ? { top: px(row.getBoundingClientRect().top), bottom: px(row.getBoundingClientRect().bottom), labels: [...row.querySelectorAll('li')].map(text) } : null,
        firstSection: body.querySelector(':scope > section')?.className || '',
        old: body.querySelectorAll('.lp-specs-grid,.lp-hero-pills,.lp-compare-panel,.sp-note,.sp-row,.sp-panel').length,
        facts,
        compare: [...body.querySelectorAll('.lp-compare-row')].map(r => [...r.children].map(text)),
        price: text(body.querySelector('.lp-price')),
        included: [...body.querySelectorAll('.lp-scope-in li')].map(text),
        excluded: [...body.querySelectorAll('.lp-scope-out li')].map(text),
        site: [...body.querySelectorAll('.lp-scope-site > span')].map(text),
        note: text(body.querySelector('.lp-custom-add')),
        basis: text(body.querySelector('.lp-scope-basis')),
        all: text(body),
        state: { make: Render.lastState.moduleMake, inverter: Render.lastState.inverterMake, tilt: Number(Render.lastState.tiltDeg), area: Finance.compute(Render.lastState).arrayArea }
      };
    });
    const seen = {};
    for (const [name, form] of Object.entries(CASES)) { await show(form); seen[name] = await measure(); }

    /* ---- what the page says ---- */
    const def = seen.included;
    check('the page is in the proposal and the old specification boxes are gone', () => {
      assert.equal(def.visible, true);
      assert.equal(def.old, 0, 'elements of the old lower half');
    });
    check('blocks stand in this order: picture, three details, facts, comparison, scope', () => {
      assert.deepEqual(def.order.slice(4), ['div.lp-showcase-hero', 'div.sp-section-label', 'div.lp-card-grid', 'aside.lp-facts', 'section.lp-compare-band', 'section.lp-scope']);
    });
    check('the comparison is still the first <section> of the page (saved "hidden block" paths keep pointing at it)', () => {
      assert.equal(def.firstSection, 'lp-compare-band');
    });
    check('three facts, each a figure, one line and its basis', () => {
      assert.equal(def.facts.length, 3);
      for (const fact of def.facts) assert.ok(fact.figure && fact.line && fact.basis, JSON.stringify(fact));
      assert.equal(def.facts[1].figure, 'Up to 2.5 °C');
      assert.equal(def.facts[1].basis, 'UC San Diego study · Solar Energy journal, 2011');
      assert.equal(def.facts[2].figure, '2-in-1');
    });
    check('cooling fact: the measured daytime figure with its source, and no percentage from the study\'s model', () => {
      // The paper measured "up to 2.5 K" by day and found the reverse at night; its 38 % is a simulation.
      assert.match(def.facts[1].line, /daytime/);
      for (const s of Object.values(seen)) assert.doesNotMatch(s.facts.map(f => f.figure + ' ' + f.line).join(' '), /\d\s?%/);
    });
    check('each fact is one figure, at most two lines of text and one line of basis, also with large numbers', () => {
      // A third line makes the band taller and costs the usual page its open layout.
      for (const [name, s] of Object.entries(seen)) for (const fact of s.facts) {
        assert.equal(fact.lines[0], 1, name + ': figure "' + fact.figure + '" wraps');
        assert.ok(fact.lines[1] <= 2, name + ': "' + fact.line + '" takes ' + fact.lines[1] + ' lines');
        assert.equal(fact.lines[2], 1, name + ': basis "' + fact.basis + '" wraps');
      }
    });
    const litres = fact => { const m = fact.figure.match(/^([\d,.]+) (lakh )?litres$/); return m ? Number(m[1].replace(/,/g, '')) * (m[2] ? 100000 : 1) : NaN; };
    const basisArea = fact => Number((fact.basis.match(/^([\d,.]+) m²/) || [])[1]?.replace(/,/g, ''));
    check('rain figure: the area under it × 100 mm gives the litres above it', () => {
      for (const name of ['included', 'small', 'filled']) {
        const fact = seen[name].facts[0];
        assert.match(fact.basis, /× 100 mm of rain$/, name);
        assert.equal(litres(fact), Math.round(basisArea(fact) * 100), name + ': ' + fact.figure + ' vs ' + fact.basis);
      }
      const big = seen.longest.facts[0];
      assert.equal(big.figure, '1.24 lakh litres');
      assert.match(big.basis, /^1,240\.5 m² covered area × 100 mm of rain$/);
      assert.ok(Math.abs(litres(big) - 124050) <= 500, 'lakh figure is the rounded litres');
      assert.match(big.line, /about 124 tonnes/);
    });
    check('rain figure: without a typed area it is the modules laid at the proposal tilt, not the sloping area', () => {
      const flat = def.state.area * Math.cos(def.state.tilt * Math.PI / 180);
      assert.ok(def.state.tilt > 0 && flat < def.state.area);
      assert.ok(Math.abs(basisArea(def.facts[0]) - flat) <= 0.06, basisArea(def.facts[0]) + ' vs ' + flat.toFixed(2));
      assert.match(def.facts[0].basis, /of solar roof ×/);
    });
    check('rain figure: a typed covered area replaces the worked-out one and says so', () => {
      assert.equal(seen.filled.facts[0].figure, '12,000 litres');
      assert.match(seen.filled.facts[0].line, /about 12 tonnes/);
      assert.equal(seen.filled.facts[0].basis, '120 m² covered area × 100 mm of rain');
    });
    check('comparison: four rows in result words', () => {
      assert.deepEqual(def.compare.map(r => r[0]), ['In monsoon rain', 'Space below', 'Underside', 'Rainwater']);
      for (const row of def.compare) assert.ok(row.length === 3 && row.every(Boolean), row.join(' | '));
      assert.equal(def.compare[0][2], 'Dry floor below the roof', 'the rain row is the line the owner approved');
    });
    check('scope: three included lines, two not included, and the survey line', () => {
      assert.equal(def.included.length, 3);
      assert.equal(def.excluded.length, 2);
      assert.match(def.basis, /confirmed in writing after the site survey/);
    });
    check('nothing from the solar specification is repeated on this page', () => {
      for (const s of Object.values(seen)) {
        assert.ok(!s.state.make || !s.all.includes(s.state.make), 'module make');
        assert.ok(!s.state.inverter || !s.all.includes(s.state.inverter), 'inverter make');
        assert.doesNotMatch(s.all, /\bWp\b/);
      }
    });
    check('no invented promise: no guarantee, lifetime, 100 % or warranty period unless the preparer typed one', () => {
      for (const name of ['included', 'unpriced', 'priced', 'rainwater', 'small']) {
        assert.doesNotMatch(seen[name].all, /guarantee|lifetime|100\s?%|\byears?\b|\bIEC\b|\bIP\d\d\b/i, name);
      }
      assert.match(seen.filled.all, /5 years on structure and sealing/);
    });
    check('price: said once when known, never "to be confirmed" on this page', () => {
      assert.equal(seen.included.price, '', 'included roof shows no price card');
      assert.equal(seen.unpriced.price, '', 'no tag without a price');
      assert.equal(seen.priced.price, 'Quoted separately ₹2,50,000 incl. tax');
      for (const s of Object.values(seen)) {
        assert.doesNotMatch(s.all, /to be confirmed/i);
        assert.ok((s.all.match(/₹/g) || []).length <= 1, 'price printed more than once');
      }
    });
    check('"Your site" prints what was typed and nothing for an empty box', () => {
      assert.deepEqual(seen.included.site, []);
      assert.deepEqual(seen.priced.site, []);
      assert.deepEqual(seen.filled.site, ['Covered area 120 m²', 'Clear height 3 m', 'Warranty 5 years on structure and sealing']);
      assert.equal(seen.longest.site.length, 4);
      assert.ok(seen.longest.site[2].startsWith('Drainage Two 110 mm downpipes'));
      assert.deepEqual(seen.rainwater.site.length, 1);
      assert.match(seen.rainwater.site[0], /^Drainage .*\(see Rainwater page\)$/);
    });
    check('project note sits inside the scope block, only when typed', () => {
      assert.equal(seen.included.note, '');
      assert.equal(seen.filled.note, 'Project note LED strip lights below the roof are part of this offer.');
    });

    /* ---- the sheet ---- */
    check('every case fits its A4 sheet: nothing within 6 px of the footer, no overflow', () => {
      for (const [name, s] of Object.entries(seen)) {
        assert.ok(s.contentBottom <= s.footTop - 6 + 0.5, name + ': content ends at ' + s.contentBottom + ', footer at ' + s.footTop);
        assert.ok(s.scroll <= 2, name + ': page overflows by ' + s.scroll);
        for (let i = 1; i < s.blocks.length; i++) assert.ok(s.blocks[i][0] >= s.blocks[i - 1][1] - 0.5, name + ': blocks ' + (i - 1) + ' and ' + i + ' overlap');
      }
    });
    check('the four marks never sit on the text: at least 23 px of air above them, touching the footer', () => {
      for (const [name, s] of Object.entries(seen)) {
        if (!s.row) continue;
        assert.equal(s.row.labels.length, 4, name);
        assert.ok(s.row.top - s.contentBottom >= 23, name + ': ' + (s.row.top - s.contentBottom).toFixed(1) + ' px of air');
        assert.ok(Math.abs(s.row.bottom - s.footTop) <= 1, name + ': row ends at ' + s.row.bottom);
      }
    });
    check('marks show on the usual proposals, at full size where the content is short', () => {
      for (const name of ['included', 'unpriced', 'priced', 'small']) {
        assert.ok(seen[name].row, name + ': marks hidden');
        assert.equal(seen[name].fit, '', name + ' is tightened');
      }
      assert.deepEqual(seen.included.row.labels.map(l => l.replace(/\s+/g, ' ')), ['Dry space below', 'Sealed joints', 'Guided drainage', 'Water-tested handover']);
    });
    check('the usual page has room to spare: one more line of text in another browser does not change its layout', () => {
      // 24 px of air is what the marks need; a line of text is about 12 px.
      for (const name of ['included', 'unpriced', 'priced', 'small', 'filled']) {
        const air = seen[name].row.top - seen[name].contentBottom;
        assert.ok(air >= 24 + 12, name + ': ' + air.toFixed(1) + ' px above the marks');
      }
    });
    check('with site details typed the page tightens one step to keep the marks', () => {
      assert.ok(seen.filled.row, 'marks hidden');
      assert.equal(seen.filled.fit, 'lp-fit-1');
      assert.ok(seen.rainwater.row, 'marks hidden with rainwater on');
    });
    check('with very long input the marks are left out and the text still fits', () => {
      assert.equal(seen.longest.row, null);
      assert.ok(seen.longest.contentBottom <= seen.longest.footTop - 6 + 0.5);
      assert.match(seen.longest.note, /kept free during the work at all times please\.$/, 'the note is not cut');
    });

    /* A copy of the page must look like the page. The PDF export clones the page (the clone keeps
       its id), then strips sp-density-* from every supplement page and refits it by its own rule,
       which knows nothing about the marks. The page therefore fits itself with classes the export
       leaves alone, and fits every copy again after the exporter's rule has run. */
    const copies = async name => {
      await show(CASES[name]);
      return page.evaluate(() => {
        const live = document.getElementById('pageSystemLeakproof');
        const geometry = el => {
          const rect = el.getBoundingClientRect(), scale = rect.width / el.offsetWidth;
          const px = v => Math.round((v - rect.top) / scale);
          const kids = [...el.querySelector('.pg-body').children].filter(n => n.getClientRects().length);
          const row = el.querySelector(':scope > .proposal-value-footer');
          return { blocks: kids.map(n => px(n.getBoundingClientRect().bottom)), bottom: Math.max(...kids.map(n => px(n.getBoundingClientRect().bottom))), footTop: px(el.querySelector('footer').getBoundingClientRect().top),
            row: row && !row.hidden && row.getClientRects().length ? px(row.getBoundingClientRect().top) : null, fit: [...el.classList].filter(c => /^(lp-fit|sp-density)-/.test(c)).join(' ') };
        };
        const screen = geometry(live);
        // what the exporter does to a Detailed Proposal page (export.js, snapshotFull)
        const snapshot = stale => {
          const host = document.createElement('div'); host.className = 'pdf-snapshot';
          const copy = live.cloneNode(true); copy.style.transform = 'none';
          if (stale) copy.classList.remove('lp-fit-1', 'lp-fit-2');
          host.append(copy); document.body.append(host);
          SupplementDesign.fit(host);
          const out = geometry(copy);
          host.remove();
          return out;
        };
        const pdf = snapshot(false);
        // a page whose last render ran while it was hidden carries no fit class; its copy must still fit
        const stalePdf = snapshot(true);
        // the Power Proposal builds its own copy
        const power = Experience.buildPowerPages(JSON.parse(JSON.stringify(Render.lastState)));
        SupplementDesign.fit(power);
        const sheet = power.querySelector('[data-source-page="pageSystemLeakproof"]');
        const powerCopy = sheet ? geometry(sheet) : null;
        power.remove();
        // density classes of the supplement fitter must not move anything on this page
        live.classList.add('sp-density-1', 'sp-density-2');
        const dense = geometry(live);
        live.classList.remove('sp-density-1', 'sp-density-2');
        return { screen, pdf, stalePdf, powerCopy, dense };
      });
    };
    for (const name of ['included', 'filled', 'longest']) {
      const c = await copies(name);
      check('PDF copy of "' + name + '" has the blocks where the screen has them', () => {
        assert.deepEqual(c.pdf.blocks, c.screen.blocks);
        assert.equal(c.pdf.row, c.screen.row);
      });
      check('PDF copy of "' + name + '" is fitted by its own rule, also when the page on screen was not', () => {
        assert.equal(c.stalePdf.fit, c.screen.fit);
        assert.deepEqual(c.stalePdf.blocks, c.screen.blocks);
      });
      check('Power Proposal copy of "' + name + '" fits, and its marks clear the text', () => {
        assert.ok(c.powerCopy, 'the page is in the Power Proposal');
        assert.ok(c.powerCopy.bottom <= c.powerCopy.footTop - 6, 'content ends at ' + c.powerCopy.bottom);
        if (c.powerCopy.row !== null) assert.ok(c.powerCopy.row - c.powerCopy.bottom >= 23, (c.powerCopy.row - c.powerCopy.bottom) + ' px above the marks');
        assert.deepEqual(c.powerCopy.blocks, c.screen.blocks);
      });
      check('sp-density classes change nothing on "' + name + '"', () => {
        assert.deepEqual(c.dense.blocks, c.screen.blocks);
      });
    }

    /* The real exporter, on the one-page report of this roof. For this roof that report is made by
       Document Studio's exportDocument, which copies the page as it stands. The sheet handed to the
       capture must be fitted like the page, also when the page on screen lost its fit classes. */
    await show(CASES.filled);
    const namedSystemPages = await page.evaluate(async () => {
      const selected = AdditionalSystems.name(Render.lastState);
      const record = Render.PAGES.find(p => p.id === 'pageSystemLeakproof');
      const detailed = document.querySelector('[data-page="pageSystemLeakproof"] .page-label')?.textContent || '';
      const format = document.getElementById('pdfFormat');format.value = 'power';format.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 12 && !document.querySelector('#studioPowerPreview [data-source-page="pageSystemLeakproof"]'); i++) await new Promise(resolve => requestAnimationFrame(resolve));
      const powerPage = document.querySelector('#studioPowerPreview [data-source-page="pageSystemLeakproof"]');
      const power = powerPage?.closest('.power-preview-wrap')?.querySelector('.page-label')?.textContent || '';
      const nav = [...document.querySelectorAll('#pageNav .nav-chip')].map(item => item.textContent);
      format.value = 'full';format.dispatchEvent(new Event('change', { bubbles: true }));
      return { selected, title: record?.title, navTitle: record?.nav, detailed, power, nav };
    });
    check('selected additional-system name appears on its Detailed and Power pages and navigation', () => {
      assert.equal(namedSystemPages.title, namedSystemPages.selected);
      assert.equal(namedSystemPages.navTitle, namedSystemPages.selected);
      assert.match(namedSystemPages.detailed, new RegExp(namedSystemPages.selected));
      assert.match(namedSystemPages.power, new RegExp(namedSystemPages.selected));
      assert.ok(namedSystemPages.nav.some(label => label.includes(namedSystemPages.selected)));
    });
    const exported = await page.evaluate(async () => {
      const live = document.getElementById('pageSystemLeakproof');
      const geometry = el => {
        const rect = el.getBoundingClientRect(), scale = rect.width / el.offsetWidth;
        const kids = [...el.querySelector('.pg-body').children].filter(n => n.getClientRects().length);
        const row = el.querySelector(':scope > .proposal-value-footer');
        return { blocks: kids.map(n => Math.round((n.getBoundingClientRect().bottom - rect.top) / scale)), row: !!row && !row.hidden && row.getClientRects().length > 0, fit: [...el.classList].filter(c => /^(lp-fit|sp-density)-/.test(c)).join(' ') };
      };
      const screen = geometry(live);
      const Native = jspdf.jsPDF, capture = Exporter.capturePage, sheets = [];
      let pages = 0, error = '';
      jspdf.jsPDF = function (...args) { const pdf = new Native(...args); pdf.save = () => { pages = pdf.getNumberOfPages(); }; return pdf; };
      Exporter.capturePage = function (sheet, ...rest) {
        if (sheet.matches('.leakproof-showcase-page')) sheets.push({ ...geometry(sheet), isCopy: sheet !== live && !!sheet.closest('.pdf-snapshot') });
        return capture.call(this, sheet, ...rest);
      };
      try { await Exporter.exportPdf(() => {}, { format: 'system' }); }
      catch (e) { error = e.message; }
      finally { jspdf.jsPDF = Native; Exporter.capturePage = capture; }
      return { screen, sheets, pages, error };
    });
    check('real export of the roof report: one page, and the sheet captured is fitted like the screen', () => {
      assert.equal(exported.error, '');
      assert.equal(exported.pages, 1);
      assert.equal(exported.sheets.length, 1);
      assert.equal(exported.sheets[0].isCopy, true);
      assert.equal(exported.sheets[0].fit, exported.screen.fit);
      assert.deepEqual(exported.sheets[0].blocks, exported.screen.blocks);
      assert.equal(exported.sheets[0].row, exported.screen.row);
    });

    /* ---- Document Studio ---- */
    await show(CASES.filled);
    const studio = await page.evaluate(() => {
      const r = DocumentStudio.inventory('pageSystemLeakproof');
      const short = key => key.replace('#systemLeakproofBody > ', '');
      return { texts: r.texts.map(t => ({ key: short(t.key), label: t.label.replace(/\s+/g, ' '), locked: t.locked })), blocks: r.blocks.map(b => short(b.key)) };
    });
    const locked = label => { const t = studio.texts.find(t => t.label === label); assert.ok(t, 'text "' + label + '" is listed'); return t.locked; };
    check('Document Studio: proposal values accept presentation overrides', () => {
      for (const label of ['12,000 litres', '12 tonnes', '120 m² covered area × 100 mm of rain', '₹2,50,000', '120 m²', '5 years on structure and sealing', 'LED strip lights below the roof are part of this offer.']) assert.equal(locked(label), false, label);
    });
    check('Document Studio: the wording can be edited', () => {
      for (const label of ['Up to 2.5 °C', '2-in-1', 'In monsoon rain', 'Dry floor below the roof', 'SCOPE OF THE LEAK-PROOF ROOF', 'Support frame and sealed roofing assembly', 'Existing roof or slab repairs and hidden defects', 'Quoted separately', 'Project note']) assert.equal(locked(label), false, label);
    });
    check('Document Studio: text and block keys are unique, and ticks are not offered as removable blocks', () => {
      assert.equal(new Set(studio.texts.map(t => t.key)).size, studio.texts.length);
      assert.equal(new Set(studio.blocks).size, studio.blocks.length);
      assert.deepEqual(studio.blocks.filter(key => /svg|> i:nth/.test(key)), []);
      for (const key of ['aside:nth-of-type(1)', 'section:nth-of-type(1)', 'section:nth-of-type(2)', 'aside:nth-of-type(1) > div:nth-of-type(2)']) assert.ok(studio.blocks.includes(key), key);
    });
    const hidden = await page.evaluate(() => {
      DocumentStudio.hideBlock('pageSystemLeakproof', '#systemLeakproofBody > section:nth-of-type(1)');
      const body = document.getElementById('systemLeakproofBody');
      const compare = body.querySelector('.lp-compare-band');
      const out = { compare: compare.getClientRects().length, visibility: getComputedStyle(compare).visibility, scope: body.querySelector('.lp-scope').getClientRects().length, facts: body.querySelector('.lp-facts').getClientRects().length };
      DocumentStudio.restorePage('pageSystemLeakproof');
      out.back = getComputedStyle(compare).visibility;
      return out;
    });
    check('Document Studio: hiding the first <section> preserves its frame and changes nothing else', () => {
      assert.equal(hidden.visibility, 'hidden');
      assert.ok(hidden.compare > 0 && hidden.scope > 0 && hidden.facts > 0);
      assert.notEqual(hidden.back, 'hidden', 'restored');
    });

    /* ---- pricing basis, through the picker a preparer uses ---- */
    await page.evaluate(() => { StateStore.applyForm({ ...StateStore.DEFAULTS }); Render.renderAll(); });
    await page.locator('[data-section=systemEnabled]>summary').click();
    const basis = () => page.evaluate(() => ({ mode: Render.lastState.systemPriceMode, field: document.getElementById('systemPriceMode').value, template: Render.lastState.systemTemplate, terms: document.getElementById('v_tmSub').textContent, exec: document.getElementById('v_exSub').textContent, invest: document.getElementById('v_inSub').textContent, tag: document.querySelector('#pageSystemLeakproof .lp-price')?.textContent.replace(/\s+/g, ' ').trim() || '' }));
    const pick = async value => { await page.selectOption('#advancedSystemSelect', value); await page.waitForFunction(v => (v === 'none' ? !Render.lastState.systemEnabled : Render.lastState.systemTemplate === v), value); };
    dialogs = 0;
    await pick('weatherproof');
    const fresh = await basis();
    check('a newly chosen leak-proof roof is priced inside the solar quote', () => {
      assert.equal(fresh.mode, 'included');
      assert.equal(fresh.field, 'included');
      assert.equal(fresh.tag, '', 'included roof shows no price card');
      assert.match(fresh.invest, /Included in solar quoted price/);
      assert.doesNotMatch(fresh.invest + fresh.exec, /to be confirmed|separately quoted/i);
    });
    check('Terms page agrees with an included roof', () => {
      assert.equal(fresh.terms, 'Solar EPC terms • Leak Proof Solar Roof is part of the quoted price; its final scope is confirmed in writing after the site survey.');
    });
    await pick('carport');
    const carport = await basis();
    check('switching away from an untouched roof asks nothing, and other systems stay separately quoted', () => {
      assert.equal(dialogs, 0, 'a confirmation was shown');
      assert.equal(carport.template, 'carport');
      assert.equal(carport.mode, 'separate');
      assert.match(carport.terms, /require separate agreement/);
    });
    await pick('weatherproof');
    await page.selectOption('#systemPriceMode', 'separate');
    await page.waitForFunction(() => Render.lastState.systemPriceMode === 'separate');
    await page.evaluate(() => Render.renderAll());
    const byHand = await basis();
    check('a preparer who switches the roof to "separately quoted" keeps that', () => {
      assert.equal(byHand.mode, 'separate');
      assert.equal(byHand.tag, '');
      assert.match(byHand.terms, /require separate agreement/);
    });
    await page.locator('#systemPrice').fill('250000');
    await page.locator('#systemPrice').dispatchEvent('change');
    await pick('none');
    await pick('weatherproof');
    const typed = await basis();
    check('a typed separate price survives turning the roof off and on', () => {
      assert.equal(typed.mode, 'separate');
      assert.equal(typed.tag, 'Quoted separately ₹2,50,000 incl. tax');
    });
    await page.evaluate(() => { StateStore.applyForm({ ...StateStore.DEFAULTS, systemEnabled: true, systemTemplate: 'weatherproof', systemPriceMode: 'separate' }); Render.renderAll(); });
    const saved = await basis();
    check('a saved proposal keeps the basis it was saved with', () => {
      assert.equal(saved.mode, 'separate');
      assert.match(saved.invest, /Price to be confirmed/);
      assert.match(saved.terms, /require separate agreement/);
    });
    await page.evaluate(() => { StateStore.applyForm({ ...StateStore.DEFAULTS, systemEnabled: true, systemTemplate: 'weatherproof', systemPriceMode: 'included', bessEnabled: true, bessModel: 'pylon-us5000', bessInclude: true }); Render.renderAll(); });
    const battery = await basis();
    await page.evaluate(() => { StateStore.applyForm({ ...StateStore.DEFAULTS, systemEnabled: true, systemTemplate: 'carport', systemPriceMode: 'included' }); Render.renderAll(); });
    const otherIncluded = await basis();
    check('Terms page: a battery beside an included roof keeps its "separate agreement"; other systems are not reworded', () => {
      assert.equal(battery.terms, 'Solar EPC terms • Leak Proof Solar Roof is part of the quoted price; battery scope, price and payment terms require separate agreement.');
      assert.equal(otherIncluded.terms, 'Solar EPC terms • additional system scope, price and payment terms require separate agreement.');
    });

    check('no script error on the page', () => assert.deepEqual(errors, []));
  } finally {
    await browser.close();
  }
  console.log('\nleakproof-page: ' + pass + ' passed, ' + fail + ' failed');
  if (fail) process.exitCode = 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
