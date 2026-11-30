/* AMC field rules: state machine, assignment, work date, photo caps, atomic entries,
   and the lean AMC list payload (photos load per task).
   Run: node qa/amc-field-rules.test.mjs      (needs Node 22+ and platform/cloudflare dependencies) */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const ROOT = process.env.CRM || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mod = await import(pathToFileURL(path.join(ROOT, 'platform/cloudflare/src/worker.js')).href);
const sql = new DatabaseSync(':memory:');
sql.exec('PRAGMA foreign_keys=ON');
sql.exec(fs.readFileSync(path.join(ROOT, 'platform/schema.sql'), 'utf8'));
const stmt = (s) => { let a=[]; const o={bind(...x){a=x.map(v=>v===undefined?null:v);return o},
  async first(){return sql.prepare(s).get(...a)??null}, async all(){return {results:sql.prepare(s).all(...a)}},
  async run(){const r=sql.prepare(s).run(...a);return {success:true,meta:{changes:Number(r.changes)}}},
  _run(){const r=sql.prepare(s).run(...a);return {success:true,meta:{changes:Number(r.changes)}}},
  _all(){return {results:sql.prepare(s).all(...a)}} }; return o };
const env = { DB:{prepare:stmt, exec:async q=>sql.exec(q), async batch(l){const out=[];sql.exec('BEGIN');try{for(const x of l)out.push(x._run?x._run():{});sql.exec('COMMIT')}catch(e){sql.exec('ROLLBACK');throw e}return out}}, ASSETS:{fetch:()=>new Response('x')} };
const ts=new Date().toISOString(), exp=new Date(Date.now()+864e5).toISOString();
const mkUser=(id,role)=>{ sql.prepare("INSERT INTO users(id,email,name,password_hash,role,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").run(id,id+'@x.com',id,'x',role,ts,ts); sql.prepare("INSERT INTO sessions(token,user_id,expires_at,created_at) VALUES(?,?,?,?)").run('tok-'+id,id,exp,ts); };
mkUser('own','owner'); mkUser('adm','admin'); mkUser('mgr','manager'); mkUser('eng','site_engineer'); mkUser('eng2','site_engineer'); mkUser('sal','sales'); mkUser('vw','viewer');
async function call(who,m,p,b){ const r=await mod.default.fetch(new Request('https://x/api/'+p,{method:m,headers:{'content-type':'application/json',authorization:'Bearer tok-'+who},body:b?JSON.stringify(b):undefined}),env,{waitUntil(){}}); const t=await r.text(); let j; try{j=JSON.parse(t)}catch{j={raw:t.slice(0,200)}} return {s:r.status,j,len:t.length}; }
let pass=0,fail=0; const ok=(n,c,extra='')=>{c?pass++:fail++; console.log((c?'PASS ':'FAIL ')+n+(c?'':'   <-- '+extra))};
const list=await call('own','GET','amc'); ok('owner can load AMC list + seed', list.s==200 && list.j.sites.length>=80, JSON.stringify(list.j).slice(0,160));
const site=list.j.sites.find(s=>s.serviceScope!=='Only visit – No cleaning')||list.j.sites[0];
const mk=async(w='eng')=>{const r=await call('own','POST','amc/tasks',{siteId:site.id,taskType:'Visit',plannedDate:new Date().toISOString().slice(0,10),assigneeId:w});return r.j.task.id};
const W=(who,t,k,x={})=>call(who,'POST','amc/work',{taskId:t,kind:k,...x});
// ---- state machine
let t1=await mk(); let r=await W('eng',t1,'complete'); ok('cannot COMPLETE a task that was never started', r.s==400, 'status '+r.s);
t1=await mk(); await W('eng',t1,'start'); await W('eng',t1,'hold',{holdReason:'rain'}); r=await W('eng',t1,'complete'); ok('cannot COMPLETE while on HOLD (resume first)', r.s==400, 'status '+r.s);
let t2=await mk(); r=await W('eng',t2,'start',{workDate:'2030-01-01'}); ok('future work date rejected', r.s==400, 'status '+r.s);
r=await W('eng2',t2,'start'); ok('other engineer cannot touch my task', r.s==403, 'status '+r.s);
// concurrent double start
let t3=await mk(); const [a,b]=await Promise.all([W('eng',t3,'start'),W('eng',t3,'start')]);
const starts=sql.prepare("select count(*) n from amc_work_entries where task_id=? and kind='start'").get(t3).n; ok('two simultaneous STARTs record only one entry', starts==1, 'start entries='+starts);
// assignment sanity
r=await call('own','POST','amc/tasks',{siteId:site.id,taskType:'Visit',plannedDate:'2026-12-01',assigneeId:'vw'}); ok('cannot assign a task to a view-only user', r.s>=400, 'status '+r.s);
// happy path still works end to end
let h=await mk(); r=await W('eng',h,'start'); ok('start ok', r.s==201, 'status '+r.s);
r=await W('eng',h,'hold',{holdReason:'customer away'}); ok('hold ok', r.s==201);
r=await W('eng',h,'resume'); ok('resume ok', r.s==201);
const [c1,c2]=await Promise.all([W('eng',h,'complete'),W('eng',h,'complete')]);
ok('complete works once; the second simultaneous tap is refused', [c1.s,c2.s].filter(x=>x==201).length==1, c1.s+','+c2.s);
r=await W('eng',h,'start'); ok('nothing can be recorded after completion', r.s==409, 'status '+r.s);
// photos
const big=n=>'data:image/jpeg;base64,'+'A'.repeat(n);
r=await W('eng',await mk(),'start',{photos:[{dataUrl:big(600000)}]}); ok('a single photo over the cap is refused', r.s==413, 'status '+r.s);
r=await W('eng',await mk(),'start',{photos:[{dataUrl:big(470000)},{dataUrl:big(470000)},{dataUrl:big(470000)},{dataUrl:big(470000)}]}); ok('photo set over the row-size cap is refused', r.s==413, 'status '+r.s);
r=await W('eng',await mk(),'start',{photos:[{dataUrl:big(400000)},{dataUrl:big(400000)}]}); ok('two normal photos are accepted', r.s==201, 'status '+r.s);
// deleting a site that has recorded work
r=await call('own','DELETE','amc/'+site.id); ok('deleting a site with recorded work is refused cleanly (4xx, not 500)', r.s>=400&&r.s<500, 'status '+r.s);
// ---- lean list payload, photos on demand
const lean=await call('own','GET','amc');
ok('AMC list carries no photo bytes', lean.j.workEntries.every(e=>!e.photos||e.photos.length===0), 'list still embeds photos');
const counted=lean.j.workEntries.find(e=>Number(e.photoCount)>0);
ok('AMC list still reports photo counts', Boolean(counted), 'no entry reported a photoCount');
const pRes=counted?await call('own','GET','amc/work?taskId='+encodeURIComponent(counted.taskId)):{s:0,j:{}};
ok('task photo endpoint returns the images', pRes.s==200 && (pRes.j.workEntries||[]).some(e=>e.photos&&e.photos.length), 'status '+pRes.s);
const eRes=counted?await call('own','GET','amc/work?entryIds='+encodeURIComponent(counted.id)):{s:0,j:{}};
ok('entry photo endpoint returns the images', eRes.s==200 && (eRes.j.workEntries||[]).some(e=>e.id===counted?.id && e.photos&&e.photos.length), 'status '+eRes.s);
const rRes=await call('eng','GET','amc/work?taskId='+encodeURIComponent(h));
ok('field photos load with a session but no broad list payload', rRes.s==200, 'status '+rRes.s);
// ---- universal edit (including Done tasks), reopen & Owner/Admin-only delete with photo + Excel tombstone cleanup
const editDone=await call('mgr','PUT','amc/tasks/'+h,{taskType:'Cleaning',plannedDate:'2026-11-28',assignedTo:'eng2',notes:'Updated after completion'});
ok('completed (Done) task can be edited (type, date, assignedTo, notes)', editDone.s==200 && editDone.j.task?.type==='Cleaning' && editDone.j.task?.scheduledDate==='2026-11-28' && editDone.j.task?.assignedTo==='eng2' && editDone.j.task?.notes==='Updated after completion', 'status '+editDone.s);
const reopenDone=await call('own','PUT','amc/tasks/'+h,{status:'In progress'});
ok('completed task can be reopened to In progress', reopenDone.s==200 && reopenDone.j.task?.status==='In progress', 'status '+reopenDone.s);
const reComplete=await W('eng2',h,'complete',{photos:[{label:'After',caption:'Washed',dataUrl:big(20000)}]});
ok('reopened task can be completed again with fresh photo without hitting unique constraint', reComplete.s==201 && reComplete.j.task?.status==='Done', 'status '+reComplete.s);
ok('manager cannot delete AMC task (Owner/Admin only)', (await call('mgr','DELETE','amc/tasks/'+h)).s==403);
ok('site engineer cannot delete AMC task (Owner/Admin only)', (await call('eng2','DELETE','amc/tasks/'+h)).s==403);
ok('viewer cannot delete AMC task (Owner/Admin only)', (await call('vw','DELETE','amc/tasks/'+h)).s==403);
const visitsBeforeDel=(await call('own','GET','amc')).j.sites.find(s=>s.id===site.id)?.visitCount||0;
const delDone=await call('own','DELETE','amc/tasks/'+h);
ok('owner can delete completed task + embedded photos cleanly', delDone.s==200 && delDone.j.removedEntries>=1 && delDone.j.removedPhotos===1 && !delDone.j.tasks.some(t=>t.id===h), JSON.stringify(delDone.j).slice(0,180));
const afterDelPhotos=await call('own','GET','amc/work?taskId='+encodeURIComponent(h));
ok('deleted task leaves zero orphan work entries or photos in D1', afterDelPhotos.s==200 && (afterDelPhotos.j.workEntries||[]).length===0);
const visitsAfterDel=(delDone.j.sites||[]).find(s=>s.id===site.id)?.visitCount||0;
ok('deleting completed task decrements site visitCount cleanly', visitsAfterDel===Math.max(0,visitsBeforeDel-1), visitsBeforeDel+' -> '+visitsAfterDel);
ok('audit log records task.deleted entry with photo count', (delDone.j.auditLogs||[]).some(a=>a.action==='task.deleted' && a.taskId===h && String(a.summary||'').includes('photo')));
let trigStillActive=false;
try { sql.prepare('DELETE FROM amc_work_entries').run(); } catch (err) { trigStillActive=String(err?.message||'').includes('Recorded work cannot be deleted'); }
ok('amc_work_no_delete trigger remains active after Owner/Admin task deletion', trigStillActive);
// KNOWN (product decision, not part of this change): informational only
console.log('INFO  GET /api/amc is '+Math.round(lean.len/1024)+' KB with photos excluded (was '+Math.round(list.len/1024)+' KB at the start of this test)');
const e=await call('eng','GET','amc'); console.log('INFO  a field engineer receives '+e.j.sites.length+' sites (all sites, not only their own)');
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail?1:0);
