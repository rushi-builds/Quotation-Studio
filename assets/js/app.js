/* ==========================================================================
   Quotation Studio - Application Bootstrap
   --------------------------------------------------------------------------
   Orchestrates: proposal store (model.js), form state (state.js), equipment
   catalog (equipment.js), rendering, autosave, preview navigation/scaling,
   proposal file import/export and the PDF button.
   ========================================================================== */
'use strict';

(function () {
  const $ = (id) => document.getElementById(id);
  function today() {
    const date = new Date();
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
  }

  /* Pristine HTML form values = the template defaults for "New proposal".
     Captured before any saved data is applied. */
  let pristine = null;
  const templateContent = JSON.stringify(CONTENT);
  const templateProjectImages = JSON.stringify(PROJECT_IMAGES);
  let templatePageImages = {};
  function restoreObject(target, snapshot) {
    Object.keys(target).forEach(key => delete target[key]);
    Object.assign(target, JSON.parse(snapshot));
  }

  const COMPANY_KEY = 'qstudio.companyDefaults';

  /* ---------- studio toast (explicit actions & feedback) ---------- */
  function studioToast(msg, kind) {
    if (!msg) return;
    let el = $('studioToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'studioToast';
      el.className = 'qs-toast';
      el.setAttribute('data-builder-only', '');
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      document.body.appendChild(el);
    }
    el.textContent = String(msg);
    el.dataset.kind = kind === 'error' || kind === 'err' ? 'error' : 'ok';
    el.classList.add('is-visible');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('is-visible'), el.dataset.kind === 'error' ? 3600 : 2800);
  }
  window.__qsStudioToast = studioToast;

  /* ---------- Proposal PDF filename + Google Drive Non-Duplicate Auto-Sync ---------- */
  function formatIstDateDDMMYYYY(dateInput) {
    const d = dateInput ? new Date(dateInput) : new Date();
    const valid = Number.isFinite(d.getTime()) ? d : new Date();
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric'
      }).formatToParts(valid);
      const dd = (parts.find((p) => p.type === 'day') || {}).value || '01';
      const mm = (parts.find((p) => p.type === 'month') || {}).value || '01';
      const yyyy = (parts.find((p) => p.type === 'year') || {}).value || '2026';
      return dd + '-' + mm + '-' + yyyy;
    } catch (_) {
      const ist = new Date(valid.getTime() + 330 * 60 * 1000);
      return [
        String(ist.getUTCDate()).padStart(2, '0'),
        String(ist.getUTCMonth() + 1).padStart(2, '0'),
        String(ist.getUTCFullYear())
      ].join('-');
    }
  }

  function cleanPdfPart(raw, fallback, maxLen) {
    const cleaned = String(raw || '')
      .replace(/[\/\\:*?"<>|_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[.,;\s-]+|[.,;\s-]+$/g, '')
      .slice(0, maxLen || 48)
      .replace(/^[.,;\s-]+|[.,;\s-]+$/g, '')
      .trim();
    return cleaned || fallback;
  }

  function extractPdfLocationPart(raw) {
    const src = String(raw || '')
      .replace(/\b\d{6}\b/g, ' ')
      .replace(/[\/\\:*?"<>|_]+/g, ' ')
      .trim();
    if (!src) return 'Location NA';
    const chunks = src.split(/[,;\n]+/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
    let picked = chunks.length ? chunks[0] : src;
    if (chunks.length >= 2) {
      const filtered = chunks.filter((c) => !/^(india|maharashtra|gujarat|karnataka|rajasthan|mp|up)$/i.test(c));
      const use = filtered.length ? filtered.slice(-2) : chunks.slice(-2);
      picked = use.join(' ');
    }
    return cleanPdfPart(picked, 'Location NA', 40);
  }

  function buildProposalPdfFileName(stateObj) {
    const s = stateObj && typeof stateObj === 'object' ? stateObj : (window.StateStore?.collectForm?.() || {});
    const cust = cleanPdfPart(s.custName, 'Untitled Customer', 48);
    const loc = extractPdfLocationPart(s.custAddress || s.siteGeoName || '');
    const n = Number(String(s.capacity ?? '').replace(/[^0-9.]/g, ''));
    const kw = (Number.isFinite(n) && n > 0 ? String(Math.round(n * 100) / 100) : '0') + 'kW';
    const dt = formatIstDateDDMMYYYY();
    return cust + '_' + loc + '_' + kw + '_' + dt + '.pdf';
  }
  window.__qsBuildProposalPdfFileName = buildProposalPdfFileName;

  const driveSyncContext = {
    suppressBrowserDownload: false,
    forceCanonicalName: false,
    explicitCloudId: '',
    lastPromise: null,
    autoSaveBusy: false
  };

  async function refreshDriveFolderLink() {
    const api = window.PlatformAPI;
    const linkEl = $('studioDriveFolderLink');
    if (!api || !api.proposalsDriveConfig || !linkEl) return null;
    try {
      const ok = await api.isAvailable();
      if (!ok) return null;
      const user = await api.currentUser();
      if (!user) return null;
      const cfg = await api.proposalsDriveConfig();
      if (cfg && cfg.folderUrl) linkEl.href = cfg.folderUrl;
      return cfg;
    } catch (_) {
      return null;
    }
  }

  function hasStoredCloudSession() {
    try {
      if (localStorage.getItem('qs.sessionToken') || sessionStorage.getItem('qs.sessionToken')) return true;
    } catch (_) {}
    try {
      if (typeof document !== 'undefined' && /(?:^|;\s*)qs_client=/.test(document.cookie || '')) return true;
    } catch (_) {}
    return false;
  }

  async function uploadProposalPdfToDrive(pdfBlob, fileName, explicitCloudId) {
    const api = window.PlatformAPI;
    if (!api || !api.syncProposalToDrive || !pdfBlob) return { ok: false, synced: false, reason: 'UNAVAILABLE' };
    try {
      const avail = await api.isAvailable();
      if (!avail) return { ok: false, synced: false, reason: 'OFFLINE' };
      const user = await api.currentUser();
      if (!user) {
        if (!driveSyncContext.suppressBrowserDownload) {
          studioToast('Downloaded locally · Sign in on Dashboard to auto-save to Google Drive', 'warn');
        }
        return { ok: false, synced: false, reason: 'UNAUTHENTICATED' };
      }
      try { if (typeof saveNow === 'function') saveNow(); } catch (_) {}
      let cloudId = explicitCloudId || (window.CloudBridge?.cloudIdFor?.(window.Proposals?.activeId?.()) || '');
      const hasUnsaved = Boolean(window.CloudBridge?.hasUnsavedChanges?.());
      if ((!cloudId || (!explicitCloudId && hasUnsaved)) && typeof window.CloudBridge?.saveToCloud === 'function') {
        const saved = await window.CloudBridge.saveToCloud(true);
        if (saved && saved.proposal && saved.proposal.id) {
          cloudId = saved.proposal.id;
        } else if (!cloudId) {
          cloudId = window.CloudBridge?.cloudIdFor?.(window.Proposals?.activeId?.()) || '';
        }
      }
      if (!cloudId && typeof api.createProposal === 'function') {
        const formNow = window.StateStore?.collectForm?.() || {};
        const cr = await api.createProposal({ status: 'draft', form: formNow });
        if (cr && cr.proposal && cr.proposal.id) cloudId = cr.proposal.id;
      }
      if (!cloudId) return { ok: false, synced: false, reason: 'NO_CLOUD_ID' };
      if (!driveSyncContext.suppressBrowserDownload) {
        studioToast('Uploading quotation PDF to Google Drive…', 'info');
      }
      const res = await api.syncProposalToDrive(cloudId, pdfBlob, {
        fileName,
        date: formatIstDateDDMMYYYY()
      });
      if (res && res.folderUrl && $('studioDriveFolderLink')) {
        $('studioDriveFolderLink').href = res.folderUrl;
      }
      if (res && res.synced) {
        if (!driveSyncContext.suppressBrowserDownload) {
          studioToast('Auto-saved to Google Drive · ' + (res.fileName || fileName), 'ok');
        }
      } else if (!driveSyncContext.suppressBrowserDownload) {
        studioToast('Google Drive sync failed: ' + ((res && res.error) || 'check Drive folder access'), 'err');
      }
      return res || { ok: false, synced: false };
    } catch (err) {
      if (!driveSyncContext.suppressBrowserDownload) {
        studioToast('Google Drive sync failed: ' + (err && err.message ? err.message : 'network error'), 'err');
      }
      return { ok: false, synced: false, error: err && err.message ? err.message : 'Drive sync failed' };
    }
  }

  function wrapPdfInstanceSave(inst) {
    if (!inst || typeof inst.save !== 'function' || inst.__qsDriveInstanceWrapped) return inst;
    const origSave = inst.save.bind(inst);
    inst.save = function patchedInstanceSave(defaultName) {
      const stateSnapshot = (window.Render && window.Render.lastState) || (window.StateStore && window.StateStore.collectForm && window.StateStore.collectForm()) || {};
      const canonicalFileName = buildProposalPdfFileName(stateSnapshot);
      const hasSession = hasStoredCloudSession();
      const rawName = String(defaultName || '');
      const isDetailedProposal = !rawName || /^Proposal_/i.test(rawName);
      const isSyncableProposal = isDetailedProposal || /^Power_Proposal_/i.test(rawName);
      const downloadName = (isDetailedProposal && (hasSession || driveSyncContext.forceCanonicalName))
        ? canonicalFileName
        : (defaultName || canonicalFileName);
      let pdfBlob = null;
      try {
        if (typeof inst.output === 'function') {
          pdfBlob = inst.output('blob');
          if (!pdfBlob) {
            const ab = inst.output('arraybuffer');
            if (ab) pdfBlob = new Blob([ab], { type: 'application/pdf' });
          }
        }
      } catch (_) { pdfBlob = null; }
      let ret;
      if (!driveSyncContext.suppressBrowserDownload) {
        ret = origSave(downloadName);
      }
      if (pdfBlob && (isSyncableProposal || driveSyncContext.explicitCloudId)) {
        const targetCloud = driveSyncContext.explicitCloudId || '';
        driveSyncContext.lastPromise = uploadProposalPdfToDrive(pdfBlob, canonicalFileName, targetCloud);
      }
      return ret;
    };
    inst.__qsDriveInstanceWrapped = true;
    return inst;
  }

  function wrapJsPdfNamespace(ns) {
    if (!ns || (typeof ns !== 'object' && typeof ns !== 'function') || ns.__qsNamespaceWrapped) return ns;
    if (typeof ns.jsPDF === 'function' && !ns.jsPDF.__qsProxyWrapped) {
      const OrigJsPDF = ns.jsPDF;
      const ProxiedJsPDF = new Proxy(OrigJsPDF, {
        construct(Target, args, newTarget) {
          const inst = Reflect.construct(Target, args, newTarget);
          return wrapPdfInstanceSave(inst);
        },
        apply(Target, thisArg, args) {
          const inst = Reflect.apply(Target, thisArg, args);
          return wrapPdfInstanceSave(inst);
        }
      });
      ProxiedJsPDF.__qsProxyWrapped = true;
      try { ns.jsPDF = ProxiedJsPDF; } catch (_) {}
    }
    try { ns.__qsNamespaceWrapped = true; } catch (_) {}
    return ns;
  }

  let jsPdfPropInstalled = false;
  function installJsPdfDriveHook() {
    if (window.jspdf) wrapJsPdfNamespace(window.jspdf);
    if (jsPdfPropInstalled) return;
    try {
      const desc = Object.getOwnPropertyDescriptor(window, 'jspdf');
      if (desc && desc.configurable === false) return;
      let currentVal = window.jspdf ? wrapJsPdfNamespace(window.jspdf) : undefined;
      Object.defineProperty(window, 'jspdf', {
        configurable: true,
        enumerable: true,
        get() {
          return currentVal;
        },
        set(nextVal) {
          currentVal = nextVal ? wrapJsPdfNamespace(nextVal) : nextVal;
        }
      });
      jsPdfPropInstalled = true;
    } catch (_) {}
  }

  async function syncSavedQuotationPdfToDrive() {
    if (driveSyncContext.autoSaveBusy) return;
    if (new URLSearchParams(location.search).get('autoDownloadDrive') === '1') return;
    const dlBtn = $('downloadBtn');
    if (dlBtn && dlBtn.disabled) return;
    const cfg = await refreshDriveFolderLink();
    if (!cfg || cfg.autoSync === false || (!cfg.serviceAccountConfigured && !cfg.relayConfigured)) return;
    const activeLocal = window.Proposals?.activeId?.();
    const cloudId = window.CloudBridge?.cloudIdFor?.(activeLocal);
    if (!cloudId || !window.Exporter || typeof window.Exporter.exportPdf !== 'function') return;
    driveSyncContext.autoSaveBusy = true;
    setTimeout(async () => {
      try {
        if ($('downloadBtn') && $('downloadBtn').disabled) return;
        installJsPdfDriveHook();
        driveSyncContext.suppressBrowserDownload = true;
        driveSyncContext.explicitCloudId = cloudId;
        driveSyncContext.lastPromise = null;
        await window.Exporter.exportPdf(() => {}, { format: ($('pdfFormat') && $('pdfFormat').value) || 'full' });
        const syncRes = driveSyncContext.lastPromise ? await driveSyncContext.lastPromise : null;
        if (syncRes && syncRes.synced) {
          studioToast('Saved to cloud & Google Drive · ' + (syncRes.fileName || ''), 'ok');
        }
      } catch (_) {
      } finally {
        driveSyncContext.suppressBrowserDownload = false;
        driveSyncContext.explicitCloudId = '';
        driveSyncContext.autoSaveBusy = false;
      }
    }, 300);
  }

  function wireCloudSaveToast() {
    const btn = $('cloudSaveBtn');
    if (!btn || btn.dataset.toastWired) return;
    btn.dataset.toastWired = '1';
    let pendingManual = false;
    let sawDisabled = false;
    let safetyTimer = 0;
    const finish = (overrideMsg, overrideKind) => {
      if (!pendingManual) return;
      pendingManual = false;
      sawDisabled = false;
      clearTimeout(safetyTimer);
      if (overrideMsg) { studioToast(overrideMsg, overrideKind || 'ok'); return; }
      const chip = $('cloudChip');
      const state = chip && chip.dataset.state;
      const statusText = ($('statusMsg') && $('statusMsg').textContent || '').trim();
      if (state === 'err' || state === 'off') {
        studioToast(statusText || (chip && chip.textContent) || 'Could not save to cloud', 'error');
      } else if (state === 'on' || state === 'sync') {
        studioToast(statusText || 'Saved to cloud', 'ok');
        if (state === 'on') syncSavedQuotationPdfToDrive();
      }
    };
    const mo = new MutationObserver(() => {
      if (!pendingManual) return;
      if (btn.disabled) sawDisabled = true;
      else if (sawDisabled) finish();
    });
    mo.observe(btn, { attributes: true, attributeFilter: ['disabled'] });
    btn.addEventListener('click', () => {
      pendingManual = true;
      sawDisabled = btn.disabled;
      clearTimeout(safetyTimer);
      safetyTimer = setTimeout(() => { pendingManual = false; sawDisabled = false; }, 20000);
      setTimeout(() => {
        if (pendingManual && !btn.disabled && !sawDisabled) {
          finish('Wait for the quotation to finish loading.', 'error');
        }
      }, 0);
    });
  }

  /* ---------- autosave ---------- */
  let saveTimer = null;
  let cloudOpenInFlight = false;
  let cloudOpenMappedLocalId = null;
  let studioSetMode = null;
  let shownSave = null;                        /* what the label last reported: { state, time } */
  function showSaveState(state, shownTime) {
    const el = $('saveIndicator');
    if (!el) return;
    el.dataset.state = state;
    const at = new Date();
    const time = shownTime || String(at.getHours()).padStart(2, '0') + ':' + String(at.getMinutes()).padStart(2, '0');
    shownSave = { state, time };
    let text = {saving: 'Saving…', saved: 'Saved in this browser · ' + time, error: 'Not saved'}[state];
    let title = state === 'error'
      ? 'Browser storage could not save your changes. Your work is still open here - use Save now, or Export backup before closing this tab.'
      : 'Saved in this browser only, at ' + time + '. Export a backup to keep a portable copy.';
    /* data-state stays the browser's own save. Whether the quotation is also in
       the cloud workspace is the cloud keeper's to say (assets/js/cloud-keeper.js):
       when it has an answer, the label reads that instead of "in this browser". */
    let cloud = null;
    try { cloud = window.CloudKeeper ? window.CloudKeeper.label(state, time) : null; } catch (_) { cloud = null; }
    if (cloud) { text = cloud.text; title = cloud.title; el.dataset.cloud = cloud.cloud; }
    else delete el.dataset.cloud;
    if (el.textContent !== text) el.textContent = text;
    el.title = title;
    el.classList.add('on');
    /* The line in "Save, backup & reset" says the same thing as the label. */
    const scope = $('backupScope');
    if (scope) {
      let inCloud = false;
      try { inCloud = !!(window.CloudKeeper && window.CloudKeeper.inCloud()); } catch (_) { inCloud = false; }
      const line = inCloud
        ? 'This quotation is kept in your cloud workspace and every change is saved there. Export backs up one proposal, not the whole workspace.'
        : 'Saves stay in this browser. Export backs up one proposal, not the whole workspace.';
      if (scope.textContent !== line) scope.textContent = line;
    }
  }
  /* The cloud keeper calls this when what it knows changes; the time shown stays that of the save. */
  window.__qsRepaintSave = () => { if (shownSave) showSaveState(shownSave.state, shownSave.time); };
  /* ---------- the proposal date follows the day of the last real change ----------
     A quotation that is reopened on a later day, CHANGED and saved goes out as
     a new issue, so its date - and the "Valid Until" worked out from it - has
     to be the day of that change, not the day the quotation was first written.
     Opening, reading, downloading or sharing a quotation changes nothing.

     A change means two things at once:
       1. the person at the controls did something (a trusted pointer, key or
          input event) - loading, catalogue refreshes and other programmatic
          updates never qualify; and
       2. what is about to be saved differs from what the quotation was just
          before they did it - clicking around, searching, re-picking the same
          value or typing a letter and taking it straight back do not qualify.

     Two dates are left alone: one in the future (only a person sets that), and
     one chosen by hand today (a decision, respected for the rest of the day). */
  const HAND_DATE_KEY = 'qstudio.dateByHand';  /* quotation id -> the day its date was chosen by hand */
  const USER_REACH_MS = 5000;                  /* how long an action may take to land (file read, site lookup) */
  /* The date itself, and the customer link the share flow writes as bookkeeping. */
  const NOT_AN_EDIT = ['propDate', 'shareUrl'];
  /* The state has not changed yet when these fire, so they can record a "before". */
  const BEFORE_EVENTS = ['pointerdown', 'mousedown', 'touchstart', 'keydown', 'beforeinput'];
  const USER_EVENTS = BEFORE_EVENTS.concat(['input', 'change', 'click', 'dblclick', 'pointerup', 'mouseup', 'touchend', 'keyup',
    'paste', 'cut', 'drop', 'compositionend']);
  const handDateSession = {};                  /* the same choices, for a browser that refuses storage */
  let userEvent = null, userEventAt = -Infinity;
  let editBaseline = null;                     /* { id, at, sig }: the quotation just before the person's current action */
  let editPending = false;                     /* that action asked for a save which has not run yet */
  /* True while the person's own event is still being handled - through a
     blocking "are you sure?" as well - and not a moment longer. */
  function inUserEvent() { return !!userEvent && userEvent.eventPhase !== 0; }

  function isoDay(value) { return /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')); }
  function handDateIds() {
    const localId = (window.Proposals && window.Proposals.activeId()) || '';
    let cloudId = '';
    try { cloudId = (localId && window.CloudBridge?.cloudIdFor?.(localId)) || ''; } catch (_) {}
    return [localId, cloudId].filter(Boolean);
  }
  function handDates() {
    try {
      const map = JSON.parse(localStorage.getItem(HAND_DATE_KEY) || '{}');
      return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
    } catch (_) { return {}; }
  }
  function dateChosenByHandToday() {
    const map = handDates(), day = today();
    return handDateIds().some((id) => map[id] === day || handDateSession[id] === day);
  }
  function rememberHandDate() {
    const day = today(), stored = handDates(), next = {};
    Object.keys(stored).forEach((id) => { if (stored[id] === day) next[id] = day; });  /* earlier days have lapsed */
    handDateIds().forEach((id) => { next[id] = day; handDateSession[id] = day; });
    try { localStorage.setItem(HAND_DATE_KEY, JSON.stringify(next)); } catch (_) {}
  }
  /* Is the open quotation one whose date should move when it is changed? */
  function dateFollowsEdits() {
    const field = $('propDate');
    if (!field || cloudOpenInFlight || !window.Proposals.activeId()) return false;
    const current = field.value;
    if (current && !isoDay(current)) return false;
    return current < today() && !dateChosenByHandToday();
  }
  /* Photographs are megabytes of base64; their size and edges tell them apart. */
  function lightValue(key, value) {
    return typeof value === 'string' && value.length > 30000
      ? value.length + ':' + value.slice(0, 32) + value.slice(-32) : value;
  }
  function editSignature() {
    const form = window.StateStore.collectForm();
    NOT_AN_EDIT.forEach((key) => { delete form[key]; });
    return [JSON.stringify(form), JSON.stringify(CONTENT, lightValue), JSON.stringify(window.__qsOptions || []),
      JSON.stringify(PROJECT_IMAGES, lightValue), JSON.stringify(window.__qsPageImages || {}, lightValue)].join('\n');
  }
  function hideDateNote() { const note = $('propDateNote'); if (note) note.remove(); }
  /* Says what happened under the field it happened to, with the way back. */
  function showDateNote(previous) {
    hideDateNote();
    const field = $('propDate'), host = field && field.closest('.field');
    if (!host) return;
    const note = document.createElement('div');
    note.id = 'propDateNote';
    note.className = 'rate-auto';
    const text = document.createElement('span');
    text.className = 'rate-auto-hint';
    text.textContent = 'Set to today because this quotation was changed.';
    note.appendChild(text);
    if (isoDay(previous)) {
      const keep = document.createElement('button');
      keep.type = 'button';
      keep.className = 'link-btn';
      keep.textContent = 'Keep ' + (window.Finance.fmtDate(previous) || previous);
      keep.addEventListener('click', () => {
        field.value = previous;
        rememberHandDate();
        hideDateNote();
        window.Render.renderAll();
        scheduleSave();
      });
      note.appendChild(keep);
    }
    host.appendChild(note);
  }
  /* A newly loaded quotation starts clean: nothing done before it counts for it. */
  function forgetEditBaseline() { editBaseline = null; editPending = false; userEventAt = -Infinity; hideDateNote(); }
  function noteUserEvent(event) {
    if (!event.isTrusted) return;
    userEvent = event;
    userEventAt = performance.now();
    if (event.type === 'input' || event.type === 'change') {
      /* A date typed by hand is a decision to remember. */
      if (event.target && event.target.id === 'propDate') { rememberHandDate(); hideDateNote(); }
      return;
    }
    if (editPending || !BEFORE_EVENTS.includes(event.type)) return;   /* keep the "before" of an action still being saved */
    try {
      if (!dateFollowsEdits()) return;
      const id = window.Proposals.activeId();
      if (editBaseline && editBaseline.id === id && userEventAt - editBaseline.at < 400) return;
      editBaseline = { id, at: userEventAt, sig: editSignature() };
    } catch (_) { editBaseline = null; }
  }
  USER_EVENTS.forEach((type) => document.addEventListener(type, noteUserEvent, { capture: true, passive: true }));
  /* scheduleSave() calls this: was the save asked for by the person, or by the program?
     A form event has to arrive while the person's own event is still being
     handled (their keystroke, or the pick their click made). A direct call may
     be an action landing late - a photograph that had to be read first. */
  function noteUserChange(formEvent) {
    if (!editBaseline) return;
    if (inUserEvent() || (!formEvent && performance.now() - userEventAt <= USER_REACH_MS)) editPending = true;
  }
  /* saveNow() calls this first, so the date is part of the very save that carries the change. */
  function followEditDate() {
    if (!editPending) return;
    const baseline = editBaseline;
    editPending = false;
    editBaseline = null;
    try {
      if (!baseline || baseline.id !== window.Proposals.activeId() || !dateFollowsEdits()) return;
      if (editSignature() === baseline.sig) return;                    /* touched, but nothing changed */
      const field = $('propDate'), previous = field.value, day = today();
      field.value = day;
      showDateNote(previous);
      const shown = $('studioToast');
      if (!(shown && shown.classList.contains('is-visible') && shown.dataset.kind === 'error')) {
        studioToast('Proposal date set to today \u00b7 ' + (window.Finance.fmtDate(day) || day), 'ok');
      }
      if (!pendingRender && !pendingFrame) scheduleRender(0);          /* the pages show the date too */
    } catch (_) { /* the date is a convenience: saving must never depend on it */ }
  }

  function scheduleSave(formEvent) {
    if (window.__qsBooted && formEvent && formEvent.isTrusted && cloudOpenInFlight) {
      clearCloudOpeningHold();
    }
    if (cloudOpenInFlight) return;
    noteUserChange(formEvent);
    clearTimeout(saveTimer);
    showSaveState('saving');
    saveTimer = setTimeout(() => {
      if (cloudOpenInFlight) return;
      saveNow();
      refreshManager(false);
    }, 400);
  }
  window.__qsScheduleSave = scheduleSave; /* used by the Advanced Edit panel */
  window.__qsSaveNow = saveNow;           /* used by harnesses / before navigation */
  window.__qsLoadActive = reloadActiveIntoStudio; /* cloud bridge: reload active proposal + re-render Studio cleanly on first open */

  /* ---------- system options (Good / Better / Best) ---------- */
  const OPTION_FIELDS = ['capacity', 'genFactor', 'moduleMake', 'moduleModel', 'moduleWattage', 'moduleTech',
    'inverterMake', 'inverterModel', 'inverterKw', 'inverterCount', 'inverterMixed', 'inverterBankMode', 'inverterBank',
    'costPerWp', 'gstPercent', 'tariff', 'escalation',
    'degradation', 'subsidyOverride', 'rwaEligibleKwp'];

  function optionsList() { return window.__qsOptions || (window.__qsOptions = []); }

  function persistOptions() {
    scheduleSave();
    window.Render.renderAll();
  }

  function renderOptionsUI() {
    const list = $('optList');
    if (!list) return;
    const opts = optionsList();
    if (!opts.length) {
      list.innerHTML = '<div class="hint">No saved options yet. Design a system above, then save it with a name - e.g. “Good - 5 kWp”.</div>';
      return;
    }
    list.innerHTML = opts.map((o, i) => {
      const optState = Object.assign(
        {}, window.StateStore.collectForm(), o.fields, { options: [] });
      if (optState.inverterMixed) {
        const bp = (window.Engineering && typeof window.Engineering.inverterBankPlan === 'function')
          ? window.Engineering.inverterBankPlan(optState) : null;
        if (bp && bp.ok) {
          optState.inverterKw = String(bp.totalKw);
          optState.inverterCount = '1';
        } else optState.inverterMixed = false;
      }
      const fin = window.Finance.compute(optState);
      const summary = o.fields.capacity + ' kWp · ' +
        (isFinite(fin.payback) ? fin.payback.toFixed(1) + ' yr payback' : 'payback -') + ' · ' +
        window.Finance.fmtINRshort(fin.netInvestment);
      return '<div class="opt-row' + (o.recommended ? ' recommended' : '') + '" data-i="' + i + '">' +
        '<div class="opt-info"><div class="opt-name">' +
        o.name.replace(/&/g, '&amp;').replace(/</g, '&lt;') +
        (o.recommended ? '<span class="opt-rec-chip">★ Recommended</span>' : '') + '</div>' +
        '<div class="opt-sum">' + summary + '</div></div>' +
        '<div class="opt-actions">' +
        '<button type="button" class="link-btn" data-act="apply" data-i="' + i + '">Apply</button>' +
        '<button type="button" class="link-btn" data-act="rec" data-i="' + i + '" title="Mark as recommended">★</button>' +
        '<button type="button" class="link-btn danger" data-act="del" data-i="' + i + '" title="Remove option">×</button>' +
        '</div></div>';
    }).join('');

    list.querySelectorAll('button[data-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = parseInt(btn.dataset.i, 10);
        const opts2 = optionsList();
        const act = btn.dataset.act;
        if (act === 'apply') {
          window.StateStore.applyForm(opts2[i].fields);
          Object.keys(opts2[i].fields).forEach((id) => {
            const el = document.getElementById(id);
            if (el) { el.dispatchEvent(new Event(el.type === 'checkbox' ? 'change' : 'input', { bubbles: true })); }
          });
          persistOptions();
        } else if (act === 'rec') {
          const wasRec = opts2[i].recommended;
          opts2.forEach((o) => { o.recommended = false; });
          opts2[i].recommended = !wasRec;
          persistOptions();
          renderOptionsUI();
        } else if (act === 'del') {
          opts2.splice(i, 1);
          persistOptions();
          renderOptionsUI();
          studioToast('Option removed', 'ok');
        }
      });
    });
  }

  function captureOption() {
    const s = window.StateStore.collectForm();
    const fields = {};
    OPTION_FIELDS.forEach((k) => { fields[k] = s[k]; });
    return fields;
  }

  function wireOptions() {
    const save = $('optSave');
    if (!save) return;
    save.addEventListener('click', () => {
      const nameEl = $('optName');
      let name = (nameEl.value || '').trim();
      if (!name) {
        const cap = window.StateStore.collectForm().capacity;
        name = 'Option ' + (optionsList().length + 1) + ' - ' + cap + ' kWp';
      }
      optionsList().push({ id: 'o_' + Date.now().toString(36), name, fields: captureOption(), recommended: false });
      nameEl.value = '';
      persistOptions();
      renderOptionsUI();
      studioToast('Option saved', 'ok');
    });
  }

  /* ---------- WhatsApp share ---------- */
  function wireShare() {
    const btn = $('waShare');
    if (!btn) return;
    btn.addEventListener('click', async () => {
      /* The message carries this proposal's own customer link; make sure one
         exists before composing it (no-op when not signed in). */
      let auto = '';
      try { auto = (await window.CloudBridge?.ensureShareLink?.()) || ''; } catch (_) {}
      const s = window.StateStore.collectForm();
      const link = ((s.shareUrl || '').trim()) || auto;
      let msg = 'Hello ' + (s.custName || '').trim() + ',\n' +
        'Here is your personalised rooftop solar proposal from ' + s.companyName + ' (' +
        s.capacity + ' kWp).\n' +
        (link ? '\nExplore it here: ' + link + '\n' : '') +
        '\n- ' + s.companyName + ' | ' + s.companyPhone;
      const url = 'https://wa.me/?text=' + encodeURIComponent(msg);
      window.open(url, '_blank');
    });
    /* read-only customer view for THIS proposal (same renderers as the PDF) */
    const cv = $('custViewBtn');
    if (cv) {
      cv.addEventListener('click', () => {
        if (window.__qsSaveNow && !window.__qsSaveNow()) return;
        const id = window.Proposals.activeId();
        if (id) window.open('share.html?p=' + encodeURIComponent(id), '_blank');
      });
    }
    document.querySelectorAll('[data-engineering-open]').forEach(button => {
      button.addEventListener('click', () => {
        if (window.__qsSaveNow && !window.__qsSaveNow()) return;
        const url = window.Render?.requestFormUrl?.();
        if (url) window.open(url, '_blank', 'noopener,noreferrer');
        else {
          window.open('feedback-preview.html', '_blank', 'noopener,noreferrer');
          if ($('statusMsg')) $('statusMsg').textContent = 'Form preview opened. Publish a secure customer link to enable live feedback. Nothing has been sent.';
        }
      });
    });
  }

  /* ---------- proposal manager UI ---------- */
  function refreshManager(rebuildSelect) {
    const sel = $('proposalSelect');
    if (!sel) return;
    const activeId = window.Proposals.activeId();
    if (rebuildSelect !== false) {
      const items = window.Proposals.list();
      sel.innerHTML = items.map((p) => {
        const label = '#' + (p.ref || p.id.slice(-4)) + ' · ' + p.title +
          ' - ' + window.Proposals.statusLabel(p.status) + ' · v' + p.version;
        return '<option value="' + p.id + '">' +
          label.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</option>';
      }).join('');
      sel.value = activeId || '';
    }
    const blob = window.Proposals.active();
    if (!blob) return;
    const status = $('pmStatus');
    if (status && status.options.length !== window.Proposals.STATUSES.length) {
      status.innerHTML = window.Proposals.STATUSES.map((s) =>
        '<option value="' + s.id + '">' + s.label + '</option>').join('');
    }
    if (status) status.value = blob.status || 'draft';
    const upd = $('pmUpdated');
    if (upd) {
      const d = new Date(blob.updatedAt || blob.createdAt || Date.now());
      upd.value = d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) + ' ' +
        d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    }
    const meta = $('pmMeta');
    if (meta) {
      const bits = [];
      if (blob.prevId) bits.push('Version of #' + ((window.Proposals.get(blob.prevId) || {}).form || {}).propRef);
      if (blob.sentAt) bits.push('Sent ' + new Date(blob.sentAt).toLocaleDateString('en-IN'));
      if (blob.acceptedAt) bits.push('Accepted ' + new Date(blob.acceptedAt).toLocaleDateString('en-IN'));
      /* Statuses are set by hand in this workspace; nothing here is verified
         customer-side activity. Say so rather than implying tracking. */
      bits.push('Statuses are set manually in this browser');
      meta.textContent = bits.join('  •  ');
    }
    /* Created → Sent → Accepted milestone strip (stamps live on the blob) */
    const tl = $('pmTimeline');
    if (tl) {
      const fmt = (iso) => {
        const d = new Date(iso || '');
        return isNaN(d) ? '' :
          d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' });
      };
      const steps = [
        { label: 'Created', at: blob.createdAt || blob.updatedAt },
        { label: 'Sent', at: blob.sentAt },
        { label: 'Accepted', at: blob.acceptedAt }
      ];
      const lastDone = steps.reduce((acc, st, i) => (st.at ? i : acc), -1);
      tl.innerHTML = steps.map((st, i) => {
        const state = st.at ? 'done' : (i === lastDone + 1 ? 'next' : '');
        return '<div class="pm-tl-step ' + state + '"><div class="pm-tl-dot"></div>' +
          '<div class="pm-tl-label">' + st.label + '</div>' +
          '<div class="pm-tl-date">' + (fmt(st.at) || (state === 'next' ? 'pending' : '-')) + '</div></div>';
      }).join('');
    }
  }

  function resetFormToPristineDefaults() {
    forgetEditBaseline();
    document.querySelectorAll('[data-equipment-custom]').forEach((inp) => { inp.value = ''; });
    const cleanBase = Object.assign({}, pristine || {}, window.StateStore.DEFAULTS, {
      custName: '',
      custAddress: '',
      custPhone: '',
      custEmail: '',
      shareUrl: '',
      siteGeoName: '',
      siteGeoLat: '',
      siteGeoLng: '',
      nasaGhi: '',
      nasaWind: '',
      nasaElevation: '',
      nasaWindowStart: '',
      nasaWindowEnd: '',
      nasaSource: '',
      propDate: today()
    });
    window.StateStore.applyForm(cleanBase);
    window.__qsOptions = [];
    restoreObject(CONTENT, templateContent);
    restoreObject(PROJECT_IMAGES, templateProjectImages);
    window.__qsPageImages = {};
    Object.entries(templatePageImages).forEach(([id, src]) => {
      if ($(id)) $(id).src = src;
    });
    window.CustomArt?.sync();
    window.EquipmentStore?.refreshSelects?.();
    renderOptionsUI();
  }

  function loadActiveIntoUI() {
    forgetEditBaseline();
    const blob = window.Proposals.active();
    if (!blob) return;
    document.querySelectorAll('[data-equipment-custom]').forEach((inp) => { inp.value = ''; });
    const cleanDefaults = Object.assign({}, pristine || {}, window.StateStore.DEFAULTS, {
      shareUrl: '',
      siteGeoName: '',
      siteGeoLat: '',
      siteGeoLng: '',
      nasaGhi: '',
      nasaWind: '',
      nasaElevation: '',
      nasaWindowStart: '',
      nasaWindowEnd: '',
      nasaSource: ''
    });
    window.StateStore.applyForm(Object.assign(cleanDefaults, blob.form || {}));
    if (!blob.form || !blob.form.propDate) $('propDate').value = today();
    window.__qsOptions = Array.isArray(blob.options) ? blob.options : [];
    // Every proposal starts from canonical defaults, never the previous user's
    // in-memory edits. Partial/legacy proposals get only their own overrides.
    restoreObject(CONTENT, templateContent);
    restoreObject(PROJECT_IMAGES, templateProjectImages);
    window.__qsPageImages = {};
    Object.entries(templatePageImages).forEach(([id, src]) => {
      const override = blob.pageImages && blob.pageImages[id];
      if (typeof override === 'string' && override) window.__qsPageImages[id] = override;
      if ($(id)) $(id).src = window.__qsPageImages[id] || src;
    });
    /* Custom equipment artwork is not a page element - it has no template src and
       no id in the document - so the loop above never sees it. Without this the
       owner's uploaded logo/photo came back blank after reopening a proposal even
       though it was saved. Only image data URLs are accepted. */
    Object.keys(blob.pageImages || {}).forEach((id) => {
      const value = blob.pageImages[id];
      if (/^custom(ModuleLogo|InverterLogo|InverterPhoto)$/.test(id) && typeof value === 'string' && /^data:image\//.test(value)) {
        window.__qsPageImages[id] = value;
      }
    });
    window.CustomArt?.sync();
    if (typeof window.Proposals.markAccepted === 'function') {
      window.Proposals.markAccepted(blob.id);   /* this revision is now the tab's baseline */
    }
    if (blob.content) {
      /* Merge page-level overrides onto clean template defaults. */
      const incoming = upgradeProposalContent(blob.content);
      Object.keys(incoming).forEach((k) => {
        const inc = incoming[k];
        const base = CONTENT[k];
        if (inc && base && typeof inc === 'object' && typeof base === 'object' &&
            !Array.isArray(inc) && !Array.isArray(base)) {
          CONTENT[k] = Object.assign({}, base, inc);
        } else {
          CONTENT[k] = inc;
        }
      });
    }
    if (blob.projectImages) {
      Object.keys(blob.projectImages).forEach((k) => { PROJECT_IMAGES[k] = blob.projectImages[k]; });
    }
    window.EquipmentStore.refreshSelects();
    if (!blob.form || Object.keys(blob.form).every(k => k === 'propRef')) window.Proposals.saveActive(window.StateStore.collectForm(), CONTENT, PROJECT_IMAGES, window.__qsOptions, window.__qsPageImages || {});
    renderOptionsUI();
    // Rebind editor closures to the newly loaded proposal's content objects.
    if ($('advContainer')?.children.length) window.Editor.build();
    /* The cloud keeper notes what was loaded, so that only a change made from
       here on is sent - opening a quotation sends nothing. */
    try { window.CloudKeeper?.opened(); } catch (_) {}
  }

  function setCloudOpeningHold() {
    if (document.documentElement) document.documentElement.dataset.cloudOpening = '1';
    const fp = document.querySelector('.form-panel');
    if (fp) fp.dataset.cloudOpening = '1';
  }

  function clearCloudOpeningHold() {
    cloudOpenInFlight = false;
    if (document.documentElement && document.documentElement.dataset.cloudOpening) {
      delete document.documentElement.dataset.cloudOpening;
    }
    const fp = document.querySelector('.form-panel');
    if (fp && fp.dataset.cloudOpening) delete fp.dataset.cloudOpening;
  }

  function reloadActiveIntoStudio() {
    const wasCloudOpen = cloudOpenInFlight;
    clearCloudOpeningHold();
    loadActiveIntoUI();
    if (!window.__qsBooted) return;
    const activeId = window.Proposals.activeId && window.Proposals.activeId();
    if (activeId && window.WorkspacePrefs) {
      try { window.WorkspacePrefs.setLast(activeId); } catch (_) {}
    }
    if (window.Render && typeof window.Render.renderAll === 'function') {
      window.Render.renderAll();
    }
    if ($('advancedPanel')?.open && window.DocumentStudio && typeof window.DocumentStudio.refresh === 'function') {
      window.DocumentStudio.refresh();
    }
    const st = (window.Render && window.Render.lastState) || (window.Render && window.Render.readState && window.Render.readState()) || {};
    window.Bess?.syncControls?.(st);
    window.AdditionalSystems?.sync?.(st);
    window.Exporter?.updateLabel?.();
    if (wasCloudOpen) {
      const wsPrefs = currentWorkspace();
      if (typeof studioSetMode === 'function') {
        studioSetMode(wsPrefs.mode === 'all' ? 'all' : 'essentials', false);
      }
      const pdfSel = $('pdfFormat');
      if (pdfSel) {
        const targetFmt = (wsPrefs.pdfFormat && [...pdfSel.options].some((o) => o.value === wsPrefs.pdfFormat))
          ? wsPrefs.pdfFormat
          : 'full';
        if ([...pdfSel.options].some((o) => o.value === targetFmt)) {
          pdfSel.value = targetFmt;
          window.Exporter?.updateLabel?.();
        }
      }
      const panel = document.querySelector('.form-panel, .control-panel, aside.panel, #quotePanel');
      if (panel && !wsPrefs.panelScroll) panel.scrollTop = 0;
      const preview = previewScroller();
      if (preview && !wsPrefs.pageScroll && !wsPrefs.pageId) preview.scrollTop = 0;
      restoreWorkspacePosition();
      showSaveState('saved');
    }
    refreshManager();
    buildNav();
    fitPages();
  }

  function switchTo(id) {
    if (!saveNow()) { $('proposalSelect').value = window.Proposals.activeId(); return; }
    window.Proposals.setActive(id);
    window.CloudBridge?.syncActiveLocation?.();
    loadActiveIntoUI();
    window.Render.renderAll();
    refreshManager();
  }

  /* ---------- workspace position (resume on reopen) ----------
     Presentation only: which proposal, the settings mode, expanded sections and
     the reading position. Never proposal data, so a corrupt record is harmless. */
  /* The preview column scrolls on desktop; the window scrolls on mobile. */
  function previewScroller() {
    const panel = document.querySelector('.preview-panel');
    if (panel && panel.scrollHeight > panel.clientHeight + 4) return panel;
    return null;
  }
  function currentWorkspace() {
    try {
      if (!window.WorkspacePrefs) return {};
      if (cloudOpenInFlight && !cloudOpenMappedLocalId) return {};
      const id = window.Proposals.activeId && window.Proposals.activeId();
      if (cloudOpenInFlight && cloudOpenMappedLocalId && id !== cloudOpenMappedLocalId) return {};
      return id ? window.WorkspacePrefs.read(id) : {};
    } catch (e) { return {}; }
  }
  function saveWorkspace(patch) {
    try {
      if (!window.WorkspacePrefs || cloudOpenInFlight) return false;
      const id = window.Proposals.activeId && window.Proposals.activeId();
      if (!id) return false;
      const form = $('quoteForm');
      const open = form
        ? [...form.querySelectorAll('details.studio-section[open]')].map((d) => d.dataset.section).filter(Boolean)
        : [];
      const pageId = window.__qsLastPageId || null;
      const pdfSel = $('pdfFormat');
      const pdfFormat = pdfSel && !pdfSel.disabled ? pdfSel.value : null;
      const panel = document.querySelector('.form-panel, .control-panel, aside.panel, #quotePanel');
      const preview = previewScroller();
      const next = Object.assign({
        mode: form && form.classList.contains('qs-mode-essentials') ? 'essentials' : 'all',
        open,
        pageId,
        pdfFormat,
        panelScroll: panel ? Math.round(panel.scrollTop) : null,
        pageScroll: Math.round(preview ? preview.scrollTop : window.scrollY)
      }, patch || {});
      window.WorkspacePrefs.setLast(id);
      return window.WorkspacePrefs.write(id, next);
    } catch (e) { return false; }
  }
  window.__qsSaveWorkspace = saveWorkspace;

  function restoreWorkspacePosition() {
    if (cloudOpenInFlight) return;
    const prefs = currentWorkspace();
    /* Resume the chosen PDF format, but only while that report is still
       available for this proposal (the option is removed when it is not). */
    const pdfSel = $('pdfFormat');
    if (pdfSel && prefs.pdfFormat && [...pdfSel.options].some((o) => o.value === prefs.pdfFormat)) {
      pdfSel.value = prefs.pdfFormat;
      window.Exporter?.updateLabel?.();
    }
    const form = $('quoteForm');
    if (form && prefs.open && prefs.open.length) {
      form.querySelectorAll('details.studio-section').forEach((d) => {
        d.open = prefs.open.includes(d.dataset.section);
      });
    }
    const preview = previewScroller();
    if (prefs.pageId && $(prefs.pageId)) {
      const el = $(prefs.pageId);
      if (prefs.pageScroll && preview) preview.scrollTop = prefs.pageScroll;
      else if (prefs.pageScroll) window.scrollTo(0, prefs.pageScroll);
      else el.scrollIntoView({ block: 'start' });
      const chip = [...document.querySelectorAll('.nav-chip')].find((c) => c.title === (window.Render.PAGES.find((p) => p.id === prefs.pageId) || {}).title);
      if (chip) chip.classList.add('active');
    } else if (prefs.pageScroll) {
      if (preview) preview.scrollTop = prefs.pageScroll; else window.scrollTo(0, prefs.pageScroll);
    }
    const panel = document.querySelector('.form-panel, .control-panel, aside.panel, #quotePanel');
    if (panel && prefs.panelScroll) panel.scrollTop = prefs.panelScroll;
  }

  /* A reset bumps this token so a slow file read that started before the reset
     can never write its image back into the fresh proposal. */
  function uploadToken() { return window.__qsUploadToken || 0; }

  function saveNow() {
    clearTimeout(saveTimer);
    try {
      followEditDate();
      const blob = window.Proposals.saveActive(window.StateStore.collectForm(), CONTENT, PROJECT_IMAGES, window.__qsOptions || [], window.__qsPageImages || {});
      // The store tolerates quota errors; verify the actual saved blob before
      // claiming success in the workspace, including private image uploads.
      const saved = blob && window.Proposals.get(blob.id);
      const ok = !!saved && JSON.stringify(saved) === JSON.stringify(blob);
      /* Keep the cloud row in step with what was typed, so the Dashboard, any
         other device and the next customer link carry it too. The cloud keeper
         follows every save until the two copies are the same, retries, and says
         so on the label; without it (switched off) the earlier single attempt
         is made. Asked first, so the label below already knows a change is on
         its way and never reads "Saved in cloud" for one that is not. */
      try {
        if (window.CloudKeeper) window.CloudKeeper.changed();
        else window.CloudBridge?.syncIfLinked?.();
      } catch (_) {}
      showSaveState(ok ? 'saved' : 'error');
      return ok ? blob : null;
    } catch (error) { showSaveState('error'); return null; }
  }

  function creationSaved(blob) {
    if (blob && window.Proposals.get(blob.id) && window.Proposals.list().some(p => p.id === blob.id)) return true;
    showSaveState('error');
    const msg = 'Could not create the proposal in browser storage. Your current proposal is still open; export a backup before freeing storage.';
    $('statusMsg').textContent = msg;
    studioToast('Browser storage full — export a backup', 'error');
    return false;
  }

  function wireManager() {
    const sel = $('proposalSelect');
    if (!sel) return;
    sel.addEventListener('change', () => { if (sel.value) switchTo(sel.value); });

    $('pmNew').addEventListener('click', async () => {
      if ($('pmNew').disabled) return;
      if (!saveNow()) { studioToast('Could not save current proposal — browser storage full', 'error'); return; } /* keep unsaved edits if browser storage is full */
      const form = Object.assign({}, pristine);
      const company = window.__qsCompanyDefaults && window.__qsCompanyDefaults();
      if (company) Object.assign(form, company);   /* reusable branding for new proposals */
      form.propDate = today();
      form.propVersion = '1.0';
      /* Automatic customer-facing number, unique inside this workspace. */
      const sourceId = window.Proposals.activeId();
      $('pmNew').disabled = true;
      try {
        const api = window.PlatformAPI;
        const available = api && api.reserveProposalReference && await api.isAvailable();
        const user = available ? await api.currentUser() : null;
        form.propRef = user ? (await api.reserveProposalReference()).reference : window.Proposals.nextRef();
        if (window.Proposals.activeId() !== sourceId || !saveNow()) return;
      } catch (error) {
        $('statusMsg').textContent = 'Could not issue a new reference. Your current quotation is unchanged. ' + (error.message || 'Please try again.');
        studioToast(error.message || 'Could not issue a new reference', 'error');
        return;
      } finally { $('pmNew').disabled = false; }

      const b = window.Proposals.create(form);
      if (!creationSaved(b)) return;
      window.Proposals.setActive(b.id);
      window.CloudBridge?.syncActiveLocation?.();
      loadActiveIntoUI();
      window.Render.renderAll();
      refreshManager();
      studioToast('New proposal created', 'ok');
    });

    $('pmDup').addEventListener('click', async () => {
      if ($('pmDup').disabled || !saveNow()) return;
      const sourceId = window.Proposals.activeId();
      $('pmDup').disabled = true;
      try {
        let reference;
        const api = window.PlatformAPI;
        if (api?.reserveProposalReference && await api.isAvailable() && await api.currentUser()) {
          reference = (await api.reserveProposalReference()).reference;
        }
        if (window.Proposals.activeId() !== sourceId || !saveNow()) return;
        const b = window.Proposals.duplicate(sourceId, reference);
        if (creationSaved(b)) { switchTo(b.id); studioToast('Proposal duplicated', 'ok'); }
      } catch (error) {
        $('statusMsg').textContent = 'Could not duplicate this quotation. ' + error.message;
        studioToast(error.message || 'Could not duplicate proposal', 'error');
      } finally { $('pmDup').disabled = false; }
    });

    $('pmVersion').addEventListener('click', () => {
      if (!saveNow()) { studioToast('Could not save — browser storage full', 'error'); return; }
      const b = window.Proposals.saveAsVersion(window.Proposals.activeId());
      if (creationSaved(b)) { switchTo(b.id); studioToast('New version saved', 'ok'); }
    });

    $('pmDelete').addEventListener('click', async () => {
      if ($('pmDelete').disabled) return;
      const blob = window.Proposals.active();
      if (!blob) return;
      const total = window.Proposals.list().length;
      if (!confirm(total > 1
        ? 'Delete this proposal? Other proposals are not affected.'
        : 'Delete this proposal? A fresh blank proposal will be created.')) return;
      let reference;
      if (total === 1) {
        $('pmDelete').disabled = true;
        try {
          const api = window.PlatformAPI;
          if (api?.reserveProposalReference && await api.isAvailable() && await api.currentUser()) {
            reference = (await api.reserveProposalReference()).reference;
          }
          if (window.Proposals.activeId() !== blob.id || window.Proposals.list().length !== 1) return;
        } catch (error) {
          $('statusMsg').textContent = 'Could not prepare a fresh proposal. Nothing was deleted. ' + error.message;
          studioToast(error.message || 'Could not prepare a fresh proposal', 'error');
          return;
        } finally { $('pmDelete').disabled = false; }
      }
      window.Proposals.remove(blob.id);
      if (!window.Proposals.activeId()) {
        const b = window.Proposals.create(Object.assign({}, pristine,
          { propDate: today(), propRef: reference || '' }));
        window.Proposals.setActive(b.id);
      }
      window.CloudBridge?.syncActiveLocation?.();
      loadActiveIntoUI();
      window.Render.renderAll();
      refreshManager();
      studioToast('Proposal deleted', 'ok');
    });

    $('pmStatus').addEventListener('change', function () {
      if (!saveNow()) {
        this.value = window.Proposals.active()?.status || 'draft';
        studioToast('Could not save status change', 'error');
        return;
      }
      window.Proposals.setStatus(window.Proposals.activeId(), this.value);
      refreshManager();
      scheduleSave();
      const label = (this.options[this.selectedIndex] && this.options[this.selectedIndex].textContent) || this.value;
      studioToast('Status \u2192 ' + label, 'ok');
    });
  }

  /* ---------- preview scaling (mobile fit) ---------- */
  function fitPages() {
    const panel = document.querySelector('.preview-panel');
    if (!panel) return;
    const avail = panel.clientWidth - 32;
    const scale = Math.min(1, avail / 794);
    document.documentElement.style.setProperty('--page-scale', scale);
    document.querySelectorAll('.page-wrap').forEach((wrap) => {
      wrap.style.height = (1123 * scale + 8) + 'px';
    });
    window.Render?.refreshDiagramScale?.();
  }

  /* ---------- preview page navigation ---------- */
  function buildNav() {
    const nav = $('pageNav');
    if (!nav) return;
    const vis = (window.Render.lastVisible && window.Render.lastVisible.length)
      ? window.Render.lastVisible : window.Render.visiblePages(window.Render.lastState || {});
    nav.innerHTML = '';
    vis.forEach((p, i) => {
      const chipEl = document.createElement('button');
      chipEl.className = 'nav-chip';
      chipEl.type = 'button';
      chipEl.innerHTML = '<b>' + (i + 1) + '</b> ' + p.nav;
      chipEl.title = p.title;
      chipEl.addEventListener('click', () => {
        const el = $(p.id);
        window.__qsLastPageId = p.id;
        saveWorkspace();
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        nav.querySelectorAll('.nav-chip').forEach((c) => c.classList.remove('active'));
        chipEl.classList.add('active');
      });
      nav.appendChild(chipEl);
    });
    if ('IntersectionObserver' in window) {
      buildNav.io = buildNav.io || new IntersectionObserver((entries) => {
        entries.forEach((en) => {
          if (!en.isIntersecting) return;
          const idx = vis.findIndex((p) => p.id === en.target.id);
          nav.querySelectorAll('.nav-chip').forEach((c, i) => c.classList.toggle('active', i === idx));
          if (idx >= 0) window.__qsLastPageId = vis[idx].id;   /* resume hint */
        });
      }, { rootMargin: '-40% 0px -55% 0px' });
      buildNav.io.disconnect();
      window.Render.PAGES.forEach((p) => {
        const el = $(p.id);
        if (el) buildNav.io.observe(el);
      });
    }
  }

  /* ---------- form wiring ---------- */
  /* Rendering the full preview is expensive, so form activity coalesces:
     keystrokes render on a short trailing debounce, select changes render
     on the next tick. One burst of equipment updates = one render pass. */
  let pendingRender = 0, pendingFrame = 0;
  let batchUserPick = false;
  function cancelPendingRender() {
    if (pendingFrame && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pendingFrame);
      pendingFrame = 0;
    }
    if (pendingRender) {
      clearTimeout(pendingRender);
      pendingRender = 0;
    }
  }
  function scheduleRender(delay) {
    cancelPendingRender();
    pendingRender = setTimeout(() => {
      pendingRender = 0;
      window.Render.renderAll();
    }, delay);
  }
  /* Coalesce multi-event user selections (rounded dropdown picks, bank quick-fix,
     bank mode/unit actions) so controls settle synchronously in a few ms, the
     browser paints immediately, and one preview render follows right after. */
  window.__qsBatchUserPick = (fn) => {
    const prev = batchUserPick;
    batchUserPick = true;
    try { fn(); }
    finally {
      batchUserPick = prev;
      if (!prev) {
        cancelPendingRender();
        if (typeof requestAnimationFrame === 'function' && document.visibilityState !== 'hidden') {
          pendingFrame = requestAnimationFrame(() => {
            pendingFrame = 0;
            scheduleRender(0);
          });
        } else {
          scheduleRender(0);
        }
      }
    }
  };
  function wireForm() {
    const form = $('quoteForm');
    if (!form) return;
    /* Real user keystrokes render on a trailing debounce; programmatic
       events (equipment cascades, tests, harnesses) render at once. */
    const onActivity = (e, delay) => {
      if (e.target && e.target.type === 'file') return;
      if (e.isTrusted && cloudOpenInFlight) clearCloudOpeningHold();
      if (batchUserPick) { scheduleSave(e); return; }
      if (e.isTrusted) scheduleRender(delay);
      else { cancelPendingRender(); window.Render.renderAll(); }
      scheduleSave(e);
    };
    form.addEventListener('input', (e) => onActivity(e, 120));
    form.addEventListener('change', (e) => onActivity(e, 0));

    document.querySelectorAll('input[data-photo]').forEach((input) => {
      input.addEventListener('change', function (e) {
        const file = e.target.files[0];
        if (!file) return;
        const owner = window.Proposals.activeId();
        const token = uploadToken();
        const reader = new FileReader();
        reader.onload = function (ev) {
          if (window.Proposals.activeId() !== owner || token !== uploadToken()) return;
          const img = $(input.dataset.photo);
          if (img) {
            img.src = ev.target.result;
            window.__qsPageImages[input.dataset.photo] = ev.target.result;
            window.Render.renderAll(); scheduleSave();
          }
        };
        reader.readAsDataURL(file);
      });
    });

    /* ----- Save now: same path as autosave, but immediate and explicit ----- */
    function saveNowFromMenu() {
      const blob = saveNow();
      const clock = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const keeper = window.CloudKeeper;
      if (blob && keeper && typeof keeper.save === 'function') {
        /* Signed in: "save" means the cloud workspace, not only this browser. A
           quotation that was never there is stored there now; one that is, is
           brought up to date. */
        if (keeper.canSave()) $('statusMsg').textContent = 'Saving to your cloud workspace\u2026';
        keeper.save().then((result) => {
          if (result && result.where === 'cloud') {
            $('statusMsg').textContent = 'Saved to your cloud workspace at ' + clock() + '. It opens the same from the Dashboard and on any other device.';
            studioToast('Saved to cloud', 'ok');
          } else if (result && result.where === 'local-only') {
            $('statusMsg').textContent = 'Saved in this browser at '
              + clock()
              + '. Export a backup for a portable copy.';
            studioToast('Saved in this browser', 'ok');
          } else {
            $('statusMsg').textContent = 'Saved in this browser at ' + clock() + ', but not in the cloud yet'
              + (result && result.error ? ': ' + result.error : '.') + ' It is sent again by itself.';
            studioToast('Saved in this browser \u2014 not in the cloud yet', 'error');
          }
          refreshManager(false);
        }).catch(() => {});
      } else if (blob) {
        $('statusMsg').textContent = 'Saved in this browser at '
          + clock()
          + '. Export a backup for a portable copy.';
        studioToast('Saved in this browser', 'ok');
      } else {
        $('statusMsg').textContent = 'Could not save to this browser\u2019s storage. Your work is still open - use Export backup now.';
        studioToast('Could not save — browser storage full', 'error');
      }
      refreshManager(false);
    }
    if ($('saveNowBtn')) $('saveNowBtn').addEventListener('click', saveNowFromMenu);

    /* ----- Site location resolve: geocode + NASA resource (Excel-style flow) -----
       Generation is the Excel workbook's own formula, so the quotation and the
       workbook answer the same number for the same site:

         E (kWh/kWp/yr) = GHI (kWh/m²/yr) × PR,  PR = 0.828

       0.828 is the workbook's loss stack, not a round guess — 100 − 17.2 %:
       2 mismatch, 8 temperature, 3 soiling, 1.42 DC, 0.96 AC, 2.5 inverter,
       0 transformer, 0.5 auxiliary. Defined here and in site-estimate.js. */
    const GEO_PR = (window.SiteEstimate && window.SiteEstimate.DEFAULT_PR) || 0.828;
    let lastGeoQuery = '';
    async function resolveSiteLocation(explicit) {
      const btn = $('siteFetchBtn'), status = $('siteFetchStatus'), qEl = $('custAddress');
      if (!btn || !status || !qEl) return;
      const q = qEl.value.trim();
      const looksLikeLinkOrCoords = /^https?:\/\//.test(q) || /^-?\d/.test(q);
      if (!q) {
        status.textContent = 'Type the customer address first - the location is fetched from it.';
        if (explicit) studioToast('Type the customer address first', 'error');
        return;
      }
      btn.disabled = true;
      status.textContent = 'Resolving location…';
      try {
        const res = await fetch('/api/site/resolve?q=' + encodeURIComponent(q), { credentials: 'include' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) throw new Error(data.error || ('Resolve failed (' + res.status + ')'));
        const lat = Number(data.lat), lng = Number(data.lng);
        lastGeoQuery = q;
        window.StateStore.applyForm({
          latitudeDeg: String(Math.round(lat * 100) / 100),
          siteGeoName: String(data.displayName || ''),
          siteGeoLat: String(lat),
          siteGeoLng: String(lng)
        });
        /* A pasted link or coordinate is not a readable address for the cover
           page, so replace it with the resolved place name after a successful
           fetch. A typed address is left exactly as the dealer wrote it. */
        if (looksLikeLinkOrCoords && data.displayName) {
          window.StateStore.applyForm({ custAddress: String(data.displayName) });
          qEl.value = String(data.displayName);
          lastGeoQuery = String(data.displayName);
        }
        scheduleSave();
        status.textContent = data.displayName + ' · ' + Number(lat).toFixed(2) + '°N ' + Number(lng).toFixed(2) + '°E (' + data.source + (data.cached ? ', cached' : '') + '). Latitude set. Fetching NASA data…';
        const rres = await fetch('/api/site/resource?lat=' + encodeURIComponent(lat) + '&lng=' + encodeURIComponent(lng), { credentials: 'include' });
        const rdata = await rres.json().catch(() => ({}));
        if (!rres.ok || !rdata.ok) throw new Error(rdata.error || ('NASA fetch failed (' + rres.status + ')'));
        window.StateStore.applyForm({
          nasaGhi: String(rdata.ghiAnnualKwhM2),
          nasaWind: rdata.windMeanMs == null ? '' : String(rdata.windMeanMs),
          nasaElevation: rdata.elevationM == null ? '' : String(rdata.elevationM),
          nasaWindowStart: String(rdata.windowStart || ''),
          nasaWindowEnd: String(rdata.windowEnd || ''),
          nasaSource: String(rdata.source || '')
        });
        scheduleSave();
        /* APPLIED, not suggested. The address is the only input a dealer gives;
           a factor left one click short silently mis-states generation, and so
           every saving, payback and CO₂ figure downstream of it. */
        const suggest = Math.round(rdata.ghiAnnualKwhM2 * GEO_PR);
        window.StateStore.applyForm({ genFactor: String(suggest) });
        window.Render.renderAll();
        scheduleSave();
        status.textContent = '';
        status.append('NASA POWER ' + rdata.ghiAnnualKwhM2 + ' kWh/m²/yr GHI × PR ' + GEO_PR +
          ' = ' + suggest + ' kWh/kWp/yr (applied)' +
          (rdata.windMeanMs == null ? '' : ' · mean wind ' + rdata.windMeanMs + ' m/s') +
          ' · window ' + rdata.windowStart + ' → ' + rdata.windowEnd + '. ');
        /* Tariff is NOT applied silently: what a unit is worth depends on the
           bill the customer actually pays, so the dealer confirms the slab.
           The ladder comes from the published MSEDCL FY 2026-27 schedule
           (assets/js/tariff-model.js), matched to system capacity / monthly bill. */
        const tm = window.TariffModel;
        const cType = $('customerType') ? $('customerType').value : 'residential';
        const capKw = $('capacity') ? parseFloat($('capacity').value) : NaN;
        const mBill = $('monthlyBill') ? parseFloat($('monthlyBill').value) : NaN;
        const preset = tm && tm.suggestFor
          ? tm.suggestFor(cType, { capacityKw: capKw, monthlyBill: mBill, genFactor: suggest })
          : null;
        if (preset) {
          const allPresets = tm.presets ? tm.presets(cType, capKw) : [preset];
          status.append('Tariff (' + tm.FY + '): ');
          let activePreset = preset;
          if (allPresets.length > 1) {
            const sel = document.createElement('select');
            sel.setAttribute('aria-label', 'MSEDCL tariff slab');
            sel.style.cssText = 'font:inherit;font-size:11.5px;padding:2px 6px;margin:0 6px 0 2px;border-radius:5px;border:1px solid #cbd5e1;background:#fff;color:#1e293b;max-width:100%;';
            allPresets.forEach((p, idx) => {
              const opt = document.createElement('option');
              opt.value = String(idx);
              opt.textContent = p.label + ' (₹' + p.value + '/u)';
              if (Math.abs(p.value - preset.value) < 0.005) opt.selected = true;
              sel.appendChild(opt);
            });
            status.append(sel);
            const applyTariff = document.createElement('button');
            applyTariff.type = 'button';
            applyTariff.className = 'link-btn';
            applyTariff.textContent = 'Apply ₹' + activePreset.value + '/unit';
            sel.addEventListener('change', (ev) => {
              ev.stopPropagation();
              const picked = allPresets[Number(sel.value)] || preset;
              activePreset = picked;
              applyTariff.textContent = 'Apply ₹' + picked.value + '/unit';
            });
            applyTariff.addEventListener('click', () => {
              window.StateStore.applyForm({ tariff: String(activePreset.value) });
              window.Render.renderAll();
              scheduleSave();
              status.textContent = 'Tariff set to ₹' + activePreset.value + '/unit — ' + activePreset.label + ' (' + activePreset.source + ').' +
                (preset.gridSupportNote ? ' Note: ' + preset.gridSupportNote + '.' : '');
              studioToast('Tariff updated to ₹' + activePreset.value + '/unit', 'ok');
            });
            status.append(applyTariff);
          } else {
            status.append(preset.label + '. ');
            const applyTariff = document.createElement('button');
            applyTariff.type = 'button';
            applyTariff.className = 'link-btn';
            applyTariff.textContent = 'Apply ₹' + preset.value + '/unit';
            applyTariff.addEventListener('click', () => {
              window.StateStore.applyForm({ tariff: String(preset.value) });
              window.Render.renderAll();
              scheduleSave();
              status.textContent = 'Tariff set to ₹' + preset.value + '/unit — ' + preset.label + ' (' + preset.source + ').' +
                (preset.gridSupportNote ? ' Note: ' + preset.gridSupportNote + '.' : '');
              studioToast('Tariff updated to ₹' + preset.value + '/unit', 'ok');
            });
            status.append(applyTariff);
          }
          if (preset.gridSupportNote) {
            status.append(' (' + preset.gridSupportNote + '.)');
          }
        }
        if (explicit) studioToast('Site solar data fetched', 'ok');
      } catch (e) {
        const msg = e && e.message ? e.message : 'Resolve failed';
        status.textContent = msg;
        if (explicit) studioToast(msg, 'error');
      } finally {
        btn.disabled = false;
      }
    }
    if ($('siteFetchBtn')) $('siteFetchBtn').addEventListener('click', () => resolveSiteLocation(true));
    /* Minimum input: leaving the address field with a changed address fetches
       automatically, so the location never has to be typed twice. */
    if ($('custAddress')) {
      $('custAddress').addEventListener('change', () => {
        const q = ($('custAddress').value || '').trim();
        if (q && q !== lastGeoQuery) resolveSiteLocation(false);
      });
    }
    (function restoreSiteStatus() {
      const status = $('siteFetchStatus');
      if (!status) return;
      const ghi = ($('nasaGhi') && $('nasaGhi').value) || '';
      const name = ($('siteGeoName') && $('siteGeoName').value) || '';
      if (ghi) {
        const wind = ($('nasaWind') && $('nasaWind').value) || '';
        status.textContent = 'Site data on file' + (name ? ': ' + name : '') + ' · NASA POWER ' + ghi +
          ' kWh/m²/yr GHI' + (wind ? ' · wind ' + wind + ' m/s' : '') + '.';
      } else if (name) {
        status.textContent = 'Location on file: ' + name + ' (NASA data not fetched).';
      }
    })();
    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && String(event.key).toLowerCase() === 's') {
        event.preventDefault();          /* never open the browser's Save Page dialog */
        saveNowFromMenu();
      }
    });

    /* ----- Reset current proposal: complete, and only after confirmation ----- */
    function resetCurrentProposal() {
      const before = JSON.stringify({ form: window.StateStore.collectForm(),
        content: window.CONTENT, options: window.__qsOptions || [], images: window.__qsPageImages || {} });
      try {
        window.StateStore.applyForm(Object.assign({}, pristine, { propDate: today(), propRef: $('propRef').value || window.Proposals.nextRef() }));
        restoreObject(CONTENT, templateContent);
        restoreObject(PROJECT_IMAGES, templateProjectImages);
        window.__qsOptions = [];
        window.__qsPendingOptionName = '';
        window.__qsUploadToken = uploadToken() + 1;   /* void in-flight uploads */
        window.__qsPageImages = {};
        document.querySelectorAll('input[data-photo]').forEach((input) => {
          const img = $(input.dataset.photo);
          if (img && templatePageImages[input.dataset.photo]) img.src = templatePageImages[input.dataset.photo];
          input.value = '';
        });
        ['importFile', 'up_cover', 'up_about', 'up_solution', 'up_projects',
         'up_epc', 'up_warranty', 'up_quality', 'up_contact', 'up_tracking'].forEach((id) => {
          const el = $(id); if (el) el.value = '';
        });
        const blob = window.Proposals.saveActive(window.StateStore.collectForm(), CONTENT,
          PROJECT_IMAGES, window.__qsOptions || [], window.__qsPageImages || {});
        if (!blob || !window.Proposals.get(blob.id)) throw new Error('storage');
        /* Status and any hand-recorded acknowledgement return to Draft. */
        if (blob && typeof window.Proposals.resetToDraft === 'function') window.Proposals.resetToDraft(blob.id);
        else if (blob && typeof window.Proposals.setStatus === 'function') window.Proposals.setStatus(blob.id, 'draft');
        /* The remembered reading position belongs to the old content. */
        if (window.WorkspacePrefs && blob) window.WorkspacePrefs.write(blob.id, { pageId: null, pageScroll: 0, panelScroll: 0 });
        window.Render.renderAll();
        refreshManager(false);
        $('statusMsg').textContent = 'This proposal was reset to the template defaults. Other proposals, earlier versions and the shared equipment library were not touched.';
        studioToast('Proposal reset to template defaults', 'ok');
      } catch (error) {
        /* Storage failed: put the working content back rather than losing it. */
        const snapshot = JSON.parse(before);
        window.StateStore.applyForm(snapshot.form);
        restoreObject(CONTENT, JSON.stringify(snapshot.content));
        window.__qsOptions = snapshot.options;
        window.__qsPageImages = snapshot.images;
        /* Put the pictures back on the pages too, not just in memory. */
        Object.entries(templatePageImages).forEach(([id, src]) => {
          const img = $(id);
          if (img) img.src = (snapshot.images && snapshot.images[id]) || src;
        });
        window.Render.renderAll();
        refreshManager(false);
        showSaveState('error');
        $('statusMsg').textContent = 'The reset could not be saved to this browser\u2019s storage, so nothing was cleared. Export a backup first.';
        studioToast('Reset failed — browser storage full', 'error');
      }
    }
    const RESET_QUESTION = 'Reset this proposal to the template defaults?\n\n'
      + 'This clears this proposal\u2019s inputs, edited brochure text, uploaded page images, '
      + 'comparison options, battery and additional-system settings, and returns its status to Draft.\n\n'
      + 'Other proposals, earlier versions and the shared equipment library are NOT affected.';
    $('resetBtn').addEventListener('click', () => {
      if (confirm(RESET_QUESTION)) resetCurrentProposal();
    });

    /* ----- reusable company defaults (this browser only) ----- */
    const COMPANY_FIELDS = ['companyName', 'companyTagline', 'companyPhone', 'companyEmail',
      'companyAddress', 'companyWebsite', 'prepName', 'statYears', 'statProjects', 'statCapacity'];
    function savedCompanyDefaults() {
      try {
        const raw = localStorage.getItem(COMPANY_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : null;
      } catch (e) { return null; }
    }
    if ($('companyDefaultSave')) $('companyDefaultSave').addEventListener('click', () => {
      const values = {};
      COMPANY_FIELDS.forEach((id) => { if ($(id)) values[id] = $(id).value; });
      let ok = false;
      try { localStorage.setItem(COMPANY_KEY, JSON.stringify(values)); ok = true; } catch (e) { ok = false; }
      $('companyDefaultStatus').textContent = ok
        ? 'Saved. New proposals in this browser start with these company details (this browser only - it is not shared with other devices or people).'
        : 'Could not save these defaults: browser storage is full. They are still used for this proposal.';
      studioToast(ok ? 'Company defaults saved' : 'Could not save defaults — browser storage full', ok ? 'ok' : 'error');
    });
    if ($('companyDefaultClear')) $('companyDefaultClear').addEventListener('click', () => {
      try { localStorage.removeItem(COMPANY_KEY); } catch (e) {}
      $('companyDefaultStatus').textContent = 'Saved company defaults cleared. The current proposal keeps its details.';
      studioToast('Company defaults cleared', 'ok');
    });
    window.__qsCompanyDefaults = savedCompanyDefaults;
    $('exportBtn').addEventListener('click', () => {
      const saved = !!saveNow();
      window.StateStore.exportFile();   /* exports live values, so nothing is lost here */
      $('statusMsg').textContent = saved
        ? 'Backup file for this proposal downloaded. It contains what is on screen right now, including anything that failed to autosave.'
        : 'Autosave could not write to this browser, so the backup file contains what is on screen right now - keep that file.';
      studioToast(saved ? 'Backup file downloaded' : 'Backup downloaded (browser storage full)', 'ok');
    });
    $('importFile').addEventListener('change', async function () {
      const input = this;
      const f = input.files[0];
      if (!f) return;
      try {
        if (!saveNow()) throw new Error('storage');
        const created = await window.StateStore.importFile(f);
        loadActiveIntoUI();
        window.Render.renderAll();
        refreshManager();
        window.__qsUploadToken = uploadToken() + 1;  /* drop stale pending uploads */
        if (typeof window.Proposals.markAccepted === 'function') window.Proposals.markAccepted(created.id);
        const importedName = (created.form && created.form.custName) || 'proposal';
        $('statusMsg').textContent = 'Imported "' + importedName
          + '" as a new draft. Your previous proposal is still saved and was not changed.';
        studioToast('Imported "' + importedName + '" as a draft', 'ok');
      } catch (err) {
        const message = String((err && err.message) || '');
        if (message === 'storage' || /storage/i.test(message)) {
          $('statusMsg').textContent = 'Import failed: this browser is out of storage for another proposal. Your current proposal is unchanged - free some space or export a backup first.';
          studioToast('Import failed — browser storage full', 'error');
        } else if (/JSON|Unexpected|proposal file|Not a proposal/i.test(message)) {
          $('statusMsg').textContent = 'That file is not a Quotation Studio backup (.json). Nothing was imported and your current proposal is unchanged.';
          studioToast('Not a valid Quotation Studio backup (.json)', 'error');
        } else {
          $('statusMsg').textContent = 'Import failed (' + message + '). Nothing was imported and your current proposal is unchanged.';
          studioToast('Import failed' + (message ? ': ' + message : ''), 'error');
        }
      } finally {
        input.value = '';   /* allow choosing the same file again */
      }
    });
  }

  /* ---------- boot ---------- */
  function boot() {
    if (window.__qsBooted) return; /* idempotent - harnesses may fire DOMContentLoaded twice */
    window.__qsBooted = true;
    templatePageImages = Object.fromEntries([...document.querySelectorAll('input[data-photo]')]
      .map(input => [input.dataset.photo, $(input.dataset.photo)?.getAttribute('src') || '']));
    window.Bess.wire();
    window.AdditionalSystems.wire();
    pristine = window.StateStore.collectForm();       /* HTML defaults */
    /* Boot-time brochure text, so 'Reset current proposal' can restore it. */

    if (!pristine.propDate) {
      $('propDate').value = today();
      pristine.propDate = $('propDate').value;
    }
    const bootParams = new URLSearchParams(location.search);
    let requestedCloudId = String(bootParams.get('cloud') || '').trim();
    if (!requestedCloudId) {
      try { requestedCloudId = String(sessionStorage.getItem('qs.cloudOpenId') || '').trim(); } catch (_) {}
    }
    const openingCloud = !!requestedCloudId;
    const openingNewBlank = !openingCloud && bootParams.get('new') === '1';
    const autoDownloadDrive = bootParams.get('autoDownloadDrive') === '1';
    let mappedLocalForCloud = null;
    if (openingCloud) {
      try {
        const cmap = Object.assign(
          {},
          JSON.parse(localStorage.getItem('qs.cloudMap.v1') || '{}') || {},
          JSON.parse(localStorage.getItem('qstudio.cloudMap') || '{}') || {}
        );
        const hit = Object.keys(cmap).find((lid) => cmap[lid] === requestedCloudId);
        if (hit && window.Proposals.get(hit)) mappedLocalForCloud = hit;
      } catch (_) {}
    }
    const hadLocalProposals = window.Proposals.list().length > 0;
    window.Proposals.init({deferCreate:openingCloud && !openingNewBlank}); // Do not invent a local draft while a cloud quote loads.
    if (openingNewBlank) {
      clearCloudOpeningHold();
      try {
        bootParams.delete('new');
        const qsRest = bootParams.toString();
        history.replaceState(null, '', location.pathname + (qsRest ? '?' + qsRest : '') + location.hash);
      } catch (_) {}
      const freshForm = Object.assign({}, pristine);
      try {
        const rawCo = localStorage.getItem(COMPANY_KEY);
        const co = rawCo ? JSON.parse(rawCo) : null;
        if (co && typeof co === 'object' && !Array.isArray(co)) Object.assign(freshForm, co);
      } catch (_) {}
      freshForm.custName = '';
      freshForm.custAddress = '';
      freshForm.custPhone = '';
      freshForm.custEmail = '';
      freshForm.shareUrl = '';
      freshForm.propDate = today();
      freshForm.propVersion = '1.0';
      freshForm.propRef = '';
      const freshBlob = window.Proposals.create(freshForm);
      if (freshBlob) {
        window.Proposals.setActive(freshBlob.id);
        window.__qsFreshLocalId = freshBlob.id;
        if (window.WorkspacePrefs) {
          try { window.WorkspacePrefs.setLast(freshBlob.id); } catch (_) {}
        }
      }
      loadActiveIntoUI();
    } else if (openingCloud) {
      cloudOpenInFlight = true;
      cloudOpenMappedLocalId = mappedLocalForCloud;
      let seededFromDashboard = false;
      try {
        const rawSeed = sessionStorage.getItem('qs.cloudOpenSeed');
        if (rawSeed) {
          sessionStorage.removeItem('qs.cloudOpenSeed');
          const seed = JSON.parse(rawSeed);
          if (seed && seed.id === requestedCloudId && seed.form && typeof seed.form === 'object') {
            resetFormToPristineDefaults();
            const seedForm = Object.assign({}, pristine || {});
            try {
              const rawCo = localStorage.getItem(COMPANY_KEY);
              const co = rawCo ? JSON.parse(rawCo) : null;
              if (co && typeof co === 'object' && !Array.isArray(co)) Object.assign(seedForm, co);
            } catch (_) {}
            Object.assign(seedForm, {
              custName: '',
              custAddress: '',
              custPhone: '',
              custEmail: '',
              shareUrl: '',
              propDate: today(),
              propVersion: '1.0'
            }, seed.form);
            if (!seedForm.propRef && seed.ref) seedForm.propRef = seed.ref;
            window.StateStore.applyForm(seedForm);
            if (seed.content && typeof seed.content === 'object') {
              restoreObject(CONTENT, templateContent);
              const seededContent = upgradeProposalContent(seed.content);
              Object.keys(seededContent).forEach((k) => {
                const inc = seededContent[k];
                const base = CONTENT[k];
                if (inc && base && typeof inc === 'object' && typeof base === 'object' &&
                    !Array.isArray(inc) && !Array.isArray(base)) {
                  CONTENT[k] = Object.assign({}, base, inc);
                } else {
                  CONTENT[k] = inc;
                }
              });
            }
            seededFromDashboard = true;
          }
        }
      } catch (_) {}
      if (!seededFromDashboard) {
        if (mappedLocalForCloud) {
          window.Proposals.setActive(mappedLocalForCloud);
          if (window.WorkspacePrefs) {
            try { window.WorkspacePrefs.setLast(mappedLocalForCloud); } catch (_) {}
          }
          loadActiveIntoUI();
        } else {
          /* Never load an unrelated previous local quotation while the requested cloud quotation is opening. */
          try { sessionStorage.removeItem('qstudio.tabActiveId'); } catch (_) {}
          try { localStorage.removeItem('qstudio.activeId'); } catch (_) {}
          resetFormToPristineDefaults();
        }
        const chipEl = $('cloudChip');
        if (chipEl) {
          chipEl.dataset.state = 'sync';
          chipEl.textContent = 'Opening quotation…';
        }
        setCloudOpeningHold();
        const started = Date.now();
        const pollHold = setInterval(() => {
          const fp = document.querySelector('.form-panel');
          if (!cloudOpenInFlight || (!fp?.dataset.cloudOpening && !document.documentElement?.dataset.cloudOpening)) {
            clearInterval(pollHold);
            return;
          }
          const chipTxt = ($('cloudChip') && $('cloudChip').textContent) || '';
          const statusTxt = ($('statusMsg') && $('statusMsg').textContent) || '';
          if (
            chipTxt === 'Browser only' ||
            chipTxt === 'Sign in on Dashboard' ||
            chipTxt === 'Cloud error' ||
            statusTxt.indexOf('Opened from cloud') === 0 ||
            statusTxt.indexOf('Sign in on the Dashboard') !== -1 ||
            Date.now() - started > 2200
          ) {
            clearCloudOpeningHold();
            clearInterval(pollHold);
          }
        }, 35);
      } else {
        if (document.documentElement && document.documentElement.dataset.cloudOpening) {
          delete document.documentElement.dataset.cloudOpening;
        }
        const fp = document.querySelector('.form-panel');
        if (fp && fp.dataset.cloudOpening) delete fp.dataset.cloudOpening;
        setTimeout(() => { if (cloudOpenInFlight) cloudOpenInFlight = false; }, 2500);
      }
    } else {
      clearCloudOpeningHold();
      if (!hadLocalProposals && window.Proposals.active()?.autoAssignedRef) window.__qsFreshLocalId = window.Proposals.activeId();
      /* Resume the proposal last open in this browser, when it still exists.
         A stale or unreadable preference only falls back to the first proposal -
         it never touches proposal data. */
      if (window.WorkspacePrefs) {
        try {
          const want = window.WorkspacePrefs.last();
          if (want && window.Proposals.get(want) && window.Proposals.activeId() !== want) {
            window.Proposals.setActive(want);
          }
          if (window.Proposals.activeId()) window.WorkspacePrefs.setLast(window.Proposals.activeId());
        } catch (e) {}
      }
      loadActiveIntoUI();                                /* apply saved proposal if any */
    }
    window.EquipmentStore.wire();
    window.EquipmentStore.refreshSelects();
    /* The custom-artwork zones are wired here rather than in equipment.js, so a
       page that has no such zone (the document studio, the share view) costs
       nothing, and the zones that do exist are live before the first render. */
    window.CustomArt?.wire();
    wireForm();
    wireCloudSaveToast();

    wireManager();
    wireOptions();
    wireShare();
    try {
      const rawFlash = sessionStorage.getItem('qs.flashToast');
      if (rawFlash) {
        sessionStorage.removeItem('qs.flashToast');
        const flash = JSON.parse(rawFlash);
        if (flash && flash.msg) setTimeout(() => studioToast(flash.msg, flash.kind), 180);
      }
    } catch (_) {}
    const form = $('quoteForm');
    const MODE_KEY = 'qstudio.formMode'; /* legacy global UI preference only */
    const setMode = (mode, remember = true) => {
      if (!form) return;
      const all = mode === 'all';
      form.classList.toggle('qs-mode-essentials', !all);
      const bE = $('modeEss'), bA = $('modeAll');
      if (bE) { bE.classList.toggle('active', !all); bE.setAttribute('aria-pressed', String(!all)); }
      if (bA) { bA.classList.toggle('active', all); bA.setAttribute('aria-pressed', String(all)); }
      document.dispatchEvent(new CustomEvent('qs:mode', {detail: {all}}));
      if (remember) {
        try { localStorage.setItem(MODE_KEY, all ? 'all' : 'essentials'); } catch (e) {}
        /* The section layout is remembered per proposal (spec item 2). */
        saveWorkspace();
      }
    };
    studioSetMode = setMode;
    $('modeEss') && $('modeEss').addEventListener('click', () => setMode('essentials'));
    $('modeAll') && $('modeAll').addEventListener('click', () => setMode('all'));
    let savedMode = 'essentials';
    try { savedMode = localStorage.getItem(MODE_KEY) || 'essentials'; } catch (e) {}
    {
      const wsPrefs = currentWorkspace();
      const initialMode = (openingCloud || openingNewBlank)
        ? (wsPrefs.mode === 'all' ? 'all' : 'essentials')
        : (wsPrefs.mode || (savedMode === 'all' ? 'all' : 'essentials'));
      setMode(initialMode, false);
    }

    /* 1-Click Quick Presets for Rapid Solar Quotations */
    const PRESETS = {
      '3kw': {
        capacity: '3', customerType: 'residential', costPerWp: '62',
        tariff: '8.5', moduleWattage: '545', moduleMake: 'Premier Energies',
        moduleTech: 'Mono PERC DCR', inverterKw: '3', inverterMake: 'Growatt'
      },
      '5kw': {
        capacity: '5', customerType: 'residential', costPerWp: '58',
        tariff: '9.2', moduleWattage: '550', moduleMake: 'Waaree Energies',
        moduleTech: 'Bifacial TopCon', inverterKw: '5', inverterMake: 'Deye'
      },
      '25kw': {
        capacity: '25', customerType: 'commercial', costPerWp: '48',
        tariff: '12.5', moduleWattage: '550', moduleMake: 'Adani Solar',
        moduleTech: 'Bifacial Mono PERC', inverterKw: '25', inverterMake: 'Sungrow'
      },
      /* ₹45/Wp is the floor of the non-subsidy band (assets/js/rate-model.js,
         100 kWp). A preset is a curated offer, but no offer may sit below the
         band - this one was ₹42, i.e. ₹3,26,700 under the floor on a 100 kW job. */
      '100kw': {
        capacity: '100', customerType: 'industrial', costPerWp: '45',
        tariff: '14.0', moduleWattage: '550', moduleMake: 'Goldi Solar',
        moduleTech: 'TopCon Bifacial', inverterKw: '100', inverterMake: 'Sungrow'
      }
    };
    document.querySelectorAll('.qp-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = PRESETS[btn.dataset.preset];
        if (!p) return;
        if (!confirm('Apply this indicative preset? It replaces system/pricing assumptions and clears previous BOM, financing, subsidy override and design report links. Customer details and saved options are kept. Verify equipment and prices before sending.')) return;
        const resetDesign = {
          genFactor: '1460', gstPercent: '8.9', escalation: '4', degradation: '0.5',
          subsidyOverride: '', arkaUrl: '', pvsystUrl: '',
          bomModules: '', bomInverter: '', bomStructure: '', bomBos: '', bomInstall: '', bomLiaison: '',
          loanAmt: '', loanRate: '', loanYears: '', moduleLengthMm: '', moduleWidthMm: ''
        };
        /* Never sell below the absolute floor (Rs 45/Wp), whatever a preset says.
           The model owns that number, so a future edit here cannot re-introduce
           a Rs 42 offer. A preset may still undercut the band's own floor - they
           are curated offers - but never the absolute one. */
        const rate = window.RateModel
          ? String(Math.max(parseFloat(p.costPerWp) || 0, window.RateModel.absoluteFloor))
          : p.costPerWp;
        window.StateStore.applyForm(Object.assign({}, resetDesign, p, { costPerWp: rate }));
        window.Render.renderAll();
        scheduleSave();
      });
    });

    refreshManager();
    window.Editor.build();
    window.Render.renderAll();
    window.Exporter.wire();
    installJsPdfDriveHook();
    setTimeout(refreshDriveFolderLink, 450);
    buildNav();
    fitPages();
    if (!openingCloud) saveNow(); /* Do not create an unrelated draft or dirty clean cloud cache during cloud loading. */
    document.addEventListener('qs:rendered', buildNav);

    if (autoDownloadDrive && requestedCloudId) {
      (async () => {
        const startedAt = Date.now();
        while (Date.now() - startedAt < 18000) {
          const activeLoc = window.Proposals?.activeId?.();
          const linkedCloud = activeLoc ? window.CloudBridge?.cloudIdFor?.(activeLoc) : '';
          if (!window.CloudBridge?.isOpening?.() && linkedCloud === requestedCloudId && window.Proposals?.active?.()) break;
          await new Promise((r) => setTimeout(r, 120));
        }
        try { if (document.fonts && document.fonts.ready) await document.fonts.ready; } catch (_) {}
        reloadActiveIntoStudio();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        await new Promise((r) => setTimeout(r, 250));
        let ok = false;
        let errText = '';
        let driveRes = null;
        let finalFileName = buildProposalPdfFileName(window.Render?.lastState || window.StateStore?.collectForm?.() || {});
        try {
          try { await window.CloudBridge?.ensureShareLink?.(); } catch (_) {}
          window.Render?.renderAll?.();
          await new Promise((r) => setTimeout(r, 150));
          installJsPdfDriveHook();
          driveSyncContext.suppressBrowserDownload = false;
          driveSyncContext.forceCanonicalName = true;
          driveSyncContext.explicitCloudId = requestedCloudId;
          driveSyncContext.lastPromise = null;
          finalFileName = buildProposalPdfFileName(window.Render?.lastState || window.StateStore?.collectForm?.() || {});
          await window.Exporter.exportPdf(() => {}, { format: 'full' });
          driveRes = driveSyncContext.lastPromise ? await driveSyncContext.lastPromise : null;
          ok = true;
        } catch (err) {
          errText = (err && err.message) || 'Could not export quotation PDF.';
        } finally {
          driveSyncContext.forceCanonicalName = false;
          driveSyncContext.explicitCloudId = '';
        }
        try {
          if (window.parent && window.parent !== window) {
            window.parent.postMessage({
              type: 'qs-drive-download-complete',
              proposalId: requestedCloudId,
              ok,
              fileName: (driveRes && driveRes.fileName) || finalFileName,
              driveSync: driveRes,
              error: errText
            }, location.origin);
          }
        } catch (_) {}
      })();
    }

    /* Resume the reading position, but never yank the viewport once the user
       has started working in this tab. */
    let userTookOver = false;
    const markTookOver = () => { userTookOver = true; };
    ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach((type) =>
      document.addEventListener(type, markTookOver, { passive: true, once: true }));
    window.__qsRestoreWorkspace = () => {
      if (userTookOver) return false;
      restoreWorkspacePosition();
      return true;
    };
    setTimeout(() => { if (!userTookOver) restoreWorkspacePosition(); }, 0);

    /* Remember the section layout, the reading position, and flush any pending
       edits when the tab is hidden or closed. */
    document.addEventListener('toggle', () => { if (!userTookOver) saveWorkspace(); }, true);
    let wsTimer = null;
    const rememberPosition = () => {
      const preview = previewScroller();
      const anchor = 140;
      const powerHost = $('pdfFormat')?.value === 'power' ? $('studioPowerPreview') : null;
      const pages = powerHost
        ? [...powerHost.querySelectorAll(':scope > .power-preview-wrap > .page')].map((el) => ({ id: el.id, el }))
        : ((window.Render.lastVisible && window.Render.lastVisible.length) ? window.Render.lastVisible : window.Render.PAGES);
      let current = null;
      pages.forEach((page) => {
        const el = page.el || $(page.id);
        if (el && el.getBoundingClientRect().top <= anchor) current = page.id;
      });
      if (current) window.__qsLastPageId = current;
      clearTimeout(wsTimer);
      wsTimer = setTimeout(saveWorkspace, 250);
      void preview;
    };
    /* Scroll events do not bubble, so listen in the capture phase to catch the
       preview column as well as the window on small screens. */
    document.addEventListener('scroll', rememberPosition, { capture: true, passive: true });
    window.addEventListener('scroll', rememberPosition, { passive: true });
    $('pdfFormat') && $('pdfFormat').addEventListener('change', () => saveWorkspace());
    const flushBeforeHide = () => {
      if (!window.Proposals.active() && window.CloudBridge?.isOpening?.()) return;
      saveNow();
      saveWorkspace();
      /* The last change also goes to the cloud in a request the browser
         completes after this page is gone (closing the tab, opening the Dashboard). */
      try { window.CloudKeeper?.leaving(); } catch (_) {}
    };
    window.addEventListener('pagehide', flushBeforeHide);
    /* Another tab saved a newer revision of this proposal: keep this tab's work
       and warn, rather than overwriting what the other tab wrote. */
    window.addEventListener('qs:saveconflict', () => {
      showSaveState('error');
      $('statusMsg').textContent = 'This proposal was changed in another tab or window, so this tab stopped autosaving to avoid overwriting it. Your work is still open here: export a backup, then reload this page to take the newer version.';
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushBeforeHide();
    });

    /* presentation mode - hide the editor, refit pages to full width */
    const enterPresent = () => {
      document.body.classList.add('presenting');
      fitPages();
    };
    const exitPresent = () => {
      document.body.classList.remove('presenting');
      fitPages();
    };
    const pb = $('presentBtn');
    if (pb) pb.addEventListener('click', enterPresent);
    const pe = $('exitPresentBtn');
    if (pe) pe.addEventListener('click', exitPresent);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') exitPresent();
    });
    window.addEventListener('resize', fitPages);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => window.Render.renderAll());
    }
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
