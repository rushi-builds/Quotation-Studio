# Quotation Studio → Cloudflare (NEW project)

**Do not use or change `solar-epc-relay`.**  
This app gets its **own** Worker + D1:

| Resource | Name |
|---|---|
| Worker | `quotation-studio` |
| D1 database | `quotation-studio-db` |

Who runs the workspace is decided by two Worker variables, `OWNER_EMAIL` and
`ADMIN_EMAIL` — see [docs/workspace-roles.md](workspace-roles.md).

Personal Cloudflare account first (`rushidhumal.04@…`) is fine. Company mail transfer later.

---

## What was prepared in this repo

```
platform/cloudflare/
  wrangler.toml          # project config (new names only)
  package.json           # wrangler scripts
  src/worker.js          # full /api/* on D1 (Phases A–E + auth/roles)

platform/schema.sql      # D1 tables (includes role_custom)
docs/cloudflare-deploy.md  # this file
```

Local Node server (`platform/local-server`) still works offline for development.

---

## You do these steps (once)

### 0) Tools on your PC

1. Install **Node.js 20+** if needed: https://nodejs.org  
2. Open a terminal in the repo folder:

```bash
cd Quotation-Studio
git pull
cd platform/cloudflare
npm install
```

3. Login to **your** Cloudflare account (the one in the screenshot):

```bash
npx wrangler login
```

Browser opens → Allow.  
**Confirm the account email** matches `rushidhumal.04@…` (not another CF account).

---

### 1) Create D1 database (new)

```bash
cd platform/cloudflare
npx wrangler d1 create quotation-studio-db
```

Copy the printed **`database_id`** (UUID).

Open `platform/cloudflare/wrangler.toml` and replace:

```toml
database_id = "00000000-0000-0000-0000-000000000000"
```

with your real id, for example:

```toml
database_id = "a1b2c3d4-...."
```

Save the file.

---

### 2) Apply schema (tables)

**Remote (production D1):**

```bash
npx wrangler d1 execute quotation-studio-db --remote --file=../schema.sql
```

You should see success for `CREATE TABLE` statements.

Optional local preview DB:

```bash
npx wrangler d1 execute quotation-studio-db --local --file=../schema.sql
```

---

### 3) Optional secret

```bash
npx wrangler secret put SESSION_PEPPER
```

Paste any long random string (password manager).  
Worker works without it today; keep the habit for later hardening.

---

### 4) Deploy

```bash
cd platform/cloudflare
npx wrangler deploy
```

Wrangler will:

- Upload Worker `quotation-studio`
- Bundle static files from the **repo root** (dashboard, studio, portal, assets)
- Bind D1 `quotation-studio-db`

At the end you get a URL like:

```text
https://quotation-studio.<your-subdomain>.workers.dev
```

---

### 5) Open and test

| URL | What |
|---|---|
| `https://…workers.dev/dashboard.html` | Staff dashboard |
| `https://…workers.dev/quotation.html` | Studio |
| `https://…workers.dev/api/health` | Should show `"storage":"cloudflare-d1"`, `"phase":"E"` |

**First test path**

1. Hard refresh dashboard.  
2. **Create account** → pick role (Owner / Sales / Viewer / Custom).  
3. Create a proposal, publish, create customer link.  
4. Open portal link in a private window.  
5. Settings → role shows as read-only (set at signup).

Fresh D1 = empty users. Your local Arena accounts do **not** copy over automatically.

---

## Cloudflare dashboard (optional UI checks)

1. https://dash.cloudflare.com → same account  
2. **Workers & Pages** → you should see **`quotation-studio`** (not only solar-epc-relay)  
3. **Storage → D1** → **`quotation-studio-db`**  
4. Leave **`solar-epc-relay`** alone  

---

## Update after code changes

```bash
cd platform/cloudflare
git pull   # if you pulled on another machine
npx wrangler deploy
```

If `schema.sql` gained new tables/columns:

