/* Account card: clicking the header avatar opens a profile card with profile,
   security, admin and sign-out shortcuts. Read-only presentation over the
   existing settings panels; no new backend. */
'use strict';
(function () {
  const D = window.QSDash;
  const $ = (id) => document.getElementById(id);
  const wrap = $('profileWrap');
  const chip = $('btnUserChip');
  const card = $('profileCard');
  if (!D || !wrap || !chip || !card) return;

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const initialOf = (u) => String((u && u.name) || 'U').trim().charAt(0).toUpperCase() || 'U';
  let likesState = 'idle';

  function avatarMarkup(u) {
    if (u && (u.hasPhoto || u.photoUrl)) {
      const url = u.photoUrl
        ? u.photoUrl
        : '/api/avatar/' + encodeURIComponent(u.id) + (u.photoAt ? '?v=' + encodeURIComponent(u.photoAt) : '');
      return '<img src="' + esc(url) + '" alt="" onerror="this.remove()"><span>' + esc(initialOf(u)) + '</span>';
    }
    return '<span>' + esc(initialOf(u)) + '</span>';
  }

  function roleParts(u) {
    const parts = [];
    const dept = String(u.department || '').trim();
    const custom = String(u.roleCustom || '').trim();
    const isAdmin = !!(u.isAdmin || String(u.role || '').toLowerCase() === 'admin');
    const roleLabel = u.roleLabel || u.role || '';
    if (dept) parts.push({ text: dept, admin: /^(super\s*admin|admin)$/i.test(dept) });
    if (isAdmin) parts.push({ text: 'Admin' });
    else if (custom) parts.push({ text: custom });
    else if (roleLabel) parts.push({ text: roleLabel });
    if (!parts.length) parts.push({ text: 'Member' });
    return parts;
  }

  function paint() {
    const u = (D.user && D.user()) || {};
    $('pcAvatar').innerHTML = avatarMarkup(u);
    $('pcName').textContent = u.name || 'User';
    $('pcRole').innerHTML = roleParts(u)
      .map((p) => '<span class="' + (p.admin ? 'pc-role-admin' : '') + '">' + esc(p.text) + '</span>')
      .join('<span class="pc-dot" aria-hidden="true">·</span>');
    $('pcEmail').textContent = u.email || '';
    const teamBtn = $('settingsBtnTeam');
    const activityBtn = $('settingsBtnActivity');
    $('pcTeam').hidden = !(teamBtn && !teamBtn.hidden);
    $('pcActivity').hidden = !(activityBtn && !activityBtn.hidden);
  }

  function loadLikes() {
    if (likesState !== 'idle') return;
    const api = window.PlatformAPI;
    if (!api || typeof api.listTeam !== 'function') return;
    likesState = 'loading';
    api.listTeam().then((res) => {
      const me = D.user() || {};
      const members = (res && res.members) || [];
      const row = members.filter((m) => m.id === me.id)[0];
      const n = row ? Number(row.likes) || 0 : 0;
      $('pcLikesText').textContent = n + (n === 1 ? ' like till date' : ' likes till date');
      $('pcLikes').hidden = false;
      likesState = 'done';
    }).catch(() => { likesState = 'idle'; });
  }

  function open() {
    paint();
    loadLikes();
    card.hidden = false;
    chip.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => card.classList.add('on'));
  }
  function close(restoreFocus) {
    if (card.hidden) return;
    card.classList.remove('on');
    card.hidden = true;
    chip.setAttribute('aria-expanded', 'false');
    if (restoreFocus) chip.focus();
  }

  chip.addEventListener('click', (e) => {
    e.stopPropagation();
    if (card.hidden) open();
    else close();
  });

  card.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pc]');
    if (!btn) return;
    const action = btn.getAttribute('data-pc');
    close();
    if (action === 'logout') { const out = $('btnLogout'); if (out) out.click(); return; }
    if (action === 'settings') { D.show('settings'); return; }
    if (action === 'team') { D.showSettings('team'); return; }
    if (action === 'activity') { D.showSettings('activity'); return; }
    if (action === 'profile') { D.showSettings('profile'); return; }
    if (action === 'edit') {
      D.showSettings('profile');
      setTimeout(() => { const f = $('profileName'); if (f) f.focus(); }, 90);
      return;
    }
    if (action === 'password') {
      D.showSettings('security');
      setTimeout(() => { const f = $('currPassword'); if (f) f.focus(); }, 90);
    }
  });

  document.addEventListener('click', (e) => {
    if (!card.hidden && !wrap.contains(e.target)) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !card.hidden) close(true);
  });
  card.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...card.querySelectorAll('[data-pc]:not([hidden])')];
    if (!items.length) return;
    const at = items.indexOf(document.activeElement);
    const next = e.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
    e.preventDefault();
    items[next].focus();
  });

  /* Repaint whenever the signed-in identity or admin visibility changes. */
  document.addEventListener('qs:session', () => { if (!card.hidden) paint(); likesState = 'idle'; });
})();
