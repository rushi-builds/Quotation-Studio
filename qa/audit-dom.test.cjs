/* DOM-equivalence harness (2026-10-04). Runs the REAL shipped page scripts
   (index.html inline JS + platform-api.js + oauth-ui.js) inside jsdom against
   a live local server. This is NOT a browser run: no layout, no viewport-fit
   checks, no canvas/PDF. It verifies DOM behaviour, event wiring, message
   copy, and page↔API integration (including through the CSRF gate).
   Run: node qa/audit-dom.test.cjs */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
let pass = 0;
const t = (name, cond, extra) => {
  assert.ok(cond, `FAIL [dom]: ${name}${extra !== undefined ? ' → ' + String(extra).slice(0, 300) : ''}`);
  pass++;
  console.log('  ✓', name);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-dom-'));
  const port = 19100 + Math.floor(Math.random() * 700);
  const child = spawn(process.execPath, ['platform/local-server/server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      QS_STORE_PATH: path.join(dir, 'db.json'),
      QS_DATA_DIR: dir,
      PORT: String(port),
      GEMINI_ENABLED: 'false',
      /* Mirror oauth-browser: providers exist but are not configured. */
      OAUTH_PUBLIC_ORIGIN: '',
      OAUTH_GOOGLE_ENABLED: 'false',
      OAUTH_MICROSOFT_ENABLED: 'false',
      OAUTH_APPLE_ENABLED: 'false'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`${base}/index.html`);
      if (r.ok) break;
    } catch (_) { /* still booting */ }
    await sleep(100);
    if (i === 99) {
      child.kill();
      throw new Error('local server did not boot');
    }
  }
  return {
    base,
    dir,
    async stop() {
      child.kill();
      await sleep(250);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

async function loadPage(base, pagePath, { cookie = '', preset = null } = {}) {
  const html = await (await fetch(base + pagePath)).text();
  /* jsdom ships no window.fetch: bridge to node fetch with a cookie jar so
     cookie-authenticated flows (oauth-complete) behave like a browser. */
  const calls = [];
  const dom = new JSDOM(html, {
    url: base + pagePath,
    runScripts: 'dangerously',
    resources: 'usable',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.fetch = async (url, opts = {}) => {
        const absolute = String(url).startsWith('http')
          ? String(url)
          : base + String(url);
        calls.push(absolute);
        const headers = { ...(opts.headers || {}) };
        const jar = [window.document.cookie, cookie].filter(Boolean).join('; ');
        if (jar && !headers.Cookie && !headers.cookie) headers.Cookie = jar;
        const res = await fetch(absolute, { ...opts, headers });
        const setCookies = res.headers.getSetCookie
          ? res.headers.getSetCookie()
          : [];
        for (const sc of setCookies) {
          const pair = String(sc).split(';')[0];
          if (pair) window.document.cookie = pair;
        }
        return res;
      };
    }
  });
  const { window } = dom;
  if (cookie) window.document.cookie = cookie.split(';')[0];
  /* Runs before deferred external scripts execute. */
  if (preset) preset(window);
  const errors = [];
  window.addEventListener('error', (e) => errors.push(String(e.message || e.error || e)));
  await new Promise((resolve) => {
    if (window.document.readyState === 'complete') resolve();
    else window.addEventListener('load', resolve);
    setTimeout(resolve, 8000);
  });
  await sleep(500);
  return { dom, window, calls, errors };
}

(async () => {
  const srv = await boot();
  try {
    const { base } = srv;

    /* Seed an admin and register one account for the sign-in round-trip. */
    const seedTok = (() => {
      const crypto = require('node:crypto');
      const dbPath = path.join(srv.dir, 'db.json');
      let store = {};
      try { store = JSON.parse(fs.readFileSync(dbPath, 'utf8')); } catch (_) {}
      if (!Array.isArray(store.users)) store.users = [];
      if (!Array.isArray(store.sessions)) store.sessions = [];
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = 'scrypt$' + salt + '$' + crypto.scryptSync('SeedAdmin-9!', salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex');
      const tok = 'tok_dom_' + crypto.randomBytes(16).toString('hex');
      store.users.push({ id: 'usr_seed_dom', email: 'seed-dom@example.test', name: 'Seed Admin', password_hash: hash, role: 'owner', role_custom: null, department: 'Management', is_admin: 0, full_access: 1, phone: '', profile_done: 1, photo: '', photo_at: 0, theme: '', mail_off: 0, disabled: 0, last_seen: new Date().toISOString(), created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
      store.sessions.push({ token: tok, user_id: 'usr_seed_dom', device: 'QA', ip: '127.0.0.1', last_seen: new Date().toISOString(), expires_at: new Date(Date.now() + 86400000).toISOString(), created_at: new Date().toISOString() });
      fs.writeFileSync(dbPath, JSON.stringify(store));
      return tok;
    })();
    const seeded = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seedTok}` },
      body: JSON.stringify({
        email: 'dom@example.test', name: 'Dom User',
        password: 'Dom-pass-9', role: 'Viewer'
      })
    });
    assert.equal(seeded.status, 201, 'seed signup failed');

    /* A. Recovery UI honesty (mirrors studio-security.test.cjs browser half,
       minus the viewport-fit check, which needs a real layout engine).

       The flow is three steps inside the sign-in panel — email, then the code,
       then a new password (owner decision, 2026-10-10). Opening it must fire
       nothing: the server is not asked about any address until the user submits
       one, so merely loading the page can never confirm or deny an account. */
    {
      const { window, calls } = await loadPage(base, '/index.html#forgotPassword');
      const doc = window.document;
      const rp = doc.getElementById('f-rp');
      t('recovery deep link opens the reset panel', rp && rp.hidden === false, rp && rp.hidden);
      t('sign-in panel is swapped out', doc.getElementById('f-in').hidden === true);
      /* All three steps now stand on the card, so the guarantee is no longer
         "the others are absent" but "the others cannot be used": a code box
         is visible before any code exists, and must be inert until then. */
      t('step 1 is live while steps 2 and 3 are locked',
        !!doc.querySelector('[data-rstep="1"]:not([data-locked])') &&
        !!doc.querySelector('[data-rstep="2"][data-locked]') &&
        !!doc.querySelector('[data-rstep="3"][data-locked]'));
      t('a locked step cannot be typed into or submitted',
        Array.from(doc.querySelectorAll('[data-rstep="2"] input,[data-rstep="2"] button,[data-rstep="3"] input,[data-rstep="3"] button'))
          .every((el) => el.disabled));
      t('email step asks for the address',
        !!doc.getElementById('r-e') && !!doc.querySelector('#f-rp [data-rstep="1"] .cta2'));
      t('code step carries the resend control and its counter',
        !!doc.getElementById('rp-resend') && !!doc.getElementById('rp-timer') && !!doc.getElementById('rp-attempts') &&
        /resend/i.test(doc.getElementById('rp-resend').textContent),
        doc.getElementById('rp-resend') && doc.getElementById('rp-resend').textContent + ' | ' + (doc.getElementById('rp-timer') || {}).textContent);
      t('password step has the new-password field', !!doc.getElementById('r-p'));
      t('no code or token is pre-filled or rendered',
        !/\b\d{6}\b/.test((rp && rp.textContent) || '') && !(rp && rp.querySelector('[name="token"]')),
        rp && rp.textContent.slice(0, 120));
      t('UI issues zero recovery requests when the panel merely opens',
        calls.filter((u) => /\/api\/auth\/(forgot-password|verify-code|reset-password)/.test(u)).length === 0,
        calls.join(','));

      const back = rp.querySelector('[data-go="in"]');
      t('Back to sign in present', !!back);
      back.click();
      t('Back to sign in returns to the sign-in form',
        rp.hidden === true && doc.getElementById('f-in').hidden === false);
      doc.getElementById('forgotPassword').click();
      t('Forgot password re-opens the reset panel',
        rp.hidden === false && doc.getElementById('f-in').hidden === true);
      window.close();
    }

    /* B. Sign-in is email + password only.

       Owner decision (2026-10-10): the Google, Phone and Microsoft buttons are
       removed from the sign-in screen, leaving the built-in email/password
       flow as the single entry point. The provider code (oauth-ui.js,
       phone-auth.js, and the Worker OAuth/phone routes) stays wired but
       unreachable, so it can be restored without a rewrite; both scripts are
       null-guarded, so an empty button set must not throw. These guards fail
       the moment any social control returns. */
    {
      const { window } = await loadPage(base, '/index.html');
      t('StudioSocial bridge loads', !!window.StudioSocial);
      t('Google button removed from sign-in', !window.document.querySelector('[data-p="google"]'));
      t('Microsoft button removed from sign-in', !window.document.querySelector('[data-p="microsoft"]'));
      t('Apple button removed from sign-in', !window.document.querySelector('[data-p="apple"]'));
      t('Phone button removed from sign-in', !window.document.getElementById('btnPhone'));
      t('"or continue with" divider removed', !window.document.querySelector('.or'));
      const order = Array.from(window.document.querySelectorAll('.soc button'))
        .map((b) => b.id === 'btnPhone' ? 'phone' : b.dataset.p).join(',');
      t('no social buttons remain', order === '', order);
      t('phone-auth script loads with bridge', !!window.StudioPhone);
      t('socialMessage retained for provider-error copy',
        !!window.document.getElementById('socialMessage'));
      t('email and password fields present',
        !!window.document.getElementById('i-e') && !!window.document.getElementById('i-p'));
      t('sign-in submit button present', !!window.document.querySelector('#f-in button.cta2'));
      t('create-account link present', !!window.document.querySelector('#f-in [data-go="up"]'));
      t('forgot-password control present', !!window.document.getElementById('forgotPassword'));
      /* "Keep me signed in" (owner request, 2026-11-30) sits LEFT of Forgot
         password on one row, CHECKED by default so signing in persists across
         browser restarts without forcing daily re-logins. */
      const reco = window.document.querySelector('#f-in .reco');
      t('keep-signed-in row present', !!reco, reco ? '' : 'no .reco row');
      const remember = window.document.getElementById('rememberMe');
      const rememberLabel = window.document.querySelector('label[for="rememberMe"]');
      t('keep-signed-in label copy is concise ("Keep me signed in")',
        !!rememberLabel && rememberLabel.textContent.trim() === 'Keep me signed in',
        rememberLabel ? rememberLabel.textContent.trim() : 'missing');
      t('keep-signed-in checkbox present and CHECKED by default',
        !!remember && remember.type === 'checkbox' && remember.checked === true,
        remember ? 'type=' + remember.type + ' checked=' + remember.checked : 'missing');
      t('keep-signed-in and Forgot password share one row',
        !!reco && !!reco.querySelector('#rememberMe') && !!reco.querySelector('#forgotPassword'));
      /* Flex row reads left-to-right, so DOM order IS visual order here —
         measurable in any environment, unlike layout rects under jsdom. */
      t('keep-signed-in is to the LEFT of Forgot password',
        !!reco &&
        reco.innerHTML.indexOf('rememberMe') < reco.innerHTML.indexOf('id="forgotPassword"'));
      t('keep-signed-in is opted IN to the form (name="remember")',
        !!remember && remember.getAttribute('name') === 'remember');
      window.close();
    }
    {
      const { window } = await loadPage(base, '/index.html?oauth_error=ACCOUNT_EXISTS');
      await sleep(800);
      const msg = window.document.getElementById('socialMessage');
      t('ACCOUNT_EXISTS guidance shown, never auto-merge',
        !msg.hidden && /never merged automatically/i.test(msg.textContent),
        msg.textContent.slice(0, 160));
      t('error param scrubbed from URL',
        !window.location.href.includes('oauth_error'), window.location.href);
      window.close();
    }

    /* C. Real sign-in through the shipped page JS → API (same-origin path). */
    {
      const { window, errors } = await loadPage(base, '/index.html');
      const doc = window.document;
      const form = doc.getElementById('f-in');
      form.querySelector('input[name="email"]').value = 'dom@example.test';
      form.querySelector('input[name="password"]').value = 'Dom-pass-9';
      form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
      await sleep(1500);
      const toast = doc.getElementById('toast');
      t('password sign-in succeeds end-to-end',
        /Signed in\. Opening your workspace/i.test(toast.textContent),
        toast.textContent.slice(0, 120));
      t('default sign-in persists session token in localStorage',
        !!window.localStorage.getItem('qs.sessionToken') && window.localStorage.getItem('qs.keepSignedIn') === '1');
      t('no page script errors during sign-in', errors.length === 0, errors.join(' | '));
      window.close();
    }

    /* C2. Unticking "Keep me signed in" scopes session strictly to that tab:
       even if browser session cookies remain in the jar when a new tab opens,
       closing the tab ends the session and requires signing in again. */
    {
      const { window, errors } = await loadPage(base, '/index.html');
      const doc = window.document;
      const rm = doc.getElementById('rememberMe');
      rm.checked = false;
      rm.dispatchEvent(new window.Event('change', { bubbles: true }));
      const form = doc.getElementById('f-in');
      form.querySelector('input[name="email"]').value = 'dom@example.test';
      form.querySelector('input[name="password"]').value = 'Dom-pass-9';
      form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
      await sleep(1000);
      const tabToken = window.sessionStorage.getItem('qs.sessionToken');
      const scopeVal = window.localStorage.getItem('qs.sessionScope');
      const savedCookie = window.document.cookie;
      t('unticked sign-in stores token ONLY in sessionStorage (not localStorage)',
        window.localStorage.getItem('qs.sessionToken') === null &&
        !!tabToken &&
        scopeVal === 'tab');
      t('no page script errors during unticked sign-in', errors.length === 0, errors.join(' | '));
      window.close();

      // Simulate closing that tab and opening a brand-new tab in the same browser
      // (localStorage + browser session cookies survive, sessionStorage is empty)
      const nextTab = await loadPage(base, '/index.html', {
        cookie: savedCookie + '; qs_session=' + encodeURIComponent(tabToken),
        preset: (w) => {
          w.localStorage.setItem('qs.keepSignedIn', '0');
          w.localStorage.setItem('qs.sessionScope', 'tab');
        }
      });
      await sleep(600);
      const resumedUser = await nextTab.window.PlatformAPI.currentUser();
      t('new tab after unticked sign-in ends session and stays signed out even with browser cookies present',
        resumedUser === null && nextTab.window.localStorage.getItem('qs.sessionScope') === null);
      nextTab.window.close();
    }

    /* D. oauth-complete: stale bearer token cleared, cookie session confirmed.
       (jsdom cannot navigate, so the redirect itself is NOT verified here.) */
    {
      const login = await (await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'dom@example.test', password: 'Dom-pass-9' })
      })).json();
      const setCookie = await (async () => {
        const r = await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'dom@example.test', password: 'Dom-pass-9' })
        });
        return r.headers.get('set-cookie') || '';
      })();
      const sessionPair = setCookie.split(';')[0];
      assert.ok(sessionPair.includes('='), 'login sets a session cookie');
      const { window } = await loadPage(base, '/oauth-complete.html', {
        cookie: sessionPair,
        preset: (w) => w.localStorage.setItem('qs.sessionToken', 'stale-previous-token')
      });
      await sleep(1200);
      t('oauth-complete clears stale bearer token',
        window.localStorage.getItem('qs.sessionToken') === null);
      const result = window.document.getElementById('oauthResult').textContent;
      t('oauth-complete confirms cookie session (no error shown)',
        !/could not|error|fail/i.test(result), result.slice(0, 160));
      assert.ok(login.token, 'login token present');
      window.close();
    }

    /* E. Quotation save/reopen data round-trip (API level; PDF/canvas need a
       real browser and are NOT RUN here). Uses the exact shape
       cloud-bridge.collectPayload() sends, through the changed endpoints. */
    {
      const login = await (await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'dom@example.test', password: 'Dom-pass-9' })
      })).json();
      /* Promote the seed to owner for write access (fresh signups are viewers). */
      const storePath = path.join(srv.dir, 'db.json');
      const store = JSON.parse(fs.readFileSync(storePath, 'utf8'));
      store.users.find((u) => u.id === login.user.id).role = 'owner';
      fs.writeFileSync(storePath, JSON.stringify(store));
      const H = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${login.token}`
      };
      const payload = {
        form: { custName: 'Round Trip', capacity: '10', city: 'Pune' },
        content: { blocks: [{ t: 'p', x: 'hello' }] },
        projectImages: [{ id: 'img1' }],
        pageImages: null,
        options: [{ label: 'AMC', amount: 5000 }],
        status: 'draft',
        localId: 'local-1',
        sentAt: null,
        acceptedAt: null,
        prevId: null
      };
      const created = await (await fetch(`${base}/api/proposals`, {
        method: 'POST', headers: H, body: JSON.stringify(payload)
      })).json();
      const id = created.proposal.id;
      t('studio-shaped proposal saves', !!id && !!created.proposal.ref, id);
      const reopened = await (await fetch(`${base}/api/proposals/${id}`, { headers: H })).json();
      const p = reopened.proposal;
      t('form survives save/reopen',
        p.form && p.form.custName === 'Round Trip' && p.form.capacity === '10');
      t('content/options survive save/reopen',
        JSON.stringify(p.content.blocks) === JSON.stringify(payload.content.blocks) &&
        p.options.length === 1 && p.options[0].amount === 5000);
      const updated = await fetch(`${base}/api/proposals/${id}`, {
        method: 'PUT', headers: H,
        body: JSON.stringify({ ...payload, status: 'ready', baseRevision: p.revision })
      });
      t('studio-shaped update with revision succeeds', updated.status === 200, updated.status);
      const reread = await (await fetch(`${base}/api/proposals/${id}`, { headers: H })).json();
      t('status advance persists', reread.proposal.status === 'ready', reread.proposal.status);
    }

    /* F. Dashboard boots with real scripts; settings shows honest OAuth states
       (mirrors oauth-browser.test.cjs dashboard half; layout NOT verified). */
    {
      const login = await (await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'dom@example.test', password: 'Dom-pass-9' })
      })).json();
      const { window, errors } = await loadPage(base, '/dashboard.html', {
        preset: (w) => w.localStorage.setItem('qs.sessionToken', login.token)
      });
      await sleep(2500);
      t('dashboard boots (QSDash live)', !!window.QSDash);
      const user = window.QSDash && window.QSDash.user();
      t('dashboard session resolves user', user && user.email === 'dom@example.test');
      window.QSDash.show('settings');
      await sleep(1500);
      const conn = window.document.getElementById('socialConnections');
      t('provider-connect block removed from profile card', conn === null, String(conn));
      t('role pencil present', !!window.document.getElementById('btnRoleEdit'));
      t('role editor slot present', !!window.document.getElementById('roleEditor'));
      const since = window.document.getElementById('settingsSince').textContent;
      t('member-since shown', since.startsWith('Member since '), since);
      t('owner session (promoted earlier)', user && user.role === 'owner', user && user.role);
      window.document.getElementById('btnRoleEdit').click();
      await sleep(150);
      const ed = window.document.getElementById('roleEditor');
      t('owner pencil opens inline editor', !ed.hidden && !!ed.querySelector('select.role-select'));
      ed.querySelector('.role-cancel').click();
      await sleep(150);
      t('editor cancel closes', ed.hidden === true);
      t('no dashboard script errors', errors.length === 0, errors.join(' | '));
      window.close();
    }

    console.log(`\n${pass} passed, 0 failed`);
  } finally {
    await srv.stop();
  }
})().catch((err) => {
  console.error(err && err.message ? err.message : err);
  process.exit(1);
});
