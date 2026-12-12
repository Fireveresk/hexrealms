/**
 * Расходники (issue #15): зелье падает из сокровища, в бою кнопка зелья
 * лечит игрока и тратит предмет. Логика UseItem покрыта серверными тестами
 * (inventory.test.ts), здесь — полный путь через UI.
 */
import { expect, test, type APIRequestContext } from "playwright/test";
import {
  ITEMS,
  findPath,
  generateWorld,
  hexDistance,
  hexKey,
  type WorldMap,
} from "@hexrealms/game-domain";
import { API, register, type Player, postCommand } from "./helpers";

/** FNV-1a — как hashString в store.ts (дроп детерминирован от id события). */
function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Сид: сокровище у спавна падает в лечебное зелье, рядом есть бой. */
function findSeed(): {
  seed: string;
  map: WorldMap;
  loot: { id: string; q: number; r: number };
  battle: { id: string; q: number; r: number };
} {
  const potionIdx = ITEMS.findIndex((i) => i.id === "healing-potion");
  for (let i = 0; i < 300; i++) {
    const seed = `e2e-potion-${i}`;
    const map = generateWorld(seed, { size: "small" });
    const loot = map.events.find(
      (e) =>
        (e.kind === "treasure" || e.kind === "chest") &&
        // Формула дропа — lootIndex в store.ts (префикс «item:»).
        hashString(`item:${e.id}`) % ITEMS.length === potionIdx &&
        hexDistance(map.spawn, e) <= 6,
    );
    if (!loot) continue;
    const battle = map.events.find(
      (e) => e.kind === "battle" && hexDistance(map.spawn, e) <= 8,
    );
    if (!battle) continue;
    const goals = [loot, battle];
    if (
      goals.every(
        (g) =>
          findPath(map.spawn, g, { isPassable: (h) => map.tiles[hexKey(h)]?.passable ?? false }) !==
          null,
      )
    ) {
      return { seed, map, loot: { id: loot.id, q: loot.q, r: loot.r }, battle: { id: battle.id, q: battle.q, r: battle.r } };
    }
  }
  throw new Error("нет сида с зельем и боем у спавна");
}

async function walkTo(
  request: APIRequestContext,
  player: Player,
  worldId: string,
  map: WorldMap,
  from: { q: number; r: number },
  target: { q: number; r: number },
): Promise<void> {
  const path = findPath(from, target, {
    isPassable: (h) => map.tiles[hexKey(h)]?.passable ?? false,
  });
  expect(path, "путь должен существовать").not.toBeNull();
  for (const step of path!.slice(1)) {
    const res = await postCommand(request, player, {
      type: "MoveTo",
      worldId,
      to: { q: step.q, r: step.r },
    });
    expect(res.status(), `MoveTo ${step.q},${step.r}: ${await res.text()}`).toBe(200);
  }
}

test("расходник: зелье из сокровища → лечение в бою через UI", async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 720 });

  const player = await register(request, "e2e-potion");
  const { seed, map, loot, battle } = findSeed();
  const res = await postCommand(request, player, { type: "CreateWorld", seed, size: "small" });
  expect(res.status()).toBe(200);
  const worldId = ((await res.json()) as { events: { worldId: string }[] }).events[0]!.worldId;

  // Зелье через UI: доходим по API, разрешаем сокровище кнопкой.
  await walkTo(request, player, worldId, map, map.spawn, loot);
  await page.addInitScript(
    ([id, t]) => {
      localStorage.setItem("hexrealms.worldId", id);
      localStorage.setItem("hexrealms.token", t);
    },
    [worldId, player.token] as [string, string],
  );
  await page.goto("/");
  await expect(page.getByTestId("event-action")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("event-action").click();
  const viewRes = await request.get(`${API}/v1/worlds/${worldId}/view`, {
    headers: { authorization: `Bearer ${player.token}` },
  });
  const view = (await viewRes.json()) as { inventory: { items: string[] } };
  expect(view.inventory.items).toContain("healing-potion");

  // Идём к бою (по API) и вступаем кнопкой события.
  await walkTo(request, player, worldId, map, loot, battle);
  await expect(page.getByTestId("event-action")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("event-action").click();
  await expect(page.getByTestId("battle-screen")).toBeVisible({ timeout: 15_000 });

  // Бьём, пока герой не ранен (враг отвечает после каждой нашей атаки;
  // до первого удара кнопка может быть недоступна — ждём её).
  const hpOf = async (): Promise<number> => {
    const text = await page.getByTestId("actor-player").innerText();
    const m = text.match(/(\d+)\s*\/\s*(\d+)/);
    return m ? parseInt(m[1]!, 10) : -1;
  };
  let hp = await hpOf();
  for (let i = 0; i < 5 && hp >= 20; i++) {
    await expect(page.getByTestId("attack-button")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("attack-button").click();
    await page.waitForTimeout(700);
    hp = await hpOf();
  }
  expect(hp).toBeGreaterThan(0);
  expect(hp).toBeLessThan(20); // ранен — зелье уместно

  // Зелье лечит, предмет тратится.
  await page.getByTestId("potion-healing-potion").click();
  await page.waitForTimeout(600);
  const hpAfter = await hpOf();
  expect(hpAfter).toBeGreaterThan(hp);
  const viewAfter = (await (
    await request.get(`${API}/v1/worlds/${worldId}/view`, {
      headers: { authorization: `Bearer ${player.token}` },
    })
  ).json()) as { inventory: { items: string[] } };
  expect(viewAfter.inventory.items).not.toContain("healing-potion");
});
