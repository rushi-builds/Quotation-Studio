/* Warranty page edits must keep the approved template format.
 * A short Document Studio text change used to flip the whole page into the
 * doc-flow layout (photo relocated into the body, flex→block, spacer hidden,
 * closing note evicted to a continuation page). Existing template wording must
 * never reflow or move artwork; continuation sheets are reserved for explicitly
 * added blocks/pages. */
'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
(async () => {
  const { default: chrome } = await import('@sparticuz/chromium');
  const b = await chromium.launch({ executablePath: await chrome.executablePath(), args: chrome.args.filter(a => a !== '--single-process'), headless: true });
  try {
    const p = await b.newPage({ viewport: { width: 1440, height: 1100 } }), errors = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.goto((process.env.QA_BASE || 'http://127.0.0.1:8080') + '/quotation.html');
    await p.waitForFunction(() => window.DocumentStudio && Render.lastState && document.querySelector('#documentStudio'));
    await p.evaluate(() => document.fonts.ready);
    const snap = () => p.evaluate(() => {
      const page = document.getElementById('pageWarranty'), photo = page.querySelector('.photo-top'),
        body = page.querySelector('.pg-body'), intro = page.querySelector('.intro-col'),
        spacer = body.querySelector(':scope > .spacer'), closing = page.querySelector('#v_wrClosing');
      return {
        cls: page.className, photoParent: photo.parentElement === body ? 'body' : 'page',
        photoPos: getComputedStyle(photo).position, photoWidth: Math.round(photo.getBoundingClientRect().width),
        bodyDisplay: getComputedStyle(body).display, introMax: getComputedStyle(intro).maxWidth,
        spacer: getComputedStyle(spacer).display,
        order: [...body.children].map(n => n.id || n.tagName).join('>'),
        closingInBody: closing && closing.parentElement === body && !!closing.getClientRects().length,
        continuations: document.querySelectorAll('[id^=pageWarranty-continuation]').length,
        sub: page.querySelector('#v_wrSub').textContent, closingText: closing.textContent,
        heading: page.querySelector('#v_wrHeading').textContent
      };
    });
    const base = await snap();
    assert.equal(base.cls, 'page');
    assert.equal(base.photoParent, 'page');
    assert.equal(base.closingInBody, true);

    /* A short wording change keeps the exact template format. */
    await p.evaluate(() => {
      const t = DocumentStudio.scan(pageWarranty, 'pageWarranty').texts.find(x => x.node.parentElement.id === 'v_wrSub');
      if (!t) throw new Error('warranty subheading not inventoried');
      DocumentStudio.setText('pageWarranty', t.key, 'Quality Assured. Professionally Delivered. Edited.');
    });
    const short = await snap();
    assert(short.sub.includes('Edited'), 'the edited wording must render');
    assert.equal(short.cls, 'page', 'page must not switch to doc-flow');
    assert.equal(short.photoParent, 'page', 'corner photograph must stay page furniture');
    assert.equal(short.photoPos, 'absolute');
    assert.equal(short.photoWidth, base.photoWidth, 'photograph geometry must not change');
    assert.equal(short.bodyDisplay, 'flex', 'body must keep the template flex layout');
    assert.equal(short.introMax, base.introMax, 'intro column must keep its measure');
    assert.equal(short.spacer, 'block', 'spacer must not be hidden');
    assert.equal(short.order, base.order, 'body child order must not be rearranged');
    assert.equal(short.continuations, 0, 'no continuation page for a fitting edit');
    assert(short.closingInBody, 'closing note must stay pinned on the page');
    assert.equal(short.closingText, base.closingText);

    /* Legacy template-wording edits keep it too. */
    await p.evaluate(() => {
      const group = [...document.querySelectorAll('#advContainer > .page-group')].find(d => d.querySelector('summary')?.textContent.includes('Page 13'));
      const field = [...group.querySelectorAll('.field')].find(f => f.querySelector('label')?.textContent === 'Warranty label');
      const input = field.querySelector('input,textarea');
      input.value = 'INDUSTRY-LEADING WARRANTY (edited)';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const legacy = await snap();
    assert.equal(legacy.cls, 'page');
    assert.equal(legacy.order, base.order);
    assert.equal(legacy.continuations, 0);
    assert.equal(legacy.photoParent, 'page');

    /* Even an extreme wording override must not dismantle the approved page.
       It may require the user to shorten the copy, but it cannot move artwork
       or turn one fixed template into several unrelated flow sheets. */
    const oversized = 'Project-specific warranty wording. '.repeat(140);
    await p.evaluate(value => {
      const t = DocumentStudio.scan(pageWarranty, 'pageWarranty').texts.find(x => x.node.parentElement.id === 'v_wrIntro');
      if (!t) throw new Error('warranty intro not inventoried');
      t.node.parentElement.dataset.qaWarrantyIntro = 'true';
      DocumentStudio.setText('pageWarranty', t.key, value);
    }, oversized);
    const long = await p.evaluate(() => {
      const page = document.getElementById('pageWarranty'), photo = page.querySelector('.photo-top'), body = page.querySelector('.pg-body');
      return {
        continuations: document.querySelectorAll('[id^=pageWarranty-continuation]').length,
        intro: page.querySelector('#v_wrIntro').textContent,
        cls: page.className,
        photoParent: photo.parentElement === body ? 'body' : 'page',
        order: [...body.children].map(n => n.id || n.tagName).join('>')
      };
    });
    assert.equal(long.continuations, 0, 'wording overrides must not manufacture continuation sheets');
    assert.equal(long.intro, oversized, 'every character must remain in its original text field');
    assert.equal(long.cls, 'page', 'the approved fixed template must remain active');
    assert.equal(long.photoParent, 'page', 'oversized wording must not move the photograph');
    assert.equal(long.order, base.order, 'oversized wording must not reorder template blocks');

    /* Restoring the wording returns the approved layout. */
    await p.evaluate(() => DocumentStudio.restorePage('pageWarranty'));
    const restored = await snap();
    assert.equal(restored.cls, 'page');
    assert.equal(restored.order, base.order);
    assert.equal(restored.continuations, 0);
    assert.equal(restored.photoParent, 'page');
    assert.equal(restored.sub, base.sub);
    assert.deepEqual(errors, []);
    console.log('PASS: warranty text edits keep the approved template and artwork in place at every text length');
  } finally { await b.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
