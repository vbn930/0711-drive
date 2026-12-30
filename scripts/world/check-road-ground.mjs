#!/usr/bin/env node
// Offline, exact planar intersection of actual generated road and terrain meshes.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ShapeUtils,Vector2} from 'three';
import {createRoadLayer,parseCampusRoadsAsset} from '../../src/layers/roadLayer.ts';
import {createFootprintAudit} from './road-footprint.mjs';
import {expectedRawRoadFootprint,lotRingsOf} from './road-source-footprint.mjs';
import {roadJoints,fillJoint} from '../../src/layers/roadJoints.ts';
import {decodeHeightsPack} from '../../src/world3d/loader.ts';
import {buildTerrainGeometry,terrainDetailGrid} from '../../src/world3d/terrain.ts';
import {createTerrainHeightSampler} from '../../src/world3d/heightSampler.ts';
import {cutGroundOpenings} from '../../src/world3d/openings.ts';
import {createGroundPlan,parseBuildingsData} from '../../src/buildings3d/data.ts';
import {createRoadInfo} from '../../src/world/roadNetwork.ts';
import {toWorldMap} from '../../src/geo/coords.ts';
import {withRoadSurface} from '../../src/physics/ground.ts';
import {ROAD_SURFACE_LIFT} from '../../src/contracts/world.ts';
const root=fileURLToPath(new URL('../../',import.meta.url));
const read=p=>JSON.parse(fs.readFileSync(path.join(root,p),'utf8'));
const m=read('assets/world/campus/manifest.json'),size=m.chunkSize;
const pack=fs.readFileSync(path.join(root,'assets/world/campus/heights.bin'));
const data=decodeHeightsPack(pack.buffer.slice(pack.byteOffset,pack.byteOffset+pack.byteLength),m.heightsPack,m.chunks);
const rawRoads=read('assets/world/roads.json'),rawBuildings=read('assets/world/buildings/buildings.json');
const heights=createTerrainHeightSampler(m.chunks,data,size),roads=parseCampusRoadsAsset(rawRoads);
const groundPlan=createGroundPlan(parseBuildingsData(rawBuildings).ground);
const drive=withRoadSurface(heights,createRoadInfo(toWorldMap(read('src/data/campus-map.json')),roads),groundPlan);
const layer=createRoadLayer(roads,heights,groundPlan),joints=roadJoints(roads.roads);
const footprint=createFootprintAudit(m.chunks,size,lotRingsOf(rawBuildings.ground));
for(const p of expectedRawRoadFootprint(rawRoads,m,rawBuildings.ground))footprint.addExpected(p);
const openings=read('assets/world/station/station.json').parts.flatMap(p=>p.openings);
const SAFE=.02,EPS=1e-8;
// Upper bound for road floating above ground outside declared bridges. No
// committed road ribbon is a bridge (both unmodeled tunnel approaches are
// closed by ground edge barriers). Derived from the audited committed mesh:
// maximum above-ground separation is 0.074003 m (markings), asphalt 0.060012,
// shoulders 0.056012, gravel 0.055011; limit leaves 5.997 mm detection margin.
export const MAX_ROAD_ABOVE_GROUND_M=.08;
const DIAG_LIFT=process.argv.includes('--diagnostic-lift')?+(process.argv[process.argv.indexOf('--diagnostic-lift')+1]):0;
if(!Number.isFinite(DIAG_LIFT))throw Error('Invalid --diagnostic-lift');
const round=(x,n=6)=>+x.toFixed(n);
const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
const area=p=>Math.abs(p.reduce((s,a,i)=>s+a[0]*p[(i+1)%p.length][1]-a[1]*p[(i+1)%p.length][0],0))/2;
const bbox=p=>[Math.min(...p.map(v=>v[0])),Math.min(...p.map(v=>v[1])),Math.max(...p.map(v=>v[0])),Math.max(...p.map(v=>v[1]))];
// Clip a convex polygon by an affine half space; preserve exact edge crossing.
function clip(poly,d){const out=[];for(let i=0;i<poly.length;i++){const a=poly[i],b=poly[(i+1)%poly.length],da=d(a),db=d(b);if(da>=0)out.push(a);if((da>0&&db<0)||(da<0&&db>0)){const t=da/(da-db);out.push([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]);}}return out;}
function triangle(v){const p=v.map(([x,y,z])=>[x,z]),det=cross(...p);if(Math.abs(det)<=EPS)return null;
 const dx=((v[1][1]-v[0][1])*(p[2][1]-p[0][1])-(v[2][1]-v[0][1])*(p[1][1]-p[0][1]))/det;
 const dz=((p[1][0]-p[0][0])*(v[2][1]-v[0][1])-(p[2][0]-p[0][0])*(v[1][1]-v[0][1]))/det;
 return {p,b:bbox(p),det,y:([x,z])=>v[0][1]+dx*(x-p[0][0])+dz*(z-p[0][1])};}
