/** The e2e `test` with a `displayGuard` fixture: a test that asks for it fails as
 * an invalid measurement unless the display was on, the PC awake and this computer
 * quiet throughout. */
import { startDisplayGuard } from '../../scripts/display-guard.mjs';
import { test as base } from './helpers.ts';

export const test = base.extend<{ displayGuard: void }>({
  displayGuard: async ({}, use) => {
    const guard = await startDisplayGuard();
    const check = async () => {
      const evidence = await guard.stop();
      console.log(`DISPLAY ${JSON.stringify(evidence)}`);
      if (!evidence.valid) throw new Error(`INVALID MEASUREMENT: ${evidence.reasons.join('; ')}`);
    };
    if (guard.displayOn) await use();
    await check();
  },
});
