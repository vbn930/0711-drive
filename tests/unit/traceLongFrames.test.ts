// @ts-expect-error The project provides only a small subset of Node ambient types.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
// @ts-expect-error The project provides only a small subset of Node ambient types.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error The project provides only a small subset of Node ambient types.
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
// @ts-expect-error The dependency-free Node .mjs analyzer is tested directly.
import { analyzeRun, analyzeRuns, analyzeTraceFile, classifyEvent } from '../../scripts/trace-long-frames-analysis.mjs';

// @ts-expect-error The Node stream reader is tested directly.
import { readTraceEvents } from '../../scripts/trace-long-frames-reader.mjs';

const marker = { name:'sync-mark', ph:'R', ts:1_000_000, pid:1, tid:10, cat:'blink.user_timing' };
const mainName = { name:'thread_name', ph:'M', pid:1, tid:10, args:{name:'CrRendererMain'} };
const frame = (end: number, durationMs: number): {rafTimestampMs:number; nowMs:number; durationMs:number; callbackGapMs?:number} => ({rafTimestampMs:end, nowMs:end, durationMs});
const doc = (frames: ReturnType<typeof frame>[], more: Record<string, unknown> = {}) => ({
  schema:'0711-long-frame-run/1',mode:'traced',durationMs:500,frames,
  sync:{markName:'sync-mark',performanceNowMs:0,timeOriginMs:0},
  ...more,
});
const ev = (name:string, atMs:number, durationMs:number, more: Record<string, unknown>={}) =>
  ({name,ph:'X',ts:1_000_000+atMs*1000,dur:durationMs*1000,pid:1,tid:10,...more});
const trace = (...events: unknown[]) => ({traceEvents:[marker,mainName,...events]});

