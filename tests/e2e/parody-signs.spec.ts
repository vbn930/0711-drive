import {expect,type Page} from '@playwright/test';
import {hook,open,settle,shot,teleport,test} from './helpers.ts';
const poses=[
 {id:'parody-hdm-lawn',near:{x:-502,z:395,heading:-3.11141314},far:{x:-502,z:440,heading:-3.126},centre:{x:-502.8,z:368.5},hasFar:false},
 {id:'parody-hlrs',near:{x:-856,z:441,heading:-.32175055},far:{x:-846,z:405,heading:-.288},centre:{x:-862,z:459},hasFar:true}
];
async function sample(page:Page,id:string){
 return page.evaluate(async id=>{
  const urls=[...new Set(performance.getEntriesByType('resource').map(e=>e.name).filter(u=>/\/assets\/three-[^/]+\.js(?:\?|$)/.test(u)))];
  if(urls.length!==1)throw Error('Production Three module not found');const mod=await import(/* @vite-ignore */ urls[0]);
  const protos=[...new Set(Object.values(mod).map((v:any)=>v?.prototype).filter(p=>p&&['add','traverse','onBeforeRender','onAfterRender'].every(k=>Object.hasOwn(p,k)&&typeof p[k]==='function')))];if(protos.length!==1)throw Error('Object3D prototype missing');
  const p=protos[0],before=p.onBeforeRender,after=p.onAfterRender;const draws={near:0,far:0},visible={near:0,far:0},q:{kind:'near'|'far';gl:WebGL2RenderingContext;query:WebGLQuery}[]=[];let active:any=null,enabled=true,flat=true;
  const frame=()=>new Promise<void>(r=>requestAnimationFrame(()=>r()));
  p.onBeforeRender=function(renderer:any,scene:any,camera:any,geometry:any,...rest:any[]){
   before.call(this,renderer,scene,camera,geometry,...rest);
   if(!enabled||renderer.getRenderTarget()!==null||!camera.isPerspectiveCamera||!this.isMesh)return;
   const kind=this.name===id+':near'?'near':this.name===id+':far'?'far':null;if(!kind)return;
   flat&&=this.material.map===null&&this.material.emissive.getHex()===0;
   const gl=renderer.getContext() as WebGL2RenderingContext,query=gl.createQuery();if(!query)throw Error('No occlusion query');gl.beginQuery(gl.ANY_SAMPLES_PASSED,query);
   active={kind,gl,query,object:this};
  };
  p.onAfterRender=function(renderer:any,...rest:any[]){if(active?.object===this){const {kind,gl,query}=active as {kind:'near'|'far';gl:WebGL2RenderingContext;query:WebGLQuery};active=null;gl.endQuery(gl.ANY_SAMPLES_PASSED);draws[kind]++;q.push({kind,gl,query});}after.call(this,renderer,...rest)};
  try{
   for(let i=0;i<5;i++)await frame();enabled=false;
   const end=performance.now()+15000;while(q.length&&performance.now()<end){for(let i=q.length-1;i>=0;i--){const {kind,gl,query}=q[i];if(!gl.getQueryParameter(query,gl.QUERY_RESULT_AVAILABLE))continue;if(gl.getQueryParameter(query,gl.QUERY_RESULT))visible[kind]++;gl.deleteQuery(query);q.splice(i,1);}if(q.length)await frame();}
   if(q.length)throw Error('Occlusion query timeout');return {draws,visible,flat};
  }finally{enabled=false;p.onBeforeRender=before;p.onAfterRender=after;for(const {gl,query} of q)gl.deleteQuery(query)}
 },id);
}
for(const profile of ['desktop','mobile'] as const)test.describe('approved parody signs '+profile,()=>{
 if(profile==='mobile')test.use({viewport:{width:844,height:390},deviceScaleFactor:3,isMobile:true,hasTouch:true});
 test('approved parody signs: actual near/far draw, no glow and day/night views',async({page})=>{
  await page.addInitScript(()=>{(window as any).__links=0;const p=WebGL2RenderingContext.prototype,original=p.linkProgram;p.linkProgram=function(program){(window as any).__links++;return original.call(this,program)};});
  await open(page);const start=await hook(page,g=>g.getRenderStats());const boot=await page.evaluate(()=>(window as any).__links);
  await hook(page,g=>g.setQualityMode('high'));

  for(const s of poses){
   await teleport(page,s.near.x,s.near.z,s.near.heading);await settle(page);
   for(const time of ['day','night']){
    await hook(page,(g,t)=>g.setTimeOfDay(t),time);await settle(page);
    const obs=await sample(page,s.id);const stats=await hook(page,g=>g.getRenderStats());console.log('PARODY_NEAR',profile,s.id,time,JSON.stringify({obs,stats}));
    expect(obs.draws.near).toBeGreaterThan(0);expect(obs.visible.near).toBeGreaterThan(0);expect(obs.draws.far).toBe(0);expect(obs.flat).toBe(true);
    if(profile==='mobile'){expect(stats.drawCalls).toBeLessThanOrEqual(120);expect(stats.triangles).toBeLessThanOrEqual(250000);expect(stats.worldTextureBytes).toBeLessThanOrEqual(96*1024*1024);}
    await shot(page,profile+'-'+s.id+'-'+time);
   }
   await hook(page,g=>g.setTimeOfDay('day'));await teleport(page,s.far.x,s.far.z,s.far.heading);await settle(page);
   const obs=await sample(page,s.id);console.log('PARODY_FAR',profile,s.id,JSON.stringify(obs));expect(obs.draws.near).toBe(0);if(s.hasFar){expect(obs.draws.far).toBeGreaterThan(0);expect(obs.visible.far).toBeGreaterThan(0);}else expect(obs.draws.far).toBe(0);
   await shot(page,profile+'-'+s.id+'-far');
  }
  expect(start.transferBytes).toBeLessThanOrEqual((profile==='mobile'?5:6)*1024*1024);
  console.log('PARODY_BOOT',profile,start.transferBytes,boot,await page.evaluate(()=>(window as any).__links));
  // Record all program links; the base also compiles previously unseen streamed chunk variants.
  // The exact same route on the parent build is recorded in the comparison evidence.
 });
});
test('missing sign data: original game loads, no invisible parody solid',async({page,problems})=>{
 await page.route('**/derived/signs/signs.json',r=>r.fulfill({status:404,body:'acceptance injected missing signs'}));
 await open(page);
 for(const s of poses){
  await teleport(page,s.centre.x,s.centre.z,0);await settle(page);
  const p=await hook(page,g=>g.getState());
  expect(Math.hypot(p.x-s.centre.x,p.z-s.centre.z)).toBeLessThan(.25);
  expect(await hook(page,g=>g.isCarClear())).toBe(true);
  const obs=await sample(page,s.id);expect(obs.draws).toEqual({near:0,far:0});
 }
 expect(problems.length).toBeGreaterThan(0);expect(problems.every(p=>p.includes('404')&&!p.includes('pageerror:'))).toBe(true);problems.length=0;
});

