#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { readTraceEvents } from './trace-long-frames-reader.mjs';
import { pathToFileURL } from 'node:url';

export const LONG_FRAME_MS = 50;
export const NETWORK_LOOKBACK_MS = 150;
export const CATEGORIES = Object.freeze(['script', 'gc', 'model_parse', 'texture_upload', 'shader_compile', 'gpu_wait', 'unknown']);
const KNOWN = CATEGORIES.filter(category => category !== 'unknown');
const priority = { script: 1, model_parse: 3, texture_upload: 3, shader_compile: 3, gpu_wait: 3, gc: 4 };
const finite = n => typeof n === 'number' && Number.isFinite(n);
const rounded = n => Math.round(n * 1000) / 1000;
const threadKey = e => `${e.pid}:${e.tid}`;
const emptyBreakdown = () => Object.fromEntries(CATEGORIES.map(key => [key, 0]));
const duration = e => e.endUs - e.startUs;

function functionName(e) {
  return [e.args?.data?.functionName, e.args?.functionName, e.args?.beginData?.functionName].find(x => typeof x === 'string') ?? '';
}

/** Only explicit names count. Generic JS parse, raster tasks, SwapBuffers and
 * arbitrary GPU-thread overlap are not evidence of model decode/upload/wait. */
export function classifyEvent(e) {
  // UserTiming durations can span async waits, so they are not CPU work evidence.
  if (typeof e.cat === 'string' && e.cat.split(',').includes('blink.user_timing')) return 'unknown';
  const name = String(e.name ?? '');
  const fn = functionName(e);
  const source = String(e.args?.data?.url ?? e.args?.beginData?.url ?? '');
  const text = `${name} ${fn}`;
  if (/^(MajorGC|MinorGC|GCEvent|BlinkGC(?:\.|$)|V8[.:]GC(?:[_ .:]|$)|V8[.:]GC[A-Z])/i.test(name) ||
      /\b(?:MajorGC|MinorGC|GarbageCollect(?:ion|or)?)\b/i.test(fn)) return 'gc';
  if (/\bGLTF(?:Loader|Parser)[.:]+(?:parse(?:Async)?|parseScene|loadBufferView)\b/i.test(text) ||
      /(?:^|\/)GLTFLoader(?:\.min)?\.js(?:[?#]|$)/i.test(source) && /^(?:parse|parseAsync|parseScene|loadBufferView)$/.test(fn) ||
      /\b(?:parseGLTF|decodeGLTF|parseGLB|decodeGLB)\b/i.test(text)) return 'model_parse';
  if (/\b(?:uploadTexture|textureUpload|texImage[23]D|texSubImage[23]D|compressedTexImage[23]D|compressedTexSubImage[23]D|glTexImage[23]D|glTexSubImage[23]D|glCompressedTexImage[23]D)\b/i.test(text))
    return 'texture_upload';
  if (/\b(?:compileShader|shaderCompile|shaderCompilation|linkProgram|glCompileShader|glLinkProgram)\b/i.test(text)) return 'shader_compile';
  if (/\b(?:WaitForGPU|GPUWait|WaitSyncToken(?:CHROMIUM)?|ClientWaitSync|glClientWaitSync|glFinish)\b/i.test(text) ||
      /CommandBuffer(?:ProxyImpl|Stub)?::(?:WaitForTokenInRange|WaitForGetOffsetInRange)/i.test(text)) return 'gpu_wait';
  if (/^(?:FunctionCall|EvaluateScript|RunMicrotasks|TimerFire|EventDispatch|FireAnimationFrame|RunScript|V8[.:](?:Execute|Run|CompileCode|CompileScript)|v8\.execute)$/i.test(name))
    return 'script';
  return 'unknown';
}

function eventsFrom(trace) {
  return Array.isArray(trace) ? trace : Array.isArray(trace?.traceEvents) ? trace.traceEvents : [];
}

function intervalCollector(overlaps = () => true) {
  const byThread = new Map(), names = new Map(), processes = new Map(), stacks = new Map();
  let unmatchedBegins = 0, unmatchedEnds = 0, ignoredAsync = 0;
  const add = (e, endUs) => {
    if (!finite(e.ts) || !finite(endUs) || endUs <= e.ts || !finite(e.pid) || !finite(e.tid)) return;
    if (!overlaps(e.ts, endUs)) return;
    const category = classifyEvent(e);
    const key = threadKey(e);
    if (!byThread.has(key)) byThread.set(key, []);
    byThread.get(key).push({ startUs: e.ts, endUs, category, name: String(e.name), functionName: functionName(e), pid:e.pid, tid:e.tid, traceCategory:e.cat, task:isTask(e) });
  };
  // Complete events and metadata do not require sorting the full trace.
  // Sort just synchronous B/E boundaries so multiple trace streams may be
  // merged out of order without duplicating every complete-event object.
  const boundaries = [];
  function push(e) {
    if (!e || typeof e !== 'object') return;
    if (e.ph === 'M' && e.name === 'thread_name' && typeof e.args?.name === 'string') names.set(threadKey(e), e.args.name);
    if (e.ph === 'M' && e.name === 'process_name' && typeof e.args?.name === 'string') processes.set(e.pid, e.args.name);
    if (e.ph === 'X' && finite(e.dur) && e.dur > 0) add(e, e.ts + e.dur);
    else if ((e.ph === 'B' || e.ph === 'E') && finite(e.ts)) boundaries.push({e:{name:e.name,cat:e.cat,ph:e.ph,pid:e.pid,tid:e.tid,ts:e.ts,args:{data:{functionName:functionName(e),url:e.args?.data?.url ?? e.args?.beginData?.url}}},i:boundaries.length});
    else if (['b','e','n','S','T','F'].includes(e.ph)) ignoredAsync++;
  }
  function finish() {
    boundaries.sort((a,b)=>a.e.ts-b.e.ts || a.i-b.i);
    for (const {e} of boundaries) {
      if (e.ph === 'B') {
        const key = threadKey(e);
        if (!stacks.has(key)) stacks.set(key, []);
        stacks.get(key).push(e);
      } else {
        const begin = stacks.get(threadKey(e))?.pop();
        if (begin) add(begin, e.ts);
        else unmatchedEnds++;
      }
    }
    for (const stack of stacks.values()) unmatchedBegins += stack.length;
    for (const intervals of byThread.values()) intervals.sort((a,b) => a.startUs - b.startUs);
    return { byThread, names, processes, diagnostics: { unmatchedBegins, unmatchedEnds, ignoredAsync } };
  }
  return {push, finish};
}

function isTask(e) {
  return e.name === 'RunTask' || e.name === 'ThreadControllerImpl::RunTask';
}

function align(sync, events, names) {
  if (!sync || !finite(sync.performanceNowMs)) return { status: 'unavailable', reason: 'Missing page performance.now sync point' };
  const markerName = sync.markName;
  let candidates = typeof markerName === 'string'
    ? events.filter(e => e?.name === markerName && finite(e.ts) && finite(e.pid) && finite(e.tid) && e.ph !== 'M')
    : [];
  // A Performance.mark can be emitted in more than one process; only a known
  // renderer-main marker resolves thread ambiguity.
  if (candidates.length > 1) {
    const main = candidates.filter(e => /RendererMain/i.test(names.get(threadKey(e)) ?? ''));
    if (main.length > 0) candidates = main;
    const unique = new Map(candidates.map(e => [`${threadKey(e)}:${e.ts}`, e]));
    candidates = [...unique.values()];
  }
  if (candidates.length === 1) {
    const marker = candidates[0];
    const markerThread = threadKey(marker);
    const threadName = names.get(markerThread);
    if (threadName && !/RendererMain|CrRendererMain/i.test(threadName)) {
      return { status: 'unavailable', reason: 'Sync marker is not on renderer main thread' };
    }
    return {
      status: 'marker', confidence: threadName ? 'high' : 'moderate', markerName, markerTsUs: marker.ts,
      performanceNowMs: sync.performanceNowMs, mainThread: markerThread,
      threadName: threadName ?? 'renderer main inferred from page UserTiming marker',
      offsetUs: marker.ts - sync.performanceNowMs * 1000,
    };
  }
  // An externally provided calibrated trace timestamp is usable only with an
  // explicit renderer-main identity. Do not select an arbitrary renderer/tab.
  if (finite(sync.cdpTimestampUs) && finite(sync.rendererPid) && finite(sync.rendererTid)) {
    const key = `${sync.rendererPid}:${sync.rendererTid}`;
    return { status: 'explicit', confidence: 'moderate', mainThread: key,
      markerTsUs: sync.cdpTimestampUs, performanceNowMs: sync.performanceNowMs,
      threadName: names.get(key) ?? 'explicit renderer thread',
      offsetUs: sync.cdpTimestampUs - sync.performanceNowMs * 1000 };
  }
  return { status: 'unavailable', reason: candidates.length > 1 ? 'Ambiguous sync marker' : 'Sync marker absent in trace; no calibrated renderer timestamp' };
}

/** Disjoint wall-clock segmentation of a single thread, clipped to one frame.
 * Specific evidence outranks wrapper script events; among equal priority use
 * innermost/shortest event, with deterministic tie breaking. */
function partition(intervals, startUs, endUs) {
  const points = [];
  for (const e of intervals ?? []) {
    if (e.startUs >= endUs) break;
    if (e.endUs <= startUs || e.category === 'unknown') continue;
    points.push({ ts: Math.max(startUs,e.startUs), start: true, e });
    points.push({ ts: Math.min(endUs,e.endUs), start: false, e });
  }
  points.sort((a,b) => a.ts-b.ts || Number(a.start)-Number(b.start));
  const active = new Set(), sums = emptyBreakdown(), observed = new Map();
  let last = startUs;
  const take = ts => {
    if (ts <= last) return;
    let selected;
    for (const e of active) {
      if (!selected || priority[e.category] > priority[selected.category] ||
          (priority[e.category] === priority[selected.category] &&
            (duration(e) < duration(selected) ||
             duration(e) === duration(selected) && e.startUs > selected.startUs))) selected = e;
    }
    const dt = (ts-last)/1000;
    sums[selected?.category ?? 'unknown'] += dt;
    if (selected) {
      const key = JSON.stringify([selected.category,selected.name,selected.functionName]);
      const row = observed.get(key) ?? { category: selected.category, name: selected.name, functionName: selected.functionName || undefined, durationMs: 0 };
      row.durationMs += dt;
      observed.set(key, row);
    }
    last = ts;
  };
  for (const point of points) {
    take(point.ts);
    if (point.start) active.add(point.e);
    else active.delete(point.e);
  }
  take(endUs);
  return {
    breakdownMs: Object.fromEntries(CATEGORIES.map(key => [key, rounded(sums[key])])),
    evidence: [...observed.values()].sort((a,b) => b.durationMs-a.durationMs || a.name.localeCompare(b.name))
      .map(row => ({...row,durationMs:rounded(row.durationMs)})),
  };
}

function sanitizeUrl(value) {
  if (typeof value !== 'string') return '';
  try {
    const u = new URL(value);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return `${u.protocol}[omitted]`;
    return `${u.origin}${u.pathname}`;
  } catch { return value.split(/[?#]/, 1)[0].slice(0,250); }
}

function nearbyNetwork(network, startUs, endUs) {
  return (Array.isArray(network) ? network : [])
    .filter(r => finite(r?.finishedCdpTimestamp))
    .map(r => ({
      url: sanitizeUrl(r.url),
      requestId: r.requestId,
      completionUs: r.finishedCdpTimestamp*1e6,
      startedCdpTimestamp: finite(r.startedCdpTimestamp) ? r.startedCdpTimestamp : undefined,
      status: finite(r.status) ? r.status : undefined,
      encodedDataLength: finite(r.encodedDataLength) ? r.encodedDataLength : undefined,
      completionKind: r.errorText || r.canceled ? 'failed' : r.redirected ? 'redirected' : 'finished',
      canceled: typeof r.canceled === 'boolean' ? r.canceled : undefined,
    }))
    .filter(r => r.completionUs >= startUs - NETWORK_LOOKBACK_MS*1000 && r.completionUs <= endUs)
    .sort((a,b) => a.completionUs-b.completionUs)
    .map(({completionUs,...r}) => ({...r,
      relativeToFrameStartMs: rounded((completionUs-startUs)/1000),
      relativeToFrameEndMs: rounded((completionUs-endUs)/1000),
      timing: completionUs < startUs ? 'recently_completed' : 'completed_during_frame',
      confidence: 'temporal_association_only',
    }));
}

function longestSlices(byThread, names, processes, startUs, endUs) {
  const groups = [];
  for (const [thread, intervals] of byThread) {
    const slices = [];
    for (const slice of intervals) {
      if (slice.startUs >= endUs) break;
      if (slice.endUs <= startUs) continue;
      const overlapUs = Math.min(endUs, slice.endUs) - Math.max(startUs, slice.startUs);
      if (slices.length === 5 && overlapUs <= slices.at(-1).overlapUs) continue;
      slices.push({name:slice.name, category:slice.traceCategory, startUs:slice.startUs,
        durationUs:duration(slice), overlapUs});
      slices.sort((a,b) => b.overlapUs - a.overlapUs);
      if (slices.length > 5) slices.pop();
    }
    if (!slices.length) continue;
    const {pid,tid} = intervals[0];
    const processName = processes.get(pid) ?? 'unknown';
    const threadName = names.get(thread) ?? 'unknown';
    groups.push({pid, tid, processName, threadName, gpuProcess:/GPU Process/i.test(processName),
      compositor:/compositor/i.test(threadName), slices});
  }
  return groups.sort((a,b) => b.slices[0].overlapUs - a.slices[0].overlapUs);
}

function taskCoverage(intervals, startUs, endUs, available) {
  if (!available) return {status:'unavailable'};
  let coveredUs = 0, cursor = startUs;
  for (const slice of intervals ?? []) {
    if (slice.startUs >= endUs) break;
    if (!slice.task) continue;
    const end = Math.min(endUs, slice.endUs);
    if (end <= cursor) continue;
    coveredUs += end - Math.max(cursor, slice.startUs);
    cursor = end;
  }
  return {status:coveredUs === 0 ? 'no_recorded_task' : coveredUs === endUs - startUs ? 'inside_recorded_task' : 'partly_inside_recorded_task',
    insideTaskMs:rounded(coveredUs / 1000), outsideTaskMs:rounded((endUs - startUs - coveredUs) / 1000)};
}

function durationSummary(durations) {
  if (durations.length === 0) return { frames: 0, longFrames: 0, medianMs: null, p99Ms: null, maxMs: null };
  const sorted = [...durations].sort((a,b) => a-b);
  const half = Math.floor(sorted.length/2);
  return { frames: sorted.length, longFrames: sorted.filter(n => n > LONG_FRAME_MS).length,
    medianMs: rounded(sorted.length%2 ? sorted[half] : (sorted[half-1]+sorted[half])/2),
    p99Ms: rounded(sorted[Math.max(0,Math.ceil(sorted.length*0.99)-1)]),
    maxMs: rounded(sorted.at(-1)) };
}

function validFrames(doc) {
  return Array.isArray(doc?.frames) ? doc.frames.filter(f =>
    finite(f?.rafTimestampMs) && finite(f.durationMs) && f.durationMs > 0) : [];
}

function callbackFramesOf(frames) {
  return frames.filter(f => finite(f.nowMs) && finite(f.callbackGapMs) && f.callbackGapMs > 0);
}

function markerNames(doc) {
  return new Set([doc?.sync?.markName, doc?.endMark?.markName].filter(n => typeof n === 'string'));
}

export function analyzeRun(framesDocument, traceDocument, runId='run') {
  const events = eventsFrom(traceDocument);
  const collector = intervalCollector();
  for (const event of events) collector.push(event);
  return analyzePrepared(framesDocument, Boolean(traceDocument), runId, events, events.length, collector.finish());
}

export async function analyzeTraceFile(framesDocument, tracePath, runId='run') {
  const keys = markerNames(framesDocument);
  const names = new Map(), markers = [];
  let eventCount = 0;
  const taskThreads = new Set();
  // Resolve page-clock alignment first, then retain only slices touching a long interval.
  for await (const event of readTraceEvents(tracePath)) {
    eventCount++;
    if (isTask(event)) taskThreads.add(threadKey(event));
    if (keys.has(event.name)) markers.push({name:event.name, ph:event.ph, ts:event.ts, pid:event.pid, tid:event.tid});
    if (event.ph === 'M' && event.name === 'thread_name') names.set(threadKey(event), event.args?.name);
  }
  const alignment = align(framesDocument?.sync, markers, names);
  const windows = [];
  if (alignment.status !== 'unavailable') {
    const valid = validFrames(framesDocument);
    const addWindow = (end, length) => {
      if (length <= LONG_FRAME_MS) return;
      const endUs = alignment.offsetUs + end * 1000;
      windows.push({startUs:endUs - length * 1000, endUs});
    };
    for (const f of valid) addWindow(f.rafTimestampMs, f.durationMs);
    for (const f of callbackFramesOf(valid)) addWindow(f.nowMs, f.callbackGapMs);
  }
  const merged = [];
  for (const window of windows.sort((a,b) => a.startUs - b.startUs)) {
    const previous = merged.at(-1);
    if (previous && window.startUs <= previous.endUs) previous.endUs = Math.max(previous.endUs, window.endUs);
    else merged.push(window);
  }
  const collector = intervalCollector((startUs, endUs) => {
    let low = 0, high = merged.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (merged[mid].endUs <= startUs) low = mid + 1;
      else high = mid;
    }
    return low < merged.length && merged[low].startUs < endUs;
  });
  for await (const event of readTraceEvents(tracePath)) collector.push(event);
  return analyzePrepared(framesDocument, true, runId, markers, eventCount, {...collector.finish(), taskCoverageAvailable:taskThreads.has(alignment.mainThread)});
}

function analyzePrepared(framesDocument, hasTrace, runId, events, eventCount, trace) {
  const valid = validFrames(framesDocument);
  const {byThread,names,processes,diagnostics} = trace;
  const alignment = align(framesDocument?.sync, events, names);
  const taskCoverageAvailable = trace.taskCoverageAvailable ?? events.some(e => e && isTask(e) && threadKey(e) === alignment.mainThread);
  const endMark = framesDocument?.endMark;
  if (alignment.status !== 'unavailable' && finite(endMark?.performanceNowMs) && typeof endMark.markName === 'string') {
    const endMarkers = events.filter(e => e?.name === endMark.markName && finite(e.ts) && threadKey(e) === alignment.mainThread);
    if (endMarkers.length === 1) {
      alignment.endOffsetDriftMs = rounded((endMarkers[0].ts - endMark.performanceNowMs*1000 - alignment.offsetUs)/1000);
      if (Math.abs(alignment.endOffsetDriftMs) > 2) alignment.confidence = 'low';
    }
  }
  const captureIncomplete = Boolean(framesDocument?.error || framesDocument?.trace?.dataLossOccurred === true);
  if (captureIncomplete && alignment.status !== 'unavailable') alignment.confidence = 'low';
  const describeInterval = (f, endMs, durationMs) => {
    const row = { rafTimestampMs: f.rafTimestampMs, nowMs: finite(f.nowMs) ? f.nowMs : undefined,
      durationMs: rounded(durationMs), dominantCategory:'unknown', breakdownMs:emptyBreakdown(),
      mainThreadEvidence:[], otherThreadEvidence:[], networkCompletions:[] };
    if (alignment.status === 'unavailable') {
      row.breakdownMs.unknown = rounded(durationMs);
      return {...row, confidence:'unavailable', uncertainty:alignment.reason};
    }
    const endUs = alignment.offsetUs + endMs*1000;
    const startUs = endUs - durationMs*1000;
    const main = partition(byThread.get(alignment.mainThread),startUs,endUs);
    row.breakdownMs = main.breakdownMs;
    row.mainThreadEvidence = main.evidence;
    row.dominantCategory = CATEGORIES.reduce((best,c) => row.breakdownMs[c] > row.breakdownMs[best] ? c : best,'unknown');
    for (const [thread,intervals] of byThread.entries()) {
      if (thread === alignment.mainThread) continue;
      const evidence = partition(intervals,startUs,endUs);
      if (!evidence.evidence.length) continue;
      row.otherThreadEvidence.push({thread, threadName:names.get(thread) ?? 'unknown',
        observedMs:rounded(KNOWN.reduce((total,c) => total+evidence.breakdownMs[c],0)),
        breakdownMs:Object.fromEntries(KNOWN.map(c => [c,evidence.breakdownMs[c]])),
        evidence:evidence.evidence,
        confidence:'concurrent_observation_only'});
    }
    row.otherThreadEvidence.sort((a,b) => b.observedMs-a.observedMs || a.thread.localeCompare(b.thread));
    row.rawSlicesByThread = longestSlices(byThread, names, processes, startUs, endUs);
    row.mainThreadTaskCoverage = taskCoverage(byThread.get(alignment.mainThread), startUs, endUs, taskCoverageAvailable && !captureIncomplete);
    row.networkCompletions = nearbyNetwork(framesDocument?.network,startUs,endUs);
    return {...row, traceStartUs:startUs, traceEndUs:endUs,
      confidence:alignment.confidence,
      uncertainty:'RAF intervals are not CPU frame slices; main thread observed categories are disjoint; unknown is uncovered/unclassified; worker/GPU overlap and network completion are not causation.'};
  };
  const longFrames = valid.filter(f => f.durationMs > LONG_FRAME_MS)
    .map(f => describeInterval(f, f.rafTimestampMs, f.durationMs));
  const callbackFrames = callbackFramesOf(valid);
  const callbackLongFrames = callbackFrames.filter(f => f.callbackGapMs > LONG_FRAME_MS)
    .map(f => describeInterval(f, f.nowMs, f.callbackGapMs));
  const gameFrameStats = framesDocument?.gameFrameStats ?? null;
  const gameLongFrameMaximum = finite(gameFrameStats?.maxMs) && gameFrameStats.maxMs > LONG_FRAME_MS
    ? { durationMs:gameFrameStats.maxMs, source:'gameFrameStats', timing:'aggregate_only' } : null;
  return {id:runId, mode:framesDocument?.mode ?? (hasTrace ? 'traced' : 'untraced'),
    durationMs:framesDocument?.durationMs ?? null, settings:framesDocument?.settings ?? null,
    summary:durationSummary(valid.map(f=>f.durationMs)),
    gameFrameStats, gameLongFrameMaximum, callbackLongFrames,
    callbackSummary:durationSummary(callbackFrames.map(f=>f.callbackGapMs)),
    alignment, captureStatus:captureIncomplete ? 'incomplete' : 'no_error_or_data_loss_reported',
    captureProblems:Array.isArray(framesDocument?.problems) ? framesDocument.problems : [],
    hostSamples:framesDocument?.hostSamples ?? [],
    traceDiagnostics:{events:eventCount, ...diagnostics, invalidFrames:(Array.isArray(framesDocument?.frames) ? framesDocument.frames.length : 0)-valid.length}, longFrames};
}

function summarizeRuns(runs,inputs) {
  const comparison = {};
  for (const mode of ['traced','untraced']) {
    const durations = inputs.filter(({frames,trace}) => (frames?.mode ?? (trace ? 'traced' : 'untraced')) === mode)
      .flatMap(({frames}) => Array.isArray(frames?.frames) ? frames.frames.filter(f => finite(f?.rafTimestampMs) && finite(f.durationMs) && f.durationMs > 0).map(f=>f.durationMs) : []);
    comparison[mode] = {...durationSummary(durations),runs:runs.filter(r=>r.mode===mode).length};
  }
  const occurrences = [];
  for (const category of KNOWN) {
    const relevant = runs.filter(r=>r.mode==='traced' && r.alignment.status!=='unavailable' && r.alignment.confidence!=='low' && r.captureStatus!=='incomplete');
    const evidence = relevant.map(run=>({id:run.id,frames:run.longFrames.filter(f=>f.breakdownMs[category]>0).length,
      observedMs:rounded(run.longFrames.reduce((sum,f)=>sum+f.breakdownMs[category],0))})).filter(x=>x.frames>0);
    if (evidence.length) occurrences.push({category, classification:evidence.length>1?'repeated_across_runs':relevant.length>1?'one_run_only':'single_run_insufficient_for_repeat_comparison',
      runCount:evidence.length, eligibleTracedRuns:relevant.length, evidence});
  }
  return {schema:'0711-long-frame-analysis/1', longFrameThresholdMs:LONG_FRAME_MS,
    networkLookbackMs:NETWORK_LOOKBACK_MS, comparison, runs, occurrences,
    caveats:['Only explicit trace event names/function evidence are classified; no evidence does not establish absence.',
      'Unclassified or missing duration is unknown, not idle. Main thread durations do not double count nested events.',
      'Raw slices are the five greatest overlaps per thread. Slices can be nested and include waiting. GPU and compositor slices are observations, not proof of blocking.',
      'Time outside recorded renderer tasks is not evidence that the thread or computer was idle. Host CPU is across logical processors, and free memory is system-wide.',
      'Other-thread durations are separately reported; do not sum them with main-thread durations or infer blocking.',
      'Network records are correlated by Chromium monotonic time only; completion does not prove a specific CPU/GPU stall.',
      'P99 uses nearest rank; pooled comparison weights each valid RAF interval equally (including partial captures, flagged per run) and is descriptive, not a significance test. URLs omit query/fragment.',
      'An incomplete/lost trace or large end-marker clock drift reduces confidence; incomplete and low-confidence traces are excluded from recurrence comparisons.']};
}

export function analyzeRuns(inputs) {
  return summarizeRuns(inputs.map(({id,frames,trace}) => analyzeRun(frames,trace,id)),inputs);
}

function findRuns(p) {
  const st = fs.statSync(p);
  if (st.isFile()) {
    if (path.basename(p) !== 'frames.json') throw new Error(`Expected frames.json: ${p}`);
    return [path.dirname(p)];
  }
  if (fs.existsSync(path.join(p,'frames.json'))) return [p];
  return fs.readdirSync(p,{withFileTypes:true}).filter(x=>x.isDirectory())
    .sort((a,b)=>a.name.localeCompare(b.name)).flatMap(x=>findRuns(path.join(p,x.name)));
}
function printReport(report) {
  const fmt = n => n === null ? '-' : n.toFixed(2);
  console.log('RUN                            MODE       FRAMES   >50ms   MEDIAN      P99      MAX  ALIGNMENT');
  for (const run of report.runs) {
    const s = run.summary;
    console.log(`${run.id.slice(-30).padEnd(30)} ${run.mode.padEnd(10)} ${String(s.frames).padStart(6)} ${String(s.longFrames).padStart(7)} ${fmt(s.medianMs).padStart(8)} ${fmt(s.p99Ms).padStart(8)} ${fmt(s.maxMs).padStart(8)}  ${run.alignment.status}`);
  }
  for (const run of report.runs) {
    console.log(run.id + ': game max ' + fmt(run.gameFrameStats?.maxMs ?? null) +
      ' ms; callback-entry max ' + fmt(run.callbackSummary.maxMs) + ' ms');
    if (run.gameLongFrameMaximum) console.log('  Game long-frame maximum: ' +
      fmt(run.gameLongFrameMaximum.durationMs) + ' ms (aggregate; timestamp unavailable)');
  }
  console.log('\nLong frames: disjoint main-thread milliseconds (unknown = not attributed)');
  console.log('RUN                         END(ms)      DURATION  SCRIPT    GC      MODEL   UPLOAD  SHADER  GPUWAIT UNKNOWN  NETWORK');
  for (const run of report.runs) for (const frame of run.longFrames) {
    console.log(`${run.id.slice(-27).padEnd(27)} ${fmt(frame.rafTimestampMs).padStart(10)} ${fmt(frame.durationMs).padStart(10)} ${CATEGORIES.map(c=>fmt(frame.breakdownMs[c]).padStart(7)).join(' ')} ${String(frame.networkCompletions.length).padStart(7)}`);
  }
  console.log('\nAcross runs:', JSON.stringify(report.comparison));
  for (const row of report.occurrences) console.log(`${row.category}: ${row.classification} (${row.runCount}/${row.eligibleTracedRuns} aligned traced runs)`);
  console.log('\nCaveats: '+report.caveats.join(' '));
}

async function cli(args) {
  const dirs=[]; let out;
  for(let i=0;i<args.length;i++){
    if(args[i]==='--out'){ if(!args[++i] || args[i].startsWith('--')) throw new Error('--out requires a directory'); out=args[i]; }
    else if(args[i].startsWith('-')) throw new Error(`Unexpected option: ${args[i]}`);
    else dirs.push(args[i]);
  }
  if(!dirs.length || !out) throw new Error('Usage: node scripts/trace-long-frames-analysis.mjs <run-directory-or-parent> ... --out <output-directory>');
  const runDirs=[...new Set(dirs.flatMap(p=>findRuns(path.resolve(p))))];
  if(!runDirs.length) throw new Error('No frames.json files found');
  const inputs=runDirs.map(dir=>{
    const tracePath = ['trace.json.gz','trace.json'].map(file => path.join(dir,file)).find(file => fs.existsSync(file));
    const frames=JSON.parse(fs.readFileSync(path.join(dir,'frames.json'),'utf8'));
    return {id:frames.runName ?? path.basename(dir),frames,
      tracePath:tracePath ?? null};
  });
  const duplicateIds = new Set(inputs.filter((r,i) => inputs.findIndex(x=>x.id===r.id)!==i).map(r=>r.id));
  for (let i=0;i<inputs.length;i++) if (duplicateIds.has(inputs[i].id)) inputs[i].id=`${inputs[i].id} #${i+1}`;
  const runs = [];
  for (const {id,frames,tracePath} of inputs) {
    runs.push(tracePath ? await analyzeTraceFile(frames, tracePath, id) : analyzeRun(frames, null, id));
  }
  const result=summarizeRuns(runs,inputs.map(({id,frames,tracePath})=>({id,frames,trace:Boolean(tracePath)})));
  fs.mkdirSync(out,{recursive:true});
  const reportPath = path.join(out, 'analysis.json');
  fs.writeFileSync(reportPath,JSON.stringify(result,null,2)+'\n');
  printReport(result);
  console.log(`\nJSON: ${path.resolve(reportPath)}`);
}
if(process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  try{await cli(process.argv.slice(2));}catch(e){console.error(e.message);process.exitCode=1;}
}
