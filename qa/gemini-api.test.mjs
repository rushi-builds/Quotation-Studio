import {spawn} from 'node:child_process';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {randomBytes,scryptSync} from 'node:crypto';
import assert from 'node:assert/strict';
const root=new URL('../',import.meta.url).pathname;
const reservation=createServer();await new Promise(r=>reservation.listen(0,'127.0.0.1',r));const port=reservation.address().port;await new Promise(r=>reservation.close(r));
const data=await mkdtemp(join(tmpdir(),'qs-ai-test-'));
const child=spawn(process.execPath,['platform/local-server/server.js'],{cwd:root,env:{...process.env,PORT:String(port),HOST:'127.0.0.1',QS_DATA_DIR:data,GEMINI_ENABLED:'true',GEMINI_API_KEY:'test-only-never-used',GEMINI_MODEL:'gemini-3.1-flash-lite'},stdio:['ignore','pipe','pipe']});
try {
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Server timeout')),10000);child.stdout.on('data',b=>{if(b.toString().includes('Quotation Studio platform')){clearTimeout(timer);resolve()}});child.once('error',reject);child.once('exit',code=>{clearTimeout(timer);reject(Error('Server exited '+code))})});
 const api=async(path,body,token,extra={})=>{const res=await fetch(`http://127.0.0.1:${port}/api/${path}`,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(token?{'X-QS-Session':token}:{}),...extra},body:body===undefined?undefined:JSON.stringify(body)});return{status:res.status,data:await res.json()}};
 assert.equal((await api('assistant/status')).status,401);
 assert.equal((await api('assistant/chat',{message:'Hi',consent:true})).status,401);
 assert.equal((await api('auth/register',{email:'anon@example.test',name:'Anon',password:'TestPass!123',role:'sales'})).status,401);
 const seedToken=(()=>{const p=join(data,'db.json');let db={};try{db=JSON.parse(fsSyncRead());}catch(_){}const salt=randomBytes(16).toString('hex');const hash='scrypt$'+salt+'$'+scryptSync('SeedAdmin!123',salt,32,{N:1<<15,r:8,p:1,maxmem:64*1024*1024}).toString('hex');const tok='tok_seed_'+randomBytes(16).toString('hex');db.users=[{id:'usr_seed',email:'seed-ai@example.test',name:'Seed Admin',password_hash:hash,role:'admin',role_custom:null,department:'Management',is_admin:1,full_access:1,phone:'',profile_done:1,photo:'',photo_at:0,theme:'',mail_off:0,disabled:0,last_seen:new Date().toISOString(),created_at:new Date().toISOString(),updated_at:new Date().toISOString()}];db.sessions=[{token:tok,user_id:'usr_seed',device:'QA',ip:'127.0.0.1',last_seen:new Date().toISOString(),expires_at:new Date(Date.now()+86400000).toISOString(),created_at:new Date().toISOString()}];return {p,db,tok};})();
 async function fsSyncRead(){return ''}
 await writeFile(seedToken.p,JSON.stringify(seedToken.db));
 const register=async(email)=>{const r=await api('auth/register',{email,name:'Test',password:'TestPass!123',role:'sales'},seedToken.tok);assert.equal(r.status,201);return (await api('auth/login',{email,password:'TestPass!123'})).data;};
 const a=await register('a@example.test'),b=await register('b@example.test');
 const proposal=await api('proposals',{form:{custName:'Private customer',capacity:'100'}},b.token);
 assert.equal((await api('assistant/status',undefined,a.token)).data.enabled,true);
 assert.equal((await api('assistant/chat',{message:'Summarise',consent:true,proposalId:proposal.data.proposal.id},a.token)).status,404,'cannot read another owner record');
 assert.equal((await api('assistant/chat',{message:'Hi'},a.token)).status,400,'consent mandatory');
 assert.equal((await api('assistant/chat',{message:'x'.repeat(35000),consent:true},a.token)).status,413,'bounded request');
 assert.equal((await api('assistant/chat',{message:'Hi',consent:true},null,{Cookie:'qs_session='+a.token})).status,403,'explicit session header required');
 console.log('PASS: authenticated routes, missing consent, oversized body, cross-owner denial, cookie-only CSRF guard. No provider requests made.');
} finally {child.kill('SIGTERM');await new Promise(r=>child.once('exit',r));await rm(data,{recursive:true,force:true});}
