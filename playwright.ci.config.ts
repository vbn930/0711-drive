import config from './playwright.config';
import { defineConfig } from '@playwright/test';

export default defineConfig({
  ...config,
  projects: [{
    name: 'chromium-swiftshader',
    use: {
      browserName: 'chromium',
      launchOptions: {
        executablePath: process.env.CI_CHROMIUM_PATH,
        args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'],
      },
    },
  }],
});
