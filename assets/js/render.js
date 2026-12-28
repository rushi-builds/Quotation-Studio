/* ==========================================================================
   Quotation Studio - Page Renderers
   --------------------------------------------------------------------------
   Renders all proposal pages from (state × CONTENT × Finance). Pages are
   registered in PAGES[] - the single source of truth for page order,
   numbering, the preview navigator and the PDF export loop.

   Rules:
     - every value shown traces back to form inputs or defined calculations
     - all user text is escaped; icons come from Icons (inline SVG)
     - charts are drawn after DOM updates via drawCharts()
   ========================================================================== */
'use strict';

(function (root) {
  const $ = (id) => document.getElementById(id);
  const F = root.Finance, C = root.Charts, I = root.Icons;

  /* ------------------------------------------------------------------ */
  /* small helpers                                                       */
  /* ------------------------------------------------------------------ */
  function esc(s) {
    if (s === undefined || s === null) return '';
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  /** Replace {key} placeholders from a vars map; unknown keys are removed. */
  function tpl(str, vars) {
    return String(str || '').replace(/\{(\w+)\}/g, (m, k) =>
      (vars && vars[k] !== undefined && vars[k] !== null) ? String(vars[k]) : '');
  }
  function set(id, v) { const el = $(id); if (el) el.textContent = (v === undefined || v === null) ? '' : v; }
  function setHTML(id, v) { const el = $(id); if (el) el.innerHTML = (v === undefined || v === null) ? '' : v; }
  function show(id, on) { const el = $(id); if (el) el.style.display = on ? '' : 'none'; }

  function safeHttpUrl(value) {
    try {
      const url = new URL(String(value || '').trim());
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
    } catch (e) { return ''; }
  }

  // Feedback must lead to a transferable secure portal, never browser-local
  // share.html data. Unpublished drafts simply omit this optional PDF link.
  function feedbackUrl(value) {
    try {
      const u = new URL(safeHttpUrl(value));
      if (!/\/portal\.html$/.test(u.pathname) || !/^[a-z\d_-]{32,128}$/i.test(u.searchParams.get('t') || '')) return '';
      u.hash = 'proposalFeedback'; return u.href;
    } catch (_) { return ''; }
  }

  const TYPE_LABEL = { residential: 'Residential', rwa: 'RWA / Housing Society', commercial: 'Commercial', industrial: 'Industrial' };

/* A single unit prints as "7 kW"; an identical bank as "7 kW × 3 units";
     a mixed bank as its real total and unit count. */
  function inverterBankText(f, s) {
    const bp = (s && s.inverterMixed && root.Engineering && typeof root.Engineering.inverterBankPlan === 'function')
      ? root.Engineering.inverterBankPlan(s) : null;
    if (bp && bp.ok) return bp.totalKw + ' kW (' + bp.count + ' inverters)';
    if (!(f.inverterUnitKw > 0)) return '-';
    return f.inverterUnits > 1
      ? f.inverterUnitKw + ' kW × ' + f.inverterUnits + ' units'
      : f.inverterUnitKw + ' kW';
  }
  /* Merge state + finance into the template variable pool. */
  function tplVars(s, f) {
    return {
      capacity: s.capacity, annualGen: F.fmtNum(f.annualGen) + ' kWh',
      co2Annual: f.co2Annual.toFixed(1), treesAnnual: F.fmtNum(f.treesAnnual),
      company: s.companyName, companyCaps: s.companyName.toUpperCase(),
      payback: isFinite(f.payback) ? f.payback.toFixed(1) : '-',
      moduleCount: f.moduleCount || '-', moduleWattage: f.moduleWattage || '-',
      inverterRating: inverterBankText(f, s),
      tariff: s.tariff, escalation: s.escalation, degradation: s.degradation,
      genFactor: s.genFactor, validity: s.validityDays + ' days',
      duration: s.durationText, jurisdiction: s.jurisdiction,
      surveyWindow: s.surveyWindow,
      monthlySaving: F.fmtINR(f.annualSaving / 12),
      netInvestment: F.fmtINR(f.netInvestment),
      validTill: F.fmtDate(F.addDays(s.propDate, s.validityDays)) || '-',
      customerType: TYPE_LABEL[s.customerType] || 'Residential'
    };
  }

  /* ================================================================== */
  /* PAGE 1 - COVER                                                      */
  /* ================================================================== */
  // Change only the photographic cover background. All live overlays, original
  // branding, residential artwork, and subsequent pages remain unchanged.
  const COVER_ARTWORK = {
    residential: ['assets/images/cover-editable-background.png', 'KTM Energy Experts solar proposal cover artwork'],
    commercial: ['assets/images/cover-commercial-background.webp', 'Illustrative commercial solar office campus cover — AI-generated architectural concept'],
    industrial: ['assets/images/cover-industrial-background.webp', 'Illustrative industrial rooftop solar facility cover — AI-generated architectural concept'],
    rwa: ['assets/images/cover-rwa-background.webp', 'Illustrative housing society rooftop solar cover — AI-generated architectural concept']
  };
  function renderCover(s, f, v) {
    const cover = $('coverArtwork');
    if (cover) {
      const choice = COVER_ARTWORK[s.customerType];
      const [src, alt] = Array.isArray(choice) ? choice : COVER_ARTWORK.residential;
      if (cover.getAttribute('src') !== src) cover.setAttribute('src', src);
      cover.alt = alt;
    }
    const coverContent = CONTENT.cover;
    const coverLabels = coverContent.labels;
    set('v_coverEyebrow', tpl(coverContent.eyebrowByType[s.customerType] || (s.customerType === 'rwa' ? 'RWA / HOUSING SOCIETY SOLAR PROPOSAL' : coverContent.eyebrowByType.residential), v));
    set('v_coverTitle1', coverContent.titleLine1);
    set('v_coverTitle2', coverContent.titleLine2);
    set('v_coverPreparedLabel', coverLabels.preparedFor);
    set('v_coverApproval', coverContent.approvalLine);
    set('v_coverLiveTitle1', coverContent.titleLine1);
    set('v_coverLiveTitle2', coverContent.titleLine2);
    set('v_coverSubtitle1', coverContent.subtitleLine1);
    set('v_coverSubtitle2', coverContent.subtitleLine2);
    set('v_coverSky1', coverContent.skyLine1);
    set('v_coverSky2', coverContent.skyLine2);
    set('v_coverLivePrepared', coverLabels.preparedFor);
    set('v_coverCapacityKpiLabel', coverLabels.capacityKpi);
    set('v_coverSavingsKpiLabel', coverLabels.savingsKpi);
    set('v_coverFooterBrand', coverContent.footerBrand);
    set('v_coverFooterTagline', coverContent.footerTagline);
    setHTML('v_coverBenefits', (coverContent.benefits || []).map((item, index) =>
      '<div class="cover-live-benefit"><span class="cover-live-benefit-icon" aria-hidden="true">' + (index + 1) + '</span><span><strong>' + esc(item.title) + '</strong><small>' + esc(item.desc) + '</small></span></div>'
    ).join(''));
    const factLabels = [
      ['v_coverFactLocation', coverLabels.location],
      ['v_coverFactSize', coverLabels.systemSize],
      ['v_coverFactRef', coverLabels.proposalNo],
      ['v_coverFactDate', coverLabels.coverDate]
    ];
    factLabels.forEach(([id, label]) => { const node = $(id)?.querySelector('.cover-fact__label'); if (node) node.textContent = label || ''; });
    const systemTypeLabel = $('v_coverSystemType')?.querySelector('.cover-system-type__label');
    if (systemTypeLabel) systemTypeLabel.textContent = coverLabels.systemType || '';
    set('v_coverCustName', (s.custName || '').trim() || 'Customer Name');
    set('v_coverCustAddress', (s.custAddress || '').trim() || 'Site Address');
    set('v_coverCapacityLabel', CONTENT.cover.labels.capacity);
    set('v_coverCapacity', s.capacity + ' kWp');
    set('v_coverDateLabel', CONTENT.cover.labels.date);
    set('v_coverDate', F.fmtDate(s.propDate) || '-');
    set('v_coverValidLabel', CONTENT.cover.labels.validTill);
    set('v_coverValid', v.validTill);
    set('v_coverRefLabel', CONTENT.cover.labels.reference);
    set('v_coverRef', s.propRef);
    set('v_coverVersion', 'v' + s.propVersion);
    const pb = $('v_coverPrepRow');
    if (pb) pb.style.display = s.prepName ? '' : 'none';
    set('v_coverPrepLabel', CONTENT.cover.labels.preparedBy);
    set('v_coverPrepBy', s.prepName);
    set('v_coverBadgeKwp', s.capacity + ' kWp');
    // Lead with estimated first-year solar savings; commercial pricing remains on Investment.
    set('v_coverBadgeGen', F.fmtINR(f.annualSaving));
    set('v_coverStatYears', s.statYears);
    set('v_coverStatProjects', s.statProjects);
    set('v_coverStatCapacity', s.statCapacity);
    set('v_coverStat4', CONTENT.cover.footerStat4);

    // Visible text overlays use the same IDs/state as the rest of the proposal.
    // Fit in artwork coordinates (not transformed preview coordinates). Reset on
    // every render so shorter edits grow back; fonts.ready triggers another render.
    const artwork = document.querySelector('.ktm-cover__artwork');
    if (artwork && artwork.clientWidth) {
      const costLabel = artwork.querySelector('.ktm-cover__cost-label');
      if (costLabel) costLabel.style.fontSize = (22 * artwork.clientWidth / 1060) + 'px';
      artwork.querySelectorAll('[data-cover-font]').forEach((el) => {
        let size = Number(el.dataset.coverFont) * artwork.clientWidth / 1060;
        el.style.fontSize = size + 'px';
        el.title = el.textContent;
        while (size > 4 && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)) {
          size = Math.max(4, size - 0.5);
          el.style.fontSize = size + 'px';
        }
      });
    }

    // Keep the cover artwork unobstructed. Customer links still serve request
    // actions and WhatsApp sharing; portfolio QR codes remain on later pages.
  }

  /* ================================================================== */
  /* PAGE 2 - EXECUTIVE SUMMARY                                          */
  /* ================================================================== */
  function renderExec(s, f, v) {
    const E = CONTENT.exec;
    set('v_exEyebrow', tpl(E.eyebrow, v));
    set('v_exHeading', tpl(E.heading, v));
    set('v_exSub', root.Bess.included(s) ? 'Solar system highlights • battery supplement on pages '+pageNum('pageBessOverview')+'–'+pageNum('pageBessAssessment') : tpl(E.sub, v));
    set('v_exCustomerLine', s.custName ? ('Prepared exclusively for ' + s.custName +
      (s.custAddress ? ' • ' + s.custAddress : '')) : '');

    // Legacy DOM IDs are retained for saved layouts; opening highlights are non-financial.
    const h = E.systemHeroLabels;
    set('v_exHeroNet', F.fmtNum(f.annualGen / 12) + ' kWh');
    set('v_exHeroNetLabel', h.generation);
    set('v_exHeroSave', f.installedKwp.toLocaleString('en-IN', { maximumFractionDigits: 3 }) + ' kWp');
    set('v_exHeroSaveLabel', h.installed);
    set('v_exHeroPayback', f.co2Annual.toFixed(1) + ' t');
    set('v_exHeroPaybackLabel', h.carbon);
    set('v_exHeroLifetime', '24/7');
    set('v_exHeroLifetimeLabel', h.monitoring || 'Remote Monitoring Access');

    const k = E.systemKpis;
    const tiles = [
      { l: k.capacity, val: s.capacity + ' kWp', icon: 'panel' },
      { l: k.modules, val: f.moduleCount ? f.moduleCount + ' × ' + f.moduleWattage + ' Wp' : '-', icon: 'grid2' },
      { l: k.inverter, val: inverterBankText(f, s), icon: 'bolt' },
      { l: k.arrayArea, val: f.arrayArea ? Math.round(f.arrayArea) + ' m²' : '-', icon: 'target' },
      { l: k.technology, val: s.moduleTech || 'To be confirmed', icon: 'panel' },
      { l: k.roof, val: s.roofType || 'To be confirmed', icon: 'home' },
      { l: k.annualGen || 'Estimated Year-1 Generation', val: F.fmtNum(f.annualGen) + ' kWh', icon: 'sun' },
      { l: k.lifetimeGen, val: (f.lifetimeGen / 1000).toLocaleString('en-IN', { maximumFractionDigits: 1 }) + ' MWh', icon: 'leaf' }
    ];
    setHTML('v_exKpis', tiles.map((t) =>
      '<div class="kpi-tile">' + I.chip(t.icon, 30) +
      '<div class="kpi-l">' + esc(t.l) + '</div>' +
      '<div class="kpi-v">' + esc(t.val) + '</div></div>').join(''));

    set('v_exKpiLabel', E.kpiSectionLabel);

    /* what you are getting */
    set('v_exIncludedLabel', E.includedSectionLabel);
    set('v_exIncludedIntro', tpl(E.includedIntro, v));
    const items = CONTENT.pageSolution.included.map((it) => ({
      icon: it.icon || 'check', t: it.title,
      d: it.mode ? modeDesc(it.mode, s) : it.desc
    }));
    items.push({ icon: 'shield', t: '25-Year Performance Warranty', d: 'Backed by OEM warranties and our 1-year workmanship promise.' });
    items.push({ icon: 'doc', t: 'Net-Metering & Subsidy Procedure', d: 'End-to-end DISCOM application and PM Surya Ghar paperwork handled for you.' });
    setHTML('v_exIncluded', items.map((it) =>
      '<div class="inc-item">' + I.get(it.icon, 17, '#F2811D') +
      '<div><div class="inc-t">' + esc(it.t) + '</div>' +
      '<div class="inc-d">' + esc(it.d) + '</div></div></div>').join(''));

    set('v_exEffectiveHint', '');
    show('v_exEffectiveHint', false);
    set('v_exTraceNote', E.systemNote);
  }

  function modeDesc(mode, s) {
    const map = {
      module: s.moduleMake + ' - ' + (f_moduleLine(s)),
      inverter: s.inverterMake + '.',
      mount: s.mountMake + '.',
      cable: s.cableMake + ' cables & protection.'
    };
    return map[mode] || '';
  }
  function f_moduleLine(s) {
    return (s.moduleTech ? s.moduleTech + ' modules.' : 'modules.');
  }

  /* ================================================================== */
  /* PAGE - SYSTEM OPTIONS COMPARISON (visible when 2+ options saved)    */
  /* ================================================================== */
  const OPTION_FIELDS = ['capacity', 'genFactor', 'moduleMake', 'moduleModel', 'moduleWattage', 'moduleTech',
    'inverterMake', 'inverterModel', 'inverterKw', 'inverterCount', 'inverterMixed', 'inverterBankMode', 'inverterBank',
    'costPerWp', 'gstPercent', 'tariff', 'escalation',
    'degradation', 'subsidyOverride', 'rwaEligibleKwp'];

  function optionFinance(opt, s) {
    const fields = Object.assign({}, opt.fields || {});
    /* Options capture the form's ₹/Wp value; the engine works in ₹/kWp. An
       option saved before that switch still carries its own costPerKwp, which
       the merge below applies unchanged. */
    if (fields.costPerWp !== undefined) {
      fields.costPerKwp = String((parseFloat(fields.costPerWp) || 0) * 1000);
    }
    const merged = Object.assign({}, s, fields);
    merged.options = []; /* no recursion inside option computations */
    if (merged.inverterMixed) {
      const bp = (root.Engineering && typeof root.Engineering.inverterBankPlan === 'function')
        ? root.Engineering.inverterBankPlan(merged) : null;
      if (bp && bp.ok) {
        merged.inverterKw = String(bp.totalKw);
        merged.inverterCount = '1';
      } else merged.inverterMixed = false;
    }
    return F.compute(merged);
  }

  function renderOptions(s /*, f, v */) {
    const P = CONTENT.pageOptions;
    const opts = (s.options || []).slice(0, 4);
    set('v_opEyebrow', P.eyebrow);
    set('v_opHeading', P.heading);
    set('v_opSub', root.Bess.included(s) ? 'Solar-only options • the battery supplement is proposal-level and priced separately.' : P.sub);
    set('v_opPara', P.para);
    set('v_opTableLabel', P.tableLabel);
    set('v_opBoldNote', opts.length ? P.boldNote : '');
    set('v_opNote', P.note);

    const cols = opts.map((o) => ({ name: o.name, fin: optionFinance(o, s), rec: !!o.recommended }));
    let html = '<thead><tr><th class="opt-metric"></th>' + cols.map((c) =>
      '<th>' + esc(c.name) + (c.rec ? '<span class="opt-rec">' + esc(P.recommendedBadge) + '</span>' : '') + '</th>'
    ).join('') + '</tr></thead><tbody>';

    const bestIndex = (rawVals, mode) => {
      const nums = rawVals.map((x) => (isFinite(x) ? x : NaN));
      if (nums.filter((n) => !isNaN(n)).length < 2) return -1;
      let bi = -1, bv = mode === 'min' ? Infinity : -Infinity;
      nums.forEach((n, i) => {
        if (isNaN(n)) return;
        if (mode === 'min' ? n < bv : n > bv) { bv = n; bi = i; }
      });
      return bi;
    };

    const m = P.metrics;
    const rows = [
      { label: m.capacity, vals: cols.map((c) => c.fin.capacity + ' kWp') },
      { label: m.modules, vals: cols.map((c) => c.fin.moduleCount ? c.fin.moduleCount + ' × ' + c.fin.moduleWattage + ' Wp' : '-') },
      { label: m.annualGen, vals: cols.map((c) => c.fin.annualGen), fmt: (x) => F.fmtNum(x) + ' kWh', best: 'max' },
      { label: m.annualSaving, vals: cols.map((c) => c.fin.annualSaving), fmt: F.fmtINR, best: 'max' },
      { label: m.netInvestment, vals: cols.map((c) => c.fin.netInvestment), fmt: F.fmtINR, best: 'min' },
      { label: m.costPerWp, vals: cols.map((c) => c.fin.costPerWp), fmt: (x) => '₹' + (Math.round(x * 10) / 10) + ' / Wp', best: 'min' },
      { label: m.payback, vals: cols.map((c) => c.fin.payback), fmt: (x) => isFinite(x) ? x.toFixed(1) + ' yrs' : '-', best: 'min' },
      { label: m.irr, vals: cols.map((c) => c.fin.irr), fmt: (x) => isFinite(x) ? x.toFixed(1) + '%' : '-', best: 'max' },
      { label: m.lifetime, vals: cols.map((c) => c.fin.lifetimeSaving), fmt: F.fmtINR, best: 'max' },
      { label: m.co2, vals: cols.map((c) => c.fin.co2Annual), fmt: (x) => x.toFixed(1) + ' t/yr', best: 'max' }
    ];
    rows.forEach((r) => {
      const bi = r.best ? bestIndex(r.vals, r.best) : -1;
      html += '<tr><td class="opt-metric">' + esc(r.label) + '</td>' +
        r.vals.map((val, i) => {
          const text = r.fmt ? r.fmt(val) : String(val);
          return '<td' + (i === bi ? ' class="best"' : '') + '>' + esc(text) + '</td>';
        }).join('') + '</tr>';
    });
    html += '</tbody>';
    setHTML('v_opTable', html);
    /* at-a-glance chips - computed winners from the same comparison */
    const oldChips = document.getElementById('v_opChips');
    if (oldChips) oldChips.remove();
    if (opts.length >= 2) {
      const chips = document.createElement('div');
      chips.className = 'opt-chips';
      chips.id = 'v_opChips';
      const finite = (xs) => xs.map((x) => isFinite(x) ? x : NaN);
      const pick = (vals, mode) => {
        const nums = finite(vals);
        let bi = -1, bv = mode === 'min' ? Infinity : -Infinity;
        nums.forEach((n, i) => { if (!isNaN(n) && (mode === 'min' ? n < bv : n > bv)) { bv = n; bi = i; } });
        return bi;
      };
      const mk = (label, o, fin, detail) =>
        '<div class="opt-chip"><div class="oc-l">' + esc(label) + '</div>' +
        '<div class="oc-v">' + esc(o.name) + '</div>' +
        '<div class="oc-s">' + detail + '</div></div>';
      const iInv = pick(cols.map((c) => c.fin.netInvestment), 'min');
      const iPay = pick(finite(cols.map((c) => c.fin.payback)), 'min');
      const iLife = pick(cols.map((c) => c.fin.lifetimeSaving), 'max');
      chips.innerHTML =
        '<div class="oc-lead">' + esc(P.chipsLead || 'At a glance') + '</div>' +
        (iInv >= 0 ? mk(P.chips.invest, opts[iInv], cols[iInv].fin, F.fmtINR(cols[iInv].fin.netInvestment)) : '') +
        (iPay >= 0 ? mk(P.chips.payback, opts[iPay], cols[iPay].fin, cols[iPay].fin.payback.toFixed(1) + ' yrs') : '') +
        (iLife >= 0 ? mk(P.chips.lifetime, opts[iLife], cols[iLife].fin, F.fmtINR(cols[iLife].fin.lifetimeSaving)) : '');
      const anchor = document.getElementById('v_opBoldNote');
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(chips, anchor.nextSibling);
    }

  }

  /* ================================================================== */
  /* PAGE 3 - ABOUT                                                      */
  /* ================================================================== */
  const ABOUT_PHOTOS = {
    residential: ['assets/images/about-residential-solar.jpg', 'Illustrative residential solar pergola with outdoor dining terrace', 'assets/images/masters/about-residential-solar-4k.webp'],
    commercial: ['assets/images/about-commercial-solar.jpg', 'Illustrative commercial rooftop solar', 'assets/images/masters/about-commercial-solar-4k.webp'],
    industrial: ['assets/images/page-about.jpg', 'Industrial rooftop solar facility', 'assets/images/masters/about-industrial-solar-4k.webp'],
    rwa: ['assets/images/about-rwa-solar.jpg', 'Illustrative housing society rooftop solar', 'assets/images/masters/about-rwa-solar-4k.webp']
  };
  function renderAboutPhoto(s) {
    const img = $('img_about');
    if (!img) return;
    const override = root.__qsPageImages && root.__qsPageImages.img_about;
    // Uploaded images remain proposal-specific. Customer View applies saved
    // uploads before rendering, so recognise those non-default sources too.
    const isDefault = Object.values(ABOUT_PHOTOS).some(([src]) => new URL(src, document.baseURI).href === img.src);
    // This tall pergola image needs its full frame, not a centre-cropped slot.
    // Uploaded photos and other categories retain their existing treatment.
    $('pageAbout')?.classList.toggle('about-full-photo', !override && isDefault && (!ABOUT_PHOTOS[s.customerType] || s.customerType === 'residential'));
    if (override || !isDefault) {
      if (override && img.getAttribute('src') !== override) img.setAttribute('src', override);
      img.removeAttribute('data-print-src');
      img.alt = 'About KTM Energy Experts — proposal image';
      return;
    }
    const choice = ABOUT_PHOTOS[s.customerType];
    const [src, alt, printSrc] = Array.isArray(choice) ? choice : ABOUT_PHOTOS.residential;
    if (img.getAttribute('src') !== src) img.setAttribute('src', src);
    img.alt = alt;
    img.setAttribute('data-print-src', printSrc);
  }
  function renderAbout(s, f, v) {
    renderAboutPhoto(s);
    const P = CONTENT.pageAbout;
    set('v_abEyebrow', tpl(P.eyebrow, v));
    setHTML('v_abHeading', esc(P.heading1) + '<br>' + esc(P.heading2));
    set('v_abPara1', P.para1);
    set('v_abPara2', P.para2);
    set('v_abPara3', P.para3);
    set('v_abSectionLabel', P.sectionLabel);
    setHTML('v_abStats', P.stats.map((it) =>
      '<div class="card stat-card">' + I.chip(it.icon, 34) +
      '<div class="card-value">' + esc(it.value) + '</div>' +
      '<div class="card-title">' + esc(it.title) + '</div>' +
      '<div class="card-desc">' + esc(it.desc) + '</div></div>').join(''));
    setHTML('v_abFeatures', P.features.map((it) =>
      '<div class="card feat-card">' + I.chip(it.icon, 28, 'var(--cream-2)', '#D96A0E') +
      '<div><div class="feat-t">' + esc(it.title) + '</div>' +
      '<div class="feat-d">' + esc(it.desc) + '</div></div></div>').join(''));
  }

  /* ================================================================== */
  /* PAGE 4 - WHY ROOFTOP SOLAR                                          */
  /* ================================================================== */
  function renderWhySolar(s, f, v) {
    const P = CONTENT.pageWhySolar;
    set('v_wsHeading', P.heading);
    set('v_wsSub', P.sub);
    set('v_wsPara', P.para);
    setHTML('v_wsBenefits', P.benefits.map((b) => {
      const desc = b.desc.indexOf('{') >= 0 ? tpl(b.desc, v) : b.desc;
      return '<div class="card benefit-card">' + I.chip(b.icon, 30) +
        '<div class="card-title">' + esc(b.title) + '</div>' +
        '<div class="card-desc">' + esc(desc) + '</div></div>';
    }).join(''));

    /* No invented bill or fixed-charge floor. This is an energy-offset
       illustration, not a DISCOM bill/settlement or guaranteed cash saving. */
    show('v_wsBillSlashCard', f.monthlyBill > 0);
    $('pageWhySolar')?.classList.toggle('has-bill', f.monthlyBill > 0);
    set('v_bscBeforeVal', F.fmtINR(f.monthlyBill) + ' / mo');
    set('v_bscAfterVal', F.fmtINR(f.monthlyBillAfter) + ' / mo');
    set('v_bscSavedVal', F.fmtINR(f.monthlyBillSaving) + ' / mo');
    set('v_bscSavedYr', '≈ ' + F.fmtINR(f.monthlyBillSaving * 12) + ' offset / yr');
    const billBar = $('v_bscAfterBar');
    if (billBar) billBar.style.width = (f.monthlyBill > 0 ? f.monthlyBillAfter / f.monthlyBill * 100 : 0) + '%';

  }

  /* ================================================================== */
  /* PAGE 5 - PROPOSED SOLUTION                                          */
  /* ================================================================== */
  function renderSolution(s, f, v) {
    const P = CONTENT.pageSolution;
    set('v_soHeading', P.heading);
    set('v_soSub', P.sub);
    set('v_soPara', P.para);
    const dyn = [
      { icon: 'target', title: s.capacity + ' kWp', desc: 'Recommended System Capacity' },
      { icon: 'sun', title: '≈ ' + F.fmtNum(f.annualGen) + ' kWh', desc: 'Estimated Annual Energy Generation (Year 1)' },
      { icon: 'panel', title: f.moduleCount + ' × ' + f.moduleWattage + ' Wp', desc: (s.moduleTech || 'Solar') + ' Modules - ' + s.moduleMake }
    ];
    setHTML('v_soSpecs', dyn.concat(P.specs).map((it) =>
      '<div class="card spec-card">' + I.chip(it.icon, 28) +
      '<div class="spec-t">' + esc(it.title) + '</div>' +
      '<div class="card-desc">' + esc(it.desc) + '</div></div>').join(''));

  }

  /* ================================================================== */
  /* PAGE 6 - TECHNICAL SPECIFICATION                                    */
  /* ================================================================== */
  function renderTechSpec(s, f, v) {
    const P = CONTENT.pageTechSpec;
    set('v_tsHeading', P.heading);
    set('v_tsSub', P.sub);
    set('v_tsPara', P.para);

    /* system overview diagram (inline SVG, explicit colours) */
    set('v_tsDiagramTitle', P.diagramTitle);
    setHTML('v_tsDiagram', systemDiagram(s, f, P, v));
    set('v_tsDiagramNote', tpl(P.diagramLabels.note, v));

    set('v_tsGroupsLabel', P.groupsLabel);
    const rows = [];
    /* `group` tags the engineering block so the CSS can compact it; it is the
       longest group on the page and the only one whose length varies with what
       the engine could actually calculate. */
    const addRows = (group, list) => {
      const eng = group.indexOf('ENGINEERING') === 0 || group === 'SITE DATA';
      rows.push('<tr class="spec-group"><td colspan="2">' + esc(group) + '</td></tr>');
      list.forEach(([k, val]) => {
        rows.push('<tr' + (eng ? ' class="is-eng"' : '') +
          '><td class="spec-k">' + esc(k) + '</td><td class="spec-v">' + esc(val) + '</td></tr>');
      });
    };
    addRows('SOLAR MODULES', [
      ['Make', s.moduleMake],
      ['Technology', s.moduleTech || '-'],
      ['Rated Power', f.moduleWattage + ' Wp per module'],
      ['Module Efficiency', (f.arrayArea > 0 && f.moduleCount > 0)
        ? (f.moduleWattage * f.moduleCount / (f.arrayArea * 1000) * 100).toFixed(1) + ' % (STC, from datasheet dimensions)' : '-'],
      ['Quantity', f.moduleCount + ' modules'],
      // Keep engineering values numeric until final formatting. fmtNum returns
      // grouped text (e.g. "1,036"), which cannot be used in arithmetic.
      // The contracted figure is printed alongside whenever whole modules land
      // above it, so the page never shows two unexplained capacities.
      ['Installed Array Size', Number.isFinite(f.installedKwp) && f.installedKwp > 0
        ? f.installedKwp.toLocaleString('en-IN', { maximumFractionDigits: 3 }) + ' kWp' +
          (f.capacityExact ? '' : ' (contracted ' +
            Number(f.contractedKwp).toLocaleString('en-IN', { maximumFractionDigits: 3 }) + ' kWp)')
        : '-'],
      ['Total Module Area', f.arrayArea ? Math.round(f.arrayArea) + ' m² (≈ ' + Math.round(f.arrayArea * 10.764) + ' sq.ft)' : '-'],
      ['Performance Warranty', CONTENT.shared.warrantyLine]
    ]);
    /* Selected inverter's own datasheet row from the merged catalogue -
       datasheet figures only, never invented. A legacy save without a model
       falls back to the same closest-by-kW row the equipment selector's
       auto-pick would have chosen (within its 1 kW tolerance). Equivalent
       and Custom makes resolve through the selector's own logic, so the
       table shows the same datasheet model the selector picked. */
    /* A mixed-rating bank states each unit by its own datasheet model and the
       true bank total; everything else resolves the single selected model. */
    const mixed = (function () {
      try {
        if (!s.inverterMixed || !root.Engineering || typeof root.Engineering.inverterBankPlan !== 'function') return null;
        const bp = root.Engineering.inverterBankPlan(s);
        return bp && bp.ok ? bp : null;
      } catch (e) { return null; }
    })();
    const invRow = mixed ? null : (() => {
      try {
        const cat = root.EquipmentStore && root.EquipmentStore.cat ? root.EquipmentStore.cat() : (root.CATALOGUE_DATA || {});
        const rows = (cat.inverters || []).filter((r) => r && String(r.make || '') === String(s.inverterMake || ''));
        const exact = rows.find((r) => String(r.model || '') === String(s.inverterModel || '')) || null;
        if (exact || !s.inverterMake || !(f.inverterUnitKw > 0)) return exact;
        if (s.inverterModel || !rows.length) {
          return (root.EquipmentStore && root.EquipmentStore.datasheetRow)
            ? root.EquipmentStore.datasheetRow('inverters', s.inverterMake, s.inverterModel, f.inverterUnitKw) : null;
        }
        let best = null, bestD = Infinity;
        rows.forEach((r) => { const k = Number(r.kw); if (isFinite(k)) { const d = Math.abs(k - f.inverterUnitKw); if (d < bestD) { bestD = d; best = r; } } });
        return (best && bestD <= 1) ? best : null;
      } catch (e) { return null; }
    })();
    const bank = f.inverterUnits > 1 && !mixed;
    const unitNumbers = (list) => [...new Set(list.filter((v) => v !== null && v !== undefined && v !== ''))];
    const mixedAllDatasheet = mixed ? mixed.units.every((u) => !u.isCustom) : true;
    const dcEff = [];
    if (mixed) {
      const vm = unitNumbers(mixed.units.map((u) => u.row.vmaxDc));
      const ef = unitNumbers(mixed.units.map((u) => u.row.efficiency));
      if (vm.length) dcEff.push(vm.join(' / ') + ' V');
      else if (s.inverterVmaxDc) dcEff.push(s.inverterVmaxDc + ' V (design basis)');
      if (ef.length) dcEff.push(ef.join(' / ') + ' %');
    } else {
      if (invRow && invRow.vmaxDc) dcEff.push(invRow.vmaxDc + ' V');
      if (invRow && invRow.efficiency) dcEff.push(invRow.efficiency + ' %');
    }
    const mpptRatio = [];
    if (mixed) mpptRatio.push(mixed.mpptTotal + ' MPPT inputs total');
    else if (invRow && invRow.mppt) mpptRatio.push(invRow.mppt + ' × MPPT' + (bank ? ' per unit' : ''));
    if (Number.isFinite(f.dcAcRatio) && f.dcAcRatio > 0) mpptRatio.push(
      f.dcAcRatio.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' : 1');
    /* With no installed array the ratio is undefined; say so instead of
       leaving the cell as a bare MPPT count. */
    else if (mpptRatio.length) mpptRatio.push('-');
    const invTypeText = (() => {
      if (mixed) {
        const phases = unitNumbers(mixed.units.map((u) => u.row.phase));
        const allString = mixed.units.every((u) => u.row.invType === 'String');
        const phaseText = phases.length === 1
          ? (phases[0] === 3 ? 'Three-phase' : phases[0] === 1 ? 'Single-phase' : String(phases[0]))
          : (phases.length > 1 ? 'Three-phase / Single-phase' : '-');
        return (allString ? 'Grid-tied string inverters · ' : '') + phaseText;
      }
      return invRow ? (invRow.invType === 'String' ? 'Grid-tied string inverter · ' : '') +
        (invRow.phase === 3 ? 'Three-phase' : invRow.phase === 1 ? 'Single-phase' : (invRow.phase || '-')) : '-';
    })();
    /* A bank is stated on the rows that already exist - the model carries the
       unit count and the output carries the total - so a multi-inverter job
       adds no rows beyond the optimizer line the design actually uses. A
       mixed bank lists its units in the model cell and the rating sum in the
       output cell, so it adds no rows either. */
    const mixedProtection = mixed ? unitNumbers(mixed.units.map((u) => u.row.ip)).join(' / ') : '';
    const invRows = [
      ['Make', mixed ? unitNumbers(mixed.units.map((u) => u.make)).join(' · ') : s.inverterMake],
      ['Model', mixed
        ? mixed.units.map((u) => u.model + (u.qty > 1 ? ' × ' + u.qty : '')).join(' · ')
        : ((invRow && invRow.model) || s.inverterModel || '-') + (bank ? ' × ' + f.inverterUnits + ' units' : '')],
      ['Type', invTypeText],
      ['Rated Output', mixed
        ? mixed.totalKw + ' kW total (' +
          mixed.units.map((u) => (u.qty > 1 ? u.qty + ' × ' : '') + u.kw).join(' + ') + ' kW)'
        : (bank
          ? f.inverterKw + ' kW total (' + f.inverterUnits + ' × ' + f.inverterUnitKw + ' kW)'
          : f.inverterKw + ' kW')],
      ['Max. DC Input & Efficiency', dcEff.length ? dcEff.join(' · ') + (mixedAllDatasheet ? ' (per datasheet)' : ' (per datasheet / specified rating)') : '-'],
      ['MPPT / DC-AC Ratio', mpptRatio.length ? mpptRatio.join(' · ') : '-'],
      ['Protection', mixed
        ? (mixedProtection ? mixedProtection + ' (per datasheet)' : '-')
        : (invRow && invRow.ip ? invRow.ip + ' (per datasheet)' : '-')],
      ['Monitoring', 'Wi-Fi real-time generation monitoring (mobile app)']
    ];
    /* Optimizers print only when the design actually uses them, with the
       count the engineering pass derived - never a guessed quantity. */
    try {
      const st = (root.Engineering && typeof root.Engineering.string === 'function')
        ? root.Engineering.string(s, { moduleCount: f.moduleCount }) : null;
      const oc = st && st.ok ? st.optimizerCounts : null;
      if (oc && oc.total > 0) {
        const at = invRows.findIndex((r) => r[0] === 'Rated Output');
        invRows.splice(at < 0 ? invRows.length : at + 1, 0,
          ['Optimizers', oc.total + ' × ' + st.optimizer.model + ' power optimizers']);
      }
    } catch (e) { /* catalogue unavailable: no optimizer claim */ }
    addRows('INVERTER', invRows);
    // Proposal-stage presentation. Engineering calculations and checks remain
    // in the staff panel; unverified design outputs do not become customer claims.
    addRows('MOUNTING & CABLING', [
      ['Structure', [s.mountMake, s.roofType].filter(Boolean).join(' · ') || '-'],
      /* The walkway is part of the mounting scope, not an extra line item: it goes
         up with the structure so the array can be cleaned and serviced. It gets
         its own row so it can carry its own icon. */
      ['Walkway', 'Access walkway with handrail, along the array for cleaning and servicing.'],
      ['Cabling & Protection', s.cableMake],
      ['Earthing', 'Copper-bonded earth electrodes & GI strips, per IS 3043 (verified by site soil testing).'],
      ['Lightning Protection', 'Copper air-termination & down conductors, per IS/IEC 62305 (per site risk assessment).']
    ]);
    if (s.availableArea) addRows('SITE', [
      ['Roof Area', 'Available ' + s.availableArea + ' m² · requirement ≈ ' + Math.ceil(f.requiredArea || 0) + ' m² — final layout subject to site verification' +
        (Number(s.availableArea) < Math.ceil(f.requiredArea || 0) ? '. Estimated requirement exceeds available area.' : '.')]
    ]);
    /* Measured site data from the address fetch - shown only when it was
       actually resolved, so the page never invents a site resource. */
    const siteGeoRows = [];
    if (s.siteGeoName) {
      siteGeoRows.push(['Site Location', s.siteGeoName +
        (Number(s.siteGeoLat) ? ' (' + Number(s.siteGeoLat).toFixed(2) + '°N, ' + Number(s.siteGeoLng).toFixed(2) + '°E)' : '')]);
    }
    if (s.nasaGhi) {
      siteGeoRows.push(['Solar Resource (NASA POWER)', Number(s.nasaGhi).toLocaleString('en-IN', { maximumFractionDigits: 2 }) + ' kWh/m²/yr GHI' +
        (s.nasaWindowStart ? ' · ' + s.nasaWindowStart + ' → ' + s.nasaWindowEnd : '') +
        (s.nasaElevation ? ' · elevation ' + Number(s.nasaElevation).toFixed(0) + ' m' : '') +
        (s.nasaWind ? ' · mean wind ' + Number(s.nasaWind).toFixed(1) + ' m/s' : '')]);
    }
    if (siteGeoRows.length) addRows('SITE DATA', siteGeoRows);
    addRows('ENGINEERING DESIGN BASIS', [
      ['Design standards', 'IEC 62548 · IEC 62109 · IEC 61730 · IS 732 · IS 875 (Part 3):2015 · IS 3043 · IS/IEC 62305'],
      ['Structure life', '10 years (galvanized steel mounting structure)'],
      ['Basic wind speed', (s.windSpeed ? s.windSpeed + ' m/s' : '-') + ' (per IS 875 (Part 3):2015)'],
      ['Proposal-stage design', root.StateStore.engineeringNote(s)]
    ]);
    $('pageTechSpec').classList.toggle('has-site-area', !!s.availableArea);
    setHTML('v_tsTable', rows.join(''));
    set('v_tsNoteLabel', P.noteLabel);
    set('v_tsNote', P.note + ' All listed values are sourced from manufacturer datasheets and applicable Indian standards and verified at the time of quotation.');
    const refs = [
      [s.pvsystUrl, P.refsPvsyst, 'chart'],
      [s.arkaUrl, P.refsArka, 'sun']
    ].map(([url, label, icon]) => [safeHttpUrl(url), label, icon]).filter(r => r[0]);
    const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return String(u).replace(/^https?:\/\//, '').split('/')[0]; } };
    show('v_tsRefsWrap', refs.length > 0);
    if (refs.length) {
      set('v_tsRefsLabel', P.refsLabel);
      setHTML('v_tsRefs', refs.map(([u, label, icon]) =>
        '<div class="ts-ref"><div class="tr-icon">' + I.get(icon, 14, '#D96A0E') + '</div>' +
        '<div class="tr-body"><div class="tr-l">' + esc(label) + '</div>' +
        '<div class="tr-v"><a href="' + esc(u) + '" target="_blank" rel="noopener noreferrer">' +
        esc(host(u)) + '</a></div></div></div>').join(''));
      set('v_tsRefsNote', P.refsNote);
    }
  }

  /* Customer-facing illustrated grid-tied overview, not a construction SLD.
     The property/load bus is BEFORE the bidirectional meter. Both the meter
     and utility connection carry import/export; the house is not a grid branch
     downstream of the meter as in the old diagram. All artwork is inline SVG
     so it stays sharp, offline-ready and present in customer/PDF exports. */
  function systemDiagram(s, f, P, v) {
    const L = P.diagramLabels;
    const vars = Object.assign({
      moduleCount: f.moduleCount || '-', moduleWattage: f.moduleWattage || '-',
      inverterRating: inverterBankText(f, s)
    }, v || {});
    const navy = '#17354A', muted = '#64788A', dc = '#EC841F', ac = '#347A9A';
    const ctx = document.createElement('canvas').getContext('2d');
    // A fixed, self-contained font works identically in SVG-as-image PDF capture.
    const measure = (text, size, weight) => {
      if (!ctx) return String(text).length * size * 0.6;
      ctx.font = weight + ' ' + size + 'px Arial';
      return ctx.measureText(String(text)).width;
    };
    function caption(key, x, y, text, width, size, color, weight, maxLines) {
      const full = String(text == null ? '' : text).trim();
      if (!full) return '';
      const lines = []; let line = '';
      full.split(/\s+/).forEach(word => {
        const next = line ? line + ' ' + word : word;
        if (line && measure(next, size, weight) > width) { lines.push(line); line = word; }
        else line = next;
      });
      if (line) lines.push(line);
      const visible = lines.slice(0, maxLines || 1);
      visible.forEach((value, i) => {
        const clipped = measure(value, size, weight) > width || (i === visible.length - 1 && lines.length > visible.length);
        if (clipped) {
          while (value && measure(value + '…', size, weight) > width) value = value.slice(0, -1);
          visible[i] = value.trimEnd() + '…';
        }
      });
      return '<g data-diagram-label="' + key + '" data-label-left="' + (x - width / 2) + '" data-label-width="' + width + '">' +
        '<title>' + esc(full) + '</title>' + visible.map((value, i) =>
          '<text x="' + x + '" y="' + (y + i * 13) + '" text-anchor="middle" font-family="Arial, sans-serif" font-size="' + size +
          '" font-weight="' + weight + '" fill="' + color + '">' + esc(value) + '</text>').join('') + '</g>';
    }
    function wire(from, to, d, type, both) {
      const marker = type === 'dc' ? 'qs-dc-arrow' : 'qs-ac-arrow';
      return '<path data-flow-from="' + from + '" data-flow-to="' + to + '" data-flow-direction="' + (both ? 'both' : 'forward') +
        '" d="' + d + '" fill="none" stroke="' + (type === 'dc' ? dc : ac) + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"' +
        (both ? ' marker-start="url(#' + marker + ')"' : '') + ' marker-end="url(#' + marker + ')"/>';
    }
    // Device details are intentionally generic: no invented brand, breaker rating,
    // inverter model, exact array layout, phase count or certified protection claim.
    const dcdb = `<g data-component="dcdb">
      <ellipse cx="176" cy="112" rx="27" ry="5" fill="#17354A" opacity=".06"/>
      <path d="M155 49 L161 44 H198 V103 L193 108" fill="#DDE5EB"/>
      <rect x="153" y="49" width="40" height="59" rx="5" fill="url(#qs-metal)" stroke="#BCCAD5"/>
      <rect x="157" y="52" width="32" height="4" rx="1" fill="${dc}"/>
      <rect x="159" y="62" width="28" height="27" rx="3" fill="#E7EDF2" stroke="#CED9E1"/>
      <rect x="164" y="67" width="7" height="15" rx="1" fill="#FFF" stroke="#9BAEBB"/>
      <rect x="175" y="67" width="7" height="15" rx="1" fill="#FFF" stroke="#9BAEBB"/>
      <path d="M165 71h5m6 0h5" stroke="${dc}" stroke-width="3"/>
      <circle cx="173" cy="98" r="2" fill="#889DAD"/>
    </g>`;
    const inverter = `<g data-component="inverter">
      <ellipse cx="277" cy="112" rx="35" ry="5" fill="#17354A" opacity=".06"/>
      <path d="M250 34 L257 30 H308 V102 L302 109" fill="#D5E0E7"/>
      <rect x="247" y="34" width="55" height="75" rx="9" fill="url(#qs-metal)" stroke="#AFBFCC"/>
      <rect x="253" y="40" width="43" height="3" rx="1.5" fill="${dc}"/>
      <rect x="257" y="49" width="35" height="21" rx="4" fill="${navy}"/>
      <path d="M261 60q4-12 8 0t8 0t8 0" fill="none" stroke="#92D6DE" stroke-width="1.5"/>
      <circle cx="285" cy="45" r="1.5" fill="#4D9C88"/>
      <path d="M258 82h32m-32 5h32m-32 5h32" stroke="#B7C8D3" stroke-width="1.5"/>
      <circle cx="275" cy="100" r="2" fill="#D7E2E8" stroke="#94AAB9"/>
    </g>`;
    const acdb = `<g data-component="acdb">
      <ellipse cx="374" cy="112" rx="27" ry="5" fill="#17354A" opacity=".06"/>
      <path d="M359 49 L365 44 H404 V103 L399 108" fill="#DDE5EB"/>
      <rect x="359" y="49" width="40" height="59" rx="5" fill="url(#qs-metal)" stroke="#BCCAD5"/>
      <rect x="363" y="52" width="32" height="4" rx="1" fill="${ac}"/>
      <rect x="365" y="62" width="28" height="27" rx="3" fill="#E7EDF2" stroke="#CED9E1"/>
      <path d="M369 67v16m9-16v16m9-16v16" stroke="#FFF" stroke-width="5"/>
      <path d="M367 72h23" stroke="${navy}" stroke-width="3"/>
      <circle cx="379" cy="98" r="2" fill="#889DAD"/>
    </g>`;
    const array = `<g data-component="array">
      <circle cx="29" cy="29" r="17" fill="#FFF3D9"/>
      <circle cx="29" cy="29" r="7" fill="#FFCB70"/>
      <path d="M29 17v-4m0 32v-4M17 29h-4m32 0h-4M20 20l-3-3m24 24l-3-3M20 38l-3 3m24-24l-3 3" stroke="${dc}" stroke-width="1.3"/>
      <ellipse cx="72" cy="112" rx="60" ry="6" fill="#17354A" opacity=".07"/>
      <path d="M18 65 L76 91 V111 L18 86Z" fill="#E9E4DB"/>
      <path d="M76 91 L125 65 V85 L76 111Z" fill="#CAD8DE"/>
      <path d="M13 63 L61 36 L130 64 L78 94Z" fill="#8DA2AE"/>
      <path d="M13 63 L78 90 L130 61 V65 L78 95 L13 67Z" fill="#607B8C"/>
      <path d="M26 60 L62 40 L116 61 L78 83Z" fill="url(#qs-panels)" stroke="#D7ECF5" stroke-width="1.4"/>
      <path d="M38 53l54 22M50 47l54 21M40 65l36-20M53 71l36-20M66 77l36-21" stroke="#9ABCCF" stroke-width=".8"/>
      <path d="M30 78l14 6v10l-14-6Z" fill="#F8CE8D" stroke="#BCC5C8"/>
      <path d="M91 89l15-8v11l-15 8Z" fill="#648DA1" stroke="#AFBFCA"/>
    </g>`;
    const home = `<g data-component="home" transform="translate(0 -8)">
      <rect data-property-space x="412" y="2" width="87" height="66" rx="11" fill="#F2F7FA"/>
      <g data-property-art>
      <path d="M430 38 L455 21 L481 38 L476 40 L455 27 L434 41Z" fill="#66859B"/>
      <path d="M435 39 L455 27 L475 40 V62 H435Z" fill="#FFF" stroke="#C3D4DF"/>
      <rect x="452" y="48" width="9" height="14" rx="1" fill="#3B617B"/>
      <rect x="439" y="44" width="8" height="8" rx="1" fill="#EDC185"/>
      <rect x="465" y="44" width="6" height="8" rx="1" fill="#9CC8D4"/>
      </g>
    </g>`;
    const meter = `<g data-component="meter">
      <ellipse cx="543" cy="113" rx="32" ry="5" fill="#17354A" opacity=".06"/>
      <path d="M517 43 L523 38 H571 V103 L565 110" fill="#D5E0E7"/>
      <rect x="514" y="43" width="51" height="67" rx="8" fill="url(#qs-metal)" stroke="#AEBDCB"/>
      <rect x="521" y="52" width="37" height="22" rx="3" fill="#E2F0E8" stroke="#BDCEC4"/>
      <text x="540" y="66" text-anchor="middle" font-family="Arial, sans-serif" font-size="8" fill="#526A61">kWh</text>
      <path d="M525 84h29m-4-3l4 3-4 3" fill="none" stroke="${dc}" stroke-width="1.5"/>
      <path d="M554 93h-29m4-3l-4 3 4 3" fill="none" stroke="${ac}" stroke-width="1.5"/>
      <circle cx="540" cy="102" r="2" fill="#91A5B3"/>
    </g>`;
    const grid = `<g data-component="grid">
      <circle cx="671" cy="66" r="45" fill="#EFF6F9"/>
      <path d="M668 26h9l17 84h-44Z" fill="#E2ECF1" stroke="#55788F" stroke-width="2"/>
      <path d="M662 48l20 17-26 20 34 18m-9-55l-20 17 26 20-33 18M640 46h66M646 65h55M656 85h37" fill="none" stroke="#55788F" stroke-width="1.6"/>
      <path d="M644 47v9m13-9v9m31-9v9m13-9v9" stroke="#7F99AA" stroke-width="2.2"/>
      <path d="M633 109h73" stroke="#C7D8E3" stroke-width="2"/>
    </g>`;
    return '<svg xmlns="http://www.w3.org/2000/svg" width="718" height="180" viewBox="0 -8 718 180" role="img" aria-labelledby="qs-system-title qs-system-desc">' +
      '<title id="qs-system-title">Rooftop solar, protection and utility connection</title>' +
      '<desc id="qs-system-desc">Conceptual grid-tied flow: rooftop panels to DCDB, inverter and ACDB, then the property load bus. Home loads connect to that bus. A bidirectional meter connects the bus to the utility grid for import and export. Not a construction wiring drawing.</desc>' +
      '<defs><linearGradient id="qs-metal" x2="1" y2="1"><stop stop-color="#FFF"/><stop offset="1" stop-color="#EDF2F6"/></linearGradient>' +
      '<linearGradient id="qs-panels" x2="1" y2="1"><stop stop-color="#386982"/><stop offset="1" stop-color="#17384F"/></linearGradient>' +
      '<marker id="qs-dc-arrow" viewBox="0 0 6 6" markerWidth="5" markerHeight="5" refX="5" refY="3" orient="auto-start-reverse" markerUnits="userSpaceOnUse"><path d="M0 0L6 3L0 6Z" fill="' + dc + '"/></marker>' +
      '<marker id="qs-ac-arrow" viewBox="0 0 6 6" markerWidth="5" markerHeight="5" refX="5" refY="3" orient="auto-start-reverse" markerUnits="userSpaceOnUse"><path d="M0 0L6 3L0 6Z" fill="' + ac + '"/></marker></defs>' +
      array + dcdb + inverter + acdb + home + meter + grid +
      wire('array', 'dcdb', 'M126 81H150', 'dc') +
      wire('dcdb', 'inverter', 'M198 81H243', 'dc') +
      wire('inverter', 'acdb', 'M307 81H355', 'ac') +
      wire('acdb', 'property-bus', 'M404 81H455', 'ac') +
      wire('property-bus', 'home', 'M455 81V56', 'ac') +
      wire('property-bus', 'meter', 'M465 81H510', 'ac', true) +
      wire('meter', 'grid', 'M577 81H650', 'ac', true) +
      '<path d="M455 81H465M569 81H577" fill="none" stroke="' + ac + '" stroke-width="2"/><circle data-component="property-bus" cx="455" cy="81" r="3.2" fill="' + ac + '"/>' +
      caption('array', 72, 130, L.array, 130, 11, navy, 700, 2) +
      caption('array-value', 72, 159, tpl(L.arrayValue, vars), 132, 9, muted, 400, 1) +
      caption('dcdb', 174, 130, L.dcdb || 'DCDB', 68, 11, navy, 700, 2) +
      caption('dcdb-detail', 174, 159, 'DC protection', 74, 8.5, muted, 400, 1) +
      caption('inverter', 276, 130, L.inverter, 112, 11, navy, 700, 2) +
      caption('inverter-value', 276, 159, tpl(L.inverterValue, vars), 110, 9, muted, 400, 1) +
      caption('acdb', 379, 130, L.acdb || 'ACDB', 68, 11, navy, 700, 2) +
      caption('acdb-detail', 379, 159, 'AC protection', 74, 8.5, muted, 400, 1) +
      caption('dc-wire', 222, 71, L.dc, 38, 8.5, dc, 700, 1) +
      caption('ac-wire', 330, 71, L.ac, 37, 8.5, ac, 700, 1) +
      caption('home', 455, 6, L.home, 78, 9, navy, 700, 1) +
      caption('bus', 455, 103, 'Load bus', 62, 8, muted, 400, 1) +
      caption('meter', 540, 130, L.meter, 111, 10.5, navy, 700, 2) +
      caption('meter-detail', 540, 159, 'Net metering', 106, 8.5, muted, 400, 1) +
      caption('grid', 672, 130, 'Utility grid', 88, 11, navy, 700, 2) +
      caption('utility', 672, 159, L.grid, 88, 8.5, muted, 400, 1) +
      caption('exchange', 609, 70, L.exchange || 'Import / export', 72, 8, ac, 600, 1) + '</svg>';
  }

  /* ================================================================== */
  /* PAGE 7 - EPC SCOPE                                                  */
  /* ================================================================== */
  function renderScope(s, f, v) {
    const P = CONTENT.pageScope;
    set('v_scHeading', P.heading);
    set('v_scSub', P.sub);
    set('v_scPara', P.para);
    set('v_scDelivLabel', P.delivLabel);
    setHTML('v_scDeliverables', P.deliverables.map((it, i) =>
      '<div class="deliv-box"><div class="deliv-num">' + (i + 1) + '</div>' +
      '<div class="deliv-t">' + esc(it.title) + '</div></div>').join(''));
    set('v_scRespLabel', P.respLabel);
    setHTML('v_scResp', P.resp.map((it) =>
      '<div class="resp-item">' + I.chip(it.icon, 28, 'var(--cream-2)', '#D96A0E') +
      '<div><div class="rt">' + esc(it.title) + '</div>' +
      '<div class="rd">' + esc(it.desc) + '</div></div></div>').join(''));
    set('v_scAddlLabel', P.addlLabel);
    setHTML('v_scAddl', P.addl.map((it) =>
      '<div class="addl-box"><div class="addl-t">' + esc(it.title) + '</div>' +
      '<div class="card-desc">' + esc(it.desc) + '</div></div>').join(''));
    set('v_scClosing', P.closing);
  }

  /* ================================================================== */
  /* PAGE 8 - INSTALLATION QUALITY                                       */
  /* ================================================================== */
  function renderQuality(s, f, v) {
    const P = CONTENT.pageQuality;
    set('v_quHeading', P.heading);
    set('v_quSub', P.sub);
    set('v_quPara', P.para);
    set('v_quStandardsLabel', P.standardsLabel);
    setHTML('v_quStandards', P.standards.map((it) =>
      '<div class="card std-card">' + I.chip(it.icon, 30) +
      '<div class="card-title">' + esc(it.title) + '</div>' +
      '<div class="card-desc">' + esc(it.desc) + '</div></div>').join(''));
    set('v_quChecklistLabel', P.checklistLabel);
    setHTML('v_quChecklist', P.checklist.map((it) =>
      '<div class="card check-card">' + I.get('check', 18, '#D96A0E') +
      '<div><div class="check-t">' + esc(it.title) + '</div>' +
      '<div class="card-desc">' + esc(it.desc) + '</div></div></div>').join(''));
    set('v_quPromise', P.promise);
  }

  /* ================================================================== */
  /* PAGE 9 - GENERATION & SAVINGS ANALYSIS                              */
  /* ================================================================== */
  function renderSavings(s, f, v) {
    const P = CONTENT.pageSavings;
    set('v_svHeading', P.heading);
    set('v_svSub', root.Bess.included(s) ? 'Solar-only energy value • storage investment and operating benefits are assessed separately.' : P.sub);
    set('v_svPara', P.para);
    set('v_svChipGen', F.fmtNum(f.annualGen) + ' kWh');
    set('v_svChipGenL', P.chips.annualGen);
    set('v_svChipSave', F.fmtINR(f.annualSaving));
    set('v_svChipSaveL', P.chips.annualSaving);
    set('v_svChipY25', F.fmtINR(f.series.saving[24]));
    set('v_svChipY25L', P.chips.year25Saving);
    set('v_svChipEff', f.lifetimeGen > 0 && Number.isFinite(f.effectivePerUnit) && f.effectivePerUnit >= 0 ? '₹' + f.effectivePerUnit.toFixed(2) + '/unit' : '-');
    set('v_svChipEffL', P.chips.effective);

    set('v_svChartCumTitle', P.chartCumTitle);
    set('v_svChartCumNote', tpl(P.chartCumNote, v));
    set('v_svChartAnnualTitle', P.chartAnnualTitle);
    set('v_svChartAnnualNote', tpl(P.chartAnnualNote, v));

    /* milestone table */
    set('v_svTableTitle', P.tableTitle);
    const H = P.tableHeaders;
    const rows = [5, 10, 15, 20, 25].filter((y) => y <= f.series.years.length);
    setHTML('v_svTable', '<thead><tr>' +
      '<th>' + esc(H.year) + '</th><th>' + esc(H.cumSaving) + '</th>' +
      '<th>' + esc(H.netPosition) + '</th><th>' + esc(H.roi) + '</th></tr></thead><tbody>' +
      rows.map((y) => {
        const cum = f.series.cumSaving[y - 1];
        const net = cum - f.netInvestment;
        const roi = f.netInvestment > 0 ? (net / f.netInvestment) * 100 : NaN;
        return '<tr><td class="sv-y">' + y + ' yrs</td>' +
          '<td>' + F.fmtINR(cum) + '</td>' +
          '<td class="' + (net >= 0 ? 'pos' : 'neg') + '">' + (net >= 0 ? '+' : '−') + ' ' + F.fmtINR(Math.abs(net)) + '</td>' +
          '<td class="' + (net >= 0 ? 'pos' : 'neg') + '">' + (Number.isFinite(roi) ? (roi >= 0 ? '+' : '−') + Math.abs(roi).toFixed(0) + '%' : '-') + '</td></tr>';
      }).join('') + '</tbody>');

    set('v_svAssumptionsLabel', P.assumptionsLabel);
    setHTML('v_svAssumptions',
      '<span>' + esc(s.genFactor) + ' kWh/kWp/yr generation</span>' +
      '<span>₹' + esc(s.tariff) + '/unit tariff</span>' +
      '<span>' + esc(s.escalation) + '%/yr escalation</span>' +
      '<span>' + esc(s.degradation) + '%/yr degradation</span>' +
      '<span>' + esc(s.co2Factor) + ' kg CO₂/kWh grid factor</span>');
    set('v_svNote', P.note);
  }

  /* ================================================================== */
  /* PAGE 10 - INVESTMENT & COST BREAKDOWN                               */
  /* ================================================================== */
  function renderInvestment(s, f, v) {
    const P = CONTENT.pageInvestment;
    set('v_inHeading', P.heading);
    set('v_inSub', root.Bess.included(s) ? 'Solar-only pricing • see Storage Assessment for the separate battery upgrade.' : P.sub);
    set('v_inDesc', tpl(P.desc, v));

    set('v_inGrossTotal', F.fmtINR(f.grossTotal));
    const separateUpgrades = root.Bess.included(s) || root.AdditionalSystems.included(s);
    show('v_inGrossScope', separateUpgrades);
    if ($('pageInvestment')) {
      $('pageInvestment').classList.toggle('has-tax', !!(f.isCommercialOrInd && f.taxShield > 0));
      $('pageInvestment').classList.toggle('has-upgrades', !!separateUpgrades);
    }
    set('v_inCostBase', F.fmtINR(f.projectCost));
    set('v_inCostBaseL', P.cards.projectCost);
    set('v_inCostGst', '+ ' + F.fmtINR(f.gstAmount));
    set('v_inCostGstL', P.cards.gstLine + ' (' + s.gstPercent + '%)');
    set('v_inCostSub', '− ' + F.fmtINR(f.subsidy));
    set('v_inCostSubL', P.cards.subsidy);
    set('v_inCostNet', F.fmtINR(f.netInvestment));
    set('v_inCostNetL', separateUpgrades ? 'Solar-only effective cost' : P.cards.netInvestment);
    /* subsidy caption reflects exactly how the number was derived */
    if ($('rwaEligibilityField')) $('rwaEligibilityField').hidden = s.customerType !== 'rwa';
    const subCap = f.subsidyAuto && s.customerType === 'rwa' ? (f.rwaEligibilityConfirmed ? 'RWA · entered eligible capacity' : 'RWA provisional · verify eligibility') : f.subsidyAuto ? (f.stateTopUp > 0 ? P.cards.subsidyCaptionTopUp : P.cards.subsidyCaptionAuto)
      : (s.subsidyOverride !== '' ? P.cards.subsidyCaptionOverride : P.cards.subsidyCaptionNA);
    set('v_inCostSubCap', subCap);
    set('v_inRate', '₹' + (Math.round(f.costPerWp * 10) / 10) + ' / Wp');
    set('v_inRateL', P.rateChip);
    const recovered = Number.isFinite(f.payback) && f.payback >= 0;
    set('v_inPaybackLabel', P.paybackCard.label);
    set('v_inPayback', recovered ? f.payback.toFixed(1) + ' years' : f.netInvestment <= 0 ? 'Not applicable' : 'Not reached');
    set('v_inPaybackNote', recovered ? (root.Bess.included(s) ? 'Solar-only savings estimate' : P.paybackCard.note) : f.netInvestment <= 0 ? 'Net investment is not positive' : P.paybackCard.noRecovery);


    /* commercial / industrial tax shield benefit (IT Act Sec 32) */
    setHTML('v_inTaxIcon', I.get('building', 22, '#166534'));
    const taxBanner = $('v_inTaxShieldBanner');
    if (taxBanner) {
      if (f.isCommercialOrInd && f.taxShield > 0) {
        taxBanner.style.display = 'flex';
        set('v_inTaxDepr', F.fmtINR(f.taxDepreciationYear1));
        set('v_inTaxSaved', F.fmtINR(f.taxShield));
        set('v_inTaxRate', f.corpTaxRatePct + '%');
        set('v_inDeprRate', f.depreciationRatePct + '%');
      } else {
        taxBanner.style.display = 'none';
      }
    }

    /* cost build-up bridge always; BOM donut section only when entered */
    set('v_inBridgeTitle', P.bridgeTitle);
    set('v_inBomTitle', P.bomTitle);
    set('v_inBomIntro', P.bomIntro);
    const hasBom = f.bomSum > 0;
    show('v_inBomSection', hasBom);
    if ($('pageInvestment')) $('pageInvestment').classList.toggle('has-bom', hasBom);
    if (hasBom) {
      setHTML('v_inBomLegend', f.bomItems.map((it, i) => {
        const pct = (it.value / f.bomSum) * 100;
        const colors = ['#F2811D', '#1C2B3F', '#F7A45C', '#D96A0E', '#5B6B80', '#8FA1B5'];
        return '<div class="bom-row"><span class="bom-dot" style="background:' + colors[i % colors.length] + '"></span>' +
          '<span class="bom-name">' + esc(it.label) + '</span>' +
          '<span class="bom-val">' + F.fmtINR(it.value) + '</span>' +
          '<span class="bom-pct">' + pct.toFixed(1) + '%</span></div>';
      }).join('') +
        (Math.abs(f.bomDelta) > Math.max(2000, f.projectCost * 0.02)
          ? '<div class="bom-warn">⚠ Breakdown entered covers ' + F.fmtINR(f.bomSum) + ' of the ' +
            F.fmtINR(f.projectCost) + ' project cost - the two are shown exactly as entered.</div>'
          : ''));
    }

    /* payment schedule */
    set('v_inIncludesLabel', 'WHAT THE PRICE INCLUDES');
    setHTML('v_inIncludes', CONTENT.pageSolution.included.map((it) =>
      '<div class="inc-item">' + (it.img ? '<img class="inc-img" src="assets/images/' + it.img + '" alt="">' : I.get(it.icon || 'check', 16, '#D96A0E')) +
      '<div class="inc-t">' + esc(it.title) + '</div></div>').join(''));
    set('v_inPayLabel', P.paymentLabel);
    set('v_inPayNote', (separateUpgrades ? 'Solar-only milestones. ' : '') + P.paymentNote);
    const payCount = String(s.payMilestoneCount || '3') === '4' ? 4 : 3;
    const payDefaults = payCount === 4
      ? ['Advance', 'After delivery of material', 'After Installation', 'After commissioning']
      : ['Advance', 'After Delivery', 'On Completion'];
    const payCustom = [s.payLabel1, s.payLabel2, s.payLabel3, s.payLabel4].map((value) => String(value || '').trim());
    const payFields = payCount === 4 ? [s.payAdvance, s.payDispatch, s.payCompletion, s.payFourth] : [s.payAdvance, s.payDispatch, s.payCompletion];
    const payItems = payFields.map((value, i) => {
      const pct = Number(value) || 0;
      return { pct: pct, amount: f.grossTotal * pct / 100, label: payCustom[i] || payDefaults[i] };
    });
    const paySum = payItems.reduce((sum, item) => sum + item.pct, 0);
    const payChips = $('v_inPayChips');
    if (payChips) payChips.classList.toggle('is-four', payCount === 4);
    setHTML('v_inPayChips', payItems.map((item) =>
      '<div class="pay-chip"><div class="pv">' + item.pct + '%</div>' +
      '<div class="pa">' + F.fmtINR(item.amount) + '</div>' +
      '<div class="pl">' + esc(item.label) + '</div></div>').join(''));
    const sumWarn = $('v_inPayWarn');
    if (Math.round(paySum) !== 100) {
      sumWarn.style.display = '';
      set('v_inPayWarn', '⚠ Payment schedule totals ' + paySum + '% - adjust the ' + (payCount === 4 ? 'four' : 'three') + ' percentages to total 100%.');
    } else sumWarn.style.display = 'none';

    set('v_inDisclaimer', s.customerType === 'rwa' ? 'RWA/GHS estimate: ₹18,000 per eligible kW, capped at 500 kW and 3 kW per house including individual rooftop installations. Verify common-facility eligibility and approvals. Manual subsidy amounts override the estimate.' : P.disclaimer);
  }

  /* ================================================================== */
  /* PAGE 10b - FINANCING & EMI (optional page)                          */
  /* ================================================================== */
  /* page visibility: true when the three loan inputs are all entered     */
  let _finKey = null, _finVis = false;
  function hasFinancing(s) {
    if (!s) return false;
    const key = [s.loanAmt, s.loanRate, s.loanYears].join('|');
    if (key !== _finKey) {
      let fin = null;
      try { fin = F.compute(s).financing; } catch (e) { fin = null; }
      _finKey = key; _finVis = !!fin;
    }
    return _finVis;
  }

  function renderFinance(s, f /*, v */) {
    const P = CONTENT.pageFinance;
    const fin = f.financing;
    if (!fin) return; /* page hidden; nothing to fill */
    set('v_finEyebrow', P.eyebrow);
    set('v_finHeading', P.heading);
    set('v_finSub', root.Bess.included(s) ? 'Solar-only cash-flow illustration • battery cost and operating benefits are not included.' : P.sub);
    set('v_finPara', P.para);
    set('v_finRecap', P.recapLabel + ':  ₹' + F.fmtINR(fin.loan).replace('₹', '') +
      '  @ ' + s.loanRate + '% p.a.  ×  ' + s.loanYears + ' years  →  EMI ' +
      F.fmtINR(fin.emi) + ' / month for ' + fin.months + ' months');
    setHTML('v_finCards', [
      [P.cards.emi, F.fmtINR(fin.emi) + ' / mo', ''],
      [P.cards.interest, F.fmtINR(fin.totalInterest), ''],
      [P.cards.saving, F.fmtINR(fin.monthlySavingY1) + ' / mo', 'inv-card-sub'],
      [P.cards.outgo, (fin.netMonthlyY1 < 0 ? '−' : '') + F.fmtINR(Math.abs(fin.netMonthlyY1)) + ' / mo', 'inv-card-net']
    ].map((c) =>
      '<div class="inv-card ' + c[2] + '"><div class="inv-l">' + esc(c[0]) + '</div>' +
      '<div class="inv-v">' + esc(c[1]) + '</div></div>').join(''));
    set('v_finChartTitle', P.chartTitle);
    const hl = $('v_finHighlight');
    if (fin.crossingMonth === 1) {
      hl.style.display = '';
      set('v_finHighlight', P.cashflowPositive);
    } else if (isFinite(fin.crossingMonth)) {
      hl.style.display = '';
      set('v_finHighlight', tpl(P.crossing, { m: fin.crossingMonth }));
    } else {
      hl.style.display = 'none';
    }
    set('v_finNote', tpl(P.note, { rate: s.loanRate, years: s.loanYears }));
  }

  /* ================================================================== */
  /* PAGE 11 - WHY CHOOSE KTM                                            */
  /* ================================================================== */
  function renderWhyKtm(s, f, v) {
    const P = CONTENT.pageWhyKtm;
    set('v_wkHeading', P.heading);
    set('v_wkSub', P.sub);
    set('v_wkPara', P.para);
    set('v_wkDiffLabel', P.diffLabel);
    setHTML('v_wkDiffs', P.differentiators.map((it) =>
      '<div class="card diff-card">' + I.chip(it.icon, 28, 'var(--cream-2)', '#D96A0E') +
      '<div class="diff-t">' + esc(it.title) + '</div>' +
      '<div class="card-desc">' + esc(it.desc) + '</div></div>').join(''));
    set('v_wkCommitLabel', P.commitLabel);
    setHTML('v_wkCommits', P.commitments.map((it) =>
      '<div class="commit-card">' + I.chip(it.icon, 26) +
      '<div class="commit-t">' + esc(it.title) + '</div>' +
      '<div class="commit-d">' + esc(it.desc) + '</div></div>').join(''));
  }

  /* ================================================================== */
  /* PAGE 12 - PROJECTS PORTFOLIO                                        */
  /* ================================================================== */
  function renderProjects(s, f, v) {
    const P = CONTENT.pageProjects;
    set('v_prHeading', P.heading);
    set('v_prSub', P.sub);
    /* traceable counts: projects listed on this page + overall track record stat */
    const categories = portfolioCategories(P);
    const listed = categories.reduce((t, c) => t + c.projects.length, 0);
    setHTML('v_prStats',
      '<span class="ps-big">' + listed + ' flagship projects</span>' +
      '<span class="ps-sep"></span>' +
      '<span>' + P.categories.length + ' sectors - industrial, commercial & residential</span>' +
      '<span class="ps-sep"></span>' +
      '<span>' + esc(s.statProjects) + ' delivered to date</span>');
    const catIcons = ['factory', 'building', 'home'];
    setHTML('v_prCats', categories.map((cat, ci) => {
      return '<div class="proj-cat-label">' + I.chip(catIcons[ci % catIcons.length], 26) +
        '<div class="txt">' + esc(cat.label) + '</div></div>' +
        '<div class="proj-grid" style="grid-template-columns:repeat(' + Math.min(cat.projects.length, 4) + ',1fr)">' + cat.projects.map((p) => {
          const src = PROJECT_IMAGES[p.img] || '';
          return '<div class="proj-card" data-project="' + esc(p.img) + '"><div class="pc-photo"><img src="' + esc(src) + '" alt="' + esc(p.name) + '"></div>' +
            '<div class="pc-body"><div class="pc-name">' + esc(p.name) + '</div>' +
            (p.installation || p.img === 'PROJ_1_1' ? '<div class="pc-loc">' + esc(p.installation || 'Rooftop Solar') + '</div>' : '') +
            (p.location ? '<div class="pc-loc">' + esc(p.location) + '</div>' : '') +
            '<div class="pc-cap">' + esc(p.capacity) + '</div></div></div>';
        }).join('') + '</div>';
    }).join(''));
  }

  /* ================================================================== */
  /* PAGE 13 - WARRANTY & INSTALLATION JOURNEY                           */
  /* ================================================================== */
  function renderWarranty(s, f, v) {
    const P = CONTENT.pageWarranty;
    set('v_wrHeading', P.heading);
    set('v_wrSub', P.sub);
    set('v_wrIntro', P.intro);
    set('v_wrWarrLabel', P.warrLabel);
    setHTML('v_wrWarranties', P.warranties.map((it) =>
      '<div class="card warr-card">' + I.chip(it.icon, 28) +
      '<div class="warr-t">' + esc(it.title) + '</div><ul>' +
      (it.b1 ? '<li>' + esc(it.b1) + '</li>' : '') +
      (it.b2 ? '<li>' + esc(it.b2) + '</li>' : '') + '</ul></div>').join(''));
    set('v_wrJourneyLabel', P.journeyLabel);
    setHTML('v_wrJourney', P.steps.map((it, i) =>
      '<div class="card journey-card"><div class="journey-num">' + (i + 1) + '</div>' +
      '<div class="journey-t">' + esc(it.title) + '</div><ul>' +
      (it.b1 ? '<li>' + esc(it.b1) + '</li>' : '') +
      (it.b2 ? '<li>' + esc(it.b2) + '</li>' : '') +
      (it.b3 ? '<li>' + esc(it.b3) + '</li>' : '') + '</ul></div>').join(''));
    set('v_wrClosing', P.closing);
  }

  /* ================================================================== */
  /* PAGE 14 - TERMS & CONDITIONS                                        */
  /* ================================================================== */
  function renderTerms(s, f, v) {
    const P = CONTENT.pageTerms;
    set('v_tmHeading', P.heading);
    set('v_tmSub', root.Bess.included(s) ? 'Solar EPC terms below • battery scope, warranties and payment terms require a separate written agreement.' : P.sub);
    set('v_tmIntro', P.intro);
    set('v_tmItemsLabel', P.itemsLabel);
    const termIcons = ['target', 'coins', 'calendar', 'payment', 'truck', 'institution', 'meter', 'shield', 'exclusion', 'tax', 'shieldAlert', 'scales'];
    setHTML('v_tmItems', P.items.map((it, i) => {
      const icon = I.names.includes(it.icon) ? it.icon : termIcons[i] || 'doc';
      // Highlight existing durations only, after escaping. Never alter legal copy.
      const description = esc(tpl(it.desc, v)).replace(/\b\d+\s*(?:[–-]\s*\d+\s*)?(?:days?|weeks?|months?)\b/gi, '<strong class="term-highlight">$&</strong>');
      const palette = ['warm', 'sage', 'lavender', 'blue'][i % 4];
      return '<li class="term-item"><span class="term-mark term-mark-' + palette + '" aria-hidden="true">' + root.ProposalMarks.get(icon, 27, palette) + '<span class="term-num">' + String(i + 1).padStart(2, '0') + '</span></span>' +
        '<div class="term-copy"><div class="term-t">' + esc(it.title) + '</div>' +
        '<div class="term-d">' + description + '</div></div></li>';
    }).join(''));
    set('v_tmNoteLabel', P.noteLabel);
    set('v_tmNote', tpl(P.note, v));
  }

  /* ================================================================== */
  /* PAGE 15 - THANK YOU / CONTACT                            */
  /* ================================================================== */
  function renderClosing(s, f, v) {
    const P = CONTENT.pageClosing;
    // Native CSS cover is also supported by PDF rasterisation; object-fit on
    // a stretched <img> is not. Use the exact current/default uploaded source.
    const closingPhoto = $('img_closing');
    if (closingPhoto?.parentElement) closingPhoto.parentElement.style.backgroundImage = 'url(' + JSON.stringify(closingPhoto.src) + ')';
    const closingHeading = String(P.bannerHeading || '');
    setHTML('v_clHeading', closingHeading === 'Together for a Greener Tomorrow.'
      ? 'Together for a <br><em>Greener</em> Tomorrow<span class="closing-dot">.</span>'
      : esc(closingHeading).replace(/\bGreener\b/g, '<em>Greener</em>'));
    setHTML('v_clSub', esc(String(P.bannerSub || '').replace(/\.\s*$/, '')).replace(/\.\s+/g, '<br>'));
    const closingIcons = {v_clIcoCompany:'building', v_clIcoPin:'pin', v_clIcoPhone:'phone', v_clIcoMail:'mail', v_clIcoWeb:'globe', v_clValueLeaf:'leaf', v_clValueCost:'rupee', v_clValueSun:'sun'};
    Object.entries(closingIcons).forEach(([id, icon]) => setHTML(id, I.get(icon, 22, id === 'v_clIcoMail' ? '#e28126' : /^v_clIco/.test(id) || id === 'v_clValueLeaf' ? '#19364c' : '#d77a24')));
    set('v_clNextLabel', P.nextLabel);
    setHTML('v_clNext', P.next.map((it, index) =>
      '<div class="next-item"><span class="closing-input-number" aria-hidden="true">' + String(index + 1).padStart(2, '0') + '</span>' +
      '<div><div class="next-t"><span class="closing-input-icon" aria-hidden="true">' + I.get(it.icon === 'drone' ? 'home' : it.icon, 19, index === 2 ? '#dc8128' : '#173a57') + '</span>' + esc(tpl(it.title, v)) + '</div>' +
      '<div class="next-d">' + esc(tpl(it.desc, v)) + '</div></div></div>').join(''));

    set('v_clCompanyName', s.companyName + (s.companyName.match(/Pvt\.?\s*Ltd\.?/i) ? '' : ' Pvt. Ltd.'));
    set('v_clCompanyTagline', s.companyTagline);
    set('v_clAddress', s.companyAddress);
    set('v_clPhone', s.companyPhone);
    set('v_clEmail', s.companyEmail);
    set('v_clWebsite', s.companyWebsite);
    const footerValues = [
      ['footerHardhat', P.footerReliable ?? 'Reliability'],
      ['footerWorker', P.footerTeam ?? 'Experience'],
      ['footerInspection', P.footerQuality ?? 'Quality'],
      ['footerCrane', P.footerValue ?? 'Long-term value']
    ];
    setHTML('v_clFooterValues', footerValues.map(([icon, label]) =>
      '<li><span class="closing-footer-value-icon" aria-hidden="true">' + I.get(icon, 25, '#eee9f5') + '</span>' +
      '<span class="closing-footer-value-text">' + esc(label) + '</span></li>').join(''));
    set('v_clThankHeading', P.thankHeading ?? 'Thank you.');
    set('v_clThankNote', P.thankNote ?? 'For considering us for your solar journey.');
    set('v_clThankMessage', tpl(P.thankMessage ?? '', v));
    // Contact URLs are presentation only. Never treat arbitrary user text as a
    // URL, and never substitute a browser-only draft for a public customer link.
    const phone = String(s.companyPhone || '').trim();
    const digits = phone.replace(/\D/g, '');
    const email = String(s.companyEmail || '').trim();
    const website = String(s.companyWebsite || '').trim();
    const contactLink = (id, href) => {
      const a = $(id); if (!a) return;
      if (href) { a.href = href; a.removeAttribute('aria-disabled'); }
      else { a.removeAttribute('href'); a.setAttribute('aria-disabled', 'true'); }
      const row = a.closest('.contact-item'); if (row) row.hidden = !a.textContent.trim();
    };
    contactLink('v_clPhone', /^[+\d\s().-]+$/.test(phone) && digits.length >= 7 && digits.length <= 15 ? 'tel:' + (phone.startsWith('+') ? '+' : '') + digits : '');
    contactLink('v_clEmail', /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? 'mailto:' + encodeURIComponent(email).replace(/%40/g, '@') : '');
    contactLink('v_clWebsite', safeHttpUrl(/^[a-z][a-z\d+.-]*:/i.test(website) ? website : website ? 'https://' + website : ''));
    const web = $('v_clWebsite'); if (web) { web.target = '_blank'; web.rel = 'noopener noreferrer'; }
    const wa = $('v_clWhatsApp');
    const canMessage = phone.startsWith('+') && digits.length >= 8 && digits.length <= 15;
    const whatsappUrl = canMessage ? 'https://wa.me/' + digits + '?text=' + encodeURIComponent('Hello, I would like to discuss proposal ' + (s.propRef || '') + ' from ' + (s.companyName || '') + '.') : '';
    if (wa) { wa.hidden = !canMessage; contactLink('v_clWhatsApp', whatsappUrl); }
    const projBtn = $('v_clProjects');
    if (projBtn) {
      let galleryHref = '';
      try {
        const exp = root.Experience;
        if (exp && exp.publicUrl && exp.galleryUrl) {
          const gUrl = exp.galleryUrl(s);
          if (gUrl) galleryHref = gUrl;
          else if (!String(s.galleryUrl || '').trim()) galleryHref = 'https://qs-studio-rushi.ktmenergyexperts.workers.dev/gallery.html';
        } else {
          galleryHref = String(s.galleryUrl || '').trim();
        }
      } catch (e) {}
      if (galleryHref) {
        try { const u = new URL(galleryHref); if (u.protocol !== 'https:') galleryHref = ''; } catch (e) { galleryHref = ''; }
      }
      projBtn.hidden = !galleryHref;
      contactLink('v_clProjects', galleryHref);
      if (galleryHref) { projBtn.target = '_blank'; projBtn.rel = 'noopener noreferrer'; }
    }
    // Explore (top row) and Feedback (bottom) now swapped - hide their wrappers independently
    try { const expWrap=document.querySelector('.closing-explore'); if(expWrap) { const fbBtn=$('v_clDiscuss'); expWrap.hidden = fbBtn ? fbBtn.hidden : false; } } catch(e) {}
    const sharedView = document.body.classList.contains('share-mode');
    const inPortal = sharedView && /(?:^|\/)portal\.html$/.test(location.pathname);
    const feedbackLink = feedbackUrl(inPortal ? location.href : s.shareUrl);
    const discuss = $('v_clDiscuss');
    if (discuss) {
      const previewOnly = !sharedView && !feedbackLink;
      discuss.hidden = !feedbackLink && !previewOnly;
      discuss.classList.toggle('screen-only', previewOnly);
      contactLink('v_clDiscuss', feedbackLink);
      discuss.onclick = null; discuss.onkeydown = null;
      discuss.removeAttribute('role'); discuss.removeAttribute('tabindex'); discuss.removeAttribute('title');
      if (previewOnly) {
        discuss.removeAttribute('aria-disabled'); discuss.setAttribute('role', 'button'); discuss.tabIndex = 0;
        discuss.title = 'Open form preview. Publish a secure customer link to enable live feedback.';
        discuss.onclick = () => root.open('feedback-preview.html', '_blank', 'noopener,noreferrer');
        discuss.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); discuss.click(); } };
      }
      if (inPortal) { discuss.removeAttribute('target'); discuss.removeAttribute('rel'); }
      else { discuss.target = '_blank'; discuss.rel = 'noopener noreferrer'; }
    }
    set('v_clDisclaimer', tpl(P.disclaimer, v));
  }

  /* ================================================================== */
  /* PAGE REGISTRY                                                       */
  /* ================================================================== */
  const PAGES = [
    { id: 'pageCover', nav: 'Cover', title: 'Cover', render: renderCover, chrome: 'none' },
    { id: 'pageExec', nav: 'Summary', title: 'Executive Summary', render: renderExec },
    { id: 'pageOptions', nav: 'Options', title: 'System Options', render: renderOptions,
      visible: (s) => ((s && s.options) || []).length >= 2 },
    { id: 'pageAbout', nav: 'About', title: 'About Us', render: renderAbout },
    { id: 'pageWhySolar', nav: 'Why Solar', title: 'Why Rooftop Solar', render: renderWhySolar },
    { id: 'pageSolution', nav: 'Solution', title: 'Proposed Solution', render: renderSolution },
    { id: 'pageTechSpec', nav: 'Tech Specs', title: 'Technical Specification', render: renderTechSpec },
    { id: 'pageBessOverview', nav: 'Battery Storage', title: 'Battery Storage', render: (s,f)=>root.Bess.overview(s,f), visible: s=>root.Bess.included(s) },
    { id: 'pageBessAssessment', nav: 'Storage Value', title: 'Storage Assessment', render: (s,f)=>root.Bess.assessment(s,f), visible: s=>root.Bess.included(s) },
    { id: 'pageSystemOverview', nav: 'Additional System', title: 'Additional System', render: (s,f)=>root.SupplementDesign.systemOverview(s,f), visible:s=>root.AdditionalSystems.included(s) },
    { id: 'pageSystemDetail', nav: 'System Scope', title: 'Additional System Scope', render: (s,f)=>root.SupplementDesign.systemDetail(s,f), visible:s=>root.AdditionalSystems.included(s) },
    { id:'pageRainwater',nav:'Rainwater',title:'Rainwater Collection',render:s=>root.SupplementDesign.rainwater(s),visible:s=>root.Rainwater.included(s) },
    { id: 'pageScope', nav: 'EPC Scope', title: 'EPC Scope', render: renderScope },
    { id: 'pageQuality', nav: 'Quality', title: 'Installation Quality', render: renderQuality },
    { id: 'pageSavings', nav: 'Savings', title: 'Generation & Savings', render: renderSavings },
    { id: 'pageInvestment', nav: 'Investment', title: 'Investment & Cost Breakdown', render: renderInvestment },
    { id: 'pageFinance', nav: 'Financing', title: 'Financing & EMI', render: renderFinance,
      visible: (s) => hasFinancing(s) },
    { id: 'pageWhyKtm', nav: 'Why KTM', title: 'Why Choose KTM', render: renderWhyKtm },
    { id: 'pageProjects', nav: 'Projects', title: 'Projects Portfolio', render: renderProjects },
    { id: 'pageWarranty', nav: 'Warranty', title: 'Warranty & Journey', render: renderWarranty },
    { id: 'pageTerms', nav: 'Terms', title: 'Terms & Conditions', render: renderTerms },
    { id: 'pageClosing', nav: 'Contact', title: 'Thank You & Contact', render: renderClosing }
  ];

  function pageNum(id) {
    const list = lastVisible.length ? lastVisible : PAGES;
    const i = list.findIndex((p) => p.id === id);
    return i >= 0 ? i + 1 : '';
  }

  /* Pages shown for the current state (conditional pages may drop out). */
  let lastVisible = [];
  function visiblePages(s) {
    return PAGES.filter((p) => !p.visible || p.visible(s));
  }

  /* Page labels, header meta and footer furniture on every page. */
  function renderChrome(s, f) {
    lastVisible = visiblePages(s);
    const total = lastVisible.length;
    lastVisible.forEach((p, i) => {
      const wrap = document.querySelector('.page-wrap[data-page="' + p.id + '"]');
      if (wrap) wrap.style.display = '';
      const label = document.querySelector('.page-wrap[data-page="' + p.id + '"] .page-label');
      if (label) label.textContent = 'Page ' + (i + 1) + ' of ' + total + ' - ' + p.title;
      const foot = $('v_pgnum_' + p.id);
      if (foot) foot.textContent = 'Page ' + (i + 1) + ' of ' + total;
    });
    /* hide conditional pages that dropped out */
    PAGES.forEach((p) => {
      if (!lastVisible.includes(p)) {
        const wrap = document.querySelector('.page-wrap[data-page="' + p.id + '"]');
        if (wrap) wrap.style.display = 'none';
      }
    });
    const meta = s.propRef + '  •  v' + s.propVersion + '  •  ' + (F.fmtDate(s.propDate) || '-');
    document.querySelectorAll('[data-head-ref]').forEach((el) => { el.textContent = meta; });
    document.querySelectorAll('[data-foot-company]').forEach((el) => {
      const contact = document.createElement('span');
      contact.className = 'pf-contact';
      contact.textContent = s.companyName + '  •  ' + s.companyPhone;
      const website = document.createElement('span');
      website.className = 'pf-website';
      website.textContent = s.companyWebsite;
      const divider = document.createElement('span');
      divider.className = 'pf-divider';
      divider.textContent = '•';
      el.replaceChildren(contact, divider, website);
    });
    const tagline = String(CONTENT.shared.footerTagline || '').replace(/&nbsp;/g, ' ').replace(/<[^>]*>/g, '');
    document.querySelectorAll('[data-foot-tagline]').forEach((el) => { el.textContent = tagline; });
    /* Same cover-derived mark, with transparent ink suited to its surface. */
    document.querySelectorAll('#formLogo, #shareLogo, .pg-logo img, .closing-brand img').forEach((img) => {
      const src = img.closest('.closing-brand:not([data-logo-surface="light"])') ? 'assets/images/ktm-logo-dark.png' : 'assets/images/ktm-logo-light.png';
      if (img.getAttribute('src') !== src) img.setAttribute('src', src);
    });
  }

  /* ================================================================== */
  /* charts (after layout)                                               */
  /* ================================================================== */
  function drawCharts(f) {
    C.cumulative($('chartCum'), f);
    C.annual($('chartAnnual'), f);
    C.bridge($('chartBridge'), f);
    C.donut($('chartDonut'), f.bomItems, f.projectCost);
    C.emi($('chartFinEmi'), f);
  }

  /* Builder chrome uses the same total-project-cost basis as the sidebar.
     Savings/net-investment illustrations remain unchanged in the proposal. */
  function updateLiveChip(s, f) {
    const el = $('liveChipText');
    if (!el) return;
    const cap = (s.capacity || '-') + ' kWp';
    const cust = (s.custName || '').trim().split(/\s+/)[0];
    const solarOnly = root.Bess.included(s) || root.AdditionalSystems.included(s);
    el.textContent = ['Live', cap, cust, (solarOnly ? 'Solar project ' : 'Project ') + F.fmtINRshort(f.grossTotal)].filter(Boolean).join(' • ');
    const chip = $('liveChip');
    if (chip) chip.title = 'Live quote - ' + cap + (s.custName ? ' for ' + s.custName : '') + (solarOnly ? ' - solar project cost including GST ' : ' - total project cost including GST ') + F.fmtINR(f.grossTotal);
  }

  /* A page is a fixed A4 box with overflow hidden, so content that runs past
     the bottom prints as missing rather than warning anyone - and the footer
     sits over the last of it either way. The design basis is the one block
     whose height is not fixed, so the page takes the cheapest room back first
     and stops as soon as it fits: tighter table cells, then a smaller system
     diagram, then both at once. Each step is measured, never assumed.
     Whatever still does not fit is reported where the builder will see it.
     jsdom lays nothing out (scrollHeight is always 0), so this is inert in the
     node suites and live in a real browser, where the answer matters. */
  /* Type and cell padding give room before the drawing does: a figure at 9 px
     is still a figure, and the sheet should look the same on the days it fits.
     The drawing only ever shrinks for the pages that carry everything at once. */
  const SPEC_FIT_STEPS = [
    [],
    ['is-tight-spec'],
    ['is-tighter-spec'],
    ['is-tighter-spec', 'is-table-min'],
    /* Before the drawing gives up a single pixel, the page gives up its own
       decoration: the two intro lines are marketing copy, not a figure. The
       drawing is what a customer actually reads on this page, and scaling it to
       42% makes its labels smaller than the fine print. Every number, unit,
       clause citation and the honesty note are untouched by this step. */
    ['is-tighter-spec', 'is-table-min', 'is-lead-trim'],
    ['is-tighter-spec', 'is-table-min', 'is-lead-trim', 'is-diagram-spec'],
    ['is-tighter-spec', 'is-table-min', 'is-lead-trim', 'is-diagram-tighter'],
    ['is-tighter-spec', 'is-table-min', 'is-lead-trim', 'is-diagram-tiny'],
    ['is-tighter-spec', 'is-table-min', 'is-lead-trim', 'is-diagram-min']
  ];
  const SPEC_FIT_CLASSES = ['is-tight-spec', 'is-tighter-spec', 'is-lead-trim', 'is-diagram-spec',
    'is-diagram-tighter', 'is-diagram-tiny', 'is-diagram-min', 'is-table-min'];
  let lastSpecFit = null;
  function fitPages() {
    if (typeof document === 'undefined' || !document.getElementById) return [];
    const spec = document.getElementById('pageTechSpec');
    const box = (spec && spec.clientHeight) || 1123, SLACK = 2;
    if (spec) {
      /* Fitting the box is not enough on its own: the footer is painted over
         the last 34 px of the page, so content may only end above it. Both
         conditions are measured; without a layout engine (jsdom) the footer
         limit is Infinity and only the box is judged. */
      const rect = spec.getBoundingClientRect(), foot = spec.querySelector('.pg-foot');
      /* The conceptual-layout line sits above the footer, outside the flow, so
         it is a second floor for the page: the table may not run into it any
         more than it may run under the footer. */
      const layoutNote = spec.querySelector('.ts-diagram-note');
      const floor = foot ? foot.getBoundingClientRect().top : rect.bottom - 34;
      const limit = rect.height ? Math.min(floor, layoutNote ? layoutNote.getBoundingClientRect().top : Infinity) - 1 : Infinity;
      const lowest = () => {
        const body = spec.querySelector('.pg-body');
        let max = 0;
        if (body) for (const kid of body.children) { const r = kid.getBoundingClientRect(); if (r.bottom > max) max = r.bottom; }
        return max;
      };
      const fits = () => spec.scrollHeight <= box + SLACK && lowest() <= limit;
      SPEC_FIT_CLASSES.forEach((c) => spec.classList.remove(c));
      for (const step of SPEC_FIT_STEPS) {
        SPEC_FIT_CLASSES.forEach((c) => spec.classList.toggle(c, step.indexOf(c) >= 0));
        if (fits()) break;
      }
      /* Resizing the drawing after it has been painted leaves Chromium's SVG
         text painted at the old scale, which is why refreshDiagramScale()
         exists at all. Re-laying it out whenever the fit level changes keeps
         the drawing and its labels in step. */
      const applied = SPEC_FIT_CLASSES.filter((c) => spec.classList.contains(c)).join(' ');
      if (applied !== lastSpecFit) { lastSpecFit = applied; refreshDiagramScale(); }
    }
    /* Measured after the ladder, so what is reported is what is still true:
       the specification page appears here only if every step was not enough. */
    const over = [];
    (lastVisible.length ? lastVisible : PAGES).forEach((p) => {
      const el = document.getElementById(p.id);
      /* A hidden page keeps whatever scrollHeight it had when it was last laid
         out, so measuring it reports an overflow that may no longer be true -
         that stale entry then surfaced in the download dialog. Only pages that
         are actually on the sheet are measured. */
      const shown = el && el.closest('.page-wrap') ? getComputedStyle(el.closest('.page-wrap')).display !== 'none' : !!el;
      if (el && shown && el.scrollHeight > box + SLACK) over.push(p.id);
    });
    root.__qsPageOverflow = over;
    return over;
  }

  /* ================================================================== */
  let lastState = null;
  // Project context is derived from the selected supplement, never written
  // back into saved CONTENT, engineering inputs or financial calculations.
  function renderSystemContext(s, f) {
    const A = root.AdditionalSystems, active = A.included(s);
    $('pageInvestment')?.classList.toggle('has-system-context', active);
    const name = A.name(s), short = name.length > 44 ? name.slice(0, 43) + '…' : name;
    const label = $('v_coverSystem');
    const water=root.Rainwater.enabled(s),batteryIncluded=root.Bess.included(s);
    if(label){label.hidden=!(active||batteryIncluded);const text=[active?short:'',active&&water?'Rainwater harvesting':'',batteryIncluded?'Battery Energy Storage':''].filter(Boolean).join(' · ');set('v_coverSystemName',text);label.title=[active?name:'',active&&water?'Rainwater harvesting':'',batteryIncluded?'Battery Energy Storage':''].filter(Boolean).join(' · ');}
    const defaults = {
      img_solution: ['assets/images/page-solution.jpg', 'Modern building with solar roof'],
      img_exec: ['assets/images/summary-carport-ev.jpg', 'Concept render of a house with rooftop solar and an optional EV charging point']
    };
    $('pageExec')?.classList.remove('has-system-image');
    for (const [id, [original, alt]] of Object.entries(defaults)) {
      const img = $(id); if (!img) continue;
      const custom = root.__qsPageImages?.[id];
      const known = [original, ...Object.values(A.presentations).map(it => 'assets/images/' + it.image)];
      const managed = known.some(src => new URL(src, document.baseURI).href === img.src);
      if (!custom && managed) {
        const src = original;
        if (img.getAttribute('src') !== src) img.setAttribute('src', src);
        img.alt = alt;
      }
    }
    $('pageSolution')?.classList.remove('has-system-image');
    // Reset the static scope note every time, so disabling/switching cannot
    // leave a prior system's detail in an otherwise ordinary solar proposal.
    const basicNote = 'The exact equipment ratings are listed in Technical Specification. Detailed inclusions and exclusions are listed in EPC Scope; review those sections before ordering.';
    set('v_soScopeNote', basicNote);
    if (!(active || batteryIncluded)) return;
    const scopeName = [active ? short : '', active && water ? 'Rainwater collection' : '', batteryIncluded ? 'Battery Energy Storage' : ''].filter(Boolean).join(' + ');
    const references = [active ? 'Additional System Scope' : '', active && water ? 'Rainwater Collection' : '', batteryIncluded ? 'Storage Assessment' : ''].filter(Boolean).join(' / ');
    const basis = active ? (A.inBase(s) ? 'system scope in quoted rate' : 'system separately quoted') + (batteryIncluded ? '; battery separately quoted' : '') : 'battery separately quoted';
    set('v_exSub', 'Solar PV + ' + scopeName + ' · ' + basis);
    set('v_soScopeNote', 'Solar equipment is specified in Technical Specification and EPC Scope. Additional scope: ' + scopeName + '. See ' + references + ' for details and exclusions.');
    set('v_scClosing', CONTENT.pageScope.closing + ' Additional scope: ' + scopeName + '; see ' + references + '.');
    if (!active) return;
    set('v_inSub', short + ' · ' + A.priceText(s));
    set('v_inGrossScope', A.inBase(s) ? 'System scope included in base quote; no second charge.' : 'System upgrade excluded; agree its price and payments separately.');
    if (batteryIncluded) set('v_inGrossScope', $('v_inGrossScope').textContent + ' Battery priced separately.');
    if (water) set('v_inGrossScope', $('v_inGrossScope').textContent + ' Harvesting: ' + root.Rainwater.priceText(s) + (s.systemWaterPriceMode === 'included' ? '; no second charge.' : ', separately quoted.'));
    if (A.inBase(s)) {
      set('v_inCostNetL', CONTENT.pageInvestment.cards.netInvestment);
      set('v_inPayNote', 'System scope included. ' + CONTENT.pageInvestment.paymentNote);
      set('v_finSub', 'Cash-flow illustration uses the entered solar quote, including scope priced in its base rate; system operating effects are not modelled.');
      set('v_opSub', 'Solar options; verify included system scope and rates for each option. No upgrade price is added automatically.');
    }
  }

  function renderAll(stateOverride) {
    const raw = stateOverride || readState();
    const s = root.Bess.resolve(root.AdditionalSystems.resolve(raw),F.compute(raw));
    if(!stateOverride) root.Bess.applyDerived(s);
    lastState = s;
    const f = F.compute(s);
    const v = tplVars(s, f);
    renderChrome(s, f);
    PAGES.forEach((p) => { try { p.render(s, f, v); } catch (e) { console.error('render', p.id, e); } });
    root.Bess.syncControls(s);
    root.AdditionalSystems.sync(s);
    if(root.AdditionalSystems.included(s)){
      set('v_exSub','Solar-only figures • separately priced system supplement included; final net savings require site modelling.');
      set('v_svSub','Solar-only potential energy value • additional controls / loads are not modelled.');
      set('v_inSub','Solar-only pricing • battery and additional-system upgrades are priced separately.');
      set('v_inCostNetL','Solar-only net investment');
      set('v_inPayNote','Solar-only milestones. '+CONTENT.pageInvestment.paymentNote);
      set('v_finSub','Solar-only cash-flow illustration • optional-system prices and operating effects are not included.');
      set('v_opSub','Solar-only options • optional systems are proposal-level and priced separately.');
      set('v_exHeroNetLabel','Estimated Monthly Generation');
      set('v_tmSub','Solar EPC terms • additional system scope, price and payment terms require separate agreement.');
    }
    renderSystemContext(s, f);
    updateLiveChip(s, f);
    root.SupplementDesign.fit();
    fitPages();
    drawCharts(f);
    if (typeof document !== 'undefined' && document.dispatchEvent) {
      try { document.dispatchEvent(new CustomEvent('qs:rendered')); } catch (e) { /* noop */ }
    }
    return { s, f };
  }


  /* The engineering design-basis inputs, read in one place. readState() is a
     hand-written list (collectForm() is the generic one used for saving), so a
     new input has to be named here or the engine never sees it. */
  const ENGINEERING_IDS = [
    'tiltDeg', 'latitudeDeg', 'shadeHalfWindowHours', 'roofSetbackM',
    'windSpeed', 'terrainCategory', 'buildingHeightM', 'windK1', 'windK3', 'windK4',
    'netUpliftCp', 'roofZone', 'anchorsPerModule', 'moduleLoadClassPa',
    'moduleVoc', 'moduleVmp', 'moduleIsc', 'moduleImp',
    'moduleVocBetaPct', 'moduleVmpBetaPct',
    'inverterVmaxDc', 'mpptMinV', 'mpptMaxV', 'inverterMaxCurrentA',
    'minAmbientC', 'maxCellC', 'dcCableLengthM', 'dcCableSizeMm2',
    'acCableLengthM', 'acCableSizeMm2',
    'soilResistivity', 'earthTargetOhm', 'electrodeLengthM', 'electrodeDiaM',
    'electrodeEfficiency', 'thunderstormDays', 'lpsClass', 'buildingLengthM', 'buildingWidthM',
    'moduleWeightKg', 'rackKgPerM2', 'roofLoadBenchmarkKgM2'
  ];

  function readState() {
    const g = (id) => { const el = $(id); return el ? el.value : ''; };
    /* A bank of N units must be sized on each unit's datasheet AC rating,
       so a blank rated-kW field takes that figure when a bank is requested.
       A single unit keeps the historical "blank means contracted capacity". */
    const typedCount = parseInt(g('inverterCount'), 10);
    const banked = ($('inverterMixed') && $('inverterMixed').checked)
      || (Number.isFinite(typedCount) && typedCount > 1);
    const inverterKw = g('inverterKw') || (banked ? (function () {
      try {
        const row = (root.EquipmentStore && typeof root.EquipmentStore.datasheetRow === 'function')
          ? root.EquipmentStore.datasheetRow('inverters', g('inverterMake'), g('inverterModel')) : null;
        return row && row.kw != null && row.kw !== '' ? String(row.kw) : '';
      } catch (e) { return ''; }
    })() : '');
    const state = {
      ...root.Bess.readForm(),
      ...root.AdditionalSystems.readForm(),
      companyName: g('companyName'), companyTagline: g('companyTagline'),
      companyPhone: g('companyPhone'), companyEmail: g('companyEmail'),
      companyAddress: g('companyAddress'), companyWebsite: g('companyWebsite'),
      statYears: g('statYears'), statProjects: g('statProjects'), statCapacity: g('statCapacity'),
      prepName: g('prepName'),
      customerType: g('customerType'), custName: g('custName'), custSalutation: g('custSalutation'), custSalutationCustom: g('custSalutationCustom'), custSpokenName: g('custSpokenName'), custAddress: g('custAddress'),
      siteGeoName: g('siteGeoName'), siteGeoLat: g('siteGeoLat'), siteGeoLng: g('siteGeoLng'),
      nasaGhi: g('nasaGhi'), nasaWind: g('nasaWind'), nasaElevation: g('nasaElevation'),
      nasaWindowStart: g('nasaWindowStart'), nasaWindowEnd: g('nasaWindowEnd'), nasaSource: g('nasaSource'),
      propDate: g('propDate'), propRef: g('propRef'), propVersion: g('propVersion'),
      validityDays: g('validityDays'), monthlyBill: g('monthlyBill'),
      capacity: g('capacity'), genFactor: g('genFactor'),
      moduleMake: g('moduleMake'), moduleWattage: g('moduleWattage'), moduleTech: g('moduleTech'),
      moduleLengthMm: g('moduleLengthMm'), moduleWidthMm: g('moduleWidthMm'),
      inverterMake: g('inverterMake'), inverterModel: g('inverterModel'), inverterKw,
      inverterCount: g('inverterCount'),
      inverterMixed: $('inverterMixed') ? $('inverterMixed').checked : false,
      inverterBank: g('inverterBank'),
      optimizerSystem: g('optimizerSystem'), optimizerModel: g('optimizerModel'),
      mountMake: g('mountMake'), cableMake: g('cableMake'),
      roofType: g('roofType'), availableArea: g('availableArea'),
      roofClearanceFactor: g('roofClearanceFactor'),
      ...Object.fromEntries(ENGINEERING_IDS.map((id) => [id, g(id)])),
      pvsystUrl: g('pvsystUrl'), arkaUrl: g('arkaUrl'), engineeringDesignNote: g('engineeringDesignNote'),
      /* The form collects ₹/Wp; the engine and every stored field work in
         ₹/kWp, so the conversion happens here at the single boundary. */
      costPerKwp: String((parseFloat(g('costPerWp')) || 0) * 1000), gstPercent: g('gstPercent'),
      corpTaxRate: g('corpTaxRate'), depreciationRate: g('depreciationRate'),
      tariff: g('tariff'), escalation: g('escalation'), degradation: g('degradation'),
      subsidyOverride: g('subsidyOverride'), rwaEligibleKwp: g('rwaEligibleKwp'), stateTopUp: g('stateTopUp'), co2Factor: g('co2Factor'), treeFactor: g('treeFactor'),
      payAdvance: g('payAdvance'), payDispatch: g('payDispatch'), payCompletion: g('payCompletion'),
      payMilestoneCount: g('payMilestoneCount') || '3', payFourth: g('payFourth'),
      payLabel1: g('payLabel1'), payLabel2: g('payLabel2'), payLabel3: g('payLabel3'), payLabel4: g('payLabel4'),
      bomModules: g('bomModules'), bomInverter: g('bomInverter'), bomStructure: g('bomStructure'),
      bomBos: g('bomBos'), bomInstall: g('bomInstall'), bomLiaison: g('bomLiaison'),
      loanAmt: g('loanAmt'), loanRate: g('loanRate'), loanYears: g('loanYears'),
      durationText: g('durationText'), jurisdiction: g('jurisdiction'), surveyWindow: g('surveyWindow'),
      shareUrl: g('shareUrl'), galleryUrl: g('galleryUrl'), qrDestinationType: g('qrDestinationType'),
      briefingEnabled: $('briefingEnabled') ? $('briefingEnabled').checked : true,
      options: (root.__qsOptions || [])
    };
    /* A mixed-rating bank carries its own units. The frozen finance module
       forms the rating as unit × count, so the state carries the true bank
       total as the rating and the count stays one - otherwise it would have
       to invent one averaged unit that no datasheet publishes. An incomplete
       bank (a unit the catalogue cannot identify) is left to the editor and
       never silently replaces the single-inverter path. */
    if (state.inverterMixed) {
      const bp = (root.Engineering && typeof root.Engineering.inverterBankPlan === 'function')
        ? root.Engineering.inverterBankPlan(state) : null;
      if (bp && bp.ok) {
        state.inverterKw = String(bp.totalKw);
        state.inverterCount = '1';
      } else state.inverterMixed = false;
    }
    return state;
  }

  // Chromium can retain SVG text paint coordinates from the previous ancestor
  // scale even though getBBox/getBoundingClientRect report the new geometry.
  // Rebuild this small, handler-free SVG after preview/PDF transform changes.
  function refreshDiagramScale() {
    const svg = $('v_tsDiagram')?.firstElementChild;
    if (svg) svg.replaceWith(svg.cloneNode(true));
  }

  root.Render = { safeHttpUrl, requestFormUrl: () => feedbackUrl(document.body.classList.contains('portal-mode') ? location.href : root.StateStore?.collectForm?.().shareUrl), renderAll, fitPages, PAGES, drawCharts, readState, pageNum, visiblePages, refreshDiagramScale,
    get lastState() { return lastState; },
    get lastVisible() { return lastVisible; } };
})(typeof self !== 'undefined' ? self : this);
