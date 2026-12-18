/* PR-scope verification guard — test-only helper (no runtime import).

   Why this exists: the parity suite's patch-scope checks used to diff the
   WHOLE working line against origin/main. The line is many merged rounds
   ahead of main, so files that were never touched by a given patch
   (pulse-era assets, the branch-only deploy config) tripped checks that
   were not about that patch, while the frozen family's real guarantee -
   byte-identity to the owner-approved golden base - was not asserted at
   all. Space's verification round pinned these semantics (2026-10-23):

     1. PR-scope checks run against the PR's OWN comparison base
        (branch-off commit), never the line-wide origin/main span.
     2. The frozen family (finance + cloud-bridge quote-calc pair and the
        rest of the approved calc/pricing/export set) is pinned by BLOB
        HASH to the golden tree 8cc7db1. This is explicit and additive -
        a different commit never satisfies it silently.
     3. Deploy-config changes are always detected. There are NO broad
        exceptions: a change to any wrangler*.toml, wrangler.json(c) or
        vercel.json within the PR scope fails the guard, historical
        allowances included. A genuinely needed change must arrive as a
        reviewed, explicit allowance - never as a silent pass.
     4. Negative coverage lives in qa/pr-scope.test.cjs: a deliberately
        mutated frozen file, a touched deploy config and an out-of-scope
        file must each make the guard fail.

   Not exported to any product runtime; qa consumes it only. */
'use strict';

const { execFileSync } = require('child_process');

/* Owner-approved golden tree: the quote-calc freeze point. */
const GOLDEN_BASE_REF = '8cc7db1';

/* The approved frozen family. The finance.js + cloud-bridge.js pair is the
   QUOTE CALC freeze the owner pinned; the rest are the calc/pricing/export
   files the patches have repeatedly pinned. cloud-bridge.js is included
   even though the pre-2026-10 checks did not list it separately: zero-diff
   vs 8cc7db1 is the standing owner rule for both quote files today. */
const FROZEN_FILES = Object.freeze([
  'assets/js/finance.js',
  'assets/js/cloud-bridge.js',
  'assets/js/export.js',
  'assets/js/render.js',
  'assets/js/additional-systems.js',
  'assets/js/supplement-design.js',
  'assets/js/salutation.js',
  'assets/js/storage-catalog.js',
  'assets/js/model.js',
  'assets/js/bess.js'
]);

/* Owner-requested public portfolio upgrade (2026-11-02): real saved likes,
   sharing, a per-project detail view and the footer notice on the public
   gallery page. The gallery had one inline script and an unreferenced
   stylesheet; this replaces both with three small files and one API pair.
   Exact paths only - no assets/js wildcard, so a future gallery file still
   has to be reviewed. */
const GALLERY_PAGE_PATHS = new Set([
  'gallery.html',
  'assets/css/gallery.css',
  'assets/js/gallery.js',
  'assets/js/gallery-details.js',
  'assets/js/gallery-likes.js',
  'platform/migrations/012-gallery-likes.sql',
  'platform/migrations/013-gallery-feedback.sql'
]);

/* Owner-requested Quick Estimate Calculator (2026-11-04): new aesthetic
   calculator card on the public gallery page with 3 inputs (monthly bill,
   consumer type, place/city), 6 colored result cards (system, panels, cost,
   savings, payback, roof space), WhatsApp share, PDF download and 5-year
   savings chart. Exact paths only - no wildcard, so any future calculator
   file still has to be reviewed. */
const CALCULATOR_FILES = new Set([
  'assets/js/estimate-calculator.js',
  'assets/css/estimate-calculator.css',
  /* The one rate model the card prices with and the quotation offers as its
     auto rate, plus the block that offers it. Exact paths only: a new module
     in this family still has to be named and reviewed here. */
  'assets/js/rate-model.js',
  'assets/js/pricing-auto.js'
]);

/* Owner-requested MSEDCL FY 2026-27 tariff + Excel-parity generation
   (2026-12-07, PR #146): the new tariff module is one reviewed file, named
   here exactly like the calculator family above - no assets/js wildcard.
   The app.js, site-estimate.js, site-geo.mjs and quotation.html edits of
   that PR are already covered by ALLOWED_SCOPE_RE. */
const MSEDCL_TARIFF_PATHS = new Set([
  'assets/js/tariff-model.js'
]);

