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
    var active = state.theme || 'system';
    Array.prototype.forEach.call(seg.querySelectorAll('button'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-theme') === active);
    });
  }
  function applyTheme(pref) {
    var next = pref || 'system';
    state.theme = next;
    try { localStorage.setItem(THEME_KEY, next); } catch (_) {}
    document.documentElement.setAttribute('data-theme', resolvedTheme(next));
    paintThemeSeg();
  }
  function readThemePref() {
    try { return localStorage.getItem(THEME_KEY) || 'system'; } catch (_) { return 'system'; }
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
    busy: false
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
  function writeQueue(items) {
    try { localStorage.setItem(QUEUE_KEY, JSON.stringify(items)); } catch (_) {}
    renderQueue();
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
    registerSW();
    wireStatic();

    updateNet();
    api('/auth/me').then(function (me) {
      state.user = me.user;
      applyTheme((me.user && me.user.theme) || readThemePref());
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
    renderQueue();
  }
  function showLogin() {
    $('#app').hidden = true;
    $('#login').hidden = false;
    $('#loginEmail').focus();
  }

  /* ---------- data ---------- */
  function applyBundle(bundle) {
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
        toast(err.message || 'Could not load your work.', 'bad');
      }
    });
  }

  /* Engineers see their own visits plus visits shared with them or Everyone; managers and View-All see everything. */
  function visibleTasks() {
    var canSeeAll = state.permissions && (state.permissions.canFieldViewAll || state.permissions.canTasksAssign || state.permissions.isBoss);
    if (canSeeAll) return state.tasks;
    var myId = state.user && state.user.id;
    return state.tasks.filter(function (t) {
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
  function render() {
    var list = $('#list');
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
      return '<button class="card" data-task="' + esc(t.id) + '" type="button">' +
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

    $('#empty').hidden = items.length > 0;
    if (!items.length) {
      $('#empty').textContent = state.tab === 'done'
        ? 'No completed visits yet.'
        : state.tab === 'today' ? 'Nothing due today. Open the “Open” tab for later visits.' : 'No open visits.';
    }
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
        '<small>' + (q.error ? 'Rejected: ' + esc(q.error) : 'Saved on this phone — will sync when online') + '</small>' +
        '</span></li>';
    }).join('');
    render();
  }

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
      '<div><span class="k">Capacity</span><span class="v">' + esc(t.capacityKw ? t.capacityKw + ' kWp' : '—') + '</span></div>' +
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
          '</b><p>' + (bits.join(' · ') || '—') + '</p></div></li>';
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
    $('#sheetActions').innerHTML =
      '<button class="btn primary" data-act="submit-complete" type="button">Submit completion</button>' +
      '<button class="btn ghost" data-act="back" type="button">Back</button>';
  }

  function renderPhotos() {
    var grid = $('#photoGrid');
    if (!grid) return;
    grid.innerHTML = state.photos.map(function (p, i) {
      return '<div class="photo"><img alt="Site photo ' + (i + 1) + '" src="' + p.dataUrl + '">' +
        '<button type="button" data-drop-photo="' + i + '" aria-label="Remove photo">✕</button></div>';
    }).join('') + (state.photos.length < MAX_PHOTOS
      ? '<label class="photo-add">Add<input id="photoInput" type="file" accept="image/*" capture="environment" hidden></label>'
      : '');
    var input = $('#photoInput');
    if (input) input.addEventListener('change', onPhotoPicked);
  }

  function onPhotoPicked(ev) {
    var file = ev.target.files && ev.target.files[0];
    if (!file) return;
    toast('Preparing photo…');
    compress(file).then(function (dataUrl) {
      state.photos.push({ label: 'Site', caption: '', dataUrl: dataUrl });
      renderPhotos();
    }).catch(function () {
      toast('That photo could not be read.', 'bad');
    });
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
      toast('Saved', 'good');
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

  function enqueue(payload, label) {
    var items = readQueue();
    items.push({ id: 'q' + Date.now() + Math.random().toString(16).slice(2, 6), payload: payload, label: label, createdAt: new Date().toISOString() });
    writeQueue(items);
    setOffline(!navigator.onLine);
    toast('Saved on the phone — will sync when online', 'good');
  }

  function flushQueue() {
    var items = readQueue();
    if (!items.length || !navigator.onLine) { renderQueue(); return Promise.resolve(); }
    var chain = Promise.resolve();
    items.forEach(function (item) {
      chain = chain.then(function () {
        if (item.error) return;
        return api('/amc/work', { method: 'POST', body: item.payload }).then(function () {
          var left = readQueue().filter(function (q) { return q.id !== item.id; });
          writeQueue(left);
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
    return chain.then(function () { return load(); }).catch(function () {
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
    submitWork({
      taskId: t.id,
      kind: 'complete',
      workDate: todayISO(),
      note: note,
      checklist: checklist,
      photos: state.photos
    }, 'Completed ' + t.siteName).catch(function () {});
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
      tab.addEventListener('click', function () {
        document.querySelectorAll('.tab[data-tab]').forEach(function (t) { t.classList.remove('on'); });
        tab.classList.add('on');
        state.tab = tab.getAttribute('data-tab');
        render();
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
        btn.disabled = true;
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
        });
      });
    }

    $('#list').addEventListener('click', function (ev) {
      var card = ev.target.closest('[data-task]');
      if (!card) return;
      var task = state.tasks.find(function (t) { return t.id === card.getAttribute('data-task'); });
      if (task) openSheet(task);
    });

    $('#sheet').addEventListener('click', function (ev) {
      if (ev.target.closest('[data-close]')) { closeSheet(); return; }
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
      try { localStorage.setItem('ktmFieldInstalled', '1'); } catch (_) {}
    });
    $('#installBtn').addEventListener('click', promptInstall);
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
    window.addEventListener('online', function () { updateNet(); flushQueue(); });
    window.addEventListener('offline', function () { updateNet(); });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && !$('#profile').hidden) { closeProfile(); return; }
      if (ev.key === 'Escape' && !$('#installHelp').hidden) { closeInstallHelp(); return; }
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

  function syncInstallCard() {
    var card = $('#installCard');
    if (!card) return;
    if (isStandalone()) { card.hidden = true; return; }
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
        '<li>Open this page in <b>Safari</b> — Chrome on iPhone cannot install it.</li>' +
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
        '<p class="muted">Already installed? The KTM Field icon is on your home screen — open it from there.</p>';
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
          if (res && res.outcome === 'accepted') $('#installCard').hidden = true;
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
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, kind === 'bad' ? 4200 : 2200);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
