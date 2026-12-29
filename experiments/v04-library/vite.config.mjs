import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { worldAssetsPlugin } from '../../scripts/vite-world-assets.mjs';

// Standalone comparison page for the Universitätsbibliothek trial.
export default defineConfig({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  plugins: [worldAssetsPlugin()],
  server: { host: '127.0.0.1', port: 4192, strictPort: true, open: false },
  cacheDir: 'node_modules/.vite-v04-library',
});
