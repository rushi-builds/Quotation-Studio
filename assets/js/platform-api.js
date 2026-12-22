/* ==========================================================================
   Quotation Studio — Platform API client (Phase A + session bearer)
   --------------------------------------------------------------------------
   Talks to /api/* on the same origin (Cloudflare Worker or local-server).
   Safe no-op helpers when the API is unreachable so the offline studio still
   works on localStorage alone.
   ========================================================================== */
'use strict';

(function (root) {
  /* Safari HTTP disk-cache / bookmark defence: if an older cached HTML shell
     opens over plain http: on a non-local domain, upgrade immediately to https:
     (preserving pathname, query string and #hash) before any auth or API call. */
  try {
    if (typeof location !== 'undefined' && location.protocol === 'http:') {
      const _h = String(location.hostname || '').toLowerCase();
      if (_h && _h !== 'localhost' && _h !== '127.0.0.1' && _h !== '[::1]' && _h !== '::1' &&
          !/\.(localhost|local|test|internal)$/.test(_h)) {
        location.replace('https://' + location.host + location.pathname + location.search + location.hash);
        return;
      }
    }
  } catch (_) {}

  const BASE = ''; /* same-origin */
  /* Vercel mirrors this app: vercel.json rewrites /api/* to the PRODUCTION
     Cloudflare Worker, so a preview deployment built from a feature branch
     would read and write the live D1 database. Only the stable production
     hostnames may reach it - every per-deployment and branch preview stays
     blocked.

     These aliases are reissued whenever the Vercel project is recreated, and
     Vercel offers no client-side signal for "is this the production alias",
     so the list has to be maintained by hand. Keep it identical in
     platform-api.js, portal.js and proposal-feedback.js.

     Current project: prj_qcy5TAS5huOn7phRGWU6atalqz5N (recreated 2026-10-31;
     the previous host quotation-studio-taupe.vercel.app no longer resolves). */
  const PRODUCTION_VERCEL_HOSTS = [
    'quotation-studio-two.vercel.app',
    'quotation-studio-rushi-builds.vercel.app'
  ];
  function isProductionVercelHost(host) {
    if (PRODUCTION_VERCEL_HOSTS.indexOf(host) !== -1) return true;
    /* The production branch alias, e.g. quotation-studio-git-main-<team>. */
    return /^quotation-studio-git-main-[a-z0-9-]+\.vercel\.app$/.test(host);
  }
  function isUnisolatedVercelPreview() {
    try {
      const host = String(location.hostname || '').toLowerCase();
      return host.endsWith('.vercel.app') && !isProductionVercelHost(host);
    } catch (_) { return false; }
  }
  function assertPreviewBackendSafe() {
    if (!isUnisolatedVercelPreview()) return;
    const err = new Error('Cloud data actions are disabled in Vercel Preview because its API rewrite points at production.');
    err.code = 'PREVIEW_BACKEND_DISABLED';
    throw err;
  }

  /* Session token: memory + localStorage + sessionStorage.
     Preview iframes often block cookies; some also restrict sessionStorage.
     Memory always works for the tab lifetime; localStorage survives refresh
     and browser restarts when "Keep me signed in" is enabled (the default). */
  const TOKEN_KEY = 'qs.sessionToken';
  const KEEP_SIGNED_KEY = 'qs.keepSignedIn';
  const SESSION_SCOPE_KEY = 'qs.sessionScope';
  const COOKIE_SESSION_KEY = 'qs.cookieSession';
  const RESUME_HANDOFF_KEY = 'qs.resumeHandoff';
  let memoryToken = '';
  let keepSignedInPref = true;
  try {
    if (localStorage.getItem(KEEP_SIGNED_KEY) === '0') keepSignedInPref = false;
  } catch (_) {}
  function shouldPersistToken() {
    try {
      const v = localStorage.getItem(KEEP_SIGNED_KEY);
      if (v === '0') return false;
      if (v === '1') return true;
    } catch (_) {}
    return keepSignedInPref;
  }
  function setKeepSignedIn(flag) {
    keepSignedInPref = flag !== false;
    try { localStorage.setItem(KEEP_SIGNED_KEY, keepSignedInPref ? '1' : '0'); } catch (_) {}
  }
  function isEndedTabSession() {
    if (memoryToken) return false;
    try {
      if (localStorage.getItem(TOKEN_KEY)) return false;
      if (sessionStorage.getItem(TOKEN_KEY)) return false;
      return localStorage.getItem(SESSION_SCOPE_KEY) === 'tab';
    } catch (_) {
      return false;
    }
  }
  function readToken() {
    if (isEndedTabSession()) return '';
    if (memoryToken) return memoryToken;
    try {
      const ls = localStorage.getItem(TOKEN_KEY);
      if (ls) { memoryToken = ls; return ls; }
    } catch (_) {}
    try {
      const ss = sessionStorage.getItem(TOKEN_KEY);
      if (ss) { memoryToken = ss; return ss; }
    } catch (_) {}
    return '';
  }
  function hasStoredSession() {
    if (isEndedTabSession()) return false;
    if (readToken()) return true;
    if (!shouldPersistToken()) return false;
    try {
      if (typeof document !== 'undefined' && /\bqs_client=[^;\s]+/.test(document.cookie || '')) return true;
    } catch (_) {}
    try {
      if (localStorage.getItem(COOKIE_SESSION_KEY) === '1') return true;
    } catch (_) {}
    return false;
  }
  function stashResumeUser(userObj) {
    if (!userObj || !userObj.id) return;
    try {
      sessionStorage.setItem(RESUME_HANDOFF_KEY, JSON.stringify({
        at: Date.now(),
        token: readToken() || '',
        user: userObj
      }));
    } catch (_) {}
  }
  function consumeResumeUser() {
    try {
      const raw = sessionStorage.getItem(RESUME_HANDOFF_KEY);
      if (!raw) return null;
      sessionStorage.removeItem(RESUME_HANDOFF_KEY);
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.user || !parsed.user.id) return null;
      if ((Date.now() - Number(parsed.at || 0)) > 6000) return null;
      const tok = String(readToken() || '');
      if (String(parsed.token || '') !== tok) return null;
      bootWarmGets.set(tok + '|/api/auth/me', { at: Date.now(), data: { user: parsed.user } });
      return parsed.user;
    } catch (_) {
      return null;
    }
  }
  function writeClientCookie(token, persist) {
    try {
      /* Non-HttpOnly cookie the JS can set inside the preview frame.
         Secure+SameSite=None helps when the frame is HTTPS. */
      const secure = (typeof location !== 'undefined' && location.protocol === 'https:') ? '; Secure' : '';
      if (token) {
        const maxAge = persist === false ? '' : '; Max-Age=2592000';
        document.cookie = 'qs_client=' + encodeURIComponent(token) +
          '; Path=/; SameSite=' + (secure ? 'None' : 'Lax') + secure + maxAge;
      } else {
        document.cookie = 'qs_client=; Path=/; SameSite=' + (secure ? 'None' : 'Lax') + secure + '; Max-Age=0';
      }
    } catch (_) {}
  }
  function writeToken(token, persistOpt) {
    memoryToken = token ? String(token) : '';
    const persist = typeof persistOpt === 'boolean' ? persistOpt : shouldPersistToken();
    try {
      if (memoryToken && persist) localStorage.setItem(TOKEN_KEY, memoryToken);
      else localStorage.removeItem(TOKEN_KEY);
    } catch (_) {}
    try {
      if (memoryToken) sessionStorage.setItem(TOKEN_KEY, memoryToken);
      else sessionStorage.removeItem(TOKEN_KEY);
    } catch (_) {}
    try {
      if (memoryToken) localStorage.setItem(SESSION_SCOPE_KEY, persist ? 'persistent' : 'tab');
      else localStorage.removeItem(SESSION_SCOPE_KEY);
    } catch (_) {}
    try { localStorage.removeItem(COOKIE_SESSION_KEY); } catch (_) {}
    try { if (!memoryToken) sessionStorage.removeItem(RESUME_HANDOFF_KEY); } catch (_) {}
    if (root && root.__qsEarlyMe) root.__qsEarlyMe = null;
    bootWarmGets.clear();
    writeClientCookie(memoryToken, persist);
  }
  function clearToken() { writeToken(''); }

  let endingTabSessionPromise = null;
  function endTabOnlySession() {
    if (endingTabSessionPromise) return endingTabSessionPromise;
    clearToken();
    endingTabSessionPromise = (async () => {
      try {
        await fetch(BASE + '/api/auth/logout', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: '{}'
        });
      } catch (_) {}
    })().finally(() => { endingTabSessionPromise = null; });
    return endingTabSessionPromise;
  }

  const inflightGets = new Map();
  const bootWarmGets = new Map();
  const moduleLoadedAt = Date.now();
  const BOOT_CACHE_WINDOW_MS = 6000;
  const BOOT_CACHE_TTL_MS = 3500;
  function isBootCacheableGet(path) {
    return path === '/api/health' ||
      path === '/api/auth/me' ||
      path === '/api/catalogue' ||
      /^\/api\/proposals\/[^/?#]+$/.test(path);
  }

  async function requestExec(method, path, body, timeoutMs, token) {
    const opts = {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {}
    };
    if (token) {
      writeClientCookie(token); // Restore cookie auth for protected same-origin image tags.
      opts.headers['Authorization'] = 'Bearer ' + token;
      opts.headers['X-QS-Session'] = token;
    }
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const controller = timeoutMs ? new AbortController() : null;
    if (controller) opts.signal = controller.signal;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    let early = null;
    if (method === 'GET' && path === '/api/auth/me' && body === undefined && !timeoutMs && root && root.__qsEarlyMe) {
      const cand = root.__qsEarlyMe;
      root.__qsEarlyMe = null;
      if (cand && cand.promise && String(cand.token || '') === String(token || '') &&
          (Date.now() - Number(cand.at || 0)) < 8000) {
        early = cand.promise;
      }
    }
    let res, data = null;
    try {
      res = early ? await early : await fetch(BASE + path, opts);
      const text = await res.text();
      if (text) { try { data = JSON.parse(text); } catch (_) { data = { raw: text }; } }
    } catch (err) {
      const timedOut = controller && controller.signal.aborted;
      const e = new Error(timedOut ? 'Assistant request timed out. Please retry.' : 'Cannot reach the platform server. Please try again.');
      e.code = timedOut ? 'TIMEOUT' : 'NETWORK'; e.cause = err; throw e;
    } finally { if (timer) clearTimeout(timer); }
    if (!res.ok) {
      /* Only drop a stored token when we actually sent it and the server
         rejected it — avoids wiping a good token on an unrelated 401. */
      if (res.status === 401 && token) clearToken();
      const e = new Error((data && data.error) || ('Request failed (' + res.status + ')'));
      e.status = res.status;
      e.data = data;
      throw e;
    }
    if (data && data.token) writeToken(data.token);
    return data;
  }

  function request(method, path, body, timeoutMs = 0) {
    try { assertPreviewBackendSafe(); } catch (err) { return Promise.reject(err); }
    const token = readToken();
    if (method === 'GET' && body === undefined) {
      const key = token + '|' + path;
      const now = Date.now();
      if (now - moduleLoadedAt <= BOOT_CACHE_WINDOW_MS && isBootCacheableGet(path)) {
        const warm = bootWarmGets.get(key);
        if (warm && now - warm.at <= BOOT_CACHE_TTL_MS) {
          return Promise.resolve(warm.data);
        }
        if (warm) bootWarmGets.delete(key);
      }
      const existing = inflightGets.get(key);
      if (existing) return existing;
      const p = requestExec(method, path, body, timeoutMs, token).then((data) => {
        if (Date.now() - moduleLoadedAt <= BOOT_CACHE_WINDOW_MS && isBootCacheableGet(path)) {
          bootWarmGets.set(key, { at: Date.now(), data });
        }
        return data;
      }).finally(() => {
        if (inflightGets.get(key) === p) inflightGets.delete(key);
      });
      inflightGets.set(key, p);
      return p;
    }
    inflightGets.clear();
    bootWarmGets.clear();
    return requestExec(method, path, body, timeoutMs, token);
  }

  /* Same auth/cookie treatment as request(), but the response is text - used
     by the CSV export, which must not be JSON-parsed. */
  async function requestText(path) {
    assertPreviewBackendSafe();
    const opts = { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: {} };
    const token = readToken();
    if (token) {
      writeClientCookie(token);
      opts.headers['Authorization'] = 'Bearer ' + token;
      opts.headers['X-QS-Session'] = token;
    }
    let res;
    try {
      res = await fetch(BASE + path, opts);
    } catch (err) {
      const e = new Error('Cannot reach the platform server. Please try again.');
      e.code = 'NETWORK'; e.cause = err; throw e;
    }
    if (!res.ok) {
      const e = new Error('Request failed (' + res.status + ')');
      e.status = res.status;
      throw e;
    }
    return res.text();
  }

  /* Browser-side catalogue sync, step 1: the exact workbook bytes and the
     Drive revision they belong to (sent by the server in one header, so the
     two can never be mismatched). `source` is null when the connected back
     end answered without that header - the caller then uses the server sync. */
  async function requestWorkbook(path, timeoutMs) {
    assertPreviewBackendSafe();
    const opts = { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: {} };
    const token = readToken();
    if (token) {
      writeClientCookie(token);
      opts.headers['Authorization'] = 'Bearer ' + token;
      opts.headers['X-QS-Session'] = token;
    }
    const controller = new AbortController();
    opts.signal = controller.signal;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res, bytes = null, data = null;
    try {
      res = await fetch(BASE + path, opts);
      if (res.ok) bytes = new Uint8Array(await res.arrayBuffer());
      else {
        const text = await res.text();
        if (text) { try { data = JSON.parse(text); } catch (_) { data = { raw: text }; } }
      }
    } catch (err) {
      const timedOut = controller.signal.aborted;
      const e = new Error(timedOut ? 'The workbook download timed out. Please retry.' : 'Cannot reach the platform server. Please try again.');
      e.code = timedOut ? 'TIMEOUT' : 'NETWORK'; e.cause = err; throw e;
    } finally { clearTimeout(timer); }
    if (!res.ok) {
      if (res.status === 401 && token) clearToken();
      const e = new Error((data && data.error) || ('Request failed (' + res.status + ')'));
      e.status = res.status;
      e.data = data;
      throw e;
    }
    let source = null;
    try {
      const header = (res.headers && res.headers.get('X-Catalogue-Source')) || '';
      if (header) {
        const binary = atob(header.replace(/-/g, '+').replace(/_/g, '/'));
        source = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))));
      }
    } catch (_) { source = null; }
    return { bytes, source };
  }

  async function requestBlob(path) {
    assertPreviewBackendSafe();
    const opts = { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: {} };
    const token = readToken();
    if (token) {
      writeClientCookie(token);
      opts.headers['Authorization'] = 'Bearer ' + token;
      opts.headers['X-QS-Session'] = token;
    }
    let res;
    try {
      res = await fetch(BASE + path, opts);
    } catch (err) {
      const e = new Error('Cannot reach the platform server. Please try again.');
      e.code = 'NETWORK'; e.cause = err; throw e;
    }
    if (!res.ok) {
      let msg = 'Download failed (' + res.status + ')';
      try { const j = await res.json(); if (j && j.error) msg = j.error; } catch (_) {}
      const e = new Error(msg);
      e.status = res.status;
      throw e;
    }
    const cd = res.headers.get('content-disposition') || '';
    const m = cd.match(/filename="([^"]+)"/i);
    return { blob: await res.blob(), filename: (m && m[1]) || '' };
  }

  async function requestRaw(method, path, buf, extraHeaders) {
    assertPreviewBackendSafe();
    const opts = {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: Object.assign({}, extraHeaders || {})
    };
    const token = readToken();
    if (token) {
      writeClientCookie(token); // Restore cookie auth for protected same-origin image tags.
      opts.headers['Authorization'] = 'Bearer ' + token;
      opts.headers['X-QS-Session'] = token;
    }
    opts.body = buf;
    let res;
    try {
      res = await fetch(BASE + path, opts);
    } catch (err) {
      const e = new Error('Cannot reach the platform server. Is it running?');
      e.code = 'NETWORK';
      e.cause = err;
      throw e;
    }
    let data = null;
    const text = await res.text();
    if (text) {
      try { data = JSON.parse(text); }
      catch (_) { data = { raw: text }; }
    }
    if (!res.ok) {
      if (res.status === 401 && token) clearToken();
      const e = new Error((data && data.error) || ('Request failed (' + res.status + ')'));
      e.status = res.status;
      e.data = data;
      throw e;
    }
    return data;
  }

  /* Cross-tab & intra-tab sync signal (BroadcastChannel + localStorage fallback). */
  const SYNC_CHANNEL_NAME = 'qs-studio-sync';
  const SYNC_LS_KEY = 'qs.sync.pulse';
  let syncChannel = null;
  const syncListeners = new Set();
  try {
    if (typeof BroadcastChannel === 'function') {
      syncChannel = new BroadcastChannel(SYNC_CHANNEL_NAME);
      syncChannel.onmessage = (ev) => {
        if (ev && ev.data) syncListeners.forEach((fn) => { try { fn(ev.data); } catch (_) {} });
      };
    }
  } catch (_) {}
  try {
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('storage', (ev) => {
        if (ev.key !== SYNC_LS_KEY || !ev.newValue) return;
        try {
          const msg = JSON.parse(ev.newValue);
          syncListeners.forEach((fn) => { try { fn(msg); } catch (_) {} });
        } catch (_) {}
      });
    }
  } catch (_) {}
  function emitSync(scope) {
    const msg = { scope: String(scope || 'all'), at: Date.now(), nonce: Math.random().toString(36).slice(2, 8) };
    try { if (syncChannel) syncChannel.postMessage(msg); } catch (_) {}
    try { localStorage.setItem(SYNC_LS_KEY, JSON.stringify(msg)); } catch (_) {}
    syncListeners.forEach((fn) => { try { fn(msg); } catch (_) {} });
  }
  async function mutate(scope, fn) {
    const out = await fn();
    emitSync(scope);
    return out;
  }

  const api = {
    sync: {
      emit: emitSync,
      subscribe(fn) {
        if (typeof fn !== 'function') return () => {};
        syncListeners.add(fn);
        return () => syncListeners.delete(fn);
      }
    },
    syncState() { return request('GET', '/api/sync-state'); },
    assistantStatus() { return request('GET', '/api/assistant/status', undefined, 12000); },
    assistantChat(message, proposalId, consent, options = {}) {
      return request('POST', '/api/assistant/chat', { message, proposalId: proposalId || null, consent: consent === true, history: options.history, currentStudio: options.currentStudio, equipmentCatalog: options.equipmentCatalog }, 85000);
    },
    async health() {
      try { return await request('GET', '/api/health'); }
      catch (_) { return null; }
    },
    me() { return request('GET', '/api/auth/me'); },
    register(name, email, password, role, department, confirmPassword) {
      /* role is free text from Create account — server maps Owner/Sales/Viewer or stores custom. */
      const body = {
        name, email, password, role: role || '', department: department || ''
      };
      if (confirmPassword != null && confirmPassword !== '') {
        body.confirmPassword = String(confirmPassword);
      }
      return mutate('team', () => request('POST', '/api/auth/register', body));
    },
    login(email, password, remember) {
      /* remember === true ("Keep me signed in", checked by default on the login
         screen) issues a 30-day persistent cookie + sliding server session.
         Explicitly unchecking it keeps the session browser-tab-scoped. */
      const keep = !!remember;
      setKeepSignedIn(keep);
      return request('POST', '/api/auth/login', { email, password, remember: keep });
    },
    async logout() {
      try { return await request('POST', '/api/auth/logout', {}); }
      finally { clearToken(); }
    },
    forgotPassword(email) {
      /* Also serves "Resend code": the server tracks how many codes an attempt
         has already had, so the first send and every resend are the same call.
         The reply is identical whether or not the address has an account. */
      return request('POST', '/api/auth/forgot-password', { email });
    },
    verifyCode(email, code) {
      /* Confirms the code without consuming it — the code is still needed to
         actually set the password one step later. */
      return request('POST', '/api/auth/verify-code', { email, code });
    },
    resetPassword(email, code, password) {
      return request('POST', '/api/auth/reset-password', { email, code, password });
    },
    changePassword(currentPassword, newPassword) {
      return request('POST', '/api/auth/change-password', { currentPassword, newPassword });
    },
    updateProfile(payload) {
      return mutate('team', () => request('POST', '/api/auth/profile', payload || {}));
    },
    summary() { return request('GET', '/api/dashboard/summary'); },
    reserveProposalReference() { return request('POST', '/api/proposals/reference', {}); },
    listProposals() { return request('GET', '/api/proposals'); },
    getProposal(id) { return request('GET', '/api/proposals/' + encodeURIComponent(id)); },
    createProposal(payload) { return mutate('proposals', () => request('POST', '/api/proposals', payload)); },
    updateProposal(id, payload) {
      return mutate('proposals', () => request('PUT', '/api/proposals/' + encodeURIComponent(id), payload));
    },
    deleteProposal(id) {
      return mutate('proposals', () => request('DELETE', '/api/proposals/' + encodeURIComponent(id)));
    },
    duplicateProposal(id) {
      return mutate('proposals', () => request('POST', '/api/proposals/' + encodeURIComponent(id) + '/duplicate', {}));
    },
    publishProposal(id, payload) {
      return mutate('proposals', () => request('POST', '/api/proposals/' + encodeURIComponent(id) + '/publish', payload || {}));
    },
    listVersions(id) {
      return request('GET', '/api/proposals/' + encodeURIComponent(id) + '/versions');
    },
    listLinks(id) {
      return request('GET', '/api/proposals/' + encodeURIComponent(id) + '/links');
    },
    createLink(id, payload) {
      return mutate('proposals', () => request('POST', '/api/proposals/' + encodeURIComponent(id) + '/links', payload || {}));
    },
    revokeLink(linkId) {
      return mutate('proposals', () => request('POST', '/api/links/' + encodeURIComponent(linkId) + '/revoke', {}));
    },
    listEvents(id) {
      return request('GET', '/api/proposals/' + encodeURIComponent(id) + '/events');
    },
    sendPreview(id) {
      return request('GET', '/api/proposals/' + encodeURIComponent(id) + '/send-preview');
    },
    listSends(proposalId) {
      if (proposalId) {
        return request('GET', '/api/proposals/' + encodeURIComponent(proposalId) + '/sends');
      }
      return request('GET', '/api/sends');
    },
    createSend(proposalId, payload) {
      return mutate('proposals', () => request('POST', '/api/proposals/' + encodeURIComponent(proposalId) + '/sends', payload || {}));
    },
    updateSendState(sendId, state, note) {
      return mutate('proposals', () => request('POST', '/api/sends/' + encodeURIComponent(sendId) + '/state', {
        state: state,
        note: note || undefined
      }));
    },
    workspaceAccess() { return request('GET','/api/workspace',undefined,15000); },
    workspaceCommand(command,payload) { return request('POST','/api/workspace/'+encodeURIComponent(command),payload,15000); },
    workspacePulse() { return request('GET','/api/workspace/pulse',undefined,15000); },
    workspaceFinance() { return request('GET','/api/workspace/finance',undefined,15000); },
    workspaceFollowups() { return request('GET','/api/workspace/followups',undefined,15000); },
    listNotifications(unreadOnly) {
      return request('GET', '/api/notifications' + (unreadOnly ? '?unread=1' : ''));
    },
    markNotificationRead(id) {
      return mutate('notifications', () => request('POST', '/api/notifications/' + encodeURIComponent(id) + '/read', {}));
    },
    markAllNotificationsRead() {
      return mutate('notifications', () => request('POST', '/api/notifications/read-all', {}));
    },
    listActivity() {
      return request('GET', '/api/activity');
    },
    listTasks(status) {
      return request('GET', '/api/tasks' + (status ? ('?status=' + encodeURIComponent(status)) : ''));
    },
    createTask(payload) {
      return mutate('tasks', () => request('POST', '/api/tasks', payload || {}));
    },
    updateTask(id, payload) {
      return mutate('tasks', () => request('PUT', '/api/tasks/' + encodeURIComponent(id), payload || {}));
    },
    deleteTask(id) {
      return mutate('tasks', () => request('DELETE', '/api/tasks/' + encodeURIComponent(id)));
    },
    listDeletedTasks() {
      return request('GET', '/api/tasks?deleted=1');
    },
    restoreTask(id) {
      return mutate('tasks', () => request('POST', '/api/tasks/' + encodeURIComponent(id) + '/restore', {}));
    },
    taskHistory(id) {
      return request('GET', '/api/tasks/' + encodeURIComponent(id) + '/history');
    },
    commentTask(id, comment) {
      return mutate('tasks', () => request('POST', '/api/tasks/' + encodeURIComponent(id) + '/comments', { comment }));
    },
    taskSettings() {
      return request('GET', '/api/tasks/settings');
    },
    saveTaskSettings(settings) {
      return mutate('tasks', () => request('PUT', '/api/tasks/settings', settings || {}));
    },
    listAmc(params) {
      const qs = new URLSearchParams();
      Object.keys(params || {}).forEach((key) => {
        const value = params[key];
        if (value === undefined || value === null || value === '' || value === false || value === 'all') return;
        qs.set(key, value === true ? '1' : String(value));
      });
      const suffix = qs.toString();
      return request('GET', '/api/amc' + (suffix ? '?' + suffix : ''));
    },
    createAmc(payload) {
      return mutate('amc', () => request('POST', '/api/amc', payload || {}));
    },
    updateAmc(id, payload) {
      return mutate('amc', () => request('PUT', '/api/amc/' + encodeURIComponent(id), payload || {}));
    },
    deleteAmc(id) {
      return mutate('amc', () => request('DELETE', '/api/amc/' + encodeURIComponent(id)));
    },
    createAmcTask(payload) {
      return mutate('amc', () => request('POST', '/api/amc/tasks', payload || {}));
    },
    updateAmcTask(id, payload) {
      return mutate('amc', () => request('PUT', '/api/amc/tasks/' + encodeURIComponent(id), payload || {}));
    },
    deleteAmcTask(id) {
      return mutate('amc', () => request('DELETE', '/api/amc/tasks/' + encodeURIComponent(id)));
    },
    recordAmcWork(payload) {
      return mutate('amc', () => request('POST', '/api/amc/work', payload || {}));
    },
    /* Work photos are no longer part of the AMC list payload; load them for the task or entries on screen. */
    getAmcTaskWork(taskId) {
      return request('GET', '/api/amc/work?taskId=' + encodeURIComponent(taskId));
    },
    getAmcEntryPhotos(entryIds) {
      const ids = (Array.isArray(entryIds) ? entryIds : []).filter(Boolean).slice(0, 40);
      if (!ids.length) return Promise.resolve({ workEntries: [] });
      return request('GET', '/api/amc/work?entryIds=' + encodeURIComponent(ids.join(',')));
    },
    getAmcSiteReport(siteId, taskId) {
      const qs = taskId ? '?taskId=' + encodeURIComponent(taskId) : '';
      return request('GET', '/api/amc/report/' + encodeURIComponent(siteId) + qs);
    },
    downloadAmcCsv(kind) {
      return requestBlob('/api/amc/export.csv?kind=' + encodeURIComponent(kind || 'sites'));
    },
    getAmcExcelStatus(fresh = false) {
      return request('GET', '/api/amc/excel/status' + (fresh ? '?fresh=1' : ''));
    },
    saveAmcExcelConfig(payload) {
      return mutate('amc', () => request('PUT', '/api/amc/excel/config', payload || {}));
    },
    syncAmcExcel(payload) {
      return mutate('amc', () => request('POST', '/api/amc/excel/sync', payload || {}));
    },
    importAmcExcel(payload) {
      return mutate('amc', () => request('POST', '/api/amc/excel/import', payload || {}));
    },
    downloadAmcWorkbook() {
      return requestBlob('/api/amc/excel/export');
    },
    crmBootstrap() {
      return request('GET', '/api/crm/bootstrap');
    },
    createCrmLead(payload) {
      return mutate('crm', () => request('POST', '/api/crm/leads', payload || {}));
    },
    updateCrmLead(id, payload) {
      return mutate('crm', () => request('PUT', '/api/crm/leads/' + encodeURIComponent(id), payload || {}));
    },
    deleteCrmLead(id) {
      return mutate('crm', () => request('DELETE', '/api/crm/leads/' + encodeURIComponent(id)));
    },
    importCrmLeads(payload) {
      return mutate('crm', () => request('POST', '/api/crm/leads/import', payload || {}));
    },
    createCrmCampaign(payload) {
      return mutate('crm', () => request('POST', '/api/crm/campaigns', payload || {}));
    },
    updateCrmCampaign(id, payload) {
      return mutate('crm', () => request('PUT', '/api/crm/campaigns/' + encodeURIComponent(id), payload || {}));
    },
    deleteCrmCampaign(id) {
      return mutate('crm', () => request('DELETE', '/api/crm/campaigns/' + encodeURIComponent(id)));
    },
    createCrmAutomation(payload) {
      return mutate('crm', () => request('POST', '/api/crm/automations', payload || {}));
    },
    updateCrmAutomation(id, payload) {
      return mutate('crm', () => request('PUT', '/api/crm/automations/' + encodeURIComponent(id), payload || {}));
    },
    deleteCrmAutomation(id) {
      return mutate('crm', () => request('DELETE', '/api/crm/automations/' + encodeURIComponent(id)));
    },
    saveCrmTargets(payload) {
      return mutate('crm', () => request('PUT', '/api/crm/targets', payload || {}));
    },
    sendCrmIntake(key, payload) {
      return mutate('crm', () => request('POST', '/api/crm/intake?key=' + encodeURIComponent(key || ''), payload || {}));
    },
    crmGetConnections() {
      return request('GET', '/api/crm/connections');
    },
    crmSaveConnection(payload) {
      return mutate('crm', () => request('PUT', '/api/crm/connections', payload || {}));
    },
    crmSyncIndiaMart() {
      return mutate('crm', () => request('POST', '/api/crm/sync/indiamart', {}));
    },
    crmSendWhatsApp(payload) {
      return mutate('crm', () => request('POST', '/api/crm/whatsapp/send', payload || {}));
    },
    financeBootstrap() {
      return request('GET', '/api/finance/bootstrap');
    },
    saveFinanceProfile(payload) {
      return mutate('finance', () => request('PUT', '/api/finance/profile', payload || {}));
    },
    createFinanceInvoice(payload) {
      return mutate('finance', () => request('POST', '/api/finance/invoices', payload || {}));
    },
    updateFinanceInvoice(id, payload) {
      return mutate('finance', () => request('PUT', '/api/finance/invoices/' + encodeURIComponent(id), payload || {}));
    },
    deleteFinanceInvoice(id) {
      return mutate('finance', () => request('DELETE', '/api/finance/invoices/' + encodeURIComponent(id)));
    },
    recordFinancePayment(payload) {
      return mutate('finance', () => request('POST', '/api/finance/payments', payload || {}));
    },
    deleteFinancePayment(id) {
      return mutate('finance', () => request('DELETE', '/api/finance/payments/' + encodeURIComponent(id)));
    },
    createFinanceExpense(payload) {
      return mutate('finance', () => request('POST', '/api/finance/expenses', payload || {}));
    },
    deleteFinanceExpense(id) {
      return mutate('finance', () => request('DELETE', '/api/finance/expenses/' + encodeURIComponent(id)));
    },
    reportSummary() {
      return request('GET', '/api/reports/summary');
    },
    listGallery() { return request('GET', '/api/gallery'); },
    /* Feedback inbox. `params` is a plain object of query fields; empty values
       and 'all' are dropped so the URL stays readable. */
    feedback(params) {
      const qs = new URLSearchParams();
      Object.keys(params || {}).forEach((key) => {
        const value = params[key];
        if (value === undefined || value === null || value === '' || value === 'all') return;
        qs.set(key, String(value));
      });
      const suffix = qs.toString();
      return request('GET', '/api/feedback' + (suffix ? '?' + suffix : ''));
    },
    feedbackCsv(params) {
      const qs = new URLSearchParams();
      Object.keys(params || {}).forEach((key) => {
        const value = params[key];
        if (value === undefined || value === null || value === '' || value === 'all') return;
        qs.set(key, String(value));
      });
      const suffix = qs.toString();
      return requestText('/api/feedback/export' + (suffix ? '?' + suffix : ''));
    },
    markFeedback(key, handled) {
      return mutate('feedback', () => request('PATCH', '/api/feedback/' + encodeURIComponent(key), { handled: !!handled }));
    },
    deleteFeedback(key) {
      return mutate('feedback', () => request('DELETE', '/api/feedback/' + encodeURIComponent(key)));
    },
    galleryInsights() { return request('GET', '/api/gallery/insights'); },
    async uploadGallery(file, meta) {
      const buf = await file.arrayBuffer();
      const headers = {
        'Content-Type': 'application/octet-stream',
        'X-Filename': file.name || 'photo.jpg'
      };
      if (meta && meta.caption) headers['X-Caption'] = encodeURIComponent(meta.caption).slice(0, 500);
      if (meta && meta.category) headers['X-Category'] = meta.category;
      return mutate('gallery', () => requestRaw('POST', '/api/gallery', buf, headers));
    },
    deleteGallery(id) {
      return mutate('gallery', () => request('DELETE', '/api/gallery/' + encodeURIComponent(id)));
    },
    listTeam() {
      return request('GET', '/api/team/members');
    },
    getArsRules() {
      return request('GET', '/api/team/ars');
    },
    saveArsRules(rules, expectedVersion) {
      return mutate('team', () => request('PUT', '/api/team/ars', Object.assign({ rules }, expectedVersion != null ? { expectedVersion } : {})));
    },
    saveArsDepartment(department, permissions, reset, expectedVersion) {
      return mutate('team', () => request('PUT', '/api/team/ars/department', Object.assign({
        department,
        permissions: reset ? null : permissions,
        reset: !!reset
      }, expectedVersion != null ? { expectedVersion } : {})));
    },
    saveArsRole(roleId, permissions, reset, expectedVersion) {
      return mutate('team', () => request('PUT', '/api/team/ars/role', Object.assign({
        roleId,
        permissions: reset ? null : permissions,
        reset: !!reset
      }, expectedVersion != null ? { expectedVersion } : {})));
    },
    saveArsIndividual(userId, permissions, reset, expectedVersion) {
      return mutate('team', () => request('PUT', '/api/team/ars/individual', Object.assign({
        userId,
        permissions: reset ? null : permissions,
        reset: !!reset
      }, expectedVersion != null ? { expectedVersion } : {})));
    },
    saveArsControl(payload) {
      return mutate('team', () => request('POST', '/api/team/ars/controls', payload || {}));
    },
    saveArsCustomDept(payload) {
      return mutate('team', () => request('POST', '/api/team/ars/departments', payload || {}));
    },
    saveArsCustomRole(payload) {
      return mutate('team', () => request('POST', '/api/team/ars/roles', payload || {}));
    },
    setMemberDisabled(userId, disabled) {
      return mutate('team', () => request('POST', '/api/team/disable', { userId, disabled: !!disabled }));
    },
    listAccessRequests() {
      return request('GET', '/api/access-requests');
    },
    submitAccessRequest(permKey, reason) {
      return mutate('team', () => request('POST', '/api/access-requests', { permKey, reason: reason || '' }));
    },
    decideAccessRequest(id, decision, note, turnMailOn) {
      return mutate('team', () => request('POST', '/api/access-requests/' + encodeURIComponent(id) + '/decide', {
        decision, note: note || '', ...(turnMailOn === true ? { turnMailOn: true } : {})
      }));
    },
    listMySessions() {
      return request('GET', '/api/sessions/mine');
    },
    revokeMySession(tokenPrefix) {
      return request('DELETE', '/api/sessions/mine/' + encodeURIComponent(tokenPrefix));
    },
    revokeOtherSessions() {
      return request('POST', '/api/sessions/mine/revoke-others', {});
    },
    /** role may be a power key (owner/sales/viewer) or 'custom'.
     *  roleCustom carries the typed title; it is sent only when non-empty so
     *  an older backend that ignores it keeps working. */
    setTeamDepartment(userId, department) {
      return mutate('team', () => request('POST', '/api/team/department', { userId, department: department || '' }));
    },
    setTeamRole(userId, role, roleCustom, confirmPassword) {
      const body = { userId, role };
      if (roleCustom != null) body.roleCustom = String(roleCustom).trim();
      if (confirmPassword != null && confirmPassword !== '') {
        body.confirmPassword = String(confirmPassword);
      }
      return mutate('team', () => request('POST', '/api/team/role', body));
    },
    /** 3-attempt lock status before elevating a member to Owner/Admin. */
    roleAuthStatus() {
      return request('GET', '/api/team/role-auth-status');
    },
    /** View the stored role guard password (system Admin only). */
    getRoleAuthPassword() {
      return request('GET', '/api/team/role-auth-password');
    },
    /** Change the dedicated role authorization password. */
    setRoleAuthPassword(currentPassword, newPassword) {
      const body = { newPassword };
      if (currentPassword != null && currentPassword !== '') {
        body.currentPassword = String(currentPassword);
      }
      return request('POST', '/api/team/role-auth-password', body);
    },
    /** Remove a member and everything they own. Owner/admin only; the server
     *  refuses your own row, the OWNER_EMAIL row and an elevated row, and
     *  answers with the counts of what it removed. */
    deleteTeamMember(userId) {
      return mutate('team', () => request('DELETE', '/api/team/members/' + encodeURIComponent(userId)));
    },
    /** Reset a team member's password. Admin/manager only. */
    resetTeamPassword(userId, newPassword) {
      return request('POST', '/api/team/reset-password', { userId, newPassword });
    },
    /** Toggle full_access for a team member. Admin only. */
    setTeamAccess(userId, fullAccess) {
      return mutate('team', () => request('POST', '/api/team/access', { userId, fullAccess: !!fullAccess }));
    },
    /** Get activity log entries. Admin/owner/delegated team manager only. */
    getActivity(limitOrOpts) {
      if (limitOrOpts && typeof limitOrOpts === 'object') {
        const qs = new URLSearchParams();
        qs.set('limit', String(limitOrOpts.limit || 50));
        if (limitOrOpts.before) qs.set('before', String(limitOrOpts.before));
        if (limitOrOpts.q) qs.set('q', String(limitOrOpts.q));
        if (limitOrOpts.entity && limitOrOpts.entity !== 'all') qs.set('entity', String(limitOrOpts.entity));
        if (limitOrOpts.offset) qs.set('offset', String(limitOrOpts.offset));
        return request('GET', '/api/activity?' + qs.toString());
      }
      return request('GET', '/api/activity?limit=' + (limitOrOpts || 100));
    },
    /** Keep only the newest activity log entries (admin/owner only). */
    pruneActivity(keep = 50) {
      return request('POST', '/api/activity/prune', { keep: Number(keep) || 50 });
    },
    /** Get admin dashboard stats. */
    getAdminStats() {
      return request('GET', '/api/admin/stats');
    },
    /** List active sessions. Admin only. */
    listSessions() {
      return request('GET', '/api/sessions');
    },
    /** Force logout a session. Admin only. */
    forceLogout(tokenPrefix) {
      return request('DELETE', '/api/sessions/' + encodeURIComponent(tokenPrefix));
    },
    /** Bulk team action (role/access/delete on multiple members). */
    bulkTeamAction(userIds, action, opts) {
      return mutate('team', () => request('POST', '/api/team/bulk', Object.assign({ userIds, action }, opts || {})));
    },
    /** Toggle the heart on the member card. One vote per member per member is
     *  enforced server-side by the unique pair, so the reply is the truth:
     *  the new count and whether this member is now counted. */
    toggleMemberLike(userId) {
      return mutate('team', () => request('POST', '/api/team/members/' + encodeURIComponent(userId) + '/like', {}));
    },
    socialProviders() { return request('GET', '/api/auth/oauth/providers'); },
    catalogueStatus(fresh = false) { return request('GET', '/api/catalogue/status' + (fresh === true ? '?fresh=1' : ''), undefined, 20000); },
    equipmentCatalogue() { return request('GET', '/api/catalogue', undefined, 20000); },
    /* The worker mints a Drive token, downloads the workbook and writes the
       catalogue in one request. 60 s was shorter than a slow Drive day and
       turned a successful server sync into a "retry" on screen. */
    syncEquipmentCatalogue() { return request('POST', '/api/catalogue/sync', {}, 240000); },
    /* Browser-side sync: on a host with a small CPU allowance per request
       (Cloudflare Workers Free: 10 ms) the server cannot read the workbook
       itself. It relays the file; this browser reads it and sends the rows. */
    catalogueWorkbook() { return requestWorkbook('/api/catalogue/workbook', 120000); },
    importCatalogueRows(payload) { return request('POST', '/api/catalogue/import', payload, 120000); },
    productCatalog() { return request('GET', '/api/catalog/products'); },
    syncProductCatalog() { return request('POST', '/api/catalog/products/sync', {}); },
    moduleCatalog() { return request('GET', '/api/catalog/products'); },
    syncModuleCatalog() { return request('POST', '/api/catalog/products/sync', {}); },
    proposalsDriveConfig() { return request('GET', '/api/proposals/drive-config'); },
    saveProposalsDriveConfig(patch) { return request('POST', '/api/proposals/drive-config', patch || {}); },
    async syncProposalToDrive(proposalId, pdfBlob, meta) {
      assertPreviewBackendSafe();
      const opts = {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/pdf'
        },
        body: pdfBlob
      };
      const token = readToken();
      if (token) {
        writeClientCookie(token);
        opts.headers['Authorization'] = 'Bearer ' + token;
        opts.headers['X-QS-Session'] = token;
      }
      if (meta && meta.fileName) opts.headers['X-Proposal-Filename'] = encodeURIComponent(String(meta.fileName));
      if (meta && meta.date) opts.headers['X-Proposal-Date'] = String(meta.date);
      let res, data = null;
      try {
        res = await fetch(BASE + '/api/proposals/' + encodeURIComponent(proposalId) + '/drive-sync', opts);
        const text = await res.text();
        if (text) { try { data = JSON.parse(text); } catch (_) { data = { raw: text }; } }
      } catch (err) {
        const e = new Error('Cannot reach the platform server for Google Drive sync.');
        e.code = 'NETWORK'; e.cause = err; throw e;
      }
      if (!res.ok) {
        const e = new Error((data && data.error) || ('Drive sync failed (' + res.status + ')'));
        e.status = res.status; e.data = data; throw e;
      }
      return data || { ok: false, synced: false };
    },
    startSocial(provider, link = false, currentPassword = '') { return request('POST', '/api/auth/oauth/' + encodeURIComponent(provider) + '/start', {link, currentPassword}); },
    getReportsDrive() { return request('GET', '/api/reports/drive'); },
    saveReportsDriveConfig(payload) { return request('PUT', '/api/reports/drive/config', payload || {}); },
    saveReportToDrive(payload) { return request('POST', '/api/reports/drive/save', payload || {}); },
    deleteArchivedReport(id) { return request('DELETE', '/api/reports/drive/' + encodeURIComponent(id)); },
    phoneVerify(idToken) { return request('POST', '/api/auth/phone/verify', {idToken}); },
    /** Persist a session token returned by login/register/reset. */
    setSessionToken(token, persistOpt) {
      if (typeof persistOpt === 'boolean') setKeepSignedIn(persistOpt);
      if (token) writeToken(token, persistOpt);
    },
    setKeepSignedIn,
    hasStoredSession,
    isEndedTabSession,
    endTabOnlySession,
    stashResumeUser,
    getStoredToken: readToken,
    clearSession() { clearToken(); },
    /** Current session user or null (never throws for 401). */
    async currentUser() {
      if (isEndedTabSession()) {
        await endTabOnlySession();
        return null;
      }
      const handoff = consumeResumeUser();
      if (handoff) return handoff;
      try {
        const r = await this.me();
        const u = r && r.user ? r.user : null;
        if (u && !readToken() && shouldPersistToken()) {
          try { localStorage.setItem(COOKIE_SESSION_KEY, '1'); } catch (_) {}
        }
        return u;
      } catch (err) {
        if (err && err.status === 401) {
          try { localStorage.removeItem(COOKIE_SESSION_KEY); } catch (_) {}
          return null;
        }
        throw err;
      }
    },
    /** True when /api/health answers. */
    async isAvailable() {
      if (isUnisolatedVercelPreview()) return false;
      const h = await this.health();
      return !!(h && h.ok);
    }
  };

  root.PlatformAPI = api;

  /* Parallelize cloud-open bootstrap requests on Quotation Studio so opening
     ?cloud=<id> resolves in a single network round-trip instead of 4 serial
     fetches (health -> me -> me -> proposals/:id). */
  try {
    if (root.location && root.document && !isUnisolatedVercelPreview()) {
      const pathName = String(root.location.pathname || '');
      if (/(?:^|\/)(?:quotation(?:\.html)?|studio)$/i.test(pathName)) {
        let earlyCloudId = '';
        try { earlyCloudId = String(new URLSearchParams(root.location.search || '').get('cloud') || '').trim(); } catch (_) {}
        if (!earlyCloudId) {
          try { earlyCloudId = String(sessionStorage.getItem('qs.cloudOpenId') || '').trim(); } catch (_) {}
        }
        if (earlyCloudId) {
          api.health().catch(() => {});
          api.me().catch(() => {});
          api.getProposal(earlyCloudId).catch(() => {});
        }
      }
    }
  } catch (_) {}
})(typeof self !== 'undefined' ? self : this);
