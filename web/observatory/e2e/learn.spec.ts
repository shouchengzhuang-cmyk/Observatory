import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { lab } from '../src/learn/records'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const source = resolve(process.env.OBS_LIVE_DIST ?? 'dist')
const base = 'http://127.0.0.1:18927/'
const errors: string[] = []
let pack: string, standalone: string

test.beforeAll(({}, info) => {
  test.setTimeout(120_000)
  const compile = (mode: string) => {
    const dir = join(info.project.outputDir, 'lesson-' + info.workerIndex, mode)
    execFileSync(process.execPath, [
      'build-learn.mjs',
      '--out',
      dir,
      ...(mode === 'pack' ? ['--pack'] : []),
    ])
    return pathToFileURL(join(dir, '教学模式.html')).href
  }
  pack = compile('pack')
  standalone = compile('standalone')
})
test.beforeEach(({ page }) => {
  errors.length = 0
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (e) => {
    if (e.type() === 'error') errors.push(e.text())
  })
})
test.afterEach(() => expect(errors).toEqual([]))

async function checkLayout(page: Page) {
  const overflow = await page.locator('.lucid').evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
}

test('教学模式 · disconnected file, same-second actions, projection, keyboard and reset', async ({
  page,
  context,
}) => {
  const network: string[] = []
  page.on('request', (r) => {
    if (!r.url().startsWith('file:')) network.push(r.url())
  })
  await context.setOffline(true)
  await page.goto(pack)
  await expect(page.locator('h1')).toHaveText('J1 到达')
  await expect(page.locator('.lc-counter')).toHaveText('第 1 / 11 步')
  await page.keyboard.press('Space')
  await expect(button(page, '暂停')).toBeVisible()
  await page.keyboard.press('Space')
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('h1')).toHaveText('J2 到达')
  await button(page, '首次分歧').click()
  await expect(page.locator('.lc-counter')).toHaveText('第 4 / 11 步')
  await expect(page.locator('.lc-board-title strong')).toHaveText([/J2 放在 N01/, /J2 放在 N02/])
  await button(page, '下一步').click()
  await expect(page.locator('h1')).toHaveText('J3 到达')
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('.lc-board').last()).toContainText('空闲 6 卡，单机最多 3 卡')
  await button(page, '投影模式').click()
  for (const [width, height] of [
    [1920, 1080],
    [1366, 768],
    [1093, 614],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height })
    await checkLayout(page)
    if (width >= 1000) await expect(page.locator('.lc-racks').last()).toBeInViewport({ ratio: 1 })
  }
  await button(page, '退出投影').click()
  await button(page, '讲解').click()
  await expect(page.locator('#lc-content')).toBeHidden()
  await button(page, '老师追问').click()
  await page.locator('summary').click()
  await expect(page.locator('details p')).toContainText('CPU')
  await button(page, '回到起点').click()
  await expect(page.locator('#lc-content')).toContainText('规则推导')
  await expect(page.getByLabel('步骤游标')).toHaveValue('1')
  await page.getByLabel('步骤游标').press('End')
  await expect(page.locator('.lc-note')).toHaveText([/J3 共等 0 秒/, /J3 共等 9 秒/])
  await button(page, '重新播放').click()
  await expect(page.getByLabel('步骤游标')).toHaveValue('1')
  await button(page, '暂停').click()
  await page.keyboard.press('Escape')
  await expect(page.locator('h1')).toHaveText('已关闭教学')
  await button(page, '重新打开教学').click()
  await expect(page.locator('h1')).toHaveText('J1 到达')
  expect(network).toEqual([])
})

