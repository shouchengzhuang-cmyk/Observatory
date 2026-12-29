import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: '.',
  workers: 1,
  timeout: 90000,
  expect: { timeout: 15000 },
  outputDir: '../../../build/storm-web',
  use: { viewport: { width: 1366, height: 768 }, trace: 'off', serviceWorkers: 'block' },
  reporter: 'list',
})
