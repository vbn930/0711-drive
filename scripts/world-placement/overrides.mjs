import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

const SCHEMA = 'world-placement-overrides/1';
const STORE = 'data/world-placement-overrides.json';
import {ADAPTERS, adapterFor, adapterTypes, buildingPoseChanged, validateRecord, normalizeAliases} from './adapters.mjs';
import {checkPlacement, buildingPoseRefusal} from './check.mjs';
import {applyFurnitureOverrides, furnitureConflict, loadStreetFurnitureWorld, serializeAsset} from '../build-street-furniture.mjs';
const own = (o,k) => Object.hasOwn(o,k);
const fail = message => { throw new Error(`World placement: ${message}`); };
const plain = o => !!o && typeof o === 'object' && !Array.isArray(o) && (Object.getPrototypeOf(o) === Object.prototype || Object.getPrototypeOf(o) === null);
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const validId = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id);
const typeSpec=adapterFor;
function cleanReason(reason) {
  if (typeof reason !== 'string' || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(reason) || !reason.trim() || reason.length > 500) fail('reason must be one nonempty line of at most 500 characters');
  return reason.trim();
}
function rootDir(root) {
  if (typeof root !== 'string' || !root) fail('root must be a directory path');
  const abs = path.resolve(root);
  const st = fs.lstatSync(abs);
  if (!st.isDirectory() || st.isSymbolicLink()) fail('root is not a real directory');
  return fs.realpathSync(abs);
}
/** Fixed internal paths only. Reject symlink at any component below real root. */
function fixed(root, rel, allowMissing = false) {
  let at = root;
  const components = rel.split('/');
  for (let i=0;i<components.length;i++) {
    at = path.join(at,components[i]);
    const last = i === components.length-1;
    let st;
    try { st = fs.lstatSync(at); } catch (error) {
      if (last && allowMissing && error.code === 'ENOENT') return at;
      throw error;
    }
    if (st.isSymbolicLink() || (last ? !st.isFile() : !st.isDirectory())) fail(`unsafe path ${rel}`);
  }
  return at;
}
function read(root, rel, optional = false) {
  const file = fixed(root,rel,optional);
  let fd;
  try { fd = fs.openSync(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)); } catch (error) {
    if (optional && error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    if (!fs.fstatSync(fd).isFile()) fail(`not a regular file ${rel}`);
    return fs.readFileSync(fd);
  } finally { fs.closeSync(fd); }
}
function decode(bytes, what) {
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { fail(`invalid JSON in ${what}`); }
}
function source(root,type) {
  const spec = typeSpec(type);
  const bytes = read(root,spec.file);
  const doc = decode(bytes,spec.file);
  let records;
  if (spec.readRecords) records = spec.readRecords(doc,spec.file);
  else {
    if (!plain(doc) || !Array.isArray(doc[spec.key])) fail(`invalid source ${spec.file}`);
    records = doc[spec.key];
  }
  const seen = new Set();
  for (const r of records) {
    if (!plain(r) || !validId(r.id) || seen.has(r.id)) fail(`invalid or duplicate source id in ${spec.file}`);
    seen.add(r.id);
  }
  return { bytes, records };
}
function campus(root) {
  const m = decode(read(root,'assets/world/campus/manifest.json'),'campus manifest');
  if (!Number.isFinite(m.chunkSize) || m.chunkSize <= 0 || !Array.isArray(m.chunks) || m.chunks.length === 0) fail('invalid campus chunk manifest');
  for (const c of m.chunks) if (!Array.isArray(c.worldPosition) || c.worldPosition.length !== 3 || !c.worldPosition.every(Number.isFinite)) fail('invalid campus chunk position');
  const contains = (c,x,z) => x >= c.worldPosition[0] && z >= c.worldPosition[2] && x < c.worldPosition[0]+m.chunkSize && z < c.worldPosition[2]+m.chunkSize;
  return { inCampus: (x,z) => m.chunks.some(c => contains(c,x,z)), inOwner: (id,x,z) => m.chunks.some(c => c.id===id && contains(c,x,z)) };
}
function validateChanges(type,original,changes,bounds,root,others=null) {
  if(!plain(changes))fail('changes must be an object');
  const next=validateRecord(type,original,changes,bounds,root);
  if(type==='furniture'&&others&&next.removed!==true){
    const conflict=furnitureConflict(next,others);
    if(conflict)fail(`furniture ${original.id??'piece'} overlaps another piece ${conflict}`);
  }
  return next;
}
function assertBuildingPose(root,original,next,buildings,signs) {
  if(!buildingPoseChanged(original,next))return;
  const refusal=buildingPoseRefusal(checkPlacement({root,type:'building',original,effective:next,buildings,signs}));
  if(refusal)fail('building pose refused: '+refusal);
}
function emptyStore() { return { schema: SCHEMA, ...Object.fromEntries(adapterTypes().map(type=>[type,{}])) }; }
function loadInternal(root, validatePose=true) {
  const base = rootDir(root), bounds = campus(base);
  const src=Object.fromEntries(adapterTypes().map(type=>[type,source(base,type)]));
  const bytes = read(base,STORE,true);
  const overrides = bytes ? decode(bytes,STORE) : emptyStore();
  if(!plain(overrides)||overrides.schema!==SCHEMA||Object.keys(overrides).some(k=>k!=='schema'&&!adapterTypes().includes(k)))fail('invalid override store schema');
  for(const type of adapterTypes()){if(!own(overrides,type))overrides[type]={};if(!plain(overrides[type]))fail('invalid override type store '+type);}
  const effective = {};
  for (const type of adapterTypes()) {
    const ids = new Map(src[type].records.map(r=>[r.id,r]));
    for (const [id,entry] of Object.entries(overrides[type])) {
      if (!validId(id) || !ids.has(id)) fail(`override references unknown ${type} id ${id}`);
      if (!plain(entry) || Object.keys(entry).sort().join(',') !== 'changes,reason' || !plain(entry.changes) || !Object.keys(entry.changes).length) fail(`invalid override for ${id}`);
      cleanReason(entry.reason);
      validateChanges(type,ids.get(id),entry.changes,bounds,base);
    }
    effective[type] = src[type].records.map(r => own(overrides[type],r.id) ? validateChanges(type,r,overrides[type][r.id].changes,bounds,base) : r);
  }
  const overriddenFurniture=Object.keys(overrides.furniture);
  if(overriddenFurniture.length){
    const rows=effective.furniture.filter(r=>r.removed!==true);
    for(const id of overriddenFurniture){
      const row=rows.find(r=>r.id===id);
      if(!row)continue;
      const conflict=furnitureConflict(row,rows.filter(r=>r.id!==id));
      if(conflict)fail(`furniture ${id} overlaps another piece ${conflict}`);
    }
  }
  if(validatePose)for(const id of Object.keys(overrides.building)){
    const original=src.building.records.find(r=>r.id===id);
    const next=effective.building.find(r=>r.id===id);
    if(original&&next&&buildingPoseChanged(original,next))assertBuildingPose(base,original,next,effective.building,effective.sign);
  }
  return { base,bounds,src,overrides,effective };
}
export function loadState(root) {
  const {base,src,overrides,effective}=loadInternal(root);
  return { base, records:effective, originals:Object.fromEntries(adapterTypes().map(t=>[t,src[t].records])), buildings:effective.building, signs:effective.sign, furniture:effective.furniture, originalBuildings:src.building.records, originalSigns:src.sign.records, originalFurniture:src.furniture.records, overrides };
}
function getRecord(state,type,id) {
  typeSpec(type);
  if (!validId(id)) fail('invalid id');
  const original=state.src[type].records.find(r=>r.id===id);
  if (!original) fail(`unknown ${type} id ${id}`);
  return { original, current: state.effective[type].find(r=>r.id===id) };
}
function checkedInput(type,changes,current) {
  if (!plain(changes) || !Object.keys(changes).length) fail('changes must be a nonempty object');
  const out=normalizeAliases(type,changes,current);
  for(const k of Object.keys(out))if(!ADAPTERS[type].fields.includes(k))fail(`unsupported ${type} field ${k}`);
  return out;
}
function save(base,overrides) {
  const target=fixed(base,STORE,true);
  const empty=adapterTypes().every(type=>!overrides[type]||Object.keys(overrides[type]).length===0);
  if(empty){
    try{fs.unlinkSync(target);}catch(error){if(error.code!=='ENOENT')throw error;}
    return;
  }
  const tmp=path.join(path.dirname(target),`.world-placement-overrides.${randomUUID()}.tmp`);
  let fd, created=false;
  try {
    fd=fs.openSync(tmp,'wx',0o600);created=true;
    fs.writeFileSync(fd,JSON.stringify(overrides,null,2)+'\n','utf8');
    fs.fsyncSync(fd); fs.closeSync(fd); fd=undefined;
    fixed(base,STORE,true); // reject substituted symlink before atomic rename
    fs.renameSync(tmp,target);
  } finally {
    if(fd!==undefined) fs.closeSync(fd);
    try { if(created)fs.unlinkSync(tmp); } catch(error) { if(error.code!=='ENOENT') throw error; }
  }
}
// Multiple local agents can edit concurrently; exclusive lock prevents lost
// updates. A crash leaves a visible lock, never an overwritten store.
function locked(root, action) {
  const base=rootDir(root), lock=fixed(base,STORE+'.lock',true), recovery=fixed(base,STORE+'.recovery',true);
  if(fs.existsSync(recovery))fail('placement recovery lock exists; inspect before retrying');
  let fd;
  try {fd=fs.openSync(lock,'wx',0o600);}catch(e){if(e.code==='EEXIST')fail('another placement writer holds the lock; use unlock-stale after a crash');throw e;}
  try {
    fs.writeFileSync(fd,JSON.stringify({pid:process.pid,host:os.hostname(),created:Date.now(),token:randomUUID()}));fs.fsyncSync(fd);
    if(fs.existsSync(recovery))fail('placement recovery in progress');
    return action(base);
  }finally{fs.closeSync(fd);fs.unlinkSync(lock);}
}
/** Explicit recovery only; never unlink a live, malformed or foreign-host lock. */
export function unlockStale(root){
  const base=rootDir(root), recovery=fixed(base,STORE+'.recovery',true);
  let fd;
  try{fd=fs.openSync(recovery,'wx',0o600);}catch(e){if(e.code==='EEXIST')fail('placement recovery already active; inspect recovery lock');throw e;}
  try{
    const bytes=read(base,STORE+'.lock',true);
    if(!bytes)return {changed:false,reason:'no placement lock'};
    const lock=decode(bytes,STORE+'.lock');
    if(!plain(lock)||!Number.isSafeInteger(lock.pid)||lock.pid<=0||lock.host!==os.hostname()||typeof lock.token!=='string')fail('cannot prove lock owner is a dead local process');
    try{process.kill(lock.pid,0);fail('placement writer process is still alive');}catch(e){if(e.code!=='ESRCH')throw e;}
    const file=fixed(base,STORE+'.lock');
    if(!read(base,STORE+'.lock').equals(bytes))fail('lock changed during recovery');
    fs.unlinkSync(file);return {changed:true,reason:'dead local writer lock removed',pid:lock.pid};
  }finally{fs.closeSync(fd);fs.unlinkSync(recovery);}
}
export function validateProposal(root,type,id,changes){
  const state=loadInternal(root);const {original,current}=getRecord(state,type,id);
  const others=type==='furniture'?state.effective.furniture.filter(r=>r.id!==id):null;
  return validateChanges(type,original,{...(state.overrides[type][id]?.changes??{}),...checkedInput(type,changes,current)},state.bounds,state.base,others);
}
export function setOverride(root,type,id,changes,reason) {
  return locked(root,base=>{
    const note=cleanReason(reason), state=loadInternal(base);
    const {original,current}=getRecord(state,type,id);
    const patch=checkedInput(type,changes,current);
    const old=own(state.overrides[type],id)?state.overrides[type][id]:null;
    const merged={...(old?.changes??{}),...patch};
    // Validate request before dropping unchanged values (can't smuggle invalid fields).
    const others=type==='furniture'?state.effective.furniture.filter(r=>r.id!==id):null;
    const next=validateChanges(type,original,merged,state.bounds,state.base,others);
    if(type==='building'&&buildingPoseChanged(original,next)){
      const buildings=state.effective.building.map(r=>r.id===id?next:r);
      assertBuildingPose(state.base,original,next,buildings,state.effective.sign);
    }
    const diff=Object.fromEntries(Object.entries(merged).filter(([k,v])=>!same(v,original[k])));
    if(typeSpec(type).fields.every(k=>same(next[k],current[k]))) return {changed:false,record:current,override:old};
    if(Object.keys(diff).length) state.overrides[type][id]={changes:diff,reason:note};
    else delete state.overrides[type][id];
    save(state.base,state.overrides);
    return {changed:true,record:next,override:state.overrides[type][id]??null};
  });
}
export function resetOverride(root,type,id) {
  return locked(root,base=>{
    const state=loadInternal(base,false);
    const {original}=getRecord(state,type,id);
    if(!own(state.overrides[type],id)) return {changed:false,record:original,override:null};
    delete state.overrides[type][id];
    save(state.base,state.overrides);
    return {changed:true,record:original,override:null};
  });
}

