/** One descriptor per placement kind: source, served asset, allowed fields,
 * CLI flags, position aliases, validation, optional check callback.
 * A new kind adds a descriptor and its validation/check functions here.
 */
import {furniturePieceId,loadStreetFurnitureWorld,validateFurnitureChanges} from '../build-street-furniture.mjs';
const own=(o,k)=>Object.hasOwn(o,k);
const fail=message=>{throw new Error(`World placement: ${message}`);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const plain=o=>!!o&&typeof o==='object'&&!Array.isArray(o)&&(Object.getPrototypeOf(o)===Object.prototype||Object.getPrototypeOf(o)===null);
export const switchCap = id => ({informatik:150,nwz2:300})[id] ?? 200; // buildingsData.test.ts acceptance caps
const fieldError = (field,msg) => fail(`${field}: ${msg}`);
const finite = (n, field, lo, hi) => {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < lo || n > hi) fieldError(field, `expected finite number in [${lo}, ${hi}]`);
  return n;
};

export const buildingPoseChanged = (a, b) =>
  JSON.stringify(a?.worldPosition) !== JSON.stringify(b?.worldPosition) || a?.rotationYRad !== b?.rotationYRad;

function validateBuilding(original,next,changes,bounds){
    const p = next.worldPosition;
    if (!Array.isArray(p) || p.length !== 3 || !p.every(n => typeof n==='number' && Number.isFinite(n))) fieldError('worldPosition','expected [x,y,z] finite numbers');
    finite(p[1],'worldPosition.y',-1000,1000);
    if (!bounds.inOwner(original.chunk,p[0],p[2])) fieldError('worldPosition','anchor must remain in original owner chunk; cross-chunk moves need a data migration');
    finite(next.rotationYRad,'rotationYRad',-Math.PI,Math.PI);
    finite(next.switchDistanceM,'switchDistanceM',0.001,switchCap(original.id));
    finite(next.switchDistanceMobileM,'switchDistanceMobileM',0.001,5000);
    if (next.switchDistanceMobileM >= next.switchDistanceM) fieldError('switchDistanceMobileM','must be smaller than desktop switch distance');
    if (!same(next.colliders,original.colliders) || !same(next.hideLod2Ids,original.hideLod2Ids) || !same(next.trim,original.trim))
      fail('building geometry, hide IDs and trim are fixed by source data; pose overrides may only transform the unchanged model and colliders');
    if (buildingPoseChanged(original,next)) {
      if ((original.trim ?? []).length)
        fail(`building pose override unsupported: source LoD2 trim for ${original.trim.map(t=>t.lod2Id).join(', ')} is fixed in the model frame and needs a source migration`);
      if (original.id === 'mensa' || (original.colliders?.surfaces?.length ?? 0) > 0 || (original.colliders?.volumes?.length ?? 0) > 0)
        fail('building pose override unsupported: vertical surface/volume colliders and Mensa under-passage/terrace clearance have no independent pose check; keep this building at its surveyed pose until a vertical-geometry migration is added');
    }
}
function validateSign(original,next,changes,bounds){
    finite(next.x,'x',-1e6,1e6); finite(next.z,'z',-1e6,1e6);
    if (!bounds.inCampus(next.x,next.z)) fail('sign x/z must be within a campus chunk');
    finite(next.yaw,'yaw',-Math.PI,Math.PI);
    finite(next.height,'height',0.001,100);
    finite(next.totalHeight,'totalHeight',0.001,100);
    if(next.type==='parody_mesh'&&Object.keys(changes).some(k=>!['x','z','yaw'].includes(k)))fieldError('parody','fixed approved local mesh dimensions; only x/z/yaw may change');
    if (next.mount === 'posts') {
      if (own(changes,'elevation')) fieldError('elevation','only facade/overpass signs use elevation');
      if (next.height > next.totalHeight) fieldError('height','cannot exceed totalHeight for posts');
      if (next.type === 'campus_direction_arrow' && next.panels.length > 1 && next.totalHeight <= 0.9) fieldError('totalHeight','multi-panel direction board needs top above 0.9m');
      if (next.type === 'white_guide_post' && next.totalHeight < 0.7) fieldError('totalHeight','guide post needs top at least 0.7m');
      if (next.type === 'bus_sbahn_sign') {
        const lines=next.panels.flatMap(p=>p.lines);
        const icon=lines.find(l=>l.style==='bus_stop_icon');
        const plate=lines.filter(l=>l!==icon).reduce((sum,l)=>sum+(l.style==='bus_stop_name'?0.09:l.style==='bus_zone_orange'?0.06:0.065)*1.32,0.08);
        if(next.totalHeight < 0.46+0.03+plate) fieldError('totalHeight','bus sign faces would cross ground');
      }
      if(next.type==='street_name_plate') {
        const lines=next.panels.flatMap(p=>p.lines);
        const arrow=lines.some(l=>l.style==='white_arrow_street'||l.style==='direction_small');
        const minimum=arrow?Math.max(0.24,next.height+(lines.length-1)*0.1):lines.reduce((sum,l)=>sum+(l.style==='housenumber_subplate'?0.13:0.19),0);
        if(next.totalHeight < minimum) fieldError('totalHeight','street sign faces would cross ground');
        if(!arrow&&own(changes,'height')&&!same(changes.height,original.height)) fieldError('height','plain street plates have fixed rendered heights');
      }
      if (['white_guide_post','bus_sbahn_sign'].includes(next.type) && own(changes,'height') && !same(changes.height,original.height)) fieldError('height','this template derives its panel heights from text');
    } else if (next.mount === 'facade' || next.mount === 'overpass') {
      finite(next.elevation,'elevation',0,100);
      if (own(changes,'totalHeight') && !same(changes.totalHeight,original.totalHeight)) fieldError('totalHeight','facade/overpass use elevation + height, not totalHeight');
    } else fail(`unknown sign mount ${String(next.mount)}`);

}
function validateFurniture(original,next,changes,bounds,root){
  return validateFurnitureChanges(original,changes,loadStreetFurnitureWorld(root));
}
function readFurnitureRecords(doc,file){
  if(!plain(doc)||!plain(doc.zones))fail(`invalid source ${file}`);
  const records=[];
  for(const chunkId of Object.keys(doc.zones)){
    if(!Array.isArray(doc.zones[chunkId]))fail(`invalid source ${file}`);
    for(const row of doc.zones[chunkId]){
      if(!plain(row))fail(`invalid source ${file}`);
      let id;
      try{id=furniturePieceId(row);}catch(error){fail(`invalid furniture row in ${file}: ${error.message}`);}
      records.push({...row,id});
    }
  }
  return records;
}
export const ADAPTERS = Object.freeze({
  building: {
    file:'assets/world/buildings/buildings.json',key:'buildings',url:'/world/derived/buildings/buildings.json',
    fields:['worldPosition','rotationYRad','switchDistanceM','switchDistanceMobileM'],
    flags:{x:'x',y:'y',z:'z',yaw:'rotationYRad','switch-distance':'switchDistanceM','mobile-distance':'switchDistanceMobileM'},
    aliases:{field:'worldPosition',keys:['x','y','z']},validate:validateBuilding
  },
  sign: {
    file:'assets/world/signs/signs.json',key:'signs',url:'/world/derived/signs/signs.json',
    fields:['x','z','yaw','height','totalHeight','elevation'],
    flags:{x:'x',z:'z',yaw:'yaw',height:'height','total-height':'totalHeight',elevation:'elevation'},
    validate:validateSign
  },
  furniture: {
    file:'assets/world/street-furniture.json',key:'zones',url:'/world/derived/street-furniture.json',
    fields:['x','z','heading','removed'],
    flags:{x:'x',z:'z',heading:'heading',yaw:'heading'},
    readRecords:readFurnitureRecords,validate:validateFurniture
  },
});
export const adapterTypes=()=>Object.keys(ADAPTERS);
export const adapterFor=type=>typeof type==='string'&&own(ADAPTERS,type)?ADAPTERS[type]:fail(`unknown type ${String(type)}`);
export function validateRecord(type,original,changes,bounds,root){
  const adapter=adapterFor(type), next={...original,...changes};
  for(const k of Object.keys(changes))if(!adapter.fields.includes(k))fail(`unsupported ${type} field ${k}`);
  const validated=adapter.validate(original,next,changes,bounds,root);
  return validated??next;
}
export function normalizeAliases(type,changes,current){
  const out={...changes}, spec=adapterFor(type).aliases;
  if(spec&&spec.keys.some(k=>own(out,k))){
    if(own(out,spec.field))fail(`use ${spec.field} or coordinate aliases, not both`);
    const p=[...current[spec.field]];
    for(const [i,k] of spec.keys.entries())if(own(out,k)){p[i]=out[k];delete out[k];}
    out[spec.field]=p;
  }
  return out;
}
