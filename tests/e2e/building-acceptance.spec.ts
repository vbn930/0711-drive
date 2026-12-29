/** Per-replacement browser acceptance; use the built game and its actual resident scene. */
import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { hook, open, settle, shot, teleport, test } from './helpers.ts';

type Pose = {x:number; z:number; heading:number};
type Profile = 'desktop'|'mobile';
type Level = 'near'|'far'|'fallback';
type Entry = {id:string; chunk:string; detailedGlb:string; distantGlb:string};
const entries: Entry[] = JSON.parse(fs.readFileSync(path.resolve('assets/world/buildings/buildings.json'),'utf8')).buildings;
const expectations: Record<string,{browser:Record<Profile,{near:Pose;far:Pose}>}> = JSON.parse(fs.readFileSync(path.resolve('tests/world/building-acceptance-expectations.json'),'utf8'));
const limits = {desktop:{drawCalls:200,triangles:500_000,textureMiB:150},mobile:{drawCalls:120,triangles:250_000,textureMiB:96}} as const;

// Import the very same Three module that the production page has loaded, instead of
// constructing a substitute scene or altering bundled application code. Object3D's
// own prototype methods identify it even when Vite minifies export names.
async function probe(page:Page,id:string,want:Level) {
  return page.evaluate(async ({id,want})=>{
    const names = ['near','far','fallback'] as const;
    type Kind = typeof names[number];
    const resources = performance.getEntriesByType('resource').map(e=>e.name);
    const urls = [...new Set(resources.filter(u=>/\/assets\/three-[^/]+\.js(?:\?|$)/.test(u)))];
    if(urls.length!==1)throw new Error(`expected one production Three module, got ${urls.join(', ')}`);
    const mod = await import(/* @vite-ignore */ urls[0]);
    const protos = [...new Set(Object.values(mod).map((v:any)=>v?.prototype).filter(p=>p && ['add','traverse','onBeforeRender','onAfterRender'].every(k=>Object.hasOwn(p,k) && typeof p[k]==='function')))];
    if(protos.length!==1)throw new Error(`expected Object3D prototype, got ${protos.length}`);
    const p:any=protos[0], before=p.onBeforeRender, after=p.onAfterRender;
    const observed=Object.fromEntries(names.map(k=>[k,{draws:0,visibleSamples:0,queries:0}])) as Record<Kind,{draws:number;visibleSamples:number;queries:number}>;
    const queued:{kind:Kind;gl:WebGL2RenderingContext;q:WebGLQuery}[]=[];
    let active:{kind:Kind;gl:WebGL2RenderingContext;q:WebGLQuery;object:any}|null=null;
    const samples:{drawCalls:number;triangles:number;worldTextureBytes:number;profile:string;chunksFailed:number}[]=[];
    let enabled=true;
    let actualRenderer:any, actualScene:any, actualCamera:any;
    p.onBeforeRender=function(renderer:any,scene:any,camera:any,geometry:any,...rest:any[]){
      before.call(this,renderer,scene,camera,geometry,...rest);
      if(!enabled || !this.isMesh || !geometry?.attributes?.position?.count || !camera?.isPerspectiveCamera || renderer.getRenderTarget()!==null)return;
      let kind:Kind|undefined;
      for(let node=this;node;node=node.parent){
        if(node.name===`${id}:near`){kind='near';break;}
        if(node.name===`${id}:far`){kind='far';break;}
        if(node.name.endsWith(`_lod2_${id}`)){kind='fallback';break;}
      }
      if(!kind)return;
      actualRenderer=renderer; actualScene=scene; actualCamera=camera;
      if(active)throw new Error('nested target occlusion query');
      const gl=renderer.getContext() as WebGL2RenderingContext;
      const q=gl.createQuery();
      if(!q)throw new Error('WebGL2 occlusion query unavailable');
      gl.beginQuery(gl.ANY_SAMPLES_PASSED,q);
      active={kind,gl,q,object:this};
    };
    p.onAfterRender=function(renderer:any,...rest:any[]){
      if(active?.object===this){
        const {kind,gl,q}=active;active=null;
        gl.endQuery(gl.ANY_SAMPLES_PASSED);
        observed[kind].draws++;observed[kind].queries++;
        queued.push({kind,gl,q});
      }
      after.call(this,renderer,...rest);
    };
    const frame=()=>new Promise<void>(r=>requestAnimationFrame(()=>r()));
    try {
      // Actual main framebuffer samples, not shadow-map submission or GPU warmup.
      // The occlusion bit counts a mesh passing depth/stencil at that draw; it
      // does not claim a pixel-perfect final screenshot or architectural accuracy.
      for(let i=0;i<4;i++){await frame();samples.push((window as any).__VAIHINGEN_TEST__.getRenderStats());}
      enabled=false;
      const deadline=performance.now()+15000;
      while(queued.length && performance.now()<deadline){
        for(let i=queued.length-1;i>=0;i--){
          const {kind,gl,q}=queued[i];
          if(!gl.getQueryParameter(q,gl.QUERY_RESULT_AVAILABLE))continue;
          if(gl.getQueryParameter(q,gl.QUERY_RESULT))observed[kind].visibleSamples++;
          gl.deleteQuery(q);queued.splice(i,1);
        }
        if(queued.length)await frame();
      }
      if(queued.length)throw new Error('GPU query results timed out');
      // Independently demonstrate a contribution to the FINAL image, not just
      // an early draw later occluded by another object. At constant scene/camera
      // state, render visible/hidden/visible; keep the shadow map fixed so a
      // shadow alone cannot count as visible model pixels.
      if(!actualRenderer || !actualScene || !actualCamera)throw new Error('target was never rendered');
      const roots:any[]=[];
      actualScene.traverse((o:any)=>{
        if(o.visible && (want==='fallback' ? o.name.endsWith(`_lod2_${id}`) : o.name===`${id}:${want}`))roots.push(o);
      });
      if(!roots.length)throw new Error('no visible target root to compare');
      const gl=actualRenderer.getContext() as WebGL2RenderingContext;
      const shadow=actualRenderer.shadowMap, auto=shadow.autoUpdate, needs=shadow.needsUpdate;
      const read=()=>{
        actualRenderer.render(actualScene,actualCamera);
        const pixels=new Uint8Array(gl.drawingBufferWidth*gl.drawingBufferHeight*4);
        gl.readPixels(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        return pixels;
      };
      let changedPixels=0, unstablePixels=0;
      try{
        shadow.autoUpdate=false; shadow.needsUpdate=false;
        const show=read();
        roots.forEach(o=>o.visible=false);
        const hide=read();
        roots.forEach(o=>o.visible=true);
        const restored=read();
        for(let i=0;i<show.length;i+=4){
          const diff=(a:Uint8Array,b:Uint8Array)=>Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]));
          if(diff(show,restored)>2)unstablePixels++;
          else if(diff(show,hide)>2 && diff(restored,hide)>2)changedPixels++;
        }
      }finally{
        roots.forEach(o=>o.visible=true);
        shadow.autoUpdate=auto;shadow.needsUpdate=needs;
      }
      return {observed,samples,changedPixels,unstablePixels};
    } finally {
      enabled=false;p.onBeforeRender=before;p.onAfterRender=after;
      for(const {gl,q}of queued)gl.deleteQuery(q);
    }
  },{id,want});
}

