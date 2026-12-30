#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {loadState,setOverride,resetOverride,unlockStale,validateProposal} from './overrides.mjs';
import {checkPlacement} from './check.mjs';
import {affectedTests,runAffected} from './affected.mjs';
import {ADAPTERS,adapterFor,adapterTypes,normalizeAliases} from './adapters.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const types=adapterTypes();
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const fields=Object.fromEntries(types.map(t=>[t,ADAPTERS[t].fields]));
const usage=`world placement CLI (local only)
  list [building|sign|furniture] [--x n --z n [--radius m --kind kind]] (near options for furniture)
  find [furniture] --x n --z n [--radius m] [--kind kind]
  show <building|sign|furniture> <id>
  set <building|sign|furniture> <id> --reason "one line" [--x n --y n --z n --yaw rad --heading rad --switch-distance n --mobile-distance n --height n --total-height n --elevation n]
  remove furniture <id> --reason "one line"
  reset <building|sign|furniture> <id>
  unlock-stale (only a proven-dead local writer lock)
  diff [building|sign|furniture [id]]
  check [building|sign|furniture [id]] [same numeric flags as set, read-only proposal; no reason]
    (without args: overridden entries; if none, all)
  status --x n --z n --heading rad [--profile desktop|mobile --port n --expect-id id --expect-level near|far|fallback]
  verify-build (after npm run build)
  test [--plan] [<changed relative file> ...] (unknown or empty => full suite)
  Add --json to any command. No source JSON files are written.`;