// Locate actual JSON value spans (not regex, so braces/quotes inside sign text are safe).
function ws(s,i) { while(i<s.length&&/\s/u.test(s[i])) i++; return i; }
function strEnd(s,i) {
  if(s[i]!=='"') fail('expected JSON string');
  for(i++;i<s.length;i++) { if(s[i]==='\\') i++; else if(s[i]==='"') return i+1; }
  fail('unterminated JSON string');
}
function valueEnd(s,i) {
  i=ws(s,i);
  if(s[i]==='"') return strEnd(s,i);
  if(s[i]==='{'||s[i]==='[') {
    let depth=0;
    for(;i<s.length;i++) {
      if(s[i]==='"') { i=strEnd(s,i)-1; continue; }
      if(s[i]==='{'||s[i]==='[') depth++;
      else if(s[i]==='}'||s[i]===']') { if(--depth===0) return i+1; }
    }
    fail('unterminated JSON value');
  }
  while(i<s.length&&!/[\s,}\]]/u.test(s[i])) i++;
  return i;
}
function recordSpans(s,key) {
  let i=ws(s,0)+1;
  for(;;) {
    i=ws(s,i);
    if(s[i]==='}') fail(`missing source array ${key}`);
    const end=strEnd(s,i), name=JSON.parse(s.slice(i,end));
    i=ws(s,ws(s,end)+1); // colon then value; JSON already validated
    if(name===key) {
      if(s[i]!=='[') fail('expected source array');
      const spans=[]; i=ws(s,i+1);
      while(s[i]!==']') {
        const start=i, finish=valueEnd(s,i);
        spans.push([start,finish]);
        i=ws(s,finish);
        if(s[i]===',') i=ws(s,i+1);
      }
      return spans;
    }
    i=ws(s,valueEnd(s,i));
    if(s[i]===',') i++;
  }
}
export function effectiveAssetBytes(root,type) {
  const spec=typeSpec(type), state=loadInternal(root);
  if(type==='furniture'){
    const bytes=state.src.furniture.bytes;
    if(!Object.keys(state.overrides.furniture).length)return bytes;
    const asset=decode(bytes,spec.file);
    const world=loadStreetFurnitureWorld(state.base);
    const out=applyFurnitureOverrides(asset,state.overrides.furniture,{heightAt:world.heightAt,world});
    return Buffer.from(serializeAsset(out),'utf8');
  }
  const {bytes,records}=state.src[type], effective=state.effective[type];
  const changed=records.map((r,i)=>same(r,effective[i])?null:i).filter(i=>i!==null);
  if(!changed.length) return bytes;
  const text=bytes.toString('utf8'), spans=recordSpans(text,spec.key);
  if(spans.length!==records.length) fail('source record span count mismatch');
  const out=[]; let cursor=0;
  for(const i of changed) {
    const [start,end]=spans[i];
    if(!same(JSON.parse(text.slice(start,end)),records[i])) fail('source record span mismatch');
    out.push(text.slice(cursor,start),JSON.stringify(effective[i])); cursor=end;
  }
  out.push(text.slice(cursor));
  return Buffer.from(out.join(''),'utf8');
}
