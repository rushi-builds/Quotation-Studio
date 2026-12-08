/* ==========================================================================
   Quotation Studio — Secure customer portal (Phase B)
   --------------------------------------------------------------------------
   Loads a frozen published snapshot via /api/portal/proposal?t=<token>.
   No staff session cookies are required. control-panel / editor are not loaded.
   ========================================================================== */
'use strict';

(function () {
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
    document.querySelectorAll('.page-wrap').forEach((wrap) => {
      wrap.style.height = (1123 * scale + 8) + 'px';
    });
    if (window.Render && window.Render.refreshDiagramScale) {
      window.Render.refreshDiagramScale();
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
        const incoming = snapshot.content;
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
    const jumpExplorerBtn = $('portalJumpExplorer');
    if (jumpExplorerBtn && explorerEl) {
      jumpExplorerBtn.hidden = !!explorerEl.hidden;
      jumpExplorerBtn.addEventListener('click', () => {
        explorerEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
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

    const printBtn = $('sharePrint');
    const printLabel = $('sharePrintLabel');
    if (printBtn && window.Exporter && typeof window.Exporter.exportPdf === 'function') {
      printBtn.disabled = false;
      printBtn.addEventListener('click', async () => {
        const format = $('pdfFormat')?.value || 'full';
        printBtn.disabled = true;
        printBtn.classList.add('is-busy');
        if (printLabel) printLabel.textContent = 'Preparing PDF…';
        if (statusEl) {
          statusEl.classList.remove('is-error');
          statusEl.classList.add('is-busy');
        }
        postEvent(token, 'pdf_download_requested', {format});
        let failed = false;
        try {
          await window.Exporter.exportPdf(message => {
            if (statusEl) statusEl.textContent = message;
          }, {format});
          if (statusEl) {
            statusEl.classList.remove('is-busy', 'is-error');
            statusEl.textContent = 'PDF downloaded';
          }
        } catch (err) {
          failed = true;
          if (statusEl) {
            statusEl.classList.remove('is-busy');
            statusEl.classList.add('is-error');
            statusEl.textContent = err.message || 'PDF export failed on this device';
          }
        } finally {
          printBtn.disabled = false;
          printBtn.classList.remove('is-busy');
          if (printLabel) printLabel.textContent = failed ? 'Download PDF' : 'Download PDF';
        }
      });
    }

    const accept = $('shareAcceptWrap');
    if (accept) accept.style.display = '';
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
      await injectPages();
      const state = applySnapshot(data.snapshot || {});
      await wireCustomerActions(data.snapshot || {}, token, data.access?.feedbackAvailable);
      showMain();
      fitPages();
      /* applySnapshot ran while #portalMain was hidden (client box 0x0). Re-run
         once visible so charts, fitPages and ProposalV2 measure live A4 sheets. */
      if (window.Render && window.Render.renderAll) window.Render.renderAll(state);
      else if (window.ProposalV2 && typeof window.ProposalV2.sync === 'function') window.ProposalV2.sync();
      window.addEventListener('resize', fitPages);
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => {
          if (window.Render && window.Render.renderAll) window.Render.renderAll(state);
          fitPages();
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