test('教学模式 · both packaging forms, local paths, source pins, glossary and fallback copy', async ({
  page,
  context,
}) => {
  await context.setOffline(true)
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'clipboard', { value: undefined }),
  )
  await page.goto(pack + '#mini')
  await button(page, '首次分歧').click()
  await expect(page.locator('.lc-board-title strong')).toHaveText(['首选 B', '首选 A'])
  await button(page, '评分元组 · Tuple').click()
  await expect(page.locator('article')).toContainText('Score tuple')
  await expect(page.locator('article dt')).toHaveText(['工程定义', '举个例子', '项目用途'])
  await button(page, '源码与测试').click()
  await expect(page.getByRole('link', { name: '开始学习' })).toHaveAttribute(
    'href',
    './开始学习.html',
  )
  await expect(page.getByRole('link', { name: '本地源码' }).first()).toHaveAttribute(
    'href',
    './系统/Mini-AI-Cloud/scheduler/policies.py',
  )
  await expect(page.getByRole('link', { name: 'GitHub 源码' }).first()).toHaveAttribute(
    'href',
    /\/blob\/[0-9a-f]{40}\/scheduler\/policies\.py#L\d+$/,
  )
  await page.getByRole('button', { name: '复制定位' }).first().click()
  await expect(page.getByText('请按 Ctrl+C 或长按复制')).toBeVisible()
  await expect(page.getByRole('textbox').first()).toBeFocused()
  await page.getByRole('button', { name: /审批与回滚/ }).click()
  await expect(page.locator('.lc-strap')).toContainText('technical')
  await expect(page.locator('main')).toContainText('活动预留 0')
  await button(page, '证据边界').click()
  await expect(page.locator('#lc-content')).toContainText('证据/technical-experiment.json')
  await page.goto(standalone + '#mini')
  await button(page, '源码与测试').click()
  await expect(page.locator('a[href^="./"]')).toHaveCount(0)
  await expect(page.getByRole('textbox').first()).toHaveValue(/test_scheduler_policies.py/)
  await button(page, '关闭教学').click()
  await expect(page.locator('a')).toHaveCount(0)
})

test('教学模式 · mobile samples preserve ORBIT policy, historical approval and STORM distinctions', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await context.setOffline(true)
  await page.goto(standalone + '#orbit')
  await expect(page.locator('.lc-strap')).toContainText('technical')
  await button(page, '证据边界').click()
  await expect(page.locator('#lc-content')).toContainText('docs/data/technical-experiment.json')
  await button(page, '首次启动').click()
  await expect(page.locator('.lc-formula')).toContainText('(P, −D, −C, −M)')
  await checkLayout(page)
  await button(page, '切换至 mini-spread').click()
  await button(page, '首次启动').click()
  await expect(page.locator('.lc-formula')).toContainText('(D, P, R)')
  await page.getByRole('button', { name: /审批与回滚/ }).click()
  await page.getByLabel('步骤游标').press('End')
  await expect(page.locator('h1')).toContainText('v2')
  await expect(page.locator('main')).toContainText('活动预留 0')
  await page.getByLabel('步骤游标').press('ArrowLeft')
  await page.getByLabel('步骤游标').press('ArrowLeft')
  await expect(page.locator('.lc-board thead th')).toHaveText(['批次', '完成', '提交', '活动预留'])
  await expect(page.locator('.lc-board tbody tr')).toHaveText(['故障期间12120', '恢复后12120'])
  await checkLayout(page)
  await page.getByRole('button', { name: /STORM 故障/ }).click()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('.lc-stamp')).toContainText('#64')
  await expect(page.locator('.lc-board')).toContainText('副本离线')
  await checkLayout(page)
  await page.getByRole('button', { name: /双任务并行/ }).click()
  await page.getByLabel('步骤游标').press('End')
  await expect(page.locator('.lc-note')).toHaveText([/J4 共等 1 秒/, /J4 共等 0 秒/])
})

test('教学模式 · sample links follow same-tab navigation, buttons, history and reload', async ({
  page,
  context,
}) => {
  await context.setOffline(true)
  for (const file of [pack, standalone]) {
    await page.goto(file + '#control')
    const counter = page.locator('.lc-counter')
    await expect(counter).toHaveText('第 1 / 8 步')
    await page.getByLabel('步骤游标').press('End')
    await page.goto(file + '#mini')
    await expect(counter).toHaveText('第 1 / 6 步')
    await button(page, '播放').click()
    await page.getByRole('button', { name: /审批与回滚/ }).click()
    await expect(page).toHaveURL(file + '#control')
    await expect(button(page, '播放')).toBeVisible()
    await expect(counter).toHaveText('第 1 / 8 步')
    await page.goBack()
    await expect(counter).toHaveText('第 1 / 6 步')
    await page.goForward()
    await expect(counter).toHaveText('第 1 / 8 步')
    await page.reload()
    await expect(counter).toHaveText('第 1 / 8 步')
    await page.goto(file + '#constructor')
    await expect(page.locator('h1')).toHaveText('J1 到达')
  }
})

