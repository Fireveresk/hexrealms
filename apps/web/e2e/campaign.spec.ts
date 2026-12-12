/**
 * Кампания (Sprint 4, issue #12): мир с цепочкой заданий — трекер в HUD,
 * прогресс охоты растёт после победы в бою. Полная цепочка и переходы
 * между заданиями покрыты серверными тестами (test/campaign.test.ts),
 * здесь — полный путь через клиент до первого зачёта прогресса.
 */
import { expect, test, type APIRequestContext } from "playwright/test";
import {
  findPath,
  generateWorld,
  hexDistance,
  hexKey,
  type WorldMap,
} from "@hexrealms/game-domain";
import { API, register, type Player, postCommand } from "./helpers";

/** Сид, где боевая точка достижима от спавна. */
function seedWithBattle(): {
  seed: string;
  map: WorldMap;
  battle: { q: number; r: number };
} {
  for (let i = 0; i < 100; i++) {
    const seed = `e2e-campaign-${i}`;
    const map = generateWorld(seed, { size: "small" });
    const event = map.events.find(
      (e) => e.kind === "battle" && hexDistance(map.spawn, e) <= 8,
    );
    if (!event) continue;
    const goal = { q: event.q, r: event.r };
    const path = findPath(map.spawn, goal, {
      isPassable: (h) => map.tiles[hexKey(h)]?.passable ?? false,
    });
    if (path) return { seed, map, battle: goal };
  }
  throw new Error("нет сида с достижимой боевой точкой");
}

async function walkTo(
  request: APIRequestContext,
  player: Player,
  worldId: string,
  map: WorldMap,
  target: { q: number; r: number },
): Promise<void> {
  const path = findPath(map.spawn, target, {
    isPassable: (h) => map.tiles[hexKey(h)]?.passable ?? false,
  });
  expect(path, "путь до боя должен существовать").not.toBeNull();
  for (const step of path!.slice(1)) {
    const res = await postCommand(request, player, {
      type: "MoveTo",
      worldId,
      to: { q: step.q, r: step.r },
    });
    expect(res.status(), `MoveTo ${step.q},${step.r}: ${await res.text()}`).toBe(200);
  }
}

test("кампания: трекер в HUD → бой → прогресс охоты 1/2", async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 720 });

  const player = await register(request, "e2e-campaign");
  const { seed, map, battle } = seedWithBattle();

  // Кампанийный мир: цепочка квестов генерируется от сида.
  const res = await postCommand(request, player, {
    type: "CreateWorld",
    seed,
    size: "small",
    campaign: true,
  });
  expect(res.status(), await res.text()).toBe(200);
  const worldId = ((await res.json()) as { events: { worldId: string }[] }).events[0]!.worldId;

  // Клиент сразу в мире: трекер показывает первое задание (охота, 0/2).
  await page.addInitScript(
    ([id, token]) => {
      localStorage.setItem("hexrealms.worldId", id);
      localStorage.setItem("hexrealms.token", token);
    },
    [worldId, player.token] as [string, string],
  );
  await page.goto("/");
  const tracker = page.getByTestId("quest-tracker");
  await expect(tracker).toBeVisible({ timeout: 30_000 });
  await expect(tracker).toContainText("Охота");
  await expect(tracker).toContainText("0/2");

  // Доходим по API до боевой точки и открываем бой кнопкой события.
  await walkTo(request, player, worldId, map, battle);
  await expect(page.getByTestId("event-action")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("event-action").click();
  await expect(page.getByTestId("battle-screen")).toBeVisible({ timeout: 15_000 });

  // Бой до результата (атака доступна, пока наш ход).
  for (let i = 0; i < 60; i++) {
    if (await page.getByTestId("combat-result").isVisible().catch(() => false)) break;
    const attack = page.getByTestId("attack-button");
    if (!(await attack.isEnabled())) {
      await page.waitForTimeout(700); // очередь врага
      continue;
    }
    await attack.click();
    await page.waitForTimeout(350);
  }
  await expect(page.getByTestId("combat-result")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("back-to-map").click();
  await expect(page.getByTestId("map-screen")).toBeVisible();

  // Победа засчиталась в активное задание кампании: 1/2.
  await expect(tracker).toContainText("1/2", { timeout: 15_000 });
});
