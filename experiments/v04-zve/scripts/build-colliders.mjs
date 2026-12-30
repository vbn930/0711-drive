// Height-aware collision geometry for the terrain-crossing ZVE facade/approach.
// Only geometry that could intersect a car-height band is kept. No photo data.
// Run after build.mjs; --check compares exact deterministic JSON (CRLF tolerated).
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readGlb } from '../../../tools/building-kit/lib/glb.mjs';
import { triangles } from '../../../tools/building-kit/lib/geometry.mjs';
import {main,wing,origin} from './model.mjs';
import {decodeHeightsPackI16} from '../../../src/world3d/heightsCodec.ts';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const dir = new URL('../glb/', import.meta.url);
const model = readGlb(fileURLToPath(new URL('zve.glb',dir)));
if (model.moved.length) throw Error('ZVE collision generator requires untransformed GLB geometry');
const manifest = JSON.parse(fs.readFileSync(root+'assets/world/campus/manifest.json','utf8'));
const bytes = fs.readFileSync(root+'assets/world/campus/heights.bin');
const grids = decodeHeightsPackI16(
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  manifest.heightsPack, manifest.chunks,
);
const map = new Map(manifest.chunks.map(c=>[`${c.worldPosition[0]},${c.worldPosition[2]}`,c]));
const size = manifest.chunkSize, step = 2.5;
const [ox,oy,oz] = origin;
// Millimetre coordinates bound displacement to 0.00087m, far below car-contact tolerance.
const round=n=>+n.toFixed(3);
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
  const ax=Math.min(...xs)-3,bx=Math.max(...xs)+3,az=Math.min(...zs)-3,bz=Math.max(...zs)+3;
  // Clip each planar DGM triangle to the halo rectangle before taking
  // height extremes. Both triangles' extrema occur at rectangle corners
  // or at their SW–NE diagonal intersections. No sampled approximation.
  for(let x=Math.floor(ax/step)*step;x<bx;x+=step)for(let z=Math.floor(az/step)*step;z<bz;z+=step){
    const u0=Math.max(0,(ax-x)/step),u1=Math.min(1,(bx-x)/step),w0=Math.max(0,(az-z)/step),w1=Math.min(1,(bz-z)/step);
    const nw=gridHeight(x,z),ne=gridHeight(x+step,z),sw=gridHeight(x,z+step),se=gridHeight(x+step,z+step);
    const add=(u,w)=>{
      const h=u+w<=1?nw+u*(ne-nw)+w*(sw-nw):se+(1-u)*(sw-se)+(1-w)*(ne-se);
      min=Math.min(min,h);max=Math.max(max,h);
    };
    for(const u of [u0,u1]){for(const w of [w0,w1])add(u,w);if(1-u>=w0&&1-u<=w1)add(u,1-u);}
    for(const w of [w0,w1])if(1-w>=u0&&1-w<=u1)add(1-w,w);
  }
  return Math.min(...ys)<=max+1.7 && Math.max(...ys)>=min+.3;
}
const ts=triangles(model);
if(ts.broken.length)throw Error('Invalid ZVE triangle index');
const surfaces=ts.list.map(t=>t.v).filter(couldHit).map(v=>v.map(p=>p.map(round)));
// Full low shell is solid; add only actual near-model car-height triangles.
const outlines=[[...main,...wing.slice(1,-1)].map(([x,,z])=>[x,z])];
const source='ZVE near GLB and low shell; DGM1 2.5m cells, 0.3–1.7m car-height band, conservative 3m halo';
const output='{\n  "ground": {\n    "outlines": '+JSON.stringify(outlines)+',\n    "circles": [],\n    "surfaces": [\n'+surfaces.map(s=>'      '+JSON.stringify(s)).join(',\n')+'\n    ]\n  },\n  "source": '+JSON.stringify(source)+'\n}\n';
const file=new URL('game-colliders.json',dir);
if(process.argv.includes('--check')){
 if(!fs.existsSync(file)||fs.readFileSync(file,'utf8').replace(/\r\n/g,'\n')!==output)throw Error('ZVE game-colliders.json differs');
}else fs.writeFileSync(file,output);
console.log('ZVE collision surfaces',surfaces.length,'source triangles',model.triangles);
