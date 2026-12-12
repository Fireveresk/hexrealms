/**
 * e2e по 8 критериям MVP-приёмки (issue 20).
 *
 * Сценарии 1–7 покрывают строки плана Sprint 1:
 *   1 — регистрация/вход (D7): own-auth (e2e-сервер поднят с AUTH_MODE=own,
 *       спеки регистрируют игроков через /v1/auth/register; Supabase-путь —
 *       в серверных auth.test.ts);
 *   2 — create/resume: создание мира и persist после refresh;
 *   3 — движение: legal-ход через UI + отказ не-соседнего/непроходимого по API;
 *   4 — fog of war: проекция не содержит скрытых гексов, visible ⊆ радиуса обзора;
 *   5 — события + данж: вход через UI-кнопку, выход через портал;
 *   6 — бой + награды: бой до победы через UI, награды в HUD;
 *   7 — desktop/tablet/mobile viewport;
 *   8 — «все сценарии green» — сам этот прогон.
 *
 * Миры создаются напрямую через API с детерминированными сидами, клиент
 * подключается к ним через localStorage (тот же путь resume, что и в проде).
 * Движение к событиям идёт командами MoveTo (сервер-авторитет), UI-шаги
 * (кнопки события, бой, HUD) проходят через клиент.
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
import type { WorldView } from "@hexrealms/game-contracts";
import { API, bootClient as bootClientBase, register, type Player } from "./helpers";

/** Радиус обзора сервера (apps/game-server/src/store.ts). */
const VISIBLE_RADIUS = 2;

// ---------------------------------------------------------------------------
// API-хелперы (те же endpoint'ы, что использует клиент; issue 8: own-auth,
// каждый тест работает от зарегистрированного игрока)
// ---------------------------------------------------------------------------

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
  const text = await res.text();
  expect(res.status(), `CreateWorld seed=${seed}: ${text}`).toBe(200);
  const body = JSON.parse(text) as { events: { type: string; worldId: string }[] };
  return body.events.find((e) => e.type === "WorldCreated")!.worldId;
}

async function getView(request: APIRequestContext, player: Player, worldId: string): Promise<WorldView> {
  const res = await request.get(`${API}/v1/worlds/${worldId}/view`, {
    headers: { authorization: `Bearer ${player.token}` },
  });
  expect(res.status()).toBe(200);
  return (await res.json()) as WorldView;
}

/** Детерминированно ищет сид, где событие есть и до него можно дойти. */
function seedWithEvent(
  kind: WorldEventKind,
  prefix: string,
  maxDist: number,
): { seed: string; map: WorldMap; event: { id: string; q: number; r: number } } {
  for (let i = 0; i < 100; i++) {
    const seed = `${prefix}-${i}`;
    const map = generateWorld(seed, { size: "small" });
    const event = map.events.find(
      (e) => e.kind === kind && hexDistance(map.spawn, e) <= maxDist,
    );
    if (!event) continue;
    const goal = { q: event.q, r: event.r };
    const path = findPath(map.spawn, goal, {
      isPassable: (h) => map.tiles[hexKey(h)]?.passable ?? false,
    });
    if (path) return { seed, map, event: { id: event.id, ...goal } };
  }
  throw new Error(`не найден сид с ${kind} в радиусе ${maxDist}`);
}

/** Ходы по шагам к цели от текущей позиции (только проходимые гексы). */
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
  });
  expect(path, "путь до цели должен существовать").not.toBeNull();
  for (const step of path!.slice(1)) {
    // Узлы пути могут нести лишние поля (id/kind у событий) — strict-схема
    // команды их отклонит; нормализуем до {q, r}.
    const to = { q: step.q, r: step.r };
    const res = await postCommand(request, player, { type: "MoveTo", worldId, to });
    expect(res.status(), JSON.stringify(to) + ": " + (await res.text())).toBe(200);
  }
}

// ---------------------------------------------------------------------------
// UI-хелперы
// ---------------------------------------------------------------------------

/** Поднимает клиент на уже созданном мире от имени игрока (issue 8). */
async function bootClient(page: Page, worldId: string, player: Player): Promise<void> {
  await bootClientBase(page, worldId, player);
}

async function waitPosition(page: Page, q: number, r: number): Promise<void> {
  await expect(page.getByTestId("hud-position")).toHaveText(`[${q}, ${r}]`);
}

function goldOf(text: string): number {
  return Number(/(\d+)/.exec(text)?.[1] ?? NaN);
}

// ---------------------------------------------------------------------------
// 1. Регистрация/вход (D7): own-auth в e2e-среде (issue 8)
// ---------------------------------------------------------------------------

