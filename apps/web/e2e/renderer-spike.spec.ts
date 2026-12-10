/**
 * E2E smoke-тест спайка рендерера (issue 7 из плана MVP).
 * Прогон: pnpm --filter @hexrealms/web exec playwright test
 * Требует: dev-сервер на BASE_URL (по умолчанию http://localhost:5173).
 */
import { expect, test } from "playwright/test";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:5173";

test("hex-сцена рендерится, гексы кликабельны, resize работает", async ({
  page,
  browser,
}) => {
  const consoleErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  await page.goto(BASE_URL);
  await expect(page.locator("#hud")).toContainText("HEXREALMS spike", {
    timeout: 15000,
  });

  // Canvas создан и имеет ненулевой размер.
  const canvas = page.locator("#app canvas");
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box!.width).toBeGreaterThan(100);
  expect(box!.height).toBeGreaterThan(100);

  // Клик по центру (там спавн) обновляет HUD.
  await page.mouse.click(box!.width / 2, box!.height / 2);
  await expect(page.locator("#hud")).toContainText("местность:");

  // Resize viewport — canvas следует (Phaser.Scale.RESIZE).
  await page.setViewportSize({ width: 500, height: 800 });
  await page.waitForTimeout(300);
  const box2 = await canvas.boundingBox();
  expect(Math.abs(box2!.width - 500)).toBeLessThanOrEqual(2);
  expect(Math.abs(box2!.height - 800)).toBeLessThanOrEqual(2);

  // Эмуляция touch-тапа (mobile viewport) не падает.
  const mobileCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const mpage = await mobileCtx.newPage();
  await mpage.goto(BASE_URL);
  await expect(mpage.locator("#hud")).toContainText("HEXREALMS spike", {
    timeout: 15000,
  });
  await mpage.touchscreen.tap(195, 422);
  await mpage.waitForTimeout(200);
  await mobileCtx.close();

  expect(consoleErrors).toEqual([]);
});
