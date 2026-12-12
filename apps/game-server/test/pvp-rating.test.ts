/**
 * Рейтинговый PvP (issue #17): Elo-начисление по исходу аренного поединка,
 * статистика побед/поражений, открытая таблица. Спарринг с ботом не считается.
 */
import { describe, expect, it } from "vitest";
import type { DomainEvent } from "@hexrealms/game-contracts";
import { currentActor } from "@hexrealms/game-domain";
import { CommandHandler } from "../src/commands.js";
import { MemoryPlayerDirectory } from "../src/auth/players.js";
import { MemoryPersistence } from "../src/persistence/index.js";
import { WorldStore, type CombatEntry } from "../src/store.js";

async function setup() {
  const store = new WorldStore(new MemoryPersistence());
  const players = new MemoryPlayerDirectory();
  const accountA = await players.create("a@pvp.hexrealms", "h");
  const accountB = await players.create("b@pvp.hexrealms", "h");
  const handler = new CommandHandler(store, {}, players);
  const alice = await store.createWorld(accountA.id, "home-a", "small");
  const bob = await store.createWorld(accountB.id, "home-b", "small");
  return { store, players, handler, alice, bob, aId: accountA.id, bId: accountB.id };
}

function collect(store: WorldStore, worldId: string): DomainEvent[] {
  const events: DomainEvent[] = [];
  store.subscribe(worldId, (e) => events.push(e));
  return events;
}

/** combatId матча: события реального PvP публикуются в ленты, не в ответ. */
function combatIdOf(events: DomainEvent[]): string {
  const matched = events.find((e) => e.type === "ArenaMatched" && !e.queued);
  if (matched?.type !== "ArenaMatched" || !matched.combatId) {
    throw new Error("ArenaMatched с combatId не найден");
  }
  return matched.combatId;
}

/** Полный поединок: ходим по очереди, пока бой не станет терминальным. */
async function fightToEnd(ctx: Awaited<ReturnType<typeof setup>>): Promise<{
  entry: CombatEntry;
  aliceEvents: DomainEvent[];
  bobEvents: DomainEvent[];
}> {
  const aliceEvents = collect(ctx.store, ctx.alice.worldId);
  const bobEvents = collect(ctx.store, ctx.bob.worldId);
  await ctx.handler.execute({ type: "JoinArena" }, ctx.aId);
  const r2 = await ctx.handler.execute({ type: "JoinArena" }, ctx.bId);
  if (!r2.ok) throw new Error("join bob отклонён");
  const combatId = combatIdOf(bobEvents);

  for (let i = 0; i < 40; i++) {
    const entry = (await ctx.store.getCombat(combatId))!;
    if (entry.combat.phase !== "actor_turn") break;
    const actor = currentActor(entry.combat)!;
    const pid = actor.id === "player" ? ctx.aId : ctx.bId;
    const r = await ctx.handler.execute(
      { type: "SubmitCombatAction", combatId, action: { kind: "attack" } },
      pid,
    );
    if (!r.ok) throw new Error(`ход отклонён: ${r.ok === false ? r.rejection.code : ""}`);
  }
  const entry = (await ctx.store.getCombat(combatId))!;
  expect(entry.combat.phase).not.toBe("actor_turn");
  return { entry, aliceEvents, bobEvents };
}

