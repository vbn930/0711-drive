import fs from 'node:fs'; import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('../..', import.meta.url));
import { SCULPTURE_PLACEMENTS, sculptureWorldRing } from '../../src/sculptures/placements.ts';
const {latLonToWorld}=await import(new URL('../../scripts/build-roads.mjs',import.meta.url).href);
const {sculptureFootprint,SCULPTURE_SIZE}=await import(new URL('../../src/sculptures/models.ts',import.meta.url).href);
const {loadStreetFurnitureWorld}=await import(new URL('../../scripts/build-street-furniture.mjs',import.meta.url).href);
const world=loadStreetFurnitureWorld(root);
const read=f=>JSON.parse(fs.readFileSync(root+'/'+f));
const xml=zlib.gunzipSync(fs.readFileSync(root+'/data/osm/campus-raw.osm.xml.gz')).toString('utf8');
const tags=x=>Object.fromEntries([...x.matchAll(/<tag k="([^"]*)" v="([^"]*)"/g)].map(m=>[m[1],m[2]]));
const nodes=new Map();
for(const m of xml.matchAll(/<node ([^>]*?)(\/>|>([\s\S]*?)<\/node>)/g))nodes.set(/\bid="(\d+)"/.exec(m[1])[1],{lat:+/\blat="([^"]+)"/.exec(m[1])[1],lon:+/\blon="([^"]+)"/.exec(m[1])[1],point:latLonToWorld(+/\blat="([^"]+)"/.exec(m[1])[1],+/\blon="([^"]+)"/.exec(m[1])[1]),tags:tags(m[3]??'')});
const ways=[];
for(const m of xml.matchAll(/<way ([^>]*?)>([\s\S]*?)<\/way>/g)){
 const t=tags(m[2]);if(!t.highway)continue;
 const width=Number(t.width),halfWidth=Number.isFinite(width)&&width>0?width/2: t.highway==='pedestrian'?2:['steps','footway','path','cycleway'].includes(t.highway)?1.25:t.highway==='track'?1.5:2;
 const pts=[...m[2].matchAll(/<nd ref="(\d+)"/g)].map(x=>nodes.get(x[1])?.point).filter(Boolean);
 ways.push({id:/\bid="(\d+)"/.exec(m[1])[1],highway:t.highway,area:t.area,halfWidth,pts});
}
const d=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
function ds(p,a,b){const x=b[0]-a[0],z=b[1]-a[1],l=x*x+z*z,t=l?Math.max(0,Math.min(1,((p[0]-a[0])*x+(p[1]-a[1])*z)/l)):0;return d(p,[a[0]+x*t,a[1]+z*t]);}
const o=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
const sx=(a,b,c,d)=>(o(a,b,c)*o(a,b,d)<0&&o(c,d,a)*o(c,d,b)<0)||[ds(a,c,d),ds(b,c,d),ds(c,a,b),ds(d,a,b)].some(x=>x<1e-8);
const ss=(a,b,c,d)=>sx(a,b,c,d)?0:Math.min(ds(a,c,d),ds(b,c,d),ds(c,a,b),ds(d,a,b));
const inside=(p,ring)=>{let hit=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){const a=ring[i],b=ring[j];if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])hit=!hit;}return hit;};
const edge=(ring,i)=>[ring[i],ring[(i+1)%ring.length]];
const flatten=arr=>Array.from({length:arr.length/2},(_,i)=>arr.slice(i*2,i*2+2));
const ringD=(a,b)=>inside(a[0],b)||inside(b[0],a)?0:Math.min(...a.flatMap((_,i)=>b.map((_,j)=>ss(...edge(a,i),...edge(b,j)))));
const segD=(p,a,b)=>inside(a,p)||inside(b,p)?0:Math.min(...p.map((_,i)=>ss(...edge(p,i),a,b)));
const pointD=(p,a)=>inside(a,p)?0:Math.min(...p.map((_,i)=>ds(a,...edge(p,i))));
const buildings=read('assets/world/colliders.json').footprints.map(([id,rings])=>({id,ring:flatten(rings[0])}));
for(const b of read('assets/world/buildings/buildings.json').buildings) {
 const [x,,z]=b.worldPosition,c=Math.cos(b.rotationYRad),s=Math.sin(b.rotationYRad);
 for(const outline of b.colliders?.outlines??[])buildings.push({id:b.id,ring:outline.map(([a,b])=>[x+a*c+b*s,z-a*s+b*c])});
}
const roads=read('assets/world/roads.json').roads;
const station=read('assets/world/station/station.json');
const fur=Object.values(read('assets/world/street-furniture.json').zones).flat();
const veget=read('assets/world/vegetation.json');


