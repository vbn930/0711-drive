import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRoadLayer,parseCampusRoadsAsset} from '../../src/layers/roadLayer.ts';
import {decodeHeightsPack} from '../../src/world3d/loader.ts';
import {createTerrainHeightSampler} from '../../src/world3d/heightSampler.ts';
import {createGroundPlan,parseBuildingsData} from '../../src/buildings3d/data.ts';
import {createFootprintAudit} from './road-footprint.mjs';
import {expectedRawRoadFootprint,lotRingsOf} from './road-source-footprint.mjs';
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const manifest=read('assets/world/campus/manifest.json'),buf=fs.readFileSync('assets/world/campus/heights.bin');
const heights=createTerrainHeightSampler(manifest.chunks,decodeHeightsPack(buf.buffer.slice(buf.byteOffset,buf.byteOffset+buf.byteLength),manifest.heightsPack,manifest.chunks),manifest.chunkSize);
const rawRoads=read('assets/world/roads.json'),rawBuildings=read('assets/world/buildings/buildings.json');
const roads=parseCampusRoadsAsset(rawRoads),plan=createGroundPlan(parseBuildingsData(rawBuildings).ground);
const tile=manifest.chunks.find(x=>x.id==='c_2026_21600');
const ctx={id:tile.id,originX:tile.worldPosition[0],originZ:tile.worldPosition[2],size:manifest.chunkSize,stride:1};
const x=-1478.33,z=-1043.33;
const layer=createRoadLayer(roads,heights,plan),group=layer.mount(ctx),source=[...expectedRawRoadFootprint(rawRoads,manifest,rawBuildings.ground)];
const material=group.children.find(o=>o.name==='road-asphalt:'+tile.id),indices=material.geometry.index.array,pos=material.geometry.attributes.position;
const side=(a,b)=>((pos.getX(b)-pos.getX(a))*(z-pos.getZ(a))-(pos.getZ(b)-pos.getZ(a))*(x-pos.getX(a)));
const hits=[];
for(let i=0;i<indices.length;i+=3){const a=indices[i],b=indices[i+1],c=indices[i+2],signs=[side(a,b),side(b,c),side(c,a)];if(signs.every(v=>v>=-1e-8)||signs.every(v=>v<=1e-8))hits.push(i);}
const point=(p,i)=>[p.getX(i),p.getZ(i)];
function compare(mutation){
 const audit=createFootprintAudit([tile],manifest.chunkSize,lotRingsOf(rawBuildings.ground));
 for(const p of source)audit.addExpected(p);
 for(const o of group.children){const kind=o.name.split(':')[0];if(o===material&&mutation==='mesh')continue;const ix=o.geometry.index.array,p=o.geometry.attributes.position;
  for(let i=0;i<ix.length;i+=3){if(o===material&&mutation==='face'&&i===hits[0])continue;audit.addActual(tile.id,kind,[point(p,ix[i]),point(p,ix[i+1]),point(p,ix[i+2])]);}
 }
 return audit.report();
}
test('exact original road tile matches independently clipped source plan',()=>{
 const r=compare();assert.equal(r.violations.length,0);console.log('unmutated max errors',r.maxCellError,r.maxTileError);
});
test('removing sole asphalt face over (-1478.33,-1043.33) fails coverage',()=>{
 assert.equal(hits.length,1);const i=hits[0],a=point(pos,indices[i]),b=point(pos,indices[i+1]),c=point(pos,indices[i+2]);
 const area=Math.abs((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]))/2;
 assert.equal(area,3.125);
 const r=compare('face');const v=r.violations.find(v=>v.kind==='road-asphalt'&&v.cell==='tile-total');assert.ok(v);assert.ok(Math.abs(v.delta+area)<.02);
 console.log('removed face',i/3,'area',area,'violation',v);
});
test('removing whole asphalt mesh fails source coverage even without submitted faces',()=>{
 const r=compare('mesh'),v=r.violations.find(v=>v.kind==='road-asphalt'&&v.cell==='tile-total');assert.ok(v);assert.equal(v.actual,0);assert.ok(v.expected>1);console.log('removed mesh',v);
 layer.dispose();
});