describe('long-frame trace attribution', () => {
  it('clips nested overlapping events and attributes disjoint renderer-main wall time', () => {
    const result = analyzeRun(doc([frame(100,100)]),trace(
      ev('FireAnimationFrame',-20,120),
      ev('FunctionCall',0,100),
      ev('GCEvent',10,20),
      ev('FunctionCall',25,20,{args:{data:{functionName:'parse',url:'http://game/GLTFLoader.js'}}}),
      ev('glTexImage2D',45,10),
      ev('glCompileShader',55,5),
      ev('WaitForGPU',60,20),
      ev('glTexImage2D',0,100,{pid:2,tid:20}),
    ));
    const row=result.longFrames[0];
    expect(result.alignment.status).toBe('marker');
    expect(row.breakdownMs).toEqual({script:30,gc:20,model_parse:15,texture_upload:10,shader_compile:5,gpu_wait:20,unknown:0});
    expect(Object.values(row.breakdownMs).reduce((a,b)=>Number(a)+Number(b),0)).toBe(100);
    expect(row.otherThreadEvidence[0]).toMatchObject({thread:'2:20',observedMs:100,confidence:'concurrent_observation_only'});
    expect(row.dominantCategory).toBe('script');
  });

  it('includes gaps as unknown, pairs B/E on the same thread, and ignores unmatched/async spans', () => {
    const result=analyzeRun(doc([frame(70,70)]),trace(
      {...ev('FunctionCall',-10,0),ph:'B'},
      {...ev('MinorGC',2,0),ph:'B'},
      {...ev('',7,0),ph:'E'},
      {...ev('',10,0),ph:'E'},
      {...ev('FunctionCall',20,0),ph:'B'},
      {...ev('async',0,70),ph:'b'},
      ev('RasterTask',10,60),
    ));
    expect(result.longFrames[0].breakdownMs).toEqual({script:5,gc:5,model_parse:0,texture_upload:0,shader_compile:0,gpu_wait:0,unknown:60});
    expect(result.traceDiagnostics).toMatchObject({unmatchedBegins:1,ignoredAsync:1});
  });

  it('rejects unsupported inference from generic JS parsing, GPU tasks and UserTiming measures', () => {
    expect(classifyEvent({name:'ParseProgram'})).toBe('unknown');
    expect(classifyEvent({name:'FunctionCall',args:{data:{functionName:'parse'}}})).toBe('script');
    expect(classifyEvent({name:'SwapBuffers'})).toBe('unknown');
    expect(classifyEvent({name:'RasterTask',cat:'gpu'})).toBe('unknown');
    expect(classifyEvent({name:'0711-model-load',cat:'blink.user_timing'})).toBe('unknown');
    expect(classifyEvent({name:'GLTFLoader.parseAsync',cat:'blink.user_timing'})).toBe('unknown');
    expect(classifyEvent({name:'GLTFLoader.parseAsync'})).toBe('model_parse');
    expect(classifyEvent({name:'V8.GC_MC'})).toBe('gc');
  });

  it('does not fabricate attribution without a usable sync marker', () => {
    for (const bad of [
      {traceEvents:[ev('FunctionCall',0,70)]},
      {traceEvents:[marker,{...marker,pid:2,tid:20}]},
      {traceEvents:[marker,{...mainName,args:{name:'BrowserMain'}}]},
    ]) {
      const result=analyzeRun(doc([frame(70,70)]),bad);
      expect(result.alignment.status).toBe('unavailable');
      expect(result.longFrames[0]).toMatchObject({dominantCategory:'unknown',confidence:'unavailable',breakdownMs:{unknown:70,script:0}});
      expect(result.longFrames[0].networkCompletions).toEqual([]);
    }
  });

  it('correlates only recently completed and overlapping network records as hints', () => {
    const result=analyzeRun(doc([frame(100,100)],{network:[
      {requestId:'old',url:'http://game/old',finishedCdpTimestamp:0.849},
      {requestId:'recent',url:'http://game/model.glb.gz?secret=redact#fragment',finishedCdpTimestamp:0.9,status:200,encodedDataLength:800},
      {requestId:'inside',url:'http://game/texture.jpg',finishedCdpTimestamp:1.04},
      {requestId:'after',url:'http://game/after',finishedCdpTimestamp:1.101},
      {requestId:'pending',url:'http://game/pending'},
    ]}),trace(ev('FunctionCall',0,20)));
    expect(result.longFrames[0].networkCompletions).toEqual([
      expect.objectContaining({requestId:'recent',url:'http://game/model.glb.gz',relativeToFrameStartMs:-100,timing:'recently_completed',confidence:'temporal_association_only',status:200,encodedDataLength:800}),
      expect.objectContaining({requestId:'inside',relativeToFrameStartMs:40,timing:'completed_during_frame',confidence:'temporal_association_only'}),
    ]);
  });

  it('reports repeated vs one-run-only evidence and pooled traced/untraced timings', () => {
    const result=analyzeRuns([
      {id:'a',frames:doc([frame(10,10),frame(80,70),frame(130,50)]),trace:trace(ev('FunctionCall',10,70),ev('MinorGC',30,5))},
      {id:'b',frames:doc([frame(20,20),frame(100,80)]),trace:trace(ev('EvaluateScript',20,80))},
      {id:'c',frames:doc([frame(16,16),frame(66,50),frame(126,60)],{mode:'untraced'}),trace:null},
    ]);
    expect(result.comparison.traced).toEqual({frames:5,longFrames:2,medianMs:50,p99Ms:80,maxMs:80,runs:2});
    expect(result.comparison.untraced).toEqual({frames:3,longFrames:1,medianMs:50,p99Ms:60,maxMs:60,runs:1});
    expect(result.occurrences).toEqual([
      expect.objectContaining({category:'script',classification:'repeated_across_runs',runCount:2,eligibleTracedRuns:2}),
      expect.objectContaining({category:'gc',classification:'one_run_only',runCount:1,eligibleTracedRuns:2}),
    ]);
    expect(result.runs[2].longFrames[0].breakdownMs.unknown).toBe(60);
  });

  it('flags data loss and clock drift, without falsely reporting run-to-run recurrence', () => {
    const result=analyzeRuns([
      {id:'a',frames:doc([frame(70,70)],{trace:{dataLossOccurred:true}}),trace:trace(ev('FunctionCall',0,70))},
      {id:'b',frames:doc([frame(80,80)],{endMark:{markName:'end',performanceNowMs:80}}),trace:trace(ev('EvaluateScript',0,80),{...marker,name:'end',ts:1_090_000})},
    ]);
    expect(result.runs[0]).toMatchObject({captureStatus:'incomplete',alignment:{confidence:'low'}});
    expect(result.runs[1].alignment).toMatchObject({confidence:'low',endOffsetDriftMs:10});
    expect(result.occurrences).toEqual([]);
    expect(analyzeRuns([{id:'only',frames:doc([frame(70,70)]),trace:trace(ev('FunctionCall',0,70))}]).occurrences).toEqual([
      expect.objectContaining({category:'script',classification:'single_run_insufficient_for_repeat_comparison',runCount:1,eligibleTracedRuns:1}),
    ]);
  });

  it('reports the game maximum independently and uses callback entry time for wall-clock attribution', () => {
    const result = analyzeRun(doc([
      { ...frame(100, 66.7), nowMs: 120, callbackGapMs: 84 },
    ], { gameFrameStats: { count: 2, maxMs: 142.2 } }), trace(ev('FunctionCall', 36, 80)));
    expect(result.summary.maxMs).toBe(66.7);
    expect(result.gameLongFrameMaximum).toEqual({ durationMs: 142.2, source: 'gameFrameStats', timing: 'aggregate_only' });
    expect(result.callbackLongFrames[0]).toMatchObject({
      durationMs: 84, traceStartUs: 1_036_000, traceEndUs: 1_120_000, breakdownMs: { script: 80 },
    });
  });

  it('counts valid frames only and handles empty traces', () => {
    const result=analyzeRun(doc([frame(1,0),frame(10,NaN),frame(20,20)]),null);
    expect(result.summary).toEqual({frames:1,longFrames:0,medianMs:20,p99Ms:20,maxMs:20});
    expect(result.traceDiagnostics.invalidFrames).toBe(2);
    expect(result.longFrames).toEqual([]);
  });
});

