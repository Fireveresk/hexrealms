/**
 * Прогрессия героя (Sprint 2, issue 4): левел-ап после боя открывает выбор
 * усиления; выбор персистентен; replay восстанавливает героя; отказы 422.
 * Состав врагов зависит от случайного worldId — ищем мир, где бой выигрывается.
 */
import { describe, expect, it } from "vitest";
import type { DomainEvent } from "@hexrealms/game-contracts";
import { CommandHandler } from "../src/commands.js";
import { MemoryPersistence } from "../src/persistence/index.js";
import { WorldStore, memberOf, type WorldState } from "../src/store.js";

interface Ctx {
  handler: CommandHandler;
  store: WorldStore;
  persistence: MemoryPersistence;
  state: WorldState;
  worldId: string;
}

/** Мир с боем у ног; опыт подведён к порогу левел-апа. */
async function setupBattle(seed = "progression"): Promise<Ctx> {
  const persistence = new MemoryPersistence();
  const store = new WorldStore(persistence);
  const handler = new CommandHandler(store);
  // medium: больше событий — нужен второй неразрешённый бой для теста перков.
  const state = await store.createWorld("hero", seed, "medium");
  memberOf(state, "hero").experience = 95; // победа даёт ≥8 XP — пересечём порог 100.
  const battle = state.map.events.find((e) => e.kind === "battle")!;
  memberOf(state, "hero").position = { q: battle.q, r: battle.r };
  return { handler, store, persistence, state, worldId: state.worldId };
}

async function startBattleAt(
  ctx: Ctx,
  state: WorldState,
): Promise<string> {
  // Предпочитаем неразрешённые бои (после победы первое battle-событие resolved).
  const battle =
    state.map.events.find((e) => e.kind === "battle" && state.pendingEvents.has(e.id)) ??
    state.map.events.find((e) => e.kind === "battle")!;
  memberOf(state, "hero").position = { q: battle.q, r: battle.r };
  const r = await ctx.handler.execute(
    { type: "ResolveEvent", worldId: state.worldId, eventId: battle.id },
    "hero",
  );
  expect(r.ok).toBe(true);
  if (!r.ok) throw new Error("ResolveEvent отклонён");
  const started = r.events.find((e) => e.type === "CombatStarted");
  if (!started || !("combatId" in started)) throw new Error("CombatStarted не пришёл");
  return started.combatId as string;
}

/** Атакует до терминальной фазы; возвращает исход и события хода. */
async function attackOnce(
  ctx: Ctx,
  combatId: string,
): Promise<{ state: string; events: DomainEvent[] } | { rejected: true }> {
  const r = await ctx.handler.execute(
    { type: "SubmitCombatAction", combatId, action: { kind: "attack" } },
    "hero",
  );
  if (!r.ok) return { rejected: true };
  const resolved = r.events.find((e) => e.type === "CombatActionResolved");
  if (!resolved || !("state" in resolved)) return { rejected: true };
  return { state: resolved.state as string, events: r.events };
}

/** Доводит бой до терминальной фазы. */
async function finishBattle(ctx: Ctx, combatId: string): Promise<{ state: string; events: DomainEvent[] }> {
  let last: { state: string; events: DomainEvent[] } | undefined;
  for (let i = 0; i < 100; i++) {
    const step = await attackOnce(ctx, combatId);
    if ("rejected" in step) break;
    last = step;
    if (step.state !== "actor_turn") break;
  }
  expect(last).toBeDefined();
  return last!;
}

/**
 * Свежий мир + бой до победы. Состав врагов детерминирован сидом мира
 * (issue #11: сид боя от state.seed, не от случайного worldId) — перебираем
 * СИДЫ МИРА, пока не найдётся выигрываемый (обычно с первой попытки).
 */
async function fightToVictory(): Promise<{ ctx: Ctx; terminal: { state: string; events: DomainEvent[] } }> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const ctx = await setupBattle(`progression-${attempt}`);
    const combatId = await startBattleAt(ctx, ctx.state);
    const terminal = await finishBattle(ctx, combatId);
    if (terminal.state === "victory") return { ctx, terminal };
  }
  throw new Error("не удалось найти выигрываемый бой за 40 попыток");
}

