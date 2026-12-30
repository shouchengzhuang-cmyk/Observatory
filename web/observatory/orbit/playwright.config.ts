import { defineConfig } from '@playwright/test'

const address = process.env.ORBIT_URL ?? ''
if (
  !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/orbit$/.test(address) ||
  new URL(address).href !== address
)
  throw new Error('ORBIT_URL must point to an isolated http://127.0.0.1:<port>/orbit demo')
export default defineConfig({
  testDir: '.',
  workers: 1,
  retries: 0,
  timeout: 240_000,
  globalTimeout: 540_000,
  expect: { timeout: 25_000 },
  outputDir: '../../../build/orbit-real',
  reporter: 'list',
  use: {
    baseURL: address,
    locale: 'zh-CN',
    viewport: { width: 1440, height: 900 },
    trace: 'off',
    serviceWorkers: 'block',
    acceptDownloads: true,
    screenshot: 'only-on-failure',
  },
})
