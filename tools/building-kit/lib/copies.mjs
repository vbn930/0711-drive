// Fixed copies of other branches: a commit is unpacked into the ignored folder .copies, so that nobody's checkout is read while they edit it.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { KIT, REPO } from './config.mjs';

export const COPIES = path.join(KIT, '.copies');
const git = (...args) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Deletes one copy. The link to node_modules goes first, so that nothing behind it is touched. */
export function removeCopy(name, base = COPIES) {
  const dir = path.join(base, name);
  if (path.dirname(dir) !== path.resolve(base) || !fs.existsSync(dir)) throw new Error(`No copy "${name}"`);
  const link = path.join(dir, 'node_modules');
  if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(link);
  fs.rmSync(dir, { recursive: true });
}

/** Unpacks the commit behind `ref` for building `id` and points roots.local.json at it. Older copies of the building are removed. */
export function makeCopy(id, ref, { base = COPIES, rootsFile = path.join(KIT, 'roots.local.json') } = {}) {
  let commit;
  try { commit = git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`); } catch { throw new Error(`"${ref}" is not a branch or commit of this repository`); }
  const name = `${id}-${commit.slice(0, 10)}`, dir = path.join(base, name);
  if (!fs.existsSync(dir)) {
    // Unpacked under another name first: a copy that was interrupted is never taken for a finished one.
    const part = path.join(base, `${name}.part`);
    if (fs.existsSync(part)) removeCopy(`${name}.part`, base);
    fs.mkdirSync(part, { recursive: true });
    git('archive', '--format=tar', `--output=${path.join(part, 'copy.tar')}`, commit);
    execFileSync('tar', ['-xf', 'copy.tar'], { cwd: part });
    fs.rmSync(path.join(part, 'copy.tar'));
    fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(part, 'node_modules'), 'junction');
    fs.renameSync(part, dir);
  }
  const roots = fs.existsSync(rootsFile) ? JSON.parse(fs.readFileSync(rootsFile, 'utf8')) : {};
  roots[id] = path.relative(REPO, dir).replaceAll('\\', '/');
  fs.writeFileSync(rootsFile, `${JSON.stringify(roots, null, 2)}\n`);
  for (const old of fs.readdirSync(base)) if (old !== name && old.replace(/-[0-9a-f]{10}(\.part)?$/, '') === id) removeCopy(old, base);
  return { name, dir, commit };
}