async function checkPose(page:Page,entry:Entry,profile:Profile,pose:Pose,want:Level){
  expect([pose.x,pose.z,pose.heading].every(Number.isFinite),`${entry.id} ${profile} ${want} valid pose`).toBe(true);
  await teleport(page,pose.x,pose.z,pose.heading);
  await settle(page);
  await expect.poll(()=>hook(page,(g,id)=>g.getBuildingLevels()[id],entry.id),{timeout:20_000}).toBe(want==='fallback'?null:want);
  await settle(page);
  const {observed,samples,changedPixels,unstablePixels}=await probe(page,entry.id,want);
  expect(samples.length,'actual frame samples').toBeGreaterThan(0);
  console.log(`BUILDING_ACCEPTANCE ${JSON.stringify({id:entry.id,profile,want,pose,observed,changedPixels,unstablePixels,samples})}`);
  expect(observed[want].draws,`${entry.id} ${want} submitted to main renderer`).toBeGreaterThan(0);
  expect(changedPixels, `${entry.id} ${want} stable final-image pixels differ if the target is hidden`).toBeGreaterThan(0);
  expect(observed[want].visibleSamples,`${entry.id} ${want} passed depth test`).toBeGreaterThan(0);
  for(const k of ['near','far','fallback'] as const)if(k!==want)expect(observed[k].draws,`${entry.id} unexpected ${k} draw`).toBe(0);
  const limit=limits[profile];
  for(const s of samples){
    expect(s.profile).toBe(profile);expect(s.chunksFailed).toBe(0);
    expect(s.drawCalls).toBeGreaterThan(0);expect(s.triangles).toBeGreaterThan(0);expect(s.worldTextureBytes).toBeGreaterThan(0);
    expect(s.drawCalls).toBeLessThanOrEqual(limit.drawCalls);expect(s.triangles).toBeLessThanOrEqual(limit.triangles);expect(s.worldTextureBytes/(1024*1024)).toBeLessThanOrEqual(limit.textureMiB);
  }
}

