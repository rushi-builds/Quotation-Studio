/* ==========================================================================
   Quotation Studio - Chart Engine (dependency-free, canvas-based)
   --------------------------------------------------------------------------
   Charts are drawn on <canvas> because html2canvas rasterises canvas
   bitmaps with perfect fidelity during PDF export (unlike SVG/CSS tricks).

   Every chart is computed ONLY from the finance object passed in - the
   same object rendered as text elsewhere in the proposal, so charts can
   never disagree with the numbers.

   Charts:
     Charts.cumulative(canvas, f)  - cumulative savings vs net investment
     Charts.annual(canvas, f)      - annual savings bars over 25 years
     Charts.bridge(canvas, f)      - cost build-up (base → GST → subsidy → net)
     Charts.donut(canvas, f)       - BOM composition (only when BOM is entered)
   ========================================================================== */
'use strict';

(function (root) {

  const NAVY = '#1C2B3F';
  const NAVY_SOFT = '#5B6B80';
  const ORANGE = '#F2811D';
  const ORANGE_DARK = '#D96A0E';
  const LINE = '#E5E9EF';
  const GRID = '#EDF0F4';
  const TEXT = '#5B6472';
  const GREEN = '#2E8B57';

  const FONT = "'Inter', Arial, sans-serif";
  const FONT_DISPLAY = "'Poppins', 'Inter', Arial, sans-serif";

  function shortINR(n) {
    if (!isFinite(n)) return '-';
    const abs = Math.abs(n);
    if (abs >= 1e7) return '₹' + trim((n / 1e7)) + 'Cr';
    if (abs >= 1e5) return '₹' + trim((n / 1e5)) + 'L';
    if (abs >= 1000) return '₹' + trim((n / 1000)) + 'k';
    return '₹' + Math.round(n);
  }
  function trim(v) {
    v = Math.round(v * 100) / 100;
    return (v % 1 === 0) ? String(v) : v.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  }

  /* Cache the HTML width/height attributes before setup() scales the backing
     bitmap by DPR, and never pin inline style dimensions while hidden (client
     box is 0x0, e.g. portalMain[hidden]): otherwise a hidden-pass fallback
     sticks even after the sheet becomes visible. */
  function measure(canvas, fallbackW, fallbackH) {
    if (!canvas.dataset.qsAttrW) {
      canvas.dataset.qsAttrW = String(Number(canvas.getAttribute('width')) || fallbackW);
      canvas.dataset.qsAttrH = String(Number(canvas.getAttribute('height')) || fallbackH);
    }
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    const visible = cw > 0 && ch > 0;
    return {
      W: cw || Number(canvas.dataset.qsAttrW) || fallbackW,
      H: ch || Number(canvas.dataset.qsAttrH) || fallbackH,
      visible
    };
  }

  /* Prepare a canvas for crisp drawing; returns 2d ctx in CSS-pixel space. */
  function setup(canvas, cssW, cssH, visible) {
    const dpr = Math.min((root.devicePixelRatio || 1) * 1.75, 3);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    if (visible === false) {
      canvas.style.width = '';
      canvas.style.height = '';
    } else {
      canvas.style.width = cssW + 'px';
      canvas.style.height = cssH + 'px';
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.__W = cssW; ctx.__H = cssH;
    return ctx;
  }

  function emptyNote(ctx, msg) {
    ctx.fillStyle = '#F7F9FB';
    ctx.fillRect(0, 0, ctx.__W, ctx.__H);
    ctx.strokeStyle = LINE; ctx.strokeRect(0.5, 0.5, ctx.__W - 1, ctx.__H - 1);
    ctx.fillStyle = TEXT;
    ctx.font = '500 12px ' + FONT;
    ctx.textAlign = 'center';
    ctx.fillText(msg, ctx.__W / 2, ctx.__H / 2);
  }

  /* Round money steps for axis gridlines. Splitting a raw maximum into 3 or 4
     equal parts prints labels like ₹83.33k or ₹33.75L; picking a clean step
     (1 / 1.25 / 1.5 / 2 / 2.5 / 5 × 10^k) and counting how many fit keeps
     every label readable. The top line always stays above the data because
     the tick count is rounded up, and a 3% tolerance avoids doubling the step
     when the target sits just above a clean value. */
  function niceSteps(rawMax, prefTicks) {
    const target = rawMax / prefTicks;
    const mag = Math.pow(10, Math.floor(Math.log10(target)));
    let step = mag * 10;
    for (const m of [1, 1.25, 1.5, 2, 2.5, 5]) {
      if (mag * m >= target * 0.97) { step = mag * m; break; }
    }
    const ticks = Math.max(1, Math.ceil(rawMax / step - 1e-9));
    return { step, ticks, maxY: step * ticks };
  }

  /* ------------------------------------------------------------------ */
  /* 1. Cumulative savings vs net investment                             */
  /* ------------------------------------------------------------------ */
  function cumulative(canvas, f) {
    if (!canvas) return;
    const { W, H, visible } = measure(canvas, 718, 224);
    const ctx = setup(canvas, W, H, visible);
    const s = f.series;
    if (!s || f.netInvestment <= 0 || f.lifetimeSaving <= 0) {
      emptyNote(ctx, 'Enter capacity, generation and cost inputs to see the payback projection.');
      return;
    }
    const pad = { l: 58, r: 18, t: 26, b: 30 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const years = s.years.length;
    const grid = niceSteps(Math.max(s.cumSaving[years - 1], f.netInvestment) * 1.06, 4);
    const maxY = grid.maxY;
    const X = (i) => pad.l + (iw * i) / (years - 1);
    const Y = (v) => pad.t + ih - (ih * v) / maxY;

    /* grid + y labels */
    ctx.font = '500 10px ' + FONT;
    ctx.fillStyle = TEXT;
    ctx.textAlign = 'right';
    const ticks = grid.ticks;
    for (let i = 0; i <= ticks; i++) {
      const v = grid.step * i;
      const y = Y(v) + 3;
      ctx.strokeStyle = GRID; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(pad.l, Y(v)); ctx.lineTo(W - pad.r, Y(v)); ctx.stroke();
      ctx.fillText(shortINR(v), pad.l - 8, y);
    }
    /* x labels */
    ctx.textAlign = 'center';
    for (let yv = 0; yv <= years; yv += 5) {
      if (yv < years) {
        ctx.fillText('Yr ' + yv, X(yv), H - 10);
      } else {
        /* the axis ends at the last data point (years-1); the old loop placed
           this label one slot past the plot at X(years), off the canvas edge */
        ctx.textAlign = 'right';
        ctx.fillText('Yr ' + yv, X(years - 1) + 4, H - 10);
        ctx.textAlign = 'center';
      }
    }

    /* area under cumulative savings */
    const grad = ctx.createLinearGradient(0, pad.t, 0, pad.t + ih);
    grad.addColorStop(0, 'rgba(242,129,29,0.22)');
    grad.addColorStop(1, 'rgba(242,129,29,0.02)');
    ctx.beginPath();
    ctx.moveTo(X(0), Y(0));
    s.cumSaving.forEach((v, i) => ctx.lineTo(X(i), Y(v)));
    ctx.lineTo(X(years - 1), Y(0));
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    /* net investment reference line (label right-aligned, clear of the curve) */
    ctx.setLineDash([6, 5]);
    ctx.strokeStyle = NAVY_SOFT; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(pad.l, Y(f.netInvestment)); ctx.lineTo(W - pad.r, Y(f.netInvestment)); ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = '700 10px ' + FONT;
    ctx.fillStyle = NAVY;
    ctx.textAlign = 'right';
    ctx.fillText('Net investment ' + shortINR(f.netInvestment), W - pad.r - 4, Y(f.netInvestment) - 6);

    /* cumulative savings line */
    ctx.strokeStyle = ORANGE; ctx.lineWidth = 2.4;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    s.cumSaving.forEach((v, i) => { if (i === 0) ctx.moveTo(X(i), Y(v)); else ctx.lineTo(X(i), Y(v)); });
    ctx.stroke();

    /* payback marker */
    if (isFinite(f.payback) && f.payback <= years) {
      const px = X(f.payback), py = Y(f.netInvestment);
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = ORANGE_DARK; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px, pad.t + ih); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = ORANGE_DARK; ctx.lineWidth = 2.4; ctx.stroke();
      /* marker label - flip above the point when it sits near the x-axis */
      const label = 'Payback - Year ' + f.payback.toFixed(1);
      ctx.font = '700 10.5px ' + FONT_DISPLAY;
      const tw = ctx.measureText(label).width;
      const lx = Math.min(Math.max(px - tw / 2, pad.l), W - pad.r - tw);
      const below = py < pad.t + ih - 46; /* enough room below? */
      const by = below ? py + 10 : py - 27;
      ctx.fillStyle = ORANGE_DARK;
      roundRect(ctx, lx - 6, by, tw + 12, 17, 8);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'left';
      ctx.fillText(label, lx, by + 12.5);
    }

    /* legend */
    ctx.textAlign = 'left';
    ctx.font = '600 10px ' + FONT;
    const ly = 14;
    ctx.fillStyle = ORANGE; roundRect(ctx, W - pad.r - 150, ly - 7, 10, 10, 2); ctx.fill();
    ctx.fillStyle = TEXT; ctx.fillText('Cumulative savings', W - pad.r - 136, ly + 1.5);
    ctx.fillStyle = NAVY_SOFT; ctx.fillRect(W - pad.r - 262, ly - 3, 14, 0);
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = NAVY_SOFT; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(W - pad.r - 262, ly - 2); ctx.lineTo(W - pad.r - 248, ly - 2); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = TEXT; ctx.fillText('Investment', W - pad.r - 244, ly + 1.5);
  }

  /* ------------------------------------------------------------------ */
  /* 2. Annual savings bars                                              */
  /* ------------------------------------------------------------------ */
  function annual(canvas, f) {
    if (!canvas) return;
    const { W, H, visible } = measure(canvas, 718, 160);
    const ctx = setup(canvas, W, H, visible);
    const s = f.series;
    if (!s || f.annualSaving <= 0) {
      emptyNote(ctx, 'Enter capacity, generation and tariff inputs to see annual savings.');
      return;
    }
    const pad = { l: 56, r: 14, t: 24, b: 26 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const n = s.years.length;
    const grid = niceSteps(s.saving[n - 1] * 1.12, 3);
    const maxY = grid.maxY;
    const slot = iw / n;
    const bw = Math.min(slot * 0.62, 18);

    /* grid */
    ctx.font = '500 10px ' + FONT;
    ctx.textAlign = 'right';
    const ticks = grid.ticks;
    for (let i = 0; i <= ticks; i++) {
      const v = grid.step * i;
      const y = pad.t + ih - (ih * v) / maxY;
      ctx.strokeStyle = GRID; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(W - pad.r, y); ctx.stroke();
      ctx.fillStyle = TEXT;
      ctx.fillText(shortINR(v), pad.l - 8, y + 3);
    }

    /* bars */
    for (let i = 0; i < n; i++) {
      const x = pad.l + slot * i + (slot - bw) / 2;
      const h = (ih * s.saving[i]) / maxY;
      const y = pad.t + ih - h;
      const g = ctx.createLinearGradient(0, y, 0, pad.t + ih);
      g.addColorStop(0, ORANGE);
      g.addColorStop(1, '#F7A45C');
      ctx.fillStyle = (i === 0 || i === n - 1) ? ORANGE_DARK : g;
      roundRect(ctx, x, y, bw, Math.max(h, 1.5), Math.min(3, bw / 2));
      ctx.fill();
      if (i === 0 || i === n - 1) {
        ctx.fillStyle = NAVY;
        ctx.font = '700 10px ' + FONT;
        ctx.textAlign = 'center';
        ctx.fillText(shortINR(s.saving[i]), x + bw / 2, y - 5);
      }
    }
    /* x labels */
    ctx.fillStyle = TEXT;
    ctx.font = '500 10px ' + FONT;
    ctx.textAlign = 'center';
    for (let yv = 1; yv <= n; yv += 6) {
      ctx.fillText('Yr ' + yv, pad.l + slot * (yv - 1) + slot / 2, H - 8);
    }
    ctx.fillText('Yr ' + n, pad.l + slot * (n - 1) + slot / 2, H - 8);
  }

  /* ------------------------------------------------------------------ */
  /* 3. Cost build-up bridge                                             */
  /* ------------------------------------------------------------------ */
  function bridge(canvas, f) {
    if (!canvas) return;
    const { W, H, visible } = measure(canvas, 718, Number(canvas.dataset.h) || 300);
    const ctx = setup(canvas, W, H, visible);
    if (f.projectCost <= 0) {
      emptyNote(ctx, 'Enter the project cost inputs to see the cost build-up.');
      return;
    }
    const steps = [
      { label: 'Project Cost', v: f.projectCost, color: NAVY, sub: 'excl. GST' },
      { label: '+ GST', v: f.gstAmount, color: NAVY_SOFT, sub: f.gstPercent + '%', start: f.projectCost },
      { label: '− Subsidy', v: -f.subsidy, color: GREEN, sub: f.subsidy > 0 ? 'PM Surya Ghar' : '-', start: f.grossTotal },
      { label: 'Effective Cost', v: f.netInvestment, color: ORANGE, sub: 'after subsidy', total: true }
    ];
    const pad = { l: 16, r: 16, t: 34, b: 42 };
    const ih = H - pad.t - pad.b;
    // Include both negative investment and an override larger than gross.
    const grid = niceSteps(Math.max(1, f.grossTotal, f.projectCost, Math.abs(f.subsidy), f.netInvestment) * 1.08, 3);
    const maxY = grid.maxY;
    const minY = f.netInvestment < 0 ? -grid.step * Math.ceil(Math.abs(f.netInvestment) * 1.08 / grid.step - 1e-9) : 0;
    const yOf = (v) => pad.t + ih * (maxY - v) / (maxY - minY);
    // Reserve a separate measured gutter: the first bar must never paint over
    // currency suffixes (for example the k in ₹83.33k).
    ctx.font = '500 10.5px ' + FONT;
    /* gridlines every clean step from minY up to maxY */
    const lines = Math.round((maxY - minY) / grid.step);
    const tickLabels = Array.from({length: lines + 1}, (_, i) => shortINR(minY + grid.step * i));
    pad.l = Math.ceil(Math.max(...tickLabels.map(label=>ctx.measureText(label).width))) + 16;
    const iw = W - pad.l - pad.r;
    const slot = iw / steps.length;
    const bw = Math.min(slot * 0.55, 104);

    ctx.font = '500 10.5px ' + FONT;
    for (let i = 0; i <= lines; i++) {
      const v = minY + grid.step * i;
      const y = yOf(v);
      ctx.strokeStyle = GRID;
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(W - pad.r, y); ctx.stroke();
      ctx.fillStyle = TEXT; ctx.textAlign = 'right';
      ctx.fillText(tickLabels[i], pad.l - 10, y + 3);
    }

    const GUIDE = 'rgba(91,107,128,0.14)';
    steps.forEach((st, i) => {
      const x = pad.l + slot * i + (slot - bw) / 2;
      const base = yOf(0);
      const valueLabel = (text, y) => {
        ctx.textAlign = 'center';
        ctx.fillStyle = NAVY;
        ctx.font = '700 13px ' + FONT_DISPLAY;
        ctx.fillText(text, x + bw / 2, y);
      };

      if (st.total || i === 0) {
        /* full column: the amount itself, standing on the baseline */
        const y0 = yOf(st.v);
        const g = ctx.createLinearGradient(0, y0, 0, base);
        g.addColorStop(0, st.color);
        g.addColorStop(1, st.total ? ORANGE_DARK : shade(st.color));
        ctx.fillStyle = g;
        roundRect(ctx, x, y0, bw, base - y0, 4);
        ctx.fill();
        valueLabel(shortINR(st.v), y0 - 9);
      } else if (st.v >= 0) {
        /* addition: grey context up to the previous total, coloured cap on top */
        const yTop = yOf(st.start + st.v), yPrev = yOf(st.start);
        ctx.fillStyle = GUIDE;
        roundRect(ctx, x, yPrev, bw, base - yPrev, 4);
        ctx.fill();
        const g = ctx.createLinearGradient(0, yTop, 0, yPrev);
        g.addColorStop(0, st.color);
        g.addColorStop(1, shade(st.color));
        ctx.fillStyle = g;
        roundRect(ctx, x, yTop, bw, Math.max(yPrev - yTop, 2), 4);
        ctx.fill();
        valueLabel('+ ' + shortINR(st.v), yTop - 9);
      } else {
        /* subtraction: the coloured amount stands on the baseline,
           grey context above it completes the gross column */
        const amt = Math.abs(st.v);
        const yAmt = yOf(amt), yGross = yOf(st.start);
        ctx.fillStyle = GUIDE;
        roundRect(ctx, x, yGross, bw, Math.max(yAmt - yGross, 2), 4);
        ctx.fill();
        const g = ctx.createLinearGradient(0, yAmt, 0, base);
        g.addColorStop(0, st.color);
        g.addColorStop(1, shade(st.color));
        ctx.fillStyle = g;
        roundRect(ctx, x, yAmt, bw, base - yAmt, 4);
        ctx.fill();
        valueLabel('\u2212 ' + shortINR(amt), yAmt - 9);
      }

      /* step name + sub */
      ctx.textAlign = 'center';
      ctx.fillStyle = TEXT;
      ctx.font = '600 11.5px ' + FONT;
      ctx.fillText(st.label, x + bw / 2, pad.t + ih + 17);
      ctx.font = '500 9.8px ' + FONT;
      ctx.fillStyle = '#8A93A0';
      ctx.fillText(st.sub, x + bw / 2, pad.t + ih + 30);
    });
  }
  function shade(hex) {
    /* slightly lighter variant for gradient bottom */
    const n = parseInt(hex.slice(1), 16);
    const r = Math.min(255, (n >> 16) + 30), g = Math.min(255, ((n >> 8) & 255) + 30), b = Math.min(255, (n & 255) + 30);
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }

  /* ------------------------------------------------------------------ */
  /* 4. BOM composition donut                                            */
  /* ------------------------------------------------------------------ */
  const DONUT_COLORS = ['#F2811D', '#1C2B3F', '#F7A45C', '#D96A0E', '#5B6B80', '#8FA1B5', '#3E5470', '#C4CBD4'];
  function donut(canvas, items, total) {
    if (!canvas) return;
    const { W, H, visible } = measure(canvas, 230, 230);
    const ctx = setup(canvas, W, H, visible);
    items = (items || []).filter((it) => it.value > 0);
    if (!items.length || total <= 0) {
      emptyNote(ctx, 'Enter BOM amounts to see the cost composition.');
      return;
    }
    const cx = W / 2, cy = H / 2, r = Math.min(W, H) / 2 - 12, rIn = r * 0.62;
    let a = -Math.PI / 2;
    items.forEach((it, i) => {
      const frac = it.value / total;
      const a2 = a + frac * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx + rIn * Math.cos(a), cy + rIn * Math.sin(a));
      ctx.arc(cx, cy, r, a, a2);
      ctx.arc(cx, cy, rIn, a2, a, true);
      ctx.closePath();
      ctx.fillStyle = DONUT_COLORS[i % DONUT_COLORS.length];
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2;
      ctx.stroke();
      a = a2;
    });
    ctx.textAlign = 'center';
    // Compact itemised offers already show this total in the cost card.
    // Keep redundant centre labels from crossing the smaller donut ring.
    if (W < 150) return;
    ctx.fillStyle = NAVY;
    ctx.font = '800 15px ' + FONT_DISPLAY;
    ctx.fillText(shortINR(total), cx, cy - 1);
    ctx.fillStyle = TEXT;
    ctx.font = '600 9px ' + FONT;
    ctx.fillText('PROJECT COST', cx, cy + 13);
  }

  /* ------------------------------------------------------------------ */
  /* 5. Financing - monthly savings vs EMI over the loan tenure          */
  /* ------------------------------------------------------------------ */
  function emi(canvas, f) {
    if (!canvas) return;
    /* measure once: clientWidth/Height are 0 while the page is hidden, and
       setup() rewrites the width/height attributes on every draw - so cache
       the first reliable reading (falls back to the pristine attributes). */
    if (!canvas.__qsW) {
      canvas.__qsW = canvas.clientWidth || Number(canvas.getAttribute('width')) || 700;
      canvas.__qsH = canvas.clientHeight || Number(canvas.getAttribute('height')) || 190;
    }
    const W = canvas.__qsW, H = canvas.__qsH;
    const ctx = setup(canvas, W, H);
    const fin = f && f.financing;
    if (!fin || !fin.monthlySavings || fin.monthlySavings.length < 2) {
      emptyNote(ctx, 'Enter loan amount, interest rate and tenure to see the EMI comparison.');
      return;
    }
    const ms = fin.monthlySavings;
    const n = ms.length;
    const pad = { l: 56, r: 16, t: 26, b: 28 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const grid = niceSteps(Math.max(ms[n - 1], fin.emi) * 1.12, 3);
    const maxY = grid.maxY;
    const X = (m) => pad.l + (iw * m) / (n - 1);
    const Y = (v) => pad.t + ih - (ih * v) / maxY;

    /* grid */
    ctx.font = '500 10px ' + FONT;
    const ticks = grid.ticks;
    for (let i = 0; i <= ticks; i++) {
      const v = grid.step * i;
      ctx.strokeStyle = GRID; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(pad.l, Y(v)); ctx.lineTo(W - pad.r, Y(v)); ctx.stroke();
      ctx.fillStyle = TEXT; ctx.textAlign = 'right';
      ctx.fillText(shortINR(v), pad.l - 8, Y(v) + 3);
    }
    /* x labels: years */
    ctx.textAlign = 'center';
    for (let yr = 0; yr * 12 < n; yr++) {
      ctx.fillText(yr === 0 ? 'Start' : 'Yr ' + yr, X(Math.min(yr * 12, n - 1)), H - 8);
    }
    if (n % 12 === 0) { /* end-of-tenure label, kept inside the plot */
      ctx.textAlign = 'right';
      ctx.fillText('Yr ' + (n / 12), W - pad.r, H - 8);
      ctx.textAlign = 'center';
    }

    /* savings step line (changes each year) */
    ctx.strokeStyle = ORANGE; ctx.lineWidth = 2.2; ctx.lineJoin = 'round';
    ctx.beginPath();
    ms.forEach((v, m) => { if (m === 0) ctx.moveTo(X(0), Y(v)); else ctx.lineTo(X(m), Y(v)); });
    ctx.stroke();

    /* EMI line */
    ctx.setLineDash([6, 5]);
    ctx.strokeStyle = NAVY_SOFT; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(pad.l, Y(fin.emi)); ctx.lineTo(W - pad.r, Y(fin.emi)); ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = '700 10px ' + FONT;
    ctx.fillStyle = NAVY;
    ctx.textAlign = 'right';
    ctx.fillText('EMI ' + shortINR(fin.emi) + '/mo', W - pad.r - 4, Y(fin.emi) - 6);

    /* crossing marker */
    if (isFinite(fin.crossingMonth) && fin.crossingMonth > 1) {
      const cx = X(fin.crossingMonth - 1), cy = Y(ms[fin.crossingMonth - 1]);
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath(); ctx.arc(cx, cy, 5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = ORANGE_DARK; ctx.lineWidth = 2.4; ctx.stroke();
      const label = 'Month ' + fin.crossingMonth;
      ctx.font = '700 10px ' + FONT_DISPLAY;
      const tw = ctx.measureText(label).width;
      const lx = Math.min(Math.max(cx - tw / 2, pad.l), W - pad.r - tw);
      ctx.fillStyle = ORANGE_DARK;
      roundRect(ctx, lx - 5, cy - 26, tw + 10, 16, 8);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'left';
      ctx.fillText(label, lx, cy - 14.5);
    }

    /* legend */
    ctx.font = '600 10px ' + FONT;
    ctx.textAlign = 'left';
    let lx = pad.l + 2;
    ctx.strokeStyle = ORANGE; ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.moveTo(lx, 10); ctx.lineTo(lx + 14, 10); ctx.stroke();
    ctx.fillStyle = TEXT; ctx.fillText('Monthly savings', lx + 19, 13.5);
    lx += 118;
    ctx.setLineDash([4, 3]); ctx.strokeStyle = NAVY_SOFT; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(lx, 10); ctx.lineTo(lx + 14, 10); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = TEXT; ctx.fillText('EMI', lx + 19, 13.5);
  }

  /* ------------------------------------------------------------------ */
  function roundRect(ctx, x, y, w, h, r) {
    // Signed bars extend below zero; canvas arcTo requires a positive radius.
    if (h < 0) { y += h; h = -h; }
    if (w < 0) { x += w; w = -w; }
    r = Math.max(0, Math.min(r, h / 2, w / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  root.Charts = { cumulative, annual, bridge, donut, emi, shortINR };
})(typeof self !== 'undefined' ? self : this);
