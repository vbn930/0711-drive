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
    WebGL2RenderingContext.prototype.linkProgram=function(program){(window as any).__weatherLinks++;return real.call(this,program);};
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
    await page.locator('.touch-btn[data-control="pause"]').tap();
    await expect(page.locator('#pause-overlay')).toBeVisible();
    await page.locator('select[data-environment="time"]').selectOption('night');
    await settle(page);
    expect((await hook(page,g=>g.getEnvironment())).solar.phase).toBe('night');
    expect(await links()).toBe(initial);
    fs.writeFileSync(path.join(OUT_DIR,'weather-mobile.json'),JSON.stringify({initialBytes,clear:{drawCalls:clear.drawCalls,triangles:clear.triangles,textureBytes:clear.worldTextureBytes},initialLinks:initial,finalLinks:await links(),report},null,2));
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
  const frames:string[]=[];
  const cdp=await page.context().newCDPSession(page);
  try{
    // Same lossless rendered framebuffer but avoids Playwright's repeated
    // font/layout screenshot setup for this temporal diagnostic.
    for(let i=0;i<5;i++){
      const {data}=await cdp.send('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:false});
      frames.push('data:image/png;base64,'+data);
      await page.waitForTimeout(140);
    }
  }finally{await cdp.detach();}
  return page.evaluate(async images=>{
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true})!;
    const regions=[[335,72,610,75],[1035,170,215,380],[20,220,275,330]];
    let last:ImageData[]|null=null,maxChanged=0;
    for(const src of images){
      const image=new Image();image.src=src;await image.decode();
      if(image.width!==1280||image.height!==720)throw Error('Unexpected ETI verification viewport');
      canvas.width=image.width;canvas.height=image.height;ctx.drawImage(image,0,0);
      const current=regions.map(([x,y,w,h])=>ctx.getImageData(x,y,w,h));
      if(last){
        let changed=0;
        for(let r=0;r<current.length;r++)for(let k=0;k<current[r].data.length;k+=4){
          if(Math.max(Math.abs(current[r].data[k]-last[r].data[k]),Math.abs(current[r].data[k+1]-last[r].data[k+1]),Math.abs(current[r].data[k+2]-last[r].data[k+2]))>40)changed++;
        }
        maxChanged=Math.max(maxChanged,changed);
      }
      last=current;
    }
    return maxChanged;
  },frames);
}
test('weather/time: new ETI near passage enables exact sheltered roof during rain and snow',async({page})=>{
  test.setTimeout(180_000); // ten lossless captures under SwiftShader; not a frame-time budget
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
  const pixelChanges:Record<string,number>={};
  for(const kind of ['rain','snow'] as const){
    const s=await setWeather(page,kind);
    const e=await hook(page,g=>g.getEnvironment());
    expect(e.weatherCoverMask & 16).toBe(16);
    expect(s.drawCalls).toBeGreaterThan(0);
    await renderedShot(page,'weather-eti-passage-'+kind);
    pixelChanges[kind]=await checkPassagePixels(page);
  }
  expect(await links()).toBe(initial);
  fs.writeFileSync(path.join(OUT_DIR,'weather-eti-passage.json'),JSON.stringify({camera,localX,localZ,initialLinks:initial,finalLinks:await links(),mask:(await hook(page,g=>g.getEnvironment())).weatherCoverMask,pixelChanges},null,2));
  // A streak creates a bright moving cluster; tolerate four isolated pixels
  // of numerical raster noise, but no visible particle trails in static
  // interior surfaces. Outside/open exit deliberately excluded.
  expect(pixelChanges.rain,'bright moving pixels inside passage during rain').toBeLessThanOrEqual(4);
  expect(pixelChanges.snow,'bright moving pixels inside passage during snow').toBeLessThanOrEqual(4);
});
