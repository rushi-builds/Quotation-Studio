/* KTM Field - the engineer's phone view of the AMC module.
   Same account, same API as the office dashboard, so nothing is a copy: a visit
   closed here is closed for the dashboard, the Excel log and the sheet sync.
   The office schedules, the engineer cleans: this app never edits a schedule,
   it only starts, photographs and closes the work assigned to the phone.
   Everything works offline: actions wait in a queue and replay in order. */
(function () {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var CACHE_KEY = 'ktmFieldCache.v1';
  var QUEUE_KEY = 'ktmFieldQueue.v1';
  var FV_KEY = 'ktmFieldVisits.v1';
  var SEEN_KEY = 'ktmFieldNotifSeen.v1';
  var MAX_PHOTOS = 6;
  var THEME_KEY = 'ktmFieldTheme';
  /* Photos are far too big for localStorage: a 5 MB quota is gone after four
     clean photos, and a full quota silently broke the offline queue. Bytes live
     in IndexedDB (hundreds of MB) and the queue only keeps a photo id. */
  var PHOTO_DB = 'ktmFieldPhotos';
  var PHOTO_STORE = 'photos';

  /* Chrome can hand the install offer over before the rest of the page is wired
     up; catching it at parse time is what makes the first tap install in one go
     instead of showing a how-to. */
  window.addEventListener('beforeinstallprompt', function (ev) {
    ev.preventDefault();
    deferredInstall = ev;
    /* An offer to install means it is not installed, so a stale "installed"
       flag from another phone profile must not hide the button. */
    try { localStorage.removeItem('ktmFieldInstalled'); } catch (_) {}
    syncInstallCard();
    /* The offer can arrive after the install screen is already up (Chrome
       decides installability a moment later); repaint it so the button becomes
       the real one-tap install instead of the menu steps. */
    if ($('#installGate') && !$('#installGate').hidden) paintInstallGate();
  });
  /* One colour per person, picked from their name, so the avatar in the header
     is stable without storing anything: RD is always the same red for Rushikesh. */
  var AVATAR_COLORS = ['#F2811D', '#2E6FD9', '#7B3FE4', '#0E9F6E', '#D9455F', '#0B8AA8', '#B8791A', '#5B5BD6'];

  /* The field app is light-only on purpose: engineers read it in sunlight and a
     dark phone theme made the checklist and photo cards hard to see, so the
     theme follows the choice made in the profile: light for sunlight, dark for
     a night shift, remembered on the phone. */
  function applyTheme(theme, persist) {
    state.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', state.theme);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', state.theme === 'dark' ? '#0A1120' : '#0F1B33');
    if (persist) { try { localStorage.setItem(THEME_KEY, state.theme); } catch (_) {} }
  }
  function readThemePref() {
    try {
      var saved = localStorage.getItem(THEME_KEY);
      if (saved === 'dark' || saved === 'light') return saved;
    } catch (_) {}
    return null;
  }
  /* The two pills in the profile: the one in force is filled, both are
     announced to a screen reader. */
  function paintThemeSeg() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-theme-set]'), function (btn) {
      var on = btn.getAttribute('data-theme-set') === state.theme;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  function setTheme(theme) {
    applyTheme(theme, true);
    paintThemeSeg();
    if (state.user) state.user.theme = state.theme;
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
    img.src = url;
    img.onerror = function () { el.textContent = initialsOf(name); };
    el.appendChild(img);
  }
  function renderDate() {
    var el = $('#topDate');
    if (!el) return;
    try {
      var d = new Date();
      var weekday = d.toLocaleDateString(undefined, { weekday: 'short' });
      var month = d.toLocaleDateString(undefined, { month: 'short' });
      el.textContent = weekday + ', ' + d.getDate() + ' ' + month;
    } catch (_) { el.textContent = ''; }
  }

  function paintUser() {
    var u = state.user || {};
    paintAvatar($('#userAvatar'), u);
    $('#userChip').setAttribute('aria-label', (u.name || 'Signed in') + ' - profile and settings');
  }

  var state = {
    user: null,
    tasks: [],
    sites: {},
    entries: [],
    permissions: {},
    tab: 'today',
    current: null,
    siteQuery: '',
    currentSite: null,
    photos: [],
    geo: null,
    geoNote: '',
    fieldVisits: [],
    fieldPhotos: [],
    fvGeo: null,
    busy: false,
    loadedOnce: false,
    syncing: false,
    syncingField: false
  };

  function pad(n) { return String(n).padStart(2, '0'); }
  function isoLocal(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function todayISO() { return isoLocal(new Date()); }
  function localDateOf(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    return isNaN(d.getTime()) ? String(iso).slice(0, 10) : isoLocal(d);
  }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function timeOf(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso).slice(0, 10);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  /* A schedule can carry a time ("09:30"); phones should never show 24h if the
     person's own clock does not. */
  function time12(hhmm) {
    var m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return '';
    var h = Number(m[1]), min = m[2];
    var ampm = h >= 12 ? 'pm' : 'am';
    var h12 = h % 12 === 0 ? 12 : h % 12;
    return h12 + ':' + min + ' ' + ampm;
  }
  function dayLabel(iso) {
    if (!iso) return 'No date';
    var day = String(iso).slice(0, 10);
    var today = todayISO();
    if (day === today) return 'Today';
    var t = new Date(today + 'T00:00:00');
    t.setDate(t.getDate() + 1);
    if (day === isoLocal(t)) return 'Tomorrow';
    t.setDate(t.getDate() + 1);
    if (day === isoLocal(t)) return 'Day after';
    var d = new Date(day + 'T00:00:00');
    if (isNaN(d.getTime())) return day;
    return d.toLocaleDateString([], { weekday: 'short', day: '2-digit', month: 'short' });
  }
  function dayMonth(iso) {
    var d = new Date(String(iso).slice(0, 10) + 'T00:00:00');
    if (isNaN(d.getTime())) return String(iso || '').slice(0, 10);
    return d.toLocaleDateString([], { day: '2-digit', month: 'short' });
  }
  function scheduledWhen(t) {
    if (!t.scheduledDate) return 'Not dated';
    var bits = [dayLabel(t.scheduledDate)];
    var tm = time12(t.scheduledTime);
    if (tm) bits.push(tm);
    return bits.join(' · ');
  }
  function daysBetween(a, b) {
    var t1 = new Date(String(a).slice(0, 10) + 'T00:00:00');
    var t2 = new Date(String(b).slice(0, 10) + 'T00:00:00');
    if (isNaN(t1.getTime()) || isNaN(t2.getTime())) return null;
    return Math.round((t1 - t2) / 86400000);
  }
  /* The one colour code the whole app uses: red is late, amber is today, blue is
     soon, grey is still ahead, green is done. */
  function dueInfo(t) {
    if (t.status === 'Done') return { label: 'Cleaned', tone: 'done', days: null };
    var diff = t.scheduledDate ? daysBetween(t.scheduledDate, todayISO()) : null;
    if (diff === null) return { label: 'No date', tone: 'later', days: null };
    if (diff < 0) {
      var late = Math.abs(diff);
      return { label: late === 1 ? '1 day late' : late + ' days late', tone: 'overdue', days: diff };
    }
    if (diff === 0) return { label: 'Due today', tone: 'today', days: 0 };
    if (diff === 1) return { label: 'Due tomorrow', tone: 'soon', days: 1 };
    if (diff <= 3) return { label: 'In ' + diff + ' days', tone: 'soon', days: diff };
    return { label: 'In ' + diff + ' days', tone: 'later', days: diff };
  }

  /* ---------- api ---------- */
  function api(path, opts) {
    opts = opts || {};
    var init = { method: opts.method || 'GET', credentials: 'same-origin' };
    if (opts.body) {
      init.headers = { 'Content-Type': 'application/json' };
      init.body = JSON.stringify(opts.body);
    }
    return fetch('/api' + path, init).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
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
        permissions: bundle.permissions || {},
        fieldVisits: bundle.fieldVisits || state.fieldVisits || []
      }));
    } catch (_) { /* a full phone storage only costs the offline copy */ }
  }
  function readCache() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); } catch (_) { return null; }
  }
  function readQueue() {
    try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); } catch (_) { return []; }
  }
  function writeQueue(items) {
    try { localStorage.setItem(QUEUE_KEY, JSON.stringify(items)); } catch (_) {}
    renderQueue();
  }

  /* ---------- photo store (IndexedDB) ----------
     Same reason as above: the queue must stay a few kilobytes. Every photo is
     written under its own id and only resolved back when the update is sent. */
  var photoDbPromise = null;
  function photoDb() {
    if (!('indexedDB' in window)) return Promise.reject(new Error('NO_IDB'));
    if (photoDbPromise) return photoDbPromise;
    photoDbPromise = new Promise(function (resolve, reject) {
      var req = null;
      try { req = indexedDB.open(PHOTO_DB, 1); } catch (_) { reject(new Error('NO_IDB')); return; }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(PHOTO_STORE)) db.createObjectStore(PHOTO_STORE);
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { photoDbPromise = null; reject(req.error || new Error('NO_IDB')); };
    });
    return photoDbPromise;
  }
  function photoPut(id, dataUrl) {
    return photoDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(PHOTO_STORE, 'readwrite');
        tx.objectStore(PHOTO_STORE).put(dataUrl, id);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { reject(tx.error || new Error('PUT_FAILED')); };
      });
    });
  }
  function photoGet(id) {
    return photoDb().then(function (db) {
      return new Promise(function (resolve) {
        var tx = db.transaction(PHOTO_STORE, 'readonly');
        var req = tx.objectStore(PHOTO_STORE).get(id);
        req.onsuccess = function () { resolve(req.result || ''); };
        req.onerror = function () { resolve(''); };
      });
    }).catch(function () { return ''; });
  }
  function photoDrop(ids) {
    if (!ids || !ids.length) return Promise.resolve();
    return photoDb().then(function (db) {
      return new Promise(function (resolve) {
        var tx = db.transaction(PHOTO_STORE, 'readwrite');
        var store = tx.objectStore(PHOTO_STORE);
        ids.forEach(function (id) { try { store.delete(id); } catch (_) {} });
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { resolve(); };
      });
    }).catch(function () {});
  }
  function seenKeys() {
    try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '[]'); } catch (_) { return []; }
  }
  function markSeen(keys) {
    try {
      var merged = seenKeys().concat(keys);
      localStorage.setItem(SEEN_KEY, JSON.stringify(merged.slice(-400)));
    } catch (_) {}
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

    var reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (reloading) return;
      reloading = true;
      var reloadedAt = 0;
      try { reloadedAt = Number(sessionStorage.getItem('ktmFieldReloadedAt') || 0) || 0; } catch (_) {}
      /* This page was already freshly loaded after an update: nothing to do. */
      if (reloadedAt && Date.now() - reloadedAt < 20000) return;
      /* New build took over: load it right away unless the engineer is busy. */
      if (!$('#sheet').hidden || !$('#installHelp').hidden ||
          (document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName))) {
        showUpdateBar();
        return;
      }
      try { sessionStorage.setItem('ktmFieldReloadedAt', String(Date.now())); } catch (_) {}
      location.reload();
    });
  }

  function showUpdateBar() { $('#updateBar').hidden = false; }

  function boot() {
    applyTheme(readThemePref());
    showInstallGate();
    renderDate();
    registerSW();
    wireStatic();

    updateNet();
    api('/auth/me').then(function (me) {
      state.user = me.user;
      applyTheme(readThemePref() || (me.user && me.user.theme));
      showApp();
      return load();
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

  function showApp() {
    $('#login').hidden = true;
    $('#app').hidden = false;
    closeInstallHelp();
    paintUser();
    renderDate();
    renderQueue();
  }

  /* Three grey cards instead of a spinner or a flash of "nothing due today":
     the screen already looks like the list that is about to arrive. */
  function paintSkeletons() {
    var list = $('#list');
    if (!list) return;
    var one = '<div class="sk-card">' +
      '<span class="sk sk-a"></span>' +
      '<span class="sk sk-b"></span>' +
      '<span class="sk sk-c"></span>' +
      '<span class="sk sk-d"></span>' +
      '</div>';
    list.innerHTML = one + one + one;
    setEmpty('');
  }
  function showLogin() {
    $('#app').hidden = true;
    $('#login').hidden = false;
    $('#loginEmail').focus();
  }

  /* ---------- data ---------- */
  function applyBundle(bundle) {
    state.loadedOnce = true;
    state.tasks = bundle.tasks || [];
    state.entries = bundle.workEntries || [];
    state.permissions = bundle.permissions || {};
    if (bundle.fieldVisits) state.fieldVisits = bundle.fieldVisits;
    var sites = {};
    (bundle.sites || bundle.contracts || []).forEach(function (s) { sites[s.id] = s; });
    state.sites = sites;
    render();
    renderNotifications();
  }

  function load() {
    state.lastLoad = Date.now();
    return api('/amc').then(function (bundle) {
      applyBundle(bundle);
      saveCache(bundle);
      setOffline(false);
      return flushQueue().then(loadFieldVisits).then(flushFieldVisits);
    }).catch(function (err) {
      var cached = readCache();
      if (cached) {
        applyBundle(cached);
        setOffline(true);
      } else {
        state.loadedOnce = true;
        render();
        toast(err.message || 'Could not load your work.', 'bad');
      }
    });
  }

  /* Engineers see their own visits; managers and admins see everything. */
  function canManage() {
    return Boolean(state.permissions && (state.permissions.canTasksAssign || state.permissions.isBoss));
  }
  function visibleTasks() {
    if (canManage()) return state.tasks;
    var myId = state.user && state.user.id;
    return state.tasks.filter(function (t) { return !t.assignedTo || t.assignedTo === myId; });
  }
  function isMine(t) {
    var me = state.user || {};
    return !t.assignedTo || t.assignedTo === me.id || (t.assignedName && t.assignedName === me.name);
  }
  function byDate(a, b) {
    var da = String(a.scheduledDate || '9999-99-99') + (a.scheduledTime || '');
    var db = String(b.scheduledDate || '9999-99-99') + (b.scheduledTime || '');
    return da.localeCompare(db);
  }
  function siteNameOf(t) { return t.customerName || t.siteName || 'Site'; }
  function siteLineOf(t) {
    return [t.siteName && t.siteName !== t.customerName ? t.siteName : '', t.location,
      t.capacityKw ? t.capacityKw + ' kWp' : ''].filter(Boolean).join(' · ');
  }
  function photosFor(taskId) {
    var out = [];
    state.entries.forEach(function (e) {
      if (e.taskId !== taskId || !e.photos) return;
      e.photos.forEach(function (p) { out.push(Object.assign({}, p, { entry: e })); });
    });
    return out;
  }
  function completedOn(task) {
    return task.completedAt ? localDateOf(task.completedAt) : '';
  }

  /* ---------- rendering ---------- */
  /* The full AMC list, so the app is never a blank screen on a day with no
     scheduled visit: every site the engineer may see, soonest service first. */
  function sitesForList() {
    var q = String(state.siteQuery || '').trim().toLowerCase();
    var all = Object.keys(state.sites).map(function (id) { return state.sites[id]; });
    return all.filter(function (s) {
      if (!q) return true;
      return [s.siteCode, s.customerName, s.siteName, s.location, s.phone, s.assignedName]
        .join(' ').toLowerCase().indexOf(q) >= 0;
    }).sort(function (a, b) {
      var na = a.nextServiceAt || '9999-99-99';
      var nb = b.nextServiceAt || '9999-99-99';
      if (na !== nb) return String(na).localeCompare(String(nb));
      return String(a.customerName || a.siteName || '').localeCompare(String(b.customerName || b.siteName || ''));
    });
  }
  function lastVisitFor(siteId) {
    var mine = state.entries.filter(function (e) { return e.siteId === siteId && e.at; });
    mine.sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); });
    return mine[0] || null;
  }
  function renderSites() {
    var items = sitesForList();
    $('#list').innerHTML = items.slice(0, 200).map(function (s) {
      var last = lastVisitFor(s.id);
      var meta = [s.siteName && s.customerName ? s.siteName : '', s.location,
        s.capacityKw ? s.capacityKw + ' kWp' : ''].filter(Boolean).join(' · ');
      var next = s.nextServiceAt ? daysBetween(String(s.nextServiceAt).slice(0, 10), todayISO()) : null;
      var tone = next === null ? 'later' : next < 0 ? 'overdue' : next === 0 ? 'today' : next <= 7 ? 'soon' : 'later';
      return '<button class="card" data-site="' + esc(s.id) + '" type="button">' +
        '<div class="card-top"><div>' +
          '<div class="site-code">' + esc(s.siteCode || 'Site') + '</div>' +
          '<h3>' + esc(s.customerName || s.siteName || 'Site') + '</h3>' +
          (meta ? '<div class="site-meta-line">' + esc(meta) + '</div>' : '') +
        '</div><span class="due due-' + tone + '">' +
          (s.nextServiceAt ? 'Next ' + esc(dayMonth(s.nextServiceAt)) : esc(s.amcStatus || 'AMC')) +
        '</span></div>' +
        '<div class="card-meta">' +
          (s.amcStatus ? '<span>' + esc(s.amcStatus) + '</span>' : '') +
          (last ? '<span>Last visit ' + esc(dayLabel(localDateOf(last.at))) + '</span>' : '<span>No visit logged</span>') +
        '</div></button>';
    }).join('');
    $('#empty').hidden = items.length > 0;
    if (!items.length) {
      $('#empty').textContent = state.siteQuery ? 'No site matches that search.' : 'No AMC sites yet.';
    }
  }

  function cardHtml(t) {
    var d = dueInfo(t);
    var done = t.status === 'Done';
    var chips = ['<span class="chip type">' + esc(t.type) + '</span>'];
    chips.push('<span class="chip ' + (done ? 'done' : 'sched') + '">' + esc(scheduledWhen(t)) + '</span>');
    if (t.status === 'In progress') chips.push('<span class="chip progress">In progress</span>');
    if (t.status === 'Hold') chips.push('<span class="chip hold">On hold</span>');
    if (t.createdByName) {
      chips.push('<span class="chip by">Scheduled by ' + esc(isMeName(t.createdByName) ? 'you' : t.createdByName) + '</span>');
    }
    var photos = t.photosCount || photosFor(t.id).length;
    var tone = done ? 'done' : (t.status === 'In progress' ? 'prog' : (t.status === 'Hold' ? 'hold' : 'sched'));
    return '<button class="card tone-' + tone + (d.tone === 'overdue' ? ' is-late' : '') + '" data-task="' + esc(t.id) + '" type="button">' +
      '<div class="card-top"><div>' +
        '<div class="site-code">' + esc(t.siteCode || 'Site') + '</div>' +
        '<h3>' + esc(siteNameOf(t)) + '</h3>' +
        (siteLineOf(t) ? '<div class="site-meta-line">' + esc(siteLineOf(t)) + '</div>' : '') +
      '</div><span class="due due-' + d.tone + '">' + esc(d.label) + '</span></div>' +
      '<div class="chips">' + chips.join('') + '</div>' +
      '<div class="card-meta">' +
        '<span>' + (done ? 'Cleaned by <b>' + esc(t.completedByName || t.lastByName || 'engineer') + '</b>'
          : 'Assigned to <b>' + esc(t.assignedName ? (isMeName(t.assignedName) ? 'you' : t.assignedName) : 'unassigned') + '</b>') + '</span>' +
        (done && t.completedAt ? '<span>' + esc(timeOf(t.completedAt)) + '</span>' : '') +
        (photos ? '<span>' + photos + ' photo' + (photos > 1 ? 's' : '') + '</span>' : '') +
      '</div></button>';
  }
  function isMeName(name) {
    var me = state.user || {};
    return Boolean(name && me.name && String(name).toLowerCase() === String(me.name).toLowerCase());
  }
  function listHead(text, extra, withRefresh) {
    return '<div class="list-head">' +
      '<b>' + esc(text) + '</b>' +
      (withRefresh || extra ? '<span class="lh-right">' +
        (withRefresh ? '<button class="refresh-ico" type="button" data-refresh aria-label="Refresh jobs">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
          '<path d="M20 11.5a8 8 0 1 0-2.6 6.2"/><path d="M20 4.5v7h-7"/></svg></button>' : '') +
        (extra ? '<span class="lh-extra">' + esc(extra) + '</span>' : '') +
      '</span>' : '') +
      '</div>';
  }
  function setEmpty(text) {
    $('#empty').hidden = !text;
    if (text) $('#empty').textContent = text;
  }

  function renderToday() {
    var today = todayISO();
    var open = visibleTasks().filter(function (t) {
      return t.status !== 'Done' && (!t.scheduledDate || String(t.scheduledDate) <= today);
    }).sort(byDate);
    var cleaned = visibleTasks().filter(function (t) {
      return t.status === 'Done' && completedOn(t) === today;
    }).sort(function (a, b) { return String(b.completedAt || '').localeCompare(String(a.completedAt || '')); });
    var late = open.filter(function (t) { return dueInfo(t).tone === 'overdue'; }).length;
    var html = listHead(open.length + ' to do today', late ? late + ' late' : (cleaned.length ? cleaned.length + ' cleaned' : ''), true);
    html += open.map(cardHtml).join('');
    if (!open.length) html += '<p class="list-note">Nothing is due today. Tap <b>Scheduled</b> to see what is coming, or <b>All sites</b> to look up any customer.</p>';
    if (cleaned.length) {
      html += listHead('Cleaned today · ' + cleaned.length, 'done');
      html += cleaned.map(cardHtml).join('');
    }
    $('#list').innerHTML = html;
    setEmpty('');
    wireRefresh();
  }

  function renderScheduled() {
    var open = visibleTasks().filter(function (t) { return t.status !== 'Done'; }).sort(byDate);
    var late = open.filter(function (t) { return dueInfo(t).tone === 'overdue'; }).length;
    var html = listHead(open.length + ' scheduled', late ? late + ' late' : 'all on time', true);
    if (!open.length) {
      $('#list').innerHTML = html;
      setEmpty('No visit is scheduled right now. The office assigns jobs from the dashboard.');
      wireRefresh();
      return;
    }
    var groups = {};
    open.forEach(function (t) { (groups[t.scheduledDate || ''] = groups[t.scheduledDate || ''] || []).push(t); });
    Object.keys(groups).forEach(function (day) {
      html += listHead(day ? dayLabel(day) + ' · ' + dayMonth(day) : 'No date yet', groups[day].length + ' job' + (groups[day].length > 1 ? 's' : ''));
      html += groups[day].map(cardHtml).join('');
    });
    $('#list').innerHTML = html;
    setEmpty('');
    wireRefresh();
  }

  /* The refresh icon in the Scheduled header: one tap pulls the latest jobs. */
  function wireRefresh() {
    var btn = document.querySelector('#list [data-refresh]') || document.querySelector('#empty [data-refresh]');
    if (!btn || btn.dataset.wired) return;
    btn.dataset.wired = '1';
    btn.addEventListener('click', function () {
      btn.classList.add('spin');
      load().then(function () { toast('Up to date', 'good'); }).catch(function () {}).then(function () {
        setTimeout(function () { btn.classList.remove('spin'); }, 400);
      });
    });
  }

  function renderCleaned() {
    var done = visibleTasks().filter(function (t) { return t.status === 'Done'; })
      .sort(function (a, b) { return String(b.completedAt || '').localeCompare(String(a.completedAt || '')); })
      .slice(0, 80);
    var html = listHead(done.length + ' cleaned', 'photos kept in the dashboard');
    if (!done.length) {
      $('#list').innerHTML = html;
      setEmpty('No cleaning is closed yet. Finish a visit with photos and it lands here.');
      return;
    }
    $('#list').innerHTML = html + done.map(cardHtml).join('');
    setEmpty('');
  }

  function render() {
    if (!state.loadedOnce) { paintSkeletons(); return; }
    var sitesBar = $('#sitesBar');
    if (sitesBar) sitesBar.hidden = state.tab !== 'sites';
    if (state.tab === 'sites') { renderSites(); return; }
    if (state.tab === 'scheduled') { renderScheduled(); return; }
    if (state.tab === 'field') { renderField(); return; }
    if (state.tab === 'cleaned') { renderCleaned(); return; }
    renderToday();
  }

  /* The header carries the one thing an engineer could never see before: how
     many visits are still sitting on this phone, and whether the server refused
     one. Tapping it jumps to the queue and retries. */
  function paintSyncChip(items) {
    var chip = $('#syncChip');
    if (!chip) return;
    items = items || readQueue();
    var failed = items.filter(function (q) { return q.error; }).length;
    chip.hidden = !items.length || !state.user;
    chip.classList.toggle('err', failed > 0);
    var count = $('#syncChipCount');
    if (count) count.textContent = String(items.length);
    chip.setAttribute('aria-label', failed
      ? items.length + ' update' + (items.length > 1 ? 's' : '') + ' waiting, ' + failed + ' refused by the server'
      : items.length + ' update' + (items.length > 1 ? 's' : '') + ' waiting to sync');
  }

  function renderQueue() {
    var items = readQueue();
    var box = $('#queueBox');
    paintSyncChip(items);
    if (!box) return;
    box.hidden = !items.length;
    $('#queueCount').textContent = String(items.length);
    $('#queueList').innerHTML = items.map(function (q) {
      return '<li class="' + (q.error ? 'failed' : '') + '"><span class="dot"></span><span>' +
        esc(q.label || 'Work update') +
        '<small>' + (q.error ? 'Server refused: ' + esc(q.error) : 'Saved on this phone - will sync when online') + '</small>' +
        '</span></li>';
    }).join('');
    render();
  }

  /* ---------- notifications ---------- */
  /* Nothing here is a server push: the phone already holds the schedule and the
     work log, so due dates, new jobs and other people's cleanings are derived
     from the same bundle for a calm, offline-safe bell. */
  function notifItems() {
    var items = [];
    var today = todayISO();
    visibleTasks().forEach(function (t) {
      var site = siteNameOf(t);
      var when = scheduledWhen(t);
      var by = t.createdByName ? ' · scheduled by ' + (isMeName(t.createdByName) ? 'you' : t.createdByName) : '';
      var who = t.assignedName ? (isMeName(t.assignedName) ? 'you' : t.assignedName) : 'nobody yet';
      if (t.status === 'Done') {
        if (t.completedAt && Date.now() - Date.parse(t.completedAt) < 3 * 864e5 && !isMeName(t.completedByName || t.lastByName)) {
          items.push({ key: 'done:' + t.id, tone: 'done', at: t.completedAt, task: t,
            title: 'Cleaned · ' + site,
            body: (t.completedByName || t.lastByName || 'A teammate') + ' · ' + dayLabel(localDateOf(t.completedAt)) + ' ' + timeOf(t.completedAt) });
        }
        return;
      }
      var d = dueInfo(t);
      if (d.tone === 'overdue') {
        items.push({ key: 'late:' + t.id, tone: 'overdue', at: t.scheduledDate, task: t,
          title: d.label + ' · ' + site, body: when + by + ' · assigned to ' + who });
      } else if (d.tone === 'today') {
        items.push({ key: 'today:' + t.id, tone: 'today', at: t.scheduledDate, task: t,
          title: 'Due today · ' + site, body: when + by + ' · assigned to ' + who });
      } else if (d.tone === 'soon') {
        items.push({ key: 'soon:' + t.id, tone: 'soon', at: t.scheduledDate, task: t,
          title: d.label + ' · ' + site, body: when + by + ' · assigned to ' + who });
      }
      if (t.status === 'Hold') {
        items.push({ key: 'hold:' + t.id, tone: 'hold', at: t.updatedAt || t.scheduledDate, task: t,
          title: 'On hold · ' + site, body: (t.holdReason || 'Waiting on the office') });
      }
      if (t.createdAt && Date.now() - Date.parse(t.createdAt) < 3 * 864e5) {
        items.push({ key: 'new:' + t.id, tone: 'new', at: t.createdAt, task: t,
          title: 'New job · ' + site, body: when + by + ' · assigned to ' + who });
      }
    });
    var rank = { overdue: 0, today: 1, hold: 2, soon: 3, new: 4, done: 5 };
    items.sort(function (a, b) {
      var ra = rank[a.tone] - rank[b.tone];
      if (ra !== 0) return ra;
      return String(b.at || '').localeCompare(String(a.at || ''));
    });
    return items;
  }

  function renderNotifications() {
    var items = notifItems();
    var seen = seenKeys();
    var fresh = items.filter(function (i) { return seen.indexOf(i.key) < 0; }).length;
    var badge = $('#notifBadge');
    if (badge) {
      badge.hidden = !fresh;
      badge.textContent = fresh > 9 ? '9+' : String(fresh);
    }
    var body = $('#notifBody');
    if (!body) return;
    body.innerHTML = items.length ? items.map(function (i) {
      return '<button class="notif tone-' + i.tone + '" type="button" data-notif-task="' + esc(i.task.id) + '">' +
        '<span class="notif-dot"></span><span class="notif-txt"><b>' + esc(i.title) + '</b><small>' + esc(i.body) + '</small></span>' +
        '</button>';
    }).join('') : '<p class="list-note">All clear - no overdue visit, nothing new assigned.</p>';
    var sub = $('#notifSub');
    if (sub) sub.textContent = items.length ? items.length + ' update' + (items.length > 1 ? 's' : '') + ' · ' + fresh + ' new' : 'Due dates, new jobs and cleanings';
  }

  function openNotifs() {
    renderNotifications();
    var panel = $('#notif');
    panel.hidden = false;
    markSeen(notifItems().map(function (i) { return i.key; }));
    renderNotifications();
    try { panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (_) {}
  }
  function closeNotifs() { $('#notif').hidden = true; }
  function toggleNotifs() { if ($('#notif').hidden) openNotifs(); else closeNotifs(); }

  /* ---------- network state ---------- */
  function setOffline(offline) {
    var bar = $('#netbar');
    var queued = readQueue().length;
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
    state.photos = [];
    state.geo = null;
    state.geoNote = '';
    $('#sheetActions').classList.remove('fv-actions');
    $('#sheetTitle').textContent = siteNameOf(task);
    var stTone = /done/i.test(task.status) ? 'done' : (/hold/i.test(task.status) ? 'hold' : (task.status ? 'prog' : ''));
    $('#sheetSub').innerHTML =
      (task.siteCode ? '<span class="meta-code">' + esc(task.siteCode) + '</span><span class="meta-dot">·</span>' : '') +
      (task.type ? '<span class="meta-plain">' + esc(task.type) + '</span><span class="meta-dot">·</span>' : '') +
      (task.status ? '<span class="meta-status st-' + stTone + '">' + esc(task.status) + '</span>' : '');
    renderSheet();
    $('#sheet').hidden = false;
    document.body.style.overflow = 'hidden';
    ensurePhotos(task);
  }

  /* The list arrives without picture bytes (hundreds of photos would make the
     app slow to open), so the photos for the visit being read are fetched once
     and merged into the local entries. */
  function ensurePhotos(task) {
    if (!task || !task.photosCount || task._photosLoading) return Promise.resolve();
    if (photosFor(task.id).length) return Promise.resolve();
    task._photosLoading = true;
    return api('/amc/work?taskId=' + encodeURIComponent(task.id)).then(function (res) {
      var list = (res && res.workEntries) || [];
      var byId = {};
      list.forEach(function (e) { byId[e.id] = e; });
      var merged = state.entries.map(function (e) { return byId[e.id] || e; });
      list.forEach(function (e) {
        if (!state.entries.some(function (x) { return x.id === e.id; })) merged.push(e);
      });
      state.entries = merged;
      if (state.current && state.current.id === task.id) renderSheet();
    }).catch(function () {}).then(function () { task._photosLoading = false; });
  }
  function closeSheet() {
    closeDd(null);
    /* The field form asks for a two-column footer; every other sheet wants the
       plain stacked one. Dropping the class here keeps them apart. */
    $('#sheetActions').classList.remove('fv-actions');
    $('#sheet').hidden = true;
    state.current = null;
    state.photos = [];
    state.geo = null;
    document.body.style.overflow = '';
  }
  function openTaskById(id) {
    var task = state.tasks.find(function (t) { return t.id === id; });
    if (task) openSheet(task);
  }

  function entriesFor(taskId) {
    return state.entries.filter(function (e) { return e.taskId === taskId; })
      .sort(function (a, b) { return String(a.at || '').localeCompare(String(b.at || '')); });
  }
  function kindLabel(kind) {
    return { start: 'Started', hold: 'On hold', resume: 'Resumed', complete: 'Cleaned' }[kind] || kind;
  }
  var FIC = {
    calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5.2" width="17" height="15.3" rx="3.4"/><path d="M8 2.8v4.2M16 2.8v4.2M3.5 10.2h17"/></svg>',
    status: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.6"/><path d="m8.4 12.2 2.5 2.5 4.7-5.2"/></svg>',
    office: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20.5h16M6.5 20.5V6.2L12 3.5l5.5 2.7v14.3"/><path d="M10 9.5h4M10 13h4"/></svg>',
    engineer: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8.4" r="3.7"/><path d="M4.8 20.3a7.2 7.2 0 0 1 14.4 0"/></svg>',
    tag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.6V5.4A1.4 1.4 0 0 1 5.4 4h7.2l7.4 7.4a1.6 1.6 0 0 1 0 2.3l-5.3 5.3a1.6 1.6 0 0 1-2.3 0Z"/><circle cx="8.6" cy="8.6" r="1.5"/></svg>',
    pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11Z"/><circle cx="12" cy="10" r="2.6"/></svg>',
    bolt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13.4 2.8 5.6 13.4h5l-1 7.8 7.8-10.6h-5Z"/></svg>',
    phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6.2 3.8h3l1.5 3.6-2 1.4a11 11 0 0 0 6.5 6.5l1.4-2 3.6 1.5v3a1.9 1.9 0 0 1-2.1 1.9A16.6 16.6 0 0 1 4.3 5.9 1.9 1.9 0 0 1 6.2 3.8Z"/></svg>',
    doc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6.4 3.4h7.2l4.6 4.6v12.6a1.4 1.4 0 0 1-1.4 1.4H6.4A1.4 1.4 0 0 1 5 20.6V4.8a1.4 1.4 0 0 1 1.4-1.4Z"/><path d="M13.4 3.6v4.8h4.6M8.8 12.4h6.4M8.8 16h4.2"/></svg>'
  };
  function fact(k, v, tone, icon) {
    return '<div class="fact f-' + (tone || 'slate') + '">' +
      '<i class="fact-ico">' + (FIC[icon] || FIC.tag) + '</i>' +
      '<span class="fact-txt"><span class="k">' + esc(k) + '</span>' +
      '<span class="v">' + esc(v) + '</span></span></div>';
  }

  function renderSheet() {
    var t = state.current;
    if (!t) return;
    var site = state.sites[t.siteId] || {};
    var phone = t.phone || site.phone || '';
    var maps = 'https://www.google.com/maps/search/?api=1&query=' +
      encodeURIComponent([t.siteName, t.location, site.city].filter(Boolean).join(', '));
    var entries = entriesFor(t.id);
    var photos = photosFor(t.id);
    var d = dueInfo(t);

    var stTone = t.status === 'Done' ? 'green' : (t.status === 'In progress' ? 'amber' : (t.status === 'Hold' ? 'red' : 'blue'));
    var place = t.location || site.location || site.city || '';
    var body = '<div class="facts">' +
      fact('Scheduled', scheduledWhen(t), 'blue', 'calendar') +
      fact('Status', t.status, stTone, 'status') +
      fact('Scheduled by', (t.createdByName || 'Office') + (t.createdAt ? ' · ' + dayMonth(localDateOf(t.createdAt)) : ''), 'violet', 'office') +
      fact('Assigned to', t.assignedName || 'Unassigned', 'teal', 'engineer') +
      fact('Visit type', t.type, 'indigo', 'tag') +
      fact('Location', place || 'Not set', 'amber', 'pin') +
      fact('Capacity', t.capacityKw ? t.capacityKw + ' kWp' : '-', 'cyan', 'bolt') +
      fact('Customer phone', phone || '-', 'green', 'phone') +
      '</div>';

    body += '<div class="actions-line">' +
      (phone ? '<a class="link-btn" href="tel:' + esc(phone) + '">Call customer</a>' : '') +
      '<a class="link-btn" href="' + esc(maps) + '" target="_blank" rel="noopener">Open in Maps</a></div>';

    if (t.status !== 'Done') body += '<p class="due-note due-' + d.tone + '">' + esc(d.label) + '</p>';

    if (t.serviceScope && t.serviceScope !== 'Not confirmed') {
      body += '<p class="muted">Scope: ' + esc(t.serviceScope) + '</p>';
    }
    if (t.notes) body += '<p class="muted">Office note: ' + esc(t.notes) + '</p>';
    if (t.holdReason) body += '<p class="due-note due-hold">On hold: ' + esc(t.holdReason) + '</p>';

    if (photos.length) {
      body += '<div class="field"><div class="fld-head"><span>Work photos</span>' +
          '<em class="chip-count">' + photos.length + '</em></div>' +
        '<div class="proof-grid">' + photos.map(function (p, i) {
          var geo = p.geo;
          return '<button class="proof" type="button" data-view-photo="' + i + '">' +
            '<img src="' + p.dataUrl + '" alt="' + esc((p.label || 'Site') + ' photo') + '">' +
            '<span>' + esc(p.label || 'Photo') + '</span>' +
            (geo ? '<em>GPS</em>' : '') +
            '</button>';
        }).join('') + '</div>' +
          (photos.some(function (p) { return p.drive && p.drive.url; })
            ? '<p class="hint">' + photos.map(function (p, i) {
                return p.drive && p.drive.url
                  ? '<a href="' + esc(p.drive.url) + '" target="_blank" rel="noopener">Drive ' + (i + 1) + '</a>'
                  : '';
              }).filter(Boolean).join(' · ') + ' · originals saved in the company Drive</p>'
            : '') +
        '</div>';
    }

    if (entries.length) {
      body += '<div class="field"><span>Activity</span><ul class="timeline">' + entries.map(function (e) {
        var bits = [];
        if (e.note) bits.push(esc(e.note));
        if (e.holdReason) bits.push('Reason: ' + esc(e.holdReason));
        if (e.photos && e.photos.length) bits.push(e.photos.length + ' photo' + (e.photos.length > 1 ? 's' : ''));
        return '<li class="tl tl-' + esc(e.kind) + '"><i class="tl-dot"></i><div class="tl-body">' +
          '<div class="tl-top"><b>' + esc(kindLabel(e.kind)) + '</b>' +
            '<time>' + esc(dayMonth(e.workDate || localDateOf(e.at))) + ' · ' + esc(timeOf(e.at)) + '</time></div>' +
          '<p>' + esc(e.byName || '') + (bits.length ? ' - ' + bits.join(' · ') : '') + '</p></div></li>';
      }).join('') + '</ul></div>';
    }

    $('#sheetBody').innerHTML = body;

    var actions = '';
    if (t.status === 'Scheduled') {
      actions = '<button class="btn primary" data-act="start" type="button">Start work</button>';
    } else if (t.status === 'In progress') {
      actions = '<button class="btn primary" data-act="complete" type="button">' +
        (t.type === 'Cleaning' ? 'Mark cleaned · photos' : 'Complete visit · photos') + '</button>' +
        '<button class="btn warn" data-act="hold" type="button">Put on hold</button>';
    } else if (t.status === 'Hold') {
      actions = '<button class="btn primary" data-act="resume" type="button">Resume work</button>';
    } else {
      actions = '<p class="done-line">Cleaned ' +
        esc(dayLabel(localDateOf(t.completedAt)) + (t.completedAt ? ' · ' + timeOf(t.completedAt) : '')) +
        ' by ' + esc(t.completedByName || 'engineer') + '</p>';
    }
    $('#sheetActions').innerHTML = actions;
  }

  function openPhotoView(dataUrl, caption, geo) {
    $('#photoViewImg').src = dataUrl;
    $('#photoViewCap').textContent = caption || '';
    var map = $('#photoViewMap');
    if (geo && Number.isFinite(Number(geo.lat))) {
      map.hidden = false;
      map.href = 'https://www.google.com/maps/search/?api=1&query=' + geo.lat + ',' + geo.lng +
        ' (taken ' + encodeURIComponent(new Date(geo.at || Date.now()).toLocaleString()) + ')';
    } else {
      map.hidden = true;
      map.removeAttribute('href');
    }
    $('#photoView').hidden = false;
  }
  function closePhotoView() { $('#photoView').hidden = true; }

  /* ---------- dropdown ----------
     The phone's own picker drew a grey system list over the sheet. This one is
     part of the sheet: rounded panel, an icon per choice, the picked row filled
     brand-blue with a tick, and a last row to type something the list missed. */
  var DD_CHEV = '<svg class="dd-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 10.4 4-4.2 4 4.2"/><path d="m8 13.6 4 4.2 4-4.2"/></svg>';
  var DD_CHECK = '<svg class="dd-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.6 4.4 4.4L19 7"/></svg>';
  var DD_PENCIL = '<svg class="dd-pencil" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19.4 8.6a2 2 0 0 0 0-2.8l-1.2-1.2a2 2 0 0 0-2.8 0L4 16Z"/><path d="m14.6 6.4 3 3"/></svg>';
  var DD_VISIT = '<svg class="dd-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.4" y="4.8" width="17.2" height="15.4" rx="3.2"/><path d="M8 2.9v3.8M16 2.9v3.8M3.4 9.6h17.2"/><path d="m9 14.9 2 2 4-4.2"/></svg>';
  var DD_CLEAN = '<svg class="dd-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 20.2h15"/><path d="M6.8 16.2h10.4l.9 2.6H5.9Z"/><path d="M9.2 16.2V9.4M14.8 16.2V9.4"/><path d="M8 6.6c0-1.2 1-2.2 2.2-2.2h3.6c1.2 0 2.2 1 2.2 2.2v1.2H8Z"/></svg>';
  var DD_PLUS = '<svg class="dd-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" aria-hidden="true"><path d="M12 5.5v13M5.5 12h13"/></svg>';
  var DD_PEOPLE = '<svg class="dd-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9.2" cy="8.4" r="3.1"/><path d="M3.6 19.4c0-2.9 2.5-4.9 5.6-4.9s5.6 2 5.6 4.9"/><path d="M16.1 6.2a3 3 0 0 1 .1 5.5"/><path d="M17.3 14.9c2 .5 3.2 2.2 3.2 4.4"/></svg>';
  var DD_CALENDAR = '<svg class="dd-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.6" y="5.2" width="16.8" height="15" rx="3"/><path d="M8.2 3v4M15.8 3v4M3.6 10h16.8"/></svg>';
  var DD_WRENCH = '<svg class="dd-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.4 3.4a5 5 0 0 0-4 7.8l-6 6a2 2 0 0 0 2.8 2.8l6-6a5 5 0 0 0 6.6-6.4l-2.6 2.6-2.6-.7-.7-2.6Z"/></svg>';
  var DD_SOLAR = '<svg class="dd-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.2 13.4h15.6l-1.6-6.2H5.8Z"/><path d="M8.2 7.2 6.9 13.4M12.6 7.2l-.5 6.2M16.8 7.2l-1.3 6.2"/><path d="M12 13.4V18M8.6 20.4h6.8"/></svg>';

  /* items: [{ value, label, icon }]. allowCustom appends the free-text row. */
  function ddMarkup(id, items, current, allowCustom) {
    var picked = null;
    items.forEach(function (it) { if (it.value === current) picked = it; });
    if (!picked) picked = items[0];
    var rows = items.map(function (it) {
      var on = it.value === picked.value;
      return '<button type="button" class="dd-opt' + (on ? ' on' : '') + '" role="option" aria-selected="' + (on ? 'true' : 'false') + '"' +
        ' data-dd-opt data-value="' + esc(it.value) + '">' +
        (it.icon || '') + '<span class="dd-text">' + esc(it.label) + '</span>' + DD_CHECK + '</button>';
    }).join('');
    if (allowCustom) {
      rows += '<button type="button" class="dd-opt dd-opt-custom" role="option" aria-selected="false" data-dd-opt data-value="__custom__">' +
        DD_PLUS + '<span class="dd-text">Custom - type your own…</span>' + DD_PENCIL + '</button>';
    }
    return '<div class="dd" id="' + id + '" data-dd data-dd-picked="' + esc(picked.value) + '">' +
      '<button type="button" class="dd-btn" data-dd-btn aria-haspopup="listbox" aria-expanded="false">' +
        '<span class="dd-value" data-dd-value>' + esc(picked.label) + '</span>' + DD_CHEV + '</button>' +
      '<div class="dd-menu" role="listbox" hidden>' + rows + '</div>' +
      (allowCustom ? '<input class="dd-input" data-dd-input type="text" placeholder="Type the visit type" hidden>' : '') +
      '</div>';
  }
  /* The chosen value: the typed text once Custom is picked, else the row value. */
  function ddValue(id) {
    var box = document.getElementById(id);
    if (!box) return '';
    var input = $('[data-dd-input]', box);
    if (input && !input.hidden) return (input.value || '').trim();
    return box.getAttribute('data-dd-picked') || '';
  }
  function closeDd(except) {
    Array.prototype.forEach.call(document.querySelectorAll('[data-dd].open'), function (w) {
      if (w === except) return;
      w.classList.remove('open');
      var menu = $('.dd-menu', w);
      if (menu) menu.hidden = true;
      var btn = $('[data-dd-btn]', w);
      if (btn) btn.setAttribute('aria-expanded', 'false');
    });
  }
  function wireDropdowns() {
    document.addEventListener('click', function (ev) {
      var btn = ev.target.closest('[data-dd-btn]');
      if (btn) {
        var wrap = btn.closest('[data-dd]');
        var wasOpen = wrap.classList.contains('open');
        closeDd(wrap);
        wrap.classList.toggle('open', !wasOpen);
        btn.setAttribute('aria-expanded', wasOpen ? 'false' : 'true');
        $('.dd-menu', wrap).hidden = wasOpen;
        return;
      }
      var opt = ev.target.closest('[data-dd-opt]');
      if (opt) {
        var box = opt.closest('[data-dd]');
        var val = opt.getAttribute('data-value');
        Array.prototype.forEach.call(box.querySelectorAll('[data-dd-opt]'), function (o) {
          var on = o === opt;
          o.classList.toggle('on', on);
          o.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        box.setAttribute('data-dd-picked', val);
        var input = $('[data-dd-input]', box);
        var label = $('[data-dd-value]', box);
        if (val === '__custom__') {
          if (input) { input.hidden = false; try { input.focus(); } catch (_) {} }
          if (label) label.textContent = 'Custom - type below';
        } else {
          if (input) input.hidden = true;
          var text = opt.querySelector('.dd-text');
          if (label) label.textContent = text ? text.textContent : '';
        }
        box.classList.remove('open');
        $('.dd-menu', box).hidden = true;
        $('[data-dd-btn]', box).setAttribute('aria-expanded', 'false');
        return;
      }
      closeDd(null);
    });
  }

  /* A site on its own, without a scheduled visit: the engineer can still see
     everything and, if their role allows it, put a visit on today. */
  function openSite(siteId) {
    var s = state.sites[siteId];
    if (!s) return;
    state.currentSite = siteId;
    $('#siteTitle').textContent = s.customerName || s.siteName || 'Site';
    $('#siteSub').textContent = [s.siteCode, s.siteName !== s.customerName ? s.siteName : '', s.location]
      .filter(Boolean).join(' · ');
    var phone = s.phone || '';
    var maps = 'https://www.google.com/maps/search/?api=1&query=' +
      encodeURIComponent([s.siteName, s.location].filter(Boolean).join(', '));
    var visits = state.entries.filter(function (e) { return e.siteId === siteId && e.at; })
      .sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); }).slice(0, 6);

    var body = '<div class="facts">' +
      fact('Capacity', s.capacityKw ? s.capacityKw + ' kWp' : '-', 'cyan', 'bolt') +
      fact('AMC', [s.amcStatus, s.planType].filter(Boolean).join(' · ') || '-', 'green', 'status') +
      fact('Next service', s.nextServiceAt ? dayMonth(s.nextServiceAt) : '-', 'blue', 'calendar') +
      fact('Site engineer', s.assignedName || 'Unassigned', 'violet', 'engineer') +
      fact('Customer phone', phone || '-', 'teal', 'phone') +
      fact('Scope', s.serviceScope || '-', 'indigo', 'doc') +
      '</div>';
    body += '<div class="maps-line">' +
      '<a class="maps-pill" href="' + esc(maps) + '" target="_blank" rel="noopener">' +
        '<svg class="mp-pin" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.6a6.6 6.6 0 0 0-6.6 6.6c0 4.7 5.5 10.7 6.1 11.3a.8.8 0 0 0 1 0c.6-.6 6.1-6.6 6.1-11.3A6.6 6.6 0 0 0 12 2.6Zm0 9.3a2.7 2.7 0 1 1 0-5.4 2.7 2.7 0 0 1 0 5.4Z"/></svg>' +
        '<span>Open in Maps</span>' +
        '<svg class="mp-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h13"/><path d="m12.5 6.5 5.5 5.5-5.5 5.5"/></svg></a>' +
      (phone ? '<a class="call-pill" href="tel:' + esc(phone) + '" aria-label="Call customer">' + FIC.phone + '</a>' : '') +
      '</div>';
    if (s.remarks) body += '<p class="site-note">' + esc(s.remarks) + '</p>';
    if (visits.length) {
      body += '<div class="rv-wrap"><p class="rv-head">Recent visits (completed)</p><ul class="rv-list">' +
        visits.map(function (e) {
          return '<li class="rv rv-' + esc(e.kind) + '"><i class="rv-dot"></i>' +
            '<div class="rv-body"><b>' + esc(kindLabel(e.kind)) + '</b>' +
            '<time>' + esc(dayLabel(e.workDate || localDateOf(e.at))) + '</time></div></li>';
        }).join('') + '</ul></div>';
    }
    /* A visit is not always today: the office picks any day and time, and says
       whether it is a check visit or a panel cleaning. */
    if (canManage()) {
      body += '<div class="field sched site-sched"><span>New visit</span>' +
        '<div class="sched-grid">' +
          '<label>Date<input id="schDate" type="date" min="' + todayISO() + '" value="' + todayISO() + '"></label>' +
          '<label>Time <em class="opt">(optional)</em><input id="schTime" type="time"></label>' +
        '</div>' +
        '<div class="sched-field"><span>Visit type</span>' +
          ddMarkup('schTypeDd', [
            { value: 'Visit', label: 'Visit - check, measure or fix an issue', icon: DD_VISIT },
            { value: 'Cleaning', label: 'Cleaning - panel wash', icon: DD_CLEAN }
          ], 'Visit', true) +
        '</div>' +
        '<p class="hint">Pick the day and time. You schedule it and it is assigned to you - the office can reassign it.</p></div>';
    }
    $('#siteBody').innerHTML = body;

    if (canManage()) {
      $('#siteActions').innerHTML = '<button class="btn primary site-cta" data-act="schedule-site" type="button"><span>Schedule this visit</span>' +
        '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 12h14"/><path d="m13 6.5 5.5 5.5L13 17.5"/></svg></button>';
    } else {
      $('#siteActions').innerHTML = '<p class="muted center-note">The office schedules visits. Call them if this site needs one soon.</p>';
    }
    $('#siteSheet').hidden = false;
  }
  function closeSite() {
    closeDd(null);
    $('#siteSheet').hidden = true;
    state.currentSite = null;
  }

  function scheduleSiteVisit() {
    var siteId = state.currentSite;
    if (!siteId) return;
    var me = state.user || {};
    var dateEl = $('#schDate');
    var timeEl = $('#schTime');
    var plannedDate = ((dateEl && dateEl.value) || '').trim() || todayISO();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(plannedDate)) { toast('Pick the date of the visit.', 'bad'); return; }
    if (plannedDate < todayISO()) { toast('That day has passed - pick today or a later date.', 'bad'); return; }
    var plannedTime = ((timeEl && timeEl.value) || '').trim();
    /* The AMC schedule understands two kinds of job, so a typed type is kept as
       the visit's note while the task itself stays a Visit. */
    var taskType = ddValue('schTypeDd') || 'Visit';
    var customType = '';
    if (taskType === '__custom__') {
      var customBox = $('#schTypeDd [data-dd-input]');
      customType = ((customBox && customBox.value) || '').trim().slice(0, 60);
      if (!customType) { toast('Type the visit type, or pick Visit or Cleaning.', 'bad'); return; }
      taskType = 'Visit';
    }
    var btn = $('#siteActions [data-act="schedule-site"]');
    var btnText = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Scheduling…'; }
    api('/amc/tasks', {
      method: 'POST',
      body: {
        siteId: siteId,
        taskType: taskType,
        plannedDate: plannedDate,
        plannedTime: plannedTime,
        notes: customType ? (customType + ' (custom visit type)') : '',
        assigneeId: me.id,
        assigneeName: me.name
      }
    }).then(function () {
      closeSite();
      state.tab = plannedDate === todayISO() ? 'today' : 'scheduled';
      Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
        t.classList.toggle('on', t.getAttribute('data-tab') === state.tab);
      });
      toast((customType || taskType) + ' on ' + dayLabel(plannedDate) + (time12(plannedTime) ? ' · ' + time12(plannedTime) : '') + ' - assigned to you', 'good');
      return load();
    }).catch(function (err) {
      if (btn) { btn.disabled = false; btn.textContent = btnText || 'Schedule this visit'; }
      toast((err && err.message) || 'Could not schedule the visit', 'bad');
    });
  }

  /* ---------- field visits: survey, lead, one-off service ----------
     An engineer also goes where no AMC site exists - a new lead, a survey before
     a quotation, a measurement trip, a one-off complaint. Those live in their own
     log (own table on the server, own outbox on the phone), so the AMC list, the
     schedule and the office sheet stay exactly as they were. */
  function readFvQueue() {
    try { return JSON.parse(localStorage.getItem(FV_KEY) || '[]'); } catch (_) { return []; }
  }
  function writeFvQueue(items) {
    try { localStorage.setItem(FV_KEY, JSON.stringify(items)); } catch (_) {}
  }

  function loadFieldVisits() {
    return api('/field-visits').then(function (res) {
      state.fieldVisits = (res && res.visits) || [];
      var cached = readCache();
      if (cached) { cached.fieldVisits = state.fieldVisits; saveCache(cached); }
      if (state.tab === 'field') render();
    }).catch(function () {});
  }

  function fvPendingCard(q) {
    var p = q.payload || {};
    return '<div class="card tone-sched fv-card"><div class="card-top"><div>' +
      '<div class="site-code">' + esc(dayMonth(p.visitDate || todayISO())) + '</div>' +
      '<h3>' + esc(p.customerName || 'Field visit') + '</h3>' +
      (p.place ? '<div class="site-meta-line">' + esc(p.place) + '</div>' : '') +
      '</div><span class="due ' + (q.error ? 'due-overdue' : 'due-soon') + '">' +
        (q.error ? 'Refused' : 'Waiting') + '</span></div>' +
      '<div class="chips"><span class="chip type">' + esc(p.visitType || 'Visit') + '</span>' +
        ((p.photos || []).length ? '<span class="chip by">' + p.photos.length + ' photo' + (p.photos.length > 1 ? 's' : '') + '</span>' : '') +
      '</div>' +
      (q.error ? '<p class="fv-note fv-bad">' + esc(q.error) + '</p>' : '') + '</div>';
  }

  function fvCard(v) {
    var chips = '<span class="chip type">' + esc(v.type || 'Visit') + '</span>' +
      '<span class="chip sched">' + esc(dayLabel(v.visitDate)) + '</span>' +
      (v.photosCount ? '<span class="chip by">' + v.photosCount + ' photo' + (v.photosCount > 1 ? 's' : '') + '</span>' : '');
    var drive = (v.photos || []).filter(function (p) { return p && p.drive && p.drive.url; })[0];
    return '<div class="card fv-card"><div class="card-top"><div>' +
      '<div class="site-code">' + esc(dayMonth(v.visitDate)) + '</div>' +
      '<h3>' + esc(v.customerName || 'Field visit') + '</h3>' +
      (v.place ? '<div class="site-meta-line">' + esc(v.place) + '</div>' : '') +
      '</div>' + (v.phone ? '<a class="link-btn" href="tel:' + esc(v.phone) + '">Call</a>' : '') + '</div>' +
      '<div class="chips">' + chips + '</div>' +
      (v.note ? '<p class="fv-note">' + esc(v.note) + '</p>' : '') +
      '<div class="card-meta">' +
        '<span>Logged by <b>' + esc(isMeName(v.byName) ? 'you' : (v.byName || 'engineer')) + '</b></span>' +
        (drive ? '<a class="link-btn small" href="' + esc(drive.drive.url) + '" target="_blank" rel="noopener">Photos in Drive</a>' : '') +
      '</div></div>';
  }

  var FV_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6.2" y="4.4" width="11.6" height="16.2" rx="2.4"/><rect x="9" y="2.6" width="6" height="3.6" rx="1.3"/><path d="M9.4 11.4h5.2M9.4 15h3.4"/></svg>';
  var FV_ADD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';

  function renderField() {
    var rows = state.fieldVisits || [];
    var pending = readFvQueue();
    /* Nothing logged yet: one card that explains the tab and offers the single
       action, instead of an empty list with a button floating above it. */
    if (!rows.length && !pending.length) {
      $('#list').innerHTML =
        '<div class="fv-empty-card">' +
          '<span class="fv-empty-badge">' + FV_ICON + '</span>' +
          '<h3>No visits logged yet</h3>' +
          '<p>Record site surveys, new leads, or one-off service checks - photos optional.</p>' +
          '<button class="btn primary" type="button" data-new-visit>' + FV_ADD + 'Log a visit</button>' +
        '</div>' +
        '<p class="fv-foot-note"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.4"/><circle cx="12" cy="7.9" r="1" fill="currentColor" stroke="none"/></svg>' +
          'A visit can be saved even without internet or photos.</p>';
      setEmpty('');
      return;
    }
    var html = listHead(rows.length + ' visit' + (rows.length === 1 ? '' : 's'), 'survey · lead · service', true);
    html += '<button class="btn primary wide-cta" type="button" data-new-visit>' + FV_ADD + 'Log a visit</button>';
    if (pending.length) {
      html += listHead('Waiting to upload · ' + pending.length, 'on this phone');
      html += pending.map(fvPendingCard).join('');
    }
    html += rows.map(fvCard).join('');
    $('#list').innerHTML = html;
    setEmpty('');
    wireRefresh();
  }

  function fieldPlaceFromGeo(loc, done) {
    if (!loc) { done(''); return; }
    api('/geo/reverse?lat=' + loc.lat + '&lng=' + loc.lng).then(function (res) {
      done((res && res.place) || (loc.lat.toFixed(4) + ', ' + loc.lng.toFixed(4)));
    }).catch(function () { done(loc.lat.toFixed(4) + ', ' + loc.lng.toFixed(4)); });
  }

  /* The place is read from the phone and typed into the box by itself; the
     engineer only corrects it when the GPS lands on the wrong lane. */
  function fillFieldPlace() {
    var line = $('#fvGeoLine');
    if (line) { line.className = 'geo-line'; line.textContent = 'Getting your location…'; }
    locateNow().then(function (loc) {
      if (!loc) {
        if (line) { line.className = 'geo-line off'; line.textContent = 'Location unavailable - type the place yourself.'; }
        return;
      }
      state.fvGeo = loc;
      fieldPlaceFromGeo(loc, function (place) {
        var input = $('#fvPlace');
        if (input && !input.value.trim() && place) input.value = place;
        if (line) {
          line.className = 'geo-line ok';
          line.textContent = 'Location ' + loc.lat.toFixed(5) + ', ' + loc.lng.toFixed(5) +
            (loc.accuracy ? ' · ±' + Math.round(loc.accuracy) + ' m' : '');
        }
      });
    });
  }

  function renderFieldPhotos() {
    var grid = $('#fvPhotoGrid');
    if (!grid) return;
    var list = state.fieldPhotos;
    var empty = list.length ? '' :
      '<div class="photo-empty">' +
        '<div class="pe-top"><i class="pe-ico">' + CAM_ICON + '</i>' +
          '<div class="pe-txt"><b>No photos yet</b>' +
            '<small>Optional - add the roof, the meter or the reading if it helps.</small></div></div>' +
        '<div class="pe-btns">' +
          '<label class="btn dark small pe-btn">' + CAM_ICON + 'Take photo' +
            '<input id="fvCam" type="file" accept="image/*" capture="environment" hidden></label>' +
          '<label class="btn ghost small pe-btn">' + GAL_ICON + 'Gallery' +
            '<input id="fvGal" type="file" accept="image/*" multiple hidden></label>' +
        '</div></div>';
    var adders = list.length ?
      '<div class="shot-add-row">' +
        '<label class="shot-add">' + CAM_ICON + '<span>Add photo</span>' +
          '<input id="fvCam" type="file" accept="image/*" capture="environment" hidden></label>' +
        '<label class="shot-add">' + GAL_ICON + '<span>From gallery</span>' +
          '<input id="fvGal" type="file" accept="image/*" multiple hidden></label>' +
      '</div>' : '';
    grid.innerHTML = empty + list.map(function (p, i) {
      return '<div class="shot">' +
        '<button type="button" class="shot-img" data-view-photo="' + i + '" aria-label="View photo">' +
          '<img alt="Field photo ' + (i + 1) + '" src="' + p.dataUrl + '"></button>' +
        '<button type="button" class="shot-x" data-drop-fv="' + i + '" aria-label="Remove photo">✕</button>' +
        '<span class="shot-geo' + (p.geo ? '' : ' off') + '">' + (p.geo ? 'GPS' : 'No GPS') + '</span>' +
        '</div>';
    }).join('') + adders;
    var cam = $('#fvCam');
    var gal = $('#fvGal');
    if (cam) cam.addEventListener('change', onFieldPhotoPicked);
    if (gal) gal.addEventListener('change', onFieldPhotoPicked);
  }

  function onFieldPhotoPicked(ev) {
    var input = ev.target;
    var files = Array.prototype.slice.call(input.files || []);
    if (files.length) {
      toast(files.length > 1 ? 'Adding ' + files.length + ' photos…' : 'Preparing photo…');
      var added = 0;
      var geoP = geoForShot();
      var chain = Promise.resolve();
      files.forEach(function (file) {
        chain = chain.then(function () {
          return geoP.then(function (geo) {
            var meta = {
              site: ($('#fvName') && $('#fvName').value || '').trim(),
              place: ($('#fvPlace') && $('#fvPlace').value || '').trim(),
              at: new Date()
            };
            return compress(file, geo, meta).then(function (dataUrl) {
              state.fieldPhotos.push({ label: 'Site', caption: '', dataUrl: dataUrl, geo: geo || null });
              added++;
            });
          }).catch(function () {});
        });
      });
      chain.then(function () {
        renderFieldPhotos();
        if (added) toast(added > 1 ? added + ' photos added' : 'Photo added', 'good');
        else toast('That photo could not be read.', 'bad');
      });
    }
    try { input.value = ''; } catch (_) {}
  }

  function openFieldForm() {
    state.current = null;
    state.fieldPhotos = [];
    state.fvGeo = null;
    $('#sheetTitle').textContent = 'Field visit';
    $('#sheetSub').textContent = 'Survey, new lead or one-off service';
    var chips = ['RCC Roof', 'Tin shed', 'Meter Reading', 'Shadow Check'].map(function (c) {
      return '<button type="button" class="note-chip" data-note-chip="' + esc(c) + '">' + esc(c) + '</button>';
    }).join('') + '<button type="button" class="note-chip note-chip-add" data-note-add>＋ Add</button>';
    $('#sheetBody').innerHTML =
      '<div class="fv-grid">' +
        '<label class="fv-col"><span>Visit date</span>' +
          '<input id="fvDate" type="date" max="' + todayISO() + '" value="' + todayISO() + '"></label>' +
        '<div class="fv-col"><span>What was this visit for?</span>' +
          ddMarkup('fvTypeDd', [
            { value: 'Survey / measurement', label: 'Survey / measurement', icon: DD_VISIT },
            { value: 'New lead enquiry', label: 'New lead enquiry', icon: DD_PEOPLE },
            { value: 'Regular visit', label: 'Regular visit', icon: DD_CALENDAR },
            { value: 'Service / issue fix', label: 'Service / issue fix', icon: DD_WRENCH },
            { value: 'Installation support', label: 'Installation support', icon: DD_SOLAR }
          ], 'Survey / measurement', true) +
        '</div>' +
      '</div>' +
      '<div class="fv-grid">' +
        '<label class="fv-col"><span>Customer / party</span>' +
          '<input id="fvName" type="text" placeholder="Name, company or society"></label>' +
        '<label class="fv-col"><span>Phone <em class="opt">(optional)</em></span>' +
          '<span class="phone-wrap"><i>+91</i>' +
            '<input id="fvPhone" type="tel" inputmode="numeric" maxlength="10" placeholder="10-digit number"></span></label>' +
      '</div>' +
      '<div class="field"><div class="fld-head"><span>Place</span>' +
        '<button class="mini-btn orange" type="button" data-act="fv-locate"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.1"/><circle cx="12" cy="12" r="8.2"/><path d="M12 1.8v2.4M12 19.8v2.4M1.8 12h2.4M19.8 12h2.4"/></svg>Use my location</button></div>' +
        '<div class="geo-line" id="fvGeoLine">Getting your location…</div>' +
        '<input id="fvPlace" type="text" placeholder="Area, city"></div>' +
      '<div class="field"><span>Note <em class="opt">(optional)</em></span>' +
        '<div class="note-chips">' + chips + '</div>' +
        '<input class="note-chip-input" id="fvChipInput" type="text" placeholder="Type a note chip and press enter" hidden>' +
        '<textarea id="fvNote" placeholder="Roof type, meter reading, what the customer asked…"></textarea></div>' +
      '<div class="field"><div class="fld-head"><span>Photos</span><em class="chip-opt">Optional</em></div>' +
        '<div class="photos" id="fvPhotoGrid"></div></div>';
    $('#sheetActions').classList.add('fv-actions');
    $('#sheetActions').innerHTML =
      '<button class="btn-plain" data-close type="button">Cancel</button>' +
      '<button class="btn primary" data-act="fv-submit" type="button">Save field visit</button>';
    $('#sheet').hidden = false;
    renderFieldPhotos();
    fillFieldPlace();
    /* Quick note chips: one tap writes the usual roof/reading remark into the
       note, and “＋ Add” keeps a chip the engineer types himself. */
    function addNote(text) {
      var note = $('#fvNote');
      if (!note || !text) return;
      var clean = note.value.trim().replace(/[\s,]+$/, '');
      note.value = clean ? clean + ', ' + text : text;
    }
    Array.prototype.forEach.call(document.querySelectorAll('[data-note-chip]'), function (chip) {
      chip.addEventListener('click', function () { addNote(chip.getAttribute('data-note-chip')); });
    });
    var addChip = $('[data-note-add]');
    if (addChip) addChip.addEventListener('click', function () {
      var box = $('#fvChipInput');
      if (box) { box.hidden = false; try { box.focus(); } catch (_) {} }
    });
    var chipInput = $('#fvChipInput');
    if (chipInput) chipInput.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      addNote(chipInput.value.trim());
      chipInput.value = '';
      chipInput.hidden = true;
    });
  }

  /* The field shows a +91 plate beside the box, so a bare 10-digit number is
     stored with the country code, and anything already typed stays as it is. */
  function fvPhoneValue() {
    var raw = (($('#fvPhone') && $('#fvPhone').value) || '').trim().replace(/[\s-]/g, '');
    if (!raw) return '';
    if (/^\d{10}$/.test(raw)) return '+91' + raw;
    return raw;
  }

  function queueFieldVisit(payload) {
    var item = {
      id: 'fv' + Date.now() + Math.random().toString(16).slice(2, 6),
      payload: Object.assign({}, payload),
      createdAt: new Date().toISOString()
    };
    var photos = payload.photos || [];
    return Promise.all(photos.map(function (p, i) {
      if (!p || !p.dataUrl) return Promise.resolve(p);
      var photoId = item.id + '-' + i;
      return photoPut(photoId, p.dataUrl).then(function () {
        return { label: p.label || 'Site', caption: p.caption || '', geo: p.geo || null, photoId: photoId };
      }).catch(function () { return p; });
    })).then(function (list) {
      item.payload.photos = list;
      var items = readFvQueue();
      items.push(item);
      writeFvQueue(items);
      toast('Saved on the phone - will upload when online', 'good');
      setOffline(!navigator.onLine);
    });
  }

  function sendFieldVisit(payload) {
    if (!navigator.onLine) return queueFieldVisit(payload);
    return api('/field-visits', { method: 'POST', body: payload }).then(function (res) {
      if (res && res.visit) {
        state.fieldVisits = [res.visit].concat((state.fieldVisits || []).filter(function (v) { return v.id !== res.visit.id; }));
        var cached = readCache();
        if (cached) { cached.fieldVisits = state.fieldVisits; saveCache(cached); }
      }
      return res;
    }).catch(function (err) {
      if (err && err.status && err.status >= 400 && err.status < 500) throw err;
      return queueFieldVisit(payload);
    });
  }

  function submitFieldVisit() {
    var type = ddValue('fvTypeDd') || 'Survey';
    if (!type || type === '__custom__') type = 'Field visit';
    var name = (($('#fvName') && $('#fvName').value) || '').trim();
    if (!name) { toast('Write the customer or party name.', 'bad'); return; }
    var payload = {
      visitDate: ((($('#fvDate') && $('#fvDate').value) || todayISO())).slice(0, 10),
      visitType: type.slice(0, 60),
      customerName: name.slice(0, 140),
      phone: fvPhoneValue(),
      place: (($('#fvPlace') && $('#fvPlace').value) || '').trim(),
      note: (($('#fvNote') && $('#fvNote').value) || '').trim(),
      geo: state.fvGeo || null,
      photos: state.fieldPhotos
    };
    var btn = $('#sheetActions [data-act="fv-submit"]');
    if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
    sendFieldVisit(payload).then(function () {
      closeSheet();
      toast('Field visit saved', 'good');
      state.tab = 'field';
      Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
        t.classList.toggle('on', t.getAttribute('data-tab') === 'field');
      });
      render();
    }).catch(function (err) {
      if (btn) { btn.disabled = false; btn.textContent = 'Save field visit'; }
      toast((err && err.message) || 'Could not save the field visit', 'bad');
    });
  }

  function flushFieldVisits() {
    var items = readFvQueue();
    if (!items.length || !navigator.onLine || state.syncingField) return Promise.resolve();
    state.syncingField = true;
    var chain = Promise.resolve();
    items.forEach(function (item) {
      chain = chain.then(function () {
        if (item.error) return;
        return hydratePayload(item.payload).then(function (payload) {
          if (!payload) throw Object.assign(new Error('A photo for this visit is no longer on the phone.'), { status: 422 });
          return api('/field-visits', { method: 'POST', body: payload });
        }).then(function () {
          writeFvQueue(readFvQueue().filter(function (q) { return q.id !== item.id; }));
          return dropQueuedPhotos(item);
        }).catch(function (err) {
          if (err.status && err.status >= 400 && err.status < 500) {
            writeFvQueue(readFvQueue().map(function (q) {
              if (q.id === item.id) q.error = err.message;
              return q;
            }));
          } else {
            throw err;
          }
        });
      });
    });
    return chain.then(function () {
      state.syncingField = false;
      return loadFieldVisits();
    }).catch(function () {
      state.syncingField = false;
      if (state.tab === 'field') render();
    });
  }

  /* ---------- complete form ---------- */
  var CHECK_ITEMS = [
    ['modules', 'Module cleaning'],
    ['inverter', 'Inverter & string'],
    ['acdb', 'ACDB / DCDB'],
    ['earthing', 'Earthing & structure']
  ];

  var CHECK_OPTIONS = [
    ['Checked – OK', 'Checked'],
    ['Cleaned', 'Cleaned'],
    ['Under review', 'Under review'],
    ['Issue found', 'Issue found']
  ];
  var CHK_TONE = {
    'Checked – OK': 'ok', 'Cleaned': 'ok', 'Under review': 'rev', 'Issue found': 'issue',
    'N/A (Visit only)': 'na', '__custom__': 'rev'
  };
  var TICK_ICON = '<svg class="chk-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.6 4.4 4.4L19 7"/></svg>';
  var CARET_ICON = '<svg class="chk-car" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9.5 6 6 6-6"/></svg>';

  function chkRow(key, label, disabled) {
    var opts = disabled
      ? '<option value="N/A (Visit only)">N/A (Visit only)</option>'
      : CHECK_OPTIONS.map(function (o) {
          return '<option value="' + o[0] + '">' + o[1] + '</option>';
        }).join('') + '<option value="__custom__">＋ Custom…</option>';
    var tone = disabled ? 'na' : 'ok';
    return '<div class="check-row"><span class="chk-label">' + esc(label) + '</span>' +
      '<span class="chk chk-' + tone + '">' + TICK_ICON +
        '<select data-chk="' + key + '" aria-label="' + esc(label) + '"' + (disabled ? ' disabled' : '') + '>' + opts + '</select>' +
        CARET_ICON +
      '</span>' +
      (disabled ? '' : '<input class="chk-custom" data-chk-custom="' + key + '" type="text" placeholder="Type what you found" hidden>') +
      '</div>';
  }
  function syncChk(select) {
    var wrap = select.closest('.chk');
    if (wrap) wrap.className = 'chk chk-' + (CHK_TONE[select.value] || 'na');
  }

  function renderCompleteForm() {
    var t = state.current;
    var cleaning = t.type === 'Cleaning' && !String(t.serviceScope || '').includes('Only visit');
    var rows = CHECK_ITEMS.map(function (item) {
      return chkRow(item[0], item[1], item[0] === 'modules' && !cleaning);
    }).join('');

    $('#sheetBody').innerHTML =
      '<div class="field"><span>Site checklist</span><div class="check-card">' + rows + '</div></div>' +
      '<div class="field"><div class="fld-head"><span>' + (cleaning ? 'Clean photos' : 'Visit photos') + '</span><em class="chip-req">Required</em></div>' +
        '<div class="geo-line" id="geoLine"></div>' +
        '<div class="photos" id="photoGrid"></div>' +
        '<p class="hint">' + (cleaning
          ? '1 photo needed · GPS &amp; timestamp added automatically'
          : 'Site, issue or measurement photo · GPS &amp; timestamp added automatically') + '</p>' +
      '</div>' +
      '<div class="field"><span>Work note <em class="opt">(optional)</em></span>' +
        '<textarea id="workNote" placeholder="Add any observations, panel condition, or remarks..."></textarea></div>';

    Array.prototype.forEach.call(document.querySelectorAll('[data-chk]'), function (s) {
      s.addEventListener('change', function () {
        syncChk(s);
        var box = document.querySelector('[data-chk-custom="' + s.getAttribute('data-chk') + '"]');
        if (!box) return;
        box.hidden = s.value !== '__custom__';
        if (!box.hidden) try { box.focus(); } catch (_) {}
      });
    });
    renderPhotos();
    setGeoLine(state.geoNote || 'Getting the site location…');
    if (!state.geo) primeGeo();

    $('#sheetActions').innerHTML =
      '<button class="btn primary" data-act="submit-complete" type="button">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.6 4.4 4.4L19 7"/></svg>' +
        (cleaning ? 'Submit as cleaned' : 'Submit this visit') + '</button>' +
      '<button class="btn-plain" data-act="back" type="button">Back</button>';
  }

  var PIN_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11Z"/><circle cx="12" cy="10" r="2.6"/></svg>';
  var PIN_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s7-6.2 7-11a7 7 0 0 0-11.4-5.3"/><path d="M5.6 6.3A7 7 0 0 0 5 10c0 4.8 7 11 7 11"/><path d="m3.5 3.5 17 17"/></svg>';

  function setGeoLine(text) {
    var el = $('#geoLine');
    if (!el) return;
    var off = !state.geo && state.geoNote && /unavailable|denied|blocked/i.test(state.geoNote);
    el.className = 'geo-line' + (state.geo ? ' ok' : (off ? ' off' : ''));
    el.innerHTML = (off ? PIN_OFF : PIN_ICON) + '<span></span>';
    el.lastChild.textContent = text;
  }

  function primeGeo() {
    if (state.geo) return;
    if (!navigator.geolocation) {
      state.geoNote = 'This phone cannot share its location - photos go without a geotag.';
      setGeoLine(state.geoNote);
      return;
    }
    state.geoNote = 'Getting the site location…';
    setGeoLine(state.geoNote);
    navigator.geolocation.getCurrentPosition(function (pos) {
      state.geo = {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
        at: new Date().toISOString()
      };
      state.geoNote = '';
      setGeoLine('Location ' + state.geo.lat.toFixed(5) + ', ' + state.geo.lng.toFixed(5) +
        (pos.coords.accuracy ? ' · ±' + Math.round(pos.coords.accuracy) + ' m' : ''));
    }, function (err) {
      state.geoNote = err && err.code === 1
        ? 'Location is blocked - allow it in the browser to geotag photos.'
        : 'Location unavailable - photos upload without a geotag.';
      setGeoLine(state.geoNote);
    }, { enableHighAccuracy: true, timeout: 9000, maximumAge: 60000 });
  }

  var CAM_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5h3l1.4-2.2h9.2L18 8.5h3v10.2a1.3 1.3 0 0 1-1.3 1.3H4.3A1.3 1.3 0 0 1 3 18.7Z"/><circle cx="12" cy="13.6" r="3.4"/></svg>';
  var GAL_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3.4" y="4.6" width="17.2" height="14.8" rx="2.6"/><circle cx="9" cy="10" r="1.5"/><path d="m4 17.6 5-4.4 3.4 2.9 3-2.4 4.6 3.9"/></svg>';

  function renderPhotos() {
    var grid = $('#photoGrid');
    if (!grid) return;
    var cleaningVisit = !state.current || state.current.type === 'Cleaning';
    var empty = state.photos.length
      ? ''
      : '<div class="shot-empty">' +
          '<i class="shot-ico">' + CAM_ICON + '</i>' +
          '<b>No photo yet</b>' +
          '<small>' + (cleaningVisit
            ? 'Tap “Take photo” to photograph the cleaned panels.'
            : 'Tap “Take photo” to photograph the site, the fault or the reading.') + '</small>' +
          '<div class="photo-btns">' +
            '<label class="btn dark small shot-btn">' + CAM_ICON + 'Take photo' +
              '<input id="photoCam" type="file" accept="image/*" capture="environment" hidden></label>' +
            '<label class="btn ghost small shot-btn">' + GAL_ICON + 'Gallery' +
              '<input id="photoGal" type="file" accept="image/*" multiple hidden></label>' +
          '</div>' +
        '</div>';
    var adders = state.photos.length
      ? '<div class="shot-add-row">' +
          '<label class="shot-add">' + CAM_ICON + '<span>Add photo</span>' +
            '<input id="photoCam" type="file" accept="image/*" capture="environment" hidden></label>' +
          '<label class="shot-add">' + GAL_ICON + '<span>From gallery</span>' +
            '<input id="photoGal" type="file" accept="image/*" multiple hidden></label>' +
        '</div>'
      : '';
    grid.innerHTML = empty + state.photos.map(function (p, i) {
      var labels = ['After', 'Before', 'Site', 'Issue'].map(function (l) {
        return '<option' + (p.label === l ? ' selected' : '') + '>' + l + '</option>';
      }).join('');
      return '<div class="shot">' +
        '<button type="button" class="shot-img" data-view-photo="' + i + '" aria-label="View photo">' +
          '<img alt="Site photo ' + (i + 1) + '" src="' + p.dataUrl + '"></button>' +
        '<select data-photo-label="' + i + '" aria-label="Photo type">' + labels + '</select>' +
        '<button type="button" class="shot-x" data-drop-photo="' + i + '" aria-label="Remove photo">✕</button>' +
        '<span class="shot-geo' + (p.geo ? '' : ' off') + '">' + (p.geo ? 'GPS' : 'No GPS') + '</span>' +
        '</div>';
    }).join('') + adders;
    var cam = $('#photoCam');
    var gal = $('#photoGal');
    if (cam) cam.addEventListener('change', onPhotoPicked);
    if (gal) gal.addEventListener('change', onPhotoPicked);
  }

  function locateNow() {
    return new Promise(function (resolve) {
      if (!navigator.geolocation) { resolve(null); return; }
      var done = false;
      var finish = function (v) { if (!done) { done = true; resolve(v); } };
      var timer = setTimeout(function () { finish(null); }, 7000);
      try {
        navigator.geolocation.getCurrentPosition(function (pos) {
          clearTimeout(timer);
          finish({
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: pos.coords.accuracy || 0,
            at: new Date().toISOString()
          });
        }, function () { clearTimeout(timer); finish(null); },
        { enableHighAccuracy: true, timeout: 6500, maximumAge: 20000 });
      } catch (_) { clearTimeout(timer); finish(null); }
    });
  }

  function geoForShot() {
    var g = state.geo;
    var age = g && g.at ? Date.now() - new Date(g.at).getTime() : Infinity;
    if (g && age < 90000) return Promise.resolve(g);
    return locateNow().then(function (loc) {
      if (loc) {
        state.geo = loc;
        state.geoNote = '';
        return loc;
      }
      return g || null;
    });
  }

  function onPhotoPicked(ev) {
    var input = ev.target;
    var files = Array.prototype.slice.call(input.files || []);
    if (files.length) {
      toast(files.length > 1 ? 'Adding ' + files.length + ' photos…' : 'Preparing photo…');
      var added = 0;
      var geoP = geoForShot();
      var chain = Promise.resolve();
      files.forEach(function (file) {
        chain = chain.then(function () {
          return geoP.then(function (geo) {
            return compress(file, geo, photoMeta()).then(function (dataUrl) {
              var visitOnly = state.current && state.current.type !== 'Cleaning';
              state.photos.push({ label: visitOnly ? 'Site' : 'After', caption: '', dataUrl: dataUrl, geo: geo || null });
              added++;
            });
          }).catch(function () {});
        });
      });
      chain.then(function () {
        renderPhotos();
        if (added) toast(added > 1 ? added + ' photos added' : 'Photo added', 'good');
        else toast('That photo could not be read.', 'bad');
      });
    }
    try { input.value = ''; } catch (_) {}
  }

  /* Site name and place for the strip that gets printed on the photo. */
  function photoMeta() {
    var t = state.current || {};
    var s = (state.sites && state.sites[t.siteId]) || {};
    return {
      site: t.customerName || s.customerName || t.siteName || s.siteName || '',
      place: s.location || t.location || '',
      at: new Date()
    };
  }

  function compress(file, geo, meta) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        var max = 1280;
        var scale = Math.min(1, max / Math.max(img.width, img.height));
        var canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        var ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        stampPhoto(canvas, geo, meta);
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

  function fitText(ctx, text, maxW) {
    if (ctx.measureText(text).width <= maxW) return text;
    var t = String(text);
    while (t.length > 6 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    return t.replace(/[\s·,]+$/, '') + '…';
  }

  function wrapText(ctx, text, maxW, maxLines) {
    var words = String(text).split(/\s+/).filter(Boolean);
    var out = [];
    var line = '';
    for (var i = 0; i < words.length; i++) {
      var next = line ? line + ' ' + words[i] : words[i];
      if (!line || ctx.measureText(next).width <= maxW) { line = next; continue; }
      out.push(line);
      line = words[i];
      if (out.length === maxLines - 1) {
        line = words.slice(i).join(' ');
        break;
      }
    }
    if (line) out.push(line);
    if (!out.length) out.push('');
    if (out.length > maxLines) out = out.slice(0, maxLines);
    out[out.length - 1] = fitText(ctx, out[out.length - 1], maxW);
    return out;
  }

  /* The geotag lives in the pixels, not only in the database: the photo that
     reaches the office already says where and when it was taken - day, date,
     time, site, place and the GPS fix that the phone actually reported. Nothing
     is painted over the picture: the type is white with a soft shadow and a
     scrim that fades to clear, so the whole frame stays visible and only a long
     line wraps or shortens instead of running off the edge. */
  function stampPhoto(canvas, geo, meta) {
    try {
      var ctx = canvas.getContext('2d');
      var w = canvas.width;
      var h = canvas.height;
      var at = (meta && meta.at) || new Date();
      var base = Math.max(12, Math.round(w * 0.025));
      var small = Math.max(10, Math.round(base * 0.84));
      var pad = Math.round(base * 0.85);
      var gap = Math.round(base * 0.26);
      var maxW = w - pad * 2;
      var FONT = ' system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

      var day = at.toLocaleDateString([], { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
      var time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      var place = [meta && meta.site, meta && meta.place].filter(Boolean).join(' · ');
      var gps = (geo && isFinite(Number(geo.lat)))
        ? 'GPS ' + Number(geo.lat).toFixed(5) + ', ' + Number(geo.lng).toFixed(5) +
          (geo.accuracy ? ' · ±' + Math.round(geo.accuracy) + ' m' : '')
        : 'GPS not available';

      ctx.textBaseline = 'alphabetic';
      ctx.font = '700 ' + base + 'px' + FONT;
      var rows = [{ lines: [fitText(ctx, day + '  ·  ' + time, maxW)], size: base, weight: '700' }];
      if (place) {
        ctx.font = '600 ' + small + 'px' + FONT;
        rows.push({ lines: wrapText(ctx, place, maxW, 2), size: small, weight: '600' });
      }
      ctx.font = '600 ' + small + 'px' + FONT;
      rows.push({ lines: wrapText(ctx, gps, maxW, 1), size: small, weight: '600' });

      var blockH = rows.reduce(function (n, r) {
        return n + r.lines.length * Math.round(r.size * 1.22) + gap;
      }, 0);
      var boxH = pad * 2 + blockH;
      var top = h - boxH;
      var fade = Math.round(base * 2.2);

      /* Barely-there scrim: clear at the top, a quarter dark only at the very
         bottom edge, so the photo itself stays visible; the shadow on the type
         is what makes it readable over sand, sky or a white terrace. */
      var scrim = ctx.createLinearGradient(0, top - fade, 0, h);
      scrim.addColorStop(0, 'rgba(6, 12, 24, 0)');
      scrim.addColorStop(0.5, 'rgba(6, 12, 24, 0.2)');
      scrim.addColorStop(1, 'rgba(6, 12, 24, 0.38)');
      ctx.fillStyle = scrim;
      ctx.fillRect(0, top - fade, w, boxH + fade);

      ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
      ctx.shadowBlur = Math.round(base * 1.1);
      ctx.shadowOffsetY = Math.max(1, Math.round(base * 0.1));
      var y = top + pad + base;
      rows.forEach(function (r) {
        ctx.font = r.weight + ' ' + r.size + 'px' + FONT;
        r.lines.forEach(function (line) {
          ctx.lineWidth = Math.max(2.5, Math.round(r.size * 0.19));
          ctx.strokeStyle = 'rgba(4, 9, 18, 0.45)';
          ctx.strokeText(line, pad, y);
          ctx.fillStyle = '#ffffff';
          ctx.fillText(line, pad, y);
          y += Math.round(r.size * 1.22);
        });
        y += gap;
      });
      /* Burn the site name on the right side of the photo so the office can
         tell which site it belongs to at a glance, independent of the bottom
         strip (date, place, GPS) that is already printed there. */
      var siteName = (meta && meta.site) ? String(meta.site).trim() : '';
      if (siteName) {
        var badgeMaxW = Math.round(w * 0.44);
        ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
        ctx.shadowBlur = Math.round(base * 1.1);
        ctx.shadowOffsetY = Math.max(1, Math.round(base * 0.1));
        ctx.font = '700 ' + base + 'px' + FONT;
        var badgeLines = wrapText(ctx, siteName, badgeMaxW, 2);
        var placeText = (meta && meta.place) ? String(meta.place).trim() : '';
        var placeLines = [];
        if (placeText && placeText !== siteName) {
          ctx.font = '600 ' + small + 'px' + FONT;
          placeLines = wrapText(ctx, placeText, badgeMaxW, 1);
        }
        var lineH = Math.round(base * 1.22);
        var smallLineH = Math.round(small * 1.22);
        var badgeH = pad + badgeLines.length * lineH + (placeLines.length ? gap + placeLines.length * smallLineH : 0) + pad;
        var badgeW = 0;
        ctx.font = '700 ' + base + 'px' + FONT;
        badgeLines.forEach(function (l) { badgeW = Math.max(badgeW, ctx.measureText(l).width); });
        ctx.font = '600 ' + small + 'px' + FONT;
        placeLines.forEach(function (l) { badgeW = Math.max(badgeW, ctx.measureText(l).width); });
        badgeW += pad * 2;
        var bx = w - badgeW - pad;
        var by = pad;
        /* soft scrim behind the text so it stays readable over any background */
        ctx.fillStyle = 'rgba(6, 12, 24, 0.34)';
        if (ctx.roundRect) {
          ctx.beginPath();
          ctx.roundRect(bx, by, badgeW, badgeH, Math.round(base * 0.6));
          ctx.fill();
        } else {
          ctx.fillRect(bx, by, badgeW, badgeH);
        }
        var ty = by + pad + base;
        ctx.font = '700 ' + base + 'px' + FONT;
        ctx.lineWidth = Math.max(2.5, Math.round(base * 0.19));
        ctx.strokeStyle = 'rgba(4, 9, 18, 0.55)';
        badgeLines.forEach(function (line) {
          ctx.strokeText(line, bx + pad, ty);
          ctx.fillStyle = '#ffffff';
          ctx.fillText(line, bx + pad, ty);
          ty += lineH;
        });
        if (placeLines.length) {
          ty += gap - Math.round(base * 0.1);
          ctx.font = '600 ' + small + 'px' + FONT;
          ctx.lineWidth = Math.max(2, Math.round(small * 0.19));
          placeLines.forEach(function (line) {
            ctx.strokeText(line, bx + pad, ty);
            ctx.fillStyle = 'rgba(255,255,255,0.92)';
            ctx.fillText(line, bx + pad, ty);
            ty += smallLineH;
          });
        }
      }
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
    } catch (_) { /* a browser without canvas text still keeps the raw photo */ }
  }

  function renderHoldForm() {
    $('#sheetBody').innerHTML = '<div class="field"><span>Why is this visit on hold?</span>' +
      '<textarea id="holdReason" placeholder="Customer not available, site locked, spare part missing…"></textarea></div>';
    $('#sheetActions').innerHTML =
      '<button class="btn warn" data-act="submit-hold" type="button">Put on hold</button>' +
      '<button class="btn ghost" data-act="back" type="button">Back</button>';
  }

  /* ---------- actions ---------- */
  function submitWork(payload, label) {
    if (state.busy) return Promise.resolve();
    state.busy = true;
    var finish = function () { state.busy = false; };
    if (!navigator.onLine) {
      enqueue(payload, label);
      finish();
      return Promise.resolve();
    }
    return api('/amc/work', { method: 'POST', body: payload }).then(function () {
      toast(payload.kind === 'complete' ? 'Cleaned - saved for the office' : 'Saved', 'good');
      closeSheet();
      return load();
    }).catch(function (err) {
      if (err.status && err.status >= 400 && err.status < 500) {
        toast(err.message, 'bad');
        throw err;
      }
      enqueue(payload, label);
    }).then(finish, function (e) { finish(); throw e; });
  }

  /* The queue never holds picture bytes any more. Each photo is written to
     IndexedDB under an id and the queue keeps that id; a 5 MB localStorage
     quota can no longer swallow a day of cleanings. If IndexedDB is missing
     (rare old browsers) the old inline behaviour stays as the fallback. */
  function enqueue(payload, label) {
    var item = {
      id: 'q' + Date.now() + Math.random().toString(16).slice(2, 6),
      payload: Object.assign({}, payload),
      label: label,
      createdAt: new Date().toISOString()
    };
    var photos = (payload && payload.photos) || [];
    var stored = photos.map(function (p, i) {
      if (!p || !p.dataUrl) return Promise.resolve(p);
      var photoId = item.id + '-' + i;
      return photoPut(photoId, p.dataUrl).then(function () {
        return { label: p.label, caption: p.caption || '', geo: p.geo || null, photoId: photoId };
      }).catch(function () {
        return p; /* no IndexedDB: keep the bytes inline, as before */
      });
    });
    return Promise.all(stored).then(function (list) {
      item.payload.photos = list;
      var items = readQueue();
      items.push(item);
      writeQueue(items);
      setOffline(!navigator.onLine);
      toast('Saved on the phone - will sync when online', 'good');
    });
  }

  /* Queue item -> the payload the API expects, photos read back from disk. A
     photo that vanished (cleared site data) is reported, never sent empty. */
  function hydratePayload(payload) {
    var photos = (payload && payload.photos) || [];
    if (!photos.length) return Promise.resolve(payload);
    return Promise.all(photos.map(function (p) {
      if (!p || p.dataUrl || !p.photoId) return Promise.resolve(p);
      return photoGet(p.photoId).then(function (dataUrl) {
        return dataUrl ? Object.assign({}, p, { dataUrl: dataUrl }) : null;
      });
    })).then(function (list) {
      var kept = list.filter(Boolean);
      if (kept.length !== photos.length) return null;
      return Object.assign({}, payload, { photos: kept });
    });
  }

  function dropQueuedPhotos(item) {
    var ids = ((item && item.payload && item.payload.photos) || [])
      .map(function (p) { return p && p.photoId; }).filter(Boolean);
    return photoDrop(ids);
  }

  function flushQueue() {
    var items = readQueue();
    if (!items.length || !navigator.onLine) { renderQueue(); return Promise.resolve(); }
    if (state.syncing) return Promise.resolve();
    state.syncing = true;
    paintSyncChip(items.map(function (q) { return Object.assign({ syncing: true }, q); }));
    var chain = Promise.resolve();
    items.forEach(function (item) {
      chain = chain.then(function () {
        if (item.error) return;
        return hydratePayload(item.payload).then(function (payload) {
          if (!payload) throw Object.assign(new Error('A photo for this visit is no longer on the phone.'), { status: 422 });
          return api('/amc/work', { method: 'POST', body: payload });
        }).then(function () {
          var left = readQueue().filter(function (q) { return q.id !== item.id; });
          writeQueue(left);
          return dropQueuedPhotos(item);
        }).catch(function (err) {
          if (err.status && err.status >= 400 && err.status < 500) {
            var list = readQueue().map(function (q) {
              if (q.id === item.id) q.error = err.message;
              return q;
            });
            writeQueue(list);
          } else {
            throw err;
          }
        });
      });
    });
    return chain.then(function () {
      state.syncing = false;
      renderQueue();
      return load();
    }).catch(function () {
      state.syncing = false;
      setOffline(true);
      return load().catch(function () {});
    });
  }

  function startOrResume(kind) {
    var t = state.current;
    submitWork({ taskId: t.id, kind: kind, workDate: todayISO() }, kind === 'start' ? 'Started ' + siteNameOf(t) : 'Resumed ' + siteNameOf(t))
      .catch(function () {});
  }

  function submitComplete() {
    var t = state.current;
    var checklist = {};
    document.querySelectorAll('[data-chk]').forEach(function (sel) {
      var key = sel.getAttribute('data-chk');
      if (sel.value === '__custom__') {
        var box = document.querySelector('[data-chk-custom="' + key + '"]');
        checklist[key] = ((box && box.value) || '').trim().slice(0, 80) || 'Checked – OK';
      } else {
        checklist[key] = sel.value;
      }
    });
    var note = ($('#workNote') && $('#workNote').value || '').trim();
    if (!state.photos.length) {
      toast('Take at least one photo of the cleaned site before closing it.', 'bad');
      return;
    }
    submitWork({
      taskId: t.id,
      kind: 'complete',
      workDate: todayISO(),
      note: note,
      checklist: checklist,
      geo: state.geo || null,
      photos: state.photos
    }, 'Cleaned ' + siteNameOf(t)).catch(function () {});
  }

  function submitHold() {
    var t = state.current;
    var reason = ($('#holdReason') && $('#holdReason').value || '').trim();
    if (!reason) { toast('Write why the visit is on hold.', 'bad'); return; }
    submitWork({ taskId: t.id, kind: 'hold', workDate: todayISO(), holdReason: reason }, 'On hold · ' + siteNameOf(t))
      .catch(function () {});
  }

  /* ---------- wiring ---------- */
  function wireStatic() {
    wireDropdowns();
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
        showApp();
        return load();
      }).catch(function (e) {
        err.textContent = e.message || 'Could not sign in.';
        err.hidden = false;
      }).then(function () {
        btn.disabled = false;
        btn.textContent = 'Sign in';
      });
    });

    $('#userChip').addEventListener('click', openProfile);
    $('#profile').addEventListener('click', function (ev) {
      if (ev.target.closest('[data-close]')) { closeProfile(); return; }
      var themeBtn = ev.target.closest('[data-theme-set]');
      if (themeBtn) setTheme(themeBtn.getAttribute('data-theme-set'));
    });
    $('#pfSave').addEventListener('click', saveProfile);
    $('#pfSignout').addEventListener('click', signOut);
    $('#pfInstall').addEventListener('click', function () { closeProfile(); promptInstall(); });
    $('#pfCopy').addEventListener('click', copyAppLink);

    document.querySelectorAll('.tab').forEach(function (tab) {
      tab.addEventListener('click', function () {
        document.querySelectorAll('.tab').forEach(function (t) { t.classList.remove('on'); });
        tab.classList.add('on');
        state.tab = tab.getAttribute('data-tab');
        closeNotifs();
        render();
        /* Switching tabs is also a quiet refresh: a job the office just assigned
           shows up without waiting for the next cold start. */
        if (state.user && navigator.onLine !== false && Date.now() - (state.lastLoad || 0) > 8000) {
          load().catch(function () {});
        }
      });
    });

    $('#notifBtn').addEventListener('click', toggleNotifs);
    $('#notif').addEventListener('click', function (ev) {
      if (ev.target.closest('[data-close]')) { closeNotifs(); return; }
      var row = ev.target.closest('[data-notif-task]');
      if (!row) return;
      var id = row.getAttribute('data-notif-task');
      closeNotifs();
      openTaskById(id);
    });

    $('#siteSearch').addEventListener('input', function (ev) {
      state.siteQuery = ev.target.value || '';
      renderSites();
    });
    $('#siteSheet').addEventListener('click', function (ev) {
      if (ev.target.closest('[data-close]')) closeSite();
    });
    $('#siteActions').addEventListener('click', function (ev) {
      if (ev.target.closest('[data-act="schedule-site"]')) scheduleSiteVisit();
    });

    $('#list').addEventListener('click', function (ev) {
      if (ev.target.closest('[data-new-visit]')) { openFieldForm(); return; }
      var siteCard = ev.target.closest('[data-site]');
      if (siteCard) { openSite(siteCard.getAttribute('data-site')); return; }
      var card = ev.target.closest('[data-task]');
      if (!card) return;
      openTaskById(card.getAttribute('data-task'));
    });

    $('#sheet').addEventListener('click', function (ev) {
      if (ev.target.closest('[data-close]')) { closeSheet(); return; }
      var shot = ev.target.closest('[data-view-photo]');
      if (shot) {
        var idx = Number(shot.getAttribute('data-view-photo'));
        if (shot.closest('#fvPhotoGrid')) {
          var fp = state.fieldPhotos[idx];
          if (fp) openPhotoView(fp.dataUrl, 'Field visit photo', fp.geo);
          return;
        }
        var inForm = shot.closest('#photoGrid');
        if (inForm) {
          var p = state.photos[idx];
          if (p) openPhotoView(p.dataUrl, (p.label || 'Site') + ' · ' + (p.geo ? 'geotagged' : 'no geotag'), p.geo);
        } else if (state.current) {
          var photo = photosFor(state.current.id)[idx];
          if (photo) {
            openPhotoView(photo.dataUrl, (photo.label || 'Photo') + ' · ' + kindLabel(photo.entry.kind) + ' · ' +
              (photo.entry.byName || '') + ' · ' + dayMonth(photo.entry.workDate || localDateOf(photo.entry.at)), photo.geo);
          }
        }
        return;
      }
      var dropFv = ev.target.closest('[data-drop-fv]');
      if (dropFv) {
        state.fieldPhotos.splice(Number(dropFv.getAttribute('data-drop-fv')), 1);
        renderFieldPhotos();
        return;
      }
      var drop = ev.target.closest('[data-drop-photo]');
      if (drop) {
        state.photos.splice(Number(drop.getAttribute('data-drop-photo')), 1);
        renderPhotos();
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
      else if (act === 'fv-submit') submitFieldVisit();
      else if (act === 'fv-locate') fillFieldPlace();
    });
    $('#sheet').addEventListener('change', function (ev) {
      var sel = ev.target.closest('[data-photo-label]');
      if (!sel) return;
      var i = Number(sel.getAttribute('data-photo-label'));
      if (state.photos[i]) state.photos[i].label = sel.value;
    });

    $('#photoView').addEventListener('click', function (ev) {
      if (ev.target.closest('[data-photo-close]')) closePhotoView();
    });

    syncInstallCard();
    window.addEventListener('appinstalled', function () {
      deferredInstall = null;
      try { localStorage.setItem('ktmFieldInstalled', '1'); } catch (_) {}
      hideInstallGate();
      syncInstallCard();
      toast('KTM Field installed - open it from your home screen', 'good');
    });
    if (window.matchMedia) {
      var standaloneQuery = window.matchMedia('(display-mode: standalone)');
      var onStandalone = function () { syncInstallCard(); };
      if (standaloneQuery.addEventListener) standaloneQuery.addEventListener('change', onStandalone);
      else if (standaloneQuery.addListener) standaloneQuery.addListener(onStandalone);
    }
    $('#installBtn').addEventListener('click', promptInstall);
    $('#igInstall').addEventListener('click', gateInstall);
    $('#igContinue').addEventListener('click', function () { hideInstallGate(true); });
    $('#copyLinkBtn').addEventListener('click', copyAppLink);
    $('#loginInstall').addEventListener('click', openInstallHelp);
    $('#installHelp').addEventListener('click', function (ev) {
      if (ev.target.closest('[data-close]')) closeInstallHelp();
    });
    $('#updateNow').addEventListener('click', function () {
      $('#updateBar').hidden = true;
      try { sessionStorage.setItem('ktmFieldReloadedAt', String(Date.now())); } catch (_) {}
      location.reload();
    });
    $('#installClose').addEventListener('click', function () {
      $('#installCard').hidden = true;
      try { localStorage.setItem('ktmFieldInstallDismissed', String(Date.now())); } catch (_) {}
    });

    $('#retryQueue').addEventListener('click', function () { flushQueue(); });
    var syncChip = $('#syncChip');
    if (syncChip) {
      syncChip.addEventListener('click', function () {
        var box = $('#queueBox');
        if (box) {
          box.hidden = false;
          try { box.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) {}
        }
        if (navigator.onLine === false) {
          toast('No network yet - these updates sit on the phone until it is back online.', 'bad');
          return;
        }
        flushQueue();
      });
    }
    window.addEventListener('online', function () { updateNet(); flushQueue(); flushFieldVisits(); });
    window.addEventListener('offline', function () { updateNet(); renderQueue(); });
    document.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Escape') return;
      if (document.querySelector('[data-dd].open')) { closeDd(null); return; }
      if (!$('#photoView').hidden) { closePhotoView(); return; }
      if (!$('#notif').hidden) { closeNotifs(); return; }
      if (!$('#siteSheet').hidden) { closeSite(); return; }
      if (!$('#profile').hidden) { closeProfile(); return; }
      if (!$('#installHelp').hidden) { closeInstallHelp(); return; }
      if (!$('#sheet').hidden) closeSheet();
    });
  }

  /* ---------- install the app on a phone ---------- */
  var deferredInstall = null;

  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;
  }
  function isIos() { return /iphone|ipad|ipod/i.test(navigator.userAgent); }

  /* Every install affordance disappears once the app is on the home screen;
     nothing nags an engineer who already installed it. */
  function wasInstalled() {
    try { return localStorage.getItem('ktmFieldInstalled') === '1'; } catch (_) { return false; }
  }

  function syncInstallCard() {
    var card = $('#installCard');
    var installed = isStandalone() || (wasInstalled() && !deferredInstall);
    var loginLink = $('#loginInstall');
    if (loginLink) loginLink.hidden = installed;
    var pfRow = $('#pfInstall');
    if (pfRow) pfRow.hidden = installed;
    if (!card) return;
    if (installed) { card.hidden = true; hideInstallGate(); return; }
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
    return (deferredInstall
      ? '<button id="helpInstall" class="btn primary" type="button">Install now</button>'
      : '') +
      steps +
      '<div class="link-box"><span>' + appLink() + '</span></div>' +
      '<button id="helpCopy" class="btn ghost small" type="button">Copy link for your team</button>';
  }

  function openInstallHelp() {
    var body = $('#installHelpBody');
    body.innerHTML = installHelpHtml();
    var copy = $('#helpCopy');
    if (copy) copy.addEventListener('click', copyAppLink);
    var go = $('#helpInstall');
    if (go) go.addEventListener('click', function () { closeInstallHelp(); promptInstall(); });
    $('#installHelp').hidden = false;
  }
  function closeInstallHelp() { $('#installHelp').hidden = true; }

  function promptInstall() {
    if (isStandalone() || wasInstalled()) {
      toast('Already installed - open KTM Field from your home screen');
      return;
    }
    if (deferredInstall) {
      /* Android/Chrome: one tap, the system install dialog, no instructions. */
      var prompt = deferredInstall;
      deferredInstall = null;
      prompt.prompt();
      if (prompt.userChoice) {
        prompt.userChoice.then(function (res) {
          if (res && res.outcome === 'accepted') {
            $('#installCard').hidden = true;
            hideInstallGate();
            syncInstallCard();
          }
        }).catch(function () {});
      }
      return;
    }
    openInstallHelp();
  }

  /* ---------- install gate ----------
     A phone opening the link without the app sees one install screen and nothing
     else. Android/Chrome installs from a single tap (the system dialog); iPhone
     Safari gets the two Share steps because it has no install API. The gate is
     gone for good once the app is on the home screen, and it comes back if the
     app is removed: Chrome fires beforeinstallprompt again and we drop the
     "installed" flag there. */
  var GATE_SKIP_KEY = 'ktmFieldGateSkipped';

  function isIosSafari() { return isIos() && !/crios|fxios|edgios|opios/i.test(navigator.userAgent); }
  function inAppBrowser() {
    return /(instagram|fbav|fban|fb_iab|line\/|micromessenger|; wv\))/i.test(navigator.userAgent);
  }
  function installedNow() { return isStandalone() || (wasInstalled() && !deferredInstall); }
  function gateSkipped() {
    try { return sessionStorage.getItem(GATE_SKIP_KEY) === '1'; } catch (_) { return false; }
  }

  function gateStepsHtml() {
    if (isIosSafari()) {
      return '<ol class="ig-ol">' +
        '<li>Tap the <b>Share</b> button in Safari\u2019s toolbar <span class="ig-share">\u21e5</span></li>' +
        '<li>Choose <b>Add to Home Screen</b></li>' +
        '<li>Tap <b>Add</b> - the KTM Field icon appears on your home screen</li>' +
        '</ol>';
    }
    if (isIos()) {
      return '<ol class="ig-ol">' +
        '<li>Open <b>app.ktmenergyexperts.co.in</b> in <b>Safari</b> - Chrome on iPhone cannot install apps</li>' +
        '<li>Tap <b>Share</b>, then <b>Add to Home Screen</b></li>' +
        '</ol>';
    }
    if (inAppBrowser()) {
      return '<ol class="ig-ol">' +
        '<li>Tap <b>\u22ee</b> at the top and choose <b>Open in browser</b> / <b>Open in Chrome</b></li>' +
        '<li>Then tap <b>Install app</b> on this screen</li>' +
        '</ol>';
    }
    return '<ol class="ig-ol">' +
      '<li>Open this page in <b>Chrome</b></li>' +
      '<li>Tap the <b>\u22ee</b> menu at the top right</li>' +
      '<li>Tap <b>Install app</b> (or <b>Add to Home screen</b>)</li>' +
      '</ol>';
  }

  function paintInstallGate() {
    var lead = $('#igLead');
    var steps = $('#igSteps');
    var btn = $('#igInstall');
    if (deferredInstall) {
      lead.textContent = 'One tap installs KTM Field on this phone. It then opens full screen and keeps working without network.';
      btn.hidden = false;
      btn.textContent = 'Install the app';
      steps.hidden = true;
      steps.innerHTML = '';
      return;
    }
    if (isIos()) {
      lead.textContent = 'Add KTM Field to your home screen - it then opens full screen, like a normal app.';
      btn.hidden = true;
    } else if (inAppBrowser()) {
      lead.textContent = 'This window cannot add the app - open the link in a browser to install it.';
      btn.hidden = true;
    } else {
      lead.textContent = 'Install KTM Field for full-screen, offline site work.';
      btn.hidden = false;
      btn.textContent = 'Install the app';
    }
    steps.innerHTML = gateStepsHtml();
    steps.hidden = !(isIos() || inAppBrowser());
  }

  function showInstallGate() {
    var gate = $('#installGate');
    if (!gate) return;
    if (installedNow() || gateSkipped()) { hideInstallGate(false); return; }
    paintInstallGate();
    gate.hidden = false;
    document.body.classList.add('gated');
    var card = $('#installCard');
    if (card) card.hidden = true;
  }
  function hideInstallGate(skip) {
    var gate = $('#installGate');
    if (gate) gate.hidden = true;
    document.body.classList.remove('gated');
    if (skip) { try { sessionStorage.setItem(GATE_SKIP_KEY, '1'); } catch (_) {} }
  }
  function gateInstall() {
    if (deferredInstall) { promptInstall(); return; }
    var steps = $('#igSteps');
    steps.innerHTML = gateStepsHtml();
    steps.hidden = false;
    if (isIos() && !isIosSafari()) toast('Open this link in Safari to install it.');
    else if (inAppBrowser()) toast('Open this link in Chrome to install it.');
    else toast('Use the browser menu and choose \u201cInstall app\u201d.');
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
        theme: state.theme || 'light',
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
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, kind === 'bad' ? 4200 : 2200);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
