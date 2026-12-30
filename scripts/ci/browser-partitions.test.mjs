import test from 'node:test';
import assert from 'node:assert/strict';
import { flattenBrowserSuites } from './browser-partitions.mjs';

const spec = (id, title) => ({ id, title, tests: [{ projectId: 'chromium-swiftshader', projectName: 'chromium-swiftshader', expectedStatus: 'passed', status: 'expected', results: [] }] });
const leaf = (profile) => ({ title: `approved parody signs ${profile}`, specs: [spec(profile, 'actual near/far draw, no glow and day/night views')] });

test('matches ancestor describe titles without changing test identity or display name', () => {
  const frozen = [ { title: 'parody-signs.spec.ts', specs: [spec('missing', 'missing sign data')], suites: ['desktop', 'mobile'].map(leaf) } ];
  const rows = flattenBrowserSuites(frozen);
  assert.deepEqual(rows.filter(t => /approved parody signs/.test(t.fullTitle)).map(t => t.id), ['desktop:chromium-swiftshader', 'mobile:chromium-swiftshader']);
  assert.deepEqual(rows.map(t => t.name), ['missing sign data', 'actual near/far draw, no glow and day/night views', 'actual near/far draw, no glow and day/night views']);
  assert.deepEqual(rows.map(t => [t.expected, t.status, t.results]), Array(3).fill(['passed','expected',[]]));
});

test('does not accidentally assign nested weather or unselected cases to general', () => {
  const rows = flattenBrowserSuites([{ title: 'weather.spec.ts', suites: [{ title: 'suite', specs: [spec('one', 'weather/time: real campus 15 states'), spec('two','unselected test')] }] }]);
  assert.deepEqual(rows.filter(t => /weather\/time: real campus 15 states/.test(t.fullTitle)).map(t => t.id), ['one:chromium-swiftshader']);
  assert.equal(rows.filter(t => /approved parody signs/.test(t.fullTitle)).length, 0);
});
