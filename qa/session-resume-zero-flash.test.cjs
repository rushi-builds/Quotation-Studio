/* Regression suite for zero-flash session resume ("Keep me signed in"):
   1. Cloudflare Worker redirects GET / -> 302 /dashboard.html immediately when
      a persistent ("Keep me signed in") qs_session cookie is present, while:
      - serving index.html (200) for unauthenticated GET / and GET /index.html
      - serving index.html (200) for tab-only (short 12h) sessions on GET /
      - serving index.html (200) for expired/invalid cookies on GET /
      - serving index.html (200) for GET /?signin=1 and GET /?oauth_error=...
   2. Real Chromium browser against local-server:
      - Opening / while signed in with "Keep me signed in" redirects straight
        to /dashboard.html without ever loading or painting index.html.
      - Opening /index.html directly (as on static CDNs / bookmarks) while
        signed in — even under a simulated 650ms /api/auth/me network delay —
        keeps the login stage/form/background 100% hidden on every frame, skips
        downloading login-bg.jpg, and hands the verified user to dashboard.html
        with zero duplicate /api/auth/me round-trip.
      - Opening /index.html with an invalidated/logged-out token reveals #f-in
        cleanly without a redirect loop.
      - Opening /index.html#forgotPassword and /?signin=1 while signed in shows
        the requested auth UI immediately. */
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, timeout = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const v = await fn();
    if (v) return v;
    await wait(60);
  }
  return false;
}

