/* Builder-only workspace. Move existing controls; never clone inputs or own
   quotation values. Finance, Render and Proposals remain the sources of truth. */
'use strict';
(function () {
  const $ = id => document.getElementById(id);
  function element(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
  }
  function boot() {
    const form = $('quoteForm'), panel = document.querySelector('.form-panel');
    if (!form || panel.classList.contains('studio-ready')) return;
    panel.classList.add('studio-ready');

    const overview = element('section', 'studio-overview');
    overview.setAttribute('aria-label', 'Live quotation summary');
    overview.innerHTML = '<div class="studio-overview-top"><span><i></i> LIVE QUOTATION</span><span class="studio-page-count"></span></div><div class="studio-metrics"><div><small>System capacity</small><strong data-metric="capacity"></strong></div><div><small>Total Project Cost</small><strong data-metric="investment"></strong></div><div><small>Annual Energy</small><strong data-metric="energy"></strong></div><div><small>Payback Period</small><strong data-metric="payback"></strong></div></div>';
    const overviewBar = element('div', 'studio-overview-bar');
    overviewBar.append(overview);
    panel.insertBefore(overviewBar, form);

    const mode = $('formMode');
    panel.insertBefore(mode, form);
    mode.setAttribute('role', 'group'); mode.setAttribute('aria-label', 'Control detail level');
    const modeHint = element('p', 'fm-hint'); modeHint.id = 'studioModeHint';
    modeHint.setAttribute('role', 'status'); modeHint.setAttribute('aria-live', 'polite');
    mode.append(modeHint); mode.setAttribute('aria-describedby', modeHint.id);
    [$('modeEss'), $('modeAll')].forEach(button => button.setAttribute('aria-controls', form.id));
    const presets = element('details', 'studio-presets');
    presets.append(element('summary', '', 'Start from a preset'));
    presets.append(mode.querySelector('.quick-presets-bar'));
    form.prepend(presets);

    const search = element('div', 'studio-search');
    search.innerHTML = '<label for="studioSearch">Find a setting</label><div class="studio-search-box"><span aria-hidden="true">⌕</span><input id="studioSearch" type="search" placeholder="Search customer, inverter, QR…" autocomplete="off" aria-controls="studioSearchResults"><button type="button" aria-label="Clear search" hidden>×</button></div><div id="studioSearchResults" hidden><p role="status"></p><ul></ul></div>';
    panel.insertBefore(search, form);

    // Studio owns proposal management. Keep only the active browser-proposal
    // selector here; hidden/inert legacy hooks preserve autosave compatibility.
    const manager = form.querySelector('.prop-manager');
    form.prepend(manager);
    const footer = panel.querySelector('.form-actions');
    const primaryActions = element('div', 'studio-primary-actions');
    const shareMenu = element('details', 'studio-share');
    shareMenu.id = 'studioShareMenu';
    const shareSummary = element('summary', 'studio-share-btn');
    shareSummary.id = 'studioShareBtn';
    shareSummary.innerHTML =
      '<svg class="studio-share-ico" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 10.5a3.5 3.5 0 0 0 5 0l2-2a3.5 3.5 0 0 0-5-5l-1.1 1.1"/><path d="M10.5 7.5a3.5 3.5 0 0 0-5 0l-2 2a3.5 3.5 0 0 0 5 5l1.1-1.1"/></svg>' +
      '<span class="studio-share-lbl">Share link</span>' +
      '<span class="studio-share-dot" id="studioShareDot" hidden aria-hidden="true"></span>';
    const sharePopover = element('div', 'studio-share-popover');
    sharePopover.id = 'studioSharePopover';
    sharePopover.setAttribute('role', 'region');
    sharePopover.setAttribute('aria-label', 'Share quotation links');
    sharePopover.innerHTML =
      '<div class="studio-share-head">' +
        '<div class="studio-share-title-wrap">' +
          '<strong>Share Quotation Links</strong>' +
          '<span class="studio-share-sync-pill" id="studioShareSyncPill">Draft</span>' +
        '</div>' +
        '<button type="button" class="studio-share-close" id="studioShareClose" aria-label="Close share menu" title="Close">×</button>' +
      '</div>' +
      '<div class="studio-share-stale" id="studioShareStaleBar" hidden>' +
        '<span id="studioShareStaleText">Edited since last published link.</span>' +
        '<button type="button" class="studio-share-update-btn" id="studioSharePublishLatest">Publish latest ↻</button>' +
      '</div>' +
      '<div class="studio-share-auth" id="studioShareAuthBar" hidden>' +
        '<p id="studioShareAuthMsg">Sign in on the Dashboard to generate live cloud-tracked customer links.</p>' +
        '<a class="studio-share-dash-cta" href="dashboard.html">Sign in on Dashboard ↗</a>' +
      '</div>' +
      '<div class="studio-share-cards" id="studioShareCards">' +
        '<div class="studio-share-card" data-share-card="full">' +
          '<div class="studio-share-card-top">' +
            '<span class="studio-share-badge is-full">Full Proposal</span>' +
            '<span class="studio-share-pages" id="studioShareFullPages">Detailed · All pages</span>' +
            '<span class="studio-share-opens" id="studioShareFullOpens" hidden></span>' +
          '</div>' +
          '<div class="studio-share-ready" id="studioShareFullReady" hidden>' +
            '<input type="text" readonly class="studio-share-url" id="studioShareFullInput" aria-label="Full proposal customer link">' +
            '<div class="studio-share-actions">' +
              '<button type="button" class="studio-share-act is-primary" data-share-act="copy" data-format="full">Copy Link</button>' +
              '<button type="button" class="studio-share-act is-wa" data-share-act="whatsapp" data-format="full">WhatsApp</button>' +
              '<a class="studio-share-act" id="studioShareFullOpen" href="#" target="_blank" rel="noopener">Open ↗</a>' +
            '</div>' +
          '</div>' +
          '<div class="studio-share-empty" id="studioShareFullEmpty">' +
            '<button type="button" class="studio-share-gen" data-share-act="generate" data-format="full">Generate &amp; Copy Full Link</button>' +
          '</div>' +
        '</div>' +
        '<div class="studio-share-card" data-share-card="power">' +
          '<div class="studio-share-card-top">' +
            '<span class="studio-share-badge is-short">Short Proposal</span>' +
            '<span class="studio-share-pages">Power Report · 9 pages</span>' +
            '<span class="studio-share-opens" id="studioShareShortOpens" hidden></span>' +
          '</div>' +
          '<div class="studio-share-ready" id="studioShareShortReady" hidden>' +
            '<input type="text" readonly class="studio-share-url" id="studioShareShortInput" aria-label="Short 9-page proposal customer link">' +
            '<div class="studio-share-actions">' +
              '<button type="button" class="studio-share-act is-primary" data-share-act="copy" data-format="power">Copy Link</button>' +
              '<button type="button" class="studio-share-act is-wa" data-share-act="whatsapp" data-format="power">WhatsApp</button>' +
              '<a class="studio-share-act" id="studioShareShortOpen" href="#" target="_blank" rel="noopener">Open ↗</a>' +
            '</div>' +
          '</div>' +
          '<div class="studio-share-empty" id="studioShareShortEmpty">' +
            '<button type="button" class="studio-share-gen is-short" data-share-act="generate" data-format="power">Generate &amp; Copy Short Link (9p)</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<p class="studio-share-feedback" id="studioShareFeedback" role="status" aria-live="polite" hidden></p>' +
      '<div class="studio-share-foot">' +
        '<a class="studio-share-dash-link" id="studioShareDashLink" href="dashboard.html?panel=publish">Manage versions, expiry &amp; analytics in Dashboard ↗</a>' +
      '</div>';
    shareMenu.append(shareSummary, sharePopover);
    const downloadBtn = $('downloadBtn');
    const pdfFormatSel = $('pdfFormat');
    if (pdfFormatSel && downloadBtn) {
      pdfFormatSel.after(primaryActions);
      primaryActions.append(downloadBtn, shareMenu);
    }
    const tools = element('details', 'studio-tools'); tools.append(element('summary', '', 'Save, backup & reset'));
    tools.append(footer.querySelector('.form-links'));
    const secondary = element('div', 'studio-secondary');
    const customerView = $('custViewBtn'); customerView.textContent = 'Customer view ↗';
    secondary.append(customerView, tools); footer.insertBefore(secondary, $('statusMsg'));
    $('exportBtn').textContent = 'Export backup';
    $('resetBtn').textContent = 'Reset current proposal…';
    footer.querySelector('label[for="importFile"]').textContent = 'Import backup';
    panel.querySelectorAll('label.upload-btn,label[for="importFile"]').forEach(label => {
      label.tabIndex = 0; label.setAttribute('role', 'button');
      label.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); $(label.htmlFor).click(); }
      });
    });

    // Dismiss footer popovers (.studio-tools & .studio-share) on outside click, Escape, or mutual toggle.
    shareMenu.addEventListener('toggle', () => {
      if (shareMenu.open) tools.open = false;
    });
    tools.addEventListener('toggle', () => {
      if (tools.open) shareMenu.open = false;
    });
    ['saveNowBtn', 'exportBtn', 'resetBtn'].forEach(btnId => {
      $(btnId)?.addEventListener('click', () => { tools.open = false; });
    });
    $('importFile')?.addEventListener('change', () => { tools.open = false; });
    document.addEventListener('pointerdown', event => {
      const target = event.target;
      if (tools.open && (!target || !tools.contains(target))) tools.open = false;
      if (shareMenu.open && (!target || !shareMenu.contains(target))) shareMenu.open = false;
    }, true);
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      if (tools.open) {
        event.stopPropagation();
        tools.open = false;
        tools.querySelector('summary')?.focus({ preventScroll: true });
      } else if (shareMenu.open) {
        event.stopPropagation();
        shareMenu.open = false;
        shareSummary.focus({ preventScroll: true });
      }
    });

    // Separate payment / loan fields from financial assumptions without changing IDs.
    const payments = element('fieldset'); payments.append(element('legend', '', 'Payment & financing'));
    const paymentFields = $('payAdvance').closest('.field');
    const finance = paymentFields.closest('fieldset');
    const loanHint = paymentFields.nextElementSibling, loanRow = loanHint.nextElementSibling;
    payments.append(paymentFields, loanHint, loanRow); finance.after(payments);
    /* The optional commercial-tax illustration lives with the money, not as
       its own section: folded inside Payment & financing. */
    const taxBox = finance.querySelector('.studio-advanced-tax');
    if (taxBox) payments.append(taxBox);
    const PAY_IDS = ['payAdvance', 'payDispatch', 'payCompletion', 'payFourth'];
    const PAY_DEFAULT_LABELS = {
      '3': ['Advance', 'After Delivery', 'On Completion'],
      '4': ['Advance', 'After delivery of material', 'After Installation', 'After commissioning']
    };
    const PAY_PRESETS = {
      '3': ['50', '40', '10', ''],
      '4': ['30', '30', '30', '10']
    };
    const payWraps = [];
    PAY_IDS.forEach((id) => {
      const input = $(id);
      if (!input) return;
      const label = element('label', 'studio-payment-label', '');
      label.htmlFor = input.id;
      const wrap = element('div', 'studio-pay-pct');
      input.before(wrap); wrap.append(label, input);
      payWraps.push(wrap);
    });
    function payCount() {
      const el = $('payMilestoneCount');
      return el && el.value === '4' ? '4' : '3';
    }
    function payResolvedLabels() {
      const count = payCount();
      return PAY_DEFAULT_LABELS[count].map((fallback, i) => {
        const custom = $('payLabel' + (i + 1));
        return String((custom && custom.value) || '').trim() || fallback;
      });
    }
    function syncPayUI() {
      const count = payCount();
      const labels = payResolvedLabels();
      document.querySelectorAll('.pay-mode-btn').forEach(btn => {
        const on = btn.dataset.payCount === count;
        btn.classList.toggle('is-on', on);
        btn.setAttribute('aria-pressed', String(on));
      });
      const row = $('payPctRow');
      if (row) row.classList.toggle('is-four', count === '4');
      payWraps.forEach((wrap, i) => {
        const active = i < Number(count);
        wrap.hidden = !active;
        const input = wrap.querySelector('input');
        if (input) input.hidden = !active;
        const label = wrap.querySelector('.studio-payment-label');
        if (label) label.textContent = labels[i] + ' (%)';
      });
      PAY_IDS.forEach((id, i) => {
        const input = $(id);
        if (input && i >= Number(count)) input.setAttribute('aria-invalid', 'false');
      });
      ['payLabel1', 'payLabel2', 'payLabel3', 'payLabel4'].forEach((id, i) => {
        const input = $(id);
        if (!input) return;
        input.placeholder = PAY_DEFAULT_LABELS[count][i] || '';
        const field = input.closest('.field');
        const card = input.closest('.studio-pay-card');
        if (field) field.hidden = i >= Number(count);
        if (card) card.hidden = i >= Number(count);
      });
    }
    function setPayCount(next) {
      const target = next === '4' ? '4' : '3';
      const hidden = $('payMilestoneCount');
      if (!hidden || hidden.value === target) { syncPayUI(); return; }
      PAY_PRESETS[target].forEach((value, i) => {
        const input = $(PAY_IDS[i]);
        if (input && value !== '') input.value = value;
      });
      if (target === '3') {
        const fourth = $('payFourth');
        if (fourth) fourth.value = '';
      }
      hidden.value = target;
      hidden.dispatchEvent(new Event('input', { bubbles: true }));
      hidden.dispatchEvent(new Event('change', { bubbles: true }));
      syncPayUI();
    }
    document.querySelectorAll('.pay-mode-btn').forEach(btn => {
      btn.addEventListener('click', () => setPayCount(btn.dataset.payCount));
    });

    const customerFields = $('custName').closest('fieldset');
    customerFields.querySelector('legend').after($('custName').closest('.field'), $('custAddress').closest('.field'));
    customerFields.append($('prepName').closest('.field'));
    /* The advanced audio card sits directly under the Prepared-by box. */
    const audioAdv = document.querySelector('details.studio-advanced');
    if (audioAdv) customerFields.append(audioAdv);

    const configs = [
      ['custName', 'Customer & system', 'users', 'pageCover', 'Customer, site and proposal details'],
      ['moduleMake', 'Equipment & design', 'panel', 'pageTechSpec', 'Modules, inverter and roof specifications'],
      ['costPerWp', 'Pricing & savings', 'chart', 'pageInvestment', 'Pricing, tariff and calculation assumptions'],
      ['payAdvance', 'Payment & financing', 'rupee', 'pageInvestment', 'Payment milestones, optional loan & tax illustration'],
      ['optName', 'Compare system options', 'panel', 'pageOptions', 'Good, Better and Best configurations'],
      ['bomModules', 'Cost breakdown', 'badge', 'pageInvestment', 'Optional itemised costs before GST'],
      ['pvsystUrl', 'Engineering reports', 'doc', 'pageTechSpec', 'PVsyst and Arka document links'],
      ['durationText', 'Terms & delivery', 'shield', 'pageTerms', 'Delivery commitments and jurisdiction'],
      ['companyName', 'Company branding', 'building', 'pageAbout', 'Company identity and contact information'],
      ['up_cover', 'Page photographs', 'drone', 'pageCover', 'Replace photographs on individual pages'],
      ['galleryUrl', 'QR & links', 'globe', 'pageClosing', 'What the customer’s QR code opens'],
      ['systemEnabled', 'Advanced Systems', 'grid2', 'pageSystemOverview', 'Solar roofs, carports, controls & battery storage']
    ];
    /* Everything the dealer touches once, not per quote, folds into the
       advanced drawer after the sections are built. */
    const ADVANCED_SECTIONS = ['optName', 'bomModules', 'pvsystUrl', 'durationText', 'companyName', 'up_cover'];
    const sections = [];
    configs.forEach(([field, title, icon, target, description], index) => {
      const fieldset = $(field).closest('fieldset');
      const details = element('details', 'studio-section'); details.dataset.section = field;
      if (fieldset.hasAttribute('data-adv')) details.setAttribute('data-adv', '');
      if (field === 'moduleMake') { details.removeAttribute('data-adv'); fieldset.removeAttribute('data-adv'); }
      details.open = index === 0;
      const summary = element('summary');
      const symbol = element('span', 'studio-section-icon'); symbol.setAttribute('aria-hidden', 'true');
      symbol.innerHTML = window.Icons.get(icon, 19, '#6D7B8C');
      const text = element('span', 'studio-section-copy');
      text.append(element('strong', '', title), element('small', '', description));
      const chevron = element('span', 'studio-chevron', '⌄'); chevron.setAttribute('aria-hidden', 'true');
      summary.append(symbol, text, chevron); details.append(summary);
      fieldset.querySelector('legend').classList.add('studio-sr-only');
      details.append(fieldset); form.append(details);
      const view = element('button', 'studio-view-page', 'View related page ↗'); view.type = 'button';
      view.addEventListener('click', () => {
        let page = $(target);
        if(field==='systemEnabled'&&(!page||!page.getClientRects().length)&&window.Bess.enabled(window.Render.lastState))page=$('pageBessOverview');
        if (!page || !page.getClientRects().length) page = $('pageExec');
        if (!page || !page.getClientRects().length) page = $('pageCover');
        page.scrollIntoView({behavior: 'instant', block: 'start'});
      });
      if (field === 'systemEnabled') {
        const pickerField=element('div','field system-picker-field'),pickerLabel=element('label','','Select system'),picker=element('select');
        picker.id='advancedSystemSelect';picker.setAttribute('data-system-picker','');pickerLabel.htmlFor=picker.id;
        [['none','No Advanced System'],...['weatherproof','carport'].map(key=>[key,window.AdditionalSystems.templates[key].name]),['bess','Battery Energy Storage (BESS)'],...['monitoring','dg'].map(key=>[key,window.AdditionalSystems.templates[key].name]),...Object.entries(window.AdditionalSystems.templates).filter(([key])=>!['weatherproof','carport','monitoring','dg'].includes(key)).map(([key,t])=>[key,t.name]),['custom','Custom system…'],['combined','Saved package + battery']].forEach(([value,text])=>{const option=new Option(text,value);if(value==='combined'){option.id='combinedSystemOption';option.hidden=true;option.disabled=true;}picker.add(option);});
        pickerField.append(pickerLabel,picker);fieldset.prepend(pickerField);$('systemTemplate').closest('.field').hidden=true;
        const card=element('div','selected-system-card');card.id='selectedSystemCard';card.hidden=true;pickerField.after(card);
        const battery=element('div','selected-battery-fields');battery.id='selectedBatteryFields';battery.dataset.section='bessEnabled';battery.hidden=true;
        const batteryFields=$('bessEnabled').closest('fieldset');batteryFields.querySelector('legend').classList.add('studio-sr-only');battery.append(batteryFields);fieldset.append(battery);
        // Routine fields first; colour roles are identical across every system.
        const group=(label,tone,nodes)=>{const box=element('section','system-input-group');box.dataset.inputTone=tone;box.setAttribute('aria-label',label);box.append(element('h3','system-input-heading',label),...nodes);return box;};
        const tone=(node,value)=>{node.dataset.inputTone=value;return node;};
        const packagePrice=$('systemPriceMode').closest('.field');
        const packagePriceGroup=group('Pricing','price',[]);packagePrice.before(packagePriceGroup);
        packagePriceGroup.append(packagePrice,$('systemPricingHint'),$('systemBaseReviewField'),$('systemPriceField'));
        tone($('systemEditDetails'),'scope');tone($('systemAdditions').closest('details'),'scope');
        const sizing=$('bessSizing').closest('.field'),backupInputs=$('bessLoad').closest('.row2');backupInputs.id='bessBackupInputs';backupInputs.hidden=true;
        const price=group('Pricing','price',[$('bessCost').closest('.field'),$('bessCostHint')]);
        const setup=group('Battery & sizing goal','scope',[$('bessModel').closest('.field'),$('bessCustomIdentity'),sizing,backupInputs]);
        const custom=tone($('bessAdditions').closest('details'),'scope');
        const specifications=tone($('bessCapacity').closest('details'),'technical');specifications.id='bessSpecifications';
        const advanced=$('bessAutoSetup');tone(advanced.querySelector('details'),'technical');
        const operating=tone($('bessUseCase').closest('details'),'economics');operating.id='bessOperating';
        const reportPreferences=tone($('bessInclude').closest('details'),'report');reportPreferences.id='bessReportPreferences';
        const inputStatus=$('bessInputStatus');if(inputStatus)reportPreferences.append(inputStatus);
        $('bessFields').append(price,setup,custom,advanced,specifications,operating,reportPreferences,$('bessValidation'));
        $('bessModel').addEventListener('change',()=>{if($('bessModel').value==='custom')$('bessCapacity').closest('details').open=true;});
        picker.addEventListener('input',event=>event.stopPropagation());
        picker.addEventListener('change',()=>{
          const chosen=picker.value;if(chosen==='combined')return;
          const old={system:$('systemEnabled').checked,battery:$('bessEnabled').checked,template:$('systemTemplate').value};
          $('systemEnabled').checked=!['none','bess'].includes(chosen);$('bessEnabled').checked=chosen==='bess';
          /* A leak-proof roof is quoted inside the solar price (owner, 2026-12-13), so a newly chosen
             one starts on "Already included in solar rate / BOM" (further down) and the proposal does
             not print "Price to be confirmed". For this roof, "included, not yet confirmed" is
             therefore the untouched state. Put the basis back before the template changes, or
             additional-systems.js takes it for the preparer's own edit and asks "Change system
             template?" although nothing was typed. If the change is refused, the basis returns. */
          const untouchedBasis=$('systemEnabled').checked&&old.template==='weatherproof'&&chosen!=='weatherproof'&&$('systemPriceMode').value==='included'&&!$('systemBaseReviewed').checked;
          if(untouchedBasis)$('systemPriceMode').value='separate';
          if($('systemEnabled').checked){$('systemTemplate').value=chosen;$('systemTemplate').dispatchEvent(new Event('change',{bubbles:true}));if($('systemTemplate').value!==chosen){$('systemEnabled').checked=old.system;$('bessEnabled').checked=old.battery;}}
          else if(chosen==='bess'&&!$('bessModel').value&&!['bessMake','bessCapacity','bessPower'].some(id=>$(id).value.trim())){
            $('bessModel').value='pylon-us5000';$('bessModel').dispatchEvent(new Event('change',{bubbles:true}));
          }
          if(untouchedBasis&&$('systemTemplate').value==='weatherproof')$('systemPriceMode').value='included';
          /* Only at the moment the roof is chosen: one that was already the chosen system, a typed
             separate price, and saved proposals are left as they are. The change event runs the same
             checks as picking the option by hand. */
          if(chosen==='weatherproof'&&$('systemEnabled').checked&&$('systemTemplate').value===chosen&&!(old.system&&old.template===chosen)&&$('systemPriceMode').value==='separate'&&!$('systemPrice').value.trim()){
            $('systemPriceMode').value='included';$('systemPriceMode').dispatchEvent(new Event('change',{bubbles:true}));
          }
          window.Render.renderAll();
        });
        const review=element('details','system-review');review.id='systemReview';review.hidden=true;
        const reviewSummary=element('summary');reviewSummary.id='systemReviewSummary';
        const reviewItems=element('ul');reviewItems.id='systemReviewItems';
        review.append(reviewSummary,reviewItems,element('p','system-review-note','Proposal review only—not final design or installation approval.'));details.append(review);
      }
      fieldset.append(view); sections.push({field, details, text, description});
    });
    // Keep content and equipment libraries out of routine quotation inputs.
    const library = form.querySelector('.eq-panel'); library.querySelector('summary').textContent = 'Excel catalogue';
    form.append(library, $('advancedPanel'));
    $('advancedPanel').classList.add('studio-content');

    /* Essentials keeps expert setup folded but reachable; All settings exposes
       those same controls inline. The app's mode remains the source of truth. */
    const wrap = $('advancedWrap');
    sections.filter((sec) => ADVANCED_SECTIONS.includes(sec.field)).forEach((sec) => wrap.append(sec.details));
    wrap.append(library);
    const engFs = $('tiltDeg') ? $('tiltDeg').closest('fieldset') : null;
    if (engFs && engFs.parentElement === wrap) {
      const d = element('details', 'studio-section'); d.dataset.section = 'tiltDeg'; d.setAttribute('data-adv', '');
      const summary = element('summary');
      const symbol = element('span', 'studio-section-icon'); symbol.setAttribute('aria-hidden', 'true');
      symbol.innerHTML = window.Icons.get('panel', 19, '#6D7B8C');
      const copy = element('span', 'studio-section-copy');
      copy.append(element('strong', '', 'Engineering design basis'),
        element('small', '', 'PDF note & internal design checks'));
      summary.append(symbol, copy, element('span', 'studio-chevron', '⌄'));
      d.append(summary);
      engFs.querySelector('legend').classList.add('studio-sr-only');
      wrap.insertBefore(d, engFs); d.append(engFs);
    }
    /* Panel order: the working list, then QR & links, Advanced Systems, the drawer, and
       Advanced Edit last. */
    form.insertBefore(wrap, $('advancedPanel'));

    function syncDetailMode() {
      const all = !form.classList.contains('qs-mode-essentials');
      wrap.open = all;
      modeHint.textContent = all
        ? 'Every settings section is listed below, including advanced setup.'
        : 'Daily quotation controls. Advanced setup stays in the folded drawer.';
    }
    document.addEventListener('qs:mode', syncDetailMode);
    syncDetailMode();

    // Presentation-only grouping: move the original controls, never clone values.
    const equipment = $('moduleMake').closest('fieldset');
    const mixedRow = $('moduleTech').closest('.row2');
    const equipmentGroups = [
      ['Modules', 'mint', [$('moduleMake').closest('.field'), $('moduleModel').closest('.field'), $('moduleWattage').closest('.row3'), $('moduleTech').closest('.field')]],
      ['Inverter', 'blue', [$('inverterMake').closest('.field'), $('inverterModel').closest('.field'), $('inverterKw').closest('.row2'), $('optimizerSystem').closest('.field'), $('optimizerModelField'), $('inverterMixedField'), $('inverterBankField')]],
      ['Mounting & roof', 'sand', [$('mountMake').closest('.field'), $('roofType').closest('.row2')]],
      ['Cables & protection', 'lavender', [$('cableMake').closest('.field')]],
      ['Generation assumption', 'slate', [$('genFactor').closest('.field')]]
    ];
    equipmentGroups.forEach(([title, tone, nodes], i) => {
      const group = element('section', 'studio-input-cluster');
      group.dataset.tone = tone;
      const heading = element('h3', '', title); heading.id = 'equipmentGroup' + i;
      group.setAttribute('aria-labelledby', heading.id); group.append(heading, ...nodes);
      equipment.insertBefore(group, equipment.querySelector('.studio-view-page'));
    });
    if (mixedRow && !mixedRow.children.length) mixedRow.remove();
    // The same inner-card treatment throughout the editor. Keep actual .field
    // wrappers intact (including hidden/conditional state); never copy inputs.
    let clusterNumber = 0;
    function cluster(sectionId, title, tone, specs) {
      const host = form.querySelector('.studio-section[data-section="' + sectionId + '"] > fieldset');
      const box = element('section', 'studio-input-cluster studio-arranged-cluster');
      box.dataset.tone = tone;
      const heading = element('h3', '', title); heading.id = 'studioGroup' + (++clusterNumber);
      box.setAttribute('aria-labelledby', heading.id);
      const grid = element('div', 'studio-field-grid'); box.append(heading, grid);
      specs.forEach(spec => {
        const [id, full] = Array.isArray(spec) ? spec : [spec, false];
        const input = $(id), field = input?.closest('.field');
        if (!field || grid.contains(field)) return;
        const label = field.querySelector(':scope > label');
        if (label && input.matches('input:not([type=file]),select,textarea') && field.querySelectorAll('input,select,textarea').length === 1) label.htmlFor = input.id;
        if (full) field.classList.add('studio-field-wide');
        grid.append(field);
      });
      host.insertBefore(box, host.querySelector(':scope > .studio-view-page'));
      return box;
    }
    const full = id => [id, true];
    cluster('custName', 'Customer details', 'blue', [full('custName'), full('custAddress'), full('customerType'), full('coverSystemType')]);
    cluster('custName', 'Site & system', 'mint', [full('capacity'), full('siteFetchBtn')]);
    cluster('custName', 'Proposal details', 'slate', [full('propRef'), 'propDate', 'propVersion', 'validityDays', 'prepName']);
    const sharing = cluster('custName', 'Sharing & audio', 'lavender', [full('shareUrl')]);
    if (audioAdv) sharing.append(audioAdv);
    cluster('costPerWp', 'Project pricing', 'sand', ['costPerWp', 'gstPercent', full('totalProjectPrice')]);
    cluster('costPerWp', 'Savings assumptions', 'blue', [full('monthlyBill'), full('tariff'), 'escalation', 'degradation']);
    cluster('costPerWp', 'Subsidy & support', 'mint', ['subsidyOverride', 'stateTopUp', full('rwaEligibleKwp')]);
    cluster('costPerWp', 'Environmental assumptions', 'slate', ['co2Factor', 'treeFactor']);
    const milestones = cluster('payAdvance', 'Payment milestones', 'sand', [full('payAdvance')]);
    milestones.querySelector('.field > label')?.remove(); // each % input already has its own associated label
    const lending = cluster('payAdvance', 'Loan (optional)', 'blue', [full('loanAmt'), 'loanRate', 'loanYears']);
    loanHint.textContent = 'Complete all three fields to include the EMI analysis.';
    lending.append(loanHint);
    if (taxBox) { taxBox.dataset.tone = 'lavender'; taxBox.classList.add('studio-tinted-disclosure'); lending.after(taxBox); }
    const comparisons = cluster('optName', 'Save a comparison', 'lavender', [full('optName'), full('optSave')]);
    comparisons.append($('optList'));
    cluster('bomModules', 'Equipment costs · before GST', 'mint', ['bomModules', 'bomInverter']);
    cluster('bomModules', 'Structure & balance of system', 'sand', ['bomStructure', 'bomBos']);
    const installation = cluster('bomModules', 'Installation & approvals', 'blue', [full('bomInstall'), full('bomLiaison')]);
    installation.append($('bomFormTotal'));
    cluster('pvsystUrl', 'Engineering documents', 'blue', [full('pvsystUrl'), full('arkaUrl')]);
    cluster('durationText', 'Delivery & survey', 'sand', [full('durationText'), full('surveyWindow')]);
    cluster('durationText', 'Legal', 'slate', [full('jurisdiction')]);
    cluster('companyName', 'Company identity', 'rose', [full('companyName'), full('companyTagline')]);
    cluster('companyName', 'Contact & office', 'blue', [full('companyPhone'), full('companyEmail'), full('companyAddress'), full('companyWebsite')]);
    const companyStats = cluster('companyName', 'Company figures', 'slate', ['statYears', 'statProjects', full('statCapacity')]);
    const companyHost = $('companyName').closest('fieldset');
    const companyDefaults = element('div', 'studio-company-defaults');
    companyDefaults.append($('companyDefaultsHint'), companyHost.querySelector('.form-links'), $('companyDefaultStatus'));
    companyStats.append(companyDefaults);
    cluster('up_cover', 'Cover & closing', 'rose', ['up_cover', 'up_closing']);
    cluster('up_cover', 'Company & solution', 'blue', ['up_about', 'up_whysolar', 'up_solution', 'up_scope']);
    cluster('up_cover', 'Quality & assurance', 'mint', ['up_quality', 'up_whyktm', full('up_warranty')]);
    cluster('galleryUrl', 'QR destination', 'blue', [full('qrDestinationType'), full('galleryUrl')]);
    const systemChoice = cluster('systemEnabled', 'Additional system', 'mint', [full('advancedSystemSelect')]);
    systemChoice.append($('selectedSystemCard'));
    $('advancedSystemSelect').closest('fieldset').querySelector('legend').after(systemChoice);
    const engineeringNote = cluster('tiltDeg', 'Proposal note', 'slate', [full('engineeringDesignNote')]);
    engFs.querySelector('legend').after(engineeringNote);

    // Existing technical/additional disclosures already own their conditional
    // controls. Tint their bodies in place; do not pull fields out of them.
    form.querySelectorAll('.eng-basis > .eng-group').forEach((group, i) => {
      group.dataset.tone = ['blue', 'sand', 'lavender', 'mint', 'slate', 'blue'][i % 6];
      group.classList.add('studio-tinted-disclosure');
    });
    form.querySelectorAll('#advContainer > .page-group').forEach(group => {
      group.dataset.tone = 'blue'; group.classList.add('studio-tinted-disclosure');
    });
    library.dataset.tone = 'slate'; library.classList.add('studio-tinted-disclosure');
    // Remove only now-empty row shells left by moving original fields.
    form.querySelectorAll('.studio-section .row2,.studio-section .row3').forEach(row => {
      if (!row.children.length) row.remove();
    });
    // Concise, authored helper copy only. Live statuses, assumptions and warnings
    // keep their elements and their existing renderer/validation ownership.
    $('equipmentEntryHint').textContent = 'Choose a make/model, or select Custom…';
    const shortLabels = {shareUrl:'Customer link (auto-created on save)', statYears:'Years in business', statProjects:'Completed projects', statCapacity:'Installed capacity', surveyWindow:'Survey wording'};
    Object.entries(shortLabels).forEach(([id, text]) => {
      const label = $(id)?.closest('.field')?.querySelector('label');
      if (label) label.textContent = text;
    });
    const subsidyNote = $('degradation').closest('.field').querySelector('.hint');
    function settingHelp(inputId, title, note) {
      if (!note) return;
      const help = element('details', 'studio-setting-help');
      help.dataset.settingHelp = inputId; help.id = inputId + 'Help';
      help.append(element('summary', '', title), note);
      $(inputId).closest('.studio-input-cluster').append(help);
      const input = $(inputId);
      input.setAttribute('aria-describedby', [input.getAttribute('aria-describedby'), help.id].filter(Boolean).join(' '));
    }
    settingHelp('subsidyOverride', 'Subsidy basis & eligibility', subsidyNote);
    settingHelp('stateTopUp', 'State top-up eligibility', $('stateTopUp').closest('.field').querySelector('.hint'));
    const subsidyReminder = element('p', 'hint', 'Auto estimate — verify eligibility before sharing.');
    $('subsidyOverride').closest('.studio-input-cluster').querySelector('.studio-field-grid').after(subsidyReminder);
    companyHost.querySelector(':scope > .hint:not([id])')?.remove();
    const compareHint = $('optName').closest('fieldset').querySelector(':scope > .hint');
    if (compareHint) compareHint.textContent = 'Save 2+ designs to add a comparison page.';
    const bomHint = $('bomModules').closest('fieldset').querySelector(':scope > .hint');
    if (bomHint) bomHint.textContent = 'Optional costs before GST. Blank omits the breakdown.';
    const reportsHint = $('pvsystUrl').closest('fieldset').querySelector(':scope > .hint');
    if (reportsHint) reportsHint.textContent = 'Link external reports; content is not generated.';

    const sectionTones = {
      custName: 'blue', moduleMake: 'mint', costPerWp: 'sand', payAdvance: 'sand',
      optName: 'lavender', bomModules: 'sand', pvsystUrl: 'blue', durationText: 'slate',
      companyName: 'rose', up_cover: 'rose', galleryUrl: 'blue', systemEnabled: 'mint', tiltDeg: 'slate'
    };
    form.querySelectorAll('.studio-section').forEach(section => {
      section.dataset.tone = sectionTones[section.dataset.section] || 'slate';
    });

    /* Reference-number guard. The template ships with a sample reference, and
       two proposals can end up sharing one number without anything noticing -
       both send a customer a quotation with the wrong identifier. The authored
       value is read once, before any saved proposal can overwrite it. */
    const SAMPLE_REF = String(($('propRef') || {}).getAttribute?.('value') || '').trim();
    const refWarning = element('p', 'studio-ref-warning');
    refWarning.id = 'refWarning';
    refWarning.setAttribute('role', 'status');
    refWarning.hidden = true;
    const refField = $('proposalSelect') && $('proposalSelect').closest('.field');
    if (refField) refField.after(refWarning);

    function labels() {
      panel.querySelectorAll('.field').forEach(field => {
        const controls = field.querySelectorAll('input:not([type=file]),select,textarea');
        const label = field.querySelector('label');
        if (controls.length === 1 && label) {
          if (controls[0].id) label.htmlFor = controls[0].id;
          else controls[0].setAttribute('aria-label', label.textContent);
        }
      });
    }
    labels();
    const editorObserver = new MutationObserver(labels);
    editorObserver.observe($('advContainer'), {childList: true});

    function referenceIssue(state) {
      const ref = String(state.propRef || '').trim();
      if (!ref) return 'This proposal has no reference number - press New in Proposals to issue the next one.';
      const active = window.Proposals.activeId();
      const family = id => {
        const seen = new Set();
        while (id && !seen.has(id)) { seen.add(id); const previous = window.Proposals.get(id)?.prevId; if (!previous) break; id = previous; }
        return id;
      };
      const activeFamily = family(active);
      const familyCloud = id => {
        const seen = new Set();
        while (id && !seen.has(id)) {
          seen.add(id);
          const cloud = window.CloudBridge?.cloudIdFor?.(id);
          if (cloud) return cloud;
          id = window.Proposals.get(id)?.prevId;
        }
        return null;
      };
      const activeCloud = familyCloud(active);
      const clash = (window.Proposals.list() || []).find(p => p.id !== active &&
        family(p.id) !== activeFamily && !(activeCloud && familyCloud(p.id) === activeCloud) &&
        String(p.ref || '').trim().toLowerCase() === ref.toLowerCase());
      if (clash) return 'Reference ' + ref + ' is already used by another proposal (#' +
        (clash.ref || clash.id.slice(-4)) + ' · ' + (clash.title || 'untitled') +
        '). Two customers must not receive one number - issue a new version, or give this one its own reference.';
      if (SAMPLE_REF && ref === SAMPLE_REF) return 'This is still the template sample reference (' + SAMPLE_REF +
        '). Press New in Proposals to issue this proposal its own number.';
      return '';
    }

    function update() {
      syncPayUI();
      const state = window.Render.lastState || window.Render.readState();
      const f = window.Finance.compute(state);
      overview.querySelector('[data-metric="capacity"]').textContent = (state.capacity || '-') + ' kWp';
      overview.querySelector('[data-metric="investment"]').previousElementSibling.textContent=(window.Bess.included(state)||window.AdditionalSystems.included(state))?'Solar Project Cost':'Total Project Cost';
      overview.querySelector('[data-metric="investment"]').textContent = window.Finance.fmtINR(f.grossTotal);
      overview.querySelector('[data-metric="investment"]').title = 'Including GST, before estimated subsidy; optional upgrades priced separately';
      overview.querySelector('[data-metric="energy"]').textContent = window.Finance.fmtNum(f.annualGen) + ' kWh';
      overview.querySelector('[data-metric="energy"]').title = 'Estimated first-year annual generation';
      const paybackEl = overview.querySelector('[data-metric="payback"]');
      if (paybackEl) {
        paybackEl.textContent = Number.isFinite(f.payback) && f.payback > 0 ? f.payback.toFixed(1) + ' yrs' : '—';
        paybackEl.title = 'Estimated payback period on net solar investment';
      }
      overview.querySelector('.studio-page-count').textContent = window.Render.lastVisible.length + ' pages';
      /* Live derived read-outs. The rate fields above them are per-kWp and
         per-Wp, so without these the panel looks like it ignores the capacity
         input entirely - the totals only moved on the preview side. */
      const genHint = $('hintGenFactor');
      if (genHint) {
        genHint.textContent = f.annualGen > 0
          ? 'Year-1 output ≈ ' + window.Finance.fmtNum(f.annualGen) + ' kWh from ' +
            f.installedKwp.toLocaleString('en-IN', { maximumFractionDigits: 3 }) + ' kWp installed.'
          : 'Enter a capacity to see the year-1 output.';
      }
      const costHint = $('hintCostPerWp');
      if (costHint) {
        costHint.textContent = f.projectCost > 0
          ? 'Project cost ' + window.Finance.fmtINR(f.projectCost) + ' ex-GST · ' +
            window.Finance.fmtINR(f.grossTotal) + ' with GST.'
          : 'Enter a rate and capacity to see the project cost.';
      }
      const billHint = $('hintMonthlyBill');
      if (billHint) {
        if (f.monthlyBill > 0) {
          const annualBill = f.monthlyBill * 12;
          const over = f.annualSaving > annualBill + 0.5;
          billHint.dataset.warn = over ? 'over-bill' : '';
          billHint.textContent = over
            ? 'Annual bill ' + window.Finance.fmtINR(annualBill) + '/yr · Est. savings (' +
              window.Finance.fmtINR(f.annualSaving) + '/yr) exceed current bill.'
            : (f.annualSaving > 0
              ? 'Annual bill ' + window.Finance.fmtINR(annualBill) + '/yr · ~' +
                Math.round(f.billOffsetCapped) + '% offset (' + window.Finance.fmtINR(f.monthlyBillAfter) + '/mo left).'
              : 'Annual bill ' + window.Finance.fmtINR(annualBill) + '/yr.');
        } else {
          billHint.dataset.warn = '';
          billHint.textContent = 'Optional — shows monthly bill offset in proposal.';
        }
      }
      const summaries = {
        custName: state.custName || 'Add customer details',
        moduleMake: (state.moduleWattage || '-') + ' W modules · ' + (function () {
          const bp = state.inverterMixed && window.Engineering
            ? window.Engineering.inverterBankPlan(state) : null;
          if (bp && bp.ok) return bp.totalKw + ' kW mixed bank (' + bp.count + ' units)';
          return f.inverterUnits > 1
            ? f.inverterUnitKw + ' kW × ' + f.inverterUnits + ' inverters'
            : (state.inverterKw || f.inverterKw || '-') + ' kW inverter';
        })(),
        costPerWp: '₹' + (Math.round((state.costPerKwp || 0) / 10) / 100) + '/Wp · ₹' + (state.tariff || '0') + '/unit',
        payAdvance: (payCount() === '4' ? PAY_IDS : PAY_IDS.slice(0, 3)).map(id => state[id] || 0).join(' / ') + '% · ' + (f.financing ? 'Financing included' : 'Payment milestones'),
        galleryUrl: state.galleryUrl ? 'Link entered · verify before sharing' : 'Add your public QR destination when ready'
      };
      sections.forEach(({field, text, description}) => { text.querySelector('small').textContent = summaries[field] || description; });
      const selected = $('proposalSelect').selectedOptions[0];
      if (selected) selected.textContent = '#' + (state.propRef || 'Draft') + ' · ' + (state.custName || 'Untitled customer') + ' - ' + (state.capacity || '0') + ' kWp · v' + (state.propVersion || '1.0');
      if(!window.Bess.enabled(state))$('bessInputStatus').textContent='No battery storage selected.';
      const sysSummary=document.querySelector('[data-section="systemEnabled"] summary small');
      if(sysSummary){const selected=[];if(window.AdditionalSystems.enabled(state))selected.push(window.AdditionalSystems.name(state));if(window.Bess.enabled(state))selected.push('Battery storage'+(state.bessCapacity?' · '+state.bessCapacity+' kWh':''));sysSummary.textContent=selected.join(' + ')||'Solar roofs, carports, controls & battery storage';}
      /* The panel stays silent about the reference too - the pre-flight
         raises it before a PDF exists. */
      refWarning.hidden = true;
      validateWithEngineering(f, state);
      if (searchInput.value.trim()) find();
    }
    const feedback = element('div', 'studio-feedback'); feedback.setAttribute('role', 'status');
    feedback.hidden = true; panel.insertBefore(feedback, form);
    const numberInputs = [...form.querySelectorAll('input[type="number"]')];
    let lastIssues = {blocking: [], advisory: []}, lastReviewNotes = [];
    function collect() {
      /* Two levels: blocking issues would print a wrong document, advisories
         are suspicions worth a look. The panel shows both; the download only
         refuses for the first kind. */
      const blocking = [], advisory = [];
      [['custName', 'Add a customer name.'], ['capacity', 'Enter a system capacity greater than zero.'], ['costPerWp', 'Enter a cost per Wp greater than zero.']].forEach(([id, message]) => {
        const el = $(id), invalid = id === 'custName' ? !el.value.trim() : !(Number(el.value) > 0);
        el.setAttribute('aria-invalid', String(invalid));
        if (invalid) blocking.push({id, message});
      });
      const pay = payCount() === '4' ? PAY_IDS : PAY_IDS.slice(0, 3);
      const payValues = pay.map(id => ($(id) && $(id).value) || '');
      const invalidPay = payValues.some(value => value === '' || !Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 100) || Math.abs(payValues.reduce((n, value) => n + Number(value), 0) - 100) > .01;
      PAY_IDS.forEach(id => { const el = $(id); if (el) el.setAttribute('aria-invalid', String(pay.includes(id) && invalidPay)); });
      if (invalidPay) blocking.push({id: 'payAdvance', message: 'Payment milestones must total 100%.'});
      const loan = ['loanAmt', 'loanRate', 'loanYears'], hasLoan = loan.some(id => $(id).value !== '');
      const invalidLoan = hasLoan && (!loan.every(id => $(id).value !== '') || !($('loanAmt').value > 0) || !(Number($('loanRate').value) >= 0) || !($('loanYears').value >= 1 && $('loanYears').value <= 30));
      loan.forEach(id => $(id).setAttribute('aria-invalid', String(invalidLoan)));
      if (invalidLoan) blocking.push({id: 'loanAmt', message: 'Enter a positive loan amount, an interest rate of 0% or more, and a tenure of 1–30 years.'});
      /* Reference problems (sample number, duplicate, none) never clutter the
         panel; they surface once, in the export pre-flight. */
      const refIssue = referenceIssue(window.Render.lastState || window.Render.readState());
      if (refIssue) advisory.push({ id: 'propRef', message: refIssue });
      const handled = new Set(['capacity','costPerWp','totalProjectPrice',...PAY_IDS,...loan]);
      const grossTotal = $('subsidyOverride')?.value !== '' ? window.Finance.compute(window.Render.lastState).grossTotal : Infinity;
      numberInputs.forEach(input => {
        if (handled.has(input.id)) return;
        let invalid = input.validity.badInput || input.validity.rangeUnderflow || input.validity.rangeOverflow;
        if (['moduleWattage','treeFactor'].includes(input.id)) invalid ||= !(Number(input.value) > 0);
        if (input.id === 'degradation') invalid ||= Number(input.value) >= 100;
        if (input.id === 'subsidyOverride' && input.value !== '') invalid ||= Number(input.value) > grossTotal;
        input.setAttribute('aria-invalid', String(invalid));
        if (invalid) advisory.push({id:input.id,message:'Check ' + (input.labels?.[0]?.textContent || input.id) + ': the value is outside the expected range.'});
      });
      return {blocking, advisory, notes: []};
    }

    /* The panel stays silent: an invalid field carries its own red outline,
       and the export pre-flight names every blocker before a PDF exists.
       The strip therefore never renders - the hidden-rule below is kept as
       the guarantee that nothing extra ever appears above the form. */
    function renderFeedback(list) {
      const messages = list.blocking.concat(list.advisory)
        .filter((m) => !/^DATA REQUIRED/.test(m.message));
      const notesOnly = !list.blocking.length && !list.advisory.length;
      feedback.replaceChildren(); feedback.hidden = notesOnly || !messages.length;
      feedback.hidden = true;
    }

    /* Kept for the plain "what does the form say" question. */
    function validate() {
      const list = collect();
      renderFeedback(list);
      lastIssues = { blocking: list.blocking, advisory: list.advisory };
      return lastIssues;
    }
    /* ---- engineering design basis ----------------------------------------
       The same two levels, from engineering.js: a figure that already proves
       the design wrong stops the PDF, and an input nobody has supplied yet is
       an internal note while the customer sees the proposal-stage qualification. The panel and the
       download read this one function, so they cannot disagree. */
    function engineeringIssues(f, state) {
      if (!window.Engineering || typeof window.Engineering.report !== 'function') return { blocking: [], advisory: [] };
      state = state || window.Render.lastState || window.Render.readState();
      f = f || window.Finance.compute(state);
      const bp = state.inverterMixed && window.Engineering && typeof window.Engineering.inverterBankPlan === 'function'
        ? window.Engineering.inverterBankPlan(state) : null;
      const phases = (bp && bp.ok && bp.phase) ? bp.phase : (f.isCommercialOrInd ? 3 : 1);
      const acVoltageV = phases === 3 ? 415 : 230;
      const bankKw = (bp && bp.ok && bp.totalKw > 0) ? bp.totalKw : f.inverterKw;
      const acCurrentA = bankKw > 0
        ? (bankKw * 1000) / (acVoltageV * (phases === 3 ? Math.sqrt(3) : 1)) : 0;
      let out;
      try {
        out = window.Engineering.report(state, {
          moduleCount: f.moduleCount, acCurrentA, acVoltageV, phases
        }) || {};
      } catch (e) { return { blocking: [], advisory: [] }; }
      return { blocking: out.blocking || [], advisory: out.advisory || [], notes: out.notes || [] };
    }
    /* The Tech Spec page is a fixed A4 box. Its fit ladder shrinks the drawing
       and the cell padding to make the design basis fit, and reports what is
       left over - but only a real browser can measure that. An overfull page
       would print with its last rows cut off, so it is named in the dialog
       before the sheet reaches a customer. */
    /* Reader-facing names, so an overflow names a page the operator can find. */
    const OVERFLOW_PAGE_NAMES = {
      pageCover: 'The cover', pageAbout: 'The about-us', pageScope: 'The scope-of-work',
      pageTechSpec: 'The technical specification', pageSolution: 'The solution',
      pageExec: 'The execution', pageTerms: 'The terms', pageInvestment: 'The investment',
      pageBom: 'The bill-of-materials', pageOptions: 'The options', pageBessOverview: 'The storage-assessment',
      pageBessAssessment: 'The storage-assessment', pageSystemOverview: 'The additional-systems',
      pageSystemDetail: 'The additional-systems', pageRainwater: 'The rainwater', pageFinance: 'The financing'
    };
    function overflowIssues() {
      /* Anything still overflowing after the fit ladder is named for what it is.
         The Tech Specification page gets the actionable version, because there is
         something the operator can do about it. Every other page used to borrow that
         same message, which read as "the Tech Spec page is too full" on a proposal
         whose Tech Spec page was fine - so the others say their own id and nothing
         about the spec page. */
      return (window.__qsPageOverflow || []).map((id) => id === 'pageTechSpec' ? {
        id,
        message: 'The Technical Specification page is too full: with the roof-area figures and the reference links both shown, its last rows would be cut off. Remove a reference link (or leave the roof area blank) and it fits again.'
      } : {
        id,
        message: (OVERFLOW_PAGE_NAMES[id] || 'proposal') + ' page is longer than an A4 sheet, so its last rows would be cut off. Shorten a text field on that page and it fits again.'
      });
    }
    function validateWithEngineering(f, state) {
      /* One-shot bypass used by "Download with issues" so the export proceeds
         exactly as it stands, without re-raising the same findings. */
      if (window.__qsBypassOnce) { window.__qsBypassOnce = false; return { blocking: [], advisory: [], notes: [] }; }
      const merged = collect();
      const eng = engineeringIssues(f, state);
      const seen = new Set(merged.blocking.concat(merged.advisory, merged.notes).map((i) => i.id + '|' + i.message));
      const add = (list, item) => { if (!seen.has(item.id + '|' + item.message)) list.push(item); };
      eng.blocking.forEach((i) => add(merged.blocking, i));
      eng.advisory.forEach((i) => add(merged.advisory, i));
      // Missing inputs are staff-only while customer PDFs use the proposal-stage note.
      // Keep all proven blockers and engineering advisories in the download gate.
      eng.notes.forEach((i) => add(merged.notes, i));
      const review = $('engineeringReview');
      if (review) {
        review.replaceChildren();
        const entries = [...eng.blocking.map(issue => ({issue, kind:'blocking'})),
          ...eng.advisory.map(issue => ({issue, kind:'advisory'})),
          ...eng.notes.map(issue => ({issue, kind:'note'}))];
        entries.forEach(({issue, kind}) => {
          const missing = /^DATA REQUIRED/.test(issue.message);
          const item = element('li', 'eng-review-item'); item.dataset.severity = kind;
          item.append(element('span', 'eng-review-tag', missing ? 'DATA REQUIRED' : kind === 'blocking' ? 'ACTION REQUIRED' : kind === 'advisory' ? 'REVIEW' : 'NOTE'),
            element('p', 'eng-review-copy', issue.message.replace(/^DATA REQUIRED\s*[-–—]?\s*/, '')));
          // Findings remain engine-owned. Navigate to the actual editable
          // controls, never spoof a pass by editing a generated warning.
          const sources = issue.id === 'dcCableLengthM'
            ? [['dcCableLengthM','Edit DC inputs'],['moduleVoc','String / datasheet inputs']]
            : issue.id === 'acCableLengthM'
              ? [['acCableLengthM','Edit AC inputs'],['inverterKw','Inverter rating']]
              : [[issue.id, issue.id === 'soilResistivity' ? 'Edit soil / earthing inputs' : 'Edit inputs']];
          const actions = element('div', 'eng-review-actions');
          sources.forEach(([id, label]) => {
            if (!$(id)) return;
            const action = element('button', 'link-btn', label);
            action.type = 'button'; action.dataset.reviewInput = id;
            action.addEventListener('click', () => reveal($(id)));
            actions.append(action);
          });
          if (actions.children.length) item.append(actions);
          review.append(item);
        });
        if (!review.children.length) review.append(element('li', '', 'No issues reported for the supplied inputs. Site verification is still required.'));
      }
      overflowIssues().forEach((i) => add(merged.advisory, i));
      renderFeedback(merged);
      /* What the download sees: the two levels that change the document. */
      lastIssues = { blocking: merged.blocking, advisory: merged.advisory };
      lastReviewNotes = merged.notes.slice();
      return lastIssues;
    }
    /* The export pre-flight reads exactly this list, so the panel and the
       download can never disagree about what is wrong. */
    window.__qsPreflight = {
      run: validateWithEngineering,
      issues: () => lastIssues,
      notes: () => lastReviewNotes.slice(),
      reveal: (id) => { const el = $(id); if (el) reveal(el); },
      autoFix,
      bypassOnce: () => { window.__qsBypassOnce = true; }
    };
    /* Let the export pre-flight dialog (built in the frozen export.js) carry an
       "Auto Fix" and a "Download with issues" action. We cannot edit export.js,
       so we enrich the dialog the moment it opens. */
    enhanceExportDialog();

    /* ---- export pre-flight enrichment & one-click fixes ------------------- */
    function setFieldValue(id, value) {
      const el = $(id);
      if (!el) return false;
      el.value = String(value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }

    function autoFix() {
      const issues = window.__qsPreflight.issues();
      const all = (issues.blocking || []).concat(issues.advisory || []);
      let changed = false;
      const byId = (id) => all.filter((i) => i.id === id);

      /* Blank customer / capacity / cost basics. */
      if ($('custName') && !$('custName').value.trim()) { setFieldValue('custName', 'Customer'); changed = true; }
      if ($('capacity')) {
        const cap = Number($('capacity').value);
        if (!(cap > 0)) {
          const bp = (window.Engineering && window.Engineering.inverterBankPlan)
            ? window.Engineering.inverterBankPlan(window.Render.lastState || window.Render.readState()) : null;
          setFieldValue('capacity', (bp && bp.ok && bp.totalKw) ? bp.totalKw : 10);
          changed = true;
        }
      }
      if ($('costPerWp')) {
        const c = Number($('costPerWp').value);
        if (!(c > 0)) { setFieldValue('costPerWp', 40); changed = true; }
      }

      /* Payment milestones must total 100%. */
      if (byId('payAdvance').length) {
        const preset = PAY_PRESETS[payCount()];
        PAY_IDS.forEach((id, i) => { if (preset[i] !== '') setFieldValue(id, preset[i]); });
        changed = true;
      }

      /* Incomplete loan: clear the half-entered fields so they stop blocking. */
      if (byId('loanAmt').length) {
        ['loanAmt', 'loanRate', 'loanYears'].forEach((id) => setFieldValue(id, ''));
        changed = true;
      }

      /* Inverter bank / sizing issues: prefer a real bank fix, then nudge count. */
      const inverterIssues = byId('inverterCount');
      if (inverterIssues.length) {
        const mixed = $('inverterMixed') && $('inverterMixed').checked;
        if (mixed && window.EquipmentStore && typeof window.EquipmentStore.bankSmartFix === 'function') {
          try {
            const fix = window.EquipmentStore.bankSmartFix();
            if (fix && typeof window.EquipmentStore.applyBankSmartFix === 'function') {
              window.EquipmentStore.applyBankSmartFix(fix);
              changed = true;
            }
          } catch (e) { /* fall through to count nudge */ }
        }
        if (!$('inverterMixed') || !$('inverterMixed').checked) {
          const countEl = $('inverterCount');
          if (countEl) {
            const cur = Math.max(1, Number(countEl.value) || 1);
            if (cur < 8) { setFieldValue('inverterCount', Math.min(8, cur + 1)); changed = true; }
          }
        }
      }

      /* Page overflow: re-fit before re-checking. */
      if (all.some((i) => /^page[A-Z]/.test(i.id))) {
        try { window.Render && window.Render.fitPages && window.Render.fitPages(); } catch (e) { /* ignore */ }
        changed = true;
      }

      /* Refresh validation, state and preview. */
      try {
        window.Render && window.Render.renderAll && window.Render.renderAll();
        window.StateStore && window.StateStore.syncFromForm && window.StateStore.syncFromForm();
      } catch (e) { /* ignore */ }
      window.__qsPreflight.run();
      return changed;
    }

    function downloadWithIssues() {
      window.__qsBypassOnce = true;
      const dlg = $('exportCheckDialog');
      if (dlg && dlg.open) dlg.close();
      const format = $('pdfFormat') ? $('pdfFormat').value : 'full';
      (async () => {
        try {
          if (window.CloudBridge && window.CloudBridge.ensureShareLink) await window.CloudBridge.ensureShareLink();
          if (window.Exporter && window.Exporter.exportPdf) {
            await window.Exporter.exportPdf((m) => { const st = $('statusMsg'); if (st) st.textContent = m; }, { format });
          }
        } catch (e) {
          const st = $('statusMsg'); if (st) st.textContent = (e && e.message) || 'Export failed.';
        }
      })();
    }

    function injectExportActions(dialog) {
      const actions = dialog.querySelector('.qs-dialog-actions');
      if (!actions || actions.querySelector('[data-qs-autofix]')) return;
      const mk = (label, attrs, handler) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'qs-btn'; Object.assign(b.dataset, attrs);
        b.textContent = label; b.addEventListener('click', handler);
        return b;
      };
      const autoFixBtn = mk('Auto Fix', { qsAutofix: '1' }, () => {
        try { window.__qsPreflight.autoFix(); } catch (e) { /* ignore */ }
        const d = $('exportCheckDialog');
        if (d && d.open) d.close();
        const b = $('downloadBtn');
        if (b && !b.disabled) setTimeout(() => b.click(), 60);
      });
      const withIssuesBtn = mk('Download with issues', { qsWithIssues: '1' }, () => downloadWithIssues());
      actions.append(autoFixBtn, withIssuesBtn);
    }

    function enhanceExportDialog() {
      const proto = window.HTMLDialogElement && window.HTMLDialogElement.prototype;
      if (!proto || proto.__qsExportEnhanced) return;
      proto.__qsExportEnhanced = true;
      const orig = proto.showModal;
      proto.showModal = function () {
        const res = orig ? orig.apply(this, arguments) : undefined;
        if (this && this.id === 'exportCheckDialog') {
          try { injectExportActions(this); } catch (e) { /* ignore */ }
        }
        return res;
      };
    }

    function reveal(input) {
      if (!input || input.closest('#legacyProposalManagement')) return;
      /* When a mixed bank is active the single-inverter controls are hidden, so
         "Fix this →" for an inverterCount issue must open the bank editor, not a
         hidden field. */
      if (input.id === 'inverterCount') {
        const mixed = $('inverterMixed');
        if (mixed && mixed.checked) {
          const field = $('inverterBankField');
          const det = field && field.closest('details');
          if (det) det.open = true;
          if (field) field.hidden = false;
          const editor = $('inverterBankEditor');
          if (editor) { editor.scrollIntoView({ behavior: 'instant', block: 'center' }); editor.focus({ preventScroll: true }); return; }
        }
      }
      if(input.id==='systemEnabled'){input.closest('.studio-section').open=true;input=$('advancedSystemSelect');}
      if(input.id==='bessEnabled'){input.closest('.studio-section').open=true;input=$('advancedSystemSelect');}
      if (input.closest('[data-adv]')) $('modeAll').click();
      for (let parent = input.parentElement; parent && parent !== panel; parent = parent.parentElement) {
        if (parent.tagName === 'DETAILS') parent.open = true;
      }
      input.scrollIntoView({behavior: 'instant', block: 'center'}); input.focus({preventScroll: true});
    }
    form.addEventListener('click',event=>{const button=event.target.closest('[data-system-review-target]');if(button)reveal($(button.dataset.systemReviewTarget));});
    const searchInput = $('studioSearch'), results = $('studioSearchResults'), clear = search.querySelector('button');
    const notice = element('p', 'studio-search-notice');
    notice.setAttribute('role', 'status'); notice.hidden = true; search.after(notice);
    searchInput.placeholder = 'Search any field, option, upload or action…';
    searchInput.setAttribute('aria-expanded', 'false');
    results.querySelector('p').setAttribute('aria-live', 'polite');
    function clearSearch() {
      searchInput.value = ''; results.hidden = true; clear.hidden = true;
      searchInput.setAttribute('aria-expanded', 'false');
    }
    const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
    const normalize = value => clean(value).replace(/₹/g, ' rupees ').replace(/%/g, ' percent ').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    function titleOf(details) {
      const summary = details.querySelector(':scope > summary');
      return clean(summary?.querySelector('strong')?.textContent || summary?.textContent);
    }
    function entryFor(input) {
      const field = input.closest('.field');
      const isAction = input.matches('button,a');
      const libraryRow = input.closest('.eq-row');
      const libraryFields = {make:'Make', wp:'Rating Wp', kw:'Rating kW', lengthMm:'Length mm', widthMm:'Width mm', tech:'Technology', label:'Name'};
      const libraryLabel = libraryRow ? libraryRow.dataset.kind + ' ' + (libraryFields[input.dataset.f] || input.dataset.f || '') : '';
      const actionLabel = clean(input.textContent) === '×' ? input.title || 'Remove' : input.textContent;
      const label = clean(input.getAttribute('aria-label') || (input.tagName === 'SUMMARY' ? titleOf(input.parentElement) :
        isAction ? actionLabel : input.labels?.[0]?.textContent || field?.querySelector('label')?.textContent || libraryLabel || input.placeholder || input.id || input.name));
      if (!label) return null;
      const path = [];
      for (let parent = input.parentElement; parent && parent !== panel; parent = parent.parentElement) {
        if (parent.tagName === 'DETAILS' && input !== parent.querySelector(':scope > summary')) path.unshift(titleOf(parent));
      }
      const group = input.closest('.studio-input-cluster,.system-input-group');
      const groupTitle = clean(group?.querySelector(':scope > h3')?.textContent);
      if (groupTitle) path.push(groupTitle);
      const itemTitle = clean(input.closest('.item-block')?.querySelector(':scope > .item-title')?.textContent);
      if (itemTitle) path.push(itemTitle);
      if (libraryRow) path.push(libraryRow.dataset.kind + ' library row ' + (Number(libraryRow.dataset.idx) + 1));
      const section = path.filter(Boolean).join(' › ') || 'Proposal tools';
      // Index authored metadata, never customer text, URLs, prices or file names.
      const hint = clean(field?.querySelector('.hint:not([id])')?.textContent);
      const options = input.tagName === 'SELECT' ? [...input.options].filter(o => !o.hidden && !o.disabled).map(o => clean(o.textContent)) : [];
      // Proposal names are customer data, not static setting choices.
      if (input.id === 'proposalSelect') options.length = 0;
      const fieldAliases = {
        costPerWp: 'price pricing rate cost per watt',
        totalProjectPrice: 'total project price lump sum final amount gst inclusive',
        monthlyBill: 'average monthly electricity bill offset',
        custName: 'client consumer name',
        custAddress: 'location site address', capacity: 'system size kilowatt',
        moduleMake: 'solar panel manufacturer brand', moduleWattage: 'panel wattage watts rating',
        inverterMake: 'inverter manufacturer brand', cableMake: 'cables wiring cable brand',
        galleryUrl: 'QR code qrcode link', tariff: 'electricity unit rate blended tariff saved',
        syncCatalogueBtn: 'equipment library Excel workbook catalogue sync refresh',
        openCatalogueExcel: 'equipment library add update module inverter cable Excel workbook',
        catalogueStatusLink: 'equipment library Excel workbook catalogue status sync',
        studioShareBtn: 'share link customer portal whatsapp copy url full short 9 page'
      };
      const aliases = (fieldAliases[input.id] || '') + (input.closest('[data-section="systemEnabled"]') ? ' additional systems additionals additions add-ons addons battery storage' : '');
      const keywords = [aliases, input.id, input.id.replace(/([a-z])([A-Z])/g, '$1 $2'), input.name, input.title, input.placeholder,
        input.dataset.page, input.dataset.key, hint, input.id ? form.querySelector('[data-setting-help="' + input.id + '"]')?.textContent : '', ...options].join(' ');
      const pageMatch = section.match(/\bPage\s+(\d+)\s*[-–—]/i);
      const pageLabel = pageMatch ? 'Page ' + pageMatch[1] : '';
      return {input, label, section, pageLabel, options, text: normalize(label + ' ' + section + ' ' + keywords), primary: normalize(label)};
    }
    function searchEntries() {
      const native = [...panel.querySelectorAll('input,select,textarea,button,a[href],a[aria-disabled],summary')].filter(input =>
        !input.closest('.studio-search,.studio-overview,.studio-feedback,#legacyProposalManagement,.qs-dd-menu,.studio-share-popover') &&
        !input.matches('[type="hidden"],#systemEnabled,#bessEnabled,#systemTemplate,[data-bess-choice],[data-system-choice],.qs-dd-trigger,.qs-dd-item')
      ).map(entryFor).filter(Boolean);
      const documentText = (window.DocumentStudio?.searchEntries?.() || []).map(item=>({...item,options:[],text:normalize(item.label+' '+item.section),primary:normalize(item.label)}));
      return [...native,...documentText];
    }
    function visible(input) {
      return input && !input.disabled && input.getAttribute('aria-disabled') !== 'true' && input.getClientRects().length > 0 && !input.closest('[hidden]');
    }
    function navigate(item) {
      clearSearch(); notice.hidden = true;
      let target = item.input;
      if (target.matches('input[type="file"]')) target = target.labels?.[0] || target;
      reveal(target);
      if (!visible(target)) {
        const custom = item.input.closest('.equipment-custom');
        let controller = custom ? $(custom.id.replace(/CustomWrap$/, '')) : null;
        const routes = [
          ['bessEconomics', 'bessUseCase'], ['bessBackupInputs', 'bessSizing'],
          ['bessCustomIdentity', 'bessModel'], ['bessAutoSetup', 'bessModel'],
          ['systemWaterTankField', 'systemWaterRoute'], ['systemWaterFields', 'systemWaterEnabled'],
          ['rwaEligibilityField', 'customerType']
        ];
        for (const [container, id] of routes) {
          if (!controller && $(container)?.contains(item.input) && visible($(id))) controller = $(id);
        }
        if (!controller && /^(bess|system)/.test(item.input.id)) controller = $('advancedSystemSelect');
        // Fall back to a visible owning disclosure, never force hidden fields on.
        if (!visible(controller)) controller = item.input.closest('.studio-section')?.querySelector(':scope > summary');
        if (!controller) controller = item.input.closest('details')?.querySelector(':scope > summary');
        if (controller) { reveal(controller); target = controller; }
        notice.textContent = item.label + ': setup required. ' +
          (custom ? 'Choose Custom… in the highlighted dropdown.' : 'Use the highlighted setup controls.') +
          ' Nothing was enabled or changed.';
        const anchor = target?.closest('.field') || target?.closest('.studio-section')?.querySelector(':scope > fieldset');
        if (anchor) anchor.before(notice);
        notice.hidden = false;
      }
      panel.querySelectorAll('.studio-search-target').forEach(el => el.classList.remove('studio-search-target'));
      if (target) {
        target.classList.add('studio-search-target');
        setTimeout(() => target.classList.remove('studio-search-target'), 3000);
      }
    }
    function find() {
      const query = normalize(searchInput.value), words = query.split(/\s+/).filter(Boolean);
      clear.hidden = !searchInput.value; results.hidden = !query; notice.hidden = true;
      searchInput.setAttribute('aria-expanded', String(!!query));
      const list = results.querySelector('ul'); list.replaceChildren();
      if (!query) return;
      const matches = searchEntries().filter(item => words.every(word => item.text.includes(word)));
      // Exact field labels win over hints, options and section matches.
      const score = item => item.primary === query ? 0 : words.every(w => item.primary.includes(w)) ? 1 : 2;
      matches.sort((a, b) => score(a) - score(b));
      results.querySelector('p').textContent = matches.length ? matches.length + ' matching settings & tools · all results below' : 'No matching settings. Try “tariff”, “module” or “QR”.';
      matches.forEach(item => {
        const li = element('li'), button = element('button'); button.type = 'button';
        if (item.input?.id) button.dataset.searchTarget = item.input.id;
        if (item.pageLabel) button.append(element('span', 'studio-search-page', item.pageLabel));
        button.append(element('strong', '', item.label), element('small', '', item.section));
        const option = item.options.find(text => words.some(word => normalize(text).includes(word)));
        if (option && !words.every(word => item.primary.includes(word))) button.append(element('small', 'studio-search-option', 'Option: ' + option + ' · choose in dropdown'));
        if (item.input && (item.input.closest('[hidden]') || item.input.disabled)) button.append(element('small', '', 'Conditional setting · opens setup, does not enable it'));
        if (item.input?.matches('button,a,input[type="file"]')) button.append(element('small', '', 'Locate only · does not run this action'));
        button.addEventListener('click', () => {if(item.activate){clearSearch();item.activate();}else navigate(item);}); li.append(button); list.append(li);
      });
    }
    searchInput.addEventListener('input', find);
    clear.addEventListener('click', () => { clearSearch(); notice.hidden = true; searchInput.focus(); });
    searchInput.addEventListener('keydown', e => {
      if (e.key === 'Escape') { clearSearch(); notice.hidden = true; e.stopPropagation(); }
      if (e.key === 'ArrowDown') { const first = results.querySelector('button'); if (first && !results.hidden) { e.preventDefault(); first.focus(); } }
      if (e.key === 'Enter') { const first = results.querySelector('button'); if (first && !results.hidden) { e.preventDefault(); first.click(); } }
    });
    results.addEventListener('keydown', e => {
      const buttons = [...results.querySelectorAll('button')], index = buttons.indexOf(document.activeElement);
      if (e.key === 'Escape') { clearSearch(); searchInput.focus(); e.stopPropagation(); }
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault(); const next = index + (e.key === 'ArrowDown' ? 1 : -1);
        (next < 0 ? searchInput : buttons[Math.min(next, buttons.length - 1)])?.focus();
      }
    });
    /* Rounded accessible dropdown menus for Equipment & Mixed-Bank selects.
       Keeps every original <select> intact in the DOM (and before its
       *CustomWrap sibling) while replacing the harsh native rectangular popup
       with a rounded menu aligned to the trigger. */
    const ENHANCED_SELECTS = [];
    const OPT_SUBTITLES = {
      none: 'Standard string inverter',
      auto: 'Uses inverter datasheet model',
      manual: 'Choose or type custom model'
    };
    const MIXED_SUBTITLES = {
      no: 'Single inverter',
      yes: 'Combine multiple inverters'
    };
    const COVER_SYSTEM_SUBTITLES = {
      auto: 'Inspects roof, optimizer, structure & storage',
      none: 'Leave System Type off Page 1'
    };
    let activeMenu = null, activeSelect = null, menuOpenedAt = 0;

    function selectTone(sel) {
      return sel?.closest?.('[data-tone]')?.dataset.tone || 'slate';
    }

    function customInputForSelect(sel) {
      if (!sel) return null;
      if (sel.id) return $(sel.id + 'Custom');
      const bankRow = sel.closest && sel.closest('.inverter-bank-row');
      if (!bankRow) return null;
      if (sel.classList.contains('inverter-bank-make')) return bankRow.querySelector('.inverter-bank-make-custom');
      if (sel.classList.contains('inverter-bank-model')) return bankRow.querySelector('.inverter-bank-model-custom');
      return null;
    }

    function selectDisplayText(sel) {
      const opt = sel.selectedOptions?.[0] || sel.options?.[sel.selectedIndex] || sel.options?.[0];
      if (!opt) {
        if (sel.id === 'optimizerModel' && $('optimizerSystem')?.value === 'auto') return 'No paired optimizer';
        return 'Select…';
      }
      if (opt.hasAttribute('data-custom')) {
        if (opt.dataset.matchedModel) return opt.dataset.matchedModel;
        const typed = (customInputForSelect(sel) || {}).value || opt.value || '';
        return typed ? 'Custom: ' + typed : (opt.textContent || 'Custom…');
      }
      if (sel.id === 'coverSystemType' && opt.value === 'auto') {
        const detected = window.DocumentStudio?.detectSystemType?.(window.Render?.lastState || window.Render?.readState?.());
        return detected ? 'Auto · ' + detected : (opt.textContent || 'Auto');
      }
      return opt.textContent || '';
    }

    function syncTrigger(sel) {
      const trig = sel?._qsTrigger;
      if (!trig) return;
      const tone = selectTone(sel);
      const label = selectDisplayText(sel);
      const disabled = !!sel.disabled;
      const open = activeSelect === sel;
      const key = `${tone}\0${disabled ? 1 : 0}\0${open ? 1 : 0}\0${label}`;
      if (trig._qsKey === key) return;
      trig._qsKey = key;
      trig.dataset.tone = tone;
      (trig._qsLabelEl || trig.querySelector('.qs-dd-label')).textContent = label;
      trig.classList.toggle('is-disabled', disabled);
      trig.classList.toggle('is-open', open);
    }

    let scanBankFn = null;
    function syncAllTriggers() {
      if (scanBankFn) scanBankFn();
      for (let i = ENHANCED_SELECTS.length - 1; i >= 0; i--) {
        const sel = ENHANCED_SELECTS[i];
        if (!sel.isConnected) { ENHANCED_SELECTS.splice(i, 1); continue; }
        syncTrigger(sel);
      }
    }

    function closeMenu(returnFocus) {
      if (activeMenu) { activeMenu.remove(); activeMenu = null; }
      const prev = activeSelect;
      activeSelect = null;
      if (prev) {
        syncTrigger(prev);
        if (returnFocus) prev.focus({ preventScroll: true });
      }
    }

    function openMenu(sel) {
      if (!sel || sel.disabled) return;
      if (activeSelect === sel && activeMenu) { closeMenu(false); return; }
      closeMenu(false);
      const trig = sel._qsTrigger;
      if (!trig) return;
      const opts = [...sel.options].filter((o) => !o.hidden);
      if (!opts.length) return;
      /* Measure trigger geometry before building/appending the menu so opening
         only triggers a single layout pass. */
      const rect = trig.getBoundingClientRect();
      const tone = selectTone(sel);
      const menu = element('div', 'qs-dd-menu');
      menu.dataset.tone = tone;
      menu.setAttribute('role', 'listbox');
      menu.setAttribute('aria-label', sel.labels?.[0]?.textContent || sel.getAttribute('aria-label') || sel.id || 'Options');
      const frag = document.createDocumentFragment();
      let chosen = null;
      opts.forEach((opt) => {
        const isCustomOpt = opt.hasAttribute('data-custom');
        const btn = element('button', 'qs-dd-item' + (opt.selected ? ' is-selected' : '') + (isCustomOpt ? ' is-custom-opt' : ''));
        if (opt.selected) chosen = btn;
        btn.type = 'button';
        btn.setAttribute('role', 'option');
        btn.setAttribute('aria-selected', String(!!opt.selected));
        btn.disabled = !!opt.disabled;
        const copy = element('span', 'qs-dd-item-copy');
        if (sel.id === 'optimizerSystem' && OPT_SUBTITLES[opt.value]) {
          copy.append(element('strong', '', opt.textContent), element('small', '', OPT_SUBTITLES[opt.value]));
        } else if (sel.id === 'inverterMixedSelect' && MIXED_SUBTITLES[opt.value]) {
          copy.append(element('strong', '', opt.textContent), element('small', '', MIXED_SUBTITLES[opt.value]));
        } else if (sel.id === 'coverSystemType' && COVER_SYSTEM_SUBTITLES[opt.value]) {
          const title = opt.value === 'auto' ? 'Auto — Detect from proposal' : opt.textContent;
          copy.append(element('strong', '', title), element('small', '', COVER_SYSTEM_SUBTITLES[opt.value]));
        } else if (isCustomOpt) {
          copy.append(element('strong', '', opt.textContent || 'Custom…'), element('span', 'qs-dd-badge', 'Type own'));
        } else {
          copy.append(element('span', '', opt.textContent));
        }
        const check = element('span', 'qs-dd-check', opt.selected ? '✓' : '');
        check.setAttribute('aria-hidden', 'true');
        btn.append(copy, check);
        btn.addEventListener('click', () => {
          const bankRowBefore = sel.closest && sel.closest('.inverter-bank-row');
          const bankHost = bankRowBefore && bankRowBefore.parentElement;
          const bankIdxBefore = bankHost ? [...bankHost.querySelectorAll('.inverter-bank-row')].indexOf(bankRowBefore) : -1;
          const isBankMake = sel.classList.contains('inverter-bank-make');
          const idx = [...sel.options].indexOf(opt);
          if (idx >= 0) sel.selectedIndex = idx;
          opt.selected = true;
          closeMenu(false);
          const applyPick = () => {
            sel.dispatchEvent(new Event('input', { bubbles: true }));
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            syncAllTriggers();
          };
          if (typeof window.__qsBatchUserPick === 'function') window.__qsBatchUserPick(applyPick);
          else applyPick();
          if (isCustomOpt) {
            let customInput = customInputForSelect(sel);
            if ((!customInput || !customInput.isConnected) && bankIdxBefore >= 0 && bankHost && bankHost.isConnected) {
              const rowNow = bankHost.querySelectorAll('.inverter-bank-row')[bankIdxBefore];
              customInput = rowNow && rowNow.querySelector(isBankMake ? '.inverter-bank-make-custom' : '.inverter-bank-model-custom');
            }
            if (customInput && !customInput.disabled) customInput.focus();
          } else {
            let targetSel = sel;
            if (!targetSel.isConnected && bankIdxBefore >= 0 && bankHost && bankHost.isConnected) {
              const rowNow = bankHost.querySelectorAll('.inverter-bank-row')[bankIdxBefore];
              targetSel = (rowNow && rowNow.querySelector(isBankMake ? '.inverter-bank-make' : '.inverter-bank-model')) || targetSel;
            }
            if (targetSel && targetSel.isConnected) targetSel.focus({ preventScroll: true });
          }
        });
        frag.append(btn);
      });
      menu.append(frag);

      const minW = (sel.id === 'optimizerSystem' || sel.id === 'inverterMixedSelect' || sel.id === 'coverSystemType') ? Math.max(rect.width, 250) : rect.width;
      const width = Math.min(Math.max(rect.width, minW), window.innerWidth - 16);
      const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
      const spaceBelow = window.innerHeight - rect.bottom - 12;
      const spaceAbove = rect.top - 12;
      menu.style.width = width + 'px';
      menu.style.left = left + 'px';
      if (spaceBelow >= 175 || spaceBelow >= spaceAbove) {
        menu.style.top = (rect.bottom + 6) + 'px';
        menu.style.bottom = 'auto';
        menu.style.maxHeight = Math.max(120, Math.min(280, spaceBelow)) + 'px';
      } else {
        menu.style.top = 'auto';
        menu.style.bottom = (window.innerHeight - rect.top + 6) + 'px';
        menu.style.maxHeight = Math.max(120, Math.min(280, spaceAbove)) + 'px';
      }
      document.body.append(menu);
      activeMenu = menu;
      activeSelect = sel;
      menuOpenedAt = performance.now();
      syncTrigger(sel);
      if (chosen) {
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => { if (chosen.isConnected) chosen.scrollIntoView({ block: 'nearest' }); });
        } else {
          chosen.scrollIntoView({ block: 'nearest' });
        }
      }

      menu.addEventListener('keydown', (e) => {
        const items = [...menu.querySelectorAll('.qs-dd-item:not(:disabled)')];
        const i = items.indexOf(document.activeElement);
        if (e.key === 'Escape') { e.preventDefault(); closeMenu(true); return; }
        if (e.key === 'ArrowDown') { e.preventDefault(); (items[Math.min(items.length - 1, Math.max(0, i + 1))] || items[0])?.focus(); }
        if (e.key === 'ArrowUp') { e.preventDefault(); (items[Math.max(0, i - 1)] || items[0])?.focus(); }
      });
    }

    function upgradeSelect(sel) {
      if (!sel || sel.tagName !== 'SELECT' || sel.dataset.qsDd) return;
      sel.dataset.qsDd = '1';
      const trig = element('button', 'qs-dd-trigger');
      trig.type = 'button';
      trig.tabIndex = -1;
      trig.setAttribute('aria-hidden', 'true');
      trig.dataset.tone = selectTone(sel);
      trig.innerHTML = '<span class="qs-dd-label"></span><span class="qs-dd-chev" aria-hidden="true"></span>';
      trig._qsLabelEl = trig.querySelector('.qs-dd-label');
      sel._qsTrigger = trig;
      const bankRow = sel.closest('.inverter-bank-row');
      if (bankRow) {
        const box = element('div', 'qs-dd-box ' + (sel.classList.contains('inverter-bank-make') ? 'bank-make-box' : 'bank-model-box'));
        sel.before(box);
        box.append(trig, sel);
      } else {
        const host = sel.closest('.field');
        if (host) host.classList.add('qs-dd-host');
        sel.before(trig);
      }
      sel.classList.add('qs-dd-native');
      ENHANCED_SELECTS.push(sel);
      syncTrigger(sel);

      sel.addEventListener('mousedown', (e) => {
        if (e.button !== 0 || sel.disabled) return;
        e.preventDefault();
        sel.focus({ preventScroll: true });
        openMenu(sel);
      });
      sel.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && activeMenu) {
          e.preventDefault();
          closeMenu(true);
          return;
        }
        if (sel.disabled) return;
        if ([' ', 'Enter', 'ArrowDown', 'ArrowUp', 'F4'].includes(e.key)) {
          e.preventDefault();
          openMenu(sel);
        }
      });
      sel.addEventListener('focus', () => trig.classList.add('is-focused'));
      sel.addEventListener('blur', () => trig.classList.remove('is-focused'));
      sel.addEventListener('change', () => syncAllTriggers());
      sel.addEventListener('input', () => syncAllTriggers());
      sel.addEventListener('qs:sync', () => syncTrigger(sel));
      const customPartner = sel.id ? $(sel.id + 'Custom') : null;
      if (customPartner) customPartner.addEventListener('input', () => syncTrigger(sel));
      const obs = new MutationObserver(() => syncTrigger(sel));
      obs.observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
    }

    function upgradeEquipmentSelects() {
      ['coverSystemType', 'moduleMake', 'moduleModel', 'moduleTech', 'inverterMake', 'inverterModel', 'optimizerSystem', 'optimizerModel', 'inverterMixedSelect', 'mountMake', 'cableMake', 'roofType'].forEach((id) => upgradeSelect($(id)));
      const bankEditor = $('inverterBankEditor');
      if (bankEditor) {
        scanBankFn = () => bankEditor.querySelectorAll('select').forEach(upgradeSelect);
        scanBankFn();
        new MutationObserver(scanBankFn).observe(bankEditor, { childList: true });
      }
      document.addEventListener('mousedown', (e) => {
        if (!activeMenu) return;
        if (e.target.closest('.qs-dd-menu') || e.target === activeSelect || e.target.closest?.('.qs-dd-trigger') === activeSelect?._qsTrigger) return;
        closeMenu(false);
      }, true);
      window.addEventListener('resize', () => closeMenu(false));
      panel.addEventListener('scroll', () => {
        if (!activeMenu || performance.now() - menuOpenedAt < 100) return;
        closeMenu(false);
      }, { passive: true });
    }
    upgradeEquipmentSelects();

    /* ---------- Footer Share Links (Full Detailed + Short 9-Page, Cloud & Dashboard Synced) ---------- */
    const PORTAL_MAP_LS_KEY = 'qstudio.portalMap';
    const LINK_URLS_LS_KEY = 'qstudio.linkUrls';
    const FORMAT_PORTALS_LS_KEY = 'qstudio.portalFormats';
    const PUB_SIG_LS_KEY = 'qstudio.pubSignatures';
    const CLOUD_REV_LS_KEY = 'qstudio.cloudRev';
    const sameTabShareRevMap = new Map(); /* cloudId -> { staleRev, latestRev, status } */

    if (window.PlatformAPI && typeof window.PlatformAPI.updateProposal === 'function' && !window.PlatformAPI.__qsShareRevWrapped) {
      const origUpdateProposal = window.PlatformAPI.updateProposal.bind(window.PlatformAPI);
      window.PlatformAPI.updateProposal = async function (id, payload) {
        const tracked = id && sameTabShareRevMap.get(id);
        if (tracked && payload && typeof payload === 'object') {
          if (payload.baseRevision != null && Number(payload.baseRevision) === tracked.staleRev) {
            payload = Object.assign({}, payload, { baseRevision: tracked.latestRev });
          }
          if (tracked.status && (payload.status === 'draft' || payload.status === 'ready') && tracked.status === 'sent') {
            payload = Object.assign({}, payload, { status: tracked.status });
          }
        }
        const res = await origUpdateProposal(id, payload);
        if (id && res && res.proposal && res.proposal.revision != null) {
          sameTabShareRevMap.delete(id);
        }
        return res;
      };
      window.PlatformAPI.__qsShareRevWrapped = true;
    }

    async function reconcileSameTabCloudRevision(cloudId, prevKnownRev) {
      const api = window.PlatformAPI;
      if (!api || !cloudId) return;
      try {
        const got = await api.getProposal(cloudId);
        const prop = got && got.proposal;
        if (!prop || prop.revision == null) return;
        const latestRev = Math.floor(Number(prop.revision));
        if (!Number.isFinite(latestRev) || latestRev < 1) return;
        const revs = readLsJson(CLOUD_REV_LS_KEY);
        const staleRev = Number.isFinite(Number(prevKnownRev)) && Number(prevKnownRev) > 0
          ? Math.floor(Number(prevKnownRev))
          : Math.floor(Number(revs[cloudId] || 0));
        revs[cloudId] = latestRev;
        writeLsJson(CLOUD_REV_LS_KEY, revs);
        if (staleRev > 0 && staleRev !== latestRev) {
          sameTabShareRevMap.set(cloudId, { staleRev, latestRev, status: prop.status || '' });
        }
        const activeId = window.Proposals?.activeId?.();
        if (activeId && window.CloudBridge?.cloudIdFor?.(activeId) === cloudId && prop.status) {
          const blob = window.Proposals.get(activeId);
          if (blob && blob.status !== prop.status) {
            blob.status = prop.status;
            window.Proposals.put(blob);
          }
        }
      } catch (_) {}
    }

    function readLsJson(key) {
      try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; }
      catch (_) { return {}; }
    }
    function writeLsJson(key, obj) {
      try { localStorage.setItem(key, JSON.stringify(obj)); } catch (_) {}
    }
    function inferLinkFormatFromMeta(linkObj, urlStr) {
      if (linkObj && (linkObj.proposalFormat === 'power' || linkObj.proposalFormat === 'full')) {
        return linkObj.proposalFormat;
      }
      const lbl = String((linkObj && linkObj.label) || '');
      if (/\b(short\s+proposal|power\s+proposal|short\s*\(9[- ]?page\)|9[- ]page\s+report)\b/i.test(lbl) || /\[short\]/i.test(lbl)) return 'power';
      if (/\b(full\s+proposal|detailed\s+proposal|full\s*\(detailed\))\b/i.test(lbl) || /\[full\]/i.test(lbl)) return 'full';
      const u = String(urlStr || '');
      if (/-short-[0-9a-f]{24,}/i.test(u) || /[?&](?:format|view)=(?:power|short)\b/i.test(u)) return 'power';
      if (/-full-[0-9a-f]{24,}/i.test(u)) return 'full';
      return null;
    }
    function normalizeAbsPortalUrl(rawUrl, resp) {
      let path = '';
      const acc = resp && (resp.link || resp.access);
      if (rawUrl) {
        try {
          const u = new URL(rawUrl, location.origin);
          return location.origin + u.pathname + u.search + u.hash;
        } catch (_) {
          path = String(rawUrl);
        }
      }
      if (!path && acc && acc.portalPath && acc.portalPath !== '/portal.html?t=') path = String(acc.portalPath);
      if (!path && resp && typeof resp.rawToken === 'string' && resp.rawToken) {
        path = '/portal.html?t=' + encodeURIComponent(resp.rawToken);
      }
      if (!path && resp && typeof resp.portalUrl === 'string' && resp.portalUrl) {
        try {
          const u = new URL(resp.portalUrl, location.origin);
          path = u.pathname + u.search + u.hash;
        } catch (_) {}
      }
      return path ? (location.origin + path) : '';
    }
    function currentQuoteSignature() {
      try {
        const rawForm = window.StateStore?.collectForm ? window.StateStore.collectForm() : {};
        const cleanForm = {};
        Object.keys(rawForm).sort().forEach(k => {
          if (k === 'shareUrl' || k === 'docTextSearch' || k.startsWith('docEdit-')) return;
          cleanForm[k] = rawForm[k];
        });
        const active = window.Proposals?.active ? window.Proposals.active() : null;
        return JSON.stringify({
          f: cleanForm,
          o: active?.options || [],
          c: active?.content || null
        });
      } catch (_) {
        return '';
      }
    }
    function bumpMinorVersionLabel(vLabel) {
      const s = String(vLabel || '1.0').trim().replace(/^v/i, '');
      const m = s.match(/^(\d+)(?:\.(\d+))?$/);
      if (!m) return '1.1';
      return m[1] + '.' + (Number(m[2] || 0) + 1);
    }
    function rememberFormatLink(cloudId, format, tokenObj, absUrl) {
      if (!cloudId || !absUrl) return;
      const fmt = format === 'power' ? 'power' : 'full';
      const tokenId = tokenObj && tokenObj.id ? String(tokenObj.id) : '';
      const versionId = tokenObj && tokenObj.versionId ? String(tokenObj.versionId) : '';
      if (tokenId) {
        const links = readLsJson(LINK_URLS_LS_KEY);
        links[tokenId] = absUrl;
        writeLsJson(LINK_URLS_LS_KEY, links);
      }
      const byCloud = readLsJson(FORMAT_PORTALS_LS_KEY);
      if (!byCloud[cloudId] || typeof byCloud[cloudId] !== 'object') byCloud[cloudId] = {};
      byCloud[cloudId][fmt] = { tokenId, versionId, url: absUrl, updatedAt: Date.now() };
      writeLsJson(FORMAT_PORTALS_LS_KEY, byCloud);
      const portals = readLsJson(PORTAL_MAP_LS_KEY);
      if (fmt === 'full' || !portals[cloudId]) {
        portals[cloudId] = absUrl;
        writeLsJson(PORTAL_MAP_LS_KEY, portals);
      }
      syncShareUrlField(absUrl, fmt);
    }
    function syncShareUrlField(absUrl, fmt) {
      const shareInput = $('shareUrl');
      if (!shareInput || !absUrl) return false;
      const currentVal = String(shareInput.value || '').trim();
      const selectedFmt = $('pdfFormat')?.value === 'power' ? 'power' : 'full';
      const isPortalUrl = !currentVal || /\/portal\.html\?t=/i.test(currentVal);
      if (isPortalUrl && (fmt === selectedFmt || !currentVal)) {
        if (shareInput.value !== absUrl) {
          shareInput.value = absUrl;
          try { window.Render?.renderAll?.(); window.__qsSaveNow?.(); } catch (_) {}
          return true;
        }
      }
      return false;
    }

    const shareState = {
      busy: false,
      signedIn: null,
      cloudId: null,
      latestVersion: null,
      full: null,  /* { id, url, openCount, versionId } */
      power: null, /* { id, url, openCount, versionId } */
      stale: false
    };
    let shareFeedbackTimer = null;

    function showShareFeedback(msg, kind) {
      const el = $('studioShareFeedback');
      if (!el) return;
      clearTimeout(shareFeedbackTimer);
      if (!msg) { el.hidden = true; el.textContent = ''; return; }
      el.hidden = false;
      el.dataset.kind = kind || 'ok';
      el.textContent = msg;
      if (kind !== 'err') {
        shareFeedbackTimer = setTimeout(() => { el.hidden = true; }, 3800);
      }
    }
    async function copyTextSafe(text) {
      if (!text) return false;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
          return true;
        }
      } catch (_) {}
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return !!ok;
      } catch (_) {
        return false;
      }
    }
    function updateShareCardHighlight() {
      const curFmt = $('pdfFormat')?.value === 'power' ? 'power' : 'full';
      const fullPages = window.Render?.lastVisible?.length;
      if ($('studioShareFullPages')) {
        $('studioShareFullPages').textContent = fullPages ? ('Detailed · ' + fullPages + ' pages') : 'Detailed · All pages';
      }
      sharePopover.querySelectorAll('.studio-share-card').forEach(card => {
        card.classList.toggle('is-selected-format', card.dataset.shareCard === curFmt);
      });
    }
    function renderSharePopoverUI() {
      updateShareCardHighlight();
      const activeLocalId = window.Proposals?.activeId?.();
      const cloudId = window.CloudBridge?.cloudIdFor?.(activeLocalId) || shareState.cloudId || null;
      const dashLink = $('studioShareDashLink');
      if (dashLink) {
        dashLink.href = cloudId
          ? ('dashboard.html?panel=publish&proposal=' + encodeURIComponent(cloudId))
          : 'dashboard.html?panel=publish';
      }
      const cachedFormats = cloudId ? (readLsJson(FORMAT_PORTALS_LS_KEY)[cloudId] || {}) : {};
      const fullInfo = shareState.full || (cachedFormats.full?.url ? { id: cachedFormats.full.tokenId || '', url: cachedFormats.full.url, openCount: null } : null);
      const shortInfo = shareState.power || (cachedFormats.power?.url ? { id: cachedFormats.power.tokenId || '', url: cachedFormats.power.url, openCount: null } : null);

      const dot = $('studioShareDot');
      if (dot) dot.hidden = !(fullInfo?.url || shortInfo?.url);

      const pill = $('studioShareSyncPill');
      if (pill) {
        if (shareState.busy) {
          pill.textContent = 'Syncing…';
          pill.dataset.tone = 'busy';
        } else if (shareState.signedIn === false) {
          pill.textContent = 'Sign in required';
          pill.dataset.tone = 'warn';
        } else if (shareState.latestVersion) {
          pill.textContent = 'Synced · v' + String(shareState.latestVersion.versionLabel || '1.0').replace(/^v/i, '');
          pill.dataset.tone = shareState.stale ? 'warn' : 'ok';
        } else if (cloudId) {
          pill.textContent = 'Cloud draft';
          pill.dataset.tone = 'neutral';
        } else {
          pill.textContent = 'Local draft';
          pill.dataset.tone = 'neutral';
        }
      }

      const authBar = $('studioShareAuthBar');
      if (authBar) authBar.hidden = shareState.signedIn !== false;

      const staleBar = $('studioShareStaleBar');
      if (staleBar) {
        staleBar.hidden = !(shareState.signedIn !== false && shareState.stale && (fullInfo?.url || shortInfo?.url));
      }

      [
        ['full', fullInfo, 'studioShareFullReady', 'studioShareFullEmpty', 'studioShareFullInput', 'studioShareFullOpen', 'studioShareFullOpens'],
        ['power', shortInfo, 'studioShareShortReady', 'studioShareShortEmpty', 'studioShareShortInput', 'studioShareShortOpen', 'studioShareShortOpens']
      ].forEach(([, info, readyId, emptyId, inputId, openId, opensId]) => {
        const hasUrl = !!(info && info.url);
        if ($(readyId)) $(readyId).hidden = !hasUrl;
        if ($(emptyId)) $(emptyId).hidden = hasUrl;
        if (hasUrl) {
          if ($(inputId)) $(inputId).value = info.url;
          if ($(openId)) $(openId).href = info.url;
        }
        const opensEl = $(opensId);
        if (opensEl) {
          if (hasUrl && typeof info.openCount === 'number') {
            opensEl.hidden = false;
            opensEl.textContent = info.openCount === 1 ? '1 open' : (info.openCount + ' opens');
          } else {
            opensEl.hidden = true;
          }
        }
      });

      sharePopover.querySelectorAll('button').forEach(btn => {
        if (btn.id === 'studioShareClose') return;
        btn.disabled = !!shareState.busy;
      });
    }

    async function refreshShareStateFromCloud() {
      const api = window.PlatformAPI;
      const activeLocalId = window.Proposals?.activeId?.();
      const cloudId = window.CloudBridge?.cloudIdFor?.(activeLocalId) || null;
      if (shareState.cloudId !== cloudId) {
        shareState.cloudId = cloudId;
        shareState.full = null;
        shareState.power = null;
        shareState.latestVersion = null;
        shareState.stale = false;
      }
      renderSharePopoverUI();

      if (!api || typeof api.currentUser !== 'function') {
        shareState.signedIn = false;
        renderSharePopoverUI();
        return;
      }
      let user = null;
      try {
        user = await api.currentUser();
      } catch (_) {
        user = null;
      }
      if (!user) {
        shareState.signedIn = false;
        renderSharePopoverUI();
        return;
      }
      shareState.signedIn = true;
      if (!cloudId) {
        renderSharePopoverUI();
        return;
      }
      try {
        const [versRes, linksRes, sendsRes] = await Promise.all([
          api.listVersions(cloudId).catch(() => ({ versions: [] })),
          api.listLinks(cloudId).catch(() => ({ links: [] })),
          api.listSends(cloudId).catch(() => ({ sends: [] }))
        ]);
        if ((window.CloudBridge?.cloudIdFor?.(window.Proposals?.activeId?.()) || null) !== cloudId) return;
        const versions = (versRes && versRes.versions) || [];
        const links = (linksRes && linksRes.links) || [];
        const sends = (sendsRes && sendsRes.sends) || [];
        const latestVersion = versions[0] || null;
        shareState.latestVersion = latestVersion;

        const localLinks = readLsJson(LINK_URLS_LS_KEY);
        let localLinksChanged = false;
        const sendsByToken = {};
        sends.forEach(s => {
          if (s && s.tokenId && s.portalUrl && !sendsByToken[s.tokenId]) {
            const abs = normalizeAbsPortalUrl(s.portalUrl);
            if (abs) {
              sendsByToken[s.tokenId] = abs;
              if (!localLinks[s.tokenId]) {
                localLinks[s.tokenId] = abs;
                localLinksChanged = true;
              }
            }
          }
        });

        // Clean any revoked/expired links from local caches so Studio matches Dashboard 1:1.
        const formatMapAll = readLsJson(FORMAT_PORTALS_LS_KEY);
        const formatMap = formatMapAll[cloudId] && typeof formatMapAll[cloudId] === 'object' ? formatMapAll[cloudId] : {};
        let formatMapChanged = false;
        links.forEach(t => {
          if (!t.active) {
            if (localLinks[t.id]) { delete localLinks[t.id]; localLinksChanged = true; }
            ['full', 'power'].forEach(fmt => {
              if (formatMap[fmt] && formatMap[fmt].tokenId === t.id) {
                delete formatMap[fmt];
                formatMapChanged = true;
              }
            });
          }
        });
        if (localLinksChanged) writeLsJson(LINK_URLS_LS_KEY, localLinks);

        const activeLinks = links.filter(t => t && t.active && (!latestVersion || t.versionId === latestVersion.id));
        let foundFull = null;
        let foundPower = null;
        let genericFallback = null;
        activeLinks.forEach(t => {
          const url = localLinks[t.id] || sendsByToken[t.id] || '';
          if (!url) return;
          const fmt = inferLinkFormatFromMeta(t, url);
          const item = { id: t.id, url, openCount: Number(t.openCount || 0), versionId: t.versionId };
          if (fmt === 'power' && !foundPower) foundPower = item;
          else if (fmt === 'full' && !foundFull) foundFull = item;
          else if (!fmt && !genericFallback) genericFallback = item;
        });
        if (!foundFull && genericFallback) foundFull = genericFallback;

        if (foundFull) {
          formatMap.full = { tokenId: foundFull.id, versionId: foundFull.versionId, url: foundFull.url, updatedAt: Date.now() };
          formatMapChanged = true;
        } else if (formatMap.full && links.some(t => t.id === formatMap.full.tokenId && (!t.active || (latestVersion && t.versionId !== latestVersion.id)))) {
          delete formatMap.full;
          formatMapChanged = true;
        }
        if (foundPower) {
          formatMap.power = { tokenId: foundPower.id, versionId: foundPower.versionId, url: foundPower.url, updatedAt: Date.now() };
          formatMapChanged = true;
        } else if (formatMap.power && links.some(t => t.id === formatMap.power.tokenId && (!t.active || (latestVersion && t.versionId !== latestVersion.id)))) {
          delete formatMap.power;
          formatMapChanged = true;
        }
        if (formatMapChanged) {
          formatMapAll[cloudId] = formatMap;
          writeLsJson(FORMAT_PORTALS_LS_KEY, formatMapAll);
        }

        shareState.full = foundFull;
        shareState.power = foundPower;

        const pubSigs = readLsJson(PUB_SIG_LS_KEY);
        const savedSig = latestVersion ? pubSigs[cloudId + ':' + latestVersion.id] : '';
        const hasUnsaved = !!(window.CloudBridge?.hasUnsavedChanges?.());
        shareState.stale = !!(latestVersion && (hasUnsaved || (savedSig && savedSig !== currentQuoteSignature())));
      } catch (_) {}
      renderSharePopoverUI();
    }

    function whatsappDigitsFromForm(val) {
      const raw = String(val || '').trim();
      if (!raw) return '';
      let digits = raw.replace(/\D/g, '');
      if (/^[6-9]\d{9}$/.test(digits)) digits = '91' + digits;
      return /^[1-9]\d{10,14}$/.test(digits) ? digits : '';
    }
    function buildShareMessage(format, portalUrl) {
      const st = window.Render?.lastState || window.StateStore?.collectForm?.() || {};
      const cust = String(st.custName || '').trim();
      const cap = String(st.capacity || '').trim();
      const ref = String(st.propRef || '').trim();
      const company = String(st.companyName || 'KTM Energy Experts').trim();
      const docKind = format === 'power' ? '9-Page Solar Proposal Summary' : 'Detailed Solar Proposal';
      const meta = [cap ? (cap + ' kWp') : '', ref ? ('Ref ' + ref) : ''].filter(Boolean).join(' · ');
      return (cust ? ('Hello ' + cust + ',\n\n') : 'Hello,\n\n') +
        'Please find your ' + docKind + (meta ? (' (' + meta + ')') : '') + ' prepared by ' + company + ':\n' +
        portalUrl;
    }
    async function syncSendWithDashboard(cloudId, format, tokenInfo, actionKind) {
      const api = window.PlatformAPI;
      if (!api || !cloudId || !tokenInfo || !tokenInfo.id || !tokenInfo.url) return;
      try {
        const st = window.Render?.lastState || window.StateStore?.collectForm?.() || {};
        const custName = String(st.custName || '').trim();
        const rawPhone = String(st.custPhone || st.customerPhone || '').trim();
        const waDigits = whatsappDigitsFromForm(rawPhone);
        const isWa = actionKind === 'whatsapp';
        const channel = isWa ? (waDigits ? 'whatsapp_manual' : 'other') : 'copy_link';
        const fmtTag = format === 'power' ? 'Short Proposal (9-Page)' : 'Full Proposal (Detailed)';

        const existingSendsRes = await api.listSends(cloudId).catch(() => ({ sends: [] }));
        const existingSend = ((existingSendsRes && existingSendsRes.sends) || []).find(
          s => s && s.tokenId === tokenInfo.id && s.channel === channel
        );
        let sendId = existingSend ? existingSend.id : '';
        if (!sendId) {
          const created = await api.createSend(cloudId, {
            channel,
            proposalFormat: format,
            linkLabel: fmtTag,
            existingTokenId: tokenInfo.id,
            existingPortalUrl: tokenInfo.url,
            recipientName: custName || undefined,
            recipientTo: (channel === 'whatsapp_manual' ? rawPhone : '') || undefined,
            messageBody: isWa ? buildShareMessage(format, tokenInfo.url) : tokenInfo.url,
            note: (isWa ? 'Shared via WhatsApp from Studio (' : 'Copied link from Studio (') + fmtTag + ')'
          });
          sendId = created && created.send ? created.send.id : '';
        }
        if (sendId) {
          const prevRev = readLsJson(CLOUD_REV_LS_KEY)[cloudId];
          await api.updateSendState(
            sendId,
            'share_clicked',
            (isWa ? 'WhatsApp opened from Studio · ' : 'Link copied in Studio · ') + fmtTag
          ).catch(() => {});
          await reconcileSameTabCloudRevision(cloudId, prevRev);
        }
      } catch (_) {}
    }

    async function ensureStudioFormatLink(format, opts) {
      const options = opts || {};
      const fmt = format === 'power' ? 'power' : 'full';
      const api = window.PlatformAPI;
      const bridge = window.CloudBridge;
      if (!api || !bridge) throw new Error('Cloud connection is not ready.');
      const user = await api.currentUser().catch(() => null);
      if (!user) {
        shareState.signedIn = false;
        renderSharePopoverUI();
        throw new Error('Sign in on the Dashboard first to generate customer links.');
      }
      shareState.signedIn = true;

      const activeLocalId = window.Proposals?.activeId?.();
      let cloudId = bridge.cloudIdFor?.(activeLocalId) || null;
      if (!cloudId || bridge.hasUnsavedChanges?.() || options.forcePublish) {
        if (options.forcePublish && shareState.latestVersion && $('propVersion')) {
          $('propVersion').value = bumpMinorVersionLabel(shareState.latestVersion.versionLabel || $('propVersion').value);
          try { window.Render?.renderAll?.(); window.__qsSaveNow?.(); } catch (_) {}
        }
        const saveRes = await bridge.saveToCloud();
        if (!saveRes || saveRes.ok === false) {
          throw new Error((saveRes && saveRes.error) || 'Sign in on the Dashboard and save to cloud first.');
        }
        cloudId = (saveRes.proposal && saveRes.proposal.id) || bridge.cloudIdFor?.(activeLocalId) || null;
        if (!cloudId) throw new Error('Could not resolve cloud quotation ID.');
      }
      shareState.cloudId = cloudId;

      const [versRes, linksRes, sendsRes] = await Promise.all([
        api.listVersions(cloudId).catch(() => ({ versions: [] })),
        api.listLinks(cloudId).catch(() => ({ links: [] })),
        api.listSends(cloudId).catch(() => ({ sends: [] }))
      ]);
      const versions = (versRes && versRes.versions) || [];
      const links = (linksRes && linksRes.links) || [];
      const sends = (sendsRes && sendsRes.sends) || [];
      let latestVersion = versions[0] || null;

      if (!options.forcePublish && latestVersion) {
        const localLinks = readLsJson(LINK_URLS_LS_KEY);
        const sendsByToken = {};
        sends.forEach(s => {
          if (s && s.tokenId && s.portalUrl && !sendsByToken[s.tokenId]) {
            sendsByToken[s.tokenId] = normalizeAbsPortalUrl(s.portalUrl);
          }
        });
        const existing = links.find(t =>
          t && t.active && t.versionId === latestVersion.id &&
          inferLinkFormatFromMeta(t, localLinks[t.id] || sendsByToken[t.id]) === fmt &&
          (localLinks[t.id] || sendsByToken[t.id])
        );
        if (existing) {
          const url = localLinks[existing.id] || sendsByToken[existing.id];
          const info = { id: existing.id, url, openCount: Number(existing.openCount || 0), versionId: existing.versionId };
          rememberFormatLink(cloudId, fmt, existing, url);
          shareState[fmt] = info;
          return { cloudId, info };
        }
      }

      const hadOtherFormat = options.forcePublish
        ? (fmt === 'full' ? !!(shareState.power && shareState.power.url) : !!(shareState.full && shareState.full.url))
        : false;

      let createdResp = null;
      const prevRevBeforePub = readLsJson(CLOUD_REV_LS_KEY)[cloudId];
      if (!latestVersion || options.forcePublish) {
        const vLabel = ($('propVersion') && $('propVersion').value) || (latestVersion && latestVersion.versionLabel) || '1.0';
        createdResp = await api.publishProposal(cloudId, {
          versionLabel: vLabel,
          proposalFormat: fmt,
          expiresInDays: 30,
          note: 'Published from Quotation Studio'
        });
        await reconcileSameTabCloudRevision(cloudId, prevRevBeforePub);
        latestVersion = (createdResp && createdResp.version) || latestVersion;
        shareState.latestVersion = latestVersion;
        if (latestVersion && latestVersion.id) {
          const pubSigs = readLsJson(PUB_SIG_LS_KEY);
          pubSigs[cloudId + ':' + latestVersion.id] = currentQuoteSignature();
          writeLsJson(PUB_SIG_LS_KEY, pubSigs);
        }
        shareState.stale = false;
      } else {
        createdResp = await api.createLink(cloudId, {
          versionId: latestVersion.id,
          proposalFormat: fmt,
          expiresInDays: 30
        });
      }

      const tokObj = createdResp && (createdResp.link || createdResp.access);
      const absUrl = normalizeAbsPortalUrl('', createdResp);
      if (!absUrl) throw new Error('Server did not return a customer portal URL.');
      const shareUrlBefore = String(($('shareUrl') && $('shareUrl').value) || '');
      rememberFormatLink(cloudId, fmt, tokObj, absUrl);
      const info = {
        id: (tokObj && tokObj.id) || '',
        url: absUrl,
        openCount: 0,
        versionId: (latestVersion && latestVersion.id) || ''
      };
      shareState[fmt] = info;

      // If publishing latest version while both Full & Short links were in use, mint the companion format link on the new version too.
      if (hadOtherFormat && latestVersion && latestVersion.id) {
        const otherFmt = fmt === 'full' ? 'power' : 'full';
        try {
          const otherResp = await api.createLink(cloudId, {
            versionId: latestVersion.id,
            proposalFormat: otherFmt,
            expiresInDays: 30
          });
          const otherTok = otherResp && (otherResp.link || otherResp.access);
          const otherUrl = normalizeAbsPortalUrl('', otherResp);
          if (otherUrl) {
            rememberFormatLink(cloudId, otherFmt, otherTok, otherUrl);
            shareState[otherFmt] = {
              id: (otherTok && otherTok.id) || '',
              url: otherUrl,
              openCount: 0,
              versionId: latestVersion.id
            };
          }
        } catch (_) {}
      }

      if (String(($('shareUrl') && $('shareUrl').value) || '') !== shareUrlBefore) {
        await bridge.saveToCloud({ quiet: true }).catch(() => null);
      }

      return { cloudId, info };
    }

    async function handleShareAction(act, format) {
      if (shareState.busy) return;
      const fmt = format === 'power' ? 'power' : 'full';
      const fmtLabel = fmt === 'power' ? 'Short (9-Page)' : 'Full Proposal';
      shareState.busy = true;
      showShareFeedback('', 'ok');
      renderSharePopoverUI();
      try {
        if (act === 'publish-latest') {
          const primaryFmt = $('pdfFormat')?.value === 'power' ? 'power' : 'full';
          const { cloudId, info } = await ensureStudioFormatLink(primaryFmt, { forcePublish: true });
          const copied = await copyTextSafe(info.url);
          await syncSendWithDashboard(cloudId, primaryFmt, info, 'copy');
          if (shareState[primaryFmt === 'full' ? 'power' : 'full']?.id) {
            const otherFmt = primaryFmt === 'full' ? 'power' : 'full';
            await syncSendWithDashboard(cloudId, otherFmt, shareState[otherFmt], 'copy');
          }
          await refreshShareStateFromCloud();
          showShareFeedback(copied ? 'Published latest quotation & copied updated link!' : 'Published latest quotation links!', 'ok');
          return;
        }
        const { cloudId, info } = await ensureStudioFormatLink(fmt, { forcePublish: false });
        if (act === 'whatsapp') {
          const msg = buildShareMessage(fmt, info.url);
          const st = window.Render?.lastState || window.StateStore?.collectForm?.() || {};
          const digits = whatsappDigitsFromForm(st.custPhone || st.customerPhone || '');
          const waHref = 'https://wa.me/' + (digits ? digits : '') + '?text=' + encodeURIComponent(msg);
          window.open(waHref, '_blank', 'noopener,noreferrer');
          await syncSendWithDashboard(cloudId, fmt, info, 'whatsapp');
          showShareFeedback(fmtLabel + ' link opened in WhatsApp & synced to Dashboard.', 'ok');
        } else {
          const copied = await copyTextSafe(info.url);
          await syncSendWithDashboard(cloudId, fmt, info, 'copy');
          showShareFeedback(
            copied ? ('✓ ' + fmtLabel + ' link copied & synced to Dashboard!') : (fmtLabel + ' link ready — select URL to copy.'),
            copied ? 'ok' : 'info'
          );
        }
        await refreshShareStateFromCloud();
      } catch (err) {
        showShareFeedback((err && err.message) || 'Could not prepare customer link.', 'err');
      } finally {
        shareState.busy = false;
        renderSharePopoverUI();
      }
    }

    $('studioShareClose')?.addEventListener('click', () => {
      shareMenu.open = false;
      shareSummary.focus({ preventScroll: true });
    });
    $('studioSharePublishLatest')?.addEventListener('click', () => handleShareAction('publish-latest', 'full'));
    sharePopover.querySelectorAll('[data-share-act]').forEach(btn => {
      btn.addEventListener('click', () => handleShareAction(btn.dataset.shareAct, btn.dataset.format));
    });
    ['studioShareFullInput', 'studioShareShortInput'].forEach(inputId => {
      const inp = $(inputId);
      if (inp) {
        inp.addEventListener('focus', () => inp.select());
        inp.addEventListener('click', () => inp.select());
      }
    });
    shareMenu.addEventListener('toggle', () => {
      if (shareMenu.open) {
        showShareFeedback('', 'ok');
        refreshShareStateFromCloud();
      }
    });
    $('pdfFormat')?.addEventListener('change', () => {
      updateShareCardHighlight();
      const activeLocalId = window.Proposals?.activeId?.();
      const cloudId = window.CloudBridge?.cloudIdFor?.(activeLocalId) || shareState.cloudId;
      if (cloudId) {
        const cached = readLsJson(FORMAT_PORTALS_LS_KEY)[cloudId] || {};
        const curFmt = $('pdfFormat').value === 'power' ? 'power' : 'full';
        if (cached[curFmt]?.url) syncShareUrlField(cached[curFmt].url, curFmt);
      }
    });
    $('proposalSelect')?.addEventListener('change', () => {
      shareState.cloudId = null;
      shareState.full = null;
      shareState.power = null;
      shareState.latestVersion = null;
      shareState.stale = false;
      renderSharePopoverUI();
      if (shareMenu.open) refreshShareStateFromCloud();
    });
    renderSharePopoverUI();

    document.addEventListener('qs:rendered', () => { update(); syncAllTriggers(); updateShareCardHighlight(); });
    window.AdditionalSystems.sync(window.Render.lastState||window.Render.readState());update();syncAllTriggers();
  }
  document.addEventListener('DOMContentLoaded', boot);
})();