// Exercise the actual source-registration blind spot, not merely filtering
// emitted faces. The mutant is a temporary sibling so its TS imports resolve;
// its changed renderer never supplies the expected raw source polygons.
async function withoutAsphaltRegistration(){
 const file=new URL('../../src/layers/roadLayer.ts',import.meta.url);
 const mutant=new URL('../../src/layers/.road-footprint-mutant-'+process.pid+'.ts',import.meta.url);
 const code=fs.readFileSync(file,'utf8');
 const registration='const register=(kind:PatchKind,patch:RoadPatch)=>insert(patchGrid,patch.p,{kind,patch});';
 assert.equal(code.split(registration).length,2,'mutation target must match exactly once');
 fs.writeFileSync(mutant,code.replace(registration,"const register=(kind:PatchKind,patch:RoadPatch)=>{if(kind!=='asphalt')insert(patchGrid,patch.p,{kind,patch})};"));
 try{return (await import(mutant.href)).createRoadLayer;}finally{fs.unlinkSync(mutant);}
}

function compareWorld(make=createRoadLayer,input=roads,skipTile){
 const audit=createFootprintAudit(manifest.chunks,manifest.chunkSize,lotRingsOf(rawBuildings.ground));
 for(const p of source)audit.addExpected(p);
 const actualLayer=make(input,heights,plan);let faces=0,ribbons=0;
 try{
  for(const c of manifest.chunks){
   if(c.id===skipTile)continue;
   const g=actualLayer.mount({id:c.id,originX:c.worldPosition[0],originZ:c.worldPosition[2],size:manifest.chunkSize,stride:1});
   for(const o of g?.children??[]){
    const kind=o.name.split(':')[0],ix=o.geometry.index.array,p=o.geometry.attributes.position;
    if(kind==='road-asphalt'){faces+=ix.length/3;ribbons+=o.geometry.userData.roadJointStart??ix.length/3;}
    for(let i=0;i<ix.length;i+=3)audit.addActual(c.id,kind,[point(p,ix[i]),point(p,ix[i+1]),point(p,ix[i+2])]);
   }
   actualLayer.unmount(c.id);
  }
  return {...audit.report(),faces,ribbons};
 }finally{actualLayer.dispose();}
}
test('all asphalt ribbon registrations missing: raw source oracle fails independently',async()=>{
 const original=compareWorld(),altered=compareWorld(await withoutAsphaltRegistration());
 assert.equal(original.violations.length,0);
 assert.equal(altered.ribbons,0);
 assert.ok(original.ribbons>100000);
 assert.ok(altered.violations.some(v=>v.kind==='road-asphalt'&&v.delta<-.02));
 console.log('all-asphalt registration mutation',JSON.stringify({ribbonFacesRemoved:original.ribbons-altered.ribbons,violations:altered.violations.length,first:altered.violations.find(v=>v.kind==='road-asphalt'&&v.cell==='tile-total')}));
});
test('removing a single raw road from only the renderer fails the independent oracle',()=>{
 const removed=roads.roads.findIndex(r=>r.surface!=='gravel'&&r.points.length>4&&r.halfWidth>=2.6);
 assert.ok(removed>=0);
 const mutant={...roads,roads:roads.roads.filter((_,i)=>i!==removed)};
 const outcome=compareWorld(createRoadLayer,mutant);
 assert.ok(outcome.violations.some(v=>v.kind==='road-asphalt'&&v.delta<-.02));
 console.log('one-road mutation',JSON.stringify({removed,violations:outcome.violations.length,first:outcome.violations.find(v=>v.kind==='road-asphalt'&&v.cell==='tile-total')}));
});
test('one tile entirely missing fails the independent oracle',()=>{
 const outcome=compareWorld(createRoadLayer,roads,tile.id);
 assert.ok(outcome.violations.some(v=>v.tile===tile.id&&v.kind==='road-asphalt'&&v.actual===0&&v.cell==='tile-total'));
 console.log('one-tile mutation',JSON.stringify({tile:tile.id,violations:outcome.violations.length,first:outcome.violations.find(v=>v.tile===tile.id&&v.kind==='road-asphalt'&&v.cell==='tile-total')}));
});
