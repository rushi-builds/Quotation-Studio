/* Field photos -> Google Drive ("KTM Field Photos"), and the photo-free work list.

   The real Worker runs against an in-memory SQLite database. Google is a
   stand-in that behaves like Drive in the points this feature depends on:
     - a service account gets "storageQuotaExceeded" when it creates a file
       with content, but it may fill and move an empty file a person made;
     - the company account (OAuth refresh token) may create files;
     - files are found by parent folder, by name and by appProperties.

   Run: node qa/field-photos-drive.test.mjs   (Node 22+, platform/cloudflare dependencies) */
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mod = await import(pathToFileURL(path.join(ROOT, 'platform/cloudflare/src/worker.js')).href);

const PHOTO_FOLDER = '1WzBad32QNnY_QE0ZedaKRFelGeQkXpOb';
const POOL_FOLDER = '1ql9h_kYPQ_w4BbnwGbvY0pTuO4lhwU7x';
const SA_EMAIL = 'quotation-studio-drive-reader@ktm-quotation-studio.iam.gserviceaccount.com';
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const SA_JSON = JSON.stringify({ client_email: SA_EMAIL, private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) pass += 1; else fail += 1;
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '   <-- ' + String(extra).slice(0, 400)));
};

/* A small JPEG-like payload per photo; the bytes differ so a mix-up shows. */
const photoBytes = (tag) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('photo-' + tag + '-'.repeat(40))]);
const photo = (tag, label) => ({ label, caption: 'cap ' + tag, dataUrl: 'data:image/jpeg;base64,' + photoBytes(tag).toString('base64') });

