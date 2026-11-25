'use strict';
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const pkg=require('@sparticuz/chromium'),bundle=pkg.default||pkg;
(async()=>{
 const browser=await chromium.launch({executablePath:await bundle.executablePath(),args:bundle.args.filter(x=>x!=='--single-process'),headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1100}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const base=process.env.QA_BASE||'http://127.0.0.1:8080';
  await page.goto(base+'/quotation.html');
  await page.waitForFunction(()=>window.Render?.lastState);
  await page.evaluate(()=>document.fonts.ready);
   const result=await page.evaluate(async()=>{
   StateStore.applyForm({...StateStore.DEFAULTS,custName:'Compact QA',propRef:'QA-COMPACT',capacity:'12.5',moduleWattage:'620',tariff:'8.75'});
   Render.renderAll();
   Render.renderAll();
   const state=JSON.stringify(Render.lastState),finance=JSON.stringify(Finance.compute(Render.lastState));
   const digest=node=>node.nodeType===1?['e',node.tagName,[...node.attributes].map(a=>[a.name,a.value]).sort((a,b)=>a[0].localeCompare(b[0])),[...node.childNodes].map(digest)]:node.nodeType===3?['t',node.nodeValue]:['n',node.nodeType];
   const pagesBefore=JSON.stringify([...document.querySelectorAll('.preview-panel .page')].map(digest));
   const techSource=document.getElementById('pageTechSpec');techSource.classList.add('is-lead-trim');
   const host=Experience.buildPowerPages(Render.lastState);
   techSource.classList.remove('is-lead-trim');
   await Promise.all([...host.querySelectorAll('img')].map(img=>img.decode().catch(()=>{})));
   const pages=[...host.querySelectorAll(':scope > .power-page')];
   const sourceOrder=['pageCover','pageSolution','pageTechSpec','pageScope','pageSavings','pageInvestment','pageWhyKtm','pageProjects','pageClosing'];
   const parity=pages.map((copy,i)=>{
    const source=document.getElementById(sourceOrder[i]);
    const body=source.querySelector('.pg-body'),copyBody=copy.querySelector('.pg-body');
    const footer=copy.querySelector('.pg-foot'),sourceHead=source.querySelector('.pg-head'),copyHead=copy.querySelector('.pg-head');
    const originalStructure=i===0
      ? source.querySelector('.ktm-cover').innerHTML===copy.querySelector('.ktm-cover').innerHTML
      : i===3
        ? copy.classList.contains('power-scope-warranty')&&['TURNKEY EPC SCOPE','WARRANTY COVERAGE','FROM ORDER TO HANDOVER','BEFORE WE HAND OVER','structurally adequate roof','internet/service access may be needed'].every(t=>copy.textContent.includes(t))
        : i===8
          ? ['.closing-hero','.closing-card','.closing-invitation','.closing-wave'].every(sel=>source.querySelector(sel)?.outerHTML===copy.querySelector(sel)?.outerHTML)
          : body?.innerHTML===copyBody?.innerHTML;
    return {source:copy.dataset.sourcePage,index:copy.dataset.powerIndex,originalStructure,
      number:footer?.querySelector('.pf-right')?.textContent.trim()||null,
      header:!!copy.querySelector('.pg-head .pg-logo img'),footerOK:!!footer?.querySelector('.pf-mid'),
      sourceWidth:source.offsetWidth,copyWidth:copy.offsetWidth,
      sourceHead:sourceHead?.offsetHeight||0,copyHead:copyHead?.offsetHeight||0};
   });
   const footGaps=pages.map(p=>{const foot=p.querySelector(':scope > footer');if(!foot)return null;const body=p.querySelector('.pg-body')||p,content=[...body.querySelectorAll('*')].filter(n=>n.getClientRects().length&&!n.matches('style,script')&&!n.closest('footer'));const bottom=Math.max(...content.map(n=>n.getBoundingClientRect().bottom));return foot.getBoundingClientRect().top-bottom;});
   const third=pages[2],sourceSpec=document.getElementById('pageTechSpec');
   const p2=pages[1],p2Vals=p2.querySelector('.pv2-values-wrap'),p2Foot=p2.querySelector(':scope > footer');
   const p2Scale=p2.getBoundingClientRect().height/p2.offsetHeight||1;
   p2.classList.add('pv2-fit-1','pv2-fit-2');
   const p2Fit2FooterGap=(p2Foot.getBoundingClientRect().top-p2Vals.getBoundingClientRect().bottom)/p2Scale;
   const p2Fit2ValsBottom=(p2Vals.getBoundingClientRect().bottom-p2.getBoundingClientRect().top)/p2Scale;
   p2.classList.remove('pv2-fit-1','pv2-fit-2');
   const eyebrow=third.querySelector('#v_tsGroupsLabel');
   const eyebrowStyle=eyebrow?getComputedStyle(eyebrow):null;
   const output={count:pages.length,sourceOrder,parity,footGaps,
    exactSpec:third.querySelector('.pg-body').innerHTML===sourceSpec.querySelector('.pg-body').innerHTML,
    p2Fit2ValsBottom,
    p2Fit2FooterGap,
    p2FitClasses:[...p2.classList].filter(c=>c.startsWith('pv2-fit-')),
    specEyebrowIntact:!!eyebrow&&eyebrow.querySelectorAll('em').length===2&&eyebrowStyle.textTransform==='none'&&!eyebrow.textContent.includes('DETAILED SPECIFICATION'),
    specIntroSurvivesTightFit:(()=>{third.classList.add('pv2-fit-4');const visible=['.v_tsHeading','.v_tsSub','.v_tsPara'].every(sel=>{const n=third.querySelector(sel);return n&&getComputedStyle(n).display!=='none'&&n.getClientRects().length>0;});third.classList.remove('pv2-fit-4');return visible;})(),
    specIntroRestored:!third.classList.contains('is-lead-trim')&&['.v_tsHeading','.v_tsSub','.v_tsPara'].every(sel=>{const n=third.querySelector(sel);return n&&getComputedStyle(n).display!=='none'&&n.getClientRects().length>0;}),
    specCards:third.querySelectorAll('.pv2-card').length,
    investment:pages[5].textContent.includes(Finance.fmtINR(Finance.compute(Render.lastState).netInvestment)),
    savings:pages[4].textContent.includes('₹'),
    scopeLayout:(()=>{const p=pages[3],sections=[...p.querySelectorAll('.sw-section')],aside=p.querySelector('.proposal-value-footer'),foot=p.querySelector(':scope>footer'),body=p.querySelector('.pg-body'),bottom=Math.max(...[...body.querySelectorAll('*')].filter(n=>n.getClientRects().length&&!n.matches('style,script')).map(n=>n.getBoundingClientRect().bottom));return {sections:sections.length,ordered:sections.slice(1).every((s,i)=>sections[i].getBoundingClientRect().bottom<=s.getBoundingClientRect().top),footerGap:foot.getBoundingClientRect().top-bottom,noRepeatedBand:!aside,qualityChecks:p.querySelectorAll('.sw-quality-card').length,valueIcons:p.querySelectorAll('.sw-value-item').length,overflow:p.scrollWidth<=p.clientWidth};})(),
    numbers:pages.map(p=>p.querySelector('.pf-right')?.textContent.trim()||null),
    aliases:host.querySelector('style[data-power-source-aliases]')?.textContent.includes('data-source-page'),
    unchanged:state===JSON.stringify(Render.lastState)&&finance===JSON.stringify(Finance.compute(Render.lastState))&&pagesBefore===JSON.stringify([...document.querySelectorAll('.preview-panel .page')].map(digest))};
   host.remove();
   StateStore.applyForm({...StateStore.DEFAULTS,custName:'Sambhaji Gawade',propRef:'KTM/2026/Solar/059',capacity:'3.3',moduleMake:'Renew Power',moduleTech:'N-Type TOPCon',moduleWattage:'550',inverterMake:'Growatt',inverterModel:'MIN 3000TL-X',inverterKw:'3',siteGeoName:'Dhanore, Barshitakli, Akola District, Maharashtra, India',siteGeoLat:'20.40',siteGeoLng:'77.15',nasaGhi:'1862.59',nasaWindowStart:'2025-11-01',nasaWindowEnd:'2026-10-31',nasaWind:'3.6'});
   Render.renderAll();
   const nasaHost=Experience.buildPowerPages(Render.lastState);
   const np2=nasaHost.querySelector('#powerPage2'),np3=nasaHost.querySelector('#powerPage3');
   const nNote=np3.querySelector('.note-box'),nFoot=np3.querySelector(':scope > footer');
   const np3Scale=np3.getBoundingClientRect().height/np3.offsetHeight||1;
   const baselineSolClasses=[...document.getElementById('pageSolution').classList].filter(c=>c.startsWith('pv2-fit-'));
   const baselineTechClasses=[...document.getElementById('pageTechSpec').classList].filter(c=>c.startsWith('pv2-fit-'));
   output.nasa={
    p2FitClasses:[...np2.classList].filter(c=>c.startsWith('pv2-fit-')),
    p3FitClasses:[...np3.classList].filter(c=>c.startsWith('pv2-fit-')),
    p3EyebrowIntact:np3.querySelectorAll('#v_tsGroupsLabel em').length===2&&getComputedStyle(np3.querySelector('#v_tsGroupsLabel')).textTransform==='none',
    p3NoteFooterGap:(nFoot.getBoundingClientRect().top-nNote.getBoundingClientRect().bottom)/np3Scale,
    p3HasFit5:np3.classList.contains('pv2-fit-5'),
    overflow:(window.__qsPageOverflow||[]).slice()
   };
   nasaHost.remove();
   const previewPanel=document.querySelector('.preview-panel');
   const closingPage=document.getElementById('pageClosing');
   const prevPanelScroll=previewPanel?previewPanel.scrollTop:0;
   const prevWinScroll=window.scrollY;
   if(closingPage){
    closingPage.scrollIntoView({block:'center'});
    if(previewPanel&&previewPanel.scrollHeight>previewPanel.clientHeight)previewPanel.scrollTop=previewPanel.scrollHeight;
   }
   Render.renderAll();
   const preflightOverflow=Render.fitPages();
   const scrolledHost=Experience.buildPowerPages(Render.lastState);
   const sp2=scrolledHost.querySelector('#powerPage2'),sp3=scrolledHost.querySelector('#powerPage3');
   output.scrolled={
    solTop:document.getElementById('pageSolution').getBoundingClientRect().top,
    techTop:document.getElementById('pageTechSpec').getBoundingClientRect().top,
    solFitClasses:[...document.getElementById('pageSolution').classList].filter(c=>c.startsWith('pv2-fit-')),
    techFitClasses:[...document.getElementById('pageTechSpec').classList].filter(c=>c.startsWith('pv2-fit-')),
    techLegacyClasses:['is-tight-spec','is-tighter-spec','is-lead-trim','is-diagram-spec','is-diagram-tighter','is-diagram-tiny','is-diagram-min','is-table-min'].filter(c=>document.getElementById('pageTechSpec').classList.contains(c)||sp3.classList.contains(c)),
    p2FitClasses:[...sp2.classList].filter(c=>c.startsWith('pv2-fit-')),
    p3FitClasses:[...sp3.classList].filter(c=>c.startsWith('pv2-fit-')),
    baselineSolClasses,
    baselineTechClasses,
    preflightOverflow:(preflightOverflow||[]).slice()
   };
   scrolledHost.remove();
   const solWrap=document.getElementById('pageSolution').closest('.page-wrap');
   const techWrap=document.getElementById('pageTechSpec').closest('.page-wrap');
   if(solWrap&&techWrap){
    solWrap.style.display='none';techWrap.style.display='none';
    Render.renderAll();
    const hiddenHost=Experience.buildPowerPages(Render.lastState);
    const hp2=hiddenHost.querySelector('#powerPage2'),hp3=hiddenHost.querySelector('#powerPage3');
    output.hiddenBuild={
     p2FitClasses:[...hp2.classList].filter(c=>c.startsWith('pv2-fit-')),
     p3FitClasses:[...hp3.classList].filter(c=>c.startsWith('pv2-fit-'))
    };
    hiddenHost.remove();
    solWrap.style.display='';techWrap.style.display='';
    Render.renderAll();
   }
   if(previewPanel)previewPanel.scrollTop=prevPanelScroll;
   window.scrollTo(0,prevWinScroll);
   if (window.DocumentStudio) {
    const invSol = DocumentStudio.inventory('pageSolution');
    const solSub = invSol && invSol.texts.find(t => !t.locked && t.node.parentElement && t.node.parentElement.id === 'v_soSub');
    if (!solSub) throw new Error('pageSolution subheading missing in DocumentStudio inventory');
    DocumentStudio.setText('pageSolution', solSub.key, 'Custom engineered rooftop solar for Sambhaji Gawade.');
    const invSpec = DocumentStudio.inventory('pageTechSpec');
    const specCardText = invSpec && invSpec.texts.filter(t => !t.locked && t.node.parentElement && t.node.parentElement.closest('.pv2-spec'));
    const pSol = document.getElementById('pageSolution'), pSpec = document.getElementById('pageTechSpec');
    const solRect = pSol.getBoundingClientRect(), solVals = pSol.querySelector('.pv2-values-wrap').getBoundingClientRect();
    const solScale = solRect.height / pSol.offsetHeight || 1;
    output.docStudio = {
     solValsBottom: (solVals.bottom - solRect.top) / solScale,
     solHasDocFlow: pSol.classList.contains('doc-flow'),
     specCards: pSpec.querySelectorAll('.pv2-card').length,
     specEyebrowEm: pSpec.querySelectorAll('#v_tsGroupsLabel em').length,
     specCardEditableCount: specCardText ? specCardText.length : 0
    };
    DocumentStudio.restorePage('pageSolution');
   }
   return output;
  });
  assert.equal(result.count,9);
  assert.deepEqual(result.parity.map(p=>p.source),result.sourceOrder);
  assert.deepEqual(result.parity.map(p=>p.index),['1','2','3','4','5','6','7','8','9']);
  assert(result.parity.every((p,i)=>p.originalStructure&&p.index===String(i+1)&&(i===0?!p.header&&!p.footerOK&&p.number===null:i===8?!p.header&&p.footerOK&&p.number==='Page 9 of 9':p.header&&p.footerOK&&p.number===`Page ${i+1} of 9`)),'selected sheets preserve their native page artwork/chrome and only running pages are renumbered: '+JSON.stringify(result.parity));
  assert(result.parity.every(p=>p.sourceWidth===p.copyWidth&&p.sourceHead===p.copyHead),'A4 sheet and chrome geometry stays identical');
  assert(result.footGaps[0]===null&&result.footGaps.slice(1).every(g=>g>=3),'all selected Detailed Proposal sheets clear their footer: '+JSON.stringify(result.footGaps));
  assert(result.exactSpec&&result.specCards>=1&&result.specEyebrowIntact&&result.specIntroSurvivesTightFit&&result.specIntroRestored,'page 3 keeps its original technical sheet, sentence-case highlighted eyebrow across re-renders, and full heading intro');
  assert(result.p2FitClasses.length===0&&result.p2Fit2ValsBottom>=1060&&result.p2Fit2FooterGap>=3,'page 2 value bar stays footer-anchored even under pv2-fit-2: '+JSON.stringify({p2FitClasses:result.p2FitClasses,p2Fit2ValsBottom:result.p2Fit2ValsBottom,p2Fit2FooterGap:result.p2Fit2FooterGap}));
  assert(result.nasa.p2FitClasses.length===0&&result.nasa.p3EyebrowIntact&&!result.nasa.p3HasFit5&&result.nasa.p3NoteFooterGap>=6&&result.nasa.p3NoteFooterGap<=45&&!result.nasa.overflow.includes('pageSolution')&&!result.nasa.overflow.includes('pageTechSpec'),'NASA site-data quote fits cleanly on page 2 and page 3 without cascading to pv2-fit-5 or leaving a trailing void: '+JSON.stringify(result.nasa));
  assert(result.scrolled.solTop<0&&result.scrolled.techTop<0&&JSON.stringify(result.scrolled.solFitClasses)===JSON.stringify(result.scrolled.baselineSolClasses)&&JSON.stringify(result.scrolled.techFitClasses)===JSON.stringify(result.scrolled.baselineTechClasses)&&JSON.stringify(result.scrolled.p2FitClasses)===JSON.stringify(result.scrolled.baselineSolClasses)&&JSON.stringify(result.scrolled.p3FitClasses)===JSON.stringify(result.scrolled.baselineTechClasses)&&result.scrolled.techLegacyClasses.length===0&&!result.scrolled.preflightOverflow.includes('pageSolution')&&!result.scrolled.preflightOverflow.includes('pageTechSpec'),'scrolled-offscreen pages keep identical fit classes without Render.fitPages table pollution or false overflow: '+JSON.stringify(result.scrolled));
  if(result.hiddenBuild){
   assert(JSON.stringify(result.hiddenBuild.p2FitClasses)===JSON.stringify(result.scrolled.baselineSolClasses)&&JSON.stringify(result.hiddenBuild.p3FitClasses)===JSON.stringify(result.scrolled.baselineTechClasses),'Power Proposal clones fit cleanly even if source wraps were display:none during renderAll: '+JSON.stringify(result.hiddenBuild));
  }
  assert(result.scopeLayout.sections===4&&result.scopeLayout.ordered&&result.scopeLayout.footerGap>=8&&result.scopeLayout.noRepeatedBand&&result.scopeLayout.qualityChecks===4&&result.scopeLayout.valueIcons===4&&result.scopeLayout.overflow,'page 4 uses one clear pre-handover section with four checks, four unique footer icons, balanced spacing and footer clearance: '+JSON.stringify(result.scopeLayout));
  assert(result.investment&&result.savings,'saved quote values stay in the compact report');
  assert(result.numbers[0]===null&&result.numbers.slice(1).every((n,i)=>n===`Page ${i+2} of 9`));
  assert(result.aliases,'source-ID design rules are carried into the snapshot');
  assert(result.unchanged,'building the compact extract does not mutate the saved proposal');
  if (result.docStudio) {
   assert(!result.docStudio.solHasDocFlow && result.docStudio.solValsBottom >= 1070 && result.docStudio.specCards === 4 && result.docStudio.specEyebrowEm === 2 && result.docStudio.specCardEditableCount > 5,
    'DocumentStudio edits on pageSolution/pageTechSpec preserve ProposalV2 cards, eyebrow highlights, and footer-anchored value bar: ' + JSON.stringify(result.docStudio));
  }
  assert.deepEqual(errors,[]);
  console.log('PASS: nine-page source order, combined scope/warranty sheet, vertical preview/export, exact page-3 body, shared numbered chrome, saved figures, no mutation.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
