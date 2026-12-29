import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { worldAssetsPlugin } from '../../scripts/vite-world-assets.mjs';

// Standalone comparison page for the v0.4 building generator trial.
// Uses port 4192 so it does not collide with v04-buildings (4191).
export default defineConfig({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  plugins: [worldAssetsPlugin()],
  server: { host: '127.0.0.1', port: 4192, strictPort: true, open: false },
  cacheDir: 'node_modules/.vite-v04-generator',
});
