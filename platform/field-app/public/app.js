/* KTM Field — browser app.
 *
 * Talks only to this origin (/api/*), which the Worker in ../src proxies to the
 * studio Worker. The studio API owns every rule: who may write, which task an
 * engineer may touch, the status machine, and the photo size caps. This file
 * mirrors those rules in the UI so the engineer is never offered an action the
 * server will reject — it never decides anything itself.
 */
'use strict';

try {
  if (typeof location !== 'undefined' && location.protocol === 'http:') {
    const _h = String(location.hostname || '').toLowerCase();
    if (_h && _h !== 'localhost' && _h !== '127.0.0.1' && _h !== '[::1]' && _h !== '::1' &&
        !/\.(localhost|local|test|internal)$/.test(_h)) {
      location.replace('https://' + location.host + location.pathname + location.search + location.hash);
    }
  }
} catch (_) {}

const API = '/api';
const TOKEN_KEY = 'ktm.field.token';
/* Just inside the studio Worker's limits (480000 chars each, 1500000 total,
   6 photos, ~350 KB each) so a photo that fits here is never rejected there. */
const PHOTO_MAX = 6;
const PHOTO_CHARS_EACH = 470000;
const PHOTO_CHARS_TOTAL = 1450000;

const CHECK_OPTIONS = ['Checked – OK', 'Cleaned – OK', 'Needs attention', 'Part replaced', 'Not accessible'];

const state = {
  token: '',
  user: null,
  data: null,
  scope: 'mine',
  openTaskId: '',
  dialogTaskId: '',
  editingTaskId: '',
  visiblePicked: new Set(),
  photos: [],
  busy: false
};

/* ---------- tiny helpers ---------- */
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));
const todayStr = () => new Date().toISOString().slice(0, 10);
function addDaysStr(iso, days) {
  const raw = /^\d{4}-\d{2}-\d{2}$/.test(String(iso || '')) ? iso : todayStr();
  const ms = Date.parse(raw + 'T00:00:00Z');
  return new Date(ms + Math.max(0, Number(days) || 0) * 86400000).toISOString().slice(0, 10);
}

function toast(message, ms) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.hidden = true; }, ms || 2600);
}

function fmtDate(value) {
  const raw = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw || '—';
  const d = new Date(raw + 'T00:00:00');
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function fmtWhen(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

function digits(value) { return String(value || '').replace(/[^\d+]/g, ''); }

function statusChipClass(status) {
  if (status === 'Done') return 'done';
  if (status === 'Hold') return 'hold';
  if (status === 'In progress') return 'progress';
  return 'scheduled';
}

function show(view) {
  for (const id of ['login-view', 'list-view', 'detail-view']) {
    $(id).hidden = id !== view;
  }
  window.scrollTo(0, 0);
}

/* ---------- session ---------- */
function readToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY) || '';
  } catch (_) { return ''; }
}

function storeToken(token, remember) {
  try {
    localStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
    (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, token);
  } catch (_) { /* private mode: the in-memory token still works */ }
}

function clearToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
  } catch (_) {}
  state.token = '';
  state.user = null;
  state.data = null;
}

/* ---------- api ---------- */
async function api(path, options) {
  const opts = options || {};
  const headers = new Headers();
  headers.set('Accept', 'application/json');
  headers.set('X-KTM-Surface', 'field');
  if (state.token) headers.set('Authorization', 'Bearer ' + state.token);
  if (opts.body !== undefined) headers.set('Content-Type', 'application/json');

  let res;
  try {
    res = await fetch(API + path, {
      method: opts.method || 'GET',
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      credentials: 'same-origin'
    });
  } catch (_) {
    throw new Error('No connection. Move to a spot with signal and try again.');
  }

  const type = res.headers.get('content-type') || '';
  const payload = type.includes('application/json') ? await res.json().catch(() => null) : null;

  if (res.status === 401 && path !== '/auth/login') {
    clearToken();
    show('login-view');
    throw new Error('Your session ended. Please sign in again.');
  }
  if (res.status === 403 && payload && payload.code === 'FIELD_APP_DISABLED') {
    clearToken();
    show('login-view');
    const errorEl = $('login-error');
    if (errorEl) {
      errorEl.textContent = payload.error || 'Field App access is disabled for your account. Ask your Admin to enable Field App Access.';
      errorEl.hidden = false;
    }
    const err = new Error(payload.error || 'Field App access is disabled for your account.');
    err.status = 403;
    err.code = 'FIELD_APP_DISABLED';
    throw err;
  }
  if (!res.ok) {
    const err = new Error((payload && payload.error) || ('Request failed (' + res.status + ')'));
    err.status = res.status;
    throw err;
  }
  return payload || {};
}

