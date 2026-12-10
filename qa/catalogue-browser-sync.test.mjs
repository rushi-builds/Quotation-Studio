/* Browser-side Excel catalogue sync (worker + shared reader).
   Run: node --test qa/catalogue-browser-sync.test.mjs

   Why this exists: on Cloudflare's Workers Free plan a request has 10 ms of
   CPU, and reading the catalogue workbook inside the Worker needs several
   times that, so "Sync" kept ending in "Retry sync". The owner/admin's browser
   now reads the workbook with the SAME reader the server uses; the Worker only
   relays the file and saves the rows. These tests pin, without any live
   account, workbook, database or network:

     1. the shared reader gives the identical catalogue through the browser
        path (DecompressionStream + WebCrypto) and the server path (node:zlib);
     2. the two new routes keep the owner/admin gate, never save a catalogue
        for a workbook revision Drive no longer serves, and reject anything
        the reader's own extractors could not have produced;
     3. what the browser route stores is byte-for-byte what the original
        one-request sync stores. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { memDb } from './catalogue-db-fixture.mjs';
import { extractCatalogue } from '../platform/cloudflare/src/catalogue.mjs';
import worker from '../platform/cloudflare/src/worker.js';

const reader = createRequire(import.meta.url)('../assets/js/catalogue-reader.js');
const FIXTURE = readFileSync(new URL('./fixtures/catalogue-fixture.xlsm', import.meta.url));
const FILE_ID = 'exact-fixture-workbook';
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ACCOUNT = { client_email: 'catalogue@example.test', private_key: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) };
const md5 = (bytes) => createHash('md5').update(bytes).digest('hex');
const snapshot = (db) => JSON.stringify({ rows: db.rows, meta: [...db.meta] });

/* One disposable workspace per test: its own D1 stand-in and its own Drive. */
function workspace(extraEnv = {}) {
  const db = memDb();
  const drive = { bytes: FIXTURE, name: 'Exact catalogue.xlsm', modified: '2026-12-10T05:00:00Z', fail: false, requests: [] };
  const env = { GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON: JSON.stringify(ACCOUNT), GOOGLE_DRIVE_PRODUCT_CATALOG_FILE_ID: FILE_ID, DB: db, ...extraEnv };
  const fetchStub = async (url, options = {}) => {
    const u = new URL(String(url));
    drive.requests.push((options.method || 'GET') + ' ' + u.hostname + u.pathname + (u.searchParams.get('alt') ? '?alt=media' : ''));
    if (u.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'disposable-test-token' });
    assert.equal(u.pathname, '/drive/v3/files/' + FILE_ID, 'only the configured workbook is ever requested');
    assert.equal(options.headers.Authorization, 'Bearer disposable-test-token');
    if (drive.fail) return new Response('', { status: 503 });
    if (u.searchParams.get('alt') === 'media') return new Response(drive.bytes);
    return Response.json({ id: FILE_ID, name: drive.name, mimeType: 'application/vnd.ms-excel.sheet.macroEnabled.12',
      md5Checksum: md5(drive.bytes), modifiedTime: drive.modified, version: '7', size: drive.bytes.length });
  };
  const call = async (route, { method = 'GET', token = 'owner-token', body, env: override } = {}) => {
    const original = globalThis.fetch;
    globalThis.fetch = fetchStub;
    try {
      return await worker.fetch(new Request('https://workspace.test/api/' + route, {
        method, headers: { ...(token ? { 'X-QS-Session': token } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
      }), override || env);
    } finally { globalThis.fetch = original; }
  };
  return { db, drive, env, call };
}

/* What the owner/admin's browser does after pressing Sync. */
async function browserRead(response) {
  assert.equal(response.status, 200);
  const source = JSON.parse(Buffer.from(response.headers.get('X-Catalogue-Source'), 'base64url').toString('utf8'));
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.equal(reader.md5Hex(bytes), source.checksum, 'the browser can prove it holds the announced revision');
  const read = await reader.extractCatalogue(bytes, source.fileName);          // browser defaults: no node modules
  return { source, bytes, payload: { v: reader.PAYLOAD_VERSION, fileId: source.fileId, revision: source.revision, sha: read.sha,
    modules: read.modules, inverters: read.inverters, cables: read.cables, optimizers: read.optimizers } };
}

test('the reader is one dependency-free file that loads as a plain script and as a module', () => {
  const source = readFileSync(new URL('../assets/js/catalogue-reader.js', import.meta.url), 'utf8');
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');   // comments may name node:zlib; code may not use it
  assert.doesNotMatch(code, /^\s*(import|export)\s/m, 'no module syntax: the page loads it with a plain script tag');
  assert.doesNotMatch(code, /\brequire\(|node:|\bBuffer\b|\bprocess\./, 'nothing a browser does not have');
  for (const name of ['extractCatalogue', 'validateCatalogue', 'md5Hex', 'parseSheetXml', 'parseSharedStrings', 'resolveSheets']) {
    assert.equal(typeof reader[name], 'function', name);
  }
  assert.equal(reader.PAYLOAD_VERSION, 1);
});

test('md5Hex matches the platform digest on every block boundary', () => {
  assert.equal(reader.md5Hex(new Uint8Array(0)), 'd41d8cd98f00b204e9800998ecf8427e');
  assert.equal(reader.md5Hex(new TextEncoder().encode('abc')), '900150983cd24fb0d6963f7d28e17f72');
  for (const length of [1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 121, 127, 128, 129, 4096, 65537, FIXTURE.length]) {
    const bytes = length === FIXTURE.length ? FIXTURE : randomBytes(length);
    assert.equal(reader.md5Hex(bytes), md5(bytes), 'length ' + length);
  }
  const view = randomBytes(900).subarray(13, 777);
  assert.equal(reader.md5Hex(view), md5(view), 'a view into a larger buffer');
  assert.equal(reader.md5Hex(new Uint8Array(view).buffer), md5(view), 'an ArrayBuffer');
});

test('browser path and server path read the identical catalogue from the same bytes', async () => {
  const server = await extractCatalogue(FIXTURE, 'catalogue-fixture.xlsm');                     // node:zlib, synchronous
  const browser = await reader.extractCatalogue(new Uint8Array(FIXTURE), 'catalogue-fixture.xlsm'); // DecompressionStream + WebCrypto
  assert.equal(JSON.stringify(browser), JSON.stringify(server));
  assert.equal(server.sha, createHash('sha256').update(FIXTURE).digest('hex'));
  assert.equal(server.modules.length, 2); assert.equal(server.inverters.length, 2); assert.equal(server.cables.length, 1);
  await assert.rejects(reader.extractCatalogue(new Uint8Array(FIXTURE.subarray(0, 900)), 'cut.xlsm'), /Not a zip file|Corrupt zip/);
});

test('validateCatalogue accepts exactly what the extractors produce, and nothing else', async () => {
  const read = await extractCatalogue(FIXTURE, 'catalogue-fixture.xlsm');
  const good = () => structuredClone({ v: 1, sha: read.sha, modules: read.modules, inverters: read.inverters, cables: read.cables, optimizers: read.optimizers });
  const accepted = reader.validateCatalogue(good());
  assert.equal(JSON.stringify([accepted.modules, accepted.inverters, accepted.cables, accepted.optimizers, accepted.sha]),
    JSON.stringify([read.modules, read.inverters, read.cables, read.optimizers, read.sha]));

  /* A numeric column may carry the cell's own text when Excel held no number
     there ("13.5 - 15.3"); a text column never becomes a number. */
  const ranged = good(); ranged.inverters[0].kw = '13.5 - 15.3'; ranged.modules[0].weightKg = null;
  assert.doesNotThrow(() => reader.validateCatalogue(ranged));

  const rejects = (label, mutate) => {
    const payload = good(); mutate(payload);
    assert.throws(() => reader.validateCatalogue(payload), (error) => error.code === 'INVALID_CATALOGUE_PAYLOAD', label);
  };
  rejects('wrong version', (p) => { p.v = 2; });
  rejects('missing fingerprint', (p) => { p.sha = 'not-a-sha'; });
  rejects('extra column', (p) => { p.modules[0].extra = 'x'; });
  rejects('missing column', (p) => { delete p.inverters[0].kw; });
  rejects('renamed column', (p) => { p.cables[0].Make = p.cables[0].make; delete p.cables[0].make; });
  rejects('prototype key', (p) => { p.modules[0] = JSON.parse(JSON.stringify(p.modules[0]).replace('"make"', '"__proto__"')); });
  rejects('object in a numeric column', (p) => { p.modules[0].wp = { $gt: 0 }; });
  rejects('array in a text column', (p) => { p.modules[0].model = ['x']; });
  rejects('number in a text column', (p) => { p.inverters[0].make = 5; });
  rejects('boolean value', (p) => { p.cables[0].size = true; });
  rejects('non-finite number', (p) => { p.modules[0].voc = Infinity; });
  rejects('oversized text', (p) => { p.modules[0].series = 'x'.repeat(32768); });
  rejects('module without make', (p) => { p.modules[0].make = ''; });
  rejects('module without wattage', (p) => { p.modules[1].wp = null; });
  rejects('inverter without model', (p) => { p.inverters[1].model = ''; });
  rejects('cable without make', (p) => { p.cables[0].make = ''; });
  rejects('row is an array', (p) => { p.modules[0] = []; });
  rejects('list is not an array', (p) => { p.cables = { 0: p.cables[0] }; });
  rejects('empty product list', (p) => { p.inverters = []; });
  rejects('optimizer list missing', (p) => { delete p.optimizers; });
  rejects('too many rows', (p) => { p.modules = Array.from({ length: 5001 }, () => p.modules[0]); });
  for (const junk of [null, undefined, 'x', 7, []]) assert.throws(() => reader.validateCatalogue(junk), (error) => error.code === 'INVALID_CATALOGUE_PAYLOAD');
});

test('both new routes keep the owner / elevated-admin gate and touch nothing when refused', async () => {
  const { db, drive, call } = workspace();
  for (const token of [null, 'viewer-token', 'sales-token']) {
    assert.equal((await call('catalogue/workbook', { token })).status, 403);
    assert.equal((await call('catalogue/import', { method: 'POST', token, body: { v: 1 } })).status, 403);
  }
  assert.deepEqual(drive.requests, [], 'a refused request never reaches Google Drive');
  assert.equal(db.batches.length, 0);
});

test('workbook relay + rows import stores exactly what the one-request sync stores', async () => {
  const viaBrowser = workspace(), viaServer = workspace();

  const relay = await viaBrowser.call('catalogue/workbook');
  assert.equal(relay.headers.get('Cache-Control'), 'no-store');
  assert.equal(relay.headers.get('Content-Type'), 'application/octet-stream');
  const { source, bytes, payload } = await browserRead(relay);
  assert.deepEqual(Buffer.from(bytes), FIXTURE, 'the exact Drive bytes are relayed');
  assert.deepEqual(source, { fileId: FILE_ID, fileName: 'Exact catalogue.xlsm', revision: md5(FIXTURE), checksum: md5(FIXTURE), modifiedAt: '2026-12-10T05:00:00Z' });
  assert.equal(viaBrowser.db.batches.length, 0, 'relaying the file writes nothing');

  const before = viaBrowser.drive.requests.length;
  const saved = await viaBrowser.call('catalogue/import', { method: 'POST', body: payload });
  assert.equal(saved.status, 200);
  const result = await saved.json();
  assert.equal(result.ok, true); assert.equal(result.sha, payload.sha); assert.equal(result.source, 'Exact catalogue.xlsm');
  assert.deepEqual(result.counts, { modules: 2, inverters: 2, cables: 1, optimizers: 0 });
  assert.equal(result.catalogue, undefined, 'the reply stays small: this browser already holds the rows');
  assert(!viaBrowser.drive.requests.slice(before).some((r) => r.includes('alt=media')), 'saving the rows never downloads the workbook again');
  assert.equal(viaBrowser.db.batches.length, 1, 'one atomic batch');

  assert.equal((await viaServer.call('catalogue/sync', { method: 'POST' })).status, 200);
  const strip = (db) => JSON.stringify({ rows: db.rows, meta: [...db.meta].filter(([key]) => key !== 'syncedAt').sort() });
  assert.equal(strip(viaBrowser.db), strip(viaServer.db), 'rows and metadata are identical to the one-request sync');

  const status = await (await viaBrowser.call('catalogue/status?fresh=1')).json();
  assert.equal(status.status, 'up-to-date'); assert.equal(status.sha, payload.sha);
  const staff = await (await viaBrowser.call('catalogue', { token: 'sales-token' })).json();
  assert.equal(staff.catalogue.modules.length, 2, 'staff read the catalogue an admin browser saved');
});

test('an ADMIN_EMAIL-designated admin can sync through the browser routes', async () => {
  const { call, env, db } = workspace();
  const asAdmin = { ...env, ADMIN_EMAIL: 'sales@example.test' };
  const { payload } = await browserRead(await call('catalogue/workbook', { token: 'sales-token', env: asAdmin }));
  assert.equal((await call('catalogue/import', { method: 'POST', token: 'sales-token', env: asAdmin, body: payload })).status, 200);
  assert.equal(db.rows.length, 5);
  assert.equal((await call('catalogue/import', { method: 'POST', token: 'admin-token', body: payload })).status, 200, 'elevated admin (is_admin) too');
});

test('a catalogue is never saved for a workbook revision Drive no longer serves', async () => {
  const { db, drive, call } = workspace();
  const first = await browserRead(await call('catalogue/workbook'));
  assert.equal((await call('catalogue/import', { method: 'POST', body: first.payload })).status, 200);
  const good = snapshot(db);

  drive.bytes = Buffer.concat([FIXTURE, Buffer.from('saved again in Excel')]);          // edited while the browser was reading
  let response = await call('catalogue/import', { method: 'POST', body: first.payload });
  assert.equal(response.status, 409);
  let body = await response.json();
  assert.equal(body.code, 'CATALOGUE_SOURCE_CHANGED'); assert.match(body.error, /Excel changed during sync/);
  assert.equal(snapshot(db), good, 'the last good catalogue is kept');

  drive.bytes = FIXTURE;
  response = await call('catalogue/import', { method: 'POST', body: { ...first.payload, fileId: 'another-workbook' } });
  assert.equal(response.status, 409, 'rows read from another file are refused');
  for (const broken of [{ ...first.payload, revision: '' }, { ...first.payload, fileId: 'x'.repeat(201) }]) {
    response = await call('catalogue/import', { method: 'POST', body: broken });
    assert.equal(response.status, 400); assert.equal((await response.json()).code, 'INVALID_CATALOGUE_PAYLOAD');
  }
  assert.equal(snapshot(db), good);
});

test('tampered or malformed rows are refused with the reason, and nothing is written', async () => {
  const { db, call } = workspace();
  const { payload } = await browserRead(await call('catalogue/workbook'));
  const tampered = structuredClone(payload); tampered.modules[0].wp = { $gt: 0 };
  let response = await call('catalogue/import', { method: 'POST', body: tampered });
  assert.equal(response.status, 400);
  let body = await response.json();
  assert.equal(body.code, 'INVALID_CATALOGUE_PAYLOAD'); assert.match(body.error, /modules row 1 value of wp/);
  response = await call('catalogue/import', { method: 'POST', body: '{"v":1,' });
  assert.equal(response.status, 400, 'invalid JSON');
  response = await call('catalogue/import', { method: 'POST', body: {} });
  assert.equal(response.status, 400, 'empty body');
  assert.equal(db.batches.length, 0);
  assert.equal(db.rows.length, 0);
});

test('failures say why: Drive outage, storage failure, unsupported public mode, not configured', async () => {
  const { db, drive, call, env } = workspace();
  const { payload } = await browserRead(await call('catalogue/workbook'));
  assert.equal((await call('catalogue/import', { method: 'POST', body: payload })).status, 200);
  const good = snapshot(db);

  db.failBatch = true;
  let response = await call('catalogue/import', { method: 'POST', body: payload });
  let body = await response.json();
  assert.equal(response.status, 502); assert.equal(body.code, 'CATALOGUE_IMPORT_FAILED'); assert.match(body.detail, /Simulated D1 failure/);
  assert.equal(snapshot(db), good, 'a failed write rolls back');
  db.failBatch = false;

  drive.fail = true;
  response = await call('catalogue/workbook'); body = await response.json();
  assert.equal(response.status, 502); assert.equal(body.code, 'CATALOGUE_SOURCE_UNAVAILABLE'); assert.match(body.detail, /workbook is unavailable/);
  response = await call('catalogue/sync', { method: 'POST' }); body = await response.json();
  assert.equal(response.status, 502); assert.equal(body.code, 'CATALOGUE_SYNC_FAILED');
  assert.match(body.detail, /workbook is unavailable/, 'the one-request sync now names its cause too');
  assert.doesNotMatch(JSON.stringify(body), /disposable-test-token|PRIVATE KEY/, 'no credential in any reply');
  drive.fail = false;

  const publicMode = { ...env, GDRIVE_MODE: 'public' };
  response = await call('catalogue/workbook', { env: publicMode });
  assert.equal(response.status, 501); assert.equal((await response.json()).code, 'CATALOGUE_BROWSER_SYNC_UNSUPPORTED');
  response = await call('catalogue/import', { method: 'POST', body: payload, env: publicMode });
  assert.equal(response.status, 501);

  response = await call('catalogue/workbook', { env: { DB: db } });
  assert.equal(response.status, 503); assert.equal((await response.json()).code, 'NOT_CONFIGURED');
  assert.equal(snapshot(db), good);
});

test('the server-side work of an import stays far below the workbook read it replaces', async () => {
  /* Not a wall-clock budget (CI machines vary): the import must not unzip,
     scan or hash a workbook, so its payload work is bounded by the rows. */
  const read = await extractCatalogue(FIXTURE, 'catalogue-fixture.xlsm');
  const rows = Array.from({ length: 250 }, (_, n) => ({ ...read.modules[0], model: 'M-' + n }));
  const payload = JSON.stringify({ v: 1, sha: read.sha, modules: rows, inverters: read.inverters, cables: read.cables, optimizers: [] });
  const source = readFileSync(new URL('../platform/cloudflare/src/catalogue.mjs', import.meta.url), 'utf8');
  const importer = source.slice(source.indexOf('export async function importCatalogueRows'), source.indexOf('/* ---------------- D1 storage'));
  assert.doesNotMatch(importer, /extractCatalogue|fetchCatalogueWorkbook|inflateRaw|md5Hex|sha256Hex|alt=media/, 'importCatalogueRows never reads a workbook');
  const relay = source.slice(source.indexOf('export async function openCatalogueWorkbook'), source.indexOf('/* Step 2:'));
  assert.doesNotMatch(relay, /arrayBuffer|boundedBytes|md5Hex|sha256Hex|extractCatalogue/, 'openCatalogueWorkbook streams; it never buffers or hashes the file');
  assert.equal(reader.validateCatalogue(JSON.parse(payload)).modules.length, 250);
});