test('loaded signs stop real car movement at both solid footprints',async({page})=>{
 await open(page);
 for(const p of [{id:'parody-hdm-lawn',x:-502.8,z:374.5,h:Math.PI},{id:'parody-hlrs',x:-862,z:453,h:0}]){
  await teleport(page,p.x,p.z,p.h);await settle(page);
  const initial=await hook(page,g=>g.getState());
  expect(Math.hypot(initial.x-p.x,initial.z-p.z)).toBeLessThan(.25);
  expect(await hook(page,g=>g.isCarClear())).toBe(true);
  await page.keyboard.down('KeyW');
  try{await page.waitForFunction(id=>{const s=(window as any).__VAIHINGEN_TEST__.getState();return s.colliding&&s.lastBarrierId==='prop:'+id;},p.id,{timeout:35000});}
  finally{await page.keyboard.up('KeyW');}
  const stopped=await hook(page,g=>g.getState());console.log('PARODY_SOLID',p.id,JSON.stringify(stopped));
  await shot(page,'solid-'+p.id);
 }
});

// Photo-backed SIGNS2 mounts. Each façade mark follows its loaded host's
// near state, never a placeholder far/LoD2 mesh. ZWE is a grounded pylon.
const added=[
 {id:'parody-arena',host:'arena2036',near:{x:78,z:-541,heading:-1.667},far:{x:155,z:-537,heading:-1.633}},
 {id:'parody-hdm-strip',host:'hdm',near:{x:-525,z:369,heading:-2.529},far:{x:-545,z:440,heading:3.093}},
 {id:'parody-zve',host:null,near:{x:-902,z:444,heading:-2.201},far:{x:-849,z:484,heading:-2.226}},
];
for(const profile of ['desktop','mobile'] as const)test.describe('SIGNS2 '+profile,()=>{
 if(profile==='mobile')test.use({viewport:{width:844,height:390},deviceScaleFactor:3,isMobile:true,hasTouch:true});
 test('approved parody signs: photo-backed new marks follow detailed host and stay dark',async({page})=>{
  await open(page);const start=await hook(page,g=>g.getRenderStats());expect(start.transferBytes).toBeLessThanOrEqual((profile==='mobile'?5:6)*1024*1024);
  await hook(page,g=>g.setQualityMode('high'));
  for(const s of added){
   await teleport(page,s.near.x,s.near.z,s.near.heading);await settle(page);
   if(s.host)await expect.poll(()=>hook(page,(g,id)=>g.getBuildingLevels()[id],s.host),{timeout:20000}).toBe('near');
   for(const time of ['day','night']){
    await hook(page,(g,t)=>g.setTimeOfDay(t),time);await settle(page);
    const obs=await sample(page,s.id),stats=await hook(page,g=>g.getRenderStats());
    console.log('SIGNS2_NEAR',profile,s.id,time,JSON.stringify({obs,stats}));
    expect(obs.draws.near).toBeGreaterThan(0);expect(obs.visible.near).toBeGreaterThan(0);
    expect(obs.draws.far).toBe(0);expect(obs.flat).toBe(true);
    if(profile==='mobile'){expect(stats.drawCalls).toBeLessThanOrEqual(120);expect(stats.triangles).toBeLessThanOrEqual(250000);expect(stats.worldTextureBytes).toBeLessThanOrEqual(96*1024*1024);}
    await shot(page,profile+'-'+s.id+'-'+time);
   }
   await hook(page,g=>g.setTimeOfDay('day'));await teleport(page,s.far.x,s.far.z,s.far.heading);await settle(page);
   if(s.host)await expect.poll(()=>hook(page,(g,id)=>g.getBuildingLevels()[id],s.host),{timeout:20000}).toBe('far');
   const obs=await sample(page,s.id);console.log('SIGNS2_FAR',profile,s.id,JSON.stringify(obs));expect(obs.draws).toEqual({near:0,far:0});
   await shot(page,profile+'-'+s.id+'-far');
  }
  console.log('SIGNS2_BOOT',profile,start.transferBytes);
 });
});

