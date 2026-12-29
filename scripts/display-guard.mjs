#!/usr/bin/env node
/** Keeps the display and the PC awake while a measurement runs and reports
 * whether the display was on the whole time. Windows only: elsewhere, or when
 * any evidence is missing, the result is invalid. A measuring guard also takes the
 * quiet lock and watches for other work (quiet-lock.mjs). See HELP for the command line.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkQuietLock, evaluateQuietEvidence, releaseQuietLock, takeQuietLock } from './quiet-lock.mjs';

const SCRIPT = fileURLToPath(new URL('./display-guard.ps1', import.meta.url));
const WATCH = fileURLToPath(new URL('./process-watch.ps1', import.meta.url));
const START_MS = 20_000, STOP_MS = 20_000;
/** Evidence arrives every second. A longer silence means the PC or the guard was suspended. */
export const MAX_SILENCE_MS = 5_000;
const HELP = `Usage: node scripts/display-guard.mjs [--wake] [-- command args...]
  Without a command: report whether the display is on now.
  With a command: take the quiet lock (at most 20 minutes), keep the display on
  while it runs, then print the evidence. The run is invalid if other work overlapped.
  --wake   First wake the display with a one-pixel mouse move. It does not unlock the PC.
Exit code: the command's own code, or 3 when the evidence is invalid.
`;

/** Decide from the guard's output lines alone, so that missing lines count against the run. */
export function evaluateDisplayEvidence(rows, stopRequestedMs) {
  const reasons = [];
  const ready = rows.find(r => r.type === 'ready');
  const released = rows.find(r => r.type === 'released');
  const log = rows.find(r => r.type === 'events');
  const states = rows.filter(r => Number.isInteger(r.state));
  if (!ready) reasons.push('missing evidence: the guard did not start');
  else {
    if (!ready.held) reasons.push('Windows refused the keep-awake request');
    if (ready.registerError !== 0) reasons.push('missing evidence: display state is unavailable');
  }
  if (states.some(r => r.state === 0)) reasons.push('the display was off');
  if (states.some(r => ![0, 1, 2].includes(r.state))) reasons.push('missing evidence: unknown display state');
  if (ready && !released) reasons.push('missing evidence: the guard ended early');
  const times = rows.filter(r => ['ready', 'display', 'beat', 'released'].includes(r.type)).map(r => r.unixTimeMs);
  if (Number.isFinite(stopRequestedMs)) times.push(stopRequestedMs);
  times.sort((a, b) => a - b);
  let maxSilenceMs = 0;
  for (let i = 1; i < times.length; i++) maxSilenceMs = Math.max(maxSilenceMs, times[i] - times[i - 1]);
  if (maxSilenceMs > MAX_SILENCE_MS) reasons.push(`missing evidence: no display state for ${maxSilenceMs} ms`);
  if (!log?.ok) reasons.push('missing evidence: standby events could not be read');
  // The log query starts before the guard is ready, so waking the PC just beforehand can show up in it.
  const standbyEvents = (log?.events ?? []).filter(e => !ready || !(e.unixTimeMs < ready.unixTimeMs));
  if (standbyEvents.length) reasons.push('the PC entered or left standby');
  return {
    valid: reasons.length === 0, reasons, maxSilenceMs, standbyEvents,
    startedUnixMs: ready?.unixTimeMs ?? null, endedUnixMs: released?.unixTimeMs ?? null,
    displayChanges: rows.filter(r => r.type === 'display').map(({ unixTimeMs, state }) => ({ unixTimeMs, state })),
    lockedDuringRun: states.some(r => r.locked === true),
  };
}

function timeout(ms, value) {
  let timer;
  return { promise: new Promise(resolve => { timer = setTimeout(() => resolve(value), ms); }), clear: () => clearTimeout(timer) };
}

/** A killed process runs no exit handler. A detached child sees its pipe close and removes the lock. */
function removeLockWithParent({ file, token }) {
  const code = `const fs=require('node:fs'),[file,token]=process.argv.slice(1);process.stdin.on('close',()=>{try{if(fs.readFileSync(file,'utf8').includes(token))fs.rmSync(file)}catch{}}).resume()`;
  const child = spawn(process.execPath, ['-e', code, file, token], { stdio: ['pipe', 'ignore', 'ignore'], detached: true, windowsHide: true });
  child.on('error', () => {});
  child.unref();
  child.stdin.unref();
}

