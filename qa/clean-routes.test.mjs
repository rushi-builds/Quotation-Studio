import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from '../platform/cloudflare/src/worker.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

function mockAssets(files) {
  return {
    async fetch(req) {
      const u = new URL(typeof req === 'string' ? req : req.url);
      const p = u.pathname === '/' ? '/index.html' : u.pathname;
      if (Object.prototype.hasOwnProperty.call(files, p)) {
        return new Response(req.method === 'HEAD' ? null : files[p], {
          status: 200,
          headers: { 'Content-Type': p.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream' }
        });
      }
      return new Response('Not Found', { status: 404 });
    }
  };
}

const SAMPLE_FILES = {
  '/index.html': '<!doctype html><title>Sign in</title>',
  '/dashboard.html': '<!doctype html><title>Staff Dashboard</title>',
  '/quotation.html': '<!doctype html><title>Quotation Builder</title>',
  '/gallery.html': '<!doctype html><title>Project Portfolio</title>',
  '/field.html': '<!doctype html><title>Field Engineer</title>',
  '/portal.html': '<!doctype html><title>Customer Portal</title>',
  '/share.html': '<!doctype html><title>Shared Proposal</title>',
  '/oauth-complete.html': '<!doctype html><title>OAuth Complete</title>'
};

const DASHBOARD_ROUTES = [
  '/dashboard', '/home', '/overview',
  '/proposals', '/quotations', '/quotes',
  '/amc',
  '/sales', '/growth', '/pulse',
  '/tasks', '/followups',
  '/activity', '/feedback',
  '/send', '/publish',
  '/reports', '/analytics', '/reports-hub',
  '/project-gallery',
  '/finance', '/billing', '/invoices',
  '/settings', '/profile', '/security', '/connections',
  '/users', '/team', '/sessions'
];

test('Worker serves dashboard.html for /home and every dashboard clean route (never File not in ASSETS)', async () => {
  const env = { ASSETS: mockAssets(SAMPLE_FILES) };
  for (const route of DASHBOARD_ROUTES) {
    const res = await worker.fetch(new Request('https://cloud.ktmenergyexperts.co.in' + route), env);
    assert.equal(res.status, 200, `expected 200 for ${route}`);
    const body = await res.text();
    assert.match(body, /Staff Dashboard/, `expected dashboard.html for ${route}`);
    assert.doesNotMatch(body, /File not in ASSETS/);
  }
});

test('Worker serves standalone clean routes and handles case + trailing slashes safely', async () => {
  const env = { ASSETS: mockAssets(SAMPLE_FILES) };
  const cases = [
    ['/quotation', 'Quotation Builder'],
    ['/studio', 'Quotation Builder'],
    ['/gallery', 'Project Portfolio'],
    ['/field', 'Field Engineer'],
    ['/portal', 'Customer Portal'],
    ['/share', 'Shared Proposal'],
    ['/oauth-complete', 'OAuth Complete'],
    ['/enquiry', 'KTM Energy Experts'],
    ['/solar-enquiry', 'PM Surya Ghar'],
    ['/login', 'Sign in'],
    ['/signin', 'Sign in'],
    ['/Home', 'Staff Dashboard'],
    ['/AMC', 'Staff Dashboard'],
    ['/Users', 'Staff Dashboard']
  ];
  for (const [route, marker] of cases) {
    const res = await worker.fetch(new Request('https://cloud.ktmenergyexperts.co.in' + route), env);
    assert.equal(res.status, 200, `expected 200 for ${route}`);
    assert.match(await res.text(), new RegExp(marker));
  }

  // Trailing slash on clean route redirects to canonical path so relative assets/... stay valid
  const slashRes = await worker.fetch(new Request('https://cloud.ktmenergyexperts.co.in/home/?panel=amc'), env);
  assert.equal(slashRes.status, 302);
  assert.equal(slashRes.headers.get('Location'), 'https://cloud.ktmenergyexperts.co.in/home?panel=amc');
});

test('Worker distinguishes unknown page (friendly 404) from genuinely empty ASSETS', async () => {
  const populatedEnv = { ASSETS: mockAssets(SAMPLE_FILES) };
  const notFound = await worker.fetch(new Request('https://cloud.ktmenergyexperts.co.in/unknown-route'), populatedEnv);
  assert.equal(notFound.status, 404);
  const notFoundHtml = await notFound.text();
  assert.match(notFoundHtml, /Page not found/);
  assert.match(notFoundHtml, /href="\/home"/);
  assert.doesNotMatch(notFoundHtml, /File not in ASSETS/);

  const missingAsset = await worker.fetch(new Request('https://cloud.ktmenergyexperts.co.in/assets/js/missing.js'), populatedEnv);
  assert.equal(missingAsset.status, 404);
  assert.equal(await missingAsset.text(), 'Not Found');

  const emptyEnv = { ASSETS: mockAssets({}) };
  const emptyRes = await worker.fetch(new Request('https://cloud.ktmenergyexperts.co.in/unknown-route'), emptyEnv);
  assert.equal(emptyRes.status, 404);
  assert.match(await emptyRes.text(), /File not in ASSETS/);
});

test('Local server, dashboard boot router, and deploy script stay in parity', () => {
  const serverSrc = fs.readFileSync(path.join(ROOT, 'platform/local-server/server.js'), 'utf8');
  for (const route of DASHBOARD_ROUTES) {
    assert.ok(serverSrc.includes(`'${route}'`), `local server missing clean route ${route}`);
  }
  const dashSrc = fs.readFileSync(path.join(ROOT, 'assets/js/dashboard.js'), 'utf8');
  assert.match(dashSrc, /name === 'gallery' \? 'project-gallery' : name/, 'dashboard gallery panel must not collide with public /gallery');
  assert.match(dashSrc, /PATH_PANEL_MAP/, 'dashboard boot must restore active panel from clean pathname');
  assert.match(dashSrc, /PATH_SETTINGS_MAP/, 'dashboard boot must restore settings/users from clean pathname');

  const cfPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'platform/cloudflare/package.json'), 'utf8'));
  assert.match(cfPkg.scripts.deploy, /wrangler\.git\.toml/, 'npm run deploy must target production wrangler.git.toml');

  const quoteHtml = fs.readFileSync(path.join(ROOT, 'quotation.html'), 'utf8');
  assert.match(quoteHtml, /<script defer src="assets\/vendor\/jspdf\.umd\.min\.js"><\/script>/, 'quotation.html keeps deferred jsPDF for offline export & browser tests');
});
