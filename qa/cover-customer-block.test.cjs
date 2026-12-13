/* Page 1, the block under "A DEDICATED PROPOSAL FOR": the customer name and the five fact rows.

   Until 2026-12-13 four of the rows (icon, label, colon) were pixels of the cover picture, so
   nothing could move: a long address was squeezed to 6 px, a long name sat on the Location row,
   and a line "ADDITIONAL SCOPE" repeated the System Type row below it. Now the rows are live
   text over a plate that hides the baked ones (qa/build-cover-facts-plate.py), the name and the
   address wrap and push the rows down, and the additional-scope line is gone.

   This file holds that on all five cover pictures:
     - the plate hides every baked icon, label and colon (and the check can see them without it);
     - labels, colons and values stand in three straight columns, left of where they were;
     - a long name / address stays readable, inside its row, clear of the photo's edge;
     - the block never reaches the gold strip, whatever is typed;
     - nothing from the old additional-scope line is left;
     - Document Studio keeps treating the rows as page furniture, and the one editable cover
       caption keeps its key, so saved wording still finds it.

   Needs a server that serves the repository (the CI job uses the local server):
     QA_BASE=http://127.0.0.1:8787 node qa/cover-customer-block.test.cjs */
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

const COVERS = {
  residential: { form: { customerType: 'residential' }, picture: 'cover-editable-background.png' },
  commercial: { form: { customerType: 'commercial' }, picture: 'cover-commercial-background.webp' },
  industrial: { form: { customerType: 'industrial' }, picture: 'cover-industrial-background.webp' },
  rwa: { form: { customerType: 'rwa' }, picture: 'cover-rwa-background.webp' },
  leakproof: { form: { customerType: 'commercial', systemEnabled: true, systemTemplate: 'weatherproof' }, picture: 'cover-leakproof-background.webp' }
};
const NAMES = {
  short: 'Amar Paradigm',
  two: 'Amar Paradigm Co-op Housing Society',
  long: 'M/s. Shree Sai Krupa Co-operative Housing Society Ltd.',
  huge: 'Mr. & Mrs. A Very Long Customer Name With Multiple Family Names And One More Line Of Them'
};
const ADDRESSES = {
  short: 'Baner, Pune',
  two: 'Hinjawadi Phase 2, Pune',
  long: 'Sr. No. 45/2, Baner-Pashan Link Road, Near Symbiosis, Pune 411021',
  huge: 'Apartment 1204, Long Residential Society, Opposite The Old Municipal Garden, Baner Road, Pune, Maharashtra 411045'
};
const CASES = [
  ['short', 'short'], ['short', 'two'], ['short', 'long'], ['two', 'short'], ['long', 'short'], ['long', 'long'], ['huge', 'huge']
];
/* Lengths nobody should type. The page has no way to show them in full at a size anyone can
   read, so it shows what there is room for and ends it with an ellipsis. */
const ABSURD = {
  custName: 'Mr. & Mrs. A Very Long Customer Name With Multiple Family Names And One More Line Of Them And Then Yet Another Line Of Names That Nobody Would Type In',
  custAddress: 'Flat No. 1204, B Wing, Amar Paradigm Co-operative Housing Society, Sr. No. 45/2, Baner-Pashan Link Road, Opposite The Old Municipal Garden And The New Metro Station, Behind The Big Shopping Mall, Next To The Long Named Hospital, Baner, Pune, Maharashtra, India 411045',
  propRef: 'KTM/COMMERCIAL/2026/SOLAR/0123456789',
  coverSystemType: 'Hybrid Rooftop Solar + BESS with Leak-Proof Roof, Rainwater Harvesting, a Carport and a Pergola over the Terrace Garden'
};

