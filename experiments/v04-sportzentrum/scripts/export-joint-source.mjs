// Analysis-only export for the joint photo solve. No new runtime dependency.
// Outputs only numerical LoD2 and DGM values, outside the Git worktree.
import fs from 'node:fs';
import path from 'node:path';
import {lod2Surfaces} from '../../../tools/building-kit/lib/lod2.mjs';
import {ground,origin,rotationDeg} from './site.mjs';
const out=process.argv[2];if(!out)throw Error('Usage: export-joint-source.mjs OUTPUT_DIRECTORY');
fs.mkdirSync(out,{recursive:true});
const a=rotationDeg*Math.PI/180,c=Math.cos(a),s=Math.sin(a),to=([x,y,z])=>[+(c*(x-origin[0])-s*(z-origin[2])).toFixed(5),+y.toFixed(5),+(s*(x-origin[0])+c*(z-origin[2])).toFixed(5)];
const records=['DEBW_5221000Qyai','DEBW_5221000QWtz','DEBW_5221000QWrB'].map(id=>({id,surfaces:lod2Surfaces([id]).map(r=>({kind:r.kind,rings:r.rings.map(q=>q.map(to))}))}));
fs.writeFileSync(path.join(out,'raw-surfaces.json'),JSON.stringify(records,null,2));
const u0=-45,v0=-45,step=.25,nu=401,nv=321,grid=[];
for(let j=0;j<nv;j++){let row=[];for(let i=0;i<nu;i++)row.push(+ground(u0+i*step,v0+j*step).toFixed(5));grid.push(row);}
fs.writeFileSync(path.join(out,'dgm-local-grid.json'),JSON.stringify({u0,v0,step,nu,nv,grid}));