/* ---------- auth ---------- */
async function signIn(event) {
  event.preventDefault();
  const button = $('login-submit');
  const errorEl = $('login-error');
  errorEl.hidden = true;
  button.disabled = true;
  button.textContent = 'Signing in…';
  try {
    const remember = $('login-remember').checked;
    const out = await api('/auth/login', {
      method: 'POST',
      body: {
        email: $('login-email').value.trim(),
        password: $('login-password').value,
        remember
      }
    });
    state.token = out.token || '';
    state.user = out.user || null;
    if (!state.token) throw new Error('Sign in did not return a session. Ask your admin to check the account.');
    storeToken(state.token, remember);
    $('login-password').value = '';
    await refresh();
  } catch (e) {
    errorEl.textContent = e.message;
    errorEl.hidden = false;
  } finally {
    button.disabled = false;
    button.textContent = 'Sign in';
  }
}

async function signOut() {
  try { await api('/auth/logout', { method: 'POST', body: {} }); } catch (_) {}
  clearToken();
  show('login-view');
}

/* ---------- data ---------- */
async function refresh() {
  const payload = await api('/amc');
  state.data = payload;
  if (!state.user && payload && payload.viewer) state.user = payload.viewer;
  if (!state.user) {
    const me = await api('/auth/me').catch(() => null);
    if (me && me.user) state.user = me.user;
  }
  $('who').textContent = (state.user && state.user.name) || '';
  const perms = (payload && payload.permissions) || {};
  const seesAll = Boolean(perms.canFieldViewAll || perms.canTasksAssign || perms.isBoss);
  const canScheduleAny = Boolean(perms.canTasksAssign || perms.canFieldAssignOthers || perms.canFieldScheduleSelf);
  $('tab-all').hidden = !seesAll;
  if ($('schedule-btn')) $('schedule-btn').hidden = !canScheduleAny;
  if (!seesAll) {
    state.scope = 'mine';
    $('tab-mine').classList.add('is-active');
    $('tab-all').classList.remove('is-active');
  }
  renderList();
  if (state.openTaskId) renderDetail(state.openTaskId);
  show(state.openTaskId ? 'detail-view' : 'list-view');
}

function visibilityLabel(task) {
  const mode = task.visibilityMode || 'assigned';
  if (mode === 'everyone') return 'Everyone';
  if (mode === 'selected') {
    const names = Array.isArray(task.visibleNames) ? task.visibleNames : [];
    return names.length ? ('Shared (' + names.length + ')') : 'Shared';
  }
  return 'Only ' + (task.assignedName || 'Assigned');
}

function taskList() {
  const all = (state.data && state.data.tasks) || [];
  const mine = all.filter((t) =>
    (t.assignedTo && t.assignedTo === (state.user && state.user.id)) ||
    t.visibilityMode === 'everyone' ||
    (Array.isArray(t.visibleTo) && Boolean(state.user && state.user.id) && t.visibleTo.includes(state.user.id))
  );
  const list = state.scope === 'all' ? all.slice() : mine;
  const today = todayStr();
  const rank = (t) => {
    const lastDate = t.dueDate || t.scheduledDate;
    return t.status === 'Done' ? 3 : (lastDate && lastDate < today ? 0 : 1);
  };
  return list.sort((a, b) => {
    const diff = rank(a) - rank(b);
    if (diff !== 0) return diff;
    return String(a.dueDate || a.scheduledDate || '').localeCompare(String(b.dueDate || b.scheduledDate || ''));
  });
}

function renderList() {
  const tasks = taskList();
  const today = todayStr();
  const open = tasks.filter((t) => t.status !== 'Done');
  const late = open.filter((t) => {
    const lastDate = t.dueDate || t.scheduledDate;
    return lastDate && lastDate < today;
  });
  const dueToday = open.filter((t) => {
    const start = t.scheduledDate || '';
    const last = t.dueDate || start;
    return (start <= today && last >= today) || start === today;
  });

  $('summary').innerHTML =
    '<div class="stat"><b>' + esc(open.length) + '</b><span>Open</span></div>' +
    '<div class="stat"><b>' + esc(late.length) + '</b><span>Overdue</span></div>' +
    '<div class="stat"><b>' + esc(dueToday.length) + '</b><span>Active today</span></div>';

  const perms = (state.data && state.data.permissions) || {};
  const canWork = Boolean(perms.canWorkRecord || perms.canTasksAssign);

  const listEl = $('task-list');
  listEl.innerHTML = tasks.map((t) => {
    const lastDate = t.dueDate || t.scheduledDate || '';
    const durDays = Math.max(1, Number(t.durationDays) || 1);
    const isLate = t.status !== 'Done' && lastDate && lastDate < today;
    const dateBadge = lastDate && t.scheduledDate && lastDate > t.scheduledDate
      ? (fmtDate(t.scheduledDate) + ' → ' + fmtDate(lastDate) + ' · ' + durDays + 'd')
      : fmtDate(t.scheduledDate);
    return '' +
      '<button class="card' + (isLate ? ' overdue' : '') + '" type="button" data-task="' + esc(t.id) + '">' +
        '<div class="card-top">' +
          '<div>' +
            '<div class="card-code">' + esc(t.siteCode || 'SITE') + (t.type ? ' · ' + esc(t.type) : '') + '</div>' +
            '<div class="card-name">' + esc(t.siteName || t.customerName || 'Site') + '</div>' +
            '<div class="card-meta">' + esc(t.location || '') + (t.customerName && t.siteName ? ' · ' + esc(t.customerName) : '') + '</div>' +
          '</div>' +
          '<span class="chip ' + statusChipClass(t.status) + '">' + esc(t.status) + '</span>' +
        '</div>' +
        '<div class="card-foot">' +
          '<span class="chip plain">' + esc(dateBadge) + '</span>' +
          (isLate ? '<span class="chip late">Overdue</span>' : '') +
          (t.visibilityMode === 'everyone' ? '<span class="chip vis-all">Everyone</span>' : '') +
          (t.visibilityMode === 'selected' ? '<span class="chip vis-sel">' + esc(visibilityLabel(t)) + '</span>' : '') +
          (state.scope === 'all' && t.assignedName ? '<span class="chip plain">' + esc(t.assignedName) + '</span>' : '') +
          (t.capacityKw ? '<span class="chip plain">' + esc(t.capacityKw) + ' kWp</span>' : '') +
          (t.photosCount ? '<span class="chip plain">' + esc(t.photosCount) + ' photos</span>' : '') +
        '</div>' +
      '</button>';
  }).join('');

  const empty = $('list-empty');
  if (!tasks.length) {
    empty.hidden = false;
    empty.textContent = state.scope === 'all'
      ? 'No visits have been scheduled yet.'
      : (canWork
        ? 'Nothing is assigned to you right now. Tap + Schedule if enabled or pull refresh.'
        : 'Your account cannot record field work. Ask your admin for field access.');
  } else {
    empty.hidden = true;
  }
}

