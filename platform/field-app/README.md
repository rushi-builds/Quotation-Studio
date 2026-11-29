# KTM Field — the app handed to site engineers

A separate Worker that shows a field engineer **only their own visits and
cleanings** and lets them start, hold, resume and complete the work from a
phone, with site photos.

It owns no data. There is no D1 database, no schema, no seed and no secret in
this folder — every read and write goes through the studio Worker's
`/api/amc*` endpoints, which already enforce the role, the assignee scoping,
the status machine and the photo size caps.

```
phone ──▶ ktm-field-app (this Worker)
             ├── /api/*  ──proxy──▶  quotation-studio Worker  ──▶ D1
             └── /*      static assets (public/)
```

The proxy is what keeps this simple: the browser only ever talks to its own
origin, so the studio session cookie lands on this host and the studio
Worker's CSRF check (foreign `Origin`/`Referer` is rejected) never fires. No
CORS allowlist on the studio Worker has to be widened for this app.

## Why a separate Worker, same repo

* a field release can be rolled back without touching the studio app
* `platform/cloudflare/sync-public.js` copies a fixed file list, so nothing in
  `platform/field-app/` can ever leak into the studio bundle
* `.github/workflows/deploy-guard.yml` only watches `platform/cloudflare/**`,
  `assets/**`, `scripts/**`, `*.html`, `schema.sql`, `migrations/**` — this
  folder never triggers the studio deploy guard

Shared on purpose: one database, one set of AMC endpoints. That is the point —
the office creates the visit, the engineer sees it.

## Deploy

1. Set `CORE_ORIGIN` in `wrangler.toml` to the deployed studio Worker origin
   (`https://<studio-worker>.workers.dev`, or the custom domain).
2. ```bash
   cd platform/field-app
   npx wrangler deploy
   ```
   The deploy prints the app URL. Give that URL to the engineers.

Local:

```bash
cd platform/field-app
npx wrangler dev          # http://127.0.0.1:8788
```

Point `CORE_ORIGIN` at a running studio Worker (`npx wrangler dev` in
`platform/cloudflare`, or the deployed origin) for local testing.

## What an engineer can do

| Task state | Buttons |
| --- | --- |
| Scheduled | Start work |
| In progress | Put on hold (reason required), Complete visit |
| Hold | Resume work, change the hold reason |
| Done | read-only; the timeline stays browsable |

Completing asks for the standard checklist (module cleaning only for Cleaning
visits whose scope allows it, plus inverter / ACDB / earthing), an optional
note, up to 6 photos and an optional next-visit date. Leaving the next date
blank lets the studio compute it from the visit frequency, exactly as the
dashboard does.

Photos are resized in the browser to a 1600 px long edge, re-encoded as JPEG
and stepped down in quality/size until each one fits the studio Worker's
per-photo cap. A photo that fits here is never rejected there.

## Access

Nothing here grants access. The app only *reflects* what the studio API says:

* the account must have AMC work/write permission (`canWorkRecord`) or task
  assignment rights (`canTasksAssign`) to see action buttons at all
* a field account without assignment rights can only touch tasks assigned to
  it — the studio Worker rejects anything else with 403
* "All sites" tab only appears for accounts that may assign tasks

## Checks

```bash
cd platform/field-app && npm run check      # syntax of worker + app
cd qa && node --test field-app.test.mjs     # proxy + caps + wiring
```
