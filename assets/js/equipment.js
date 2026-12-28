/* ==========================================================================
   Quotation Studio - Equipment Catalog
   --------------------------------------------------------------------------
   Built-in master data (modules / inverters / cables) ships in
   catalogue-data.js, generated from the company Excel workbook's
   MODULE_DB / INVERTER_DB / CABLE_DB tables as an offline fallback. A
   complete synced Excel snapshot replaces it. Legacy browser rows remain
   archived in their original key, without overriding the catalogue.

   Make dropdowns: the real makes first, combined "X / Y or Equivalent"
   entries next (their calculation basis is the first named make), then
   Custom… last. The model dropdown cascades from the make. For an
   equivalent or a custom make the model box becomes a free-type field:
   typing a wattage (or kW) loads the nearest catalogue model's own
   values - exact make-level entries without models still autofill.
   ========================================================================== */
'use strict';

(function (root) {
  const KEY = 'qstudio.equipment';
  const CLOUD_KEY = 'qsCloudCatalogue';
  const LEGACY_SEED_IDS = new Set(['m1', 'm2', 'm3', 'i1', 'i2', 'i3', 'i4', 's1', 's2', 'c1', 'c2']);
  const $ = (id) => document.getElementById(id);

  const FIELDS = ['moduleMake', 'moduleModel', 'moduleTech', 'inverterMake', 'inverterModel', 'mountMake', 'cableMake', 'roofType'];
  const KIND_OF = { moduleMake: 'modules', inverterMake: 'inverters', mountMake: 'structures', cableMake: 'cables' };
  const MODEL_OF = {
    moduleModel: { makeId: 'moduleMake', kind: 'modules', unit: 'Wp', valueKey: 'wp' },
    inverterModel: { makeId: 'inverterMake', kind: 'inverters', unit: 'kW', valueKey: 'kw' }
  };
  const MAKE_ORDER = {
    modules: ['Waaree', 'Adani', 'Anchor by Panasonic', 'Premier Energies', 'Vikram Solar'],
    inverters: ['Sungrow', 'Growatt', 'Fronius', 'Huawei'],
    cables: ['Polycab', 'Havells']
  };
  const EQUIVALENTS = {
    modules: [
      { label: 'Waaree / Panasonic or Equivalent', basis: 'Waaree' },
      { label: 'Waaree / Adani or Equivalent', basis: 'Waaree' },
      { label: 'Waaree / Adani / Panasonic or Equivalent', basis: 'Waaree' },
      { label: 'Waaree / Vikram Solar or Equivalent', basis: 'Waaree' },
      { label: 'Adani / Premier Energies or Equivalent', basis: 'Adani' }
    ],
    inverters: [
      { label: 'Sungrow / Growatt or Equivalent', basis: 'Sungrow' },
      { label: 'Fronius / Sungrow or Equivalent', basis: 'Fronius' },
      { label: 'Sungrow / Growatt / Fronius or Equivalent', basis: 'Sungrow' }
    ],
    cables: [
      { label: 'Polycab / Havells or Equivalent', basis: 'Polycab' }
    ]
  };
  /* Makes quoted by proposals saved before the Excel catalogue shipped. */
  const MAKE_ALIASES = {
    'Panasonic / Waaree / Adani or Equivalent': 'Waaree / Adani / Panasonic or Equivalent',
    'Premier Energies or Equivalent': 'Premier Energies',
    'Vikram Solar or Equivalent': 'Vikram Solar',
    'Sungrow / Fronius or Equivalent': 'Fronius / Sungrow or Equivalent',
    'Growatt or Equivalent': 'Growatt',
    'Polycab / KEI or Equivalent': 'Polycab',
    'Havells or Equivalent': 'Havells'
  };

  /* ------------------------------------------------------------------ */
  /* Catalog data                                                        */
  /* ------------------------------------------------------------------ */
  function legacySeed() {
    return {
      modules: [
        { id: 'm1', make: 'Panasonic / Waaree / Adani or Equivalent', model: '', wp: 545, tech: 'Mono PERC Half-Cut', lengthMm: 2278, widthMm: 1134, efficiency: '', voc: '', isc: '', vmp: '', imp: '' },
        { id: 'm2', make: 'Premier Energies or Equivalent', model: '', wp: 545, tech: 'Mono PERC Half-Cut', lengthMm: 2278, widthMm: 1134, efficiency: '', voc: '', isc: '', vmp: '', imp: '' },
        { id: 'm3', make: 'Vikram Solar or Equivalent', model: '', wp: 545, tech: 'Mono PERC Half-Cut', lengthMm: 2278, widthMm: 1134, efficiency: '', voc: '', isc: '', vmp: '', imp: '' }
      ],
      inverters: [
        { id: 'i4', make: 'Sungrow / Fronius or Equivalent', model: '', kw: '', mppt: '', efficiency: '' },
        { id: 'i1', make: 'Deye or Equivalent', model: '', kw: '', mppt: '', efficiency: '' },
        { id: 'i2', make: 'Growatt or Equivalent', model: '', kw: '', mppt: '', efficiency: '' },
        { id: 'i3', make: 'Luminous or Equivalent', model: '', kw: '', mppt: '', efficiency: '' }
      ],
      structures: [
        { id: 's1', label: 'Hot-Dip GI / Aluminum-ARS Solartech make' },
        { id: 's2', label: 'Hot-Dip GI - In-house KTM manufactured' }
      ],
      cables: [
        { id: 'c1', label: 'Polycab / KEI or Equivalent' },
        { id: 'c2', label: 'Havells or Equivalent' }
      ]
    };
  }

  function builtin() {
    const d = root.CATALOGUE_DATA;
    if (!d || !Array.isArray(d.modules) || !d.modules.length) return legacySeed();
    return {
      modules: d.modules,
      inverters: Array.isArray(d.inverters) ? d.inverters : [],
      structures: legacySeed().structures,
      cables: Array.isArray(d.cables) ? d.cables : [],
      optimizers: Array.isArray(d.optimizers) ? d.optimizers : [],
      version: d.version || ''
    };
  }

  function loadUser() {
    const empty = { modules: [], inverters: [], structures: [], cables: [] };
    try {
      const raw = root.localStorage.getItem(KEY);
      if (!raw) return empty;
      const old = JSON.parse(raw);
      if (!old || typeof old !== 'object') return empty;
      if (old._v === 2) {
        return {
          modules: Array.isArray(old.modules) ? old.modules : [],
          inverters: Array.isArray(old.inverters) ? old.inverters : [],
          structures: Array.isArray(old.structures) ? old.structures : [],
          cables: Array.isArray(old.cables) ? old.cables : []
        };
      }
      const keep = (arr) => (Array.isArray(arr) ? arr.filter((r) => r && !LEGACY_SEED_IDS.has(r.id)) : []);
      return { modules: keep(old.modules), inverters: keep(old.inverters), structures: keep(old.structures), cables: keep(old.cables) };
    } catch (e) { return empty; }
  }

  let userCache = null, cloudCache = null, merged = null, cacheSaved = true;
  function userRows() { if (!userCache) userCache = loadUser(); return userCache; }

  /* Cloud-synced catalogue rows (from the Sync Catalogue button). They live in
     their own storage key so the per-proposal user rows never absorb them. */
  function loadCloud() {
    const empty = { syncedAt: '', source: '', sha: '', counts: {}, modules: [], inverters: [], structures: [], cables: [], optimizers: [] };
    try {
      const raw = root.localStorage.getItem(CLOUD_KEY);
      if (!raw) return empty;
      const d = JSON.parse(raw);
      if (!d || typeof d !== 'object' || !Array.isArray(d.modules)) return empty;
      return {
        syncedAt: String(d.syncedAt || ''),
        source: String(d.source || ''),
        sha: String(d.sha || ''),
        counts: d.counts && typeof d.counts === 'object' ? d.counts : {},
        modules: (d.modules || []).filter((r) => r && r.model),
        inverters: (d.inverters || []).filter((r) => r && r.model),
        structures: [],
        cables: (d.cables || []).filter((r) => r && r.make),
        optimizers: (d.optimizers || []).filter((r) => r && r.model)
      };
    } catch (e) { return empty; }
  }
  function cloudRows() { if (!cloudCache) cloudCache = loadCloud(); return cloudCache; }

  function importCloud(data) {
    if (!data || !['modules','inverters','cables'].every(kind => Array.isArray(data[kind]) && data[kind].length && data[kind].every(row => row && typeof row === 'object' && (kind === 'cables' ? row.make : row.make && row.model)))) {
      throw new Error('The Excel catalogue is incomplete. The previous catalogue has been kept.');
    }
    const clean = (arr) => (Array.isArray(arr) ? arr.filter((r) => r && typeof r === 'object') : []);
    cloudCache = {
      syncedAt: String((data && data.syncedAt) || new Date().toISOString()),
      source: String((data && data.source) || ''),
      sha: String((data && data.sha) || ''),
      counts: (data && data.counts) && typeof data.counts === 'object' ? data.counts : {},
      modules: clean(data && data.modules),
      inverters: clean(data && data.inverters),
      structures: [],
      cables: clean(data && data.cables),
      /* Optimizers arrived after the first syncs; an older snapshot simply
         carries none and keeps working. */
      optimizers: clean(data && data.optimizers)
    };
    cacheSaved = true;
    try { root.localStorage.setItem(CLOUD_KEY, JSON.stringify(cloudCache)); } catch (e) { cacheSaved = false; }
    merged = null;
    refreshSelects();
    return cloudInfo();
  }
  function cloudInfo() {
    const c = cloudRows();
    return { persisted: cacheSaved, syncedAt: c.syncedAt, source: c.source, sha: c.sha, counts: c.counts, modules: c.modules.length, inverters: c.inverters.length, cables: c.cables.length, optimizers: c.optimizers.length };
  }

  /* Excel is the single catalogue source, including its rating-bin rows.
     Legacy browser rows stay archived; saved proposal fields are untouched. */
  function cat() {
    if (!merged) {
      const b = builtin(), c = cloudRows();
      const synced = c.syncedAt && c.modules.length && c.inverters.length && c.cables.length;
      merged = {
        modules: (synced ? c.modules : b.modules).slice(),
        inverters: (synced ? c.inverters : b.inverters).slice(),
        structures: b.structures.slice(), // Not imported: no structure table in this sync.
        cables: (synced ? c.cables : b.cables).slice(),
        /* The optimizer database ships with the bundled catalogue too, so a
           fresh install can pair optimizers before the first Excel sync. */
        optimizers: (synced ? c.optimizers : (b.optimizers || [])).slice()
      };
    }
    return merged;
  }

  // Compatibility persistence for archived user rows only; no UI calls this.
  function persistUser() {
    merged = null;
    try {
      const u = userRows();
      root.localStorage.setItem(KEY, JSON.stringify({ ...u, _v: 2 }));
      return true;
    } catch (e) { return false; }
  }

  // Compatibility only: preserve archived local rows; never rebuild them from Excel.
  function save() { return persistUser(); }

  /* ------------------------------------------------------------------ */
  /* Select wiring                                                       */
  /* ------------------------------------------------------------------ */
  function isCustom(sel) { return !!sel.selectedOptions[0]?.hasAttribute('data-custom'); }
  function syncCustom(sel) {
    const input = $(sel.id + 'Custom'), wrap = $(sel.id + 'CustomWrap');
    const active = isCustom(sel);
    if (wrap) wrap.hidden = !active;
    if (input) input.disabled = !active;
    /* The artwork zones live inside the wrapper, so they only exist while the
       make is custom - and they must be wired the first time they become visible,
       because a hidden element is still in the document at boot. */
    if (active && root.CustomArt) root.CustomArt.wire();
  }
  function numOf(v) { const n = parseFloat(v); return isNaN(n) ? null : n; }
  function firstNum(v) { const m = String(v).match(/-?\d+(\.\d+)?/); return m ? m[0] : null; }
  function strictMinNum(v) {
    const m = String(v == null ? '' : v).match(/\d+(?:\.\d+)?/g);
    if (!m) return null;
    const nums = m.map(Number).filter((x) => Number.isFinite(x) && x > 0);
    return nums.length ? Math.min.apply(null, nums) : null;
  }
  function cleanKw(n) { return Math.round(n * 1000) / 1000; }
  function parseRatingInput(kind, text) {
    const t = String(text == null ? '' : text).trim();
    if (!t) return null;
    if (kind === 'modules') {
      const m = /^(\d+(?:\.\d+)?)\s*(?:w\s*p?)?$/i.exec(t);
      if (!m) return null;
      const n = parseFloat(m[1]);
      return Number.isFinite(n) && n > 0 ? n : null;
    }
    /* Plain "<number> kW" (or a bare number, read as kW). */
    const direct = /^(\d+(?:\.\d+)?)\s*(?:k\s*w)?$/i.exec(t);
    if (direct) { const n = parseFloat(direct[1]); return Number.isFinite(n) && n > 0 ? n : null; }
    /* Inverter model codes that carry the rating: SUN-5K, 10KTL, 5000W,
       SG5.0RS, Waaree 5kW, Sungrow SG10RT, SUN-5K-SG04LP3 … */
    const pick = (src, scale) => {
      const mm = /(\d+(?:\.\d+)?)/.exec(src);
      const v = mm ? parseFloat(mm[1]) : NaN;
      return Number.isFinite(v) && v > 0 ? v * scale : null;
    };
    let m = /(\d+(?:\.\d+)?)\s*k\s*w/i.exec(t); if (m) return pick(m[1], 1);
    m = /(\d+(?:\.\d+)?)\s*k/i.exec(t); if (m) return pick(m[1], 1);
    m = /(\d+(?:\.\d+)?)\s*w/i.exec(t); if (m) return pick(m[1], 0.001); // watts -> kW
    m = /(\d+(?:\.\d+)?)(?=[a-z]{2,})/i.exec(t); if (m) { const v = pick(m[1], 1); if (v > 0 && v <= 1000) return v; }
    return null;
  }

  function makeLabels(kind) {
    const seen = [];
    cat()[kind].forEach((e) => {
      const m = String((e && e.make) || (e && e.label) || '').trim();
      if (m && !seen.includes(m)) seen.push(m);
    });
    const preferred = (MAKE_ORDER[kind] || []).filter((m) => seen.includes(m));
    const rest = seen.filter((m) => !preferred.includes(m)).sort();
    return preferred.concat(rest, (EQUIVALENTS[kind] || []).map((e) => e.label));
  }

  function techLabels() {
    const seen = [];
    cat().modules.forEach((m) => {
      const t = m && m.cellType ? String(m.cellType) : '';
      if (t && !seen.includes(t)) seen.push(t);
    });
    return seen;
  }

  function fillSelect(sel, value, keepCustom, clearDraft) {
    const id = sel.id;
    const input = $(id + 'Custom');
    if (MAKE_ALIASES[value]) value = MAKE_ALIASES[value];
    value = value == null ? '' : String(value);
    if (clearDraft) input.value = '';
    const manual = new Option('Custom…', input.value);
    manual.setAttribute('data-custom', '');
    let labels;
    if (id === 'moduleTech') labels = techLabels();
    else if (KIND_OF[id]) labels = makeLabels(KIND_OF[id]);
    else labels = [...sel.options].filter((o) => !o.hasAttribute('data-custom')).map((o) => o.value);
    sel.replaceChildren(...labels.map((label) => new Option(label, label)), manual);
    if (!keepCustom && labels.includes(value)) sel.value = value;
    else { input.value = value; manual.value = value; manual.selected = true; }
    syncCustom(sel);
  }

  function basisInfo(modelId) {
    const cfg = MODEL_OF[modelId];
    const makeSel = $(cfg.makeId);
    const makeValue = makeSel ? makeSel.value : '';
    const eq = (EQUIVALENTS[cfg.kind] || []).find((e) => e.label === makeValue);
    if (eq) return { basis: eq.basis, freeType: true };
    if (makeSel && isCustom(makeSel)) return { basis: null, freeType: true };
    return { basis: makeValue, freeType: false };
  }

  function modelRows(cfg, basis) {
    if (!basis) return [];
    return cat()[cfg.kind].filter((r) => r && r.model && String(r.make || r.label || '') === basis);
  }

  function currentTarget(cfg) {
    if (cfg.kind === 'modules') {
      const w = numOf($('moduleWattage') ? $('moduleWattage').value : '');
      return w !== null ? w : 545;
    }
    const k = numOf($('inverterKw') ? $('inverterKw').value : '');
    if (k !== null) return k;
    const cap = numOf($('capacity') ? $('capacity').value : '');
    return cap !== null ? cap : 7;
  }

  /* Nearest by rating; on a tie the larger model wins so the pick covers
     the project's load. When opts.phase is requested (e.g. mixed-bank kW
     shorthand), matching phase and standard String models take priority. */
  function closestRow(rows, target, key, opts) {
    const o = opts && typeof opts === 'object' ? opts : null;
    const wantPhase = o && o.phase > 0 ? o.phase : 0;
    let best = null, bestScore = Infinity;
    rows.forEach((r) => {
      const v = numOf(r[key]);
      if (v === null) return;
      let score = Math.abs(v - target) * 2 + (v < target ? 1 : 0);
      if (wantPhase) {
        const phaseBad = numOf(r.phase) === wantPhase ? 0 : 1;
        const stdPenalty = (r.invType === 'String' ? 0 : 0.05) + (r.hybrid === 'No' ? 0 : 0.03) +
          (/\bMV\b/i.test(String(r.model)) ? 0.02 : 0);
        score += phaseBad * 100 + stdPenalty;
      }
      if (score < bestScore) { bestScore = score; best = r; }
    });
    return best;
  }

  function syncModelSelect(modelId, opts) {
    opts = opts || {};
    const cfg = MODEL_OF[modelId];
    const sel = $(modelId), input = $(modelId + 'Custom');
    if (!sel || !input) return;
    const info = basisInfo(modelId);
    const rows = modelRows(cfg, info.basis);
    const wanted = opts.value === undefined || opts.value === null ? '' : String(opts.value);
    const manual = new Option('Custom…', input.value);
    manual.setAttribute('data-custom', '');
    if (info.freeType || rows.length === 0) {
      sel.replaceChildren(manual);
      let draft = wanted;
      if (draft === '' && opts.auto !== false && info.basis) {
        const pick = closestRow(rows, currentTarget(cfg), cfg.valueKey);
        if (pick) draft = pick.model;
      }
      input.value = draft; manual.value = draft; manual.selected = true;
    } else {
      const sortedRows = rows.slice()
        .sort((a, b) => (numOf(a[cfg.valueKey]) || 0) - (numOf(b[cfg.valueKey]) || 0));
      const options = sortedRows.map((r) => {
        const o = new Option(r.model + ' (' + r[cfg.valueKey] + ' ' + cfg.unit + ')', r.model);
        o._eqRow = r;
        return o;
      });
      sel.replaceChildren(...options, manual);
      const selectRow = (r) => {
        const opt = r && options.find((o) => o._eqRow === r);
        if (opt) opt.selected = true;
        else if (r) sel.value = r.model;
        else manual.selected = true;
      };
      const nameMatches = wanted !== '' ? sortedRows.filter((r) => String(r.model) === wanted) : [];
      if (opts.row && sortedRows.includes(opts.row)) {
        selectRow(opts.row); input.value = '';
      } else if (nameMatches.length === 1) {
        selectRow(nameMatches[0]); input.value = '';
      } else if (nameMatches.length > 1) {
        const ratingHint = numOf(opts.rating) ??
          numOf($(cfg.kind === 'modules' ? 'moduleWattage' : 'inverterKw')?.value) ??
          currentTarget(cfg);
        const byName = (ratingHint !== null ? closestRow(nameMatches, ratingHint, cfg.valueKey) : null) || nameMatches[0];
        selectRow(byName); input.value = '';
      } else if (wanted !== '') {
        const n = numOf(wanted);
        const byValue = n !== null ? closestRow(sortedRows, n, cfg.valueKey) : null;
        if (byValue && Math.abs(numOf(byValue[cfg.valueKey]) - n) <= (cfg.kind === 'modules' ? 10 : 1)) {
          selectRow(byValue); input.value = '';
        } else { input.value = wanted; manual.value = wanted; manual.selected = true; }
      } else if (opts.auto !== false) {
        const pick = closestRow(sortedRows, currentTarget(cfg), cfg.valueKey);
        if (pick) { selectRow(pick); input.value = ''; }
        else manual.selected = true;
      } else manual.selected = true;
    }
    syncCustom(sel);
  }

  function fire(el) {
    if (!el) return;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function set(id, v) {
    const el = $(id);
    if (!el || v === undefined || v === null || v === '') return;
    el.value = v;
  }

  /* Datasheet figures only. Cells the catalogue leaves blank are not
     touched, so a model with no electrical detail never invents a voltage.
     Fields are set silently; one input event at the end makes the whole
     cascade a single render pass. */
  function applyModel(kind, row) {
    if (!row) return;
    if (kind === 'modules') {
      set('moduleWattage', row.wp);
      set('moduleLengthMm', row.lengthMm);
      set('moduleWidthMm', row.widthMm);
      /* Excel extract rows carry cellType; user-added rows carry tech. */
      const cellType = row.cellType || row.tech;
      if (cellType) setValue('moduleTech', cellType);
      set('moduleVoc', row.voc);
      set('moduleIsc', row.isc);
      set('moduleVmp', row.vmp);
      set('moduleImp', row.imp);
      set('moduleVocBetaPct', row.tempCoefVoc);
    } else {
      set('inverterKw', row.kw);
      set('inverterVmaxDc', row.vmaxDc);
      set('mpptMinV', row.mpptMin);
      set('mpptMaxV', row.mpptMax);
      const isc = strictMinNum(row.maxIscA);
      if (isc !== null) set('inverterMaxCurrentA', isc);
    }
    fire($(kind === 'modules' ? 'moduleModel' : 'inverterModel'));
  }

  function findModelRow(modelId, value, targetRating) {
    const cfg = MODEL_OF[modelId];
    const info = basisInfo(modelId);
    const matches = cat()[cfg.kind].filter((r) => r && r.model === value && (!info.basis || String(r.make || r.label || '') === info.basis));
    if (matches.length <= 1) return matches[0];
    const target = numOf(targetRating) ?? currentTarget(cfg);
    return (target !== null ? closestRow(matches, target, cfg.valueKey) : null) || matches[0];
  }

  function applyMake(kind, makeSel) {
    const modelId = kind === 'modules' ? 'moduleModel' : 'inverterModel';
    const cfg = MODEL_OF[modelId];
    if (isCustom(makeSel)) { syncModelSelect(modelId, { value: '', auto: false }); return; }
    const value = makeSel.value;
    const eq = (EQUIVALENTS[kind] || []).find((e) => e.label === value);
    const basis = eq ? eq.basis : value;
    const rows = cat()[kind].filter((r) => r && String(r.make || r.label || '') === basis);
    const withModel = rows.filter((r) => r && r.model);
    if (withModel.length) {
      const pick = closestRow(withModel, currentTarget(cfg), cfg.valueKey);
      if (pick) {
        applyModel(kind, pick);
        syncModelSelect(modelId, { value: pick.model, row: pick, auto: false });
      } else syncModelSelect(modelId, { value: '', auto: false });
    } else if (rows.length) {
      applyModel(kind, rows[0]);
      syncModelSelect(modelId, { value: '', auto: false });
    } else syncModelSelect(modelId, { value: '', auto: false });
  }

  /* Typing in the free-type model box: a wattage loads the nearest
     catalogue model (basis make for equivalents, any make for Custom);
     a model name loads that exact model. No match leaves the manual
     technical fields exactly as typed. */
  function matchTyped(modelId, text) {
    const cfg = MODEL_OF[modelId];
    const t = String(text).trim();
    if (!t) return;
    const info = basisInfo(modelId);
    let rows = cat()[cfg.kind].filter((r) => r && r.model);
    if (info.basis) rows = rows.filter((r) => String(r.make || r.label || '') === info.basis);
    let pick = rows.find((r) => String(r.model).toLowerCase() === t.toLowerCase()) || null;
    if (!pick) {
      const n = parseRatingInput(cfg.kind, t);
      if (n !== null) {
        pick = closestRow(rows, n, cfg.valueKey);
        if (pick && Math.abs(numOf(pick[cfg.valueKey]) - n) > (cfg.kind === 'modules' ? 10 : 1)) pick = null;
      }
    }
    if (pick) applyModel(cfg.kind, pick);
  }

  /* Same resolution as matchTyped/syncModels, exposed for the tech-spec
     page: a typed wattage or model name wins, otherwise an equivalent's
     basis make contributes its nearest-kW model (Custom has no basis, so
     nothing is picked for it). */
  function datasheetRow(kind, makeValue, modelValue, targetOrOpts) {
    const t = String(modelValue || '').trim();
    /* Optimizers are identified by their own model name; they carry no make. */
    if (kind === 'optimizers') {
      return t ? ((cat().optimizers || []).find((r) => r && String(r.model) === t) || null) : null;
    }
    const opts = targetOrOpts && typeof targetOrOpts === 'object' ? targetOrOpts : null;
    const target = opts ? opts.target : targetOrOpts;
    let pool = cat()[kind].filter((r) => r && r.model);
    const make = MAKE_ALIASES[String(makeValue || '')] || String(makeValue || '');
    const eq = (EQUIVALENTS[kind] || []).find((e) => e.label === make);
    const known = cat()[kind].some((r) => String((r && r.make) || (r && r.label) || '').trim() === make);
    const basis = eq ? eq.basis : (known ? make : null);
    if (basis) pool = pool.filter((r) => String(r.make || r.label || '') === basis);
    const key = kind === 'modules' ? 'wp' : 'kw';
    const tol = opts && Number.isFinite(opts.tol) ? opts.tol : (kind === 'modules' ? 10 : 1);
    let pick = null;
    if (t) {
      const matches = pool.filter((r) => String(r.model).toLowerCase() === t.toLowerCase());
      if (matches.length === 1) pick = matches[0];
      else if (matches.length > 1) {
        pick = (Number.isFinite(target) && target > 0) ? closestRow(matches, target, key, opts) : matches[0];
      }
    }
    if (!pick) {
      const n = parseRatingInput(kind, t);
      if (n !== null) {
        pick = closestRow(pool, n, key, opts);
        if (pick && Math.abs(numOf(pick[key]) - n) > tol) pick = null;
      } else if (!t && basis && Number.isFinite(target) && target > 0) {
        pick = closestRow(pool, target, key, opts);
      }
    }
    return pick;
  }

  function setCoverSystemTypeValue(value) {
    const sel = $('coverSystemType'), input = $('coverSystemTypeCustom');
    if (!sel) return;
    const v = value == null || value === '' ? 'auto' : String(value);
    const manual = sel.querySelector('option[data-custom]');
    const builtIn = [...sel.options].some((o) => !o.hasAttribute('data-custom') && o.value === v);
    if (builtIn) {
      sel.value = v;
      if (input) input.value = '';
      if (manual) manual.value = '';
    } else if (manual) {
      if (input) input.value = v;
      manual.value = v;
      manual.selected = true;
    }
    syncCustom(sel);
    sel.dispatchEvent(new Event('qs:sync'));
  }

  function setValue(id, value) {
    if (id === 'optimizerModel') {
      setOptimizerValue(value == null ? '' : String(value));
      return true;
    }
    if (id === 'coverSystemType') {
      setCoverSystemTypeValue(value);
      return true;
    }
    if (!FIELDS.includes(id) || !$(id)) return false;
    if (MODEL_OF[id]) {
      syncModelSelect(id, { value: value == null ? '' : String(value), auto: false });
      return true;
    }
    fillSelect($(id), value, false, true);
    if (id === 'moduleMake') syncModelSelect('moduleModel', { value: '', auto: false });
    if (id === 'inverterMake') syncModelSelect('inverterModel', { value: '', auto: false });
    return true;
  }

  /* Called at the end of StateStore.applyForm: makes are already applied,
     so each model select is reconciled against the final proposal values.
     A saved model wins; otherwise the closest catalogue model fills the
     datasheet fields, exactly like the Excel INPUT sheet. */
  function syncModels(vals) {
    vals = vals || {};
    Object.keys(MODEL_OF).forEach((modelId) => {
      const cfg = MODEL_OF[modelId];
      if (vals[cfg.makeId] === undefined) return;
      if (vals[modelId] !== undefined && vals[modelId] !== null && vals[modelId] !== '') {
        const rating = modelId === 'moduleModel' ? vals.moduleWattage : vals.inverterKw;
        syncModelSelect(modelId, { value: String(vals[modelId]), rating, auto: false });
        return;
      }
      const info = basisInfo(modelId);
      const rows = modelRows(cfg, info.basis);
      if (info.basis && rows.length) {
        const pick = closestRow(rows, currentTarget(cfg), cfg.valueKey);
        if (pick) {
          applyModel(cfg.kind, pick);
          syncModelSelect(modelId, { value: pick.model, row: pick, auto: false });
          return;
        }
      }
      syncModelSelect(modelId, { value: '', auto: false });
    });
  }

  function refreshSelects() {
    FIELDS.forEach((id) => {
      const sel = $(id);
      if (!sel) return;
      if (MODEL_OF[id]) {
        const curRow = sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex]._eqRow : null;
        const rating = id === 'moduleModel' ? numOf($('moduleWattage')?.value) : numOf($('inverterKw')?.value);
        syncModelSelect(id, { value: sel.value, row: curRow, rating, auto: false });
        return;
      }
      const input = $(id + 'Custom');
      const custom = isCustom(sel);
      /* In custom mode the TYPED TEXT is the source of truth, not the select.
         The preview renders on a trailing debounce, so the select's value can
         sit a keystroke (or a whole sync) behind the box the user is typing in;
         rebuilding the list from the stale value used to paste the old name
         back over the new one. An empty box still falls back to the select. */
      const value = custom && input && input.value !== '' ? input.value : sel.value;
      fillSelect(sel, value, custom, false);
    });
    refreshOptimizerSelect();
    if ($('coverSystemType')) syncCustom($('coverSystemType'));
    if ($('inverterMixed') && $('inverterMixed').checked) bankRender();
  }

  function wire() {
    const coverSysSel = $('coverSystemType'), coverSysInput = $('coverSystemTypeCustom');
    if (coverSysSel && coverSysInput && !coverSysSel.dataset.customWired) {
      coverSysSel.dataset.customWired = '1';
      coverSysSel.addEventListener('input', () => syncCustom(coverSysSel));
      coverSysSel.addEventListener('change', (event) => {
        syncCustom(coverSysSel);
        if (isCustom(coverSysSel) && event.isTrusted) coverSysInput.focus();
      });
      const updateCoverSys = () => {
        const manual = coverSysSel.querySelector('option[data-custom]');
        if (!manual) return;
        manual.value = coverSysInput.value;
        manual.selected = true;
        coverSysSel.dispatchEvent(new Event('qs:sync'));
      };
      coverSysInput.addEventListener('input', updateCoverSys);
      coverSysInput.addEventListener('change', updateCoverSys);
      syncCustom(coverSysSel);
    }
    const optMode = $('optimizerSystem');
    if (optMode && !optMode.dataset.wired) {
      optMode.dataset.wired = '1';
      optMode.addEventListener('change', syncOptimizerUI);
    }
    const optSel = $('optimizerModel'), optInput = $('optimizerModelCustom');
    if (optSel && optInput && !optSel.dataset.customWired) {
      optSel.dataset.customWired = '1';
      optSel.addEventListener('input', () => syncCustom(optSel));
      optSel.addEventListener('change', (event) => {
        syncCustom(optSel);
        if (isCustom(optSel) && event.isTrusted) optInput.focus();
      });
      const updateOpt = () => {
        const manual = optSel.querySelector('option[data-custom]');
        if (!manual) return;
        manual.value = optInput.value;
        manual.selected = true;
      };
      optInput.addEventListener('input', updateOpt);
      optInput.addEventListener('change', updateOpt);
    }

    FIELDS.forEach((id) => {
      const sel = $(id), input = $(id + 'Custom');
      if (!sel || !input) return;
      sel.addEventListener('input', () => syncCustom(sel));
      sel.addEventListener('change', (event) => {
        syncCustom(sel);
        if (MODEL_OF[id]) {
          const opt = sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex] : null;
          const row = (opt && opt._eqRow) || findModelRow(id, sel.value);
          if (!isCustom(sel) && row) applyModel(MODEL_OF[id].kind, row);
          return;
        }
        if (isCustom(sel)) { if (event.isTrusted) input.focus(); return; }
        if (id === 'moduleMake') applyMake('modules', sel);
        if (id === 'inverterMake') applyMake('inverters', sel);
      });
      const update = () => {
        const manual = sel.querySelector('option[data-custom]');
        if (!manual) return;
        manual.value = input.value;
        manual.selected = true;
        if (MODEL_OF[id]) matchTyped(id, input.value);
        // The normal bubbling form event handles render/autosave; do not
        // fire a catalog-selection change event for typed text.
      };
      input.addEventListener('input', update);
      input.addEventListener('change', update);
    });

    /* Auto mode follows the inverter the user lands on. These run after the
       model selectors above, so the new model is already in place. */
    ['inverterMake', 'inverterModel', 'inverterModelCustom'].forEach((id) => {
      const el = $(id);
      if (el) el.addEventListener('change', syncOptimizerAuto);
    });
    wireBank();
    syncBankUI();
  }

  /* ------------------------------------------------------------------ */
  /* Optimizer models                                                    */
  /* ------------------------------------------------------------------ */
  /* The optimizer list comes from the workbook's own optimizer database.
     Auto mode leaves the select disabled (the inverter datasheet names the
     optimizer); Manual mode lets the user choose from this list or pick Custom…. */
  function optimizerRows() { return (cat().optimizers || []).slice(); }

  function setOptimizerValue(value) {
    const sel = $('optimizerModel'), input = $('optimizerModelCustom');
    if (!sel) return;
    if (!sel.querySelector('option[data-custom]')) refreshOptimizerSelect();
    const rows = optimizerRows();
    const v = value == null ? '' : String(value);
    const manual = sel.querySelector('option[data-custom]');
    if (v && rows.some((r) => String(r.model) === v)) {
      sel.value = v;
      if (input) input.value = '';
      if (manual) manual.value = '';
    } else if (v !== '' && manual) {
      if (input) input.value = v;
      manual.value = v;
      manual.selected = true;
    } else {
      if (input) input.value = '';
      if (manual) manual.value = '';
      if (rows.length) sel.value = String(rows[0].model);
      else sel.value = '';
    }
    syncOptimizerUI();
  }

  function refreshOptimizerSelect() {
    const sel = $('optimizerModel'), input = $('optimizerModelCustom');
    if (!sel) return;
    const wasCustom = isCustom(sel);
    const current = wasCustom && input && input.value !== '' ? input.value : sel.value;
    const rows = optimizerRows();
    const options = rows.map((r) => new Option(
      r.model + ' · ' + (r.ratedW != null ? r.ratedW + ' W · ' : '') + (r.type || ''), r.model));
    if (!options.length) options.push(new Option('Sync the catalogue to load optimizer models', ''));
    const manual = new Option('Custom…', input ? input.value : '');
    manual.setAttribute('data-custom', '');
    sel.replaceChildren(...options, manual);
    if (wasCustom) {
      manual.value = current;
      manual.selected = true;
    } else if (current && rows.some((r) => String(r.model) === current)) {
      sel.value = current;
    } else if (current && current !== '') {
      if (input) input.value = current;
      manual.value = current;
      manual.selected = true;
    } else if (!rows.length) {
      sel.value = '';
    }
    syncOptimizerUI();
  }

  function syncOptimizerUI() {
    const mode = $('optimizerSystem'), field = $('optimizerModelField'), model = $('optimizerModel');
    const wrap = $('optimizerModelCustomWrap'), input = $('optimizerModelCustom');
    if (!mode || !field || !model) return;
    const active = mode.value !== 'none';
    field.hidden = !active;
    model.disabled = !active || mode.value === 'auto';
    const hint = $('optimizerSystemHint');
    if (hint) hint.hidden = mode.value !== 'auto';
    if (mode.value === 'auto') {
      if (wrap) wrap.hidden = true;
      if (input) input.disabled = true;
      syncOptimizerAuto();
    } else if (mode.value === 'manual') {
      const manual = model.querySelector('option[data-custom]');
      if (!model.value && !isCustom(model) && optimizerRows().length) {
        model.value = String(optimizerRows()[0].model);
      }
      if (manual && isCustom(model) && input && input.value !== '' && manual.value === '') {
        manual.value = input.value;
      }
      syncCustom(model);
    } else {
      if (wrap) wrap.hidden = true;
      if (input) input.disabled = true;
    }
  }

  /* Auto displays the optimizer the selected inverter's own datasheet row
     pairs with (tblInv X..AC). The field stays disabled - this is the
     workbook's pairing, not the user's choice. When the row publishes none,
     the hint says so instead of leaving an empty box looking answered. */
  function syncOptimizerAuto() {
    const mode = $('optimizerSystem'), model = $('optimizerModel'), hint = $('optimizerSystemHint');
    if (!mode || !model || mode.value !== 'auto') return;
    const makeSel = $('inverterMake'), modelSel = $('inverterModel');
    const kwEl = $('inverterKw');
    const kw = kwEl ? numOf(kwEl.value) : null;
    const row = datasheetRow('inverters',
      makeSel ? makeSel.value : '', modelSel ? modelSel.value : '', kw === null ? 0 : kw);
    const paired = row && row.optModel ? String(row.optModel) : '';
    if (paired && !Array.from(model.options).some((o) => !o.hasAttribute('data-custom') && o.value === paired)) {
      const customOpt = model.querySelector('option[data-custom]');
      const opt = new Option(paired + ' (paired)', paired);
      if (customOpt) model.insertBefore(opt, customOpt);
      else model.append(opt);
    }
    model.value = paired;
    if (hint) {
      hint.textContent = paired
        ? 'Auto: ' + paired + ' - inverter’s paired optimizer.'
        : 'Auto: no paired optimizer listed. Switch to Manual to pick or enter one.';
    }
  }

  /* ------------------------------------------------------------------ */
  /* Mixed-rating inverter bank                                          */
  /* ------------------------------------------------------------------ */
  /* Rows live in a hidden JSON input (#inverterBank) so ordinary form
     collection, presets and proposal files carry them. Each row can either
     pick a catalogue model OR choose Custom… to enter a brand/model/kW
     (like "10kw") directly, plus optional datasheet specs. */
  function bankMakeList() {
    const seen = [];
    (cat().inverters || []).forEach((r) => {
      const m = String((r && r.make) || '').trim();
      if (m && !seen.includes(m)) seen.push(m);
    });
    const preferred = MAKE_ORDER.inverters.filter((m) => seen.includes(m));
    return preferred.concat(seen.filter((m) => !preferred.includes(m)).sort());
  }

  function bankModelRows(make) {
    return (cat().inverters || [])
      .filter((r) => r && r.model && String(r.make || '').trim() === make)
      .sort((a, b) => (numOf(a.kw) || 0) - (numOf(b.kw) || 0));
  }

  function bankBaseMake() {
    const sel = $('inverterMake');
    const v = sel ? sel.value : '';
    const eq = EQUIVALENTS.inverters.find((e) => e.label === v);
    const basis = eq ? eq.basis : (MAKE_ALIASES[v] || v);
    const makes = bankMakeList();
    return makes.includes(basis) ? basis : (makes[0] || '');
  }

  function bankMode() {
    const el = $('inverterBankMode');
    return el && el.value === 'manual' ? 'manual' : 'auto';
  }

  function targetBankKw() {
    const cap = numOf($('capacity') ? $('capacity').value : '');
    if (cap !== null && cap > 0) return cap;
    const kw = numOf($('inverterKw') ? $('inverterKw').value : '');
    return kw !== null && kw > 0 ? kw : 7;
  }

  function sanitizeBankRow(r) {
    if (!r || typeof r !== 'object') return null;
    const out = {
      make: String(r.make || '').trim(),
      model: String(r.model || '').trim(),
      qty: Math.max(1, Math.round(numOf(r.qty) || 1))
    };
    if (r.pinned) out.pinned = true;
    if (r.custom) out.custom = true;
    if (r.customMake) out.customMake = true;
    const kw = numOf(r.kw);
    if (kw !== null && kw > 0) out.kw = cleanKw(kw);
    const phase = numOf(r.phase);
    if (phase === 1 || phase === 3) out.phase = phase;
    const mppt = numOf(r.mppt);
    if (mppt !== null && mppt > 0) out.mppt = Math.round(mppt);
    const maxDcKw = numOf(r.maxDcKw);
    if (maxDcKw !== null && maxDcKw > 0) out.maxDcKw = cleanKw(maxDcKw);
    const vmaxDc = numOf(r.vmaxDc);
    if (vmaxDc !== null && vmaxDc > 0) out.vmaxDc = Math.round(vmaxDc);
    const mpptMin = numOf(r.mpptMin);
    if (mpptMin !== null && mpptMin > 0) out.mpptMin = Math.round(mpptMin);
    const mpptMax = numOf(r.mpptMax);
    if (mpptMax !== null && mpptMax > 0) out.mpptMax = Math.round(mpptMax);
    const eff = numOf(r.efficiency);
    if (eff !== null && eff > 0) out.efficiency = Math.round(eff * 100) / 100;
    if (r.maxIscA != null && String(r.maxIscA).trim() !== '') out.maxIscA = String(r.maxIscA).trim();
    return out;
  }

  function resolveBankUnit(r, opts) {
    if (!r || typeof r !== 'object') return { ok: false, reason: 'empty', row: null };
    const o = opts && typeof opts === 'object' ? opts : {};
    const hintPhase = o.phase === 1 || o.phase === 3 ? o.phase : 0;
    const makeRaw = String(r.make || '').trim();
    const modelRaw = String(r.model || '').trim();
    const knownMakes = bankMakeList();
    const aliasMake = MAKE_ALIASES[makeRaw] || makeRaw;
    const eq = EQUIVALENTS.inverters.find((e) => e.label === aliasMake);
    const isKnownMake = !r.customMake && (knownMakes.includes(aliasMake) || !!eq);
    const explicitKw = numOf(r.kw);
    const typedKw = explicitKw !== null && explicitKw > 0 ? explicitKw : parseRatingInput('inverters', modelRaw);
    const effectivePhase = (numOf(r.phase) === 1 || numOf(r.phase) === 3) ? numOf(r.phase) : hintPhase;

    const mergeCustomOverrides = (baseRow) => {
      const hasOverride =
        numOf(r.mppt) > 0 || numOf(r.maxDcKw) > 0 || numOf(r.vmaxDc) > 0 ||
        numOf(r.mpptMin) > 0 || numOf(r.mpptMax) > 0 || numOf(r.efficiency) > 0 ||
        (r.maxIscA != null && String(r.maxIscA).trim() !== '') ||
        ((numOf(r.phase) === 1 || numOf(r.phase) === 3) && numOf(r.phase) !== numOf(baseRow.phase));
      if (!hasOverride) return { ok: true, isCustom: false, matchedExcel: true, row: baseRow };
      const merged = Object.assign({}, baseRow, {
        phase: (numOf(r.phase) === 1 || numOf(r.phase) === 3) ? numOf(r.phase) : baseRow.phase,
        mppt: numOf(r.mppt) > 0 ? Math.round(numOf(r.mppt)) : baseRow.mppt,
        maxDcKw: numOf(r.maxDcKw) > 0 ? cleanKw(numOf(r.maxDcKw)) : baseRow.maxDcKw,
        vmaxDc: numOf(r.vmaxDc) > 0 ? Math.round(numOf(r.vmaxDc)) : baseRow.vmaxDc,
        mpptMin: numOf(r.mpptMin) > 0 ? Math.round(numOf(r.mpptMin)) : baseRow.mpptMin,
        mpptMax: numOf(r.mpptMax) > 0 ? Math.round(numOf(r.mpptMax)) : baseRow.mpptMax,
        efficiency: numOf(r.efficiency) > 0 ? numOf(r.efficiency) : baseRow.efficiency,
        maxIscA: r.maxIscA != null && String(r.maxIscA).trim() !== '' ? String(r.maxIscA).trim() : baseRow.maxIscA,
        _custom: true
      });
      return { ok: true, isCustom: true, matchedExcel: true, row: merged };
    };

    if (isKnownMake && (modelRaw || (typedKw !== null && typedKw > 0))) {
      const dsOpts = effectivePhase > 0 ? { phase: effectivePhase } : undefined;
      const catRows = bankModelRows(eq ? eq.basis : aliasMake);
      const exactModel = modelRaw
        ? (catRows.find((c) => String(c.model).toLowerCase() === modelRaw.toLowerCase()) || null)
        : null;
      if (exactModel) return mergeCustomOverrides(exactModel);
      const pureRatingOrBlank = !modelRaw || parseRatingInput('inverters', modelRaw) !== null;
      if (pureRatingOrBlank && typedKw !== null && typedKw > 0) {
        const byKw = datasheetRow('inverters', aliasMake, String(typedKw), Object.assign({ tol: 0.05 }, dsOpts || {}));
        if (byKw && Math.abs((numOf(byKw.kw) || 0) - typedKw) <= 0.05) {
          return mergeCustomOverrides(byKw);
        }
      }
    }

    const allowCustom = !!r.custom || !!r.customMake || (explicitKw !== null && explicitKw > 0) ||
      (!makeRaw || /^(custom|other)$/i.test(makeRaw));
    /* A custom unit with no typed rating yet still earns a sensible default from
       the bank target so the row never silently fails the bank plan. */
    let effectiveKw = typedKw;
    if (!(effectiveKw > 0) && allowCustom) {
      const inf = (o && numOf(o.inferUnitKw) > 0) ? numOf(o.inferUnitKw)
        : (targetBankKw() / Math.max(1, (o && Number.isInteger(o.bankSize) ? o.bankSize : 1)));
      if (inf > 0) effectiveKw = cleanKw(inf);
    }
    if (!allowCustom || !(effectiveKw > 0)) {
      return { ok: false, reason: 'unknown-unit', row: null };
    }
    const phase = effectivePhase > 0 ? effectivePhase : (targetBankKw() >= 6 ? 3 : 1);
    const mppt = numOf(r.mppt) > 0 ? Math.round(numOf(r.mppt)) : (effectiveKw >= 50 ? 6 : effectiveKw >= 30 ? 4 : effectiveKw >= 20 ? 3 : effectiveKw >= 5 ? 2 : 1);
    const customRow = {
      make: makeRaw || 'Custom',
      model: modelRaw || (cleanKw(effectiveKw) + ' kW'),
      invType: 'String',
      hybrid: 'No',
      kw: cleanKw(effectiveKw),
      phase,
      mppt,
      maxDcKw: numOf(r.maxDcKw) > 0 ? cleanKw(numOf(r.maxDcKw)) : null,
      vmaxDc: numOf(r.vmaxDc) > 0 ? Math.round(numOf(r.vmaxDc)) : null,
      mpptMin: numOf(r.mpptMin) > 0 ? Math.round(numOf(r.mpptMin)) : null,
      mpptMax: numOf(r.mpptMax) > 0 ? Math.round(numOf(r.mpptMax)) : null,
      maxIscA: r.maxIscA != null && String(r.maxIscA).trim() !== '' ? String(r.maxIscA).trim() : null,
      efficiency: numOf(r.efficiency) > 0 ? numOf(r.efficiency) : null,
      ip: '',
      _custom: true
    };
    return { ok: true, isCustom: true, matchedExcel: false, row: customRow };
  }

  function preferredBankPhase(rows, fixedIdxOrSet) {
    const fixedList = Array.isArray(fixedIdxOrSet)
      ? fixedIdxOrSet
      : (Number.isInteger(fixedIdxOrSet) && fixedIdxOrSet >= 0 ? [fixedIdxOrSet] : []);
    for (let k = 0; k < fixedList.length; k += 1) {
      const row = rows && rows[fixedList[k]];
      if (!row) continue;
      const res = resolveBankUnit(row);
      if (res.ok && res.row && numOf(res.row.phase) > 0) return numOf(res.row.phase);
    }
    if (Array.isArray(rows)) {
      for (let i = 0; i < rows.length; i += 1) {
        if (rows[i] && rows[i].pinned) {
          const res = resolveBankUnit(rows[i]);
          if (res.ok && res.row && numOf(res.row.phase) > 0) return numOf(res.row.phase);
        }
      }
    }
    const target = targetBankKw();
    if (target > 10) return 3;
    const makeSel = $('inverterMake'), modelSel = $('inverterModel');
    const kw = numOf($('inverterKw') ? $('inverterKw').value : '');
    const single = datasheetRow('inverters', makeSel ? makeSel.value : '', modelSel ? modelSel.value : '', kw === null ? 0 : kw);
    if (single && numOf(single.phase) > 0) return numOf(single.phase);
    return target >= 6 ? 3 : 1;
  }

  function bankCandidates(make, targetPhase) {
    const all = bankModelRows(make).filter((r) => numOf(r.kw) > 0);
    if (!all.length) return [];
    const phased = targetPhase ? all.filter((r) => numOf(r.phase) === targetPhase) : [];
    const pool = phased.length ? phased : all;
    /* Keep the strongest standard String representative first per kW step, plus
       up to one alternative variant at the same kW when electrical limits
       (MPPT floor / Isc / Vmax) differ so Auto & Fix can clear tight arrays. */
    const byKw = new Map();
    const rank = (r) => (r.invType === 'String' ? 2 : 0) + (r.hybrid === 'No' ? 2 : 0) +
      (!/\bMV\b/i.test(String(r.model)) ? 1 : 0) + (numOf(r.mppt) || 0) * 0.01;
    pool.slice().sort((a, b) => rank(b) - rank(a)).forEach((r) => {
      const key = String(numOf(r.kw));
      const list = byKw.get(key) || [];
      const sig = [r.vmaxDc, r.mpptMin, r.mppt, r.maxIscA, r.maxDcKw].join('|');
      if (!list.length || (list.length < 2 && !list.some((x) => [x.vmaxDc, x.mpptMin, x.mppt, x.maxIscA, x.maxDcKw].join('|') === sig))) {
        list.push(r);
        byKw.set(key, list);
      }
    });
    const out = [];
    [...byKw.entries()]
      .sort((a, b) => parseFloat(a[0]) - parseFloat(b[0]))
      .forEach(([, list]) => list.forEach((r) => out.push(r)));
    return out;
  }

  function bankBaseState(capOverride) {
    let base = {};
    try {
      if (root.StateStore && typeof root.StateStore.collectForm === 'function') base = root.StateStore.collectForm();
    } catch (e) { base = {}; }
    if (!base.capacity && $('capacity')) base.capacity = $('capacity').value;
    if (capOverride > 0) base.capacity = String(capOverride);
    ['moduleWattage', 'moduleVoc', 'moduleVmp', 'moduleIsc', 'moduleImp', 'moduleVocBetaPct', 'moduleVmpBetaPct',
      'inverterVmaxDc', 'mpptMinV', 'mpptMaxV', 'inverterMaxCurrentA', 'minAmbientC', 'maxCellC',
      'optimizerSystem', 'optimizerModel'].forEach((id) => {
      if (!base[id] && $(id)) base[id] = $(id).value;
    });
    const cap = numOf(base.capacity);
    const watt = numOf(base.moduleWattage);
    let moduleCount = 0;
    try {
      if (root.Finance && typeof root.Finance.compute === 'function' && cap > 0 && watt > 0) {
        const fc = root.Finance.compute(base);
        if (fc && fc.moduleCount > 0) moduleCount = fc.moduleCount;
      }
    } catch (e) { moduleCount = 0; }
    if (!moduleCount && cap > 0 && watt > 0) moduleCount = Math.ceil((cap * 1000) / watt);
    const installedKwp = (moduleCount > 0 && watt > 0) ? (moduleCount * watt) / 1000 : (cap || 0);
    return { base, targetKw: cap || 0, watt: watt || 0, moduleCount, installedKwp };
  }

  function evalBankConfig(rows, ctx, evalOpts) {
    if (!rows || !rows.length || !root.Engineering || typeof root.Engineering.inverterBankPlan !== 'function') {
      return { ok: false };
    }
    const eo = evalOpts || {};
    const bankVal = JSON.stringify(rows);
    const plan = root.Engineering.inverterBankPlan({ inverterMixed: true, inverterBank: bankVal, capacity: String(ctx.targetKw || '') });
    if (!plan || !plan.ok || plan.phases.length > 1 || (plan.limitGaps && plan.limitGaps.length)) {
      return { ok: false, plan };
    }
    let st = null;
    try {
      if (typeof root.Engineering.string === 'function' && ctx.moduleCount > 0) {
        const sObj = Object.assign({}, ctx.base, { inverterMixed: true, inverterBank: bankVal });
        st = root.Engineering.string(sObj, { moduleCount: ctx.moduleCount });
      }
    } catch (e) { st = null; }
    if (st && st.ok) {
      const optFail = st.optimizerTooLong || st.optimizerTooShort || st.optimizerOverPower || st.optimizerUnderRated;
      if (
        st.impossible || st.overVoltage || st.belowMppt || st.perUnitOverloaded || st.iscOverload ||
        (!eo.allowMpptShort && st.mpptShort) ||
        (!eo.allowOptimizerMismatch && optFail)
      ) {
        return { ok: false, plan, st };
      }
    }
    const ratio = (ctx.installedKwp > 0 && plan.totalKw > 0) ? (ctx.installedKwp / plan.totalKw) : 1;
    if (ctx.targetKw > 0) {
      if (ratio > 1.35 || ratio < 0.75) return { ok: false, plan, st, ratio };
      if (Math.abs(plan.totalKw - ctx.targetKw) > Math.max(1, ctx.targetKw * 0.12) && (ratio > 1.25 || ratio < 0.85)) {
        return { ok: false, plan, st, ratio };
      }
    }
    return { ok: true, plan, st, ratio };
  }

  function evalSingleInverter(make, row, ctx, evalOpts) {
    if (!row || !(numOf(row.kw) > 0) || !root.Engineering || typeof root.Engineering.string !== 'function') {
      return { ok: false };
    }
    const eo = evalOpts || {};
    const kw = numOf(row.kw);
    const isc = strictMinNum(row.maxIscA);
    const sObj = Object.assign({}, ctx.base, {
      inverterMixed: false,
      inverterBank: '',
      inverterMake: make,
      inverterModel: String(row.model),
      inverterKw: String(kw),
      inverterCount: '1',
      inverterVmaxDc: row.vmaxDc !== undefined && row.vmaxDc !== null && row.vmaxDc !== '' ? String(row.vmaxDc) : ctx.base.inverterVmaxDc,
      mpptMinV: row.mpptMin !== undefined && row.mpptMin !== null && row.mpptMin !== '' ? String(row.mpptMin) : ctx.base.mpptMinV,
      mpptMaxV: row.mpptMax !== undefined && row.mpptMax !== null && row.mpptMax !== '' ? String(row.mpptMax) : ctx.base.mpptMaxV,
      inverterMaxCurrentA: isc !== null ? String(isc) : ctx.base.inverterMaxCurrentA,
      inverterMppt: row.mppt !== undefined && row.mppt !== null && row.mppt !== '' ? String(row.mppt) : ctx.base.inverterMppt
    });
    let st = null;
    try {
      if (ctx.moduleCount > 0) st = root.Engineering.string(sObj, { moduleCount: ctx.moduleCount, count: 1 });
    } catch (e) { st = null; }
    if (st && st.ok) {
      const optFail = st.optimizerTooLong || st.optimizerTooShort || st.optimizerOverPower || st.optimizerUnderRated;
      if (
        st.impossible || st.overVoltage || st.belowMppt || st.perUnitOverloaded || st.iscOverload ||
        (!eo.allowMpptShort && st.mpptShort) ||
        (!eo.allowOptimizerMismatch && optFail)
      ) {
        return { ok: false, st };
      }
    }
    const ratio = (ctx.installedKwp > 0 && kw > 0) ? (ctx.installedKwp / kw) : 1;
    if (ctx.targetKw > 0 && (ratio > 1.35 || ratio < 0.75)) return { ok: false, st, ratio };
    return { ok: true, st, kw, ratio, phase: numOf(row.phase) || '' };
  }

  /* Solve unpinned rows in Auto mode while keeping every pinned unit intact.
     opts can be:
       - number >= 0 : pins that index (and preserves any row with pinned: true)
       - -1          : resets pins and re-optimizes the whole bank
       - { preservePinned, editIdx, pinEdit, resetPins }
  */
  function bankAutoSolve(rows, targetKw, optsOrFixedIdx) {
    const opts = typeof optsOrFixedIdx === 'object' && optsOrFixedIdx !== null
      ? optsOrFixedIdx
      : (Number.isInteger(optsOrFixedIdx) && optsOrFixedIdx >= 0
        ? { preservePinned: true, editIdx: optsOrFixedIdx, pinEdit: true }
        : { resetPins: true });
    const list = (rows || []).map((r) => {
      const clean = sanitizeBankRow(r) || { make: bankBaseMake(), model: '', qty: 1 };
      if (!clean.make) clean.make = bankBaseMake();
      return clean;
    });
    if (!list.length) return list;
    const resetPins = !!opts.resetPins;
    const preservePinned = !resetPins && (opts.preservePinned !== false);
    const editIdx = Number.isInteger(opts.editIdx) ? opts.editIdx : -1;
    const baseMake = bankBaseMake();
    const makes = bankMakeList();

    if (resetPins) {
      list.forEach((r) => {
        delete r.pinned;
        /* Custom units keep their identity - Auto mode respects them instead of
           swapping in a catalogue model that may not match the spec. */
        if (r.custom || r.customMake) return;
        if (!makes.includes(r.make)) r.make = baseMake;
        r.model = '';
        delete r.kw;
        delete r.phase;
        delete r.mppt;
        delete r.maxDcKw;
        delete r.vmaxDc;
        delete r.mpptMin;
        delete r.mpptMax;
        delete r.maxIscA;
        delete r.efficiency;
      });
    } else if (editIdx >= 0 && list[editIdx]) {
      if (opts.pinEdit) list[editIdx].pinned = true;
      else delete list[editIdx].pinned;
    }

    const target = targetKw > 0 ? targetKw : targetBankKw();
    const inferKw = Math.max(1, Math.round(target / Math.max(1, list.length)));
    const pinnedIdxs = [];
    const adj = [];
    list.forEach((r, idx) => {
      /* Custom units are always preserved, in both Auto and reset modes, so a
         hand-picked bank is never silently rewritten by the solver. */
      if (r.custom || r.customMake || (preservePinned && r.pinned)) {
        const res = resolveBankUnit(r, { inferUnitKw: inferKw, bankSize: list.length });
        if (res.ok && res.row && numOf(res.row.kw) > 0) {
          pinnedIdxs.push(idx);
          return;
        }
      }
      adj.push(idx);
    });
    /* If every row was pinned and the user edited one, release the single
       other row (prefer trailing other row) so Auto still re-balances. */
    if (!adj.length && list.length > 1) {
      let releaseIdx = -1;
      for (let k = list.length - 1; k >= 0; k -= 1) {
        if (k !== editIdx && !list[k].custom) { releaseIdx = k; break; }
      }
      if (releaseIdx < 0) {
        for (let k = list.length - 1; k >= 0; k -= 1) {
          if (k !== editIdx && !list[k].custom && !list[k].customMake) { releaseIdx = k; break; }
        }
      }
      if (releaseIdx >= 0) {
        delete list[releaseIdx].pinned;
        adj.push(releaseIdx);
        const pos = pinnedIdxs.indexOf(releaseIdx);
        if (pos >= 0) pinnedIdxs.splice(pos, 1);
      }
    }
    if (!adj.length) return list;

    const phase = preferredBankPhase(list, pinnedIdxs);
    const ctx = bankBaseState(target);
    let fixedSum = 0;
    const fixedModels = [];
    pinnedIdxs.forEach((idx) => {
      const res = resolveBankUnit(list[idx], { phase, inferUnitKw: inferKw, bankSize: list.length });
      if (res.ok && res.row) {
        fixedSum += (numOf(res.row.kw) || 0) * list[idx].qty;
        fixedModels.push(String(res.row.model || list[idx].model));
      }
    });

    /* Prepare clean catalogue candidate pools for each adjustable slot. */
    adj.forEach((idx) => {
      if (!makes.includes(list[idx].make)) list[idx].make = baseMake;
    });
    const fullPools = adj.map((idx) => bankCandidates(list[idx].make, phase));
    /* Primary search keeps one best representative per kW step per slot so even
       4+ units solve instantaneously; if all primary combos fail engineering,
       expand to secondary electrical variants per kW. */
    const primaryPools = fullPools.map((pool) => {
      const seenKw = new Set();
      return pool.filter((r) => {
        const k = String(numOf(r.kw));
        if (seenKw.has(k)) return false;
        seenKw.add(k);
        return true;
      });
    });

    const solveWithPools = (pools) => {
      const score = (picked) => {
        let total = fixedSum, phaseBad = 0, minKw = Infinity, maxKw = -Infinity, orderBad = 0;
        const models = new Set(fixedModels);
        for (let i = 0; i < picked.length; i += 1) {
          const cand = picked[i], qty = list[adj[i]].qty;
          const kw = numOf(cand.kw) || 0;
          total += kw * qty;
          models.add(String(cand.model));
          if (phase && numOf(cand.phase) !== phase) phaseBad += 1;
          if (kw < minKw) minKw = kw;
          if (kw > maxKw) maxKw = kw;
          if (i > 0 && list[adj[i]].qty === list[adj[i - 1]].qty && kw > (numOf(picked[i - 1].kw) || 0)) {
            orderBad += 1;
          }
        }
        const err = Math.abs(total - target);
        const underBias = (err > 0.05 && total < target) ? 0.5 : 0;
        const spread = picked.length > 1 ? (maxKw - minKw) : 0;
        const ratio = total > 0 ? target / total : 99;
        const outBand = (err > 0.05 && (ratio > 1.3 || ratio < 0.78)) ? 20 : 0;
        return phaseBad * 100000 + err * 100 + underBias + outBand + models.size * 0.25 + spread * 0.02 + orderBad * 0.001;
      };

      const ranked = [];
      if (adj.length <= 3) {
        const search = (depth, acc) => {
          if (depth === adj.length) {
            ranked.push({ picked: acc.slice(), s: score(acc) });
            return;
          }
          const pool = pools[depth];
          if (!pool.length) { search(depth + 1, acc); return; }
          for (let i = 0; i < pool.length; i += 1) {
            acc.push(pool[i]);
            search(depth + 1, acc);
            acc.pop();
          }
        };
        search(0, []);
      } else {
        /* Beam search over all adjustable slots so 4, 5, 6+ rows solve cleanly
           without greedy early-row mistakes. */
        let beam = [{ picked: [], sum: fixedSum }];
        for (let d = 0; d < adj.length; d += 1) {
          const pool = pools[d];
          const qty = list[adj[d]].qty;
          const remSlots = adj.length - d - 1;
          if (!pool.length) continue;
          const next = [];
          for (let b = 0; b < beam.length; b += 1) {
            const st = beam[b];
            for (let i = 0; i < pool.length; i += 1) {
              const cand = pool[i];
              const kw = (numOf(cand.kw) || 0) * qty;
              const nSum = st.sum + kw;
              const remAim = remSlots > 0 ? Math.max(0, target - nSum) : 0;
              const h = Math.abs(nSum + remAim - target) + (remSlots === 0 ? Math.abs(nSum - target) : 0);
              next.push({ picked: st.picked.concat([cand]), sum: nSum, h });
            }
          }
          next.sort((a, b) => a.h - b.h);
          beam = next.slice(0, 120);
        }
        beam.forEach((b) => ranked.push({ picked: b.picked, s: score(b.picked) }));
      }
      ranked.sort((a, b) => a.s - b.s);
      const applyPicked = (picked) => {
        const out = list.map((r) => Object.assign({}, r));
        let pIdx = 0;
        for (let i = 0; i < adj.length; i += 1) {
          if (!pools[i].length) continue;
          const row = out[adj[i]];
          row.model = String(picked[pIdx].model);
          delete row.custom;
          delete row.customMake;
          delete row.kw;
          delete row.phase;
          delete row.mppt;
          delete row.maxDcKw;
          delete row.vmaxDc;
          delete row.mpptMin;
          delete row.mpptMax;
          delete row.maxIscA;
          delete row.efficiency;
          delete row.pinned;
          pIdx += 1;
        }
        return out;
      };
      const probeLimit = Math.min(ranked.length, 60);
      const tryTier = (eo) => {
        for (let i = 0; i < probeLimit; i += 1) {
          const candRows = applyPicked(ranked[i].picked);
          if (evalBankConfig(candRows, ctx, eo).ok) return { ok: true, rows: candRows };
        }
        return null;
      };
      return { ranked, applyPicked, tryTier };
    };

    const primarySolved = solveWithPools(primaryPools);
    const hasExtra = fullPools.some((p, idx) => p.length > primaryPools[idx].length);
    const extraSolved = hasExtra ? solveWithPools(fullPools) : null;
    const tiers = opts.evalOpts
      ? [opts.evalOpts]
      : [{}, { allowOptimizerMismatch: true }, { allowOptimizerMismatch: true, allowMpptShort: true }];
    for (let t = 0; t < tiers.length; t += 1) {
      const hit1 = primarySolved.tryTier(tiers[t]);
      if (hit1 && hit1.ok) return hit1.rows;
      if (extraSolved) {
        const hit2 = extraSolved.tryTier(tiers[t]);
        if (hit2 && hit2.ok) return hit2.rows;
      }
    }
    return primarySolved.ranked.length ? primarySolved.applyPicked(primarySolved.ranked[0].picked) : list;
  }

  function fixNoteFromState(st, ctx) {
    if (!st || !st.ok) return '';
    if (st.optimizerTooLong || st.optimizerTooShort || st.optimizerOverPower || st.optimizerUnderRated) {
      const optName = (st.optimizer && st.optimizer.model) || (ctx && ctx.base && ctx.base.optimizerModel) || '';
      return optName ? ('also update optimizer ' + optName) : 'also review optimizer pairing';
    }
    if (st.mpptShort) return 'parallel strings share MPPTs, Isc passes';
    return '';
  }

  function bankSmartFix() {
    const ctx = bankBaseState(targetBankKw());
    const makes = bankMakeList();
    const rawRows = bankReadDom();
    const stored = bankStored();
    const curRows = stored.length ? stored : (rawRows.length ? rawRows : [bankSeedRow()]);
    const primaryMake = makes.includes(curRows[0] && curRows[0].make) ? curRows[0].make : bankBaseMake();
    const targetPhase = preferredBankPhase(curRows, -1);

    /* 0. Same-wattage model repair: when the user's chosen unit wattages & quantities
       already fit the system target (e.g. 10 + 10 + 5 kW for 25 kW), replace ONLY the
       broken/incompatible model choices while preserving every slot's kW, qty, and
       Manual mode. */
    const rowKws = curRows.map((r) => {
      const res = resolveBankUnit(r, { phase: 0 });
      if (res.ok && res.row && numOf(res.row.kw) > 0) return numOf(res.row.kw);
      if (r.kw > 0) return numOf(r.kw);
      const parsed = parseRatingInput('inverters', r.model);
      return parsed > 0 ? parsed : 0;
    });
    const sameKwSum = rowKws.reduce((s, kw, idx) => s + kw * Math.max(1, curRows[idx].qty || 1), 0);
    const sameKwRatio = (ctx.installedKwp > 0 && sameKwSum > 0) ? (ctx.installedKwp / sameKwSum) : 1;
    const sameKwFitsTarget = rowKws.every((kw) => kw > 0) && sameKwSum > 0 && (
      !(ctx.targetKw > 0) || (
        sameKwRatio <= 1.35 && sameKwRatio >= 0.75 &&
        !(Math.abs(sameKwSum - ctx.targetKw) > Math.max(1, ctx.targetKw * 0.12) && (sameKwRatio > 1.25 || sameKwRatio < 0.85))
      )
    );
    const slotPools = sameKwFitsTarget ? curRows.map((r, idx) => {
      const wantKw = rowKws[idx];
      const origMake = makes.includes(r.make) ? r.make : primaryMake;
      const seen = new Set();
      const optsForSlot = [];
      const addOpt = (mk, candRow, changedRow, changedMake) => {
        if (!candRow || !candRow.model) return;
        const key = mk + '|' + candRow.model;
        if (seen.has(key)) return;
        seen.add(key);
        optsForSlot.push({
          make: mk,
          model: String(candRow.model),
          qty: Math.max(1, r.qty || 1),
          cost: changedRow * 100 + changedMake * 10
        });
      };
      const curRes = !r.custom && !r.customMake ? resolveBankUnit(r, { phase: targetPhase }) : null;
      if (curRes && curRes.ok && curRes.row && (!targetPhase || numOf(curRes.row.phase) === targetPhase)) {
        addOpt(r.make, curRes.row, 0, 0);
      }
      const pickAtKw = (mk, changedMake) => {
        const cands = bankModelRows(mk).filter((c) =>
          Math.abs((numOf(c.kw) || 0) - wantKw) <= 0.05 && (!targetPhase || numOf(c.phase) === targetPhase)
        );
        const rank = (c) => (c.invType === 'String' ? 2 : 0) + (c.hybrid === 'No' ? 2 : 0) +
          (!/\bMV\b/i.test(String(c.model)) ? 1 : 0) + (numOf(c.mppt) || 0) * 0.01;
        cands.sort((a, b) => rank(b) - rank(a));
        cands.slice(0, 3).forEach((c) => addOpt(mk, c, 1, changedMake));
      };
      if (origMake) pickAtKw(origMake, 0);
      if (primaryMake && primaryMake !== origMake) pickAtKw(primaryMake, 1);
      makes.filter((m) => m !== origMake && m !== primaryMake).forEach((m) => pickAtKw(m, 2));
      optsForSlot.sort((a, b) => a.cost - b.cost);
      return optsForSlot.slice(0, 6);
    }) : null;

    const trySameWattageRepair = (evalOpts) => {
      if (!slotPools || slotPools.some((p) => !p.length)) return null;
      const combos = [];
      if (slotPools.length <= 3) {
        const collect = (depth, acc, cost) => {
          if (depth === slotPools.length) {
            if (cost > 0) combos.push({ rows: acc.slice(), cost });
            return;
          }
          const pool = slotPools[depth];
          for (let j = 0; j < pool.length; j += 1) {
            acc.push({ make: pool[j].make, model: pool[j].model, qty: pool[j].qty });
            collect(depth + 1, acc, cost + pool[j].cost);
            acc.pop();
          }
        };
        collect(0, [], 0);
      } else {
        let beam = [{ rows: [], cost: 0 }];
        for (let d = 0; d < slotPools.length; d += 1) {
          const next = [];
          const pool = slotPools[d];
          for (let b = 0; b < beam.length; b += 1) {
            for (let j = 0; j < pool.length; j += 1) {
              next.push({
                rows: beam[b].rows.concat([{ make: pool[j].make, model: pool[j].model, qty: pool[j].qty }]),
                cost: beam[b].cost + pool[j].cost
              });
            }
          }
          next.sort((a, b) => a.cost - b.cost);
          beam = next.slice(0, 80);
        }
        beam.filter((c) => c.cost > 0).forEach((c) => combos.push(c));
      }
      combos.sort((a, b) => a.cost - b.cost);
      const limit = Math.min(combos.length, 60);
      for (let i = 0; i < limit; i += 1) {
        const candRows = combos[i].rows;
        const check = evalBankConfig(candRows, ctx, evalOpts);
        if (check.ok) {
          const label = candRows.map((r) => (r.qty > 1 ? r.qty + '× ' : '') + r.model).join(' + ');
          const extraNote = fixNoteFromState(check.st, ctx);
          const keepMsg = 'keeps your unit wattages';
          return {
            kind: 'bank',
            rows: candRows,
            preserveMode: bankMode() === 'manual',
            sameWattage: true,
            totalKw: check.plan.totalKw,
            ratio: check.ratio,
            phase: check.plan.phase,
            summary: label + ' (' + check.plan.totalKw + ' kW · DC/AC ' + check.ratio.toFixed(2) + ')',
            note: extraNote ? (keepMsg + ' · ' + extraNote) : keepMsg
          };
        }
      }
      return null;
    };

    /* 1. Try keeping healthy same-phase rows and fixing only broken/mismatched ones. */
    const cleanRows = curRows.map((r) => {
      const mk = makes.includes(r.make) ? r.make : primaryMake;
      return { make: mk, model: r.model, qty: Math.max(1, r.qty || 1) };
    });
    const attemptSpecs = [];
    if (curRows.length >= 2) {
      let healthySum = 0;
      const repaired = curRows.map((r) => {
        const res = resolveBankUnit(r, { phase: targetPhase });
        if (res.ok && res.row && (!targetPhase || numOf(res.row.phase) === targetPhase)) {
          healthySum += (numOf(res.row.kw) || 0) * Math.max(1, r.qty || 1);
          return Object.assign({}, sanitizeBankRow(r), { pinned: true });
        }
        return { make: makes.includes(r.make) ? r.make : primaryMake, model: '', qty: Math.max(1, r.qty || 1) };
      });
      if (repaired.some((r) => r.pinned) && repaired.some((r) => !r.pinned) && healthySum <= (ctx.targetKw || 0) * 1.2) {
        attemptSpecs.push({ rows: repaired, autoOpts: { preservePinned: true } });
      }
    }
    /* 2. Full re-solve preserving row count (2+ rows), then 2/3/4-unit in primaryMake. */
    if (cleanRows.length >= 2) attemptSpecs.push({ rows: cleanRows, autoOpts: { resetPins: true } });
    if (primaryMake) {
      attemptSpecs.push({ rows: [{ make: primaryMake, model: '', qty: 1 }, { make: primaryMake, model: '', qty: 1 }], autoOpts: { resetPins: true } });
      if (ctx.targetKw >= 15) {
        attemptSpecs.push({
          rows: [
            { make: primaryMake, model: '', qty: 1 },
            { make: primaryMake, model: '', qty: 1 },
            { make: primaryMake, model: '', qty: 1 }
          ],
          autoOpts: { resetPins: true }
        });
      }
      if (ctx.targetKw >= 180) {
        attemptSpecs.push({
          rows: [
            { make: primaryMake, model: '', qty: 1 },
            { make: primaryMake, model: '', qty: 1 },
            { make: primaryMake, model: '', qty: 1 },
            { make: primaryMake, model: '', qty: 1 }
          ],
          autoOpts: { resetPins: true }
        });
      }
    }
    /* 3. Other catalogue makes if primaryMake lacked a valid bank configuration. */
    makes.filter((m) => m !== primaryMake).forEach((m) => {
      attemptSpecs.push({ rows: [{ make: m, model: '', qty: 1 }, { make: m, model: '', qty: 1 }], autoOpts: { resetPins: true } });
      if (ctx.targetKw >= 40) {
        attemptSpecs.push({
          rows: [
            { make: m, model: '', qty: 1 },
            { make: m, model: '', qty: 1 },
            { make: m, model: '', qty: 1 }
          ],
          autoOpts: { resetPins: true }
        });
      }
    });

    const singlePool = [];
    [primaryMake].concat(makes.filter((m) => m !== primaryMake)).filter(Boolean).forEach((m) => {
      bankCandidates(m, targetPhase).concat(bankCandidates(m, 0)).forEach((r) => {
        if (!singlePool.some((x) => x.make === m && x.row.model === r.model)) {
          singlePool.push({ make: m, row: r });
        }
      });
    });

    const tryFix = (evalOpts) => {
      const sameKwFix = trySameWattageRepair(evalOpts);
      if (sameKwFix) return sameKwFix;
      for (let i = 0; i < attemptSpecs.length; i += 1) {
        const solved = bankAutoSolve(
          attemptSpecs[i].rows,
          ctx.targetKw,
          Object.assign({}, attemptSpecs[i].autoOpts, { evalOpts })
        );
        const rows = solved.map((r) => {
          const c = sanitizeBankRow(r);
          if (c) delete c.pinned;
          return c;
        }).filter(Boolean);
        const check = evalBankConfig(rows, ctx, evalOpts);
        if (check.ok) {
          const label = rows.map((r) => (r.qty > 1 ? r.qty + '× ' : '') + r.model).join(' + ');
          return {
            kind: 'bank',
            rows,
            totalKw: check.plan.totalKw,
            ratio: check.ratio,
            phase: check.plan.phase,
            summary: label + ' (' + check.plan.totalKw + ' kW · DC/AC ' + check.ratio.toFixed(2) + ')',
            note: fixNoteFromState(check.st, ctx)
          };
        }
      }
      let bestSingle = null, bestSingleScore = Infinity;
      singlePool.forEach((cand) => {
        const check = evalSingleInverter(cand.make, cand.row, ctx, evalOpts);
        if (!check.ok) return;
        const phaseBad = targetPhase && numOf(cand.row.phase) !== targetPhase ? 1 : 0;
        const makeBad = cand.make !== primaryMake ? 1 : 0;
        const sc = makeBad * 1000 + phaseBad * 100 + Math.abs(check.kw - ctx.targetKw) * 10 + Math.abs(check.ratio - 1);
        if (sc < bestSingleScore) {
          bestSingleScore = sc;
          bestSingle = {
            kind: 'single',
            make: cand.make,
            model: String(cand.row.model),
            row: cand.row,
            kw: check.kw,
            ratio: check.ratio,
            phase: check.phase,
            summary: 'Single ' + cand.make + ' ' + cand.row.model + ' (' + check.kw + ' kW · DC/AC ' + check.ratio.toFixed(2) + ')',
            note: fixNoteFromState(check.st, ctx)
          };
        }
      });
      return bestSingle;
    };

    const optMode = String((ctx.base && ctx.base.optimizerSystem) || 'none').toLowerCase();
    const optName = String((ctx.base && ctx.base.optimizerModel) || '');
    const optRow = (optMode === 'manual' && optName)
      ? (optimizerRows().find((r) => String(r.model) === optName) || null) : null;
    const manualUnderRated = !!(optRow && numOf(optRow.ratedW) > 0 && ctx.watt > numOf(optRow.ratedW));

    const strict = manualUnderRated ? null : tryFix({});
    if (strict) return strict;
    if (optMode === 'auto' || optMode === 'manual') {
      const withOptBypass = tryFix({ allowOptimizerMismatch: true });
      if (withOptBypass) return withOptBypass;
    }
    return tryFix({ allowOptimizerMismatch: true, allowMpptShort: true });
  }

  function runBatched(fn) {
    if (typeof root.__qsBatchUserPick === 'function') return root.__qsBatchUserPick(fn);
    return fn();
  }

  function applyBankSmartFix(fix) {
    if (!fix) return;
    runBatched(() => {
      const modeEl = $('inverterBankMode');
      if (modeEl && !fix.preserveMode) { modeEl.value = 'auto'; fire(modeEl); }
      if (fix.kind === 'bank') {
        const el = $('inverterBank');
        if (el) el.value = JSON.stringify(fix.rows);
        bankRender();
        fire(el);
        return;
      }
      if (fix.kind === 'single') {
        const countEl = $('inverterCount');
        const toggle = $('inverterMixed'), mixedSel = $('inverterMixedSelect');
        setValue('inverterMake', fix.make);
        setValue('inverterModel', fix.model);
        if (fix.row) applyModel('inverters', fix.row);
        if (countEl) { countEl.value = '1'; fire(countEl); }
        const bankEl = $('inverterBank');
        if (bankEl) bankEl.value = '';
        if (mixedSel) mixedSel.value = 'no';
        if (toggle) {
          toggle.checked = false;
          toggle.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    });
  }

  function bankSeedRow() {
    const make = bankBaseMake();
    const solved = bankAutoSolve([{ make, model: '', qty: 1 }], targetBankKw(), -1);
    if (solved[0] && solved[0].model) return solved[0];
    const rows = bankModelRows(make);
    const single = $('inverterModel') ? $('inverterModel').value : '';
    const typed = numOf($('inverterKw') ? $('inverterKw').value : '');
    let pick = rows.find((r) => String(r.model) === single) || null;
    if (!pick && rows.length) {
      pick = closestRow(rows, typed !== null ? typed : currentTarget(MODEL_OF.inverterModel), 'kw');
    }
    return { make, model: pick ? String(pick.model) : '', qty: 1 };
  }

  function bankStored() {
    const el = $('inverterBank');
    let raw;
    try { raw = JSON.parse((el && el.value) || '[]'); } catch (e) { raw = []; }
    if (!Array.isArray(raw)) raw = [];
    return raw.map(sanitizeBankRow).filter(Boolean);
  }

  function bankRowFromLine(line) {
    const makeSel = line.querySelector('.inverter-bank-make');
    const modelSel = line.querySelector('.inverter-bank-model');
    const makeCustom = line.querySelector('.inverter-bank-make-custom');
    const modelCustom = line.querySelector('.inverter-bank-model-custom');
    const kwInput = line.querySelector('.inverter-bank-kw');
    const phaseBtn = line.querySelector('.inverter-bank-phase');
    const qtyInput = line.querySelector('.inverter-bank-qty');
    const customMake = !!(makeSel && makeSel.selectedOptions[0] && makeSel.selectedOptions[0].hasAttribute('data-custom'));
    const customModel = customMake || !!(modelSel && modelSel.selectedOptions[0] && modelSel.selectedOptions[0].hasAttribute('data-custom'));
    const make = customMake
      ? (makeCustom ? makeCustom.value.trim() : '') || (makeSel ? makeSel.value.trim() : '')
      : (makeSel ? makeSel.value.trim() : '');
    const model = customModel
      ? (modelCustom ? modelCustom.value.trim() : '') || (modelSel ? modelSel.value.trim() : '')
      : (modelSel ? modelSel.value.trim() : '');
    const out = {
      make: make || (customMake ? 'Custom' : ''),
      model,
      qty: Math.max(1, Math.round(numOf(qtyInput && qtyInput.value) || 1))
    };
    if (line.dataset.pinned === '1') out.pinned = true;
    if (customModel) out.custom = true;
    if (customMake) out.customMake = true;
    if (customModel && kwInput && kwInput.value.trim() !== '') {
      const k = numOf(kwInput.value);
      if (k !== null && k > 0) out.kw = cleanKw(k);
    } else if (customModel) {
      const parsed = parseRatingInput('inverters', model);
      if (parsed !== null && parsed > 0) out.kw = cleanKw(parsed);
    }
    if (customModel && phaseBtn && (phaseBtn.dataset.phase === '1' || phaseBtn.dataset.phase === '3')) {
      const explicitPhase = line.dataset.phaseSet === '1';
      if (explicitPhase) out.phase = Number(phaseBtn.dataset.phase);
    }
    if (customModel) {
      const specVal = (cls) => {
        const el = line.querySelector('.' + cls);
        return el ? el.value.trim() : '';
      };
      const mppt = numOf(specVal('inverter-bank-mppt'));
      if (mppt !== null && mppt > 0) out.mppt = Math.round(mppt);
      const maxDcKw = numOf(specVal('inverter-bank-maxdc'));
      if (maxDcKw !== null && maxDcKw > 0) out.maxDcKw = cleanKw(maxDcKw);
      const vmaxDc = numOf(specVal('inverter-bank-vmax'));
      if (vmaxDc !== null && vmaxDc > 0) out.vmaxDc = Math.round(vmaxDc);
      const mpptMin = numOf(specVal('inverter-bank-mpptmin'));
      if (mpptMin !== null && mpptMin > 0) out.mpptMin = Math.round(mpptMin);
      const mpptMax = numOf(specVal('inverter-bank-mpptmax'));
      if (mpptMax !== null && mpptMax > 0) out.mpptMax = Math.round(mpptMax);
      const isc = specVal('inverter-bank-isc');
      if (isc !== '') out.maxIscA = isc;
      const eff = numOf(specVal('inverter-bank-eff'));
      if (eff !== null && eff > 0) out.efficiency = Math.round(eff * 100) / 100;
    }
    return sanitizeBankRow(out);
  }

  function bankReadDom(opts) {
    const host = $('inverterBankEditor');
    if (!host) return [];
    const includeDraft = !!(opts && opts.includeDraft);
    return [...host.querySelectorAll('.inverter-bank-row')].map(bankRowFromLine).filter((r) => {
      if (!r) return false;
      if (includeDraft) return true;
      return (r.make && r.model) || (r.custom && r.kw > 0);
    });
  }

  function bankCommit(opts) {
    const el = $('inverterBank');
    if (!el) return;
    const clean = bankReadDom();
    el.value = clean.length ? JSON.stringify(clean) : '';
    bankSummary();
    if (!opts || opts.fire !== false) fire(el);
  }

  function bankFillModels(modelSel, make, want, rowObj) {
    const rows = bankModelRows(make);
    const opts = rows.map((r) => new Option(
      String(r.model) + (r.kw != null && r.kw !== '' ? ' · ' + r.kw + ' kW' : ''), String(r.model)));
    const isCustomMode = !!(rowObj && (rowObj.custom || rowObj.customMake));
    const draft = isCustomMode ? String((rowObj && rowObj.model) || want || '') : '';
    const manual = new Option('Custom…', draft);
    manual.setAttribute('data-custom', '');
    if (isCustomMode || !rows.length) {
      modelSel.replaceChildren(...opts, manual);
      manual.value = draft;
      manual.selected = true;
      return;
    }
    modelSel.replaceChildren(...opts, manual);
    if (want && rows.some((r) => String(r.model) === want)) {
      modelSel.value = want;
    } else if (want && !rows.some((r) => String(r.model) === want) && rowObj && rowObj.custom) {
      manual.value = want;
      manual.selected = true;
    } else if (want) {
      const missingOpt = new Option(want + ' (not in catalogue)', want);
      modelSel.insertBefore(missingOpt, manual);
      modelSel.value = want;
    } else if (rows.length) {
      const fallback = closestRow(rows, currentTarget(MODEL_OF.inverterModel), 'kw');
      modelSel.value = fallback ? String(fallback.model) : String(rows[0].model);
    } else {
      manual.selected = true;
    }
  }

  function bankSyncChip(line, row) {
    const chip = line && line.querySelector('.bank-custom-chip');
    const modelSel = line && line.querySelector('.inverter-bank-model');
    const manualOpt = modelSel && modelSel.querySelector('option[data-custom]');
    const applyBtn = line && line.querySelector('.bank-row-apply');
    const isCustomMake = !!(row && row.customMake);
    if (!chip) return null;
    const res = resolveBankUnit(row, { phase: targetBankKw() > 10 ? 3 : 0 });
    if (res.ok && res.row) {
      const d = res.row;
      if (res.matchedExcel) {
        chip.dataset.kind = 'excel';
        chip.textContent = 'Excel: ' + d.model + ' · ' + d.kw + ' kW · ' + d.phase + '-ph · ' +
          (d.mppt || 1) + ' MPPT' + (d.vmaxDc ? ' · ' + d.vmaxDc + ' V' : '') +
          (d.maxDcKw ? ' · Max DC ' + d.maxDcKw + ' kW' : '');
      } else {
        chip.dataset.kind = 'custom';
        chip.textContent = 'Custom unit · ' + d.kw + ' kW · ' + d.phase + '-ph' +
          (d.mppt ? ' · ' + d.mppt + ' MPPT' : '') + (row.pinned && bankMode() === 'auto' ? ' · Pinned' : '');
      }
      const canPromote = !isCustomMake && !!res.matchedExcel && !res.isCustom && !!d.model;
      if (manualOpt) {
        manualOpt.dataset.matchedModel = canPromote
          ? (String(d.model) + (d.kw != null && d.kw !== '' ? ' · ' + d.kw + ' kW' : '')) : '';
        manualOpt.dataset.matchedRawModel = canPromote ? String(d.model) : '';
      }
      if (applyBtn) {
        applyBtn.hidden = !canPromote;
        applyBtn.textContent = canPromote ? ('Use ' + d.model) : '';
        applyBtn.dataset.model = canPromote ? String(d.model) : '';
      }
      return canPromote ? String(d.model) : null;
    }
    chip.dataset.kind = 'empty';
    chip.textContent = 'Type kW (e.g. 10kw) or custom model + kW';
    if (manualOpt) {
      manualOpt.dataset.matchedModel = '';
      manualOpt.dataset.matchedRawModel = '';
    }
    if (applyBtn) {
      applyBtn.hidden = true;
      applyBtn.textContent = '';
      applyBtn.dataset.model = '';
    }
    return null;
  }

  function bankSyncCompanionDom(solved, skipIdx) {
    const host = $('inverterBankEditor');
    if (!host || !Array.isArray(solved)) return;
    const lines = [...host.querySelectorAll('.inverter-bank-row')];
    lines.forEach((line, idx) => {
      if (idx === skipIdx || !solved[idx]) return;
      const r = solved[idx];
      if (r.custom || r.customMake) return;
      const makeSel = line.querySelector('.inverter-bank-make');
      const modelSel = line.querySelector('.inverter-bank-model');
      const qtyInput = line.querySelector('.inverter-bank-qty');
      const decBtn = line.querySelector('.bank-qty-dec');
      if (makeSel && [...makeSel.options].some((o) => !o.hasAttribute('data-custom') && o.value === r.make)) {
        makeSel.value = r.make;
      }
      if (modelSel) bankFillModels(modelSel, makeSel ? makeSel.value : r.make, r.model, r);
      if (qtyInput) qtyInput.value = String(r.qty || 1);
      if (decBtn) decBtn.disabled = (r.qty || 1) <= 1;
      line.dataset.pinned = r.pinned ? '1' : '0';
      line.classList.toggle('is-pinned', bankMode() === 'auto' && !!r.pinned);
      if (makeSel) makeSel.dispatchEvent(new Event('qs:sync'));
      if (modelSel) modelSel.dispatchEvent(new Event('qs:sync'));
    });
  }

  function syncBankModeUI(plan) {
    const autoBtn = $('inverterBankModeAuto'), manBtn = $('inverterBankModeManual'), line = $('inverterBankTarget');
    const mode = bankMode();
    if (autoBtn) { autoBtn.classList.toggle('is-active', mode === 'auto'); autoBtn.setAttribute('aria-pressed', String(mode === 'auto')); }
    if (manBtn) { manBtn.classList.toggle('is-active', mode === 'manual'); manBtn.setAttribute('aria-pressed', String(mode === 'manual')); }
    if (line) {
      line.dataset.mode = mode;
      const target = targetBankKw();
      if (mode === 'auto') {
        line.textContent = (plan && plan.ok)
          ? 'Auto mode · Target ' + target + ' kW · Selected ' + plan.totalKw + ' kW (' + (plan.phase ? plan.phase + '-phase' : 'mixed phase') + ')'
          : 'Auto mode · Target ' + target + ' kW · Auto-matches units & phase';
      } else {
        line.textContent = (plan && plan.ok)
          ? 'Manual mode · Target ' + target + ' kW · Selected ' + plan.totalKw + ' kW (' + (plan.phase ? plan.phase + '-phase' : 'mixed phase') + ')'
          : 'Manual mode · Target ' + target + ' kW · Pick any model & quantity freely';
      }
    }
  }

  let bankRendering = false;

  function bankRender(renderOpts) {
    const host = $('inverterBankEditor');
    if (!host) return;
    const ro = renderOpts || {};
    const makes = bankMakeList();
    const rows = bankStored();
    const list = rows.length ? rows : (($('inverterMixed') || {}).checked ? [bankSeedRow()] : []);
    const built = list.map((row, i) => {
      const line = document.createElement('div');
      const isCustomMake = !!(row.customMake || (row.custom && row.make && !makes.includes(row.make)));
      const isCustomModel = !!(isCustomMake || row.custom);
      const isPinned = bankMode() === 'auto' && !!row.pinned;
      line.className = 'inverter-bank-row' + (isCustomModel ? ' has-custom' : '') + (isPinned ? ' is-pinned' : '');
      line.dataset.pinned = row.pinned ? '1' : '0';

      const makeSel = document.createElement('select');
      makeSel.className = 'inverter-bank-make';
      makeSel.setAttribute('aria-label', 'Unit ' + (i + 1) + ' make');
      const manualMakeOpt = new Option('Custom…', isCustomMake ? (row.make || '') : '');
      manualMakeOpt.setAttribute('data-custom', '');
      makeSel.replaceChildren(...makes.map((m) => new Option(m, m)), manualMakeOpt);
      if (!isCustomMake && makes.includes(row.make)) makeSel.value = row.make;
      else if (isCustomMake) manualMakeOpt.selected = true;
      else if (makes.length) makeSel.value = makes[0];

      const modelSel = document.createElement('select');
      modelSel.className = 'inverter-bank-model';
      modelSel.setAttribute('aria-label', 'Unit ' + (i + 1) + ' model');
      bankFillModels(modelSel, makeSel.value, row.model, Object.assign({}, row, { custom: isCustomModel, customMake: isCustomMake }));

      const qtyWrap = document.createElement('div');
      qtyWrap.className = 'bank-qty-stepper';
      const dec = document.createElement('button');
      dec.type = 'button';
      dec.className = 'bank-qty-btn bank-qty-dec';
      dec.textContent = '−';
      dec.setAttribute('aria-label', 'Decrease unit ' + (i + 1) + ' quantity');
      const qty = document.createElement('input');
      qty.type = 'number'; qty.min = '1'; qty.step = '1';
      qty.value = String(row.qty || 1);
      qty.className = 'inverter-bank-qty';
      qty.setAttribute('aria-label', 'Unit ' + (i + 1) + ' quantity');
      const inc = document.createElement('button');
      inc.type = 'button';
      inc.className = 'bank-qty-btn bank-qty-inc';
      inc.textContent = '+';
      inc.setAttribute('aria-label', 'Increase unit ' + (i + 1) + ' quantity');
      const syncDecState = () => {
        const v = Math.max(1, Math.round(numOf(qty.value) || 1));
        dec.disabled = v <= 1;
      };
      syncDecState();
      qtyWrap.append(dec, qty, inc);

      const remove = document.createElement('button');
      remove.type = 'button'; remove.className = 'link-btn inverter-bank-remove';
      remove.innerHTML = '<svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7"/></svg>';
      remove.setAttribute('aria-label', 'Remove unit ' + (i + 1));

      line.append(makeSel, modelSel, qtyWrap, remove);

      if (isCustomModel) {
        const panel = document.createElement('div');
        panel.className = 'bank-custom-panel';
        const grid = document.createElement('div');
        grid.className = 'bank-custom-grid';

        if (isCustomMake) {
          const makeInput = document.createElement('input');
          makeInput.type = 'text';
          makeInput.className = 'inverter-bank-make-custom';
          makeInput.placeholder = 'Make (e.g. Deye, Solis)';
          makeInput.setAttribute('aria-label', 'Unit ' + (i + 1) + ' custom make');
          makeInput.autocomplete = 'off';
          makeInput.spellcheck = false;
          makeInput.value = row.make && row.make !== 'Custom' ? row.make : '';
          grid.append(makeInput);
        }

        const modelInput = document.createElement('input');
        modelInput.type = 'text';
        modelInput.className = 'inverter-bank-model-custom';
        modelInput.placeholder = 'e.g. 10kw or model';
        modelInput.setAttribute('aria-label', 'Unit ' + (i + 1) + ' custom model or kW');
        modelInput.autocomplete = 'off';
        modelInput.spellcheck = false;
        modelInput.value = row.model || '';
        grid.append(modelInput);

        const kwWrap = document.createElement('div');
        kwWrap.className = 'bank-custom-kw-wrap';
        const kwInput = document.createElement('input');
        kwInput.type = 'number';
        kwInput.min = '0.1';
        kwInput.step = '0.1';
        kwInput.className = 'inverter-bank-kw';
        kwInput.placeholder = '0';
        kwInput.setAttribute('aria-label', 'Unit ' + (i + 1) + ' kW rating');
        const resolvedInit = resolveBankUnit(row, { phase: targetBankKw() > 10 ? 3 : 0 });
        const initKw = row.kw > 0 ? row.kw : (resolvedInit.ok && resolvedInit.row ? resolvedInit.row.kw : '');
        kwInput.value = initKw ? String(initKw) : '';
        const kwUnit = document.createElement('span');
        kwUnit.textContent = 'kW';
        kwWrap.append(kwInput, kwUnit);
        grid.append(kwWrap);

        const inferredPhase = row.phase === 1 || row.phase === 3
          ? row.phase
          : (resolvedInit.ok && resolvedInit.row && numOf(resolvedInit.row.phase) > 0
            ? numOf(resolvedInit.row.phase)
            : (targetBankKw() >= 6 ? 3 : 1));
        if (row.phase === 1 || row.phase === 3) line.dataset.phaseSet = '1';
        const phaseBtn = document.createElement('button');
        phaseBtn.type = 'button';
        phaseBtn.className = 'inverter-bank-phase';
        phaseBtn.dataset.phase = String(inferredPhase);
        phaseBtn.textContent = inferredPhase + '-ph';
        phaseBtn.title = 'Toggle single / three phase';
        phaseBtn.setAttribute('aria-label', 'Unit ' + (i + 1) + ' phase (' + inferredPhase + '-phase)');
        grid.append(phaseBtn);

        const hasSpecs = !!(row.mppt || row.maxDcKw || row.vmaxDc || row.mpptMin || row.mpptMax || row.maxIscA || row.efficiency);
        const specsBtn = document.createElement('button');
        specsBtn.type = 'button';
        specsBtn.className = 'bank-custom-specs-btn';
        specsBtn.setAttribute('aria-expanded', String(hasSpecs));
        specsBtn.textContent = hasSpecs ? 'Specs ▾' : 'Specs ▸';
        grid.append(specsBtn);

        const specsBox = document.createElement('div');
        specsBox.className = 'bank-custom-specs';
        specsBox.hidden = !hasSpecs;
        [
          ['MPPT', 'inverter-bank-mppt', 'number', '1', row.mppt, '2'],
          ['Max DC kW', 'inverter-bank-maxdc', 'number', '0.1', row.maxDcKw, '15'],
          ['Vmax (V)', 'inverter-bank-vmax', 'number', '1', row.vmaxDc, '1100'],
          ['MPPT Min', 'inverter-bank-mpptmin', 'number', '1', row.mpptMin, '160'],
          ['MPPT Max', 'inverter-bank-mpptmax', 'number', '1', row.mpptMax, '1000'],
          ['Max Isc (A)', 'inverter-bank-isc', 'text', '', row.maxIscA, '40'],
          ['Eff (%)', 'inverter-bank-eff', 'number', '0.1', row.efficiency, '98.5']
        ].forEach(([lbl, cls, type, step, val, ph]) => {
          const wrap = document.createElement('label');
          wrap.className = 'bank-spec-item';
          const span = document.createElement('span');
          span.textContent = lbl;
          const inp = document.createElement('input');
          inp.type = type;
          if (step) inp.step = step;
          if (type === 'number') inp.min = '0';
          inp.className = cls;
          inp.placeholder = ph;
          inp.value = val != null && val !== '' ? String(val) : '';
          wrap.append(span, inp);
          specsBox.append(wrap);
        });

        const foot = document.createElement('div');
        foot.className = 'bank-custom-foot';
        const chip = document.createElement('span');
        chip.className = 'bank-custom-chip';
        const applyBtn = document.createElement('button');
        applyBtn.type = 'button';
        applyBtn.className = 'bank-row-apply';
        applyBtn.hidden = true;
        foot.append(chip, applyBtn);
        if (isPinned) {
          const unpin = document.createElement('button');
          unpin.type = 'button';
          unpin.className = 'bank-row-unpin';
          unpin.textContent = 'Unpin';
          unpin.addEventListener('click', () => runBatched(() => {
            const cur = bankReadDom({ includeDraft: true });
            if (cur[i]) delete cur[i].pinned;
            const solved = bankAutoSolve(cur, targetBankKw(), { preservePinned: true });
            const el = $('inverterBank');
            if (el) el.value = JSON.stringify(solved);
            bankRender();
            fire(el);
          }));
          foot.append(unpin);
        }

        panel.append(grid, specsBox, foot);
        line.append(panel);
        bankSyncChip(line, row);

        const promoteMatchedModel = (rawModel) => runBatched(() => {
          if (!rawModel || bankRendering || !line.isConnected) return;
          const cur = bankReadDom({ includeDraft: true });
          const prev = cur[i] || { make: makeSel.value, qty: 1 };
          const nextRow = {
            make: prev.make || makeSel.value,
            model: String(rawModel),
            qty: Math.max(1, prev.qty || 1)
          };
          cur[i] = nextRow;
          delete line.dataset.phaseSet;
          const el = $('inverterBank');
          if (bankMode() === 'auto') {
            nextRow.pinned = true;
            const solved = cur.length > 1
              ? bankAutoSolve(cur, targetBankKw(), { preservePinned: true, editIdx: i, pinEdit: true })
              : cur;
            if (el) el.value = JSON.stringify(solved);
          } else if (el) {
            el.value = cur.length ? JSON.stringify(cur) : '';
          }
          bankRender();
          fire(el);
        });

        applyBtn.addEventListener('click', () => {
          const m = applyBtn.dataset.model;
          if (m) promoteMatchedModel(m);
        });

        const applyCustomLive = (fromKwInput) => {
          if (bankRendering || !line.isConnected) return;
          if (!fromKwInput && modelInput) {
            const parsed = parseRatingInput('inverters', modelInput.value);
            if (parsed !== null) {
              const cleanVal = String(cleanKw(parsed));
              kwInput.value = cleanVal;
              kwInput.dataset.autoFromModel = cleanVal;
            } else if (modelInput.value.trim() === '' && kwInput.dataset.autoFromModel && kwInput.value === kwInput.dataset.autoFromModel) {
              kwInput.value = '';
              delete kwInput.dataset.autoFromModel;
            }
          } else if (fromKwInput) {
            delete kwInput.dataset.autoFromModel;
          }
          const manualOpt = modelSel.querySelector('option[data-custom]');
          if (manualOpt) {
            manualOpt.value = (modelInput && modelInput.value.trim()) || (kwInput.value.trim() ? kwInput.value.trim() + ' kW' : '');
            manualOpt.selected = true;
          }
          const makeManualOpt = makeSel.querySelector('option[data-custom]');
          if (isCustomMake && makeManualOpt) {
            const mkInput = line.querySelector('.inverter-bank-make-custom');
            makeManualOpt.value = (mkInput && mkInput.value.trim()) || 'Custom';
            makeManualOpt.selected = true;
          }
          const currentRow = bankRowFromLine(line);
          const hasValidKw = !!(currentRow && ((currentRow.kw > 0) || resolveBankUnit(currentRow).ok));
          if (bankMode() === 'auto' && hasValidKw) {
            line.dataset.pinned = '1';
            line.classList.add('is-pinned');
            if (currentRow) currentRow.pinned = true;
          }
          bankSyncChip(line, currentRow || row);
          makeSel.dispatchEvent(new Event('qs:sync'));
          modelSel.dispatchEvent(new Event('qs:sync'));

          const el = $('inverterBank');
          if (bankMode() === 'auto' && hasValidKw) {
            const allRows = bankReadDom({ includeDraft: true });
            allRows[i] = currentRow;
            if (allRows.length > 1) {
              const solved = bankAutoSolve(allRows, targetBankKw(), { preservePinned: true, editIdx: i, pinEdit: true });
              bankSyncCompanionDom(solved, i);
              if (el) el.value = JSON.stringify(solved);
              bankSummary();
              fire(el);
              return;
            }
          }
          if (el) {
            const clean = bankReadDom();
            el.value = clean.length ? JSON.stringify(clean) : '';
          }
          bankSummary();
          fire(el);
        };

        if (isCustomMake) {
          const mkInput = line.querySelector('.inverter-bank-make-custom');
          mkInput.addEventListener('input', () => applyCustomLive(false));
          mkInput.addEventListener('change', () => applyCustomLive(false));
        }
        const handleCustomEnter = (e) => {
          if (e.key !== 'Enter') return;
          const m = applyBtn.dataset.model;
          if (!m) return;
          e.preventDefault();
          promoteMatchedModel(m);
        };
        modelInput.addEventListener('input', () => applyCustomLive(false));
        modelInput.addEventListener('change', () => applyCustomLive(false));
        modelInput.addEventListener('keydown', handleCustomEnter);
        kwInput.addEventListener('input', () => applyCustomLive(true));
        kwInput.addEventListener('change', () => applyCustomLive(true));
        kwInput.addEventListener('keydown', handleCustomEnter);
        panel.addEventListener('focusout', (e) => {
          const next = e.relatedTarget;
          if (next && (line.contains(next) || (next.closest && next.closest('.qs-dd-menu')))) return;
          const m = applyBtn.dataset.model;
          if (!m) return;
          setTimeout(() => {
            if (bankRendering || !line.isConnected) return;
            const ae = document.activeElement;
            if (ae && (line.contains(ae) || (ae.closest && ae.closest('.qs-dd-menu')))) return;
            if (document.querySelector('.qs-dd-menu')) return;
            const latestModel = applyBtn.dataset.model;
            if (latestModel) promoteMatchedModel(latestModel);
          }, 0);
        });
        specsBox.querySelectorAll('input').forEach((inp) => {
          inp.addEventListener('input', () => applyCustomLive(true));
          inp.addEventListener('change', () => applyCustomLive(true));
        });
        phaseBtn.addEventListener('click', () => runBatched(() => {
          const nextP = phaseBtn.dataset.phase === '3' ? '1' : '3';
          phaseBtn.dataset.phase = nextP;
          phaseBtn.textContent = nextP + '-ph';
          phaseBtn.setAttribute('aria-label', 'Unit ' + (i + 1) + ' phase (' + nextP + '-phase)');
          line.dataset.phaseSet = '1';
          applyCustomLive(true);
        }));
        specsBtn.addEventListener('click', () => {
          specsBox.hidden = !specsBox.hidden;
          specsBtn.setAttribute('aria-expanded', String(!specsBox.hidden));
          specsBtn.textContent = specsBox.hidden ? 'Specs ▸' : 'Specs ▾';
        });
      } else if (isPinned) {
        const res = resolveBankUnit(row);
        const kwText = res.ok && res.row ? res.row.kw : '';
        const pinBar = document.createElement('div');
        pinBar.className = 'bank-row-pinbar';
        const badge = document.createElement('span');
        badge.className = 'bank-pin-badge';
        badge.textContent = 'Pinned' + (kwText ? ' at ' + kwText + ' kW' : '');
        const unpin = document.createElement('button');
        unpin.type = 'button';
        unpin.className = 'bank-row-unpin';
        unpin.textContent = 'Unpin';
        unpin.addEventListener('click', () => runBatched(() => {
          const cur = bankReadDom({ includeDraft: true });
          if (cur[i]) delete cur[i].pinned;
          const solved = bankAutoSolve(cur, targetBankKw(), { preservePinned: true });
          const el = $('inverterBank');
          if (el) el.value = JSON.stringify(solved);
          bankRender();
          fire(el);
        }));
        pinBar.append(badge, unpin);
        line.append(pinBar);
      }

      const stripRowCustom = (r) => {
        if (!r) return;
        delete r.custom;
        delete r.customMake;
        delete r.kw;
        delete r.phase;
        delete r.mppt;
        delete r.maxDcKw;
        delete r.vmaxDc;
        delete r.mpptMin;
        delete r.mpptMax;
        delete r.maxIscA;
        delete r.efficiency;
      };

      makeSel.addEventListener('change', (ev) => runBatched(() => {
        if (makeSel.selectedOptions[0] && makeSel.selectedOptions[0].hasAttribute('data-custom')) {
          const cur = bankReadDom({ includeDraft: true });
          cur[i] = Object.assign(cur[i] || { qty: 1 }, { make: '', model: '', custom: true, customMake: true });
          delete cur[i].pinned;
          const el = $('inverterBank');
          if (el) el.value = JSON.stringify(cur);
          bankRender({ focusRow: i, focusField: 'make' });
          bankSummary();
          return;
        }
        line.dataset.pinned = '0';
        delete line.dataset.phaseSet;
        bankFillModels(modelSel, makeSel.value, '', { custom: false, customMake: false });
        const current = bankReadDom({ includeDraft: true });
        if (current[i]) {
          stripRowCustom(current[i]);
          delete current[i].pinned;
        }
        const el = $('inverterBank');
        if (bankMode() === 'auto') {
          const solved = bankAutoSolve(current, targetBankKw(), { preservePinned: true, editIdx: i, pinEdit: false });
          if (el) el.value = JSON.stringify(solved);
        } else if (el) {
          el.value = current.length ? JSON.stringify(current) : '';
        }
        bankRender();
        fire(el);
      }));

      modelSel.addEventListener('change', (ev) => runBatched(() => {
        if (modelSel.selectedOptions[0] && modelSel.selectedOptions[0].hasAttribute('data-custom')) {
          const cur = bankReadDom({ includeDraft: true });
          const prev = cur[i] || { make: makeSel.value, qty: 1 };
          cur[i] = Object.assign({}, prev, {
            make: makeSel.value || prev.make,
            model: '',
            custom: true
          });
          delete cur[i].kw;
          delete cur[i].pinned;
          const el = $('inverterBank');
          if (el) el.value = JSON.stringify(cur);
          bankRender({ focusRow: i, focusField: 'model' });
          bankSummary();
          return;
        }
        line.dataset.pinned = bankMode() === 'auto' ? '1' : '0';
        delete line.dataset.phaseSet;
        const current = bankReadDom({ includeDraft: true });
        if (current[i]) stripRowCustom(current[i]);
        const el = $('inverterBank');
        if (bankMode() === 'auto') {
          if (current[i]) current[i].pinned = true;
          if (current.length > 1) {
            const solved = bankAutoSolve(current, targetBankKw(), { preservePinned: true, editIdx: i, pinEdit: true });
            if (el) el.value = JSON.stringify(solved);
            bankRender();
            fire(el);
            return;
          }
          if (el) el.value = JSON.stringify(current);
          bankRender();
          fire(el);
          return;
        }
        if (current[i]) delete current[i].pinned;
        if (el) el.value = current.length ? JSON.stringify(current) : '';
        bankRender();
        fire(el);
      }));

      dec.addEventListener('click', () => runBatched(() => {
        const cur = Math.max(1, Math.round(numOf(qty.value) || 1));
        if (cur <= 1) return;
        qty.value = String(cur - 1);
        syncDecState();
        qty.dispatchEvent(new Event('change', { bubbles: true }));
      }));
      inc.addEventListener('click', () => runBatched(() => {
        const cur = Math.max(1, Math.round(numOf(qty.value) || 1));
        qty.value = String(cur + 1);
        syncDecState();
        qty.dispatchEvent(new Event('change', { bubbles: true }));
      }));
      qty.addEventListener('input', syncDecState);
      qty.addEventListener('change', () => runBatched(() => {
        const cleanQty = Math.max(1, Math.round(numOf(qty.value) || 1));
        qty.value = String(cleanQty);
        syncDecState();
        if (bankMode() === 'auto') {
          line.dataset.pinned = '1';
          const current = bankReadDom({ includeDraft: true });
          if (current[i]) current[i].pinned = true;
          if (current.length > 1) {
            const solved = bankAutoSolve(current, targetBankKw(), { preservePinned: true, editIdx: i, pinEdit: true });
            const el = $('inverterBank');
            if (el) el.value = JSON.stringify(solved);
            bankRender();
            fire(el);
            return;
          }
          const el = $('inverterBank');
          if (el) el.value = JSON.stringify(current);
          bankRender();
          fire(el);
          return;
        }
        bankCommit();
      }));
      remove.addEventListener('click', () => runBatched(() => {
        line.remove();
        if (bankMode() === 'auto') {
          const remaining = bankReadDom({ includeDraft: true });
          const el = $('inverterBank');
          if (remaining.length) {
            const solved = bankAutoSolve(remaining, targetBankKw(), { preservePinned: true });
            if (el) el.value = JSON.stringify(solved);
            bankRender();
            fire(el);
          } else {
            if (el) el.value = '';
            bankRender();
            fire(el);
          }
          return;
        }
        bankCommit();
      }));
      return line;
    });
    bankRendering = true;
    try {
      host.replaceChildren(...built);
      if (!list.length) {
        const empty = document.createElement('div');
        empty.className = 'inverter-bank-empty';
        empty.textContent = makes.length
          ? 'No unit yet — use “Add another unit”.'
          : 'Sync the equipment catalogue to load inverter models.';
        host.append(empty);
      }
    } finally {
      bankRendering = false;
    }
    if (Number.isInteger(ro.focusRow) && ro.focusRow >= 0) {
      const targetRow = host.querySelectorAll('.inverter-bank-row')[ro.focusRow];
      const inp = targetRow && targetRow.querySelector(ro.focusField === 'make' ? '.inverter-bank-make-custom' : '.inverter-bank-model-custom');
      if (inp) inp.focus();
    }
    /* A seeded first row must reach the design too, not only the screen. */
    if (!rows.length && list.length) bankCommit();
    else bankSummary();
  }

  function renderBankLimits(note, plan, st) {
    if (!note) return;
    if (!plan || !plan.ok) {
      note.replaceChildren();
      return;
    }
    const fmtKw = (n) => String(Math.round(n * 100) / 100);
    const vMaxDisplay = plan.vmax > 0 ? plan.vmax + ' V' : ($('inverterVmaxDc') && $('inverterVmaxDc').value ? $('inverterVmaxDc').value + ' V*' : '—');
    const mpptMinVal = plan.mpptMin > 0 ? plan.mpptMin : ($('mpptMinV') ? numOf($('mpptMinV').value) : null);
    const mpptMaxVal = plan.mpptMax > 0 ? plan.mpptMax : ($('mpptMaxV') ? numOf($('mpptMaxV').value) : null);
    const mpptWinDisplay = mpptMinVal > 0 ? mpptMinVal + (mpptMaxVal > 0 ? '–' + mpptMaxVal : '') + (plan.mpptMin > 0 ? ' V' : ' V*') : '—';
    const maxIscDisplay = (st && st.ok && ((st.optimizer && st.optimizer.active && st.optimizer.ok) || (st.optimizerActive && st.optimizerOk)) && st.inverterMaxCurrentA !== null)
      ? st.inverterMaxCurrentA
      : plan.maxIscA;
    const items = [
      ['UNITS', String(plan.count)],
      ['TOTAL POWER', fmtKw(plan.totalKw) + ' kW'],
      ['MPPT INPUTS', String(plan.mpptTotal)],
      ['VMAX', vMaxDisplay],
      ['MPPT WINDOW', mpptWinDisplay],
      ['ISC LIMIT', maxIscDisplay !== null ? maxIscDisplay + ' A / MPPT' : '—']
    ];
    const label = document.createElement('span');
    label.className = 'bank-limits-label';
    label.textContent = 'STRICTEST SHARED LIMITS';
    const grid = document.createElement('div');
    grid.className = 'bank-limits-grid';
    items.forEach(([k, v]) => {
      const tile = document.createElement('div');
      tile.className = 'bank-limit-tile';
      const keyEl = document.createElement('span');
      keyEl.className = 'bank-limit-k';
      keyEl.textContent = k;
      const valEl = document.createElement('strong');
      valEl.className = 'bank-limit-v';
      valEl.textContent = v;
      tile.append(keyEl, valEl);
      grid.append(tile);
    });
    note.replaceChildren(label, grid);
  }

  function renderBankStatus(warn, status, message, offerFix) {
    if (!warn) return;
    warn.hidden = false;
    warn.dataset.status = status;
    const body = document.createElement('div');
    body.className = 'bank-status-body';
    const msg = document.createElement('p');
    msg.className = 'bank-status-msg';
    msg.textContent = message;
    body.append(msg);
    const fix = offerFix ? bankSmartFix() : null;
    if (fix) {
      const hint = document.createElement('p');
      hint.className = 'bank-status-fix';
      hint.textContent = 'Verified fix: ' + fix.summary + (fix.note ? ' (' + fix.note + ')' : '');
      body.append(hint);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'inverterBankFix';
      btn.className = 'bank-fix-btn';
      btn.textContent = 'Fix this';
      btn.addEventListener('click', () => applyBankSmartFix(fix));
      warn.replaceChildren(body, btn);
    } else {
      warn.replaceChildren(body);
    }
  }

  function bankSummary() {
    const note = $('inverterBankSummary'), warn = $('inverterBankWarning');
    if (!note) return;
    const bankVal = ($('inverterBank') || {}).value || '';
    const capVal = ($('capacity') || {}).value || '';
    const plan = (root.Engineering && typeof root.Engineering.inverterBankPlan === 'function')
      ? root.Engineering.inverterBankPlan({ inverterMixed: true, inverterBank: bankVal, capacity: capVal })
      : null;
    syncBankModeUI(plan);
    if (!plan) {
      renderBankLimits(note, null);
      if (warn) { warn.hidden = true; warn.replaceChildren(); warn.removeAttribute('data-status'); }
      return;
    }
    if (!plan.ok) {
      renderBankLimits(note, null);
      renderBankStatus(warn, 'error',
        'Not in the catalogue: ' + plan.missing.join(', ') +
        '. Pick a catalogue model, choose Custom… to enter a kW rating, or sync the catalogue.',
        true);
      return;
    }
    const ctx = bankBaseState();
    const targetKw = ctx.targetKw;
    const moduleCount = ctx.moduleCount;
    let st = null;
    try {
      if (root.Engineering && typeof root.Engineering.string === 'function' && moduleCount > 0) {
        const sObj = Object.assign({}, ctx.base, { inverterMixed: true, inverterBank: bankVal });
        st = root.Engineering.string(sObj, { moduleCount });
      }
    } catch (e) { st = null; }
    renderBankLimits(note, plan, st);
    if (!warn) return;
    if (plan.phases.length > 1) {
      renderBankStatus(warn, 'error',
        'Phase mismatch: mixes single-phase and three-phase units (' + plan.phases.join(' + ') +
        '-phase). One array feeds one grid point — use units of the same phase.',
        true);
      return;
    }
    if (st && st.ok) {
      if (st.impossible || st.overVoltage) {
        renderBankStatus(warn, 'error',
          'Over-voltage: cold string reaches ' + Math.round(st.vocColdString || st.vocColdPerModule) +
          ' V above bank Vmax (' + (plan.vmax || ctx.base.inverterVmaxDc) + ' V).', true);
        return;
      }
      if (st.belowMppt) {
        renderBankStatus(warn, 'error',
          'Low voltage: hot string (' + Math.round(st.vmpHotString) +
          ' V) drops below bank MPPT floor (' + (plan.mpptMin || ctx.base.mpptMinV) + ' V).', true);
        return;
      }
      if (st.perUnitOverloaded) {
        renderBankStatus(warn, 'error',
          st.inverterBank.unplaced + ' string(s) exceed unit DC power limit — add capacity or upsize units.', true);
        return;
      }
      if (st.iscOverload) {
        renderBankStatus(warn, 'error',
          'Current overload: MPPT short-circuit current (' + st.mpptCurrent.toFixed(1) +
          ' A) exceeds bank limit (' + st.inverterMaxCurrentA + ' A per MPPT).', true);
        return;
      }
    }
    if (plan.limitGaps.length) {
      renderBankStatus(warn, 'warn',
        plan.limitGaps.join(', ') +
        ' missing DC input limits in catalogue — verify voltage & MPPT limits on datasheet.', true);
      return;
    }
    if (st && st.ok && st.mpptShort) {
      renderBankStatus(warn, 'warn',
        st.strings + ' strings share ' + st.mpptCount +
        ' MPPT inputs (' + st.parallelStringsPerMppt + ' per input) — verify parallel string current.', true);
      return;
    }
    const ratio = (ctx.installedKwp > 0 && plan.totalKw > 0) ? (ctx.installedKwp / plan.totalKw) : 1;
    const customSuffix = plan.hasCustomUnits ? ' · custom limits use Specs / Design Basis' : '';
    if (targetKw > 0 && ratio > 1.35) {
      renderBankStatus(warn, 'error',
        'Undersized bank: ' + plan.totalKw + ' kW inverter for ' + targetKw +
        ' kW system (DC/AC ' + ratio.toFixed(2) + ' > 1.35). Add or upsize units.', true);
    } else if (targetKw > 0 && ratio < 0.75) {
      renderBankStatus(warn, 'warn',
        'Oversized bank: ' + plan.totalKw + ' kW inverter for ' + targetKw +
        ' kW system (DC/AC ' + ratio.toFixed(2) + ' < 0.75). Downsize units or switch to Auto.', true);
    } else if (targetKw > 0 && Math.abs(plan.totalKw - targetKw) > Math.max(1, targetKw * 0.12) && (ratio > 1.25 || ratio < 0.85)) {
      renderBankStatus(warn, 'warn',
        'Capacity mismatch: ' + plan.totalKw + ' kW inverter vs ' + targetKw +
        ' kW system (DC/AC ' + ratio.toFixed(2) + '). Adjust units or click Auto.', true);
    } else {
      renderBankStatus(warn, 'ok',
        (targetKw > 0)
          ? 'All OK — ' + plan.totalKw + ' kW bank fits ' + targetKw + ' kW system (' +
            plan.phase + '-phase, DC/AC ' + ratio.toFixed(2) + ', all limits pass' + customSuffix + ').'
          : 'All OK — ' + plan.totalKw + ' kW bank verified (' + plan.phase + '-phase, ' + plan.mpptTotal + ' MPPT inputs' + customSuffix + ').',
        false);
    }
  }

  /* The bank replaces the single-model controls: they stay in the DOM (so a
     saved proposal keeps its values) but cannot govern a mixed design. */
  function syncBankUI() {
    const toggle = $('inverterMixed'), mixedSel = $('inverterMixedSelect'), field = $('inverterBankField');
    if (!toggle || !field) return;
    const on = !!toggle.checked;
    if (mixedSel) {
      const want = on ? 'yes' : 'no';
      if (mixedSel.value !== want) mixedSel.value = want;
      mixedSel.dispatchEvent(new Event('qs:sync'));
    }
    field.hidden = !on;
    ['inverterKw', 'inverterMake', 'inverterModel', 'inverterCount'].forEach((id) => {
      const el = $(id);
      const host = el && el.closest('.field');
      if (host) host.hidden = on;
    });
    if (on) bankRender();
    else bankSummary();
  }

  function bankPromoteUnfocusedCustomRows() {
    const host = $('inverterBankEditor');
    const ae = document.activeElement;
    if (!host || document.querySelector('.qs-dd-menu')) return false;
    const allLines = [...host.querySelectorAll('.inverter-bank-row')];
    const rows = bankReadDom({ includeDraft: true });
    let changed = false;
    allLines.forEach((line, idx) => {
      if (!line.classList.contains('has-custom')) return;
      if (ae && line.contains(ae)) return;
      const applyBtn = line.querySelector('.bank-row-apply');
      const matched = applyBtn && !applyBtn.hidden && applyBtn.dataset.model;
      if (rows[idx] && matched) {
        const modelSel = line.querySelector('.inverter-bank-model');
        if (modelSel && [...modelSel.options].some((o) => !o.hasAttribute('data-custom') && o.value === String(matched))) {
          modelSel.value = String(matched);
        }
        line.classList.remove('has-custom');
        delete line.dataset.phaseSet;
        rows[idx] = {
          make: rows[idx].make,
          model: String(matched),
          qty: Math.max(1, rows[idx].qty || 1)
        };
        if (bankMode() === 'auto') rows[idx].pinned = true;
        changed = true;
      }
    });
    const el = $('inverterBank');
    if (changed && el) el.value = rows.length ? JSON.stringify(rows) : '';
    return changed;
  }

  function wireBank() {
    const toggle = $('inverterMixed'), mixedSel = $('inverterMixedSelect'), add = $('inverterBankAdd');
    const autoBtn = $('inverterBankModeAuto'), manBtn = $('inverterBankModeManual');
    const modeInput = $('inverterBankMode'), capEl = $('capacity');
    if (mixedSel && toggle && !mixedSel.dataset.wired) {
      mixedSel.dataset.wired = '1';
      mixedSel.addEventListener('change', () => {
        const want = mixedSel.value === 'yes';
        if (toggle.checked !== want) {
          toggle.checked = want;
          toggle.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          syncBankUI();
        }
      });
    }
    if (toggle && !toggle.dataset.wired) {
      toggle.dataset.wired = '1';
      /* Enabling multi inverters seeds the bank from whatever single inverter was
         selected, so the first design pass already matches the screen. */
      toggle.addEventListener('change', () => {
        if (toggle.checked && !bankStored().length) bankRender();
        syncBankUI();
      });
    }
    if (autoBtn && modeInput && !autoBtn.dataset.wired) {
      autoBtn.dataset.wired = '1';
      autoBtn.addEventListener('click', () => runBatched(() => {
        bankPromoteUnfocusedCustomRows();
        modeInput.value = 'auto';
        fire(modeInput);
        if (!$('inverterMixed') || !$('inverterMixed').checked) { syncBankModeUI(); return; }
        let keep = bankReadDom({ includeDraft: true });
        if (!keep.length) keep = [bankSeedRow()];
        const solved = bankAutoSolve(keep, targetBankKw(), -1);
        const el = $('inverterBank');
        if (el) el.value = JSON.stringify(solved);
        bankRender();
        fire(el);
      }));
    }
    if (manBtn && modeInput && !manBtn.dataset.wired) {
      manBtn.dataset.wired = '1';
      manBtn.addEventListener('click', () => runBatched(() => {
        const changed = bankPromoteUnfocusedCustomRows();
        modeInput.value = 'manual';
        fire(modeInput);
        bankRender();
        if (changed) fire($('inverterBank'));
      }));
    }
    if (capEl && !capEl.dataset.bankWired) {
      capEl.dataset.bankWired = '1';
      capEl.addEventListener('input', (e) => {
        if (!$('inverterMixed') || !$('inverterMixed').checked) return;
        if (e.isTrusted && bankMode() === 'auto') {
          let keep = bankReadDom({ includeDraft: true });
          if (!keep.length) keep = [bankSeedRow()];
          const solved = bankAutoSolve(keep, targetBankKw(), { preservePinned: true });
          const el = $('inverterBank');
          if (el) el.value = JSON.stringify(solved);
          bankRender();
          fire(el);
        } else {
          bankSummary();
        }
      });
    }
    if (add && !add.dataset.wired) {
      add.dataset.wired = '1';
      add.addEventListener('click', () => runBatched(() => {
        const host = $('inverterBankEditor');
        if (!host) return;
        const promoted = bankPromoteUnfocusedCustomRows();
        const keep = bankReadDom({ includeDraft: true });
        const el = $('inverterBank');
        if (bankMode() === 'auto') {
          const fallbackMake = bankBaseMake();
          const lastMake = keep.length && bankMakeList().includes(keep[keep.length - 1].make)
            ? keep[keep.length - 1].make : fallbackMake;
          keep.push({ make: lastMake, model: '', qty: 1 });
          const solved = bankAutoSolve(keep, targetBankKw(), { preservePinned: true });
          if (el) el.value = JSON.stringify(solved);
          bankRender();
          fire(el);
        } else {
          keep.push(bankSeedRow());
          if (el) el.value = JSON.stringify(keep);
          bankRender();
          if (promoted) fire(el);
        }
      }));
    }
    if (!root.__qsBankRenderSync) {
      root.__qsBankRenderSync = true;
      document.addEventListener('qs:rendered', () => {
        if ($('inverterMixed') && $('inverterMixed').checked) bankSummary();
      });
    }
  }

  /* ------------------------------------------------------------------ */
  /* Retained for older embedders: no local CRUD, no destructive migration. */
  function renderManager(container) {
    if (container) container.textContent = 'Equipment is managed in the connected Excel workbook. Save your changes there, then sync the catalogue.';
  }
  function legacyInfo() {
    const u = userRows();
    return { count: ['modules','inverters','structures','cables'].reduce((n, kind) => n + u[kind].length, 0) };
  }

  root.EquipmentStore = { cat, datasheetRow, resolveBankUnit, parseRatingInput, strictMinNum, save, refreshSelects, setValue, syncModels, wire, renderManager, legacyInfo, importCloud, cloudInfo, optimizerRows, refreshOptimizerSelect, syncOptimizerUI, syncBankUI, syncBankModeUI, bankRender, bankSmartFix, applyBankSmartFix, KEY, CLOUD_KEY };
})(typeof self !== 'undefined' ? self : this);