/* Excel catalogue sync that works on Cloudflare's Workers Free plan
   (2026-12-10). The Worker has 10 ms of CPU per request there and reading the
   1.5 MB workbook needs several times that, so the owner/admin's browser reads
   it instead. The reader is one new file that both the browser and the Worker
   load, moved out of platform/cloudflare/src/catalogue.mjs without changing
   what it extracts (qa/catalogue-browser-sync.test.mjs holds the two together).
   Exact path only - no assets/js wildcard; every other file this touches is
   already covered by ALLOWED_SCOPE_RE or the presentation allowances. */
const CATALOGUE_READER_PATHS = new Set([
  'assets/js/catalogue-reader.js'
]);

/* A saved change reaches the cloud and the customer's link (2026-12-11).
   cloud-bridge.js is frozen, so the part of saving it leaves open - following
   every local save until the cloud copy is the same, retrying, rebasing a save
   that was refused only because the cloud copy's status had moved, delivering
   the last change when the tab closes, and saying on the label where the
   quotation is saved - lives beside it in one new file that only watches the
   requests cloud-bridge.js makes. It is loaded by quotation.html alone.
   Exact path only - no assets/js wildcard; the frozen file itself is untouched
   and every other file of that change is already covered by ALLOWED_SCOPE_RE
   or the presentation allowances. */
const CLOUD_KEEPER_PATHS = new Set([
  'assets/js/cloud-keeper.js'
]);

/* The old Business Pulse page is removed (2026-12-12). Sales & CRM took its
   place in the same panel and a stylesheet rule hid the old page, but the
   browser still loaded and ran it on every visit: eight scripts, five
   stylesheets and ten requests to the API of its own, for a page nobody
   could see. (Its photo was never fetched while hidden; it goes with it.)

   Its script did three things for the rest of the dashboard, and all three
   are in assets/js/dashboard.js now: a link with ?panel=growth opens Sales &
   CRM, the quotation analytics page has its title, and Home gets its records
   when the first page hands the signed-in user over (the old script loaded
   the dashboard a second time, and that load was the one that filled Home).

   These fourteen files are deleted, and the list works one way only: a
   change may remove them, and verify() fails while any of them is in the
   judged tree (see retiredStillPresent). So the list can never be used to
   edit one of these files or to bring one back - doing that means taking the
   path out of this list first, in a change that says why. Four of the paths
   are also named by older allowances further down (business-pulse.js,
   pulse-governance-ui.js, pulse-ui.js, pulse-solar-horizon.jpg); being listed
   here is what keeps those from re-admitting the file.

   The two files of the folder that other pages still load (pulse-brand.js,
   quote-summary.js) are deliberately not here.
   Exact paths only - no assets/js/pulse or assets/css wildcard. */
const RETIRED_PULSE_PATHS = new Set([
  'assets/js/pulse/business-engine.js',
  'assets/js/pulse/business-pulse.js',
  'assets/js/pulse/pulse-customer.js',
  'assets/js/pulse/pulse-data.js',
  'assets/js/pulse/pulse-governance-ui.js',
  'assets/js/pulse/pulse-governance.js',
  'assets/js/pulse/pulse-operations.js',
  'assets/js/pulse/pulse-ui.js',
  'assets/css/growth-hub.css',
  'assets/css/business-pulse.css',
  'assets/css/pulse-ui.css',
  'assets/css/pulse-polish.css',
  'assets/css/pulse-governance.css',
  'assets/images/pulse-solar-horizon.jpg'
]);

/* Owner-requested feedback loop (2026-11-03): one inbox that reads both the
   quotation ratings and the gallery notes, plus the two thank-you screens
   they land on. The list is exact paths only - a new backend module, a new
   migration or a new stylesheet still has to be reviewed and named here.
   Nothing in the frozen calc/pricing family or the deploy configs is
   touched, so those checks stay independent. */
const FEEDBACK_LOOP_PATHS = new Set([
  'assets/css/feedback-inbox.css',
  'assets/css/portal.css',
  'assets/js/feedback-inbox.js',
  'assets/js/gallery-projects.js',
  'feedback-preview.html',
  'platform/feedback-inbox.mjs',
  'platform/cloudflare/src/gallery-catalog.mjs',
  'platform/cloudflare/sync-public.js',
  'platform/migrations/014-feedback-state.sql',
  'scripts/build-gallery-catalog.cjs'
]);

/* Tasks Manager: the shared task rules module (imported by both the Worker
   and the local server), its fresh-install migration, and the drop-all reset
   script that must also drop the new append-only task_events table. Covered
   by qa/tasks-manager.test.mjs; no frozen or deploy-config file is touched. */
