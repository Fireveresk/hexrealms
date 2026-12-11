/**
 * Индивидуальные персонажи отряда (Sprint 4, issue #10): у каждого участника
 * мира — своя позиция, золото/опыт, герой и инвентарь; независимые ходы;
 * проекция собирается под запросившего, чужие герои — в поле party.
 */
import { describe, expect, it } from "vitest";
import { generateWorld, type WorldEventKind } from "@hexrealms/game-domain";
import { CommandHandler } from "../src/commands.js";
import { MemoryPersistence } from "../src/persistence/index.js";
import { WorldStore, buildWorldView, memberOf, type WorldState } from "../src/store.js";

function seedWithEvent(kind: WorldEventKind): string {
  for (let i = 0; i < 100; i++) {
    const seed = `party-${kind}-${i}`;
    const map = generateWorld(seed, { size: "medium" });
    if (map.events.some((e) => e.kind === kind)) return seed;
  }
  throw new Error(`нет сида с kind=${kind}`);
}

async function setupCoop(seed = "party-coop-0"): Promise<{
  handler: CommandHandler;
  store: WorldStore;
  state: WorldState;
}> {
  const store = new WorldStore(new MemoryPersistence());
  const handler = new CommandHandler(store);
  const state = await store.createWorld("owner", seed, "medium");
  await handler.execute({ type: "InviteToParty", worldId: state.worldId, playerId: "guest" }, "owner");
  return { handler, store, state };
}

describe("индивидуальные персонажи отряда (issue #10)", () => {
  it("у новичка — своя позиция (спавн) и пустой инвентарь", async () => {
    const { state } = await setupCoop();
    const guest = memberOf(state, "guest");
    expect(guest.position).toEqual(state.map.spawn);
    expect(guest.inventory.items).toEqual([]);
    expect(guest.gold).toBe(0);
    // Проекция под гостя: его позиция + party с владельцем.
    const guestView = buildWorldView(state, "guest");
    expect(guestView.playerPosition).toEqual(state.map.spawn);
    expect(guestView.party).toEqual([
      { playerId: state.playerId, q: state.map.spawn.q, r: state.map.spawn.r },
    ]);
  });

  it("независимые ходы: A и B расходятся в разные стороны", async () => {
    const { handler, state } = await setupCoop();
    const spawn = state.map.spawn;
    // Две разные проходимые соседние клетки (без боёв — чтобы не стартовать бой).
    const hasBattle = (q: number, r: number) =>
      state.map.events.some((e) => e.q === q && e.r === r && e.kind === "battle");
    const passable = [
      { q: spawn.q + 1, r: spawn.r },
      { q: spawn.q, r: spawn.r + 1 },
      { q: spawn.q - 1, r: spawn.r },
      { q: spawn.q, r: spawn.r - 1 },
      { q: spawn.q + 1, r: spawn.r - 1 },
      { q: spawn.q - 1, r: spawn.r + 1 },
    ].filter(
      (h) => (state.map.tiles[`${h.q},${h.r}`]?.passable ?? false) && !hasBattle(h.q, h.r),
    );
    expect(passable.length).toBeGreaterThanOrEqual(2);
    const toA = passable[0]!;
    const toB = passable[1]!;
    const rA = await handler.execute(
      { type: "MoveTo", worldId: state.worldId, to: toA },
      "owner",
    );
    const rB = await handler.execute(
      { type: "MoveTo", worldId: state.worldId, to: toB },
      "guest",
    );
    expect(rA.ok && rB.ok).toBe(true);
    // Позиции разъехались: у каждого своя.
    expect(memberOf(state, "owner").position).toEqual(toA);
    expect(memberOf(state, "guest").position).toEqual(toB);
    // Проекция владельца: сам на toA, гость в party на toB.
    const viewA = buildWorldView(state, "owner");
    expect(viewA.playerPosition).toEqual(toA);
    expect(viewA.party).toEqual([{ playerId: "guest", q: toB.q, r: toB.r }]);
    // Проекция гостя зеркальна.
    const viewB = buildWorldView(state, "guest");
    expect(viewB.playerPosition).toEqual(toB);
    expect(viewB.party).toEqual([{ playerId: "owner", q: toA.q, r: toA.r }]);
  });

  it("лут и награды персональны: сокровище у A — не у B", async () => {
    const { handler, state } = await setupCoop(seedWithEvent("treasure"));
    const event = state.map.events.find((e) => e.kind === "treasure")!;
    memberOf(state, "owner").position = { q: event.q, r: event.r };
    const r = await handler.execute(
      { type: "ResolveEvent", worldId: state.worldId, eventId: event.id },
      "owner",
    );
    expect(r.ok).toBe(true);
    const ownerGold = memberOf(state, "owner").gold;
    expect(ownerGold).toBeGreaterThan(0);
    expect(memberOf(state, "owner").experience).toBeGreaterThan(0);
    // У гостя — ничего.
    expect(memberOf(state, "guest").gold).toBe(0);
    expect(memberOf(state, "guest").experience).toBe(0);
    // Предмет — только у владельца (issue #10: инвентари независимы).
    const viewGuest = buildWorldView(state, "guest");
    expect(viewGuest.inventory.items).toEqual([]);
    expect(viewGuest.gold).toBe(0);
    const viewOwner = buildWorldView(state, "owner");
    expect(viewOwner.inventory.items.length).toBeGreaterThan(0);
  });

  it("перки и экипировка персональны: выбор усиления гостя не трогает владельца", async () => {
    const { handler, state } = await setupCoop();
    // Принудительно открываем выбор обоим (в тесте допустимо).
    memberOf(state, "guest").hero.pendingPerkChoice = true;
    const r = await handler.execute(
      { type: "ChoosePerk", worldId: state.worldId, perkId: "berserk" },
      "guest",
    );
    expect(r.ok).toBe(true);
    expect(memberOf(state, "guest").hero.perks).toEqual(["berserk"]);
    expect(memberOf(state, "owner").hero.perks).toEqual([]);
    // Гость не владелец — приглашать не может.
    const invite = await handler.execute(
      { type: "InviteToParty", worldId: state.worldId, playerId: "owner" },
      "guest",
    );
    expect(invite.ok).toBe(false);
  });

  it("рестарт на той же персистентности: позиции и инвентари обоих сохраняются", async () => {
    const persistence = new MemoryPersistence();
    const store = new WorldStore(persistence);
    const handler = new CommandHandler(store);
    const state = await store.createWorld("owner", "party-resume", "medium");
    await handler.execute({ type: "InviteToParty", worldId: state.worldId, playerId: "guest" }, "owner");
    const toA = { q: 1, r: 0 };
    await handler.execute({ type: "MoveTo", worldId: state.worldId, to: toA }, "owner");
    await store.grantItem(state, "owner", "rusty-sword");
    // «Рестарт сервера»: новый стор на той же персистентности.
    const store2 = new WorldStore(persistence);
    const restored = (await store2.get(state.worldId))!;
    expect(memberOf(restored, "owner").position).toEqual(toA);
    expect(memberOf(restored, "owner").inventory.items).toContain("rusty-sword");
    expect(memberOf(restored, "guest").position).toEqual(restored.map.spawn);
    expect(memberOf(restored, "guest").inventory.items).toEqual([]);
  });
});
