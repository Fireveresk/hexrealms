/**
 * e2e-smoke клиентской оболочки (issue 17):
 * загрузка, HUD, создание мира, Phaser-канвас, навигация таб-баром,
 * мобильная раскладка.
 */
import { expect, test } from "playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

test("оболочка: HUD, канвас карты и таб-бар загружаются", async ({ page }) => {
  await expect(page.getByTestId("hud")).toBeVisible();
  await expect(page.getByTestId("hud-gold")).toContainText("◈");
  await expect(page.getByTestId("map-canvas").locator("canvas")).toBeVisible();
  await expect(page.getByTestId("tabbar")).toBeVisible();
  // Мир создан/загружен: HUD показывает позицию.
  await expect(page.getByTestId("hud-position")).toBeVisible();
});

test("навигация: вкладка боя показывает заглушку без активного боя", async ({ page }) => {
  await page.getByTestId("tab-battle").click();
  await expect(page.getByTestId("battle-empty")).toBeVisible();
  await page.getByTestId("tab-map").click();
  await expect(page.getByTestId("map-screen")).toBeVisible();
});

test("мобильная раскладка: 390×844, таб-бар у нижнего края", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const tabbar = page.getByTestId("tabbar");
  await expect(tabbar).toBeVisible();
  const box = await tabbar.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y + box!.height).toBeGreaterThan(800);
});