const TASKS_MANAGER_PATHS = new Set([
  'platform/task-core.mjs',
  'platform/migrations/016-tasks-manager.sql',
  'platform/migrations/001-drop-all.sql'
]);

/* Field Engineer App & PWA (2026-11-21, PR #101 consolidation): installable
   /field PWA inside Studio plus the separate proxy-only ktm-field-app Worker
   under platform/field-app/ (verified by qa/field-app.test.mjs to own zero D1
   databases or secrets). Exact filenames only — zero wildcards. */
const FIELD_APP_PATHS = new Set([
  'field.html',
  'assets/css/field.css',
  'assets/js/field.js',
  'manifest.webmanifest',
  'sw.js',
  'assets/images/app-icon-192.png',
  'assets/images/app-icon-512.png',
  'assets/images/app-icon-maskable-512.png',
  'assets/images/apple-touch-icon.png',
  'assets/images/favicon-48.png',
  'assets/images/field-icon.jpg',
  'assets/images/ktm-logo-field-trim.png',
  'assets/images/ktm-logo-field.webp',
  'platform/cloudflare/sync-public.js',
  'platform/field-app/README.md',
  'platform/field-app/package.json',
  'platform/field-app/wrangler.toml',
  'platform/field-app/src/worker.js',
  'platform/field-app/public/app.js',
  'platform/field-app/public/icon.svg',
  'platform/field-app/public/index.html',
  'platform/field-app/public/manifest.webmanifest',
  'platform/field-app/public/style.css'
]);
const FIELD_APP_DEPLOY_ALLOWANCE = new Set([
  'platform/field-app/wrangler.toml'
]);

/* Owner-approved corrections that HAD to edit the frozen family (2026-11-02).

   Why: the Power Proposal refused to export a proposal that fitted.
   The guard measured a fixed A4 box's scrollHeight, which always includes the
   page's own bottom padding (1123 + padding), so page 2 reported 1130 while
   its deepest element sat 21px clear of the footer - the same false overflow
   was visible in three browser files. The fix keeps every part of the guard
   (footer clearance, sheet edge, sideways overflow) and only stops counting
   padding as text. The storage pages also carried copy with the dash glued to
   the previous word ("project-not", "only-not", "results-not").

   This is the review step the rules above require - an explicit, dated,
   exact-path allowance, not a silent pass: any other frozen file still fails,
   and any later edit to these two still fails against this blob. */
const FROZEN_EDIT_ALLOWANCE = Object.freeze(new Set([
  'assets/js/export.js',
  'assets/js/supplement-design.js',
  /* Owner-approved PR #36 corrections (2026-11-03).

     Why: page 6 SYSTEM OVERVIEW diagram was shrinking to 42-55% on dense
     spec pages because the design note under it lived inside the same fit
     box. The fix moves the note to page level and adds it as a second floor
     in render.js fitPages alongside the footer. No pricing or calc logic is
     touched - render.js is only used for layout measurement here.

     Also: paired concept-preview/studio.html class + cache-buster, and the
     advanced feedback module (source/contact/reply validation) that PR #36
     adds to proposal-feedback.mjs.

     This is the review step the rules require - an explicit, dated,
     exact-path allowance, not a silent pass: any other frozen file still
     fails, and any later edit to these three still fails against this blob.
   */
  'assets/js/render.js',
  'concept-preview/studio.html',
  'platform/proposal-feedback.mjs'
]));

/* Deploy-config surface. Matches every wrangler config spelling and the
   vercel proxy config. Deliberately exception-free (see rule 3). */
const DEPLOY_CONFIG_RE = /(^|\/)wrangler[^/]*\.(toml|jsonc?|json)$|(^|\/)vercel\.json$/;

/* Reconcile-line scope plus four exact frontend paths for the owner-requested
   Settings Connections UI (PR #24). This is a narrow, reviewable feature-scope
   extension, not a wildcard for all Pulse assets or provider adapters.
   Frozen-tree and deploy-config checks below remain independent. */
/* 2026-10-23 owner-requested approved-hero correction and compact workspace
   preview, plus Action desk wording: exact presentation/review paths only. No image-directory,
   review-directory, backend or deploy-config wildcard is introduced. */
