import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { worldAssetsPlugin } from '../../scripts/vite-world-assets.mjs';

export default defineConfig({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  plugins: [worldAssetsPlugin()],
  server: { host: '127.0.0.1', port: 4197, strictPort: true, open: false },
  cacheDir: 'node_modules/.vite-v04-iz',
});
