/* ==========================================================================
   Quotation Studio — the rate model (₹/Wp by capacity and by consumer type)

   ONE model, TWO surfaces. The gallery's quick estimate and the quotation
   editor both answer "what does a kWp cost?" and must never answer it
   differently, so the curve lives here and nowhere else:

     assets/js/estimate-calculator.js  prices the customer-facing estimate
     assets/js/pricing-auto.js         offers the same rate in the quotation
                                       editor (editable, resettable)

   Owner's model (stated 2026-11-05):
     - the whole business lives in a ₹45–₹63.6/Wp band, never outside it;
     - the rate softens with capacity by a PERCENTAGE (degradation-style),
       never as a straight line "1 kW = 63, 100 kW = 45";
     - subsidy and non-subsidy work on separate curves with their own floors;
     - 100 kW, 500 kW and anything larger sit exactly on the floor, so a bad
       retune can never produce a ₹30 or ₹20 rate;
     - slowing the drop matters as much as the floor: the first version reached
       ₹45 by 20 kW, which was too steep, so both bands now spend their whole
       runway reaching the floor at 100 kW.

   A band is described ONLY by the numbers the business owns:

       anchor             ₹/Wp at 1 kW — the top of the band
       floor              the lowest ₹/Wp the band may ever reach
       reachesFloorAtKwp  the capacity at which the floor is reached

   and the percentage is SOLVED from them, never typed:

       step = 1 - (floor / anchor) ^ (1 / (breakpoint - 1))
       rate(kWp) = anchor × (1 - step) ^ (kWp - 1)

   so the curve lands exactly on its own floor at its own breakpoint, and a
   retune is editing a floor or a breakpoint. A double clamp then pins every
   answer inside [floor, anchor] for every input, including a broken one.
   ========================================================================== */
'use strict';