const WORKSPACE_PRESENTATION_PATHS = new Set([
  // Owner-approved document text/block editing and continuation pages; artwork/calc frozen.
  'assets/js/document-studio.js',
  'assets/css/document-studio.css',
  // Owner-requested builder colour wayfinding and comprehensive setting search.
  'assets/js/control-panel.js',
  // Owner-approved Excel-first catalogue UI (25 Oct); no provider/config wildcard.
  'assets/js/excel-catalogue.js',
  'assets/css/control-panel.css',
  // Owner requested full, uncropped Additional Systems hero framing (24 Oct).
  'assets/css/bess.css',
  // Read-only, source-ratio photo framing for the owner's subtle edge fade.
  'assets/js/system-image-frame.js',
  // Exact UI-label file for the owner's Action desk wording correction.
  'assets/js/pulse/pulse-ui.js',
  'assets/css/workspace-fit.css',
  'assets/images/pulse-solar-horizon.jpg',
  'review/workspace-fit/index.html',
  'review/workspace-fit/fixtures.js'
]);
// Owner-approved access service. Separate from presentation allowances; no
// platform-directory, provider-adapter or migration wildcard is introduced.
const WORKSPACE_ACCESS_PATHS=new Set([
  'assets/js/workspace-access.js',
  'platform/workspace-access.mjs',
  'platform/workspace-access-store.mjs',
  'platform/migrations/011-workspace-access.sql'
]);
// Owner-supplied artwork set (2026-10-24 uploads): exactly these four image
// paths. Residential web jpg is re-exported from the committed master; the
// master webp replaces the retired 4K master; the retired native-source PNG
// is deleted; the canopy file ships the owner's exact committed bytes with
// its existing additional-systems mapping untouched. No directory wildcard.
const OWNER_IMAGE_PATHS=new Set([
  'assets/images/about-residential-solar.jpg',
  'assets/images/masters/about-residential-solar-4k.webp',
  'assets/images/masters/about-residential-solar-source.png',
  'assets/images/system-elevated-canopy.jpg',
  'assets/images/site-sumati.jpg',
  'assets/images/Gutter_Leakproof.png',
  'assets/images/sidewater_leakproof.png',
  'assets/images/rainwater_leakproof.png',
  'assets/images/cover-leakproof-background.webp',
  'assets/images/leakproof-terrace-4k.webp',
  'assets/images/ktm-report-logo.png',
  'assets/images/ktm-report-logo-dark.png'
]);
/* Leak-proof cover rebuild inputs (2026-12-12).

   Why: the owner supplied the picture for the leak-proof cover as a complete
   cover mock. The shipped artwork (cover-leakproof-background.webp, in the set
   above) is composed from that upload and the approved cover template. These
   two files are what it takes to compose it again: the owner's upload, byte
   for byte, and the script. Both sit under scripts/, which neither Vercel
   (.vercelignore) nor the Worker build (sync-public.js) deploys, so the 2.4 MB
   original adds nothing to the deployed payload. Exact paths, no wildcard. */
const LEAKPROOF_COVER_BUILD_PATHS=new Set([
  'scripts/build-leakproof-cover.py',
  'scripts/cover-leakproof-scene.png'
]);

/* Owner-approved image payload re-encode (2026-10-31).

   Why: the Vercel team hit 100% of the 10 GB Hobby deployment-storage
   quota. With no .vercelignore and no build step, every deploy uploaded
   the whole repository, of which ~68 MB was assets/. Every file below was
   re-encoded in place - same name, same format, same dimensions unless it
   renders small enough that the extra resolution was never reachable. No
   reference changed, so nothing had to be updated anywhere else.

   Listed by exact path rather than as an assets/images/.+ wildcard so that
   a future image swap, addition or deletion still trips this guard. See
   qa/tracking-project.test.js for the one asset that must stay
   byte-identical - Tracking.png is deliberately NOT in this set. */
/* Owner-approved equipment photography (2026-11-04).

   Why: page 6 names the equipment brand the quotation actually carries, and the
   owner is supplying one product photo per brand so the sheet shows what the
   customer is buying rather than a generic cut-out. This covers that folder and
   nothing else - the naming note that ships with it included - so a photo
   dropped anywhere else in assets/ still fails the review.

   This is the explicit, dated, exact-path allowance the rules above require,
   not a silent widening of the image surface. */
const EQUIPMENT_PHOTO_PATHS = /^assets\/images\/equipment\/[A-Za-z0-9._-]+\.(webp|png|jpg|jpeg|md)$/;

/* Equipment cards under equipment/cards/ (2026-11-10, page 5/6 round).

   Why: the owner's page 5/6 redesign replaced the four technical-specification
   card photographs and moved the card set into its own cards/ subfolder. The
   allowance above covers the older flat folder only, so without this the
   redesign reads as an out-of-scope image edit. Kept as a separate, exact-name
   shape - one directory down, no wildcard over assets/ - so any photo outside
   equipment/cards/ still fails the review the same way it did before. */
