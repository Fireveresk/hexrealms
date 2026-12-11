/**
 * Дружеский PvP-арена 1v1 (Sprint 4, issue #8): очередь подбора по уровню,
 * аренный служебный мир, ходы строго по очереди за обоих героев, события
 * публикуются в ленты домашних миров обоих участников, спарринг с ботом.
 */
import { describe, expect, it } from "vitest";
import type { DomainEvent } from "@hexrealms/game-contracts";
import { currentActor } from "@hexrealms/game-domain";
import { CommandHandler } from "../src/commands.js";
import { MemoryPersistence } from "../src/persistence/index.js";
import { WorldStore, type CombatEntry, type WorldState } from "../src/store.js";

async function setup(): Promise<{
  handler: CommandHandler;
  store: WorldStore;
  alice: WorldState;
  bob: WorldState;
}> {
  const store = new WorldStore(new MemoryPersistence());
  const handler = new CommandHandler(store);
  const alice = await store.createWorld("alice", "home-alice", "small");
  const bob = await store.createWorld("bob", "home-bob", "small");
  return { handler, store, alice, bob };
}

function collect(store: WorldStore, worldId: string): DomainEvent[] {
  const events: DomainEvent[] = [];
  store.subscribe(worldId, (e) => events.push(e));
  return events;
}

async function join(
  handler: CommandHandler,
  playerId: string,
  allowBot = false,
): Promise<Awaited<ReturnType<CommandHandler["execute"]>>> {
  return handler.execute(
    { type: "JoinArena", ...(allowBot ? { allowBot: true } : {}) },
    playerId,
  );
}

/** Проводит полный PvP-матч alice vs bob; возвращает бой и ленты домашних миров. */
async function matchedFight(): Promise<{
  ctx: Awaited<ReturnType<typeof setup>>;
  entry: CombatEntry;
  aliceEvents: DomainEvent[];
  bobEvents: DomainEvent[];
}> {
  const ctx = await setup();
  const aliceEvents = collect(ctx.store, ctx.alice.worldId);
  const bobEvents = collect(ctx.store, ctx.bob.worldId);
  expect((await join(ctx.handler, "alice")).ok).toBe(true);
  const r2 = await join(ctx.handler, "bob");
  expect(r2.ok).toBe(true);
  const matched = bobEvents.find((e) => e.type === "ArenaMatched");
  expect(matched).toBeDefined();
  if (matched?.type !== "ArenaMatched") throw new Error("нет ArenaMatched");
  expect(matched.queued).toBe(false);
  expect(matched.opponentName).not.toBeNull();
  expect(matched.combatId).toBeDefined();
  const started = bobEvents.find((e) => e.type === "CombatStarted");
  expect(started).toBeDefined();
  const entry = await ctx.store.getCombat(matched.combatId!);
  expect(entry).toBeDefined();
  // Оба игрока — участники мира арены; бой помечен pvp.
  expect(entry!.pvp).toBe(true);
  expect(entry!.pvpPlayers).toEqual(["alice", "bob"]);
  // События пришли обоим.
  expect(aliceEvents.some((e) => e.type === "CombatStarted")).toBe(true);
  expect(aliceEvents.some((e) => e.type === "ArenaMatched")).toBe(true);
  return { ctx, entry: entry!, aliceEvents, bobEvents };
}

