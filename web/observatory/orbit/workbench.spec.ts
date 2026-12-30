import { readFile } from 'node:fs/promises'
import { expect, test as browser, type Page, type Request } from '@playwright/test'
import type { Capture, Experiment, Policy, Replay, Shadow, Status } from '../src/orbit/model'

const test = browser.extend<{ demo: Status }>({
  demo: [
    async ({ page, request }, use) => {
      const response = await request.get('/orbit/v1/status', {
        headers: { 'X-Orbit': '1' },
        maxRedirects: 0,
      })
      expect(response.status()).toBe(200)
      const status: Status = await response.json()
      expect(status.mode, 'This suite changes only a dedicated Fake runtime').toBe('demo')
      expect(status.mini && status.lab && status.policy?.writable).toBe(true)
      const failures: string[] = []
      page.on('pageerror', (e) => failures.push(e.message))
      page.on('request', (req) => {
        const url = new URL(req.url())
        if (url.origin !== new URL(response.url()).origin) failures.push('external request')
        if (req.headers()['x-api-key']) failures.push('credential in demo')
        if (url.pathname.startsWith('/orbit/v1/') && req.headers()['x-orbit'] !== '1')
          failures.push('missing ORBIT header')
      })
      await use(status)
      expect(failures).toEqual([])
    },
    { auto: true },
  ],
})
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
function post<T>(page: Page, name: string, path: string): Promise<T> {
  return Promise.all([
    page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/orbit/v1' + path && r.request().method() === 'POST',
      { timeout: 120_000 },
    ),
    button(page, name).click(),
  ]).then(async ([r]) => {
    expect(r.ok(), path + ' HTTP ' + r.status()).toBeTruthy()
    return r.json()
  })
}
async function download(page: Page, name: string) {
  const [file] = await Promise.all([page.waitForEvent('download'), button(page, name).click()])
  expect(await file.failure()).toBeNull()
  return readFile(await file.path())
}
async function capture(page: Page) {
  await page.getByLabel('工作负载来源').selectOption('snapshot')
  const next = await post<Capture>(page, '采集当前集群', '/snapshots')
  expect(next.snapshot.contract_version).toBe('mini-ai-cloud.gpu-scheduler-lab/v3')
  expect(next.snapshot.source).toBe('FAKE_RUNTIME')
  expect(next.online).toBeTruthy()
  expect(next.snapshot.tasks.length).toBeGreaterThan(0)
  await expect(page.getByLabel(/^历史快照/)).toHaveValue(next.id)
  return next
}
async function done(page: Page) {
  await expect(page.getByRole('table', { name: '策略排名' })).toBeVisible({
    timeout: 100_000,
  })
}
async function fit(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
}
async function denied(page: Page, path: string, body: object, status: number, code: string) {
  const result = await page.evaluate(
    async ({ path, body }) => {
      const response = await fetch('/orbit/v1' + path, {
        method: 'POST',
        mode: 'same-origin',
        redirect: 'error',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json', 'X-Orbit': '1' },
        body: JSON.stringify(body),
      })
      return {
        status: response.status,
        code: (await response.json()).error?.code,
      }
    },
    { path, body },
  )
  expect(result).toEqual({ status, code })
}

