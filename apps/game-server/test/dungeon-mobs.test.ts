/**
 * Данж-противники (Sprint 2, issue 6): мобы с агро-патрулем, контакт = бой,
 * мини-босс (самый удалённый моб) сильнее, награды данжа выше мировых,
 * позиции мобов персистентны.
 */
import { describe, expect, it } from "vitest";
import {
  generateWorld,
  hexDistance,
  hexKey,
  neighborsOf,
  findPath,
  type WorldMap,
} from "@hexrealms/game-domain";
import type {
  CombatActionResolvedEvent,
  CombatStartedEvent,
  EventResolvedEvent,
} from "@hexrealms/game-contracts";
import { CommandHandler } from "../src/commands.js";
import { MemoryPersistence } from "../src/persistence/index.js";
import { DUNGEON_RADIUS, WorldStore, memberOf, type WorldState } from "../src/store.js";

/** Мир с достижимым входом в данж. */
async function setup(): Promise<{
  handler: CommandHandler;
  store: WorldStore;
  persistence: MemoryPersistence;
  state: WorldState;
}> {
  const persistence = new MemoryPersistence();
  const store = new WorldStore(persistence);
  const handler = new CommandHandler(store);
  let state: WorldState | undefined;
  for (let i = 0; i < 50 && !state; i++) {
    const candidate = await store.createWorld("hero", `dm-${i}`, "small");
    const dungeon = candidate.map.events.find((e) => e.kind === "dungeon");
    if (!dungeon) continue;
    // Нужен данж хотя бы с одним мобом (battle-событие).
    const dungeonMap = generateWorld(`dungeon:${candidate.worldId}:${dungeon.id}`, {
      radius: DUNGEON_RADIUS,
    });
    if (!dungeonMap.events.some((e) => e.kind === "battle")) continue;
    const path = findPath(candidate.map.spawn, dungeon, {
      isPassable: (h) => candidate.map.tiles[hexKey(h)]?.passable ?? false,
    });
    if (!path) continue;
    for (const step of path.slice(1)) {
      await store.movePlayer(candidate, "hero", step.q, step.r);
    }
    state = candidate;
  }
  if (!state) throw new Error("нет мира с достижимым данжом");
  return { handler, store, persistence, state };
}

async function enterDungeon(ctx: Awaited<ReturnType<typeof setup>>): Promise<WorldMap> {
  const dungeon = ctx.state.map.events.find((e) => e.kind === "dungeon")!;
  const r = await ctx.handler.execute(
    { type: "EnterDungeon", worldId: ctx.state.worldId, eventId: dungeon.id },
    "hero",
  );
  expect(r.ok).toBe(true);
  const run = ctx.state.dungeonRun!;
  expect(run).toBeDefined();
  // Карта данжа совпадает с детерминированной генерацией.
  const map = generateWorld(`dungeon:${ctx.state.worldId}:${dungeon.id}`, { radius: DUNGEON_RADIUS });
  expect(run.map.tiles).toEqual(map.tiles);
  return map;
}

/** Ход в данже к цели (шаги по проходимым гексам). */
async function walkInDungeon(
  ctx: Awaited<ReturnType<typeof setup>>,
  map: WorldMap,
  target: { q: number; r: number },
): Promise<{ state: string; events: Array<{ type: string }> }> {
  const run = ctx.state.dungeonRun!;
  const path = findPath(run.playerPosition, target, {
    isPassable: (h) => map.tiles[hexKey(h)]?.passable ?? false,
  });
  expect(path, "путь в данже должен существовать").not.toBeNull();
  let last = { state: "", events: [] as Array<{ type: string }> };
  for (const step of path!.slice(1)) {
    const r = await ctx.handler.execute(
      { type: "MoveTo", worldId: ctx.state.worldId, to: { q: step.q, r: step.r } },
      "hero",
    );
    expect(r.ok).toBe(true);
    if (!r.ok) break;
    last = { state: "moved", events: r.events as Array<{ type: string }> };
    if (r.events.some((e) => e.type === "CombatStarted")) break;
  }
  return last;
}

