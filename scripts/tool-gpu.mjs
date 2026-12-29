/** Read-only same-repository GPU review, external mutation impossible. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { quietUntil } from '../tools/building-kit/lib/quiet.mjs';
const ROOT=fileURLToPath(new URL('../',import.meta.url));
const REMOTE='https://github.com/vbn930/0711-drive.git';
const BASE='v0.4-integration-review';
const wait=async()=>{while(quietUntil()!==null)await new Promise(r=>setTimeout(r,3000));};
const clean=x=>String(x??'').replace(/\x1b\[[0-9;]*m/g,'').replace(/\s+/g,' ').trim();
const short=(x,n=220)=>clean(x).slice(0,n);
const digest=f=>fs.existsSync(f)?crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'):null;
const validBranch=s=>typeof s==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(s)&&!s.includes('..')&&!s.includes('//')&&!s.endsWith('/')&&!s.startsWith('refs/')&&!s.endsWith('.lock');
export function parseGpuArgs(argv){
  const [branch,...rest]=argv; const options={branch,base:BASE,runs:0,json:false}; const seen=new Set();
  if(!validBranch(branch))throw Error('GPU requires a branch name from vbn930/0711-drive; forks/URLs/refs prohibited');
  for(let i=0;i<rest.length;i++){
    const k=rest[i];if(seen.has(k))throw Error('duplicate '+k);seen.add(k);
    if(k==='--json')options.json=true;
    else if(k==='--base'&&validBranch(rest[i+1]))options.base=rest[++i];
    else if(k==='--runs'&&/^[1-9]$/.test(rest[i+1]??''))options.runs=+rest[++i];
    else throw Error('usage: gpu <branch> [--base <branch>] [--runs 1..9] [--json]');
  }
  return options;
}
export function flatten(suites, parent=[]){return suites.flatMap(s=>{const names=[...parent,s.title].filter(Boolean);return [...(s.specs??[]).flatMap(p=>p.tests.map(t=>({name:[...names,p.title].join(' › '),browser:t.projectName??t.projectId??'unknown',expected:t.expectedStatus,status:t.status,results:t.results??[]}))),...flatten(s.suites??[],names)];});}
export function tally(report){const tests=flatten(report.suites??[]);return tests.map(t=>{const status=t.status==='skipped'||t.expected==='skipped'?'not_checked':t.status==='expected'&&t.expected==='passed'?'pass':'fail';const result=t.results.at(-1);const errors=(result?.errors??(result?.error?[result.error]:[])).map(e=>e.message??e.stack??String(e));return {...t,status,actual:result?.status??'not run',errors};});}
const originOk=s=>['https://github.com/vbn930/0711-drive.git','https://github.com/vbn930/0711-drive','git@github.com:vbn930/0711-drive.git','ssh://git@github.com/vbn930/0711-drive.git'].includes(s.trim());
export function metricSummary({tag,browser,file,valid,data}){
  const rows=Array.isArray(data)?data:Object.values(data.spots??data);
  const profile=data.profile??(/mobile/i.test(file)?'mobile':/desktop/i.test(file)?'desktop':null);
  return {tag,browser,file,profile,valid,initialBytes:Number.isFinite(data.playableMiB)?Math.round(data.playableMiB*1048576):data.initialBytes??null,triangles:data.triangles??(Math.max(0,...rows.map(x=>x?.triangles??x?.peakTris??x?.stats?.triangles??0))||null),longestFrameMs:data.maxMs??data.frames?.maxMs??null};
}
export async function gpu(argv){
  let opts;try{opts=parseGpuArgs(argv);}catch(e){console.error(e.message);return 2;}
  fs.mkdirSync(path.join(ROOT,'output/tool-reports'),{recursive:true});const folder=fs.mkdtempSync(path.join(ROOT,'output/tool-reports/gpu-'));
  const report={options:opts,commands:[],tests:[],metrics:[],invalid:[],pictures:[],failures:[]};let serial=0;
  function log(name,exe,args,cwd=ROOT,extra={}){
    const started=performance.now(),env={...process.env,...extra,NO_COLOR:'1',FORCE_COLOR:'0'};
    delete env.BUILDING_KIT_ROOTS;delete env.QUIET_LOCK_TOKEN;
    const r=spawnSync(exe,args,{cwd,encoding:'utf8',env,maxBuffer:64*1024*1024,windowsHide:true});
    const stdout=r.stdout??'',stderr=r.stderr??'',code=r.status??1,file=path.join(folder,`${++serial}-${name.replace(/[^\w-]/g,'-')}.log`);
    fs.writeFileSync(file,stdout+stderr+(r.error?String(r.error):''));report.commands.push({name,code,milliseconds:Math.round(performance.now()-started),characters:stdout.length+stderr.length,log:path.relative(folder,file)});
    return {code,stdout,stderr};
  }
  const check=(name,r)=>{if(r.code){report.failures.push({name,expected:'exit 0',actual:`exit ${r.code}: ${short(r.stderr||r.stdout)}`});return false;}return true;};
  async function checked(name,exe,args,cwd=ROOT,env={}){await wait();return check(name,log(name,exe,args,cwd,env));}
  async function clone(branch,label){
    const ref='refs/heads/'+branch;await wait();const r=log(label+'-branch','git',['ls-remote','--exit-code','--heads',REMOTE,ref]);
    if(!check('remote branch '+branch,r)||!r.stdout.trim().split(/\s+/).includes(ref))throw Error('No exact same-repository branch '+branch);
    const dir=path.join(folder,label);
    if(!await checked(label+'-clone','git',['clone','--depth','1','--no-tags','--single-branch','--branch',branch,'--',REMOTE,dir]))throw Error('clone failed');
    const head=log(label+'-head','git',['rev-parse','HEAD'],dir).stdout.trim();
    if(head!==r.stdout.trim().split(/\s+/)[0])throw Error('branch moved during checkout; rerun');
    const npm=process.env.npm_execpath??path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
    if(!fs.existsSync(npm))throw Error('npm-cli.js not found; invoke using npm run tool');
    if(!await checked(label+'-npm',process.execPath,[npm,'ci'],dir))throw Error('npm ci failed');
    if(!await checked(label+'-build',process.execPath,[npm,'run','build'],dir))throw Error('build failed');
    return {dir,head,label};
  }
  async function browsers(c,tag,grep){
    // Edge project intentionally runs @smoke only; frame tests run in Chrome.
    const projects=grep?['chrome']:['chrome','msedge'];
    if(grep)report.invalid.push({tag,browser:'msedge',reason:'not checked: existing Edge project is smoke-only'});
    for(const browser of projects){
      await wait();const file=path.join(folder,`${tag}-${browser}.json`),out=path.join(c.dir,'output','playwright');
      if(fs.existsSync(out))fs.renameSync(out,path.join(c.dir,'output',`playwright-before-${tag}-${browser}`));
      const args=['scripts/display-guard.mjs','--',process.execPath,'node_modules/playwright/cli.js','test','--project',browser,'--workers=1','--reporter=json']; if(grep)args.push('--grep',grep);
      const r=log(tag+'-'+browser,process.execPath,args,c.dir,{PLAYWRIGHT_JSON_OUTPUT_FILE:file});
      let display;for(const line of r.stdout.split(/\r?\n/)){const m=/^DISPLAY (?:VALID|INVALID) (\{.*\})$/.exec(line);if(m)try{display=JSON.parse(m[1]);}catch{}}
      if(!display?.valid)report.invalid.push({tag,browser,reason:display?.reasons?.join('; ')??'missing display/quiet evidence'});
      if(!fs.existsSync(file)){report.failures.push({name:tag+' '+browser,expected:'browser report',actual:'no JSON report, exit '+r.code});continue;}
      try{const j=JSON.parse(fs.readFileSync(file,'utf8')),tests=tally(j);if(!tests.length)throw Error('empty test report');
        for(const t of tests){report.tests.push({tag,browser,...t});if(t.status==='fail')report.failures.push({name:tag+' '+browser+' '+t.name,expected:t.expected,actual:t.actual,detail:t.errors.join('\n')});}
        if(r.code&&!tests.some(t=>t.status==='fail')&&display?.valid)report.failures.push({name:tag+' '+browser,expected:'exit 0',actual:'exit '+r.code});
        for(const f of fs.existsSync(out)?fs.readdirSync(out):[]){if(!/^(budgets|frames|station).*\.json$/i.test(f))continue;const j=JSON.parse(fs.readFileSync(path.join(out,f),'utf8'));report.metrics.push({tag,browser,file:f,valid:!!display?.valid,data:j});}
      }catch(e){report.failures.push({name:tag+' '+browser,expected:'valid report',actual:e.message});}
    }
  }
  function configs(dir){const d=path.join(dir,'tools/building-kit/buildings');if(!fs.existsSync(d))return new Map();return new Map(fs.readdirSync(d).filter(f=>f.endsWith('.json')).map(f=>{const p=path.join(d,f),c=JSON.parse(fs.readFileSync(p,'utf8'));const source=x=>typeof x==='string'&&!path.isAbsolute(x)&&!path.win32.isAbsolute(x)&&!x.split(/[\\/]/).includes('..')?digest(path.resolve(dir,x)):null;return[c.id,{c,hash:digest(p),near:source(c.near),far:source(c.far)}];}));}
  async function shots(c,base){const a=configs(base.dir),b=configs(c.dir),out=path.join(folder,'pictures');for(const [id,n] of b){const old=a.get(id);if(old&&n.hash===old.hash&&n.near===old.near&&n.far===old.far)continue;
      if(!n.near||!n.far){report.failures.push({name:'pictures '+id,expected:'both GLBs',actual:'missing '+(!n.near?'near ':'')+(!n.far?'far':'')});continue;}
      const passed=await checked('pictures-'+id,process.execPath,['tools/building-kit/kit.mjs','shots',id,'--out',out],c.dir);
      const dir=path.join(out,id,'pictures'),files=fs.existsSync(dir)?fs.readdirSync(dir).filter(x=>x.endsWith('.jpg')):[];
      if(passed&&files.length)report.pictures.push({id,count:files.length,path:path.relative(folder,dir)});else if(passed)report.failures.push({name:'pictures '+id,expected:'non-empty screenshot bundle',actual:'no JPEG'});
    }
    for(const [id] of a)if(!b.has(id))report.invalid.push({tag:'pictures',browser:'-',reason:'building removed from kit: '+id});
  }
  try{
    const origin=log('origin','git',['remote','get-url','origin']);if(origin.code||!originOk(origin.stdout))throw Error('not the authorized repository origin; forks rejected');
    if(process.platform!=='win32'){report.invalid.push({tag:'gpu',browser:'all',reason:'Windows display guard required; GPU not checked'});}
    else{const candidate=await clone(opts.branch,'candidate'),baseline=await clone(opts.base,'baseline');report.heads={candidate:candidate.head,baseline:baseline.head};
      await browsers(candidate,'candidate-full');await shots(candidate,baseline);
      for(let i=0;i<opts.runs;i++){for(const c of i%2?[candidate,baseline]:[baseline,candidate])await browsers(c,`${c.label}-frame-${i+1}`,'frame time over a 60 s drive');}
    }
  }catch(e){report.failures.push({name:'gpu',expected:'successful setup',actual:e.message});}
  const counts={};for(const t of report.tests){const k=t.tag+' '+t.browser;const c=counts[k]??={pass:0,fail:0,not_checked:0};c[t.status]++;}
  const metrics=report.metrics.map(metricSummary);
  report.counts=counts;report.metricSummary=metrics;const verdict=report.failures.length?'FAIL':report.invalid.some(x=>!x.reason.startsWith('not checked: existing Edge'))||!report.tests.length?'INCOMPLETE':'PASS';report.verdict=verdict;
  const file=path.join(folder,'summary.json'),tmp=file+'.tmp';
  // Always include both browsers in the condensed total and all detail in the ignored JSON.
  const aggregate={};for(const [key,c] of Object.entries(counts)){const b=key.split(' ').at(-1),d=aggregate[b]??={pass:0,fail:0,not_checked:0};for(const k of Object.keys(d))d[k]+=c[k];}
  const lines=[`${verdict}: ${report.failures.length} failures, ${report.invalid.length} invalid/not checked, ${report.pictures.length} picture bundles`];
  for(const k of ['chrome','msedge']){const c=aggregate[k];lines.push(c?`${k}: ${c.pass} pass, ${c.fail} fail, ${c.not_checked} skip`:`${k}: 0 pass, 0 fail, not checked`);}
  for(const f of report.failures.slice(0,4))lines.push(`FAIL ${short(f.name,95)} expected ${short(f.expected,45)} actual ${short(f.detail||f.actual,180)}`);
  if(report.failures.length>4)lines.push(`+ ${report.failures.length-4} failures in full report`);
  for(const i of report.invalid.slice(0,2))lines.push(`INVALID ${i.tag} ${i.browser}: ${short(i.reason,150)}`);
  const summaryMetric=(tag,b,profile)=>{const a=metrics.filter(m=>m.tag===tag&&m.browser===b&&m.profile===profile);if(!a.length)return null;return {initialBytes:Math.max(...a.map(m=>m.initialBytes??0)),triangles:Math.max(...a.map(m=>m.triangles??0)),longestFrameMs:Math.max(...a.map(m=>m.longestFrameMs??0)),valid:a.every(m=>m.valid)};};
  for(const b of ['chrome','msedge'])for(const profile of ['desktop','mobile']){const m=summaryMetric('candidate-full',b,profile);if(m)lines.push(`${b}/${profile}: start ${m.initialBytes||'not measured'}B, tris ${m.triangles||'not measured'}, max ${m.longestFrameMs||'not measured'}ms${m.valid?'':' INVALID'}`);}
  const median=a=>{const x=[...a].sort((a,b)=>a-b);return x.length?(x[Math.floor(x.length/2)]+x[Math.floor((x.length-1)/2)])/2:null;};
  report.frameComparisons={};
  if(opts.runs)for(const profile of ['desktop','mobile']){
    const b=metrics.filter(m=>m.tag.startsWith('baseline-frame-')&&m.profile===profile&&m.valid&&m.longestFrameMs!==null).map(m=>m.longestFrameMs);
    const c=metrics.filter(m=>m.tag.startsWith('candidate-frame-')&&m.profile===profile&&m.valid&&m.longestFrameMs!==null).map(m=>m.longestFrameMs);
    report.frameComparisons[profile]={baseline:b,candidate:c,baselineMedian:median(b),candidateMedian:median(c)};
    if(lines.length<18)lines.push(`${profile} max-frame median: ${median(b)??'not measured'} → ${median(c)??'not measured'}ms (${b.length}/${c.length} valid)`);
  }
  lines.push('Pictures: '+path.relative(ROOT,path.join(folder,'pictures')));lines.push('Full report: '+path.relative(ROOT,file));
  const compact={verdict,counts:aggregate,failures:report.failures.length,invalid:report.invalid.length,report:path.relative(ROOT,file),pictures:path.relative(ROOT,path.join(folder,'pictures'))};
  fs.writeFileSync(tmp,JSON.stringify(report,null,2),{flag:'wx'});fs.renameSync(tmp,file);
  console.log(opts.json?JSON.stringify(compact):lines.join('\n'));
  return verdict==='PASS'?0:verdict==='FAIL'?1:2;
}
