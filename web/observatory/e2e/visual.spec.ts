import { test, expect } from '@playwright/test'
import { preset } from '../src/model'

for (const [width, height, scale] of [
  [1366, 768, 1],
  [1920, 1080, 1],
  [1093, 614, 1.25],
]) {
  test('布局与像素基线 ' + width + ' × ' + height + ' @' + scale, async ({ browser }) => {
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: scale,
      reducedMotion: 'reduce',
    })
    await page.goto(process.env.OBS_URL ?? 'http://127.0.0.1:8875/')
    await expect(page.locator('.board1 .frag')).toHaveCount(6)
    expect(
      await page.evaluate(() => [document.body.scrollWidth, document.body.scrollHeight]),
    ).toEqual([width, height])
    for (const sel of ['.racks', '.gantt', '.inspectbody']) {
      expect(
        await page
          .locator(sel)
          .first()
          .evaluate((e) => e.scrollHeight - e.clientHeight),
      ).toBeLessThanOrEqual(1)
    }
    await expect(page).toHaveScreenshot('lab-o1-' + width + '.png', { maxDiffPixelRatio: 0.002 })
    await page.getByRole('button', { name: '编辑场景' }).click()
    await expect(page.getByText('运行仿真', { exact: true })).toBeInViewport()
    const editor = process.env.OBS_EDITOR_SNAPSHOT === 'windows-2025' ? 'edit-o1-windows-2025' : 'edit-o1'
    await expect(page).toHaveScreenshot(`${editor}-${width}.png`, { maxDiffPixelRatio: 0.002 })
    await page.keyboard.press('Escape')
    await page.getByLabel('选择场景').selectOption({label:'B · 双任务并行'})
    await expect(page.locator('.track')).toHaveCount(8)
    await expect(page.locator('.track').last()).toBeInViewport({ratio:0.95})
    await page.close()
  })
}

test('循环演绎真实时序，暂停冻结，不依赖任何外部资源', async ({ page }) => {
  const external: string[] = []
  await page.route('**/*', (route) => {
    const hostname = new URL(route.request().url()).hostname
    if (hostname && !['127.0.0.1', 'localhost'].includes(hostname)) {
      external.push(hostname)
      return route.abort()
    }
    return route.continue()
  })
  await page.goto('./')
  const cursor = page.getByLabel('时间游标')
  await expect(page.getByRole('button', { name: '暂停' })).toBeVisible()
  await page.getByLabel('播放速度').selectOption('2')
  await expect(page.locator('.board1 .blocked')).toBeVisible()
  await page.getByRole('button', { name: '暂停' }).click()
  const t = Number(await cursor.inputValue())
  expect(t).toBeGreaterThanOrEqual(1)
  expect(t).toBeLessThan(10)
  expect(Number(await page.locator('.board1 .integral b').innerText())).toBeCloseTo(6 * (t - 1), 0)
  await expect(page.locator('.board1 .hub small')).toHaveText('等待')
  await page.getByRole('button', { name: '播放', exact: true }).click()
  await expect(page.locator('.board1 .slot.busy')).toHaveCount(0, { timeout: 7500 })
  await expect.poll(async () => Number(await cursor.inputValue())).toBeLessThan(3)
  expect(external).toEqual([])
})

test('20次编辑重算与大队列压力', async ({ page }) => {
  test.setTimeout(90000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('./')
  await expect(page.locator('.workspace')).toBeVisible()
  for (let i = 1; i <= 20; i++) {
    await page.getByRole('button', { name: '编辑场景' }).click()
    const duration = page.getByLabel('任务 3 运行时长（秒）')
    await duration.fill(String(i))
    await expect(duration).toHaveValue(String(i))
    await expect(page.getByRole('dialog').getByLabel(/节点数/)).toHaveValue('2')
    const [response] = await Promise.all([
      page.waitForResponse('**/lab/v1/compare'),
      page.getByRole('button', { name: '运行仿真' }).click(),
    ])
    expect(response.ok()).toBeTruthy()
    await expect(page.locator('.jobmeta')).toContainText('时长 ' + i + 's')
    await expect(page.locator('.board1 .stats')).toContainText('54')
  }
  const input = preset(0)
  Object.assign(input.cluster, { worker_count: 16, gpus_per_worker: 16, worker_concurrency: 1 })
  input.jobs = Array.from({ length: 64 }, (_, i) => ({
    ...input.jobs[0],
    id: i + 1,
    arrival_time: i,
    duration_seconds: 1000,
    gpu_count: (i % 16) + 1,
  }))
  await page
    .getByLabel('导入实验文件')
    .setInputFiles({
      name: 'load.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({ schema_version: 'lab.v1', execution_mode: 'simulation', input }),
      ),
    })
  await expect(page.locator('.board0 .slot')).toHaveCount(256)
  await expect(page.locator('.track')).toHaveCount(128)
  expect(await page.evaluate(() => document.body.scrollWidth)).toBe(1366)
  expect(errors).toEqual([])
})
