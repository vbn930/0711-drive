#!/usr/bin/env node
/** Paired Chrome/Edge long-frame captures using the same real-keyboard route as
 * tests/e2e/budgets.spec.ts:drive60s and tests/e2e/helpers.ts:follow. No game
 * code or frame-time thresholds are modified; a separate renderer RAF observer
 * and a UserTiming marker synchronize the raw samples with the Chromium trace.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { chromium } from '@playwright/test';
import { startDisplayGuard } from './display-guard.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const ANALYZER = fileURLToPath(new URL('./trace-long-frames-analysis.mjs', import.meta.url));
const DEFAULT_URL = 'http://127.0.0.1:4175/';
const CATEGORIES = [
  'toplevel', 'devtools.timeline', 'blink.user_timing', 'disabled-by-default-devtools.timeline.frame',
  'disabled-by-default-v8.gc', 'disabled-by-default-gpu.service',
];
const VIEWPORT = { width: 1280, height: 720 };
const QUALITY = new Set(['auto', 'high', 'medium', 'low']);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const HELP = `Paired long-frame trace collector (production build only)
Usage: node scripts/trace-long-frames.mjs [options]
  --browser chrome|msedge   Installed Playwright browser channel (default: chrome)
  --runs N                  Number of traced/untraced pairs, default 2
  --url URL                 Localhost production preview URL (default: launch on 4175)
  --duration SECONDS        Default 60; shorter values are smoke only, not a benchmark
  --out DIRECTORY           New output directory (default: output/long-frames/<timestamp>)
  --quality auto|high|medium|low  Default auto, matching the existing budget test
  --headed                  Use a visible browser; default headless
  --executable PATH         Explicit Chromium-compatible binary; smoke/VM override only
  --help                    Show this help and exit

Build first: npm run build
Optional manual server: npm run preview -- --host 127.0.0.1 --port 4175 --strictPort
Two pairs alternate order (untraced/traced, traced/untraced), use a fresh browser
per run, and keep the same desktop 1280x720 DPR 1 and quality mode. No GPU flags
are supplied. Capture can consume substantial disk space. Keep the computer,
resolution, browser, power and other workload settings unchanged between runs.
This collects evidence and reports capture overhead, not a passing performance result.
`;

function parseArgs(args) {
  const options = { browser: 'chrome', runs: 2, duration: 60, quality: 'auto', headed: false };
  for (let i=0;i<args.length;i++) {
    const key=args[i];
    if(key==='--help'||key==='-h') return null;
    if(key==='--headed'){options.headed=true;continue;}
    if(!['--browser','--runs','--url','--duration','--out','--quality','--executable'].includes(key)) throw new Error(`Unknown option ${key}`);
    const value=args[++i];
    if(!value||value.startsWith('--')) throw new Error(`Missing value for ${key}`);
    options[key.slice(2)]=value;
  }
  options.runs=Number(options.runs); options.duration=Number(options.duration);
  if(!['chrome','msedge'].includes(options.browser)) throw new Error('--browser must be chrome or msedge');
  if(!Number.isSafeInteger(options.runs)||options.runs<1) throw new Error('--runs must be a positive number of pairs');
  if(!Number.isFinite(options.duration)||options.duration<=0||options.duration>60) throw new Error('--duration must be greater than 0 and at most 60 seconds');
  if(!QUALITY.has(options.quality)) throw new Error('--quality must be auto, high, medium or low');
  if(options.executable) options.executable=path.resolve(options.executable);
  if(options.url) {
    const u=new URL(options.url);
    if(!['http:','https:'].includes(u.protocol)||!['127.0.0.1','localhost','[::1]'].includes(u.hostname)||u.username||u.password) throw new Error('--url must be a localhost production preview URL (the game test hook is localhost-only)');
    options.url=u.href;
  }
  options.out=path.resolve(options.out??path.join(ROOT,'output','long-frames',new Date().toISOString().replaceAll(':','-')));
  return options;
}

async function writeJson(file,value) { await fs.writeFile(file,`${JSON.stringify(value,null,2)}\n`); }
async function probe(url) {
  try {return (await fetch(url,{signal:AbortSignal.timeout(800),redirect:'error'})).ok;}catch{return false;}
}
async function startServer(out) {
  try {await fs.access(path.join(ROOT,'dist','index.html'));}catch{throw new Error('Production dist missing: run npm run build before collecting traces.');}
  if(await probe(DEFAULT_URL)) throw new Error('Port 4175 already serves a page. Supply --url explicitly to use your production preview, or stop that server.');
  const log=await fs.open(path.join(out,'preview-server.log'),'w');
  const child=spawn(process.execPath,[path.join(ROOT,'node_modules','vite','bin','vite.js'),'preview','--host','127.0.0.1','--port','4175','--strictPort'],{cwd:ROOT,stdio:['ignore',log.fd,log.fd],windowsHide:true});
  let spawnError;child.on('error',error=>{spawnError=error;});
  await log.close();
  try {
    for(let i=0;i<120;i++) {
      if(spawnError) throw spawnError;
      if(child.exitCode!==null) throw new Error(`Production preview stopped (${child.exitCode}); see preview-server.log`);
      if(await probe(DEFAULT_URL)) return child;
      await sleep(250);
    }
    throw new Error('Production preview did not start in time');
  } catch(error){child.kill();throw error;}
}

/** Verbatim driving rules from the budget scenario: 8 m lookahead, +/-0.045
 * steering, 10 m/s target, 40 ms controller polling, real keyboard input. */