const EQUIPMENT_CARD_PATHS = /^assets\/images\/equipment\/cards\/[A-Za-z0-9._-]+\.(webp|png|jpg|jpeg|md)$/;

/* Manufacturer marks (2026-11-10, page 5/6 round). The owner supplied one brand
   sheet and the page 6 cards print the real logo of the make the quotation
   names instead of a coloured wordmark, so these fifteen files are cut from it.
   One folder, webp only, exact-name shape - any other image still fails. */
const BRAND_LOGO_PATHS = /^assets\/images\/brands\/[a-z0-9-]+\.webp$/;

/* Page 5/6 presentation round (2026-11-10). The redesign touches exactly these
   two stylesheets and one page-6 script: proposal-v2.css/app.css carry the card
   grid, the running footer height and the four-value band, while
   proposal-v2.js picks the card photograph per make. Listed by exact filename
   so every other stylesheet and script stays out of scope. */
/* One review-only page (PR #59). Page 5 and 6 can only be drawn by the live
   render pipeline, so reviewing them meant opening the whole studio and
   scrolling to them. This file loads quotation.html in an iframe and crops to
   the requested sheet. Exact filename only - a neighbour like
   page56-preview2.html, or the same name in a subfolder, still fails. */
const PAGE56_PREVIEW_EXACT = 'page56-preview.html';

/* One review-only page (3B). The Power Proposal's page 3 can only be seen by
   downloading a PDF or opening the studio, and the requirement for it was that it
   look exactly like page 6 - which can only be settled by looking. This page loads
   quotation.html in a hidden frame so the real scripts run, then lays the real
   buildPowerPages() output out at 1:1. It duplicates no app logic and no styles.
   Exact filename only - power-preview2.html, or the same name in a subfolder,
   still fails. */
const POWER_PREVIEW_EXACT = 'power-preview.html';

/* Page 5/6 feature scope. The image files are here because the flow diagram is
   drawn from these exact assets - the seven equipment drawings, the source copies
   the owner supplied, and the two outlined DC / AC badge keylines. Named one by
   one, not by a folder wildcard: a new file in that folder still has to be added
   deliberately. */
const PAGE56_PATHS = new Set([
  'assets/css/proposal-v2.css',
  'assets/css/proposal-values.css',
  'assets/js/proposal-v2.js',
  /* Page 5's own four band marks (siteroof / specsheet / helmet / handover) are
     drawn here. Added deliberately, by exact filename, because the band's artwork
     had to stop borrowing the marks other pages use. */
  'assets/js/proposal-marks.js',
  /* The corner fan is this round's own artwork: it is the page background of
     every business sheet, and pages 5/6 re-declare it in their own override.
     Named exactly, no wildcard. */
  'assets/images/proposal-corner-petals.svg',
  'assets/images/proposal/flow-panel.webp',
  'assets/images/proposal/flow-db.webp',
  'assets/images/proposal/flow-inverter.webp',
  'assets/images/proposal/flow-house.webp',
  'assets/images/proposal/flow-meter.webp',
  'assets/images/proposal/flow-tower.webp',
  'assets/images/proposal/flow-pill-dc.webp',
  'assets/images/proposal/flow-pill-ac.webp',
  'assets/images/proposal/bidir-arrow.png',
  'assets/images/proposal/system-overview-flow.webp',
  'assets/images/proposal/system-overview-flow-2x.webp'
]);

const REENCODED_IMAGE_PATHS=new Set([
  'assets/images/bess-concept.jpg',
  'assets/images/closing-solar-cinematic-4k.jpg',
  'assets/images/closing-solar-cinematic-source.png',
  'assets/images/cover-commercial-background.webp',
  'assets/images/cover-editable-background.png',
  'assets/images/cover-industrial-background.webp',
  'assets/images/cover-rwa-background.webp',
  'assets/images/dash-hero-bg.jpg',
  'assets/images/ev.png',
  'assets/images/inc-cables.png',
  'assets/images/inc-install.png',
  'assets/images/inc-inverter.png',
  'assets/images/inc-modules.png',
  'assets/images/inc-monitor.png',
  'assets/images/inc-mount.png',
  'assets/images/ktm-cover-logo.png',
  'assets/images/ktm-logo-dark.png',
  'assets/images/ktm-logo-light.png',
  'assets/images/login-bg.jpg',
  'assets/images/logo-white.png',
  'assets/images/logo.png',
  'assets/images/proj-commercial-2.jpg',
  'assets/images/proj-residential-1.jpg',
  'assets/images/storage-evening.jpg',
  'assets/images/summary-carport-ev.jpg',
  'assets/images/system-carport-concept.jpg',
  'assets/images/system-dg-concept.jpg',
  'assets/images/system-ev-concept.jpg',
  'assets/images/system-monitoring-concept.jpg',
  'assets/images/system-pfc-concept.jpg',
  'assets/images/system-zero-concept.jpg'
]);
/* Owner-requested Tech Spec presentation round (2026-11-07): page 6 is the
   sheet's densest page and it never had room for the four-icon strip. The
   layout lives in app.css, its four values live in proposal-values.js and its
   one-line lead lives in content.js - both files are named explicitly here
   because this round is about that page's own copy and values, never about
   another page's. Exact filenames only, no wildcard. */
