/* PDF export: snapshot the selected document before any asynchronous capture.
   All formats use the saved quotation, never the customer scenario slider. */
'use strict';
(function(root) {
  const $=id=>document.getElementById(id);
  let busy=false;
  /* jsPDF (411 KB) is only needed at PDF assembly time. Load it on first
     export instead of blocking every page load. Hosts that ship the tag
     (portal/share) keep working: the loader no-ops when root.jspdf exists. */
  let jsPdfPromise=null;
  function ensureJsPdf() {
    if(root.jspdf) return Promise.resolve();
    if(jsPdfPromise) return jsPdfPromise;
    jsPdfPromise=new Promise((resolve,reject)=>{
      const s=document.createElement('script');
      s.src='assets/vendor/jspdf.umd.min.js';
      s.onload=()=>resolve();
      s.onerror=()=>{ jsPdfPromise=null; reject(new Error('PDF library could not be loaded. Check connection and retry.')); };
      document.head.appendChild(s);
    });
    return jsPdfPromise;
  }
  const powerPageCount=()=>root.Experience?.POWER_PAGE_COUNT||9;
  const pageLabel=n=>n+' '+(n===1?'Page':'Pages');
  const formats={bess:{title:'BESS Report',ids:['pageBessOverview','pageBessAssessment']},system:{title:'Additional System Report',ids:['pageSystemOverview','pageSystemDetail']},'system-power':{title:'System Power Proposal',ids:['pageSystemOverview']}};
  function formatsFor(s) {
    const water=root.Rainwater.enabled(s),name=root.AdditionalSystems.name(s)+(water?' + Rainwater harvesting':'');
    return {...formats,system:{...formats.system,title:name+' Report',ids:[...formats.system.ids,...(water?['pageRainwater']:[])]},'system-power':{...formats['system-power'],title:name+' Power Proposal'}};
  }
  function updateLabel() {
    const s=root.Render.lastState||{},select=$('pdfFormat'),reports=formatsFor(s);
    // Remove unavailable entries, rather than merely disabling them: native
    // select popups (especially on mobile) can still display disabled options.
    const available=[['full','Detailed Proposal - all applicable pages'],['power','Power Proposal - '+powerPageCount()+'-page report']];
    for(const [value,report] of Object.entries(reports)) {
      if(value==='bess'?root.Bess.enabled(s):root.AdditionalSystems.enabled(s))
        available.push([value,report.title+' · '+report.ids.length+(report.ids.length===1?' page':' pages')]);
    }
    if(select) {
      const selected=select.value;
      for(const option of [...select.options])if(!available.some(([value])=>value===option.value))option.remove();
      available.forEach(([value,text],index)=>{
        const option=[...select.options].find(o=>o.value===value)||document.createElement('option');
        option.value=value;option.textContent=text;option.disabled=false;
        if(select.options[index]!==option)select.insertBefore(option,select.options[index]||null);
      });
      select.value=available.some(([value])=>value===selected)?selected:'full';
    }
    document.querySelectorAll('[data-export-format^="system"]').forEach(button=>{
      const report=reports[button.dataset.exportFormat];
      if(report)button.textContent=report.title+' · '+report.ids.length+(report.ids.length===1?' page':' pages');
    });
    const format=select?.value||'full',count=root.Render.lastVisible?.length||15,label=$('downloadLabel');
    if(label)label.textContent=format==='power'?'Download Power Proposal ('+pageLabel(powerPageCount())+')':reports[format]?'Download '+reports[format].title+' ('+pageLabel(reports[format].ids.length)+')':'Generate & Download PDF ('+count+' Pages)';
  }
  function restoreTechSpecLead(page) {
    if(page.id!=='pageTechSpec'&&page.dataset.sourcePage!=='pageTechSpec')return;
    page.classList.remove('is-lead-trim');
    page.querySelector('.v_tsSub')?.style.removeProperty('display');
    page.querySelector('.v_tsPara')?.style.removeProperty('display');
  }
  function snapshotFull(selected,standaloneTitle) {
    const host=document.createElement('div'); host.className='pdf-snapshot'; host.setAttribute('aria-hidden','true');
    const pages=selected|| (root.Render.lastVisible?.length ? root.Render.lastVisible : root.Render.PAGES);
    pages.forEach((p,index)=>{
      const source=$(p.id), copy=source.cloneNode(true);
      restoreTechSpecLead(copy);
      copy.style.transform='none';
      // Keep the builder light; load high-resolution artwork only in the
      // detached PDF snapshot. Uploaded photos have no print override.
      copy.querySelectorAll('img[data-print-src]').forEach(img=>{
        img.src=img.getAttribute('data-print-src');
        img.removeAttribute('srcset');
        img.removeAttribute('sizes');
      });
      if(standaloneTitle){copy.querySelector('.pf-right').textContent='Page '+(index+1)+' of '+pages.length;copy.querySelector('.pg-head-meta').textContent=standaloneTitle+' · '+(root.Render.lastState.propRef||'');}
      // Live chrome updates use document-wide data bindings; detach those from
      // the snapshot so later form edits cannot rewrite captured metadata.
      copy.querySelectorAll('[data-head-ref],[data-foot-company],[data-foot-tagline]').forEach(el=>{
        ['data-head-ref','data-foot-company','data-foot-tagline'].forEach(key=>el.removeAttribute(key));
      });
      // The closing page's "Open request form" is a live button on screen; a
      // static PDF can only link, so the snapshot carries an identical anchor
      // and the link pass below makes it clickable.
      copy.querySelectorAll('[data-engineering-open]').forEach(btn=>{
        const a=document.createElement('a');
        a.className=btn.className.replace(/\bscreen-only\b/g,'').trim();
        a.innerHTML=btn.innerHTML;
        const url=root.Render.requestFormUrl();
        if(url)a.href=url;else a.removeAttribute('href');
        btn.replaceWith(a);
      });
      // cloneNode does not preserve chart / QR canvas pixels.
      const canvases=source.querySelectorAll('canvas');
      copy.querySelectorAll('canvas').forEach((canvas,i)=>canvas.getContext('2d').drawImage(canvases[i],0,0));
      host.appendChild(copy);
    });
    document.body.appendChild(host); return host;
  }
  /* ---------- capture pre-pass: paint shapes at the size they are read ----------
     html2canvas draws an inline <svg> from its own serialisation, without the
     page's stylesheet, so an icon sized by CSS is painted at the SVG's
     *intrinsic* size and then cropped by the box that holds it. That is what
     printed the small icons as specks, the closing page's arrows outside their
     pill, and page 6's system diagram cut in half with the last stages missing.
     Painting every SVG into an <img> at the box the reader actually sees
     removes that whole class of defect; the source stays vector, so the capture
     rasterises it at full print resolution instead of upscaling a small bitmap.
     Canvases (charts, QR codes) get the same treatment: an <img> carries its own
     pixel size, so a chart can never print wider than the column it sits in. */
  /* html2canvas clones the entire document on every call, so the fifteen live
     pages, the builder form and the dialogs were cloned fifteen times to paint
     one page at a time. They are dropped from that clone: the captured page
     lives in .pdf-snapshot, so nothing it needs is ever removed. */
  function trimClone(doc) {
    let keep=null;
    try { keep=doc.querySelector('.pdf-snapshot'); } catch(e) {}
    const spare=el=>!keep||!keep.contains(el);
    try {
      doc.querySelectorAll('.page-wrap,[data-builder-only],dialog,.qs-toast,.qs-dialog').forEach(el=>{
        if(spare(el)) el.remove();
      });
    } catch(e) { /* a clone we cannot trim still captures correctly */ }
  }
  const PDF_SCALE=3, PDF_QUALITY=.92;
  const shapeCache=new Map();
  const round=n=>Math.max(1,Math.round(n||0));
  function shapeUrl(svg, box) {
    const key=box.width+'x'+box.height+(svg.outerHTML||'');
    const cached=shapeCache.get(key);
    if(cached) return cached;
    const copy=svg.cloneNode(true);
    copy.setAttribute('width',String(box.width));
    copy.setAttribute('height',String(box.height));
    if(!copy.getAttribute('viewBox')) copy.setAttribute('viewBox','0 0 '+box.width+' '+box.height);
    let markup=new XMLSerializer().serializeToString(copy);
    /* Exactly one namespace declaration: a second xmlns is a malformed XML
       document, and the image would silently fail to load. */
    if(!/<svg[^>]*\sxmlns=/.test(markup)) markup=markup.replace('<svg','<svg xmlns="http://www.w3.org/2000/svg"');
    const url='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(markup);
    shapeCache.set(key,url);
    return url;
  }
  /* A drawing may not be laid out wider than the column that holds it. */
  function columnWidth(el, fallback) {
    const parent=el.parentElement;
    if(!parent) return fallback;
    let inner=parent.getBoundingClientRect().width;
    try {
      const style=root.getComputedStyle(parent);
      inner-=parseFloat(style.paddingLeft)||0;
      inner-=parseFloat(style.paddingRight)||0;
    } catch(e) { /* no layout information: trust the element's own box */ }
    return inner>0?Math.min(fallback,inner):fallback;
  }
  function swapIn(el, url, box) {
    const img=document.createElement('img');
    img.src=url;
    if(el.getAttribute('class')) img.className=el.getAttribute('class');
    if(el.getAttribute('style')) img.setAttribute('style',el.getAttribute('style'));
    const fit=columnWidth(el,box.width);
    const width=Math.min(box.width,fit), height=Math.round(box.height*width/box.width);
    img.style.width=width+'px'; img.style.height=height+'px'; img.style.maxWidth='100%';
    el.replaceWith(img);
    return img;
  }
  function decoded(img) {
    return new Promise(resolve=>{
      const done=()=>{img.onload=null;img.onerror=null;resolve();};
      if(typeof img.decode==='function') { img.decode().then(done,done); return; }
      img.onload=done; img.onerror=done;
      /* a source that never settles must not hold the download open */
      setTimeout(done,4000);
    });
  }
  /* html2canvas stretches a photo to fill its box and ignores object-fit, so a
     cover-cropped thumbnail prints squashed. Repaint exactly the crop the
     reader sees, at the box's own size. */
  function refitImage(img, box) {
    let fit='fill';
    try { fit=(root.getComputedStyle(img).objectFit||'fill'); } catch(e) {}
    if(fit!=='cover'&&fit!=='contain') return false;
    const nw=img.naturalWidth||img.width, nh=img.naturalHeight||img.height;
    if(!nw||!nh||box.width<1||box.height<1) return false;
    const target=box.width/box.height, source=nw/nh;
    if(Math.abs(target-source)<0.01) return false;
    const canvas=document.createElement('canvas');
    canvas.width=box.width; canvas.height=box.height;
    const ctx=canvas.getContext('2d');
    if(!ctx) return false;
    if(fit==='cover') {
      let sw=nw,sh=nh,sx=0,sy=0;
      if(source>target) { sw=nh*target; sx=(nw-sw)/2; }
      else { sh=nw/target; sy=(nh-sh)/2; }
      ctx.drawImage(img,sx,sy,sw,sh,0,0,box.width,box.height);
    } else {
      const scale=Math.min(box.width/nw,box.height/nh), w=nw*scale, h=nh*scale;
      ctx.drawImage(img,(box.width-w)/2,(box.height-h)/2,w,h);
    }
    /* Small thumbnails stay lossless; a full-bleed photo is re-encoded so the
       page image does not balloon. */
    img.src=box.width*box.height<=250000?canvas.toDataURL('image/png'):canvas.toDataURL('image/jpeg',.95);
    img.style.width=box.width+'px'; img.style.height=box.height+'px';
    return true;
  }
  async function paintShapes(page) {
    const swaps=[],loading=[];
    /* Photographs first: the images this pass creates must not be re-processed. */
    page.querySelectorAll('img').forEach(img=>{
      const box=img.getBoundingClientRect();
      if(box.width<1||box.height<1) return;
      try { if(refitImage(img,{width:round(box.width),height:round(box.height)})) loading.push(decoded(img)); }
      catch(e) { /* a photo that cannot be repainted prints as it is today */ }
    });
    page.querySelectorAll('svg').forEach(svg=>{
      const box=svg.getBoundingClientRect(),size={width:round(box.width),height:round(box.height)};
      if(box.width<1||box.height<1) return;
      try {
        const img=swapIn(svg,shapeUrl(svg,size),size);
        swaps.push({img,original:svg});
      } catch(e) { /* an unreadable drawing stays as it is */ }
    });
    page.querySelectorAll('canvas').forEach(canvas=>{
      const box=canvas.getBoundingClientRect(),size={width:round(box.width),height:round(box.height)};
      if(box.width<1||box.height<1||typeof canvas.toDataURL!=='function') return;
      try {
        const img=swapIn(canvas,canvas.toDataURL('image/png'),size);
        swaps.push({img,original:canvas});
      } catch(e) { /* a canvas that refuses to export stays as it is */ }
    });
    await Promise.all([...loading,...swaps.map(({img})=>decoded(img))]);
    /* Never print a hole where artwork used to be. */
    swaps.forEach(({img,original})=>{ if(!img.isConnected) return; if(!img.naturalWidth) img.replaceWith(original); });
  }
  /* ---- native capture: let the browser draw its own document ------------
     html2canvas re-implements CSS in JavaScript, so a page that looks one way
     in the preview can print another way: an icon painted at its intrinsic
     size, a photo stretched, a gradient that bands. The browser already draws
     this document perfectly - it is what the reader is looking at. So it is
     asked to draw it: the page is serialised with its stylesheets, fonts and
     pictures inlined and handed to an <img> as an SVG <foreignObject>. That
     image is rasterised at print resolution by the same layout engine, so the
     file matches the preview by construction instead of by imitation.
     Every asset is fetched once per export, never once per page. */
  const vendorCapture=root.html2canvas;
  const assetCache=new Map();
  const sheetCache=new Map();
  const absoluteUrl=url=>{ try{ return new URL(url,document.baseURI).href; }catch(e){ return url; } };
  const readAsDataUrl=blob=>new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result));
    reader.onerror=()=>reject(reader.error||new Error('unreadable asset'));
    reader.readAsDataURL(blob);
  });
  function toBase64(text) {
    const bytes=new TextEncoder().encode(text);
    let binary='';
    for(let i=0;i<bytes.length;i+=8192) binary+=String.fromCharCode.apply(null,bytes.subarray(i,i+8192));
    return btoa(binary);
  }
  async function inlineAsset(uri) {
    if(!uri) return null;
    if(/^data:/i.test(uri)) return uri;
    const url=absoluteUrl(uri);
    if(assetCache.has(url)) return assetCache.get(url);
    let value=null;
    try {
      const response=await fetch(url,{credentials:'same-origin'});
      if(!response.ok) throw new Error('asset '+response.status);
      value=await readAsDataUrl(await response.blob());
    } catch(e) { value=null; }
    cacheSet(url,value);
    return value;
  }
  function cacheSet(key,value) { assetCache.set(key,value); }
  /* Fonts and background artwork live inside the stylesheets, so the sheets
     themselves are inlined: an SVG image may not fetch anything. Cache each
     stylesheet by URL (and each inline stylesheet by its own rules) so
     dynamic Power Proposal source-page aliases are never dropped or leaked
     across exports in different formats. */
  async function inlinedCss() {
    const parts=[];
    for(const sheet of [...document.styleSheets]) {
      const base=sheet.href||document.baseURI;
      if(sheet.href&&sheetCache.has(sheet.href)) { parts.push(sheetCache.get(sheet.href)); continue; }
      let raw='', key='';
      try {
        if(sheet.href) {
          key=sheet.href;
          raw=await (await fetch(sheet.href,{credentials:'same-origin'})).text();
        } else {
          raw=[...sheet.cssRules].map(rule=>rule.cssText).join('\n');
          key='inline:'+raw;
        }
      } catch(e) { continue; }
      if(sheetCache.has(key)) { parts.push(sheetCache.get(key)); continue; }
      let text=raw;
      const refs=[...new Set([...text.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)].map(m=>m[2]))];
      for(const ref of refs) {
        if(/^data:/i.test(ref)) continue;
        const data=await inlineAsset(new URL(ref,base).href);
        if(data) text=text.split(ref).join(data);
      }
      sheetCache.set(key,text);
      parts.push(text);
    }
    return parts.join('\n');
  }
  /* XML serialisation cannot carry named HTML entities. */
  const NAMED={nbsp:'&#160;',copy:'&#169;',reg:'&#174;',middot:'&#183;',bull:'&#8226;',ndash:'&#8211;',mdash:'&#8212;',lsquo:'&#8216;',rsquo:'&#8217;',ldquo:'&#8220;',rdquo:'&#8221;',hellip:'&#8230;',times:'&#215;',deg:'&#176;',rarr:'&#8594;',larr:'&#8592;',uarr:'&#8593;',darr:'&#8595;',euro:'&#8364;',pound:'&#163;',yen:'&#165;',laquo:'&#171;',raquo:'&#187;'};
  const xmlSafe=markup=>markup.replace(/&([a-z][a-z0-9]*);/gi,(all,name)=>NAMED[name.toLowerCase()]||all);
  function svgDocument(page, css, width, height) {
    const holder=document.implementation.createHTMLDocument('');
    const sheet=holder.createElement('style');
    sheet.textContent=css;
    const frame=holder.createElement('div');
    frame.setAttribute('xmlns','http://www.w3.org/1999/xhtml');
    /* The page is drawn inside an SVG image, where there is no <body>: every rule that
       hangs the typeface off `body` (font-family, size, colour, smoothing) stops
       applying, and any text that inherits instead of naming its own font falls back
       to the browser's default serif. Headings name Poppins, so they survived; the
       paragraphs, card text and spec values did not, and the PDF came out in Times.
       The frame therefore carries the body's computed typography, which is exactly what
       the page inherits in the preview. */
    const body=getComputedStyle(document.body);
    frame.setAttribute('style',['font-family','font-size','font-weight','font-style','line-height','letter-spacing','color',
      'font-feature-settings','font-variant-numeric','text-rendering','-webkit-font-smoothing']
      .map(prop=>prop+':'+body.getPropertyValue(prop)).filter(rule=>!/:\s*$/.test(rule)).join(';'));
    frame.appendChild(sheet);
    frame.appendChild(holder.importNode(page,true));
    holder.body.appendChild(frame);
    return '<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'" viewBox="0 0 '+width+' '+height+'">'
      +'<foreignObject x="0" y="0" width="'+width+'" height="'+height+'">'
      +xmlSafe(new XMLSerializer().serializeToString(frame))
      +'</foreignObject></svg>';
  }
  const URL_IN_STYLE=/url\(\s*(['"]?)([^'")]+)\1\s*\)/g;
  async function inlineStyleAttribute(el) {
    let style=el.getAttribute('style')||'';
    if(style.indexOf('url(')<0) return;
    for(const match of [...style.matchAll(URL_IN_STYLE)]) {
      const data=await inlineAsset(match[2]);
      if(data) style=style.split(match[2]).join(data);
    }
    el.setAttribute('style',style);
  }
  /* A canvas carries pixels, not markup: it travels as a picture. Everything
     else - including every <svg> - travels as itself and is drawn as vector. */
  async function prepareForNative(page, copy) {
    const live=[...page.querySelectorAll('canvas')];
    [...copy.querySelectorAll('canvas')].forEach((canvas,index)=>{
      const source=live[index];
      let url='';
      try { url=source&&typeof source.toDataURL==='function'?source.toDataURL('image/png'):''; } catch(e) { url=''; }
      if(!url) { canvas.remove(); return; }
      const box=source.getBoundingClientRect();
      const img=document.createElement('img');
      img.setAttribute('src',url);
      img.setAttribute('style','display:block;width:'+Math.round(box.width)+'px;height:'+Math.round(box.height)+'px');
      if(canvas.getAttribute('class')) img.setAttribute('class',canvas.getAttribute('class'));
      canvas.replaceWith(img);
    });
    for(const img of [...copy.querySelectorAll('img')]) {
      const data=await inlineAsset(img.getAttribute('src')||'');
      if(data) img.setAttribute('src',data); else img.removeAttribute('src');
    }
    for(const el of [...copy.querySelectorAll('[style*="url("]')]) await inlineStyleAttribute(el);
  }
  async function nativeCapture(page, scale) {
    const box=page.getBoundingClientRect();
    const width=Math.round(box.width)||794, height=Math.round(box.height)||1123;
    const css=await inlinedCss();
    const copy=page.cloneNode(true);
    await prepareForNative(page,copy);
    const svg=svgDocument(copy,css,width,height);
    const image=new Image();
    image.src='data:image/svg+xml;base64,'+toBase64(svg);
    await decoded(image);
    if(!image.naturalWidth||!image.naturalHeight) throw new Error('the browser refused to draw this page');
    const canvas=document.createElement('canvas');
    canvas.width=Math.round(width*scale); canvas.height=Math.round(height*scale);
    const ctx=canvas.getContext('2d');
    if(!ctx) throw new Error('no canvas context');
    ctx.fillStyle='#ffffff'; ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    return canvas;
  }
  const html2canvasOptions=scale=>({scale,useCORS:true,backgroundColor:'#ffffff',logging:false,
    onclone:doc=>{doc.body.classList.add('qs-pdf-capture');trimClone(doc);}});
  /* A host page that supplies its own capture (an embed, the QA harness) keeps
     it. Otherwise the browser draws the page, and only if that fails does the
     old capture take over. */
  async function capturePage(page, scale) {
    if(root.html2canvas===vendorCapture) {
      try { return {canvas:await nativeCapture(page,scale),renderer:'native'}; }
      catch(e) { try { root.console?.warn?.('[PDF] native render fell back:',e&&e.message||e); } catch(ignore) {} }
      await paintShapes(page);
    }
    return {canvas:await root.html2canvas(page,html2canvasOptions(scale)),renderer:'html2canvas'};
  }
  async function exportPdf(statusCb, options={}) {
    if(busy) throw new Error('A PDF export is already in progress.');
    busy=true; let snapshot;
    const set=m=>{if(statusCb) statusCb(m);};
    try {
      const format=options.format||'full';
      if(!['full','power',...Object.keys(formats)].includes(format))throw new Error('Unknown PDF format.');
      await ensureJsPdf();
      if(document.fonts?.ready) await document.fonts.ready;
      if(root.Experience) {
        let pending;
        do { pending=root.Experience.whenReady(); await pending; } while(pending!==root.Experience.whenReady());
      }
      const s=JSON.parse(JSON.stringify(root.Render.lastState || root.Render.readState()));
      const reports=formatsFor(s);
      if(format==='bess'&&!root.Bess.enabled(s))throw new Error('Enable BESS to download its report.');
      if(format.startsWith('system')&&!root.AdditionalSystems.enabled(s))throw new Error('Enable an additional system to download its report.');
      snapshot=format==='power'?root.Experience.buildPowerPages(s):reports[format]?snapshotFull(root.Render.PAGES.filter(p=>reports[format].ids.includes(p.id)),reports[format].title):snapshotFull();
      const pages=format==='power'
        ? [...snapshot.children].filter(page=>page.classList.contains('power-page'))
        : [...snapshot.children];
      pages.forEach(restoreTechSpecLead);
      if(format==='power'&&pages.length!==powerPageCount())throw new Error('Power Proposal page count is inconsistent. Refresh the app and try again.');
      await Promise.all([...snapshot.querySelectorAll('img')].map(img=>new Promise((resolve,reject)=>{
        // `complete` is also true for failed/empty images. Do not silently issue
        // a professional PDF with missing artwork or a broken uploaded photo.
        let timer;
        const finish=()=>{
          clearTimeout(timer);
          img.onload=null; img.onerror=null;
          if(img.naturalWidth>0 && img.naturalHeight>0) resolve();
          else reject(new Error('An image could not be loaded. Check the image source and try again.'));
        };
        if(img.complete) {finish();return;}
        img.onload=finish; img.onerror=finish;
        timer=setTimeout(()=>{
          img.onload=null; img.onerror=null;
          reject(new Error('An image did not load. Check the image source and try again.'));
        },20000);
      })));
      root.SupplementDesign.fit(snapshot);
      if(format==='power') pages.forEach(page=>{
        const footer=page.querySelector(':scope > footer');
        const valueFooter=page.dataset.sourcePage==='pageScope'?page.querySelector('.proposal-value-footer'):null;
        if(!footer&&page.dataset.sourcePage!=='pageCover')throw new Error('A selected proposal page is missing its running footer. Refresh and try again.');
        /* Cover and closing are full-page compositions, not pg-body sheets. All
           other selected pages use the real Detailed Proposal body. Measure only
           painted descendants: the .pg-body container itself fills the A4 region. */
        const body=page.querySelector('.pg-body')||page;
        const sheetTop=page.getBoundingClientRect().top;
        let contentBottom=sheetTop;
        for(const node of body.querySelectorAll('*')){
          if(node.matches('style,script')||node.closest('footer'))continue;
          const box=node.getBoundingClientRect();
          if(node.getClientRects().length&&box.height&&box.bottom>contentBottom)contentBottom=box.bottom;
        }
        const overFooter=footer&&contentBottom>footer.getBoundingClientRect().top-3;
        const overValueFooter=valueFooter&&contentBottom>valueFooter.getBoundingClientRect().top-3;
        if(overFooter||overValueFooter||contentBottom>sheetTop+page.clientHeight+0.5||page.scrollWidth>page.clientWidth+1)
          throw new Error('A selected page in the '+powerPageCount()+'-page proposal does not fit its A4 sheet. Use the Detailed Proposal or shorten the text before downloading.');
      });
      // Supplements accept user-authored text. Never silently clip a long scope or model name.
      pages.filter(p=>p.classList.contains('bess-page')||p.classList.contains('system-page')).forEach(page=>{
        const foot=page.querySelector('.pg-foot'),body=page.querySelector('.pg-body');
        if(page.scrollHeight>1124||[...body.children].some(el=>el.getBoundingClientRect().bottom>foot.getBoundingClientRect().top-3))throw new Error('Supplement content exceeds the page. Shorten the name, equipment, scope or notes before downloading.');
      });
      const {jsPDF}=root.jspdf, pdf=new jsPDF({unit:'pt',format:'a4',compress:true});
      const pageW=pdf.internal.pageSize.getWidth(),pageH=pdf.internal.pageSize.getHeight();
      /* One quality, the best one: print resolution at high page quality. The
         download is kept quick by the capture work itself (the clone trim and
         the painted shapes), not by giving the customer a thinner page. */
      const scale=options.scale||PDF_SCALE;
      const quality=options.quality||PDF_QUALITY;
      const clock=()=>root.performance?.now?.()??Date.now(), started=clock();
      let bytes=0;
      let encodeTotal=0;
      const perPage=[];
      for(let i=0;i<pages.length;i++) {
        set('Rendering page '+(i+1)+' of '+pages.length+'…');
        const el=pages[i];
        const t0=clock();
        const captured=await capturePage(el,scale);
        const canvas=captured.canvas;
        const t1=clock();
        if(i>0) pdf.addPage();
        const jpeg=canvas.toDataURL('image/jpeg',quality);
        bytes+=Math.round(jpeg.length*0.75);
        pdf.addImage(jpeg,'JPEG',0,0,pageW,pageH,undefined,'FAST');
        const t2=clock();
        encodeTotal+=t2-t1;
        perPage.push({id:el.id||('page'+(i+1)),renderer:captured.renderer,render:Math.round(t1-t0),encode:Math.round(t2-t1)});
        // QR destinations and supplied engineering references are also clickable.
        const bounds=el.getBoundingClientRect();
        el.querySelectorAll('a[href]').forEach(a=>{
          const url=root.Render.safeHttpUrl(a.href),r=a.getBoundingClientRect();
          if(url && r.width && r.height && r.top>=bounds.top && r.bottom<=bounds.bottom)
            pdf.link((r.left-bounds.left)/bounds.width*pageW,(r.top-bounds.top)/bounds.height*pageH,r.width/bounds.width*pageW,r.height/bounds.height*pageH,{url});
        });
      }
      /* One line the builder (and QA) can read instead of guessing how long a
         download takes or how heavy the file is. */
      const stats={pages:pages.length,ms:Math.round(clock()-started),bytes,scale,quality,
        renderer:perPage[0]?.renderer||'html2canvas',encode:Math.round(encodeTotal),perPage};
      if(root.Exporter) root.Exporter.stats=stats;
      try { root.console?.info?.('[PDF] '+stats.pages+' pages · '+(stats.ms/1000).toFixed(1)+'s render · '+(stats.bytes/1048576).toFixed(1)+' MB · '+stats.renderer); } catch(e) {}
      const cust=(s.custName||'Customer').replace(/[^a-z0-9]+/gi,'_'),ref=(s.propRef||'').replace(/[^a-z0-9]+/gi,'-');
      pdf.setProperties({title:(reports[format]?.title||(format==='power'?'Power Proposal':'Solar Proposal'))+' - '+s.custName+' ('+s.capacity+' kWp)',subject:'Rooftop solar EPC proposal '+ref+' v'+s.propVersion,author:s.companyName,creator:s.companyName+' - Quotation Studio'});
      pdf.save((reports[format]?reports[format].title.replace(/[^a-z0-9_-]+/gi,'_')+'_':format==='power'?'Power_Proposal_':'Proposal_')+cust+'_'+s.capacity+'kWp_'+ref+'.pdf');
      set('Downloaded ✓ ('+pages.length+' pages)');
    } finally {snapshot?.remove();busy=false;}
  }
  /* ---------- export pre-flight ----------
     The builder's own validation is the single source of truth for what is
     wrong, so the panel and the download can never disagree. Blocking issues
     would print a wrong document, so no PDF is produced until they are fixed;
     advisories are suspicions, so the download is offered anyway. With nothing
     to report the check stays silent apart from a short notice that fades on
     its own. Built here rather than in the markup: the customer view shares the
     page's markup, and nothing about this belongs in a customer's copy. */
  let chrome = null, noticeTimer = 0;
  function ensureChrome() {
    if (chrome) return chrome;
    const dialog = document.createElement('dialog');
    dialog.id = 'exportCheckDialog'; dialog.className = 'qs-dialog';
    dialog.setAttribute('data-builder-only', ''); dialog.setAttribute('aria-labelledby', 'exportCheckTitle');
    dialog.innerHTML = '<h2 class="qs-dialog-title" id="exportCheckTitle"></h2><p class="qs-dialog-note"></p>'
      + '<ul class="qs-dialog-list"></ul><div class="qs-dialog-actions"></div>';
    const toast = document.createElement('div');
    toast.id = 'exportToast'; toast.className = 'qs-toast';
    toast.setAttribute('role', 'status'); toast.setAttribute('aria-live', 'polite');
    toast.setAttribute('data-builder-only', '');
    document.body.append(dialog, toast);
    chrome = {
      dialog, toast,
      title: dialog.querySelector('.qs-dialog-title'),
      note: dialog.querySelector('.qs-dialog-note'),
      list: dialog.querySelector('.qs-dialog-list'),
      actions: dialog.querySelector('.qs-dialog-actions')
    };
    return chrome;
  }
  function notice(text, kind) {
    const c = ensureChrome();
    c.toast.textContent = text;
    c.toast.setAttribute('data-kind', kind || 'ok');
    c.toast.classList.add('is-visible');
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => c.toast.classList.remove('is-visible'), 3400);
  }
  function ask(found) {
    const c = ensureChrome();
    const blocking = found.blocking || [], advisory = found.advisory || [], stop = blocking.length > 0;
    if (c.dialog.open) return Promise.resolve('cancel');
    c.title.textContent = stop ? 'This quotation is not ready to send' : 'Check these before you download';
    c.note.textContent = stop
      ? 'These inputs would print a wrong offer. Fix them and the PDF is generated - the button will work again straight away.'
      : 'These look unusual but may be deliberate. The PDF can still be produced exactly as it stands.';
    c.list.replaceChildren();
    let settle = () => {};
    const row = (item, kind) => {
      const li = document.createElement('li');
      li.className = 'qs-dialog-item is-' + kind;
      const text = document.createElement('span');
      text.textContent = item.message;
      const fix = document.createElement('button');
      fix.type = 'button'; fix.textContent = 'Fix this →';
      fix.addEventListener('click', () => { settle('cancel'); root.__qsPreflight?.reveal?.(item.id); });
      li.append(text, fix);
      c.list.append(li);
    };
    blocking.forEach(item => row(item, 'blocking'));
    advisory.forEach(item => row(item, 'advisory'));
    c.actions.replaceChildren();
    const action = (label, value, primary) => {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'qs-btn' + (primary ? ' is-primary' : '');
      button.textContent = label;
      button.addEventListener('click', () => settle(value));
      c.actions.append(button);
    };
    if (stop) action('Fix the first issue', 'jump', true);
    else action('Download anyway', 'proceed', true);
    action('Close', 'cancel');
    return new Promise((resolve) => {
      let done = false;
      const onClose = () => settle('cancel');
      settle = (value) => {
        if (done) return;
        done = true;
        c.dialog.removeEventListener('close', onClose);
        if (c.dialog.open) c.dialog.close();
        if (value === 'jump') root.__qsPreflight?.reveal?.((blocking[0] || advisory[0] || {}).id);
        resolve(value === 'proceed' ? 'proceed' : 'cancel');
      };
      c.dialog.addEventListener('close', onClose, { once: true });
      /* A real modal where the browser can show one. Environments without
         dialog support (and any browser that refuses to open it) fall back to
         the plain confirm, so the check is never silently skipped. */
      let opened = false;
      try {
        if (typeof c.dialog.showModal === 'function') { c.dialog.showModal(); opened = c.dialog.open; }
      } catch (e) { opened = false; }
      if (!opened) settle(root.confirm(c.title.textContent + '\n\n' +
        blocking.concat(advisory).map(item => '· ' + item.message).join('\n')) ? 'proceed' : 'cancel');
    });
  }
  async function preflight() {
    const api = root.__qsPreflight;
    if (!api || typeof api.run !== 'function') return 'proceed';
    /* Re-measure every page right before asking. The overflow list is written by
       the last fit pass, which can be older than the sheet on screen - a page
       that has since been shortened kept its stale entry, and the dialog named a
       problem that no longer existed. */
    try { root.Render?.fitPages?.(); } catch (e) { /* measurement is best-effort */ }
    let found;
    try { found = api.run() || {}; } catch (e) { return 'proceed'; }
    if (!(found.blocking || []).length && !(found.advisory || []).length) {
      notice('All checks passed - your download has started.', 'ok');
      return 'proceed';
    }
    return ask(found);
  }
  function wire() {
    const btn=$('downloadBtn'),status=$('statusMsg');
    /* A fresh message cancels the previous export's fade-out, so an old timer
       can never wipe a newer status line. */
    let statusTimer=0;
    if(btn) btn.addEventListener('click',async()=>{
      /* Nothing is generated until the sheet passes its own checks. */
      if (await preflight() !== 'proceed') return;
      btn.disabled=true;btn.classList.add('busy');
      try{clearTimeout(statusTimer);
        /* The PDF carries this proposal's own customer request link;
           make sure it exists before rendering. No-op when
           not signed in or when the cloud is unavailable. */
        await window.CloudBridge?.ensureShareLink?.();
        await exportPdf(m=>{status.textContent=m;},{format:$('pdfFormat')?.value});}
      catch(err){console.error(err);clearTimeout(statusTimer);status.textContent=err.message || 'PDF generation failed. Please try again.';
        notice(err.message || 'PDF generation failed. Please try again.','error');}
      finally {btn.disabled=false;btn.classList.remove('busy');clearTimeout(statusTimer);statusTimer=setTimeout(()=>{status.textContent='';},8000);}
    });
    document.querySelectorAll('[data-export-format]').forEach(button=>button.addEventListener('click',async()=>{
      const old=button.textContent;button.disabled=true;
      try{
        await window.CloudBridge?.ensureShareLink?.();
        await exportPdf(m=>{if(status)status.textContent=m;},{format:button.dataset.exportFormat});}
      catch(e){if(status)status.textContent=e.message;}
      finally{button.disabled=false;button.textContent=old;root.Bess.syncControls(root.Render.lastState);root.AdditionalSystems.sync(root.Render.lastState);updateLabel();}
    }));
    $('pdfFormat')?.addEventListener('change',updateLabel);updateLabel();
  }
  root.Exporter={exportPdf,wire,updateLabel,paintShapes,trimClone,nativeCapture,capturePage};
})(typeof self!=='undefined'?self:this);
