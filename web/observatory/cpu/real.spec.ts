import { expect, test } from '@playwright/test'
test('CPU mode: stream, nonstream, archive, comparison, stop and start', async ({ page }) => {
  test.setTimeout(300000)
  page.setDefaultTimeout(45000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await page.goto(process.env.CONVERGENCE_ISOLATED === '1' ? 'http://127.0.0.1:18891/observatory/' : 'http://127.0.0.1:8891/observatory/')
  await expect(page.locator('meta[name=observatory-demo]')).toHaveAttribute('content', 'loopback')
  await click('进入隔离演示')
  await click('Gateway')
  const state = page.locator('.ocpu strong')
  await expect(state).toHaveText('已就绪', { timeout: 60000 })
  const outputs: string[] = [],
    ids: string[] = []
  for (const [mode, prompt] of [
    ['sse', '请用一句中文描述大海。'],
    ['json', '请列出三种水果。'],
  ]) {
    await page.getByLabel('输出方式').selectOption(mode)
    await page.getByLabel('生成上限').selectOption('32')
    await page.getByLabel('本机推理输入').fill(prompt)
    const reply = page.waitForResponse('**/v1/chat/completions', { timeout: 90000 })
    await click('发送')
    const response = await reply
    expect(response.status()).toBe(200)
    const id = await response.headerValue('x-observatory-request-id')
    expect(id).toBeTruthy()
    ids.push(id!)
    await expect(page.locator('.ocpu-result [role=status]')).toContainText('生成结束', {
      timeout: 90000,
    })
    outputs.push(await page.locator('.ocpu-result>div').innerText())
    expect(outputs.at(-1)?.trim().length).toBeGreaterThan(0)
    await expect(page.locator('.ot-detail header')).toContainText(id!, { timeout: 20000 })
    await expect(page.locator('.ot-detail')).toContainText('recorded', { timeout: 20000 })
    await expect(page.locator('.ot-detail')).toContainText('released')
    if (mode === 'sse') {
      await expect(page.locator('.ow-chip-token')).toBeVisible()
      await click('固定为对比基准')
    }
  }
  expect(outputs[0]).not.toBe(outputs[1])
  await expect(page.locator('.ot-compare')).toContainText('B − A')
  await click('取消对比')
  await click('历史归档')
  await page.getByLabel('搜索请求').fill(ids[0])
  await expect(page.locator('.ot-history')).toContainText('已连接', { timeout: 20000 })
  await expect(page.locator('.ot-detail header')).toContainText(ids[0])
  await page.getByLabel('链路回放倍速').selectOption('4')
  await click('回放链路')
  const head = page.locator('.ow-head')
  // A vertical SVG line has a zero-width bounding box, even with a visible stroke.
  await expect
    .poll(() => head.evaluate((el) => (el as SVGLineElement).getTotalLength()))
    .toBeGreaterThan(100)
  await expect(head).toHaveCSS('stroke-width', '2px')
  await expect(head).not.toHaveCSS('stroke', 'none')
  await expect(page.getByLabel('链路回放位置')).toHaveValue('1000', { timeout: 10000 })
  for (const [width, height] of [
    [1920, 1080],
    [1366, 768],
    [1280, 720],
    [1093, 614],
  ]) {
    await page.setViewportSize({ width, height })
    await expect
      .poll(() => page.locator('.obs-live').evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1)
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await click('停止模型')
  await expect(state).toHaveText('已停止', { timeout: 60000 })
  await expect(page.getByRole('button', { name: '发送', exact: true })).toBeDisabled()
  await click('启动模型')
  await expect(state).toHaveText('已就绪', { timeout: 90000 })
  await click('断开')
  expect(errors).toEqual([])
})
