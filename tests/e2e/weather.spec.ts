import fs from 'node:fs';
import path from 'node:path';
import {expect, type Page} from '@playwright/test';
import {test,open,hook,settle,stats,teleport,OUT_DIR,ORIGIN} from './helpers.ts';

const conditions=['clear','cloudy','fog','rain','snow'] as const;
const times=['day','dusk','night'] as const;
const MiB=1024*1024;
async function countLinks(page:Page){
  await page.addInitScript(()=>{
    const real=WebGL2RenderingContext.prototype.linkProgram;
    (window as any).__weatherLinks=0;
    (window as any).__madeGroundShaders=[];
    WebGL2RenderingContext.prototype.linkProgram=function(program){(window as any).__weatherLinks++;return real.call(this,program);};
    const source=WebGL2RenderingContext.prototype.shaderSource;
    WebGL2RenderingContext.prototype.shaderSource=function(shader,code){
      if(code.includes('float weatherPavement'))(window as any).__madeGroundShaders.push(code.includes('groundLampCuts[sector]')&&code.includes('vGroundLampPosition'));
      return source.call(this,shader,code);
    };
  });
  return ()=>page.evaluate(()=>Number((window as any).__weatherLinks));
}
async function renderedShot(page:Page,name:string){
  const session=await page.context().newCDPSession(page);
  try{const {data}=await session.send('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:false});fs.writeFileSync(path.join(OUT_DIR,name+'.png'),Buffer.from(data,'base64'));}
  finally{await session.detach();}
}
async function setWeather(page:Page,kind:typeof conditions[number]){
  await hook(page,async(g,k)=>{g.setWeatherMode(k);await g.advanceWeatherForTest();},kind);
  const settled=await page.evaluate(k=>{
    const a=(window as any).__VAIHINGEN_TEST__.getEnvironment().appearance;
    if(k==='rain')return a.wet>.96&&a.snow<.002;
    if(k==='snow')return a.snow>.96&&a.wet<.002;
    if(a.wet>=.002||a.snow>=.002)return false;
    return k==='clear'?a.overcast<.002&&a.haze<.002:k==='cloudy'?a.overcast>.75&&a.haze<.15:a.haze>.8&&a.overcast<.2;
  },kind);
  expect(settled,kind+' reaches the actual interpolated appearance thresholds').toBe(true);
  const s=await stats(page);
  expect(s.pending).toBe(0);expect(s.chunksFailed).toBe(0);
  return s;
}
test('weather/time: real campus 15 states, no late shader links or external requests',async({page})=>{
  test.setTimeout(240_000);
  await page.route('**/*',r=>new URL(r.request().url()).origin===ORIGIN?r.continue():r.abort());
  const links=await countLinks(page);
  await open(page);
  const initialBytes=(await stats(page)).transferBytes;
  const bootLinks=await links();
  const bootMadeGround=await page.evaluate(()=>(window as any).__madeGroundShaders as boolean[]);
  expect(bootMadeGround.length, 'actual made-ground shader compiled at boot').toBeGreaterThan(0);
  expect(bootMadeGround.every(Boolean), 'all made-ground shaders contain both made-ground and lamp code').toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.locator('#pause-overlay')).toBeVisible();
  await page.locator('select[data-environment="time"]').selectOption('dusk');
  await page.locator('select[data-environment="weather"]').selectOption('fog');
  expect((await hook(page,g=>g.getEnvironment())).solar.phase).toBe('dusk');
  expect((await hook(page,g=>g.getEnvironment())).weather).toBe('fog');
  await page.keyboard.press('Escape');
  await hook(page,g=>g.setSolarMode('day'));
  await settle(page);await setWeather(page,'clear');
  await hook(page,g=>g.setQualityMode('high'));
  await teleport(page,-274.4,-168.4,2.62);await settle(page);
  const initial=await links(),report=[];
  expect(initial).toBe(bootLinks);
  for(const time of times){
    await hook(page,(g,t)=>g.setSolarMode(t),time);
    for(const kind of conditions){
      const s=await setWeather(page,kind);
      const e=await hook(page,g=>g.getEnvironment());
      expect(e.solar.phase).toBe(time);expect(e.weather).toBe(kind);
      expect(e.streetFurnitureGlow).toBe(time==='day'?0:time==='dusk'?0.5:1);
      expect(s.drawCalls).toBeGreaterThan(0);expect(s.triangles).toBeGreaterThan(0);
      report.push({time,kind,appearance:e.appearance,drawCalls:s.drawCalls,triangles:s.triangles,textureBytes:s.worldTextureBytes});
      await renderedShot(page,'weather-'+time+'-'+kind);
    }
  }
  expect(await links()).toBe(initial);
  expect(await page.evaluate(()=>(window as any).__madeGroundShaders.every(Boolean))).toBe(true);
  await hook(page,g=>g.setWeatherMode('live'));
  await page.waitForFunction(()=>(window as any).__VAIHINGEN_TEST__.getEnvironment().reading.status==='off');
  expect(await links()).toBe(initial);
  fs.writeFileSync(path.join(OUT_DIR,'weather-desktop.json'),JSON.stringify({initialBytes,initialLinks:initial,finalLinks:await links(),report},null,2));
  expect(initialBytes,'desktop transfer to playable').toBeLessThanOrEqual(6*MiB);
});
test.describe('phone',()=>{
  test.use({viewport:{width:844,height:390},deviceScaleFactor:3,isMobile:true,hasTouch:true});
  test('weather/time phone: manual settings, one draw and ≤2000 triangles',async({page})=>{
    const links=await countLinks(page);
    await open(page);const initialBytes=(await stats(page)).transferBytes;
    await hook(page,g=>g.setQualityMode('high'));
    await teleport(page,-274.4,-168.4,2.62);await settle(page);
    const clear=await setWeather(page,'clear'),initial=await links(),report=[];
    expect(clear.profile).toBe('mobile');
    for(const kind of ['rain','snow'] as const){
      const s=await setWeather(page,kind);
      expect(s.drawCalls-clear.drawCalls).toBeLessThanOrEqual(1);
      expect(s.triangles-clear.triangles).toBeLessThanOrEqual(2000);
      expect(s.triangles).toBeGreaterThan(clear.triangles);
      report.push({kind,drawCalls:s.drawCalls,triangles:s.triangles,textureBytes:s.worldTextureBytes});
      await renderedShot(page,'weather-phone-'+kind);
    }
    // Actual system media preference, same scene and material programs.
    // The media change reaches the next drawn particle frame asynchronously;
    // wait for that rendered particle count instead of reading an earlier frame.
    const snowAdded=report[1].triangles-clear.triangles;
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.waitForFunction(({clear,max})=>{
      const t=(window as any).__VAIHINGEN_TEST__.getRenderStats().triangles;
      return t>clear&&t<=clear+max;
    },{clear:clear.triangles,max:snowAdded*.3},{polling:'raf'});
    const reduced=await setWeather(page,'snow');
    expect(reduced.triangles-clear.triangles).toBeGreaterThan(0);
    expect(reduced.triangles-clear.triangles).toBeLessThanOrEqual(snowAdded*.3);
    expect(reduced.drawCalls-clear.drawCalls).toBeLessThanOrEqual(1);
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.waitForFunction(expected=>(window as any).__VAIHINGEN_TEST__.getRenderStats().triangles===expected,report[1].triangles,{polling:'raf'});
    expect((await setWeather(page,'snow')).triangles).toBe(report[1].triangles);
    await page.locator('.touch-btn[data-control="pause"]').tap();
    await expect(page.locator('#pause-overlay')).toBeVisible();
    await page.locator('select[data-environment="time"]').selectOption('night');
    await settle(page);
    expect((await hook(page,g=>g.getEnvironment())).solar.phase).toBe('night');
    expect(await links()).toBe(initial);
    fs.writeFileSync(path.join(OUT_DIR,'weather-mobile.json'),JSON.stringify({initialBytes,clear:{drawCalls:clear.drawCalls,triangles:clear.triangles,textureBytes:clear.worldTextureBytes},initialLinks:initial,finalLinks:await links(),report,reduced:{triangles:reduced.triangles,drawCalls:reduced.drawCalls}},null,2));
    expect(initialBytes,'phone transfer to playable').toBeLessThanOrEqual(5*MiB);
    for(const s of [{kind:'clear',drawCalls:clear.drawCalls,triangles:clear.triangles,textureBytes:clear.worldTextureBytes},...report]){
      expect.soft(s.drawCalls,s.kind+' phone draw calls').toBeLessThanOrEqual(120);
      expect.soft(s.triangles,s.kind+' phone triangles').toBeLessThanOrEqual(250_000);
      expect.soft(s.textureBytes,s.kind+' phone texture bytes').toBeLessThanOrEqual(96*MiB);
    }
  });
});

test('weather/time: offline startup uses default weather, no forecast request',async({page})=>{
  // The local game assets remain reachable; only the browser's internet
  // availability is simulated as offline. The shared request guard also
  // rejects even an attempted external request in this test session.
  await page.addInitScript(()=>Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>false}));
  await page.route('**/*',r=>new URL(r.request().url()).origin===ORIGIN?r.continue():r.abort());
  await open(page);
  expect(await page.evaluate(()=>navigator.onLine)).toBe(false);
  const boot=await stats(page);
  expect(boot.transferBytes).toBeLessThanOrEqual(6*MiB);
  const initial=await hook(page,g=>g.getEnvironment());
  expect(initial.solar.phase).toBe('day');
  expect(initial.weather).toBe('clear');
  await hook(page,g=>g.setWeatherMode('live'));
  await page.waitForFunction(()=>(window as any).__VAIHINGEN_TEST__.getEnvironment().reading.status==='off');
  const fallback=await hook(page,g=>g.getEnvironment());
  expect(fallback.reading.kind).toBe('clear');
  expect(fallback.appearance.wet).toBe(0);
  expect(fallback.appearance.snow).toBe(0);
  expect(fallback.streetFurnitureGlow).toBe(0);
  await settle(page);
  expect((await stats(page)).drawCalls).toBeGreaterThan(0);
});


