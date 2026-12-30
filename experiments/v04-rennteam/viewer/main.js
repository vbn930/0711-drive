import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {createSharedMaterials} from '../../v04-buildings/viewer/shared-materials.js';
import source from '../source/dgm1-extract.json';
const R=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true,powerPreference:'high-performance'});
R.setPixelRatio(1);R.toneMapping=THREE.ACESFilmicToneMapping;R.toneMappingExposure=1.06;
R.localClippingEnabled=true; // optional standalone historical-frontage diagnostic only
R.shadowMap.enabled=true;R.shadowMap.type=THREE.PCFSoftShadowMap;
document.body.prepend(R.domElement);
const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(54,1,.05,250),controls=new OrbitControls(camera,R.domElement);
const hemi=new THREE.HemisphereLight(),sun=new THREE.DirectionalLight();
sun.position.set(-35,70,42);sun.castShadow=true;sun.shadow.mapSize.set(2048,2048);
Object.assign(sun.shadow.camera,{left:-48,right:48,bottom:-40,top:40,near:1,far:150});
sun.shadow.bias=-.00015;sun.shadow.normalBias=.018;scene.add(hemi,sun,sun.target);
const shared=await createSharedMaterials(R,{anisotropy:4}),loader=new GLTFLoader(),models={};
for(const lod of ['near','far']){
 const url=new URL(lod==='near'?'../glb/rennteam.glb':'../glb/rennteam-far.glb',import.meta.url);
 models[lod]=shared.apply((await loader.loadAsync(url.href)).scene);scene.add(models[lod]);}
