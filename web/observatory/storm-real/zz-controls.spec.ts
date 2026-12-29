import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import type { Entry, Snapshot, Summary } from '../src/storm/model.ts'

// Fresh context, no request interception. All mutations go through the visible controls.
test('isolated STORM · scale, pause, resume and verify an early stop', async ({
  page,
  baseURL,
}, info) => {
  test.setTimeout(60_000)
  const runs = new URL('/api/storm/runs', baseURL).href
  const list = await page.request.get(runs, { maxRedirects: 0 })
  expect(list.ok()).toBe(true)
  const prior = (await list.json()).runs as Summary[]
  expect(prior.some((r) => ['starting', 'running', 'paused', 'stopping'].includes(r.status))).toBe(
    false,
  )

  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const status = page.locator('.st-status')
  const ready = page.locator('.st-replica[data-state="ready"][data-impaired="false"]')
  async function submit(label: string, endpoint: string): Promise<Snapshot> {
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url() === endpoint && r.request().method() === 'POST'),
      button(label).click(),
    ])
    expect(response.ok(), label).toBe(true)
    return response.json()
  }

  await page.goto(baseURL!)
  await expect(page.getByLabel('实验预设')).toBeEnabled()
  await page.getByLabel('实验预设').selectOption('01')
  await page.getByLabel('请求数', { exact: true }).fill('100')
  await page.getByLabel('到达 / s', { exact: true }).fill('2')
  const run = await submit('启动演练', runs)
  expect(prior.some((r) => r.run_id === run.run_id)).toBe(false)
  expect(run.config).toMatchObject({ preset: '01', count: 100, rate: 2, nodes: 2, replicas: 1 })
  const endpoint = runs + '/' + run.run_id
  const actions = endpoint + '/actions'

  // Follow the UI's own GET stream. Acknowledging an action does not guarantee a new sample.
  async function waitForSnapshot(matches: (s: Snapshot) => boolean) {
    await page.waitForResponse(
      async (r) => {
        if (r.url() !== endpoint || r.request().method() !== 'GET' || !r.ok()) return false
        const snapshot = (await r.json()) as Snapshot
        return snapshot.run_id === run.run_id && matches(snapshot)
      },
      { timeout: 15_000 },
    )
  }

  await expect(ready).toHaveCount(2)
  await page.getByLabel('调整每节点副本').selectOption('2')
  expect((await submit('扩缩容', actions)).run_id).toBe(run.run_id)
  await expect(ready).toHaveCount(4)
  const paused = await submit('暂停', actions)
  expect(paused.status).toBe('paused')
  await expect(status).toContainText('暂停中')
  await expect(page.locator('.st-clock [role=status]')).toContainText('已暂停发压')
  await expect(button('扩缩容')).toBeDisabled()
  await waitForSnapshot(
    (s) =>
      s.status === 'paused' &&
      s.elapsed_ms === paused.elapsed_ms &&
      (s.observation_ms ?? 0) > (paused.observation_ms ?? 0) + 800,
  )
  await expect(page.locator('.st-clock')).toContainText('含暂停的观察时长')
  await page.screenshot({ path: info.outputPath('paused.png') })

  const resumed = await submit('继续', actions)
  expect(resumed.status).toBe('running')
  await expect(status).toContainText('运行中')
  await waitForSnapshot(
    (s) => s.status === 'running' && s.elapsed_ms > resumed.elapsed_ms + 800 && s.metrics.ok > 0,
  )
  expect((await submit('停止', actions)).status).toBe('stopping')
  await expect(status).toContainText('已停止')
  await expect(button('回放')).toBeEnabled()
  await expect(page.locator('.st-legend')).toContainText('回收已核验')
  await expect(page.locator('.st-replica[data-state="released"]')).toHaveCount(4)
  await button('报告与导出').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('执行一致性')
  await page.screenshot({ path: info.outputPath('early-stop.png') })
  const order = page.waitForEvent('download')
  await dialog.getByRole('link', { name: '下载 JSON' }).click()
  const download = await order
  const evidence = JSON.parse(await readFile(await download.path(), 'utf8')) as {
    run: Snapshot
    events: Entry[]
    load: unknown[]
  }
  expect(evidence.run.run_id).toBe(run.run_id)
  expect(evidence.run.status).toBe('stopped')
  expect(evidence.run.consistency).toMatchObject({
    ok: false,
    cleared: true,
    planned: 100,
    cleanup_errors: [],
    live_processes: 0,
    final: { active_leases: 4 },
    released: { ok: true, active_leases: 0, active_requests: 0 },
  })
  expect(evidence.load).toHaveLength(100)
  const { events } = evidence
  expect(events).toHaveLength(evidence.run.watermark!)
  expect(events.every((event, i) => event.seq === i + 1)).toBe(true)
  expect(events.filter((e) => e.kind === 'action').map((e) => e.detail.action)).toEqual([
    'scale',
    'pause',
    'resume',
    'stop',
  ])
  expect(events.filter((e) => e.kind === 'scale').at(-1)?.detail).toMatchObject({
    previous: 2,
    replicas: 2,
    total: 4,
  })
  const requests = events.filter((e) => e.kind === 'request')
  expect(requests).toHaveLength(evidence.run.metrics.total)
  expect(requests.length).toBeLessThan(evidence.load.length)
  expect(evidence.run.metrics.ok).toBeGreaterThan(0)
  expect(events.at(-1)).toMatchObject({ kind: 'run', detail: { status: 'stopped' } })
})