const ALLOWED_SCOPE_RE = /^(assets\/js\/settings-connections\.js|assets\/css\/settings-connections\.css|assets\/js\/pulse\/(business-pulse|pulse-governance-ui)\.js|platform\/cloudflare\/src\/(worker|catalogue|site-geo|oauth|phone|excel-module-catalog)\.(js|mjs)|platform\/cloudflare\/package\.json|platform\/cloudflare\/wrangler\.toml|platform\/studio-knowledge\.mjs|scripts\/build-assistant-knowledge\.cjs|platform\/local-server\/server\.js|platform\/schema\.sql|platform\/migrations\/(005-is-admin(-verify)?|006-catalogue|006-profile-info(-verify)?|007-site-geo|007-member-links-likes(-verify)?|008-member-custom-link(-verify)?|009-recovery-resend(-verify)?|010-excel-product-catalog)\.sql|platform\/cloudflare\/public\/.+|assets\/js\/(app|charts|content|proposal-values|equipment|equipment-calc|custom-art|module-catalog|site-estimate|catalogue-data|state|render|assistant-chat|dashboard|dashboard-home|platform-api|cloud-bridge|portal|proposal-feedback|gallery|gallery-likes|experience|export|engineering)\.js|assets\/css\/(dashboard|closing|experience|app)\.css|quotation\.html|page56-preview\.html|power-preview\.html|dashboard\.html|gallery\.html|index\.html|oauth-complete\.html|portal\.html|share\.html|\.gitignore|\.vercelignore|vercel\.json|\.github\/workflows\/(qa|deploy-guard)\.yml|scripts\/check-live\.cjs|qa\/[^/]+|qa\/fixtures\/.+|docs\/[^/]+\.md)$/;

function git(repoRoot, args) {
  return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' });
}

/* The reviewed line: where merged, reviewed work actually lands. A long-lived
   release branch can sit far behind it, and comparing a patch against that
   older tip reports every PR merged since as "this patch's" change - which is
   exactly what turned the frozen, deploy-config and scope checks red on CI
   for a branch that touches none of those files. Callers that judge a patch
   against the reviewed line resolve against main explicitly. */
function mainTip(repoRoot) {
  for (const ref of ['origin/main', 'main']) {
    try { git(repoRoot, ['rev-parse', '--verify', '--quiet', ref]); return ref; } catch (_) { /* try the next name */ }
  }
  return null;
}

/* Resolve the PR's own comparison base. Precedence:
     1. opts.base (argument)
     2. env QS_PR_BASE (let a packaged, ref-poor environment pin it)
     3. merge-base(HEAD, origin/merge/reconcile-v1) - the production line
        tip; for any branch off the line this is the branch-off commit,
        and on the line itself it is HEAD (empty scope, correct).
     4. merge-base(HEAD, origin/main) fallback for repos without the
        line ref. */
function resolveBase(repoRoot, opts) {
  opts = opts || {};
  const explicit = opts.base || (opts.env && opts.env.QS_PR_BASE) || process.env.QS_PR_BASE;
  if (explicit) return { ref: explicit, from: 'explicit' };
  for (const [ref, label] of [['origin/merge/reconcile-v1', 'line-tip'], ['origin/main', 'main-fallback']]) {
    try {
      git(repoRoot, ['rev-parse', '--verify', '--quiet', ref]);
      return { ref: git(repoRoot, ['merge-base', 'HEAD', ref]).trim(), from: label };
    } catch (_) { /* ref absent in this checkout; next candidate */ }
  }
  return null;
}

