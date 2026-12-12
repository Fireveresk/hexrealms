/**
 * PvP-арена (issue #8): спарринг с ботом через UI — меню → сетевая игра →
 * арена → спарринг → бой; атака проходит, бой идёт до результата.
 * Полный PvP 1v1 покрыт серверными тестами (test/arena.test.ts).
 */
import { expect, test } from "playwright/test";
import { API } from "./helpers";

const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

test("арена: спарринг с ботом → бой → атака → результат", async ({ page, request }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 720 });

  // Регистрация через API напрямую в сервер, токен — в storage до загрузки.
  const res = await request.post(`${API}/v1/auth/register`, {
    data: { email: `arena-${suffix}@e2e.hexrealms`, password: "пароль-123456" },
  });
  expect(res.ok()).toBe(true);
  const { token } = (await res.json()) as { token: string };
  await page.addInitScript((t) => {
    localStorage.setItem("hexrealms.token", t);
  }, token);
  await page.goto("/");

  // Мир создаётся автоматически (init), открывается карта.
  await expect(page.getByTestId("map-screen")).toBeVisible({ timeout: 30_000 });

  // Меню → сетевая игра → арена → спарринг с ботом.
  await page.getByTestId("tab-menu").click();
  await page.getByTestId("menu-network").click();
  await expect(page.getByTestId("arena-screen")).toBeVisible();
  await page.getByTestId("arena-bot").click();

  // Бой открылся, оба бойца — герои (pvp-проекция).
  await expect(page.getByTestId("battle-screen")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("actor-player")).toBeVisible();
  await expect(page.getByTestId("actor-enemy-1")).toBeVisible();

  // Бьём бота до терминальной фазы (атака доступна, пока наш ход).
  for (let i = 0; i < 40; i++) {
    const attack = page.getByTestId("attack-button");
    if (await page.getByTestId("combat-result").isVisible().catch(() => false)) break;
    if (!(await attack.isEnabled())) {
      // Очередь врага — подождём автохода.
      await page.waitForTimeout(700);
      continue;
    }
    await attack.click();
    await page.waitForTimeout(350);
  }
  await expect(page.getByTestId("combat-result")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("back-to-map").click();
  await expect(page.getByTestId("map-screen")).toBeVisible();
});