/* ---------- detail ---------- */
function findTask(id) {
  return ((state.data && state.data.tasks) || []).find((t) => t.id === id) || null;
}

function openTask(id) {
  state.openTaskId = id;
  renderDetail(id);
  show('detail-view');
}

function entriesFor(taskId) {
  return ((state.data && state.data.workEntries) || []).filter((w) => w.taskId === taskId);
}

function checklistAllowed(task) {
  return Boolean(task) && task.type === 'Cleaning' && !String(task.serviceScope || '').includes('Only visit');
}

function canActOnTask(task) {
  const perms = (state.data && state.data.permissions) || {};
  if (perms.canTasksAssign || perms.canFieldAssignOthers) return true;
  if (!perms.canWorkRecord) return false;
  const uid = state.user && state.user.id;
  if (!uid) return false;
  if (task.visibilityMode === 'everyone') return true;
  if (Array.isArray(task.visibleTo) && task.visibleTo.includes(uid)) return true;
  return Boolean(task.assignedTo && task.assignedTo === uid);
}

function renderDetail(taskId) {
  const task = findTask(taskId);
  const body = $('detail-body');
  const actions = $('detail-actions');
  if (!task) {
    body.innerHTML = '<p class="empty">This task is no longer available. Go back and refresh.</p>';
    actions.innerHTML = '';
    if ($('detail-edit-btn')) $('detail-edit-btn').hidden = true;
    return;
  }

  const perms = (state.data && state.data.permissions) || {};
  const canWork = canActOnTask(task);
  const canEditSchedule = Boolean(perms.canFieldEditTask || perms.canTasksAssign || perms.canFieldAssignOthers);
  if ($('detail-edit-btn')) $('detail-edit-btn').hidden = !canEditSchedule;
  const entries = entriesFor(task.id);
  const phone = digits(task.phone);

  $('detail-title').textContent = task.siteCode || task.siteName || 'Site';

  const lastDate = task.dueDate || task.scheduledDate || '';
  const durDays = Math.max(1, Number(task.durationDays) || 1);
  const visDetail = task.visibilityMode === 'everyone'
    ? 'Everyone (All field logins)'
    : task.visibilityMode === 'selected'
      ? ('Selected: ' + ((task.visibleNames && task.visibleNames.length) ? task.visibleNames.join(', ') : 'Team'))
      : ('Only ' + (task.assignedName || 'Assigned engineer'));

  const rows = [
    ['Site', task.siteName],
    ['Customer', task.customerName],
    ['Location', task.location],
    ['Capacity', task.capacityKw ? task.capacityKw + ' kWp' : ''],
    ['Service scope', task.serviceScope],
    ['Frequency', task.visitFreq],
    ['Visit type', task.type],
    ['Planned start', fmtDate(task.scheduledDate)],
    ['Complete by (last date)', fmtDate(lastDate) + (durDays > 1 ? ' (' + durDays + ' days)' : ' (Same day)')],
    ['Engineer', task.assignedName || 'Unassigned'],
    ['App visibility', visDetail],
    ['Notes', task.notes || ''],
    ['AMC status', task.amcStatusLabel || '']
  ].filter((r) => r[1]);

  body.innerHTML = '' +
    '<div class="panel">' +
      '<div class="card-top">' +
        '<div>' +
          '<div class="card-name">' + esc(task.siteName || task.customerName || 'Site') + '</div>' +
          '<div class="card-meta">' + esc(task.customerName || '') + '</div>' +
        '</div>' +
        '<span class="chip ' + statusChipClass(task.status) + '">' + esc(task.status) + '</span>' +
      '</div>' +
      (task.status === 'Hold' && task.holdReason
        ? '<div class="banner warn" data-gap="1">On hold: ' + esc(task.holdReason) + '</div>'
        : '') +
      '<div class="contact-row">' +
        (phone ? '<a class="btn btn-ghost" href="tel:' + esc(phone) + '">Call</a>' : '') +
        (phone ? '<a class="btn btn-ghost" href="https://wa.me/' + esc(phone.replace(/^\+/, '')) + '" target="_blank" rel="noopener">WhatsApp</a>' : '') +
        (task.location ? '<a class="btn btn-ghost" href="https://maps.google.com/?q=' + encodeURIComponent(task.siteName + ' ' + task.location) + '" target="_blank" rel="noopener">Map</a>' : '') +
      '</div>' +
    '</div>' +
    '<div class="panel">' +
      '<h3>Site details</h3>' +
      '<dl class="kv">' + rows.map((r) => '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>').join('') + '</dl>' +
    '</div>' +
    (!canWork ? '<div class="banner info">Your account can view this visit but cannot record work. Ask your admin for field access.</div>' : '') +
    '<div class="panel">' +
      '<h3>Work timeline' + (task.photosCount ? ' · ' + esc(task.photosCount) + ' photos' : '') + '</h3>' +
      (entries.length
        ? '<ul class="timeline">' + entries.map((e) => '' +
            '<li>' +
              '<div class="t-what">' + esc(e.action || e.kind) + (e.photoCount ? ' · ' + esc(e.photoCount) + ' photos' : '') + '</div>' +
              '<div class="t-when">' + esc(fmtWhen(e.at)) + (e.byName ? ' · ' + esc(e.byName) : '') + ' · ' + esc(fmtDate(e.workDate)) + '</div>' +
              (e.summary ? '<div class="t-note">' + esc(e.summary) + '</div>' : '') +
            '</li>').join('') + '</ul>'
        : '<p class="muted">No field updates recorded yet.</p>') +
      (task.photosCount ? '<div class="sheet-actions"><button class="btn btn-ghost" type="button" data-photos="' + esc(task.id) + '">Show ' + esc(task.photosCount) + ' photos</button></div>' : '') +
    '</div>';

  if (!canWork) { actions.innerHTML = ''; return; }

  if (task.status === 'Scheduled') {
    actions.innerHTML = '<button class="btn btn-primary btn-wide" type="button" data-act="start">Start work</button>';
  } else if (task.status === 'In progress') {
    actions.innerHTML =
      '<button class="btn btn-ghost" type="button" data-act="hold">Put on hold</button>' +
      '<button class="btn btn-go" type="button" data-act="complete">Complete visit</button>';
  } else if (task.status === 'Hold') {
    actions.innerHTML =
      '<button class="btn btn-primary" type="button" data-act="resume">Resume work</button>' +
      '<button class="btn btn-ghost" type="button" data-act="holdedit">Change reason</button>';
  } else {
    actions.innerHTML = '<button class="btn btn-ghost btn-wide" type="button" disabled>Visit completed</button>';
  }
}

