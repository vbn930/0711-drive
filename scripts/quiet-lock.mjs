/** The quiet lock of this computer and the check for other work during a measurement.
 * The lock is one file with "holder=" and "until=" lines; while it holds, other workers
 * start no build, test, browser or render. A run takes it, removes only its own, and
 * is invalid when Playwright, Vitest, Blender or a browser of someone else was at work.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MAX_HOLD_MS = 20 * 60_000;
/** An ordinary browser may stay open; above this share of one CPU core it counts as work. */
export const BUSY_CORES = 0.25;
export const quietLockFile = () => process.env.QUIET_LOCK ?? path.join(os.tmpdir(), '0711-quiet.lock');

const BROWSER = /^(chrome|msedge|firefox|headless_shell|chrome-headless-shell)\.exe$/i;
const AUTOMATED = /--(remote-debugging-pipe|remote-debugging-port|headless|enable-automation)|ms-playwright/i;
/** Wrappers of one run: climbing above them would claim the processes of other workers. */
const OWN_PARENT = /playwright|vitest|display-guard|trace-long-frames|npx|npm-cli|npm(\.cmd)?["' ]+(run|exec|test)/i;
/** heavy-run's waiting node process repeats the command it will start; only that process itself is ignored. */
const HEAVY_RUN_WRAPPER = /(?:^|[\s"'])"?(?:[^\s"']*[\\/])?heavy-run[\\/]run\.mjs(?=$|[\s"'])/i;

function read(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    const until = Date.parse(/^until=(.+)$/m.exec(text)?.[1]?.trim() ?? '');
    return { holder: /^holder=(.*)$/m.exec(text)?.[1]?.trim() ?? 'unknown', until: Number.isNaN(until) ? Infinity : until };
  } catch (error) {
    return error.code === 'ENOENT' ? null : { holder: 'unreadable lock', until: Infinity };
  }
}

/** Takes the lock, or joins the one this run's outer guard holds (QUIET_LOCK_TOKEN). */
export function takeQuietLock({ file = quietLockFile(), now = Date.now(), holdMs = MAX_HOLD_MS, token = process.env.QUIET_LOCK_TOKEN } = {}) {
  const held = read(file);
  if (token && held && held.holder.endsWith(token) && held.until > now) {
    return { ok: true, owner: false, file, token, until: held.until };
  }
  if (held && held.until > now) {
    const until = held.until === Infinity ? 'until it is removed' : `until ${new Date(held.until).toISOString()}`;
    return { ok: false, file, reason: `quiet lock is held by ${held.holder} ${until}` };
  }
  const own = `${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
  const until = now + Math.min(holdMs, MAX_HOLD_MS);
  if (held) fs.rmSync(file, { force: true }); // expired
  try {
    fs.writeFileSync(file, `holder=display-guard ${own}\nuntil=${new Date(until).toISOString()}\n`, { flag: 'wx' });
  } catch (error) {
    return { ok: false, file, reason: `quiet lock could not be taken: ${error.code}` };
  }
  return { ok: true, owner: true, file, token: own, until };
}

/** Reasons why the lock did not protect the whole run. */
export function checkQuietLock(lock, now = Date.now()) {
  if (!lock.ok) return [lock.reason];
  const held = read(lock.file);
  if (!held || !held.holder.endsWith(lock.token)) return ['the quiet lock was removed or replaced during the run'];
  return now >= lock.until ? ['the run lasted longer than its quiet lock'] : [];
}

export function releaseQuietLock(lock) {
  if (lock.ok && lock.owner && read(lock.file)?.holder.endsWith(lock.token)) fs.rmSync(lock.file, { force: true });
}

/** `samples` are process lists {unixTimeMs, list:[{pid, parent, name, cmd, cpuMs}]}; `self` is the measuring process. */
export function findOverlaps(samples, self) {
  const own = new Set(), found = new Map(), before = new Map();
  let previous;
  for (const sample of samples) {
    const byPid = new Map(sample.list.map((p) => [p.pid, p]));
    let root = self;
    for (let p = byPid.get(byPid.get(root)?.parent); p && OWN_PARENT.test(p.cmd ?? ''); p = byPid.get(p.parent)) {
      root = p.pid;
    }
    const chain = (p) => {
      const list = [];
      for (let q = p; q && !list.includes(q); q = byPid.get(q.parent)) list.push(q);
      return list;
    };
    own.add(root);
    let idleCpuMs = 0;
    const idle = [];
    for (const p of sample.list) {
      const up = chain(p);
      if (own.has(p.pid) || up.some((q) => own.has(q.pid) || own.has(q.parent))) { own.add(p.pid); continue; }
      const cmd = p.cmd ?? '';
      if (/^node/i.test(p.name) && HEAVY_RUN_WRAPPER.test(cmd)) continue;
      let kind;
      if (/^blender/i.test(p.name)) kind = 'blender';
      else if (/^node/i.test(p.name) && /vitest/i.test(cmd)) kind = 'vitest';
      else if (/^node/i.test(p.name) && /playwright.*\btest\b/i.test(cmd)) kind = 'playwright';
      else if (BROWSER.test(p.name)) {
        if (/headless/i.test(p.name) || up.some((q) => BROWSER.test(q.name) && AUTOMATED.test(q.cmd ?? ''))) kind = 'automated browser';
        else {
          idle.push(p);
          if (before.has(p.pid)) idleCpuMs += Math.max(0, p.cpuMs - before.get(p.pid));
        }
      }
      if (kind) add(kind, p);
    }
    const wall = previous === undefined ? 0 : sample.unixTimeMs - previous;
    const cores = wall > 0 ? idleCpuMs / wall : 0;
    for (const p of idle) add('open browser', p, cores);
    previous = sample.unixTimeMs;
    for (const p of sample.list) before.set(p.pid, p.cpuMs);
    function add(kind, p, cores = 0) {
      const key = kind === 'open browser' ? kind : `${kind} ${p.pid}`;
      const row = found.get(key) ?? { kind, pid: p.pid, name: p.name, firstUnixMs: sample.unixTimeMs, maxCores: 0, invalid: kind !== 'open browser' };
      row.lastUnixMs = sample.unixTimeMs;
      row.maxCores = Math.max(row.maxCores, Math.round(cores * 100) / 100);
      row.invalid ||= row.maxCores > BUSY_CORES;
      found.set(key, row);
    }
  }
  return [...found.values()];
}

export function evaluateQuietEvidence(samples, self, lockProblems) {
  const overlaps = findOverlaps(samples, self);
  const reasons = [...lockProblems];
  if (samples.length === 0) reasons.push('missing evidence: the process list was never read');
  const kinds = [...new Set(overlaps.filter((o) => o.invalid).map((o) => o.kind))];
  if (kinds.length) reasons.push(`other work overlapped the run: ${kinds.join(', ')}`);
  return { valid: reasons.length === 0, reasons, samples: samples.length, overlaps };
}
