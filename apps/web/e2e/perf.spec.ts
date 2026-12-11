/**
 * Производительный бюджет визуала (GH #5): fps-прогон карты и боя.
 * AC: ≥ 30 fps в headless-прогоне на референс-раннере (ubuntu-latest CI).
 *
 * Метод: считаем кадры requestAnimationFrame за окно измерения. Прогоны:
 *  карта (рендер гексов + твины маркеров) и бой в момент анимаций
 *  (выпад/вылет урона). Порог — не среднее по всему прогону, а каждое
 *  окно отдельно: просадка одного окна ниже 30 fps роняет тест.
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

const FPS_MIN = 30;
const MEASURE_MS = 3_000;

/** Считает fps по rAF за durationMs (выполняется в контексте страницы). */
async function measureFps(page: Page, durationMs: number): Promise<number> {
  return page.evaluate(
    (duration) =>
      new Promise<number>((resolve) => {
        let frames = 0;
        const start = performance.now();
        const tick = () => {
          frames++;
          if (performance.now() - start < duration) requestAnimationFrame(tick);
          else resolve(frames / ((performance.now() - start) / 1000));
        };
        requestAnimationFrame(tick);
      }),
    durationMs,
  );
}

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

test.describe("@perf", () => {
  test("fps: карта ≥ 30, бой ≥ 30 (окна по 3s)", async ({ page, request }) => {
    const player = await register(request, "perf");
    const { seed, map, event } = seedWithEvent("battle", "perf", 3);
    const worldId = await createWorld(request, player, seed);
    await bootClientBase(page, worldId, player);
    await expect(page.getByTestId("hud-position")).toHaveText(
      `[${map.spawn.q}, ${map.spawn.r}]`,
    );
    await expect(page.getByTestId("map-canvas").locator("canvas")).toBeVisible({
      timeout: 15_000,
    });
    // Ход героя твином + рендер гексов: замер на живой карте.
    await postCommand(request, player, {
      type: "MoveTo",
      worldId,
      to: (() => {
        const step = Object.values(map.tiles).find(
          (t) => hexDistance(t, map.spawn) === 1 && t.passable,
        )!;
        return { q: step.q, r: step.r };
      })(),
    });
    const fpsMap = await measureFps(page, MEASURE_MS);
    expect(fpsMap, `карта: ${fpsMap.toFixed(1)} fps`).toBeGreaterThanOrEqual(FPS_MIN);

    // Бой: замер в момент боевых анимаций (выпад, вылет урона, вспышки).
    await walkTo(request, player, worldId, map, map.spawn, event);
    await page.getByTestId("event-action").click();
    await expect(page.getByTestId("battle-screen")).toBeVisible({ timeout: 10_000 });
    const fpsSamples: number[] = [];
    for (let i = 0; i < 5; i++) {
      const attack = page.getByTestId("attack-button");
      if (await attack.isEnabled().catch(() => false)) await attack.click();
      fpsSamples.push(await measureFps(page, 600));
      if (await page.getByTestId("combat-result").isVisible().catch(() => false)) break;
    }
    for (const fps of fpsSamples) {
      expect(fps, `бой: ${fps.toFixed(1)} fps`).toBeGreaterThanOrEqual(FPS_MIN);
    }
  });
});
