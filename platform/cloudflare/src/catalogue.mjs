function abortAfter(ms) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  if (t && typeof t.unref === 'function') t.unref();
  return c.signal;
}
/* ============================================================================
   Quotation Studio — equipment catalogue sync (Google Drive .xlsm -> D1)
   ----------------------------------------------------------------------------
   Explicit data sync: POST /api/catalogue/sync reads the Excel
   workbook from Drive, extracts the three catalogue tables and stores
   them in D1. The app's built-in catalogue-data.js stays as the fallback.

   Column mappings retain extract_catalogue.ps1; named tables expand these
   legacy baseline row ranges:
     MODULE_DB   tblModule  rows 5..316,   cols 1..22
     INVERTER_DB tblInv     rows 6..145,   cols 1..23 (+ X..AC optimizer pairing)
     CABLE_DB    tblCable   rows 6..113,   cols 1..11
   The optimizer database is a fixed block below tblInv (title, header, rows,
   note). It is read by header detection, never by a hard-coded row number.
   ============================================================================ */
'use strict';

import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
/* The workbook reader itself (zip + XML scanning + row extraction) lives in
   assets/js/catalogue-reader.js so a browser can run the very same code.
   Cloudflare's Workers Free plan allows 10 ms of CPU per request; reading the
   1.5 MB workbook needs several times that, so the Worker relays the file
   (openCatalogueWorkbook) and saves what the browser read (importCatalogueRows).
   The original one-request sync below is unchanged for hosts without that limit. */
import reader from '../../../assets/js/catalogue-reader.js';

export const KIND_SPECS = reader.KIND_SPECS;
export const parseSheetXml = reader.parseSheetXml;
export const parseSharedStrings = reader.parseSharedStrings;
export const resolveSheets = reader.resolveSheets;

async function sha256Hex(bytes) {
  try {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Buffer.from(digest).toString('hex');
  } catch (_) {
    return createHash('sha256').update(bytes).digest('hex');
  }
}

async function md5Hex(bytes) {
  try {
    const digest = await crypto.subtle.digest('MD5', bytes);
    return Buffer.from(digest).toString('hex');
  } catch (_) {
    return createHash('md5').update(bytes).digest('hex');
  }
}

/* Full pipeline: bytes of the .xlsm -> { modules, inverters, cables, optimizers }. */
export async function extractCatalogue(buffer, fileName) {
  return reader.extractCatalogue(buffer, fileName, { inflateRaw: inflateRawSync, sha256Hex });
}

/* ---------------- Google Drive fetch ---------------- */

function notConfigured(what) {
  const e = new Error('Catalogue sync is not configured: ' + what +
    '. Set the GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON worker secret (full service-account JSON; use GDRIVE_FOLDER_ID or GDRIVE_FILE_ID to point at the workbook), or GDRIVE_MODE=public with GDRIVE_FILE_ID.');
  e.code = 'NOT_CONFIGURED';
  return e;
}

function b64url(s) { return Buffer.from(s).toString('base64url'); }