for(const profile of ['desktop','mobile'] as const)test.describe(`per-building ${profile}`,()=>{
  if(profile==='mobile')test.use({viewport:{width:844,height:390},deviceScaleFactor:3,isMobile:true,hasTouch:true});
  test('fixture covers exactly the replacement manifest',()=>{
    expect(entries.length).toBeGreaterThan(0);
    expect(Object.keys(expectations).sort()).toEqual(entries.map(b=>b.id).sort());
  });
  for(const entry of entries){
    test(`${entry.id}: near/far actual visible draw and budgets`,async({page},info)=>{
      const poses=expectations[entry.id]?.browser?.[profile];expect(poses,`missing ${entry.id} ${profile} poses`).toBeDefined();
      await open(page);await hook(page,g=>g.setQualityMode('medium'));
      // Far first prevents prior near hysteresis. Explicit medium gives the same
      // geometry distance policy on physical GPUs and under software smoke runs.
      for(const lod of ['far','near'] as const){
        await checkPose(page,entry,profile,poses![lod],lod);
        await info.attach(`${entry.id}-${profile}-${lod}`,{body:await shot(page,`acceptance-${entry.id}-${profile}-${lod}`),contentType:'image/png'});
      }
    });
    test(`${entry.id}: both model files 404, original LoD2 visibly drawn`,async({page,problems},info)=>{
      const poses=expectations[entry.id]?.browser?.[profile];expect(poses).toBeDefined();
      const urls=new Set([entry.detailedGlb,entry.distantGlb].map(file=>`/world/derived/buildings/${file}`));
      const hits=new Map<string,number>();
      await page.route(url=>urls.has(url.pathname),async route=>{
        const pathname=new URL(route.request().url()).pathname;hits.set(pathname,(hits.get(pathname)??0)+1);
        await route.fulfill({status:404,body:'acceptance injected missing model'});
      });
      await open(page);await hook(page,g=>g.setQualityMode('medium'));
      await teleport(page,poses!.near.x,poses!.near.z,poses!.near.heading);
      // Ensure both files really failed all three attempts, rather than passing
      // on the initial null while replacement downloads are still queued.
      await expect.poll(()=>[...urls].map(u=>hits.get(u)??0),{timeout:30_000}).toEqual([3,3]);
      await checkPose(page,entry,profile,poses!.near,'fallback');
      await info.attach(`${entry.id}-${profile}-fallback`,{body:await shot(page,`acceptance-${entry.id}-${profile}-fallback`),contentType:'image/png'});
      expect(problems.length).toBeGreaterThan(0);
      const unexpected=problems.filter(p=>!(/^console: .*404/.test(p)|| [...urls].some(u=>p.startsWith('404 ')&&p.endsWith(u))));
      expect(unexpected).toEqual([]);problems.length=0;
    });
  }
});