describe("PvP-арена (issue #8)", () => {
  it("JoinArena без мира → домашний мир создаётся автоматически", async () => {
    const store = new WorldStore(new MemoryPersistence());
    const handler = new CommandHandler(store);
    const r = await join(handler, "lonely");
    expect(r.ok).toBe(true);
    const home = await store.playerWorld("lonely");
    expect(home).toBeDefined();
    expect(home!.playerId).toBe("lonely");
  });

  it("одиночный JoinArena → queued:true в ленту домашнего мира", async () => {
    const ctx = await setup();
    const aliceEvents = collect(ctx.store, ctx.alice.worldId);
    const r = await join(ctx.handler, "alice");
    expect(r.ok).toBe(true);
    const queued = aliceEvents.find((e) => e.type === "ArenaMatched");
    expect(queued?.type === "ArenaMatched" && queued.queued).toBe(true);
  });

  it("пара по уровню → ArenaMatched обоим + CombatStarted, бой pvp с двумя героями", async () => {
    const { ctx, entry } = await matchedFight();
    expect(entry.combat.pvp).toBe(true);
    expect(entry.combat.actors).toHaveLength(2);
    expect(entry.combat.actors[0]!.side).toBe("player");
    expect(entry.combat.actors[1]!.side).toBe("enemy");
    // Герои: статы уровня 1 у обоих, у оппонента — умение Мощный удар.
    expect(entry.combat.actors[0]!.maxHp).toBe(entry.combat.actors[1]!.maxHp);
    expect(entry.combat.actors[1]!.abilities).toContain("power_strike");
    // Домашние миры не подменены аренными (playerWorld фильтрует arena).
    const aliceHome = await ctx.store.playerWorld("alice");
    expect(aliceHome?.worldId).toBe(ctx.alice.worldId);
    const bobHome = await ctx.store.playerWorld("bob");
    expect(bobHome?.worldId).toBe(ctx.bob.worldId);
  });

  it("ходы строго по очереди: чужой ход → not_your_turn, посторонний → 404", async () => {
    const { ctx, entry } = await matchedFight();
    const combatId = entry.combatId;
    // Равные статы → инициатива по id: "enemy-1" (bob) ходит первым.
    expect(currentActor(entry.combat)!.id).toBe("enemy-1");
    const aliceEarly = await ctx.handler.execute(
      { type: "SubmitCombatAction", combatId, action: { kind: "attack" } },
      "alice",
    );
    expect(aliceEarly.ok).toBe(false);
    if (!aliceEarly.ok) expect(aliceEarly.rejection.code).toBe("not_your_turn");
    // Посторонний игрок не участвует в бою арены.
    const carol = await ctx.handler.execute(
      { type: "SubmitCombatAction", combatId, action: { kind: "attack" } },
      "carol",
    );
    expect(carol.ok).toBe(false);
    if (!carol.ok) expect(carol.rejection.code).toBe("combat_not_found");
    // Bob ходит → очередь alice.
    const bobTurn = await ctx.handler.execute(
      { type: "SubmitCombatAction", combatId, action: { kind: "attack" } },
      "bob",
    );
    expect(bobTurn.ok).toBe(true);
    let after = (await ctx.store.getCombat(combatId))!;
    expect(currentActor(after.combat)!.id).toBe("player");
    expect(after.combat.log.some((l) => l.includes("соперник"))).toBe(true);
    // Подряд второй ход bob → отказ.
    const bobAgain = await ctx.handler.execute(
      { type: "SubmitCombatAction", combatId, action: { kind: "attack" } },
      "bob",
    );
    expect(bobAgain.ok).toBe(false);
    // Alice ходит → снова очередь bob; события ушли обоим в ленты.
    const aliceTurn = await ctx.handler.execute(
      { type: "SubmitCombatAction", combatId, action: { kind: "attack" } },
      "alice",
    );
    expect(aliceTurn.ok).toBe(true);
    after = (await ctx.store.getCombat(combatId))!;
    expect(currentActor(after.combat)!.id).toBe("enemy-1");
    // Автоходов нет: hp игрока снизился только от двух ходов bob.
    const player = after.combat.actors.find((a) => a.id === "player")!;
    expect(player.hp).toBeLessThan(player.maxHp);
  });

  it("PvP: HTTP-ответ SubmitCombatAction пуст, событие — в ленты обоих", async () => {
    const { ctx, entry, aliceEvents, bobEvents } = await matchedFight();
    const before = { a: aliceEvents.length, b: bobEvents.length };
    // Очередь: bob ("enemy-1") первым.
    const r = await ctx.handler.execute(
      { type: "SubmitCombatAction", combatId: entry.combatId, action: { kind: "attack" } },
      "bob",
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.events).toEqual([]);
    const aliceNew = aliceEvents.slice(before.a);
    const bobNew = bobEvents.slice(before.b);
    expect(aliceNew.some((e) => e.type === "CombatActionResolved")).toBe(true);
    expect(bobNew.some((e) => e.type === "CombatActionResolved")).toBe(true);
  });

  it("allowBot → спарринг с ботом: события в HTTP-ответ, обычный движок", async () => {
    const ctx = await setup();
    const r = await join(ctx.handler, "alice", true);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("JoinArena allowBot отклонён");
    const matched = r.events.find((e) => e.type === "ArenaMatched");
    const started = r.events.find((e) => e.type === "CombatStarted");
    expect(matched?.type === "ArenaMatched" && matched.opponentName).toContain("спарринг");
    expect(started).toBeDefined();
    if (started?.type !== "CombatStarted") throw new Error("нет CombatStarted");
    const entry = (await ctx.store.getCombat(started.combatId))!;
    expect(entry.pvp).toBeUndefined();
    expect(entry.combat.pvp).toBeUndefined();
    // Ход игрока работает по обычному пути (автоходы бота при необходимости).
    const aliceEvents = collect(ctx.store, ctx.alice.worldId);
    const turn = await ctx.handler.execute(
      { type: "SubmitCombatAction", combatId: started.combatId, action: { kind: "attack" } },
      "alice",
    );
    expect(turn.ok).toBe(true);
    // Очередь снова у игрока (врагов один, после его хода — его ход).
    const after = (await ctx.store.getCombat(started.combatId))!;
    expect(currentActor(after.combat)!.id).toBe("player");
    // Бот — обычный бой: событие вернулось в HTTP, а не опубликовано.
    if (turn.ok) expect(turn.events.some((e) => e.type === "CombatActionResolved")).toBe(true);
    expect(aliceEvents.some((e) => e.type === "CombatActionResolved")).toBe(false);
  });

  it("LeaveArena убирает из очереди: следующий join не находит пары", async () => {
    const ctx = await setup();
    await join(ctx.handler, "alice");
    const leave = await ctx.handler.execute({ type: "LeaveArena" }, "alice");
    expect(leave.ok).toBe(true);
    const bobEvents = collect(ctx.store, ctx.bob.worldId);
    await join(ctx.handler, "bob");
    // Пары нет — bob встал в очередь.
    expect(bobEvents.some((e) => e.type === "ArenaMatched" && e.queued)).toBe(true);
    expect(bobEvents.some((e) => e.type === "CombatStarted")).toBe(false);
  });

  it("JoinArena повторно — перестановка, а не дубликат в очереди", async () => {
    const ctx = await setup();
    await join(ctx.handler, "alice");
    await join(ctx.handler, "alice");
    await join(ctx.handler, "alice");
    // Один элемент очереди: bob встанет рядом, не создаст трёх матчей.
    const bobEvents = collect(ctx.store, ctx.bob.worldId);
    const r = await join(ctx.handler, "bob");
    expect(r.ok).toBe(true);
    expect(bobEvents.filter((e) => e.type === "CombatStarted")).toHaveLength(1);
  });
});