describe("прогрессия героя (issue 4)", () => {
  it("победа с левел-апом → PerkChoiceOffered; выбор → PerkChosen; replay сохраняет", async () => {
    const { ctx, terminal } = await fightToVictory();
    const { handler, store, persistence, worldId } = ctx;

    const offered = terminal.events.find((e) => e.type === "PerkChoiceOffered");
    expect(offered).toBeDefined();
    if (!offered || !("options" in offered)) throw new Error("PerkChoiceOffered без options");
    expect(offered.level).toBe(2);
    expect(offered.options.length).toBeGreaterThanOrEqual(2);

    const state = (await store.get(worldId))!;
    expect(memberOf(state, "hero").hero.pendingPerkChoice).toBe(true);

    const chosen = await handler.execute({ type: "ChoosePerk", worldId, perkId: "berserk" }, "hero");
    expect(chosen.ok).toBe(true);
    if (chosen.ok) {
      expect(chosen.events.some((e) => e.type === "PerkChosen")).toBe(true);
    }
    expect(memberOf(state, "hero").hero.perks).toEqual(["berserk"]);
    expect(memberOf(state, "hero").hero.pendingPerkChoice).toBe(false);

    // Replay: новый стор над той же персистентностью видит героя.
    const store2 = new WorldStore(persistence);
    const restored = (await store2.get(worldId))!;
    expect(memberOf(restored, "hero").hero.perks).toEqual(["berserk"]);
    expect(memberOf(restored, "hero").hero.pendingPerkChoice).toBe(false);
  });

  it("выбор без левел-апа → no_pending_perk", async () => {
    const ctx = await setupBattle();
    const early = await ctx.handler.execute(
      { type: "ChoosePerk", worldId: ctx.worldId, perkId: "berserk" },
      "hero",
    );
    expect(early.ok).toBe(false);
    if (!early.ok) expect(early.rejection.code).toBe("no_pending_perk");
  });

  it("невалидный перк → invalid_perk; повторный выбор после взятия → отказ", async () => {
    const { ctx } = await fightToVictory();
    const { handler, worldId } = ctx;

    const unknown = await handler.execute({ type: "ChoosePerk", worldId, perkId: "nope" }, "hero");
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.rejection.code).toBe("invalid_perk");

    const first = await handler.execute({ type: "ChoosePerk", worldId, perkId: "bulwark" }, "hero");
    expect(first.ok).toBe(true);

    // Выбор сделан: pending снят — повторные выборы отклоняются.
    for (const perkId of ["bulwark", "swiftness"]) {
      const again = await handler.execute({ type: "ChoosePerk", worldId, perkId }, "hero");
      expect(again.ok).toBe(false);
      if (!again.ok) expect(again.rejection.code).toBe("no_pending_perk");
    }
  });

  it("усиление влияет на следующий бой: maxHp выше", async () => {
    const { ctx } = await fightToVictory();
    const { handler, store, worldId } = ctx;

    const r1 = await handler.execute({ type: "ChoosePerk", worldId, perkId: "toughness" }, "hero");
    expect(r1.ok).toBe(true);

    const state = (await store.get(worldId))!;
    const combatId = await startBattleAt(ctx, state);
    void combatId;
    const entry = await store.getCombat(combatId);
    expect(entry).toBeDefined();
    const player = entry!.combat.actors.find((a) => a.id === "player")!;
    // Уровень 2: 20+6=26 база; toughness +15 → 41.
    expect(player.maxHp).toBe(41);
  });
});

describe("характеристики (issue #22)", () => {
  it("левел-ап даёт 3 очка; RaiseAttribute тратит очко и эмитит событие", async () => {
    const { ctx } = await fightToVictory();
    const { handler, store, persistence, worldId } = ctx;

    const state = (await store.get(worldId))!;
    expect(memberOf(state, "hero").hero.attributePoints).toBe(3);

    const raised = await handler.execute(
      { type: "RaiseAttribute", worldId, attribute: "str" },
      "hero",
    );
    expect(raised.ok).toBe(true);
    if (raised.ok) {
      expect(raised.events.some((e) => e.type === "AttributeRaised")).toBe(true);
    }
    expect(memberOf(state, "hero").hero.attributes.str).toBe(1);
    expect(memberOf(state, "hero").hero.attributePoints).toBe(2);

    // Replay: новый стор над той же персистентностью видит распределение.
    const store2 = new WorldStore(persistence);
    const restored = (await store2.get(worldId))!;
    expect(memberOf(restored, "hero").hero.attributes.str).toBe(1);
    expect(memberOf(restored, "hero").hero.attributePoints).toBe(2);
  });

  it("RaiseAttribute без очков → no_attribute_points", async () => {
    const ctx = await setupBattle();
    const early = await ctx.handler.execute(
      { type: "RaiseAttribute", worldId: ctx.worldId, attribute: "con" },
      "hero",
    );
    expect(early.ok).toBe(false);
    if (!early.ok) expect(early.rejection.code).toBe("no_attribute_points");
  });

  it("телосложение увеличивает HP в следующем бою", async () => {
    const { ctx } = await fightToVictory();
    const { handler, store, worldId } = ctx;

    const r1 = await handler.execute(
      { type: "RaiseAttribute", worldId, attribute: "con" },
      "hero",
    );
    expect(r1.ok).toBe(true);

    const state = (await store.get(worldId))!;
    const combatId = await startBattleAt(ctx, state);
    const entry = await store.getCombat(combatId);
    const player = entry!.combat.actors.find((a) => a.id === "player")!;
    // Уровень 2: 26 база + 2 HP за очко телосложения → 28.
    expect(player.maxHp).toBe(28);
  });
});
