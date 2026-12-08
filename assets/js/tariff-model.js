/* ==========================================================================
   Quotation Studio — MSEDCL / MSEB retail tariff model (FY 2026-27)

   WHY THIS FILE EXISTS
     A dealer prices the system in ₹/Wp (rate-model.js). The customer's saving
     per unit is a SEPARATE question, and it is the one place a quotation most
     often lies. This file holds the retail tariff the way the regulator
     publishes it, so the studio can answer "what is a unit worth here?" from
     the customer's own category instead of a remembered average.

   SOURCE (verified online, December 2026)
     MERC Order, Case No. 75 of 2025, dated 25 March 2026 — "Revised
     category-wise Tariffs for FY 2026-27, effective from 1 April 2026"
     (post-remand review of the MYT order of 28 March 2025, Case 217/2024).
     https://merc.gov.in/wp-content/uploads/2026/03/MSEDCL-Order_75-of-2025_25032026.pdf

   HOW A UNIT IS PRICED
     variable charge = energy charge + wheeling charge      (per kWh / kVAh)
     residential     : telescopic slabs, electricity duty 16 % on consumption
     commercial      : flat energy charge, duty 21 %, ToSE ₹0.29/unit
     The fixed charge is NOT part of a unit's value: it is paid whether the
     meter runs or not, so solar does not take it away.

   WHAT SOLAR ACTUALLY SAVES
     Every unit the array produces displaces a unit bought at the customer's
     MARGINAL slab — the highest slab the household already reaches. That is
     why `presets()` lists the slabs from the top down instead of publishing
     one "average" number that fits nobody, while `suggestFor(type, ctx)`
     matches the customer's actual monthly bill / system capacity to the right
     LT-I(B) slab or LT-II(A/B/C) commercial load tier.

   ToD (time-of-day), FY 2026-27:
     09:00–17:00 solar hours : −15 % (Apr–Sep), −25 % (Oct–Mar) on energy
                               charge; LT residential/group housing get a
                               flat ₹0.85/unit rebate on those hours instead
     17:00–24:00 peak        : +20 % (+25 % for commercial and industrial)
     Under net metering an exported unit is settled at the tariff, not at the
     ToD rate, so this file does not apply ToD to the saving — it states it.

   GRID SUPPORT CHARGE (MSEDCL, FY 2026-27)
     ₹1.96/unit on total solar generation for LT rooftop consumers with
     sanctioned load above 10 kW (HT: ₹1.42). It reduces the net saving and is
     reported separately, never folded silently into the tariff.
   ========================================================================== */
'use strict';

