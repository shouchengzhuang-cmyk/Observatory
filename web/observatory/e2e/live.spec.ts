import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'

// Fully local contract fixtures. The real Mini+Worker smoke runs separately.
const base = 'http://127.0.0.1:38901/prefix/'
const dist = resolve(process.env.OBS_LIVE_DIST ?? 'dist')
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const now = '2026-11-08T14:23:36Z'
const taskId = 'task-347ab'
const project = 'project-1'
const worker = 'test-gpu-n01'
const job = {
  id: taskId,
  project_id: project,
  status: 'queued',
  runtime_type: 'fake',
  gpu_count: 4,
  worker_id: worker,
  gpu_memory_mb: 0,
  cpu_millicores: 2000,
  memory_limit_mb: 8192,
  created_at: now,
  queued_at: now,
  priority: 8,
  retry_count: 0,
  max_retries: 2,
  recovery_count: 0,
  preemption_count: 0,
  gpu_device_ids: [],
  image: 'test-image',
}
const host = {
  id: worker,
  hostname: 'host1',
  status: 'online',
  gpu_count: 4,
  reserved_gpus: 3,
  gpu_model: 'FAKE-GPU',
  running_tasks: 1,
  concurrency: 8,
  runtime_types: ['fake'],
  last_heartbeat_at: now,
  reserved_cpu: 3,
  cpu_allocatable_millicores: 8000,
  cpu_total_millicores: 8000,
  reserved_memory_mb: 1024,
  memory_allocatable_mb: 16384,
  memory_total_mb: 16384,
  inventory_generation: 9,
  inventory_updated_at: now,
  labels: { zone: 'east' },
  taints: [],
}
const svc = {
  id: 'service-a',
  project_id: project,
  name: 'demo-service',
  runtime: 'test',
  runtime_type: 'fake',
  status: 'ready',
  model: 'fixture-model',
  healthy_replicas: 1,
  actual_replicas: 1,
  desired_replicas: 1,
  generation: 1,
  gpu_count: 1,
  cpu_millicores: 1000,
  memory_mb: 1024,
  tensor_parallel_size: 1,
  updated_at: now,
}
const limits = {
  max_running_tasks: 8,
  max_queued_tasks: 12,
  max_cpu_millicores: 9000,
  max_memory_mb: 32768,
  max_gpus: 6,
  max_services: 4,
  max_service_replicas: 8,
  max_nvidia_gpus: 6,
  max_ascend_npus: 0,
  max_artifact_bytes: null,
}
const usage = {
  running_tasks: 1,
  queued_tasks: 1,
  reserved_cpu_millicores: 3000,
  reserved_memory_mb: 1024,
  reserved_gpus: 3,
  service_count: 1,
  service_replicas: 1,
  reserved_nvidia_gpus: 3,
  reserved_ascend_npus: 0,
  artifact_bytes: 0,
  daily_settled_cost: 0,
  daily_reserved_cost: 0,
  accounting_date: '2026-11-08',
}
const list = (items: unknown[], next_cursor: string | null = null, total = items.length) => ({
  items,
  pagination: { next_cursor, total },
})

