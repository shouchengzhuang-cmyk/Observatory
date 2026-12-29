import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import type { Run } from '../src/types'

const comparePath = '**/lab/v1/compare'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const scenario = (page: Page) => page.getByLabel('选择场景')
const cursor = (page: Page) => page.getByLabel('时间游标')
const selected = (page: Page) => page.getByLabel('选中任务')

// Observe real comparisons. A failed API call must never satisfy a result assertion.
async function calculate(page: Page, action: () => Promise<unknown>): Promise<Run> {
  const [response] = await Promise.all([page.waitForResponse(comparePath), action()])
  expect(response.status()).toBe(200)
  const run: Run = await response.json()
  expect(run.execution_mode).toBe('simulation')
  await expect(page.locator('.lab > footer')).toContainText(run.input_digest.slice(0, 10))
  await expect(button(page, '重新运行')).toBeEnabled()
  return run
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('./')
  await calculate(page, () => button(page, '重新运行').click())
  await expect(cursor(page)).toHaveValue('1')
})

test('ABC 同载荷对照，等待与碎片指标双向反转后持平', async ({ page }) => {
  for (const [index, demand, average, fragments, waits] of [
    [0, [1, 1, 4], [0, 3], [0, 54], [0, 9]],
    [1, [1, 1, 3, 3], [0.25, 0], [3, 0], [1, 0]],
    [2, [1, 1, 3], [0, 0], [0, 0], [0, 0]],
  ] as const) {
    const run = await calculate(page, () =>
      index === 0 ? button(page, '重新运行').click() : scenario(page).selectOption({ index }),
    )
    expect(run.input.jobs.map((j) => j.gpu_count)).toEqual(demand)
    await expect(selected(page)).toHaveValue(String(demand.length))
    await expect(page.locator('.waitcompare b')).toHaveText(waits.map((x) => x + 's'))
    for (const [i, policy] of (['binpack', 'spread'] as const).entries()) {
      const { summary, events } = run.results[policy]
      expect(summary.average_queue_latency_seconds).toBe(average[i])
      expect(summary.fragmented_gpu_seconds).toBe(fragments[i])
      expect(events.filter((e) => e.kind === 'finish')).toHaveLength(demand.length)
      const stats = page.locator('.board').nth(i).locator('.stats')
      await expect(stats.getByText('平均等待').locator('..').locator('strong')).toHaveText(
        average[i] + ' s',
      )
      await expect(stats.getByText('碎片卡秒').locator('..').locator('strong')).toHaveText(
        fragments[i] + ' 卡·s',
      )
    }
  }
})

test('首次分歧、评分、卡槽、甘特和碎片区间联动', async ({ page }) => {
  const left = page.locator('.board').first()
  const right = page.locator('.board').last()
  await expect(right.locator('.slot.frag')).toHaveCount(6)
  await expect(page.locator('.decision.waiting')).toContainText('空闲 6 卡，单机最多 3 卡')
  await expect(page.locator('.decision.waiting .candidate')).toHaveCount(2)
  await page.getByRole('button', { name: /首次分歧/ }).click()
  await expect(cursor(page)).toHaveValue('0')
  await expect(selected(page)).toHaveValue('2')
  await expect(page.locator('.decision .picked').first()).toContainText('N01')
  await expect(page.locator('.decision .picked').last()).toContainText('N02')
  await expect(left.locator('.slot.selected')).toHaveText('J2')
  await expect(right.locator('.slot.selected')).toHaveText('J2')
  await right.locator('.slot[data-job="1"]').click()
  await expect(selected(page)).toHaveValue('1')
  await expect(page.locator('.track.focus[data-job="1"]')).toHaveCount(2)
  await page.getByTitle('定位 J3 到达').first().click()
  await expect(cursor(page)).toHaveValue('1')
  await expect(left.locator('.slot.selected')).toHaveCount(4)
  await expect(right.locator('.queue')).toContainText('J3')
  await button(page, '下一时刻').click()
  await expect(cursor(page)).toHaveValue('2')
  await expect(left.locator('.slot.selected')).toHaveCount(0)
  await button(page, '下一时刻').click()
  await expect(cursor(page)).toHaveValue('10')
  await expect(right.locator('.slot.selected')).toHaveCount(4)
  await expect(right.locator('.slot.frag')).toHaveCount(0)
  await page.getByTitle('6 卡 × 9s').click()
  await expect(cursor(page)).toHaveValue('1')
  await expect(right.locator('.slot.frag')).toHaveCount(6)
})

test('播放、暂停、变速、逐事件键盘定位和结束复播', async ({ page }) => {
  await button(page, '回到起点').click()
  await page.getByLabel('播放速度').selectOption('0.25')
  await button(page, '播放').click()
  await expect.poll(async () => Number(await cursor(page).inputValue())).toBeGreaterThan(0)
  await button(page, '暂停').click()
  const paused = await cursor(page).inputValue()
  await page.locator('.brand').click()
  await expect(cursor(page)).toHaveValue(paused)
  await page.keyboard.press('ArrowRight')
  await expect(cursor(page)).toHaveValue('1')
  await page.keyboard.press('ArrowLeft')
  await expect(cursor(page)).toHaveValue('0')
  await page.getByLabel('播放速度').selectOption('100')
  await button(page, '播放').click()
  await expect(cursor(page)).toHaveValue('11')
  await expect(page.locator('.slot.busy')).toHaveCount(0)
  await page.getByLabel('播放速度').selectOption('1')
  await button(page, '播放').click()
  await button(page, '暂停').click()
  expect(Number(await cursor(page).inputValue())).toBeLessThan(11)
})