test('真实离线快照无损往返、差分、篡改拒绝与导入权限', async ({ page }, info) => {
  await page.goto('/')
  await button(page, 'ORBIT 调度研究').click()
  await expect(page).toHaveURL(/\/orbit$/)
  await page.getByLabel('工作负载来源').selectOption('snapshot')
  await expect(button(page, '采集当前集群')).toBeEnabled()
  await page.screenshot({ path: info.outputPath('00-entry.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  await fit(page)
  await page.screenshot({ path: info.outputPath('00-entry-390.png') })
  await page.setViewportSize({ width: 1440, height: 900 })
  const online = await capture(page)
  const buffer = await download(page, '导出快照')
  expect(JSON.parse(buffer.toString('utf8'))).toEqual(online.snapshot)
  await button(page, '导入数据').click()
  await page.getByLabel('本地 JSON 文件').setInputFiles({
    name: 'roundtrip.json',
    mimeType: 'application/json',
    buffer,
  })
  const offline = await post<Capture>(page, '校验并导入', '/snapshots/import')
  expect(offline.online).toBe(false)
  expect(offline.snapshot.digest).toBe(online.snapshot.digest)
  await expect(page.getByLabel(/^历史快照/)).toHaveValue(offline.id)
  await page.getByLabel('与历史快照比较').selectOption(online.id)
  await expect(page.getByText(/新增或状态.*0 个/)).toBeVisible()
  await fit(page)
  await page.screenshot({ path: info.outputPath('01-snapshot.png') })
  await post<Experiment>(page, '运行实验', '/experiments')
  await done(page)
  await button(page, '验证与回滚').click()
  await expect(page.getByText(/此来源只支持研究/)).toBeVisible()
  await expect(button(page, '应用策略')).toHaveCount(0)
  await button(page, '导入数据').click()
  const changed = buffer.toString('utf8').replace(online.snapshot.digest!, 'f'.repeat(64))
  await page.getByLabel('本地 JSON 文件').setInputFiles({
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from(changed),
  })
  const [r] = await Promise.all([
    page.waitForResponse('**/orbit/v1/snapshots/import'),
    button(page, '校验并导入').click(),
  ])
  expect(r.status()).toBeGreaterThanOrEqual(400)
  expect(r.status()).toBeLessThan(500)
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByLabel(/^历史快照/)).toHaveValue(offline.id)
})

test('Mini 同负载基线、人工确认、故障、回滚与恢复', async ({ page, demo }, info) => {
  await page.goto('/orbit')
  const source = await capture(page)
  const before = demo.policy!
  const run = await post<Experiment>(page, '运行实验', '/experiments')
  const path = '/experiments/' + run.id
  expect(run.request.snapshot_id).toBe(source.id)
  await done(page)
  const plan: Experiment = JSON.parse((await download(page, '实验 JSON')).toString('utf8'))
  expect(plan.status).toBe('succeeded')
  expect(plan.result?.evidence_kind).toBe('SIMULATED')
  expect(plan.applicable).toHaveLength(1)
  const candidate = plan.applicable[0]
  await expect(page.getByLabel('分析策略')).toHaveValue(candidate)
  await page.screenshot({ path: info.outputPath('02-recommendation.png') })
  await button(page, '决策轨迹').click()
  await expect(page.getByRole('heading', { name: '作业甘特图' })).toBeVisible()
  await page
    .getByRole('button', { name: /查看作业 / })
    .first()
    .click()
  await button(page, '下一事件').click()
  await expect(page.getByRole('heading', { name: '节点资源时间线' })).toBeVisible()
  await expect(page.getByRole('heading', { name: /任务决策/ })).toBeVisible()
  await fit(page)
  await page.screenshot({ path: info.outputPath('03-timeline.png') })
  await button(page, '验证与回滚').click()
  await expect(button(page, '应用策略')).toBeDisabled()
  const first = await post<Replay>(page, '记录基线', path + '/replay')
  expect(first.policy).toBe(before.policy)
  expect(first.submitted).toBe(first.completed)
  expect(first.active_reservations).toBe(0)
  const record = page.locator('.orb-records details').first()
  await record.locator('summary').click()
  const writes: string[] = []
  const observe = (r: Request) => {
    if (r.method() !== 'GET' && r.url().includes('/orbit/v1/')) writes.push(r.method())
  }
  page.on('request', observe)
  await record.getByRole('button', { name: '讲解操作' }).click()
  const lesson = page.getByRole('dialog', { name: '教学模式' })
  await expect(lesson.locator('.lc-strap')).toContainText('进入时快照')
  await expect(lesson.locator('.lc-strap')).not.toContainText('technical')
  await expect(lesson.locator('.lc-detail')).toContainText('活动预留 0')
  await button(page, '证据边界').click()
  await expect(lesson.locator('#lc-content')).toContainText('当前实验 ' + run.id)
  await button(page, '关闭教学').click()
  await expect(lesson).toHaveCount(0)
  page.off('request', observe)
  expect(writes).toEqual([])
  await record.locator('summary').click()
  await post(page, '变更预演', path + '/preview')
  await expect(button(page, '应用策略')).toBeDisabled()
  const shadow = await post<Shadow>(page, '影子比较', path + '/shadow')
  expect(shadow.evidence_kind).toBe('SHADOW')
  expect(shadow.decisions.some((d) => d.current_worker !== d.candidate_worker)).toBeTruthy()
  await expect(page.getByText('影子决策', { exact: true })).toBeVisible()
  await expect(button(page, '应用策略')).toBeEnabled()
  await page.screenshot({ path: info.outputPath('04-shadow.png') })
  await button(page, '应用策略').click()
  await expect(page.getByRole('dialog')).toContainText(source.snapshot.digest!)
  await page.setViewportSize({ width: 390, height: 844 })
  await fit(page)
  await page.screenshot({ path: info.outputPath('04-approval-390.png') })
  await page.setViewportSize({ width: 1440, height: 900 })
  await button(page, '取消').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await button(page, '应用策略').click()
  const applied = await post<Policy>(page, '确认应用', path + '/apply')
  try {
    expect(applied.policy).toBe(shadow.candidate)
    expect(applied.version).toBe(before.version + 1)
    const next = await post<Replay>(page, '同负载复验', path + '/replay')
    expect(next.evidence_kind).toBe('FAKE_RUNTIME')
    expect(next.workload_digest).toBe(first.workload_digest)
    expect(next.placements.some((p, i) => first.placements[i].worker !== p.worker)).toBeTruthy()
    await expect(page.getByText('与基线负载摘要一致')).toBeVisible()
    await expect(button(page, '节点故障演练')).toBeEnabled()
    await page.screenshot({ path: info.outputPath('05-replay.png') })
    await button(page, '节点故障演练').click()
    const fault = await post<Capture>(page, '确认演练', '/snapshots/fault')
    expect(fault.snapshot.workers.some((w) => w.status === 'offline')).toBeTruthy()
    expect(fault.impaired?.workload_digest).toBe(next.workload_digest)
    expect(fault.recovered?.workload_digest).toBe(next.workload_digest)
    await expect(page.getByRole('heading', { name: '故障与恢复' })).toBeVisible()
    await expect(button(page, '回滚策略')).toBeEnabled()
    await page.screenshot({ path: info.outputPath('06-fault.png') })
  } finally {
    await button(page, '回滚策略').click()
    await expect(page.getByRole('dialog')).toContainText(run.id)
    await page.screenshot({
      path: info.outputPath('06-rollback-approval.png'),
    })
    const restored = await post<Policy>(page, '确认回滚', '/policy/rollback')
    expect(restored.policy).toBe(before.policy)
    expect(restored.version).toBe(applied.version + 1)
  }
  const verified = await post<Replay>(page, '回滚后复验', path + '/replay')
  expect(verified.workload_digest).toBe(first.workload_digest)
  expect(verified.policy).toBe(before.policy)
  expect(verified.completed).toBe(first.completed)
  await button(page, '策略审计').click()
  await expect(page.getByRole('dialog')).toContainText('v' + verified.version)
  await button(page, '关闭窗口').click()
  const markdown = (await download(page, '实验报告')).toString('utf8')
  expect(markdown).toContain(run.id)
  await page.reload()
  await expect(button(page, '回滚后复验')).toBeVisible()
  const audit: Experiment = JSON.parse((await download(page, '实验 JSON')).toString('utf8'))
  expect(audit.actions.map((a) => a.kind)).toEqual([
    'replay',
    'preview',
    'shadow',
    'apply',
    'replay',
    'fault',
    'rollback',
    'replay',
  ])
  await page.screenshot({ path: info.outputPath('07-restored.png') })
  await button(page, '刷新状态').click()
  await expect(button(page, '回滚后复验')).toBeEnabled()
  await expect(page.getByText('回滚后', { exact: true })).toBeVisible()
  await button(page, '策略比较').click()
  await expect(button(page, '重新评价')).toHaveCount(0)
  await expect(page.getByText(/评分记录已锁定/)).toBeVisible()
  await denied(page, path + '/evaluate', { options: { goal: 'throughput' } }, 409, 'RATING_FROZEN')
  const preserved: Experiment = JSON.parse((await download(page, '实验 JSON')).toString('utf8'))
  expect(preserved.rating).toEqual(plan.rating)
  expect(preserved.actions).toEqual(audit.actions)
  await page.getByText('执行日志与参数', { exact: true }).click()
  const retry = await post<Experiment>(page, '按原参数重新运行', path + '/retry')
  expect(retry.id).not.toBe(run.id)
  expect(retry.request.snapshot_id).toBe(source.id)
  await expect(page.getByTitle(retry.id, { exact: true })).toBeVisible()
  await done(page)
  await expect(button(page, '重新评价')).toBeEnabled()
  await button(page, '验证与回滚').click()
  await expect(page.getByText(/快照中的策略版本已过期/)).toBeVisible()
  await expect(button(page, '应用策略')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('07-stale-retry.png') })
})

test('在线快照硬约束和时长扰动禁止写入，调整约束恢复资格', async ({ page }, info) => {
  await page.goto('/orbit')
  const source = await capture(page)
  if (source.snapshot.policy?.aging_interval_seconds) {
    await expect(page.getByText(/原入队时间用于优先级老化排序/)).toBeVisible()
  }
  const run = await post<Experiment>(page, '运行实验', '/experiments')
  await done(page)
  const path = '/experiments/' + run.id
  const proposal = run.request.policies.find((p) => p !== run.baseline)!
  await page.getByText('硬约束与生效门槛').click()
  await page.getByLabel(/P95 上限/).fill('0')
  const excluded = await post<Experiment>(page, '重新评价', path + '/evaluate')
  expect(excluded.rating?.recommended).toBeNull()
  expect(excluded.applicable).toEqual([])
  await expect(page.getByRole('heading', { name: '暂无可推荐策略' })).toBeVisible()
  await expect(page.getByText(/P95 超过上限/).first()).toBeVisible()
  await page.screenshot({ path: info.outputPath('08-hard-limits.png') })
  await button(page, '验证与回滚').click()
  await expect(button(page, '应用策略')).toHaveCount(0)
  await denied(page, path + '/preview', { policy: proposal }, 403, 'INELIGIBLE')
  await button(page, '策略比较').click()
  await page.getByText('硬约束与生效门槛').click()
  await page.getByLabel(/P95 上限/).fill('')
  const eligible = await post<Experiment>(page, '重新评价', path + '/evaluate')
  expect(eligible.applicable).toEqual([proposal])
  await button(page, '验证与回滚').click()
  await expect(button(page, '记录基线')).toBeEnabled()
  await page.getByText('运行参数', { exact: true }).click()
  await page.getByLabel(/时长扰动/).fill('5')
  await expect(page.getByText(/时长扰动会改变/)).toBeVisible()
  const tentative = await post<Experiment>(page, '运行实验', '/experiments')
  expect(tentative.request.params.jitter).toBe(0.05)
  await done(page)
  const result: Experiment = JSON.parse((await download(page, '实验 JSON')).toString('utf8'))
  expect(result.applicable).toEqual([])
  await button(page, '验证与回滚').click()
  await expect(button(page, '应用策略')).toHaveCount(0)
  await expect(page.getByText(/时长扰动改变了原始负载/)).toBeVisible()
  await denied(
    page,
    '/experiments/' + tentative.id + '/preview',
    { policy: proposal },
    403,
    'INELIGIBLE',
  )
  await fit(page)
  await page.screenshot({ path: info.outputPath('08-jitter.png') })
})

test('Lab 多种子、取消与重试、重新评价和历史', async ({ page }, info) => {
  await page.goto('/orbit')
  await page.getByLabel('工作负载来源').selectOption('synthetic')
  await page.getByLabel('作业数', { exact: true }).fill('384')
  await page.getByLabel(/随机种子/).fill('42, 43')
  const run = await post<Experiment>(page, '运行实验', '/experiments')
  const cancelled = await post<Experiment>(page, '取消实验', '/experiments/' + run.id + '/cancel')
  expect(cancelled.status).toBe('cancelled')
  const retry = await post<Experiment>(page, '重试实验', '/experiments/' + run.id + '/retry')
  expect(retry.id).not.toBe(run.id)
  expect(retry.request).toEqual(run.request)
  await done(page)
  await page.getByLabel('分析种子').selectOption('43')
  await page.getByLabel('纵轴指标').selectOption('jain_fairness')
  await page.getByLabel('横轴指标').selectOption('utilization')
  for (const goal of ['throughput', 'fairness', 'utilization', 'latency', 'custom']) {
    await page.getByLabel('评价目标').selectOption(goal)
    if (goal === 'custom') {
      await page.getByLabel('吞吐量权重').fill('4')
      await page.getByText('硬约束与生效门槛').click()
      await page.getByLabel(/P95 上限/).fill('0')
    }
    const rated = await post<Experiment>(page, '重新评价', '/experiments/' + retry.id + '/evaluate')
    expect(rated.request.options?.goal).toBe(goal)
    expect(rated.applicable).toEqual([])
    if (goal === 'custom') expect(rated.rating?.recommended).toBeNull()
  }
  await page.getByText('指标明细与评分贡献').click()
  await expect(page.getByRole('rowheader', { name: 'P99 等待 · s' })).toBeVisible()
  await page.getByText(/重复实验与稳定性/).click()
  await expect(page.getByText(/重复实验与稳定性.*2 份不同输入/)).toBeVisible()
  for (const width of [1440, 1093, 680, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await fit(page)
    await page.screenshot({
      path: info.outputPath('08-synthetic-' + width + '.png'),
    })
  }
  await button(page, '实验历史').click()
  await page.getByLabel('搜索实验').fill(run.id)
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /已取消/ })
    .click()
  await expect(button(page, '重试实验')).toBeVisible()
})