```bash
npx wrangler d1 execute quotation-studio-db --remote --file=../schema.sql
```

(`IF NOT EXISTS` is safe to re-run for new tables; column changes may need a manual migration.)

---

## Local Worker preview (optional)

```bash
cd platform/cloudflare
npx wrangler d1 execute quotation-studio-db --local --file=../schema.sql
npx wrangler dev
```

Opens a local URL with Worker + local D1. Good before production deploy.

---

## Custom domain (later)

Workers & Pages → `quotation-studio` → **Custom domains** → add company domain when DNS is ready.  
No need for day one.

---

## Transfer to company Cloudflare (later)

1. Company mail CF account + 2FA  
2. Create new D1 + Worker there  
3. Apply schema  
4. Export/import data if needed  
5. Point domain / retire personal Worker  

Details also in `docs/platform-phase-a.md`.

---



## If health says **D1 database binding DB is missing**

Worker code is running, but **`env.DB` is empty**.

### Fix A — wrangler deploy (best)

```bash
cd Quotation-Studio
git pull
cd platform/cloudflare
# wrangler.toml already has:
#   binding = "DB"
#   database_id = "78f2b390-8468-4250-b8fd-c7ec119b56b8"
npm install
npx wrangler d1 execute quotation-studio-db --remote --file=../schema.sql
npm run deploy
```

### Fix B — dashboard only (if you cannot CLI yet)

1. Cloudflare → **Workers & Pages** → **quotation-studio** → **Settings** → **Bindings**
2. Remove any D1 row whose **variable name is not exactly `DB`**
3. **Add binding** → D1 →  
   - Variable name: **`DB`** (exactly, capital D B)  
   - Database: **quotation-studio-db**
4. **Add binding** → Assets (if available) or redeploy with wrangler for ASSETS  
5. Save → redeploy / wait ~30s → hard refresh `/api/health`

After a good deploy, health JSON should include `"hasDb": true` and `"ok": true`.

---
## If you see **ASSETS binding missing**

Worker code is live, but **static files were not uploaded**.

Cause: deploy without the `[assets]` folder, or only pasting `index.js` in the dashboard.

Fix on your laptop:

```bash
cd Quotation-Studio
git pull
cd platform/cloudflare
npm install
# refresh HTML/CSS/JS into public/
npm run sync
# database_id must be real in wrangler.toml
npx wrangler deploy
```

After deploy, hard-refresh:

- https://quotation-studio.rushidhumal-04.workers.dev/dashboard.html → sign-in UI  
- https://quotation-studio.rushidhumal-04.workers.dev/api/health → JSON  

Do **not** only Quick-Edit the worker — always `npx wrangler deploy` from `platform/cloudflare` so `./public` binds as **ASSETS**.

---
## If every page shows **Hello World**

That text is Cloudflare’s **default empty Worker stub**.  
It means the Worker name exists and D1 may be bound, but **our repo code was never uploaded**.

Fix = deploy from this repo (do this on your laptop):

```bash
cd Quotation-Studio
git pull
cd platform/cloudflare
npm install
npx wrangler login
npx wrangler whoami
```

### A) Put the real D1 id in `wrangler.toml`

Dashboard → **Storage & databases** → **D1** → **`quotation-studio-db`** → copy **Database ID**.

Or CLI:

```bash
npx wrangler d1 list
```

Edit `platform/cloudflare/wrangler.toml`:

```toml
[[d1_databases]]
binding = "DB"
database_name = "quotation-studio-db"
database_id = "PASTE-YOUR-REAL-UUID-HERE"
```

Binding variable name must stay **`DB`** (not a random name).  
In the dashboard binding row it may show a label like `quotation_stu…` — after a proper `wrangler deploy`, it becomes **`DB`**.

### B) Apply tables (once)

```bash
npx wrangler d1 execute quotation-studio-db --remote --file=../schema.sql
```

