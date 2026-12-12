/* The first PDF downloaded from a freshly opened page is the document the page shows.

   The download draws each page through an SVG image, and an SVG image loads the fonts
   of its own stylesheet only after it has said it is ready. The first page to use a
   typeface was therefore drawn in the stand-in family: on the first download of a
   fresh tab the cover carried the customer's name in the wrong typeface, wrapped onto
   a second line and cut off, and the summary and two more pages were set wrong too.
   A second download in the same tab was right, which is why a check that downloads
   twice, or that looks at the page instead of the file, never saw it.

   So this file opens the page once, takes the pictures the very first download puts
   into the PDF, and holds them against the page and against the second download.
   Nothing here depends on how long anything takes.

   Needs a server that serves the repository (the CI job uses the local server):
     QA_BASE=http://127.0.0.1:8787 node qa/pdf-first-download.test.cjs */
'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const NAME = 'Mr. Sandeep Kulkarni';
let pass = 0, fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.error('  ✗ FAIL:', name, '→', e.message); }
};

(async () => {
  /* A capture that never settles must fail this file, not stall the whole suite. */
  setTimeout(() => { console.error('pdf-first-download: no result after 10 minutes'); process.exit(1); }, 600000).unref();
  const { default: bundle } = await import('@sparticuz/chromium');
  const browser = await chromium.launch({ executablePath: await bundle.executablePath(), args: bundle.args.filter(a => a !== '--single-process'), headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const base = process.env.QA_BASE || 'http://127.0.0.1:8080';
    await page.goto(base + '/quotation.html');
    await page.waitForFunction(() => !!window.Render?.lastState && !!window.Exporter && !!window.jspdf);
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(async name => {
      StateStore.applyForm({ ...StateStore.DEFAULTS, custName: name });
      Render.renderAll();
      await document.getElementById('coverArtwork').decode();
      await document.fonts.ready;
    }, NAME);

    /* Where the page itself shows the name: one line, and how far it reaches. */
    const shown = await page.evaluate(() => {
      const cover = document.getElementById('pageCover').getBoundingClientRect();
      const el = document.getElementById('v_coverCustName');
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = range.getBoundingClientRect();
      const tops = [...new Set([...range.getClientRects()].map(r => Math.round(r.top)))];
      const colour = (getComputedStyle(el).color.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
      return {
        text: el.textContent, lines: tops.length, colour,
        left: (text.left - cover.left) / cover.width, right: (text.right - cover.left) / cover.width,
        top: (text.top - cover.top) / cover.height, bottom: (text.bottom - cover.top) / cover.height
      };
    });

    /* One real download, exactly as the Download button asks for it. The pictures it hands
       to the PDF are kept; nothing about how they are made is replaced. */
    const download = slot => page.evaluate(async slot => {
      const Native = jspdf.jsPDF, pictures = [];
      jspdf.jsPDF = function (...args) {
        const pdf = new Native(...args), add = pdf.addImage.bind(pdf);
        pdf.addImage = (data, ...rest) => { pictures.push(data); return add(data, ...rest); };
        pdf.save = () => {};
        return pdf;
      };
      let error = '';
      try { await Exporter.exportPdf(() => {}, { format: 'full' }); }
      catch (e) { error = String(e && e.message || e); }
      finally { jspdf.jsPDF = Native; }
      (window.__downloads = window.__downloads || {})[slot] = pictures;
      const stats = Exporter.stats || {};
      return {
        error, pages: pictures.length, renderers: (stats.perPage || []).map(p => p.renderer),
        fonts: stats.fonts || null, clean: !document.querySelector('.pdf-snapshot')
      };
    }, slot);

    const first = await download('first');

    /* The right-hand end of the name's line in the first download's cover picture. */
    const drawn = await page.evaluate(async shown => {
      const image = new Image();
      image.src = window.__downloads.first[0];
      await image.decode();
      const W = image.naturalWidth, H = image.naturalHeight, px = W / 794;
      const x0 = Math.max(0, Math.round(shown.left * W - 2 * px)), x1 = Math.min(W, Math.round(shown.right * W + 30 * px));
      const y0 = Math.round(shown.top * H), y1 = Math.round(shown.bottom * H);
      const canvas = document.createElement('canvas');
      canvas.width = x1 - x0; canvas.height = y1 - y0;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, x0, y0, x1 - x0, y1 - y0, 0, 0, x1 - x0, y1 - y0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const [r, g, b] = shown.colour;
      let last = -1, ink = 0;
      for (let x = 0; x < canvas.width; x++) {
        let column = 0;
        for (let y = 0; y < canvas.height; y++) {
          const at = (y * canvas.width + x) * 4;
          if (Math.abs(data[at] - r) < 70 && Math.abs(data[at + 1] - g) < 70 && Math.abs(data[at + 2] - b) < 70) column++;
        }
        if (column >= 2) { last = x; ink += column; }
      }
      return { width: W, height: H, ink, endsAt: last < 0 ? null : (x0 + last + 1) / px, shownEnd: shown.right * W / px };
    }, shown);

    const second = await download('second');

    /* Page by page: how much of the first download's picture is not the second download's. */
    const pages = await page.evaluate(async () => {
      const load = async url => { const image = new Image(); image.src = url; await image.decode(); return image; };
      const pixels = image => {
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        return ctx.getImageData(0, 0, canvas.width, canvas.height);
      };
      const out = [];
      const a = window.__downloads.first, b = window.__downloads.second;
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if (!a[i] || !b[i]) { out.push({ page: i + 1, missing: true }); continue; }
        const one = pixels(await load(a[i])), two = pixels(await load(b[i]));
        if (one.width !== two.width || one.height !== two.height) { out.push({ page: i + 1, resized: true }); continue; }
        let differing = 0;
        for (let at = 0; at < one.data.length; at += 4) {
          if (Math.abs(one.data[at] - two.data[at]) > 48 || Math.abs(one.data[at + 1] - two.data[at + 1]) > 48 || Math.abs(one.data[at + 2] - two.data[at + 2]) > 48) differing++;
        }
        out.push({ page: i + 1, differing, share: differing / (one.width * one.height) });
      }
      return out;
    });

    console.log('\nFirst PDF of a fresh page');
    check('the page itself shows the name on one line', () => {
      assert.equal(shown.text, NAME, 'the cover carries the name');
      assert.equal(shown.lines, 1, 'and it fits on one line in the editor');
      assert.equal(shown.colour.length, 3, 'its colour can be read');
    });
    check('both downloads complete, drawn by the browser itself', () => {
      for (const [label, run] of [['first', first], ['second', second]]) {
        assert.equal(run.error, '', `the ${label} download does not fail`);
        assert.ok(run.pages >= 10, `the ${label} download has its pages (${run.pages})`);
        assert.ok(run.renderers.length === run.pages && run.renderers.every(r => r === 'native'),
          `every page of the ${label} download is drawn natively (${[...new Set(run.renderers)].join(', ') || 'none'})`);
        assert.ok(run.clean, `the ${label} download leaves no snapshot behind`);
      }
      assert.equal(first.pages, second.pages, 'both downloads have the same number of pages');
    });
    check('every typeface of the document is seen in use inside the page images', () => {
      assert.ok(first.fonts, 'the download reports the typefaces it looked for');
      assert.ok(first.fonts.checked >= 4, `it looked for the document's typefaces (${first.fonts.checked})`);
      assert.deepEqual(first.fonts.notSeen, [], 'and none of them was missing when a page was drawn');
    });
    check("the first download's cover carries the name on one line, ending where the page shows it", () => {
      assert.ok(drawn.endsAt !== null && drawn.ink > 200, 'the name is drawn on its line');
      assert.ok(Math.abs(drawn.endsAt - drawn.shownEnd) <= 4,
        `the name ends at ${drawn.endsAt.toFixed(1)}px in the PDF and at ${drawn.shownEnd.toFixed(1)}px on the page`);
    });
    check('every page of the first download is the page the second download draws', () => {
      assert.ok(pages.length >= 10, 'the pages were compared');
      const off = pages.filter(p => p.missing || p.resized || p.share > 0.0005);
      assert.deepEqual(off.map(p => `page ${p.page}: ${p.missing ? 'missing' : p.resized ? 'another size' : (p.share * 100).toFixed(2) + '% differs'}`), [],
        'no page of the first download is set differently');
    });
    check('no script error on the way', () => assert.deepEqual(errors, []));
    await context.close();
  } finally {
    await browser.close();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
