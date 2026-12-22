/* ==========================================================================
   Quotation Studio - Form State Helpers
   --------------------------------------------------------------------------
   Low-level bridge between the DOM form and plain objects:
     - DEFAULTS mirror the input ids in quotation.html
     - collectForm()/applyForm() read/write every field
     - export/import of proposal files now goes through Proposals (model.js)

   Persistence itself lives in model.js (one proposal = one blob).
   ========================================================================== */
'use strict';

(function (root) {
  const DEFAULTS = {
    ...root.Bess.DEFAULTS,
    ...root.AdditionalSystems.DEFAULTS,
    /* ---- Branding ---- */
    companyName: 'KTM Energy Experts',
    companyTagline: 'Govt. Approved Solar EPC Contractor | Est. 2015',
    companyPhone: '+91 93094 86769',
    companyEmail: 'enquiry@ktmenergyexperts.com',
    companyAddress: 'Office No. 502, Vantage Towers C, Bramhacorp, Bavdhan, Pune - 411021, Maharashtra',
    companyWebsite: 'www.ktmenergyexperts.com',
    statYears: '11+',
    statProjects: '200+',
    statCapacity: '20+ MW',
    prepName: '',
    /* ---- Customer & proposal ---- */
    customerType: 'residential',
    coverSystemType: 'auto',
    custName: '',
    /* Audio greeting honourific: auto-detect from the name (salutation.js),
       or a fixed sir / ma'am / ji / none. */
    custSalutation: 'auto', custSalutationCustom: '',
    /* Optional: exactly how the audio greeting should say the name. OS voices
       often stumble over Latin-spelled Indian names, so the dealer can type
       the name in its own script (e.g. रुशिकेश) once and it reads naturally. */
    custSpokenName: '',
    custAddress: '',
    propDate: '',
    propRef: '',
    propVersion: '1.0',
    validityDays: '15',
    monthlyBill: '',
    /* ---- System design ---- */
    capacity: '7',
    genFactor: '1460',
    moduleMake: 'Waaree',
    moduleModel: 'Bi-55-545',
    moduleWattage: '545',
    moduleTech: 'Mono PERC',
    moduleLengthMm: '2272',
    moduleWidthMm: '1133',
    inverterMake: 'Sungrow',
    inverterModel: 'SG7.0RT',
    inverterKw: '',
    /* Blank = the smallest inverter bank the datasheet supports. */
    inverterCount: '',
    /* Mixed-rating bank: the listed units govern the design instead of the
       single inverter above. Empty = the single-inverter path. */
    inverterMixed: false,
    inverterBankMode: 'auto',
    inverterBank: '',
    optimizerSystem: 'none',
    optimizerModel: '',
    mountMake: 'Hot-Dip GI / Aluminum-ARS Solartech make',
    cableMake: 'Polycab',
    roofType: 'RCC Terrace',
    availableArea: '',
    galleryUrl: '',
    qrDestinationType: 'gallery',
    briefingEnabled: true,
    pvsystUrl: '',
    arkaUrl: '',
    /* ---- Financial assumptions ----
       Defaults are deliberately conservative and defensible in front of a
       customer; every one of them is editable per proposal.
         tariff ₹9.5/unit - default residential tariff (₹10/unit commercial &
                            industrial, ₹15/unit housing society when auto).
         escalation 4%/yr - long-run Indian tariff CAGR; 6% compounded to
                            ₹64/unit over 25 years, which invites challenge.
         co2Factor 0.71   - CEA CO2 Baseline Database v21.0, FY2024-25.
         treeFactor 22    - mature-tree absorption, 20-25 kg CO2/yr.
       Roof clearance is no longer a fixed 1.4x assumption: engineering.js
       derives it from the tilt and latitude (see the block below). */
    /* Quoted as ₹ per Wp - the rate customers and sales teams actually quote.
       Default quotation rate unchanged. The calculation engine keeps working
       in ₹/kWp; state.js and render.js convert at the boundary. */
    costPerWp: '63.6',
    /* auto = the rate follows the capacity band (assets/js/rate-model.js);
       manual = the dealer typed his own price. Pricing-auto.js owns the
       behaviour; this default only decides what a NEW proposal starts on. */
    rateMode: 'auto',
    corpTaxRate: '25',
    depreciationRate: '40',
    gstPercent: '8.9',
    tariff: '9.5',
    /* auto = tariff follows customerType (assets/js/rate-model.js);
       manual = the dealer typed a custom tariff or opened an older quote. */
    tariffMode: 'auto',
    escalation: '4',
    degradation: '0.5',
    engineeringDesignNote: 'Proposal-stage design: Equipment and commercial details are presented in this quotation. Detailed engineering will be completed after site verification and before installation.',
    /* ---- Engineering design basis (engineering.js) -------------------------
       Proposal-stage assumptions for internal screening, not verified site
       data or a compliance certificate. Missing values stay in staff review;
       customer documents use the shared qualification note:
         tilt 15°        site figure - MNRE/UPNEDA bands 22–24° for north India
         latitude 18.52  Pune
         Vb 39 m/s       IS 875-3:2015 basic wind speed map
         terrain 3       suburban, IS 875-3:2015 Table 2
         netUpliftCp 1.2 design assumption - confirm with the structural designer
         roofZone edge   suction is far stronger at edges and corners
         Vmax 1100 V     typical three-phase rooftop inverter DC limit
         MPPT 200–1000 V typical window; datasheet wins
         Tmin 0 °C       conventional cold cell temperature (safety side)
         Tmax cell 65 °C
         2400 Pa         assumed uplift TEST load; confirm manufacturer/mounting
         60 kg/m²        MNRE/UPNEDA terrace load benchmark
       --------------------------------------------------------------------- */
    tiltDeg: '15',
    latitudeDeg: '18.52',
    shadeHalfWindowHours: '3',
    roofSetbackM: '0.6',
    windSpeed: '39',
    terrainCategory: '3',
    buildingHeightM: '10',
    windK1: '1',
    windK3: '1',
    windK4: '1',
    netUpliftCp: '1.2',
    roofZone: 'edge',
    anchorsPerModule: '4',
    moduleLoadClassPa: '2400',
    moduleVoc: '49.76',
    moduleVmp: '41.9',
    moduleIsc: '13.9',
    moduleImp: '13.02',
    moduleVocBetaPct: '-0.25',
    moduleVmpBetaPct: '-0.36',
    inverterVmaxDc: '1100',
    mpptMinV: '160',
    mpptMaxV: '1000',
    inverterMaxCurrentA: '54',
    minAmbientC: '0',
    maxCellC: '65',
    dcCableLengthM: '',
    dcCableSizeMm2: '',
    acCableLengthM: '',
    acCableSizeMm2: '',
    soilResistivity: '',
    earthTargetOhm: '5',
    electrodeLengthM: '3',
    electrodeDiaM: '0.05',
    electrodeEfficiency: '0.75',
    thunderstormDays: '30',
    lpsClass: 'IV',
    buildingLengthM: '',
    buildingWidthM: '',
    moduleWeightKg: '28',
    rackKgPerM2: '2.5',
    roofLoadBenchmarkKgM2: '60',
    /* Blank means derive the roof clearance from tilt and latitude; a typed
       value is a deliberate manual override and the page says so. */
    roofClearanceFactor: '',
      subsidyOverride: '',
      rwaEligibleKwp: '',
      /* Maharashtra state top-up (₹, optional): published only as a range -
         ₹25,000–₹60,000 by capacity (max at 3 kW); SMART <100-unit households
         add ₹17,500 BPL / ₹15,000 SC-ST / ₹10,000 others on the 1 kW
         benchmark. Enter the figure MSEDCL I-SMART confirms for the customer. */
      stateTopUp: '',
    co2Factor: '0.71',
    treeFactor: '22',
    payAdvance: '50',
    payDispatch: '40',
    payCompletion: '10',
    payMilestoneCount: '3',
    payFourth: '',
    payLabel1: '',
    payLabel2: '',
    payLabel3: '',
    payLabel4: '',
    /* ---- BOM (₹, ex-GST, all optional) ---- */
    bomModules: '',
    bomInverter: '',
    bomStructure: '',
    bomBos: '',
    bomInstall: '',
    bomLiaison: '',
    /* ---- Financing (optional - all three required to show EMI analysis) ---- */
    loanAmt: '',
    loanRate: '',
    loanYears: '',
    /* ---- Terms ---- */
    durationText: 'Typical completion within 6–8 weeks from advance payment, subject to DISCOM net-metering timelines.',
    jurisdiction: 'Pune, Maharashtra',
    surveyWindow: 'A free detailed'
  };

  function collectForm() {
    const out = {};
    document.querySelectorAll('#quoteForm [id]').forEach((el) => {
      if (el.type === 'file' || el.id === 'logoUpload'||el.hasAttribute('data-system-picker')) return;
      if (el.disabled || el.hasAttribute('data-equipment-custom')) return;
      /* proposal-manager controls are workflow state, not proposal fields */
      if (el.closest('.prop-manager')) return;
      /* system-options controls store their data on the proposal blob instead */
      if (el.closest('.opt-manager')) return;
      /* Document Studio owns its wording in CONTENT, not dynamic editor IDs. */
      if (el.closest('#documentStudio')) return;
      if (!el.id || !['INPUT','SELECT','TEXTAREA'].includes(el.tagName)) return;
      out[el.id] = el.type === 'checkbox' ? el.checked : el.value;
    });
    return out;
  }

  function applyForm(vals) {
    /* Proposals saved before the switch to ₹/Wp stored `costPerKwp`. Convert
       legacy values so a resumed quotation keeps its own price instead of
       silently falling back to the template default. */
    if (vals && vals.costPerWp === undefined && vals.costPerKwp !== undefined && vals.costPerKwp !== '') {
      vals = Object.assign({}, vals, { costPerWp: String((parseFloat(vals.costPerKwp) || 0) / 1000) });
    }
    /* Same rule for the rate itself: a proposal saved before the auto rate
       existed already carries the price that was sent, so it opens as MANUAL.
       Without this, opening an old quotation and touching the capacity would
       silently re-price it. */
    if (vals && vals.rateMode === undefined && 'costPerWp' in vals) {
      vals = Object.assign({}, vals, { rateMode: 'manual' });
    }
    /* Same rule for the tariff field: a proposal saved before customer-type
       auto tariffs existed already holds an agreed tariff, so it opens as
       MANUAL rather than overwriting that tariff on a customer-type edit. */
    if (vals && vals.tariffMode === undefined && 'tariff' in vals) {
      vals = Object.assign({}, vals, { tariffMode: 'manual' });
    }
    /* Proposals saved with an explicit mixed-bank unit list before Auto/Manual
       existed stay manual on reload so their quoted inverter list is preserved. */
    if (vals && vals.inverterBankMode === undefined && vals.inverterBank) {
      vals = Object.assign({}, vals, { inverterBankMode: 'manual' });
    }
    Object.keys(vals || {}).forEach((id) => {
      const el = document.getElementById(id);
      if (!el || el.hasAttribute('data-equipment-custom')||el.hasAttribute('data-system-picker')||el.closest('#documentStudio')) return;
      if (typeof root.EquipmentStore?.setValue === 'function' && root.EquipmentStore.setValue(id, vals[id])) return;
      if (el.type === 'checkbox') el.checked = id==='bessEnabled' ? root.Bess.enabled({bessEnabled:vals[id]}) : ['bessInclude','bessAutoEconomics','systemEnabled','systemInclude','systemBaseReviewed','systemScopeReviewed','bessAdditionsReviewed','systemWaterEnabled','systemWaterPriceReviewed'].includes(id) ? vals[id]===true : !!vals[id];
      else {
        // Presets/imports can contain makes outside this browser's catalog.
        // Preserve them rather than silently saving an empty select value.
        if (['moduleMake', 'moduleTech', 'inverterMake', 'mountMake', 'cableMake'].includes(id) &&
            el.tagName === 'SELECT' && vals[id] && !Array.from(el.options).some(o => o.value === String(vals[id]))) {
          el.add(new Option(String(vals[id]), String(vals[id])));
        }
        el.value = vals[id];
      }
    });
    /* Equipment model selects cascade from the makes just applied; saved
       models win, otherwise the closest catalogue model fills the datasheet
       fields exactly like the Excel INPUT sheet. */
    if (typeof root.EquipmentStore?.syncModels === 'function') root.EquipmentStore.syncModels(vals || {});
    /* The optimizer controls hide/disable themselves from the restored mode. */
    if (typeof root.EquipmentStore?.syncOptimizerUI === 'function') root.EquipmentStore.syncOptimizerUI();
    /* The mixed-rating bank editor follows the restored toggle and rows. */
    if (typeof root.EquipmentStore?.syncBankUI === 'function') root.EquipmentStore.syncBankUI();
    /* The pricing block repaints from whatever mode the form now holds, and
       follows the band again if the proposal was saved on auto. */
    if (root.PricingAuto && typeof root.PricingAuto.refresh === 'function') root.PricingAuto.refresh();
  }

  /* ---------- proposal file export / import (through Proposals) ---------- */
  function exportFile() {
    const active = root.Proposals.active();
    if (!active) return;
    const blob = Object.assign({}, active, {form: collectForm(), content: CONTENT, projectImages: PROJECT_IMAGES, pageImages: root.__qsPageImages || {}, options: root.__qsOptions || []});
    const payload = JSON.stringify({
      kind: 'ktm-proposal',
      v: 3,
      exportedAt: new Date().toISOString(),
      proposal: blob
    }, null, 2);
    const a = document.createElement('a');
    const name = (blob.form && blob.form.custName) || 'proposal';
    a.href = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
    a.download = 'ProposalFile_' + name.replace(/[^a-z0-9]+/gi, '_') + '.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 400);
  }

  /** Import a proposal file as a NEW proposal (never overwrites history). */
  function importFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = function (ev) {
        try {
          const data = JSON.parse(ev.target.result);
          const p = data && (data.proposal || data);
          if (!p || (!p.form && !data.form)) throw new Error('Not a proposal file');
          const form = p.form || data.form;
          const created = root.Proposals.create(form, {
            content: p.content || data.content || null,
            projectImages: p.projectImages || data.projectImages || null,
            pageImages: p.pageImages || data.pageImages || null,
            options: Array.isArray(p.options) ? p.options :
              (Array.isArray(data.options) ? data.options : []),
            status: 'draft'
          });
          if (!root.Proposals.get(created.id) || !root.Proposals.list().some(item => item.id === created.id)) throw new Error('Not enough browser storage to import this proposal. Your current proposal is unchanged.');
          root.Proposals.setActive(created.id);
          resolve(created);
        } catch (e) { reject(e); }
      };
      reader.readAsText(file);
    });
  }

  function engineeringNote(state) { return String(state?.engineeringDesignNote || '').trim() || DEFAULTS.engineeringDesignNote; }

  root.StateStore = { engineeringNote, DEFAULTS, collectForm, applyForm, exportFile, importFile };
})(typeof self !== 'undefined' ? self : this);
