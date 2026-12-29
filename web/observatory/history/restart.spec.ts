import { expect, test, type Page } from '@playwright/test'
import { execFile } from 'node:child_process'
import { randomInt, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { promisify } from 'node:util'

type Run = { pid: number; project: string; responses: Record<string, unknown> }
type Archive = { items: { seq: number; device: { task_id: string } }[]; next_before: number }
const dist = resolve('dist')

async function collect(): Promise<[Run, Run]> {
  const mini = resolve(process.env.OBS_MINI_ROOT || '../../../Convergence-Mini')
  const python =
    process.env.OBS_MINI_PYTHON ||
    resolve(mini, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) =>
      /^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|LANG|LC_ALL)$/i.test(name),
    ),
  )
  try {
    const { stdout } = await promisify(execFile)(
      python,
      ['-I', '-B', resolve('../../scripts/o6_history.py')],
      {
        cwd: mini,
        env,
        windowsHide: true,
      },
    )
    return JSON.parse(stdout)
  } catch (error) {
    const { stderr, code } = error as { stderr?: string; code?: string }
    const reason = stderr
      ?.split(/\r?\n/)
      .filter((line) => /^\w+(Error|Exception)\b|^Mini history|^The O6/.test(line))
      .map((line) => line.split(':')[0])
    throw new Error('O6 Mini sampler / ASGI failed: ' + (reason?.join(', ') || code))
  }
}

async function inspect(page: Page, run: Run, screenshot: string) {
  // Entirely intercepted loopback origin. No listener, no installed service or saved credentials.
  const origin = 'http://127.0.0.1:' + randomInt(49152, 65536)
  const key = randomUUID()
  const html = (await readFile(resolve(dist, 'index.html'), 'utf8')).replace(
    '</head>',
    '<meta name="observatory-mode" content="control"></head>',
  )
  const addresses = Object.keys(run.responses).filter((url) => url.includes('/history?'))
  const latest = addresses.find((url) => !url.includes('&before='))!
  const recent = run.responses[latest] as Archive
  const previous = latest + '&before=' + recent.next_before
  const older = run.responses[previous] as Archive
  const inventory = run.responses['/api/v1/observatory/workers/alpha/devices'] as {
    inventory_generation: number
    items: { last_seen_at: string }[]
  }
  const seen: string[] = []
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.name))
  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const reject = () => {
      errors.push('unexpected request')
      return route.abort()
    }
    if (url.origin !== origin || request.method() !== 'GET' || url.href.includes(key))
      return reject()
    if (path === '/observatory/')
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html })
    if (/^\/observatory\/(assets\/[\w.-]+|mark\.svg)$/.test(path))
      return route.fulfill({ path: resolve(dist, path.slice('/observatory/'.length)) })
    if (['/health', '/livez', '/readyz'].includes(path))
      return route.fulfill({ json: { status: 'ok', checks: {} } })
    if (request.headers()['x-api-key'] !== key) return reject()
    // Inventory and every history page come exclusively from Mini's actual ASGI replies.
    const address = path + url.search
    if (Object.hasOwn(run.responses, address)) {
      if (addresses.includes(address)) seen.push(address)
      return route.fulfill({ json: run.responses[address] })
    }
    if (path === '/api/v1/auth/whoami')
      return route.fulfill({ json: { kind: 'api_key', project_id: run.project, role: 'admin' } })
    if (path === '/api/v1/projects/current')
      return route.fulfill({ json: { id: run.project, name: '厂商与登录替身' } })
    if (path === '/api/v1/projects/' + run.project + '/quota')
      return route.fulfill({ status: 403, json: {} })
    if (['/api/v1/services', '/api/v1/tasks', '/api/v1/workers'].includes(path)) {
      const items = path.endsWith('/workers')
        ? [
            {
              id: 'alpha',
              inventory_generation: inventory.inventory_generation,
              inventory_updated_at: inventory.items[0].last_seen_at,
              cpu_total_millicores: 4000,
              memory_total_mb: 4096,
              hostname: 'alpha',
              status: 'online',
              gpu_count: 1,
              reserved_gpus: 1,
              running_tasks: 1,
              concurrency: 4,
              runtime_types: ['fake'],
              gpu_model: 'test-model',
              last_heartbeat_at: new Date().toISOString(),
              reserved_cpu: 1,
              cpu_allocatable_millicores: 4000,
              reserved_memory_mb: 256,
              memory_allocatable_mb: 4096,
              labels: {},
              taints: [],
            },
          ]
        : []
      return route.fulfill({
        json: { items, pagination: { next_cursor: null, total: items.length } },
      })
    }
    return reject()
  })

  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto(origin + '/observatory/')
  await page.getByLabel('项目 API Key').fill(key)
  await button('只读连接').click()
  await page.locator('.ol-node').first().click()
  await expect(button('历史回放')).toBeVisible()
  expect(seen).toEqual([])
  await button('历史回放').click()
  const dialog = page.getByRole('dialog', { name: '设备历史回放' })
  const last = recent.items.at(-1)!
  await expect(dialog).toContainText('观测 #' + last.seq + ' · 60/60')
  await expect(dialog).toContainText('任务 #' + last.device.task_id.slice(0, 8))
  await expect(dialog).toContainText('NVML')
  await expect(dialog).toContainText('61%')
  await page.screenshot({ path: screenshot })
  await button('上一条采样').click()
  await expect(dialog).toContainText('此时点无可用读数')
  await button('更早一页').click()
  await expect(dialog).toContainText('观测 #' + older.items[1].seq + ' · 2/2')
  await page.getByLabel('归档样本位置').press('Home')
  await expect(dialog).toContainText('观测 #' + older.items[0].seq + ' · 1/2')
  await expect(button('更早一页')).toBeDisabled()
  await button('返回最近页').click()
  await expect(dialog).toContainText('观测 #' + last.seq + ' · 60/60')
  expect(seen).toEqual([latest, previous, latest])
  expect(errors).toEqual([])
}

test('Mini sampler and ASGI survive process restart · vendor and auth doubles', async ({
  browser,
}, info) => {
  const [before, after] = await collect()
  expect(before.pid).not.toBe(after.pid)
  const pages = Object.keys(before.responses).filter((url) => url.includes('/history?'))
  expect(pages).toHaveLength(2)
  for (const url of pages) expect(after.responses[url]).toEqual(before.responses[url])
  for (const [i, run] of [before, after].entries()) {
    const page = await browser.newPage({
      viewport: { width: 1366, height: 768 },
      serviceWorkers: 'block',
    })
    try {
      await inspect(page, run, info.outputPath(i ? 'after.png' : 'before.png'))
    } finally {
      await page.close()
    }
  }
})
