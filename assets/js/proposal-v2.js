/* Proposal pages 5 (Proposed Solution) and 6 (Technical Specification) -
   the 2026 layout. Runs after every render and only re-arranges what the
   renderer already wrote: headings, cards, table values and notes keep their
   ids, so the editor, Document Studio and every test that reads them keep
   working. The specification table stays in the DOM (hidden) as the single
   source; the cards are rebuilt from its rows, so an edit to a row shows on
   its card. The legacy SVG diagram also stays in the DOM because the power
   report (experience.js) reads it. */
'use strict';
(function (root) {
  const doc = root.document;
  if (!doc || !root.Render) return;
  const $ = (id) => doc.getElementById(id);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const IMG = 'assets/images/';

  /* Line icons (24 px grid, stroke = currentColor). */
  const ICON = {
    bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z" fill="currentColor" stroke="none"/>',
    bars: '<path d="M4 20h17" /><rect x="5" y="13" width="3" height="7" fill="currentColor" stroke="none"/><rect x="10" y="9" width="3" height="11" fill="currentColor" stroke="none"/><rect x="15" y="5" width="3" height="15" fill="currentColor" stroke="none"/><path d="M5 9l5-4 4 3 6-5"/>',
    panel: '<path d="M4.5 4h15l2 10h-19z"/><path d="M3.3 9h17.4M9 4l-.8 10M15 4l.8 10M12 14v4M8 20h8"/>',
    inverter: '<rect x="5" y="3" width="14" height="16" rx="2"/><rect x="8" y="6.5" width="8" height="5" rx="1"/><path d="M9.5 9.3c.8-1.4 1.6-1.4 2.5 0s1.7 1.4 2.5 0M9 22v-3M15 22v-3"/>',
    structure: '<path d="M3 11 13 5h8l-10 6z"/><path d="M5 11v9M9.5 11v9M19 5v15M14.5 8v12M3 20h18"/>',
    /* Maintenance walkway: a platform deck with its handrail above it. Four
       strokes only - this is drawn at 14px in a key cell, where a busier glyph
       turns to mush. */
    walkway: '<path d="M3 15h18M3 21h18"/><path d="M5 15V9.5h14V15"/><path d="M5 21v-6M19 21v-6"/>',
    shieldCheck: '<path d="M12 21.5s7.5-3.6 7.5-9.5V5.5L12 2.5l-7.5 3V12c0 5.9 7.5 9.5 7.5 9.5z"/><path d="m8.8 12 2.2 2.2 4.3-4.4"/>',
    shield: '<path d="M12 21.5s7.5-3.6 7.5-9.5V5.5L12 2.5l-7.5 3V12c0 5.9 7.5 9.5 7.5 9.5z"/>',
    landmark: '<path d="M3 21h18M5 18h14M6 18v-7M10 18v-7M14 18v-7M18 18v-7M12 3l9 5H3z"/>',
    award: '<circle cx="12" cy="9" r="6"/><path d="m8.6 13.8-1.6 8.2 5-2.8 5 2.8-1.6-8.2"/><path d="m9.6 9 1.7 1.7 3.2-3.2"/>',
    compass: '<circle cx="12" cy="4.5" r="2"/><path d="M11 6.3 4.5 21M13 6.3 19.5 21M6.4 16.5h11.2M12 2.5V1"/>',
    layers: '<path d="m12 3 9.5 4.8L12 12.6 2.5 7.8z"/><path d="m2.5 12.2 9.5 4.8 9.5-4.8"/><path d="m2.5 16.4 9.5 4.8 9.5-4.8"/>',
    calendarCheck: '<rect x="3" y="4.5" width="18" height="17" rx="2"/><path d="M8 2.5v4M16 2.5v4M3 9.5h18"/><path d="m8.8 15.5 2.2 2.2 4.3-4.4"/>',
    factory: '<path d="M2.5 21V10l5 3.2V10l5 3.2V6.5h3.5L18 3h2l1.5 18z"/><path d="M2.5 21h19M7 17h2M12 17h2"/>',
    gear: '<circle cx="12" cy="12" r="3.2"/><circle cx="12" cy="12" r="7.6" stroke-width="3.4" stroke-dasharray="2.6 2.4"/><circle cx="12" cy="12" r="6"/>',
    grid: '<rect x="3" y="5" width="18" height="14" rx="1"/><path d="M3 9.7h18M3 14.3h18M9 5v14M15 5v14"/>',
    expand: '<path d="M8.5 3H3v5.5M15.5 3H21v5.5M21 15.5V21h-5.5M3 15.5V21h5.5M3 3l6 6M21 3l-6 6M21 21l-6-6M3 21l6-6"/>',
    wave: '<path d="M2 12c2.5-7 5-7 7.5 0s5 7 7.5 0c1.2-3.4 2.5-5 5-3"/>',
    gauge: '<path d="M3.5 18a8.5 8.5 0 1 1 17 0"/><path d="m12 18 4.5-6.5M6.5 13.5l1 .6M12 8.5v1.2M17.5 13.5l-1 .6"/>',
    link: '<path d="M10 13.5a4.6 4.6 0 0 0 6.6.4l2.9-2.9a4.6 4.6 0 0 0-6.5-6.5l-1.3 1.3"/><path d="M14 10.5a4.6 4.6 0 0 0-6.6-.4L4.5 13a4.6 4.6 0 0 0 6.5 6.5l1.3-1.3"/>',
    wifi: '<path d="M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.6 16a5 5 0 0 1 6.8 0"/><circle cx="12" cy="19.3" r="1.2" fill="currentColor" stroke="none"/>',
    cable: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><path d="M20.5 12H23"/>',
    earth: '<path d="M12 2.5v9.5M4 12h16M7 16h10M10 20h4"/>',
    lightning: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
    doc: '<path d="M14 2.5H6.5a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8z"/><path d="M14 2.5V8h5.5M8 12.5h8M8 16.5h6"/>',
    wind: '<path d="M3 8h10a3 3 0 1 0-3-3M3 12h15a3 3 0 1 1-3 3M3 16h7"/>',
    pencil: '<rect x="3" y="3" width="18" height="18" rx="2.5"/><path d="m7.5 16.5 1-3.5 6.5-6.5 2.5 2.5-6.5 6.5z"/>',
    pin: '<path d="M12 21.5s7-6.6 7-11.5a7 7 0 1 0-14 0c0 4.9 7 11.5 7 11.5z"/><circle cx="12" cy="10" r="2.5"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M19.1 4.9l-1.8 1.8M6.7 17.3l-1.8 1.8"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18M4.6 7.5h14.8M4.6 16.5h14.8"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    tower: '<path d="M12 1.5 7.5 22.5M12 1.5l4.5 21M5 6h14M4 10.5h16M8.6 10.5l6.5 5.5M15.4 10.5 8.9 16M8.3 16h7.4M7.7 19.5l7.6-3.5M16.3 19.5 8.7 16M5 6 3.5 8M19 6l1.5 2M4 10.5 3 12.5M20 10.5l1 2M10.3 6l3.4 4.5M13.7 6l-3.4 4.5"/>'
  };
  function icon(name, size, cls, sw) {
    return '<svg class="' + (cls || 'pv2-svg') + '" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' +
      (sw || 1.7) + '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICON[name] || ICON.check) + '</svg>';
  }
  /* Links between the nodes. One-way links are the chevron pairs the owner's
     drawing uses; the two links that carry power both ways are his block-arrow
     pair, green pointing back and navy pointing out. All of it is SVG, so nothing
     here can blur at any zoom - which is exactly what the raster could not do. */
  const TONE = { dc: '#1E9E63', ac: '#14263A', bi: '#1E9E63', navy: '#14263A' };
  function chevronPair(colour) {
    /* His chevrons. These outlines were verified by rasterising the path data and
       looking at it - two attempts before this one read as one solid wedge (no
       notch) because the inner point sat flush with the outer one. Two chevrons,
       thick band, 5px notch, second tucked behind the first. */
    const one = (ox, fill) =>
      '<path d="M' + ox + ' 0 L' + (ox + 6.24) + ' 0 L' + (ox + 12.48) + ' 9 L' + (ox + 6.24) + ' 18 ' +
      'L' + ox + ' 18 L' + (ox + 3.68) + ' 9 Z" fill="' + fill + '"/>';
    return '<svg class="pv2-link-svg" width="22" height="18" viewBox="0 0 22 18" aria-hidden="true">' +
      one(0, colour) + one(9.36, colour) + '</svg>';
  }
  function blockPair() {
    /* His block pair: green pointing back to the meter, navy pointing out to the
       grid. Verified the same way - the first version had the two heads facing
       inwards, which read as arrows colliding rather than as two-way flow. */
    /* Navy points back to the meter on the left, green points out to the grid on
       the right - swapped from how it was drawn first. */
    const left = '<path d="M0.93 9 L7 3 L7 6.5 L11.2 6.5 L11.2 11.5 L7 11.5 L7 15 Z" fill="' + TONE.navy + '"/>';
    const right = '<path d="M22.4 9 L16.33 3 L16.33 6.5 L12.13 6.5 L12.13 11.5 L16.33 11.5 L16.33 15 Z" fill="' + TONE.bi + '"/>';
    return '<svg class="pv2-link-svg" width="24" height="18" viewBox="0 0 24 18" aria-hidden="true">' +
      left + right + '</svg>';
  }
  function arrow(dir, tone) {
    if (dir === 'both') return blockPair();
    return chevronPair(TONE[tone] || TONE.ac);
  }
  const SWOOSH = '<svg class="pv2-swoosh" viewBox="0 0 794 88" preserveAspectRatio="none" aria-hidden="true">' +
    '<path d="M0 40C0 28 10 22 26 22H470C600 22 700 16 794 2V88H0Z" fill="#14263A"/>' +
    '<path d="M430 22.5C590 21 700 14 794 0V7C700 21 600 27 470 26.5Z" fill="#F2811D"/></svg>';

  /* ---------------- shared chrome: header banner + navy footer -------------- */
  function chrome(page) {
    /* Header and footer stay the proposal's standard ones; drop anything an
       earlier version of this layout injected. */
    page.classList.add('pv2');
    page.querySelectorAll('.pv2-doc,.pv2-swoosh').forEach((n) => n.remove());
  }
  function accent(h) {
    if (!h || h.querySelector('em')) return;
    const words = (h.textContent || '').trim().split(/\s+/);
    if (words.length < 2) return;
    const last = words.pop();
    /* Two balanced lines, as in the design: the last three words drop together. */
    const tail = words.length >= 4 ? words.splice(words.length - 2) : [];
    h.textContent = words.join(' ') + ' ';
    if (tail.length) { h.append(doc.createElement('br'), doc.createTextNode(tail.join(' ') + ' ')); }
    const em = doc.createElement('em'); em.textContent = last; h.append(em);
  }
  function label(text, extra) {
    return '<div class="' + (extra === 'sec-label' ? 'sec-label pv2-ov-label' : 'pv2-label' + (extra ? ' ' + extra : '')) + '">' +
      (extra === 'sec-label' ? esc(text) : '<i aria-hidden="true"></i><span>' + esc(text) + '</span>') + '</div>';
  }
  /* The value row keeps the proposal's own two-tone marks (ProposalMarks), the
     same artwork every other page's footer uses, in the same four-palette
     rotation. Falling back to the line icons only if that file is absent. */
  const PALETTES = ['warm', 'sage', 'lavender', 'blue'];
  function valueMark(ic, i) {
    const M = root.ProposalMarks;
    return M && M.get ? M.get(ic, 26, PALETTES[i % 4]) : icon(ic, 26, 'pv2-svg', 1.4);
  }
  /* Same markup shape as .proposal-value-footer .pv-values on the other pages:
     inline mark + copy, one copy span per label. Only the artwork and the words
     differ, so the two bands read as one component. */
  function values(items) {
    return '<ul class="pv2-values">' + items.map(([ic, a, b], i) =>
      '<li><span class="pv2-mark">' + valueMark(ic, i) + '</span>' +
      '<span class="pv2-label">' + esc(a) + '<br>' + esc(b) + '</span></li>').join('') + '</ul>';
  }

  /* --------------------------- PAGE 5 ------------------------------------- */
  function cardIcon(i, title) {
    if (i === 0) return 'bolt'; if (i === 1) return 'bars'; if (i === 2) return 'panel';
    const t = String(title || '').toLowerCase();
    if (/inverter/.test(t)) return 'inverter';
    if (/mount|structure/.test(t)) return 'structure';
    if (/balance|bos|protection/.test(t)) return 'shieldCheck';
    if (/net|subsid|meter/.test(t)) return 'landmark';
    if (/warrant/.test(t)) return 'award';
    return 'check';
  }
  /* The overview used to be the owner's finished render, pasted in as one image.
     It is a live diagram now - see flowDiagram() - because the render carried its
     own labels and its own "13 x 545 Wp" / "7 kW", so every quote printed the same
     numbers, and a raster can never be text-sharp at every zoom. His drawings
     still supply the seven equipment photos the nodes use. */

  /* Derive dynamic inverter, optimizer, storage, module-warranty and customer-sector
     terminology from live quotation inputs without mutating saved CONTENT defaults.
     "Hybrid" is strictly reserved for quotations that include Battery Storage (BESS). */
  function equipmentContext(s, f) {
    const st = s || {};
    const fin = f || (root.Finance && root.Finance.compute ? (() => { try { return root.Finance.compute(st); } catch (_) { return null; } })() : null) || {};
    const hasBattery = Boolean(root.Bess && typeof root.Bess.included === 'function' && root.Bess.included(st));
    const acCoupled = hasBattery && String(st.bessCoupling || '').toLowerCase() === 'ac';
    const isHybrid = hasBattery && !acCoupled;
    const optMode = String(st.optimizerSystem || 'none').toLowerCase();
    const hasOptimizer = optMode === 'auto' || optMode === 'manual' || /\boptimizer/i.test(String(st.coverSystemType || ''));

    const cat = (root.EquipmentStore && typeof root.EquipmentStore.cat === 'function')
      ? root.EquipmentStore.cat() : (root.CATALOGUE_DATA || {});
    let mixed = null;
    try {
      if (st.inverterMixed && root.Engineering && typeof root.Engineering.inverterBankPlan === 'function') {
        const bp = root.Engineering.inverterBankPlan(st);
        if (bp && bp.ok) mixed = bp;
      }
    } catch (_) { mixed = null; }

    let invRow = null;
    if (!mixed) {
      try {
        const rows = (cat.inverters || []).filter((r) => r && String(r.make || '') === String(st.inverterMake || ''));
        invRow = rows.find((r) => String(r.model || '') === String(st.inverterModel || '')) || null;
        if (!invRow && st.inverterMake && fin.inverterUnitKw > 0) {
          if (st.inverterModel || !rows.length) {
            invRow = (root.EquipmentStore && root.EquipmentStore.datasheetRow)
              ? root.EquipmentStore.datasheetRow('inverters', st.inverterMake, st.inverterModel, fin.inverterUnitKw) : null;
          } else {
            let best = null, bestD = Infinity;
            rows.forEach((r) => {
              const k = Number(r.kw);
              if (isFinite(k)) { const d = Math.abs(k - fin.inverterUnitKw); if (d < bestD) { bestD = d; best = r; } }
            });
            if (best && bestD <= 1) invRow = best;
          }
        }
      } catch (_) { invRow = null; }
    }

    let optModelName = '';
    if (hasOptimizer) {
      try {
        const strPlan = (root.Engineering && typeof root.Engineering.string === 'function')
          ? root.Engineering.string(st, fin.moduleCount ? { moduleCount: fin.moduleCount } : undefined) : null;
        if (strPlan && strPlan.optimizer && strPlan.optimizer.model) optModelName = String(strPlan.optimizer.model).trim();
      } catch (_) {}
      if (!optModelName && optMode === 'manual' && st.optimizerModel) optModelName = String(st.optimizerModel).trim();
      if (!optModelName && optMode === 'auto' && invRow && invRow.optModel) optModelName = String(invRow.optModel).trim();
    }

    let bankRows = [];
    if (st.inverterMixed && st.inverterBank) {
      try { const p = JSON.parse(st.inverterBank); if (Array.isArray(p)) bankRows = p; } catch (_) {}
    }
    const invCorpus = [st.inverterMake, st.inverterModel, ...bankRows.map((u) => [u && u.make, u && u.model].join(' '))].join(' ');
    const hasMicro = !hasOptimizer && !hasBattery && /\bmicro[\s-]*inverter\b|\benphase\b|\bhoymiles\b/i.test(invCorpus);

    const uniq = (arr) => [...new Set(arr.filter((v) => v !== null && v !== undefined && v !== ''))];
    let phaseLabel = '';
    if (mixed) {
      const phases = uniq(mixed.units.map((u) => u.row && u.row.phase));
      phaseLabel = phases.length === 1
        ? (phases[0] === 3 ? 'Three-phase' : phases[0] === 1 ? 'Single-phase' : String(phases[0]))
        : (phases.length > 1 ? 'Three-phase / Single-phase' : '');
    } else if (invRow && invRow.phase) {
      phaseLabel = invRow.phase === 3 ? 'Three-phase' : invRow.phase === 1 ? 'Single-phase' : String(invRow.phase);
    }

    const isPlural = Boolean(mixed || (fin.inverterUnits && fin.inverterUnits > 1));
    const invTitle = hasMicro ? 'Microinverter System'
      : (isHybrid && hasOptimizer) ? 'Hybrid Inverter (Optimizer-Based)'
      : isHybrid ? 'Hybrid Inverter'
      : (acCoupled && hasOptimizer) ? 'String Inverter (Optimizer + AC BESS)'
      : acCoupled ? 'String + Storage Inverter'
      : hasOptimizer ? 'String Inverter (Optimizer-Based)'
      : 'String Inverter';

    const kW = fin.inverterKw || st.inverterKw || '';
    const invFlowTitle = hasMicro ? 'Microinverters' : (isHybrid ? 'Hybrid Inverter' : 'String Inverter');
    const invFlowSub = kW
      ? (kW + ' kW' + (hasOptimizer ? ' · Optimizers' : (acCoupled ? ' · AC BESS' : '')))
      : (hasOptimizer ? 'Optimizers' : '');

    const specBase = hasMicro ? 'Grid-tied microinverter system'
      : (isHybrid && hasOptimizer) ? ('Hybrid ' + (isPlural ? 'inverters' : 'inverter') + ' (Optimizer-Based)')
      : isHybrid ? ('Hybrid ' + (isPlural ? 'inverters' : 'inverter'))
      : (acCoupled && hasOptimizer) ? ('String ' + (isPlural ? 'inverters' : 'inverter') + ' (Optimizer-Based · AC BESS)')
      : acCoupled ? ('Grid-tied string ' + (isPlural ? 'inverters' : 'inverter') + ' (AC-coupled BESS)')
      : hasOptimizer ? ('String ' + (isPlural ? 'inverters' : 'inverter') + ' (Optimizer-Based)')
      : ('Grid-tied string ' + (isPlural ? 'inverters' : 'inverter'));
    const invSpecType = specBase + (phaseLabel ? ' · ' + phaseLabel : '');

    const invSolDesc = hasMicro
      ? 'Module-level microinverters with per-panel MPPT & real-time Wi-Fi monitoring'
      : (isHybrid && hasOptimizer)
        ? 'Hybrid inverter with module-level power optimizers, battery interface & Wi-Fi monitoring'
        : isHybrid
          ? 'High-efficiency hybrid inverter with battery storage interface & real-time Wi-Fi monitoring'
          : acCoupled
            ? 'Grid-tied string inverter paired with AC-coupled battery interface & Wi-Fi monitoring'
            : hasOptimizer
              ? 'High-efficiency string inverter with module-level power optimizers & Wi-Fi monitoring'
              : 'High-efficiency string inverter with real-time Wi-Fi monitoring';

    const makeClean = String(st.inverterMake || '').trim();
    const invExecDesc = [
      makeClean,
      hasMicro ? 'module-level microinverters'
        : (isHybrid && hasOptimizer) ? ('hybrid inverter with ' + (optModelName ? optModelName + ' ' : '') + 'power optimizers')
        : isHybrid ? 'hybrid inverter with battery storage interface'
        : acCoupled ? 'grid-tied string inverter with AC storage interface'
        : hasOptimizer ? ('string inverter with ' + (optModelName ? optModelName + ' ' : '') + 'power optimizers')
        : 'grid-tied string inverter'
    ].filter(Boolean).join(' - ') + '.';

    const invScopeLine = (isHybrid && hasOptimizer)
      ? 'Supply of Solar Modules, Hybrid Inverter (Optimizer-Based), Power Optimizers, Mounting Structure & BOS'
      : hasOptimizer
        ? 'Supply of Solar Modules, String Inverter (Optimizer-Based), Power Optimizers, Mounting Structure & BOS'
        : isHybrid
          ? 'Supply of Solar Modules, Hybrid Inverter, Module Mounting Structure & Balance of System (BOS)'
          : hasMicro
            ? 'Supply of Solar Modules, Microinverters, Module Mounting Structure & Balance of System (BOS)'
            : 'Supply of Solar Modules, String Inverter, Module Mounting Structure & Balance of System (BOS)';

    const invShortScopeLine = (isHybrid && hasOptimizer)
      ? 'Solar modules, hybrid inverter (optimizer-based), power optimizers, mounting structure and BOS.'
      : hasOptimizer
        ? 'Solar modules, string inverter (optimizer-based), power optimizers, mounting structure and BOS.'
        : isHybrid
          ? 'Solar modules, hybrid inverter, mounting structure and balance of system.'
          : hasMicro
            ? 'Solar modules, microinverters, mounting structure and balance of system.'
            : 'Solar modules, string inverter, mounting structure and balance of system.';

    let modPerfYears = 25, modProdYears = 10;
    try {
      const mRows = (cat.modules || []).filter((r) => r && String(r.make || '') === String(st.moduleMake || ''));
      const mExact = (st.moduleModel && mRows.find((r) => String(r.model || '') === String(st.moduleModel)))
        || (fin.moduleWattage && mRows.find((r) => Number(r.wp) === Number(fin.moduleWattage)))
        || null;
      const wRaw = mExact && mExact.warrantyYr != null ? String(mExact.warrantyYr).trim() : '';
      const pairMatch = /(\d+)\s*Product\s*\/\s*(\d+)\s*Power/i.exec(wRaw);
      if (pairMatch) {
        modProdYears = Number(pairMatch[1]) || 10;
        modPerfYears = Number(pairMatch[2]) || 25;
      } else {
        const n = Number(wRaw);
        if (Number.isFinite(n) && n >= 25) modPerfYears = n;
        else if (Number.isFinite(n) && n >= 10 && n < 25) modProdYears = n;
      }
    } catch (_) {}

    const custType = String(st.customerType || '').toLowerCase();
    const nonSubsidyCommercial = (custType === 'commercial' || custType === 'industrial') && !(Number(fin.subsidy) > 0);
    const isAluminiumMount = /\balumin/i.test(String(st.mountMake || '')) && !/\bgi\b|\bgalvan/i.test(String(st.mountMake || ''));

    return {
      hasBattery, acCoupled, isHybrid, hasOptimizer, optModelName, hasMicro,
      invTitle, invFlowTitle, invFlowSub, invSpecType, invSolDesc, invExecDesc,
      invScopeLine, invShortScopeLine,
      modPerfYears, modProdYears, nonSubsidyCommercial, isAluminiumMount
    };
  }

  /* A line the user reworded in "Pages, sections & text" is theirs. Document Studio
     marks it (data-doc-edited); the wording worked out here from the equipment
     must not put the standard text back over it on the next render. */
  const userWorded = (el) => !!(el.closest && (el.closest('[data-doc-edited]') || el.querySelector('[data-doc-edited]')));
  function setIfDiff(el, text) {
    if (!el || text === undefined || userWorded(el)) return;
    if (!el.hasAttribute('data-pv2-authored')) el.setAttribute('data-pv2-authored', el.textContent || '');
    if (el.textContent !== text) el.textContent = text;
  }

  function syncDynamicCopy(s, f) {
    const eq = equipmentContext(s, f);
    const C = root.CONTENT || {};
    const isDefault = (val, allowed) => allowed.includes(String(val == null ? '' : val).trim());

    /* Page 2: Executive Summary — What You Are Getting */
    const pExec = $('pageExec');
    if (pExec && pExec.dataset.docApplied !== '1') {
      const incItems = $('v_exIncluded') ? [...$('v_exIncluded').querySelectorAll('.inc-item')] : [];
      const cInc1 = C.pageSolution && C.pageSolution.included && C.pageSolution.included[1];
      if (incItems[1] && cInc1 && isDefault(cInc1.title, ['String Inverter', 'Smart Inverter', 'Inverter'])) {
        setIfDiff(incItems[1].querySelector('.inc-t'), eq.invTitle);
        if (cInc1.mode === 'inverter') setIfDiff(incItems[1].querySelector('.inc-d'), eq.invExecDesc);
      }
      if (incItems[6] && isDefault(C.shared && C.shared.warrantyLine, ['25-Year Module Performance Warranty'])) {
        setIfDiff(incItems[6].querySelector('.inc-t'), eq.modPerfYears + '-Year Performance Warranty');
      }
      if (incItems[7]) {
        if (eq.nonSubsidyCommercial) {
          setIfDiff(incItems[7].querySelector('.inc-t'), 'Net-Metering & DISCOM Liaisoning');
          setIfDiff(incItems[7].querySelector('.inc-d'), 'End-to-end DISCOM feasibility, net-metering and commissioning paperwork.');
        } else {
          setIfDiff(incItems[7].querySelector('.inc-t'), 'Net-Metering & Subsidy Procedure');
          setIfDiff(incItems[7].querySelector('.inc-d'), 'End-to-end DISCOM application and PM Surya Ghar paperwork handled for you.');
        }
      }
    }

    /* Page 4: Why Rooftop Solar — Benefit #6 for Commercial / Industrial */
    const pWhy = $('pageWhySolar');
    if (pWhy && pWhy.dataset.docApplied !== '1') {
      const bCards = $('v_wsBenefits') ? [...$('v_wsBenefits').querySelectorAll('.benefit-card')] : [];
      const b5 = C.pageWhySolar && C.pageWhySolar.benefits && C.pageWhySolar.benefits[5];
      if (bCards[5] && b5 && isDefault(b5.title, ['Government Subsidy & Net Metering'])) {
        setIfDiff(bCards[5].querySelector('.card-title'), eq.nonSubsidyCommercial ? 'Tax Depreciation & Net Metering' : b5.title);
        setIfDiff(bCards[5].querySelector('.card-desc'), eq.nonSubsidyCommercial
          ? 'Claim eligible Section 32 accelerated depreciation benefits and earn credits by exporting surplus power to the grid.'
          : b5.desc);
      }
    }

    /* Page 5: Proposed Solution — Inverter, Subsidy & Module Warranty cards */
    const pSol = $('pageSolution');
    if (pSol && pSol.dataset.docApplied !== '1') {
      const sCards = $('v_soSpecs') ? [...$('v_soSpecs').querySelectorAll('.spec-card')] : [];
      const sp = (C.pageSolution && C.pageSolution.specs) || [];
      if (sCards[3] && sp[0] && isDefault(sp[0].title, ['String Inverter', 'Inverter', 'Hybrid/String Inverter'])) {
        setIfDiff(sCards[3].querySelector('.spec-t'), eq.invTitle);
      }
      if (sCards[3] && sp[0] && isDefault(sp[0].desc, [
        'High-efficiency string inverter with real-time Wi-Fi monitoring',
        'High-efficiency hybrid/string inverter with real-time Wi-Fi monitoring'
      ])) {
        setIfDiff(sCards[3].querySelector('.card-desc'), eq.invSolDesc);
      }
      if (sCards[6] && sp[3] && isDefault(sp[3].title, ['Net Metering & Government Subsidy'])) {
        setIfDiff(sCards[6].querySelector('.spec-t'), eq.nonSubsidyCommercial ? 'DISCOM Net Metering & Approvals' : sp[3].title);
      }
      if (sCards[7] && sp[4] && isDefault(sp[4].desc, ['25 years module performance warranty'])) {
        setIfDiff(sCards[7].querySelector('.card-desc'), eq.modPerfYears + ' years module performance warranty');
      }
    }

    /* Page 6: Technical Specification — #v_tsTable INVERTER Type & SOLAR MODULES Warranty */
    const pTech = $('pageTechSpec');
    if (pTech && pTech.dataset.docApplied !== '1') {
      const tbl = $('v_tsTable');
      if (tbl) {
        let group = '';
        [...tbl.rows].forEach((tr) => {
          if (tr.classList.contains('spec-group')) { group = (tr.textContent || '').trim().toUpperCase(); return; }
          const kEl = tr.querySelector('.spec-k'), vEl = tr.querySelector('.spec-v');
          if (!kEl || !vEl) return;
          const k = (kEl.textContent || '').trim();
          if (group === 'INVERTER' && k === 'Type') {
            setIfDiff(vEl, eq.invSpecType);
          } else if (group === 'SOLAR MODULES' && k === 'Performance Warranty' &&
                     isDefault(C.shared && C.shared.warrantyLine, ['25-Year Module Performance Warranty'])) {
            setIfDiff(vEl, eq.modPerfYears + '-Year Module Performance Warranty');
          } else if (group === 'ENGINEERING DESIGN BASIS' && k === 'Structure life') {
            const cur = (vEl.textContent || '').trim();
            if (cur === '10 years (galvanized steel mounting structure)' || cur === '10 years (structural-grade aluminium mounting structure)') {
              setIfDiff(vEl, eq.isAluminiumMount
                ? '10 years (structural-grade aluminium mounting structure)'
                : '10 years (galvanized steel mounting structure)');
            }
          }
        });
      }
    }

    /* Page 7: EPC Scope — Deliverables #1 (equipment) & #5 (DISCOM vs subsidy) */
    const pScope = $('pageScope');
    if (pScope && pScope.dataset.docApplied !== '1') {
      const delivs = $('v_scDeliverables') ? [...$('v_scDeliverables').querySelectorAll('.deliv-box .deliv-t')] : [];
      const cd = (C.pageScope && C.pageScope.deliverables) || [];
      if (delivs[0] && cd[0] && isDefault(cd[0].title, ['Supply of Solar Modules, Inverter, Module Mounting Structure & Balance of System (BOS)'])) {
        setIfDiff(delivs[0], eq.invScopeLine);
      }
      if (delivs[4] && cd[4] && isDefault(cd[4].title, ['Net Metering Arrangement & Subsidy Procedure'])) {
        setIfDiff(delivs[4], eq.nonSubsidyCommercial ? 'Net Metering Arrangement & DISCOM Liaisoning' : cd[4].title);
      }
    }

    /* Page 10: Investment — What The Price Includes (#v_inIncludes item 2) */
    const pInv = $('pageInvestment');
    if (pInv && pInv.dataset.docApplied !== '1') {
      const incs = $('v_inIncludes') ? [...$('v_inIncludes').querySelectorAll('.inc-item .inc-t')] : [];
      const cInc1 = C.pageSolution && C.pageSolution.included && C.pageSolution.included[1];
      if (incs[1] && cInc1 && isDefault(cInc1.title, ['String Inverter', 'Smart Inverter', 'Inverter'])) {
        setIfDiff(incs[1], eq.invTitle);
      }
    }

    /* Page 13: Warranty & Installation Journey — Warranties cards */
    const pWarr = $('pageWarranty');
    if (pWarr && pWarr.dataset.docApplied !== '1') {
      const wCards = $('v_wrWarranties') ? [...$('v_wrWarranties').querySelectorAll('.warr-card')] : [];
      const cw = (C.pageWarranty && C.pageWarranty.warranties) || [];
      if (wCards[0] && cw[0] && isDefault(cw[0].b1, ['25-Year Linear Performance Warranty'])) {
        const lis = wCards[0].querySelectorAll('li');
        setIfDiff(lis[0], eq.modPerfYears + '-Year Linear Performance Warranty');
        if (lis[1] && isDefault(cw[0].b2, ['10-Year Product Warranty'])) {
          setIfDiff(lis[1], eq.modProdYears + '-Year Product Warranty');
        }
      }
      if (wCards[1] && cw[1] && isDefault(cw[1].title, ['String Inverter', 'Hybrid/String Inverter', 'Inverter'])) {
        setIfDiff(wCards[1].querySelector('.warr-t'), eq.invTitle);
      }
      if (wCards[2] && cw[2] && isDefault(cw[2].b2, ['Hot-dip galvanized GI'])) {
        const lis = wCards[2].querySelectorAll('li');
        if (lis[1]) setIfDiff(lis[1], eq.isAluminiumMount ? 'Structural-grade aluminium' : cw[2].b2);
      }
    }
  }

  /* A caption may wrap between words but never inside one, so a hyphenated name
     like "Bi-Directional" stays whole. */
  const caption = (t) => String(t == null ? '' : t).trim().split(/\s+/).map((w) => '<span class="pv2-w">' + esc(w) + '</span>').join(' ');
  function flowDiagram(s, f) {
    const P = (root.CONTENT && root.CONTENT.pageTechSpec && root.CONTENT.pageTechSpec.diagramLabels) || {};
    const eq = equipmentContext(s, f);
    /* The numbers come from the form, not from the artwork. That was the bug in
       showing the owner's finished render: the picture said "13 x 545 Wp" and
       "7 kW" no matter what was being quoted. These read the same fields the rest
       of the proposal reads. */
    const count = (f && f.moduleCount) || '';
    const watt  = (f && f.moduleWattage) || '';
    const kW    = (f && f.inverterKw) || (s && s.inverterKw) || '';
    const panelSpec = (count && watt) ? count + ' \u00d7 ' + watt + ' Wp Modules'
      : (count ? count + ' Modules' : 'Solar Modules');
    const customInvLabel = P.inverter && P.inverter !== 'Inverter' ? P.inverter : '';
    const invSub = kW
      ? (kW + ' kW' + (eq.hasOptimizer ? ' \u00b7 Optimizers' : (eq.acCoupled ? ' \u00b7 AC BESS' : '')))
      : eq.invFlowSub;

    const nodes = [
      { img: 'flow-panel.webp', cls: 'is-panel', t: P.array || 'Rooftop Solar', d: panelSpec },
      { img: 'flow-db.webp', cls: 'is-box', t: P.dcdb || 'DCDB', d: 'DC Protection' },
      { img: 'flow-inverter.webp', cls: 'is-inv', t: customInvLabel || eq.invFlowTitle, d: invSub },
      { img: 'flow-db.webp', cls: 'is-box', t: P.acdb || 'ACDB', d: 'AC Protection' },
      { img: 'flow-house.webp', cls: 'is-house', t: P.home || 'Your Property', d: 'Load / Use' },
      { img: 'flow-meter.webp', cls: 'is-meter', t: P.meter || 'Bi-Directional Meter', d: 'Net Metering' },
      /* His tower drawing, crop and all - the line-icon stand-in lost the four
         insulator horns that make the pylon read as a pylon. */
      { img: 'flow-tower.webp', cls: 'is-grid', t: P.grid || 'Utility Grid', d: 'Import / Export' }
    ];
    /* Link i joins node i-1 to node i. Everything up to the inverter is DC and
       green; from the inverter outwards it is AC and navy. The meter and the grid
       trade power both ways, so that link is the block pair. */
    /* The links up to ACDB are DC and green, from the inverter onwards AC and navy.
       Both links that touch the bi-directional meter carry power both ways - the
       house trades with it as much as the grid does - so both get his block pair,
       and only the four one-way runs stay chevrons. */
    const links = [
      { tone: 'dc' },
      { tone: 'dc' },
      { tone: 'ac' },
      { tone: 'ac' },
      { tone: 'bi', dir: 'both' },
      { tone: 'bi', dir: 'both' }
    ];
    /* The DC group runs panel -> ACDB, the AC group ACDB -> grid. Their badges are
       outlined pills per his reference - green ring for DC, navy for AC. */
    const badge = (text, cls) => '<span class="pv2-grp is-' + cls + '">' + esc(text) + '</span>';
    nodes[1].pill = badge(P.dc || 'DC', 'dc');
    nodes[3].pill = badge(P.ac || 'AC', 'ac');
    return '<div class="pv2-flow">' +
      '<div class="pv2-flow-row">' + nodes.map((n, i) => {
        const link = i ? links[i - 1] || {} : null;
        return (link ? '<span class="pv2-arrow' + (link.dir === 'both' ? ' is-both' : '') + '">' +
          arrow(link.dir || 'right', link.tone) + '</span>' : '') +
        '<div class="pv2-node ' + n.cls + '">' + (n.pill || '') +
          '<div class="pv2-node-art">' +
            '<img src="' + IMG + 'proposal/' + n.img + '" alt="" decoding="sync">' +
          '</div>' +
          '<b>' + caption(n.t) + '</b>' + (n.d ? '<small>' + esc(n.d) + '</small>' : '') + '</div>';
      }).join('') + '</div>' +
    '</div>';
  }
  function solution(s, f) {
    const page = $('pageSolution'); if (!page) return;
    chrome(page); page.classList.add('pv2-solution');
    if (page.dataset.docApplied === '1') {
      /* Document Studio wording edits keep the approved sheet frame immutable.
         Re-fitting here would swap compact classes after a single keystroke. */
      return;
    }
    const body = page.querySelector(':scope > .pg-body'); if (!body) return;
    const intro = body.querySelector('.intro-col');
    const rule = intro && intro.querySelector('.rule-orange');
    if (intro && rule && intro.firstElementChild !== rule) intro.prepend(rule);
    accent($('v_soHeading'));
    /* The hero is the same plain rounded photograph with the orange base bar that
       pages 3, 4 and 8 use - the slanted frame with two orange strips made this the
       one page whose picture looked like it came from a different document. */
    const photo = page.querySelector(':scope > .photo-top');
    if (photo) photo.querySelectorAll('.pv2-strip').forEach((n) => n.remove());
    const specs = $('v_soSpecs');
    if (specs) [...specs.querySelectorAll('.spec-card')].forEach((card, i) => {
      card.classList.toggle('pv2-metric', i < 3); card.classList.toggle('pv2-feature', i >= 3);
      const title = card.querySelector('.spec-t');
      const old = card.querySelector(':scope > :not(.spec-t):not(.card-desc):not(.pv2-ic)');
      const want = cardIcon(i, title && title.textContent);
      let ic = card.querySelector(':scope > .pv2-ic');
      if (!ic || ic.dataset.icon !== want) {
        if (ic) ic.remove();
        ic = doc.createElement('span'); ic.className = 'pv2-ic'; ic.dataset.icon = want; ic.setAttribute('aria-hidden', 'true');
        ic.innerHTML = icon(want, 26, 'pv2-svg', i < 3 && i !== 2 ? 1.7 : 1.6);
        card.prepend(ic);
      }
      if (old) old.remove();
      /* The mounting card's default copy carries a second clause (the wind-load
         calculation sheet) that the Technical Specification already states. On the
         card it ran to four lines and broke the row's rhythm, so the card shows the
         first clause only. Display only: it triggers on that exact default text, so
         anything the author typed instead is left alone. */
      const desc = card.querySelector('.card-desc');
      if (desc && !desc.dataset.pv2Full && /;\s*the calculation sheet is shared before execution\.?$/i.test(desc.textContent || '')) {
        desc.dataset.pv2Full = desc.textContent;
        desc.setAttribute('data-pv2-authored', desc.dataset.pv2Full);
        desc.textContent = desc.textContent.replace(/,?\s*designed for the site wind load to /i, ' as per ').replace(/;\s*the calculation sheet is shared before execution\.?$/i, '').replace(/\s+-\s+as per/, ' as per');
      }
    });
    let ov = body.querySelector(':scope > .pv2-overview');
    if (!ov) {
      ov = doc.createElement('div'); ov.className = 'pv2-overview';
      const scopeAnchor = $('v_soScopeNote');
      body.insertBefore(ov, scopeAnchor && scopeAnchor.parentNode === body ? scopeAnchor : null);
    }
    const P = (root.CONTENT && root.CONTENT.pageTechSpec) || {};
    /* The artwork was cropped down to just the flow box, so the section heading is
       the page's own again. The box no longer prints a second note - the render
       carries that - which is what stopped the section reading as duplication. */
    /* The flow is drawn live now instead of being the owner's finished raster. The
       raster could not carry a quote - its labels and its "13 x 545 Wp" / "7 kW"
       were baked in, so they printed the same numbers for every customer, and
       nothing in it could be text-sharp at any zoom. Every label below is the same
       editable content the rest of the proposal uses, and every arrow and badge is
       SVG. His drawings still supply the seven equipment images. */
    const nextOv = label(P.diagramTitle || 'SYSTEM OVERVIEW', 'sec-label') + '<div class="pv2-ov-box">' + flowDiagram(s, f) + '</div>';
    if (ov.dataset.html !== nextOv || !ov.querySelector('.pv2-flow')) {
      ov.innerHTML = nextOv;
      ov.dataset.html = nextOv;
    }
    /* The artwork carries its own note, so the boilerplate scope note would print
       the same advice twice. It is only suppressed while it is boilerplate: when
       an additional system (battery, rainwater) is quoted, the renderer puts the
       real scope sentence in that same element, and that must still show. */
    const scopeNote = $('v_soScopeNote');
    if (scopeNote) {
      const basic = /^The exact equipment ratings are listed in Technical Specification\./;
      scopeNote.hidden = basic.test((scopeNote.textContent || '').trim());
    }
    let vals = body.querySelector(':scope > .pv2-values-wrap');
    if (!vals) {
      vals = doc.createElement('div'); vals.className = 'pv2-values-wrap';
      body.append(vals);
      /* Page 5 keeps its own four promises. The band's shape (mark + two-line
         label, ticks, accent underline) is shared with every other page, but the
         words must not be: the scope page already says "Defined scope / Careful
         installation / Clear handover / Agreed responsibilities", so repeating
         them here reads as the same component twice. These four are page-local -
         they say what THIS page established: the site-fit design, the specified
         equipment, the design basis, the planned handover. */
      vals.innerHTML = values([['siteroof', 'Site-fit', 'Design'], ['specsheet', 'Specified', 'Equipment'], ['helmet', 'Design', 'Safety'], ['handover', 'Planned', 'Handover']]);
    }
    fit(page, ['pv2-fit-1', 'pv2-fit-2', 'pv2-fit-3']);
  }

  /* --------------------------- PAGE 6 ------------------------------------- */
  /* Manufacturer marks, cut from the owner's brand sheet into
     assets/images/brands/<name>.webp. A make the sheet does not carry (or a
     custom make the user typed) still gets its name set in type, so the card
     never shows an empty badge. */
  const BRAND_LOGOS = {
    waaree: 'waaree', adani: 'adani', longi: 'longi', tata: 'tata', vikram: 'vikram',
    premier: 'premier', renew: 'renew', renewsys: 'renewsys', panasonic: 'anchor', anchor: 'anchor',
    growatt: 'growatt', fronius: 'fronius', deye: 'deye', huawei: 'huawei', fusionsolar: 'huawei',
    solis: 'solis', sungrow: 'sungrow', solaredge: 'solaredge',
    /* The structure card's own make. Drafted from the owner's mark, not a logo
       of a foreign brand, so it rides the same badge as the rest. */
    ars: 'ars-solartech'
  };
  const slug = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  /* The owner can supply the artwork for a make the brand sheet does not carry.
     Those pictures ride the page-image map (window.__qsPageImages), the same map
     the cover/closing/about overrides already use, so they survive save, load,
     share and the PDF with no extra plumbing. A saved proposal opened on another
     machine carries them because they are data URLs, not file paths. */
  const customArt = (key) => {
    const url = root.__qsPageImages?.[key];
    return typeof url === 'string' && /^data:image\//.test(url) ? url : '';
  };
  /* One photograph per card, taken from the owner's page 5/6 set. Modules,
     structure and safety keep a single shot each; the inverter card carries the
     studio shot of the make the quotation actually names where the set has one,
     because these renders print their own logo on the product. */
  const CARD_PHOTO = {
    module: IMG + 'equipment/cards/solar-module-card.webp',
    inverter: IMG + 'equipment/cards/solis-inverter.webp',
    mount: IMG + 'equipment/cards/mount-cabling-protection.webp',
    /* Card 04's tile is the same wide box as every other card's (230x118 at 9.4px),
       but the studio photograph behind this one is 4:3, so covering that box cut a
       third of it away - and the card must not shrink to suit a picture. The wide
       derivative keeps the whole scene on the left and the two details that matter
       (the logo, the pen and drawings) beside it, so the tile is filled edge to edge
       with nothing cropped. Source: design-is-standards.webp, same picture. */
    standards: IMG + 'equipment/cards/design-is-standards-wide.webp',
    design: IMG + 'equipment/cards/earthing-safety-3pit.webp'
  };
  const INVERTER_PHOTO = {
    huawei: IMG + 'equipment/cards/inverter-huawei.webp',
    solis: IMG + 'equipment/cards/solis-inverter.webp',
    sungrow: IMG + 'equipment/cards/inverter-sungrow.webp',
    growatt: IMG + 'equipment/cards/inverter-growatt.webp',
    fronius: IMG + 'equipment/cards/inverter-fronius.webp',
    deye: IMG + 'equipment/cards/inverter-deye.webp',
    solaredge: IMG + 'equipment/cards/inverter-solaredge.webp'
  };
  /* Where each photograph is cut when the tile takes the height of its rows. The
     inverter shots are lineups lying in the middle band of a tall studio frame, so
     they are anchored low-centre; the rest are centred. */
  const FOCUS = {
    'inverter-sungrow': '50% 62%', 'inverter-growatt': '50% 58%', 'inverter-fronius': '50% 62%',
    'inverter-deye': '50% 60%', 'solis-inverter': '50% 60%', 'inverter-huawei': '50% 55%',
    'inverter-solaredge': '50% 60%',
    'solar-module-card': '40% 50%', 'mount-cabling-protection': '50% 50%', 'design-is-standards': '50% 50%'
  };
  function focusFor(url) {
    /* A supplied photo was already cropped by the owner in the upload panel, so
       the card must show it whole instead of cutting it a second time. */
    if (/^data:image\//.test(url || '')) return '50% 50%';
    const m = /([^/]+)\.webp$/.exec(url || '');
    return (m && FOCUS[m[1]]) || '50% 50%';
  }
  /* A supplied photo is a crop the owner chose, so the tile must not crop it
     again - object-fit:cover would shave the edges they deliberately kept. */
  const isSupplied = (url) => /^data:image\//.test(url || '');
  function photoFor(kind, brand) {
    // A multi-make quotation keeps one honest product photograph: the first
    // named make. The compact badge above it carries every selected make.
    const first = brandParts(brand)[0];
    const known = first ? INVERTER_PHOTO[first.key] : '';
    /* The owner's own shot is the only picture that shows a make the set does not
       carry, so it wins there. A make the set does carry keeps its studio shot:
       picking Sungrow still shows the Sungrow render. */
    if (kind === 'inverter' && !known) {
      const supplied = customArt('customInverterPhoto');
      if (supplied) return supplied;
    }
    if (kind === 'inverter' && known) return known;
    if (kind === 'design') return CARD_PHOTO.standards;
    return CARD_PHOTO[kind] || IMG + 'equipment/cards/earthing-safety-3pit.webp';
  }
  function rowIcon(k) {
    const t = String(k || '').toLowerCase();
    const map = [[/^make|brand/, 'factory'], [/technolog|^model/, 'layers'], [/^type/, 'wave'], [/rated|output|power$/, 'bolt'],
      [/efficien|dc input/, 'gauge'], [/mppt|ratio/, 'link'],
      /* Before `protection`: "Cabling & Protection" is a cable row that happens to
         end in the word, and it was drawing a shield. */
      [/cabling/, 'cable'], [/protection$/, 'shield'], [/warrant/, 'shield'], [/monitor/, 'wifi'],
      [/quantity/, 'grid'], [/array size/, 'grid'], [/area/, 'expand'], [/^structure$/, 'structure'],
      [/walkway/, 'walkway'],
      [/earthing/, 'earth'], [/lightning/, 'lightning'], [/standard/, 'doc'], [/life/, 'compass'], [/wind/, 'wind'],
      [/proposal|design/, 'pencil'], [/location/, 'pin'], [/resource|solar|ghi/, 'sun']];
    for (const [re, ic] of map) if (re.test(t)) return ic;
    return 'check';
  }
  function readGroups(table) {
    const groups = []; let cur = null;
    [...table.rows].forEach((r) => {
      if (r.classList.contains('spec-group')) { cur = { name: (r.textContent || '').trim(), rows: [] }; groups.push(cur); return; }
      const k = r.querySelector('.spec-k'), v = r.querySelector('.spec-v');
      const authored = v && v.hasAttribute('data-pv2-authored') ? v.getAttribute('data-pv2-authored') : null;
      if (cur && k && v) cur.rows.push([k.textContent.trim(), v.textContent.trim(), authored]);
    });
    return groups;
  }
  const kindOf = (name) => /MODULE/i.test(name) ? 'module' : /INVERTER/i.test(name) ? 'inverter' : /MOUNT|CABL/i.test(name) ? 'mount'
    : /DESIGN|ENGINEER/i.test(name) ? 'design' : /^SITE DATA/i.test(name) ? 'sitedata' : /^SITE/i.test(name) ? 'site' : 'other';
  function brandParts(brand) {
    const cleaned = String(brand || '')
      .replace(/\bor\s+(?:an\s+)?equivalent\b/gi, '')
      .replace(/\bequivalent\b/gi, '')
      .replace(/\s+/g, ' ').trim();
    const raw = cleaned.split(/\s*(?:\/|,|;|\+|·|•|\bor\b)\s*/i).map(v => v.trim()).filter(Boolean);
    const parts = [];
    const seenLogo = new Set();
    for (const name of raw.length ? raw : [cleaned]) {
      const words = slug(name).split('-').filter(Boolean);
      const hits = Object.keys(BRAND_LOGOS).filter(alias => words.includes(alias));
      let key = hits[0] || '';
      if (key === 'solartech' || key === 'solar') key = 'ars';
      const logo = key ? BRAND_LOGOS[key] : '';
      // "Anchor by Panasonic" is one product mark, not two copies of it.
      if (logo && seenLogo.has(logo)) continue;
      if (logo) seenLogo.add(logo);
      parts.push({ name, key, logo });
    }
    return parts.filter(p => p.name);
  }
  function brandMark(kind, brand) {
    /* Card 04 is the card of codes: it has no manufacturer, so it carries no
       badge. The IS / IEC badge that used to sit here was read as noise - the
       card title and its own rows already say what it is. */
    if (kind === 'design') return '';
    if (!brand) return '';
    const parts = brandParts(brand);
    const supplied = kind === 'module' ? customArt('customModuleLogo') : kind === 'inverter' ? customArt('customInverterLogo') : '';
    let suppliedUsed = false;
    const marks = parts.map(part => {
      if (part.logo) return '<img src="' + IMG + 'brands/' + part.logo + '.webp" alt="' + esc(part.name) + '" decoding="sync">';
      if (supplied && !suppliedUsed) {
        suppliedUsed = true;
        return '<img class="is-supplied" src="' + esc(supplied) + '" alt="' + esc(part.name) + '" decoding="sync">';
      }
      return '<b class="pv2-brand-name">' + esc(part.name) + '</b>';
    }).filter(Boolean);
    if (!marks.length) return '';
    const multi = marks.length > 1;
    return '<div class="pv2-brand is-logo' + (multi ? ' is-multi' : '') + (suppliedUsed ? ' is-custom' : '') + '" style="--pv2-brand-count:' + marks.length + '">' + marks.join('') + '</div>';
  }
  /* One card, one definition. Page 6 renders these into the sheet; the Power
     Proposal asks for the same markup so its technical page and the full
     proposal's technical page cannot drift apart - they are the same cards, built
     from the same rows, with the same artwork lookup (including a custom make's
     uploaded logo and photo). `i` is the card's position, used for its number. */
  function cardMarkup(c, i) {
    const val = (re) => (c.rows.find(([k]) => re.test(k)) || [])[1] || '';
    let brand = '';
    if (c.kind === 'module' || c.kind === 'inverter') brand = val(/^(make|brand)$/i);
    else if (c.kind === 'mount') brand = 'ARS';
    brand = brand.replace(/\s+/g, ' ').trim();
    const photo = photoFor(c.kind, brand);
    const title = c.name.charAt(0) + c.name.slice(1).toLowerCase();
    return '<article class="pv2-card is-' + c.kind + '">' +
      /* Number OR icon, not both - two devices side by side read as decoration.
         The number is quiet set type, so it orders the cards without shouting. */
      '<header class="pv2-card-head"><span class="pv2-num">' + String(i + 1).padStart(2, '0') + '</span>' +
      '<h3>' + esc(c.name.toUpperCase() === c.name ? c.name : title) + '</h3>' + brandMark(c.kind, brand) + '</header>' +
      '<div class="pv2-card-body"><div class="pv2-rows">' + c.rows.map(([k, v, authored]) =>
        '<div class="pv2-row"><div class="pv2-k">' + icon(rowIcon(k), 14, 'pv2-svg', 1.6) + '<span>' + esc(k) + '</span></div><div class="pv2-v"' + (authored != null ? ' data-pv2-authored="' + esc(authored) + '"' : '') + '>' + esc(v) + '</div></div>').join('') +
      '</div><figure class="pv2-photo' + (isSupplied(photo) ? ' is-custom' : '') + '"><img src="' + esc(photo) + '" style="object-position:' + focusFor(photo) + '" alt="' + esc((brand || c.name) + ' equipment') + '" decoding="sync"></figure></div></article>';
  }
  /* The specification table is the single source of truth for both pages, so the
     grouping lives here too rather than being re-implemented by the report. */
  function cardsFromTable(table) {
    const cards = []; const byKind = {};
    readGroups(table).forEach((g) => {
      const kind = kindOf(g.name);
      if (kind === 'site' || kind === 'sitedata') { (byKind['_' + kind] = byKind['_' + kind] || []).push(...g.rows); return; }
      const card = { kind, name: g.name, rows: g.rows.slice() };
      byKind[kind] = card; cards.push(card);
    });
    /* Site rows read best beside the structure they size; measured site data
       belongs with the design basis it feeds. Nothing is dropped. */
    if (byKind._site) (byKind.mount || cards[cards.length - 1] || {}).rows?.push(...byKind._site);
    if (byKind._sitedata) (byKind.design || cards[cards.length - 1] || {}).rows?.push(...byKind._sitedata);
    return cards;
  }
  const LEGACY_SPEC_CLASSES = ['is-tight-spec', 'is-tighter-spec', 'is-lead-trim', 'is-diagram-spec',
    'is-diagram-tighter', 'is-diagram-tiny', 'is-diagram-min', 'is-table-min'];

  function techSpec() {
    const page = $('pageTechSpec'); if (!page) return;
    chrome(page); page.classList.add('pv2-tech');
    if (page.dataset.docApplied === '1') {
      /* Preserve the exact Technical Specification classes selected before the
         edit. Ordinary text changes must not resize cards or reflow the page. */
      return;
    }
    /* The legacy fit ladder measured the old table layout; this page fits itself. */
    LEGACY_SPEC_CLASSES.forEach((c) => page.classList.remove(c));
    const body = page.querySelector(':scope > .pg-body'); const table = $('v_tsTable');
    if (!body || !table) return;
    /* The section opener used to shout "DETAILED SPECIFICATION" in a dark slab.
       Page 6 is the friendly half of the pair: one quiet line that says what the
       four cards are for, with two of its phrases picked out in orange. Kept as
       plain quotes so the sentence stays copy, not markup. */
    const groupsLabel = $('v_tsGroupsLabel');
    if (groupsLabel) {
      groupsLabel.classList.add('pv2-eyebrow');
      const customGroupsLabel = (root.CONTENT && root.CONTENT.pageTechSpec && String(root.CONTENT.pageTechSpec.groupsLabel || '').trim()) || '';
      const isDefaultGroupsLabel = !customGroupsLabel || customGroupsLabel.toUpperCase() === 'DETAILED SPECIFICATION';
      if (!userWorded(groupsLabel) && isDefaultGroupsLabel) {
        if (groupsLabel.dataset.pv2Copy !== 'spec-intro' || !groupsLabel.querySelector('em')) {
          groupsLabel.dataset.pv2Copy = 'spec-intro';
          groupsLabel.innerHTML = '<span>Every component below is chosen for '
            + '<em>compatibility</em>, <em>certified performance</em> and long-term reliability.</span>';
        }
      } else {
        delete groupsLabel.dataset.pv2Copy;
      }
    }
    const cards = cardsFromTable(table);
    const html = cards.map(cardMarkup).join('');
    let wrap = body.querySelector(':scope > .pv2-spec');
    if (!wrap) { wrap = doc.createElement('div'); wrap.className = 'pv2-spec'; table.after(wrap); }
    if (wrap.dataset.html !== html) { wrap.innerHTML = html; wrap.dataset.html = html; }
    fit(page, ['pv2-fit-1', 'pv2-fit-2', 'pv2-fit-3', 'pv2-fit-4', 'pv2-fit-5']);
  }

  /* Measured, never assumed: tighten step by step until the last block sits
     clear of the footer. jsdom has no layout, so this is inert there. */
  function fit(page, steps) {
    steps.forEach((c) => page.classList.remove(c));
    const foot = page.querySelector(':scope > .pg-foot, :scope > footer'); const body = page.querySelector(':scope > .pg-body');
    const rect = page && page.getBoundingClientRect ? page.getBoundingClientRect() : null;
    if (!foot || !body || !page.offsetHeight || !rect || !rect.height) {
      if (page) page.dataset.pv2FitPending = '1';
      return;
    }
    delete page.dataset.pv2FitPending;
    const scale = rect.height / page.offsetHeight;
    const pad = page.classList.contains('pv2-solution') ? -3.5 : -5;
    const vals = page.classList.contains('pv2-solution') ? body.querySelector(':scope > .pv2-values-wrap') : null;
    /* .pv2-values-wrap uses margin-top:auto so it sits 8px above the footer;
       measuring with auto pins low at ~1081px (0.5px headroom) and makes
       every tighten step look ineffective, slamming through pv2-fit-1..3.
       Measure with its 16px minimum floor gap, then restore auto margin. */
    if (vals) vals.style.marginTop = '16px';
    try {
      const ok = () => {
        /* Measure relative to page top in unscaled sheet pixels so scrolling
           above the viewport (negative client rects) never leaves low=0 above
           a negative limit and falsely cascades through all pv2-fit-* steps. */
        const top = page.getBoundingClientRect().top;
        const limit = (foot.getBoundingClientRect().top - top) / scale + pad;
        let low = -Infinity;
        for (const kid of body.children) {
          const r = kid.getBoundingClientRect();
          if (r.height && (!kid.getClientRects || kid.getClientRects().length)) {
            const bottom = (r.bottom - top) / scale;
            if (bottom > low) low = bottom;
          }
        }
        return low === -Infinity || low <= limit;
      };
      for (let i = 0; i < steps.length && !ok(); i++) page.classList.add(steps[i]);
    } finally {
      if (vals) vals.style.marginTop = '';
    }
  }
  function fitPage(page) {
    if (!page || !page.classList) return;
    if (page.classList.contains('pv2-solution')) fit(page, ['pv2-fit-1', 'pv2-fit-2', 'pv2-fit-3']);
    else if (page.classList.contains('pv2-tech')) fit(page, ['pv2-fit-1', 'pv2-fit-2', 'pv2-fit-3', 'pv2-fit-4', 'pv2-fit-5']);
  }

  function refreshOverflow() {
    if (!Array.isArray(root.__qsPageOverflow)) return;
    const managed = ['pageSolution', 'pageTechSpec'];
    const next = root.__qsPageOverflow.filter((id) => !managed.includes(id));
    managed.forEach((id) => {
      const el = $(id);
      if (!el) return;
      const wrap = el.closest('.page-wrap');
      const shown = wrap ? root.getComputedStyle(wrap).display !== 'none' : true;
      const box = el.clientHeight || 1123;
      if (shown && el.scrollHeight > box + 2) next.push(id);
    });
    root.__qsPageOverflow = next;
  }

  let busy = false;
  function sync() {
    const s = root.Render.lastState; if (!s || busy) return;
    busy = true;
    try {
      let f = null; try { f = root.Finance && root.Finance.compute ? root.Finance.compute(s) : null; } catch (e) { f = null; }
      syncDynamicCopy(s, f);
      solution(s, f); techSpec(); refreshOverflow(); watch();
      if (root.ProposalValueFooters && typeof root.ProposalValueFooters.sync === 'function') {
        root.ProposalValueFooters.sync();
      }
    } finally { busy = false; }
  }
  const previous = root.Render.renderAll;
  root.Render.renderAll = function (...args) { const out = previous.apply(this, args); sync(); return out; };
  const previousFit = root.Render.fitPages;
  if (typeof previousFit === 'function') {
    root.Render.fitPages = function (...args) {
      const out = previousFit.apply(this, args);
      const tech = $('pageTechSpec');
      if (tech && tech.classList.contains('pv2-tech')) {
        LEGACY_SPEC_CLASSES.forEach((c) => tech.classList.remove(c));
        if (root.Render.lastState) fitPage(tech);
      }
      const sol = $('pageSolution');
      if (sol && sol.classList.contains('pv2-solution') && root.Render.lastState) fitPage(sol);
      refreshOverflow();
      return Array.isArray(root.__qsPageOverflow) ? [...root.__qsPageOverflow] : out;
    };
  }
  let frame = 0;
  const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(sync); };
  let fitFrame = 0;
  const scheduleFit = () => {
    cancelAnimationFrame(fitFrame);
    fitFrame = requestAnimationFrame(() => {
      if (!root.Render.lastState) return;
      fitPage($('pageSolution')); fitPage($('pageTechSpec')); refreshOverflow();
    });
  };
  root.addEventListener('resize', schedule);
  doc.fonts && doc.fonts.ready.then(schedule);
  doc.addEventListener('DOMContentLoaded', schedule);
  doc.addEventListener('load', (e) => {
    if (e.target && e.target.matches && e.target.matches('#pageSolution img,#pageTechSpec img,#sharePages img')) scheduleFit();
  }, true);
  /* Document Studio edits land on the hidden table; mirror them onto the cards. */
  const watch = () => {
    const t = $('v_tsTable'); if (!t || t.dataset.pv2Watch) return;
    t.dataset.pv2Watch = '1';
    new MutationObserver(schedule).observe(t, { childList: true, subtree: true, characterData: true });
  };
  doc.addEventListener('DOMContentLoaded', watch); watch();
  /* flowDiagram is exported so the Power Proposal can draw the same live flow.
     It used to lift #v_tsDiagram's innerHTML, which is the RETIRED svg - page 6
     hides it with display:none, and on documents saved after the redesign it is not
     there at all, so the report printed an empty framed box under a caption that
     said "Conceptual grid-tied flow". */
  root.ProposalV2 = { sync, fitPage, flowDiagram, cardsFromTable, cardMarkup, equipmentContext };
  if (root.Render.lastState) schedule();
})(window);
