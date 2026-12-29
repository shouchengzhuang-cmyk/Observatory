import { expect, test } from '@playwright/test'

test('isolated Gateway and lease recovery show actual correlated evidence', async ({ page }) => {
  test.setTimeout(90000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto(process.env.CONVERGENCE_ISOLATED === '1' ? 'http://127.0.0.1:18891/observatory/' : 'http://127.0.0.1:8891/observatory/')
  await expect(page.locator('meta[name=observatory-demo]')).toHaveAttribute('content', 'loopback')
  await button('进入隔离演示').click()
  await button('Gateway').click()
  for (const name of ['流式请求', '普通请求', '缺失模型']) {
    const result = page.waitForResponse('**/observatory-demo/probe')
    await button(name).click()
    const { request_id, status_code } = await (await result).json()
    expect(status_code).toBe(name === '缺失模型' ? 404 : 200)
    expect(request_id).toBeTruthy()
    await page.getByLabel('搜索请求').fill(request_id)
    await expect(page.locator('.ot-trace')).toHaveCount(1)
    if (name === '流式请求') {
      await expect(page.locator('.ow-chip-token')).toBeVisible()
      await expect(page.locator('.ot-notes')).toContainText('用量')
      for (const [width, height] of [
        [1366, 768],
        [1920, 1080],
        [1093, 614],
      ]) {
        await page.setViewportSize({ width, height })
        await expect
          .poll(() => page.locator('.ow-svg').evaluate((e) => e.getBoundingClientRect().height))
          .toBeGreaterThan(300)
        expect(
          await page.locator('.obs-live').evaluate((e) => e.scrollWidth - e.clientWidth),
        ).toBeLessThanOrEqual(1)
      }
      await button('回放链路').click()
      const range = page.getByLabel('链路回放位置')
      await expect.poll(async () => Number(await range.inputValue())).toBeGreaterThan(0)
      await button('暂停').click()
      await range.press('Home')
      await range.press('ArrowRight')
      await expect(range).toHaveValue('1')
      await button('继续').click()
      await range.press('End')
      await expect(button('回放链路')).toBeVisible()
      await page.locator('.ow-btn').click()
      await expect(page.locator('.ow-row-on')).toHaveCount(1)
    } else if (name === '普通请求') await expect(page.locator('.ow-chip-token')).toHaveCount(0)
    else await expect(page.locator('.ot-error').first()).toBeVisible()
    await page.getByLabel('搜索请求').clear()
  }
  await page.getByLabel('请求范围').selectOption('errors')
  await expect(page.locator('.ot-trace').first()).toBeVisible()
  await page.setViewportSize({ width: 1366, height: 768 })
  await button('租约过期').click()
  await button('恢复链').click()
  await expect(page.locator('.ot-check')).toContainText('续租被拒绝', { timeout: 30000 })
  await expect(page.locator('.ot-check')).toContainText('写回被拒绝')
  await expect(page.locator('.ot-attempt').nth(1)).toContainText('已完成', { timeout: 30000 })
  await page.locator('.ot-recovery summary').click()
  await button('决策证据').click()
  await expect(page.locator('.ol-detail')).toContainText('同机共享')
  await expect(page.locator('.ol-table').first()).toBeVisible()
  await button('断开').click()
  expect(errors).toEqual([])
})