test('编辑器阻止非法资源，增删任务并用 3 卡先验重算 Fit', async ({ page }) => {
  await button(page, '编辑场景').click()
  const editor = page.getByRole('dialog')
  const runButton = button(page, '运行仿真')
  const count = editor.getByLabel(/节点数/)
  await count.fill('0')
  await expect(runButton).toBeDisabled()
  await count.fill('2')
  const gpu = editor.getByLabel('任务 3 GPU 卡数')
  await gpu.fill('5')
  await expect(gpu).toHaveAttribute('aria-invalid', 'true')
  await expect(runButton).toBeDisabled()
  await gpu.fill('3')
  await editor.getByLabel('任务 3 CPU 毫核').fill('6000')
  await editor.getByLabel('任务 3 内存（MB）').fill('24576')
  await editor.getByLabel(/放置目标/).selectOption('3')
  await button(page, '复制任务 #3').click()
  await button(page, '新增任务').click()
  await expect(editor.getByLabel('任务 5 GPU 卡数')).toBeVisible()
  await button(page, '删除任务 #5').click()
  await expect(editor.getByLabel('任务 5 GPU 卡数')).toHaveCount(0)
  const run = await calculate(page, () => runButton.click())
  expect(run.input.jobs.map((j) => j.gpu_count)).toEqual([1, 1, 3, 3])
  expect(run.input.fit_target).toBe(3)
  expect(run.results.fit.summary.fragmented_gpu_seconds).toBe(0)
  expect(run.results.binpack.summary.fragmented_gpu_seconds).toBe(3)
  await page.getByLabel('策略B').selectOption('fit')
  await expect(page.getByLabel('策略B')).toHaveValue('fit')
  await button(page, '指标对照').click()
  await expect(page.locator('.compare')).toContainText('重点预留 3 卡需求')
  for (let i = 0; i < 2; i++) {
    const rerun = await calculate(page, () => button(page, '重新运行').click())
    expect(rerun).toEqual(run)
  }
})

test('保存、刷新、历史重算、导出后导入及篡改校验', async ({ page }) => {
  const title = '双机基准回归'
  await page.getByTitle('保存场景').click()
  await page.getByLabel('场景名称').fill(title)
  await button(page, '保存场景').click()
  await expect(page.getByRole('status')).toContainText('已保存')
  await page.reload()
  await expect(button(page, '重新运行')).toBeEnabled()
  await calculate(page, () => scenario(page).selectOption({ index: 1 }))
  await page.getByTitle('场景库与历史').click()
  const history = page.getByRole('dialog')
  await expect(history).toContainText('B · 双任务并行')
  const run = await calculate(page, () =>
    history.getByRole('button', { name: new RegExp(title) }).click(),
  )
  await expect(scenario(page)).toHaveValue(title)
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTitle('导出实验').click(),
  ])
  const path = await download.path()
  const packet = JSON.parse(await readFile(path, 'utf8'))
  expect(packet).toEqual({ ...run, name: title })
  await calculate(page, () => scenario(page).selectOption({ label: 'C · 等待持平' }))
  const input = page.getByLabel('导入实验文件')
  expect(await calculate(page, () => input.setInputFiles(path))).toEqual(run)
  await expect(page.getByRole('status')).toContainText('复现通过')
  packet.results.spread.summary.fragmented_gpu_seconds = -1
  const modified = {
    name: 'edited.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(packet)),
  }
  expect(await calculate(page, () => input.setInputFiles(modified))).toEqual(run)
  await expect(page.getByRole('status')).toContainText('有差异')
  await input.setInputFiles({ ...modified, buffer: Buffer.from('{') })
  await expect(page.getByRole('alert')).toContainText('文件不是有效的 JSON')
  await expect(selected(page)).toHaveValue('3')
})

test('网络故障保留现场，真实无轨迹模式不画卡位，重算恢复', async ({ page }) => {
  await page.route(comparePath, (route) => route.abort(), { times: 1 })
  await button(page, '重新运行').click()
  const alert = page.getByRole('alert')
  await expect(alert).toContainText('保留上次结果')
  await expect(page.locator('.slot.frag')).toHaveCount(6)
  const summary = await calculate(page, () => button(page, '仅计算汇总').click())
  expect(summary.results.spread.trace_available).toBe(false)
  expect(summary.results.spread.events).toHaveLength(0)
  await expect(page.getByText(/汇总模式/)).toBeVisible()
  await expect(page.locator('.slot, .gantt, .decision')).toHaveCount(0)
  const restored = await calculate(page, () => button(page, '重新运行').click())
  expect(restored.results.spread.summary).toEqual(summary.results.spread.summary)
  await expect(page.locator('.slot.frag')).toHaveCount(6)
  await expect(alert).toHaveCount(0)
})
