import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {generateBuilding} from '../src/generator.js';
const lods=JSON.parse(fs.readFileSync(new URL('../glb/lod2-inputs.json',import.meta.url)));
const card=id=>JSON.parse(fs.readFileSync(new URL('../cards/'+id+'.json',import.meta.url)));
const tris=(mesh)=>mesh.parts.flatMap(p=>Array.from({length:p.index.length/3},(_,i)=>Array.from(p.index.slice(i*3,i*3+3),j=>Array.from(p.position.slice(j*3,j*3+3)))));
const rect={baseY:0,topY:13.5,outerRing:[[-10,-6],[-10,6],[10,6],[10,-6]],groundAt:()=>0};
function fixture(){const c=card('allmandring-26e');delete c.entrances[0].paintedNumber;return c;}
test('adjacent ribbon windows must not span a portal between two partially kept bays',()=>{
  const c=fixture(), e=c.entrances[0];
  e.position.value=0.5;e.width.value=1.0;e.height.value=2.55;
  c.faces.south.bays.value=4;c.faces.south.pattern.windowType.value='band';
  const g=generateBuilding(c,rect);
  const w=g._debug.windows.filter(w=>w.face==='south'&&w.storey===0);
  assert.ok(w.length>=2);
  assert.ok(w.every(w=>w.u1<=9.5+1e-5||w.u0>=10.5-1e-5));
});
test('explicit elevated storeys must stop at roof deck instead of overlapping parapet',()=>{
  const g=generateBuilding(card('overhang-test'),lods['overhang-test']);
  for(const mesh of [g.near,g.far]){
    // Roof-step footprint x=-7..7,z=-5..5; a vertical wall triangle may
    // touch deck=14.2 but must never cross it into the parapet band.
    const offending=tris(mesh).filter(t=>t.every(p=>Math.abs(p[0]-7)<1e-5) &&
      Math.min(...t.map(p=>p[1]))<14.2-1e-5 && Math.max(...t.map(p=>p[1]))>14.2+1e-5);
    assert.equal(offending.length,0);
  }
});
test('ramp starts flush with its door floor',()=>{
  const c=fixture(); c.entrances[0].ramp={value:{length:6,width:4},status:'confirmed'};
  const g=generateBuilding(c,rect);
  const ramp=g.near.parts.find(p=>p.material==='concrete');
  const deck=Array.from({length:ramp.position.length/3},(_,i)=>({y:ramp.position[3*i+1],z:ramp.position[3*i+2],ny:ramp.normal[3*i+1]}))
    .filter(p=>Math.abs(p.z-6)<1e-5&&p.ny>0.5);
  assert.ok(deck.length);
  const floor=tris(g.near).filter(t=>t.every(p=>p[2]<=6+1e-6&&p[2]>=4.6-1e-5&&Math.abs(p[1]-deck[0].y)<1e-5)
    &&t.some(p=>Math.abs(p[2]-4.6)<1e-5)&&t.some(p=>Math.abs(p[2]-6)<1e-5));
  assert.ok(floor.length,'no portal floor flush with ramp start');
});
test('ETI2 narrow band below entrance threshold is closed',()=>{
  const g=generateBuilding(card('eti2'),lods.eti2);
  const [a,b]=[[44,-2.2],[47.5,-53.9]], len=Math.hypot(b[0]-a[0],b[1]-a[1]);
  const tx=(b[0]-a[0])/len,tz=(b[1]-a[1])/len,nx=-tz,nz=tx;
  const u=(p)=>(p[0]-a[0])*tx+(p[2]-a[1])*tz;
  const d=(p)=>(p[0]-a[0])*nx+(p[2]-a[1])*nz;
  const found=tris(g.near).filter(t=>t.every(p=>Math.abs(d(p))<0.03)&&
    t.every(p=>p[1]>=4.87-1e-5&&p[1]<=4.95+1e-5)&&
    Math.min(...t.map(u))<len*.62&&Math.max(...t.map(u))>len*.62);
  assert.ok(found.length>0,'missing facade band from 4.87 to 4.95m under ETI2 entry');
});
test('Informatik bollard has a top cap at its recorded collider height',()=>{
  const g=generateBuilding(card('informatik'),lods.informatik);
  const col=g.colliders.parts.find(p=>p.kind==='column');
  assert.ok(col);
  const top=tris(g.near).filter(t=>t.every(p=>Math.abs(p[1]-col.maxY)<1e-5&&Math.hypot(p[0]-col.x,p[2]-col.z)<=col.radius+1e-5));
  assert.ok(top.length>0,'bollard is an open tube');
});
