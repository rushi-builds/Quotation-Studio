// TEMPORARY diagnostic (branch only, removed right after use).
// Runs the production Worker bundle in real workerd with a real local D1 and the
// repository's schema, feeds it a workbook through a mocked Google edge, and
// reports what /api/catalogue/* answer. Prints statuses and error text only.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { generateKeyPairSync, createHash, createVerify } from 'node:crypto';
const REPO = process.env.REPO || process.cwd();
const require = createRequire(path.join(REPO, 'platform/cloudflare/'));
const { Miniflare, Response: MfResponse } = require('miniflare');
const BUNDLE = process.env.BUNDLE, WORKBOOK = readFileSync(process.env.WORKBOOK);
const FILE_ID = '1BaCB5Lwslopl1P4sHahtkw-8Fltk3pyc', FOLDER_ID = '1blWuqFTX6IRwEOds-b-WcphPwovkYkA0';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const SA = { type: 'service_account', client_email: 'probe@example.iam.gserviceaccount.com', private_key: privateKey };
const md5 = createHash('md5').update(WORKBOOK).digest('hex');
const meta = { id: FILE_ID, name: 'Software Engine.xlsm', mimeType: 'application/vnd.ms-excel.sheet.macroenabled.12', modifiedTime: '2026-12-09T19:00:00.031Z', md5Checksum: md5, version: '577', size: String(WORKBOOK.length), trashed: false };
async function google(request) {
  const url = new URL(request.url);
  if (url.host === 'oauth2.googleapis.com') {
    const [h, c, sig] = String(new URLSearchParams(await request.text()).get('assertion')).split('.');
    const ok = createVerify('RSA-SHA256').update(h + '.' + c).verify(publicKey, Buffer.from(sig, 'base64url'));
    return ok ? MfResponse.json({ access_token: 'tok', expires_in: 3599 }) : MfResponse.json({ error: 'invalid_grant' }, { status: 400 });
  }
  if (url.host === 'www.googleapis.com' && url.pathname === '/drive/v3/files/' + FILE_ID) {
    if (url.searchParams.get('alt') === 'media') return new MfResponse(WORKBOOK, { headers: { 'content-length': String(WORKBOOK.length) } });
    return MfResponse.json(meta);
  }
  if (url.host === 'www.googleapis.com' && url.pathname === '/drive/v3/files') return MfResponse.json({ files: [meta] });
  return MfResponse.json({ error: { message: 'unexpected outbound' } }, { status: 599 });
}
const runtimeLines = [];
const grab = (stream) => { stream.setEncoding('utf8'); stream.on('data', (d) => String(d).split('\n').forEach((l) => { if (l.trim() && !/^stack:/.test(l)) runtimeLines.push(l.slice(0, 400)); })); };
const mf = new Miniflare({
  modules: true, scriptPath: BUNDLE, modulesRoot: path.dirname(BUNDLE), modulesRules: [{ type: 'ESModule', include: ['**/*.js', '**/*.mjs'] }],
  compatibilityDate: '2024-11-12', compatibilityFlags: ['nodejs_compat'], d1Databases: { DB: 'probe-db' },
  bindings: { APP_NAME: 'Quotation Studio', GOOGLE_DRIVE_PRODUCT_CATALOG_FILE_ID: FILE_ID, GDRIVE_FOLDER_ID: FOLDER_ID, GEMINI_ENABLED: 'true', GEMINI_MODEL: 'gemini-3.1-flash-lite', OAUTH_GOOGLE_ENABLED: 'false',
    OAUTH_PUBLIC_ORIGIN: 'https://qs-studio-rushi.ktmenergyexperts.workers.dev', OWNER_EMAIL: 'ktmenergyexperts@gmail.com', ADMIN_EMAIL: 'rushidhumal.04@gmail.com', PHONE_ENABLED: 'false', GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON: JSON.stringify(SA) },
  outboundService: google, handleRuntimeStdio: (out, err) => { grab(out); grab(err); },
});
const db = await mf.getD1Database('DB');
for (const s of JSON.parse(readFileSync(process.env.SCHEMA_JSON, 'utf8'))) await db.prepare(s).run();
const now = new Date().toISOString(), exp = new Date(Date.now() + 6 * 3600e3).toISOString();
const cols = async (t) => (await db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all()).results.map((r) => r.name);
const ucols = await cols('users'), scols = await cols('sessions');
const ins = async (t, allowed, row) => { const k = Object.keys(row).filter((x) => allowed.includes(x)); await db.prepare(`INSERT INTO ${t} (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).bind(...k.map((x) => row[x])).run(); };
await ins('users', ucols, { id: 'u-owner', email: 'ktmenergyexperts@gmail.com', name: 'Owner', role: 'owner', password_hash: 'x', created_at: now, updated_at: now });
await ins('sessions', scols, { token: 'tok-owner', user_id: 'u-owner', created_at: now, expires_at: exp });
const out = [];
async function call(method, p) {
  const t0 = Date.now();
  const r = await mf.dispatchFetch('https://cloud.ktmenergyexperts.co.in' + p, { method, headers: { 'X-QS-Session': 'tok-owner', 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {}
  let brief = text.slice(0, 220);
  if (j) { const k = j.catalogue; brief = JSON.stringify({ ok: j.ok, status: j.status, error: j.error, code: j.code, reason: j.reason, counts: j.counts, syncedAt: j.syncedAt, sha: j.sha && String(j.sha).slice(0, 12), rows: k ? ['modules', 'inverters', 'cables', 'optimizers'].map((n) => n + '=' + (Array.isArray(k[n]) ? k[n].length : '?')).join(' ') : undefined }); }
  out.push(`${method} ${p} -> HTTP ${r.status} in ${Date.now() - t0} ms: ${brief}`);
}
await call('GET', '/api/catalogue/status?fresh=1');
await call('POST', '/api/catalogue/sync');
await call('GET', '/api/catalogue/status?fresh=1');
await call('GET', '/api/catalogue');
await new Promise((r) => setTimeout(r, 300));
const logs = runtimeLines.filter((l) => /catalogue|Error|error|exception/i.test(l)).slice(0, 12);
out.push('worker console (' + runtimeLines.length + ' lines, relevant ' + logs.length + '):', ...logs.map((l) => '  ' + l));
await mf.dispose();
console.log(out.join('\n'));
if (process.env.GITHUB_ACTIONS) console.log('::notice title=' + (process.env.LABEL || 'E2E prod bundle in workerd') + '::' + out.join('\n').replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A'));
