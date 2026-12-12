/**
 * Экран героя (issue #14): «кукла» с портретом и слотами вокруг, слоты
 * кликабельны (снять), ветка прокачки на месте, экипировка из инвентаря
 * отражается на портрете.
 */
import { expect, test, type APIRequestContext, type Page } from "playwright/test";
import {
  findPath,
  generateWorld,
  hexDistance,
  hexKey,
  type WorldMap,
} from "@hexrealms/game-domain";
import type { WorldView } from "@hexrealms/game-contracts";
import { API, register, type Player, postCommand } from "./helpers";

async function getView(request: APIRequestContext, player: Player, worldId: string): Promise<WorldView> {
  const res = await request.get(`${API}/v1/worlds/${worldId}/view`, {
    headers: { authorization: `Bearer ${player.token}` },
  });
  expect(res.status()).toBe(200);
  return (await res.json()) as WorldView;
}

/** Сид с сокровищем у спавна. */
function seedWithLoot(): { seed: string; map: WorldMap; loot: { id: string; q: number; r: number } } {
  for (let i = 0; i < 100; i++) {
    const seed = `e2e-hero-${i}`;
    const map = generateWorld(seed, { size: "small" });
    const event = map.events.find(
      (e) => (e.kind === "treasure" || e.kind === "chest") && hexDistance(map.spawn, e) <= 8,
    );
    if (!event) continue;
    const goal = { q: event.q, r: event.r };
    const path = findPath(map.spawn, goal, {
      isPassable: (h) => map.tiles[hexKey(h)]?.passable ?? false,
    });
    if (path) return { seed, map, loot: { id: event.id, ...goal } };
  }
  throw new Error("нет сида с достижимым сокровищем");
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
  expect(path).not.toBeNull();
  for (const step of path!.slice(1)) {
    const res = await postCommand(request, player, {
      type: "MoveTo",
      worldId,
      to: { q: step.q, r: step.r },
    });
    expect(res.status(), `MoveTo ${step.q},${step.r}: ${await res.text()}`).toBe(200);
  }
}

async function bootClient(page: Page, worldId: string, player: Player): Promise<void> {
  await page.addInitScript(
    ([id, token]) => {
      localStorage.setItem("hexrealms.worldId", id);
      localStorage.setItem("hexrealms.token", token);
    },
    [worldId, player.token] as [string, string],
  );
  await page.goto("/");
  await expect(page.getByTestId("hud")).toBeVisible();
}

const ALL_SLOTS = [
  "weapon",
  "shield",
  "helmet",
  "armor",
  "hands",
  "legs",
  "belt",
  "amulet",
  "earrings",
] as const;

test("герой: кукла со слотами → экипировка → снятие через слот", async ({ page, request }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 720 });

  const player = await register(request, "e2e-hero");
  const { seed, map, loot } = seedWithLoot();
  const res = await postCommand(request, player, { type: "CreateWorld", seed, size: "small" });
  expect(res.status()).toBe(200);
  const worldId = ((await res.json()) as { events: { worldId: string }[] }).events[0]!.worldId;

  await walkTo(request, player, worldId, map, loot);
  await bootClient(page, worldId, player);

  // Сокровище даёт предмет.
  await page.getByTestId("event-action").click();
  const view = await getView(request, player, worldId);
  expect(view.inventory.items.length).toBe(1);
  const itemId = view.inventory.items[0]!;

  // Экран героя: кукла, все 9 слотов, ветка прокачки.
  await page.getByTestId("tab-hero").click();
  await expect(page.getByTestId("hero-doll")).toBeVisible();
  for (const slot of ALL_SLOTS) {
    await expect(page.getByTestId(`hero-slot-${slot}`)).toBeVisible();
  }
  await expect(page.getByTestId("hero-perks")).toContainText("Ветка прокачки");
  await expect(page.getByTestId("perk-node-berserk")).toBeVisible();

  // Экипируем из инвентаря — слот показывает предмет.
  await page.getByTestId(`hero-item-${itemId}`).click();
  const equipped = await getView(request, player, worldId);
  const slot = ALL_SLOTS.find((s) => equipped.inventory.equipment[s] === itemId);
  expect(slot, "предмет должен занять свой слот").toBeTruthy();
  await expect(page.getByTestId(`hero-slot-${slot}`)).toContainText("снять");

  // Снятие кликом по слоту — предмет возвращается в инвентарь.
  await page.getByTestId(`hero-slot-${slot}`).click();
  const after = await getView(request, player, worldId);
  expect(after.inventory.equipment[slot!]).toBeNull();
  expect(after.inventory.items).toContain(itemId);
  await expect(page.getByTestId(`hero-slot-${slot}`)).toContainText("пусто");
});

test("герой: характеристики — 4 атрибута, без очков кнопки недоступны (issue #22)", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const player = await register(request, "e2e-attrs");
  const res = await postCommand(request, player, {
    type: "CreateWorld",
    seed: "e2e-attrs-world",
    size: "small",
  });
  expect(res.status()).toBe(200);
  const worldId = ((await res.json()) as { events: { worldId: string }[] }).events[0]!.worldId;
  await bootClient(page, worldId, player);

  await page.getByTestId("tab-hero").click();
  const section = page.getByTestId("hero-attributes");
  await expect(section).toContainText("Характеристики");
  for (const key of ["str", "agi", "con", "will"]) {
    await expect(page.getByTestId(`attr-${key}`)).toBeVisible();
    await expect(page.getByTestId(`attr-value-${key}`)).toHaveText("0");
    // Без свободных очков кнопка повышения неактивна.
    await expect(page.getByTestId(`attr-raise-${key}`)).toBeDisabled();
  }
  // Предупреждения про свободные очки нет — очков 0.
  await expect(page.getByTestId("attr-points")).toHaveCount(0);
});
