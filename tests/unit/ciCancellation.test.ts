import * as childProcess from 'node:child_process';
import * as fsShim from 'node:fs';
import * as osShim from 'node:os';
import * as pathShim from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

// The project intentionally declares only a narrow subset of Node APIs. Keep
// the additional test-only types local, rather than changing ambient app types.
type Signal = 'SIGTERM' | 'SIGINT' | 'SIGHUP' | 'SIGKILL';
type Env = Record<string, string | undefined>;
type ChildProcess = { pid?: number; kill(signal: Signal): boolean; on(event: 'exit', cb: (code: number | null, signal: Signal | null) => void): void };
const { spawn } = childProcess as unknown as { spawn(command: string, args: string[], options: { cwd: string; env: Env; detached: boolean; stdio: 'ignore' }): ChildProcess };
const fs = fsShim as typeof fsShim & {
  mkdirSync(file: string, options?: { recursive: boolean }): void;
  copyFileSync(source: string, destination: string): void;
  writeFileSync(file: string, data: string, options: { mode: number }): void;
};
const os = osShim as typeof osShim & { constants: { signals: Record<Signal, number> } };
const path = pathShim as typeof pathShim & { basename(file: string): string };
const proc = (globalThis as unknown as { process: { env: Env; execPath: string; kill(pid: number, signal: Signal): void; platform: string; versions: { node: string } } }).process;

// Exercise the real CI entry point, with tiny offline Python/Vitest fixtures.
// Every run has its own markers; polling waits for readiness, not a guessed delay.
const project = fileURLToPath(new URL('../../', import.meta.url).href);
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until<T>(probe: () => T | undefined, what: string): Promise<T> {
  const deadline = performance.now() + 10_000;
  do {
    const result = probe();
    if (result !== undefined) return result;
    await pause(10);
  } while (performance.now() < deadline);
  throw Error(`Timed out waiting for ${what}`);
}
function alive(pid: number) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0] !== 'Z';
  } catch { return false; }
}
function kill(pid: number, signal: Signal = 'SIGKILL') {
  try { proc.kill(pid, signal); } catch (e) {
    if ((e as { code?: string }).code !== 'ESRCH') throw e;
  }
}
type Ready = { pid: number; workers: number[]; cache: string; venv: string };
type Exit = { code: number | null; signal: Signal | null };
type Run = { child: ChildProcess; exit?: Exit; id: string; ready?: Ready };
type Fixture = { root: string; runs: Run[] };
const fixtures: Fixture[] = [];

