import { test, expect, type Page } from '@playwright/test'
import { randomInt, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import type { Config, Snapshot, Entry, Action, Sample } from '../src/storm/model.ts'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function setup(page: Page) {
  const origin = 'http://127.0.0.1:' + randomInt(49152, 65536)
  const token = randomUUID(),
    ids = new Set<string>(),
    errors: string[] = []
  const inputs: Config[] = [],
    actions: Action[] = [],
    runs: Snapshot[] = []
  const state = { complete: false, fail: false, drop: false, unavailable: false }
  const presets = Array.from({ length: 10 }, (_, i) => {
    const id = String(i + 1).padStart(2, '0')
    const config: Config = {
      preset: id,
      seed: 42,
      nodes: 3,
      replicas: 2,
      slots: 5,
      profile: 'balanced',
      policy: 'pack',
      pattern: id === '08' ? 'atlas' : 'constant',
      count: 40,
      rate: 4,
      concurrency: 6,
      input_tokens: 128,
      output_tokens: 48,
      tenants: 2,
      stream: true,
      sla_ms: 1000,
      timeout_ms: 3000,
      speed: 128,
      faults: [],
    }
    return {
      id,
      name: [
        '平稳流量',
        '突发',
        '长短竞争',
        '单节点恢复',
        '网络退化',
        '多租户',
        '策略对照',
        'PAI 轨迹',
        '复合故障',
        '恢复一致性',
      ][i],
      description: '浏览器测试夹具 · 合成数据，仅供验证交互与视觉布局。',
      config,
    }
  })
  function sample(i: number): Sample {
    const q = { p50: i * 6, p95: 56 + (i % 13) * 4, p99: null }
    return {
      elapsed_ms: i * 100,
      waiting: 3,
      inflight: 4,
      metrics: {
        total: 40,
        ok: i,
        errors: 1,
        timeouts: 0,
        rps: 6 + Math.cos(i / 3) * 4,
        tokens_s: 87,
        goodput: 3,
        sla_rate: 0.88,
        error_rate: 0.1,
        timeout_rate: 0,
        ttft_ms: q,
        tpot_ms: q,
        itl_ms: q,
        e2e_ms: q,
        queue_ms: q,
      },
      replicas: Array.from({ length: 6 }, (_, j) => ({
        replica_id: 'r' + (j + 1),
        worker_id: 'w' + (1 + (j % 3)),
        profile: 'balanced',
        status: j === 4 ? 'fault' : 'ready',
        busy: j === 5 ? 8 : j === 4 ? 0 : (j + i) % 6,
        capacity: 5,
        queued: j === 5 ? 3 : 0,
        completed: i,
        faults: j === 4 ? ['latency'] : [],
      })),
    }
  }
  const events: Entry[] = []
  for (let i = 0; i < 37; i++) {
    events.push({ seq: events.length + 1, kind: 'sample', at_ms: i * 100, detail: sample(i) })
    events.push({
      seq: events.length + 1,
      kind: i === 10 || i === 34 ? 'fault' : i === 26 ? 'recovery' : i % 2 ? 'route' : 'request',
      at_ms: i * 100,
      detail: {
        request_id: 'req-' + Math.floor(i / 2),
        job_id: i === 36 ? 'example-job' : null,
        trace_id: i === 36 ? 'fixture-trace-18' : null,
        replica_id: 'r2',
        tenant: 't1',
        reason: 'pack',
        candidates: [
          {
            replica_id: 'r2',
            worker_id: 'w2',
            eligible: true,
            score: 1.52,
            reason: '测试候选得分',
          },
        ],
        api_key: token,
      },
    })
  }
  page.on('console', (msg) => {
    if (/same key|duplicate key|unique .?key.? prop/i.test(msg.text()))
      errors.push('duplicate React key')
  })
  page.on('pageerror', (e) => errors.push(e.name))
  await page.route('**/*', async (route) => {
    const req = route.request(),
      u = new URL(req.url()),
      path = u.pathname
    if (u.origin !== origin || u.href.includes(token)) {
      errors.push('origin')
      return route.abort()
    }
    if (path === '/storm') return route.fulfill({ path: resolve('dist/index.html') })
    if (/^\/(assets\/[\w.-]+|mark\.svg)$/.test(path))
      return route.fulfill({ path: resolve('dist', path.slice(1)) })
    const send = (json: unknown, status = 200) => route.fulfill({ json, status })
    if (req.method() === 'POST') {
      const headers = req.headers(),
        id = headers['x-action-id']
      if (
        headers['x-storm-token'] !== token ||
        !id ||
        ids.has(id) ||
        headers['content-type'] !== 'application/json'
      )
        errors.push('write contract')
      ids.add(id)
      if (state.fail)
        return send({ detail: [{ loc: ['config', 'rate'], msg: '请求校验失败' }] }, 422)
    }
    if (path === '/api/storm/catalog')
      return send({
        token,
        engine: 'native',
        network: 'native',
        presets,
        faults: ['latency', 'crash', 'lease'],
      })
    if (path === '/api/storm/runs') {
      if (req.method() === 'GET') return send({ runs })
      const config = req.postDataJSON() as Config
      inputs.push(config)
      runs.unshift({
        config,
        run_id: 'fixture-' + inputs.length,
        experiment_id: 'fixture',
        created_at: new Date().toISOString(),
        preset: config.preset,
        policy: config.policy,
        status: 'running',
        elapsed_ms: 3600,
        load_hash: 'fixture',
        sample: sample(36),
        metrics: sample(36).metrics,
        engine: 'native',
        network: 'native',
        atlas:
          config.pattern === 'atlas'
            ? {
                source: 'fixture',
                provenance: {},
                summary: {},
                jobs: [
                  {
                    job_id: 'example-job',
                    arrival_ms: 1,
                    start_ms: 2,
                    end_ms: 22,
                    worker_id: 'w2',
                    gpus: 1,
                    reason: null,
                  },
                  {
                    job_id: 'refused',
                    arrival_ms: 5,
                    start_ms: null,
                    end_ms: null,
                    gpus: 8,
                    worker_id: null,
                    reason: 'exceeds_node_slots',
                  },
                ],
              }
            : null,
        error: null,
        consistency: null,
      })
      return send(runs[0])
    }
    if (path === '/api/storm/compare')
      return send({
        left: runs.find((x) => x.run_id === u.searchParams.get('left')),
        right: runs.find((x) => x.run_id === u.searchParams.get('right')),
        same_load: true,
        delta: {},
      })
    const run = runs.find((r) => r.run_id === path.split('/')[4])
    if (!run) {
      errors.push('unknown route')
      return send({}, 404)
    }
    if (path.endsWith('/actions')) {
      const action = req.postDataJSON() as Action
      actions.push(action)
      run.status =
        action.action === 'stop' ? 'stopped' : action.action === 'pause' ? 'paused' : 'running'
    }
    if (path.endsWith('/events')) {
      if (state.drop || state.unavailable) {
        state.drop = false
        return send({ detail: '归档暂不可用' }, 503)
      }
      const rest = events.filter((e) => e.seq > Number(u.searchParams.get('after')))
      return send({ events: rest.slice(0, 50), more: rest.length > 50 })
    }
    if (path.endsWith('/export'))
      return route.fulfill({
        body: 'fixture',
        headers: { 'Content-Disposition': 'attachment; filename=fixture.csv' },
      })
    if (state.complete && run.status === 'running') run.status = 'completed'
    return send(run)
  })
  await page.goto(origin + '/storm')
  await expect(page.getByLabel('实验预设').locator('option')).toHaveCount(10)
  return { state, inputs, actions, runs, token, errors, events }
}

test('fixture · controls, trace, recovery, exact replay, export and viewport checks', async ({
  page,
}, info) => {
  const { state, inputs, actions, errors, token } = await setup(page)
  await page.screenshot({ path: info.outputPath('preview.png') })
  state.fail = true
  await button(page, '启动演练').click()
  await expect(page.getByRole('alert')).toContainText('请求校验失败')
  state.fail = false
  state.drop = true
  await button(page, '启动演练').click()
  await expect(page.getByRole('alert')).toContainText('归档暂不可用')
  await expect(page.locator('.st-list button')).toHaveCount(37)
  for (const [width, height] of [
    [1366, 768],
    [1920, 1080],
    [1093, 614],
  ]) {
    await page.setViewportSize({ width, height })
    await expect(page.locator('.st-replica')).toHaveCount(6)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).toBeTruthy()
    await expect(page.locator('.st-replica').last()).toBeInViewport()
    await page.screenshot({ path: info.outputPath('fixture-' + width + '.png') })
  }
  await button(page, '暂停').click()
  await button(page, '继续').click()
  await page.locator('.st-replica').filter({ hasText: 'r3' }).click()
  await button(page, '注入故障').click()
  await button(page, '确认注入').click()
  await page.getByLabel('调整每节点副本').selectOption('1')
  await button(page, '扩缩容').click()
  await page.locator('.st-list button').first().click()
  await expect(page.locator('.st-candidate')).toContainText('测试候选得分')
  await expect(page.locator('.st-detail')).not.toContainText(token)
  await button(page, '追踪同一请求').click()
  await expect(page.locator('.st-list button')).toHaveCount(1)
  await button(page, '停止').click()
  await expect(button(page, '回放')).toBeEnabled()
  await button(page, '定位事件 22').click()
  await expect(page.getByLabel('采样位置')).toHaveValue('11')
  await page.getByLabel('采样位置').press('Home')
  await expect(button(page, '上一帧')).toBeDisabled()
  await expect(page.locator('.st-status')).toContainText('历史回放')
  await button(page, '回放').click()
  await expect(page.getByLabel('采样位置')).not.toHaveValue('0')
  await button(page, '暂停回放').click()
  await button(page, '报告与导出').click()
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: '下载 CSV' }).click()
  expect((await download).suggestedFilename()).toMatch(/^(storm-fixture-1|fixture)\.csv$/)
  await button(page, '关闭').click()
  await button(page, '历史').click()
  await page.locator('.st-history button').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(inputs.length).toBe(1)
  expect(actions.map((a) => a.action)).toEqual(['pause', 'resume', 'inject', 'scale', 'stop'])
  expect(actions[2].replica_id).toBe('r3')
  expect(errors).toEqual([])
})
test('fixture · sequential A/B once, stopped A never starts B', async ({ page }) => {
  const { state, inputs, errors } = await setup(page)
  await page.getByLabel('实验预设').selectOption('07')
  await button(page, '顺序运行 A/B').click()
  await button(page, '停止 A/B').click()
  await expect(button(page, '回放')).toBeEnabled()
  expect(inputs.map((c) => c.policy)).toEqual(['pack'])
  state.complete = true
  await button(page, '顺序运行 A/B').click()
  await expect(page.getByRole('dialog')).toContainText('负载摘要一致')
  expect(inputs.map((c) => c.policy)).toEqual(['pack', 'pack', 'spread'])
  expect(inputs[2]).toEqual({ ...inputs[1], policy: 'spread' })
  expect(errors).toEqual([])
})
test('fixture · reject oversized PAI, preserve valid UTF-8 CSV', async ({ page }) => {
  const { inputs } = await setup(page)
  await page.getByLabel('实验预设').selectOption('08')
  const file = page.locator('input[type=file]')
  await file.setInputFiles({
    name: 'input.csv',
    mimeType: 'text/csv',
    buffer: Buffer.alloc(131073),
  })
  await expect(page.getByRole('alert')).toContainText('128 KiB')
  const csv =
    'job_id,num_inst,submit_time,num_gpu,gpu_type,duration\nexample-job,1,0,1,T4,1\nrefused,1,1,8,T4,3'
  await file.setInputFiles({ name: 'input.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
  await expect(button(page, '恢复内置')).toBeVisible()
  await button(page, '启动演练').click()
  await expect(button(page, '停止')).toBeVisible()
  expect(inputs[0].atlas_csv).toBe(csv)
  await button(page, '报告与导出').click()
  await expect(page.locator('.st-jobs')).toContainText('example-job')
  await expect(page.locator('.st-inspector')).toContainText('fixture-trace-18')
  await expect(page.locator('.st-jobstats')).toContainText('等待 1 ms')
  await button(page, '作业 example-job').press('End')
  await expect(page.locator('.st-inspector')).toContainText('超过单节点槽位容量')
  await expect(page.locator('.st-inspector')).toContainText('当前无该作业')
  await button(page, '作业 refused').press('Home')
  await button(page, '追踪合成请求 req-18 ↗').click()
  await expect(page.getByLabel('筛选事件')).toHaveValue('req-18')
  await expect(page.locator('.st-detail')).toContainText('fixture-trace-18')
  await button(page, '停止').click()
  await expect(button(page, '回放')).toBeEnabled()
  await button(page, '历史').click()
  await page.locator('.st-history button').first().click()
  await expect(page.locator('.st-run')).toContainText('自定义 PAI 转换')
  await button(page, '重新运行').click()
  await expect.poll(() => inputs.length).toBe(2)
  expect(inputs[1].atlas_csv).toBe(csv)
})
test('fixture · reload attaches to ongoing A without resuming the browser-only B intent', async ({
  page,
}) => {
  const { inputs, runs, errors } = await setup(page)
  await page.getByLabel('实验预设').selectOption('07')
  await button(page, '顺序运行 A/B').click()
  await expect(button(page, '停止 A/B')).toBeEnabled()
  await page.reload()
  await expect(button(page, '停止')).toBeEnabled()
  await expect(page.locator('.st-replica').last()).toContainText('5/5 +3')
  runs[0].status = 'completed'
  await expect(button(page, '回放')).toBeEnabled()
  expect(inputs.map((c) => c.policy)).toEqual(['pack'])
  expect(errors).toEqual([])
})
test('fixture · disappearing target cancels confirmation instead of redirecting an injection', async ({
  page,
}) => {
  const { runs, actions } = await setup(page)
  await button(page, '启动演练').click()
  await page.locator('.st-replica').filter({ hasText: 'r2' }).click()
  await button(page, '注入故障').click()
  expect(runs[0].sample.replicas.splice(1, 1)[0].replica_id).toBe('r2')
  await expect(button(page, '确认注入')).toBeDisabled()
  await button(page, '关闭').click()
  await button(page, '报告与导出').click()
  await expect(page.getByRole('link', { name: '下载 CSV' })).toHaveCount(0)
  await button(page, '关闭').click()
  await button(page, '停止').click()
  await expect(button(page, '回放')).toBeEnabled()
  expect(actions.map((a) => a.action)).toEqual(['stop'])
})
test('教学模式 · STORM historic selection never reissues controls or discloses credentials', async ({ page }) => {
  const { inputs, actions, errors, token } = await setup(page)
  await button(page, '启动演练').click()
  await page.locator('.st-list [data-kind=route]').first().click()
  await expect(button(page, '讲解此事件')).toHaveCount(0)
  await button(page, '停止').click()
  await button(page, '讲解此事件').click()
  const lesson = page.getByRole('dialog', { name: '教学模式' })
  await expect(lesson).toContainText('测试候选得分')
  await expect(lesson).not.toContainText(token)
  await button(page, '回到起点').click()
  await button(page, '关闭教学').click()
  await expect(page.locator('.st-candidate')).toContainText('测试候选得分')
  expect(inputs.length).toBe(1)
  expect(actions.map((a) => a.action)).toEqual(['stop'])
  expect(errors).toEqual([])
})

test('fixture · reduced-motion event focus and compact heatmap', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1093, height: 614 })
  await setup(page)
  await button(page, '启动演练').click()
  const edge = page.locator('.st-pulse [data-flash=route]')
  await expect(edge).toBeVisible()
  await expect(edge).toHaveCSS('animation-name', 'none')
  await edge.click()
  await expect(page.getByLabel('筛选事件')).toHaveValue('req-17')
  await button(page, '热力图').click()
  await expect(page.locator('.st-heat')).toBeInViewport()
  await expect(page.locator('.st-map')).toBeHidden()
  await button(page, '热力图').click()
  await expect(page.locator('.st-map')).toBeVisible()
})
test('fixture · one workspace after A/B and PAI; archived release requires cleared', async ({
  page,
}) => {
  const { state, runs, errors } = await setup(page)
  state.complete = true
  await page.getByLabel('实验预设').selectOption('07')
  await button(page, '顺序运行 A/B').click()
  await expect(page.getByRole('dialog')).toContainText('负载摘要一致')
  await button(page, '关闭').click()
  await expect(page.locator('.st-topology')).toHaveCount(1)
  await button(page, '热力图').click()
  await page.getByLabel('筛选事件').fill('req-7')
  await page.getByLabel('实验预设').selectOption('08')
  await button(page, '启动演练').click()
  await expect(button(page, '回放')).toBeEnabled()
  await expect(page.getByLabel('筛选事件')).toHaveValue('')
  await expect(button(page, '热力图')).toHaveAttribute('aria-pressed', 'false')
  await button(page, '报告与导出').click()
  await button(page, '追踪合成请求 req-18 ↗').click()
  await expect(page.locator('.st-topology')).toHaveCount(1)
  await expect(page.locator('.st-curves')).toHaveCount(1)
  await expect(page.locator('.st-rps svg')).toBeInViewport()
  const archived = runs[0]
  archived.sample.replicas[0].status = 'offline'
  for (const cleared of [false, undefined, true]) {
    archived.consistency = {
      cleared,
      ok: false,
      live_processes: 0,
      cleanup_errors: cleared === false ? ['TimeoutError'] : [],
      released: { ok: true, active_leases: 0, active_requests: cleared === false ? 1 : 0 },
    }
    await button(page, '历史').click()
    await page
      .locator('.st-history button')
      .filter({ hasText: archived.run_id.slice(-6) })
      .click()
    await expect(button(page, '回放')).toBeEnabled()
    await expect(page.locator('.st-topology')).toHaveCount(1)
    await expect(page.locator('.st-replica').first()).toContainText(cleared ? '已回收' : '离线')
    await expect(page.getByText(/回收已核验/)).toHaveCount(cleared ? 1 : 0)
    await expect(page.getByLabel('筛选事件')).toHaveValue('')
  }
  expect(errors).toEqual([])
})

