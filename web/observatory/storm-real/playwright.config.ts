import { defineConfig } from '@playwright/test'

const address = process.env.STORM_URL ?? ''
if (
  !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/storm$/.test(address) ||
  new URL(address).href !== address
)
  throw new Error('STORM_URL must be an isolated http://127.0.0.1:<port>/storm address')
export default defineConfig({
  testDir: '.',
  workers: 1,
  retries: 0,
  timeout: 240_000,
  globalTimeout: 270_000,
  expect: { timeout: 20_000 },
  outputDir: '../../../build/storm-real',
  reporter: 'list',
  use: {
    baseURL: address,
    viewport: { width: 1366, height: 768 },
    trace: 'off',
    serviceWorkers: 'block',
    acceptDownloads: true,
    video:
      process.env.STORM_CAPTURE === '1'
        ? { mode: 'on', size: { width: 1366, height: 768 } }
        : 'off',
    screenshot: 'only-on-failure',
  },
})
