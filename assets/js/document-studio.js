/* Proposal-local document presentation layer. Original calculation, render and
 * export FILES remain unchanged. Render's public registry is extended only for
 * user-added / continuation pages. No HTML supplied by a user is executed. */
'use strict';
(function(root){
 const $=id=>document.getElementById(id), KEY='documentStudio';
 const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const fmtCap=v=>{const n=Number(v);return Number.isFinite(n)&&n>0?n.toLocaleString('en-IN',{maximumFractionDigits:3}):'-';};
 function ensureLeakproofPage(){
  if(typeof document==='undefined'||$('pageSystemLeakproof'))return;
  const overviewWrap=$('pageSystemOverview')?.closest?.('.page-wrap');
  if(!overviewWrap||typeof overviewWrap.after!=='function')return;
  const wrap=document.createElement('div');
  wrap.className='page-wrap';
  wrap.dataset.page='pageSystemLeakproof';
  wrap.style.display='none';
  wrap.innerHTML='<div class="page-label"></div>'
   +'<section class="page system-page leakproof-showcase-page" id="pageSystemLeakproof">'
   +'<header class="pg-head"><div class="pg-logo"><img decoding="async" src="assets/images/ktm-logo-light.png" alt="Company logo"></div><div class="pg-head-meta" data-head-ref></div></header>'
   +'<div class="pg-body" id="systemLeakproofBody"></div>'
   +'<footer class="pg-foot"><div class="pf-left" data-foot-company></div><div class="pf-mid" data-foot-tagline></div><div class="pf-right" id="v_pgnum_pageSystemLeakproof"></div></footer>'
   +'</section>';
  overviewWrap.after(wrap);
 }
 /* Fitting the leak-proof page to its sheet.

    The page keeps room above its footer for the four marks proposal-values.js lays there: a 42 px
    row and the 24 px of air that row asks for. One tighter step may be taken to make that room; the
    photographs are not squeezed further for the sake of four marks. If the room cannot be made, the
    page takes the loosest step that fits without the row, which proposal-values.js then leaves out
    by its own rule.

    The steps are this page's own classes, lp-fit-1 and lp-fit-2, not sp-density-1/2: the PDF export
    strips sp-density-* from every copied supplement page and refits it by a rule that knows nothing
    about the marks (SupplementDesign.fit), which left a copy looser than the page on screen, its
    text under the marks. The export leaves lp-fit-* alone, and every copy is fitted again by this
    rule (the SupplementDesign.fit wrapper below, exportDocument, and the Power Proposal builder),
    so a PDF does not depend on whether the page on screen was laid out when it was last rendered. */
 const LP_MARKS_ROOM=66;
 function lpMarksWanted(){
  const defs=root.ProposalValueFooters?.definitions;
  if(!defs)return Boolean(document.querySelector('script[src*="proposal-values.js"]')); // not run yet, but on its way
  const def=defs.pageSystemLeakproof;if(!def)return false;
  const typed=(typeof CONTENT==='object'&&CONTENT?.pageSystemLeakproof?.footerValues)||[];
  return def.items.some(([,label],i)=>String(typed[i]?.label??label).trim());
 }
 function fitLeakproofPage(pageEl){
  if(!pageEl)return;
  const FIT=['lp-fit-1','lp-fit-2'];
  pageEl.classList.remove(...FIT,'sp-density-1','sp-density-2'); // the shared density steps are not this page's
  const body=pageEl.querySelector('.pg-body'),foot=pageEl.querySelector('footer');
  if(!body||!foot||!body.children.length||!foot.getClientRects().length)return; // nothing to fit, or not laid out
  const overflows=room=>{
   const scale=pageEl.getBoundingClientRect().width/pageEl.offsetWidth||1,limit=foot.getBoundingClientRect().top-(6+room)*scale;
   return [...body.children].some(n=>n.getClientRects().length&&n.getBoundingClientRect().bottom>limit)||pageEl.scrollHeight>pageEl.clientHeight+2;
  };
  /* The live page is fitted before proposal-values.js decides on the marks. A copy made for a PDF
     (it keeps the page's id, or is a Power Proposal sheet) carries the row as it was cloned, and
     nothing lays that row out again. */
  const live=pageEl.id==='pageSystemLeakproof'&&!pageEl.closest('.pdf-snapshot'),row=pageEl.querySelector(':scope > .proposal-value-footer');
  const marks=live?lpMarksWanted():Boolean(row&&!row.hidden);
  const steps=[[],FIT.slice(0,1),FIT];
  const tries=[...(marks?steps.slice(0,2).map(step=>[step,LP_MARKS_ROOM]):[]),...steps.map(step=>[step,0])];
  let room=0;
  for(const [step,need] of tries){
   pageEl.classList.remove(...FIT);
   if(step.length)pageEl.classList.add(...step);
   room=need;
   if(!overflows(need))break;
  }
  if(!live&&row&&!row.hidden&&!room)row.hidden=true;
 }
 /* The exporter (export.js, frozen) calls SupplementDesign.fit on every snapshot it is about to
    capture. That rule knows only sp-density-*, so the leak-proof copies are fitted here, after it.
    Without this a copy would keep whatever classes the page on screen had, which are stale when the
    last render ran while the page was not laid out. The document itself is fitted on each render. */
 if(typeof root.SupplementDesign?.fit==='function'&&!root.SupplementDesign.fit.fitsLeakproof){
  const supplementFit=root.SupplementDesign.fit;
  root.SupplementDesign.fit=function(container){
   const result=supplementFit.apply(this,arguments);
   if(container&&container!==document&&typeof container.querySelectorAll==='function')container.querySelectorAll('.leakproof-showcase-page').forEach(fitLeakproofPage);
   return result;
  };
  root.SupplementDesign.fit.fitsLeakproof=true;
 }
 /* Leak-proof page, lower half (2026-12-13). The owner found the two specification boxes there
    repeating the rest of the proposal and the top of the same page. Each block now has one job:
    three facts, the comparison with an ordinary elevated structure, and one scope block. The solar
    specification is not repeated, and a price is printed only when there is one to print.
    docs/leakproof-page.md gives the reasons and the source of every figure.

    Block order and tags matter to saved proposals: Document Studio remembers a hidden block by its
    path (tag and position under #systemLeakproofBody). The comparison stays the first <section>, as
    before; the facts are an <aside> and the scope the second <section>, paths the old page never had. */
 const LP_RAIN_MM=100; // one heavy monsoon day: the India Meteorological Department calls 64.5 to 115.5 mm in 24 hours "heavy rain"
 /* Rain on the roof in one such day = plan area x depth (1 mm of rain on 1 m2 is 1 litre). The area is
    the covered area when the preparer typed one, else the modules' own area laid at the proposal's
    tilt. The litres are worked from the area as printed, so the small line multiplies out exactly. */
 function lpRain(s,calc){
  const typed=Number(String(s.systemAreaM2??'').trim());
  const tilt=Number(s.tiltDeg),flat=Number.isFinite(tilt)&&tilt>=0&&tilt<=60?Math.cos(tilt*Math.PI/180):1;
  const modules=Number(calc.arrayArea)>0?Number(calc.arrayArea)*flat:0;
  const area=typed>0?Math.round(typed*100)/100:modules>=100?Math.round(modules):Math.round(modules*10)/10;
  if(!(area>0)||!Number.isFinite(area))return null;
  const litres=Math.round(area*LP_RAIN_MM),tonnes=litres/1000,num=(v,d)=>v.toLocaleString('en-IN',{maximumFractionDigits:d});
  const tonnesText=num(tonnes,tonnes<10?1:0);
  return {
   litres:litres>=100000?num(litres/100000,2)+' lakh litres':num(litres,0)+' litres',
   tonnes:tonnesText+(tonnesText==='1'?' tonne':' tonnes'),
   basis:num(area,2)+' m² '+(typed>0?'covered area':'of solar roof')+' × '+LP_RAIN_MM+' mm of rain'
  };
 }
 const LP_MARKS={
  rain:'<path d="M12 3.2c3.6 4.4 6.2 7.5 6.2 10.8a6.2 6.2 0 0 1-12.4 0c0-3.3 2.6-6.4 6.2-10.8Z"/><path d="M9.3 14.2a2.8 2.8 0 0 0 2.7 2.7"/>',
  cool:'<path d="M10 13.6V5.2a2 2 0 0 1 4 0v8.4a4 4 0 1 1-4 0Z"/><path d="M12 9.5v7"/><path d="M17.5 6h3M17.5 9.5h2"/>',
  twin:'<path d="m3 9.5 9-5 9 5-9 5-9-5Z"/><path d="m3 14.5 9 5 9-5"/>'
 };
 const lpMark=name=>'<span class="lp-fact-mark" aria-hidden="true"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="#f3c382" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'+LP_MARKS[name]+'</svg></span>';
 const LP_TICK='<i aria-hidden="true"><svg viewBox="0 0 10 10" width="6.5" height="6.5" fill="none" stroke="#1b7a5c" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m1.8 5.3 2.2 2.2 4.2-4.8"/></svg></i>';
 const LP_CROSS='<i aria-hidden="true"><svg viewBox="0 0 10 10" width="6.5" height="6.5" fill="none" stroke="#b5542e" stroke-width="1.9" stroke-linecap="round"><path d="m2.2 2.2 5.6 5.6M7.8 2.2 2.2 7.8"/></svg></i>';
 function renderLeakproofShowcase(s,f){
  ensureLeakproofPage();
  const host=$('systemLeakproofBody'),A=root.AdditionalSystems;
  if(!host||!A||!A.enabled(s)||s.systemTemplate!=='weatherproof')return;
  const calc=f||root.Finance?.compute?.(s)||root.SolarModel?.calculate?.(s)||{};
  const waterOn=Boolean(root.Rainwater?.enabled?.(s));
  const capText=fmtCap(calc.capacity??s.capacity)+' kWp';
  const areaTxt=String(s.systemAreaM2||'').trim(),heightTxt=String(s.systemHeightM||'').trim();
  const projectRight=[capText+' solar proposal',areaTxt?(areaTxt+' m²'):'',heightTxt?(heightTxt+' m'):'',String(s.propRef||'').trim()].filter(Boolean).join(' · ');
  const warrantyTxt=String(s.systemWarranty||'').trim(),additionsTxt=String(s.systemAdditions||'').trim();
  const rain=lpRain(s,calc);
  /* The price is said once, and only when it is known. "Price to be confirmed" stays on the
     Investment page, where the preparer reads it as a reminder to fill it in. */
  const priceTag=A.inBase(s)?''
   :A.price(s)!=null?'<span class="lp-price lp-price-sep"><span data-pv2-authored="1">Quoted separately</span> <b>'+escapeHtml(A.priceText(s))+'</b> <span data-pv2-authored="1">incl. tax</span></span>':'';
  /* What the preparer typed about this site; nothing is printed for an empty box. The drainage
     line counts once it differs from the sentence the template fills in. */
  const drainTyped=String(s.systemDrainage||'').trim(),drainDefault=String(A.siteDefaults?.weatherproof?.systemDrainage||'').trim();
  const site=[
   areaTxt?['Covered area',areaTxt+' m²']:null,
   heightTxt?['Clear height',heightTxt+' m']:null,
   waterOn?['Drainage',root.Rainwater.route(s)+' (see Rainwater page)']:drainTyped&&drainTyped!==drainDefault?['Drainage',drainTyped]:null,
   warrantyTxt?['Warranty',warrantyTxt]:null
  ].filter(Boolean);
  const cmpRow=(param,std,lp)=>
   '<div class="lp-compare-row"><strong data-pv2-authored="1">'+escapeHtml(param)+'</strong><span data-pv2-authored="1">'+escapeHtml(std)+'</span><b data-pv2-authored="1">'+escapeHtml(lp)+'</b></div>';
  const items=(lines,mark)=>'<ul>'+lines.map(line=>'<li>'+mark+'<span data-pv2-authored="1">'+escapeHtml(line)+'</span></li>').join('')+'</ul>';
  host.innerHTML=
   '<div class="sp-project"><b>'+escapeHtml(s.custName||'Your project')+'</b><span>'+escapeHtml(projectRight)+'</span></div>'
   +'<div class="sp-eyebrow" data-pv2-authored="1">LEAK PROOF SOLAR ROOF · SEALED DRAINAGE, SCOPE &amp; USABLE TERRACE ARCHITECTURE</div>'
   +'<h2 class="sp-title" data-pv2-authored="1">Engineered to keep every drop outside.</h2>'
   +'<p class="sp-sub" data-pv2-authored="1">Multi-stage inter-module sealing, concealed purlin guttering and guided downpipe discharge — turning open terrace area into usable all-weather space.</p>'
   +'<div class="lp-showcase-hero">'
    +'<div class="lp-showcase-copy">'
     +'<small data-pv2-authored="1">ALL-WEATHER USABLE TERRACE</small>'
     +'<h3 data-pv2-authored="1">Solar power above. Dry living space below.</h3>'
     +'<p data-pv2-authored="1">Engineered for heavy monsoon downpours — intercepting runoff across panel joints and perimeter eaves before drips reach seating, dining or utility zones beneath.</p>'
    +'</div>'
    +'<div class="lp-showcase-media">'
     +'<img decoding="async" src="assets/images/rainwater_leakproof.png" alt="Monsoon-protected outdoor terrace space beneath a Leak Proof Solar Roof with perimeter gutter and downpipe">'
    +'</div>'
   +'</div>'
   +'<div class="sp-section-label" data-pv2-authored="1">THREE-STAGE WATERTIGHT DRAINAGE &amp; UNDERSIDE FINISH <span data-pv2-authored="1">Illustrative engineering details · final dimensions site-specific</span></div>'
   +'<div class="lp-card-grid">'
    +'<article class="lp-card">'
     +'<div class="lp-card-media"><img decoding="async" src="assets/images/Gutter_Leakproof.png" alt="Concealed aluminium inter-panel drainage gutter channel mounted on structural purlin"></div>'
     +'<div class="lp-card-body"><small data-pv2-authored="1">01 · INTER-PANEL CHANNEL</small><b data-pv2-authored="1">Concealed Purlin Gutter</b><p data-pv2-authored="1">Extruded aluminium channel beneath module joints intercepts water ingress before a single drop enters below.</p></div>'
    +'</article>'
    +'<article class="lp-card">'
     +'<div class="lp-card-media"><img decoding="async" src="assets/images/sidewater_leakproof.png" alt="Perimeter aluminium collector header box and sealed downpipe elbow under solar module frame"></div>'
     +'<div class="lp-card-body"><small data-pv2-authored="1">02 · PERIMETER HEADER</small><b data-pv2-authored="1">Box Gutter &amp; Downpipe Outlet</b><p data-pv2-authored="1">Sloped eaves collector box channels roof runoff cleanly into sealed downpipe elbows or RWH lines.</p></div>'
    +'</article>'
    +'<article class="lp-card">'
     +'<div class="lp-card-media"><img decoding="async" src="assets/images/leakproof-terrace-4k.webp" alt="Finished architectural Leak Proof Solar Roof terrace canopy with integrated eaves gutter and post downpipe"></div>'
     +'<div class="lp-card-body"><small data-pv2-authored="1">03 · ARCHITECTURAL FINISH</small><b data-pv2-authored="1">Clean Underside Terrace Space</b><p data-pv2-authored="1">Neat structural framing, routed cabling and dry usable headroom for rooftop seating, dining or utility use.</p></div>'
    +'</article>'
   +'</div>'
   +'<aside class="lp-facts">'
    +'<div class="lp-fact">'+lpMark('rain')+'<div class="lp-fact-copy">'
     +(rain
      ?'<b>'+escapeHtml(rain.litres)+'</b><p><span data-pv2-authored="1">of rain on a '+LP_RAIN_MM+' mm monsoon day — about </span><em>'+escapeHtml(rain.tonnes)+'</em><span data-pv2-authored="1"> the gutters carry away.</span></p><small>'+escapeHtml(rain.basis)+'</small>'
      :'<b data-pv2-authored="1">1,000 litres</b><p data-pv2-authored="1">of rain on every 10 m² of roof on a '+LP_RAIN_MM+' mm monsoon day — a tonne of water.</p><small data-pv2-authored="1">10 m² of roof × '+LP_RAIN_MM+' mm of rain</small>')
    +'</div></div>'
    +'<div class="lp-fact">'+lpMark('cool')+'<div class="lp-fact-copy">'
     /* Dominguez, Kleissl and Luvall, "Effects of solar photovoltaic panels on roof heat transfer",
        Solar Energy 85 (2011) 2244-2255, doi:10.1016/j.solener.2011.06.010. Thermal imaging of one
        building on a clear April day showed daytime ceiling temperatures under the panels up to
        2.5 K lower than under the exposed roof. "Daytime" belongs in the line: at night the study
        found the reverse. Its 38 % (a simulated fall in the roof's yearly cooling load) is left out:
        a model result for that building, easily read as a promise about this one. */
     +'<b data-pv2-authored="1">Up to 2.5 °C</b><p data-pv2-authored="1">cooler daytime ceiling under solar panels than under a bare roof.</p><small data-pv2-authored="1">UC San Diego study · Solar Energy journal, 2011</small>'
    +'</div></div>'
    +'<div class="lp-fact">'+lpMark('twin')+'<div class="lp-fact-copy">'
     +'<b data-pv2-authored="1">2-in-1</b><p data-pv2-authored="1">One structure, two jobs: solar power above and a sheltered space below.</p><small>'+escapeHtml(capText)+'<span data-pv2-authored="1"> of solar on the same roof</span></small>'
    +'</div></div>'
   +'</aside>'
   +'<section class="lp-compare-band">'
    +'<div class="lp-compare-head"><span data-pv2-authored="1">WHY IT STANDS APART</span><span data-pv2-authored="1">STANDARD ELEVATED SOLAR</span><span data-pv2-authored="1">KTM LEAK-PROOF SOLAR ROOF</span></div>'
    +cmpRow('In monsoon rain','Rain drips through the 15–20 mm panel gaps','Dry floor below the roof')
    +cmpRow('Space below','Wet and unusable while it rains','Usable in every season')
    +cmpRow('Underside','Visible clamps and loose conduits','Clean finish, cabling routed out of sight')
    +cmpRow('Rainwater','Splashes over the parapet and slab','Collected and piped away, ready to harvest')
   +'</section>'
   +'<section class="lp-scope">'
    +'<div class="lp-scope-head"><strong data-pv2-authored="1">SCOPE OF THE LEAK-PROOF ROOF</strong>'+priceTag+'</div>'
    +'<div class="lp-scope-cols">'
     +'<div class="lp-scope-in"><small data-pv2-authored="1">INCLUDED</small>'+items(['Support frame and sealed roofing assembly','Sealed joints, wall flashings, gutters and downpipes','Fixings and junctions with the existing roof'],LP_TICK)+'</div>'
     +'<div class="lp-scope-out"><small data-pv2-authored="1">NOT INCLUDED · UNLESS PRICED</small>'+items(['Existing roof or slab repairs and hidden defects','Civil works, drain extensions or approvals not listed here'],LP_CROSS)+'</div>'
    +'</div>'
    +(site.length?'<div class="lp-scope-site"><small data-pv2-authored="1">YOUR SITE</small> '+site.map(([k,v])=>'<span><i data-pv2-authored="1">'+escapeHtml(k)+'</i> '+escapeHtml(v)+'</span>').join(' ')+'</div>':'')
    +(additionsTxt?'<div class="lp-custom-add"><b data-pv2-authored="1">Project note</b> <span>'+escapeHtml(additionsTxt)+'</span></div>':'')
    +'<p class="lp-scope-basis" data-pv2-authored="1">Final sizes, drainage route, water-test criteria and warranty terms are confirmed in writing after the site survey.</p>'
   +'</section>';
  fitLeakproofPage($('pageSystemLeakproof'));
 }
 const isLeakproofIncluded=s=>Boolean(root.AdditionalSystems?.included?.(s)&&s?.systemTemplate==='weatherproof');
 function syncAdditionalSystemTitles(s){
  if(!Array.isArray(root.Render?.PAGES)||!root.AdditionalSystems?.name)return;
  const active=root.AdditionalSystems.included?.(s),name=active?root.AdditionalSystems.name(s):'Additional System';
  const titles={pageSystemOverview:[name,name],pageSystemDetail:[name+' Scope',name+' Scope'],pageSystemLeakproof:[name,name]};
  for(const page of root.Render.PAGES){const value=titles[page.id];if(value){page.nav=value[0];page.title=value[1];}}
 }
 /* One line on the Terms page. render.js (frozen) always says that an additional system's "scope, price
    and payment terms require separate agreement". When the leak-proof roof is priced inside the solar
    quote, that contradicts the Investment page ("Included in solar quoted price"), so this one case is
    reworded. A battery or a separately quoted rainwater scope keeps its "separate agreement" wording. */
 function syncLeakproofTerms(){
  const s=root.Render?.lastState,A=root.AdditionalSystems,line=$('v_tmSub');
  if(!line||!A||!isLeakproofIncluded(s)||!A.inBase(s)||!line.textContent.includes('require separate agreement'))return;
  const apart=[root.Bess?.included?.(s)?'battery':'',root.Rainwater?.enabled?.(s)&&s.systemWaterPriceMode!=='included'?'rainwater harvesting':''].filter(Boolean).join(' and ');
  line.textContent='Solar EPC terms • '+A.name(s)+' is part of the quoted price; '+(apart?apart+' scope, price and payment terms require separate agreement.':'its final scope is confirmed in writing after the site survey.');
 }
 ensureLeakproofPage();
 if(Array.isArray(root.Render?.PAGES)){
  for(const p of root.Render.PAGES){
   if(p.id==='pageSystemOverview'||p.id==='pageSystemDetail'){
    const origVis=p.visible;
    p.visible=s=>s?.systemTemplate==='weatherproof'?false:Boolean(!origVis||origVis(s));
   }
  }
  const ovIdx=root.Render.PAGES.findIndex(p=>p.id==='pageSystemOverview');
  if(ovIdx>=0&&!root.Render.PAGES.some(p=>p.id==='pageSystemLeakproof')){
   root.Render.PAGES.splice(ovIdx+1,0,{
    id:'pageSystemLeakproof',
    nav:'Leak-Proof Roof',
    title:'Leak-Proof Solar Roof',
    render:renderLeakproofShowcase,
    visible:isLeakproofIncluded
   });
  }
 }
 if(root.Experience&&typeof root.Experience.buildPowerPages==='function'){
  const rawBuildPower=root.Experience.buildPowerPages;
  Object.defineProperty(root.Experience,'POWER_PAGE_COUNT',{
   configurable:true,
   enumerable:true,
   get:()=>isLeakproofIncluded(root.Render?.lastState)?10:9
  });
  root.Experience.buildPowerPages=function(sArg){
   const s=sArg||root.Render?.lastState||root.Render?.readState?.()||{};
   const host=rawBuildPower.call(this,s);
   if(isLeakproofIncluded(s)){
    renderLeakproofShowcase(s,root.Finance?.compute?.(s));
    const src=$('pageSystemLeakproof');
    if(src){
     const copy=src.cloneNode(true);
     copy.classList.add('power-page','power-clone');
     copy.dataset.sourcePage='pageSystemLeakproof';
     copy.style.transform='none';
     copy.style.margin='0';
     copy.querySelectorAll('[data-head-ref],[data-foot-company],[data-foot-tagline]').forEach(n=>{
      n.removeAttribute('data-head-ref');n.removeAttribute('data-foot-company');n.removeAttribute('data-foot-tagline');
     });
     const afterTech=host.querySelector('[data-source-page="pageTechSpec"]');
     if(afterTech)afterTech.after(copy);else host.appendChild(copy);
     const aliasEl=host.querySelector('style[data-power-source-aliases]');
     if(aliasEl){
      let swCss='';
      for(const sh of document.styleSheets){
       try{
        for(const rl of sh.cssRules){
         if(rl.type===1&&/#powerPage4\b/.test(rl.selectorText)){
          swCss+=rl.selectorText.replace(/#powerPage4\b/g,'.power-page')+'{'+rl.style.cssText+'}';
         }
        }
       }catch(_){}
      }
      if(swCss)aliasEl.textContent+='\n'+swCss;
     }
     const all=[...host.querySelectorAll(':scope > .power-page')];
     all.forEach((pg,idx)=>{
      pg.id='powerPage'+(idx+1);
      pg.dataset.powerIndex=String(idx+1);
      const num=pg.querySelector('.pf-right');
      if(num)num.textContent='Page '+(idx+1)+' of '+all.length;
     });
     fitLeakproofPage(copy);
    }
   }
   return host;
  };
 }
 const basePages=root.Render.PAGES.slice(), originalRender=root.Render.renderAll;
 const originalVisibility=new Map(basePages.map(p=>[p,p.visible]));
 let undo=[], extensions=[], busy=false, ownEdit=false, uiOwner='', selected='pageCover', report='full', samples=new Map(), status='', history=[], future=[];
 const canonicalPower=root.Experience.buildPowerPages;
 const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
 const uid=()=>root.crypto.randomUUID().replace(/-/g,'').slice(0,14);
 const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
 const store=()=>CONTENT[KEY]&&CONTENT[KEY].version===1&&plain(CONTENT[KEY].pages)?CONTENT[KEY]:{version:1,pages:{},customPages:[]};
 const customPages=()=>Array.isArray(store().customPages)?store().customPages.filter((p,i,a)=>p&&/^studioPage-[a-zA-Z0-9-]{1,60}$/.test(p.id)&&typeof p.title==='string'&&p.title.length<=300&&a.findIndex(x=>x?.id===p.id)===i).slice(0,30):[];
 function ancestor(id){id=id.replace(/-continuation-\d+$/,'');const seen=new Set();let item;while((item=customPages().find(p=>p.id===id))&&!seen.has(id)){seen.add(id);id=item.after||'pageClosing';}return id;}
 function sourceEnabled(id,s){const base=basePages.find(p=>p.id===ancestor(id)),condition=base&&originalVisibility.get(base);return !condition||condition(s);}
 const belongs=(page,format)=>{const id=ancestor(page.id);return format==='bess'?/^pageBess/.test(id):format==='system'?/^pageSystem|^pageRainwater/.test(id):format==='system-power'?(id==='pageSystemOverview'||id==='pageSystemLeakproof'):true;};
 const config=id=>Object.prototype.hasOwnProperty.call(store().pages||{},id)&&store().pages[id]&&typeof store().pages[id]==='object'?store().pages[id]:{};
 const scope=id=>/^page(Bess|System|Rainwater)/.test(id)?(root.Render.lastState?.systemTemplate||'none')+':'+(root.Render.lastState?.bessEnabled?'battery':'solar'):'default';
 const variant=id=>{const raw=config(id).variants?.[scope(id)]||{};return {...raw,texts:plain(raw.texts)?raw.texts:{},hidden:Array.isArray(raw.hidden)?raw.hidden.filter(k=>typeof k==='string'):[],blocks:Array.isArray(raw.blocks)?raw.blocks.filter(b=>b&&/^[a-zA-Z0-9-]{1,60}$/.test(b.id)&&typeof b.body==='string'&&b.body.length<=100000&&typeof b.title==='string'&&b.title.length<=300&&['text','list','image'].includes(b.kind)):[]};};
 function change(fn){
  /* Render rebuilds the inline Power canvas. Capture its reading position before
     the Detailed source render temporarily removes the old scrollable height. */
  capturePowerPreviewPosition();
  const before=JSON.stringify(store());CONTENT[KEY]=store();CONTENT[KEY].customPages=customPages();fn();
  history.push(before);if(history.length>30)history.shift();future=[];
  ownEdit=true;try{root.Render.renderAll();}finally{ownEdit=false;}
  root.__qsScheduleSave?.({isTrusted:true});updateStatus();
 }
 function edit(id,fn){change(()=>{const d=CONTENT[KEY]=store();if(!plain(d.pages[id]))d.pages[id]={};if(!plain(d.pages[id].variants))d.pages[id].variants={};const v=variant(id);d.pages[id].variants[scope(id)]={...v,texts:{...v.texts},hidden:[...v.hidden],blocks:[...v.blocks]};fn(d.pages[id].variants[scope(id)],d.pages[id],d);});}
 function remember(fn){undo.push(fn);}
 function reset(){
  for(let i=undo.length-1;i>=0;i--)undo[i]();undo=[];
  extensions.forEach(p=>{$(p.id)?.closest('.page-wrap')?.remove();const i=root.Render.PAGES.indexOf(p);if(i>=0)root.Render.PAGES.splice(i,1);});extensions=[];
  document.querySelectorAll('.preview-panel [data-doc-added],#sharePages [data-doc-added]').forEach(e=>e.remove());
 }
 function move(node,parent,before=null){const slot=document.createComment('document position');node.before(slot);remember(()=>{if(slot.parentNode)slot.replaceWith(node);});parent.insertBefore(node,before);}
 function classOn(node,name){const had=node.classList.contains(name);node.classList.add(name);remember(()=>{if(!had)node.classList.remove(name);});}
 function style(node,key,value){const prev=node.style[key];node.style[key]=value;remember(()=>node.style[key]=prev);}
 function path(node,page){
  if(node.id)return '#'+CSS.escape(node.id);
  const parts=[];for(let n=node;n&&n!==page;n=n.parentElement){if(n.id){parts.unshift('#'+CSS.escape(n.id));break;}const tag=n.tagName.toLowerCase(),index=[...n.parentElement.children].filter(e=>e.tagName===n.tagName).indexOf(n)+1;parts.unshift(tag+':nth-of-type('+index+')');}
  return parts.join(' > ');
 }
 const staticText=new Map();
 function indexStatic(doc){for(const record of basePages){const page=doc.getElementById(record.id);if(!page)continue;const walker=doc.createTreeWalker(page,NodeFilter.SHOW_TEXT);let node;while((node=walker.nextNode())){if(!node.nodeValue.trim()||node.parentElement.closest('script,style,noscript'))continue;staticText.set(record.id+'|'+path(node.parentElement,page)+'::'+[...node.parentNode.childNodes].indexOf(node),node.nodeValue.trim());}}}
 indexStatic(document);
 let sourceVerified=!root.QS_SHARE;
 const sourceReady=root.QS_SHARE?fetch('quotation.html').then(response=>{if(!response.ok)throw new Error('Could not verify static captions.');return response.text();}).then(html=>{indexStatic(new DOMParser().parseFromString(html,'text/html'));sourceVerified=true;if(root.Render.lastState&&hasEdits()&&!busy)root.Render.renderAll(root.Render.lastState);}).catch(()=>{status='Static-caption verification unavailable. Reload before issuing.';}):Promise.resolve();
 function contentStrings(value,result=new Set()){
  if(typeof value==='string'&&value.trim())result.add(value.trim());
  else if(Array.isArray(value))value.forEach(v=>contentStrings(v,result));
  else if(value&&typeof value==='object')Object.entries(value).forEach(([k,v])=>{if(k!==KEY)contentStrings(v,result);});return result;
 }
 function scan(page,id){
  const strings=contentStrings(CONTENT),sources=Object.entries(root.Render.lastState||root.StateStore?.collectForm?.()||{}).filter(([key,v])=>typeof v==='string'&&v.trim()&&(/^(cust|company|propRef)/.test(key)||v.trim().length>=3));
  const texts=[],blocks=[],body=page.querySelector('.pg-body,.power-body')||page;
  // Top-level sections and individual cards/list items are independently removable.
  // Cover artwork stays as the page canvas, while each live copy group, label and
  // value can be removed independently like content on every other page.
  const candidates=id==='pageCover'
   ?[...page.querySelectorAll('.cover-live-copy > *,.cover-fact,.cover-system-type,.ktm-cover__value,.ktm-cover__preparer')]
   :[...body.children];
  if(id!=='pageCover')body.querySelectorAll('*').forEach(parent=>{if(getComputedStyle(parent).display==='grid')for(const child of parent.children)if(!candidates.includes(child))candidates.push(child);});
  if(id!=='pageCover')body.querySelectorAll('tbody>tr').forEach(row=>{if(!candidates.includes(row))candidates.push(row);});
  if(id!=='pageCover')body.querySelectorAll('li,.item-block,.proj-card,.warranty-card,.journey-step,.hero-tile,.kpi-card,.inc-card,.sp-panel,.pv2-card').forEach(e=>{if(!candidates.includes(e))candidates.push(e);});
  candidates.filter(e=>!e.matches('script,style,.spacer,.rule-orange')&&(e.textContent.trim()||e.querySelector('img,canvas,svg')||e.matches('img,canvas,svg'))).forEach(node=>{
   const key=path(node,page),labels={'v_exKpis':'System key figures','v_exIncluded':'Included scope','v_abStats':'Company figures','v_abFeatures':'Company features'};
   const preferred=node.matches('h1,h2,h3,.sec-label,.sp-section-label')?node.textContent:labels[node.id]||node.querySelector('.ht-l,.kpi-l,.inc-t,.sp-section-label,h1,h2,h3,strong,b')?.textContent;
   blocks.push({key,node,label:(preferred||node.querySelector('img')?.alt||node.textContent||'Chart / diagram').trim().slice(0,100)});
  });
  const walk=document.createTreeWalker(page,NodeFilter.SHOW_TEXT);let node;
  while((node=walk.nextNode())){
   const text=node.nodeValue.trim(),parent=node.parentElement,addedAnc=parent?.closest('[data-doc-added]:not(.proposal-value-footer)');
   if(!text||!parent||parent.closest('script,style,noscript')||(addedAnc&&page.contains(addedAnc)))continue;
   let hidden=false;for(let n=parent;n&&n!==page;n=n.parentElement)if(n.hidden||getComputedStyle(n).display==='none'){hidden=true;break;}if(hidden)continue;
   const chrome=!!parent.closest('.pg-head,.pg-foot,footer,.power-header,.power-head,.proposal-value-footer');
   const pv2AuthEl=parent.closest('[data-pv2-authored]');
   const pv2From=pv2AuthEl?pv2AuthEl.getAttribute('data-pv2-authored'):null;
   const staticKey=id+'|'+path(parent,page)+'::'+[...parent.childNodes].indexOf(node),authored=!!pv2AuthEl||strings.has(text)||staticText.get(staticKey)===text;
   const source=sources.find(([key,value])=>!['propVersion','validityDays'].includes(key)&&(value.trim()===text||!authored&&text.includes(value.trim())));
   const numeric=/[0-9₹%]/.test(text)&&!authored;
   const graphic=!!parent.closest('svg,canvas');
   const live=chrome||!!source||numeric||!!parent.closest('[data-head-ref],[data-foot-company],.ht-v,.kpi-v,.sp-metric>strong,.sp-row>b,.sp-price,.metric-value,.inv-total-value,.ktm-cover__preparer,.cover-system-type,.cover-fact');
   const key=path(parent,page)+'::'+[...parent.childNodes].indexOf(node);
   // Every visible DOM text is presentation-editable, including linked inputs,
   // calculated values, headers and footers. These edits are proposal-local
   // visual overrides: they never mutate source inputs or Finance. SVG/canvas
   // output remains protected because changing a text node cannot redraw it.
   texts.push({key,node,from:node.nodeValue,pv2From,label:text,locked:graphic,live,reason:graphic?'Diagram / chart output':chrome?'Page header / footer':source?'Linked quotation value':numeric?'Calculated value':'Page text',source:source?.[0]});
  }
  const images=[...page.querySelectorAll('img')].map(n=>({label:n.alt||'Page photograph',src:n.getAttribute('src')}));
  return {texts,blocks,images};
 }
 function createPage(id,title,origin){
  const page=el('section','page studio-continuation');page.id=id;
  const template=$(origin)||$('pageExec');
  for(const selector of [':scope > .pg-head',':scope > .pg-foot']){
   const n=template?.querySelector(selector)||$('pageExec')?.querySelector(selector);if(n){const c=n.cloneNode(true);c.querySelectorAll('[id]').forEach(e=>e.removeAttribute('id'));c.removeAttribute('id');page.append(c);}
  }
  const body=el('div','pg-body');page.insertBefore(body,page.querySelector('footer'));
  const wrap=el('div','page-wrap');wrap.dataset.page=id;wrap.dataset.docAdded='true';
  wrap.append(el('div','page-label',title),page);
  const source=$(origin)?.closest('.page-wrap');if(source)source.after(wrap);else (document.querySelector('.preview-panel')||$('sharePages')).append(wrap);
  return page;
 }
 function installCustom(){
  basePages.forEach(p=>{const original=originalVisibility.get(p);p.visible=s=>!config(p.id).excluded&&(!original||original(s));});
  customPages().filter(p=>p.format!=='power').forEach(item=>{
   const page=createPage(item.id,item.title,item.after||'pageClosing');
   const heading=el('h2','pg-title',item.title);page.querySelector('.pg-body').append(heading);
   const p={id:item.id,nav:escapeHtml(item.title),title:item.title,visible:s=>!config(item.id).excluded&&sourceEnabled(item.id,s),render:()=>{}};
   let at=root.Render.PAGES.findIndex(p=>p.id===item.after);root.Render.PAGES.splice(at<0?root.Render.PAGES.length:at+1,0,p);extensions.push(p);
  });
 }
 function addBlock(body,b){
  const section=el('section','doc-user-block');section.dataset.docAdded='true';section.id='docBlock-'+b.id;
  if(b.title)section.append(el('h3','',b.title));
  if(b.kind==='image'&&/^data:image\/(png|jpeg|webp);base64,/.test(b.image||'')){const img=el('img');if(b.width&&b.height){img.width=b.width;img.height=b.height;}img.src=b.image;img.alt=b.title||'Supplied photograph';section.append(img);}
  else if(b.kind==='list'){const ul=el('ul');b.body.split('\n').filter(Boolean).forEach(line=>ul.append(el('li','',line)));section.append(ul);}
  else b.body.split(/\n\s*\n/).filter(Boolean).forEach(t=>section.append(el('p','',t)));
  const vals=body.querySelector(':scope > .pv2-values-wrap');
  if(vals)vals.before(section);else body.append(section);
  return section;
 }
 function fragments(node){
  if(node.matches('table')){
   const rows=[...node.querySelectorAll(':scope>tbody>tr')];
   const tableFor=row=>{const table=node.cloneNode(false);table.removeAttribute('id');for(const chrome of node.querySelectorAll(':scope>colgroup,:scope>thead'))table.append(chrome.cloneNode(true));const body=el('tbody');body.append(row);table.append(body);table.querySelectorAll('[id]').forEach(n=>n.removeAttribute('id'));return table;};
   if(rows.length>1)return rows.map(row=>tableFor(row.cloneNode(true)));
   if(rows.length===1&&!rows[0].querySelector('svg,canvas,img')){
    const cells=[...rows[0].children],cell=cells.slice().sort((a,b)=>b.textContent.length-a.textContent.length)[0];
    if(cell){const p=el('p','',cell.textContent),parts=fragments(p);if(parts?.length>1)return parts.map((part,i)=>{const row=rows[0].cloneNode(true);[...row.children].forEach((c,j)=>{if(j===cells.indexOf(cell))c.textContent=part.textContent;else if(i)c.textContent='';});return tableFor(row);});}
   }return null;
  }
  // Only break oversized text at word boundaries, never split a chart/image.
  if((node.matches('p,li,h1,h2,h3,h4')||(!node.children.length&&node.textContent.trim().length>120))&&!node.querySelector('img,svg,canvas,table')){
   const words=node.textContent.match(/\S+\s*|\s+/g)||[],out=[];
   const size=Math.min(65,Math.ceil(words.length/2));
   if(words.length===1&&words[0].length>120){const letters=[...new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(words[0])].map(s=>s.segment);for(let i=0;i<letters.length;i+=120){const c=node.cloneNode(false);c.removeAttribute('id');c.textContent=letters.slice(i,i+120).join('');out.push(c);}return out;}
   for(let i=0;i<words.length;i+=size){const c=node.cloneNode(false);c.removeAttribute('id');c.textContent=words.slice(i,i+size).join('');out.push(c);}return out;
  }
  if(!node.matches('svg,canvas,img,table')&&node.children.length===1){
   const childParts=fragments(node.firstElementChild);
   if(childParts?.length>1)return childParts.map(child=>{const c=node.cloneNode(false);c.removeAttribute('id');c.style.height='auto';c.style.minHeight='0';c.style.overflow='visible';c.append(child);return c;});
  }
  if(!node.matches('svg,canvas,img,table')&&node.children.length>1){
   return [...node.childNodes].filter(n=>n.nodeType===1||n.nodeType===3&&n.nodeValue.trim()).map(child=>{const c=node.cloneNode(false);c.removeAttribute('id');c.style.height='auto';c.style.minHeight='0';c.style.overflow='visible';c.append(child.cloneNode(true));return c;});
  }return null;
 }
 const layoutErrors=[];let powerErrors=[];
 function paginate(page,id,addContinuation){
  const body=page.querySelector('.pg-body,.power-body');if(!body)return;
  classOn(page,'doc-flow');
  const scale=page.getBoundingClientRect().width/page.offsetWidth||1;
  let current=page,target=body,index=0;
  const fits=()=>{
   const footer=current.querySelector('footer'),limit=(footer?.getBoundingClientRect().top||current.getBoundingClientRect().bottom-34)-8*scale;
   return [...target.children].every(n=>!n.getClientRects().length||n.getBoundingClientRect().bottom<=limit+1)&&current.scrollHeight<=current.clientHeight+2;
  };
  const next=()=>{
   if(index>=60||extensions.length>=100)throw new Error('Document is too long (60 continuation pages). Split the content into smaller sections.');
   current=addContinuation(++index);target=current.querySelector('.pg-body,.power-body');classOn(current,'doc-flow');
  };
  function place(node,depth=0){
   target.append(node);
   if(fits())return;
   node.remove();
   if(target.children.length){next();target.append(node);if(fits())return;node.remove();}
   const parts=depth<10?fragments(node):null;
   if(parts&&parts.length>1){parts.forEach(part=>place(part,depth+1));return;}
   target.append(node);layoutErrors.push({page:id,message:'A graphic/table or single block cannot fit readably. Split/remove that block before exporting.'});
  }
  // A placeholder restores moved original nodes before the next canonical render.
  const nodes=[...body.children].filter(n=>getComputedStyle(n).display!=='none');
  nodes.forEach(n=>{if(n.hasAttribute('data-doc-added'))n.remove();else {const slot=document.createComment('document flow');n.before(slot);remember(()=>{if(slot.parentNode)slot.replaceWith(n);});n.remove();}});
  try{nodes.forEach(n=>place(n));}catch(e){layoutErrors.push({page:id,message:e.message});}
 }
 function reindex(){
  const s=root.Render.lastState||{},pages=root.Render.PAGES.filter(p=>!p.visible||p.visible(s));
  root.Render.lastVisible.splice(0,root.Render.lastVisible.length,...pages);
  pages.forEach((p,i)=>{
   const node=$(p.id),wrap=node?.closest('.page-wrap');if(wrap)wrap.style.display='';
   if(wrap?.querySelector('.page-label'))wrap.querySelector('.page-label').textContent='Page '+(i+1)+' of '+pages.length+' — '+p.title;
   const number=node?.querySelector('.pf-right,footer .power-page-number');if(number&&!number.hasAttribute('data-doc-edited'))number.textContent='Page '+(i+1)+' of '+pages.length;
  });
  basePages.filter(p=>!pages.includes(p)).forEach(p=>{const w=$(p.id)?.closest('.page-wrap');if(w)w.style.display='none';});
  document.querySelectorAll('.studio-page-count').forEach(e=>e.textContent=pages.length+' pages');
  if(root.Bess.included(s)){const battery=pages.map((p,i)=>({id:p.id,n:i+1})).filter(p=>belongs(p,'bess')),sub=$('v_exSub');if(sub)sub.textContent='Solar system highlights • '+(battery.length?'battery supplement on '+(battery.length===1?'page '+battery[0].n:'pages '+battery[0].n+'–'+battery.at(-1).n):'battery supplement omitted');}
 }
 function matchesSavedFrom(saved,item){
  if(!saved||typeof saved.from!=='string'||typeof saved.value!=='string'||saved.value.length>20000)return false;
  const sf=saved.from.trim(),cur=item.from.trim();
  if(sf===cur)return true;
  if(typeof item.pv2From==='string'){
   const base=item.pv2From.trim();
   if(sf===base||sf.replace(/\d+/g,'#')===cur.replace(/\d+/g,'#'))return true;
  }
  return false;
 }
 function apply(page,id,continuation){
  const scanResult=scan(page,id);samples.set(id,scanResult);
  const v=variant(id),textMap=v.texts||{},hidden=new Set(v.hidden||[]);
  let changed=false;
  for(const item of scanResult.texts){const saved=textMap[item.key];if(!saved||item.locked||typeof saved.from!=='string'||typeof saved.value!=='string'||saved.value.length>20000)continue;
   if(!matchesSavedFrom(saved,item)){status='Some source wording changed. Review overrides before issuing.';continue;}
   const old=item.node.nodeValue;item.node.nodeValue=saved.value;remember(()=>item.node.nodeValue=old);
   /* This line is now the user's wording. Mark it, so wording that other scripts
      work out afterwards (the equipment-dependent copy in proposal-v2.js) leaves it alone. */
   const worded=item.node.parentElement;if(worded&&!worded.hasAttribute('data-doc-edited')){worded.setAttribute('data-doc-edited','');remember(()=>worded.removeAttribute('data-doc-edited'));}changed=true;
  }
  scanResult.blocks.forEach(b=>{if(hidden.has(b.key)){
   /* Removing an approved block hides its content but keeps its exact footprint.
      display:none and grid reflow made every neighbouring Power card jump into
      a new format. Continuation/reflow remains exclusive to added blocks. */
   style(b.node,'visibility','hidden');changed=true;
   const label=b.node.previousElementSibling;if(label?.matches('.sec-label,.sp-section-label'))style(label,'visibility','hidden');
  }});
  let body=page.querySelector('.pg-body,.power-body');
  /* Pages that ship their own fixed .pg-body layout keep it for edits that
     still fit; only genuinely overflowing content earns the flow reflow. */
  const templateBody=!!body;
  const sourcePageId=page.dataset.sourcePage||id;
  const additions=(v.blocks||[]).filter(b=>!b.removed);
  const pv2=page.classList.contains('pv2');
  const fitsAsIs=()=>{
   if(!body)return true;
   const footer=page.querySelector(':scope > footer'),scale=page.getBoundingClientRect().width/page.offsetWidth||1;
   const limit=(footer?.getBoundingClientRect().top||page.getBoundingClientRect().bottom-34)-8*scale;
   const vals=page.classList.contains('pv2-solution')?body.querySelector(':scope > .pv2-values-wrap'):null;
   if(vals)vals.style.marginTop='16px';
   try{
    return [...body.children].every(n=>!n.getClientRects().length||n.getBoundingClientRect().bottom<=limit+1)&&page.scrollHeight<=page.clientHeight+2;
   }finally{if(vals)vals.style.marginTop='';}
  };
  if(!body&&additions.length){
   /* Bodyless fixed designs (Cover and Contact/Closing) are immutable frames.
      Added content starts on a continuation instead of pulling their images,
      SVGs and positioned cards into a synthetic flow body. */
   const first=continuation(1),target=first.querySelector('.pg-body');additions.forEach(b=>addBlock(target,b));
   paginate(first,id,index=>continuation(index+1));return;
  }
  if(body)(v.blocks||[]).filter(b=>!b.removed).forEach(b=>{addBlock(body,b);changed=true;});
  if(changed&&body){
   // Collapse empty card wrappers as well as their removed children.
   [...body.querySelectorAll('*')].reverse().forEach(parent=>{if(parent.children.length&&[...parent.children].every(n=>getComputedStyle(n).display==='none')&&![...parent.childNodes].some(n=>n.nodeType===3&&n.nodeValue.trim())){style(parent,'display','none');const label=parent.previousElementSibling;if(label?.matches('.sec-label,.sp-section-label'))style(label,'display','none');}});
   if(pv2){
    page.dataset.docApplied='1';remember(()=>delete page.dataset.docApplied);
    /* Existing page templates are immutable frames. A wording override must
       never switch fit classes, move artwork, or manufacture continuation
       sheets; only a user-added block may opt into document flow. */
    if(additions.length){
     root.ProposalV2?.fitPage?.(page);
     if(!fitsAsIs()){
      const photo=page.querySelector(':scope > .photo-top');if(photo)move(photo,body,body.firstChild);
      classOn(page,'doc-split');
      paginate(page,id,continuation);
     }
    }
   }else if(!templateBody||(additions.length&&!fitsAsIs())){
    /* Keep every approved fixed template exactly where it is for text edits
       and removals. Only explicitly added content can create continuation
       pages; editing a caption can never move or enlarge existing artwork. */
    const photo=page.querySelector(':scope > .photo-top');if(photo)move(photo,body,body.firstChild);
    if(sourcePageId==='pageClosing'){const hero=body.querySelector('.closing-banner>.closing-hero'),banner=body.querySelector('.closing-banner');if(hero)move(hero,body,banner.nextSibling);}
    paginate(page,id,continuation);
   }
  }
 }
 // Renderer-compatible optional cover metadata. Keep the original artwork
 // and calculation/render files unchanged; blank/whitespace names show nothing.
 function syncCoverPreparer(){
  const row=$('v_coverPrepRow'),name=$('v_coverPrepBy'),artwork=$('coverArtwork')?.parentElement;
  if(!row||!name||!artwork)return;
  const value=String(root.Render.lastState?.prepName||'').trim();
  row.hidden=!value;row.style.display=value?'flex':'none';name.textContent=value;
  if(!value){name.removeAttribute('title');return;}
  const start=14*artwork.clientWidth/1060;
  let size=start;name.style.fontSize=size+'px';
  while(size>7.5&&(name.scrollHeight>name.clientHeight+1||name.scrollWidth>name.clientWidth+1)){
   size=Math.max(7.5,size-.25);name.style.fontSize=size+'px';
  }
  name.title=value;
 }
 // Full-proposal synchronous system-type detector (<0.1ms): inspects roof,
 // mounting structure, optimizer/microinverter mode, mixed inverter bank,
 // supplemental EPC systems, battery storage and non-default engineering notes.
 function detectCoverSystemType(state){
  const s=state||{};
  const addlOn=s.systemEnabled===true||s.systemEnabled==='true';
  const bessOn=root.Bess&&typeof root.Bess.enabled==='function'
   ?root.Bess.enabled(s)
   :(s.bessEnabled===true||s.bessEnabled==='true');
  const tpl=String(s.systemTemplate||'').trim().toLowerCase();
  const roof=String(s.roofType||'').trim();
  const mount=String(s.mountMake||'').trim();
  const optMode=String(s.optimizerSystem||'none').trim().toLowerCase();
  const optModel=String(s.optimizerModel||'').trim();
  const invMake=String(s.inverterMake||'').trim();
  const invModel=String(s.inverterModel||'').trim();
  const invMixed=s.inverterMixed===true||s.inverterMixed==='true';
  const invBankRaw=String(s.inverterBank||'');
  const defaultEngNote='Proposal-stage design: Equipment and commercial details are presented in this quotation.';
  const rawEngNote=String(s.engineeringDesignNote||'').trim();
  const engNote=rawEngNote.startsWith(defaultEngNote)?'':rawEngNote;
  const sysText=addlOn?[s.systemName,s.systemPurpose,s.systemEquipment,s.systemRoofing].filter(Boolean).join(' '):'';
  const corpus=[roof,mount,sysText,engNote].filter(Boolean).join(' ');

  let base='Rooftop Solar';
  if(addlOn&&tpl==='carport') base='Solar Carport';
  else if(addlOn&&tpl==='pergola') base='Solar Pergola';
  else if(addlOn&&tpl==='canopy') base='Elevated Solar Canopy';
  else if(addlOn&&tpl==='weatherproof') base='Leak-Proof Rooftop Solar';
  else if(/\bagrivoltaic\b/i.test(corpus)) base='Agrivoltaic Solar';
  else if(/\bground[\s-]*mount(?:ed)?\b|\bopen[\s-]*land\b|\bground\s+array\b/i.test(roof)||
   (!/\brcc\b|\bterrace\b|\btin\b|\bsheet\b/i.test(roof)&&/\bground[\s-]*mount(?:ed)?\b|\bopen[\s-]*land\b/i.test(corpus))){
   base=/\btrack(?:er|ing)\b/i.test(corpus)?'Ground-Mounted Solar Tracking':'Ground-Mounted Solar';
  }else if(/\bfloating\b/i.test(corpus)&&!/\brcc\b|\bterrace\b|\btin\b|\bsheet\b/i.test(roof)){
   base='Floating Solar';
  }else if(/\bcarport\b/i.test(roof)&&!/\belevated\b/i.test(roof)){
   base='Solar Carport';
  }else if(/\bpergola\b/i.test(corpus)&&!/\brcc\b|\bterrace\b|\btin\b|\bsheet\b/i.test(roof)){
   base='Solar Pergola';
  }else if(/\belevated\b|\bhigh[\s-]*rise\b|\bsuper[\s-]*structure\b|\bwalkway\b/i.test(roof+' '+mount+' '+engNote+' '+sysText)){
   base='Elevated Rooftop Solar';
  }else if(/\btin\b|\bsheet\b|\bshed\b|\bpeb\b/i.test(roof)){
   base=/\brcc\b|\bmixed\b/i.test(roof)?'Rooftop Solar (Sheet + RCC)':'Tin-Shed Rooftop Solar';
  }else if(addlOn&&tpl==='custom'){
   if(/\bground[\s-]*mount/i.test(sysText)) base='Ground-Mounted Solar';
   else if(/\bcarport\b/i.test(sysText)) base='Solar Carport';
   else if(/\bpergola\b/i.test(sysText)) base='Solar Pergola';
   else if(/\belevated\b/i.test(sysText)) base='Elevated Rooftop Solar';
   else if(/\bleak[\s-]*proof\b|\bwaterproof\b/i.test(sysText)) base='Leak-Proof Rooftop Solar';
  }

  let invBankRows=[];
  if(invMixed&&invBankRaw){
   try{const parsed=JSON.parse(invBankRaw);if(Array.isArray(parsed))invBankRows=parsed;}catch(_){}
  }
  const ds=root.EquipmentStore?.datasheetRow;
  const invRow=typeof ds==='function'?ds('inverters',invMake,invModel,Number(s.inverterKw||s.capacity)||0):null;
  const bankHybrid=invBankRows.some(u=>{
   if(/\bhybrid\b/i.test(String(u?.model||'')))return true;
   const r=typeof ds==='function'?ds('inverters',u?.make,u?.model,0):null;
   return r?.hybrid==='Yes';
  });
  const isHybridInv=(invRow?.hybrid==='Yes')||bankHybrid||/\bhybrid\b/i.test(invModel);
  const invCorpus=[invMake,invModel,invBankRows.map(u=>[u?.make,u?.model].join(' ')).join(' ')].join(' ');
  const hasOptimizer=(optMode==='auto'||optMode==='manual')||(optMode!=='none'&&/\boptimizer\b/i.test(optModel+' '+engNote));
  const hasMicro=/\bmicro[\s-]*inverter\b|\benphase\b|\bhoymiles\b/i.test(invCorpus);

  let label=base;
  if(hasOptimizer){
   label=base.replace(/^Elevated Rooftop Solar$/,'Elevated Solar')+' (Optimizer-Based)';
  }else if(hasMicro){
   label+=' (Microinverter)';
  }

  if(bessOn){
   if(label==='Rooftop Solar'&&(isHybridInv||String(s.bessCoupling||'').toLowerCase()==='dc')) label='Hybrid Rooftop Solar + BESS';
   else label+=' + BESS';
  }else if(isHybridInv){
   label+=' (Hybrid-Ready)';
  }
  return label;
 }
 function resolveCoverSystemType(state){
  const raw=String((state||{}).coverSystemType??'auto').trim();
  if(raw==='none')return '';
  if(!raw||raw.toLowerCase()==='auto')return detectCoverSystemType(state);
  return raw;
 }
 function readCoverSystemTypeValue(){
  const sel=$('coverSystemType');
  if(!sel)return undefined;
  const opt=sel.selectedOptions?.[0]||sel.options?.[sel.selectedIndex];
  if(opt&&opt.hasAttribute('data-custom')){
   const typed=$('coverSystemTypeCustom')?.value;
   return String(typed!==undefined&&typed!==''?typed:(opt.value||''));
  }
  return String(sel.value||'auto');
 }
 /* Cover fact block: the customer name and the five rows under it (rules in document-studio.css).
    The rows are live text, so they can give way: a long name or address wraps instead of shrinking
    to a speck, and whatever is below moves down. When the block would reach the gold strip it gives
    way in this order: tighter row pitch, then smaller type for the texts that wrap (the values
    before the name), then - absurd lengths only - the longest text loses a line at a time and
    ends with an ellipsis (the full text stays in its title).
    A value ends before the photo's edge, which qa/build-cover-facts-plate.py measures per picture.
    Sizes are in the artwork's own pixels (794 wide), so the preview zoom plays no part.
    A tier is [most lines, largest size, smallest size], sizes as a share of the normal size: a text
    takes the first tier it fits, at the largest size that fits. */
 const COVER_NAME_TIERS=[[1,1,.82],[2,.86,.6],[3,.65,.5]];
 const COVER_TYPE_TIERS=[[1,1,.83],[2,.92,.71],[3,.75,.625]];
 const COVER_VALUE_TIERS=[[1,1,.75],[2,.875,.67]];
 const COVER_FACTS=[
  ['v_coverFactLocation','v_coverCustAddress',[[1,1,.92],[2,1,.875],[3,.92,.79],[4,.79,.71],[5,.79,.71],[6,.75,.67]]],
  ['v_coverFactSize','v_coverCapacity',COVER_VALUE_TIERS],
  ['v_coverFactRef','v_coverRef',COVER_VALUE_TIERS],
  ['v_coverFactDate','v_coverDate',COVER_VALUE_TIERS]
 ];
 // [row pitch, value type, name type] as a share of the normal ones: the pitch gives way first,
 // then the values, and the name - the line the page is about - last and least.
 const COVER_FACT_LEVELS=[[1,1,1],[.95,1,1],[.9,1,1],[.85,1,1],[.85,.92,1],[.85,.85,1],[.85,.85,.9],[.85,.8,.9],[.85,.8,.8],[.85,.75,.75]];
 // Smallest type at any level, as a share of the normal size: 10.4 px for the name, 7 px for a value.
 const COVER_NAME_FLOOR=.45,COVER_VALUE_FLOOR=.58;
 const COVER_FACT_KEYS=['--cf-name-w','--cf-name-h',...[1,2,3,4,5].flatMap(i=>['--cf-y'+i,'--cf-h'+i,'--cf-w'+i])];
 const coverFactsDone=new WeakMap();
 /* How many lines each text takes at which width, read from hidden copies of the texts in two
    passes of the layout engine, however long the texts are. A copy stands at the text's normal
    size in a box of its own width; a text set smaller in the real box breaks like the copy in a
    box that is wider by the same share, so one row of copies answers for every size.
    Each text gets .factor (line height per type size) and .profile: [box width, lines] from the
    narrowest box to the width at which the text needs no wrapping. */
 function measureCoverTexts(artwork,texts,zoom){
  const host=document.createElement('div');
  host.setAttribute('aria-hidden','true');
  host.style.cssText='position:absolute;left:0;top:0;width:100%;height:100%;visibility:hidden;pointer-events:none;contain:layout style;z-index:-1';
  const shells=new Map([[artwork,host]]);
  const copy=(text,width)=>{
   const parent=text.el.parentElement;
   if(!shells.has(parent)){
    // The System Type value takes its typeface from its row, so its copies stand in a copy of the row.
    const shell=parent.cloneNode(false);
    shell.removeAttribute('id');shell.removeAttribute('hidden');
    shell.style.cssText='position:absolute;left:0;top:0;width:100%;height:100%;font-size:'+parent.style.fontSize;
    host.appendChild(shell);shells.set(parent,shell);
   }
   const probe=text.el.cloneNode(false);
   for(const attribute of ['id','title','aria-label'])probe.removeAttribute(attribute);
   probe.textContent=text.el.textContent;
   probe.style.cssText='left:0;top:0;height:auto;max-height:none;font-size:'+text.base+'px;width:'+width;
   shells.get(parent).appendChild(probe);
   return probe;
  };
  artwork.appendChild(host);
  try{
   const unwrapped=texts.map(text=>copy(text,'max-content'));
   texts.forEach((text,i)=>{
    const style=getComputedStyle(unwrapped[i]),factor=parseFloat(style.lineHeight)/parseFloat(style.fontSize);
    text.factor=Number.isFinite(factor)&&factor>0?factor:1.2;
   });
   const linesOf=(text,probe)=>Math.round(probe.offsetHeight/(text.factor*text.base));
   texts.forEach((text,i)=>{
    const natural=unwrapped[i].getBoundingClientRect().width/zoom;
    text.profile=[[natural,linesOf(text,unwrapped[i])]];
    text.probes=[];
    // A text that needs no wrapping in its narrowest box needs none anywhere.
    if(natural*1.03<=text.narrow)return;
    const widest=Math.min(natural,text.wide/text.floor);
    for(let width=text.narrow*.92;width<widest;width*=1.015)text.probes.push([width,copy(text,width.toFixed(2)+'px')]);
   });
   for(const text of texts){
    if(!text.probes.length)continue;
    text.profile=[...text.probes.map(([width,probe])=>[width,linesOf(text,probe)]),text.profile[0]];
    // A wider box never needs more lines: hold the counts to that, on the careful side.
    for(let i=text.profile.length-2;i>=0;i--)text.profile[i][1]=Math.max(text.profile[i][1],text.profile[i+1][1]);
   }
  }finally{host.remove();for(const text of texts)delete text.probes;}
 }
 // Lines a measured text takes at this type size in a box this wide.
 function coverLinesAt(text,width,size){
  const reach=width*text.base/size/text.slack+1e-6;
  let lines=Infinity;
  for(const [boxWidth,count] of text.profile){if(boxWidth>reach)break;lines=count;}
  return lines;
 }
 // The fitted size and line count of a measured text in a box this wide. share: the level's type
 // size; cap: the most lines it may take. cut: it does not fit and is to be cut after its lines.
 function fitCoverText(text,width,share,cap){
  const [firstMost,firstFrom]=text.tiers[0];
  let size=text.base*firstFrom,lines=coverLinesAt(text,width,size),last=null;
  // A text that fits its first tier at full size stays as it is: smaller type would not save a line.
  if(lines<=firstMost)return {size,lines};
  const sized=part=>Math.max(text.base*part*share,text.base*text.floor);
  for(const [most,from,to] of text.tiers){
   if(most>cap)break;
   const fitting=text.profile.find(([,count])=>count<=most);
   size=Math.min(sized(from),fitting?width*text.base/(fitting[0]*text.slack):0);
   if(size>=sized(to))return {size,lines:coverLinesAt(text,width,size)};
   last={size:sized(to),lines:most,cut:true};
  }
  return last;
 }
 function applyCoverFacts(artwork,texts,plan){
  const set=(key,value)=>artwork.style.setProperty(key,value);
  for(const key of COVER_FACT_KEYS)if(!(key in plan.vars))artwork.style.removeProperty(key);
  for(const [key,value] of Object.entries(plan.vars))set(key,value);
  texts.forEach((text,i)=>{
   const el=text.el,spot=plan.texts[i];
   if(text.box)text.box.style.fontSize=plan.normal+'px';
   el.style.fontSize=spot.size+'px';
   for(const key of ['top','height','maxHeight','display','webkitLineClamp','webkitBoxOrient'])el.style[key]='';
   // render.js keeps the title of the values it sizes; the System Type value is not one of them.
   if(!el.dataset.coverFont){if(spot.cut)el.title=el.textContent;else el.removeAttribute('title');}
   if(!spot.cut)return;
   // Last resort: show only the lines there is room for and end them with an ellipsis.
   el.style.top=spot.top;el.style.height='auto';el.style.maxHeight=(spot.lines*text.factor*spot.size).toFixed(2)+'px';
   el.style.display='-webkit-box';el.style.webkitBoxOrient='vertical';el.style.webkitLineClamp=String(spot.lines);
  });
 }
 function coverFontsKey(){
  let loaded=0;
  try{document.fonts.forEach(face=>{if(face.status==='loaded')loaded++;});}catch(e){}
  return loaded;
 }
 function layoutCoverFacts(){
  const artwork=$('coverArtwork')?.parentElement,name=$('v_coverCustName');
  const facts=COVER_FACTS.map(([box,value,tiers])=>({box:$(box),value:$(value),tiers}));
  if(!artwork||!name||facts.some(f=>!f.box||!f.value)||typeof artwork.style?.setProperty!=='function'||typeof name.cloneNode!=='function')return;
  const width=artwork.clientWidth,height=artwork.clientHeight;
  if(!(width>0&&height>0))return;
  const normal=16*width/1060;
  const texts=[{el:name,tiers:COVER_NAME_TIERS,floor:COVER_NAME_FLOOR,base:Number(name.dataset.coverFont||31)*width/1060}];
  for(const f of facts)texts.push({box:f.box,el:f.value,tiers:f.tiers,floor:COVER_VALUE_FLOOR,base:Number(f.value.dataset.coverFont||16)*width/1060});
  const typeBox=$('v_coverSystemType'),typeValue=$('v_coverSystemTypeName');
  if(typeBox&&typeValue&&!typeBox.hidden)texts.push({box:typeBox,el:typeValue,tiers:COVER_TYPE_TIERS,floor:COVER_VALUE_FLOOR,base:normal});
  const rows=texts.slice(1);
  // Same texts, same picture, same typefaces as last time: the answer is the same. It is only put
  // back, because render.js resets the type sizes on every render.
  const key=JSON.stringify([width,height,artwork.className,coverFontsKey(),texts.map(text=>text.el.textContent)]);
  const done=coverFactsDone.get(artwork);
  if(done&&done.key===key){
   texts.forEach((text,i)=>{text.factor=done.factors[i];});
   applyCoverFacts(artwork,texts,done.plan);
   return;
  }
  coverFactsDone.delete(artwork);
  const css=getComputedStyle(artwork),read=name=>parseFloat(css.getPropertyValue(name));
  const top=read('--cf-top')/100*height,pitch=read('--cf-pitch')/100*height,floor=read('--cf-bottom')/100*height,nameY=read('--cf-name-y')/100*height;
  const tipX=read('--cf-tip-x')/100*width,tipY=read('--cf-tip-y')/100*height,fall=read('--cf-fall'),valueX=read('--cf-value-x')/100*width;
  // Without the measured numbers the rows keep the even pitch of the stylesheet.
  if(![top,pitch,floor,nameY,tipX,tipY,fall,valueX].every(Number.isFinite)){for(const key of COVER_FACT_KEYS)artwork.style.removeProperty(key);return;}
  const unit=width/794,share=(value,total)=>(value/total*100).toFixed(3)+'%';
  const minPitch=(read('--cf-pitch-min')/100*height)||pitch*.83,nameMin=(read('--cf-name-min')/100*height)||pitch;
  const gap=(read('--cf-gap')||1.1)/100*width,air=6*unit;
  // The name's last line can reach the tip of the photo's edge, so the tip is its limit.
  // Below the tip the edge moves right, so a row is limited by its own top.
  const nameWidth=Math.max(120*unit,tipX-gap-name.offsetLeft);
  const rowWidth=y=>Math.max(60*unit,(y>tipY?tipX+fall*(y-tipY):tipX)-gap-valueX);
  texts[0].narrow=texts[0].wide=nameWidth;
  rows.forEach((row,index)=>{row.narrow=rowWidth(top+index*minPitch);row.wide=rowWidth(floor-(rows.length-index)*minPitch);});
  for(const text of texts)text.slack=1.005;
  for(const row of rows)row.box.style.fontSize=normal+'px';
  measureCoverTexts(artwork,texts,(artwork.getBoundingClientRect().width/width)||1);
  // caps: the most lines the name [0] and each row's value [1...] may take.
  const solve=([pitchShare,valueShare,nameShare],caps)=>{
   const rowPitch=Math.max(minPitch,pitch*pitchShare);
   const fittedName=fitCoverText(texts[0],nameWidth,nameShare,caps[0]);
   fittedName.height=fittedName.lines*texts[0].factor*fittedName.size;
   // A one-line name keeps its box; more lines make the box taller and push the rows down. The air
   // around the name and around a wrapped value never shrinks, so two wrapped texts cannot touch.
   const nameHeight=Math.max(nameMin,fittedName.height+Math.max(0,nameMin-texts[0].base*texts[0].factor));
   let y=top+nameHeight-nameMin;
   const placed=rows.map((row,index)=>{
    const boxWidth=rowWidth(y),fitted=fitCoverText(row,boxWidth,valueShare,caps[index+1]);
    fitted.height=fitted.lines*row.factor*fitted.size;
    const spot={y,width:boxWidth,height:Math.max(rowPitch,fitted.height+2*air),fitted};
    y+=spot.height;
    return spot;
   });
   return {fittedName,nameHeight,placed,bottom:y};
  };
  const plan=()=>{
   const fits=tried=>tried.bottom<=floor+.5;
   const caps=texts.map(()=>Infinity);
   let chosen=null;
   for(const level of COVER_FACT_LEVELS){chosen=solve(level,caps);if(fits(chosen))break;}
   // Still too tall: the text with the most lines gives one up (a value before the name) until it fits.
   const tightest=COVER_FACT_LEVELS[COVER_FACT_LEVELS.length-1];
   while(!fits(chosen)){
    const counts=[chosen.fittedName.lines,...chosen.placed.map(spot=>spot.fitted.lines)];
    let pick=-1;
    for(let i=1;i<counts.length;i++)if(counts[i]>1&&(pick<0||counts[i]>counts[pick]))pick=i;
    if(counts[0]>1&&(pick<0||counts[0]>counts[pick]))pick=0;
    if(pick<0)break;
    caps[pick]=counts[pick]-1;
    chosen=solve(tightest,caps);
   }
   const vars={'--cf-name-w':share(nameWidth,width),'--cf-name-h':share(chosen.nameHeight,height)};
   const spots=[{...chosen.fittedName,top:share(nameY+(chosen.nameHeight-chosen.fittedName.height)/2,height)}];
   chosen.placed.forEach((spot,index)=>{
    const n=index+1;
    vars['--cf-y'+n]=share(spot.y,height);vars['--cf-h'+n]=share(spot.height,height);vars['--cf-w'+n]=share(spot.width,width);
    // The System Type value sits inside its row, the other values on the artwork itself.
    const inside=rows[index].el.parentElement===rows[index].box,offset=(spot.height-spot.fitted.height)/2;
    spots.push({...spot.fitted,top:inside?share(offset,spot.height):share(spot.y+offset,height)});
   });
   return {vars,texts:spots,normal};
  };
  /* The copies are a forecast; the page is the judge. A text that takes more lines on the page
     than planned is planned again as if it needed more room, and after three tries it is cut. */
  let made=null;
  for(let round=0;round<4;round++){
   made=plan();
   applyCoverFacts(artwork,texts,made);
   const open=texts.map((text,i)=>made.texts[i].cut?null:text.el);
   for(const el of open)if(el)el.style.height='auto';
   const over=texts.filter((text,i)=>open[i]&&Math.round(open[i].offsetHeight/(text.factor*made.texts[i].size))>made.texts[i].lines);
   for(const el of open)if(el)el.style.height='';
   if(!over.length)break;
   if(round<3){for(const text of over)text.slack*=1.02;continue;}
   for(const text of over)made.texts[texts.indexOf(text)].cut=true;
   applyCoverFacts(artwork,texts,made);
  }
  coverFactsDone.set(artwork,{key,plan:made,factors:texts.map(text=>text.factor)});
 }
 // A typeface that arrives after the last render changes how the texts break.
 try{document.fonts?.addEventListener?.('loadingdone',()=>layoutCoverFacts());}catch(e){}
 function syncCoverSystemType(stateArg){
  const baseState=stateArg||root.Render?.lastState||root.Render?.readState?.()||{};
  const domVal=!stateArg&&baseState.coverSystemType===undefined?readCoverSystemTypeValue():undefined;
  const state=domVal!==undefined?Object.assign({},baseState,{coverSystemType:domVal}):baseState;
  const detected=detectCoverSystemType(state);
  const text=resolveCoverSystemType(state);
  const mode=String(state.coverSystemType??'auto').trim();
  const sel=$('coverSystemType');
  const isCustomMode=Boolean(sel?.selectedOptions?.[0]?.hasAttribute('data-custom'));
  const hint=$('coverSystemTypeHint');
  if(hint){
   if(mode==='none') hint.textContent='Hidden from Page 1 cover.';
   else if(isCustomMode&&!mode) hint.textContent='Type a custom label above · Auto: '+detected;
   else if(!mode||mode.toLowerCase()==='auto') hint.textContent='Auto: '+detected;
   else hint.textContent='Cover override · Auto: '+detected;
  }
  if(sel) sel.dispatchEvent(new Event('qs:sync'));
  const box=$('v_coverSystemType'),label=$('v_coverSystemTypeName'),coverImg=$('coverArtwork'),artwork=coverImg?.parentElement;
  if(!box||!label||!artwork)return text;
  const customCover=root.__qsPageImages?.coverArtwork;
  const leakproofCoverOn=!customCover&&Boolean(root.AdditionalSystems?.included?.(state)&&state.systemTemplate==='weatherproof');
  /* The tag is the first 12 characters of the file's sha256. Images are cached for a day under
     their URL, so a new picture only shows under a new URL: change the two together
     (scripts/build-leakproof-cover.py prints the tag, qa/system-text-context.test.cjs checks it). */
  const leakproofCoverSrc='assets/images/cover-leakproof-background.webp?v=b0150c97d9d7';
  const currentCoverSrc=coverImg.getAttribute('src')||'';
  if(leakproofCoverOn){
   if(currentCoverSrc!==leakproofCoverSrc)coverImg.setAttribute('src',leakproofCoverSrc);
   coverImg.alt='Illustrative leak-proof solar roof over a rooftop restaurant in monsoon rain';
  }else if(currentCoverSrc.includes('cover-leakproof-background')){
   const catMap={residential:'assets/images/cover-editable-background.png',commercial:'assets/images/cover-commercial-background.webp',industrial:'assets/images/cover-industrial-background.webp',rwa:'assets/images/cover-rwa-background.webp'};
   coverImg.setAttribute('src',customCover||catMap[state.customerType]||catMap.residential);
  }
  const coverSrc=coverImg.getAttribute('src')||'';
  artwork.classList.toggle('is-leakproof-cover',coverSrc.includes('cover-leakproof-background'));
  artwork.classList.toggle('is-commercial-cover',coverSrc.includes('cover-commercial-background'));
  artwork.classList.toggle('is-industrial-cover',coverSrc.includes('cover-industrial-background'));
  artwork.classList.toggle('is-rwa-cover',coverSrc.includes('cover-rwa-background'));
  artwork.classList.toggle('has-system-type',Boolean(text));
  // The plate hides the rows baked into the five known pictures. Over any other picture it
  // would be a patch of the wrong panel, so it is left out there.
  const plate=$('v_coverFactsPlate');
  if(plate)plate.hidden=!/cover-(?:editable|commercial|industrial|rwa|leakproof)-background/.test(coverSrc);
  label.textContent=text;
  box.hidden=!text;
  layoutCoverFacts();
  return text;
 }
 function pageHasEdits(id){
  const v=variant(id);
  return !!(Object.keys(v.texts).length||v.hidden.length||v.blocks.some(b=>!b.removed));
 }
 function ensureSample(id){
  if(!samples.has(id)){
   const page=$(id);
   if(page)samples.set(id,scan(page,id));
  }
  return samples.get(id);
 }
 function ensureAllSamples(){
  pageList().forEach(p=>ensureSample(p.id));
 }
 function applyDetailed(){
  samples.clear();
  if(root.ProposalV2&&typeof root.ProposalV2.sync==='function')root.ProposalV2.sync();
  if(!renderingWithOverride&&root.Render?.lastState&&root.Render.lastState.coverSystemType===undefined){
   const val=readCoverSystemTypeValue();
   if(val!==undefined)root.Render.lastState.coverSystemType=val;
  }
  syncCoverPreparer();
  syncCoverSystemType();
  syncLeakproofTerms();
  const curState=root.Render?.lastState;
  if(root.AdditionalSystems?.enabled?.(curState)&&curState?.systemTemplate==='weatherproof'&&!isLeakproofIncluded(curState)){
   renderLeakproofShowcase(curState,root.Finance?.compute?.(curState));
  }
  fitLeakproofPage($('pageSystemLeakproof'));
  layoutErrors.length=0;status='';
  if(hasEdits()){
   const originals=root.Render.PAGES.slice();
   /* Seed Power's compact frame while the freshly rendered source wording is
      still pristine. Saved or new text overrides are applied immediately below;
      they must inherit this frame rather than trigger a new fit decision. */
   if(['pageSolution','pageTechSpec'].some(id=>pageHasEdits(id))){
    const fitSeed=canonicalPower(curState||root.Render.readState());fitSeed.remove();
   }
   originals.forEach(p=>{
    if(!pageHasEdits(p.id))return;
    const page=$(p.id);if(!page)return;
    apply(page,p.id,index=>{
     const id=p.id+'-continuation-'+index,created=createPage(id,p.title+' · continued',p.id);
     const previous=$(p.id+'-continuation-'+(index-1))?.closest('.page-wrap');if(previous)previous.after(created.closest('.page-wrap'));
     const record={id,title:p.title+' · continued',nav:p.nav+' +'+index,render:()=>{},visible:s=>!config(p.id).excluded&&sourceEnabled(p.id,s)};
     const at=root.Render.PAGES.indexOf(p)+index;root.Render.PAGES.splice(at,0,record);extensions.push(record);return created;
    });
   });
  }
  if(CONTENT[KEY]){reindex();const label=$('downloadLabel');if(label&&$('pdfFormat')?.value==='full')label.textContent='Generate & Download PDF ('+root.Render.lastVisible.length+' Pages)';}
  if(hasEdits())updateDocumentLabels();
  updateStatus();
  if(!ownEdit&&$('documentStudio')&&$('advancedPanel')?.open)buildEditor();
 }
 let renderingWithOverride=false;
 const originalReadState=root.Render.readState;
 if(typeof originalReadState==='function'){
  root.Render.readState=function(...args){
   const state=originalReadState.apply(root.Render,args)||{};
   if(state.coverSystemType===undefined){
    const val=readCoverSystemTypeValue();
    if(val!==undefined)state.coverSystemType=val;
   }
   return state;
  };
 }
 root.Render.renderAll=function(...args){
  ensureLeakproofPage();
  reset();
  installCustom();
  const prevOverride=renderingWithOverride;
  renderingWithOverride=args.length>0&&args[0]!==undefined;
  try{
   syncAdditionalSystemTitles(args[0]||root.Render.lastState||root.Render.readState?.()||{});
   const result=originalRender.apply(root.Render,args);
   if(!renderingWithOverride&&root.Render?.lastState&&root.Render.lastState.coverSystemType===undefined){
    const val=readCoverSystemTypeValue();
    if(val!==undefined)root.Render.lastState.coverSystemType=val;
   }
   return result;
  }finally{
   renderingWithOverride=prevOverride;
  }
 };
 document.addEventListener('qs:rendered',applyDetailed);
 function ensurePower(){
  const host=canonicalPower(root.Render.lastState||root.Render.readState());host.dataset.docAdded='true';
  [...host.children].forEach((page,i)=>page.dataset.docKey='power'+(i+1));
  customPages().filter(p=>p.format==='power').forEach(item=>{
   const page=el('section','page power-page power-six');page.dataset.docKey=item.id;
   /* The first extracted page is the full-bleed cover and intentionally has no
      shared header. Use an ordinary A4 sheet as the optional-page chrome template. */
   const template=[...host.children].find(p=>p.querySelector('.pg-head,.power-head')&&p.querySelector(':scope > footer'));
   const head=template?.querySelector('.pg-head,.power-head'),foot=template?.querySelector(':scope > footer');
   if(head)page.append(head.cloneNode(true));const body=el('div','power-body');body.append(el('h2','',item.title));page.append(body);if(foot)page.append(foot.cloneNode(true));
   const after=[...host.children].find(p=>p.dataset.docKey===item.after);if(after)after.after(page);else host.append(page);
  });
  [...host.children].forEach(page=>samples.set(page.dataset.docKey,scan(page,page.dataset.docKey)));
  return host;
 }
 const powerPageCount=()=>root.Experience?.POWER_PAGE_COUNT||9;
 const isPowerBaseKey=id=>{const m=/^power(\d+)$/.exec(String(id||''));return !!m&&Number(m[1])>=1&&Number(m[1])<=powerPageCount();};
 function powerDocument(){
  const savedUndo=undo,savedErrors=layoutErrors.slice();undo=[];layoutErrors.length=0;
  const host=ensurePower(),aliasStyle=host.querySelector('style[data-power-source-aliases]'),pages=[...host.children];
  pages.forEach(p=>{const key=p.dataset.docKey;if(config(key).excluded){p.remove();return;}apply(p,key,index=>{
   const c=el('section','page power-page power-six studio-continuation');
   const head=p.querySelector('header')?.cloneNode(true),foot=p.querySelector('footer')?.cloneNode(true);if(head)c.append(head);c.append(el('div','power-body'));if(foot)c.append(foot);
   const after=[...host.children].filter(n=>n===p||n.dataset.docOrigin===key).at(-1);after.after(c);c.dataset.docOrigin=key;return c;
  });});
  if(aliasStyle&&!aliasStyle.isConnected&&host.firstElementChild)host.firstElementChild.prepend(aliasStyle);
  [...host.children].forEach((p,i)=>{const n=p.querySelector('footer span:last-child,.pf-right');if(n&&!n.hasAttribute('data-doc-edited'))n.textContent='Page '+(i+1)+' of '+host.children.length;const h=p.querySelector('.power-head>div')?.firstChild;if(h?.nodeType===3&&!h.parentElement.hasAttribute('data-doc-edited'))h.nodeValue='POWER PROPOSAL · '+(i+1)+' / '+host.children.length;});powerErrors=layoutErrors.slice();layoutErrors.splice(0,layoutErrors.length,...savedErrors);undo=savedUndo;return host;
 }
 function pageList(){return [...basePages,...customPages().filter(p=>p.format!=='power').map(p=>({id:p.id,title:p.title}))];}
 function heading(text){return el('h3','doc-editor-heading',text);}
 function button(text,fn){const b=el('button','link-btn',text);b.type='button';b.addEventListener('click',fn);return b;}
 function field(parent,label,value,handler,readonly=false,maxLength=20000){
  const w=el('div','field'),l=el('label','',label),t=el('textarea');t.rows=value.length>100?3:2;t.value=value;t.maxLength=maxLength;t.readOnly=readonly;
  const id='docEdit-'+uid();t.id=id;l.htmlFor=id;
  t.addEventListener('input',e=>{e.stopPropagation();if(!readonly)handler(t.value);});w.append(l,t);parent.append(w);return t;
 }
 function updateStatus(){const n=$('documentStudioStatus'),errors=report==='power'?powerErrors:layoutErrors;if(n)n.textContent=errors.length?errors.map(e=>e.message).join(' '):status||'Changes stay with this proposal. Extra content continues on another A4 page.';}
 function refreshEditor(){ownEdit=false;buildEditor();}
 function buildEditor(){
  const host=$('documentStudio');if(!host)return;
  const owner=root.Proposals?.activeId?.()||'share',ownerChanged=uiOwner!==owner;if(ownerChanged){uiOwner=owner;history=[];future=[];}
  const active=host.contains(document.activeElement),oldFocus=document.activeElement;if(!ownerChanged&&active&&oldFocus?.matches('textarea'))return;
  host.replaceChildren();host.append(heading('Pages, sections & text'));
  const controls=el('div','doc-editor-controls'),format=el('select'),picker=el('select');
  format.setAttribute('aria-label','Document format to edit');format.add(new Option('Detailed proposal & system reports','full'));format.add(new Option('Power proposal','power'));format.value=report;
  format.addEventListener('change',()=>{report=format.value;selected=report==='power'?'power1':'pageCover';if(report==='power'){const h=ensurePower();h.remove();}refreshEditor();});
  picker.setAttribute('aria-label','Page to edit');
  const pages=report==='power'?[...Array.from({length:powerPageCount()},(_,i)=>({id:'power'+(i+1),title:'Power '+(i+1)})),...customPages().filter(p=>p.format==='power')]:pageList();
  if(!pages.some(p=>p.id===selected))selected=pages[0].id;
  pages.forEach(p=>picker.add(new Option(p.title+(config(p.id).excluded?' · removed':''),p.id)));picker.value=selected;
  picker.addEventListener('change',()=>{selected=picker.value;refreshEditor();});controls.append(format,picker);host.append(controls);
  const tools=el('div','doc-editor-actions');
  tools.append(button('Undo',()=>{if(!history.length)return;future.push(JSON.stringify(store()));CONTENT[KEY]=JSON.parse(history.pop());root.Render.renderAll();root.__qsScheduleSave?.({isTrusted:true});}),button('Redo',()=>{if(!future.length)return;history.push(JSON.stringify(store()));CONTENT[KEY]=JSON.parse(future.pop());root.Render.renderAll();root.__qsScheduleSave?.({isTrusted:true});}),button('Refresh page text',refreshEditor));host.append(tools);
  const note=el('p','hint');note.id='documentStudioStatus';host.append(note);updateStatus();
  {
   const removed=!!config(selected).excluded;
   host.append(button(removed?'Restore this page':'Remove this page',()=>{edit(selected,(v,c)=>c.excluded=!removed);refreshEditor();}));
   host.append(button('Add a page after this',()=>{if(customPages().length>=30){status='This document already has 30 custom pages. Restore or edit an existing page.';updateStatus();return;}const id='studioPage-'+uid();change(()=>{const d=CONTENT[KEY]||(CONTENT[KEY]={version:1,pages:{},customPages:[]});d.customPages.push({id,title:'New page',after:selected,format:report});});selected=id;refreshEditor();}));
  }
  tools.append(button('View page ↗',()=>{
   if(report==='full'){const page=$(selected);if(page?.closest('.page-wrap').style.display!=='none')page?.scrollIntoView({block:'start',behavior:'smooth'});return;}
   const preview=powerDocument(),dialog=el('dialog','doc-preview-dialog');preview.classList.add('doc-power-preview');dialog.append(button('Close preview',()=>dialog.close()),preview);dialog.addEventListener('close',()=>dialog.remove(),{once:true});document.body.append(dialog);dialog.showModal();
  }));
  if(report==='power'){const power=ensurePower();power.remove();}
  const base=basePages.find(p=>p.id===ancestor(selected)),condition=base&&originalVisibility.get(base);
  if(condition&&!condition(root.Render.lastState||{})){
   host.append(el('p','hint','This optional page is not populated for the current setup. Enable its original system/financing/comparison controls first.'));
   const source=/Bess|System|Rainwater/.test(ancestor(selected))?'advancedSystemSelect':ancestor(selected)==='pageFinance'?'loanAmt':'optName';host.append(button('Open source controls',()=>root.__qsPreflight?.reveal?.(source)));return;
  }
  const custom=customPages().find(p=>p.id===selected);
  if(custom)field(host,'New page title',custom.title,value=>{change(()=>{CONTENT[KEY].customPages.find(p=>p.id===selected).title=value.slice(0,300);});});
  const sample=ensureSample(selected);
  if(!sample){host.append(el('p','hint','Enable this optional system/report in its original controls to populate this page.'));return;}
  const sections=el('details','doc-editor-panel');sections.open=false;sections.append(el('summary','','Sections & cards'));
  const hidden=new Set(variant(selected).hidden||[]);
  sample.blocks.forEach(b=>{const row=el('div','doc-block-row');row.append(el('span','',(b.node.parentElement===b.node.closest('.pg-body,.power-body')?'':'↳ ')+(b.label||'Section')),button(hidden.has(b.key)?'Restore':'Remove',()=>{edit(selected,v=>{const set=new Set(v.hidden||[]);set.has(b.key)?set.delete(b.key):set.add(b.key);v.hidden=[...set];});refreshEditor();}));sections.append(row);});host.append(sections);
  const words=el('details','doc-editor-panel');words.open=true;words.append(el('summary','','Every rendered text · '+sample.texts.length+' entries'));
  const filter=el('input');filter.type='search';filter.id='docTextSearch';filter.placeholder='Find any word on this page…';filter.setAttribute('aria-label','Find page text');
  filter.addEventListener('input',event=>{event.stopPropagation();const q=filter.value.toLocaleLowerCase();words.querySelectorAll('[data-doc-text-key]').forEach(row=>{row.hidden=!(row.dataset.docSearch||'').includes(q);if(q&&!row.hidden&&row.closest('.doc-protected-text'))row.closest('.doc-protected-text').open=true;});});words.append(filter);
  words.append(el('p','hint','Every visible page word can be changed or cleared here, including calculated values, linked customer details, headers and footers. A linked/calculated edit is a visual override only—it does not change the source input or recalculate Finance. Use Restore original wording to reconnect it. Text baked inside a photograph or chart is changed by replacing that artwork.'));
  const protectedText=el('details','doc-protected-text');protectedText.append(el('summary','','Diagram / chart text · '+sample.texts.filter(t=>t.locked).length));
  const textMap=variant(selected).texts||{};
  sample.texts.forEach(item=>{
   const saved=textMap[item.key],value=matchesSavedFrom(saved,item)?saved.value:item.from;
   const t=field(item.locked?protectedText:words,item.locked?item.reason:item.label.slice(0,75),value,value=>edit(selected,v=>{v.texts||={};v.texts[item.key]={from:item.from,value};}),item.locked);
   t.parentElement.dataset.docTextKey=item.key;t.parentElement.dataset.docSearch=(item.label+' '+value).toLocaleLowerCase();
   if(item.locked){
    t.classList.add('doc-live-value');
   }else{
    t.after(button('Restore original wording',()=>{edit(selected,v=>delete v.texts?.[item.key]);refreshEditor();}));
    if(item.source&&$(item.source))t.after(button('Edit source: '+item.source,()=>{root.__qsPreflight?.reveal?.(item.source);}));
   }
  });words.append(protectedText);host.append(words);
  const additions=el('details','doc-editor-panel');additions.open=true;additions.append(el('summary','','New sections'));
  (variant(selected).blocks||[]).forEach(b=>{
   const card=el('div','doc-user-editor');card.append(button(b.removed?'Restore section':'Remove section',()=>{edit(selected,v=>v.blocks.find(x=>x.id===b.id).removed=!b.removed);refreshEditor();}));
   if(!b.removed){field(card,'Section heading',b.title,value=>edit(selected,v=>v.blocks.find(x=>x.id===b.id).title=value),false,300);if(b.kind!=='image')field(card,b.kind==='list'?'One bullet per line':'Paragraphs (blank line between)',b.body,value=>edit(selected,v=>v.blocks.find(x=>x.id===b.id).body=value));}additions.append(card);
  });
  for(const kind of ['text','list'])additions.append(button(kind==='text'?'+ Text section':'+ Bullet list',()=>{edit(selected,v=>{v.blocks||=[];v.blocks.push({id:uid(),kind,title:'New section',body:'Enter your text here.'});});refreshEditor();}));
  const upload=el('input');upload.type='file';upload.accept='image/png,image/jpeg,image/webp';upload.setAttribute('aria-label','Add a photograph section');
  upload.addEventListener('change',async()=>{const file=upload.files[0];if(!file)return;if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>1024*1024){status='Use a PNG, JPEG or WebP under 1 MB.';updateStatus();return;}
   const owner=root.Proposals.activeId(),pageId=selected;let data;try{data=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(file);});}catch{status='The photograph could not be read. Choose the file again.';updateStatus();return;}
   if(root.Proposals.activeId()!==owner||selected!==pageId)return;
   const image=new Image();image.src=data;try{await image.decode();if(image.naturalWidth*image.naturalHeight>20000000)throw new Error('Too many pixels');}catch{status='This image could not be decoded.';updateStatus();return;}
   if(root.Proposals.activeId()!==owner||selected!==pageId)return;
   edit(selected,v=>{v.blocks||=[];v.blocks.push({id:uid(),kind:'image',title:file.name.replace(/\.[^.]+$/,''),body:'',image:data,width:image.naturalWidth,height:image.naturalHeight});});refreshEditor();
  });additions.append(upload);host.append(additions);
  host.append(el('p','hint',sample.images.length+' existing photograph(s)/artwork kept unchanged. Use Page photographs or project uploads to replace originals.'));
 }
 function hasEdits(){return !!(customPages().length||Object.keys(store().pages).length);}
 function standaloneSystemPages(s){
  if(!root.AdditionalSystems?.enabled?.(s))return [];
  const isWp=s.systemTemplate==='weatherproof';
  return (root.Render?.PAGES||pageList()).filter(p=>{
   if(!belongs(p,'system')||config(p.id).excluded)return false;
   const a=ancestor(p.id);
   if(a==='pageRainwater')return Boolean(root.Rainwater?.enabled?.(s));
   if(isWp&&(a==='pageSystemOverview'||a==='pageSystemDetail'))return false;
   if(!isWp&&a==='pageSystemLeakproof')return false;
   return true;
  });
 }
 function standaloneSystemPowerPages(s){
  if(!root.AdditionalSystems?.enabled?.(s))return [];
  const isWp=s.systemTemplate==='weatherproof';
  return (root.Render?.PAGES||pageList()).filter(p=>{
   if(!belongs(p,'system-power')||config(p.id).excluded)return false;
   const a=ancestor(p.id);
   return isWp?a==='pageSystemLeakproof':a==='pageSystemOverview';
  });
 }
 function syncLeakproofSystemLabels(){
  const s=root.Render?.lastState||{};
  if(!root.AdditionalSystems?.enabled?.(s)||s.systemTemplate!=='weatherproof')return;
  const sysN=standaloneSystemPages(s).length,spN=standaloneSystemPowerPages(s).length;
  const select=$('pdfFormat');
  if(select){
   for(const opt of select.options){
    if(opt.value==='system'&&sysN)opt.textContent=opt.textContent.replace(/ · \d+ pages?$/,' · '+sysN+(sysN===1?' page':' pages'));
    if(opt.value==='system-power'&&spN)opt.textContent=opt.textContent.replace(/ · \d+ pages?$/,' · '+spN+(spN===1?' page':' pages'));
   }
  }
  const label=$('downloadLabel');
  if(label&&select?.value==='system'&&sysN)label.textContent='Download '+(root.AdditionalSystems.name(s)+(root.Rainwater?.enabled?.(s)?' + Rainwater harvesting':'')+' Report')+' ('+sysN+' '+(sysN===1?'Page':'Pages')+')';
  if(label&&select?.value==='system-power'&&spN)label.textContent='Download '+(root.AdditionalSystems.name(s)+(root.Rainwater?.enabled?.(s)?' + Rainwater harvesting':'')+' Power Proposal')+' ('+spN+' '+(spN===1?'Page':'Pages')+')';
  document.querySelectorAll('[data-export-format="system"]').forEach(b=>{if(sysN)b.textContent=b.textContent.replace(/ · \d+ pages?$/,' · '+sysN+(sysN===1?' page':' pages'));});
  document.querySelectorAll('[data-export-format="system-power"]').forEach(b=>{if(spN)b.textContent=b.textContent.replace(/ · \d+ pages?$/,' · '+spN+(spN===1?' page':' pages'));});
 }
 async function ensureJsPdfLoaded(){
  if(root.jspdf)return;
  await new Promise((resolve,reject)=>{
   const existing=document.querySelector('script[src*="jspdf.umd.min.js"]');
   if(existing){existing.addEventListener('load',()=>resolve(),{once:true});existing.addEventListener('error',()=>reject(new Error('PDF library could not be loaded.')),{once:true});return;}
   const sc=document.createElement('script');sc.src='assets/vendor/jspdf.umd.min.js';
   sc.onload=()=>resolve();sc.onerror=()=>reject(new Error('PDF library could not be loaded.'));document.head.appendChild(sc);
  });
 }
 async function exportDocument(format='full',statusCb=()=>{},options={}){
  if(busy)throw new Error('A document export is already running.');busy=true;let snapshot,power;
  try{
   await ensureJsPdfLoaded();
   root.Render.renderAll(root.QS_SHARE?root.Render.lastState:undefined);
   const signature=()=>JSON.stringify([root.Proposals?.activeId?.(),CONTENT,root.Render.lastState,root.__qsPageImages]),before=signature();
   const ensureUnchanged=()=>{if(signature()!==before)throw new Error('Quotation changed while preparing the PDF. Download again to capture the current proposal.');};
   await sourceReady;if(!sourceVerified)throw new Error('Could not verify static captions. Reload before issuing.');await document.fonts.ready;await root.Experience.whenReady();
   await Promise.all([...document.querySelectorAll('.preview-panel img,#sharePages img')].filter(i=>i.currentSrc||i.src).map(i=>i.decode().catch(()=>{})));
   ensureUnchanged();root.Render.renderAll(root.QS_SHARE?root.Render.lastState:undefined);
   let pending;do{pending=root.Experience.whenReady();await pending;}while(pending!==root.Experience.whenReady());ensureUnchanged();
   const savedState=JSON.parse(JSON.stringify(root.Render.lastState));
   if(format==='power'){power=powerDocument();snapshot=power;if(!power.children.length)throw new Error('Restore at least one Power page before exporting.');}
   else{
    const s=root.Render.lastState;let pages=root.Render.lastVisible;
    if(format==='bess'&&!root.Bess.enabled(s))throw new Error('Enable BESS first.');
    if(format.startsWith('system')&&!root.AdditionalSystems.enabled(s))throw new Error('Enable an additional system first.');
    if(format==='bess')pages=pages.filter(p=>belongs(p,'bess'));
    if(format==='system')pages=standaloneSystemPages(s);
    if(format==='system-power')pages=standaloneSystemPowerPages(s);
    if(!pages.length)throw new Error('Restore at least one page before exporting.');
    const sysBaseName=root.AdditionalSystems?.name?(root.AdditionalSystems.name(s)+(root.Rainwater?.enabled?.(s)?' + Rainwater harvesting':'')):'';
    const sysReportTitle=format==='system'&&sysBaseName?(sysBaseName+' Report'):format==='system-power'&&sysBaseName?(sysBaseName+' Power Proposal'):'';
    const standaloneHead=sysReportTitle?(sysReportTitle+' · '+(s.propRef||'')):'';
    snapshot=el('div','pdf-snapshot');snapshot.dataset.docAdded='true';
    pages.forEach(p=>{const src=$(p.id),copy=src.cloneNode(true);copy.style.transform='none';copy.querySelectorAll('img[data-print-src]').forEach(i=>{i.src=i.dataset.printSrc;i.removeAttribute('srcset');i.removeAttribute('sizes');});
     if(standaloneHead)copy.querySelectorAll('[data-head-ref]').forEach(n=>{n.textContent=standaloneHead;});
     copy.querySelectorAll('[data-head-ref],[data-foot-company],[data-foot-tagline]').forEach(n=>['data-head-ref','data-foot-company','data-foot-tagline'].forEach(a=>n.removeAttribute(a)));
     copy.querySelectorAll('[data-engineering-open]').forEach(btn=>{const a=el('a',btn.className.replace(/\bscreen-only\b/g,''));a.append(...[...btn.childNodes].map(n=>n.cloneNode(true)));const url=root.Render.requestFormUrl();if(url)a.href=url;btn.replaceWith(a);});
     const originals=src.querySelectorAll('canvas');copy.querySelectorAll('canvas').forEach((c,i)=>c.getContext('2d').drawImage(originals[i],0,0));snapshot.append(copy);});document.body.append(snapshot);
    snapshot.querySelectorAll('.leakproof-showcase-page').forEach(fitLeakproofPage); // a copy fits itself; see fitLeakproofPage
   }
   const relevant=format==='power'?powerErrors:layoutErrors;
   if(relevant.length&&!options.ignoreIssues)throw new Error(relevant.map(e=>e.message).join(' '));
   await Promise.all([...snapshot.querySelectorAll('img')].map(i=>Promise.race([i.decode(),new Promise((_,reject)=>setTimeout(()=>reject(new Error('An image did not load in time.')),20000))])));
   const pages=[...snapshot.children];
   if(format!=='power')pages.forEach((page,index)=>{const number=page.querySelector('.pf-right');if(number&&!number.hasAttribute('data-doc-edited'))number.textContent='Page '+(index+1)+' of '+pages.length;});
   const pdf=new root.jspdf.jsPDF({unit:'pt',format:'a4',compress:true}),w=pdf.internal.pageSize.getWidth(),h=pdf.internal.pageSize.getHeight();
   for(let i=0;i<pages.length;i++){
    const page=pages[i];if(!options.ignoreIssues&&page.scrollHeight>page.clientHeight+2)throw new Error('Content does not fit. Split the oversized section before exporting.');
    statusCb('Rendering page '+(i+1)+' of '+pages.length+'…');
    /* The same capture as the main exporter: the browser draws the page, so an
       edited document prints exactly as it is previewed. */
    const capture=root.Exporter?.capturePage
      ? await root.Exporter.capturePage(page,3)
      : {canvas:await root.html2canvas(page,{scale:3,useCORS:true,backgroundColor:'#fff',logging:false})};
    const canvas=capture.canvas;if(i)pdf.addPage();pdf.addImage(canvas.toDataURL('image/jpeg',.92),'JPEG',0,0,w,h,undefined,'FAST');
    const bounds=page.getBoundingClientRect();page.querySelectorAll('a[href]').forEach(a=>{const url=root.Render.safeHttpUrl(a.href),r=a.getBoundingClientRect();if(url&&r.width&&r.height)pdf.link((r.left-bounds.left)/bounds.width*w,(r.top-bounds.top)/bounds.height*h,r.width/bounds.width*w,r.height/bounds.height*h,{url});});
   }
   const savedSysBase=root.AdditionalSystems?.name?(root.AdditionalSystems.name(savedState)+(root.Rainwater?.enabled?.(savedState)?' + Rainwater harvesting':'')):'';
   const sysTitle=format==='system'&&savedSysBase?(savedSysBase+' Report'):format==='system-power'&&savedSysBase?(savedSysBase+' Power Proposal'):'';
   const docTitle=sysTitle?(sysTitle+' — '+(savedState.custName||'Customer')):('Solar Proposal — '+(savedState.custName||'Customer'));
   const sysPrefix=sysTitle?(sysTitle.replace(/[^a-z0-9_-]+/gi,'_')+'_'):'System_Report_';
   const docPrefix=format==='power'?'Power_Proposal_':format==='full'?'Proposal_':sysPrefix;
   pdf.setProperties({title:docTitle,author:savedState.companyName,creator:'Quotation Studio'});
   pdf.save(docPrefix+(savedState.custName||'Customer').replace(/[^a-z0-9]/gi,'_')+'.pdf');statusCb('Downloaded ✓ ('+pages.length+' pages)');
  }finally{snapshot?.remove();busy=false;}
 }
 let powerCountCache={key:'',count:powerPageCount()};
 function updateDocumentLabels(){
  const d=store(),powerCustom=customPages().filter(p=>p.format==='power'),powerKeys=new Set(powerCustom.map(p=>p.id)),powerConfigs=Object.entries(d.pages).filter(([id])=>isPowerBaseKey(id)||powerKeys.has(id));
  let count=powerPageCount();
  if(powerCustom.length||powerConfigs.length){const key=JSON.stringify([root.Render.lastState,powerConfigs,powerCustom]);if(key!==powerCountCache.key){const host=powerDocument();powerCountCache={key,count:host.children.length};host.remove();}count=powerCountCache.count;}
  const curS=root.Render.lastState||{},pages=root.Render.lastVisible||[],sysPages=standaloneSystemPages(curS),spPages=standaloneSystemPowerPages(curS),counts={full:pages.length,power:count,bess:pages.filter(p=>belongs(p,'bess')).length,system:sysPages.length,'system-power':spPages.length};
  const select=$('pdfFormat'),format=select?.value||'full';
  if(select){for(const option of select.options){const n=counts[option.value];if(option.value==='power')option.textContent='Power Proposal - '+n+'-page report';else if(option.value!=='full')option.textContent=option.textContent.replace(/ · \d+ pages?$/,' · '+n+(n===1?' page':' pages'));}}
  const label=$('downloadLabel');if(label)label.textContent=(format==='full'?'Generate & Download PDF':format==='power'?'Download Power Proposal':'Download report')+' ('+counts[format]+' Pages)';
  document.querySelectorAll('[data-export-format]').forEach(b=>{const n=counts[b.dataset.exportFormat];if(n!==undefined)b.textContent=b.textContent.replace(/ · \d+ pages?$/,' · '+n+(n===1?' page':' pages'));});
 }
 const legacyUpdateLabel=root.Exporter.updateLabel;
 root.Exporter.updateLabel=function(){legacyUpdateLabel.apply(this,arguments);if(hasEdits())updateDocumentLabels();else syncLeakproofSystemLabels();};
 let formatPreviewFrame=0,pendingPowerPosition=null;
 function powerPreviewScroller(panel=document.querySelector('.preview-panel')){
  /* A transformed A4 child can create a few pixels of phantom overflow while
     the window remains the real reader. Require meaningful panel overflow. */
  return panel&&panel.scrollHeight>panel.clientHeight+100?panel:document.scrollingElement;
 }
 function setPowerScroll(scroller,top){
  if(!scroller)return;
  const previous=scroller.style.scrollBehavior;
  scroller.style.scrollBehavior='auto';scroller.scrollTop=top;
  requestAnimationFrame(()=>{scroller.style.scrollBehavior=previous;});
 }
 function capturePowerPreviewPosition(){
  if($('pdfFormat')?.value!=='power')return;
  const panel=document.querySelector('.preview-panel'),host=$('studioPowerPreview');
  if(!panel||!host)return;
  const scroller=powerPreviewScroller(panel),anchor=scroller===panel?panel.getBoundingClientRect().top+140:140;
  const wraps=[...host.querySelectorAll(':scope > .power-preview-wrap')];
  let current=wraps[0]||null;
  for(const wrap of wraps)if(wrap.getBoundingClientRect().top<=anchor)current=wrap;
  const page=current?.querySelector(':scope > .page');
  pendingPowerPosition={scrollTop:scroller.scrollTop,pageId:page?.id||root.__qsLastPageId||'',pageKey:page?.dataset.docKey||page?.dataset.docOrigin||''};
 }
 function clearPowerPreview(){

  $('studioPowerPreview')?.remove();
  document.querySelector('.preview-panel')?.classList.remove('is-power-preview');
 }
 function syncFormatPreview(){
  const panel=document.querySelector('.preview-panel'),nav=$('pageNav'),power=$('pdfFormat')?.value==='power';
  if(!panel)return;
  const captured=pendingPowerPosition;
  pendingPowerPosition=null;
  const scroller=powerPreviewScroller(panel),scroll=captured?.scrollTop??scroller.scrollTop;
  const lastPageId=root.__qsLastPageId;
  /* Build a map of Power Proposal source page id -> title from Render.PAGES. */
  const powerSourceIds=['pageCover','pageSolution','pageTechSpec','pageScope','pageSavings','pageInvestment','pageWhyKtm','pageProjects','pageClosing'];
  const pageTitleMap={};
  (root.Render?.PAGES||[]).forEach(p=>{pageTitleMap[p.id]=p.title;});
  const customTitleMap=new Map(customPages().filter(p=>p.format==='power').map(p=>[p.id,p.title]));
  const powerTitle=(page,index)=>{
   const key=page.dataset.docKey||page.dataset.docOrigin||'';
   if(customTitleMap.has(key))return customTitleMap.get(key);
   const base=/^power(\d+)$/.exec(key),sourceId=page.dataset.sourcePage||(base&&powerSourceIds[Number(base[1])-1]);
   return (sourceId&&pageTitleMap[sourceId])||page.querySelector('.power-body>h2,.pg-body>h2')?.textContent?.trim()||'Power page '+(index+1);
  };
  clearPowerPreview();
  if(!power)return;
  /* Workspace preferences can restore Power during DOMContentLoaded, before
     the first quotation render has populated the source sheets. Wait for the
     normal qs:rendered signal instead of building from an empty boot frame. */
  if(!root.Render?.lastState||!document.querySelector('.studio-ready'))return;
  panel.classList.add('is-power-preview');
  const snapshot=hasEdits()?powerDocument():canonicalPower(root.Render.lastState),pages=[...snapshot.children].filter(page=>page.matches('.page'));
  snapshot.id='studioPowerPreview';snapshot.className='studio-power-inline';snapshot.removeAttribute('aria-hidden');
  const wraps=[];
  pages.forEach((page,index)=>{
   const key=page.dataset.docKey||page.dataset.docOrigin||'';
   const wrap=el('div','page-wrap power-preview-wrap');wrap.dataset.powerPage=String(index+1);wrap.dataset.powerKey=key;
   const pTitle=powerTitle(page,index);
   /* IDs describe the visible order, while data-doc-key keeps the authored page
      identity stable when a named custom page is inserted between base pages. */
   page.id='powerPage'+(index+1);
   wrap.append(el('div','page-label','Power Proposal · Page '+(index+1)+' of '+pages.length+' — '+pTitle),page);wraps.push(wrap);
  });
  snapshot.replaceChildren(...wraps);panel.append(snapshot);
  /* This canvas is itself a flex child. Chromium can otherwise shrink its
     box to the viewport while still painting overflowing A4 descendants,
     leaving later pages visible but impossible for the panel to scroll to. */
  snapshot.style.minHeight=Math.ceil(snapshot.scrollHeight)+'px';
  if(nav){
   nav.replaceChildren();
   wraps.forEach((wrap,index)=>{
   const pTitle=powerTitle(pages[index],index);
   const chip=el('button','nav-chip');chip.type='button';chip.innerHTML='<b>'+(index+1)+'</b> '+pTitle;chip.addEventListener('click',()=>{
    root.__qsLastPageId=pages[index].id;root.__qsSaveWorkspace?.();
    wrap.scrollIntoView({block:'start',behavior:'smooth'});
    nav.querySelectorAll('.nav-chip').forEach((item,i)=>item.classList.toggle('active',i===index));
   });nav.append(chip);});
  }
  const owner=root.Proposals?.activeId?.(),prefs=owner&&root.WorkspacePrefs?.read?.(owner);
  const retainedByKey=captured?.pageKey&&pages.find(page=>(page.dataset.docKey||page.dataset.docOrigin)===captured.pageKey);
  const retained=retainedByKey?.id||(/^powerPage\d+$/.test(captured?.pageId||'')&&snapshot.querySelector('#'+CSS.escape(captured.pageId))?captured.pageId:'');
  const previous=!captured&&lastPageId&&snapshot.querySelector('#'+CSS.escape(lastPageId))?lastPageId:'';
  const wanted=retained||previous||(/^powerPage\d+$/.test(prefs?.pageId||'')&&snapshot.querySelector('#'+CSS.escape(prefs.pageId))?prefs.pageId:pages[0]?.id);
  const restore=()=>{
   const page=wanted&&snapshot.querySelector('#'+CSS.escape(wanted)),wrap=page?.closest('.power-preview-wrap');
   /* Edited Power sheets retain identical dimensions, so the pre-render scroll
      coordinate is the most exact restoration (including position within page). */
   if(captured)setPowerScroll(scroller,captured.scrollTop);
   else if(wrap)wrap.scrollIntoView({block:'start',behavior:'instant'});
   else setPowerScroll(scroller,scroll);
   if(wanted)root.__qsLastPageId=wanted;
  };
  setPowerScroll(scroller,scroll);restore();
  requestAnimationFrame(()=>{restore();requestAnimationFrame(restore);});
 }
 function queueFormatPreview(){cancelAnimationFrame(formatPreviewFrame);formatPreviewFrame=requestAnimationFrame(syncFormatPreview);}
 document.addEventListener('change',event=>{if(event.target.id==='pdfFormat'){
  if(hasEdits())updateDocumentLabels();else syncLeakproofSystemLabels();
  if(event.target.value==='power')queueFormatPreview();else {clearPowerPreview();root.Render.renderAll();}
 }});
 document.addEventListener('qs:rendered',()=>{if($('pdfFormat')?.value==='power')queueFormatPreview();});
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',queueFormatPreview,{once:true});else queueFormatPreview();
 function reviewExport(issues){
  return new Promise(resolve=>{
   const dialog=el('dialog','doc-export-review');dialog.id='docExportReview';const blocking=issues.blocking||[],advisory=issues.advisory||[];
   const title=el('h2','',blocking.length?'Fix these issues before downloading':'Review before downloading');title.id='docExportReviewTitle';dialog.setAttribute('aria-labelledby',title.id);dialog.append(title);
   const list=el('ul');for(const issue of [...blocking,...advisory])list.append(el('li','',issue.message));dialog.append(list);
   const actions=el('div','doc-editor-toolbar');const settle=decision=>{dialog.remove();resolve(decision);};
   if(blocking.length){
     actions.append(button('Fix the first issue',()=>{settle('no');root.__qsPreflight?.reveal?.(blocking[0].id||'advancedPanel');}));
     actions.append(button('Auto Fix',()=>settle('autofix')));
     actions.append(button('Download with issues',()=>settle('issues')));
   } else {
     actions.append(button('Download anyway',()=>settle('yes')));
     actions.append(button('Auto Fix',()=>settle('autofix')));
     actions.append(button('Download with issues',()=>settle('issues')));
   }
   actions.append(button('Close',()=>settle('no')));dialog.append(actions);dialog.addEventListener('cancel',e=>{e.preventDefault();settle('no');});document.body.append(dialog);
   try{dialog.showModal();}catch{settle(!blocking.length&&root.confirm(title.textContent+'\n\n'+advisory.map(i=>i.message).join('\n'))?'yes':'no');}
  });
 }
 const legacyExport=root.Exporter.exportPdf;
 root.Exporter.exportPdf=function(callback,options){
  const fmt=options?.format||'full';
  const s=root.Render?.lastState||{};
  const leakproofSystemExport=(fmt==='system'||fmt==='system-power')&&Boolean(root.AdditionalSystems?.enabled?.(s)&&s.systemTemplate==='weatherproof');
  return (hasEdits()||leakproofSystemExport)?exportDocument(fmt,callback):legacyExport.apply(this,arguments);
 };
 function boot(){
  syncCoverPreparer();
  syncCoverSystemType();
  const panel=$('advancedPanel');if(panel){
   const host=el('section','document-studio');host.id='documentStudio';
   const legacy=el('details','doc-editor-panel');legacy.append(el('summary','','Template wording & project photographs'),$('advContainer'));panel.append(host,legacy);
   if(panel.open)buildEditor();
   panel.addEventListener('toggle',()=>{if(panel.open&&!host.childElementCount)buildEditor();else if(panel.open)buildEditor();});
  }
  const preflight=root.__qsPreflight;if(preflight){for(const name of ['run','issues']){const original=preflight[name];preflight[name]=function(...args){const value=original.apply(preflight,args),errors=$('pdfFormat')?.value==='power'?powerErrors:layoutErrors;return {...value,blocking:[...(value.blocking||[]),...errors.map(e=>({id:'advancedPanel',message:e.message}))]};};}}
  let gatePending=false;
  document.addEventListener('click',async event=>{
   if(!hasEdits())return;const button=event.target.closest('#downloadBtn,[data-export-format]');if(!button)return;
   event.preventDefault();event.stopImmediatePropagation();if(busy||gatePending)return;gatePending=true;
   try{
    const format=button.dataset.exportFormat||$('pdfFormat')?.value||'full';if(format==='power')powerDocument().remove();
    let decision='yes';
    let issues=root.__qsPreflight?.run?.()||{};
    while(issues.blocking?.length||issues.advisory?.length){
      const d=await reviewExport(issues);
      if(d==='no')return;
      if(d==='issues'){decision='issues';break;}
      if(d==='yes')break;
      if(d==='autofix'){try{root.__qsPreflight?.autoFix?.();}catch(e){} issues=root.__qsPreflight?.run?.()||{}; continue;}
    }
    root.__qsSaveNow?.();button.disabled=true;button.classList.add('busy');
    await exportDocument(format,m=>{if($('statusMsg'))$('statusMsg').textContent=m;}, decision==='issues'?{ignoreIssues:true}:undefined);
   }catch(e){status=e.message;updateStatus();if($('statusMsg'))$('statusMsg').textContent=e.message;}
   finally{button.disabled=false;button.classList.remove('busy');gatePending=false;}
  },true);
 }
 document.addEventListener('DOMContentLoaded',boot);
 function setText(id,key,value){const item=ensureSample(id)?.texts.find(t=>t.key===key);if(!item||item.locked)throw new Error('Live/calculated output is protected. Use the original quotation input.');if(typeof value!=='string'||value.length>20000)throw new Error('Use up to 20,000 characters per text entry.');edit(id,v=>{v.texts||={};v.texts[key]={from:item.from,value};});}
 function addTextBlock(id,title,body,kind='text'){if(!['text','list'].includes(kind)||typeof body!=='string'||body.length>100000)throw new Error('Use text/list sections up to 100,000 characters.');const blockId=uid();edit(id,v=>{v.blocks||=[];v.blocks.push({id:blockId,title:String(title).slice(0,300),body,kind});});return blockId;}
 function searchEntries(){
  ensureAllSamples();
  const result=[];
  for(const [pageId,sample] of samples){
   if(pageId.startsWith('power'))continue;
   const page=pageList().find(p=>p.id===pageId);if(!page)continue;
   const visibleIndex=(root.Render.lastVisible||[]).findIndex(p=>p.id===pageId);
   const pageLabel=visibleIndex>=0?'Page '+(visibleIndex+1):'Optional page';
   for(const t of sample.texts){
    if(t.locked)continue;
    result.push({
     label:t.label,pageLabel,pageId,
     section:pageLabel+' · '+page.title+' › Page text',
     activate(){report='full';selected=pageId;$('advancedPanel').open=true;buildEditor();const row=[...$('documentStudio').querySelectorAll('[data-doc-text-key]')].find(e=>e.dataset.docTextKey===t.key);if(row){row.closest('details').open=true;row.scrollIntoView({block:'center'});row.querySelector('textarea').focus({preventScroll:true});}}
    });
   }
  }
  // Repeated wording on the same page remains unambiguous in the result list.
  const groups=new Map();
  result.forEach(item=>{const key=item.pageId+'|'+item.label.trim().toLocaleLowerCase();if(!groups.has(key))groups.set(key,[]);groups.get(key).push(item);});
  groups.forEach(items=>{if(items.length>1)items.forEach((item,index)=>{item.section+=' · Text '+(index+1)+' of '+items.length;});});
  return result;
 }
 const loadedImages=new Set();let imageFrame=0;
 document.addEventListener('load',event=>{const image=event.target;if(!hasEdits()||!image.matches?.('.preview-panel img,#sharePages img')||!image.complete||!image.naturalWidth||loadedImages.has(image.currentSrc||image.src))return;loadedImages.add(image.currentSrc||image.src);cancelAnimationFrame(imageFrame);imageFrame=requestAnimationFrame(()=>root.Render.renderAll(root.QS_SHARE?root.Render.lastState:undefined));},true);
 // Read-only presentation metadata for the builder review centre. Counts use
 // the same scoped variants, visibility and pagination as the document editor.
 function overview(format='full'){
  const state=root.Render.lastState||{},power=format==='power';
  let host,rendered,titles=new Map();
  if(power){
   const canonical=canonicalPower(state);
   try{[...canonical.children].forEach((p,i)=>titles.set('power'+(i+1),p.querySelector('h1')?.textContent||'Power '+(i+1)));}finally{canonical.remove();}
   host=powerDocument();rendered=[...host.children].map((p,i)=>({id:p.dataset.docKey||p.dataset.docOrigin+'-continuation-'+i,origin:p.dataset.docOrigin||p.dataset.docKey,number:i+1,continuation:!!p.dataset.docOrigin}));
  }else rendered=(root.Render.lastVisible||[]).filter(p=>belongs(p,format)).map((p,i)=>({id:p.id,origin:p.id.replace(/-continuation-\d+$/,''),number:i+1,continuation:/-continuation-\d+$/.test(p.id)}));
  try{
   const pages=power?[...Array.from({length:powerPageCount()},(_,i)=>({id:'power'+(i+1),title:titles.get('power'+(i+1))})),...customPages().filter(p=>p.format==='power')]:pageList().filter(p=>belongs(p,format));
   const rows=pages.map(p=>{
    const v=variant(p.id),excluded=!!config(p.id).excluded,enabled=power||sourceEnabled(p.id,state);
    const renderedPages=rendered.filter(r=>r.origin===p.id);
    return {id:p.id,title:p.title,excluded,enabled,included:renderedPages.length>0,custom:customPages().some(c=>c.id===p.id),
     textOverrides:Object.keys(v.texts).length,removedBlocks:v.hidden.length,addedBlocks:v.blocks.length,
     edited:!!(Object.keys(v.texts).length||v.hidden.length||v.blocks.length),
     pages:renderedPages};
   });
   return {format,total:rendered.length,rows,errors:(power?powerErrors:layoutErrors).map(e=>({message:e.message}))};
  }finally{host?.remove();}
 }
 function openEditor(id,format='full'){
  const panel=$('advancedPanel');if(!panel||!$('documentStudio'))return false;
  const source=String(id).replace(/-continuation-\d+$/,'');
  const valid=format==='power'?isPowerBaseKey(source)||customPages().some(p=>p.id===source&&p.format==='power'):pageList().some(p=>p.id===source);
  if(!valid)return false;
  report=format==='power'?'power':'full';selected=source;
  root.__qsPreflight?.reveal?.('advancedPanel');panel.open=true;buildEditor();
  const picker=$('documentStudio').querySelector('[aria-label="Page to edit"]');picker?.scrollIntoView({block:'center',behavior:'instant'});picker?.focus({preventScroll:true});return true;
 }
 root.DocumentStudio={overview,openEditor,searchEntries,powerDocument,inventory:id=>ensureSample(id),setText,addTextBlock,hideBlock:(id,key)=>edit(id,v=>{v.hidden=[...new Set([...(v.hidden||[]),key])];}),excludePage:(id,excluded)=>edit(id,(v,c)=>{c.excluded=!!excluded;}),exportPdf:exportDocument,refresh:refreshEditor,hasEdits,scan,store,errors:format=>(format==='power'?powerErrors:layoutErrors).slice(),restorePage:id=>edit(id,(v,c)=>{c.excluded=false;c.variants={};}),detectSystemType:detectCoverSystemType,resolveSystemType:resolveCoverSystemType};
})(window);
