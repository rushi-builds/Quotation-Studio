# Customer-category cover photographs

Only page 1's photographic background changes with `customerType`:

- Residential or unknown category: original `cover-editable-background.png`, unchanged.
- Commercial: premium office campus with rooftop solar.
- Industrial: modern solar-roof factory/logistics facility.
- RWA: apartment community with shared rooftop solar.

The approved navy panel, logo, gold border, text placement, upper-right slogan, KPI/footer structure and live text overlays are retained. Other pages and all calculations remain unchanged. Photos are illustrative AI-generated concepts, not evidence of actual installed projects; their alt text identifies this.

`renderCover()` derives the asset directly from existing customer type. No new saved fields or migration are required. Reload, read-only Customer View and detailed PDF snapshots retain the appropriate category. Selecting Residential restores the original PNG. The full Detailed Proposal retains the first-page-only image change. The subsequently expanded five-page Power Proposal also uses the matching category scene in its own overview.

## Assets and reproduction

Run `python scripts/build-category-covers.py` with Pillow installed. It reads the original cover without modifying it, masks only the photo region, retains the top slogan/sky and blends into the generated scene. The JPEG scene sources are committed for reproducibility.

The generated photographs are 784×1360 pixels. Final WebP covers are **2926×4096**, high-quality resampled compositions, not native-4K photography. Compressed covers are approximately 1.5 MB each; only the selected cover is requested. These dimensions do not change the existing PDF capture scale or page size.

## Leak-proof cover

When the additional system is the leak-proof solar roof (`systemTemplate: 'weatherproof'`, system included) and no cover has been uploaded for the proposal, page 1 shows `cover-leakproof-background.webp` instead of the customer-category cover - one picture for all four customer types. Switching the system off brings the category cover back. The rule is in `assets/js/document-studio.js`. It stands back when a proposal's page-image map holds its own entry for `coverArtwork`; no control in the builder writes that entry today, and the render step (`renderCover` in `render.js`) then shows the category cover, not the stored picture.

Since 2026-12-12 the picture is the owner's own: a glass-walled rooftop restaurant under a single-slope solar roof with eave gutter and downpipes, in falling monsoon rain, with water running off the roof into the gutter. (The owner's first upload that day showed the same building under an overcast sky; the second, with the rain, replaced it the same day.) The owner supplied it as a complete cover mock (1086×1448), kept byte for byte as `scripts/cover-leakproof-scene.png`. Only the photo window of that mock is used. The mock itself cannot be the cover file: its proportions differ from the page (0.750 against 0.714), and its logo and wording are redrawn copies, while the page lays the customer's name, location, size and date over the approved artwork by position.

`python scripts/build-leakproof-cover.py` (Pillow, numpy, opencv-python-headless) composes the cover:

- Everything outside the photo window is the approved `cover-editable-background.png`, enlarged exactly as for the category covers - panel, logo, headline, gold lines, KPI strip and footer are that file's pixels. Checked on the built master: outside the window, no pixel differs from the enlarged template.
- The picture fills the window at one scale on both axes (2.872×, just enough to fill it), so nothing in it is stretched. The window's three edges and the gold strip are measured on the template; the mock's own chevron is measured too, so none of its panel is used. Every mock draws its chevron a few pixels elsewhere (the two uploads differ by up to 15 px), so these constants are re-measured for each new picture.
- The mock's slogan is removed and the template's lettering is set on the new sky. Where the mock's letters stood, the filled sky is given the grain of the clean sky one line above or below, so the rain does not stop in a calm patch behind the wording.

The result is **2926×4096**, WebP quality 90, about 0.89 MB. It is an enlargement of a 1086-pixel-wide original, not native 4K: fine at screen and A4 size, soft when zoomed far into a PDF. A larger original gives a sharper cover - replace the scene file, re-measure the edge constants at the top of the script if its chevron sits elsewhere, and run the script again.

**Cache tag.** Images are sent with a one-day cache lifetime (`vercel.json`, and the `_headers` written by `platform/cloudflare/sync-public.js`), so a new picture under the old URL keeps showing the old picture for up to a day. The cover is therefore requested as `cover-leakproof-background.webp?v=<first 12 characters of the file's sha256>`. The script prints the tag. After a rebuild, put it in `leakproofCoverSrc` in `document-studio.js` and raise the `document-studio.js?v=` tag in `quotation.html`, `portal.html` and `share.html`. `qa/system-text-context.test.cjs` derives the expected URL from the committed file and fails while the two disagree; it also checks that the artwork loads at 2926×4096 for every customer type.

## Customer block: live fact rows

Since 2026-12-13 the block under "A DEDICATED PROPOSAL FOR" is drawn by the page, not by the picture: the customer name and five rows - Location, System Size, Proposal No., Date, System Type - each with its icon, label, colon and value. Before that, the first four rows were pixels in every cover picture, so they could not move: a long address was shrunk to an unreadable size on one or two lines, and a two-line name sat on the Location row.

