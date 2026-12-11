/**
 * Инвентарь/экипировка (Sprint 2, issue 5): дроп с сокровищ/сундуков,
 * экипировка по слотам, влияние на статы боя, персистентность и отказы.
 */
import { describe, expect, it } from "vitest";
import {
  EQUIP_SLOTS,
  generateWorld,
  itemById,
  type WorldEventKind,
} from "@hexrealms/game-domain";
import { CommandHandler } from "../src/commands.js";
import { MemoryPersistence } from "../src/persistence/index.js";
import { WorldStore, memberOf, type WorldState } from "../src/store.js";

/** Детерминированно подбирает сид, в котором есть событие нужного вида. */
function seedWithEvent(kind: WorldEventKind): string {
  for (let i = 0; i < 100; i++) {
    const seed = `inv-${kind}-${i}`;
    const map = generateWorld(seed, { size: "medium" });
    if (map.events.some((e) => e.kind === kind)) return seed;
  }
  throw new Error(`нет сида с kind=${kind}`);
}

async function setup(seed: string): Promise<{
  handler: CommandHandler;
  store: WorldStore;
  persistence: MemoryPersistence;
  state: WorldState;
}> {
  const persistence = new MemoryPersistence();
  const store = new WorldStore(persistence);
  const handler = new CommandHandler(store);
  const state = await store.createWorld("hero", seed, "medium");
  return { handler, store, persistence, state };
}

/** Стоит на гексе события и разрешает его; возвращает события ответа. */
async function resolveAt(
  ctx: Awaited<ReturnType<typeof setup>>,
  kind: WorldEventKind,
): Promise<{ eventId: string; events: Array<{ type: string; itemId?: string }> }> {
  const event = ctx.state.map.events.find((e) => e.kind === kind && ctx.state.pendingEvents.has(e.id))!;
  expect(event, `событие kind=${kind} должно существовать`).toBeDefined();
  memberOf(ctx.state, "hero").position = { q: event.q, r: event.r };
  const r = await ctx.handler.execute(
    { type: "ResolveEvent", worldId: ctx.state.worldId, eventId: event.id },
    "hero",
  );
  expect(r.ok).toBe(true);
  if (!r.ok) throw new Error("ResolveEvent отклонён");
  return { eventId: event.id, events: r.events as Array<{ type: string; itemId?: string }> };
}