async function setup(page: Page, role = 'owner', demo = false, idle = false) {
  const key = randomUUID()
  const state = {
    role,
    deny: false,
    refuseInventory: false,
    outage: false,
    foreign: false,
    snapshot: true,
    large: false,
    idle,
    sample: 0,
    stalled: false,
    requests: [] as string[],
    errors: [] as string[],
  }
  page.on('pageerror', (error) => state.errors.push(error.message))
  const html = (await readFile(resolve(dist, 'index.html'), 'utf8')).replace(
    '</head>',
    '<meta name="observatory-mode" content="control">' +
      (demo ? '<meta name="observatory-demo">' : '') +
      '</head>',
  )
  await page.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname.substring('/prefix/'.length)
    if (!url.href.startsWith(base) || url.href.includes(key)) {
      state.errors.push('external request')
      return route.abort()
    }
    if (path === 'observatory/')
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html })
    if (path.startsWith('observatory/assets/') || path === 'observatory/mark.svg')
      return route.fulfill({ path: resolve(dist, path.slice('observatory/'.length)) })
    state.requests.push(req.method() + ' ' + path)
    const send = (json: unknown, status = 200) => route.fulfill({ status, json })
    if (req.method() !== 'GET' && !demo) state.errors.push('write request')
    if (path === 'observatory-demo/session' && demo) return send({ api_key: key })
    if (path === 'health' || path === 'livez' || path === 'readyz') {
      if (req.headers()['x-api-key']) state.errors.push('credential on health')
      return send({ status: 'ok', checks: { postgresql: 'ok', redis: 'ok' } })
    }
    if (req.headers()['x-api-key'] !== key) state.errors.push('missing key')
    if (state.deny) return send({}, 401)
    if (path === 'observatory-demo/submit' && demo) return send({ task_ids: [taskId] })
    if (path === 'observatory-demo/logout' && demo) return route.fulfill({ status: 204 })
    if (path === 'api/v1/auth/whoami')
      return send({ kind: 'api_key', project_id: project, role: state.role })
    if (path === 'api/v1/projects/current') return send({ id: project, name: '测试项目' })
    if (path === 'api/v1/projects/' + project + '/quota')
      return send({ project_id: project, limits, state: usage })
    if (path === 'api/v1/workers' && state.refuseInventory) return send({}, 403)
    if (path === 'api/v1/workers')
      return send(list([host, { ...host, id: 'test-gpu-n02', reserved_gpus: 1 }]))
    if (path === 'api/v1/services') return send(list([svc]))
    if (path === 'api/v1/services/service-a/replicas')
      return send({
        service_id: svc.id,
        items: [
          {
            id: 'replica-a',
            ordinal: 0,
            status: 'running',
            health: 'healthy',
            worker_id: worker,
            active_requests: 3,
            last_health_at: now,
            health_failure_count: 0,
          },
        ],
      })
    if (path === 'api/v1/tasks') {
      if (state.idle) return send(list([{ ...job, status: 'succeeded' }]))
      if (state.stalled) {
        await new Promise((r) => setTimeout(r, 750))
        return send(list([{ ...job, id: 'stale-job' }]))
      }
      if (state.outage) return send({}, 503)
      if (state.foreign) return send(list([{ ...job, id: 'wrong-project', project_id: 'another' }]))
      if (state.large) {
        const start = Number(url.searchParams.get('cursor') ?? 0)
        return send(
          list(
            Array.from({ length: 250 }, (_, i) => ({ ...job, id: 'batch-' + (start + i) })),
            start < 750 ? String(start + 250) : null,
            1000,
          ),
        )
      }
      if (!url.searchParams.has('cursor')) return send(list([job], 'page2', 2))
      return send(list([job, { ...job, id: 'job-2', status: 'running' }], null, 2))
    }
    if (path.endsWith('/scheduling'))
      return send({
        task_id: taskId,
        state: 'waiting',
        attempts_total: 1,
        considered_workers: 1,
        rejections: { insufficient_gpu: 1 },
        latest_attempt_at: now,
      })
    if (path.endsWith('/timeline')) {
      const event = { sequence: 1, status: 'queued', event_type: 'task.queued', created_at: now }
      return send({ task_id: taskId, events: [event, event] })
    }
    if (path.endsWith('/logs'))
      return send({
        task_id: taskId,
        pagination: { total: 1 },
        logs: [
          {
            sequence: 1,
            stream: 'stdout',
            timestamp: now,
            content: '<img src=x onerror=alert(1)>',
          },
        ],
      })
    if (path.endsWith('/devices'))
      return send({
        worker_id: worker,
        inventory_generation: 9,
        items: [
          {
            device_index: 0,
            vendor: 'nvidia',
            accelerator_kind: 'gpu',
            model: 'TEST-CARD',
            health: state.sample === 2 ? 'unhealthy' : 'healthy',
            fake: state.sample === 0,
            telemetry:
              state.sample === 1
                ? { source: 'nvml', sampled_at: now, utilization_pct: 42, power_w: 91 }
                : null,
            memory_total_mb: 4096,
            memory_free_mb: state.sample === 2 ? 2048 : 0,
            last_seen_at: now,
            reserved: true,
            task_id: taskId,
          },
        ],
      })
    if (path.endsWith('/decisions'))
      return send({
        task_id: taskId,
        reservations: [],
        items: [
          {
            id: 'candidate-a',
            created_at: now,
            policy: 'binpack',
            outcome: 'rejected',
            effective_priority: 8,
            snapshot: state.snapshot
              ? {
                  policy_version: 'mini.choose_placement/v1',
                  worker_count: 1,
                  captured_at: now,
                  request: job,
                  candidates: [
                    {
                      worker_id: worker,
                      rank: null,
                      reason: 'insufficient_gpu',
                      cpu_available_millicores: 4000,
                      memory_available_mb: 1024,
                      gpu_available: 1,
                      running_tasks: 1,
                      concurrency: 8,
                    },
                  ],
                }
              : null,
          },
        ],
      })
    state.errors.push('unexpected: ' + path)
    return send({}, 404)
  })
  await page.goto(base + 'observatory/')
  if (demo) await button(page, '进入隔离演示').click()
  else {
    await page.getByLabel('项目 API Key').fill(key)
    await button(page, '只读连接').click()
  }
  await expect(page.locator('.ol-project')).toContainText('测试项目')
  return state
}

