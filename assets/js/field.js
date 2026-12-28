/* KTM Field — the engineer's phone view of the AMC module.
   Same account, same API as the office dashboard, so nothing is a copy: a visit
   closed here is closed for the dashboard, the Excel log and the sheet sync.
   Everything works offline: actions wait in a queue and replay in order. */
(function () {
  'use strict';

  try {
    if (typeof location !== 'undefined' && location.protocol === 'http:') {
      var _h = String(location.hostname || '').toLowerCase();
      if (_h && _h !== 'localhost' && _h !== '127.0.0.1' && _h !== '[::1]' && _h !== '::1' &&
          !/\.(localhost|local|test|internal)$/.test(_h)) {
        location.replace('https://' + location.host + location.pathname + location.search + location.hash);
        return;
      }
    }
  } catch (_) {}

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var CACHE_KEY = 'ktmFieldCache.v1';
  var QUEUE_KEY = 'ktmFieldQueue.v1';
  var MAX_PHOTOS = 6;
  var THEME_KEY = 'ktmFieldTheme';
  /* A photo picker can hand the phone back with a fresh page (Android does it
     when the camera app takes the memory). For a short while after a pick the
     app never reloads itself, so the shot the engineer just took is not lost. */
  var captureGuardUntil = 0;
  /* One colour per person, picked from their name, so the avatar in the header
     is stable without storing anything: RD is always the same red for Rushikesh. */
  var AVATAR_COLORS = ['#F2811D', '#2E6FD9', '#7B3FE4', '#0E9F6E', '#D9455F', '#0B8AA8', '#B8791A', '#5B5BD6'];

  function systemPrefersDark() {
    return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }
  function resolvedTheme(pref) {
    if (pref === 'dark' || pref === 'light') return pref;
    return systemPrefersDark() ? 'dark' : 'light';
  }
  function paintThemeSeg() {
    var seg = $('#pfTheme');
    if (!seg) return;
    var active = state.theme || 'light';
    Array.prototype.forEach.call(seg.querySelectorAll('button'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-theme') === active);
    });
  }
  function applyTheme(pref) {
    var next = pref || 'light';
    state.theme = next;
    try { localStorage.setItem(THEME_KEY, next); localStorage.setItem(THEME_KEY + '.migrated', '1'); } catch (_) {}
    var mode = resolvedTheme(next);
    document.documentElement.setAttribute('data-theme', mode);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', mode === 'dark' ? '#0A1120' : '#0F1B33');
    paintThemeSeg();
  }
  function readThemePref() {
    /* Default is plain white. Dark comes only when the user picks it. Phones
       from the old build have 'system' saved: they go back to white once. */
    try {
      var saved = localStorage.getItem(THEME_KEY);
      if (!saved) return 'light';
      if (saved === 'system' && !localStorage.getItem(THEME_KEY + '.migrated')) {
        localStorage.setItem(THEME_KEY, 'light');
        localStorage.setItem(THEME_KEY + '.migrated', '1');
        return 'light';
      }
      return saved;
    } catch (_) { return 'light'; }
  }

  function initialsOf(name) {
    var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return 'KTM';
    var first = parts[0].charAt(0) || '';
    var second = parts.length > 1 ? parts[parts.length - 1].charAt(0) : (parts[0].charAt(1) || '');
    return (first + second).toUpperCase();
  }
  function colorFor(value) {
    var s = String(value || 'ktm'), h = 0;
    for (var i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) % 100000;
    return AVATAR_COLORS[h % AVATAR_COLORS.length];
  }
  function paintAvatar(el, user) {
    if (!el) return;
    var name = (user && user.name) || '';
    el.style.setProperty('--av', colorFor(name || (user && user.email) || 'ktm'));
    var url = user && user.avatarUrl;
    if (!url) { el.textContent = initialsOf(name || (user && user.email)); return; }
    el.textContent = '';
    var img = document.createElement('img');
    img.alt = name;
    img.decoding = 'async';
    img.src = url;
    img.onerror = function () { el.textContent = initialsOf(name); };
    el.appendChild(img);
  }
  function paintUser() {
    var u = state.user || {};
    $('#userName').textContent = u.name || 'Signed in';
    paintAvatar($('#userAvatar'), u);
  }

  var state = {
    user: null,
    tasks: [],
    sites: {},
    engineers: [],
    entries: [],
    permissions: {},
    tab: 'today',
    current: null,
    photos: [],
    draft: null,
    busy: false,
    loaded: false,
    photoBusy: 0
  };

  function pad(n) { return String(n).padStart(2, '0'); }
  function todayISO() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function addDaysISO(iso, days) {
    var raw = /^\d{4}-\d{2}-\d{2}$/.test(String(iso || '')) ? iso : todayISO();
    var ms = Date.parse(raw + 'T00:00:00Z');
    return new Date(ms + Math.max(0, Number(days) || 0) * 86400000).toISOString().slice(0, 10);
  }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  /* A small tap buzz on phones that allow it. Never throws on the others. */
  function haptic(ms) {
    try { if (navigator.vibrate) navigator.vibrate(ms || 8); } catch (_) {}
  }
  function timeOf(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso).slice(0, 10);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  function dayLabel(iso) {
    if (!iso) return 'No date';
    var today = todayISO();
    if (iso === today) return 'Today';
    var t = new Date(today + 'T00:00:00');
    t.setDate(t.getDate() + 1);
    if (iso === t.toISOString().slice(0, 10)) return 'Tomorrow';
    var d = new Date(iso + 'T00:00:00');
    if (isNaN(d.getTime())) return iso;
    return d.toLocaleDateString([], { day: '2-digit', month: 'short' });
  }

  /* ---------- api ---------- */
  function api(path, opts) {
    opts = opts || {};
    var headers = { 'X-KTM-Surface': 'field' };
    var init = { method: opts.method || 'GET', credentials: 'same-origin', headers: headers };
    if (opts.body) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    return fetch('/api' + path, init).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.status === 403 && data && data.code === 'FIELD_APP_DISABLED') {
          try { localStorage.removeItem(CACHE_KEY); } catch (_) {}
          state.user = null;
          showLogin();
          var errBox = $('#loginError');
          if (errBox) {
            errBox.textContent = data.error || 'Field App access is disabled for your account.';
            errBox.hidden = false;
          }
        }
        if (!res.ok) {
          var err = new Error(data.error || ('Request failed (' + res.status + ')'));
          err.status = res.status;
          throw err;
        }
        return data;
      });
    });
  }

  /* ---------- storage ---------- */
  function saveCache(bundle) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({
        at: new Date().toISOString(),
        user: state.user,
        tasks: bundle.tasks || [],
        sites: bundle.sites || bundle.contracts || [],
        entries: bundle.workEntries || [],
        permissions: bundle.permissions || {}
      }));
    } catch (_) { /* a full phone storage only costs the offline copy */ }
  }
  function readCache() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); } catch (_) { return null; }
  }
  function readQueue() {
    try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); } catch (_) { return []; }
  }
  /* false = the phone refused to store it (its storage is full). The caller
     must not tell the engineer that the work is saved. */
  function writeQueue(items) {
    var stored = true;
    try { localStorage.setItem(QUEUE_KEY, JSON.stringify(items)); } catch (_) { stored = false; }
    renderQueue();
    return stored;
  }

  /* ---------- work that waits on the phone ---------- */
  /* Without network a tap is saved on the phone and sent later. The visit still
     has to move on in the app: after "Start work" the engineer must be able to
     complete it, also without network. So each waiting update is applied to the
     copy of the visit that the screens show. The data from the server is not
     changed here; once the updates are sent, the server's answer replaces it.
     An update the server refused is not applied. */
  var QUEUE_STEP = {
    start: ['Scheduled', 'In progress'],
    hold: ['In progress', 'Hold'],
    resume: ['Hold', 'In progress'],
    complete: ['In progress', 'Done']
  };
  function sendable(items) {
    return items.filter(function (q) { return q && !q.error && q.payload && q.payload.taskId; });
  }
  function withQueued(tasks) {
    var waiting = sendable(readQueue());
    if (!waiting.length) return tasks;
    return tasks.map(function (t) {
      var mine = waiting.filter(function (q) { return q.payload.taskId === t.id; });
      if (!mine.length) return t;
      var shown = {};
      Object.keys(t).forEach(function (k) { shown[k] = t[k]; });
      mine.forEach(function (q) {
        var step = QUEUE_STEP[q.payload.kind];
        if (!step || shown.status !== step[0]) return;
        shown.status = step[1];
        shown.holdReason = q.payload.kind === 'hold' ? String(q.payload.holdReason || '') : '';
        if (q.payload.kind === 'start' && !shown.startedAt) shown.startedAt = q.createdAt;
        if (q.payload.kind === 'complete') shown.completedAt = q.createdAt;
      });
      return shown;
    });
  }
  /* One update has reached the server: move the visit on in memory as well, so
     the next waiting update of the same visit still fits while it is sent. */
  function markSent(payload) {
    var step = payload && QUEUE_STEP[payload.kind];
    if (!step) return;
    state.tasks.forEach(function (t) {
      if (t.id === payload.taskId && t.status === step[0]) t.status = step[1];
    });
  }

  /* ---------- photo draft ---------- */
  /* Photos and the note live in memory while the visit is open, so a reload
     (an update, or Android reclaiming the page after the camera) used to wipe
     them. They are now saved against the visit and put back on reopen. */
  var DRAFT_PREFIX = 'ktmFieldDraft.';
  function draftKeyOf(id) { return DRAFT_PREFIX + id; }
  function readDraft(id) {
    try { return JSON.parse(localStorage.getItem(draftKeyOf(id)) || 'null'); } catch (_) { return null; }
  }
  function clearDraft(id) {
    try { localStorage.removeItem(draftKeyOf(id)); } catch (_) {}
  }
  function saveDraft() {
    var t = state.current;
    if (!t) return;
    var noteEl = $('#workNote');
    var draft = { at: new Date().toISOString(), photos: state.photos, note: noteEl ? noteEl.value : '', checklist: {} };
    document.querySelectorAll('[data-chk]').forEach(function (sel) {
      draft.checklist[sel.getAttribute('data-chk')] = sel.value;
    });
    try { localStorage.setItem(draftKeyOf(t.id), JSON.stringify(draft)); }
    catch (_) { /* a full phone only costs the draft, never the visit */ }
  }

  /* ---------- first-run permissions ---------- */
  /* The app only works when the phone lets it take a photo, read the gallery,
     place the visit and keep a copy on the device. The first open asks for all
     four, says plainly what each is for, and does not go further until every
     one is answered. */
  var PERM_KEY = 'ktmFieldPerms.v1';
  var gateRows = [
    { key: 'camera', title: 'Camera', why: 'For site photos and proof of work.', ask: 'Allow camera' },
    { key: 'photos', title: 'Photos & gallery', why: 'To attach pictures already on this phone.', ask: 'Allow photos' },
    { key: 'location', title: 'Location', why: 'To mark where the visit was done.', ask: 'Allow location' },
    { key: 'storage', title: 'Storage', why: 'To keep your work on the phone without network.', ask: 'Allow storage' }
  ];
  var gateState = { camera: 'idle', photos: 'idle', location: 'idle', storage: 'idle' };
  var gateIcons = {
    camera: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l1.6-2h6.8L17 8h3a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="3.2"/></svg>',
    photos: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m4 17 5-5 3.5 3.5L16 12l4 4"/></svg>',
    location: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s7-5.4 7-11a7 7 0 1 0-14 0c0 5.6 7 11 7 11Z"/><circle cx="12" cy="10" r="2.6"/></svg>',
    storage: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="6" rx="7.5" ry="3"/><path d="M4.5 6v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6"/><path d="M4.5 12v6c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-6"/></svg>'
  };
  var gateAfter = null;

  function permsAccepted() {
    try {
      var raw = JSON.parse(localStorage.getItem(PERM_KEY) || 'null');
      return !!(raw && raw.done);
    } catch (_) { return false; }
  }
  function markPermsAccepted() {
    try { localStorage.setItem(PERM_KEY, JSON.stringify({ done: true, at: new Date().toISOString() })); } catch (_) {}
  }
  function gateRowHtml(row) {
    var st = gateState[row.key];
    var label = st === 'allowed' ? 'Allowed' : st === 'denied' ? 'Retry' : row.ask;
    var why = st === 'denied'
      ? 'Blocked. Allow it in the phone settings, then tap Retry.'
      : row.why;
    return '<li class="gate-row ' + st + '">' +
      '<span class="gate-ico" aria-hidden="true">' + (gateIcons[row.key] || '') + '</span>' +
      '<span class="gate-txt"><b>' + esc(row.title) + '</b><small>' + esc(why) + '</small></span>' +
      '<button type="button" class="gate-btn" data-allow="' + row.key + '"' +
        (st === 'allowed' ? ' disabled' : '') + '>' + esc(label) + '</button>' +
      '</li>';
  }
  function paintGate() {
    var list = $('#gateList');
    if (!list) return;
    list.innerHTML = gateRows.map(gateRowHtml).join('');
    var ready = gateRows.every(function (r) { return gateState[r.key] === 'allowed'; });
    var cont = $('#gateContinue');
    if (cont) cont.disabled = !ready;
    var hint = $('#gateHint');
    if (hint) hint.textContent = ready ? 'All set. Continue to the app.' : 'Allow all four to continue.';
  }
  function setGate(key, st) {
    gateState[key] = st;
    paintGate();
  }
  function gateAsk(key) {
    if (gateState[key] === 'allowed') return Promise.resolve();
    if (key === 'camera') return gateCamera();
    if (key === 'location') return gateLocation();
    if (key === 'storage') return gateStorage();
    return gatePhotos();
  }
  function gateCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setGate('camera', 'allowed');
      return Promise.resolve();
    }
    return navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      .then(function (stream) {
        stream.getTracks().forEach(function (t) { t.stop(); });
        setGate('camera', 'allowed');
      })
      .catch(function (err) {
        /* No camera on this device is not a refusal: nothing to allow. */
        var blocked = err && err.name === 'NotAllowedError';
        setGate('camera', blocked ? 'denied' : 'allowed');
      });
  }
  function gateLocation() {
    if (!navigator.geolocation) {
      setGate('location', 'allowed');
      return Promise.resolve();
    }
    return new Promise(function (resolve) {
      navigator.geolocation.getCurrentPosition(
        function () { setGate('location', 'allowed'); resolve(); },
        function () { setGate('location', 'denied'); resolve(); },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
      );
    });
  }
  function gateStorage() {
    var ok = false;
    try {
      localStorage.setItem('ktmFieldStoreCheck', '1');
      ok = localStorage.getItem('ktmFieldStoreCheck') === '1';
      localStorage.removeItem('ktmFieldStoreCheck');
    } catch (_) { ok = false; }
    if (!ok) {
      setGate('storage', 'denied');
      toast('Phone storage is blocked. Turn off private browsing, then tap Retry.', 'bad');
      return Promise.resolve();
    }
    var done = function () { setGate('storage', 'allowed'); };
    if (navigator.storage && navigator.storage.persist) {
      return navigator.storage.persist().then(done).catch(done);
    }
    done();
    return Promise.resolve();
  }
  function gatePhotos() {
    /* The browser has no separate gallery permission: the picker itself asks
       when a photo is added later. So "Allow photos" only records the answer.
       Opening the picker here made the phone look like it was uploading. */
    setGate('photos', 'allowed');
    return Promise.resolve();
  }
  function openGate(done) {
    gateAfter = done;
    if ($('#booting')) $('#booting').hidden = true;
    /* The gate owns the screen: hide the sign-in form and the app behind it. */
    $('#login').hidden = true;
    $('#app').hidden = true;
    paintGate();
    $('#gate').hidden = false;
  }
  function gateFinish() {
    markPermsAccepted();
    $('#gate').hidden = true;
    var fn = gateAfter;
    gateAfter = null;
    if (fn) fn();
  }

  /* ---------- boot ---------- */
  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    var reg = null;

    function check() { if (reg) reg.update().catch(function () {}); }

    navigator.serviceWorker.register('/sw.js').then(function (r) {
      reg = r;
      /* A deploy that landed while the app was open keeps waiting on a phone;
         ask the browser now instead of on the next cold start. */
      setTimeout(check, 3000);
    }).catch(function () {});

    window.addEventListener('load', check);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible') return;
      check();
      if (state.user && navigator.onLine !== false && $('#sheet').hidden) load().catch(function () {});
    });

    /* On the very first open there is no worker yet. Its first claim fires the
       same event as a real update, so only a page that already had one reacts. */
    var hadController = !!navigator.serviceWorker.controller;
    var reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (reloading || !hadController) return;
      reloading = true;
      var reloadedAt = 0;
      try { reloadedAt = Number(sessionStorage.getItem('ktmFieldReloadedAt') || 0) || 0; } catch (_) {}
      /* This page was already freshly loaded after an update: nothing to do. */
      if (reloadedAt && Date.now() - reloadedAt < 20000) return;
      /* New build took over: load it right away unless the engineer is busy.
         A just-taken photo or an open form is never thrown away for it. */
      if (Date.now() < captureGuardUntil || state.photos.length > 0) { showUpdateBar(); return; }
      if (!$('#sheet').hidden || !$('#installHelp').hidden || !$('#gate').hidden ||
          ($('#installGate') && !$('#installGate').hidden) ||
          (document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName))) {
        showUpdateBar();
        return;
      }
      try { sessionStorage.setItem('ktmFieldReloadedAt', String(Date.now())); } catch (_) {}
      location.reload();
    });
  }

  var pageBuild = (function () {
    var m = document.querySelector('meta[name="app-build"]');
    return m ? String(m.getAttribute('content') || '') : '';
  })();
  var buildCheckedAt = 0;

  function paintBuild() {
    var el = $('#appBuild');
    if (el && pageBuild) el.textContent = pageBuild;
  }

  /* A phone can hold an old page for a long time, and a worker whose bytes did
     not change is never reported as an update. So the build number is compared
     with the server on open and every time the engineer comes back to the app. */
  function checkBuild(force) {
    if (!pageBuild || navigator.onLine === false) return;
    if (!force && Date.now() - buildCheckedAt < 12000) return;
    buildCheckedAt = Date.now();
    /* The page itself is the version source: it is always served, and the build
       stamp already sits in its head. */
    fetch('/field.html?ts=' + Date.now(), { cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.text() : ''; })
      .then(function (html) {
        var m = /<meta name="app-build" content="([^"]+)"/.exec(html || '');
        if (m && m[1] && m[1] !== pageBuild) showUpdateBar(m[1]);
      })
      .catch(function () {});
  }

  function showUpdateBar(version) {
    var bar = $('#updateBar');
    if (!bar || !bar.hidden) return;
    if (version) {
      var label = bar.querySelector('span');
      if (label) label.textContent = 'New version ' + version + ' is ready.';
    }
    bar.hidden = false;
  }

  function boot() {
    applyTheme(readThemePref());
    paintBuild();
    checkBuild(true);
    window.addEventListener('focus', function () { checkBuild(); });
    /* A phone that sits open all day still gets the new version within a minute. */
    setInterval(function () { if (document.visibilityState === 'visible') checkBuild(); }, 60000);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') checkBuild();
    });
    registerSW();
    wireStatic();
    updateNet();

    /* Opening the link in a phone browser stops at the install screen first.
       The app itself (opened from the home screen icon) skips it. */
    if (openInstallGate()) return;
    startSession();
  }

  function startSession() {
    api('/auth/me').then(function (me) {
      state.user = me.user;
      var serverTheme = me.user && me.user.theme;
      applyTheme(serverTheme === 'dark' || serverTheme === 'light' ? serverTheme : readThemePref());
      return afterAuth();
    }).catch(function () {
      var cached = readCache();
      if (cached && navigator.onLine === false) {
        state.user = cached.user;
        applyBundle(cached);
        showApp();
        setOffline(true);
      } else {
        showLogin();
      }
    }).then(function () {
      $('#booting').hidden = true;
    });
  }

  /* Camera, gallery, location and storage are asked once, after sign in, so
     nothing fails halfway through a site visit. */
  function afterAuth() {
    if (permsAccepted()) {
      showApp();
      return load();
    }
    $('#booting').hidden = true;
    return new Promise(function (resolve) {
      openGate(function () {
        showApp();
        load().catch(function () {});
        resolve();
      });
    });
  }

  function showApp() {
    $('#login').hidden = true;
    $('#app').hidden = false;
    closeInstallHelp();
    paintUser();
    renderQueue();
  }
  function showLogin() {
    $('#app').hidden = true;
    $('#login').hidden = false;
    state.loaded = false;
    state.tasks = [];
    state.entries = [];
    state.photos = [];
    showSkeleton(false);
    var listEl = $('#list');
    if (listEl) listEl.innerHTML = '';
    var sumBox = $('#summary');
    if (sumBox) sumBox.hidden = true;
    $('#loginEmail').focus();
  }

  /* ---------- data ---------- */
  function applyBundle(bundle) {
    state.loaded = true;
    state.tasks = bundle.tasks || [];
    state.entries = bundle.workEntries || [];
    state.engineers = bundle.engineers || [];
    state.permissions = bundle.permissions || {};
    var sites = {};
    (bundle.sites || bundle.contracts || []).forEach(function (s) { sites[s.id] = s; });
    state.sites = sites;
    var schedBtn = $('#btnFieldSchedule');
    if (schedBtn) {
      var p = state.permissions || {};
      schedBtn.hidden = !(p.canTasksAssign || p.canFieldAssignOthers || p.canFieldScheduleSelf);
    }
    render();
  }

  function load() {
    return api('/amc').then(function (bundle) {
      applyBundle(bundle);
      saveCache(bundle);
      setOffline(false);
      return flushQueue();
    }).catch(function (err) {
      var cached = readCache();
      if (cached) {
        applyBundle(cached);
        setOffline(true);
      } else {
        state.loaded = true;
        showSkeleton(false);
        var sumBox = $('#summary');
        if (sumBox) sumBox.hidden = true;
        var listEl = $('#list');
        if (listEl) listEl.innerHTML = '';
        var emptyEl = $('#empty');
        if (emptyEl) {
          emptyEl.innerHTML = emptyHtml('cloud', 'Could not load your work', 'Check your network, then tap the refresh button at the top.');
          emptyEl.hidden = false;
        }
        toast(err.message || 'Could not load your work.', 'bad');
      }
    });
  }

  /* Engineers see their own visits plus visits shared with them or Everyone; managers and View-All see everything. */
  function visibleTasks() {
    var all = withQueued(state.tasks);
    var canSeeAll = state.permissions && (state.permissions.canFieldViewAll || state.permissions.canTasksAssign || state.permissions.isBoss);
    if (canSeeAll) return all;
    var myId = state.user && state.user.id;
    return all.filter(function (t) {
      if (t.visibilityMode === 'everyone') return true;
      if (Array.isArray(t.visibleTo) && myId && t.visibleTo.indexOf(myId) !== -1) return true;
      return Boolean(t.assignedTo && t.assignedTo === myId);
    });
  }

  function tasksForTab() {
    var list = visibleTasks();
    var today = todayISO();
    if (state.tab === 'done') {
      return list.filter(function (t) { return t.status === 'Done'; })
        .sort(function (a, b) { return String(b.completedAt || '').localeCompare(String(a.completedAt || '')); })
        .slice(0, 40);
    }
    var open = list.filter(function (t) { return t.status !== 'Done'; });
    if (state.tab === 'today') {
      open = open.filter(function (t) { return !t.scheduledDate || t.scheduledDate <= today; });
    }
    return open.sort(function (a, b) {
      return String(a.dueDate || a.scheduledDate || '').localeCompare(String(b.dueDate || b.scheduledDate || ''));
    });
  }

  /* ---------- rendering ---------- */
  var EMPTY_ICONS = {
    today: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M8 3v4M16 3v4M3 10h18"/><path d="m9 15 2 2 4-4"/></svg>',
    open: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 4h8a2 2 0 0 1 2 2v14l-6-3-6 3V6a2 2 0 0 1 2-2Z"/></svg>',
    done: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m8.5 12.2 2.4 2.4 4.6-4.8"/></svg>',
    cloud: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M4 4l16 16"/><path d="M9 12h6"/></svg>'
  };
  function emptyHtml(icon, title, text) {
    return '<span class="empty-ico" aria-hidden="true">' + (EMPTY_ICONS[icon] || EMPTY_ICONS.today) + '</span>' +
      '<b>' + esc(title) + '</b><small>' + esc(text) + '</small>';
  }
  function showSkeleton(on) {
    var sk = $('#skeleton');
    if (!sk) return;
    sk.hidden = !on;
    if (on) {
      var list = $('#list');
      if (list) list.innerHTML = '';
      var empty = $('#empty');
      if (empty) empty.hidden = true;
    }
  }
  function playListSwap() {
    var list = $('#list');
    if (!list || !state.loaded) return;
    list.classList.remove('list-swap');
    void list.offsetWidth;
    list.classList.add('list-swap');
  }
  function swapSheetBody() {
    var body = $('#sheetBody');
    if (!body) return;
    body.classList.remove('panel-in');
    void body.offsetWidth;
    body.classList.add('panel-in');
  }
  function setActionBusy(on) {
    Array.prototype.forEach.call(document.querySelectorAll('#sheetActions .btn'), function (b) {
      b.disabled = !!on;
      var primary = b.classList.contains('primary');
      if (on) {
        if (primary) {
          b.classList.add('is-busy');
          if (!b.getAttribute('data-label')) b.setAttribute('data-label', b.textContent);
          b.textContent = 'Saving…';
        }
      } else {
        b.classList.remove('is-busy');
        var label = b.getAttribute('data-label');
        if (label) { b.textContent = label; b.removeAttribute('data-label'); }
      }
    });
  }
  function render() {
    var list = $('#list');
    if (!state.loaded) {
      showSkeleton(true);
      return;
    }
    showSkeleton(false);
    var items = tasksForTab();
    var pending = readQueue();
    list.innerHTML = items.map(function (t) {
      var queued = pending.some(function (q) { return q.payload && q.payload.taskId === t.id; });
      var due = t.dueDate || t.scheduledDate || '';
      var dur = Math.max(1, Number(t.durationDays) || 1);
      var chips = [];
      chips.push('<span class="chip type">' + esc(t.type) + '</span>');
      chips.push('<span class="chip ' + statusClass(t.status) + '">' + esc(t.status) + '</span>');
      if (dur > 1 && due > t.scheduledDate) chips.push('<span class="chip">' + dur + 'd · last ' + esc(dayLabel(due)) + '</span>');
      if (t.visibilityMode === 'everyone') chips.push('<span class="chip done">Everyone</span>');
      else if (t.visibilityMode === 'selected') chips.push('<span class="chip scheduled">Shared</span>');
      if (t.isOverdue) chips.push('<span class="chip overdue">Overdue</span>');
      if (queued) chips.push('<span class="chip progress">Waiting to sync</span>');
      if (t.photosCount) chips.push('<span class="chip">' + t.photosCount + ' photo' + (t.photosCount > 1 ? 's' : '') + '</span>');
      return '<button class="card st-' + statusClass(t.status) + '" data-task="' + esc(t.id) + '" type="button">' +
        '<div class="card-top"><div>' +
          '<div class="site-code">' + esc(t.siteCode || 'Site') + '</div>' +
          '<h3>' + esc(t.siteName || t.customerName || 'Site visit') + '</h3>' +
        '</div><span class="chip ' + (t.status === 'Done' ? 'done' : 'scheduled') + '">' +
          esc(dayLabel(t.scheduledDate)) + '</span></div>' +
        '<div class="chips">' + chips.join('') + '</div>' +
        '<div class="card-meta">' +
          (t.location ? '<span>' + esc(t.location) + '</span>' : '') +
          (t.capacityKw ? '<span><b>' + esc(t.capacityKw) + ' kWp</b></span>' : '') +
          (t.assignedName ? '<span>' + esc(t.assignedName) + '</span>' : '') +
        '</div></button>';
    }).join('');

    renderSummary(items);
    var empty = $('#empty');
    empty.hidden = items.length > 0;
    if (!items.length) {
      if (state.tab === 'done') empty.innerHTML = emptyHtml('done', 'No completed visits yet', 'Visits you close show here with their photos and notes.');
      else if (state.tab === 'today') empty.innerHTML = emptyHtml('today', 'All clear for today', 'Nothing due today. Open the Open tab for later visits.');
      else empty.innerHTML = emptyHtml('open', 'No open visits', 'Visits scheduled by the office show here.');
    }
  }

  function renderSummary(items) {
    var box = $('#summary');
    if (!box) return;
    if (state.tab !== 'today') { box.hidden = true; return; }
    var total = items.length;
    var overdue = items.filter(function (t) { return t.isOverdue; }).length;
    var queued = sendable(readQueue()).length;
    if (!total && !queued) { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML =
      '<div class="stat"><span class="stat-k">Due today</span><b class="stat-v">' + total + '</b></div>' +
      '<div class="stat' + (overdue ? ' stat-bad' : '') + '"><span class="stat-k">Overdue</span><b class="stat-v">' + overdue + '</b></div>' +
      '<div class="stat' + (queued ? ' stat-warn' : '') + '"><span class="stat-k">To sync</span><b class="stat-v">' + queued + '</b></div>';
  }

  function statusClass(status) {
    if (status === 'Done') return 'done';
    if (status === 'In progress') return 'progress';
    if (status === 'Hold') return 'hold';
    return 'scheduled';
  }

  function renderQueue() {
    var items = readQueue();
    var box = $('#queueBox');
    box.hidden = !items.length;
    $('#queueCount').textContent = String(items.length);
    $('#queueList').innerHTML = items.map(function (q) {
      return '<li class="' + (q.error ? 'failed' : '') + '"><span class="dot"></span><span>' +
        esc(q.label || 'Work update') +
        '<small>' + (q.error ? 'Rejected: ' + esc(q.error) : 'Saved on this phone - will sync when online') + '</small>' +
        '</span>' +
        (q.error ? '<button type="button" class="q-drop" data-drop="' + esc(q.id) + '">Remove</button>' : '') +
        '</li>';
    }).join('');
    render();
  }

  /* ---------- network state ---------- */
  function setOffline(offline) {
    var bar = $('#netbar');
    var queued = sendable(readQueue()).length;
    if (!offline) {
      bar.hidden = !queued;
      if (queued) bar.textContent = queued + ' update' + (queued > 1 ? 's' : '') + ' waiting to sync…';
      bar.classList.remove('off');
      return;
    }
    bar.hidden = false;
    bar.classList.add('off');
    var cached = readCache();
    bar.textContent = 'Offline · showing work saved at ' + (cached ? timeOf(cached.at) : 'last sync') +
      (queued ? ' · ' + queued + ' update' + (queued > 1 ? 's' : '') + ' waiting' : '');
  }
  function updateNet() { setOffline(!navigator.onLine); }

  /* ---------- sheet ---------- */
  function openSheet(task) {
    state.current = task;
    var draft = readDraft(task.id);
    state.draft = draft || null;
    state.photos = draft && Array.isArray(draft.photos) ? draft.photos : [];
    $('#sheetTitle').textContent = task.siteName || task.customerName || 'Site';
    $('#sheetSub').textContent = [task.siteCode, task.type, dayLabel(task.scheduledDate)].filter(Boolean).join(' · ');
    renderSheet();
    $('#sheet').hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closeSheet() {
    $('#sheet').hidden = true;
    state.current = null;
    state.photos = [];
    state.draft = null;
    document.body.style.overflow = '';
  }

  function entriesFor(taskId) {
    return state.entries.filter(function (e) { return e.taskId === taskId; })
      .sort(function (a, b) { return String(a.at || '').localeCompare(String(b.at || '')); });
  }

  function renderSheet() {
    var t = state.current;
    if (!t) return;
    var site = state.sites[t.siteId] || {};
    var phone = t.phone || site.phone || '';
    var maps = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent([t.siteName, t.location, site.city].filter(Boolean).join(', '));
    var entries = entriesFor(t.id);

    var due = t.dueDate || t.scheduledDate || '';
    var dur = Math.max(1, Number(t.durationDays) || 1);
    var visTxt = t.visibilityMode === 'everyone'
      ? 'Everyone'
      : t.visibilityMode === 'selected'
        ? ((t.visibleNames && t.visibleNames.length) ? t.visibleNames.join(', ') : 'Selected')
        : ('Only ' + (t.assignedName || 'Assigned'));

    var body = '<div class="facts">' +
      '<div><span class="k">Scheduled</span><span class="v">' + esc(dayLabel(t.scheduledDate)) + '</span></div>' +
      '<div><span class="k">Complete by</span><span class="v">' + esc(dayLabel(due)) + (dur > 1 ? ' (' + dur + 'd)' : '') + '</span></div>' +
      '<div><span class="k">Status</span><span class="v">' + esc(t.status) + '</span></div>' +
      '<div><span class="k">Visit type</span><span class="v">' + esc(t.type) + '</span></div>' +
      '<div><span class="k">Capacity</span><span class="v">' + esc(t.capacityKw ? t.capacityKw + ' kWp' : '-') + '</span></div>' +
      '<div><span class="k">Engineer</span><span class="v">' + esc(t.assignedName || 'Unassigned') + '</span></div>' +
      '<div><span class="k">Visible in app</span><span class="v">' + esc(visTxt) + '</span></div>' +
      '</div>';

    body += '<div class="actions-line">' +
      (phone ? '<a class="link-btn" href="tel:' + esc(phone) + '">Call customer</a>' : '') +
      '<a class="link-btn" href="' + esc(maps) + '" target="_blank" rel="noopener">Open in Maps</a></div>';

    if (t.serviceScope && t.serviceScope !== 'Not confirmed') {
      body += '<p class="muted">Scope: ' + esc(t.serviceScope) + '</p>';
    }
    if (t.notes) body += '<p class="muted">Office note: ' + esc(t.notes) + '</p>';
    if (t.holdReason) body += '<p class="muted">On hold: ' + esc(t.holdReason) + '</p>';

    if (entries.length) {
      body += '<ul class="timeline">' + entries.map(function (e) {
        var bits = [];
        if (e.note) bits.push(esc(e.note));
        if (e.holdReason) bits.push('Reason: ' + esc(e.holdReason));
        if (e.photoCount) bits.push(e.photoCount + ' photo' + (e.photoCount > 1 ? 's' : ''));
        return '<li><div><b>' + esc(kindLabel(e.kind)) + ' · ' + esc(e.byName || '') + ' · ' + esc(timeOf(e.at)) +
          '</b>' + (bits.length ? '<p>' + bits.join(' · ') + '</p>' : '') + '</div></li>';
      }).join('') + '</ul>';
    }

    var waiting = readQueue().filter(function (q) { return q && q.payload && q.payload.taskId === t.id; });
    if (waiting.length) {
      body += '<ul class="timeline">' + waiting.map(function (q) {
        return '<li><div><b>' + esc(kindLabel(q.payload.kind)) + ' · ' + esc(timeOf(q.createdAt)) + '</b><p>' +
          (q.error ? 'Not accepted: ' + esc(q.error) : 'Saved on this phone. It is sent when the network is back.') +
          '</p></div></li>';
      }).join('') + '</ul>';
    }

    $('#sheetBody').innerHTML = body;

    var actions = '';
    if (t.status === 'Scheduled') {
      actions = '<button class="btn primary" data-act="start" type="button">Start work</button>';
    } else if (t.status === 'In progress') {
      actions = '<button class="btn primary" data-act="complete" type="button">Complete visit</button>' +
        '<button class="btn warn" data-act="hold" type="button">Put on hold</button>';
    } else if (t.status === 'Hold') {
      actions = '<button class="btn primary" data-act="resume" type="button">Resume work</button>';
    } else {
      actions = '<p class="muted" style="text-align:center">Completed ' +
        esc(t.completedAt ? timeOf(t.completedAt) + ' · ' + new Date(t.completedAt).toLocaleDateString() : '') + '</p>';
    }
    $('#sheetActions').innerHTML = actions;
    var sb = $('#sheetBody');
    if (sb) sb.scrollTop = 0;
    swapSheetBody();
  }

  function kindLabel(kind) {
    return { start: 'Started', hold: 'On hold', resume: 'Resumed', complete: 'Completed' }[kind] || kind;
  }

  /* ---------- complete form ---------- */
  var CHECK_ITEMS = [
    ['modules', 'Module cleaning'],
    ['inverter', 'Inverter & string'],
    ['acdb', 'ACDB / DCDB'],
    ['earthing', 'Earthing & structure']
  ];

  function renderCompleteForm() {
    var t = state.current;
    var cleaning = t.type === 'Cleaning' && !String(t.serviceScope || '').includes('Only visit');
    var rows = CHECK_ITEMS.map(function (item) {
      var key = item[0];
      var disabled = key === 'modules' && !cleaning;
      var value = disabled ? 'N/A (Visit only)' : 'Checked – OK';
      var opts = disabled
        ? '<option>N/A (Visit only)</option>'
        : ['Checked – OK', 'Cleaned', 'Issue found'].map(function (o) {
            return '<option>' + o + '</option>';
          }).join('');
      return '<div class="check-row"><span>' + esc(item[1]) + '</span>' +
        '<select data-chk="' + key + '"' + (disabled ? ' disabled' : '') + '>' + opts + '</select></div>';
    }).join('');

    $('#sheetBody').innerHTML =
      '<div class="field"><span>Site checklist</span><div class="check-grid">' + rows + '</div></div>' +
      '<div class="field"><span>Photos</span><div class="photos" id="photoGrid"></div>' +
      '<p class="muted">Up to ' + MAX_PHOTOS + ' photos. They are compressed on the phone first.</p></div>' +
      '<div class="field"><span>Work note</span>' +
      '<textarea id="workNote" placeholder="What was done, parts used, anything the office should know"></textarea></div>';

    renderPhotos();
    /* A draft from a reloaded page comes back exactly as it was left. */
    var draft = state.draft;
    if (draft) {
      if (draft.note && $('#workNote')) $('#workNote').value = draft.note;
      if (draft.checklist) {
        document.querySelectorAll('[data-chk]').forEach(function (sel) {
          var v = draft.checklist[sel.getAttribute('data-chk')];
          if (v && !sel.disabled) sel.value = v;
        });
      }
    }
    $('#sheetActions').innerHTML =
      '<button class="btn primary" data-act="submit-complete" type="button">Submit completion</button>' +
      '<button class="btn ghost" data-act="back" type="button">Back</button>';
    var sb = $('#sheetBody');
    if (sb) sb.scrollTop = 0;
    swapSheetBody();
  }

  function renderPhotos() {
    var grid = $('#photoGrid');
    if (!grid) return;
    grid.innerHTML = state.photos.map(function (p, i) {
      return '<div class="photo"><img alt="Site photo ' + (i + 1) + '" src="' + p.dataUrl + '" loading="lazy" decoding="async">' +
        '<button type="button" class="photo-save" data-save-photo="' + i + '" aria-label="Save photo to phone" title="Save to phone">' +
          '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg>' +
        '</button>' +
        '<button type="button" data-drop-photo="' + i + '" aria-label="Remove photo">✕</button></div>';
    }).join('') +
      (state.photoBusy ? '<div class="photo photo-busy" role="status" aria-label="Preparing photo"><span class="spin"></span></div>' : '') +
      (state.photos.length < MAX_PHOTOS
        ? '<label class="photo-add">Add<input id="photoInput" type="file" accept="image/*" capture="environment" hidden></label>'
        : '');
    var input = $('#photoInput');
    if (input) input.addEventListener('change', onPhotoPicked);
  }

  function onPhotoPicked(ev) {
    var file = ev.target.files && ev.target.files[0];
    if (!file) return;
    captureGuardUntil = Date.now() + 180000;
    state.photoBusy += 1;
    renderPhotos();
    toast('Preparing photo…');
    compress(file).then(function (dataUrl) {
      state.photos.push({ label: 'Site', caption: '', dataUrl: dataUrl });
      state.photoBusy = Math.max(0, state.photoBusy - 1);
      renderPhotos();
      saveDraft();
      toast('Photo added', 'good');
    }).catch(function () {
      state.photoBusy = Math.max(0, state.photoBusy - 1);
      renderPhotos();
      toast('That photo could not be read.', 'bad');
    });
  }

  /* The camera inside the app hands the shot to the app only: no browser can
     write into the phone gallery. This sends the same full JPEG to the phone's
     Downloads folder, which Android Photos and most gallery apps list. */
  function savePhotoToPhone(dataUrl, index) {
    if (!dataUrl) return;
    var t = state.current || {};
    var code = String(t.siteCode || 'site').replace(/[^A-Za-z0-9]+/g, '') || 'site';
    var name = 'KTM-' + code + '-' + todayISO().replace(/-/g, '') + '-' + (Number(index) + 1) + '.jpg';
    try {
      var a = document.createElement('a');
      a.href = dataUrl;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      toast('Saved to phone downloads', 'good');
    } catch (_) {
      toast('This phone did not allow the save.', 'bad');
    }
  }

  function compress(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        var max = 1280;
        var scale = Math.min(1, max / Math.max(img.width, img.height));
        var canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        var quality = 0.72;
        var out = canvas.toDataURL('image/jpeg', quality);
        while (out.length > 320000 && quality > 0.3) {
          quality -= 0.12;
          out = canvas.toDataURL('image/jpeg', quality);
        }
        URL.revokeObjectURL(url);
        if (out.length > 480000) reject(new Error('too big'));
        else resolve(out);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('unreadable')); };
      img.src = url;
    });
  }

  function renderHoldForm() {
    $('#sheetBody').innerHTML = '<div class="field"><span>Why is this visit on hold?</span>' +
      '<textarea id="holdReason" placeholder="Customer not available, site locked, spare part missing…"></textarea></div>';
    $('#sheetActions').innerHTML =
      '<button class="btn warn" data-act="submit-hold" type="button">Put on hold</button>' +
      '<button class="btn ghost" data-act="back" type="button">Back</button>';
    var sb = $('#sheetBody');
    if (sb) sb.scrollTop = 0;
    swapSheetBody();
  }

  /* ---------- actions ---------- */
  /* Resolves with 'sent' or 'queued'. Rejects when the update is neither sent
     nor stored: the server refused it, or the phone has no room left. The open
     form then stays as it is, so nothing typed or photographed is lost. */
  function submitWork(payload, label) {
    if (state.busy) return Promise.resolve('busy');
    state.busy = true;
    setActionBusy(true);
    haptic(10);
    var finish = function () { state.busy = false; setActionBusy(false); };
    var keep = function () {
      if (!enqueue(payload, label)) throw new Error('Not saved');
      /* The visit has moved on, on this phone. Close the form like a sent one;
         the list and the next open of the visit show the new state. */
      closeSheet();
      return 'queued';
    };
    if (!navigator.onLine) {
      try { var how = keep(); finish(); return Promise.resolve(how); }
      catch (e) { finish(); return Promise.reject(e); }
    }
    return api('/amc/work', { method: 'POST', body: payload }).then(function () {
      toast('Saved', 'good');
      closeSheet();
      return load().then(function () { return 'sent'; });
    }, function (err) {
      if (err.status && err.status >= 400 && err.status < 500) {
        toast(err.message, 'bad');
        throw err;
      }
      return keep();
    }).then(function (how) { finish(); return how; }, function (e) { finish(); throw e; });
  }

  function enqueue(payload, label) {
    var items = readQueue();
    items.push({ id: 'q' + Date.now() + Math.random().toString(16).slice(2, 6), payload: payload, label: label, createdAt: new Date().toISOString() });
    if (!writeQueue(items)) {
      toast('Phone storage is full. Go online so the saved work is sent, then try again.', 'bad');
      return false;
    }
    setOffline(!navigator.onLine);
    toast('Saved on the phone - will sync when online', 'good');
    return true;
  }

  /* Sends the waiting updates in the order they were made, one run at a time.
     An update the server refused stays in the list with its reason and is not
     sent again. It must never keep this running: before, one refused update
     made the app fetch the work list from the server again and again without
     a pause, for as long as it was open. */
  var flushing = null;
  function flushQueue() {
    if (flushing) return flushing.catch(function () {});
    var items = sendable(readQueue());
    if (!items.length || !navigator.onLine) { renderQueue(); return Promise.resolve(); }
    var chain = Promise.resolve();
    items.forEach(function (item) {
      chain = chain.then(function () {
        return api('/amc/work', { method: 'POST', body: item.payload }).then(function () {
          markSent(item.payload);
          writeQueue(readQueue().filter(function (q) { return q.id !== item.id; }));
        }, function (err) {
          if (!(err.status && err.status >= 400 && err.status < 500)) throw err;
          writeQueue(readQueue().map(function (q) {
            if (q.id === item.id) q.error = err.message;
            return q;
          }));
        });
      });
    });
    var done = function () { flushing = null; };
    flushing = chain.then(done, function (e) { done(); throw e; });
    /* The work list is read once more. load() comes back here, and by then only
       refused updates can be left; those are not sendable, so it stops. */
    return flushing.then(function () { return load(); }).catch(function () {
      setOffline(true);
    });
  }

  function startOrResume(kind) {
    var t = state.current;
    submitWork({ taskId: t.id, kind: kind, workDate: todayISO() }, kind === 'start' ? 'Started ' + t.siteName : 'Resumed ' + t.siteName)
      .catch(function () {});
  }

  function submitComplete() {
    var t = state.current;
    var checklist = {};
    document.querySelectorAll('[data-chk]').forEach(function (sel) {
      checklist[sel.getAttribute('data-chk')] = sel.value;
    });
    var note = ($('#workNote') && $('#workNote').value || '').trim();
    if (state.photos.length === 0 && !note) {
      toast('Add a photo or a short note before closing the visit.', 'bad');
      return;
    }
    if (state.busy) return;
    /* The draft and the waiting update share the phone's storage, so the draft
       goes first to make room. If the visit is then neither sent nor stored,
       the draft is written back from the form, which is still open. */
    var id = t.id;
    clearDraft(id);
    state.draft = null;
    submitWork({
      taskId: id,
      kind: 'complete',
      workDate: todayISO(),
      note: note,
      checklist: checklist,
      photos: state.photos
    }, 'Completed ' + t.siteName).catch(function () {
      if (state.current && state.current.id === id) saveDraft();
    });
  }

  function submitHold() {
    var t = state.current;
    var reason = ($('#holdReason') && $('#holdReason').value || '').trim();
    if (!reason) { toast('Write why the visit is on hold.', 'bad'); return; }
    submitWork({ taskId: t.id, kind: 'hold', workDate: todayISO(), holdReason: reason }, 'On hold · ' + t.siteName)
      .catch(function () {});
  }

  /* ---------- wiring ---------- */
  function wireStatic() {
    $('#loginForm').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var btn = $('#loginBtn');
      var err = $('#loginError');
      err.hidden = true;
      btn.disabled = true;
      btn.textContent = 'Signing in…';
      api('/auth/login', {
        method: 'POST',
        body: { email: $('#loginEmail').value.trim(), password: $('#loginPass').value }
      }).then(function (res) {
        state.user = res.user;
        return afterAuth();
      }).catch(function (e) {
        err.textContent = e.message || 'Could not sign in.';
        err.hidden = false;
      }).then(function () {
        btn.disabled = false;
        btn.textContent = 'Sign in';
      });
    });

    $('#userChip').addEventListener('click', openProfile);
    var refreshBtn = $('#refreshBtn');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', function () {
        if (refreshBtn.classList.contains('is-spinning')) return;
        refreshBtn.classList.add('is-spinning');
        haptic(6);
        load().then(function () {
          var off = $('#netbar') && $('#netbar').classList.contains('off');
          toast(off ? 'Offline - showing saved work' : 'Work is up to date', off ? '' : 'good');
        }).catch(function () {}).then(function () {
          refreshBtn.classList.remove('is-spinning');
        });
      });
    }
    $('#profile').addEventListener('click', function (ev) {
      if (ev.target.closest('[data-close]')) closeProfile();
    });
    $('#pfSave').addEventListener('click', saveProfile);
    $('#pfSignout').addEventListener('click', signOut);
    $('#pfTheme').addEventListener('click', function (ev) {
      var choice = ev.target.closest('[data-theme]');
      if (choice) applyTheme(choice.getAttribute('data-theme'));
    });
    $('#pfInstall').addEventListener('click', function () { closeProfile(); promptInstall(); });
    $('#pfCopy').addEventListener('click', copyAppLink);
    if (window.matchMedia) {
      var darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
      var onScheme = function () { if ((state.theme || 'system') === 'system') applyTheme('system'); };
      if (darkQuery.addEventListener) darkQuery.addEventListener('change', onScheme);
      else if (darkQuery.addListener) darkQuery.addListener(onScheme);
    }

    document.querySelectorAll('.tab[data-tab]').forEach(function (tab) {
      tab.setAttribute('aria-selected', tab.classList.contains('on') ? 'true' : 'false');
      tab.addEventListener('click', function () {
        document.querySelectorAll('.tab[data-tab]').forEach(function (t) {
          t.classList.remove('on');
          t.setAttribute('aria-selected', 'false');
        });
        tab.classList.add('on');
        tab.setAttribute('aria-selected', 'true');
        state.tab = tab.getAttribute('data-tab');
        haptic(6);
        render();
        playListSwap();
      });
    });

    function renderFSchedMembers() {
      var canOthers = !!(state.permissions && (state.permissions.canTasksAssign || state.permissions.canFieldAssignOthers));
      var mode = canOthers ? ($('#fSchedVisibility').value || 'assigned') : 'assigned';
      $('#fSchedMembersWrap').hidden = mode !== 'selected';
      if (mode !== 'selected') return;
      var primaryId = $('#fSchedAssignee').value || '';
      $('#fSchedMembersList').innerHTML = (state.engineers || []).map(function (m) {
        var isPrim = m.id === primaryId;
        return '<label class="switch"><span>' + esc(m.name || 'Member') + (isPrim ? ' (Primary)' : '') + '</span>' +
          '<input type="checkbox" value="' + esc(m.id) + '"' + (isPrim ? ' checked disabled' : '') + '></label>';
      }).join('');
    }

    function openScheduleSheet() {
      var siteList = Object.keys(state.sites || {}).map(function (k) { return state.sites[k]; });
      if (!siteList.length) { toast('No AMC sites found yet.'); return; }
      $('#fSchedSite').innerHTML = siteList.map(function (s) {
        return '<option value="' + esc(s.id) + '">' + esc((s.siteCode ? s.siteCode + ' · ' : '') + (s.siteName || s.customerName || 'Site')) + '</option>';
      }).join('');
      var start = todayISO();
      $('#fSchedDate').value = start;
      $('#fSchedDuration').value = '1';
      $('#fSchedDueDate').min = start;
      $('#fSchedDueDate').value = start;
      $('#fSchedNotes').value = '';
      var canOthers = !!(state.permissions && (state.permissions.canTasksAssign || state.permissions.canFieldAssignOthers));
      var assignSel = $('#fSchedAssignee');
      if (canOthers) {
        assignSel.disabled = false;
        assignSel.innerHTML = (state.engineers || []).map(function (m) {
          return '<option value="' + esc(m.id) + '" data-name="' + esc(m.name || '') + '">' + esc(m.name || 'Engineer') + '</option>';
        }).join('');
        if (state.user && state.user.id) assignSel.value = state.user.id;
        $('#fSchedVisWrap').hidden = false;
        $('#fSchedVisibility').value = 'assigned';
      } else {
        var meId = (state.user && state.user.id) || '';
        var meName = (state.user && state.user.name) || 'Me';
        assignSel.innerHTML = '<option value="' + esc(meId) + '" data-name="' + esc(meName) + '">Myself (' + esc(meName) + ')</option>';
        assignSel.disabled = true;
        $('#fSchedVisWrap').hidden = true;
        $('#fSchedVisibility').value = 'assigned';
      }
      renderFSchedMembers();
      $('#scheduleSheet').hidden = false;
    }

    function closeScheduleSheet() { $('#scheduleSheet').hidden = true; }

    if ($('#btnFieldSchedule')) $('#btnFieldSchedule').addEventListener('click', openScheduleSheet);
    if ($('#scheduleSheet')) {
      $('#scheduleSheet').addEventListener('click', function (ev) {
        if (ev.target.closest('[data-close-sched]')) closeScheduleSheet();
      });
      $('#fSchedVisibility').addEventListener('change', renderFSchedMembers);
      $('#fSchedAssignee').addEventListener('change', renderFSchedMembers);
      $('#fSchedDate').addEventListener('change', function () {
        var s = $('#fSchedDate').value || todayISO();
        var d = Math.max(1, Math.round(Number($('#fSchedDuration').value) || 1));
        $('#fSchedDueDate').min = s;
        $('#fSchedDueDate').value = addDaysISO(s, d - 1);
      });
      $('#fSchedDuration').addEventListener('input', function () {
        var s = $('#fSchedDate').value || todayISO();
        var d = Math.max(1, Math.round(Number($('#fSchedDuration').value) || 1));
        $('#fSchedDueDate').value = addDaysISO(s, d - 1);
      });
      $('#fSchedDueDate').addEventListener('change', function () {
        var s = $('#fSchedDate').value || todayISO();
        var due = $('#fSchedDueDate').value || s;
        if (due < s) { $('#fSchedDueDate').value = s; $('#fSchedDuration').value = '1'; return; }
        var days = Math.max(1, Math.round((Date.parse(due + 'T00:00:00Z') - Date.parse(s + 'T00:00:00Z')) / 86400000) + 1);
        $('#fSchedDuration').value = String(days);
      });
      $('#fSchedSave').addEventListener('click', function () {
        var canOthers = !!(state.permissions && (state.permissions.canTasksAssign || state.permissions.canFieldAssignOthers));
        var assignSel = $('#fSchedAssignee');
        var assignedTo = assignSel.value || (state.user && state.user.id) || '';
        var opt = assignSel.options[assignSel.selectedIndex];
        var assignedName = (opt && opt.getAttribute('data-name')) || (state.user && state.user.name) || '';
        var plannedDate = $('#fSchedDate').value || todayISO();
        var durationDays = Math.max(1, Math.round(Number($('#fSchedDuration').value) || 1));
        var dueDate = $('#fSchedDueDate').value || addDaysISO(plannedDate, durationDays - 1);
        var visibilityMode = canOthers ? ($('#fSchedVisibility').value || 'assigned') : 'assigned';
        var visibleTo = visibilityMode === 'selected'
          ? Array.prototype.map.call(document.querySelectorAll('#fSchedMembersList input[type="checkbox"]:checked'), function (cb) { return cb.value; })
          : (assignedTo ? [assignedTo] : []);
        var btn = $('#fSchedSave');
        if (btn.disabled) return;
        btn.disabled = true;
        btn.textContent = 'Scheduling…';
        api('/amc/tasks', {
          method: 'POST',
          body: {
            siteId: $('#fSchedSite').value,
            taskType: $('#fSchedType').value || 'Cleaning',
            type: $('#fSchedType').value || 'Cleaning',
            plannedDate: plannedDate,
            scheduledDate: plannedDate,
            dueDate: dueDate,
            durationDays: durationDays,
            visibilityMode: visibilityMode,
            visibleTo: visibleTo,
            assignedTo: assignedTo,
            assignedName: assignedName,
            notes: $('#fSchedNotes').value.trim()
          }
        }).then(function () {
          closeScheduleSheet();
          toast('Visit scheduled', 'good');
          return load();
        }).catch(function (err) {
          toast((err && err.message) || 'Could not schedule visit', 'bad');
        }).then(function () {
          btn.disabled = false;
          btn.textContent = 'Schedule';
        });
      });
    }

    $('#list').addEventListener('click', function (ev) {
      var card = ev.target.closest('[data-task]');
      if (!card) return;
      var task = withQueued(state.tasks).find(function (t) { return t.id === card.getAttribute('data-task'); });
      if (task) { haptic(8); openSheet(task); }
    });

    $('#sheet').addEventListener('click', function (ev) {
      if (ev.target.closest('[data-close]')) { closeSheet(); return; }
      var save = ev.target.closest('[data-save-photo]');
      if (save) {
        var idx = Number(save.getAttribute('data-save-photo'));
        var pic = state.photos[idx];
        if (pic) savePhotoToPhone(pic.dataUrl, idx);
        return;
      }
      var drop = ev.target.closest('[data-drop-photo]');
      if (drop) {
        state.photos.splice(Number(drop.getAttribute('data-drop-photo')), 1);
        renderPhotos();
        saveDraft();
        return;
      }
      var btn = ev.target.closest('[data-act]');
      if (!btn) return;
      var act = btn.getAttribute('data-act');
      if (act === 'start') startOrResume('start');
      else if (act === 'resume') startOrResume('resume');
      else if (act === 'hold') renderHoldForm();
      else if (act === 'back') renderSheet();
      else if (act === 'complete') renderCompleteForm();
      else if (act === 'submit-complete') submitComplete();
      else if (act === 'submit-hold') submitHold();
    });

    /* Permissions gate: rows are re-rendered as each answer lands, so the
       buttons are handled here once by delegation. */
    if ($('#gateList')) {
      $('#gateList').addEventListener('click', function (ev) {
        var btn = ev.target.closest('[data-allow]');
        if (btn && !btn.disabled) gateAsk(btn.getAttribute('data-allow'));
      });
      $('#gateAll').addEventListener('click', function () {
        ['camera', 'location', 'storage', 'photos'].reduce(function (chain, key) {
          return chain.then(function () { return gateAsk(key); });
        }, Promise.resolve());
      });
      $('#gateContinue').addEventListener('click', gateFinish);
    }

    /* The note and the checklist are kept with the photos, so a reload puts
       the whole form back instead of an empty one. */
    $('#sheet').addEventListener('input', function (ev) {
      if (!state.current) return;
      if (ev.target.id === 'workNote' || ev.target.closest('[data-chk]')) saveDraft();
    });

    syncInstallCard();
    window.addEventListener('beforeinstallprompt', function (ev) {
      ev.preventDefault();
      deferredInstall = ev;
      syncInstallCard();
    });
    window.addEventListener('appinstalled', function () {
      deferredInstall = null;
      $('#installCard').hidden = true;
      markInstalled();
      var gate = $('#installGate');
      if (gate && !gate.hidden) installDone();
    });
    if ($('#igInstall')) {
      $('#igInstall').addEventListener('click', igInstallClick);
      $('#igHow').addEventListener('click', openInstallHelp);
      $('#igOpen').addEventListener('click', openInstallHelp);
      $('#igSkip').addEventListener('click', continueInBrowser);
    }
    $('#installBtn').addEventListener('click', promptInstall);
    $('#copyLinkBtn').addEventListener('click', copyAppLink);
    $('#loginInstall').addEventListener('click', openInstallHelp);
    $('#installHelp').addEventListener('click', function (ev) {
      if (ev.target.closest('[data-close]')) closeInstallHelp();
    });
    $('#updateNow').addEventListener('click', function () {
      $('#updateBar').hidden = true;
      try { sessionStorage.setItem('ktmFieldReloadedAt', String(Date.now())); } catch (_) {}
      /* A plain reload may come straight from the browser cache, so the page is
         opened with a new URL that the cache cannot answer. */
      location.replace(location.pathname + '?u=' + Date.now());
    });
    $('#installClose').addEventListener('click', function () {
      $('#installCard').hidden = true;
      try { localStorage.setItem('ktmFieldInstallDismissed', String(Date.now())); } catch (_) {}
    });

    $('#retryQueue').addEventListener('click', function () { flushQueue(); });
    $('#queueList').addEventListener('click', function (ev) {
      var drop = ev.target.closest('[data-drop]');
      if (!drop) return;
      if (!window.confirm('Remove this update from the phone? Its note and photos are deleted.')) return;
      writeQueue(readQueue().filter(function (q) { return q.id !== drop.getAttribute('data-drop'); }));
      updateNet();
    });
    window.addEventListener('online', function () { updateNet(); flushQueue(); });
    window.addEventListener('offline', function () { updateNet(); });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && !$('#profile').hidden) { closeProfile(); return; }
      if (ev.key === 'Escape' && !$('#installHelp').hidden) { closeInstallHelp(); return; }
      if (ev.key === 'Escape' && $('#scheduleSheet') && !$('#scheduleSheet').hidden) { closeScheduleSheet(); return; }
      if (ev.key === 'Escape' && !$('#sheet').hidden) closeSheet();
    });
  }

  /* ---------- install the app on a phone ---------- */
  var deferredInstall = null;

  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;
  }
  function isIos() { return /iphone|ipad|ipod/i.test(navigator.userAgent); }

  /* ---------- install first, then sign in ---------- */
  var INSTALL_KEY = 'ktmFieldInstalled';

  function installedMark() {
    try { return localStorage.getItem(INSTALL_KEY) === '1'; } catch (_) { return false; }
  }
  function markInstalled() {
    try { localStorage.setItem(INSTALL_KEY, '1'); } catch (_) {}
  }

  /* true = the install screen is open and the app waits behind it. */
  function openInstallGate() {
    var gate = $('#installGate');
    if (!gate) return false;
    /* Opened from the home screen icon: this is the installed app. */
    if (isStandalone()) { markInstalled(); return false; }
    if (installedMark()) { paintInstalledScreen(); return true; }
    paintInstallScreen();
    return true;
  }

  function paintInstallScreen() {
    $('#installGate').hidden = false;
    $('#booting').hidden = true;
    $('#igTitle').textContent = 'Install KTM Field';
    $('#igText').textContent = 'This link installs the KTM Field app on your phone. After the install, sign in with your office account.';
    $('#igSteps').hidden = true;
    $('#igInstall').hidden = false;
    $('#igOpen').hidden = true;
    $('#igSkip').hidden = false;
    var how = $('#igHow');
    how.hidden = false;
    how.textContent = 'How to install';
    $('#igNote').hidden = false;
    if (isIos()) $('#igInstall').textContent = 'Install app';
  }

  function paintInstalledScreen() {
    $('#installGate').hidden = false;
    $('#booting').hidden = true;
    $('#igTitle').textContent = 'KTM Field is installed';
    $('#igText').textContent = 'This phone already has the app. Open the KTM Field icon on your home screen to use it.';
    $('#igSteps').hidden = true;
    $('#igInstall').hidden = true;
    $('#igOpen').hidden = false;
    $('#igSkip').hidden = false;
    $('#igSkip').textContent = 'Continue in browser';
    var how = $('#igHow');
    how.hidden = true;
    $('#igNote').hidden = true;
  }

  function installDone() {
    markInstalled();
    var gate = $('#installGate');
    if (gate) gate.hidden = true;
    $('#booting').hidden = true;
    try { sessionStorage.setItem('ktmFieldInstallNote', '1'); } catch (_) {}
    startSession();
  }

  /* The engineer chose the browser instead of a home screen icon: the next
     open shows the install screen again, not "already installed". */
  function continueInBrowser() {
    var gate = $('#installGate');
    if (gate) gate.hidden = true;
    $('#booting').hidden = true;
    startSession();
  }

  function igInstallClick() {
    if (deferredInstall) {
      var prompt = deferredInstall;
      deferredInstall = null;
      prompt.prompt();
      if (prompt.userChoice) {
        prompt.userChoice.then(function (res) {
          if (res && res.outcome === 'accepted') installDone();
        }).catch(function () {});
      }
      return;
    }
    /* Chrome sends its install prompt a moment after load. Wait for it, then
       fall back to the written steps (iPhone, or a browser that hides it). */
    if (isIos()) { openInstallHelp(); return; }
    var btn = $('#igInstall');
    if (btn) { btn.disabled = true; btn.textContent = 'Preparing install…'; }
    var waited = 0;
    var timer = setInterval(function () {
      waited += 250;
      if (deferredInstall) {
        clearInterval(timer);
        if (btn) { btn.disabled = false; btn.textContent = 'Install app'; }
        igInstallClick();
      } else if (waited >= 3000) {
        clearInterval(timer);
        if (btn) { btn.disabled = false; btn.textContent = 'Install app'; }
        openInstallHelp();
      }
    }, 250);
  }

  function syncInstallCard() {
    var card = $('#installCard');
    if (!card) return;
    if (isStandalone() || installedMark()) { card.hidden = true; return; }
    try {
      /* Hiding the card is not forever: it comes back after three days, so a
         phone that skipped it once still gets a chance to install. */
      var dismissedAt = Number(localStorage.getItem('ktmFieldInstallDismissed') || 0) ||
        (localStorage.getItem('ktmFieldInstallDismissed') === '1' ? Date.now() : 0);
      if (dismissedAt && Date.now() - dismissedAt < 3 * 24 * 60 * 60 * 1000) { card.hidden = true; return; }
    } catch (_) {}
    if (isIos()) {
      $('#installHint').textContent = 'On iPhone: open this page in Safari, tap Share, then “Add to Home Screen”.';
      $('#installBtn').textContent = 'How to install';
    }
    card.hidden = false;
  }

  function appLink() { return location.origin + '/field'; }

  function copyAppLink() {
    var url = appLink();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(function () { toast('Link copied', 'good'); })
        .catch(function () { toast(url); });
    } else {
      toast(url);
    }
  }

  function installHelpHtml() {
    var steps;
    if (isIos()) {
      steps = '<ol>' +
        '<li>Open this page in <b>Safari</b> - Chrome on iPhone cannot install it.</li>' +
        '<li>Tap the <b>Share</b> button (square with an arrow, bottom of the screen).</li>' +
        '<li>Scroll down and tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>' +
        '</ol>' +
        '<p class="muted">The KTM Field icon then appears on your home screen and opens full screen.</p>';
    } else {
      steps = '<ol>' +
        '<li>Open this page in <b>Chrome</b>.</li>' +
        '<li>Tap the <b>⋮</b> menu at the top right.</li>' +
        '<li>Tap <b>Install app</b> (or <b>Add to Home screen</b>), then <b>Install</b>.</li>' +
        '</ol>' +
        '<p class="muted">Already installed? The KTM Field icon is on your home screen - open it from there.</p>';
    }
    return steps +
      '<div class="link-box"><span>' + appLink() + '</span></div>' +
      '<button id="helpCopy" class="btn ghost small" type="button">Copy link for your team</button>';
  }

  function openInstallHelp() {
    var body = $('#installHelpBody');
    body.innerHTML = installHelpHtml();
    var copy = $('#helpCopy');
    if (copy) copy.addEventListener('click', copyAppLink);
    $('#installHelp').hidden = false;
  }
  function closeInstallHelp() { $('#installHelp').hidden = true; }

  function promptInstall() {
    if (deferredInstall) {
      /* Android/Chrome: the system install dialog. If the engineer cancels it,
         the steps stay one tap away behind the card. */
      var prompt = deferredInstall;
      deferredInstall = null;
      prompt.prompt();
      if (prompt.userChoice) {
        prompt.userChoice.then(function (res) {
          if (res && res.outcome === 'accepted') { $('#installCard').hidden = true; markInstalled(); }
        }).catch(function () {});
      }
      return;
    }
    openInstallHelp();
  }

  /* ---------- profile + settings ---------- */
  function openProfile() {
    var u = state.user || {};
    $('#profileName').textContent = u.name || 'Signed in';
    $('#profileEmail').textContent = u.email || '';
    $('#profileRole').textContent = u.roleLabel || u.role || 'member';
    paintAvatar($('#profileAvatar'), u);
    $('#pfName').value = u.name || '';
    $('#pfPhone').value = u.phone || '';
    $('#pfEmail').value = u.email || '';
    $('#pfMail').checked = !u.mailOff;
    paintThemeSeg();
    $('#profile').hidden = false;
  }
  function closeProfile() { $('#profile').hidden = true; }

  function saveProfile() {
    var btn = $('#pfSave');
    var name = $('#pfName').value.trim().replace(/\s+/g, ' ');
    if (!name) { toast('Name cannot be empty'); return; }
    btn.disabled = true;
    btn.textContent = 'Saving…';
    api('/me', {
      method: 'PATCH',
      body: {
        name: name,
        phone: $('#pfPhone').value.trim(),
        theme: state.theme || 'system',
        mailOff: !$('#pfMail').checked
      }
    }).then(function (res) {
      state.user = Object.assign({}, state.user, (res && res.user) || {}, { name: name });
      paintUser();
      toast('Profile saved', 'good');
      closeProfile();
    }).catch(function (err) {
      toast((err && err.message) || 'Could not save profile', 'bad');
    }).then(function () {
      btn.disabled = false;
      btn.textContent = 'Save profile';
    });
  }

  function signOut() {
    if (!confirm('Sign out of the field app?')) return;
    api('/auth/logout', { method: 'POST' }).catch(function () {}).then(function () {
      try { localStorage.removeItem(CACHE_KEY); } catch (_) {}
      state.user = null;
      closeProfile();
      showLogin();
    });
  }

  var toastTimer = null;
  function toast(message, kind) {
    var el = $('#toast');
    el.textContent = message;
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.hidden = false;
    void el.offsetWidth;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, kind === 'bad' ? 4200 : 2200);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
