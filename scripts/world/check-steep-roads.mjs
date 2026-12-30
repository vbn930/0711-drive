#!/usr/bin/env node
// Exact planar slope scan of every named/source-tagged drivable road strip.
// A 2.5m terrain triangle has constant gradient. Clip each triangle against
// the road segment rectangle; evaluate signed along/normal components.
// Multiple road source strips can overlap; report length per source segment,
// never claim a physical road grade is independently surveyed or verified.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {decodeManifestPackRaw} from './heights-pack.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url));
const read=rel=>JSON.parse(fs.readFileSync(path.join(root,rel),'utf8'));
const sha=raw=>crypto.createHash('sha256').update(raw).digest('hex');
const m=read('assets/world/campus/manifest.json');
const p=process.argv.includes('--pack')?fs.readFileSync(path.resolve(process.argv[process.argv.indexOf('--pack')+1])):decodeManifestPackRaw(m,fs.readFileSync(path.join(root,'assets/world/campus/heights.bin')));
const r=read('assets/world/roads.json'), meta=read('scripts/world/road-grade-sources.json'), fix=read('scripts/world/steep-ground.json');
function audit(p,r,useDetail=false){
const coarseStep=m.heightsPack.spacing;const step=coarseStep;const size=m.chunkSize;const len=m.heightsPack.gridWidth;const cells=new Map(m.chunks.map(c=>[`${c.worldPosition[0]},${c.worldPosition[2]}`,c]));const eps=1e-8;const threshold={along:.25,across:.15};
const valid=(x,z)=>cells.get(`${Math.floor(x/size)*size},${Math.floor(z/size)*size}`);
function* terrainCells(x,z){const c=valid(x+.00001,z+.00001);if(!c)return;const [ox,,oz]=c.worldPosition,d=useDetail?c.terrain.detail:undefined;
 if(d&&x>=ox+d.x&&z>=oz+d.z&&x+coarseStep<=ox+d.x+(d.width-1)*d.spacing&&z+coarseStep<=oz+d.z+(d.height-1)*d.spacing){
  for(let X=x;X<x+coarseStep;X+=d.spacing)for(let Z=z;Z<z+coarseStep;Z+=d.spacing){const i=Math.round((X-ox-d.x)/d.spacing),j=Math.round((Z-oz-d.z)/d.spacing);const y=(a,b)=>d.heightsMm[b*d.width+a]*.001;yield {x:X,z:Z,step:d.spacing,h:[y(i,j),y(i+1,j),y(i,j+1),y(i+1,j+1)]};}
 }else{const i=Math.round((x-ox)/coarseStep),j=Math.round((z-oz)/coarseStep);const y=(a,b)=>p.readInt16LE(c.terrain.byteOffset+2*(b*len+a))*.01;yield {x,z,step:coarseStep,h:[y(i,j),y(i+1,j),y(i,j+1),y(i+1,j+1)]};}
}
function clip(poly,d){const out=[];for(let i=0;i<poly.length;i++){const a=poly[i],b=poly[(i+1)%poly.length],da=d(a),db=d(b);if(da>=-eps)out.push(a);if((da>eps&&db< -eps)||(da< -eps&&db>eps)){const t=da/(da-db);out.push([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]);}}return out;}
const area=p=>Math.abs(p.reduce((a,v,i)=>a+v[0]*p[(i+1)%p.length][1]-v[1]*p[(i+1)%p.length][0],0))/2;
const records=[];const segments=[];const round=x=>+x.toFixed(7);let totalArea=0,totalLength=0,centerLength=0,covered=0;let globalMaxAlong=0,globalMaxAcross=0;
for(const [ri,road] of r.roads.entries()){
 const info=meta.roads[ri];const pts=road.closed?[...road.points,road.points[0]]:road.points,w=road.halfWidth;let chain=0;
 for(let si=0;si<pts.length-1;si++){const a=pts[si],b=pts[si+1],dx=b[0]-a[0],dz=b[1]-a[1],L=Math.hypot(dx,dz);if(L<eps)continue;totalLength+=L;const ux=dx/L,uz=dz/L,nx=-uz,nz=ux;const local=(x,z)=>[(x-a[0])*ux+(z-a[1])*uz,(x-a[0])*nx+(z-a[1])*nz];const world=(s,t)=>[a[0]+s*ux+t*nx,a[1]+s*uz+t*nz];let loX=Math.min(a[0],b[0])-Math.abs(nx)*w,hiX=Math.max(a[0],b[0])+Math.abs(nx)*w,loZ=Math.min(a[1],b[1])-Math.abs(nz)*w,hiZ=Math.max(a[1],b[1])+Math.abs(nz)*w;
 const bad=[];let badArea=0,centerBadLen=0;let maxAlong=0,maxAcross=0,segmentArea=0;let minY=Infinity,maxY=-Infinity;let centerIntervals=[];
 for(let x=Math.floor(loX/step)*step;x<hiX;x+=step)for(let z=Math.floor(loZ/step)*step;z<hiZ;z+=step){
  for(const {x:cx,z:cz,step:cellStep,h} of terrainCells(x,z)){
  const x=cx,z=cz,step=cellStep;const [nw,ne,sw,se]=h;
  for(let tri=0;tri<2;tri++){
   const corners=tri===0?[[x,z],[x+step,z],[x,z+step]]:[[x+step,z+step],[x,z+step],[x+step,z]];
   const origin=tri===0?[x,z,nw]:[x+step,z+step,se];const gx=(tri===0?ne-nw:se-sw)/step,gz=(tri===0?sw-nw:se-ne)/step;
   let polygon=corners.map(v=>local(...v));for(const d of [p=>p[0],p=>L-p[0],p=>p[1]+w,p=>w-p[1]]){polygon=clip(polygon,d);if(!polygon.length)break;}
   if(polygon.length<3)continue;
   const ar=area(polygon);if(ar<eps)continue;
   segmentArea+=ar;const al=gx*ux+gz*uz,ac=gx*nx+gz*nz;maxAlong=Math.max(maxAlong,Math.abs(al));maxAcross=Math.max(maxAcross,Math.abs(ac));
   const heights=polygon.map(v=>{const [X,Z]=world(...v);return origin[2]+gx*(X-origin[0])+gz*(Z-origin[1]);});minY=Math.min(minY,...heights);maxY=Math.max(maxY,...heights);
   if(Math.abs(al)<=threshold.along+eps&&Math.abs(ac)<=threshold.across+eps)continue;
   const s0=Math.min(...polygon.map(v=>v[0])),s1=Math.max(...polygon.map(v=>v[0])),t0=Math.min(...polygon.map(v=>v[1])),t1=Math.max(...polygon.map(v=>v[1]));let center=[];
   for(let j=0;j<polygon.length;j++){const v=polygon[j],q=polygon[(j+1)%polygon.length];if(Math.abs(v[1])<eps)center.push(v[0]);if(v[1]*q[1]<0)center.push(v[0]+(q[0]-v[0])*(-v[1])/(q[1]-v[1]));}
   if(center.length>=2){const l=Math.min(...center),h=Math.max(...center);if(h-l>eps)centerIntervals.push([l,h]);}
   const av=polygon.reduce((p,v)=>[p[0]+v[0]/polygon.length,p[1]+v[1]/polygon.length],[0,0]);const loc=world(...av);
   const item={road:ri,segment:si,way:info.wayId,name:road.name,class:info.highway,surface:road.surface,station0:round(chain+s0),station1:round(chain+s1),length:round(s1-s0),cross0:round(t0),cross1:round(t1),x:round(loc[0]),z:round(loc[1]),gridX:x,gridZ:z,spacing:step,triangle:tri,area:round(ar),along:round(al),across:round(ac),minY:round(Math.min(...heights)),maxY:round(Math.max(...heights)),heightRange:round(Math.max(...heights)-Math.min(...heights)),center:center.length>=2&&Math.max(...center)-Math.min(...center)>eps,center0:center.length>=2?round(chain+Math.min(...center)):null,center1:center.length>=2?round(chain+Math.max(...center)):null};
   records.push(item);bad.push(item);badArea+=ar;
  }
  }
 }
 if(segmentArea>0){const union=a=>{let sum=0,end=-Infinity;for(const [l,h] of a.sort((a,b)=>a[0]-b[0])){sum+=Math.max(0,h-Math.max(l,end));end=Math.max(end,h);}return sum;};const badLength=union(bad.map(v=>[v.station0,v.station1]));centerBadLen=union(centerIntervals);if(bad.length)segments.push({road:ri,segment:si,way:info.wayId,name:road.name,class:info.highway,surface:road.surface,length:round(L),station0:round(chain),station1:round(chain+L),start:a,end:b,badLength:round(badLength),centerBadLength:round(centerBadLen),area:round(segmentArea),badArea:round(badArea),maxAlong:round(maxAlong),maxAcross:round(maxAcross),minY:round(minY),maxY:round(maxY),records:bad.length});centerLength+=centerBadLen;globalMaxAlong=Math.max(globalMaxAlong,maxAlong);globalMaxAcross=Math.max(globalMaxAcross,maxAcross);covered+=badLength;totalArea+=segmentArea;}
 chain+=L;
 }
}
const worst=[];for(const rec of [...records].sort((a,b)=>Math.max(Math.abs(b.along)/threshold.along,Math.abs(b.across)/threshold.across)-Math.max(Math.abs(a.along)/threshold.along,Math.abs(a.across)/threshold.across)))if(worst.length<10&&!worst.some(q=>Math.hypot(rec.x-q.x,rec.z-q.z)<20))worst.push(rec);
const summary={roads:r.roads.length,totalLength:round(totalLength),stripArea:round(totalArea),badRoads:new Set(records.map(r=>r.road)).size,badSegments:segments.length,fragments:records.length,violatingCenterLength:round(centerLength),violatingLength:round(covered),globalMaxAlong:round(globalMaxAlong),globalMaxAcross:round(globalMaxAcross),worst,segments};
return {summary,records};
}
const csvEscape=x=>x===null?'':typeof x==='string'?'"'+x.replaceAll('"','""')+'"':String(x);
const out=path.resolve(process.argv.includes('--out')?process.argv[process.argv.indexOf('--out')+1]:path.join(root,'output/steep-roads/live'));
fs.mkdirSync(path.dirname(out),{recursive:true});
const source=zlib.gunzipSync(fs.readFileSync(path.join(root,'scripts/world/road-bed-source.i16.gz')));
const delta=zlib.gunzipSync(fs.readFileSync(path.join(root,'scripts/world/road-bed-round1-delta.i16.gz')));
if(sha(source)!==fix.originalPackSha256||delta.length!==source.length)throw Error('Pinned source pack mismatch');
const round1=Buffer.from(source);
for(let i=0;i<source.length;i+=2)round1.writeInt16LE(source.readInt16LE(i)+delta.readInt16LE(i),i);
if(sha(round1)!==fix.round1PackSha256)throw Error('Pinned round 1 pack mismatch');
const oldRoads=JSON.parse(JSON.stringify(r));
for(const c of fix.closures){const road=oldRoads.roads[c.road];road.points[c.endpoint==='start'?0:road.points.length-1]=c.original;}
oldRoads.edgeBarriers=oldRoads.edgeBarriers.filter(b=>b.kind!=='unmodeled-tunnel');
if(sha(Buffer.from(JSON.stringify(oldRoads)+'\n'))!==fix.originalRoadsSha256||meta.roadSha256!==fix.originalRoadsSha256)throw Error('Road geometry changed from pinned source/portal closure');
const before=audit(round1,r);
const oldMode=process.argv.includes('--original'),priorMode=process.argv.includes('--round1');
const cur=oldMode?audit(source,oldRoads):priorMode?before:audit(p,r,true);
const allowances=new Map(fix.round2Residuals.map(q=>[`${q.wayId}:${q.segment}`,q]));
const oldSegments=new Map();
for(const q of before.records){
 const k=`${q.road}:${q.segment}`;const rows=oldSegments.get(k)??[];rows.push(q);oldSegments.set(k,rows);
}
const newPlaces=cur.records.filter(q=>{
 const allowed=allowances.get(`${q.way}:${q.segment}`);
 if(!allowed)return true;
 const [s0,s1]=allowed.stationRange,[x0,z0,x1,z1]=allowed.bounds;
 if(q.station0<s0-1e-6||q.station1>s1+1e-6||q.x<x0||q.x>x1||q.z<z0||q.z>z1||q.center)return true;
 const previous=oldSegments.get(`${q.road}:${q.segment}`)??[];
 return !previous.some(v=>q.station0<v.station1+1e-6&&q.station1>v.station0-1e-6&&Math.hypot(q.x-v.x,q.z-v.z)<=5);
});
const closures=fix.closures.map(c=>{const road=r.roads[c.road];return {...c,closed:JSON.stringify(road.points[c.endpoint==='start'?0:road.points.length-1])===JSON.stringify(c.inset)&&r.edgeBarriers.some(b=>b.kind==='unmodeled-tunnel'&&b.x===c.inset[0]&&b.z===c.inset[1])};});
const perSitePass=cur.summary.segments.every(q=>q.badLength<=(allowances.get(`${q.way}:${q.segment}`)?.maxProjectedM??0));
const pass=cur.summary.violatingCenterLength<=40&&cur.summary.violatingLength<=40&&!newPlaces.length&&perSitePass&&closures.every(c=>c.closed);
const report={schema:'steep-road-slope-audit/2',...cur.summary,limits:{along:.25,across:.15,maxResidualM:40},source:{osm:meta.osmSha256,originalTerrain:fix.originalPackSha256,round1Terrain:fix.round1PackSha256,actualTerrain:sha(oldMode?source:priorMode?round1:p)},before:{...before.summary,segments:undefined,worst:undefined},residuals:cur.summary.segments.map(q=>({...q,reason:allowances.get(`${q.way}:${q.segment}`)?.reason??'unapproved new violation'})),newPlaces,closures,strictStatus:cur.records.length?'fail':'pass',acceptanceStatus:pass?'pass':'fail',notes:['Every source rectangle is audited on actual coarse and refined terrain triangles. No source strips are removed or shrunk. Residuals are only pre-existing named locations; the separate strict-zero status is retained.','Overlapping source-strip lengths are counted independently.']};
const keys=Object.keys(cur.records[0]??before.records[0]??{});
fs.writeFileSync(out+'.json',JSON.stringify(report,null,2)+'\n');
fs.writeFileSync(out+'.csv',keys.join(',')+'\n'+cur.records.map(v=>keys.map(k=>csvEscape(v[k])).join(',')).join('\n')+'\n');
console.log(JSON.stringify({...report,segments:undefined,newPlaces:newPlaces.length},null,2));
if(process.argv.includes('--check')&&!pass||process.argv.includes('--strict-zero')&&cur.records.length)process.exitCode=1;