test('fixture · interrupted polling cannot present old paused counts as current', async ({
  page,
}) => {
  const { runs, state } = await setup(page)
  await button(page, '启动演练').click()
  await button(page, '暂停').click()
  const live = page.locator('.st-clock [role=status]')
  await expect(live).toContainText('4 个在途请求继续执行')
  state.unavailable = true
  await expect(page.locator('.st-status')).toContainText('同步中断')
  await expect(live).toHaveCount(0)
  runs[0].sample.inflight = 0
  state.unavailable = false
  await expect(live).toHaveText('已暂停发压，当前无在途请求。')
})

test('fixture · run clock, observed throughput and non-streaming latency', async ({ page }) => {
  const { runs } = await setup(page)
  await button(page, '启动演练').click()
  await expect(button(page, '暂停')).toBeEnabled()
  const trend = page.getByLabel('趋势指标')
  await trend.selectOption('ttft')
  const clock = page.locator('.st-clock')
  await expect(clock).toHaveCount(0)
  runs[0].sample.observation_ms = 7200
  runs[0].observation_ms = 7200
  await button(page, '暂停').click()
  await expect(clock).toContainText('4 个在途请求继续执行')
  await expect(clock).toContainText('7.2 s')
  await expect(page.locator('.st-status')).toContainText('3.6 s')
  runs[0].sample.inflight = 0
  await expect(clock.getByRole('status')).toHaveText('已暂停发压，当前无在途请求。')
  await expect(clock).toContainText('7.2 s')
  await button(page, '继续').click()
  await expect(page.locator('.st-status')).toContainText('运行中')
  await expect(clock.getByRole('status')).toHaveCount(0)
  await button(page, '暂停').click()
  await expect(clock.getByRole('status')).toHaveText('已暂停发压，当前无在途请求。')
  await button(page, '停止').click()
  await expect(button(page, '回放')).toBeEnabled()
  await page.getByLabel('采样位置').press('Home')
  await expect(page.locator('.st-status')).toContainText('历史回放')
  await expect(clock).toHaveCount(0)
  await button(page, '返回结果').click()
  await page.getByLabel('传输方式').selectOption('false')
  await button(page, '启动演练').click()
  await expect(trend).toHaveValue('latency')
  await expect(trend.locator('option[value="ttft"]')).toBeDisabled()
})