/** Lists processes until stopped. */
function startWatch() {
  const samples = [];
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', WATCH],
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  let markReady;
  const ready = new Promise(resolve => { markReady = resolve; });
  const closed = once(child, 'close').catch(() => {}).then(() => markReady());
  child.stdin.on('error', () => {});
  createInterface({ input: child.stdout }).on('line', line => {
    try { samples.push(JSON.parse(line)); } catch { return; }
    markReady();
  });
  return {
    samples, ready,
    async stop() {
      child.stdin.end('stop\n');
      const end = timeout(STOP_MS);
      await Promise.race([closed, end.promise]);
      end.clear();
      if (child.exitCode === null) child.kill();
    },
  };
}

/** Returns { displayOn, problem, lockToken, stop() }. stop() releases everything and returns
 * the evidence. With `quiet` (the default) it refuses while someone else holds the quiet lock. */
export async function startDisplayGuard({ wake = false, quiet = true } = {}) {
  const rows = [];
  if (process.platform !== 'win32') return { displayOn: false, stop: async () => evaluateDisplayEvidence(rows) };
  const lock = quiet ? takeQuietLock() : null;
  if (lock && !lock.ok) {
    const refused = { ...evaluateDisplayEvidence(rows), valid: false, reasons: [lock.reason] };
    return { displayOn: false, problem: lock.reason, stop: async () => refused };
  }
  const release = () => lock && releaseQuietLock(lock);
  process.once('exit', release);
  const watch = lock && startWatch();
  if (lock?.owner) removeLockWithParent(lock);
  if (watch) {
    const first = timeout(START_MS);
    await Promise.race([watch.ready, first.promise]);
    first.clear();
  }
  const child = spawn('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, ...(wake ? ['-Wake'] : [])],
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  let markReady;
  const ready = new Promise(resolve => { markReady = resolve; });
  const closed = once(child, 'close').catch(() => {}).then(() => markReady());
  child.stdin.on('error', () => {}); // the guard may already be gone
  createInterface({ input: child.stdout }).on('line', line => {
    try { rows.push(JSON.parse(line)); } catch { return; }
    if (rows.at(-1).type === 'ready') markReady();
  });
  const limit = timeout(START_MS);
  await Promise.race([ready, limit.promise]);
  limit.clear();
  let result;
  const latest = () => rows.findLast(r => Number.isInteger(r.state))?.state;
  return {
    get displayOn() { return latest() === 1 || latest() === 2; },
    lockToken: lock?.token,
    stop: () => result ??= (async () => {
      const asked = Date.now();
      child.stdin.end('stop\n');
      const end = timeout(STOP_MS);
      await Promise.race([closed, end.promise]);
      end.clear();
      if (child.exitCode === null) child.kill();
      const display = evaluateDisplayEvidence(rows, asked);
      if (!lock) return display;
      const problems = checkQuietLock(lock);
      await watch.stop();
      release();
      process.off('exit', release);
      const quietness = evaluateQuietEvidence(watch.samples, process.pid, problems);
      return { ...display, valid: display.valid && quietness.valid, reasons: [...display.reasons, ...quietness.reasons], quiet: quietness };
    })(),
  };
}

async function main(args) {
  const split = args.indexOf('--');
  const options = split < 0 ? args : args.slice(0, split), command = split < 0 ? [] : args.slice(split + 1);
  if (options.some(o => o !== '--wake') || (split >= 0 && !command.length)) { console.log(HELP); return options.includes('--help') ? 0 : 2; }
  let waker;
  if (options.includes('--wake')) {
    waker = await startDisplayGuard({ wake: true, quiet: false });
    for (let i = 0; i < 50 && !waker.displayOn; i++) await new Promise(resolve => setTimeout(resolve, 100));
  }
  // The waker keeps its request until the measuring guard holds its own.
  const guard = await startDisplayGuard({ quiet: command.length > 0 });
  await waker?.stop();
  let code = 0;
  if (guard.problem) console.error(`${guard.problem}. The command was not started.`);
  else if (!guard.displayOn) console.error('The display is off or its state is unknown. The command was not started.');
  else if (command.length) {
    // Guards inside the command join this lock instead of refusing it.
    const env = { ...process.env, ...(guard.lockToken ? { QUIET_LOCK_TOKEN: guard.lockToken } : {}) };
    const child = spawn(command[0], command.slice(1), { stdio: 'inherit', env });
    code = await new Promise(resolve => {
      child.on('error', error => { console.error(error.message); resolve(1); });
      child.on('close', value => resolve(value ?? 1));
    });
  }
  const evidence = await guard.stop();
  console.log(`DISPLAY ${evidence.valid ? 'VALID' : 'INVALID'} ${JSON.stringify(evidence)}`);
  return evidence.valid ? code : 3;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
