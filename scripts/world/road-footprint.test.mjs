import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRoadLayer,parseCampusRoadsAsset,expectedRoadFootprint} from '../../src/layers/roadLayer.ts';
import {decodeHeightsPack} from '../../src/world3d/loader.ts';
import {createTerrainHeightSampler} from '../../src/world3d/heightSampler.ts';
import {createGroundPlan,parseBuildingsData} from '../../src/buildings3d/data.ts';
import {createFootprintAudit} from './road-footprint.mjs';
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const manifest=read('assets/world/campus/manifest.json'),buf=fs.readFileSync('assets/world/campus/heights.bin');
const heights=createTerrainHeightSampler(manifest.chunks,decodeHeightsPack(buf.buffer.slice(buf.byteOffset,buf.byteOffset+buf.byteLength),manifest.heightsPack,manifest.chunks),manifest.chunkSize);
const roads=parseCampusRoadsAsset(read('assets/world/roads.json')),plan=createGroundPlan(parseBuildingsData(read('assets/world/buildings/buildings.json')).ground);
const tile=manifest.chunks.find(x=>x.id==='c_2026_21600');
const ctx={id:tile.id,originX:tile.worldPosition[0],originZ:tile.worldPosition[2],size:manifest.chunkSize,stride:1};
const x=-1478.33,z=-1043.33;
const layer=createRoadLayer(roads,heights,plan),group=layer.mount(ctx),source=[...expectedRoadFootprint(roads.roads,heights,plan)];
const material=group.children.find(o=>o.name==='road-asphalt:'+tile.id),indices=material.geometry.index.array,pos=material.geometry.attributes.position;
const side=(a,b)=>((pos.getX(b)-pos.getX(a))*(z-pos.getZ(a))-(pos.getZ(b)-pos.getZ(a))*(x-pos.getX(a)));
const hits=[];
for(let i=0;i<indices.length;i+=3){const a=indices[i],b=indices[i+1],c=indices[i+2],signs=[side(a,b),side(b,c),side(c,a)];if(signs.every(v=>v>=-1e-8)||signs.every(v=>v<=1e-8))hits.push(i);}
const point=(p,i)=>[p.getX(i),p.getZ(i)];
function compare(mutation){
 const audit=createFootprintAudit([tile],manifest.chunkSize,plan.lotRings);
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
