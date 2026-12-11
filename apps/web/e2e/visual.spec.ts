/**
 * Визуальная регрессия (GH #4): снимки ключевых экранов (карта, бой, герой)
 * сравниваются с базлайнами в репо. Базлайны генерируются на CI-раннере
 * (ubuntu + chromium) — workflow_dispatch с update_snapshots=true, затем
 * артефакт с -actual снимками коммитится в e2e/visual.spec.ts-snapshots/.
 * Расхождение > maxDiffPixelRatio роняет джобу visual-regression.
 *
 * Детерминизм: фиксированные сиды миров, шаги через API, ожидание завершения
 * анимаций перед снимком (fog-fade 350ms, ход героя 280ms).
 */
import { expect, test, type APIRequestContext, type Page } from "playwright/test";
import {
  findPath,
  generateWorld,
  hexDistance,
  hexKey,
  type AxialCoord,
  type WorldEventKind,
  type WorldMap,
} from "@hexrealms/game-domain";
import { API, bootClient as bootClientBase, register, type Player } from "./helpers";

test.use({ viewport: { width: 1280, height: 720 } });

// Тег @visual: e2e-prod джоба прогоняет спеки с --grep-invert "@visual",
// джоба visual-regression — только их (--grep "@visual").

/** Допустимая доля расходящихся пикселей (пульс маркеров, субпиксельный текст). */
const MAX_DIFF_RATIO = 0.03;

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

async function createWorld(request: APIRequestContext, player: Player, seed: string): Promise<string> {
  const res = await postCommand(request, player, { type: "CreateWorld", seed, size: "small" });
  expect(res.status(), `CreateWorld seed=${seed}: ${await res.text()}`).toBe(200);
  const body = (await res.json()) as { events: { type: string; worldId: string }[] };
  return body.events.find((e) => e.type === "WorldCreated")!.worldId;
}

function seedWithEvent(kind: WorldEventKind, prefix: string, maxDist: number) {
  for (let i = 0; i < 100; i++) {
    const seed = `${prefix}-${i}`;
    const map = generateWorld(seed, { size: "small" });
    const event = map.events.find((e) => e.kind === kind && hexDistance(map.spawn, e) <= maxDist);
    if (!event) continue;
    const goal = { q: event.q, r: event.r };
    const path = findPath(map.spawn, goal, {
      isPassable: (h) => map.tiles[hexKey(h)]?.passable ?? false,
    });
    if (path) return { seed, map, event: { id: event.id, ...goal } };
  }
  throw new Error(`не найден сид с ${kind} в радиусе ${maxDist}`);
}

async function walkTo(
  request: APIRequestContext,
  player: Player,
  worldId: string,
  map: WorldMap,
  from: AxialCoord,
  target: AxialCoord,
): Promise<void> {
  const path = findPath(from, target, {
    isPassable: (h) => map.tiles[hexKey(h)]?.passable ?? false,
  })!;
  for (const step of path.slice(1)) {
    const to = { q: step.q, r: step.r };
    const res = await postCommand(request, player, { type: "MoveTo", worldId, to });
    expect(res.status(), JSON.stringify(to) + ": " + (await res.text())).toBe(200);
  }
}

async function waitPosition(page: Page, q: number, r: number): Promise<void> {
  await expect(page.getByTestId("hud-position")).toHaveText(`[${q}, ${r}]`);
}

test.describe("@visual", () => {
  test("карта мира (canvas Phaser)", async ({ page, request }) => {
  const player = await register(request, "visual-map");
  const seed = "visual-map-0";
  const map = generateWorld(seed, { size: "small" });
  const worldId = await createWorld(request, player, seed);
  await bootClientBase(page, worldId, player);
  await waitPosition(page, map.spawn.q, map.spawn.r);

  const canvas = page.getByTestId("map-canvas").locator("canvas");
  await expect(canvas).toBeVisible({ timeout: 15_000 });
  // Первый рендер: смена мира — без твинов, но даём Phaser кадр на отрисовку.
  await page.waitForTimeout(600);
  await expect(canvas).toHaveScreenshot("map.png", { maxDiffPixelRatio: MAX_DIFF_RATIO });
});

  test("экран боя", async ({ page, request }) => {
  const player = await register(request, "visual-battle");
  const { seed, map, event } = seedWithEvent("battle", "visual-battle", 3);
  const worldId = await createWorld(request, player, seed);
  await bootClientBase(page, worldId, player);
  await waitPosition(page, map.spawn.q, map.spawn.r);

  await walkTo(request, player, worldId, map, map.spawn, event);
  await waitPosition(page, event.q, event.r);
  await page.getByTestId("event-action").click();
  await expect(page.getByTestId("battle-screen")).toBeVisible({ timeout: 10_000 });
  // Снимок стартового состояния (полные HP, лог без боевых строк): любые
  // тайминги анимаций/WS вне кадра — иначе скриншот ловил mid-animation.
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400); // fx-pop панели боя

  await expect(page.getByTestId("battle-screen")).toHaveScreenshot("battle.png", {
    maxDiffPixelRatio: MAX_DIFF_RATIO,
  });
});

  test("экран героя (статы и инвентарь)", async ({ page, request }) => {
  const player = await register(request, "visual-hero");
  const seed = "visual-hero-0";
  const map = generateWorld(seed, { size: "small" });
  const worldId = await createWorld(request, player, seed);
  await bootClientBase(page, worldId, player);
  await waitPosition(page, map.spawn.q, map.spawn.r);

  await page.getByTestId("tab-hero").click();
  await expect(page.getByTestId("hero-screen")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300); // fx-pop и т.п. должны отыграть
  await expect(page.getByTestId("hero-screen")).toHaveScreenshot("hero.png", {
    maxDiffPixelRatio: MAX_DIFF_RATIO,
  });
});
});
