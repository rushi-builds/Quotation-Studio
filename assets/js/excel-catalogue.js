/* Excel-first catalogue controller. Metadata checks never run a data sync.
   All API calls use the existing session + Vercel-preview safety boundary. */
'use strict';
(function (root) {
  const $ = id => document.getElementById(id);
  const labels = { 'up-to-date': 'System up to date', outdated: 'Excel updated · Sync now',
    'not-synced': 'Sync needed', unknown: 'Not verified', checking: 'Checking…', syncing: 'Syncing…', error: 'Retry sync' };
  let started = false, checking = false, busy = false, canSync = false, current = null, timer = null, workbookReturnPending = false;
  /* The workbook reader is only needed by an owner/admin who presses Sync, so
     it is fetched at that moment, next to this file, not on every Studio open. */
  const READER_VERSION = 'catalogue-reader1';
  const ownSrc = (document.currentScript && document.currentScript.src) || '';
  const READER_SRC = ownSrc ? new URL('catalogue-reader.js?v=' + READER_VERSION, ownSrc).href : 'assets/js/catalogue-reader.js?v=' + READER_VERSION;
  let readerLoad = null, browserSyncSkipped = '';
  function display(state, message, compact) {
    const label = compact || labels[state] || labels.unknown;
    $('catalogueStatusLink').dataset.state = state;
    $('catalogueStatusLink').setAttribute('aria-label', 'Excel workbook. ' + label + '. Open catalogue sync');
    $('catalogueStatusLink').title = message;
    $('catalogueHeaderStatus').textContent = label;
    $('catalogueSyncStatus').textContent = label;
    $('catalogueSyncStatus').dataset.state = state;
    $('catalogueSyncStatus').title = [message, $('catalogueLastSync').textContent].filter(Boolean).join('\n');
    if (state === 'up-to-date' || state === 'syncing') explain('');
  }
  /* Why the last sync attempt failed, in words, on the card itself. A bare
     "Retry sync" (reason only in a hover title) left nothing to act on. */
  function explain(reason) {
    const line = $('catalogueSyncDetail');
    if (!line) return;
    line.textContent = reason || '';
    line.hidden = !reason;
  }
  function failureReason(error) {
    const data = (error && error.data) || {};
    const raw = typeof data.raw === 'string' ? data.raw : '';
    if (error && error.status === 403) return 'Only the workspace owner or an elevated admin can sync the catalogue.';
    if (error && error.status === 401) return 'Your session has ended. Sign in again, then sync.';
    if (/\b1102\b|exceeded resource limits/i.test(raw)) {
      return 'The server ran out of processing time for this sync (Cloudflare error 1102: the plan’s CPU limit per request).' +
        (browserSyncSkipped === 'browser' ? ' This browser cannot read the workbook itself; use a current Chrome, Edge, Safari or Firefox.'
          : browserSyncSkipped ? ' The update that lets this browser read the workbook is not live on the server yet; retry in a few minutes.' : '');
    }
    if (error && error.code === 'TIMEOUT') return 'The server did not answer in time. Check the connection and retry.';
    if (error && error.code === 'NETWORK') return 'The server could not be reached. Check the connection and retry.';
    const said = data.detail || data.error || (error && error.message) || '';
    return String(said).slice(0, 240) || 'The sync did not complete.';
  }
  function date(value) {
    const stamp = new Date(value);
    return value && !isNaN(stamp) ? stamp.toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  }
  const permissionMessage = 'Only the Owner or an elevated Admin can add/edit or sync the catalogue.';
  function explainPermission() {
    if (!current || canSync) return;
    const notice = $('cataloguePermissionNotice');
    notice.hidden = false;
    notice.focus({ preventScroll: true });
  }
  function controls() {
    const restricted = !!current && !canSync;
    const syncButton = $('syncCatalogueBtn');
    // Staff may activate the explanation, never the underlying action.
    syncButton.disabled = busy || checking || (!canSync && !restricted);
    syncButton.setAttribute('aria-disabled', String(busy || checking || !canSync));
    syncButton.dataset.permissionLocked = String(restricted);
    if (restricted) { syncButton.title = permissionMessage; syncButton.setAttribute('aria-describedby', 'cataloguePermissionNotice'); }
    else { syncButton.removeAttribute('title'); syncButton.removeAttribute('aria-describedby'); }
    $('cataloguePermissionNotice').hidden = !restricted;
    $('syncCatalogueBtn').textContent = busy ? 'Syncing…' : 'Sync';
    const link = $('openCatalogueExcel'), url = current && current.workbookUrl;
    // Add/edit opens the workbook for management, so it uses the same
    // server-derived permission as Sync — never a client-side role guess.
    const ready = typeof url === 'string' && /^https:\/\/drive\.google\.com\/file\/d\/[A-Za-z0-9_-]+\/view$/.test(url);
    const valid = !busy && canSync && ready;
    if (valid) { link.href = url; link.removeAttribute('title'); }
    else {
      link.removeAttribute('href');
      link.title = !current ? 'Catalogue status is not verified yet.'
        : !canSync ? permissionMessage
        : busy ? 'Wait for the current catalogue sync to finish.'
        : 'The workbook link is not available yet.';
    }
    link.setAttribute('aria-disabled', String(!valid));
    link.dataset.permissionLocked = String(restricted);
    link.tabIndex = valid || restricted ? 0 : -1;
    if (restricted) { link.setAttribute('role', 'button'); link.setAttribute('aria-describedby', 'cataloguePermissionNotice'); }
    else { link.removeAttribute('role'); link.removeAttribute('aria-describedby'); }
  }
  function navigate() {
    // Navigation only: never sync, enable an option, or edit quotation values.
    const panel = $('excelCataloguePanel');
    for (let node = panel; node; node = node.parentElement) if (node.tagName === 'DETAILS') node.open = true;
    panel.scrollIntoView({ behavior: 'auto', block: 'start' });
    $('eqCatalog').focus({ preventScroll: true });
  }
  function api() {
    if (!root.PlatformAPI || !root.PlatformAPI.catalogueStatus) throw new Error('Catalogue connection is unavailable.');
    return root.PlatformAPI;
  }
  async function refresh(fresh = false) {
    if (!started || checking || busy) return;
    checking = true;
    let verifiedMetadata = false;
    display('checking', 'Checking the connected workbook…'); controls();
    try {
      const needsFresh = fresh === true || workbookReturnPending;
      const data = await api().catalogueStatus(needsFresh);
      if (!data || !data.ok || !['up-to-date','outdated','not-synced','unknown'].includes(data.status)) throw new Error('Catalogue status is unavailable.');
      verifiedMetadata = true;
      if (needsFresh) workbookReturnPending = false;
      current = data; canSync = data.canSync === true;
      $('catalogueWorkbook').textContent = data.fileName || 'Excel workbook';
      $('catalogueWorkbook').hidden = false;
      const local = root.EquipmentStore.cloudInfo();
      // Another owner/browser may have synced the shared catalogue. Download
      // only that saved JSON copy; this GET does not fetch/sync the workbook.
      const counts = data.counts || {};
      /* Optimizers joined the snapshot later; only compare them when the
         connected worker reports them. */
      const kinds = ['modules','inverters','cables'].concat(counts.optimizers === undefined ? [] : ['optimizers']);
      const countsMatch = kinds.every(kind => local[kind] === Number(counts[kind])) &&
        ['modules','inverters','cables'].every(kind => local[kind] > 0);
      if (data.sha && data.syncedAt && (local.sha !== data.sha || !countsMatch || local.persisted === false)) {
        const saved = await api().equipmentCatalogue();
        if (!saved || !saved.ok || !saved.catalogue || saved.catalogue.sha !== data.sha) throw new Error('The catalogue changed during this check. Check again shortly.');
        if (!kinds.every(kind => Array.isArray(saved.catalogue[kind]) && saved.catalogue[kind].length === Number(counts[kind]))) {
          throw new Error('The saved catalogue is incomplete. The previous browser copy has been kept.');
        }
        root.EquipmentStore.importCloud(saved.catalogue);
      }
      const info = root.EquipmentStore.cloudInfo();
      const parts = [];
      if (data.syncedAt) parts.push('Last synced ' + date(data.syncedAt));
      if (data.checkedAt) parts.push('Checked ' + date(data.checkedAt));
      if (data.syncedAt) parts.push((Number(counts.modules) || 0) + ' modules · ' + (Number(counts.inverters) || 0) + ' inverters · ' +
        (Number(counts.cables) || 0) + ' cables' + (counts.optimizers ? ' · ' + Number(counts.optimizers) + ' optimizers' : ''));
      $('catalogueLastSync').textContent = parts.join(' · ');
      if (info.persisted === false) {
        display('unknown', 'Catalogue loaded for this tab, but browser storage is unavailable. Your saved quotations have not been changed.', 'Storage unavailable');
      } else if (data.status === 'up-to-date' && (!data.sha || info.sha !== data.sha)) {
        display('unknown', 'The catalogue could not be verified in this browser. Sync or check again.');
      } else {
        const messages = {
          'up-to-date': 'Catalogue up to date with the connected Excel workbook at the last check.',
          outdated: 'The workbook has changed since the last catalogue sync. Save your Excel changes, then sync here.',
          'not-synced': 'Sync once to load the connected Excel catalogue. The last saved or bundled catalogue is being used until then.',
          unknown: data.reason || 'Workbook changes could not be verified. The last saved catalogue is still available.'
        };
        display(data.status, messages[data.status] + (!canSync ? ' Ask the workspace owner to sync when needed.' : ''));
      }
    } catch (error) {
      if (!verifiedMetadata) current = null;
      const code = error && (error.code || error.data?.code) || 'UNKNOWN';
      let compact = 'Not verified';
      let message = verifiedMetadata
        ? 'The saved catalogue could not be loaded or verified. Your previous browser copy is still available. Sync the catalogue to refresh it.'
        : 'Workbook status could not be checked. The last saved catalogue is still available. Checks retry when you return to this tab.';
      if (code === 'PREVIEW_BACKEND_DISABLED') { canSync = false; compact = 'Not verified'; message = 'Workbook status cannot be verified here. Open the connected workspace to check it.'; }
      else if (error && error.status === 401) { canSync = false; compact = 'Sign in'; message = 'Sign in to check your connected Excel workbook.'; }
      else if (code === 'NOT_CONFIGURED') { canSync = false; compact = 'Not connected'; message = 'The Excel catalogue connection is not configured. Ask the workspace owner to connect the workbook.'; }
      display('unknown', message, compact);
      if (!verifiedMetadata) $('catalogueWorkbook').hidden = true;
    } finally { checking = false; controls(); }
  }
  /* A browser that stops waiting is not proof the server failed: the worker
     may still finish the Drive download and D1 write. Ask the saved snapshot
     before telling the user to retry. */
  async function confirmServerSync(beforeSyncedAt) {
    try {
      const status = await api().catalogueStatus(true);
      if (!status || !status.ok || status.status !== 'up-to-date' || !status.sha || !status.syncedAt) return false;
      if (status.syncedAt === beforeSyncedAt) return false;
      const saved = await api().equipmentCatalogue();
      if (!saved || !saved.ok || !saved.catalogue || saved.catalogue.sha !== status.sha) return false;
      root.EquipmentStore.importCloud(saved.catalogue);
      return true;
    } catch (_) { return false; }
  }
  function loadReader() {
    if (root.CatalogueReader) return Promise.resolve(root.CatalogueReader);
    if (!readerLoad) {
      readerLoad = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = READER_SRC; script.async = true;
        script.onload = () => (root.CatalogueReader ? resolve(root.CatalogueReader) : reject(new Error('Catalogue reader did not load.')));
        script.onerror = () => reject(new Error('Catalogue reader did not load.'));
        document.head.appendChild(script);
      }).catch(error => { readerLoad = null; throw error; });
    }
    return readerLoad;
  }
  /* Reads the workbook in THIS browser; the server only relays the file and
     saves the rows. Reading it needs tens of milliseconds of CPU, which a
     Cloudflare Workers Free request (10 ms) does not have. Returns false when
     this browser or the connected back end cannot do it, and the caller then
     uses the original one-request server sync. */
  async function syncInBrowser() {
    const platform = api();
    browserSyncSkipped = '';
    if (typeof platform.catalogueWorkbook !== 'function' || typeof platform.importCatalogueRows !== 'function') { browserSyncSkipped = 'server'; return false; }
    if (typeof root.DecompressionStream !== 'function' || !root.crypto || !root.crypto.subtle) { browserSyncSkipped = 'browser'; return false; }
    let reader, file;
    try { reader = await loadReader(); } catch (_) { browserSyncSkipped = 'server'; return false; }
    try { file = await platform.catalogueWorkbook(); }
    catch (error) {
      if (error && (error.status === 404 || error.status === 405 || error.status === 501)) { browserSyncSkipped = 'server'; return false; }
      throw error;
    }
    const source = file && file.source;
    if (!file || !file.bytes || !source || !source.fileId || !source.revision) { browserSyncSkipped = 'server'; return false; }
    if (source.checksum && reader.md5Hex(file.bytes) !== source.checksum) {
      throw new Error('Excel changed while it was being downloaded. Save the workbook and sync again. The previous catalogue has been kept.');
    }
    const read = await reader.extractCatalogue(file.bytes, source.fileName);
    const saved = await platform.importCatalogueRows({ v: reader.PAYLOAD_VERSION, fileId: source.fileId, revision: source.revision,
      sha: read.sha, modules: read.modules, inverters: read.inverters, cables: read.cables, optimizers: read.optimizers });
    if (!saved || !saved.ok || saved.sha !== read.sha) throw new Error('The catalogue was not saved.');
    root.EquipmentStore.importCloud({ syncedAt: saved.syncedAt, source: saved.source, sha: read.sha,
      modules: read.modules, inverters: read.inverters, cables: read.cables, optimizers: read.optimizers });
    return true;
  }
  async function sync() {
    if (!canSync) { explainPermission(); return; }
    if (busy || checking) return;
    const beforeSyncedAt = (current && current.syncedAt) || '';
    busy = true; display('syncing', 'Syncing the connected Excel catalogue. Saved quotation values will not be changed.'); controls();
    let success = false;
    try {
      if (!(await syncInBrowser())) {
        const result = await api().syncEquipmentCatalogue();
        if (!result || !result.ok || !result.catalogue) throw new Error('The catalogue was not returned.');
        root.EquipmentStore.importCloud(result.catalogue);
      }
      success = true;
    } catch (error) {
      if (error && (error.status === 401 || error.status === 403)) canSync = false;
      if (error && (error.status === 401 || error.status === 403)) {
        display('error', error.status === 403 ? 'Only the workspace owner or an elevated admin can sync the catalogue.' :
          'Sign in to sync the catalogue.');
      } else if (error && (error.code === 'TIMEOUT' || error.code === 'NETWORK') && await confirmServerSync(beforeSyncedAt)) {
        success = true;
      } else {
        display('error', 'Sync could not be confirmed. Your last browser catalogue is still available. Save the workbook, check the connection and retry.');
      }
      if (!success) explain(failureReason(error));
    } finally { busy = false; controls(); }
    if (success) await refresh(true);
  }
  function init() {
    if (started || !$('excelCataloguePanel')) return;
    started = true;
    const old = root.EquipmentStore.legacyInfo();
    if (old.count) {
      // Keep archive details available for diagnostics without panel clutter.
      $('catalogueLegacyNotice').textContent = old.count + ' legacy browser ' + (old.count === 1 ? 'entry is' : 'entries are') + ' preserved, but no longer override the Excel catalogue. Saved quotation values are unchanged.';
    }
    $('catalogueStatusLink').addEventListener('click', navigate);
    $('syncCatalogueBtn').addEventListener('click', sync);
    $('openCatalogueExcel').addEventListener('click', event => {
      if (event.currentTarget.getAttribute('aria-disabled') === 'true') { event.preventDefault(); explainPermission(); return; }
      workbookReturnPending = true;
      display('unknown', 'Save your updates in Excel, then return here to sync. Workbook status is checked when this tab regains focus.');
    });
    $('openCatalogueExcel').addEventListener('keydown', event => {
      if (event.currentTarget.dataset.permissionLocked === 'true' && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        event.currentTarget.click();
      }
    });
    root.addEventListener('focus', () => refresh(canSync));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(canSync); });
    timer = root.setInterval(() => { if (!document.hidden) refresh(); }, 60000);
    root.addEventListener('pagehide', () => { root.clearInterval(timer); timer = null; });
    root.addEventListener('pageshow', () => { if (!timer) { timer = root.setInterval(() => { if (!document.hidden) refresh(); }, 60000); refresh(canSync); } });
    refresh();
  }
  root.ExcelCatalogue = { refresh, navigate, sync };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})(typeof self !== 'undefined' ? self : this);