(async () => {
  let pass = 0;
  function check(name, ok, detail) {
    if (!ok) throw new Error('FAIL: ' + name + (detail ? ' :: ' + detail : ''));
    pass += 1;
    console.log('  ✓ ' + name);
  }

  /* ---- Part 1: Cloudflare Worker root (/) persistent-session routing ---- */
  const workerMod = await import('../platform/cloudflare/src/worker.js');
  const worker = workerMod.default;
  const now = Date.now();
  const sessions = new Map([
    ['tok-persist-30d', {
      token: 'tok-persist-30d',
      user_id: 'usr-1',
      device: 'Chrome',
      ip: '127.0.0.1',
      created_at: new Date(now - 3600 * 1000).toISOString(),
      last_seen: new Date(now - 5000).toISOString(),
      expires_at: new Date(now + 29 * 864e5).toISOString()
    }],
    ['tok-tab-12h', {
      token: 'tok-tab-12h',
      user_id: 'usr-1',
      device: 'Chrome',
      ip: '127.0.0.1',
      created_at: new Date(now - 600 * 1000).toISOString(),
      last_seen: new Date(now - 5000).toISOString(),
      expires_at: new Date(now + 11 * 3600 * 1000).toISOString()
    }]
  ]);
  const users = new Map([
    ['usr-1', {
      id: 'usr-1',
      email: 'owner@ktm.test',
      name: 'KTM Owner',
      role: 'owner',
      is_admin: 1,
      full_access: 1,
      disabled: 0,
      profile_done: 1
    }]
  ]);

  const mockEnv = {
    ASSETS: {
      async fetch(req) {
        const u = new URL(typeof req === 'string' ? req : req.url);
        const p = u.pathname === '/' ? '/index.html' : u.pathname;
        if (p === '/index.html') {
          return new Response('<!doctype html><title>Sign in</title>', {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' }
          });
        }
        if (p === '/dashboard.html') {
          return new Response('<!doctype html><title>KTM · Cloud</title>', {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' }
          });
        }
        return new Response('Not Found', { status: 404 });
      }
    },
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              async first() {
                if (/FROM sessions WHERE token = \?/i.test(sql)) {
                  const s = sessions.get(args[0]);
                  if (!s || Date.parse(s.expires_at) <= Date.parse(args[1])) return null;
                  return { ...s };
                }
                if (/FROM users WHERE id = \?/i.test(sql)) {
                  return users.get(args[0]) ? { ...users.get(args[0]) } : null;
                }
                return null;
              },
              async run() { return { success: true }; },
              async all() { return { results: [] }; }
            };
          },
          async first() { return null; },
          async run() { return { success: true }; },
          async all() { return { results: [] }; }
        };
      }
    }
  };

  const anonRoot = await worker.fetch(new Request('https://cloud.ktmenergyexperts.co.in/'), mockEnv);
  check('Worker serves index.html (200) on anonymous GET /', anonRoot.status === 200 && /Sign in/.test(await anonRoot.text()));

  const persistRoot = await worker.fetch(new Request('https://cloud.ktmenergyexperts.co.in/', {
    headers: { Cookie: 'qs_session=tok-persist-30d' }
  }), mockEnv);
  check(
    'Worker redirects persistent signed-in GET / -> 302 /dashboard.html with no-store',
    persistRoot.status === 302 &&
      persistRoot.headers.get('Location') === 'https://cloud.ktmenergyexperts.co.in/dashboard.html' &&
      /no-store/i.test(persistRoot.headers.get('Cache-Control') || '')
  );

  const persistIndex = await worker.fetch(new Request('https://cloud.ktmenergyexperts.co.in/index.html', {
    headers: { Cookie: 'qs_session=tok-persist-30d' }
  }), mockEnv);
  check('Worker keeps /index.html asset route (200) intact for deploy hash & DOM suites', persistIndex.status === 200);

  const signinOverride = await worker.fetch(new Request('https://cloud.ktmenergyexperts.co.in/?signin=1', {
    headers: { Cookie: 'qs_session=tok-persist-30d' }
  }), mockEnv);
  check('Worker honours ?signin=1 on GET / (serves sign-in page)', signinOverride.status === 200);

  const oauthErrOverride = await worker.fetch(new Request('https://cloud.ktmenergyexperts.co.in/?oauth_error=ACCOUNT_EXISTS', {
    headers: { Cookie: 'qs_session=tok-persist-30d' }
  }), mockEnv);
  check('Worker honours ?oauth_error on GET / (serves sign-in page)', oauthErrOverride.status === 200);

  const tabRoot = await worker.fetch(new Request('https://cloud.ktmenergyexperts.co.in/', {
    headers: { Cookie: 'qs_session=tok-tab-12h' }
  }), mockEnv);
  check('Worker does NOT server-redirect short tab-only sessions on GET /', tabRoot.status === 200);

  const staleRoot = await worker.fetch(new Request('https://cloud.ktmenergyexperts.co.in/', {
    headers: { Cookie: 'qs_session=tok-revoked' }
  }), mockEnv);
  check('Worker serves index.html (200) when session cookie is unknown/expired', staleRoot.status === 200);

  /* ---- Part 2: Real Chromium browser zero-flash verification ---- */
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-zero-flash-'));
  const dbPath = path.join(dataDir, 'db.json');
  const salt = crypto.randomBytes(16).toString('hex');
  const pwHash = 'scrypt$' + salt + '$' + crypto.scryptSync('ZeroFlash-9!', salt, 32, {
    N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024
  }).toString('hex');
  fs.writeFileSync(dbPath, JSON.stringify({
    users: [{
      id: 'usr_zf_1',
      email: 'flash@ktm.test',
      name: 'Rushi Patil',
      password_hash: pwHash,
      role: 'owner',
      is_admin: 1,
      full_access: 1,
      department: 'Management',
      profile_done: 1,
      disabled: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    }],
    sessions: [],
    proposals: []
  }));

  const port = await freePort();
  const base = 'http://127.0.0.1:' + port;
  const server = spawn(process.execPath, [path.join(ROOT, 'platform/local-server/server.js')], {
    cwd: ROOT,
    stdio: 'ignore',
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), QS_DATA_DIR: dataDir }
  });

  let executablePath = process.env.CHROMIUM_PATH || process.env.QA_EXECUTABLE_PATH;
  let args = ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'];
  if (!executablePath) {
    const bundle = (await import('@sparticuz/chromium')).default;
    executablePath = await bundle.executablePath();
    args = bundle.args.filter((a) => a !== '--single-process');
  }
  const browser = await chromium.launch({ executablePath, args, headless: true });

  try {
    const ready = await until(async () => {
      try { return (await fetch(base + '/api/health')).ok; } catch (_) { return false; }
    });
    check('Local server booted cleanly', ready);

    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pageErrors = [];
    ctx.on('page', (p) => p.on('pageerror', (e) => pageErrors.push(String(e))));

    // 1. Sign in via index.html with "Keep me signed in" checked (default)
    const loginPage = await ctx.newPage();
    await loginPage.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
    check('Sign-in form is visible when logged out', await loginPage.locator('#f-in').isVisible());
    check('#rememberMe is checked by default', await loginPage.locator('#rememberMe').isChecked());
    await loginPage.fill('#i-e', 'flash@ktm.test');
    await loginPage.fill('#i-p', 'ZeroFlash-9!');
    await loginPage.click('#f-in button.cta2');
    await loginPage.waitForURL('**/dashboard.html', { timeout: 12000 });
    await loginPage.waitForSelector('#dash.on', { timeout: 12000 });
    const savedToken = await loginPage.evaluate(() => localStorage.getItem('qs.sessionToken'));
    check('Signed in and opened Dashboard with persisted session token', !!savedToken);
    await loginPage.close();

    // 2. Re-open site at root '/' in a fresh tab (exact user scenario)
    const rootNavUrls = [];
    const rootTab = await ctx.newPage();
    rootTab.on('response', (res) => {
      if (res.request().resourceType() === 'document') {
        rootNavUrls.push({ url: res.url(), status: res.status() });
      }
    });
    await rootTab.goto(base + '/', { waitUntil: 'domcontentloaded' });
    await rootTab.waitForSelector('#dash.on', { timeout: 10000 });
    check(
      'Opening / while signed in 302-redirects straight to /dashboard.html without ever loading index.html',
      rootTab.url().endsWith('/dashboard.html') &&
        rootNavUrls.some((r) => r.url === base + '/' && r.status === 302) &&
        !rootNavUrls.some((r) => r.url.includes('/index.html'))
    );
    await rootTab.close();

    // 3. Open /index.html directly (static CDN / Vercel / bookmark path) with 650ms /api/auth/me latency
    let meCalls = 0;
    let loginBgFetched = false;
    const directTab = await ctx.newPage();
    await directTab.addInitScript(() => {
      window.__flashSamples = [];
      const sample = () => {
        const stage = document.querySelector('.stage');
        const fin = document.getElementById('f-in');
        if (stage && location.pathname.endsWith('/index.html')) {
          const cs = getComputedStyle(stage);
          const visible = cs.visibility !== 'hidden' && Number(cs.opacity) > 0 && stage.offsetWidth > 0;
          window.__flashSamples.push({
            resuming: document.documentElement.getAttribute('data-resuming'),
            visibility: cs.visibility,
            opacity: cs.opacity,
            finVisible: !!(fin && !fin.hidden && visible)
          });
        }
        if (location.pathname.endsWith('/index.html')) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await directTab.route('**/*', async (route) => {
      const url = route.request().url();
      if (url.includes('login-bg.jpg')) loginBgFetched = true;
      if (url.includes('/api/auth/me')) {
        meCalls += 1;
        await wait(650);
      }
      await route.continue();
    });

    await directTab.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
    const samplesOnIndex = await directTab.evaluate(() => {
      const stage = document.querySelector('.stage');
      const cs = stage ? getComputedStyle(stage) : null;
      return {
        resuming: document.documentElement.getAttribute('data-resuming'),
        stageVisibility: cs ? cs.visibility : null,
        stageOpacity: cs ? cs.opacity : null,
        samples: window.__flashSamples || []
      };
    });
    check(
      'On /index.html during 650ms /api/auth/me wait, html[data-resuming="1"] hides login stage from frame 0',
      samplesOnIndex.resuming === '1' &&
        samplesOnIndex.stageVisibility === 'hidden' &&
        samplesOnIndex.stageOpacity === '0' &&
        samplesOnIndex.samples.every((s) => !s.finVisible && s.visibility === 'hidden')
    );
    await directTab.waitForURL('**/dashboard.html', { timeout: 10000 });
    await directTab.waitForSelector('#dash.on', { timeout: 10000 });
    check('login-bg.jpg is never downloaded during signed-in resume', !loginBgFetched);
    check(
      'Verified user handoff skips duplicate /api/auth/me round-trip on dashboard.html boot',
      meCalls === 1,
      'meCalls=' + meCalls
    );
    await directTab.close();

    // 4. Explicit #forgotPassword and ?signin=1 still render immediately while signed in
    const fpTab = await ctx.newPage();
    await fpTab.goto(base + '/index.html#forgotPassword', { waitUntil: 'domcontentloaded' });
    check('#forgotPassword opens reset panel immediately even while signed in', await fpTab.locator('#f-rp').isVisible());
    await fpTab.close();

    const forceSignInTab = await ctx.newPage();
    await forceSignInTab.goto(base + '/?signin=1', { waitUntil: 'domcontentloaded' });
    check('/?signin=1 opens sign-in form immediately even while signed in', await forceSignInTab.locator('#f-in').isVisible());
    await forceSignInTab.close();

    // 5. Invalidated/revoked token on /index.html reveals #f-in cleanly without redirect loop
    await fetch(base + '/api/auth/logout', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + savedToken, 'Content-Type': 'application/json' },
      body: '{}'
    });
    const staleCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await staleCtx.addInitScript((tok) => {
      localStorage.setItem('qs.sessionToken', tok);
      localStorage.setItem('qs.keepSignedIn', '1');
    }, savedToken);
    const staleTab = await staleCtx.newPage();
    await staleTab.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
    const revealed = await until(async () => {
      try {
        return await staleTab.evaluate(() => {
          const stage = document.querySelector('.stage');
          return !document.documentElement.hasAttribute('data-resuming') &&
            stage && getComputedStyle(stage).visibility === 'visible';
        });
      } catch (_) { return false; }
    }, 8000);
    check('Revoked/expired session uncloaks #f-in cleanly on /index.html with zero redirect loop', revealed && staleTab.url().endsWith('/index.html'));
    await staleCtx.close();

    check('Zero uncaught page errors across all scenarios', pageErrors.length === 0, pageErrors.join(' | '));
    await ctx.close();
    console.log('\nPASS: ' + pass + ' zero-flash session-resume checks succeeded.');
  } finally {
    await browser.close().catch(() => {});
    server.kill();
    await wait(200);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
