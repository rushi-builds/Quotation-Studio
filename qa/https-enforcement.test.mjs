/* HTTPS enforcement & HSTS contract tests (Safari + Chrome parity).
 *
 * Chrome's HTTPS-First mode tries https:// automatically when typing a bare
 * domain, whereas Safari tries http:// first unless HSTS is already cached.
 * Both Workers (qs-studio-rushi and ktm-field-app) have `run_worker_first = true`
 * and therefore own the HTTP -> HTTPS redirect + HSTS + upgrade-insecure-requests
 * headers for every page and API route on cloud.ktmenergyexperts.co.in.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import studioWorker from '../platform/cloudflare/src/worker.js';
import fieldWorker from '../platform/field-app/src/worker.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function studioEnv() {
  return {
    ASSETS: {
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname.endsWith('.js')) {
          return new Response('console.log(1);', {
            status: 200,
            headers: { 'Content-Type': 'application/javascript; charset=utf-8' }
          });
        }
        return new Response('<!DOCTYPE html><html><head><title>Studio</title></head><body>ok</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        });
      }
    },
    DB: {
      prepare() {
        return {
          bind() {
            return {
              async first() { return { ok: 1 }; },
              async run() { return { success: true }; },
              async all() { return { results: [] }; }
            };
          },
          async first() { return { ok: 1 }; },
          async run() { return { success: true }; },
          async all() { return { results: [] }; }
        };
      }
    }
  };
}

function fieldEnv() {
  return {
    CORE_ORIGIN: 'https://cloud.ktmenergyexperts.co.in',
    ASSETS: {
      async fetch() {
        return new Response('<!DOCTYPE html><title>KTM Field</title>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        });
      }
    }
  };
}

test('studio worker redirects plain HTTP GET/HEAD requests to HTTPS with 301', async () => {
  const env = studioEnv();
  const cases = [
    ['GET', 'http://cloud.ktmenergyexperts.co.in/', 'https://cloud.ktmenergyexperts.co.in/'],
    ['HEAD', 'http://cloud.ktmenergyexperts.co.in/dashboard?tab=amc', 'https://cloud.ktmenergyexperts.co.in/dashboard?tab=amc'],
    ['GET', 'http://cloud.ktmenergyexperts.co.in/q/abcdefghijklmnopqrstuvwx?src=safari', 'https://cloud.ktmenergyexperts.co.in/q/abcdefghijklmnopqrstuvwx?src=safari'],
    ['GET', 'http://cloud.ktmenergyexperts.co.in:80/enquiry', 'https://cloud.ktmenergyexperts.co.in/enquiry']
  ];
  for (const [method, inputUrl, expectedLocation] of cases) {
    const res = await studioWorker.fetch(new Request(inputUrl, { method }), env, { waitUntil() {} });
    assert.equal(res.status, 301, `${method} ${inputUrl} must return 301`);
    assert.equal(res.headers.get('location'), expectedLocation);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  }
});

test('studio worker redirects plain HTTP non-GET/HEAD requests with method-preserving 308', async () => {
  const env = studioEnv();
  const res = await studioWorker.fetch(
    new Request('http://cloud.ktmenergyexperts.co.in/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.co', password: 'secret' })
    }),
    env,
    { waitUntil() {} }
  );
  assert.equal(res.status, 308);
  assert.equal(res.headers.get('location'), 'https://cloud.ktmenergyexperts.co.in/api/auth/login');
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('studio worker detects plain HTTP forwarded by proxy headers (X-Forwarded-Proto & CF-Visitor)', async () => {
  const env = studioEnv();
  const viaXfp = await studioWorker.fetch(
    new Request('https://cloud.ktmenergyexperts.co.in/home', {
      headers: { 'X-Forwarded-Proto': 'http' }
    }),
    env,
    { waitUntil() {} }
  );
  assert.equal(viaXfp.status, 301);
  assert.equal(viaXfp.headers.get('location'), 'https://cloud.ktmenergyexperts.co.in/home');

  const viaCfVisitor = await studioWorker.fetch(
    new Request('https://cloud.ktmenergyexperts.co.in/gallery', {
      headers: { 'CF-Visitor': '{"scheme":"http"}' }
    }),
    env,
    { waitUntil() {} }
  );
  assert.equal(viaCfVisitor.status, 301);
  assert.equal(viaCfVisitor.headers.get('location'), 'https://cloud.ktmenergyexperts.co.in/gallery');
});

test('studio worker emits HSTS and upgrade-insecure-requests on HTTPS HTML & API responses', async () => {
  const env = studioEnv();

  const htmlRes = await studioWorker.fetch(
    new Request('https://cloud.ktmenergyexperts.co.in/'),
    env,
    { waitUntil() {} }
  );
  assert.equal(htmlRes.status, 200);
  assert.match(htmlRes.headers.get('strict-transport-security') || '', /max-age=31536000;\s*includeSubDomains;\s*preload/i);
  assert.match(htmlRes.headers.get('content-security-policy') || '', /\bupgrade-insecure-requests\b/i);
  assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');

  const jsRes = await studioWorker.fetch(
    new Request('https://cloud.ktmenergyexperts.co.in/assets/js/dashboard.js'),
    env,
    { waitUntil() {} }
  );
  assert.equal(jsRes.status, 200);
  assert.match(jsRes.headers.get('strict-transport-security') || '', /max-age=31536000/i);
  assert.equal(jsRes.headers.get('content-security-policy'), null, 'non-HTML asset need not set HTML CSP');

  const apiRes = await studioWorker.fetch(
    new Request('https://cloud.ktmenergyexperts.co.in/api/health'),
    env,
    { waitUntil() {} }
  );
  assert.equal(apiRes.status, 200);
  assert.match(apiRes.headers.get('strict-transport-security') || '', /max-age=31536000/i);
});

test('field worker redirects plain HTTP to HTTPS and emits HSTS + upgrade-insecure-requests', async () => {
  const env = fieldEnv();

  const httpGet = await fieldWorker.fetch(new Request('http://field.ktmenergyexperts.co.in/?v=1'), env);
  assert.equal(httpGet.status, 301);
  assert.equal(httpGet.headers.get('location'), 'https://field.ktmenergyexperts.co.in/?v=1');

  const httpPost = await fieldWorker.fetch(new Request('http://field.ktmenergyexperts.co.in/api/amc/work', { method: 'POST', body: '{}' }), env);
  assert.equal(httpPost.status, 308);
  assert.equal(httpPost.headers.get('location'), 'https://field.ktmenergyexperts.co.in/api/amc/work');

  const httpsHtml = await fieldWorker.fetch(new Request('https://field.ktmenergyexperts.co.in/'), env);
  assert.equal(httpsHtml.status, 200);
  assert.match(httpsHtml.headers.get('strict-transport-security') || '', /max-age=31536000;\s*includeSubDomains;\s*preload/i);
  assert.match(httpsHtml.headers.get('content-security-policy') || '', /\bupgrade-insecure-requests\b/i);
});

test('localhost, 127.0.0.1, [::1] and .test hosts are exempt from HTTP redirect and HSTS', async () => {
  const sEnv = studioEnv();
  const fEnv = fieldEnv();
  const localUrls = [
    'http://127.0.0.1:8787/',
    'http://localhost:8080/dashboard',
    'http://[::1]:8787/',
    'http://studio.test/'
  ];
  for (const u of localUrls) {
    const sRes = await studioWorker.fetch(new Request(u), sEnv, { waitUntil() {} });
    assert.equal(sRes.status, 200, `studio local dev ${u} must not redirect`);
    assert.equal(sRes.headers.get('strict-transport-security'), null, `studio local dev ${u} must not emit HSTS`);

    const fRes = await fieldWorker.fetch(new Request(u), fEnv);
    assert.equal(fRes.status, 200, `field local dev ${u} must not redirect`);
    assert.equal(fRes.headers.get('strict-transport-security'), null, `field local dev ${u} must not emit HSTS`);
  }
});

test('entry client scripts include Safari HTTP cache/bookmark self-upgrade guard', () => {
  const clientFiles = [
    'assets/js/platform-api.js',
    'assets/js/portal.js',
    'assets/js/gallery.js',
    'assets/js/field.js',
    'platform/field-app/public/app.js'
  ];
  for (const rel of clientFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.match(src, /location\.protocol\s*===\s*'http:'/, `${rel} checks location.protocol === 'http:'`);
    assert.match(src, /location\.replace\('https:\/\/'\s*\+\s*location\.host/, `${rel} upgrades via location.replace('https://...')`);
  }
});
