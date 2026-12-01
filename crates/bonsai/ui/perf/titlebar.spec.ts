import { expect, test } from "@playwright/test"

test("the title bar keeps search and window controls usable at maximum zoom", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 480 })
  await page.goto("/marketplace?rows=8&zoom=2&plugin-wrote")
  const titlebar = page.locator('[data-window-corner="top"]')
  const close = titlebar.getByRole("button", { name: "Close", exact: true })
  const search = titlebar.getByRole("button", { name: /Search, paste a link/ })
  const shortcut = search.locator('[data-component="kbd"]')
  await expect(titlebar.getByRole("button", { name: "Stop all plugins" })).toBeVisible()
  await expect(shortcut).toHaveCount(1)
  await expect(shortcut).toBeHidden()
  await expect(close).toBeInViewport({ ratio: 1 })
  await search.click()
  await expect(page.getByRole("dialog", { name: "Command bar" })).toBeVisible()
  await page.keyboard.press("Escape")

  await page.setViewportSize({ width: 1280, height: 720 })
  await expect(shortcut).toBeVisible()
  await expect(close).toBeInViewport({ ratio: 1 })
})
