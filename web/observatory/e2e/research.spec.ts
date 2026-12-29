import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { workload } from '../src/batch'
import { preset } from '../src/model'

test('固定种子、正反例与先验边界', () => {
  const input = preset(3)
  expect(
    new Set(Array.from({ length: 16 }, (_, i) => workload(input, 42 + i).jobs[0].gpu_count)).size,
  ).toBe(4)
  expect(workload(input, 42)).toEqual(workload(input, 42))
  expect(workload(input, 43)).not.toEqual(workload(input, 42))
  for (let seed = 0; seed < 100; seed++) {
    const jobs = workload(input, seed).jobs
    expect(
      jobs.every(
        (j, i) =>
          j.gpu_count >= 1 &&
          j.gpu_count <= 4 &&
          (!i || j.arrival_time >= jobs[i - 1].arrival_time),
      ),
    ).toBe(true)
  }
})
test('D 与 E 独立复算，缩放聚焦及可复现导出', async ({ page }) => {
  await page.goto('./')
  await page.locator('.workspace').waitFor()
  for (const i of [3, 4]) {
    const res = page.waitForResponse('**/lab/v1/compare')
    await page
      .locator('select')
      .filter({ has: page.locator('option', { hasText: '整机保留' }) })
      .selectOption({ index: i })
    const data = await (await res).json()
    expect(data.input).toEqual(preset(i))
    expect(data.results.fit.summary.makespan_seconds).toBe(i === 3 ? 14 : 20)
  }
  await page.getByTitle('甘特图缩放 · 循环切换').click()
  await page.getByTitle('仅显示所选任务的双策略轨迹').click()
  await expect(page.locator('.track')).toHaveCount(2)
  await page.keyboard.press('Control+k')
  await page.getByText('批量基准', { exact: true }).click()
  await page.getByLabel('组数').fill('2')
  await page.getByText('运行基准').click()
  const download = page.waitForEvent('download')
  await page.getByText('导出批次').click()
  const batch = JSON.parse(await readFile(await (await download).path(), 'utf8'))
  expect(batch.runs).toHaveLength(2)
  expect(batch.runs[1].input.jobs).toEqual(workload(preset(4), 43).jobs)
  await page.getByLabel('种子').fill('55')
  await expect(page.getByText('导出批次')).toHaveCount(0)
  await page
    .locator('.li-root input[type=file]')
    .setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{}') })
  await page.getByText('GPU Scheduler Lab', { exact: true }).click()
  await expect(page.locator('.li-root')).toContainText(/错误|失败|缺少|不支持/)
})
