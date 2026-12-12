/**
 * Рейтинговый PvP (issue #17): полный поединок двух игроков через UI —
 * оба видят дельту рейтинга в панели исхода, открытая таблица лидеров
 * показывает обе записи (победитель 1016, проигравший 984 при равном старте).
 */
import { expect, test, type APIRequestContext, type Page } from "playwright/test";
import { API } from "./helpers";

const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

async function registerPlayer(
  request: APIRequestContext,
  name: string,
): Promise<{ token: string; playerId: string }> {
  const res = await request.post(`${API}/v1/auth/register`, {
    data: { email: `${name}-${suffix}@e2e.hexrealms`, password: "пароль-123456" },
  });
  expect(res.ok(), `register ${name}: ${await res.text()}`).toBe(true);
  return (await res.json()) as { token: string; playerId: string };
}

async function bootToArena(page: Page, token: string): Promise<void> {
  await page.addInitScript((t) => {
    localStorage.setItem("hexrealms.token", t);
  }, token);
  await page.goto("/");
  await expect(page.getByTestId("map-screen")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("tab-menu").click();
  await page.getByTestId("menu-network").click();
  await expect(page.getByTestId("arena-screen")).toBeVisible();
}

test("рейтинговый PvP: поединок → дельта рейтинга → таблица лидеров", async ({
  browser,
  request,
}) => {
  test.setTimeout(180_000);
  const playerA = await registerPlayer(request, "pvp-a");
  const playerB = await registerPlayer(request, "pvp-b");
  const tokenA = playerA.token;
  const tokenB = playerB.token;
  const ctxA = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();
  for (const [label, page] of [["A", pageA], ["B", pageB]] as const) {
    page.on("console", (m) => {
      if (m.type() === "error") console.log(`${label} [console.error]:`, m.text().slice(0, 300));
    });
    page.on("pageerror", (e) => console.log(`${label} pageerror:`, e.message.slice(0, 300)));
  }
  try {
    await bootToArena(pageA, tokenA);
    await bootToArena(pageB, tokenB);

    // Оба встают в очередь → пара найдена, бой открывается на обоих.
    // Кнопки неактивны, пока WS не подключён — ждём enabled перед кликом.
    await expect(pageA.getByTestId("arena-find")).toBeEnabled({ timeout: 15_000 });
    await pageA.getByTestId("arena-find").click();
    await expect(pageB.getByTestId("arena-find")).toBeEnabled({ timeout: 15_000 });
    await pageB.getByTestId("arena-find").click();
    await expect(pageA.getByTestId("battle-screen")).toBeVisible({ timeout: 15_000 });
    await expect(pageB.getByTestId("battle-screen")).toBeVisible({ timeout: 15_000 });

    // Поединок: бьём по очереди, пока оба не увидят результат.
    for (let i = 0; i < 60; i++) {
      const doneA = await pageA.getByTestId("combat-result").isVisible().catch(() => false);
      const doneB = await pageB.getByTestId("combat-result").isVisible().catch(() => false);
      if (doneA && doneB) break;
      for (const page of [pageA, pageB]) {
        const attack = page.getByTestId("attack-button");
        if (await attack.isEnabled().catch(() => false)) {
          await attack.click();
          await page.waitForTimeout(400);
        }
      }
    }
    await expect(pageA.getByTestId("combat-result")).toBeVisible({ timeout: 15_000 });
    await expect(pageB.getByTestId("combat-result")).toBeVisible({ timeout: 15_000 });

    // Дельта рейтинга на обоих экранах: один победитель (1016), один проигравший (984).
    const textA = await pageA.getByTestId("pvp-rating-result").innerText();
    const textB = await pageB.getByTestId("pvp-rating-result").innerText();
    const winText = [textA, textB].find((t) => t.includes("Победа"))!;
    const loseText = [textA, textB].find((t) => t.includes("Поражение"))!;
    expect(winText).toContain("1016");
    expect(loseText).toContain("984");

    // Открытая таблица: записи обоих участников с верными рейтингами
    // (ищем по playerId; limit=500 — на дев-сервере с долгоживущей памятью
    // топ-50 режет свежих игроков прошлых прогонов).
    const board = await request.get(`${API}/v1/leaderboard?limit=500`);
    expect(board.ok()).toBe(true);
    const { entries } = (await board.json()) as {
      entries: Array<{
        playerId: string;
        rating: number;
        pvpWins: number;
        pvpLosses: number;
      }>;
    };
    const a = entries.find((e) => e.playerId === playerA.playerId);
    const b = entries.find((e) => e.playerId === playerB.playerId);
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    const winner = a!.rating === 1016 ? a! : b!;
    const loser = winner === a! ? b! : a!;
    expect(winner.rating).toBe(1016);
    expect(winner.pvpWins).toBe(1);
    expect(loser.rating).toBe(984);
    expect(loser.pvpLosses).toBe(1);
    expect(entries.indexOf(winner)).toBeLessThan(entries.indexOf(loser));

    // UI таблицы: экран открывается, своя строка подсвечена.
    await pageA.getByTestId("back-to-map").click();
    await pageA.getByTestId("tab-menu").click();
    await pageA.getByTestId("menu-network").click();
    await pageA.getByTestId("arena-leaderboard").click();
    await expect(pageA.getByTestId("leaderboard-table")).toBeVisible({ timeout: 15_000 });
    // Содержимое (рейтинги/статистика) проверено по API выше — здесь сам экран.
    await expect(pageA.locator("[data-testid^=leaderboard-row-]").first()).toBeVisible();
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
