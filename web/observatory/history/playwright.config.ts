import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testMatch: 'restart.spec.ts',
  workers: 1,
  timeout: 240000,
  expect: { timeout: 10000 },
  reporter: 'list',
  outputDir: '../../../build/o6-history-proof',
  use: { viewport: { width: 1366, height: 768 }, trace: 'off', serviceWorkers: 'block' },
})