**How the baked rows are hidden.** The pictures are not changed. Each one gets a *plate*: a small see-through image, laid over the picture, that paints panel colour over the baked icons, labels and colons and nothing else. The five plates and the rules for the live rows are in `assets/css/document-studio.css` (the plates in the generated block at its end, about 12 kB). They travel in one file on purpose: pictures are cached for a day under their URL and are named in `render.js`, so a changed picture could meet old markup for a day; a stylesheet and its rows cannot be out of step. `syncCoverSystemType()` hides the plate over any picture that is not one of the five.

**Rebuilding the plates.** `python qa/build-cover-facts-plate.py` (Pillow, numpy, opencv-python-headless) measures each picture and rewrites the generated block: the plate, and the photo's left edge (`--cf-tip-x`, `--cf-tip-y`, `--cf-rise`, `--cf-fall`), which the values must stay clear of. Run it after any change to a cover picture, then raise the `document-studio.css?v=` tag in `quotation.html`, `share.html`, `portal.html` and `power-preview.html`. `--check` fails if the block in the stylesheet is not what the script would build; `--proof DIR` writes before/after crops. A sixth cover needs an entry in `COVERS` in the script; in `syncCoverSystemType()` its `.is-<name>-cover` class and its file name in the list of pictures that get a plate; and its `--cf-name-y / --cf-top / --cf-pitch / --cf-bottom` line next to the others in the stylesheet.

**Columns.** Icon 6.8 %, label 10.5 %, colon 20.1 %, value 21 % of the page width - about 2 % further left than the baked rows were, which is what gives a value its width. A value ends 1.1 % before the photo's edge at its own height.

**How long texts make room** (`layoutCoverFacts()` in `assets/js/document-studio.js`):

1. A text that fits on one line at full size is never shrunk (name 23.2 px, values 12 px at the page's 794 px width).
2. A longer text wraps before it shrinks much: the name to two or three lines, the address to as many as six, the other values to two, System Type to three. A taller name or row pushes the rows below it down.
3. If the block would reach the gold strip, it gives way in this order: the row pitch tightens (to 85 %), then the values get smaller, then the name. Type never goes below 10.4 px for the name and 7 px for a value.
4. Only if that is still not enough - lengths nobody should type - the text with the most lines loses one line at a time and ends with an ellipsis. The full text stays in the element's `title`.

What that gives on the residential cover with a one-line name: a 65-character address at 10.4 px on three lines, 99 characters at 8.9 px on four, 123 characters at 8.8 px on five - whole. The commercial picture has its heading 2.5 % lower, so its block is one row shorter: the same 123 characters come out at 8.4 px, and at 7 px under a two-line name.

The layout measures hidden copies of the texts once per change of text, picture or typeface and keeps the answer; a render with unchanged texts only re-applies it. `qa/cover-customer-block.test.cjs` checks this, because measuring on every render made typing slow in the first build.

**What the cover no longer shows.** The separate "ADDITIONAL SCOPE" line under the block is gone (owner's request, 2026-12-13): it repeated the System Type row in the cover's smallest type. Three things were shown only there and are now absent from page 1: "Rainwater harvesting", the name of a `custom` additional system, and "Battery Energy Storage" when System Type is set by hand or hidden. With System Type on Auto the battery still shows ("... + BESS"). All three remain on the inner pages. `render.js` still looks for the old element and finds none; that is intended.

**Known limits.** In the PDF's fallback renderer (html2canvas, used only when the browser refuses to draw a page natively) a cut text ends at the line boundary without the ellipsis. The residential and leak-proof pictures carry a slightly darker rectangle (2.6 of 255 levels) from 22.9 % of the width rightwards in rows 1 to 3 - it is in the pictures, was there before, and is not visible at normal contrast; the values now start 2 % to its left.

## Validation

`qa/cover-customer-block.test.cjs` (browser suite) draws all five covers with short, long and absurd names and addresses and checks: no baked ink shows through the plate, three straight columns, every text fits or is cut with an ellipsis, nothing reaches the photo or the gold strip, a short proposal keeps the even row pitch, the block is the same at phone width, and every visible label is editable in Document Studio. `qa/cover-system-type.test.cjs` (offline) checks the row rules in the stylesheet.

`qa/category-cover.test.cjs` verifies all four categories, loaded asset dimensions, unchanged images on other pages, live generation values, print/raster capture of each cover, save/reload, Customer View, an actual 15-page detailed PDF, unknown-category fallback and mobile overflow. It also verifies that the original residential file is not modified during the test.

Existing cover-sync, opening-pages and RWA browser regressions pass. Finance suite: 82 passed, zero failed. Source inspection confirms no changes to finance code, CSS, or other-page imagery.