test("критерий 1: без токена — 401, регистрация выдаёт работающий токен", async ({
  request,
}) => {
  // Без токена команды и /v1/me отклоняются.
  const anon = await request.post(`${API}/v1/commands`, {
    data: { type: "CreateWorld", seed: "mvp-auth", size: "small" },
  });
  expect(anon.status()).toBe(401);
  expect(((await anon.json()) as { code: string }).code).toBe("unauthorized");
  const meAnon = await request.get(`${API}/v1/me`);
  expect(meAnon.status()).toBe(401);

  // Регистрация: 201 + токен, с которым команды проходят.
  const player = await register(request, "mvp-auth");
  const res = await postCommand(request, player, {
    type: "CreateWorld",
    seed: "mvp-auth",
    size: "small",
  });
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { events: { type: string }[] };
  expect(body.events.some((e) => e.type === "WorldCreated")).toBe(true);
  const me = await request.get(`${API}/v1/me`, {
    headers: { authorization: `Bearer ${player.token}` },
  });
  expect(me.status()).toBe(200);
  expect(((await me.json()) as { playerId: string }).playerId).toBe(player.playerId);
});

// ---------------------------------------------------------------------------
// 2. Create/resume + persist после refresh
// ---------------------------------------------------------------------------

test("критерий 2: создание мира и возобновление после reload", async ({ page, request }) => {
  const player = await register(request, "mvp-resume");
  const { map } = (() => {
    const seed = "mvp-resume-0";
    return { map: generateWorld(seed, { size: "small" }) };
  })();
  const worldId = await createWorld(request, player, "mvp-resume-0");
  await bootClient(page, worldId, player);
  await waitPosition(page, map.spawn.q, map.spawn.r);

  // Шаг на проходимого соседа → позиция в HUD меняется.
  const step = Object.values(map.tiles).find(
    (t) => hexDistance(t, map.spawn) === 1 && t.passable,
  )!;
  await postCommand(request, player, { type: "MoveTo", worldId, to: { q: step.q, r: step.r } });
  await waitPosition(page, step.q, step.r);

  // Reload: мир тот же, позиция сохранилась (persist после refresh).
  await page.reload();
  await expect(page.getByTestId("hud")).toBeVisible();
  await waitPosition(page, step.q, step.r);
  expect(await page.evaluate(() => localStorage.getItem("hexrealms.worldId"))).toBe(worldId);
});

// ---------------------------------------------------------------------------
// 3. Движение: legal UI-ход + отказ не-соседнего и непроходимого по API
// ---------------------------------------------------------------------------

test("критерий 3: legal-ход по клику, не-соседний и непроходимый — 422", async ({
  page,
  request,
}) => {
  // Сид: боевое событие рядом со спавном И достижимая непроходимая клетка
  // с проходимым соседом (для проверки impassable_terrain).
  let chosen: { seed: string; map: WorldMap } | null = null;
  for (let i = 0; i < 100 && !chosen; i++) {
    const seed = `mvp-move-${i}`;
    const map = generateWorld(seed, { size: "small" });
    const tiles = Object.values(map.tiles);
    const isPassable = (h: AxialCoord) => map.tiles[hexKey(h)]?.passable ?? false;
    const hasBadPair = tiles.some(
      (t) =>
        t.passable &&
        tiles.some((n) => !n.passable && hexDistance(n, t) === 1) &&
        findPath(map.spawn, t, { isPassable }) !== null,
    );
    const hasBattle = map.events.some((e) => e.kind === "battle" && hexDistance(map.spawn, e) <= 2);
    if (hasBadPair && hasBattle) chosen = { seed, map };
  }
  expect(chosen, "нужен сид с боевым событием и непроходимой клеткой").toBeTruthy();
  const player = await register(request, "mvp-move");
  const { seed, map } = chosen!;
  const worldId = await createWorld(request, player, seed);
  await bootClient(page, worldId, player);
  await waitPosition(page, map.spawn.q, map.spawn.r);

  // Legal-ход через UI: клик по правому соседу (pointy-top, HEX_SIZE=22 → dx≈38).
  const canvas = page.getByTestId("map-canvas").locator("canvas");
  await expect(canvas).toBeVisible();
  await page.waitForTimeout(1500); // Phaser стартует после первой проекции
  const right = { q: map.spawn.q + 1, r: map.spawn.r };
  if (map.tiles[hexKey(right)]?.passable) {
    const box = (await canvas.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2 + 38, box.y + box.height / 2);
    await waitPosition(page, right.q, right.r);

    // Ход обратно по API, чтобы следующие проверки были от спавна.
    await postCommand(request, player, {
      type: "MoveTo",
      worldId,
      to: { q: map.spawn.q, r: map.spawn.r },
    });
    await waitPosition(page, map.spawn.q, map.spawn.r);
  }

  // Не-соседний ход отклонён.
  const far = Object.values(map.tiles).find((t) => hexDistance(t, map.spawn) >= 3 && t.passable)!;
  const notAdjacent = await postCommand(request, player, {
    type: "MoveTo",
    worldId,
    to: { q: far.q, r: far.r },
  });
  expect(notAdjacent.status()).toBe(422);
  expect(((await notAdjacent.json()) as { code: string }).code).toBe("not_adjacent");

  // Непроходимый сосед: ищем проходимый гекс рядом с непроходимым,
  // до которого есть путь от спавна, подходим и пытаемся войти → 422.
  const tiles = Object.values(map.tiles);
  const isPassable = (h: AxialCoord) => map.tiles[hexKey(h)]?.passable ?? false;
  const nextToBad = tiles.find(
    (t) =>
      t.passable &&
      tiles.some((n) => !n.passable && hexDistance(n, t) === 1) &&
      findPath(map.spawn, t, { isPassable }) !== null,
  );
  expect(nextToBad, "рядом со спавном должна быть непроходимая клетка").toBeTruthy();
  const bad = tiles.find((t) => !t.passable && hexDistance(t, nextToBad!) === 1)!;
  await walkTo(request, player, worldId, map, map.spawn, { q: nextToBad.q, r: nextToBad.r });
  await waitPosition(page, nextToBad.q, nextToBad.r);
  const impassable = await postCommand(request, player, {
    type: "MoveTo",
    worldId,
    to: { q: bad!.q, r: bad!.r },
  });
  expect(impassable.status()).toBe(422);
  expect(((await impassable.json()) as { code: string }).code).toBe("impassable_terrain");
});