test('PAI 轨迹、原生场景及节点故障的真实 Lab 实验', async ({ page, demo }, info) => {
  await page.goto('/orbit')
  const sources = page.getByLabel('工作负载来源')
  await sources.selectOption('trace')
  const trace = await post<Experiment>(page, '运行实验', '/experiments')
  expect(trace.request.source).toBe('trace')
  await done(page)
  await page.screenshot({ path: info.outputPath('09-pai.png') })
  await sources.selectOption('scenario')
  const scenario = demo.scenarios.find((s) => s.policies.length >= 2) ?? demo.scenarios[0]
  expect(scenario).toBeDefined()
  await page.getByLabel(/^研究场景/).selectOption(scenario.id)
  const run = await post<Experiment>(page, '运行实验', '/experiments')
  expect(run.request.scenario).toEqual(scenario.id)
  await done(page)
  await page.screenshot({ path: info.outputPath('10-scenario.png') })
  await sources.selectOption('synthetic')
  await page.getByText('运行参数与节点故障').click()
  await page.getByLabel('模拟故障节点').selectOption('node-000')
  const fault = await post<Experiment>(page, '运行实验', '/experiments')
  expect(fault.request.params.fault_node).toEqual('node-000')
  await done(page)
  const result: Experiment = JSON.parse((await download(page, '实验 JSON')).toString('utf8'))
  expect(
    result.result?.results.some((r) =>
      r.timeline?.some((v) => v.node === 'node-000' && !v.capacity),
    ),
  ).toBe(true)
  await button(page, '决策轨迹').click()
  await expect(page.getByRole('heading', { name: '节点资源时间线' })).toBeVisible()
  await fit(page)
  await page.screenshot({ path: info.outputPath('11-node-offline.png') })
})

