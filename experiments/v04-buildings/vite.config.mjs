import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { worldAssetsPlugin } from '../../scripts/vite-world-assets.mjs';

// Standalone comparison page. The repository root is served so the page can use the game's own world code and data.
export default defineConfig({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  plugins: [worldAssetsPlugin()],
  server: { host: '127.0.0.1', port: 4191, strictPort: true, open: false },
  cacheDir: 'node_modules/.vite-v04',
});