// Serve only the built static workbench and the same captured API result used by the lessons.
async function workbench(page: Page, summaryOnly = false) {
  const api: string[] = []
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.route('**/*', async (route) => {
    const request = route.request()
    const path = request.url().slice(base.length)
    if (request.url().startsWith(base)) {
      if (!path || path.startsWith('?'))
        return route.fulfill({ path: resolve(source, 'index.html') })
      if (/^(assets\/[\w.-]+|mark\.svg)$/.test(path))
        return route.fulfill({ path: resolve(source, path) })
    }
    api.push(request.method() + ' ' + path)
    if (path === 'orbit/v1/status') return route.fulfill({ json: {} })
    if (path === 'lab/v1/compare') {
      const run = structuredClone(lab[0])
      if (summaryOnly)
        for (const side of Object.values(run.results)) {
          side.trace_available = false
          side.events = []
        }
      return route.fulfill({ json: run })
    }
    return route.abort()
  })
  return api
}

test('教学模式 · direct route mounts without executing the professional default POST', async ({
  page,
}) => {
  const api = await workbench(page)
  await page.goto(base + '?learn=1#mini')
  await expect(page.locator('h1')).toContainText('哪些节点能接')
  await button(page, '下一步').click()
  await button(page, '源码与测试').click()
  await expect(page.getByRole('link', { name: '本地源码' })).toHaveCount(0)
  await page.getByRole('button', { name: /审批与回滚/ }).click()
  await expect(page).toHaveURL(base + '?learn=1#control')
  await page.goto(base + '?learn=1#mini')
  await expect(page.locator('h1')).toContainText('哪些节点能接')
  await button(page, '关闭教学').click()
  await expect(page.getByRole('link', { name: '打开专业工作台' })).toBeVisible()
  expect(api).toEqual([])
})

test('教学模式 · close keeps the professional lab selection and issues no new requests', async ({
  page,
}) => {
  const api = await workbench(page)
  await page.goto(base)
  await expect(page.getByLabel('时间游标')).toHaveValue('1')
  await expect(page.getByLabel('选中任务')).toHaveValue('3')
  await button(page, '使用说明').click()
  const launch = button(page, '教学模式')
  await launch.click()
  const dialog = page.getByRole('dialog', { name: '教学模式' })
  await expect(dialog.locator('.lc-counter')).toHaveText('第 6 / 11 步')
  await expect(dialog).toContainText('进入时快照')
  await dialog.getByRole('button', { name: '上一步' }).click()
  await page.keyboard.press('ArrowLeft')
  await expect(dialog.locator('h1')).toHaveText('首次分歧 · J2')
  await dialog.getByRole('button', { name: /审批与回滚/ }).click()
  await expect(dialog.locator('.lc-counter')).toHaveText('第 1 / 8 步')
  await expect(page).toHaveURL(base)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(launch).toBeFocused()
  await button(page, '关闭').click()
  await expect(page.getByLabel('时间游标')).toHaveValue('1')
  await expect(page.getByLabel('选中任务')).toHaveValue('3')
  expect(api.filter((s) => s.startsWith('POST'))).toEqual(['POST lab/v1/compare'])
  await button(page, '重新运行').click()
  await expect.poll(() => api.filter((s) => s.startsWith('POST')).length).toBe(2)
})

test('教学模式 · summary-only runs warn before showing a sample instead of inventing a trace', async ({
  page,
}) => {
  await workbench(page, true)
  await page.goto(base)
  await button(page, '使用说明').click()
  await expect(page.getByText(/当前没有完整的双侧轨迹/)).toBeVisible()
  await button(page, '教学模式').click()
  const dialog = page.getByRole('dialog', { name: '教学模式' })
  await expect(dialog).toContainText('离线样本')
  await expect(dialog.getByRole('button', { name: '当前快照' })).toHaveCount(0)
  await button(page, '关闭教学').click()
  await expect(dialog).toHaveCount(0)
})
