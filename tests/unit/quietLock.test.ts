import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error The dependency-free Node .mjs helper is tested directly.
import { checkQuietLock, evaluateQuietEvidence, releaseQuietLock, takeQuietLock } from '../../scripts/quiet-lock.mjs';

let dir: string;
let file: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quiet-')); file = path.join(dir, 'lock'); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const NOW = Date.parse('2026-12-29T12:00:00Z');
const other = (until: string) => fs.writeFileSync(file, `holder=kit\nuntil=${until}\n`);
const take = (extra = {}) => takeQuietLock({ file, now: NOW, token: undefined, ...extra });

describe('quiet lock', () => {
  it('refuses a valid or unreadable lock of someone else and leaves it alone', () => {
    for (const until of ['2026-12-29T12:05:00Z', 'soon']) {
      other(until);
      const lock = take();
      expect(lock.ok).toBe(false);
      expect(lock.reason).toContain('held by kit');
      releaseQuietLock(lock);
      expect(fs.readFileSync(file, 'utf8')).toContain('holder=kit');
    }
  });
  it('takes a free or expired lock for at most 20 minutes and removes it', () => {
    other('2026-12-29T11:00:00Z');
    const lock = take({ holdMs: 3_600_000 });
    expect(lock.ok && lock.until).toBe(NOW + 20 * 60_000);
    expect(checkQuietLock(lock, NOW + 1000)).toEqual([]);
    expect(checkQuietLock(lock, lock.until)).toEqual(['the run lasted longer than its quiet lock']);
    releaseQuietLock(lock);
    expect(fs.existsSync(file)).toBe(false);
  });
  it('lets a guard inside the run join the lock without removing it', () => {
    const outer = take();
    const inner = take({ token: outer.token });
    expect(inner.ok).toBe(true);
    releaseQuietLock(inner);
    expect(fs.existsSync(file)).toBe(true);
    releaseQuietLock(outer);
  });
  it('notices a lock that was replaced during the run and keeps the new one', () => {
    const lock = take();
    other('2026-12-29T12:05:00Z');
    expect(checkQuietLock(lock, NOW)[0]).toContain('removed or replaced');
    releaseQuietLock(lock);
    expect(fs.existsSync(file)).toBe(true);
  });
});

describe('overlapping processes', () => {
  const p = (pid: number, parent: number, name: string, cmd = '', cpuMs = 0) => ({ pid, parent, name, cmd, cpuMs });
  const own = [
    p(10, 1, 'node.exe', 'npx playwright test'), p(11, 10, 'node.exe', 'playwright/lib/worker.js'),
    p(12, 11, 'msedge.exe', 'msedge --remote-debugging-pipe'), p(13, 12, 'msedge.exe', '--type=gpu-process'),
    p(14, 10, 'cmd.exe', 'npm run preview'), p(15, 14, 'node.exe', 'vite preview'),
  ];
  const run = (extra: ReturnType<typeof p>[], later = extra) =>
    evaluateQuietEvidence([{ unixTimeMs: 0, list: [...own, ...extra] }, { unixTimeMs: 3000, list: [...own, ...later] }], 11, []);

  it('accepts its own runner, worker, server and browser, and an idle open browser', () => {
    const result = run([p(50, 2, 'chrome.exe', 'chrome.exe', 1000), p(60, 3, 'node.exe', 'vite --config other')],
      [p(50, 2, 'chrome.exe', 'chrome.exe', 1100)]);
    expect(result.reasons).toEqual([]);
    expect(result.overlaps).toEqual([expect.objectContaining({ kind: 'open browser', invalid: false })]);
  });
  it.each([
    ['playwright', [p(70, 3, 'node.exe', 'node playwright/cli.js test')]],
    ['vitest', [p(71, 3, 'node.exe', 'node node_modules/vitest/vitest.mjs run')]],
    ['blender', [p(72, 3, 'blender.exe', 'blender -b')]],
    ['automated browser', [p(73, 3, 'chrome.exe', 'chrome --headless'), p(74, 73, 'chrome.exe', '--type=renderer')]],
  ])('rejects a run that overlapped %s of someone else', (kind, extra) => {
    const result = run(extra);
    expect(result.valid).toBe(false);
    expect(result.reasons.join()).toContain(kind);
  });
  it('rejects a busy open browser', () => {
    expect(run([p(50, 2, 'chrome.exe', '', 1000)], [p(50, 2, 'chrome.exe', '', 2500)]).reasons.join()).toContain('open browser');
  });
  it('ignores a heavy-run wrapper that only waits with a test name in its command line', () => {
    for (const script of [
      'C:/work/skills/heavy-run/run.mjs',
      'C:\\work\\skills\\heavy-run\\run.mjs',
    ]) {
      const wrapper = p(80, 3, 'node.exe', `node ${script} -- npx vitest tests/unit/example.test.ts`);
      const result = run([wrapper]);
      expect(result.reasons, script).toEqual([]);
      expect(result.overlaps, script).toEqual([]);
    }
  });
  it.each([
    ['vitest', 'node C:/work/skills/heavy-run/run.mjs -- npx vitest tests/unit/example.test.ts',
      p(81, 80, 'node.exe', 'node node_modules/vitest/vitest.mjs run')],
    ['playwright', 'node C:\\work\\skills\\heavy-run\\run.mjs -- npx playwright test',
      p(81, 80, 'node.exe', 'node playwright/cli.js test')],
  ])('never ignores the real %s child started by a heavy-run wrapper', (kind, wrapperCmd, child) => {
    const wrapper = p(80, 3, 'node.exe', wrapperCmd);
    const result = run([wrapper, child]);
    expect(result.valid).toBe(false);
    expect(result.reasons.join()).toContain(kind);
    expect(result.overlaps).toEqual([expect.objectContaining({ kind, pid: 81, invalid: true })]);
  });
  it('rejects missing evidence and passes lock problems on', () => {
    expect(evaluateQuietEvidence([], 11, ['lock gone']).reasons).toEqual(['lock gone', expect.stringContaining('never read')]);
  });
});
