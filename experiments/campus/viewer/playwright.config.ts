import fs from 'node:fs';
import { defineConfig, devices, webkit } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL || 'http://127.0.0.1:4180';
const hasWebkitBinary = (() => {
  try {
    return fs.existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 120_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL,
    headless: true,
    trace: 'off',
  },
  projects: [
    {
      name: 'desktop-chrome',
      use: {
        channel: 'chrome',
        viewport: { width: 1920, height: 1080 },
        deviceScaleFactor: 1,
        launchOptions: {
          args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'],
        },
      },
    },
    {
      name: 'mobile-emulated',
      use: {
        channel: 'chrome',
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36',
        launchOptions: {
          args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'],
        },
      },
    },
    ...(hasWebkitBinary
      ? [
          {
            name: 'iphone-14-webkit',
            use: {
              ...devices['iPhone 14'],
              browserName: 'webkit' as const,
            },
          },
        ]
      : []),
  ],
  webServer: process.env.E2E_NO_SERVER
    ? undefined
    : {
        command: 'npm.cmd run preview',
        url: baseURL,
        reuseExistingServer: true,
        timeout: 30_000,
      },
});
