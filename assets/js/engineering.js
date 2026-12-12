'use strict';
/* =====================================================================
   ENGINEERING DESIGN BASIS
   =====================================================================
   Proposal-stage screening using referenced methods and explicit design
   assumptions. This is not a complete standards-compliance calculation.
   Missing inputs return `ok:false` and a `missing` list for staff review;
   customer documents retain the shared proposal-stage qualification.

   Sources, all named at the point of use:
     IS 875 (Part 3):2015   wind load on the array and its attachments
     IS 3043:2018           earthing - electrode resistance and targets
     IS 732                 wiring - voltage drop limits on the AC side
     IS/IEC 60364-7-712,
     IEC 62548              PV array design - string voltage, currents
     IEC 62109-1            inverter DC input limits (Vmax, MPPT window)
     IEC 61215-2            module mechanical load (static load test)
     IEC/IS 62305 (+IS 2309) lightning risk parameters
     MNRE / UPNEDA rooftop
     technical specification 150 km/h structure, 60 kg/m² roof load,
                             roof-edge clearance, HDGI galvanising
   The financial module (finance.js) keeps working without this file: it
   falls back to its older clearance-factor estimate when Engineering is
   absent. Load order matters - this file must precede finance.js.
   ===================================================================== */
(function (root) {
  const DEG = Math.PI / 180;
  const G = 9.80665;                     // standard gravity, m/s²

  /* A blank input, not a zero. Zero is a real answer (0° tilt, 0 m cable);
     blank means nobody has told us yet. */
  const has = (v) => v !== '' && v !== null && v !== undefined && Number.isFinite(Number(v));
  const num = (v, d) => (has(v) ? Number(v) : d);

  /* =====================================================================
     1. WIND - IS 875 (Part 3):2015
     ===================================================================== */

  /* IS 875 (Part 3):2015 Table 2, terrain/height multipliers.
     The 2015 revision removes the old structure classes. Intermediate
     heights use linear interpolation; below 10 m the 10 m row applies.
     Beyond 500 m no extrapolated or clamped pressure is reported. */
  const K2_HEIGHTS = [10, 15, 20, 30, 50, 100, 150, 200, 250, 300, 350, 400, 450, 500];
  const K2 = {
    '1': [1.05, 1.09, 1.12, 1.15, 1.20, 1.26, 1.30, 1.32, 1.34, 1.35, 1.35, 1.35, 1.35, 1.35],
    '2': [1.00, 1.05, 1.07, 1.12, 1.17, 1.24, 1.28, 1.30, 1.32, 1.34, 1.35, 1.35, 1.35, 1.35],
    '3': [0.91, 0.97, 1.01, 1.06, 1.12, 1.20, 1.24, 1.27, 1.29, 1.31, 1.32, 1.34, 1.35, 1.35],
    '4': [0.80, 0.80, 0.80, 0.97, 1.10, 1.20, 1.24, 1.27, 1.28, 1.30, 1.31, 1.32, 1.33, 1.34]
  };

  function k2For(category, heightM) {
    const table = K2[String(category)] || K2['3'];
    const h = num(heightM, 10);
    if (h > 500 || h < 0) return { k2: null, beyond: true };
    if (h <= 10) return { k2: table[0], beyond: false };
    const i = K2_HEIGHTS.findIndex(z => z >= h);
    const f = (h - K2_HEIGHTS[i - 1]) / (K2_HEIGHTS[i] - K2_HEIGHTS[i - 1]);
    return { k2: table[i - 1] + f * (table[i] - table[i - 1]), beyond: false };
  }

  /* Vz = Vb · k1 · k2 · k3 · k4   (Cl. 6.3)
     pz = 0.6 · Vz²                (Cl. 7.2, N/m²)
     Kd, Ka and Kc (Cl. 7.2.1–7.2.3) all reduce the pressure, so they are
     deliberately NOT applied - leaving them out is the conservative side of
     the code. The basis line on the page says so, so nobody thinks they were
     forgotten. */
  function wind(s) {
    const missing = [];
    if (!has(s.windSpeed)) missing.push('basic wind speed (IS 875-3 Annex A)');
    const vb = num(s.windSpeed, null);
    const k1 = num(s.windK1, 1.0);
    const k3 = num(s.windK3, 1.0);
    const k4 = num(s.windK4, 1.0);
    const heightM = num(s.buildingHeightM, 10);
    const { k2, beyond } = k2For(s.terrainCategory, heightM);
    if (beyond) missing.push('site-specific wind assessment for height outside the supported 0–500 m range');
    if (vb !== null && vb <= 0) missing.push('positive basic wind speed');
    const netCp = num(s.netUpliftCp, 1.2);
    const zone = ZONE_FACTOR[s.roofZone] !== undefined ? ZONE_FACTOR[s.roofZone] : ZONE_FACTOR.edge;
    const out = {
      ok: missing.length === 0, missing,
      vb, k1, k2, k3, k4, heightM, terrainCategory: String(s.terrainCategory || '3'),
      k2BeyondTable: beyond, netCp, zoneFactor: zone, roofZone: s.roofZone || 'edge',
      anchorsPerModule: Math.max(1, num(s.anchorsPerModule, 4))
    };
    if (!out.ok) return out;
    const vz = vb * k1 * k2 * k3 * k4;
    const pz = 0.6 * vz * vz;                       // N/m², characteristic
    const uplift = pz * netCp * zone;               // N/m², characteristic
    const factored = 1.5 * uplift;                  // proposal screening factor; structural load combinations require review
    const areaEach = moduleAreaEach(s);
    out.vz = vz; out.pz = pz; out.uplift = uplift; out.factoredUplift = factored;
    out.pzKnm2 = pz / 1000; out.upliftKnm2 = uplift / 1000;
    out.moduleAreaEach = areaEach;
    out.perModuleN = areaEach > 0 ? uplift * areaEach : null;
    out.perModuleFactoredN = areaEach > 0 ? factored * areaEach : null;
    out.perAnchorN = out.perModuleFactoredN ? out.perModuleFactoredN / out.anchorsPerModule : null;
    out.ballastKgPerM2 = uplift / G;
    /* Preliminary screen: 1.5 × characteristic uplift versus the entered
       mechanical TEST load. A front snow rating is not a rear uplift rating.
       Confirm manufacturer load direction, mounting/clamp configuration and
       certified design load before installation; this is not certification. */
    out.moduleRatingPa = num(s.moduleLoadClassPa, 2400);
    out.moduleOverloaded = factored > out.moduleRatingPa;
    return out;
  }

  /* Roof zones per ASCE-style practice adopted by Indian racking designers:
     interior, edge and corner. The multiplier is a design assumption, so it
     is an input and it is printed, never hidden. */
  const ZONE_FACTOR = { interior: 1.0, edge: 1.5, corner: 2.0 };

  function moduleAreaEach(s) {
    const l = num(s.moduleLengthMm, 0) / 1000;
    const w = num(s.moduleWidthMm, 0) / 1000;
    return l > 0 && w > 0 ? l * w : 0;
  }

  /* =====================================================================
     2. SHADOW GEOMETRY - the roof area an array actually needs
     =====================================================================
     Module surface area is not roof area. On any roof carrying more than one
     row, each row occupies its own depth plus the shadow the row in front
     throws at the worst hour of the design day. The criterion used here is
     the one the industry designs to: no inter-row shading between 09:00 and
     15:00 solar time on the winter solstice (21 December), when the sun is
     at its lowest and the shadow at its longest.

     sin(altitude) = sin φ sin δ + cos φ cos δ cos ω        (declination −23.45°)
     row pitch     = L cos β + L sin β / tan(altitude)      (m)
     area needed   = modules × pitch × W                    (m²)
  */
  const WINTER_DECLINATION = -23.45;

  function solarAltitude(latitudeDeg, hourAngleDeg, declinationDeg) {
    const p = latitudeDeg * DEG, d = declinationDeg * DEG, w = hourAngleDeg * DEG;
    const s = Math.sin(p) * Math.sin(d) + Math.cos(p) * Math.cos(d) * Math.cos(w);
    return Math.asin(Math.max(-1, Math.min(1, s))) / DEG;
  }

  function shadow(s) {
    const missing = [];
    if (!has(s.tiltDeg)) missing.push('module tilt');
    if (!has(s.latitudeDeg)) missing.push('site latitude');
    const tilt = num(s.tiltDeg, null), lat = num(s.latitudeDeg, null);
    const hourAngle = num(s.shadeHalfWindowHours, 3) * 15;   // 3 h => 09:00–15:00 solar time
    const lengthM = num(s.moduleLengthMm, 0) / 1000;
    const widthM = num(s.moduleWidthMm, 0) / 1000;
    const out = {
      ok: missing.length === 0 && lengthM > 0 && widthM > 0,
      missing: moduleAreaEach(s) > 0 ? missing : missing.concat('module dimensions'),
      tiltDeg: tilt, latitudeDeg: lat, hourAngleDeg: hourAngle,
      declinationDeg: WINTER_DECLINATION, lengthM, widthM
    };
    if (!out.ok) return out;
    const altitude = solarAltitude(lat, hourAngle, WINTER_DECLINATION);
    if (!(altitude > 0)) { out.ok = false; out.missing = ['a tilt and latitude that give a usable sun angle']; return out; }
    const rise = lengthM * Math.sin(tilt * DEG);          // vertical height of a row
    const footprint = lengthM * Math.cos(tilt * DEG);     // depth a row occupies
    const throwM = rise / Math.tan(altitude * DEG);       // shadow on the deck
    const pitch = footprint + throwM;
    out.altitudeDeg = altitude;
    out.riseM = rise; out.footprintM = footprint; out.shadowM = throwM; out.pitchM = pitch;
    out.ratio = pitch / lengthM;                          // × module surface area
    out.shadowFactor = throwM / footprint;                // × module footprint
    return out;
  }

  function layout(s, count) {
    const geo = shadow(s);
    const out = { ok: geo.ok, missing: geo.missing.slice(), geo };
    if (!geo.ok) return out;
    const modules = Number.isFinite(count) ? count : num(s.moduleCount, 0);
    out.moduleCount = modules;
    out.clearanceRatio = geo.ratio;
    out.arrayArea = modules * geo.lengthM * geo.widthM;
    out.requiredArea = modules * geo.pitchM * geo.widthM;
    out.planArea = out.requiredArea;
    /* A clear band around the array is what MNRE/UPNEDA rooftop specifications
       ask for (0.6 m from the roof edge). It is not part of the geometry, so
       it is reported beside it rather than folded into the number. */
    out.clearBandM = num(s.roofSetbackM, 0.6);
    out.availableArea = has(s.availableArea) ? num(s.availableArea) : null;
    if (out.availableArea === null) { out.verdict = 'unknown'; return out; }
    /* 15 % headroom on the shaded block is the allowance for that band and for
       walkways on a compact roof; below it the answer is honest about what is
       not yet known instead of claiming a fit. */
    const band = out.requiredArea * 0.15;
    out.verdict = out.availableArea < out.requiredArea ? 'short'
      : out.availableArea < out.requiredArea + band ? 'tight' : 'fits';
    out.shortfallM2 = Math.max(0, out.requiredArea - out.availableArea);
    return out;
  }

  /* =====================================================================
     3. STRINGS - IS/IEC 60364-7-712 and IEC 62548, against IEC 62109 limits
     =====================================================================
     A string must clear two walls. At the coldest expected cell temperature
     the open-circuit voltage is at its highest and must stay under the
     inverter's maximum DC input voltage, a hard limit - exceeding it destroys
     the input stage. At the hottest it must still sit above the MPPT floor,
     or the machine stops tracking. Both use the module's own temperature
     coefficients, which is why the datasheet numbers are inputs here and
     never guesses.
  */
  /* The selected inverter's MPPT count: state if provided, else the same
     catalogue resolution the tech-spec page prints (equivalents and typed
     models included). Unknown or Custom inverters count as one input - the
     conservative reading, since all strings would share it. */
  function inverterRow(s) {
    try {
      const es = root.EquipmentStore;
      if (es && typeof es.datasheetRow === 'function') {
        return es.datasheetRow('inverters', s.inverterMake, s.inverterModel, num(s.inverterKw, 0)) || null;
      }
    } catch (e) { /* catalogue unavailable */ }
    return null;
  }

  function optimizerRows() {
    try {
      const es = root.EquipmentStore;
      return (es && typeof es.optimizerRows === 'function') ? es.optimizerRows() : [];
    } catch (e) { return []; }
  }

  /* "P-Series (2 modules)" -> 2; every single-module type -> 1. */
  function modulesPerOptimizer(row) {
    const m = /(\d+)\s*modules?/i.exec(String((row && row.type) || ''));
    return m ? Math.max(1, parseInt(m[1], 10)) : 1;
  }

  function inverterMpptCount(s) {
    let n = num(s.inverterMppt, 0);
    if (n > 0) return n;
    const row = inverterRow(s);
    if (row) n = num(row.mppt, 0);
    return n > 0 ? n : 1;
  }

  /* ---------------------------------------------------------------------
     3a-bis. MIXED-RATING BANKS
     ---------------------------------------------------------------------
     Some sites need units of different ratings (a 20 kW plus a 17 kW plus
     a 10 kW, say). Each row names its own make/model and quantity; the
     rating and every limit come from that model's own catalogue row, and
     the array must satisfy the STRICTEST unit - nothing is averaged.
     A row the catalogue cannot identify leaves the bank unverified, so the
     single-inverter path stays in charge instead of guessed figures.
  */
  const firstNum = (v) => {
    const m = String(v == null ? '' : v).match(/-?\d+(\.\d+)?/);
    return m ? parseFloat(m[0]) : null;
  };
  const strictMinNum = (v) => {
    const m = String(v == null ? '' : v).match(/\d+(?:\.\d+)?/g);
    if (!m) return null;
    const nums = m.map(Number).filter((x) => Number.isFinite(x) && x > 0);
    return nums.length ? Math.min.apply(null, nums) : null;
  };
  const parseKwText = (v) => {
    const t = String(v == null ? '' : v).trim();
    if (!t) return null;
    const direct = /^\s*(\d+(?:\.\d+)?)\s*(?:k\s*w)?\s*$/i.exec(t);
    if (direct) { const n = parseFloat(direct[1]); return Number.isFinite(n) && n > 0 ? n : null; }
    /* Model codes that carry the rating: SUN-5K, 10KTL, 5000W, SG5.0RS … */
    const pick = (src, scale) => {
      const mm = /(\d+(?:\.\d+)?)/.exec(src);
      const val = mm ? parseFloat(mm[1]) : NaN;
      return Number.isFinite(val) && val > 0 ? val * scale : null;
    };
    let m = /(\d+(?:\.\d+)?)\s*k\s*w/i.exec(t); if (m) return pick(m[1], 1);
    m = /(\d+(?:\.\d+)?)\s*k/i.exec(t); if (m) return pick(m[1], 1);
    m = /(\d+(?:\.\d+)?)\s*w/i.exec(t); if (m) return pick(m[1], 0.001);
    m = /(\d+(?:\.\d+)?)(?=[a-z]{2,})/i.exec(t); if (m) { const val = pick(m[1], 1); if (val > 0 && val <= 1000) return val; }
    return null;
  };
  const cleanNum = (n) => Math.round(n * 1000) / 1000;

  function bankRows(s) {
    if (!s || !s.inverterMixed) return [];
    let raw = s.inverterBank;
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw || '[]'); } catch (e) { raw = []; }
    }
    if (!Array.isArray(raw)) return [];
    return raw.map((r) => {
      const make = String((r && r.make) || '').trim();
      const model = String((r && r.model) || '').trim();
      const kw = num(r && r.kw, 0);
      const custom = !!(r && r.custom);
      const customMake = !!(r && r.customMake);
      return {
        make: make || (custom || customMake ? 'Custom' : ''),
        model: model || (kw > 0 ? cleanNum(kw) + ' kW' : ''),
        qty: Math.max(1, Math.round(num(r && r.qty, 1))),
        custom, customMake,
        kw: kw > 0 ? kw : 0,
        phase: num(r && r.phase, 0),
        mppt: num(r && r.mppt, 0),
        maxDcKw: num(r && r.maxDcKw, 0),
        vmaxDc: num(r && r.vmaxDc, 0),
        mpptMin: num(r && r.mpptMin, 0),
        mpptMax: num(r && r.mpptMax, 0),
        maxIscA: r && r.maxIscA != null && r.maxIscA !== '' ? String(r.maxIscA) : '',
        efficiency: num(r && r.efficiency, 0),
        ip: r && r.ip ? String(r.ip) : '',
        invType: r && r.invType ? String(r.invType) : ''
      };
    }).filter((r) => (r.make && r.model) || (r.custom && r.kw > 0));
  }

  /* Under an active optimizer, the inverter DC input sees the optimizer's
     regulated output current rather than raw PV module Isc. Some optimizer-paired
     rows (e.g. SolarEdge SE16K–SE100K + P605) list P605's 14.1 A module-side
     Isc in maxIscA while the inverter DC input rating is 15 A (maxCurrentA).
     For SolarEdge S1000 (18 A) and S1200 (20 A) paired with their DS-000122
     listed 3-phase inverters (SE15K..SE40K & Synergy units), each fixed-bus
     DC input pair is rated for the optimizer's continuous output current. */
  function inverterOptimizerInputLimitA(row, plan) {
    if (!row) return null;
    const iscLim = strictMinNum(row.maxIscA);
    const curLim = strictMinNum(row.maxCurrentA);
    let lim = (curLim !== null && iscLim !== null)
      ? Math.max(curLim, iscLim)
      : (curLim !== null ? curLim : iscLim);
    if (plan && plan.verifiedInputCurrentA > 0 && row.model &&
        isCompatibleOptimizerModel({ compatible: plan.compatible }, [row.model])) {
      lim = lim !== null ? Math.max(lim, plan.verifiedInputCurrentA) : plan.verifiedInputCurrentA;
    }
    return lim;
  }

  function inverterBankPlan(s) {
    const rows = bankRows(s);
    if (!rows.length) return null;
    const es = root.EquipmentStore;
    /* Infer dominant phase from any explicit or catalogue-matched rows so bare
       kW custom entries (e.g. Fronius 10kw beside a 3-phase bank) pick the
       same-phase datasheet row instead of defaulting to single-phase. */
    let hintPhase = num(s && s.capacity, 0) > 10 ? 3 : 0;
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      if (r.phase === 1 || r.phase === 3) { hintPhase = r.phase; break; }
      if (!r.custom && es && typeof es.datasheetRow === 'function') {
        try {
          const probe = es.datasheetRow('inverters', r.make, r.model);
          if (probe && num(probe.phase, 0) > 0) { hintPhase = num(probe.phase, 0); break; }
        } catch (e) { /* ignore */ }
      }
    }
    const bankInferKw = rows.length ? Math.max(1, Math.round((num(s && s.capacity, 0) || 1) / rows.length)) : 1;
    const missing = [];
    const units = rows.map((r) => {
      let row = null;
      let isCustom = false;
      try {
        if (es && typeof es.resolveBankUnit === 'function') {
          const res = es.resolveBankUnit(r, { phase: hintPhase, inferUnitKw: bankInferKw, bankSize: rows.length });
          if (res && res.ok) {
            row = res.row;
            isCustom = !!res.isCustom;
          }
        } else if (es && typeof es.datasheetRow === 'function') {
          row = es.datasheetRow('inverters', r.make, r.model, hintPhase > 0 ? { phase: hintPhase } : undefined);
          if (row && r.custom && r.kw > 0 && Math.abs(num(row.kw, 0) - r.kw) > 0.05) row = null;
        }
      } catch (e) { row = null; }
      if (!row) {
        const parsedKw = r.kw > 0 ? r.kw : (r.custom || r.customMake || /^(custom|other)$/i.test(r.make) ? parseKwText(r.model) : null);
        if (parsedKw && parsedKw > 0) {
          isCustom = true;
          const phase = (r.phase === 1 || r.phase === 3) ? r.phase
            : (hintPhase === 1 || hintPhase === 3 ? hintPhase : (num(s.capacity, 0) >= 6 ? 3 : 1));
          const mppt = r.mppt > 0 ? r.mppt : (parsedKw >= 50 ? 6 : parsedKw >= 30 ? 4 : parsedKw >= 20 ? 3 : parsedKw >= 5 ? 2 : 1);
          row = {
            make: r.make || 'Custom',
            model: r.model || (cleanNum(parsedKw) + ' kW'),
            invType: r.invType || 'String',
            hybrid: 'No',
            kw: parsedKw,
            phase,
            mppt,
            maxDcKw: r.maxDcKw > 0 ? r.maxDcKw : null,
            vmaxDc: r.vmaxDc > 0 ? r.vmaxDc : null,
            mpptMin: r.mpptMin > 0 ? r.mpptMin : null,
            mpptMax: r.mpptMax > 0 ? r.mpptMax : null,
            maxIscA: r.maxIscA || null,
            efficiency: r.efficiency > 0 ? r.efficiency : null,
            ip: r.ip || '',
            _custom: true
          };
        }
      }
      const kw = row ? num(row.kw, 0) : 0;
      if (!row || !(kw > 0)) missing.push(r.make + ' ' + r.model);
      return {
        make: r.make || (row && row.make) || 'Custom',
        model: row ? String(row.model || r.model) : r.model,
        qty: r.qty,
        row,
        kw: kw > 0 ? cleanNum(kw) : 0,
        isCustom
      };
    });
    if (missing.length) return { ok: false, reason: 'unknown-unit', missing, units };
    const low = (key) => {
      const v = units.map((u) => num(u.row[key], 0)).filter((x) => x > 0);
      return v.length ? Math.min.apply(null, v) : null;
    };
    const high = (key) => {
      const v = units.map((u) => num(u.row[key], 0)).filter((x) => x > 0);
      return v.length ? Math.max.apply(null, v) : null;
    };
    const iscVals = units.map((u) => strictMinNum(u.row.maxIscA)).filter((v) => v !== null && v > 0);
    const phases = units.map((u) => num(u.row.phase, 0)).filter((v) => v > 0);
    const hasCustomUnits = units.some((u) => u.isCustom || !!u.row._custom);
    return {
      ok: true,
      units,
      count: units.reduce((n, u) => n + u.qty, 0),
      totalKw: cleanNum(units.reduce((n, u) => n + u.qty * u.kw, 0)),
      mpptTotal: units.reduce((n, u) => n + u.qty * Math.max(1, num(u.row.mppt, 1)), 0),
      dcInputsTotal: units.reduce((n, u) => n + u.qty * Math.max(1, num(u.row.totalDcInputs, 0) || num(u.row.mppt, 1)), 0),
      maxDcKwTotal: units.every((u) => num(u.row.maxDcKw, 0) > 0)
        ? cleanNum(units.reduce((n, u) => n + u.qty * num(u.row.maxDcKw, 0), 0)) : null,
      acOutputATotal: units.every((u) => num(u.row.acOutputA, 0) > 0)
        ? cleanNum(units.reduce((n, u) => n + u.qty * num(u.row.acOutputA, 0), 0)) : null,
      /* One array feeds every unit, so the shared window is the intersection
         of the datasheet windows: low Vmax, high MPPT floor, low ceiling. */
      vmax: low('vmaxDc'),
      mpptMin: high('mpptMin'),
      mpptMax: low('mpptMax'),
      maxIscA: iscVals.length ? Math.min.apply(null, iscVals) : null,
      phase: phases.length && phases.every((p) => p === phases[0]) ? phases[0] : 0,
      phases: [...new Set(phases)],
      hasCustomUnits,
      limitGaps: units
        .filter((u) => !u.isCustom && !(u.row && u.row._custom) && (!(num(u.row.vmaxDc, 0) > 0) || !(num(u.row.mpptMin, 0) > 0)))
        .map((u) => u.model)
    };
  }

  /* ---------------------------------------------------------------------
     3a. INVERTERS (N units) AND OPTIMIZERS (optional)
     ---------------------------------------------------------------------
     A rooftop is often more than one inverter. The count defaults to the
     smallest N the selected inverter's own datasheet supports: its maximum
     DC input power and its MPPT inputs. The operator can override it.

     Optimizers are optional. Auto takes the optimizer the inverter's own
     row pairs with it (tblInv X..AC). Manual takes the operator's choice
     from the workbook's optimizer database and judges it by that model's
     published min/max optimizers per string and maximum kW per string.
     Every limit used here is read from the workbook row named in the
     message; nothing is assumed.
  */
  /* Resolve per-inverter string limits when an optimizer row publishes a
     range (e.g. SolarEdge S1000 "13.5 - 15.3" kW and S1200 "15 - 17" kW in
     DS-000122, where continuous string output & min PO depend on the paired
     3-phase inverter family, including equivalent modular Synergy units).
     Unknown or mixed combinations always take the strictest published bound. */
  const SYNERGY_EQUIV = {
    SE50K: 'SE25K', SE55K: 'SE27.6K', SE66_6K: 'SE33.3K', 'SE66.6K': 'SE33.3K',
    SE80K: 'SE40K', 'SE82.8K': 'SE27.6K', SE90K: 'SE33.3K', SE100K: 'SE33.3K', SE120K: 'SE40K'
  };
  function canonicalSeModel(model) {
    const m = String(model || '').trim().toUpperCase();
    return SYNERGY_EQUIV[m] || m;
  }
  function resolveOptimizerPhaseLimits(db, phase, invModels) {
    const rawMin = phase === 3 ? db.minPo3ph : db.minPo1ph;
    const rawMax = phase === 3 ? db.maxPo3ph : db.maxPo1ph;
    const rawKw = phase === 3 ? db.maxKwStr3ph : db.maxKwStr1ph;
    let minPo = num(rawMin, null);
    if (minPo === null) minPo = strictMinNum(rawMin);
    let maxPo = num(rawMax, null);
    if (maxPo === null) maxPo = strictMinNum(rawMax);
    let maxKw = num(rawKw, null);
    if (maxKw === null) maxKw = strictMinNum(rawKw);
    const optName = String((db && db.model) || '').trim().toUpperCase();
    if (phase === 3 && (optName === 'S1000' || optName === 'S1200') && Array.isArray(invModels) && invModels.length > 0 &&
        typeof rawKw === 'string' && rawKw.includes('-')) {
      const perUnit = invModels.map((raw) => {
        const m = canonicalSeModel(raw);
        if (optName === 'S1000') {
          if (m === 'SE30K' || m === 'SE40K') return { minPo: 15, maxKw: 15.3 };
          if (m === 'SE15K' || m === 'SE27.6K') return { minPo: 14, maxKw: 13.95 };
          if (m === 'SE25K' || m === 'SE33.3K') return { minPo: 14, maxKw: 13.5 };
          return null;
        }
        if (m === 'SE30K' || m === 'SE33.3K' || m === 'SE40K') return { minPo: 15, maxKw: 17 };
        if (m === 'SE15K' || m === 'SE27.6K') return { minPo: 14, maxKw: 15.5 };
        if (m === 'SE25K') return { minPo: 14, maxKw: 15 };
        return null;
      });
      if (perUnit.every(Boolean)) {
        minPo = Math.max.apply(null, perUnit.map((x) => x.minPo));
        maxKw = Math.min.apply(null, perUnit.map((x) => x.maxKw));
      }
    }
    return { minPo, maxPo, maxKw };
  }
  function isCompatibleOptimizerModel(db, invModels) {
    const compat = String((db && db.compatible) || '').trim();
    if (!compat || !Array.isArray(invModels) || !invModels.length) return false;
    const listed = (compat.match(/\bSE\d+(?:\.\d+)?K\b/gi) || []).map((t) => t.toUpperCase());
    if (!listed.length || /\band\s+larger\b|>=/i.test(compat)) return false;
    const allow = new Set(listed);
    return invModels.every((m) => {
      const raw = String(m || '').trim().toUpperCase();
      return allow.has(raw) || allow.has(canonicalSeModel(raw));
    });
  }

  function optimizerPlan(s) {
    const mode = String(s.optimizerSystem || 'none').toLowerCase();
    const out = { active: mode === 'auto' || mode === 'manual', mode: mode === 'manual' ? 'manual' : 'auto', ok: false };
    if (!out.active) { out.mode = 'none'; return out; }
    const bp = inverterBankPlan(s);
    const bank = bp && bp.ok ? bp : null;
    const inv = bank ? null : inverterRow(s);
    const phase = bank ? (bank.phase || 1) : (inv && num(inv.phase, 0) ? num(inv.phase) : 1);
    out.inverter = bank ? 'mixed bank' : (inv ? String(inv.model || '') : '');
    out.phase = phase;
    /* Optimizer string limits are published per phase; a bank that mixes
       phases has no single table to judge against, so it is reported
       rather than assigned one phase's numbers. */
    if (bank && bank.phase === 0) { out.reason = 'mixed-phase'; return out; }
    if (mode === 'auto') {
      let src = inv;
      if (bank) {
        /* Auto takes the pairing every unit publishes. A bank whose units
           pair different optimizers has no single auto answer. */
        const pairs = [...new Set(bank.units.map((u) => String(u.row.optModel || '')).filter(Boolean))];
        if (!pairs.length) { out.reason = 'no-data'; return out; }
        if (pairs.length > 1) { out.reason = 'mixed-pairing'; out.pairModels = pairs; return out; }
        out.pairedModel = pairs[0];
        src = bank.units.find((u) => String(u.row.optModel || '') === pairs[0]).row;
      }
      /* Auto is the inverter's own published pairing, never a guess. */
      if (!src || !src.optModel) { out.reason = 'no-data'; return out; }
      const db = optimizerRows().find((r) => String(r.model) === String(src.optModel)) || null;
      out.model = String(src.optModel);
      out.ratedW = num(src.optRatedW, null);
      out.minPerString = num(src.optMin, null);
      out.maxPerString = num(src.optMax, null);
      out.maxKwString = num(src.optMaxKw, null);
      out.busV = num(src.optBusV, null);
      out.modulesPerUnit = db ? modulesPerOptimizer(db) : 1;
      out.absVoc = db ? strictMinNum(db.absVoc) : null;
      out.flexibleModulesPerUnit = db ? /\bup\s+to\s+\d+\s*modules?/i.test(String(db.type || '')) : false;
      out.maxIout = db ? strictMinNum(db.maxIoutA) : null;
      out.dbSource = db ? String(db.source || '') : '';
      out.ratedSource = 'inverter datasheet';
      out.ok = out.ratedW !== null && out.maxPerString !== null;
      return out;
    }
    const name = String(s.optimizerModel || '');
    if (!name) { out.reason = 'no-model'; return out; }
    const db = optimizerRows().find((r) => String(r.model) === name) || null;
    if (!db) { out.reason = 'unknown-model'; out.model = name; return out; }
    const invModels = bank
      ? bank.units.map((u) => String((u.row && u.row.model) || u.model || '')).filter(Boolean)
      : (inv && inv.model ? [String(inv.model)] : (s.inverterModel ? [String(s.inverterModel)] : []));
    const limits = resolveOptimizerPhaseLimits(db, phase, invModels);
    out.model = name;
    out.ratedW = strictMinNum(db.ratedW);
    out.modulesPerUnit = modulesPerOptimizer(db);
    out.absVoc = strictMinNum(db.absVoc);
    out.flexibleModulesPerUnit = /\bup\s+to\s+\d+\s*modules?/i.test(String(db.type || ''));
    out.maxIout = strictMinNum(db.maxIoutA);
    out.minPerString = limits.minPo;
    out.maxPerString = limits.maxPo;
    out.maxKwString = limits.maxKw;
    out.busV = bank ? num(bank.units[0].row.optBusV, null) : (inv ? num(inv.optBusV, null) : null);
    out.dbSource = String(db.source || '');
    out.compatible = String(db.compatible || '');
    out.ratedSource = 'optimizer database';
    const paired = bank
      ? [...new Set(bank.units.map((u) => String(u.row.optModel || '')).filter(Boolean))]
      : (inv && inv.optModel ? [String(inv.optModel)] : []);
    out.pairedModel = paired.join(' / ');
    const explicitCompat = isCompatibleOptimizerModel(db, invModels);
    out.mismatch = paired.length > 0 && !paired.includes(name) && !explicitCompat;
    const upperName = name.trim().toUpperCase();
    if (explicitCompat && out.maxIout > 0 && (upperName === 'S1000' || upperName === 'S1200')) {
      out.verifiedInputCurrentA = out.maxIout;
    }
    out.ok = out.ratedW !== null && out.maxPerString !== null && out.minPerString !== null && out.maxKwString !== null;
    if (!out.ok) out.reason = 'no-phase-rating';
    return out;
  }

  /* Why an active optimizer request produced no usable plan - said plainly so
     the screen never implies optimizers were accounted for. */
  function optimizerIssueText(pl) {
    if (pl.reason === 'no-data') return 'Optimizers are on, but this inverter’s datasheet row does not publish a paired optimizer. Choose an optimizer model manually, or pick an inverter that lists one.';
    if (pl.reason === 'no-model') return 'Optimizers are on but no model is selected. Choose an optimizer model, or switch Optimizer System to Auto.';
    if (pl.reason === 'unknown-model') return 'Optimizer ' + pl.model + ' is not in the workbook optimizer database, so its limits cannot be checked. Sync the catalogue or pick a listed model.';
    if (pl.reason === 'no-phase-rating') return 'The optimizer database row for ' + pl.model + ' has no published string limits for this inverter’s phase, so the design cannot be checked against it.';
    if (pl.reason === 'mixed-pairing') return 'The bank units pair different optimizers (' + (pl.pairModels || []).join(', ') + '), so Auto has no single answer. Choose one published optimizer model in Manual, or use units that share a pairing.';
    if (pl.reason === 'mixed-phase') return 'This bank mixes single- and three-phase units, and the optimizer’s published per-string limits are stated per phase. Confirm the optimizer for a mixed-phase bank with the manufacturer before quoting.';
    return 'Optimizers are on but the design cannot be checked with the current selection.';
  }

  /* Optimizers are wired per string, so the order quantity follows the string
     layout the design already fixed: units per string × strings. A string
     that is not a whole multiple of the optimizer's module capacity carries
     one unused module position - reported, never silently mixed. */
  function optimizerPlanCounts(st) {
    const plan = st && st.optimizer;
    if (!st || !st.ok || !plan || !plan.active || !plan.ok) return null;
    const perUnit = st.effectiveModulesPerOptimizer || plan.modulesPerUnit || 1;
    const perString = st.optimizerCountPerString || 0;
    const strings = st.strings || 0;
    const total = perString * strings;
    return {
      perUnit, perString, strings, total,
      moduleSlots: total * perUnit,
      spareSlots: Math.max(0, total * perUnit - (st.modules || 0))
    };
  }

  function string(s, opts) {
    const o = opts || {};
    const plan = o.optimizer || optimizerPlan(s);
    const bankPlan = inverterBankPlan(s);
    const bank = bankPlan && bankPlan.ok ? bankPlan : null;
    const need = [];
    ['moduleVoc', 'moduleVmp', 'moduleIsc', 'moduleImp']
      .forEach((k) => { if (!has(s[k])) need.push(k); });
    /* A mixed bank publishes its own DC window per unit; the single-inverter
       fields are only required when there is no complete bank to read. */
    if (!(bank && bank.vmax > 0) && !has(s.inverterVmaxDc)) need.push('inverterVmaxDc');
    if (!(bank && bank.mpptMin > 0) && !has(s.mpptMinV)) need.push('mpptMinV');
    const out = { ok: need.length === 0, missing: need, optimizer: plan, bank };
    if (!out.ok) return out;
    const modules = o.moduleCount || num(s.moduleCount, 0);
    const moduleWp = num(s.moduleWattage, 0);
    const voc = num(s.moduleVoc), vmp = num(s.moduleVmp), isc = num(s.moduleIsc), imp = num(s.moduleImp);
    const bVocPct = num(s.moduleVocBetaPct, -0.27), bVmpPct = num(s.moduleVmpBetaPct, -0.36);
    const vmax = bank && bank.vmax > 0 ? bank.vmax : num(s.inverterVmaxDc);
    const mpptMin = bank && bank.mpptMin > 0 ? bank.mpptMin : num(s.mpptMinV);
    const mpptMax = bank ? (bank.mpptMax > 0 ? bank.mpptMax : null)
      : (has(s.mpptMaxV) ? num(s.mpptMaxV) : null);
    const tMin = num(s.minAmbientC, 0);            // cell ≈ ambient at dawn
    const tMaxCell = num(s.maxCellC, 65);
    /* The string voltage at STC that still fits under Vmax once the cold
       correction is applied. Voc rises as temperature falls, hence the
       negative coefficient making the divisor larger than 1. */
    const vocPerModuleCold = voc * (1 + (bVocPct / 100) * (tMin - 25));
    const vmpPerModuleHot = vmp * (1 + (bVmpPct / 100) * (tMaxCell - 25));
    const vmpPerModuleCold = vmp * (1 + (bVmpPct / 100) * (tMin - 25));
    const maxSeries = Math.floor(vmax / vocPerModuleCold);
    const minSeries = Math.ceil(mpptMin / vmpPerModuleHot);
    const maxSeriesMppt = mpptMax ? Math.floor(mpptMax / vmpPerModuleCold) : null;
    out.modules = modules;
    out.vocColdPerModule = vocPerModuleCold; out.vmpHotPerModule = vmpPerModuleHot;
    out.maxSeriesByVoltage = maxSeries; out.minSeriesByMppt = minSeries;
    out.maxSeriesByMppt = maxSeriesMppt;
    /* With optimizers the string is a series chain of optimizers on a fixed
       bus, so the published optimizer count and per-string kW cap replace the
       raw voltage walls - exactly as the Excel engine does (seMin/seMax/sePw).
       For "up to 2 modules" series optimizers (SolarEdge S1000/S1200, DS-000122),
       2 modules connect in series per optimizer when combined power <= ratedW
       and combined cold Voc <= absVoc; otherwise 1 module per optimizer is used
       across the string. */
    const usesOpt = plan.active && plan.ok;
    let effPerUnit = plan.modulesPerUnit || 1;
    if (usesOpt && effPerUnit > 1 && plan.flexibleModulesPerUnit) {
      const exceedsPower = plan.ratedW !== null && moduleWp > 0 && (effPerUnit * moduleWp) > plan.ratedW + 1e-9;
      const exceedsVoc = plan.absVoc !== null && vocPerModuleCold > 0 && (effPerUnit * vocPerModuleCold) > plan.absVoc + 1e-9;
      if (exceedsPower || exceedsVoc) effPerUnit = 1;
    }
    out.effectiveModulesPerOptimizer = effPerUnit;
    let ceiling;
    if (usesOpt) {
      const byCount = plan.maxPerString > 0 ? plan.maxPerString * effPerUnit : Infinity;
      const byPower = (plan.maxKwString > 0 && moduleWp > 0)
        ? Math.floor((plan.maxKwString * 1000) / moduleWp) : Infinity;
      ceiling = Math.min(byCount, byPower);
    } else {
      ceiling = maxSeriesMppt === null ? maxSeries : Math.min(maxSeries, maxSeriesMppt);
    }
    out.ceilingModulesPerString = ceiling;
    /* When not even one module clears the inverter's ceiling, no arrangement
       exists: that is a wrong inverter for these modules, not a long string. */
    out.impossible = !(ceiling >= 1) && modules > 0;
    /* You cannot put more modules in a string than you have ordered, and
       unequal strings on one MPPT drag each other down, so the modules are
       shared out evenly: strings = ceil(N / ceiling), length = ceil(N/strings). */
    const calcStringFields = (k) => {
      out.strings = (!out.impossible && modules > 0) ? Math.max(1, k) : 0;
      out.seriesPerString = out.strings > 0 ? Math.ceil(modules / out.strings) : 0;
      out.balancedStrings = out.strings > 0 && modules % out.strings === 0;
      out.vocColdString = out.seriesPerString * vocPerModuleCold;
      out.vmpHotString = out.seriesPerString * vmpPerModuleHot;
      if (usesOpt) {
        out.optimizerCountPerString = out.seriesPerString > 0 ? Math.ceil(out.seriesPerString / effPerUnit) : 0;
        out.stringKwp = (out.seriesPerString * moduleWp) / 1000;
        out.busVoltageV = plan.busV;
        /* The inverter regulates the bus, so the cold-Voc wall is not the
           binding limit; the published optimizer count and kW caps are. */
        out.overVoltage = false;
        out.belowMppt = false;
        out.optimizerTooLong = plan.maxPerString !== null && out.optimizerCountPerString > plan.maxPerString;
        out.optimizerTooShort = plan.minPerString !== null && out.optimizerCountPerString < plan.minPerString;
        out.optimizerOverPower = plan.maxKwString !== null && out.stringKwp > plan.maxKwString + 1e-9;
        out.optimizerUnderRated = plan.ratedW !== null && moduleWp > plan.ratedW;
        out.feasible = ceiling >= 1;
      } else {
        out.overVoltage = out.impossible || out.vocColdString > vmax;
        out.belowMppt = out.vmpHotString < mpptMin;
        out.feasible = maxSeries >= minSeries && maxSeries >= 1;
      }
      out.vocMarginPct = ((vmax - out.vocColdString) / vmax) * 100;
      /* IEC 62548 sizes the string cable and its protection for 1.25 × Isc. */
      out.iscDesignPerString = 1.25 * isc;
      out.designCurrent = out.iscDesignPerString * out.strings;
    };
    const sMin = (!out.impossible && modules > 0) ? Math.max(1, Math.ceil(modules / ceiling)) : 0;
    calcStringFields(sMin);
    /* The inverter's DC input limit is per MPPT and its datasheet states it as
       a maximum short-circuit current: the input only ever sees the array's own
       Isc (STC). The 1.25 factor below belongs to cable/protection sizing and
       must not be applied again here - doing so double-counts the margin and
       blocks sound arrays (e.g. one 13.9 A string against a 16 A input). */
    const mpptCount = bank ? bank.mpptTotal : inverterMpptCount(s);
    out.mpptCount = mpptCount;
    /* Whole-system sharing across N units. Auto picks the smallest N the
       inverter datasheet supports (max DC power, MPPT inputs); a typed count
       overrides it and is judged by the same two limits. */
    const inv = inverterRow(s);
    const kwp = (modules * moduleWp) / 1000;
    if (bank) {
      const stringCurrentA = usesOpt && plan.maxIout > 0 ? plan.maxIout : isc;
      const fallbackMaxIsc = has(s.inverterMaxCurrentA) ? num(s.inverterMaxCurrentA) : null;
      const placeStrings = (strCount) => {
        const series = strCount > 0 ? Math.ceil(modules / strCount) : 0;
        const stringKwp = series > 0 ? (series * moduleWp) / 1000 : 0;
        const pool = [];
        bank.units.forEach((u) => {
          const cap = num(u.row.maxDcKw, 0);
          const uMppt = Math.max(1, num(u.row.mppt, 1));
          const uMaxIsc = (usesOpt && plan.maxIout > 0)
            ? inverterOptimizerInputLimitA(u.row, plan)
            : strictMinNum(u.row.maxIscA);
          for (let i = 0; i < u.qty; i += 1) {
            pool.push({
              make: u.make, model: u.model, kw: u.kw,
              cap: cap > 0 ? cap : null,
              softCap: cap > 0 ? cap : Math.max(0.5, u.kw * 1.4),
              mppt: uMppt,
              maxIscA: uMaxIsc !== null ? uMaxIsc : fallbackMaxIsc,
              strings: 0, kwp: 0
            });
          }
        });
        let unplaced = 0;
        for (let i = 0; i < strCount; i += 1) {
          let pick = null, bestScore = -Infinity;
          pool.forEach((u) => {
            if (u.cap !== null && u.kwp + stringKwp > u.cap + 1e-9) return;
            const freeMppt = u.strings < u.mppt ? 1 : 0;
            const nextPar = Math.ceil((u.strings + 1) / u.mppt);
            const curOk = (u.maxIscA === null || stringCurrentA * nextPar <= u.maxIscA) ? 1 : 0;
            const normRoom = (u.softCap - u.kwp) / Math.max(0.1, u.softCap);
            const sc = curOk * 100 + freeMppt * 10 + normRoom;
            if (sc > bestScore) { bestScore = sc; pick = u; }
          });
          if (!pick) { unplaced += 1; continue; }
          pick.strings += 1;
          pick.kwp += stringKwp;
        }
        let maxPar = strCount > 0 ? Math.ceil(strCount / Math.max(1, mpptCount)) : 0;
        let worstCurrent = stringCurrentA * maxPar;
        let overloadedIsc = null;
        let hasParallelUnit = false;
        pool.forEach((u) => {
          if (u.strings <= 0) return;
          const par = Math.ceil(u.strings / u.mppt);
          const cur = stringCurrentA * par;
          if (par > maxPar) maxPar = par;
          if (cur > worstCurrent) worstCurrent = cur;
          if (u.maxIscA !== null && cur > u.maxIscA) {
            hasParallelUnit = true;
            if (overloadedIsc === null || u.maxIscA < overloadedIsc) overloadedIsc = u.maxIscA;
          }
        });
        return { pool, stringKwp, unplaced, maxPar, worstCurrent, overloaded: hasParallelUnit, overloadedIsc };
      };

      /* In a mixed bank (e.g. 10 + 10 + 5 kW across 46 modules), minimum string
         count can produce strings heavier than the smallest unit's DC ceiling.
         Try finer balanced stringing up to total MPPT inputs when that keeps
         every sub-string within the MPPT voltage window. */
      let chosenK = sMin;
      let placed = placeStrings(chosenK);
      const anyUnitIdle = (pl) => modules >= bank.count * minSeries && bank.count <= mpptCount &&
        pl.pool.some((u) => u.strings === 0);
      if (modules > 0 && !out.impossible && (placed.unplaced > 0 || placed.overloaded || anyUnitIdle(placed))) {
        const capTry = Math.min(modules, Math.max(mpptCount, sMin));
        let fallbackTrial = null;
        for (let k = sMin + 1; k <= capTry; k += 1) {
          const minSub = Math.floor(modules / k);
          if (usesOpt) {
            const optCount = Math.ceil(minSub / effPerUnit);
            if (plan.minPerString !== null && optCount < plan.minPerString) break;
          } else if (minSub < minSeries) {
            break;
          }
          const trial = placeStrings(k);
          if (trial.unplaced === 0 && !trial.overloaded) {
            if (!fallbackTrial) fallbackTrial = { k, trial };
            if (!anyUnitIdle(trial)) {
              chosenK = k;
              placed = trial;
              calcStringFields(chosenK);
              fallbackTrial = null;
              break;
            }
          }
        }
        if (fallbackTrial && (placed.unplaced > 0 || placed.overloaded)) {
          chosenK = fallbackTrial.k;
          placed = fallbackTrial.trial;
          calcStringFields(chosenK);
        }
      }

      out.autoInverterCount = bank.count;
      /* The frozen finance module forms the rating as unit × count; a mixed
         bank reports its true total in one figure (the state carries the
         bank total as the rating) rather than an imaginary averaged unit. */
      out.inverterCount = 1;
      const bankOptMaxIsc = (usesOpt && plan.maxIout > 0)
        ? placed.pool.reduce((m, u) => (u.maxIscA !== null && (m === null || u.maxIscA < m) ? u.maxIscA : m), null)
        : null;
      const effectiveBankMaxIsc = bankOptMaxIsc !== null ? bankOptMaxIsc : bank.maxIscA;
      out.inverterBank = {
        count: bank.count,
        totalKw: bank.totalKw,
        mpptTotal: mpptCount,
        vmax: bank.vmax,
        mpptMin: bank.mpptMin,
        mpptMax: bank.mpptMax,
        maxIscA: effectiveBankMaxIsc,
        phase: bank.phase,
        limitGaps: bank.limitGaps,
        stringKwp: placed.stringKwp,
        unplaced: placed.unplaced,
        units: placed.pool.map((u) => ({
          make: u.make, model: u.model, kw: u.kw, cap: u.cap, strings: u.strings, kwp: u.kwp
        }))
      };
      out.stringsPerInverter = out.strings;
      out.parallelStringsPerMppt = placed.maxPar;
      out.mpptCurrent = placed.worstCurrent;
      out.inverterMaxCurrentA = placed.overloadedIsc !== null
        ? placed.overloadedIsc
        : (effectiveBankMaxIsc !== null ? effectiveBankMaxIsc : fallbackMaxIsc);
      out.iscOverload = out.strings > 0 && placed.overloaded;
      out.kwpPerInverter = placed.pool.length ? placed.pool.reduce((m, u) => Math.max(m, u.kwp), 0) : kwp;
      out.inverterKw = bank.totalKw;
      out.maxDcKw = null;
      out.perUnitOverloaded = placed.unplaced > 0;
      out.mpptShort = out.strings > mpptCount;
      out.designCurrentPerInverter = out.iscDesignPerString * out.strings;
    } else {
      const maxDcKw = inv ? num(inv.maxDcKw, 0) : 0;
      const unitKw = num(s.inverterKw, 0) || (inv ? num(inv.kw, 0) : 0);
      const byPower = (maxDcKw > 0 && kwp > 0) ? Math.ceil(kwp / maxDcKw) : 1;
      const byInputs = (out.strings > 0 && mpptCount > 0) ? Math.ceil(out.strings / mpptCount) : 1;
      out.autoInverterCount = Math.max(1, byPower, byInputs);
      out.inverterCount = Math.max(1, Math.round(o.count || num(s.inverterCount, 0)) || out.autoInverterCount);
      out.stringsPerInverter = out.strings > 0 ? Math.ceil(out.strings / out.inverterCount) : 0;
      out.parallelStringsPerMppt = Math.max(1, Math.ceil(out.stringsPerInverter / mpptCount));
      /* Under an optimizer the string current is the optimizer's published
         output current, not the module Isc. */
      out.mpptCurrent = (usesOpt && plan.maxIout > 0 ? plan.maxIout : isc) * out.parallelStringsPerMppt;
      const formMaxIsc = has(s.inverterMaxCurrentA) ? num(s.inverterMaxCurrentA) : null;
      let effMaxCurrentA = formMaxIsc;
      if (usesOpt && plan.maxIout > 0 && inv && String(inv.model || '') === String(s.inverterModel || '')) {
        const rowIsc = strictMinNum(inv.maxIscA);
        const rowCur = strictMinNum(inv.maxCurrentA);
        const matchesCatalogueDefault = formMaxIsc === null ||
          (rowIsc !== null && Math.abs(formMaxIsc - rowIsc) < 1e-9) ||
          (rowCur !== null && Math.abs(formMaxIsc - rowCur) < 1e-9);
        if (rowCur !== null && rowIsc !== null && rowCur > rowIsc &&
            (formMaxIsc === null || Math.abs(formMaxIsc - rowIsc) < 1e-9)) {
          effMaxCurrentA = rowCur;
        }
        if (plan.verifiedInputCurrentA > 0 && matchesCatalogueDefault) {
          effMaxCurrentA = effMaxCurrentA !== null
            ? Math.max(effMaxCurrentA, plan.verifiedInputCurrentA)
            : plan.verifiedInputCurrentA;
        }
      }
      out.inverterMaxCurrentA = effMaxCurrentA;
      out.iscOverload = out.strings > 0 && out.inverterMaxCurrentA !== null && out.mpptCurrent > out.inverterMaxCurrentA;
      out.kwpPerInverter = out.inverterCount > 0 ? kwp / out.inverterCount : kwp;
      out.inverterKw = unitKw;
      out.maxDcKw = maxDcKw;
      out.perUnitOverloaded = maxDcKw > 0 && out.kwpPerInverter > maxDcKw + 1e-9;
      out.mpptShort = out.stringsPerInverter > mpptCount;
      out.designCurrentPerInverter = out.iscDesignPerString * out.stringsPerInverter;
    }
    out.dcVoltageV = out.seriesPerString * vmp;     // nominal string voltage at STC
    out.moduleImp = imp;
    out.optimizerActive = plan.active;
    out.optimizerOk = plan.ok;
    out.optimizerCounts = optimizerPlanCounts(out);
    return out;
  }

  /* =====================================================================
     4. CABLE - IS 732 limits, with the tighter DC target of IEC 62548
     =====================================================================
     ΔU = 2·ρ·L·I/A on a two-wire circuit, √3·ρ·L·I/A on three-phase.
     ρ is copper at 70 °C (0.0206 Ω·mm²/m, ΔT = 70 − 20 = 50 °C from the
     20 °C reference 0.0172 Ω·mm²/m), the operating temperature IS 732
     works at, not the 20 °C figure on a datasheet.
  */
  const RHO_CU_70 = 0.0172 * (1 + 0.00393 * 50);

  function voltageDrop(currentA, lengthM, sizeMm2, voltageV, phases) {
    const R = (RHO_CU_70 * lengthM) / sizeMm2;
    const dropV = (phases === 3 ? Math.sqrt(3) : 2) * currentA * R;
    return { dropV, percent: voltageV > 0 ? (dropV / voltageV) * 100 : 0 };
  }

  function cable(s, ctx) {
    const c = ctx || {};
    const out = { rho: RHO_CU_70, acLimitPct: 3, dcLimitPct: 2, limits: 'Project screening targets: AC 3 %, DC 2 %. Verify the complete installation against IS 732 and applicable PV design requirements.' };
    /* DC run: array to inverter. */
    if (has(s.dcCableLengthM) && num(s.dcCableLengthM) >= 0 && has(s.dcCableSizeMm2) && num(s.dcCableSizeMm2) > 0 && c.dcCurrentA > 0 && c.dcVoltageV > 0) {
      const d = voltageDrop(c.dcCurrentA, num(s.dcCableLengthM), num(s.dcCableSizeMm2), c.dcVoltageV, 2);
      out.dc = {
        ok: true, lengthM: num(s.dcCableLengthM), sizeMm2: num(s.dcCableSizeMm2),
        currentA: c.dcCurrentA, voltageV: c.dcVoltageV,
        dropV: d.dropV, percent: d.percent, limitPct: out.dcLimitPct,
        pass: d.percent <= out.dcLimitPct
      };
    } else {
      out.dc = { ok: false, missing: ['non-negative DC length, positive cross-section, string current and voltage'] };
    }
    /* AC run: inverter to the metering point. */
    const phases = c.phases === 3 ? 3 : 1;
    if (has(s.acCableLengthM) && num(s.acCableLengthM) >= 0 && has(s.acCableSizeMm2) && num(s.acCableSizeMm2) > 0 && c.acCurrentA > 0 && c.acVoltageV > 0) {
      const d = voltageDrop(c.acCurrentA, num(s.acCableLengthM), num(s.acCableSizeMm2), c.acVoltageV, phases);
      out.ac = {
        ok: true, lengthM: num(s.acCableLengthM), sizeMm2: num(s.acCableSizeMm2),
        currentA: c.acCurrentA, voltageV: c.acVoltageV, phases,
        dropV: d.dropV, percent: d.percent, limitPct: out.acLimitPct,
        pass: d.percent <= out.acLimitPct
      };
    } else {
      out.ac = { ok: false, missing: ['non-negative AC length, positive cross-section, current and voltage'] };
    }
    out.ok = out.dc.ok && out.ac.ok;
    return out;
  }

  /* =====================================================================
     5. EARTHING - IS 3043:2018
     =====================================================================
     A 3 m pipe electrode 50 mm across in soil of resistivity ρ:
        R = (ρ / 2πL) · [ ln(4L/d) − 1 ]
     which is the formula the standard's own worked example uses. Targets:
     ≤ 5 Ω for a general LV installation, ≤ 1 Ω where a system earth is
     called for, ≤ 10 Ω for a lightning earth. CEA (Measures Relating to
     Safety and Electric Supply) Regulations 2023, regulation 43(vii), require
     two distinct earth connections for the specified apparatus above 250 V
     and up to 650 V. Resistance targets alone do not establish protection
     compliance: bonding, fault-loop impedance and disconnection need checks.
  */
  function electrodeOhm(rho, lengthM, diaM) {
    return (rho / (2 * Math.PI * lengthM)) * (Math.log((4 * lengthM) / diaM) - 1);
  }

  function earthing(s) {
    const targetOhm = num(s.earthTargetOhm, 5);
    const lengthM = num(s.electrodeLengthM, 3);
    const diaM = num(s.electrodeDiaM, 0.05);
    const out = {
      targetOhm, lengthM, diaM,
      twoConnections: true,
      basis: 'IS 3043:2018 - R = (ρ/2πL)·[ln(4L/d) − 1]; two distinct earth connections for specified apparatus >250–650 V (CEA Safety Regulations 2023, 43(vii)); verify bonding, fault-loop impedance and protective disconnection'
    };
    if (!has(s.soilResistivity)) {
      out.ok = false;
      out.missing = ['soil resistivity (measured on site, IS 3043)'];
      return out;
    }
    const rho = num(s.soilResistivity);
    const single = electrodeOhm(rho, lengthM, diaM);
    out.soilResistivity = rho;
    out.singleOhm = single;
    /* Electrodes in parallel do not simply halve: the field of one raises the
       resistance of the next, so the group returns R1/(n·η) where η is the
       field efficiency for electrodes spaced at least twice their length
       apart (0.6–0.8 in IS 3043 practice, so 0.75 is the shipped assumption
       and it is an input). A design that needs an implausible number of pits
       is reported as needing a chemical or deeper electrode instead of a
       number nobody would build. */
    const eta = Math.min(0.95, Math.max(0.4, num(s.electrodeEfficiency, 0.75)));
    out.efficiency = eta;
    const maxPits = 12;
    let count = 1;
    while (count < maxPits && single / (count * eta) > targetOhm) count += 1;
    out.electrodeCount = count;
    out.parallelOhm = single / (count * eta);
    out.pass = out.parallelOhm <= targetOhm;
    out.chemicalRequired = !out.pass;
    out.ok = true;
    return out;
  }

  /* =====================================================================
     6. LIGHTNING - IS/IEC 62305 (IS 2309)
     =====================================================================
     Ng ≈ 0.04 · Td^1.25 flashes/km²/year from the local thunderstorm-day
     count, collection area Ad = LW + 2(L+W)H + πH², expected strikes per
     year Nd = Ng·Ad·10⁻⁶. Whether an LPS is *required* is a risk decision
     (IEC 62305-2) that belongs to the designer - so the numbers are shown
     and the protection parameters for the chosen level are printed instead
     of the app pretending to make that call.
  */
  const LPL = {
    I: { sphere: 20, mesh: 5, down: 10, eff: '99 %' },
    II: { sphere: 30, mesh: 10, down: 10, eff: '97 %' },
    III: { sphere: 45, mesh: 15, down: 15, eff: '91 %' },
    IV: { sphere: 60, mesh: 20, down: 20, eff: '84 %' }
  };

  function lightning(s) {
    const level = LPL[s.lpsClass] ? s.lpsClass : 'IV';
    const out = { lpsClass: level, params: LPL[level], earthOhm: 10 };
    if (!has(s.thunderstormDays)) { out.ok = false; out.missing = ['thunderstorm days per year for the site']; return out; }
    const td = num(s.thunderstormDays);
    const L = num(s.buildingLengthM, 0), W = num(s.buildingWidthM, 0), H = num(s.buildingHeightM, num(s.roofHeightM, 10));
    out.thunderstormDays = td;
    out.ng = 0.04 * Math.pow(td, 1.25);
    if (L > 0 && W > 0) {
      out.collectionAreaM2 = L * W + 2 * (L + W) * H + Math.PI * H * H;
      out.strikesPerYear = out.ng * out.collectionAreaM2 * 1e-6;
    }
    out.ok = true;
    return out;
  }

  /* =====================================================================
     7. ROOF LOAD - MNRE/UPNEDA rooftop specification
     =====================================================================
     "the total load of the structure including PV modules on the terrace is
     less than 60 kg/m²". Modules plus racking over the area the array
     occupies; the roof's own capacity is a structural question this cannot
     answer, so the page says whose job that is.
  */
  function roofLoad(s, count, areaM2) {
    const modules = Number.isFinite(count) ? count : 0;
    const weight = num(s.moduleWeightKg, 28);
    const rack = num(s.rackKgPerM2, 2.5);
    const bench = num(s.roofLoadBenchmarkKgM2, 60);
    const modulesKg = modules * weight;
    const area = areaM2 > 0 ? areaM2 : 0;
    const out = {
      ok: modules > 0 && area > 0,
      moduleCount: modules, moduleWeightKg: weight, rackKgPerM2: rack, benchmarkKgM2: bench,
      modulesKg, rackKg: rack * area,
      kgPerM2: area > 0 ? (modulesKg + rack * area) / area : 0
    };
    out.pass = out.kgPerM2 > 0 && out.kgPerM2 <= bench;
    out.basis = 'MNRE / UPNEDA rooftop technical specification: structure including modules under 60 kg/m²';
    return out;
  }

  /* =====================================================================
     8. THE WHOLE BASIS - and what it means for the export gate
     =====================================================================
     Blocking issues are the ones where a number already proves the design
     wrong: the roof cannot hold the array, a string would exceed the
     inverter, the modules would see more pressure than they are qualified
     for. Everything else that is unknown is advisory, printed as DATA
     REQUIRED on the page so nobody mistakes silence for a clean sheet.
  */
  function report(s, ctx) {
    const c = ctx || {};
    const w = wind(s);
    const l = layout(s, c.moduleCount);
    const st = string(s, { moduleCount: c.moduleCount });
    const cb = cable(s, {
      dcCurrentA: st.ok ? st.designCurrent : 0,
      dcVoltageV: st.ok ? st.dcVoltageV : 0,
      acCurrentA: c.acCurrentA || 0,
      acVoltageV: c.acVoltageV || 0,
      phases: c.phases
    });
    const e = earthing(s);
    const li = lightning(s);
    const r = roofLoad(s, c.moduleCount, l.ok ? l.requiredArea : 0);
    /* Three levels, because two were not enough to be honest without being
       noisy.  blocking  - a number already proves the design wrong; no PDF.
       advisory  - a real suspicion worth a look; the reader may proceed.
       notes     - an input nobody has supplied yet, or a design statement that
                   is simply informing. The page prints DATA REQUIRED for these
                   and the panel lists them, but a document that makes no claim
                   it cannot support has nothing to stop for. */
    const blocking = [], advisory = [], notes = [];

    if (l.ok && l.verdict === 'short') {
      blocking.push({
        id: 'availableArea',
        message: 'The array needs ' + Math.ceil(l.requiredArea) + ' m² with no-shading row spacing (' +
          l.tiltDeg + '° tilt, ' + Math.round(l.geo.altitudeDeg) + '° mid-morning sun, 21 December), but only ' +
          l.availableArea + ' m² is available.'
      });
    } else if (l.ok && l.verdict === 'tight') {
      advisory.push({
        id: 'availableArea',
        message: 'Roof area is ' + Math.ceil(l.requiredArea) + ' m² of shaded array in ' + l.availableArea +
          ' m² - the 0.6 m clear band around it is not yet confirmed.'
      });
    }
    if (st.ok) {
      if (st.impossible) {
        blocking.push({
          id: 'inverterVmaxDc',
          message: 'One module already reaches ' + Math.round(st.vocColdPerModule) +
            ' V open-circuit at ' + num(s.minAmbientC, 0) + ' °C, above this inverter’s ' +
            num(s.inverterVmaxDc) + ' V limit - no string of these modules can be built. (IEC 62548)'
        });
      } else if (st.overVoltage) {
        blocking.push({
          id: 'inverterVmaxDc',
          message: 'A string of ' + st.seriesPerString + ' modules reaches ' + Math.round(st.vocColdString) +
            ' V open-circuit at ' + num(s.minAmbientC, 0) + ' °C - above the inverter limit of ' + num(s.inverterVmaxDc) +
            ' V. The input stage fails on the first cold morning.'
        });
      }
      if (st.belowMppt) {
        blocking.push({
          id: 'mpptMinV',
          message: 'At ' + num(s.maxCellC, 65) + ' °C cell temperature a string of ' + st.seriesPerString +
            ' modules falls to ' + Math.round(st.vmpHotString) + ' V, below the ' + num(s.mpptMinV) +
            ' V MPPT floor - the inverter would stop tracking.'
        });
      }
      if (st.iscOverload) {
        blocking.push({
          id: 'inverterMaxCurrentA',
          message: st.parallelStringsPerMppt + (st.parallelStringsPerMppt === 1 ? ' string on one MPPT carries ' : ' strings on one MPPT carry ') +
            st.mpptCurrent.toFixed(1) + ' A of short-circuit current (Isc, STC), ' +
            'above the inverter’s ' + st.inverterMaxCurrentA + ' A per-MPPT Isc limit.'
        });
      }
      if (st.perUnitOverloaded) {
        blocking.push({
          id: 'inverterCount',
          message: st.inverterCount + ' inverter' + (st.inverterCount === 1 ? '' : 's') +
            ' would each carry ' + st.kwpPerInverter.toFixed(2) + ' kWp, above this inverter’s ' +
            st.maxDcKw + ' kW maximum DC input power.'
        });
      }
      if (st.mpptShort) {
        blocking.push({
          id: 'inverterCount',
          message: st.inverterBank
            ? st.strings + ' strings across the bank’s ' + st.mpptCount + ' MPPT input' +
              (st.mpptCount === 1 ? '' : 's') + ' needs more than one string on an input - check the per-MPPT pairing.'
            : st.strings + ' strings across ' + st.inverterCount + ' inverter' +
              (st.inverterCount === 1 ? '' : 's') + ' leaves ' + st.stringsPerInverter +
              ' strings per unit against ' + st.mpptCount + ' MPPT input' + (st.mpptCount === 1 ? '' : 's') + '.'
        });
      }
      const bk = st.inverterBank;
      if (bk) {
        const grouped = [];
        bk.units.forEach((u) => {
          const g = grouped.find((x) => x.model === u.model && x.kw === u.kw);
          if (g) { g.units += 1; g.strings += u.strings; }
          else grouped.push({ model: u.model, kw: u.kw, units: 1, strings: u.strings });
        });
        if (bk.phase === 0) {
          blocking.push({
            id: 'inverterCount',
            message: 'The mixed inverter bank mixes single-phase and three-phase units. Use units of the same AC phase on one installation.'
          });
        }
        if (bk.unplaced > 0) {
          blocking.push({
            id: 'inverterCount',
            message: bk.unplaced + ' string' + (bk.unplaced === 1 ? '' : 's') +
              ' cannot be placed on any unit without exceeding that unit’s maximum DC input power. ' +
              'The mixed bank is too small for this array - add a unit or reduce the array.'
          });
        }
        const effVmax = bk.vmax > 0 ? bk.vmax : num(s.inverterVmaxDc, null);
        const effMpptMin = bk.mpptMin > 0 ? bk.mpptMin : num(s.mpptMinV, null);
        notes.push({
          id: 'inverterCount',
          message: 'Mixed inverter bank: ' + bk.count + ' ' + (bk.count === 1 ? 'unit' : 'units') + ', ' + bk.totalKw + ' kW total (' +
            grouped.map((g) => (g.units > 1 ? g.units + ' × ' : '') + g.model + ' ' + g.kw + ' kW').join(', ') +
            '); strings placed ' + grouped.map((g) => (g.units > 1 ? g.units + ' × ' : '') + g.model + ': ' + g.strings).join(', ') +
            '; ' + bk.mpptTotal + ' MPPT inputs' +
            (effVmax !== null && effMpptMin !== null ? '; shared DC window ' + effVmax + ' V max, MPPT floor ' + effMpptMin + ' V' : '') +
            (bk.maxIscA !== null ? ', ' + bk.maxIscA + ' A per-MPPT Isc limit' : '') + '.'
        });
        if (bk.limitGaps.length) {
          advisory.push({
            id: 'inverterCount',
            message: bk.limitGaps.join(', ') + ' publish no DC voltage window in the catalogue, so the shared window uses the strictest published figures. Verify the missing limits on that datasheet.'
          });
        }
      }
      const pl = st.optimizer;
      if (pl && pl.active && !pl.ok) {
        advisory.push({ id: 'optimizerSystem', message: optimizerIssueText(pl) });
      } else if (pl && pl.active && pl.ok) {
        if (st.optimizerOverPower) {
          blocking.push({
            id: 'optimizerModel',
            message: 'A string of ' + st.seriesPerString + ' modules is ' + st.stringKwp.toFixed(2) +
              ' kWp, above the ' + pl.model + ' per-string maximum of ' + pl.maxKwString + ' kW (' + pl.ratedSource + ').'
          });
        }
        if (st.optimizerUnderRated) {
          blocking.push({
            id: 'optimizerModel',
            message: 'These modules are ' + num(s.moduleWattage) + ' Wp, above the ' + pl.model +
              ' rating of ' + pl.ratedW + ' W (' + pl.ratedSource + ').'
          });
        }
        if (st.optimizerTooLong) {
          blocking.push({
            id: 'optimizerModel',
            message: 'A string of ' + st.seriesPerString + ' modules needs ' + st.optimizerCountPerString +
              ' × ' + pl.model + ', above the published maximum of ' + pl.maxPerString + ' per string.'
          });
        }
        if (st.optimizerTooShort) {
          advisory.push({
            id: 'optimizerModel',
            message: 'A string of ' + st.seriesPerString + ' modules uses only ' + st.optimizerCountPerString +
              ' × ' + pl.model + ', below the published minimum of ' + pl.minPerString + ' per string.'
          });
        }
        if (pl.mismatch) {
          advisory.push({
            id: 'optimizerModel',
            message: pl.model + ' is not the optimizer this inverter’s datasheet pairs with (' + pl.pairedModel +
              '). Confirm the combination with the manufacturer before quoting.'
          });
        }
        const oc = st.optimizerCounts;
        if (oc && oc.total > 0) {
          notes.push({
            id: 'optimizerSystem',
            message: 'Optimizers: ' + oc.total + ' × ' + pl.model + ' — ' + oc.perString + ' per string, ' +
              oc.strings + ' string' + (oc.strings === 1 ? '' : 's') + ', ' +
              oc.perUnit + ' module' + (oc.perUnit === 1 ? '' : 's') + ' per unit' +
              (pl.busV ? ', ' + pl.busV + ' V string bus' : '') +
              (oc.spareSlots ? '; ' + oc.spareSlots + ' module position' + (oc.spareSlots === 1 ? '' : 's') + ' unused.' : '.')
          });
        }
      }
      if (st.inverterCount > 1) {
        const row = inverterRow(s);
        notes.push({
          id: 'inverterCount',
          message: 'Inverter bank: ' + st.inverterCount + ' × ' + ((row && row.model) || 'selected inverter') +
            ' — ' + st.kwpPerInverter.toFixed(2) + ' kWp and ' + st.stringsPerInverter + ' string' +
            (st.stringsPerInverter === 1 ? '' : 's') + ' each, across ' + st.mpptCount + ' MPPT input' +
            (st.mpptCount === 1 ? '' : 's') + ' per unit.'
        });
      }
    } else {
      notes.push({
        id: 'moduleVoc',
        message: 'DATA REQUIRED - string design cannot be checked: add the module Voc/Vmp/Isc/Imp and the inverter DC limits (' +
          st.missing.join(', ') + ').'
      });
    }
    if (w.ok && w.moduleOverloaded) {
      blocking.push({
        id: 'moduleLoadClassPa',
        message: 'IS 875 wind uplift on the array is ' + Math.round(w.factoredUplift) + ' N/m² (' +
          w.vb + ' m/s basic speed, ' + w.zoneFactor + '× ' + w.roofZone + ' zone), above the module’s ' +
          w.moduleRatingPa + ' Pa IEC 61215 mechanical-load rating.'
      });
    }
    if (!w.ok) notes.push({ id: 'windSpeed', message: 'DATA REQUIRED - wind load is not calculated: ' + w.missing.join(', ') + '.' });
    else if (w.heightM >= 50) {
      notes.push({ id: 'buildingHeightM', message: 'Static wind screening only: a structural engineer must assess high-rise dynamic response, terrain fetch and site-specific pressure coefficients.' });
    }
    if (cb.dc.ok && !cb.dc.pass) {
      advisory.push({ id: 'dcCableSizeMm2', message: 'DC voltage drop is ' + cb.dc.percent.toFixed(2) + ' %, above the ' + cb.dc.limitPct + ' % design limit.' });
    } else if (!cb.dc.ok) notes.push({ id: 'dcCableLengthM', message: 'DATA REQUIRED - DC voltage drop is not checked: ' + cb.dc.missing.join(', ') + '.' });
    if (cb.ac.ok && !cb.ac.pass) {
      advisory.push({ id: 'acCableSizeMm2', message: 'AC voltage drop is ' + cb.ac.percent.toFixed(2) + ' %, above the project screening target of ' + cb.ac.limitPct + ' %.' });
    } else if (!cb.ac.ok) notes.push({ id: 'acCableLengthM', message: 'DATA REQUIRED - AC voltage drop is not checked: ' + cb.ac.missing.join(', ') + '.' });
    if (!e.ok) notes.push({ id: 'soilResistivity', message: 'DATA REQUIRED - earthing design needs ' + e.missing.join(', ') + '.' });
    else if (e.chemicalRequired) notes.push({
      id: 'soilResistivity',
      message: 'Earthing: ' + e.singleOhm.toFixed(1) + ' Ω for one ' + e.lengthM + ' m pipe electrode at ' +
        e.soilResistivity + ' Ω·m - the ' + e.targetOhm + ' Ω target is not reachable with pipe electrodes alone. ' +
        'A chemical or deeper electrode design is required (IS 3043).'
    });
    else notes.push({
      id: 'soilResistivity',
      message: 'Earthing: ' + e.electrodeCount + ' × ' + e.lengthM + ' m pipe electrode at ' + e.soilResistivity +
        ' Ω·m gives ≈' + e.parallelOhm.toFixed(1) + ' Ω against the ' + e.targetOhm + ' Ω target (IS 3043).'
    });
    if (li.ok && li.strikesPerYear) {
      notes.push({
        id: 'lpsClass',
        message: 'Lightning: ≈' + li.strikesPerYear.toExponential(1) + ' strikes/yr expected on this collection area. ' +
          'If an LPS is provided, LPL ' + li.lpsClass + ' means ' + li.params.mesh + ' m mesh, ' + li.params.sphere +
          ' m rolling sphere, down conductors within ' + li.params.down + ' m, earth ≤ ' + li.earthOhm + ' Ω.'
      });
    }
    if (!r.pass) notes.push({ id: 'moduleWeightKg', message: 'DATA REQUIRED - roof load is not checked: module weight and array area are needed.' });

    return {
      wind: w, layout: l, string: st, cable: cb, earthing: e, lightning: li, roofLoad: r,
      blocking, advisory, notes
    };
  }

  root.Engineering = {
    report, wind, shadow, layout, string, cable, earthing, lightning, roofLoad,
    optimizerPlan, optimizerPlanCounts, inverterMpptCount, inverterBankPlan,
    voltageDrop, electrodeOhm, solarAltitude, moduleAreaEach,
    K2, LPL, RHO_CU_70, WINTER_DECLINATION, ZONE_FACTOR,
    k2For
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Engineering;
})(typeof self !== 'undefined' ? self
  : (typeof globalThis !== 'undefined' ? globalThis : this));
