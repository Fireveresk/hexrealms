/**
 * Модельки врагов (issue #16): типы врагов в событии гекса (API) и
 * спрайт-аватар врага в бою по его имени, а не общий тир-слот.
 */
import { expect, test, type APIRequestContext } from "playwright/test";
import {
  findPath,
  generateWorld,
  hashSeed,
  hexDistance,
  hexKey,
  type WorldMap,
} from "@hexrealms/game-domain";
import { API, register, type Player, postCommand } from "./helpers";

const NAMES = ["Гоблин", "Волк", "Разбойник", "Скелет", "Гарпия"];

/** Сид: battle-событие в радиусе видимости спавна (чтобы гекс был в view). */
function findSeed(): {
  seed: string;
  map: WorldMap;
  battle: { id: string; q: number; r: number };
} {
  for (let i = 0; i < 300; i++) {
    const seed = `e2e-enemy-models-${i}`;
    const map = generateWorld(seed, { size: "small" });
    const battle = map.events.find(
      (e) => e.kind === "battle" && hexDistance(map.spawn, e) <= 2,
    );
    if (!battle) continue;
    const path = findPath(map.spawn, battle, {
      isPassable: (h) => map.tiles[hexKey(h)]?.passable ?? false,
    });
    if (path) return { seed, map, battle: { id: battle.id, q: battle.q, r: battle.r } };
  }
  throw new Error("нет сида с боем у спавна");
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
  })!;
  for (const step of path.slice(1)) {
    const res = await postCommand(request, player, {
      type: "MoveTo",
      worldId,
      to: { q: step.q, r: step.r },
    });
    expect(res.status(), `MoveTo ${step.q},${step.r}: ${await res.text()}`).toBe(200);
  }
}

async function createWorld(
  request: APIRequestContext,
  player: Player,
  seed: string,
): Promise<string> {
  const res = await postCommand(request, player, { type: "CreateWorld", seed, size: "small" });
  expect(res.status(), await res.text()).toBe(200);
  return ((await res.json()) as { events: { worldId: string }[] }).events[0]!.worldId;
}

test("модельки врагов: типы в событии и аватар в бою", async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 720 });

  const player = await register(request, "e2e-enemy-models");
  const { seed, map, battle } = findSeed();
  const worldId = await createWorld(request, player, seed);
  await walkTo(request, player, worldId, map, battle);

  // API: battle-гекс видим и несёт enemyTypes, совпадающие с формулой боя.
  const viewRes = await request.get(`${API}/v1/worlds/${worldId}/view`, {
    headers: { authorization: `Bearer ${player.token}` },
  });
  expect(viewRes.status()).toBe(200);
  const view = (await viewRes.json()) as {
    hexes: Array<{ q: number; r: number; event?: { kind: string; enemyTypes?: string[] } }>;
  };
  const hex = view.hexes.find((h) => h.q === battle.q && h.r === battle.r);
  expect(hex?.event?.kind).toBe("battle");
  const types = hex!.event!.enemyTypes!;
  expect(types.length).toBeGreaterThanOrEqual(1);
  const h = hashSeed(`battle:${seed}:${battle.id}`);
  types.forEach((t, i) => expect(t).toBe(NAMES[(h >>> (i * 4)) % NAMES.length]));

  // UI: вступаем в бой — у первого врага аватар его модельки (enemy-N).
  const idx = NAMES.indexOf(types[0]!);
  await page.addInitScript(
    ([id, t]) => {
      localStorage.setItem("hexrealms.worldId", id);
      localStorage.setItem("hexrealms.token", t);
    },
    [worldId, player.token] as [string, string],
  );
  await page.goto("/");
  // Герой уже стоит на гексе боя: кнопка события доступна сразу.
  await expect(page.getByTestId("event-action")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("event-action").click();
  await expect(page.getByTestId("battle-screen")).toBeVisible({ timeout: 15_000 });
  const avatar = page.getByTestId("avatar-enemy-1").locator("img");
  await expect(avatar).toHaveAttribute("src", new RegExp(`/sprites/classic/enemy-${idx}\\.png`));
});