/* ---------- work actions ---------- */
function setBusy(busy) {
  state.busy = busy;
  document.body.style.cursor = busy ? 'progress' : '';
}

async function submitWork(kind, extra) {
  if (state.busy) return;
  const taskId = state.openTaskId;
  if (!taskId) return;
  setBusy(true);
  try {
    const payload = Object.assign({
      taskId,
      kind,
      workDate: todayStr()
    }, extra || {});
    const out = await api('/amc/work', { method: 'POST', body: payload });
    if (state.data && out.tasks) {
      state.data.tasks = out.tasks;
      state.data.workEntries = out.workEntries || state.data.workEntries;
      state.data.summary = out.summary || state.data.summary;
    }
    renderDetail(taskId);
    renderList();
    toast(kind === 'start' ? 'Work started' : kind === 'hold' ? 'Marked on hold' : kind === 'resume' ? 'Work resumed' : 'Visit completed');
    return true;
  } catch (e) {
    toast(e.message, 3600);
    if (e.status === 409) await refresh().catch(() => {});
    return false;
  } finally {
    setBusy(false);
  }
}

/* ---------- photos ---------- */
function renderPhotos() {
  const list = $('photo-list');
  list.innerHTML = state.photos.map((p, i) => '' +
    '<figure>' +
      '<img src="' + esc(p.dataUrl) + '" alt="' + esc(p.label || 'Site photo') + '">' +
      '<button class="photo-remove" type="button" data-remove-photo="' + i + '" aria-label="Remove photo">×</button>' +
      '<figcaption>' + esc(p.label || 'Site') + '</figcaption>' +
    '</figure>').join('');
  const used = state.photos.reduce((n, p) => n + p.dataUrl.length, 0);
  $('photo-counter').textContent = '· ' + state.photos.length + '/' + PHOTO_MAX +
    (used ? ' (' + Math.round(used / 1400) + ' KB)' : '');
}