### C) Deploy **our** Worker (replaces Hello World)

```bash
npx wrangler deploy
```

Wait until it prints a success URL. Then hard-refresh:

- https://quotation-studio.rushidhumal-04.workers.dev/api/health  
  → JSON with `"storage":"cloudflare-d1"` and `"phase":"E"` (not Hello World)
- https://quotation-studio.rushidhumal-04.workers.dev/dashboard.html  
  → Sign in / Create account UI

**Do not** use dashboard **Quick edit** to paste random code.  
**Do not** redeploy the default “Hello World” template.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| **Hello World** on every URL | You never ran `wrangler deploy` from `platform/cloudflare` — see section above |
| `database_id` invalid | Paste id from D1 dashboard / `wrangler d1 list` into `wrangler.toml` |
| `/api/health` 500 DB missing | Binding name must be `DB`; redeploy after toml fix |
| Sign-in works then 401 | Use HTTPS workers.dev URL; hard refresh; Create account again on **this** D1 |
| Static 404 | Deploy from `platform/cloudflare` so assets `directory = "../.."` is repo root |
| Wrong CF account | `npx wrangler whoami` then `npx wrangler logout` / `login` |
| Accidentally opened solar-epc-relay | Close it — deploy only `quotation-studio` |
| `table users has no column named role_custom` | Old DB predates the column — empty pre-launch DB only: `npm run db:reset-schema` (drops + rebuilds all tables) |

---

## Honesty limits (unchanged on CF)

- Send centre still **share_clicked** only (no fake delivery)  
- Recovery codes still **shown on screen** until email provider is wired  
- No kill switch / no hidden sabotage paths  

---

## Agent / Arena note

This environment **cannot** run `wrangler login` against your personal account.  
You run steps 0–5 on your laptop (or any machine where you can log into Cloudflare).  
After deploy, paste the `workers.dev` URL in chat if you want help testing.

## Excel catalogue sync and the Workers Free CPU limit

The Workers Free plan gives each request **10 ms of CPU**. Reading the catalogue
workbook inside the Worker (download, MD5, SHA-256, unzip, scan about 7 MB of
XML) needs about 13 ms when that code is already warm and 30-100 ms when it is
not, so `POST /api/catalogue/sync` is stopped by Cloudflare (error `1102`,
`Exceeded CPU Time Limits` under **Metrics > Errors**) and the Studio showed
"Retry sync".

The Studio therefore reads the workbook **in the owner/admin's browser**:

| Step | Request | Worker CPU |
| --- | --- | --- |
| 1 | `GET /api/catalogue/workbook` - relays the exact Drive file as a stream; the file is never buffered, hashed or unpacked in the Worker | about 1.5 ms (3-5 ms when it first has to sign a Drive token, as the status check already does) |
| 2 | the browser checks the MD5 Drive announced and reads the workbook with `assets/js/catalogue-reader.js` | none |
| 3 | `POST /api/catalogue/import` - checks the rows and saves them in one D1 batch, only if Drive still serves that revision | about 4 ms cold |

These figures are the JavaScript work measured in V8 outside Cloudflare (D1 and
Drive waits are not CPU); Cloudflare's own number is the **CPU Time** column in
the Worker's logs.

- `assets/js/catalogue-reader.js` is the **only** workbook reader. The Worker
  imports the same file for the one-request sync, which stays available for
  hosts without the limit (local server, Workers Paid) and as the fallback when
  a browser is too old (`DecompressionStream`) or the back end predates step 1.
- Both new routes use the same owner / elevated-admin gate as the old sync.
- Keep step 3 light. Anything that reads a workbook belongs in the browser, not
  in `importCatalogueRows`; `qa/catalogue-browser-sync.test.mjs` fails if it
  starts to.
- A failed sync states its reason on the card and in the JSON reply (`detail`).

## Gallery photos live in D1 (no R2, no card)