for(const profile of ['desktop','mobile'] as const)test.describe('FKFZ '+profile,()=>{
 if(profile==='mobile')test.use({viewport:{width:844,height:390},deviceScaleFactor:3,isMobile:true,hasTouch:true});
 test('approved parody signs: FKFZ actual kept LoD2 wall at east map',async({page})=>{
  await open(page);await hook(page,g=>g.setQualityMode('high'));
  const start=await hook(page,g=>g.getRenderStats());expect(start.transferBytes).toBeLessThanOrEqual((profile==='mobile'?5:6)*1024*1024);
  await teleport(page,479,-735,-.5606763342974944);await settle(page);
  for(const time of ['day','night']){
   await hook(page,(g,t)=>g.setTimeOfDay(t),time);await settle(page);
   const obs=await sample(page,'parody-fkfs'),stats=await hook(page,g=>g.getRenderStats());console.log('FKFZ_NEAR',profile,time,JSON.stringify({obs,stats}));
   expect(obs.draws.near).toBeGreaterThan(0);expect(obs.visible.near).toBeGreaterThan(0);expect(obs.draws.far).toBe(0);expect(obs.flat).toBe(true);
   if(profile==='mobile'){expect(stats.drawCalls).toBeLessThanOrEqual(120);expect(stats.triangles).toBeLessThanOrEqual(250000);expect(stats.worldTextureBytes).toBeLessThanOrEqual(96*1024*1024);}
   await shot(page,profile+'-fkfz-'+time);
  }
  await teleport(page,330,-696,Math.PI/2);await settle(page);
  const obs=await sample(page,'parody-fkfs');expect(obs.draws).toEqual({near:0,far:0});
 });
});