async function checkPassagePixels(page:Page){
  // Five distinct, actual rendered frames at the original 140ms interval.
  // Read the same three regions losslessly from the default GL framebuffer;
  // the regions exclude the HUD and identical Y reversal across all samples
  // preserves the original per-pixel comparisons.
  return page.evaluate(async()=>{
    const game=(window as any).__VAIHINGEN_TEST__;
    const regions=[[335,72,610,75],[1035,170,215,380],[20,220,275,330]];
    let last:Uint8Array[]|null=null,maxChanged=0;
    for(let i=0;i<5;i++){
      const current:Uint8Array[]=await game.captureWeatherRegionsForTest(regions);
      if(current.length!==regions.length||current.some((p,r)=>p.length!==regions[r][2]*regions[r][3]*4))throw Error('Incomplete lossless weather framebuffer capture');
      if(last){
        let changed=0;
        for(let r=0;r<current.length;r++)for(let k=0;k<current[r].length;k+=4){
          if(Math.max(Math.abs(current[r][k]-last[r][k]),Math.abs(current[r][k+1]-last[r][k+1]),Math.abs(current[r][k+2]-last[r][k+2]))>40)changed++;
        }
        maxChanged=Math.max(maxChanged,changed);
      }
      last=current;
      await new Promise(resolve=>setTimeout(resolve,140));
    }
    return maxChanged;
  });
}
for(const kind of ['rain','snow'] as const)test(`weather/time: new ETI near passage enables exact sheltered roof during ${kind}`,async({page})=>{
  test.setTimeout(180_000); // five lossless framebuffer samples; unchanged timeout per independent precipitation case
  const links=await countLinks(page);
  await open(page);
  await hook(page,g=>g.setQualityMode('high'));
  const initial=await links();
  // Actual ETI route centre, checked against delivered collision groups and
  // roof lining. Chase camera is also inside the covered polygon.
  await teleport(page,-263.694986778,-266.968836197,-.067509335);
  await settle(page);
  await page.waitForFunction(()=>(window as any).__VAIHINGEN_TEST__.getBuildingLevels().eti==='near');
  const current=await hook(page,g=>g.getState());
  expect(Math.hypot(current.x+263.694986778,current.z+266.968836197)).toBeLessThan(2);
  const camera=await hook(page,g=>g.getCamera());
  const dx=camera.x+322,dz=camera.z+310;
  const localX=dx*.997722110+dz*.067458068,localZ=-dx*.067458068+dz*.997722110;
  expect(localX).toBeGreaterThan(57.426448);
  expect(localX).toBeLessThan(64.723235);
  expect(localZ).toBeGreaterThan(28.796891174);
  expect(localZ).toBeLessThan(44.514494075);
  expect(camera.y).toBeLessThan(9.48);
  // The snow case preserves the original rain→snow transition, but each
  // temporal check has an independent bounded test and fresh actual scene.
  if(kind==='snow')await setWeather(page,'rain');
  const s=await setWeather(page,kind);
  const e=await hook(page,g=>g.getEnvironment());
  expect(e.weatherCoverMask & 16).toBe(16);
  expect(s.drawCalls).toBeGreaterThan(0);
  await renderedShot(page,'weather-eti-passage-'+kind);
  const pixelChanges=await checkPassagePixels(page);
  expect(await links()).toBe(initial);
  fs.writeFileSync(path.join(OUT_DIR,'weather-eti-passage-'+kind+'.json'),JSON.stringify({kind,camera,localX,localZ,initialLinks:initial,finalLinks:await links(),mask:e.weatherCoverMask,pixelChanges},null,2));
  // Same five frames, exact same regions, threshold and allowance.
  expect(pixelChanges,'bright moving pixels inside passage during '+kind).toBeLessThanOrEqual(4);
});