const ground=new THREE.BufferGeometry(),pts=[],idx=[],cols=[],{width,height,relativeHeightsMm}=source;
for(let j=0;j<height;j++)for(let i=0;i<width;i++){
 const x=source.firstWorldXZ[0]-290+i,z=source.firstWorldXZ[1]+639+j;
 pts.push(x,relativeHeightsMm[j][i]/1000,z);
 const lawn=z>7.5||x<-19.4||x>24,road=z<-12&&z>-24;
 const c=new THREE.Color(lawn?0x718057:road?0x878680:0x9c988e);
 c.multiplyScalar(.95+.06*Math.sin(i*.35)*Math.sin(j*.5));cols.push(c.r,c.g,c.b);
 if(i+1<width&&j+1<height){const a=j*width+i,b=a+1,c=a+width,d=c+1;idx.push(a,c,b,b,c,d);}
}
ground.setAttribute('position',new THREE.Float32BufferAttribute(pts,3));ground.setAttribute('color',new THREE.Float32BufferAttribute(cols,3));ground.setIndex(idx);ground.computeVertexNormals();
const groundMesh=new THREE.Mesh(ground,new THREE.MeshStandardMaterial({vertexColors:true,roughness:.96}));groundMesh.receiveShadow=true;scene.add(groundMesh);
// R1/R2/R3/P5 use accepted kit camera-fit poses (local Y);
// private marked points remain outside Git. R4 is approximate because its
// occluded landmarks failed both camera RMS/physical plausibility checks.
// Every pose is intentionally stable across LOD/time, not a survey/geotag.
const views={
 R1:{"eye":[24.921,1.356,-2.314],"look":[15.533114,4.714524,-1.547249],"fov":88.82,"fit":{"yaw":1.65229,"pitch":0.34251,"roll":0.09876}},
 R2:{"eye":[23.285,2.301,-8.563],"look":[15.033956,2.3288,-2.913266],"fov":54,"fit":{"yaw":2.1712,"pitch":0.00278,"roll":0.01128}},
 R3:{"eye":[-22.389,3.03,-11.391],"look":[-14.227439,2.595637,-5.629034],"fov":45.65,"fit":{"yaw":-2.18553,"pitch":-0.04345,"roll":-0.0381}},
 R4:{eye:[-12.0,2.48,-15.0],look:[-11.9,2.65,-5.0],fov:56},
 P5:{"eye":[3.462,2.615,-27.984],"look":[2.818845,2.25118,-18.011338],"fov":52.24,"fit":{"yaw":3.07719,"pitch":-0.03639,"roll":-0.0018}},
 // Historical P5 predates today's parked van/container/flags. This optional
 // diagnostic keeps its exact same pose but clips the model foreground only.
 'P5-facade':{...{"eye":[3.462,2.615,-27.984],"look":[2.818845,2.25118,-18.011338],"fov":52.24,"fit":{"yaw":3.07719,"pitch":-0.03639,"roll":-0.0018}},clipForeground:true},
 roof:{eye:[0,34,4],look:[0,1.3,0],fov:58},
 north:{eye:[6,5,-27],look:[0,3,-2],fov:52},
 south:{eye:[0,6,26],look:[0,3,0],fov:54}
};
const presets={
 day:{background:0xbcd8ee,hemi:[0xe4f0ff,0x9aa69a,1.38],sun:[0xfff4dc,1.65],windows:0,reflections:1,facades:1,sky:{zenith:'#7fb0e0',horizon:'#dbe9f4',trees:'#4c5a47',ground:'#8b8a82'}},
 night:{background:0x0c1424,hemi:[0x5a72a4,0x2a2e38,1.05],sun:[0x9fb6e8,.4],windows:.75,reflections:.45,facades:.12,sky:{zenith:'#0a1222',horizon:'#26344f',trees:'#070a0c',ground:'#15171b'}}
};
const state={view:'R1',lod:'near',time:'day'};
function resize(){R.setSize(innerWidth,innerHeight);camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();R.render(scene,camera);}addEventListener('resize',resize);
function set(change={}){
 Object.assign(state,change);
 const t=presets[state.time];scene.background=new THREE.Color(t.background);hemi.color.set(t.hemi[0]);hemi.groundColor.set(t.hemi[1]);hemi.intensity=t.hemi[2];sun.color.set(t.sun[0]);sun.intensity=t.sun[1];
 shared.setTime(t);
 // viewer-only shadow/lighting, no runtime registration.
 for(const l of Object.keys(models))models[l].visible=l===state.lod;
 const v=views[state.view];
 // Keep terrain and exact asset/camera; clip only model fragments in front of
 // Z=-7.3 m. This removes historical-photo foreground clutter without
 // revealing a cut-open foundation or changing the delivered GLBs.
 const clipping=v.clipForeground?[new THREE.Plane(new THREE.Vector3(0,0,1),7.3)]:null;
 for(const m of shared.materials.values()){m.clippingPlanes=clipping;m.needsUpdate=true;}
 camera.position.fromArray(v.eye);controls.target.fromArray(v.look);camera.fov=v.fov;camera.updateProjectionMatrix();controls.update();
 if(v.fit){camera.rotation.order='YXZ';camera.rotation.set(v.fit.pitch,v.fit.yaw,v.fit.roll);camera.updateMatrixWorld(true);}
 for(const k of Object.keys(state))document.getElementById(k).value=state[k];
 R.render(scene,camera);
}
for(const k of Object.keys(state))document.getElementById(k).addEventListener('change',e=>set({[k]:e.target.value}));controls.addEventListener('change',()=>R.render(scene,camera));
resize();set();
if(new URLSearchParams(location.search).has('test'))document.getElementById('hud').style.display='none';
// Actual software-rendered night delta: compare window emission enabled vs
// disabled with all other scene state held fixed, with a geometry-occluded
// glass-only mask. Anti-aliased boundary pixels get a 1px dilation.
function probeGlow(){
 if(state.time!=='night')throw Error('glow probe requires night state');
 const gl=R.getContext(),w=gl.drawingBufferWidth,h=gl.drawingBufferHeight;
 const read=()=>{R.render(scene,camera);const out=new Uint8Array(w*h*4);gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,out);return out;};
 const saved=[...shared.materials.values()].map(m=>[m,m.emissiveIntensity]);
 const on=read();for(const [m] of saved)m.emissiveIntensity=0;const off=read();for(const [m,v] of saved)m.emissiveIntensity=v;
 const white=new THREE.MeshBasicMaterial({color:0xffffff}),black=new THREE.MeshBasicMaterial({color:0x000000});
 const materials=[],bg=scene.background;scene.background=new THREE.Color(0);
 scene.traverse(o=>{if(o.isMesh){materials.push([o,o.material]);o.material=o.material.name==='glass'?white:black;}});
 const mask=read();
 for(const [o,m] of materials)o.material=m;scene.background=bg;white.dispose();black.dispose();read();
 let changed=0,nonGlass=0,glassPixels=0;
 for(let i=0;i<w*h;i++){
  const k=4*i;if(mask[k]>24)glassPixels++;
  if(Math.max(Math.abs(on[k]-off[k]),Math.abs(on[k+1]-off[k+1]),Math.abs(on[k+2]-off[k+2]))<=3)continue;
  changed++;let ok=false;const x=i%w,y=Math.floor(i/w);
  for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++)if(x+dx>=0&&x+dx<w&&y+dy>=0&&y+dy<h&&mask[4*((y+dy)*w+x+dx)]>24)ok=true;
  if(!ok)nonGlass++;
 }
 return {changed,nonGlass,glassPixels,width:w,height:h,threshold:3};
}
window.__RENNTEAM__={set,views,state,probeGlow,stats:()=>{
 const model=models[state.lod];let triangles=0,drawCalls=0,materials=[],glow=[];
 model.traverse(o=>{if(o.isMesh){triangles+=o.geometry.index.count/3;drawCalls++;materials.push({name:o.material.name,resolution:[o.material.map.image.width,o.material.map.image.height],emissive:o.material.emissiveIntensity,alpha:o.geometry.attributes.color.itemSize});if(o.material.name==='glass')glow.push(o.material.emissiveIntensity);}});
 return {triangles,drawCalls,materials,glow,render:R.info.render,renderer:R.getContext().getParameter(R.getContext().RENDERER)};
}};
