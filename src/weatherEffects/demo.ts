import * as THREE from 'three';
import { createWeatherEffects, type WeatherKind } from './index.ts';
import { LIGHT, type TimeOfDay } from '../app/timeOfDay.ts';

const scene=new THREE.Scene(), camera=new THREE.PerspectiveCamera(64,innerWidth/innerHeight,.1,600);
const renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});
renderer.setSize(innerWidth,innerHeight);renderer.setPixelRatio(1);
document.body.prepend(renderer.domElement);
scene.fog=new THREE.Fog(LIGHT.day.fog,130,300);
scene.background=new THREE.Color(LIGHT.day.background);
const hemi=new THREE.HemisphereLight(),sun=new THREE.DirectionalLight();
sun.position.set(-15,45,20);scene.add(hemi,sun);
let kind:WeatherKind='clear',time:TimeOfDay='day',strength=1,moving=false,roadZ=13;
const q=new URLSearchParams(location.search);
const inputKind=document.querySelector<HTMLSelectElement>('#kind')!,inputTime=document.querySelector<HTMLSelectElement>('#time')!;
const inputIntensity=document.querySelector<HTMLInputElement>('#intensity')!,inputQuality=document.querySelector<HTMLSelectElement>('#quality')!;
const motion=document.querySelector<HTMLButtonElement>('#motion')!,info=document.querySelector<HTMLElement>('#info')!;
if(['clear','cloudy','fog','rain','snow'].includes(q.get('kind')??''))kind=q.get('kind') as WeatherKind;
if(q.get('time')==='night')time='night';
inputKind.value=kind;inputTime.value=time;
const fx=createWeatherEffects(scene,{quality:3,isSheltered:p=>p.z<-68&&p.z>-76&&Math.abs(p.x)<9&&p.y<6});
const mat=(color:number)=>new THREE.MeshStandardMaterial({color,roughness:.8});
const ground=mat(0x6a825b),road=mat(0x444d53),pavement=mat(0x94978f),line=mat(0xe4e1cc),wall=mat(0xa6a7a5),roof=mat(0x6c7077);
const windowMaterial=new THREE.MeshStandardMaterial({color:0x426078,emissive:0xf9d58a,emissiveIntensity:0,roughness:.45});
const lampMaterial=new THREE.MeshStandardMaterial({color:0xd9d3bb,emissive:0xffe7b0,emissiveIntensity:0});
function box(w:number,h:number,d:number,x:number,y:number,z:number,material:THREE.Material){
 const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),material);m.position.set(x,y,z);scene.add(m);return m;
}
box(550,.2,550,0,-.2,-85,ground);box(12,.04,540,0,.02,-90,road);
for(const s of [-1,1])box(2,.15,540,s*7,.04,-90,pavement);
for(let z=-330;z<80;z+=6)box(.13,.01,2.7,0,.06,z,line);
for(let z=-120;z<=20;z+=26)for(const s of [-1,1]){
 const h=7+(Math.abs(z)%4);box(13,h,15,19*s,h/2,z,wall);box(13.4,.32,15.4,19*s,h+.13,z,roof);
 for(let y=1.6;y<h-1;y+=2.2)for(let k=-5;k<=5;k+=2.5)box(.05,1.12,1.8,s*12.47,y,z+k,windowMaterial);
 const x=8.9*s;box(.13,5.1,.13,x,2.55,z+5.0,roof);box(1.05,.14,.37,x-s*.45,5.12,z+5,lampMaterial);
}
box(18,.7,8,0,6.1,-72,wall);for(const s of [-1,1])box(.7,5.8,1,s*8,2.9,-72,wall);
function lighting(){
 const p=LIGHT[time];
 (scene.background as THREE.Color).set(p.background);(scene.fog as THREE.Fog).color.set(p.fog);
 hemi.color.set(p.hemisphere.sky);hemi.groundColor.set(p.hemisphere.ground);hemi.intensity=p.hemisphere.intensity;
 sun.color.set(p.sun.color);sun.intensity=p.sun.intensity;
 lampMaterial.emissiveIntensity=time==='night'?3:0;windowMaterial.emissiveIntensity=time==='night'?.85:0;
 fx.setBackgroundBase(scene.background as THREE.Color);fx.setLight(time==='night'?.42:1);
}
function pose(){camera.position.set(1.8,3.8,roadZ);camera.lookAt(0,3.5,roadZ-48);}
function weather(){fx.set({kind,intensity:strength});}
lighting();weather();pose();
inputKind.onchange=()=>{kind=inputKind.value as WeatherKind;weather();};
inputTime.onchange=()=>{time=inputTime.value as TimeOfDay;lighting();};
inputIntensity.oninput=()=>{strength=Number(inputIntensity.value);weather();};
inputQuality.onchange=()=>fx.setQuality(Number(inputQuality.value));
motion.onclick=()=>{moving=!moving;motion.textContent=moving?'Stop':'Drive';};
addEventListener('resize',()=>{camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();renderer.setSize(innerWidth,innerHeight);});
function render(dt:number){
 if(moving){roadZ-=dt*28;if(roadZ< -122)roadZ=13;pose();}
 fx.update(dt,camera.position);renderer.render(scene,camera);
}
await fx.prepare(renderer,camera);
for(let i=0;i<480;i++)fx.update(1/60,camera.position);
render(0);
Object.assign(window,{__weatherDemo:{ready:true,still:q.get('still')==='1',metrics:()=>({calls:renderer.info.render.calls,triangles:renderer.info.render.triangles,programs:renderer.info.programs?.length??0}),render}});
let last=performance.now();
function frame(now:number){
 const dt=Math.min(.05,Math.max(0,(now-last)/1000));last=now;
 render(dt);info.textContent=`${kind} · ${time} · ${renderer.info.render.calls} total draws`;
 requestAnimationFrame(frame);
}
if(q.get('still')!=='1')requestAnimationFrame(frame);
addEventListener('pagehide',()=>{fx.dispose();renderer.dispose();},{once:true});
