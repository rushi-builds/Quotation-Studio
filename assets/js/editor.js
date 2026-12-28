/* ==========================================================================
   Quotation Studio - Advanced Edit Panel
   --------------------------------------------------------------------------
   Auto-generated editor for every line of brochure text in CONTENT.
   Writes back into the CONTENT object live; the main render loop picks up
   changes instantly. StateStore persists edits alongside the form.
   ========================================================================== */
'use strict';

(function (root) {
  const $ = (id) => document.getElementById(id);

  function mkField(container, label, value, onChange, multiline) {
    const wrap = document.createElement('div');
    wrap.className = 'field';
    const lab = document.createElement('label');
    lab.textContent = label;
    wrap.appendChild(lab);
    const inp = document.createElement(multiline ? 'textarea' : 'input');
    if (!multiline) inp.type = 'text'; else inp.rows = 2;
    inp.value = value === undefined || value === null ? '' : value;
    inp.addEventListener('input', () => {
      onChange(inp.value);
      root.Render.renderAll();
      if (root.__qsScheduleSave) root.__qsScheduleSave();
    });
    wrap.appendChild(inp);
    container.appendChild(wrap);
    return inp;
  }
  function mkGroup(parent, title) {
    const d = document.createElement('details');
    d.className = 'page-group';
    const s = document.createElement('summary');
    s.textContent = title;
    d.appendChild(s);
    parent.appendChild(d);
    return d;
  }
  function mkItemBlock(container, label) {
    const b = document.createElement('div');
    b.className = 'item-block';
    const t = document.createElement('div');
    t.className = 'item-title';
    t.textContent = label;
    b.appendChild(t);
    container.appendChild(b);
    return b;
  }
  /** Editor for a static DOM label that is not part of CONTENT. */
  function mkDomField(group, label, id, multiline) {
    const el = $(id);
    if (!el) return;
    mkField(group, label, el.textContent, (v) => { el.textContent = v; }, multiline);
  }
  const S = (obj, key) => [(v) => { obj[key] = v; }, obj[key]];

  function build() {
    const rootEl = $('advContainer');
    rootEl.innerHTML = '';
    let g;

    /* ---------- shared ---------- */
    g = mkGroup(rootEl, 'Shared - All Pages');
    mkField(g, 'Footer tagline (centre of every page footer)', CONTENT.shared.footerTagline, (v) => { CONTENT.shared.footerTagline = v; }, true);
    mkField(g, 'Warranty headline (used on Summary + Tech Spec)', CONTENT.shared.warrantyLine, (v) => { CONTENT.shared.warrantyLine = v; });

    /* ---------- cover ---------- */
    g = mkGroup(rootEl, 'Page 1 - Cover');
    // Cover is the first editing task and must not look like a locked artwork
    // note. Keep its controls visible as soon as Advanced Edit is opened.
    g.open = true;
    g.dataset.editorPage = 'pageCover';
    const coverNote = document.createElement('p');
    coverNote.className = 'hint';
    coverNote.textContent = 'Every visible cover caption below is editable. Clear any field to remove that wording. Customer name, address, capacity, proposal number, date, system type and calculated savings remain live proposal values and are edited in their main fields.';
    g.appendChild(coverNote);
    mkField(g, 'Approval line', CONTENT.cover.approvalLine, (v) => { CONTENT.cover.approvalLine = v; });
    mkField(g, 'Main heading - line 1', CONTENT.cover.titleLine1, (v) => { CONTENT.cover.titleLine1 = v; });
    mkField(g, 'Main heading - line 2', CONTENT.cover.titleLine2, (v) => { CONTENT.cover.titleLine2 = v; });
    mkField(g, 'Subtitle - line 1', CONTENT.cover.subtitleLine1, (v) => { CONTENT.cover.subtitleLine1 = v; });
    mkField(g, 'Subtitle - line 2', CONTENT.cover.subtitleLine2, (v) => { CONTENT.cover.subtitleLine2 = v; });
    mkField(g, 'Top-right slogan - line 1', CONTENT.cover.skyLine1, (v) => { CONTENT.cover.skyLine1 = v; });
    mkField(g, 'Top-right slogan - line 2', CONTENT.cover.skyLine2, (v) => { CONTENT.cover.skyLine2 = v; });
    CONTENT.cover.benefits.forEach((it, i) => {
      const b = mkItemBlock(g, 'Benefit ' + (i + 1));
      mkField(b, 'Line 1', it.title, (v) => { it.title = v; });
      mkField(b, 'Line 2', it.desc, (v) => { it.desc = v; });
    });
    mkField(g, 'Customer section heading', CONTENT.cover.labels.preparedFor, (v) => { CONTENT.cover.labels.preparedFor = v; });
    mkField(g, 'Location label', CONTENT.cover.labels.location, (v) => { CONTENT.cover.labels.location = v; });
    mkField(g, 'System size label', CONTENT.cover.labels.systemSize, (v) => { CONTENT.cover.labels.systemSize = v; });
    mkField(g, 'Proposal number label', CONTENT.cover.labels.proposalNo, (v) => { CONTENT.cover.labels.proposalNo = v; });
    mkField(g, 'Date label', CONTENT.cover.labels.coverDate, (v) => { CONTENT.cover.labels.coverDate = v; });
    mkField(g, 'System type label', CONTENT.cover.labels.systemType, (v) => { CONTENT.cover.labels.systemType = v; });
    mkField(g, 'Capacity KPI label', CONTENT.cover.labels.capacityKpi, (v) => { CONTENT.cover.labels.capacityKpi = v; });
    mkField(g, 'Savings KPI label', CONTENT.cover.labels.savingsKpi, (v) => { CONTENT.cover.labels.savingsKpi = v; });
    mkField(g, 'Footer company text', CONTENT.cover.footerBrand, (v) => { CONTENT.cover.footerBrand = v; });
    mkField(g, 'Footer tagline', CONTENT.cover.footerTagline, (v) => { CONTENT.cover.footerTagline = v; });

    /* ---------- executive summary ---------- */
    g = mkGroup(rootEl, 'Page 2 - Executive Summary');
    footerFields(g, 'pageExec');
    mkField(g, 'Eyebrow', CONTENT.exec.eyebrow, (v) => { CONTENT.exec.eyebrow = v; });
    mkField(g, 'Heading', CONTENT.exec.heading, (v) => { CONTENT.exec.heading = v; });
    mkField(g, 'Subheading', CONTENT.exec.sub, (v) => { CONTENT.exec.sub = v; }, true);
    Object.entries(CONTENT.exec.systemHeroLabels).forEach(([k, label]) => {
      mkField(g, label + ' - caption', label, (v) => { CONTENT.exec.systemHeroLabels[k] = v; });
    });
    mkField(g, 'KPI section label', CONTENT.exec.kpiSectionLabel, (v) => { CONTENT.exec.kpiSectionLabel = v; });
    Object.keys(CONTENT.exec.systemKpis).forEach((k) => {
      mkField(g, 'KPI caption - ' + k, CONTENT.exec.systemKpis[k], (v) => { CONTENT.exec.systemKpis[k] = v; });
    });
    mkField(g, '"What you are getting" label', CONTENT.exec.includedSectionLabel, (v) => { CONTENT.exec.includedSectionLabel = v; });
    mkField(g, 'Included intro (uses {company})', CONTENT.exec.includedIntro, (v) => { CONTENT.exec.includedIntro = v; }, true);
    mkField(g, 'System estimates note', CONTENT.exec.systemNote, (v) => { CONTENT.exec.systemNote = v; }, true);

    CONTENT.pageSolution.included.forEach((it, i) => {
      const b = mkItemBlock(g, 'Included item ' + (i + 1) + (it.mode ? ' (description follows the ' + it.mode + ' dropdown)' : ''));
      mkField(b, 'Title', it.title, (v) => { it.title = v; });
      if (!it.mode) mkField(b, 'Description', it.desc, (v) => { it.desc = v; });
    });


    /* ---------- options comparison ---------- */
    g = mkGroup(rootEl, 'Options Comparison page (visible with 2+ options)');
    footerFields(g, 'pageOptions');
    mkField(g, 'Eyebrow', CONTENT.pageOptions.eyebrow, (v) => { CONTENT.pageOptions.eyebrow = v; });
    mkField(g, 'Heading', CONTENT.pageOptions.heading, (v) => { CONTENT.pageOptions.heading = v; });
    mkField(g, 'Subheading', CONTENT.pageOptions.sub, (v) => { CONTENT.pageOptions.sub = v; });
    mkField(g, 'Paragraph', CONTENT.pageOptions.para, (v) => { CONTENT.pageOptions.para = v; }, true);
    mkField(g, 'Table label', CONTENT.pageOptions.tableLabel, (v) => { CONTENT.pageOptions.tableLabel = v; });
    Object.keys(CONTENT.pageOptions.metrics).forEach((k) => {
      mkField(g, 'Row label - ' + k, CONTENT.pageOptions.metrics[k], (v) => { CONTENT.pageOptions.metrics[k] = v; });
    });
    mkField(g, 'Bold-note', CONTENT.pageOptions.boldNote, (v) => { CONTENT.pageOptions.boldNote = v; }, true);
    mkField(g, 'Chips lead-in', CONTENT.pageOptions.chipsLead || '', (v) => { CONTENT.pageOptions.chipsLead = v; });
    mkField(g, 'Chip label - lowest investment', CONTENT.pageOptions.chips.invest, (v) => { CONTENT.pageOptions.chips.invest = v; });
    mkField(g, 'Chip label - fastest payback', CONTENT.pageOptions.chips.payback, (v) => { CONTENT.pageOptions.chips.payback = v; });
    mkField(g, 'Chip label - highest savings', CONTENT.pageOptions.chips.lifetime, (v) => { CONTENT.pageOptions.chips.lifetime = v; });
    mkField(g, 'Note', CONTENT.pageOptions.note, (v) => { CONTENT.pageOptions.note = v; }, true);

    /* ---------- about ---------- */
    function footerFields(group, key) {
      const def = root.ProposalValueFooters?.definitions[key];
      const content = CONTENT[def?.contentKey || key];
      def?.items.forEach(([icon, label], i) => {
        mkField(group, (key === 'pageTerms' ? 'Terms footer value ' : 'Page footer value ') + (i + 1), content.footerValues?.[i]?.label ?? label, v => {
          if (!Array.isArray(content.footerValues)) content.footerValues = [];
          content.footerValues[i] = { ...content.footerValues[i], icon: content.footerValues[i]?.icon || icon, label: v };
        }, true);
      });
    }
    g = mkGroup(rootEl, 'Page 3 - About');
    footerFields(g, 'pageAbout');
    mkField(g, 'Eyebrow (uses {companyCaps})', CONTENT.pageAbout.eyebrow, (v) => { CONTENT.pageAbout.eyebrow = v; });
    mkField(g, 'Heading - line 1', CONTENT.pageAbout.heading1, (v) => { CONTENT.pageAbout.heading1 = v; });
    mkField(g, 'Heading - line 2', CONTENT.pageAbout.heading2, (v) => { CONTENT.pageAbout.heading2 = v; });
    [1, 2, 3].forEach((n) => {
      mkField(g, 'Paragraph ' + n, CONTENT.pageAbout['para' + n], (v) => { CONTENT.pageAbout['para' + n] = v; }, true);
    });
    mkField(g, 'Section label', CONTENT.pageAbout.sectionLabel, (v) => { CONTENT.pageAbout.sectionLabel = v; });
    CONTENT.pageAbout.stats.forEach((it, i) => {
      const b = mkItemBlock(g, 'Stat card ' + (i + 1));
      mkField(b, 'Value', it.value, (v) => { it.value = v; });
      mkField(b, 'Title', it.title, (v) => { it.title = v; });
      mkField(b, 'Description', it.desc, (v) => { it.desc = v; });
    });
    CONTENT.pageAbout.features.forEach((it, i) => {
      const b = mkItemBlock(g, 'Feature ' + (i + 1));
      mkField(b, 'Title', it.title, (v) => { it.title = v; });
      mkField(b, 'Description', it.desc, (v) => { it.desc = v; });
    });

    /* ---------- why solar ---------- */
    g = mkGroup(rootEl, 'Page 4 - Why Rooftop Solar');
    footerFields(g, 'pageWhySolar');
    mkField(g, 'Heading', CONTENT.pageWhySolar.heading, (v) => { CONTENT.pageWhySolar.heading = v; });
    mkField(g, 'Subheading', CONTENT.pageWhySolar.sub, (v) => { CONTENT.pageWhySolar.sub = v; });
    mkField(g, 'Paragraph', CONTENT.pageWhySolar.para, (v) => { CONTENT.pageWhySolar.para = v; }, true);
    CONTENT.pageWhySolar.benefits.forEach((it, i) => {
      const b = mkItemBlock(g, 'Benefit ' + (i + 1));
      mkField(b, 'Title', it.title, (v) => { it.title = v; });
      mkField(b, 'Description (supports {capacity} {co2Annual} {treesAnnual})', it.desc, (v) => { it.desc = v; }, true);
    });

    /* ---------- solution ---------- */
    g = mkGroup(rootEl, 'Page 5 - Proposed Solution');
    footerFields(g, 'pageSolution');
    mkField(g, 'Heading', CONTENT.pageSolution.heading, (v) => { CONTENT.pageSolution.heading = v; });
    mkField(g, 'Subheading', CONTENT.pageSolution.sub, (v) => { CONTENT.pageSolution.sub = v; });
    mkField(g, 'Paragraph', CONTENT.pageSolution.para, (v) => { CONTENT.pageSolution.para = v; }, true);
    CONTENT.pageSolution.specs.forEach((it, i) => {
      const b = mkItemBlock(g, 'Spec card ' + (i + 4) + ' (first 3 - capacity, generation, modules - are automatic)');
      mkField(b, 'Title', it.title, (v) => { it.title = v; });
      mkField(b, 'Description', it.desc, (v) => { it.desc = v; });
    });
    /* ---------- tech spec ---------- */
    g = mkGroup(rootEl, 'Page 6 - Technical Specification');
    footerFields(g, 'pageTechSpec');
    mkField(g, 'Heading', CONTENT.pageTechSpec.heading, (v) => { CONTENT.pageTechSpec.heading = v; });
    mkField(g, 'Subheading', CONTENT.pageTechSpec.sub, (v) => { CONTENT.pageTechSpec.sub = v; });
    mkField(g, 'Paragraph', CONTENT.pageTechSpec.para, (v) => { CONTENT.pageTechSpec.para = v; }, true);
    mkField(g, 'Diagram title', CONTENT.pageTechSpec.diagramTitle, (v) => { CONTENT.pageTechSpec.diagramTitle = v; });
    Object.keys(CONTENT.pageTechSpec.diagramLabels).forEach((k) => {
      mkField(g, 'Diagram - ' + k, CONTENT.pageTechSpec.diagramLabels[k], (v) => { CONTENT.pageTechSpec.diagramLabels[k] = v; });
    });
    mkField(g, 'Table section label', CONTENT.pageTechSpec.groupsLabel, (v) => { CONTENT.pageTechSpec.groupsLabel = v; });
    mkField(g, 'References section label', CONTENT.pageTechSpec.refsLabel, (v) => { CONTENT.pageTechSpec.refsLabel = v; });
    mkField(g, 'PVsyst reference label', CONTENT.pageTechSpec.refsPvsyst, (v) => { CONTENT.pageTechSpec.refsPvsyst = v; });
    mkField(g, 'Arka reference label', CONTENT.pageTechSpec.refsArka, (v) => { CONTENT.pageTechSpec.refsArka = v; });
    mkField(g, 'References note', CONTENT.pageTechSpec.refsNote, (v) => { CONTENT.pageTechSpec.refsNote = v; }, true);
    mkField(g, 'Note label', CONTENT.pageTechSpec.noteLabel, (v) => { CONTENT.pageTechSpec.noteLabel = v; });
    mkField(g, 'Note', CONTENT.pageTechSpec.note, (v) => { CONTENT.pageTechSpec.note = v; }, true);

    /* ---------- scope ---------- */
    g = mkGroup(rootEl, 'Page 7 - EPC Scope');
    footerFields(g, 'pageScope');
    mkField(g, 'Heading', CONTENT.pageScope.heading, (v) => { CONTENT.pageScope.heading = v; });
    mkField(g, 'Subheading', CONTENT.pageScope.sub, (v) => { CONTENT.pageScope.sub = v; });
    mkField(g, 'Paragraph', CONTENT.pageScope.para, (v) => { CONTENT.pageScope.para = v; }, true);
    mkField(g, 'Deliverables label', CONTENT.pageScope.delivLabel, (v) => { CONTENT.pageScope.delivLabel = v; });
    CONTENT.pageScope.deliverables.forEach((it, i) => {
      mkField(g, 'Deliverable ' + (i + 1), it.title, (v) => { it.title = v; }, true);
    });
    mkField(g, 'Client responsibilities label', CONTENT.pageScope.respLabel, (v) => { CONTENT.pageScope.respLabel = v; });
    CONTENT.pageScope.resp.forEach((it, i) => {
      const b = mkItemBlock(g, 'Responsibility ' + (i + 1));
      mkField(b, 'Title', it.title, (v) => { it.title = v; });
      mkField(b, 'Description', it.desc, (v) => { it.desc = v; }, true);
    });
    mkField(g, 'Additional scope label', CONTENT.pageScope.addlLabel, (v) => { CONTENT.pageScope.addlLabel = v; });
    CONTENT.pageScope.addl.forEach((it, i) => {
      const b = mkItemBlock(g, 'Additional item ' + (i + 1));
      mkField(b, 'Title', it.title, (v) => { it.title = v; });
      mkField(b, 'Description', it.desc, (v) => { it.desc = v; }, true);
    });
    mkField(g, 'Closing note', CONTENT.pageScope.closing, (v) => { CONTENT.pageScope.closing = v; }, true);

    /* ---------- quality ---------- */
    g = mkGroup(rootEl, 'Page 8 - Installation Quality');
    footerFields(g, 'pageQuality');
    mkField(g, 'Heading', CONTENT.pageQuality.heading, (v) => { CONTENT.pageQuality.heading = v; });
    mkField(g, 'Subheading', CONTENT.pageQuality.sub, (v) => { CONTENT.pageQuality.sub = v; });
    mkField(g, 'Paragraph', CONTENT.pageQuality.para, (v) => { CONTENT.pageQuality.para = v; }, true);
    mkField(g, 'Standards label', CONTENT.pageQuality.standardsLabel, (v) => { CONTENT.pageQuality.standardsLabel = v; });
    CONTENT.pageQuality.standards.forEach((it, i) => {
      const b = mkItemBlock(g, 'Standard ' + (i + 1));
      mkField(b, 'Title', it.title, (v) => { it.title = v; });
      mkField(b, 'Description', it.desc, (v) => { it.desc = v; }, true);
    });
    mkField(g, 'Checklist label', CONTENT.pageQuality.checklistLabel, (v) => { CONTENT.pageQuality.checklistLabel = v; });
    CONTENT.pageQuality.checklist.forEach((it, i) => {
      const b = mkItemBlock(g, 'Checklist item ' + (i + 1));
      mkField(b, 'Title', it.title, (v) => { it.title = v; });
      mkField(b, 'Description', it.desc, (v) => { it.desc = v; }, true);
    });
    mkField(g, 'Workmanship promise', CONTENT.pageQuality.promise, (v) => { CONTENT.pageQuality.promise = v; }, true);

    /* ---------- savings ---------- */
    g = mkGroup(rootEl, 'Page 9 - Generation & Savings');
    footerFields(g, 'pageSavings');
    mkField(g, 'Heading', CONTENT.pageSavings.heading, (v) => { CONTENT.pageSavings.heading = v; });
    mkField(g, 'Subheading', CONTENT.pageSavings.sub, (v) => { CONTENT.pageSavings.sub = v; });
    mkField(g, 'Paragraph', CONTENT.pageSavings.para, (v) => { CONTENT.pageSavings.para = v; }, true);
    Object.keys(CONTENT.pageSavings.chips).forEach((k) => {
      mkField(g, 'KPI caption - ' + k, CONTENT.pageSavings.chips[k], (v) => { CONTENT.pageSavings.chips[k] = v; });
    });
    mkField(g, 'Chart 1 title', CONTENT.pageSavings.chartCumTitle, (v) => { CONTENT.pageSavings.chartCumTitle = v; });
    mkField(g, 'Chart 1 note (uses {payback})', CONTENT.pageSavings.chartCumNote, (v) => { CONTENT.pageSavings.chartCumNote = v; }, true);
    mkField(g, 'Chart 2 title', CONTENT.pageSavings.chartAnnualTitle, (v) => { CONTENT.pageSavings.chartAnnualTitle = v; });
    mkField(g, 'Chart 2 note (uses {escalation} {degradation})', CONTENT.pageSavings.chartAnnualNote, (v) => { CONTENT.pageSavings.chartAnnualNote = v; }, true);
    mkField(g, 'Table title', CONTENT.pageSavings.tableTitle, (v) => { CONTENT.pageSavings.tableTitle = v; });
    Object.keys(CONTENT.pageSavings.tableHeaders).forEach((k) => {
      mkField(g, 'Table header - ' + k, CONTENT.pageSavings.tableHeaders[k], (v) => { CONTENT.pageSavings.tableHeaders[k] = v; });
    });
    mkField(g, 'Assumptions label', CONTENT.pageSavings.assumptionsLabel, (v) => { CONTENT.pageSavings.assumptionsLabel = v; });
    mkField(g, 'Footnote', CONTENT.pageSavings.note, (v) => { CONTENT.pageSavings.note = v; }, true);

    /* ---------- investment ---------- */
    g = mkGroup(rootEl, 'Page 10 - Investment');
    footerFields(g, 'pageInvestment');
    mkField(g, 'Heading', CONTENT.pageInvestment.heading, (v) => { CONTENT.pageInvestment.heading = v; });
    mkField(g, 'Subheading', CONTENT.pageInvestment.sub, (v) => { CONTENT.pageInvestment.sub = v; });
    mkField(g, 'Intro (uses {capacity})', CONTENT.pageInvestment.desc, (v) => { CONTENT.pageInvestment.desc = v; }, true);
    const PB = CONTENT.pageInvestment.paybackCard;
    Object.keys(PB).forEach(k => mkField(g, 'Payback card - ' + k, PB[k], v => { PB[k] = v; }));
    const IC = CONTENT.pageInvestment.cards;
    Object.keys(IC).forEach((k) => {
      mkField(g, 'Caption - ' + k, IC[k], (v) => { IC[k] = v; });
    });
    mkField(g, 'Rate chip label', CONTENT.pageInvestment.rateChip, (v) => { CONTENT.pageInvestment.rateChip = v; });
    mkField(g, 'Bridge chart title', CONTENT.pageInvestment.bridgeTitle, (v) => { CONTENT.pageInvestment.bridgeTitle = v; });
    mkField(g, 'BOM section title', CONTENT.pageInvestment.bomTitle, (v) => { CONTENT.pageInvestment.bomTitle = v; });
    mkField(g, 'BOM intro', CONTENT.pageInvestment.bomIntro, (v) => { CONTENT.pageInvestment.bomIntro = v; }, true);
    mkField(g, 'Payment label', CONTENT.pageInvestment.paymentLabel, (v) => { CONTENT.pageInvestment.paymentLabel = v; });
    mkField(g, 'Payment note', CONTENT.pageInvestment.paymentNote, (v) => { CONTENT.pageInvestment.paymentNote = v; }, true);
    mkField(g, 'Disclaimer', CONTENT.pageInvestment.disclaimer, (v) => { CONTENT.pageInvestment.disclaimer = v; }, true);

    g = mkGroup(rootEl, 'Page 10b - Financing (optional page)');
    footerFields(g, 'pageFinance');
    mkField(g, 'Eyebrow label', CONTENT.pageFinance.eyebrow, (v) => { CONTENT.pageFinance.eyebrow = v; });
    mkField(g, 'Heading', CONTENT.pageFinance.heading, (v) => { CONTENT.pageFinance.heading = v; });
    mkField(g, 'Subheading', CONTENT.pageFinance.sub, (v) => { CONTENT.pageFinance.sub = v; });
    mkField(g, 'Intro para', CONTENT.pageFinance.para, (v) => { CONTENT.pageFinance.para = v; }, true);
    mkField(g, 'Recap label', CONTENT.pageFinance.recapLabel, (v) => { CONTENT.pageFinance.recapLabel = v; });
    Object.keys(CONTENT.pageFinance.cards).forEach((k) => {
      mkField(g, 'Card caption - ' + k, CONTENT.pageFinance.cards[k], (v) => { CONTENT.pageFinance.cards[k] = v; });
    });
    mkField(g, 'Chart title', CONTENT.pageFinance.chartTitle, (v) => { CONTENT.pageFinance.chartTitle = v; });
    mkField(g, 'Crossing note (uses {m})', CONTENT.pageFinance.crossing, (v) => { CONTENT.pageFinance.crossing = v; }, true);
    mkField(g, 'Cash-flow-positive note', CONTENT.pageFinance.cashflowPositive, (v) => { CONTENT.pageFinance.cashflowPositive = v; }, true);
    mkField(g, 'Formula note (uses {rate} {years})', CONTENT.pageFinance.note, (v) => { CONTENT.pageFinance.note = v; }, true);

    /* ---------- why ktm ---------- */
    g = mkGroup(rootEl, 'Page 11 - Why Choose KTM');
    footerFields(g, 'pageWhyKtm');
    mkField(g, 'Heading', CONTENT.pageWhyKtm.heading, (v) => { CONTENT.pageWhyKtm.heading = v; });
    mkField(g, 'Subheading', CONTENT.pageWhyKtm.sub, (v) => { CONTENT.pageWhyKtm.sub = v; });
    mkField(g, 'Paragraph', CONTENT.pageWhyKtm.para, (v) => { CONTENT.pageWhyKtm.para = v; }, true);
    mkField(g, 'Differentiators label', CONTENT.pageWhyKtm.diffLabel, (v) => { CONTENT.pageWhyKtm.diffLabel = v; });
    CONTENT.pageWhyKtm.differentiators.forEach((it, i) => {
      const b = mkItemBlock(g, 'Differentiator ' + (i + 1));
      mkField(b, 'Title', it.title, (v) => { it.title = v; });
      mkField(b, 'Description', it.desc, (v) => { it.desc = v; }, true);
    });
    mkField(g, 'Commitments label', CONTENT.pageWhyKtm.commitLabel, (v) => { CONTENT.pageWhyKtm.commitLabel = v; });
    CONTENT.pageWhyKtm.commitments.forEach((it, i) => {
      const b = mkItemBlock(g, 'Commitment ' + (i + 1));
      mkField(b, 'Title', it.title, (v) => { it.title = v; });
      mkField(b, 'Description', it.desc, (v) => { it.desc = v; }, true);
    });

    /* ---------- projects ---------- */
    g = mkGroup(rootEl, 'Page 12 - Projects Portfolio');
    footerFields(g, 'pageProjects');
    mkField(g, 'Heading', CONTENT.pageProjects.heading, (v) => { CONTENT.pageProjects.heading = v; });
    mkField(g, 'Subheading', CONTENT.pageProjects.sub, (v) => { CONTENT.pageProjects.sub = v; }, true);
    function projectFields(parent, project, title) {
      const b = mkItemBlock(parent, title);
      mkField(b, 'Name', project.name, (v) => { project.name = v; });
      mkField(b, 'Location', project.location, (v) => { project.location = v; });
      mkField(b, 'Capacity', project.capacity, (v) => { project.capacity = v; });
      if ('installation' in project) mkField(b, 'Installation type', project.installation, (v) => { project.installation = v; });
      const wrap = document.createElement('div'); wrap.className = 'field';
      const lab = document.createElement('label'); lab.textContent = 'Photo (optional upload)'; wrap.appendChild(lab);
      const fileInp = document.createElement('input'); fileInp.type = 'file'; fileInp.accept = 'image/*';
      fileInp.addEventListener('change', function (e) {
        const file = e.target.files[0]; if (!file) return;
        const owner = root.Proposals.activeId();
        const reader = new FileReader();
        reader.onload = function (ev) { if (root.Proposals.activeId() !== owner) return; PROJECT_IMAGES[project.img] = ev.target.result; root.Render.renderAll(); if (root.__qsScheduleSave) root.__qsScheduleSave(); };
        reader.readAsDataURL(file);
      });
      wrap.appendChild(fileInp); b.appendChild(wrap);
    }
    portfolioCategories().forEach((cat, ci) => {
      const cg = mkGroup(g, 'Category ' + (ci + 1) + ': ' + cat.label);
      mkField(cg, 'Category label', cat.label, (v) => { CONTENT.pageProjects.categories[ci].label = v; });
      cat.projects.forEach((project, pi) => projectFields(cg, project, 'Project ' + (pi + 1)));
    });

    /* ---------- warranty ---------- */
    g = mkGroup(rootEl, 'Page 13 - Warranty & Journey');
    footerFields(g, 'pageWarranty');
    mkField(g, 'Heading', CONTENT.pageWarranty.heading, (v) => { CONTENT.pageWarranty.heading = v; });
    mkField(g, 'Subheading', CONTENT.pageWarranty.sub, (v) => { CONTENT.pageWarranty.sub = v; });
    mkField(g, 'Warranty label', CONTENT.pageWarranty.warrLabel, (v) => { CONTENT.pageWarranty.warrLabel = v; });
    CONTENT.pageWarranty.warranties.forEach((it, i) => {
      const b = mkItemBlock(g, 'Warranty card ' + (i + 1));
      mkField(b, 'Title', it.title, (v) => { it.title = v; });
      mkField(b, 'Bullet 1', it.b1, (v) => { it.b1 = v; });
      mkField(b, 'Bullet 2', it.b2, (v) => { it.b2 = v; });
    });
    mkField(g, 'Journey label', CONTENT.pageWarranty.journeyLabel, (v) => { CONTENT.pageWarranty.journeyLabel = v; });
    CONTENT.pageWarranty.steps.forEach((it, i) => {
      const b = mkItemBlock(g, 'Journey step ' + (i + 1));
      mkField(b, 'Title', it.title, (v) => { it.title = v; });
      mkField(b, 'Bullet 1', it.b1, (v) => { it.b1 = v; });
      mkField(b, 'Bullet 2', it.b2, (v) => { it.b2 = v; });
      mkField(b, 'Bullet 3', it.b3, (v) => { it.b3 = v; });
    });
    mkField(g, 'Closing note', CONTENT.pageWarranty.closing, (v) => { CONTENT.pageWarranty.closing = v; }, true);

    /* ---------- terms ---------- */
    g = mkGroup(rootEl, 'Page 14 - Terms & Conditions');
    footerFields(g, 'pageTerms');
    mkField(g, 'Heading', CONTENT.pageTerms.heading, (v) => { CONTENT.pageTerms.heading = v; });
    mkField(g, 'Subheading', CONTENT.pageTerms.sub, (v) => { CONTENT.pageTerms.sub = v; });
    mkField(g, 'Intro', CONTENT.pageTerms.intro, (v) => { CONTENT.pageTerms.intro = v; }, true);
    mkField(g, 'Items label', CONTENT.pageTerms.itemsLabel, (v) => { CONTENT.pageTerms.itemsLabel = v; });
    CONTENT.pageTerms.items.forEach((it, i) => {
      const b = mkItemBlock(g, 'Term ' + (i + 1));
      mkField(b, 'Title', it.title, (v) => { it.title = v; });
      mkField(b, 'Description (supports {validity} {duration} {jurisdiction} {company})', it.desc, (v) => { it.desc = v; }, true);
    });
    mkField(g, 'Note label', CONTENT.pageTerms.noteLabel, (v) => { CONTENT.pageTerms.noteLabel = v; });
    mkField(g, 'Note', CONTENT.pageTerms.note, (v) => { CONTENT.pageTerms.note = v; }, true);

    /* ---------- closing ---------- */
    g = mkGroup(rootEl, 'Page 15 - Thank You & Contact');
    mkField(g, 'Banner heading', CONTENT.pageClosing.bannerHeading, (v) => { CONTENT.pageClosing.bannerHeading = v; });
    mkField(g, 'Banner subheading', CONTENT.pageClosing.bannerSub, (v) => { CONTENT.pageClosing.bannerSub = v; });
    mkField(g, 'Engineering inputs label', CONTENT.pageClosing.nextLabel, (v) => { CONTENT.pageClosing.nextLabel = v; });
    CONTENT.pageClosing.next.forEach((it, i) => {
      const b = mkItemBlock(g, 'Engineering input ' + (i + 1));
      mkField(b, 'Title', it.title, (v) => { it.title = v; });
      mkField(b, 'Description (supports {surveyWindow})', it.desc, (v) => { it.desc = v; }, true);
    });
    mkField(g, 'Thank-you heading', CONTENT.pageClosing.thankHeading ?? 'Thank you.', (v) => { CONTENT.pageClosing.thankHeading = v; });
    mkField(g, 'Thank-you note', CONTENT.pageClosing.thankNote ?? 'For considering us for your solar journey.', (v) => { CONTENT.pageClosing.thankNote = v; }, true);
    mkField(g, 'Thank-you message (uses {company})', CONTENT.pageClosing.thankMessage ?? '', (v) => { CONTENT.pageClosing.thankMessage = v; }, true);
    [
      ['footerReliable', 'Reliability'], ['footerTeam', 'Experience'],
      ['footerQuality', 'Quality'], ['footerValue', 'Long-term value']
    ].forEach(([key, fallback], i) => {
      mkField(g, 'Footer value ' + (i + 1), CONTENT.pageClosing[key] ?? fallback, (v) => { CONTENT.pageClosing[key] = v; }, true);
    });
    mkField(g, 'Disclaimer (uses {company})', CONTENT.pageClosing.disclaimer, (v) => { CONTENT.pageClosing.disclaimer = v; }, true);
  }

  root.Editor = { build };
})(typeof self !== 'undefined' ? self : this);
