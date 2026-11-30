# Safe fixes — 30 November 2026

Zero-risk pass on `arena/ab544f49-quotation-studio` (base `f422f7b`). Rule for
this round: **only files already in `qa/pr-scope-guard.cjs` `ALLOWED_SCOPE_RE`
were touched, no new files, no behaviour change.** Anything needing a staged
PR is listed at the end, deliberately untouched.

## Fixed

### 1. Sign-in page 551 KB → 93 KB (−83%)

`index.html` inlined its background as a 458 KB base64 data URI. The decoded
photo is byte-different from `assets/images/login-bg.jpg` only by JPEG
compression: same dimensions (1672×941), RMSE 0.6% vs 17.6% for a different
photo (ImageMagick `compare`). The CSS blurs it (`blur(28px) brightness(.7)`),
so the difference is invisible.

- `--bg:url(data:image/…)` → `--bg:url('assets/images/login-bg.jpg')`
- `login-bg.jpg` was already committed and already deploys:
  `platform/cloudflare/sync-public.js` copies the whole `assets/` tree, and
  Vercel serves the repo root. No new file, no deploy change.
- The 4 remaining small data URIs (icons) were left alone.
- Verified: no test asserts on the data URI (`qa/audit-static.test.cjs`
  checks fonts + headers only).

### 2. Security headers on Vercel (`vercel.json`)

Added two headers alongside the existing `nosniff` / `no-referrer` (which
`audit-static` pins by presence, so extra headers cannot fail it):

- `Strict-Transport-Security: max-age=63072000` — HTTPS only, no
  `includeSubDomains`/`preload` so subdomains are unaffected.
- `Permissions-Policy: payment=()` — the app never uses the Payment Request
  API. Camera/mic/geolocation were deliberately **not** restricted: the field
  app uploads site photos and must keep working.

The `/api/*` rewrite is untouched. The Worker `_headers` file
(`sync-public.js`) was **not** changed — that file is outside the PR-scope
allowlist; matching headers there is a separate staged change.

### 3. `.gitignore`

Added `.vercel/` and `*.log`. Ignore-only change; already-tracked files are
unaffected.

## Deliberately NOT touched (and why)

| Item | Why not |
|---|---|
| `console.log` in `dashboard.js` (RoleGuard) | Intentional DevTools helper for System Admin (`getRoleGuardPassword` / `setRoleGuardPassword`). Removing changes admin UX. |
| `console.log` in `worker.js` (recovery mail) | Intentional `wrangler tail` evidence; recipient/code deliberately excluded. |
| Root `package.json` / `.nvmrc` / `.editorconfig` | Outside `ALLOWED_SCOPE_RE` — would trip `pr-scope-guard`. Needs an allowlist update first. |
| Migration `019` (tracking table) | Only specific migrations are allowlisted. Renumbering/adding needs owner sign-off. |
| `dashboard.js` split (6,652 lines), backend unification | High-risk refactors. Need staged PRs with full browser-suite runs, not a drive-by. |
| D1 id / owner emails in `wrangler*.toml` | Public-repo hygiene issue, but moving them breaks deploy until secrets are reconfigured. Separate change. |
| Orphan images, `review/`, `concept-preview/` | Deleting files outside the allowlist trips the guard; needs an explicit cleanup PR. |

## Performance pass (same day)

Measured upfront weight (JS+CSS, before → after):

| Page | Before | After | Δ |
|---|---|---|---|
| `dashboard.html` | 1,372 KB (23 JS + 12 CSS, all blocking) | 1,099 KB (22 JS deferred + 12 CSS) | −20% |
| `quotation.html` | 2,115 KB (41 JS + 13 CSS, all blocking) | 1,705 KB (40 JS deferred + 13 CSS) | −19% |

Changes (all files already in `ALLOWED_SCOPE_RE`):

1. **`defer` on every external script** (dashboard 22, quotation 40).
   Order preserved, downloads parallel instead of 41 sequential blocking
   fetches. Safe: scripts sit at body end, no inline script depends on them
   (dashboard's only inline script is the head theme init), and every
   `readyState` check in the codebase is defer-compatible.
2. **jsPDF (411 KB) lazy-loaded** — removed from `quotation.html`, injected
   by `ensureJsPdf()` in `export.js` on first export. `portal.html` /
   `share.html` keep their tags; the loader no-ops when `root.jspdf`
   exists. html2canvas stays eager (native capture is primary; html2canvas
   is the fallback and its eager capture must stay correct).
3. **`xlsx.mini.min.js` (273 KB) removed from `dashboard.html`** — dead
   weight: zero `XLSX.` references in any JS file. Excel download/import
   go through the API (server-side `@e965/xlsx`); the client only moves
   blobs/base64.
4. **`decoding="async"` on all 37 images** in `quotation.html`
   (off-main-thread decode). `loading="lazy"` was deliberately **not**
   added: print/PDF of unscrolled pages could come out blank.
5. **`/assets/*` cache 1 day** (`vercel.json`). Versioned `?v=` files get
   fresh URLs on change; unversioned files refresh within a day. The
   Worker `_headers` (`sync-public.js`, outside the allowlist) still sets
   `max-age=0` — matching it needs an allowlist update.

Not changed: CSS stays render-blocking (deferring it causes FOUC);
autosave already debounces (400 ms); AMC list API already excludes photos
(loaded on demand); proposals `SELECT` includes `form_json` because the
assistant context and finance metrics need it.

## Verification

- `node qa/audit-static.test.cjs` — 35/35.
- `node qa/finance.test.js` — 82/82.
- `node qa/integration.test.js` — 116/116 (caught a lost-edit bug in the
  first attempt: loader call without definition; fixed, re-run green).
- `node qa/export-preflight.test.js` — 53/53.
- `node qa/pdf-fidelity.test.js` — 16/16.
- `git diff --stat` — 6 files: `index.html`, `vercel.json`, `.gitignore`,
  `assets/js/export.js`, `dashboard.html`, `quotation.html` (+ this doc).
