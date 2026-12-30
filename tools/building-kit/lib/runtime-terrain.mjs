import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {decodeTerrainI16,sampleTerrainHeight} from '../../../src/world3d/terrain.ts';
const root=fileURLToPath(new URL('../../../',import.meta.url));
// Use the runtime DGM decoder/sampler rather than the kit's older bilinear
// terrainAt, so the generated collision report is identical with or without
// the optional KITREVIEW patch.
const manifest=JSON.parse(fs.readFileSync(root+'assets/world/campus/manifest.json','utf8'));
const packed=fs.readFileSync(root+'assets/world/campus/heights.bin'), decoded=new Map();
export function terrainAt(x,z){
 const c=manifest.chunks.find(({worldPosition:[cx,,cz]})=>x>=cx&&x<=cx+manifest.chunkSize&&z>=cz&&z<=cz+manifest.chunkSize);
 if(!c)return NaN;
 const t=c.terrain;
 if(!decoded.has(c.id)){
  const b=packed.subarray(t.byteOffset,t.byteOffset+t.bytes);
  decoded.set(c.id,decodeTerrainI16(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength),t));
 }
 return sampleTerrainHeight(decoded.get(c.id),t.width,t.height,t.spacing,x-c.worldPosition[0],z-c.worldPosition[2]);
}
