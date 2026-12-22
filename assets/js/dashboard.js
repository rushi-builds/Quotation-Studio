/* ==========================================================================
   Quotation Studio — Staff Dashboard controller (Phase A)
   ========================================================================== */
'use strict';

(function () {
  const $ = (id) => document.getElementById(id);
  const api = window.PlatformAPI;

  let mode = 'login'; /* login | register | forgot | reset */
  let user = null;
  let loginAuth = null;

  let allProposals = [];
  let quotePage = 1;
  const QUOTE_PAGE_SIZE = 20;
  let toastTimer = null;

  const ROLE_LABEL = { admin: 'Admin', owner: 'Owner', manager: 'Manager', editor: 'Editor', sales: 'Editor', production: 'Editor', site_engineer: 'Editor', viewer: 'Viewer', custom: 'Custom' };
  const SERVER_ROLE_LABEL = { Admin: 'Admin', Owner: 'Owner', Manager: 'Manager', Editor: 'Editor', Sales: 'Editor', Production: 'Editor', 'Site Engineer': 'Editor', Viewer: 'Viewer', Custom: 'Custom' };
  function roleLabel(roleOrUser) {
    if (roleOrUser && typeof roleOrUser === 'object') {
      const rawRole = String(roleOrUser.role || '').toLowerCase();
      if (rawRole === 'custom' && roleOrUser.roleCustom) return roleOrUser.roleCustom;
      if (roleOrUser.roleLabel) return SERVER_ROLE_LABEL[roleOrUser.roleLabel] || roleOrUser.roleLabel;
      return roleLabel(roleOrUser.role);
    }
    const r = String(roleOrUser || '').toLowerCase();
    return ROLE_LABEL[r] || (roleOrUser || '—');
  }

  const STATUS_LABEL = {
    draft: 'Draft',
    internal_review: 'Internal review',
    ready: 'Ready',
    sent: 'Sent',
    viewed: 'Viewed',
    negotiation: 'Negotiation',
    accepted: 'Accepted',
    rejected: 'Rejected',
    expired: 'Expired',
    archived: 'Archived'
  };

  /* Staff pipeline: one honest step at a time. Terminal states have no "next". */
  const NEXT_STATUS = {
    draft: 'internal_review',
    internal_review: 'ready',
    ready: 'sent',
    sent: 'viewed',
    viewed: 'negotiation',
    negotiation: 'accepted'
  };

  const TOAST_ERR_RE = /(\bfail(?:ed)?\b|\bcould not\b|\bunavailable\b|\berror\b|\binvalid\b|\brequired\b|\benter a\b|\bplease enter\b|\bselect (?:a |at least)\b|\bcannot be empty\b|\bnothing to copy\b|\balready\b|\bask admin\b|\b(?:ask|contact) (?:your )?administrat(?:or|ion)\b|\bnot found\b|\blocked\b|\bmismatch\b|\bdo not match\b|\btoo large\b|\bno external launch\b|\bchanged while it was saving\b|\bwrong\b|\bincorrect\b)/i;

  function inferToastKind(msg) {
    const s = String(msg || '');
    if (TOAST_ERR_RE.test(s)) return 'err';
    return 'ok';
  }

  function toast(msg, kind) {
    const el = $('toast');
    if (!el) return;
    const resolved = kind === 'ok' || kind === 'err' || kind === 'info' ? kind : inferToastKind(msg);
    el.setAttribute('data-kind', resolved);
    el.textContent = msg;
    el.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('on'), resolved === 'err' ? 3600 : 3000);
  }

  function banner(type, msg) {
    const el = $('banner');
    if (!el) return;
    if (!msg) {
      el.className = 'banner';
      el.textContent = '';
      return;
    }
    el.className = 'banner on ' + (type || 'info');
    el.textContent = msg;
  }

  function parseStamp(iso) {
    if (!iso) return null;
    if (iso instanceof Date) return Number.isNaN(iso.getTime()) ? null : iso;
    let s = String(iso).trim();
    if (!s) return null;
    /* Normalize SQLite UTC strings ('YYYY-MM-DD HH:MM:SS') to strict ISO UTC
       so Safari and Chrome never misread UTC as local time (+5h30m drift). */
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(s)) {
      s = s.replace(' ', 'T') + 'Z';
    }
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function fmtDate(iso) {
    const d = parseStamp(iso);
    if (!d) return '—';
    const datePart = d.toLocaleDateString('en-GB', {
      day: '2-digit', month: 'short', year: 'numeric'
    });
    const timePart = d.toLocaleTimeString('en-US', {
      hour: '2-digit', minute: '2-digit', hour12: true
    });
    return datePart + ', ' + timePart;
  }

  function badge(status) {
    const s = status || 'draft';
    const label = STATUS_LABEL[s] || s;
    return '<span class="badge ' + escapeHtml(s) + '">' + escapeHtml(label) + '</span>';
  }

  function escapeHtml(v) {
    return String(v ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  /* Capability helpers. The server sends canWrite / canManageTeam on the
     signed-in user, computed from EFFECTIVE powers (a designated ADMIN_EMAIL
     login satisfies both even when its stored role is `viewer`), so the UI
     never re-derives them from a role string. The fallbacks only apply to an
     older backend that does not send the flags yet. */
  function arsPerm(key) {
    if (!user) return undefined;
    const map = user.permissions || user.capabilities;
    return map && typeof map[key] === 'boolean' ? map[key] : undefined;
  }
  function canEdit() {
    if (!user) return false;
    const p = arsPerm('quotationsWrite');
    if (p !== undefined) return p;
    return user.canWrite != null ? !!user.canWrite : user.role !== 'viewer';
  }
  function canExportShare() {
    if (!user) return false;
    const p = arsPerm('exportShare');
    return p !== undefined ? p : canEdit();
  }
  function canAmcSitesWrite() {
    if (!user) return false;
    const p = arsPerm('amcSitesWrite');
    if (p !== undefined) return p;
    const legacy = arsPerm('amcWrite');
    return legacy !== undefined ? legacy : canEdit();
  }
  function canAmcTasksAssign() {
    if (!user) return false;
    const p = arsPerm('amcTasksAssign');
    if (p !== undefined) return p;
    const legacy = arsPerm('amcWrite');
    return legacy !== undefined ? legacy : canEdit();
  }
  function canAmcWorkRecord() {
    if (!user) return false;
    const p = arsPerm('amcWorkRecord');
    if (p !== undefined) return p;
    const legacy = arsPerm('amcWrite');
    return legacy !== undefined ? legacy : canEdit();
  }
  function canAmcWrite() {
    return canAmcSitesWrite();
  }
  function canAmcDelete() {
    if (!user) return false;
    const r = String(user.role || '').toLowerCase();
    return !!(user.isAdmin || r === 'admin' || r === 'owner' || r === 'manager' || canAmcSitesWrite());
  }
  function canGalleryWrite() {
    if (!user) return false;
    const p = arsPerm('galleryWrite');
    return p !== undefined ? p : canEdit();
  }
  function canAnalytics() {
    if (!user) return false;
    const p = arsPerm('analytics');
    if (p !== undefined) return p;
    return String(user.role || '').toLowerCase() !== 'viewer';
  }
  function canManage() {
    if (!user) return false;
    const r = String(user.role || '').toLowerCase();
    const isAdminOrOwner = !!(user.isAdmin || r === 'admin' || r === 'owner');
    if (isAdminOrOwner) return user.canManageTeam != null ? !!user.canManageTeam : true;
    return arsPerm('teamAccess') === true;
  }
  function isOwnerOrAdmin() {
    if (!user) return false;
    const r = String(user.role || '').toLowerCase();
    return !!(user.isAdmin || r === 'admin' || r === 'owner');
  }

  function avatarInnerHtml(entity, fallbackChar) {
    const initial = escapeHtml((String((entity && (entity.name || entity.userName)) || fallbackChar || 'U').trim().charAt(0) || 'U').toUpperCase());
    if (entity && (entity.hasPhoto || entity.photoUrl)) {
      const url = entity.photoUrl
        ? entity.photoUrl
        : ('/api/avatar/' + encodeURIComponent(entity.id) + (entity.photoAt ? '?v=' + encodeURIComponent(entity.photoAt) : ''));
      return '<img class="av-img" src="' + escapeHtml(url) + '" alt="" onerror="this.remove()"><span>' + initial + '</span>';
    }
    return initial;
  }

  function applyDashboardTheme(themeVal) {
    if (!['light', 'dark', 'system'].includes(themeVal)) return;
    const sel = $('dashboardTheme');
    if (sel && sel.value !== themeVal) {
      sel.value = themeVal;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function isSystemAdminUser(u) {
    if (!u) return false;
    if (u.isSystemAdmin != null) return !!u.isSystemAdmin;
    return !!u.isAdmin;
  }

  function isPrivilegedRoleTarget(role, customTitle) {
    const r = String(role || '').trim().toLowerCase().replace(/\s+/g, '_');
    const c = String(customTitle || '').trim().toLowerCase().replace(/\s+/g, '_');
    return r === 'owner' || r === 'admin' || c === 'owner' || c === 'admin';
  }

  function privilegedRoleLabel(role, customTitle) {
    const r = String(role || '').trim().toLowerCase().replace(/\s+/g, '_');
    const c = String(customTitle || '').trim().toLowerCase().replace(/\s+/g, '_');
    return (r === 'admin' || c === 'admin') ? 'Admin' : 'Owner';
  }

  /* Prompts for the actor's account password in #roleAuthDialog (3 attempts max
     before 15-min server lock) whenever assigning or changing a role to Owner
     or Admin — even when the actor is Admin or Owner. */
  async function runWithRolePassword(role, actionFn, contextSub, customTitle) {
    if (!isPrivilegedRoleTarget(role, customTitle)) {
      const result = await actionFn(undefined);
      return { ok: true, result };
    }

    const dlg = $('roleAuthDialog');
    if (!dlg) {
      const pw = window.prompt(contextSub || 'Enter your password to assign Owner or Admin role:');
      if (pw == null) return { ok: false, cancelled: true };
      const result = await actionFn(pw);
      return { ok: true, result };
    }

    let status = { locked: false, attemptsRemaining: 3, retryAfter: 0 };
    try {
      if (api && typeof api.roleAuthStatus === 'function') {
        status = await api.roleAuthStatus();
      }
    } catch (_) {}

    const subEl = $('raSub');
    const badgeEl = $('raAttemptsBadge');
    const inputRow = $('raInputRow');
    const pwEl = $('raPassword');
    const noteEl = $('raNote');
    const confirmBtn = $('raConfirm');
    const cancelBtn = $('raCancel');
    const closeBtn = $('raClose');

    const renderAttempts = (remaining, locked, retryAfter) => {
      if (badgeEl) {
        if (locked) {
          badgeEl.textContent = 'Locked';
          badgeEl.className = 'ra-attempts-badge is-locked';
        } else {
          const n = Math.max(0, Number(remaining ?? 3));
          badgeEl.textContent = n === 1 ? '1 attempt left' : (n + ' attempts left');
          badgeEl.className = 'ra-attempts-badge' + (n <= 1 ? ' is-warn' : '');
        }
      }
      if (inputRow) inputRow.hidden = !!locked;
      if (confirmBtn) {
        confirmBtn.hidden = !!locked;
        confirmBtn.disabled = !!locked;
        confirmBtn.textContent = 'Verify & continue';
      }
      if (cancelBtn) cancelBtn.textContent = locked ? 'Close' : 'Cancel';
      if (locked && noteEl && !noteEl.textContent) {
        const mins = Math.max(1, Math.ceil((retryAfter || 900) / 60));
        noteEl.textContent = 'Too many failed password attempts. Assigning Owner/Admin is locked for ' + mins + ' minute(s).';
      }
    };

    if (subEl) {
      subEl.textContent = contextSub || 'Enter the role authorization password to assign Owner or Admin.';
    }
    if (pwEl) pwEl.value = '';
    if (noteEl) noteEl.textContent = '';
    let isLocked = !!(status && status.locked);
    renderAttempts(status ? status.attemptsRemaining : 3, isLocked, status ? status.retryAfter : 0);

    return new Promise((resolve, reject) => {
      let done = false;
      let busy = false;
      const cleanup = () => {
        dlg.removeEventListener('cancel', onCancel);
        if (cancelBtn) cancelBtn.removeEventListener('click', onCancel);
        if (closeBtn) closeBtn.removeEventListener('click', onCancel);
        if (confirmBtn) confirmBtn.removeEventListener('click', onSubmit);
        if (pwEl) pwEl.removeEventListener('keydown', onKey);
      };
      const finish = (outcome) => {
        if (done) return;
        done = true;
        cleanup();
        closeDialog('roleAuthDialog');
        if (pwEl) pwEl.value = '';
        resolve(outcome);
      };
      const failOut = (err) => {
        if (done) return;
        done = true;
        cleanup();
        closeDialog('roleAuthDialog');
        if (pwEl) pwEl.value = '';
        reject(err);
      };
      const onCancel = (e) => {
        if (e && e.preventDefault) e.preventDefault();
        if (busy) return;
        finish({ ok: false, cancelled: !isLocked, locked: isLocked });
      };
      const onKey = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          onSubmit();
        }
      };
      const onSubmit = async () => {
        if (busy || isLocked) return;
        const pw = pwEl ? pwEl.value : '';
        if (!pw) {
          if (noteEl) noteEl.textContent = 'Enter the role authorization password.';
          if (pwEl) pwEl.focus();
          return;
        }
        busy = true;
        if (confirmBtn) {
          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Verifying…';
        }
        if (noteEl) noteEl.textContent = '';
        try {
          const result = await actionFn(pw);
          busy = false;
          finish({ ok: true, result });
        } catch (err) {
          busy = false;
          const data = err && err.data ? err.data : {};
          if (err && err.status === 423 || data.code === 'ROLE_AUTH_LOCKED' || data.locked) {
            isLocked = true;
            if (noteEl) noteEl.textContent = err.message || 'Locked after 3 failed password attempts.';
            renderAttempts(0, true, data.retryAfter);
            return;
          }
          if (err && err.status === 403 && data.code === 'ROLE_AUTH_INVALID') {
            if (noteEl) noteEl.textContent = err.message || 'Incorrect password.';
            renderAttempts(data.attemptsRemaining != null ? data.attemptsRemaining : 1, false, 0);
            if (pwEl) {
              pwEl.value = '';
              pwEl.focus();
            }
            return;
          }
          failOut(err);
        }
      };

      dlg.addEventListener('cancel', onCancel);
      if (cancelBtn) cancelBtn.addEventListener('click', onCancel);
      if (closeBtn) closeBtn.addEventListener('click', onCancel);
      if (confirmBtn) confirmBtn.addEventListener('click', onSubmit);
      if (pwEl) pwEl.addEventListener('keydown', onKey);

      if (typeof dlg.showModal === 'function') {
        try { dlg.showModal(); } catch (_) { dlg.setAttribute('open', ''); }
      } else {
        dlg.setAttribute('open', '');
      }
      if (!isLocked && pwEl) {
        setTimeout(() => { try { pwEl.focus(); } catch (_) {} }, 0);
      }
    });
  }
  const POWER_LABEL = { admin: 'Admin', owner: 'Owner', manager: 'Manager', editor: 'Editor', sales: 'Editor', production: 'Editor', site_engineer: 'Editor', viewer: 'Viewer' };
  function storedPowerWord(m) {
    if (m && m.power) return m.power;
    const r = String((m && m.role) || '').toLowerCase();
    if (r === 'admin') return 'admin';
    if (r === 'owner') return 'owner';
    if (r === 'manager') return 'manager';
    if (r === 'production') return 'production';
    if (r === 'site_engineer') return 'site_engineer';
    if (r === 'viewer') return 'viewer';
    return 'sales';
  }
  function powerLabel(p) { return POWER_LABEL[String(p || '').toLowerCase()] || 'Member'; }
  function emptyState(title, detail, icon = '◇') {
    return '<div class="hempty"><span class="empty-icon" aria-hidden="true">' + icon + '</span><strong>' + escapeHtml(title) + '</strong>' + escapeHtml(detail || '') + '</div>';
  }
  /* ---------- auth UI ---------- */
  function clearAuthMessages() {
    if ($('authError')) {
      $('authError').classList.remove('on');
      $('authError').textContent = '';
    }
    if ($('authOk')) {
      $('authOk').style.display = 'none';
      $('authOk').textContent = '';
    }
  }

  function showAuthOk(msg) {
    const el = $('authOk');
    if (!el) return;
    el.style.display = msg ? 'block' : 'none';
    el.className = 'banner on ok';
    el.textContent = msg || '';
  }

  function setAuthMode(next) {
    if (loginAuth) loginAuth.setMode(next);
    else mode = next;
  }

  function showAuthError(msg) {
    if (loginAuth) loginAuth.showError(msg);
    else {
      const el = $('authError');
      if (!el) return;
      el.textContent = msg || 'Something went wrong';
      el.classList.add('on');
    }
  }

  function showApp() {
    if (loginAuth) loginAuth.hide();
    else $('authScreen').style.display = 'none';
    $('dash').classList.add('on');
    document.dispatchEvent(new CustomEvent('qs:session'));
    if ($('userName')) $('userName').textContent = user.name || 'User';
    if ($('userEmail')) $('userEmail').textContent = user.email || '';
    if ($('chipName')) {
      const chipFallback = { Editor: 'Sales', Sales: 'Sales', Production: 'Production', 'Site Engineer': 'Site Engineer', Viewer: 'Engineer' };
      const dept = String(user.department || '').trim();
      const custom = String(user.roleCustom || '').trim();
      const isAdmin = !!(user.isAdmin || String(user.role || '').toLowerCase() === 'admin');
      $('chipName').textContent = user.name || 'User';
      if ($('chipRole')) {
        $('chipRole').textContent = isAdmin
          ? (dept ? (/^(super\s*admin|admin)$/i.test(dept) ? dept : 'Admin · ' + dept) : (custom || 'Admin'))
          : (dept || custom || chipFallback[user.roleLabel] || user.roleLabel || user.role || '');
      }
      if ($('userAv')) $('userAv').innerHTML = avatarInnerHtml(user, 'U');
      if ($('menuUserAv')) $('menuUserAv').innerHTML = avatarInnerHtml(user, 'U');
      if ($('menuUserEmail')) $('menuUserEmail').textContent = user.email || '';
      if ($('userMenuTeam')) $('userMenuTeam').hidden = !canManage();
    }
    if ($('profileSymbolAvatar')) {
      $('profileSymbolAvatar').innerHTML = user.hasPhoto ? avatarInnerHtml(user, '◎') : '◎';
      $('profileSymbolAvatar').classList.toggle('has-photo', !!user.hasPhoto);
    }
    if ($('btnRemovePhoto')) $('btnRemovePhoto').hidden = !user.hasPhoto;
    $('settingsName').textContent = user.name || '—';
    $('settingsEmail').textContent = user.email || '—';
    if ($('settingsDept')) {
      if (user.department) {
        $('settingsDept').innerHTML = deptBadgeHtml(user.department);
        $('settingsDept').hidden = false;
      } else {
        $('settingsDept').innerHTML = '';
        $('settingsDept').hidden = true;
      }
    }
    if ($('settingsRole')) {
      $('settingsRole').textContent = roleLabel(user);
    }
    if ($('settingsSince')) $('settingsSince').textContent = memberSince(user);
    wireRolePencil();
    wireProfileRoleControls();
    wireAddMember();
    wireResetPassword();
    wireBulkActions();
    wireAdminPanels();
    wireAmcHandlers();
    wireArsHandlers();
    wireAvatarCropper();
    wireProfileExtras();
    wireSecurityExtras();
    wireThemeCloudSync();
    /* Show/hide the Add Member button based on management permission. */
    if ($('btnAddMember')) $('btnAddMember').hidden = !canManage();
    /* Own pencil stays visible for everyone; only the affordance changes. */
    if ($('btnRoleEdit')) {
      const mine = canManage();
      $('btnRoleEdit').title = mine ? 'Edit role & department' : 'Contact your administrator to update it';
      $('btnRoleEdit').setAttribute('aria-label', mine ? 'Edit role & department' : 'Contact your administrator to update it');
      $('btnRoleEdit').classList.toggle('is-locked', !mine);
    }
    if ($('profileName')) $('profileName').value = user.name || '';
    if ($('profilePhone')) $('profilePhone').value = user.phone || '';
    syncProfileRoleFields();
    if ($('profileInstagram')) $('profileInstagram').value = user.instagram || '';
    if ($('profileLinkedin')) $('profileLinkedin').value = user.linkedin || '';
    if ($('profileCustom')) $('profileCustom').value = user.custom || '';
    if ($('profileThemeSelect')) $('profileThemeSelect').value = user.theme || '';
    if (user.theme && ['light', 'dark', 'system'].includes(user.theme)) {
      applyDashboardTheme(user.theme);
    }
    syncProfileMailControls();
    renderProfileAccessCard();
    refreshProfileNudge();
    if ($('profileSaveMsg')) $('profileSaveMsg').textContent = '';
    if ($('currPassword')) $('currPassword').value = '';
    if ($('newPassword')) $('newPassword').value = '';
    if ($('newPassword2')) $('newPassword2').value = '';
    if ($('passwordChangeMsg')) $('passwordChangeMsg').textContent = '';
    const hour = new Date().getHours();
    const greet = hour < 5 ? 'Good night' : hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : hour < 21 ? 'Good evening' : 'Good night';
    $('homeGreeting').textContent = greet + ', ' + (user.name || 'there').split(' ')[0] + '.';
    ['btnNewFromHome','btnNewProposal','btnNewFollowup','btnSaveDriveProposalsFolder'].forEach(id => { if ($(id)) { $(id).disabled = !canEdit(); $(id).title = canEdit() ? '' : 'Your role is read-only'; } });
    ['btnPublish','btnCreateExtraLink','btnSendPrepare'].forEach(id => { if ($(id)) { $(id).disabled = !canExportShare(); $(id).title = canExportShare() ? '' : 'Export & Share is restricted'; } });
    if ($('btnGalleryUpload')) { $('btnGalleryUpload').disabled = !canGalleryWrite(); $('btnGalleryUpload').title = canGalleryWrite() ? '' : 'Gallery upload is restricted'; }
    if ($('btnToggleGalleryUpload')) { $('btnToggleGalleryUpload').hidden = !canGalleryWrite(); }
    if ($('btnAmcAdd')) { $('btnAmcAdd').hidden = !canAmcSitesWrite(); }
    if ($('btnAmcAssignTask')) { $('btnAmcAssignTask').hidden = !canAmcTasksAssign(); }
    if ($('amcSyncSplit')) { $('amcSyncSplit').hidden = !canAmcSitesWrite() || (amcExcelSync ? !amcExcelSync.configured : false); }
    if ($('navSales')) $('navSales').hidden = !canAnalytics();
    if ($('quoteSubtabReports')) $('quoteSubtabReports').hidden = !canAnalytics();
    if ($('quoteSubtabShare')) $('quoteSubtabShare').hidden = !canExportShare();
    void syncSidebarBuildVersion();
  }

  function showAuth() {
    /* No session — back to the sign-in page. */
    user = null;
    location.href = 'index.html';
  }

  /* The one-time first-sign-in nudge. It reads `profile_done`, which the
     server flips the first time the member saves Settings → Profile: a display
     flag that appears in no gate, so showing or hiding it grants nothing. */
  function refreshProfileNudge() {
    const el = $('profileNudge');
    if (!el) return;
    el.hidden = !user || !!user.profileDone;
  }

  /* One English confirmation modal, used wherever a change deserves a pause.
     It resolves true only on the confirming click, so nothing is written and
     nothing is sent until the second one. Falls back to the native prompt only
     if the browser has no <dialog>, which no supported browser lacks. */
  function confirmDialog(opts) {
    const o = opts || {};
    const dlg = $('confirmBox');
    if (!dlg) return Promise.resolve(window.confirm(o.body || 'Are you sure?'));
    return new Promise((resolve) => {
      const set = (id, val) => { const el = $(id); if (el) el.textContent = val; };
      set('cfTitle', o.title || 'Are you sure?');
      set('cfBody', o.body || '');
      set('cfOk', o.confirm || 'Confirm');
      set('cfCancel', o.cancel || 'Cancel');
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        dlg.onclose = null;
        closeDialog('confirmBox');
        resolve(val);
      };
      const ok = $('cfOk');
      const cancel = $('cfCancel');
      if (ok) {
        ok.onclick = () => done(true);
        ok.focus();
      }
      if (cancel) cancel.onclick = () => done(false);
      dlg.onclose = () => done(false);
      if (typeof dlg.showModal === 'function') dlg.showModal();
      else dlg.setAttribute('open', '');
    });
  }

  /* ---------- smooth KPI card count-up ---------- */
  const CARD_NUMBER_SELECTOR = [
    '#homeBody .kpi2 span b',
    '#homeBody .prow > b.pn',
    '#homeBody .cmd-sig-pill b',
    '#adminStatsWidget .stat-value',
    '#propStats .quote-kpi-val',
    '#propStats .chip b',
    '#amcKpis .amc-kpi strong',
    '#panel-reports .report-metric strong',
    '#repEngagement .engagement-tile strong',
    '#feedbackStats .fb-stat strong'
  ].join(', ');
  const activeCardRafs = new WeakMap();
  const cardSeenValues = new Map();

  function shouldSkipCountAnimation() {
    try {
      if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return true;
      const nav = window.navigator || {};
      if (nav.webdriver) return true;
      if (/jsdom|headlesschrome/i.test(String(nav.userAgent || ''))) return true;
      if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return true;
      return false;
    } catch (_) { return true; }
  }

  function parseCardNumber(raw) {
    const text = String(raw == null ? '' : raw).trim();
    if (!text || text === '—' || text === '-' || text === '!') return null;
    const m = text.match(/^(₹\s*|[+-])?(\d[\d,]*(?:\.\d+)?)(\s*(?:Cr|L|k|K|%|\/5|\+))?$/);
    if (!m) return null;
    const prefix = m[1] || '';
    const numStr = m[2];
    const suffix = m[3] || '';
    const clean = numStr.replace(/,/g, '');
    const value = Number(clean);
    if (!Number.isFinite(value)) return null;
    const dotIdx = clean.indexOf('.');
    const decimals = dotIdx >= 0 ? (clean.length - dotIdx - 1) : 0;
    const indian = numStr.includes(',') || (prefix.indexOf('₹') !== -1 && decimals === 0 && value >= 1000);
    return { prefix, value, decimals, indian, suffix, finalText: text };
  }

  function formatCardStep(parsed, current) {
    const v = parsed.decimals > 0
      ? Number(current.toFixed(parsed.decimals))
      : Math.round(current);
    let numPart;
    if (parsed.decimals > 0) numPart = v.toFixed(parsed.decimals);
    else if (parsed.indian) numPart = Math.round(v).toLocaleString('en-IN');
    else numPart = String(Math.round(v));
    return parsed.prefix + numPart + parsed.suffix;
  }

  function cardKeyFor(el, idx, panelId) {
    if (el.id) return panelId + '|#' + el.id;
    const p = el.parentElement;
    const lbl = p && p.querySelector('i, span, small');
    return panelId + '|' + idx + '|' + (lbl ? lbl.textContent.trim().slice(0, 36) : '');
  }

  function resetPanelCardMemory(panelId) {
    if (!panelId) return;
    const prefix = panelId + '|';
    for (const k of Array.from(cardSeenValues.keys())) {
      if (k.startsWith(prefix)) cardSeenValues.delete(k);
    }
  }

  function animateCards(root, opts) {
    if (shouldSkipCountAnimation()) return;
    const scopeEl = root || document;
    if (!scopeEl || typeof scopeEl.querySelectorAll !== 'function') return;
    const panelEl = scopeEl.classList && scopeEl.classList.contains('panel')
      ? scopeEl
      : (typeof scopeEl.closest === 'function' ? scopeEl.closest('.panel') : null);
    if (panelEl && !panelEl.classList.contains('on')) return;
    const panelId = (panelEl && panelEl.id) || (scopeEl.id || 'dash');
    const replay = !!(opts && opts.replay);
    const nodes = scopeEl.matches && scopeEl.matches(CARD_NUMBER_SELECTOR)
      ? [scopeEl]
      : Array.from(scopeEl.querySelectorAll(CARD_NUMBER_SELECTOR));
    if (!nodes.length) return;
    const nowPerf = (typeof window.performance !== 'undefined' && window.performance.now) ? () => window.performance.now() : () => Date.now();
    const raf = window.requestAnimationFrame.bind(window);
    const caf = typeof window.cancelAnimationFrame === 'function' ? window.cancelAnimationFrame.bind(window) : () => {};

    nodes.forEach((el, idx) => {
      const running = activeCardRafs.get(el);
      let rawText = el.textContent;
      if (running) {
        if (rawText === running.lastFrameText) rawText = running.finalText;
        caf(running.id);
        activeCardRafs.delete(el);
      }
      const parsed = parseCardNumber(rawText);
      const key = cardKeyFor(el, idx, panelId);
      if (!parsed) {
        cardSeenValues.delete(key);
        return;
      }
      const prevEntry = cardSeenValues.get(key);
      if (!replay && prevEntry && prevEntry.finalText === parsed.finalText) {
        el.textContent = parsed.finalText;
        return;
      }
      const startVal = (!replay && prevEntry && Number.isFinite(prevEntry.value) && prevEntry.prefix === parsed.prefix && prevEntry.suffix === parsed.suffix)
        ? prevEntry.value
        : 0;
      cardSeenValues.set(key, parsed);
      const diff = parsed.value - startVal;
      if (Math.abs(diff) < (parsed.decimals > 0 ? Math.pow(10, -parsed.decimals) : 1)) {
        el.textContent = parsed.finalText;
        return;
      }
      const absDiff = Math.abs(diff);
      const smallInt = parsed.decimals === 0 && absDiff <= 20;
      const duration = smallInt
        ? (absDiff <= 2 ? 520 + absDiff * 80 : Math.min(1080, Math.max(760, 480 + absDiff * 48)))
        : 1120;
      const t0 = nowPerf();
      const firstText = formatCardStep(parsed, startVal);
      const state = { id: 0, finalText: parsed.finalText, lastFrameText: firstText };
      el.textContent = firstText;
      const tick = (ts) => {
        const elapsed = Math.max(0, (typeof ts === 'number' ? ts : nowPerf()) - t0);
        const t = Math.min(1, elapsed / duration);
        if (t >= 1 || !el.isConnected) {
          if (el.isConnected) el.textContent = parsed.finalText;
          activeCardRafs.delete(el);
          return;
        }
        const eased = smallInt ? (1 - Math.pow(1 - t, 2.4)) : (1 - Math.pow(1 - t, 3.2));
        const nextText = formatCardStep(parsed, startVal + diff * eased);
        if (nextText !== state.lastFrameText) {
          state.lastFrameText = nextText;
          el.textContent = nextText;
        }
        state.id = raf(tick);
      };
      state.id = raf(tick);
      activeCardRafs.set(el, state);
    });
  }

  /* ---------- navigation ---------- */
  let lastLaunch = null, lastSendId = null, lastSendChannel = null;
  let amcLoadedOnce = false;

  const PAGE_LABELS = {home:'Overview',proposals:'Quotations',amc:'AMC & Maintenance',tasks:'Tasks',activity:'Customer activity',feedback:'Feedback',send:'Sharing',publish:'Sharing',gallery:'Project gallery',finance:'Finance & Billing','exec-reports':'Reports',reports:'Quotations · Analytics',sales:'Sales & CRM',settings:'Settings'};
  const QUOTATIONS_GROUP_PANELS = new Set(['proposals', 'activity', 'feedback', 'send', 'publish', 'reports']);
  function syncQuotationsSubtabs(activePanel) {
    const bar = $('quotationsSubtabs');
    if (!bar) return;
    const inGroup = QUOTATIONS_GROUP_PANELS.has(activePanel);
    bar.hidden = !inGroup;
    if (!inGroup) return;
    const normalized = activePanel === 'publish' ? 'send' : activePanel;
    bar.querySelectorAll('[data-quote-subtab]').forEach((btn) => {
      const target = btn.getAttribute('data-quote-subtab');
      const on = target === normalized;
      btn.classList.toggle('on', on);
      if (btn.getAttribute('role') === 'tab') btn.setAttribute('aria-selected', String(on));
    });
  }
  let _inShowSettings = false;
  function showPanel(name, preferId) {
    if (name === 'settings' && !_inShowSettings) {
      return showSettings('profile');
    }
    if (!$('panel-' + name)) return;
    banner(null);
    if ($('currentPage')) $('currentPage').textContent = PAGE_LABELS[name] || name;
    if ($('dash').classList.contains('nav-open') && $('dashboardSidebar')?.contains(document.activeElement)) $('btnMenu')?.focus();
    $('dash').classList.remove('nav-open');
    if ($('btnMenu')) $('btnMenu').setAttribute('aria-expanded','false');
    if ($('sidebarBackdrop')) $('sidebarBackdrop').hidden = true;
    if (typeof window.scrollTo === 'function' && !/jsdom/i.test(navigator.userAgent || '')) window.scrollTo(0, 0);
    document.querySelector('.main')?.scrollTo?.(0, 0);
    if (preferId && name === 'send') fillSendSelect(preferId);
    if (preferId && name === 'publish') fillPublishSelect(preferId);
    try { history.replaceState(null, '', '/' + (name === 'gallery' ? 'project-gallery' : name === 'exec-reports' ? 'reports-hub' : name)); } catch (e) {}
    document.querySelectorAll('.panel').forEach((p) => p.classList.remove('on'));
    const sideActive = QUOTATIONS_GROUP_PANELS.has(name) ? 'proposals' : name;
    document.querySelectorAll('.nav-item[data-panel]').forEach((n) => {
      const dp = n.getAttribute('data-panel');
      n.classList.toggle('on', dp === sideActive || dp === (name === 'publish' ? 'send' : name));
    });
    document.querySelectorAll('.nav-item[data-settings-nav]').forEach((n) => n.classList.remove('on'));
    const panel = $('panel-' + name);
    if (panel) {
      panel.classList.add('on');
    }
    syncQuotationsSubtabs(name);
    const selected = document.querySelector('.nav-item.on');
    if (selected && selected.closest('details')) selected.closest('details').open = true;
    if (name === 'proposals') { renderPropTable(); renderPropStats(); }
    if (name === 'amc') {
      if (amcLoadedOnce) renderAmcSummary(amcSummary);
      refreshAmcPanel();
    }
    if (name === 'home') {
      renderHome();
      if (panel) animateCards(panel, { replay: false });
      if (canManage()) loadAdminStats();
    }
    if (name === 'sales') {
      refreshCrmPanel();
    }
    if (name === 'finance') {
      refreshFinancePanel();
    }
    if (name === 'exec-reports') {
      refreshExecReportsPanel();
    }
    if (name === 'gallery') refreshGalleryPanel();
    if (name === 'publish') refreshPublishPanel();
    if (name === 'send') refreshSendPanel();
    if (name === 'activity') refreshActivityPanel();
    if (name === 'tasks') refreshTasksPanel();
    if (name === 'feedback' && window.QSFeedback) window.QSFeedback.open();
    if (name === 'reports') refreshReportsPanel();
    if (name === 'settings') {
      refreshHealth();
      if (canManage()) refreshTeamPanel();
    }
  }

  // One Settings router, shared by the sidebar and direct links.
  function showSettings(section = 'profile', focus = false) {
    const buttons = [...document.querySelectorAll('[data-settings]')];
    if (!buttons.some(b => b.dataset.settings === section && !b.hidden)) section = 'profile';
    const adminMode = section === 'team' || section === 'activity' || section === 'sessions';
    const sp = $('panel-settings');
    if (sp) sp.setAttribute('data-mode', adminMode ? 'admin' : 'settings');
    if ($('settingsEyebrow')) $('settingsEyebrow').textContent = adminMode ? 'ADMINISTRATION' : 'MAKE YOURSELF AT HOME';
    if ($('settingsHeading')) $('settingsHeading').textContent = adminMode ? 'Users & roles' : 'Settings';
    if ($('settingsSub')) {
      $('settingsSub').textContent = adminMode
        ? 'Manage team members, roles, EPC departments, access control, audit log and active sessions.'
        : 'Your profile, security and connected workspace tools.';
    }
    _inShowSettings = true;
    try {
      showPanel('settings');
    } finally {
      _inShowSettings = false;
    }
    try { history.replaceState(null, '', adminMode ? '/users' : '/settings'); } catch (e) {}
    if ($('currentPage')) {
      $('currentPage').textContent = adminMode
        ? (section === 'activity' ? 'Activity Log' : section === 'sessions' ? 'Active Sessions' : 'Users & roles')
        : 'Settings';
    }
    buttons.forEach(b => {
      const selected = b.dataset.settings === section;
      b.classList.toggle('selected', selected);
      if (selected) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    document.querySelectorAll('[data-settings-section]').forEach(n => { n.hidden = n.dataset.settingsSection !== section; });
    const navMatch = [...document.querySelectorAll('.nav-item[data-settings-nav]')].find((n) => !n.hidden && n.getAttribute('data-settings-nav') === section);
    document.querySelectorAll('.nav-item[data-settings-nav]').forEach((n) => n.classList.toggle('on', n === navMatch));
    const settingsNav = document.querySelector('.nav-item[data-panel="settings"]');
    if (settingsNav) settingsNav.classList.toggle('on', !adminMode);
    if (navMatch && navMatch.closest('details')) navMatch.closest('details').open = true;
    if (section === 'profile') {
      renderProfileAccessCard();
    }
    if (section === 'security') {
      loadMySessions();
    }
    if (section === 'team' && canManage()) {
      refreshTeamPanel();
      if ($('teamTabArs')?.classList.contains('on')) refreshArsPanel();
      loadAccessRequests();
    }
    if (section === 'activity' && canManage()) loadActivityLog();
    if (section === 'sessions' && canManage()) loadSessions();
    if (focus) document.querySelector('[data-settings-section="' + section + '"] h2')?.focus();
    document.dispatchEvent(new CustomEvent('qs:settings',{detail:section}));
  }

  const EVENT_LABELS = {
    version_published: 'Version published',
    published: 'Version published',
    link_opened: 'Link opened',
    suspected_prefetch: 'Suspected link preview / bot',
    pdf_download_requested: 'PDF download requested',
    survey_requested: 'Survey / review requested',
    proposal_feedback: 'Customer proposal feedback',
    link_revoked: 'Link revoked',
    interest_recorded: 'Interest recorded',
    section_view: 'Section viewed',
    share_clicked: 'Share flow started',
    send_drafted: 'Send drafted',
    send_state_cancelled: 'Send cancelled',
    send_state_failed: 'Send failed',
    send_state_share_clicked: 'Share opened'
  };

  function orderedActivity(rows) {
    const seen = new Set();
    return (Array.isArray(rows) ? rows : []).filter(Boolean).slice()
      .sort((a,b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))
      .filter(row => { if (!row.id) return true; if (seen.has(row.id)) return false; seen.add(row.id); return true; });
  }
  let activityLoad = 0;
  async function refreshActivityPanel() {
    const requestId = ++activityLoad;
    const [notes, act] = await Promise.allSettled([api.listNotifications(), api.listActivity()]);
    if (requestId !== activityLoad) return;
    if (notes.status === 'fulfilled') {
      const unread = notes.value?.unread || 0;
      if ($('notifUnreadLabel')) $('notifUnreadLabel').textContent = unread + ' unread';
      if ($('kpiUnread')) $('kpiUnread').textContent = String(unread);
      renderNotifications(orderedActivity(notes.value?.notifications));
    } else {
      if ($('notifUnreadLabel')) $('notifUnreadLabel').textContent = 'Unavailable';
      $('notifBody').innerHTML = '<div class="hempty" role="status">Notifications unavailable. <button type="button" class="text-link" data-activity-retry>Retry</button></div>';
    }
    if (act.status === 'fulfilled') renderActivity(orderedActivity(act.value?.activity || act.value?.events));
    else $('activityBody').innerHTML = '<div class="hempty" role="status">Activity unavailable. <button type="button" class="text-link" data-activity-retry>Retry</button></div>';
    document.querySelectorAll('[data-activity-retry]').forEach(button => button.addEventListener('click', refreshActivityPanel));
  }

  function renderNotifications(rows) {
    const body = $('notifBody'); if (!body) return;
    body.innerHTML = rows.length ? rows.map(n => '<article class="notification-item ' + (n.unread ? 'unread' : '') + '"><span class="activity-dot" aria-hidden="true"></span><div class="notification-copy"><h3>' + escapeHtml(n.title) + '</h3><p>' + escapeHtml(n.body || '') + '</p><small>' + escapeHtml(fmtDate(n.createdAt)) + '</small></div>' + (n.kind==='access_request' ? '<button type="button" class="text-link" data-workspace-access>Review access</button>' : n.unread ? '<button type="button" class="text-link" data-read="' + escapeHtml(n.id) + '">Mark read</button>' : '') + '</article>').join('') : emptyState('You’re all caught up.','New notifications will appear here.','✓');
    body.querySelectorAll('[data-read]').forEach(btn => btn.addEventListener('click',async()=>{
      btn.disabled=true;try { await api.markNotificationRead(btn.dataset.read); toast('Marked as read', 'ok'); await refreshActivityPanel(); await refreshAll(); } catch(err) { toast(err.message || 'Could not mark read', 'err'); btn.disabled=false; }
    }));
  }

  function feedbackDetail(event) {
    if (event.type !== 'proposal_feedback') return '';
    const m = event.meta || {}, rating = Number.isInteger(m.rating) && m.rating >= 1 && m.rating <= 5 ? m.rating : null;
    const next = {interested:'Interested in discussing next steps',changes:'Changes requested',question:'Customer has a question',later:'Still considering'};
    return '<div class="customer-feedback-detail">' +
      '<p><strong>' + escapeHtml(m.customerName || 'Customer') + '</strong>' + (m.proposalRef ? ' · ' + escapeHtml(m.proposalRef) : '') + '</p>' +
      (rating ? '<p aria-label="' + rating + ' out of 5">' + '★'.repeat(rating) + '☆'.repeat(5-rating) + ' · ' + rating + '/5</p>' : '<p>Message only · no rating given</p>') +
      (m.comment ? '<p style="white-space:pre-wrap;overflow-wrap:anywhere">' + escapeHtml(String(m.comment).slice(0,1500)) + '</p>' : '') +
      (next[m.nextStep] ? '<p>' + next[m.nextStep] + '</p>' : '') +
      (m.contactRequested === true ? '<p><strong>Contact requested</strong> — use the customer details on this quotation.</p>' : '') +
      (m.versionLabel ? '<small>Published version ' + escapeHtml(m.versionLabel) + ' · Submitted through the customer link</small>' : '') + '</div>';
  }

  function renderActivity(rows) {
    const body = $('activityBody'); if (!body) return;
    body.innerHTML = rows.length ? rows.map(e => '<article class="timeline-item"><time>' + escapeHtml(fmtDate(e.createdAt)) + '</time><h3>' + escapeHtml(EVENT_LABELS[e.type] || e.type) + '</h3>' + (e.proposalId && allProposals.some(p=>p.id===e.proposalId) ? '<button type="button" class="text-link" data-open-activity="' + escapeHtml(e.proposalId) + '">' + escapeHtml(e.proposalTitle || 'Open quotation') + '</button>' : '<p>' + escapeHtml(e.proposalTitle || 'Workspace event') + '</p>') + feedbackDetail(e) + '</article>').join('') : emptyState('The story starts here.','Shared links and customer activity will build this timeline.','↗');
    body.querySelectorAll('[data-open-activity]').forEach(b=>b.addEventListener('click',()=>openInStudio(b.dataset.openActivity)));
  }

  let taskLoad = 0, taskRows = [], editingTaskId = null, focusedTaskId = null;
  function localDateInput(value) {
    const date = value ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) return '';
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
  }
  function localDateKey(value) {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
  }
  /* ---------- Tasks Manager ----------
     One place for every piece of work: general tasks (stored in `tasks`),
     enquiry follow-ups (stored on the CRM lead) and AMC visits (stored in
     `amc_tasks`, labelled "(AMC)"). Each item stays where it lives; this panel
     only reads them together and opens the right editor. Who may do what is
     decided by the server (platform/task-core.mjs) and arrives as `task.can`
     plus the list-level `access` flags. */
  const TASK_STAGE_LABEL = { todo: 'To do', in_progress: 'In progress', on_hold: 'On hold', done: 'Done', closed: 'Closed', cancelled: 'Cancelled' };
  const TASK_TYPE_LABEL = { general: 'General', enquiry_followup: 'Enquiry follow-up', site_survey: 'Site survey', quotation: 'Quotation', installation: 'Installation', net_metering: 'Net-metering', payment: 'Payment', amc_visit: 'AMC visit' };
  const TASK_PRIORITY_LABEL = { low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent' };
  const TASK_PREFS_KEY = 'qs.tasks.prefs.v1';
  let taskAccess = null, taskPeople = [], taskView = 'list', taskDetailId = null, taskDetailHold = false, amcTasksLoadedForTasks = false;

  function taskMe() { return (user && user.id) || ''; }
  function taskCan(key) {
    if (taskAccess && typeof taskAccess[key] === 'boolean') return taskAccess[key];
    if (!user) return false;
    const map = { use: 'tasksUse', create: 'tasksCreate', assign: 'tasksAssign', viewTeam: 'tasksViewTeam', manage: 'tasksManage', del: 'tasksDelete' };
    const p = arsPerm(map[key]);
    if (p === undefined) return (key === 'create' || key === 'use') ? canEdit() : false;
    if (key === 'viewTeam') return p || arsPerm('tasksManage') === true || arsPerm('allProposals') === true;
    if (String(user.role || '').toLowerCase() === 'viewer' && !user.isAdmin) return false;
    return p || (key !== 'del' && arsPerm('tasksManage') === true);
  }
  function taskPersonName(id) {
    if (!id) return '';
    if (id === taskMe()) return 'Me';
    const p = taskPeople.find((x) => x.id === id);
    return (p && p.name) || '';
  }
  function loadTaskPrefs() {
    try { return JSON.parse(localStorage.getItem(TASK_PREFS_KEY) || '{}') || {}; } catch (_) { return {}; }
  }
  function saveTaskPrefs() {
    try {
      localStorage.setItem(TASK_PREFS_KEY, JSON.stringify({ view: taskView, who: ($('taskWho') && $('taskWho').value) || 'mine', linked: !!($('taskShowLinked') && $('taskShowLinked').checked) }));
    } catch (_) {}
  }
  function taskDueKey(item) {
    return item && item.dueAt ? localDateKey(item.dueAt) : '';
  }
  function taskDueState(item, todayKey) {
    if (!item || item.status !== 'open') return '';
    if (item.overdue) return 'Overdue';
    const key = taskDueKey(item);
    if (!key) return 'No due date';
    if (key === todayKey) return 'Today';
    return key > todayKey ? 'Upcoming' : '';
  }

  /* --- one shape for all three sources --- */
  function taskItemFromRow(t) {
    return Object.assign({ kind: 'task' }, t, { can: t.can || {} });
  }
  function taskItemFromLead(l) {
    const todayKey = localDateKey(new Date());
    const dKey = localDateKey(l.nextFollowupAt);
    return {
      kind: 'crm', id: l.id, lead: l,
      title: l.name + (l.capacityKw ? ' · ' + l.capacityKw + ' kWp' : ''),
      notes: l.nextAction || '',
      status: 'open', stage: 'todo', priority: l.priority === 'Hot' ? 'high' : 'normal', type: 'enquiry_followup',
      dueAt: l.nextFollowupAt,
      overdue: Date.parse(l.nextFollowupAt) < Date.now() && dKey !== todayKey,
      assigneeId: l.assignedTo || l.ownerId || '', assigneeName: l.assignedName || '',
      ownerId: l.ownerId || '', can: {}
    };
  }
  function amcStageOf(a) {
    const s = String((a && a.status) || '').toLowerCase();
    if (s === 'done') return 'done';
    if (s.includes('hold')) return 'on_hold';
    if (s.includes('progress') || s.includes('started')) return 'in_progress';
    return 'todo';
  }
  function taskItemFromAmc(a) {
    const due = amcTaskEffectiveDue(a);
    const stage = amcStageOf(a);
    const site = a.siteName || a.customerName || a.siteCode || 'AMC site';
    return {
      kind: 'amc', id: a.id, amc: a,
      title: '(AMC) ' + (a.type || 'Visit') + ' · ' + site,
      notes: a.notes || '',
      status: stage === 'done' ? 'done' : 'open', stage, priority: 'normal', type: 'amc_visit',
      dueAt: due ? due + 'T23:59:59' : null,
      overdue: amcTaskIsOverdue(a),
      holdReason: a.holdReason || '',
      assigneeId: a.assignedTo || '', assigneeName: a.assignedName || '',
      ownerId: '', can: {}
    };
  }
  function linkedTaskItems() {
    if ($('taskShowLinked') && !$('taskShowLinked').checked) return [];
    const crm = (crmState.leads || [])
      .filter((l) => l && l.stage !== 'Won' && l.stage !== 'Lost' && l.nextFollowupAt)
      .map(taskItemFromLead);
    const amc = (amcTasks || []).filter((a) => a && a.id).map(taskItemFromAmc);
    return crm.concat(amc);
  }
  function taskWhoMatches(item, who) {
    const me = taskMe();
    if (who === 'all') return true;
    if (who === 'created') return item.kind === 'task' && item.ownerId === me && item.assigneeId !== me;
    if (who && who.indexOf('u:') === 0) return item.assigneeId === who.slice(2);
    /* mine */
    if (item.kind === 'crm') return !item.assigneeId || item.assigneeId === me;
    return item.assigneeId === me;
  }
  function taskTextMatches(item, q) {
    if (!q) return true;
    const hay = [item.title, item.notes, item.assigneeName, item.holdReason, TASK_TYPE_LABEL[item.type], item.lead && item.lead.city, item.amc && item.amc.siteCode].join(' ').toLowerCase();
    return hay.includes(q);
  }
  function filteredTaskItems(opts) {
    const o = opts || {};
    const who = ($('taskWho') && $('taskWho').value) || 'mine';
    const prio = ($('taskPriorityFilter') && $('taskPriorityFilter').value) || '';
    const q = (($('taskSearch') && $('taskSearch').value) || '').trim().toLowerCase();
    const all = taskRows.map(taskItemFromRow).concat(linkedTaskItems());
    return all.filter((item) => taskWhoMatches(item, who) && (!prio || item.priority === prio) && taskTextMatches(item, q) && (!o.extra || o.extra(item)));
  }
  function taskStatusFilter(item, filter, todayKey) {
    /* AMC history lives in AMC & Maintenance; here only open visits, or done in "Completed". */
    if (item.kind === 'amc' && item.status === 'done' && filter !== 'done') return false;
    if (filter === 'all') return true;
    if (filter === 'done') return item.status === 'done';
    if (item.status !== 'open') return false;
    if (filter === 'open') return true;
    if (filter === 'in_progress' || filter === 'on_hold') return item.stage === filter;
    if (filter === 'overdue') return !!item.overdue;
    const key = taskDueKey(item);
    if (filter === 'upcoming') return !!key && key > todayKey && !item.overdue;
    return !!key && key === todayKey;
  }

  /* --- compose form --- */
  function fillTaskAssigneeSelect(preserve) {
    const sel = $('taskAssignee');
    if (!sel) return;
    const cur = preserve != null ? preserve : sel.value;
    const canAssign = taskCan('assign');
    const people = taskPeople.filter((p) => p.id !== taskMe());
    sel.innerHTML = '<option value="">Me</option>' + (canAssign ? people.map((p) => '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.name + (p.department ? ' · ' + p.department : '')) + '</option>').join('') : '');
    if (cur && !canAssign && cur !== taskMe()) {
      sel.insertAdjacentHTML('beforeend', '<option value="' + escapeHtml(cur) + '">' + escapeHtml(taskPersonName(cur) || 'Current assignee') + '</option>');
    }
    sel.value = cur && cur !== taskMe() ? cur : '';
    sel.disabled = !canAssign;
    sel.title = canAssign ? '' : 'Assigning tasks to others needs “Tasks: Assign” in Access Control';
  }
  function fillTaskWhoSelect() {
    const sel = $('taskWho');
    if (!sel) return;
    const cur = sel.value || loadTaskPrefs().who || 'mine';
    const team = taskCan('viewTeam');
    let html = '<option value="mine">My tasks</option><option value="created">Assigned by me</option><option value="all">' + (team ? 'Everyone' : 'All my tasks') + '</option>';
    if (team && taskPeople.length) {
      html += '<optgroup label="Team member">' + taskPeople.map((p) => '<option value="u:' + escapeHtml(p.id) + '">' + escapeHtml(p.id === taskMe() ? p.name + ' (me)' : p.name) + '</option>').join('') + '</optgroup>';
    }
    sel.innerHTML = html;
    sel.value = [...sel.options].some((o) => o.value === cur) ? cur : 'mine';
  }
  function syncTaskChrome() {
    const createOk = taskCan('create');
    if ($('btnTaskAdd')) {
      const allowed = editingTaskId ? !!(taskRows.find((t) => t.id === editingTaskId) || { can: {} }).can.edit : createOk;
      $('btnTaskAdd').disabled = !allowed;
      $('btnTaskAdd').title = allowed ? '' : 'Your access does not include creating tasks';
    }
    if ($('btnTaskNew')) $('btnTaskNew').hidden = !createOk;
    if ($('taskCompose')) $('taskCompose').classList.toggle('is-readonly', !createOk && !editingTaskId);
    if ($('taskViewTeamTab')) $('taskViewTeamTab').hidden = !taskCan('viewTeam');
    if ($('btnTaskSettings')) $('btnTaskSettings').hidden = !(taskAccess && taskAccess.settings);
    if ($('btnTaskTrash')) $('btnTaskTrash').hidden = !(taskCan('del') || taskCan('create'));
    if (taskView === 'team' && !taskCan('viewTeam')) taskView = 'list';
  }
  function resetTaskEditor() {
    editingTaskId = null;
    ['taskTitle', 'taskNotes', 'taskDue', 'taskStart', 'taskEstDays'].forEach(id => { if ($(id)) $(id).value = ''; });
    if ($('taskProposal')) $('taskProposal').value = '';
    if ($('taskPriority')) $('taskPriority').value = 'normal';
    if ($('taskType')) $('taskType').value = 'general';
    fillTaskAssigneeSelect('');
    if ($('btnTaskAdd')) $('btnTaskAdd').textContent = 'Create task';
    if ($('btnTaskCancelEdit')) $('btnTaskCancelEdit').hidden = true;
    if ($('taskComposeEyebrow')) $('taskComposeEyebrow').textContent = 'NEW TASK';
    if ($('taskComposeTitle')) $('taskComposeTitle').textContent = 'What needs doing?';
    syncTaskChrome();
  }
  function startTaskEdit(id) {
    const task = taskRows.find(row => row.id === id);
    if (!task || !(task.can && task.can.edit)) return;
    if (taskView !== 'list') setTaskView('list');
    fillTaskProposalSelect(task.proposalId || '');
    editingTaskId = task.id;
    $('taskTitle').value = task.title || '';
    $('taskNotes').value = task.notes || '';
    $('taskDue').value = localDateInput(task.dueAt);
    if ($('taskStart')) $('taskStart').value = localDateInput(task.startAt);
    if ($('taskEstDays')) $('taskEstDays').value = task.estDays == null ? '' : String(task.estDays);
    if ($('taskPriority')) $('taskPriority').value = task.priority || 'normal';
    if ($('taskType')) $('taskType').value = task.type || 'general';
    fillTaskAssigneeSelect(task.assigneeId || '');
    if ($('taskAssignee')) $('taskAssignee').disabled = !(task.can && task.can.reassign);
    $('taskProposal').value = task.proposalId || '';
    $('btnTaskAdd').textContent = 'Save changes';
    if ($('btnTaskCancelEdit')) $('btnTaskCancelEdit').hidden = false;
    if ($('taskComposeEyebrow')) $('taskComposeEyebrow').textContent = 'EDIT TASK';
    if ($('taskComposeTitle')) $('taskComposeTitle').textContent = 'Update the plan.';
    syncTaskChrome();
    const editor = document.querySelector('.task-compose');
    if (editor) editor.scrollIntoView({ behavior: 'smooth', block: 'center' });
    $('taskTitle').focus();
  }

  async function refreshTasksPanel() {
    const requestId = ++taskLoad;
    fillTaskProposalSelect();
    try {
      const wantAmc = !amcLoadedOnce && !amcTasksLoadedForTasks && hasCustomGate('panel:amc') && api.listAmc;
      const [r, crmBoot, amcBoot] = await Promise.all([
        api.listTasks(),
        (!crmState.loaded && hasCustomGate('panel:sales') && api.crmBootstrap ? api.crmBootstrap().catch(() => null) : Promise.resolve(null)),
        (wantAmc ? api.listAmc({ skipSync: '1' }).catch(() => null) : Promise.resolve(null))
      ]);
      if (crmBoot && Array.isArray(crmBoot.leads)) {
        crmState.leads = crmBoot.leads;
        crmState.loaded = true;
        updateSalesNavBadge();
      }
      if (amcBoot && Array.isArray(amcBoot.tasks) && !amcLoadedOnce) {
        amcTasks = amcBoot.tasks;
        if (Array.isArray(amcBoot.engineers)) amcEngineers = amcBoot.engineers;
        amcTasksLoadedForTasks = true;
      }
      if (requestId !== taskLoad) return;
      applyTaskListMeta(r);
      renderTasks((r && r.tasks) || []);
    } catch (err) {
      if(requestId!==taskLoad)return;
      taskRows=[];
      if($('taskCount'))$('taskCount').textContent='Unavailable';
      if($('taskReminderSummary'))$('taskReminderSummary').hidden=true;
      $('tasksBody').innerHTML='<div class="hempty" role="status">Tasks unavailable. <button type="button" class="text-link" id="retryTasks">Retry</button></div>';
      $('retryTasks').addEventListener('click',refreshTasksPanel);
    }
  }
  function applyTaskListMeta(r) {
    if (r && r.access) taskAccess = r.access;
    if (r && Array.isArray(r.people)) taskPeople = r.people;
    fillTaskWhoSelect();
    if (!editingTaskId) fillTaskAssigneeSelect();
    syncTaskChrome();
  }
  /* Nav badge: my open tasks that are overdue or due today. */
  function updateTasksNavBadge() {
    const badge = $('tasksNavBadge');
    if (!badge) return;
    const me = taskMe();
    const todayKey = localDateKey(new Date());
    const n = taskRows.filter((t) => t.status === 'open' && (t.assigneeId || me) === me && (t.overdue || (t.dueAt && localDateKey(t.dueAt) === todayKey))).length;
    badge.textContent = n > 99 ? '99+' : String(n);
    badge.hidden = !n;
    badge.classList.toggle('is-alert', taskRows.some((t) => t.status === 'open' && (t.assigneeId || me) === me && t.overdue));
  }
  async function refreshTasksBadge() {
    try {
      const r = await api.listTasks();
      applyTaskListMeta(r);
      taskRows = Array.isArray(r && r.tasks) ? r.tasks : [];
      updateTasksNavBadge();
    } catch (_) {}
  }

  function fillTaskProposalSelect(preserveId) {
    const sel = $('taskProposal');
    if (!sel) return;
    const cur = preserveId || sel.value;
    const accessible = allProposals.some(p => p.id === cur);
    const missing = cur && !accessible
      ? '<option value="' + escapeHtml(cur) + '">Linked quotation unavailable — keep existing link</option>'
      : '';
    sel.innerHTML = '<option value="">No linked quotation</option>' + missing +
      allProposals.map((p) => (
        '<option value="' + escapeHtml(p.id) + '">' +
        escapeHtml((p.customer || 'Untitled') + (p.ref ? ' · ' + p.ref : '')) +
        '</option>'
      )).join('');
    if (cur) sel.value = cur;
  }

  function taskChip(text, cls) {
    return '<span class="tchip' + (cls ? ' ' + cls : '') + '">' + escapeHtml(text) + '</span>';
  }
  function taskPeopleLine(t) {
    const me = taskMe();
    if (t.kind === 'amc' || t.kind === 'crm') return t.assigneeId && t.assigneeId !== me ? '<span class="task-who">→ ' + escapeHtml(t.assigneeName || taskPersonName(t.assigneeId) || 'Team') + '</span>' : '';
    if (t.assigneeId && t.assigneeId !== me) return '<span class="task-who">→ ' + escapeHtml(t.assigneeName || taskPersonName(t.assigneeId) || 'Team member') + '</span>';
    if (t.ownerId && t.ownerId !== me) return '<span class="task-who">from ' + escapeHtml(t.ownerName || taskPersonName(t.ownerId) || 'Team member') + '</span>';
    return '';
  }
  function taskDaysText(t) {
    if (t.kind !== 'task' || t.daysOpen == null) return '';
    if (t.status === 'done') {
      if (t.onTime === true) return taskChip('Done on time', 'ok');
      if (t.onTime === false) return taskChip('Done late', 'late');
      return '';
    }
    if (t.status !== 'open') return '';
    const d = t.daysOpen;
    return '<span class="task-age" title="Days since this task was created">' + (d < 1 ? 'New today' : 'Open ' + (Math.round(d) === 1 ? '1 day' : Math.round(d) + ' days')) + '</span>';
  }
  function renderTaskRow(t, todayKey) {
    const dueState = taskDueState(t, todayKey);
    const badgeHtml = dueState ? '<span class="badge">' + dueState + '</span>' : '';
    const dueText = t.dueAt ? '<span class="' + (t.overdue ? 'late' : '') + '">' + escapeHtml(t.kind === 'amc' ? fmtDate(t.dueAt).split(',')[0] : fmtDate(t.dueAt)) + '</span>' : '';
    const prioChip = t.priority && t.priority !== 'normal' ? taskChip(TASK_PRIORITY_LABEL[t.priority] || t.priority, 'prio-' + t.priority) : '';
    if (t.kind === 'crm') {
      const l = t.lead;
      const wa = crmWhatsAppHref(l);
      return '<article class="task-item open" data-crm-task-lead="' + escapeHtml(l.id) + '">' +
        '<span class="task-src src-crm" aria-hidden="true">CRM</span>' +
        '<div class="task-copy">' +
          '<h3>' + escapeHtml(t.title) + '</h3>' +
          '<div class="task-meta">' + badgeHtml + dueText +
            taskChip('Enquiry · ' + (l.stage || 'New'), 'src-crm') + prioChip +
            '<span>' + escapeHtml([l.source, l.city].filter(Boolean).join(' · ')) + '</span>' + taskPeopleLine(t) +
            '<button type="button" class="text-link" data-open-crm-fu="' + escapeHtml(l.id) + '">Open Customer 360° →</button>' +
            (wa ? '<a class="text-link" href="' + escapeHtml(wa) + '" target="_blank" rel="noopener">WhatsApp ↗</a>' : '') +
          '</div>' +
          (l.nextAction ? '<p>' + escapeHtml(l.nextAction) + '</p>' : '') +
        '</div>' +
      '</article>';
    }
    if (t.kind === 'amc') {
      const a = t.amc;
      return '<article class="task-item ' + (t.status === 'done' ? 'done' : 'open') + ' amc-item" data-amc-task-item="' + escapeHtml(a.id) + '">' +
        '<span class="task-src src-amc" aria-hidden="true">AMC</span>' +
        '<div class="task-copy">' +
          '<h3><button type="button" class="task-title-link" data-open-amc-task="' + escapeHtml(a.id) + '">' + escapeHtml(t.title) + '</button></h3>' +
          '<div class="task-meta">' + badgeHtml + dueText +
            taskChip(a.status || 'Scheduled', 'src-amc') +
            (a.location ? '<span>' + escapeHtml(a.location) + '</span>' : '') + taskPeopleLine(t) +
            '<button type="button" class="text-link" data-open-amc-task="' + escapeHtml(a.id) + '">Open in AMC →</button>' +
          '</div>' +
          (t.holdReason ? '<p class="task-hold-note">On hold: ' + escapeHtml(t.holdReason) + '</p>' : '') +
        '</div>' +
      '</article>';
    }
    const can = t.can || {};
    const prop = allProposals.find(p => p.id === t.proposalId);
    const action = (act, label, cls = '') => '<button type="button" class="' + cls + '" data-act="' + act + '" data-id="' + escapeHtml(t.id) + '">' + label + '</button>';
    const checkLabel = t.status === 'open' ? 'Complete task' : 'Reopen task';
    const canCheck = t.status === 'open' ? can.work : (t.stage === 'closed' ? can.close : (can.work || can.close));
    const check = canCheck
      ? action(t.status === 'open' ? 'task-done' : 'task-reopen', '<span class="sr-only">' + checkLabel + '</span>', 'task-check')
      : '<span class="task-check" aria-label="' + escapeHtml(t.stage || t.status) + '">' + (t.status === 'done' ? '✓' : '') + '</span>';
    const stageChip = (t.stage === 'in_progress' || t.stage === 'on_hold' || t.stage === 'closed' || t.stage === 'cancelled')
      ? taskChip(TASK_STAGE_LABEL[t.stage], 'stage-' + t.stage)
      : (t.stage === 'done' && taskAccess && taskAccess.managementCheck ? taskChip('Awaiting Management check', 'stage-review') : '');
    const typeChip = t.type && t.type !== 'general' ? taskChip(TASK_TYPE_LABEL[t.type] || t.type, 'type') : '';
    const menu = [];
    menu.push(action('task-open', 'Open details & history'));
    if (can.edit) menu.push(action('task-edit', 'Edit details'));
    if (t.status === 'open' && can.work) {
      if (t.stage !== 'in_progress') menu.push(action('task-start', t.stage === 'on_hold' ? 'Resume' : 'Start'));
      if (t.stage !== 'on_hold') menu.push(action('task-hold', 'Put on hold…'));
      menu.push(action('task-done', 'Mark done'));
    }
    if (t.stage === 'done' && can.close && taskAccess && taskAccess.managementCheck) menu.push(action('task-close', 'Close (Management check)'));
    if (t.status === 'open' && can.cancel) menu.push(action('task-cancel', 'Cancel task'));
    if (t.status !== 'open' && (t.stage === 'closed' ? can.close : (can.work || can.close || can.cancel))) menu.push(action('task-reopen', 'Reopen task'));
    if (can.del) menu.push(action('task-del', 'Delete task', 'danger'));
    return '<article tabindex="-1" data-task-id="' + escapeHtml(t.id) + '" class="task-item ' + escapeHtml(t.status) + ' stage-' + escapeHtml(t.stage || 'todo') + ' prio-' + escapeHtml(t.priority || 'normal') + '">' + check +
      '<div class="task-copy"><h3><button type="button" class="task-title-link" data-task-open="' + escapeHtml(t.id) + '">' + escapeHtml(t.title) + '</button></h3>' +
      '<div class="task-meta">' + badgeHtml + dueText + stageChip + prioChip + typeChip + taskPeopleLine(t) + taskDaysText(t) +
        (prop ? '<button type="button" class="text-link" data-task-quote="' + escapeHtml(prop.id) + '">' + escapeHtml(prop.customer || prop.ref || 'Quotation') + '</button>' : (t.proposalId ? '<span>Linked quotation unavailable</span>' : '')) +
        (t.stage === 'cancelled' ? '<span>Cancelled</span>' : '') +
        (t.checklist && t.checklist.length ? '<span class="task-check-count">☑ ' + t.checklist.filter((c) => c.done).length + '/' + t.checklist.length + '</span>' : '') +
      '</div>' +
      (t.stage === 'on_hold' && t.holdReason ? '<p class="task-hold-note">On hold: ' + escapeHtml(t.holdReason) + '</p>' : '') +
      (t.notes ? '<p>' + escapeHtml(t.notes) + '</p>' : '') + '</div>' +
      '<details class="row-menu"><summary aria-label="Task actions">⋯</summary><div class="row-menu-list">' + menu.join('') + '</div></details></article>';
  }

  function renderTasks(rows) {
    const body = $('tasksBody'); if (!body) return;
    taskRows = Array.isArray(rows) ? rows.slice() : [];
    updateTasksNavBadge();
    const todayKey = localDateKey(new Date());
    /* A deep link (Home, search) to a task outside the current "who" view widens it. */
    if (focusedTaskId && $('taskWho') && $('taskWho').value !== 'all' && taskRows.some((t) => t.id === focusedTaskId) && !filteredTaskItems().some((t) => t.id === focusedTaskId)) $('taskWho').value = 'all';
    const scoped = filteredTaskItems();
    const openItems = scoped.filter((t) => t.status === 'open');
    const overdue = openItems.filter((t) => !!t.overdue);
    const dueToday = openItems.filter((t) => taskDueKey(t) === todayKey && !t.overdue);
    const reminder = $('taskReminderSummary');
    if (reminder) {
      const parts = [];
      if (overdue.length) parts.push(overdue.length + ' overdue');
      if (dueToday.length) parts.push(dueToday.length + ' due today');
      reminder.hidden = !parts.length || taskView !== 'list';
      reminder.className = 'task-reminder' + (overdue.length ? ' overdue' : '');
      reminder.textContent = parts.length ? parts.join(' · ') + ' · In-app reminders' : '';
    }
    if ($('taskListTitle')) {
      const who = ($('taskWho') && $('taskWho').value) || 'mine';
      $('taskListTitle').textContent = who === 'mine' ? 'My tasks' : who === 'created' ? 'Assigned by me' : who === 'all' ? (taskCan('viewTeam') ? 'Everyone' : 'All my tasks') : (taskPersonName(who.slice(2)) || 'Tasks');
    }
    const filter = $('taskFilter')?.value || 'all';
    const visible = scoped.filter((t) => taskStatusFilter(t, filter, todayKey))
      .sort((a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1) || (Date.parse(a.dueAt) || Infinity) - (Date.parse(b.dueAt) || Infinity) || (a.kind === 'task' ? 0 : 1) - (b.kind === 'task' ? 0 : 1));
    if ($('taskCount')) $('taskCount').textContent = String(visible.length);
    if (taskView === 'board') renderTaskBoard(scoped, todayKey);
    if (taskView === 'team') renderTaskTeam();
    if (!visible.length) {
      body.innerHTML = emptyState('No tasks in this view.', taskCan('create') ? 'Add one on the right, or change the filters.' : '', '✓');
    } else {
      body.innerHTML = visible.map((t) => renderTaskRow(t, todayKey)).join('');
    }
    if (focusedTaskId && $('panel-tasks').classList.contains('on')) {
      const row = [...body.querySelectorAll('[data-task-id]')].find(el => el.dataset.taskId === focusedTaskId);
      if (row) { row.focus({preventScroll:true}); row.scrollIntoView({block:'center',behavior:'instant'}); }
      focusedTaskId = null;
    }
    bindTaskItemEvents(body);
    if (taskDetailId && $('taskDetailDialog') && $('taskDetailDialog').open) {
      const fresh = taskRows.find((t) => t.id === taskDetailId);
      if (fresh) paintTaskDetail(fresh, null);
    }
  }
  function bindTaskItemEvents(root) {
    root.querySelectorAll('[data-act]').forEach(btn=>btn.addEventListener('click',onTaskAction));
    root.querySelectorAll('[data-task-open]').forEach(btn=>btn.addEventListener('click',()=>openTaskDetail(btn.dataset.taskOpen)));
    root.querySelectorAll('[data-task-quote]').forEach(btn=>btn.addEventListener('click',()=>openInStudio(btn.dataset.taskQuote)));
    root.querySelectorAll('[data-open-amc-task]').forEach(btn=>btn.addEventListener('click',()=>openAmcFromTasks(btn.getAttribute('data-open-amc-task'))));
    root.querySelectorAll('[data-open-crm-fu]').forEach(btn=>btn.addEventListener('click',async()=>{
      const lid = btn.getAttribute('data-open-crm-fu');
      showPanel('sales');
      await refreshCrmPanel();
      if (lid) renderCrm360Modal(lid);
    }));
  }
  async function openAmcFromTasks(id) {
    showPanel('amc');
    const find = () => (amcTasks || []).find((a) => a.id === id);
    let task = find();
    if (!task || !amcLoadedOnce) {
      try { await refreshAmcPanel(); } catch (_) {}
      task = find();
    }
    switchAmcTab('tasks');
    if (task) openAmcTaskDialog(task);
  }

  /* --- board --- */
  function renderTaskBoard(scoped, todayKey) {
    const host = $('tasksKanban');
    if (!host) return;
    const cols = [['todo', 'To do'], ['in_progress', 'In progress'], ['on_hold', 'On hold'], ['done', 'Done']];
    const items = scoped.filter((t) => t.stage !== 'cancelled');
    host.innerHTML = cols.map(([key, label]) => {
      let list = items.filter((t) => (key === 'done' ? (t.stage === 'done' || t.stage === 'closed') : t.stage === key));
      list = list.sort((a, b) => (Date.parse(a.dueAt) || Infinity) - (Date.parse(b.dueAt) || Infinity));
      if (key === 'done') list = list.sort((a, b) => String(b.completedAt || b.updatedAt || '').localeCompare(String(a.completedAt || a.updatedAt || ''))).slice(0, 25);
      return '<section class="kb-col" data-kb-col="' + key + '"><header><span>' + label + '</span><b>' + list.length + '</b></header><div class="kb-list">' +
        (list.length ? list.map((t) => {
          const drag = t.kind === 'task' && t.can && t.can.work;
          const due = taskDueState(t, todayKey);
          const who = t.assigneeId ? (t.assigneeName || taskPersonName(t.assigneeId) || '') : '';
          const attr = t.kind === 'task' ? 'data-kb-task="' + escapeHtml(t.id) + '"' : t.kind === 'amc' ? 'data-open-amc-task="' + escapeHtml(t.id) + '"' : 'data-open-crm-fu="' + escapeHtml(t.id) + '"';
          return '<button type="button" class="kb-card prio-' + escapeHtml(t.priority || 'normal') + (t.overdue ? ' is-late' : '') + ' src-' + t.kind + '" ' + attr + (drag ? ' draggable="true"' : '') + '>' +
            '<span class="kb-title">' + escapeHtml(t.kind === 'crm' ? 'Follow up · ' + t.title : t.title) + '</span>' +
            '<span class="kb-meta">' +
              (due ? '<span class="kb-due' + (t.overdue ? ' late' : '') + '">' + escapeHtml(due === 'Upcoming' && t.dueAt ? fmtDate(t.dueAt).split(',')[0] : due) + '</span>' : (t.dueAt ? '<span class="kb-due">' + escapeHtml(fmtDate(t.dueAt).split(',')[0]) + '</span>' : '')) +
              (t.priority === 'urgent' || t.priority === 'high' ? '<span class="tchip prio-' + t.priority + '">' + TASK_PRIORITY_LABEL[t.priority] + '</span>' : '') +
              (t.stage === 'closed' ? '<span class="tchip stage-closed">Closed</span>' : '') +
              (who ? '<span class="kb-who">' + escapeHtml(who) + '</span>' : '') +
            '</span></button>';
        }).join('') : '<div class="kb-empty">Nothing here</div>') +
      '</div></section>';
    }).join('');
    host.querySelectorAll('[data-kb-task]').forEach((card) => {
      card.addEventListener('click', () => openTaskDetail(card.getAttribute('data-kb-task')));
      card.addEventListener('dragstart', (ev) => { ev.dataTransfer.setData('text/plain', card.getAttribute('data-kb-task')); card.classList.add('dragging'); });
      card.addEventListener('dragend', () => card.classList.remove('dragging'));
    });
    host.querySelectorAll('[data-open-amc-task]').forEach((card) => card.addEventListener('click', () => openAmcFromTasks(card.getAttribute('data-open-amc-task'))));
    host.querySelectorAll('[data-open-crm-fu]').forEach((card) => card.addEventListener('click', async () => {
      showPanel('sales'); await refreshCrmPanel(); renderCrm360Modal(card.getAttribute('data-open-crm-fu'));
    }));
    host.querySelectorAll('[data-kb-col]').forEach((col) => {
      col.addEventListener('dragover', (ev) => { ev.preventDefault(); col.classList.add('drop-on'); });
      col.addEventListener('dragleave', () => col.classList.remove('drop-on'));
      col.addEventListener('drop', async (ev) => {
        ev.preventDefault();
        col.classList.remove('drop-on');
        const id = ev.dataTransfer.getData('text/plain');
        const stage = col.getAttribute('data-kb-col');
        const task = taskRows.find((t) => t.id === id);
        if (!task || task.stage === stage || (stage === 'done' && task.stage === 'closed')) return;
        if (stage === 'on_hold') { openTaskDetail(id, { hold: true }); return; }
        await changeTaskStage(id, stage);
      });
    });
  }

  /* --- team report --- */
  function renderTaskTeam() {
    const host = $('tasksTeam');
    if (!host) return;
    const since = Date.now() - 30 * 864e5;
    const byPerson = new Map();
    const ensure = (id) => {
      if (!byPerson.has(id)) byPerson.set(id, { id, name: taskPersonName(id) || 'Unknown', open: 0, overdue: 0, progress: 0, hold: 0, done30: 0, days: [], onTime: 0, timed: 0, amc: 0 });
      return byPerson.get(id);
    };
    taskPeople.forEach((p) => ensure(p.id));
    taskRows.forEach((t) => {
      if (t.deletedAt || t.stage === 'cancelled') return;
      const row = ensure(t.assigneeId || t.ownerId);
      if (t.status === 'open') {
        row.open++;
        if (t.overdue) row.overdue++;
        if (t.stage === 'in_progress') row.progress++;
        if (t.stage === 'on_hold') row.hold++;
      } else if (t.status === 'done') {
        const doneAt = Date.parse(t.completedAt || t.closedAt || t.updatedAt || '');
        if (Number.isFinite(doneAt) && doneAt >= since) row.done30++;
        if (t.daysOpen != null) row.days.push(t.daysOpen);
        if (t.onTime != null) { row.timed++; if (t.onTime) row.onTime++; }
      }
    });
    (amcTasks || []).forEach((a) => { if (a && a.assignedTo && a.status !== 'Done') ensure(a.assignedTo).amc++; });
    const rows = [...byPerson.values()].filter((r) => r.open || r.done30 || r.days.length || r.amc)
      .sort((a, b) => b.overdue - a.overdue || b.open - a.open || a.name.localeCompare(b.name));
    if (!rows.length) { host.innerHTML = emptyState('No team tasks yet.', 'Assigned tasks will build this report.', '◇'); return; }
    host.innerHTML = '<div class="task-team-note">Last 30 days for completed work. Average days = created → done. AMC visits are counted from AMC &amp; Maintenance.</div>' +
      '<div class="table-wrap"><table class="task-team-table"><thead><tr><th>Person</th><th>Open</th><th>Overdue</th><th>In progress</th><th>On hold</th><th>Done (30 d)</th><th>Avg days</th><th>On time</th><th>(AMC) open</th></tr></thead><tbody>' +
      rows.map((r) => {
        const avg = r.days.length ? (r.days.reduce((s, d) => s + d, 0) / r.days.length) : null;
        const pct = r.timed ? Math.round((r.onTime / r.timed) * 100) : null;
        return '<tr><td><button type="button" class="text-link" data-team-person="' + escapeHtml(r.id) + '">' + escapeHtml(r.name) + '</button></td>' +
          '<td>' + r.open + '</td><td class="' + (r.overdue ? 'late' : '') + '">' + r.overdue + '</td><td>' + r.progress + '</td><td>' + r.hold + '</td><td>' + r.done30 + '</td>' +
          '<td>' + (avg == null ? '—' : avg.toFixed(1)) + '</td><td>' + (pct == null ? '—' : pct + '%') + '</td><td>' + r.amc + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    host.querySelectorAll('[data-team-person]').forEach((b) => b.addEventListener('click', () => {
      if ($('taskWho')) $('taskWho').value = 'u:' + b.getAttribute('data-team-person');
      setTaskView('list');
    }));
  }

  /* --- deleted tasks --- */
  async function openTaskTrash() {
    const host = $('tasksTrash');
    if (!host) return;
    const showing = !host.hidden;
    if (showing) { host.hidden = true; setTaskView(taskView); return; }
    ['tasksBody', 'tasksKanban', 'tasksTeam'].forEach((id) => { if ($(id)) $(id).hidden = true; });
    host.hidden = false;
    host.innerHTML = '<div class="hempty">Loading deleted tasks…</div>';
    try {
      const r = await api.listDeletedTasks();
      const rows = (r && r.tasks) || [];
      host.innerHTML = '<div class="task-trash-head"><strong>Deleted tasks</strong><button type="button" class="text-link" id="btnTaskTrashClose">Back to tasks</button></div>' +
        (rows.length ? rows.map((t) => '<article class="task-item cancelled"><span class="task-check" aria-hidden="true">🗑</span><div class="task-copy"><h3>' + escapeHtml(t.title) + '</h3><div class="task-meta"><span>Deleted ' + escapeHtml(fmtDate(t.deletedAt)) + '</span>' + (t.assigneeName ? '<span>→ ' + escapeHtml(t.assigneeName) + '</span>' : '') + '<button type="button" class="text-link" data-task-restore="' + escapeHtml(t.id) + '">Restore</button></div></div></article>').join('') : emptyState('Nothing deleted.', 'Deleted tasks can be restored from here.', '✓'));
      $('btnTaskTrashClose')?.addEventListener('click', () => { host.hidden = true; setTaskView(taskView); });
      host.querySelectorAll('[data-task-restore]').forEach((b) => b.addEventListener('click', async () => {
        b.disabled = true;
        try {
          await api.restoreTask(b.getAttribute('data-task-restore'));
          toast('Task restored', 'ok');
          host.hidden = true;
          await openTaskTrash();
          refreshTasksPanel();
        } catch (err) { toast(err.message || 'Could not restore task', 'err'); b.disabled = false; }
      }));
    } catch (err) {
      host.innerHTML = '<div class="hempty">' + escapeHtml(err.message || 'Deleted tasks unavailable') + '</div>';
    }
  }

  function setTaskView(view) {
    taskView = ['list', 'board', 'team'].includes(view) ? view : 'list';
    if (taskView === 'team' && !taskCan('viewTeam')) taskView = 'list';
    document.querySelectorAll('[data-task-view]').forEach((b) => {
      const on = b.getAttribute('data-task-view') === taskView;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    });
    if ($('tasksTrash')) $('tasksTrash').hidden = true;
    if ($('tasksBody')) $('tasksBody').hidden = taskView !== 'list';
    if ($('tasksKanban')) $('tasksKanban').hidden = taskView !== 'board';
    if ($('tasksTeam')) $('tasksTeam').hidden = taskView !== 'team';
    if ($('taskFilter')) $('taskFilter').hidden = taskView !== 'list';
    if ($('tasksLayout')) $('tasksLayout').classList.toggle('is-wide', taskView !== 'list');
    saveTaskPrefs();
    renderTasks(taskRows);
  }

  /* --- detail dialog with history --- */
  function taskEventText(e) {
    const st = (k) => TASK_STAGE_LABEL[k] || k || '';
    switch (e.kind) {
      case 'created': return 'Created the task';
      case 'assigned': return e.from ? 'Reassigned from ' + e.from + ' to ' + e.to : 'Assigned to ' + e.to;
      case 'stage': return e.from === e.to ? 'Updated the hold reason' : 'Moved from ' + st(e.from) + ' to ' + st(e.to);
      case 'reopened': return 'Reopened (' + st(e.from) + ' → ' + st(e.to) + ')';
      case 'due': return 'Due date ' + (e.from === 'none' ? 'set to ' + e.to : 'changed from ' + e.from + ' to ' + e.to);
      case 'priority': return 'Priority ' + (TASK_PRIORITY_LABEL[e.from] || e.from) + ' → ' + (TASK_PRIORITY_LABEL[e.to] || e.to);
      case 'edited': return e.detail || 'Edited';
      case 'comment': return 'Commented';
      case 'deleted': return 'Deleted the task';
      case 'restored': return 'Restored the task';
      default: return e.kind;
    }
  }
  function fmtDuration(ms) {
    const h = ms / 36e5;
    if (h < 1) return Math.max(1, Math.round(ms / 6e4)) + ' min';
    if (h < 48) return Math.round(h) + ' h';
    return (Math.round((h / 24) * 10) / 10) + ' days';
  }
  async function openTaskDetail(id, opts) {
    const task = taskRows.find((t) => t.id === id);
    const dlg = $('taskDetailDialog');
    if (!task || !dlg) return;
    taskDetailId = id;
    taskDetailHold = !!(opts && opts.hold);
    paintTaskDetail(task, null);
    if (!dlg.open) { try { dlg.showModal(); } catch (_) { dlg.setAttribute('open', ''); } }
    if (taskDetailHold) setTimeout(() => $('taskHoldReason')?.focus(), 30);
    try {
      const h = await api.taskHistory(id);
      if (taskDetailId !== id) return;
      const fresh = (h && h.task) || task;
      paintTaskDetail(Object.assign({}, task, fresh), h);
    } catch (err) {
      const box = $('taskHistoryList');
      if (box) box.innerHTML = '<div class="hempty">' + escapeHtml(err.message || 'History unavailable') + '</div>';
    }
  }
  function paintTaskDetail(t, history) {
    const can = t.can || {};
    const chips = $('taskDetailChips');
    const prevHistory = history || (paintTaskDetail._last && paintTaskDetail._last.id === t.id ? paintTaskDetail._last.history : null);
    paintTaskDetail._last = { id: t.id, history: prevHistory };
    $('taskDetailTitle').textContent = t.title;
    $('taskDetailEyebrow').textContent = (TASK_TYPE_LABEL[t.type] || 'Task').toUpperCase();
    if (chips) chips.innerHTML = taskChip(TASK_STAGE_LABEL[t.stage] || t.stage, 'stage-' + t.stage) + (t.priority !== 'normal' ? taskChip(TASK_PRIORITY_LABEL[t.priority], 'prio-' + t.priority) : '') + (t.overdue ? taskChip('Overdue', 'late') : '');
    const fact = (label, value) => '<div><dt>' + label + '</dt><dd>' + value + '</dd></div>';
    const d = (v) => v ? escapeHtml(fmtDate(v).split(',')[0]) : '—';
    const prop = allProposals.find(p => p.id === t.proposalId);
    const mgmtCheck = !!(taskAccess && taskAccess.managementCheck);
    const btn = (stage, label, cls) => '<button type="button" class="btn btn-sm ' + (cls || 'btn-secondary') + '" data-detail-stage="' + stage + '">' + label + '</button>';
    const actions = [];
    if (t.status === 'open' && can.work) {
      if (t.stage !== 'todo') actions.push(btn('todo', 'To do'));
      if (t.stage !== 'in_progress') actions.push(btn('in_progress', t.stage === 'on_hold' ? 'Resume' : 'Start'));
      if (t.stage !== 'on_hold') actions.push(btn('on_hold', 'On hold…'));
      actions.push(btn('done', 'Mark done', 'btn-primary'));
    }
    if (t.stage === 'done' && can.close && mgmtCheck) actions.push(btn('closed', 'Close — Management check', 'btn-primary'));
    if (t.status !== 'open' && (t.stage === 'closed' ? can.close : (can.work || can.close || can.cancel))) actions.push(btn('todo', 'Reopen'));
    if (t.status === 'open' && can.cancel) actions.push(btn('cancelled', 'Cancel task', 'btn-ghost'));
    const people = taskPeople;
    const reassign = can.reassign && people.length
      ? '<label class="task-detail-field">Assigned to<select id="taskDetailAssignee">' + people.map((p) => '<option value="' + escapeHtml(p.id) + '"' + (p.id === t.assigneeId ? ' selected' : '') + '>' + escapeHtml(p.id === taskMe() ? p.name + ' (me)' : p.name) + '</option>').join('') + '</select></label>'
      : '';
    const checklist = t.checklist || [];
    const canList = can.work || can.edit;
    const durations = prevHistory && prevHistory.stageDurations ? Object.entries(prevHistory.stageDurations).filter(([, ms]) => ms > 0) : [];
    const events = prevHistory && Array.isArray(prevHistory.events) ? prevHistory.events.slice().reverse() : null;
    $('taskDetailBody').innerHTML =
      '<dl class="task-facts">' +
        fact('Assigned to', escapeHtml(t.assigneeName || taskPersonName(t.assigneeId) || '—')) +
        fact('Assigned by', escapeHtml(t.assignedById ? (t.assignedByName || taskPersonName(t.assignedById)) : (t.ownerName || taskPersonName(t.ownerId) || '—'))) +
        fact('Created', d(t.createdAt)) +
        fact('Start', d(t.startAt)) +
        fact('Due', '<span class="' + (t.overdue ? 'late' : '') + '">' + d(t.dueAt) + '</span>') +
        fact('Estimated', t.estDays == null ? '—' : escapeHtml(String(t.estDays)) + ' days') +
        fact(t.status === 'done' ? 'Took' : 'Open for', t.daysOpen == null ? '—' : escapeHtml(String(t.daysOpen)) + ' days') +
        fact('Completed', t.completedAt ? d(t.completedAt) + (t.onTime === true ? ' · on time' : t.onTime === false ? ' · late' : '') : '—') +
        (prop ? fact('Quotation', '<button type="button" class="text-link" data-task-quote="' + escapeHtml(prop.id) + '">' + escapeHtml(prop.customer || prop.ref || 'Open') + '</button>') : '') +
      '</dl>' +
      (t.stage === 'on_hold' && t.holdReason ? '<p class="task-hold-note">On hold: ' + escapeHtml(t.holdReason) + '</p>' : '') +
      (t.notes ? '<p class="task-detail-notes">' + escapeHtml(t.notes) + '</p>' : '') +
      (actions.length ? '<div class="task-detail-actions">' + actions.join('') + '</div>' : '') +
      '<div class="task-hold-box" id="taskHoldBox"' + (taskDetailHold ? '' : ' hidden') + '><label for="taskHoldReason">Why is it on hold? <span>required</span></label><textarea id="taskHoldReason" rows="2" maxlength="300" placeholder="e.g. Waiting for customer’s electricity bill">' + escapeHtml(t.stage === 'on_hold' ? t.holdReason || '' : '') + '</textarea><div class="task-form-actions"><button type="button" class="btn btn-primary btn-sm" id="btnTaskHoldSave">Put on hold</button><button type="button" class="btn btn-secondary btn-sm" id="btnTaskHoldCancel">Cancel</button></div></div>' +
      reassign +
      '<section class="task-detail-section"><h3>Checklist</h3><ul class="task-checklist">' +
        (checklist.length ? checklist.map((c, i) => '<li><label><input type="checkbox" data-check-idx="' + i + '"' + (c.done ? ' checked' : '') + (canList ? '' : ' disabled') + ' /> <span>' + escapeHtml(c.text) + '</span></label>' + (canList ? '<button type="button" class="text-link" data-check-del="' + i + '" aria-label="Remove item">✕</button>' : '') + '</li>').join('') : '<li class="muted">No checklist items.</li>') +
      '</ul>' + (canList ? '<div class="task-inline-add"><input type="text" id="taskCheckNew" maxlength="140" placeholder="Add a step…" /><button type="button" class="btn btn-secondary btn-sm" id="btnTaskCheckAdd">Add</button></div>' : '') + '</section>' +
      (can.comment ? '<section class="task-detail-section"><h3>Comment</h3><div class="task-inline-add"><input type="text" id="taskCommentText" maxlength="500" placeholder="Write an update…" /><button type="button" class="btn btn-secondary btn-sm" id="btnTaskComment">Post</button></div></section>' : '') +
      (durations.length ? '<section class="task-detail-section"><h3>Time in each status</h3><div class="task-durations">' + durations.map(([k, ms]) => '<span>' + escapeHtml(TASK_STAGE_LABEL[k] || k) + ': <b>' + escapeHtml(fmtDuration(ms)) + '</b></span>').join('') + '</div></section>' : '') +
      '<section class="task-detail-section"><h3>History</h3><ol class="task-history" id="taskHistoryList">' +
        (events ? (events.length ? events.map((e) => '<li class="ev-' + escapeHtml(e.kind) + '"><time>' + escapeHtml(fmtDate(e.at)) + '</time><span><b>' + escapeHtml(e.actorName || 'System') + '</b> · ' + escapeHtml(taskEventText(e)) + '</span>' + (e.detail && (e.kind === 'comment' || e.kind === 'stage' || e.kind === 'reopened') ? '<p>' + escapeHtml(e.detail) + '</p>' : '') + '</li>').join('') : '<li class="muted">No history recorded yet (older task).</li>') : '<li class="muted">Loading history…</li>') +
      '</ol></section>';
    const body = $('taskDetailBody');
    body.querySelectorAll('[data-task-quote]').forEach((b) => b.addEventListener('click', () => { $('taskDetailDialog').close(); openInStudio(b.dataset.taskQuote); }));
    body.querySelectorAll('[data-detail-stage]').forEach((b) => b.addEventListener('click', async () => {
      const stage = b.getAttribute('data-detail-stage');
      if (stage === 'on_hold') { taskDetailHold = true; $('taskHoldBox').hidden = false; $('taskHoldReason').focus(); return; }
      if (stage === 'cancelled' && !confirm('Cancel this task?')) return;
      b.disabled = true;
      await changeTaskStage(t.id, stage);
      b.disabled = false;
    }));
    $('btnTaskHoldCancel')?.addEventListener('click', () => { taskDetailHold = false; $('taskHoldBox').hidden = true; });
    $('btnTaskHoldSave')?.addEventListener('click', async () => {
      const reason = ($('taskHoldReason').value || '').trim();
      if (!reason) { toast('Add a reason for the hold', 'err'); $('taskHoldReason').focus(); return; }
      taskDetailHold = false;
      await changeTaskStage(t.id, 'on_hold', { holdReason: reason });
    });
    $('taskDetailAssignee')?.addEventListener('change', async (ev) => {
      try { await api.updateTask(t.id, { assigneeId: ev.target.value }); toast('Task reassigned', 'ok'); await refreshTasksPanel(); openTaskDetail(t.id); }
      catch (err) { toast(err.message || 'Could not reassign', 'err'); ev.target.value = t.assigneeId; }
    });
    const saveChecklist = async (list) => {
      try { await api.updateTask(t.id, { checklist: list }); await refreshTasksPanel(); openTaskDetail(t.id); }
      catch (err) { toast(err.message || 'Could not update checklist', 'err'); }
    };
    body.querySelectorAll('[data-check-idx]').forEach((cb) => cb.addEventListener('change', () => {
      const list = checklist.map((c, i) => ({ text: c.text, done: i === Number(cb.dataset.checkIdx) ? cb.checked : c.done }));
      saveChecklist(list);
    }));
    body.querySelectorAll('[data-check-del]').forEach((b) => b.addEventListener('click', () => saveChecklist(checklist.filter((_, i) => i !== Number(b.dataset.checkDel)))));
    const addCheck = () => { const v = ($('taskCheckNew').value || '').trim(); if (v) saveChecklist(checklist.concat([{ text: v, done: false }])); };
    $('btnTaskCheckAdd')?.addEventListener('click', addCheck);
    $('taskCheckNew')?.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); addCheck(); } });
    const postComment = async () => {
      const v = ($('taskCommentText').value || '').trim();
      if (!v) return;
      $('btnTaskComment').disabled = true;
      try { await api.commentTask(t.id, v); toast('Comment added', 'ok'); openTaskDetail(t.id); }
      catch (err) { toast(err.message || 'Could not add comment', 'err'); $('btnTaskComment').disabled = false; }
    };
    $('btnTaskComment')?.addEventListener('click', postComment);
    $('taskCommentText')?.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); postComment(); } });
  }
  async function changeTaskStage(id, stage, extra) {
    const prev = taskRows.slice();
    const target = taskRows.find((t) => t.id === id);
    if (target) {
      const status = stage === 'done' || stage === 'closed' ? 'done' : stage === 'cancelled' ? 'cancelled' : 'open';
      renderTasks(taskRows.map((t) => t.id === id ? Object.assign({}, t, { stage, status, overdue: status === 'open' ? t.overdue : false }) : t));
    }
    try {
      await api.updateTask(id, Object.assign({ stage }, extra || {}));
      toast(({ done: 'Task completed', closed: 'Task closed', in_progress: 'Task started', on_hold: 'Task put on hold', cancelled: 'Task cancelled', todo: 'Task moved to To do' })[stage] || 'Task updated', 'ok');
      await refreshTasksPanel();
      if (taskDetailId === id && $('taskDetailDialog')?.open) openTaskDetail(id);
      refreshAll();
    } catch (err) {
      renderTasks(prev);
      toast(err.message || 'Task update failed', 'err');
    }
  }

  async function onTaskAction(ev) {
    const btn = ev.currentTarget;
    const act = btn.getAttribute('data-act');
    const id = btn.getAttribute('data-id');
    const menu = btn.closest('details.row-menu');
    if (menu) menu.open = false;
    if (act === 'task-edit') { startTaskEdit(id); return; }
    if (act === 'task-open') { openTaskDetail(id); return; }
    if (act === 'task-hold') { openTaskDetail(id, { hold: true }); return; }
    if (act === 'task-start') { await changeTaskStage(id, 'in_progress'); return; }
    if (act === 'task-close') { await changeTaskStage(id, 'closed'); return; }
    if (act === 'task-del' && !confirm('Delete this task? You can restore it later from “Deleted tasks”.')) return;
    const prevTasks = taskRows.slice();
    const target = taskRows.find((t) => t.id === id);
    if (act === 'task-done' && target) {
      renderTasks(taskRows.map((t) => t.id === id ? Object.assign({}, t, { status: 'done', stage: 'done', overdue: false }) : t));
    } else if (act === 'task-cancel' && target) {
      renderTasks(taskRows.map((t) => t.id === id ? Object.assign({}, t, { status: 'cancelled', stage: 'cancelled' }) : t));
    } else if (act === 'task-reopen' && target) {
      renderTasks(taskRows.map((t) => t.id === id ? Object.assign({}, t, { status: 'open', stage: 'todo' }) : t));
    } else if (act === 'task-del' && target) {
      renderTasks(taskRows.filter((t) => t.id !== id));
    }
    btn.disabled = true;
    try {
      if (act === 'task-done') await api.updateTask(id, { status: 'done' });
      else if (act === 'task-cancel') await api.updateTask(id, { status: 'cancelled' });
      else if (act === 'task-reopen') await api.updateTask(id, { status: 'open' });
      else if (act === 'task-del') await api.deleteTask(id);
      toast(({ 'task-done':'Task completed', 'task-cancel':'Task cancelled', 'task-reopen':'Task reopened', 'task-del':'Task deleted — restore it from “Deleted tasks”' })[act] || 'Task updated', 'ok');
      await refreshTasksPanel();
      await refreshAll();
    } catch (err) {
      renderTasks(prevTasks);
      toast(err.message || 'Task update failed', 'err');
    } finally {
      btn.disabled = false;
    }
  }

  async function addTask() {
    const title = ($('taskTitle') && $('taskTitle').value || '').trim();
    if (!title) {
      toast('Enter a task title', 'err');
      return;
    }
    const due = $('taskDue') && $('taskDue').value;
    const start = $('taskStart') && $('taskStart').value;
    const est = $('taskEstDays') && $('taskEstDays').value;
    const payload = {
      title,
      notes: ($('taskNotes') && $('taskNotes').value) || '',
      proposalId: ($('taskProposal') && $('taskProposal').value) || null,
      dueAt: due ? new Date(due + 'T23:59:59.999').toISOString() : null,
      startAt: start ? new Date(start + 'T09:00:00').toISOString() : null,
      estDays: est === '' || est == null ? null : Number(est),
      priority: ($('taskPriority') && $('taskPriority').value) || 'normal',
      type: ($('taskType') && $('taskType').value) || 'general'
    };
    const assignee = $('taskAssignee') && $('taskAssignee').value;
    const editing = editingTaskId ? taskRows.find((t) => t.id === editingTaskId) : null;
    if (assignee) payload.assigneeId = assignee;
    else if (editing && editing.assigneeId !== taskMe() && editing.can && editing.can.reassign && !$('taskAssignee').disabled) payload.assigneeId = taskMe();
    const btn = $('btnTaskAdd');
    if (btn) btn.disabled = true;
    try {
      if (editingTaskId) {
        await api.updateTask(editingTaskId, payload);
        toast('Task updated', 'ok');
      } else {
        await api.createTask(payload);
        toast(assignee ? 'Task assigned to ' + (taskPersonName(assignee) || 'team member') : 'Task added', 'ok');
      }
      resetTaskEditor();
      await refreshTasksPanel();
      await refreshAll();
    } catch (err) {
      toast(err.message || (editingTaskId ? 'Could not update task' : 'Could not add task'), 'err');
    } finally {
      syncTaskChrome();
    }
  }

  async function openTaskSettings() {
    const dlg = $('taskSettingsDialog');
    if (!dlg) return;
    try {
      const r = await api.taskSettings();
      if ($('taskSettingMgmtCheck')) $('taskSettingMgmtCheck').checked = !!(r && r.settings && r.settings.managementCheck);
    } catch (_) {}
    try { dlg.showModal(); } catch (_) { dlg.setAttribute('open', ''); }
  }
  async function saveTaskSettings() {
    const btn = $('btnTaskSettingsSave');
    if (btn) btn.disabled = true;
    try {
      await api.saveTaskSettings({ managementCheck: !!$('taskSettingMgmtCheck').checked });
      toast('Task settings saved', 'ok');
      $('taskSettingsDialog').close();
      await refreshTasksPanel();
    } catch (err) {
      toast(err.message || 'Could not save task settings', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }
  function bindTasksManager() {
    const prefs = loadTaskPrefs();
    if ($('taskShowLinked') && typeof prefs.linked === 'boolean') $('taskShowLinked').checked = prefs.linked;
    if (prefs.view) taskView = prefs.view;
    document.querySelectorAll('[data-task-view]').forEach((b) => b.addEventListener('click', () => setTaskView(b.getAttribute('data-task-view'))));
    ['taskWho', 'taskPriorityFilter', 'taskShowLinked'].forEach((id) => $(id)?.addEventListener('change', () => { saveTaskPrefs(); renderTasks(taskRows); }));
    let searchTimer = null;
    $('taskSearch')?.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => renderTasks(taskRows), 120); });
    $('btnTaskNew')?.addEventListener('click', () => { if (taskView !== 'list') setTaskView('list'); if (editingTaskId) resetTaskEditor(); setTimeout(() => $('taskTitle')?.focus(), 0); });
    $('btnTaskTrash')?.addEventListener('click', openTaskTrash);
    $('btnTaskDetailClose')?.addEventListener('click', () => $('taskDetailDialog').close());
    $('taskDetailDialog')?.addEventListener('close', () => { taskDetailId = null; taskDetailHold = false; });
    $('btnTaskSettings')?.addEventListener('click', openTaskSettings);
    $('btnTaskSettingsClose')?.addEventListener('click', () => $('taskSettingsDialog').close());
    $('btnTaskSettingsSave')?.addEventListener('click', saveTaskSettings);
    $('btnTaskOpenAccess')?.addEventListener('click', () => { $('taskSettingsDialog').close(); showSettings('team'); switchTeamTab('ars'); });
    setTaskView(taskView);
  }

  function fmtINR(n) {
    if (n == null || !Number.isFinite(Number(n))) return '—';
    try {
      return new Intl.NumberFormat('en-IN', {
        style: 'currency', currency: 'INR', maximumFractionDigits: 0
      }).format(Number(n));
    } catch (_) {
      return '₹' + Math.round(Number(n)).toLocaleString('en-IN');
    }
  }

  async function refreshReportsPanel() {
    try {
      const r = await api.reportSummary();
      if ($('repTotal')) $('repTotal').textContent = String((r.proposals && r.proposals.total) || 0);
      if ($('repAccepted')) $('repAccepted').textContent = String((r.proposals && r.proposals.accepted) || 0);
      if ($('repOpens')) $('repOpens').textContent = String((r.engagement && r.engagement.linkOpens) || 0);
      if ($('repValue')) {
        $('repValue').textContent = r.value?.proposalsWithValue > 0 ? fmtINR(r.value.quotedSum) : '—';
      }
      if ($('repValueHint')) {
        const known = (r.value && r.value.proposalsWithValue) || 0;
        const miss = (r.value && r.value.proposalsMissingValue) || 0;
        $('repValueHint').textContent = r.pricingRestricted ? 'Restricted · request own quotation pricing in Settings → Connections' : known + ' priced · ' + miss + ' missing · not revenue';
      }
      const eng = r.engagement || {};
      const metrics = [['Published versions',eng.versionsPublished],['Active customer links',eng.activeCustomerLinks],['Share starts',eng.shareClicksRecorded],['PDF requests',eng.pdfDownloadRequests],['Survey requests',eng.surveyRequests],['Suspected previews',eng.suspectedPrefetches]];
      if ($('repEngagement')) $('repEngagement').innerHTML = metrics.map(([label,value])=>'<div class="engagement-tile"><span>' + label + '</span><strong>' + escapeHtml(value || 0) + '</strong></div>').join('');
      const st = r.proposals?.byStatus || {}, max = Math.max(1,...Object.values(st).map(Number));
      if ($('repStatus')) $('repStatus').innerHTML = Object.keys(st).length ? Object.entries(st).map(([key,n])=>'<div class="stage-row"><span>' + escapeHtml(STATUS_LABEL[key] || key) + '</span><span class="stage-bar"><i style="width:' + Math.max(0,Math.min(100,Number(n)/max*100)) + '%"></i></span><b>' + escapeHtml(n) + '</b></div>').join('') : emptyState('No quotations yet.','Your saved quotation stages will appear here.','▤');
      const ul = $('repHonesty');
      if (ul) {
        ul.innerHTML = (r.honesty || []).map((line) => '<li>' + escapeHtml(line) + '</li>').join('');
      }
      animateCards($('panel-reports'));
    } catch (err) {
      banner('err', err.message || 'Could not load reports');
    }
  }

  function memberSince(u) {
    const t = u && u.createdAt ? new Date(u.createdAt) : null;
    if (!t || isNaN(t)) return '';
    return 'Member since ' + t.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
  }

  function profileDeptOptionsHtml(currentDept, allowSuperAdmin) {
    const current = String(currentDept || '').trim();
    const list = [];
    const seen = new Set();
    const add = (d) => {
      const val = String(d || '').trim();
      if (!val || seen.has(val)) return;
      if (!allowSuperAdmin && val.toLowerCase() === 'super admin' && val !== current) return;
      seen.add(val);
      list.push(val);
    };
    if (allowSuperAdmin || current.toLowerCase() === 'super admin') add('Super Admin');
    TEAM_DEPARTMENTS.forEach(add);
    const known = list.includes(current);
    let opts = '<option value=""' + (!current ? ' selected' : '') + '>— Select Department —</option>';
    opts += list.map((d) =>
      '<option value="' + escapeHtml(d) + '"' + (current === d ? ' selected' : '') + '>' + escapeHtml(d) + '</option>'
    ).join('');
    if (current && !known) {
      opts += '<option value="' + escapeHtml(current) + '" selected>' + escapeHtml(current) + '</option>';
    }
    opts += '<option value="__custom__">Custom — type below</option>';
    return opts;
  }

  function syncProfileRoleFields() {
    if (!user) return;
    const manage = canManage();
    const isAdminUser = !!user.isAdmin;
    const isSysAdmin = isSystemAdminUser(user);
    const deptLocked = $('profileDepartmentLocked');
    const deptSel = $('profileDepartment');
    const deptCustom = $('profileDepartmentCustom');
    const roleLocked = $('profileRoleLocked');
    const roleSel = $('profileRoleSelect');
    const adminRow = $('profileAdminRoleRow');
    const titleInp = $('profileTitle');

    if (deptLocked) {
      deptLocked.hidden = manage;
      deptLocked.value = user.department || 'Not assigned';
    }
    if (deptSel) {
      deptSel.hidden = !manage;
      if (manage) {
        deptSel.innerHTML = profileDeptOptionsHtml(user.department, isAdminUser);
        if (deptCustom) {
          deptCustom.hidden = deptSel.value !== '__custom__';
          deptCustom.value = '';
        }
      }
    }
    if (deptCustom && !manage) deptCustom.hidden = true;

    const deptLabel = document.querySelector('#profileDepartmentField label');
    if (deptLabel) deptLabel.setAttribute('for', manage ? 'profileDepartment' : 'profileDepartmentLocked');

    if (roleLocked) {
      roleLocked.hidden = manage;
      roleLocked.value = roleLabel(user);
    }
    if (adminRow) adminRow.hidden = !(manage && isSysAdmin);
    if (roleSel) {
      roleSel.hidden = !(manage && !isSysAdmin);
      if (manage && !isSysAdmin) {
        roleSel.innerHTML = roleOptionsHtml(user.role, user.roleCustom);
      }
    }
    if (titleInp) {
      if (!manage) {
        titleInp.hidden = true;
      } else if (isSysAdmin) {
        titleInp.hidden = false;
        titleInp.readOnly = false;
        titleInp.value = user.roleCustom || '';
        titleInp.placeholder = 'Optional display title (leave blank for Admin)';
      } else {
        const isCustom = roleSel ? roleSel.value === 'custom' : String(user.role || '').toLowerCase() === 'custom';
        titleInp.hidden = !isCustom;
        titleInp.readOnly = false;
        titleInp.value = user.roleCustom || '';
        titleInp.placeholder = 'Type custom role title';
      }
    }
    const roleLabelEl = document.querySelector('#profileRoleField label');
    if (roleLabelEl) {
      roleLabelEl.setAttribute('for', !manage ? 'profileRoleLocked' : (isSysAdmin ? 'profileTitle' : 'profileRoleSelect'));
    }
  }

  function wireProfileRoleControls() {
    const deptLocked = $('profileDepartmentLocked');
    const deptSel = $('profileDepartment');
    const deptCustom = $('profileDepartmentCustom');
    const roleLocked = $('profileRoleLocked');
    const roleSel = $('profileRoleSelect');
    const adminRow = $('profileAdminRoleRow');
    const titleInp = $('profileTitle');

    if (deptLocked && !deptLocked.dataset.wired) {
      deptLocked.dataset.wired = '1';
      deptLocked.addEventListener('click', () => {
        toast('Your department is managed by your administrator. Contact your administration team to update it.', 'err');
      });
    }
    if (roleLocked && !roleLocked.dataset.wired) {
      roleLocked.dataset.wired = '1';
      roleLocked.addEventListener('click', () => {
        toast('Your role was assigned when the account was created. Contact your administration team to update it.', 'err');
      });
    }
    if (deptSel && !deptSel.dataset.wired) {
      deptSel.dataset.wired = '1';
      deptSel.addEventListener('change', () => {
        if (!deptCustom) return;
        const custom = deptSel.value === '__custom__';
        deptCustom.hidden = !custom;
        if (custom) { deptCustom.value = ''; deptCustom.focus(); }
      });
    }
    if (roleSel && !roleSel.dataset.wired) {
      roleSel.dataset.wired = '1';
      roleSel.addEventListener('change', () => {
        if (!titleInp) return;
        const isCustom = roleSel.value === 'custom';
        titleInp.hidden = !isCustom;
        if (isCustom) titleInp.focus();
      });
    }
    if (adminRow && !adminRow.dataset.wired) {
      adminRow.dataset.wired = '1';
      adminRow.addEventListener('click', () => {
        if (titleInp && !titleInp.hidden) titleInp.focus();
        toast('System Admin access stays permanent — edit your Display Title or Department here.', 'info');
      });
    }
  }

  function wireRolePencil() {
    const btn = $('btnRoleEdit');
    const box = $('roleEditor');
    if (!btn || !box || btn.dataset.wired) return;
    btn.dataset.wired = '1';
    btn.addEventListener('click', () => {
      if (!canManage()) {
        btn.title = 'Contact your administrator to update it';
        toast('Your role and department are managed by your administrator. Contact your administration team to update them.', 'err');
        return;
      }
      if (!box.hidden) { box.hidden = true; box.replaceChildren(); return; }
      box.hidden = false;
      wireRoleEditor(box, btn);
    });
  }

  function wireRoleEditor(box, btn) {
    if (!canManage()) {
      const note = document.createElement('div');
      note.className = 'role-note';
      note.textContent = 'Your role is managed by your administrator. Contact your administration team to update it.';
      box.append(note);
      return;
    }

    const isAdminUser = !!(user && user.isAdmin);
    const isSysAdmin = isSystemAdminUser(user);
    const deptSel = document.createElement('select');
    deptSel.className = 'role-select';
    deptSel.setAttribute('aria-label', 'Your department');
    deptSel.innerHTML = profileDeptOptionsHtml(user && user.department, isAdminUser);

    const deptCustom = document.createElement('input');
    deptCustom.type = 'text';
    deptCustom.className = 'role-title';
    deptCustom.maxLength = 40;
    deptCustom.placeholder = 'Type custom department';
    deptCustom.hidden = deptSel.value !== '__custom__';
    deptCustom.setAttribute('aria-label', 'Custom department');
    deptSel.addEventListener('change', () => {
      deptCustom.hidden = deptSel.value !== '__custom__';
      if (!deptCustom.hidden) deptCustom.focus();
    });

    const sel = document.createElement('select');
    sel.className = 'role-select';
    sel.setAttribute('aria-label', 'Your role');

    const title = document.createElement('input');
    title.type = 'text';
    title.className = 'role-title';
    title.maxLength = 60;
    title.setAttribute('aria-label', 'Display title');

    const adminChip = document.createElement('span');
    adminChip.className = 'role-perm-chip';
    adminChip.textContent = 'Admin (permanent)';
    adminChip.title = 'System Admin permission is permanent';

    if (!isSysAdmin) {
      sel.innerHTML = roleOptionsHtml(user.role, user.roleCustom).replace('<option value="">— Select Role —</option>', '');
      title.value = user.roleCustom || '';
      const syncTitle = () => {
        const titleable = sel.value === 'custom';
        title.hidden = !titleable;
        title.disabled = false;
        title.placeholder = 'Type custom role title';
      };
      sel.addEventListener('change', syncTitle);
      syncTitle();
    } else {
      title.hidden = false;
      title.value = user.roleCustom || '';
      title.placeholder = 'Optional title (blank = none)';
    }

    const save = document.createElement('button');
    save.type = 'button'; save.className = 'role-save'; save.textContent = 'Save';
    const cancel = document.createElement('button');
    cancel.type = 'button'; cancel.className = 'role-cancel'; cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => { box.hidden = true; box.replaceChildren(); btn.focus(); });

    save.addEventListener('click', async () => {
      let nextDept = deptSel.value;
      if (nextDept === '__custom__') {
        nextDept = deptCustom.value.trim();
        if (!nextDept) { toast('Enter a department name', 'err'); deptCustom.focus(); return; }
      }
      const prevDept = String((user && user.department) || '');
      const t = title.value.trim();
      if (!isSysAdmin && sel.value === 'custom' && !t) {
        toast('Enter a custom role title, or pick a permission level', 'err');
        title.focus();
        return;
      }

      save.disabled = true;
      try {
        if (!isSysAdmin) {
          const v = sel.value;
          const curNorm = ['production', 'site_engineer', 'editor'].includes(String(user.role || '').toLowerCase())
            ? 'sales'
            : String(user.role || '').toLowerCase();
          const roleChanged = Boolean(v && (v !== curNorm || (v === 'custom' && t !== String(user.roleCustom || ''))));
          if (roleChanged) {
            const targetRoleName = privilegedRoleLabel(v, v === 'custom' ? t : '');
            const authRes = await runWithRolePassword(
              v,
              (pw) => api.setTeamRole(user.id, v, v === 'custom' ? t : '', pw),
              'Changing your role to ' + targetRoleName + ' requires the role authorization password.',
              v === 'custom' ? t : ''
            );
            if (!authRes.ok) {
              save.disabled = false;
              return;
            }
            const out = authRes.result;
            const m = (out && out.member) || null;
            if (m) {
              user.role = m.role;
              user.roleCustom = m.roleCustom || null;
              user.roleLabel = m.roleLabel || roleLabel(m.role);
              if (m.isAdmin != null) user.isAdmin = !!m.isAdmin;
              if (m.isSystemAdmin != null) user.isSystemAdmin = !!m.isSystemAdmin;
              if (m.fullAccess != null) user.fullAccess = !!m.fullAccess;
              user.seesAll = !!(user.fullAccess || user.isAdmin || ['owner', 'manager'].includes(String(user.role || '').toLowerCase()));
              user.canWrite = m.canWrite != null ? !!m.canWrite : user.canWrite;
              user.canManageTeam = m.canManageTeam != null ? !!m.canManageTeam : user.canManageTeam;
            } else {
              user.role = (v === 'custom' && t) ? 'custom' : v;
              user.roleCustom = (v === 'custom' && t) ? t : null;
              user.roleLabel = user.roleCustom || roleLabel(v);
            }
          }
        } else {
          const out = await api.setTeamRole(user.id, 'admin', t);
          if (out && out.member) {
            user.roleCustom = out.member.roleCustom || null;
            user.roleLabel = out.member.roleLabel || 'Admin';
          } else {
            user.roleCustom = t || null;
          }
        }
        if (nextDept !== prevDept) {
          const deptOut = await api.setTeamDepartment(user.id, nextDept);
          if (deptOut && deptOut.member) user.department = deptOut.member.department || '';
          else user.department = nextDept;
        }
        box.hidden = true; box.replaceChildren();
        showApp();
        refreshTeamPanel();
        if (window.QSDashHome && window.QSDashHome.refresh) window.QSDashHome.refresh();
        toast('Profile role & department updated', 'ok');
      } catch (err) {
        save.disabled = false;
        toast(err.message || 'Could not update profile', 'err');
      }
    });

    if (isSysAdmin) {
      box.replaceChildren(deptSel, deptCustom, adminChip, title, save, cancel);
      deptSel.focus();
    } else {
      box.replaceChildren(deptSel, deptCustom, sel, title, save, cancel);
      sel.focus();
    }
  }

  /* Team panel. Columns: name, contact, stored-role badge, last sign-in (from
     the sessions table), and the role control.

     Every member may READ it; only an owner or the designated admin gets the
     role control and the contact column. The server enforces both halves — it
     omits `email` from other members' rows for a non-manager, and POST
     /api/team/role keeps its own owner gate — so this is presentation, not the
     boundary. `canManageTeam` in the response says which view to render.

     The EDIT cell holds the role select and, for a titleable row, the title
     input — separate on purpose: the title is what a member typed, the badge
     is their STORED role, and neither ever reflects elevation. The INFO cell
     opens the member card, which every member may open and only a manager may
     act from. */
  /* ---------- member info card ----------
     The eye at the end of a team row opens one card with everything the server
     is willing to show THIS actor about that member: display details for
     everyone, and the remove button only when the server said this actor
     manages the team.

     The card is presentation, not the boundary. DELETE /api/team/members/:id
     keeps its own owner gate and refuses your own row, the OWNER_EMAIL row and
     an elevated row, so a client that forges the manage flag gets nothing but
     a refusal. */
  let teamMembers = [];
  let teamCanManage = false;
  let memberInFocus = null;

  function memberById(id) {
    return teamMembers.find((m) => m && m.id === id) || null;
  }

  function closeDialog(id) {
    const dlg = $(id);
    if (!dlg) return;
    if (typeof dlg.close === 'function' && dlg.open) dlg.close();
    else dlg.removeAttribute('open');
  }

  /* --- member card: reach-out helpers ------------------------------------
     Everything below reads display data the member published about
     THEMSELVES in Settings, plus one bit of present-tense state. The card is
     presentation; the server remains the boundary, so nothing here decides
     who may see what. */

  /* A stable hue from a string, so the same person is the same colour on every
     screen and nothing has to be stored or agreed on. */
  function tintFrom(seed) {
    let h = 0;
    const s = String(seed || '?');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h % 360;
  }
  function applyAvatarTint(el, seed) {
    if (!el) return;
    const hue = tintFrom(seed);
    el.style.background = 'hsl(' + hue + ' 62% 88%)';
    el.style.color = 'hsl(' + hue + ' 58% 26%)';
  }

  /* Ten minutes reads as "here now"; before that the honest minute count, and
     before that the sign-in date. It uses only lastLogin, which the team list
     already carries, so there is no new endpoint and nothing to keep fresh. */
  function statusOf(lastLogin) {
    const d = parseStamp(lastLogin);
    if (!d) return { live: false, text: 'Not signed in yet' };
    const mins = (Date.now() - d.getTime()) / 60000;
    if (mins >= -2 && mins < 10) return { live: true, text: 'Active now' };
    if (mins >= 10 && mins < 60) return { live: false, text: 'Last seen ' + Math.max(1, Math.round(mins)) + ' min ago' };
    return { live: false, text: 'Last sign-in ' + fmtDate(d) };
  }

  /* wa.me wants the international number with no + and no spaces. A bare
     10-digit number is read as this workspace's own country code; a number
     that already carries one is left exactly as the member typed it. */
  function waHref(phone) {
    const digits = String(phone || '').replace(/[^0-9]/g, '');
    if (digits.length < 10) return '';
    return 'https://wa.me/' + (digits.length === 10 ? '91' + digits : digits);
  }

  /* Three hearts lift off the kudos button and fade, drawn as SVG so the
     colour and shape are the same on every device. Decorative: the button's
     aria-pressed and the tally already say what happened. */
  const HEART_INKS = ['#E5304A', '#F2618A', '#FF7A59'];
  const HEART_PATH = 'M12 20.4S3.9 15.6 2.2 11.2A5.4 5.4 0 0 1 12 6.1a5.4 5.4 0 0 1 9.8 5.1c-1.7 4.4-9.8 9.2-9.8 9.2Z';
  function heartBurst(host) {
    if (!host || !host.isConnected) return;
    const box = document.createElement('span');
    box.className = 'heart-burst';
    box.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 3; i++) {
      const heart = document.createElement('i');
      const size = 13 + Math.round(Math.random() * 5);
      heart.style.color = HEART_INKS[i % HEART_INKS.length];
      /* The button sits at the right edge of the card, so the hearts drift
         left and up - never off the card and never over the name. */
      heart.style.setProperty('--dx', (-16 - i * 13 - Math.round(Math.random() * 6)) + 'px');
      heart.style.setProperty('--dy', (-30 - Math.round(Math.random() * 18)) + 'px');
      heart.style.setProperty('--rot', (i === 1 ? 0 : (i - 1) * 14) + 'deg');
      heart.style.animationDelay = (i * 85) + 'ms';
      heart.innerHTML = '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size +
        '" aria-hidden="true"><path fill="currentColor" d="' + HEART_PATH + '"/></svg>';
      box.appendChild(heart);
    }
    host.appendChild(box);
    setTimeout(() => { if (box.parentNode) box.parentNode.removeChild(box); }, 1800);
  }

  function paintLike(m) {
    const b = $('miLike');
    if (b) {
      const on = !!(m && m.likedByMe);
      b.classList.toggle('is-liked', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.title = on ? 'Remove your kudos' : 'Give kudos';
    }
    const c = $('miLikeCount');
    if (c) c.textContent = String((m && Number(m.likes)) || 0);
  }

  /* One vote per member per member is enforced by the server's unique pair;
     this only paints whatever answer comes back, so a double click simply
     flips twice and lands where the server says it should. */
  async function toggleLike() {
    const m = memberInFocus;
    if (!m) return;
    try {
      const out = await api.toggleMemberLike(m.id);
      m.likes = Number(out && out.likes) || 0;
      m.likedByMe = !!(out && out.likedByMe);
      paintLike(m);
      /* Only a vote that landed and is now on earns the celebration; taking a
         kudos back is a quiet act. */
      if (m.likedByMe) {
        heartBurst($('miLike'));
        const c = $('miLikeCount');
        if (c) {
          c.classList.remove('is-bumped');
          void c.offsetWidth;
          c.classList.add('is-bumped');
        }
      }
    } catch (err) {
      toast(err.message || 'Could not save that', 'err');
    }
  }

  function openMemberInfo(memberId) {
    const m = memberById(memberId);
    const dlg = $('memberInfo');
    if (!m || !dlg) return;
    memberInFocus = m;
    /* Badge word, never a label derived from elevation: the card shows the
       stored role like every other surface does. */
    const pwr = storedPowerWord(m);
    const set = (id, val, mutedFlag) => {
      const el = $(id);
      if (!el) return;
      el.textContent = val;
      el.classList.toggle('is-muted', !!mutedFlag);
    };
    /* A link the member has not published is removed rather than greyed out:
       there is nothing to click, and a dead pill is worse than no pill. */
    const setLink = (id, href) => {
      const el = $(id);
      if (!el) return;
      if (href) { el.href = href; el.hidden = false; }
      else { el.removeAttribute('href'); el.hidden = true; }
    };
    if ($('miAvatar')) {
      $('miAvatar').innerHTML = avatarInnerHtml(m, '?');
      $('miAvatar').classList.toggle('has-photo', !!m.hasPhoto);
    }
    const roleClean = powerLabel(pwr);
    const deptClean = String(m.department || '').trim();
    const subCore = (deptClean && deptClean.toLowerCase() !== roleClean.toLowerCase())
      ? (deptClean + ' · ' + roleClean)
      : roleClean;
    set('miName', m.name || '—');
    set('miSubtitle', subCore + (m.disabled ? ' · Disabled' : ''));
    /* Every member receives these fields — the eye opens the same card for
       everyone — so this is an honest reading of the row, never an unhide. */
    set('miEmail', m.email || 'Not shared', !m.email);
    set('miPhone', m.phone || 'Not added yet', !m.phone);
    set('miDepartment', deptClean || '—', !deptClean);
    set('miRole', roleClean);
    const firstStamp = parseStamp(m.firstSignIn) || (parseStamp(m.lastLogin) ? parseStamp(m.createdAt) : null);
    const lastStamp = parseStamp(m.lastLogin);
    set('miFirst', firstStamp ? fmtDate(firstStamp) : 'Not signed in yet', !firstStamp);
    set('miLast', lastStamp ? fmtDate(lastStamp) : 'Not signed in yet', !lastStamp);
    set('miNote', '');
    /* Reach-out row and present state. The links are what this member chose to
       publish about themselves in Settings, so showing them to the team is not
       an unhide. Each pill is drawn from the saved profile value: the number
       becomes WhatsApp, the account address becomes the mail link, and an
       empty value hides the pill rather than greying it out. */
    applyAvatarTint($('miAvatar'), m.email || m.name);
    const st = m.disabled ? { text: 'Account disabled', live: false } : statusOf(m.lastLogin);
    if ($('miStatus')) $('miStatus').textContent = st.text;
    if ($('miStatusDot')) $('miStatusDot').classList.toggle('is-live', st.live);
    setLink('miWa', waHref(m.phone));
    setLink('miIg', m.instagram);
    setLink('miLi', m.linkedin);
    setLink('miCustom', m.custom);
    /* "Contact him directly" opens the member's own address in the reader's
       mail app. It is the same contact detail the row already carries, so it
       confers nothing new — it is a button where the copy pill used to be. */
    setLink('miContact', m.email ? 'mailto:' + m.email : '');
    paintLike(m);
    const manage = $('miManage');
    if (manage) {
      const targetSysAdmin = m.isSystemAdmin != null ? !!m.isSystemAdmin : !!(m.isAdmin || String(m.role || '').toLowerCase() === 'admin');
      const targetRowAdmin = !!(m.isAdmin || String(m.role || '').toLowerCase() === 'admin');
      const blockedTarget = (targetSysAdmin && (!user || m.id !== user.id)) || (targetRowAdmin && !(user && user.isAdmin));
      manage.hidden = !teamCanManage || blockedTarget;
    }
    const disBtn = $('miToggleDisable');
    if (disBtn) {
      disBtn.hidden = !!(user && m.id === user.id);
      disBtn.textContent = m.disabled ? 'Enable user' : 'Disable user';
    }
    /* Sign-in times answer "when was this person last active". An owner/admin
       may read everyone's; every other account reads its OWN row and nothing
       else — so whoever signed in can still see when they signed in. For
       anyone else the status line and both rows are removed outright, not
       greyed. teamCanManage is the SERVER's flag, the same one the EDIT cell
       and the role control follow, and it starts false, so this fails closed. */
    const seeSignIn = !!teamCanManage || !!(user && m && m.id === user.id);
    ['miStatusRow', 'miFirstRow', 'miLastRow'].forEach((id) => {
      const el = $(id);
      if (el) el.hidden = !seeSignIn;
    });
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
  }

  /* Removal is irreversible, so the warning is a real dialog that names the
     account and spells out what leaves with it, and NOTHING is sent until the
     second click. The counts come back in the response and are read out in the
     toast, so the scope is confirmed after the fact as well as before. */
  function askRemoveMember() {
    const m = memberInFocus;
    const dlg = $('deleteConfirm');
    if (!m || !dlg) return;
    const set = (id, val) => { const el = $(id); if (el) el.textContent = val; };
    set('dcName', m.name || '—');
    set('dcEmail', m.email || '');
    set('dcNote', '');
    const btn = $('dcConfirm');
    if (btn) { btn.disabled = false; btn.textContent = 'Delete permanently'; }
    closeDialog('memberInfo');
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
  }

  async function confirmRemoveMember() {
    const m = memberInFocus;
    const note = $('dcNote');
    const btn = $('dcConfirm');
    if (!m) return;
    if (btn) { btn.disabled = true; btn.textContent = 'Deleting…'; }
    if (note) note.textContent = '';
    try {
      const out = await api.deleteTeamMember(m.id);
      const rc = (out && out.removed) || {};
      const bits = [];
      const push = (n, one, many) => { if (n) bits.push(n + ' ' + (n === 1 ? one : many)); };
      push(rc.proposals, 'quotation', 'quotations');
      push(rc.customers, 'customer', 'customers');
      push(rc.tasks, 'task', 'tasks');
      push(rc.galleryUploads, 'photo', 'photos');
      push(rc.sessions, 'active session', 'active sessions');
      closeDialog('deleteConfirm');
      memberInFocus = null;
      toast('Removed ' + (m.name || 'member') + (bits.length ? ' — ' + bits.join(', ') : ''), 'ok');
      await refreshTeamPanel();
      loadAdminStats();
    } catch (err) {
      if (note) note.textContent = err.message || 'Could not remove this member';
      if (btn) { btn.disabled = false; btn.textContent = 'Delete permanently'; }
      toast(err.message || 'Could not remove this member', 'err');
    }
  }

  const TEAM_DEPARTMENTS = [
    'Sales', 'Design', 'Procurement', 'Projects',
    'Engineer', 'Site Engineer', 'Accounts', 'Management'
  ];

  const TEAM_ROLES = [
    { value: 'admin', label: 'Admin' },
    { value: 'manager', label: 'Manager' },
    { value: 'sales', label: 'Editor' },
    { value: 'viewer', label: 'Viewer' }
  ];

  function deptToneAndIcon(label) {
    const k = String(label || '').trim().toLowerCase();
    if (k === 'super admin' || k === 'admin') {
      return {
        tone: 'super',
        icon: '<svg class="role-pill-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9.5 11.2 2.5 2.5 2.5-2.5"/></svg>'
      };
    }
    if (k === 'owner') {
      return {
        tone: 'owner',
        icon: '<svg class="role-pill-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="15" cy="9" r="3.5"/><path d="m12.5 11.5-6.5 6.5"/><path d="m8 16 2 2"/><path d="m10 14 1.8 1.8"/></svg>'
      };
    }
    if (k === 'management' || k === 'manager') {
      return {
        tone: 'management',
        icon: '<svg class="role-pill-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M3 13h18"/><path d="M12 12v2"/></svg>'
      };
    }
    if (k === 'sales' || k === 'editor') {
      return {
        tone: 'sales',
        icon: '<svg class="role-pill-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 17l6-6 4 4 8-8"/><path d="M17 7h4v4"/></svg>'
      };
    }
    if (/(engineer|design|estimation|technical|site|viewer)/.test(k)) {
      return {
        tone: 'tech',
        icon: '<svg class="role-pill-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.86 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>'
      };
    }
    if (/(production|procurement|stores|quality|dispatch)/.test(k)) {
      return {
        tone: 'ops',
        icon: '<svg class="role-pill-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>'
      };
    }
    if (/(accounts|hr)/.test(k)) {
      return {
        tone: 'finance',
        icon: '<svg class="role-pill-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>'
      };
    }
    return {
      tone: 'default',
      icon: '<svg class="role-pill-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v4l2.5 2.5"/></svg>'
    };
  }

  function deptBadgeHtml(dep, fallback) {
    const label = String(dep || fallback || '').trim();
    if (!label) return '<span class="muted">—</span>';
    const meta = deptToneAndIcon(label);
    const superCls = meta.tone === 'super' ? ' is-super' : '';
    return '<span class="badge badge-dept' + superCls + '" data-dept-tone="' + escapeHtml(meta.tone) + '">' +
      meta.icon + '<span>' + escapeHtml(label) + '</span></span>';
  }

  function deptOptionsHtml(dep, serverDepts) {
    const current = String(dep || '');
    const list = [];
    const seen = new Set();
    const add = (d) => {
      const raw = typeof d === 'string' ? d : (d && (d.name || d.label));
      const val = String(raw || '').trim();
      if (!val || val.toLowerCase() === 'super admin' || seen.has(val)) return;
      seen.add(val);
      list.push(val);
    };
    TEAM_DEPARTMENTS.forEach(add);
    if (Array.isArray(serverDepts)) serverDepts.forEach(add);
    const known = list.includes(current);
    let opts = '<option value=""' + (!current ? ' selected' : '') + '>— Select Department —</option>';
    opts += list.map((d) =>
      '<option value="' + escapeHtml(d) + '"' + (current === d ? ' selected' : '') + '>' + escapeHtml(d) + '</option>'
    ).join('');
    if (current && !known) {
      opts += '<option value="' + escapeHtml(current) + '" selected>' + escapeHtml(current) + '</option>';
    }
    opts += '<option value="__custom__">+ Custom — type below</option>';
    return opts;
  }

  function roleOptionsHtml(role, roleCustom, customRoles) {
    let current = String(role || '').toLowerCase();
    if (current === 'production' || current === 'site_engineer' || current === 'editor') {
      current = 'sales';
    }
    const cRoles = Array.isArray(customRoles) ? customRoles : [];
    const matchedCustom = current === 'custom' && roleCustom
      ? cRoles.find((cr) => cr && cr.label && cr.label.toLowerCase() === String(roleCustom).trim().toLowerCase())
      : null;
    const known = TEAM_ROLES.some((r) => r.value === current);
    let opts = '<option value=""' + (!current ? ' selected' : '') + '>— Select Role —</option>';
    opts += TEAM_ROLES.map((r) =>
      '<option value="' + escapeHtml(r.value) + '"' + (!matchedCustom && current === r.value ? ' selected' : '') + '>' + escapeHtml(r.label) + '</option>'
    ).join('');
    if (cRoles.length) {
      opts += cRoles.map((cr) =>
        '<option value="customRole:' + escapeHtml(cr.id) + '"' + (matchedCustom && matchedCustom.id === cr.id ? ' selected' : '') + '>' + escapeHtml(cr.label) + '</option>'
      ).join('');
    }
    if (current && current !== 'custom' && !known) {
      const fallbackLabel = powerLabel(current) || (role || current);
      opts += '<option value="' + escapeHtml(current) + '" selected>' + escapeHtml(fallbackLabel) + '</option>';
    }
    const isFreeCustom = current === 'custom' && !matchedCustom;
    const customLabel = isFreeCustom && roleCustom ? '+ Custom (' + roleCustom + ')' : '+ Custom — type below';
    opts += '<option value="custom"' + (isFreeCustom ? ' selected' : '') + '>' + escapeHtml(customLabel) + '</option>';
    return opts;
  }

  function fmtTeamDate(iso) {
    const d = parseStamp(iso);
    if (!d) return '<span class="team-never-signed">Not signed in yet</span>';
    const mins = (Date.now() - d.getTime()) / 60000;
    const isLive = mins >= -2 && mins < 10;
    const datePart = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    const timePart = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
    return '<span class="team-date-line">' + escapeHtml(datePart) + '</span>' +
      '<span class="team-time-line">' +
      (isLive ? '<span class="team-live-dot" title="Active now" aria-hidden="true"></span>' : '') +
      escapeHtml(timePart) +
      (isLive ? ' <span class="team-live-tag">Active</span>' : '') +
      '</span>';
  }

  async function refreshTeamPanel() {
    const body = $('teamBody');
    if (!body) return;
    try {
      const r = await api.listTeam();
      const members = (r && r.members) || [];
      const customDepts = (r && r.ars && r.ars.customDepts) || [];
      const customRoles = (r && r.ars && r.ars.customRoles) || [];
      const serverDepts = [].concat((r && r.departments) || [], customDepts);
      teamMembers = members;
      const manage = canManage() && (r && r.canManageTeam != null ? !!r.canManageTeam : true);
      teamCanManage = manage;
      if ($('teamAccessPill')) $('teamAccessPill').textContent = manage ? 'Admin access' : 'Read-only';

      const bulkBar = $('bulkActionBar');
      if (bulkBar) {
        bulkBar.hidden = !manage;
        if (manage) wireBulkActions();
      }

      const showCheck = !!manage;
      const showSignIn = !!manage;
      const showEdit = !!manage;
      const COLS = 3 + (showCheck ? 1 : 0) + (showSignIn ? 1 : 0) + (showEdit ? 1 : 0);

      if ($('teamThCheck')) $('teamThCheck').hidden = !showCheck;
      if ($('teamThSignIn')) $('teamThSignIn').hidden = !showSignIn;
      if ($('teamThEdit')) $('teamThEdit').hidden = !showEdit;
      if ($('teamBulkSelectAll')) {
        $('teamBulkSelectAll').checked = false;
        $('teamBulkSelectAll').indeterminate = false;
      }
      if ($('teamHeadSelectAll')) {
        $('teamHeadSelectAll').checked = false;
        $('teamHeadSelectAll').indeterminate = false;
      }

      const emailIcon = '<svg class="contact-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2.5"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>';
      const phoneIcon = '<svg class="contact-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>';
      const eyeIcon = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/></svg>';

      body.innerHTML = members.map((m) => {
        const titleId = 'teamTitle_' + m.id;
        const isSystemAdmin = m.isSystemAdmin != null ? !!m.isSystemAdmin : !!(m.isAdmin || String(m.role || '').toLowerCase() === 'admin');
        const isRowAdmin = !!(m.isAdmin || String(m.role || '').toLowerCase() === 'admin');
        const isLockedAdmin = isSystemAdmin || (isRowAdmin && !(user && user.isAdmin));
        const avHue = tintFrom(m.email || m.name);
        const avStyle = m.hasPhoto ? '' : (' style="--av-hue:' + avHue + '"');
        const contact = '<div class="contact-stack">' +
          (m.email ? '<div class="contact-row"><span class="contact-ico-slot" aria-hidden="true">' + emailIcon + '</span><span class="contact-text">' + escapeHtml(m.email) + '</span></div>' : '') +
          (m.phone ? '<div class="contact-row"><span class="contact-ico-slot" aria-hidden="true">' + phoneIcon + '</span><span class="contact-text">' + escapeHtml(m.phone) + '</span></div>' : '') +
          (!m.email && !m.phone ? '<div class="contact-row"><span class="contact-ico-slot" aria-hidden="true"></span><span class="muted">—</span></div>' : '') +
          '</div>';
        const checkboxCell = showCheck
          ? (isLockedAdmin
              ? '<td class="team-check-cell"><input type="checkbox" class="team-checkbox team-bulk-check-locked" disabled aria-label="' + escapeHtml(m.name) + ' cannot be selected"></td>'
              : '<td class="team-check-cell"><input type="checkbox" class="team-checkbox team-bulk-check" data-bulk-id="' + escapeHtml(m.id) + '" aria-label="Select ' + escapeHtml(m.name) + '"></td>')
          : '';
        const nameCell = '<td class="team-name-cell"><div class="team-member-block"><div class="team-member-head"><span class="team-mini-av' + (m.hasPhoto ? ' has-photo' : '') + '"' + avStyle + ' aria-hidden="true">' + avatarInnerHtml(m, '?') + '</span><div class="team-member-title"><span class="team-member-name">' + escapeHtml(m.name) + '</span>' + (m.disabled ? '<span class="badge expired">Disabled</span>' : '') + '</div></div>' + contact + '</div></td>';
        const roleText = roleLabel(m);
        const deptText = String(m.department || '').trim();
        const showDeptSub = Boolean(deptText && deptText.toLowerCase() !== String(roleText || '').toLowerCase());
        const roleCell = '<td class="team-role-cell"><div class="team-role-stack">' +
          '<div class="team-role-badges">' + deptBadgeHtml(roleText) + '</div>' +
          (showDeptSub ? '<span class="team-dept-sub">' + escapeHtml(deptText) + '</span>' : '') +
          '</div></td>';
        const signInCell = showSignIn ? '<td class="team-signin-cell">' + fmtTeamDate(m.lastLogin) + '</td>' : '';
        const eyeCell = '<td class="team-info-cell"><button type="button" class="team-info-btn" data-info="' + escapeHtml(m.id) +
          '" aria-label="View profile for ' + escapeHtml(m.name) + '" title="View profile">' + eyeIcon + '</button></td>';

        if (!manage) {
          return '<tr data-member="' + escapeHtml(m.id) + '" class="team-readonly">' +
            nameCell + roleCell + eyeCell +
          '</tr>';
        }
        if (isLockedAdmin) {
          return '<tr data-member="' + escapeHtml(m.id) + '">' +
            checkboxCell + nameCell + roleCell + signInCell +
            '<td class="team-edit-cell"><span class="team-perm-label">' + (isSystemAdmin ? 'Admin (permanent)' : 'Admin (Admin only)') + '</span></td>' +
            eyeCell +
          '</tr>';
        }
        return '<tr data-member="' + escapeHtml(m.id) + '">' +
          checkboxCell + nameCell + roleCell + signInCell +
          '<td class="team-edit-cell"><div class="team-edit-stack">' +
            '<select class="team-dept-select" data-team-dept="' + escapeHtml(m.id) + '" data-current="' + escapeHtml(m.department || '') + '" aria-label="Department for ' + escapeHtml(m.name) + '">' +
              deptOptionsHtml(m.department, serverDepts) +
            '</select>' +
            '<input type="text" class="team-title-input team-dept-custom" id="' + escapeHtml(titleId) + '_dept' +
            '" data-team-dept-custom="' + escapeHtml(m.id) + '" maxlength="60" value="' + escapeHtml(m.departmentCustom || '') + '"' +
            ' placeholder="Type custom department"' +
            (m.department === '__custom__' ? '' : ' hidden') + ' aria-label="Custom department for ' + escapeHtml(m.name) + '" />' +
            '<select data-team-user="' + escapeHtml(m.id) + '" class="team-role-select" aria-label="Role for ' + escapeHtml(m.name) + '">' +
              roleOptionsHtml(m.role, m.roleCustom, customRoles) +
            '</select>' +
            '<input type="text" class="team-title-input team-role-custom" id="' + escapeHtml(titleId) + '_role' +
            '" data-team-role-custom="' + escapeHtml(m.id) + '" maxlength="60" value="' + escapeHtml(m.roleCustom || '') + '"' +
            ' placeholder="Type custom role"' +
            (m.role === 'custom' && !(m.roleCustom && customRoles.some((cr) => cr && cr.label && cr.label.toLowerCase() === String(m.roleCustom).trim().toLowerCase())) ? '' : ' hidden') + ' aria-label="Custom role for ' + escapeHtml(m.name) + '" />' +
          '</div></td>' +
          eyeCell +
        '</tr>';
      }).join('') || '<tr><td colspan="' + COLS + '" class="empty">No members.</td></tr>';
      if (!manage && members.length) {
        body.insertAdjacentHTML('beforeend',
          '<tr><td colspan="' + COLS + '" class="empty micro">Read-only — Only admin or owner can change roles. Your role: ' +
          escapeHtml(roleLabel(user)) + '.</td></tr>');
      }
      updateBulkBar();

      const applyRole = async (memberId, role, titleVal, confirmPassword) => {
        const out = await api.setTeamRole(memberId, role, titleVal, confirmPassword);
        if (out && out.note) toast(out.note, 'ok');
        if (memberId === user.id && out && out.member) {
          user.role = out.member.role;
          user.roleCustom = out.member.roleCustom || null;
          user.roleLabel = out.member.roleLabel || roleLabel(out.member.role);
          user.canWrite = out.member.canWrite;
          user.canManageTeam = out.member.canManageTeam;
          if (out.member.isAdmin != null) user.isAdmin = !!out.member.isAdmin;
          if (out.member.isSystemAdmin != null) user.isSystemAdmin = !!out.member.isSystemAdmin;
          if (out.member.fullAccess != null) user.fullAccess = !!out.member.fullAccess;
          user.seesAll = !!(user.fullAccess || user.isAdmin || ['owner', 'manager'].includes(String(user.role || '').toLowerCase()));
          showApp();
          if (!canManage() && document.querySelector('[data-settings="team"].selected')) {
            showSettings('profile');
          }
        }
        return out;
      };

      body.querySelectorAll('.team-dept-select').forEach((sel) => {
        sel.addEventListener('change', async () => {
          const id = sel.getAttribute('data-team-dept');
          const current = sel.getAttribute('data-current') || '';
          const row = sel.closest('tr');
          const customInput = row ? row.querySelector('.team-dept-custom') : null;
          let value = sel.value;

          if (value === '__custom__') {
            if (customInput) {
              customInput.hidden = false;
              customInput.focus();
            }
            return;
          }

          if (customInput) customInput.hidden = true;

          const targetMember = teamMembers.find((m) => m.id === id);
          const prevDept = targetMember ? (targetMember.department || '') : current;
          if (targetMember) targetMember.department = value;
          const deptSub = row ? row.querySelector('.team-dept-sub') : null;
          if (deptSub) deptSub.textContent = value || '';

          sel.disabled = true;
          try {
            const out = await api.setTeamDepartment(id, value);
            if (id === user.id && out && out.member) {
              user.department = out.member.department || '';
              showApp();
            }
            if (out && out.member && out.member.department && out.member.department !== value.trim().slice(0, 40)) {
              toast('Department saved as ' + out.member.department, 'ok');
            } else {
              toast('Department updated', 'ok');
            }
            await refreshTeamPanel();
          } catch (err) {
            if (targetMember) targetMember.department = prevDept;
            toast(err.message || 'Could not change department', 'err');
            sel.disabled = false;
            sel.value = current;
            if (deptSub) deptSub.textContent = prevDept || '';
          }
        });
      });

      /* Custom department input */
      body.querySelectorAll('.team-dept-custom').forEach((input) => {
        let saving = false;
        const saveCustomDept = async () => {
          if (saving || input.disabled) return;
          const id = input.getAttribute('data-team-dept-custom');
          const value = input.value.trim();
          if (!value) {
            toast('Please enter a department name', 'err');
            await refreshTeamPanel();
            return;
          }
          saving = true;
          input.disabled = true;
          try {
            const out = await api.setTeamDepartment(id, value);
            if (id === user.id && out && out.member) {
              user.department = out.member.department || '';
              showApp();
            }
            toast('Department updated', 'ok');
            await refreshTeamPanel();
          } catch (err) {
            toast(err.message || 'Could not save department', 'err');
            input.disabled = false;
            await refreshTeamPanel();
          } finally {
            saving = false;
          }
        };
        input.addEventListener('change', saveCustomDept);
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); saveCustomDept(); }
          else if (e.key === 'Escape') { e.preventDefault(); saving = true; refreshTeamPanel(); }
        });
      });

      /* Role select */
      body.querySelectorAll('.team-role-select').forEach((sel) => {
        let prevRole = sel.value;
        sel.addEventListener('change', async () => {
          const id = sel.getAttribute('data-team-user');
          const row = sel.closest('tr');
          const customInput = row ? row.querySelector('.team-role-custom') : null;
          const memberName = (row && row.querySelector('.team-member-name') && row.querySelector('.team-member-name').textContent) || 'this member';
          const value = sel.value;

          if (value === 'custom') {
            if (customInput) {
              customInput.hidden = false;
              customInput.focus();
            }
            return;
          }

          if (customInput) customInput.hidden = true;

          sel.disabled = true;
          try {
            const targetRoleName = privilegedRoleLabel(value);
            const authRes = await runWithRolePassword(
              value,
              (pw) => applyRole(id, value, '', pw),
              'Assigning ' + targetRoleName + ' role to ' + memberName + ' requires the role authorization password.'
            );
            if (!authRes.ok) {
              sel.value = prevRole;
              if (customInput) customInput.hidden = prevRole !== 'custom';
              sel.disabled = false;
              return;
            }
            prevRole = value;
            toast('Role updated', 'ok');
            await refreshTeamPanel();
          } catch (err) {
            toast(err.message || 'Could not change role', 'err');
            sel.value = prevRole;
            if (customInput) customInput.hidden = prevRole !== 'custom';
            sel.disabled = false;
            await refreshTeamPanel();
          }
        });
      });

      /* Custom role input */
      body.querySelectorAll('.team-role-custom').forEach((input) => {
        let saving = false;
        const saveCustomRole = async () => {
          if (saving || input.disabled) return;
          const id = input.getAttribute('data-team-role-custom');
          const value = input.value.trim();
          if (!value) {
            toast('Please enter a role name', 'err');
            await refreshTeamPanel();
            return;
          }
          saving = true;
          input.disabled = true;
          try {
            const authRes = await runWithRolePassword(
              'custom',
              (pw) => applyRole(id, 'custom', value, pw),
              'Assigning an Owner or Admin title requires the role authorization password.',
              value
            );
            if (!authRes.ok) {
              input.disabled = false;
              await refreshTeamPanel();
              return;
            }
            toast('Role updated', 'ok');
            await refreshTeamPanel();
          } catch (err) {
            toast(err.message || 'Could not save role', 'err');
            input.disabled = false;
            await refreshTeamPanel();
          } finally {
            saving = false;
          }
        };
        input.addEventListener('change', saveCustomRole);
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); saveCustomRole(); }
          else if (e.key === 'Escape') { e.preventDefault(); saving = true; refreshTeamPanel(); }
        });
      });

      /* The card opens for everyone; what it offers inside is decided from
         teamCanManage, which the server set — this listener is only the
         click, never the permission. */
      body.querySelectorAll('.team-info-btn').forEach((btn) => {
        btn.addEventListener('click', () => openMemberInfo(btn.getAttribute('data-info')));
      });
      if (memberInFocus && $('memberInfo') && $('memberInfo').hasAttribute('open')) {
        const updatedFocus = memberById(memberInFocus.id);
        if (updatedFocus) openMemberInfo(updatedFocus.id);
      }
    } catch (err) {
      teamMembers=[];teamCanManage=false;
      body.innerHTML = '<tr><td colspan="6" class="empty">' + escapeHtml(err.message || 'Could not load team') + (err.data?.code==='MEMBERSHIP_REQUIRED'?' <button type="button" class="text-link" data-workspace-access>Request company access</button>':'') + '</td></tr>';
    }
  }


  function fillSendSelect(preferId) {
    const sel = $('sendSelect');
    if (!sel) return;
    const cur = preferId || sel.value;
    if (!allProposals.length) {
      sel.innerHTML = '<option value="">No cloud proposals yet</option>';
      return;
    }
    sel.innerHTML = allProposals.map((p) => {
      const label = (p.customer || 'Untitled') + ' — ' + (p.ref || p.id);
      return '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(label) + '</option>';
    }).join('');
    if (cur && allProposals.some((p) => p.id === cur)) sel.value = cur;
  }

  let sendLoad = 0, sendLoadedId = null;
  async function refreshSendPanel() {
    const requestId = ++sendLoad;
    fillSendSelect();
    const id = $('sendSelect') && $('sendSelect').value;
    if (sendLoadedId !== id) { ['sendMessage','sendRecipientName','sendRecipientTo'].forEach(key=>{ if ($(key)) $(key).value=''; }); sendLoadedId=id; }
    lastLaunch = null;
    lastSendId = null;
    lastSendChannel = null;
    if ($('btnSendLaunch')) $('btnSendLaunch').hidden = true;
    if ($('btnSendCopy')) $('btnSendCopy').hidden = true;
    if ($('sendResult')) {
      $('sendResult').style.display = 'none';
      $('sendResult').className = 'banner info';
    }
    if (!id) {
      if ($('sendsBody')) {
        $('sendsBody').innerHTML = emptyState('Choose a quotation.','Its sharing history will appear here.','↗');
      }
      if ($('sendMessage')) $('sendMessage').value = '';
      return;
    }
    try {
      const [preview, sends] = await Promise.all([
        api.sendPreview(id),
        api.listSends(id)
      ]);
      if (requestId !== sendLoad || $('sendSelect').value !== id) return;
      if ($('sendRecipientName') && !$('sendRecipientName').value) {
        $('sendRecipientName').value = preview.defaultRecipientName || '';
      }
      if ($('sendRecipientTo') && !$('sendRecipientTo').value) {
        const ch = ($('sendChannel') && $('sendChannel').value) || 'whatsapp_manual';
        $('sendRecipientTo').value = ch === 'email_manual'
          ? (preview.defaultEmail || '')
          : (preview.defaultWhatsApp || '');
      }
      if ($('sendMessage') && !$('sendMessage').value.trim()) {
        const cust = preview.defaultRecipientName || 'there';
        const p = preview.proposal || {};
        $('sendMessage').value =
          'Dear ' + cust + ',\n\n' +
          'Please find your personalised rooftop solar proposal' +
          (p.capacity ? (' for ' + p.capacity + ' kWp') : '') +
          (p.ref ? (' (reference ' + p.ref + ')') : '') + '.\n\n' +
          'Secure proposal link (read-only):\n' +
          '[A secure link will be inserted when you prepare the send]\n\n' +
          'You can review the design, savings summary and next steps in your browser. ' +
          'A PDF can be downloaded from the same page.\n\n' +
          'Kind regards';
      }
      if ($('sendHonesty') && preview.honestyNote) {
        $('sendHonesty').textContent = 'Prepared ≠ sent · delivery not confirmed.';
      }
      renderSends((sends && sends.sends) || []);
    } catch (err) {
      if (requestId !== sendLoad || $('sendSelect').value !== id) return;
      banner('err', err.message || 'Could not load send centre');
    }
  }

  function renderSends(rows) {
    const body = $('sendsBody'); if (!body) return;
    if (!rows.length) { body.innerHTML = emptyState('Nothing shared yet.','Prepare a message to start the conversation.','↗'); return; }
    body.innerHTML = rows.map(s => '<article class="send-item"><span class="client-icon" aria-hidden="true">↗</span><div><strong>' + escapeHtml(s.recipientName || s.recipientTo || 'Customer') + '</strong><p>' + escapeHtml(s.channelLabel || s.channel) + '</p><span class="badge ' + (s.state === 'failed' || s.state === 'cancelled' ? 'rejected' : s.state === 'share_clicked' ? 'sent' : '') + '">' + escapeHtml(s.stateLabel || s.state) + '</span><p><small>' + escapeHtml(fmtDate(s.createdAt)) + '</small></p></div>' + (canEdit() && !['cancelled','failed'].includes(s.state) ? '<button type="button" class="text-link" data-cancel-send="' + escapeHtml(s.id) + '">Cancel</button>' : '') + '</article>').join('');
    body.querySelectorAll('[data-cancel-send]').forEach(btn=>btn.addEventListener('click',async()=>{btn.disabled=true;try{await api.updateSendState(btn.dataset.cancelSend,'cancelled');await refreshSendPanelKeepMessage();toast('Send cancelled', 'ok');}catch(err){toast(err.message || 'Could not cancel', 'err');btn.disabled=false;}}));
  }

  function invalidatePreparedSend() {
    if (!lastSendId) return;
    lastLaunch = null;
    lastSendId = null;
    lastSendChannel = null;
    if ($('btnSendLaunch')) $('btnSendLaunch').hidden = true;
    if ($('btnSendCopy')) $('btnSendCopy').hidden = true;
    const box = $('sendResult');
    if (box) {
      box.style.display = 'block';
      box.className = 'banner info';
      box.textContent = 'The recipient, channel, or message changed. Prepare it again before sharing or copying.';
    }
  }

  async function prepareSend() {
    const id = $('sendSelect') && $('sendSelect').value;
    if (!id) {
      toast('Select a proposal first', 'err');
      return;
    }
    const btn = $('btnSendPrepare');
    if (btn) btn.disabled = true;
    const draft = {
      channel: ($('sendChannel') && $('sendChannel').value) || 'whatsapp_manual',
      proposalFormat: ($('sendLinkFormat') && $('sendLinkFormat').value) || 'full',
      recipientName: ($('sendRecipientName') && $('sendRecipientName').value) || '',
      recipientTo: ($('sendRecipientTo') && $('sendRecipientTo').value) || '',
      messageBody: ($('sendMessage') && $('sendMessage').value) || ''
    };
    try {
      /* The server inserts the real link into the placeholder without losing
         any surrounding user-written text. */
      const r = await api.createSend(id, {
        ...draft,
        messageBody: draft.messageBody.trim() ? draft.messageBody : undefined,
        publishFirst: true,
        expiresInDays: 30
      });
      const formChanged = $('sendSelect').value !== id ||
        ($('sendChannel') && $('sendChannel').value !== draft.channel) ||
        ($('sendLinkFormat') && $('sendLinkFormat').value !== draft.proposalFormat) ||
        ($('sendRecipientName') && $('sendRecipientName').value !== draft.recipientName) ||
        ($('sendRecipientTo') && $('sendRecipientTo') && $('sendRecipientTo').value !== draft.recipientTo) ||
        ($('sendMessage') && $('sendMessage').value !== draft.messageBody);
      if (formChanged) {
        lastLaunch = null;
        lastSendId = null;
        lastSendChannel = null;
        if ($('btnSendLaunch')) $('btnSendLaunch').hidden = true;
        if ($('btnSendCopy')) $('btnSendCopy').hidden = true;
        toast('A draft was prepared, but the form changed while it was saving. Review it and prepare again.', 'err');
        await refreshAll();
        return;
      }
      lastLaunch = r.launch || null;
      lastSendId = r.send && r.send.id || null;
      lastSendChannel = draft.channel;
      if (r.launch && r.launch.portalUrl) {
        rememberCustomerPortalUrl(id, r.access && r.access.id, r.launch.portalUrl, draft.proposalFormat, r.version && r.version.id);
      }
      if ($('sendMessage') && r.send && r.send.messageBody) {
        $('sendMessage').value = r.send.messageBody;
      } else if ($('sendMessage') && r.launch && r.launch.copyText) {
        $('sendMessage').value = r.launch.copyText;
      }
      const box = $('sendResult');
      if (box) {
        box.style.display = 'block';
        box.className = 'banner on ok';
        box.innerHTML =
          '<strong>Prepared · not sent.</strong><br />' +
          'Customer link: <code style="word-break:break-all;font-size:12px">' +
          escapeHtml((r.launch && r.launch.portalUrl) || '') + '</code>' +
          '<div class="muted" style="margin-top:6px;font-size:12px">' +
          'Delivery not confirmed.' + '</div>';
      }
      if ($('btnSendLaunch')) {
        const canLaunch = !!(lastLaunch && (lastLaunch.whatsappUrl || lastLaunch.mailtoUrl));
        $('btnSendLaunch').hidden = !canLaunch;
        $('btnSendLaunch').textContent =
          lastLaunch && lastLaunch.whatsappUrl ? 'Open WhatsApp' :
          lastLaunch && lastLaunch.mailtoUrl ? 'Open email app' : 'Open channel';
      }
      if ($('btnSendCopy')) {
        $('btnSendCopy').textContent = lastSendChannel === 'copy_link' ? 'Copy link' : 'Copy message';
        $('btnSendCopy').hidden = false;
      }
      toast('Message prepared — not shared yet', 'ok');
      await refreshAll();
      if ($('sendSelect')?.value !== id) return;
      fillSendSelect(id);
      await refreshSendPanelKeepMessage();
    } catch (err) {
      toast(err.message || 'Could not prepare send', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function refreshSendPanelKeepMessage() {
    const id = $('sendSelect') && $('sendSelect').value;
    fillSendSelect(id);
    if (!id) return;
    try {
      const sends = await api.listSends(id);
      if ($('sendSelect')?.value !== id) return;
      renderSends((sends && sends.sends) || []);
    } catch (_) {}
    if ($('sendSelect')?.value !== id) return;
    if (lastLaunch) {
      if ($('btnSendCopy')) {
        $('btnSendCopy').textContent = lastSendChannel === 'copy_link' ? 'Copy link' : 'Copy message';
        $('btnSendCopy').hidden = false;
      }
      if ($('btnSendLaunch')) {
        const canLaunch = !!(lastLaunch.whatsappUrl || lastLaunch.mailtoUrl);
        $('btnSendLaunch').hidden = !canLaunch;
      }
    }
  }

  async function recordShareAction(note) {
    if (!lastSendId) {
      toast('Prepare a message first', 'err');
      return false;
    }
    try {
      const result = await api.updateSendState(lastSendId, 'share_clicked', note);
      const box = $('sendResult');
      if (box) {
        box.style.display = 'block';
        box.className = 'banner on ok';
        const actionText = lastSendChannel === 'copy_link' ? 'copied the customer link' : 'launched the channel or copied the message';
        box.innerHTML = '<strong>Share action started.</strong> This only records that you ' + actionText + '; delivery is not confirmed.';
      }
      toast('Share action started — delivery not confirmed', 'ok');
      await refreshAll();
      await refreshSendPanelKeepMessage();
      return !!(result && result.send);
    } catch (err) {
      toast('The action was started, but its status could not sync. ' + (err.message || 'Try again when online.'), 'err');
      return false;
    }
  }

  function launchChannel() {
    if (!lastLaunch) {
      toast('Prepare a send first', 'err');
      return;
    }
    const url = lastLaunch.whatsappUrl || lastLaunch.mailtoUrl;
    if (!url) {
      toast('This channel has no external launch URL — use Copy message', 'err');
      return;
    }
    try {
      window.open(url, '_blank', 'noopener,noreferrer');
      void recordShareAction(lastLaunch.whatsappUrl ? 'User initiated WhatsApp share' : 'User initiated email share');
    } catch (_) {
      toast('Could not launch the share app. The send remains a draft.', 'err');
    }
  }

  async function copySendMessage() {
    const text = (lastLaunch && lastLaunch.copyText) ||
      ($('sendMessage') && $('sendMessage').value) || '';
    if (!text) {
      toast('Nothing to copy', 'err');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      await recordShareAction(lastSendChannel === 'copy_link'
        ? 'User copied the customer link to clipboard'
        : 'User copied the message to clipboard');
    } catch (_) {
      toast('Copy failed — select the message text manually. The send remains a draft.', 'err');
    }
  }

  function fillPublishSelect(preferId) {
    const sel = $('publishSelect');
    if (!sel) return;
    const cur = preferId || sel.value;
    if (!allProposals.length) {
      sel.innerHTML = '<option value="">No cloud proposals yet</option>';
      return;
    }
    sel.innerHTML = allProposals.map((p) => {
      const label = (p.customer || 'Untitled') + ' — ' + (p.ref || p.id) + ' · ' + (STATUS_LABEL[p.status] || p.status);
      return '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(label) + '</option>';
    }).join('');
    if (cur && allProposals.some((p) => p.id === cur)) sel.value = cur;
  }

  const PORTAL_MAP_LS_KEY = 'qstudio.portalMap';
  const LINK_URLS_LS_KEY = 'qstudio.linkUrls';
  const FORMAT_PORTALS_LS_KEY = 'qstudio.portalFormats';

  function readJsonStorageMap(key) {
    try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; }
    catch (_) { return {}; }
  }
  function writeJsonStorageMap(key, map) {
    try { localStorage.setItem(key, JSON.stringify(map || {})); } catch (_) {}
  }
  function inferDashLinkFormat(linkObj, urlStr) {
    if (linkObj && (linkObj.proposalFormat === 'power' || linkObj.proposalFormat === 'full')) {
      return linkObj.proposalFormat;
    }
    const lbl = String((linkObj && linkObj.label) || '');
    if (/\b(short\s+proposal|power\s+proposal|short\s*\(9[- ]?page\)|9[- ]page\s+report)\b/i.test(lbl) || /\[short\]/i.test(lbl)) return 'power';
    if (/\b(full\s+proposal|detailed\s+proposal|full\s*\(detailed\))\b/i.test(lbl) || /\[full\]/i.test(lbl)) return 'full';
    const u = String(urlStr || '');
    if (/-short-[0-9a-f]{24,}/i.test(u)) return 'power';
    if (/-full-[0-9a-f]{24,}/i.test(u)) return 'full';
    return null;
  }
  function resolveCustomerPortalUrl(resp) {
    if (!resp || typeof resp !== 'object') return { path: '', absolute: '' };
    const acc = resp.access || resp.link || null;
    let path = (acc && acc.portalPath && acc.portalPath !== '/portal.html?t=') ? String(acc.portalPath) : '';
    if (!path && typeof resp.rawToken === 'string' && resp.rawToken) {
      path = '/portal.html?t=' + encodeURIComponent(resp.rawToken);
    }
    if (!path && acc && typeof acc.token === 'string' && acc.token) {
      path = '/portal.html?t=' + encodeURIComponent(acc.token);
    }
    if (!path && typeof resp.portalUrl === 'string' && resp.portalUrl) {
      try {
        const u = new URL(resp.portalUrl, location.origin);
        path = u.pathname + u.search + u.hash;
      } catch (_) {}
    }
    const absolute = path
      ? (location.origin + path)
      : (typeof resp.portalUrl === 'string' ? resp.portalUrl : '');
    return { path: path || absolute, absolute: absolute || path };
  }
  function rememberCustomerPortalUrl(proposalId, tokenId, absoluteUrl, formatHint, versionId) {
    if (!absoluteUrl) return;
    const fmt = formatHint === 'power' ? 'power' : (formatHint === 'full' ? 'full' : inferDashLinkFormat(null, absoluteUrl));
    if (proposalId) {
      const portals = readJsonStorageMap(PORTAL_MAP_LS_KEY);
      if (fmt !== 'power' || !portals[proposalId]) {
        portals[proposalId] = absoluteUrl;
        writeJsonStorageMap(PORTAL_MAP_LS_KEY, portals);
      }
      if (fmt === 'full' || fmt === 'power') {
        const byProposal = readJsonStorageMap(FORMAT_PORTALS_LS_KEY);
        if (!byProposal[proposalId] || typeof byProposal[proposalId] !== 'object') byProposal[proposalId] = {};
        byProposal[proposalId][fmt] = {
          tokenId: tokenId || '',
          versionId: versionId || '',
          url: absoluteUrl,
          updatedAt: Date.now()
        };
        writeJsonStorageMap(FORMAT_PORTALS_LS_KEY, byProposal);
      }
    }
    if (tokenId) {
      const links = readJsonStorageMap(LINK_URLS_LS_KEY);
      links[tokenId] = absoluteUrl;
      writeJsonStorageMap(LINK_URLS_LS_KEY, links);
    }
  }
  function forgetCustomerPortalUrl(proposalId, tokenId) {
    const links = readJsonStorageMap(LINK_URLS_LS_KEY);
    const revokedUrl = tokenId ? links[tokenId] : '';
    if (tokenId && links[tokenId]) {
      delete links[tokenId];
      writeJsonStorageMap(LINK_URLS_LS_KEY, links);
    }
    if (proposalId) {
      if (revokedUrl) {
        const portals = readJsonStorageMap(PORTAL_MAP_LS_KEY);
        if (portals[proposalId] === revokedUrl) {
          delete portals[proposalId];
          writeJsonStorageMap(PORTAL_MAP_LS_KEY, portals);
        }
      }
      const byProposal = readJsonStorageMap(FORMAT_PORTALS_LS_KEY);
      const entry = byProposal[proposalId];
      if (entry && typeof entry === 'object') {
        let changed = false;
        ['full', 'power'].forEach((fmt) => {
          if (entry[fmt] && ((tokenId && entry[fmt].tokenId === tokenId) || (revokedUrl && entry[fmt].url === revokedUrl))) {
            delete entry[fmt];
            changed = true;
          }
        });
        if (changed) writeJsonStorageMap(FORMAT_PORTALS_LS_KEY, byProposal);
      }
    }
  }
  function showPublishedLinkBanner(resolved) {
    const box = $('publishResult');
    if (!box) return;
    const urlText = resolved.absolute || resolved.path || '';
    const openHref = resolved.path || resolved.absolute || '#';
    box.style.display = 'block';
    box.className = 'banner on ok';
    box.innerHTML =
      '<strong>Published.</strong> Customer proposal link ready to share:<br />' +
      '<code style="display:block;margin-top:6px;padding:7px 10px;border-radius:7px;background:var(--surface);border:1px solid #2c806b35;color:var(--text);word-break:break-all;font-size:12px">' + escapeHtml(urlText) + '</code>' +
      '<div class="publish-url-box">' +
        '<input type="text" readonly class="publish-url-input" id="publishUrlInput" value="' + escapeHtml(urlText) + '" aria-label="Customer proposal link" />' +
        '<button type="button" class="btn btn-primary btn-sm" id="btnCopyLink">Copy link</button>' +
        '<a class="btn btn-secondary btn-sm" id="btnOpenPortal" href="' + escapeHtml(openHref) + '" target="_blank" rel="noopener">Open portal ↗</a>' +
      '</div>';
    const urlInput = $('publishUrlInput');
    if (urlInput) {
      urlInput.addEventListener('focus', () => urlInput.select());
      urlInput.addEventListener('click', () => urlInput.select());
    }
    const copyBtn = $('btnCopyLink');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(urlText);
          toast('Link copied', 'ok');
        } catch (_) {
          if (urlInput) { urlInput.focus(); urlInput.select(); }
          toast('Copy failed — select the link text manually', 'err');
        }
      });
    }
  }

  let publishLoad = 0;
  async function refreshPublishPanel() {
    const requestId = ++publishLoad;
    fillPublishSelect();
    const id = $('publishSelect') && $('publishSelect').value;
    if ($('btnCreateExtraLink')) $('btnCreateExtraLink').hidden = !id || !canExportShare();
    if ($('btnCreateShortLink')) $('btnCreateShortLink').hidden = !id || !canExportShare();
    if (!id) {
      if ($('versionsBody')) $('versionsBody').innerHTML = '<tr><td colspan="3" class="empty">Select a proposal to view published versions.</td></tr>';
      if ($('linksBody')) $('linksBody').innerHTML = '<tr><td colspan="6" class="empty">Select a proposal to view links.</td></tr>';
      if ($('eventsBody')) $('eventsBody').innerHTML = '<tr><td colspan="3" class="empty">Select a proposal to view events.</td></tr>';
      return;
    }
    try {
      const [vers, links, events, sends] = await Promise.all([
        api.listVersions(id),
        api.listLinks(id),
        api.listEvents(id),
        api.listSends(id).catch(() => ({ sends: [] }))
      ]);
      if (requestId !== publishLoad || $('publishSelect').value !== id) return;
      const sendsByToken = {};
      ((sends && sends.sends) || []).forEach((s) => {
        if (s && s.tokenId && s.portalUrl && !sendsByToken[s.tokenId]) {
          try {
            const u = new URL(s.portalUrl, location.origin);
            sendsByToken[s.tokenId] = location.origin + u.pathname + u.search + u.hash;
          } catch (_) {
            sendsByToken[s.tokenId] = s.portalUrl;
          }
        }
      });
      const verRows = (vers && vers.versions) || [];
      renderVersions(verRows);
      renderLinks((links && links.links) || [], sendsByToken, id, verRows);
      renderEvents((events && events.events) || []);
    } catch (err) {
      banner('err', err.message || 'Could not load publish data');
    }
  }

  function renderVersions(rows) {
    const body = $('versionsBody');
    if (!body) return;
    if (!rows.length) {
      body.innerHTML = '<tr><td colspan="3" class="empty">No published versions yet. Publish to freeze the current draft for customers.</td></tr>';
      return;
    }
    body.innerHTML = rows.map((v) => (
      '<tr>' +
        '<td><strong>v' + escapeHtml(v.versionLabel || '1.0') + '</strong></td>' +
        '<td class="muted">' + escapeHtml(fmtDate(v.createdAt)) + '</td>' +
        '<td class="mono muted" style="font-size:11px">' + escapeHtml((v.snapshotSha256 || '').slice(0, 16)) + '…</td>' +
      '</tr>'
    )).join('');
  }

  function renderLinks(rows, sendsByToken, proposalId, verRows) {
    const body = $('linksBody');
    if (!body) return;
    if (!rows.length) {
      body.innerHTML = '<tr><td colspan="6" class="empty">No customer links yet. Click "Publish & create link" above to generate one.</td></tr>';
      return;
    }
    const verMap = {};
    (verRows || []).forEach((v) => { if (v && v.id) verMap[v.id] = v.versionLabel || '1.0'; });
    const localLinks = readJsonStorageMap(LINK_URLS_LS_KEY);
    const fmtShortDate = (iso) => {
      if (!iso) return '—';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return String(iso);
      return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' });
    };
    body.innerHTML = rows.map((t) => {
      let status = 'Active';
      let badgeCls = 'accepted';
      const isInactive = !!(t.revokedAt || (t.expiresAt && Date.parse(t.expiresAt) <= Date.now()));
      if (t.revokedAt) { status = 'Revoked'; badgeCls = 'rejected'; }
      else if (t.expiresAt && Date.parse(t.expiresAt) <= Date.now()) { status = 'Expired'; badgeCls = 'expired'; }
      const knownUrl = !isInactive ? (localLinks[t.id] || (sendsByToken && sendsByToken[t.id]) || '') : '';
      const fmt = inferDashLinkFormat(t, knownUrl);
      const verTag = t.versionId && verMap[t.versionId]
        ? '<span class="dash-link-ver">v' + escapeHtml(String(verMap[t.versionId]).replace(/^v/i, '')) + '</span>'
        : '';
      const rawLabel = t.label || 'Customer link';
      const isDefaultFmtLabel = (fmt === 'power' && rawLabel === 'Short Proposal (9-Page)') ||
        (fmt === 'full' && rawLabel === 'Full Proposal (Detailed)');
      const fmtBadge = fmt === 'power'
        ? '<span class="dash-link-fmt is-short" title="Short Proposal (9-Page)">Short · 9p</span>'
        : (fmt === 'full' ? '<span class="dash-link-fmt is-full" title="Full Proposal (Detailed)">Full · Detailed</span>' : '');
      const titleHtml = isDefaultFmtLabel
        ? '<span class="dash-sr-only">' + escapeHtml(rawLabel) + '</span>'
        : '<span>' + escapeHtml(rawLabel) + '</span>';
      return '<tr>' +
        '<td class="dash-link-cell"><div class="dash-link-title-row">' + fmtBadge + verTag + titleHtml + '</div>' +
          (knownUrl ? '<span class="link-slug-hint" title="' + escapeHtml(knownUrl) + '">' + escapeHtml(knownUrl) + '</span>' : '') +
        '</td>' +
        '<td class="muted dash-date-cell" title="' + escapeHtml(fmtDate(t.createdAt)) + '">' + escapeHtml(fmtShortDate(t.createdAt)) + '</td>' +
        '<td class="muted dash-date-cell" title="' + escapeHtml(t.expiresAt ? fmtDate(t.expiresAt) : '') + '">' + escapeHtml(t.expiresAt ? fmtShortDate(t.expiresAt) : '—') + '</td>' +
        '<td class="mono">' + escapeHtml(String(t.openCount || 0)) + '</td>' +
        '<td><span class="badge ' + badgeCls + '">' + escapeHtml(status) + '</span></td>' +
        '<td><div class="row-actions">' +
          (knownUrl ? '<button type="button" class="btn btn-secondary btn-sm" data-act="copy-known-link" data-url="' + escapeHtml(knownUrl) + '">Copy</button>' : '') +
          (knownUrl ? '<a class="btn btn-secondary btn-sm" href="' + escapeHtml(knownUrl) + '" target="_blank" rel="noopener">Open ↗</a>' : '') +
          (t.revokedAt || !canEdit() ? '' :
            '<button type="button" class="btn btn-danger-soft btn-sm" data-act="revoke" data-id="' + escapeHtml(t.id) + '">Revoke</button>') +
        '</div></td></tr>';
    }).join('');
    body.querySelectorAll('[data-act="copy-known-link"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const u = btn.getAttribute('data-url') || '';
        if (!u) return;
        try {
          await navigator.clipboard.writeText(u);
          toast('Link copied', 'ok');
        } catch (_) {
          toast('Copy failed — use Publish & create link above', 'err');
        }
      });
    });
    body.querySelectorAll('[data-act="revoke"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Revoke this customer link? The recipient will no longer be able to open it.')) return;
        btn.disabled = true;
        try {
          const linkId = btn.getAttribute('data-id');
          await api.revokeLink(linkId);
          forgetCustomerPortalUrl(proposalId, linkId);
          toast('Link revoked', 'ok');
          await refreshPublishPanel();
        } catch (err) {
          toast(err.message || 'Could not revoke link', 'err');
        } finally {
          btn.disabled = false;
        }
      });
    });
  }

  function renderEvents(rows) {
    const body = $('eventsBody');
    if (!body) return;
    if (!rows.length) {
      body.innerHTML = '<tr><td colspan="3" class="empty">No events recorded yet.</td></tr>';
      return;
    }
    const labels = {
      version_published: 'Version published',
      published: 'Version published',
      link_opened: 'Link opened',
      suspected_prefetch: 'Suspected link preview / bot',
      pdf_download_requested: 'PDF download requested',
      survey_requested: 'Survey / review requested',
      proposal_feedback: 'Customer proposal feedback',
      link_revoked: 'Link revoked',
      interest_recorded: 'Interest recorded',
      section_view: 'Section viewed'
    };
    body.innerHTML = rows.map((e) => (
      '<tr>' +
        '<td class="muted">' + escapeHtml(fmtDate(e.createdAt)) + '</td>' +
        '<td>' + escapeHtml(labels[e.type] || e.type) + '</td>' +
        '<td class="muted" style="font-size:12px">' + (e.type === 'proposal_feedback' ? feedbackDetail(e) : escapeHtml(e.meta && e.meta.ua ? String(e.meta.ua).slice(0, 60) : (e.versionId ? 'version ' + e.versionId.slice(0, 10) : '—'))) + '</td>' +
      '</tr>'
    )).join('');
  }

  async function publishSelected() {
    const id = $('publishSelect') && $('publishSelect').value;
    if (!id) {
      toast('Select a proposal first', 'err');
      return;
    }
    const fmt = ($('publishFormatSelect') && $('publishFormatSelect').value) || 'full';
    const btn = $('btnPublish');
    if (btn) btn.disabled = true;
    try {
      const r = await api.publishProposal(id, {
        proposalFormat: fmt,
        expiresInDays: 30,
        note: 'Published from dashboard'
      });
      const resolved = resolveCustomerPortalUrl(r);
      const tokenObj = (r && (r.access || r.link)) || null;
      if (resolved.absolute) {
        rememberCustomerPortalUrl(id, tokenObj && tokenObj.id, resolved.absolute, fmt, r && r.version && r.version.id);
      }
      showPublishedLinkBanner(resolved);
      toast('Version published & ' + (fmt === 'power' ? 'Short (9p)' : 'Full') + ' link created', 'ok');
      await refreshAll();
      fillPublishSelect(id);
      await refreshPublishPanel();
    } catch (err) {
      toast(err.message || 'Publish failed', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function createExtraCustomerLink(requestedFormat) {
    const id = $('publishSelect') && $('publishSelect').value;
    if (!id) {
      toast('Select a proposal first', 'err');
      return;
    }
    const fmt = requestedFormat === 'power' ? 'power' : 'full';
    const btn = fmt === 'power' ? $('btnCreateShortLink') : $('btnCreateExtraLink');
    if (btn) btn.disabled = true;
    try {
      let r = null;
      try {
        r = await api.createLink(id, { proposalFormat: fmt, expiresInDays: 30 });
      } catch (err) {
        if (err && err.status === 400) {
          r = await api.publishProposal(id, { proposalFormat: fmt, expiresInDays: 30, note: 'Published for customer link' });
        } else {
          throw err;
        }
      }
      const resolved = resolveCustomerPortalUrl(r);
      const tokenObj = (r && (r.access || r.link)) || null;
      if (resolved.absolute) {
        rememberCustomerPortalUrl(id, tokenObj && tokenObj.id, resolved.absolute, fmt, tokenObj && tokenObj.versionId);
        try { await navigator.clipboard.writeText(resolved.absolute); } catch (_) {}
      }
      showPublishedLinkBanner(resolved);
      toast('New ' + (fmt === 'power' ? 'Short (9-Page)' : 'Full Proposal') + ' link created & copied', 'ok');
      await refreshAll();
      fillPublishSelect(id);
      await refreshPublishPanel();
    } catch (err) {
      toast(err.message || 'Could not create link', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /* ---------- data ---------- */
  let refreshPending = null;
  function refreshAll() {
    if (!refreshPending) refreshPending = refreshData().finally(() => { refreshPending = null; });
    return refreshPending;
  }
  async function refreshData() {
    banner(null);
    try {
      const homePromise = renderHome();
      loadProposalsDriveConfig().catch(() => null);
      const list = await api.listProposals();
      allProposals = (list && list.proposals) || [];
      renderPropTable();
      renderPropStats();
      fillSendSelect();
      fillPublishSelect();
      if ($('panel-sales')?.classList.contains('on') && typeof refreshCrmPanel === 'function') refreshCrmPanel();
      if ($('panel-reports')?.classList.contains('on') && typeof refreshReportsPanel === 'function') refreshReportsPanel();
      if (window.QSDashHome && typeof window.QSDashHome.paint === 'function') window.QSDashHome.paint();
      await homePromise;
      if (window.QSDashHome && typeof window.QSDashHome.paint === 'function') window.QSDashHome.paint();
    } catch (err) {
      if (err && err.status === 401) {
        /* Session lost (token cleared / expired) — back to sign-in. */
        showAuth();
        setAuthMode('login');
        showAuthError('Your session expired. Please sign in again.');
        return;
      }
      banner('err', err.message || 'Could not load dashboard data');
    }
  }

  /* This file starts the dashboard as soon as it runs, and Home's script runs after it. When the first page hands the
     signed-in user over, no request delays the first refresh, so it runs before Home exists. Home is then loaded
     once every script of the page has run, instead of being left out. */
  const pageScriptsRun = new Promise((resolve) => {
    if (document.readyState === 'complete') { resolve(); return; }
    document.addEventListener('DOMContentLoaded', resolve, { once: true });
    window.addEventListener('load', resolve, { once: true });
  });
  function renderHome() {
    if (window.QSDashHome) return window.QSDashHome.refresh();
    return pageScriptsRun.then(() => (window.QSDashHome ? window.QSDashHome.refresh() : undefined));
  }

  const QUOTE_KPI_ICONS = {
    total: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>',
    progress: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>',
    customer: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    accepted: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/></svg>',
    closed: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5" rx="1"/><line x1="10" y1="12" x2="14" y2="12"/></svg>'
  };

  function renderPropStats() {
    const el = $('propStats');
    if (!el) return;
    if (!el.dataset.kpiWired) {
      el.dataset.kpiWired = '1';
      el.addEventListener('click', (ev) => {
        const card = ev.target.closest('[data-quote-kpi]');
        const sel = $('filterStatus');
        if (!card || !sel) return;
        const target = card.getAttribute('data-quote-kpi') || '';
        sel.value = (target && sel.value === target) ? '' : target;
        quotePage = 1;
        renderPropTable();
        renderPropStats();
      });
    }
    const rows = filteredProposals();
    const tokens = (($('filterQ') && $('filterQ').value) || '').trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const searchPool = tokens.length
      ? allProposals.filter((p) => {
          const status = p.status || 'draft';
          const hay = [p.customer, p.ref, p.title, p.capacity, p.capacity ? p.capacity + ' kWp' : '', status, STATUS_LABEL[status], p.version].join(' ').toLocaleLowerCase();
          return tokens.every((tk) => hay.includes(tk));
        })
      : allProposals;
    const inSet = (...ss) => searchPool.filter((x) => ss.includes(x.status || 'draft')).length;
    const curStage = ($('filterStatus') && $('filterStatus').value) || '';
    const kpiCard = (id, label, count, pillHtml, tone, filterVal) => {
      const active = filterVal ? curStage === filterVal : false;
      return (
        '<button type="button" class="quote-kpi-card' + (active ? ' is-active' : '') + '" data-quote-kpi="' + filterVal + '" aria-pressed="' + String(active) + '">' +
          '<div class="quote-kpi-main">' +
            '<span class="quote-kpi-label">' + label + '</span>' +
            '<div class="quote-kpi-bottom">' +
              '<strong class="quote-kpi-val" id="' + id + '">' + count + '</strong>' +
              '<span class="quote-kpi-pill is-' + tone + '">' + pillHtml + '</span>' +
            '</div>' +
          '</div>' +
          '<span class="quote-kpi-ico is-' + tone + '" aria-hidden="true">' + (QUOTE_KPI_ICONS[tone === 'slate' ? 'total' : tone === 'amber' ? 'progress' : tone === 'blue' ? 'customer' : tone === 'green' ? 'accepted' : 'closed']) + '</span>' +
        '</button>'
      );
    };
    el.innerHTML =
      kpiCard('quoteStatTotal', 'Total quotations', allProposals.length, 'Showing <b>' + rows.length + '</b> of <b>' + allProposals.length + '</b>', 'slate', '') +
      kpiCard('quoteStatInProgress', 'In progress', inSet('draft', 'internal_review', 'ready'), 'Drafting', 'amber', 'in_progress') +
      kpiCard('quoteStatWithCustomer', 'With customer', inSet('sent', 'viewed', 'negotiation'), 'Sent for review', 'blue', 'with_customer') +
      kpiCard('quoteStatAccepted', 'Accepted', inSet('accepted'), 'Approved', 'green', 'accepted') +
      kpiCard('quoteStatClosed', 'Closed', inSet('rejected', 'expired', 'archived'), 'Archived', 'muted', 'closed');
    animateCards(el);
  }

  function filteredProposals() {
    const tokens = ($('filterQ').value || '').trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const st = $('filterStatus').value;
    const rows = allProposals.filter((p) => {
      const status = p.status || 'draft';
      if (st === 'waiting' && !['sent','viewed'].includes(status)) return false;
      if (st === 'in_progress' && !['draft','internal_review','ready'].includes(status)) return false;
      if (st === 'with_customer' && !['sent','viewed','negotiation'].includes(status)) return false;
      if (st === 'closed' && !['rejected','expired','archived'].includes(status)) return false;
      if (st === 'active' && ['accepted','rejected','expired','archived'].includes(status)) return false;
      if (st === 'this_month') { const d = new Date(p.createdAt), now = new Date(); if (d.getMonth() !== now.getMonth() || d.getFullYear() !== now.getFullYear()) return false; }
      if (st && !['waiting','active','this_month','in_progress','with_customer','closed'].includes(st) && status !== st) return false;
      const hay = [p.customer, p.ref, p.title, p.capacity, p.capacity ? p.capacity + ' kWp' : '', status, STATUS_LABEL[status], p.version].join(' ').toLocaleLowerCase();
      return tokens.every(token => hay.includes(token));
    });
    const order = $('quoteSort')?.value || 'updated';
    const text = p => String(p.customer || '').trim();
    const number = p => { const n = Number(p.capacity); return Number.isFinite(n) && n > 0 ? n : null; };
    const time = (p, key) => { const n = Date.parse(p[key]); return Number.isFinite(n) ? n : null; };
    // Sorting the filtered copy never mutates server records. Missing values last.
    const compare = (a, b, descending) => a === null ? (b === null ? 0 : 1) : b === null ? -1 : (descending ? b - a : a - b);
    return rows.sort((a, b) => {
      let result;
      if (order === 'customer') result = !text(a) ? (!text(b) ? 0 : 1) : !text(b) ? -1 : text(a).localeCompare(text(b), undefined, { numeric: true, sensitivity: 'base' });
      else if (order.startsWith('capacity_')) result = compare(number(a), number(b), order === 'capacity_desc');
      else result = compare(time(a, order === 'created' ? 'createdAt' : 'updatedAt'), time(b, order === 'created' ? 'createdAt' : 'updatedAt'), true);
      return result || String(a.id).localeCompare(String(b.id));
    });
  }

  function clearQuoteFilters() {
    $('filterQ').value = ''; $('filterStatus').value = ''; quotePage = 1;
    renderPropTable(); renderPropStats(); $('filterQ').focus();
  }

  function renderPropTable() {
    const body = $('propTableBody');
    if (!body) return;
    const rows = filteredProposals(), pageCount = Math.max(1, Math.ceil(rows.length / QUOTE_PAGE_SIZE));
    quotePage = Math.min(quotePage, pageCount);
    const start = (quotePage - 1) * QUOTE_PAGE_SIZE;
    const filtered = !!($('filterQ').value.trim() || $('filterStatus').value);
    document.querySelectorAll('[data-quote-view]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.quoteView === $('filterStatus').value)));
    if ($('resetQuoteFilters')) $('resetQuoteFilters').hidden = !filtered;
    if ($('quoteResults')) $('quoteResults').textContent = rows.length
      ? (start + 1) + '–' + Math.min(start + QUOTE_PAGE_SIZE, rows.length) + ' of ' + rows.length + (filtered ? ' matching quotations' : ' quotations')
      : (allProposals.length ? 'No matching quotations' : 'No quotations yet');
    const pagination = document.querySelector('.library-pagination');
    if (pagination) pagination.hidden = pageCount <= 1;
    if ($('quotePageInfo')) $('quotePageInfo').textContent = 'Page ' + quotePage + ' of ' + pageCount;
    if ($('quotePrev')) $('quotePrev').disabled = quotePage <= 1;
    if ($('quoteNext')) $('quoteNext').disabled = quotePage >= pageCount;
    if (!rows.length) {
      body.innerHTML = allProposals.length
        ? '<tr><td colspan="5" class="empty"><strong>No matching quotations.</strong><p>Try fewer words or a different stage.</p><button type="button" class="text-link" id="clearQuoteFilters">Clear filters</button></td></tr>'
        : '<tr><td colspan="5" class="empty"><strong>Your quotation library starts here.</strong><p>Saved quotations will appear here with their customer, reference and stage.</p></td></tr>';
      $('clearQuoteFilters')?.addEventListener('click', clearQuoteFilters);
      return;
    }
    body.innerHTML = rows.slice(start, start + QUOTE_PAGE_SIZE).map(rowHtml).join('');
    bindRowActions(body);
    setTimeout(syncQuoteListPrices, 0);
  }

  const QS_CAT_LABELS = {
    residential: 'Residential',
    commercial: 'Commercial',
    industrial: 'Industrial',
    rwa: 'Housing Society (RWA)',
    society: 'Housing Society'
  };

  function enrichSnapPayback(snap, form) {
    if (!snap || typeof snap !== 'object') return snap;
    if (snap.paybackYears !== undefined && snap.annualSavings !== undefined) return snap;
    const f = form && typeof form === 'object' ? form : {};
    const numOr = (v, d) => {
      if (v === '' || v == null) return d;
      const n = Number(v);
      return Number.isFinite(n) ? n : d;
    };
    const subKw = Number(snap.installedKwp) > 0 ? Number(snap.installedKwp) : (Number(snap.capacity) || 0);
    const cType = String(snap.customerType || f.customerType || 'residential').toLowerCase();
    const genFactor = numOr(f.genFactor, 1460);
    const defTariff = (cType === 'rwa' || cType === 'society') ? 15 : ((cType === 'commercial' || cType === 'industrial') ? 10 : 9.5);
    const tariff = numOr(f.tariff != null ? f.tariff : snap.tariff, defTariff);
    const escalation = numOr(f.escalation, 4) / 100;
    const degradation = numOr(f.degradation, 0.5) / 100;
    const netPrice = snap.netPrice != null ? Number(snap.netPrice) : (snap.grossPrice != null ? Math.max(0, Number(snap.grossPrice) - Number(snap.subsidy || 0)) : null);
    const annualGen = subKw > 0 && genFactor > 0 ? Math.round(subKw * genFactor) : null;
    const annualSavings = subKw > 0 && genFactor > 0 && tariff > 0 ? Math.round(subKw * genFactor * tariff) : null;
    let paybackYears = null;
    if (subKw > 0 && genFactor > 0 && tariff > 0 && netPrice != null && netPrice > 0) {
      let gen = subKw * genFactor;
      let t = tariff;
      let cum = 0;
      for (let y = 1; y <= 25; y++) {
        const ys = gen * t;
        const prev = cum;
        cum += ys;
        if (cum >= netPrice && ys > 0) {
          paybackYears = Math.round(((y === 1 ? (netPrice / ys) : ((y - 1) + (netPrice - prev) / ys))) * 100) / 100;
          break;
        }
        gen *= (1 - degradation);
        t *= (1 + escalation);
      }
    }
    return Object.assign({}, snap, {
      annualGen: snap.annualGen != null ? snap.annualGen : annualGen,
      annualSavings: snap.annualSavings != null ? snap.annualSavings : annualSavings,
      paybackYears: snap.paybackYears != null ? snap.paybackYears : paybackYears,
      tariff: snap.tariff != null ? snap.tariff : (tariff > 0 ? tariff : null)
    });
  }

  function computeClientQuoteSnap(p) {
    if (!p) return null;
    if (p.quoteSnap !== undefined) return p.quoteSnap ? enrichSnapPayback(p.quoteSnap, p.form) : p.quoteSnap;
    const form = p.form && typeof p.form === 'object' ? p.form : null;
    if (!form) return undefined;
    const hasEquip = Boolean(form.moduleMake || form.inverterMake || form.mountMake || form.cableMake);
    const explicitKeys = ['netInvestment', 'totalInvestment', 'projectCost', 'quotedValue', 'investment', 'systemCost', 'grossCost', 'priceTotal'];
    let explicit = null;
    for (let i = 0; i < explicitKeys.length; i++) {
      const n = Number(form[explicitKeys[i]]);
      if (Number.isFinite(n) && n > 0) { explicit = n; break; }
    }
    const cap = Number(form.capacity || p.capacity || 0);
    const legacyRate = Number(form.ratePerKwp || form.pricePerKwp || form.epcRate || 0);
    const hasKwp = form.costPerKwp !== '' && form.costPerKwp != null && Number.isFinite(Number(form.costPerKwp)) && Number(form.costPerKwp) > 0;
    const wp = Number(form.costPerWp || 0);
    const studioKwpRate = hasKwp ? Number(form.costPerKwp) : (wp > 0 ? wp * 1000 : 0);
    const gstPct = form.gstPercent !== '' && form.gstPercent != null && Number.isFinite(Number(form.gstPercent)) ? Math.max(0, Number(form.gstPercent)) : 8.9;
    const basePrice = cap > 0 && studioKwpRate > 0 ? Math.round(cap * studioKwpRate) : null;
    const gstAmount = basePrice != null ? Math.round(basePrice * gstPct / 100) : null;
    const gross = explicit != null
      ? explicit
      : (cap > 0 && legacyRate > 0
        ? Math.round(cap * legacyRate)
        : (basePrice != null && gstAmount != null ? basePrice + gstAmount : null));
    if (!hasEquip && !(Number.isFinite(gross) && gross > 0)) return null;
    const modWp = Number(form.moduleWattage || 0);
    const reqMods = modWp > 0 && cap > 0 ? (cap * 1000) / modWp : 0;
    const modCount = reqMods > 0 ? Math.ceil(reqMods - 2 * Number.EPSILON * reqMods) : 0;
    const installedKwp = modCount > 0 && modWp > 0 ? Math.round(modCount * modWp) / 1000 : (cap > 0 ? cap : 0);
    const invKw = Number(form.inverterKw || 0) || (cap > 0 ? cap : 0);
    const invCount = parseInt(form.inverterCount, 10) > 0 ? parseInt(form.inverterCount, 10) : 1;
    const ratePerWp = basePrice != null && cap > 0 ? basePrice / (cap * 1000) : (gross != null && cap > 0 ? gross / (cap * 1000) : null);
    const grossRatePerWp = gross != null && cap > 0 ? gross / (cap * 1000) : null;
    const cType = String(form.customerType || 'residential').toLowerCase();
    const subKw = installedKwp > 0 ? installedKwp : cap;
    let subsidy = 0;
    if (form.subsidyOverride !== '' && form.subsidyOverride != null && Number.isFinite(Number(form.subsidyOverride))) {
      subsidy = Math.max(0, Math.round(Number(form.subsidyOverride)));
    } else if (basePrice != null && cType === 'residential' && subKw > 0) {
      const pm = subKw <= 2 ? 30000 * subKw : subKw < 3 ? 60000 + 18000 * (subKw - 2) : 78000;
      const topUp = Number(form.stateTopUp) > 0 ? Number(form.stateTopUp) : 0;
      subsidy = Math.round(pm + topUp);
    } else if (basePrice != null && cType === 'rwa' && subKw > 0) {
      const rwaLim = form.rwaEligibleKwp !== '' && form.rwaEligibleKwp != null && Number.isFinite(Number(form.rwaEligibleKwp))
        ? Math.max(0, Math.min(subKw, 500, Number(form.rwaEligibleKwp)))
        : Math.min(subKw, 500);
      subsidy = Math.round(rwaLim * 18000);
    }
    return enrichSnapPayback({
      customer: String(form.custName || p.customer || '').trim(),
      location: String(form.custAddress || form.city || form.siteAddress || '').trim(),
      customerType: cType,
      capacity: cap > 0 ? cap : 0,
      installedKwp,
      moduleMake: String(form.moduleMake || '').trim(),
      moduleModel: String(form.moduleModel || '').trim(),
      moduleWattage: modWp > 0 ? modWp : null,
      moduleTech: String(form.moduleTech || '').trim(),
      moduleCount: modCount > 0 ? modCount : null,
      inverterMake: String(form.inverterMake || '').trim(),
      inverterModel: String(form.inverterModel || '').trim(),
      inverterKw: invKw > 0 ? invKw : null,
      inverterCount: invCount,
      mountMake: String(form.mountMake || '').trim(),
      roofType: String(form.roofType || '').trim(),
      cableMake: String(form.cableMake || '').trim(),
      ratePerWp,
      grossRatePerWp,
      basePrice,
      gstPercent: basePrice != null ? gstPct : null,
      gstAmount,
      grossPrice: gross,
      subsidy,
      netPrice: gross != null ? Math.max(0, gross - subsidy) : null,
      bess: form.bessEnabled ? {
        make: String(form.bessMake || 'BESS Storage').trim(),
        kwh: Number(form.bessCapacityKwh || 0) || null,
        price: Number(form.bessPrice || 0) || null,
        included: !!form.bessInclude
      } : null
    }, form);
  }

  function syncQuoteListPrices() {
    if (!quoteSummaryHooked) initQuoteSummaryEnhancer();
    const body = $('propTableBody');
    if (!body) return;
    body.querySelectorAll('tr').forEach((row) => {
      const openBtn = row.querySelector('[data-act="open"]');
      const td = row.querySelector('.qs-list-price');
      if (!openBtn || !td) return;
      const p = allProposals.find((x) => x.id === openBtn.dataset.id);
      const snap = computeClientQuoteSnap(p);
      if (snap && Number.isFinite(snap.grossPrice) && snap.grossPrice > 0) {
        const key = String(snap.grossPrice) + ':' + String(snap.ratePerWp || '');
        if (td.dataset.qsHydrated === key) return;
        td.dataset.qsHydrated = key;
        const rateSub = Number.isFinite(snap.ratePerWp) ? ('₹' + snap.ratePerWp.toFixed(1) + '/Wp · incl. GST') : 'Including GST';
        td.innerHTML = '<strong>' + escapeHtml(fmtINR(snap.grossPrice)) + '</strong><small>' + escapeHtml(rateSub) + '</small>';
      }
    });
  }

  const fmtKwClean = (n) => Number.isFinite(Number(n)) && Number(n) > 0
    ? Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })
    : '—';

  let qsComparePeerId = null;
  let qsCompareGroup = 'all';

  function renderRichQuoteCompare(p, snap) {
    const pricedPeers = allProposals
      .map((x) => ({ p: x, s: computeClientQuoteSnap(x) }))
      .filter((x) => x.s && Number.isFinite(x.s.grossRatePerWp) && x.s.grossRatePerWp > 0 && (qsCompareGroup === 'all' || x.s.customerType === snap.customerType));
    if (!pricedPeers.length || !Number.isFinite(snap.grossRatePerWp)) {
      return '<div class="qs-empty">Add rate or price on quotations to compare ₹/Wp rates across projects.</div>';
    }
    const others = pricedPeers.filter((x) => x.p.id !== p.id);
    if (!others.some((x) => x.p.id === qsComparePeerId)) qsComparePeerId = others[0]?.p.id || null;
    const peerEntry = others.find((x) => x.p.id === qsComparePeerId) || null;
    const maxRate = Math.max(10, Math.ceil(Math.max(...pricedPeers.map((x) => x.s.grossRatePerWp)) / 10) * 10);
    const catLabel = QS_CAT_LABELS[snap.customerType] || 'Category';
    const bars = '<div class="qs-rate-chart" role="img" aria-label="Quoted gross solar rate comparison">' +
      pricedPeers.map(({ p: q, s: v }) => {
        const custLabel = v.customer || q.customer || 'Untitled';
        const cls = q.id === p.id ? 'selected' : (q.id === qsComparePeerId ? 'peer' : '');
        return '<button type="button" class="qs-rate-row ' + cls + '" data-qs-record="' + escapeHtml(q.id) + '">' +
          '<span class="qs-rate-meta"><span>' + escapeHtml(custLabel) + ' · ' + escapeHtml(fmtKwClean(v.capacity)) + ' kWp' + (q.id === p.id ? ' · this quote' : '') + '</span><strong>₹' + v.grossRatePerWp.toFixed(2) + '/Wp</strong></span>' +
          '<span class="qs-rate-track"><i style="width:' + Math.min(100, (v.grossRatePerWp / maxRate) * 100).toFixed(1) + '%"></i></span>' +
        '</button>';
      }).join('') +
      '</div><div class="qs-rate-caption"><span>₹0/Wp</span><span>₹' + maxRate + '/Wp</span></div>';

    let table = '<div class="qs-empty">Create another priced quotation to compare side by side.</div>';
    if (peerEntry) {
      const o = peerEntry.s, op = peerEntry.p;
      const modStr = (v) => [v.moduleMake, v.moduleModel, v.moduleWattage ? v.moduleWattage + ' Wp' : ''].filter(Boolean).join(' · ') || 'Not specified';
      const invStr = (v) => [v.inverterMake, v.inverterModel].filter(Boolean).join(' · ') || 'Not specified';
      const cmpRows = [
        ['Location', snap.location || '—', o.location || '—'],
        ['System size', fmtKwClean(snap.capacity) + ' kWp', fmtKwClean(o.capacity) + ' kWp'],
        ['Quoted rate (ex-GST)', Number.isFinite(snap.ratePerWp) ? '₹' + snap.ratePerWp.toFixed(2) + '/Wp' : '—', Number.isFinite(o.ratePerWp) ? '₹' + o.ratePerWp.toFixed(2) + '/Wp' : '—'],
        ['Total EPC (incl. GST)', Number.isFinite(snap.grossPrice) ? fmtINR(snap.grossPrice) : '—', Number.isFinite(o.grossPrice) ? fmtINR(o.grossPrice) : '—'],
        ['Est. Yr-1 savings', Number.isFinite(snap.annualSavings) ? fmtINR(snap.annualSavings) + '/yr' : '—', Number.isFinite(o.annualSavings) ? fmtINR(o.annualSavings) + '/yr' : '—'],
        ['Payback period', Number.isFinite(snap.paybackYears) ? snap.paybackYears.toFixed(1) + ' years' : '—', Number.isFinite(o.paybackYears) ? o.paybackYears.toFixed(1) + ' years' : '—'],
        ['Solar modules', modStr(snap), modStr(o)],
        ['Inverter', invStr(snap), invStr(o)]
      ];
      table = '<table class="qs-compare-table"><thead><tr><th></th><th><strong>' + escapeHtml(snap.customer || p.customer || 'This quote') + '</strong>v' + escapeHtml(p.version || '1.0') + '</th><th><strong>' + escapeHtml(o.customer || op.customer || 'Peer quote') + '</strong>v' + escapeHtml(op.version || '1.0') + '</th></tr></thead><tbody>' +
        cmpRows.map(([lbl, a, b]) => '<tr><td>' + escapeHtml(lbl) + '</td><td>' + escapeHtml(a) + '</td><td>' + escapeHtml(b) + '</td></tr>').join('') +
        '</tbody></table>';
    }
    return '<div class="qs-comparison-heading"><div><h3>Compare rate, equipment &amp; price</h3><p>Side-by-side comparison across workspace quotations.</p></div>' +
      '<select id="qsCompareGroupEnhanced" aria-label="Comparison group"><option value="all"' + (qsCompareGroup === 'all' ? ' selected' : '') + '>All workspace quotes</option><option value="same"' + (qsCompareGroup === 'same' ? ' selected' : '') + '>' + escapeHtml(catLabel) + ' quotes</option></select></div>' +
      '<div class="qs-compare-grid"><section class="qs-card"><div class="qs-card-heading"><div><h3>Effective rate comparison</h3><p>' + pricedPeers.length + ' priced quotation' + (pricedPeers.length === 1 ? '' : 's') + ' · incl. GST / Wp</p></div></div>' + bars + '</section>' +
      '<section class="qs-card"><div class="qs-peer-select"><label for="qsComparePeerEnhanced">Compare against</label><select id="qsComparePeerEnhanced"' + (!others.length ? ' disabled' : '') + '>' +
      (others.length ? others.map(({ p: q, s: v }) => '<option value="' + escapeHtml(q.id) + '"' + (q.id === qsComparePeerId ? ' selected' : '') + '>' + escapeHtml((v.customer || q.customer || 'Untitled') + ' (' + fmtKwClean(v.capacity) + ' kWp)') + '</option>').join('') : '<option>No other priced quote</option>') +
      '</select></div>' + table + '<div class="qs-card-foot">Solar EPC prices include GST. Subsidies depend on scheme eligibility.</div></section></div>';
  }

  let qsFetchingIds = new Set();
  function paintQuoteSummaryModal(p) {
    const dlg = $('qsInsights');
    if (!dlg || !p) return;
    const snap = computeClientQuoteSnap(p);
    const sampleBadge = dlg.querySelector('.qs-sample');
    if (snap === undefined && api.getProposal && !qsFetchingIds.has(p.id)) {
      qsFetchingIds.add(p.id);
      api.getProposal(p.id).then((res) => {
        if (res && res.proposal) {
          p.form = res.proposal.form || {};
          p.quoteSnap = res.proposal.quoteSnap !== undefined ? res.proposal.quoteSnap : computeClientQuoteSnap(p);
          syncQuoteListPrices();
          if (dlg.open) paintActiveQuoteSummary();
        }
      }).catch(() => { p.quoteSnap = null; }).finally(() => { qsFetchingIds.delete(p.id); });
      return;
    }
    if (!snap) {
      if (sampleBadge) {
        sampleBadge.className = 'qs-sample';
        sampleBadge.textContent = 'Prices not recorded yet';
      }
      return;
    }
    const catLabel = QS_CAT_LABELS[snap.customerType] || 'Solar Rooftop';
    const custName = snap.customer || p.customer || 'Untitled quotation';
    if ($('qsSummaryTitle')) $('qsSummaryTitle').textContent = custName;
    if ($('qsSummaryMeta')) {
      $('qsSummaryMeta').textContent = [
        p.ref || 'No reference',
        'Revision ' + (p.version || '1.0'),
        catLabel,
        snap.location ? ('Location: ' + snap.location) : ''
      ].filter(Boolean).join(' · ');
    }
    if (sampleBadge) {
      sampleBadge.className = 'qs-sample is-live';
      sampleBadge.innerHTML = '<span>Live quotation summary</span><button type="button" class="qs-open-studio-btn" data-qs-open-studio="' + escapeHtml(p.id) + '">Open in Studio ↗</button>';
    }

    const locPrimary = snap.location || custName;
    const locSub = snap.location ? (custName + ' · ' + catLabel) : (catLabel + ' · Location not set');
    const capBig = snap.capacity > 0 ? (escapeHtml(fmtKwClean(snap.capacity)) + '<small>kWp</small>') : '—';
    const capSub = snap.moduleCount
      ? (snap.moduleCount + ' modules · ' + fmtKwClean(snap.installedKwp) + ' kWp DC')
      : (catLabel + ' solar system');
    const rateBig = Number.isFinite(snap.ratePerWp)
      ? ('₹' + snap.ratePerWp.toFixed(2) + '<small>/Wp</small>')
      : 'Not set';
    const rateSub = snap.basePrice != null && Number.isFinite(snap.grossRatePerWp)
      ? ('₹' + snap.grossRatePerWp.toFixed(2) + '/Wp incl. ' + snap.gstPercent + '% GST')
      : (Number.isFinite(snap.ratePerWp) ? 'Effective EPC rate per Wp' : 'Enter rate in Studio');
    const priceBig = Number.isFinite(snap.grossPrice) ? escapeHtml(fmtINR(snap.grossPrice)) : 'Not recorded';
    const priceSub = snap.subsidy > 0 && Number.isFinite(snap.netPrice)
      ? ('Net ' + fmtINR(snap.netPrice) + ' after ' + fmtINR(snap.subsidy) + ' subsidy')
      : (snap.basePrice != null ? ('Base ' + fmtINR(snap.basePrice) + ' + ' + fmtINR(snap.gstAmount) + ' GST') : 'Including GST');
    const paybackBig = Number.isFinite(snap.paybackYears) && snap.paybackYears > 0
      ? (snap.paybackYears.toFixed(1) + '<small>yrs</small>')
      : '—';
    const paybackSub = Number.isFinite(snap.annualSavings) && snap.annualSavings > 0
      ? ('Yr-1 savings ~ ' + fmtINR(snap.annualSavings) + '/yr')
      : 'Estimated solar payback';

    const modBrand = [snap.moduleMake, snap.moduleModel].filter(Boolean).join(' · ') || 'Not specified in quote';
    const modSpec = [snap.moduleWattage ? (snap.moduleWattage + ' Wp') : '', snap.moduleTech].filter(Boolean).join(' · ') || 'Solar PV modules';
    const modQty = snap.moduleCount
      ? (snap.moduleCount + ' Nos (' + fmtKwClean(snap.installedKwp) + ' kWp)')
      : (snap.capacity > 0 ? (fmtKwClean(snap.capacity) + ' kWp array') : '—');
    const invBrand = [snap.inverterMake, snap.inverterModel].filter(Boolean).join(' · ') || 'Not specified in quote';
    const invSpec = snap.inverterKw ? (fmtKwClean(snap.inverterKw) + ' kW rated output') : 'Grid-tie / Hybrid solar inverter';
    const invQty = (snap.inverterCount || 1) + ((snap.inverterCount || 1) === 1 ? ' Unit' : ' Units');

    const materials = [
      ['Solar PV Modules', modBrand, modSpec, modQty],
      ['Solar Inverter', invBrand, invSpec, invQty],
      ['Mounting Structure', snap.mountMake || 'Hot-Dip GI / Aluminum structure', snap.roofType ? ('Roof type: ' + snap.roofType) : 'Site-engineered structure', '1 Lot'],
      ['Solar Cables & BOS', snap.cableMake || 'Polycab / Havells', 'UV DC cables, AC armoured, ACDB/DCDB, earthing & LA', 'Complete Set']
    ];
    if (snap.bess) {
      materials.push([
        'Battery Storage (BESS)',
        snap.bess.make,
        (snap.bess.kwh ? snap.bess.kwh + ' kWh lithium storage · ' : '') + (snap.bess.included ? 'Included in EPC' : 'Separate upgrade'),
        snap.bess.price ? fmtINR(snap.bess.price) : 'Selected'
      ]);
    }

    const priceRows = [
      ['Customer & category', custName, catLabel],
      ['Site location', snap.location || 'Not entered yet', 'Ref: ' + (p.ref || 'Draft')],
      ['System capacity', snap.capacity > 0 ? (fmtKwClean(snap.capacity) + ' kWp') : '—', snap.installedKwp && snap.installedKwp !== snap.capacity ? (fmtKwClean(snap.installedKwp) + ' kWp DC array') : 'Contracted solar size'],
      ['Quoted solar rate', Number.isFinite(snap.ratePerWp) ? ('₹' + snap.ratePerWp.toFixed(2) + ' / Wp') : 'Not recorded', snap.basePrice != null ? ('₹' + Math.round(snap.ratePerWp * 1000).toLocaleString('en-IN') + ' / kWp (ex-GST)') : 'Gross rate basis']
    ];
    if (snap.basePrice != null) {
      priceRows.push(['Base solar EPC (ex-GST)', fmtINR(snap.basePrice), fmtKwClean(snap.capacity) + ' kWp × ₹' + snap.ratePerWp.toFixed(2) + '/Wp']);
      priceRows.push(['GST (' + snap.gstPercent + '%)', '+ ' + fmtINR(snap.gstAmount), 'Applicable solar EPC tax']);
    }
    priceRows.push(['Total Solar EPC (incl. GST)', Number.isFinite(snap.grossPrice) ? fmtINR(snap.grossPrice) : 'Not recorded', 'Gross turnkey project value']);
    if (snap.subsidy > 0 && Number.isFinite(snap.netPrice)) {
      priceRows.push(['Estimated Govt. subsidy', '− ' + fmtINR(snap.subsidy), snap.customerType === 'rwa' ? 'RWA common-facility CFA' : 'PM Surya Ghar CFA (subject to eligibility)']);
      priceRows.push(['Net customer investment', fmtINR(snap.netPrice), 'Effective cost after subsidy']);
    }
    if (Number.isFinite(snap.paybackYears) && snap.paybackYears > 0) {
      priceRows.push([
        'Estimated payback period',
        snap.paybackYears.toFixed(1) + ' years',
        Number.isFinite(snap.annualSavings) && snap.annualSavings > 0
          ? ('Yr-1 savings ~ ' + fmtINR(snap.annualSavings) + '/yr · ' + (snap.annualGen ? Number(snap.annualGen).toLocaleString('en-IN') + ' kWh/yr' : ''))
          : 'Based on net solar investment'
      ]);
    }

    if ($('qsSummaryOverview')) {
      $('qsSummaryOverview').innerHTML =
        '<div class="qs-kpis">' +
          '<div class="qs-kpi"><span>Customer &amp; location</span><strong class="qs-kpi-text">' + escapeHtml(locPrimary) + '</strong><small>' + escapeHtml(locSub) + '</small></div>' +
          '<div class="qs-kpi"><span>System capacity</span><strong>' + capBig + '</strong><small>' + escapeHtml(capSub) + '</small></div>' +
          '<div class="qs-kpi"><span>Quoted solar rate</span><strong>' + rateBig + '</strong><small>' + escapeHtml(rateSub) + '</small></div>' +
          '<div class="qs-kpi"><span>Solar EPC · incl. GST</span><strong>' + priceBig + '</strong><small>' + escapeHtml(priceSub) + '</small></div>' +
          '<div class="qs-kpi qs-kpi--payback"><span>Payback period</span><strong>' + paybackBig + '</strong><small>' + escapeHtml(paybackSub) + '</small></div>' +
        '</div>' +
        '<div class="qs-body-grid">' +
          '<div class="qs-stack">' +
            '<section class="qs-card">' +
              '<div class="qs-card-heading"><div><h3>Selected modules &amp; equipment</h3><p>Modules, inverter, mounting structure &amp; BOS</p></div><span class="qs-card-number">' + materials.length + ' ITEMS</span></div>' +
              '<table class="qs-materials"><thead><tr><th>COMPONENT / MAKE &amp; MODEL</th><th>QTY / RATING</th></tr></thead><tbody>' +
                materials.map(([item, make, spec, qty]) => '<tr><td><strong>' + escapeHtml(item) + '</strong>' + escapeHtml(make) + '<small>' + escapeHtml(spec) + '</small></td><td>' + escapeHtml(qty) + '</td></tr>').join('') +
              '</tbody></table>' +
              '<div class="qs-card-foot">Recorded directly from Quotation Studio equipment &amp; design settings.</div>' +
            '</section>' +
          '</div>' +
          '<div class="qs-stack">' +
            '<section class="qs-card">' +
              '<div class="qs-card-heading"><div><h3>Customer, rate &amp; price breakdown</h3><p>Capacity, ₹/Wp rate, GST &amp; net investment</p></div><span class="qs-card-number">INR</span></div>' +
              '<div class="qs-scope">' +
                priceRows.map(([lbl, val, sub], idx) => '<div class="qs-scope-row' + (idx >= priceRows.length - (snap.subsidy > 0 ? 1 : 1) ? ' is-total-row' : '') + '"><div><strong>' + escapeHtml(lbl) + '</strong><small>' + escapeHtml(sub) + '</small></div><span>' + escapeHtml(val) + '</span></div>').join('') +
              '</div>' +
              '<div class="qs-card-foot">Quoted value is turnkey proposal pricing, not collected revenue.</div>' +
            '</section>' +
          '</div>' +
        '</div>';
    }
    if ($('qsSummaryCompare')) {
      $('qsSummaryCompare').innerHTML = renderRichQuoteCompare(p, snap);
    }
  }

  function paintActiveQuoteSummary() {
    const posText = $('qsSummaryPosition')?.textContent || '';
    const m = posText.match(/^(\d+)\s+of\s+\d+/);
    if (!m) return;
    const idx = parseInt(m[1], 10) - 1;
    if (idx >= 0 && idx < allProposals.length) {
      paintQuoteSummaryModal(allProposals[idx]);
    }
  }

  let quoteSummaryHooked = false;
  function initQuoteSummaryEnhancer() {
    if (quoteSummaryHooked) return;
    if (!window.QuoteSummary || !$('qsInsights')) return;
    quoteSummaryHooked = true;
    const origOpen = window.QuoteSummary.open;
    window.QuoteSummary.open = function (id, keepTab) {
      origOpen(id, keepTab);
      const p = allProposals.find((x) => x.id === id);
      if (p) paintQuoteSummaryModal(p);
      else paintActiveQuoteSummary();
    };
    document.addEventListener('click', (e) => {
      const studioBtn = e.target.closest('[data-qs-open-studio]');
      if (studioBtn) {
        const id = studioBtn.getAttribute('data-qs-open-studio');
        $('qsInsights')?.close();
        if (id) openInStudio(id);
        return;
      }
      if (e.target.closest('[data-qs-summary]')) {
        setTimeout(paintActiveQuoteSummary, 0);
        return;
      }
      if (e.target.closest('#qsSummaryPrev,#qsSummaryNext,#qsInsights [data-qs-record]')) {
        setTimeout(paintActiveQuoteSummary, 0);
      }
    });
    $('qsInsights').addEventListener('change', (e) => {
      if (e.target.id === 'qsCompareGroupEnhanced') {
        qsCompareGroup = e.target.value === 'same' ? 'same' : 'all';
        qsComparePeerId = null;
        paintActiveQuoteSummary();
      } else if (e.target.id === 'qsComparePeerEnhanced') {
        qsComparePeerId = e.target.value;
        paintActiveQuoteSummary();
      }
    });
    syncQuoteListPrices();
  }

  const ROW_STATUS_GROUPS = [
    ['In progress', [
      ['draft', 'Draft'],
      ['internal_review', 'Internal review'],
      ['ready', 'Ready']
    ]],
    ['With customer', [
      ['sent', 'Sent · With customer'],
      ['viewed', 'Viewed'],
      ['negotiation', 'Negotiation']
    ]],
    ['Closed / Outcome', [
      ['accepted', 'Accepted'],
      ['rejected', 'Rejected / Lost'],
      ['expired', 'Expired'],
      ['archived', 'Closed / Archived']
    ]]
  ];

  function rowHtml(p) {
    const customer = p.customer || 'Untitled customer', id = escapeHtml(p.id);
    const curStatus = p.status || 'draft';
    const action = (act,label,cls='') => '<button type="button" class="' + cls + '" data-act="' + act + '" data-id="' + id + '">' + label + '</button>';
    const statusOpts = ROW_STATUS_GROUPS.map(([grp, items]) => (
      '<optgroup label="' + escapeHtml(grp) + '">' +
        items.map(([val, lbl]) => '<option value="' + val + '"' + (curStatus === val ? ' selected' : '') + '>' + escapeHtml(lbl) + '</option>').join('') +
      '</optgroup>'
    )).join('');
    const menu = canEdit()
      ? '<details class="row-menu"><summary aria-label="Actions for ' + escapeHtml(customer) + '">⋯</summary><div class="row-menu-list">' +
          action('view','View quotation') +
          action('dl','Download quotation') +
          (canExportShare() ? action('send','Share quotation') + action('copy-link','Copy customer link') : '') +
          action('dup','Duplicate quotation') +
          '<div class="row-menu-divider" role="separator"></div>' +
          '<label class="row-menu-field"><span>Status</span><select class="row-status-select" data-row-status-id="' + id + '" aria-label="Status for ' + escapeHtml(customer) + '">' + statusOpts + '</select></label>' +
          '<div class="row-menu-divider" role="separator"></div>' +
          action('del','Delete quotation','danger') +
        '</div></details>'
      : '';
    const capacity = Number(p.capacity) > 0 && Number.isFinite(Number(p.capacity)) ? Number(p.capacity).toLocaleString('en-IN', { maximumFractionDigits: 3 }) + ' kWp' : '—';
    const title = p.title && p.title !== p.ref && p.title !== p.customer ? '<span class="quote-title">' + escapeHtml(p.title) + '</span>' : '';
    return '<tr class="quotation-row"><td><div class="quote-client"><span class="client-icon" aria-hidden="true">' + escapeHtml(customer.trim().slice(0,2).toUpperCase()) + '</span><div>' + action('open',escapeHtml(customer),'record-link') + '<small class="quote-reference">' + escapeHtml(p.ref || 'No reference') + '</small>' + title + (window.QSFeedback ? window.QSFeedback.chipFor(p.id) : '') + '</div></div></td><td class="capacity-cell" data-label="System">' + escapeHtml(capacity) + '<small>' + (p.version ? 'Version ' + escapeHtml(p.version) : 'Version not supplied') + '</small></td><td data-label="Stage">' + badge(p.status) + '</td><td class="muted quote-updated" data-label="Last updated">' + escapeHtml(fmtDate(p.updatedAt)) + '</td><td><div class="row-actions">' + action('open',canEdit() ? 'Edit in Studio ↗' : 'Open ↗','btn btn-secondary btn-sm') + menu + '</div></td></tr>';
  }

  function bindRowActions(root) {
    root.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', onRowAction);
    });
    root.querySelectorAll('[data-row-status-id]').forEach((sel) => {
      sel.addEventListener('click', (e) => e.stopPropagation());
      sel.addEventListener('change', (e) => {
        const id = sel.getAttribute('data-row-status-id');
        const nextStatus = e.target.value;
        const openMenu = sel.closest('details.row-menu');
        if (openMenu) openMenu.open = false;
        void updateProposalStatusInline(id, nextStatus, sel);
      });
    });
  }

  async function updateProposalStatusInline(id, nextStatus, controlEl) {
    if (!id || !nextStatus) return;
    const found = allProposals.find((x) => x.id === id);
    if (!found) return;
    const prevStatus = found.status || 'draft';
    if (prevStatus === nextStatus) return;
    found.status = nextStatus;
    renderPropTable();
    renderPropStats();
    if (controlEl) controlEl.disabled = true;
    try {
      const res = await api.updateProposal(id, { status: nextStatus });
      if (res && res.proposal) {
        Object.assign(found, res.proposal);
      }
      toast('Status updated → ' + (STATUS_LABEL[nextStatus] || nextStatus), 'ok');
      await refreshAll();
      renderPropStats();
      if (canManage()) loadAdminStats();
    } catch (err) {
      found.status = prevStatus;
      renderPropTable();
      renderPropStats();
      toast(err.message || 'Status update failed', 'err');
    } finally {
      if (controlEl) controlEl.disabled = false;
    }
  }

  let activePdfDownloadIframe = null;

  async function loadProposalsDriveConfig() {
    if (!canEdit() || !api || typeof api.proposalsDriveConfig !== 'function') return null;
    try {
      const cfg = await api.proposalsDriveConfig();
      if (!cfg || !cfg.folderUrl) return null;
      if ($('btnProposalsDriveFolder')) $('btnProposalsDriveFolder').href = cfg.folderUrl;
      if ($('btnOpenDriveProposalsFolder')) $('btnOpenDriveProposalsFolder').href = cfg.folderUrl;
      if ($('driveProposalsFolderInput') && document.activeElement !== $('driveProposalsFolderInput')) {
        $('driveProposalsFolderInput').value = cfg.folderUrl;
      }
      if ($('driveProposalsStatusPill')) {
        if (cfg.serviceAccountConfigured || cfg.relayConfigured) {
          $('driveProposalsStatusPill').textContent = 'Connected · ' + Number(cfg.syncedCount || 0) + ' PDFs synced';
        } else {
          $('driveProposalsStatusPill').textContent = 'Folder Linked';
        }
      }
      return cfg;
    } catch (_) {
      return null;
    }
  }

  async function saveProposalsDriveConfigUI() {
    const inp = $('driveProposalsFolderInput');
    const btn = $('btnSaveDriveProposalsFolder');
    const msg = $('driveProposalsMsg');
    if (!inp || !api || typeof api.saveProposalsDriveConfig !== 'function') return;
    const raw = String(inp.value || '').trim();
    if (btn) btn.disabled = true;
    if (msg) msg.textContent = 'Saving Google Drive folder…';
    try {
      const saved = await api.saveProposalsDriveConfig({ folderUrl: raw });
      if (saved && saved.folderUrl) {
        inp.value = saved.folderUrl;
        if ($('btnProposalsDriveFolder')) $('btnProposalsDriveFolder').href = saved.folderUrl;
        if ($('btnOpenDriveProposalsFolder')) $('btnOpenDriveProposalsFolder').href = saved.folderUrl;
      }
      if (msg) msg.textContent = 'Saved target Google Drive folder. All saved and downloaded quotations sync here without duplicates.';
      toast('Google Drive folder updated', 'ok');
      await loadProposalsDriveConfig();
    } catch (err) {
      if (msg) msg.textContent = (err && err.message) || 'Could not save Google Drive folder.';
      toast((err && err.message) || 'Could not save Google Drive folder', 'err');
    } finally {
      if (btn) btn.disabled = !canEdit();
    }
  }

  function downloadProposalPdfAndSyncDrive(id, btn) {
    if (!id) return;
    if (activePdfDownloadIframe) {
      toast('Generating quotation PDF — please wait a moment…', 'ok');
      return;
    }
    const found = allProposals.find((x) => x.id === id) || {};
    const label = found.customer || found.title || found.ref || 'quotation';
    if (btn) btn.disabled = true;
    toast('Preparing PDF for ' + label + ' & syncing to Google Drive…', 'ok');

    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.setAttribute('tabindex', '-1');
    frame.style.cssText = 'position:fixed;left:-9999px;top:0;width:1440px;height:1050px;opacity:0;pointer-events:none;border:0;z-index:-1;';
    activePdfDownloadIframe = frame;

    let finished = false;
    let safetyTimer = 0;
    const cleanup = () => {
      window.removeEventListener('message', onMsg);
      clearTimeout(safetyTimer);
      if (btn) btn.disabled = false;
      setTimeout(() => {
        if (frame.parentNode) frame.parentNode.removeChild(frame);
        if (activePdfDownloadIframe === frame) activePdfDownloadIframe = null;
      }, 1400);
    };
    const onMsg = (ev) => {
      if (ev.origin !== location.origin) return;
      const d = ev.data;
      if (!d || d.type !== 'qs-drive-download-complete' || d.proposalId !== id) return;
      if (finished) return;
      finished = true;
      cleanup();
      if (d.ok) {
        const synced = d.driveSync && d.driveSync.synced;
        toast(
          synced
            ? ('Downloaded ' + (d.fileName || 'quotation PDF') + ' & synced to Google Drive')
            : ('Downloaded ' + (d.fileName || 'quotation PDF')),
          'ok'
        );
        loadProposalsDriveConfig().catch(() => null);
      } else {
        toast(d.error || 'Could not export quotation PDF', 'err');
      }
    };
    window.addEventListener('message', onMsg);
    safetyTimer = setTimeout(() => {
      if (finished) return;
      finished = true;
      cleanup();
      toast('Quotation PDF export timed out — open in Studio to download.', 'err');
    }, 60000);

    frame.src = 'quotation.html?cloud=' + encodeURIComponent(id) + '&autoDownloadDrive=1';
    document.body.appendChild(frame);
  }

  async function onRowAction(ev) {
    const btn = ev.currentTarget;
    const act = btn.getAttribute('data-act');
    const id = btn.getAttribute('data-id');
    if (!id) return;
    const openMenu = btn.closest('details.row-menu');
    if (openMenu) openMenu.open = false;
    if (act === 'open') {
      openInStudio(id);
      return;
    }
    if (act === 'view') {
      viewProposal(id);
      return;
    }
    if (act === 'dl') {
      downloadProposalPdfAndSyncDrive(id, btn);
      return;
    }
    if (act === 'pub') {
      showPanel('publish',id);
      return;
    }
    if (act === 'send') {
      showPanel('send',id);
      return;
    }
    if (act === 'copy-link') {
      btn.disabled = true;
      try {
        const found = allProposals.find((x) => x.id === id) || {};
        const r = await api.publishProposal(id, {
          label: 'Customer link',
          expiresInDays: 30,
          note: 'Published from quotations list'
        });
        const resolved = resolveCustomerPortalUrl(r);
        const tokenObj = (r && (r.access || r.link)) || null;
        if (resolved.absolute) {
          rememberCustomerPortalUrl(id, tokenObj && tokenObj.id, resolved.absolute);
          try {
            await navigator.clipboard.writeText(resolved.absolute);
            toast('Copied customer link for ' + (found.customer || found.ref || 'quotation'), 'ok');
          } catch (_) {
            showPanel('publish', id);
            showPublishedLinkBanner(resolved);
            toast('Link ready — copy it from the box above', 'ok');
          }
        }
        await refreshAll();
        renderPropStats();
      } catch (err) {
        toast(err.message || 'Could not create customer link', 'err');
      } finally {
        btn.disabled = false;
      }
      return;
    }
    if (act === 'adv') {
      const found = allProposals.find((x) => x.id === id) || {};
      const prevStatus = found.status || 'draft';
      const next = NEXT_STATUS[prevStatus];
      if (!next) return;
      if (['sent','viewed','accepted'].includes(next) && !confirm('Mark this quotation ' + STATUS_LABEL[next] + ' manually? This does not verify customer delivery or approval.')) return;
      found.status = next;
      renderPropTable();
      renderPropStats();
      btn.disabled = true;
      try {
        await api.updateProposal(id, { status: next });
        toast('Status \u2192 ' + (STATUS_LABEL[next] || next), 'ok');
        await refreshAll();
        renderPropStats();
      } catch (err) {
        found.status = prevStatus;
        renderPropTable();
        renderPropStats();
        toast(err.message || 'Status update failed', 'err');
      } finally {
        btn.disabled = false;
      }
      return;
    }
    if (act === 'dup') {
      btn.disabled = true;
      try {
        const res = await api.duplicateProposal(id);
        if (res && res.proposal) {
          allProposals = [res.proposal].concat(allProposals);
          renderPropTable();
          renderPropStats();
        }
        toast('Proposal duplicated', 'ok');
        await refreshAll();
        if (canManage()) loadAdminStats();
      } catch (err) {
        toast(err.message || 'Duplicate failed', 'err');
      } finally {
        btn.disabled = false;
      }
      return;
    }
    if (act === 'del') {
      if (!confirm('Delete this cloud proposal? This cannot be undone from the dashboard.')) return;
      const prevRows = allProposals.slice();
      allProposals = allProposals.filter((x) => x.id !== id);
      renderPropTable();
      renderPropStats();
      btn.disabled = true;
      try {
        await api.deleteProposal(id);
        toast('Proposal deleted', 'ok');
        await refreshAll();
        if (canManage()) loadAdminStats();
      } catch (err) {
        allProposals = prevRows;
        renderPropTable();
        renderPropStats();
        toast(err.message || 'Delete failed', 'err');
      } finally {
        btn.disabled = false;
      }
    }
  }

  /** Hand a cloud proposal to the Studio via sessionStorage bridge. */
  function openInStudio(id, seedProposal) {
    try {
      sessionStorage.setItem('qs.cloudOpenId', id);
      const src = seedProposal || (Array.isArray(allProposals) ? allProposals.find((x) => x && x.id === id) : null);
      const seedForm = src && ((src.payload && src.payload.form) || src.form);
      const seedContent = src && ((src.payload && src.payload.content) || src.content);
      const hasFullForm = Boolean(seedProposal && seedForm && typeof seedForm === 'object') ||
        Boolean(seedForm && typeof seedForm === 'object' && Object.keys(seedForm).length > 0);
      if (src && hasFullForm) {
        sessionStorage.setItem('qs.cloudOpenSeed', JSON.stringify({
          id,
          ref: src.ref || '',
          form: seedForm,
          content: seedContent && typeof seedContent === 'object' ? seedContent : null
        }));
      } else {
        sessionStorage.removeItem('qs.cloudOpenSeed');
      }
    } catch (_) {}
    window.location.href = 'quotation.html?cloud=' + encodeURIComponent(id);
  }

  /** Open a proposal in the read-only customer viewer (share.html) without
      dropping into the Studio editor. The viewer reads the proposal from the
      local store key qstudio.proposal.<id>, so seed it there directly.
      dashboard.html does not load model.js (window.Proposals is undefined here),
      hence the direct localStorage write rather than a store-only put(). */
  async function viewProposal(id) {
    if (!id) return;
    let blob = allProposals.find((x) => x && x.id === id) || null;
    const hasForm = (b) => !!(b && b.form && typeof b.form === 'object' && Object.keys(b.form).length > 0);
    if (!hasForm(blob) && api && typeof api.getProposal === 'function') {
      try {
        const res = await api.getProposal(id);
        const fetched = res && (res.proposal || (res.form ? res : null));
        if (fetched && hasForm(fetched)) blob = fetched;
      } catch (_) { /* fall back to whatever the list already carries */ }
    }
    if (!hasForm(blob)) {
      toast('Could not load this quotation for viewing.', 'err');
      return;
    }
    /* Persist under the exact key share.html's Proposals.get() reads. */
    const stored = Object.assign({}, blob, { id });
    try {
      localStorage.setItem('qstudio.proposal.' + id, JSON.stringify(stored));
    } catch (_) { /* the viewer shows its own message if the seed fails */ }
    try {
      if (window.Proposals && typeof window.Proposals.put === 'function') window.Proposals.put(stored);
    } catch (_) { /* direct localStorage write above already covers this */ }
    window.open('share.html?p=' + encodeURIComponent(id), '_blank');
  }

  /** Reopen the user's last-active or most recently updated cloud quotation in Studio.
      Only creates a blank quotation when the workspace has none yet. */
  function openLatestInStudio() {
    const rows = Array.isArray(allProposals) ? allProposals.filter((x) => x && x.id) : [];
    if (rows.length) {
      let preferredCloudId = '';
      try {
        const cmap = Object.assign(
          {},
          JSON.parse(localStorage.getItem('qs.cloudMap.v1') || '{}') || {},
          JSON.parse(localStorage.getItem('qstudio.cloudMap') || '{}') || {}
        );
        const ws = JSON.parse(localStorage.getItem('qstudio.workspace') || '{}') || {};
        const candidates = [
          sessionStorage.getItem('qstudio.tabActiveId'),
          ws.last,
          localStorage.getItem('qstudio.activeId')
        ].filter(Boolean);
        for (const lid of candidates) {
          const cid = cmap[lid];
          if (cid && rows.some((r) => r.id === cid)) {
            preferredCloudId = cid;
            break;
          }
        }
      } catch (_) {}
      if (preferredCloudId) {
        openInStudio(preferredCloudId);
        return;
      }
      const latest = rows.slice().sort((a, b) =>
        String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''))
      )[0];
      if (latest && latest.id) {
        openInStudio(latest.id, latest);
        return;
      }
    }
    if (user && canEdit()) {
      createBlankAndOpen();
      return;
    }
    window.location.href = 'quotation.html';
  }

  let creatingDraft = false;
  async function createBlankAndOpen() {
    if (creatingDraft) return;
    creatingDraft = true;
    const buttons = [$('btnNewFromHome'), $('btnNewProposal')].filter(Boolean);
    buttons.forEach(b => b.disabled = true);
    try {
      const r = await api.createProposal({
        status: 'draft',
        form: {},
        title: 'Untitled customer — 0 kWp'
      });
      const id = r && r.proposal && r.proposal.id;
      toast('Draft created in cloud', 'ok');
      if (id) {
        try {
          sessionStorage.setItem('qs.flashToast', JSON.stringify({ msg: 'Draft created in cloud', kind: 'ok', at: Date.now() }));
        } catch (_) {}
        openInStudio(id, r.proposal);
      } else {
        await refreshAll();
        if (canManage()) loadAdminStats();
      }
    } catch (err) {
      toast(err.message || 'Could not create proposal', 'err');
    } finally { creatingDraft = false; buttons.forEach(b => b.disabled = false); }
  }

  const SIDEBAR_BUILD_LS_KEY = 'qs.sidebarBuildLabel';

  function paintSidebarBuildLabel(releaseObj) {
    const el = $('sidebarBuildLabel') || document.querySelector('.sidebar-build-foot .build-label');
    if (!el || !releaseObj || typeof releaseObj !== 'object') return;
    const label = typeof releaseObj.label === 'string' && releaseObj.label
      ? releaseObj.label
      : (releaseObj.version && releaseObj.hash
        ? ('NODE · ' + (releaseObj.node || '0x01') + ' · ' + releaseObj.version + ' · ' + releaseObj.hash)
        : '');
    if (!label) return;
    el.textContent = label;
    if (releaseObj.version && releaseObj.hash) {
      el.title = 'Live build ' + releaseObj.version + ' (' + releaseObj.hash + ')';
    }
    try { localStorage.setItem(SIDEBAR_BUILD_LS_KEY, label); } catch (_) {}
  }

  function hydrateCachedSidebarBuildLabel() {
    const el = $('sidebarBuildLabel') || document.querySelector('.sidebar-build-foot .build-label');
    if (!el) return;
    try {
      const cached = localStorage.getItem(SIDEBAR_BUILD_LS_KEY) || '';
      if (/^NODE\s*·\s*0x01\s*·\s*v2\.\d+\.\d+\s*·\s*[0-9a-f]{7}$/i.test(cached)) {
        el.textContent = cached;
      }
    } catch (_) {}
  }

  async function syncSidebarBuildVersion(prefetchedHealth) {
    try {
      const h = prefetchedHealth || (api && typeof api.health === 'function' ? await api.health() : null);
      if (h && h.release) paintSidebarBuildLabel(h.release);
      return h;
    } catch (_) {
      return null;
    }
  }

  async function refreshHealth() {
    const el = $('settingsHealth');
    const h = await syncSidebarBuildVersion();
    if (!el) return;
    if (!h) {
      el.textContent = 'Platform API not reachable from this page.';
      return;
    }
    const relTag = h.release && h.release.version
      ? (h.release.version + (h.release.hash ? ' · ' + h.release.hash : ''))
      : (h.codeVersion || '?');
    el.innerHTML =
      'API <strong>ok</strong> · phase <strong>' + escapeHtml(h.phase || '?') + '</strong> · storage <strong>' +
      escapeHtml(h.storage || '?') + '</strong> · release <strong>' + escapeHtml(relTag) + '</strong> · code <strong>' +
      escapeHtml(h.codeVersion || '?') + '</strong> · ' + escapeHtml(h.time || '');
    /* Health warnings are configuration state only - they never name an email
       or admit that a designated admin exists. */
    const warns = (h.warnings || []).filter(Boolean);
    if (warns.length) {
      el.innerHTML += '<br><span class="warn">' + warns.map(escapeHtml).join('<br>') + '</span>';
    }
  }

  /* ---------- project gallery (staff uploads) ---------- */
  const GALLERY_LABEL = { site: 'Site', industrial: 'Industrial', commercial: 'Commercial', residential: 'Residential' };

  function openGalleryUploadDrawer(focusFile = false) {
    const drawer = $('galleryUploadDrawer');
    const toggle = $('btnToggleGalleryUpload');
    if (drawer) drawer.hidden = false;
    if (toggle) toggle.setAttribute('aria-expanded', 'true');
    if (focusFile) $('galleryFile')?.focus();
  }
  function closeGalleryUploadDrawer() {
    const drawer = $('galleryUploadDrawer');
    const toggle = $('btnToggleGalleryUpload');
    if (drawer) drawer.hidden = true;
    if (toggle) toggle.setAttribute('aria-expanded', 'false');
  }

  let galleryLoad = 0;
  let galleryCache = { uid: '', loaded: false, items: [], at: 0 };

  function renderGalleryGridItems(allItems) {
    const grid = $('galleryGrid');
    const count = $('galleryCount');
    if (!grid) return;
    const category = $('galleryFilter')?.value || '';
    const items = (Array.isArray(allItems) ? allItems : []).filter(g => !category || g.category === category);
    if (count) count.textContent = items.length + (items.length === 1 ? ' photo' : ' photos');
    if (!items.length) {
      grid.innerHTML = '<div class="empty-pad">No photos in this category.</div>';
      return;
    }
    grid.innerHTML = items.map((g) => (
      '<figure class="gcard">' +
        '<button type="button" class="gimg" data-view="' + escapeHtml(g.url) + '" data-cap="' + escapeHtml(g.caption || 'Site photo') + '" aria-label="Enlarge ' + escapeHtml(g.caption || 'site photo') + '">' +
          '<img src="' + escapeHtml(g.url) + '" alt="' + escapeHtml(g.caption || 'Site photo') + '" loading="lazy" decoding="async" />' +
        '</button>' +
        '<figcaption><span>' + escapeHtml(g.caption || 'Site photo') + '</span>' +
        '<span class="muted micro">' + escapeHtml(GALLERY_LABEL[g.category] || 'Site') + ' \u00b7 ' + escapeHtml(fmtDate(g.created_at)) + '</span></figcaption>' +
        (canGalleryWrite() ? '<button type="button" class="btn btn-danger-soft btn-sm gdel" data-del="' + escapeHtml(g.id) + '">Remove photo</button>' : '') +
      '</figure>'
    )).join('');
    grid.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
      openGalleryViewer(b.getAttribute('data-view'), b.getAttribute('data-cap'));
    }));
    grid.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => {
      deleteGalleryItem(b.getAttribute('data-del'), b);
    }));
  }

  async function refreshGalleryPanel(opts) {
    const silent = !!(opts && opts.silent);
    const grid = $('galleryGrid');
    const count = $('galleryCount');
    if (!grid) return;
    const curUid = (user && user.id) || '';
    if (galleryCache.uid !== curUid) {
      galleryCache = { uid: curUid, loaded: false, items: [], at: 0 };
    }
    if (galleryCache.loaded && !silent) {
      renderGalleryGridItems(galleryCache.items);
      if (Date.now() - galleryCache.at < 20000) return;
    }
    const requestId = ++galleryLoad;
    if (!galleryCache.loaded && !silent) {
      grid.setAttribute('aria-busy', 'true');
      grid.innerHTML = '<div class="workspace-loading" role="status"><span>Loading project photos…</span><div class="workspace-skeleton" aria-hidden="true"><i></i><i></i><i></i></div></div>';
      if (count) count.textContent = 'Loading…';
    }
    try {
      const r = await api.listGallery();
      if (requestId !== galleryLoad) return;
      const allItems = (r && r.gallery) || [];
      galleryCache = { uid: curUid, loaded: true, items: allItems, at: Date.now() };
      if (!silent || $('panel-gallery')?.classList.contains('on')) {
        renderGalleryGridItems(allItems);
      }
    } catch (err) {
      if (requestId !== galleryLoad) return;
      if (silent && !$('panel-gallery')?.classList.contains('on')) return;
      if(err.data?.code==='MEMBERSHIP_REQUIRED'){
        if(count)count.textContent='Restricted';
        grid.innerHTML='<div class="empty-pad">Company gallery requires membership. <button type="button" class="text-link" data-workspace-access>Request access</button></div>';return;
      }
      if (!galleryCache.loaded) {
        if (count) count.textContent = 'Unavailable';
        grid.innerHTML = '<div class="empty-pad" role="status">Gallery unavailable. <button type="button" class="text-link" id="retryGallery">Retry</button></div>';
        $('retryGallery')?.addEventListener('click', () => refreshGalleryPanel());
      }
    } finally {
      if (requestId === galleryLoad) grid.setAttribute('aria-busy', 'false');
    }
  }

  function openGalleryViewer(src, cap) {
    const dlg = $('galleryViewer');
    if (!dlg || !dlg.showModal) { window.open(src, '_blank', 'noopener'); return; }
    if ($('galleryLarge')) { $('galleryLarge').src = src; $('galleryLarge').alt = cap || 'Site photo'; }
    if ($('galleryViewerCap')) $('galleryViewerCap').textContent = cap || '';
    if (!dlg.open) dlg.showModal();
  }

  async function deleteGalleryItem(id, btn) {
    if (!id) return;
    if (!confirm('Delete this photo? This cannot be undone.')) return;
    if (btn) btn.disabled = true;
    try {
      await api.deleteGallery(id);
      galleryCache.at = 0;
      toast('Photo deleted', 'ok');
      await refreshGalleryPanel();
    } catch (err) {
      toast(err.message || 'Delete failed', 'err');
      if (btn) btn.disabled = false;
    }
  }

  /* Shrink photos in the browser (max ~1400px, JPEG, under ~900 KB) so the
     free database tier holds thousands of them and pages stay fast. */
  function compressPhoto(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const MAXDIM = 1400;
        let w = img.naturalWidth, hgt = img.naturalHeight;
        if (!w || !hgt) { reject(new Error('Could not read that image.')); return; }
        const scale = Math.min(1, MAXDIM / Math.max(w, hgt));
        w = Math.max(1, Math.round(w * scale));
        hgt = Math.max(1, Math.round(hgt * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = hgt;
        const ctx = canvas.getContext('2d');
        if (!ctx) { reject(new Error('Image tools unavailable in this browser.')); return; }
        ctx.drawImage(img, 0, 0, w, hgt);
        const attempt = (q, last) => canvas.toBlob((b) => {
          if (!b) { reject(new Error('Could not process that image.')); return; }
          if (b.size <= 900 * 1024 || last) {
            if (b.size > 900 * 1024) {
              reject(new Error('Photo is too large even compressed (kept under ~900 KB to meet the upload limit).'));
              return;
            }
            resolve(b);
            return;
          }
          attempt(0.7, true);
        }, 'image/jpeg', q);
        attempt(0.85, false);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that image file.')); };
      img.src = url;
    });
  }

  async function uploadGalleryPhoto() {
    const fileInput = $('galleryFile');
    const msg = $('galleryMsg');
    const file = fileInput && fileInput.files && fileInput.files[0];
    if (msg) msg.textContent = '';
    if (!file) { if (msg) msg.textContent = 'Choose a photo file first.'; toast('Choose a photo file first.', 'err'); return; }
    if (file.size > 20 * 1024 * 1024) { if (msg) msg.textContent = 'File is over 20 MB.'; toast('File is over 20 MB.', 'err'); return; }
    const btn = $('btnGalleryUpload');
    if (btn) btn.disabled = true;
    if (msg) msg.textContent = 'Optimizing photo…';
    try {
      const small = await compressPhoto(file);
      const up = new File([small], (file.name || 'photo').replace(/\.[a-z0-9]+$/i, '') + '.jpg', { type: 'image/jpeg' });
      await api.uploadGallery(up, {
        caption: ($('galleryCaption') && $('galleryCaption').value || '').trim(),
        category: ($('galleryCategory') && $('galleryCategory').value) || 'site'
      });
      if (fileInput) fileInput.value = '';
      if ($('galleryCaption')) $('galleryCaption').value = '';
      if (msg) msg.textContent = 'Uploaded.';
      closeGalleryUploadDrawer();
      galleryCache.at = 0;
      toast('Photo uploaded', 'ok');
      await refreshGalleryPanel();
    } catch (err) {
      if (msg) msg.textContent = err.message || 'Upload failed';
      toast(err.message || 'Upload failed', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  window.QSDash = {
    orderedActivity,
    proposals: () => allProposals,
    setProposals: rows => { allProposals = rows; renderPropTable(); renderPropStats(); if (window.QSDashHome && typeof window.QSDashHome.paint === 'function') window.QSDashHome.paint(); },
    amcSummary: () => amcSummary,
    amcContracts: () => amcContracts,
    amcTasks: () => amcTasks,
    user: () => user,
    canEdit,
    canExportShare,
    canAmcWrite,
    canAmcSitesWrite,
    canAmcTasksAssign,
    canAmcWorkRecord,
    canGalleryWrite,
    canAnalytics,
    canManage,
    powerLabel,
    refresh: () => refreshAll(),
    refreshAmc: () => refreshAmcPanel(),
    refreshArs: () => refreshArsPanel(),
    animateCards,
    openGalleryUploadDrawer,
    closeGalleryUploadDrawer,
    show: (name, id) => showPanel(name, id),
    showAmcOverdue: (siteQ) => { showPanel('amc'); openAmcOverdueView(siteQ || ''); },
    showAmcVerify: (filterKey) => { showPanel('amc'); openAmcVerifyView(filterKey || ''); },
    showAmcSite: (siteQuery) => {
      showPanel('amc');
      if ($('amcFilterAmc')) $('amcFilterAmc').value = 'all';
      if ($('amcFilterStatus')) $('amcFilterStatus').value = 'all';
      if ($('amcFilterSubsidy')) $('amcFilterSubsidy').value = 'all';
      if ($('amcSearch')) $('amcSearch').value = siteQuery || '';
      switchAmcTab('sites');
      renderAmcTable();
    },
    showSettings,
    open: (id) => openInStudio(id),
    openStudio: () => openLatestInStudio(),
    toast,
    refreshTable: () => renderPropTable(),
    showTasks(filter, id) { focusedTaskId = id || null; if ($('taskFilter')) $('taskFilter').value = filter || 'all'; if (taskView !== 'list') setTaskView('list'); showPanel('tasks'); },
    tasks: () => taskRows,
    /* Home already fetched /api/tasks: reuse it for the sidebar badge. */
    syncTasks(payload) {
      if (!payload || $('panel-tasks')?.classList.contains('on')) return;
      applyTaskListMeta(payload);
      taskRows = Array.isArray(payload.tasks) ? payload.tasks : [];
      updateTasksNavBadge();
    },
    taskAccess: () => taskAccess,
    filterStatus(status) { if ($('filterStatus')) $('filterStatus').value = status || ''; if ($('filterQ')) $('filterQ').value = ''; showPanel('proposals'); }
  };

  /* DevTools F12 Console helpers:
       getRoleGuardPassword()               -> shows current guard password (System Admin only)
       setRoleGuardPassword('newPassword')  -> changes guard password (System Admin directly, or pass (oldPw, newPw) for Owner) */
  async function getRoleGuardPassword() {
    const out = await api.getRoleAuthPassword();
    if (out && out.password) {
      console.log('[RoleGuard] Current password:', out.password);
      return out.password;
    }
    const msg = (out && out.message) || 'Initial default guard password is active (hashed). Run setRoleGuardPassword("newPassword") to store a retrievable password.';
    console.info('[RoleGuard]', msg);
    return null;
  }

  async function setRoleGuardPassword(newOrCurrent, maybeNew) {
    let currentPassword = '';
    let newPassword = '';
    if (typeof maybeNew === 'string' && maybeNew.length > 0) {
      currentPassword = String(newOrCurrent || '');
      newPassword = maybeNew;
    } else {
      newPassword = typeof newOrCurrent === 'string' ? newOrCurrent : '';
    }
    if (!newPassword) {
      const msg = 'Usage: setRoleGuardPassword("newPassword")';
      console.warn('[RoleGuard]', msg);
      throw new Error(msg);
    }
    const out = await api.setRoleAuthPassword(currentPassword, newPassword);
    toast('Role guard password updated', 'ok');
    console.log('[RoleGuard] Role guard password updated.');
    return out;
  }

  window.getRoleGuardPassword = getRoleGuardPassword;
  window.setRoleGuardPassword = setRoleGuardPassword;

  window.QSRoleAuth = {
    status: () => api.roleAuthStatus(),
    getPassword: () => getRoleGuardPassword(),
    setPassword: (a, b) => setRoleGuardPassword(a, b),
    changePassword: (a, b) => setRoleGuardPassword(a, b)
  };
  /* ---------- boot ---------- */
  async function boot() {
    /* Sign-in lives on index.html now — this page only gates on a live session. */
    loginAuth = null;

    async function doLogout() {
      try { await api.logout(); } catch (_) {}
      location.href = 'index.html';
    }
    function closeUserAccountMenu() {
      const menu = $('userAccountMenu');
      const btn = $('btnUserChip');
      if (menu) menu.hidden = true;
      if (btn) btn.setAttribute('aria-expanded', 'false');
    }
    if ($('btnUserChip')) {
      $('btnUserChip').addEventListener('click', (ev) => {
        ev.stopPropagation();
        const menu = $('userAccountMenu');
        if (!menu) { showSettings('profile'); return; }
        const willOpen = menu.hidden;
        if (willOpen) {
          $('bellDrop')?.classList.remove('on');
          $('btnBell')?.setAttribute('aria-expanded', 'false');
          $('themeMenu')?.classList.remove('open');
          $('themeTrigger')?.setAttribute('aria-expanded', 'false');
          if ($('userMenuTeam')) $('userMenuTeam').hidden = !canManage();
        }
        menu.hidden = !willOpen;
        $('btnUserChip').setAttribute('aria-expanded', String(willOpen));
      });
    }
    $('userAccountMenu')?.addEventListener('click', (ev) => ev.stopPropagation());
    $('userMenuSettings')?.addEventListener('click', () => {
      closeUserAccountMenu();
      showSettings('profile');
    });
    $('userMenuPassword')?.addEventListener('click', () => {
      closeUserAccountMenu();
      showSettings('security');
      setTimeout(() => ($('currPassword') || $('newPassword'))?.focus(), 40);
    });
    $('userMenuTeam')?.addEventListener('click', () => {
      closeUserAccountMenu();
      showSettings('team');
    });
    document.addEventListener('click', (ev) => {
      const wrap = $('userMenuWrap');
      if (wrap && !wrap.contains(ev.target)) closeUserAccountMenu();
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') closeUserAccountMenu();
    });
    if ($('btnLogout')) $('btnLogout').addEventListener('click', () => {
      closeUserAccountMenu();
      doLogout();
    });
    if ($('btnLogout2')) $('btnLogout2').addEventListener('click', doLogout);

    if ($('btnChangePassword')) {
      $('btnChangePassword').addEventListener('click', async () => {
        const msg = $('passwordChangeMsg');
        const cur = ($('currPassword') && $('currPassword').value) || '';
        const n1 = ($('newPassword') && $('newPassword').value) || '';
        const n2 = ($('newPassword2') && $('newPassword2').value) || '';
        if (msg) msg.textContent = '';
        if (!cur || !n1) {
          const text = 'Enter your current and new passwords.';
          if (msg) msg.textContent = text;
          toast(text, 'err');
          return;
        }
        if (n1 !== n2) {
          const text = 'New password and confirmation do not match.';
          if (msg) msg.textContent = text;
          toast(text, 'err');
          return;
        }
        $('btnChangePassword').disabled = true;
        try {
          const r = await api.changePassword(cur, n1);
          if ($('currPassword')) $('currPassword').value = '';
          if ($('newPassword')) $('newPassword').value = '';
          if ($('newPassword2')) $('newPassword2').value = '';
          if (msg) msg.textContent = r.message || 'Password updated.';
          toast('Password changed', 'ok');
        } catch (err) {
          const text = err.message || 'Could not change password';
          if (msg) msg.textContent = text;
          toast(text, 'err');
        } finally {
          $('btnChangePassword').disabled = false;
        }
      });
    }
    if ($('btnSaveProfile')) {
      $('btnSaveProfile').addEventListener('click', async () => {
        const name = ($('profileName') && $('profileName').value || '').trim();
        const phone = ($('profilePhone') && $('profilePhone').value || '').trim();
        const instagram = (($('profileInstagram') && $('profileInstagram').value) || '').trim();
        const linkedin = (($('profileLinkedin') && $('profileLinkedin').value) || '').trim();
        const custom = (($('profileCustom') && $('profileCustom').value) || '').trim();
        const themeSel = $('profileThemeSelect');
        const msg = $('profileSaveMsg');
        if (msg) msg.textContent = '';
        if (!name) {
          if (msg) msg.textContent = 'Name cannot be empty.';
          toast('Name cannot be empty', 'err');
          return;
        }

        const manage = canManage();
        const isAdminUser = !!(user && user.isAdmin);
        const isSysAdmin = isSystemAdminUser(user);
        const payload = { name, phone, instagram, linkedin, custom };
        if (themeSel && ['light', 'dark', 'system'].includes(themeSel.value)) {
          payload.theme = themeSel.value;
        } else if (themeSel && themeSel.value === '') {
          payload.theme = '';
        }
        let nextRole = null;
        let nextTitle = '';
        let roleChanged = false;

        if (manage) {
          const deptSel = $('profileDepartment');
          const deptInp = $('profileDepartmentCustom');
          if (deptSel) {
            let deptVal = deptSel.value;
            if (deptVal === '__custom__') {
              deptVal = (deptInp && deptInp.value || '').trim();
              if (!deptVal) {
                toast('Please enter a department name', 'err');
                if (deptInp) deptInp.focus();
                return;
              }
            }
            payload.department = deptVal;
          }

          if (isSysAdmin) {
            payload.title = ($('profileTitle') && $('profileTitle').value || '').trim();
          } else if ($('profileRoleSelect')) {
            nextRole = $('profileRoleSelect').value;
            nextTitle = ($('profileTitle') && $('profileTitle').value || '').trim();
            if (nextRole === 'custom' && !nextTitle) {
              toast('Please enter a custom role title', 'err');
              if ($('profileTitle')) $('profileTitle').focus();
              return;
            }
            const curNorm = ['production', 'site_engineer', 'editor'].includes(String(user.role || '').toLowerCase())
              ? 'sales'
              : String(user.role || '').toLowerCase();
            roleChanged = Boolean(nextRole && (nextRole !== curNorm || (nextRole === 'custom' && nextTitle !== String(user.roleCustom || ''))));
          }
        }

        $('btnSaveProfile').disabled = true;
        const ok = await confirmDialog({
          title: 'Save your profile?',
          body: roleChanged
            ? 'Your profile details, department and role will be updated across the workspace.'
            : 'Your profile details will be updated across the workspace.',
          confirm: 'Save changes'
        });
        if (!ok) { $('btnSaveProfile').disabled = false; return; }
        try {
          if (manage && !isSysAdmin && roleChanged && nextRole) {
            const targetRoleName = privilegedRoleLabel(nextRole, nextRole === 'custom' ? nextTitle : '');
            const roleAuth = await runWithRolePassword(
              nextRole,
              (pw) => api.setTeamRole(user.id, nextRole, nextRole === 'custom' ? nextTitle : '', pw),
              'Changing your role to ' + targetRoleName + ' requires the role authorization password.',
              nextRole === 'custom' ? nextTitle : ''
            );
            if (!roleAuth.ok) {
              $('btnSaveProfile').disabled = false;
              return;
            }
            const rOut = roleAuth.result;
            const r = await api.updateProfile(payload);
            user = r.user;
            if (rOut && rOut.member) {
              user.role = rOut.member.role;
              user.roleCustom = rOut.member.roleCustom || null;
              user.roleLabel = rOut.member.roleLabel || roleLabel(rOut.member.role);
              if (rOut.member.isAdmin != null) user.isAdmin = !!rOut.member.isAdmin;
              if (rOut.member.isSystemAdmin != null) user.isSystemAdmin = !!rOut.member.isSystemAdmin;
              if (rOut.member.fullAccess != null) user.fullAccess = !!rOut.member.fullAccess;
              user.seesAll = !!(user.fullAccess || user.isAdmin || ['owner', 'manager'].includes(String(user.role || '').toLowerCase()));
              user.canWrite = rOut.member.canWrite;
              user.canManageTeam = rOut.member.canManageTeam;
            }
          } else {
            const r = await api.updateProfile(payload);
            user = r.user;
          }
          showApp();
          await renderHome();
          refreshProfileNudge();
          if (canManage()) refreshTeamPanel();
          if (msg) msg.textContent = 'Profile saved.';
          toast('Profile saved', 'ok');
        } catch (err) {
          if (msg) msg.textContent = err.message || 'Could not save profile';
          toast(err.message || 'Could not save profile', 'err');
        } finally {
          $('btnSaveProfile').disabled = false;
        }
      });
    }

    /* Member card, removal warning and the one-time nudge — bound once, so a
       re-render of the table can never stack a second listener. */
    if ($('memberInfoClose')) $('memberInfoClose').addEventListener('click', () => closeDialog('memberInfo'));
    if ($('miDelete')) $('miDelete').addEventListener('click', askRemoveMember);
    if ($('miToggleDisable')) {
      $('miToggleDisable').addEventListener('click', async () => {
        const m = memberInFocus;
        if (!m || !canManage()) return;
        const willDisable = !m.disabled;
        const ok = await confirmDialog({
          title: willDisable ? 'Disable this account?' : 'Re-enable this account?',
          body: willDisable
            ? ((m.name || m.email) + ' will be signed out immediately and blocked from logging in.')
            : ((m.name || m.email) + ' will be allowed to sign in again.'),
          confirm: willDisable ? 'Disable user' : 'Enable user'
        });
        if (!ok) return;
        $('miToggleDisable').disabled = true;
        try {
          const out = await api.setMemberDisabled(m.id, willDisable);
          if (out && out.member) Object.assign(m, out.member);
          openMemberInfo(m.id);
          await refreshTeamPanel();
          loadAdminStats();
          toast(willDisable ? 'Account disabled' : 'Account re-enabled', 'ok');
        } catch (err) {
          toast(err.message || 'Could not update account status', 'err');
        } finally {
          if ($('miToggleDisable')) $('miToggleDisable').disabled = false;
        }
      });
    }
    /* The heart lives in the card, which is rebuilt only as HTML — so it is
       bound once, here, and reads memberInFocus on click. Every other pill in
       the reach-out row is a plain <a>, so the browser does the navigating and
       none of them need a listener (the two copy buttons are gone). */
    if ($('miLike')) $('miLike').addEventListener('click', toggleLike);
    if ($('dcCancel')) $('dcCancel').addEventListener('click', () => closeDialog('deleteConfirm'));
    if ($('dcConfirm')) $('dcConfirm').addEventListener('click', confirmRemoveMember);
    if ($('btnNudgeClose')) {
      $('btnNudgeClose').addEventListener('click', () => {
        const el = $('profileNudge');
        if (el) el.hidden = true;
      });
    }
    if ($('btnNudgeGo')) {
      $('btnNudgeGo').addEventListener('click', () => {
        showSettings('profile');
        const focusField = $('profilePhone') || $('profileName');
        if (focusField) focusField.focus();
      });
    }

    if ($('galleryFilter')) $('galleryFilter').addEventListener('change',refreshGalleryPanel);
    document.querySelectorAll('[data-go-panel]').forEach(b=>b.addEventListener('click',()=>{
      const name = b.dataset.goPanel;
      const active = document.querySelector('.panel.on')?.id;
      const id = active === 'panel-send' ? $('sendSelect')?.value : active === 'panel-publish' ? $('publishSelect')?.value : null;
      showPanel(name,id);
    }));
    document.querySelectorAll('[data-focus]').forEach(b=>b.addEventListener('click',()=>$(b.dataset.focus)?.focus()));
    document.querySelectorAll('[data-settings]').forEach(b=>b.addEventListener('click',()=>{
      showSettings(b.dataset.settings);
    }));
    document.addEventListener('click', e=>document.querySelectorAll('.row-menu[open]').forEach(menu=>{if(!menu.contains(e.target))menu.open=false;}));
    document.addEventListener('keydown',e=>{if(e.key==='Escape')document.querySelectorAll('.row-menu[open]').forEach(menu=>menu.open=false);});
    document.querySelectorAll('.nav-item[data-panel]').forEach((n) => {
      n.addEventListener('click', () => {
        showPanel(n.getAttribute('data-panel'));
      });
    });
    document.querySelectorAll('.nav-item[data-settings-nav]').forEach((n) => {
      n.addEventListener('click', () => {
        if (!canManage()) return;
        showSettings(n.getAttribute('data-settings-nav'));
      });
    });
    if ($('btnRefreshActivity')) {
      $('btnRefreshActivity').addEventListener('click', () => {
        loadActivityLog();
        loadAdminStats();
      });
    }
    if ($('btnRefreshSessions')) {
      $('btnRefreshSessions').addEventListener('click', () => {
        loadSessions();
        loadAdminStats();
      });
    }

    $('btnNewFromHome').addEventListener('click', createBlankAndOpen);
    $('btnNewProposal').addEventListener('click', createBlankAndOpen);
    if ($('sideOpenStudioLink')) {
      $('sideOpenStudioLink').addEventListener('click', (ev) => {
        if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
        if (user) {
          ev.preventDefault();
          openLatestInStudio();
        }
      });
    }
    if ($('btnSaveDriveProposalsFolder')) {
      $('btnSaveDriveProposalsFolder').addEventListener('click', saveProposalsDriveConfigUI);
    }
    const updateQuoteFilters = () => { quotePage = 1; renderPropTable(); renderPropStats(); };
    $('filterQ').addEventListener('input', updateQuoteFilters);
    $('filterQ').addEventListener('keydown', event => {
      if (event.key === 'Escape' && $('filterQ').value) { event.preventDefault(); $('filterQ').value = ''; updateQuoteFilters(); }
    });
    $('filterStatus').addEventListener('change', updateQuoteFilters);
    $('quoteSort')?.addEventListener('change', updateQuoteFilters);
    $('resetQuoteFilters')?.addEventListener('click', clearQuoteFilters);
    document.querySelectorAll('[data-quote-view]').forEach(button => button.addEventListener('click', () => {
      $('filterStatus').value = button.dataset.quoteView; updateQuoteFilters();
    }));
    const turnQuotePage = delta => {
      const pages = Math.max(1, Math.ceil(filteredProposals().length / QUOTE_PAGE_SIZE));
      quotePage = Math.max(1, Math.min(pages, quotePage + delta)); renderPropTable();
      $('quoteResults')?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      $('quoteResults')?.setAttribute('tabindex', '-1'); $('quoteResults')?.focus({ preventScroll: true });
    };
    $('quotePrev')?.addEventListener('click', () => turnQuotePage(-1));
    $('quoteNext')?.addEventListener('click', () => turnQuotePage(1));
    if ($('btnPublish')) $('btnPublish').addEventListener('click', publishSelected);
    if ($('btnCreateExtraLink')) $('btnCreateExtraLink').addEventListener('click', () => createExtraCustomerLink('full'));
    if ($('btnCreateShortLink')) $('btnCreateShortLink').addEventListener('click', () => createExtraCustomerLink('power'));
    if ($('publishSelect')) {
      $('publishSelect').addEventListener('change', () => { refreshPublishPanel(); });
    }
    if ($('btnSendPrepare')) $('btnSendPrepare').addEventListener('click', prepareSend);
    if ($('btnSendLaunch')) $('btnSendLaunch').addEventListener('click', launchChannel);
    if ($('btnSendCopy')) $('btnSendCopy').addEventListener('click', copySendMessage);
    ['sendMessage', 'sendRecipientName', 'sendRecipientTo', 'sendLinkFormat'].forEach(id => {
      if ($(id)) $(id).addEventListener('input', invalidatePreparedSend);
      if ($(id) && $(id).tagName === 'SELECT') $(id).addEventListener('change', invalidatePreparedSend);
    });
    if ($('sendSelect')) {
      $('sendSelect').addEventListener('change', () => {
        if ($('sendMessage')) $('sendMessage').value = '';
        if ($('sendRecipientName')) $('sendRecipientName').value = '';
        if ($('sendRecipientTo')) $('sendRecipientTo').value = '';
        refreshSendPanel();
      });
    }
    if ($('sendChannel')) {
      $('sendChannel').addEventListener('change', () => {
        invalidatePreparedSend();
        /* Refresh defaults for the new channel without wiping a custom message. */
        const id = $('sendSelect') && $('sendSelect').value;
        const chAtStart = $('sendChannel').value;
        if (!id) return;
        api.sendPreview(id).then((preview) => {
          if (($('sendSelect') && $('sendSelect').value) !== id || ($('sendChannel') && $('sendChannel').value) !== chAtStart) return;
          if ($('sendRecipientTo')) {
            $('sendRecipientTo').value = chAtStart === 'email_manual'
              ? (preview.defaultEmail || '')
              : (preview.defaultWhatsApp || '');
          }
        }).catch(() => {});
      });
    }
    if ($('btnMarkAllRead')) {
      $('btnMarkAllRead').addEventListener('click', async () => {
        try {
          await api.markAllNotificationsRead();
          toast('Notifications marked read', 'ok');
          await refreshActivityPanel();
          await refreshAll();
        } catch (err) {
          toast(err.message || 'Could not update notifications', 'err');
        }
      });
    }
    if ($('taskFilter')) $('taskFilter').addEventListener('change', refreshTasksPanel);
    bindTasksManager();
    if ($('btnTaskAdd')) $('btnTaskAdd').addEventListener('click', addTask);
    if ($('btnTaskCancelEdit')) $('btnTaskCancelEdit').addEventListener('click', resetTaskEditor);
    if ($('btnReportRefresh')) $('btnReportRefresh').addEventListener('click', refreshReportsPanel);
    if ($('btnGalleryUpload')) $('btnGalleryUpload').addEventListener('click', uploadGalleryPhoto);
    if ($('btnToggleGalleryUpload')) {
      $('btnToggleGalleryUpload').addEventListener('click', () => {
        const drawer = $('galleryUploadDrawer');
        if (drawer && drawer.hidden) openGalleryUploadDrawer(true);
        else closeGalleryUploadDrawer();
      });
    }
    if ($('btnCloseGalleryUpload')) $('btnCloseGalleryUpload').addEventListener('click', closeGalleryUploadDrawer);
    document.querySelectorAll('#quotationsSubtabs [data-quote-subtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-quote-subtab');
        if (target) showPanel(target);
      });
    });
    if ($('galleryViewerClose')) $('galleryViewerClose').addEventListener('click', () => { const d = $('galleryViewer'); if (d && d.open) d.close(); });
    if ($('galleryViewer')) $('galleryViewer').addEventListener('click', (e) => { const d = $('galleryViewer'); if (e.target === d && d.open) d.close(); });

    /* Draggable vertical offset for floating Studio AI launcher (#assistantLauncher) */
    (function wireAssistantFloatDrag() {
      if (typeof navigator !== 'undefined' && navigator.webdriver) {
        document.documentElement.dataset.webdriver = '1';
      }
      const btn = $('assistantLauncher');
      if (!btn || btn.dataset.dragWired) return;
      btn.dataset.dragWired = '1';
      const applyBottom = (px) => {
        const maxB = Math.max(24, (window.innerHeight || 800) - 84);
        const clamped = Math.max(16, Math.min(maxB, Math.round(px)));
        btn.style.bottom = clamped + 'px';
        const pnl = $('assistantPanel');
        if (pnl) {
          const panelBottom = Math.min(Math.max(20, (window.innerHeight || 800) - 670), clamped + 62);
          pnl.style.bottom = Math.max(20, panelBottom) + 'px';
        }
        return clamped;
      };
      try {
        const saved = Number(localStorage.getItem('qs.aiLauncher.bottom'));
        if (Number.isFinite(saved) && saved >= 16) applyBottom(saved);
      } catch (_) {}
      let dragState = null;
      let suppressNextClick = false;
      btn.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 && ev.pointerType === 'mouse') return;
        const rect = btn.getBoundingClientRect();
        dragState = {
          pointerId: ev.pointerId,
          startY: ev.clientY,
          startBottom: Math.max(16, (window.innerHeight || 800) - rect.bottom),
          moved: false
        };
      });
      window.addEventListener('pointermove', (ev) => {
        if (!dragState || ev.pointerId !== dragState.pointerId) return;
        const dy = dragState.startY - ev.clientY;
        if (!dragState.moved && Math.abs(dy) < 6) return;
        dragState.moved = true;
        btn.classList.add('is-dragging');
        applyBottom(dragState.startBottom + dy);
      });
      const finishDrag = (ev) => {
        if (!dragState || (ev && ev.pointerId != null && ev.pointerId !== dragState.pointerId)) return;
        if (dragState.moved) {
          suppressNextClick = true;
          setTimeout(() => { suppressNextClick = false; }, 250);
          try {
            const rect = btn.getBoundingClientRect();
            localStorage.setItem('qs.aiLauncher.bottom', String(Math.round((window.innerHeight || 800) - rect.bottom)));
          } catch (_) {}
        }
        btn.classList.remove('is-dragging');
        dragState = null;
      };
      window.addEventListener('pointerup', finishDrag);
      window.addEventListener('pointercancel', finishDrag);
      btn.addEventListener('click', (ev) => {
        if (suppressNextClick) {
          suppressNextClick = false;
          ev.preventDefault();
          ev.stopImmediatePropagation();
        }
      }, true);
    })();

    const resync = () => {
      if (!user || document.hidden) return;
      pollSyncState();
    };
    document.addEventListener('visibilitychange', resync);
    window.addEventListener('focus', resync);
    window.addEventListener('online', resync);
    window.addEventListener('pageshow', (e) => { if (e.persisted) resync(); });
    if (api.sync && typeof api.sync.subscribe === 'function') {
      api.sync.subscribe((ev) => {
        if (!user || !ev || !ev.scope) return;
        applySyncScope(ev.scope);
      });
    }
    hydrateCachedSidebarBuildLabel();
    void syncSidebarBuildVersion();
    setInterval(resync, 4000);
    /* session restore */
    try {
      try {
        user = await api.currentUser();
      } catch (meErr) {
        if (meErr && (meErr.code === 'PREVIEW_BACKEND_DISABLED' || meErr.code === 'NETWORK' || meErr.status === 404 || meErr.status === 405)) {
          const avail = await api.isAvailable();
          if (!avail) {
            showAuthError('This static preview has no connected backend and cannot access production records. Use a configured local API server or a staging backend for data workflows.');
            return;
          }
        }
        const isTransient = meErr && (!meErr.status || meErr.status >= 500 || meErr.code === 'NETWORK' || meErr.code === 'TIMEOUT');
        if (isTransient && api && typeof api.hasStoredSession === 'function' && api.hasStoredSession()) {
          await new Promise((r) => setTimeout(r, 600));
          user = await api.currentUser();
        } else {
          throw meErr;
        }
      }
      if (user) {
        showApp();
        pollSyncState({ initOnly: true });
        const refreshTask = refreshAll();
        const handoff = new URLSearchParams(location.search), id = handoff.get('proposal');
        /* Older links call the Sales & CRM page "growth". */
        const panel = handoff.get('panel') === 'growth' ? 'sales' : handoff.get('panel');
        if (panel === 'settings') {
          showSettings(handoff.get('section') || 'profile');
        } else if (['home','proposals','amc','tasks','activity','feedback','reports','exec-reports','send','publish','gallery','finance','sales'].includes(panel)) {
          /* Sales & CRM opens whatever else the link carries; it has no use for a quotation id. */
          if (!id || panel === 'sales') {
            showPanel(panel);
          } else {
            await refreshTask;
            if (allProposals.some(p=>p.id===id)) showPanel(panel,id);
          }
        } else {
          const slug = location.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
          const PATH_PANEL_MAP = {
            home: 'home', overview: 'home',
            proposals: 'proposals', quotations: 'proposals', quotes: 'proposals',
            amc: 'amc',
            tasks: 'tasks', followups: 'tasks',
            activity: 'activity',
            feedback: 'feedback',
            reports: 'reports', analytics: 'reports',
            send: 'send',
            publish: 'publish',
            'project-gallery': 'gallery',
            finance: 'finance', billing: 'finance', invoices: 'finance',
            'reports-hub': 'exec-reports',
            sales: 'sales', growth: 'sales', pulse: 'sales'
          };
          const PATH_SETTINGS_MAP = {
            settings: 'profile', profile: 'profile',
            security: 'security',
            connections: 'connections',
            users: 'team', team: 'team',
            sessions: 'sessions'
          };
          if (Object.prototype.hasOwnProperty.call(PATH_SETTINGS_MAP, slug)) {
            const targetSection = PATH_SETTINGS_MAP[slug];
            const needsManage = targetSection === 'team' || targetSection === 'sessions';
            showSettings(needsManage && !canManage() ? 'profile' : targetSection);
          } else if (Object.prototype.hasOwnProperty.call(PATH_PANEL_MAP, slug)) {
            const targetPanel = PATH_PANEL_MAP[slug];
            if ((targetPanel === 'sales' || targetPanel === 'finance' || targetPanel === 'reports' || targetPanel === 'exec-reports') && !canAnalytics()) {
              showPanel('home');
            } else if ((targetPanel === 'send' || targetPanel === 'publish') && !canExportShare()) {
              showPanel('proposals');
            } else if (targetPanel !== 'home' || slug !== 'home') {
              showPanel(targetPanel);
            }
          }
        }
        await refreshTask;
        setTimeout(() => {
          if (!user) return;
          if (!amcLoadedOnce && !$('panel-amc')?.classList.contains('on')) {
            refreshAmcPanel(true);
          }
          if (!$('panel-finance')?.classList.contains('on') && canAnalytics()) {
            refreshFinancePanel(true);
          }
          if (!$('panel-sales')?.classList.contains('on') && canAnalytics()) {
            refreshCrmPanel(true);
          }
          if (!$('panel-gallery')?.classList.contains('on')) {
            refreshGalleryPanel({ silent: true });
          }
        }, 160);
      } else {
        showAuth();
      }
    } catch (err) {
      showAuth();
      showAuthError(err.message || 'Could not reach platform');
    }
  }

  /* ---------- Add Member dialog ---------- */
  function wireAddMember() {
    const btn = $('btnAddMember');
    const dlg = $('addMemberDialog');
    if (!btn || !dlg || btn.dataset.wired) return;
    btn.dataset.wired = '1';
    const syncFullAccessForRole = () => {
      const roleVal = String(($('amRole') || {}).value || '').toLowerCase();
      const cb = $('amFullAccess');
      if (!cb) return;
      const isPriv = roleVal === 'admin' || roleVal === 'owner';
      cb.disabled = isPriv;
      if (isPriv) cb.checked = true;
    };
    const syncDeptCustom = () => {
      const val = String(($('amDepartment') || {}).value || '');
      const customInp = $('amDepartmentCustom');
      if (!customInp) return;
      customInp.hidden = val !== '__custom__';
      if (val === '__custom__') customInp.focus();
    };
    if ($('amRole')) {
      $('amRole').addEventListener('change', syncFullAccessForRole);
    }
    if ($('amDepartment')) {
      $('amDepartment').addEventListener('change', syncDeptCustom);
    }
    btn.addEventListener('click', () => {
      if ($('amName')) $('amName').value = '';
      if ($('amEmail')) $('amEmail').value = '';
      if ($('amPassword')) $('amPassword').value = '';
      if ($('amRole')) $('amRole').value = 'sales';
      if ($('amDepartment')) $('amDepartment').value = '';
      if ($('amDepartmentCustom')) {
        $('amDepartmentCustom').value = '';
        $('amDepartmentCustom').hidden = true;
      }
      if ($('amFullAccess')) {
        $('amFullAccess').disabled = false;
        $('amFullAccess').checked = false;
      }
      if ($('amNote')) $('amNote').textContent = '';
      if (typeof dlg.showModal === 'function') dlg.showModal();
      else dlg.setAttribute('open', '');
    });
    const cancel = $('amCancel');
    if (cancel) cancel.addEventListener('click', () => { closeDialog('addMemberDialog'); });
    const save = $('amSave');
    if (save) save.addEventListener('click', async () => {
      const name = ($('amName') || {}).value || '';
      const email = ($('amEmail') || {}).value || '';
      const password = ($('amPassword') || {}).value || '';
      const role = ($('amRole') || {}).value || 'sales';
      let department = ($('amDepartment') || {}).value || '';
      if (department === '__custom__') {
        department = (($('amDepartmentCustom') || {}).value || '').trim();
        if (!department) {
          const msg = 'Enter a custom department name.';
          if ($('amNote')) $('amNote').textContent = msg;
          toast(msg, 'err');
          $('amDepartmentCustom')?.focus();
          return;
        }
      }
      const fullAccess = ($('amFullAccess') || {}).checked || false;
      if (!name.trim() || !email.trim() || !password) {
        const msg = 'All fields are required.';
        if ($('amNote')) $('amNote').textContent = msg;
        toast(msg, 'err');
        return;
      }
      save.disabled = true;
      if ($('amNote')) $('amNote').textContent = '';
      try {
        const targetRoleName = privilegedRoleLabel(role);
        const authRes = await runWithRolePassword(
          role,
          (pw) => api.register(name.trim(), email.trim().toLowerCase(), password, role, department, pw),
          'Assigning ' + targetRoleName + ' role to new member "' + name.trim() + '" requires the role authorization password.'
        );
        if (!authRes.ok) {
          const msg = authRes.locked
            ? 'Locked after 3 failed password attempts. Try again later or pick a non-privileged role.'
            : 'Password confirmation is required to assign the ' + targetRoleName + ' role.';
          if ($('amNote')) $('amNote').textContent = msg;
          toast(msg, 'err');
          return;
        }
        const result = authRes.result;
        /* Admin/Owner already get fullAccess on creation; only call setTeamAccess for other roles when checked. */
        let accessErr = null;
        if (fullAccess && result && result.member && !result.member.fullAccess) {
          try {
            await api.setTeamAccess(result.member.id, true);
          } catch (e) {
            accessErr = e;
          }
        }
        const hasFa = !accessErr && (fullAccess || !!(result && result.member && result.member.fullAccess));
        closeDialog('addMemberDialog');
        if (accessErr) {
          toast('Account created for ' + name.trim() + ', but full access failed: ' + (accessErr.message || 'try again in Team'), 'err');
        } else {
          toast('Account created for ' + name.trim() + (hasFa ? ' (full access)' : ''), 'ok');
        }
        await refreshTeamPanel();
        loadAdminStats();
      } catch (err) {
        const msg = err.message || 'Could not create account';
        if ($('amNote')) $('amNote').textContent = msg;
        toast(msg, 'err');
      } finally {
        save.disabled = false;
      }
    });
  }

  /* ---------- Reset Password dialog ---------- */
  function wireResetPassword() {
    const btn = $('miResetPassword');
    const dlg = $('resetPasswordDialog');
    if (!btn || !dlg || btn.dataset.wired) return;
    btn.dataset.wired = '1';
    btn.addEventListener('click', () => {
      const m = memberInFocus;
      if (!m) return;
      if ($('rpName')) $('rpName').textContent = m.name || 'this member';
      if ($('rpPassword')) $('rpPassword').value = '';
      if ($('rpNote')) $('rpNote').textContent = '';
      if (typeof dlg.showModal === 'function') dlg.showModal();
      else dlg.setAttribute('open', '');
    });
    const cancel = $('rpCancel');
    if (cancel) cancel.addEventListener('click', () => { closeDialog('resetPasswordDialog'); });
    const save = $('rpSave');
    if (save) save.addEventListener('click', async () => {
      const m = memberInFocus;
      if (!m) return;
      const password = ($('rpPassword') || {}).value || '';
      if (!password) {
        const msg = 'Enter a new password.';
        if ($('rpNote')) $('rpNote').textContent = msg;
        toast(msg, 'err');
        return;
      }
      save.disabled = true;
      try {
        await api.resetTeamPassword(m.id, password);
        closeDialog('resetPasswordDialog');
        toast('Password reset for ' + (m.name || 'member'), 'ok');
      } catch (err) {
        const msg = err.message || 'Could not reset password';
        if ($('rpNote')) $('rpNote').textContent = msg;
        toast(msg, 'err');
      } finally {
        save.disabled = false;
      }
    });
  }

  /* ---------- Admin Stats Widget ---------- */
  async function loadAdminStats() {
    const widget = $('adminStatsWidget');
    if (!widget || !canManage()) {
      if (widget) widget.hidden = true;
      return;
    }
    widget.hidden = false;
    try {
      const stats = await api.getAdminStats();
      if ($('statMembers')) $('statMembers').textContent = stats.members || 0;
      if ($('statProposals')) $('statProposals').textContent = stats.proposals || 0;
      if ($('statSessions')) $('statSessions').textContent = stats.activeSessions || 0;
      if ($('statActivity')) $('statActivity').textContent = stats.activityToday || 0;
      animateCards(widget);
    } catch (_) { widget.hidden = true; }
  }

  /* ---------- Activity Log ---------- */
  let activityLogReq = 0;
  let activityOffset = 0;
  let activityEntries = [];
  let activitySearchTimer = null;
  const ACTIVITY_ACTION_LABEL = {
    'auth.login': 'Signed in',
    'auth.logout': 'Signed out',
    'auth.profile_updated': 'Profile updated',
    'auth.avatar_updated': 'Profile photo updated',
    'auth.avatar_removed': 'Profile photo removed',
    'auth.theme_changed': 'Theme updated',
    'auth.mail_off_changed': 'Mail notifications updated',
    'mail.paused': 'Work mail paused',
    'mail.enabled': 'Work mail enabled',
    'mail.restored': 'Work mail restored',
    'auth.password_changed': 'Password changed',
    'member.created': 'Account created',
    'member.deleted': 'Account deleted',
    'member.role_changed': 'Role changed',
    'member.department_changed': 'Department changed',
    'member.password_reset': 'Password reset',
    'member.disabled': 'Account disabled',
    'member.enabled': 'Account enabled',
    'access.granted': 'Full access granted',
    'access.revoked': 'Full access revoked',
    'ars.saved': 'Access policy saved',
    'ars.rules_saved': 'Access policy saved',
    'ars.department_updated': 'Department access saved',
    'ars.individual_updated': 'Member access override',
    'ars.control_added': 'Custom control added',
    'ars.control_removed': 'Custom control removed',
    'ars.dept_added': 'Custom department added',
    'ars.dept_removed': 'Custom department removed',
    'ars.role_added': 'Custom role added',
    'ars.role_removed': 'Custom role removed',
    'access_request.created': 'Access requested',
    'access_request.approved': 'Access approved',
    'access_request.denied': 'Access denied',
    'access_request.mail_restored': 'Work mail restored',
    'session.force_logout': 'Force logout',
    'session.self_logout': 'Signed out device',
    'session.self_revoked': 'Signed out device',
    'session.revoke_others': 'Signed out other devices',
    'sessions.self_revoked_others': 'Signed out other devices',
    'team.bulk_role': 'Bulk role change',
    'team.bulk_access': 'Bulk access change',
    'team.bulk_enable': 'Bulk enable accounts',
    'team.bulk_disable': 'Bulk disable accounts',
    'team.bulk_delete': 'Bulk delete',
    'role.auth_password_changed': 'Role password changed',
    'role.auth_failed': 'Role unlock failed',
    'role.auth_locked': 'Role unlock locked',
    'amc.created': 'AMC site added',
    'amc.updated': 'AMC site updated',
    'amc.visit_logged': 'AMC visit logged',
    'amc.deleted': 'AMC site deleted',
    'amc.task_assigned': 'AMC visit assigned',
    'amc.task_deleted': 'AMC visit deleted',
    'amc.work_visit': 'AMC visit work logged',
    'amc.work_cleaning': 'AMC cleaning logged',
    'amc.excel_imported': 'AMC Excel imported',
    'amc.excel_synced': 'AMC Sheet synced',
    'proposal.created': 'Quotation created',
    'proposal.updated': 'Quotation updated',
    'proposal.status_changed': 'Quotation status updated',
    'proposal.duplicated': 'Quotation duplicated',
    'proposal.deleted': 'Quotation deleted',
    'proposal.published': 'Quotation published',
    'proposal.drive_synced': 'Quotation PDF saved to Drive',
    'proposals.drive_config': 'Proposal Drive settings saved',
    'reports.drive_config': 'Reports Drive settings saved',
    'reports.drive_saved': 'Report PDF saved to Drive',
    'link.created': 'Customer link created',
    'link.revoked': 'Customer link revoked',
    'send.prepared': 'Share message prepared',
    'send.updated': 'Share status updated',
    'gallery.uploaded': 'Gallery photo uploaded',
    'gallery.deleted': 'Gallery photo deleted',
    'task.created': 'Follow-up created',
    'task.updated': 'Follow-up updated',
    'task.deleted': 'Follow-up deleted',
    'task.restored': 'Follow-up restored',
    'task.settings': 'Task settings updated',
    'crm.lead_created': 'CRM enquiry added',
    'ars.role_updated': 'Custom role updated'
  };
  const ACTIVITY_TARGET_LABEL = {
    allProposals: 'All Quotations View',
    quotationsWrite: 'Edit Quotations',
    exportShare: 'Share & PDF Export',
    amcSitesWrite: 'Manage AMC Sites',
    amcTasksAssign: 'Assign AMC Visits',
    amcWorkRecord: 'Field Work Logs',
    galleryWrite: 'Upload Project Gallery',
    analytics: 'Analytics & Sales CRM',
    teamAccess: 'Team Delegate',
    login: 'Portal Access'
  };

  function activityDetailText(e) {
    const raw = String((e && e.detail) || '').trim();
    if (!raw) return '';
    if (e.action === 'proposal.drive_synced') {
      const k = raw.toLowerCase();
      if (k === 'created' || k === 'new' || k === 'uploaded') return 'New PDF saved to Google Drive';
      if (k === 'updated' || k === 'replaced' || k === 'overwritten') return 'Existing PDF updated in Google Drive';
      if (k === 'unchanged' || k === 'skipped') return 'PDF already up to date in Google Drive';
      if (k === 'synced') return 'PDF synced to Google Drive';
      return raw;
    }
    if (e.action === 'proposal.status_changed' && raw.includes('->')) {
      const parts = raw.split('->').map((s) => s.trim());
      if (parts.length === 2) return 'Status: ' + (STATUS_LABEL[parts[0]] || parts[0]) + ' to ' + (STATUS_LABEL[parts[1]] || parts[1]);
    }
    if (e.action === 'proposal.created' && raw) return 'Reference ' + raw;
    return raw;
  }

  function wireActivityFilters() {
    if (wireActivityFilters._wired) return;
    wireActivityFilters._wired = true;
    const searchEl = $('activitySearch');
    const entityEl = $('activityEntityFilter');
    const clearEl = $('btnActivityClear');
    const syncClear = () => {
      if (!clearEl) return;
      clearEl.hidden = !((searchEl && searchEl.value.trim()) || (entityEl && entityEl.value && entityEl.value !== 'all'));
    };
    searchEl?.addEventListener('input', () => {
      syncClear();
      clearTimeout(activitySearchTimer);
      activitySearchTimer = setTimeout(() => loadActivityLog(false), 260);
    });
    entityEl?.addEventListener('change', () => {
      syncClear();
      loadActivityLog(false);
    });
    clearEl?.addEventListener('click', () => {
      if (searchEl) searchEl.value = '';
      if (entityEl) entityEl.value = 'all';
      syncClear();
      loadActivityLog(false);
    });
    $('btnActivityLoadMore')?.addEventListener('click', () => loadActivityLog(true));
    const pruneBtn = $('btnActivityPrune');
    if (pruneBtn) {
      pruneBtn.addEventListener('click', async () => {
        if (!window.confirm('Delete older activity log entries? Only the latest 50 entries will be kept. This cannot be undone.')) return;
        pruneBtn.disabled = true;
        try {
          const res = await api.pruneActivity(50);
          if (!res || res.ok === false) throw new Error((res && res.error) || 'Could not delete older entries.');
          const deleted = Number(res.deleted) || 0;
          toast(deleted ? ('Deleted ' + deleted + ' older ' + (deleted === 1 ? 'entry' : 'entries') + '. Latest 50 kept.') : 'No older activity entries to delete.', 'ok');
          pruneBtn.disabled = false;
          loadActivityLog(false);
        } catch (err) {
          pruneBtn.disabled = false;
          toast((err && err.message) || 'Could not delete older entries.', 'err');
        }
      });
    }
  }

  async function loadActivityLog(append) {
    const body = $('activityLogBody');
    if (!body || !canManage()) return;
    wireActivityFilters();
    const isAppend = append === true;
    if (!isAppend) {
      activityOffset = 0;
      activityEntries = [];
      body.innerHTML = '<tr><td colspan="6" class="empty">Loading activity…</td></tr>';
    }
    const reqId = ++activityLogReq;
    const q = (($('activitySearch') && $('activitySearch').value) || '').trim();
    const entity = ($('activityEntityFilter') && $('activityEntityFilter').value) || 'all';
    const moreWrap = $('activityLoadMoreWrap');
    const moreBtn = $('btnActivityLoadMore');
    if (moreBtn) moreBtn.disabled = true;
    try {
      const r = await api.getActivity({ limit: 50, q, entity, offset: activityOffset });
      if (reqId !== activityLogReq) return;
      const pageEntries = (r && r.entries) || [];
      if (r && r.error && !pageEntries.length && !activityEntries.length) {
        if ($('activityPill')) $('activityPill').textContent = 'Unavailable';
        body.innerHTML = '<tr><td colspan="6" class="empty">' + escapeHtml(r.error) + ' <button type="button" class="text-link" data-activity-log-retry>Retry</button></td></tr>';
        body.querySelectorAll('[data-activity-log-retry]').forEach((b) => b.addEventListener('click', () => loadActivityLog(false)));
        if (moreWrap) moreWrap.hidden = true;
        return;
      }
      activityEntries = isAppend ? activityEntries.concat(pageEntries) : pageEntries;
      activityOffset = activityEntries.length;
      if ($('activityPill')) {
        const tot = typeof (r && r.total) === 'number' ? r.total : activityEntries.length;
        $('activityPill').textContent = activityEntries.length + (tot > activityEntries.length ? ' of ' + tot : '') + (activityEntries.length === 1 ? ' entry' : ' entries');
      }
      if (moreWrap) moreWrap.hidden = !(r && r.hasMore);
      if (moreBtn) moreBtn.disabled = false;
      if (!activityEntries.length) {
        body.innerHTML = '<tr><td colspan="6" class="empty">' + (q || entity !== 'all' ? 'No matching activity entries.' : 'No activity recorded yet.') + '</td></tr>';
        return;
      }
      body.innerHTML = activityEntries.map((e) => {
        const t = e.createdAt ? new Date(e.createdAt) : null;
        const time = (t && !Number.isNaN(t.getTime()))
          ? t.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
          : '—';
        const action = ACTIVITY_ACTION_LABEL[e.action] || e.action || '—';
        const target = ACTIVITY_TARGET_LABEL[e.targetName] || e.targetName || '—';
        return '<tr>' +
          '<td class="muted micro nowrap">' + escapeHtml(time) + '</td>' +
          '<td><strong>' + escapeHtml(e.actorName || '—') + '</strong><br><span class="muted micro">' + escapeHtml(e.actorEmail || '') + '</span></td>' +
          '<td>' + escapeHtml(action) + '</td>' +
          '<td>' + escapeHtml(target) + '</td>' +
          '<td class="muted micro">' + escapeHtml(activityDetailText(e)) + '</td>' +
          '<td class="muted micro">' + escapeHtml(e.ip || '') + '</td>' +
        '</tr>';
      }).join('');
    } catch (err) {
      if (reqId !== activityLogReq) return;
      if ($('activityPill')) $('activityPill').textContent = 'Unavailable';
      if (moreBtn) moreBtn.disabled = false;
      if (!isAppend) {
        body.innerHTML = '<tr><td colspan="6" class="empty">Could not load activity log. <button type="button" class="text-link" data-activity-log-retry>Retry</button></td></tr>';
        body.querySelectorAll('[data-activity-log-retry]').forEach((b) => b.addEventListener('click', () => loadActivityLog(false)));
      }
    }
  }

  /* ---------- Session Management ---------- */
  let sessionsLoadReq = 0;
  function fmtSessionTime(iso) {
    const d = parseStamp(iso);
    if (!d) return '—';
    const datePart = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    const timePart = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
    return datePart + ', ' + timePart;
  }
  let lastAdminSessions = [];
  async function loadSessions() {
    const body = $('sessionsBody');
    if (!body || !canManage()) return;
    const reqId = ++sessionsLoadReq;
    body.innerHTML = '<tr><td colspan="5" class="empty">Loading sessions…</td></tr>';
    try {
      const r = await api.listSessions();
      if (reqId !== sessionsLoadReq) return;
      if (r && r.error) throw new Error(r.error);
      const sessions = (r && r.sessions) || [];
      lastAdminSessions = sessions;

      if ($('sessionsPill')) $('sessionsPill').textContent = sessions.length + ' active';
      if (!sessions.length) {
        body.innerHTML = '<tr><td colspan="5" class="empty">No active sessions.</td></tr>';
        return;
      }
      body.innerHTML = sessions.map((s) => {
        const expStr = fmtSessionTime(s.expiresAt);
        const creStr = fmtSessionTime(s.lastSeen || s.createdAt);
        const tokPrefix = s.tokenPrefix || String(s.token || '').replace(/[….\s]+$/g, '');
        const metaLine = [s.device, s.ip].filter(Boolean).join(' · ');
        const actionCell = s.isCurrent
          ? '<span class="badge">This session</span>'
          : '<div class="session-actions"><button type="button" class="btn btn-sm btn-danger session-logout" data-token="' + escapeHtml(tokPrefix) + '">Force Logout</button>' +
            '<button type="button" class="btn btn-sm btn-danger session-logout-user" data-user="' + escapeHtml(s.userId) + '">Logout user</button></div>';
        return '<tr>' +
          '<td><strong>' + escapeHtml(s.userName || '—') + '</strong><br><span class="muted micro">' + escapeHtml(s.userEmail || '') + '</span>' + (metaLine ? '<br><span class="muted micro">' + escapeHtml(metaLine) + '</span>' : '') + '</td>' +
          '<td><span class="badge badge-power">' + escapeHtml(roleLabel({ role: s.userRole || 'sales', roleCustom: s.userRoleCustom || null })) + '</span></td>' +
          '<td class="muted micro">' + escapeHtml(creStr) + '</td>' +
          '<td class="muted micro">' + escapeHtml(expStr) + '</td>' +
          '<td>' + actionCell + '</td>' +
        '</tr>';
      }).join('');
      /* Wire logout buttons. */
      body.querySelectorAll('.session-logout').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            const out = await api.forceLogout(btn.getAttribute('data-token'));
            toast('Session terminated', 'ok');
            if (out && out.self) {
              location.reload();
              return;
            }
            await loadSessions();
            loadAdminStats();
          } catch (err) {
            btn.disabled = false;
            toast(err.message || 'Could not terminate session', 'err');
          }
        });
      });
      /* Wire per-user logout buttons. */
      body.querySelectorAll('.session-logout-user').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const uid = btn.getAttribute('data-user');
          btn.disabled = true;
          try {
            const rows = lastAdminSessions.filter((x) => x.userId === uid && !x.isCurrent);
            for (const row of rows) {
              const tp = row.tokenPrefix || String(row.token || '').replace(/[….\s]+$/g, '');
              if (tp) await api.forceLogout(tp);
            }
            toast('User sessions terminated', 'ok');
            await loadSessions();
            loadAdminStats();
          } catch (err) {
            btn.disabled = false;
            toast(err.message || 'Could not terminate user sessions', 'err');
          }
        });
      });
    } catch (err) {
      if (reqId !== sessionsLoadReq) return;
      if ($('sessionsPill')) $('sessionsPill').textContent = 'Unavailable';
      body.innerHTML = '<tr><td colspan="5" class="empty">' + escapeHtml((err && err.message) || 'Could not load sessions.') + ' <button type="button" class="text-link" data-sessions-retry>Retry</button></td></tr>';
      body.querySelectorAll('[data-sessions-retry]').forEach((b) => b.addEventListener('click', loadSessions));
    }
  }

  function pickBulkRole(count) {
    const dlg = $('bulkRoleDialog');
    if (!dlg) {
      const r = prompt('Enter role for ' + count + ' members (owner/manager/editor/viewer):', 'editor');
      return Promise.resolve(r ? r.trim().toLowerCase().replace(/\s+/g, '_') : null);
    }
    return new Promise((resolve) => {
      if ($('brCount')) $('brCount').textContent = String(count);
      if ($('bulkRoleSelect')) $('bulkRoleSelect').value = 'sales';
      let done = false;
      const finish = (val) => {
        if (done) return;
        done = true;
        closeDialog('bulkRoleDialog');
        dlg.removeEventListener('cancel', onCancel);
        if ($('brCancel')) $('brCancel').removeEventListener('click', onCancel);
        if ($('brApply')) $('brApply').removeEventListener('click', onApply);
        resolve(val);
      };
      const onCancel = (e) => { if (e && e.preventDefault) e.preventDefault(); finish(null); };
      const onApply = () => {
        const val = ($('bulkRoleSelect') && $('bulkRoleSelect').value) || 'sales';
        finish(val);
      };
      dlg.addEventListener('cancel', onCancel);
      if ($('brCancel')) $('brCancel').addEventListener('click', onCancel);
      if ($('brApply')) $('brApply').addEventListener('click', onApply);
      if (typeof dlg.showModal === 'function') dlg.showModal();
      else dlg.setAttribute('open', '');
    });
  }

  function pickBulkAccess(count) {
    const dlg = $('bulkAccessDialog');
    if (!dlg) {
      const ok = confirm('Grant Full Proposal View to ' + count + ' member(s)?');
      return Promise.resolve(ok);
    }
    return new Promise((resolve) => {
      if ($('baCount')) $('baCount').textContent = String(count);
      if ($('bulkAccessSelect')) $('bulkAccessSelect').value = 'grant';
      let done = false;
      const finish = (val) => {
        if (done) return;
        done = true;
        closeDialog('bulkAccessDialog');
        dlg.removeEventListener('cancel', onCancel);
        if ($('baCancel')) $('baCancel').removeEventListener('click', onCancel);
        if ($('baApply')) $('baApply').removeEventListener('click', onApply);
        resolve(val);
      };
      const onCancel = (e) => { if (e && e.preventDefault) e.preventDefault(); finish(null); };
      const onApply = () => {
        const val = ($('bulkAccessSelect') && $('bulkAccessSelect').value) || 'grant';
        finish(val === 'grant');
      };
      dlg.addEventListener('cancel', onCancel);
      if ($('baCancel')) $('baCancel').addEventListener('click', onCancel);
      if ($('baApply')) $('baApply').addEventListener('click', onApply);
      if (typeof dlg.showModal === 'function') dlg.showModal();
      else dlg.setAttribute('open', '');
    });
  }

  /* ---------- Bulk Actions in Team Panel ---------- */
  function wireBulkActions() {
    const bar = $('bulkActionBar');
    if (!bar || bar.dataset.wired) return;
    bar.dataset.wired = '1';
    /* Checkbox change tracking (toolbar Select all + table header Select all + row checkboxes). */
    document.addEventListener('change', (e) => {
      if (e.target.classList && e.target.classList.contains('team-bulk-check')) {
        updateBulkBar();
      }
      if (e.target.id === 'teamBulkSelectAll' || e.target.id === 'teamHeadSelectAll') {
        const checked = e.target.checked;
        document.querySelectorAll('.team-bulk-check').forEach((cb) => { cb.checked = checked; });
        updateBulkBar();
      }
    });
    /* Bulk action buttons. */
    bar.querySelectorAll('[data-bulk-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const action = btn.getAttribute('data-bulk-action');
        const ids = getSelectedTeamIds();
        if (!ids.length) { toast('Select at least one member', 'err'); return; }
        let opts = {};
        if (action === 'role') {
          const role = await pickBulkRole(ids.length);
          if (!role) return;
          opts.role = role;
        } else if (action === 'access') {
          const fullAccess = await pickBulkAccess(ids.length);
          if (fullAccess === null) return;
          opts.fullAccess = fullAccess;
        } else if (action === 'disable') {
          const ok = await confirmDialog({
            title: 'Disable ' + ids.length + ' selected account(s)?',
            body: 'They will be signed out immediately and blocked from signing in until re-enabled.',
            confirm: 'Disable'
          });
          if (!ok) return;
        } else if (action === 'delete') {
          if (!confirm('DELETE ' + ids.length + ' members? This is irreversible.')) return;
        }
        btn.disabled = true;
        try {
          let out;
          if (action === 'role') {
            const targetRoleName = privilegedRoleLabel(opts.role);
            const authRes = await runWithRolePassword(
              opts.role,
              (pw) => api.bulkTeamAction(ids, action, pw ? { ...opts, confirmPassword: pw } : opts),
              'Assigning ' + targetRoleName + ' role to ' + ids.length + ' member(s) requires the role authorization password.'
            );
            if (!authRes.ok) {
              btn.disabled = false;
              updateBulkBar();
              return;
            }
            out = authRes.result;
          } else {
            out = await api.bulkTeamAction(ids, action, opts);
          }
          const ok = (out.results || []).filter((r) => r.ok).length;
          const fail = (out.results || []).filter((r) => r.error).length;
          toast(ok + ' updated' + (fail ? ', ' + fail + ' failed' : ''), (ok > 0 && fail === 0) ? 'ok' : (ok === 0 ? 'err' : 'info'));
          await refreshTeamPanel();
          loadAdminStats();
        } catch (err) {
          toast(err.message || 'Bulk action failed', 'err');
        } finally {
          btn.disabled = false;
          updateBulkBar();
        }
      });
    });
  }
  function getSelectedTeamIds() {
    return Array.from(document.querySelectorAll('.team-bulk-check:checked')).map((cb) => cb.getAttribute('data-bulk-id'));
  }
  function updateBulkBar() {
    const allChecks = Array.from(document.querySelectorAll('.team-bulk-check'));
    const ids = allChecks.filter((cb) => cb.checked).map((cb) => cb.getAttribute('data-bulk-id'));
    const allSelected = allChecks.length > 0 && ids.length === allChecks.length;
    const someSelected = ids.length > 0 && ids.length < allChecks.length;
    ['teamBulkSelectAll', 'teamHeadSelectAll'].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.checked = allSelected;
      el.indeterminate = someSelected;
    });
    const bar = $('bulkActionBar');
    if (!bar) return;
    const count = $('bulkCount');
    if (count) count.textContent = ids.length + ' selected';
    bar.querySelectorAll('[data-bulk-action]').forEach((btn) => { btn.disabled = !ids.length; });
  }

  function hasCustomGate(gateName) {
    if (!user || isOwnerOrAdmin()) return true;
    if (user.arsGates && user.arsGates[gateName] !== undefined) return Boolean(user.arsGates[gateName]);
    return true;
  }

  function applyCustomControlGates() {
    const panelMap = [
      ['panel:proposals', '[data-panel="proposals"]'],
      ['panel:amc', '[data-panel="amc"]'],
      ['panel:sales', '[data-panel="sales"]'],
      ['panel:reports', '[data-panel="reports"], [data-panel="exec-reports"]'],
      ['panel:gallery', '[data-panel="gallery"]'],
      ['panel:finance', '[data-panel="finance"]']
    ];
    panelMap.forEach(([gate, selector]) => {
      const allowed = hasCustomGate(gate);
      document.querySelectorAll(selector).forEach((el) => { el.hidden = !allowed; });
    });
    if (!hasCustomGate('action:amcExcelSync') && $('amcSyncSplit')) {
      $('amcSyncSplit').hidden = true;
    }
    window.QSDash = Object.assign(window.QSDash || {}, {
      hasPerm: (key) => Boolean(user && (isOwnerOrAdmin() || (user.permissions && user.permissions[key]))),
      hasGate: hasCustomGate,
      openCrmLead360: async (leadId) => {
        showPanel('sales');
        await refreshCrmPanel();
        if (leadId) renderCrm360Modal(leadId);
      },
      /* Home "+ New enquiry": open Sales & CRM on the enquiries list and pop the blank enquiry form. */
      openCrmNewEnquiry: async () => {
        showPanel('sales');
        crmState.tab = 'leads';
        await refreshCrmPanel();
        openCrmLeadModal(null);
      }
    });
  }

  /* ---------- Panel navigation for Team, Activity & Sessions (Admin/Owner only) ---------- */
  function wireAdminPanels() {
    applyCustomControlGates();
    const manage = canManage();
    if ($('navAdminCaption')) $('navAdminCaption').hidden = !manage;
    if ($('navUsers')) $('navUsers').hidden = !manage;
    if ($('navActivity')) $('navActivity').hidden = !manage;
    if ($('navSessions')) $('navSessions').hidden = !manage;
    if ($('settingsBtnTeam')) $('settingsBtnTeam').hidden = !manage;
    if ($('settingsBtnActivity')) $('settingsBtnActivity').hidden = !manage;
    if ($('settingsBtnSessions')) $('settingsBtnSessions').hidden = !manage;
    if ($('teamTabArs')) $('teamTabArs').hidden = !manage;
    if ($('teamTabRequests')) $('teamTabRequests').hidden = !manage;
    if (!manage) {
      if ($('teamCard')) $('teamCard').hidden = true;
      if ($('activityCard')) $('activityCard').hidden = true;
      if ($('sessionsCard')) $('sessionsCard').hidden = true;
      if ($('adminStatsWidget')) $('adminStatsWidget').hidden = true;
      return;
    }
    const onTeamSection = Boolean(
      $('panel-settings')?.classList.contains('on') &&
      $('panel-settings')?.getAttribute('data-mode') === 'admin' &&
      document.querySelector('[data-settings="team"].selected')
    );
    if ($('teamCard')) $('teamCard').hidden = !onTeamSection;
    loadAdminStats();
    refreshRequestsBadge();
  }

  async function refreshRequestsBadge() {
    if (!canManage() || !api.listAccessRequests) return;
    try {
      const r = await api.listAccessRequests();
      const pending = ((r && r.requests) || []).filter((x) => x.status === 'pending').length;
      const badgeEl = $('teamRequestsBadge');
      if (badgeEl) {
        badgeEl.textContent = String(pending);
        badgeEl.hidden = pending === 0;
      }
    } catch (_) {}
  }

  /* ---------- AMC & Field Maintenance Module ---------- */
  let amcContracts = [];
  let amcTasks = [];
  let amcWorkEntries = [];
  let amcAuditLogs = [];
  let amcEngineers = [];
  let amcSummary = { totalSites: 0, total: 0, active: 0, activeAmc: 0, noAmc: 0, needsVerification: 0, missingDetails: 0, serviceDueThisMonth: 0, overdueVisits: 0, openTasks: 0, inProgressTasks: 0, holdTasks: 0, doneTasks: 0, expiringSoon: 0 };
  let amcExcelSync = { configured: false, status: 'unconfigured', remoteChanged: false, dashboardChanged: false };
  /* Field photos -> Google Drive ("KTM Field Photos"), as reported by GET /api/amc. */
  let amcDrivePhotos = null;
  let editingAmcId = null;
  let editingAmcTaskId = null;
  let workingTaskId = null;
  let workingSiteId = null;
  let workingMode = 'complete';
  let workingPhotos = [];
  let currentReportPayload = null;
  let amcActiveTab = 'sites';
  let amcTabInitialized = false;
  let amcLoadReq = 0;
  let amcSyncInFlight = false;
  let amcSelectedSyncMode = 'two_way';
  let amcExcelCheckInFlight = false;
  let amcWorkbookReturnPending = false;
  let amcLastRemoteCheckAt = 0;
  let amcPostMutationTimer = null;
  let amcPostMutationAttempt = 0;
  let amcNextManual = false;

  const AMC_STATUS_LABELS = {
    active: 'Active',
    pending_renewal: 'Pending renewal',
    paused: 'Paused / No AMC',
    expired: 'Expired',
    completed: 'Completed'
  };

  function amcAddDaysIso(baseIso, days) {
    const t = baseIso ? Date.parse(baseIso + 'T00:00:00Z') : Date.now();
    const d = new Date((Number.isFinite(t) ? t : Date.now()) + (Number(days) || 0) * 864e5);
    return d.toISOString().slice(0, 10);
  }

  function amcSuggestNextDate(workDate, visitFreq) {
    const f = String(visitFreq || '').toLowerCase();
    const d = f.includes('month') ? 30 : f.includes('quarter') ? 90 : f.includes('half') ? 180 : f.includes('year') ? 365 : 90;
    return amcAddDaysIso(workDate || new Date().toISOString().slice(0, 10), d);
  }

  function amcSiteIsOnlyVisit(site) {
    return /only\s*visit|no\s*clean/i.test(String(site && site.serviceScope || ''));
  }

  function amcTriggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || 'ktm-amc-export';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 1000);
  }

  function amcBase64FromBuffer(buf) {
    const bytes = new Uint8Array(buf);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function compressSitePhoto(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read photo file'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Unsupported image format'));
        img.onload = () => {
          const maxDim = 1280;
          let w = img.naturalWidth || img.width || 800;
          let h = img.naturalHeight || img.height || 600;
          if (w > maxDim || h > maxDim) {
            if (w >= h) { h = Math.round(h * (maxDim / w)); w = maxDim; }
            else { w = Math.round(w * (maxDim / h)); h = maxDim; }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.76);
          resolve({
            id: 'ph_' + Math.random().toString(36).slice(2, 9),
            name: (file.name || 'site-photo.jpg').slice(0, 80),
            label: 'Site',
            caption: '',
            dataUrl
          });
        };
        img.src = String(reader.result || '');
      };
      reader.readAsDataURL(file);
    });
  }

  function switchAmcTab(tabName) {
    const valid = ['sites', 'tasks', 'overview', 'reports'];
    amcActiveTab = valid.includes(tabName) ? tabName : 'sites';
    document.querySelectorAll('#amcSubtabs [data-amc-tab]').forEach((b) => {
      const on = b.getAttribute('data-amc-tab') === amcActiveTab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    document.querySelectorAll('#panel-amc .amc-tab-pane').forEach((pane) => {
      const on = pane.getAttribute('data-amc-pane') === amcActiveTab;
      pane.hidden = !on;
      pane.classList.toggle('active', on);
    });
    if ($('amcWorkspaceToolbar')) $('amcWorkspaceToolbar').hidden = amcActiveTab !== 'sites' && amcActiveTab !== 'tasks';
    if ($('amcSitesToolbarFilters')) $('amcSitesToolbarFilters').hidden = amcActiveTab !== 'sites';
    if ($('amcTasksToolbarFilters')) $('amcTasksToolbarFilters').hidden = amcActiveTab !== 'tasks';
    if ($('amcSyncDropdown') && !$('amcSyncDropdown').hidden) {
      $('amcSyncDropdown').hidden = true;
      if ($('btnAmcSyncMenuToggle')) $('btnAmcSyncMenuToggle').setAttribute('aria-expanded', 'false');
    }
  }

  function amcTodayIso() {
    return new Date().toISOString().slice(0, 10);
  }

  function amcTaskEffectiveDue(t) {
    return String((t && (t.dueDate || t.scheduledDate || t.plannedDate)) || '').trim().slice(0, 10);
  }

  function amcTaskIsOverdue(t, todayIso) {
    if (!t || t.status === 'Done') return false;
    const due = amcTaskEffectiveDue(t);
    return Boolean(due && due < (todayIso || amcTodayIso()));
  }

  function amcSiteNextIsOverdue(c, todayIso) {
    if (!c) return false;
    const lbl = c.amcStatus || '';
    if (!(c.status === 'active' || c.status === 'pending_renewal' || lbl === 'Active' || lbl === 'Needs verification')) return false;
    const raw = String(c.nextServiceAt || '').trim();
    if (!raw) return false;
    const iso = raw.slice(0, 10);
    const refIso = todayIso || amcTodayIso();
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso < refIso;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) && ms < Date.parse(refIso + 'T00:00:00Z');
  }

  function amcDaysOverdue(dateVal, todayIso) {
    const iso = String(dateVal || '').trim().slice(0, 10);
    const refIso = todayIso || amcTodayIso();
    const dueMs = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? Date.parse(iso + 'T00:00:00Z') : Date.parse(String(dateVal || ''));
    const refMs = Date.parse(refIso + 'T00:00:00Z');
    if (!Number.isFinite(dueMs) || !Number.isFinite(refMs) || dueMs >= refMs) return 0;
    return Math.max(1, Math.round((refMs - dueMs) / 86400000));
  }

  function amcSiteMissingFieldsList(c) {
    if (!c) return [];
    if (Array.isArray(c.missingFields)) return c.missingFields;
    const missing = [];
    const lbl = c.amcStatus || amcLabelFromLifecycle(c.status);
    if (lbl === 'Needs verification') missing.push('Verify AMC');
    if (!String(c.customerName || '').trim()) missing.push('Customer');
    if (!String(c.phone || '').trim()) missing.push('Phone');
    if (!String(c.capacityKw || '').trim()) missing.push('Capacity');
    if (c.serviceScope === 'Not confirmed') missing.push('Scope');
    if (c.visitFreq === 'Not set') missing.push('Visit freq');
    return missing;
  }

  function amcSiteHasMissingDetails(c) {
    if (!c) return false;
    if (typeof c.missingDetails === 'boolean') return c.missingDetails;
    return amcSiteMissingFieldsList(c).length > 0;
  }

  function amcSiteIsActiveOrVerify(c) {
    if (!c) return false;
    const lbl = c.amcStatus || amcLabelFromLifecycle(c.status);
    return lbl === 'Active' || lbl === 'Needs verification' || c.status === 'active' || c.status === 'pending_renewal';
  }

  function amcOpenTasksForSite(site) {
    if (!site) return [];
    const codeKey = String(site.siteCode || '').trim().toUpperCase();
    return amcTasks.filter((t) => {
      if (!t || t.status === 'Done') return false;
      if (site.id && t.siteId === site.id) return true;
      return Boolean(codeKey && String(t.siteCode || '').trim().toUpperCase() === codeKey);
    });
  }

  function amcSiteDueThisMonth(c, todayIso) {
    if (!amcSiteIsActiveOrVerify(c)) return false;
    const raw = String(c.nextServiceAt || '').trim();
    if (!raw) return false;
    const refIso = todayIso || amcTodayIso();
    const ym = refIso.slice(0, 7);
    const iso = raw.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso.slice(0, 7) === ym;
    const ms = Date.parse(raw);
    if (!Number.isFinite(ms)) return false;
    return new Date(ms).toISOString().slice(0, 7) === ym;
  }

  function amcOverdueTasksForSite(site, todayIso) {
    if (!site) return [];
    const refIso = todayIso || amcTodayIso();
    const codeKey = String(site.siteCode || '').trim().toUpperCase();
    return amcTasks.filter((t) => {
      if (!amcTaskIsOverdue(t, refIso)) return false;
      if (site.id && t.siteId === site.id) return true;
      return Boolean(codeKey && String(t.siteCode || '').trim().toUpperCase() === codeKey);
    });
  }

  function syncAmcKpiActiveState() {
    const amcVal = ($('amcFilterAmc') && $('amcFilterAmc').value) || 'all';
    const siteStatusVal = ($('amcFilterStatus') && $('amcFilterStatus').value) || 'all';
    const taskStatusVal = ($('amcTaskFilterStatus') && $('amcTaskFilterStatus').value) || 'all';
    $('amcStatCardActive')?.classList.toggle('is-active-filter',
      amcActiveTab === 'sites' && ((amcVal === 'Active' && siteStatusVal === 'all') || (siteStatusVal === 'active' && amcVal === 'all')));
    $('amcStatCardDue')?.classList.toggle('is-active-filter',
      amcActiveTab === 'tasks' && taskStatusVal === 'open');
    $('amcStatCardOverdue')?.classList.toggle('is-active-filter',
      (amcActiveTab === 'tasks' && taskStatusVal === 'overdue') || (amcActiveTab === 'sites' && siteStatusVal === 'overdue'));
    $('amcStatCardMissing')?.classList.toggle('is-active-filter',
      amcActiveTab === 'sites' && (
        amcVal === 'Needs verification' ||
        amcVal === 'missing' ||
        amcVal === 'missing_active' ||
        siteStatusVal === 'pending_renewal' ||
        siteStatusVal === 'expiring'
      ));
  }

  function openAmcOverdueView(siteCodeFilter) {
    amcTabInitialized = true;
    if ($('amcTaskSearch')) $('amcTaskSearch').value = siteCodeFilter || '';
    if ($('amcTaskFilterType')) $('amcTaskFilterType').value = 'all';
    if ($('amcTaskFilterStatus')) $('amcTaskFilterStatus').value = 'overdue';
    if ($('amcTaskOnlyMine') && (canAmcSitesWrite() || canAmcTasksAssign() || isOwnerOrAdmin())) {
      $('amcTaskOnlyMine').checked = false;
    }
    switchAmcTab('tasks');
    renderAmcTasks();
    syncAmcKpiActiveState();
  }

  function openAmcVerifyView(preferredFilter) {
    amcTabInitialized = true;
    if ($('amcSearch')) $('amcSearch').value = '';
    if ($('amcFilterSubsidy')) $('amcFilterSubsidy').value = 'all';
    if ($('amcFilterStatus')) $('amcFilterStatus').value = 'all';
    const verifyCount = Number(amcSummary.needsVerification || 0) ||
      amcContracts.filter((c) => (c.amcStatus || amcLabelFromLifecycle(c.status)) === 'Needs verification').length;
    const expiringCount = Number(amcSummary.expiringSoon || 0);
    const activeMissingCount = Number(amcSummary.missingActiveDetails || 0) ||
      amcContracts.filter((c) => amcSiteIsActiveOrVerify(c) && amcSiteHasMissingDetails(c)).length;
    if (preferredFilter === 'expiring') {
      if ($('amcFilterAmc')) $('amcFilterAmc').value = 'all';
      if ($('amcFilterStatus')) $('amcFilterStatus').value = 'expiring';
    } else if (preferredFilter) {
      if ($('amcFilterAmc')) $('amcFilterAmc').value = preferredFilter;
    } else if (verifyCount > 0) {
      if ($('amcFilterAmc')) $('amcFilterAmc').value = 'Needs verification';
    } else if (expiringCount > 0) {
      if ($('amcFilterAmc')) $('amcFilterAmc').value = 'all';
      if ($('amcFilterStatus')) $('amcFilterStatus').value = 'expiring';
    } else if (activeMissingCount > 0) {
      if ($('amcFilterAmc')) $('amcFilterAmc').value = 'missing_active';
    } else {
      if ($('amcFilterAmc')) $('amcFilterAmc').value = 'missing';
    }
    switchAmcTab('sites');
    renderAmcTable();
    syncAmcKpiActiveState();
  }

  function updateAmcNavBadge(summary) {
    const badgeEl = $('amcNavBadge');
    if (!badgeEl) return;
    const openTasksCount = summary && summary.openTasks != null
      ? Number(summary.openTasks)
      : (Number(summary && summary.tasksScheduled || 0) + Number(summary && summary.tasksInProgress || 0) + Number(summary && summary.tasksHold || 0));
    const attention = Number(summary && (summary.overdueVisits || openTasksCount || summary.serviceDueThisMonth)) || 0;
    if (attention > 0) {
      badgeEl.hidden = false;
      badgeEl.textContent = String(attention > 99 ? '99+' : attention);
      badgeEl.title = (summary.overdueVisits ? summary.overdueVisits + ' overdue visit(s)' : (openTasksCount || summary.serviceDueThisMonth) + ' open visit(s)');
    } else {
      badgeEl.hidden = true;
      badgeEl.textContent = '0';
    }
  }

  function renderAmcSummary(summary) {
    const s = summary || amcSummary || {};
    const totalSites = Number(s.totalSites != null ? s.totalSites : (s.total || amcContracts.length || 0));
    const activeCount = Number(s.activeAmc != null ? s.activeAmc : (s.active || 0));
    if ($('amcStatActive')) $('amcStatActive').textContent = String(activeCount);
    if ($('amcStatActiveSub')) $('amcStatActiveSub').textContent = 'Of ' + String(totalSites) + ' master sites';
    if ($('amcStatActivePill')) {
      const pct = totalSites > 0 ? Math.round((activeCount / totalSites) * 100) : 0;
      $('amcStatActivePill').textContent = totalSites > 0 ? (pct + '% Active') : 'Active';
    }
    const openTasksCount = s.openTasks != null
      ? Number(s.openTasks)
      : (Number(s.tasksScheduled || 0) + Number(s.tasksInProgress || 0) + Number(s.tasksHold || 0));
    const inProgressCount = s.inProgressTasks != null ? Number(s.inProgressTasks) : Number(s.tasksInProgress || 0);
    const doneCount = s.doneTasks != null ? Number(s.doneTasks) : Number(s.tasksDone || 0);
    const dueThisMonth = Number(s.serviceDueThisMonth || 0);
    const openOrDue = openTasksCount > 0 ? openTasksCount : dueThisMonth;
    if ($('amcStatDue')) $('amcStatDue').textContent = String(openOrDue);
    if ($('amcStatDueSub')) {
      $('amcStatDueSub').textContent = inProgressCount + ' in progress · ' + doneCount + ' done' +
        (openTasksCount === 0 && dueThisMonth > 0 ? ' · ' + dueThisMonth + ' due this month' : '');
    }
    if ($('amcStatDuePill')) {
      $('amcStatDuePill').textContent = openTasksCount > 0 ? (openTasksCount + ' Open') : (dueThisMonth > 0 ? (dueThisMonth + ' Due') : 'Scheduled');
    }
    const overdueCount = Number(s.overdueVisits || 0);
    if ($('amcStatOverdue')) $('amcStatOverdue').textContent = String(overdueCount);
    if ($('amcStatOverdueSub')) {
      $('amcStatOverdueSub').textContent = overdueCount > 0 ? 'Past scheduled date · View list' : 'Past scheduled date';
    }
    if ($('amcStatCardOverdue')) {
      $('amcStatCardOverdue').classList.toggle('amc-kpi-danger', overdueCount > 0);
      $('amcStatCardOverdue').classList.toggle('amc-kpi-warn', false);
    }
    if ($('amcStatOverdueIcon')) {
      $('amcStatOverdueIcon').classList.toggle('is-red', overdueCount > 0);
      $('amcStatOverdueIcon').classList.toggle('is-amber', overdueCount === 0);
    }
    if ($('amcStatOverduePill')) {
      const pill = $('amcStatOverduePill');
      pill.classList.remove('is-red', 'is-green');
      pill.classList.add(overdueCount > 0 ? 'is-red' : 'is-green');
      pill.textContent = overdueCount > 0 ? 'Alert' : 'On track';
    }
    const verifyCount = s.needsVerification != null
      ? Number(s.needsVerification)
      : amcContracts.filter((c) => (c.amcStatus || amcLabelFromLifecycle(c.status)) === 'Needs verification').length;
    const missingCount = s.missingDetails != null
      ? Number(s.missingDetails)
      : amcContracts.filter((c) => amcSiteHasMissingDetails(c)).length;
    const expiringCount = Number(s.expiringSoon || 0);
    const verifyHeadline = verifyCount > 0 ? verifyCount : (expiringCount > 0 ? expiringCount : missingCount);
    if ($('amcStatExpiring')) $('amcStatExpiring').textContent = String(verifyHeadline);
    if ($('amcStatExpiringSub')) {
      if (verifyCount > 0) {
        $('amcStatExpiringSub').textContent = verifyCount + ' pending verify · ' + missingCount + ' missing fields';
      } else if (expiringCount > 0) {
        $('amcStatExpiringSub').textContent = expiringCount + ' expiring soon · ' + missingCount + ' missing fields';
      } else {
        $('amcStatExpiringSub').textContent = missingCount > 0 ? (missingCount + ' incomplete site details') : 'All site details complete';
      }
    }
    if ($('amcStatExpiringPill')) {
      const pill = $('amcStatExpiringPill');
      pill.classList.remove('is-amber', 'is-green');
      const needsAttn = verifyCount > 0 || expiringCount > 0 || missingCount > 0;
      pill.classList.add(needsAttn ? 'is-amber' : 'is-green');
      pill.textContent = verifyCount > 0 ? (verifyCount + ' Verify')
        : expiringCount > 0 ? 'Expiring'
        : missingCount > 0 ? 'Incomplete'
        : 'Complete';
    }
    if ($('amcSitesCountPill')) $('amcSitesCountPill').textContent = String(amcContracts.length || totalSites || 0);
    if ($('amcTasksCountPill')) $('amcTasksCountPill').textContent = String(amcTasks.length || 0);
    updateAmcNavBadge(s);
    syncAmcKpiActiveState();
    animateCards($('amcKpis'));
  }

  function amcFormatChecklist(chk) {
    if (Array.isArray(chk)) return chk;
    if (!chk || typeof chk !== 'object' || !Object.keys(chk).length) return [];
    return [
      { item: 'Module Cleaning', status: chk.modules || 'Checked – OK' },
      { item: 'Inverter & String Check', status: chk.inverter || 'Checked – OK' },
      { item: 'ACDB / DCDB Protection', status: chk.acdb || 'Checked – OK' },
      { item: 'Earthing & Mounting', status: chk.earthing || 'Checked – OK' }
    ];
  }

  function formatAmcSyncHint(code) {
    const raw = String(code || '').trim();
    if (!raw) return '';
    if (raw === 'EXCEL_DRIVE_FILE_UNAVAILABLE' || raw === 'REMOTE_CHECK_FAILED' || /fetch failed|enotfound|etimedout/i.test(raw)) {
      return 'Remote check skipped (offline or Drive check pending — click Check Updates or Sync Dashboard)';
    }
    if (raw === 'NOT_CONFIGURED') return 'No workbook connected yet';
    return raw;
  }

  function amcFormatShortDate(val, longYear) {
    const raw = String(val || '').trim().slice(0, 10);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    if (!m) return raw || 'Not cleaned yet';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const mon = months[Math.max(0, Math.min(11, Number(m[2]) - 1))] || m[2];
    const yr = longYear ? m[1] : m[1].slice(-2);
    return Number(m[3]) + ' ' + mon + ' ' + yr;
  }

  function amcSiteHistoryEntries(site) {
    if (!site) return [];
    const seen = new Set();
    const out = [];
    const taskMap = new Map();
    amcTasks.forEach((t) => { if (t && t.id) taskMap.set(t.id, t); });
    const entries = amcWorkEntries.filter((e) => e && e.siteId === site.id && (e.kind === 'complete' || e.action === 'complete'));
    entries.sort((a, b) => String(b.workDate || b.createdAt || '').localeCompare(String(a.workDate || a.createdAt || '')));
    entries.forEach((e) => {
      const dateIso = String(e.workDate || e.createdAt || '').slice(0, 10);
      const t = e.taskId ? taskMap.get(e.taskId) : null;
      const tType = (t && (t.type || t.taskType)) || '';
      const verb = /visit/i.test(tType) ? 'Serviced' : 'Cleaned';
      const by = e.byName || e.createdByName || (t && t.assignedName) || site.assignedName || 'KTM Field Engineer';
      const key = dateIso + '|' + verb + '|' + by;
      if (dateIso && !seen.has(key)) {
        seen.add(key);
        out.push({ dateIso, dateLabel: amcFormatShortDate(dateIso, true), verb, by });
      }
    });
    amcTasks
      .filter((t) => t && t.siteId === site.id && t.status === 'Done')
      .sort((a, b) => String(b.completedAt || b.scheduledDate || '').localeCompare(String(a.completedAt || a.scheduledDate || '')))
      .forEach((t) => {
        const dateIso = String(t.completedAt || t.scheduledDate || t.plannedDate || '').slice(0, 10);
        const verb = /visit/i.test(t.type || t.taskType || '') ? 'Serviced' : 'Cleaned';
        const by = t.assignedName || site.assignedName || 'KTM Field Engineer';
        const key = dateIso + '|' + verb + '|' + by;
        if (dateIso && !seen.has(key)) {
          seen.add(key);
          out.push({ dateIso, dateLabel: amcFormatShortDate(dateIso, true), verb, by });
        }
      });
    if (!out.length && site.lastServiceAt) {
      const dateIso = String(site.lastServiceAt).slice(0, 10);
      out.push({
        dateIso,
        dateLabel: amcFormatShortDate(dateIso, true),
        verb: amcSiteIsOnlyVisit(site) ? 'Serviced' : 'Cleaned',
        by: site.assignedName || 'KTM Field Engineer'
      });
    }
    return out;
  }

  function closeAmcPopovers(exceptEl) {
    document.querySelectorAll('#amcTableBody .amc-history-popover:not([hidden])').forEach((pop) => {
      if (exceptEl && pop === exceptEl) return;
      pop.hidden = true;
      const trg = pop.parentElement && pop.parentElement.querySelector('.amc-history-trigger');
      if (trg) trg.setAttribute('aria-expanded', 'false');
    });
    document.querySelectorAll('#panel-amc .amc-kebab-menu:not([hidden])').forEach((menu) => {
      if (exceptEl && menu === exceptEl) return;
      menu.hidden = true;
      const btn = menu.parentElement && menu.parentElement.querySelector('.amc-kebab-btn');
      if (btn) btn.setAttribute('aria-expanded', 'false');
    });
    document.querySelectorAll('#amcTableBody tr.is-popover-open, #amcTasksCards .amc-task-card.is-popover-open').forEach((el) => {
      if (exceptEl && el.contains(exceptEl)) return;
      el.classList.remove('is-popover-open');
    });
  }

  function amcFormatRelativeSyncTime(iso) {
    if (!iso) return '';
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return String(iso).replace('T', ' ').slice(0, 16);
    const diff = Date.now() - ms;
    if (diff < 45000) return 'just now';
    if (diff < 3600000) return Math.max(1, Math.floor(diff / 60000)) + 'm ago';
    if (diff < 86400000) return Math.floor(diff / 3600000) + 'h ago';
    const d = new Date(ms);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return d.getDate() + ' ' + months[d.getMonth()] + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  /* A chip beside the Excel one: how many field photos are in the Drive folder
     and how many still wait. Built from the server's own numbers; it is absent
     when Drive is not set up. The reason for a wait is in the tooltip. */
  function renderAmcDrivePhotos() {
    const excelCard = $('amcExcelCard');
    if (!excelCard || !excelCard.parentNode) return;
    let card = $('amcDrivePhotosCard');
    const st = amcDrivePhotos;
    if (!st || !st.configured) { if (card) card.remove(); return; }
    if (!card) {
      card = document.createElement('div');
      card.id = 'amcDrivePhotosCard';
      card.style.marginLeft = 'auto';
      excelCard.parentNode.insertBefore(card, excelCard);
    }
    const synced = Number(st.synced) || 0;
    const waiting = Number(st.waiting) || 0;
    const failed = Number(st.failed) || 0;
    const warn = waiting > 0 || failed > 0;
    const why = /NO_FREE_SLOT/.test(st.lastError || '') ? 'the Drive pool has no empty file left'
      : /DRIVE_AUTH_FAILED/.test(st.lastError || '') ? 'the Google sign-in failed'
      : /DRIVE_STORAGE_FULL/.test(st.lastError || '') ? 'the Google account is full'
      : st.lastError ? 'Drive did not accept them yet' : '';
    card.className = 'amc-excel-card ' + (warn ? 'is-warn' : 'is-ok');
    card.textContent = '';
    const link = document.createElement('a');
    link.className = 'amc-excel-status-link';
    link.href = st.folderUrl || '#';
    link.target = '_blank';
    link.rel = 'noopener';
    link.style.paddingRight = '6px';
    link.title = (warn
      ? (why ? 'Waiting: ' + why + '.' : 'They are sent within a minute.') + ' The photos are safe in the database.'
      : 'Field photos are copied to the Drive folder KTM Field Photos.') + ' Click to open the folder.';
    const text = document.createElement('span');
    text.className = 'amc-excel-chip-text';
    const title = document.createElement('strong');
    title.textContent = 'Photos in Drive';
    const meta = document.createElement('span');
    meta.className = 'amc-excel-last-sync';
    meta.textContent = synced + (waiting ? ' · ' + waiting + ' waiting' : '') + (failed ? ' · ' + failed + ' failed' : '');
    text.appendChild(title);
    text.appendChild(meta);
    const dot = document.createElement('span');
    dot.className = 'amc-sync-dot ' + (warn ? 'is-warn' : 'is-ok');
    dot.setAttribute('aria-hidden', 'true');
    link.appendChild(text);
    link.appendChild(dot);
    card.appendChild(link);
  }

  function renderAmcExcelState() {
    const sync = amcExcelSync || {};
    const dot = $('amcSyncDot');
    const card = $('amcExcelCard');
    const statusTitle = $('amcExcelStatusTitle');
    const lastSyncMeta = $('amcExcelLastSyncMeta');
    const driveLink = $('amcExcelDriveLink');
    const wbName = sync.fileName || sync.workbookName || 'KTM-AMC-Sites-backend-system.xlsx';
    const wbUrl = sync.driveEditUrl || sync.sourceUrl || sync.workbookUrl || '';
    const hasError = Boolean(sync.lastError || sync.status === 'error');
    const hasChanges = Boolean(sync.remoteChanged || sync.dashboardChanged || hasError);
    const dotClass = 'amc-sync-dot ' + ((hasChanges || !sync.configured) ? 'is-warn' : 'is-ok');
    if (dot) dot.className = dotClass;

    const hint = formatAmcSyncHint(sync.errorHint || sync.lastError);
    const fullStatusLabel = amcSyncInFlight === 'pull' ? 'Pulling from Excel…'
      : amcSyncInFlight === 'push' ? 'Pushing to Excel…'
      : amcSyncInFlight ? 'Two-Way Syncing…'
      : !sync.configured ? 'Excel Disconnected — click settings gear to connect'
      : hasError ? (hint || 'Sync attention required')
      : (sync.remoteChanged && sync.dashboardChanged) ? 'Both Excel & Dashboard updated — open Sync or Sheet Settings'
      : sync.remoteChanged ? 'Excel updated on Google Drive — open Sync or Sheet Settings to pull'
      : sync.dashboardChanged ? 'Dashboard updated locally — open Sync or Sheet Settings to push'
      : ('Synced with ' + wbName + (sync.lastSyncedAt ? ' · ' + amcFormatRelativeSyncTime(sync.lastSyncedAt) : ''));

    if (card) {
      card.classList.toggle('is-warn', Boolean(!sync.configured || hasError || sync.remoteChanged || sync.dashboardChanged));
      card.classList.toggle('is-info', Boolean(amcSyncInFlight || amcExcelCheckInFlight));
      card.title = fullStatusLabel;
    }

    if (statusTitle) {
      statusTitle.textContent = amcSyncInFlight ? 'Syncing…'
        : !sync.configured ? 'Offline'
        : 'Excel';
    }

    if (driveLink) {
      if (sync.configured && wbUrl) {
        driveLink.href = wbUrl;
        driveLink.title = fullStatusLabel;
      } else {
        driveLink.removeAttribute('href');
        driveLink.title = fullStatusLabel;
      }
    }
    const modalDriveLink = $('amcExcelDialogDriveLink');
    if (modalDriveLink) {
      if (sync.configured && wbUrl) {
        modalDriveLink.href = wbUrl;
        modalDriveLink.hidden = false;
        modalDriveLink.textContent = sync.isGoogleSheet ? 'Open Google Sheet ↗' : 'Open in Drive ↗';
      } else {
        modalDriveLink.removeAttribute('href');
        modalDriveLink.hidden = true;
      }
    }

    if (lastSyncMeta) {
      if (!sync.configured || hasChanges || amcSyncInFlight) {
        lastSyncMeta.textContent = '';
        lastSyncMeta.hidden = true;
      } else if (sync.lastSyncedAt) {
        lastSyncMeta.textContent = amcFormatRelativeSyncTime(sync.lastSyncedAt);
        lastSyncMeta.hidden = false;
      } else {
        lastSyncMeta.textContent = '';
        lastSyncMeta.hidden = true;
      }
      lastSyncMeta.title = fullStatusLabel;
    }

    const applyStatusPill = (pillEl, textEl, isDirty, okText, dirtyText) => {
      if (pillEl) {
        pillEl.classList.remove('is-ok', 'is-dirty', 'is-warn', 'is-info');
        pillEl.classList.add(isDirty ? 'is-dirty' : 'is-ok');
      }
      if (textEl) textEl.textContent = isDirty ? dirtyText : okText;
    };

    const remoteLabel = !sync.configured ? 'Disconnected'
      : sync.remoteChanged ? 'Excel updated'
      : 'Excel up to date';
    const dashLabel = !sync.configured ? 'Local only'
      : sync.dashboardChanged ? 'Dashboard updated'
      : 'Dashboard up to date';

    applyStatusPill($('amcExcelModalRemotePill'), $('amcExcelModalRemoteText'), !sync.configured || !!sync.remoteChanged, 'Excel up to date', remoteLabel);
    applyStatusPill($('amcExcelModalDashPill'), $('amcExcelModalDashText'), !sync.configured || !!sync.dashboardChanged || hasError, 'Dashboard up to date', hasError ? 'Push failed · Retry sync' : dashLabel);

    if ($('amcExcelModalRemoteSub')) {
      $('amcExcelModalRemoteSub').textContent = !sync.configured ? 'No Google Drive workbook connected.'
        : sync.remoteChanged ? 'New changes detected in Google Drive Excel — click Sync Dashboard (Pull) or Two-Way Sync.'
        : 'Drive workbook matches the last synced snapshot.';
    }
    if ($('amcExcelModalDashSub')) {
      $('amcExcelModalDashSub').textContent = !sync.configured ? 'Site & visit edits are saved locally until connected.'
        : hasError ? (hint || 'Last Drive push failed — retry Sync Excel (Push).')
        : sync.dashboardChanged ? 'Local AMC site or visit edits are pending — click Sync Excel (Push) or Two-Way Sync.'
        : 'All AMC site and task edits match the workbook.';
    }

    if ($('amcSyncDropdownDot')) {
      $('amcSyncDropdownDot').classList.toggle('is-warn', Boolean(!sync.configured || hasChanges));
    }
    if ($('amcSyncDropdownStateText')) {
      $('amcSyncDropdownStateText').textContent = !sync.configured ? 'Workbook disconnected'
        : hasError ? 'Sync attention needed'
        : (sync.remoteChanged && sync.dashboardChanged) ? 'Both Excel & Dashboard updated'
        : sync.remoteChanged ? 'Excel updated · Pull ready'
        : sync.dashboardChanged ? 'Dashboard updated · Push ready'
        : 'Excel & Dashboard up to date';
    }

    const canSync = Boolean(sync.configured && !amcSyncInFlight && canAmcSitesWrite());
    const syncSplit = $('amcSyncSplit');
    if (syncSplit) {
      syncSplit.hidden = !canAmcSitesWrite() || !sync.configured;
      syncSplit.classList.toggle('is-syncing', Boolean(amcSyncInFlight));
      if (syncSplit.hidden && $('amcSyncDropdown')) $('amcSyncDropdown').hidden = true;
    }
    if ($('amcSyncPendingDot')) $('amcSyncPendingDot').hidden = !hasChanges;
    if ($('btnAmcSyncRun')) {
      $('btnAmcSyncRun').disabled = !canSync;
      $('btnAmcSyncRun').title = amcSelectedSyncMode === 'pull'
        ? 'Pull latest changes from Google Drive Excel into Dashboard'
        : amcSelectedSyncMode === 'push'
          ? 'Push Dashboard changes to Google Drive Excel'
          : 'Two-Way Sync: merge Google Drive Excel and Dashboard both ways';
    }
    if ($('btnAmcSyncMenuToggle')) $('btnAmcSyncMenuToggle').disabled = !canSync;
    if ($('amcSyncRunLabel')) {
      $('amcSyncRunLabel').textContent = amcSyncInFlight === 'pull' ? 'Pulling…'
        : amcSyncInFlight === 'push' ? 'Pushing…'
        : amcSyncInFlight ? 'Syncing…'
        : amcSelectedSyncMode === 'pull' ? 'Sync Dashboard'
        : amcSelectedSyncMode === 'push' ? 'Sync Excel'
        : 'Sync';
    }
    $('btnAmcSyncTwoWay')?.classList.toggle('is-selected', amcSelectedSyncMode === 'two_way');
    $('btnAmcSyncExcel')?.classList.toggle('is-selected', amcSelectedSyncMode === 'push');
    $('btnAmcSyncDashboard')?.classList.toggle('is-selected', amcSelectedSyncMode === 'pull');

    const setSyncBtnLabel = (btn, label) => {
      if (!btn) return;
      const sp = btn.querySelector('span');
      if (sp) sp.textContent = label;
      else btn.textContent = label;
    };
    if ($('btnAmcModalSyncBoth')) {
      $('btnAmcModalSyncBoth').disabled = !canSync;
      setSyncBtnLabel($('btnAmcModalSyncBoth'), amcSyncInFlight === 'two_way' ? 'Syncing…' : 'Two-Way Sync (Both)');
    }
    if ($('btnAmcModalSyncDash')) {
      $('btnAmcModalSyncDash').disabled = !canSync;
      setSyncBtnLabel($('btnAmcModalSyncDash'), amcSyncInFlight === 'pull' ? 'Syncing…' : 'Sync Dashboard (Pull)');
    }
    if ($('btnAmcExcelSyncNow')) {
      $('btnAmcExcelSyncNow').disabled = !canSync;
      setSyncBtnLabel($('btnAmcExcelSyncNow'), amcSyncInFlight === 'push' ? 'Syncing…' : 'Sync Excel (Push)');
    }

    const modalState = $('amcExcelStatusState');
    const modalMeta = $('amcExcelStatusMeta');
    if (modalState) {
      modalState.textContent = sync.configured ? wbName : 'Disconnected from Google Drive';
    }
    if (modalMeta) {
      modalMeta.textContent = [
        sync.lastSyncedAt ? 'Last Synced: ' + amcFormatRelativeSyncTime(sync.lastSyncedAt) + ' (' + sync.lastSyncedAt.replace('T', ' ').slice(0, 16) + ')' : '',
        sync.lastExportedAt ? 'Last Exported: ' + amcFormatRelativeSyncTime(sync.lastExportedAt) : '',
        sync.lastSyncSummary || '',
        sync.configured && !sync.writablePush ? 'Two-way pull active · Download .xlsx or share file with Service Account for direct Drive push' : '',
        hint
      ].filter(Boolean).join(' · ') || 'Ready to sync two-way with Google Drive or export/import Excel (.xlsx).';
    }
    if ($('btnAmcExcelReconnectDefault')) {
      $('btnAmcExcelReconnectDefault').hidden = !(sync.disconnected || (!sync.isDefaultDrive && canAmcSitesWrite()));
    }
    if ($('amcExcelManualDetails') && !sync.configured && sync.disconnected) {
      $('amcExcelManualDetails').open = true;
    }
    if ($('amcExcelUrl') && wbUrl && document.activeElement !== $('amcExcelUrl')) {
      $('amcExcelUrl').value = wbUrl;
    }
    if ($('amcExcelName') && sync.fileName && document.activeElement !== $('amcExcelName')) {
      $('amcExcelName').value = sync.fileName;
    }
  }

  function resetAmcSiteFilters() {
    if ($('amcFilterAmc')) $('amcFilterAmc').value = 'all';
    if ($('amcFilterStatus')) $('amcFilterStatus').value = 'all';
    if ($('amcFilterSubsidy')) $('amcFilterSubsidy').value = 'all';
    if ($('amcSearch')) $('amcSearch').value = '';
    renderAmcTable();
    syncAmcKpiActiveState();
  }

  function renderAmcSitesFilterBar(filteredCount, totalCount, opts) {
    const bar = $('amcSitesFilterBar');
    if (!bar) return;
    const amcQ = opts.amcQ || 'all';
    const statusQ = opts.statusQ || 'all';
    const subsidyQ = opts.subsidyQ || 'all';
    const q = opts.q || '';
    const hasFilter = (amcQ && amcQ !== 'all') || (statusQ && statusQ !== 'all') || (subsidyQ && subsidyQ !== 'all') || Boolean(q);
    if (!hasFilter) {
      bar.hidden = true;
      bar.innerHTML = '';
      bar.classList.remove('is-verify', 'is-overdue');
      return;
    }
    const verifyMode = amcQ === 'Needs verification' || amcQ === 'missing' || amcQ === 'missing_active' || statusQ === 'pending_renewal';
    const overdueMode = statusQ === 'overdue';
    bar.hidden = false;
    bar.classList.toggle('is-verify', verifyMode);
    bar.classList.toggle('is-overdue', overdueMode && !verifyMode);

    const verifyCount = amcContracts.filter((c) => (c.amcStatus || amcLabelFromLifecycle(c.status)) === 'Needs verification').length;
    const activeMissingCount = amcContracts.filter((c) => amcSiteIsActiveOrVerify(c) && amcSiteHasMissingDetails(c)).length;
    const allMissingCount = amcContracts.filter((c) => amcSiteHasMissingDetails(c)).length;

    const filterLabels = [];
    if (amcQ === 'Needs verification') filterLabels.push('Needs verification');
    else if (amcQ === 'missing_active') filterLabels.push('Active/Verify missing fields');
    else if (amcQ === 'missing') filterLabels.push('All missing fields');
    else if (amcQ && amcQ !== 'all') filterLabels.push('AMC: ' + amcQ);
    if (statusQ && statusQ !== 'all') filterLabels.push('Status: ' + statusQ.replace(/_/g, ' '));
    if (subsidyQ && subsidyQ !== 'all') filterLabels.push('Subsidy: ' + subsidyQ);
    if (q) filterLabels.push('Search: "' + q + '"');

    const quickPills = verifyMode
      ? ('<div class="amc-sites-filter-pills">' +
          '<button type="button" class="amc-filter-pill-btn' + ((amcQ === 'Needs verification' || statusQ === 'pending_renewal') ? ' is-active' : '') + '" data-amc-quick-filter="Needs verification">Pending verify (' + verifyCount + ')</button>' +
          '<button type="button" class="amc-filter-pill-btn' + (amcQ === 'missing_active' ? ' is-active' : '') + '" data-amc-quick-filter="missing_active">Active/Verify missing (' + activeMissingCount + ')</button>' +
          '<button type="button" class="amc-filter-pill-btn' + (amcQ === 'missing' ? ' is-active' : '') + '" data-amc-quick-filter="missing">All missing fields (' + allMissingCount + ')</button>' +
        '</div>')
      : '';

    bar.innerHTML =
      '<div class="amc-sites-filter-copy">' +
        '<strong>Showing ' + filteredCount + ' of ' + totalCount + ' ' + (totalCount === 1 ? 'site' : 'sites') + '</strong>' +
        '<span class="muted">· ' + escapeHtml(filterLabels.join(' · ')) + '</span>' +
      '</div>' +
      '<div class="amc-sites-filter-pills">' +
        quickPills +
        '<button type="button" class="btn btn-secondary btn-sm" data-amc-clear-sites="1">Show all ' + totalCount + ' sites</button>' +
      '</div>';

    bar.querySelectorAll('[data-amc-quick-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextVal = btn.getAttribute('data-amc-quick-filter') || 'Needs verification';
        openAmcVerifyView(nextVal);
      });
    });
    bar.querySelectorAll('[data-amc-clear-sites]').forEach((btn) => {
      btn.addEventListener('click', () => resetAmcSiteFilters());
    });
  }

  function renderAmcTable() {
    const body = $('amcTableBody');
    if (!body) return;
    const todayIso = amcTodayIso();
    const amcQ = ($('amcFilterAmc') && $('amcFilterAmc').value) || 'all';
    const statusQ = ($('amcFilterStatus') && $('amcFilterStatus').value) || 'all';
    const subsidyQ = ($('amcFilterSubsidy') && $('amcFilterSubsidy').value) || 'all';
    const q = (($('amcSearch') && $('amcSearch').value) || '').trim().toLowerCase();
    const filtered = amcContracts.filter((c) => {
      const amcLbl = c.amcStatus || amcLabelFromLifecycle(c.status);
      if (amcQ && amcQ !== 'all') {
        if (amcQ === 'missing') {
          if (!amcSiteHasMissingDetails(c)) return false;
        } else if (amcQ === 'missing_active') {
          if (!(amcSiteIsActiveOrVerify(c) && amcSiteHasMissingDetails(c))) return false;
        } else if (amcLbl !== amcQ) {
          return false;
        }
      }
      if (statusQ && statusQ !== 'all') {
        if (statusQ === 'overdue') {
          const hasOverdueTask = amcOverdueTasksForSite(c, todayIso).length > 0;
          if (!amcSiteNextIsOverdue(c, todayIso) && !hasOverdueTask) return false;
        } else if (statusQ === 'expiring') {
          const endMs = c.endDate ? Date.parse(c.endDate) : NaN;
          const cutoff = Date.now() + 30 * 864e5;
          if (!((c.status === 'active' || c.status === 'pending_renewal' || amcLbl === 'Active' || amcLbl === 'Needs verification') && Number.isFinite(endMs) && endMs <= cutoff && endMs >= Date.now() - 864e5)) return false;
        } else if (statusQ === 'pending_renewal') {
          if (!(c.status === 'pending_renewal' || amcLbl === 'Needs verification')) return false;
        } else if (statusQ === 'active') {
          if (!(c.status === 'active' || amcLbl === 'Active')) return false;
        } else if (statusQ === 'paused') {
          if (!(c.status === 'paused' || amcLbl === 'No AMC' || amcLbl === 'Paused')) return false;
        } else if (statusQ === 'expired') {
          if (!(c.status === 'expired' || amcLbl === 'Expired')) return false;
        } else if (c.status !== statusQ) {
          return false;
        }
      }
      if (subsidyQ && subsidyQ !== 'all' && String(c.subsidy || 'Unknown') !== subsidyQ) return false;
      if (q) {
        const missingStr = amcSiteMissingFieldsList(c).join(' ');
        const hay = [c.siteCode, c.customerName, c.siteName, c.location, c.phone, c.capacityKw, c.subsidy, c.assignedName, amcLbl, c.serviceScope, c.notes, c.remarks, missingStr].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    renderAmcSitesFilterBar(filtered.length, amcContracts.length, { amcQ, statusQ, subsidyQ, q });
    syncAmcKpiActiveState();
    if (!filtered.length) {
      if (amcContracts.length) {
        body.innerHTML = '<tr><td colspan="8" class="empty">No AMC sites match your current filters. <button type="button" class="btn btn-secondary btn-sm" data-amc-clear-sites-empty="1" style="margin-left:8px;">Reset filters</button></td></tr>';
        body.querySelector('[data-amc-clear-sites-empty]')?.addEventListener('click', () => resetAmcSiteFilters());
      } else {
        const msg = 'No AMC sites yet.' + (canAmcSitesWrite() ? ' Click + Add AMC contract to add a site.' : '');
        body.innerHTML = '<tr><td colspan="8" class="empty">' + escapeHtml(msg) + '</td></tr>';
      }
      return;
    }
    const canSiteWrite = canAmcSitesWrite();
    const canAssign = canAmcTasksAssign();
    const canDel = canAmcDelete();
    const showMissingForAll = amcQ === 'missing' || amcQ === 'missing_active';
    const docIcon = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>';
    const histIcon = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#2563eb" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 4.2L18 9l-4.1 1.8L12 15l-1.9-4.2L6 9l4.1-1.8L12 3z"/><path d="M5 17l.9 2 .1.1 2 .9-2 .9-.1.1L5 23l-.9-2-.1-.1L2 20l2-.9.1-.1L5 17z"/></svg>';
    const chevronIcon = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';
    const kebabIcon = '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="8" cy="3" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="8" cy="13" r="1.4"/></svg>';

    body.innerHTML = filtered.map((c) => {
      const isOverdue = amcSiteNextIsOverdue(c, todayIso);
      const siteOverdueTasks = amcOverdueTasksForSite(c, todayIso).slice().sort((a, b) => amcTaskEffectiveDue(a).localeCompare(amcTaskEffectiveDue(b)));
      const earliestTaskDue = siteOverdueTasks.length ? amcTaskEffectiveDue(siteOverdueTasks[0]) : '';
      const cap = c.capacityKw ? (/kw/i.test(c.capacityKw) ? c.capacityKw : c.capacityKw + ' kWp') : '—';
      const amcLbl = c.amcStatus || amcLabelFromLifecycle(c.status);
      const statusBadgeCls = amcLbl === 'Active' ? 'is-active'
        : amcLbl === 'Needs verification' ? 'is-verify'
        : amcLbl === 'Paused' ? 'is-paused'
        : amcLbl === 'Expired' ? 'is-expired'
        : 'is-none';
      const scopeHtml = amcSiteIsOnlyVisit(c)
        ? '<span class="amc-scope-pill is-visit-only">Only visit – No cleaning</span>'
        : (c.serviceScope ? '<span class="muted micro">' + escapeHtml(c.serviceScope) + '</span>' : '');
      const subLabel = c.subsidy === 'Subsidy' ? 'Subsidy' : (c.subsidy === 'Non-subsidy' ? 'Non-subsidy' : 'Unknown');
      const subCls = subLabel === 'Subsidy' ? 'is-subsidy' : (subLabel === 'Non-subsidy' ? 'is-nonsubsidy' : 'is-unknown');
      const subsidyHtml = '<span class="amc-sub-chip ' + subCls + '">' + escapeHtml(subLabel) + '</span>';
      const overdueTaskBadge = siteOverdueTasks.length
        ? ('<div><button type="button" class="amc-site-overdue-link" data-jump-overdue-site="' + escapeHtml(c.siteCode || c.siteName || '') + '" title="Open overdue visit/cleaning tasks for this site">' +
            escapeHtml(siteOverdueTasks.length + ' overdue ' + (siteOverdueTasks.length === 1 ? 'visit' : 'visits') + (earliestTaskDue ? ' · ' + amcFormatShortDate(earliestTaskDue, false) : '') + ' →') +
          '</button></div>')
        : '';
      const nextService = (c.nextServiceAt
        ? ('<span class="' + (isOverdue ? 'amc-overdue' : '') + '">' + escapeHtml(c.nextServiceAt) + (isOverdue ? ' · Overdue' : '') + '</span>')
        : '<span class="muted">Not scheduled</span>') + overdueTaskBadge;
      const codeBadge = c.siteCode ? '<div><span class="amc-code-chip">' + escapeHtml(c.siteCode) + '</span></div>' : '';

      const missingList = amcSiteMissingFieldsList(c).filter((f) => f !== 'Verify AMC');
      const showMissingPill = missingList.length > 0 && (amcSiteIsActiveOrVerify(c) || showMissingForAll);
      let missingTag = '';
      if (showMissingPill) {
        const shortFields = missingList.slice(0, 2).join(', ') + (missingList.length > 2 ? ' +' + (missingList.length - 2) : '');
        const fullTitle = 'Missing fields: ' + missingList.join(', ');
        missingTag = canSiteWrite
          ? (' <button type="button" class="amc-missing-pill" data-amc-quick-edit="' + escapeHtml(c.id) + '" title="' + escapeHtml(fullTitle + ' — click to complete') + '">Missing: ' + escapeHtml(shortFields) + '</button>')
          : (' <span class="amc-missing-pill" title="' + escapeHtml(fullTitle) + '">Missing: ' + escapeHtml(shortFields) + '</span>');
      }

      const remarkText = String(c.remarks || c.notes || '').trim();
      const verifyNoteHtml = amcLbl === 'Needs verification'
        ? ('<div class="amc-verify-note">' +
            '<strong>Verify:</strong> ' +
            escapeHtml(remarkText || 'Pending AMC status, scope & schedule confirmation.') +
            (canSiteWrite ? (' <button type="button" class="amc-verify-inline-btn" data-amc-quick-edit="' + escapeHtml(c.id) + '">Verify &amp; update →</button>') : '') +
          '</div>')
        : '';
      const locSub = c.location || '';

      const histList = amcSiteHistoryEntries(c);
      const histCount = Math.max(histList.length, Number(c.visitCount || 0));
      const lastCleanedIso = (histList[0] && histList[0].dateIso) || c.lastServiceAt || '';
      const lastCleanedHtml = lastCleanedIso
        ? '<div class="amc-last-date">' + escapeHtml(amcFormatShortDate(lastCleanedIso, false)) + '</div>'
        : '<div class="muted micro">Not cleaned yet</div>';
      const histRows = histList.length
        ? histList.map((h) => '<li><span class="amc-history-dot" aria-hidden="true"></span><span><strong>' + escapeHtml(h.dateLabel) + '</strong> — ' + escapeHtml(h.verb + ' by ' + h.by) + '</span></li>').join('')
        : '<li><span class="muted micro">No cleaning records yet</span></li>';
      const histBtn = '<button type="button" class="amc-history-trigger" data-amc-hist="' + escapeHtml(c.id) + '" aria-expanded="false"' + (histCount === 0 ? ' disabled' : '') + '><span>History (' + histCount + ')</span>' + (histCount > 0 ? chevronIcon : '') + '</button>';
      const histPopover = histCount > 0
        ? '<div class="amc-history-popover" hidden><div class="amc-history-popover-head">' + histIcon + '<span>Cleaning History</span></div><ul class="amc-history-popover-list">' + histRows + '</ul></div>'
        : '';

      const actBtns = [];
      if (canAssign) actBtns.push('<button type="button" class="btn btn-primary btn-sm amc-row-assign" data-amc-act="assign" data-id="' + escapeHtml(c.id) + '">Assign</button>');
      actBtns.push('<button type="button" class="btn btn-secondary btn-sm amc-report-btn" data-amc-act="report" data-id="' + escapeHtml(c.id) + '">' + docIcon + '<span>Report</span></button>');
      if (canSiteWrite || canDel) {
        const menuItems = [];
        if (canSiteWrite) {
          menuItems.push('<button type="button" class="amc-kebab-item" data-amc-act="edit" data-id="' + escapeHtml(c.id) + '">' + (amcLbl === 'Needs verification' ? 'Verify / Edit' : 'Edit') + '</button>');
        }
        if (canDel) menuItems.push('<button type="button" class="amc-kebab-item is-danger" data-amc-act="delete" data-id="' + escapeHtml(c.id) + '">Delete</button>');
        actBtns.push(
          '<div class="amc-kebab-wrap">' +
            '<button type="button" class="amc-kebab-btn" aria-label="More actions" aria-expanded="false">' + kebabIcon + '</button>' +
            '<div class="amc-kebab-menu" hidden>' + menuItems.join('') + '</div>' +
          '</div>'
        );
      }
      return '<tr data-amc-id="' + escapeHtml(c.id) + '">' +
        '<td>' + codeBadge + '<div><strong>' + escapeHtml(c.siteName || c.customerName) + '</strong>' + missingTag + '</div>' +
          (c.customerName && c.siteName && c.customerName !== c.siteName ? '<div class="muted micro">' + escapeHtml(c.customerName) + '</div>' : '') +
          (c.phone ? '<div class="muted micro"><a href="tel:' + escapeHtml(c.phone) + '">' + escapeHtml(c.phone) + '</a></div>' : '') +
          verifyNoteHtml +
        '</td>' +
        '<td><div><strong>' + escapeHtml(cap) + '</strong></div>' + (locSub ? '<div class="muted micro">' + escapeHtml(locSub) + '</div>' : '') + '</td>' +
        '<td><div class="amc-scope-cell"><span class="amc-status-badge ' + statusBadgeCls + '"><i class="amc-badge-dot" aria-hidden="true"></i>' + escapeHtml(amcLbl) + '</span>' + scopeHtml + '</div></td>' +
        '<td>' + subsidyHtml + '</td>' +
        '<td>' + nextService + '</td>' +
        '<td>' + (c.assignedName ? escapeHtml(c.assignedName) : '<span class="muted" style="font-style:italic;">Unassigned</span>') + '</td>' +
        '<td class="amc-last-cleaned-cell">' + lastCleanedHtml + histBtn + histPopover + '</td>' +
        '<td><div class="amc-row-actions">' + actBtns.join('') + '</div></td>' +
      '</tr>';
    }).join('');
    body.querySelectorAll('[data-amc-act]').forEach((btn) => btn.addEventListener('click', (ev) => {
      closeAmcPopovers();
      onAmcAction(ev);
    }));
    body.querySelectorAll('[data-amc-quick-edit]').forEach((btn) => btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      closeAmcPopovers();
      const id = btn.getAttribute('data-amc-quick-edit');
      const target = amcContracts.find((c) => c.id === id);
      if (target) openAmcDialog(target);
    }));
    body.querySelectorAll('[data-jump-overdue-site]').forEach((btn) => btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      closeAmcPopovers();
      openAmcOverdueView(btn.getAttribute('data-jump-overdue-site') || '');
    }));
    body.querySelectorAll('.amc-history-trigger').forEach((btn) => btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const pop = btn.parentElement && btn.parentElement.querySelector('.amc-history-popover');
      if (!pop) return;
      const wasHidden = pop.hidden;
      closeAmcPopovers(wasHidden ? pop : null);
      pop.hidden = !wasHidden;
      btn.setAttribute('aria-expanded', String(wasHidden));
      const tr = btn.closest('tr');
      if (tr) tr.classList.toggle('is-popover-open', wasHidden);
    }));
    body.querySelectorAll('.amc-kebab-btn').forEach((btn) => btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const menu = btn.parentElement && btn.parentElement.querySelector('.amc-kebab-menu');
      if (!menu) return;
      const wasHidden = menu.hidden;
      closeAmcPopovers(wasHidden ? menu : null);
      menu.hidden = !wasHidden;
      btn.setAttribute('aria-expanded', String(wasHidden));
      const tr = btn.closest('tr');
      if (tr) tr.classList.toggle('is-popover-open', wasHidden);
    }));
  }

  function amcCanActOnTask(t) {
    if (!t || !user) return false;
    if (canAmcTasksAssign()) return true;
    if (!canAmcWorkRecord()) return false;
    if (t.visibilityMode === 'everyone') return true;
    if (Array.isArray(t.visibleTo) && t.visibleTo.includes(user.id)) return true;
    return Boolean((t.assignedTo && t.assignedTo === user.id) || (t.assignedName && t.assignedName === user.name));
  }

  function amcTaskVisibilityBadgeHtml(t) {
    const mode = t.visibilityMode || 'assigned';
    if (mode === 'everyone') {
      return '<span class="amc-vis-pill is-everyone" title="Visible in all Field App logins">Visible: Everyone</span>';
    }
    if (mode === 'selected') {
      const names = Array.isArray(t.visibleNames) && t.visibleNames.length ? t.visibleNames : [];
      const summary = names.length <= 2 ? names.join(', ') : (names.slice(0, 2).join(', ') + ' +' + (names.length - 2));
      return '<span class="amc-vis-pill is-selected" title="Visible to: ' + escapeHtml(names.join(', ') || 'Selected members') + '">Visible: ' + escapeHtml(summary || 'Selected') + '</span>';
    }
    return '<span class="amc-vis-pill" title="Visible only to assigned engineer">Only ' + escapeHtml(t.assignedName || 'Assigned') + '</span>';
  }

  function renderAmcTasks() {
    const wrap = $('amcTasksCards');
    if (!wrap) return;
    const q = (($('amcTaskSearch') && $('amcTaskSearch').value) || '').trim().toLowerCase();
    const statusQ = ($('amcTaskFilterStatus') && $('amcTaskFilterStatus').value) || 'all';
    const typeQ = ($('amcTaskFilterType') && $('amcTaskFilterType').value) || 'all';
    const onlyMine = !!($('amcTaskOnlyMine') && $('amcTaskOnlyMine').checked);
    const todayIso = amcTodayIso();
    syncAmcKpiActiveState();
    const entriesByTask = new Map();
    amcWorkEntries.forEach((e) => {
      if (!e.taskId) return;
      if (!entriesByTask.has(e.taskId)) entriesByTask.set(e.taskId, []);
      entriesByTask.get(e.taskId).push(e);
    });
    const filtered = amcTasks.filter((t) => {
      const taskType = t.type || t.taskType || 'Visit';
      const plannedDate = t.scheduledDate || t.plannedDate || '';
      const dueDate = t.dueDate || plannedDate;
      const inVisible = Array.isArray(t.visibleTo) && user && t.visibleTo.includes(user.id);
      if (onlyMine && user && t.assignedTo !== user.id && t.assignedName !== user.name && !inVisible && t.visibilityMode !== 'everyone') return false;
      if (typeQ !== 'all' && taskType !== typeQ) return false;
      if (statusQ === 'open' && t.status === 'Done') return false;
      else if (statusQ === 'overdue' && !amcTaskIsOverdue(t, todayIso)) return false;
      else if (!['all', 'open', 'overdue'].includes(statusQ) && t.status !== statusQ) return false;
      if (q) {
        const hay = [t.siteCode, t.siteName, t.customerName, t.location, t.assignedName, (t.visibleNames || []).join(' '), taskType, t.holdReason, t.notes].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (statusQ === 'overdue') {
      filtered.sort((a, b) => amcTaskEffectiveDue(a).localeCompare(amcTaskEffectiveDue(b)));
    }
    const overdueScheduleSites = statusQ === 'overdue' && typeQ === 'all'
      ? amcContracts.filter((c) => {
          if (!amcSiteNextIsOverdue(c, todayIso)) return false;
          if (amcOverdueTasksForSite(c, todayIso).length > 0) return false;
          if (onlyMine && user && c.assignedTo !== user.id && c.assignedName !== user.name) return false;
          if (q) {
            const hay = [c.siteCode, c.siteName, c.customerName, c.location, c.assignedName, c.serviceScope, c.notes, c.remarks].join(' ').toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        })
      : [];
    const dueMonthSites = statusQ === 'open' && typeQ === 'all'
      ? amcContracts.filter((c) => {
          if (!amcSiteDueThisMonth(c, todayIso)) return false;
          if (amcOpenTasksForSite(c).length > 0) return false;
          if (onlyMine && user && c.assignedTo !== user.id && c.assignedName !== user.name) return false;
          if (q) {
            const hay = [c.siteCode, c.siteName, c.customerName, c.location, c.assignedName, c.serviceScope, c.notes, c.remarks].join(' ').toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        })
      : [];
    const totalShown = filtered.length + overdueScheduleSites.length + dueMonthSites.length;
    const hasTaskFilter = statusQ !== 'all' || typeQ !== 'all' || onlyMine || Boolean(q);
    if (!totalShown) {
      const emptyMsg = statusQ === 'overdue' && !q && typeQ === 'all' && !onlyMine
        ? 'No overdue visits or cleanings right now — all scheduled dates are on track.'
        : (amcTasks.length ? 'No visits or cleanings match your current filter.' : 'No scheduled visits or cleanings yet. Use + Assign Visit / Cleaning to dispatch an engineer.');
      wrap.innerHTML = '<div class="empty">' + escapeHtml(emptyMsg) +
        (hasTaskFilter && amcTasks.length ? ' <button type="button" class="btn btn-secondary btn-sm" data-amc-reset-tasks="1" style="margin-left:8px;">Show all visits</button>' : '') +
      '</div>';
      wrap.querySelector('[data-amc-reset-tasks]')?.addEventListener('click', () => {
        if ($('amcTaskSearch')) $('amcTaskSearch').value = '';
        if ($('amcTaskFilterType')) $('amcTaskFilterType').value = 'all';
        if ($('amcTaskFilterStatus')) $('amcTaskFilterStatus').value = 'all';
        if ($('amcTaskOnlyMine') && (canAmcSitesWrite() || canAmcTasksAssign() || isOwnerOrAdmin())) {
          $('amcTaskOnlyMine').checked = false;
        }
        renderAmcTasks();
      });
      return;
    }
    const canAssign = canAmcTasksAssign();
    const canOwnerDelete = isOwnerOrAdmin();
    const canSiteWrite = canAmcSitesWrite();
    const kebabIcon = '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="8" cy="3" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="8" cy="13" r="1.4"/></svg>';
    let bannerHtml = '';
    if (statusQ === 'overdue') {
      const siteLabels = [];
      const seenSite = new Set();
      filtered.forEach((t) => {
        const lbl = (t.siteCode ? t.siteCode + ' · ' : '') + (t.siteName || t.customerName || 'Site');
        if (!seenSite.has(lbl)) { seenSite.add(lbl); siteLabels.push(lbl); }
      });
      overdueScheduleSites.forEach((c) => {
        const lbl = (c.siteCode ? c.siteCode + ' · ' : '') + (c.siteName || c.customerName || 'Site');
        if (!seenSite.has(lbl)) { seenSite.add(lbl); siteLabels.push(lbl); }
      });
      const sitePreview = siteLabels.slice(0, 3).join(', ') + (siteLabels.length > 3 ? ' +' + (siteLabels.length - 3) + ' more' : '');
      bannerHtml = '<div class="amc-overdue-filter-bar" role="status">' +
        '<div class="amc-overdue-filter-copy">' +
          '<span class="amc-overdue-pill">Alert</span>' +
          '<span><strong>' + totalShown + ' overdue ' + (totalShown === 1 ? 'visit' : 'visits') + '</strong> past scheduled date' +
            (sitePreview ? ' — ' + escapeHtml(sitePreview) : '') + '</span>' +
        '</div>' +
        '<div class="amc-overdue-filter-actions">' +
          '<button type="button" class="btn btn-secondary btn-sm" data-amc-overdue-sites="1">Affected sites (' + seenSite.size + ')</button>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-amc-reset-tasks="1">Show all visits</button>' +
        '</div>' +
      '</div>';
    } else if (hasTaskFilter) {
      const parts = [];
      if (statusQ === 'open') parts.push('Open visits');
      else if (statusQ !== 'all') parts.push('Status: ' + statusQ);
      if (typeQ !== 'all') parts.push('Type: ' + typeQ);
      if (onlyMine) parts.push('My tasks');
      if (q) parts.push('Search: "' + q + '"');
      bannerHtml = '<div class="amc-info-filter-bar" role="status">' +
        '<div class="amc-overdue-filter-copy">' +
          '<strong>Showing ' + totalShown + ' of ' + amcTasks.length + ' ' + (amcTasks.length === 1 ? 'visit' : 'visits') + '</strong>' +
          '<span class="muted">· ' + escapeHtml(parts.join(' · ')) + '</span>' +
        '</div>' +
        '<div class="amc-overdue-filter-actions">' +
          '<button type="button" class="btn btn-secondary btn-sm" data-amc-reset-tasks="1">Show all visits</button>' +
        '</div>' +
      '</div>';
    }
    const taskCardsHtml = filtered.map((t) => {
      const taskType = t.type || t.taskType || 'Visit';
      const plannedDate = t.scheduledDate || t.plannedDate || '';
      const dueDate = t.dueDate || plannedDate;
      const durationDays = Math.max(1, Number(t.durationDays) || 1);
      const taskEntries = entriesByTask.get(t.id) || [];
      const photoTotal = taskEntries.reduce((n, e) => n + amcEntryPhotoCount(e), 0);
      const isOverdue = amcTaskIsOverdue(t, todayIso);
      const daysLate = isOverdue ? amcDaysOverdue(dueDate, todayIso) : 0;
      const overdueLabel = daysLate > 0 ? ('Overdue · ' + daysLate + 'd late') : 'Overdue';
      const actAllowed = amcCanActOnTask(t);
      const statusCls = t.status === 'Done' ? 'accepted' : t.status === 'Hold' ? 'rejected' : t.status === 'In progress' ? 'sent' : 'ready';
      const btns = [];
      if (actAllowed && t.status === 'Scheduled') {
        btns.push('<button type="button" class="btn btn-primary btn-sm" data-task-act="start" data-id="' + escapeHtml(t.id) + '">Start Work</button>');
      }
      if (actAllowed && t.status === 'In progress') {
        btns.push('<button type="button" class="btn btn-secondary btn-sm" data-task-act="hold" data-id="' + escapeHtml(t.id) + '">Hold</button>');
        btns.push('<button type="button" class="btn btn-primary btn-sm" data-task-act="complete" data-id="' + escapeHtml(t.id) + '">Complete + Photos</button>');
      }
      if (actAllowed && t.status === 'Hold') {
        btns.push('<button type="button" class="btn btn-primary btn-sm" data-task-act="resume" data-id="' + escapeHtml(t.id) + '">Resume Work</button>');
      }
      if (taskEntries.length) {
        btns.push('<button type="button" class="btn btn-secondary btn-sm" data-task-act="view" data-id="' + escapeHtml(t.id) + '">Work &amp; Photos (' + photoTotal + ')</button>');
      }
      if (t.status === 'Done') {
        btns.push('<button type="button" class="btn btn-secondary btn-sm" data-task-act="report" data-id="' + escapeHtml(t.id) + '" data-site-id="' + escapeHtml(t.siteId) + '">Customer Report</button>');
      }
      if (canAssign) {
        btns.push('<button type="button" class="btn btn-ghost btn-sm" data-task-act="edit" data-id="' + escapeHtml(t.id) + '">Edit</button>');
      }
      const menuItems = [];
      if (canAssign) {
        menuItems.push('<button type="button" class="amc-kebab-item" data-task-act="edit" data-id="' + escapeHtml(t.id) + '">Edit task &amp; schedule</button>');
      }
      if (taskEntries.length) {
        menuItems.push('<button type="button" class="amc-kebab-item" data-task-act="view" data-id="' + escapeHtml(t.id) + '">Work &amp; Photos (' + photoTotal + ')</button>');
      }
      if (t.status === 'Done' || taskEntries.length) {
        menuItems.push('<button type="button" class="amc-kebab-item" data-task-act="report" data-id="' + escapeHtml(t.id) + '" data-site-id="' + escapeHtml(t.siteId) + '">Customer Report</button>');
      }
      if (canAssign) {
        menuItems.push('<button type="button" class="amc-kebab-item" data-task-act="schedule-next" data-id="' + escapeHtml(t.id) + '" data-site-id="' + escapeHtml(t.siteId) + '">Schedule follow-up</button>');
      }
      if (canAssign && t.status === 'Done') {
        menuItems.push('<button type="button" class="amc-kebab-item" data-task-act="reopen" data-id="' + escapeHtml(t.id) + '">Reopen task</button>');
      }
      if (canOwnerDelete) {
        if (menuItems.length) menuItems.push('<div class="amc-kebab-sep" role="separator"></div>');
        menuItems.push('<button type="button" class="amc-kebab-item is-danger" data-task-act="delete" data-id="' + escapeHtml(t.id) + '">Delete</button>');
      }
      const kebabHtml = menuItems.length ? (
        '<div class="amc-kebab-wrap amc-task-kebab">' +
          '<button type="button" class="amc-kebab-btn" aria-label="Task options" aria-expanded="false">' + kebabIcon + '</button>' +
          '<div class="amc-kebab-menu" hidden>' + menuItems.join('') + '</div>' +
        '</div>'
      ) : '';
      return '<article class="amc-task-card' + (isOverdue ? ' is-overdue' : '') + '" data-task-id="' + escapeHtml(t.id) + '">' +
        '<div class="amc-task-head">' +
          '<div>' +
            (t.siteCode ? '<span class="amc-code-chip">' + escapeHtml(t.siteCode) + '</span> ' : '') +
            '<strong>' + escapeHtml(t.siteName || t.customerName || 'Site') + '</strong>' +
            (t.customerName && t.siteName && t.customerName !== t.siteName ? ' <span class="muted micro">· ' + escapeHtml(t.customerName) + '</span>' : '') +
            (t.location ? ' <span class="muted micro">· ' + escapeHtml(t.location) + '</span>' : '') +
          '</div>' +
          '<div class="amc-task-badges">' +
            '<span class="badge">' + escapeHtml(taskType) + '</span>' +
            '<span class="badge ' + statusCls + '">' + escapeHtml(t.status) + '</span>' +
            amcTaskVisibilityBadgeHtml(t) +
            (isOverdue ? '<span class="amc-overdue-pill">' + escapeHtml(overdueLabel) + '</span>' : '') +
            kebabHtml +
          '</div>' +
        '</div>' +
        '<div class="amc-task-meta">' +
          '<span>Planned: <strong>' + escapeHtml(plannedDate || '—') + '</strong>' +
            (dueDate && dueDate > plannedDate
              ? ' → Last date: <strong>' + escapeHtml(dueDate) + '</strong> <span class="amc-dur-badge">' + durationDays + 'd window</span>'
              : ' <span class="muted micro">(Same day)</span>') +
          '</span>' +
          '<span>Engineer: <strong>' + escapeHtml(t.assignedName || 'Unassigned') + '</strong></span>' +
          (t.phone ? '<span>Phone: <a href="tel:' + escapeHtml(t.phone) + '">' + escapeHtml(t.phone) + '</a></span>' : '') +
          (t.completedAt ? '<span>Completed: <strong>' + escapeHtml(t.completedAt.slice(0, 10)) + '</strong></span>' : '') +
        '</div>' +
        (t.holdReason ? '<div class="amc-hold-banner">Hold reason: ' + escapeHtml(t.holdReason) + '</div>' : '') +
        (t.notes ? '<p class="micro muted" style="margin:6px 0 0;">' + escapeHtml(t.notes) + '</p>' : '') +
        '<div class="amc-task-actions">' + btns.join('') + '</div>' +
      '</article>';
    }).join('');
    const siteCardsHtml = overdueScheduleSites.map((c) => {
      const daysLate = amcDaysOverdue(c.nextServiceAt, todayIso);
      const overdueLabel = daysLate > 0 ? ('Overdue · ' + daysLate + 'd late') : 'Overdue';
      const siteBtns = [];
      if (canAssign) {
        siteBtns.push('<button type="button" class="btn btn-primary btn-sm" data-overdue-site-act="assign" data-site-id="' + escapeHtml(c.id) + '">Assign Visit / Cleaning</button>');
      }
      if (canSiteWrite) {
        siteBtns.push('<button type="button" class="btn btn-secondary btn-sm" data-overdue-site-act="edit-site" data-site-id="' + escapeHtml(c.id) + '">Edit Schedule</button>');
      }
      siteBtns.push('<button type="button" class="btn btn-ghost btn-sm" data-overdue-site-act="open-site" data-site-code="' + escapeHtml(c.siteCode || c.siteName || '') + '">View in Site Master</button>');
      return '<article class="amc-task-card is-overdue is-site-schedule" data-overdue-site-id="' + escapeHtml(c.id) + '">' +
        '<div class="amc-task-head">' +
          '<div>' +
            (c.siteCode ? '<span class="amc-code-chip">' + escapeHtml(c.siteCode) + '</span> ' : '') +
            '<strong>' + escapeHtml(c.siteName || c.customerName || 'Site') + '</strong>' +
            (c.customerName && c.siteName && c.customerName !== c.siteName ? ' <span class="muted micro">· ' + escapeHtml(c.customerName) + '</span>' : '') +
            (c.location ? ' <span class="muted micro">· ' + escapeHtml(c.location) + '</span>' : '') +
          '</div>' +
          '<div class="amc-task-badges">' +
            '<span class="badge">Next Service Due</span>' +
            '<span class="badge ready">' + escapeHtml(c.amcStatus || 'Active') + '</span>' +
            '<span class="amc-overdue-pill">' + escapeHtml(overdueLabel) + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="amc-task-meta">' +
          '<span>Next service date: <strong>' + escapeHtml(c.nextServiceAt || '—') + '</strong></span>' +
          '<span>Assigned: <strong>' + escapeHtml(c.assignedName || 'Unassigned') + '</strong></span>' +
          (c.serviceScope ? '<span>Scope: <strong>' + escapeHtml(c.serviceScope) + '</strong></span>' : '') +
        '</div>' +
        '<p class="micro muted" style="margin:4px 0 0;">Site service date has passed without an open field task dispatched yet.</p>' +
        '<div class="amc-task-actions">' + siteBtns.join('') + '</div>' +
      '</article>';
    }).join('');
    const dueMonthCardsHtml = dueMonthSites.map((c) => {
      const siteBtns = [];
      if (canAssign) {
        siteBtns.push('<button type="button" class="btn btn-primary btn-sm" data-overdue-site-act="assign" data-site-id="' + escapeHtml(c.id) + '">Assign Visit / Cleaning</button>');
      }
      if (canSiteWrite) {
        siteBtns.push('<button type="button" class="btn btn-secondary btn-sm" data-overdue-site-act="edit-site" data-site-id="' + escapeHtml(c.id) + '">Edit Schedule</button>');
      }
      siteBtns.push('<button type="button" class="btn btn-ghost btn-sm" data-overdue-site-act="open-site-due" data-site-code="' + escapeHtml(c.siteCode || c.siteName || '') + '">View in Site Master</button>');
      return '<article class="amc-task-card is-site-schedule" data-due-site-id="' + escapeHtml(c.id) + '">' +
        '<div class="amc-task-head">' +
          '<div>' +
            (c.siteCode ? '<span class="amc-code-chip">' + escapeHtml(c.siteCode) + '</span> ' : '') +
            '<strong>' + escapeHtml(c.siteName || c.customerName || 'Site') + '</strong>' +
            (c.customerName && c.siteName && c.customerName !== c.siteName ? ' <span class="muted micro">· ' + escapeHtml(c.customerName) + '</span>' : '') +
            (c.location ? ' <span class="muted micro">· ' + escapeHtml(c.location) + '</span>' : '') +
          '</div>' +
          '<div class="amc-task-badges">' +
            '<span class="badge">Due This Month</span>' +
            '<span class="badge ready">' + escapeHtml(c.amcStatus || 'Active') + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="amc-task-meta">' +
          '<span>Next service date: <strong>' + escapeHtml(c.nextServiceAt || '—') + '</strong></span>' +
          '<span>Assigned: <strong>' + escapeHtml(c.assignedName || 'Unassigned') + '</strong></span>' +
          (c.serviceScope ? '<span>Scope: <strong>' + escapeHtml(c.serviceScope) + '</strong></span>' : '') +
        '</div>' +
        '<p class="micro muted" style="margin:4px 0 0;">Service is due this month — assign an engineer to schedule field work.</p>' +
        '<div class="amc-task-actions">' + siteBtns.join('') + '</div>' +
      '</article>';
    }).join('');
    wrap.innerHTML = bannerHtml + taskCardsHtml + siteCardsHtml + dueMonthCardsHtml;
    wrap.querySelectorAll('[data-task-act]').forEach((b) => b.addEventListener('click', (ev) => {
      closeAmcPopovers();
      onAmcTaskAction(ev);
    }));
    wrap.querySelectorAll('[data-amc-reset-tasks]').forEach((b) => b.addEventListener('click', () => {
      if ($('amcTaskSearch')) $('amcTaskSearch').value = '';
      if ($('amcTaskFilterType')) $('amcTaskFilterType').value = 'all';
      if ($('amcTaskFilterStatus')) $('amcTaskFilterStatus').value = 'all';
      if ($('amcTaskOnlyMine') && (canAmcSitesWrite() || canAmcTasksAssign() || isOwnerOrAdmin())) {
        $('amcTaskOnlyMine').checked = false;
      }
      renderAmcTasks();
    }));
    wrap.querySelectorAll('[data-amc-overdue-sites]').forEach((b) => b.addEventListener('click', () => {
      if ($('amcSearch')) $('amcSearch').value = '';
      if ($('amcFilterAmc')) $('amcFilterAmc').value = 'all';
      if ($('amcFilterSubsidy')) $('amcFilterSubsidy').value = 'all';
      if ($('amcFilterStatus')) $('amcFilterStatus').value = 'overdue';
      switchAmcTab('sites');
      renderAmcTable();
    }));
    wrap.querySelectorAll('[data-overdue-site-act]').forEach((b) => b.addEventListener('click', () => {
      const act = b.getAttribute('data-overdue-site-act');
      const siteId = b.getAttribute('data-site-id');
      const site = amcContracts.find((s) => s.id === siteId);
      if (act === 'assign' && siteId) {
        openAmcTaskDialog(null, siteId);
      } else if (act === 'edit-site' && site) {
        openAmcDialog(site);
      } else if (act === 'open-site') {
        if ($('amcSearch')) $('amcSearch').value = b.getAttribute('data-site-code') || '';
        if ($('amcFilterAmc')) $('amcFilterAmc').value = 'all';
        if ($('amcFilterSubsidy')) $('amcFilterSubsidy').value = 'all';
        if ($('amcFilterStatus')) $('amcFilterStatus').value = 'overdue';
        switchAmcTab('sites');
        renderAmcTable();
      } else if (act === 'open-site-due') {
        if ($('amcSearch')) $('amcSearch').value = b.getAttribute('data-site-code') || '';
        if ($('amcFilterAmc')) $('amcFilterAmc').value = 'all';
        if ($('amcFilterSubsidy')) $('amcFilterSubsidy').value = 'all';
        if ($('amcFilterStatus')) $('amcFilterStatus').value = 'all';
        switchAmcTab('sites');
        renderAmcTable();
      }
    }));
    wrap.querySelectorAll('.amc-kebab-btn').forEach((btn) => btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const menu = btn.parentElement && btn.parentElement.querySelector('.amc-kebab-menu');
      if (!menu) return;
      const wasHidden = menu.hidden;
      closeAmcPopovers(wasHidden ? menu : null);
      menu.hidden = !wasHidden;
      btn.setAttribute('aria-expanded', String(wasHidden));
      const card = btn.closest('.amc-task-card');
      if (card) card.classList.toggle('is-popover-open', wasHidden);
    }));
  }

  function renderAmcOverview() {
    const queueEl = $('amcOverviewQueue');
    const covEl = $('amcOverviewCoverage');
    const todayIso = amcTodayIso();
    const open = amcTasks.filter((t) => t.status !== 'Done').slice(0, 12);
    if ($('amcQueueCount')) $('amcQueueCount').textContent = open.length + ' open';
    if (queueEl) {
      queueEl.innerHTML = open.length ? open.map((t) => {
        const taskType = t.type || t.taskType || 'Visit';
        const plannedDate = t.scheduledDate || t.plannedDate || '';
        const overdue = amcTaskIsOverdue(t, todayIso);
        return '<div class="amc-overview-row">' +
          '<div><strong>' + escapeHtml((t.siteCode ? t.siteCode + ' · ' : '') + (t.siteName || t.customerName)) + '</strong>' +
            '<div class="micro muted">' + escapeHtml(taskType + ' · ' + (plannedDate || 'No date') + ' · ' + (t.assignedName || 'Unassigned')) + (overdue ? ' · OVERDUE' : '') + '</div></div>' +
          '<button type="button" class="btn btn-secondary btn-sm" data-jump-task="' + escapeHtml(t.id) + '">' + escapeHtml(overdue ? 'Overdue' : t.status) + '</button>' +
        '</div>';
      }).join('') : '<p class="muted micro">All scheduled tasks are complete! Assign a new visit or cleaning anytime.</p>';
      queueEl.querySelectorAll('[data-jump-task]').forEach((b) => b.addEventListener('click', () => {
        const tid = b.getAttribute('data-jump-task');
        if ($('amcTaskSearch')) $('amcTaskSearch').value = '';
        if ($('amcTaskFilterType')) $('amcTaskFilterType').value = 'all';
        if ($('amcTaskFilterStatus')) $('amcTaskFilterStatus').value = 'open';
        if ($('amcTaskOnlyMine') && (canAmcSitesWrite() || canAmcTasksAssign() || isOwnerOrAdmin())) {
          $('amcTaskOnlyMine').checked = false;
        }
        switchAmcTab('tasks');
        renderAmcTasks();
        const card = tid ? document.querySelector('[data-task-id="' + CSS.escape(tid) + '"]') : null;
        if (card) {
          card.scrollIntoView({ behavior: 'smooth', block: 'center' });
          card.classList.add('amc-card-flash');
          setTimeout(() => card.classList.remove('amc-card-flash'), 1600);
        }
      }));
    }
    const s = amcSummary || {};
    if ($('amcCoveragePill')) $('amcCoveragePill').textContent = String(amcContracts.length) + ' sites';
    if (covEl) {
      const verifyCnt = s.needsVerification != null
        ? Number(s.needsVerification)
        : amcContracts.filter((c) => (c.amcStatus || amcLabelFromLifecycle(c.status)) === 'Needs verification').length;
      const activeMissingCnt = s.missingActiveDetails != null
        ? Number(s.missingActiveDetails)
        : amcContracts.filter((c) => amcSiteIsActiveOrVerify(c) && amcSiteHasMissingDetails(c)).length;
      const allMissingCnt = s.missingDetails != null
        ? Number(s.missingDetails)
        : amcContracts.filter((c) => amcSiteHasMissingDetails(c)).length;
      const rows = [
        { label: 'Active AMC Sites', count: s.active != null ? s.active : (s.activeAmc || 0), filter: 'Active', unit: 'sites' },
        { label: 'Needs Verification (Pending AMC)', count: verifyCnt, filter: 'Needs verification', unit: 'sites' },
        ...(Number(s.overdueVisits || 0) > 0
          ? [{ label: 'Overdue Visits & Cleanings', count: Number(s.overdueVisits), action: 'overdue', unit: 'overdue' }]
          : []),
        { label: 'Active / Pending Missing Details', count: activeMissingCnt, filter: 'missing_active', unit: 'sites' },
        { label: 'No AMC Yet (Upsell Pipeline)', count: s.noAmc || 0, filter: 'No AMC', unit: 'sites' },
        { label: 'All Sites Missing Phone / kW / Scope', count: allMissingCnt, filter: 'missing', unit: 'sites' }
      ];
      covEl.innerHTML = rows.map((r) => (
        '<div class="amc-overview-row">' +
          '<span>' + escapeHtml(r.label) + '</span>' +
          (r.action === 'overdue'
            ? '<button type="button" class="btn btn-secondary btn-sm" data-jump-amc-overdue="1">' + escapeHtml(String(r.count) + ' ' + r.unit + ' →') + '</button>'
            : '<button type="button" class="btn btn-secondary btn-sm" data-jump-amc-filter="' + escapeHtml(r.filter) + '">' + escapeHtml(String(r.count) + ' ' + r.unit + ' →') + '</button>') +
        '</div>'
      )).join('');
      covEl.querySelectorAll('[data-jump-amc-overdue]').forEach((b) => b.addEventListener('click', () => {
        openAmcOverdueView('');
      }));
      covEl.querySelectorAll('[data-jump-amc-filter]').forEach((b) => b.addEventListener('click', () => {
        const f = b.getAttribute('data-jump-amc-filter');
        if ($('amcSearch')) $('amcSearch').value = '';
        if ($('amcFilterSubsidy')) $('amcFilterSubsidy').value = 'all';
        if ($('amcFilterStatus')) $('amcFilterStatus').value = 'all';
        if ($('amcFilterAmc')) $('amcFilterAmc').value = f || 'all';
        switchAmcTab('sites');
        renderAmcTable();
      }));
    }
  }

  function renderAmcReportsAndAudit() {
    const sel = $('amcReportSiteSelect');
    if (sel) {
      const cur = sel.value;
      sel.innerHTML = amcContracts.map((s) => (
        '<option value="' + escapeHtml(s.id) + '">' +
          escapeHtml((s.siteCode ? s.siteCode + ' · ' : '') + (s.siteName || s.customerName) + (s.amcStatus ? ' (' + s.amcStatus + ')' : '')) +
        '</option>'
      )).join('');
      if (cur && amcContracts.some((s) => s.id === cur)) sel.value = cur;
    }
    const workEl = $('amcWorkLogBody');
    if ($('amcWorkCountPill')) $('amcWorkCountPill').textContent = amcWorkEntries.length + ' entries';
    if (workEl) {
      const recent = amcWorkEntries.slice(0, 25);
      workEl.innerHTML = recent.length ? recent.map((w) => {
        const site = amcContracts.find((s) => s.id === w.siteId);
        const photoTotal = amcEntryPhotoCount(w);
        const photosHtml = (w.photos && w.photos.length)
          ? '<div class="amc-log-photos">' + w.photos.map((p) => (
              '<a href="' + escapeHtml(p.dataUrl) + '" target="_blank" rel="noopener" title="' + escapeHtml((p.label || 'Photo') + ' ' + (p.caption || '')) + '">' +
                '<img src="' + escapeHtml(p.dataUrl) + '" alt="' + escapeHtml(p.label || 'Site photo') + '" loading="lazy" />' +
              '</a>'
            )).join('') + '</div>'
          : (photoTotal
            ? '<button type="button" class="btn btn-ghost btn-sm" data-work-photos="' + escapeHtml(w.id) + '">Show ' + photoTotal + ' photo' + (photoTotal === 1 ? '' : 's') + '</button>'
            : '');
        return '<div class="amc-work-entry">' +
          '<div class="amc-work-entry-head">' +
            '<strong>' + escapeHtml(site ? ((site.siteCode ? site.siteCode + ' · ' : '') + (site.siteName || site.customerName)) : (w.siteName || w.siteId)) + '</strong>' +
            '<span class="badge">' + escapeHtml(String(w.action || w.kind || 'Complete')) + '</span>' +
          '</div>' +
          '<div class="micro muted">' + escapeHtml((w.workDate || String(w.at || '').slice(0, 10)) + ' · By ' + (w.byName || w.createdByName || 'Engineer')) + '</div>' +
          (w.note ? '<div class="micro" style="margin-top:4px;">' + escapeHtml(w.note) + '</div>' : '') +
          photosHtml +
        '</div>';
      }).join('') : '<p class="muted micro">No field work logged yet.</p>';
      workEl.querySelectorAll('[data-work-photos]').forEach((b) => b.addEventListener('click', async () => {
        const entryId = b.getAttribute('data-work-photos');
        b.disabled = true;
        b.textContent = 'Loading photos…';
        try {
          const res = await api.getAmcEntryPhotos([entryId]);
          const full = (res && Array.isArray(res.workEntries) ? res.workEntries : []).find((e) => e.id === entryId);
          if (!full) { b.disabled = false; b.textContent = 'No photos'; return; }
          amcWorkEntries = amcWorkEntries.map((e) => (e.id === entryId ? full : e));
          renderAmcReportsAndAudit();
        } catch (_) {
          b.disabled = false;
          b.textContent = 'Retry photos';
        }
      }));
    }
    const auditEl = $('amcAuditBody');
    if ($('amcAuditCountPill')) $('amcAuditCountPill').textContent = amcAuditLogs.length + ' events';
    if (auditEl) {
      auditEl.innerHTML = amcAuditLogs.length ? amcAuditLogs.slice(0, 80).map((a) => (
        '<tr>' +
          '<td class="micro">' + escapeHtml(String(a.at || a.createdAt || '').replace('T', ' ').slice(0, 16)) + '</td>' +
          '<td class="micro"><strong>' + escapeHtml(a.byName || a.actorName || 'User') + '</strong>' + ((a.byRole || a.actorRole) ? '<div class="muted">' + escapeHtml(a.byRole || a.actorRole) + '</div>' : '') + '</td>' +
          '<td class="micro">' + escapeHtml(a.entity || a.entityLabel || a.entityType || '—') + '</td>' +
          '<td class="micro"><div>' + escapeHtml(a.summary || a.action || '') + '</div>' + (a.details ? '<div class="muted">' + escapeHtml(a.details) + '</div>' : '') + '</td>' +
        '</tr>'
      )).join('') : '<tr><td colspan="4" class="empty">No audit events recorded yet.</td></tr>';
    }
  }

  async function checkAmcExcelStatus(forceCheck = false) {
    if (amcSyncInFlight || amcExcelCheckInFlight) return null;
    if (!amcExcelSync || !amcExcelSync.configured) return null;
    if (!forceCheck && Date.now() - amcLastRemoteCheckAt < 5000) return amcExcelSync;
    amcExcelCheckInFlight = true;
    renderAmcExcelState();
    try {
      const st = await api.getAmcExcelStatus(true);
      amcLastRemoteCheckAt = Date.now();
      if (st && st.excelSync) amcExcelSync = st.excelSync;
      if (st && st.autoPulled) {
        await refreshAmcPanel(true);
        if (st.autoPulledSummary) toast('Auto-synced from Excel: ' + st.autoPulledSummary, 'ok');
      }
      return amcExcelSync;
    } catch (_) {
      return null;
    } finally {
      amcExcelCheckInFlight = false;
      renderAmcExcelState();
    }
  }

  function scheduleAmcPostMutationRefresh(resetAttempts = false) {
    if (resetAttempts) amcPostMutationAttempt = 0;
    if (amcPostMutationTimer) clearTimeout(amcPostMutationTimer);
    const delayMs = amcPostMutationAttempt === 0 ? 2500 : 4500;
    amcPostMutationTimer = setTimeout(async () => {
      amcPostMutationTimer = null;
      if (document.hidden || !$('panel-amc')?.classList.contains('on')) return;
      amcPostMutationAttempt += 1;
      const st = await checkAmcExcelStatus(true);
      if (st && st.dashboardChanged && !st.lastError && amcPostMutationAttempt < 2) {
        scheduleAmcPostMutationRefresh(false);
      } else {
        amcPostMutationAttempt = 0;
      }
    }, delayMs);
  }

  async function refreshAmcPanel(skipAutoCheck = false, opts = {}) {
    const body = $('amcTableBody');
    const reqId = ++amcLoadReq;
    try {
      const listParams = (opts && opts.fresh) ? { fresh: true } : { skipSync: '1' };
      const r = await api.listAmc(listParams);
      if (reqId !== amcLoadReq) return;
      amcLoadedOnce = true;
      amcContracts = Array.isArray(r && r.contracts) ? r.contracts : [];
      amcTasks = Array.isArray(r && r.tasks) ? r.tasks : [];
      amcWorkEntries = Array.isArray(r && r.workEntries) ? r.workEntries : [];
      amcAuditLogs = Array.isArray(r && r.auditLogs) ? r.auditLogs : [];
      if (Array.isArray(r && r.engineers)) amcEngineers = r.engineers;
      amcSummary = (r && r.summary) || amcSummary;
      if (r && r.excelSync) amcExcelSync = r.excelSync;
      amcDrivePhotos = (r && r.drivePhotos) || null;
      renderAmcDrivePhotos();
      if (!amcTabInitialized) {
        amcTabInitialized = true;
        const fieldWorkerOnly = canAmcWorkRecord() && !canAmcSitesWrite() && !canAmcTasksAssign();
        if (fieldWorkerOnly) {
          if ($('amcTaskOnlyMine')) $('amcTaskOnlyMine').checked = true;
          switchAmcTab('tasks');
        }
      }
      renderAmcSummary(amcSummary);
      if (window.QSDashHome && typeof window.QSDashHome.paint === 'function') window.QSDashHome.paint();
      renderAmcExcelState();
      renderAmcTable();
      renderAmcTasks();
      renderAmcOverview();
      renderAmcReportsAndAudit();
      if (amcExcelSync && !amcExcelSync.dashboardChanged) amcPostMutationAttempt = 0;
      if (!skipAutoCheck && amcExcelSync && amcExcelSync.configured) {
        checkAmcExcelStatus(false);
        if (amcExcelSync.dashboardChanged && !amcExcelSync.lastError) scheduleAmcPostMutationRefresh(true);
      }
    } catch (err) {
      if (reqId !== amcLoadReq) return;
      if (body) body.innerHTML = '<tr><td colspan="8" class="empty">' + escapeHtml(err.message || 'Could not load AMC sites') + '</td></tr>';
    }
  }

  function fillAmcProposalSelect(selectedId) {
    const sel = $('amcProposal');
    if (!sel) return;
    sel.innerHTML = '<option value="">None — standalone plant</option>' +
      allProposals.map((p) => (
        '<option value="' + escapeHtml(p.id) + '"' + (p.id === selectedId ? ' selected' : '') + '>' +
          escapeHtml((p.customer || 'Untitled') + (p.ref ? ' · ' + p.ref : '') + (p.capacity ? ' (' + p.capacity + ' kWp)' : '')) +
        '</option>'
      )).join('');
  }

  async function fillMemberDropdown(sel, assignedTo, assignedName) {
    if (!sel) return;
    const pool = amcEngineers.length ? amcEngineers : teamMembers;
    if (!pool.length) {
      try {
        const res = await api.listTeam();
        if (res && Array.isArray(res.members)) teamMembers = res.members;
      } catch (_) {}
    }
    const members = amcEngineers.length ? amcEngineers : teamMembers;
    const opts = ['<option value="">— Unassigned —</option>'];
    const seen = new Set();
    members.forEach((m) => {
      if (!m || !m.id || seen.has(m.id)) return;
      seen.add(m.id);
      const label = (m.name || 'Member') + (m.department ? ' (' + m.department + ')' : '');
      opts.push('<option value="' + escapeHtml(m.id) + '" data-name="' + escapeHtml(m.name || '') + '"' + (m.id === assignedTo ? ' selected' : '') + '>' + escapeHtml(label) + '</option>');
    });
    if (assignedName && (!assignedTo || !seen.has(assignedTo))) {
      opts.push('<option value="' + escapeHtml(assignedTo || '') + '" data-name="' + escapeHtml(assignedName) + '" selected>' + escapeHtml(assignedName) + '</option>');
    }
    sel.innerHTML = opts.join('');
    if (!assignedTo && assignedName) {
      const match = members.find((m) => m.name === assignedName);
      if (match) sel.value = match.id;
    }
  }

  function amcLifecycleFromLabel(amcLbl) {
    const v = String(amcLbl || '').trim();
    if (v === 'Active') return 'active';
    if (v === 'Expired') return 'expired';
    if (v === 'Needs verification') return 'pending_renewal';
    if (v === 'Paused' || v === 'No AMC') return 'paused';
    return 'active';
  }

  function amcLabelFromLifecycle(statusCode) {
    const v = String(statusCode || '').trim();
    if (v === 'active') return 'Active';
    if (v === 'expired' || v === 'completed') return 'Expired';
    if (v === 'pending_renewal') return 'Needs verification';
    if (v === 'paused') return 'Paused';
    return 'Active';
  }

  async function openAmcDialog(contract) {
    const dlg = $('amcDialog');
    if (!dlg) return;
    editingAmcId = contract ? contract.id : null;
    amcNextManual = Boolean(contract && contract.nextServiceAt);
    if ($('amcDialogTitle')) $('amcDialogTitle').textContent = contract ? 'Edit AMC Site / Contract' : 'Add AMC Site / Contract';
    fillAmcProposalSelect(contract ? contract.proposalId : '');
    if ($('amcSiteCode')) $('amcSiteCode').value = contract ? (contract.siteCode || '') : '';
    if ($('amcCustomer')) $('amcCustomer').value = contract ? (contract.customerName || '') : '';
    if ($('amcSite')) $('amcSite').value = contract ? (contract.siteName || '') : '';
    if ($('amcPhone')) $('amcPhone').value = contract ? (contract.phone || '') : '';
    if ($('amcLocation')) $('amcLocation').value = contract ? (contract.location || '') : '';
    if ($('amcCapacity')) $('amcCapacity').value = contract ? (contract.capacityKw || '') : '';
    if ($('amcSubsidy')) $('amcSubsidy').value = (contract && contract.subsidy) || 'Non-subsidy';
    const initialAmcStatus = contract ? (contract.amcStatus || amcLabelFromLifecycle(contract.status)) : 'Active';
    if ($('amcAmcStatus')) $('amcAmcStatus').value = initialAmcStatus;
    const initialScope = contract ? (contract.serviceScope || 'Cleaning + Visit') : 'Cleaning + Visit';
    if ($('amcServiceScope')) $('amcServiceScope').value = initialScope;
    const initialFreq = contract ? (contract.visitFreq || 'Quarterly') : 'Quarterly';
    if ($('amcVisitFreq')) $('amcVisitFreq').value = initialFreq;
    if ($('amcPlan')) $('amcPlan').value = (contract && contract.planType) || (initialScope.includes('Only visit') ? 'Preventive' : 'Comprehensive');
    if ($('amcStatus')) $('amcStatus').value = (contract && contract.status) || amcLifecycleFromLabel(initialAmcStatus);
    const today = amcTodayIso();
    const shouldPrefillDates = !contract || initialAmcStatus === 'Active';
    const startVal = contract ? (contract.startDate || (shouldPrefillDates ? today : '')) : today;
    const endVal = contract ? (contract.endDate || (shouldPrefillDates && startVal ? amcAddDaysIso(startVal, 365) : '')) : amcAddDaysIso(startVal, 365);
    const nextVal = contract ? (contract.nextServiceAt || (shouldPrefillDates && startVal ? amcSuggestNextDate(startVal, initialFreq) : '')) : amcSuggestNextDate(startVal, initialFreq);
    if ($('amcStart')) $('amcStart').value = startVal;
    if ($('amcEnd')) $('amcEnd').value = endVal;
    if ($('amcNextService')) $('amcNextService').value = nextVal;
    await fillMemberDropdown($('amcAssigned'), contract ? contract.assignedTo : '', contract ? contract.assignedName : '');
    if ($('amcNotes')) $('amcNotes').value = contract ? (contract.remarks || contract.notes || '') : '';
    if ($('amcMsg')) $('amcMsg').textContent = '';
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
  }

  async function saveAmcDialog() {
    const customerName = ($('amcCustomer') && $('amcCustomer').value || '').trim();
    const siteNameVal = ($('amcSite') && $('amcSite').value || '').trim();
    if (!customerName && !siteNameVal) {
      if ($('amcMsg')) $('amcMsg').textContent = 'Customer or Site name is required.';
      toast('Customer or Site name is required', 'err');
      $('amcCustomer')?.focus();
      return;
    }
    const assignEl = $('amcAssigned');
    const assignedTo = (assignEl && assignEl.value) || null;
    const assignedOpt = assignEl && assignEl.options && assignEl.selectedIndex >= 0 ? assignEl.options[assignEl.selectedIndex] : null;
    const assignedName = assignedOpt && assignedOpt.value !== ''
      ? (assignedOpt.getAttribute('data-name') || assignedOpt.textContent || '').trim()
      : '';
    const amcStatusVal = ($('amcAmcStatus') && $('amcAmcStatus').value) || 'Active';
    const notesVal = ($('amcNotes') && $('amcNotes').value || '').trim();
    const payload = {
      siteCode: ($('amcSiteCode') && $('amcSiteCode').value || '').trim(),
      proposalId: ($('amcProposal') && $('amcProposal').value) || null,
      customerName: customerName || siteNameVal,
      siteName: siteNameVal || customerName,
      phone: ($('amcPhone') && $('amcPhone').value || '').trim(),
      location: ($('amcLocation') && $('amcLocation').value || '').trim(),
      capacityKw: ($('amcCapacity') && $('amcCapacity').value || '').trim(),
      subsidy: ($('amcSubsidy') && $('amcSubsidy').value) || 'Non-subsidy',
      amcStatus: amcStatusVal,
      serviceScope: ($('amcServiceScope') && $('amcServiceScope').value) || 'Cleaning + Visit',
      visitFreq: ($('amcVisitFreq') && $('amcVisitFreq').value) || 'Quarterly',
      planType: ($('amcPlan') && $('amcPlan').value) || 'Comprehensive',
      status: ($('amcStatus') && $('amcStatus').value) || amcLifecycleFromLabel(amcStatusVal),
      startDate: ($('amcStart') && $('amcStart').value) || null,
      endDate: ($('amcEnd') && $('amcEnd').value) || null,
      nextServiceAt: ($('amcNextService') && $('amcNextService').value) || null,
      assignedTo,
      assignedName,
      notes: notesVal,
      remarks: notesVal
    };
    const btn = $('amcSave');
    if (btn) btn.disabled = true;
    try {
      if (editingAmcId) {
        await api.updateAmc(editingAmcId, payload);
        toast('AMC site updated', 'ok');
      } else {
        await api.createAmc(payload);
        toast('AMC site created', 'ok');
      }
      closeDialog('amcDialog');
      await refreshAmcPanel();
    } catch (err) {
      if ($('amcMsg')) $('amcMsg').textContent = err.message || 'Could not save AMC site';
      toast(err.message || 'Could not save AMC site', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function openAmcTaskDialog(task, preselectedSiteId) {
    const dlg = $('amcTaskDialog');
    if (!dlg) return;
    editingAmcTaskId = task ? task.id : null;
    if ($('amcTaskDialogTitle')) $('amcTaskDialogTitle').textContent = task ? 'Edit Visit / Cleaning Assignment' : 'Assign Visit / Cleaning';
    const siteSel = $('amcTaskSite');
    if (siteSel) {
      siteSel.innerHTML = amcContracts.length ? amcContracts.map((s) => (
        '<option value="' + escapeHtml(s.id) + '">' +
          escapeHtml((s.siteCode ? s.siteCode + ' · ' : '') + (s.siteName || s.customerName) + (s.location ? ' (' + s.location + ')' : '')) +
        '</option>'
      )).join('') : '<option value="">No sites available yet</option>';
      const targetSite = (task && task.siteId) || preselectedSiteId || (amcContracts[0] && amcContracts[0].id) || '';
      if (targetSite) siteSel.value = targetSite;
      siteSel.disabled = !!task || !amcContracts.length;
    }
    const updateTaskTypeScope = (applyDefaultEngineer = false) => {
      const sid = $('amcTaskSite') && $('amcTaskSite').value;
      const site = amcContracts.find((s) => s.id === sid);
      const onlyVisit = amcSiteIsOnlyVisit(site);
      const typeSel = $('amcTaskType');
      const hint = $('amcTaskScopeHint');
      if (typeSel) {
        const cleanOpt = Array.from(typeSel.options).find((o) => o.value === 'Cleaning');
        if (cleanOpt) cleanOpt.disabled = onlyVisit;
        if (onlyVisit) typeSel.value = 'Visit';
      }
      if (hint) {
        const parts = [];
        if (onlyVisit) {
          parts.push('Site scope is "Only visit – No cleaning". Cleaning tasks are blocked for this site.');
        } else if (site && site.visitFreq && site.visitFreq !== 'Not set') {
          parts.push('Visit frequency: ' + site.visitFreq);
        }
        if (site && site.nextServiceAt) parts.push('Next scheduled visit: ' + site.nextServiceAt);
        hint.textContent = parts.join(' · ');
      }
      if (applyDefaultEngineer && !task && site && $('amcTaskAssignee')) {
        fillMemberDropdown($('amcTaskAssignee'), site.assignedTo || '', site.assignedName || '');
      }
    };
    const startVal = (task && (task.scheduledDate || task.plannedDate)) || new Date().toISOString().slice(0, 10);
    const durVal = Math.max(1, Number((task && task.durationDays) || 1));
    const dueVal = (task && task.dueDate && task.dueDate >= startVal) ? task.dueDate : amcAddDaysIso(startVal, durVal - 1);
    if ($('amcTaskType')) $('amcTaskType').value = (task && (task.type || task.taskType)) || 'Cleaning';
    if ($('amcTaskDate')) $('amcTaskDate').value = startVal;
    if ($('amcTaskDuration')) $('amcTaskDuration').value = String(durVal);
    if ($('amcTaskDueDate')) {
      $('amcTaskDueDate').min = startVal;
      $('amcTaskDueDate').value = dueVal;
    }
    const syncDurChips = (days) => {
      document.querySelectorAll('#amcTaskDialog .amc-dur-chip').forEach((ch) => {
        ch.classList.toggle('is-active', Number(ch.getAttribute('data-dur-days')) === Number(days));
      });
    };
    syncDurChips(durVal);

    const initialSite = amcContracts.find((s) => s.id === ((task && task.siteId) || preselectedSiteId || (amcContracts[0] && amcContracts[0].id)));
    const preAssignedTo = task ? (task.assignedTo || '') : (initialSite && initialSite.assignedTo) || '';
    const preAssignedName = task ? (task.assignedName || '') : (initialSite && initialSite.assignedName) || '';
    await fillMemberDropdown($('amcTaskAssignee'), preAssignedTo, preAssignedName);

    const visMode = (task && task.visibilityMode) || 'assigned';
    const preVisibleSet = new Set(Array.isArray(task && task.visibleTo) ? task.visibleTo : (preAssignedTo ? [preAssignedTo] : []));
    if ($('amcTaskVisibility')) $('amcTaskVisibility').value = visMode;
    const renderTaskVisibleMembers = () => {
      const wrapVis = $('amcTaskVisibleWrap');
      const listVis = $('amcTaskVisibleList');
      const curMode = ($('amcTaskVisibility') && $('amcTaskVisibility').value) || 'assigned';
      if (wrapVis) wrapVis.hidden = curMode !== 'selected';
      if (!listVis) return;
      const pool = amcEngineers.length ? amcEngineers : teamMembers;
      const primaryId = ($('amcTaskAssignee') && $('amcTaskAssignee').value) || '';
      if (primaryId) preVisibleSet.add(primaryId);
      listVis.innerHTML = pool.filter((m) => m && m.id && !m.disabled && String(m.role || '').toLowerCase() !== 'viewer').map((m) => {
        const isPrimary = m.id === primaryId;
        const checked = isPrimary || preVisibleSet.has(m.id);
        return '<label class="amc-vis-check' + (checked ? ' is-checked' : '') + '">' +
          '<input type="checkbox" value="' + escapeHtml(m.id) + '"' + (checked ? ' checked' : '') + (isPrimary ? ' disabled' : '') + '>' +
          '<span>' + escapeHtml(m.name || 'Member') + (isPrimary ? ' <em>(Primary)</em>' : (m.department ? ' <em class="muted">· ' + escapeHtml(m.department) + '</em>' : '')) + '</span>' +
        '</label>';
      }).join('') || '<span class="micro muted">No active field members available.</span>';
      listVis.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
        cb.addEventListener('change', () => {
          if (cb.checked) preVisibleSet.add(cb.value);
          else preVisibleSet.delete(cb.value);
          cb.closest('.amc-vis-check')?.classList.toggle('is-checked', !!cb.checked);
        });
      });
    };
    renderTaskVisibleMembers();
    if ($('amcTaskVisibility')) $('amcTaskVisibility').onchange = renderTaskVisibleMembers;
    if ($('amcTaskAssignee')) $('amcTaskAssignee').onchange = renderTaskVisibleMembers;

    if ($('amcTaskDate')) {
      $('amcTaskDate').onchange = () => {
        const s = $('amcTaskDate').value || new Date().toISOString().slice(0, 10);
        const d = Math.max(1, Math.min(365, Math.round(Number($('amcTaskDuration') && $('amcTaskDuration').value) || 1)));
        if ($('amcTaskDueDate')) {
          $('amcTaskDueDate').min = s;
          $('amcTaskDueDate').value = amcAddDaysIso(s, d - 1);
        }
      };
    }
    if ($('amcTaskDuration')) {
      $('amcTaskDuration').oninput = () => {
        const s = ($('amcTaskDate') && $('amcTaskDate').value) || new Date().toISOString().slice(0, 10);
        const d = Math.max(1, Math.min(365, Math.round(Number($('amcTaskDuration').value) || 1)));
        if ($('amcTaskDueDate')) $('amcTaskDueDate').value = amcAddDaysIso(s, d - 1);
        syncDurChips(d);
      };
    }
    if ($('amcTaskDueDate')) {
      $('amcTaskDueDate').onchange = () => {
        const s = ($('amcTaskDate') && $('amcTaskDate').value) || new Date().toISOString().slice(0, 10);
        const due = $('amcTaskDueDate').value || s;
        if (due < s) {
          $('amcTaskDueDate').value = s;
          if ($('amcTaskDuration')) $('amcTaskDuration').value = '1';
          syncDurChips(1);
          return;
        }
        const days = Math.max(1, Math.round((Date.parse(due + 'T00:00:00Z') - Date.parse(s + 'T00:00:00Z')) / 86400000) + 1);
        if ($('amcTaskDuration')) $('amcTaskDuration').value = String(days);
        syncDurChips(days);
      };
    }
    document.querySelectorAll('#amcTaskDialog .amc-dur-chip').forEach((ch) => {
      ch.onclick = () => {
        const days = Math.max(1, Number(ch.getAttribute('data-dur-days')) || 1);
        const s = ($('amcTaskDate') && $('amcTaskDate').value) || new Date().toISOString().slice(0, 10);
        if ($('amcTaskDuration')) $('amcTaskDuration').value = String(days);
        if ($('amcTaskDueDate')) $('amcTaskDueDate').value = amcAddDaysIso(s, days - 1);
        syncDurChips(days);
      };
    });

    if ($('amcTaskStatusWrap')) $('amcTaskStatusWrap').hidden = !task;
    if ($('amcTaskStatus')) $('amcTaskStatus').value = (task && task.status) || 'Scheduled';
    if ($('amcTaskNotes')) $('amcTaskNotes').value = (task && task.notes) || '';
    if ($('amcTaskMsg')) $('amcTaskMsg').textContent = '';
    if ($('amcTaskSite')) $('amcTaskSite').onchange = () => updateTaskTypeScope(true);
    updateTaskTypeScope(false);
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
  }

  async function saveAmcTaskDialog() {
    const siteId = $('amcTaskSite') && $('amcTaskSite').value;
    if (!siteId) {
      if ($('amcTaskMsg')) $('amcTaskMsg').textContent = 'Select a solar site first.';
      return;
    }
    const assignEl = $('amcTaskAssignee');
    const assignedTo = (assignEl && assignEl.value) || '';
    const opt = assignEl && assignEl.options && assignEl.selectedIndex >= 0 ? assignEl.options[assignEl.selectedIndex] : null;
    const assignedName = opt && opt.value !== '' ? (opt.getAttribute('data-name') || opt.textContent || '').trim() : 'Unassigned';
    const plannedDate = ($('amcTaskDate') && $('amcTaskDate').value) || new Date().toISOString().slice(0, 10);
    const durationDays = Math.max(1, Math.min(365, Math.round(Number($('amcTaskDuration') && $('amcTaskDuration').value) || 1)));
    const dueDate = ($('amcTaskDueDate') && $('amcTaskDueDate').value) || amcAddDaysIso(plannedDate, durationDays - 1);
    const visibilityMode = ($('amcTaskVisibility') && $('amcTaskVisibility').value) || 'assigned';
    const visibleTo = visibilityMode === 'selected'
      ? Array.from(document.querySelectorAll('#amcTaskVisibleList input[type="checkbox"]:checked')).map((cb) => cb.value)
      : (assignedTo ? [assignedTo] : []);
    if (visibilityMode === 'selected' && !visibleTo.length) {
      if ($('amcTaskMsg')) $('amcTaskMsg').textContent = 'Select at least one team member who should see this visit.';
      return;
    }
    const payload = {
      siteId,
      taskType: ($('amcTaskType') && $('amcTaskType').value) || 'Cleaning',
      type: ($('amcTaskType') && $('amcTaskType').value) || 'Cleaning',
      plannedDate,
      scheduledDate: plannedDate,
      dueDate,
      durationDays,
      visibilityMode,
      visibleTo,
      assignedTo: assignedTo || null,
      assigneeId: assignedTo,
      assignedName,
      assigneeName: assignedName,
      notes: ($('amcTaskNotes') && $('amcTaskNotes').value || '').trim()
    };
    if (editingAmcTaskId && $('amcTaskStatus')) {
      payload.status = $('amcTaskStatus').value || 'Scheduled';
    }
    const btn = $('amcTaskSave');
    if (btn) btn.disabled = true;
    try {
      if (editingAmcTaskId) {
        await api.updateAmcTask(editingAmcTaskId, payload);
        toast('Task assignment updated', 'ok');
      } else {
        await api.createAmcTask(payload);
        toast('Visit / Cleaning assigned', 'ok');
      }
      closeDialog('amcTaskDialog');
      switchAmcTab('tasks');
      await refreshAmcPanel();
    } catch (err) {
      if ($('amcTaskMsg')) $('amcTaskMsg').textContent = err.message || 'Could not save assignment';
      toast(err.message || 'Could not save assignment', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function renderWorkingPhotoGrid() {
    const grid = $('amcWorkPhotoList');
    if (!grid) return;
    if (!workingPhotos.length) {
      grid.innerHTML = '<div class="micro muted">No photos attached yet. On mobile or desktop, attach up to 6 site/panel/inverter photos.</div>';
      return;
    }
    grid.innerHTML = workingPhotos.map((p, idx) => (
      '<div class="amc-photo-card" data-photo-idx="' + idx + '">' +
        '<img src="' + escapeHtml(p.dataUrl) + '" alt="Site photo ' + (idx + 1) + '" />' +
        '<select class="input" data-photo-label="' + idx + '" aria-label="Photo category">' +
          ['Before', 'After', 'Issue', 'Site'].map((lbl) => '<option value="' + lbl + '"' + (p.label === lbl ? ' selected' : '') + '>' + lbl + '</option>').join('') +
        '</select>' +
        '<input type="text" class="input" data-photo-cap="' + idx + '" value="' + escapeHtml(p.caption || '') + '" placeholder="Caption…" maxlength="120" />' +
        '<button type="button" class="btn btn-danger-soft btn-sm" data-photo-rm="' + idx + '">Remove</button>' +
      '</div>'
    )).join('');
    grid.querySelectorAll('[data-photo-label]').forEach((el) => el.addEventListener('change', (e) => {
      const i = Number(e.target.getAttribute('data-photo-label'));
      if (workingPhotos[i]) workingPhotos[i].label = e.target.value;
    }));
    grid.querySelectorAll('[data-photo-cap]').forEach((el) => el.addEventListener('input', (e) => {
      const i = Number(e.target.getAttribute('data-photo-cap'));
      if (workingPhotos[i]) workingPhotos[i].caption = e.target.value;
    }));
    grid.querySelectorAll('[data-photo-rm]').forEach((el) => el.addEventListener('click', (e) => {
      const i = Number(e.target.getAttribute('data-photo-rm'));
      workingPhotos.splice(i, 1);
      renderWorkingPhotoGrid();
    }));
  }

  function amcEntryPhotoCount(entry) {
    if (!entry) return 0;
    if (entry.photoCount != null) return Number(entry.photoCount) || 0;
    return Array.isArray(entry.photos) ? entry.photos.length : 0;
  }

  async function openAmcWorkDialog(task, mode) {
    const dlg = $('amcWorkDialog');
    if (!dlg || !task) return;
    workingTaskId = task.id;
    workingSiteId = task.siteId;
    workingMode = mode || 'complete';
    workingPhotos = [];
    const site = amcContracts.find((s) => s.id === task.siteId);
    const isOnlyVisit = amcSiteIsOnlyVisit(site) || (task.type || task.taskType) === 'Visit';
    const titles = {
      start: 'Start Field Work',
      hold: 'Put Task On Hold',
      resume: 'Resume Field Work',
      complete: 'Complete Work · Checklist & Photos',
      view: 'Work Timeline & Photos'
    };
    if ($('amcWorkTitle')) $('amcWorkTitle').textContent = titles[workingMode] || 'Field Work';
    if ($('amcWorkSubtitle')) {
      $('amcWorkSubtitle').textContent = (task.siteCode ? task.siteCode + ' · ' : '') + (task.siteName || task.customerName) +
        ' (' + (task.type || task.taskType || 'Cleaning') + ' · Planned ' + (task.scheduledDate || task.plannedDate || '—') + ')';
    }
    let taskEntries = amcWorkEntries.filter((e) => e.taskId === task.id);
    /* The AMC list omits embedded photo bytes; fetch this task's full entries on demand. */
    if (taskEntries.some((e) => amcEntryPhotoCount(e) > 0 && !(e.photos && e.photos.length))) {
      try {
        const full = await api.getAmcTaskWork(task.id);
        const fresh = Array.isArray(full && full.workEntries) ? full.workEntries : [];
        if (fresh.length) {
          const byId = new Map(fresh.map((e) => [e.id, e]));
          amcWorkEntries = amcWorkEntries.map((e) => byId.get(e.id) || e);
          taskEntries = amcWorkEntries.filter((e) => e.taskId === task.id);
        }
      } catch (_) {}
    }
    const histEl = $('amcWorkHistoryWrap');
    if (histEl) {
      histEl.hidden = !taskEntries.length && workingMode !== 'view';
      histEl.innerHTML = taskEntries.length ? taskEntries.map((e) => {
        const chkList = amcFormatChecklist(e.checklist);
        return '<div class="amc-timeline-item">' +
          '<div><strong>' + escapeHtml(String(e.action || e.kind || '').toUpperCase()) + '</strong> · ' + escapeHtml(e.workDate || String(e.at || '').slice(0, 10)) + ' · <span class="muted">' + escapeHtml(e.byName || e.createdByName || 'Engineer') + '</span></div>' +
          (e.holdReason ? '<div class="micro">Hold: ' + escapeHtml(e.holdReason) + '</div>' : '') +
          (e.note ? '<div class="micro">' + escapeHtml(e.note) + '</div>' : '') +
          (chkList.length ? '<div class="micro muted">Checklist: ' + chkList.map((c) => c.item + ': ' + c.status).join(' | ') + '</div>' : '') +
          (e.photos && e.photos.length ? '<div class="amc-log-photos">' + e.photos.map((p) => (
            '<a href="' + escapeHtml(p.dataUrl) + '" target="_blank" rel="noopener"><img src="' + escapeHtml(p.dataUrl) + '" alt="' + escapeHtml(p.label || 'Photo') + '" /></a>'
          )).join('') + '</div>' : '') +
        '</div>';
      }).join('') : '<p class="muted micro">No work entries logged for this task yet.</p>';
    }
    const isView = workingMode === 'view';
    if ($('amcWorkFormWrap')) $('amcWorkFormWrap').hidden = isView;
    if ($('amcWorkSave')) {
      $('amcWorkSave').hidden = isView;
      $('amcWorkSave').textContent = workingMode === 'start' ? 'Confirm Start Work'
        : workingMode === 'hold' ? 'Save Hold Reason'
        : workingMode === 'resume' ? 'Resume Work'
        : 'Submit Completed Work';
    }
    if ($('amcWorkReportBtn')) $('amcWorkReportBtn').hidden = !(isView || task.status === 'Done');
    const today = new Date().toISOString().slice(0, 10);
    if ($('amcWorkDate')) $('amcWorkDate').value = today;
    if ($('amcWorkNextWrap')) $('amcWorkNextWrap').hidden = workingMode !== 'complete';
    if ($('amcWorkNextDate')) $('amcWorkNextDate').value = amcSuggestNextDate(today, site && site.visitFreq);
    if ($('amcHoldGroup')) $('amcHoldGroup').hidden = workingMode !== 'hold';
    if ($('amcHoldReason')) $('amcHoldReason').value = '';
    if ($('amcChecklistGroup')) $('amcChecklistGroup').hidden = workingMode !== 'complete';
    if ($('amcChkModules')) $('amcChkModules').value = isOnlyVisit ? 'N/A (Visit only)' : 'Checked – OK';
    if ($('amcChkInverter')) $('amcChkInverter').value = 'Checked – OK';
    if ($('amcChkAcdb')) $('amcChkAcdb').value = 'Checked – OK';
    if ($('amcChkEarthing')) $('amcChkEarthing').value = 'Checked – OK';
    if ($('amcPhotoGroup')) $('amcPhotoGroup').hidden = workingMode !== 'complete' && workingMode !== 'start' && workingMode !== 'resume';
    if ($('amcWorkNote')) $('amcWorkNote').value = '';
    if ($('amcWorkMsg')) $('amcWorkMsg').textContent = '';
    renderWorkingPhotoGrid();
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
  }

  async function saveAmcWorkDialog() {
    if (!workingTaskId) return;
    const holdReason = ($('amcHoldReason') && $('amcHoldReason').value || '').trim();
    if (workingMode === 'hold' && !holdReason) {
      if ($('amcWorkMsg')) $('amcWorkMsg').textContent = 'Hold reason is required.';
      $('amcHoldReason')?.focus();
      return;
    }
    const workDate = ($('amcWorkDate') && $('amcWorkDate').value) || new Date().toISOString().slice(0, 10);
    const payload = {
      taskId: workingTaskId,
      siteId: workingSiteId,
      kind: workingMode,
      workDate,
      holdReason,
      note: ($('amcWorkNote') && $('amcWorkNote').value || '').trim(),
      photos: workingPhotos
    };
    if (workingMode === 'complete') {
      payload.nextServiceAt = ($('amcWorkNextDate') && $('amcWorkNextDate').value) || '';
      payload.checklist = {
        modules: ($('amcChkModules') && $('amcChkModules').value) || 'Checked – OK',
        inverter: ($('amcChkInverter') && $('amcChkInverter').value) || 'Checked – OK',
        acdb: ($('amcChkAcdb') && $('amcChkAcdb').value) || 'Checked – OK',
        earthing: ($('amcChkEarthing') && $('amcChkEarthing').value) || 'Checked – OK'
      };
    }
    const btn = $('amcWorkSave');
    if (btn) btn.disabled = true;
    try {
      await api.recordAmcWork(payload);
      toast('Field work recorded (' + workingMode + ')', 'ok');
      closeDialog('amcWorkDialog');
      await refreshAmcPanel();
    } catch (err) {
      if ($('amcWorkMsg')) $('amcWorkMsg').textContent = err.message || 'Could not record work';
      toast(err.message || 'Could not record work', 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function openAmcReportDialog(siteId, taskId) {
    const dlg = $('amcReportDialog');
    const sheet = $('amcPrintableReport');
    if (!dlg || !sheet || !siteId) return;
    sheet.innerHTML = '<p class="muted" style="padding:24px;">Building KTM Customer Service Report…</p>';
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
    try {
      const data = await api.getAmcSiteReport(siteId, taskId);
      const site = data.site || {};
      const task = data.selectedTask || {};
      const history = Array.isArray(data.workEntries) ? data.workEntries : (Array.isArray(data.history) ? data.history : []);
      const compEntry = history.find((e) => e.taskId === (task && task.id) && e.kind === 'complete') ||
        history.find((e) => e.kind === 'complete') || history[0] || null;
      const checklist = amcFormatChecklist(data.checklist || (compEntry && compEntry.checklist));
      const photos = Array.isArray(data.photos) ? data.photos
        : history.flatMap((h) => (Array.isArray(h.photos) ? h.photos : [])).slice(0, 9);
      const remarks = data.remarks || (compEntry && compEntry.note) || site.remarks || '';
      const reportNumber = data.reportNo || data.reportNumber || 'KTM-CSR';
      currentReportPayload = Object.assign({}, data, { reportNumber, checklist, photos, remarks });
      const cap = site.capacityKw ? (/kw/i.test(site.capacityKw) ? site.capacityKw : site.capacityKw + ' kWp') : '—';
      sheet.innerHTML =
        '<div class="amc-pdf-head">' +
          '<div class="amc-pdf-brand">' +
            '<img src="assets/images/ktm-logo-light.png" alt="KTM Energy Experts" />' +
            '<div><h2>KTM Energy Experts</h2><p>Solar Plant O&amp;M · Customer Service Report</p></div>' +
          '</div>' +
          '<div class="amc-pdf-meta">' +
            '<div><strong>Report #:</strong> ' + escapeHtml(reportNumber) + '</div>' +
            '<div><strong>Generated:</strong> ' + escapeHtml(String(data.generatedAt || '').slice(0, 10)) + '</div>' +
            '<div><strong>Site Code:</strong> ' + escapeHtml(site.siteCode || '—') + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="amc-pdf-grid">' +
          '<div><span class="lbl">Site / Plant Name</span><strong>' + escapeHtml(site.siteName || site.customerName || '—') + '</strong></div>' +
          '<div><span class="lbl">Customer Contact</span><strong>' + escapeHtml(site.customerName || '—') + '</strong></div>' +
          '<div><span class="lbl">Phone</span><strong>' + escapeHtml(site.phone || '—') + '</strong></div>' +
          '<div><span class="lbl">Location / City</span><strong>' + escapeHtml(site.location || '—') + '</strong></div>' +
          '<div><span class="lbl">Capacity</span><strong>' + escapeHtml(cap) + '</strong></div>' +
          '<div><span class="lbl">AMC Status &amp; Scope</span><strong>' + escapeHtml((site.amcStatus || 'Active') + ' · ' + (site.serviceScope || 'Cleaning + Visit')) + '</strong></div>' +
          '<div><span class="lbl">Service Type</span><strong>' + escapeHtml((task && (task.type || task.taskType)) || 'Preventive Visit / Cleaning') + '</strong></div>' +
          '<div><span class="lbl">Assigned Engineer</span><strong>' + escapeHtml((task && task.assignedName) || site.assignedName || 'KTM Field Engineer') + '</strong></div>' +
          '<div><span class="lbl">Service Date</span><strong>' + escapeHtml((task && (task.completedAt || task.scheduledDate || task.plannedDate) || site.lastServiceAt || data.generatedAt || '').slice(0, 10)) + '</strong></div>' +
          '<div><span class="lbl">Next Scheduled Visit</span><strong>' + escapeHtml(site.nextServiceAt || 'To be confirmed') + '</strong></div>' +
        '</div>' +
        '<h3>4-Point Solar Plant Inspection Checklist</h3>' +
        '<table class="amc-pdf-table"><thead><tr><th>Inspection Item</th><th>Result</th></tr></thead><tbody>' +
          (checklist.length ? checklist.map((c) => '<tr><td>' + escapeHtml(c.item) + '</td><td><strong>' + escapeHtml(c.status) + '</strong></td></tr>').join('')
            : '<tr><td>Module Cleaning &amp; Visual Inspection</td><td>Completed</td></tr><tr><td>Inverter, ACDB/DCDB &amp; Earthing Check</td><td>Checked – OK</td></tr>') +
        '</tbody></table>' +
        (remarks ? '<div class="amc-pdf-remarks"><strong>Engineer Remarks:</strong> ' + escapeHtml(remarks) + '</div>' : '') +
        (photos.length ? '<h3>Site Service Photos (' + photos.length + ')</h3><div class="amc-pdf-photos">' + photos.map((p) => (
          '<figure><img src="' + escapeHtml(p.dataUrl) + '" alt="' + escapeHtml(p.label || 'Site Photo') + '" /><figcaption>' + escapeHtml((p.label || 'Site') + (p.caption ? ' — ' + p.caption : '')) + '</figcaption></figure>'
        )).join('') + '</div>' : '') +
        (history.length ? '<h3>Recent Work History</h3><ul class="amc-pdf-hist">' + history.slice(0, 8).map((h) => (
          '<li>' + escapeHtml((h.workDate || '') + ' · ' + String(h.action || h.kind || '').toUpperCase() + ' by ' + (h.byName || h.createdByName || 'Engineer') + (h.note ? ' — ' + h.note : '')) + '</li>'
        )).join('') + '</ul>' : '') +
        '<div class="amc-pdf-sign">' +
          '<div><span>Engineer Sign-off</span><strong>' + escapeHtml((task && task.assignedName) || site.assignedName || 'KTM Energy Experts') + '</strong></div>' +
          '<div><span>Customer Acknowledgment</span><strong>' + escapeHtml(site.customerName || 'Site Representative') + '</strong></div>' +
        '</div>';
    } catch (err) {
      sheet.innerHTML = '<p class="empty">' + escapeHtml(err.message || 'Could not generate customer report') + '</p>';
    }
  }

  async function openAmcExcelDialog() {
    const dlg = $('amcExcelDialog');
    if (!dlg) return;
    if ($('amcExcelMsg')) $('amcExcelMsg').textContent = '';
    renderAmcExcelState();
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
    await checkAmcExcelStatus(true);
  }

  async function onAmcAction(ev) {
    const btn = ev.currentTarget;
    const act = btn.getAttribute('data-amc-act');
    const id = btn.getAttribute('data-id');
    const target = amcContracts.find((c) => c.id === id);
    if (!target) return;
    if (act === 'edit') return openAmcDialog(target);
    if (act === 'assign') return openAmcTaskDialog(null, id);
    if (act === 'report') return openAmcReportDialog(id, '');
    if (act === 'delete') {
      if (!confirm('Delete site "' + (target.siteName || target.customerName) + '"?')) return;
      btn.disabled = true;
      try {
        await api.deleteAmc(id);
        toast('AMC site deleted', 'ok');
        await refreshAmcPanel();
      } catch (err) {
        toast(err.message || 'Could not delete AMC site', 'err');
      } finally {
        btn.disabled = false;
      }
    }
  }

  async function onAmcTaskAction(ev) {
    const btn = ev.currentTarget;
    const act = btn.getAttribute('data-task-act');
    const id = btn.getAttribute('data-id');
    const task = amcTasks.find((t) => t.id === id);
    if (!task) return;
    if (act === 'edit') return openAmcTaskDialog(task, task.siteId);
    if (act === 'schedule-next') return openAmcTaskDialog(null, task.siteId);
    if (act === 'report') return openAmcReportDialog(task.siteId, task.id);
    if (act === 'reopen') {
      const taskLabel = (task.type || task.taskType || 'Visit');
      if (!confirm('Reopen completed ' + taskLabel + ' task for "' + (task.siteName || task.customerName || 'Site') + '" back to In progress?')) return;
      btn.disabled = true;
      try {
        await api.updateAmcTask(id, { status: 'In progress' });
        toast('Task reopened to In progress', 'ok');
        await refreshAmcPanel();
      } catch (err) {
        toast(err.message || 'Could not reopen task', 'err');
      } finally {
        btn.disabled = false;
      }
      return;
    }
    if (act === 'delete') {
      if (!isOwnerOrAdmin()) {
        toast('Only Owner or Admin can delete AMC visit or cleaning tasks.', 'err');
        return;
      }
      const taskLabel = (task.type || task.taskType || 'Visit');
      const taskDate = task.scheduledDate || task.plannedDate || '';
      const taskEntries = amcWorkEntries.filter((w) => w.taskId === id);
      const photoTotal = taskEntries.reduce((n, e) => n + amcEntryPhotoCount(e), 0);
      const extraWarn = taskEntries.length
        ? '\n\nThis will permanently remove this task, its ' + taskEntries.length + ' recorded work log(s)' + (photoTotal ? ' & ' + photoTotal + ' photo(s)' : '') + ', and update the synced Excel workbook.'
        : '\n\nThis will permanently remove this task and update the synced Excel workbook.';
      if (!confirm('Delete ' + (task.status || '') + ' ' + taskLabel + ' task for "' + (task.siteName || task.customerName || 'Site') + '"' + (taskDate ? ' (' + taskDate + ')' : '') + '?' + extraWarn)) return;
      btn.disabled = true;
      try {
        const res = await api.deleteAmcTask(id);
        toast(res && res.removedPhotos ? 'Task & ' + res.removedPhotos + ' photo(s) deleted' : 'Task deleted', 'ok');
        await refreshAmcPanel();
      } catch (err) {
        toast(err.message || 'Could not delete task', 'err');
      } finally {
        btn.disabled = false;
      }
      return;
    }
    if (['start', 'hold', 'resume', 'complete', 'view'].includes(act)) {
      openAmcWorkDialog(task, act);
    }
  }

  function wireAmcHandlers() {
    if (wireAmcHandlers._wired) return;
    wireAmcHandlers._wired = true;
    document.querySelectorAll('#amcSubtabs [data-amc-tab]').forEach((b) => {
      b.addEventListener('click', () => {
        switchAmcTab(b.getAttribute('data-amc-tab'));
        syncAmcKpiActiveState();
      });
    });
    const resetSiteFilters = () => {
      if ($('amcSearch')) $('amcSearch').value = '';
      if ($('amcFilterAmc')) $('amcFilterAmc').value = 'all';
      if ($('amcFilterStatus')) $('amcFilterStatus').value = 'all';
      if ($('amcFilterSubsidy')) $('amcFilterSubsidy').value = 'all';
    };
    const bindKpiCard = (id, fn) => {
      const el = $(id);
      if (!el) return;
      el.addEventListener('click', fn);
      el.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); fn(); }
      });
    };
    bindKpiCard('amcStatCardActive', () => {
      const alreadyActive = amcActiveTab === 'sites' && $('amcFilterAmc')?.value === 'Active' && ($('amcFilterStatus')?.value || 'all') === 'all';
      resetSiteFilters();
      if (!alreadyActive && $('amcFilterAmc')) $('amcFilterAmc').value = 'Active';
      switchAmcTab('sites');
      renderAmcTable();
    });
    bindKpiCard('amcStatCardDue', () => {
      const alreadyOpen = amcActiveTab === 'tasks' && $('amcTaskFilterStatus')?.value === 'open' && !($('amcTaskSearch')?.value || '').trim() && ($('amcTaskFilterType')?.value || 'all') === 'all';
      if ($('amcTaskSearch')) $('amcTaskSearch').value = '';
      if ($('amcTaskFilterType')) $('amcTaskFilterType').value = 'all';
      if ($('amcTaskOnlyMine') && (canAmcSitesWrite() || canAmcTasksAssign() || isOwnerOrAdmin())) {
        $('amcTaskOnlyMine').checked = false;
      }
      if ($('amcTaskFilterStatus')) $('amcTaskFilterStatus').value = alreadyOpen ? 'all' : 'open';
      switchAmcTab('tasks');
      renderAmcTasks();
    });
    bindKpiCard('amcStatCardOverdue', () => {
      const alreadyOverdue = amcActiveTab === 'tasks' && $('amcTaskFilterStatus')?.value === 'overdue' && !($('amcTaskSearch')?.value || '').trim();
      resetSiteFilters();
      if (alreadyOverdue) {
        if ($('amcTaskFilterStatus')) $('amcTaskFilterStatus').value = 'all';
        renderAmcTasks();
        syncAmcKpiActiveState();
      } else {
        openAmcOverdueView('');
      }
    });
    bindKpiCard('amcStatCardMissing', () => {
      const curAmc = ($('amcFilterAmc') && $('amcFilterAmc').value) || 'all';
      const curStatus = ($('amcFilterStatus') && $('amcFilterStatus').value) || 'all';
      const alreadyVerify = amcActiveTab === 'sites' && (
        curAmc === 'Needs verification' || curAmc === 'missing' || curAmc === 'missing_active' || curStatus === 'pending_renewal' || curStatus === 'expiring'
      );
      if (alreadyVerify) {
        resetAmcSiteFilters();
      } else {
        openAmcVerifyView('');
      }
    });
    $('btnAmcAdd')?.addEventListener('click', () => openAmcDialog(null));
    $('btnAmcAssignTask')?.addEventListener('click', () => openAmcTaskDialog(null, ''));
    $('btnAmcRefresh')?.addEventListener('click', () => refreshAmcPanel(false, { fresh: true }));
    $('btnAmcExcelSync')?.addEventListener('click', openAmcExcelDialog);
    $('btnAmcBannerConfig')?.addEventListener('click', openAmcExcelDialog);
    $('amcClose')?.addEventListener('click', () => closeDialog('amcDialog'));
    $('amcCancel')?.addEventListener('click', () => closeDialog('amcDialog'));
    $('amcSave')?.addEventListener('click', saveAmcDialog);
    $('amcSearch')?.addEventListener('input', renderAmcTable);
    $('amcFilterAmc')?.addEventListener('change', () => {
      const amcVal = ($('amcFilterAmc') && $('amcFilterAmc').value) || 'all';
      const stEl = $('amcFilterStatus');
      if (stEl && amcVal !== 'all') {
        const stVal = stEl.value;
        const lifecycleOnly = ['active', 'pending_renewal', 'paused', 'expired', 'completed'];
        if (lifecycleOnly.includes(stVal)) stEl.value = 'all';
      }
      renderAmcTable();
    });
    $('amcFilterSubsidy')?.addEventListener('change', renderAmcTable);
    $('amcFilterStatus')?.addEventListener('change', () => {
      const stVal = ($('amcFilterStatus') && $('amcFilterStatus').value) || 'all';
      const amcEl = $('amcFilterAmc');
      if (amcEl && stVal !== 'all' && ['active', 'pending_renewal', 'paused', 'expired', 'completed'].includes(stVal)) {
        if (['Active', 'Needs verification', 'No AMC', 'Paused', 'Expired'].includes(amcEl.value)) {
          amcEl.value = 'all';
        }
      }
      renderAmcTable();
    });
    $('amcTaskSearch')?.addEventListener('input', renderAmcTasks);
    $('amcTaskFilterType')?.addEventListener('change', renderAmcTasks);
    $('amcTaskFilterStatus')?.addEventListener('change', renderAmcTasks);
    $('amcTaskOnlyMine')?.addEventListener('change', renderAmcTasks);
    $('amcTaskClose')?.addEventListener('click', () => closeDialog('amcTaskDialog'));
    $('amcTaskCancel')?.addEventListener('click', () => closeDialog('amcTaskDialog'));
    $('amcTaskSave')?.addEventListener('click', saveAmcTaskDialog);
    $('amcWorkClose')?.addEventListener('click', () => closeDialog('amcWorkDialog'));
    $('amcWorkCancel')?.addEventListener('click', () => closeDialog('amcWorkDialog'));
    $('amcWorkSave')?.addEventListener('click', saveAmcWorkDialog);
    $('amcWorkReportBtn')?.addEventListener('click', () => {
      closeDialog('amcWorkDialog');
      openAmcReportDialog(workingSiteId, workingTaskId);
    });
    document.querySelectorAll('.amc-hold-chip').forEach((chip) => chip.addEventListener('click', () => {
      if ($('amcHoldReason')) $('amcHoldReason').value = chip.getAttribute('data-hold') || '';
    }));
    $('amcWorkPhotoFile')?.addEventListener('change', async (ev) => {
      const files = Array.from(ev.target.files || []);
      ev.target.value = '';
      for (const f of files) {
        if (workingPhotos.length >= 6) { toast('Maximum 6 photos per work entry', 'err'); break; }
        try {
          const item = await compressSitePhoto(f);
          workingPhotos.push(item);
        } catch (err) {
          toast(err.message || 'Could not process image', 'err');
        }
      }
      renderWorkingPhotoGrid();
    });
    $('btnAmcOpenReport')?.addEventListener('click', () => {
      const sid = $('amcReportSiteSelect') && $('amcReportSiteSelect').value;
      if (sid) openAmcReportDialog(sid, '');
    });
    $('amcReportClose')?.addEventListener('click', () => closeDialog('amcReportDialog'));
    $('btnAmcReportPrint')?.addEventListener('click', () => window.print());
    $('btnAmcReportWhatsapp')?.addEventListener('click', async () => {
      if (!currentReportPayload) return;
      const s = currentReportPayload.site || {};
      const chk = (currentReportPayload.checklist || []).map((c) => '• ' + c.item + ': ' + c.status).join('\n');
      const txt = '*KTM Energy Experts — Solar Service Report*\n' +
        'Report: ' + (currentReportPayload.reportNumber || '') + '\n' +
        'Site: ' + (s.siteCode ? s.siteCode + ' · ' : '') + (s.siteName || s.customerName || '') + '\n' +
        'Capacity: ' + (s.capacityKw ? s.capacityKw + ' kWp' : '—') + '\n' +
        (chk ? chk + '\n' : '') +
        (currentReportPayload.remarks ? 'Remarks: ' + currentReportPayload.remarks + '\n' : '') +
        'Next Visit: ' + (s.nextServiceAt || 'Scheduled');
      try { await navigator.clipboard.writeText(txt); toast('WhatsApp summary copied', 'ok'); }
      catch (_) { toast('Copy failed — select text manually', 'err'); }
    });
    const doDownloadCsv = async (kind, fname) => {
      try {
        const { blob, filename } = await api.downloadAmcCsv(kind);
        amcTriggerDownload(blob, filename || fname);
        toast('CSV exported', 'ok');
      } catch (err) { toast(err.message || 'CSV export failed', 'err'); }
    };
    const doDownloadXlsx = async () => {
      try {
        const { blob, filename } = await api.downloadAmcWorkbook();
        amcTriggerDownload(blob, filename || 'KTM-AMC-Sites-Master.xlsx');
        toast('AMC Excel backup downloaded (.xlsx)', 'ok');
        refreshAmcPanel();
      } catch (err) { toast(err.message || 'Excel export failed', 'err'); }
    };
    const closeAmcSyncMenu = () => {
      const dd = $('amcSyncDropdown');
      if (dd && !dd.hidden) dd.hidden = true;
      $('btnAmcSyncMenuToggle')?.setAttribute('aria-expanded', 'false');
    };
    const doExcelSync = async (mode = 'two_way') => {
      if (amcSyncInFlight) return;
      closeAmcSyncMenu();
      amcSyncInFlight = mode === 'pull' ? 'pull' : mode === 'push' ? 'push' : 'two_way';
      renderAmcExcelState();
      try {
        const statusMsg = mode === 'pull'
          ? 'Syncing updates from Google Drive into Dashboard…'
          : mode === 'push'
            ? 'Pushing Dashboard changes to Google Drive Excel…'
            : 'Running two-way sync between Excel & Dashboard…';
        if ($('amcExcelMsg')) $('amcExcelMsg').textContent = statusMsg;
        const res = await api.syncAmcExcel({ mode });
        amcLastRemoteCheckAt = Date.now();
        if (res && res.excelSync) amcExcelSync = res.excelSync;
        if (res && res.pushError) {
          const errMsg = formatAmcSyncHint(res.pushError) || res.pushError;
          if ($('amcExcelMsg')) $('amcExcelMsg').textContent = errMsg;
          toast(errMsg, 'err');
          await refreshAmcPanel(true);
          return;
        }
        const rawSummary = (res && res.excelSync && res.excelSync.lastSyncSummary) || 'AMC sync complete';
        const isClean = amcExcelSync && !amcExcelSync.remoteChanged && !amcExcelSync.dashboardChanged && amcExcelSync.status === 'synced';
        const msg = isClean ? ('System up to date · ' + rawSummary) : rawSummary;
        toast(msg, 'ok');
        if ($('amcExcelMsg')) $('amcExcelMsg').textContent = msg;
        await refreshAmcPanel(true);
      } catch (err) {
        const msg = formatAmcSyncHint(err.message) || err.message || 'Sync failed';
        if ($('amcExcelMsg')) $('amcExcelMsg').textContent = msg;
        toast(msg, 'err');
        await checkAmcExcelStatus(true);
      } finally {
        amcSyncInFlight = false;
        renderAmcExcelState();
      }
    };
    const markDriveReturnPending = () => {
      amcWorkbookReturnPending = true;
    };
    $('amcExcelDriveLink')?.addEventListener('click', markDriveReturnPending);
    $('amcExcelDialogDriveLink')?.addEventListener('click', markDriveReturnPending);
    const checkOnReturn = () => {
      if (document.hidden) return;
      const onAmc = $('panel-amc')?.classList.contains('on');
      if (amcWorkbookReturnPending || onAmc) {
        const force = amcWorkbookReturnPending;
        amcWorkbookReturnPending = false;
        checkAmcExcelStatus(force);
      }
    };
    window.addEventListener('focus', checkOnReturn);
    document.addEventListener('visibilitychange', checkOnReturn);
    document.addEventListener('click', (ev) => {
      if (!ev.target || !ev.target.closest('.amc-kebab-wrap, .amc-last-cleaned-cell')) closeAmcPopovers();
      if (!ev.target || !ev.target.closest('#amcSyncSplit')) closeAmcSyncMenu();
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        closeAmcPopovers();
        closeAmcSyncMenu();
      }
    });
    $('btnAmcExportSitesCsv')?.addEventListener('click', () => doDownloadCsv('sites', 'ktm-amc-sites.csv'));
    $('btnAmcExportTasksCsv')?.addEventListener('click', () => doDownloadCsv('tasks', 'ktm-amc-tasks.csv'));
    $('btnAmcModalSitesCsv')?.addEventListener('click', () => doDownloadCsv('sites', 'ktm-amc-sites.csv'));
    $('btnAmcModalTasksCsv')?.addEventListener('click', () => doDownloadCsv('tasks', 'ktm-amc-tasks.csv'));
    $('btnAmcDownloadXlsx')?.addEventListener('click', doDownloadXlsx);
    $('btnAmcExcelDownload')?.addEventListener('click', doDownloadXlsx);
    $('btnAmcSyncRun')?.addEventListener('click', () => doExcelSync(amcSelectedSyncMode || 'two_way'));
    $('btnAmcSyncMenuToggle')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const dd = $('amcSyncDropdown');
      if (!dd) return;
      const open = dd.hidden;
      dd.hidden = !open;
      $('btnAmcSyncMenuToggle')?.setAttribute('aria-expanded', String(open));
    });
    $('btnAmcSyncTwoWay')?.addEventListener('click', () => {
      amcSelectedSyncMode = 'two_way';
      renderAmcExcelState();
      doExcelSync('two_way');
    });
    $('btnAmcSyncExcel')?.addEventListener('click', () => {
      amcSelectedSyncMode = 'push';
      renderAmcExcelState();
      doExcelSync('push');
    });
    $('btnAmcSyncDashboard')?.addEventListener('click', () => {
      amcSelectedSyncMode = 'pull';
      renderAmcExcelState();
      doExcelSync('pull');
    });
    $('btnAmcModalSyncBoth')?.addEventListener('click', () => doExcelSync('two_way'));
    $('btnAmcModalSyncDash')?.addEventListener('click', () => doExcelSync('pull'));
    $('btnAmcExcelSyncNow')?.addEventListener('click', () => doExcelSync('push'));
    $('amcExcelClose')?.addEventListener('click', () => closeDialog('amcExcelDialog'));
    $('btnAmcExcelReconnectDefault')?.addEventListener('click', async () => {
      try {
        const res = await api.saveAmcExcelConfig({ reconnectDefault: true, checkNow: true });
        if (res && res.excelSync) amcExcelSync = res.excelSync;
        if ($('amcExcelManualDetails')) $('amcExcelManualDetails').open = false;
        renderAmcExcelState();
        toast('Reconnected default Google Drive workbook', 'ok');
        if ($('amcExcelMsg')) $('amcExcelMsg').textContent = 'Reconnected KTM-AMC-Sites-backend-system.xlsx.';
      } catch (err) {
        if ($('amcExcelMsg')) $('amcExcelMsg').textContent = err.message || 'Could not reconnect default Drive workbook';
      }
    });
    $('btnAmcExcelSaveCfg')?.addEventListener('click', async () => {
      try {
        const res = await api.saveAmcExcelConfig({
          sourceUrl: ($('amcExcelUrl') && $('amcExcelUrl').value || '').trim(),
          fileName: ($('amcExcelName') && $('amcExcelName').value || '').trim(),
          checkNow: true
        });
        if (res && res.excelSync) amcExcelSync = res.excelSync;
        renderAmcExcelState();
        toast('AMC Excel sheet link saved', 'ok');
        if ($('amcExcelMsg')) $('amcExcelMsg').textContent = 'Saved AMC sheet configuration.';
      } catch (err) {
        if ($('amcExcelMsg')) $('amcExcelMsg').textContent = err.message || 'Could not save config';
      }
    });
    $('btnAmcExcelCheck')?.addEventListener('click', async () => {
      try {
        const sync = await checkAmcExcelStatus(true);
        const msg = !sync ? 'Could not reach Google Drive right now'
          : sync.remoteChanged ? 'Excel updated · Click Sync Dashboard to pull'
          : sync.dashboardChanged ? 'Dashboard updated · Click Sync Excel to push'
          : sync.status === 'synced' ? 'Excel & Dashboard are up to date'
          : 'Sync needed';
        toast(msg, sync && !sync.remoteChanged && !sync.dashboardChanged && sync.status === 'synced' ? 'ok' : 'info');
        if ($('amcExcelMsg')) $('amcExcelMsg').textContent = msg;
      } catch (err) {
        if ($('amcExcelMsg')) $('amcExcelMsg').textContent = err.message || 'Check failed';
      }
    });
    $('btnAmcExcelDisconnect')?.addEventListener('click', async () => {
      try {
        const res = await api.saveAmcExcelConfig({ clear: true });
        if (res && res.excelSync) amcExcelSync = res.excelSync;
        if ($('amcExcelUrl')) $('amcExcelUrl').value = '';
        if ($('amcExcelName')) $('amcExcelName').value = '';
        renderAmcExcelState();
        toast('Disconnected AMC Google Sheet', 'ok');
      } catch (err) { toast(err.message || 'Could not disconnect', 'err'); }
    });
    $('amcAmcStatus')?.addEventListener('change', () => {
      if ($('amcStatus') && $('amcAmcStatus')) {
        $('amcStatus').value = amcLifecycleFromLabel($('amcAmcStatus').value);
      }
      if ($('amcAmcStatus')?.value === 'Active') {
        const today = amcTodayIso();
        const freq = ($('amcVisitFreq') && $('amcVisitFreq').value) || 'Quarterly';
        if ($('amcStart') && !$('amcStart').value) $('amcStart').value = today;
        const startIso = ($('amcStart') && $('amcStart').value) || today;
        if ($('amcEnd') && !$('amcEnd').value) $('amcEnd').value = amcAddDaysIso(startIso, 365);
        if ($('amcNextService') && !$('amcNextService').value) $('amcNextService').value = amcSuggestNextDate(startIso, freq);
      }
    });
    $('amcStatus')?.addEventListener('change', () => {
      if ($('amcAmcStatus') && $('amcStatus')) {
        $('amcAmcStatus').value = amcLabelFromLifecycle($('amcStatus').value);
      }
    });
    $('amcServiceScope')?.addEventListener('change', () => {
      const scopeEl = $('amcServiceScope');
      const planEl = $('amcPlan');
      if (!scopeEl || !planEl) return;
      if (scopeEl.value.includes('Only visit')) planEl.value = 'Preventive';
      else if (planEl.value === 'Preventive') planEl.value = 'Comprehensive';
    });
    $('amcPlan')?.addEventListener('change', () => {
      const scopeEl = $('amcServiceScope');
      const planEl = $('amcPlan');
      if (!scopeEl || !planEl) return;
      if (planEl.value === 'Preventive') scopeEl.value = 'Only visit – No cleaning';
      else if (scopeEl.value.includes('Only visit')) scopeEl.value = 'Cleaning + Visit';
    });
    $('amcNextService')?.addEventListener('change', () => { amcNextManual = true; });
    const updateSuggestedSchedule = () => {
      const startEl = $('amcStart');
      const freqEl = $('amcVisitFreq');
      const endEl = $('amcEnd');
      const nextEl = $('amcNextService');
      const amcActive = ($('amcAmcStatus') && $('amcAmcStatus').value) === 'Active';
      if (!startEl || (!startEl.value && editingAmcId && !amcActive)) return;
      const startVal = startEl.value || amcTodayIso();
      if (!editingAmcId && endEl && startEl.value) {
        endEl.value = amcAddDaysIso(startVal, 365);
      }
      if (!amcNextManual && nextEl && freqEl && (startEl.value || amcActive)) {
        nextEl.value = amcSuggestNextDate(startVal, freqEl.value);
      }
    };
    $('amcVisitFreq')?.addEventListener('change', updateSuggestedSchedule);
    $('amcStart')?.addEventListener('change', updateSuggestedSchedule);
    $('amcExcelUploadFile')?.addEventListener('change', async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (!file) return;
      try {
        const buf = await file.arrayBuffer();
        const base64 = amcBase64FromBuffer(buf);
        const res = await api.importAmcExcel({ fileName: file.name, base64 });
        if (res && res.excelSync) amcExcelSync = res.excelSync;
        const summaryMsg = (res && res.excelSync && res.excelSync.lastSyncSummary)
          || ('Imported ' + file.name + ': +' + ((res && res.added) || 0) + ' added, ~' + ((res && res.updated) || 0) + ' updated');
        toast(summaryMsg, 'ok');
        if ($('amcExcelMsg')) $('amcExcelMsg').textContent = summaryMsg;
        await refreshAmcPanel();
      } catch (err) {
        if ($('amcExcelMsg')) $('amcExcelMsg').textContent = err.message || 'Import failed';
        toast(err.message || 'Import failed', 'err');
      }
    });
    $('amcProposal')?.addEventListener('change', () => {
      const pid = $('amcProposal').value;
      const prop = allProposals.find((p) => p.id === pid);
      if (!prop) return;
      if ($('amcCustomer') && !$('amcCustomer').value.trim()) $('amcCustomer').value = prop.customer || '';
      if ($('amcCapacity') && !$('amcCapacity').value.trim() && prop.capacity) $('amcCapacity').value = String(prop.capacity);
    });
  }

  /* ---------- ARS Access Control & Access Requests Panel ---------- */
  let arsPayload = null;
  let arsReq = 0;
  let arsSelectedSurface = 'dashboard';
  let arsSelectedDept = '';
  let arsSelectedTarget = '__dept__';
  let arsDesignerDraft = null;
  let arsAddingCardInline = false;

  const ARS_GATE_LABELS = {
    custom: 'Custom capability',
    'panel:proposals': 'Gates: Quotations Panel',
    'panel:amc': 'Gates: AMC Panel',
    'panel:sales': 'Gates: Sales & CRM',
    'panel:reports': 'Gates: Reports & Analytics',
    'panel:gallery': 'Gates: Project Gallery',
    'panel:finance': 'Gates: Finance & Billing',
    'action:amcExcelSync': 'Gates: AMC Excel Sync',
    'action:proposalDelete': 'Gates: Delete Quotations',
    'action:fieldEditTask': 'Gates: App Edit Schedule',
    'action:fieldCustomerReport': 'Gates: Customer Report'
  };

  const ARS_CANONICAL_CONTROLS = [
    { key: 'login', label: 'Portal Access', surface: 'dashboard', description: 'Allow sign-in & workspace entry on cloud.ktmenergyexperts.co.in' },
    { key: 'allProposals', label: 'All Quotes', surface: 'dashboard', description: 'View team-wide quotations, tasks & reports instead of own records only' },
    { key: 'quotationsWrite', label: 'Quotes Write', surface: 'dashboard', description: 'Create, edit, duplicate, update statuses & manage follow-ups' },
    { key: 'exportShare', label: 'Share / PDF', surface: 'dashboard', description: 'Publish versions, create customer links, send & export feedback CSV' },
    { key: 'amcSitesWrite', label: 'AMC Sites', surface: 'dashboard', description: 'Add & edit AMC sites, contracts & sync the AMC Excel/Google Sheet' },
    { key: 'amcTasksAssign', label: 'Assign Visits', surface: 'dashboard', description: 'Assign, edit & schedule cleaning/visit tasks for field engineers on Dashboard' },
    { key: 'amcWorkRecord', label: 'Field Work & Photos', surface: 'both', description: 'Start, hold, resume & complete assigned visits/cleanings & upload site photos' },
    { key: 'galleryWrite', label: 'Gallery Write', surface: 'dashboard', description: 'Upload & delete project gallery photos' },
    { key: 'analytics', label: 'Analytics', surface: 'dashboard', description: 'View Sales & CRM analytics & quoted revenue totals' },
    { key: 'fieldAppLogin', label: 'App Login', surface: 'field', description: 'Sign in & open the KTM Field App (app.ktmenergyexperts.co.in)' },
    { key: 'fieldScheduleSelf', label: 'App Self-Schedule', surface: 'field', description: 'Create & schedule new visit/cleaning tasks for self inside the Field App' },
    { key: 'fieldAssignOthers', label: 'App Team Schedule', surface: 'field', description: 'Schedule visits for other engineers, selected logins, or Everyone from the Field App' },
    { key: 'fieldViewAll', label: 'App View All Work', surface: 'field', description: 'View all scheduled & completed visits across all engineers inside the Field App' },
    { key: 'tasksUse', label: 'Tasks: Use', surface: 'dashboard', description: 'Work on tasks assigned to you or created by you: start, hold, mark done, notes & checklist' },
    { key: 'tasksCreate', label: 'Tasks: Create', surface: 'dashboard', description: 'Add new tasks for yourself' },
    { key: 'tasksAssign', label: 'Tasks: Assign', surface: 'dashboard', description: 'Create tasks for other team members and reassign tasks' },
    { key: 'tasksViewTeam', label: 'Tasks: View team', surface: 'dashboard', description: 'See everyone’s tasks, the team board and per-person task reports' },
    { key: 'tasksManage', label: 'Tasks: Manage', surface: 'dashboard', description: 'Edit, reassign, reschedule, close or reopen any task & do the Management check' },
    { key: 'tasksDelete', label: 'Tasks: Delete', surface: 'dashboard', description: 'Delete tasks and restore them from the deleted list' }
  ];

  const ARS_FALLBACK_ROLE_DEFAULTS = {
    admin:         { allProposals: true,  quotationsWrite: true,  exportShare: true,  amcSitesWrite: true,  amcTasksAssign: true,  amcWorkRecord: true,  galleryWrite: true,  analytics: true,  fieldAppLogin: true,  fieldScheduleSelf: true,  fieldAssignOthers: true,  fieldViewAll: true,  login: true, teamAccess: true, tasksUse: true, tasksCreate: true, tasksAssign: true, tasksViewTeam: true, tasksManage: true, tasksDelete: true },
    owner:         { allProposals: true,  quotationsWrite: true,  exportShare: true,  amcSitesWrite: true,  amcTasksAssign: true,  amcWorkRecord: true,  galleryWrite: true,  analytics: true,  fieldAppLogin: true,  fieldScheduleSelf: true,  fieldAssignOthers: true,  fieldViewAll: true,  login: true, teamAccess: true, tasksUse: true, tasksCreate: true, tasksAssign: true, tasksViewTeam: true, tasksManage: true, tasksDelete: true },
    manager:       { allProposals: true,  quotationsWrite: true,  exportShare: true,  amcSitesWrite: true,  amcTasksAssign: true,  amcWorkRecord: true,  galleryWrite: true,  analytics: true,  fieldAppLogin: true,  fieldScheduleSelf: true,  fieldAssignOthers: true,  fieldViewAll: true,  login: true, teamAccess: false, tasksUse: true, tasksCreate: true, tasksAssign: true, tasksViewTeam: true, tasksManage: true, tasksDelete: false },
    sales:         { allProposals: false, quotationsWrite: true,  exportShare: true,  amcSitesWrite: true,  amcTasksAssign: true,  amcWorkRecord: true,  galleryWrite: true,  analytics: true,  fieldAppLogin: true,  fieldScheduleSelf: true,  fieldAssignOthers: false, fieldViewAll: false, login: true, teamAccess: false, tasksUse: true, tasksCreate: true, tasksAssign: false, tasksViewTeam: false, tasksManage: false, tasksDelete: false },
    production:    { allProposals: false, quotationsWrite: true,  exportShare: true,  amcSitesWrite: true,  amcTasksAssign: true,  amcWorkRecord: true,  galleryWrite: true,  analytics: false, fieldAppLogin: true,  fieldScheduleSelf: true,  fieldAssignOthers: false, fieldViewAll: false, login: true, teamAccess: false, tasksUse: true, tasksCreate: true, tasksAssign: false, tasksViewTeam: false, tasksManage: false, tasksDelete: false },
    site_engineer: { allProposals: false, quotationsWrite: false, exportShare: false, amcSitesWrite: false, amcTasksAssign: false, amcWorkRecord: true,  galleryWrite: true,  analytics: false, fieldAppLogin: true,  fieldScheduleSelf: true,  fieldAssignOthers: false, fieldViewAll: false, login: true, teamAccess: false, tasksUse: true, tasksCreate: true, tasksAssign: false, tasksViewTeam: false, tasksManage: false, tasksDelete: false },
    viewer:        { allProposals: false, quotationsWrite: false, exportShare: false, amcSitesWrite: false, amcTasksAssign: false, amcWorkRecord: false, galleryWrite: false, analytics: false, fieldAppLogin: false, fieldScheduleSelf: false, fieldAssignOthers: false, fieldViewAll: false, login: true, teamAccess: false, tasksUse: false, tasksCreate: false, tasksAssign: false, tasksViewTeam: false, tasksManage: false, tasksDelete: false }
  };

  const ARS_FALLBACK_DEPT_DEFAULTS = {
    Management: { allProposals: true, quotationsWrite: true, exportShare: true, amcSitesWrite: true, amcTasksAssign: true, amcWorkRecord: true, galleryWrite: true, analytics: true, fieldAppLogin: true, fieldScheduleSelf: true, fieldAssignOthers: true, fieldViewAll: true, tasksUse: true, tasksCreate: true, tasksAssign: true, tasksViewTeam: true, tasksManage: true, tasksDelete: false },
    'Site Engineer': { allProposals: false, quotationsWrite: false, exportShare: false, amcSitesWrite: false, amcTasksAssign: false, amcWorkRecord: true, galleryWrite: true, analytics: false, fieldAppLogin: true, fieldScheduleSelf: true, fieldAssignOthers: false, fieldViewAll: false, tasksUse: true, tasksCreate: true, tasksAssign: false, tasksViewTeam: false, tasksManage: false, tasksDelete: false }
  };

  function switchTeamTab(tabName) {
    const allowed = ['members', 'ars', 'requests'];
    const tab = (tabName && tabName !== 'members' && canManage() && allowed.includes(tabName)) ? tabName : 'members';
    const membersWrap = $('teamSurfaceCard');
    const arsBody = $('arsCardBody');
    const reqBody = $('requestsCardBody');
    document.querySelectorAll('#teamSubtabs [data-team-tab]').forEach((b) => {
      const on = b.getAttribute('data-team-tab') === tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    });
    if (membersWrap) membersWrap.hidden = tab !== 'members';
    if (arsBody) arsBody.hidden = tab !== 'ars';
    if (reqBody) reqBody.hidden = tab !== 'requests';
    if (tab === 'ars') refreshArsPanel();
    if (tab === 'requests') loadAccessRequests();
  }

  async function refreshArsPanel() {
    if (!canManage()) return;
    const reqId = ++arsReq;
    try {
      const data = await api.getArsRules();
      if (reqId !== arsReq) return;
      arsPayload = data;
      arsDesignerDraft = null;
      renderArsPanel();
    } catch (err) {
      if (reqId !== arsReq) return;
      if ($('arsDesignerSwitches')) {
        $('arsDesignerSwitches').innerHTML = '<p class="empty">' + escapeHtml(err.message || 'Could not load access control rules') + '</p>';
      }
    }
  }

  function allArsDepts() {
    const depts = [];
    const seen = new Set();
    const addDept = (d) => {
      const raw = typeof d === 'string' ? d : (d && (d.name || d.label));
      const v = String(raw || '').trim();
      if (!v || seen.has(v.toLowerCase())) return;
      seen.add(v.toLowerCase());
      depts.push(v);
    };
    TEAM_DEPARTMENTS.forEach(addDept);
    const rules = (arsPayload && arsPayload.rules) || {};
    (rules.customDepts || []).forEach(addDept);
    Object.keys(rules.departments || {}).forEach(addDept);
    ((arsPayload && arsPayload.members) || []).forEach((m) => addDept(m.department));
    return depts;
  }

  function closeArsDeptMenu() {
    const menu = $('arsDeptDropdownMenu');
    const btn = $('arsDeptDropdownBtn');
    if (menu) menu.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  async function submitCustomArsDept() {
    const input = $('arsDeptCustomInput');
    const name = String((input && input.value) || '').trim();
    if (!name) {
      toast('Enter a custom department name', 'err');
      input?.focus();
      return;
    }
    const addBtn = $('arsDeptCustomAddBtn');
    if (addBtn) addBtn.disabled = true;
    try {
      const res = await api.saveArsCustomDept({ action: 'add', name });
      if (res && res.rules) arsPayload.rules = res.rules;
      if (res && res.rules && res.rules.version) arsPayload.version = res.rules.version;
      arsSelectedDept = name;
      arsSelectedTarget = '__dept__';
      arsDesignerDraft = null;
      if (input) input.value = '';
      closeArsDeptMenu();
      renderArsPanel();
      refreshTeamPanel();
      toast('Department added: ' + name, 'ok');
    } catch (err) {
      toast(err.message || 'Could not add department', 'err');
    } finally {
      if (addBtn) addBtn.disabled = false;
    }
  }

  function buildCanonicalArsControls(rules, actorIsTopPower) {
    const serverMap = new Map();
    ((arsPayload && arsPayload.permissions) || []).forEach((p) => {
      if (p && p.key) serverMap.set(p.key, p);
    });
    ((arsPayload && arsPayload.extraPermissions) || []).forEach((p) => {
      if (p && p.key && !serverMap.has(p.key)) serverMap.set(p.key, p);
    });

    const seen = new Set();
    const list = [];
    ARS_CANONICAL_CONTROLS.forEach((canon) => {
      const srv = serverMap.get(canon.key);
      seen.add(canon.key);
      list.push({
        key: canon.key,
        label: (srv && srv.label) || canon.label,
        surface: (srv && srv.surface) || canon.surface,
        description: (srv && srv.description) || canon.description,
        desc: canon.description
      });
    });

    // Preserve any future server-defined built-in permissions not yet in local list
    serverMap.forEach((srv, key) => {
      if (seen.has(key) || key === 'teamAccess') return;
      seen.add(key);
      list.push({
        key,
        label: srv.label || key,
        surface: srv.surface || 'dashboard',
        description: srv.description || '',
        desc: srv.description || ''
      });
    });

    if (actorIsTopPower) {
      seen.add('teamAccess');
      list.push({
        key: 'teamAccess',
        label: 'Team Delegate',
        surface: 'dashboard',
        description: 'Manage members, sessions & access',
        desc: 'Manage members, sessions & access'
      });
    }

    ((rules && rules.customControls) || []).forEach((c) => {
      if (!c || !c.key || seen.has(c.key)) return;
      seen.add(c.key);
      const inferredSurface = String(c.key).startsWith('fld_')
        ? 'field'
        : String(c.key).startsWith('all_')
          ? 'both'
          : 'dashboard';
      const surf = c.surface || inferredSurface;
      list.push({
        key: c.key,
        label: c.label || c.key,
        surface: surf,
        gate: c.gate || 'custom',
        desc: c.description || 'Custom access control',
        description: c.description || '',
        isCustomControl: true
      });
    });

    return list;
  }

  function mergedRoleDefaultsMap() {
    const out = {};
    const srv = (arsPayload && arsPayload.roleDefaults) || {};
    const keys = new Set([...Object.keys(ARS_FALLBACK_ROLE_DEFAULTS), ...Object.keys(srv)]);
    keys.forEach((rk) => {
      out[rk] = Object.assign({}, ARS_FALLBACK_ROLE_DEFAULTS[rk] || {}, srv[rk] || {});
    });
    return out;
  }

  function mergedDeptDefaultsMap() {
    const out = {};
    const srv = (arsPayload && arsPayload.deptDefaults) || {};
    const keys = new Set([...Object.keys(ARS_FALLBACK_DEPT_DEFAULTS), ...Object.keys(srv)]);
    keys.forEach((dk) => {
      out[dk] = Object.assign({}, ARS_FALLBACK_DEPT_DEFAULTS[dk] || {}, srv[dk] || {});
    });
    return out;
  }

  function resolveMemberQuickPerms(m, rules, roleDefaults, deptDefaults) {
    const isPriv = !!(m.isAdmin || ['admin', 'owner'].includes(String(m.role || '').toLowerCase()));
    if (isPriv) return Object.assign({}, ARS_FALLBACK_ROLE_DEFAULTS.admin, { login: true, fieldAppLogin: true });
    const mRole = String(m.role || 'sales').toLowerCase();
    const mDept = String(m.department || '').trim();
    const rBase = roleDefaults[mRole] || roleDefaults.sales || ARS_FALLBACK_ROLE_DEFAULTS.sales;
    const dBase = deptDefaults[mDept] || {};
    const dRule = (rules.departments && rules.departments[mDept]) || {};
    const iRule = (rules.individuals && rules.individuals[m.id]) || {};
    return Object.assign({ login: true, fieldAppLogin: true }, rBase, dBase, dRule, iRule);
  }

  function renderArsDesigner() {
    if (!arsPayload) return;
    const rules = arsPayload.rules || { roles: {}, departments: {}, individuals: {}, customDepts: [], customRoles: [], customControls: [] };
    const roleDefaults = mergedRoleDefaultsMap();
    const deptDefaults = mergedDeptDefaultsMap();
    const members = arsPayload.members || [];
    const depts = allArsDepts();
    if (!arsSelectedDept || !depts.includes(arsSelectedDept)) arsSelectedDept = depts[0] || 'Management';
    if (!['dashboard', 'field', 'all'].includes(arsSelectedSurface)) arsSelectedSurface = 'dashboard';

    if ($('arsVersionBadge')) {
      const ver = arsPayload.version || rules.version || 1;
      $('arsVersionBadge').textContent = 'v' + ver;
      $('arsVersionBadge').hidden = false;
    }

    const surfSel = $('arsDesignerSurface');
    if (surfSel) surfSel.value = arsSelectedSurface;

    const customDeptSet = new Set(
      (rules.customDepts || []).map((d) => String((d && d.name) || d || '').trim().toLowerCase()).filter(Boolean)
    );
    const actorIsTopPower = !!(user && (user.isAdmin || String(user.role || '').toLowerCase() === 'owner'));

    // Keep hidden/accessible <select id="arsDesignerDept"> synced alongside the custom dropdown UI
    const deptSel = $('arsDesignerDept');
    if (deptSel) {
      deptSel.innerHTML = depts.map((d) => '<option value="' + escapeHtml(d) + '">' + escapeHtml(d) + '</option>').join('');
      deptSel.value = arsSelectedDept;
    }
    if ($('arsDeptDropdownLabel')) {
      $('arsDeptDropdownLabel').textContent = arsSelectedDept;
    }
    const deptListEl = $('arsDeptDropdownList');
    if (deptListEl) {
      deptListEl.innerHTML = depts.map((d) => {
        const isSel = d.toLowerCase() === arsSelectedDept.toLowerCase();
        const isCust = customDeptSet.has(d.toLowerCase());
        const count = members.filter((m) => String(m.department || '').trim().toLowerCase() === d.toLowerCase()).length;
        return '<div class="ars-dept-option' + (isSel ? ' is-selected' : '') + '" data-dept-pick="' + escapeHtml(d) + '" role="option" aria-selected="' + String(isSel) + '">' +
          '<span class="ars-dept-opt-main">' +
            '<span class="ars-dept-check" aria-hidden="true">' + (isSel ? '✓' : '') + '</span>' +
            '<span class="ars-dept-opt-name">' + escapeHtml(d) + '</span>' +
          '</span>' +
          '<span class="ars-dept-opt-right">' +
            (count ? '<span class="ars-dept-count">' + count + '</span>' : '') +
            (isCust ? '<button type="button" class="ars-dept-del-btn" data-del-dept="' + escapeHtml(d) + '" title="Remove custom department" aria-label="Remove ' + escapeHtml(d) + '">×</button>' : '') +
          '</span>' +
        '</div>';
      }).join('');

      deptListEl.querySelectorAll('[data-dept-pick]').forEach((row) => {
        row.addEventListener('click', (ev) => {
          if (ev.target.closest('[data-del-dept]')) return;
          const picked = row.getAttribute('data-dept-pick');
          if (!picked) return;
          arsSelectedDept = picked;
          arsSelectedTarget = '__dept__';
          arsDesignerDraft = null;
          closeArsDeptMenu();
          renderArsDesigner();
        });
      });

      deptListEl.querySelectorAll('[data-del-dept]').forEach((delBtn) => {
        delBtn.addEventListener('click', async (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const delName = delBtn.getAttribute('data-del-dept');
          if (!delName) return;
          try {
            await api.saveArsCustomDept({ removeName: delName, action: 'remove', name: delName });
            if (arsSelectedDept.toLowerCase() === delName.toLowerCase()) arsSelectedDept = '';
            arsDesignerDraft = null;
            closeArsDeptMenu();
            await refreshArsPanel();
            await refreshTeamPanel();
            toast('Custom department removed: ' + delName, 'ok');
          } catch (err) {
            toast(err.message || 'Could not remove custom department', 'err');
          }
        });
      });
    }

    const targetSel = $('arsDesignerTarget');
    const deptMembers = members.filter((m) => {
      const d = String(m.department || '').trim();
      return !arsSelectedDept || d.toLowerCase() === arsSelectedDept.toLowerCase();
    });
    if (targetSel) {
      const groupLabel = 'Everyone in ' + arsSelectedDept + (deptMembers.length ? ' (' + deptMembers.length + ')' : '');
      const opts = ['<option value="__dept__">' + escapeHtml(groupLabel) + '</option>']
        .concat(deptMembers.map((m) => {
          const qp = resolveMemberQuickPerms(m, rules, roleDefaults, deptDefaults);
          let statusSuffix = escapeHtml(roleLabel(m));
          if (arsSelectedSurface === 'field') {
            statusSuffix += qp.fieldAppLogin ? ' · App ON' : ' · App OFF';
          } else if (arsSelectedSurface === 'dashboard' && qp.login === false) {
            statusSuffix += ' · Paused';
          }
          return '<option value="' + escapeHtml(m.id) + '">' + escapeHtml(m.name || m.email) + ' (' + statusSuffix + ')</option>';
        }));
      targetSel.innerHTML = opts.join('');
      if (arsSelectedTarget !== '__dept__' && !deptMembers.some((m) => m.id === arsSelectedTarget)) {
        arsSelectedTarget = '__dept__';
      }
      targetSel.value = arsSelectedTarget;
    }

    const isMemberScope = arsSelectedTarget !== '__dept__';
    const memberObj = isMemberScope ? members.find((m) => m.id === arsSelectedTarget) : null;
    const memberIsPriv = memberObj ? !!(memberObj.isAdmin || ['admin', 'owner'].includes(String(memberObj.role || '').toLowerCase())) : false;

    const deptBase = Object.assign({}, roleDefaults.sales || {}, deptDefaults[arsSelectedDept] || {});
    const deptRule = (rules.departments && rules.departments[arsSelectedDept]) || null;
    const indivRule = (isMemberScope && rules.individuals && rules.individuals[arsSelectedTarget]) || null;

    let baseResolved;
    if (isMemberScope && memberObj) {
      const mRoleStr = String(memberObj.role || 'sales').toLowerCase();
      const mRoleRule = (rules.roles && rules.roles[mRoleStr]) || {};
      baseResolved = Object.assign({}, roleDefaults[mRoleStr] || roleDefaults.sales || {}, deptDefaults[arsSelectedDept] || {}, mRoleRule, deptRule || {}, indivRule || {});
    } else {
      baseResolved = Object.assign({}, deptBase, deptRule || {});
    }
    if (baseResolved.login === undefined) baseResolved.login = true;
    if (baseResolved.teamAccess === undefined) baseResolved.teamAccess = memberIsPriv;
    (rules.customControls || []).forEach((cc) => {
      if (baseResolved[cc.key] === undefined) baseResolved[cc.key] = Boolean(cc.defaultEnabled);
    });

    if (!arsDesignerDraft) arsDesignerDraft = Object.assign({}, baseResolved);

    const badgeEl = $('arsDesignerScopeBadge');
    if (badgeEl) {
      if (isMemberScope) {
        badgeEl.textContent = memberIsPriv ? 'Admin / Owner (protected)' : (indivRule ? 'Member override' : 'Inheriting dept/role');
      } else {
        badgeEl.textContent = deptRule ? 'Department rule' : 'Role default';
      }
    }
    const resetBtn = $('btnArsDesignerReset');
    if (resetBtn) {
      resetBtn.disabled = isMemberScope ? (!indivRule || memberIsPriv) : !deptRule;
    }

    const allControls = buildCanonicalArsControls(rules, actorIsTopPower);
    const visibleControls = allControls.filter((ctrl) => {
      if (arsSelectedSurface === 'all') return true;
      const surf = ctrl.surface || 'dashboard';
      return surf === 'both' || surf === arsSelectedSurface;
    });

    const scopeDisplay = isMemberScope && memberObj
      ? (memberObj.name || memberObj.email)
      : ('Everyone in ' + arsSelectedDept);

    const updateArsPlatformContext = () => {
      const ctxBar = $('arsPlatformContextBar');
      const hintEl = $('arsDesignerHint');
      const enabledCount = visibleControls.filter((c) => !!arsDesignerDraft[c.key]).length;
      if (ctxBar) {
        if (arsSelectedSurface === 'field') {
          ctxBar.innerHTML =
            '<span class="ars-surf-pill is-field">Field App</span>' +
            '<strong>app.ktmenergyexperts.co.in</strong>' +
            '<span class="ars-ctx-sep">·</span>' +
            '<span class="muted">' + enabledCount + ' of ' + visibleControls.length + ' Field App accesses enabled for <strong>' + escapeHtml(scopeDisplay) + '</strong></span>';
        } else if (arsSelectedSurface === 'dashboard') {
          ctxBar.innerHTML =
            '<span class="ars-surf-pill">Dashboard</span>' +
            '<strong>cloud.ktmenergyexperts.co.in</strong>' +
            '<span class="ars-ctx-sep">·</span>' +
            '<span class="muted">' + enabledCount + ' of ' + visibleControls.length + ' Dashboard accesses enabled for <strong>' + escapeHtml(scopeDisplay) + '</strong></span>';
        } else {
          ctxBar.innerHTML =
            '<span class="ars-surf-pill is-both">All Platforms</span>' +
            '<strong>Dashboard + Field App</strong>' +
            '<span class="ars-ctx-sep">·</span>' +
            '<span class="muted">' + enabledCount + ' of ' + visibleControls.length + ' total accesses enabled for <strong>' + escapeHtml(scopeDisplay) + '</strong></span>';
        }
      }
      if (hintEl) {
        const platText = arsSelectedSurface === 'field'
          ? 'Field App (app.ktmenergyexperts.co.in)'
          : arsSelectedSurface === 'dashboard'
            ? 'Dashboard (cloud.ktmenergyexperts.co.in)'
            : 'Dashboard & Field App';
        hintEl.textContent = 'Showing ' + platText + ' permissions for ' + scopeDisplay + '. Click Save policy to apply changes.';
      }
    };
    updateArsPlatformContext();

    const grid = $('arsDesignerSwitches');
    if (grid) {
      const cardsHtml = visibleControls.map((ctrl) => {
        const checked = !!arsDesignerDraft[ctrl.key];
        const locked = memberIsPriv && (ctrl.key === 'login' || !ctrl.isCustomControl);
        const surf = ctrl.surface || 'dashboard';
        const surfBadge = surf === 'field'
          ? '<span class="ars-surf-pill is-field">Field App</span>'
          : surf === 'both'
            ? '<span class="ars-surf-pill is-both">Cloud + App</span>'
            : '<span class="ars-surf-pill">Dashboard</span>';
        const gateBadge = ctrl.isCustomControl && ctrl.gate && ctrl.gate !== 'custom' && ARS_GATE_LABELS[ctrl.gate]
          ? '<span class="ars-gate-pill">' + escapeHtml(ARS_GATE_LABELS[ctrl.gate]) + '</span>'
          : '';
        return '<label class="ars-switch-card' + (checked ? ' is-on' : '') + (locked ? ' is-locked' : '') + (surf === 'field' ? ' is-field-card' : '') + '">' +
          '<div class="ars-switch-meta">' +
            '<div class="ars-switch-title-row"><strong>' + escapeHtml(ctrl.label) + '</strong>' + surfBadge + gateBadge + '</div>' +
            '<span class="muted micro">' + escapeHtml(ctrl.description || ctrl.desc || '') + '</span>' +
          '</div>' +
          '<div class="ars-switch-right">' +
            (ctrl.isCustomControl && actorIsTopPower ? '<button type="button" class="ars-ctrl-del" data-del-ctrl="' + escapeHtml(ctrl.key) + '" title="Delete control" aria-label="Delete control">×</button>' : '') +
            '<input type="checkbox" class="ars-designer-cb" data-designer-key="' + escapeHtml(ctrl.key) + '"' + (checked ? ' checked' : '') + (locked ? ' disabled' : '') + '>' +
          '</div>' +
        '</label>';
      }).join('');

      let addCardTile = '';
      if (actorIsTopPower) {
        const targetSurfLabel = arsSelectedSurface === 'field'
          ? 'Field App'
          : arsSelectedSurface === 'dashboard'
            ? 'Dashboard'
            : 'Workspace';
        if (arsAddingCardInline) {
          const gateOptionsHtml = arsSelectedSurface === 'field'
            ? '<option value="custom">Rule: Custom Field capability</option>' +
              '<option value="action:fieldEditTask">Rule: Field App Edit Schedule</option>' +
              '<option value="action:fieldCustomerReport">Rule: Customer Service Report</option>'
            : arsSelectedSurface === 'dashboard'
              ? '<option value="custom">Rule: Custom Dashboard capability</option>' +
                '<option value="panel:proposals">Rule: Quotations Panel</option>' +
                '<option value="panel:amc">Rule: AMC &amp; Maintenance Panel</option>' +
                '<option value="panel:sales">Rule: Sales &amp; CRM Panel</option>' +
                '<option value="panel:reports">Rule: Reports &amp; Analytics</option>' +
                '<option value="panel:gallery">Rule: Project Gallery</option>' +
                '<option value="panel:finance">Rule: Finance &amp; Billing</option>' +
                '<option value="action:amcExcelSync">Rule: AMC Excel Sync</option>' +
                '<option value="action:proposalDelete">Rule: Delete Quotations</option>'
              : '<option value="custom">Rule: Custom capability</option>' +
                '<option value="panel:proposals">Rule: Quotations Panel</option>' +
                '<option value="panel:amc">Rule: AMC &amp; Maintenance Panel</option>' +
                '<option value="panel:sales">Rule: Sales &amp; CRM Panel</option>' +
                '<option value="panel:reports">Rule: Reports &amp; Analytics</option>' +
                '<option value="panel:gallery">Rule: Project Gallery</option>' +
                '<option value="panel:finance">Rule: Finance &amp; Billing</option>' +
                '<option value="action:amcExcelSync">Rule: AMC Excel Sync</option>' +
                '<option value="action:proposalDelete">Rule: Delete Quotations</option>' +
                '<option value="action:fieldEditTask">Rule: Field App Edit Schedule</option>' +
                '<option value="action:fieldCustomerReport">Rule: Customer Service Report</option>';
          const surfPickerHtml = arsSelectedSurface === 'all'
            ? '<select id="arsNewCtrlSurface" class="input input-sm" aria-label="Platform">' +
                '<option value="dashboard">Dashboard</option>' +
                '<option value="field">Field App</option>' +
                '<option value="both">Both</option>' +
              '</select>'
            : '';
          addCardTile =
            '<div class="ars-switch-card ars-add-card-editing" id="arsInlineAddCard">' +
              '<div class="ars-add-card-fields">' +
                '<div class="ars-add-card-top">' +
                  '<input type="text" id="arsNewCtrlLabel" class="input input-sm" maxlength="40" placeholder="New ' + escapeHtml(targetSurfLabel) + ' access name…">' +
                  '<label class="ars-inline-chk" title="Default state"><input type="checkbox" id="arsNewCtrlDefault"> ON</label>' +
                '</div>' +
                '<input type="text" id="arsNewCtrlDesc" class="input input-sm" maxlength="120" placeholder="Short description (optional)">' +
                '<div class="ars-add-card-bottom">' +
                  surfPickerHtml +
                  '<select id="arsNewCtrlGate" class="input input-sm" aria-label="Enforcement rule">' + gateOptionsHtml + '</select>' +
                  '<div class="ars-add-card-btns">' +
                    '<button type="button" id="arsInlineCancelBtn" class="btn btn-sm btn-ghost">Cancel</button>' +
                    '<button type="button" id="arsInlineSaveBtn" class="btn btn-sm btn-primary">Add</button>' +
                  '</div>' +
                '</div>' +
              '</div>' +
            '</div>';
        } else {
          addCardTile =
            '<button type="button" class="ars-switch-card ars-add-blank-card" id="btnArsAddControl">' +
              '<div class="ars-add-blank-inner">' +
                '<span class="ars-add-plus-icon" aria-hidden="true">+</span>' +
                '<div class="ars-switch-meta">' +
                  '<strong>Add ' + escapeHtml(targetSurfLabel) + ' access</strong>' +
                  '<span class="muted micro">Click to create a new access card right here</span>' +
                '</div>' +
              '</div>' +
            '</button>';
        }
      }

      grid.innerHTML = cardsHtml + addCardTile;

      grid.querySelectorAll('.ars-designer-cb').forEach((cb) => {
        cb.addEventListener('change', () => {
          const k = cb.getAttribute('data-designer-key');
          arsDesignerDraft[k] = !!cb.checked;
          cb.closest('.ars-switch-card')?.classList.toggle('is-on', !!cb.checked);
          updateArsPlatformContext();
        });
      });

      $('btnArsAddControl')?.addEventListener('click', () => {
        arsAddingCardInline = true;
        renderArsDesigner();
        $('arsNewCtrlLabel')?.focus();
      });

      $('arsInlineCancelBtn')?.addEventListener('click', () => {
        arsAddingCardInline = false;
        renderArsDesigner();
      });

      const submitNewAccessCard = async () => {
        const label = ($('arsNewCtrlLabel')?.value || '').trim();
        const description = ($('arsNewCtrlDesc')?.value || '').trim();
        const surface = arsSelectedSurface === 'field'
          ? 'field'
          : arsSelectedSurface === 'dashboard'
            ? 'dashboard'
            : (($('arsNewCtrlSurface')?.value || 'dashboard').trim());
        const gate = ($('arsNewCtrlGate')?.value || 'custom').trim();
        const defaultEnabled = Boolean($('arsNewCtrlDefault')?.checked);
        if (!label) {
          toast('Enter an access title', 'err');
          $('arsNewCtrlLabel')?.focus();
          return;
        }
        const prefix = surface === 'field' ? 'fld_' : surface === 'both' ? 'all_' : 'dsh_';
        const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32) || 'access';
        const key = (prefix + slug).slice(0, 40);
        const saveBtn = $('arsInlineSaveBtn');
        if (saveBtn) saveBtn.disabled = true;
        try {
          const res = await api.saveArsControl({ action: 'add', key, label, description, surface, gate, defaultEnabled });
          if (res && res.rules) arsPayload.rules = res.rules;
          if (res && res.rules && res.rules.version) arsPayload.version = res.rules.version;
          arsAddingCardInline = false;
          arsDesignerDraft[key] = defaultEnabled;
          renderArsPanel();
          toast('Access added: ' + label, 'ok');
        } catch (err) {
          toast(err.message || 'Could not add custom access', 'err');
          if (saveBtn) saveBtn.disabled = false;
        }
      };

      $('arsInlineSaveBtn')?.addEventListener('click', submitNewAccessCard);
      ['arsNewCtrlLabel', 'arsNewCtrlDesc'].forEach((inpId) => {
        $(inpId)?.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            submitNewAccessCard();
          } else if (ev.key === 'Escape') {
            ev.preventDefault();
            arsAddingCardInline = false;
            renderArsDesigner();
          }
        });
      });

      grid.querySelectorAll('[data-del-ctrl]').forEach((btn) => {
        btn.addEventListener('click', async (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const key = btn.getAttribute('data-del-ctrl');
          try {
            const res = await api.saveArsControl({ removeKey: key, action: 'remove', key });
            if (res && res.rules) arsPayload.rules = res.rules;
            if (res && res.rules && res.rules.version) arsPayload.version = res.rules.version;
            if (arsDesignerDraft) delete arsDesignerDraft[key];
            renderArsPanel();
            toast('Custom access card removed', 'ok');
          } catch (err) {
            toast(err.message || 'Could not remove control', 'err');
          }
        });
      });
    }
  }

  function renderArsPanel() {
    if (!arsPayload) return;
    renderArsDesigner();
  }

  function wireArsHandlers() {
    if (wireArsHandlers._wired) return;
    wireArsHandlers._wired = true;
    document.querySelectorAll('#teamSubtabs [data-team-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTeamTab(btn.getAttribute('data-team-tab')));
    });
    $('btnArsRefresh')?.addEventListener('click', refreshArsPanel);
    $('arsDesignerSurface')?.addEventListener('change', (ev) => {
      arsSelectedSurface = ev.target.value || 'dashboard';
      arsAddingCardInline = false;
      renderArsDesigner();
    });
    $('arsDeptDropdownBtn')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const menu = $('arsDeptDropdownMenu');
      if (!menu) return;
      const willOpen = menu.hidden;
      menu.hidden = !willOpen;
      $('arsDeptDropdownBtn')?.setAttribute('aria-expanded', String(willOpen));
    });
    $('arsDeptDropdownMenu')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
    });
    $('arsDeptCustomAddBtn')?.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      submitCustomArsDept();
    });
    $('arsDeptCustomInput')?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        submitCustomArsDept();
      } else if (ev.key === 'Escape') {
        closeArsDeptMenu();
      }
    });
    document.addEventListener('click', (ev) => {
      const wrap = $('arsDeptDropdownWrap');
      if (wrap && !wrap.contains(ev.target)) closeArsDeptMenu();
    });
    $('arsDesignerDept')?.addEventListener('change', (ev) => {
      const val = ev.target.value;
      if (!val) return;
      arsSelectedDept = val;
      arsSelectedTarget = '__dept__';
      arsDesignerDraft = null;
      closeArsDeptMenu();
      renderArsDesigner();
    });
    $('arsDesignerTarget')?.addEventListener('change', (ev) => {
      arsSelectedTarget = ev.target.value || '__dept__';
      arsDesignerDraft = null;
      renderArsDesigner();
    });
    $('btnArsDesignerSave')?.addEventListener('click', async () => {
      if (!arsPayload || !arsDesignerDraft) return;
      const btn = $('btnArsDesignerSave');
      btn.disabled = true;
      try {
        // Bridge for older Worker deployments that haven't yet promoted fieldApp* keys into ARS_PERMISSION_KEYS
        const serverHasNativeFieldKeys = ((arsPayload.permissions || []).some((p) => p && p.key === 'fieldAppLogin'));
        if (!serverHasNativeFieldKeys) {
          const existingCustomKeys = new Set(((arsPayload.rules && arsPayload.rules.customControls) || []).map((c) => c.key));
          const fieldMeta = ARS_CANONICAL_CONTROLS.filter((c) => c.surface === 'field');
          for (const fm of fieldMeta) {
            if (typeof arsDesignerDraft[fm.key] === 'boolean' && !existingCustomKeys.has(fm.key)) {
              try {
                const r = await api.saveArsControl({
                  action: 'add',
                  key: fm.key,
                  label: fm.label,
                  description: fm.description,
                  surface: 'field',
                  defaultEnabled: fm.key === 'fieldAppLogin' || fm.key === 'fieldScheduleSelf'
                });
                if (r && r.rules && r.rules.version) arsPayload.version = r.rules.version;
              } catch (_) {}
            }
          }
        }
        if (arsSelectedTarget !== '__dept__') {
          const res = await api.saveArsIndividual(arsSelectedTarget, arsDesignerDraft, false, arsPayload.version);
          if (arsSelectedTarget === user.id && res && res.member && res.member.permissions) {
            user.permissions = res.member.permissions;
            if (res.member.arsGates) user.arsGates = res.member.arsGates;
            showApp();
          }
          toast('Saved member policy override', 'ok');
        } else {
          await api.saveArsDepartment(arsSelectedDept, arsDesignerDraft, false, arsPayload.version);
          toast('Saved policy for ' + arsSelectedDept, 'ok');
        }
        arsDesignerDraft = null;
        await refreshArsPanel();
      } catch (err) {
        if (err && err.status === 409) refreshArsPanel();
        toast(err.message || 'Could not save policy', 'err');
      } finally {
        btn.disabled = false;
      }
    });
    $('btnArsDesignerReset')?.addEventListener('click', async () => {
      if (!arsPayload) return;
      try {
        if (arsSelectedTarget !== '__dept__') {
          await api.saveArsIndividual(arsSelectedTarget, null, true, arsPayload.version);
          toast('Reset member to department/role policy', 'ok');
        } else {
          await api.saveArsDepartment(arsSelectedDept, null, true, arsPayload.version);
          toast('Reset ' + arsSelectedDept + ' to role defaults', 'ok');
        }
        arsDesignerDraft = null;
        await refreshArsPanel();
      } catch (err) {
        toast(err.message || 'Could not reset rule', 'err');
      }
    });
    $('btnRequestsRefresh')?.addEventListener('click', loadAccessRequests);
    $('requestsStatusFilter')?.addEventListener('change', loadAccessRequests);
  }

  /* ---------- Admin Access & Mail Requests Tab ---------- */
  let reqListBusy = false;
  async function loadAccessRequests() {
    const list = $('accessRequestsList');
    if (!list || !canManage() || reqListBusy) return;
    reqListBusy = true;
    list.innerHTML = '<p class="empty">Loading requests…</p>';
    try {
      const r = await api.listAccessRequests();
      const all = (r && r.requests) || [];
      const pendingCount = all.filter((x) => x.status === 'pending').length;
      if ($('teamRequestsBadge')) {
        $('teamRequestsBadge').textContent = String(pendingCount);
        $('teamRequestsBadge').hidden = pendingCount === 0;
      }
      const modeFilter = ($('requestsStatusFilter') && $('requestsStatusFilter').value) || 'pending';
      const rows = modeFilter === 'pending' ? all.filter((x) => x.status === 'pending') : all;
      if (!rows.length) {
        list.innerHTML = '<p class="empty">' + (modeFilter === 'pending' ? 'No pending requests right now.' : 'No access or mail requests recorded.') + '</p>';
        return;
      }
      list.innerHTML = rows.map((req) => {
        const isMail = req.kind === 'mail';
        const statusCls = req.status === 'approved' ? 'ready' : req.status === 'denied' ? 'rejected' : 'sent';
        const what = isMail ? 'Work mail notifications turned off' : ('Access request: ' + (req.permLabel || req.permKey));
        const actions = req.status === 'pending'
          ? ('<div class="req-card-actions">' +
              '<input type="text" class="input input-sm req-note-input" data-req-note="' + escapeHtml(req.id) + '" maxlength="200" placeholder="Optional note to member…">' +
              (isMail
                ? '<button type="button" class="btn btn-sm btn-secondary req-decide-btn" data-req-id="' + escapeHtml(req.id) + '" data-decision="approved">Acknowledge off</button>' +
                  '<button type="button" class="btn btn-sm btn-primary req-decide-btn" data-req-id="' + escapeHtml(req.id) + '" data-decision="denied" data-mail-on="1">Turn mail back on</button>'
                : '<button type="button" class="btn btn-sm btn-primary req-decide-btn" data-req-id="' + escapeHtml(req.id) + '" data-decision="approved">Approve</button>' +
                  '<button type="button" class="btn btn-sm btn-danger-soft req-decide-btn" data-req-id="' + escapeHtml(req.id) + '" data-decision="denied">Deny</button>') +
            '</div>')
          : (req.decisionNote ? '<p class="micro muted">Note: ' + escapeHtml(req.decisionNote) + '</p>' : '');
        return '<article class="req-admin-card">' +
          '<div class="req-card-top">' +
            '<span class="team-mini-av' + (req.hasPhoto ? ' has-photo' : '') + '">' + avatarInnerHtml({ id: req.userId, name: req.userName, hasPhoto: req.hasPhoto }, '?') + '</span>' +
            '<div class="req-card-meta">' +
              '<strong>' + escapeHtml(req.userName || 'Member') + '</strong> <span class="muted micro">(' + escapeHtml(req.userEmail || '') + (req.department ? ' · ' + escapeHtml(req.department) : '') + ')</span>' +
              '<div class="micro" style="margin-top:2px;">' + escapeHtml(what) + '</div>' +
              (req.reason ? '<div class="muted micro">Reason: ' + escapeHtml(req.reason) + '</div>' : '') +
            '</div>' +
            '<span class="badge ' + statusCls + '">' + escapeHtml(req.status) + '</span>' +
          '</div>' +
          actions +
        '</article>';
      }).join('');

      list.querySelectorAll('.req-decide-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-req-id');
          const decision = btn.getAttribute('data-decision');
          const mailOn = btn.getAttribute('data-mail-on') === '1';
          const noteEl = list.querySelector('[data-req-note="' + CSS.escape(id) + '"]');
          const note = (noteEl && noteEl.value || '').trim();
          btn.disabled = true;
          try {
            await api.decideAccessRequest(id, decision, note, mailOn);
            toast(decision === 'approved' ? 'Request approved' : (mailOn ? 'Work mail turned back on' : 'Request denied'), 'ok');
            await loadAccessRequests();
            if ($('teamTabArs')?.classList.contains('on')) refreshArsPanel();
          } catch (err) {
            toast(err.message || 'Could not decide request', 'err');
            btn.disabled = false;
          }
        });
      });
    } catch (err) {
      list.innerHTML = '<p class="empty">' + escapeHtml(err.message || 'Could not load requests') + '</p>';
    } finally {
      reqListBusy = false;
    }
  }

  /* ---------- Profile Avatar Cropper, Theme Sync, Mail-Off & Self Access Requests ---------- */
  let cropImg = null;
  let cropScale = 1;
  let cropOffX = 0;
  let cropOffY = 0;

  function drawAvatarCropCanvas() {
    const canvas = $('avatarCropCanvas');
    if (!canvas || !cropImg) return;
    const ctx = canvas.getContext('2d');
    const S = canvas.width;
    ctx.clearRect(0, 0, S, S);
    const baseScale = Math.max(S / cropImg.width, S / cropImg.height);
    const w = cropImg.width * baseScale * cropScale;
    const h = cropImg.height * baseScale * cropScale;
    const maxDx = Math.max(0, (w - S) / 2);
    const maxDy = Math.max(0, (h - S) / 2);
    cropOffX = Math.max(-maxDx, Math.min(maxDx, cropOffX));
    cropOffY = Math.max(-maxDy, Math.min(maxDy, cropOffY));
    ctx.drawImage(cropImg, (S - w) / 2 + cropOffX, (S - h) / 2 + cropOffY, w, h);
    ctx.save();
    ctx.fillStyle = 'rgba(15, 23, 42, 0.48)';
    ctx.beginPath();
    ctx.rect(0, 0, S, S);
    ctx.arc(S / 2, S / 2, S / 2 - 8, 0, Math.PI * 2, true);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(S / 2, S / 2, S / 2 - 8, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  function exportCroppedAvatarDataUrl() {
    if (!cropImg) return '';
    const viewS = 220;
    const outS = 176;
    const c = document.createElement('canvas');
    c.width = outS;
    c.height = outS;
    const ctx = c.getContext('2d');
    const baseScale = Math.max(viewS / cropImg.width, viewS / cropImg.height);
    const ratio = outS / viewS;
    const w = cropImg.width * baseScale * cropScale * ratio;
    const h = cropImg.height * baseScale * cropScale * ratio;
    const dx = cropOffX * ratio;
    const dy = cropOffY * ratio;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outS, outS);
    ctx.drawImage(cropImg, (outS - w) / 2 + dx, (outS - h) / 2 + dy, w, h);
    let url = c.toDataURL('image/jpeg', 0.86);
    if (url.length > 58000) url = c.toDataURL('image/jpeg', 0.68);
    return url;
  }

  function wireAvatarCropper() {
    if (wireAvatarCropper._wired) return;
    wireAvatarCropper._wired = true;
    const input = $('profilePhotoInput');
    const dlg = $('avatarCropDialog');
    const canvas = $('avatarCropCanvas');
    const zoom = $('avatarZoomSlider');
    if (input && dlg && canvas) {
      input.addEventListener('change', (ev) => {
        const file = ev.target.files && ev.target.files[0];
        ev.target.value = '';
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          const img = new Image();
          img.onload = () => {
            cropImg = img;
            cropScale = 1;
            cropOffX = 0;
            cropOffY = 0;
            if (zoom) zoom.value = '1';
            if ($('avatarCropMsg')) $('avatarCropMsg').textContent = '';
            drawAvatarCropCanvas();
            if (typeof dlg.showModal === 'function') dlg.showModal();
            else dlg.setAttribute('open', '');
          };
          img.onerror = () => toast('Could not decode that image', 'err');
          img.src = String(reader.result || '');
        };
        reader.readAsDataURL(file);
      });
      zoom?.addEventListener('input', () => {
        cropScale = Number(zoom.value) || 1;
        drawAvatarCropCanvas();
      });
      let dragging = false;
      let startX = 0;
      let startY = 0;
      canvas.addEventListener('pointerdown', (e) => {
        dragging = true;
        startX = e.clientX;
        startY = e.clientY;
        canvas.setPointerCapture?.(e.pointerId);
      });
      canvas.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        cropOffX += e.clientX - startX;
        cropOffY += e.clientY - startY;
        startX = e.clientX;
        startY = e.clientY;
        drawAvatarCropCanvas();
      });
      ['pointerup', 'pointercancel'].forEach((evt) => canvas.addEventListener(evt, () => { dragging = false; }));
    }
    $('avatarCropClose')?.addEventListener('click', () => closeDialog('avatarCropDialog'));
    $('avatarCropCancel')?.addEventListener('click', () => closeDialog('avatarCropDialog'));
    $('avatarCropSave')?.addEventListener('click', async () => {
      const btn = $('avatarCropSave');
      if (!cropImg) return;
      const dataUrl = exportCroppedAvatarDataUrl();
      if (!dataUrl) { toast('Could not process photo', 'err'); return; }
      btn.disabled = true;
      try {
        const out = await api.updateProfile({ photo: dataUrl });
        if (out && out.user) user = out.user;
        closeDialog('avatarCropDialog');
        showApp();
        if (canManage()) refreshTeamPanel();
        toast('Profile photo updated', 'ok');
      } catch (err) {
        if ($('avatarCropMsg')) $('avatarCropMsg').textContent = err.message || 'Upload failed';
        toast(err.message || 'Could not upload photo', 'err');
      } finally {
        btn.disabled = false;
      }
    });
    $('btnRemovePhoto')?.addEventListener('click', async () => {
      const btn = $('btnRemovePhoto');
      btn.disabled = true;
      try {
        const out = await api.updateProfile({ photo: null });
        if (out && out.user) user = out.user;
        showApp();
        if (canManage()) refreshTeamPanel();
        toast('Profile photo removed', 'ok');
      } catch (err) {
        toast(err.message || 'Could not remove photo', 'err');
      } finally {
        btn.disabled = false;
      }
    });
  }

  function wireThemeCloudSync() {
    if (wireThemeCloudSync._wired) return;
    wireThemeCloudSync._wired = true;
    const persistTheme = async (val) => {
      if (!user || !['', 'light', 'dark', 'system'].includes(val)) return;
      if (String(user.theme || '') === val) return;
      try {
        const out = await api.updateProfile({ theme: val });
        if (out && out.user) user = out.user;
        if ($('profileThemeSelect')) $('profileThemeSelect').value = user.theme || '';
      } catch (_) {}
    };
    $('dashboardTheme')?.addEventListener('change', (ev) => {
      persistTheme(ev.target.value);
    });
    $('profileThemeSelect')?.addEventListener('change', (ev) => {
      const val = ev.target.value;
      if (['light', 'dark', 'system'].includes(val)) applyDashboardTheme(val);
      persistTheme(val);
    });
  }

  function syncProfileMailControls() {
    if (!user) return;
    const pill = $('profileMailStatusPill');
    const btn = $('btnProfileMailToggle');
    const inp = $('profileMailOffReason');
    const hint = $('profileMailHint');
    const off = !!user.mailOff;
    if (pill) {
      pill.textContent = off ? 'Paused' : 'Active';
      pill.classList.toggle('is-off', off);
    }
    if (btn) btn.textContent = off ? 'Turn mail on' : 'Turn mail off';
    if (inp) inp.value = user.mailOffReason || '';
    if (hint) {
      hint.textContent = off
        ? 'Work mail notifications are paused. Your administrator can review or re-enable them.'
        : 'Account updates, access approvals, and password alerts go to your work email.';
    }
  }

  const CORE_CAPABILITY_LABELS = [
    { key: 'allProposals', label: 'All Quotations View' },
    { key: 'quotationsWrite', label: 'Edit Quotations' },
    { key: 'exportShare', label: 'Share & PDF Export' },
    { key: 'amcSitesWrite', label: 'Manage AMC Sites' },
    { key: 'amcTasksAssign', label: 'Assign AMC Visits' },
    { key: 'amcWorkRecord', label: 'Field Work Logs' },
    { key: 'galleryWrite', label: 'Upload Project Gallery' },
    { key: 'analytics', label: 'Analytics & Sales CRM' }
  ];

  async function renderProfileAccessCard() {
    if (!user) return;
    const grid = $('myEffectivePerms');
    const reqBtn = $('btnToggleAccessReqForm');
    const sel = $('reqAccessPerm');
    const myListEl = $('myAccessRequestsList');
    const map = user.permissions || user.capabilities || {};
    const customCtrls = Array.isArray(user.customControls) ? user.customControls : [];
    const items = CORE_CAPABILITY_LABELS.concat(customCtrls.map((c) => ({ key: c.key, label: c.label })));
    if (grid) {
      grid.innerHTML = items.map((p) => {
        const on = !!map[p.key];
        return '<span class="perm-pill ' + (on ? 'is-on' : 'is-off') + '">' +
          '<span class="perm-dot" aria-hidden="true"></span>' + escapeHtml(p.label) +
        '</span>';
      }).join('');
    }
    const missing = items.filter((p) => !map[p.key]);
    const isTop = !!(user.isAdmin || ['admin', 'owner'].includes(String(user.role || '').toLowerCase()));
    if (reqBtn) reqBtn.hidden = isTop || missing.length === 0;
    if (sel) {
      sel.innerHTML = missing.map((p) => '<option value="' + escapeHtml(p.key) + '">' + escapeHtml(p.label) + '</option>').join('');
    }
    if (!isTop && myListEl && api.listAccessRequests) {
      try {
        const r = await api.listAccessRequests();
        const mine = (r && r.requests) || [];
        if (!mine.length) {
          myListEl.hidden = true;
          myListEl.innerHTML = '';
        } else {
          myListEl.hidden = false;
          myListEl.innerHTML = '<h4>Recent requests</h4>' + mine.slice(0, 6).map((req) => {
            const cls = req.status === 'approved' ? 'ready' : req.status === 'denied' ? 'rejected' : 'sent';
            const title = req.kind === 'mail' ? 'Work mail pause' : (req.permLabel || req.permKey);
            return '<div class="my-req-row">' +
              '<span><strong>' + escapeHtml(title) + '</strong>' + (req.decisionNote ? ' <span class="muted micro">· ' + escapeHtml(req.decisionNote) + '</span>' : '') + '</span>' +
              '<span class="badge ' + cls + '">' + escapeHtml(req.status) + '</span>' +
            '</div>';
          }).join('');
        }
      } catch (_) {}
    } else if (myListEl) {
      myListEl.hidden = true;
    }
  }

  function wireProfileExtras() {
    if (wireProfileExtras._wired) return;
    wireProfileExtras._wired = true;
    $('btnProfileMailToggle')?.addEventListener('click', async () => {
      if (!user) return;
      const nextOff = !user.mailOff;
      const reason = ($('profileMailOffReason')?.value || '').trim();
      const btn = $('btnProfileMailToggle');
      btn.disabled = true;
      try {
        const out = await api.updateProfile({ mailOff: nextOff, mailOffReason: reason });
        if (out && out.user) user = out.user;
        syncProfileMailControls();
        renderProfileAccessCard();
        toast(nextOff ? 'Work mail paused — administrator notified' : 'Work mail notifications turned on', 'ok');
      } catch (err) {
        toast(err.message || 'Could not update mail preference', 'err');
      } finally {
        btn.disabled = false;
      }
    });
    $('btnToggleAccessReqForm')?.addEventListener('click', () => {
      const wrap = $('accessRequestFormWrap');
      if (wrap) wrap.hidden = !wrap.hidden;
    });
    $('btnCancelAccessReq')?.addEventListener('click', () => {
      if ($('accessRequestFormWrap')) $('accessRequestFormWrap').hidden = true;
    });
    $('btnSubmitAccessReq')?.addEventListener('click', async () => {
      const permKey = ($('reqAccessPerm')?.value || '').trim();
      const reason = ($('reqAccessReason')?.value || '').trim();
      const msg = $('reqAccessMsg');
      if (!permKey) return;
      const btn = $('btnSubmitAccessReq');
      btn.disabled = true;
      if (msg) msg.textContent = '';
      try {
        await api.submitAccessRequest(permKey, reason);
        if ($('reqAccessReason')) $('reqAccessReason').value = '';
        if ($('accessRequestFormWrap')) $('accessRequestFormWrap').hidden = true;
        toast('Access request sent to administrator', 'ok');
        await renderProfileAccessCard();
      } catch (err) {
        if (msg) msg.textContent = err.message || 'Could not submit request';
        toast(err.message || 'Could not submit request', 'err');
      } finally {
        btn.disabled = false;
      }
    });
  }

  /* ---------- Security: Eye toggles, strength rules & Self Active Sessions ---------- */
  function wireSecurityExtras() {
    if (wireSecurityExtras._wired) return;
    wireSecurityExtras._wired = true;
    document.querySelectorAll('.pw-eye[data-pw-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const inp = $(btn.getAttribute('data-pw-target'));
        if (!inp) return;
        const show = inp.type === 'password';
        inp.type = show ? 'text' : 'password';
        btn.textContent = show ? 'Hide' : 'Show';
        btn.setAttribute('aria-label', (show ? 'Hide' : 'Show') + ' password');
      });
    });
    const updatePwRules = () => {
      const v1 = ($('newPassword') && $('newPassword').value) || '';
      const v2 = ($('newPassword2') && $('newPassword2').value) || '';
      const checks = {
        len: v1.length >= 8 && !/\s/.test(v1),
        up: /[A-Z]/.test(v1),
        low: /[a-z]/.test(v1),
        num: /[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(v1),
        match: v1.length >= 8 && v1 === v2
      };
      document.querySelectorAll('#secPwRules li[data-rule]').forEach((li) => {
        li.classList.toggle('ok', !!checks[li.getAttribute('data-rule')]);
      });
    };
    $('newPassword')?.addEventListener('input', updatePwRules);
    $('newPassword2')?.addEventListener('input', updatePwRules);
    $('btnRefreshMySessions')?.addEventListener('click', loadMySessions);
    $('btnRevokeOtherSessions')?.addEventListener('click', async () => {
      const btn = $('btnRevokeOtherSessions');
      btn.disabled = true;
      try {
        const res = await api.revokeOtherSessions();
        toast('Signed out ' + ((res && res.revoked) || 0) + ' other device(s)', 'ok');
        await loadMySessions();
      } catch (err) {
        toast(err.message || 'Could not sign out other devices', 'err');
      } finally {
        btn.disabled = false;
      }
    });
  }

  let mySessionsReq = 0;
  async function loadMySessions() {
    const box = $('myDevicesList');
    if (!box || !user || !api.listMySessions) return;
    const reqId = ++mySessionsReq;
    box.innerHTML = '<p class="micro muted">Loading your devices…</p>';
    try {
      const r = await api.listMySessions();
      if (reqId !== mySessionsReq) return;
      const sessions = (r && r.sessions) || [];

      const others = sessions.filter((s) => !s.isCurrent).length;
      if ($('btnRevokeOtherSessions')) $('btnRevokeOtherSessions').hidden = others === 0;
      if (!sessions.length) {
        box.innerHTML = '<p class="micro muted">No active sessions found.</p>';
        return;
      }
      box.innerHTML = sessions.map((s) => {
        const seen = fmtSessionTime(s.lastSeen || s.createdAt);
        const btn = s.isCurrent
          ? '<span class="badge ready">This device</span>'
          : '<button type="button" class="btn btn-sm btn-ghost my-sess-revoke" data-prefix="' + escapeHtml(s.tokenPrefix) + '">Sign out</button>';
        return '<div class="my-device-row">' +
          '<div class="my-device-info">' +
            '<strong>' + escapeHtml(s.device || 'Web browser') + '</strong>' +
            '<div class="muted micro">' + escapeHtml([s.ip || 'IP unknown', 'Active ' + seen].join(' · ')) + '</div>' +
          '</div>' +
          btn +
        '</div>';
      }).join('');
      box.querySelectorAll('.my-sess-revoke').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            await api.revokeMySession(btn.getAttribute('data-prefix'));
            toast('Signed out device', 'ok');
            await loadMySessions();
          } catch (err) {
            btn.disabled = false;
            toast(err.message || 'Could not revoke session', 'err');
          }
        });
      });
    } catch (err) {
      if (reqId !== mySessionsReq) return;
      box.innerHTML = '<p class="micro muted">Could not load signed-in devices.</p>';
    }
  }

  /* ---------- Real-Time Selective Sync Engine ---------- */
  let lastSyncTokens = null;
  let syncInFlight = false;

  async function pollSyncState(opts = {}) {
    if (!user || syncInFlight || document.hidden) return;
    syncInFlight = true;
    try {
      const state = await api.syncState();
      if (!state) return;
      const tokens = state.scopes || state;
      if (state.badges && typeof state.badges.amcAttention === 'number') {
        updateAmcNavBadge({ overdueVisits: state.badges.amcAttention, serviceDueThisMonth: 0 });
      }
      if (!lastSyncTokens || opts.initOnly) {
        lastSyncTokens = Object.assign({}, tokens);
        return;
      }
      const changed = [];
      ['proposals', 'tasks', 'amc', 'feedback', 'gallery', 'activity', 'team', 'notifications', 'crm', 'finance'].forEach((k) => {
        if (tokens[k] && tokens[k] !== lastSyncTokens[k]) changed.push(k);
      });
      lastSyncTokens = Object.assign({}, tokens);
      const amcChangedLocally = changed.includes('amc');
      for (const scope of changed) await applySyncScope(scope, true);
      if (!amcChangedLocally && $('panel-amc')?.classList.contains('on') && amcExcelSync && amcExcelSync.configured && !amcSyncInFlight && (Date.now() - amcLastRemoteCheckAt >= 12000)) {
        checkAmcExcelStatus(false);
      }
    } catch (err) {
      if (err && err.status === 401) {
        setAuthMode('login');
        showAuthError('Your session expired. Please sign in again.');
        showAuth();
      }
    } finally {
      syncInFlight = false;
    }
  }

  async function applySyncScope(scope, fromPoll = false) {
    if (!user) return;
    if (!fromPoll && !document.hidden) {
      /* Also bump local cache token on cross-tab broadcast */
      lastSyncTokens = null;
    }
    if (scope === 'proposals' || scope === 'all') {
      await refreshAll();
    }
    if (scope === 'tasks') {
      if ($('panel-tasks')?.classList.contains('on')) await refreshTasksPanel();
      else await refreshTasksBadge();
    }
    if (scope === 'amc') {
      if ($('panel-amc')?.classList.contains('on')) await refreshAmcPanel();
      else {
        try {
          const r = await api.listAmc({ skipSync: '1' });
          if (r && r.summary) { amcSummary = r.summary; updateAmcNavBadge(r.summary); }
          /* Keep the "(AMC)" rows in Tasks in step with AMC & Maintenance. */
          if (r && Array.isArray(r.tasks) && (amcLoadedOnce || amcTasksLoadedForTasks)) amcTasks = r.tasks;
        } catch (_) {}
      }
      if ($('panel-tasks')?.classList.contains('on')) renderTasks(taskRows);
    }
    if (scope === 'crm') {
      await refreshCrmPanel(true);
      if ($('panel-tasks')?.classList.contains('on')) renderTasks(taskRows);
    }
    if (scope === 'finance') {
      await refreshFinancePanel(true);
    }
    if (scope === 'gallery' && $('panel-gallery')?.classList.contains('on')) {
      await refreshGalleryPanel();
    }
    if (scope === 'feedback' && window.QSFeedback && $('panel-feedback')?.classList.contains('on')) {
      window.QSFeedback.open();
    }
    if (scope === 'notifications') {
      if ($('panel-activity')?.classList.contains('on')) await refreshActivityPanel();
      else await refreshAll();
    }
    if (scope === 'activity') {
      if ($('panel-activity')?.classList.contains('on')) await refreshActivityPanel();
      if (canManage() && $('activityCard') && !document.querySelector('[data-settings-section="activity"]')?.hidden) {
        await loadActivityLog();
      }
    }
    if (scope === 'team') {
      try {
        const freshUser = await api.currentUser();
        if (freshUser) {
          user = freshUser;
          showApp();
          syncProfileMailControls();
          if (!document.querySelector('[data-settings-section="profile"]')?.hidden) {
            renderProfileAccessCard();
          }
        }
      } catch (err) {
        if (err && err.status === 401) { showAuth(); return; }
      }
      if (canManage()) {
        if ($('teamCard') && !document.querySelector('[data-settings-section="team"]')?.hidden) {
          await refreshTeamPanel();
          if ($('teamTabArs')?.classList.contains('on')) await refreshArsPanel();
          await loadAccessRequests();
        }
        if ($('activityCard') && !document.querySelector('[data-settings-section="activity"]')?.hidden) {
          await loadActivityLog();
        }
        if ($('sessionsCard') && !document.querySelector('[data-settings-section="sessions"]')?.hidden) {
          await loadSessions();
        }
      }
      if ($('settingsConnections') && !document.querySelector('[data-settings-section="connections"]')?.hidden) {
        document.dispatchEvent(new CustomEvent('qs:workspace-sync'));
      }
    }
  }

  /* ==========================================================================
     KTM CRM, Sales, Leads, Digital Marketing & Workflow Automations OS
     ========================================================================== */
  const CRM_STAGE_LIST = ['New', 'Contacted', 'Site Survey', 'Quoted', 'Negotiation', 'Won', 'Lost'];
  const CRM_KANBAN_STAGES = ['New', 'Contacted', 'Site Survey', 'Quoted', 'Negotiation', 'Won', 'Lost'];
  const CRM_CHANNELS_CATALOG = [
    { key: 'Solar Enquiry Page', provider: 'solar-enquiry', name: 'Solar Enquiry & Subsidy Page (/enquiry)', tag: 'Live Instant Calculator & QR', desc: 'Public PM Surya Ghar ₹78,000 subsidy & TOPCon calculator page with 10-digit phone deduplication.', color: '#ea580c' },
    { key: 'WhatsApp', provider: 'whatsapp', name: 'WhatsApp Business & Stage Templates', tag: 'Click-to-Chat + WaBa Cloud API', desc: '1-click stage-smart Solar EPC WhatsApp messages + Meta WaBa Cloud inbound/outbound sync.', color: '#16a34a' },
    { key: 'Facebook Ads', provider: 'meta', name: 'Facebook Lead Ads (Meta)', tag: 'Official Meta Leadgen Webhook', desc: 'Verified Meta hub.challenge webhook + Graph API v20.0 leadgen_id field pull.', color: '#2563eb' },
    { key: 'Instagram', provider: 'meta', name: 'Instagram Reels & DM Lead Ads', tag: 'Meta Graph API + Bio Link', desc: 'Automatic capture from Instagram Lead Forms, solar reel ad campaigns & bio /enquiry link.', color: '#db2777' },
    { key: 'Google Ads', provider: 'googleAds', name: 'Google Ads Lead Form Webhook', tag: 'Official google_key Webhook', desc: 'Direct Google Ads Lead Form Extension webhook mapping FULL_NAME, PHONE_NUMBER & CITY.', color: '#d97706' },
    { key: 'IndiaMART', provider: 'indiamart', name: 'IndiaMART Lead Manager API v2', tag: 'Server-to-Server Pull Sync', desc: '1-click pull from IndiaMART Seller CRM API v2 with UNIQUE_QUERY_ID & 10-digit mobile deduplication.', color: '#b91c1c' },
    { key: 'JustDial', provider: 'justdial', name: 'JustDial Solar Marketplace', tag: 'HTTP GET / POST Push Webhook', desc: 'Captures JustDial solar rooftop enquiries with leadid & 10-digit phone deduplication.', color: '#c2410c' },
    { key: 'Website', provider: 'website', name: 'Website & Portfolio Form', tag: 'CORS Public Enquiry API', desc: 'Ready-to-embed HTML solar enquiry form & public portfolio conversion capture.', color: '#4f46e5' },
    { key: 'Google Forms', provider: 'googleForms', name: 'Google Forms & Sheets Bridge', tag: '1-Second Apps Script Sync', desc: 'Streams housing society survey forms & field spreadsheet rows directly into CRM.', color: '#7c3aed' },
    { key: 'Society Camp', provider: '', name: 'Housing Society / RWA Camps', tag: 'Common-Meter Solar Pipeline', desc: 'Dedicated society AGM sessions, ₹18,000/kW RWA subsidy proposals & committee follow-ups.', color: '#0891b2' },
    { key: 'Referral', provider: '', name: 'Customer Referrals & Partners', tag: 'High-Trust EPC Network', desc: 'High-conversion referrals from commissioned KTM solar homeowners, architects & dealers.', color: '#059669' }
  ];
  const CRM_SOURCE_COLORS = ['#f97316', '#2563eb', '#10b981', '#8b5cf6', '#ec4899', '#eab308', '#06b6d4', '#64748b'];
  const CRM_ICO = {
    users: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    briefcase: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>',
    check: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    cross: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/></svg>',
    bolt: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
    inbox: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>',
    compass: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>',
    doc: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',
    clock: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
    megaphone: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/></svg>',
    link: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
    target: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></svg>',
    trend: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>',
    userMini: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:-1px;margin-right:3px;"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>'
  };

  let crmState = {
    loaded: false,
    loading: false,
    fallbackLocal: false,
    tab: 'overview',
    leadsView: 'kanban',
    stageFilter: 'All',
    sourceFilter: 'All',
    categoryFilter: 'All',
    ownerFilter: 'All',
    search: '',
    activeLeadId: '',
    utmUrl: (typeof window !== 'undefined' && window.location ? window.location.origin + '/enquiry' : 'https://cloud.ktmenergyexperts.co.in/enquiry'),
    utmSource: 'instagram',
    utmMedium: 'paid_social',
    utmCampaign: 'pune_rooftop_solar',
    utmResult: '',
    leads: [],
    campaigns: [],
    automations: [],
    members: [],
    intakeKey: '',
    channelConfigs: {},
    dragLeadId: '',
    studioTasks: [],
    studioActivity: [],
    calMonth: '',
    calDay: '',
    canManageCrm: true,
    targets: { monthlyRevenueTarget: 2500000, monthlyKwTarget: 45, monthlyDealsTarget: 8, memberTargets: {} }
  };
  let crmEventsBound = false;

  function crmCanManageConfig() {
    if (typeof crmState.canManageCrm === 'boolean') return crmState.canManageCrm;
    const r = String((user && user.role) || '').toLowerCase();
    return canManage() || r === 'owner' || r === 'admin' || r === 'manager';
  }

  function crmCanonicalSource(raw) {
    const s = String(raw || '').trim();
    if (!s) return 'Website';
    if (s.toLowerCase() === 'instagram ads') return 'Instagram';
    return s;
  }

  function ensureCrmSelectOption(sel, value) {
    if (!sel || !value) return;
    const exists = Array.from(sel.options || []).some((o) => o.value === value);
    if (!exists) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = value;
      sel.appendChild(opt);
    }
    sel.value = value;
  }

  function formatInrCompact(num) {
    const n = Number(num) || 0;
    if (n >= 10000000) return '₹' + (n / 10000000).toFixed(2).replace(/\.00$/, '') + ' Cr';
    if (n >= 100000) return '₹' + (n / 100000).toFixed(2).replace(/\.00$/, '') + ' L';
    return '₹' + Math.round(n).toLocaleString('en-IN');
  }

  function crmInitials(str) {
    const clean = String(str || '').trim();
    if (!clean) return 'KT';
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return clean.slice(0, 2).toUpperCase();
  }

  function crmCacheKey() {
    return 'qs.crm.workspace.v2.' + ((user && user.id) || 'anon');
  }

  function crmLocalLoad() {
    try {
      const raw = localStorage.getItem(crmCacheKey()) || localStorage.getItem('qs.crm.workspace.v1');
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function crmLocalSave() {
    try {
      localStorage.setItem(crmCacheKey(), JSON.stringify({
        leads: crmState.leads,
        campaigns: crmState.campaigns,
        automations: crmState.automations,
        targets: crmState.targets,
        intakeKey: crmState.intakeKey
      }));
    } catch (_) {}
  }

  function crmEstimateValue(kw, bill) {
    const k = Number(kw) || 0;
    if (k > 0) return Math.round(k * 58000);
    const b = Number(bill) || 0;
    if (b > 0) return Math.round(Math.max(2, b / 1100) * 58000);
    return 0;
  }

  function crmParseKw(v) {
    const n = parseFloat(String(v == null ? '' : v).replace(/[^0-9.]/g, ''));
    return Number.isFinite(n) ? n : 0;
  }

  /* The price the quotation itself carries - the figure the Quotations page
     lists. 0 when it has none yet, or when this user may not see prices. */
  function crmQuotePrice(p) {
    if (!p) return 0;
    const snap = p.quoteSnap && typeof p.quoteSnap === 'object' ? p.quoteSnap : null;
    return Number(snap && snap.grossPrice) || Number(p.totalPrice || p.quotedValue || p.amount || 0) || 0;
  }

  function crmProposalQuoteValue(p) {
    if (!p) return 0;
    /* Its own price; failing that, the per-kWp estimate a lead without a
       typed value gets. */
    const direct = crmQuotePrice(p);
    if (direct > 0) return direct;
    const cap = crmParseKw(p.capacity || (p.form && p.form.capacity));
    return cap > 0 ? Math.round(cap * 58000) : 0;
  }

  /* One figure per customer, the same on every card and in every total: the
     price of the linked quotation once there is one (the offer on the table,
     and what the server copies onto the lead each time that quotation is
     saved), else the value typed on the lead, else the estimate from its size. */
  function crmLeadValue(l) {
    if (!l) return 0;
    const quote = l.linkedProposalId ? (Array.isArray(allProposals) ? allProposals : []).find((p) => p && p.id === l.linkedProposalId) : null;
    return crmQuotePrice(quote) || Number(l.estimatedValue) || crmEstimateValue(l.capacityKw, l.monthlyBill);
  }

  function crmQuoteStatus(p) {
    return String((p && p.status) || 'draft').toLowerCase();
  }

  function crmPlural(n, one, many) {
    return n + ' ' + (n === 1 ? one : (many || one + 's'));
  }

  function crmKwText(n) {
    return (Math.round((Number(n) || 0) * 10) / 10).toFixed(1).replace(/\.0$/, '');
  }

  /* A stage is not a priority: "Won" in the red of a Hot lead read as a warning.
     Every place that shows a stage uses this, so one stage has one colour. */
  function crmStageBadge(stage) {
    const st = CRM_STAGE_LIST.includes(stage) ? stage : 'New';
    return '<span class="crm-badge crm-stage-badge is-' + st.toLowerCase().replace(/\s+/g, '-') + '">' + escapeHtml(st) + '</span>';
  }

  /* The company line under a name, unless it only repeats the name. */
  function crmDistinctCompany(l) {
    const name = String((l && l.name) || '').trim();
    const company = String((l && l.company) || '').trim();
    return company && company.toLowerCase() !== name.toLowerCase() ? company : '';
  }

  /* The one name the action has everywhere it appears: a lead either has no
     quotation yet, or it has one to open. */
  function crmQuoteActionLabel(l) {
    return l && l.linkedProposalId ? 'Open quotation' : 'Create quotation';
  }
  /* Where the lead is, said once: a full address usually ends in the city, and
     "Kothrud, Pune, Kothrud, Pune" on a quotation or an invoice is a typo the
     customer sees. */
  function crmLeadPlace(l) {
    const address = String((l && l.address) || '').trim();
    const city = String((l && l.city) || '').trim();
    if (address && city && address.toLowerCase().includes(city.toLowerCase())) return address;
    return [address, city].filter(Boolean).join(', ');
  }

  /* An <input type="datetime-local"> speaks the browser's wall-clock time and the
     lead keeps UTC. Filling the box with the first 16 characters of the UTC text
     moved a follow-up five and a half hours earlier on every save in India. */
  function crmLocalDateTimeValue(iso) {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return '';
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  /* A date and time for reading: "13 Dec 2026, 11:00 am". The reader's own
     clock, like the follow-up box of the lead form, and no seconds. */
  function crmWhen(iso) {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return '';
    try {
      return new Date(ms).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
    } catch (_) {
      return new Date(ms).toLocaleString();
    }
  }

  /* ---- One customer, one deal ------------------------------------------------
     A lead and the quotation made from it are the same sale. "Create quotation"
     writes the quotation's id on the lead (linkedProposalId), and every figure on
     this page - the cards, the pipeline strip, the monthly chart, the month's
     targets and the team table - is read from this one list, in which that pair
     appears once. A quotation no lead points to was started in the Studio without
     a lead; it is a deal of its own.

     "Open" means one thing here, on Home and in the sidebar badge: not Won and
     not Lost. A quotation without a lead uses the Quotations page's own words:
     Accepted is won; Rejected, Expired and Archived are closed; the rest is open. */
  const CRM_QUOTE_CLOSED_STATUSES = new Set(['rejected', 'expired', 'archived']);

  /* When a lead was won. The record has no "won on" field, so the day is read
     from what it does keep: the timeline line written when the stage moved to
     Won, else the day its quotation was accepted, else the day it was created
     (a lead entered as already won), else its last change. */
  function crmLeadWonAt(lead, proposal) {
    if (!lead || lead.stage !== 'Won') return '';
    const timeline = Array.isArray(lead.timeline) ? lead.timeline : [];
    const moved = timeline.find((t) => t && t.createdAt && (t.type === 'stage' || t.type === 'proposal_sync') && /\bto Won\s*$/.test(String(t.text || '')));
    if (moved) return moved.createdAt;
    if (proposal && proposal.acceptedAt) return proposal.acceptedAt;
    return lead.createdAt || lead.updatedAt || '';
  }

  function crmDealBook() {
    const leads = Array.isArray(crmState.leads) ? crmState.leads : [];
    const quotes = (Array.isArray(allProposals) ? allProposals : []).filter((p) => p && p.id && !p.deletedAt);
    const quoteById = new Map(quotes.map((p) => [p.id, p]));
    const withLead = new Set();
    const deals = [];
    leads.forEach((l) => {
      if (!l) return;
      const quote = l.linkedProposalId ? (quoteById.get(l.linkedProposalId) || null) : null;
      if (quote) withLead.add(quote.id);
      const won = l.stage === 'Won';
      const lost = l.stage === 'Lost';
      deals.push({
        lead: l,
        proposal: quote,
        stage: CRM_STAGE_LIST.includes(l.stage) ? l.stage : 'New',
        open: !won && !lost,
        won,
        lost,
        value: crmLeadValue(l),
        kw: (quote && crmParseKw(quote.capacity)) || Number(l.capacityKw) || 0,
        createdAt: l.createdAt || l.updatedAt || '',
        wonAt: won ? crmLeadWonAt(l, quote) : ''
      });
    });
    quotes.forEach((p) => {
      if (withLead.has(p.id)) return;
      const status = crmQuoteStatus(p);
      const won = status === 'accepted';
      const lost = CRM_QUOTE_CLOSED_STATUSES.has(status);
      deals.push({
        lead: null,
        proposal: p,
        stage: won ? 'Won' : (lost ? 'Lost' : (status === 'negotiation' ? 'Negotiation' : 'Quoted')),
        open: !won && !lost,
        won,
        lost,
        value: crmProposalQuoteValue(p),
        kw: crmParseKw(p.capacity),
        createdAt: p.createdAt || p.updatedAt || '',
        wonAt: won ? (p.acceptedAt || p.updatedAt || p.createdAt || '') : ''
      });
    });
    return deals;
  }

  /* A quotation started in the Studio for a customer who is already a lead is not
     linked to that lead, so the two count as two deals. Nothing is merged on a
     guess: where such a quotation carries the same customer name as one lead that
     has no quotation yet, the page offers to link the two, and they count once
     from then on. */
  function crmNameKey(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/\b(mr|mrs|ms|miss|shri|shree|smt|dr|messrs|m\/s)\b\.?/g, ' ')
      .replace(/[^a-z0-9\u0900-\u097f]+/g, ' ')
      .trim();
  }

  function crmLinkSuggestions(deals) {
    const out = new Map();
    const byName = new Map();
    (deals || []).forEach((d) => {
      if (d.lead || !d.proposal) return;
      const key = crmNameKey(d.proposal.customer || (d.proposal.quoteSnap && d.proposal.quoteSnap.customer));
      if (key.length < 3) return;
      if (!byName.has(key)) byName.set(key, []);
      byName.get(key).push(d.proposal);
    });
    if (!byName.size) return out;
    const taken = new Set();
    (deals || []).forEach((d) => {
      const l = d.lead;
      if (!l || l.linkedProposalId) return;
      const company = crmDistinctCompany(l);
      const keys = [crmNameKey(l.name), crmNameKey(company), company ? crmNameKey(company + ' ' + l.name) : ''];
      for (const key of keys) {
        if (key.length < 3) continue;
        const pick = (byName.get(key) || [])
          .filter((p) => !taken.has(p.id))
          .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0];
        if (pick) {
          out.set(l.id, pick);
          taken.add(pick.id);
          break;
        }
      }
    });
    return out;
  }

  /* The same mobile number twice is nearly always the same customer twice. The
     two numbers of the form are compared on their last ten digits with every
     lead this user can see; the server repeats the check over all leads. */
  function crmMobileKey(raw) {
    const digits = String(raw || '').replace(/\D+/g, '');
    return digits.length >= 10 ? digits.slice(-10) : '';
  }

  function crmFindLeadByNumbers(numbers, exceptId) {
    const keys = Array.from(new Set((numbers || []).map(crmMobileKey).filter(Boolean)));
    if (!keys.length) return null;
    const hits = (crmState.leads || []).filter((l) => {
      if (!l || l.id === exceptId) return false;
      const own = [crmMobileKey(l.phone), crmMobileKey(l.whatsapp)];
      return keys.some((k) => own.includes(k));
    });
    if (!hits.length) return null;
    /* An open lead is the one to continue; among equals, the latest touched. */
    hits.sort((a, b) => {
      const closed = (l) => (l.stage === 'Won' || l.stage === 'Lost' ? 1 : 0);
      return (closed(a) - closed(b)) || String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
    });
    return hits[0];
  }

  function crmWhatsAppHref(lead) {
    const digits = String((lead && (lead.whatsapp || lead.phone)) || '').replace(/\D+/g, '');
    if (!digits) return '';
    const intl = digits.length === 10 ? ('91' + digits) : digits;
    const kwTxt = lead.capacityKw ? (lead.capacityKw + ' kWp ') : '';
    const msg = 'Hello ' + (lead.name || 'Sir/Madam') + ', greetings from KTM Energy Experts! Following up regarding your ' + kwTxt + 'rooftop solar enquiry. When would be a convenient time for a quick call or site assessment?';
    return 'https://wa.me/' + intl + '?text=' + encodeURIComponent(msg);
  }

  async function refreshCrmPanel(silent = false) {
    const root = $('crmOsRoot');
    if (!root) return;
    const curUid = (user && user.id) || '';
    if (crmState._uid !== curUid) {
      crmState._uid = curUid;
      crmState.loaded = false;
      crmState._auxAt = 0;
      const warm = curUid ? (function () {
        try {
          const r = localStorage.getItem('qs.crm.workspace.v2.' + curUid);
          return r ? JSON.parse(r) : null;
        } catch (_) { return null; }
      })() : null;
      if (warm && typeof warm === 'object') {
        crmState.leads = Array.isArray(warm.leads) ? warm.leads : [];
        crmState.campaigns = Array.isArray(warm.campaigns) ? warm.campaigns : [];
        crmState.automations = Array.isArray(warm.automations) ? warm.automations : [];
        if (warm.targets) crmState.targets = Object.assign({}, crmState.targets, warm.targets);
        if (warm.intakeKey) crmState.intakeKey = warm.intakeKey;
      }
    }
    if (!silent && !root.firstElementChild) {
      renderCrmWorkspace();
    }
    if (crmState.loading) return;
    crmState.loading = true;
    const needAux = !crmState._auxAt || (Date.now() - crmState._auxAt > 20000);
    try {
      const [crmRes, tasksRes, actRes] = await Promise.allSettled([
        api.crmBootstrap(),
        (needAux && api.listTasks) ? api.listTasks() : Promise.resolve(null),
        (needAux && api.listActivity) ? api.listActivity() : Promise.resolve(null)
      ]);
      if (needAux) crmState._auxAt = Date.now();
      if (tasksRes.status === 'fulfilled' && tasksRes.value) {
        crmState.studioTasks = Array.isArray(tasksRes.value.tasks) ? tasksRes.value.tasks : [];
      }
      if (actRes.status === 'fulfilled' && actRes.value) {
        crmState.studioActivity = Array.isArray(actRes.value.activity)
          ? actRes.value.activity
          : (Array.isArray(actRes.value.events) ? actRes.value.events : []);
      }
      if (crmRes.status === 'rejected') throw crmRes.reason;
      const data = crmRes.value;
      if (data && data.ok) {
        crmState.fallbackLocal = false;
        crmState.canManageCrm = data.canManageCrm !== undefined
          ? !!data.canManageCrm
          : (canManage() || ['owner', 'admin', 'manager'].includes(String((user && user.role) || '').toLowerCase()));
        crmState.leads = Array.isArray(data.leads) ? data.leads : [];
        crmState.campaigns = Array.isArray(data.campaigns) ? data.campaigns : [];
        crmState.automations = Array.isArray(data.automations) ? data.automations : [];
        crmState.members = Array.isArray(data.members) && data.members.length
          ? data.members
          : (user ? [{ id: user.id, name: user.name || user.email || 'Me', role: user.role || 'owner' }] : []);
        if (data.targets) crmState.targets = Object.assign({}, crmState.targets, data.targets);
        if (data.intakeKey) crmState.intakeKey = data.intakeKey;
        if (data.channelConfigs) crmState.channelConfigs = data.channelConfigs;
        crmState.loaded = true;
        crmLocalSave();
      }
    } catch (err) {
      if (err && (err.status === 404 || err.status === 502 || err.status === 0)) {
        crmState.fallbackLocal = true;
        const cached = crmLocalLoad();
        if (cached) {
          crmState.leads = Array.isArray(cached.leads) ? cached.leads : [];
          crmState.campaigns = Array.isArray(cached.campaigns) ? cached.campaigns : [];
          crmState.automations = Array.isArray(cached.automations) ? cached.automations : [];
          if (cached.targets) crmState.targets = Object.assign({}, crmState.targets, cached.targets);
          crmState.intakeKey = cached.intakeKey || 'ktm_local_intake_key';
        }
        if (!crmState.automations.length) {
          crmState.automations = [
            { id: 'cauto_1', name: '2-Hour Fast Follow-up on New Enquiries', triggerEvent: 'lead.created', conditionSource: 'Solar Enquiry Page,Facebook Ads,Instagram,Google Ads', conditionCategory: 'All', minBill: 0, actionType: 'set_followup_hours', actionValue: '2', enabled: true, runsCount: 0 },
            { id: 'cauto_2', name: 'High Monthly Bill (₹8,000+) → Hot Priority', triggerEvent: 'lead.created', conditionSource: 'All', conditionCategory: 'All', minBill: 8000, actionType: 'set_priority_hot', actionValue: 'Hot', enabled: true, runsCount: 0 }
          ];
        }
        if (!crmState.members.length && user) {
          crmState.members = [{ id: user.id, name: user.name || user.email || 'Me', role: user.role || 'owner' }];
        }
        crmState.loaded = true;
      }
    } finally {
      crmState.loading = false;
      updateSalesNavBadge();
      if (!silent || $('panel-sales')?.classList.contains('on') || !root.firstElementChild) {
        renderCrmWorkspace();
      }
      if (crmState.activeLeadId && $('crm360Dialog')?.open) {
        renderCrm360Modal(crmState.activeLeadId);
      }
    }
  }

  function crmFilteredLeads() {
    const q = crmState.search.trim().toLowerCase();
    return crmState.leads.filter((l) => {
      if (crmState.stageFilter !== 'All' && l.stage !== crmState.stageFilter) return false;
      if (crmState.sourceFilter !== 'All' && crmCanonicalSource(l.source).toLowerCase() !== crmCanonicalSource(crmState.sourceFilter).toLowerCase()) return false;
      if (crmState.categoryFilter !== 'All' && l.category !== crmState.categoryFilter) return false;
      if (crmState.ownerFilter === '__mine' && user && l.assignedTo !== user.id) return false;
      else if (crmState.ownerFilter !== 'All' && crmState.ownerFilter !== '__mine' && l.assignedTo !== crmState.ownerFilter) return false;
      if (q) {
        const hay = [l.leadCode, l.name, l.company, l.phone, l.email, l.city, l.source, l.category].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function computeCrmMetrics() {
    const leads = Array.isArray(crmState.leads) ? crmState.leads : [];
    const quotes = (Array.isArray(allProposals) ? allProposals : []).filter((p) => p && p.id && !p.deletedAt);
    const deals = crmDealBook();
    const weekAgo = Date.now() - 7 * 86400000;
    const endOfToday = new Date();
    endOfToday.setHours(23, 59, 59, 999);
    const total = (list, pick) => list.reduce((s, item) => s + (Number(pick(item)) || 0), 0);

    const open = deals.filter((d) => d.open);
    const won = deals.filter((d) => d.won);
    const lost = deals.filter((d) => d.lost);

    /* The month's targets are compared with what was won in this calendar month
       (India time) - not with everything ever won. */
    const monthKey = crmIstDay(new Date().toISOString()).slice(0, 7);
    const wonThisMonth = won.filter((d) => crmIstDay(d.wonAt).slice(0, 7) === monthKey);

    const reasons = new Map();
    lost.forEach((d) => {
      const reason = d.lead ? String(d.lead.lostReason || '').trim() : '';
      if (reason) reasons.set(reason, (reasons.get(reason) || 0) + 1);
    });
    const topLost = Array.from(reasons.entries()).sort((a, b) => b[1] - a[1])[0];

    const followupsDue = leads.filter((l) => {
      if (l.stage === 'Won' || l.stage === 'Lost' || !l.nextFollowupAt) return false;
      const t = Date.parse(l.nextFollowupAt);
      return Number.isFinite(t) && t <= endOfToday.getTime();
    });

    return {
      deals,
      totalLeads: leads.length,
      totalKw: total(leads, (l) => l.capacityKw),
      openCount: open.length,
      openLeadCount: open.filter((d) => d.lead).length,
      openQuoteOnlyCount: open.filter((d) => !d.lead).length,
      pipelineValue: total(open, (d) => d.value),
      wonCount: won.length,
      wonQuoteOnlyCount: won.filter((d) => !d.lead).length,
      wonValue: total(won, (d) => d.value),
      lostCount: lost.length,
      lostValue: total(lost, (d) => d.value),
      topLostReason: topLost ? topLost[0] : '',
      /* Won out of every deal on the book, open ones included. */
      convRate: deals.length ? Math.round((won.length / deals.length) * 100) : 0,
      newThisWeek: leads.filter((l) => l.createdAt && Date.parse(l.createdAt) >= weekAgo).length,
      surveysCount: leads.filter((l) => l.stage === 'Site Survey').length,
      /* Counts quotations, as the Quotations page does: not accepted, not closed. */
      activeQuotesCount: quotes.filter((p) => {
        const status = crmQuoteStatus(p);
        return status !== 'accepted' && !CRM_QUOTE_CLOSED_STATUSES.has(status);
      }).length,
      followupsDue,
      unscheduledCount: leads.filter((l) => l.stage !== 'Won' && l.stage !== 'Lost' && !l.nextFollowupAt).length,
      month: {
        key: monthKey,
        label: new Date(monthKey + '-01T12:00:00+05:30').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }),
        wonCount: wonThisMonth.length,
        wonValue: total(wonThisMonth, (d) => d.value),
        wonKw: total(wonThisMonth, (d) => d.kw)
      },
      linkHints: crmLinkSuggestions(deals)
    };
  }

  function crmIstDay(ts) {
    if (!ts) return '';
    const s = String(ts).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const ms = Date.parse(s);
    if (!Number.isFinite(ms)) return '';
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
    } catch (_) {
      return new Date(ms).toISOString().slice(0, 10);
    }
  }

  function crmIstTime(ts) {
    if (!ts || /^\d{4}-\d{2}-\d{2}$/.test(String(ts).trim())) return '';
    const ms = Date.parse(ts);
    if (!Number.isFinite(ms)) return '';
    try {
      return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(ms));
    } catch (_) {
      return '';
    }
  }

  function crmBuildCalendarEvents() {
    const items = [];
    const quoteById = new Map((Array.isArray(allProposals) ? allProposals : []).filter((p) => p && p.id).map((p) => [p.id, p]));
    (crmState.leads || []).forEach((l) => {
      const closed = l.stage === 'Won' || l.stage === 'Lost';
      /* A follow-up is work still to do, so it is listed only while the lead is
         open - the same rule as the "Follow-ups Due" count and the Home queue. */
      const fDay = closed ? '' : crmIstDay(l.nextFollowupAt);
      if (fDay) {
        items.push({
          id: 'lead_fu_' + l.id,
          date: fDay,
          at: Date.parse(l.nextFollowupAt) || 0,
          time: crmIstTime(l.nextFollowupAt) || 'Follow-up',
          title: l.name + (l.capacityKw ? ' · ' + l.capacityKw + ' kWp' : ''),
          sub: [l.stage === 'Site Survey' ? '' : (l.stage || 'Enquiry'), l.source || 'CRM', l.city].filter(Boolean).join(' · '),
          kind: l.stage === 'Site Survey' ? 'Site Survey' : 'Follow-up',
          color: '#f97316',
          leadId: l.id,
          followup: true,
          waHref: crmWhatsAppHref(l)
        });
      }
      if (l.stage === 'Won') {
        const wonAt = crmLeadWonAt(l, l.linkedProposalId ? quoteById.get(l.linkedProposalId) : null);
        const wDay = crmIstDay(wonAt);
        if (wDay) {
          items.push({
            id: 'lead_won_' + l.id,
            date: wDay,
            at: Date.parse(wonAt) || 0,
            time: 'Order won',
            title: l.name,
            sub: (l.capacityKw ? l.capacityKw + ' kWp · ' : '') + formatInrCompact(crmLeadValue(l)),
            kind: 'Order won',
            color: '#10b981',
            leadId: l.id
          });
        }
      }
    });

    (crmState.studioTasks || []).forEach((t) => {
      const d = crmIstDay(t.dueAt || t.dueDate);
      if (!d) return;
      items.push({
        id: 'task_' + t.id,
        date: d,
        at: Date.parse(t.dueAt || t.dueDate) || 0,
        time: crmIstTime(t.dueAt) || (t.status === 'done' ? 'Completed' : 'Task due'),
        title: t.title || 'Studio task',
        sub: (t.customer || t.proposalTitle || 'Workspace task') + (t.status === 'done' ? ' · Done' : ''),
        kind: 'Quotation task',
        color: '#2563eb'
      });
    });

    (crmState.campaigns || []).forEach((c) => {
      const d = crmIstDay(c.startDate || c.createdAt);
      if (!d) return;
      items.push({
        id: 'camp_' + c.id,
        date: d,
        at: Date.parse(c.startDate || c.createdAt) || 0,
        time: 'Campaign start',
        title: c.name || 'Marketing campaign',
        sub: (c.channel || 'Digital') + ' · ' + (c.status || 'Active'),
        kind: 'Campaign',
        color: '#8b5cf6'
      });
    });

    const actLabels = {
      link_opened: 'Customer opened quotation',
      pdf_download_requested: 'Customer downloaded PDF',
      survey_requested: 'Customer requested site survey',
      version_published: 'Quotation published',
      published: 'Quotation published',
      share_clicked: 'Quotation shared'
    };
    (crmState.studioActivity || []).slice(0, 30).forEach((ev) => {
      const d = crmIstDay(ev.createdAt);
      if (!d) return;
      items.push({
        id: 'act_' + (ev.id || Math.random()),
        date: d,
        at: Date.parse(ev.createdAt) || 0,
        time: crmIstTime(ev.createdAt) || 'Customer link',
        title: actLabels[ev.type] || ev.title || 'Quotation event',
        sub: ev.proposalTitle || ev.customer || 'Studio activity',
        kind: 'Customer link',
        color: '#0d9488'
      });
    });

    /* Quotation milestones: creation, latest update (one entry per day) and
       accepted/rejected outcomes. Field edits stay in the Activity Log. */
    const linkedLeadByQuote = new Map();
    (crmState.leads || []).forEach((l) => { if (l && l.linkedProposalId) linkedLeadByQuote.set(l.linkedProposalId, l); });
    (Array.isArray(allProposals) ? allProposals : []).filter((p) => p && p.id && !p.deletedAt).forEach((p) => {
      const sub = [p.customer || p.customerName || p.title || p.ref || 'Quotation', p.ref && p.ref !== p.customer ? p.ref : '', p.capacity ? p.capacity + ' kWp' : ''].filter(Boolean).join(' · ');
      const createdDay = crmIstDay(p.createdAt);
      const updatedDay = crmIstDay(p.updatedAt);
      const createdMs = Date.parse(p.createdAt) || 0;
      const updatedMs = Date.parse(p.updatedAt) || 0;
      if (createdDay) {
        items.push({
          id: 'quote_created_' + p.id, date: createdDay, at: createdMs, time: 'Quotation created',
          title: 'Quotation created', sub, kind: 'Quotation', color: '#6366f1', proposalId: p.id
        });
      }
      if (updatedDay && updatedDay !== createdDay) {
        items.push({
          id: 'quote_updated_' + p.id, date: updatedDay, at: updatedMs, time: 'Quotation updated',
          title: 'Quotation updated', sub, kind: 'Quotation', color: '#6366f1', proposalId: p.id
        });
      }
      const status = crmQuoteStatus(p);
      const lead = linkedLeadByQuote.get(p.id);
      if (status === 'accepted') {
        if (!lead || lead.stage !== 'Won') {
          const d = crmIstDay(p.acceptedAt || p.updatedAt) || updatedDay;
          if (d) {
            items.push({
              id: 'quote_won_' + p.id, date: d, at: Date.parse(p.acceptedAt || p.updatedAt) || 0, time: 'Quotation accepted',
              title: 'Quotation accepted', sub, kind: 'Order won', color: '#10b981', proposalId: p.id
            });
          }
        }
      } else if (['rejected', 'expired', 'archived'].includes(status)) {
        if (updatedDay && (!lead || lead.stage !== 'Lost')) {
          const word = status === 'rejected' ? 'rejected' : status;
          items.push({
            id: 'quote_lost_' + p.id, date: updatedDay, at: updatedMs, time: 'Quotation ' + word,
            title: 'Quotation ' + word, sub, kind: 'Quotation closed', color: '#ef4444', proposalId: p.id
          });
        }
      }
    });

    return items.sort((a, b) => a.date.localeCompare(b.date) || (a.at - b.at));
  }

  /* Follow-ups appear once on this tab: this calendar and the list beside it.
     With today selected the list opens with what is already overdue, so it is
     also the "call these first" list the separate table used to be. */
  function renderCrmCalendarCard(m) {
    const todayStr = crmIstDay(new Date().toISOString());
    if (!crmState.calMonth) crmState.calMonth = todayStr.slice(0, 7);
    if (!crmState.calDay) crmState.calDay = todayStr;

    const [yr, mo] = crmState.calMonth.split('-').map(Number);
    const daysInMonth = new Date(Date.UTC(yr, mo, 0)).getUTCDate();
    const firstWeekdayMon0 = (new Date(crmState.calMonth + '-01T12:00:00+05:30').getUTCDay() + 6) % 7;
    const monthTitle = new Date(crmState.calMonth + '-01T12:00:00+05:30').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });

    const allEvents = crmBuildCalendarEvents();
    const byDate = new Map();
    allEvents.forEach((ev) => {
      if (!byDate.has(ev.date)) byDate.set(ev.date, []);
      byDate.get(ev.date).push(ev);
    });

    let cellsHtml = '<span class="crm-cal-empty-slot" aria-hidden="true"></span>'.repeat(firstWeekdayMon0);
    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = crmState.calMonth + '-' + String(d).padStart(2, '0');
      const dayEvents = byDate.get(dateStr) || [];
      const uniqueColors = Array.from(new Set(dayEvents.map((e) => e.color))).slice(0, 4);
      const cls = 'crm-cal-day' + (dateStr === todayStr ? ' is-today' : '') + (dateStr === crmState.calDay ? ' is-selected' : '');
      cellsHtml +=
        '<button type="button" class="' + cls + '" data-crm-cal-date="' + dateStr + '" title="' + dateStr + (dayEvents.length ? ' · ' + dayEvents.length + ' scheduled' : '') + '">' +
          '<span>' + d + '</span>' +
          (uniqueColors.length
            ? '<span class="crm-cal-dots">' + uniqueColors.map((c) => '<i class="crm-cal-dot" style="background:' + c + '"></i>').join('') + '</span>'
            : '<span class="crm-cal-dots"></span>') +
        '</button>';
    }

    const isToday = crmState.calDay === todayStr;
    const dayEvents = byDate.get(crmState.calDay) || [];
    const overdue = isToday ? allEvents.filter((ev) => ev.followup && ev.date < todayStr) : [];
    const selLabel = new Date(crmState.calDay + 'T12:00:00+05:30').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    const shortDay = (dateStr) => new Date(dateStr + 'T12:00:00+05:30').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

    const itemHtml = (ev, late) => {
      const lead = ev.leadId ? crmState.leads.find((l) => l.id === ev.leadId) : null;
      const actions = lead
        ? '<div class="crm-mini-btns">' +
            (ev.waHref ? '<a class="crm-mini-btn is-wa" href="' + escapeHtml(ev.waHref) + '" target="_blank" rel="noopener">WhatsApp</a>' : '') +
            (ev.followup ? '<button type="button" class="crm-mini-btn is-quote" data-crm-convert="' + escapeHtml(lead.id) + '">' + crmQuoteActionLabel(lead) + '</button>' : '') +
            '<button type="button" class="crm-mini-btn" data-crm-open-360="' + escapeHtml(lead.id) + '">360°</button>' +
          '</div>'
        : '';
      return '<div class="crm-cal-agenda-item' + (late ? ' is-late' : '') + '" style="border-left-color:' + (late ? '#dc2626' : ev.color) + '">' +
        '<div class="crm-cal-agenda-main">' +
          '<strong>' + escapeHtml(ev.title) + '</strong>' +
          '<span class="crm-cal-agenda-when">' + escapeHtml(late ? shortDay(ev.date) : ev.time) + '</span>' +
        '</div>' +
        '<small>' + escapeHtml([late || ev.time !== ev.kind ? ev.kind : '', ev.sub].filter(Boolean).join(' · ')) + '</small>' +
        actions +
      '</div>';
    };

    const agendaHtml = (overdue.length || dayEvents.length)
      ? '<div class="crm-cal-agenda-list">' +
          (overdue.length ? '<div class="crm-cal-agenda-group is-late">Overdue · ' + overdue.length + '</div>' + overdue.map((ev) => itemHtml(ev, true)).join('') : '') +
          (overdue.length && dayEvents.length ? '<div class="crm-cal-agenda-group">Today · ' + dayEvents.length + '</div>' : '') +
          dayEvents.map((ev) => itemHtml(ev, false)).join('') +
        '</div>'
      : '<div class="crm-cal-agenda-empty">Nothing scheduled on <strong>' + escapeHtml(selLabel) + '</strong>.</div>';

    const listed = overdue.length + dayEvents.length;

    return (
      '<div class="crm-panel-card crm-cal-card">' +
        '<div class="crm-card-head">' +
          '<div><h3>Follow-ups &amp; Calendar</h3><p>' + crmPlural(m.followupsDue.length, 'follow-up') + ' due today or overdue</p></div>' +
          '<div class="crm-cal-nav">' +
            '<button type="button" class="crm-cal-nav-btn" data-crm-cal-step="-1" aria-label="Previous month">‹</button>' +
            '<span class="crm-cal-month-lbl">' + escapeHtml(monthTitle) + '</span>' +
            '<button type="button" class="crm-cal-nav-btn" data-crm-cal-step="1" aria-label="Next month">›</button>' +
            '<button type="button" class="crm-cal-today-btn" data-crm-cal-today="1">Today</button>' +
          '</div>' +
        '</div>' +
        '<div class="crm-cal-body-split">' +
          '<div>' +
            '<div class="crm-cal-weekdays"><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span><span>Sun</span></div>' +
            '<div class="crm-cal-days">' + cellsHtml + '</div>' +
            '<div class="crm-cal-legend">' +
              '<span><i class="crm-cal-dot" style="background:#f97316"></i>Follow-up / survey</span>' +
              '<span><i class="crm-cal-dot" style="background:#10b981"></i>Order won</span>' +
              '<span><i class="crm-cal-dot" style="background:#2563eb"></i>Quotation task</span>' +
              '<span><i class="crm-cal-dot" style="background:#6366f1"></i>Quotation</span>' +
              '<span><i class="crm-cal-dot" style="background:#0d9488"></i>Customer link</span>' +
              '<span><i class="crm-cal-dot" style="background:#8b5cf6"></i>Campaign</span>' +
            '</div>' +
          '</div>' +
          '<div class="crm-cal-agenda-box">' +
            '<div>' +
              '<div class="crm-cal-agenda-head">' +
                '<strong>' + escapeHtml(selLabel) + '</strong>' +
                '<span class="crm-badge src-pill">' + crmPlural(listed, 'item') + '</span>' +
              '</div>' +
              agendaHtml +
            '</div>' +
            '<div class="crm-cal-agenda-foot">' +
              (m.unscheduledCount
                ? '<button type="button" class="crm-link-btn" data-crm-go-tab="leads">' + crmPlural(m.unscheduledCount, 'open enquiry', 'open enquiries') + ' with no follow-up date</button>'
                : '<small>Times in India time (IST)</small>') +
              '<button type="button" class="crm-mini-btn is-quote" data-crm-cal-schedule="' + escapeHtml(crmState.calDay) + '">+ Enquiry for this day</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function renderCrmOverviewTab(m) {
    /* Monthly pipeline, one deal once: when it came in, whether it is still
       open, and the month it was won (the same month the targets count it in). */
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const curYear = crmIstDay(new Date().toISOString()).slice(0, 4);
    const mNew = new Array(12).fill(0);
    const mOpen = new Array(12).fill(0);
    const mWon = new Array(12).fill(0);
    const monthIndex = (ts) => {
      const day = crmIstDay(ts);
      return day && day.slice(0, 4) === curYear ? Number(day.slice(5, 7)) - 1 : -1;
    };
    m.deals.forEach((d) => {
      const cameIn = monthIndex(d.createdAt);
      if (cameIn >= 0) {
        mNew[cameIn] += 1;
        if (d.open) mOpen[cameIn] += 1;
      }
      const wonIn = d.won ? monthIndex(d.wonAt) : -1;
      if (wonIn >= 0) mWon[wonIn] += 1;
    });
    const maxBar = Math.max(4, ...mNew, ...mOpen, ...mWon);
    const barPct = (n) => (n > 0 ? Math.max(4, Math.round((n / maxBar) * 100)) : 0);
    const barsHtml = months.map((lbl, idx) => (
      '<div class="crm-month-col" title="' + lbl + ': ' + mNew[idx] + ' came in · ' + mOpen[idx] + ' of them still open · ' + mWon[idx] + ' won">' +
        '<div class="crm-month-bars">' +
          '<span class="crm-bar is-new" style="height:' + barPct(mNew[idx]) + '%"></span>' +
          '<span class="crm-bar is-prog" style="height:' + barPct(mOpen[idx]) + '%"></span>' +
          '<span class="crm-bar is-won" style="height:' + barPct(mWon[idx]) + '%"></span>' +
        '</div>' +
        '<span class="crm-month-lbl">' + lbl + '</span>' +
      '</div>'
    )).join('');

    /* Lead Sources Donut */
    const srcMap = new Map();
    crmState.leads.forEach((l) => {
      const s = crmCanonicalSource(l.source);
      srcMap.set(s, (srcMap.get(s) || 0) + 1);
    });
    const srcEntries = Array.from(srcMap.entries()).sort((a, b) => b[1] - a[1]).slice(0, 6);
    const srcTotal = crmState.leads.length;
    const r = 56;
    const circ = 2 * Math.PI * r;
    let offset = 0;
    const arcsHtml = srcTotal > 0 ? srcEntries.map(([, cnt], i) => {
      const frac = cnt / srcTotal;
      const dash = frac * circ;
      const color = CRM_SOURCE_COLORS[i % CRM_SOURCE_COLORS.length];
      const seg = '<circle cx="77" cy="77" r="' + r + '" fill="none" stroke="' + color + '" stroke-width="18" stroke-dasharray="' + dash.toFixed(2) + ' ' + circ.toFixed(2) + '" stroke-dashoffset="-' + offset.toFixed(2) + '" transform="rotate(-90 77 77)" />';
      offset += dash;
      return seg;
    }).join('') : '<circle cx="77" cy="77" r="' + r + '" fill="none" stroke="#e2e8f0" stroke-width="18" />';

    const srcLegendHtml = srcEntries.length
      ? srcEntries.map(([srcName, cnt], i) => {
          const pct = Math.round((cnt / Math.max(1, srcTotal)) * 100);
          const color = CRM_SOURCE_COLORS[i % CRM_SOURCE_COLORS.length];
          return '<button type="button" class="crm-source-row" data-crm-filter-source="' + escapeHtml(srcName) + '">' +
            '<span><i class="crm-leg-dot" style="background:' + color + '"></i><strong>' + escapeHtml(srcName) + '</strong></span>' +
            '<span>' + cnt + ' (' + pct + '%)</span>' +
          '</button>';
        }).join('')
      : '<div class="crm-empty-note">Add or capture your first enquiry to see where enquiries come from.</div>';

    /* This month against the three targets set on Pipeline & Targets. */
    const targetRow = (label, done, target, doneText, targetText) => {
      const goal = Math.max(0, Number(target) || 0);
      const pct = goal > 0 ? Math.round((done / goal) * 100) : 0;
      return '<div class="crm-target-row">' +
        '<div class="crm-target-top"><span>' + label + '</span><strong>' + doneText + '<small> / ' + (goal > 0 ? targetText : 'no target') + '</small></strong></div>' +
        '<div class="crm-target-bar"><i style="width:' + Math.min(100, pct) + '%"></i></div>' +
        '<div class="crm-target-foot">' + (goal > 0 ? pct + '% of target' : 'Set a target to track this') + '</div>' +
      '</div>';
    };
    const t = crmState.targets || {};
    const targetsHtml =
      targetRow('Won revenue', m.month.wonValue, t.monthlyRevenueTarget, formatInrCompact(m.month.wonValue), formatInrCompact(t.monthlyRevenueTarget)) +
      targetRow('Capacity won', m.month.wonKw, t.monthlyKwTarget, crmKwText(m.month.wonKw) + ' kWp', crmKwText(t.monthlyKwTarget) + ' kWp') +
      targetRow('Deals won', m.month.wonCount, t.monthlyDealsTarget, String(m.month.wonCount), String(Math.round(Number(t.monthlyDealsTarget) || 0)));

    const split = (leadsN, quotesN) => (quotesN
      ? '<div class="crm-solid-kpi-note">' + crmPlural(leadsN, 'enquiry', 'enquiries') + ' + ' + crmPlural(quotesN, 'quotation') + ' with no enquiry</div>'
      : '');

    return (
      /* Row 1: the book at a glance - every deal is in exactly one of Open, Won, Lost */
      '<div class="crm-solid-kpis">' +
        '<button type="button" class="crm-solid-kpi is-orange" data-crm-go-tab="leads">' +
          '<div class="crm-solid-kpi-top"><span class="crm-solid-kpi-label">Total Enquiries</span><span class="crm-solid-kpi-icon">' + CRM_ICO.users + '</span></div>' +
          '<div class="crm-solid-kpi-val">' + m.totalLeads + '</div>' +
          '<div class="crm-solid-kpi-sub">' + (m.totalKw ? (crmKwText(m.totalKw) + ' kWp enquired') : 'Captured enquiries') + '</div>' +
        '</button>' +
        '<button type="button" class="crm-solid-kpi is-blue" data-crm-go-tab="sales">' +
          '<div class="crm-solid-kpi-top"><span class="crm-solid-kpi-label">Open Deals</span><span class="crm-solid-kpi-icon">' + CRM_ICO.briefcase + '</span></div>' +
          '<div class="crm-solid-kpi-val">' + m.openCount + '</div>' +
          '<div class="crm-solid-kpi-sub">' + formatInrCompact(m.pipelineValue) + ' pipeline</div>' +
          split(m.openLeadCount, m.openQuoteOnlyCount) +
        '</button>' +
        '<button type="button" class="crm-solid-kpi is-green" data-crm-go-tab="sales">' +
          '<div class="crm-solid-kpi-top"><span class="crm-solid-kpi-label">Won</span><span class="crm-solid-kpi-icon">' + CRM_ICO.check + '</span></div>' +
          '<div class="crm-solid-kpi-val">' + m.wonCount + '</div>' +
          '<div class="crm-solid-kpi-sub">' + formatInrCompact(m.wonValue) + ' · ' + m.convRate + '% of all deals</div>' +
          split(m.wonCount - m.wonQuoteOnlyCount, m.wonQuoteOnlyCount) +
        '</button>' +
        '<button type="button" class="crm-solid-kpi is-slate" data-crm-stage-jump="Lost">' +
          '<div class="crm-solid-kpi-top"><span class="crm-solid-kpi-label">Lost</span><span class="crm-solid-kpi-icon">' + CRM_ICO.cross + '</span></div>' +
          '<div class="crm-solid-kpi-val">' + m.lostCount + '</div>' +
          '<div class="crm-solid-kpi-sub">' + (m.lostCount
            ? formatInrCompact(m.lostValue) + (m.topLostReason ? ' · mostly: ' + escapeHtml(m.topLostReason) : '')
            : 'No lost deals') + '</div>' +
        '</button>' +
      '</div>' +

      /* Row 2: 4 compact status chips */
      '<div class="crm-micro-grid">' +
        '<div class="crm-micro-card"><span class="crm-micro-ico is-orange">' + CRM_ICO.inbox + '</span><div class="crm-micro-meta"><span>New This Week</span><strong>' + m.newThisWeek + '</strong></div></div>' +
        '<div class="crm-micro-card"><span class="crm-micro-ico is-blue">' + CRM_ICO.compass + '</span><div class="crm-micro-meta"><span>Site Surveys</span><strong>' + m.surveysCount + '</strong></div></div>' +
        '<div class="crm-micro-card"><span class="crm-micro-ico is-violet">' + CRM_ICO.doc + '</span><div class="crm-micro-meta"><span>Active Quotations</span><strong>' + m.activeQuotesCount + '</strong></div></div>' +
        '<div class="crm-micro-card"><span class="crm-micro-ico is-emerald">' + CRM_ICO.clock + '</span><div class="crm-micro-meta"><span>Follow-ups Due</span><strong>' + m.followupsDue.length + '</strong></div></div>' +
      '</div>' +

      (m.linkHints.size
        ? '<div class="crm-notice">' +
            '<span><strong>' + crmPlural(m.linkHints.size, 'quotation') + '</strong> ' + (m.linkHints.size === 1 ? 'carries' : 'carry') + ' the same customer name as an enquiry but ' + (m.linkHints.size === 1 ? 'is' : 'are') + ' not linked to it, so ' + (m.linkHints.size === 1 ? 'that customer counts' : 'those customers count') + ' twice above.</span>' +
            '<button type="button" class="crm-btn-soft" data-crm-go-tab="sales">Review &amp; link</button>' +
          '</div>'
        : '') +

      /* Row 3: the year by month + this month against its targets */
      '<div class="crm-charts-split">' +
        '<div class="crm-panel-card crm-chart-card">' +
          '<div class="crm-card-head">' +
            '<div><h3>Monthly Pipeline (' + curYear + ')</h3></div>' +
            '<div class="crm-chart-legend">' +
              '<span><i class="crm-leg-dot" style="background:#f97316"></i>Came in</span>' +
              '<span><i class="crm-leg-dot" style="background:#3b82f6"></i>Still open</span>' +
              '<span><i class="crm-leg-dot" style="background:#10b981"></i>Won</span>' +
            '</div>' +
          '</div>' +
          '<div class="crm-bars-wrap">' + barsHtml + '</div>' +
        '</div>' +
        '<div class="crm-panel-card crm-targets-card">' +
          '<div class="crm-card-head"><div><h3>Monthly Targets</h3><p>Won in ' + escapeHtml(m.month.label) + '</p></div><button type="button" class="crm-btn-soft" data-crm-go-tab="sales">Edit</button></div>' +
          '<div class="crm-target-list">' + targetsHtml + '</div>' +
        '</div>' +
      '</div>' +

      /* Row 4: follow-ups (calendar + the day's list) + where leads come from */
      '<div class="crm-charts-split" id="crmCalendarSection">' +
        renderCrmCalendarCard(m) +
        '<div class="crm-panel-card">' +
          '<div class="crm-card-head"><div><h3>Enquiry Channels</h3></div></div>' +
          '<div class="crm-donut-layout">' +
            '<div class="crm-donut-svg-wrap">' +
              '<svg width="154" height="154" viewBox="0 0 154 154">' + arcsHtml + '</svg>' +
              '<div class="crm-donut-center"><strong>' + srcTotal + '</strong><span>' + (srcTotal === 1 ? 'Enquiry' : 'Enquiries') + '</span></div>' +
            '</div>' +
            '<div class="crm-source-list">' + srcLegendHtml + '</div>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function renderCrmLeadsTab() {
    const filtered = crmFilteredLeads();
    const stageCounts = { All: crmState.leads.length };
    CRM_STAGE_LIST.forEach((st) => { stageCounts[st] = crmState.leads.filter((l) => l.stage === st).length; });

    const stagePills = ['All', ...CRM_STAGE_LIST].map((st) => (
      '<button type="button" class="crm-stage-pill' + (crmState.stageFilter === st ? ' is-active' : '') + '" data-crm-stage-pill="' + escapeHtml(st) + '">' +
        escapeHtml(st) + ' (' + (stageCounts[st] || 0) + ')' +
      '</button>'
    )).join('');

    const baseSources = ['All', 'Solar Enquiry Page', 'WhatsApp', 'Facebook Ads', 'Instagram', 'Google Ads', 'IndiaMART', 'JustDial', 'LinkedIn', 'Website', 'Google Forms', 'Gmail', 'Outlook', 'Society Camp', 'Channel Partner', 'Referral', 'Proposal Portal', 'CSV Import', 'Cold Call'];
    const knownLower = new Set(baseSources.map((s) => s.toLowerCase()));
    crmState.leads.forEach((l) => {
      const cs = crmCanonicalSource(l.source);
      if (cs && !knownLower.has(cs.toLowerCase())) {
        baseSources.push(cs);
        knownLower.add(cs.toLowerCase());
      }
    });
    const sourceOptions = baseSources
      .map((s) => '<option value="' + escapeHtml(s) + '"' + (crmState.sourceFilter === s ? ' selected' : '') + '>' + (s === 'All' ? 'All Channels' : escapeHtml(s)) + '</option>')
      .join('');
    const catOptions = ['All', 'Residential', 'Society / RWA', 'Commercial', 'Industrial']
      .map((c) => '<option value="' + escapeHtml(c) + '"' + (crmState.categoryFilter === c ? ' selected' : '') + '>' + (c === 'All' ? 'All Segments' : escapeHtml(c)) + '</option>')
      .join('');
    const ownerOptions = '<option value="All"' + (crmState.ownerFilter === 'All' ? ' selected' : '') + '>All Owners</option>' +
      '<option value="__mine"' + (crmState.ownerFilter === '__mine' ? ' selected' : '') + '>Assigned to Me</option>' +
      crmState.members.map((mb) => '<option value="' + escapeHtml(mb.id) + '"' + (crmState.ownerFilter === mb.id ? ' selected' : '') + '>' + escapeHtml(mb.name) + '</option>').join('');

    const moveIcon = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>';

    let bodyHtml = '';
    if (crmState.leadsView === 'kanban') {
      /* With a stage chosen the board is that stage alone, its cards side by
         side - not seven columns of which six are empty and the one that
         matters is off the right edge. */
      const boardStages = crmState.stageFilter === 'All' ? CRM_KANBAN_STAGES : CRM_KANBAN_STAGES.filter((st) => st === crmState.stageFilter);
      const cols = boardStages.map((st) => {
        const colLeads = filtered.filter((l) => l.stage === st);
        const colVal = colLeads.reduce((s, l) => s + crmLeadValue(l), 0);
        const nextStageIdx = CRM_STAGE_LIST.indexOf(st) + 1;
        const nextStage = nextStageIdx < CRM_STAGE_LIST.length - 1 ? CRM_STAGE_LIST[nextStageIdx] : '';

        const cards = colLeads.length
          ? colLeads.map((l) => {
              const wa = crmWhatsAppHref(l);
              const val = crmLeadValue(l);
              return '<div class="crm-lead-card crm-kcard" draggable="true" data-crm-drag-id="' + escapeHtml(l.id) + '" data-crm-open-360="' + escapeHtml(l.id) + '">' +
                '<div class="crm-lead-card-top">' +
                  '<div class="crm-lead-avatar-row">' +
                    '<span class="crm-avatar">' + escapeHtml(crmInitials(l.name)) + '</span>' +
                    '<div><div class="crm-lead-name" role="link" tabindex="0">' + escapeHtml(l.name) + '</div><div class="crm-lead-sub">' + escapeHtml(crmDistinctCompany(l) || l.city || l.leadCode) + '</div></div>' +
                  '</div>' +
                  '<span class="crm-badge prio-' + escapeHtml(l.priority || 'Warm') + '" title="Priority">' + escapeHtml(l.priority || 'Warm') + '</span>' +
                '</div>' +
                '<div class="crm-lead-tags">' +
                  '<span class="crm-badge src-pill">' + escapeHtml(l.source) + '</span>' +
                  (l.capacityKw ? '<span class="crm-badge kw-pill">' + escapeHtml(String(l.capacityKw)) + ' kWp</span>' : '') +
                  (val ? '<span class="crm-badge">' + formatInrCompact(val) + '</span>' : '') +
                '</div>' +
                '<div class="crm-lead-card-foot">' +
                  '<span class="crm-lead-sub crm-lead-owner" title="Assigned owner">' + CRM_ICO.userMini + escapeHtml(l.assignedName || 'Unassigned') + '</span>' +
                  '<div class="crm-mini-btns" data-crm-stop="1">' +
                    (wa ? '<a class="crm-mini-btn is-wa" href="' + escapeHtml(wa) + '" target="_blank" rel="noopener">WhatsApp</a>' : '') +
                    '<button type="button" class="crm-mini-btn is-quote" data-crm-convert="' + escapeHtml(l.id) + '">' + crmQuoteActionLabel(l) + '</button>' +
                    (nextStage ? '<button type="button" class="crm-mini-btn crm-move-btn" data-crm-move-id="' + escapeHtml(l.id) + '" data-crm-move-stage="' + escapeHtml(nextStage) + '" title="Move to ' + escapeHtml(nextStage) + '" aria-label="Move to ' + escapeHtml(nextStage) + '">' + moveIcon + '</button>' : '') +
                  '</div>' +
                '</div>' +
              '</div>';
            }).join('')
          : '<div class="crm-kanban-empty">' + (boardStages.length === 1 ? 'No enquiries in this stage match the filters' : 'Drop an enquiry here') + '</div>';

        return '<div class="crm-kanban-col" data-crm-stage-col="' + escapeHtml(st) + '">' +
          '<div class="crm-kanban-col-head"><strong>' + escapeHtml(st) + ' (' + colLeads.length + ')</strong><span class="crm-kanban-col-meta">' + formatInrCompact(colVal) + '</span></div>' +
          cards +
        '</div>';
      }).join('');
      bodyHtml = '<div class="crm-kanban-scroll' + (boardStages.length === 1 ? ' is-one-stage' : '') + '">' + cols + '</div>';
    } else {
      bodyHtml = filtered.length
        ? '<div class="crm-panel-card"><div class="crm-table-wrap"><table class="crm-table crm-leads-table"><thead><tr><th>Customer</th><th class="crm-wide-only">Phone</th><th class="crm-wide-only">Channel</th><th class="crm-wide-only">Segment</th><th>Est. Value</th><th>Stage</th><th class="crm-wide-only">Owner</th><th class="crm-wide-only">Actions</th></tr></thead><tbody>' +
          filtered.map((l) => {
            const wa = crmWhatsAppHref(l);
            const val = crmLeadValue(l);
            const under = [l.leadCode, crmDistinctCompany(l)].filter(Boolean).join(' · ');
            /* A phone shows three columns; what the hidden ones say sits under the name. */
            const underNarrow = [l.capacityKw ? crmKwText(l.capacityKw) + ' kWp' : '', l.source, l.assignedName].filter(Boolean).join(' · ');
            return '<tr>' +
              '<td><button type="button" class="crm-lead-link" data-crm-open-360="' + escapeHtml(l.id) + '">' + escapeHtml(l.name) + '</button>' +
                (under ? '<br><small class="crm-cell-sub">' + escapeHtml(under) + '</small>' : '') +
                (underNarrow ? '<small class="crm-cell-sub crm-narrow-only">' + escapeHtml(underNarrow) + '</small>' : '') +
              '</td>' +
              '<td class="crm-nowrap crm-wide-only">' + escapeHtml(l.phone || l.whatsapp || '—') + '</td>' +
              '<td class="crm-wide-only"><span class="crm-badge src-pill">' + escapeHtml(l.source) + '</span></td>' +
              '<td class="crm-nowrap crm-wide-only">' + escapeHtml(l.category || '—') + (l.capacityKw ? '<br><small class="crm-cell-sub">' + crmKwText(l.capacityKw) + ' kWp</small>' : '') + '</td>' +
              '<td class="crm-nowrap">' + (val ? formatInrCompact(val) : '—') + '</td>' +
              '<td>' + crmStageBadge(l.stage) + '</td>' +
              '<td class="crm-wide-only">' + escapeHtml(l.assignedName || '—') + '</td>' +
              '<td class="crm-wide-only"><div class="crm-mini-btns">' +
                (wa ? '<a class="crm-mini-btn is-wa" href="' + escapeHtml(wa) + '" target="_blank" rel="noopener">WhatsApp</a>' : '') +
                '<button type="button" class="crm-mini-btn is-quote" data-crm-convert="' + escapeHtml(l.id) + '">' + crmQuoteActionLabel(l) + '</button>' +
              '</div></td>' +
            '</tr>';
          }).join('') +
          '</tbody></table></div></div>'
        : '<div class="crm-panel-card crm-empty-note">No enquiries match these filters. Clear a filter, or use <strong>+ Add Enquiry</strong>.</div>';
    }

    return (
      '<div class="crm-panel-card crm-leads-toolbar">' +
        '<div class="crm-toolbar">' +
          '<div class="crm-filter-group crm-filter-fields">' +
            '<input type="search" id="crmSearchInput" class="crm-search-input" placeholder="Search name, mobile, city, LD-code..." value="' + escapeHtml(crmState.search) + '" />' +
            '<select id="crmFilterSource" class="crm-filter-select" aria-label="Channel">' + sourceOptions + '</select>' +
            '<select id="crmFilterCategory" class="crm-filter-select" aria-label="Segment">' + catOptions + '</select>' +
            '<select id="crmFilterOwner" class="crm-filter-select" aria-label="Owner">' + ownerOptions + '</select>' +
          '</div>' +
          '<div class="crm-filter-group crm-filter-actions">' +
            '<div class="crm-seg" role="group" aria-label="Enquiry view">' +
              '<button type="button" class="crm-seg-btn' + (crmState.leadsView === 'kanban' ? ' is-active' : '') + '" data-crm-view="kanban" aria-pressed="' + (crmState.leadsView === 'kanban') + '">Board</button>' +
              '<button type="button" class="crm-seg-btn' + (crmState.leadsView === 'table' ? ' is-active' : '') + '" data-crm-view="table" aria-pressed="' + (crmState.leadsView === 'table') + '">List</button>' +
            '</div>' +
            '<button type="button" class="crm-btn-soft" data-crm-action="import-csv">Import CSV</button>' +
            '<button type="button" class="crm-btn-soft" data-crm-action="export-csv">Export CSV</button>' +
          '</div>' +
        '</div>' +
        '<div class="crm-stage-pills">' + stagePills + '</div>' +
      '</div>' +
      bodyHtml
    );
  }

  function renderCrmSalesTab(m) {
    const props = Array.isArray(allProposals) ? allProposals : [];
    const propMap = new Map(props.map((p) => [p.id, p]));

    /* The strip is the deal book by stage: steps 01-04 add up to Open Deals and
       step 05 is the Won card, so this tab and Overview show the same deals. */
    const inStage = (stages) => m.deals.filter((d) => d.open && stages.includes(d.stage)).length;
    const stepCounts = {
      capture: inStage(['New']),
      qualify: inStage(['Contacted']),
      survey: inStage(['Site Survey']),
      quote: inStage(['Quoted', 'Negotiation']),
      won: m.wonCount
    };

    /* Team leaderboard: leads by owner, then the quotations that have no lead,
       then the total - which is the Open Deals and Won figures of Overview. */
    const repMap = new Map();
    crmState.members.forEach((mb) => repMap.set(mb.id, { name: mb.name, leads: 0, won: 0, pipelineVal: 0, wonVal: 0 }));
    /* Only quotations that are open or won: a rejected or expired one adds
       nothing to either column, and a row of zeros explains nothing. */
    const quoteOnly = { count: 0, won: 0, pipelineVal: 0, wonVal: 0 };
    m.deals.forEach((d) => {
      if (!d.lead) {
        if (d.won) { quoteOnly.count += 1; quoteOnly.won += 1; quoteOnly.wonVal += d.value; }
        else if (d.open) { quoteOnly.count += 1; quoteOnly.pipelineVal += d.value; }
        return;
      }
      const l = d.lead;
      const key = l.assignedTo || '__unassigned';
      if (!repMap.has(key)) repMap.set(key, { name: l.assignedName || 'Unassigned', leads: 0, won: 0, pipelineVal: 0, wonVal: 0 });
      const entry = repMap.get(key);
      entry.leads += 1;
      if (d.won) { entry.won += 1; entry.wonVal += d.value; }
      else if (d.open) { entry.pipelineVal += d.value; }
    });
    const repRows = Array.from(repMap.values()).sort((a, b) => (b.wonVal + b.pipelineVal) - (a.wonVal + a.pipelineVal));
    const teamRow = (cls, name, leads, pipe, won, wonVal) => (
      '<tr' + (cls ? ' class="' + cls + '"' : '') + '><td><strong>' + name + '</strong></td><td>' + leads + '</td><td>' + formatInrCompact(pipe) + '</td><td>' + won + '</td><td><strong>' + formatInrCompact(wonVal) + '</strong></td></tr>'
    );
    const teamBody = repRows.length || quoteOnly.count
      ? repRows.map((r) => teamRow('', escapeHtml(r.name), r.leads, r.pipelineVal, r.won, r.wonVal)).join('') +
        (quoteOnly.count ? teamRow('is-note', 'Quotations with no enquiry <small>(' + quoteOnly.count + ')</small>', '—', quoteOnly.pipelineVal, quoteOnly.won, quoteOnly.wonVal) : '') +
        teamRow('is-total', 'Total', m.totalLeads, m.pipelineValue, m.wonCount, m.wonValue)
      : '<tr><td colspan="5" class="crm-empty-note">No team data yet.</td></tr>';

    /* Connected Lead <-> Quotation rows */
    const handoffLeads = crmState.leads
      .filter((l) => l.linkedProposalId || m.linkHints.has(l.id) || ['Quoted', 'Negotiation', 'Won'].includes(l.stage))
      .slice()
      .sort((a, b) => (m.linkHints.has(b.id) ? 1 : 0) - (m.linkHints.has(a.id) ? 1 : 0))
      .slice(0, 12);
    const quoteLabel = (p) => escapeHtml(p.ref || p.title || 'Quotation');
    const quoteStatus = (p) => escapeHtml(STATUS_LABEL[crmQuoteStatus(p)] || p.status || 'Draft');

    const t = crmState.targets || {};
    const canEditTargets = crmCanManageConfig();
    const progress = (done, target) => {
      const goal = Math.max(0, Number(target) || 0);
      return goal > 0 ? Math.round((done / goal) * 100) + '% of target' : 'no target set';
    };

    /* Lost / Drop-off breakdown */
    const lostLeads = crmState.leads.filter((l) => l.stage === 'Lost');
    const lostReasonsMap = new Map();
    lostLeads.forEach((l) => {
      const r = String(l.lostReason || '').trim() || 'Reason not recorded yet';
      const prev = lostReasonsMap.get(r) || { count: 0, val: 0 };
      prev.count += 1;
      prev.val += crmLeadValue(l);
      lostReasonsMap.set(r, prev);
    });
    const lostReasonRows = Array.from(lostReasonsMap.entries()).sort((a, b) => b[1].count - a[1].count);
    const lostCardHtml = lostLeads.length
      ? '<div class="crm-panel-card">' +
          '<div class="crm-card-head"><div><h3>Lost / Drop-Off Analytics (' + lostLeads.length + ')</h3><p>Primary reasons recorded on lost enquiries.</p></div><button type="button" class="crm-btn-soft" data-crm-stage-jump="Lost">Review Lost Enquiries →</button></div>' +
          '<div class="crm-target-list">' +
            lostReasonRows.map(([reason, info]) => {
              const pct = Math.round((info.count / lostLeads.length) * 100);
              return '<div class="crm-target-row">' +
                '<div class="crm-target-top"><span>' + escapeHtml(reason) + '</span><strong>' + info.count + ' <small>(' + pct + '% · ' + formatInrCompact(info.val) + ')</small></strong></div>' +
                '<div class="crm-target-bar"><i style="width:' + pct + '%;background:linear-gradient(90deg,#ef4444,#f97316);"></i></div>' +
              '</div>';
            }).join('') +
          '</div>' +
        '</div>'
      : '';

    return (
      '<div class="crm-flow-steps">' +
        '<div class="crm-flow-step"><b>01 · ENQUIRY</b><strong>Capture Enquiry</strong><span>' + crmPlural(stepCounts.capture, 'new enquiry', 'new enquiries') + '</span></div>' +
        '<div class="crm-flow-step"><b>02 · QUALIFY</b><strong>Assign &amp; Call</strong><span>' + stepCounts.qualify + ' in contact</span></div>' +
        '<div class="crm-flow-step"><b>03 · SURVEY</b><strong>Rooftop Check</strong><span>' + crmPlural(stepCounts.survey, 'site survey') + '</span></div>' +
        '<div class="crm-flow-step"><b>04 · PROPOSAL</b><strong>Solar Quotation</strong><span>' + stepCounts.quote + ' quoted or negotiating</span></div>' +
        '<div class="crm-flow-step"><b>05 · ORDER &amp; O&amp;M</b><strong>Won &amp; AMC Site</strong><span>' + crmPlural(stepCounts.won, 'order') + ' won</span></div>' +
      '</div>' +

      '<div class="crm-charts-split">' +
        '<div class="crm-panel-card">' +
          '<div class="crm-card-head"><div><h3>Team Performance</h3><p>Pipeline is every open deal; an enquiry and its quotation count once.</p></div></div>' +
          '<div class="crm-table-wrap"><table class="crm-table crm-team-table"><thead><tr><th>Team Member</th><th>Enquiries</th><th>Pipeline</th><th>Won</th><th>Won Value</th></tr></thead><tbody>' +
            teamBody +
          '</tbody></table></div>' +
        '</div>' +

        '<div class="crm-panel-card">' +
          '<div class="crm-card-head"><div><h3>Monthly Targets</h3><p>Compared with what is won in the calendar month.</p></div></div>' +
          '<form id="crmTargetsForm" class="crm-targets-form">' +
            '<label>Won revenue per month (₹)<input type="number" id="crmTargetRev" class="input" min="0" step="50000" value="' + escapeHtml(String(t.monthlyRevenueTarget || 2500000)) + '"' + (canEditTargets ? '' : ' disabled') + ' /><small>' + escapeHtml(m.month.label) + ': ' + formatInrCompact(m.month.wonValue) + ' · ' + progress(m.month.wonValue, t.monthlyRevenueTarget) + '</small></label>' +
            '<label>Capacity won per month (kWp)<input type="number" id="crmTargetKw" class="input" min="0" step="5" value="' + escapeHtml(String(t.monthlyKwTarget || 45)) + '"' + (canEditTargets ? '' : ' disabled') + ' /><small>' + escapeHtml(m.month.label) + ': ' + crmKwText(m.month.wonKw) + ' kWp · ' + progress(m.month.wonKw, t.monthlyKwTarget) + '</small></label>' +
            '<label>Deals won per month<input type="number" id="crmTargetDeals" class="input" min="0" step="1" value="' + escapeHtml(String(t.monthlyDealsTarget || 8)) + '"' + (canEditTargets ? '' : ' disabled') + ' /><small>' + escapeHtml(m.month.label) + ': ' + m.month.wonCount + ' · ' + progress(m.month.wonCount, t.monthlyDealsTarget) + '</small></label>' +
            (canEditTargets ? '<button type="submit" class="crm-btn-orange">Save Targets</button>' : '<small class="crm-cell-sub">Only managers, admins, or owners can update workspace targets.</small>') +
          '</form>' +
        '</div>' +
      '</div>' +
      lostCardHtml +

      '<div class="crm-panel-card">' +
        '<div class="crm-card-head"><div><h3>Quotation &amp; AMC Handoff</h3>' +
          (m.linkHints.size ? '<p>' + crmPlural(m.linkHints.size, 'quotation') + ' below ' + (m.linkHints.size === 1 ? 'has' : 'have') + ' the same customer name as an enquiry. Link ' + (m.linkHints.size === 1 ? 'it' : 'them') + ' so the customer counts once.</p>' : '') +
        '</div><button type="button" class="crm-btn-soft" data-go-panel="proposals">All Quotations →</button></div>' +
        (handoffLeads.length
          ? '<div class="crm-table-wrap"><table class="crm-table crm-stack"><thead><tr><th>Enquiry</th><th>Stage</th><th>kWp</th><th>Quotation</th><th>Next Step</th></tr></thead><tbody>' +
            handoffLeads.map((l) => {
              const p = l.linkedProposalId ? propMap.get(l.linkedProposalId) : null;
              const hint = !l.linkedProposalId ? m.linkHints.get(l.id) : null;
              const quoteCell = p
                ? '<strong>' + quoteLabel(p) + '</strong> · <small>' + quoteStatus(p) + '</small>'
                : l.linkedProposalId
                  ? 'Linked quotation'
                  : hint
                    ? '<span class="crm-cell-sub">Not linked. Same name: </span><strong>' + quoteLabel(hint) + '</strong> · <small>' + quoteStatus(hint) + '</small>'
                    : '<span class="crm-cell-sub">None yet</span>';
              return '<tr>' +
                '<td><button type="button" class="crm-lead-link" data-crm-open-360="' + escapeHtml(l.id) + '">' + escapeHtml(l.name) + '</button><br><small class="crm-cell-sub">' + escapeHtml(crmDistinctCompany(l) || l.city || '') + '</small></td>' +
                '<td>' + crmStageBadge(l.stage) + '</td>' +
                '<td>' + (l.capacityKw ? escapeHtml(String(l.capacityKw)) + ' kWp' : '—') + '</td>' +
                '<td><span>' + quoteCell + '</span></td>' +
                '<td class="crm-cell-actions"><div class="crm-mini-btns">' +
                  /* One next step a row. Where a quotation with this name already
                     exists the step is to link it; a second quotation can still be
                     started from the lead itself if that one is somebody else's. */
                  (hint
                    ? '<button type="button" class="crm-mini-btn is-link" data-crm-link-lead="' + escapeHtml(l.id) + '" data-crm-link-quote="' + escapeHtml(hint.id) + '">Link this quotation</button>'
                    : '<button type="button" class="crm-mini-btn is-quote" data-crm-convert="' + escapeHtml(l.id) + '">' + crmQuoteActionLabel(l) + '</button>') +
                  (l.stage === 'Won' && !l.linkedAmcId ? '<button type="button" class="crm-mini-btn" data-crm-amc="' + escapeHtml(l.id) + '">Hand off to AMC</button>' : '') +
                  (l.linkedAmcId ? '<span class="crm-badge kw-pill">AMC linked</span>' : '') +
                '</div></td>' +
              '</tr>';
            }).join('') +
            '</tbody></table></div>'
          : '<div class="crm-empty-note">An enquiry appears here once it is quoted. Use <strong>Create quotation</strong> on any enquiry in <strong>All Enquiries</strong>.</div>') +
      '</div>'
    );
  }

  /* Each lead belongs to at most one campaign. The campaign chosen on the lead
     wins. A lead with none goes to the campaign of its channel - and when several
     campaigns share that channel, to the one that was running when the lead came
     in (else the latest started before it). Counting it under every campaign of
     the channel made the Leads and Pipeline columns add up to more than exists. */
  function crmCampaignForLead(lead, campaigns) {
    if (!lead) return null;
    if (lead.campaignId) return campaigns.find((c) => c.id === lead.campaignId) || null;
    const source = String(lead.source || '').toLowerCase();
    const sameChannel = campaigns.filter((c) => c.channel && String(c.channel).toLowerCase() === source);
    if (sameChannel.length <= 1) return sameChannel[0] || null;
    const day = crmIstDay(lead.createdAt);
    const started = (c) => crmIstDay(c.startDate || c.createdAt);
    const running = sameChannel.filter((c) => (!started(c) || !day || started(c) <= day) && (!c.endDate || !day || crmIstDay(c.endDate) >= day));
    const pool = running.length ? running : sameChannel;
    return pool.slice().sort((a, b) => started(b).localeCompare(started(a)))[0];
  }

  function renderCrmMarketingTab() {
    const camps = crmState.campaigns;
    const totalSpend = camps.reduce((s, c) => s + (Number(c.spend) || 0), 0);
    const totalBudget = camps.reduce((s, c) => s + (Number(c.budget) || 0), 0);

    const byCampaign = new Map(camps.map((c) => [c.id, []]));
    crmState.leads.forEach((l) => {
      const c = crmCampaignForLead(l, camps);
      if (c && byCampaign.has(c.id)) byCampaign.get(c.id).push(l);
    });
    const campStats = camps.map((c) => {
      const attributed = byCampaign.get(c.id) || [];
      const won = attributed.filter((l) => l.stage === 'Won');
      const open = attributed.filter((l) => l.stage !== 'Won' && l.stage !== 'Lost');
      const pipe = open.reduce((s, l) => s + crmLeadValue(l), 0);
      const cpl = attributed.length > 0 && c.spend > 0 ? Math.round(c.spend / attributed.length) : 0;
      const ctr = c.impressions > 0 ? ((c.clicks / c.impressions) * 100).toFixed(2) : '0.00';
      return { camp: c, leadsCount: attributed.length, wonCount: won.length, pipe, cpl, ctr };
    });

    /* Average cost per lead = what was spent on campaigns ÷ the leads those
       campaigns brought. Dividing by every lead from an ad or web channel,
       campaign or not, made it look cheaper than any single campaign. */
    const campaignLeads = campStats.reduce((s, x) => s + x.leadsCount, 0);
    const avgCpl = campaignLeads > 0 && totalSpend > 0 ? Math.round(totalSpend / campaignLeads) : 0;
    const totalMktPipe = campStats.reduce((s, x) => s + x.pipe, 0);
    const activeCamps = camps.filter((c) => c.status === 'Active').length;

    const builtUtm = crmState.utmResult || (
      crmState.utmUrl.replace(/\/$/, '') +
      '?utm_source=' + encodeURIComponent(crmState.utmSource || 'instagram') +
      '&utm_medium=' + encodeURIComponent(crmState.utmMedium || 'paid_social') +
      '&utm_campaign=' + encodeURIComponent(crmState.utmCampaign || 'solar_rooftop')
    );

    return (
      '<div class="crm-solid-kpis">' +
        '<div class="crm-solid-kpi is-slate is-static"><div class="crm-solid-kpi-top"><span class="crm-solid-kpi-label">Total Ad Spend</span><span class="crm-solid-kpi-icon">₹</span></div><div class="crm-solid-kpi-val">' + formatInrCompact(totalSpend) + '</div><div class="crm-solid-kpi-sub">Planned budget: ' + formatInrCompact(totalBudget) + '</div></div>' +
        '<div class="crm-solid-kpi is-orange is-static"><div class="crm-solid-kpi-top"><span class="crm-solid-kpi-label">Campaign Enquiries</span><span class="crm-solid-kpi-icon">' + CRM_ICO.megaphone + '</span></div><div class="crm-solid-kpi-val">' + campaignLeads + '</div><div class="crm-solid-kpi-sub">of ' + crmPlural(crmState.leads.length, 'enquiry', 'enquiries') + ' in all</div></div>' +
        '<div class="crm-solid-kpi is-blue is-static"><div class="crm-solid-kpi-top"><span class="crm-solid-kpi-label">Avg Cost / Enquiry</span><span class="crm-solid-kpi-icon">' + CRM_ICO.target + '</span></div><div class="crm-solid-kpi-val">' + (avgCpl ? ('₹' + avgCpl.toLocaleString('en-IN')) : '—') + '</div><div class="crm-solid-kpi-sub">Ad spend ÷ campaign enquiries</div></div>' +
        '<div class="crm-solid-kpi is-green is-static"><div class="crm-solid-kpi-top"><span class="crm-solid-kpi-label">Campaign Pipeline</span><span class="crm-solid-kpi-icon">' + CRM_ICO.trend + '</span></div><div class="crm-solid-kpi-val">' + formatInrCompact(totalMktPipe) + '</div><div class="crm-solid-kpi-sub">Open deals · ' + crmPlural(activeCamps, 'active campaign') + '</div></div>' +
      '</div>' +

      '<div class="crm-panel-card">' +
        '<div class="crm-card-head">' +
          '<div><h3>Marketing Campaigns</h3><p>An enquiry counts under one campaign: the one chosen on the enquiry, else the campaign running on its channel that day.</p></div>' +
          '<button type="button" class="crm-btn-orange" data-crm-action="new-campaign">+ Campaign</button>' +
        '</div>' +
        (campStats.length
          ? '<div class="crm-table-wrap"><table class="crm-table crm-stack"><thead><tr><th>Campaign</th><th>Channel</th><th>Status</th><th>Spend / Budget</th><th>Clicks (CTR)</th><th>Enquiries</th><th>Cost / Enquiry</th><th>Open Pipeline</th><th>Actions</th></tr></thead><tbody>' +
            campStats.map(({ camp: c, leadsCount, wonCount, pipe, cpl, ctr }) => (
              '<tr>' +
                '<td><strong>' + escapeHtml(c.name) + '</strong>' + (c.utmCampaign ? '<br><small class="crm-cell-sub">utm: ' + escapeHtml(c.utmCampaign) + '</small>' : '') + '</td>' +
                '<td><span class="crm-badge src-pill">' + escapeHtml(c.channel) + '</span></td>' +
                '<td><span class="crm-badge ' + (c.status === 'Active' ? 'kw-pill' : '') + '">' + escapeHtml(c.status) + '</span></td>' +
                '<td><span><strong>' + formatInrCompact(c.spend) + '</strong> / <small>' + formatInrCompact(c.budget) + '</small></span></td>' +
                '<td><span>' + (c.clicks || 0).toLocaleString('en-IN') + ' <small>(' + ctr + '%)</small></span></td>' +
                '<td><strong>' + leadsCount + '</strong></td>' +
                '<td>' + (cpl ? ('₹' + cpl.toLocaleString('en-IN')) : '—') + '</td>' +
                '<td><span>' + formatInrCompact(pipe) + (wonCount ? ' · <strong class="crm-won-text">' + wonCount + ' won</strong>' : '') + '</span></td>' +
                '<td class="crm-cell-actions"><div class="crm-mini-btns">' +
                  '<button type="button" class="crm-mini-btn" data-crm-edit-camp="' + escapeHtml(c.id) + '">Edit</button>' +
                  '<button type="button" class="crm-mini-btn" data-crm-toggle-camp="' + escapeHtml(c.id) + '">' + (c.status === 'Active' ? 'Pause' : 'Activate') + '</button>' +
                  ((crmCanManageConfig() || (user && c.ownerName && c.ownerName === user.name)) ? '<button type="button" class="crm-mini-btn" data-crm-del-camp="' + escapeHtml(c.id) + '" aria-label="Delete campaign" title="Delete campaign">×</button>' : '') +
                '</div></td>' +
              '</tr>'
            )).join('') +
            '</tbody></table></div>'
          : '<div class="crm-empty-note">No campaigns yet. Use <strong>+ Campaign</strong> to track what an ad or a drive costs and what it brings.</div>') +
      '</div>' +

      '<div class="crm-panel-card">' +
        '<div class="crm-card-head"><div><h3>UTM Link Builder</h3></div></div>' +
        '<div class="crm-form-grid">' +
          '<label>Landing Page URL<input type="url" id="crmUtmUrl" class="input" value="' + escapeHtml(crmState.utmUrl) + '" /></label>' +
          '<label>UTM Source<input type="text" id="crmUtmSource" class="input" value="' + escapeHtml(crmState.utmSource) + '" placeholder="instagram, facebook, google, whatsapp" /></label>' +
          '<label>UTM Medium<input type="text" id="crmUtmMedium" class="input" value="' + escapeHtml(crmState.utmMedium) + '" placeholder="paid_social, cpc, broadcast" /></label>' +
          '<label>UTM Campaign<input type="text" id="crmUtmCamp" class="input" value="' + escapeHtml(crmState.utmCampaign) + '" placeholder="pune_suryaghar_subsidy" /></label>' +
        '</div>' +
        '<div class="crm-utm-row">' +
          '<code class="crm-code-box" id="crmUtmPreview">' + escapeHtml(builtUtm) + '</code>' +
          '<button type="button" class="crm-btn-orange" data-crm-copy-utm="1">Copy Tracked URL</button>' +
        '</div>' +
      '</div>'
    );
  }

  function renderCrmChannelsTab() {
    const origin = window.location.origin;
    const key = crmState.intakeKey || '';
    const publicEnquiryUrl = origin + '/enquiry';
    /* The key is a password for creating leads. The page shows its two ends;
       "Copy Webhook" still copies the whole address. */
    const shownKey = key.length > 12 ? key.slice(0, 7) + '••••••' + key.slice(-4) : (key ? '••••••' : '');
    const webhookShown = origin + '/api/crm/intake?key=' + shownKey;
    const cfg = crmState.channelConfigs || {};
    const examplePayload = JSON.stringify({
      name: 'Vikram Deshmukh',
      company: 'Skyline Heights CHS',
      phone: '+91 98230 55112',
      city: 'Baner, Pune',
      source: 'Facebook Ads',
      category: 'Society / RWA',
      capacityKw: 25,
      monthlyBill: 32000,
      message: 'Common meter rooftop solar enquiry'
    }, null, 2);

    /* The pill says what is known, not what is hoped. The server reports every
       channel as "enabled" until someone switches it off, so that alone proves
       nothing: a channel is "connected" when its token is saved, "receiving"
       when a lead has actually come in through it, and otherwise it says so.
       Referrals and society camps have nothing to connect; they are typed in. */
    const arrivedBy = new Set(crmState.leads
      .filter((l) => / (API|Intake|Connector)$/.test(String(l.createdByName || '')))
      .map((l) => String(l.source || '').toLowerCase()));
    const status = (ch) => {
      const live = (text) => ({ cls: 'live', text });
      const idle = (text) => ({ cls: 'ready', text });
      if (!ch.provider) return { cls: 'manual', text: 'Entered by hand' };
      if (ch.provider === 'solar-enquiry') return live('Page is live');
      const c = cfg[ch.provider] || {};
      const received = !!c.lastWebhookAt || Number(c.totalCaptured) > 0 || arrivedBy.has(ch.key.toLowerCase());
      if (c.enabled === false) return idle('Switched off');
      if (ch.provider === 'whatsapp') {
        return c.phoneNumberId && c.hasAccessToken ? live('API connected') : { cls: 'partial', text: 'Click-to-chat only' };
      }
      if (ch.provider === 'indiamart') {
        if (received || c.lastSyncAt) return live('Receiving enquiries');
        return c.hasKey ? live('API connected') : idle('Not connected');
      }
      if (ch.provider === 'meta') {
        if (received) return live('Receiving enquiries');
        return c.hasPageToken || c.hasAccessToken ? live('Connected') : idle('Not connected');
      }
      return received ? live('Receiving enquiries') : idle('Not receiving yet');
    };

    const cards = CRM_CHANNELS_CATALOG.map((ch) => {
      const count = crmState.leads.filter((l) => crmCanonicalSource(l.source).toLowerCase() === ch.key.toLowerCase()).length;
      const st = status(ch);
      return '<div class="crm-channel-card">' +
        '<div class="crm-channel-state"><span class="crm-conn-pill ' + st.cls + '">' + escapeHtml(st.text) + '</span><span class="crm-channel-count">' + crmPlural(count, 'enquiry', 'enquiries') + '</span></div>' +
        '<div><strong class="crm-channel-name">' + escapeHtml(ch.name) + '</strong><div class="crm-channel-tag"><i style="background:' + ch.color + ';"></i>' + escapeHtml(ch.tag) + '</div></div>' +
        '<p class="crm-channel-desc">' + escapeHtml(ch.desc) + '</p>' +
        '<div class="crm-channel-actions">' +
          (ch.key === 'Solar Enquiry Page' ? '<button type="button" class="crm-mini-btn is-quote" data-crm-action="share-enquiry">Share link / QR</button><a class="crm-mini-btn" href="' + escapeHtml(publicEnquiryUrl) + '" target="_blank" rel="noopener">Open page</a>' : '') +
          (ch.key === 'IndiaMART' ? '<button type="button" class="crm-mini-btn is-wa" data-crm-sync-im="1">Sync IndiaMART</button>' : '') +
          (ch.provider && ch.key !== 'Solar Enquiry Page' ? '<button type="button" class="crm-mini-btn is-quote" data-crm-config-provider="' + escapeHtml(ch.provider) + '">' + (st.cls === 'live' ? 'Settings' : 'Connect') + '</button>' : '') +
          '<button type="button" class="crm-mini-btn" data-crm-filter-source="' + escapeHtml(ch.key) + '">View enquiries</button>' +
        '</div>' +
      '</div>';
    }).join('');

    return (
      '<div class="crm-panel-card">' +
        '<div class="crm-card-head">' +
          '<div><h3>Enquiry Channels &amp; Integrations</h3><p>Connect enquiry pages, ad channels and webhooks.</p></div>' +
          '<div class="crm-head-actions">' +
            '<button type="button" class="crm-btn-soft" data-open-connections="1">Connections →</button>' +
            (key ? '<button type="button" class="crm-btn-soft" data-crm-test-intake="1">Verify Webhook</button><button type="button" class="crm-btn-soft" data-crm-copy-webhook="1">Copy Webhook</button><button type="button" class="crm-btn-soft" data-crm-rotate-key="1">Rotate Key</button>' : '') +
          '</div>' +
        '</div>' +
        '<div class="crm-code-box">Enquiry page: ' + escapeHtml(publicEnquiryUrl) + (key ? '\nWebhook: POST ' + escapeHtml(webhookShown) : '') + '</div>' +
        (key
          ? '<details class="crm-webhook-help"><summary>Webhook JSON format</summary><pre class="crm-code-box">' + escapeHtml(examplePayload) + '</pre></details>'
          : '') +
      '</div>' +
      '<div class="crm-channels-grid">' + cards + '</div>'
    );
  }

  function renderCrmAutomationsTab() {
    const autos = crmState.automations;
    const canEditAutos = crmCanManageConfig();
    return (
      '<div class="crm-panel-card">' +
        '<div class="crm-card-head">' +
          '<div><h3>Automation Rules</h3></div>' +
          (canEditAutos ? '<button type="button" class="crm-btn-orange" data-crm-action="new-automation">+ New Rule</button>' : '<small class="crm-cell-sub">Managed by Managers / Admins</small>') +
        '</div>' +
        (autos.length
          ? '<div class="crm-table-wrap"><table class="crm-table crm-stack"><thead><tr><th>Rule Name</th><th>Trigger</th><th>Conditions</th><th>Automated Action</th><th>Runs</th><th>Active</th><th></th></tr></thead><tbody>' +
            autos.map((a) => {
              const actDesc = a.actionType === 'assign_owner'
                ? ('Assign to ' + (a.actionOwnerName || 'Rep'))
                : a.actionType === 'set_priority_hot'
                  ? 'Mark Priority Hot 🔥'
                  : a.actionType === 'add_timeline_note'
                    ? ('Note: ' + a.actionValue)
                    : ('Follow-up in ' + (a.actionValue || '2') + 'h');
              return '<tr>' +
                '<td><strong>' + escapeHtml(a.name) + '</strong></td>' +
                '<td><span class="crm-badge src-pill">' + escapeHtml(a.triggerEvent) + '</span></td>' +
                '<td><small>Channel: <strong>' + escapeHtml(String(a.conditionSource || 'All').split(',').map((x) => x.trim()).filter(Boolean).join(', ') || 'All') + '</strong> · Segment: <strong>' + escapeHtml(a.conditionCategory || 'All') + '</strong>' + (a.minBill ? (' · Bill ≥ ₹' + Number(a.minBill).toLocaleString('en-IN')) : '') + '</small></td>' +
                '<td><strong>' + escapeHtml(actDesc) + '</strong></td>' +
                '<td>' + (a.runsCount || 0) + '</td>' +
                '<td><input type="checkbox" data-crm-toggle-auto="' + escapeHtml(a.id) + '"' + (a.enabled ? ' checked' : '') + (canEditAutos ? '' : ' disabled') + ' aria-label="Rule is active" /></td>' +
                '<td class="crm-cell-actions">' + (canEditAutos ? '<button type="button" class="crm-mini-btn" data-crm-del-auto="' + escapeHtml(a.id) + '">Delete</button>' : '') + '</td>' +
              '</tr>';
            }).join('') +
            '</tbody></table></div>'
          : '<div style="padding:22px;text-align:center;color:var(--muted);">No automation rules configured.</div>') +
      '</div>'
    );
  }

  function updateSalesNavBadge() {
    const badge = $('salesNavBadge');
    if (!badge) return;
    const openCount = (crmState.leads || []).filter((l) => l && l.stage !== 'Won' && l.stage !== 'Lost').length;
    badge.textContent = openCount > 99 ? '99+' : String(openCount);
    badge.hidden = !openCount;
  }

  function renderCrmWorkspace() {
    updateSalesNavBadge();
    const root = $('crmOsRoot');
    if (!root) return;
    bindCrmEventsOnce();
    const m = computeCrmMetrics();
    let tabBody = '';
    if (crmState.tab === 'leads') tabBody = renderCrmLeadsTab();
    else if (crmState.tab === 'sales') tabBody = renderCrmSalesTab(m);
    else if (crmState.tab === 'marketing') tabBody = renderCrmMarketingTab();
    else if (crmState.tab === 'channels') tabBody = renderCrmChannelsTab();
    else if (crmState.tab === 'automations') tabBody = renderCrmAutomationsTab();
    else tabBody = renderCrmOverviewTab(m);

    const syncLabel = crmState.fallbackLocal ? 'Local Store' : 'Synced';

    root.innerHTML =
      '<div class="crm-hero-head">' +
        '<div class="crm-hero-title-group">' +
          '<div class="crm-eyebrow-row">' +
            '<span class="crm-eyebrow">SALES PIPELINE</span>' +
            '<span class="crm-sync-pill' + (crmState.fallbackLocal ? ' is-local' : '') + '">' + escapeHtml(syncLabel) + '</span>' +
          '</div>' +
          '<h2 class="crm-hero-title">Sales &amp; CRM</h2>' +
          '<p class="crm-hero-sub">Enquiries, site surveys, follow-ups and quotation conversions.</p>' +
        '</div>' +
        '<div class="crm-hero-actions">' +
          '<button type="button" class="crm-btn-soft" data-crm-action="share-enquiry">Share /enquiry</button>' +
          '<button type="button" class="crm-btn-soft crm-wide-only" data-go-panel="exec-reports">Reports ↗</button>' +
          '<button type="button" class="crm-btn-soft crm-wide-only" data-crm-action="new-campaign">+ Campaign</button>' +
          '<button type="button" class="crm-btn-orange" data-crm-action="new-lead">+ Add Enquiry</button>' +
        '</div>' +
      '</div>' +
      '<nav class="crm-nav-tabs" aria-label="CRM and Marketing sections">' +
        '<button type="button" class="crm-nav-tab' + (crmState.tab === 'overview' ? ' is-active' : '') + '" data-crm-tab="overview">Overview</button>' +
        '<button type="button" class="crm-nav-tab' + (crmState.tab === 'leads' ? ' is-active' : '') + '" data-crm-tab="leads">All Enquiries <span class="crm-nav-badge">' + crmState.leads.length + '</span></button>' +
        '<button type="button" class="crm-nav-tab' + (crmState.tab === 'sales' ? ' is-active' : '') + '" data-crm-tab="sales">Pipeline &amp; Targets</button>' +
        '<button type="button" class="crm-nav-tab' + (crmState.tab === 'marketing' ? ' is-active' : '') + '" data-crm-tab="marketing">Campaigns <span class="crm-nav-badge">' + crmState.campaigns.length + '</span></button>' +
        '<button type="button" class="crm-nav-tab' + (crmState.tab === 'channels' ? ' is-active' : '') + '" data-crm-tab="channels">Channels</button>' +
        '<button type="button" class="crm-nav-tab' + (crmState.tab === 'automations' ? ' is-active' : '') + '" data-crm-tab="automations">Automations <span class="crm-nav-badge">' + crmState.automations.filter((a) => a.enabled).length + '</span></button>' +
      '</nav>' +
      tabBody;
    crmLabelStackTables(root);
  }

  /* On a phone a "crm-stack" table shows each row as a small card of
     "heading - value" lines. The heading comes from the table's own header
     row, so the two can never disagree. */
  function crmLabelStackTables(root) {
    root.querySelectorAll('table.crm-stack').forEach((table) => {
      const heads = Array.from(table.querySelectorAll('thead th')).map((th) => th.textContent.trim());
      table.querySelectorAll('tbody tr').forEach((tr) => {
        Array.from(tr.children).forEach((td, i) => {
          if (i > 0 && heads[i] && !td.classList.contains('crm-cell-actions')) td.setAttribute('data-label', heads[i]);
        });
      });
    });
  }

  function populateCrmDialogSelects(selectedCampId = '', selectedOwnerId = '') {
    const campSel = $('crmLeadCampaign');
    if (campSel) {
      campSel.innerHTML = '<option value="">Direct / Organic</option>' +
        crmState.campaigns.map((c) => '<option value="' + escapeHtml(c.id) + '"' + (c.id === selectedCampId ? ' selected' : '') + '>' + escapeHtml(c.name + ' (' + c.channel + ')') + '</option>').join('');
    }
    const ownSel = $('crmLeadOwner');
    const defOwner = selectedOwnerId || (user && user.id) || '';
    if (ownSel) {
      ownSel.innerHTML = crmState.members.map((mb) => '<option value="' + escapeHtml(mb.id) + '"' + (mb.id === defOwner ? ' selected' : '') + '>' + escapeHtml(mb.name) + '</option>').join('');
    }
    const autoOwnSel = $('crmAutoOwner');
    if (autoOwnSel) {
      autoOwnSel.innerHTML = '<option value="">Select team member</option>' +
        crmState.members.map((mb) => '<option value="' + escapeHtml(mb.id) + '">' + escapeHtml(mb.name) + '</option>').join('');
    }
  }

  /* The number being typed is already on a lead. While typing this is only said;
     when a new lead is saved it becomes a question - open that lead, or add a
     second one on purpose - and nothing is saved until it is answered. */
  const crmLeadDup = { allowedFor: '' };

  function crmLeadNumbersKey() {
    return Array.from(new Set([crmMobileKey($('crmLeadPhone')?.value), crmMobileKey($('crmLeadWhatsapp')?.value)].filter(Boolean))).sort().join('+');
  }

  function crmRenderLeadDupAlert(match, deciding) {
    const box = $('crmLeadDupAlert');
    if (!box) return;
    box.classList.toggle('is-deciding', !!(match && deciding));
    if (!match) { box.hidden = true; box.innerHTML = ''; return; }
    const editing = !!($('crmLeadId') && $('crmLeadId').value);
    const who = [match.leadCode, match.name].filter(Boolean).join(' · ') || 'another enquiry';
    const where = [match.stage, match.assignedName ? 'with ' + match.assignedName : ''].filter(Boolean).join(', ');
    box.hidden = false;
    box.innerHTML =
      '<div class="crm-dup-text"><strong>' + (editing ? 'Another enquiry has this mobile number.' : 'This mobile number is already on an enquiry.') + '</strong> ' +
        escapeHtml(who) + (where ? ' — ' + escapeHtml(where) : '') + (match.id ? '' : ' (not one of your enquiries)') + '.</div>' +
      '<div class="crm-dup-actions">' +
        (match.id ? '<button type="button" class="crm-mini-btn is-quote" data-crm-dup-open="' + escapeHtml(match.id) + '">Open that enquiry</button>' : '') +
        (deciding && !editing ? '<button type="button" class="crm-mini-btn" data-crm-dup-allow="1">Save as a separate enquiry</button>' : '') +
      '</div>';
    if (deciding) {
      /* The keyboard lands on the safe answer; never on "save a second one". */
      box.scrollIntoView?.({ block: 'nearest' });
      const safe = box.querySelector('[data-crm-dup-open]');
      if (safe) safe.focus();
      else { box.setAttribute('tabindex', '-1'); box.focus(); }
    }
  }

  function crmCheckLeadNumbers(deciding) {
    const hit = crmFindLeadByNumbers([$('crmLeadPhone')?.value, $('crmLeadWhatsapp')?.value], $('crmLeadId')?.value || '');
    crmRenderLeadDupAlert(hit ? { id: hit.id, leadCode: hit.leadCode, name: hit.name, stage: hit.stage || 'New', assignedName: hit.assignedName } : null, deciding);
    return hit;
  }

  function openCrmLeadModal(editLead = null) {
    const dlg = $('crmLeadDialog');
    if (!dlg) return;
    populateCrmDialogSelects(editLead ? editLead.campaignId : '', editLead ? editLead.assignedTo : '');
    crmLeadDup.allowedFor = '';
    crmRenderLeadDupAlert(null);
    $('crmLeadDlgTitle').textContent = editLead ? ('Edit Enquiry · ' + (editLead.leadCode || editLead.name)) : 'Add New Solar Enquiry';
    $('crmLeadId').value = editLead ? editLead.id : '';
    $('crmLeadName').value = editLead ? (editLead.name || '') : '';
    $('crmLeadCompany').value = editLead ? (editLead.company || '') : '';
    $('crmLeadPhone').value = editLead ? (editLead.phone || '') : '';
    $('crmLeadWhatsapp').value = editLead ? (editLead.whatsapp || '') : '';
    $('crmLeadEmail').value = editLead ? (editLead.email || '') : '';
    $('crmLeadCity').value = editLead ? (editLead.city || '') : '';
    $('crmLeadAddress').value = editLead ? (editLead.address || '') : '';
    ensureCrmSelectOption($('crmLeadSource'), editLead ? crmCanonicalSource(editLead.source || 'WhatsApp') : 'WhatsApp');
    ensureCrmSelectOption($('crmLeadCategory'), editLead ? (editLead.category || 'Residential') : 'Residential');
    $('crmLeadPriority').value = editLead ? (editLead.priority || 'Warm') : 'Warm';
    $('crmLeadKw').value = editLead && editLead.capacityKw ? String(editLead.capacityKw) : '';
    $('crmLeadBill').value = editLead && editLead.monthlyBill ? String(editLead.monthlyBill) : '';
    $('crmLeadValue').value = editLead && editLead.estimatedValue ? String(editLead.estimatedValue) : '';
    const stVal = editLead ? (editLead.stage || 'New') : 'New';
    $('crmLeadStage').value = stVal;
    if ($('crmLeadLostWrap')) $('crmLeadLostWrap').hidden = stVal !== 'Lost';
    if ($('crmLeadLostReason')) $('crmLeadLostReason').value = (editLead && editLead.lostReason) || '';
    $('crmLeadFollowup').value = editLead && editLead.nextFollowupAt ? crmLocalDateTimeValue(editLead.nextFollowupAt) : '';
    $('crmLeadNote').value = editLead ? (editLead.nextAction || '') : '';
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', 'open');
  }

  function openCrmShareEnquiryModal() {
    const dlg = $('crmShareEnquiryDialog');
    const body = $('crmShareEnqBody');
    if (!dlg || !body) return;
    const base = window.location.origin + '/enquiry';
    const links = [
      { label: 'Direct Solar Enquiry & ₹78k Subsidy Calculator', url: base },
      { label: 'Instagram Bio / Reels Link', url: base + '?utm_source=instagram&utm_medium=bio&utm_campaign=solar_reels' },
      { label: 'Facebook PM Surya Ghar Ad Link', url: base + '?utm_source=facebook&utm_medium=cpc&utm_campaign=pm_surya_ghar' },
      { label: 'WhatsApp Society / RWA Broadcast Link', url: base + '?utm_source=whatsapp&utm_medium=broadcast&utm_campaign=society_solar' }
    ];
    const waShareMsg = 'Calculate your Rooftop Solar system size, PM Surya Ghar ₹78,000 Government Subsidy & monthly electricity savings in 10 seconds with KTM Energy Experts: ' + base;
    body.innerHTML =
      '<div style="display:flex;flex-direction:column;gap:10px;margin-top:8px;">' +
        links.map((lk) => (
          '<div style="padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--surface-2,rgba(148,163,184,0.06));">' +
            '<div style="font-size:12px;font-weight:700;margin-bottom:4px;">' + escapeHtml(lk.label) + '</div>' +
            '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">' +
              '<code class="crm-code-box" style="flex:1;min-width:200px;font-size:11.5px;">' + escapeHtml(lk.url) + '</code>' +
              '<button type="button" class="crm-mini-btn is-quote" data-crm-copy-text="' + escapeHtml(lk.url) + '">Copy</button>' +
            '</div>' +
          '</div>'
        )).join('') +
        '<div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;margin-top:6px;">' +
          '<a class="crm-btn-soft crm-btn-wa" href="https://wa.me/?text=' + encodeURIComponent(waShareMsg) + '" target="_blank" rel="noopener">Share on WhatsApp ↗</a>' +
          '<a class="crm-btn-orange" style="text-decoration:none;" href="' + escapeHtml(base) + '" target="_blank" rel="noopener">Open Live /enquiry Page ↗</a>' +
        '</div>' +
      '</div>';
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', 'open');
  }

  function openCrmCampaignModal(editCamp = null) {
    const dlg = $('crmCampaignDialog');
    if (!dlg) return;
    $('crmCampDlgTitle').textContent = editCamp ? 'Edit Marketing Campaign' : 'Launch Digital Marketing Campaign';
    $('crmCampId').value = editCamp ? editCamp.id : '';
    $('crmCampName').value = editCamp ? (editCamp.name || '') : '';
    ensureCrmSelectOption($('crmCampChannel'), editCamp ? crmCanonicalSource(editCamp.channel || 'Facebook Ads') : 'Facebook Ads');
    $('crmCampStatus').value = editCamp ? (editCamp.status || 'Active') : 'Active';
    $('crmCampBudget').value = editCamp && editCamp.budget ? String(editCamp.budget) : '';
    $('crmCampSpend').value = editCamp && editCamp.spend ? String(editCamp.spend) : '';
    $('crmCampImpressions').value = editCamp && editCamp.impressions ? String(editCamp.impressions) : '';
    $('crmCampClicks').value = editCamp && editCamp.clicks ? String(editCamp.clicks) : '';
    $('crmCampStart').value = editCamp ? (editCamp.startDate || '') : '';
    $('crmCampEnd').value = editCamp ? (editCamp.endDate || '') : '';
    $('crmCampUtmSource').value = editCamp ? (editCamp.utmSource || '') : '';
    $('crmCampUtmName').value = editCamp ? (editCamp.utmCampaign || '') : '';
    $('crmCampNotes').value = editCamp ? (editCamp.notes || '') : '';
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', 'open');
  }

  function openCrmAutoModal() {
    const dlg = $('crmAutoDialog');
    if (!dlg) return;
    populateCrmDialogSelects();
    $('crmAutoName').value = '';
    $('crmAutoValue').value = '2';
    $('crmAutoMinBill').value = '0';
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', 'open');
  }

  function openCrmChannelModal(provider) {
    const dlg = $('crmChannelDialog');
    const fields = $('crmChannelFields');
    if (!dlg || !fields) return;
    $('crmChannelProvider').value = provider;
    const origin = window.location.origin;
    const cfg = crmState.channelConfigs || {};
    const key = crmState.intakeKey || '';

    if (provider === 'indiamart') {
      const im = cfg.indiamart || {};
      $('crmChannelDlgTitle').textContent = 'IndiaMART CRM Pull API v2';
      $('crmChannelDlgSub').textContent = 'Server-to-server pull from https://mapi.indiamart.com/wservce/crm/crmListing/v2/ with automatic UNIQUE_QUERY_ID deduplication.';
      fields.innerHTML =
        '<label>IndiaMART CRM Key (glusr_crm_key)<input type="password" id="crmConnImKey" class="input" placeholder="' + escapeHtml(im.crmKeyMasked || 'Paste glusr_crm_key from IndiaMART Seller Panel → Lead Manager') + '" /></label>' +
        '<label style="flex-direction:row;align-items:center;gap:8px;"><input type="checkbox" id="crmConnEnabled"' + (im.enabled || im.hasKey ? ' checked' : '') + ' /> Enable IndiaMART CRM Pull Connector</label>' +
        (im.lastError ? '<div style="font-size:11.5px;color:#dc2626;">Last sync error: ' + escapeHtml(im.lastError) + '</div>' : '') +
        (im.lastSyncAt ? '<div style="font-size:11.5px;color:#059669;">Last synced: ' + escapeHtml(crmWhen(im.lastSyncAt)) + ' (' + (im.lastSyncCount || 0) + ' new enquiries)</div>' : '');
    } else if (provider === 'meta') {
      const mt = cfg.meta || {};
      const cbUrl = origin + '/api/crm/webhooks/meta?token=' + encodeURIComponent(mt.verifyToken || '');
      $('crmChannelDlgTitle').textContent = 'Meta Lead Ads (Facebook & Instagram)';
      $('crmChannelDlgSub').textContent = 'Official Meta Webhooks (hub.challenge verification) + Graph API v20.0 leadgen_id field pull.';
      fields.innerHTML =
        '<div><span style="font-size:12px;font-weight:700;">Meta Webhook Callback URL</span><div class="crm-conn-url-box"><code>' + escapeHtml(cbUrl) + '</code></div></div>' +
        '<label>Meta Verify Token (hub.verify_token)<input type="text" id="crmConnMetaVerify" class="input" value="' + escapeHtml(mt.verifyToken || '') + '" /></label>' +
        '<label>Facebook / Instagram Page ID<input type="text" id="crmConnMetaPageId" class="input" value="' + escapeHtml(mt.pageId || '') + '" placeholder="e.g. 1048291839201" /></label>' +
        '<label>Graph API Page Access Token (for v20.0/{leadgen_id} fetch)<input type="password" id="crmConnMetaToken" class="input" placeholder="' + escapeHtml(mt.pageAccessTokenMasked || 'EAA...') + '" /></label>' +
        '<label style="flex-direction:row;align-items:center;gap:8px;"><input type="checkbox" id="crmConnEnabled"' + (mt.enabled ? ' checked' : '') + ' /> Mark Meta Lead Ads Connector Active</label>';
    } else if (provider === 'googleAds') {
      const ga = cfg.googleAds || {};
      const gUrl = origin + '/api/crm/webhooks/google';
      $('crmChannelDlgTitle').textContent = 'Google Ads Lead Form Extension Webhook';
      $('crmChannelDlgSub').textContent = 'Paste the Webhook URL & Google Key directly into your Google Ads Lead Form Asset settings.';
      fields.innerHTML =
        '<div><span style="font-size:12px;font-weight:700;">Google Ads Webhook URL</span><div class="crm-conn-url-box"><code>' + escapeHtml(gUrl) + '</code></div></div>' +
        '<label>Google Ads Key (google_key)<input type="text" id="crmConnGoogleKey" class="input" value="' + escapeHtml(ga.webhookKey || '') + '" /></label>' +
        '<label style="flex-direction:row;align-items:center;gap:8px;"><input type="checkbox" id="crmConnEnabled"' + (ga.enabled ? ' checked' : '') + ' /> Mark Google Ads Webhook Active</label>';
    } else if (provider === 'whatsapp') {
      const wa = cfg.whatsapp || {};
      const waUrl = origin + '/api/crm/webhooks/whatsapp?token=' + encodeURIComponent(wa.verifyToken || '');
      $('crmChannelDlgTitle').textContent = 'WhatsApp Business Cloud API (WaBa)';
      $('crmChannelDlgSub').textContent = 'Receive customer WhatsApp replies onto enquiry timelines & send outbound Cloud API messages from Customer 360°.';
      fields.innerHTML =
        '<div><span style="font-size:12px;font-weight:700;">WhatsApp Cloud Webhook URL</span><div class="crm-conn-url-box"><code>' + escapeHtml(waUrl) + '</code></div></div>' +
        '<label>Webhook Verify Token<input type="text" id="crmConnWaVerify" class="input" value="' + escapeHtml(wa.verifyToken || '') + '" /></label>' +
        '<label>Meta Phone Number ID<input type="text" id="crmConnWaPhoneId" class="input" value="' + escapeHtml(wa.phoneNumberId || '') + '" placeholder="e.g. 109283746512345" /></label>' +
        '<label>Business WhatsApp Number<input type="text" id="crmConnWaPhone" class="input" value="' + escapeHtml(wa.businessPhone || '') + '" placeholder="+91 98220 00000" /></label>' +
        '<label>Permanent Cloud API Access Token<input type="password" id="crmConnWaToken" class="input" placeholder="' + escapeHtml(wa.accessTokenMasked || 'EAA...') + '" /></label>' +
        '<label style="flex-direction:row;align-items:center;gap:8px;"><input type="checkbox" id="crmConnEnabled"' + (wa.enabled ? ' checked' : '') + ' /> Enable Outbound WhatsApp Cloud API</label>';
    } else if (provider === 'justdial') {
      const jdUrl = origin + '/api/crm/intake?source=JustDial&key=' + encodeURIComponent(key);
      $('crmChannelDlgTitle').textContent = 'JustDial & TradeIndia Push Webhook';
      $('crmChannelDlgSub').textContent = 'Supports both HTTP GET query params and HTTP POST JSON payloads with leadid deduplication.';
      fields.innerHTML =
        '<div><span style="font-size:12px;font-weight:700;">Push Endpoint URL</span><div class="crm-conn-url-box"><code>' + escapeHtml(jdUrl) + '</code></div></div>' +
        '<label style="flex-direction:row;align-items:center;gap:8px;"><input type="checkbox" id="crmConnEnabled" checked /> Enable Marketplace Push Capture</label>';
    } else {
      const webUrl = origin + '/api/crm/intake?source=Website&key=' + encodeURIComponent(key);
      const snippet = '<form onsubmit="event.preventDefault();fetch(\'' + webUrl + '\',{method:\'POST\',headers:{\'Content-Type\':\'application/json\'},body:JSON.stringify({name:this.name.value,phone:this.phone.value,city:this.city.value,monthlyBill:this.bill.value,source:\'Website\'})}).then(()=>alert(\'Solar enquiry submitted!\'))">\n  <input name="name" placeholder="Your Name" required />\n  <input name="phone" placeholder="Mobile Number" required />\n  <input name="city" placeholder="City / Society" />\n  <input name="bill" type="number" placeholder="Monthly Electricity Bill (₹)" />\n  <button type="submit">Get Free Solar Quote</button>\n</form>';
      $('crmChannelDlgTitle').textContent = 'Website Solar Lead Form & CORS API';
      $('crmChannelDlgSub').textContent = 'Embed this HTML snippet on any external website or WordPress landing page to stream enquiries directly into CRM.';
      fields.innerHTML =
        '<div><span style="font-size:12px;font-weight:700;">CORS POST Endpoint</span><div class="crm-conn-url-box"><code>' + escapeHtml(webUrl) + '</code></div></div>' +
        '<label>Allowed CORS Origins<input type="text" id="crmConnWebOrigins" class="input" value="' + escapeHtml((cfg.website && cfg.website.allowedOrigins) || '*') + '" /></label>' +
        '<div><span style="font-size:12px;font-weight:700;">Ready-to-Paste Website HTML Form</span><pre class="crm-code-box" style="margin-top:6px;">' + escapeHtml(snippet) + '</pre></div>' +
        '<label style="flex-direction:row;align-items:center;gap:8px;"><input type="checkbox" id="crmConnEnabled" checked /> Enable Cross-Origin Website Capture</label>';
    }
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', 'open');
  }

  function buildCrmStageWhatsAppTemplates(lead) {
    const first = String(lead.name || 'Sir/Madam').trim().split(/\s+/)[0];
    const kw = lead.capacityKw ? (lead.capacityKw + ' kWp') : 'rooftop solar';
    const city = lead.city ? (' in ' + lead.city) : '';
    const subNote = lead.category === 'Residential' ? ' (eligible for up to ₹78,000 PM Surya Ghar Central Subsidy)' : '';
    return [
      {
        label: '1. Intro & Subsidy',
        text: 'Namaste ' + first + ' ji, greetings from KTM Energy Experts! Thank you for your ' + kw + ' solar enquiry' + city + subNote + '. Please share a photo of your latest electricity bill so our engineer can prepare your exact solar sizing & savings sheet.'
      },
      {
        label: '2. Site Survey Confirm',
        text: 'Hello ' + first + ' ji, our KTM Solar Engineer is scheduling your shadow-free rooftop site survey' + city + ' for your ' + kw + ' plant. Please let us know your preferred time slot tomorrow (Morning 10:30 AM or Evening 4:30 PM).'
      },
      {
        label: '3. Quote & ROI Nudge',
        text: 'Hello ' + first + ' ji, hope you reviewed the ' + kw + ' N-Type TOPCon Solar Proposal shared by KTM Energy Experts. Let us know if you have any questions on structure height, inverter warranty, or bank solar EMI / subsidy paperwork!'
      },
      {
        label: '4. Net-Metering Docs',
        text: 'Congratulations ' + first + ' ji! To initiate your MSEDCL net-metering & PM Surya Ghar portal registration with KTM Energy Experts, please share: 1) Electricity Bill, 2) Aadhaar + PAN copy, 3) Cancelled Cheque / Passbook.'
      }
    ];
  }

  function renderCrm360Modal(leadId) {
    const lead = crmState.leads.find((l) => l.id === leadId);
    const dlg = $('crm360Dialog');
    const body = $('crm360Body');
    if (!lead || !dlg || !body) return;
    crmState.activeLeadId = leadId;
    const wa = crmWhatsAppHref(lead);
    const rawDigits = String(lead.whatsapp || lead.phone || '').replace(/\D+/g, '');
    const waPhone = rawDigits.length >= 10 ? (rawDigits.length === 10 ? '91' + rawDigits : rawDigits) : '';
    const val = crmLeadValue(lead);
    const linkedQuote = lead.linkedProposalId ? (Array.isArray(allProposals) ? allProposals : []).find((p) => p && p.id === lead.linkedProposalId) : null;
    const sv = (lead.survey && typeof lead.survey === 'object') ? lead.survey : {};
    const stageSteps = CRM_STAGE_LIST.map((st) => (
      '<button type="button" class="crm-stage-pill' + (lead.stage === st ? ' is-active' : '') + '" data-crm-move-id="' + escapeHtml(lead.id) + '" data-crm-move-stage="' + escapeHtml(st) + '">' + escapeHtml(st) + '</button>'
    )).join('');

    const waTemplatesHtml = waPhone
      ? '<div style="margin-top:12px;padding-top:10px;border-top:1px dashed var(--line);">' +
          '<div style="font-size:11.5px;font-weight:700;color:#15803d;margin-bottom:6px;">1-Click Solar EPC WhatsApp Templates</div>' +
          '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
            buildCrmStageWhatsAppTemplates(lead).map((tpl) => (
              '<a class="crm-mini-btn" style="text-decoration:none;border-color:#bbf7d0;color:#166534;background:rgba(22,163,74,0.06);" href="https://wa.me/' + escapeHtml(waPhone) + '?text=' + encodeURIComponent(tpl.text) + '" target="_blank" rel="noopener" data-crm-wa-tpl="' + escapeHtml(tpl.label) + '" data-crm-stop="1">' + escapeHtml(tpl.label) + ' ↗</a>'
            )).join('') +
          '</div>' +
        '</div>'
      : '';

    const lostBannerHtml = lead.stage === 'Lost'
      ? '<div style="margin-top:12px;padding:10px 12px;border-radius:10px;background:rgba(239,68,68,0.08);border:1px solid rgba(239,68,68,0.28);display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">' +
          '<span style="font-size:12.5px;font-weight:700;color:#b91c1c;">Lost Reason: ' + escapeHtml(lead.lostReason || 'Not specified — select to improve funnel analytics') + '</span>' +
          '<select id="crm360LostReasonSelect" class="crm-filter-select" data-crm-lost-lead="' + escapeHtml(lead.id) + '">' +
            '<option value="">Select Lost Reason...</option>' +
            ['Chose Lower-Price Local EPC', 'Budget / Waiting for Bank Solar Loan', 'Roof Shadow / Insufficient Terrace Area', 'Rented Property / Society NOC Pending', 'Project Postponed (3-6 Months)', 'Unreachable / Invalid Number'].map((r) => (
              '<option value="' + escapeHtml(r) + '"' + (lead.lostReason === r ? ' selected' : '') + '>' + escapeHtml(r) + '</option>'
            )).join('') +
          '</select>' +
        '</div>'
      : '';

    const tlItems = Array.isArray(lead.timeline) && lead.timeline.length
      ? lead.timeline.map((t) => (
          '<div class="crm-tl-item">' +
            '<strong>[' + escapeHtml(String(t.type || 'note').toUpperCase()) + ']</strong> ' + escapeHtml(t.text || '') +
            '<small>' + escapeHtml([t.byName || 'Team', crmWhen(t.createdAt)].filter(Boolean).join(' · ')) + '</small>' +
          '</div>'
        )).join('')
      : '<div style="font-size:12px;color:var(--muted);">No activity logged yet.</div>';

    body.innerHTML =
      '<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;padding-right:28px;">' +
        '<div>' +
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;"><span class="crm-badge src-pill">' + escapeHtml(lead.leadCode || 'ENQUIRY') + '</span>' + crmStageBadge(lead.stage) + '<span class="crm-badge prio-' + escapeHtml(lead.priority) + '">' + escapeHtml(lead.priority) + ' priority</span><span class="crm-badge kw-pill">' + escapeHtml(lead.source) + '</span></div>' +
          '<h2 id="crm360Title" style="margin:6px 0 2px;">' + escapeHtml(lead.name) + (crmDistinctCompany(lead) ? ' · ' + escapeHtml(crmDistinctCompany(lead)) : '') + '</h2>' +
          '<p class="sub" style="margin:0;">' + escapeHtml([crmLeadPlace(lead), lead.phone, lead.email].filter(Boolean).join(' · ') || 'Customer 360° Profile') + '</p>' +
        '</div>' +
        '<div style="display:flex;gap:7px;flex-wrap:wrap;">' +
          (wa ? '<a class="crm-btn-soft crm-btn-wa" href="' + escapeHtml(wa) + '" target="_blank" rel="noopener">WhatsApp</a>' : '') +
          (lead.phone ? '<a class="crm-btn-soft" style="text-decoration:none;" href="tel:' + escapeHtml(lead.phone) + '">Call</a>' : '') +
          '<button type="button" class="crm-btn-orange" data-crm-convert="' + escapeHtml(lead.id) + '">' + crmQuoteActionLabel(lead) + '</button>' +
          '<button type="button" class="crm-btn-soft" data-crm-bill-lead="' + escapeHtml(lead.id) + '">Generate GST Invoice</button>' +
          (lead.stage === 'Won' && !lead.linkedAmcId ? '<button type="button" class="crm-btn-soft" data-crm-amc="' + escapeHtml(lead.id) + '">Hand off to AMC</button>' : '') +
          '<button type="button" class="crm-btn-soft" data-crm-edit-lead="' + escapeHtml(lead.id) + '">Edit</button>' +
          '<button type="button" class="crm-btn-soft" style="color:#dc2626;" data-crm-del-lead="' + escapeHtml(lead.id) + '">Delete</button>' +
        '</div>' +
      '</div>' +
      '<div class="crm-stage-pills" style="margin-top:14px;">' + stageSteps + '</div>' +
      lostBannerHtml +
      '<div class="crm-360-layout">' +
        '<div style="display:flex;flex-direction:column;gap:12px;">' +
          '<div class="crm-panel-card" style="padding:14px 16px;">' +
            '<h3 style="margin:0 0 10px;font-size:14px;">Solar Sizing &amp; Deal Snapshot</h3>' +
            '<div style="display:grid;grid-template-columns:repeat(2,1fr);gap:10px;font-size:12.5px;">' +
              '<div><span style="color:var(--muted)">Segment:</span><br><strong>' + escapeHtml(lead.category) + '</strong></div>' +
              '<div><span style="color:var(--muted)">Est. Capacity:</span><br><strong>' + (lead.capacityKw ? (escapeHtml(String(lead.capacityKw)) + ' kWp') : 'Not sized yet') + '</strong></div>' +
              '<div><span style="color:var(--muted)">Monthly Bill:</span><br><strong>' + (lead.monthlyBill ? ('₹' + Number(lead.monthlyBill).toLocaleString('en-IN')) : '—') + '</strong></div>' +
              '<div><span style="color:var(--muted)">' + (crmQuotePrice(linkedQuote) ? 'Quoted Price:' : 'Est. Deal Value:') + '</span><br><strong>' + (val ? formatInrCompact(val) : '—') + '</strong></div>' +
              '<div><span style="color:var(--muted)">Quotation:</span><br><strong>' + (linkedQuote ? escapeHtml((linkedQuote.ref || linkedQuote.title || 'Linked') + ' · ' + (STATUS_LABEL[crmQuoteStatus(linkedQuote)] || linkedQuote.status || 'Draft')) : (lead.linkedProposalId ? 'Linked' : 'None yet')) + '</strong>' +
                (lead.linkedProposalId ? ' <button type="button" class="crm-link-btn" data-crm-unlink-lead="' + escapeHtml(lead.id) + '">Unlink</button>' : '') + '</div>' +
              '<div><span style="color:var(--muted)">Assigned Owner:</span><br><strong>' + escapeHtml(lead.assignedName || 'Unassigned') + '</strong></div>' +
              '<div><span style="color:var(--muted)">Next Follow-up:</span><br><strong>' + (crmWhen(lead.nextFollowupAt) || 'None scheduled') + '</strong></div>' +
            '</div>' +
            waTemplatesHtml +
            '<form id="crm360NoteForm" style="margin-top:14px;padding-top:12px;border-top:1px solid var(--line);display:flex;flex-direction:column;gap:8px;">' +
              '<strong style="font-size:12.5px;">Log Call, WhatsApp, Site Survey or Decision Note</strong>' +
              '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
                '<select id="crm360NoteType" class="crm-filter-select"><option value="call">Call</option><option value="whatsapp">WhatsApp</option><option value="survey">Site Survey</option><option value="meeting">Meeting</option><option value="note">Note</option></select>' +
                '<input type="text" id="crm360NoteText" class="input" style="flex:1;min-width:180px;" required placeholder="Type summary or WhatsApp message..." />' +
                '<button type="submit" class="crm-btn-orange">Log</button>' +
                '<button type="button" class="crm-btn-soft" data-crm-send-waba="' + escapeHtml(lead.id) + '" title="Send live message via WhatsApp Business Cloud API">Send via WaBa API</button>' +
              '</div>' +
            '</form>' +
          '</div>' +

          '<form id="crm360SurveyForm" class="crm-panel-card" style="padding:14px 16px;">' +
            '<div class="crm-survey-head">' +
              '<h3>Rooftop Technical Site Survey Sheet</h3>' +
              '<button type="submit" class="crm-mini-btn is-quote">Save Survey Specs</button>' +
            '</div>' +
            '<div class="crm-survey-grid">' +
              '<label>Rooftop Type<select id="svRoofType" class="input">' +
                ['RCC Flat', 'Elevated Pergola (8–10 ft)', 'Industrial Metal Shed', 'Tile / Sloped Roof'].map((o) => '<option value="' + escapeHtml(o) + '"' + (sv.roofType === o ? ' selected' : '') + '>' + escapeHtml(o) + '</option>').join('') +
              '</select></label>' +
              '<label>DISCOM &amp; Phase<select id="svDiscom" class="input">' +
                ['MSEDCL · Three Phase', 'MSEDCL · Single Phase', 'Torrent / Adani / Tata', 'Other State DISCOM'].map((o) => '<option value="' + escapeHtml(o) + '"' + (sv.discom === o ? ' selected' : '') + '>' + escapeHtml(o) + '</option>').join('') +
              '</select></label>' +
              '<label>Shadow-Free Area (sq.ft)<input type="number" id="svArea" class="input" inputmode="decimal" value="' + escapeHtml(sv.shadowFreeSqft || '') + '" placeholder="e.g. 450" /></label>' +
              '<label>Sanctioned Load (kW)<input type="number" id="svSanctioned" step="0.5" class="input" inputmode="decimal" value="' + escapeHtml(sv.sanctionedKw || '') + '" placeholder="e.g. 5" /></label>' +
              '<label>Subsidy / Financing<select id="svSubsidyMode" class="input">' +
                ['PM Surya Ghar DBT (up to ₹78k)', 'Housing Society ₹18k/kW', '40% AD Tax Shield (C&I)', 'Bank Solar Loan / EMI', 'Self-Funded Direct'].map((o) => '<option value="' + escapeHtml(o) + '"' + (sv.subsidyMode === o ? ' selected' : '') + '>' + escapeHtml(o) + '</option>').join('') +
              '</select></label>' +
              '<label>Consumer / Meter No.<input type="text" id="svConsumerNo" class="input" value="' + escapeHtml(sv.consumerNo || '') + '" placeholder="12-digit MSEDCL Consumer No." /></label>' +
              '<label class="is-wide">Structure, Earthing &amp; Cable Route Notes<input type="text" id="svTechNotes" class="input" value="' + escapeHtml(sv.techNotes || '') + '" placeholder="e.g. Zero shadow south-facing, 35m DC cable run, HDGI elevated structure" /></label>' +
            '</div>' +
          '</form>' +
        '</div>' +
        '<div class="crm-panel-card" style="padding:14px 16px;">' +
          '<h3 style="margin:0 0 10px;font-size:14px;">Customer 360° Timeline</h3>' +
          '<div class="crm-timeline-list">' + tlItems + '</div>' +
        '</div>' +
      '</div>';

    if (!dlg.open) {
      if (typeof dlg.showModal === 'function') dlg.showModal();
      else dlg.setAttribute('open', 'open');
    }
  }

  async function saveCrmLeadUpdate(leadId, patch) {
    const idx = crmState.leads.findIndex((l) => l.id === leadId);
    if (idx < 0) return null;
    if (crmState.fallbackLocal) {
      const cur = crmState.leads[idx];
      const next = Object.assign({}, cur, patch, { updatedAt: new Date().toISOString() });
      if (patch.stage && patch.stage !== 'Lost' && patch.lostReason === undefined) {
        next.lostReason = '';
      }
      delete next.timelineEntry;
      const byName = (user && user.name) || 'Team';
      let timeline = Array.isArray(cur.timeline) ? cur.timeline : [];
      if (patch.stage && patch.stage !== cur.stage) {
        timeline = [{ id: 'tl_' + Date.now() + '_s', type: 'stage', text: 'Stage moved from ' + (cur.stage || 'New') + ' to ' + patch.stage, byName, createdAt: next.updatedAt }, ...timeline];
      }
      if (patch.timelineEntry) {
        timeline = [{ id: 'tl_' + Date.now(), type: patch.timelineEntry.type || 'note', text: patch.timelineEntry.text, byName, createdAt: next.updatedAt }, ...timeline];
      }
      next.timeline = timeline;
      crmState.leads[idx] = next;
      crmLocalSave();
      renderCrmWorkspace();
      if (crmState.activeLeadId === leadId && $('crm360Dialog')?.open) renderCrm360Modal(leadId);
      return next;
    }
    const res = await api.updateCrmLead(leadId, patch);
    if (res && res.lead) {
      crmState.leads[idx] = res.lead;
      renderCrmWorkspace();
      if (crmState.activeLeadId === leadId && $('crm360Dialog')?.open) renderCrm360Modal(leadId);
      return res.lead;
    }
    return null;
  }

  async function convertCrmLeadToProposal(leadId) {
    const lead = crmState.leads.find((l) => l.id === leadId);
    if (!lead) return;
    if (lead.linkedProposalId) {
      openInStudio(lead.linkedProposalId);
      return;
    }
    try {
      const catMap = { 'Residential': 'residential', 'Society / RWA': 'rwa', 'Commercial': 'commercial', 'Industrial': 'industrial' };
      const custType = catMap[lead.category] || 'residential';
      const kwp = Number(lead.capacityKw) || (lead.monthlyBill ? Math.max(2, Math.round((lead.monthlyBill / 1100) * 2) / 2) : 5);
      const company = crmDistinctCompany(lead);
      const custTitle = company ? (company + ' (' + lead.name + ')') : lead.name;
      const addr = crmLeadPlace(lead);
      const sv = (lead.survey && typeof lead.survey === 'object') ? lead.survey : {};
      const res = await api.createProposal({
        status: 'draft',
        title: custTitle + ' — ' + kwp + ' kWp',
        form: {
          custName: custTitle,
          custAddress: addr,
          custPhone: lead.phone || lead.whatsapp || '',
          custEmail: lead.email || '',
          capacity: String(kwp),
          customerType: custType,
          sanctionedLoad: sv.sanctionedKw ? String(sv.sanctionedKw) : '',
          structureNotes: [sv.roofType, sv.discom, sv.techNotes].filter(Boolean).join(' · '),
          prepName: lead.assignedName || (user && user.name) || ''
        }
      });
      const createdId = res && res.proposal && res.proposal.id;
      const createdRef = (res && res.proposal && res.proposal.ref) || 'Solar Quotation';
      if (createdId) {
        await saveCrmLeadUpdate(lead.id, {
          stage: ['Won', 'Negotiation'].includes(lead.stage) ? lead.stage : 'Quoted',
          capacityKw: lead.capacityKw || kwp,
          linkedProposalId: createdId,
          timelineEntry: { type: 'quote', text: 'Quotation created (' + createdRef + ')' }
        });
        toast('Quotation ' + createdRef + ' created for this enquiry', 'ok');
        openInStudio(createdId);
      }
    } catch (err) {
      toast((err && err.message) || 'Could not create quotation from enquiry', 'err');
    }
  }

  /* Link a quotation that was started in the Studio to the lead of the same
     customer, so the two count as one deal. The stage follows the quotation
     only forwards - an accepted quotation makes the lead Won, any other one
     makes an early lead Quoted - and the dialog says so before anything is
     saved. A lead that is already further on keeps its stage. */
  function crmStageAfterLinking(lead, quote) {
    if (crmQuoteStatus(quote) === 'accepted') return 'Won';
    return ['New', 'Contacted', 'Site Survey'].includes(lead.stage) && !CRM_QUOTE_CLOSED_STATUSES.has(crmQuoteStatus(quote)) ? 'Quoted' : lead.stage;
  }

  async function linkCrmLeadToQuotation(leadId, quoteId) {
    const lead = crmState.leads.find((l) => l.id === leadId);
    const quote = (Array.isArray(allProposals) ? allProposals : []).find((p) => p && p.id === quoteId);
    if (!lead || !quote) { toast('That quotation is no longer in the list. Refresh and try again.', 'err'); return; }
    const label = quote.ref || quote.title || 'This quotation';
    const stage = crmStageAfterLinking(lead, quote);
    const yes = await confirmDialog({
      title: 'Link this quotation to the enquiry?',
      body: label + (quote.customer ? ' (' + quote.customer + ')' : '') + ' will be linked to ' + [lead.leadCode, lead.name].filter(Boolean).join(' · ') +
        ', and the two will count as one deal.' +
        (stage !== lead.stage ? ' The enquiry moves from ' + lead.stage + ' to ' + stage + '.' : ' The enquiry stays in ' + lead.stage + '.'),
      confirm: 'Link',
      cancel: 'Cancel'
    });
    if (!yes) return;
    try {
      const patch = { linkedProposalId: quote.id, timelineEntry: { type: 'quote', text: 'Linked quotation ' + label } };
      if (stage !== lead.stage) patch.stage = stage;
      await saveCrmLeadUpdate(lead.id, patch);
      toast('Linked. This customer now counts once.', 'ok');
    } catch (err) {
      toast((err && err.message) || 'Could not link the quotation', 'err');
    }
  }

  async function unlinkCrmLeadQuotation(leadId) {
    const lead = crmState.leads.find((l) => l.id === leadId);
    if (!lead || !lead.linkedProposalId) return;
    const quote = (Array.isArray(allProposals) ? allProposals : []).find((p) => p && p.id === lead.linkedProposalId);
    const label = (quote && (quote.ref || quote.title)) || 'the quotation';
    const yes = await confirmDialog({
      title: 'Unlink the quotation from this enquiry?',
      body: 'The quotation ' + label + ' is not deleted. It will no longer follow this enquiry, and the two will count as separate deals. The enquiry stays in ' + lead.stage + '.',
      confirm: 'Unlink',
      cancel: 'Cancel'
    });
    if (!yes) return;
    try {
      await saveCrmLeadUpdate(lead.id, { linkedProposalId: '', timelineEntry: { type: 'quote', text: 'Unlinked quotation ' + label } });
      toast('Quotation unlinked', 'ok');
    } catch (err) {
      toast((err && err.message) || 'Could not unlink the quotation', 'err');
    }
  }

  async function handoffCrmLeadToAmc(leadId) {
    const lead = crmState.leads.find((l) => l.id === leadId);
    if (!lead) return;
    try {
      const res = await api.createAmc({
        customerName: lead.company || lead.name,
        siteName: (lead.company || lead.name) + ' Solar Plant',
        phone: lead.phone || lead.whatsapp || '',
        location: crmLeadPlace(lead),
        capacityKw: String(lead.capacityKw || ''),
        subsidy: lead.category === 'Residential' ? 'Subsidy' : 'Non-subsidy',
        amcStatus: 'Active',
        serviceScope: 'Cleaning + Visit',
        visitFreq: 'Quarterly',
        planType: 'Comprehensive',
        status: 'active',
        notes: 'Handed off from CRM Enquiry ' + (lead.leadCode || lead.name)
      });
      const amcId = res && res.contract && res.contract.id;
      if (amcId) {
        await saveCrmLeadUpdate(lead.id, {
          linkedAmcId: amcId,
          timelineEntry: { type: 'amc', text: 'Commissioned plant handed off to AMC & Maintenance fleet' }
        });
        toast('Site onboarded to AMC & Maintenance!', 'ok');
      }
    } catch (err) {
      toast((err && err.message) || 'Could not create AMC site', 'err');
    }
  }

  function exportCrmLeadsCsv() {
    const rows = crmFilteredLeads();
    const headers = ['LeadCode', 'Name', 'Company', 'Phone', 'Email', 'City', 'Source', 'Category', 'CapacityKw', 'MonthlyBill', 'EstimatedValue', 'Stage', 'Priority', 'Owner'];
    const escCsv = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const lines = [headers.join(',')].concat(rows.map((l) => [
      l.leadCode, l.name, l.company, l.phone, l.email, l.city, l.source, l.category,
      l.capacityKw, l.monthlyBill, l.estimatedValue, l.stage, l.priority, l.assignedName
    ].map(escCsv).join(',')));
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'ktm-crm-leads-' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('Exported ' + rows.length + ' enquiries to CSV', 'ok');
  }

  function bindCrmEventsOnce() {
    if (crmEventsBound) return;
    crmEventsBound = true;

    const closeDlg = (id) => { const d = $(id); if (d) { if (typeof d.close === 'function') d.close(); else d.removeAttribute('open'); } };
    $('crmLeadDlgClose')?.addEventListener('click', () => closeDlg('crmLeadDialog'));
    $('crmLeadCancel')?.addEventListener('click', () => closeDlg('crmLeadDialog'));
    $('crm360Close')?.addEventListener('click', () => closeDlg('crm360Dialog'));
    $('crmCampDlgClose')?.addEventListener('click', () => closeDlg('crmCampaignDialog'));
    $('crmCampCancel')?.addEventListener('click', () => closeDlg('crmCampaignDialog'));
    $('crmAutoDlgClose')?.addEventListener('click', () => closeDlg('crmAutoDialog'));
    $('crmAutoCancel')?.addEventListener('click', () => closeDlg('crmAutoDialog'));
    $('crmChannelDlgClose')?.addEventListener('click', () => closeDlg('crmChannelDialog'));
    $('crmChannelCancel')?.addEventListener('click', () => closeDlg('crmChannelDialog'));
    $('crmShareEnqClose')?.addEventListener('click', () => closeDlg('crmShareEnquiryDialog'));
    $('crmShareEnquiryDialog')?.addEventListener('click', async (e) => {
      const cp = e.target.closest('[data-crm-copy-text]');
      if (cp) {
        const txt = cp.getAttribute('data-crm-copy-text') || '';
        try { await navigator.clipboard.writeText(txt); } catch (_) {}
        toast('Link copied to clipboard!', 'ok');
      }
    });

    /* The same mobile number on another lead: said while it is typed, asked
       when a new lead is saved. Both number boxes are checked, against both
       numbers of every lead on this screen. */
    ['crmLeadPhone', 'crmLeadWhatsapp'].forEach((id) => {
      $(id)?.addEventListener('input', () => { crmCheckLeadNumbers(false); });
    });
    $('crmLeadDupAlert')?.addEventListener('click', (e) => {
      if (e.target.closest('[data-crm-dup-allow]')) {
        crmLeadDup.allowedFor = crmLeadNumbersKey();
        const form = $('crmLeadForm');
        if (form && typeof form.requestSubmit === 'function') form.requestSubmit();
        else if (form) form.dispatchEvent(new Event('submit', { cancelable: true }));
        return;
      }
      const btn = e.target.closest('[data-crm-dup-open]');
      if (!btn) return;
      const id = btn.getAttribute('data-crm-dup-open');
      closeDlg('crmLeadDialog');
      if (id) renderCrm360Modal(id);
    });
    $('crmLeadStage')?.addEventListener('change', (e) => {
      if ($('crmLeadLostWrap')) $('crmLeadLostWrap').hidden = e.target.value !== 'Lost';
    });

    /* Delegated clicks inside #crmOsRoot and #crm360Dialog */
    const handleCrmClick = async (e) => {
      const stopWrap = e.target.closest('[data-crm-stop]');
      const tabBtn = e.target.closest('[data-crm-tab]');
      if (tabBtn) { crmState.tab = tabBtn.dataset.crmTab; renderCrmWorkspace(); return; }

      const goTab = e.target.closest('[data-crm-go-tab]');
      if (goTab) { crmState.tab = goTab.dataset.crmGoTab; renderCrmWorkspace(); return; }

      const stageJump = e.target.closest('[data-crm-stage-jump]');
      if (stageJump) {
        crmState.tab = 'leads';
        crmState.stageFilter = stageJump.dataset.crmStageJump;
        renderCrmWorkspace();
        return;
      }

      const linkBtn = e.target.closest('[data-crm-link-quote]');
      if (linkBtn) { e.stopPropagation(); await linkCrmLeadToQuotation(linkBtn.dataset.crmLinkLead, linkBtn.dataset.crmLinkQuote); return; }

      const unlinkBtn = e.target.closest('[data-crm-unlink-lead]');
      if (unlinkBtn) { e.stopPropagation(); await unlinkCrmLeadQuotation(unlinkBtn.dataset.crmUnlinkLead); return; }

      const goPanel = e.target.closest('[data-go-panel]');
      if (goPanel) { showPanel(goPanel.dataset.goPanel); return; }

      const calDateBtn = e.target.closest('[data-crm-cal-date]');
      if (calDateBtn) {
        crmState.calDay = calDateBtn.getAttribute('data-crm-cal-date') || '';
        if (crmState.calDay) crmState.calMonth = crmState.calDay.slice(0, 7);
        renderCrmWorkspace();
        return;
      }

      const calStepBtn = e.target.closest('[data-crm-cal-step]');
      if (calStepBtn) {
        const step = Number(calStepBtn.getAttribute('data-crm-cal-step')) || 0;
        const base = (crmState.calMonth || crmIstDay(new Date().toISOString()).slice(0, 7)).split('-').map(Number);
        const dt = new Date(Date.UTC(base[0], base[1] - 1 + step, 1, 6));
        const nextMonth = dt.getUTCFullYear() + '-' + String(dt.getUTCMonth() + 1).padStart(2, '0');
        crmState.calMonth = nextMonth;
        crmState.calDay = nextMonth + '-01';
        renderCrmWorkspace();
        return;
      }

      const calTodayBtn = e.target.closest('[data-crm-cal-today]');
      if (calTodayBtn) {
        const t = crmIstDay(new Date().toISOString());
        crmState.calMonth = t.slice(0, 7);
        crmState.calDay = t;
        renderCrmWorkspace();
        return;
      }

      const calSchedBtn = e.target.closest('[data-crm-cal-schedule]');
      if (calSchedBtn) {
        const day = calSchedBtn.getAttribute('data-crm-cal-schedule') || crmIstDay(new Date().toISOString());
        openCrmLeadModal(null);
        if ($('crmLeadFollowup')) $('crmLeadFollowup').value = day + 'T11:00';
        return;
      }

      const srcBtn = e.target.closest('[data-crm-filter-source]');
      if (srcBtn) {
        crmState.sourceFilter = srcBtn.dataset.crmFilterSource;
        crmState.stageFilter = 'All';
        crmState.tab = 'leads';
        renderCrmWorkspace();
        return;
      }

      const stPill = e.target.closest('[data-crm-stage-pill]');
      if (stPill) { crmState.stageFilter = stPill.dataset.crmStagePill; renderCrmWorkspace(); return; }

      const viewBtn = e.target.closest('[data-crm-view]');
      if (viewBtn) { crmState.leadsView = viewBtn.dataset.crmView; renderCrmWorkspace(); return; }

      const actBtn = e.target.closest('[data-crm-action]');
      if (actBtn) {
        const act = actBtn.dataset.crmAction;
        if (act === 'new-lead') openCrmLeadModal(null);
        else if (act === 'new-campaign') openCrmCampaignModal(null);
        else if (act === 'new-automation') openCrmAutoModal();
        else if (act === 'share-enquiry') openCrmShareEnquiryModal();
        else if (act === 'export-csv') exportCrmLeadsCsv();
        else if (act === 'import-csv') $('crmCsvFileInput')?.click();
        return;
      }

      const waTplBtn = e.target.closest('[data-crm-wa-tpl]');
      if (waTplBtn && crmState.activeLeadId) {
        const label = waTplBtn.getAttribute('data-crm-wa-tpl') || 'WhatsApp template';
        saveCrmLeadUpdate(crmState.activeLeadId, {
          timelineEntry: { type: 'whatsapp', text: 'Opened solar WhatsApp template: ' + label }
        }).catch(() => {});
        return;
      }

      const convBtn = e.target.closest('[data-crm-convert]');
      if (convBtn) { e.stopPropagation(); await convertCrmLeadToProposal(convBtn.dataset.crmConvert); return; }

      const amcBtn = e.target.closest('[data-crm-amc]');
      if (amcBtn) { e.stopPropagation(); await handoffCrmLeadToAmc(amcBtn.dataset.crmAmc); return; }

      const billLeadBtn = e.target.closest('[data-crm-bill-lead]');
      if (billLeadBtn) {
        e.stopPropagation();
        const ld = crmState.leads.find((l) => l.id === billLeadBtn.getAttribute('data-crm-bill-lead'));
        closeDlg('crm360Dialog');
        showPanel('finance');
        setTimeout(() => {
          if (ld) openFinInvoiceFromLead(ld);
        }, 80);
        return;
      }

      const moveBtn = e.target.closest('[data-crm-move-id]');
      if (moveBtn) {
        e.stopPropagation();
        const mid = moveBtn.dataset.crmMoveId;
        const mStage = moveBtn.dataset.crmMoveStage;
        const curLead = crmState.leads.find((l) => l.id === mid);
        await saveCrmLeadUpdate(mid, { stage: mStage });
        if (mStage === 'Lost' && (!curLead || !curLead.lostReason)) {
          renderCrm360Modal(mid);
          setTimeout(() => $('crm360LostReasonSelect')?.focus(), 60);
          toast('Moved to Lost — select a reason for funnel analytics', 'ok');
        } else {
          toast('Moved enquiry to ' + mStage, 'ok');
        }
        return;
      }

      const editLeadBtn = e.target.closest('[data-crm-edit-lead]');
      if (editLeadBtn) {
        const ld = crmState.leads.find((l) => l.id === editLeadBtn.dataset.crmEditLead);
        closeDlg('crm360Dialog');
        if (ld) openCrmLeadModal(ld);
        return;
      }

      const delLeadBtn = e.target.closest('[data-crm-del-lead]');
      if (delLeadBtn) {
        const id = delLeadBtn.dataset.crmDelLead;
        const targetLead = crmState.leads.find((l) => l.id === id);
        const ok = await confirmDialog({
          title: 'Delete enquiry?',
          body: 'Remove "' + ((targetLead && targetLead.name) || 'this enquiry') + '" from Sales & CRM? Quotations linked to it will remain in Quotations.',
          confirm: 'Delete enquiry',
          cancel: 'Keep enquiry'
        });
        if (!ok) return;
        if (crmState.fallbackLocal) {
          crmState.leads = crmState.leads.filter((l) => l.id !== id);
          crmLocalSave();
        } else {
          await api.deleteCrmLead(id);
          crmState.leads = crmState.leads.filter((l) => l.id !== id);
        }
        closeDlg('crm360Dialog');
        renderCrmWorkspace();
        toast('Enquiry removed', 'ok');
        return;
      }

      const editCampBtn = e.target.closest('[data-crm-edit-camp]');
      if (editCampBtn) {
        const c = crmState.campaigns.find((x) => x.id === editCampBtn.dataset.crmEditCamp);
        if (c) openCrmCampaignModal(c);
        return;
      }

      const togCampBtn = e.target.closest('[data-crm-toggle-camp]');
      if (togCampBtn) {
        const c = crmState.campaigns.find((x) => x.id === togCampBtn.dataset.crmToggleCamp);
        if (c) {
          const nextSt = c.status === 'Active' ? 'Paused' : 'Active';
          if (!crmState.fallbackLocal) await api.updateCrmCampaign(c.id, { status: nextSt });
          c.status = nextSt;
          crmLocalSave();
          renderCrmWorkspace();
        }
        return;
      }

      const delCampBtn = e.target.closest('[data-crm-del-camp]');
      if (delCampBtn) {
        const cid = delCampBtn.dataset.crmDelCamp;
        const targetCamp = crmState.campaigns.find((x) => x.id === cid);
        const ok = await confirmDialog({
          title: 'Delete campaign?',
          body: 'Delete campaign "' + ((targetCamp && targetCamp.name) || 'this campaign') + '"? Existing enquiries attributed to it will stay in CRM.',
          confirm: 'Delete campaign',
          cancel: 'Cancel'
        });
        if (!ok) return;
        try {
          if (!crmState.fallbackLocal) await api.deleteCrmCampaign(cid);
          crmState.campaigns = crmState.campaigns.filter((x) => x.id !== cid);
          crmLocalSave();
          renderCrmWorkspace();
          toast('Campaign deleted', 'ok');
        } catch (err) {
          toast((err && err.message) || 'Could not delete campaign', 'err');
        }
        return;
      }

      const delAutoBtn = e.target.closest('[data-crm-del-auto]');
      if (delAutoBtn) {
        const aid = delAutoBtn.dataset.crmDelAuto;
        const targetAuto = crmState.automations.find((x) => x.id === aid);
        const ok = await confirmDialog({
          title: 'Remove automation rule?',
          body: 'Remove workflow rule "' + ((targetAuto && targetAuto.name) || 'this rule') + '"?',
          confirm: 'Remove rule',
          cancel: 'Cancel'
        });
        if (!ok) return;
        try {
          if (!crmState.fallbackLocal) await api.deleteCrmAutomation(aid);
          crmState.automations = crmState.automations.filter((x) => x.id !== aid);
          crmLocalSave();
          renderCrmWorkspace();
          toast('Automation rule removed', 'ok');
        } catch (err) {
          toast((err && err.message) || 'Could not delete automation rule', 'err');
        }
        return;
      }

      const copyUtm = e.target.closest('[data-crm-copy-utm]');
      if (copyUtm) {
        const txt = $('crmUtmPreview')?.textContent || '';
        navigator.clipboard?.writeText(txt).catch(() => {});
        toast('Tracked UTM link copied to clipboard', 'ok');
        return;
      }

      const copyWh = e.target.closest('[data-crm-copy-webhook]');
      if (copyWh) {
        const url = window.location.origin + '/api/crm/intake?key=' + encodeURIComponent(crmState.intakeKey || '');
        navigator.clipboard?.writeText(url).catch(() => {});
        toast('Webhook intake URL copied', 'ok');
        return;
      }

      const testIntakeBtn = e.target.closest('[data-crm-test-intake]');
      if (testIntakeBtn) {
        if (!crmState.intakeKey) {
          toast('Only admins or owners can trigger webhook verification.', 'err');
          return;
        }
        try {
          const whUrl = window.location.origin + '/api/crm/intake?key=' + encodeURIComponent(crmState.intakeKey);
          const res = await fetch(whUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: 'KTM Webhook Verification',
              company: 'Connectivity Check',
              phone: '+91 90000 12345',
              city: 'Pune',
              source: 'Website',
              category: 'Residential',
              capacityKw: 5,
              monthlyBill: 5200,
              message: 'Automated webhook verification ping from Channels tab',
              externalId: 'verify_' + Date.now()
            })
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
          await refreshCrmPanel(true);
          toast(data.duplicate ? 'Webhook verified (merged into existing verification enquiry)!' : 'Webhook verified — enquiry captured!', 'ok');
        } catch (err) {
          toast((err && err.message) || 'Webhook verification failed', 'err');
        }
        return;
      }

      const rotKey = e.target.closest('[data-crm-rotate-key]');
      if (rotKey) {
        const ok = await confirmDialog({
          title: 'Rotate webhook key?',
          body: 'External forms or scripts using the current intake key will need the new URL.',
          confirm: 'Rotate key',
          cancel: 'Cancel'
        });
        if (!ok) return;
        if (!crmState.fallbackLocal) {
          const r = await api.saveCrmTargets({ rotateIntakeKey: true });
          if (r && r.intakeKey) crmState.intakeKey = r.intakeKey;
        } else {
          crmState.intakeKey = 'ktm_local_' + Date.now().toString(36);
          crmLocalSave();
        }
        renderCrmWorkspace();
        toast('Webhook key rotated', 'ok');
        return;
      }

      const cfgBtn = e.target.closest('[data-crm-config-provider]');
      if (cfgBtn) {
        const prov = cfgBtn.getAttribute('data-crm-config-provider');
        if (window.StudioConnections?.openProvider) {
          await window.StudioConnections.openProvider(prov);
        } else {
          openCrmChannelModal(prov);
        }
        return;
      }

      const syncImBtn = e.target.closest('[data-crm-sync-im]');
      if (syncImBtn) {
        try {
          toast('Connecting to IndiaMART Pull API v2...', 'ok');
          const r = await api.crmSyncIndiaMart();
          if (r && r.channelConfigs) crmState.channelConfigs = r.channelConfigs;
          await refreshCrmPanel(true);
          toast('IndiaMART sync complete: ' + (r.synced || 0) + ' new, ' + (r.skippedDuplicates || 0) + ' duplicates skipped', 'ok');
        } catch (err) {
          toast((err && err.message) || 'IndiaMART sync failed', 'err');
        }
        return;
      }

      const sendWabaBtn = e.target.closest('[data-crm-send-waba]');
      if (sendWabaBtn) {
        const lid = sendWabaBtn.getAttribute('data-crm-send-waba');
        const msg = String($('crm360NoteText')?.value || '').trim();
        if (!msg) {
          toast('Type your WhatsApp message in the box first', 'err');
          $('crm360NoteText')?.focus();
          return;
        }
        try {
          await api.crmSendWhatsApp({ leadId: lid, message: msg });
          if ($('crm360NoteText')) $('crm360NoteText').value = '';
          await refreshCrmPanel(true);
          toast('Sent via WhatsApp Business Cloud API!', 'ok');
        } catch (err) {
          toast((err && err.message) || 'WhatsApp Cloud API send failed', 'err');
        }
        return;
      }

      if (stopWrap) return;
      const open360 = e.target.closest('[data-crm-open-360]');
      if (open360) {
        renderCrm360Modal(open360.getAttribute('data-crm-open-360'));
      }
    };

    $('crmOsRoot')?.addEventListener('click', handleCrmClick);
    $('crm360Dialog')?.addEventListener('click', handleCrmClick);

    /* A board card opens its customer on a click anywhere on it; from the
       keyboard the customer's name does the same on Enter or Space. */
    $('crmOsRoot')?.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const name = e.target && e.target.closest ? e.target.closest('.crm-lead-name[tabindex]') : null;
      const card = name ? name.closest('[data-crm-open-360]') : null;
      if (!card) return;
      e.preventDefault();
      renderCrm360Modal(card.getAttribute('data-crm-open-360'));
    });

    /* HTML5 Kanban Drag-and-Drop across Pipeline Columns */
    $('crmOsRoot')?.addEventListener('dragstart', (e) => {
      const card = e.target.closest('[data-crm-drag-id]');
      if (!card) return;
      const lid = card.getAttribute('data-crm-drag-id');
      crmState.dragLeadId = lid;
      card.classList.add('is-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', lid); } catch (_) {}
      }
    });
    $('crmOsRoot')?.addEventListener('dragend', (e) => {
      const card = e.target.closest('[data-crm-drag-id]');
      if (card) card.classList.remove('is-dragging');
      document.querySelectorAll('.crm-kanban-col.is-drag-over').forEach((c) => c.classList.remove('is-drag-over'));
    });
    $('crmOsRoot')?.addEventListener('dragover', (e) => {
      const col = e.target.closest('[data-crm-stage-col]');
      if (!col) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      col.classList.add('is-drag-over');
    });
    $('crmOsRoot')?.addEventListener('dragleave', (e) => {
      const col = e.target.closest('[data-crm-stage-col]');
      if (col && (!e.relatedTarget || !col.contains(e.relatedTarget))) {
        col.classList.remove('is-drag-over');
      }
    });
    $('crmOsRoot')?.addEventListener('drop', async (e) => {
      const col = e.target.closest('[data-crm-stage-col]');
      if (!col) return;
      e.preventDefault();
      col.classList.remove('is-drag-over');
      const lid = (e.dataTransfer && e.dataTransfer.getData('text/plain')) || crmState.dragLeadId;
      crmState.dragLeadId = '';
      const nextStage = col.getAttribute('data-crm-stage-col');
      if (!lid || !nextStage) return;
      const lead = crmState.leads.find((l) => l.id === lid);
      if (!lead || lead.stage === nextStage) return;
      const patch = { stage: nextStage };
      await saveCrmLeadUpdate(lid, patch);
      if (nextStage === 'Lost' && !lead.lostReason) {
        renderCrm360Modal(lid);
        setTimeout(() => $('crm360LostReasonSelect')?.focus(), 60);
        toast('Moved ' + (lead.name || 'enquiry') + ' → Lost — select a reason', 'ok');
      } else {
        toast('Moved ' + (lead.name || 'enquiry') + ' → ' + nextStage, 'ok');
      }
    });

    /* Filter inputs & toggles inside #crmOsRoot */
    $('crmOsRoot')?.addEventListener('input', (e) => {
      if (e.target.id === 'crmSearchInput') {
        crmState.search = e.target.value;
        const pos = e.target.selectionStart;
        renderCrmWorkspace();
        const el = $('crmSearchInput');
        if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch (_) {} }
      } else if (['crmUtmUrl', 'crmUtmSource', 'crmUtmMedium', 'crmUtmCamp'].includes(e.target.id)) {
        crmState.utmUrl = $('crmUtmUrl')?.value || (window.location.origin + '/enquiry');
        crmState.utmSource = $('crmUtmSource')?.value || 'instagram';
        crmState.utmMedium = $('crmUtmMedium')?.value || 'paid_social';
        crmState.utmCampaign = $('crmUtmCamp')?.value || 'solar_rooftop';
        const built = crmState.utmUrl.replace(/\/+$/, '') +
          '?utm_source=' + encodeURIComponent(crmState.utmSource) +
          '&utm_medium=' + encodeURIComponent(crmState.utmMedium) +
          '&utm_campaign=' + encodeURIComponent(crmState.utmCampaign);
        crmState.utmResult = built;
        const prev = $('crmUtmPreview');
        if (prev) prev.textContent = built;
      }
    });

    document.addEventListener('qs:connections-updated', (ev) => {
      const detail = (ev && ev.detail) || {};
      if (detail.channelConfigs) crmState.channelConfigs = detail.channelConfigs;
      if (detail.intakeKey) crmState.intakeKey = detail.intakeKey;
      if ($('panel-sales')?.classList.contains('on')) renderCrmWorkspace();
    });

    $('crmOsRoot')?.addEventListener('change', async (e) => {
      if (e.target.id === 'crmFilterSource') { crmState.sourceFilter = e.target.value; renderCrmWorkspace(); }
      else if (e.target.id === 'crmFilterCategory') { crmState.categoryFilter = e.target.value; renderCrmWorkspace(); }
      else if (e.target.id === 'crmFilterOwner') { crmState.ownerFilter = e.target.value; renderCrmWorkspace(); }
      else if (e.target.dataset && e.target.dataset.crmToggleAuto) {
        const aid = e.target.dataset.crmToggleAuto;
        const enabled = !!e.target.checked;
        if (!crmState.fallbackLocal) await api.updateCrmAutomation(aid, { enabled });
        const hit = crmState.automations.find((a) => a.id === aid);
        if (hit) hit.enabled = enabled;
        crmLocalSave();
        renderCrmWorkspace();
        toast('Automation ' + (enabled ? 'enabled' : 'paused'), 'ok');
      }
    });

    /* Targets form & 360 note form */
    $('crmOsRoot')?.addEventListener('submit', async (e) => {
      if (e.target.id === 'crmTargetsForm') {
        e.preventDefault();
        const payload = {
          monthlyRevenueTarget: Number($('crmTargetRev')?.value) || 0,
          monthlyKwTarget: Number($('crmTargetKw')?.value) || 0,
          monthlyDealsTarget: Number($('crmTargetDeals')?.value) || 0
        };
        if (!crmState.fallbackLocal) await api.saveCrmTargets(payload);
        crmState.targets = Object.assign({}, crmState.targets, payload);
        crmLocalSave();
        renderCrmWorkspace();
        toast('Monthly sales targets saved', 'ok');
      }
    });

    $('crm360Dialog')?.addEventListener('change', async (e) => {
      if (e.target && e.target.id === 'crm360LostReasonSelect') {
        const lid = e.target.getAttribute('data-crm-lost-lead') || crmState.activeLeadId;
        const reason = e.target.value || '';
        if (lid && reason) {
          await saveCrmLeadUpdate(lid, {
            lostReason: reason,
            timelineEntry: { type: 'lost', text: 'Recorded lost reason: ' + reason }
          });
          toast('Lost reason saved for funnel analytics', 'ok');
        }
      }
    });

    $('crm360Dialog')?.addEventListener('submit', async (e) => {
      if (e.target.id === 'crm360NoteForm') {
        e.preventDefault();
        const txt = String($('crm360NoteText')?.value || '').trim();
        const tp = $('crm360NoteType')?.value || 'note';
        if (!txt || !crmState.activeLeadId) return;
        await saveCrmLeadUpdate(crmState.activeLeadId, { timelineEntry: { type: tp, text: txt } });
        toast('Activity logged on customer timeline', 'ok');
      } else if (e.target.id === 'crm360SurveyForm') {
        e.preventDefault();
        if (!crmState.activeLeadId) return;
        const survey = {
          roofType: $('svRoofType')?.value || 'RCC Flat',
          discom: $('svDiscom')?.value || 'MSEDCL · Three Phase',
          shadowFreeSqft: $('svArea')?.value || '',
          sanctionedKw: $('svSanctioned')?.value || '',
          subsidyMode: $('svSubsidyMode')?.value || '',
          consumerNo: $('svConsumerNo')?.value || '',
          techNotes: $('svTechNotes')?.value || ''
        };
        await saveCrmLeadUpdate(crmState.activeLeadId, {
          survey,
          timelineEntry: { type: 'survey', text: 'Saved rooftop survey specs (' + survey.roofType + ', ' + survey.discom + (survey.shadowFreeSqft ? ', ' + survey.shadowFreeSqft + ' sq.ft' : '') + ')' }
        });
        toast('Rooftop site survey specs saved!', 'ok');
      }
    });

    /* Lead Form submit */
    $('crmLeadForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const editId = $('crmLeadId').value;
      const ownerSel = $('crmLeadOwner');
      const assignedTo = ownerSel ? ownerSel.value : '';
      const assignedName = ownerSel && ownerSel.selectedOptions[0] ? ownerSel.selectedOptions[0].textContent : '';
      const payload = {
        name: $('crmLeadName').value.trim(),
        company: $('crmLeadCompany').value.trim(),
        phone: $('crmLeadPhone').value.trim(),
        whatsapp: $('crmLeadWhatsapp').value.trim(),
        email: $('crmLeadEmail').value.trim(),
        city: $('crmLeadCity').value.trim(),
        address: $('crmLeadAddress').value.trim(),
        source: $('crmLeadSource').value,
        campaignId: $('crmLeadCampaign').value,
        category: $('crmLeadCategory').value,
        priority: $('crmLeadPriority').value,
        capacityKw: Number($('crmLeadKw').value) || 0,
        monthlyBill: Number($('crmLeadBill').value) || 0,
        estimatedValue: Number($('crmLeadValue').value) || 0,
        stage: $('crmLeadStage').value,
        lostReason: $('crmLeadStage').value === 'Lost' ? ($('crmLeadLostReason')?.value || '') : '',
        assignedTo,
        assignedName,
        nextFollowupAt: $('crmLeadFollowup').value ? new Date($('crmLeadFollowup').value).toISOString() : '',
        nextAction: $('crmLeadNote').value.trim(),
        note: $('crmLeadNote').value.trim()
      };
      /* A new lead whose number is already on a lead is not saved until the
         user has chosen: open the lead that exists, or add a second one. */
      const numbersKey = crmLeadNumbersKey();
      const separateOk = !editId && !!numbersKey && crmLeadDup.allowedFor === numbersKey;
      if (!editId && !separateOk && crmCheckLeadNumbers(true)) return;
      try {
        if (editId) {
          await saveCrmLeadUpdate(editId, payload);
          toast('Enquiry updated', 'ok');
        } else if (crmState.fallbackLocal) {
          const now = new Date().toISOString();
          crmState.leads.unshift(Object.assign({
            id: 'ld_' + Date.now(),
            leadCode: 'LD-' + String(crmState.leads.length + 1).padStart(3, '0'),
            estimatedValue: payload.estimatedValue || crmEstimateValue(payload.capacityKw, payload.monthlyBill),
            timeline: [{ id: 'tl_1', type: 'created', text: 'Enquiry created via ' + payload.source, byName: (user && user.name) || 'Team', createdAt: now }],
            createdAt: now,
            updatedAt: now
          }, payload));
          crmLocalSave();
          renderCrmWorkspace();
          toast('New enquiry added to CRM', 'ok');
        } else {
          await api.createCrmLead(separateOk ? Object.assign({ allowDuplicate: true }, payload) : payload);
          await refreshCrmPanel(true);
          toast('New enquiry saved', 'ok');
        }
        crmLeadDup.allowedFor = '';
        closeDlg('crmLeadDialog');
      } catch (err) {
        /* The server checks every lead, also those of other team members. */
        if (!editId && err && err.status === 409 && err.data && err.data.code === 'duplicate_lead') {
          crmRenderLeadDupAlert(err.data.duplicate || {}, true);
          return;
        }
        toast((err && err.message) || 'Failed to save enquiry', 'err');
      }
    });

    /* Campaign Form submit */
    $('crmCampForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const editId = $('crmCampId').value;
      const payload = {
        name: $('crmCampName').value.trim(),
        channel: $('crmCampChannel').value,
        status: $('crmCampStatus').value,
        budget: Number($('crmCampBudget').value) || 0,
        spend: Number($('crmCampSpend').value) || 0,
        impressions: Number($('crmCampImpressions').value) || 0,
        clicks: Number($('crmCampClicks').value) || 0,
        startDate: $('crmCampStart').value,
        endDate: $('crmCampEnd').value,
        utmSource: $('crmCampUtmSource').value.trim(),
        utmCampaign: $('crmCampUtmName').value.trim(),
        notes: $('crmCampNotes').value.trim()
      };
      try {
        if (editId) {
          if (!crmState.fallbackLocal) {
            const r = await api.updateCrmCampaign(editId, payload);
            const idx = crmState.campaigns.findIndex((c) => c.id === editId);
            if (idx >= 0 && r && r.campaign) crmState.campaigns[idx] = r.campaign;
          } else {
            const idx = crmState.campaigns.findIndex((c) => c.id === editId);
            if (idx >= 0) crmState.campaigns[idx] = Object.assign({}, crmState.campaigns[idx], payload);
          }
          toast('Campaign updated', 'ok');
        } else if (!crmState.fallbackLocal) {
          const r = await api.createCrmCampaign(payload);
          if (r && r.campaign) crmState.campaigns.unshift(r.campaign);
          toast('Campaign launched!', 'ok');
        } else {
          crmState.campaigns.unshift(Object.assign({ id: 'cmp_' + Date.now(), createdAt: new Date().toISOString() }, payload));
          toast('Campaign launched!', 'ok');
        }
        crmLocalSave();
        closeDlg('crmCampaignDialog');
        renderCrmWorkspace();
      } catch (err) {
        toast((err && err.message) || 'Failed to save campaign', 'err');
      }
    });

    /* Automation Form submit */
    $('crmAutoForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const ownSel = $('crmAutoOwner');
      const payload = {
        name: $('crmAutoName').value.trim(),
        triggerEvent: $('crmAutoTrigger').value,
        conditionSource: $('crmAutoSource').value,
        conditionCategory: $('crmAutoCategory').value,
        minBill: Number($('crmAutoMinBill').value) || 0,
        actionType: $('crmAutoActionType').value,
        actionValue: $('crmAutoValue').value.trim(),
        actionOwnerId: ownSel ? ownSel.value : '',
        actionOwnerName: ownSel && ownSel.selectedOptions[0] && ownSel.value ? ownSel.selectedOptions[0].textContent : '',
        enabled: true
      };
      try {
        if (!crmState.fallbackLocal) {
          const r = await api.createCrmAutomation(payload);
          if (r && r.automation) crmState.automations.push(r.automation);
        } else {
          crmState.automations.push(Object.assign({ id: 'cauto_' + Date.now(), runsCount: 0 }, payload));
        }
        crmLocalSave();
        closeDlg('crmAutoDialog');
        renderCrmWorkspace();
        toast('Workflow automation created', 'ok');
      } catch (err) {
        toast((err && err.message) || 'Failed to save automation', 'err');
      }
    });

    /* Channel API Config Form submit */
    $('crmChannelForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const provider = $('crmChannelProvider')?.value || '';
      if (!provider) return;
      const payload = {
        provider,
        enabled: !!$('crmConnEnabled')?.checked
      };
      if (provider === 'indiamart') {
        payload.crmKey = $('crmConnImKey')?.value.trim() || '';
      } else if (provider === 'meta') {
        payload.verifyToken = $('crmConnMetaVerify')?.value.trim() || '';
        payload.pageId = $('crmConnMetaPageId')?.value.trim() || '';
        payload.pageAccessToken = $('crmConnMetaToken')?.value.trim() || '';
      } else if (provider === 'googleAds') {
        payload.webhookKey = $('crmConnGoogleKey')?.value.trim() || '';
      } else if (provider === 'whatsapp') {
        payload.verifyToken = $('crmConnWaVerify')?.value.trim() || '';
        payload.phoneNumberId = $('crmConnWaPhoneId')?.value.trim() || '';
        payload.businessPhone = $('crmConnWaPhone')?.value.trim() || '';
        payload.accessToken = $('crmConnWaToken')?.value.trim() || '';
      } else if (provider === 'website') {
        payload.allowedOrigins = $('crmConnWebOrigins')?.value.trim() || '*';
      }
      try {
        if (!crmState.fallbackLocal) {
          const r = await api.crmSaveConnection(payload);
          if (r && r.channelConfigs) crmState.channelConfigs = r.channelConfigs;
        }
        closeDlg('crmChannelDialog');
        renderCrmWorkspace();
        toast('Saved ' + provider + ' API credentials', 'ok');
      } catch (err) {
        toast((err && err.message) || 'Could not save API configuration', 'err');
      }
    });

    /* CSV Import (RFC-4180 quoted field parser + full Export round-trip) */
    $('crmCsvFileInput')?.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const rawText = (await file.text()).replace(/^\uFEFF/, '');
        const lines = rawText.split(/\r?\n/).filter((ln) => ln.trim());
        if (lines.length < 2) { toast('CSV needs a header row and at least 1 enquiry row', 'err'); return; }
        const parseCsvLine = (ln) => {
          const out = [];
          let cur = '';
          let inQuotes = false;
          for (let i = 0; i < ln.length; i++) {
            const ch = ln[i];
            if (inQuotes) {
              if (ch === '"' && ln[i + 1] === '"') { cur += '"'; i++; }
              else if (ch === '"') { inQuotes = false; }
              else { cur += ch; }
            } else if (ch === '"') {
              inQuotes = true;
            } else if (ch === ',') {
              out.push(cur.trim());
              cur = '';
            } else {
              cur += ch;
            }
          }
          out.push(cur.trim());
          return out;
        };
        const hdr = parseCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
        const idxOf = (names) => hdr.findIndex((h) => names.some((n) => h === n || h.includes(n)));
        const iName = idxOf(['name', 'customername', 'leadname', 'customer', 'fullname']);
        const iComp = idxOf(['company', 'society', 'organization', 'org']);
        const iPhone = idxOf(['phone', 'mobile', 'whatsapp', 'phonenumber', 'contactnumber']);
        const iEmail = idxOf(['email', 'mail']);
        const iCity = idxOf(['city', 'location', 'area']);
        const iSrc = idxOf(['source', 'channel']);
        const iCat = idxOf(['category', 'segment', 'type']);
        const iKw = idxOf(['capacitykw', 'kwp', 'kw', 'capacity']);
        const iBill = idxOf(['monthlybill', 'bill']);
        const iVal = idxOf(['estimatedvalue', 'dealvalue', 'value']);
        const iStage = idxOf(['stage', 'status']);
        const iPrio = idxOf(['priority']);
        const batch = [];
        for (let r = 1; r < lines.length; r++) {
          const cols = parseCsvLine(lines[r]);
          const nm = iName >= 0 ? (cols[iName] || '') : (cols[0] || '');
          const ph = iPhone >= 0 ? (cols[iPhone] || '') : (iName !== 1 ? (cols[1] || '') : '');
          if (!nm && !ph) continue;
          const rawStage = iStage >= 0 ? (cols[iStage] || '') : '';
          const rawPrio = iPrio >= 0 ? (cols[iPrio] || '') : '';
          batch.push({
            name: nm || 'Imported Enquiry',
            company: iComp >= 0 ? (cols[iComp] || '') : '',
            phone: ph,
            email: iEmail >= 0 ? (cols[iEmail] || '') : '',
            city: iCity >= 0 ? (cols[iCity] || '') : '',
            source: (iSrc >= 0 && cols[iSrc]) ? crmCanonicalSource(cols[iSrc]) : 'CSV Import',
            category: (iCat >= 0 && cols[iCat]) ? cols[iCat] : 'Residential',
            capacityKw: iKw >= 0 ? (parseFloat(String(cols[iKw] || '').replace(/[^0-9.]/g, '')) || 0) : 0,
            monthlyBill: iBill >= 0 ? (parseFloat(String(cols[iBill] || '').replace(/[^0-9.]/g, '')) || 0) : 0,
            estimatedValue: iVal >= 0 ? (parseFloat(String(cols[iVal] || '').replace(/[^0-9.]/g, '')) || 0) : 0,
            stage: CRM_STAGE_LIST.includes(rawStage) ? rawStage : 'New',
            priority: ['Hot', 'Warm', 'Cold'].includes(rawPrio) ? rawPrio : ''
          });
        }
        if (!batch.length) { toast('No valid enquiry rows found in CSV', 'err'); return; }
        if (!crmState.fallbackLocal) {
          const res = await api.importCrmLeads({ leads: batch });
          await refreshCrmPanel(true);
          const skipped = Number(res && res.skippedDuplicates) || 0;
          toast('Imported ' + ((res && res.imported) || 0) + ' enquiries' + (skipped ? (' (' + skipped + ' duplicate mobiles skipped)') : '') + '!', 'ok');
        } else {
          batch.forEach((b, idx) => {
            crmState.leads.unshift(Object.assign({ id: 'ld_' + Date.now() + '_' + idx, leadCode: 'LD-' + String(crmState.leads.length + 1).padStart(3, '0'), stage: b.stage || 'New', priority: b.priority || 'Warm', timeline: [], createdAt: new Date().toISOString() }, b));
          });
          crmLocalSave();
          renderCrmWorkspace();
          toast('Imported ' + batch.length + ' enquiries!', 'ok');
        }
      } catch (err) {
        toast((err && err.message) || 'CSV import failed', 'err');
      }
    });
  }

  /* ==========================================================================
     FINANCE, GST BILLING, PAYMENT MILESTONES & BRANDED KTM REPORTS OS
     Indian Solar EPC GST Engine (70:30 8.9% / 5% / 18%) · 100% Real D1 + Local
     ========================================================================== */
  const FIN_LOCAL_KEY = 'qs.fin.v1.fallback';
  function openDlg(id) {
    const d = $(id);
    if (!d) return;
    if (typeof d.showModal === 'function') {
      if (!d.open) {
        try { d.showModal(); } catch (_) { d.setAttribute('open', ''); }
      }
    } else {
      d.setAttribute('open', '');
    }
  }
  function closeDlg(id) {
    const d = $(id);
    if (!d) return;
    if (typeof d.close === 'function') {
      if (d.open) d.close();
      d.removeAttribute('open');
    } else {
      d.removeAttribute('open');
    }
  }
  const FIN_DEFAULT_SELLER = {
    companyName: 'KTM Energy Experts',
    tagline: 'Solar Rooftop EPC · O&M · Clean Energy Solutions',
    gstin: '27AAFCK0000A1Z5',
    pan: 'AAFCK0000A',
    stateCode: '27 - Maharashtra',
    address: 'Pune, Maharashtra, India',
    phone: '+91 98220 00000',
    email: 'accounts@ktmenergyexperts.co.in',
    bankName: 'HDFC Bank',
    accountName: 'KTM Energy Experts',
    accountNo: '',
    ifsc: '',
    branch: 'Pune',
    upiId: '',
    invoicePrefix: 'KTM/26-27/',
    receiptPrefix: 'RCPT/26-27/',
    terms: '1. Goods once sold will not be taken back.\n2. Subject to Pune, Maharashtra jurisdiction.\n3. Solar PV modules & inverter warranty strictly as per OEM terms.\n4. Payment due as per agreed EPC milestone schedule.'
  };

  const finState = {
    loaded: false,
    loading: false,
    fallbackLocal: false,
    tab: 'overview',
    fyPeriod: 'all',
    daybookFilter: 'ALL',
    search: '',
    statusFilter: 'ALL',
    invoices: [],
    payments: [],
    expenses: [],
    profile: Object.assign({}, FIN_DEFAULT_SELLER),
    draftLines: [],
    eventsBound: false
  };

  const FIN_ICO = {
    rupee: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h12"/><path d="M6 8h12"/><path d="m6 13 8.5 8"/><path d="M6 13h3"/><path d="M9 13c6.667 0 6.667-10 0-10"/></svg>',
    doc: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="16" y2="17"/></svg>',
    check: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
    clock: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
    shield: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
    print: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>',
    plus: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>'
  };

  function fmtInrFull(val) {
    const n = Number(val) || 0;
    try {
      return '₹' + Math.round(n).toLocaleString('en-IN');
    } catch (_) {
      return '₹' + Math.round(n);
    }
  }

  function fmtInrExact(val) {
    const n = Number(val) || 0;
    try {
      return '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    } catch (_) {
      return '₹' + n.toFixed(2);
    }
  }

  function finNumberToIndianWords(amount) {
    const rounded = Math.round(Math.abs(Number(amount) || 0));
    if (rounded === 0) return 'Rupees Zero Only';
    const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
      'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
    const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
    function twoDigits(n) {
      if (n < 20) return ones[n];
      return tens[Math.floor(n / 10)] + (n % 10 ? ' ' + ones[n % 10] : '');
    }
    function threeDigits(n) {
      let str = '';
      if (n >= 100) {
        str += ones[Math.floor(n / 100)] + ' Hundred';
        n = n % 100;
        if (n) str += ' ';
      }
      if (n > 0) str += twoDigits(n);
      return str;
    }
    let n = rounded;
    const parts = [];
    const crore = Math.floor(n / 10000000);
    n %= 10000000;
    const lakh = Math.floor(n / 100000);
    n %= 100000;
    const thousand = Math.floor(n / 1000);
    n %= 1000;
    const rest = n;
    if (crore > 0) parts.push(threeDigits(crore) + ' Crore');
    if (lakh > 0) parts.push(twoDigits(lakh) + ' Lakh');
    if (thousand > 0) parts.push(twoDigits(thousand) + ' Thousand');
    if (rest > 0) parts.push(threeDigits(rest));
    return 'Rupees ' + parts.join(' ') + ' Only';
  }

  function finCacheKey() {
    return 'qs.fin.workspace.v2.' + ((user && user.id) || 'anon');
  }

  function finLocalLoad() {
    try {
      const raw = localStorage.getItem(finCacheKey()) || localStorage.getItem(FIN_LOCAL_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.invoices)) finState.invoices = parsed.invoices;
      if (Array.isArray(parsed.payments)) finState.payments = parsed.payments;
      if (Array.isArray(parsed.expenses)) finState.expenses = parsed.expenses;
      if (parsed.profile && typeof parsed.profile === 'object') {
        finState.profile = Object.assign({}, FIN_DEFAULT_SELLER, parsed.profile);
      }
    } catch (_) {}
  }

  function finLocalSave() {
    try {
      localStorage.setItem(finCacheKey(), JSON.stringify({
        invoices: finState.invoices,
        payments: finState.payments,
        expenses: finState.expenses,
        profile: finState.profile
      }));
    } catch (_) {}
  }

  function updateFinanceNavBadge() {
    const badge = $('financeNavBadge');
    if (!badge) return;
    const openCount = finState.invoices.filter((inv) => (
      inv.docType !== 'Proforma Invoice' &&
      inv.status !== 'Paid' &&
      inv.status !== 'Cancelled' &&
      (Number(inv.balanceDue) || 0) > 0.5
    )).length;
    const totalCount = finState.invoices.length;
    const displayNum = openCount > 0 ? openCount : totalCount;
    badge.hidden = displayNum <= 0;
    badge.textContent = String(displayNum);
  }

  function finNormalizeInvoice(r) {
    if (!r) return r;
    const items = (Array.isArray(r.items) ? r.items : []).map((it) => Object.assign({}, it, {
      hsn: it.hsn || it.hsnSac || '85414300',
      hsnSac: it.hsnSac || it.hsn || '85414300',
      taxable: Number(it.taxable != null ? it.taxable : it.taxableValue) || 0,
      taxableValue: Number(it.taxableValue != null ? it.taxableValue : it.taxable) || 0
    }));
    const milestones = (Array.isArray(r.milestones) ? r.milestones : []).map((ms) => Object.assign({}, ms, {
      label: ms.label || ms.stage || 'Milestone',
      pct: ms.pct != null ? ms.pct : ms.percent
    }));
    return Object.assign({}, r, {
      invoiceNumber: r.invoiceNumber || r.invoiceNo || '',
      invoiceNo: r.invoiceNo || r.invoiceNumber || '',
      customerCompany: r.customerCompany || r.company || '',
      customerPhone: r.customerPhone || r.phone || '',
      customerEmail: r.customerEmail || r.email || '',
      customerAddress: r.customerAddress || r.billingAddress || '',
      gstScheme: r.gstScheme || r.gstPreset || 'solar_composite_8_9',
      supplyType: String(r.supplyType || 'intra').toLowerCase() === 'inter' ? 'inter' : 'intra',
      gstTotal: Number(r.gstTotal != null ? r.gstTotal : r.taxTotal) || 0,
      items,
      milestones
    });
  }

  function finNormalizePayment(p) {
    if (!p) return p;
    return Object.assign({}, p, {
      receiptNumber: p.receiptNumber || p.receiptNo || '',
      invoiceNumber: p.invoiceNumber || p.invoiceNo || '',
      paymentMode: p.paymentMode || p.mode || 'UPI',
      referenceNo: p.referenceNo || p.referenceUtr || ''
    });
  }

  function finNormalizeExpense(ex) {
    if (!ex) return ex;
    return Object.assign({}, ex, {
      billDate: ex.billDate || ex.expenseDate || '',
      billNumber: ex.billNumber || ex.billNo || '',
      gstAmount: Number(ex.gstAmount != null ? ex.gstAmount : ex.itcGstAmount) || 0
    });
  }

  let finLoadPromise = null;
  async function refreshFinancePanel(silent = false) {
    const curUid = (user && user.id) || '';
    if (finState._uid !== curUid) {
      finState._uid = curUid;
      finState.loaded = false;
      finState._loadedAt = 0;
      finState.invoices = [];
      finState.payments = [];
      finState.expenses = [];
      finState.profile = Object.assign({}, FIN_DEFAULT_SELLER);
      if (curUid) {
        try {
          const raw = localStorage.getItem('qs.fin.workspace.v2.' + curUid);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed.invoices)) finState.invoices = parsed.invoices;
            if (Array.isArray(parsed.payments)) finState.payments = parsed.payments;
            if (Array.isArray(parsed.expenses)) finState.expenses = parsed.expenses;
            if (parsed.profile && typeof parsed.profile === 'object') {
              finState.profile = Object.assign({}, FIN_DEFAULT_SELLER, parsed.profile);
            }
          }
        } catch (_) {}
      }
    }
    bindFinanceGlobalEvents();
    if (!silent && $('finOsRoot') && !$('finOsRoot').firstElementChild) {
      renderFinanceWorkspace();
    }
    if (!silent && finState.loaded && (Date.now() - (finState._loadedAt || 0) < 15000)) {
      if ($('finOsRoot')) renderFinanceWorkspace();
      return;
    }
    if (finLoadPromise) return finLoadPromise;
    finState.loading = true;
    finLoadPromise = (async () => {
      try {
        const data = await api.financeBootstrap();
        finState.fallbackLocal = false;
        finState.invoices = (Array.isArray(data && data.invoices) ? data.invoices : []).map(finNormalizeInvoice);
        finState.payments = (Array.isArray(data && data.payments) ? data.payments : []).map(finNormalizePayment);
        finState.expenses = (Array.isArray(data && data.expenses) ? data.expenses : []).map(finNormalizeExpense);
        finState.profile = Object.assign({}, FIN_DEFAULT_SELLER, (data && data.profile) || {});
        finState.loaded = true;
        finState._loadedAt = Date.now();
        finLocalSave();
      } catch (err) {
        finState.fallbackLocal = true;
        finLocalLoad();
        finState.loaded = true;
        if (!silent) toast('Using local Finance store (' + ((err && err.message) || 'offline') + ')', 'err');
      } finally {
        finState.loading = false;
        finLoadPromise = null;
        updateFinanceNavBadge();
        if ($('finOsRoot') && ($('panel-finance')?.classList.contains('on') || !$('finOsRoot').firstElementChild)) {
          renderFinanceWorkspace();
        }
        bindFinanceGlobalEvents();
      }
    })();
    return finLoadPromise;
  }

  function finSellerStatePrefix() {
    const st = String((finState.profile && finState.profile.stateCode) || '27').trim();
    const m = st.match(/^(\d{2})/);
    return m ? m[1] : '27';
  }

  function finSupplyTypeForState(placeOfSupply) {
    const pos = String(placeOfSupply || '27 - Maharashtra').trim();
    const m = pos.match(/^(\d{2})/);
    const buyerCode = m ? m[1] : '27';
    return buyerCode === finSellerStatePrefix() ? 'intra' : 'inter';
  }

  function finComputeDraftMath(rawLines, placeOfSupply) {
    const supplyType = finSupplyTypeForState(placeOfSupply);
    const items = (Array.isArray(rawLines) ? rawLines : []).map((it, idx) => {
      const qty = Math.max(0.01, Number(it.qty) || 1);
      const rate = Math.max(0, Number(it.rate) || 0);
      const gstRate = Math.max(0, Math.min(28, Number(it.gstRate != null ? it.gstRate : 18)));
      const taxable = Math.round(qty * rate * 100) / 100;
      const gstAmt = Math.round(taxable * (gstRate / 100) * 100) / 100;
      const halfGst = Math.round((gstAmt / 2) * 100) / 100;
      const cgst = supplyType === 'inter' ? 0 : halfGst;
      const sgst = supplyType === 'inter' ? 0 : Math.round((gstAmt - halfGst) * 100) / 100;
      const igst = supplyType === 'inter' ? gstAmt : 0;
      return {
        idx: idx + 1,
        description: String(it.description || 'Solar Rooftop System Supply & EPC').trim(),
        hsn: String(it.hsn || '85414300').trim(),
        qty,
        unit: String(it.unit || 'Set').trim(),
        rate,
        gstRate,
        taxable,
        cgst,
        sgst,
        igst,
        total: Math.round((taxable + gstAmt) * 100) / 100
      };
    });
    const subtotal = Math.round(items.reduce((s, i) => s + i.taxable, 0) * 100) / 100;
    const cgstTotal = Math.round(items.reduce((s, i) => s + i.cgst, 0) * 100) / 100;
    const sgstTotal = Math.round(items.reduce((s, i) => s + i.sgst, 0) * 100) / 100;
    const igstTotal = Math.round(items.reduce((s, i) => s + i.igst, 0) * 100) / 100;
    const gstTotal = Math.round((cgstTotal + sgstTotal + igstTotal) * 100) / 100;
    const exactGrand = subtotal + gstTotal;
    const grandTotal = Math.round(exactGrand);
    const roundOff = Math.round((grandTotal - exactGrand) * 100) / 100;
    return { supplyType, items, subtotal, cgstTotal, sgstTotal, igstTotal, gstTotal, roundOff, grandTotal };
  }

  function finBuildPresetLines(preset, baseVal, kw) {
    const base = Math.max(0, Number(baseVal) || 0);
    const kwLabel = (Number(kw) > 0) ? (' (' + Number(kw) + ' kWp)') : '';
    if (preset === 'solar_composite_8_9') {
      const supply70 = Math.round(base * 0.70 * 100) / 100;
      const epc30 = Math.round((base - supply70) * 100) / 100;
      return [
        {
          description: 'Supply of Solar PV Generating System — Modules, Inverter & BOS' + kwLabel + ' (70% Supply)',
          hsn: '85414300',
          qty: 1,
          unit: 'Set',
          rate: supply70,
          gstRate: 5
        },
        {
          description: 'Engineering, Installation, Testing, Net-Metering & Commissioning' + kwLabel + ' (30% EPC Service)',
          hsn: '995461',
          qty: 1,
          unit: 'Job',
          rate: epc30,
          gstRate: 18
        }
      ];
    }
    if (preset === 'solar_goods_5') {
      return [{
        description: 'Supply of Solar Photovoltaic Modules & Grid-Tie Inverter Equipment' + kwLabel,
        hsn: '85414300',
        qty: 1,
        unit: 'Set',
        rate: base,
        gstRate: 5
      }];
    }
    if (preset === 'service_18') {
      return [{
        description: 'Solar Plant Annual Maintenance (AMC), Cleaning & Preventive O&M Service' + kwLabel,
        hsn: '995461',
        qty: 1,
        unit: 'Contract',
        rate: base,
        gstRate: 18
      }];
    }
    if (preset === 'solar_legacy_13_8') {
      const supply70 = Math.round(base * 0.70 * 100) / 100;
      const epc30 = Math.round((base - supply70) * 100) / 100;
      return [
        {
          description: 'Solar PV Modules, Inverter & Balance of System Supply' + kwLabel + ' (70%)',
          hsn: '85414300',
          qty: 1,
          unit: 'Set',
          rate: supply70,
          gstRate: 12
        },
        {
          description: 'Solar Plant Installation & Commissioning Works' + kwLabel + ' (30%)',
          hsn: '995461',
          qty: 1,
          unit: 'Job',
          rate: epc30,
          gstRate: 18
        }
      ];
    }
    return [{
      description: 'Solar EPC / Equipment / Service' + kwLabel,
      hsn: '85414300',
      qty: 1,
      unit: 'Nos',
      rate: base,
      gstRate: 18
    }];
  }

  function finStatusPillClass(status) {
    const s = String(status || '').toLowerCase();
    if (s === 'paid') return 'fin-status-paid';
    if (s.includes('partial')) return 'fin-status-partial';
    if (s === 'overdue') return 'fin-status-overdue';
    if (s === 'proforma') return 'fin-status-proforma';
    if (s === 'draft' || s === 'cancelled') return 'fin-status-draft';
    return 'fin-status-pending';
  }

  function finInSelectedPeriod(dateStr) {
    const mode = finState.fyPeriod || 'all';
    if (mode === 'all') return true;
    const raw = String(dateStr || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return true;
    const now = new Date();
    const yr = now.getFullYear();
    const mo = now.getMonth() + 1;
    if (mode === 'month') {
      const prefix = yr + '-' + String(mo).padStart(2, '0');
      return raw.startsWith(prefix);
    }
    if (mode === 'quarter') {
      const qStartMonth = Math.floor((mo - 1) / 3) * 3 + 1;
      const start = yr + '-' + String(qStartMonth).padStart(2, '0') + '-01';
      return raw >= start;
    }
    if (mode === 'fy') {
      const fyStartYear = mo >= 4 ? yr : (yr - 1);
      const fyStart = fyStartYear + '-04-01';
      const fyEnd = (fyStartYear + 1) + '-03-31';
      return raw >= fyStart && raw <= fyEnd;
    }
    return true;
  }

  function finWhatsAppDueHref(inv) {
    const digits = String((inv && (inv.customerPhone || inv.phone)) || '').replace(/\D+/g, '');
    if (!digits || (Number(inv.balanceDue) || 0) <= 0.5) return '';
    const intl = digits.length === 10 ? ('91' + digits) : digits;
    const prof = finState.profile || FIN_DEFAULT_SELLER;
    const msg = 'Dear ' + (inv.customerName || 'Sir/Madam') + ', greetings from ' + (prof.companyName || 'KTM Energy Experts') +
      '. Gentle reminder regarding GST Invoice *' + (inv.invoiceNumber || '') + '* (Grand Total: ' + fmtInrFull(inv.grandTotal) +
      '). Balance receivable: *' + fmtInrFull(inv.balanceDue) + '*' +
      (prof.upiId ? (' | UPI ID: ' + prof.upiId) : '') + '. Thank you!';
    return 'https://wa.me/' + intl + '?text=' + encodeURIComponent(msg);
  }

  function finComputeSummaryMetrics() {
    const periodInvoices = finState.invoices.filter((i) => finInSelectedPeriod(i.issueDate || i.createdAt));
    const periodPayments = finState.payments.filter((p) => finInSelectedPeriod(p.paymentDate || p.createdAt));
    const periodExpenses = finState.expenses.filter((e) => finInSelectedPeriod(e.billDate || e.createdAt));

    const activeTaxInvoices = periodInvoices.filter((i) => i.docType !== 'Proforma Invoice' && i.status !== 'Cancelled' && i.status !== 'Draft');
    const proformas = periodInvoices.filter((i) => i.docType === 'Proforma Invoice' && i.status !== 'Cancelled');
    const creditNotes = periodInvoices.filter((i) => i.docType === 'Credit Note' && i.status !== 'Cancelled');

    const sign = (i) => (i.docType === 'Credit Note' ? -1 : 1);
    const totalBilled = activeTaxInvoices.reduce((s, i) => s + sign(i) * (Number(i.grandTotal) || 0), 0);
    const totalTaxable = activeTaxInvoices.reduce((s, i) => s + sign(i) * (Number(i.subtotal) || 0), 0);
    const outputGst = activeTaxInvoices.reduce((s, i) => s + sign(i) * (Number(i.gstTotal) || 0), 0);
    const totalCgst = activeTaxInvoices.reduce((s, i) => s + sign(i) * (Number(i.cgstTotal) || 0), 0);
    const totalSgst = activeTaxInvoices.reduce((s, i) => s + sign(i) * (Number(i.sgstTotal) || 0), 0);
    const totalIgst = activeTaxInvoices.reduce((s, i) => s + sign(i) * (Number(i.igstTotal) || 0), 0);
    const totalKw = activeTaxInvoices.reduce((s, i) => s + (i.docType === 'Credit Note' ? 0 : (Number(i.capacityKw) || 0)), 0);

    const totalCollected = periodPayments.reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const totalReceivable = activeTaxInvoices.reduce((s, i) => s + (i.docType === 'Credit Note' ? 0 : Math.max(0, Number(i.balanceDue) || 0)), 0);

    const todayStr = new Date().toISOString().slice(0, 10);
    const overdueInvoices = activeTaxInvoices.filter((i) => (
      i.docType !== 'Credit Note' &&
      (Number(i.balanceDue) || 0) > 0.5 &&
      (i.status === 'Overdue' || (i.dueDate && String(i.dueDate).slice(0, 10) < todayStr))
    ));
    const overdueAmt = overdueInvoices.reduce((s, i) => s + Math.max(0, Number(i.balanceDue) || 0), 0);
    const currentReceivable = Math.max(0, totalReceivable - overdueAmt);

    // Payment mode breakdown
    let upiCollected = 0;
    let bankCollected = 0;
    let otherCollected = 0;
    periodPayments.forEach((p) => {
      const amt = Number(p.amount) || 0;
      const md = String(p.paymentMode || 'UPI').toUpperCase();
      if (md.includes('UPI') || md.includes('QR')) upiCollected += amt;
      else if (md.includes('NEFT') || md.includes('RTGS') || md.includes('IMPS') || md.includes('BANK')) bankCollected += amt;
      else otherCollected += amt;
    });

    const proformaValue = proformas.reduce((s, i) => s + (Number(i.grandTotal) || 0), 0);
    const totalPurchases = periodExpenses.reduce((s, e) => s + (Number(e.totalAmount) || 0), 0);
    const inputItc = periodExpenses.reduce((s, e) => s + (Number(e.gstAmount) || 0), 0);
    const netGstPayable = Math.max(0, outputGst - inputItc);
    const itcCarryForward = Math.max(0, inputItc - outputGst);
    const collectionPct = totalBilled > 0 ? Math.min(100, Math.round((totalCollected / totalBilled) * 100)) : 0;

    return {
      periodInvoices,
      periodPayments,
      periodExpenses,
      activeTaxInvoices,
      proformas,
      creditNotes,
      totalBilled,
      totalTaxable,
      outputGst,
      totalCgst,
      totalSgst,
      totalIgst,
      totalKw,
      totalCollected,
      upiCollected,
      bankCollected,
      otherCollected,
      totalReceivable,
      currentReceivable,
      overdueInvoices,
      overdueAmt,
      proformaValue,
      totalPurchases,
      inputItc,
      netGstPayable,
      itcCarryForward,
      collectionPct
    };
  }

  function renderFinanceWorkspace() {
    const root = $('finOsRoot');
    if (!root) return;
    const m = finComputeSummaryMetrics();
    const prof = finState.profile || FIN_DEFAULT_SELLER;

    let tabBody = '';
    if (finState.tab === 'overview') tabBody = renderFinOverviewTab(m);
    else if (finState.tab === 'invoices') tabBody = renderFinInvoicesTab(m);
    else if (finState.tab === 'payments') tabBody = renderFinPaymentsTab(m);
    else if (finState.tab === 'expenses') tabBody = renderFinExpensesTab(m);
    else tabBody = renderFinReportsTab(m);

    const rawGstin = String(prof.gstin || '').trim();
    const gstinLabel = (!rawGstin || rawGstin === '27AAFCK0000A1Z5') ? 'Set GSTIN →' : ('GSTIN: ' + rawGstin);

    root.innerHTML =
      '<header class="fin-acct-topbar">' +
        '<div>' +
          '<div class="fin-acct-meta-strip">' +
            '<span class="fin-acct-eyebrow">BILLING &amp; GST</span>' +
            '<button type="button" class="fin-acct-gstin-chip" data-fin-tab="reports" title="Edit Organization GSTIN &amp; Bank Details">' + escapeHtml(gstinLabel) + '</button>' +
            '<span class="fin-acct-gstin-chip" style="cursor:default;">' + escapeHtml(prof.stateCode || '27 - Maharashtra') + '</span>' +
          '</div>' +
          '<h1 id="finOsHeading" class="fin-acct-title">Finance &amp; Billing</h1>' +
          '<p class="fin-acct-sub">Invoices, receipts, project milestones and GST summaries.</p>' +
        '</div>' +
        '<div class="fin-acct-cmd crm-hero-actions">' +
          '<select id="finFySelect" class="fin-fy-select" aria-label="Accounting Period">' +
            '<option value="all"' + (finState.fyPeriod === 'all' ? ' selected' : '') + '>All Periods</option>' +
            '<option value="fy"' + (finState.fyPeriod === 'fy' ? ' selected' : '') + '>Current FY</option>' +
            '<option value="quarter"' + (finState.fyPeriod === 'quarter' ? ' selected' : '') + '>This Quarter</option>' +
            '<option value="month"' + (finState.fyPeriod === 'month' ? ' selected' : '') + '>This Month</option>' +
          '</select>' +
          '<button type="button" class="fin-btn fin-btn-ghost-light" data-fin-open-report="executive">' + FIN_ICO.print + ' Report</button>' +
          '<button type="button" class="fin-btn fin-btn-ghost-light" data-fin-new-inv="Proforma Invoice">+ Proforma</button>' +
          '<button type="button" class="fin-btn fin-btn-indigo" data-fin-open-pay="">₹ Receipt</button>' +
          '<button type="button" class="fin-btn fin-btn-primary" data-fin-new-inv="Tax Invoice">+ New Invoice</button>' +
        '</div>' +
      '</header>' +

      '<nav class="fin-ledger-tabs" role="tablist" aria-label="Finance Ledger Books">' +
        '<button type="button" class="fin-ledger-tab' + (finState.tab === 'overview' ? ' is-active' : '') + '" data-fin-tab="overview">Overview</button>' +
        '<button type="button" class="fin-ledger-tab' + (finState.tab === 'invoices' ? ' is-active' : '') + '" data-fin-tab="invoices">Invoices <span class="fin-tab-count">' + finState.invoices.length + '</span></button>' +
        '<button type="button" class="fin-ledger-tab' + (finState.tab === 'payments' ? ' is-active' : '') + '" data-fin-tab="payments">Milestones &amp; Receipts <span class="fin-tab-count">' + finState.payments.length + '</span></button>' +
        '<button type="button" class="fin-ledger-tab' + (finState.tab === 'expenses' ? ' is-active' : '') + '" data-fin-tab="expenses">Purchase Bills <span class="fin-tab-count">' + finState.expenses.length + '</span></button>' +
        '<button type="button" class="fin-ledger-tab' + (finState.tab === 'reports' ? ' is-active' : '') + '" data-fin-tab="reports">GST &amp; Settings</button>' +
      '</nav>' +

      tabBody;
  }

  function renderFinOverviewTab(m) {
    const prof = finState.profile || FIN_DEFAULT_SELLER;

    // 1. AR Aging Bar proportions (Zoho Books Total Receivables bar)
    const arDenom = Math.max(1, m.totalCollected + m.currentReceivable + m.overdueAmt);
    const wCol = m.totalBilled > 0 ? Math.round((m.totalCollected / arDenom) * 100) : 0;
    const wCur = m.totalBilled > 0 ? Math.round((m.currentReceivable / arDenom) * 100) : 0;
    const wOvd = m.totalBilled > 0 ? Math.max(0, 100 - wCol - wCur) : 0;
    const unpaidCount = m.activeTaxInvoices.filter((i) => (Number(i.balanceDue) || 0) > 0.5 && i.docType !== 'Credit Note').length;

    // 2. Build 6-month SVG Cashflow & Billing Ledger Chart (Sales Billed vs Receipts vs Purchases)
    const now = new Date();
    const months = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const ym = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
      const label = d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
      months.push({ ym, label, billed: 0, collected: 0, purchases: 0 });
    }
    finState.invoices.forEach((inv) => {
      if (inv.docType === 'Proforma Invoice' || inv.docType === 'Credit Note' || inv.status === 'Cancelled') return;
      const ym = String(inv.issueDate || inv.createdAt || '').slice(0, 7);
      const b = months.find((x) => x.ym === ym);
      if (b) b.billed += (Number(inv.grandTotal) || 0);
    });
    finState.payments.forEach((pay) => {
      const ym = String(pay.paymentDate || pay.createdAt || '').slice(0, 7);
      const b = months.find((x) => x.ym === ym);
      if (b) b.collected += (Number(pay.amount) || 0);
    });
    finState.expenses.forEach((ex) => {
      const ym = String(ex.billDate || ex.createdAt || '').slice(0, 7);
      const b = months.find((x) => x.ym === ym);
      if (b) b.purchases += (Number(ex.totalAmount) || 0);
    });

    const rawMax = Math.max(100000, ...months.flatMap((b) => [b.billed, b.collected, b.purchases]));
    const niceMax = Math.ceil(rawMax / 50000) * 50000;
    const svgW = 540, svgH = 205, padL = 54, padR = 14, padT = 16, padB = 30;
    const plotW = svgW - padL - padR;
    const plotH = svgH - padT - padB;
    const stepX = plotW / months.length;

    const gridLines = [0, 0.5, 1].map((f) => {
      const y = Math.round(padT + plotH * (1 - f));
      const valLbl = formatInrCompact(niceMax * f);
      return '<line x1="' + padL + '" y1="' + y + '" x2="' + (svgW - padR) + '" y2="' + y + '" stroke="#e2e8f0" stroke-dasharray="3 3" />' +
        '<text x="' + (padL - 7) + '" y="' + (y + 4) + '" text-anchor="end" fill="#64748b" font-size="10" font-weight="600">' + escapeHtml(valLbl) + '</text>';
    }).join('');

    const barsSvg = months.map((b, idx) => {
      const cx = padL + idx * stepX + stepX / 2;
      const hBill = Math.max(2, Math.round((b.billed / niceMax) * plotH));
      const hCol = Math.max(2, Math.round((b.collected / niceMax) * plotH));
      const hPur = Math.max(2, Math.round((b.purchases / niceMax) * plotH));
      return '<g>' +
        '<title>' + escapeHtml(b.label) + ' · Billed: ' + fmtInrFull(b.billed) + ' | Collected: ' + fmtInrFull(b.collected) + ' | Purchases: ' + fmtInrFull(b.purchases) + '</title>' +
        '<rect x="' + Math.round(cx - 19) + '" y="' + (padT + plotH - hBill) + '" width="11" height="' + hBill + '" rx="2.5" fill="#1d4ed8" />' +
        '<rect x="' + Math.round(cx - 5) + '" y="' + (padT + plotH - hCol) + '" width="11" height="' + hCol + '" rx="2.5" fill="#0d9488" />' +
        '<rect x="' + Math.round(cx + 9) + '" y="' + (padT + plotH - hPur) + '" width="11" height="' + hPur + '" rx="2.5" fill="#f59e0b" />' +
        '<text x="' + Math.round(cx) + '" y="' + (svgH - 9) + '" text-anchor="middle" fill="#64748b" font-size="10.5" font-weight="600">' + escapeHtml(b.label) + '</text>' +
      '</g>';
    }).join('');

    const cashSvg = '<svg viewBox="0 0 ' + svgW + ' ' + svgH + '" role="img" aria-label="6-Month Accounting Cashflow Chart">' + gridLines + barsSvg + '</svg>';

    // 3. Solar EPC 4-Stage Milestone Aggregate Progress
    const stageDefs = [
      { idx: 0, name: '1. Booking Advance (20%)', color: '#2563eb', total: 0, paid: 0 },
      { idx: 1, name: '2. Material Dispatch (50%)', color: '#0d9488', total: 0, paid: 0 },
      { idx: 2, name: '3. Installation & Net-Metering (20%)', color: '#4f46e5', total: 0, paid: 0 },
      { idx: 3, name: '4. Commissioning Handover (10%)', color: '#059669', total: 0, paid: 0 }
    ];
    m.activeTaxInvoices.forEach((inv) => {
      if (inv.docType === 'Credit Note') return;
      const gt = Number(inv.grandTotal) || 0;
      const ms = Array.isArray(inv.milestones) && inv.milestones.length === 4
        ? inv.milestones
        : [20, 50, 20, 10].map((pct) => ({ pct, amount: gt * pct / 100, status: 'Pending' }));
      ms.forEach((st, idx) => {
        if (!stageDefs[idx]) return;
        const amt = Number(st.amount) || 0;
        stageDefs[idx].total += amt;
        if (st.status === 'Paid') stageDefs[idx].paid += amt;
        else if (st.status === 'Partial') stageDefs[idx].paid += amt * 0.5;
      });
    });

    // 4. Unbilled Won Deals & Accepted Proposals Queue
    const billedPropIds = new Set(finState.invoices.map((i) => i.linkedProposalId).filter(Boolean));
    const billedLeadIds = new Set(finState.invoices.map((i) => i.linkedLeadId).filter(Boolean));
    const readyToBill = [];
    (crmState.leads || []).filter((l) => l.stage === 'Won' && !billedLeadIds.has(l.id)).slice(0, 2).forEach((l) => {
      readyToBill.push({ sourceType: 'lead', id: l.id, name: l.name, meta: (l.capacityKw ? l.capacityKw + ' kWp · ' : '') + 'Won CRM Deal' });
    });
    (allProposals || []).filter((p) => (p.status === 'accepted' || p.status === 'sent') && !billedPropIds.has(p.id)).slice(0, 2).forEach((p) => {
      readyToBill.push({ sourceType: 'proposal', id: p.id, name: p.customerName || p.title || 'Solar Proposal', meta: (p.ref ? p.ref + ' · ' : '') + 'Quotation' });
    });

    // 5. Daybook filtered list
    const dbf = finState.daybookFilter || 'ALL';
    let daybookInvoices = m.periodInvoices.slice();
    if (dbf === 'DUE') daybookInvoices = daybookInvoices.filter((i) => i.docType !== 'Proforma Invoice' && (Number(i.balanceDue) || 0) > 0.5);
    else if (dbf === 'PAID') daybookInvoices = daybookInvoices.filter((i) => i.status === 'Paid');
    else if (dbf === 'PROFORMA') daybookInvoices = daybookInvoices.filter((i) => i.docType === 'Proforma Invoice');

    return (
      /* ROW 1: Zoho Books 3-Column Accounting Ledger Cards */
      '<div class="fin-books-top-grid">' +
        /* Card 1: Total Receivables + AR Aging Bar */
        '<section class="fin-ledger-card is-ar">' +
          '<div class="fin-lc-head">' +
            '<span class="fin-lc-kicker">Total Receivables (' + unpaidCount + ' Open)</span>' +
            '<button type="button" class="fin-lc-link" data-fin-new-inv="Tax Invoice">+ New Invoice</button>' +
          '</div>' +
          '<div class="fin-lc-hero-num">' +
            '<strong>' + fmtInrFull(m.totalReceivable) + '</strong>' +
            '<small>of ' + formatInrCompact(m.totalBilled) + ' billed</small>' +
          '</div>' +
          '<div class="fin-ar-bar" title="Collected ' + wCol + '% · Current ' + wCur + '% · Overdue ' + wOvd + '%">' +
            (wCol > 0 ? '<span class="fin-ar-seg" style="width:' + wCol + '%;background:#10b981;"></span>' : '') +
            (wCur > 0 ? '<span class="fin-ar-seg" style="width:' + wCur + '%;background:#2563eb;"></span>' : '') +
            (wOvd > 0 ? '<span class="fin-ar-seg" style="width:' + wOvd + '%;background:#ef4444;"></span>' : '') +
          '</div>' +
          '<div class="fin-ar-split">' +
            '<div class="fin-ar-col"><span>Current</span><strong style="color:#2563eb;">' + formatInrCompact(m.currentReceivable) + '</strong></div>' +
            '<div class="fin-ar-col"><span>Overdue (' + m.overdueInvoices.length + ')</span><strong style="color:#dc2626;">' + formatInrCompact(m.overdueAmt) + '</strong></div>' +
            '<div class="fin-ar-col"><span>Realized (' + m.collectionPct + '%)</span><strong style="color:#059669;">' + formatInrCompact(m.totalCollected) + '</strong></div>' +
          '</div>' +
        '</section>' +

        /* Card 2: GST Electronic Tax Ledger (GSTR-3B Live Position) */
        '<section class="fin-ledger-card is-gst">' +
          '<div class="fin-lc-head">' +
            '<span class="fin-lc-kicker">GST Electronic Ledger (GSTR-3B)</span>' +
            '<button type="button" class="fin-lc-link" data-fin-open-report="gstr1">GSTR-1 PDF ↗</button>' +
          '</div>' +
          '<div class="fin-lc-hero-num">' +
            '<strong style="color:' + (m.itcCarryForward > 0 ? '#059669' : 'var(--ink,#0f172a)') + ';">' + fmtInrFull(m.itcCarryForward > 0 ? m.itcCarryForward : m.netGstPayable) + '</strong>' +
            '<small>' + (m.itcCarryForward > 0 ? 'ITC Credit Surplus' : 'Net GST Payable') + '</small>' +
          '</div>' +
          '<div class="fin-tax-eq">' +
            '<div class="fin-tax-eq-row"><span>(+) Output GST (Sales)</span><strong>' + fmtInrFull(m.outputGst) + '</strong></div>' +
            '<div class="fin-tax-eq-row"><span>(−) Input ITC (Vendor Bills)</span><strong style="color:#059669;">− ' + fmtInrFull(m.inputItc) + '</strong></div>' +
            '<div class="fin-tax-eq-row is-net"><span>(=) ' + (m.itcCarryForward > 0 ? 'Excess ITC Carryforward' : 'Net Cash Ledger Tax') + '</span><span>' + fmtInrFull(m.itcCarryForward > 0 ? m.itcCarryForward : m.netGstPayable) + '</span></div>' +
          '</div>' +
        '</section>' +

        /* Card 3: Bank, UPI & Payment Channel Watchlist */
        '<section class="fin-ledger-card is-bank">' +
          '<div class="fin-lc-head">' +
            '<span class="fin-lc-kicker">Bank &amp; UPI Realization</span>' +
            '<button type="button" class="fin-lc-link" data-fin-open-pay="">+ Receipt</button>' +
          '</div>' +
          '<div class="fin-lc-hero-num">' +
            '<strong>' + fmtInrFull(m.totalCollected) + '</strong>' +
            '<small>' + m.periodPayments.length + ' vouchers</small>' +
          '</div>' +
          '<div class="fin-tax-eq">' +
            '<div class="fin-tax-eq-row"><span>UPI / QR Transfers</span><strong>' + fmtInrFull(m.upiCollected) + '</strong></div>' +
            '<div class="fin-tax-eq-row"><span>NEFT / RTGS / IMPS</span><strong>' + fmtInrFull(m.bankCollected) + '</strong></div>' +
            '<div class="fin-tax-eq-row"><span>Cheque / Cash / Other</span><strong>' + fmtInrFull(m.otherCollected) + '</strong></div>' +
          '</div>' +
          '<div class="fin-lc-foot">' +
            '<span style="color:var(--muted);">A/c: <strong>' + escapeHtml(prof.bankName || 'HDFC Bank') + '</strong></span>' +
            '<button type="button" class="fin-lc-link" data-fin-tab="reports">Bank/UPI Setup →</button>' +
          '</div>' +
        '</section>' +
      '</div>' +

      /* ROW 2: Cash Flow & Billing SVG Chart + Solar EPC 4-Stage Milestone Ledger */
      '<div class="fin-books-mid-grid">' +
        '<section class="fin-section-card">' +
          '<div class="fin-sec-head">' +
            '<div><h3>Cash Flow &amp; Billing (6 Months)</h3></div>' +
            '<div style="display:flex;gap:12px;font-size:11.5px;font-weight:700;">' +
              '<span style="display:inline-flex;align-items:center;gap:5px;"><i style="width:9px;height:9px;border-radius:2px;background:#1d4ed8;display:inline-block;"></i>Billed</span>' +
              '<span style="display:inline-flex;align-items:center;gap:5px;"><i style="width:9px;height:9px;border-radius:2px;background:#0d9488;display:inline-block;"></i>Receipts</span>' +
              '<span style="display:inline-flex;align-items:center;gap:5px;"><i style="width:9px;height:9px;border-radius:2px;background:#f59e0b;display:inline-block;"></i>Purchases</span>' +
            '</div>' +
          '</div>' +
          '<div class="fin-cf-layout">' +
            '<div class="fin-cf-svg-box">' + cashSvg + '</div>' +
            '<div class="fin-cf-side">' +
              '<div class="fin-cf-stat"><span>Taxable Turnover</span><strong>' + fmtInrFull(m.totalTaxable) + '</strong></div>' +
              '<div class="fin-cf-stat"><span>Gross Billed</span><strong style="color:#1d4ed8;">' + fmtInrFull(m.totalBilled) + '</strong></div>' +
              '<div class="fin-cf-stat"><span>Vendor Purchases</span><strong style="color:#d97706;">' + fmtInrFull(m.totalPurchases) + '</strong></div>' +
              '<div class="fin-cf-stat"><span>Proforma Open</span><strong style="color:#4f46e5;">' + fmtInrFull(m.proformaValue) + '</strong></div>' +
            '</div>' +
          '</div>' +
        '</section>' +

        '<section class="fin-section-card">' +
          '<div class="fin-sec-head">' +
            '<div><h3>Project Milestone Collections</h3></div>' +
            '<button type="button" class="fin-lc-link" data-fin-tab="payments">Milestones →</button>' +
          '</div>' +
          '<div class="fin-epc-stage-list">' +
            stageDefs.map((st) => {
              const pct = st.total > 0 ? Math.min(100, Math.round((st.paid / st.total) * 100)) : 0;
              return '<div class="fin-epc-stage-row">' +
                '<div class="fin-epc-stage-top"><span>' + escapeHtml(st.name) + '</span><span>' + formatInrCompact(st.paid) + ' / ' + formatInrCompact(st.total) + ' (' + pct + '%)</span></div>' +
                '<div class="fin-epc-stage-bar"><i style="width:' + pct + '%;background:' + st.color + ';"></i></div>' +
              '</div>';
            }).join('') +
          '</div>' +
          (readyToBill.length
            ? '<div class="fin-unbilled-strip">' +
                '<strong style="font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:#0f766e;">Ready to Bill (' + readyToBill.length + ' Projects)</strong>' +
                readyToBill.map((r) => (
                  '<div class="fin-unbilled-item">' +
                    '<span><strong>' + escapeHtml(r.name) + '</strong> <small style="color:var(--muted);">· ' + escapeHtml(r.meta) + '</small></span>' +
                    '<button type="button" class="fin-act-btn is-pay" data-fin-bill-source="' + escapeHtml(r.sourceType + ':' + r.id) + '">Bill Now →</button>' +
                  '</div>'
                )).join('') +
              '</div>'
            : '<div class="fin-unbilled-strip" style="flex-direction:row;align-items:center;justify-content:space-between;">' +
                '<span style="font-size:12px;color:#0f766e;font-weight:600;">✓ Billed capacity: ' + (m.totalKw ? m.totalKw.toFixed(1) + ' kWp' : 'Ready for Solar EPC billing') + '</span>' +
                '<button type="button" class="fin-act-btn is-pdf" data-fin-open-report="aging">Aging PDF</button>' +
              '</div>') +
        '</section>' +
      '</div>' +

      /* ROW 3: Live Accounting Voucher Daybook & Register */
      '<section class="fin-section-card">' +
        '<div class="fin-sec-head">' +
          '<div><h3>Invoice &amp; Receipt Register</h3></div>' +
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
            '<div class="fin-daybook-pills">' +
              [['ALL', 'All'], ['DUE', 'Due'], ['PAID', 'Paid'], ['PROFORMA', 'Proforma'], ['RECEIPTS', 'Receipts']].map(([k, lbl]) => (
                '<button type="button" class="fin-daybook-pill' + (dbf === k ? ' is-active' : '') + '" data-fin-daybook="' + k + '">' + lbl + '</button>'
              )).join('') +
            '</div>' +
            '<button type="button" class="fin-btn fin-btn-outline" style="height:31px;font-size:11.5px;" data-fin-export-csv="gstr1">GSTR-1 CSV</button>' +
          '</div>' +
        '</div>' +
        (dbf === 'RECEIPTS'
          ? renderFinReceiptLedgerTable(m.periodPayments.slice(0, 10))
          : renderFinInvoiceTableRows(daybookInvoices.slice(0, 10))) +
      '</section>'
    );
  }

  function renderFinMilestoneBar(inv) {
    const ms = Array.isArray(inv.milestones) && inv.milestones.length ? inv.milestones : [];
    if (!ms.length) return '';
    return '<div class="fin-ms-track" title="4-Stage EPC Milestones (20% / 50% / 20% / 10%)">' +
      ms.map((st) => {
        const cls = st.status === 'Paid' ? ' is-paid' : (st.status === 'Partial' ? ' is-part' : '');
        return '<span class="fin-ms-seg' + cls + '" title="' + escapeHtml(st.label + ': ' + st.status) + '"></span>';
      }).join('') +
    '</div>';
  }

  function renderFinReceiptLedgerTable(paymentsList) {
    if (!paymentsList.length) {
      return '<div style="padding:26px 16px;text-align:center;color:var(--muted);font-size:13px;">No receipts recorded yet.</div>';
    }
    return '<div class="fin-ledger-table-wrap"><table class="fin-ledger-table"><thead><tr>' +
      '<th>Receipt Voucher</th><th>Date</th><th>Customer &amp; Linked Invoice</th><th>EPC Stage</th><th>Mode / UTR</th><th class="fin-num-col">Amount Realized</th><th>Actions</th>' +
      '</tr></thead><tbody>' +
      paymentsList.map((p) => (
        '<tr>' +
          '<td><span class="fin-voucher-no">' + escapeHtml(p.receiptNumber) + '</span></td>' +
          '<td>' + escapeHtml(p.paymentDate || '') + '</td>' +
          '<td><strong>' + escapeHtml(p.customerName || '—') + '</strong>' + (p.invoiceNumber ? '<br><small style="color:var(--muted)">Agst: ' + escapeHtml(p.invoiceNumber) + '</small>' : '') + '</td>' +
          '<td>' + escapeHtml(p.milestoneLabel || 'Milestone Receipt') + '</td>' +
          '<td><span class="fin-gst-tag">' + escapeHtml(p.paymentMode) + '</span>' + (p.referenceNo ? '<br><small style="color:var(--muted)">UTR: ' + escapeHtml(p.referenceNo) + '</small>' : '') + '</td>' +
          '<td class="fin-num-col"><strong style="color:#059669;">' + fmtInrFull(p.amount) + '</strong></td>' +
          '<td><div class="fin-row-actions">' +
            '<button type="button" class="fin-act-btn is-pdf" data-fin-print-rcpt="' + escapeHtml(p.id) + '">KTM Receipt PDF</button>' +
            '<button type="button" class="fin-act-btn" style="color:#dc2626;" data-fin-del-rcpt="' + escapeHtml(p.id) + '">×</button>' +
          '</div></td>' +
        '</tr>'
      )).join('') +
      '</tbody></table></div>';
  }

  function renderFinInvoiceTableRows(list) {
    if (!list.length) {
      return '<div style="padding:26px 16px;text-align:center;color:var(--muted);font-size:13px;">No invoices in this view yet.</div>';
    }
    return '<div class="fin-ledger-table-wrap"><table class="fin-ledger-table"><thead><tr>' +
      '<th>Voucher No. &amp; Date</th><th>Party &amp; GSTIN</th><th>Plant</th><th class="fin-num-col">Taxable</th><th class="fin-num-col">GST</th><th class="fin-num-col">Total</th><th class="fin-num-col">Balance Due</th><th>Status</th><th>Actions</th>' +
      '</tr></thead><tbody>' +
      list.map((inv) => {
        const gstKind = inv.supplyType === 'inter' ? 'IGST' : 'CGST+SGST';
        const waDue = finWhatsAppDueHref(inv);
        return '<tr>' +
          '<td><span class="fin-voucher-no">' + escapeHtml(inv.invoiceNumber) + '</span><br><small style="color:var(--muted)">' + escapeHtml(inv.docType) + ' · ' + escapeHtml(inv.issueDate || '') + '</small></td>' +
          '<td><strong>' + escapeHtml(inv.customerName) + '</strong>' +
            (inv.customerCompany ? '<br><small style="color:var(--muted)">' + escapeHtml(inv.customerCompany) + '</small>' : '') +
            '<br>' + (inv.customerGstin
              ? '<span class="fin-gst-tag">B2B · ' + escapeHtml(inv.customerGstin) + '</span>'
              : '<span class="fin-gst-tag is-b2c">B2C · ' + escapeHtml(inv.placeOfSupply || '27-MH') + '</span>') +
          '</td>' +
          '<td>' + (inv.capacityKw > 0 ? ('<strong>' + escapeHtml(String(inv.capacityKw)) + ' kWp</strong>') : '—') + '</td>' +
          '<td class="fin-num-col">' + fmtInrFull(inv.subtotal) + '</td>' +
          '<td class="fin-num-col">' + fmtInrFull(inv.gstTotal) + '<br><small style="color:var(--muted)">' + gstKind + '</small></td>' +
          '<td class="fin-num-col"><strong>' + fmtInrFull(inv.grandTotal) + '</strong></td>' +
          '<td class="fin-num-col">' +
            '<strong style="color:' + ((Number(inv.balanceDue) || 0) > 0.5 ? '#d97706' : '#059669') + ';">' + fmtInrFull(inv.balanceDue) + '</strong>' +
            '<br><small style="color:var(--muted)">Paid: ' + formatInrCompact(inv.amountPaid) + '</small>' +
            renderFinMilestoneBar(inv) +
          '</td>' +
          '<td><span class="fin-status-pill ' + finStatusPillClass(inv.status) + '">' + escapeHtml(inv.status) + '</span></td>' +
          '<td><div class="fin-row-actions">' +
            '<button type="button" class="fin-act-btn is-pdf" data-fin-print-inv="' + escapeHtml(inv.id) + '" title="View &amp; Print KTM Branded A4 Invoice">KTM PDF</button>' +
            (inv.docType === 'Proforma Invoice'
              ? '<button type="button" class="fin-act-btn is-pay" data-fin-convert-tax="' + escapeHtml(inv.id) + '" title="Convert Proforma to Official GST Tax Invoice">→ Tax Inv</button>'
              : ((Number(inv.balanceDue) || 0) > 0.5 ? '<button type="button" class="fin-act-btn is-pay" data-fin-open-pay="' + escapeHtml(inv.id) + '">+ Pay</button>' : '')) +
            (waDue && inv.docType !== 'Proforma Invoice' ? '<a class="fin-act-btn is-wa" href="' + escapeHtml(waDue) + '" target="_blank" rel="noopener" title="Send WhatsApp Payment Reminder">WA</a>' : '') +
            '<button type="button" class="fin-act-btn" data-fin-edit-inv="' + escapeHtml(inv.id) + '">Edit</button>' +
            '<button type="button" class="fin-act-btn" style="color:#dc2626;" data-fin-del-inv="' + escapeHtml(inv.id) + '">×</button>' +
          '</div></td>' +
        '</tr>';
      }).join('') +
      '</tbody></table></div>';
  }

  function renderFinInvoicesTab() {
    const q = finState.search.trim().toLowerCase();
    const filtered = finState.invoices.filter((inv) => {
      if (!finInSelectedPeriod(inv.issueDate || inv.createdAt)) return false;
      if (finState.statusFilter !== 'ALL') {
        if (finState.statusFilter === 'Proforma Invoice' && inv.docType !== 'Proforma Invoice') return false;
        if (finState.statusFilter === 'Tax Invoice' && inv.docType !== 'Tax Invoice') return false;
        if (!['Proforma Invoice', 'Tax Invoice'].includes(finState.statusFilter) && inv.status !== finState.statusFilter) return false;
      }
      if (!q) return true;
      return [inv.invoiceNumber, inv.customerName, inv.customerCompany, inv.customerGstin, inv.customerPhone, inv.placeOfSupply]
        .some((v) => String(v || '').toLowerCase().includes(q));
    });

    return (
      '<div class="fin-acct-toolbar">' +
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:1;">' +
          '<input type="search" id="finSearchInput" class="crm-search-box" placeholder="Search voucher no, customer, GSTIN, phone..." value="' + escapeHtml(finState.search) + '" />' +
          '<select id="finStatusSelect" class="crm-filter-select">' +
            ['ALL', 'Tax Invoice', 'Proforma Invoice', 'Paid', 'Partially Paid', 'Pending', 'Overdue'].map((st) => (
              '<option value="' + escapeHtml(st) + '"' + (finState.statusFilter === st ? ' selected' : '') + '>' + (st === 'ALL' ? 'All Voucher Types & Statuses' : escapeHtml(st)) + '</option>'
            )).join('') +
          '</select>' +
        '</div>' +
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
          '<button type="button" class="fin-btn fin-btn-outline" data-fin-export-csv="invoices">Export Register CSV</button>' +
          '<button type="button" class="fin-btn fin-btn-outline" data-fin-new-inv="Proforma Invoice">+ Proforma</button>' +
          '<button type="button" class="fin-btn fin-btn-primary" data-fin-new-inv="Tax Invoice">+ New Tax Invoice</button>' +
        '</div>' +
      '</div>' +
      '<section class="fin-section-card">' +
        renderFinInvoiceTableRows(filtered) +
      '</section>'
    );
  }

  function renderFinPaymentsTab(m) {
    const activeProjects = m.activeTaxInvoices.filter((i) => i.docType !== 'Credit Note');
    return (
      '<section class="fin-section-card">' +
        '<div class="fin-sec-head">' +
          '<div><h3>Solar EPC 4-Stage Payment Milestone Ledger</h3><p>Standard KTM EPC billing schedule: 20% Booking Advance · 50% Material Dispatch · 20% Installation &amp; Net-Metering · 10% Commissioning.</p></div>' +
          '<button type="button" class="fin-btn fin-btn-primary" data-fin-open-pay="">₹ Record Payment Receipt</button>' +
        '</div>' +
        (activeProjects.length
          ? '<div class="fin-ledger-table-wrap"><table class="fin-ledger-table"><thead><tr><th>Invoice &amp; Customer</th><th>20% Advance</th><th>50% Dispatch</th><th>20% Install</th><th>10% Handover</th><th class="fin-num-col">Balance Due</th><th>Action</th></tr></thead><tbody>' +
              activeProjects.slice(0, 12).map((inv) => {
                const ms = Array.isArray(inv.milestones) && inv.milestones.length === 4
                  ? inv.milestones
                  : [20, 50, 20, 10].map((pct) => ({ pct, amount: Math.round((Number(inv.grandTotal) || 0) * pct / 100), status: 'Pending' }));
                return '<tr>' +
                  '<td><strong>' + escapeHtml(inv.customerName) + '</strong><br><span class="fin-voucher-no" style="font-size:11px;">' + escapeHtml(inv.invoiceNumber) + '</span>' + (inv.capacityKw ? ' <small style="color:var(--muted)">· ' + inv.capacityKw + ' kWp</small>' : '') + '</td>' +
                  ms.map((st) => {
                    const cls = st.status === 'Paid' ? 'fin-status-paid' : (st.status === 'Partial' ? 'fin-status-partial' : 'fin-status-pending');
                    return '<td><span class="fin-status-pill ' + cls + '" style="font-size:10px;">' + escapeHtml(st.status) + '</span><br><small>' + fmtInrFull(st.amount) + '</small></td>';
                  }).join('') +
                  '<td class="fin-num-col"><strong>' + fmtInrFull(inv.balanceDue) + '</strong></td>' +
                  '<td>' + ((Number(inv.balanceDue) || 0) > 0.5 ? '<button type="button" class="fin-act-btn is-pay" data-fin-open-pay="' + escapeHtml(inv.id) + '">+ Collect</button>' : '<span class="fin-status-pill fin-status-paid">Settled ✓</span>') + '</td>' +
                '</tr>';
              }).join('') +
            '</tbody></table></div>'
          : '<div style="padding:20px;text-align:center;color:var(--muted);font-size:13px;">Create a GST Tax Invoice to track its 4-stage Solar EPC milestones automatically.</div>') +
      '</section>' +

      '<section class="fin-section-card">' +
        '<div class="fin-sec-head"><div><h3>Official Payment Receipts Register</h3><p>Sequential KTM Payment Vouchers with Amount in Words, mode &amp; UTR reference.</p></div>' +
          '<button type="button" class="fin-btn fin-btn-outline" data-fin-export-csv="payments">Export Receipts CSV</button>' +
        '</div>' +
        renderFinReceiptLedgerTable(m.periodPayments) +
      '</section>'
    );
  }

  function renderFinExpensesTab(m) {
    return (
      '<div class="fin-books-top-grid">' +
        '<section class="fin-ledger-card is-ar"><span class="fin-lc-kicker">Output GST (Outward Sales)</span><div class="fin-lc-hero-num"><strong style="color:#1d4ed8;">' + fmtInrFull(m.outputGst) + '</strong></div><small style="color:var(--muted);">CGST ' + fmtInrFull(m.totalCgst) + ' · SGST ' + fmtInrFull(m.totalSgst) + ' · IGST ' + fmtInrFull(m.totalIgst) + '</small></section>' +
        '<section class="fin-ledger-card is-gst"><span class="fin-lc-kicker">Eligible Input ITC (GSTR-2B Purchases)</span><div class="fin-lc-hero-num"><strong style="color:#059669;">' + fmtInrFull(m.inputItc) + '</strong></div><small style="color:var(--muted);">Across ' + m.periodExpenses.length + ' Solar Module, Inverter, Structure &amp; BOS vendor bills</small></section>' +
        '<section class="fin-ledger-card is-bank"><span class="fin-lc-kicker">Net Electronic Cash Ledger GST</span><div class="fin-lc-hero-num"><strong style="color:#0f766e;">' + fmtInrFull(m.netGstPayable) + '</strong></div><small style="color:var(--muted);">' + (m.itcCarryForward > 0 ? ('Input Credit Excess: ' + fmtInrFull(m.itcCarryForward)) : 'Payable in GSTR-3B after Input ITC offset') + '</small></section>' +
      '</div>' +

      '<section class="fin-section-card">' +
        '<div class="fin-sec-head">' +
          '<div><h3>Vendor Purchase Register &amp; Input Tax Credit (ITC)</h3><p>Record supplier tax invoices (PV Modules, Inverters, GI Structures, ACDB/DCDB, Cables) for GSTR-2B / 3B reconciliation.</p></div>' +
          '<button type="button" class="fin-btn fin-btn-primary" id="btnFinOpenExpense">+ Log Vendor Purchase Bill</button>' +
        '</div>' +
        (m.periodExpenses.length
          ? '<div class="fin-ledger-table-wrap"><table class="fin-ledger-table"><thead><tr><th>Bill Date</th><th>Supplier &amp; GSTIN</th><th>Head &amp; Project</th><th>Supplier Bill No.</th><th class="fin-num-col">Taxable</th><th class="fin-num-col">Input GST (ITC)</th><th class="fin-num-col">Bill Total</th><th>Status</th><th></th></tr></thead><tbody>' +
              m.periodExpenses.map((ex) => (
                '<tr>' +
                  '<td>' + escapeHtml(ex.billDate) + '</td>' +
                  '<td><strong>' + escapeHtml(ex.vendorName) + '</strong>' + (ex.vendorGstin ? '<br><span class="fin-gst-tag">' + escapeHtml(ex.vendorGstin) + '</span>' : '') + '</td>' +
                  '<td>' + escapeHtml(ex.category) + (ex.projectRef ? '<br><small style="color:var(--muted)">' + escapeHtml(ex.projectRef) + '</small>' : '') + '</td>' +
                  '<td><span class="fin-voucher-no">' + escapeHtml(ex.billNumber || '—') + '</span></td>' +
                  '<td class="fin-num-col">' + fmtInrFull(ex.taxableAmount) + '</td>' +
                  '<td class="fin-num-col"><strong style="color:#059669;">' + fmtInrFull(ex.gstAmount) + '</strong> <small>(' + escapeHtml(String(ex.gstRate)) + '%)</small></td>' +
                  '<td class="fin-num-col"><strong>' + fmtInrFull(ex.totalAmount) + '</strong></td>' +
                  '<td><span class="fin-status-pill ' + (ex.status === 'Paid' ? 'fin-status-paid' : 'fin-status-pending') + '">' + escapeHtml(ex.status) + '</span></td>' +
                  '<td><button type="button" class="fin-act-btn" style="color:#dc2626;" data-fin-del-exp="' + escapeHtml(ex.id) + '">×</button></td>' +
                '</tr>'
              )).join('') +
            '</tbody></table></div>'
          : '<div style="padding:24px;text-align:center;color:var(--muted);font-size:13px;">No vendor purchase bills recorded yet. Click <strong>+ Log Vendor Purchase Bill</strong> to track Input ITC.</div>') +
      '</section>'
    );
  }

  function renderFinReportsTab() {
    const p = finState.profile || FIN_DEFAULT_SELLER;
    return (
      '<div class="fin-books-top-grid">' +
        '<section class="fin-ledger-card is-ar">' +
          '<div><span class="fin-gst-tag">KTM LETTERHEAD A4</span><h3 style="margin:8px 0 4px;font-size:15px;">1. Executive Financial &amp; GST Statement</h3><p style="margin:0;font-size:12px;color:var(--muted);">Management P&amp;L/Cashbook summary with Total Billed, Realized Receipts, AR Balance, Output GST, Input ITC &amp; Voucher Register.</p></div>' +
          '<button type="button" class="fin-btn fin-btn-primary" data-fin-open-report="executive">' + FIN_ICO.print + ' Open KTM Executive Report</button>' +
        '</section>' +
        '<section class="fin-ledger-card is-gst">' +
          '<div><span class="fin-gst-tag">CA / GSTN PORTAL READY</span><h3 style="margin:8px 0 4px;font-size:15px;">2. GSTR-1 Outward Supplies &amp; HSN Summary</h3><p style="margin:0;font-size:12px;color:var(--muted);">B2B Registered vs B2C Unregistered supplies + HSN 85414300 &amp; SAC 995461 tax breakup on KTM letterhead + CSV export.</p></div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
            '<button type="button" class="fin-btn fin-btn-primary" data-fin-open-report="gstr1">' + FIN_ICO.print + ' KTM GSTR-1 PDF</button>' +
            '<button type="button" class="fin-btn fin-btn-outline" data-fin-export-csv="gstr1">GSTR-1 CSV</button>' +
          '</div>' +
        '</section>' +
        '<section class="fin-ledger-card is-bank">' +
          '<div><span class="fin-gst-tag">AR AGING SCHEDULE</span><h3 style="margin:8px 0 4px;font-size:15px;">3. Accounts Receivable Aging &amp; Milestones</h3><p style="margin:0;font-size:12px;color:var(--muted);">Customer-wise unpaid balances, overdue days &amp; Solar EPC milestone status statement with KTM logo.</p></div>' +
          '<button type="button" class="fin-btn fin-btn-indigo" data-fin-open-report="aging">' + FIN_ICO.print + ' KTM AR Aging PDF</button>' +
        '</section>' +
      '</div>' +

      '<section class="fin-section-card">' +
        '<div class="fin-sec-head"><div><h3>Indian Solar EPC GST Rate Schedule (CBIC Notifications 9/2025 &amp; 15/2025)</h3><p>Pre-configured inside the KTM Tax Invoice line-item engine.</p></div></div>' +
        '<div class="fin-gst-slab-grid">' +
          '<div class="fin-gst-slab-card"><h4>HSN 85414300 · 5% GST</h4><p>Standalone supply of Solar PV Modules, Solar Generators &amp; Inverters (2.5% CGST + 2.5% SGST intra-state or 5% IGST).</p></div>' +
          '<div class="fin-gst-slab-card"><h4>SAC 995461 · 18% GST</h4><p>Standalone Solar Installation, Commissioning, Net-Metering Liaisoning &amp; Annual Maintenance (AMC) Contracts (9% + 9%).</p></div>' +
          '<div class="fin-gst-slab-card"><h4>Turnkey EPC 70:30 · 8.9% Effective</h4><p>70% Deemed Solar Equipment Supply @ 5% GST + 30% EPC Installation Service @ 18% GST = <strong>8.90% effective GST</strong>.</p></div>' +
        '</div>' +
      '</section>' +

      '<section class="fin-section-card">' +
        '<div class="fin-sec-head"><div><h3>Organization GSTIN, Bank Account &amp; UPI QR Settings</h3><p>Appears automatically on every KTM Tax Invoice, Proforma, Payment Receipt &amp; CA Statement.</p></div></div>' +
        '<form id="finProfileForm" class="crm-form-grid">' +
          '<label>Registered Legal / Trade Name<input type="text" id="finProfCompany" class="input" value="' + escapeHtml(p.companyName || '') + '" required /></label>' +
          '<label>Seller GSTIN (15-digit)<input type="text" id="finProfGstin" class="input" maxlength="15" style="text-transform:uppercase;" value="' + escapeHtml(p.gstin || '') + '" /></label>' +
          '<label>Seller State Code<input type="text" id="finProfState" class="input" value="' + escapeHtml(p.stateCode || '27 - Maharashtra') + '" /></label>' +
          '<label>PAN Number<input type="text" id="finProfPan" class="input" maxlength="10" style="text-transform:uppercase;" value="' + escapeHtml(p.pan || '') + '" /></label>' +
          '<label>Registered Office Address<input type="text" id="finProfAddress" class="input" value="' + escapeHtml(p.address || '') + '" /></label>' +
          '<label>Accounts Phone &amp; Email<div style="display:flex;gap:6px;"><input type="text" id="finProfPhone" class="input" placeholder="Phone" value="' + escapeHtml(p.phone || '') + '" /><input type="email" id="finProfEmail" class="input" placeholder="Email" value="' + escapeHtml(p.email || '') + '" /></div></label>' +
          '<label>Bank Name &amp; Branch<div style="display:flex;gap:6px;"><input type="text" id="finProfBank" class="input" placeholder="Bank Name" value="' + escapeHtml(p.bankName || '') + '" /><input type="text" id="finProfBranch" class="input" placeholder="Branch" value="' + escapeHtml(p.branch || '') + '" /></div></label>' +
          '<label>Current Account No. &amp; IFSC<div style="display:flex;gap:6px;"><input type="text" id="finProfAccNo" class="input" placeholder="Account No." value="' + escapeHtml(p.accountNo || '') + '" /><input type="text" id="finProfIfsc" class="input" placeholder="IFSC Code" style="text-transform:uppercase;" value="' + escapeHtml(p.ifsc || '') + '" /></div></label>' +
          '<label>Company UPI ID (For Invoice Payment QR)<input type="text" id="finProfUpi" class="input" placeholder="e.g. ktmenergy@hdfcbank" value="' + escapeHtml(p.upiId || '') + '" /></label>' +
          '<label>Invoice &amp; Receipt Prefixes<div style="display:flex;gap:6px;"><input type="text" id="finProfInvPre" class="input" placeholder="KTM/26-27/" value="' + escapeHtml(p.invoicePrefix || 'KTM/26-27/') + '" /><input type="text" id="finProfRcptPre" class="input" placeholder="RCPT/26-27/" value="' + escapeHtml(p.receiptPrefix || 'RCPT/26-27/') + '" /></div></label>' +
          '<label class="crm-span-2">Invoice Terms &amp; Conditions<textarea id="finProfTerms" class="input" rows="3">' + escapeHtml(p.terms || '') + '</textarea></label>' +
          '<div class="crm-span-2"><button type="submit" class="fin-btn fin-btn-primary">Save Organization GST &amp; Bank Settings</button></div>' +
        '</form>' +
      '</section>'
    );
  }

  /* ---------- Invoice Editor Modal & Auto-Split ---------- */
  function populateFinSourcePicker() {
    const sel = $('finInvSourcePicker');
    if (!sel) return;
    let html = '<option value="">— Select Proposal, CRM Deal or AMC Site to auto-fill —</option>';
    if (Array.isArray(allProposals) && allProposals.length) {
      html += '<optgroup label="Solar Quotations / Proposals">';
      allProposals.slice(0, 40).forEach((p) => {
        const lbl = (p.ref ? p.ref + ' · ' : '') + (p.customerName || p.title || 'Proposal') + (p.systemSizeKw ? ' (' + p.systemSizeKw + ' kWp)' : '');
        html += '<option value="proposal:' + escapeHtml(p.id) + '">' + escapeHtml(lbl) + '</option>';
      });
      html += '</optgroup>';
    }
    if (Array.isArray(crmState.leads) && crmState.leads.length) {
      html += '<optgroup label="Sales & CRM Enquiries / Deals">';
      crmState.leads.slice(0, 40).forEach((l) => {
        const lbl = (l.leadCode ? l.leadCode + ' · ' : '') + l.name + ' [' + l.stage + ']' + (l.capacityKw ? ' · ' + l.capacityKw + ' kWp' : '');
        html += '<option value="lead:' + escapeHtml(l.id) + '">' + escapeHtml(lbl) + '</option>';
      });
      html += '</optgroup>';
    }
    if (typeof amcSites !== 'undefined' && Array.isArray(amcSites) && amcSites.length) {
      html += '<optgroup label="AMC & O&M Sites">';
      amcSites.slice(0, 40).forEach((s) => {
        const lbl = (s.customerName || s.siteName || 'AMC Site') + (s.capacityKw ? ' (' + s.capacityKw + ' kWp)' : '');
        html += '<option value="amc:' + escapeHtml(s.id) + '">' + escapeHtml(lbl) + '</option>';
      });
      html += '</optgroup>';
    }
    sel.innerHTML = html;
  }

  function renderFinDraftLines() {
    const host = $('finInvLinesHost');
    const totalsEl = $('finInvLiveTotals');
    if (!host || !totalsEl) return;
    if (!finState.draftLines.length) {
      finState.draftLines = finBuildPresetLines('solar_composite_8_9', 0, 0);
    }
    host.innerHTML = finState.draftLines.map((ln, idx) => (
      '<div class="fin-line-row" data-fin-line-idx="' + idx + '">' +
        '<input type="text" class="input" data-fin-lf="description" placeholder="Item / Service Description" value="' + escapeHtml(ln.description || '') + '" />' +
        '<input type="text" class="input" data-fin-lf="hsn" placeholder="HSN/SAC" value="' + escapeHtml(ln.hsn || '85414300') + '" />' +
        '<input type="number" class="input" data-fin-lf="qty" min="0.01" step="0.01" placeholder="Qty" value="' + escapeHtml(String(ln.qty != null ? ln.qty : 1)) + '" />' +
        '<input type="text" class="input" data-fin-lf="unit" placeholder="Unit" value="' + escapeHtml(ln.unit || 'Set') + '" />' +
        '<input type="number" class="input" data-fin-lf="rate" min="0" step="0.01" placeholder="Rate (Ex-GST ₹)" value="' + escapeHtml(String(ln.rate != null ? ln.rate : 0)) + '" />' +
        '<select class="input" data-fin-lf="gstRate">' +
          [0, 5, 12, 18, 28].map((r) => '<option value="' + r + '"' + (Number(ln.gstRate) === r ? ' selected' : '') + '>' + r + '% GST</option>').join('') +
        '</select>' +
        '<button type="button" class="fin-line-del" data-fin-del-line="' + idx + '" title="Remove line">&times;</button>' +
      '</div>'
    )).join('');
    updateFinDraftLiveTotals();
  }

  function updateFinDraftLiveTotals() {
    const totalsEl = $('finInvLiveTotals');
    if (!totalsEl) return;
    const pos = ($('finInvState') && $('finInvState').value) || '27 - Maharashtra';
    const math = finComputeDraftMath(finState.draftLines, pos);
    const effPct = math.subtotal > 0 ? ((math.gstTotal / math.subtotal) * 100).toFixed(2) : '0.00';
    const taxText = math.supplyType === 'inter'
      ? ('IGST: <strong>' + fmtInrExact(math.igstTotal) + '</strong>')
      : ('CGST: <strong>' + fmtInrExact(math.cgstTotal) + '</strong> + SGST: <strong>' + fmtInrExact(math.sgstTotal) + '</strong>');
    totalsEl.innerHTML =
      '<div>Taxable: <strong>' + fmtInrExact(math.subtotal) + '</strong> · ' + taxText + ' <span style="color:var(--muted)">(Eff. ' + effPct + '% GST)</span></div>' +
      '<div style="font-size:14px;">Grand Total: <strong style="color:#ea580c;">' + fmtInrFull(math.grandTotal) + '</strong></div>';
  }

  function openFinInvoiceModal(existingInv, defaultDocType) {
    populateFinSourcePicker();
    const today = new Date().toISOString().slice(0, 10);
    const dueDefault = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);

    if (existingInv) {
      $('finInvDlgTitle').textContent = 'Edit ' + existingInv.invoiceNumber;
      $('finInvEditId').value = existingInv.id;
      $('finInvDocType').value = existingInv.docType || 'Tax Invoice';
      $('finInvPreset').value = existingInv.gstScheme || 'custom';
      $('finInvCustomer').value = existingInv.customerName || '';
      $('finInvCompany').value = existingInv.customerCompany || '';
      $('finInvGstin').value = existingInv.customerGstin || '';
      $('finInvState').value = existingInv.placeOfSupply || '27 - Maharashtra';
      $('finInvPhone').value = existingInv.customerPhone || '';
      $('finInvEmail').value = existingInv.customerEmail || '';
      $('finInvIssueDate').value = existingInv.issueDate || today;
      $('finInvDueDate').value = existingInv.dueDate || dueDefault;
      $('finInvKw').value = existingInv.capacityKw || '';
      $('finInvQuickBase').value = existingInv.subtotal || '';
      $('finInvAddress').value = existingInv.customerAddress || '';
      $('finInvNotes').value = existingInv.notes || '';
      if ($('finInvInitPaidWrap')) $('finInvInitPaidWrap').hidden = true;
      if ($('finInvInitModeWrap')) $('finInvInitModeWrap').hidden = true;
      finState.draftLines = Array.isArray(existingInv.items) && existingInv.items.length
        ? existingInv.items.map((x) => Object.assign({}, x))
        : finBuildPresetLines('solar_composite_8_9', existingInv.subtotal || 0, existingInv.capacityKw || 0);
    } else {
      const docType = defaultDocType || 'Tax Invoice';
      $('finInvDlgTitle').textContent = 'Create ' + docType;
      $('finInvEditId').value = '';
      $('finInvDocType').value = docType;
      $('finInvPreset').value = docType === 'AMC Invoice' ? 'service_18' : 'solar_composite_8_9';
      $('finInvCustomer').value = '';
      $('finInvCompany').value = '';
      $('finInvGstin').value = '';
      $('finInvState').value = '27 - Maharashtra';
      $('finInvPhone').value = '';
      $('finInvEmail').value = '';
      $('finInvIssueDate').value = today;
      $('finInvDueDate').value = dueDefault;
      $('finInvKw').value = '';
      $('finInvQuickBase').value = '';
      $('finInvAddress').value = '';
      $('finInvInitialPaid').value = '0';
      $('finInvInitialUtr').value = '';
      $('finInvNotes').value = 'Solar Rooftop Turnkey EPC — Warranty & MSEDCL Net-Metering as per KTM Quotation.';
      if ($('finInvInitPaidWrap')) $('finInvInitPaidWrap').hidden = (docType === 'Proforma Invoice');
      if ($('finInvInitModeWrap')) $('finInvInitModeWrap').hidden = (docType === 'Proforma Invoice');
      finState.draftLines = finBuildPresetLines($('finInvPreset').value, 0, 0);
    }
    $('finInvSourcePicker').dataset.linkedProposalId = (existingInv && existingInv.linkedProposalId) || '';
    $('finInvSourcePicker').dataset.linkedLeadId = (existingInv && existingInv.linkedLeadId) || '';
    $('finInvSourcePicker').dataset.linkedAmcId = (existingInv && existingInv.linkedAmcId) || '';
    renderFinDraftLines();
    openDlg('finInvoiceDialog');
  }

  function applyFinSourceSelection(val) {
    const [kind, id] = String(val || '').split(':');
    if (!kind || !id) return;
    $('finInvSourcePicker').dataset.linkedProposalId = '';
    $('finInvSourcePicker').dataset.linkedLeadId = '';
    $('finInvSourcePicker').dataset.linkedAmcId = '';

    if (kind === 'proposal') {
      const p = (allProposals || []).find((x) => String(x.id) === id);
      if (!p) return;
      $('finInvSourcePicker').dataset.linkedProposalId = p.id;
      $('finInvCustomer').value = p.customerName || p.title || '';
      $('finInvPhone').value = p.customerPhone || '';
      $('finInvEmail').value = p.customerEmail || '';
      $('finInvAddress').value = p.location || '';
      const kw = Number(p.systemSizeKw) || 0;
      if (kw > 0) $('finInvKw').value = String(kw);
      const gross = Number(p.totalValue || p.quotedPrice || 0);
      const base = gross > 0 ? Math.round((gross / 1.089) * 100) / 100 : (kw > 0 ? kw * 52000 : 0);
      $('finInvQuickBase').value = base > 0 ? String(Math.round(base)) : '';
      $('finInvPreset').value = 'solar_composite_8_9';
      finState.draftLines = finBuildPresetLines('solar_composite_8_9', base, kw);
      renderFinDraftLines();
    } else if (kind === 'lead') {
      const l = (crmState.leads || []).find((x) => String(x.id) === id);
      if (!l) return;
      openFinInvoiceFromLead(l, true);
    } else if (kind === 'amc') {
      const s = (typeof amcSites !== 'undefined' && Array.isArray(amcSites)) ? amcSites.find((x) => String(x.id) === id) : null;
      if (!s) return;
      $('finInvSourcePicker').dataset.linkedAmcId = s.id;
      $('finInvDocType').value = 'AMC Invoice';
      $('finInvPreset').value = 'service_18';
      $('finInvCustomer').value = s.customerName || s.siteName || '';
      $('finInvPhone').value = s.phone || '';
      $('finInvAddress').value = s.location || s.city || '';
      const kw = Number(s.capacityKw) || 0;
      if (kw > 0) $('finInvKw').value = String(kw);
      const base = Number(s.contractValue) || (kw > 0 ? Math.round(kw * 1800) : 15000);
      $('finInvQuickBase').value = String(base);
      finState.draftLines = finBuildPresetLines('service_18', base, kw);
      renderFinDraftLines();
    }
  }

  function openFinInvoiceFromLead(lead, alreadyOpen) {
    if (!alreadyOpen) openFinInvoiceModal(null, 'Tax Invoice');
    $('finInvSourcePicker').dataset.linkedLeadId = lead.id || '';
    $('finInvSourcePicker').dataset.linkedProposalId = lead.linkedProposalId || '';
    $('finInvCustomer').value = lead.name || '';
    $('finInvCompany').value = lead.company || '';
    $('finInvPhone').value = lead.phone || '';
    $('finInvEmail').value = lead.email || '';
    $('finInvAddress').value = crmLeadPlace(lead);
    const kw = Number(lead.capacityKw) || 0;
    if (kw > 0) $('finInvKw').value = String(kw);
    const estGross = Number(lead.estimatedValue) || (kw > 0 ? kw * 55000 : 0);
    const base = estGross > 0 ? Math.round(estGross / 1.089) : 0;
    $('finInvQuickBase').value = base > 0 ? String(base) : '';
    $('finInvPreset').value = 'solar_composite_8_9';
    finState.draftLines = finBuildPresetLines('solar_composite_8_9', base, kw);
    renderFinDraftLines();
  }

  function openFinPaymentModal(invoiceId) {
    const sel = $('finPayInvoiceId');
    if (!sel) return;
    const payable = finState.invoices.filter((i) => i.docType !== 'Proforma Invoice' && i.status !== 'Cancelled');
    if (!payable.length) {
      toast('Create a GST Tax Invoice first before recording a payment receipt', 'err');
      return;
    }
    sel.innerHTML = payable.map((i) => (
      '<option value="' + escapeHtml(i.id) + '"' + (i.id === invoiceId ? ' selected' : '') + '>' +
        escapeHtml(i.invoiceNumber + ' · ' + i.customerName + ' (Balance: ' + fmtInrFull(i.balanceDue) + ')') +
      '</option>'
    )).join('');
    const chosen = payable.find((i) => i.id === invoiceId) || payable[0];
    const nextMs = Array.isArray(chosen.milestones) ? chosen.milestones.find((m) => m.status !== 'Paid') : null;
    $('finPayAmount').value = String(Math.max(0, Math.round(Number(chosen.balanceDue) || 0)));
    $('finPayDate').value = new Date().toISOString().slice(0, 10);
    if (nextMs && $('finPayMilestone')) {
      const matchOpt = [...$('finPayMilestone').options].find((o) => o.value.slice(0, 4) === String(nextMs.label || '').slice(0, 4));
      if (matchOpt) $('finPayMilestone').value = matchOpt.value;
    }
    $('finPayUtr').value = '';
    $('finPayBank').value = (finState.profile && finState.profile.bankName) || 'HDFC Bank Current A/c';
    $('finPayNotes').value = '';
    openDlg('finPaymentDialog');
  }

  /* ==========================================================================
     BRANDED KTM ENERGY EXPERTS A4 PRINTABLE DOCUMENTS (LOGO + GST BREAKUP)
     ========================================================================== */
  function renderKtmDocHeader(badgeText, docNo, dateLinesHtml) {
    const p = finState.profile || FIN_DEFAULT_SELLER;
    return (
      '<div class="fin-doc-banner">' +
        '<div class="fin-doc-brand">' +
          '<div class="fin-doc-logo-box"><img src="/assets/images/ktm-logo-light.png" alt="KTM Energy Experts" /></div>' +
          '<div class="fin-doc-company">' +
            '<h2>' + escapeHtml(p.companyName || 'KTM Energy Experts') + '</h2>' +
            '<p>' + escapeHtml(p.tagline || 'Solar Rooftop EPC · O&M · Clean Energy Solutions') + '</p>' +
            '<p>' + escapeHtml(p.address || 'Pune, Maharashtra, India') +
              (p.phone ? ' · Tel: ' + escapeHtml(p.phone) : '') +
              (p.email ? ' · ' + escapeHtml(p.email) : '') + '</p>' +
            '<p><strong>GSTIN: ' + escapeHtml(p.gstin || '27AAFCK0000A1Z5') + '</strong> · State: ' + escapeHtml(p.stateCode || '27 - Maharashtra') +
              (p.pan ? ' · PAN: ' + escapeHtml(p.pan) : '') + '</p>' +
          '</div>' +
        '</div>' +
        '<div class="fin-doc-title-box">' +
          '<span class="fin-doc-badge">' + escapeHtml(badgeText) + '</span>' +
          '<div class="fin-doc-number">' + escapeHtml(docNo) + '</div>' +
          '<div style="font-size:10.5px;color:#475569;">' + dateLinesHtml + '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function openFinPrintInvoice(invId) {
    const inv = finState.invoices.find((i) => i.id === invId);
    if (!inv) return;
    const p = finState.profile || FIN_DEFAULT_SELLER;
    const isInter = inv.supplyType === 'inter';
    const items = Array.isArray(inv.items) ? inv.items : [];

    // Group HSN/SAC tax summary (standard Indian Tally / Zoho Books GST table)
    const hsnMap = new Map();
    items.forEach((it) => {
      const key = (it.hsn || '85414300') + '|' + Number(it.gstRate || 0);
      const cur = hsnMap.get(key) || { hsn: it.hsn || '85414300', gstRate: Number(it.gstRate || 0), taxable: 0, cgst: 0, sgst: 0, igst: 0, taxTotal: 0 };
      cur.taxable += Number(it.taxable) || 0;
      cur.cgst += Number(it.cgst) || 0;
      cur.sgst += Number(it.sgst) || 0;
      cur.igst += Number(it.igst) || 0;
      cur.taxTotal += (Number(it.cgst) || 0) + (Number(it.sgst) || 0) + (Number(it.igst) || 0);
      hsnMap.set(key, cur);
    });

    const upiUri = p.upiId
      ? ('upi://pay?pa=' + encodeURIComponent(p.upiId) + '&pn=' + encodeURIComponent(p.companyName || 'KTM Energy Experts') + '&am=' + encodeURIComponent(String(Math.max(0, Number(inv.balanceDue) || Number(inv.grandTotal) || 0))) + '&cu=INR&tn=' + encodeURIComponent(inv.invoiceNumber))
      : '';

    const sheet = $('finPrintableSheet');
    if (!sheet) return;
    $('finPrintDlgTitle').textContent = inv.docType + ' · ' + inv.invoiceNumber;

    const waBtn = $('finPrintWhatsAppBtn');
    if (waBtn) {
      const digits = String(inv.customerPhone || '').replace(/\D/g, '');
      if (digits.length >= 10) {
        const waPhone = digits.length === 10 ? ('91' + digits) : digits;
        const msg = 'Namaste ' + inv.customerName + ',\nSharing your ' + inv.docType + ' *' + inv.invoiceNumber + '* from *' + (p.companyName || 'KTM Energy Experts') + '*.\nTotal Amount: *' + fmtInrFull(inv.grandTotal) + '*\nPaid: ' + fmtInrFull(inv.amountPaid) + ' | Balance Due: *' + fmtInrFull(inv.balanceDue) + '*' + (p.upiId ? '\nPay via UPI: ' + p.upiId : '');
        waBtn.href = 'https://wa.me/' + waPhone + '?text=' + encodeURIComponent(msg);
        waBtn.hidden = false;
      } else {
        waBtn.hidden = true;
      }
    }

    sheet.innerHTML =
      renderKtmDocHeader(
        inv.docType || 'TAX INVOICE',
        inv.invoiceNumber,
        'Date: <strong>' + escapeHtml(inv.issueDate || '—') + '</strong> · Due: <strong>' + escapeHtml(inv.dueDate || '—') + '</strong>' +
        (inv.capacityKw > 0 ? '<br>Solar Plant Size: <strong>' + escapeHtml(String(inv.capacityKw)) + ' kWp</strong>' : '')
      ) +

      '<div class="fin-doc-party-grid">' +
        '<div class="fin-doc-box">' +
          '<div class="fin-doc-box-label">Billed To (Buyer / Customer)</div>' +
          '<strong style="font-size:13px;color:#0f172a;">' + escapeHtml(inv.customerName) + '</strong>' +
          (inv.customerCompany ? '<div><strong>' + escapeHtml(inv.customerCompany) + '</strong></div>' : '') +
          (inv.customerAddress ? '<div style="color:#334155;">' + escapeHtml(inv.customerAddress) + '</div>' : '') +
          '<div style="margin-top:4px;color:#334155;">' +
            (inv.customerPhone ? 'Phone: ' + escapeHtml(inv.customerPhone) + ' · ' : '') +
            '<strong>GSTIN: ' + escapeHtml(inv.customerGstin || 'Unregistered (B2C)') + '</strong>' +
          '</div>' +
        '</div>' +
        '<div class="fin-doc-box">' +
          '<div class="fin-doc-box-label">GST Supply &amp; Project Metadata</div>' +
          '<div>Place of Supply: <strong>' + escapeHtml(inv.placeOfSupply || '27 - Maharashtra') + '</strong></div>' +
          '<div>Tax Type: <strong>' + (isInter ? 'Inter-State (IGST)' : 'Intra-State (CGST + SGST)') + '</strong></div>' +
          '<div>Reverse Charge: <strong>No</strong></div>' +
          '<div>Payment Status: <strong>' + escapeHtml(inv.status) + '</strong></div>' +
        '</div>' +
      '</div>' +

      '<table class="fin-doc-table">' +
        '<thead><tr>' +
          '<th style="width:28px;">#</th>' +
          '<th>Description of Solar Goods / EPC Services</th>' +
          '<th style="width:74px;">HSN/SAC</th>' +
          '<th class="fin-doc-num" style="width:58px;">Qty</th>' +
          '<th class="fin-doc-num" style="width:88px;">Rate</th>' +
          '<th class="fin-doc-num" style="width:92px;">Taxable</th>' +
          (isInter
            ? '<th class="fin-doc-num" style="width:88px;">IGST</th>'
            : '<th class="fin-doc-num" style="width:76px;">CGST</th><th class="fin-doc-num" style="width:76px;">SGST</th>') +
          '<th class="fin-doc-num" style="width:96px;">Total</th>' +
        '</tr></thead>' +
        '<tbody>' +
          items.map((it, i) => {
            const halfR = (Number(it.gstRate) || 0) / 2;
            return '<tr>' +
              '<td>' + (i + 1) + '</td>' +
              '<td><strong>' + escapeHtml(it.description) + '</strong></td>' +
              '<td>' + escapeHtml(it.hsn || '85414300') + '</td>' +
              '<td class="fin-doc-num">' + escapeHtml(String(it.qty)) + ' ' + escapeHtml(it.unit || '') + '</td>' +
              '<td class="fin-doc-num">' + fmtInrExact(it.rate) + '</td>' +
              '<td class="fin-doc-num">' + fmtInrExact(it.taxable) + '</td>' +
              (isInter
                ? '<td class="fin-doc-num">' + fmtInrExact(it.igst) + '<br><small style="color:#64748b">(' + it.gstRate + '%)</small></td>'
                : '<td class="fin-doc-num">' + fmtInrExact(it.cgst) + '<br><small style="color:#64748b">(' + halfR + '%)</small></td>' +
                  '<td class="fin-doc-num">' + fmtInrExact(it.sgst) + '<br><small style="color:#64748b">(' + halfR + '%)</small></td>') +
              '<td class="fin-doc-num"><strong>' + fmtInrExact(it.total) + '</strong></td>' +
            '</tr>';
          }).join('') +
        '</tbody>' +
      '</table>' +

      '<div class="fin-doc-summary-grid">' +
        '<div style="display:flex;flex-direction:column;gap:10px;">' +
          '<div class="fin-doc-box">' +
            '<div class="fin-doc-box-label">Total Invoice Amount in Words</div>' +
            '<strong style="color:#0c1e30;">' + escapeHtml(finNumberToIndianWords(inv.grandTotal)) + '</strong>' +
          '</div>' +
          '<div class="fin-doc-box">' +
            '<div class="fin-doc-box-label">Company Bank NEFT / RTGS &amp; UPI Payment Details</div>' +
            '<div>Bank: <strong>' + escapeHtml(p.bankName || 'HDFC Bank') + '</strong>' + (p.branch ? ' (' + escapeHtml(p.branch) + ')' : '') + '</div>' +
            '<div>Account Name: <strong>' + escapeHtml(p.accountName || p.companyName || 'KTM Energy Experts') + '</strong></div>' +
            (p.accountNo ? '<div>A/c No: <strong>' + escapeHtml(p.accountNo) + '</strong> · IFSC: <strong>' + escapeHtml(p.ifsc || '') + '</strong></div>' : '<div><small style="color:#64748b;">Set Current A/c No. &amp; IFSC in Finance → Billing Profile</small></div>') +
            (p.upiId ? '<div style="margin-top:3px;">UPI ID: <strong style="color:#ea580c;">' + escapeHtml(p.upiId) + '</strong>' + (upiUri ? ' · <a href="' + escapeHtml(upiUri) + '" style="color:#2563eb;">Pay via UPI App</a>' : '') + '</div>' : '') +
          '</div>' +
        '</div>' +

        '<div>' +
          '<table class="fin-doc-totals-table">' +
            '<tr><td>Taxable Value</td><td class="fin-doc-num"><strong>' + fmtInrExact(inv.subtotal) + '</strong></td></tr>' +
            (isInter
              ? '<tr><td>IGST Total</td><td class="fin-doc-num">' + fmtInrExact(inv.igstTotal) + '</td></tr>'
              : '<tr><td>CGST Total</td><td class="fin-doc-num">' + fmtInrExact(inv.cgstTotal) + '</td></tr>' +
                '<tr><td>SGST Total</td><td class="fin-doc-num">' + fmtInrExact(inv.sgstTotal) + '</td></tr>') +
            (inv.roundOff ? '<tr><td>Round Off</td><td class="fin-doc-num">' + (inv.roundOff > 0 ? '+' : '') + inv.roundOff.toFixed(2) + '</td></tr>' : '') +
            '<tr class="grand-row"><td>GRAND TOTAL (INR)</td><td class="fin-doc-num">' + fmtInrFull(inv.grandTotal) + '</td></tr>' +
            '<tr><td style="color:#059669;font-weight:700;">Amount Received</td><td class="fin-doc-num" style="color:#059669;font-weight:700;">' + fmtInrFull(inv.amountPaid) + '</td></tr>' +
            '<tr><td style="color:#dc2626;font-weight:800;">Balance Due</td><td class="fin-doc-num" style="color:#dc2626;font-weight:800;">' + fmtInrFull(inv.balanceDue) + '</td></tr>' +
          '</table>' +
        '</div>' +
      '</div>' +

      '<div style="margin-top:12px;">' +
        '<div class="fin-doc-box-label">HSN / SAC Tax Breakup Summary</div>' +
        '<table class="fin-doc-table" style="margin:4px 0 10px;">' +
          '<thead><tr><th>HSN / SAC</th><th class="fin-doc-num">GST %</th><th class="fin-doc-num">Taxable Value</th>' +
            (isInter ? '<th class="fin-doc-num">IGST Amt</th>' : '<th class="fin-doc-num">CGST Amt</th><th class="fin-doc-num">SGST Amt</th>') +
            '<th class="fin-doc-num">Total Tax</th></tr></thead>' +
          '<tbody>' +
            [...hsnMap.values()].map((h) => (
              '<tr><td><strong>' + escapeHtml(h.hsn) + '</strong></td><td class="fin-doc-num">' + h.gstRate + '%</td><td class="fin-doc-num">' + fmtInrExact(h.taxable) + '</td>' +
              (isInter ? '<td class="fin-doc-num">' + fmtInrExact(h.igst) + '</td>' : '<td class="fin-doc-num">' + fmtInrExact(h.cgst) + '</td><td class="fin-doc-num">' + fmtInrExact(h.sgst) + '</td>') +
              '<td class="fin-doc-num"><strong>' + fmtInrExact(h.taxTotal) + '</strong></td></tr>'
            )).join('') +
          '</tbody>' +
        '</table>' +
      '</div>' +

      '<div class="fin-doc-sign-row">' +
        '<div style="max-width:62%;font-size:10px;color:#475569;white-space:pre-line;">' +
          '<strong style="color:#0f172a;">Terms &amp; Notes:</strong>\n' +
          escapeHtml((inv.notes ? inv.notes + '\n' : '') + (p.terms || '')) +
        '</div>' +
        '<div style="text-align:right;min-width:190px;">' +
          '<div style="font-size:11px;font-weight:700;color:#0c1e30;margin-bottom:34px;">For ' + escapeHtml(p.companyName || 'KTM Energy Experts') + '</div>' +
          '<div style="border-top:1px solid #94a3b8;padding-top:4px;font-size:10.5px;color:#475569;">Authorized Signatory</div>' +
        '</div>' +
      '</div>';

    openDlg('finPrintDialog');
  }

  function openFinPrintReceipt(payId) {
    const pay = finState.payments.find((x) => x.id === payId);
    if (!pay) return;
    const inv = finState.invoices.find((i) => i.id === pay.invoiceId);
    const p = finState.profile || FIN_DEFAULT_SELLER;
    const sheet = $('finPrintableSheet');
    if (!sheet) return;
    $('finPrintDlgTitle').textContent = 'Payment Receipt · ' + pay.receiptNumber;
    if ($('finPrintWhatsAppBtn')) $('finPrintWhatsAppBtn').hidden = true;

    sheet.innerHTML =
      renderKtmDocHeader(
        'PAYMENT RECEIPT',
        pay.receiptNumber,
        'Receipt Date: <strong>' + escapeHtml(pay.paymentDate) + '</strong><br>Mode: <strong>' + escapeHtml(pay.paymentMode) + '</strong>'
      ) +
      '<div class="fin-doc-box" style="margin:18px 0;padding:18px 20px;">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;padding-bottom:12px;border-bottom:1px dashed #cbd5e1;">' +
          '<div><div class="fin-doc-box-label">Received With Thanks From</div><strong style="font-size:15px;color:#0c1e30;">' + escapeHtml(pay.customerName || (inv && inv.customerName) || 'Valued Solar Customer') + '</strong></div>' +
          '<div style="text-align:right;"><div class="fin-doc-box-label">Amount Received</div><strong style="font-size:22px;color:#059669;">' + fmtInrFull(pay.amount) + '</strong></div>' +
        '</div>' +
        '<div style="margin-top:12px;display:grid;grid-template-columns:repeat(2,1fr);gap:10px;font-size:12px;">' +
          '<div><span style="color:#64748b;">Amount in Words:</span><br><strong>' + escapeHtml(finNumberToIndianWords(pay.amount)) + '</strong></div>' +
          '<div><span style="color:#64748b;">Applied Against GST Invoice:</span><br><strong>' + escapeHtml(pay.invoiceNumber || (inv && inv.invoiceNumber) || '—') + '</strong></div>' +
          '<div><span style="color:#64748b;">EPC Milestone Stage:</span><br><strong>' + escapeHtml(pay.milestoneLabel || 'Milestone Receipt') + '</strong></div>' +
          '<div><span style="color:#64748b;">UTR / Cheque / Ref No.:</span><br><strong>' + escapeHtml(pay.referenceNo || 'Recorded') + '</strong></div>' +
        '</div>' +
        (inv ? '<div style="margin-top:14px;padding-top:12px;border-top:1px solid #e2e8f0;display:flex;justify-content:space-between;font-size:12px;">' +
          '<span>Invoice Total: <strong>' + fmtInrFull(inv.grandTotal) + '</strong></span>' +
          '<span style="color:#059669;">Total Paid To Date: <strong>' + fmtInrFull(inv.amountPaid) + '</strong></span>' +
          '<span style="color:#dc2626;">Remaining Balance: <strong>' + fmtInrFull(inv.balanceDue) + '</strong></span>' +
        '</div>' : '') +
      '</div>' +
      '<div class="fin-doc-sign-row">' +
        '<div style="font-size:10.5px;color:#475569;">' + escapeHtml(pay.notes || 'Official computer-generated solar EPC payment receipt. Subject to realization of cheque/NEFT.') + '</div>' +
        '<div style="text-align:right;min-width:190px;">' +
          '<div style="font-size:11px;font-weight:700;color:#0c1e30;margin-bottom:32px;">For ' + escapeHtml(p.companyName || 'KTM Energy Experts') + '</div>' +
          '<div style="border-top:1px solid #94a3b8;padding-top:4px;font-size:10.5px;color:#475569;">Authorized Signatory</div>' +
        '</div>' +
      '</div>';

    openDlg('finPrintDialog');
  }

  function openFinPrintReport(kind) {
    const m = finComputeSummaryMetrics();
    const p = finState.profile || FIN_DEFAULT_SELLER;
    const sheet = $('finPrintableSheet');
    if (!sheet) return;
    if ($('finPrintWhatsAppBtn')) $('finPrintWhatsAppBtn').hidden = true;
    const genDate = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

    if (kind === 'gstr1') {
      $('finPrintDlgTitle').textContent = 'KTM GSTR-1 Outward Supplies Statement';
      const b2b = m.activeTaxInvoices.filter((i) => i.customerGstin && i.customerGstin.length >= 15);
      const b2c = m.activeTaxInvoices.filter((i) => !i.customerGstin || i.customerGstin.length < 15);
      sheet.innerHTML =
        renderKtmDocHeader('GSTR-1 TAX STATEMENT', 'FY 2026-27', 'Generated: <strong>' + escapeHtml(genDate) + '</strong>') +
        '<div class="fin-doc-party-grid">' +
          '<div class="fin-doc-box"><div class="fin-doc-box-label">B2B Registered Supplies (' + b2b.length + ' Invoices)</div><strong style="font-size:15px;">' + fmtInrFull(b2b.reduce((s, i) => s + (Number(i.grandTotal) || 0), 0)) + '</strong><div>Output GST: ' + fmtInrFull(b2b.reduce((s, i) => s + (Number(i.gstTotal) || 0), 0)) + '</div></div>' +
          '<div class="fin-doc-box"><div class="fin-doc-box-label">B2C Unregistered Supplies (' + b2c.length + ' Invoices)</div><strong style="font-size:15px;">' + fmtInrFull(b2c.reduce((s, i) => s + (Number(i.grandTotal) || 0), 0)) + '</strong><div>Output GST: ' + fmtInrFull(b2c.reduce((s, i) => s + (Number(i.gstTotal) || 0), 0)) + '</div></div>' +
        '</div>' +
        '<table class="fin-doc-table"><thead><tr><th>Invoice No.</th><th>Date</th><th>Customer &amp; GSTIN</th><th>Place of Supply</th><th class="fin-doc-num">Taxable</th><th class="fin-doc-num">CGST</th><th class="fin-doc-num">SGST</th><th class="fin-doc-num">IGST</th><th class="fin-doc-num">Total</th></tr></thead><tbody>' +
          (m.activeTaxInvoices.length
            ? m.activeTaxInvoices.map((i) => (
                '<tr><td><strong>' + escapeHtml(i.invoiceNumber) + '</strong></td><td>' + escapeHtml(i.issueDate) + '</td><td>' + escapeHtml(i.customerName) + '<br><small>' + escapeHtml(i.customerGstin || 'B2C') + '</small></td><td>' + escapeHtml(i.placeOfSupply) + '</td>' +
                '<td class="fin-doc-num">' + fmtInrExact(i.subtotal) + '</td><td class="fin-doc-num">' + fmtInrExact(i.cgstTotal) + '</td><td class="fin-doc-num">' + fmtInrExact(i.sgstTotal) + '</td><td class="fin-doc-num">' + fmtInrExact(i.igstTotal) + '</td><td class="fin-doc-num"><strong>' + fmtInrFull(i.grandTotal) + '</strong></td></tr>'
              )).join('')
            : '<tr><td colspan="9" style="text-align:center;">No outward GST tax invoices recorded in current period.</td></tr>') +
        '</tbody></table>' +
        '<div class="fin-doc-sign-row"><div style="font-size:10px;color:#475569;">Prepared from KTM Cloud GST Billing Ledger · Ready for CA / GSTR-1 Verification.</div><div style="text-align:right;"><strong>For ' + escapeHtml(p.companyName || 'KTM Energy Experts') + '</strong></div></div>';
    } else if (kind === 'aging') {
      $('finPrintDlgTitle').textContent = 'KTM Customer Receivables & Milestone Aging Statement';
      const dueList = m.activeTaxInvoices.filter((i) => (Number(i.balanceDue) || 0) > 0.5);
      sheet.innerHTML =
        renderKtmDocHeader('RECEIVABLES AGING', 'AS OF ' + genDate.toUpperCase(), 'Open Receivables: <strong>' + fmtInrFull(m.totalReceivable) + '</strong>') +
        '<table class="fin-doc-table"><thead><tr><th>Invoice No.</th><th>Customer</th><th>Due Date</th><th class="fin-doc-num">Invoice Total</th><th class="fin-doc-num">Paid</th><th class="fin-doc-num">Balance Due</th><th>Status</th></tr></thead><tbody>' +
          (dueList.length
            ? dueList.map((i) => (
                '<tr><td><strong>' + escapeHtml(i.invoiceNumber) + '</strong></td><td>' + escapeHtml(i.customerName) + (i.customerPhone ? '<br><small>' + escapeHtml(i.customerPhone) + '</small>' : '') + '</td><td>' + escapeHtml(i.dueDate || '—') + '</td>' +
                '<td class="fin-doc-num">' + fmtInrFull(i.grandTotal) + '</td><td class="fin-doc-num">' + fmtInrFull(i.amountPaid) + '</td><td class="fin-doc-num"><strong>' + fmtInrFull(i.balanceDue) + '</strong></td><td><strong>' + escapeHtml(i.status) + '</strong></td></tr>'
              )).join('')
            : '<tr><td colspan="7" style="text-align:center;">All customer invoices are 100% collected — Zero pending receivables.</td></tr>') +
        '</tbody></table>' +
        '<div class="fin-doc-sign-row"><div style="font-size:10px;color:#475569;">KTM Energy Experts — Accounts &amp; Project Milestone Control</div><div style="text-align:right;"><strong>For ' + escapeHtml(p.companyName || 'KTM Energy Experts') + '</strong></div></div>';
    } else {
      $('finPrintDlgTitle').textContent = 'KTM Executive Financial & GST Summary Report';
      sheet.innerHTML =
        renderKtmDocHeader('EXECUTIVE GST REPORT', 'FY 2026-27', 'Report Date: <strong>' + escapeHtml(genDate) + '</strong>') +
        '<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:16px 0;">' +
          '<div class="fin-doc-box"><div class="fin-doc-box-label">Gross GST Billed</div><strong style="font-size:15px;">' + fmtInrFull(m.totalBilled) + '</strong></div>' +
          '<div class="fin-doc-box"><div class="fin-doc-box-label">Total Collected</div><strong style="font-size:15px;color:#059669;">' + fmtInrFull(m.totalCollected) + '</strong></div>' +
          '<div class="fin-doc-box"><div class="fin-doc-box-label">Receivables Due</div><strong style="font-size:15px;color:#ea580c;">' + fmtInrFull(m.totalReceivable) + '</strong></div>' +
          '<div class="fin-doc-box"><div class="fin-doc-box-label">Net GST Payable</div><strong style="font-size:15px;color:#2563eb;">' + fmtInrFull(m.netGstPayable) + '</strong></div>' +
        '</div>' +
        '<div class="fin-doc-party-grid">' +
          '<div class="fin-doc-box"><div class="fin-doc-box-label">GST Output vs Input ITC Reconciliation</div>' +
            '<div>Taxable EPC Turnover: <strong>' + fmtInrFull(m.totalTaxable) + '</strong></div>' +
            '<div>Output GST (CGST + SGST + IGST): <strong>' + fmtInrFull(m.outputGst) + '</strong></div>' +
            '<div>Less: Vendor Input Tax Credit (ITC): <strong>' + fmtInrFull(m.inputItc) + '</strong></div>' +
            '<div style="margin-top:4px;padding-top:4px;border-top:1px solid #cbd5e1;">Net Electronic Cash GST Liability: <strong>' + fmtInrFull(m.netGstPayable) + '</strong></div>' +
          '</div>' +
          '<div class="fin-doc-box"><div class="fin-doc-box-label">Solar EPC Billing Portfolio</div>' +
            '<div>Total Tax Invoices: <strong>' + m.activeTaxInvoices.length + '</strong> (' + m.totalKw.toFixed(1) + ' kWp)</div>' +
            '<div>Active Proforma Pipeline: <strong>' + fmtInrFull(m.proformaValue) + '</strong> (' + m.proformas.length + ')</div>' +
            '<div>Logged Vendor Purchases: <strong>' + fmtInrFull(m.totalPurchases) + '</strong> (' + finState.expenses.length + ' bills)</div>' +
            '<div>Collection Efficiency: <strong>' + m.collectionPct + '%</strong></div>' +
          '</div>' +
        '</div>' +
        '<table class="fin-doc-table"><thead><tr><th>Invoice No.</th><th>Date</th><th>Customer</th><th class="fin-doc-num">kWp</th><th class="fin-doc-num">Grand Total</th><th class="fin-doc-num">Collected</th><th class="fin-doc-num">Balance</th><th>Status</th></tr></thead><tbody>' +
          (finState.invoices.length
            ? finState.invoices.slice(0, 25).map((i) => (
                '<tr><td><strong>' + escapeHtml(i.invoiceNumber) + '</strong></td><td>' + escapeHtml(i.issueDate) + '</td><td>' + escapeHtml(i.customerName) + '</td><td class="fin-doc-num">' + (i.capacityKw || '—') + '</td>' +
                '<td class="fin-doc-num">' + fmtInrFull(i.grandTotal) + '</td><td class="fin-doc-num">' + fmtInrFull(i.amountPaid) + '</td><td class="fin-doc-num">' + fmtInrFull(i.balanceDue) + '</td><td>' + escapeHtml(i.status) + '</td></tr>'
              )).join('')
            : '<tr><td colspan="8" style="text-align:center;">No invoices generated yet.</td></tr>') +
        '</tbody></table>' +
        '<div class="fin-doc-sign-row"><div style="font-size:10px;color:#475569;">Official KTM Energy Experts Financial &amp; GST Summary Report · Generated from https://cloud.ktmenergyexperts.co.in</div><div style="text-align:right;"><strong>For ' + escapeHtml(p.companyName || 'KTM Energy Experts') + '</strong></div></div>';
    }
    openDlg('finPrintDialog');
  }

  function exportFinanceCsv(kind) {
    let rows = [];
    let filename = 'ktm-gst-export.csv';
    if (kind === 'payments') {
      filename = 'ktm-payment-receipts.csv';
      rows = [['Receipt No', 'Date', 'Customer', 'Invoice No', 'Milestone Stage', 'Mode', 'UTR / Reference', 'Amount (INR)']];
      finState.payments.forEach((p) => {
        rows.push([p.receiptNumber, p.paymentDate, p.customerName, p.invoiceNumber, p.milestoneLabel, p.paymentMode, p.referenceNo, p.amount]);
      });
    } else if (kind === 'gstr1') {
      filename = 'ktm-gstr1-outward-supplies.csv';
      rows = [['GSTIN/UIN of Recipient', 'Receiver Name', 'Invoice Number', 'Invoice Date', 'Invoice Value', 'Place Of Supply', 'Reverse Charge', 'Invoice Type', 'Taxable Value', 'CGST', 'SGST', 'IGST']];
      finState.invoices.filter((i) => i.docType !== 'Proforma Invoice' && i.status !== 'Cancelled').forEach((i) => {
        rows.push([i.customerGstin || 'URP', i.customerName, i.invoiceNumber, i.issueDate, i.grandTotal, i.placeOfSupply, 'N', 'Regular', i.subtotal, i.cgstTotal, i.sgstTotal, i.igstTotal]);
      });
    } else {
      filename = 'ktm-gst-invoices.csv';
      rows = [['Invoice No', 'Type', 'Date', 'Due Date', 'Customer', 'GSTIN', 'Place of Supply', 'Plant kWp', 'Taxable', 'CGST', 'SGST', 'IGST', 'Grand Total', 'Paid', 'Balance Due', 'Status']];
      finState.invoices.forEach((i) => {
        rows.push([i.invoiceNumber, i.docType, i.issueDate, i.dueDate, i.customerName, i.customerGstin, i.placeOfSupply, i.capacityKw, i.subtotal, i.cgstTotal, i.sgstTotal, i.igstTotal, i.grandTotal, i.amountPaid, i.balanceDue, i.status]);
      });
    }
    const csv = '\uFEFF' + rows.map((r) => r.map((c) => '"' + String(c == null ? '' : c).replace(/"/g, '""') + '"').join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 250);
    toast('Downloaded ' + filename, 'ok');
  }

  function bindFinanceGlobalEvents() {
    if (finState.eventsBound) return;
    finState.eventsBound = true;

    const root = $('finOsRoot');
    if (root) {
      root.addEventListener('click', async (e) => {
        const tabBtn = e.target.closest('[data-fin-tab]');
        if (tabBtn) {
          finState.tab = tabBtn.getAttribute('data-fin-tab') || 'overview';
          renderFinanceWorkspace();
          return;
        }
        const newInvBtn = e.target.closest('[data-fin-new-inv]');
        if (newInvBtn) {
          openFinInvoiceModal(null, newInvBtn.getAttribute('data-fin-new-inv') || 'Tax Invoice');
          return;
        }
        const billSrcBtn = e.target.closest('[data-fin-bill-source]');
        if (billSrcBtn) {
          openFinInvoiceModal(null, 'Tax Invoice');
          applyFinSourceSelection(billSrcBtn.getAttribute('data-fin-bill-source'));
          return;
        }
        const printInvBtn = e.target.closest('[data-fin-print-inv]');
        if (printInvBtn) {
          openFinPrintInvoice(printInvBtn.getAttribute('data-fin-print-inv'));
          return;
        }
        const openPayBtn = e.target.closest('[data-fin-open-pay]');
        if (openPayBtn) {
          openFinPaymentModal(openPayBtn.getAttribute('data-fin-open-pay') || '');
          return;
        }
        const editInvBtn = e.target.closest('[data-fin-edit-inv]');
        if (editInvBtn) {
          const inv = finState.invoices.find((i) => i.id === editInvBtn.getAttribute('data-fin-edit-inv'));
          if (inv) openFinInvoiceModal(inv);
          return;
        }
        const convTaxBtn = e.target.closest('[data-fin-convert-tax]');
        if (convTaxBtn) {
          const invId = convTaxBtn.getAttribute('data-fin-convert-tax');
          try {
            if (!finState.fallbackLocal) {
              await api.updateFinanceInvoice(invId, { convertProformaToTax: true });
              await refreshFinancePanel(true);
            } else {
              const inv = finState.invoices.find((i) => i.id === invId);
              if (inv) {
                inv.docType = 'Tax Invoice';
                inv.invoiceNumber = (finState.profile.invoicePrefix || 'KTM/26-27/') + String(finState.invoices.length).padStart(4, '0');
                inv.status = (Number(inv.amountPaid) || 0) >= (Number(inv.grandTotal) || 0) ? 'Paid' : 'Pending';
                finLocalSave();
                renderFinanceWorkspace();
              }
            }
            toast('Converted Proforma into Official GST Tax Invoice!', 'ok');
          } catch (err) {
            toast((err && err.message) || 'Conversion failed', 'err');
          }
          return;
        }
        const delInvBtn = e.target.closest('[data-fin-del-inv]');
        if (delInvBtn) {
          const invId = delInvBtn.getAttribute('data-fin-del-inv');
          if (!confirm('Delete this invoice and its linked payment records?')) return;
          try {
            if (!finState.fallbackLocal) {
              await api.deleteFinanceInvoice(invId);
              await refreshFinancePanel(true);
            } else {
              finState.invoices = finState.invoices.filter((i) => i.id !== invId);
              finState.payments = finState.payments.filter((p) => p.invoiceId !== invId);
              finLocalSave();
              updateFinanceNavBadge();
              renderFinanceWorkspace();
            }
            toast('Invoice deleted', 'ok');
          } catch (err) {
            toast((err && err.message) || 'Delete failed', 'err');
          }
          return;
        }
        const printRcptBtn = e.target.closest('[data-fin-print-rcpt]');
        if (printRcptBtn) {
          openFinPrintReceipt(printRcptBtn.getAttribute('data-fin-print-rcpt'));
          return;
        }
        const delRcptBtn = e.target.closest('[data-fin-del-rcpt]');
        if (delRcptBtn) {
          const rcptId = delRcptBtn.getAttribute('data-fin-del-rcpt');
          if (!confirm('Delete this payment receipt and recalculate invoice balance?')) return;
          try {
            if (!finState.fallbackLocal) {
              await api.deleteFinancePayment(rcptId);
              await refreshFinancePanel(true);
            } else {
              finState.payments = finState.payments.filter((p) => p.id !== rcptId);
              finLocalSave();
              renderFinanceWorkspace();
            }
            toast('Payment receipt removed', 'ok');
          } catch (err) {
            toast((err && err.message) || 'Delete failed', 'err');
          }
          return;
        }
        if (e.target.closest('#btnFinOpenExpense')) {
          $('finExpVendor').value = '';
          $('finExpGstin').value = '';
          $('finExpBillNo').value = '';
          $('finExpDate').value = new Date().toISOString().slice(0, 10);
          $('finExpProject').value = '';
          $('finExpTaxable').value = '';
          openDlg('finExpenseDialog');
          return;
        }
        const delExpBtn = e.target.closest('[data-fin-del-exp]');
        if (delExpBtn) {
          const expId = delExpBtn.getAttribute('data-fin-del-exp');
          try {
            if (!finState.fallbackLocal) {
              await api.deleteFinanceExpense(expId);
              await refreshFinancePanel(true);
            } else {
              finState.expenses = finState.expenses.filter((x) => x.id !== expId);
              finLocalSave();
              renderFinanceWorkspace();
            }
            toast('Vendor bill deleted', 'ok');
          } catch (err) {
            toast((err && err.message) || 'Delete failed', 'err');
          }
          return;
        }
        const daybookBtn = e.target.closest('[data-fin-daybook]');
        if (daybookBtn) {
          finState.daybookFilter = daybookBtn.getAttribute('data-fin-daybook') || 'ALL';
          renderFinanceWorkspace();
          return;
        }
        const repBtn = e.target.closest('[data-fin-open-report]');
        if (repBtn) {
          openFinPrintReport(repBtn.getAttribute('data-fin-open-report') || 'executive');
          return;
        }
        const csvBtn = e.target.closest('[data-fin-export-csv]');
        if (csvBtn) {
          exportFinanceCsv(csvBtn.getAttribute('data-fin-export-csv') || 'invoices');
          return;
        }
      });

      root.addEventListener('input', (e) => {
        if (e.target.id === 'finSearchInput') {
          finState.search = e.target.value || '';
          renderFinanceWorkspace();
          const inp = $('finSearchInput');
          if (inp) { inp.focus(); inp.setSelectionRange(finState.search.length, finState.search.length); }
        }
      });

      root.addEventListener('change', (e) => {
        if (e.target.id === 'finStatusSelect') {
          finState.statusFilter = e.target.value || 'ALL';
          renderFinanceWorkspace();
        } else if (e.target.id === 'finFySelect') {
          finState.fyPeriod = e.target.value || 'all';
          renderFinanceWorkspace();
        }
      });

      root.addEventListener('submit', async (e) => {
        if (e.target.id === 'finProfileForm') {
          e.preventDefault();
          const payload = {
            companyName: $('finProfCompany').value.trim(),
            gstin: $('finProfGstin').value.trim().toUpperCase(),
            stateCode: $('finProfState').value.trim(),
            pan: $('finProfPan').value.trim().toUpperCase(),
            address: $('finProfAddress').value.trim(),
            phone: $('finProfPhone').value.trim(),
            email: $('finProfEmail').value.trim(),
            bankName: $('finProfBank').value.trim(),
            branch: $('finProfBranch').value.trim(),
            accountNo: $('finProfAccNo').value.trim(),
            ifsc: $('finProfIfsc').value.trim().toUpperCase(),
            upiId: $('finProfUpi').value.trim(),
            invoicePrefix: $('finProfInvPre').value.trim() || 'KTM/26-27/',
            receiptPrefix: $('finProfRcptPre').value.trim() || 'RCPT/26-27/',
            terms: $('finProfTerms').value
          };
          try {
            if (!finState.fallbackLocal) {
              const r = await api.saveFinanceProfile(payload);
              if (r && r.profile) finState.profile = Object.assign({}, FIN_DEFAULT_SELLER, r.profile);
            } else {
              finState.profile = Object.assign({}, finState.profile, payload);
              finLocalSave();
            }
            toast('KTM Billing & GST Profile saved!', 'ok');
          } catch (err) {
            toast((err && err.message) || 'Could not save profile', 'err');
          }
        }
      });
    }

    // Invoice Dialog bindings
    $('finInvDlgClose')?.addEventListener('click', () => closeDlg('finInvoiceDialog'));
    $('finInvCancel')?.addEventListener('click', () => closeDlg('finInvoiceDialog'));
    $('finInvSourcePicker')?.addEventListener('change', (e) => applyFinSourceSelection(e.target.value));
    $('finInvDocType')?.addEventListener('change', (e) => {
      const isPf = e.target.value === 'Proforma Invoice';
      if ($('finInvInitPaidWrap')) $('finInvInitPaidWrap').hidden = isPf;
      if ($('finInvInitModeWrap')) $('finInvInitModeWrap').hidden = isPf;
    });
    $('finInvState')?.addEventListener('change', () => updateFinDraftLiveTotals());
    $('finInvApplySplit')?.addEventListener('click', () => {
      const base = Number($('finInvQuickBase').value) || 0;
      const kw = Number($('finInvKw').value) || 0;
      const preset = $('finInvPreset').value || 'solar_composite_8_9';
      finState.draftLines = finBuildPresetLines(preset, base, kw);
      renderFinDraftLines();
    });
    $('finInvPreset')?.addEventListener('change', () => {
      const base = Number($('finInvQuickBase').value) || 0;
      const kw = Number($('finInvKw').value) || 0;
      if (base > 0 || !finState.draftLines.some((l) => Number(l.rate) > 0)) {
        finState.draftLines = finBuildPresetLines($('finInvPreset').value, base, kw);
        renderFinDraftLines();
      }
    });
    $('finInvAddLine')?.addEventListener('click', () => {
      finState.draftLines.push({ description: 'Additional Solar BOS / Net-Metering Item', hsn: '85414300', qty: 1, unit: 'Nos', rate: 0, gstRate: 18 });
      renderFinDraftLines();
    });
    $('finInvLinesHost')?.addEventListener('input', (e) => {
      const row = e.target.closest('[data-fin-line-idx]');
      if (!row) return;
      const idx = Number(row.getAttribute('data-fin-line-idx'));
      const field = e.target.getAttribute('data-fin-lf');
      if (!finState.draftLines[idx] || !field) return;
      finState.draftLines[idx][field] = ['qty', 'rate', 'gstRate'].includes(field) ? (Number(e.target.value) || 0) : e.target.value;
      updateFinDraftLiveTotals();
    });
    $('finInvLinesHost')?.addEventListener('change', (e) => {
      const row = e.target.closest('[data-fin-line-idx]');
      if (!row) return;
      const idx = Number(row.getAttribute('data-fin-line-idx'));
      const field = e.target.getAttribute('data-fin-lf');
      if (!finState.draftLines[idx] || !field) return;
      finState.draftLines[idx][field] = ['qty', 'rate', 'gstRate'].includes(field) ? (Number(e.target.value) || 0) : e.target.value;
      updateFinDraftLiveTotals();
    });
    $('finInvLinesHost')?.addEventListener('click', (e) => {
      const del = e.target.closest('[data-fin-del-line]');
      if (!del) return;
      const idx = Number(del.getAttribute('data-fin-del-line'));
      if (finState.draftLines.length <= 1) { toast('Invoice requires at least one line item', 'err'); return; }
      finState.draftLines.splice(idx, 1);
      renderFinDraftLines();
    });

    $('finInvoiceForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const editId = $('finInvEditId').value.trim();
      const pos = $('finInvState').value || '27 - Maharashtra';
      const supplyType = finSupplyTypeForState(pos);
      const math = finComputeDraftMath(finState.draftLines, pos);
      if (math.grandTotal <= 0) {
        toast('Enter an item rate or Quick Project Base Value greater than ₹0', 'err');
        return;
      }
      const payload = {
        docType: $('finInvDocType').value,
        gstScheme: $('finInvPreset').value,
        gstPreset: $('finInvPreset').value,
        supplyType: supplyType.toUpperCase(),
        customerName: $('finInvCustomer').value.trim(),
        company: $('finInvCompany').value.trim(),
        customerCompany: $('finInvCompany').value.trim(),
        customerGstin: $('finInvGstin').value.trim().toUpperCase(),
        phone: $('finInvPhone').value.trim(),
        customerPhone: $('finInvPhone').value.trim(),
        email: $('finInvEmail').value.trim(),
        customerEmail: $('finInvEmail').value.trim(),
        billingAddress: $('finInvAddress').value.trim(),
        customerAddress: $('finInvAddress').value.trim(),
        placeOfSupply: pos,
        issueDate: $('finInvIssueDate').value,
        dueDate: $('finInvDueDate').value,
        capacityKw: Number($('finInvKw').value) || 0,
        items: finState.draftLines,
        notes: $('finInvNotes').value.trim(),
        linkedProposalId: $('finInvSourcePicker').dataset.linkedProposalId || '',
        linkedLeadId: $('finInvSourcePicker').dataset.linkedLeadId || '',
        linkedAmcId: $('finInvSourcePicker').dataset.linkedAmcId || '',
        initialPaid: !editId ? (Number($('finInvInitialPaid').value) || 0) : 0,
        initialPaymentMode: $('finInvInitialMode').value || 'UPI',
        initialReferenceUtr: $('finInvInitialUtr').value.trim(),
        initialPaymentRef: $('finInvInitialUtr').value.trim()
      };
      const btn = $('finInvSave');
      if (btn) btn.disabled = true;
      try {
        let savedInv = null;
        if (!finState.fallbackLocal) {
          const res = editId
            ? await api.updateFinanceInvoice(editId, payload)
            : await api.createFinanceInvoice(payload);
          savedInv = res && res.invoice ? finNormalizeInvoice(res.invoice) : null;
          if (savedInv && !finState.invoices.some((i) => i.id === savedInv.id)) {
            finState.invoices.unshift(savedInv);
          }
          await refreshFinancePanel(true);
        } else {
          const id = editId || ('fin_' + Date.now());
          savedInv = Object.assign({
            id,
            invoiceNumber: (finState.profile.invoicePrefix || 'KTM/26-27/') + String(finState.invoices.length + 1).padStart(4, '0'),
            subtotal: math.subtotal,
            cgstTotal: math.cgstTotal,
            sgstTotal: math.sgstTotal,
            igstTotal: math.igstTotal,
            gstTotal: math.gstTotal,
            roundOff: math.roundOff,
            grandTotal: math.grandTotal,
            amountPaid: payload.initialPaid || 0,
            balanceDue: Math.max(0, math.grandTotal - (payload.initialPaid || 0)),
            status: payload.docType === 'Proforma Invoice' ? 'Proforma' : ((payload.initialPaid || 0) >= math.grandTotal ? 'Paid' : ((payload.initialPaid || 0) > 0 ? 'Partially Paid' : 'Pending'))
          }, payload, { items: math.items });
          if (editId) {
            finState.invoices = finState.invoices.map((x) => (x.id === editId ? savedInv : x));
          } else {
            finState.invoices.unshift(savedInv);
          }
          finLocalSave();
          updateFinanceNavBadge();
          renderFinanceWorkspace();
        }
        closeDlg('finInvoiceDialog');
        toast(editId ? 'GST Invoice updated!' : 'GST Invoice generated!', 'ok');
        if (savedInv && savedInv.id) openFinPrintInvoice(savedInv.id);
      } catch (err) {
        toast((err && err.message) || 'Could not save invoice', 'err');
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    // Payment Receipt Dialog bindings
    $('finPayDlgClose')?.addEventListener('click', () => closeDlg('finPaymentDialog'));
    $('finPayCancel')?.addEventListener('click', () => closeDlg('finPaymentDialog'));
    $('finPayInvoiceId')?.addEventListener('change', (e) => {
      const inv = finState.invoices.find((x) => x.id === e.target.value);
      if (inv) $('finPayAmount').value = String(Math.max(0, Math.round(Number(inv.balanceDue) || 0)));
    });
    $('finPaymentForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {
        invoiceId: $('finPayInvoiceId').value,
        amount: Number($('finPayAmount').value) || 0,
        paymentDate: $('finPayDate').value,
        mode: $('finPayMode').value,
        paymentMode: $('finPayMode').value,
        milestoneLabel: $('finPayMilestone').value,
        referenceUtr: $('finPayUtr').value.trim(),
        referenceNo: $('finPayUtr').value.trim(),
        bankAccount: $('finPayBank').value.trim(),
        notes: $('finPayNotes').value.trim()
      };
      const btn = $('finPaySave');
      if (btn) btn.disabled = true;
      try {
        let createdPay = null;
        if (!finState.fallbackLocal) {
          const res = await api.recordFinancePayment(payload);
          createdPay = res && res.payment ? finNormalizePayment(res.payment) : null;
          if (createdPay && !finState.payments.some((p) => p.id === createdPay.id)) {
            finState.payments.unshift(createdPay);
          }
          await refreshFinancePanel(true);
        } else {
          const inv = finState.invoices.find((i) => i.id === payload.invoiceId);
          createdPay = Object.assign({
            id: 'pay_' + Date.now(),
            receiptNumber: (finState.profile.receiptPrefix || 'RCPT/26-27/') + String(finState.payments.length + 1).padStart(4, '0'),
            invoiceNumber: inv ? inv.invoiceNumber : '',
            customerName: inv ? inv.customerName : ''
          }, payload);
          finState.payments.unshift(createdPay);
          if (inv) {
            inv.amountPaid = (Number(inv.amountPaid) || 0) + payload.amount;
            inv.balanceDue = Math.max(0, (Number(inv.grandTotal) || 0) - inv.amountPaid);
            inv.status = inv.balanceDue <= 0.5 ? 'Paid' : 'Partially Paid';
          }
          finLocalSave();
          updateFinanceNavBadge();
          renderFinanceWorkspace();
        }
        closeDlg('finPaymentDialog');
        toast('Payment recorded & KTM Receipt generated!', 'ok');
        if (createdPay && createdPay.id) openFinPrintReceipt(createdPay.id);
      } catch (err) {
        toast((err && err.message) || 'Could not record payment', 'err');
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    // Vendor Expense / Input ITC Dialog bindings
    $('finExpDlgClose')?.addEventListener('click', () => closeDlg('finExpenseDialog'));
    $('finExpCancel')?.addEventListener('click', () => closeDlg('finExpenseDialog'));
    $('finExpenseForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {
        vendorName: $('finExpVendor').value.trim(),
        category: $('finExpCategory').value,
        vendorGstin: $('finExpGstin').value.trim().toUpperCase(),
        billNo: $('finExpBillNo').value.trim(),
        billNumber: $('finExpBillNo').value.trim(),
        expenseDate: $('finExpDate').value,
        billDate: $('finExpDate').value,
        projectRef: $('finExpProject').value.trim(),
        taxableAmount: Number($('finExpTaxable').value) || 0,
        gstRate: Number($('finExpGstRate').value) || 0,
        paymentMode: $('finExpMode').value,
        status: $('finExpStatus').value
      };
      const btn = $('finExpSave');
      if (btn) btn.disabled = true;
      try {
        if (!finState.fallbackLocal) {
          await api.createFinanceExpense(payload);
          await refreshFinancePanel(true);
        } else {
          const gstAmount = Math.round(payload.taxableAmount * (payload.gstRate / 100) * 100) / 100;
          finState.expenses.unshift(Object.assign({ id: 'exp_' + Date.now(), gstAmount, totalAmount: payload.taxableAmount + gstAmount }, payload));
          finLocalSave();
          renderFinanceWorkspace();
        }
        closeDlg('finExpenseDialog');
        toast('Vendor bill & Input ITC logged!', 'ok');
      } catch (err) {
        toast((err && err.message) || 'Could not save vendor bill', 'err');
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    // KTM Branded Print / PDF Dialog bindings
    $('finPrintCloseBtn')?.addEventListener('click', () => closeDlg('finPrintDialog'));
    $('finPrintNowBtn')?.addEventListener('click', () => {
      document.body.classList.add('printing-fin-sheet');
      const cleanup = () => {
        document.body.classList.remove('printing-fin-sheet');
        window.removeEventListener('afterprint', cleanup);
      };
      window.addEventListener('afterprint', cleanup);
      window.print();
      setTimeout(cleanup, 1500);
    });
  }

  /* =========================================================================
   * KTM ENERGY EXPERTS — BRANDED EXECUTIVE REPORTS HUB + GOOGLE DRIVE ARCHIVE
   * Stores generated HTML & CSV reports directly in Google Drive ("KTM Reports")
   * with zero heavy file storage inside Cloudflare D1.
   * ========================================================================= */
  const execReportsState = {
    loaded: false,
    loading: false,
    savingDrive: false,
    suite: 'executive',
    period: 'all',
    logoDataUri: '',
    driveInfo: {
      configured: true,
      folderName: 'KTM Reports',
      folderId: '1eU4cuu7_itvUZU-drevsKYTQ7-t_3xpe',
      folderUrl: 'https://drive.google.com/drive/folders/1eU4cuu7_itvUZU-drevsKYTQ7-t_3xpe',
      files: []
    },
    amcRows: [],
    finInvoices: [],
    finExpenses: [],
    portalRollup: null
  };
  let execReportsBound = false;

  const EXEC_REPORT_SUITES = [
    { key: 'executive', label: 'Executive Summary', title: 'KTM Solar EPC — Executive Summary', sub: 'Performance overview across CRM enquiries, quotations, AMC fleet and billing.' },
    { key: 'crm', label: 'CRM & Enquiries', title: 'CRM & Enquiry Pipeline Report', sub: 'Enquiries by channel, conversion rates and active deal pipeline.' },
    { key: 'proposals', label: 'Quotations', title: 'Solar Quotations & Capacity Report', sub: 'Issued vs accepted solar capacity (kWp), segment mix and portal opens.' },
    { key: 'amc', label: 'AMC & O&M', title: 'AMC Fleet & Maintenance Report', sub: 'Managed solar sites, capacity under care and scheduled service visits.' },
    { key: 'finance', label: 'Finance & GST', title: 'Finance, Billing & GST Report', sub: 'Tax billing, customer collections, receivables and GST ledger summary.' }
  ];

  const EXEC_REPORT_PERIODS = [
    { key: 'month', label: 'This Month' },
    { key: '30d', label: 'Last 30 Days' },
    { key: 'quarter', label: 'This Quarter' },
    { key: 'fy', label: 'Current FY' },
    { key: 'all', label: 'All Time' }
  ];

  async function ensureKtmReportLogoDataUri() {
    if (execReportsState.logoDataUri) return execReportsState.logoDataUri;
    try {
      const r = await fetch('/assets/images/ktm-report-logo.png', { credentials: 'same-origin' });
      if (!r.ok) return '';
      const blob = await r.blob();
      const uri = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => resolve('');
        reader.readAsDataURL(blob);
      });
      if (uri) execReportsState.logoDataUri = uri;
      return uri;
    } catch (_) {
      return '';
    }
  }

  function execReportPeriodStartMs(periodKey) {
    const now = new Date();
    if (periodKey === 'month') return new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    if (periodKey === '30d') return Date.now() - 30 * 86400000;
    if (periodKey === 'quarter') return Date.now() - 90 * 86400000;
    if (periodKey === 'fy') {
      const fyYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
      return new Date(fyYear, 3, 1).getTime();
    }
    return 0;
  }

  function execInPeriod(dateVal, periodKey) {
    const minMs = execReportPeriodStartMs(periodKey);
    if (!minMs) return true;
    if (!dateVal) return true;
    const t = Date.parse(String(dateVal));
    return !Number.isFinite(t) || t >= minMs;
  }

  async function refreshExecReportsPanel(force = false) {
    const root = $('execReportsRoot');
    if (!root) return;
    bindExecReportsEventsOnce();
    const curUid = (user && user.id) || '';
    if (execReportsState._uid !== curUid) {
      execReportsState._uid = curUid;
      execReportsState.loaded = false;
      execReportsState.driveInfo = {
        configured: true,
        folderName: 'KTM Reports',
        folderId: '1eU4cuu7_itvUZU-drevsKYTQ7-t_3xpe',
        folderUrl: 'https://drive.google.com/drive/folders/1eU4cuu7_itvUZU-drevsKYTQ7-t_3xpe',
        files: []
      };
      if (curUid) {
        try {
          const cachedDrv = JSON.parse(localStorage.getItem('qs.rpt.drive.v2.' + curUid) || 'null');
          if (cachedDrv && typeof cachedDrv === 'object') {
            execReportsState.driveInfo = Object.assign({}, execReportsState.driveInfo, cachedDrv);
          }
        } catch (_) {}
      }
    }
    if (Array.isArray(amcContracts) && amcContracts.length) execReportsState.amcRows = amcContracts;
    if (Array.isArray(finState.invoices) && finState.invoices.length) execReportsState.finInvoices = finState.invoices;
    if (Array.isArray(finState.expenses) && finState.expenses.length) execReportsState.finExpenses = finState.expenses;
    renderExecReportsWorkspace();

    ensureKtmReportLogoDataUri().then((uri) => {
      if (uri && $('panel-exec-reports')?.classList.contains('on')) {
        const img = document.querySelector('#execReportPrintSheet .ktm-rpt-logo');
        if (img && img.getAttribute('src') !== uri) img.setAttribute('src', uri);
      }
    }).catch(() => {});

    // Non-blocking Google Drive archive check so report sheet renders in 0ms
    const driveTask = api.getReportsDrive ? api.getReportsDrive().then((driveRes) => {
      if (driveRes) {
        const list = Array.isArray(driveRes.reports) ? driveRes.reports : (Array.isArray(driveRes.files) ? driveRes.files : []);
        execReportsState.driveInfo = Object.assign({}, execReportsState.driveInfo, driveRes, { files: list });
        if (curUid) {
          try { localStorage.setItem('qs.rpt.drive.v2.' + curUid, JSON.stringify(execReportsState.driveInfo)); } catch (_) {}
        }
        if ($('panel-exec-reports')?.classList.contains('on')) renderExecReportsWorkspace();
      }
    }).catch(() => null) : Promise.resolve(null);

    const needFreshData = force || !execReportsState.loaded;
    if (!needFreshData) {
      await driveTask;
      return;
    }

    try {
      const [crmRes, amcRes, finRes, portalRes] = await Promise.all([
        (!crmState.loaded && api.crmBootstrap) ? api.crmBootstrap().catch(() => null) : Promise.resolve(null),
        (!amcLoadedOnce && api.listAmc) ? api.listAmc().catch(() => null) : Promise.resolve(null),
        (!finState.loaded && api.financeBootstrap) ? api.financeBootstrap().catch(() => null) : Promise.resolve(null),
        (!execReportsState.portalRollup && api.getWorkspacePortalAnalytics) ? api.getWorkspacePortalAnalytics(30).catch(() => null) : Promise.resolve(null)
      ]);
      if (crmRes && Array.isArray(crmRes.leads)) {
        crmState.leads = crmRes.leads;
        crmState.campaigns = Array.isArray(crmRes.campaigns) ? crmRes.campaigns : crmState.campaigns;
        crmState.loaded = true;
        updateSalesNavBadge();
      }
      if (amcRes && Array.isArray(amcRes.contracts)) execReportsState.amcRows = amcRes.contracts;
      else if (Array.isArray(amcContracts)) execReportsState.amcRows = amcContracts;
      if (finRes) {
        if (Array.isArray(finRes.invoices)) execReportsState.finInvoices = finRes.invoices;
        if (Array.isArray(finRes.expenses)) execReportsState.finExpenses = finRes.expenses;
      } else {
        execReportsState.finInvoices = finState.invoices || [];
        execReportsState.finExpenses = finState.expenses || [];
      }
      if (portalRes) execReportsState.portalRollup = portalRes;
      execReportsState.loaded = true;
    } catch (_) {}
    if ($('panel-exec-reports')?.classList.contains('on')) {
      renderExecReportsWorkspace();
    }
    await driveTask;
  }

  function buildExecReportDataset() {
    const pKey = execReportsState.period || 'all';
    const periodMeta = EXEC_REPORT_PERIODS.find((p) => p.key === pKey) || EXEC_REPORT_PERIODS[4];
    const suiteMeta = EXEC_REPORT_SUITES.find((s) => s.key === execReportsState.suite) || EXEC_REPORT_SUITES[0];

    const leads = (crmState.leads || []).filter((l) => execInPeriod(l.createdAt || l.updatedAt, pKey));
    const props = (allProposals || []).filter((p) => !p.deletedAt && execInPeriod(p.createdAt || p.updatedAt, pKey));
    const amcs = (execReportsState.amcRows || []).filter((a) => !a.deletedAt && execInPeriod(a.createdAt || a.updatedAt, pKey));
    const invs = (execReportsState.finInvoices || []).filter((i) => execInPeriod(i.issueDate || i.createdAt, pKey));
    const exps = (execReportsState.finExpenses || []).filter((x) => execInPeriod(x.expenseDate || x.createdAt, pKey));

    const parseKw = (v) => {
      const n = parseFloat(String(v || '').replace(/[^0-9.]/g, ''));
      return Number.isFinite(n) ? n : 0;
    };

    const wonLeads = leads.filter((l) => l.stage === 'Won');
    const lostLeads = leads.filter((l) => l.stage === 'Lost');
    const hotLeads = leads.filter((l) => l.priority === 'Hot' && l.stage !== 'Won' && l.stage !== 'Lost');
    const leadKw = leads.reduce((s, l) => s + (Number(l.capacityKw) || 0), 0);
    /* The same figures as Sales & CRM: a lead is worth its linked quotation's
       price (else what was typed, else the size estimate), a quotation is worth
       its own price, and "pipeline" is what is still open - not what is won. */
    const leadPipeVal = leads.filter((l) => l.stage !== 'Lost' && l.stage !== 'Won').reduce((s, l) => s + crmLeadValue(l), 0);

    const acceptedProps = props.filter((p) => String(p.status || '').toLowerCase() === 'accepted');
    const quotedKw = props.reduce((s, p) => s + parseKw(p.capacity || (p.form && p.form.capacity)), 0);
    const acceptedKw = acceptedProps.reduce((s, p) => s + parseKw(p.capacity || (p.form && p.form.capacity)), 0);
    const quotedInr = props.reduce((s, p) => s + (Number(p.totalInr) || crmProposalQuoteValue(p)), 0);

    const activeAmc = amcs.filter((a) => String(a.amcStatus || a.status || 'Active').toLowerCase() !== 'expired');
    const amcKw = amcs.reduce((s, a) => s + parseKw(a.capacityKw), 0);

    const taxInvs = invs.filter((i) => i.docType !== 'Proforma' && i.status !== 'Cancelled');
    const billedInr = taxInvs.reduce((s, i) => s + (Number(i.grandTotal) || 0), 0);
    const collectedInr = invs.filter((i) => i.status !== 'Cancelled').reduce((s, i) => s + (Number(i.amountPaid) || 0), 0);
    const dueInr = Math.max(0, billedInr - taxInvs.reduce((s, i) => s + (Number(i.amountPaid) || 0), 0));
    const outGst = taxInvs.reduce((s, i) => s + (Number(i.taxTotal) || 0), 0);
    const inItc = exps.reduce((s, x) => s + (Number(x.gstAmount) || 0), 0);

    let kpis = [];
    let barsTitle = '';
    let bars = [];
    let tableTitle = '';
    let headers = [];
    let rows = [];

    if (suiteMeta.key === 'crm') {
      const convPct = leads.length ? Math.round((wonLeads.length / leads.length) * 100) : 0;
      kpis = [
        { label: 'Total Solar Enquiries', val: String(leads.length), sub: hotLeads.length + ' Hot priority active', tone: 'orange' },
        { label: 'Active Enquiry Demand', val: leadKw.toFixed(1).replace(/\.0$/, '') + ' kWp', sub: formatInrCompact(leadPipeVal) + ' est. pipeline', tone: 'blue' },
        { label: 'Converted Deals', val: wonLeads.length + ' (' + convPct + '%)', sub: lostLeads.length + ' marked Lost', tone: 'emerald' },
        { label: 'Marketing Spend', val: formatInrCompact((crmState.campaigns || []).reduce((s, c) => s + (Number(c.spend) || 0), 0)), sub: (crmState.campaigns || []).length + ' tracked campaigns', tone: 'slate' }
      ];
      const bySrc = {};
      leads.forEach((l) => {
        const k = l.source || 'Direct';
        if (!bySrc[k]) bySrc[k] = { count: 0, won: 0, kw: 0, val: 0 };
        bySrc[k].count += 1;
        if (l.stage === 'Won') bySrc[k].won += 1;
        bySrc[k].kw += Number(l.capacityKw) || 0;
        bySrc[k].val += crmLeadValue(l);
      });
      const srcEntries = Object.entries(bySrc).sort((a, b) => b[1].count - a[1].count);
      const maxSrc = Math.max(1, ...(srcEntries.map((e) => e[1].count)));
      barsTitle = 'Channel-Wise Enquiry Volume & Conversion Mix';
      bars = srcEntries.length
        ? srcEntries.map(([src, st]) => ({ label: src, valText: st.count + ' enquiries · ' + st.won + ' won (' + st.kw.toFixed(1).replace(/\.0$/, '') + ' kWp)', pct: Math.round((st.count / maxSrc) * 100) }))
        : [{ label: 'No enquiries in selected period', valText: '0 enquiries', pct: 4 }];
      tableTitle = 'CRM Pipeline Register & Lost-Reason Audit';
      headers = ['Enquiry Code', 'Customer / Site', 'Channel', 'Segment', 'kWp', 'Stage', 'Owner', 'Est. Value / Lost Reason'];
      rows = leads.slice(0, 60).map((l) => [
        l.leadCode || '—',
        l.name + (l.city ? ' (' + l.city + ')' : ''),
        l.source || 'Direct',
        l.category || 'Residential',
        (Number(l.capacityKw) || 0) ? (l.capacityKw + ' kWp') : '—',
        l.stage || 'New',
        l.assignedName || 'Unassigned',
        l.stage === 'Lost' && l.lostReason ? ('Lost: ' + l.lostReason) : formatInrCompact(crmLeadValue(l))
      ]);
    } else if (suiteMeta.key === 'proposals') {
      const winPct = props.length ? Math.round((acceptedProps.length / props.length) * 100) : 0;
      const views30 = (execReportsState.portalRollup && execReportsState.portalRollup.totals && execReportsState.portalRollup.totals.views) || 0;
      kpis = [
        { label: 'Quotations Issued', val: String(props.length), sub: acceptedProps.length + ' Accepted (' + winPct + '% win)', tone: 'orange' },
        { label: 'Total Quoted Capacity', val: quotedKw.toFixed(1).replace(/\.0$/, '') + ' kWp', sub: acceptedKw.toFixed(1).replace(/\.0$/, '') + ' kWp accepted', tone: 'blue' },
        { label: 'Proposal Book Value', val: formatInrCompact(quotedInr), sub: '15-page Solar Engineering Studio', tone: 'emerald' },
        { label: 'Portal Opens (30d)', val: String(views30), sub: 'Live customer proposal views', tone: 'slate' }
      ];
      const bySeg = { Residential: 0, 'Society / RWA': 0, Commercial: 0, Industrial: 0 };
      props.forEach((p) => {
        const ct = String((p.form && p.form.customerType) || p.customerType || 'residential').toLowerCase();
        const kw = parseKw(p.capacity || (p.form && p.form.capacity)) || 1;
        if (ct.includes('rwa') || ct.includes('society')) bySeg['Society / RWA'] += kw;
        else if (ct.includes('ind')) bySeg.Industrial += kw;
        else if (ct.includes('com')) bySeg.Commercial += kw;
        else bySeg.Residential += kw;
      });
      const maxSeg = Math.max(1, ...Object.values(bySeg));
      barsTitle = 'Quoted Solar Capacity (kWp) by EPC Segment';
      bars = Object.entries(bySeg).map(([seg, kw]) => ({ label: seg, valText: kw.toFixed(1).replace(/\.0$/, '') + ' kWp', pct: Math.round((kw / maxSeg) * 100) }));
      tableTitle = 'Solar Quotations & Engineering Proposals Register';
      headers = ['Ref No.', 'Customer / Project', 'Capacity', 'Status', 'Prepared By', 'Updated'];
      rows = props.slice(0, 60).map((p) => [
        p.ref || p.id.slice(0, 8).toUpperCase(),
        p.customer || p.title || 'Untitled Project',
        (p.capacity || (p.form && p.form.capacity) || '—') + (String(p.capacity || '').includes('kW') ? '' : ' kWp'),
        String(p.status || 'draft').toUpperCase(),
        (p.form && p.form.prepName) || p.ownerName || 'KTM Team',
        p.updatedAt ? new Date(p.updatedAt).toLocaleDateString('en-IN') : '—'
      ]);
    } else if (suiteMeta.key === 'amc') {
      const compCount = amcs.filter((a) => String(a.planType || '').toLowerCase().includes('comp')).length;
      kpis = [
        { label: 'Total O&M Contracts', val: String(amcs.length), sub: activeAmc.length + ' Active plants under care', tone: 'emerald' },
        { label: 'Managed Fleet Size', val: amcKw.toFixed(1).replace(/\.0$/, '') + ' kWp', sub: 'Commissioned rooftop & C&I fleet', tone: 'orange' },
        { label: 'Comprehensive Plans', val: String(compCount), sub: (amcs.length - compCount) + ' Standard / Preventive', tone: 'blue' },
        { label: 'Quarterly Visit Scope', val: String(amcs.filter((a) => String(a.visitFreq || '').toLowerCase().includes('quarter')).length), sub: 'Scheduled cleaning & health checks', tone: 'slate' }
      ];
      const byScope = {};
      amcs.forEach((a) => { const k = a.serviceScope || 'Cleaning + Visit'; byScope[k] = (byScope[k] || 0) + 1; });
      const maxSc = Math.max(1, ...Object.values(byScope), 1);
      barsTitle = 'AMC Fleet Distribution by Service Scope';
      bars = Object.keys(byScope).length
        ? Object.entries(byScope).map(([k, n]) => ({ label: k, valText: n + ' plants', pct: Math.round((n / maxSc) * 100) }))
        : [{ label: 'Active Solar O&M Fleet', valText: '0 plants', pct: 4 }];
      tableTitle = 'Commissioned Solar AMC & Preventive Maintenance Register';
      headers = ['Customer / Plant', 'Location', 'Capacity', 'Plan Type', 'Visit Freq.', 'Status'];
      rows = amcs.slice(0, 60).map((a) => [
        a.customerName || a.siteName || 'Solar Site',
        a.location || '—',
        a.capacityKw ? (a.capacityKw + ' kWp') : '—',
        a.planType || 'Comprehensive',
        a.visitFreq || 'Quarterly',
        a.amcStatus || a.status || 'Active'
      ]);
    } else if (suiteMeta.key === 'finance') {
      const netGst = Math.max(0, outGst - inItc);
      kpis = [
        { label: 'GST Tax Billed', val: formatInrCompact(billedInr), sub: taxInvs.length + ' Tax Invoices issued', tone: 'orange' },
        { label: 'Payments Collected', val: formatInrCompact(collectedInr), sub: 'Verified bank / UPI receipts', tone: 'emerald' },
        { label: 'Outstanding Receivables', val: formatInrCompact(dueInr), sub: 'Pending milestone collections', tone: 'blue' },
        { label: 'Net GST Payable', val: formatInrCompact(netGst), sub: 'Output ' + formatInrCompact(outGst) + ' − ITC ' + formatInrCompact(inItc), tone: 'slate' }
      ];
      const maxFin = Math.max(1, billedInr, collectedInr, dueInr);
      barsTitle = 'Cashflow Realization & GST Tax Position';
      bars = [
        { label: 'Total GST Tax Invoiced', valText: formatInrCompact(billedInr), pct: Math.round((billedInr / maxFin) * 100) },
        { label: 'Realized Customer Collections', valText: formatInrCompact(collectedInr), pct: Math.round((collectedInr / maxFin) * 100) },
        { label: 'Pending Milestone Receivables', valText: formatInrCompact(dueInr), pct: Math.round((dueInr / maxFin) * 100) }
      ];
      tableTitle = 'GST Invoices, Proforma & Milestone Collection Ledger';
      headers = ['Invoice No.', 'Customer', 'Type', 'Grand Total', 'Paid', 'Balance Due', 'Status'];
      rows = invs.slice(0, 60).map((inv) => {
        const bal = Math.max(0, (Number(inv.grandTotal) || 0) - (Number(inv.amountPaid) || 0));
        return [
          inv.invoiceNumber || '—',
          inv.customerName || '—',
          inv.docType || 'Tax Invoice',
          formatInrCompact(Number(inv.grandTotal) || 0),
          formatInrCompact(Number(inv.amountPaid) || 0),
          formatInrCompact(bal),
          inv.status || 'Issued'
        ];
      });
    } else {
      /* Executive Master Summary */
      kpis = [
        { label: 'CRM Enquiries & Demand', val: leads.length + ' Enquiries', sub: leadKw.toFixed(1).replace(/\.0$/, '') + ' kWp · ' + wonLeads.length + ' Won', tone: 'orange' },
        { label: 'Solar Quotations', val: props.length + ' Quotes', sub: quotedKw.toFixed(1).replace(/\.0$/, '') + ' kWp (' + acceptedProps.length + ' accepted)', tone: 'blue' },
        { label: 'AMC Managed Fleet', val: activeAmc.length + ' Plants', sub: amcKw.toFixed(1).replace(/\.0$/, '') + ' kWp under O&M', tone: 'emerald' },
        { label: 'Billed vs Collected', val: formatInrCompact(collectedInr), sub: 'of ' + formatInrCompact(billedInr) + ' GST billed', tone: 'slate' }
      ];
      const maxExec = Math.max(1, leadPipeVal, quotedInr, billedInr, collectedInr);
      barsTitle = 'End-to-End Solar EPC Commercial Funnel (INR Value)';
      bars = [
        { label: '1. Active CRM Enquiry Pipeline', valText: formatInrCompact(leadPipeVal) + ' (' + leads.length + ' enquiries)', pct: Math.round((leadPipeVal / maxExec) * 100) },
        { label: '2. Engineering Quotations Issued', valText: formatInrCompact(quotedInr) + ' (' + props.length + ' proposals)', pct: Math.round((quotedInr / maxExec) * 100) },
        { label: '3. GST Tax Invoices Billed', valText: formatInrCompact(billedInr) + ' (' + taxInvs.length + ' invoices)', pct: Math.round((billedInr / maxExec) * 100) },
        { label: '4. Realized Bank / UPI Collections', valText: formatInrCompact(collectedInr), pct: Math.round((collectedInr / maxExec) * 100) }
      ];
      tableTitle = 'Executive Cross-Module Performance Matrix';
      headers = ['Business Pillar', 'Primary Volume', 'Solar Capacity', 'Commercial Value', 'Key Operational Status'];
      rows = [
        ['Sales & Enquiry CRM', leads.length + ' Enquiries', leadKw.toFixed(1).replace(/\.0$/, '') + ' kWp', formatInrCompact(leadPipeVal), hotLeads.length + ' Hot · ' + wonLeads.length + ' Won · ' + lostLeads.length + ' Lost'],
        ['Proposal Studio', props.length + ' Quotations', quotedKw.toFixed(1).replace(/\.0$/, '') + ' kWp', formatInrCompact(quotedInr), acceptedProps.length + ' Customer-Accepted Proposals'],
        ['AMC & Plant O&M', amcs.length + ' Contracts', amcKw.toFixed(1).replace(/\.0$/, '') + ' kWp', 'Recurring O&M', activeAmc.length + ' Active Commissioned Rooftops'],
        ['Finance & GST Billing', taxInvs.length + ' Tax Invoices', '—', formatInrCompact(billedInr), formatInrCompact(collectedInr) + ' Collected · ' + formatInrCompact(dueInr) + ' Due'],
        ['Input GST / Vendor ITC', exps.length + ' Vendor Bills', '—', formatInrCompact(inItc) + ' ITC', 'Net GST Liability: ' + formatInrCompact(Math.max(0, outGst - inItc))]
      ];
    }

    const genStamp = new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
    const refCode = 'KTM-RPT-' + suiteMeta.key.toUpperCase().slice(0, 4) + '-' + new Date().toISOString().slice(0, 10).replace(/-/g, '');
    return { suiteMeta, periodMeta, kpis, barsTitle, bars, tableTitle, headers, rows, genStamp, refCode };
  }

  function renderExecReportSheetInnerHtml(d, logoSrc) {
    const kpiHtml = d.kpis.map((k) => (
      '<div class="ktm-rpt-kpi tone-' + escapeHtml(k.tone) + '">' +
        '<span class="ktm-rpt-kpi-lbl">' + escapeHtml(k.label) + '</span>' +
        '<strong class="ktm-rpt-kpi-val">' + escapeHtml(k.val) + '</strong>' +
        '<small class="ktm-rpt-kpi-sub">' + escapeHtml(k.sub) + '</small>' +
      '</div>'
    )).join('');

    const barsHtml = d.bars.map((b) => (
      '<div class="ktm-rpt-bar-row">' +
        '<div class="ktm-rpt-bar-meta"><strong>' + escapeHtml(b.label) + '</strong><span>' + escapeHtml(b.valText) + '</span></div>' +
        '<div class="ktm-rpt-bar-track"><div class="ktm-rpt-bar-fill" style="width:' + Math.max(3, Math.min(100, b.pct || 0)) + '%"></div></div>' +
      '</div>'
    )).join('');

    const tableRowsHtml = d.rows.length
      ? d.rows.map((r) => '<tr>' + r.map((cell) => '<td>' + escapeHtml(String(cell == null ? '—' : cell)) + '</td>').join('') + '</tr>').join('')
      : '<tr><td colspan="' + d.headers.length + '" style="text-align:center;color:#64748b;padding:18px;">No records found in selected period.</td></tr>';

    return (
      '<div class="ktm-rpt-accent-bar"></div>' +
      '<header class="ktm-rpt-masthead">' +
        '<div class="ktm-rpt-brand">' +
          '<img src="' + escapeHtml(logoSrc || '/assets/images/ktm-report-logo.png') + '" alt="KTM Energy Experts" class="ktm-rpt-logo" />' +
          '<div class="ktm-rpt-brand-copy">' +
            '<span class="ktm-rpt-org">KTM ENERGY EXPERTS · ROOFTOP &amp; C&amp;I SOLAR EPC</span>' +
            '<h2>' + escapeHtml(d.suiteMeta.title) + '</h2>' +
            '<p>' + escapeHtml(d.suiteMeta.sub) + '</p>' +
          '</div>' +
        '</div>' +
        '<div class="ktm-rpt-docmeta">' +
          '<div><span>Report Ref</span><strong>' + escapeHtml(d.refCode) + '</strong></div>' +
          '<div><span>Reporting Window</span><strong>' + escapeHtml(d.periodMeta.label) + '</strong></div>' +
          '<div><span>Generated On</span><strong>' + escapeHtml(d.genStamp) + '</strong></div>' +
          '<div><span>Prepared By</span><strong>' + escapeHtml((user && user.name) || 'KTM Management') + '</strong></div>' +
        '</div>' +
      '</header>' +
      '<section class="ktm-rpt-kpi-grid">' + kpiHtml + '</section>' +
      '<section class="ktm-rpt-section">' +
        '<h3>' + escapeHtml(d.barsTitle) + '</h3>' +
        '<div class="ktm-rpt-bars">' + barsHtml + '</div>' +
      '</section>' +
      '<section class="ktm-rpt-section">' +
        '<h3>' + escapeHtml(d.tableTitle) + ' (' + d.rows.length + ' rows)</h3>' +
        '<div class="ktm-rpt-table-wrap">' +
          '<table class="ktm-rpt-table">' +
            '<thead><tr>' + d.headers.map((h) => '<th>' + escapeHtml(h) + '</th>').join('') + '</tr></thead>' +
            '<tbody>' + tableRowsHtml + '</tbody>' +
          '</table>' +
        '</div>' +
      '</section>' +
      '<footer class="ktm-rpt-footer">' +
        '<span><strong>KTM Energy Experts</strong> · Solar Engineering, Procurement &amp; Commissioning · Maharashtra, India</span>' +
        '<span>Archived via KTM Cloud OS → Google Drive (KTM Reports)</span>' +
      '</footer>'
    );
  }

  function buildStandaloneDriveReportHtml(d, inlineLogoUri) {
    const inner = renderExecReportSheetInnerHtml(d, inlineLogoUri || 'https://cloud.ktmenergyexperts.co.in/assets/images/ktm-report-logo.png');
    return '<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>' +
      '<title>' + escapeHtml(d.suiteMeta.title + ' — ' + d.periodMeta.label) + '</title>' +
      '<style>' +
        'body{margin:0;padding:28px;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f1f5f9;color:#0f172a;}' +
        '.sheet{max-width:1020px;margin:0 auto;background:#fff;border-radius:16px;box-shadow:0 12px 36px rgba(15,23,42,.08);overflow:hidden;border:1px solid #e2e8f0;}' +
        '.ktm-rpt-accent-bar{height:7px;background:linear-gradient(90deg,#0f172a 0%,#ea580c 55%,#f59e0b 100%);}' +
        '.ktm-rpt-masthead{display:flex;justify-content:space-between;align-items:flex-start;gap:20px;padding:24px 28px;border-bottom:1px solid #e2e8f0;flex-wrap:wrap;}' +
        '.ktm-rpt-brand{display:flex;align-items:center;gap:18px;max-width:650px;}' +
        '.ktm-rpt-logo{height:62px;width:auto;object-fit:contain;flex-shrink:0;}' +
        '.ktm-rpt-org{font-size:11px;font-weight:800;letter-spacing:.08em;color:#ea580c;display:block;margin-bottom:4px;}' +
        '.ktm-rpt-brand-copy h2{margin:0 0 4px;font-size:20px;color:#0f172a;}' +
        '.ktm-rpt-brand-copy p{margin:0;font-size:12.5px;color:#475569;line-height:1.45;}' +
        '.ktm-rpt-docmeta{display:grid;grid-template-columns:repeat(2,minmax(120px,1fr));gap:8px 16px;background:#f8fafc;padding:12px 14px;border-radius:10px;border:1px solid #e2e8f0;font-size:11.5px;}' +
        '.ktm-rpt-docmeta span{display:block;color:#64748b;font-size:10.5px;}' +
        '.ktm-rpt-kpi-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;padding:20px 28px 8px;}' +
        '.ktm-rpt-kpi{padding:14px 16px;border-radius:12px;border:1px solid #e2e8f0;background:#f8fafc;}' +
        '.ktm-rpt-kpi.tone-orange{border-left:4px solid #ea580c;}.ktm-rpt-kpi.tone-blue{border-left:4px solid #2563eb;}.ktm-rpt-kpi.tone-emerald{border-left:4px solid #059669;}.ktm-rpt-kpi.tone-slate{border-left:4px solid #334155;}' +
        '.ktm-rpt-kpi-lbl{display:block;font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.04em;}' +
        '.ktm-rpt-kpi-val{display:block;font-size:21px;font-weight:800;color:#0f172a;margin:5px 0 3px;}' +
        '.ktm-rpt-kpi-sub{font-size:11.5px;color:#475569;}' +
        '.ktm-rpt-section{padding:16px 28px;}' +
        '.ktm-rpt-section h3{margin:0 0 12px;font-size:14px;font-weight:800;color:#0f172a;text-transform:uppercase;letter-spacing:.03em;}' +
        '.ktm-rpt-bars{display:flex;flex-direction:column;gap:10px;}' +
        '.ktm-rpt-bar-meta{display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:4px;}' +
        '.ktm-rpt-bar-track{height:9px;background:#e2e8f0;border-radius:999px;overflow:hidden;}' +
        '.ktm-rpt-bar-fill{height:100%;background:linear-gradient(90deg,#ea580c,#f59e0b);border-radius:999px;}' +
        '.ktm-rpt-table{width:100%;border-collapse:collapse;font-size:12px;}' +
        '.ktm-rpt-table th{background:#0f172a;color:#fff;text-align:left;padding:9px 10px;font-size:11px;text-transform:uppercase;letter-spacing:.04em;}' +
        '.ktm-rpt-table td{padding:8px 10px;border-bottom:1px solid #e2e8f0;color:#1e293b;}' +
        '.ktm-rpt-table tr:nth-child(even) td{background:#f8fafc;}' +
        '.ktm-rpt-footer{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:16px 28px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:11.5px;color:#475569;}' +
        '@media print{body{background:#fff;padding:0;}.sheet{box-shadow:none;border:none;max-width:none;}}' +
      '</style></head><body><div class="sheet">' + inner + '</div></body></html>';
  }

  function buildExecReportCsvContent(d) {
    const escCsv = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const metaRows = [
      ['KTM Energy Experts — Official Solar EPC Report'],
      ['Report Suite', d.suiteMeta.title],
      ['Reporting Window', d.periodMeta.label],
      ['Reference', d.refCode],
      ['Generated On', d.genStamp],
      [],
      ['KPI Summary', 'Value', 'Detail'],
      ...d.kpis.map((k) => [k.label, k.val, k.sub]),
      [],
      d.headers
    ];
    const lines = metaRows.concat(d.rows).map((row) => row.map(escCsv).join(','));
    return '\uFEFF' + lines.join('\r\n');
  }

  function renderExecReportsWorkspace() {
    const root = $('execReportsRoot');
    if (!root) return;
    bindExecReportsEventsOnce();
    const d = buildExecReportDataset();
    const drv = execReportsState.driveInfo || {};
    const folderUrl = drv.folderUrl || 'https://drive.google.com/drive/folders/1eU4cuu7_itvUZU-drevsKYTQ7-t_3xpe';
    const files = Array.isArray(drv.files) ? drv.files : [];

    const suiteTabs = EXEC_REPORT_SUITES.map((s) => (
      '<button type="button" class="crm-nav-tab' + (execReportsState.suite === s.key ? ' is-active' : '') + '" data-rpt-suite="' + escapeHtml(s.key) + '">' + escapeHtml(s.label) + '</button>'
    )).join('');

    const periodPills = EXEC_REPORT_PERIODS.map((p) => (
      '<button type="button" class="crm-stage-pill' + (execReportsState.period === p.key ? ' is-active' : '') + '" data-rpt-period="' + escapeHtml(p.key) + '">' + escapeHtml(p.label) + '</button>'
    )).join('');

    const archiveRowsHtml = files.length
      ? '<div class="crm-table-wrap"><table class="crm-table"><thead><tr><th>Branded Report Title</th><th>Suite</th><th>Period</th><th>Format</th><th>Saved By</th><th>Updated</th><th>Google Drive Action</th></tr></thead><tbody>' +
          files.map((f) => (
            '<tr>' +
              '<td><strong>' + escapeHtml(f.title || f.fileName || 'KTM Report') + '</strong><br><small style="color:var(--muted);">' + escapeHtml(f.fileName || '') + '</small></td>' +
              '<td><span class="crm-badge src-pill">' + escapeHtml(String(f.reportType || 'executive').toUpperCase()) + '</span></td>' +
              '<td>' + escapeHtml(f.periodLabel || 'All Time') + '</td>' +
              '<td><span class="crm-badge kw-pill">' + escapeHtml(String(f.format || 'html').toUpperCase()) + '</span></td>' +
              '<td>' + escapeHtml(f.createdByName || 'Team') + '</td>' +
              '<td>' + (f.updatedAt ? new Date(f.updatedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—') + '</td>' +
              '<td style="display:flex;gap:6px;flex-wrap:wrap;">' +
                (f.webViewLink ? '<a class="crm-mini-btn is-quote" style="text-decoration:none;" href="' + escapeHtml(f.webViewLink) + '" target="_blank" rel="noopener">Open in Drive ↗</a>' : '') +
                '<button type="button" class="crm-mini-btn" style="color:#dc2626;" data-rpt-del-file="' + escapeHtml(f.id) + '">Remove</button>' +
              '</td>' +
            '</tr>'
          )).join('') +
        '</tbody></table></div>'
      : '<div style="padding:20px;text-align:center;color:var(--muted);font-size:13px;">No reports saved in Google Drive yet.</div>';

    root.innerHTML =
      '<div class="crm-hero-head exec-rpt-no-print">' +
        '<div class="crm-hero-title-group">' +
          '<div class="crm-eyebrow-row">' +
            '<span class="crm-eyebrow">REPORTS &amp; ARCHIVE</span>' +
            '<a class="crm-sync-pill" style="text-decoration:none;" href="' + escapeHtml(folderUrl) + '" target="_blank" rel="noopener">Drive · ' + escapeHtml(drv.folderName || 'KTM Reports') + ' ↗</a>' +
          '</div>' +
          '<h2 class="crm-hero-title">Executive Reports</h2>' +
          '<p class="crm-hero-sub">Branded summaries across CRM, quotations, AMC and billing.</p>' +
        '</div>' +
        '<div class="crm-hero-actions">' +
          '<button type="button" class="crm-btn-orange" data-rpt-action="save-drive"' + (execReportsState.savingDrive ? ' disabled' : '') + '>' + (execReportsState.savingDrive ? 'Saving to Drive…' : '☁ Save to Google Drive') + '</button>' +
          '<button type="button" class="crm-btn-soft" data-rpt-action="save-snapshot"' + (execReportsState.savingDrive ? ' disabled' : '') + '>+ Snapshot</button>' +
          '<button type="button" class="crm-btn-soft" data-rpt-action="print-pdf">🖨 Print / PDF</button>' +
          '<button type="button" class="crm-btn-soft" data-rpt-action="export-csv">⬇ CSV</button>' +
        '</div>' +
      '</div>' +

      '<div class="exec-rpt-toolbar exec-rpt-no-print">' +
        '<nav class="crm-nav-tabs" aria-label="Report suites" style="margin-bottom:0;">' + suiteTabs + '</nav>' +
        '<div class="crm-stage-pills" style="margin:0;">' + periodPills + '</div>' +
      '</div>' +

      '<article id="execReportPrintSheet" class="ktm-rpt-sheet">' +
        renderExecReportSheetInnerHtml(d, execReportsState.logoDataUri || '/assets/images/ktm-report-logo.png') +
      '</article>' +

      '<section class="crm-panel-card exec-rpt-no-print" style="margin-top:18px;">' +
        '<div class="crm-card-head">' +
          '<div>' +
            '<h3>Google Drive Archive · ' + escapeHtml(drv.folderName || 'KTM Reports') + ' (' + files.length + ')</h3>' +
          '</div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
            '<button type="button" class="crm-btn-soft" data-rpt-action="save-csv-drive"' + (execReportsState.savingDrive ? ' disabled' : '') + '>☁ Save CSV</button>' +
            '<a class="crm-btn-soft" style="text-decoration:none;" href="' + escapeHtml(folderUrl) + '" target="_blank" rel="noopener">Open in Drive ↗</a>' +
          '</div>' +
        '</div>' +
        archiveRowsHtml +
      '</section>';
  }

  async function saveCurrentExecReportToDrive(format = 'html', mode = 'latest') {
    if (execReportsState.savingDrive) return;
    execReportsState.savingDrive = true;
    renderExecReportsWorkspace();
    try {
      const d = buildExecReportDataset();
      const logoUri = format === 'html' ? await ensureKtmReportLogoDataUri() : '';
      const content = format === 'csv'
        ? buildExecReportCsvContent(d)
        : buildStandaloneDriveReportHtml(d, logoUri);
      const stampSlug = new Date().toISOString().slice(0, 10);
      const ext = format === 'csv' ? 'csv' : 'html';
      const fileName = mode === 'snapshot'
        ? ('KTM_' + d.suiteMeta.key.toUpperCase() + '_' + d.periodMeta.label.replace(/\s+/g, '_') + '_' + stampSlug + '.' + ext)
        : ('KTM_' + d.suiteMeta.key.toUpperCase() + '_Live_Report.' + ext);
      const res = await api.saveReportToDrive({
        reportKey: d.suiteMeta.key + '_' + d.periodMeta.key + '_' + ext,
        reportType: d.suiteMeta.key,
        periodLabel: d.periodMeta.label,
        title: d.suiteMeta.title + ' (' + d.periodMeta.label + ')',
        fileName,
        format: ext,
        mode,
        content,
        summary: { kpis: d.kpis, refCode: d.refCode }
      });
      const freshDrive = await api.getReportsDrive().catch(() => null);
      if (freshDrive) {
        const list = Array.isArray(freshDrive.reports) ? freshDrive.reports : (Array.isArray(freshDrive.files) ? freshDrive.files : []);
        execReportsState.driveInfo = Object.assign({}, execReportsState.driveInfo, freshDrive, {
          files: list
        });
      } else if (res && (res.report || res.file)) {
        const savedRec = res.report || res.file;
        execReportsState.driveInfo.files = [savedRec, ...(execReportsState.driveInfo.files || []).filter((x) => x.id !== savedRec.id)];
      }
      toast('Saved branded ' + ext.toUpperCase() + ' report to Google Drive (KTM Reports)!', 'ok');
    } catch (err) {
      toast((err && err.message) || 'Could not upload report to Google Drive', 'err');
    } finally {
      execReportsState.savingDrive = false;
      renderExecReportsWorkspace();
    }
  }

  function bindExecReportsEventsOnce() {
    if (execReportsBound) return;
    execReportsBound = true;
    $('execReportsRoot')?.addEventListener('click', async (e) => {
      const suiteBtn = e.target.closest('[data-rpt-suite]');
      if (suiteBtn) {
        execReportsState.suite = suiteBtn.getAttribute('data-rpt-suite') || 'executive';
        renderExecReportsWorkspace();
        return;
      }
      const periodBtn = e.target.closest('[data-rpt-period]');
      if (periodBtn) {
        execReportsState.period = periodBtn.getAttribute('data-rpt-period') || 'all';
        renderExecReportsWorkspace();
        return;
      }
      const actBtn = e.target.closest('[data-rpt-action]');
      if (actBtn) {
        const act = actBtn.getAttribute('data-rpt-action');
        if (act === 'save-drive') {
          await saveCurrentExecReportToDrive('html', 'latest');
        } else if (act === 'save-snapshot') {
          await saveCurrentExecReportToDrive('html', 'snapshot');
        } else if (act === 'save-csv-drive') {
          await saveCurrentExecReportToDrive('csv', 'snapshot');
        } else if (act === 'print-pdf') {
          document.body.classList.add('printing-exec-report');
          const cleanup = () => {
            document.body.classList.remove('printing-exec-report');
            window.removeEventListener('afterprint', cleanup);
          };
          window.addEventListener('afterprint', cleanup);
          window.print();
          setTimeout(cleanup, 1500);
        } else if (act === 'export-csv') {
          const d = buildExecReportDataset();
          const csv = buildExecReportCsvContent(d);
          const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = d.refCode.toLowerCase() + '.csv';
          document.body.appendChild(a);
          a.click();
          a.remove();
          toast('Downloaded ' + d.suiteMeta.label + ' CSV', 'ok');
        }
        return;
      }
      const delBtn = e.target.closest('[data-rpt-del-file]');
      if (delBtn) {
        const fid = delBtn.getAttribute('data-rpt-del-file');
        if (!fid) return;
        try {
          await api.deleteArchivedReport(fid);
          execReportsState.driveInfo.files = (execReportsState.driveInfo.files || []).filter((x) => x.id !== fid);
          renderExecReportsWorkspace();
          toast('Removed report entry from archive list', 'ok');
        } catch (err) {
          toast((err && err.message) || 'Could not remove archived report', 'err');
        }
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { boot(); setTimeout(initQuoteSummaryEnhancer, 0); });
  } else {
    boot();
    setTimeout(initQuoteSummaryEnhancer, 0);
  }
})();
