#!/usr/bin/env node
// A thin local-only orchestrator; the existing tools remain the authority for checks.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { listIds, loadConfig } from '../tools/building-kit/lib/config.mjs';
import { quietUntil } from '../tools/building-kit/lib/quiet.mjs';
import { formatSummary } from './tool-report.mjs';

if(process.argv[2]==='gpu'){
  const {gpu}=await import('./tool-gpu.mjs');
  process.exit(await gpu(process.argv.slice(3)));
}
const waitForQuiet=async()=>{while(quietUntil()!==null)await new Promise(r=>setTimeout(r,3000));};
const root = fileURLToPath(new URL('../', import.meta.url));
const rel = p => path.relative(root, p).replaceAll(path.sep,'/');
fs.mkdirSync(path.join(root, 'output/tool-reports'), { recursive: true });
const folder = fs.mkdtempSync(path.join(root, 'output/tool-reports/run-')); // prepared before invocation
const records = [], steps = [];
const editor = 'scripts/world-placement/cli.mjs';
const add = (name,status,detail='',location='') => records.push({name,status,detail,location});
const plain = s => String(s ?? '').replace(/\x1b\[[0-9;]*m/g,'').replace(/\s+/g,' ').trim();
async function run(name,args,cwd=root) {
  await waitForQuiet();
  const start = performance.now(), result = spawnSync(process.execPath,args,{cwd,encoding:'utf8',maxBuffer:64*1024*1024,env:{...process.env,NO_COLOR:'1',FORCE_COLOR:'0'}});
  const stdout=result.stdout??'', stderr=result.stderr??'', text=stdout+stderr+(result.error ? '\n'+String(result.error) : '');
  const file=path.join(folder,`${steps.length+1}-${name.replace(/[^a-z0-9-]/gi,'-')}.log`);
  fs.writeFileSync(file,text);
  const step={name,args,code:result.status??1,stdout,stderr,text,file:rel(file),milliseconds:Math.round(performance.now()-start)};
  steps.push({name,args,code:step.code,log:step.file,milliseconds:step.milliseconds,characters:text.length});
  return step;
}
const commandResult = (r) => add(r.name,r.code===0?'pass':'fail',r.code===0?'exit 0':plain(r.stderr||r.stdout).slice(-200),r.file);
async function building(id, pictures=false) {
  const ids=id==='all'?listIds():[id];
  for (const id of ids) {
    let c; try{c=loadConfig(id);}catch(e){add(`building ${id}`,'fail',String(e.message));continue;}
    const missing=['near','far'].filter(lod=>!fs.existsSync(c.files[lod]));
    if(missing.length){add(`building ${id}`,'not_checked',`missing ${missing.join(', ')} GLB; branch/root not available`);continue;}
    const out=path.join(folder,'buildings');
    const r=await run(`building-${id}`,['tools/building-kit/kit.mjs',pictures?'check':'verify',id,'--out',out]);
    const file=path.join(out,id,'report.json');
    if(!fs.existsSync(file)){add(`building ${id}`,'fail','no report; exit '+r.code,r.file);continue;}
    try{
      const data=JSON.parse(fs.readFileSync(file,'utf8'));
      if(data.id!==id||!Array.isArray(data.checks)||!data.checks.length) throw Error('missing or invalid check records');
      const before=records.length;
      for(const check of data.checks){
        if(check.result==='info')continue;
        const status={'pass':'pass','fail':'fail','accepted':'not_checked','not checked':'not_checked'}[check.result];
        if(!status)throw Error('unknown status '+check.result);
        add(`${id} ${check.lod?check.lod+' ':''}${check.name}`,status,(check.result==='accepted'?'accepted, not passed: ':'')+check.detail,rel(file));
      }
      if(records.length===before) add(id,'not_checked','no checkable results',rel(file));
      if(r.code!==0&&!records.slice(before).some(x=>x.status==='fail'))add(id,'fail','tool exited '+r.code,r.file);
    }catch(e){add(id,'fail',e.message,r.file);}
  }
}
function readWorldFull(output){
  const j=JSON.parse(output);
  if(!j.log)return j;
  if(typeof j.log!=='string'||!/^output\/world-placement\/[0-9]+-[0-9a-f-]+\.log$/.test(j.log))throw Error('invalid placement report location');
  const file=path.resolve(root,j.log),folder=path.join(root,'output','world-placement');
  if(!fs.existsSync(file)||fs.lstatSync(file).isSymbolicLink()||fs.realpathSync(file)!==path.join(fs.realpathSync(folder),path.basename(file)))throw Error('unsafe placement report');
  return JSON.parse(fs.readFileSync(file,'utf8'));
}
async function world(args, full=false) {
  if(!fs.existsSync(path.join(root,editor))){add('world placement','not_checked','editor CLI patch not installed; apply the prior EDITOR patch');return;}
  const r=await run('world-check',[editor,'check',...args,'--json']);
  try{
    const j=readWorldFull(r.stdout);
    if(!Array.isArray(j.results)||!j.results.length)throw Error(j.error??'no placement results');
    const before=records.length;
    for(const entity of j.results)for(const check of entity.checks){
      if(!['pass','fail','not_checked'].includes(check.status))throw Error('invalid placement status');
      add(`${entity.type} ${entity.id} ${check.check}`,check.status,check.detail,r.file);
    }
    if(records.length===before) add('world placement','not_checked','no check records',r.file);
    if(r.code!==0&&!records.slice(before).some(x=>x.status==='fail')){
      if(r.code===2)add('world placement','not_checked','placement checks incomplete (not_checked present)',r.file);
      else add('world placement','fail','tool exited '+r.code,r.file);
    }
    // The EDITOR command defaults to overridden entries when an override exists.
    // For check all, enumerate the existing CLI's list and explicitly call check for every omitted ID.
    if(full && args.length===1 && fs.existsSync(path.join(root,'data/world-placement-overrides.json'))){
      const listed=await run('world-list',[editor,'list',args[0],'--json']);
      const all=readWorldFull(listed.stdout);
      if(listed.code!==0||!Array.isArray(all))throw Error('cannot enumerate all placement IDs');
      const observed=new Set(j.results.map(x=>x.id));
      for(const row of all)if(!observed.has(row.id))await world([args[0],row.id]);
    }
  }catch(e){add('world placement','fail',e.message,r.file);}
}
async function vitest(files=[]) {
  const json=path.join(folder,'vitest.json'), r=await run('vitest',['node_modules/vitest/vitest.mjs','run','--maxWorkers=2','--minWorkers=1',...files,'--reporter=json','--outputFile='+json]);
  try{
    const j=JSON.parse(fs.readFileSync(json,'utf8'));
    let count=0, failed=0;
    for(const suite of j.testResults)for(const t of suite.assertionResults){
      count++;
      const status=t.status==='passed'?'pass':t.status==='failed'?'fail':'not_checked';
      if(status==='fail')failed++;
      add(t.fullName,status,status==='fail'?(t.failureMessages??[]).join('\n'):t.status,rel(suite.name));
    }
    if(!count)add('vitest','not_checked','no tests reported',r.file);
    if(r.code!==0&&!failed)add('vitest process','fail','exit '+r.code,r.file);
  }catch(e){add('vitest','fail',e.message,r.file);}
}
async function kitTests(){
  const files=fs.readdirSync(path.join(root,'tools/building-kit/test')).filter(f=>f.endsWith('.test.mjs')).map(f=>'tools/building-kit/test/'+f);
  const r=await run('building-kit-tests',['--test','--test-reporter=tap',...files]);
  const matches=[...r.stdout.matchAll(/^(not ok|ok) \d+ - (.+)$/gm)];
  for(const [,s,name] of matches)add(name,s==='not ok'?'fail':/# (SKIP|TODO)/.test(name)?'not_checked':'pass','Node test',r.file);
  if(!matches.length||r.code!==0&&!matches.some(m=>m[1]==='not ok'))add('building kit tests','fail','missing test results or exit '+r.code,r.file);
}
async function buildAndLicense(){
  const b=await run('build-tsc',['node_modules/typescript/bin/tsc','--noEmit']);commandResult(b);
  if(b.code===0){const v=await run('build-vite',['node_modules/vite/bin/vite.js','build']);commandResult(v);
    if(v.code===0)commandResult(await run('licenses',['scripts/check-world-licenses.mjs']));
    else add('licenses','not_checked','build failed');
  }else{add('vite build','not_checked','typecheck failed');add('licenses','not_checked','build failed');}
  commandResult(await run('manifest',['scripts/check-manifest.mjs']));
}
function gitFiles(base){
  const git=(args)=>{const r=spawnSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:8*1024*1024});if(r.status!==0)throw Error(r.stderr||'git failed');return r.stdout;};
  const commit=git(['rev-parse','--verify','--end-of-options',`${base??'HEAD'}^{commit}`]).trim();
  if(!/^[a-f0-9]{40,64}$/.test(commit))throw Error('invalid base commit');
  return [...new Set([...git(['diff','--name-only','-z',commit,'--']).split('\0'),...git(['ls-files','--others','--exclude-standard','-z']).split('\0')])].filter(Boolean).sort();
}
async function changed(base){
  let files;try{files=gitFiles(base);}catch(e){add('changed files','fail',e.message);return;}
  if(!files.length){add('changed files','not_checked','no changed files against '+(base??'HEAD'));return;}
  add('changed files','pass',`${files.length} files against ${base??'HEAD'}`);
  // Let the previously delivered editor determine the affected Vitest set;
  // missing/unknown mapping requires full validation, not a guessed subset.
  if(fs.existsSync(path.join(root,editor))){
    const r=await run('affected-plan',[editor,'test','--plan',...files,'--json']);
    try{
      const j=JSON.parse(r.stdout);
      if(r.code===0&&j.all===false&&Array.isArray(j.files)&&j.files.length){
        add('full Vitest suite','not_checked',j.reason,r.file);
        await vitest(j.files); await kitTests(); await world(['building'],true); await world(['sign'],true); await world(['furniture'],true); await building('all'); await regeneration(); await buildAndLicense(); return;
      }
    }catch{}
  }else add('affected-test mapping','not_checked','editor CLI patch not installed; running full suite');
  await all();
}
async function scene(target='all'){
  const r=await run('scene',['scripts/scene-checks.mjs',target,'--json']);
  try{
    const j=JSON.parse(r.stdout);
    if(j.error)throw Error(j.error);
    if(!Array.isArray(j.results)||!j.results.length)throw Error('no scene results');
    const before=records.length;
    for(const b of j.results)for(const c of b.checks){
      const status={'pass':'pass','fail':'fail','not_checked':'not_checked','not checked':'not_checked'}[c.result];
      if(!status)throw Error('unknown status '+c.result);
      add(`${b.id} ${c.name}`,status,c.detail,r.file);
    }
    if(records.length===before)add('scene check','not_checked','no checkable results',r.file);
    if(r.code!==0&&!records.slice(before).some(x=>x.status==='fail'))add('scene check','fail','tool exited '+r.code,r.file);
  }catch(e){add('scene check','fail',e.message,r.file);}
}
async function regeneration(){
  commandResult(await run('road-ground-clearance',['scripts/world/check-road-ground.mjs','--check']));
  const rawOsmCandidates=[process.env.OSM_RAW_XML,process.env.SIGN_OSM,path.join(root,'data/osm/campus-raw.osm.xml'),path.join(process.env.VD_GEODATA_CACHE||path.join(os.homedir(),'.cache','vaihingen-drive-geodata'),'osm','campus-v03-raw.osm.xml')].filter(Boolean);
  const rawOsm=rawOsmCandidates.find(file=>fs.existsSync(file));
  if(rawOsm&&fs.existsSync(path.join(root,'scripts/world/road-grade-sources.mjs')))commandResult(await run('road-grade-sources',['scripts/world/road-grade-sources.mjs','--check','--osm',path.resolve(rawOsm)]));
  else add('road-grade-sources','not_checked','pinned OSM XML unavailable; set OSM_RAW_XML or place the cached campus-v03-raw.osm.xml');
  const scripts=['experiments/v04-buildings/scripts/build-materials.mjs','scripts/buildings/build-buildings.mjs','experiments/v04-station/scripts/build-station.mjs','scripts/station/build-station.mjs','experiments/v04-iz/scripts/build.mjs','experiments/v04-iz/scripts/build-colliders.mjs','experiments/v04-mensa/scripts/build.mjs','experiments/v04-iwz1/scripts/build.mjs','experiments/v04-iwz1/scripts/colliders.mjs','experiments/v04-iwz2/scripts/build.mjs','experiments/v04-generator/scripts/make-all.mjs'];
  // Include all subsequently integrated standalone v0.4 model experiments.
  // Their build.mjs interface follows the deterministic --check convention.
  const experiments=fs.readdirSync(path.join(root,'experiments'),{withFileTypes:true})
    .filter(d=>d.isDirectory()&&/^v04-[a-zA-Z0-9-]+$/.test(d.name)).map(d=>'experiments/'+d.name+'/scripts').sort();
  const modelBuilds=experiments.map(dir=>dir+'/build.mjs').filter(file=>fs.existsSync(path.join(root,file)));
  for(const script of new Set([...scripts,...modelBuilds]))if(fs.existsSync(path.join(root,script)))commandResult(await run('rebuild '+script,[script,'--check']));
  for(const script of experiments.map(dir=>dir+'/model.test.mjs').filter(file=>fs.existsSync(path.join(root,file))))
    commandResult(await run('model test '+script,['--test',script]));
  const mensaTests='experiments/v04-mensa/test';
  if(fs.existsSync(path.join(root,mensaTests))){
    const files=fs.readdirSync(path.join(root,mensaTests)).filter(file=>file.endsWith('.test.mjs')).sort().map(file=>mensaTests+'/'+file);
    if(files.length)commandResult(await run('mensa model tests',['--test',...files]));
  }
  for(const script of ['experiments/v04-buildings/scripts/build-models.mjs','experiments/v04-library/scripts/build-models.mjs','experiments/nwz-sculta/scripts/build-models.mjs','experiments/nwz1-sculta/build-models.mjs'])if(fs.existsSync(path.join(root,script))){
    if(process.env.SCULTA||fs.existsSync(path.join(root,'.tools/sculta-0.6.0/sculta.exe')))commandResult(await run('rebuild '+script,[script,'--check']));
    else add('rebuild '+script,'not_checked','Sculta not installed (set SCULTA)');
  }
  if(fs.existsSync(path.join(root,'scripts/build-signs.mjs'))){
    const signs=process.env.SIGN_RESEARCH,osm=process.env.SIGN_OSM;
    if(signs&&osm&&fs.existsSync(signs)&&fs.existsSync(osm))commandResult(await run('sign-source-regeneration',['scripts/build-signs.mjs','--signs',path.resolve(signs),'--osm',path.resolve(osm),'--check']));
    else add('sign-source-regeneration','not_checked','private source and pinned OSM unavailable; provide SIGN_RESEARCH and SIGN_OSM paths');
  }
  if(fs.existsSync(path.join(root,'scripts/build-street-furniture.mjs'))){
    const pinned=JSON.parse(fs.readFileSync(path.join(root,'data/osm/SOURCE.json'),'utf8'));
    const candidates=[process.env.STREET_FURNITURE_OSM,process.env.SIGN_OSM,path.join(root,pinned.rawXmlPath||'data/osm/campus-raw.osm.xml'),path.join(process.env.VD_GEODATA_CACHE||path.join(os.homedir(),'.cache','vaihingen-drive-geodata'),'osm','campus-v03-raw.osm.xml')].filter(Boolean);
    const osm=candidates.find(file=>fs.existsSync(file));
    if(osm)commandResult(await run('street-furniture-regeneration',['scripts/build-street-furniture.mjs','--osm',path.resolve(osm),'--check']));
    else add('street-furniture-regeneration','not_checked','pinned OSM XML unavailable; set STREET_FURNITURE_OSM');
  }
  if(fs.existsSync(path.join(root,'scripts/station/test-delivery-geometry.mjs')))commandResult(await run('station-delivery-geometry',['--test','scripts/station/test-delivery-geometry.mjs']));
  if(fs.existsSync(path.join(root,'experiments/v04-station/scripts/test-opening.mjs')))commandResult(await run('station-opening-physics',['experiments/v04-station/scripts/test-opening.mjs']));
  await scene('all');
}
async function all(){await vitest();await kitTests();await world(['building'],true);await world(['sign'],true);await world(['furniture'],true);await building('all');await regeneration();await buildAndLicense();}
const args=process.argv.slice(2);
const json=args.includes('--json'); if(json)args.splice(args.indexOf('--json'),1);
try{
  if(args[0]==='building'&&args[1]==='check'&&args.length===3)await building(args[2],true);
  else if(args.join(' ')==='check world'||args.join(' ')==='world check'){await world([]);commandResult(await run('road-ground-clearance',['scripts/world/check-road-ground.mjs','--check']));}
  else if(args[0]==='check'&&args[1]==='scene'&&(args.length===2||args.length===3))await scene(args[2]??'all');
  else if(args[0]==='world'&&args[1]==='check'&&args.length<=4)await world(args.slice(2));
  else if(args[0]==='check'&&args[1]==='changed'&&(args.length===2||args.length===4&&args[2]==='--base'))await changed(args[3]);
  else if(args.join(' ')==='check regeneration')await regeneration();
  else if(args.join(' ')==='check manifest')commandResult(await run('manifest',['scripts/check-manifest.mjs']));
  else if(args.join(' ')==='check files')await buildAndLicense();
  else if(args.join(' ')==='check station')await vitest(['tests/integration/station.test.ts','tests/world/stationLayer.test.ts']);
  else if(args.join(' ')==='check signs')await vitest(['tests/signs/signs.test.ts','tests/signs/generator.test.ts']);
  else if(args.join(' ')==='check props'){
    const street='tests/unit/streetFurniture',files=fs.existsSync(path.join(root,street))?fs.readdirSync(path.join(root,street)).filter(file=>file.endsWith('.test.ts')).sort().map(file=>street+'/'+file):[];
    await vitest(['tests/integration/gate.test.ts','tests/scenery/propsLayer.test.ts','tests/scenery/vegetation.test.ts','tests/scenery/vegetationV2.test.ts',...files]);
  }
  else if(args.join(' ')==='check all')await all();
  else if(args.join(' ')==='check licenses')await buildAndLicense();
  else {add('command','fail','usage: building check <id|all> | check scene [<id>|all] | world check [type [id]] | check changed [--base <commit>] | check all | check regeneration | check station | check signs | check props | check manifest | check files | check licenses | gpu <branch>');}
}catch(e){add('tool','fail',String(e.stack??e));}
const counts=Object.fromEntries(['pass','fail','not_checked'].map(k=>[k,records.filter(x=>x.status===k).length]));
const verdict=counts.fail?'FAIL':counts.not_checked||!counts.pass?'INCOMPLETE':'PASS';
const report=path.join(folder,'summary.json'),tmp=report+'.tmp';fs.writeFileSync(tmp,JSON.stringify({verdict,counts,records,steps},null,2),{flag:'wx'});fs.renameSync(tmp,report);
process.stdout.write(json?JSON.stringify({verdict,counts,report:rel(report)})+'\n':formatSummary({verdict,counts,records,steps},rel(report)));
process.exitCode=counts.fail?1:verdict==='INCOMPLETE'?2:0;