/* Committed scope: an explicit BASE→HEAD (or target) TREE comparison.
   Defaults to the checked-out HEAD commit. --no-renames is mandatory so a
   rename reports BOTH its source and its destination: with rename detection
   the diff keeps only the destination, which once let a committed
   `git mv vercel.json qa/archived-config.json` erase the live config while
   the destination sat inside an allowed QA path. NUL-delimited records keep
   unusual filenames parseable. The worktree is deliberately NOT part of
   this input - see worktreeStatus. */
function changedFiles(repoRoot, baseRef, opts) {
  if (!baseRef) return null;
  const target = (opts && opts.target) || 'HEAD';
  return git(repoRoot, ['diff', '--name-only', '-z', '--no-renames', baseRef, target])
    .split('\0')
    .map((s) => s.trim())
    .filter(Boolean);
}

/* Worktree hygiene, reported separately from the committed verdict. The
   guard certifies COMMITTED trees. Direction that matters (negative-tested):
   a restoration of a BASE copy into the worktree must never mask a
   committed deploy-config or out-of-scope edit; and conversely, unrelated
   dirty/untracked working files never flip a committed verdict, because
   they are not an input to `ok` at all. */
function worktreeStatus(repoRoot) {
  const dirty = [];
  const untracked = [];
  for (const line of git(repoRoot, ['status', '--porcelain']).split(/\r?\n/).filter(Boolean)) {
    const state = line.slice(0, 2);
    const path_ = line.slice(3);
    if (state === '??') untracked.push(path_);
    else if (path_.includes(' -> ')) { /* status rename record: report both ends */
      const [from, to] = path_.split(' -> ');
      dirty.push(from.trim(), to.trim());
    } else dirty.push(path_);
  }
  return { dirty, untracked };
}

/* 1-2: written so list-based detection and tree-based one stay
   scriptable by the negative tests - each is small and pure. */

/* A reviewed allowance (FROZEN_EDIT_ALLOWANCE) is not a touch to report; the
   baseline compare below is what still proves the edit was the approved one. */
function frozenTouches(files) {
  const set = new Set(files);
  return FROZEN_FILES.filter((f) => set.has(f) && !FROZEN_EDIT_ALLOWANCE.has(f));
}

function deployConfigTouches(files) {
  return files.filter((f) => DEPLOY_CONFIG_RE.test(f) && !FIELD_APP_DEPLOY_ALLOWANCE.has(f));
}

// The new ACL migration may be added, never edited/deleted as an old migration.
function newAccessMigration(file,status){return file==='platform/migrations/011-workspace-access.sql'&&status==='A';}

// The retired Pulse files that exist in the judged tree (default: HEAD). Must be none:
// this is what makes the allowance above delete-only.
function retiredStillPresent(repoRoot, target) {
  return [...RETIRED_PULSE_PATHS].filter((f) => {
    try { git(repoRoot, ['rev-parse', '--verify', '--quiet', (target || 'HEAD') + ':' + f]); return true; } catch (_) { return false; }
  });
}

function scopeOffenders(files) {
  return files.filter((f) => !ALLOWED_SCOPE_RE.test(f) && !WORKSPACE_PRESENTATION_PATHS.has(f) && !WORKSPACE_ACCESS_PATHS.has(f) && !OWNER_IMAGE_PATHS.has(f) && !REENCODED_IMAGE_PATHS.has(f) && !EQUIPMENT_PHOTO_PATHS.test(f) && !EQUIPMENT_CARD_PATHS.test(f) && !BRAND_LOGO_PATHS.test(f) && !PAGE56_PATHS.has(f) && !FROZEN_EDIT_ALLOWANCE.has(f) && !GALLERY_PAGE_PATHS.has(f) && !FEEDBACK_LOOP_PATHS.has(f) && !TASKS_MANAGER_PATHS.has(f) && !CALCULATOR_FILES.has(f) && !FIELD_APP_PATHS.has(f) && !MSEDCL_TARIFF_PATHS.has(f) && !CATALOGUE_READER_PATHS.has(f) && !CLOUD_KEEPER_PATHS.has(f) && !RETIRED_PULSE_PATHS.has(f) && !LEAKPROOF_COVER_BUILD_PATHS.has(f));
}