/* Workers' node:crypto has no createSign; sign the Drive JWT with WebCrypto. */
function pemToDer(pem) {
  const body = String(pem || '').replace(/\\n/g, '\n')
    .replace(/-----BEGIN [^-]+-----|-----END [^-]+-----/g, '')
    .replace(/\s/g, '');
  if (!body) throw new Error('Google Drive service account private key is missing.');
  const binary = atob(body);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/* Isolate-local caches. Cloudflare keeps an isolate warm for minutes, and the
   app re-checks status on focus/visibility, so without these every check paid
   a fresh JWT sign + token mint. Nothing here outlives the isolate. */
const tokenCache = { key: '', token: '', expiresAt: 0 };
const fileIdCache = new Map(); // folderId -> { id, at }

async function serviceAccountToken(email, pem) {
  const cacheKey = email + '|' + createHash('sha256').update(String(pem)).digest('hex').slice(0, 16);
  if (tokenCache.key === cacheKey && tokenCache.token && tokenCache.expiresAt > Date.now()) return tokenCache.token;
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({
    iss: email,
    scope: 'https://www.googleapis.com/auth/drive.readonly',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  }));
  const unsigned = header + '.' + claims;
  let key;
  try {
    key = await crypto.subtle.importKey('pkcs8', pemToDer(pem),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  } catch (_) { throw new Error('Google Drive service account private key is unusable.'); }
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
  const assertion = unsigned + '.' + Buffer.from(new Uint8Array(signature)).toString('base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', signal: abortAfter(10000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error('Google Drive token failed (' + res.status + '): ' + (data.error_description || data.error || 'unknown'));
  const ttl = Math.max(60, Number(data.expires_in || 3600) - 300) * 1000;
  tokenCache.key = cacheKey; tokenCache.token = data.access_token; tokenCache.expiresAt = Date.now() + ttl;
  return data.access_token;
}

async function findInFolder(folderId, token, force = false) {
  const cached = fileIdCache.get(folderId);
  if (!force && cached && Date.now() - cached.at < 5 * 60000) return cached.id;
  const q = "(name contains 'Software Engine' or name contains 'Solar_EPC') and '" + folderId + "' in parents and mimeType != 'application/vnd.google-apps.folder' and trashed = false";
  const url = 'https://www.googleapis.com/drive/v3/files?q=' + encodeURIComponent(q) +
    '&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,modifiedTime,size)&orderBy=modifiedTime%20desc&pageSize=10';
  const res = await fetch(url, { headers: { Authorization: 'Bearer ' + token }, signal: abortAfter(10000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error('Google Drive search failed (' + res.status + '): ' + (data.error && data.error.message || 'unknown'));
  const hit = (data.files || []).find((f) => /\.xlsm$/i.test(f.name));
  if (!hit) throw new Error('No Software Engine / Solar_EPC *.xlsm workbook found in the Drive folder. Check that the Desktop → Drive sync has run.');
  fileIdCache.set(folderId, { id: hit.id, at: Date.now() });
  return hit.id;
}

const MAX_WORKBOOK_BYTES = 10 * 1024 * 1024;
const ACTIVE_SOFTWARE_ENGINE_FILE_ID = '1BaCB5Lwslopl1P4sHahtkw-8Fltk3pyc';
const RETIRED_CATALOGUE_FILE_IDS = new Map([
  ['17V9Os-1ZV-_0dpoHQwvTcNwLdAdQz_Gh', ACTIVE_SOFTWARE_ENGINE_FILE_ID],
  ['1aHEhZILyUyXxH98ywkI1B6V8jjMsODF9', ACTIVE_SOFTWARE_ENGINE_FILE_ID],
  ['1zti8X4x6-qNOan4mEM3nB3vKVIZqCf2Y', ACTIVE_SOFTWARE_ENGINE_FILE_ID],
  ['1n9FVAjL0PexacwJI9IdwMrXYvUQaAQxy', ACTIVE_SOFTWARE_ENGINE_FILE_ID],
  ['1lEFxKmXxX6rvDf2Ob7Tf-husx-fVdFaO', ACTIVE_SOFTWARE_ENGINE_FILE_ID],
  ['1T3zl2sCGyiS6P_AV9qL1R4Z_3nORcQUw', ACTIVE_SOFTWARE_ENGINE_FILE_ID],
  ['1JoikXXXV6N1wALscXq80BpKaUyVsKmzx', ACTIVE_SOFTWARE_ENGINE_FILE_ID],
  ['1ZnNE9lpjYW-W5XcQAPqiJOp2D4mtY-VmybllRHh7hIA', ACTIVE_SOFTWARE_ENGINE_FILE_ID]
]);
const sourceChecks = new Map(); // Isolate-local metadata cache only; no workbook polling/writes.
export function clearCatalogueStatusCache() { sourceChecks.clear(); }

export function normalizeCatalogueFileId(raw) {
  let value = String(raw || '').trim();
  if (!value) return '';
  const pathMatch = /\/d\/([A-Za-z0-9_-]{15,})/.exec(value) || /[?&]id=([A-Za-z0-9_-]{15,})/.exec(value);
  if (pathMatch) value = pathMatch[1];
  return RETIRED_CATALOGUE_FILE_IDS.get(value) || value;
}

function configuredFileId(env) {
  const raw = [env.GOOGLE_DRIVE_PRODUCT_CATALOG_FILE_ID, env.GOOGLE_DRIVE_MODULE_CATALOG_FILE_ID, env.GOOGLE_DRIVE_CATALOGUE_FILE_ID, env.GDRIVE_FILE_ID]
    .map(value => String(value || '').trim()).find(Boolean) || '';
  return normalizeCatalogueFileId(raw);
}

async function resolveSource(env) {
  const mode = String(env.GDRIVE_MODE || 'service').toLowerCase();
  let id = configuredFileId(env);
  const folderId = String(env.GDRIVE_FOLDER_ID || env.GOOGLE_DRIVE_FOLDER_ID || '').trim();
  if (mode === 'public') {
    if (!id) throw notConfigured('catalogue file ID missing');
    return { id, mode, folderId: '', token: '', headers: {} };
  }
  let account;
  try { account = JSON.parse(env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON || '{}'); }
  catch (_) { throw notConfigured('service account configuration invalid'); }
  if (!account.client_email || !account.private_key) throw notConfigured('service account configuration missing');
  const token = await serviceAccountToken(account.client_email, account.private_key);
  if (!id && folderId) id = await findInFolder(folderId, token);
  if (!id) throw notConfigured('catalogue file ID missing');
  return { id, mode, folderId, token, headers: { Authorization: 'Bearer ' + token } };
}

async function sourceMetadata(source) {
  const { id, mode, headers } = source;
  const base = { fileId: id, workbookUrl: 'https://drive.google.com/file/d/' + encodeURIComponent(id) + '/view',
    fileName: 'Connected Excel workbook', revision: '', modifiedAt: '', checkedAt: new Date().toISOString() };
  if (mode === 'public') return { ...base, reason: 'Public-link mode cannot verify workbook changes. Sync manually.' };
  const url = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) +
    '?supportsAllDrives=true&fields=id,name,mimeType,modifiedTime,md5Checksum,version,size,trashed';
  const response = await fetch(url, { headers, redirect: 'manual', signal: abortAfter(10000) });
  if (response.status === 404 && source.folderId && source.token && !source.recovered) {
    const nextId = await findInFolder(source.folderId, source.token, true);
    if (nextId && nextId !== id) { source.id = nextId; source.recovered = true; return sourceMetadata(source); }
  }
  if (!response.ok) throw new Error('The connected workbook is unavailable. Check its file-scoped Viewer access.');
  const meta = await response.json();
  if (meta.trashed && source.folderId && source.token && !source.recovered) {
    const nextId = await findInFolder(source.folderId, source.token, true);
    if (nextId && nextId !== id) { source.id = nextId; source.recovered = true; return sourceMetadata(source); }
  }
  if (meta.id !== id || meta.trashed || !/\.xls[mx]$/i.test(meta.name || '') || Number(meta.size) > MAX_WORKBOOK_BYTES) {
    throw new Error('The connected file must be an available Excel workbook of at most 10 MB.');
  }
  return { ...base, fileName: meta.name, modifiedAt: meta.modifiedTime || '', checksum: meta.md5Checksum || '',
    revision: String(meta.md5Checksum || meta.version || meta.modifiedTime || '') };
}

async function boundedBytes(response) {
  const declared = Number(response.headers.get('content-length'));
  if (declared > MAX_WORKBOOK_BYTES) throw new Error('Excel workbook exceeds 10 MB.');
  if (declared > 0 && declared <= MAX_WORKBOOK_BYTES) {
    const buf = await response.arrayBuffer();
    if (buf.byteLength > MAX_WORKBOOK_BYTES) throw new Error('Excel workbook exceeds 10 MB.');
    return new Uint8Array(buf);
  }
  const reader = response.body.getReader(), chunks = []; let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      total += value.byteLength;
      if (total > MAX_WORKBOOK_BYTES) { await reader.cancel(); throw new Error('Excel workbook exceeds 10 MB.'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

/* A metadata check never downloads the workbook or mutates the saved catalogue. */
export async function catalogueStatus(env, db, fresh = false) {
  const meta = await readCatalogueMeta(db);
  const cacheKey = JSON.stringify([configuredFileId(env), env.GDRIVE_FOLDER_ID || '', env.GDRIVE_MODE || 'service']);
  let checked = sourceChecks.get(cacheKey);
  if (fresh || !checked || Date.now() - checked.at >= 60000) {
    const source = await resolveSource(env);
    const current = await sourceMetadata(source);
    checked = { at: Date.now(), current };
    if (sourceChecks.size >= 8) sourceChecks.clear();
    sourceChecks.set(cacheKey, checked);
  }
  const current = checked.current;
  const unverified = !current.revision || !meta.fileId || !meta.sourceRevision;
  const status = !meta.syncedAt ? 'not-synced' : unverified ? 'unknown'
    : meta.fileId !== current.fileId || meta.sourceRevision !== current.revision ? 'outdated' : 'up-to-date';
  return { ...current, status, syncedAt: meta.syncedAt || '', sha: meta.sha || '', counts: meta.counts || {},
    reason: current.reason || (meta.syncedAt && unverified ? 'Sync once to verify the existing catalogue against the connected Excel workbook.' : ''), sourceSelection: configuredFileId(env) ? 'file' : 'folder-latest' };
}

/* Returns verified bytes from the same exact file exposed by the metadata route.
   Never mark bytes current if the file changes while being downloaded. */
export async function fetchCatalogueWorkbook(env) {
  const source = await resolveSource(env);
  const before = await sourceMetadata(source);
  const url = source.mode === 'public'
    ? 'https://drive.google.com/uc?export=download&id=' + encodeURIComponent(source.id)
    : 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(source.id) + '?alt=media&supportsAllDrives=true';
  const response = await fetch(url, { headers: source.headers, signal: abortAfter(20000) });
  if (!response.ok) throw new Error('The connected Excel workbook could not be downloaded.');
  const bytes = await boundedBytes(response);
  const [after, digest] = await Promise.all([
    source.mode === 'public' ? Promise.resolve(before) : sourceMetadata(source),
    before.checksum ? md5Hex(bytes) : Promise.resolve('')
  ]);
  if (before.revision !== after.revision || (before.checksum && digest !== before.checksum)) {
    throw new Error('Excel changed during sync. Save the workbook and sync again. The previous catalogue has been kept.');
  }
  return { bytes, name: before.fileName, sourceMeta: before };
}

/* ---------------- browser-side sync (CPU-free for the Worker) ---------------- */

function coded(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/* Step 1: hand the exact workbook bytes to the owner/admin's browser WITHOUT
   buffering, hashing or unpacking them here. The metadata travels with the
   bytes so the browser can prove (md5) it read the revision announced. */
export async function openCatalogueWorkbook(env) {
  const source = await resolveSource(env);
  if (source.mode === 'public') throw coded('CATALOGUE_BROWSER_SYNC_UNSUPPORTED', 'Public-link mode cannot verify the workbook revision.');
  const sourceMeta = await sourceMetadata(source);
  if (!sourceMeta.revision) throw coded('CATALOGUE_BROWSER_SYNC_UNSUPPORTED', 'The workbook revision is not available.');
  const url = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(source.id) + '?alt=media&supportsAllDrives=true';
  /* Bound the wait for Drive to answer, not the relay itself: the body is
     streamed to the browser and may legitimately take longer on a slow link. */
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  let response;
  try { response = await fetch(url, { headers: source.headers, signal: controller.signal }); }
  finally { clearTimeout(timer); }
  const refuse = async (message) => {
    try { if (response.body) await response.body.cancel(); } catch (_) { /* nothing left to release */ }
    return new Error(message);
  };
  if (!response.ok || !response.body) throw await refuse('The connected Excel workbook could not be downloaded.');
  if (Number(response.headers.get('content-length')) > MAX_WORKBOOK_BYTES) throw await refuse('Excel workbook exceeds 10 MB.');
  return { body: response.body, sourceMeta };
}

/* Step 2: the browser returns the rows it read with the shared reader. They
   are checked against the shapes that reader's own extractors produce, and a
   catalogue is never marked current unless Drive still serves that revision. */
export async function importCatalogueRows(env, db, payload) {
  const catalogue = reader.validateCatalogue(payload);
  const fileId = typeof payload.fileId === 'string' ? payload.fileId : '';
  const revision = typeof payload.revision === 'string' ? payload.revision : '';
  if (!fileId || fileId.length > 200 || !revision || revision.length > 200) {
    throw coded('INVALID_CATALOGUE_PAYLOAD', 'Catalogue data was not accepted: workbook revision missing.');
  }
  const source = await resolveSource(env);
  if (source.mode === 'public') throw coded('CATALOGUE_BROWSER_SYNC_UNSUPPORTED', 'Public-link mode cannot verify the workbook revision.');
  const current = await sourceMetadata(source);
  if (!current.revision || current.fileId !== fileId || current.revision !== revision) {
    throw coded('CATALOGUE_SOURCE_CHANGED', 'Excel changed during sync. Save the workbook and sync again. The previous catalogue has been kept.');
  }
  const syncedAt = new Date().toISOString();
  const counts = await storeCatalogue(db, { ...catalogue, fileName: current.fileName }, { ...current, source: current.fileName, syncedAt });
  sourceChecks.clear();
  return { syncedAt, source: current.fileName, sha: catalogue.sha, counts };
}

/* ---------------- D1 storage ---------------- */

export async function storeCatalogue(db, catalogue, meta) {
  const rows = [];
  // Excel can legitimately repeat a model name across rating bins, or even
  // repeat an identical row. Keep every row using a snapshot-local row key;
  // the original make/model/ratings remain untouched in row_json.
  const add = (kind, list) => list.forEach((r, index) => rows.push([kind, String(r.make || r.label || ''), String(index).padStart(5, '0') + '|' + String(r.model || r.make || ''), JSON.stringify(r)]));
  add('modules', catalogue.modules);
  add('inverters', catalogue.inverters);
  add('cables', catalogue.cables);
  // D1 bind() returns a NEW statement: retain every row, not just one per chunk.
  // One batch transaction replaces rows + metadata atomically; failed writes roll back.
  const stmts = [db.prepare('DELETE FROM equipment_catalogue')];
  // 20 rows = 80 bind parameters, safely below D1's 100-parameter bound while
  // keeping a ~500-row catalogue around ~35 statements in one atomic batch.
  for (let i = 0; i < rows.length; i += 20) {
    const chunk = rows.slice(i, i + 20);
    const sql = 'INSERT INTO equipment_catalogue (kind, make, model, row_json) VALUES ' + chunk.map(() => '(?, ?, ?, ?)').join(', ');
    stmts.push(db.prepare(sql).bind(...chunk.flat()));
  }
  /* The optimizer block is small and is not a product table: it is stored as
     one meta document, which needs no schema change. */
  const optimizers = Array.isArray(catalogue.optimizers) ? catalogue.optimizers : [];
  const metaRows = [
    ['sha', String(catalogue.sha || '')],
    ['syncedAt', String(meta.syncedAt || new Date().toISOString())],
    ['source', String(meta.source || catalogue.fileName || '')],
    ['fileId', String(meta.fileId || '')],
    ['sourceRevision', String(meta.revision || '')],
    ['sourceModifiedAt', String(meta.modifiedAt || '')],
    ['optimizers', JSON.stringify(optimizers)],
    ['counts', JSON.stringify({ modules: catalogue.modules.length, inverters: catalogue.inverters.length, cables: catalogue.cables.length, optimizers: optimizers.length })]
  ];
  stmts.push(...metaRows.map(([k, v]) => db.prepare('INSERT OR REPLACE INTO equipment_catalogue_meta (key, value) VALUES (?, ?)').bind(k, v)));
  await db.batch(stmts);
  return { modules: catalogue.modules.length, inverters: catalogue.inverters.length, cables: catalogue.cables.length, optimizers: optimizers.length };
}

export async function readCatalogueMeta(db) {
  const metaRes = await db.prepare("SELECT key, value FROM equipment_catalogue_meta").all();
  const meta = {};
  for (const r of metaRes.results || []) meta[r.key] = r.value;
  try { meta.counts = JSON.parse(meta.counts || '{}'); } catch (_) { meta.counts = {}; }
  return meta;
}

export async function readCatalogue(db) {
  const meta = await readCatalogueMeta(db);
  if (!meta.syncedAt) return null;
  const rowsRes = await db.prepare('SELECT kind, row_json FROM equipment_catalogue ORDER BY kind, make, model').all();
  const out = { modules: [], inverters: [], cables: [], optimizers: [], syncedAt: meta.syncedAt, source: meta.source || '', sha: meta.sha || '', counts: {} };
  try { out.optimizers = JSON.parse(meta.optimizers || '[]'); } catch (_) { out.optimizers = []; }
  if (!Array.isArray(out.optimizers)) out.optimizers = [];
  for (const r of rowsRes.results || []) {
    try {
      if (r.kind === 'modules') out.modules.push(JSON.parse(r.row_json));
      else if (r.kind === 'inverters') out.inverters.push(JSON.parse(r.row_json));
      else if (r.kind === 'cables') out.cables.push(JSON.parse(r.row_json));
    } catch { /* skip corrupt row */ }
  }
  out.counts = meta.counts;
  return out;
}

/* Convenience: full sync pipeline used by the POST route. */
export async function syncCatalogue(env, db) {
  const { bytes, name, sourceMeta } = await fetchCatalogueWorkbook(env);
  const catalogue = await extractCatalogue(bytes, name);
  const syncedAt = new Date().toISOString();
  const counts = await storeCatalogue(db, catalogue, { ...sourceMeta, source: name, syncedAt });
  sourceChecks.clear();
  return {
    syncedAt,
    source: name,
    sha: catalogue.sha,
    counts,
    catalogue: {
      syncedAt,
      source: name,
      sha: catalogue.sha,
      modules: catalogue.modules,
      inverters: catalogue.inverters,
      cables: catalogue.cables,
      optimizers: catalogue.optimizers || []
    }
  };
}