test('fixture · zero duration and distinct heat states', async ({ page }) => {
  const { events, state } = await setup(page)
  events.splice(1)
  const sample = events[0].detail as Sample
  const statuses = ['starting', 'offline', 'released', 'fault']
  statuses.forEach((status, i) => {
    sample.replicas[i].status = status
  })
  state.complete = true
  await button(page, '启动演练').click()
  await expect(page.locator('.st-curves')).toContainText('当前只有一个采样时刻')
  await expect(page.locator('.st-axis')).toHaveCount(0)
  await button(page, '热力图').click()
  await expect(page.locator('.st-heat')).not.toContainText('0 s — 0 s')
  for (const [i, status] of statuses.entries()) {
    await expect(page.locator('.st-band').nth(i).locator('i')).toHaveAttribute('data-heat', status)
  }
})

test('fixture · engine queue requires a measured value and two readings for a delta', async ({
  page,
}, info) => {
  const { runs, events, state } = await setup(page)
  Object.assign(events.at(-1)!.detail, { queue_ms: 10, engine_queue_ms: 0 })
  Object.assign(events.at(-3)!.detail, { queue_ms: 5, engine_queue_ms: null })
  state.complete = true
  await page.getByLabel('实验预设').selectOption('07')
  await button(page, '顺序运行 A/B').click()
  await expect(page.getByRole('dialog')).toContainText('负载摘要一致')
  const row = page.locator('tr').filter({ hasText: '引擎排队 P95 ms' })
  await expect(row).toHaveCount(0)
  await button(page, '关闭').click()
  await page.locator('.st-list button').first().click()
  const evidence = page.locator('.st-evidence')
  await expect(evidence).toContainText('入口排队10 ms')
  await expect(evidence).toContainText('引擎排队0 ms')
  await page.locator('.st-list button').nth(1).click()
  await expect(evidence).toContainText('入口排队5 ms')
  await expect(evidence).not.toContainText('引擎排队')
  runs[0].metrics.engine_queue_ms = { p50: 0, p95: 0, p99: 0 }
  await button(page, '对照').click()
  await expect(row).toContainText('引擎排队 P95 ms')
  await expect(row.locator('progress')).toHaveCount(1)
  await expect(row.locator('td').last()).toHaveText('—')
  const dialog = page.getByRole('dialog')
  await expect(dialog.locator('.st-pair')).toBeVisible()
  const rows = dialog.locator('tbody tr')
  await expect(rows).toHaveCount(12)
  await expect(rows.first()).toBeInViewport({ ratio: 1 })
  await expect(rows.last()).toBeInViewport({ ratio: 1 })
  expect(
    await rows.evaluateAll((items) =>
      items.every((r) => parseFloat(getComputedStyle(r).fontSize) >= 12),
    ),
  ).toBeTruthy()
  await page.screenshot({ path: info.outputPath('compare-1366.png') })
  await page.setViewportSize({ width: 1093, height: 520 })
  expect(await dialog.evaluate((d) => d.scrollHeight > d.clientHeight)).toBeTruthy()
  await rows.last().scrollIntoViewIfNeeded()
  await expect(rows.last()).toBeInViewport({ ratio: 1 })
  await expect(button(page, '关闭')).toBeInViewport({ ratio: 1 })
})