test('project boundary, role downgrade, no credential persistence', async ({ page }) => {
  const state = await setup(page, 'viewer')
  await expect(page.getByText('全局库存受限')).toBeVisible()
  await expect(page.locator('.ol-task')).toHaveCount(2)
  expect(
    state.requests.some((path) => path.includes('workers') || path.endsWith('/quota')),
  ).toBeFalsy()
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0)
  state.foreign = true
  await button(page, '刷新').click()
  await expect(page.locator('.ol-task')).toHaveCount(0)
  await expect(page.getByText('wrong-project')).toHaveCount(0)
  state.role = 'member'
  await button(page, '刷新').click()
  await expect(page.getByText(/权限已变化/)).toBeVisible()
  await expect(page.locator('.ol-project')).toHaveCount(0)
  expect(state.errors).toEqual([])
})

test('device, decision, missing evidence, lifecycle and service links', async ({ page }) => {
  const state = await setup(page)
  await page.locator('.ol-node').first().click()
  await expect(page.getByText(/TEST-CARD/)).toBeVisible()
  await page.locator('.ol-devices button').click()
  await expect(page.locator('.ol-detail li')).toHaveCount(1)
  expect(state.requests.some((path) => path.endsWith('/logs'))).toBeFalsy()
  await button(page, '决策证据').click()
  await expect(page.locator('.ol-table')).toContainText('可用 GPU 不足')
  state.snapshot = false
  await button(page, '刷新').click()
  await expect(page.getByText(/没有决策时刻/)).toBeVisible()
  await expect(page.locator('.ol-table')).toHaveCount(0)
  await button(page, '按需读取日志').click()
  await expect(page.locator('pre')).toContainText('<img')
  await expect(page.locator('pre img')).toHaveCount(0)
  await button(page, '服务与配额').click()
  await page.getByRole('button', { name: /demo-service/ }).click()
  await expect(page.getByText(/3 个在途请求/)).toBeVisible()
  await page.keyboard.press('Control+k')
  await page.getByLabel('搜索命令和对象').fill('task-347ab')
  await page.keyboard.press('Enter')
  await expect(page.locator('.ol-detail')).toContainText(taskId)
  expect(state.errors).toEqual([])
})

