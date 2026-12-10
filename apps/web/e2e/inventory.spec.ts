/**
 * e2e инвентаря/экипировки (Sprint 2, issue 5):
 * сокровище через UI даёт предмет → панель инвентаря → экипировка кликом →
 * состояние экипировки видно в проекции. Влияние на статы боя — серверные
 * тесты (inventory.test.ts), здесь — полный путь через клиент.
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
import { API, register, type Player } from "./helpers";

async function postCommand(
  request: APIRequestContext,
  player: Player,
  command: unknown,
): Promise<Response> {
  return request.post(`${API}/v1/commands`, {
    data: command,
    headers: { authorization: `Bearer ${player.token}` },
  });
}

async function getView(request: APIRequestContext, player: Player, worldId: string): Promise<WorldView> {
  const res = await request.get(`${API}/v1/worlds/${worldId}/view`, {
    headers: { authorization: `Bearer ${player.token}` },
  });
  expect(res.status()).toBe(200);
  return (await res.json()) as WorldView;
}

/** Сид, где сокровище/сундук достижимо от спавна. */
function seedWithLoot(): { seed: string; map: WorldMap; loot: { id: string; q: number; r: number } } {
  for (let i = 0; i < 100; i++) {
    const seed = `e2e-loot-${i}`;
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
  expect(path, "путь до сокровища должен существовать").not.toBeNull();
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
  await expect(page.getByTestId("hud")).toContainText("онлайн");
}

test("инвентарь: сокровище → предмет → экипировка через UI", async ({ page, request }) => {
  const player = await register(request, "e2e-inventory");
  const { seed, map, loot } = seedWithLoot();
  const res = await postCommand(request, player, { type: "CreateWorld", seed, size: "small" });
  expect(res.status()).toBe(200);
  const worldId = ((await res.json()) as { events: { worldId: string }[] }).events[0]!.worldId;

  await walkTo(request, player, worldId, map, loot);
  await bootClient(page, worldId, player);

  // Разрешаем сокровище кнопкой события — предмет падает в инвентарь.
  const action = page.getByTestId("event-action");
  await expect(action).toBeVisible();
  await action.click();
  const inventory = page.getByTestId("inventory");
  await expect(inventory).toBeVisible();

  // Экипируем единственный предмет кликом.
  const view = await getView(request, player, worldId);
  expect(view.inventory.items.length).toBe(1);
  const itemId = view.inventory.items[0]!;
  const itemButton = page.getByTestId(`item-${itemId}`);
  await expect(itemButton).toBeVisible();
  await itemButton.click();

  // Экипировка заняла свой слот — видно и через API, и пометкой ✓ в UI.
  const equipped = await getView(request, player, worldId);
  const slot = equipped.inventory.equipment;
  expect(slot.weapon === itemId || slot.armor === itemId || slot.accessory === itemId).toBe(true);
  await expect(itemButton).toContainText("✓");
});
