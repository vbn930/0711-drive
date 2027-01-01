import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import {generate,northOpenings,ribbon,bannerFraction,bannerDoorSpan,chimneyXZ} from './model.mjs';
import {origin,lod2,dgm,roof,sourceRoof,tiers,footprint,footprintWorld,bottom,terrainAt,splitX,northCut,edge,frameOf} from './site.mjs';
import {audit} from './audit.mjs';
import {chosen,drafts,wordPolygons,solidIcons} from './marks.mjs';
import {inflateSync} from 'node:zlib';
import {terrainAt as gameY} from '../../../tools/building-kit/lib/lod2.mjs';
import {hexToLinearRgb} from '../../../tools/building-kit/parts/shared-palette.js';
import {parseGlb} from '../../../tools/building-kit/lib/glb.mjs';
import {triangles,wrongNormals,zeroArea,bounds} from '../../../tools/building-kit/lib/geometry.mjs';
const lib=JSON.parse(fs.readFileSync(new URL('../../v04-buildings/materials/library.json',import.meta.url)));
const collider=JSON.parse(fs.readFileSync(new URL('../colliders.json',import.meta.url)));
const models={};for(const l of ['near','far'])models[l]=parseGlb(fs.readFileSync(new URL('../glb/'+(l==='near'?'rennteam.glb':'rennteam-far.glb'),import.meta.url)));
const tris=Object.fromEntries(Object.entries(models).map(([k,v])=>[k,triangles(v)]));
const ringArea=r=>Math.abs(r.reduce((s,p,i)=>s+p[0]*r[(i+1)%r.length][1]-p[1]*r[(i+1)%r.length][0],0)/2);
test('source identity, provided eight-point footprint and roof source values',()=>{
 assert.equal(lod2.id,'DEBW_522JR00002E');assert.equal(lod2.baseNHN,460.515);assert.equal(lod2.measuredHeight,8.703);
 assert.equal(footprintWorld.length,8);assert.equal(footprint.length,8);assert.equal(lod2.surfaces.find(s=>s.kind==='GroundSurface').ring.length,6);
 assert.equal(lod2.surfaces.filter(s=>s.kind==='RoofSurface').length,3);assert.deepEqual(sourceRoof,{low:3.527,west:5.91,notch:6.996,crest:8.703});assert.equal(roof.low,3.527);assert.equal(roof.west,5.91);assert.equal(roof.high,roof.west);assert.equal(roof.crest,8.703);assert.ok(Math.abs((308.57-(splitX+290))/(308.57-277.32)-.5)<.02);
 assert.ok(Math.abs(tiers.reduce((a,t)=>a+ringArea(t.ring),0)-ringArea(footprint))<1e-7);
});
test('source-ground foundation is below local terrain; exact east runtime registry and height-aware colliders',()=>{
 assert.equal(dgm.spacing,1);assert.equal(dgm.relativeHeightsMm.length,65);
 for(const p of footprint)assert.ok(terrainAt(...p)>bottom+.35);
 assert.deepEqual(collider.origin,origin);assert.deepEqual(collider.ground.outlines[0],footprint);
 const runtime=JSON.parse(fs.readFileSync(new URL('../../../assets/world/buildings/buildings.json',import.meta.url)));
 const entry=runtime.buildings.find(b=>b.id==='rennteam');
 assert.deepEqual(entry.hideLod2Ids,[lod2.id]);assert.deepEqual(entry.worldPosition,origin);
 assert.equal(entry.chunk,'c_2033_21598');assert.equal(entry.colliderSource,'experiments/v04-rennteam/glb/game-colliders.json');
 const runtimeCollider=JSON.parse(fs.readFileSync(new URL('../glb/game-colliders.json',import.meta.url)));
 assert.deepEqual(entry.colliders,runtimeCollider.ground);
 assert.deepEqual(entry.colliders.outlines[0],footprint);
 assert.equal(entry.colliders.surfaces.length,2);assert.equal(entry.colliders.volumes.length,1);
 assert.equal(entry.colliders.outlines.length,collider.ground.outlines.length-3+10);
});
function pointTri(p,t){
 const v=t.v.map(([x,,z])=>[x,z]);const cross=(a,b)=>(b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0]);
 const d=[cross(v[0],v[1]),cross(v[1],v[2]),cross(v[2],v[0])];
 return d.every(x=>x>=-1e-6)||d.every(x=>x<=1e-6);
}
for(const lod of ['near','far']){
 const m=models[lod],t=tris[lod];
 test(lod+': deterministic source bytes, index validity, normals and finite triangles',()=>{
  const raw=fs.readFileSync(new URL('../glb/'+(lod==='near'?'rennteam.glb':'rennteam-far.glb'),import.meta.url));
  assert.deepEqual(Buffer.from(generate(lod).glb),raw);
  assert.equal(t.broken.length,0);assert.equal(zeroArea(t.list).length,0);assert.equal(wrongNormals(m,t.list,true).length,0);assert.equal(m.moved.length,0);
 });
 test(lod+': strict triangle/draw/shared texture limits and no embedded image',()=>{
  assert.ok(m.triangles<=(lod==='near'?15000:700));assert.ok(m.drawCalls<=(lod==='near'?5:2));
  assert.equal(m.images,0);assert.equal(m.textures,0);
  for(const p of m.parts)assert.ok(lib.materials[p.material].size<=256);
 });
 test(lod+': roof cap coverage at each LoD2-derived tier, chimney crest',()=>{
  for(const tier of tiers){
   const cap=t.list.filter(q=>q.n[1]>.99&&q.v.every(p=>Math.abs(p[1]-tier.height)<1e-4));
   const center=tier.ring.reduce((s,p)=>[s[0]+p[0]/tier.ring.length,s[1]+p[1]/tier.ring.length],[0,0]);
   assert.ok(cap.some(q=>pointTri(center,q)),tier.id+' center not covered');
   assert.ok(Math.abs(cap.reduce((s,t)=>s+t.area,0)-ringArea(tier.ring))<.025,tier.id+' area');
  }
  assert.ok(Math.abs(bounds(t.list).max[1]-roof.crest)<1e-6);
 });
 test(lod+': horizontal sharp corrugation UV orientation, shared 256px texture',()=>{
  const mat=m.parts.find(p=>p.material==='metal_corrugated_sharp');assert.ok(mat);
  let vertical=0;
  for(let i=0;i<mat.index.length;i+=3)for(let k=0;k<3;k++){
   const a=mat.index[i+k],b=mat.index[i+(k+1)%3],dy=mat.position[b*3+1]-mat.position[a*3+1];
   if(Math.abs(dy)>.5){assert.ok(Math.abs(Math.abs(mat.uv[b*2]-mat.uv[a*2])-.5*Math.abs(dy))<1e-4);vertical++;}
  }assert.ok(vertical>0);
 });
 test(lod+': all low triangle interiors certified within 0.40 m of real proposed collider union',()=>{
  const result=audit(m,collider.ground.outlines);console.log('AUDIT',lod,result.checks,'checked',result.subdivisions,'subdivisions',result.provenBound,'bound',result.violations.length,'violations');
  assert.ok(result.checks>50);assert.equal(result.violations.length,0,JSON.stringify(result.violations.slice(0,8)));
 });
 test(lod+': windows glow, all non-window vertex alpha exactly 1',()=>{
  let panes=0,area=0;
  for(const p of m.parts)for(let k=3;k<p.color.length;k+=4){
   if(p.material==='glass'){assert.ok(p.color[k]>0);panes++;}
   else assert.equal(p.color[k],1);
  }
  for(const q of t.list)if(q.material==='glass')area+=q.area;
  assert.ok(panes>=40);assert.ok(area>=30&&area<=80,'glass area '+area);
 });
}
test('same collision proposal near/far with separate all required visible components',()=>{
 const a=generate('near').colliders,b=generate('far').colliders;assert.deepEqual(a,b);assert.deepEqual(a.map(c=>c.ring),collider.ground.outlines);
 for(const id of ['building','grating-entry-ramp','pale-container','parked-van','beach-flag-a','beach-flag-b','two-post-wayfinding','bicycle-stand','mesh-fence'])assert.ok(a.some(c=>c.id===id),id);
 assert.equal(new Set(a.map(c=>c.id)).size,a.length);
});
test('three original parody candidates per team and unrelated source logos not embedded',()=>{
 assert.equal(drafts.racing.length,3);assert.equal(drafts.electric.length,3);
 for(const d of [chosen.racing,chosen.electric])assert.ok(!['RENNTEAM','GREENTEAM'].includes(d.name));
});
test('collision test detects removed visible fence, not merely metadata',()=>{
 const i=collider.components.findIndex(c=>c.id==='mesh-fence');
 const rings=collider.ground.outlines.filter((_,k)=>k!==i);
 assert.ok(audit(models.near,rings).violations.length>0);
});
test('single east-facing roof step and continuous west cap; no fictitious annex drop',()=>{
 for(const lod of ['near','far']){
  const t=tris[lod].list.filter(q=>q.material==='metal_corrugated_sharp');
  const wall=t.filter(q=>Math.abs(Math.min(...q.v.map(p=>p[1]))-roof.low)<1e-4&&Math.max(...q.v.map(p=>p[1]))>roof.high-1e-4);
  assert.equal(wall.length,2);assert.ok(wall.every(q=>q.n[0]>.99));
  const cap=tris[lod].list.filter(q=>q.n[1]>.99&&q.v.every(p=>Math.abs(p[1]-roof.high)<1e-4));
  for(const p of [[-15,-1],[-9,-3]])assert.ok(cap.some(q=>pointTri(p,q)),'continuous west cap '+p);
 }
});