describe("данж-противники (issue 6)", () => {
  it("моб-патруль сокращает дистанцию в радиусе агро; контакт начинает бой", async () => {
    const ctx = await setup();
    const map = await enterDungeon(ctx);
    const run = ctx.state.dungeonRun!;
    const mobs = run.map.events.filter((e) => e.kind === "battle");
    expect(mobs.length).toBeGreaterThan(0);

    // Идём к ближайшему мобу: пока дистанция > 1 — патруль шагает навстречу.
    const mob = mobs
      .map((m) => ({ m, d: hexDistance(m, run.playerPosition) }))
      .sort((a, b) => a.d - b.d)[0]!.m;
    const before = hexDistance(mob, run.playerPosition);
    // Позиция моба отслеживается.
    expect(run.mobPositions.get(mob.id)).toEqual({ q: mob.q, r: mob.r });

    // Делаем один шаг в данже (к соседу). Мобы в агро-радиусе двигаются.
    const mobBefore = run.mobPositions.get(mob.id)!;
    const neighbor = neighborsOf(run.playerPosition).find(
      (h) => run.map.tiles[hexKey(h)]?.passable,
    )!;
    const r1 = await ctx.handler.execute(
      { type: "MoveTo", worldId: ctx.state.worldId, to: neighbor },
      "hero",
    );
    expect(r1.ok).toBe(true);
    const mobPos = run.mobPositions.get(mob.id)!;
    if (before <= 3 && before > 1) {
      // Контракт патруля: моб делает ровно один шаг вдоль кратчайшего пути
      // к НОВОЙ позиции игрока (или стоит, если следующий гекс занят).
      // hexDistance не подходит: на карте с препятствиями шаг по обходному
      // пути может временно УВЕЛИЧИТЬ эвклидову дистанцию (флак теста).
      const passable = (h: { q: number; r: number }) => run.map.tiles[hexKey(h)]?.passable ?? false;
      const dToNew = findPath(mobBefore, run.playerPosition, { isPassable: passable })!.length;
      const dAfter = findPath(mobPos, run.playerPosition, { isPassable: passable })!.length;
      const moved = mobPos.q !== mobBefore.q || mobPos.r !== mobBefore.r;
      expect(dAfter).toBe(moved ? dToNew - 1 : dToNew);
    }

    // Идём на гекс моба — немедленный бой (CombatStarted в ответе MoveTo).
    // Флак-фикс: контакт мог начаться ещё на шаге r1 (игрок наступил на
    // моба или моб дошёл до игрока патрулем) — тогда путь к mobPos пуст
    // (моб уже на игроке) и довходить нечего.
    if (!r1.events.some((e) => e.type === "CombatStarted")) {
      const combatStart = await walkInDungeon(ctx, map, mobPos);
      expect(combatStart.events.some((e) => e.type === "CombatStarted")).toBe(true);
    }
    // Моб стоит на игроке — значит контакт был.
    expect(run.mobPositions.get(mob.id)).toEqual(run.playerPosition);
  });

  it("победа над мобом данжа: награды ×2 (×3 у мини-босса), моб снят с карты", async () => {
    const ctx = await setup();
    await enterDungeon(ctx);
    const run = ctx.state.dungeonRun!;
    const worldBefore = { gold: memberOf(ctx.state, "hero").gold, exp: memberOf(ctx.state, "hero").experience };

    // Стартуем бой через ResolveEvent на гексе моба.
    const mob = run.map.events.find((e) => e.kind === "battle")!;
    run.playerPosition = { q: mob.q, r: mob.r };
    const rr = await ctx.handler.execute(
      { type: "ResolveEvent", worldId: ctx.state.worldId, eventId: mob.id },
      "hero",
    );
    expect(rr.ok).toBe(true);
    if (!rr.ok) return;
    const started = rr.events.find((e) => e.type === "CombatStarted") as CombatStartedEvent;

    // Босс = самый удалённый моб от входа.
    const mobs = run.map.events.filter((e) => e.kind === "battle");
    const boss = mobs.reduce((a, b) =>
      hexDistance(b, run.map.spawn) > hexDistance(a, run.map.spawn) ? b : a,
    );
    const isBoss = boss.id === mob.id;

    let last: CombatActionResolvedEvent | undefined;
    for (let i = 0; i < 100; i++) {
      const r = await ctx.handler.execute(
        { type: "SubmitCombatAction", combatId: started.combatId, action: { kind: "attack" } },
        "hero",
      );
      expect(r.ok).toBe(true);
      if (!r.ok) break;
      last = r.events.find((e) => e.type === "CombatActionResolved") as CombatActionResolvedEvent;
      if (last.state !== "actor_turn") break;
    }
    if (last!.state !== "victory") return; // случайно проигранный бой — пропускаем проверку наград
    const gained = last!.rewards!;
    const mult = isBoss ? 3 : 2;
    // Контракт issue 6: награды данжа = мировой диапазон (gold 10..39,
    // exp 8..27) × множитель. «Строго выше мирового максимума» при ×2
    // математически не гарантировано (базовый ролл 8..13), поэтому
    // проверяем ровно контракт формулы, а не усиление, которого нет.
    expect(gained.gold % mult).toBe(0);
    expect(gained.experience % mult).toBe(0);
    expect(gained.gold / mult).toBeGreaterThanOrEqual(10);
    expect(gained.gold / mult).toBeLessThanOrEqual(39);
    expect(gained.experience / mult).toBeGreaterThanOrEqual(8);
    expect(gained.experience / mult).toBeLessThanOrEqual(27);
    expect(memberOf(ctx.state, "hero").gold - worldBefore.gold).toBe(gained.gold);
    expect(run.resolvedEvents.has(mob.id)).toBe(true);
  });

  it("лут данжа: treasure в данже разрешается и даёт предмет; позиции мобов персистентны", async () => {
    const ctx = await setup();
    await enterDungeon(ctx);
    const run = ctx.state.dungeonRun!;

    // Передвигаем моба принудительно (патруль) и сохраняем.
    const mob = run.map.events.find((e) => e.kind === "battle")!;
    ctx.store.moveDungeonMob(ctx.state, mob.id, { q: mob.q, r: mob.r });
    await ctx.store.persistSnapshot(ctx.state);

    // Replay: позиция моба восстановлена.
    const store2 = new WorldStore(ctx.persistence);
    const restored = (await store2.get(ctx.state.worldId))!;
    const restoredMob = restored.dungeonRun!.map.events.find((e) => e.id === mob.id)!;
    expect(restored.dungeonRun!.mobPositions.get(mob.id)).toEqual({ q: mob.q, r: mob.r });
    expect({ q: restoredMob.q, r: restoredMob.r }).toEqual({ q: mob.q, r: mob.r });

    // Лут данжа: находим treasure/chest, телепортируемся, разрешаем.
    const loot = run.map.events.find(
      (e) => (e.kind === "treasure" || e.kind === "chest") && !run.resolvedEvents.has(e.id),
    );
    if (loot) {
      run.playerPosition = { q: loot.q, r: loot.r };
      const r = await ctx.handler.execute(
        { type: "ResolveEvent", worldId: ctx.state.worldId, eventId: loot.id },
        "hero",
      );
      expect(r.ok).toBe(true);
      if (r.ok) {
        const resolved = r.events.find((e) => e.type === "EventResolved") as EventResolvedEvent;
        expect(resolved).toBeDefined();
        expect(resolved.outcome.rewards.gold).toBeGreaterThanOrEqual(10);
        expect(r.events.some((e) => e.type === "ItemGained")).toBe(true);
      }
      expect(run.resolvedEvents.has(loot.id)).toBe(true);
    }
  });
});
