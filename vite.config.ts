import { defineConfig } from 'vite';
import { worldAssetsPlugin } from './scripts/vite-world-assets.mjs';
import { worldPlacementPlugin } from './scripts/world-placement/vite.mjs';

export default defineConfig({
  base: './',
  plugins: [worldPlacementPlugin(), worldAssetsPlugin()],
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
        },
      },
    },
  },
});
