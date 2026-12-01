/* KTM Field — Worker shell for the field-engineer app.
 *
 * Responsibilities, in order:
 *   1. GET  /api/field-config  → the small amount of data the browser needs
 *                                about this deployment (core origin).
 *   2. ANY  /api/*             → proxied to the studio Worker (CORE_ORIGIN),
 *                                so the browser only ever talks same-origin.
 *   3. everything else         → static assets from ./public.
 *
 * The proxy is the whole trick: because the browser's request never leaves
 * this origin, the studio Worker's session cookie lands on this host, its
 * CSRF check (foreign Origin/Referer) never fires, and no CORS policy has to
 * be widened on the studio Worker. This app holds no data and no secrets —
 * only a public origin URL.
 */
'use strict';

const HOP_HEADERS = [
  'host', 'origin', 'referer', 'cf-connecting-ip', 'cf-ipcountry',
  'cf-ray', 'cf-visitor', 'cf-worker', 'x-forwarded-for',
  'x-forwarded-proto', 'x-real-ip', 'connection', 'keep-alive',
  'transfer-encoding', 'upgrade', 'content-length'
];

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(self)',
  'Cross-Origin-Opener-Policy': 'same-origin'
};

/* The app ships no inline script and no inline style attribute, so the policy
   can stay tight. `connect-src 'self'` keeps every API call on this origin —
   i.e. through the proxy below. */
const CSP = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "style-src 'self'",
  "script-src 'self'",
  "connect-src 'self'",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

function json(body, status, extra) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }, SECURITY_HEADERS, extra || {})
  });
}

function coreOrigin(env) {
  const raw = String((env && env.CORE_ORIGIN) || '').trim();
  if (!/^https?:\/\/[^/]+/i.test(raw)) return '';
  try { return new URL(raw).origin; } catch (_) { return ''; }
}

async function proxy(request, env, url) {
  const core = coreOrigin(env);
  if (!core) {
    return json({
      error: 'This field app is not configured yet. Set CORE_ORIGIN to the studio Worker origin.',
      code: 'CORE_ORIGIN_MISSING'
    }, 503);
  }

  const dest = core + url.pathname + url.search;
  const headers = new Headers(request.headers);
  for (const name of HOP_HEADERS) headers.delete(name);
  /* Ask the studio Worker for JSON; it answers JSON for /api/* regardless, but
     an explicit Accept keeps its content negotiation predictable. */
  headers.set('Accept', 'application/json');
  headers.set('X-KTM-Surface', 'field');

  const init = { method: request.method, headers, redirect: 'manual' };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = await request.arrayBuffer();
  }

  let upstream;
  try {
    upstream = await fetch(dest, init);
  } catch (e) {
    return json({
      error: 'Cannot reach the studio server. Check the site connection and try again.',
      code: 'CORE_UNREACHABLE'
    }, 502);
  }

  const out = new Headers();
  upstream.headers.forEach((value, key) => {
    const k = key.toLowerCase();
    if (k === 'content-encoding' || k === 'content-length' || k === 'transfer-encoding') return;
    if (k === 'set-cookie') return; /* copied below, one header per cookie */
    out.set(k, value);
  });
  /* Multiple Set-Cookie headers (session + clear) must survive: copying the
     collection preserves each one, while a plain get/set would collapse them. */
  const cookies = typeof upstream.headers.getSetCookie === 'function'
    ? upstream.headers.getSetCookie()
    : [];
  for (const cookie of cookies) out.append('Set-Cookie', cookie);

  out.set('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.set(k, v);
  /* The upstream CSP (if any) describes the studio app's pages, not this one. */
  out.delete('content-security-policy');

  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/field-config') {
      return json({
        app: 'KTM Field',
        coreOrigin: coreOrigin(env),
        photo: { maxPerEntry: 6, maxCharsEach: 480000, maxCharsTotal: 1500000 }
      });
    }

    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      return proxy(request, env, url);
    }

    const res = await env.ASSETS.fetch(request);
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
    if ((headers.get('Content-Type') || '').includes('text/html')) {
      headers.set('Content-Security-Policy', CSP);
      headers.set('Cache-Control', 'no-cache');
    }
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }
};
