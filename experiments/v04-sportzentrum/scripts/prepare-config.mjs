import fs from 'node:fs';
import {layout,origin,rotationDeg,bodies,bottom,pyrRing,marks,ground} from './site.mjs';
const m=JSON.parse(fs.readFileSync(new URL('../source/photo-marks.json',import.meta.url)));
const photos={};
for(const [i,p] of m.photos.entries()){
 const name=['hall-glazed-pyramid','hall-north-door'][i];
 photos[name]={file:p.file,width:p.imageSize[0],height:p.imageSize[1],points:p.fit.map(f=>[f.id,marks[f.id],f.px]),start:i===0?{eye:[17,ground(17,-12)+1.65,-12],look:[11.87,8.5,2.39],fov:66}:{eye:[-1.6,ground(-1.6,-8)+1.65,-8],look:[3.4,7,-2.77],fov:66},neighbours:false};
}
const cfg={id:'sportzentrum',name:'Sportzentrum (Allmandring 28, 28B, 28F), three bodies',kind:'parts',lod2:bodies.map(b=>b.id),near:'experiments/v04-sportzentrum/glb/sportzentrum.glb',far:'experiments/v04-sportzentrum/glb/sportzentrum-far.glb',position:origin,rotationDeg,axesDeg:rotationDeg,build:['node','experiments/v04-sportzentrum/scripts/build.mjs'],tests:[['node','--test','experiments/v04-sportzentrum/scripts/model.test.mjs']],flatNormals:true,accepted:{},ground:{bottom,rings:bodies.flatMap(b=>b.footprint.map(f=>f.ring))},views:{'entry-ne':{eye:[24,7.8,-5.5],look:[11.87,8,2],fov:64,neighbours:false},'entry-nw':{eye:[-4,6.8,-10],look:[8,7,-1],fov:60,neighbours:false},'extension-east':{eye:[43,9,20],look:[21,7,28],fov:60,neighbours:false},'institute-south':{eye:[20,8,-4],look:[14,8,-22],fov:60,neighbours:false},'overview':{eye:[90,80,-80],look:[-5,6,9],fov:60,neighbours:false}},photos,note:'LGL dl-de/by-2-0 modified. Independent photo fit and disjoint check point records, source photos not distributed; runtime split at pre-existing chunk boundary (combined mesh budget).' };
fs.writeFileSync(new URL('../../../tools/building-kit/buildings/sportzentrum.json',import.meta.url),JSON.stringify(cfg,null,2)+'\n');