function lookahead(points,x,z,ahead) {
  let best=Infinity,at=0,along=0;
  for(let i=0;i+1<points.length;i++) {
    const [ax,az]=points[i],[bx,bz]=points[i+1];
    const len=Math.hypot(bx-ax,bz-az)||1e-6;
    const t=Math.max(0,Math.min(1,((x-ax)*(bx-ax)+(z-az)*(bz-az))/(len*len)));
    const d=Math.hypot(x-(ax+(bx-ax)*t),z-(az+(bz-az)*t));
    if(d<best){best=d;at=i;along=t*len;}
  }
  let remaining=along+ahead;
  for(let n=0;n<points.length*2;n++) {
    const i=(at+n)%(points.length-1),[ax,az]=points[i],[bx,bz]=points[i+1];
    const len=Math.hypot(bx-ax,bz-az);
    if(remaining<=len&&len>0)return[ax+(bx-ax)*remaining/len,az+(bz-az)*remaining/len];
    remaining-=len;
  }
  return points.at(-1);
}
async function drive(page,loop,durationMs,route) {
  const held=new Set();
  const set=async(code,want)=>{
    if(held.has(code)===want)return;
    if(want){held.add(code);await page.keyboard.down(code);}
    else{held.delete(code);await page.keyboard.up(code);}
  };
  let metres=0,last=null; const start=Date.now(),end=start+durationMs;
  try {
    for(;;) {
      const sample=await page.evaluate(()=>({nowMs:performance.now(),state:window.__VAIHINGEN_TEST__.getState(),paused:window.__VAIHINGEN_TEST__.getPaused()}));
      const s=sample.state;
      if(last)metres+=Math.hypot(s.x-last.x,s.z-last.z);
      last=s;
      route.push({nowMs:sample.nowMs,x:s.x,z:s.z,heading:s.heading,vLong:s.vLong,paused:sample.paused});
      if(Date.now()>=end)return{metres:Math.round(metres),elapsedWallMs:Date.now()-start};
      const target=lookahead(loop,s.x,s.z,8);
      const diff=Math.atan2(target[0]-s.x,target[1]-s.z)-s.heading;
      const error=Math.atan2(Math.sin(diff),Math.cos(diff));
      await set('KeyA',error>.045); await set('KeyD',error<-.045);
      await set('KeyW',s.vLong<10-.3); await set('KeyS',s.vLong>10+1.2);
      await page.waitForTimeout(40);
    }
  } finally {for(const code of [...held])await set(code,false).catch(()=>{});}
}

