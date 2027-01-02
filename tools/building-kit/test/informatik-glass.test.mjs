import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { parseGlb } from '../lib/glb.mjs';
import { latLonToWorld } from '../../../scripts/build-roads.mjs';
import { toModelXZ } from '../../../src/buildings3d/data.ts';

// Decode the actual procedural PNG, including all IDAT chunks. The generator
// writes RGB8 with filter 0, and a format change must deliberately update this test.
const raw = f => fs.readFileSync(new URL(f, import.meta.url));
function decodeGlass(bytes) {
  assert.equal(bytes.subarray(0,8).toString('hex'), '89504e470d0a1a0a');
  const idat = []; let size;
  for (let at=8; at<bytes.length;) {
    const n=bytes.readUInt32BE(at), type=bytes.toString('ascii',at+4,at+8), b=bytes.subarray(at+8,at+8+n);
    if(type==='IHDR') { size=b.readUInt32BE(0); assert.equal(size,256);assert.equal(b.readUInt32BE(4),size);assert.deepEqual([...b.subarray(8)], [8,2,0,0,0]); }
    if(type==='IDAT')idat.push(b);
    at += n+12;
  }
  const data=zlib.inflateSync(Buffer.concat(idat)), row=size*3+1;
  assert.equal(data.length,row*size);
  const pixels=[];
  for(let y=0;y<size;y++){assert.equal(data[y*row],0);pixels.push(data.subarray(y*row+1,(y+1)*row));}
  return pixels;
}
function xAmplitude(pixels, bin) {
  const size=pixels.length, cols=Array.from({length:size},(_,x)=>pixels.reduce((s,p)=>s+p[3*x]+p[3*x+1]+p[3*x+2],0)/(3*size));
  const phase=x=>2*Math.PI*bin*x/size;
  return 2/size*Math.hypot(cols.reduce((s,v,x)=>s+v*Math.cos(phase(x)),0),cols.reduce((s,v,x)=>s+v*Math.sin(phase(x)),0));
}
test('drawn glass has no regular 8 cycles/m stripes and preserves exact colour/UV compatibility',()=>{
  const bytes=raw('../../../experiments/v04-buildings/materials/glass.png'), p=decodeGlass(bytes);
  // 2 m texture, former 8 cycles/m sinusoid = bin16. Old PNG: 6.9102 levels;
  // new: 0.00485. Bound is far below the old amplitude, and robust to quantization.
  assert.ok(xAmplitude(p,16)<0.25,`8 cycles/m glass stripe amplitude ${xAmplitude(p,16)}`);
  assert.ok(Math.max(...Array.from({length:64},(_,i)=>xAmplitude(p,i+4)))<1,'no disguised high-frequency vertical stripes');
  const sums=[0,0,0],lo=[255,255,255],hi=[0,0,0];
  for(const row of p)for(let i=0;i<row.length;i++){const c=i%3; sums[c]+=row[i];lo[c]=Math.min(lo[c],row[i]);hi[c]=Math.max(hi[c],row[i]);}
  assert.deepEqual(sums,[8378368,9220096,8957952]);
  assert.ok(hi.every((v,c)=>v-lo[c]<=4),'weak colour variation only');
  for(const y of [127,128]){assert.deepEqual([...p[y].subarray(127*3,128*3)],[128,140,136]);assert.deepEqual([...p[y].subarray(128*3,129*3)],[128,144,140]);}
  assert.ok(bytes.length<=1192,'no growth in shared glass download');
  assert.deepEqual(raw('../../../assets/world/buildings/materials/glass.png'),bytes);
});

const registry=JSON.parse(raw('../../../assets/world/buildings/buildings.json'));
const info=registry.buildings.find(b=>b.id==='informatik');
const north=info.colliders.outlines.filter(r=>r.every(p=>p[1]<=-79.89));
const circles=info.colliders.circles.filter(p=>p[1]<-79.89);
const box=ring=>[Math.min(...ring.map(p=>p[0])),Math.max(...ring.map(p=>p[0])),Math.min(...ring.map(p=>p[1])),Math.max(...ring.map(p=>p[1]))];
const near=level=>parseGlb(zlib.gunzipSync(raw(`../../../assets/world/buildings/${level==='near'?info.detailedGlb:info.distantGlb}`)));
const vertices=(model,material)=>{const a=model.parts.find(p=>p.material===material).position;return Array.from({length:a.length/3},(_,i)=>[a[i*3],a[i*3+1],a[i*3+2]]);};
const almost=(a,b)=>assert.ok(Math.abs(a-b)<0.005,`${a} ≠ ${b}`);

