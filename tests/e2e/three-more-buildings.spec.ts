import {expect, type Page} from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
const routeJson=JSON.parse(fs.readFileSync(path.resolve('assets/world/campus/route.json'),'utf8')) as {passThrough:{buildingId:string;centerline:[number,number][] }[]};
import {follow,hook,open,settle,shot,teleport,test} from './helpers.ts';
const endpoints=routeJson.passThrough.find(s=>s.buildingId==='DEBW_5221000QulG')!.centerline as [number,number][];
const hdmLevel=(page:Page)=>hook(page,g=>g.getBuildingLevels().hdm);
for(const mode of ['near','far','fallback'] as const)test(`HdM full existing under-wing drive in ${mode} with actual car clearance`,async({page,problems})=>{
 if(mode==='far')await page.route('**/derived/buildings/models/hdm.glb.gz',r=>r.fulfill({status:404,body:'acceptance injected missing near model'}));
 if(mode==='fallback')await page.route('**/derived/buildings/models/hdm*.glb.gz',r=>r.fulfill({status:404,body:'acceptance injected missing model'}));
 await open(page);await hook(page,g=>g.setQualityMode('medium'));
 for(const [from,to,dir] of [[endpoints[0],endpoints[1],'south'],[endpoints[1],endpoints[0],'north']] as const){
  await teleport(page,from[0],from[1],Math.atan2(to[0]-from[0],to[1]-from[1]));await settle(page);
  await expect.poll(()=>hdmLevel(page),{timeout:30_000}).toBe(mode==='fallback'?null:mode);
  expect(await hook(page,g=>g.isCarClear())).toBe(true);
  const contacts:string[]=[];let photographed=false;
  const dx=to[0]-from[0],dz=to[1]-from[1],length=Math.hypot(dx,dz);
  const progress=(s:any)=>((s.x-from[0])*dx+(s.z-from[1])*dz)/length;
  await follow(page,[from,to],{speed:3,timeoutMs:70_000,done:s=>progress(s)>=length-1.25,onState:async s=>{
   if(s.colliding)contacts.push(String(s.lastBarrierId));
   if(!photographed&&progress(s)>length/2){photographed=true;await shot(page,'hdm-under-'+mode+'-'+dir);}
  }},'waypoints');
  expect(photographed).toBe(true);expect(contacts).toEqual([]);expect(await hook(page,g=>g.isCarClear())).toBe(true);
 }
 if(mode!=='near'){expect(problems.length).toBeGreaterThan(0);expect(problems.every(p=>p.includes('404')&&!p.includes('pageerror:'))).toBe(true);problems.length=0;}
});