/* ------------------------------------------------------------ Google stand-in */
function makeDrive() {
  const drive = {
    files: new Map(),
    seq: 0,
    saHasNoStorage: true,
    refreshTokenValid: true,
    calls: { token: 0, list: 0, create: 0, createRefused: 0, move: 0, fill: 0 },
    down: false
  };
  drive.addSlot = (n) => {
    const id = 'slot' + String(n).padStart(3, '0');
    drive.files.set(id, { id, name: '__qs_photo_slot_' + String(n).padStart(3, '0') + '.jpg', parents: [POOL_FOLDER], size: 0, bytes: Buffer.alloc(0), appProperties: {}, owner: 'person', createdTime: 1000 + n });
  };
  drive.inFolder = (folder) => [...drive.files.values()].filter((f) => f.parents.includes(folder));
  drive.slotsLeft = () => drive.inFolder(POOL_FOLDER).filter((f) => f.name.includes('__qs_photo_slot_')).length;
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const view = (f) => ({ id: f.id, name: f.name, size: String(f.size), parents: f.parents, webViewLink: 'https://drive.google.com/file/d/' + f.id + '/view', appProperties: f.appProperties });
  const multipart = (init) => {
    const raw = Buffer.from(init.body);
    const boundary = /boundary=([^;]+)/.exec(String(init.headers['Content-Type']))[1];
    const text = raw.toString('latin1');
    const first = text.indexOf('\r\n\r\n') + 4;
    const metaEnd = text.indexOf('\r\n--' + boundary, first);
    const meta = JSON.parse(Buffer.from(text.slice(first, metaEnd), 'latin1').toString('utf8'));
    const second = text.indexOf('\r\n\r\n', metaEnd + 4) + 4;
    const end = text.lastIndexOf('\r\n--' + boundary + '--');
    return { meta, bytes: raw.subarray(second, end) };
  };
  const moveParents = (f, url) => {
    const add = (url.searchParams.get('addParents') || '').split(',').filter(Boolean);
    const remove = new Set((url.searchParams.get('removeParents') || '').split(',').filter(Boolean));
    f.parents = f.parents.filter((p) => !remove.has(p));
    for (const p of add) if (!f.parents.includes(p)) f.parents.push(p);
  };
  drive.fetch = async (input, init = {}) => {
    const u = String(input);
    const url = new URL(u);
    const method = String(init.method || 'GET').toUpperCase();
    if (drive.down) throw new TypeError('fetch failed');
    if (u === 'https://oauth2.googleapis.com/token') {
      drive.calls.token += 1;
      const grant = new URLSearchParams(String(init.body)).get('grant_type');
      if (grant === 'refresh_token') {
        return drive.refreshTokenValid
          ? json(200, { access_token: 'tok-person', expires_in: 3600 })
          : json(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
      }
      return json(200, { access_token: 'tok-service-account', expires_in: 3600 });
    }
    const bearer = String((init.headers && init.headers.Authorization) || '').replace('Bearer ', '');
    if (bearer !== 'tok-person' && bearer !== 'tok-service-account') return json(401, { error: { message: 'Invalid Credentials' } });
    const actor = bearer === 'tok-person' ? 'person' : 'service-account';

    if (url.pathname === '/drive/v3/files' && method === 'GET') {
      drive.calls.list += 1;
      const q = url.searchParams.get('q') || '';
      const parent = (/'([^']+)' in parents/.exec(q) || [])[1];
      const contains = (/name contains '([^']+)'/.exec(q) || [])[1];
      const props = [...q.matchAll(/appProperties has \{ key='([^']+)' and value='([^']*)' \}/g)].map((m) => [m[1], m[2]]);
      let list = [...drive.files.values()].filter((f) =>
        (!parent || f.parents.includes(parent)) &&
        (!contains || f.name.includes(contains)) &&
        props.every(([k, v]) => f.appProperties && f.appProperties[k] === v));
      list.sort((a, b) => a.createdTime - b.createdTime);
      list = list.slice(0, Number(url.searchParams.get('pageSize')) || 100);
      return json(200, { files: list.map(view) });
    }
    if (url.pathname === '/upload/drive/v3/files' && method === 'POST') {
      drive.calls.create += 1;
      if (actor === 'service-account' && drive.saHasNoStorage) {
        drive.calls.createRefused += 1;
        return json(403, { error: { code: 403, errors: [{ reason: 'storageQuotaExceeded' }], message: 'Service Accounts do not have storage quota. Leverage shared drives, or use OAuth delegation instead.' } });
      }
      const part = multipart(init);
      drive.seq += 1;
      const f = { id: 'new' + drive.seq, name: part.meta.name, parents: part.meta.parents || [], size: part.bytes.length, bytes: Buffer.from(part.bytes), appProperties: part.meta.appProperties || {}, description: part.meta.description || '', mimeType: part.meta.mimeType, owner: actor, createdTime: 5000 + drive.seq };
      drive.files.set(f.id, f);
      return json(200, view(f));
    }
    const metaPatch = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
    if (metaPatch && method === 'PATCH') {
      drive.calls.move += 1;
      const f = drive.files.get(decodeURIComponent(metaPatch[1]));
      if (!f) return json(404, { error: { message: 'File not found' } });
      const body = JSON.parse(String(init.body || '{}'));
      if (body.name) f.name = body.name;
      if (body.description) f.description = body.description;
      if (body.appProperties) f.appProperties = Object.assign({}, f.appProperties, body.appProperties);
      moveParents(f, url);
      return json(200, view(f));
    }
    const fill = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
    if (fill && method === 'PATCH') {
      drive.calls.fill += 1;
      const f = drive.files.get(decodeURIComponent(fill[1]));
      if (!f) return json(404, { error: { message: 'File not found' } });
      const part = multipart(init);
      f.bytes = Buffer.from(part.bytes);
      f.size = part.bytes.length;
      if (part.meta.name) f.name = part.meta.name;
      if (part.meta.mimeType) f.mimeType = part.meta.mimeType;
      if (part.meta.description) f.description = part.meta.description;
      if (part.meta.appProperties) f.appProperties = Object.assign({}, f.appProperties, part.meta.appProperties);
      moveParents(f, url);
      return json(200, view(f));
    }
    return json(404, { error: { message: 'unexpected request ' + method + ' ' + url.pathname } });
  };
  return drive;
}