describe("инвентарь (issue 5)", () => {
  it("treasure/chest дают предмет: ItemGained + инвентарь в проекции", async () => {
    for (const kind of ["treasure", "chest"] as const) {
      const ctx = await setup(seedWithEvent(kind));
      const { events } = await resolveAt(ctx, kind);
      const gained = events.find((e) => e.type === "ItemGained");
      expect(gained).toBeDefined();
      expect(gained!.itemId).toBeDefined();
      expect(memberOf(ctx.state, "hero").inventory.items).toContain(gained!.itemId);
      expect(itemById(gained!.itemId!)).toBeDefined();
    }
  });

  it("battle НЕ даёт предмет (только золото/опыт)", async () => {
    const ctx = await setup(seedWithEvent("battle"));
    const { events } = await resolveAt(ctx, "battle");
    // battle разрешается в CombatStarted, не в EventResolved.
    expect(events.some((e) => e.type === "ItemGained")).toBe(false);
    expect(memberOf(ctx.state, "hero").inventory.items).toEqual([]);
  });

  it("экипировка: EquipItem → ItemEquipped, слот занят, замена работает", async () => {
    const ctx = await setup(seedWithEvent("treasure"));
    const { events } = await resolveAt(ctx, "treasure");
    const itemId = events.find((e) => e.type === "ItemGained")!.itemId!;
    const slot = itemById(itemId)!.slot;

    const missing = await ctx.handler.execute(
      { type: "EquipItem", worldId: ctx.state.worldId, itemId: "chainmail" },
      "hero",
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.rejection.code).toBe("item_not_found");

    const r = await ctx.handler.execute(
      { type: "EquipItem", worldId: ctx.state.worldId, itemId },
      "hero",
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.events.some((e) => e.type === "ItemEquipped")).toBe(true);
    expect(memberOf(ctx.state, "hero").inventory.equipment[slot]).toBe(itemId);

    // Дать второй предмет принудительно (в тесте допустимо) и заменить.
    await ctx.store.grantItem(ctx.state, "hero", "chainmail");
    const r2 = await ctx.handler.execute(
      { type: "EquipItem", worldId: ctx.state.worldId, itemId: "chainmail" },
      "hero",
    );
    expect(r2.ok).toBe(true);
    expect(memberOf(ctx.state, "hero").inventory.equipment.armor).toBe("chainmail");

    // Replay: экипировка восстановлена из персистентности.
    const store2 = new WorldStore(ctx.persistence);
    const restored = (await store2.get(ctx.state.worldId))!;
    expect(memberOf(restored, "hero").inventory.equipment.armor).toBe("chainmail");
    expect(memberOf(restored, "hero").inventory.items).toContain(itemId);
  });

  it("экипировка меняет статы в бою", async () => {
    const ctx = await setup(seedWithEvent("battle"));
    await ctx.store.grantItem(ctx.state, "hero", "rusty-sword");
    await ctx.store.equipItem(ctx.state, "hero", "rusty-sword", "weapon");

    const battle = ctx.state.map.events.find((e) => e.kind === "battle")!;
    memberOf(ctx.state, "hero").position = { q: battle.q, r: battle.r };
    const r = await ctx.handler.execute(
      { type: "ResolveEvent", worldId: ctx.state.worldId, eventId: battle.id },
      "hero",
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const started = r.events.find((e) => e.type === "CombatStarted");
    if (!started || !("combatId" in started)) throw new Error("CombatStarted не пришёл");
    const entry = (await ctx.store.getCombat(started.combatId as string))!;
    const player = entry.combat.actors.find((a) => a.id === "player")!;
    // Уровень 1: атака 5; ржавый меч +2 → 7.
    expect(player.attack).toBe(7);
  });

  it("снятие: UnequipItem → ItemUnequipped, слот освобождён, предмет остаётся в инвентаре", async () => {
    const ctx = await setup(seedWithEvent("treasure"));
    const { events } = await resolveAt(ctx, "treasure");
    const itemId = events.find((e) => e.type === "ItemGained")!.itemId!;
    const slot = itemById(itemId)!.slot;
    await ctx.handler.execute(
      { type: "EquipItem", worldId: ctx.state.worldId, itemId },
      "hero",
    );
    expect(memberOf(ctx.state, "hero").inventory.equipment[slot]).toBe(itemId);

    // Снять неэкипированный предмет — отказ.
    await ctx.store.grantItem(ctx.state, "hero", "chainmail");
    const bad = await ctx.handler.execute(
      { type: "UnequipItem", worldId: ctx.state.worldId, itemId: "chainmail" },
      "hero",
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.rejection.code).toBe("item_not_equipped");

    const r = await ctx.handler.execute(
      { type: "UnequipItem", worldId: ctx.state.worldId, itemId },
      "hero",
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.events.some((e) => e.type === "ItemUnequipped")).toBe(true);
    expect(memberOf(ctx.state, "hero").inventory.equipment[slot]).toBeFalsy();
    expect(memberOf(ctx.state, "hero").inventory.items).toContain(itemId);
    // Регрессия: слот обнуляется в null, а не удаляется — иначе клиентская
    // Zod-схема (все 9 ключей обязательны) роняет parse view после снятия.
    expect(Object.keys(memberOf(ctx.state, "hero").inventory.equipment).sort()).toEqual(
      EQUIP_SLOTS.toSorted(),
    );

    // Replay: слот остался пустым.
    const store2 = new WorldStore(ctx.persistence);
    const restored = (await store2.get(ctx.state.worldId))!;
    // Слитый со старыми снапшотами стейт отдаёт null вместо undefined.
    expect(memberOf(restored, "hero").inventory.equipment[slot]).toBeNull();
  });

  it("расходник: UseItem лечит в бою, тратит предмет, без боя — отказ", async () => {
    const ctx = await setup(seedWithEvent("battle"));
    await ctx.store.grantItem(ctx.state, "hero", "healing-potion");
    await ctx.store.grantItem(ctx.state, "hero", "rusty-sword");

    // Вне боя расходник не применяется.
    const noCombat = await ctx.handler.execute(
      { type: "UseItem", worldId: ctx.state.worldId, itemId: "healing-potion" },
      "hero",
    );
    expect(noCombat.ok).toBe(false);
    if (!noCombat.ok) expect(noCombat.rejection.code).toBe("combat_not_found");

    // Не расходный предмет отклоняется.
    const notConsumable = await ctx.handler.execute(
      { type: "UseItem", worldId: ctx.state.worldId, itemId: "rusty-sword" },
      "hero",
    );
    expect(notConsumable.ok).toBe(false);
    if (!notConsumable.ok) expect(notConsumable.rejection.code).toBe("invalid_command");

    // Начать бой.
    const battle = ctx.state.map.events.find((e) => e.kind === "battle")!;
    memberOf(ctx.state, "hero").position = { q: battle.q, r: battle.r };
    const r = await ctx.handler.execute(
      { type: "ResolveEvent", worldId: ctx.state.worldId, eventId: battle.id },
      "hero",
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const started = r.events.find((e) => e.type === "CombatStarted");
    if (!started || !("combatId" in started)) throw new Error("CombatStarted не пришёл");
    const entry = (await ctx.store.getCombat(started.combatId as string))!;
    const player = entry.combat.actors.find((a) => a.id === "player")!;
    player.hp = 5;
    await ctx.store.saveCombatEntry(entry);

    const use = await ctx.handler.execute(
      { type: "UseItem", worldId: ctx.state.worldId, itemId: "healing-potion" },
      "hero",
    );
    expect(use.ok).toBe(true);
    if (use.ok) {
      const used = use.events.find((e) => e.type === "ItemUsed");
      expect(used).toBeDefined();
      expect(used && "heal" in used && used.heal).toBe(12);
    }
    const after = (await ctx.store.getCombat(started.combatId as string))!;
    const healed = after.combat.actors.find((a) => a.id === "player")!;
    expect(healed.hp).toBe(Math.min(healed.maxHp, 5 + 12));
    expect(memberOf(ctx.state, "hero").inventory.items).not.toContain("healing-potion");
    // Не расходный предмет остался нетронутым.
    expect(memberOf(ctx.state, "hero").inventory.items).toContain("rusty-sword");

    // Replay: предмет не вернулся после перезагрузки стейта.
    const store2 = new WorldStore(ctx.persistence);
    const restored = (await store2.get(ctx.state.worldId))!;
    expect(memberOf(restored, "hero").inventory.items).not.toContain("healing-potion");
  });
});