console.log('cover-customer-block: source');
const html = read('quotation.html');
const css = read('assets/css/document-studio.css');
check('the additional-scope line is not in the page any more', () => {
  assert.ok(!/v_coverSystem(Name)?"/.test(html), 'no #v_coverSystem / #v_coverSystemName');
  assert.ok(!html.includes('ADDITIONAL SCOPE<'), 'no ADDITIONAL SCOPE caption');
  assert.ok(!/has-system-pair|cover-system-label/.test(css), 'its rules left document-studio.css');
  assert.ok(!/has-system-pair|v_coverSystem'\)/.test(read('assets/js/document-studio.js')), 'its sizing left document-studio.js');
});
check('four live fact rows stand before the values, System Type stays the fifth', () => {
  const cover = html.slice(html.indexOf('<div class="ktm-cover__artwork">'), html.indexOf('id="v_coverBadgeKwp"'));
  const rows = [...cover.matchAll(/<div id="(v_coverFact\w+)" class="cover-fact cover-fact--(\d)" aria-hidden="true">.*?<span class="cover-fact__label">([^<]+)<\/span><span class="cover-fact__colon">:<\/span><\/div>/g)]
    .map(m => [m[1], m[2], m[3]]);
  assert.deepEqual(rows, [['v_coverFactLocation', '1', 'Location'], ['v_coverFactSize', '2', 'System Size'], ['v_coverFactRef', '3', 'Proposal No.'], ['v_coverFactDate', '4', 'Date']]);
  assert.ok(cover.indexOf('id="v_coverFactsPlate"') < cover.indexOf('id="v_coverFactLocation"'), 'plate first, so the rows paint over it');
  assert.ok(cover.indexOf('id="v_coverFactDate"') < cover.indexOf('id="v_coverCustName"'), 'new rows are not put between the existing value spans');
  assert.ok(cover.indexOf('id="v_coverDate"') < cover.indexOf('id="v_coverSystemType"'));
});
check('every cover picture has its plate and its measured photo edge in document-studio.css', () => {
  const block = css.slice(css.indexOf('/* cover-facts-plate:begin'), css.indexOf('/* cover-facts-plate:end */'));
  assert.ok(block.length > 2000, 'generated block present');
  for (const selector of ['.ktm-cover__artwork', '.ktm-cover__artwork.is-leakproof-cover', '.ktm-cover__artwork.is-commercial-cover', '.ktm-cover__artwork.is-industrial-cover', '.ktm-cover__artwork.is-rwa-cover']) {
    assert.ok(block.includes('\n' + selector + '{--cf-tip-x:'), selector + ' photo edge');
    const plate = (selector === '.ktm-cover__artwork' ? '' : selector + ' ') + '.cover-facts-plate{left:';
    assert.ok(block.includes('\n' + plate), selector + ' plate');
  }
  assert.equal((block.match(/data:image\/webp;base64,/g) || []).length, 5);
});
check('the four pages ask for the stylesheet and script that carry the block', () => {
  for (const file of ['quotation.html', 'share.html', 'portal.html', 'power-preview.html']) {
    assert.match(read(file), /assets\/css\/document-studio\.css\?v=document-studio11"/, file + ' stylesheet tag');
  }
  // The block arrived with vivid-doc19. Later changes to the script raise the number, so hold
  // "19 or newer, and the same on every page" rather than one exact tag.
  const tags = ['quotation.html', 'share.html', 'portal.html'].map(file => (read(file).match(/assets\/js\/document-studio\.js\?v=vivid-doc(\d+)"/) || [])[1]);
  assert.ok(Number(tags[0]) >= 19, 'script tag: vivid-doc' + tags[0]);
  assert.deepEqual(tags, [tags[0], tags[0], tags[0]], 'script tags differ: ' + tags.join(', '));
});

(async () => {
  setTimeout(() => { console.error('cover-customer-block: no result after 10 minutes'); process.exit(1); }, 600000).unref();
  const { default: bundle } = await import('@sparticuz/chromium');
  const browser = await chromium.launch({ executablePath: await bundle.executablePath(), args: bundle.args.filter(a => a !== '--single-process'), headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.accept());
    const base = process.env.QA_BASE || 'http://127.0.0.1:8080';
    await page.goto(base + '/quotation.html');
    await page.waitForFunction(() => !!window.Render?.lastState && !!window.DocumentStudio);
    await page.evaluate(() => document.fonts.ready);

    const show = form => page.evaluate(async form => {
      StateStore.applyForm({ ...StateStore.DEFAULTS, propRef: 'KTM/2026/Solar/084', propDate: '2026-12-13', ...form });
      Render.renderAll();
      await document.getElementById('coverArtwork').decode();
      await document.fonts.ready;
      Render.renderAll();
    }, form);

    /* Everything is measured in the artwork's own pixels (794 wide): offsets, not screen
       rectangles, so the preview zoom plays no part. Text extents come from a Range and are
       brought back to artwork pixels with the same zoom the artwork itself shows. */
    const measure = () => page.evaluate(() => {
      const artwork = document.querySelector('#pageCover .ktm-cover__artwork');
      const frame = artwork.getBoundingClientRect(), zoom = frame.width / artwork.clientWidth;
      const style = getComputedStyle(artwork), number = key => parseFloat(style.getPropertyValue(key));
      const W = artwork.clientWidth, H = artwork.clientHeight;
      const ink = el => {
        const range = document.createRange(); range.selectNodeContents(el);
        const r = range.getBoundingClientRect();
        return { left: (r.left - frame.left) / zoom, right: (r.right - frame.left) / zoom, top: (r.top - frame.top) / zoom, bottom: (r.bottom - frame.top) / zoom };
      };
      const box = el => ({ left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight, bottom: el.offsetTop + el.offsetHeight });
      const rect = el => { const r = el.getBoundingClientRect(); return { left: (r.left - frame.left) / zoom, right: (r.right - frame.left) / zoom, top: (r.top - frame.top) / zoom, bottom: (r.bottom - frame.top) / zoom }; };
      const value = el => ({
        text: el.textContent, size: parseFloat(getComputedStyle(el).fontSize),
        lines: Math.round((ink(el).bottom - ink(el).top) / parseFloat(getComputedStyle(el).lineHeight)),
        fits: el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
        clamp: Number(getComputedStyle(el).webkitLineClamp) || 0, title: el.title,
        shown: Math.round((el.getBoundingClientRect().height / zoom) / parseFloat(getComputedStyle(el).lineHeight)),
        ink: ink(el), box: box(el), rect: rect(el)
      });
      const typeBox = document.getElementById('v_coverSystemType');
      const rows = [['v_coverFactLocation', 'v_coverCustAddress'], ['v_coverFactSize', 'v_coverCapacity'], ['v_coverFactRef', 'v_coverRef'], ['v_coverFactDate', 'v_coverDate']]
        .map(([row, id]) => ({ row: document.getElementById(row), value: document.getElementById(id) }));
      if (!typeBox.hidden) rows.push({ row: typeBox, value: document.getElementById('v_coverSystemTypeName') });
      const rules = [...artwork.querySelectorAll('.cover-meta-rules > span')].filter(s => getComputedStyle(s).display !== 'none').map(s => s.offsetTop);
      return {
        picture: document.getElementById('coverArtwork').getAttribute('src'), classes: artwork.className, W, H,
        edge: { tipX: number('--cf-tip-x') / 100 * W, tipY: number('--cf-tip-y') / 100 * H, rise: number('--cf-rise'), fall: number('--cf-fall') },
        floor: number('--cf-bottom') / 100 * H, pitch: number('--cf-pitch') / 100 * H,
        name: value(document.getElementById('v_coverCustName')),
        rows: rows.map(({ row, value: el }) => {
          const label = row.querySelector('.cover-fact__label, .cover-system-type__label'), colon = row.querySelector('.cover-fact__colon, .cover-system-type__colon'), icon = row.querySelector('svg');
          return { band: rect(row), label: { text: label.textContent, ...ink(label), family: getComputedStyle(label).fontFamily, size: parseFloat(getComputedStyle(label).fontSize) }, colon: ink(colon), icon: (() => { const r = icon.getBoundingClientRect(); return { left: (r.left - frame.left) / zoom, right: (r.right - frame.left) / zoom, top: (r.top - frame.top) / zoom, bottom: (r.bottom - frame.top) / zoom }; })(), value: value(el) };
        }),
        rules,
        scopeLeft: !!document.getElementById('v_coverSystem') || /ADDITIONAL SCOPE/i.test(artwork.textContent)
      };
    });
    /* x of the photo's edge nearest to a text that spans top..bottom */
    const edgeAt = (edge, top, bottom) => bottom < edge.tipY ? edge.tipX + edge.rise * (edge.tipY - bottom) : top > edge.tipY ? edge.tipX + edge.fall * (top - edge.tipY) : edge.tipX;

    /* The plate against the picture: both drawn on a canvas the way the page stacks them, then
       the label columns are searched for anything that is not panel. White letters and orange
       icons are far from navy in the red channel, the panel never is. */
    const bakedInk = () => page.evaluate(async () => {
      const artwork = document.querySelector('#pageCover .ktm-cover__artwork'), picture = document.getElementById('coverArtwork'), plate = document.getElementById('v_coverFactsPlate');
      const W = 794, H = Math.round(794 * picture.naturalHeight / picture.naturalWidth);
      const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
      const pen = canvas.getContext('2d', { willReadFrequently: true });
      const columns = [Math.round(W * 0.06), Math.round(W * 0.2285)];
      const heading = { 'is-commercial-cover': 0.648, 'is-industrial-cover': 0.633 };
      const top = Math.round(H * (Object.entries(heading).find(([name]) => artwork.classList.contains(name))?.[1] || 0.623)), bottom = Math.round(H * 0.80);
      const count = () => {
        const data = pen.getImageData(columns[0], top, columns[1] - columns[0], bottom - top).data;
        let found = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] > 60) found++;
        return found;
      };
      pen.drawImage(picture, 0, 0, W, H);
      const bare = count();
      const source = getComputedStyle(plate).backgroundImage.match(/url\("?(.*?)"?\)$/)?.[1];
      if (!source) return { bare, covered: bare, plate: null };
      const image = new Image(); image.src = source; await image.decode();
      const scale = W / artwork.clientWidth;
      pen.drawImage(image, plate.offsetLeft * scale, plate.offsetTop * scale, plate.offsetWidth * scale, plate.offsetHeight * scale);
      return { bare, covered: count(), plate: [plate.offsetLeft, plate.offsetTop, plate.offsetWidth, plate.offsetHeight], position: getComputedStyle(plate).position };
    });

    for (const [cover, spec] of Object.entries(COVERS)) {
      console.log('cover-customer-block: ' + cover);
      await show({ ...spec.form, custName: NAMES.short, custAddress: ADDRESSES.short });
      const first = await measure();
      check(cover + ': shows its own picture', () => assert.ok(first.picture.includes(spec.picture), first.picture));
      const ink = await bakedInk();
      check(cover + ': the plate hides every baked icon, label and colon', () => {
        assert.ok(ink.bare > 1500, 'the search sees the baked rows in the bare picture: ' + ink.bare);
        assert.equal(ink.covered, 0, 'baked pixels still showing under the plate');
        assert.equal(ink.position, 'absolute');
      });
      check(cover + ': five rows in three straight columns, left of the old ones', () => {
        assert.deepEqual(first.rows.map(r => r.label.text), ['Location', 'System Size', 'Proposal No.', 'Date', 'System Type']);
        const labels = first.rows.map(r => r.label.left), colons = first.rows.map(r => r.colon.left), values = first.rows.map(r => r.value.ink.left);
        for (const column of [labels, colons, values]) assert.ok(Math.max(...column) - Math.min(...column) < 0.6, 'column not straight: ' + column.map(v => v.toFixed(1)));
        // before: labels began at 11.7 %, colons at 22.2 %, values at 22.9 % of the page width
        assert.ok(labels[0] < first.W * 0.110 && colons[0] < first.W * 0.208 && values[0] < first.W * 0.215, 'columns moved left');
        assert.ok(first.rows.every(r => r.icon.right < r.label.left - 3 && r.label.right < r.colon.left - 2 && r.colon.right < r.value.ink.left), 'icon, label, colon, value do not touch');
        assert.ok(first.rows.every(r => /Poppins/.test(r.label.family)), 'all five labels in one typeface');
        assert.ok(new Set(first.rows.map(r => r.label.size.toFixed(2))).size === 1 && new Set(first.rows.map(r => r.value.size.toFixed(2))).size === 1, 'one label size, one value size');
      });
      check(cover + ': a short proposal keeps the even row pitch', () => {
        const tops = first.rows.map(r => r.band.top);
        for (let i = 1; i < tops.length; i++) assert.ok(Math.abs(tops[i] - tops[i - 1] - first.pitch) <= 1, 'pitch ' + tops.map(v => v.toFixed(1)));
        assert.equal(first.name.lines, 1);
        assert.ok(first.name.size > 22.5, 'name at full size: ' + first.name.size);
        assert.ok(first.rows.every(r => r.value.lines === 1 && r.value.size > 11.5), 'values at full size on one line');
      });

      for (const [nameKey, addressKey] of CASES) {
        const label = cover + ' / ' + nameKey + ' name, ' + addressKey + ' address';
        await show({ ...spec.form, custName: NAMES[nameKey], custAddress: ADDRESSES[addressKey], propRef: nameKey === 'huge' ? 'KTM/COMMERCIAL/2026/SOLAR/0123456789' : 'KTM/2026/Solar/084' });
        const m = await measure();
        check(label + ': everything fits, in order, above the gold strip', () => {
          assert.ok(m.name.fits && !m.name.clamp, 'name overflows its box or is cut');
          for (const row of m.rows) assert.ok(row.value.fits && !row.value.clamp, row.label.text + ' overflows its box or is cut');
          assert.ok(m.name.ink.bottom <= m.rows[0].band.top + 8, 'name ends before the first row: ' + m.name.ink.bottom.toFixed(1) + ' vs ' + m.rows[0].band.top);
          assert.ok(m.name.ink.bottom < m.rows[0].value.ink.top - 4 && m.name.ink.bottom < m.rows[0].label.top - 4, 'name clear of the Location row');
          for (let i = 1; i < m.rows.length; i++) assert.ok(m.rows[i].band.top >= m.rows[i - 1].band.bottom - 1, 'rows overlap at ' + i);
          for (const row of m.rows) assert.ok(row.value.ink.top >= row.band.top && row.value.ink.bottom <= row.band.bottom, row.label.text + ' leaves its row');
          const last = m.rows[m.rows.length - 1].band.bottom;
          assert.ok(last <= m.floor + 1, 'block ends at ' + last.toFixed(1) + ', allowed ' + m.floor.toFixed(1));
          assert.equal(m.rules.length, m.rows.length);
          m.rules.forEach((y, i) => assert.ok(Math.abs(y - m.rows[i].band.bottom) <= 1, 'rule ' + i + ' under its row'));
        });
        check(label + ': no text reaches the photo', () => {
          const nameEdge = edgeAt(m.edge, m.name.ink.top, m.name.ink.bottom);
          assert.ok(m.name.ink.right <= nameEdge - 4, 'name ' + m.name.ink.right.toFixed(1) + ' vs edge ' + nameEdge.toFixed(1));
          for (const row of m.rows) {
            const limit = edgeAt(m.edge, row.value.ink.top, row.value.ink.bottom);
            assert.ok(row.value.ink.right <= limit - 4, row.label.text + ' ' + row.value.ink.right.toFixed(1) + ' vs edge ' + limit.toFixed(1));
          }
        });
        if (nameKey !== 'huge') check(label + ': still readable', () => {
          // before: a 65-character address was set at 6.5 px, a two-line name at 15.7 px on the Location row
          assert.ok(m.rows[0].value.size >= 9.4, 'address ' + m.rows[0].value.size.toFixed(2) + ' px');
          assert.ok(m.rows[0].value.lines <= 3, 'address lines ' + m.rows[0].value.lines);
          assert.ok(m.name.size >= (nameKey === 'long' ? 14 : 19.5), 'name ' + m.name.size.toFixed(2) + ' px');
          assert.ok(m.name.lines <= 2);
          assert.ok(m.rows.slice(1).every(r => r.value.size > 11.5), 'the other values keep their size');
        });
        if (nameKey === 'two') check(label + ': the name breaks between words where it can', () => {
          assert.equal(m.name.lines, 2);
        });
      }
    }

    console.log('cover-customer-block: lengths nobody should type');
    for (const [cover, spec] of Object.entries(COVERS)) {
      await show({ ...spec.form, ...ABSURD });
      const m = await measure();
      check(cover + ': absurd lengths are cut with an ellipsis, the block keeps its place', () => {
        const texts = [m.name, ...m.rows.map(r => r.value)];
        // a cut text shows exactly the lines it is clamped to, at a size that can still be read
        for (const text of texts) {
          assert.ok(text.fits || text.clamp > 0, 'neither fits nor is cut: ' + text.text.slice(0, 30));
          if (text.clamp) {
            assert.equal(text.shown, text.clamp, 'shows its clamped lines exactly: ' + text.text.slice(0, 30));
            assert.equal(text.title, text.text, 'the full text stays in the title');
          }
        }
        assert.ok(m.name.clamp > 0 && m.rows[0].value.clamp > 0, 'name and address are cut');
        assert.ok(m.name.size >= 10.3, 'name ' + m.name.size.toFixed(2) + ' px');
        for (const row of m.rows) assert.ok(row.value.size >= 6.9, row.label.text + ' ' + row.value.size.toFixed(2) + ' px');
        // nothing leaves its place: name above the rows, each value inside its row, rows in order, above the strip
        assert.ok(m.name.rect.bottom <= m.rows[0].band.top + 1, 'name ends at ' + m.name.rect.bottom.toFixed(1) + ', first row at ' + m.rows[0].band.top);
        for (let i = 1; i < m.rows.length; i++) assert.ok(m.rows[i].band.top >= m.rows[i - 1].band.bottom - 1, 'rows overlap at ' + i);
        for (const row of m.rows) assert.ok(row.value.rect.top >= row.band.top - .5 && row.value.rect.bottom <= row.band.bottom + .5, row.label.text + ' leaves its row');
        assert.ok(m.rows[m.rows.length - 1].band.bottom <= m.floor + 1, 'block ends at ' + m.rows[m.rows.length - 1].band.bottom.toFixed(1) + ', allowed ' + m.floor.toFixed(1));
        // and nothing reaches the photo
        for (const text of texts) assert.ok(text.rect.right <= edgeAt(m.edge, text.rect.top, text.rect.bottom) - 4, 'reaches the photo: ' + text.text.slice(0, 30));
      });
    }
    await show({ customerType: 'residential', custName: NAMES.short, custAddress: ADDRESSES.short });
    const back = await measure();
    check('after an absurd proposal a short one is set as if nothing had happened', () => {
      assert.ok(back.name.size > 22.5 && back.name.lines === 1 && !back.name.clamp);
      assert.ok(back.rows.every(r => r.value.size > 11.5 && r.value.lines === 1 && !r.value.clamp && r.value.fits));
      const tops = back.rows.map(r => r.band.top);
      for (let i = 1; i < tops.length; i++) assert.ok(Math.abs(tops[i] - tops[i - 1] - back.pitch) <= 1);
    });

    console.log('cover-customer-block: system type and additional systems');
    await show({ customerType: 'residential', custName: NAMES.short, custAddress: ADDRESSES.short, coverSystemType: 'none' });
    let m = await measure();
    check('System Type hidden: four rows, four rules', () => {
      assert.equal(m.rows.length, 4);
      assert.equal(m.rules.length, 4);
    });
    await show({ customerType: 'commercial', custName: NAMES.two, custAddress: ADDRESSES.long, coverSystemType: 'Hybrid Rooftop Solar + BESS with Leak-Proof Roof and Rainwater Harvesting' });
    m = await measure();
    check('a long custom System Type wraps inside its row, clear of the photo', () => {
      const row = m.rows[4];
      assert.ok(row.value.fits && row.value.lines >= 2 && row.value.size >= 8.4, JSON.stringify([row.value.lines, row.value.size]));
      assert.ok(row.value.ink.right <= edgeAt(m.edge, row.value.ink.top, row.value.ink.bottom) - 4);
      assert.ok(row.band.bottom <= m.floor + 1);
    });
    await show({ customerType: 'commercial', custName: NAMES.short, custAddress: ADDRESSES.short, systemEnabled: true, systemTemplate: 'weatherproof', systemWaterEnabled: true, systemAreaM2: '100', systemWaterRainMm: '800', bessEnabled: true, bessCapacity: '10', bessPower: '5' });
    m = await measure();
    check('leak-proof roof, rainwater and battery on: no additional-scope line, System Type says it', () => {
      assert.equal(m.scopeLeft, false);
      assert.match(m.rows[4].value.text, /Leak-Proof/);
      assert.ok(/is-leakproof-cover/.test(m.classes));
    });

    console.log('cover-customer-block: Document Studio');
    await show({ customerType: 'residential', custName: NAMES.short, custAddress: ADDRESSES.short });
    const words = await page.evaluate(() => DocumentStudio.scan(document.getElementById('pageCover'), 'pageCover').texts.map(t => ({ key: t.key, label: t.label, locked: t.locked })));
    check('the fact rows are page furniture: listed, not editable', () => {
      for (const text of ['Location', 'System Size', 'Proposal No.', 'Date', 'System Type']) {
        const found = words.filter(w => w.label === text);
        assert.equal(found.length, 1, text + ' listed once');
        assert.ok(found[0].locked, text + ' is locked');
      }
      assert.ok(words.filter(w => w.label === ':').every(w => w.locked));
    });
    check('the editable cover caption keeps the key saved wording is stored under', () => {
      const caption = words.find(w => w.label === 'Est. Annual Savings');
      assert.ok(caption && !caption.locked);
      assert.equal(caption.key, 'div:nth-of-type(1) > div:nth-of-type(1) > span:nth-of-type(8)::0');
    });
    console.log('cover-customer-block: zoom, repeated renders, a picture that is not one of the five');
    await show({ customerType: 'residential', custName: NAMES.two, custAddress: ADDRESSES.huge });
    const wide = await measure();
    /* The first layout of new texts measures hidden copies of them (a host element comes and
       goes); a render with the same texts must take the answer it already has. Measuring on
       every keystroke-render is what made typing slow in the first build of this block. */
    const repeat = await page.evaluate(() => {
      const artwork = document.querySelector('#pageCover .ktm-cover__artwork');
      let changes = 0;
      const watch = new MutationObserver(records => { changes += records.length; });
      watch.observe(artwork, { childList: true });
      Render.renderAll();
      changes += watch.takeRecords().length;
      const same = changes;
      document.getElementById('custAddress').value += ' x';
      Render.renderAll();
      changes += watch.takeRecords().length;
      watch.disconnect();
      return { same, fresh: changes - same };
    });
    check('a render with unchanged texts does not measure again; changed texts do', () => {
      assert.equal(repeat.same, 0, 'unchanged render touched the artwork ' + repeat.same + ' times');
      assert.ok(repeat.fresh >= 2, 'changed text was measured');
    });
    await show({ customerType: 'residential', custName: NAMES.two, custAddress: ADDRESSES.huge });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => { Render.fitPages(); Render.renderAll(); });
    const narrow = await measure();
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.evaluate(() => { Render.fitPages(); Render.renderAll(); });
    check('a phone-width preview shows the same block, only smaller', () => {
      const brief = m => JSON.stringify([m.name.size.toFixed(2), m.name.lines, ...m.rows.map(r => [r.value.size.toFixed(2), r.value.lines, Math.round(r.band.top), Math.round(r.band.bottom)])]);
      assert.equal(brief(narrow), brief(wide));
    });
    const other = await page.evaluate(() => {
      const picture = document.getElementById('coverArtwork'), plate = document.getElementById('v_coverFactsPlate');
      const shown = () => getComputedStyle(plate).display !== 'none';
      const known = shown();
      // render.js sets the picture on every render, so a foreign one is put in after it
      picture.setAttribute('src', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1cAAAAASUVORK5CYII=');
      document.dispatchEvent(new CustomEvent('qs:rendered'));
      const foreign = shown(), rows = [...document.querySelectorAll('#pageCover .cover-fact')].filter(row => row.getClientRects().length).length;
      Render.renderAll();
      return { known, foreign, rows, back: shown() };
    });
    check('the plate is drawn only over the five pictures it was measured from', () => {
      assert.deepEqual(other, { known: true, foreign: false, rows: 4, back: true });
    });
    check('no page errors', () => assert.deepEqual(errors, []));
  } finally {
    await browser.close();
  }
  console.log(`\ncover-customer-block: ${pass} passed, ${fail} failed`);
  if (fail) process.exitCode = 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