test('fixture · pre-forward retry stays discoverable as a routing decision', async ({ page }) => {
  const { events } = await setup(page)
  Object.assign(events.at(-1)!, {
    kind: 'retry',
    detail: { request_id: 'req-18', replica_id: 'r2', reason: 'before_forward' },
  })
  await button(page, '启动演练').click()
  await button(page, '调度').click()
  const retry = page.locator('.st-list [data-kind=retry]')
  await expect(retry).toContainText('重选')
  await retry.click()
  await expect(page.locator('.st-evidence')).toContainText('排除该副本后重新选路一次')
})

test('fixture · fault baseline and unverified withdrawal are not recoveries', async ({ page }) => {
  const { events } = await setup(page)
  const kinds = ['baseline', 'heal', 'recovery', 'recovery']
  kinds.forEach((kind, i) => {
    const event = events[events.length - 1 - i * 2]
    Object.assign(event, {
      kind,
      detail: {
        fault_id: 'fault-' + i,
        replica_id: i === 3 ? 'r6' : 'r1',
        kind: 'latency',
        verified: i === 3,
      },
    })
  })
  await button(page, '启动演练').click()
  await button(page, '故障').click()
  const records = page.locator('.st-list')
  await records.locator('[data-kind=baseline]').click()
  await expect(page.locator('.st-evidence')).toContainText('注入前基线')
  const pending = records.locator('[data-kind=heal]')
  await expect(pending).toHaveCount(2)
  for (const index of [0, 1]) {
    await pending.nth(index).click()
    await expect(page.locator('.st-evidence')).toContainText('已撤销，待核验')
  }
  await expect(page.locator('.st-markers [data-pending=true]')).toHaveCount(2)
  await expect(page.locator('.st-markers [data-recovery=true]')).toHaveCount(2)
  await expect(page.locator('.st-pulse [data-flash=recovery]')).toHaveText('r6')
})

