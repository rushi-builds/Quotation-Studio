/* Optional page-specific value footers: never move or shrink proposal content. */
'use strict';
(function(root){
 const definitions={
  pageExec:{contentKey:'exec',items:[['target','System overview'],['sun','Generation basis'],['chart','Project summary'],['doc','Defined scope']]},
  pageOptions:{items:[['doc','Like-for-like scope'],['coins','Transparent comparison'],['target','Informed choice'],['shield','Scope alignment']]},
  pageSolution:{items:[['target','Site-fit design'],['gear','Specified equipment'],['shield','Design basis'],['check','Planned handover']]},
  pageTechSpec:{items:[['doc','Datasheet\nRatings'],['gear','Certified\nComponents'],['shield','Structure\nGuarantee'],['check','IS-Code\nCompliance']]},
  pageSavings:{items:[['sun','Generation estimate'],['rupee','Energy-value basis'],['chart','Long-term view'],['leaf','Clean energy']]},
  pageInvestment:{items:[['doc','Itemised scope'],['coins','Cost clarity'],['payment','Defined milestones'],['target','Agreed inclusions']]},
  pageFinance:{items:[['chart','Stated assumptions'],['coins','Finance illustration'],['doc','Informed decisions'],['target','Scenario basis']]},
  pageProjects:{items:[['target','Site context'],['doc','Project scope'],['leaf','Practical application'],['gear','Installation approach']]},
  pageAbout:{items:[['users','People first'],['target','Thoughtful planning'],['leaf','Responsible energy'],['shield','Clear communication']]},
  pageWhySolar:{items:[['sun','Clean generation'],['rupee','Energy value'],['leaf','Lower emissions'],['gear','Roof utilisation']]},
  pageScope:{items:[['doc','Defined scope'],['gear','Careful installation'],['check','Clear handover'],['users','Agreed responsibilities']]},
  pageQuality:{items:[['shield','Safe practices'],['wrench','Neat workmanship'],['check','Careful checks'],['doc','Documented checks']]},
  pageWhyKtm:{items:[['users','Personal attention'],['target','Practical expertise'],['leaf','Long-term thinking'],['check','Clear guidance']]},
  pageWarranty:{items:[['shield','OEM warranties'],['wrench','Workmanship terms'],['doc','Clear support scope'],['check','Handover guidance']]},
  /* The leak-proof roof page (drawn by document-studio.js). Its lower half leaves room for this row. */
  pageSystemLeakproof:{items:[['dryspace','Dry space below'],['sealjoint','Sealed joints'],['drainpipe','Guided drainage'],['watertest','Water-tested handover']]},
  pageTerms:{items:[['leaf','Reliable\nSolutions'],['users','Experienced\nTeam'],['shield','Quality\nExecution'],['chart','Long-Term\nValue']]}
 };
 for(const def of Object.values(definitions))def.items=def.items.map(([icon,label])=>[icon,label.includes('\n')?label:label.replace(/ (\S+)$/,'\n$1')]);
 const palettes=['warm','sage','lavender','blue'];
 const visible=n=>(!n.hidden)&&!!(n.getClientRects().length&&getComputedStyle(n).visibility!=='hidden');
 function maxDescendantBottom(roots,topPx,scale){
  let maxBottom=0;
  for(const rootNode of roots){
   const nodes=[rootNode,...rootNode.querySelectorAll('*')];
   for(const n of nodes){
    if(n.hidden)continue;
    const r=n.getBoundingClientRect();
    if(!r.width&&!r.height&&!n.getClientRects().length)continue;
    const b=(r.bottom-topPx)/scale;
    if(b<=maxBottom)continue;
    if(getComputedStyle(n).visibility!=='hidden')maxBottom=b;
   }
  }
  return maxBottom;
 }
 function sync(){
  if(!root.Render?.lastState||!root.ProposalMarks)return;
  /* Pages 5 and 6 have their own layout (proposal-v2.js), which draws its own
     system overview, specification cards, heading accent and value row. It is
     loaded on every page that loads this file, so there is no fallback path. */
  const entries=[];
  for(const [id,def] of Object.entries(definitions)){
   if(root.ProposalV2&&(id==='pageSolution'||id==='pageTechSpec'))continue;
   const page=document.getElementById(id);if(!page)continue;
   let band=page.querySelector(':scope>.proposal-value-footer');
   if(!band){band=document.createElement('aside');band.className='proposal-value-footer pv-quiet';band.setAttribute('aria-label','Our approach');band.dataset.docAdded='true';page.append(band);}
   // Phase 1 (write): hide all bands upfront so geometry reads never interleave with writes.
   if(!band.hidden)band.hidden=true;
   entries.push({id,def,page,band,body:page.querySelector(':scope>.pg-body'),foot:page.querySelector(':scope>.pg-foot')});
  }
  // Phase 2 (read): measure all candidate pages in a single layout pass.
  const active=[];
  for(const entry of entries){
   const {id,def,page,band,body,foot}=entry;
   const rect=page.getBoundingClientRect();
   if(!body||!foot||rect.width<=0||!visible(page)||page.scrollHeight>page.clientHeight+2)continue;
   const scale=rect.width/page.offsetWidth;
   const limit=(foot.getBoundingClientRect().top-rect.top)/scale;
   const furniture=[...page.children].filter(n=>!n.matches('.pg-body,.pg-head,.pg-foot,.proposal-value-footer,script,style'));
   const roots=[...body.children,...furniture].filter(n=>visible(n)&&!n.matches('.spacer'));
   const bottom=maxDescendantBottom(roots,rect.top,scale);
   active.push({id,def,band,limit,bottom});
  }
  // Phase 3 (write): populate (if changed) and unhide all qualifying bands before reading heights.
  const shown=[];
  for(const item of active){
   const {id,def,band}=item;
   const content=CONTENT[def.contentKey||id];
   const resolved=[];
   def.items.forEach(([icon,label],i)=>{
    const cfg=content?.footerValues?.[i],text=String(cfg?.label??label);
    if(text.trim())resolved.push([cfg?.icon||icon,text,i]);
   });
   if(!resolved.length)continue;
   const sig=id+'\0'+resolved.map(([ic,tx])=>ic+'\x01'+tx).join('\x02');
   let list=band.firstElementChild;
   if(band._qsSig!==sig||!list||!list.classList.contains('pv-values')){
    band.replaceChildren();
    list=document.createElement('ul');list.className='pv-values';
    if(id==='pageTerms')list.id='v_tmFooterValues';
    list.style.gridTemplateColumns='repeat('+resolved.length+',minmax(0,1fr))';
    resolved.forEach(([ic,tx,i])=>{
     const li=document.createElement('li'),mark=document.createElement('span'),copy=document.createElement('span');
     mark.className='pv-mark';mark.setAttribute('aria-hidden','true');mark.innerHTML=root.ProposalMarks.get(ic,26,palettes[i%4]);
     copy.className='pv-label';copy.textContent=tx;li.append(mark,copy);list.append(li);
    });
    band.append(list);
    band._qsSig=sig;
   }
   band.hidden=false;
   item.list=list;
   shown.push(item);
  }
  // Phase 4 (read): measure band heights together, then Phase 5 (write): apply positions / discard tight gaps.
  for(const item of shown)item.top=item.limit-item.band.offsetHeight;
  const check=[];
  for(const item of shown){
   if(item.top-item.bottom<24||item.top<70){item.band.hidden=true;continue;}
   item.band.style.top=item.top+'px';
   check.push(item);
  }
  // Phase 6 (read) + Phase 7 (write): detect horizontal or vertical label overflow together.
  const hideOverflow=[];
  for(const {band,list} of check){
   const bandBottom=band.getBoundingClientRect().bottom;
   if(band.scrollWidth>band.clientWidth+1||list.scrollHeight>list.clientHeight+1||[...list.querySelectorAll('.pv-label')].some(n=>n.scrollWidth>n.clientWidth+1||n.getBoundingClientRect().bottom>bandBottom+1)){
    hideOverflow.push(band);
   }
  }
  for(const band of hideOverflow)band.hidden=true;
 }
 const previous=root.Render.renderAll;
 root.Render.renderAll=function(...args){const result=previous.apply(this,args);sync();return result;};
 let frame=0;
 const schedule=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(sync);};
 window.addEventListener('resize',schedule);
 document.fonts?.ready.then(schedule);
 document.addEventListener('load',e=>{if(e.target.matches?.('.preview-panel img,#sharePages img'))schedule();},true);
 document.addEventListener('DOMContentLoaded',schedule);
 root.ProposalValueFooters={definitions,sync};
 if(root.Render.lastState)schedule();
})(window);
