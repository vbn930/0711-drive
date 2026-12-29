/** A local dev-server client using the game's existing test hook. */
import { createServer } from 'vite';
import { chromium } from '@playwright/test';

export async function inspectWorld(root, {x,z,heading,profile='desktop',expectId,expectLevel,port}) {
  if(![x,z,heading].every(Number.isFinite))throw Error('status requires finite --x, --z, --heading');
  if(!['desktop','mobile'].includes(profile))throw Error('invalid profile');
  if(expectLevel!==undefined&&!['near','far','fallback'].includes(expectLevel))throw Error('invalid --expect-level');
  if((expectId===undefined)!==(expectLevel===undefined))throw Error('--expect-id and --expect-level must be supplied together');
  if(port!==undefined&&(!Number.isInteger(port)||port<1||port>65535))throw Error('invalid loopback port');
  let server,browser;
  try {
    if(port===undefined) {
      server=await createServer({root,logLevel:'silent',server:{host:'127.0.0.1',port:0,strictPort:true}});
      await server.listen();
      const address=server.httpServer.address();
      if(typeof address!=='object'||!address)throw Error('dev server is not listening');
      port=address.port;
    }
    const executablePath=process.env.WORLD_TOOL_CHROMIUM_PATH;
    browser=await chromium.launch(executablePath?{executablePath,args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox']}:{});
    const page=await browser.newPage(profile==='mobile'?{viewport:{width:844,height:390},isMobile:true,hasTouch:true,deviceScaleFactor:3}:{viewport:{width:1280,height:720}});
    const errors=[];
    page.on('pageerror',err=>errors.push(String(err)));
    page.on('response',res=>{if(res.status()>=400)errors.push(`${res.status()} ${res.url()}`);});
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction(()=>Boolean(window.__VAIHINGEN_TEST__),null,{timeout:60_000});
    await page.evaluate(async ({x,z,heading})=>{
      const g=window.__VAIHINGEN_TEST__;
      await g.ready;
      g.setQualityMode('medium');
      g.teleport(x,z,heading);
    },{x,z,heading});
    // Wait for five stable actual RAF samples, not a transient pending=0.
    const result=await page.waitForFunction(({quiet,profile,expectId,expectLevel})=>{
      const g=window.__VAIHINGEN_TEST__,stats=g.getRenderStats(),levels=g.getBuildingLevels();
      const signature=JSON.stringify([stats.chunkIds,levels]);
      const match=expectId===undefined||levels[expectId]===(expectLevel==='fallback'?null:expectLevel);
      if(!match||stats.pending!==0||stats.chunksFailed!==0||stats.profile!==profile||!stats.drawCalls||!stats.triangles||quiet.signature!==signature)quiet.frames=0;
      quiet.signature=signature;
      if(!match||stats.pending!==0||stats.chunksFailed!==0||stats.profile!==profile||!stats.drawCalls||!stats.triangles)return false;
      if(++quiet.frames<5)return false;
      return {pose:g.getState(),camera:g.getCamera(),buildings:levels,stations:g.getStationLevels?.()??{},stats,complete:true};
    },{quiet:{signature:'',frames:0},profile,expectId,expectLevel},{timeout:60_000,polling:'raf'});
    return {...await result.jsonValue(),errors,ok:errors.length===0};
  } finally {await browser?.close();await server?.close();}
}
