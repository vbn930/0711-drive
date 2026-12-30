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

function playwrightList(extraArgs: string[] = []) {
  const result = spawnSync(execPath, [
    'node_modules/playwright/cli.js', 'test', '--config', 'playwright.ci.config.ts',
    '--list', ...extraArgs, '--reporter=json',
  ], { encoding: 'utf8', timeout: 90_000, maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(`playwright --list exited ${result.status}: ${result.stderr}`);
  return flattenBrowserReport(JSON.parse(result.stdout).suites);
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
  const ownedByBrowser = test('browser-1', 'approved parody signs desktop actual near/far draw, no glow and day/night views');
  const anotherBrowser = test('browser-2', 'approved parody signs mobile actual near/far draw, no glow and day/night views');
  const ownedByWeather = test('weather-1', 'weather/time: real campus 15 states, no late shader links or external requests');

  it('fails when an owned case is dropped from the results', () => {
    expect(() => guardBrowserSelection([ownedByBrowser, anotherBrowser, ownedByWeather], [anotherBrowser], 'browser')).toThrow(/Selected browser case missing from results/);
  });

  it('fails when an extra case is selected', () => {
    expect(() => guardBrowserSelection([ownedByBrowser, ownedByWeather], [ownedByBrowser, ownedByWeather], 'browser')).toThrow(/Unexpected browser case selected/);
  });

  it('fails when one title matches two groups', () => {
    const overlapping = test('overlap-1', 'approved parody signs weather/time phone: manual settings');
    expect(() => guardBrowserSelection([overlapping], [overlapping], 'browser')).toThrow(/Overlapping browser partition/);
  });
});
