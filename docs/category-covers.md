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

## Validation

`qa/category-cover.test.cjs` verifies all four categories, loaded asset dimensions, unchanged images on other pages, live generation values, print/raster capture of each cover, save/reload, Customer View, an actual 15-page detailed PDF, unknown-category fallback and mobile overflow. It also verifies that the original residential file is not modified during the test.

Existing cover-sync, opening-pages and RWA browser regressions pass. Finance suite: 82 passed, zero failed. Source inspection confirms no changes to finance code, CSS, or other-page imagery.