test('fixture · snapshot and sampled metrics keep their own clocks across polling and replay', async ({
  page,
}) => {
  const { events, runs } = await setup(page)
  const latest = events.at(-2)!.detail as Sample
  latest.metrics.rps = 17
  latest.observation_ms = 5100
  await button(page, '启动演练').click()
  await expect(button(page, '暂停')).toBeEnabled()
  const run = runs[0]
  run.watermark = events.length - 2
  run.sample.elapsed_ms = 3580
  run.sample.observation_ms = 5080
  run.sample.metrics.rps = 23
  const rate = page.locator('.st-metrics strong').first()
  await expect(rate).toHaveText('17')
  await expect(page.locator('.st-status')).toContainText('3.6 s')
  await expect(page.locator('.st-clock')).toContainText('5.1 s')
  run.watermark = events.length
  run.sample.elapsed_ms = 3650
  run.sample.observation_ms = 5150
  await expect(rate).toHaveText('23')
  await expect(page.locator('.st-status')).toContainText('3.65 s')
  await expect(page.locator('.st-curves h2')).toContainText('记录采样 3.6 s')
  await button(page, '停止').click()
  await expect(button(page, '回放')).toBeEnabled()
  await page.getByLabel('采样位置').press('Home')
  await expect(page.locator('.st-clock')).toHaveCount(0)
  await page.getByLabel('采样位置').press('End')
  await expect(rate).toHaveText('17')
  await expect(page.locator('.st-clock')).toContainText('5.1 s')
})