test('north vestibule exists in both delivered models, collision follows its actual extent',()=>{
  assert.equal(north.length,2);const vestibule=north.find(r=>box(r)[1]-box(r)[0]>2);assert.ok(vestibule);
  const [x0,x1,z0,z1]=box(vestibule);assert.equal(z1,-79.89);almost(x1-x0,5.2);almost(z1-z0,.76);
  for(const [lod,glass,frame] of [['near','glass','metal_panel'],['far','far_windows','render']]){
    const model=near(lod), cap=vertices(model,frame).filter(p=>p[2]<-79.92&&p[1]>7.5&&p[1]<7.7);
    assert.ok(cap.length>=4);const bounds=box(cap.map(p=>[p[0],p[2]]));almost(bounds[0],x0);almost(bounds[1],x1);almost(bounds[2],z0);
    assert.ok(vertices(model,glass).some(p=>p[2]<z0+.10&&p[1]>7.4),'outer glazing at the canopy');
    assert.equal(model.drawCalls,lod==='near'?6:2);assert.ok(model.triangles<=(lod==='near'?30000:1500));
  }
});

test('three north bollards and blank slab have matching delivered collision',()=>{
  assert.equal(circles.length,3); assert.equal(info.colliders.circles.length,7); // south four unchanged
  const model=near('near'), posts=vertices(model,'window_frame').filter(p=>p[2]<-80.8&&p[1]<6.1);
  assert.ok(posts.length>0);
  for(const [x,z,r] of circles){const actual=posts.filter(p=>Math.hypot(p[0]-x,p[2]-z)<r);assert.ok(actual.length>8);almost(Math.max(...actual.map(p=>Math.hypot(p[0]-x,p[2]-z))),.07);}
  assert.ok(posts.every(p=>circles.some(([x,z,r])=>Math.hypot(p[0]-x,p[2]-z)<=r)));
  const slab=north.find(r=>box(r)[1]-box(r)[0]<2), actual=vertices(model,'concrete').filter(p=>p[2]<-80);assert.ok(actual.length>0);
  box(actual.map(p=>[p[0],p[2]])).forEach((v,i)=>almost(v,box(slab)[i]));
  const far=vertices(near('far'),'render').filter(p=>p[2]<-80.70);
  box(far.map(p=>[p[0],p[2]])).forEach((v,i)=>almost(v,box(slab)[i]));
});

test('new collision leaves a 2m nominal corridor along pinned OSM footway centerlines',()=>{
  // OSM has no width tag; this checks a designed 1 m half-width clearance,
  // not a claim that the real footway was surveyed as two metres wide.
  const osm=zlib.gunzipSync(raw('../../../data/osm/campus-raw.osm.xml.gz')).toString();
  const rects=north.map(box), rectD=(x,z,[x0,x1,z0,z1])=>Math.hypot(Math.max(x0-x,0,x-x1),Math.max(z0-z,0,z-z1));
  for(const id of ['22923356','455293172','517920611']){
    const way=osm.match(new RegExp(`<way id="${id}"[\\s\\S]*?</way>`))[0];assert.match(way,/k="highway" v="footway"/);
    const pts=[...way.matchAll(/<nd ref="(\d+)"/g)].map(m=>{const node=osm.match(new RegExp(`<node id="${m[1]}"[^>]+>`))[0];return toModelXZ(info,...latLonToWorld(+node.match(/lat="([^"]+)"/)[1],+node.match(/lon="([^"]+)"/)[1]));});
    let min=Infinity;
    for(let i=1;i<pts.length;i++){const a=pts[i-1],b=pts[i],n=Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/.02);for(let k=0;k<=n;k++){const x=a[0]+(b[0]-a[0])*k/n,z=a[1]+(b[1]-a[1])*k/n;min=Math.min(min,...rects.map(r=>rectD(x,z,r)),...circles.map(([cx,cz,r])=>Math.hypot(x-cx,z-cz)-r));}}
    assert.ok(min>=1.01,`footway ${id}: ${min} m`); // 0.02 m sampling => <=0.01 m continuous uncertainty
  }
});