function attachNetwork(cdp) {
  const rows=[],current=new Map();
  cdp.on('Network.requestWillBeSent',e=>{
    const previous=current.get(e.requestId);
    if(previous&&e.redirectResponse){previous.status=e.redirectResponse.status;previous.finishedCdpTimestamp=e.timestamp;previous.redirected=true;}
    const row={requestId:e.requestId,url:e.request.url,method:e.request.method,type:e.type??null,startedCdpTimestamp:e.timestamp,finishedCdpTimestamp:null,encodedDataLength:null,status:null};
    rows.push(row);current.set(e.requestId,row);
  });
  cdp.on('Network.responseReceived',e=>{const row=current.get(e.requestId);if(row){row.status=e.response.status;row.type=e.type;row.responseCdpTimestamp=e.timestamp;row.fromDiskCache=e.response.fromDiskCache;row.fromServiceWorker=e.response.fromServiceWorker;}});
  cdp.on('Network.requestServedFromCache',e=>{const row=current.get(e.requestId);if(row)row.servedFromCache=true;});
  cdp.on('Network.loadingFinished',e=>{const row=current.get(e.requestId);if(row){row.finishedCdpTimestamp=e.timestamp;row.encodedDataLength=e.encodedDataLength;}});
  cdp.on('Network.loadingFailed',e=>{const row=current.get(e.requestId);if(row){row.finishedCdpTimestamp=e.timestamp;row.errorText=e.errorText;row.canceled=e.canceled??false;}});
  return rows;
}

async function startTrace(session) {
  const usage=[];
  session.on('Tracing.bufferUsage',event=>usage.push(event));
  await session.send('Tracing.start',{
    transferMode:'ReturnAsStream',streamFormat:'json',streamCompression:'gzip',
    traceConfig:{recordMode:'recordAsMuchAsPossible',includedCategories:CATEGORIES},
    bufferUsageReportingInterval:1000,
  });
  return usage;
}
async function finishTrace(session,file) {
  let timer;
  const complete=new Promise((resolve,reject)=>{
    timer=setTimeout(()=>reject(new Error('Timed out waiting for Tracing.tracingComplete')),120000);
    session.once('Tracing.tracingComplete',resolve);
  });
  let event;
  try{await session.send('Tracing.end');event=await complete;}finally{clearTimeout(timer);}
  if(!event.stream)throw new Error('CDP returned no trace stream');
  const handle=await fs.open(file,'w');
  try {
    for(;;) {
      const {data,base64Encoded,eof}=await session.send('IO.read',{handle:event.stream,size:1024*1024});
      if(data)await handle.writeFile(Buffer.from(data,base64Encoded?'base64':'utf8'));
      if(eof)break;
    }
  } finally {await handle.close();await session.send('IO.close',{handle:event.stream}).catch(()=>{});}
  return {dataLossOccurred:event.dataLossOccurred??null};
}

function cpuTimes() {
  let total = 0, idle = 0;
  for (const {times} of os.cpus()) {
    total += times.user + times.nice + times.sys + times.idle + times.irq;
    idle += times.idle;
  }
  return {total,idle};
}

function sampleHost(samples) {
  const started = performance.now();
  let previous = cpuTimes();
  samples.push({elapsedMs:0, unixTimeMs:Date.now(), cpuBusyPercent:null, freeMemoryBytes:os.freemem()});
  const timer = setInterval(() => {
    const next = cpuTimes();
    const total = next.total - previous.total;
    const idle = next.idle - previous.idle;
    samples.push({elapsedMs:performance.now() - started, unixTimeMs:Date.now(),
      cpuBusyPercent:total > 0 ? 100 * (1 - idle / total) : null, freeMemoryBytes:os.freemem()});
    previous = next;
  },1000);
  return () => clearInterval(timer);
}