function intersect(a,b){let p=a.p;const sign=Math.sign(b.det);for(let i=0;i<3&&p.length;i++)p=clip(p,q=>sign*cross(b.p[i],b.p[(i+1)%3],q));return p;}
function* triangles(geometry,ox=0,oz=0){const p=geometry.getAttribute('position'),idx=geometry.getIndex();for(let j=0;j<idx.count;j+=3){const v=[0,1,2].map(k=>{const i=idx.getX(j+k);return [p.getX(i)+ox,p.getY(i),p.getZ(i)+oz];});yield [j/3,triangle(v)];}}
const chunks=new Map(m.chunks.map(c=>[`${c.worldPosition[0]},${c.worldPosition[2]}`,c]));
const roadFacesByTile=new Map, counts={}, byOwner={}, roadAreas={}, backFaces={},degenerateFaces={};
for(const c of m.chunks){const [ox,,oz]=c.worldPosition;const g=layer.mount({id:c.id,originX:ox,originZ:oz,size,stride:1,terrainDetail:c.terrain.detail});if(!g)continue;
 const jointCounts={'road-asphalt':0,'road-shoulders':0};
 for(const joint of joints){const [x,z]=joint.at;if(x<ox||x>=ox+size||z<oz||z>=oz+size)continue;const f=fillJoint(joint,(x,z)=>heights.heightAt(x,z),{surface:ROAD_SURFACE_LIFT,kerbInner:ROAD_SURFACE_LIFT-.004,kerbOuter:.045,kerbWidth:.65});for(const [kind,v] of [['road-asphalt',f.asphalt],['road-shoulders',f.shoulder]])for(let i=0;i<v.length;i+=3)if(!v.slice(i,i+3).every(p=>groundPlan.isLot(p[0],p[2])))jointCounts[kind]++;}
 for(const o of g.children){const kind=o.name.split(':')[0],n=o.geometry.index.count/3;counts[kind]=(counts[kind]??0)+n;byOwner[c.id]=(byOwner[c.id]??0)+n;
  for(const [id,t] of triangles(o.geometry)){if(!t){degenerateFaces[kind]=(degenerateFaces[kind]??0)+1;continue;}footprint.addActual(c.id,kind,t.p);const k=id>=(o.geometry.userData.roadJointStart??n-(jointCounts[kind]??0))?kind+'-joint':kind;const face={...t,owner:c.id,kind:k,id};roadAreas[k]=(roadAreas[k]??0)+area(t.p);if(t.det>0)backFaces[k]=(backFaces[k]??0)+1;const [x0,z0,x1,z1]=t.b;
   for(let x=Math.floor(x0/size)*size;x<=x1;x+=size)for(let z=Math.floor(z0/size)*size;z<=z1;z+=size){const target=chunks.get(`${x},${z}`);if(!target)continue;const list=roadFacesByTile.get(target.id)??[];list.push(face);roadFacesByTile.set(target.id,list);}
  }
 }
 layer.unmount(c.id);
}
layer.dispose();
const parkingByTile=new Map;
const parking=roads.parkingAreas.map((flat,id)=>{const ring=[];for(let i=0;i<flat.length;i+=2)ring.push([flat[i],flat[i+1]]);const p={id,area:area(ring),bounds:bbox(ring),surface:'DOP20/ground material on actual terrain triangles (no elevated parking mesh)',nearArea:0,farArea:0,nearStationOpenArea:0,groundYMin:Infinity,groundYMax:-Infinity,wheelLiftMin:Infinity,wheelLiftMax:-Infinity};
 for(const ids of ShapeUtils.triangulateShape(ring.map(([x,z])=>new Vector2(x,z)),[])){
  const t=triangle(ids.map(i=>[ring[i][0],0,ring[i][1]]));if(!t)continue;const [x0,z0,x1,z1]=t.b;
  for(let x=Math.floor(x0/size)*size;x<=x1;x+=size)for(let z=Math.floor(z0/size)*size;z<=z1;z+=size){const target=chunks.get(`${x},${z}`);if(!target)continue;const list=parkingByTile.get(target.id)??[];list.push({t,p});parkingByTile.set(target.id,list);}
 }
 return p;
});
const aggregates={},records=[];const blank=()=>({pairs:0,area:0,unsafeArea:0,aboveArea:0,floatingArea:0,maxExcess:-Infinity,minExcess:Infinity,unsafeFaces:0});
function auditTile(c,stride,opened){const [ox,,oz]=c.worldPosition,{width,height,spacing}=c.terrain;const geo=buildTerrainGeometry(data.get(c.id),width,height,spacing,stride,size,3,terrainDetailGrid(c.terrain.detail));
 if(opened)cutGroundOpenings(geo,openings,ox,oz);
 const cell=spacing*stride,grid=new Map;
 for(const [id,t] of triangles(geo,ox,oz)){if(!t)continue;const [x0,z0,x1,z1]=t.b;
  for(let ix=Math.max(0,Math.floor((x0-ox)/cell));ix<=Math.min(Math.ceil(size/cell)-1,Math.floor((x1-ox)/cell));ix++)for(let iz=Math.max(0,Math.floor((z0-oz)/cell));iz<=Math.min(Math.ceil(size/cell)-1,Math.floor((z1-oz)/cell));iz++){const key=ix+':'+iz,ts=grid.get(key)??[];ts.push(t);grid.set(key,ts);}
 }
 // Parking is the actual ground itself, not an independent raised mesh.
 // Intersect its plan triangles with the emitted ground triangles at each
 // LOD, giving the drawn area and physical/visual lift without a false z-fight.
 for(const {t,p} of parkingByTile.get(c.id)??[]){const [x0,z0,x1,z1]=t.b,seen=new Set;
  for(let ix=Math.max(0,Math.floor((x0-ox)/cell));ix<=Math.min(Math.ceil(size/cell)-1,Math.floor((x1-ox)/cell));ix++)for(let iz=Math.max(0,Math.floor((z0-oz)/cell));iz<=Math.min(Math.ceil(size/cell)-1,Math.floor((z1-oz)/cell));iz++)for(const g of grid.get(ix+':'+iz)??[]){if(seen.has(g))continue;seen.add(g);const poly=intersect(t,g);if(poly.length<3)continue;const a=area(poly);if(a<=EPS)continue;
   p[stride===1?(opened?'nearStationOpenArea':'nearArea'):'farArea']+=a;
   if(stride===1&&!opened){for(const q of poly){const y=g.y(q);p.groundYMin=Math.min(p.groundYMin,y);p.groundYMax=Math.max(p.groundYMax,y);}const q=poly.reduce((s,v)=>[s[0]+v[0]/poly.length,s[1]+v[1]/poly.length],[0,0]);const wheel=drive.sample(...q);if(wheel){const lift=wheel.driveY-wheel.terrainY;p.wheelLiftMin=Math.min(p.wheelLiftMin,lift);p.wheelLiftMax=Math.max(p.wheelLiftMax,lift);}}
  }
 }
 for(const r of roadFacesByTile.get(c.id)??[]){const [x0,z0,x1,z1]=r.b,seen=new Set;let face=blank(),worst=null;
  // Far road ribbons are disabled in their owner chunk. Cross-owner overhangs are the ONLY real far overlap scenario.
  const scenario=stride===1?(opened?'near-station-open':'near'):(r.owner===c.id?'far-hypothetical':'far-cross-owner');
  for(let ix=Math.max(0,Math.floor((x0-ox)/cell));ix<=Math.min(Math.ceil(size/cell)-1,Math.floor((x1-ox)/cell));ix++)for(let iz=Math.max(0,Math.floor((z0-oz)/cell));iz<=Math.min(Math.ceil(size/cell)-1,Math.floor((z1-oz)/cell));iz++)for(const g of grid.get(ix+':'+iz)??[]){if(seen.has(g))continue;seen.add(g);
   const p=intersect(r,g);if(p.length<3)continue;const a=area(p);if(a<=EPS)continue;
   const d=q=>g.y(q)-r.y(q)-DIAG_LIFT;let max=-Infinity,min=Infinity;for(const q of p){const e=d(q);if(e>max){max=e;if(!worst||e>worst.excess)worst={x:q[0],z:q[1],excess:e,roadY:r.y(q)+DIAG_LIFT,groundY:g.y(q),bareY:heights.heightAt(...q),wheelDriveY:drive.sample(...q)?.driveY,wheelSurface:drive.sample(...q)?.kind};}min=Math.min(min,e);}
   face.pairs++;face.area+=a;face.maxExcess=Math.max(face.maxExcess,max);face.minExcess=Math.min(face.minExcess,min);
   if(max> -SAFE){face.unsafeArea+=area(clip(p,q=>d(q)+SAFE));if(max>0)face.aboveArea+=area(clip(p,d));}
   if(min< -MAX_ROAD_ABOVE_GROUND_M){const fp=clip(p,q=>-d(q)-MAX_ROAD_ABOVE_GROUND_M);const fa=fp.length>=3?area(fp):0;if(fa>EPS)face.floatingArea+=fa;}
  }
  if(!face.pairs)continue;const key=scenario+'|'+r.kind,A=aggregates[key]??=blank();for(const k of ['pairs','area','unsafeArea','aboveArea','floatingArea'])A[k]+=face[k];A.maxExcess=Math.max(A.maxExcess,face.maxExcess);A.minExcess=Math.min(A.minExcess,face.minExcess);
  if(face.unsafeArea>EPS||face.floatingArea>EPS){A.unsafeFaces++;records.push({scenario,kind:r.kind,owner:r.owner,terrain:c.id,face:r.id,area:round(face.area),unsafeArea:round(face.unsafeArea),aboveArea:round(face.aboveArea),floatingArea:round(face.floatingArea),minExcess:round(face.minExcess),...Object.fromEntries(Object.entries(worst).map(([k,v])=>[k,typeof v==='number'?round(v):v]))});}
 }
 geo.dispose();
}
for(const c of m.chunks){auditTile(c,1,false);auditTile(c,4,false);if(openings.some(o=>o.some((x,i)=>i%2===0&&x>=c.worldPosition[0]&&x<=c.worldPosition[0]+size&&o[i+1]>=c.worldPosition[2]&&o[i+1]<=c.worldPosition[2]+size)))auditTile(c,1,true);}
const summaries=Object.fromEntries(Object.entries(aggregates).sort().map(([k,v])=>[k,Object.fromEntries(Object.entries(v).map(([n,x])=>[n,round(x)]))]));
const actual=records.filter(r=>r.scenario==='near'||r.scenario==='near-station-open'||r.scenario==='far-cross-owner');
// Ten independent worst places, not ten neighboring faces in the same patch.
function worst(rows){const top=[];for(const r of [...rows].sort((a,b)=>b.excess-a.excess))if(!top.some(q=>Math.hypot(q.x-r.x,q.z-r.z)<8)&&top.length<10)top.push(r);return top;}
const top=worst(actual.filter(r=>r.scenario!=='near-station-open'));
const topNear=worst(actual.filter(r=>r.scenario==='near')),topFarCross=worst(actual.filter(r=>r.scenario==='far-cross-owner'));
const nearArea=Object.entries(aggregates).filter(([k])=>k.startsWith('near|')).reduce((n,[,v])=>n+v.area,0);
const crossOwnerArea=Object.entries(aggregates).filter(([k])=>k.startsWith('far-cross-owner|')).reduce((n,[,v])=>n+v.area,0);
const submittedArea=Object.values(roadAreas).reduce((a,b)=>a+b,0);
const footprintReport=footprint.report();
const report={schema:'road-ground-audit/1',footprint:footprintReport,safeSeparationM:SAFE,counts,byOwner,roadAreas,backFaces,degenerateFaces,submittedArea:round(submittedArea),nearArea:round(nearArea),uncoveredNearArea:round(submittedArea-nearArea),crossOwnerArea:round(crossOwnerArea),summaries,parking:parking.map(p=>Object.fromEntries(Object.entries(p).map(([k,v])=>[k,typeof v==='number'?(Number.isFinite(v)?round(v):null):v]))),top,topNear,topFarCross,notes:['Areas are plan area of each submitted actual road face intersecting terrain; overlapping roads may double-count. Positive excess means ground is above the road; unsafe means separation below 0.02m. Zero plan area vertical skirts excluded. Back-facing submitted road triangles separately counted, not claimed visible from above.','near-station-open is supplemental actual cut terrain for station chunks, near is complete fallback terrain. Road overlays disabled on stride4 owner chunks, far-hypothetical is diagnostic only; far-cross-owner can really occur on mixed LOD boundaries.','Parking has no separate elevated mesh; parking ground triangles are the drawn surface itself. No road versus ground separation applicable. Parking areas intersect actual near/far mesh triangles; wheelLift extrema sampled at intersection polygon centroids using actual surface classifier.']};
const out=path.resolve(process.argv.includes('--out')?process.argv[process.argv.indexOf('--out')+1]:path.join(root,'output/road-ground'));
fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'summary.json'),JSON.stringify(report,null,2)+'\n');
const maxAbove=Math.max(0,...Object.entries(aggregates).filter(([k])=>k.startsWith('near|')||k.startsWith('near-station-open|')||k.startsWith('far-cross-owner|')).map(([,v])=>-v.minExcess));
const keys=['scenario','kind','owner','terrain','face','x','z','area','unsafeArea','aboveArea','floatingArea','excess','minExcess','roadY','groundY','bareY','wheelDriveY','wheelSurface'];fs.writeFileSync(path.join(out,'violations.csv'),keys.join(',')+'\n'+records.map(r=>keys.map(k=>r[k]??'').join(',')).join('\n')+'\n');
console.log(JSON.stringify({counts,backFaces,degenerateFaces,submittedArea:report.submittedArea,nearArea:report.nearArea,uncoveredNearArea:report.uncoveredNearArea,crossOwnerArea:report.crossOwnerArea,maxRoadAboveGroundM:Number(maxAbove.toFixed(6)),roadAboveGroundLimitM:MAX_ROAD_ABOVE_GROUND_M,diagnosticLiftM:DIAG_LIFT,summaries,parkingCount:parking.length,parkingArea:parking.reduce((s,p)=>s+p.area,0),parkingNearArea:parking.reduce((s,p)=>s+p.nearArea,0),parkingFarArea:parking.reduce((s,p)=>s+p.farArea,0),top,topNear,topFarCross,footprint:{materials:footprintReport.materials.length,maxCellError:footprintReport.maxCellError,maxTileError:footprintReport.maxTileError,violations:footprintReport.violations},actualViolations:actual.length,diagnosticViolations:records.length-actual.length,violations:records.length},null,2));
const floatingViolations=records.filter(r=>(r.scenario==='near'||r.scenario==='near-station-open'||r.scenario==='far-cross-owner')&&(r.floatingArea??0)>0).length;
if(process.argv.includes('--check')&&(footprintReport.violations.length||actual.length||floatingViolations||crossOwnerArea>1e-5||Math.abs(submittedArea-nearArea)>.01||Object.values(backFaces).some(n=>n>0)||Object.values(degenerateFaces).some(n=>n>0)))process.exitCode=1;