function fixture(): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-cancel-test-'));
  const f = { root, runs: [] as Run[] };
  fixtures.push(f);
  for (const name of ['scripts/ci/run.mjs', 'scripts/ci/browser-groups.mjs', 'scripts/world/osm-cache.mjs']) {
    const dest = path.join(root, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(project, name), dest);
  }
  fs.mkdirSync(path.join(root, 'output'));
  fs.writeFileSync(path.join(root, 'python'), `#!/bin/sh
if [ "$1" = "--version" ]; then echo 'Python 3.12.0'; exit 0; fi
mkdir -p "$4/bin"
printf '#!/bin/sh\\nexit 0\\n' > "$4/bin/python"
chmod +x "$4/bin/python"
`, { mode: 0o700 });
  const vitest = path.join(root, 'node_modules/vitest/vitest.mjs');
  fs.mkdirSync(path.dirname(vitest), { recursive: true });
  fs.writeFileSync(vitest, String.raw`
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
const id=process.env.TEST_ID,mode=process.env.TEST_MODE;
const cache=process.env.NODE_COMPILE_CACHE,venv=path.dirname(path.dirname(process.env.WORLD_PYTHON));
const signals=['SIGTERM','SIGINT','SIGHUP'];
for(const signal of signals)process.on(signal,()=>{
 fs.writeFileSync(id+'.received',JSON.stringify({signal,cache:fs.existsSync(cache),venv:fs.existsSync(venv)}));
});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const workers=[];
if(mode==='stubborn'){
 for(const detached of [false,true]){
  const ready=id+'-worker-'+workers.length;
  const worker=spawn(process.execPath,['-e',
   "const fs=require('node:fs');for(const s of ['SIGTERM','SIGINT','SIGHUP'])process.on(s,()=>{});fs.writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000);",ready
  ],{detached,stdio:'ignore'});
  workers.push(worker.pid);
  while(!fs.existsSync(ready))await pause(10);
 }
}
fs.writeFileSync(id+'.ready.tmp',JSON.stringify({pid:process.pid,workers,cache,venv}));
fs.renameSync(id+'.ready.tmp',id+'.ready');
while(mode==='stubborn'||mode==='wait'&&!fs.existsSync(id+'.go'))await pause(10);
const failed=mode==='fail';
const file=process.argv.find(a=>a.startsWith('--outputFile=')).split('=')[1];
fs.writeFileSync(file,JSON.stringify({testResults:[{assertionResults:[{fullName:'fixture check',status:failed?'failed':'passed',failureMessages:failed?['expected failure']:[]}]}]}));
process.exitCode=failed?1:0;
`);
  return f;
}
function start(f: Fixture, id: string, mode: string, extra: Record<string, string> = {}): Run {
  const env = { ...proc.env, CI_REUSE_DEPS: '1', VD_PYTHON: path.join(f.root, 'python'), TEST_ID: id, TEST_MODE: mode } as Env;
  for (const key of ['GITHUB_ACTIONS', 'NODE_COMPILE_CACHE', 'NODE_DISABLE_COMPILE_CACHE', 'NODE_V8_COVERAGE', 'NODE_OPTIONS']) delete env[key];
  const child = spawn(proc.execPath, ['scripts/ci/run.mjs', 'unit'], { cwd: f.root, env: { ...env, ...extra }, detached: true, stdio: 'ignore' });
  const run: Run = { child, id };
  child.on('exit', (code, signal) => { run.exit = { code, signal }; });
  f.runs.push(run);
  return run;
}
async function ready(f: Fixture, run: Run): Promise<Ready> {
  const file = path.join(f.root, run.id + '.ready');
  const result = await until(() => {
    if (run.exit) throw Error(`Fixture runner exited early: ${JSON.stringify(run.exit)}`);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as Ready : undefined;
  }, `${run.id} readiness`);
  run.ready = result;
  return result;
}
async function exited(run: Run) { return until(() => run.exit, `${run.id} exit`); }
function isCancelled(exit: Exit, signal: Signal) {
  expect(exit.signal === signal || exit.code === 128 + os.constants.signals[signal]).toBe(true);
}
function stopped(r: Ready) {
  expect([r.pid, ...r.workers].filter(alive), 'live child PIDs after wrapper exit').toEqual([]);
}
function markerLock(f: Fixture) {
  const lock = path.join(f.root, 'output/ci-venv.lock');
  fs.writeFileSync(lock, 'unrelated owner');
  return lock;
}
afterEach(async () => {
  // Even the deliberately failing baseline tests must not leave fixture processes.
  for (const f of fixtures.splice(0)) {
    for (const run of f.runs) {
      if (!run.exit && run.child.pid) kill(run.child.pid);
      let r = run.ready;
      if (!r) {
        try { r = JSON.parse(fs.readFileSync(path.join(f.root, run.id + '.ready'), 'utf8')) as Ready; } catch { /* not ready */ }
      }
      if (r) for (const pid of [r.pid, ...r.workers]) if (alive(pid)) kill(pid);
      for (let n = 0; n < 2; n++) {
        try {
          const pid = Number(fs.readFileSync(path.join(f.root, run.id + '-worker-' + n), 'utf8'));
          if (pid > 0 && alive(pid)) kill(pid);
        } catch { /* no worker marker */ }
      }
    }
    for (const run of f.runs) await exited(run);
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
const [major, minor] = proc.versions.node.split('.').map(Number);
const available = proc.platform === 'linux' && (major > 22 || major === 22 && minor >= 1);
describe.skipIf(!available)('CI cancellation cleanup (Linux, Node compile cache)', () => {
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    it(`removes only its own directories and stops children on ${signal}`, async () => {
      const f = fixture(), lock = markerLock(f), run = start(f, 'cancel', 'stubborn');
      const r = await ready(f, run);
      expect(fs.existsSync(r.cache)).toBe(true);
      expect(path.basename(r.venv)).toMatch(/^ci-venv-unit-/);
      expect(fs.existsSync(r.venv)).toBe(true);
      run.child.kill(signal);
      isCancelled(await exited(run), signal);
      expect(fs.existsSync(r.cache)).toBe(false);
      expect(fs.existsSync(r.venv)).toBe(false);
      expect(fs.readFileSync(lock, 'utf8')).toBe('unrelated owner');
      stopped(r);
      const seen = JSON.parse(fs.readFileSync(path.join(f.root, 'cancel.received'), 'utf8'));
      expect(seen).toEqual({ signal, cache: true, venv: true });
    }, 20_000);
  }
  it('forces stubborn descendants to stop when a second signal arrives during cleanup', async () => {
    const f = fixture(), run = start(f, 'twice', 'stubborn');
    const r = await ready(f, run);
    run.child.kill('SIGTERM');
    await until(() => {
      if (fs.existsSync(path.join(f.root, 'twice.received'))) return true;
      if (run.exit) throw Error('Wrapper exited before forwarding signal');
    }, 'forwarded signal');
    expect(run.child.kill('SIGINT')).toBe(true);
    isCancelled(await exited(run), 'SIGTERM');
    expect(fs.existsSync(r.cache)).toBe(false);
    expect(fs.existsSync(path.join(f.root, 'output/ci-venv.lock'))).toBe(false);
    expect(fs.existsSync(r.venv)).toBe(true); // shared venv is reusable, not owned temporary storage
    stopped(r);
  }, 20_000);
  for (const cancelShared of [false, true]) {
    it(`cancelling the ${cancelShared ? 'shared-venv' : 'private-venv'} run preserves its concurrent peer`, async () => {
      const f = fixture(), a = start(f, 'shared', cancelShared ? 'stubborn' : 'wait');
      const ar = await ready(f, a);
      const b = start(f, 'private', cancelShared ? 'wait' : 'stubborn');
      const br = await ready(f, b);
      expect(ar.cache).not.toBe(br.cache);
      expect(path.basename(ar.venv)).toBe('ci-venv');
      expect(path.basename(br.venv)).toMatch(/^ci-venv-unit-/);
      const cancelled = cancelShared ? a : b, cr = cancelShared ? ar : br;
      const peer = cancelShared ? b : a, pr = cancelShared ? br : ar;
      cancelled.child.kill('SIGTERM');
      isCancelled(await exited(cancelled), 'SIGTERM');
      expect(fs.existsSync(cr.cache)).toBe(false);
      if (!cancelShared) expect(fs.existsSync(cr.venv)).toBe(false);
      expect(fs.existsSync(pr.cache)).toBe(true);
      expect(fs.existsSync(pr.venv)).toBe(true);
      expect(alive(pr.pid)).toBe(true);
      const lock = path.join(f.root, 'output/ci-venv.lock');
      if (cancelShared) expect(fs.existsSync(lock)).toBe(false);
      else expect(fs.readFileSync(lock, 'utf8')).toBe(String(a.child.pid));
      stopped(cr);
      fs.writeFileSync(path.join(f.root, peer.id + '.go'), 'go');
      expect(await exited(peer)).toEqual({ code: 0, signal: null });
      expect(fs.existsSync(pr.cache)).toBe(false);
      expect(fs.existsSync(br.venv)).toBe(false);
      expect(fs.existsSync(ar.venv)).toBe(true);
      expect(fs.existsSync(lock)).toBe(false);
    }, 25_000);
  }
  it('leaves an explicitly supplied compile cache untouched on cancellation', async () => {
    const f = fixture(), cache = path.join(f.root, 'external-cache');
    fs.mkdirSync(cache); fs.writeFileSync(path.join(cache, 'keep'), 'keep');
    const run = start(f, 'external', 'stubborn', { NODE_COMPILE_CACHE: cache });
    const r = await ready(f, run);
    expect(r.cache).toBe(cache);
    run.child.kill('SIGTERM');
    isCancelled(await exited(run), 'SIGTERM');
    stopped(r);
    expect(fs.readFileSync(path.join(cache, 'keep'), 'utf8')).toBe('keep');
  }, 20_000);
  for (const mode of ['pass', 'fail']) {
    it(`preserves normal ${mode === 'pass' ? 'success' : 'failure'} and cleanup`, async () => {
      const f = fixture(), lock = markerLock(f), run = start(f, 'normal', mode);
      expect(await exited(run)).toEqual({ code: mode === 'pass' ? 0 : 1, signal: null });
      const r = JSON.parse(fs.readFileSync(path.join(f.root, 'normal.ready'), 'utf8')) as Ready;
      expect(fs.existsSync(r.cache)).toBe(false);
      expect(fs.existsSync(r.venv)).toBe(false);
      expect(fs.readFileSync(lock, 'utf8')).toBe('unrelated owner');
      const summary = JSON.parse(fs.readFileSync(path.join(f.root, 'output/ci/logs/unit/summary.json'), 'utf8'));
      expect(summary.counts.fail).toBe(mode === 'pass' ? 0 : 1);
    }, 20_000);
  }
});