const legacyDir = process.env.ORBIT_LAB_FIXTURES
if (legacyDir) {
  test('Lab v1 和 v2 合同样例可以导入，但只支持仿真', async ({ page }, info) => {
    await page.goto('/orbit')
    for (const version of ['v1', 'v2']) {
      await button(page, '导入数据').click()
      await page
        .getByLabel('本地 JSON 文件')
        .setInputFiles(legacyDir + '/' + version + '-golden.json')
      const legacy = await post<Capture>(page, '校验并导入', '/snapshots/import')
      expect(legacy.snapshot.contract_version.endsWith('/' + version)).toBe(true)
      await expect(page.getByLabel(/^历史快照/)).toHaveValue(legacy.id)
      await expect(page.getByRole('heading', { name: '节点与设备' })).toBeVisible()
      await page.screenshot({
        path: info.outputPath('13-' + version + '.png'),
      })
      const run = await post<Experiment>(page, '运行实验', '/experiments')
      expect(run.request.policies).toEqual(['binpack', 'spread'])
      await done(page)
      await button(page, '验证与回滚').click()
      await expect(page.getByText(/此来源只支持研究/)).toBeVisible()
      await expect(button(page, '应用策略')).toHaveCount(0)
    }
  })
}

for (const kind of ['o6', 'storm'] as const) {
  const envName = 'ORBIT_' + kind.toUpperCase() + '_FILE'
  const file = process.env[envName]
  test(kind.toUpperCase() + ' 归档无损导入、来源关联与仿真隔离', async ({ page }, info) => {
    test.skip(!file, 'Set ' + envName + ' to a sanitized local JSON export')
    await page.goto('/orbit')
    const base = await capture(page)
    await button(page, '导入数据').click()
    await page.getByLabel('文件来源').selectOption(kind)
    await page.getByLabel('叠加到集群快照').selectOption(base.id)
    const buffer = await readFile(file!)
    await page.getByLabel('本地 JSON 文件').setInputFiles({
      name: kind + '.json',
      mimeType: 'application/json',
      buffer,
    })
    const imported = await post<Capture>(page, '校验并导入', '/snapshots/' + kind)
    expect(imported.online).toBe(false)
    expect(imported.base_id).toBe(base.id)
    expect(imported.history_digest).toMatch(/^[a-f0-9]{64}$/)
    expect(imported.snapshot.source).toBe('HISTORICAL')
    await expect(page.getByLabel('与历史快照比较')).toHaveValue(base.id)
    if (kind === 'o6') {
      const points = JSON.parse(buffer.toString('utf8')).items.length
      expect(imported.events).toHaveLength(points)
      await expect(page.getByRole('heading', { name: 'O6 设备历史' })).toBeVisible()
      expect((await page.getByRole('slider').boundingBox())?.width).toBeGreaterThan(400)
      await page.getByRole('slider').press('Home')
      await expect(page.getByText('第 1 次', { exact: true })).toBeVisible()
    } else {
      expect(imported.events?.some((e) => e.event === 'fault')).toBe(true)
      await expect(page.getByRole('table', { name: '故障与恢复事件' })).toBeVisible()
    }
    await expect(page.getByText(/新增或状态/)).toBeVisible()
    await fit(page)
    await page.screenshot({ path: info.outputPath('12-' + kind + '.png') })
    const run = await post<Experiment>(page, '运行实验', '/experiments')
    expect(run.request.snapshot_id).toBe(imported.id)
    await done(page)
    await button(page, '验证与回滚').click()
    await expect(button(page, '应用策略')).toHaveCount(0)
    await expect(button(page, '节点故障演练')).toHaveCount(0)
  })
}