// ---------------------------------------------------------------------------
// 4. Fog of war: скрытое не уходит в проекцию
// ---------------------------------------------------------------------------

test("критерий 4: проекция содержит только explored/visible, visible ⊆ радиуса", async ({
  request,
}) => {
  const player = await register(request, "mvp-fog");
  const worldId = await createWorld(request, player, "mvp-fog-0");
  const view = await getView(request, player, worldId);
  const pos = view.playerPosition;
  for (const hex of view.hexes) {
    expect(["explored", "visible"]).toContain(hex.fog);
    if (hex.fog === "visible") {
      expect(hexDistance(hex, pos)).toBeLessThanOrEqual(VISIBLE_RADIUS);
    }
  }
  const visibleCount = view.hexes.filter((h) => h.fog === "visible").length;
  expect(visibleCount).toBeGreaterThan(0);
  // Радиус 2: не более 1 + 6 + 12 = 19 гексов в обзоре.
  expect(visibleCount).toBeLessThanOrEqual(19);
});

// ---------------------------------------------------------------------------
// 5. События + данж: вход через UI, выход через портал
// ---------------------------------------------------------------------------

test("критерий 5: данж — вход, портал возврата, выход", async ({ page, request }) => {
  const player = await register(request, "mvp-dungeon");
  const { seed, map, event } = seedWithEvent("dungeon", "mvp-dungeon", 3);
  const worldId = await createWorld(request, player, seed);
  await bootClient(page, worldId, player);
  await waitPosition(page, map.spawn.q, map.spawn.r);

  await walkTo(request, player, worldId, map, map.spawn, event);
  await waitPosition(page, event.q, event.r);

  // Кнопка события на месте игрока: вход через UI.
  const enter = page.getByTestId("event-action");
  await expect(enter).toHaveText("Войти в данж");
  await enter.click();

  // Внутри данжа: вид — карта данжа, кнопка портала доступна со spawn.
  const dungeonSpawn = generateWorld(`dungeon:${worldId}:${event.id}`, { radius: 6 }).spawn;
  await waitPosition(page, dungeonSpawn.q, dungeonSpawn.r);
  await expect(page.getByTestId("exit-dungeon")).toBeVisible();

  // Reload внутри данжа: клиент восстанавливает забег из проекции
  // (WorldView.dungeonRunId) — кнопка портала остаётся.
  await page.reload();
  await expect(page.getByTestId("hud")).toBeVisible();
  await waitPosition(page, dungeonSpawn.q, dungeonSpawn.r);
  await expect(page.getByTestId("exit-dungeon")).toBeVisible();

  // Портал возврата: выход → снова у входа в данж.
  await page.getByTestId("exit-dungeon").click();
  await waitPosition(page, event.q, event.r);
  await expect(page.getByTestId("exit-dungeon")).toHaveCount(0);
});

