/**
 * Экраны входа/регистрации/меню/выбора мира (issue #7): полный путь
 * регистрация → меню → одиночная игра → новый мир → карта.
 * Сетевой режим открывает арену PvP (issue #8), кампания — заглушка #12.
 */
import { expect, test } from "playwright/test";
import { API } from "./helpers";

const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

test("регистрация через UI → меню → одиночный режим → новый мир → карта", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");

  // Без токена — экран входа.
  await expect(page.getByTestId("auth-screen")).toBeVisible();
  await page.getByTestId("auth-toggle").click(); // переключить на регистрацию
  await page.getByTestId("auth-email").fill(`ui-${suffix}@e2e.hexrealms`);
  await page.getByTestId("auth-password").fill("пароль-123456");
  await page.getByTestId("auth-submit").click();

  // Меню режимов.
  await expect(page.getByTestId("menu-screen")).toBeVisible();

  // Сетевой режим → арена PvP (issue #8).
  await page.getByTestId("menu-network").click();
  await expect(page.getByTestId("arena-screen")).toBeVisible();
  await page.getByTestId("arena-back").click();
  await expect(page.getByTestId("menu-screen")).toBeVisible();
  // Кампания (issue #12): создаётся мир с цепочкой заданий — открывается
  // карта, в HUD трекер первого задания.
  await page.getByTestId("menu-campaign").click();
  await expect(page.getByTestId("hud")).toBeVisible();
  await expect(page.getByTestId("quest-tracker")).toContainText("Охота");
  await page.getByTestId("tab-menu").click();
  await expect(page.getByTestId("menu-screen")).toBeVisible();

  // Одиночный режим → список миров (пуст) → создать малый мир.
  await page.getByTestId("menu-single").click();
  await expect(page.getByTestId("worlds-screen")).toBeVisible();
  await page.getByTestId("world-new-small").click();

  // Карта загружена, HUD жив.
  await expect(page.getByTestId("hud-position")).toHaveText("[0, 0]");

  // Выход → снова экран входа.
  await page.getByTestId("tab-menu").click();
  await expect(page.getByTestId("menu-screen")).toBeVisible();
  await page.getByTestId("menu-logout").click();
  await expect(page.getByTestId("auth-screen")).toBeVisible();
});

test("вход существующего игрока: токен резюмит мир без меню", async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const res = await request.post(`${API}/v1/auth/register`, {
    data: { email: `resume-${suffix}@e2e.hexrealms`, password: "пароль-123456" },
  });
  const { token } = (await res.json()) as { token: string };
  await page.addInitScript((t) => {
    localStorage.setItem("hexrealms.token", t);
  }, token);
  await page.goto("/");
  // Авто-создание мира (резюм-путь) — сразу карта.
  await expect(page.getByTestId("hud-position")).toHaveText("[0, 0]");
  await expect(page.getByTestId("tabbar")).toBeVisible();
});