async function startCapture(page,markName) {
  return page.evaluate(name=>{
    const frames=[],visibilityChanges=[];
    const mark=performance.mark(name);
    const sync={markName:name,performanceNowMs:mark.startTime,timeOriginMs:performance.timeOrigin};
    let previous=null,previousNow=null,raf=0,active=true;
    const visibility=()=>visibilityChanges.push({nowMs:performance.now(),state:document.visibilityState});
    document.addEventListener('visibilitychange',visibility);
    function tick(timestamp){
      if(!active)return;
      const nowMs=performance.now();
      if(previous!==null&&timestamp>previous)frames.push({rafTimestampMs:timestamp,nowMs,durationMs:timestamp-previous,callbackGapMs:nowMs-previousNow});
      previous=timestamp;previousNow=nowMs;raf=requestAnimationFrame(tick);
    }
    window.__VAIHINGEN_TEST__.resetFrameStats();
    raf=requestAnimationFrame(tick);
    window.__0711_TRACE_CAPTURE__={stop(){
      active=false;cancelAnimationFrame(raf);document.removeEventListener('visibilitychange',visibility);
      const end=performance.mark(`${name}-end`);
      return {frames,visibilityChanges,gameFrameStats:window.__VAIHINGEN_TEST__.getFrameStats(),endMark:{markName:`${name}-end`,performanceNowMs:end.startTime,timeOriginMs:performance.timeOrigin},durationMs:end.startTime-mark.startTime};
    }};
    return sync;
  },markName);
}
async function stopCapture(page) {return page.evaluate(()=>window.__0711_TRACE_CAPTURE__?.stop());}
function summarise(frames) {
  const sorted=frames.map(f=>f.durationMs).filter(Number.isFinite).sort((a,b)=>a-b);
  const q=p=>sorted.length?sorted[Math.min(sorted.length-1,Math.floor(sorted.length*p))]:null;
  return {count:sorted.length,medianMs:q(.5),p95Ms:q(.95),p99Ms:q(.99),maxMs:sorted.at(-1)??null};
}
async function runOne(options,root,pair,mode,url) {
  const runName=`run-${String(pair).padStart(2,'0')}-${mode}`;
  const dir=path.join(root,runName); await fs.mkdir(dir);
  const settings={requestedBrowser:options.browser,executableOverride:options.executable??null,headed:options.headed,viewport:VIEWPORT,deviceScaleFactor:1,qualityMode:options.quality,url,route:'budget drive60s keyboard loop',speedMps:10,lookaheadM:8,pollMs:40,durationTargetMs:options.duration*1000,traceCategories:mode==='traced'?CATEGORIES:[],gpuFlags:[],browserVersion:null};
  const record={schema:'0711-long-frame-run/1',mode,pair,runName,settings,smoke:options.duration<60||Boolean(options.executable),durationMs:0,frames:[],sync:null,network:[],routeSamples:[],summary:null,display:null,problems:[],error:null};
  const guard=await startDisplayGuard();
  let browser,context,page,traceSession,stopHostSampling,traceActive=false,captureActive=false;
  try {
    if(guard.problem)throw new Error(`${guard.problem}; not measured`);
    if(!guard.displayOn)throw new Error('Display is off or its state is unknown; not measured. Wake it with: node scripts/display-guard.mjs --wake -- <command>');
    browser=await chromium.launch({...(options.executable?{executablePath:options.executable}:{channel:options.browser}),headless:!options.headed});
    settings.browserVersion=browser.version();
    context=await browser.newContext({viewport:VIEWPORT,deviceScaleFactor:1});
    page=await context.newPage();
    page.on('pageerror',e=>record.problems.push(`pageerror: ${e.message}`));
    page.on('console',m=>{if(m.type()==='error')record.problems.push(`console: ${m.text()}`);});
    page.on('request',r=>{if(!r.url().startsWith('data:')&&!r.url().startsWith('blob:')&&new URL(r.url()).origin!==new URL(url).origin)record.problems.push(`external request: ${r.url()}`);});
    page.on('response',r=>{if(r.status()>=400)record.problems.push(`${r.status()} ${r.url()}`);});
    page.on('requestfailed',r=>{const reason=r.failure()?.errorText;if(reason!=='net::ERR_ABORTED')record.problems.push(`request failed: ${r.url()} ${reason}`);});
    if(options.quality!=='auto')await page.addInitScript(mode=>localStorage.setItem('0711-drive:quality',mode),options.quality);
    const networkSession=await context.newCDPSession(page);
    record.network=attachNetwork(networkSession);
    await networkSession.send('Network.enable');
    await page.goto(url,{waitUntil:'load',timeout:45000});
    await page.waitForFunction(()=>Boolean(window.__VAIHINGEN_TEST__),undefined,{timeout:45000});
    await page.evaluate(()=>window.__VAIHINGEN_TEST__.ready);
    const loop=await page.evaluate(()=>window.__VAIHINGEN_TEST__.getRoadLoop());
    if(!Array.isArray(loop)||loop.length<2)throw new Error('Expected the existing campus road loop');
    await page.waitForTimeout(500);
    if(mode==='traced') {
      traceSession=await browser.newBrowserCDPSession();
      record.traceBufferUsage=await startTrace(traceSession);traceActive=true;
    }
    settings.start=await page.evaluate(()=>({qualityMode:window.__VAIHINGEN_TEST__.getQualityMode(),qualityLevel:window.__VAIHINGEN_TEST__.getQualityLevel(),stats:window.__VAIHINGEN_TEST__.getRenderStats(),state:window.__VAIHINGEN_TEST__.getState(),visibility:document.visibilityState,userAgent:navigator.userAgent}));
    record.sync=await startCapture(page,`0711-long-frames-${runName}`);captureActive=true;
    record.hostSamples=[];
    stopHostSampling=sampleHost(record.hostSamples);
    record.drive=await drive(page,loop,options.duration*1000,record.routeSamples);
    stopHostSampling();
    Object.assign(record,await stopCapture(page));captureActive=false;
    settings.end=await page.evaluate(()=>({qualityMode:window.__VAIHINGEN_TEST__.getQualityMode(),qualityLevel:window.__VAIHINGEN_TEST__.getQualityLevel(),stats:window.__VAIHINGEN_TEST__.getRenderStats(),state:window.__VAIHINGEN_TEST__.getState(),visibility:document.visibilityState}));
  } catch(error) {record.error=String(error?.stack??error);}
  finally {
    stopHostSampling?.();
    if(captureActive&&page)try{Object.assign(record,await stopCapture(page));}catch(error){record.problems.push(`capture stop: ${error}`);}
    if(traceActive)try{record.trace=await finishTrace(traceSession,path.join(dir,'trace.json.gz'));}catch(error){record.error=record.error??String(error);record.problems.push(`trace stop: ${error}`);}
    if(context)await context.close().catch(error=>record.problems.push(`context close: ${error}`));
    if(browser)await browser.close().catch(error=>record.problems.push(`browser close: ${error}`));
    record.display=await guard.stop();
    if(!record.display.valid)record.problems.push(`INVALID measurement evidence: ${record.display.reasons.join('; ')}`);
    record.summary=summarise(record.frames);
    if(!record.summary.count&&!record.error)record.error='No RAF intervals were captured';
    if(record.visibilityChanges?.some(change=>change.state!=='visible'))record.problems.push('Document visibility changed during frame capture');
    if(record.routeSamples.some(sample=>sample.paused))record.problems.push('Game was paused during part of the driving interval');
    await writeJson(path.join(dir,'frames.json'),record);
  }
  console.log(`${runName}: ${record.summary.count} frames, distance ${record.drive?.metres??'unknown'} m, ${record.error?'ERROR':!record.display.valid?'INVALID':record.problems.length?'issues recorded':'captured'}`);
  return {runName,mode,pair,summary:record.summary,gameFrameStats:record.gameFrameStats??null,smoke:record.smoke,drive:record.drive??null,trace:record.trace??null,display:record.display,error:record.error,problems:record.problems,settings};
}
function comparisons(runs) {
  return [...new Set(runs.map(r=>r.pair))].map(pair=>{
    const traced=runs.find(r=>r.pair===pair&&r.mode==='traced'),untraced=runs.find(r=>r.pair===pair&&r.mode==='untraced');
    if(!traced||!untraced||traced.error||untraced.error||!traced.summary.count||!untraced.summary.count)return{pair,comparable:false,reason:'Missing or failed frame capture'};
    if(traced.problems.length||untraced.problems.length||!traced.trace||traced.trace.dataLossOccurred===true)return{pair,comparable:false,reason:'Capture has recorded page/trace problems'};
    if(traced.settings.browserVersion!==untraced.settings.browserVersion||traced.settings.start?.qualityMode!==untraced.settings.start?.qualityMode||traced.settings.end?.qualityMode!==untraced.settings.end?.qualityMode)return{pair,comparable:false,reason:'Browser or quality mode changed between captures'};
    const delta={},ratio={};
    for(const k of ['medianMs','p99Ms','maxMs']){delta[k]=traced.summary[k]-untraced.summary[k];ratio[k]=untraced.summary[k]>0?traced.summary[k]/untraced.summary[k]:null;}
    const sameEffectiveLevels=JSON.stringify(traced.settings.start?.qualityLevel)===JSON.stringify(untraced.settings.start?.qualityLevel)&&JSON.stringify(traced.settings.end?.qualityLevel)===JSON.stringify(untraced.settings.end?.qualityLevel);
    const smoke=traced.smoke||untraced.smoke;
    return {pair,comparable:sameEffectiveLevels&&!smoke,sameEffectiveLevels,smoke,reason:smoke?'Smoke capture only':!sameEffectiveLevels?'Adaptive quality differed; use the same fixed --quality for a more controlled comparison':null,traced:traced.summary,untraced:untraced.summary,deltaMs:delta,tracedOverUntraced:ratio,metres:{traced:traced.drive?.metres,untraced:untraced.drive?.metres},note:'Descriptive capture overhead only; route progress and adaptive quality may differ. Percentiles use the existing budget test floor-index convention, whereas the analyzer reports nearest rank and the average of middle values for median. No benchmark pass/fail.'};
  });
}
async function main() {
  const options=parseArgs(process.argv.slice(2));if(!options){console.log(HELP);return;}
  await fs.mkdir(path.dirname(options.out),{recursive:true});
  await fs.mkdir(options.out); // never overwrite a previous capture
  const all=[];let server,analysis=null;
  try {
    if(!options.url)server=await startServer(options.out);
    const url=options.url??DEFAULT_URL;
    if(!await probe(url))throw new Error(`Production preview unreachable: ${url}`);
    for(let pair=1;pair<=options.runs;pair++) {
      for(const mode of (pair%2===1?['untraced','traced']:['traced','untraced']))all.push(await runOne(options,options.out,pair,mode,url));
    }
    try {
      await fs.access(ANALYZER);
      const result=spawnSync(process.execPath,[ANALYZER,options.out,'--out',options.out],{cwd:ROOT,stdio:'inherit'});
      analysis={status:result.status===0?'complete':'failed',exitCode:result.status,error:result.error?String(result.error):null};
    } catch(error){analysis={status:'not_found',error:String(error)};console.warn('Analyzer unavailable; retain raw captures and run analysis separately.');}
    if(all.some(r=>r.error||r.problems.length||(r.mode==='traced'&&(!r.trace||r.trace.dataLossOccurred===true)))||analysis?.status==='failed')process.exitCode=1;
  } finally {
    if(server)server.kill();
    await writeJson(path.join(options.out,'runs.json'),{schema:'0711-long-frame-pairs/1',createdAt:new Date().toISOString(),options,runs:all,comparisons:comparisons(all),analysis,note:'Evidence collection only. Short duration or executable override is smoke-only; report environment and trace overhead, do not claim FPS or passing performance.'});
  }
}
main().catch(error=>{console.error(error.message??error);process.exitCode=1;});
