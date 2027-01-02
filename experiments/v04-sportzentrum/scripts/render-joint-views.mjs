// Render the fixed joint candidate cameras against whichever actual model is
// currently loaded; output generated-only images, not reference JPEGs/blends.
// This does not refit either camera. Marker projection tests verify the exact
// camera transform and candidate point reprojection, NOT visibility/likeness.
import fs from 'node:fs';
import path from 'node:path';
import {startSession} from '../../../tools/building-kit/lib/session.mjs';
import {turn} from '../../../tools/building-kit/lib/views.js';
import {measureFittedFrame} from '../../../tools/building-kit/lib/photos.mjs';
import {rotationDeg} from './site.mjs';
const [source,out,...flags]=process.argv.slice(2);if(!source||!out)throw Error('Usage: render-joint-views.mjs RESULT_JSON OUTPUT_FOLDER [--grey]');
fs.mkdirSync(out,{recursive:true});let q=JSON.parse(fs.readFileSync(source,'utf8')).selected,frozen=JSON.parse(fs.readFileSync(new URL('../source/joint-photo-marks.json',import.meta.url)))['photos'];
const roofs=JSON.parse(fs.readFileSync(new URL('../source/lod2-roofs.json',import.meta.url))).bodies[1].roofs,P=q.pyramid;
function points(i){const a=Math.PI/180*P.rotationDeg+(i?q.family[3]*Math.PI/2:0),e=[Math.cos(a),Math.sin(a)],n=[-Math.sin(a),Math.cos(a)],h=P.width/2,C=P.center,L=C.map((v,k)=>v+h*(e[k]-n[k])),R=C.map((v,k)=>v+h*(-e[k]-n[k])),at=(v,y)=>[v[0],y,v[1]];let pts={'pyr-front-left-eave':at(L,P.eave),'pyr-front-right-eave':at(R,P.eave),'pyr-front-left-base':at(L,P.floor),'pyr-front-right-base':at(R,P.floor),'pyr-apex':at(C,P.apex)};if(!i)pts['hall-visible-roof-corner']=q.family[0]==='high-east-roof4'?roofs[4][0][10]:roofs[1][0][0];else Object.assign(pts,q.door);return pts;}
let session=await startSession(),reports=[];try{await session.open('sportzentrum');for(let i=0;i<2;i++){
 let camera=q.cameras[i],p=points(i),correspondences=frozen[i].fit.map(a=>({world:turn(p[a.id],rotationDeg),image:a.px})),r=q.fit[i].points.map(a=>a.errorPx),fit={eye:turn(camera.eye,rotationDeg),yaw:camera.yaw+rotationDeg*Math.PI/180,pitch:camera.pitch,roll:camera.roll,fov:camera.fov,rmsPx:Math.sqrt(r.reduce((s,x)=>s+x*x,0)/r.length),maxPx:Math.max(...r),neighbours:false};let [w,h]=frozen[i].imageSize;
 await session.page.setViewportSize({width:w,height:h});let {clearance}=await session.page.evaluate(([cam,w,h,g])=>window.__kit.setFittedCamera(cam,w,h,g),[fit,w,h,flags.includes('--grey')]);let frame=await session.page.evaluate((p)=>window.__kit.captureFittedFrame(p),correspondences.map(p=>p.world));
 fs.writeFileSync(path.join(out,`joint-camera-${i+1}${flags.includes('--grey')?'-grey':''}.png`),Buffer.from(frame.image,'base64'));
 let measured;try{measured=measureFittedFrame(frame,fit,correspondences,w,h);}catch(e){measured={error:e.message};}reports.push({file:frozen[i].file,exactDgmEyeClearanceM:clearance,candidatePointOnlySolverRmsPx:fit.rmsPx,candidatePointOnlySolverMaxPx:fit.maxPx,framebuffer:measured,sourcePhotoNotIncluded:true,notLikeness:true});
 }let problems=session.problems();fs.writeFileSync(path.join(out,'joint-framebuffer.json'),JSON.stringify({reports,problems},null,2)+'\n');console.log(JSON.stringify({reports,problems},null,2));
}finally{await session.close();}
