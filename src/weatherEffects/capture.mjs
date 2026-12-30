// Dev-only capture of the synthetic demo. Start Vite first; no public site or runtime integration.
import {chromium} from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
const base=process.argv[2]??'http://127.0.0.1:5173',out=process.argv[3]??'output/weather-effects';
await fs.mkdir(out,{recursive:true});
const browser=await chromium.launch({
 ...(process.env.WEATHER_CHROMIUM?{executablePath:process.env.WEATHER_CHROMIUM}:{}),
 ...(process.env.WEATHER_SOFTWARE==='1'?{args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']}:{}),
});
const page=await browser.newPage({viewport:{width:1100,height:650},deviceScaleFactor:1});
let errors=[];const results=[];
page.on('pageerror',e=>errors.push(String(e)));page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
try{
 for(const time of ['day','night'])for(const kind of ['clear','rain','snow','fog']){
  errors=[];await page.goto(base+'/src/weatherEffects/demo.html?kind='+kind+'&time='+time+'&still=1');
  await page.waitForFunction(()=>window.__weatherDemo?.ready);
  const metrics=await page.evaluate(()=>window.__weatherDemo.metrics());
  if(kind!=='clear')await page.screenshot({path:path.join(out,time+'-'+kind+'.png')});
  results.push({time,kind,...metrics,errors:[...errors]});
 }
 // Same context, same renderer; clear -> rain -> snow crossfade after prewarm.
 errors=[];await page.goto(base+'/src/weatherEffects/demo.html?kind=clear&time=day&still=1');
 await page.waitForFunction(()=>window.__weatherDemo?.ready);
 const initial=await page.evaluate(()=>window.__weatherDemo.metrics());
 await page.selectOption('#kind','rain');
 await page.evaluate(()=>{for(let i=0;i<480;i++)window.__weatherDemo.render(1/60)});
 const rain=await page.evaluate(()=>window.__weatherDemo.metrics());
 await page.selectOption('#kind','snow');
 await page.evaluate(()=>{for(let i=0;i<20;i++)window.__weatherDemo.render(1/60)});
 const crossfade=await page.evaluate(()=>window.__weatherDemo.metrics());
 const transition={initial,rain,crossfade,errors:[...errors]};
 results.push({transition});
 await fs.writeFile(path.join(out,'metrics.json'),JSON.stringify(results,null,2));
 console.log(JSON.stringify(results,null,2));
 if(results.some(r=>r.errors?.length||r.transition?.errors?.length)||crossfade.calls-initial.calls>2||crossfade.triangles-initial.triangles>4000||crossfade.programs!==initial.programs)process.exitCode=1;
}finally{await browser.close();}