test('fixture · round-robin preview and verified early stop', async ({ page }, info) => {
  const { runs } = await setup(page)
  await page.getByLabel('节点', { exact: true }).fill('2')
  const workers = page.locator('.st-map article')
  await expect(workers).toHaveCount(2)
  await expect(workers.first().locator('.st-ghost')).toHaveText([/^r1/, /^r3/])
  await expect(workers.last().locator('.st-ghost')).toHaveText([/^r2/, /^r4/])
  await page.getByLabel('节点', { exact: true }).fill('3')
  await button(page, '启动演练').click()
  await expect(button(page, '暂停')).toBeEnabled()
  runs[0].consistency = {
    ok: false,
    cleared: true,
    planned: 40,
    unique_requests: 8,
    cleanup_errors: [],
    live_processes: 0,
    telemetry_errors: 1,
    released: { active_requests: 0, active_leases: 0 },
  }
  await button(page, '停止').click()
  await expect(button(page, '回放')).toBeEnabled()
  await button(page, '报告与导出').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('提前停止')
  await expect(dialog).toContainText('资源回收已核验')
  await expect(dialog).toContainText('遥测异常 1')
  await expect(dialog).not.toContainText('请检查完成数量')
  await page.screenshot({ path: info.outputPath('stop-report.png') })
})