Site-photo uploads are auto-compressed in the browser (max ~1400px, under ~900 KB)
and stored as values in the free D1 database — no R2 subscription and no payment
method needed, ever. The local server keeps full files on disk instead. Same
dashboard UI works on both. D1 free tier (5 GB) holds thousands of site photos.

---

## When "the deploy is green" and the site is still old

The Worker serves the front end itself
(`wrangler.git.toml` → `[assets] directory = "./public"`, `run_worker_first = true`),
so **a deploy is the only thing that publishes the pages**. Two consequences that
cost us a week between PR #43 and PR #46:

- A failed build does **not** take the site down. The previous deployment keeps
  running and the Cloudflare dashboard keeps showing it as **success RUNNING**.
  That green row is the *old* version, not the new one.
- The `Workers Builds: qs-studio-rushi` check was red on **every** commit —
  including merges to `main` — and the build log lived behind a dashboard
  sign-in, so GitHub only ever showed a red tick with no reason.

### What we now run instead

| Command / job | What it proves |
|---|---|
| `cd platform/cloudflare && npm run build` | `sync-public.js` can produce `public/` from a clean checkout |
| `npx wrangler deploy -c wrangler.git.toml --dry-run --outdir "$RUNNER_TEMP/dist"` | the bundle, the D1 binding, the ASSETS binding and the vars are all valid — **uploads nothing** |
| `node scripts/check-live.cjs` | production is serving *these* bytes, file by file (exit 1 = stale, exit 2 = unreachable, never confused) |

The `Deploy guard` workflow (`.github/workflows/deploy-guard.yml`) runs the first
two on every PR/push that can affect a deploy, with a readable log, and the third
once a day plus on demand. It never deploys.

### If Workers Builds is still red

The repo side is passing (the dry run above), so the difference is in the
Cloudflare project settings, which only the account owner can see:

1. **Root directory** must be `platform/cloudflare` (not the repo root). If it is
   the root, `node sync-public.js` runs where that file does not exist and the
   build dies instantly.
2. **Build command** `node sync-public.js` (it is also in `[build]` of
   `wrangler.git.toml`, so leaving the dashboard box empty is fine).
3. **Deploy command** `npx wrangler deploy -c wrangler.git.toml`.
4. **API token / account**: the service is `qs-studio-rushi` on the
   `Ktmenergyexperts@gmail.com` account; a token minted on a different account
   fails after a successful build, which looks identical in GitHub.
5. Paste the failed build's log lines into the issue/PR — the stages above make
   the cause visible in one read.

### Deploying by hand (always works)

Bring the folder up to date first. A deploy publishes the whole site from the
folder it runs in. A folder that is behind `main` puts an old site over the new
one, and `check-live.cjs` still passes, because it compares production with that
same folder.

```bash
git fetch origin && git status      # must be up to date with origin/main, with nothing to commit
cd platform/cloudflare
npm install
node sync-public.js
npx wrangler login          # once per machine
npx wrangler deploy -c wrangler.git.toml
node ../../scripts/check-live.cjs   # confirm production is now this code
```

## When the live site keeps going back to another build

One Worker serves everything: the pages, the scripts and the API. A deploy
replaces all of it. When two copies of the project are deployed to
`qs-studio-rushi`, the live site is whichever copy was deployed last. Work that
exists in only one copy leaves the live site each time the other is deployed.

This was found on 13-14 December 2026. A build from `main` went live about two
minutes after each merge. A build from another copy replaced it at least three
times that night (by 18:40, 18:52 and 18:55 UTC) and again by the next morning,
with no push to this repository in between. The quotation then showed the two
general system pages for a leak-proof roof, as it did before 12 December.

That other build is not in this repository, in any branch:

| Look at | Build from `main` | The other build |
|---|---|---|
| `/api/health` | has `release` (`"version":"v2.6.8"` that night) | no `release`; one more binding, `DRIVE_RELAY` |
| `/sw.js` | `var CACHE = 'ktm-field-v5';` | `var BUILD = 'v1.22';` and `var CACHE = 'ktm-field-v5-' + BUILD;` |
| `/assets/js/field.js` | no `captureGuardUntil` | `captureGuardUntil` and photo drafts (`ktmFieldDraft.`) |
| `/assets/js/document-studio.js` | has `ensureLeakproofPage` | no leak-proof page |

So that copy held Field App work that `main` did not have, and its Worker and
quotation files were those of the first week of December.

On 14 December the Field App work was brought into `main`: the four field files
(`field.html`, `assets/js/field.js`, `assets/css/field.css`, `sw.js`) from the
branch `freebuff/field-on-main`, which starts from `main` and carries nothing
else of that copy. Since then the `/sw.js` and `/assets/js/field.js` rows above
no longer tell the two builds apart. `/api/health` still does.

To see which build is live, open `/api/health`: `release` is there only in a
build from `main`. `node scripts/check-live.cjs` shows the same thing as STALE
files.

The repair is one source, and that source is `main`. Work done in another copy
comes in through a branch that starts from the current `main` and carries only
its own files. Cloudflare builds the live site from `main` after the merge.
Nothing is deployed from a folder on a laptop: a folder that is behind `main`
takes every page it holds an older copy of back with it.

Three parts of that copy were not brought over. They are kept on the branch
`freebuff/field-app` (commit `5526de8`):

- Field photos and database backups sent to Google Drive
  (`uploadFieldPhotoToDrive`, `backupDatabaseToDrive`). On `main` a field photo
  is stored with its work entry in the database.
- The `/api/quotation-drive` route with the `DRIVE_RELAY` service binding.
  `main` has its own proposal-to-Drive sync (`/api/proposals/<id>/drive-sync`).
- A restyled account menu in the dashboard.

## The field app's build number

The field app (`/field`) shows a build number in its corner. It compares that
number with the server when it opens, when the phone comes back to it, and once
a minute while it stays open. When the two differ it offers the new version.
The cache of its service worker is named after the same number.

The number is not stored anywhere. `sync-public.js` works it out in every
build: the version written in `field.html`
(`<meta name="app-build" content="v1.32">`) and the first six characters of a
hash of the four field files, for example `v1.32-4c1f0a`. It writes that value
into the copy it ships: the meta and the badge in `field.html`, and
`__FIELD_BUILD__` in `sw.js`. The source files keep the plain version and the
placeholder.

So a change to the field app gives a new number, and a merge that touches only
other pages gives the same number. Phones do not reload for work on the
quotation or the dashboard. Raise the version in `field.html` (the meta and the
badge) when the app changes in a way people should be able to name. The hash
covers every other change.

When a new build is live, a phone that has the app open and idle loads it by
itself. A phone with a visit form open, a photo pending or a field in focus
keeps its screen and shows "Update". A build that changes only other pages does
neither.

`/assets/js/field.js` and `/assets/css/field.css` are sent with
`Cache-Control: no-cache`, so a phone asks the server on every load and does
not run a new page with an old script. Other assets keep their caching.

The two rules in `_headers` each start with `! Cache-Control`. Cloudflare joins
the values of all rules that match a file, so without that line the field
script went out as `public, max-age=300, stale-while-revalidate=86400,
no-cache`. The `! ` line removes the value set by `/assets/*`, and it only does
so when it stands below that rule.

Before 14 December 2026 the field script was cached for five minutes and
reused for a day while the browser fetched the new one. A phone that used the
field app before that date can therefore open the new page with the old script
once more: the old app shows, and the next open shows the new one. From then
on the phone holds the script under the `no-cache` rule.

`node scripts/check-live.cjs` expects the stamped `field.html` and `sw.js` from
production, and reports the cache header of the field script and stylesheet.
`qa/field-build-stamp.test.cjs` builds the package in a temporary folder and
checks each point above.
