import { spawnSync as nodeSpawnSync } from 'node:child_process';
import { execPath } from 'node:process';
import { describe, expect, it } from 'vitest';
// @ts-expect-error CI browser grouping is plain Node ESM without a .d.ts file.
import * as browserGroupsModule from '../../scripts/ci/browser-groups.mjs';

type CiTest = { id: string; name: string; fullTitle: string; expected?: string; status?: string; results?: unknown[]; group?: string | null };
const { browserGroups, flattenBrowserReport, guardBrowserSelection, partitionBrowserTests } = browserGroupsModule as {
  browserGroups: Record<string, string>;
  flattenBrowserReport(suites: unknown): CiTest[];
  guardBrowserSelection(full: CiTest[], selected: CiTest[], job: string, groups?: Record<string, string>): CiTest[];
  partitionBrowserTests(tests: CiTest[], groups?: Record<string, string>): CiTest[];
};

const spawnSync = nodeSpawnSync as unknown as (
  file: string,
  args: string[],
  options: { encoding: 'utf8'; timeout?: number; maxBuffer?: number },
) => { status: number | null; stdout: string; stderr: string; error?: Error };

// Both inventory tests use the same static Playwright collection and one
// identical grep. Reuse actual CLI output for identical arguments only, with
// independent copies; different greps are still collected by Playwright.
const listings = new Map<string, CiTest[]>();
function playwrightList(extraArgs: string[] = []) {
  const key = JSON.stringify(extraArgs);
  const known = listings.get(key);
  if (known) return structuredClone(known);
  const result = spawnSync(execPath, [
    'node_modules/playwright/cli.js', 'test', '--config', 'playwright.ci.config.ts',
    '--list', ...extraArgs, '--reporter=json',
  ], { encoding: 'utf8', timeout: 90_000, maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(`playwright --list exited ${result.status}: ${result.stderr}`);
  const tests=flattenBrowserReport(JSON.parse(result.stdout).suites);
  listings.set(key,tests);
  return structuredClone(tests);
}

describe('CI browser test groups', () => {
  it('matches Playwright --grep full-title selection for every group', () => {
    const full = playwrightList();
    const partitioned = partitionBrowserTests(full);
    expect(full.length).toBeGreaterThan(0);
    for (const [job, pattern] of Object.entries(browserGroups)) {
      const selected = playwrightList(['--grep', pattern]);
      const expected = partitioned.filter(test => test.group === job).map(test => test.id).sort();
      expect(expected.length, `${job} owns tests`).toBeGreaterThan(0);
      expect(selected.map(test => test.id).sort(), job).toEqual(expected);
      expect(() => guardBrowserSelection(full, selected, job)).not.toThrow();
    }
  }, 120_000);

  it('preserves the sign split and prior cases, adding only short-hop, activated workshop, HFT and Sportzentrum cases without overlap', () => {
    // Freeze the previous selection rather than deriving it from the changed groups:
    // dropping a case or relaxing a pattern must fail this migration regression.
    const before = {
      browser: 'E1 cold start|E8 without WebGL2|E8 focus loss|E8 pause quality|M1 the touch UI|M5 the mobile profile|M7 R3 pause|touch multiline district banner|shows the models, switches near and far|keeps the LoD2 buildings and the game|starts without the buildings file|starts without the campus signs|settling ignores a short idle gap|settling waits for resident chunk IDs|shows the station near and far|starts without the station file|the Mensa switches between far and near|approved parody signs|missing sign data|loaded signs stop real car movement',
      'browser-weather': 'weather/time: real campus 15 states|weather/time phone: manual settings|weather/time: offline startup',
      'browser-eti': 'weather/time: new ETI near passage',
    };
    const full = playwrightList();
    const old = partitionBrowserTests(full, before);
    const next = partitionBrowserTests(full);
    const ids = (tests: CiTest[], group: string) => tests.filter(t => t.group === group).map(t => t.id).sort();
    expect(Object.keys(browserGroups).sort()).toEqual(['browser', 'browser-eti', 'browser-signs', 'browser-weather']);
    // One short-hop, two workshop, two HFT and four Sportzentrum profile cases are the only
    // added general browser cases; the previous selected inventory stays intact.
    const shortHop = playwrightList(['--grep', 'mobile repeated short fast travel respects the 250k rendered triangle limit']);
    const shortHopIds = shortHop.map(t => t.id);
    expect(shortHopIds.length).toBe(1);
    const workshopIds = playwrightList(['--grep','rennteam: near/far actual visible draw and budgets']).map(t=>t.id);
    expect(workshopIds).toHaveLength(2);
    const hftIds = playwrightList(['--grep','east-b008-hft: near/far actual visible draw and budgets']).map(t=>t.id);
    expect(hftIds).toHaveLength(2);
    const sportzentrumIds = playwrightList(['--grep','sportzentrum-(institute|hall): near/far actual visible draw and budgets']).map(t=>t.id);
    expect(sportzentrumIds).toHaveLength(4);
    expect(next.filter(t => t.group !== null).map(t => t.id).sort()).toEqual(
      [...old.filter(t => t.group !== null).map(t => t.id), ...shortHopIds, ...workshopIds, ...hftIds, ...sportzentrumIds].sort());
    expect(ids(next, 'browser-weather')).toEqual(ids(old, 'browser-weather'));
    expect(ids(next, 'browser-eti')).toEqual(ids(old, 'browser-eti'));
    const signs = playwrightList(['--grep', 'approved parody signs|missing sign data|loaded signs stop real car movement']);
    const signIds = signs.map(t => t.id).sort();
    const fkfzIds=playwrightList(['--grep','FKFZ actual kept LoD2 wall at east map']).map(t=>t.id);
    expect(fkfzIds).toHaveLength(2);
    expect(signIds.filter(id=>!fkfzIds.includes(id))).toHaveLength(6);
    expect(signIds).toHaveLength(8);
    expect(ids(next, 'browser-signs')).toEqual(signIds);
    expect(ids(next, 'browser')).toEqual([...ids(old, 'browser').filter(id => !signIds.includes(id)), ...shortHopIds, ...workshopIds, ...hftIds, ...sportzentrumIds].sort());
    expect(new Set(next.filter(t => t.group !== null).map(t => t.id)).size).toBe(next.filter(t => t.group !== null).length);
  }, 120_000);

  it('shows describe titles in reported names so profile tests differ', () => {
    const report = {
      suites: [{
        title: 'tests/e2e/parody-signs.spec.ts',
        suites: [
          {
            title: 'approved parody signs desktop',
            specs: [{
              id: 'spec-desktop',
              title: 'actual near/far draw, no glow and day/night views',
              tests: [{ projectId: 'project-1', projectName: 'chromium-swiftshader', expectedStatus: 'passed', status: 'expected', results: [] }],
            }],
          },
          {
            title: 'approved parody signs mobile',
            specs: [{
              id: 'spec-mobile',
              title: 'actual near/far draw, no glow and day/night views',
              tests: [{ projectId: 'project-1', projectName: 'chromium-swiftshader', expectedStatus: 'passed', status: 'expected', results: [] }],
            }],
          },
        ],
      }],
    };
    const tests = flattenBrowserReport(report.suites);
    expect(tests.map(test => test.name)).toEqual([
      'tests/e2e/parody-signs.spec.ts › approved parody signs desktop › actual near/far draw, no glow and day/night views',
      'tests/e2e/parody-signs.spec.ts › approved parody signs mobile › actual near/far draw, no glow and day/night views',
    ]);
    expect(tests[0].fullTitle).toBe('chromium-swiftshader tests/e2e/parody-signs.spec.ts approved parody signs desktop actual near/far draw, no glow and day/night views');
    expect(tests[0].name).not.toBe(tests[1].name);
  });

  const test = (id: string, title: string) => ({
    id,
    name: `tests/e2e/fixture.spec.ts › ${title}`,
    fullTitle: `chromium-swiftshader tests/e2e/fixture.spec.ts ${title}`,
    expected: 'passed',
    status: 'expected',
    results: [],
  });
  const ownedBySigns = test('signs-1', 'approved parody signs desktop actual near/far draw, no glow and day/night views');
  const anotherSign = test('signs-2', 'approved parody signs mobile actual near/far draw, no glow and day/night views');
  const ownedByWeather = test('weather-1', 'weather/time: real campus 15 states, no late shader links or external requests');

  it('fails when an owned case is dropped from the results', () => {
    expect(() => guardBrowserSelection([ownedBySigns, anotherSign, ownedByWeather], [anotherSign], 'browser-signs')).toThrow(/Selected browser case missing from results/);
  });

  it('fails when an extra case is selected', () => {
    expect(() => guardBrowserSelection([ownedBySigns, ownedByWeather], [ownedBySigns, ownedByWeather], 'browser-signs')).toThrow(/Unexpected browser case selected/);
  });

  it('fails when one title matches two groups', () => {
    const overlapping = test('overlap-1', 'approved parody signs weather/time phone: manual settings');
    expect(() => guardBrowserSelection([overlapping], [overlapping], 'browser-signs')).toThrow(/Overlapping browser partition/);
  });
});
