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

const API = process.env.VITE_API_URL ?? "http://localhost:7101";

async function postCommand(request: APIRequestContext, command: unknown): Promise<Response> {
  return request.post(`${API}/v1/commands`, { data: command });
}

async function getView(request: APIRequestContext, worldId: string): Promise<WorldView> {
  const res = await request.get(`${API}/v1/worlds/${worldId}/view`);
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
  worldId: string,
  map: WorldMap,
  target: { q: number; r: number },
): Promise<void> {
  const path = findPath(map.spawn, target, {
    isPassable: (h) => map.tiles[hexKey(h)]?.passable ?? false,
  });
  expect(path, "путь до сокровища должен существовать").not.toBeNull();
  for (const step of path!.slice(1)) {
    const res = await postCommand(request, {
      type: "MoveTo",
      worldId,
      to: { q: step.q, r: step.r },
    });
    expect(res.status(), `MoveTo ${step.q},${step.r}: ${await res.text()}`).toBe(200);
  }
}

async function bootClient(page: Page, worldId: string): Promise<void> {
  await page.addInitScript((id) => {
    localStorage.setItem("hexrealms.worldId", id);
    localStorage.removeItem("hexrealms.token");
  }, worldId);
  await page.goto("/");
  await expect(page.getByTestId("hud")).toBeVisible();
  await expect(page.getByTestId("hud")).toContainText("онлайн");
}

test("инвентарь: сокровище → предмет → экипировка через UI", async ({ page, request }) => {
  const { seed, map, loot } = seedWithLoot();
  const res = await postCommand(request, { type: "CreateWorld", seed, size: "small" });
  expect(res.status()).toBe(200);
  const worldId = ((await res.json()) as { events: { worldId: string }[] }).events[0]!.worldId;

  await walkTo(request, worldId, map, loot);
  await bootClient(page, worldId);

  // Разрешаем сокровище кнопкой события — предмет падает в инвентарь.
  const action = page.getByTestId("event-action");
  await expect(action).toBeVisible();
  await action.click();
  const inventory = page.getByTestId("inventory");
  await expect(inventory).toBeVisible();

  // Экипируем единственный предмет кликом.
  const view = await getView(request, worldId);
  expect(view.inventory.items.length).toBe(1);
  const itemId = view.inventory.items[0]!;
  const itemButton = page.getByTestId(`item-${itemId}`);
  await expect(itemButton).toBeVisible();
  await itemButton.click();

  // Экипировка заняла свой слот — видно и через API, и пометкой ✓ в UI.
  const equipped = await getView(request, worldId);
  const slot = equipped.inventory.equipment;
  expect(slot.weapon === itemId || slot.armor === itemId || slot.accessory === itemId).toBe(true);
  await expect(itemButton).toContainText("✓");
});