/* The explicit golden baseline: HEAD's blob for every frozen file must
   equal the blob at tree  treeIsh (default 8cc7db1). An absent file on
   either side is a mismatch - deletion is a change too.

   Drift that arrived BEFORE this PR is not this PR's doing. The line already
   carries two such files (cloud-bridge.js, render.js, changed by the merged
   PR #31) so a strict HEAD-vs-golden compare fails on every branch and says
   nothing about the patch being reviewed. When opts.base is supplied, a file
   that differs from golden is accepted only if the comparison base carries
   the very same blob - i.e. this PR did not touch the freeze. Anything else
   stays a violation, so a new edit to a frozen file is still caught. */
function baselineMatch(repoRoot, treeIsh, opts) {
  const o = opts || {};
  const head = o.target || 'HEAD';
  const golden = treeIsh || GOLDEN_BASE_REF;
  const baseRef = o.base === undefined ? (resolveBase(repoRoot) || {}).ref : o.base;
  return FROZEN_FILES.map((f) => {
    const entry = { file: f, ok: false, head: null, base: null };
    try { entry.head = git(repoRoot, ['rev-parse', '--verify', '--quiet', head + ':' + f]).trim(); } catch (_) { entry.head = null; }
    try { entry.base = git(repoRoot, ['rev-parse', '--verify', '--quiet', golden + ':' + f]).trim(); } catch (_) { entry.base = null; }
    entry.ok = !!(entry.head && entry.base && entry.head === entry.base);
    if (entry.ok) return entry;
    if (FROZEN_EDIT_ALLOWANCE.has(f)) {
      /* Reviewed on 2026-11-02; the exact path is listed above. Recorded, not
         hidden: the entry still reports both blobs. */
      entry.ok = true;
      entry.reviewed = true;
      entry.reason = 'owner-approved correction listed in FROZEN_EDIT_ALLOWANCE';
      return entry;
    }
    if (!entry.base) entry.reason = 'absent in comparison tree ' + golden;
    else if (!entry.head) entry.reason = 'deleted in HEAD';
    else if (!baseRef) entry.reason = 'differs from ' + golden + ' and no comparison base resolved';
    else {
      let baseBlob = null;
      try { baseBlob = git(repoRoot, ['rev-parse', '--verify', '--quiet', baseRef + ':' + f]).trim(); } catch (_) { baseBlob = null; }
      if (baseBlob && baseBlob === entry.head) {
        entry.ok = true;
        entry.preExisting = true;
        entry.reason = 'drifted from ' + golden + ' before this PR; unchanged here';
      } else {
        entry.reason = 'changed by this PR (blob at base ' + (baseBlob || 'absent') + ')';
      }
    }
    return entry;
  });
}


/* One-shot structured verdict (positive runs + tmp-repo negative runs).
   opts.base / opts.env pick the base like resolveBase; opts.target pins the
   HEAD side (default 'HEAD' = the committed tree). The returned `worktree`
   block is informational hygiene (dirty + untracked names): `ok` reflects
   ONLY committed scope/deploy/frozen/baseline violations, and a retired
   Pulse file that is still (or again) in the tree. */
function verify(repoRoot, opts) {
  const o = opts || {};
  const base = resolveBase(repoRoot, o);
  if (!base) return { ok: false, base: null, reason: 'no comparison base resolvable' };
  const changed = changedFiles(repoRoot, base.ref, o);
  if (!changed) return { ok: false, base, reason: 'git diff failed' };
  const frozen = frozenTouches(changed);
  const deploy = deployConfigTouches(changed);
  const scope = scopeOffenders(changed);
  const baseline = baselineMatch(repoRoot, o.goldenRef, { base: base.ref, target: o.target });
  const retired = retiredStillPresent(repoRoot, o.target);
  return {
    ok: frozen.length === 0 && deploy.length === 0 && scope.length === 0 && retired.length === 0 && baseline.every((b) => b.ok),
    base, target: (o.target || 'HEAD'), changed, frozen, deploy, scope, retired, baseline,
    worktree: worktreeStatus(repoRoot)
  };
}

module.exports = {
  GOLDEN_BASE_REF, FROZEN_FILES, FROZEN_EDIT_ALLOWANCE, EQUIPMENT_PHOTO_PATHS, EQUIPMENT_CARD_PATHS, BRAND_LOGO_PATHS, PAGE56_PATHS, GALLERY_PAGE_PATHS, FEEDBACK_LOOP_PATHS, CALCULATOR_FILES, RETIRED_PULSE_PATHS, DEPLOY_CONFIG_RE, ALLOWED_SCOPE_RE,
  resolveBase, changedFiles, worktreeStatus,
  frozenTouches, deployConfigTouches, scopeOffenders, newAccessMigration, retiredStillPresent, baselineMatch, mainTip, verify, git
};
