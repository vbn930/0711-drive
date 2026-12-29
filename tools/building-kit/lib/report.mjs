// Writes one short report per building.
const cell = (s) => String(s).replaceAll('|', '/').replaceAll('\n', ' ');
export function summary(checks) {
  const of = (result) => checks.filter((c) => c.result === result);
  for (const c of checks) if (!['pass', 'fail', 'not checked', 'accepted', 'info'].includes(c.result)) throw new Error(`Unknown check result: ${c.result}`);
  const failed = of('fail'), open = of('not checked'), accepted = of('accepted');
  return { failed, open, accepted, passed: of('pass'), verdict: failed.length ? 'FAIL' : open.length || accepted.length || !of('pass').length ? 'INCOMPLETE' : 'PASS' };
}
export const label = (c) => `${c.lod ? `${c.lod}: ` : ''}${c.name}`;
export function reportText(config, checks, shots) {
  const s = summary(checks), hidden = shots.filter((n) => !n.neighbours).map((n) => n.name), low = shots.filter((n) => n.cameraAboveGround !== null && n.cameraAboveGround < 0.5).map((n) => n.name);
  const lines = [`# ${config.name}: ${s.verdict}`, '', `${s.passed.length} passed, ${s.failed.length} failed, ${s.accepted.length} differences accepted with a reason, ${s.open.length} not checked.`, '', '## Open points', ''];
  for (const c of s.failed) lines.push(`- Failed: ${label(c)}. ${c.detail}`);
  for (const c of s.accepted) lines.push(`- Accepted, not passed: ${label(c)}. ${c.detail}`);
  for (const c of s.open) lines.push(`- Not checked: ${label(c)}. ${c.detail}`);
  if (low.length) lines.push(`- Camera less than 0.5 m above the ground: ${low.join(', ')}.`);
  lines.push(`- ${shots.length ? `${shots.length} pictures were taken. Nobody has judged them yet: open pictures.html and look at each at full size.` : 'No pictures were taken in this run.'}`);
  if (hidden.length) lines.push(`- Neighbours hidden because they stand in the way: ${hidden.join(', ')}.`);
  lines.push('', '## All checks', '', '| Check | Result | Measured |', '| --- | --- | --- |', ...checks.map((c) => `| ${cell(label(c))} | ${c.result} | ${cell(c.detail)} |`), '');
  return lines.join('\n');
}
