/* ==========================================================================
   Quotation Studio — Secure customer portal (Phase B)
   --------------------------------------------------------------------------
   Loads a frozen published snapshot via /api/portal/proposal?t=<token>.
   No staff session cookies are required. control-panel / editor are not loaded.
   ========================================================================== */
'use strict';

(function () {
  try {
    if (typeof location !== 'undefined' && location.protocol === 'http:') {
      const _h = String(location.hostname || '').toLowerCase();
      if (_h && _h !== 'localhost' && _h !== '127.0.0.1' && _h !== '[::1]' && _h !== '::1' &&
          !/\.(localhost|local|test|internal)$/.test(_h)) {
        location.replace('https://' + location.host + location.pathname + location.search + location.hash);
        return;
      }
    }
  } catch (_) {}

  const $ = (id) => document.getElementById(id);
  /* Keep identical to the copy in platform-api.js - see the note there about
     why the production Vercel aliases are listed by hand. */
  const PRODUCTION_VERCEL_HOSTS = [
    'quotation-studio-two.vercel.app',
    'quotation-studio-rushi-builds.vercel.app'
  ];
  function isProductionVercelHost(host) {
    if (PRODUCTION_VERCEL_HOSTS.indexOf(host) !== -1) return true;
    return /^quotation-studio-git-main-[a-z0-9-]+\.vercel\.app$/.test(host);
  }
  function isUnisolatedVercelPreview() {
    try {
      const host = String(location.hostname || '').toLowerCase();
      return host.endsWith('.vercel.app') && !isProductionVercelHost(host);
    } catch (_) { return false; }
  }

  function param(name) {
    return new URLSearchParams(location.search).get(name);
  }

  function showGate(title, sub, isError) {
    const gate = $('portalGate');
    const main = $('portalMain');
    if (main) main.hidden = true;
    if (gate) gate.hidden = false;
    if ($('gateTitle')) $('gateTitle').textContent = title || 'Unable to open proposal';
    if ($('gateSub')) $('gateSub').textContent = sub || '';
    if (gate && gate.querySelector('.portal-gate-card')) {
      gate.querySelector('.portal-gate-card').classList.toggle('is-error', !!isError);
    }
  }

  function showMain() {
    const gate = $('portalGate');
    const main = $('portalMain');
    if (gate) gate.hidden = true;
    if (main) main.hidden = false;
  }

  function injectPages() {
    return fetch('quotation.html', { credentials: 'same-origin' })
      .then((r) => {
        if (r.ok === false) throw new Error('Proposal markup request failed');
        return r.text();
      })
      .then((html) => {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const main = doc.querySelector('.preview-panel');
        if (!main) throw new Error('Preview markup not found');
        const toolbar = main.querySelector('.preview-toolbar');
        if (toolbar) {
          toolbar.querySelectorAll(':scope > :not(.page-nav)').forEach((el) => el.remove());
          toolbar.removeAttribute('class');
        }
        main.querySelectorAll('[data-builder-only], .exit-present').forEach((el) => el.remove());
        $('sharePages').innerHTML = main.innerHTML;
      });
  }

  function fitPages() {
    const panel = document.querySelector('.share-panel');
    if (!panel) return;
    const avail = Math.min(794, panel.clientWidth - 24);
    const scale = Math.min(1, avail / 794);
    document.documentElement.style.setProperty('--page-scale', scale);
    document.querySelectorAll('#sharePages .page-wrap, #portalPowerPages .page-wrap').forEach((wrap) => {
      wrap.style.height = (1123 * scale + 8) + 'px';
    });
    if (window.Render && window.Render.refreshDiagramScale) {
      window.Render.refreshDiagramScale();
    }
  }

  const POWER_SHEET_TITLES = [
    'Cover',
    'Solar Solution',
    'Technical Specification',
    'Scope, Warranty & Handover',
    'Generation & Savings',
    'Investment Summary',
    'Why Choose KTM',
    'Projects Portfolio',
    'Closing & Next Steps'
  ];

  const POWER_SOURCE_TITLES = {
    pageCover: 'Cover',
    pageSolution: 'Solar Solution',
    pageTechSpec: 'Technical Specification',
    pageSystemLeakproof: 'Leak-Proof Solar Roof',
    pageScope: 'Scope, Warranty & Handover',
    pageSavings: 'Generation & Savings',
    pageInvestment: 'Investment Summary',
    pageWhyKtm: 'Why Choose KTM',
    pageProjects: 'Projects Portfolio',
    pageClosing: 'Closing & Next Steps'
  };

  const STANDALONE_REPORT_IDS = {
    bess: ['pageBessOverview', 'pageBessAssessment'],
    system: ['pageSystemLeakproof', 'pageSystemOverview', 'pageSystemDetail', 'pageRainwater'],
    'system-power': ['pageSystemLeakproof', 'pageSystemOverview']
  };

  function getActiveWraps() {
    const powerHost = $('portalPowerPages');
    if (powerHost && !powerHost.hidden) {
      return [...powerHost.querySelectorAll(':scope > .page-wrap')];
    }
    const shareHost = $('sharePages');
    if (!shareHost) return [];
    return [...shareHost.querySelectorAll('.page-wrap')].filter((wrap) => {
      if (wrap.dataset.portalFormatHidden === '1') return false;
      const pg = wrap.querySelector('.page');
      return pg && !pg.hidden && wrap.style.display !== 'none';
    });
  }

  function refreshPageNavigator() {
    const select = $('portalPageSelect');
    if (!select) return;
    const wraps = getActiveWraps();
    select.innerHTML = '';
    wraps.forEach((wrap, idx) => {
      const lblEl = wrap.querySelector('.page-label');
      const raw = lblEl ? lblEl.textContent.trim() : ('Page ' + (idx + 1));
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = raw.replace(/\s+-\s+/, ' · ');
      select.appendChild(opt);
    });
    updateScrollTracker();
  }

  function updateScrollTracker() {
    const bar = $('portalReadBar');
    const nav = $('portalPageNav');
    const select = $('portalPageSelect');
    const main = $('portalMain');
    if (!main || main.hidden || main.classList.contains('feedback-first')) {
      if (nav) nav.hidden = true;
      return;
    }
    const docEl = document.documentElement;
    const scrollTop = window.scrollY || docEl.scrollTop || 0;
    const maxScroll = Math.max(1, docEl.scrollHeight - window.innerHeight);
    const pct = Math.max(0, Math.min(100, (scrollTop / maxScroll) * 100));
    if (bar) bar.style.width = pct.toFixed(1) + '%';
    const wraps = getActiveWraps();
    if (nav) nav.hidden = !(wraps.length > 1 && scrollTop > 260);
    if (select && wraps.length && document.activeElement !== select) {
      const mid = window.innerHeight * 0.38;
      let bestIdx = 0;
      for (let i = 0; i < wraps.length; i++) {
        const rect = wraps[i].getBoundingClientRect();
        if (rect.top <= mid) bestIdx = i;
        else break;
      }
      select.value = String(bestIdx);
    }
  }

  function updateKpiStrip(state) {
    const row = $('portalKpiRow');
    if (!row || !window.Finance || typeof window.Finance.compute !== 'function') return;
    try {
      const s = state || (window.Render && window.Render.lastState);
      if (!s) return;
      const f = window.Finance.compute(s);
      const inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
      if ($('portalKpiCap')) $('portalKpiCap').textContent = (f.capacity || s.capacity || '—') + ' kWp';
      if ($('portalKpiGen')) $('portalKpiGen').textContent = inr.format(Math.round(f.annualGen || 0)) + ' kWh/yr';
      if ($('portalKpiInv')) {
        const hasSub = Number(f.subsidy) > 0;
        if ($('portalKpiInvLbl')) $('portalKpiInvLbl').textContent = hasSub ? 'Net Investment' : 'Total Investment';
        $('portalKpiInv').textContent = '₹' + inr.format(Math.round(hasSub ? f.netInvestment : f.grossTotal));
      }
      if ($('portalKpiPayback')) {
        $('portalKpiPayback').textContent = Number.isFinite(f.payback)
          ? (Number(f.payback).toFixed(1).replace(/\.0$/, '') + ' yrs')
          : '—';
      }
      row.hidden = false;
    } catch (_) {}
  }

  let syncingFormat = false;

  function clearPortalFormatOverrides() {
    const powerHost = $('portalPowerPages');
    const shareHost = $('sharePages');
    if (powerHost) {
      powerHost.innerHTML = '';
      powerHost.hidden = true;
    }
    if (shareHost) {
      shareHost.hidden = false;
      shareHost.classList.remove('is-power-mode');
      shareHost.querySelectorAll('.page-wrap[data-portal-format-hidden]').forEach((wrap) => {
        delete wrap.dataset.portalFormatHidden;
      });
    }
  }

  function syncProposalFormatView(requestedFormat) {
    if (syncingFormat) return;
    syncingFormat = true;
    try {
      const select = $('pdfFormat');
      const fmt = requestedFormat || (select && select.value) || 'full';
      if (select && select.value !== fmt && [...select.options].some((o) => o.value === fmt)) {
        select.value = fmt;
        if (window.Exporter && typeof window.Exporter.updateLabel === 'function') {
          try { window.Exporter.updateLabel(); } catch (_) {}
        }
      }
      const viewFullBtn = $('portalViewFull');
      const viewPowerBtn = $('portalViewPower');
      if (viewFullBtn) viewFullBtn.classList.toggle('is-active', fmt === 'full');
      if (viewPowerBtn) viewPowerBtn.classList.toggle('is-active', fmt === 'power');

      const powerHost = $('portalPowerPages');
      const shareHost = $('sharePages');
      if (!powerHost || !shareHost) return;

      /* Reset to clean Detailed state first so buildPowerPages always reads live source sheets. */
      clearPortalFormatOverrides();

      if (fmt === 'power' && window.Experience && typeof window.Experience.buildPowerPages === 'function' && window.Render && window.Render.lastState) {
        try {
          /* A Short Proposal the owner edited (reworded, removed or added pages) is
             built by the document layer, exactly as the Studio previews and prints
             it; an unedited one keeps the plain builder. */
          const edited = window.DocumentStudio && typeof window.DocumentStudio.powerDocument === 'function' &&
            typeof window.DocumentStudio.hasEdits === 'function' && window.DocumentStudio.hasEdits();
          const snap = edited ? window.DocumentStudio.powerDocument() : window.Experience.buildPowerPages(window.Render.lastState);
          const sheets = [...snap.querySelectorAll(':scope > .power-page')];
          sheets.forEach((sheet, idx) => {
            sheet.style.removeProperty('transform');
            sheet.style.removeProperty('margin');
            const wrap = document.createElement('div');
            wrap.className = 'page-wrap';
            const lbl = document.createElement('div');
            lbl.className = 'page-label';
            const sheetTitle = POWER_SOURCE_TITLES[sheet.dataset.sourcePage] || POWER_SHEET_TITLES[idx] || ('Sheet ' + (idx + 1));
            lbl.textContent = 'Page ' + (idx + 1) + ' of ' + sheets.length + ' - ' + sheetTitle;
            wrap.appendChild(lbl);
            wrap.appendChild(sheet);
            sheet.querySelectorAll('a[href="#proposalFeedback"], a[href="#shareAcceptWrap"], #v_clDiscuss').forEach((el) => {
              el.addEventListener('click', (ev) => {
                ev.preventDefault();
                if (typeof window.__qsOpenFeedbackDrawer === 'function') window.__qsOpenFeedbackDrawer();
                const fb = $('proposalFeedback') || $('shareAcceptWrap');
                if (fb) fb.scrollIntoView({ behavior: 'smooth', block: 'start' });
              });
            });
            powerHost.appendChild(wrap);
          });
          snap.remove();
          shareHost.classList.add('is-power-mode');
          powerHost.hidden = false;
        } catch (_) {
          clearPortalFormatOverrides();
        }
      } else if (STANDALONE_REPORT_IDS[fmt]) {
        const allowed = new Set(STANDALONE_REPORT_IDS[fmt]);
        shareHost.querySelectorAll('.page-wrap').forEach((wrap) => {
          const pg = wrap.querySelector('.page');
          if (pg && !allowed.has(pg.id)) {
            wrap.dataset.portalFormatHidden = '1';
          }
        });
      }

      fitPages();
      refreshPageNavigator();
    } finally {
      syncingFormat = false;
    }
  }

  function applySnapshot(snapshot) {
    const form = snapshot.form || {};
    const state = Object.assign({}, window.StateStore.DEFAULTS, form, {options:Array.isArray(snapshot.options)?snapshot.options:[]});
    if (window.StateStore && window.StateStore.applyForm) {
      window.StateStore.applyForm(Object.assign({}, window.StateStore.DEFAULTS || {}, form));
    }
    if (snapshot.content && window.CONTENT) {
      try {
        const incoming = typeof window.upgradeProposalContent === 'function'
          ? window.upgradeProposalContent(snapshot.content)
          : snapshot.content;
        Object.keys(incoming).forEach((k) => {
          const inc = incoming[k];
          const base = window.CONTENT[k];
          if (inc && base && typeof inc === 'object' && typeof base === 'object' &&
              !Array.isArray(inc) && !Array.isArray(base)) {
            window.CONTENT[k] = Object.assign({}, base, inc);
          } else {
            window.CONTENT[k] = inc;
          }
        });
      } catch (_) {}
    }
    if (snapshot.projectImages && window.PROJECT_IMAGES) {
      Object.keys(snapshot.projectImages).forEach((k) => {
        window.PROJECT_IMAGES[k] = snapshot.projectImages[k];
      });
    }
    if (snapshot.pageImages) {
      window.__qsPageImages = snapshot.pageImages;
      Object.keys(snapshot.pageImages).forEach((id) => {
        const el = $(id);
        if (el && snapshot.pageImages[id]) el.src = snapshot.pageImages[id];
      });
    }
    if (Array.isArray(snapshot.options)) window.__qsOptions = snapshot.options;

    if (window.Render && window.Render.renderAll) window.Render.renderAll(state);
    if (window.Experience && typeof window.Experience.mountShare === 'function') {
      try { window.Experience.mountShare(form); } catch (_) {}
    }
    return state;
  }

  function whatsappPhone(value) {
    const raw = String(value || '').trim();
    if (!/^\+?[\d\s()-]+$/.test(raw)) return '';
    let digits = raw.replace(/\D/g, '');
    if (/^[6-9]\d{9}$/.test(digits)) digits = '91' + digits;
    return /^[1-9]\d{10,14}$/.test(digits) ? digits : '';
  }

  async function wireCustomerActions(snapshot, token, feedbackAvailable) {
    const form = snapshot.form || {};
    const company = form.companyName || 'our team';
    const cust = snapshot.customerName || form.custName || 'Customer';
    const cap = snapshot.capacity || form.capacity || '';
    const loc = String(form.custCity || form.custAddress || '').trim();

    if ($('shareCustomer')) $('shareCustomer').textContent = cust;
    if ($('shareCapacity')) {
      const capLabel = cap ? (cap + ' kWp rooftop solar proposal') : 'Rooftop solar proposal';
      $('shareCapacity').textContent = loc ? (capLabel + ' · ' + loc) : capLabel;
    }
    if ($('shareTitle')) {
      $('shareTitle').textContent = (form.companyName || 'Solar Proposal');
    }
    if ($('shareSub')) {
      const ref = snapshot.ref || form.propRef || '';
      const ver = snapshot.versionLabel || form.propVersion || '';
      const bits = [];
      if (ref) bits.push(ref);
      if (ver) bits.push('v' + String(ver).replace(/^v/i, ''));
      if (!bits.length) bits.push('Official Rooftop Solar Proposal');
      $('shareSub').textContent = bits.join(' · ');
    }
    document.title = 'Solar Proposal — ' + cust + (cap ? ' (' + cap + ' kWp)' : '');

    const statusEl = $('shareStatus');
    if (statusEl) {
      statusEl.textContent = 'Verified proposal';
      statusEl.classList.remove('is-busy', 'is-error');
    }
    if ($('portalPrivacy')) $('portalPrivacy').hidden = false;

    const explorerEl = $('savingsExplorer');
    const tariffDrawer = $('portalTariffDrawer');
    const jumpExplorerBtn = $('portalJumpExplorer');
    const dockTariffBtn = $('portalBtnTariff');
    const dockTariffLbl = $('portalBtnTariffLabel');
    const closeTariffBtn = $('portalCloseTariff');
    const hasExplorer = !!(explorerEl && !explorerEl.hidden);

    function setTariffOpen(open, scroll) {
      if (!tariffDrawer) return;
      tariffDrawer.hidden = !open;
      if (dockTariffBtn) {
        dockTariffBtn.setAttribute('aria-expanded', String(!!open));
        dockTariffBtn.classList.toggle('is-open', !!open);
      }
      if (dockTariffLbl) dockTariffLbl.textContent = open ? 'Hide Tariff Calculator' : 'Tariff Calculator';
      if (jumpExplorerBtn) jumpExplorerBtn.classList.toggle('is-open', !!open);
      if (open) {
        try { window.dispatchEvent(new Event('resize')); } catch (_) {}
        if (scroll !== false) tariffDrawer.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      updateScrollTracker();
    }

    if (hasExplorer) {
      if (jumpExplorerBtn) {
        jumpExplorerBtn.hidden = false;
        jumpExplorerBtn.addEventListener('click', () => setTariffOpen(true, true));
      }
      if (dockTariffBtn) {
        dockTariffBtn.hidden = false;
        dockTariffBtn.addEventListener('click', () => setTariffOpen(tariffDrawer ? tariffDrawer.hidden : true, true));
      }
      if (closeTariffBtn) {
        closeTariffBtn.addEventListener('click', () => setTariffOpen(false, false));
      }
    }

    const copyBtn = $('portalCopyLink');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        const cleanUrl = location.origin + location.pathname + location.search;
        let ok = false;
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(cleanUrl);
            ok = true;
          }
        } catch (_) {}
        if (!ok) {
          try {
            const ta = document.createElement('textarea');
            ta.value = cleanUrl;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            ok = document.execCommand('copy');
            ta.remove();
          } catch (_) {}
        }
        if (ok) {
          copyBtn.textContent = '✓ Link Copied';
          setTimeout(() => { copyBtn.textContent = 'Copy Link'; }, 2000);
        }
      });
    }

    const waBtn = $('portalWaBtn');
    const waDigits = whatsappPhone(form.companyPhone || '');
    if (waBtn && waDigits) {
      const ref = snapshot.ref || form.propRef || '';
      const msg = 'Hello ' + company + ', I am reviewing my ' + (cap ? cap + ' kWp ' : '') +
        'solar proposal' + (ref ? ' (' + ref + ')' : '') + ' and would like to discuss next steps.';
      waBtn.href = 'https://wa.me/' + waDigits + '?text=' + encodeURIComponent(msg);
      waBtn.hidden = false;
    }

    const pdfSelect = $('pdfFormat');
    if (pdfSelect) {
      pdfSelect.addEventListener('change', () => {
        syncProposalFormatView(pdfSelect.value);
      });
    }
    ['portalViewFull', 'portalViewPower'].forEach((btnId) => {
      const btn = $(btnId);
      if (btn) {
        btn.addEventListener('click', () => {
          syncProposalFormatView(btn.dataset.portalView || 'full');
        });
      }
    });

    const pageSelect = $('portalPageSelect');
    if (pageSelect) {
      pageSelect.addEventListener('change', () => {
        const wraps = getActiveWraps();
        const target = wraps[Number(pageSelect.value)];
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
    const backTopBtn = $('portalBackTop');
    if (backTopBtn) {
      backTopBtn.addEventListener('click', () => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }

    const printBtn = $('sharePrint');
    const dockDownloadBtn = $('portalBtnDownload');
    const printLabel = $('sharePrintLabel');
    async function triggerPdfDownload() {
      if (!printBtn || printBtn.disabled || !window.Exporter || typeof window.Exporter.exportPdf !== 'function') return;
      const format = $('pdfFormat')?.value || 'full';
      printBtn.disabled = true;
      if (dockDownloadBtn) dockDownloadBtn.disabled = true;
      printBtn.classList.add('is-busy');
      if (printLabel) printLabel.textContent = 'Preparing PDF…';
      if (statusEl) {
        statusEl.classList.remove('is-error');
        statusEl.classList.add('is-busy');
      }
      postEvent(token, 'pdf_download_requested', {format});
      /* Temporarily restore clean single-copy Detailed DOM so Exporter.exportPdf snapshots with zero duplicate IDs. */
      clearPortalFormatOverrides();
      fitPages();
      try {
        await window.Exporter.exportPdf(message => {
          if (statusEl) statusEl.textContent = message;
        }, {format});
        if (statusEl) {
          statusEl.classList.remove('is-busy', 'is-error');
          statusEl.textContent = 'PDF downloaded';
        }
      } catch (err) {
        if (statusEl) {
          statusEl.classList.remove('is-busy');
          statusEl.classList.add('is-error');
          statusEl.textContent = err.message || 'PDF export failed on this device';
        }
      } finally {
        syncProposalFormatView(format);
        printBtn.disabled = false;
        if (dockDownloadBtn) dockDownloadBtn.disabled = false;
        printBtn.classList.remove('is-busy');
        if (printLabel) printLabel.textContent = 'Download PDF';
      }
    }

    if (printBtn && window.Exporter && typeof window.Exporter.exportPdf === 'function') {
      printBtn.disabled = false;
      printBtn.addEventListener('click', triggerPdfDownload);
      if (dockDownloadBtn) {
        dockDownloadBtn.disabled = false;
        dockDownloadBtn.addEventListener('click', triggerPdfDownload);
      }
    }

    const accept = $('shareAcceptWrap');
    const feedbackBar = $('portalFeedbackBar');
    const dockFeedbackBtn = $('portalBtnFeedback');
    const dockFeedbackLbl = $('portalBtnFeedbackLabel');
    const closeFeedbackBtn = $('portalCloseFeedback');
    const initialFeedbackHash = ['#proposalFeedback', '#shareAcceptWrap'].includes(location.hash);

    function setFeedbackOpen(open, scroll) {
      if (!accept) return;
      accept.style.display = open ? '' : 'none';
      if (feedbackBar) feedbackBar.hidden = !open;
      if (dockFeedbackBtn) {
        dockFeedbackBtn.setAttribute('aria-expanded', String(!!open));
        dockFeedbackBtn.classList.toggle('is-open', !!open);
      }
      if (dockFeedbackLbl) dockFeedbackLbl.textContent = open ? 'Hide Feedback' : 'Share Feedback';
      if (open && scroll) {
        const target = $('proposalFeedback') || accept;
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      updateScrollTracker();
    }

    window.__qsOpenFeedbackDrawer = () => setFeedbackOpen(true, false);

    if (dockFeedbackBtn) {
      dockFeedbackBtn.hidden = false;
      dockFeedbackBtn.addEventListener('click', () => {
        const currentlyOpen = accept && accept.style.display !== 'none';
        setFeedbackOpen(!currentlyOpen, !currentlyOpen);
      });
    }
    if (closeFeedbackBtn) {
      closeFeedbackBtn.addEventListener('click', () => setFeedbackOpen(false, false));
    }

    /* Keep closed by default unless opened via #proposalFeedback deep link. */
    setFeedbackOpen(initialFeedbackHash && feedbackAvailable === true, false);
    await window.ProposalFeedback.mount({ token, available: feedbackAvailable === true, snapshot });
  }

  function postEvent(token, type, meta) {
    if (isUnisolatedVercelPreview()) return;
    try {
      fetch('/api/portal/event', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, type, meta: meta || {} })
      }).catch(() => {});
    } catch (_) {}
  }

  async function boot() {
    const token = param('t');
    if (!token) {
      showGate(
        'Link required',
        'Open the secure link provided by your installer. A proposal ID alone is not enough to view this page.',
        true
      );
      return;
    }
    if (isUnisolatedVercelPreview()) {
      showGate(
        'Preview is isolated from production',
        'Secure customer links are not opened from a Vercel Preview. Use the production quotation link instead.',
        true
      );
      return;
    }

    let data;
    try {
      const res = await fetch('/api/portal/proposal?t=' + encodeURIComponent(token), {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' }
      });
      data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showGate(
          'Proposal unavailable',
          (data && data.error) || 'This link is invalid, expired, or has been revoked. Please ask the sender for a new link or the PDF copy.',
          true
        );
        return;
      }
    } catch (_) {
      showGate(
        'Connection problem',
        'Could not reach the proposal server. Check your internet connection and try again.',
        true
      );
      return;
    }

    try {
      const access = (data && data.access) || {};
      const urlFmtRaw = String(param('format') || param('view') || '').trim().toLowerCase();
      const urlFmt = (urlFmtRaw === 'power' || urlFmtRaw === 'short') ? 'power'
        : ((urlFmtRaw === 'full' || urlFmtRaw === 'detailed') ? 'full' : '');
      const slugFmt = /-short-[0-9a-f]{24,}$/i.test(token) ? 'power'
        : (/-full-[0-9a-f]{24,}$/i.test(token) ? 'full' : '');
      const accessFmt = (access.proposalFormat === 'power' || access.proposalFormat === 'full')
        ? access.proposalFormat : '';
      const initialFormat = accessFmt || urlFmt || slugFmt || 'full';
      const isFormatLocked = !!(access.formatLocked || accessFmt || slugFmt);

      await injectPages();
      const state = applySnapshot(data.snapshot || {});
      await wireCustomerActions(data.snapshot || {}, token, access.feedbackAvailable);

      const fmtSelect = $('pdfFormat');
      if (fmtSelect && [...fmtSelect.options].some((o) => o.value === initialFormat)) {
        fmtSelect.value = initialFormat;
      }
      if (isFormatLocked) {
        document.body.classList.add('portal-format-locked');
        const fmtLabelWrap = fmtSelect && fmtSelect.closest('.pdf-format-label');
        if (fmtLabelWrap) fmtLabelWrap.classList.add('is-format-locked');
        const viewToggle = document.querySelector('.sb-view-toggle');
        if (viewToggle) {
          viewToggle.hidden = true;
          let pill = document.getElementById('portalLockedFormatBadge');
          if (!pill && viewToggle.parentNode) {
            pill = document.createElement('span');
            pill.id = 'portalLockedFormatBadge';
            pill.className = 'portal-format-pill';
            viewToggle.parentNode.appendChild(pill);
          }
          if (pill) {
            pill.textContent = initialFormat === 'power' ? 'Short Proposal · 9 Pages' : 'Detailed Proposal';
          }
        }
      }

      showMain();
      fitPages();
      /* applySnapshot ran while #portalMain was hidden (client box 0x0). Re-run
         once visible so charts, fitPages and ProposalV2 measure live A4 sheets. */
      if (window.Render && window.Render.renderAll) window.Render.renderAll(state);
      else if (window.ProposalV2 && typeof window.ProposalV2.sync === 'function') window.ProposalV2.sync();
      updateKpiStrip(state);
      if (initialFormat !== 'full') {
        syncProposalFormatView(initialFormat);
      } else {
        refreshPageNavigator();
      }
      window.addEventListener('resize', fitPages);
      window.addEventListener('scroll', updateScrollTracker, { passive: true });
      document.addEventListener('qs:rendered', () => {
        updateKpiStrip(window.Render && window.Render.lastState);
        const curFmt = $('pdfFormat')?.value || initialFormat || 'full';
        if (curFmt !== 'full') syncProposalFormatView(curFmt);
        else refreshPageNavigator();
      });
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => {
          const curFmt = $('pdfFormat')?.value || initialFormat || 'full';
          clearPortalFormatOverrides();
          if (window.Render && window.Render.renderAll) window.Render.renderAll(window.Render.lastState || state);
          syncProposalFormatView(curFmt);
        });
      }
    } catch (err) {
      showGate(
        'Could not display proposal',
        (err && err.message) || 'Something went wrong while preparing the pages.',
        true
      );
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
