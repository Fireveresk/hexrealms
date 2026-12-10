/**
 * e2e-smoke клиентской оболочки (issue 17):
 * загрузка, HUD, создание мира, Phaser-канвас, навигация таб-баром,
 * мобильная раскладка.
 * Issue 8: e2e-сервер в own-auth — регистрируем игрока и кладём токен
 * в localStorage до загрузки; клиент сам создаёт мир.
 */
import { expect, test } from "playwright/test";
import { register } from "./helpers";

test.beforeEach(async ({ page, request }) => {
  const player = await register(request, "e2e-shell");
  await page.addInitScript((token) => {
    localStorage.setItem("hexrealms.token", token);
  }, player.token);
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

test("навигация: вкладка героя показывает статы и пустую экипировку (issue 7)", async ({ page }) => {
  await page.getByTestId("tab-hero").click();
  await expect(page.getByTestId("hero-screen")).toBeVisible();
  await expect(page.getByTestId("hero-stats")).toContainText("ур. 1");
  await expect(page.getByTestId("hero-equipment")).toContainText("— пусто —");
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
