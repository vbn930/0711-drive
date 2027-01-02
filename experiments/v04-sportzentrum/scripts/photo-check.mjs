// Hold-out measurements use only the unchanged kit camera fit correspondences.
// Outputs projected pixel errors; this is not a silhouette/pixel registration test.
import fs from 'node:fs';
import {marks,origin,rotationDeg} from './site.mjs';
import {terrainAt} from '../../../tools/building-kit/lib/lod2.mjs';
import {solveCamera} from '../../../tools/building-kit/lib/photos.mjs';
import {projectPoint} from '../../../tools/building-kit/lib/camera-fit.js';
import {turn} from '../../../tools/building-kit/lib/views.js';
import {loadConfig} from '../../../tools/building-kit/lib/config.mjs';
const config=loadConfig('sportzentrum'),frozen=JSON.parse(fs.readFileSync(new URL('../source/photo-marks.json',import.meta.url)));
const result=[];
for(const p of frozen.photos){
 const photo=Object.values(config.photos).find(q=>q.file===p.file),{fit}=solveCamera(photo,rotationDeg);
 const checks=p.checks.map(q=>{const [u,v,depth]=projectPoint(fit,turn(marks[q.id],rotationDeg),photo.width,photo.height);return {id:q.id,photoPx:q.px,projectedPx:[u,v].map(v=>+v.toFixed(2)),depth:+depth.toFixed(2),errorPx:+Math.hypot(u-q.px[0],v-q.px[1]).toFixed(2)};});
 const rms=Math.sqrt(checks.reduce((sum,c)=>sum+c.errorPx**2,0)/checks.length),max=Math.max(...checks.map(c=>c.errorPx)),eyeHeight=fit.eye[1]+origin[1]-terrainAt(fit.eye[0]+origin[0],fit.eye[2]+origin[2]);
 result.push({file:p.file,fitCount:p.fit.length,fitRmsPx:fit.rmsPx,fitMaxPx:fit.maxPx,eyeHeightM:+eyeHeight.toFixed(3),heldOutCount:checks.length,heldOutRmsPx:+rms.toFixed(2),heldOutMaxPx:max,checks});
}
console.log(JSON.stringify(result,null,2));