(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) { module.exports = factory(); }
  else { root.RateModel = factory(); }
}(typeof self !== 'undefined' ? self : this, function () {

  /* ₹/Wp at 1 kW, ex-GST — the top of both bands, and the quotation's default. */
  const ANCHOR = 63.6;

  const BANDS = {
    /* residential + RWA / housing society: subsidy applies, floor ₹60/Wp */
    subsidy: { floor: 60, reachesFloorAtKwp: 100 },
    /* commercial + industrial: no subsidy, floor ₹45/Wp */
    nonsubsidy: { floor: 45, reachesFloorAtKwp: 100 }
  };

  /* The one number that is never crossed anywhere: the lowest rate the business
     sells at, whichever band and whichever surface. Presets and hand-typed
     prices are allowed to sit anywhere above it. */
  const ABSOLUTE_FLOOR = Math.min.apply(null, Object.keys(BANDS).map(function (k) { return BANDS[k].floor; }));

  /* Default electricity tariff (₹/unit) by customer category when no capacity
     is specified (e.g. bill-first sizing on the gallery quick calculator).
     Quotation spells housing societies `rwa`; gallery spells them `society`. */
  const TARIFFS = {
    residential: 9.5,
    rwa: 15,
    society: 15,
    commercial: 10,
    industrial: 10
  };

  /* Maharashtra / Pune MSEDCL (Mahavitaran) FY 2026-27 capacity-slab schedule
     (MERC Case No. 75 of 2025, effective 1 April 2026 — variable energy +
     wheeling + electricity duty, net of daytime solar-hour ToD adjustments):
       - Residential LT-I(B): telescopic monthly slabs (0–100, 101–300,
         301–500, >500 units/mo + ₹1.60/u wheeling + 16% ED) mapped by kWp.
       - RWA / Housing Society LT-I(B): common-load meters (lifts, pumps,
         corridor lighting) predominantly in upper 301–500 & >500 u/mo slabs.
       - Commercial LT-II(A/B/C) & HT-II: ≤20 kW, >20–50 kW, >50–150 kW, >150 kW.
       - Industrial LT-V(A/B) & HT-I(A): ≤20 kW, >20–100 kW, >100 kW. */
  const TARIFF_SLABS = {
    residential: [
      { maxKwp: 1.5,      rate: 8.5,  slab: 'MSEDCL LT-I ≤1.5 kW' },
      { maxKwp: 2.5,      rate: 10.5, slab: 'MSEDCL LT-I >1.5–2.5 kW' },
      { maxKwp: 4.5,      rate: 12.5, slab: 'MSEDCL LT-I >2.5–4.5 kW' },
      { maxKwp: 7.5,      rate: 14.5, slab: 'MSEDCL LT-I >4.5–7.5 kW' },
      { maxKwp: Infinity, rate: 16.5, slab: 'MSEDCL LT-I >7.5 kW' }
    ],
    rwa: [
      { maxKwp: 5,        rate: 14.5, slab: 'MSEDCL LT-I society ≤5 kW' },
      { maxKwp: 20,       rate: 16.5, slab: 'MSEDCL LT-I society >5–20 kW' },
      { maxKwp: Infinity, rate: 18,   slab: 'MSEDCL LT-I society >20 kW' }
    ],
    commercial: [
      { maxKwp: 20,       rate: 11,   slab: 'MSEDCL LT-II(A) ≤20 kW' },
      { maxKwp: 50,       rate: 14.5, slab: 'MSEDCL LT-II(B) >20–50 kW' },
      { maxKwp: 150,      rate: 16.5, slab: 'MSEDCL LT-II(C) >50–150 kW' },
      { maxKwp: Infinity, rate: 15,   slab: 'MSEDCL HT-II >150 kW' }
    ],
    industrial: [
      { maxKwp: 20,       rate: 8.5,  slab: 'MSEDCL LT-V(A) ≤20 kW' },
      { maxKwp: 100,      rate: 10,   slab: 'MSEDCL LT-V(B) >20–100 kW' },
      { maxKwp: Infinity, rate: 9.5,  slab: 'MSEDCL HT-I >100 kW' }
    ]
  };
  TARIFF_SLABS.society = TARIFF_SLABS.rwa;

  function tariffInfo(type, kwp) {
    const hasCat = Object.prototype.hasOwnProperty.call(TARIFFS, type);
    const fallbackRate = hasCat ? TARIFFS[type] : TARIFFS.residential;
    const key = Object.prototype.hasOwnProperty.call(TARIFF_SLABS, type) ? type : 'residential';
    const size = (kwp === undefined || kwp === null || kwp === '') ? NaN : Number(kwp);
    if (!Number.isFinite(size) || size <= 0) {
      return { rate: fallbackRate, slab: key === 'society' || key === 'rwa' ? 'housing society' : key };
    }
    const rows = TARIFF_SLABS[key];
    for (let i = 0; i < rows.length; i++) {
      if (size <= rows[i].maxKwp) return { rate: rows[i].rate, slab: rows[i].slab };
    }
    const last = rows[rows.length - 1];
    return { rate: last.rate, slab: last.slab };
  }

  function tariffFor(type, kwp) {
    return tariffInfo(type, kwp).rate;
  }

  /* The quotation spells the housing society as `rwa`; the gallery spells it
     `society`. Both are subsidy band. */
  function bandOf(type) {
    return (type === 'residential' || type === 'society' || type === 'rwa') ? 'subsidy' : 'nonsubsidy';
  }

  /** ₹/Wp for a capacity in kWp, always inside the band's floor..anchor. */
  function ratePerWp(type, kwp) {
    const band = BANDS[bandOf(type)];
    let size = Number(kwp);
    /* An unknown, negative or sub-1 capacity prices at the anchor, never NaN. */
    if (!Number.isFinite(size) || size < 1) size = 1;
    /* At and beyond the breakpoint the answer IS the floor - not the floor plus
       a floating-point crumb. Stated, not left to luck. */
    if (size >= band.reachesFloorAtKwp) return band.floor;
    const span = Math.max(band.reachesFloorAtKwp - 1, 1);      /* 1 kW is the anchor */
    const step = 1 - Math.pow(band.floor / ANCHOR, 1 / span);
    const rate = ANCHOR * Math.pow(1 - step, size - 1);
    /* Hard band: whatever the size, whatever the band, whatever a future edit
       does to the maths above, the rate cannot leave [floor, anchor]. */
    return Math.min(Math.max(rate, band.floor), ANCHOR);
  }

  return {
    anchor: ANCHOR,
    absoluteFloor: ABSOLUTE_FLOOR,
    bands: BANDS,
    bandOf: bandOf,
    ratePerWp: ratePerWp,
    tariffs: TARIFFS,
    tariffSlabs: TARIFF_SLABS,
    tariffInfo: tariffInfo,
    tariffFor: tariffFor
  };
}));