/* ------------------------------------------------------------ one office */
function makeOffice(extraEnv = {}, opts = {}) {
  const sql = new DatabaseSync(':memory:');
  sql.exec('PRAGMA foreign_keys=ON');
  sql.exec(fs.readFileSync(path.join(ROOT, 'platform/schema.sql'), 'utf8'));
  /* The live database was made before the photo count column existed. */
  if (opts.oldSchema) sql.exec('ALTER TABLE amc_work_entries DROP COLUMN photo_count');
  const log = [];
  const stmt = (s) => {
    if (opts.refuse && opts.refuse.test(s)) throw new Error('D1_ERROR: statement refused (test)');
    let a = [];
    const o = {
      bind(...x) { a = x.map((v) => (v === undefined ? null : v)); return o; },
      async first() { log.push(s); return sql.prepare(s).get(...a) ?? null; },
      async all() { log.push(s); return { results: sql.prepare(s).all(...a) }; },
      async run() { log.push(s); const r = sql.prepare(s).run(...a); return { success: true, meta: { changes: Number(r.changes) } }; },
      _run() { log.push(s); const r = sql.prepare(s).run(...a); return { success: true, meta: { changes: Number(r.changes) } }; }
    };
    return o;
  };
  const drive = makeDrive();
  const env = Object.assign({
    DB: {
      prepare: stmt,
      exec: async (q) => sql.exec(q),
      async batch(l) { const out = []; sql.exec('BEGIN'); try { for (const x of l) out.push(x._run()); sql.exec('COMMIT'); } catch (e) { sql.exec('ROLLBACK'); throw e; } return out; }
    },
    ASSETS: { fetch: () => new Response('x') },
    FIELD_PHOTOS_FETCH: drive.fetch,
    FIELD_PHOTOS_POLL_GAP_MS: 0,
    FIELD_PHOTOS_START_DELAY_MS: 0
  }, extraEnv);
  const ts = new Date().toISOString();
  const exp = new Date(Date.now() + 864e5).toISOString();
  for (const [id, role] of [['own', 'owner'], ['eng', 'site_engineer'], ['vw', 'viewer']]) {
    sql.prepare('INSERT INTO users(id,email,name,password_hash,role,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(id, id + '@x.com', id, 'x', role, ts, ts);
    sql.prepare('INSERT INTO sessions(token,user_id,expires_at,created_at) VALUES(?,?,?,?)').run('tok-' + id, id, exp, ts);
  }
  const background = [];
  const office = { sql, env, drive, log, background };
  office.call = async (who, method, p, body) => {
    const res = await mod.default.fetch(new Request('https://x/api/' + p, {
      method, headers: { 'content-type': 'application/json', authorization: 'Bearer tok-' + who }, body: body ? JSON.stringify(body) : undefined
    }), env, { waitUntil(pr) { background.push(Promise.resolve(pr).catch(() => {})); } });
    const text = await res.text();
    let j; try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 200) }; }
    return { s: res.status, j, text };
  };
  /* everything the Worker left running after its answers */
  office.settle = async () => { while (background.length) await background.shift(); };
  office.visit = async (photos, note = 'done') => {
    const list = await office.call('own', 'GET', 'amc');
    office.site = office.site || list.j.sites.find((s) => s.siteCode === 'S-011') || list.j.sites[0];
    const made = await office.call('own', 'POST', 'amc/tasks', { siteId: office.site.id, taskType: 'Visit', plannedDate: ts.slice(0, 10), assigneeId: 'eng' });
    const taskId = made.j.task.id;
    await office.call('eng', 'POST', 'amc/work', { taskId, kind: 'start' });
    const done = await office.call('eng', 'POST', 'amc/work', { taskId, kind: 'complete', note, photos });
    return { taskId, res: done, entryId: done.j.entry && done.j.entry.id };
  };
  office.rows = (entryId) => sql.prepare('SELECT photo_index, status, drive_file_id, file_name, web_view_link, attempts, error FROM amc_photo_drive_files WHERE entry_id = ? ORDER BY photo_index').all(entryId);
  office.state = () => sql.prepare('SELECT * FROM amc_photo_drive_state WHERE id = 1').get();
  office.status = async () => (await office.call('own', 'GET', 'amc')).j.drivePhotos;
  office.syncNow = () => office.call('own', 'POST', 'amc/drive/photos/sync');
  /* Keep the background run from starting, so a test can arrange Drive first.
     ("Sync now" still runs: it ignores a pause.) */
  office.hold = () => sql.prepare("UPDATE amc_photo_drive_state SET cooldown_until = '9999-01-01T00:00:00.000Z'").run();
  office.release = () => sql.prepare("UPDATE amc_photo_drive_state SET cooldown_until = ''").run();
  return office;
}
const istStamp = (iso) => {
  const d = new Date(new Date(iso).getTime() + 330 * 60000);
  const two = (n) => String(n).padStart(2, '0');
  return d.getUTCFullYear() + '-' + two(d.getUTCMonth() + 1) + '-' + two(d.getUTCDate()) + '_' + two(d.getUTCHours()) + two(d.getUTCMinutes());
};