// Far opaque faces are batched into the shared corrugated material (2 draws).
// Use geometry for the same feature checks; undo the explicit tint compensation
// for dark-face classification. White clipped to 1 remains visibly white.
const opaque=lod=>lod==='near'?'window_frame':'metal_corrugated_sharp';
const tintScale=hexToLinearRgb('#e0e2e2').map((v,i)=>v/hexToLinearRgb('#a6a8aa')[i]);
const darkTint=(q,lod)=>q.color.split(',').slice(0,3).every((v,i)=>+v/(lod==='near'?1:tintScale[i])<40);
const proj=(f,[x,y,z])=>[(x-f.ox)*f.tx+(z-f.oz)*f.tz,y,(x-f.ox)*f.nx+(z-f.oz)*f.nz];
const span=(t,f)=>{const a=t.v.map(p=>proj(f,p));return [0,1,2].map(i=>[Math.min(...a.map(p=>p[i])),Math.max(...a.map(p=>p[i]))]);};
for(const lod of ['near','far']){
 test(lod+': ten actual north openings, even widths/lintels and DWWDWWDWWD rhythm',()=>{
  assert.equal(northOpenings.length,10);assert.equal(northOpenings.map(o=>o.kind[0]).join(''),'dwwdwwdwwd');
  assert.equal(new Set(northOpenings.map(o=>o.top)).size,1);assert.equal(new Set(northOpenings.map(o=>o.width)).size,1);
  const centers=northOpenings.map(o=>{const {f}=edge(o.edge);return f.ox+f.tx*o.center;});
  for(let i=1;i<centers.length;i++)assert.ok(centers[i-1]-centers[i]>=2.7&&centers[i-1]-centers[i]<=3.35);
  const actual=tris[lod].list.filter(t=>t.material==='glass'&&Math.max(...t.v.map(p=>p[1]))<northOpenings[0].top+.001);
  const seen=new Set();for(const o of northOpenings){const {f,L}=edge(o.edge);assert.ok(o.center-o.width/2>=0&&o.center+o.width/2<=L);
   const panes=actual.filter(t=>{const [u,y,d]=span(t,f);return d[0]>.02&&d[1]<.10&&u[0]>o.center-o.width/2&&u[1]<o.center+o.width/2&&Math.abs(y[1]-(o.top-(lod==='near'?.09:.07)))<1e-4;});
   assert.equal(panes.length,2,JSON.stringify(o));for(const p of panes)seen.add(p);
   if(o.kind==='door')assert.ok(tris[lod].list.some(t=>{if(t.material!==opaque(lod))return false;const [u,y,d]=span(t,f);return u[0]>=o.center-.037&&u[1]<=o.center+.037&&u[1]-u[0]>.06&&d[0]>.032&&d[1]<.13&&y[1]>o.top-.15;}),'door divider '+o.center);
  }assert.equal(seen.size,20);
 });
 test(lod+': single ribbon dark perimeter, ten glazed panes/wings and wide upper sheet',()=>{
  const {f}=frameOf(footprint[3],northCut);const {start,end,bottom,top}=ribbon;
  assert.ok(top-bottom>1.3&&top-bottom<1.5);assert.ok(Math.abs(roof.high-top-.99)<1e-9);
  const t=tris[lod].list;const band=t.filter(q=>q.material===opaque(lod)&&(()=>{const[u,y,d]=span(q,f);return Math.abs(u[0]-start)<1e-4&&Math.abs(u[1]-end)<1e-4&&Math.abs(y[0]-bottom)<1e-4&&Math.abs(y[1]-top)<1e-4&&Math.abs(d[0]-.025)<1e-4;})());assert.equal(band.length,2);
  const glass=t.filter(q=>q.material==='glass'&&(()=>{const[u,y,d]=span(q,f);return u[0]>start&&u[1]<end&&y[0]>bottom&&y[1]<top&&Math.abs(d[0]-.039)<1e-4&&Math.abs(d[1]-.039)<1e-4;})());assert.equal(glass.length,20);
 });
 test(lod+': polished round chimney reaches original crest above corrected roof',()=>{
  const t=tris[lod].list.filter(q=>q.material===(lod==='near'?'metal_polished':opaque(lod))&&q.v.every(([x,y,z])=>Math.hypot(x-chimneyXZ[0],z-chimneyXZ[1])<.156&&y>=roof.high-.051));assert.ok(t.length>=(lod==='near'?96:32));
  assert.ok(Math.abs(bounds(t).max[1]-roof.crest)<1e-6);assert.ok(roof.crest-roof.high>2.7);
  const b=bounds(t);assert.ok(b.max[0]-b.min[0]>.30&&b.max[2]-b.min[2]>.30);assert.ok(Math.abs((b.max[0]+b.min[0])/2-chimneyXZ[0])<1e-4&&Math.abs((b.max[2]+b.min[2])/2-chimneyXZ[1])<1e-4);assert.ok(lib.materials.metal_polished.metalness>.8&&lib.materials.metal_polished.roughness<.15);
 });
 test(lod+': east cloth occupies 40% of face, dark solid left door distinct from glass',()=>{
  const {f,L}=edge(6);assert.equal(bannerFraction,.40);
  const cloth=tris[lod].list.filter(t=>t.material===opaque(lod)&&(()=>{const[u,y,d]=span(t,f);return u[0]>L*.5&&u[1]<L&&y[0]>=1.6299&&y[1]<=2.7501&&d[0]>.04&&d[1]<.13&&t.color.split(',').slice(0,3).every(v=>+v>230);})());
  assert.ok(cloth.length>=2);const u=cloth.flatMap(t=>t.v.map(p=>proj(f,p)[0]));assert.ok(Math.abs((Math.max(...u)-Math.min(...u))/L-.40)<.001);
  const door=tris[lod].list.filter(t=>t.material===opaque(lod)&&(()=>{const[u,y,d]=span(t,f);return u[0]>=bannerDoorSpan[0]-.0001&&u[1]<=bannerDoorSpan[1]+.0001&&y[0]>=.3499&&y[1]<=2.4701&&d[0]>.065&&d[1]<.08&&darkTint(t,lod);})());assert.ok(door.length>=2);
  assert.ok(door.some(t=>{const[u,y]=span(t,f);return u[1]-u[0]>.84&&y[1]-y[0]>2.1;}));
 });
}
function channelRange(name){const b=fs.readFileSync(new URL('../../v04-buildings/materials/'+lib.materials[name].file,import.meta.url));let chunks=[],i=8;while(i<b.length){const n=b.readUInt32BE(i);if(b.toString('ascii',i+4,i+8)==='IDAT')chunks.push(b.subarray(i+8,i+8+n));i+=12+n;}const raw=inflateSync(Buffer.concat(chunks)),row=lib.materials[name].size*3+1;let lo=255,hi=0;for(let j=1;j<row;j+=3){lo=Math.min(lo,raw[j]);hi=Math.max(hi,raw[j]);}return hi-lo;}
for(const lod of ['near','far'])test(lod+': both broad curved feathers are actual geometry, preserve collision contours',()=>{
 const t=tris[lod].list;
 for(const c of [{ox:-10.6,oz:-8.2},{ox:-9.38,oz:-8.04}]){
  const f={...c,tx:-1,tz:0,nx:0,nz:-1};const y=gameY(c.ox+origin[0],c.oz+origin[2])-origin[1]-.02;
  const cloth=t.filter(q=>q.material===opaque(lod)&&(()=>{const[u,h,d]=span(q,f);return u[0]>=.0399&&u[1]<=1.3901&&h[0]>y+.92&&h[1]<=y+4.421&&d[0]>-(lod==='near'?.019:.011)&&d[1]<(lod==='near'?.009:.001);})());
  assert.ok(cloth.length>6);const u=cloth.flatMap(q=>q.v.map(p=>proj(f,p)[0]));const h=cloth.flatMap(q=>q.v.map(p=>p[1]));assert.ok(Math.max(...u)-Math.min(...u)>1.30);assert.ok(Math.max(...h)-Math.min(...h)>3.4);
 }
});
test('new coarser contrast variant shared 256px, original texture unchanged, solid selected identities',()=>{
 assert.equal(lib.materials.metal_corrugated_sharp.size,256);assert.ok(channelRange('metal_corrugated_sharp')>2.6*channelRange('metal_corrugated'));
 assert.equal(lib.materials.metal_corrugated.sha256,'88787d8e00c772cdfa81b7b1234cc5cb005ee8e7983248f55dfe41deb689be1a');
 assert.equal(chosen.racing.name,'RENNDREAM');assert.equal(chosen.electric.name,'GREENDREAM');assert.equal(chosen.racing.color,'#70569d');assert.equal(chosen.electric.color,'#4c8a67');
 for(const d of [chosen.racing,chosen.electric]){assert.ok(solidIcons[d.symbol]);assert.ok(wordPolygons(d.name,3,.8).every(p=>p.length>=3));}
});