test('duplicate rows, transient failure, reconnect, stale HTTP reads, 401', async ({ page }) => {
  const state = await setup(page)
  await expect(page.locator('.ol-task')).toHaveCount(2)
  state.outage = true
  await button(page, '刷新').click()
  await expect(page.getByText(/已过期/).first()).toBeVisible()
  await expect(page.locator('.ol-task')).toHaveCount(2)
  state.outage = false
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.getByText(/已过期/)).toHaveCount(0)
  state.stalled = true
  await Promise.all([
    page.waitForRequest((r) => r.url().includes('/tasks?')),
    button(page, '刷新').click(),
  ])
  state.stalled = false
  await button(page, '刷新').click()
  await page.waitForTimeout(900)
  await expect(page.locator('.ol-task')).toHaveCount(2)
  state.deny = true
  await button(page, '刷新').click()
  await expect(page.getByText(/凭据无效/)).toBeVisible()
  await expect(page.locator('.ol-node')).toHaveCount(0)
  expect(state.errors).toEqual([])
})

test('1,000-task cursor search, reduced motion and narrow displays', async ({ page }) => {
  const state = await setup(page)
  state.large = true
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await button(page, '刷新').click()
  await button(page, '任务').click()
  await page.getByLabel('搜索任务').fill('batch-999')
  await expect(page.locator('.ol-task')).toHaveCount(1)
  await button(page, '集群总览').click()
  for (const width of [1920, 1366, 1093, 768, 390]) {
    await page.setViewportSize({ width, height: 768 })
    expect(await page.locator('.obs-live').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    )
  }
  expect(state.errors).toEqual([])
})

test('isolated session only allows explicit demo submissions and logout', async ({ page }) => {
  const state = await setup(page, 'owner', true)
  await expect(page.getByText('SQLite')).toBeVisible()
  await button(page, '提交排队实验').click()
  await expect(page.locator('.ol-detail')).toContainText(taskId)
  await button(page, '断开').click()
  await expect
    .poll(() => state.requests.filter((p) => p.startsWith('POST')))
    .toEqual([
      'POST observatory-demo/session',
      'POST observatory-demo/submit',
      'POST observatory-demo/logout',
    ])
  expect(state.errors).toEqual([])
})

test('403 clears inventory without replaying the denied route on refresh', async ({ page }) => {
  const state = await setup(page)
  await expect(page.locator('.ol-node')).toHaveCount(2)
  state.refuseInventory = true
  await button(page, '刷新').click()
  await expect(page.locator('.ol-node')).toHaveCount(0)
  const reads = () => state.requests.filter((path) => path === 'GET api/v1/workers').length
  const before = reads()
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await button(page, '任务').click()
  await button(page, '集群总览').click()
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/tasks?')),
    button(page, '刷新').click(),
  ])
  expect(reads()).toBe(before)
  await expect(page.locator('.ol-task')).toHaveCount(2)
  expect(state.errors).toEqual([])
})

test('idle project reports zero peak without nonzero bars', async ({ page }) => {
  const state = await setup(page, 'owner', false, true)
  await expect(page.locator('.ol-history small')).toContainText('峰值 0')
  await expect(page.locator('.ol-sample').first()).toHaveAttribute('height', '0')
  expect(state.errors).toEqual([])
})

test('device history keeps absent telemetry separate from zero and Fake', async ({
  page,
}, testInfo) => {
  const state = await setup(page)
  state.sample = 1
  await page.locator('.ol-node').first().click()
  const chart = page.locator('.odh-root')
  await expect(chart).toContainText('42%')
  await chart.press('Home')
  await expect(chart).not.toContainText('历史 1/1')
  state.sample = 2
  await button(page, '刷新').click()
  await expect(chart).toContainText('健康 healthy→unhealthy')
  await expect(chart).toContainText('无厂商遥测')
  await expect(chart).toContainText('50%')
  expect((await chart.locator('svg').boundingBox())!.width).toBeGreaterThan(150)
  await chart.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('device-history.png') })
  await chart.press('Home')
  await expect(chart).toContainText('历史')
  await expect(chart).toContainText('91W')
  await chart.press('End')
  state.sample = 0
  await button(page, '刷新').click()
  await expect(chart).toContainText('模拟')
  await expect(chart).not.toContainText('91W')
  await expect(chart.locator('input')).toHaveAttribute('max', '0')
  expect(state.errors).toEqual([])
})