/* ============================================================ 1. service account + slots */
{
  console.log('# service account: photos go into empty files a person made');
  const o = makeOffice({ GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON: SA_JSON });
  for (const n of [1, 2, 3]) o.drive.addSlot(n);
  const v = await o.visit([photo('a', 'After'), photo('b', 'Site')], 'Panels cleaned');
  ok('the visit is saved whatever Drive does', v.res.s === 201 && v.res.j.task.status === 'Done', v.res.s + ' ' + v.res.text.slice(0, 120));
  ok('the answer to the engineer carries no photo data', !v.res.text.includes(photoBytes('a').toString('base64').slice(0, 40)));
  ok('both photos are listed for Drive before the answer leaves', o.rows(v.entryId).length === 2 && o.rows(v.entryId).every((r) => r.status === 'pending'), JSON.stringify(o.rows(v.entryId)));
  await o.settle();
  const inFolder = o.drive.inFolder(PHOTO_FOLDER);
  const at = o.sql.prepare('SELECT at FROM amc_work_entries WHERE id = ?').get(v.entryId).at;
  const stem = (o.site.siteCode + '_' + o.site.siteName.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)) + '_' + istStamp(at);
  ok('both photos are in the photo folder', inFolder.length === 2, inFolder.map((f) => f.name).join(', '));
  ok('named by site, IST day and time, and label', inFolder.map((f) => f.name).sort().join('|') === [stem + '_After.jpg', stem + '_Site-2.jpg'].sort().join('|'), inFolder.map((f) => f.name).join(' | ') + ' expected ' + stem);
  const fa = inFolder.find((f) => f.name.endsWith('_After.jpg'));
  const fb = inFolder.find((f) => f.name.endsWith('_Site-2.jpg'));
  ok('each file holds its own photo, byte for byte', fa && fb && fa.bytes.equals(photoBytes('a')) && fb.bytes.equals(photoBytes('b')));
  ok('the files are the person\'s slots, moved out of the pool', fa && fa.owner === 'person' && !fa.parents.includes(POOL_FOLDER) && o.drive.slotsLeft() === 1, 'slots left ' + o.drive.slotsLeft());
  ok('files carry the visit and photo number, so a retry can find them', fa && fa.appProperties.qsEntryId === v.entryId && fa.appProperties.qsPhotoIndex === '0' && fb.appProperties.qsPhotoIndex === '1');
  ok('the description says site, step and engineer', fa && /S-011/.test(fa.description) && /Completed/.test(fa.description) && /by eng/.test(fa.description), fa && fa.description);
  ok('the refused create is tried once, then slots are used directly', o.drive.calls.createRefused === 1 && o.drive.calls.create === 1, JSON.stringify(o.drive.calls));
  const rows = o.rows(v.entryId);
  ok('the database notes both as in Drive, with their links', rows.every((r) => r.status === 'synced' && r.drive_file_id && /^https:\/\/drive\.google\.com\/file\/d\//.test(r.web_view_link)), JSON.stringify(rows));
  let st = await o.status();
  ok('the office sees: 2 in Drive, none waiting', st.mode === 'service_account' && st.synced === 2 && st.waiting === 0 && st.failed === 0 && !st.lastError && /folders\/1WzBad32/.test(st.folderUrl), JSON.stringify(st));
  const work = await o.call('own', 'GET', 'amc/work?taskId=' + encodeURIComponent(v.taskId));
  const entry = work.j.workEntries.find((e) => e.id === v.entryId);
  ok('the visit\'s photos come with their Drive links', entry && entry.photos.length === 2 && entry.drivePhotos.length === 2 && entry.drivePhotos[0].index === 0 && entry.drivePhotos[1].name.endsWith('_Site-2.jpg'), JSON.stringify(entry && entry.drivePhotos));

  console.log('# fewer slots than photos');
  const v2 = await o.visit([photo('c', 'Before'), photo('d', 'After')]);
  await o.settle();
  ok('the visit is saved', v2.res.s === 201);
  ok('one photo used the last slot, the other waits', o.rows(v2.entryId).map((r) => r.status).join() === 'synced,pending' && o.drive.slotsLeft() === 0, JSON.stringify(o.rows(v2.entryId)));
  ok('a waiting photo is not counted as a failed try', o.rows(v2.entryId)[1].attempts === 0);
  ok('later runs do not try the refused create again', o.drive.calls.createRefused === 1, JSON.stringify(o.drive.calls));
  st = await o.status();
  ok('the office sees the reason and a pause', st.waiting === 1 && /NO_FREE_SLOT/.test(st.lastError) && st.pausedUntil > new Date().toISOString(), JSON.stringify(st));
  const before = JSON.stringify(o.drive.calls);
  for (let i = 0; i < 4; i += 1) await o.call('eng', 'GET', 'amc');
  await o.settle();
  ok('during the pause the work list does not call Google at all', JSON.stringify(o.drive.calls) === before, before + ' -> ' + JSON.stringify(o.drive.calls));
  o.drive.addSlot(4); o.drive.addSlot(5);
  const run = await o.syncNow();
  ok('"Sync now" works during a pause and uploads the waiting photo', run.s === 200 && run.j.run.ran && run.j.run.uploaded === 1 && run.j.drivePhotos.waiting === 0 && run.j.drivePhotos.synced === 4, JSON.stringify(run.j));
  ok('the pause and the reason are cleared', !run.j.drivePhotos.lastError && !run.j.drivePhotos.pausedUntil, JSON.stringify(run.j.drivePhotos));
  ok('only an office role may start it', (await o.call('eng', 'POST', 'amc/drive/photos/sync')).s === 403 && (await o.call('vw', 'POST', 'amc/drive/photos/sync')).s === 403);

  console.log('# a run that was cut off');
  /* uploaded, but the note in the database was never written */
  o.sql.prepare("UPDATE amc_photo_drive_files SET status = 'pending', drive_file_id = '', web_view_link = '' WHERE entry_id = ? AND photo_index = 0").run(v.entryId);
  const filesBefore = o.drive.files.size;
  const slotsBefore = o.drive.slotsLeft();
  const uploadsBefore = o.drive.calls.fill + o.drive.calls.create;
  const rerun = await o.syncNow();
  ok('a photo that is already in Drive is found, not uploaded twice', rerun.j.run.uploaded === 1 && o.drive.files.size === filesBefore && o.drive.slotsLeft() === slotsBefore && o.rows(v.entryId)[0].drive_file_id === fa.id, JSON.stringify(rerun.j.run) + ' files ' + filesBefore + '->' + o.drive.files.size);
  ok('and its bytes are not sent again', o.drive.calls.fill + o.drive.calls.create === uploadsBefore, JSON.stringify(o.drive.calls));
  /* a slot that was moved and renamed, but never filled */
  o.hold();
  const v3 = await o.visit([photo('e', 'Issue')]);
  await o.settle();
  ok('(held: the photo waits)', o.rows(v3.entryId)[0].status === 'pending');
  o.drive.files.set('hollow1', { id: 'hollow1', name: 'x.jpg', parents: [PHOTO_FOLDER], size: 0, bytes: Buffer.alloc(0), appProperties: { qsEntryId: v3.entryId, qsPhotoIndex: '0' }, owner: 'person', createdTime: 9000 });
  const slots3 = o.drive.slotsLeft();
  const refill = await o.syncNow();
  ok('an empty file with the photo\'s marks is filled instead of taking another slot', refill.j.run.uploaded === 1 && o.drive.files.get('hollow1').bytes.equals(photoBytes('e')) && o.drive.slotsLeft() === slots3 && o.rows(v3.entryId)[0].drive_file_id === 'hollow1', JSON.stringify(refill.j.run));

  console.log('# two runs at once');
  o.hold();
  const v4 = await o.visit([photo('f', 'Site'), photo('g', 'Site')]);
  await o.settle();
  o.release();
  o.drive.addSlot(6); o.drive.addSlot(7);
  const both = await Promise.all([o.syncNow(), o.syncNow()]);
  const ran = both.filter((r) => r.j.run.ran).length;
  const ids = o.rows(v4.entryId).map((r) => r.drive_file_id);
  ok('only one of two simultaneous runs works', ran === 1 && both.some((r) => r.j.run.reason === 'BUSY_OR_PAUSED'), JSON.stringify(both.map((r) => r.j.run)));
  ok('no slot is filled twice: two photos, two different files, right bytes', ids.length === 2 && ids[0] && ids[1] && ids[0] !== ids[1] && o.drive.files.get(ids[0]).bytes.equals(photoBytes('f')) && o.drive.files.get(ids[1]).bytes.equals(photoBytes('g')), ids.join(','));
  ok('the lease is given back', o.state().lease_until === '');

  console.log('# photos taken before this existed, and deleted visits');
  const old = o.sql.prepare('SELECT * FROM amc_work_entries WHERE id = ?').get(v.entryId);
  o.sql.exec('DROP TRIGGER IF EXISTS amc_work_no_delete');
  o.sql.prepare("UPDATE amc_photo_drive_state SET seeded_at = ''").run();
  const madeOld = await o.call('own', 'POST', 'amc/tasks', { siteId: o.site.id, taskType: 'Visit', plannedDate: old.work_date, assigneeId: 'eng' });
  o.sql.prepare(`INSERT INTO amc_work_entries (id, uid, task_id, site_id, kind, work_date, at, by_name, note, hold_reason, checklist_json, photos_json)
                 VALUES ('work_old1', 'eng', ?, ?, 'start', ?, '2026-12-01T05:22:00.000Z', 'eng', '', '', '{}', ?)`)
    .run(madeOld.j.task.id, o.site.id, old.work_date, JSON.stringify([photo('old', 'Site')]));
  o.drive.addSlot(8);
  await o.call('eng', 'GET', 'amc');
  await o.settle();
  const oldRows = o.rows('work_old1');
  ok('an older entry with photos is picked up by itself', oldRows.length === 1 && oldRows[0].status === 'synced' && /_2026-12-01_1052_Site\.jpg$/.test(oldRows[0].file_name), JSON.stringify(oldRows));
  ok('the backlog is marked as listed, so it is not scanned again', o.state().seeded_at !== '');
  const listOld = await o.call('own', 'GET', 'amc');
  const oldEntry = listOld.j.workEntries.find((e) => e.id === 'work_old1');
  ok('the work list counts the photos of an entry made before the count column', oldEntry && oldEntry.photoCount === 1 && oldEntry.photos.length === 0, JSON.stringify(oldEntry));
  /* a visit is deleted in the office while its photo still waits */
  o.hold();
  const v5 = await o.visit([photo('h', 'Site')]);
  await o.settle();
  ok('(the photo of the visit waits)', o.rows(v5.entryId).length === 1 && o.rows(v5.entryId)[0].status === 'pending');
  const del = await o.call('own', 'DELETE', 'amc/tasks/' + v5.taskId);
  const afterDelete = await o.syncNow();
  ok('a deleted visit\'s waiting photo is dropped, not retried for ever', del.s === 200 && o.rows(v5.entryId).length === 0 && afterDelete.j.drivePhotos.waiting === 0, del.s + ' ' + JSON.stringify(afterDelete.j));

  console.log('# cost when nothing waits');
  o.release();
  ok('(nothing waits and the sync is not paused)', (await o.status()).waiting === 0 && !(await o.status()).pausedUntil);
  o.log.length = 0;
  const callsBefore = JSON.stringify(o.drive.calls);
  for (let i = 0; i < 6; i += 1) await o.call('eng', 'GET', 'amc');
  await o.settle();
  const writes = o.log.filter((s) => /^\s*(UPDATE|INSERT|DELETE)\b/i.test(s) && /amc_photo_drive/.test(s));
  ok('six work-list requests with nothing waiting: no write for the photo sync', writes.length === 0, writes.slice(0, 3).join(' || '));
  ok('and no request to Google', JSON.stringify(o.drive.calls) === callsBefore);
  ok('the work list never reads the photos from the database', !o.log.some((s) => /SELECT \* FROM amc_work_entries ORDER BY at DESC/.test(s)) && o.log.some((s) => /'\[\]' AS photos_json/.test(s)));
}

/* ============================================================ 2. the company account */
{
  console.log('# company Google account: files are created directly');
  const o = makeOffice({ GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON: SA_JSON, GOOGLE_OAUTH_CLIENT_ID: 'cid-1', GOOGLE_OAUTH_CLIENT_SECRET: 'sec', GOOGLE_OAUTH_REFRESH_TOKEN: 'rt-1' });
  o.drive.addSlot(1);
  const v = await o.visit([photo('u1', 'Before'), photo('u2', 'After'), photo('u3', 'After')]);
  await o.settle();
  const files = o.drive.inFolder(PHOTO_FOLDER);
  ok('three photos, three files in the photo folder', files.length === 3 && o.rows(v.entryId).every((r) => r.status === 'synced'), files.map((f) => f.name).join(','));
  ok('created by the person, with the photo folder as parent', files.every((f) => f.owner === 'person' && f.id.startsWith('new')));
  ok('no slot is used', o.drive.slotsLeft() === 1 && o.drive.calls.move === 0 && o.drive.calls.fill === 0);
  ok('the third photo keeps its number in the name', files.some((f) => f.name.endsWith('_After-3.jpg')), files.map((f) => f.name).join(','));
  ok('the office sees the mode', (await o.status()).mode === 'user');

  console.log('# the Google sign-in has expired');
  const o2 = makeOffice({ GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON: SA_JSON, GOOGLE_OAUTH_CLIENT_ID: 'cid-2', GOOGLE_OAUTH_CLIENT_SECRET: 'sec', GOOGLE_OAUTH_REFRESH_TOKEN: 'rt-expired' });
  o2.drive.refreshTokenValid = false;
  const w = await o2.visit([photo('x1', 'Site')]);
  await o2.settle();
  const st = await o2.status();
  ok('the visit is saved', w.res.s === 201);
  ok('the photo waits; it is not counted as a failed try', o2.rows(w.entryId)[0].status === 'pending' && o2.rows(w.entryId)[0].attempts === 0, JSON.stringify(o2.rows(w.entryId)));
  ok('the office sees that the sign-in failed, and a pause', st.waiting === 1 && /DRIVE_AUTH_FAILED/.test(st.lastError) && /expired or revoked/.test(st.lastError) && !!st.pausedUntil, JSON.stringify(st));
  ok('a refused sign-in needs a person: the pause is long', new Date(st.pausedUntil).getTime() - Date.now() > 20 * 60 * 1000, st.pausedUntil);
  o2.drive.refreshTokenValid = true;
  const again = await o2.syncNow();
  ok('once the sign-in works again, "Sync now" uploads it', again.j.run.uploaded === 1 && again.j.drivePhotos.waiting === 0 && !again.j.drivePhotos.lastError, JSON.stringify(again.j));
}

/* ============================================================ 3. Drive down, or not set up */
{
  console.log('# Google does not answer');
  const o = makeOffice({ GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON: SA_JSON });
  o.drive.addSlot(1);
  o.drive.down = true;
  const v = await o.visit([photo('n1', 'Site')]);
  await o.settle();
  const st = await o.status();
  ok('the visit is saved and the photo waits', v.res.s === 201 && o.rows(v.entryId)[0].status === 'pending' && st.waiting === 1, JSON.stringify(st));
  ok('a short pause, then it is tried again', !!st.pausedUntil && new Date(st.pausedUntil).getTime() - Date.now() < 6 * 60 * 1000, st.pausedUntil);
  o.drive.down = false;
  const again = await o.syncNow();
  ok('it goes through when Google is back', again.j.run.uploaded === 1 && o.drive.inFolder(PHOTO_FOLDER).length === 1);

  /* the same, but Google is already silent when the Worker signs in */
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const o3 = makeOffice({ GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: 'second@ktm-quotation-studio.iam.gserviceaccount.com', private_key: other }) });
  o3.drive.addSlot(1);
  o3.drive.down = true;
  const v3 = await o3.visit([photo('n2', 'Site')]);
  await o3.settle();
  const st3 = await o3.status();
  ok('no answer at sign-in: the photo waits, uncharged', v3.res.s === 201 && o3.rows(v3.entryId)[0].status === 'pending' && o3.rows(v3.entryId)[0].attempts === 0, JSON.stringify(o3.rows(v3.entryId)));
  ok('it is reported as no answer, not as a refused sign-in, and retried soon', /DRIVE_UNREACHABLE/.test(st3.lastError) && new Date(st3.pausedUntil).getTime() - Date.now() < 6 * 60 * 1000, JSON.stringify(st3));

  console.log('# no Drive access configured');
  const off = makeOffice({});
  const w = await off.visit([photo('z1', 'Site')]);
  await off.settle();
  const list = await off.call('own', 'GET', 'amc');
  ok('visits work as before', w.res.s === 201 && list.s === 200);
  ok('the office sees that Drive is off', list.j.drivePhotos && list.j.drivePhotos.mode === 'off' && list.j.drivePhotos.configured === false, JSON.stringify(list.j.drivePhotos));
  ok('nothing was sent to Google', off.drive.calls.token === 0 && off.drive.calls.list === 0);
  const sync = await off.syncNow();
  ok('"Sync now" answers that nothing is configured', sync.s === 200 && sync.j.run.ran === false && sync.j.run.reason === 'NOT_CONFIGURED', JSON.stringify(sync.j));
}