(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) { module.exports = factory(); }
  else { root.TariffModel = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {

  const ORDER = 'MERC Case No. 75 of 2025 (25 Mar 2026), FY 2026-27, w.e.f. 1 Apr 2026';
  const FY = 'FY 2026-27';

  /* Electricity duty is a percentage of consumption charges (fixed + energy +
     wheeling + FAC). Only the variable part matters for a solar saving. */
  const DUTY_PCT = { residential: 16, commercial: 21, 'commercial-b': 21, 'commercial-c': 21, industrial: 0, rwa: 16, society: 16 };
  const DUTY_LABEL = {
    residential: 'Electricity duty 16%',
    commercial: 'Electricity duty 21% + ToSE ₹0.29/unit',
    'commercial-b': 'Electricity duty 21% + ToSE ₹0.29/unit',
    'commercial-c': 'Electricity duty 21% + ToSE ₹0.29/unit',
    industrial: 'Energy + wheeling only — duty and ToD are taken from the bill',
    rwa: 'Electricity duty 16%',
    society: 'Electricity duty 16%'
  };

  /* LT-I(B) Residential — telescopic. `upTo` is the upper bound of the slab in
     units per month; the last slab is open-ended. */
  const LT1B_SLABS = [
    { upTo: 100, energy: 3.96, wheeling: 1.60, label: '1–100 units' },
    { upTo: 300, energy: 10.80, wheeling: 1.60, label: '101–300 units' },
    { upTo: 500, energy: 15.03, wheeling: 1.60, label: '301–500 units' },
    { upTo: Infinity, energy: 17.53, wheeling: 1.60, label: 'above 500 units' }
  ];

  /* Non-residential LT-II and HT I(A). Commercial is a flat energy charge with
     a wheeling charge; industrial is quoted per kVAh at HT. */
  const CATEGORIES = {
    residential: { code: 'LT-I(B)', kind: 'slab', slabs: LT1B_SLABS, dutyPct: 16, fixedSingle: 130, fixedThree: 435 },
    rwa: { code: 'LT-I(B) (common area)', kind: 'slab', slabs: LT1B_SLABS, dutyPct: 16, fixedSingle: 130, fixedThree: 435 },
    society: { code: 'LT-I(B) (common area)', kind: 'slab', slabs: LT1B_SLABS, dutyPct: 16, fixedSingle: 130, fixedThree: 435 },
    commercial: { code: 'LT-II(A) 0–20 kW', kind: 'flat', energy: 8.51, wheeling: 1.60, tose: 0.29, dutyPct: 21, fixed: 540 },
    'commercial-b': { code: 'LT-II(B) 20–50 kW', kind: 'flat', energy: 12.40, wheeling: 1.52, tose: 0.29, dutyPct: 21, fixed: 550 },
    'commercial-c': { code: 'LT-II(C) above 50 kW', kind: 'flat', energy: 14.89, wheeling: 1.52, tose: 0.29, dutyPct: 21, fixed: 550 },
    industrial: { code: 'HT I(A) up to 33 kV', kind: 'flat', energy: 8.44, wheeling: 0.81, tose: 0, dutyPct: 0, fixed: 0, perKVAh: true }
  };

  /* ToD, stated rather than applied (see header). */
  const TOD = {
    solarHours: '09:00–17:00',
    solarRebatePct: { aprToSep: 15, octToMar: 25 },
    residentialSolarRebatePerUnit: 0.85,
    peakHours: '17:00–24:00',
    peakSurchargePct: 20,
    peakSurchargeCommercialIndustrialPct: 25
  };

  /* FY 2026-27 grid support charge on rooftop solar generation, ₹/unit. */
  const GRID_SUPPORT_CHARGE = { lt: 1.96, ht: 1.42, appliesAboveSanctionedKw: 10 };

  function num(v, d) {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : (d !== undefined ? d : 0);
  }

  function resolveCategoryKey(type, capacityKw) {
    const raw = String(type || 'residential').trim().toLowerCase();
    const cap = num(capacityKw, NaN);
    if (raw === 'commercial' && Number.isFinite(cap) && cap > 0) {
      if (cap > 50) return 'commercial-c';
      if (cap > 20) return 'commercial-b';
      return 'commercial';
    }
    return CATEGORIES[raw] ? raw : 'residential';
  }

  function categoryFor(type, capacityKw) {
    const key = resolveCategoryKey(type, capacityKw);
    return { key, ...CATEGORIES[key] };
  }

  /** Variable charge (₹/unit, before duty) for a flat category or a slab. */
  function variableRate(type) {
    const c = categoryFor(type);
    if (c.kind === 'flat') return c.energy + c.wheeling;
    /* No units given: the highest slab is the marginal unit, which is the one
       a solar array displaces first. */
    const top = c.slabs[c.slabs.length - 1];
    return top.energy + top.wheeling;
  }

  /** Variable charge for slab index i (0-based), before duty. */
  function slabRate(type, index) {
    const c = categoryFor(type);
    if (c.kind !== 'slab') return variableRate(type);
    const s = c.slabs[Math.max(0, Math.min(index, c.slabs.length - 1))];
    return s.energy + s.wheeling;
  }

  /** Duty + ToSE on a variable charge, so the saving is a real rupee. */
  function withDuty(rate, type) {
    const c = categoryFor(type);
    const pct = (c.dutyPct != null ? c.dutyPct : (DUTY_PCT[c.key] != null ? DUTY_PCT[c.key] : 16));
    return rate * (1 + pct / 100) + (c.tose || 0);
  }

  /** Blended ₹/unit (energy + wheeling, before duty) for a monthly consumption. */
  function blendedRate(type, monthlyUnits) {
    const c = categoryFor(type);
    const units = Math.max(0, num(monthlyUnits, 0));
    if (c.kind !== 'slab') return variableRate(type);
    if (!units) return variableRate(type);
    let remaining = units, prev = 0, cost = 0;
    for (const s of c.slabs) {
      if (remaining <= 0) break;
      const span = Math.min(remaining, s.upTo - prev);
      if (span > 0) { cost += span * (s.energy + s.wheeling); remaining -= span; }
      prev = s.upTo;
    }
    const billed = Math.min(units, prev === Infinity ? units : prev);
    return billed > 0 ? cost / billed : variableRate(type);
  }

  /** Exact piecewise-linear inversion of monthlyBill (net of fixed charge) -> monthly kWh. */
  function unitsFromBill(type, monthlyBillRupees, capacityKw) {
    const bill = num(monthlyBillRupees, NaN);
    if (!Number.isFinite(bill) || bill <= 0) return 0;
    const c = categoryFor(type, capacityKw);
    const cap = num(capacityKw, 0);
    let fixedWithDuty = 0;
    if (c.kind === 'slab') {
      const baseFixed = cap > 5 ? (c.fixedThree || 435) : (c.fixedSingle || 130);
      fixedWithDuty = baseFixed * (1 + (c.dutyPct || 16) / 100);
    } else if (c.fixed) {
      fixedWithDuty = c.fixed * (1 + (c.dutyPct || 0) / 100);
    }
    const varBill = Math.max(0, bill - fixedWithDuty);
    if (varBill <= 0) return 0;
    if (c.kind === 'flat') {
      const unitRate = withDuty(variableRate(c.key), c.key);
      return unitRate > 0 ? varBill / unitRate : 0;
    }
    let remMoney = varBill, prev = 0, totalUnits = 0;
    for (const s of c.slabs) {
      if (remMoney <= 0) break;
      const unitCost = withDuty(s.energy + s.wheeling, c.key);
      const maxSpan = s.upTo === Infinity ? Infinity : (s.upTo - prev);
      const maxCost = maxSpan === Infinity ? Infinity : maxSpan * unitCost;
      if (remMoney >= maxCost) {
        totalUnits += maxSpan;
        remMoney -= maxCost;
        prev = s.upTo;
      } else {
        totalUnits += remMoney / unitCost;
        remMoney = 0;
        break;
      }
    }
    return totalUnits;
  }

  /**
   * The rates a quotation may use for this customer, best first.
   * Each preset is the tariff a unit is ACTUALLY worth there, duty included,
   * with its derivation spelled out so the sheet can show its work.
   */
  function presets(type, capacityKw) {
    const c = categoryFor(type, capacityKw);
    if (c.kind === 'flat') {
      const rate = c.energy + c.wheeling;
      return [{
        key: c.key,
        label: c.code + ' — ₹' + c.energy.toFixed(2) + ' energy' + (c.wheeling ? ' + ₹' + c.wheeling.toFixed(2) + ' wheeling' : '') +
          (c.tose ? ' + ₹' + c.tose.toFixed(2) + ' ToSE' : '') + (c.dutyPct ? ' + ' + c.dutyPct + '% duty' : ' (duty from the bill)'),
        value: Math.round(withDuty(rate, c.key) * 100) / 100,
        source: ORDER
      }];
    }
    /* Highest slab first: it is the marginal unit, and the honest default when
       no bill or system size is supplied yet. */
    return c.slabs.slice().reverse().map((s) => ({
      key: c.key,
      upTo: s.upTo,
      slabLabel: s.label,
      label: c.code + ' ' + s.label + ' — ₹' + s.energy.toFixed(2) + ' + ₹' + s.wheeling.toFixed(2) +
        ' wheeling + ' + (c.dutyPct != null ? c.dutyPct : 16) + '% duty',
      value: Math.round(withDuty(s.energy + s.wheeling, c.key) * 100) / 100,
      source: ORDER
    }));
  }

  /**
   * Context-aware MSEDCL tariff suggestion:
   * - `suggestFor('residential')` (no context) returns the top marginal slab (₹22.19)
   * - `suggestFor(type, { capacityKw, monthlyUnits, monthlyBill, genFactor })` (or a numeric capacityKw)
   *   picks LT-II(A/B/C) for commercial >20/>50 kW and matches residential/RWA monthly
   *   consumption to the exact MERC LT-I(B) marginal slab.
   */
  function suggestFor(type, context) {
    if (context === undefined || context === null) {
      return presets(type)[0] || null;
    }
    const opts = typeof context === 'number' || typeof context === 'string'
      ? { capacityKw: num(context, NaN) }
      : context;
    const capKw = num(opts.capacityKw, NaN);
    const c = categoryFor(type, capKw);
    const list = presets(type, capKw);
    if (!list.length) return null;

    let chosen = list[0];
    if (c.kind === 'slab') {
      let monthlyUnits = num(opts.monthlyUnits, 0);
      if (!(monthlyUnits > 0) && num(opts.monthlyBill, 0) > 0) {
        monthlyUnits = unitsFromBill(c.key, opts.monthlyBill, capKw);
      }
      if (!(monthlyUnits > 0) && Number.isFinite(capKw) && capKw > 0) {
        const gf = num(opts.genFactor, 1500);
        const plantMonthly = (capKw * (gf > 0 ? gf : 1500)) / 12;
        monthlyUnits = (c.key === 'rwa' || c.key === 'society') ? Math.max(320, plantMonthly) : plantMonthly;
      }
      if (monthlyUnits > 0) {
        /* `list` is ordered top-down (Infinity, 500, 300, 100); find the lowest slab whose upTo covers monthlyUnits. */
        const asc = list.slice().reverse();
        const match = asc.find((p) => monthlyUnits <= p.upTo);
        if (match) chosen = match;
      }
    }

    const gridSupportNote = Number.isFinite(capKw) && capKw > GRID_SUPPORT_CHARGE.appliesAboveSanctionedKw
      ? ('MSEDCL Grid Support Charge ₹' + (c.perKVAh ? GRID_SUPPORT_CHARGE.ht : GRID_SUPPORT_CHARGE.lt).toFixed(2) + '/unit applies above 10 kW sanctioned load')
      : '';
    return gridSupportNote ? { ...chosen, gridSupportNote } : chosen;
  }

  /** What a month of units costs under this tariff, duty included. */
  function monthlyBill(type, monthlyUnits) {
    const c = categoryFor(type);
    if (c.kind === 'flat') return monthlyUnits * withDuty(variableRate(c.key), c.key);
    const units = Math.max(0, num(monthlyUnits, 0));
    let remaining = units, prev = 0, cost = 0;
    for (const s of c.slabs) {
      if (remaining <= 0) break;
      const span = Math.min(remaining, s.upTo - prev);
      if (span > 0) { cost += span * withDuty(s.energy + s.wheeling, c.key); remaining -= span; }
      prev = s.upTo;
    }
    return cost;
  }

  const api = {
    FY, ORDER, CATEGORIES, LT1B_SLABS, TOD, GRID_SUPPORT_CHARGE, DUTY_PCT, DUTY_LABEL,
    resolveCategoryKey, categoryFor, variableRate, slabRate, withDuty, blendedRate, unitsFromBill, presets, suggestFor, monthlyBill
  };
  return api;
}));
