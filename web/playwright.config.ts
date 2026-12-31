import path from 'node:path';

import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests of the dashboard (FE5) in a real browser, against the server of
 * scripts/e2e/server.ts (test database, port 3300), which Playwright starts and stops.
 * M11-2: also SinfonIA Mobile under /m/, on a phone (npm run mobile:build before).
 * Usage: npm run e2e (from web/) or npm run web:e2e (from the repository).
 */
const PORT = Number(process.env.E2E_PORT ?? 3300);
// On Windows the installed Google Chrome (nothing to download); elsewhere Playwright's Chromium,
// or the browser named in E2E_BROWSER_CHANNEL.
const channel =
  process.env.E2E_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'chrome' : undefined);

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/mobile-setup.ts',
  // One worker: the tests share the organization of the run and its data.
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}/app/`,
    locale: 'it-IT',
    timezoneId: 'Europe/Rome',
    trace: 'retain-on-failure',
    ...(channel ? { channel } : {}),
  },
  projects: [
    {
      name: 'computer',
      testIgnore: '**/mobile/**',
      use: { ...devices['Desktop Chrome'], ...(channel ? { channel } : {}) },
    },
    {
      name: 'telefono',
      testIgnore: '**/mobile/**',
      use: { ...devices['Pixel 7'], ...(channel ? { channel } : {}) },
    },
    {
      name: 'web app',
      testMatch: '**/mobile/*.spec.ts',
      use: {
        ...devices['Pixel 7'],
        ...(channel ? { channel } : {}),
        // A drawn camera, already allowed (M11-3).
        launchOptions: {
          args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
        },
      },
    },
  ],
  webServer: {
    command: 'node --import tsx scripts/e2e/server.ts',
    cwd: '..',
    // SPE F8b: photos are read on the server; nothing is sent anywhere (PERCEPTION_CLOUD_OCR off).
    env: {
      MOBILE_DIST_DIR: path.resolve('../mobile/dist'),
      PERCEPTION_API: 'true',
      // A3-2: the invented key of scripts/e2e/mobile-seed.ts.
      PLATFORM_FACTOR_KEY: Buffer.alloc(32, 7).toString('base64'),
    },
    url: `http://127.0.0.1:${PORT}/readyz`,
    // Always a fresh server: it clears the login codes of the test accounts at start.
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
