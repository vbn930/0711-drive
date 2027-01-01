import fs from 'node:fs';
import path from 'node:path';
import { expect, test as base, type CDPSession, type Locator, type Page } from '@playwright/test';

export const ORIGIN = 'http://127.0.0.1:4175';
export const OUT_DIR = path.resolve('output/playwright');
fs.mkdirSync(OUT_DIR, { recursive: true });

export const shot = (page: Page, name: string) => page.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });

/** Collects console errors, page errors, failed or 4xx/5xx requests and any external request. */
export async function guard(page: Page): Promise<string[]> {
  const problems: string[] = [];
  const local = (url: string) => new URL(url).origin === ORIGIN || url.startsWith('data:') || url.startsWith('blob:');
  page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('request', (r) => !local(r.url()) && problems.push(`external request: ${r.url()}`));
  page.on('response', (r) => r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`));
  page.on('requestfailed', (r) => {
    // The streamer aborts fetches for chunks the car has already left.
    const reason = r.failure()?.errorText;
    if (reason !== 'net::ERR_ABORTED') problems.push(`request failed: ${r.url()} ${reason}`);
  });
  // Passive checks preserve the browser HTTP cache for transfer measurements.
  return problems;
}

export const test = base.extend<{ problems: string[] }>({
  problems: [
    async ({ page }, use) => {
      const problems = await guard(page);
      await use(problems);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

/** Runs `fn` with the game's localhost test hook. */
export function hook<T, A = undefined>(page: Page, fn: (game: any, arg: A) => T, arg?: A): Promise<Awaited<T>> {
  return page.evaluate(
    ([source, value]) => new Function('game', 'arg', `return (${source})(game, arg)`)((window as any).__VAIHINGEN_TEST__, value),
    [fn.toString(), arg] as const,
  ) as Promise<Awaited<T>>;
}

export const state = (page: Page) => hook(page, (g) => g.getState());
export const stats = (page: Page) => hook(page, (g) => g.getRenderStats());

export async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as any).__VAIHINGEN_TEST__), undefined, { timeout: 20_000 });
  await hook(page, (g) => g.ready);
}

export async function teleport(page: Page, x: number, z: number, heading: number): Promise<void> {
  await hook(page, (g, p) => g.teleport(p.x, p.z, p.heading), { x, z, heading });
  await page.waitForTimeout(100);
}

/** Waits until chunk streaming has stopped changing what is resident. */
export async function settle(page: Page): Promise<any> {
  const settled = await page.waitForFunction((quiet) => {
    const s = (window as any).__VAIHINGEN_TEST__.getRenderStats();
    const resident = s.chunkIds.join();
    if (s.pending !== 0 || resident !== quiet.resident) quiet.frames = 0;
    quiet.resident = resident;
    return s.pending === 0 && ++quiet.frames >= 5 ? s : false;
  }, { frames: 0, resident: '' }, { polling: 'raf' });
  try {
    const s = await settled.jsonValue();
    expect(s.chunksFailed).toBe(0);
    return s;
  } finally {
    await settled.dispose();
  }
}

export const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export interface FollowOptions {
  speed: number;
  done: (s: any) => boolean;
  timeoutMs?: number;
  onState?: (s: any) => void | Promise<void>;
}

/**
 * Drives with real keyboard events. `path` is either a polyline to track (with a
 * lookahead) or, with `waypoints`, a list of points to reach in turn.
 */
export async function follow(
  page: Page,
  points: [number, number][],
  { speed, done, timeoutMs = 60_000, onState }: FollowOptions,
  mode: 'track' | 'waypoints' = 'track',
): Promise<void> {
  const held = new Set<string>();
  const set = async (code: string, want: boolean) => {
    if (held.has(code) === want) return;
    if (want) held.add(code), await page.keyboard.down(code);
    else held.delete(code), await page.keyboard.up(code);
  };
  const pending = [...points];
  const started = Date.now();
  try {
    for (;;) {
      const s = await state(page);
      await onState?.(s);
      if (done(s)) return;
      if (Date.now() - started > timeoutMs) throw new Error(`follow timed out at x=${s.x} z=${s.z}`);
      let target: [number, number];
      if (mode === 'waypoints') {
        while (pending.length > 1 && Math.hypot(pending[0][0] - s.x, pending[0][1] - s.z) < 3) pending.shift();
        target = pending[0];
      } else {
        target = lookahead(points, s.x, s.z, 8);
      }
      const error = wrap(Math.atan2(target[0] - s.x, target[1] - s.z) - s.heading);
      await set('KeyA', error > 0.045);
      await set('KeyD', error < -0.045);
      await set('KeyW', s.vLong < speed - 0.3);
      await set('KeyS', s.vLong > speed + 1.2);
      await page.waitForTimeout(40);
    }
  } finally {
    for (const code of [...held]) await set(code, false);
  }
}

/** The point `ahead` metres further along a closed or open polyline than the nearest one. */
function lookahead(points: [number, number][], x: number, z: number, ahead: number): [number, number] {
  let best = Infinity;
  let at = 0;
  let along = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const [ax, az] = points[i];
    const [bx, bz] = points[i + 1];
    const len = Math.hypot(bx - ax, bz - az) || 1e-6;
    const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / (len * len)));
    const d = Math.hypot(x - ax - (bx - ax) * t, z - az - (bz - az) * t);
    if (d < best) {
      best = d;
      at = i;
      along = t * len;
    }
  }
  let remaining = along + ahead;
  for (let n = 0; n < points.length * 2; n++) {
    const i = (at + n) % (points.length - 1);
    const [ax, az] = points[i];
    const [bx, bz] = points[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    if (remaining <= len && len > 0) return [ax + ((bx - ax) * remaining) / len, az + ((bz - az) * remaining) / len];
    remaining -= len;
  }
  return points[points.length - 1];
}

export interface TouchPoint {
  x: number;
  y: number;
  id: number;
}

export async function centre(locator: Locator, id: number): Promise<TouchPoint> {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, id };
}

/** Real multi-finger input; synthetic tap() cannot hold two controls. */
export async function touchSession(page: Page) {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: TouchPoint[] = []) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  return {
    start: (...points: TouchPoint[]) => send('touchStart', points),
    move: (...points: TouchPoint[]) => send('touchMove', points),
    end: () => send('touchEnd'),
  };
}
