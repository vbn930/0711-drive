#!/usr/bin/env node
/** Capture a real synthetic long frame from a private in-memory page. No game code or external URLs. */
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
function option(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  if (!process.argv[i + 1] || process.argv[i + 1].startsWith('--')) throw new Error(`Missing value for --${name}`);
  return process.argv[i + 1];
}
const out = path.resolve(option('out', path.join(ROOT, 'output/trace-smoke')));
const executablePath = option('executable', process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE);
const channel = option('channel', executablePath ? undefined : 'chrome');
if (channel && !['chrome', 'msedge'].includes(channel)) throw new Error('--channel must be chrome or msedge');
const stallMilliseconds = 80;
const categories = [
  'devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame',
  'disabled-by-default-devtools.timeline.stack', 'blink.user_timing', 'toplevel', 'v8', 'v8.execute', 'cc', 'gpu',
  'disabled-by-default-v8.cpu_profiler', 'disabled-by-default-v8.gc',
];

await fs.mkdir(out, { recursive: true });
const browser = await chromium.launch({
  ...(executablePath ? { executablePath } : { channel }), headless: true,
  args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'],
});
let result;
const tracePath = path.join(out, 'trace.json');
try {
  const context = await browser.newContext({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.setContent('<!doctype html><meta charset="utf-8"><title>Trace smoke</title><style>body{margin:0}#moving{width:50px;height:50px;background:#1a75ad;position:absolute}</style><div id="moving"></div>');
  const cdp = await context.newCDPSession(page);
  const finished = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve));
  await cdp.send('Tracing.start', { categories: categories.join(','), options: 'record-as-much-as-possible', transferMode: 'ReturnAsStream' });
  try {
    result = await page.evaluate(async (stallMs) => {
      const target = document.querySelector('#moving');
      const samples = [];
      const frames = [];
      const markName = '0711-trace-sync-smoke';
      const sync = { markName, performanceNowMs: performance.mark(markName).startTime, timeOriginMs: performance.timeOrigin };
      let previous;
      let previousNow;
      let frame = 0;
      let actualStall = 0;
      await new Promise(resolve => {
        function tick(timestamp) {
          const nowMs = performance.now();
          if (previous !== undefined) {
            const durationMs = timestamp - previous;
            samples.push(durationMs);
            frames.push({ rafTimestampMs: timestamp, nowMs, durationMs, callbackGapMs: nowMs - previousNow });
          }
          previous = timestamp;
          previousNow = nowMs;
          frame += 1;
          // Force visible work each callback so both frame and main-thread signals exist.
          target.style.transform = `translateX(${frame * 4}px)`;
          if (frame === 6) {
            performance.mark('trace-smoke-stall-start');
            const started = performance.now();
            while (performance.now() - started < stallMs) { /* deliberate test-only JS long task */ }
            actualStall = performance.now() - started;
            performance.mark('trace-smoke-stall-end');
            performance.measure('trace-smoke-stall', 'trace-smoke-stall-start', 'trace-smoke-stall-end');
          }
          if (frame < 16) requestAnimationFrame(tick); else resolve();
        }
        requestAnimationFrame(tick);
      });
      return { samples, frames, sync, actualStall, maxRafGapMs: Math.max(...samples), durationMs: performance.now() - sync.performanceNowMs };
    }, stallMilliseconds);
  } finally {
    await cdp.send('Tracing.end');
    const { stream, dataLossOccurred } = await finished;
    assert.ok(stream, 'CDP tracing did not return a stream');
    const trace = await fs.open(tracePath, 'w');
    try {
      for (;;) {
        const chunk = await cdp.send('IO.read', { handle: stream });
        await trace.write(chunk.base64Encoded ? Buffer.from(chunk.data, 'base64') : chunk.data);
        if (chunk.eof) break;
      }
    } finally { await trace.close(); await cdp.send('IO.close', { handle: stream }); }
    assert.notEqual(dataLossOccurred, true, 'Chrome reported trace data loss');
  }
  const { samples, frames, sync, actualStall, maxRafGapMs, durationMs } = result;
  await fs.writeFile(path.join(out, 'smoke-metrics.json'), JSON.stringify({ browser: browser.version(), requestedStallMs: stallMilliseconds, samples, actualStall, maxRafGapMs }, null, 2) + '\n');
  await fs.writeFile(path.join(out, 'frames.json'), JSON.stringify({ schema: '0711-long-frame-run/1', mode: 'traced', durationMs, frames, sync, network: [], settings: { browser: browser.version(), synthetic: true, headless: true }, summary: { maxMs: maxRafGapMs } }, null, 2) + '\n');
  assert.ok(result.actualStall >= 70 && result.maxRafGapMs > 50, `Page did not produce expected long RAF gap: ${JSON.stringify(result)}`);
} finally { await browser.close(); }
console.log(`Captured ${tracePath}; deliberate JS stall ${result.actualStall.toFixed(1)} ms, RAF gap ${result.maxRafGapMs.toFixed(1)} ms.`);
// The analyzer works on the same captured bytes as the standalone CLI.
const { analyzeTraceFile } = await import('./trace-long-frames-analysis.mjs');
const readJson = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));
const analysis = await analyzeTraceFile(await readJson(path.join(out, 'frames.json')), tracePath, 'synthetic-80ms');
await fs.writeFile(path.join(out, 'analysis.json'), JSON.stringify(analysis, null, 2) + '\n');
assert.ok(analysis.longFrames.some(row => row.durationMs > 50 && row.breakdownMs?.script > 0), 'Analyzer did not attribute a >50 ms RAF gap to script work');
console.log('Analyzer confirmed a >50 ms frame with main-thread script work.');
assert.ok(analysis.callbackLongFrames.some(row => row.durationMs >= result.actualStall - 0.1 && row.breakdownMs.script > 0),
  'Callback-entry interval did not cover the synthetic stall');
console.log('Callback-entry maximum ' + analysis.callbackSummary.maxMs.toFixed(1) + ' ms.');
