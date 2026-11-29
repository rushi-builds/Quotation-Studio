/* Field app checks.
 *
 * These are contract tests, not UI tests: the field app is only safe if
 *   * the proxy keeps the request same-origin (no Origin/Referer forwarded),
 *   * no database binding or secret sneaks into this Worker,
 *   * the client's photo budget stays inside the studio Worker's caps,
 *   * the page loads nothing from a third-party origin (the CSP forbids it).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'platform/field-app');
const read = (rel) => fs.readFileSync(path.join(APP, rel), 'utf8');
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const workerSrc = read('src/worker.js');
const appSrc = read('public/app.js');
const html = read('public/index.html');
const wrangler = read('wrangler.toml');
const studioWorker = readRepo('platform/cloudflare/src/worker.js');

const workerUrl = pathToFileURL(path.join(APP, 'src/worker.js')).href;
const loadWorker = async () => (await import(workerUrl + '?t=' + Date.now())).default;

function fakeEnv(coreOrigin) {
  return {
    CORE_ORIGIN: coreOrigin === undefined ? 'https://studio.example' : coreOrigin,
    ASSETS: {
      fetch: async () => new Response('<!DOCTYPE html><title>app</title>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' }
      })
    }
  };
}

test('field worker ships files and wires routes', () => {
  for (const file of ['src/worker.js', 'public/index.html', 'public/app.js', 'public/style.css', 'public/manifest.webmanifest', 'public/icon.svg', 'wrangler.toml', 'package.json']) {
    assert.ok(fs.existsSync(path.join(APP, file)), 'missing ' + file);
  }
  assert.match(workerSrc, /url\.pathname === '\/api\/field-config'/);
  assert.match(workerSrc, /startsWith\('\/api\/'\)/);
});

test('field worker owns no database and no secret', () => {
  assert.ok(!/\[\[d1_databases\]\]/.test(wrangler), 'field app must not bind D1');
  assert.ok(!/r2_buckets|kv_namespaces/.test(wrangler), 'field app stores nothing');
  assert.ok(!/env\.DB\b/.test(workerSrc), 'field worker must not touch a DB binding');
  assert.ok(!/(secret|api[_-]?key|token)\s*=\s*["'][A-Za-z0-9_-]{16,}/i.test(wrangler), 'no credentials in wrangler.toml');
});

test('field worker is a separate Worker from the studio app', () => {
  const fieldName = (wrangler.match(/^name\s*=\s*"([^"]+)"/m) || [])[1];
  const studioToml = readRepo('platform/cloudflare/wrangler.toml');
  const studioName = (studioToml.match(/^name\s*=\s*"([^"]+)"/m) || [])[1];
  assert.ok(fieldName, 'field worker needs a name');
  assert.notEqual(fieldName, studioName, 'two Workers must not share a name');
  assert.match(wrangler, /run_worker_first\s*=\s*true/);
  assert.match(wrangler, /directory\s*=\s*"\.\/public"/);
});

test('proxy keeps the request same-origin and forwards the session', async () => {
  const worker = await loadWorker();
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), init });
    const headers = new Headers();
    headers.append('Set-Cookie', 'qs_session=abc; Path=/; HttpOnly');
    headers.append('Set-Cookie', 'other=1; Path=/');
    headers.set('Content-Type', 'application/json');
    return new Response(JSON.stringify({ ok: true }), { status: 201, headers });
  };
  try {
    const request = new Request('https://field.example/api/amc/work?taskId=t1', {
      method: 'POST',
      headers: {
        Origin: 'https://field.example',
        Referer: 'https://field.example/',
        Authorization: 'Bearer session-token',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ taskId: 't1', kind: 'start' })
    });
    const res = await worker.fetch(request, fakeEnv('https://studio.example'));
    assert.equal(res.status, 201);

    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, 'https://studio.example/api/amc/work?taskId=t1');
    const forwarded = seen[0].init.headers;
    assert.equal(forwarded.get('origin'), null, 'Origin must not be forwarded (studio CSRF check)');
    assert.equal(forwarded.get('referer'), null, 'Referer must not be forwarded');
    assert.equal(forwarded.get('authorization'), 'Bearer session-token', 'session must reach the studio Worker');
    const sentBody = seen[0].init.body instanceof ArrayBuffer
      ? new TextDecoder().decode(seen[0].init.body)
      : String(seen[0].init.body || '');
    assert.equal(JSON.parse(sentBody || '{}').kind, 'start', 'body must be forwarded');

    const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    assert.ok(cookies.some((c) => c.includes('qs_session=abc')), 'session cookie must survive the proxy');
    assert.ok(cookies.some((c) => c.includes('other=1')), 'every Set-Cookie header must survive');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('unconfigured origin fails loudly instead of proxying anywhere', async () => {
  const worker = await loadWorker();
  const res = await worker.fetch(new Request('https://field.example/api/amc'), fakeEnv(''));
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.code, 'CORE_ORIGIN_MISSING');
});

test('field-config exposes only public data', async () => {
  const worker = await loadWorker();
  const res = await worker.fetch(new Request('https://field.example/api/field-config'), fakeEnv());
  const body = await res.json();
  assert.equal(body.coreOrigin, 'https://studio.example');
  assert.equal(Object.keys(body).sort().join(','), 'app,coreOrigin,photo');
});

test('static responses carry a tight CSP', async () => {
  const worker = await loadWorker();
  const res = await worker.fetch(new Request('https://field.example/'), fakeEnv());
  const csp = res.headers.get('content-security-policy') || '';
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
});

test('the page loads nothing from another origin and has no inline script', () => {
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), 'no inline <script> (CSP blocks it)');
  const external = html.match(/(?:src|href)="https?:\/\/[^"]+"/gi) || [];
  assert.deepEqual(external, [], 'no third-party assets: ' + external.join(', '));
  assert.match(html, /<script src="\/app\.js" defer><\/script>/);
  assert.match(html, /rel="manifest"/);
});

test('client photo budget stays inside the studio Worker caps', () => {
  const studioEach = Number((studioWorker.match(/dUrl\.length > (\d+)/) || [])[1]);
  const studioTotal = Number((studioWorker.match(/totalPhotoChars > (\d+)/) || [])[1]);
  const studioCount = Number((studioWorker.match(/rawPhotos\.length > (\d+)/) || [])[1]);
  assert.ok(studioEach && studioTotal && studioCount, 'could not read the studio caps');

  const clientEach = Number((appSrc.match(/PHOTO_CHARS_EACH = (\d+)/) || [])[1]);
  const clientTotal = Number((appSrc.match(/PHOTO_CHARS_TOTAL = (\d+)/) || [])[1]);
  const clientCount = Number((appSrc.match(/PHOTO_MAX = (\d+)/) || [])[1]);
  assert.ok(clientEach <= studioEach, 'per-photo cap must not exceed the server\'s');
  assert.ok(clientTotal <= studioTotal, 'total cap must not exceed the server\'s');
  assert.ok(clientCount <= studioCount, 'photo count must not exceed the server\'s');
  assert.match(appSrc, /toDataURL\('image\/jpeg'/, 'photos must be re-encoded as JPEG');
});

test('the client only offers actions the API accepts', () => {
  /* Same status machine as the studio Worker: start from Scheduled, hold from
     In progress, resume from Hold, complete from In progress. */
  assert.match(appSrc, /task\.status === 'Scheduled'[\s\S]{0,200}data-act="start"/);
  assert.match(appSrc, /task\.status === 'In progress'[\s\S]{0,320}data-act="hold"[\s\S]{0,220}data-act="complete"/);
  assert.match(appSrc, /task\.status === 'Hold'[\s\S]{0,200}data-act="resume"/);
  /* A hold must always carry a reason, because the API rejects an empty one. */
  assert.match(appSrc, /if \(!reason\)/);
  assert.match(appSrc, /holdReason: reason/);
  /* Field accounts without assignment rights only see their own work. */
  assert.match(appSrc, /t\.assignedTo && t\.assignedTo === \(state\.user && state\.user\.id\)/);
  /* Every API call carries the session token. */
  assert.match(appSrc, /headers\.set\('Authorization', 'Bearer ' \+ state\.token\)/);
});
