import {describe,it,expect,vi} from 'vitest';
import * as THREE from 'three';
import {createWeatherEffects} from '../../src/weatherEffects/index.ts';

const create = () => {
  const scene=new THREE.Scene();
  scene.fog=new THREE.Fog(0xcce0ef,130,300);
  scene.background=new THREE.Color(0xbcd8ee);
  return scene;
};
const pos=new THREE.Vector3(0,5,0);
const mesh=(scene:THREE.Scene,name:string)=>scene.getObjectByName(name) as THREE.Mesh<THREE.InstancedBufferGeometry,THREE.ShaderMaterial>;
const settle=(fx:ReturnType<typeof createWeatherEffects>,seconds=8)=>{for(let i=0;i<seconds*60;i++)fx.update(1/60,pos);};
describe('weather effects',()=>{
 it('starts clear, smoothly crossfades rain into snow, and settles at clear',()=>{
  const scene=create(),fx=createWeatherEffects(scene),rain=mesh(scene,'weather-rain'),snow=mesh(scene,'weather-snow');
  expect(rain.visible).toBe(false);expect(snow.visible).toBe(false);
  fx.set({kind:'rain',intensity:1});fx.update(1/60,pos);
  expect(rain.material.uniforms.strength.value).toBeGreaterThan(0);
  expect(rain.material.uniforms.strength.value).toBeLessThan(.05);
  settle(fx);expect(rain.material.uniforms.strength.value).toBe(1);expect(snow.visible).toBe(false);
  fx.set({kind:'snow',intensity:.7});settle(fx,.5);
  expect(rain.visible&&snow.visible).toBe(true);
  expect(rain.material.uniforms.strength.value).toBeLessThan(1);
  expect(snow.material.uniforms.strength.value).toBeLessThan(.7);
  settle(fx);expect(rain.visible).toBe(false);expect(snow.material.uniforms.strength.value).toBe(.7);
  fx.set({kind:'clear',intensity:1});settle(fx);expect(snow.visible).toBe(false);
  expect((scene.fog as THREE.Fog).far).toBe(300);fx.dispose();
 });
 it('fog/cloud/rain changes reuse the scene fog and restore the active quality and time-of-day background',()=>{
  const scene=create(),fog=scene.fog as THREE.Fog,bg=scene.background as THREE.Color;
  const fx=createWeatherEffects(scene),original=bg.clone();
  fx.set({kind:'fog',intensity:1});fx.update(.1,pos);expect(fog.far).toBeLessThan(300);expect(fog.far).toBeGreaterThan(42);
  settle(fx);expect(scene.fog).toBe(fog);expect(fog.far).toBe(42);expect(fog.near).toBe(5);
  const delta=(a:THREE.Color,b:THREE.Color)=>Math.hypot(a.r-b.r,a.g-b.g,a.b-b.b);
  expect(delta(bg,fog.color)).toBeLessThan(delta(original,fog.color));
  expect(bg.equals(fog.color)).toBe(true);
  fx.setFogBase(70,160);expect(fog.far).toBe(42);
  const night=new THREE.Color(0x0c1424);fog.color.set(0x101a2c);fx.setBackgroundBase(night);
  fx.set({kind:'cloudy',intensity:1});settle(fx);expect(fog.far).toBeLessThan(160);expect(fog.far).toBeGreaterThan(100);
  fx.set({kind:'clear',intensity:0});settle(fx);expect(fog.far).toBe(160);expect(fog.near).toBe(70);expect(bg.equals(night)).toBe(true);
  fx.dispose();expect(scene.fog).toBe(fog);
 });
 it('all four quality levels respect strict two draws and 4000 crossfade triangles',()=>{
  const scene=create(),fx=createWeatherEffects(scene),r=mesh(scene,'weather-rain'),s=mesh(scene,'weather-snow');
  let last=0;
  for(let i=0;i<4;i++){fx.setQuality(i);const total=(r.geometry.instanceCount+s.geometry.instanceCount)*2;expect(total).toBeGreaterThan(last);expect(total).toBeLessThanOrEqual(4000);last=total;}
  for(const p of [r,s]){expect(p.geometry.index!.count).toBe(6);expect(p.material.depthWrite).toBe(false);expect(p.material.forceSinglePass).toBe(true);}
  fx.set({kind:'rain',intensity:2});settle(fx);fx.set({kind:'snow',intensity:1});settle(fx,.5);
  expect([r,s].filter(p=>p.visible)).toHaveLength(2);
  for(let i=0;i<480;i++){fx.update(1/60,pos);expect((r.geometry.instanceCount+s.geometry.instanceCount)*2).toBeLessThanOrEqual(4000);}
  expect(s.geometry.instanceCount).toBe(1400);
  expect(s.material.uniforms.sizeX.value).toBeLessThan(.10);
  fx.setProfile('mobile');fx.update(0,pos);
  expect(mesh(scene,'weather-mixed').geometry.instanceCount*2).toBe(2000);
  expect([r,s,mesh(scene,'weather-mixed')].filter(p=>p.visible)).toHaveLength(1);fx.dispose();
 });
 it('steady-state update reuses mesh, uniforms, typed seed buffers and phases even with a fast-moving camera',()=>{
  const scene=create(),fx=createWeatherEffects(scene),r=mesh(scene,'weather-rain'),s=mesh(scene,'weather-snow');
  const seedR=r.geometry.getAttribute('seed'),seedS=s.geometry.getAttribute('seed');
  const ru=r.material.uniforms,su=s.material.uniforms,phaseR=ru.phase.value,phaseS=su.phase.value,camR=ru.cameraWorld.value;
  const vecClone=vi.spyOn(THREE.Vector3.prototype,'clone'),colorClone=vi.spyOn(THREE.Color.prototype,'clone');
  const setAttr=vi.spyOn(THREE.BufferGeometry.prototype,'setAttribute');
  fx.set({kind:'rain',intensity:1});
  for(let i=0;i<600;i++){pos.set(i*2,5,-i*3);fx.update(1/60,pos);}
  expect(scene.children).toHaveLength(3);expect(r.geometry.getAttribute('seed')).toBe(seedR);expect(s.geometry.getAttribute('seed')).toBe(seedS);
  expect(r.material.uniforms).toBe(ru);expect(s.material.uniforms).toBe(su);
  expect(ru.phase.value).toBe(phaseR);expect(su.phase.value).toBe(phaseS);expect(ru.cameraWorld.value).toBe(camR);expect(camR.x).toBe(pos.x);
  expect(phaseR.x).toBeGreaterThanOrEqual(0);expect(phaseR.x).toBeLessThan(28);expect(phaseR.y).toBeLessThan(20);
  expect((seedR as THREE.BufferAttribute).version).toBe(0);expect((seedS as THREE.BufferAttribute).version).toBe(0);
  expect(vecClone).not.toHaveBeenCalled();expect(colorClone).not.toHaveBeenCalled();expect(setAttr).not.toHaveBeenCalled();
  vecClone.mockRestore();colorClone.mockRestore();setAttr.mockRestore();pos.set(0,5,0);fx.dispose();
 });
 it('camera-centred modulo changes only the periodic representative, not physical particle position',()=>{
  const scene=create(),fx=createWeatherEffects(scene),r=mesh(scene,'weather-rain');
  const u=r.material.uniforms,seed=r.geometry.getAttribute('seed') as THREE.InstancedBufferAttribute;
  const width=u.volume.value.x,x=seed.getX(0)*width,rep=(camera:number)=>((x+u.phase.value.x-camera+width/2)%width+width)%width-width/2+camera;
  fx.set({kind:'rain',intensity:1});fx.update(.016,pos);
  const a=rep(0);pos.x=95;fx.update(0,pos);const b=rep(pos.x);
  expect((b-a)/width).toBeCloseTo(Math.round((b-a)/width),9);
  pos.x=0;fx.dispose();
 });
 it('shelter sampling is throttled and smoothly suppresses precipitation (no per-particle query)',()=>{
  let inside=false;
  const query=vi.fn(()=>inside),scene=create(),fx=createWeatherEffects(scene,{isSheltered:query});
  const r=mesh(scene,'weather-rain');fx.set({kind:'rain',intensity:1});settle(fx,4);
  expect(query.mock.calls.length).toBeLessThan(45);expect(r.visible).toBe(true);
  inside=true;settle(fx,2);expect(r.visible).toBe(false);
  inside=false;settle(fx,2);expect(r.visible).toBe(true);fx.dispose();
 });
 it('prepares actual meshes even while clear; handles compile fallback and idempotent disposal',async()=>{
  const scene=new THREE.Scene(),fx=createWeatherEffects(scene),r=mesh(scene,'weather-rain'),s=mesh(scene,'weather-snow');
  const compile=vi.fn(),compileAsync=vi.fn(async()=>{expect(r.visible&&s.visible).toBe(true);throw Error('not supported');});
  await fx.prepare({compile,compileAsync} as unknown as THREE.WebGLRenderer,new THREE.PerspectiveCamera());
  expect(compileAsync).toHaveBeenCalledOnce();expect(compile).toHaveBeenCalledOnce();expect(r.visible||s.visible).toBe(false);
  const rg=vi.spyOn(r.geometry,'dispose'),rm=vi.spyOn(r.material,'dispose'),sg=vi.spyOn(s.geometry,'dispose'),sm=vi.spyOn(s.material,'dispose');
  fx.dispose();fx.dispose();fx.update(1,pos);fx.setQuality(3);fx.set({kind:'snow',intensity:1});
  expect(scene.children).toHaveLength(0);expect(scene.fog).toBeNull();for(const d of [rg,rm,sg,sm])expect(d).toHaveBeenCalledOnce();
 });
 it('shares all height-aware shelter mask flags including ETI passage',()=>{
  const scene=create(),fx=createWeatherEffects(scene);
  const u=mesh(scene,'weather-rain').material.uniforms.coverModes.value as THREE.Vector4;
  expect(mesh(scene,'weather-snow').material.uniforms.coverModes.value).toBe(u);
  expect(mesh(scene,'weather-mixed').material.uniforms.coverModes.value).toBe(u);
  fx.setCoverActive(1|2|8|16);expect(u.toArray()).toEqual([1,2,1,1]);
  fx.setCoverActive(4);expect(u.toArray()).toEqual([0,1,0,0]);
  fx.setCoverActive(16);expect(u.toArray()).toEqual([0,0,0,1]);
  fx.setCoverActive(0);expect(u.toArray()).toEqual([0,0,0,0]);
  fx.dispose();
 });

 it('shelter test includes actual view-space billboard corners and endpoints, not just centers',()=>{
  const scene=create(),fx=createWeatherEffects(scene);
  for(const name of ['weather-rain','weather-snow','weather-mixed']){
   const shader=mesh(scene,name).material.vertexShader;
   expect(shader).toContain('if(!potentialCover())return false;');
   expect(shader).toContain('worldOffset(halfX)');
   expect(shader).toContain('worldOffset(halfY)');
   for(const sample of ['p-y','p+y','p-x-y','p+x-y','p-x+y','p+x+y'])
    expect(shader).toContain('shelteredParticle('+sample+')');
   expect(shader).toContain('shelteredQuad(p,halfX,halfY)');
  }
  fx.dispose();
 });

});

