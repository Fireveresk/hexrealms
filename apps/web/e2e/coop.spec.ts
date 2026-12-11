/**
 * e2e кооператива (Sprint 2, issue 8; доработано в issue #10): два браузера —
 * два разных игрока (own-auth, регистрация через API), общий мир (владелец
 * приглашает второго в отряд). Issue #10: позиции персональные — каждый ходит
 * сам; чужие герои приходят в проекции полем party (позиции отряда).
 *
 * Сценарий:
 *   1. A и B регистрируются; A создаёт мир.
 *   2. A приглашает B (InviteToParty) → у B мир виден в /v1/worlds/mine.
 *   3. Оба клиента грузят общий мир; у обоих позиция спавна.
 *   4. B ходит через API → у B своя позиция сменилась, у A — нет; зато
 *      проекция A (party) показывает героя B на новом месте, и наоборот.
 */
import { expect, test, type APIRequestContext } from "playwright/test";
import type { WorldView } from "@hexrealms/game-contracts";
import { API, bootClient, postCommand, register, type Player } from "./helpers";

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

test("кооп: два игрока в общем мире, ходы одного видны другому", async ({
  page: pageA,
  browser,
  request,
}) => {
  // Второй игрок — в отдельном контексте (свой localStorage/WS).
  const contextB = await browser.newContext();
  const pageB = await contextB.newPage();
  try {
  // 1. Два игрока, мир создаёт A.
  const a = await register(request, "coop-a");
  const b = await register(request, "coop-b");
  const worldId = await createWorld(request, a, "coop-e2e-0");

  // 2. A приглашает B в отряд → мир появляется у B в /v1/worlds/mine.
  const invite = await postCommand(request, a, {
    type: "InviteToParty",
    worldId,
    playerId: b.playerId,
  });
  expect(invite.status(), await invite.text()).toBe(200);
  const mine = await request.get(`${API}/v1/worlds/mine`, {
    headers: { authorization: `Bearer ${b.token}` },
  });
  expect(mine.status()).toBe(200);
  const mineBody = (await mine.json()) as { worldId: string }[];
  expect(mineBody.map((w) => w.worldId)).toContain(worldId);

  // 3. Оба клиента подключаются к общему миру.
  await bootClient(pageA, worldId, a);
  await bootClient(pageB, worldId, b);
  const view = await getView(request, a, worldId);
  const spawn = view.playerPosition;
  await expect(pageA.getByTestId("hud-position")).toHaveText(`[${spawn.q}, ${spawn.r}]`);
  await expect(pageB.getByTestId("hud-position")).toHaveText(`[${spawn.q}, ${spawn.r}]`);

  // 4. B ходит на соседний проходимый гекс (из проекции мира A).
  const neighbor = view.hexes.find(
    (h) =>
      h.passable &&
      Math.max(
        Math.abs(h.q - spawn.q),
        Math.abs(h.r - spawn.r),
        Math.abs(-h.q - h.r + spawn.q + spawn.r),
      ) === 1,
  );
  expect(neighbor, "рядом со спавном должен быть проходимый гекс").toBeTruthy();
  const move = await postCommand(request, b, {
    type: "MoveTo",
    worldId,
    to: { q: neighbor!.q, r: neighbor!.r },
  });
  expect(move.status(), await move.text()).toBe(200);

  // Issue #10: ход B меняет ТОЛЬКО позицию B; у A своя позиция (спавн).
  await expect(pageB.getByTestId("hud-position")).toHaveText(`[${neighbor!.q}, ${neighbor!.r}]`);
  await expect(pageA.getByTestId("hud-position")).toHaveText(`[${spawn.q}, ${spawn.r}]`);
  // Зато проекция A получает party: герой B на новой позиции (для маркера
  // на карте A); симметрично у B в party стоит A на спавне.
  const viewA = await getView(request, a, worldId);
  expect(viewA.party ?? []).toContainEqual({
    playerId: b.playerId,
    q: neighbor!.q,
    r: neighbor!.r,
  });
  const viewB = await getView(request, b, worldId);
  expect(viewB.playerPosition).toEqual({ q: neighbor!.q, r: neighbor!.r });
  expect(viewB.party ?? []).toContainEqual({ playerId: a.playerId, q: spawn.q, r: spawn.r });

  // Теперь ходит A (issue #10: позиции персональные — A всё ещё на спавне,
  // поэтому ходим в соседний гекс, а не «назад», как было при общей позиции).
  const back = await postCommand(request, a, {
    type: "MoveTo",
    worldId,
    to: { q: neighbor!.q, r: neighbor!.r },
  });
  expect(back.status(), await back.text()).toBe(200);
  await expect(pageA.getByTestId("hud-position")).toHaveText(`[${neighbor!.q}, ${neighbor!.r}]`);
  await expect(pageB.getByTestId("hud-position")).toHaveText(`[${neighbor!.q}, ${neighbor!.r}]`);
  const viewA2 = await getView(request, a, worldId);
  expect(viewA2.party ?? []).toContainEqual({
    playerId: b.playerId,
    q: neighbor!.q,
    r: neighbor!.r,
  });
  } finally {
    await contextB.close();
  }
});

test("кооп: посторонний игрок не видит чужой мир (404 на view)", async ({ request }) => {
  const a = await register(request, "coop-owner");
  const stranger = await register(request, "coop-stranger");
  const worldId = await createWorld(request, a, "coop-private-0");

  const view = await request.get(`${API}/v1/worlds/${worldId}/view`, {
    headers: { authorization: `Bearer ${stranger.token}` },
  });
  expect(view.status()).toBe(404);

  const mine = await request.get(`${API}/v1/worlds/mine`, {
    headers: { authorization: `Bearer ${stranger.token}` },
  });
  expect(mine.status()).toBe(200);
  expect(((await mine.json()) as { worldId: string }[]).map((w) => w.worldId)).not.toContain(
    worldId,
  );
});
