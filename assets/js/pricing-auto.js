/* ==========================================================================
   Quotation Studio — the "auto rate" in the pricing block

   The quotation's rate field is the dealer's number: after a site visit he
   types exactly what he agreed. But a fresh proposal should not start on a
   number that has nothing to do with the capacity either - a 100 kW job and a
   3 kW job do not cost the same per Wp.

   So the pricing block offers the same model the gallery card prices with
   (assets/js/rate-model.js), as a starting point that is always visible:

     AUTO     the field follows `RateModel.ratePerWp(customerType, capacity)`.
              Change the capacity or the customer type and the rate follows.
     MANUAL   the moment the dealer types in the rate field, the field is his.
              Nothing overwrites it again.

   "Reset to auto" in the block puts it back on the model. Every rate the model
   can produce sits inside the band's floors, so an auto quote can never land on
   a rate the business does not sell at.

   The mode is stored with the proposal (hidden `rateMode` input, collected by
   StateStore exactly like every other field), so a saved quotation reopens with
   the rate the dealer actually sent - never re-priced by a later change to the
   model. Proposals saved before this existed have no `rateMode`; StateStore
   treats those as MANUAL, because their stored rate is the agreed price.
   ========================================================================== */
'use strict';

(function (root) {
  var doc = root.document;

  function $(id) { return doc.getElementById(id); }
  function money(n) { return '₹' + (Math.round(n * 100) / 100).toFixed(2) + '/Wp'; }

  var TYPE_LABEL = {
    residential: 'residential (subsidy)',
    rwa: 'housing society (subsidy)',
    commercial: 'commercial (no subsidy)',
    industrial: 'industrial (no subsidy)'
  };
  var TARIFF_TYPE_LABEL = {
    residential: 'residential',
    rwa: 'housing society',
    commercial: 'commercial',
    industrial: 'industrial'
  };

  var writing = false;         /* true while WE write costPerWp, so we don't call it manual */
  var writingTariff = false;   /* true while WE write tariff, so we don't call it manual */
  var writingFromTotal = false; /* true while #totalProjectPrice drives #costPerWp */

  function modeOf() {
    var el = $('rateMode');
    return el && el.value === 'manual' ? 'manual' : 'auto';
  }
  function setMode(mode) {
    var el = $('rateMode');
    if (el) el.value = mode;
  }

  function tariffModeOf() {
    var el = $('tariffMode');
    return el && el.value === 'manual' ? 'manual' : 'auto';
  }
  function setTariffMode(mode) {
    var el = $('tariffMode');
    if (el) el.value = mode;
  }

  function capacity() {
    var el = $('capacity');
    var n = el ? parseFloat(el.value) : NaN;
    return isFinite(n) && n > 0 ? n : null;
  }
  function customerType() {
    var el = $('customerType');
    return (el && el.value) || 'residential';
  }
  function autoRate() {
    if (!root.RateModel) return null;
    var cap = capacity();
    if (cap === null) return root.RateModel.anchor;
    return root.RateModel.ratePerWp(customerType(), cap);
  }
  function autoTariffInfo() {
    if (!root.RateModel || typeof root.RateModel.tariffFor !== 'function') return null;
    var cap = capacity();
    if (typeof root.RateModel.tariffInfo === 'function') {
      return root.RateModel.tariffInfo(customerType(), cap);
    }
    return {
      rate: root.RateModel.tariffFor(customerType(), cap),
      slab: TARIFF_TYPE_LABEL[customerType()] || customerType()
    };
  }
  function autoTariff() {
    var info = autoTariffInfo();
    return info ? info.rate : null;
  }
  function formatTariff(n) {
    return String(Math.round(n * 100) / 100);
  }
  function tariffMoney(n) {
    return '₹' + formatTariff(n) + '/unit';
  }
  function grossFactor() {
    var cap = capacity();
    if (cap === null) return 0;
    var gstEl = $('gstPercent');
    var gstRaw = gstEl ? parseFloat(gstEl.value) : NaN;
    var gst = Number.isFinite(gstRaw) ? gstRaw : 0;
    var mult = 1 + gst / 100;
    return mult > 0 ? cap * 1000 * mult : 0;
  }
  function syncTotal(force) {
    var totalEl = $('totalProjectPrice');
    var rateEl = $('costPerWp');
    if (!totalEl || !rateEl) return;
    var cap = capacity();
    var factor = grossFactor();
    var hintEl = $('hintTotalProjectPrice');
    if (!(factor > 0) || cap === null) {
      totalEl.disabled = true;
      totalEl.placeholder = 'Enter capacity first';
      if (force || !writingFromTotal) totalEl.value = '';
      if (hintEl) hintEl.textContent = 'Enter a system capacity above 0 kWp to enter or view total project price.';
      return;
    }
    totalEl.disabled = false;
    totalEl.placeholder = 'e.g. 484823';
    var rate = parseFloat(rateEl.value);
    if (!force && writingFromTotal) {
      if (hintEl && Number.isFinite(rate) && rate > 0) {
        var exGstLive = Math.round(rate * cap * 1000);
        hintEl.textContent = '≈ ' + money(rate) + ' · ₹' + exGstLive.toLocaleString('en-IN') + ' ex-GST — edit either field.';
      }
      return;
    }
    if (!Number.isFinite(rate) || rate <= 0) {
      totalEl.value = '';
      if (hintEl) hintEl.textContent = 'Synced with Cost per Wp, GST & capacity — edit either field.';
      return;
    }
    totalEl.value = String(Math.round(rate * factor));
    if (hintEl) {
      var exGst = Math.round(rate * cap * 1000);
      hintEl.textContent = '≈ ' + money(rate) + ' · ₹' + exGst.toLocaleString('en-IN') + ' ex-GST — edit either field.';
    }
  }

  function writeRate(value) {
    var field = $('costPerWp');
    if (!field) return;
    writing = true;
    field.value = (Math.round(value * 100) / 100).toFixed(2);
    /* The normal bubbling form event renders and autosaves the new price. */
    field.dispatchEvent(new root.Event('input', { bubbles: true }));
    writing = false;
  }
  function writeTariff(value) {
    var field = $('tariff');
    if (!field) return;
    var next = formatTariff(value);
    if (field.value === next) return;
    writingTariff = true;
    field.value = next;
    field.dispatchEvent(new root.Event('input', { bubbles: true }));
    writingTariff = false;
  }

  function render() {
    var rate = autoRate();
    var mode = modeOf();
    var cap = capacity();

    var price = $('rateAutoPrice');
    if (price) {
      price.textContent = rate === null ? 'Rate model unavailable'
        : 'Auto ' + money(rate) + ' · ' + (cap === null ? 'enter a capacity' : cap + ' kWp') +
          ' · ' + (TYPE_LABEL[customerType()] || customerType());
    }

    var box = $('rateAutoBox');
    if (box) box.dataset.mode = mode;

    /* The button is the way back to the band, so it is pointless only while the
       field already holds the band's number. */
    var field = $('costPerWp');
    var onBand = rate !== null && field && Math.abs(parseFloat(field.value) - rate) < 0.005;
    var button = $('rateAutoReset');
    if (button) {
      button.hidden = onBand;
      button.disabled = rate === null;
      button.textContent = mode === 'manual' ? 'Reset to auto' : 'Use auto';
    }

    /* #hintCostPerWp belongs to the control panel (project cost, GST); this
       block owns its own line so the two never overwrite each other. */
    /* The floor is not negotiable. A typed rate is never overwritten - the
       dealer may know something the model does not - but it cannot pass
       unnoticed either. */
    var floor = root.RateModel ? root.RateModel.absoluteFloor : null;
    var typed = field ? parseFloat(field.value) : NaN;
    var belowFloor = floor !== null && Number.isFinite(typed) && typed < floor - 0.005;
    if (box) box.dataset.warn = belowFloor ? 'below-floor' : '';

    var hint = $('rateAutoHint');
    if (hint) {
      if (rate === null) hint.textContent = 'The rate band could not be loaded.';
      else if (belowFloor) hint.textContent = 'Below the ' + money(floor) + ' floor - the band never sells lower.';
      else if (mode === 'manual') hint.textContent = 'Your rate. "Reset to auto" returns to ' + money(rate) + '.';
      else if (onBand) hint.textContent = 'Following the capacity band. Type your own rate here to take over.';
      /* A fresh proposal keeps the template's declared rate until a capacity is
         chosen - opening the page must not reprice an untouched number. */
      else hint.textContent = 'The band rate applies as soon as you pick a capacity or customer type.';
    }

    syncTotal(false);
  }

  function renderTariff() {
    var info = autoTariffInfo();
    var tariff = info ? info.rate : null;
    var mode = tariffModeOf();
    var cap = capacity();
    var type = customerType();

    var price = $('tariffAutoPrice');
    if (price) {
      price.textContent = tariff === null ? 'Tariff schedule unavailable'
        : 'Auto ' + tariffMoney(tariff) +
          (cap === null ? '' : ' · ' + cap + ' kWp') +
          ' · ' + (info && info.slab ? info.slab : (TARIFF_TYPE_LABEL[type] || type));
    }

    var box = $('tariffAutoBox');
    if (box) box.dataset.mode = mode;

    var field = $('tariff');
    var onDefault = tariff !== null && field && Math.abs(parseFloat(field.value) - tariff) < 0.005;
    var button = $('tariffAutoReset');
    if (button) {
      button.hidden = onDefault;
      button.disabled = tariff === null;
      button.textContent = mode === 'manual' ? 'Reset to auto' : 'Use auto';
    }

    var hint = $('tariffAutoHint');
    if (hint) {
      if (tariff === null) hint.textContent = 'The MSEDCL slab schedule could not be loaded.';
      else if (mode === 'manual') hint.textContent = 'Your tariff. "Reset to auto" returns to ' + tariffMoney(tariff) + '.';
      else if (onDefault) hint.textContent = 'Following the MSEDCL Pune/Maharashtra slab. Type your own tariff here to take over.';
      else hint.textContent = 'The MSEDCL slab rate applies as soon as you pick a capacity or customer type.';
    }
  }

  /** Follow the band (only when the field is on auto), then repaint. */
  function sync() {
    var rate = autoRate();
    if (modeOf() === 'auto' && rate !== null && $('costPerWp')) writeRate(rate);
    render();
  }

  function syncTariff() {
    var tariff = autoTariff();
    if (tariffModeOf() === 'auto' && tariff !== null && $('tariff')) writeTariff(tariff);
    renderTariff();
  }

  /* Update both auto fields atomically before firing bubbling input events so
     downstream render/briefing listeners never observe a half-updated state. */
  function syncCapacityOrType() {
    var rateField = $('costPerWp');
    var tariffField = $('tariff');
    var rateChanged = false;
    var tariffChanged = false;

    if (rateField && modeOf() === 'auto') {
      var rate = autoRate();
      if (rate !== null) {
        var nextRate = (Math.round(rate * 100) / 100).toFixed(2);
        if (rateField.value !== nextRate) {
          rateField.value = nextRate;
          rateChanged = true;
        } else {
          rateField.value = nextRate;
          rateChanged = true;
        }
      }
    }
    if (tariffField && tariffModeOf() === 'auto') {
      var tariff = autoTariff();
      if (tariff !== null) {
        var nextTariff = formatTariff(tariff);
        if (tariffField.value !== nextTariff) {
          tariffField.value = nextTariff;
          tariffChanged = true;
        }
      }
    }

    if (rateField) render();
    if (tariffField) renderTariff();
    syncTotal(true);

    if (rateChanged) {
      writing = true;
      rateField.dispatchEvent(new root.Event('input', { bubbles: true }));
      writing = false;
    }
    if (tariffChanged) {
      writingTariff = true;
      tariffField.dispatchEvent(new root.Event('input', { bubbles: true }));
      writingTariff = false;
    }
  }

  /** Called by StateStore.applyForm after a proposal loads or the form resets.
      Repaints only: loading or resetting a proposal must never rewrite its
      price. The band writes to the field on an explicit capacity/type edit or
      when the dealer clicks the button - nothing else. */
  function refresh() { render(); renderTariff(); syncTotal(true); }

  function mount() {
    var field = $('costPerWp');
    var tariffField = $('tariff');
    if (!field && !tariffField) return;

    ['capacity', 'customerType'].forEach(function (id) {
      var el = $(id);
      if (!el) return;
      el.addEventListener('input', syncCapacityOrType);
      el.addEventListener('change', syncCapacityOrType);
    });

    if (field) {
      /* Typing a rate takes the field out of auto for this proposal. */
      field.addEventListener('input', function () {
        if (writing) return;
        setMode('manual');
        render();
      });

      var gstEl = $('gstPercent');
      if (gstEl) {
        gstEl.addEventListener('input', function () { syncTotal(true); });
        gstEl.addEventListener('change', function () { syncTotal(true); });
      }

      var totalEl = $('totalProjectPrice');
      if (totalEl) {
        totalEl.addEventListener('input', function (e) {
          if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
          var raw = String(totalEl.value || '').trim();
          if (!raw) return;
          var gross = parseFloat(raw);
          var factor = grossFactor();
          if (!Number.isFinite(gross) || gross <= 0 || !(factor > 0)) return;
          var exactRate = Number((gross / factor).toFixed(7));
          if (!Number.isFinite(exactRate) || exactRate <= 0) return;
          setMode('manual');
          writingFromTotal = true;
          writing = true;
          field.value = String(exactRate);
          render();
          field.dispatchEvent(new root.Event('input', { bubbles: true }));
          writing = false;
          writingFromTotal = false;
        });
        totalEl.addEventListener('change', function (e) {
          if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        });
        totalEl.addEventListener('blur', function () {
          syncTotal(true);
        });
      }

      var button = $('rateAutoReset');
      if (button) button.addEventListener('click', function () { setMode('auto'); sync(); syncTotal(true); });
    }

    if (tariffField) {
      /* Typing a tariff takes the field out of auto for this proposal. */
      tariffField.addEventListener('input', function () {
        if (writingTariff) return;
        setTariffMode('manual');
        renderTariff();
      });

      var tariffBtn = $('tariffAutoReset');
      if (tariffBtn) tariffBtn.addEventListener('click', function () { setTariffMode('auto'); syncTariff(); });
    }

    /* Render only. A brand-new proposal keeps the declared template rate until
       the capacity or customer type is actually chosen - opening the page must
       not reprice a number the dealer has not touched yet - and a reopened
       proposal arrives as manual (see StateStore.applyForm). */
    render();
    renderTariff();
  }

  root.PricingAuto = { mount: mount, refresh: refresh, autoRate: autoRate, mode: modeOf, autoTariff: autoTariff, tariffMode: tariffModeOf };

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', mount);
  else mount();
}(typeof self !== 'undefined' ? self : this));