const args=process.argv.slice(2);
const json=args.includes('--json');
function log(value){
  const dir=path.resolve(root,'output/world-placement');
  for(const candidate of [path.resolve(root,'output'),dir]) {
    if(fs.existsSync(candidate)){const stat=fs.lstatSync(candidate);if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('unsafe report directory');}
    else fs.mkdirSync(candidate);
  }
  const name=path.join(dir,Date.now()+'-'+randomUUID()+'.log');
  fs.writeFileSync(name,typeof value==='string'?value:JSON.stringify(value,null,2)+'\n',{flag:'wx'});
  return path.relative(root,name).replaceAll('\\','/');
}
const shorten=(s,n=240)=>String(s).length>n?String(s).slice(0,n)+'…':String(s);
const pick=(record,type)=>Object.fromEntries([...(type==='furniture'?['kind','y','osmNodeId']:[]),...fields[type]].map(k=>[k,record[k]]));
function compact(value){
  if(typeof value==='string')return value;
  if(Array.isArray(value))return {items:value.slice(0,12),count:value.length,remaining:Math.max(0,value.length-12)};
  if(value?.counts&&value.results){const findings=value.results.flatMap(r=>r.checks.filter(c=>c.status==='fail'||c.status==='not_checked').map(c=>({type:r.type,id:r.id,...c,detail:shorten(c.detail)})));return {ok:value.ok,complete:value.complete,verdict:value.verdict,counts:value.counts,findings:findings.slice(0,12),remaining:Math.max(0,findings.length-12)};}
  if(value?.original&&value?.effective&&value.type)return {...value,original:pick(value.original,value.type),effective:pick(value.effective,value.type)};
  if(value?.record&&value.type)return {...value,record:pick(value.record,value.type)};
  if(value?.stdout!==undefined||value?.stderr!==undefined){const {stdout,stderr,...summary}=value;return {...summary,outputChars:stdout.length+stderr.length};}
  return value;
}
function write(value){
  if(typeof value==='string'){console.log(value.split(/\r?\n/).slice(0,20).join('\n'));return;}
  const output=compact(value), logFile=log(value);
  if(json){console.log(JSON.stringify({...output,log:logFile}));return;}
  let lines=Object.entries(output).map(([k,v])=>k+': '+shorten(JSON.stringify(v),600));
  lines=lines.flatMap(v=>v.split(/\r?\n/));
  if(lines.length>18)lines=[...lines.slice(0,18),'… '+(lines.length-18)+' more lines'];
  console.log([...lines,'Full log: '+logFile].join('\n'));
}
const noOptions=(options)=>{if(Object.keys(options).length)throw Error('Unknown options: '+Object.keys(options).join(', '));};
function parse(args) {
  const pos=[],options={};
  for(let i=0;i<args.length;i++){
    const a=args[i];
    if(a==='--json')continue;
    if(a==='--plan'){if(options.plan!==undefined)throw Error('Duplicate --plan');options.plan=true;continue;}
    if(!a.startsWith('--')){pos.push(a);continue;}
    if(!/^--[a-z][a-z-]*$/.test(a)||i+1>=args.length||args[i+1].startsWith('--'))throw Error(`Invalid or missing value: ${a}`);
    const key=a.slice(2);
    if(Object.hasOwn(options,key))throw Error(`Duplicate option: ${a}`);
    options[key]=args[++i];
  }
  return {pos,options};
}
function numeric(raw,key) {
  if(typeof raw!=='string'||raw.trim()===''||!Number.isFinite(Number(raw)))throw Error(`--${key} must be finite numeric`);
  return Number(raw);
}
const records=(state,type,origin=false)=>{
  if(!types.includes(type))throw Error('Invalid type: '+type);
  return origin?state.originals[type]:state.records[type];
};
function pair(state,type,id) {
  if(!id)throw Error('Missing id');
  const original=records(state,type,true).find(r=>r.id===id);
  const effective=records(state,type).find(r=>r.id===id);
  if(!original||!effective)throw Error(`Unknown ${type} ID: ${id}`);
  const override=state.overrides?.[type]?.[id]??null;
  return {type,id,original,effective,override};
}
function selection(state,pos,changedOnly=false){
  if(pos.length>2)throw Error('Too many arguments');
  const selectedTypes=pos[0]?[pos[0]]:types;
  for(const t of selectedTypes)records(state,t);
  if(pos.length===2)return [pair(state,pos[0],pos[1])];
  const list=selectedTypes.flatMap(t=>records(state,t).map(r=>pair(state,t,r.id)));
  return changedOnly&&list.some(r=>r.override)?list.filter(r=>r.override):list;
}
function makeChanges(type,options,requireReason=true) {
  const spec=adapterFor(type),changes={},used={};
  for(const k of Object.keys(options))if(k!=='reason'&&!Object.hasOwn(spec.flags,k))throw Error(`Unknown ${type} option --${k}`);
  const reason=options.reason;
  if(requireReason&&typeof reason!=='string')throw Error('set requires --reason');
  if(!requireReason&&reason!==undefined)throw Error('check preview does not accept --reason');
  for(const [flag,field] of Object.entries(spec.flags))if(options[flag]!==undefined){
    if(used[field])throw Error(`Use only one of --${used[field]} or --${flag}`);
    used[field]=flag;
    changes[field]=numeric(options[flag],flag);
  }
  if(!Object.keys(changes).length)throw Error('No placement values specified');
  return {changes,reason};
}
function furnitureNear(state,options,requireSpot){
  for(const k of Object.keys(options))if(!['x','z','radius','kind'].includes(k))throw Error('Unknown near option --'+k);
  const has=options.x!==undefined||options.z!==undefined;
  if(requireSpot&&!has)throw Error('find requires --x and --z');
  if(has&&(options.x===undefined||options.z===undefined))throw Error('--x and --z must be supplied together');
  const radius=options.radius===undefined?25:numeric(options.radius,'radius');
  if(radius<0)throw Error('--radius must not be negative');
  if(!has)throw Error('near search requires --x and --z');
  const x=numeric(options.x,'x'),z=numeric(options.z,'z');
  return records(state,'furniture')
    .filter(row=>row.removed!==true&&(options.kind===undefined||row.kind===options.kind))
    .map(row=>({type:'furniture',id:row.id,kind:row.kind,x:row.x,z:row.z,heading:row.heading,distance:Math.round(Math.hypot(row.x-x,row.z-z)*100)/100,overridden:Object.hasOwn(state.overrides.furniture??{},row.id)}))
    .filter(row=>row.distance<=radius)
    .sort((a,b)=>a.distance-b.distance||a.id.localeCompare(b.id));
}
async function main(){
  const {pos,options}=parse(args);
  const action=pos.shift();
  if(!action||action==='help'){write(usage);return;}
  if(action==='test'){
    const {plan,...other}=options;noOptions(other);
    if(plan){write(affectedTests(root,pos));return;}
    const r=runAffected(root,pos);
    write(r);
    process.exitCode=r.exitCode;return;
  }
  if(action==='status'){
    if(pos.length)throw Error('status accepts flags only');
    const allowed=['x','z','heading','profile','port','expect-id','expect-level'];
    for(const k of Object.keys(options))if(!allowed.includes(k))throw Error('Unknown status option --'+k);
    const {inspectWorld}=await import('./status.mjs');
    const r=await inspectWorld(root,{x:numeric(options.x,'x'),z:numeric(options.z,'z'),heading:numeric(options.heading,'heading'),profile:options.profile,
      port:options.port===undefined?undefined:numeric(options.port,'port'),expectId:options['expect-id'],expectLevel:options['expect-level']});
    write(r);if(!r.ok)process.exitCode=1;return;
  }
  if(action==='verify-build'){noOptions(options);if(pos.length)throw Error('verify-build takes no arguments');const {verifyPublicDist}=await import('./verify-dist.mjs');write(verifyPublicDist(root));return;}
  if(action==='unlock-stale'){noOptions(options);if(pos.length)throw Error('unlock-stale takes no arguments');write(unlockStale(root));return;}
  const state=loadState(root);
  if(action==='set'){
    if(pos.length!==2)throw Error('set requires type and id');
    const p=pair(state,...pos), {changes,reason}=makeChanges(p.type,options);
    write({type:p.type,id:p.id,...setOverride(root,p.type,p.id,changes,reason)});return;
  }
  if(action==='remove'){
    if(pos.length!==2)throw Error('remove requires type and id');
    const p=pair(state,...pos);
    if(p.type!=='furniture')throw Error('remove supports furniture only');
    for(const k of Object.keys(options))if(k!=='reason')throw Error('Unknown remove option --'+k);
    if(typeof options.reason!=='string')throw Error('remove requires --reason');
    write({type:p.type,id:p.id,...setOverride(root,p.type,p.id,{removed:true},options.reason)});return;
  }
  if(action==='reset'){
    if(pos.length!==2)throw Error('reset requires type and id');
    noOptions(options);
    const p=pair(state,...pos);write({type:p.type,id:p.id,...resetOverride(root,p.type,p.id)});return;
  }
  if(action==='list'){
    if(pos.length>1)throw Error('list accepts only optional type');
    if(Object.keys(options).length){
      if(pos[0]!=='furniture')throw Error('list near options require furniture type');
      write(furnitureNear(state,options,false));return;
    }
    write(selection(state,pos).map(({type,id,effective,override})=>({type,id,label:effective.label??effective.type??effective.kind,overridden:!!override,...(type==='furniture'?{kind:effective.kind,x:effective.x,y:effective.y,z:effective.z,heading:effective.heading,removed:effective.removed===true}:{})})));
    return;
  }
  if(action==='find'){
    if(pos.length>1)throw Error('find accepts only optional furniture type');
    if(pos[0]!==undefined&&pos[0]!=='furniture')throw Error('find supports furniture only');
    write(furnitureNear(state,options,true));return;
  }
  if(action!=='check')noOptions(options);
  if(action==='show'){
    if(pos.length!==2)throw Error('show requires type and id');
    write(pair(state,...pos));return;
  }
  if(action==='diff'){
    const explicit=pos.length===2;
    write(selection(state,pos).filter(r=>explicit||r.override).map(({type,id,original,effective,override})=>({
      type,id,reason:override?.reason??null,changes:Object.fromEntries(fields[type].filter(f=>!equal(original[f],effective[f])).map(f=>[f,{before:original[f]??null,after:effective[f]??null}]))
    })));return;
  }
  if(action==='check'){
    let selected=selection(state,pos,true);
    if(Object.keys(options).length){
      if(pos.length!==2)throw Error('check proposal requires explicit type and id');
      const p=selected[0],{changes}=makeChanges(p.type,options,false);
      p.effective={...p.effective,...normalizeAliases(p.type,changes,p.effective)};
      try{const validated=validateProposal(root,p.type,p.id,changes);if(p.type==='furniture')p.effective=validated;}catch(e){p.previewError=String(e.message??e);}
    }
    const results=selected.map(p=>({type:p.type,id:p.id,checks:[...(p.previewError?[{check:'proposal_validation',status:'fail',detail:p.previewError}]:[]),...(adapterFor(p.type).check??checkPlacement)({root,type:p.type,original:p.original,effective:p.effective,buildings:state.buildings,signs:state.signs,furniture:state.furniture})]}));
    const checks=results.flatMap(r=>r.checks);
    const counts=Object.fromEntries(['pass','fail','not_checked','not_applicable'].map(k=>[k,checks.filter(c=>c.status===k).length]));
    const ok=counts.fail===0&&counts.not_checked===0;
    const verdict=counts.fail?'fail':counts.not_checked?'incomplete':'pass';
    write({ok,complete:counts.not_checked===0,verdict,counts,results});
    if(!ok)process.exitCode=counts.fail?1:2;
    return;
  }
  throw Error('Unknown action: '+action);
}
main().catch(err=>{if(json)console.log(JSON.stringify({ok:false,error:String(err.message??err)}));else console.error(String(err.message??err));process.exitCode=1;});
