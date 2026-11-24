/* ==========================================================================
   Quotation Studio — Platform API client (Phase A + session bearer)
   --------------------------------------------------------------------------
   Talks to /api/* on the same origin (Cloudflare Worker or local-server).
   Safe no-op helpers when the API is unreachable so the offline studio still
   works on localStorage alone.
   ========================================================================== */
'use strict';

(function (root) {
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
     on the same origin. Cookie auth still works when the browser accepts it. */
  const TOKEN_KEY = 'qs.sessionToken';
  let memoryToken = '';
  function readToken() {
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
  function writeClientCookie(token) {
    try {
      /* Non-HttpOnly cookie the JS can set inside the preview frame.
         Secure+SameSite=None helps when the frame is HTTPS. */
      const secure = (typeof location !== 'undefined' && location.protocol === 'https:') ? '; Secure' : '';
      if (token) {
        document.cookie = 'qs_client=' + encodeURIComponent(token) +
          '; Path=/; SameSite=' + (secure ? 'None' : 'Lax') + secure + '; Max-Age=2592000';
      } else {
        document.cookie = 'qs_client=; Path=/; SameSite=' + (secure ? 'None' : 'Lax') + secure + '; Max-Age=0';
      }
    } catch (_) {}
  }
  function writeToken(token) {
    memoryToken = token ? String(token) : '';
    try {
      if (memoryToken) localStorage.setItem(TOKEN_KEY, memoryToken);
      else localStorage.removeItem(TOKEN_KEY);
    } catch (_) {}
    try {
      if (memoryToken) sessionStorage.setItem(TOKEN_KEY, memoryToken);
      else sessionStorage.removeItem(TOKEN_KEY);
    } catch (_) {}
    writeClientCookie(memoryToken);
  }
  function clearToken() { writeToken(''); }

  async function request(method, path, body, timeoutMs = 0) {
    assertPreviewBackendSafe();
    const opts = {
      method,
      credentials: 'same-origin',
      headers: {}
    };
    const token = readToken();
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
    let res, data = null;
    try {
      res = await fetch(BASE + path, opts);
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

  /* Same auth/cookie treatment as request(), but the response is text - used
     by the CSV export, which must not be JSON-parsed. */
  async function requestText(path) {
    assertPreviewBackendSafe();
    const opts = { method: 'GET', credentials: 'same-origin', headers: {} };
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

  async function requestRaw(method, path, buf, extraHeaders) {
    assertPreviewBackendSafe();
    const opts = {
      method,
      credentials: 'same-origin',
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

  const api = {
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
      return request('POST', '/api/auth/register', body);
    },
    login(email, password, remember) {
      /* remember === true ticks "Remember me": a 30-day cookie and session row.
         Left off (the default) the server hands back a session cookie with no
         Max-Age, so the browser drops it when it closes. */
      return request('POST', '/api/auth/login', { email, password, remember: !!remember });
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
      return request('POST', '/api/auth/profile', payload || {});
    },
    summary() { return request('GET', '/api/dashboard/summary'); },
    reserveProposalReference() { return request('POST', '/api/proposals/reference', {}); },
    listProposals() { return request('GET', '/api/proposals'); },
    getProposal(id) { return request('GET', '/api/proposals/' + encodeURIComponent(id)); },
    createProposal(payload) { return request('POST', '/api/proposals', payload); },
    updateProposal(id, payload) {
      return request('PUT', '/api/proposals/' + encodeURIComponent(id), payload);
    },
    deleteProposal(id) {
      return request('DELETE', '/api/proposals/' + encodeURIComponent(id));
    },
    duplicateProposal(id) {
      return request('POST', '/api/proposals/' + encodeURIComponent(id) + '/duplicate', {});
    },
    publishProposal(id, payload) {
      return request('POST', '/api/proposals/' + encodeURIComponent(id) + '/publish', payload || {});
    },
    listVersions(id) {
      return request('GET', '/api/proposals/' + encodeURIComponent(id) + '/versions');
    },
    listLinks(id) {
      return request('GET', '/api/proposals/' + encodeURIComponent(id) + '/links');
    },
    createLink(id, payload) {
      return request('POST', '/api/proposals/' + encodeURIComponent(id) + '/links', payload || {});
    },
    revokeLink(linkId) {
      return request('POST', '/api/links/' + encodeURIComponent(linkId) + '/revoke', {});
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
      return request('POST', '/api/proposals/' + encodeURIComponent(proposalId) + '/sends', payload || {});
    },
    updateSendState(sendId, state, note) {
      return request('POST', '/api/sends/' + encodeURIComponent(sendId) + '/state', {
        state: state,
        note: note || undefined
      });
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
      return request('POST', '/api/notifications/' + encodeURIComponent(id) + '/read', {});
    },
    markAllNotificationsRead() {
      return request('POST', '/api/notifications/read-all', {});
    },
    listActivity() {
      return request('GET', '/api/activity');
    },
    listTasks(status) {
      return request('GET', '/api/tasks' + (status ? ('?status=' + encodeURIComponent(status)) : ''));
    },
    createTask(payload) {
      return request('POST', '/api/tasks', payload || {});
    },
    updateTask(id, payload) {
      return request('PUT', '/api/tasks/' + encodeURIComponent(id), payload || {});
    },
    deleteTask(id) {
      return request('DELETE', '/api/tasks/' + encodeURIComponent(id));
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
      return request('PATCH', '/api/feedback/' + encodeURIComponent(key), { handled: !!handled });
    },
    deleteFeedback(key) {
      return request('DELETE', '/api/feedback/' + encodeURIComponent(key));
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
      return requestRaw('POST', '/api/gallery', buf, headers);
    },
    deleteGallery(id) {
      return request('DELETE', '/api/gallery/' + encodeURIComponent(id));
    },
    listTeam() {
      return request('GET', '/api/team/members');
    },
    /** role may be a power key (owner/sales/viewer) or 'custom'.
     *  roleCustom carries the typed title; it is sent only when non-empty so
     *  an older backend that ignores it keeps working. */
    setTeamDepartment(userId, department) {
      return request('POST', '/api/team/department', { userId, department: department || '' });
    },
    setTeamRole(userId, role, roleCustom, confirmPassword) {
      const body = { userId, role };
      if (roleCustom != null) body.roleCustom = String(roleCustom).trim();
      if (confirmPassword != null && confirmPassword !== '') {
        body.confirmPassword = String(confirmPassword);
      }
      return request('POST', '/api/team/role', body);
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
      return request('DELETE', '/api/team/members/' + encodeURIComponent(userId));
    },
    /** Reset a team member's password. Admin/manager only. */
    resetTeamPassword(userId, newPassword) {
      return request('POST', '/api/team/reset-password', { userId, newPassword });
    },
    /** Toggle full_access for a team member. Admin only. */
    setTeamAccess(userId, fullAccess) {
      return request('POST', '/api/team/access', { userId, fullAccess: !!fullAccess });
    },
    /** Get activity log entries. Admin/owner/manager only. */
    getActivity(limit) {
      return request('GET', '/api/activity?limit=' + (limit || 100));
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
      return request('POST', '/api/team/bulk', Object.assign({ userIds, action }, opts || {}));
    },
    /** Toggle the heart on the member card. One vote per member per member is
     *  enforced server-side by the unique pair, so the reply is the truth:
     *  the new count and whether this member is now counted. */
    toggleMemberLike(userId) {
      return request('POST', '/api/team/members/' + encodeURIComponent(userId) + '/like', {});
    },
    socialProviders() { return request('GET', '/api/auth/oauth/providers'); },
    catalogueStatus(fresh = false) { return request('GET', '/api/catalogue/status' + (fresh === true ? '?fresh=1' : ''), undefined, 20000); },
    equipmentCatalogue() { return request('GET', '/api/catalogue', undefined, 20000); },
    /* The worker mints a Drive token, downloads the workbook and writes the
       catalogue in one request. 60 s was shorter than a slow Drive day and
       turned a successful server sync into a "retry" on screen. */
    syncEquipmentCatalogue() { return request('POST', '/api/catalogue/sync', {}, 240000); },
    productCatalog() { return request('GET', '/api/catalog/products'); },
    syncProductCatalog() { return request('POST', '/api/catalog/products/sync', {}); },
    moduleCatalog() { return request('GET', '/api/catalog/products'); },
    syncModuleCatalog() { return request('POST', '/api/catalog/products/sync', {}); },
    startSocial(provider, link = false, currentPassword = '') { return request('POST', '/api/auth/oauth/' + encodeURIComponent(provider) + '/start', {link, currentPassword}); },
    phoneVerify(idToken) { return request('POST', '/api/auth/phone/verify', {idToken}); },
    /** Persist a session token returned by login/register/reset. */
    setSessionToken(token) {
      if (token) writeToken(token);
    },
    clearSession() { clearToken(); },
    /** Current session user or null (never throws for 401). */
    async currentUser() {
      try {
        const r = await this.me();
        return r && r.user ? r.user : null;
      } catch (err) {
        if (err && err.status === 401) return null;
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
})(typeof self !== 'undefined' ? self : this);
