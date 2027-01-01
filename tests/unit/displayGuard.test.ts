import { describe, expect, it } from 'vitest';
// @ts-expect-error The dependency-free Node .mjs helper is tested directly.
import { evaluateDisplayEvidence } from '../../scripts/display-guard.mjs';

type Row = Record<string, unknown>;
const good = (): Row[] => [
  { type: 'display', unixTimeMs: 1000, state: 1 },
  { type: 'ready', unixTimeMs: 1010, held: true, registerError: 0, state: 1, locked: false },
  { type: 'beat', unixTimeMs: 2010, state: 1, locked: false },
  { type: 'beat', unixTimeMs: 3010, state: 1, locked: false },
  { type: 'released', unixTimeMs: 3500, state: 1 },
  { type: 'events', ok: true, events: [] },
];
const reasons = (rows: Row[], stop = 3400): string => {
  const result = evaluateDisplayEvidence(rows, stop);
  expect(result.valid).toBe(result.reasons.length === 0);
  return result.reasons.join('; ');
};

describe('display evidence', () => {
  it('accepts a run with the display on and complete evidence', () => {
    expect(reasons(good())).toBe('');
  });
  it('rejects a display that was off at the start or went off briefly', () => {
    const start = good(); start[1].state = 0;
    expect(reasons(start)).toContain('display was off');
    const brief = good();
    brief.splice(3, 0, { type: 'display', unixTimeMs: 2300, state: 0 }, { type: 'display', unixTimeMs: 2400, state: 1 });
    expect(reasons(brief)).toContain('display was off');
  });
  it('rejects a standby event', () => {
    const rows = good(); rows[5].events = [{ id: 506, unixTimeMs: 2500 }];
    expect(reasons(rows)).toContain('standby');
  });
  it('ignores a wake-up that ended before the guard was ready', () => {
    const rows = good(); rows[5].events = [{ id: 507, unixTimeMs: 900 }];
    expect(reasons(rows)).toBe('');
  });
  it('rejects missing evidence of every kind', () => {
    expect(reasons([])).toContain('did not start');
    for (const type of ['ready', 'released', 'events']) expect(reasons(good().filter((r) => r.type !== type))).toContain('missing evidence');
    const log = good(); log[5].ok = false;
    expect(reasons(log)).toContain('standby events could not be read');
    const unknown = good(); unknown[2].state = -1;
    expect(reasons(unknown)).toContain('unknown display state');
    const refused = good(); refused[1].held = false;
    expect(reasons(refused)).toContain('refused');
  });
  it('rejects a silence in the evidence, also just before the stop request', () => {
    const gap = good(); gap[4].unixTimeMs = 9000;
    expect(reasons(gap)).toContain('no display state for');
    expect(reasons(good().filter((r) => r.type !== 'released'), 60_000)).toContain('no display state for');
  });
});