const trees=Object.values(veget.chunks).flat();
const results=[];
for(const placement of SCULPTURE_PLACEMENTS){
 const {kind,x,z,lat,lon,osmNodeId:id}=placement;
 const node=nodes.get(id);
 if(!node||!node.tags.artwork_type&&!node.tags.tourism)throw Error('Missing pinned artwork node '+id);
 if(d(latLonToWorld(lat,lon),[x,z])>1e-5||d(node.point,[x,z])>1)throw Error('Coordinate mismatch '+kind);
 if(world.findChunk(x,z).id!==placement.chunkId||Math.abs(world.heightAt(x,z)-placement.y)>1e-6)throw Error('Tile/height mismatch '+kind);
 const ring=sculptureWorldRing(placement);
 const bins={path:[Infinity,null],road:[Infinity,null],building:[Infinity,null],station:[Infinity,null],furniture:[Infinity,null],tree:[Infinity,null]};
 const upd=(k,d,id)=>{if(d<bins[k][0])bins[k]=[d,id]};
 for(const w of ways)for(let i=1;i<w.pts.length;i++)upd('path',segD(ring,w.pts[i-1],w.pts[i])-w.halfWidth,[w.id,w.highway,w.halfWidth]);
 for(const r of roads)for(let i=1;i<r.points.length;i++)upd('road',segD(ring,r.points[i-1],r.points[i])-r.halfWidth,r.name);
 for(const b of buildings)upd('building',ringD(ring,b.ring),b.id);
 for(const b of station.footprints)upd('station',ringD(ring,flatten(b.ring)),b.id);
 for(const a of station.colliders)if(a.length===5)upd('station',segD(ring,[a[1],a[2]],[a[3],a[4]]),a[0]);else upd('station',pointD(ring,[a[1],a[2]])-a[3],a[0]);
 for(const a of fur)if(d([x,z],[a.x,a.z])<25)upd('furniture',pointD(ring,[a.x,a.z])-1.2,[a.kind,a.id]);
 for(const [tx,tz,rad] of trees)if(d([x,z],[tx,tz])<25)upd('tree',pointD(ring,[tx,tz])-rad/100,[tx,tz,rad]);
 const samples=[[x,z],...ring,...ring.flatMap((a,i)=>{const b=ring[(i+1)%ring.length];return [0.25,0.5,0.75].map(t=>[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]);})];
 const heights=samples.map(p=>world.heightAt(...p)),h0=world.heightAt(x,z);
 const hmin=Math.min(...heights)-h0,hmax=Math.max(...heights)-h0;
 const top={sculptureSpire:.14,sculptureSeats:.08,sculptureHouse:.10,sculptureStage:.32}[kind];
 if(heights.some(v=>!Number.isFinite(v))||hmin<SCULPTURE_SIZE[kind].bottom||hmax>top)throw Error('Base does not meet sampled terrain '+kind);
 if(Math.min(...Object.values(bins).map(a=>a[0]))<0.5)throw Error('Clearance below 0.5 m '+kind+' '+JSON.stringify(bins));
 results.push({kind,id,bins,hmin,hmax});
}
console.log(JSON.stringify(results,null,2));