/* ============================================================ 4. the live database */
{
  console.log('# a database made before the photo count column');
  const hasCol = (o) => o.sql.prepare('PRAGMA table_info(amc_work_entries)').all().some((c) => c.name === 'photo_count');
  const o = makeOffice({ GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON: SA_JSON }, { oldSchema: true });
  for (const n of [1, 2, 3]) o.drive.addSlot(n);
  ok('(the column is missing at first)', !hasCol(o));
  const v = await o.visit([photo('m1', 'After'), photo('m2', 'After')]);
  await o.settle();
  ok('the first request adds the column', hasCol(o));
  ok('a new entry stores its photo count', o.sql.prepare('SELECT photo_count FROM amc_work_entries WHERE id = ?').get(v.entryId).photo_count === 2);
  ok('its photos reach Drive', o.rows(v.entryId).every((r) => r.status === 'synced') && o.drive.inFolder(PHOTO_FOLDER).length === 2);
  const list = await o.call('own', 'GET', 'amc');
  const t = list.j.tasks.find((x) => x.id === v.taskId);
  ok('the work list counts them', t && t.photosCount === 2 && list.j.workEntries.find((e) => e.id === v.entryId).photoCount === 2, JSON.stringify(t && t.photosCount));

  console.log('# a database that refuses to add the column');
  const stuck = makeOffice({ GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON: SA_JSON }, { oldSchema: true, refuse: /ALTER TABLE amc_work_entries ADD COLUMN photo_count/ });
  stuck.drive.addSlot(1);
  const w = await stuck.visit([photo('k1', 'Site')]);
  await stuck.settle();
  const l2 = await stuck.call('own', 'GET', 'amc');
  ok('(the column is still missing)', !hasCol(stuck));
  ok('the AMC list still loads', l2.s === 200 && Array.isArray(l2.j.tasks), l2.s + ' ' + l2.text.slice(0, 160));
  ok('a visit with a photo is still saved', w.res.s === 201 && w.res.j.task.status === 'Done', w.res.s + ' ' + w.res.text.slice(0, 160));
  ok('its photo is counted from the stored photos', l2.j.workEntries.find((e) => e.id === w.entryId).photoCount === 1);
  ok('and it still reaches Drive', stuck.rows(w.entryId)[0].status === 'synced' && stuck.drive.inFolder(PHOTO_FOLDER).length === 1, JSON.stringify(stuck.rows(w.entryId)));
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