describe('reduced motion preference', () => {
  it('matches OS preference, reduces both desktop and phone count/velocity, keeps weather visible and reacts to a change',()=>{
    let listener:((event:{matches:boolean})=>void)|undefined;
    const remove=vi.fn();
    vi.stubGlobal('window',{matchMedia:vi.fn(()=>({matches:true,addEventListener:(_name:string,fn:typeof listener)=>{listener=fn;},removeEventListener:remove}))});
    const scene=create(),fx=createWeatherEffects(scene),rain=mesh(scene,'weather-rain'),snow=mesh(scene,'weather-snow'),mobile=mesh(scene,'weather-mixed');
    try{
      const normalScene=create(),normal=createWeatherEffects(normalScene,{reducedMotion:false});
      try{
        for(const kind of ['rain','snow'] as const){
          const p=kind==='rain'?rain:snow, n=mesh(normalScene,'weather-'+kind);
          fx.set({kind,intensity:1});normal.set({kind,intensity:1});settle(fx);settle(normal);
          expect(p.visible).toBe(true);expect(p.material.uniforms.strength.value).toBe(1);
          expect(p.geometry.instanceCount).toBe(Math.floor(n.geometry.instanceCount*.25));
          p.material.uniforms.phase.value.y=n.material.uniforms.phase.value.y=.5;
          const start=p.material.uniforms.phase.value.y, normStart=n.material.uniforms.phase.value.y;
          fx.update(.01,pos,30);normal.update(.01,pos,30);
          expect(p.material.uniforms.phase.value.y-start).toBeCloseTo((n.material.uniforms.phase.value.y-normStart)*.3,5);
          expect(p.material.uniforms.speed.value).toBe(6);
          fx.setProfile('mobile');fx.update(0,pos,30);
          expect(mobile.visible).toBe(true);expect(mobile.geometry.instanceCount).toBe(250);
          expect(mobile.material.uniforms.speed.value).toBe(6);
          fx.setProfile('desktop');
        }
      }finally{normal.dispose();}
      listener!({matches:false});fx.update(0,pos,30);expect(snow.geometry.instanceCount).toBe(1400);
      expect(snow.material.uniforms.speed.value).toBe(30);
    }finally{fx.dispose();expect(remove).toHaveBeenCalled();vi.unstubAllGlobals();}
  });
});
