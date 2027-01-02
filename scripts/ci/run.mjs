// Fixed job actions: no branch/PR text is interpolated into a shell command.
import fs from 'node:fs';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {constants as osConstants} from 'node:os';
import {browserGroups,flattenBrowserReport,guardBrowserSelection} from './browser-groups.mjs';
import {osmCachePath} from '../world/osm-cache.mjs';
const job=process.argv[2],known=['build','unit','regeneration','campus-data','browser','browser-weather','browser-eti','browser-signs'];
if(!known.includes(job))throw Error('Unknown CI job');
const folder=path.resolve('output/ci/logs',job);
fs.mkdirSync(folder,{recursive:true});
const venvBase=path.resolve('output/ci-venv');
const venvLockFile=venvBase+'.lock';
let heldVenvLock=false,privateVenv=null,compileCacheDir=null;
// Use the shared worktree venv only when its lock is uncontended. Never
// remove or reclaim another process's lock: any contention (including a stale
// lock from a crashed run) gets a private temporary venv removed on exit.
function takeVenvLock(){
 try{fs.writeFileSync(venvLockFile,String(process.pid),{flag:'wx'});heldVenvLock=true;return true;}
 catch(e){if(e?.code==='EEXIST')return false;throw e;}
}
function releaseVenvLock(){
 if(!heldVenvLock)return;heldVenvLock=false;
 try{if(fs.readFileSync(venvLockFile,'utf8').trim()===String(process.pid))fs.unlinkSync(venvLockFile);}catch{}
}
function reservePythonVenv(jobName){
 if(takeVenvLock())return {venv:venvBase,shared:true};
 const base=path.resolve('output');fs.mkdirSync(base,{recursive:true});
 const venv=fs.mkdtempSync(path.join(base,`ci-venv-${jobName}-`));
 return {venv,shared:false};
}
function releaseCompileCache(){
 if(!compileCacheDir)return;const dir=compileCacheDir;compileCacheDir=null;
 try{fs.rmSync(dir,{recursive:true,force:true});}catch{}
}
function releaseOwnedTemps(){
 releaseVenvLock();
 if(privateVenv){const dir=privateVenv;privateVenv=null;try{fs.rmSync(dir,{recursive:true,force:true});}catch{}}
 releaseCompileCache();
}
process.on('exit',releaseOwnedTemps);
// spawnSync keeps the JS event loop blocked, so POSIX signal handlers never get
// a chance to stop descendants or release our directories. Run each command in
// its own process group and await it; keep the existing Windows execution path.
const posix=process.platform!=='win32',signals=['SIGTERM','SIGINT','SIGHUP'];
const cancelled=new Error('CI cancelled');
let cancellationSignal=null,active=null;
function checkCancelled(){if(cancellationSignal)throw cancelled;}
function onSignal(signal){
 if(cancellationSignal){active?.force();return;}
 cancellationSignal=signal;active?.cancel(signal);
}
const handlers=new Map(signals.map(signal=>[signal,()=>onSignal(signal)]));
if(posix)for(const [signal,handler] of handlers)process.on(signal,handler);
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function signalGroup(pid,signal){
 if(!pid)return false;
 try{process.kill(-pid,signal);return true;}
 catch(e){if(e?.code==='ESRCH')return false;throw e;}
}
// Playwright can launch a browser in a separate session. On Linux, also record
// descendants before signalling the group so a reparented or detached child
// can be stopped. Check start time before sending any individual PID a signal.
function linuxIdentity(pid){
 if(process.platform!=='linux'||!pid)return null;
 try{
  const stat=fs.readFileSync(`/proc/${pid}/stat`,'utf8');
  const fields=stat.slice(stat.lastIndexOf(')')+2).trim().split(/\s+/);
  return {state:fields[0],parent:+fields[1],group:+fields[2],start:fields[19]};
 }catch{return null;}
}
function discoverDescendants(known){
 if(!known.size)return;
 // Read one process-tree snapshot; /proc/PID/task/TID/children is unavailable
 // on some Linux kernels. Only metadata (parent, group, state, start time) is
 // read. Processes outside the recorded ancestor tree are never signalled.
 const children=new Map(),identities=new Map();
 try{for(const entry of fs.readdirSync('/proc')){
  if(!/^\d+$/.test(entry))continue;
  const pid=+entry,i=linuxIdentity(pid);if(!i)continue;
  identities.set(pid,i);
  if(!children.has(i.parent))children.set(i.parent,[]);
  children.get(i.parent).push(pid);
 }}catch{return;}
 const visited=new Set();
 function visit(pid){
  if(visited.has(pid))return;visited.add(pid);
  const i=identities.get(pid);if(!i||known.has(pid)&&known.get(pid)!==i.start)return;
  known.set(pid,i.start);
  for(const child of children.get(pid)??[])visit(child);
 }
 for(const pid of known.keys())visit(pid);
}
function liveDetached(known,group){
 const pids=[];
 for(const [pid,start] of known){const i=linuxIdentity(pid);if(i?.start===start&&i.state!=='Z'&&i.group!==group)pids.push(pid);}
 return pids;
}
// Give cooperative descendants a short grace period. A second signal skips it.
// A killed group can continue to exist until an orphan's parent reaps its zombie,
// so do not wait indefinitely for kill(0) to return ESRCH after SIGKILL.
async function runCommand(exec,args,options){
 checkCancelled();
 if(!posix)return spawnSync(exec,args,options);
 const child=spawn(exec,args,{...options,detached:true,stdio:['ignore','pipe','pipe']});
 const streams={stdout:[],stderr:[]},sizes={stdout:0,stderr:0};
 const limit=options.maxBuffer??1024*1024;
 let error,stopping=null,forced=false,groupGone=false,killAt=0;
 const known=new Map(),initial=linuxIdentity(child.pid);
 if(initial)known.set(child.pid,initial.start);
 const signalTree=(signal,includeGroup=true)=>{
  discoverDescendants(known);
  if(includeGroup&&!groupGone)groupGone=!signalGroup(child.pid,signal);
  for(const pid of liveDetached(known,child.pid)){
   // Recheck identity immediately before sending to a PID outside our group.
   if(linuxIdentity(pid)?.start!==known.get(pid))continue;
   try{process.kill(pid,signal);}catch(e){if(e?.code!=='ESRCH')throw e;}
  }
 };
 let finishStop;
 const stopped=new Promise(resolve=>{finishStop=resolve;});
 const force=()=>{
  if(forced)return;
  forced=true;killAt=performance.now();signalTree('SIGKILL');
 };
 const cancel=signal=>{
  if(stopping)return;
  const start=performance.now();signalTree(signal);
  stopping=(async()=>{
   while(!groupGone||liveDetached(known,child.pid).length){
    if(!forced&&performance.now()-start>=500)force();
    if(forced&&performance.now()-killAt>=250)break;
    await delay(25);if(!groupGone)groupGone=!signalGroup(child.pid,0);
    // Capture children spawned during grace as well; if forced, stop them now.
    discoverDescendants(known);
    if(forced)signalTree('SIGKILL',false);
   }
  })().finally(finishStop);
 };
 active={cancel,force};
 for(const name of ['stdout','stderr'])child[name].on('data',chunk=>{
  const remaining=limit-sizes[name];
  if(remaining>0){const part=chunk.subarray(0,remaining);streams[name].push(part);sizes[name]+=part.length;}
  if(chunk.length>remaining&&!error){error=Error('Command output exceeded maxBuffer');cancel('SIGKILL');}
 });
 const complete=new Promise(resolve=>{
  child.on('error',e=>{error=e;});
  child.on('close',(status,signal)=>resolve({status,signal}));
 });
 try{
  const result=await Promise.race([complete,stopped]);
  if(stopping){
   await stopping;
   // A stray pipe holder must not keep the cancelled wrapper alive.
   child.stdout.destroy();child.stderr.destroy();child.unref();
  }
  checkCancelled();
  return {...result,status:result?.status??null,error,stdout:Buffer.concat(streams.stdout).toString(options.encoding??'utf8'),stderr:Buffer.concat(streams.stderr).toString(options.encoding??'utf8')};
 }finally{active=null;}
}
const results=[],commands=[];
const add=(name,status,detail='')=>results.push({name,status,detail});
const use=async(name,exec,args=[],extraEnv={})=>{
 const start=performance.now(),p=await runCommand(exec,args,{encoding:'utf8',shell:exec==='npm'&&process.platform==='win32',maxBuffer:64*1024*1024,env:{...process.env,NO_COLOR:'1',FORCE_COLOR:'0',...extraEnv}});
 const output=(p.stdout??'')+(p.stderr??'')+(p.error?'\n'+p.error:'');
 fs.writeFileSync(path.join(folder,name+'.log'),output);
 const result={code:p.status??1,stdout:p.stdout??'',text:output,seconds:((performance.now()-start)/1000).toFixed(2)};commands.push({name,exit:result.code,seconds:+result.seconds});return result;
};
async function step(name,ex,args=[]){const r=await use(name,ex,args);add(name,r.code===0?'pass':'fail',`exit ${r.code}, ${r.seconds}s`);return r.code===0;}
const node=(name,args)=>step(name,process.execPath,args);
const missing=(name,reason)=>add(name,'not_checked',reason);
const readJson=(p)=>JSON.parse(fs.readFileSync(p,'utf8'));
async function basePython(){
 const candidates=[];
 if(process.env.VD_PYTHON)candidates.push([process.env.VD_PYTHON]);
 candidates.push(['python3'],['python'],['py','-3']);
 for(const c of candidates){
  const r=await runCommand(c[0],[...c.slice(1),'--version'],{encoding:'utf8'});
  if(r.status===0&&/Python 3/.test((r.stdout??'')+(r.stderr??'')))return c;
 }
 return null;
}
async function ensurePythonVenv(venv=venvBase){
 const win=process.platform==='win32';
 const py=path.join(venv,win?'Scripts':'bin',win?'python.exe':'python');
 const base=await basePython();
 if(base){
  if(!await step('python-venv',base[0],[...base.slice(1),'-m','venv','--clear',venv]))return null;
  if(!await step('python-deps',py,['-m','pip','install','-r','scripts/world/requirements.txt']))return null;
  return py;
 }
 if((await runCommand('uv',['--version'],{encoding:'utf8'})).status===0){
  if(!await step('python-venv','uv',['venv','--clear',venv]))return null;
  if(!await step('python-deps','uv',['pip','install','--python',py,'-r','scripts/world/requirements.txt']))return null;
  return py;
 }
 add('python-venv','fail','no Python 3 or uv available to provision scripts/world/requirements.txt');
 return null;
}
async function provisionPinnedOsm(){
 const base=await basePython();
 if(base)return await step('osm-source-provision',base[0],[...base.slice(1),'-I','-X','utf8','scripts/world/fetch-osm.py']);
 if((await runCommand('uv',['--version'],{encoding:'utf8'})).status===0)return await step('osm-source-provision','uv',['run','--no-project','python','-I','-X','utf8','scripts/world/fetch-osm.py']);
 add('osm-source-provision','fail','no Python 3 or uv available to provision pinned OSM XML');
 return false;
}
// NODE_COMPILE_CACHE (Node.js v22.1+) is a per-process on-disk compiler cache inherited
// by child Node processes. Keep it unique/ephemeral for the unit invocation, respect
// explicit/disabled settings, and skip it when V8 coverage is requested because Node 24
// warns cached functions can lose coverage precision.
function supportsNodeCompileCache(){
 const [major,minor]=process.versions.node.split('.').map(Number);
 return major>22||(major===22&&minor>=1);
}
function unitCompileCacheEnv(){
 if(process.env.NODE_COMPILE_CACHE!==undefined||process.env.NODE_DISABLE_COMPILE_CACHE!==undefined||process.env.NODE_V8_COVERAGE!==undefined)return null;
 if(process.execArgv.some(a=>a==='--experimental-test-coverage'||a==='--test-coverage')||/(?:^|\s)--(?:experimental-)?test-coverage(?:\s|$)/.test(process.env.NODE_OPTIONS??''))return null;
 if(!supportsNodeCompileCache())return null;
 try{
  const base=path.resolve('output');fs.mkdirSync(base,{recursive:true});
  compileCacheDir=fs.mkdtempSync(path.join(base,'ci-node-compile-cache-'));
  return {NODE_COMPILE_CACHE:compileCacheDir};
 }catch{compileCacheDir=null;return null;}
}
async function unit(worldPython){
 const env={...(worldPython?{WORLD_PYTHON:worldPython}:{}),...(unitCompileCacheEnv()??{})};
 const file=path.join(folder,'vitest.json');
 let r;
 try{r=await use('vitest',process.execPath,['node_modules/vitest/vitest.mjs','run','--reporter=json','--outputFile='+file],env);}
 finally{releaseCompileCache();}
 try{
  const j=readJson(file);let n=0,f=0;
  for(const s of j.testResults)for(const t of s.assertionResults){n++;const status=t.status==='passed'?'pass':t.status==='failed'?'fail':'not_checked';if(status==='fail')f++;add(t.fullName,status,status==='fail'?(t.failureMessages??[]).join('\n'):t.status);}
  if(!n||r.code!==0&&!f)add('Vitest runner','fail',`exit ${r.code}, no corresponding failed assertion`);
 }catch(e){add('Vitest runner','fail',String(e));}
}
async function nodeTests(name,files){
 const r=await use(name,process.execPath,['--test','--test-reporter=tap',...files]);let n=0,f=0;
 for(const [,s,t] of r.stdout.matchAll(/^(not ok|ok) \d+ - (.+)$/gm)){n++;const status=s==='not ok'?'fail':/# (SKIP|TODO)/.test(t)?'not_checked':'pass';if(status==='fail')f++;add(t,status,name);}
 if(!n||r.code!==0&&!f)add(name,'fail',`exit ${r.code}, no corresponding assertion`);
}
async function sceneChecks(){
 const r=await use('scene-check',process.execPath,['scripts/scene-checks.mjs','all','--json']);
 try{
  const j=JSON.parse(r.stdout);if(!Array.isArray(j.results))throw Error(j.error??'no scene results');
  let n=0;
  for(const b of j.results)for(const c of b.checks){
   const status={'pass':'pass','fail':'fail','not_checked':'not_checked','not checked':'not_checked'}[c.result];
   if(!status)throw Error('unknown scene status '+c.result);
   n++;add(`${b.id} ${c.name}`,status,c.detail);
  }
  if(!n)add('scene-check','fail','no scene results');
  else if(r.code!==0&&!j.results.some(b=>b.checks.some(c=>c.result==='fail')))add('scene-check','fail',`exit ${r.code}, no failed scene check`);
 }catch(e){add('scene-check','fail',String(e));}
}
async function modelChecks(){
 const r=await use('model-checks',process.execPath,['scripts/model-checks.mjs','all','--json']);
 try{
  const j=JSON.parse(r.stdout);if(!Array.isArray(j.results))throw Error(j.error??'no model check results');
  let n=0;
  for(const b of j.results)for(const c of b.checks){
   const status={'pass':'pass','fail':'fail','not_checked':'not_checked','not checked':'not_checked'}[c.result];
   if(!status)throw Error('unknown model check status '+c.result);
   n++;add(`${b.id} ${c.name}`,status,c.detail);
  }
  if(!n)add('model-checks','fail','no model check results');
  else if(r.code!==0&&!j.results.some(b=>b.checks.some(c=>c.result==='fail')))add('model-checks','fail',`exit ${r.code}, no failed model check`);
 }catch(e){add('model-checks','fail',String(e));}
}
async function regen(){
 await node('road-ground-clearance',['scripts/world/check-road-ground.mjs','--check']);
 await nodeTests('road-ground-bound',['scripts/world/road-ground-bound.test.mjs']);
 const findRawOsm=()=>[process.env.OSM_RAW_XML,process.env.SIGN_OSM,path.join(process.cwd(),'data/osm/campus-raw.osm.xml'),osmCachePath()].filter(Boolean).find(file=>fs.existsSync(file));
 let rawOsm=findRawOsm();
 if(!rawOsm&&await provisionPinnedOsm())rawOsm=findRawOsm();
 if(rawOsm)await node('road-grade-sources',['scripts/world/road-grade-sources.mjs','--check','--osm',rawOsm]);
 else missing('road-grade-sources','pinned OSM XML unavailable; set OSM_RAW_XML or provide bundled archive');
 await node('steep-road-full-gate',['scripts/world/check-steep-roads.mjs','--check']);
 await nodeTests('road-bed-gate-regressions',['scripts/world/road-bed-gate.test.mjs']);
 await nodeTests('road-footprint-regressions',['scripts/world/road-footprint.test.mjs']);
 await node('road-arrival-regressions',['scripts/world/check-road-arrival.mjs']);
 await node('building-shared-materials',['experiments/v04-buildings/scripts/build-materials.mjs','--check']);
 await node('building-delivery',['scripts/buildings/build-buildings.mjs','--check']);
 if(fs.existsSync('experiments/v04-iz/scripts/build-colliders.mjs'))await node('iz-height-colliders',['experiments/v04-iz/scripts/build-colliders.mjs','--check']);
 await node('station-source-glbs',['experiments/v04-station/scripts/build-station.mjs','--check']);
 await node('station-delivery',['scripts/station/build-station.mjs','--check']);
 await nodeTests('station-delivery-geometry',['scripts/station/test-delivery-geometry.mjs']);
 await node('station-opening-physics',['experiments/v04-station/scripts/test-opening.mjs']);
 if(process.env.SCULTA||fs.existsSync('.tools/sculta-0.6.0/sculta.exe'))await node('sculta-source-models',['experiments/v04-buildings/scripts/build-models.mjs','--check']);
 else missing('sculta-source-models','Sculta0.6.0 not installed; committed delivery still checked');
 missing('sign-source-regeneration','private research and independently pinned OSM unavailable; committed sign assets still tested');
 if(fs.existsSync('data/signs/parody/placements.json'))await node('approved-parody-regeneration',['scripts/build-signs.mjs','--parody-only','--check']);
 if(fs.existsSync('tools/building-kit/test')){
  const files=fs.readdirSync('tools/building-kit/test').filter(f=>f.endsWith('.test.mjs')).map(f=>'tools/building-kit/test/'+f);
  await nodeTests('building-kit',files);
 }else missing('building-kit tests','tool not present on branch');
 // Known JS-based model rebuilds, if the branch carries them.
 for(const id of ['v04-iz','v04-mensa','v04-iwz1','v04-iwz2','v04-eti','v04-hdm','v04-arena2036','v04-zve','v04-rennteam','v04-ilek','v04-east-b001','v04-east-b008-hft','v04-sportzentrum']){
  const script=`experiments/${id}/scripts/build.mjs`;
  if(fs.existsSync(script))await node(id+'-rebuild',[script,'--check']);
 }
 for(const id of ['v04-iwz1','v04-iwz2','v04-eti','v04-hdm','v04-arena2036','v04-zve','v04-rennteam','v04-ilek','v04-east-b001','v04-east-b008-hft','v04-sportzentrum']){const f='experiments/'+id+'/scripts/model.test.mjs';if(fs.existsSync(f))await nodeTests(id+'-model',[f]);}
 if(fs.existsSync('experiments/v04-sportzentrum/scripts/runtime.test.mjs'))await nodeTests('v04-sportzentrum-runtime',['experiments/v04-sportzentrum/scripts/runtime.test.mjs']);
 if(fs.existsSync('experiments/v04-generator/scripts/make-all.mjs')) {
  await node('generator-trial-rebuild',['experiments/v04-generator/scripts/make-all.mjs','--check']);
  await nodeTests('generator-trial-model',fs.readdirSync('experiments/v04-generator/test').filter(f=>f.endsWith('.test.mjs')).sort().map(f=>'experiments/v04-generator/test/'+f));
 }
 if(fs.existsSync('experiments/v04-mensa/test'))await nodeTests('mensa-model',fs.readdirSync('experiments/v04-mensa/test').filter(f=>f.endsWith('.test.mjs')).map(f=>'experiments/v04-mensa/test/'+f));
 if(fs.existsSync('scripts/scene-checks.mjs'))await sceneChecks();
 if(fs.existsSync('scripts/model-checks.mjs'))await modelChecks();
}
async function browser(){
 missing('Frame time / FPS / full-tour performance budgets','software renderer is not representative of device timing; functional geometry counts are checked by selected tests');
 if(!process.env.CI_CHROMIUM_PATH&&!await node('playwright-install',['node_modules/playwright/cli.js','install','--with-deps','chromium'])){missing('browser functions','browser install failed');return;}
 if(!await step('build','npm',['run','build'])){missing('browser functions','build failed');return;}
 const cli=['node_modules/playwright/cli.js','test','--config','playwright.ci.config.ts','--project','chromium-swiftshader','--workers=1'];
 const list=await use('browser-list',process.execPath,[...cli,'--list','--reporter=json']);
 const run=await use('browser-functional',process.execPath,[...cli,'--grep',browserGroups[job],'--reporter=json']);
 try{
  const full=flattenBrowserReport(JSON.parse(list.stdout).suites),selected=flattenBrowserReport(JSON.parse(run.stdout).suites);
  const partitioned=guardBrowserSelection(full,selected,job);let failures=0;
  const chosen=new Set(selected.map(t=>t.id));
  for(const t of partitioned){
   if(!chosen.has(t.id))missing(t.name,t.group?'covered by independent '+t.group+' job; not checked in this job':'outside software functional allowlist');
  }
  for(const t of selected){const status=t.status==='expected'&&t.expected==='passed'?'pass':t.status==='skipped'?'not_checked':'fail';if(status==='fail')failures++;add(t.name,status,JSON.stringify(t.results.map(r=>({status:r.status,error:r.error?.message,duration:r.duration}))));}
  if(run.code!==0&&!failures)add('browser process','fail',`exit ${run.code}`);
  if(list.code!==0)add('browser inventory','fail',`exit ${list.code}`);
 }catch(e){add('browser report','fail',String(e));}
}
try{
 if(job==='campus-data'){
  const slot=reservePythonVenv(job);
  if(!slot.shared)privateVenv=slot.venv;
  const py=await ensurePythonVenv(slot.venv);
  if(py){
   if(await step('osm-source-provision',py,['-I','-X','utf8','scripts/world/fetch-osm.py'])){
    await step('campus-validator',py,['-I','-X','utf8','scripts/world/validate-campus.py']);
    await step('road-bed-contact-audit',py,['-X','utf8','scripts/world/check-road-bed-contacts.py']);
   }else{
    missing('campus-validator','pinned raw v0.3 OSM XML missing or checksum mismatch');
    missing('road-bed-contact-audit','pinned raw v0.3 OSM XML missing or checksum mismatch');
   }
  }else{
   missing('campus-validator','dependency setup failed');
   missing('road-bed-contact-audit','dependency setup failed');
  }
 }else if((!process.env.GITHUB_ACTIONS&&process.env.CI_REUSE_DEPS==='1')||await step('npm-ci','npm',['ci'])){
  if(job==='build'){
   if(await step('typecheck-and-build','npm',['run','build']))await node('world-license-check',['scripts/check-world-licenses.mjs']);else missing('world-license-check','build failed');
   await node('manifest',['scripts/check-manifest.mjs']);
  }
  if(job==='unit'){const slot=reservePythonVenv(job);if(!slot.shared)privateVenv=slot.venv;const py=await ensurePythonVenv(slot.venv);if(py)await unit(py);else add('Vitest runner','fail','Python dependency provisioning failed');}
  if(job==='regeneration')await regen();
  if(Object.hasOwn(browserGroups,job))await browser();
 }else missing(job+' checks','npm ci failed');
}catch(e){if(e!==cancelled)add(job,'fail',String(e.stack??e));}
// Cleanup only after the active process group has been stopped. Do not write a
// successful-looking summary for a cancelled job, and preserve signal semantics.
if(cancellationSignal){
 releaseOwnedTemps();
 process.exitCode=128+osConstants.signals[cancellationSignal];
 for(const [signal,handler] of handlers)process.off(signal,handler);
 process.kill(process.pid,cancellationSignal);
}else{
const counts=Object.fromEntries(['pass','fail','not_checked'].map(k=>[k,results.filter(x=>x.status===k).length]));
const report={job,counts,results,commands};fs.writeFileSync(path.join(folder,'summary.json'),JSON.stringify(report,null,2));
const lines=[`### ${job}: ${counts.pass} pass, ${counts.fail} fail, ${counts.not_checked} not checked`,...results.filter(x=>x.status==='fail').map(x=>'- FAIL: '+x.name),...results.filter(x=>x.status==='not_checked').slice(0,8).map(x=>'- NOT CHECKED: '+x.name),...(counts.not_checked>8?[`- +${counts.not_checked-8} not checked; see artifact`]:[])];
console.log(lines.join('\n'));if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,lines.join('\n')+'\n');
process.exitCode=counts.fail?1:0;
}
