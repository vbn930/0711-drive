// Height-aware collision geometry for the terrain-crossing IZ stair/bridge.
// Only geometry that could intersect a car-height band is kept. No photo data.
// Run after build.mjs; --check compares exact deterministic JSON (CRLF tolerated).
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readGlb } from '../../../tools/building-kit/lib/glb.mjs';
import { triangles } from '../../../tools/building-kit/lib/geometry.mjs';
import {makeFrame,toXZ} from '../../v04-mensa/src/frame.js';
import {decodeHeightsPackI16} from '../../../src/world3d/heightsCodec.ts';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const dir = new URL('../glb/', import.meta.url);
const card = JSON.parse(fs.readFileSync(new URL('iz.json',dir),'utf8'));
const model = readGlb(fileURLToPath(new URL('iz.glb',dir)));
if (model.moved.length) throw Error('IZ collision generator requires untransformed GLB geometry');
const manifest = JSON.parse(fs.readFileSync(root+'assets/world/campus/manifest.json','utf8'));
const bytes = fs.readFileSync(root+'assets/world/campus/heights.bin');
const grids = decodeHeightsPackI16(
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  manifest.heightsPack, manifest.chunks,
);
const map = new Map(manifest.chunks.map(c=>[`${c.worldPosition[0]},${c.worldPosition[2]}`,c]));
const size = manifest.chunkSize, step = 2.5;
const [ox,oy,oz] = card.worldPosition;
const round=n=>+n.toFixed(6);
function gridHeight(x,z) {
  const cx = Math.floor(x/size)*size, cz = Math.floor(z/size)*size;
  const c=map.get(`${cx},${cz}`);
  if(!c||c.terrain.spacing!==step)throw Error('Missing matching terrain grid');
  const t=c.terrain,i=Math.round((x-cx)/step),j=Math.round((z-cz)/step);
  const grid=grids.get(c.id);
  if(!grid)throw Error('Missing decoded terrain grid');
  return t.offset+t.scale*grid[j*t.width+i];
}
// A 3m halo (larger than the car-disc radius plus a physics substep) and
// complete DGM triangle-cell vertex range ensure pruning is conservative.
function couldHit(v) {
  const xs=v.map(p=>p[0]+ox),ys=v.map(p=>p[1]+oy),zs=v.map(p=>p[2]+oz);
  let min=Infinity,max=-Infinity;
  for(let x=Math.floor((Math.min(...xs)-3)/step)*step;x<=Math.ceil((Math.max(...xs)+3)/step)*step;x+=step)
    for(let z=Math.floor((Math.min(...zs)-3)/step)*step;z<=Math.ceil((Math.max(...zs)+3)/step)*step;z+=step){
      const h=gridHeight(x,z);min=Math.min(min,h);max=Math.max(max,h);
    }
  return Math.min(...ys)<=max+1.7 && Math.max(...ys)>=min+.3;
}
const ts=triangles(model);
if(ts.broken.length)throw Error('Invalid IZ triangle index');
const surfaces=ts.list.map(t=>t.v).filter(couldHit).map(v=>v.map(p=>p.map(round)));
const lower=card.colliders.parts.find(p=>p.volumeId==='lower-storey');
const values=JSON.parse(fs.readFileSync(new URL('../data/iz.json',import.meta.url),'utf8')).values;
const v=Object.fromEntries(Object.entries(values).map(([k,x])=>[k,x.value]));
const f=makeFrame(0,0,v.angleDeg*Math.PI/180);
const southWall=d=>58.22-(58.22-53.57)*d/22.47;
const mapped=(points,minY,maxY)=>({outline:points.map(([u,d])=>toXZ(f,u,d).map(round)),minY,maxY});
const r=v.ribbon, s=v.sign;
const volumes=card.colliders.parts.filter(p=>['sign-wall','south-block','pedestrian-bridge'].includes(p.volumeId)).map(p=>({outline:p.footprint,minY:p.minY,maxY:p.maxY}));
volumes.push(mapped([[r.north,r.east],[r.south,r.east],[southWall(r.west)-.45,r.west],[r.north,r.west]],r.sill-.02,v.slabs.bandUnder+.05));
volumes.push(mapped([[r.slabNorth,.025],[r.south+.03,.025],[southWall(15.35)-.4,15.35],[r.slabNorth,15.35]],r.slabUnder,r.sill));
volumes.push(mapped([[s.u[1]-.3,13.2],[v.base.u[0]+.2,13.2],[v.base.u[0]+.2,14.7],[s.u[1]-.3,14.7]],v.base.bottom+.01,v.base.top-.01));
const ground={outlines:[lower.footprint],circles:[],surfaces,volumes};
const output=JSON.stringify({ground,source:'IZ near GLB and documented solids; DGM1 2.5m cells, 0.3–1.7m car-height band, conservative 3m spatial halo'},null,2)+'\n';
const file=new URL('game-colliders.json',dir);
if(process.argv.includes('--check')){
 if(!fs.existsSync(file)||fs.readFileSync(file,'utf8').replace(/\r\n/g,'\n')!==output)throw Error('IZ game-colliders.json differs');
}else fs.writeFileSync(file,output);
console.log('IZ collision surfaces',surfaces.length,'source triangles',model.triangles,'interior volumes',volumes.length);
