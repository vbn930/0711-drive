// Frame time measurements on this computer are protected by one lock file with the lines
// "holder=..." and "until=<time>". While it holds, the kit starts no build, test, server or browser.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const quietLock = () => process.env.QUIET_LOCK ?? path.join(os.tmpdir(), '0711-quiet.lock');

/** The time until which the computer must stay quiet, or null. A lock without a readable time holds until it is removed. */
export function quietUntil(file = quietLock(), now = Date.now()) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; return Infinity; }
  const until = Date.parse(/^until=(.+)$/m.exec(text)?.[1]?.trim() ?? '');
  if (Number.isNaN(until)) return Infinity;
  return until > now ? until : null;
}

let told = false;
/** Waits while the lock holds. Called before every start of a process, and before every building. */
export async function waitForQuiet({ file = quietLock(), every = 3000 } = {}) {
  for (let until; (until = quietUntil(file)) !== null;) {
    if (!told) console.log(`Waiting: a measurement holds the quiet lock ${until === Infinity ? 'until it is removed' : `until ${new Date(until).toLocaleTimeString()} at the latest`}.`);
    told = true;
    await new Promise((r) => setTimeout(r, every));
  }
  told = false;
}