async function compressPhoto(file) {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error('That photo could not be read.');
  let maxEdge = 1600;
  let quality = 0.72;
  try {
    for (let attempt = 0; attempt < 9; attempt += 1) {
      const longest = Math.max(bitmap.width, bitmap.height);
      const scale = Math.min(1, maxEdge / longest);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL('image/jpeg', quality);
      if (url.length <= PHOTO_CHARS_EACH) return url;
      if (quality > 0.46) quality -= 0.09;
      else { maxEdge = Math.round(maxEdge * 0.78); quality = 0.6; }
    }
  } finally {
    if (typeof bitmap.close === 'function') bitmap.close();
  }
  throw new Error('That photo is too large even after compression. Try a lower-resolution photo.');
}

async function addPhotoFiles(files) {
  const picked = Array.from(files || []);
  if (!picked.length) return;
  for (const file of picked) {
    if (state.photos.length >= PHOTO_MAX) { toast('Maximum ' + PHOTO_MAX + ' photos per update.'); break; }
    if (!/^image\//.test(file.type || '')) continue;
    try {
      const dataUrl = await compressPhoto(file);
      const used = state.photos.reduce((n, p) => n + p.dataUrl.length, 0);
      if (used + dataUrl.length > PHOTO_CHARS_TOTAL) {
        toast('Photo budget for one update is full. Remove a photo first.');
        break;
      }
      state.photos.push({ dataUrl, label: state.photos.length === 0 ? 'Before' : 'Site', caption: '' });
      renderPhotos();
    } catch (e) {
      toast(e.message, 3600);
    }
  }
}

/* ---------- dialogs ---------- */
function openComplete() {
  const task = findTask(state.openTaskId);
  if (!task) return;
  state.dialogTaskId = task.id;
  state.photos = [];
  $('complete-sub').textContent = (task.siteCode ? task.siteCode + ' · ' : '') + (task.siteName || '') + ' — ' + task.type;
  $('complete-note').value = '';
  $('complete-next').value = '';
  $('complete-error').hidden = true;
  renderPhotos();

  const fields = [];
  if (checklistAllowed(task)) {
    fields.push(selectField('modules', 'Module cleaning'));
  }
  fields.push(selectField('inverter', 'Inverter'));
  fields.push(selectField('acdb', 'ACDB / distribution'));
  fields.push(selectField('earthing', 'Earthing & cabling'));
  $('checklist-fields').innerHTML = fields.join('');
  $('complete-dialog').showModal();
}

function selectField(name, label) {
  return '' +
    '<label class="field">' +
      '<span>' + esc(label) + '</span>' +
      '<select data-check="' + esc(name) + '">' +
        CHECK_OPTIONS.map((o) => '<option value="' + esc(o) + '">' + esc(o) + '</option>').join('') +
      '</select>' +
    '</label>';
}

async function submitComplete(event) {
  event.preventDefault();
  const task = findTask(state.dialogTaskId);
  if (!task) return;
  const button = $('complete-submit');
  const errorEl = $('complete-error');
  errorEl.hidden = true;

  const checklist = {};
  for (const el of document.querySelectorAll('#checklist-fields [data-check]')) {
    checklist[el.getAttribute('data-check')] = el.value;
  }
  if (!checklistAllowed(task)) checklist.modules = 'N/A (Visit only)';

  const body = {
    checklist,
    note: $('complete-note').value.trim(),
    photos: state.photos.slice()
  };
  const next = $('complete-next').value;
  if (/^\d{4}-\d{2}-\d{2}$/.test(next)) body.nextServiceAt = next;

  button.disabled = true;
  button.textContent = 'Saving…';
  const ok = await submitWork('complete', body);
  button.disabled = false;
  button.textContent = 'Complete visit';
  if (ok) {
    $('complete-dialog').close();
    state.photos = [];
  } else {
    errorEl.textContent = 'Could not save. Check the message above and try again.';
    errorEl.hidden = false;
  }
}

function openHold() {
  const task = findTask(state.openTaskId);
  if (!task) return;
  state.dialogTaskId = task.id;
  $('hold-reason').value = task.holdReason || '';
  $('hold-error').hidden = true;
  $('hold-dialog').showModal();
}

async function submitHold(event) {
  event.preventDefault();
  const reason = $('hold-reason').value.trim();
  const errorEl = $('hold-error');
  if (!reason) {
    errorEl.textContent = 'Please write why the work cannot continue.';
    errorEl.hidden = false;
    return;
  }
  const button = $('hold-submit');
  button.disabled = true;
  const task = findTask(state.dialogTaskId);
  const kind = task && task.status === 'Hold' ? 'hold' : 'hold';
  const ok = await submitWork(kind, { holdReason: reason });
  button.disabled = false;
  if (ok) $('hold-dialog').close();
}

async function showPhotos(taskId) {
  const dialog = $('photos-dialog');
  const body = $('photos-body');
  body.innerHTML = '<p class="muted">Loading photos…</p>';
  dialog.showModal();
  try {
    const out = await api('/amc/work?taskId=' + encodeURIComponent(taskId));
    const photos = ((out && out.workEntries) || []).reduce((all, entry) => {
      for (const p of (entry.photos || [])) all.push({ photo: p, entry });
      return all;
    }, []);
    if (!photos.length) { body.innerHTML = '<p class="muted">No photos for this visit yet.</p>'; return; }
    body.innerHTML = photos.map((item) => '' +
      '<figure>' +
        '<img src="' + esc(item.photo.dataUrl) + '" alt="' + esc(item.photo.caption || item.photo.label || 'Site photo') + '">' +
        '<figcaption>' + esc(item.photo.label || 'Site') + ' · ' + esc(fmtDate(item.entry.workDate)) + '</figcaption>' +
      '</figure>').join('');
  } catch (e) {
    body.innerHTML = '<p class="form-error">' + esc(e.message) + '</p>';
  }
}

/* ---------- scheduling ---------- */
function syncScheduleDurChips(days) {
  document.querySelectorAll('#sched-dur-chips [data-dur]').forEach((btn) => {
    btn.classList.toggle('is-active', Number(btn.getAttribute('data-dur')) === Number(days));
  });
}

function updateScheduleSiteScope(applyDefaultAssignee) {
  const sites = (state.data && state.data.contracts) || [];
  const siteId = $('sched-site').value;
  const site = sites.find((s) => s.id === siteId) || null;
  const onlyVisit = Boolean(site && String(site.serviceScope || '').includes('Only visit'));
  const typeSel = $('sched-type');
  const cleanOpt = Array.from(typeSel.options).find((o) => o.value === 'Cleaning');
  if (cleanOpt) cleanOpt.disabled = onlyVisit;
  if (onlyVisit) typeSel.value = 'Visit';
  const hintEl = $('sched-scope-hint');
  if (hintEl) {
    hintEl.textContent = onlyVisit
      ? 'Only visit – No cleaning allowed for this site.'
      : (site && site.visitFreq && site.visitFreq !== 'Not set' ? ('Frequency: ' + site.visitFreq) : '');
  }
  const perms = (state.data && state.data.permissions) || {};
  const canAssignOthers = Boolean(perms.canTasksAssign || perms.canFieldAssignOthers);
  if (applyDefaultAssignee && !state.editingTaskId && canAssignOthers && site && site.assignedTo) {
    if (Array.from($('sched-assignee').options).some((o) => o.value === site.assignedTo)) {
      $('sched-assignee').value = site.assignedTo;
      renderScheduleVisibleList();
    }
  }
}

function renderScheduleVisibleList() {
  const perms = (state.data && state.data.permissions) || {};
  const canAssignOthers = Boolean(perms.canTasksAssign || perms.canFieldAssignOthers);
  const visMode = canAssignOthers ? ($('sched-visibility').value || 'assigned') : 'assigned';
  $('sched-visible-wrap').hidden = visMode !== 'selected';
  if (visMode !== 'selected') return;
  const engineers = (state.data && state.data.engineers) || [];
  const primaryId = $('sched-assignee').value || '';
  if (primaryId) state.visiblePicked.add(primaryId);
  $('sched-visible-list').innerHTML = engineers.map((m) => {
    const isPrimary = m.id === primaryId;
    const checked = isPrimary || state.visiblePicked.has(m.id);
    return '<label class="member-check' + (checked ? ' is-checked' : '') + '">' +
      '<input type="checkbox" value="' + esc(m.id) + '"' + (checked ? ' checked' : '') + (isPrimary ? ' disabled' : '') + '>' +
      '<span>' + esc(m.name || 'Member') + (isPrimary ? ' (Primary)' : (m.department ? ' · ' + esc(m.department) : '')) + '</span>' +
    '</label>';
  }).join('') || '<p class="muted">No team members available.</p>';
}

function openSchedule(editTask) {
  if (!state.data) return;
  const sites = (state.data && state.data.contracts) || [];
  if (!sites.length) {
    toast('No AMC sites found yet. Add sites in Dashboard first.');
    return;
  }
  const perms = (state.data && state.data.permissions) || {};
  const canAssignOthers = Boolean(perms.canTasksAssign || perms.canFieldAssignOthers);
  const task = editTask || null;
  state.editingTaskId = task ? task.id : '';

  $('schedule-title').textContent = task ? 'Edit Visit / Cleaning' : 'Schedule Visit / Cleaning';
  $('schedule-submit').textContent = task ? 'Save changes' : 'Schedule';
  $('schedule-error').hidden = true;

  $('sched-site').innerHTML = sites.map((s) =>
    '<option value="' + esc(s.id) + '">' + esc((s.siteCode ? s.siteCode + ' · ' : '') + (s.siteName || s.customerName || 'Site')) + '</option>'
  ).join('');
  if (task && task.siteId) $('sched-site').value = task.siteId;

  const startVal = (task && task.scheduledDate) || todayStr();
  const durVal = Math.max(1, Number((task && task.durationDays) || 1));
  const dueVal = (task && task.dueDate && task.dueDate >= startVal) ? task.dueDate : addDaysStr(startVal, durVal - 1);
  $('sched-type').value = (task && task.type) || 'Cleaning';
  $('sched-date').value = startVal;
  $('sched-duration').value = String(durVal);
  $('sched-due').min = startVal;
  $('sched-due').value = dueVal;
  syncScheduleDurChips(durVal);

  const engineers = (state.data && state.data.engineers) || [];
  const assignSel = $('sched-assignee');
  if (canAssignOthers) {
    assignSel.disabled = false;
    assignSel.innerHTML = engineers.map((m) =>
      '<option value="' + esc(m.id) + '" data-name="' + esc(m.name || '') + '">' +
        esc((m.name || 'Engineer') + (m.department ? ' (' + m.department + ')' : '')) +
      '</option>'
    ).join('');
    const wanted = (task && task.assignedTo) || (state.user && state.user.id) || (engineers[0] && engineers[0].id) || '';
    if (wanted && Array.from(assignSel.options).some((o) => o.value === wanted)) {
      assignSel.value = wanted;
    }
    $('sched-visibility-field').hidden = false;
    $('sched-visibility').value = (task && task.visibilityMode) || 'assigned';
  } else {
    const meId = (state.user && state.user.id) || '';
    const meName = (state.user && state.user.name) || 'Me';
    assignSel.innerHTML = '<option value="' + esc(meId) + '" data-name="' + esc(meName) + '">Myself (' + esc(meName) + ')</option>';
    assignSel.value = meId;
    assignSel.disabled = true;
    $('sched-visibility-field').hidden = true;
    $('sched-visibility').value = 'assigned';
  }

  state.visiblePicked = new Set(Array.isArray(task && task.visibleTo) ? task.visibleTo : (assignSel.value ? [assignSel.value] : []));
  $('sched-notes').value = (task && task.notes) || '';
  updateScheduleSiteScope(!task);
  renderScheduleVisibleList();
  $('schedule-dialog').showModal();
}

async function submitSchedule(event) {
  event.preventDefault();
  const errorEl = $('schedule-error');
  const submitBtn = $('schedule-submit');
  errorEl.hidden = true;

  const perms = (state.data && state.data.permissions) || {};
  const canAssignOthers = Boolean(perms.canTasksAssign || perms.canFieldAssignOthers);
  const assignSel = $('sched-assignee');
  const assignedTo = assignSel.value || (state.user && state.user.id) || '';
  const selOpt = assignSel.options[assignSel.selectedIndex];
  const assignedName = (selOpt && selOpt.getAttribute('data-name')) || (state.user && state.user.name) || '';
  const plannedDate = $('sched-date').value || todayStr();
  const durationDays = Math.max(1, Math.min(365, Math.round(Number($('sched-duration').value) || 1)));
  const dueDate = $('sched-due').value || addDaysStr(plannedDate, durationDays - 1);
  const visibilityMode = canAssignOthers ? ($('sched-visibility').value || 'assigned') : 'assigned';
  const visibleTo = visibilityMode === 'selected'
    ? Array.from(document.querySelectorAll('#sched-visible-list input[type="checkbox"]:checked')).map((cb) => cb.value)
    : (assignedTo ? [assignedTo] : []);

  if (visibilityMode === 'selected' && !visibleTo.length) {
    errorEl.textContent = 'Select at least one member who will see this visit.';
    errorEl.hidden = false;
    return;
  }

  const body = {
    siteId: $('sched-site').value,
    taskType: $('sched-type').value || 'Cleaning',
    type: $('sched-type').value || 'Cleaning',
    plannedDate,
    scheduledDate: plannedDate,
    dueDate,
    durationDays,
    visibilityMode,
    visibleTo,
    assignedTo,
    assignedName,
    notes: $('sched-notes').value.trim()
  };

  submitBtn.disabled = true;
  try {
    if (state.editingTaskId) {
      await api('/amc/tasks/' + encodeURIComponent(state.editingTaskId), { method: 'PUT', body });
      toast('Schedule updated');
    } else {
      await api('/amc/tasks', { method: 'POST', body });
      toast('Visit scheduled');
    }
    $('schedule-dialog').close();
    await refresh();
  } catch (e) {
    errorEl.textContent = e.message;
    errorEl.hidden = false;
  } finally {
    submitBtn.disabled = false;
  }
}

/* ---------- wiring ---------- */
function onListClick(event) {
  const card = event.target.closest('[data-task]');
  if (card) openTask(card.getAttribute('data-task'));
}

function onDetailClick(event) {
  const photoBtn = event.target.closest('[data-photos]');
  if (photoBtn) { showPhotos(photoBtn.getAttribute('data-photos')); return; }
  const act = event.target.closest('[data-act]');
  if (!act) return;
  const kind = act.getAttribute('data-act');
  if (kind === 'start') submitWork('start');
  else if (kind === 'resume') submitWork('resume');
  else if (kind === 'complete') openComplete();
  else if (kind === 'hold' || kind === 'holdedit') openHold();
}

function init() {
  $('login-form').addEventListener('submit', signIn);
  $('signout-btn').addEventListener('click', signOut);
  $('refresh-btn').addEventListener('click', () => refresh().then(() => toast('Updated')).catch((e) => toast(e.message)));
  $('detail-refresh').addEventListener('click', () => refresh().then(() => toast('Updated')).catch((e) => toast(e.message)));
  $('back-btn').addEventListener('click', () => { state.openTaskId = ''; show('list-view'); });
  $('task-list').addEventListener('click', onListClick);
  $('detail-actions').addEventListener('click', onDetailClick);
  $('detail-body').addEventListener('click', onDetailClick);

  $('schedule-btn').addEventListener('click', () => openSchedule(null));
  $('detail-edit-btn').addEventListener('click', () => {
    const task = findTask(state.openTaskId);
    if (task) openSchedule(task);
  });
  $('schedule-form').addEventListener('submit', submitSchedule);
  $('sched-site').addEventListener('change', () => updateScheduleSiteScope(true));
  $('sched-assignee').addEventListener('change', renderScheduleVisibleList);
  $('sched-visibility').addEventListener('change', renderScheduleVisibleList);
  $('sched-visible-list').addEventListener('change', (e) => {
    const cb = e.target;
    if (!cb || cb.type !== 'checkbox') return;
    if (cb.checked) state.visiblePicked.add(cb.value);
    else state.visiblePicked.delete(cb.value);
    const wrap = cb.closest('.member-check');
    if (wrap) wrap.classList.toggle('is-checked', cb.checked);
  });
  $('sched-date').addEventListener('change', () => {
    const s = $('sched-date').value || todayStr();
    const d = Math.max(1, Math.min(365, Math.round(Number($('sched-duration').value) || 1)));
    $('sched-due').min = s;
    $('sched-due').value = addDaysStr(s, d - 1);
  });
  $('sched-duration').addEventListener('input', () => {
    const s = $('sched-date').value || todayStr();
    const d = Math.max(1, Math.min(365, Math.round(Number($('sched-duration').value) || 1)));
    $('sched-due').value = addDaysStr(s, d - 1);
    syncScheduleDurChips(d);
  });
  $('sched-due').addEventListener('change', () => {
    const s = $('sched-date').value || todayStr();
    const due = $('sched-due').value || s;
    if (due < s) {
      $('sched-due').value = s;
      $('sched-duration').value = '1';
      syncScheduleDurChips(1);
      return;
    }
    const days = Math.max(1, Math.round((Date.parse(due + 'T00:00:00Z') - Date.parse(s + 'T00:00:00Z')) / 86400000) + 1);
    $('sched-duration').value = String(days);
    syncScheduleDurChips(days);
  });
  $('sched-dur-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-dur]');
    if (!chip) return;
    const days = Math.max(1, Number(chip.getAttribute('data-dur')) || 1);
    const s = $('sched-date').value || todayStr();
    $('sched-duration').value = String(days);
    $('sched-due').value = addDaysStr(s, days - 1);
    syncScheduleDurChips(days);
  });

  $('tab-mine').addEventListener('click', () => {
    state.scope = 'mine';
    $('tab-mine').classList.add('is-active');
    $('tab-all').classList.remove('is-active');
    $('tab-mine').setAttribute('aria-selected', 'true');
    $('tab-all').setAttribute('aria-selected', 'false');
    renderList();
  });
  $('tab-all').addEventListener('click', () => {
    state.scope = 'all';
    $('tab-all').classList.add('is-active');
    $('tab-mine').classList.remove('is-active');
    $('tab-all').setAttribute('aria-selected', 'true');
    $('tab-mine').setAttribute('aria-selected', 'false');
    renderList();
  });

  $('complete-form').addEventListener('submit', submitComplete);
  $('hold-form').addEventListener('submit', submitHold);
  $('photo-camera').addEventListener('click', () => $('photo-input').click());
  $('photo-pick').addEventListener('click', () => $('photo-files').click());
  $('photo-input').addEventListener('change', (e) => { addPhotoFiles(e.target.files); e.target.value = ''; });
  $('photo-files').addEventListener('change', (e) => { addPhotoFiles(e.target.files); e.target.value = ''; });
  $('photo-list').addEventListener('click', (e) => {
    const remove = e.target.closest('[data-remove-photo]');
    if (!remove) return;
    state.photos.splice(Number(remove.getAttribute('data-remove-photo')), 1);
    renderPhotos();
  });
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog || e.target.hasAttribute('data-close')) dialog.close();
    });
  }

  window.addEventListener('focus', () => {
    if (!state.token || state.busy || state.openTaskId) return;
    refresh().catch(() => {});
  });

  state.token = readToken();
  if (!state.token) { show('login-view'); return; }
  show('list-view');
  refresh().catch((e) => {
    toast(e.message, 3600);
    clearToken();
    show('login-view');
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
