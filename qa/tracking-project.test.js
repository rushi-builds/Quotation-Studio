/* Distinct Agarwal references, exact supplied image, live editor, A4 and gallery. */
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const puppeteer=require('puppeteer-core');
const {CONTENT,PROJECT_IMAGES,upgradeProposalContent,portfolioCategories}=require('../assets/js/content.js');
let passed=0;const check=(name,ok)=>{assert(ok,name);passed++;console.log('  ✓ '+name);};
(async()=>{
 check('supplied PNG is preserved byte-for-byte',execFileSync('git',['hash-object','assets/images/Tracking.png'],{cwd:path.join(__dirname,'..'),encoding:'utf8'}).trim()==='b876c635488fccbf11217838e7baf6899e2e1557');
 check('500 kWp tracking is separate from 1,700 kWp rooftop',CONTENT.pageProjects.featured.capacity==='500 kWp'&&CONTENT.pageProjects.featured.installation==='Ground-Mounted Solar Tracking'&&CONTENT.pageProjects.categories[0].projects[0].capacity==='1,700 kWp'&&PROJECT_IMAGES.PROJ_1_1==='assets/images/site-agarwal.jpg');
 check('confirmed Pune location is included without unprovided axis or yield claims',CONTENT.pageProjects.featured.location==='Pune, Maharashtra'&&!/single.axis|dual.axis|kWh|commissioned/i.test(JSON.stringify(CONTENT.pageProjects.featured)));
 const legacy=JSON.parse(JSON.stringify(CONTENT));delete legacy.pageProjects.featured;legacy.pageProjects.categories[0].projects[0].capacity='Custom rooftop capacity';
 const upgraded=upgradeProposalContent(legacy);
 check('legacy proposals receive the feature without changing existing entries',upgraded.pageProjects.featured.capacity==='500 kWp'&&upgraded.pageProjects.categories[0].projects[0].capacity==='Custom rooftop capacity');
 check('saved tracking data joins the industrial group without duplication',portfolioCategories(upgraded.pageProjects)[0].projects.length===4&&portfolioCategories(upgraded.pageProjects)[2].projects.length===4&&portfolioCategories().flatMap(c=>c.projects).length===11);
 check('custom feature copy survives migration',upgradeProposalContent({pageProjects:{featured:{name:'Custom reference',capacity:'Edited capacity'}}}).pageProjects.featured.name==='Custom reference');
 const prior = {pageProjects:{featured:{...CONTENT.pageProjects.featured,location:''}}};
 check('saved blank tracking location receives the confirmed location',upgradeProposalContent(prior).pageProjects.featured.location==='Pune, Maharashtra');
 prior.pageProjects.featured.location='Custom location';
 check('custom tracking locations are preserved',upgradeProposalContent(prior).pageProjects.featured.location==='Custom location');
 prior.pageProjects.featured.name='Another project';prior.pageProjects.featured.location='';
 check('custom project names do not acquire the Agarwal location',upgradeProposalContent(prior).pageProjects.featured.location==='');
 const {default:chromium}=await import('@sparticuz/chromium');
 const browser=await puppeteer.launch({executablePath:await chromium.executablePath(),args:chromium.args.filter(a=>a!=='--single-process'),headless:true});
 try {
  const base=process.env.QA_BASE||'http://127.0.0.1:8080',page=await browser.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));await page.setViewport({width:1440,height:1200});
  await page.goto(base+'/quotation.html',{waitUntil:'networkidle0'});await page.evaluate(()=>document.fonts.ready);
  check('portfolio has eleven regular cards including Sumati Heights CHS without a separate featured section',await page.evaluate(()=>document.querySelectorAll('#pageProjects .proj-card').length===11&&!document.querySelector('.tracking-project')&&document.getElementById('v_prStats').textContent.includes('11 flagship projects')&&document.querySelector('#pageProjects [data-project="PROJ_3_4"] img')?.getAttribute('src')==='assets/images/site-sumati.jpg'));
  check('standard card uses the exact uncropped supplied asset',await page.$eval('[data-project="PROJ_TRACKING"] img',e=>e.getAttribute('src')==='assets/images/Tracking.png'&&e.naturalWidth===1536&&e.naturalHeight===1024&&getComputedStyle(e).objectFit==='contain'&&Math.abs(e.getBoundingClientRect().width/e.getBoundingClientRect().height-1.5)<0.02));
  check('proposal card shows the confirmed location',await page.$eval('[data-project="PROJ_TRACKING"]',e=>e.textContent.includes('Pune, Maharashtra')));
  check('existing rooftop reference remains unchanged',await page.$eval('#pageProjects [data-project="PROJ_1_1"]',e=>e.textContent.includes('1,700 kWp')&&e.querySelector('img').getAttribute('src')==='assets/images/site-agarwal.jpg'));
  check('added portfolio reference does not change the quotation capacity or investment',await page.evaluate(()=>Render.lastState.capacity==='7'&&Math.abs(Finance.compute(Render.lastState).netInvestment-(7*63600*1.089-78000))<1e-8));
  const geometry=()=>page.$eval('#pageProjects',e=>{
    const intro=e.querySelector('.intro-col').getBoundingClientRect(),stats=e.querySelector('.proj-stats').getBoundingClientRect(),rule=e.querySelector('.rule-orange').getBoundingClientRect(),cats=e.querySelector('#v_prCats').getBoundingClientRect(),foot=e.querySelector('.pg-foot').getBoundingClientRect();
    return e.scrollHeight<=1124&&stats.top>=intro.bottom-.5&&stats.top>rule.bottom&&cats.top>=stats.bottom&&cats.bottom<foot.top&&[...e.querySelectorAll('.pc-photo')].every(i=>i.offsetHeight===132);
  });
  check('A4 intro, regular cards, original photographs and footer do not overlap',await geometry());
  await page.emulateMediaType('print');check('tracking reference remains visible and fits in print',await geometry()&&await page.$eval('[data-project="PROJ_TRACKING"]',e=>e.checkVisibility()));await page.emulateMediaType('screen');
  const shots=path.join(__dirname,'shots');fs.mkdirSync(shots,{recursive:true});
  const raster=await page.$eval('#pageProjects',async e=>{const c=await html2canvas(e,{scale:1,useCORS:true,logging:false,backgroundColor:'#fff',onclone:d=>d.body.classList.add('qs-pdf-capture')});return c.toDataURL();});
  fs.writeFileSync(path.join(shots,'tracking-portfolio-pdf.png'),Buffer.from(raster.split(',')[1],'base64'));
  const changeFeatured=async(label,value)=>page.evaluate(({label,value})=>{
    const block=[...document.querySelectorAll('.item-block')].find(b=>b.querySelector('.item-title')?.textContent==='Project 4');
    const input=[...block.querySelectorAll('.field')].find(f=>f.querySelector('label')?.textContent===label).querySelector('input');input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));
  },{label,value});
  await changeFeatured('Capacity','510 kWp');
  check('Advanced Edit updates only the tracking reference',await page.evaluate(()=>document.querySelector('[data-project="PROJ_TRACKING"]').textContent.includes('510 kWp')&&document.querySelector('#v_prCats [data-project="PROJ_1_1"]').textContent.includes('1,700 kWp')));
  await changeFeatured('Name','<img src=x onerror=window.trackingInjected=1>');
  check('edited feature text is escaped',await page.$eval('[data-project="PROJ_TRACKING"]',e=>e.querySelectorAll('img').length===1&&!window.trackingInjected&&e.textContent.includes('<img')));
  await changeFeatured('Name','Agarwal Technoplast Pvt. Ltd.');await changeFeatured('Capacity','500 kWp');
  await page.waitForFunction(()=>Proposals.active().content.pageProjects.featured.capacity==='500 kWp');
  const original=await page.evaluate(()=>Proposals.activeId());
  const legacyId=await page.evaluate(()=>{
    const content=JSON.parse(JSON.stringify(CONTENT));delete content.pageProjects.featured;
    const images={...PROJECT_IMAGES};delete images.PROJ_TRACKING;
    const old=Proposals.create({...Render.lastState,custName:'Legacy QA customer'},{content,projectImages:images});
    const select=document.getElementById('proposalSelect');select.add(new Option('Legacy QA proposal',old.id));
    PROJECT_IMAGES.PROJ_TRACKING='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aO2sAAAAASUVORK5CYII=';
    select.value=old.id;select.dispatchEvent(new Event('change',{bubbles:true}));return old.id;
  });
  check('switching to a legacy proposal does not inherit a private tracking photo',await page.$eval('[data-project="PROJ_TRACKING"] img',e=>e.getAttribute('src')==='assets/images/Tracking.png'));
  await changeFeatured('Capacity','Legacy edit');
  check('Advanced editor is rebound to the currently selected proposal',await page.$eval('[data-project="PROJ_TRACKING"]',e=>e.textContent.includes('Legacy edit')));
  await page.select('#proposalSelect',original);await changeFeatured('Capacity','500 kWp');
  check('returning to the other proposal restores its own photo override',await page.evaluate(()=>PROJECT_IMAGES.PROJ_TRACKING.startsWith('data:image/png')));
  await page.evaluate(()=>{PROJECT_IMAGES.PROJ_TRACKING=TRACKING_PROJECT_IMAGE;Render.renderAll();window.__qsScheduleSave();});
  await page.waitForFunction(()=>Proposals.active().content.pageProjects.featured.capacity==='500 kWp'&&Proposals.active().projectImages.PROJ_TRACKING===TRACKING_PROJECT_IMAGE);
  check('other proposal edits remain isolated',await page.evaluate(id=>Proposals.get(id).content.pageProjects.featured.capacity==='Legacy edit',legacyId));
  const customer=await browser.newPage();customer.on('pageerror',e=>errors.push(e.message));await customer.setViewport({width:390,height:844});
  await customer.goto(base+'/share.html?p='+encodeURIComponent(original),{waitUntil:'networkidle0'});
  check('Customer View keeps the two project types and capacities distinct',await customer.$eval('#pageProjects',e=>e.querySelector('[data-project="PROJ_TRACKING"]').textContent.includes('Ground-Mounted Solar Tracking')&&e.textContent.includes('500 kWp')&&e.textContent.includes('1,700 kWp')&&e.querySelector('[data-project="PROJ_TRACKING"]').textContent.includes('Pune, Maharashtra')));
  check('saved Customer View loads the actual tracking PNG',await customer.$eval('[data-project="PROJ_TRACKING"] img',e=>e.naturalWidth===1536&&e.getAttribute('src')==='assets/images/Tracking.png'));
  check('mobile proposal card stays within the scaled page',await customer.$eval('[data-project="PROJ_TRACKING"]',e=>e.getBoundingClientRect().left>=0&&e.getBoundingClientRect().right<=innerWidth+1));
  const context=await browser.createBrowserContext(),gallery=await context.newPage();gallery.on('pageerror',e=>errors.push(e.message));await gallery.setViewport({width:1360,height:1100});
  await gallery.goto(base+'/gallery.html',{waitUntil:'networkidle0'});
  /* The public gallery is now the real project list (PROJECTS on the page,
     41 entries at the time of writing) rather than a ten-card sample, and the
     cards carry no data-project attribute - so the check is that every listed
     project becomes exactly one card, without touching proposal storage. */
  check('public gallery lists every project without proposal storage',await gallery.evaluate(()=>{const cards=[...document.querySelectorAll('#galleryProjects article')];const names=cards.map(c=>c.textContent.trim());return localStorage.length===0&&cards.length===PROJECTS.length&&cards.length>=10&&new Set(names).size===names.length;}));
  check('tracking is a regular gallery entry with the supplied facts and photograph',await gallery.evaluate(()=>{const card=[...document.querySelectorAll('#galleryProjects article')].find(a=>a.textContent.includes('Ground-Mounted Solar Tracking'));return !!card&&card.textContent.includes('500 kWp')&&card.querySelector('img').getAttribute('src')==='assets/images/Tracking.png';}));
  /* Cards now carry their own class (gallery-card) and a fixed-ratio photo
     frame, so uniformity is asserted on the structure the design guarantees:
     same class, same width, same photo height, same action row. */
  check('all gallery cards share the same width, thumbnail height and styling',await gallery.$$eval('#galleryProjects article',els=>els.every(e=>e.classList.contains('gallery-card')&&Math.abs(e.offsetWidth-els[0].offsetWidth)<=1&&e.querySelector('img').offsetHeight===els[0].querySelector('img').offsetHeight&&e.querySelectorAll('.card-actions .act').length===2)));
  check('no featured banner or separate tracking filter remains',await gallery.evaluate(()=>!document.querySelector('.featured-project')&&!document.getElementById('galleryFilters').textContent.includes('Solar tracking')));
  await (await gallery.$('#galleryProjects')).screenshot({path:path.join(shots,'tracking-gallery-grid.png')});
  /* The gallery cards are built from the page's PROJECTS list and carry no
     data-project attribute any more, so a card is identified by the photograph
     it shows - the tracking unit's own PNG. */
  const cardOf=src=>'article:has(img[src*="'+src+'"])';
  const photo=cardOf('Tracking.png')+' .project-photo',other=cardOf('site-agarwal.jpg')+' .project-photo';
  /* A transform read mid-transition is a different float on every run, so wait
     for the zoom to settle before comparing the two photographs. */
  const settle=sel=>gallery.waitForFunction(sel=>new Promise(done=>{
    const img=document.querySelector(sel+' img');
    let last=getComputedStyle(img).transform,stable=0;
    const tick=()=>{
      const now=getComputedStyle(img).transform;
      if(now===last) stable++; else { stable=0; last=now; }
      if(stable>=3) done(true); else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }),{},sel);
  await gallery.hover(other);
  await gallery.waitForFunction(sel=>new DOMMatrix(getComputedStyle(document.querySelector(sel+' img')).transform).a>1.029,{},other);
  await settle(other);
  const normalZoom=await gallery.$eval(other+' img',e=>({transform:getComputedStyle(e).transform,transition:getComputedStyle(e).transition}));
  await gallery.hover(photo);
  await gallery.waitForFunction(sel=>new DOMMatrix(getComputedStyle(document.querySelector(sel+' img')).transform).a>1.029,{},photo);
  await settle(photo);
  check('tracking photo uses the same hover zoom and transition as the other images',await gallery.$eval(photo+' img',(e,normal)=>getComputedStyle(e).transform===normal.transform&&getComputedStyle(e).transition===normal.transition,normalZoom));
  await gallery.mouse.move(0,0);
  await gallery.waitForFunction(sel=>getComputedStyle(document.querySelector(sel+' img')).transform==='none',{},photo);
  check('tracking photo returns to its original size when the pointer leaves',await gallery.$eval(photo+' img',e=>getComputedStyle(e).transform==='none'));
  check('gallery card shows the confirmed location',await gallery.$eval(cardOf('Tracking.png'),e=>e.textContent.includes('Pune, Maharashtra')));
  await gallery.click(photo);
  check('enlarged image caption includes the confirmed Pune location',await gallery.$eval('#photoViewer',e=>e.open&&e.querySelector('img').naturalWidth===1536&&e.textContent.includes('500 kWp')&&e.textContent.includes('Pune, Maharashtra')));
  await gallery.keyboard.press('Escape');
  await gallery.$eval('#galleryFilters button:nth-child(2)',e=>e.click());
  /* The second filter button is "Industrial": it is built as
     ['All projects', ...SECTORS], so the button maps to SECTORS[0]. The count
     comes from the page's own sector list instead of a fixed four. */
  check('industrial filter includes both Agarwal projects as regular entries',await gallery.evaluate(()=>{const cards=[...document.querySelectorAll('#galleryProjects article')],expected=PROJECTS.filter(p=>p.sector===SECTORS[0]).length;const tracking=cards.find(c=>c.textContent.includes('Ground-Mounted Solar Tracking'));return cards.length===expected&&cards.some(c=>c.textContent.includes('1,700 kWp'))&&!!tracking&&tracking.textContent.includes('500 kWp');}));
  await gallery.$eval('#galleryFilters button:first-child',e=>e.click());await gallery.setViewport({width:390,height:844});
  await gallery.$eval(cardOf('Tracking.png'),e=>e.scrollIntoView({behavior:'instant'}));
  check('standard gallery card is responsive without horizontal clipping',await gallery.$eval(cardOf('Tracking.png'),e=>e.getBoundingClientRect().left>=0&&e.getBoundingClientRect().right<=innerWidth&&e.scrollWidth<=e.clientWidth));
  await gallery.screenshot({path:path.join(shots,'tracking-gallery-mobile.png')});
  check('no runtime errors',errors.length===0);
  console.log(`\n${passed} passed, 0 failed`);
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