// ---------------------------------------------------------------------------
// 6. Бой + награды (до победы; поражение — перезапуск на новом мире)
// ---------------------------------------------------------------------------

test("критерий 6: бой через UI до победы, награды приходят в HUD", async ({ page, request }) => {
  test.setTimeout(180_000);
  const player = await register(request, "mvp-battle");
  let won = false;

  // Герой 1 уровня не выигрывает каждый бой (1–2 врага, тир 1–3): ходим по
  // всем боевым событиям мира, при поражении идём к следующему, миров — до 6.
  // Поражение не тратит ресурсы мира: HP героя сбрасывается каждым боем.
  for (let attempt = 0; attempt < 6 && !won; attempt++) {
    // Сид с максимумом боёв (обычно 3–4 на small-карте).
    let seed = `mvp-battle-${attempt}`;
    let map = generateWorld(seed, { size: "small" });
    for (let i = 0; i < 100 && map.events.filter((e) => e.kind === "battle").length < 3; i++) {
      seed = `mvp-battle-${attempt}-${i}`;
      map = generateWorld(seed, { size: "small" });
    }
    const battles = map.events
      .filter((e) => e.kind === "battle")
      .sort((a, b) => hexDistance(map.spawn, a) - hexDistance(map.spawn, b));

    const worldId = await createWorld(request, player, seed);
    await bootClient(page, worldId, player);
    const goldBefore = goldOf(await page.getByTestId("hud-gold").innerText());
    let position = map.spawn;

    for (const event of battles) {
      await walkTo(request, player, worldId, map, position, event);
      await waitPosition(page, event.q, event.r);
      position = event;

      await page.getByTestId("event-action").click(); // "Вступить в бой"
      await expect(page.getByTestId("battle-screen")).toBeVisible({ timeout: 10_000 });
      // Issue #20: в PvE-бою явно видно, чья очередь.
      await expect(page.getByTestId("your-turn")).toBeVisible();

      // Цикл боя: умение, когда готово, иначе атака. Вражеские ходы —
      // на сервере; ждём терминальную панель результата.
      for (let i = 0; i < 80; i++) {
        const result = page.getByTestId("combat-result");
        if (await result.isVisible().catch(() => false)) break;
        const ability = page.getByTestId("ability-power_strike");
        if (await ability.isEnabled().catch(() => false)) {
          await ability.click();
        } else {
          await page.getByTestId("attack-button").click();
        }
        await page.waitForTimeout(350);
      }

      const result = page.getByTestId("combat-result");
      await expect(result).toBeVisible({ timeout: 10_000 });
      const title = await result.locator("p").first().innerText();

      if (title.includes("Победа")) {
        won = true;
        await expect(page.getByTestId("combat-rewards")).toContainText("Награды");
        await page.getByTestId("back-to-map").click();
        await expect(page.getByTestId("map-canvas")).toBeVisible();
        const goldAfter = goldOf(await page.getByTestId("hud-gold").innerText());
        expect(goldAfter).toBeGreaterThan(goldBefore);
        break;
      }
      // Поражение (issue #23): герой возрождается на спавне — следующий
      // маршрут считаем от спавна, а не от гекса боя.
      await page.getByTestId("back-to-map").click();
      await expect(page.getByTestId("map-canvas")).toBeVisible();
      position = map.spawn;
    }
  }
  expect(won, "хотя бы один бой должен закончиться победой с наградами").toBe(true);
});

// ---------------------------------------------------------------------------
// 7. Desktop / tablet / mobile viewport
// ---------------------------------------------------------------------------

test("критерий 7: раскладка на desktop, tablet и mobile", async ({ page, request }) => {
  const player = await register(request, "mvp-layout");
  // Токен в localStorage до загрузки: клиент сам создаст мир (issue 8).
  await page.addInitScript((token) => {
    localStorage.setItem("hexrealms.token", token);
  }, player.token);
  const viewports = [
    { width: 1280, height: 720 }, // desktop
    { width: 834, height: 1112 }, // tablet
    { width: 390, height: 844 }, // mobile
  ];
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect(page.getByTestId("hud")).toBeVisible();
    const canvas = page.getByTestId("map-canvas").locator("canvas");
    // Первый запуск после пересборки: vite трансформирует phaser (2 MB) —
    // холодный старт канваса дольше обычного.
    await expect(canvas).toBeVisible({ timeout: 15_000 });
    const tabBar = page.getByTestId("tabbar");
    await expect(tabBar).toBeVisible();
    const box = (await tabBar.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
  }
});
