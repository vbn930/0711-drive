import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {MeshCollector} from '../parts/mesh-builder.js';
import {box,makeFrame,paint} from '../parts/frame.js';
import {packToGlb} from '../parts/glb-writer.js';
import {auditProjection,buildProjection,projectionGate,projectionGeometryMatches,readNightMeta,withProjection} from '../../../scripts/buildings/night-projection.mjs';
const registry=JSON.parse(fs.readFileSync(new URL('../../../assets/world/buildings/buildings.json',import.meta.url)));
const source=(e,f)=>fs.readFileSync(path.resolve(e.source,path.basename(f,'.gz')));
const model=(near)=>{const m=new MeshCollector(),f=makeFrame(0,0,0);box(m,f,paint('concrete_precast','#aaaaaa'),[0,16],[-8,0],[0,8]);if(near){box(m,f,paint('glass','#45454a',.20),[2,6],[.01,.08],[3,5]);box(m,f,paint('glass','#45454a',.85),[10,14],[.01,.08],[3,5]);}return Buffer.from(packToGlb('fixture',m.finalize()));};
const near=model(true),far=model(false),meta=buildProjection('fixture',near,far);
const rows=mut=>auditProjection('fixture',near,withProjection(far,mut));
const clone=()=>structuredClone(meta);
const unpack=words=>Array.from({length:4096},(_,i)=>(words[i>>3]>>>((i%8)*4))&15);
const pack=cells=>{const out=new Uint32Array(512);for(let i=0;i<cells.length;i++)out[i>>3]|=cells[i]<<((i%8)*4);return Array.from(out);};

test('all three reported baseline buildings fail full projected night parity before adding numeric metadata',()=>{
 for(const id of ['eti','iwz1','iwz2']){const e=registry.buildings.find(b=>b.id===id);const r=auditProjection(id,source(e,e.detailedGlb),source(e,e.distantGlb),e.worldPosition[1]);assert.equal(projectionGate(r),false,id);assert.ok(r.some(s=>s.delta>.2),id+' must actually be dimmer before');}
});
test('merged projection on existing far mesh passes and leaves complete mesh buffers unchanged',()=>{
 const packed=withProjection(far,meta),r=rows(meta);assert.ok(projectionGeometryMatches(far,packed));assert.deepEqual(readNightMeta(packed),meta);assert.ok(projectionGate(r),JSON.stringify(r.map(x=>[x.side,x.delta,x.pattern,x.transport])));assert.equal(r.filter(x=>x.near.brightness>1).length,1);assert.equal(r.filter(x=>x.far.brightness>1).length,1);
});
test('missing glow, depth mask, and unsupported wall cells are rejected independently',()=>{
 const missing=clone();missing.cells.fill(0);assert.equal(projectionGate(rows(missing)),false);
 const depth=clone();depth.depth.fill(0);assert.equal(projectionGate(rows(depth)),false);
 const wrongReceiver=clone();wrongReceiver.receiver=2;assert.equal(projectionGate(rows(wrongReceiver)),false);
 const wall=clone();wall.cells.fill(0x11111111);const r=rows(wall);assert.ok(r.some(s=>s.unsupportedCells>0));assert.equal(projectionGate(r),false);
});
test('wrong colour fails even when brightness is present',()=>{
 const blue=clone();blue.palette=blue.palette.map(([r,g,b])=>[b,g,r]);const r=rows(blue);assert.ok(r.some(s=>s.chroma>.08));assert.equal(projectionGate(r),false);
});
test('wrong pattern fails both regional L1 and spatial transport even when both existing light areas are present',()=>{
 const wrong=clone(),cells=unpack(wrong.cells);for(let y=0;y<32;y++)for(let x=0;x<16;x++){const a=2048+y*32+x,b=2048+y*32+31-x;[cells[a],cells[b]]=[cells[b],cells[a]];}wrong.cells=pack(cells);const r=rows(wrong),s=r.find(x=>x.side==='S');assert.ok(s.pattern>.35&&s.transport>.10,JSON.stringify([s.pattern,s.transport,s.delta]));assert.equal(projectionGate(r),false);
});
