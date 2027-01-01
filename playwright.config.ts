import { defineConfig } from '@playwright/test';

/** Tests run against the production build on their own port; run `npm run build` first. */
const baseURL = 'http://127.0.0.1:4175';

const launchOptions = { args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'] };

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 180_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL,
    viewport: { width: 1280, height: 720 },
    headless: true,
    trace: 'off',
    launchOptions,
  },
  projects: [
    { name: 'chrome', use: { channel: 'chrome' } },
    // Edge runs the desktop smoke cases only.
    { name: 'msedge', use: { channel: 'msedge' }, grep: /@smoke/ },
  ],
  webServer: {
    command: 'npm run preview -- --host 127.0.0.1 --port 4175 --strictPort',
    url: baseURL,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
