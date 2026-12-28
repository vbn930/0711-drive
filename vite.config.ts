import { defineConfig } from 'vite';
import { worldAssetsPlugin } from './scripts/vite-world-assets.mjs';

export default defineConfig({
  base: './',
  plugins: [worldAssetsPlugin()],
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
