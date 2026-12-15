# Field photos in Google Drive

Every photo an engineer attaches to a visit in the field app is copied to the
company Drive folder **KTM Software / KTM Field Photos**. The copy in the
database stays; the dashboard and the field app read it.

The code is in `platform/cloudflare/src/worker.js`, section
"AMC field photos -> Google Drive". The test is `qa/field-photos-drive.test.mjs`.

## Where things are in Drive

| Folder | Id | Holds |
| --- | --- | --- |
| KTM Software | `1bka3Hruy-ufgyqQUXYCBbpMd4rN8XJRG` | the office root |
| KTM All Proposals | `18_whN5mLdMVXkxyA03WHxXQBACVn2006` | quotation PDFs |
| KTM Reports | `1eU4cuu7_itvUZU-drevsKYTQ7-t_3xpe` | exported reports |
| KTM Field Photos | `1WzBad32QNnY_QE0ZedaKRFelGeQkXpOb` | field photos |
| KTM Backups | `1qUZtFeK2tSc1jPctgB8G3Ni5NSEyoFNC` | nothing yet, see the end |
| .qs-proposal-sync-pool | `1fLkJO0UVrUlxcpyAYwuJLAIOwYxbQSnl` | empty files for proposals |
| .qs-report-sync-pool | `1lpfiN-U2A1JJ-abM34WBVV7fDffqyHK3` | empty files for reports |
| .qs-photo-sync-pool | `1ql9h_kYPQ_w4BbnwGbvY0pTuO4lhwU7x` | empty files for photos |

A photo is named by site, day and time in IST, and its label:
`S-011_P-P-Bafna-158-KW_2026-12-15_1047_After.jpg`. A second photo of the same
entry ends in `-2`, and so on.

## Who uploads

Google does not give a service account storage in a personal Drive. It can
create a folder, but a file with content is refused with
`storageQuotaExceeded`. There are two ways around that, and the Worker uses the
first one that is configured.

**1. The company Google account.** With the secrets `GOOGLE_OAUTH_CLIENT_ID`,
`GOOGLE_OAUTH_CLIENT_SECRET` and `GOOGLE_OAUTH_REFRESH_TOKEN` on the Worker
`qs-studio-rushi`, photos are created as that account. There is no limit.

```
cd platform/cloudflare
npx wrangler secret put GOOGLE_OAUTH_CLIENT_ID -c wrangler.git.toml
npx wrangler secret put GOOGLE_OAUTH_CLIENT_SECRET -c wrangler.git.toml
npx wrangler secret put GOOGLE_OAUTH_REFRESH_TOKEN -c wrangler.git.toml
```

Secrets stay on the Worker across deploys from `main`. The OAuth client's
consent screen must be published ("In production"). A refresh token of a client
in "Testing" stops working after seven days.

**2. The service account, with slots.** Without those secrets the service
account (`GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON`) takes an empty file that a person
made in `.qs-photo-sync-pool`, writes the photo into it and moves it to the
photo folder. Such a file is called a slot: `__qs_photo_slot_001.jpg`, 0 bytes,
owned by a person, with the service account as editor of the pool folder.

One slot is used per photo. When no slot is left, photos wait in the database
and nothing is lost. New slots are empty files with a name that contains
`__qs_photo_slot_`, made by the owner of the pool folder.

Proposal PDFs and reports use the same slot method with their own pools.

## How a photo gets there

1. `POST /api/amc/work` saves the visit and one row per photo in
   `amc_photo_drive_files` with status `pending`. The answer to the engineer
   does not wait for Drive.
2. An upload run starts in the background. It also starts from
   `GET /api/amc` when something waits, at most once a minute per running
   Worker.
3. Only one run works at a time. It holds a lease in `amc_photo_drive_state`,
   so two requests never fill the same slot.
4. For each photo the run first looks in the folder for a file that carries the
   entry id and photo number (`appProperties`). A photo that is already there is
   not uploaded again.
5. A run handles at most 8 photos or 20 seconds, newest visit first.

After a fault that needs a person (no slot left, sign-in refused, account full)
the sync pauses for 30 minutes; after any other fault for 5 minutes. A photo is
not charged with a failed try for such a fault.

Photos taken before this existed are listed by the first runs and uploaded like
new ones.

## What the office sees

- A chip "Photos in Drive" beside the Excel chip on AMC & Maintenance: how
  many are in Drive, how many wait. The tooltip has the reason. It opens the
  folder.
- `GET /api/amc` carries `drivePhotos`: `mode` (`user`, `service_account`,
  `off`), `synced`, `waiting`, `failed`, `lastError`, `pausedUntil`,
  `folderUrl`.
- `GET /api/amc/work?taskId=` carries `drivePhotos` on each entry: the Drive
  link of every copied photo.
- `POST /api/amc/drive/photos/sync` runs one batch at once, also during a
  pause. Owner, admin and roles that may edit AMC sites only.

## The work list no longer reads photos

`GET /api/amc`, and every AMC request that answers with the work list, used to
read the latest 500 work entries with their photos from the database and parse
them, only to count them. An entry can hold about 1 MB of photos. The list is
now read without `photos_json`; the number of photos comes from the new column
`amc_work_entries.photo_count` (entries made earlier are counted in the query).
Photos are still fetched per visit by `GET /api/amc/work`.

## Not done

- **KTM Backups** is empty. A daily copy of the database needs a timer on the
  Worker (`[triggers]` in `wrangler.git.toml`) and two new files a day, so it
  needs the company account from point 1.
- Project gallery photos live in the database only.
- The Drive copy of a photo is not removed when the visit is deleted in the
  office.