describe('streaming trace reader', () => {
  it('handles chunk boundaries, gzip and escaped strings and rejects a truncated array', async () => {
    const dir = await mkdtemp(join(tmpdir(), '0711-trace-'));
    try {
      const file = join(dir, 'trace.json.gz');
      const events = [ev('][,\\"{}🚗', 0, 5), { ...mainName, args: { name: 'Renderer [Main]' } }];
      await writeFile(file, gzipSync(JSON.stringify({ traceEvents: events, metadata: { unrelated: [] } })));
      const seen = [];
      for await (const event of readTraceEvents(file, { highWaterMark: 1 })) seen.push(event);
      expect(seen).toEqual(events);
      const plain = join(dir, 'trace.json');
      await writeFile(plain, '[{"name":"incomplete"}');
      await expect(async () => { for await (const _event of readTraceEvents(plain)) { /* drain */ } }).rejects.toThrow('closed');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('lists clipped raw overlaps by thread and counts the union of main-thread task spans', async () => {
    const dir = await mkdtemp(join(tmpdir(), '0711-trace-'));
    try {
      const file = join(dir, 'trace.json');
      const renderTask = { ...ev('ThreadControllerImpl::RunTask', 70, 0), ph:'B' };
      const events = trace(
        ev('RunTask', -10, 25), renderTask, { ...renderTask, ph:'E', ts:1_085_000 },
        ev('FunctionCall', 73, 4), ev('Outside', 200, 80),
        ev('DrawAndSwap', 70, 40, {pid:2,tid:20}),
        {name:'process_name', ph:'M', pid:2, args:{name:'GPU Process'}},
        {name:'thread_name', ph:'M', pid:2, tid:20, args:{name:'VizCompositorThread'}},
      );
      await writeFile(file, JSON.stringify(events));
      const frames = doc([frame(100,100)]);
      const streamed = await analyzeTraceFile(frames, file);
      expect(streamed).toEqual(analyzeRun(frames, events));
      const row = streamed.longFrames[0];
      expect(row.mainThreadTaskCoverage).toEqual({
        status:'partly_inside_recorded_task', insideTaskMs:30, outsideTaskMs:70,
      });
      expect(row.rawSlicesByThread[0]).toMatchObject({
        pid:2, tid:20, processName:'GPU Process', threadName:'VizCompositorThread',
        gpuProcess:true, compositor:true,
        slices:[{name:'DrawAndSwap', startUs:1_070_000, durationUs:40_000, overlapUs:30_000}],
      });
      expect(row.rawSlicesByThread[1].slices.map((slice: {name:string}) => slice.name))
        .toEqual(['RunTask', 'ThreadControllerImpl::RunTask', 'FunctionCall']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
