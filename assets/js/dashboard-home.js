/* Workspace overview — real, permission-scoped API data only. */
'use strict';
(function () {
  const D = window.QSDash, api = window.PlatformAPI, $ = (id) => document.getElementById(id);
  if (!D || !api) return;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const CLOSED = ['accepted', 'rejected', 'expired', 'archived'];
  const STAGES = [['draft', 'Draft', '#94A3B8'], ['internal_review', 'In review', '#60A5FA'], ['ready', 'Ready', '#F59E0B'], ['sent', 'Sent', '#8B5CF6'], ['viewed', 'Viewed', '#14B8A6'], ['negotiation', 'Negotiation', '#EC4899'], ['accepted', 'Accepted', '#22C55E']];
  const EXTRA = [['rejected', 'Rejected', '#EF4444'], ['expired', 'Expired', '#A8A29E'], ['archived', 'Archived', '#CBD5E1']];
  const LABEL = {}; STAGES.concat(EXTRA).forEach((s) => { LABEL[s[0]] = s[1]; });
  /* Built-in role words as this UI shows them — the stored role never changes,
     only the vocabulary. Prefer the member's department (`Civil Engineer`,
     `Sales`, `Super Admin`, etc.) under their name; never show "Editor". */
  const CHIP_ROLE = { Editor: 'Sales', Sales: 'Sales', Production: 'Production', 'Site Engineer': 'Site Engineer', Viewer: 'Engineer' };
  const EVT = { link_opened: 'Opened the quotation', pdf_download_requested: 'Requested a PDF', survey_requested: 'Requested a survey', interest_recorded: 'Showed interest', version_published: 'Version published', published: 'Version published', share_clicked: 'Share started', link_revoked: 'Link revoked', section_view: 'Viewed a section' };
  const ICON = { home: 'M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M9 22V12h6v10', proposals: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M8 13h8 M8 17h8', amc: 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z', sales: 'M3 17l6-6 4 4 8-8 M17 7h4v4 M3 21h18', gallery: 'M3 3h18v18H3z M8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3 M21 15l-5-5L5 21', finance: 'M6 3h12 M6 8h12 M6 13l8.5 8 M6 13h3c6.67 0 6.67-10 0-10', 'exec-reports': 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M8 17v-3 M12 17v-6 M16 17v-4', publish: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7 M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7', send: 'M22 2L11 13 M22 2l-7 20-4-9-9-4z', activity: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9 M13.7 21a2 2 0 0 1-3.4 0', 'activity-log': 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M9 15h6 M9 11h6', sessions: 'M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2z M12 6v6l4 2', tasks: 'M9 11l3 3L22 4 M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11', reports: 'M18 20V10 M12 20V4 M6 20v-6', settings: 'M4 21v-7 M4 10V3 M12 21v-9 M12 8V3 M20 21v-5 M20 12V3 M1 14h6 M9 8h6 M17 16h6', users: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2 M9 7a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M23 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75' };
  const svg = (d) => '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + d + '"/></svg>';
  document.querySelectorAll('.nav-item[data-panel] .ico').forEach((el) => { const k = el.parentElement.getAttribute('data-panel'); if (ICON[k]) el.innerHTML = svg(ICON[k]); });
  document.querySelectorAll('.nav-item[data-settings-nav] .ico').forEach((el) => { const s = el.parentElement.getAttribute('data-settings-nav'); const k = s === 'activity' ? 'activity-log' : s === 'team' ? 'users' : s; if (ICON[k]) el.innerHTML = svg(ICON[k]); });
  const bellSvg = svg(ICON.activity);
  const inr = (n) => n >= 1e7 ? '₹' + (n / 1e7).toFixed(2) + ' Cr' : n >= 1e5 ? '₹' + (n / 1e5).toFixed(1) + ' L' : '₹' + Math.round(n).toLocaleString('en-IN');
  function ago(iso) { const t = Date.parse(iso); if (!t) return ''; const m = Math.max(0, Math.round((Date.now() - t) / 6e4)); if (m < 1) return 'just now'; if (m < 60) return m + ' min ago'; if (m < 1440) return Math.round(m / 60) + ' hr ago'; return Math.round(m / 1440) + ' day' + (m >= 2880 ? 's' : '') + ' ago'; }
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  function dueLabel(iso) { if (!iso) return '—'; const d = new Date(iso), now = new Date(), tm = new Date(now.getTime() + 864e5); const day = sameDay(d, now) ? 'Today' : sameDay(d, tm) ? 'Tomorrow' : d.toLocaleDateString(undefined, { day: '2-digit', month: 'short' }); return day + ', ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); }
  // No per-quotation downloads or persistent financial cache on Home.
  // Reported quoted total is not opportunity pipeline value or collected revenue.
  let X = { tasks: [], activity: [], notes: [], unread: 0, report: null, crmLeads: [] };
  let failures = new Set(), pending = null, again = false, homeGeneration = 0;
  const homeIdentity = () => D.user()?.id;
  const resetHomeData = () => { X = { tasks: [], activity: [], notes: [], unread: 0, report: null, crmLeads: [] }; failures.clear(); };
  function load() {
    again = true;
    if (pending) return pending;
    $('homeBody')?.setAttribute('aria-busy','true');
    pending = (async () => {
      while (again) {
        again = false;
        const generation=homeGeneration, uid=homeIdentity();
        const keys = ['tasks', 'activity', 'notes', 'report', 'crm'];
        const results = await Promise.allSettled([
          api.listTasks(),
          api.listActivity(),
          api.listNotifications(),
          api.reportSummary(),
          ((!D.hasGate || D.hasGate('panel:sales')) && api.crmBootstrap) ? api.crmBootstrap().catch(() => ({ leads: [] })) : Promise.resolve({ leads: [] })
        ]);
        if(generation!==homeGeneration||uid!==homeIdentity())continue;
        results.forEach((r, i) => {
          const key = keys[i];
          if (key === 'crm') {
            X.crmLeads = (r.status === 'fulfilled' && Array.isArray(r.value?.leads)) ? r.value.leads : [];
            return;
          }
          if (r.status === 'rejected') { failures.add(key); if(key==='report')X.report=null;else if(key==='notes'){X.notes=[];X.unread=0;}else X[key]=[]; return; }
          failures.delete(key);
          if (key === 'notes') { X.notes = r.value.notifications || []; X.unread = r.value.unread || 0; }
          else if (key === 'report') X.report = r.value;
          else if (key === 'activity') X.activity = r.value.activity || r.value.events || [];
          else X[key] = r.value[key] || [];
          if (key === 'tasks' && D.syncTasks) D.syncTasks(r.value);
        });
        render();
      }
    })().finally(() => { pending = null; $('homeBody')?.setAttribute('aria-busy','false'); });
    return pending;
  }
  window.QSDashHome = { refresh: load, paint: render };
  const go = (attr, v) => 'data-' + attr + '="' + esc(v) + '"';
  function card(title, link, linkAct, body, cls) { return '<section class="card hc ' + (cls || '') + '"><div class="card-head"><h2>' + title + '</h2>' + (link ? '<button type="button" class="vall" ' + linkAct + '>' + link + ' →</button>' : '') + '</div>' + body + '</section>'; }
  const empty = (m) => '<div class="hempty"><span class="empty-icon" aria-hidden="true">◇</span>' + m + '</div>';
  const SOLAR_ICON = {
    fleet: 'M12 3v2m6.36.64-1.41 1.41M21 12h-2M5.05 7.05 3.64 5.64M5 12H3m4.5 4h9l1.5 5H6l1.5-5zM8.5 16l-.8 5m7.8-5 .8 5M6.8 18.5h10.4M12 7a4 4 0 0 1 4 4H8a4 4 0 0 1 4-4z',
    inverter: 'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5zm4 4h8m-5 4 2-2-1 4 3-2',
    growth: 'M3 17l6-6 4 4 7-7M14 8h6v6M3 21h18',
    megaphone: 'M3 11l14-5v12L3 13v-2zm14-2a3 3 0 0 1 0 6M6 13.5V19a1.5 1.5 0 0 0 3 0v-4.5',
    battery: 'M6 7h11a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zm15 3v4M10 10l-1.5 2h3L10 14',
    radar: 'M12 12m-2 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14',
    sparkles: 'M12 3l1.8 4.2L18 9l-4.2 1.8L12 15l-1.8-4.2L6 9l4.2-1.8L12 3zm7 11 .9 2.1L22 17l-2.1.9L19 20l-.9-2.1L16 17l2.1-.9L19 14z'
  };
  function render() {
    const root = $('homeBody'); if (!root) return;
    const u = D.user() || {}, P = D.proposals(), now = new Date(), cust = (p) => p.customer || p.customerName || p.title || 'Untitled';
    const active = P.filter((p) => !CLOSED.includes(p.status || 'draft'));
    const open = X.tasks.filter((t) => t.status === 'open');
    const overdue = open.filter((t) => t.overdue), dueToday = open.filter((t) => t.dueAt && sameDay(new Date(t.dueAt), now));
    const waiting = P.filter((p) => ['sent', 'viewed', 'negotiation'].includes(p.status)), unread = X.unread;
    const amcSum = (D.amcSummary && D.amcSummary()) || null;
    const amcList = (D.amcContracts && D.amcContracts()) || [];
    const amcTotalSites = Number((amcSum && (amcSum.totalSites ?? amcSum.total)) || amcList.length || 0);
    const amcActiveSites = Number((amcSum && (amcSum.activeAmc ?? amcSum.active)) || amcList.filter((s) => s.amcStatus === 'Active' || s.status === 'active').length || 0);
    const amcNeedsVerify = Number((amcSum && amcSum.needsVerification) || amcList.filter((s) => s.amcStatus === 'Needs verification').length || 0);
    const amcOverdueVisits = Number((amcSum && amcSum.overdueVisits) || 0);
    const amcOpenTasksCount = amcSum && amcSum.openTasks != null
      ? Number(amcSum.openTasks)
      : (Number((amcSum && amcSum.tasksScheduled) || 0) + Number((amcSum && amcSum.tasksInProgress) || 0) + Number((amcSum && amcSum.tasksHold) || 0));
    const amcOpenVisits = Math.max(amcOpenTasksCount, Number((amcSum && amcSum.serviceDueThisMonth) || 0));
    const amcFleetKw = amcList.reduce((sum, s) => {
      const n = parseFloat(String(s.capacityKw || s.capacity || '').replace(/[^\d.]/g, ''));
      return sum + (Number.isFinite(n) ? n : 0);
    }, 0);
    let modCount = 24, invCount = 18;
    try {
      const cat = window.EquipmentStore && typeof window.EquipmentStore.cat === 'function' ? window.EquipmentStore.cat() : null;
      if (cat) {
        if (Array.isArray(cat.modules) && cat.modules.length) modCount = cat.modules.length;
        if (Array.isArray(cat.inverters) && cat.inverters.length) invCount = cat.inverters.length;
      }
    } catch (_) {}
    const projCount = Array.isArray(window.PROJECTS) && window.PROJECTS.length ? window.PROJECTS.length : 10;

    const crmLeads = Array.isArray(X.crmLeads) ? X.crmLeads : [];
    const openCrmLeads = crmLeads.filter((l) => l && l.stage !== 'Won' && l.stage !== 'Lost');
    const hotCrmLeads = openCrmLeads.filter((l) => l.priority === 'Hot');
    const overdueCrmLeads = openCrmLeads.filter((l) => l.nextFollowupAt && Date.parse(l.nextFollowupAt) < now.getTime());
    const dueTodayCrmLeads = openCrmLeads.filter((l) => l.nextFollowupAt && sameDay(new Date(l.nextFollowupAt), now));

    if ($('quotationsNavBadge')) {
      $('quotationsNavBadge').textContent = active.length > 99 ? '99+' : String(active.length);
      $('quotationsNavBadge').hidden = !active.length;
    }
    if ($('salesNavBadge')) {
      const crmBadgeNum = openCrmLeads.length;
      $('salesNavBadge').textContent = crmBadgeNum > 99 ? '99+' : String(crmBadgeNum);
      $('salesNavBadge').hidden = !crmBadgeNum;
    }
    if ($('bellCount')) { $('bellCount').textContent = failures.has('notes') ? '!' : unread > 9 ? '9+' : unread; $('bellCount').hidden = !failures.has('notes') && !unread; }
    if ($('chipName')) {
      const dept = String(u.department || '').trim();
      const custom = String(u.roleCustom || '').trim();
      const isAdmin = !!(u.isAdmin || String(u.role || '').toLowerCase() === 'admin');
      $('chipName').textContent = u.name || 'User';
      $('chipRole').textContent = isAdmin
        ? (dept ? (/^(super\s*admin|admin)$/i.test(dept) ? dept : 'Admin · ' + dept) : (custom || 'Admin'))
        : (dept || custom || CHIP_ROLE[u.roleLabel] || u.roleLabel || u.role || '');
      if (u.elevated) { const d = document.createElement('span'); d.className = 'admin-dot'; d.title = 'Admin mode'; d.setAttribute('aria-label', 'Admin mode'); $('chipRole').appendChild(d); }
      const initChar = (u.name || 'U').trim().charAt(0).toUpperCase();
      if ($('userAv') && !u.hasPhoto && !$('userAv').querySelector('img')) $('userAv').textContent = initChar;
      if ($('menuUserAv') && !u.hasPhoto && !$('menuUserAv').querySelector('img')) $('menuUserAv').textContent = initChar;
      if ($('menuUserEmail')) $('menuUserEmail').textContent = u.email || '';
    }
    if ($('homeDate')) $('homeDate').textContent = now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
    if ($('homeSub')) $('homeSub').textContent = 'Quotations, enquiries, plant maintenance and daily follow-ups.';

    const kpi = (ic, c, label, val, hint, act) => '<button type="button" class="kpi2 ' + c + '" ' + act + '><span class="kic">' + svg(ic) + '</span><span><i>' + label + '</i><b>' + val + '</b><em>' + hint + '</em></span></button>';
    const reportValue = X.report && X.report.value;
    const eng = (X.report && X.report.engagement) || {};
    const quoted = reportValue && reportValue.quotedSum;
    const priced = (reportValue && reportValue.proposalsWithValue) || 0;
    const acceptedCount = P.filter((p) => p.status === 'accepted').length;
    const totalQuotes = P.length || (X.report && X.report.proposals && X.report.proposals.total) || priced || 0;
    const quoteHint = failures.has('report')
      ? 'Unable to load'
      : X.report?.pricingRestricted
        ? (active.length + ' active · ' + acceptedCount + ' accepted')
        : (priced && Number.isFinite(Number(quoted))
          ? (active.length + ' active · ' + inr(Number(quoted)) + ' quoted')
          : (active.length + ' active · ' + acceptedCount + ' accepted'));
    const signalTotal = openCrmLeads.length + Number(eng.linkOpens || 0) + Number(eng.pdfDownloadRequests || 0) + Number(eng.surveyRequests || 0) + waiting.length;
    const totalOverdueFollowups = overdue.length + overdueCrmLeads.length;
    const alertTotal = failures.has('tasks') ? '—' : (dueToday.length + dueTodayCrmLeads.length + totalOverdueFollowups + amcOverdueVisits);

    const kpis =
      kpi(SOLAR_ICON.fleet, 'c-emerald', 'Solar fleet & AMC sites', amcTotalSites > 0 ? amcTotalSites : active.length, amcTotalSites > 0 ? (amcActiveSites + ' active AMC' + (amcNeedsVerify > 0 ? ' · ' + amcNeedsVerify + ' verify' : '') + (amcFleetKw > 0 ? ' · ' + Math.round(amcFleetKw) + ' kWp' : '')) : (P.length + ' solar projects in workspace'), go('go', 'amc')) +
      kpi(ICON.proposals, 'c-violet', 'Total quotations', failures.has('report') && !P.length ? '—' : totalQuotes, quoteHint, go('go', 'proposals')) +
      kpi(SOLAR_ICON.megaphone, 'c-blue', 'Sales & customer reach', failures.has('report') ? (openCrmLeads.length + waiting.length) : signalTotal, openCrmLeads.length ? (openCrmLeads.length + ' open enquiries · ' + hotCrmLeads.length + ' hot · ' + (eng.surveyRequests || 0) + ' surveys') : ((eng.surveyRequests || 0) + ' surveys · ' + (eng.linkOpens || 0) + ' portal opens · ' + waiting.length + ' sent'), go('go', 'sales')) +
      kpi(SOLAR_ICON.radar, 'c-amber', 'Live alerts & queue', alertTotal, failures.has('tasks') ? 'Unable to load' : (totalOverdueFollowups + ' overdue follow-ups · ' + amcOverdueVisits + ' overdue site visits'), go('tasks', 'today'));

    const hubTile = (tone, tag, title, desc, pill, ic, act) =>
      '<button type="button" class="cmd-tile is-' + tone + '" ' + act + '>' +
        '<div class="cmd-tile-top">' +
          '<span class="cmd-tile-ico is-' + tone + '" aria-hidden="true">' + svg(ic) + '</span>' +
          '<span class="cmd-tile-pill is-' + tone + '">' + esc(pill) + '</span>' +
        '</div>' +
        '<div class="cmd-tile-body">' +
          '<span class="cmd-tile-tag">' + esc(tag) + '</span>' +
          '<strong>' + esc(title) + '</strong>' +
          '<small>' + esc(desc) + '</small>' +
        '</div>' +
      '</button>';

    const launchpad =
      '<div class="cmd-section-head"><span>QUICK ACCESS</span><button type="button" class="vall" ' + go('go', 'gallery') + '>Project Gallery &amp; Reviews →</button></div>' +
      '<div class="cmd-launchpad">' +
        hubTile('emerald', 'O&M · Fleet', 'Solar Sites & AMC Fleet', 'Site master, cleaning & field visits', amcTotalSites ? (amcActiveSites + '/' + amcTotalSites + ' Active') : 'Site Master', SOLAR_ICON.fleet, go('go', 'amc')) +
        hubTile('blue', 'CRM · Pipeline', 'Sales, Enquiries & Channels', 'Enquiries, surveys & deal tracking', openCrmLeads.length ? (openCrmLeads.length + ' Open Enquiries') : (waiting.length ? (waiting.length + ' In Review') : 'Live CRM'), SOLAR_ICON.growth, go('go', 'sales')) +
        hubTile('amber', 'Equipment', 'Inverters, PV & BESS Tech', 'Modules, inverters & battery storage', modCount + ' PV · ' + invCount + ' Inv', SOLAR_ICON.inverter, 'data-href="quotation.html"') +
        hubTile('violet', 'Quotations', 'Proposal & Pricing Studio', 'System sizing, subsidy & PDF export', active.length + ' Active', ICON.proposals, go('go', 'proposals')) +
        hubTile('teal', 'Reports', 'KTM Branded Reports', 'Executive summaries & Google Drive archive', 'Google Drive', ICON['exec-reports'], go('go', 'exec-reports')) +
        hubTile('rose', 'Assistant', 'Studio AI & Live Alerts', 'Pricing assistant & customer portal alerts', unread ? (unread + ' Unread') : 'AI Ready', SOLAR_ICON.sparkles, 'data-ai-open="1"') +
      '</div>';

    const prow = (n, t, s, act, c) => '<button type="button" class="prow" ' + act + '><b class="pn ' + c + '">' + n + '</b><span><strong>' + t + '</strong><i>' + s + '</i></span><u>›</u></button>';
    const prio =
      prow(failures.has('tasks') ? '—' : totalOverdueFollowups, 'Overdue tasks & follow-ups', overdueCrmLeads.length ? (overdueCrmLeads.length + ' enquiries · ' + overdue.length + ' tasks past due') : 'Tasks, calls & reminders past due', overdueCrmLeads.length && !overdue.length ? go('go', 'sales') : go('tasks', 'overdue'), 'r') +
      prow(amcOverdueVisits || amcOpenVisits, amcOverdueVisits > 0 ? 'Overdue AMC visits' : 'Scheduled AMC visits', amcOverdueVisits > 0 ? 'Site visits needing dispatch' : 'Upcoming cleaning & service checks', amcOverdueVisits > 0 ? 'data-amc-overdue="1"' : go('go', 'amc'), amcOverdueVisits > 0 ? 'r' : 'a') +
      prow(waiting.length, 'Proposals with customers', 'Sent, viewed or in negotiation', go('status', 'waiting'), 'v') +
      prow(failures.has('notes') ? '—' : unread, 'Unread notifications', failures.has('notes') ? 'Unable to load' : 'Portal opens, feedback & alerts', go('go', 'activity'), 'b');

    const evtBadge = { link_opened: ['OPENED', 'is-blue'], pdf_download_requested: ['PDF', 'is-violet'], survey_requested: ['SURVEY', 'is-emerald'], interest_recorded: ['INTEREST', 'is-amber'], section_view: ['VIEWED', 'is-teal'] };
    const acts = D.orderedActivity(X.activity).filter((e) => ['link_opened', 'pdf_download_requested', 'survey_requested', 'interest_recorded', 'section_view'].includes(e.type)).slice().sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 4);
    const signalStrip =
      '<div class="cmd-signal-pills">' +
        '<button type="button" class="cmd-sig-pill is-blue" ' + go('go', 'activity') + '><b>' + (eng.linkOpens || 0) + '</b><span>Link opens</span></button>' +
        '<button type="button" class="cmd-sig-pill is-violet" ' + go('go', 'reports') + '><b>' + (eng.pdfDownloadRequests || 0) + '</b><span>PDF downloads</span></button>' +
        '<button type="button" class="cmd-sig-pill is-emerald" ' + go('go', 'feedback') + '><b>' + (eng.surveyRequests || 0) + '</b><span>Survey & feedback</span></button>' +
      '</div>';
    const actHtml = signalStrip + (acts.length ? acts.map((e) => {
      const b = evtBadge[e.type] || ['SIGNAL', 'is-blue'];
      return '<button type="button" class="arow" ' + (e.proposalId ? go('open', e.proposalId) : go('go', 'activity')) + '><span class="av sm">' + esc((e.proposalTitle || '?').trim().charAt(0).toUpperCase()) + '</span><span><strong>' + esc(String(e.proposalTitle || 'Quotation').replace(/\s[—-]\s[\d.]+ kWp$/, '')) + '</strong><i>' + EVT[e.type] + '</i></span><span class="cmd-evt-tag ' + b[1] + '">' + b[0] + ' · ' + esc(ago(e.createdAt)) + '</span></button>';
    }).join('') : empty('No customer portal signals yet — share a quotation link to track live opens & survey requests.'));

    const amcPct = amcTotalSites > 0 ? Math.min(100, Math.round((amcActiveSites / amcTotalSites) * 100)) : 100;
    const techMatrix =
      '<div class="cmd-tech-col">' +
        '<div class="cmd-subhead"><span>SOLAR TECH & FLEET HEALTH</span><button type="button" class="vall" data-href="quotation.html">Open Studio →</button></div>' +
        '<div class="cmd-tech-grid">' +
          '<button type="button" class="cmd-tech-item is-emerald" data-href="quotation.html">' +
            '<span class="cmd-tech-ico is-emerald">' + svg(SOLAR_ICON.fleet) + '</span>' +
            '<div><strong>TOPCon & Bifacial PV</strong><small>' + modCount + ' catalog models · Waaree, Adani, Premier, Vikram</small></div>' +
          '</button>' +
          '<button type="button" class="cmd-tech-item is-amber" data-href="quotation.html">' +
            '<span class="cmd-tech-ico is-amber">' + svg(SOLAR_ICON.inverter) + '</span>' +
            '<div><strong>String & Hybrid Inverters</strong><small>' + invCount + ' grid/hybrid units · Sungrow, Growatt, Fronius, Huawei</small></div>' +
          '</button>' +
          '<button type="button" class="cmd-tech-item is-blue" data-href="quotation.html">' +
            '<span class="cmd-tech-ico is-blue">' + svg(SOLAR_ICON.battery) + '</span>' +
            '<div><strong>LFP BESS & Elevated Roofs</strong><small>Lithium storage, zero-export DG sync & leak-proof carports</small></div>' +
          '</button>' +
          '<button type="button" class="cmd-tech-item is-violet" ' + go('go', 'amc') + '>' +
            '<span class="cmd-tech-ico is-violet">' + svg(ICON.amc) + '</span>' +
            '<div class="cmd-fleet-meter"><strong>Plant O&M Coverage · ' + (amcTotalSites ? amcPct + '%' : 'Ready') + '</strong><small>' + (amcTotalSites ? (amcActiveSites + ' of ' + amcTotalSites + ' sites under active AMC · ' + amcOpenVisits + ' scheduled visits') : 'Site master, cleaning logs & engineer dispatch') + '</small><span class="cmd-bar"><i style="width:' + amcPct + '%"></i></span></div>' +
          '</button>' +
        '</div>' +
      '</div>';

    const rq = P.slice().sort((a,b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 4);
    const dealsCol =
      '<div class="cmd-deals-col">' +
        '<div class="cmd-subhead"><span>RECENT ACTIVE PROJECTS</span><button type="button" class="vall" ' + go('status', '') + '>All quotations →</button></div>' +
        (rq.length ? '<div class="cmd-deal-list">' + rq.map((p) =>
          '<div class="cmd-deal-row">' +
            '<span class="client-icon" aria-hidden="true">' + esc(cust(p).slice(0,2).toUpperCase()) + '</span>' +
            '<div class="cmd-deal-meta">' +
              '<button type="button" class="record-link" ' + go('open', p.id) + '>' + esc(cust(p)) + '</button>' +
              '<small>' + esc(p.ref || 'Draft ref') + (p.capacity ? ' · ' + esc(p.capacity) + ' kWp' : '') + '</small>' +
            '</div>' +
            '<span class="badge ' + esc(p.status || 'draft') + '">' + esc(LABEL[p.status || 'draft'] || p.status) + '</span>' +
          '</div>'
        ).join('') + '</div>' : empty('No solar proposals yet — create one to start sizing.')) +
      '</div>';

    const byId = (id) => P.find((p) => p.id === id);
    const crmQueueItems = openCrmLeads
      .filter((l) => l.nextFollowupAt)
      .map((l) => ({
        kind: 'crm',
        id: l.id,
        title: (l.nextAction || ('Follow up with ' + (l.name || 'Solar Enquiry'))),
        dueAt: l.nextFollowupAt,
        overdue: Date.parse(l.nextFollowupAt) < now.getTime(),
        lead: l
      }));
    /* "My tasks today": tasks assigned to me, my enquiry follow-ups and my
       (AMC) visits — overdue and due-today first. */
    const mineOpen = open.filter((t) => !t.assigneeId || t.assigneeId === u.id);
    const taskQueueItems = mineOpen.map((t) => ({
      kind: 'task',
      id: t.id,
      title: t.title,
      dueAt: t.dueAt,
      overdue: !!t.overdue,
      proposalId: t.proposalId,
      priority: t.priority || 'normal',
      stage: t.stage || 'todo',
      canWork: t.can ? !!t.can.work : !!(D.canEdit && D.canEdit()),
      from: t.assignedById && t.assignedById !== u.id ? (t.assignedByName || '') : ''
    }));
    const amcMine = ((D.amcTasks && D.amcTasks()) || [])
      .filter((a) => a && a.status !== 'Done' && a.assignedTo === u.id)
      .map((a) => {
        const due = String(a.dueDate || a.scheduledDate || '').slice(0, 10);
        return { kind: 'amc', id: a.id, title: '(AMC) ' + (a.type || 'Visit') + ' · ' + (a.siteName || a.customerName || 'AMC site'), dueAt: due ? due + 'T23:59:59' : null, overdue: !!(due && due < now.toISOString().slice(0, 10)), amc: a };
      });
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
    const rank = (t) => (t.overdue ? 0 : (Date.parse(t.dueAt) <= todayEnd ? 1 : 2));
    const fu = taskQueueItems.concat(crmQueueItems, amcMine)
      .sort((a,b) => rank(a) - rank(b) || (Date.parse(a.dueAt) || Infinity) - (Date.parse(b.dueAt) || Infinity))
      .slice(0, 6);
    const fuHtml = fu.length
      ? '<div class="cmd-task-grid">' + fu.map((t) => {
          if (t.kind === 'crm') {
            const l = t.lead;
            return (
              '<div class="cmd-task-card' + (t.overdue ? ' is-overdue' : '') + '">' +
                '<div class="cmd-task-main">' +
                  '<button type="button" class="record-link cmd-task-title" data-crm-lead-open="' + esc(l.id) + '">' + esc(t.title) + '</button>' +
                  '<div class="cmd-task-sub">' +
                    '<span class="cmd-due-pill' + (t.overdue ? ' late' : '') + '">' + esc(dueLabel(t.dueAt)) + '</span>' +
                    '<button type="button" class="cmd-cust-link" data-crm-lead-open="' + esc(l.id) + '">' + esc((l.leadCode ? l.leadCode + ' · ' : '') + l.name + (l.capacityKw ? ' · ' + l.capacityKw + ' kWp' : '')) + '</button>' +
                  '</div>' +
                '</div>' +
                '<button type="button" class="btn btn-secondary btn-sm" data-crm-lead-open="' + esc(l.id) + '">360°</button>' +
              '</div>'
            );
          }
          if (t.kind === 'amc') {
            return (
              '<div class="cmd-task-card' + (t.overdue ? ' is-overdue' : '') + '">' +
                '<div class="cmd-task-main">' +
                  '<button type="button" class="record-link cmd-task-title" data-go="tasks">' + esc(t.title) + '</button>' +
                  '<div class="cmd-task-sub">' +
                    '<span class="cmd-due-pill' + (t.overdue ? ' late' : '') + '">' + esc(dueLabel(t.dueAt)) + '</span>' +
                    '<span>' + esc(t.amc.status || 'Scheduled') + (t.amc.location ? ' · ' + esc(t.amc.location) : '') + '</span>' +
                  '</div>' +
                '</div>' +
              '</div>'
            );
          }
          const p = byId(t.proposalId);
          const prio = t.priority === 'urgent' || t.priority === 'high' ? '<span class="tchip prio-' + esc(t.priority) + '">' + (t.priority === 'urgent' ? 'Urgent' : 'High') + '</span>' : '';
          return (
            '<div class="cmd-task-card' + (t.overdue ? ' is-overdue' : '') + '">' +
              '<div class="cmd-task-main">' +
                '<button type="button" class="record-link cmd-task-title" data-task-focus="' + esc(t.id) + '">' + esc(t.title) + '</button>' +
                '<div class="cmd-task-sub">' +
                  '<span class="cmd-due-pill' + (t.overdue ? ' late' : '') + '">' + esc(dueLabel(t.dueAt)) + '</span>' +
                  prio +
                  (t.stage === 'in_progress' ? '<span class="tchip stage-in_progress">In progress</span>' : t.stage === 'on_hold' ? '<span class="tchip stage-on_hold">On hold</span>' : '') +
                  (p ? '<button type="button" class="cmd-cust-link" ' + go('open', p.id) + '>' + esc(cust(p)) + (p.ref ? ' · ' + esc(p.ref) : '') + '</button>' : (t.from ? '<span>From ' + esc(t.from) + '</span>' : '<span>General task</span>')) +
                '</div>' +
              '</div>' +
              (t.canWork ? '<button type="button" class="btn btn-secondary btn-sm" data-done="' + esc(t.id) + '">Complete</button>' : '') +
            '</div>'
          );
        }).join('') + '</div>'
      : empty('All clear — nothing waiting on you today.');

    const problem = key => '<div class="home-error" role="status">Unable to load ' + esc(key) + '. <button type="button" class="vall" data-retry>Retry</button></div>';
    const errorNote = failures.size ? '<div class="home-error" role="status">Some data is unavailable. <button type="button" class="vall" data-retry>Retry</button></div>' : '';
    const html = errorNote +
      '<div class="kpis">' + kpis + '</div>' +
      launchpad +
      '<div class="hgrid">' +
        card('Smart alerts & priority radar', 'Tasks', go('tasks', 'all'), prio, '') +
        card('Customer & marketing signals', 'Activity', go('go', 'activity'), failures.has('activity') ? problem('customer activity') : actHtml, '') +
        card('Engineering tech stack & active projects', 'Sales & CRM', go('go', 'sales'), '<div class="cmd-split-body">' + techMatrix + dealsCol + '</div>', 'w2') +
        card('My tasks today', 'Open Tasks', go('tasks', 'all'), failures.has('tasks') ? problem('tasks') : fuHtml, 'w2') +
      '</div>';
    document.dispatchEvent(new CustomEvent('qs:workspace-updated'));
    if (root.__h === html) return; root.__h = html; root.innerHTML = html;
    if (D.animateCards) D.animateCards(root);
  }
  document.addEventListener('click', async (e) => {
    const path=e.composedPath();
    if(!path.some(el=>el.classList?.contains('gsearch')))closeSearch();
    if(!path.some(el=>el.classList?.contains('bellwrap'))||e.target.closest('[data-workspace-access],#bellDrop [data-open]'))closeBell();
    if (e.target.closest('[data-retry]')) { await load(); return; }
    const record = e.target.closest('#homeBody [data-task-focus]'); if (record) { D.showTasks('all', record.dataset.taskFocus); return; }
    const task = e.target.closest('#homeBody [data-tasks]'); if (task) { D.showTasks(task.dataset.tasks); return; }
    const done = e.target.closest('#homeBody [data-done]');
    if (done) { e.stopPropagation(); done.disabled = true; try { await api.updateTask(done.getAttribute('data-done'), { status: 'done' }); D.toast('Task completed', 'ok'); await D.refresh(); } catch (err) { D.toast(err.message || 'Could not complete task', 'err'); done.disabled = false; } return; }
    const t = e.target.closest('#homeBody [data-open],#bellDrop [data-open]'); if (t) { D.open(t.getAttribute('data-open')); return; }
    const s = e.target.closest('#homeBody [data-status]'); if (s) { D.filterStatus(s.getAttribute('data-status')); return; }
    const ao = e.target.closest('#homeBody [data-amc-overdue]'); if (ao) { if (D.showAmcOverdue) D.showAmcOverdue(); else D.show('amc'); return; }
    const av = e.target.closest('#homeBody [data-amc-verify]'); if (av) { if (D.showAmcVerify) D.showAmcVerify(av.getAttribute('data-amc-verify')); else D.show('amc'); return; }
    const crmOpen = e.target.closest('#homeBody [data-crm-lead-open]');
    if (crmOpen) {
      const lid = crmOpen.getAttribute('data-crm-lead-open');
      if (D.openCrmLead360) D.openCrmLead360(lid);
      else D.show('sales');
      return;
    }
    const g = e.target.closest('#homeBody [data-go],#bellDrop [data-go]'); if (g) { closeBell(); D.show(g.getAttribute('data-go')); return; }
    const hr = e.target.closest('#homeBody [data-href]'); if (hr) { const dest = hr.getAttribute('data-href'); if (dest === 'quotation.html' && typeof D.openStudio === 'function') D.openStudio(); else location.href = dest; return; }
    const ai = e.target.closest('#homeBody [data-ai-open]'); if (ai) { if ($('assistantPanel')?.hidden) $('assistantLauncher')?.click(); $('assistantPrompt')?.focus(); return; }
  });
  $('btnNewFollowup').addEventListener('click', () => { if (typeof D.openCrmNewEnquiry === 'function') D.openCrmNewEnquiry(); else D.show('sales'); });
  const gs = $('gSearch'), searchBox = $('gResults');
  let results = [], activeResult = -1;
  const pages = [['home','Overview'],['proposals','Quotations'],['amc','AMC & Maintenance'],['sales','Sales & CRM'],['tasks','Tasks'],['activity','Customer activity'],['feedback','Feedback'],['send','Sharing'],['gallery','Project gallery'],['finance','Finance & Billing'],['exec-reports','Reports'],['reports','Analytics'],['settings','Settings']];
  function settings(tab) {
    if (D.showSettings) { D.showSettings(tab); return; }
    D.show('settings');
    document.querySelector('[data-settings="' + tab + '"]')?.click();
  }
  function closeSearch() { searchBox.classList.remove('on'); gs.setAttribute('aria-expanded','false'); gs.removeAttribute('aria-activedescendant'); activeResult=-1; }
  function commands() {
    const writable = !!(D.user() && D.canEdit && D.canEdit());
    const galleryWritable = !!(D.user() && (D.canGalleryWrite ? D.canGalleryWrite() : writable));
    const amcWritable = !!(D.user() && (D.canAmcWrite ? D.canAmcWrite() : writable));
    const rows = pages.map(([id,label])=>({label,detail:'Page',keywords:id+' '+({home:'dashboard workspace',proposals:'quotes proposals customers customer',amc:'amc maintenance annual service contract solar plant visit',sales:'sales crm leads enquiries enquiry pipeline action desk pulse business workspace enquiry',tasks:'tasks reminders pending calls',activity:'notifications timeline events',feedback:'feedback comments ratings inbox',send:'send whatsapp email share customer',gallery:'photos images portfolio projects',finance:'finance billing gst invoice proforma receipt payment milestone gstr itc tax','exec-reports':'reports branded ktm logo google drive pdf executive summary crm amc finance export',reports:'reports business summary analytics',settings:'account profile preferences'}[id]||''),run:()=>D.show(id)}));
    rows.push(
      {label:'Log out',detail:'Sign out of your account',keywords:'logout log out signout sign out exit account session',run:()=>$('btnLogout').click()},
      {label:'Forgot password',detail:'Open sign-in password recovery',keywords:'forgot fogot forget reset recover password login bhool',run:()=>{location.href='index.html#forgotPassword';}},
      {label:'Change password',detail:'Settings · Security',keywords:'password security update',run:()=>{settings('security');$('currPassword').focus();}},
      {label:'Edit profile',detail:'Settings · Profile',keywords:'name account profile email',run:()=>{settings('profile');$('profileName').focus();}},
      {label:'Appearance',detail:'Light / Dark / System',keywords:'theme appearance mode light dark system glass color',run:()=>{setTimeout(()=>{const t=$('themeTrigger');if(t){t.focus();if(!$('themeMenu')?.classList.contains('open'))t.click();}else $('dashboardTheme')?.focus();},0);}},
      {label:'Ask Studio AI',detail:'Open assistant',keywords:'ai assistant artificial intelligence chatbot chat bot help pricing price cost 3kw',run:()=>{if($('assistantPanel').hidden)$('assistantLauncher').click();$('assistantPrompt').focus();}},
      {label:'Open quotation Studio',detail:'Blank editor · Pricing, system settings and PDF export',keywords:'editor studio new blank quotation rate gst capacity module inverter engineering finance pdf export download save quotation',run:()=>{if(typeof D.openStudio==='function')D.openStudio();else location.href='quotation.html?new=1';}},
      {label:'Versions & links',detail:'Sharing · Published quotation versions',keywords:'publish published versions customer links',run:()=>D.show('publish')}
    );
    if(writable) rows.unshift(
      {label:'New quotation',detail:'Create a quotation in Studio',keywords:'new quotation proposal quote create add banana',run:()=>$('btnNewProposal').click()},
      {label:'New task',detail:'Create or assign a task',keywords:'new task followup follow up reminder add create',run:()=>{D.showTasks('all');$('taskTitle').focus();}}
    );
    if(galleryWritable) rows.unshift(
      {label:'Upload photo',detail:'Project gallery',keywords:'upload image photo gallery project',run:()=>{D.show('gallery');if(D.openGalleryUploadDrawer)D.openGalleryUploadDrawer(true);else $('galleryFile')?.focus();}}
    );
    if(amcWritable) rows.unshift(
      {label:'New AMC contract',detail:'AMC & Maintenance',keywords:'new amc maintenance service contract add create',run:()=>{D.show('amc');setTimeout(()=>$('btnAmcAdd')?.click(),40);}},
      {label:'Verify pending AMC sites',detail:'AMC & Maintenance · Needs verification',keywords:'amc verify pending verification missing details incomplete sites',run:()=>{if(D.showAmcVerify)D.showAmcVerify('Needs verification');else D.show('amc');}},
      {label:'Overdue AMC visits',detail:'AMC & Maintenance · Past scheduled date',keywords:'amc overdue visits cleaning late schedule',run:()=>{if(D.showAmcOverdue)D.showAmcOverdue('');else D.show('amc');}}
    );
    if(D.canManage && D.canManage()){
      rows.push(
        {label:'Users & roles',detail:'Administration',keywords:'users roles team ars access permissions admin manage',run:()=>settings('team')},
        {label:'Manage team',detail:'Users & roles · Team & ARS',keywords:'team roles permission members users',run:()=>settings('team')},
        {label:'Activity Log',detail:'Users & roles · Audit trail',keywords:'activity log audit trail history events admin',run:()=>settings('activity')},
        {label:'Active Sessions',detail:'Users & roles · Live logins',keywords:'sessions active logins force logout admin',run:()=>settings('sessions')}
      );
    }
    return rows;
  }
  const normalise=value=>String(value||'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  function search() {
    const q=normalise(gs.value), words=q.split(' ').filter(Boolean);
    if(!q){results=[];searchBox.replaceChildren();closeSearch();return;}
    const actionRows=commands();
    const recordRows=[
      ...D.proposals().map(p=>({label:p.customer||p.title||'Untitled quotation',detail:'Quotation · '+(p.ref||'No reference')+' · '+(p.capacity?p.capacity+' kWp':'No size'),keywords:[p.title,p.ref,p.capacity,p.status,'quotation proposal customer'].join(' '),run:()=>D.open(p.id)})),
      ...(Array.isArray(X.crmLeads)?X.crmLeads:[]).map(l=>({label:(l.leadCode?l.leadCode+' · ':'')+(l.name||l.company||'Solar Enquiry'),detail:'CRM Enquiry · '+(l.stage||'New')+(l.city?' · '+l.city:'')+(l.capacityKw?' · '+l.capacityKw+' kWp':''),keywords:[l.leadCode,l.name,l.company,l.phone,l.city,l.source,l.stage,'crm lead enquiry'].join(' '),run:()=>{if(D.openCrmLead360)D.openCrmLead360(l.id);else D.show('sales');}})),
      ...((D.amcContracts&&D.amcContracts())||[]).map(c=>({label:(c.siteCode?c.siteCode+' · ':'')+(c.siteName||c.customerName||'AMC site'),detail:'AMC · '+(c.amcStatus||'Site')+(c.location?' · '+c.location:''),keywords:[c.siteCode,c.siteName,c.customerName,c.location,c.amcStatus,'amc site plant'].join(' '),run:()=>{if(D.showAmcSite)D.showAmcSite(c.siteCode||c.siteName||c.customerName||'');else D.show('amc');}})),
      ...X.tasks.map(t=>({label:t.title,detail:'Task · '+(t.stageLabel||t.status||'open')+(t.assigneeName&&t.assigneeId!==(D.user()||{}).id?' · '+t.assigneeName:''),keywords:[t.notes,t.status,'task followup reminder'].join(' '),run:()=>D.showTasks(t.status==='done'?'done':'all', t.id)})),
      ...X.notes.map(n=>({label:n.title,detail:'Notification',keywords:[n.body,'notification activity'].join(' '),run:()=>D.show('activity')}))
    ];
    const match=r=>words.every(w=>normalise(r.label+' '+r.detail+' '+r.keywords).includes(w));
    results=[...actionRows.filter(match),...recordRows.filter(match)].sort((a,b)=>Number(normalise(b.label).startsWith(q))-Number(normalise(a.label).startsWith(q))).slice(0,14);
    searchBox.replaceChildren();activeResult=-1;gs.removeAttribute('aria-activedescendant');
    const heading=document.createElement('div');heading.className='search-heading';heading.textContent='Search results';searchBox.append(heading);
    if(!results.length){const empty=document.createElement('div');empty.className='hempty';empty.textContent='No matches. Try “new proposal”, “forgot password”, a customer or a task.';searchBox.append(empty);}
    results.forEach((r,i)=>{const b=document.createElement('button');b.type='button';b.id='global-result-'+i;b.setAttribute('role','option');b.setAttribute('aria-selected','false');const strong=document.createElement('strong'),detail=document.createElement('i');strong.textContent=r.label;detail.textContent=r.detail;b.append(strong,detail);b.addEventListener('click',()=>activate(i));searchBox.append(b);});
    searchBox.classList.add('on');gs.setAttribute('aria-expanded','true');
  }
  function activate(index){const result=results[index];if(!result)return;closeSearch();gs.value='';result.run();}
  gs.addEventListener('input',search);gs.addEventListener('focus',search);
  gs.addEventListener('keydown',e=>{
    if(e.key==='Escape'){e.preventDefault();closeSearch();gs.blur();return;}
    if(e.key==='Tab'){closeSearch();return;}
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault();if(!searchBox.classList.contains('on'))search();if(!results.length)return;
      activeResult=activeResult<0?(e.key==='ArrowDown'?0:results.length-1):(activeResult+(e.key==='ArrowDown'?1:-1)+results.length)%results.length;
      searchBox.querySelectorAll('[role="option"]').forEach((b,i)=>b.setAttribute('aria-selected',String(i===activeResult)));
      const selected=$('global-result-'+activeResult);gs.setAttribute('aria-activedescendant',selected.id);selected.scrollIntoView?.({block:'nearest'});return;
    }
    if(e.key==='Enter'){e.preventDefault();if(searchBox.classList.contains('on'))activate(activeResult<0?0:activeResult);}
  });
  document.addEventListener('qs:workspace-updated',()=>{if(document.activeElement===gs&&searchBox.classList.contains('on'))search();});
  document.addEventListener('keydown',e=>{const typing=/INPUT|TEXTAREA|SELECT/.test(e.target.tagName||'')||e.target.isContentEditable;if(((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k')||(e.key==='/'&&!typing)){e.preventDefault();gs.focus();}});
  const menu=$('pageMenu'), pageButton=$('currentPage');
  function closePages(){menu.hidden=true;pageButton.setAttribute('aria-expanded','false');}
  $('workspaceHome').addEventListener('click',()=>{closePages();closeSearch();D.show('home');window.scrollTo({top:0,behavior:'instant'});});
  pages.forEach(([id,label])=>{const b=document.createElement('button');b.type='button';b.setAttribute('role','menuitem');b.textContent=label;b.addEventListener('click',()=>{closePages();D.show(id);pageButton.focus();window.scrollTo({top:0,behavior:'instant'});});menu.append(b);});
  pageButton.addEventListener('click',()=>{menu.hidden=!menu.hidden;pageButton.setAttribute('aria-expanded',String(!menu.hidden));if(!menu.hidden){closeSearch();menu.querySelector('button').focus();}});
  menu.addEventListener('keydown',e=>{const buttons=[...menu.querySelectorAll('button')],i=buttons.indexOf(document.activeElement);if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){e.preventDefault();const next=e.key==='Home'?0:e.key==='End'?buttons.length-1:(i+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;buttons[next].focus();}if(e.key==='Escape'){closePages();pageButton.focus();}});
  document.addEventListener('click',e=>{if(!e.target.closest('.gbar-left'))closePages();});
  document.addEventListener('focusin',e=>{if(!e.target.closest('.gbar-left'))closePages();});
  $('btnBell').innerHTML = bellSvg + '<span id="bellCount" class="dot" hidden></span>';
  let bellVersion=0;
  function closeBell(){bellVersion++;$('bellDrop').classList.remove('on');$('bellDrop').setAttribute('aria-busy','false');$('btnBell').setAttribute('aria-expanded','false');}
  async function loadBell(){
    const box=$('bellDrop'),ticket=++bellVersion,uid=homeIdentity();
    box.setAttribute('aria-busy','true');box.innerHTML='<div class="hempty" role="status">Loading notifications…</div>';
    try{
      const r=await api.listNotifications();if(ticket!==bellVersion||uid!==homeIdentity())return;
      const rows=(r?.notifications||[]).slice(0,6);
      box.innerHTML='<div class="dhead"><strong>Notifications</strong><button type="button" id="bellAll" '+(!r?.unread?'disabled':'')+'>Mark all read</button></div>'+(rows.length?rows.map(n=>'<button type="button" class="nrow'+(n.unread?' un':'')+'" '+(n.kind==='access_request'?'data-workspace-access':n.kind==='lead_alert'?'data-go="sales"':n.proposalId?go('open',n.proposalId):'')+'><strong>'+esc(n.title)+'</strong><i>'+esc(n.body||'')+'</i><em>'+ago(n.createdAt)+'</em></button>').join(''):'<div class="hempty">You’re all caught up.</div>')+'<button type="button" class="dfoot" id="bellView">View all activity →</button>';
      $('bellAll').onclick=async event=>{event.currentTarget.disabled=true;try{await api.markAllNotificationsRead();if(uid!==homeIdentity())return;D.toast('Notifications marked read', 'ok');closeBell();D.refresh();}catch(err){if(uid!==homeIdentity())return;D.toast(err.message||'Could not mark notifications read', 'err');if($('bellAll'))$('bellAll').disabled=false;}};
      $('bellView').onclick=()=>{closeBell();D.show('activity');};
    }catch(err){if(ticket!==bellVersion||uid!==homeIdentity())return;box.innerHTML='<div class="hempty" role="status">Notifications unavailable. <button type="button" class="text-link" data-bell-retry>Retry</button></div>';box.querySelector('[data-bell-retry]').onclick=loadBell;}
    finally{if(ticket===bellVersion)box.setAttribute('aria-busy','false');}
  }
  $('btnBell').setAttribute('aria-controls','bellDrop');$('btnBell').setAttribute('aria-expanded','false');
  $('bellDrop').setAttribute('aria-label','Notifications');
  $('btnBell').addEventListener('click',()=>{if($('bellDrop').classList.contains('on')){closeBell();return;}$('bellDrop').classList.add('on');$('btnBell').setAttribute('aria-expanded','true');loadBell();});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('bellDrop').classList.contains('on')){closeBell();$('btnBell').focus();}});
  document.addEventListener('qs:session',()=>{
    homeGeneration++;resetHomeData();closeBell();$('bellDrop').replaceChildren();$('bellCount').hidden=true;$('bellCount').textContent='';closeSearch();results=[];searchBox.replaceChildren();
    const root=$('homeBody');if(root){root.__h=null;root.innerHTML='<div class="workspace-loading" role="status"><span>Opening your workspace…</span><div class="workspace-skeleton" aria-hidden="true"><i></i><i></i><i></i></div></div>';}
  });
  document.addEventListener('qs:home', load);
})();