test('fixture · history heat probe reads actual samples without moving replay', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  const { events, runs } = await setup(page)
  for (const e of events) if (e.kind === 'sample') (e.detail as Sample).replicas.splice(2)
  await page.getByLabel('节点', { exact: true }).fill('2')
  await page.getByLabel('每节点副本', { exact: true }).fill('1')
  await button(page, '启动演练').click()
  await expect(button(page, '暂停')).toBeEnabled()
  runs[0].sample.replicas.splice(2)
  runs[0].status = 'completed'
  await expect(button(page, '回放')).toBeEnabled()
  await button(page, '历史').click()
  // Reopening the same run must not expose the old controls or a partial heatmap.
  async function hold(pattern: RegExp) {
    let release!: () => void
    const ready = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(
      pattern,
      async (route) => {
        await ready
        await route.fallback()
      },
      { times: 1 },
    )
    return { started: page.waitForRequest(pattern), release }
  }
  const snapshot = await hold(/\/runs\/fixture-1$/)
  const second = await hold(/\/events\?after=50&/)
  await page.locator('.st-history button').click()
  try {
    await snapshot.started
    await expect(page.getByLabel('采样位置')).toBeDisabled()
    snapshot.release()
    // The first 25 samples start at 0 s, the final 36 at 0.1 s.
    await second.started
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(button(page, '热力图')).toHaveCount(0)
    await expect(page.locator('.st-status')).toContainText('读取历史 · 50 条事件')
  } finally {
    snapshot.release()
    second.release()
  }
  await expect(button(page, '回放')).toBeEnabled()
  await expect(page.getByLabel('采样位置')).toHaveValue('36')
  await button(page, '热力图').click()
  const probe = page.getByLabel('查看热图采样')
  await expect(probe).toHaveAttribute('max', '35')
  await probe.press('Home')
  await expect(page.locator('.st-probe')).toContainText('0.1 s')
  await expect(page.locator('.st-reading').first()).toContainText('完成 1')
  await page.locator('.st-band').first().locator('i').nth(12).hover()
  await expect(page.locator('.st-probe')).toContainText('1.3 s')
  await expect(page.locator('.st-reading').first()).toContainText('完成 13')
  await expect(page.locator('.st-band [data-point=true]')).toHaveCount(2)
  await expect(page.getByLabel('采样位置')).toHaveValue('36')
  await expect(page.locator('.st-rps svg')).toBeInViewport()
  await page.screenshot({ path: info.outputPath('history-1920.png') })
  await page.setViewportSize({ width: 1093, height: 614 })
  await expect(probe).toBeInViewport()
  await expect(page.locator('.st-band').last()).toBeInViewport()
  await page.screenshot({ path: info.outputPath('history-1093.png') })
})
