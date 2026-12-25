import { defineConfig } from '@playwright/test';

const phone = { isMobile: true, hasTouch: true };

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.mjs',
  workers: 1,
  retries: 0,
  updateSnapshots: 'none',
  snapshotPathTemplate: '{testDir}/baseline/{projectName}/{testFileName}/{arg}{ext}',
  expect: {
    toHaveScreenshot: {
      animations: 'disabled',
      caret: 'hide',
      threshold: 0,
      maxDiffPixels: 0,
    },
  },
  use: {
    browserName: 'chromium',
    locale: 'ru-RU',
    timezoneId: 'Europe/Warsaw',
    colorScheme: 'light',
    deviceScaleFactor: 1,
    serviceWorkers: 'block',
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 } } },
    { name: 'portrait', use: { ...phone, viewport: { width: 390, height: 844 } } },
    { name: 'landscape', use: { ...phone, viewport: { width: 844, height: 390 } } },
  ],
});
