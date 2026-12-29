import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import type { Entry, Snapshot, Summary } from '../src/storm/model.ts'

// Isolated server only. All changes flow through the actual UI; no traffic interception.
test('isolated STORM · fault, recovery, replay, sequential policies, PAI and evidence', async ({
  page,
  baseURL,
}, info) => {
  const origin = new URL(baseURL!).origin
  const errors: string[] = []
  page.on('console', (msg) => {
    if (/same key|duplicate key|unique .?key.? prop/i.test(msg.text()))
      errors.push('duplicate React key')
  })
  async function singleWorkspace() {
    await expect(page.locator('.st-topology')).toHaveCount(1)
    await expect(page.locator('.st-curves')).toHaveCount(1)
    await expect(page.locator('.st-events')).toHaveCount(1)
    expect(errors).toEqual([])
  }
  const created: Snapshot[] = []
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const capture = (name: string) =>
    page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' })
  page.on('pageerror', (e) => errors.push(e.name))
  page.on('response', async (response) => {
    const url = new URL(response.url())
    if (url.origin !== origin) errors.push('unexpected origin')
    if (!response.ok()) errors.push('HTTP ' + response.status() + ' on ' + url.pathname)
    if (
      url.pathname === '/api/storm/runs' &&
      response.request().method() === 'POST' &&
      response.ok()
    )
      created.push((await response.json()) as Snapshot)
  })
  async function exportFile(ext: 'csv' | 'json' | 'zip') {
    const order = page.waitForEvent('download')
    await page.getByRole('link', { name: '下载 ' + ext.toUpperCase() }).click()
    const download = await order
    expect(download.suggestedFilename()).toMatch(new RegExp('\\.' + ext + '$'))
    return readFile(await download.path())
  }
  async function readEvidence(preset: string) {
    await expect(page.locator('.st-status')).toContainText('已完成', { timeout: 75_000 })
    await expect(button('回放')).toBeEnabled()
    await button('报告与导出').click()
    const data = JSON.parse((await exportFile('json')).toString()) as {
      run: Snapshot
      events: Entry[]
      load: unknown[]
    }
    expect(data.run.preset).toBe(preset)
    expect(data.run.consistency?.ok).toBe(true)
    expect(data.run.consistency?.cleared).toBe(true)
    await singleWorkspace()
    expect(data.run.metrics.ok).toBeGreaterThan(0)
    expect(data.events.filter((e) => e.kind === 'request')).toHaveLength(data.load.length)
    expect(data.events.every((e, i) => e.seq === i + 1)).toBe(true)
    return data
  }
  const list = await page.request.get(origin + '/api/storm/runs', { maxRedirects: 0 })
  expect(list.ok()).toBe(true)
  const { runs } = (await list.json()) as { runs: Summary[] }
  expect(runs.some((r) => ['starting', 'running', 'paused', 'stopping'].includes(r.status))).toBe(
    false,
  )
  await page.goto(baseURL!)
  await expect(page.getByLabel('实验预设').locator('option')).toHaveCount(10)
  await expect(page.getByLabel('实验预设')).toHaveValue('01')
  await capture('01-plan')
  await button('启动演练').click()
  await expect(button('暂停')).toBeEnabled({ timeout: 45_000 })
  await expect(page.locator('.st-pulse [data-flash=route]')).toBeVisible()
  await button('注入故障').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('故障类型').selectOption('latency')
  await dialog.getByLabel('持续时间 · ms').fill('2200')
  await button('确认注入').click()
  await expect(page.locator('.st-markers')).toContainText('故障')
  await capture('02-latency')
  await expect(page.locator('.st-markers')).toContainText('恢复')
  const first = await readEvidence('01')
  const fault = first.events.find((e) => e.kind === 'fault' && e.detail.kind === 'latency')
  expect(fault?.detail.fault_id).toBeTruthy()
  expect(
    first.events.some((e) => e.kind === 'recovery' && e.detail.fault_id === fault!.detail.fault_id),
  ).toBe(true)
  expect((await exportFile('csv')).toString()).toContain('request_id,trace_id')
  expect((await exportFile('zip')).subarray(0, 4).toString('hex')).toBe('504b0304')
  await button('关闭').click()
  await expect(page.locator('.st-replica').first()).toContainText('已回收')
  await button('调度').click()
  await page.locator('.st-list button[data-kind=route]').first().click()
  await expect(page.locator('.st-candidate').first()).toBeVisible()
  await capture('03-decision')
  await button('取消固定').click()
  await button('故障').click()
  await button('定位事件 ' + fault!.seq).click()
  const samples = first.events.filter((e) => e.kind === 'sample')
  const cut = samples.findIndex((e) => e.seq > fault!.seq)
  expect(cut).toBeGreaterThanOrEqual(0)
  await expect(page.getByLabel('采样位置')).toHaveValue(String(cut))
  await page.locator('.st-rps svg').hover()
  await expect(page.locator('.st-curves h2')).toContainText('指向')
  await capture('04-replay')
  await button('回放').click()
  await expect(page.getByLabel('采样位置')).not.toHaveValue(String(cut))
  await button('暂停回放').click()
  await page.getByLabel('实验预设').selectOption('07')
  await button('顺序运行 A/B').click()
  await expect(dialog).toContainText('负载摘要一致', { timeout: 105_000 })
  await expect.poll(() => created.map((r) => r.preset)).toEqual(['01', '07', '07'])
  expect(created.slice(1).map((r) => r.policy)).toEqual(['pack', 'spread'])
  expect(created[1].load_hash).toBe(created[2].load_hash)
  await dialog.getByLabel('对照趋势').selectOption({ label: '端到端 P95 ms' })
  await dialog.locator('.st-pair svg').hover()
  await singleWorkspace()
  await capture('05-compare')
  await button('关闭').click()
  await page.getByLabel('实验预设').selectOption('08')
  await page.getByLabel('传输方式').selectOption('false')
  await button('启动演练').click()
  const pai = await readEvidence('08')
  expect(pai.run.atlas?.jobs.length).toBeGreaterThan(0)
  await expect(dialog.locator('.st-jobs svg')).toHaveCount(pai.run.atlas!.jobs.length)
  await expect(dialog.locator('.st-audit')).toContainText('通过')
  await expect(dialog.locator('.st-audit')).toContainText('2 → 0')
  expect(pai.run.atlas!.source).toBe('alibaba_pai_v2020')
  expect(pai.run.config.stream).toBe(false)
  expect(pai.run.metrics.ttft_ms.p95).toBeNull()
  expect(
    pai.events.filter((e) => e.kind === 'request').every((e) => e.detail.ttft_ms == null),
  ).toBe(true)
  await expect(button('到达窗口')).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.locator('.st-atlas')).toContainText('延伸至窗外')
  const jobs = dialog.locator('.st-jobs button')
  const width = async () => Number(await jobs.first().locator('rect').last().getAttribute('width'))
  const physicalWidth = async () =>
    jobs
      .first()
      .locator('rect')
      .last()
      .evaluate((el) => el.getBoundingClientRect().width)
  const pixels = await physicalWidth()
  expect(pixels).toBeGreaterThan(8)
  const zoomed = await width()
  await button('全貌').click()
  expect(await width()).toBeLessThan(zoomed)
  expect(await physicalWidth()).toBeLessThan(pixels)
  await expect(dialog.locator('.st-atlas')).not.toContainText('延伸至窗外')
  await button('到达窗口').click()
  await jobs.first().click()
  await jobs.first().press('ArrowDown')
  await expect(jobs.nth(1)).toBeFocused()
  const selected = pai.run.atlas!.jobs[1]
  const request = pai.events.find(
    (e) => e.kind === 'request' && e.detail.job_id === selected.job_id,
  )!
  expect(request.detail.trace_id).toBeTruthy()
  await expect(dialog.locator('.st-inspector')).toContainText(String(request.detail.trace_id))
  await dialog.locator('.st-jobs').scrollIntoViewIfNeeded()
  await capture('06-pai')
  await button('追踪合成请求 ' + String(request.detail.request_id) + ' ↗').click()
  await expect(page.getByLabel('筛选事件')).toHaveValue(String(request.detail.request_id))
  await expect(page.locator('.st-detail')).toContainText(String(request.detail.trace_id))
  await expect(page.locator('.st-metrics')).toContainText('首 Token · 非流式—')
  await singleWorkspace()
  await expect(page.locator('.st-rps svg')).toBeInViewport()
  await capture('06-linked')
  await page.reload()
  await button('历史').click()
  await page
    .locator('.st-history button')
    .filter({ hasText: first.run.run_id.slice(-6) })
    .click()
  await expect(button('回放')).toBeEnabled()
  await expect(page.locator('.st-run')).toContainText('历史记录')
  await singleWorkspace()
  await button('热力图').click()
  await expect(page.locator('.st-status')).toContainText('已完成')
  for (const [width, height] of [
    [1366, 768],
    [1920, 1080],
    [1093, 614],
  ]) {
    await page.setViewportSize({ width, height })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await expect(page.locator('.st-heat')).toBeVisible()
    await expect(page.locator('.st-band').first()).toBeInViewport()
    await capture('07-history-' + width)
  }
  expect(created.map((r) => r.preset)).toEqual(['01', '07', '07', '08'])
  await singleWorkspace()
  await button('热力图').click()
  await page.getByLabel('采样位置').press('Home')
  await button('历史').click()
  await page
    .locator('.st-history button')
    .filter({ hasText: pai.run.run_id.slice(-6) })
    .click()
  await expect(page.locator('.st-run')).toContainText('历史记录')
  await expect(page.locator('.st-run')).toContainText('内置 PAI 转换')
  await button('重新运行').click()
  await expect.poll(() => created.length).toBe(5)
  await expect(page.locator('.st-run')).not.toContainText('历史记录')
  const rerun = await readEvidence('08')
  expect(rerun.run.run_id).not.toBe(pai.run.run_id)
  expect(rerun.run.atlas!.source).toBe(pai.run.atlas!.source)
  expect(rerun.run.load_hash).toBe(pai.run.load_hash)
  expect(rerun.run.metrics.ttft_ms.p95).toBeNull()
  await button('关闭').click()
  expect(errors).toEqual([])
})