describe("рейтинговый PvP (issue #17)", () => {
  it("победа начисляет Elo обоим; спарринг с ботом — без изменений", async () => {
    const ctx = await setup();
    const { entry, aliceEvents, bobEvents } = await fightToEnd(ctx);

    // Исход зачислен ровно один раз, в событии — новые рейтинги.
    expect(entry.ratingRecorded).toBe(true);
    const lastA = [...aliceEvents].reverse().find((e) => e.type === "CombatActionResolved");
    const lastB = [...bobEvents].reverse().find((e) => e.type === "CombatActionResolved");
    for (const last of [lastA, lastB]) {
      expect(last?.type === "CombatActionResolved" && last.pvpResult).toBeDefined();
    }
    const result = (lastA as Extract<DomainEvent, { type: "CombatActionResolved" }>).pvpResult!;
    const winner = ctx.aId === result.winnerPlayerId ? ctx.aId : ctx.bId;
    const loser = winner === ctx.aId ? ctx.bId : ctx.aId;
    const [standingA, standingB] = await Promise.all([
      ctx.players.standings(10),
      ctx.players.standings(10),
    ]);
    const w = standingA.find((s) => s.playerId === winner)!;
    const l = standingB.find((s) => s.playerId === loser)!;
    // Равные стартовые рейтинги → победитель 1016, проигравший 984.
    expect(w.rating).toBe(1016);
    expect(w.pvpWins).toBe(1);
    expect(l.rating).toBe(984);
    expect(l.pvpLosses).toBe(1);
    expect(result.winnerRating).toBe(w.rating);
    expect(result.loserRating).toBe(l.rating);

    // Спарринг с ботом: pvpResult отсутствует, рейтинг не тронут.
    const aBefore = (await ctx.players.standings(10)).find((s) => s.playerId === ctx.aId)!;
    const botEvents = collect(ctx.store, ctx.alice.worldId);
    const rBot = await ctx.handler.execute({ type: "JoinArena", allowBot: true }, ctx.aId);
    expect(rBot.ok).toBe(true);
    if (!rBot.ok) return;
    const botCombat = rBot.events.find((e) => e.type === "CombatStarted");
    expect(botCombat).toBeDefined();
    expect(
      botEvents.some((e) => e.type === "CombatActionResolved" && e.pvpResult),
    ).toBe(false);
    const afterBot = (await ctx.players.standings(10)).find((s) => s.playerId === ctx.aId)!;
    expect(afterBot.rating).toBe(aBefore.rating);
  });

  it("отступление засчитывается поражением отступившему", async () => {
    const ctx = await setup();
    const bobEvents = collect(ctx.store, ctx.bob.worldId);
    await ctx.handler.execute({ type: "JoinArena" }, ctx.aId);
    const r2 = await ctx.handler.execute({ type: "JoinArena" }, ctx.bId);
    if (!r2.ok) throw new Error("join bob отклонён");
    const combatId = combatIdOf(bobEvents);
    // Первым ходит "enemy-1" (bob). Alice отступает.
    await ctx.handler.execute(
      { type: "SubmitCombatAction", combatId, action: { kind: "attack" } },
      ctx.bId,
    );
    const retreat = await ctx.handler.execute(
      { type: "SubmitCombatAction", combatId, action: { kind: "retreat" } },
      ctx.aId,
    );
    expect(retreat.ok).toBe(true);
    const standings = await ctx.players.standings(10);
    const a = standings.find((s) => s.playerId === ctx.aId)!;
    const b = standings.find((s) => s.playerId === ctx.bId)!;
    expect(a.rating).toBe(984);
    expect(a.pvpLosses).toBe(1);
    expect(b.rating).toBe(1016);
    expect(b.pvpWins).toBe(1);
  });

  it("таблица лидеров отсортирована по рейтингу", async () => {
    const ctx = await setup();
    await ctx.players.recordPvpResult(ctx.aId, ctx.bId);
    await ctx.players.recordPvpResult(ctx.bId, ctx.aId);
    const standings = await ctx.players.standings(10);
    expect(standings.length).toBe(2);
    for (let i = 1; i < standings.length; i++) {
      expect(standings[i - 1]!.rating).toBeGreaterThanOrEqual(standings[i]!.rating);
    }
    expect(standings[0]!.pvpWins).toBe(1);
    expect(standings[0]!.pvpLosses).toBe(1);
  });

  it("без каталога игроков бой проходит без начисления рейтинга", async () => {
    // CommandHandler без players — старые тесты/окружения не ломаются.
    const store = new WorldStore(new MemoryPersistence());
    const handler = new CommandHandler(store);
    const alice = await store.createWorld("alice", "home-a", "small");
    await store.createWorld("bob", "home-b", "small");
    const aliceEvents = collect(store, alice.worldId);
    await handler.execute({ type: "JoinArena" }, "alice");
    const r2 = await handler.execute({ type: "JoinArena" }, "bob");
    if (!r2.ok) throw new Error("join bob отклонён");
    const combatId = combatIdOf(aliceEvents);
    await handler.execute({ type: "SubmitCombatAction", combatId, action: { kind: "attack" } }, "bob");
    const retreat = await handler.execute(
      { type: "SubmitCombatAction", combatId, action: { kind: "retreat" } },
      "alice",
    );
    expect(retreat.ok).toBe(true);
    const entry = (await store.getCombat(combatId))!;
    // Каталога нет — начисления нет, но бой прошёл без ошибок.
    expect(entry.ratingRecorded).toBeFalsy();
  });
});
