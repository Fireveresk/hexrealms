/**
 * Кампания (issue #12): мир с цепочкой заданий; прогресс охоты (победы),
 * сбора (сокровища/сундуки) и глубин (выход из данжа); награды актёру;
 * персистентность цепочки через снапшот.
 */
import { describe, expect, it } from "vitest";
import type { DomainEvent } from "@hexrealms/game-contracts";
import { CommandHandler } from "../src/commands.js";
import { MemoryPersistence } from "../src/persistence/index.js";
import { WorldStore, buildWorldView, memberOf, type WorldState } from "../src/store.js";

interface Ctx {
  store: WorldStore;
  handler: CommandHandler;
  state: WorldState;
  persistence: MemoryPersistence;
}

async function setup(seed = "camp-test"): Promise<Ctx> {
  const persistence = new MemoryPersistence();
  const store = new WorldStore(persistence);
  const handler = new CommandHandler(store);
  const state = await store.createWorld("hero", seed, "small", { campaign: true });
  return { store, handler, state, persistence };
}

describe("кампания (issue #12)", () => {
  it("CreateWorld campaign:true — цепочка в проекции, активен первый квест", async () => {
    const { state } = await setup();
    const view = buildWorldView(state, "hero");
    expect(view.campaign).toBeDefined();
    expect(view.campaign?.total).toBe(6);
    expect(view.campaign?.done).toBe(0);
    expect(view.campaign?.completed).toBe(false);
    expect(view.campaign?.active?.index).toBe(0);
    expect(view.campaign?.active?.type).toBe("hunt");
    expect(view.campaign?.active?.title).toBe("Охота");
    expect(view.campaign?.active?.description).toContain("2");
  });

  it("обычный мир — без кампании", async () => {
    const persistence = new MemoryPersistence();
    const store = new WorldStore(persistence);
    const state = await store.createWorld("hero", "plain", "small");
    expect(buildWorldView(state, "hero").campaign).toBeUndefined();
    expect(state.campaign).toBeNull();
  });

  it("сбор: resolveEvent treasure продвигает активный квест collect", async () => {
    const { store, state } = await setup();
    // Проходим охоту (2 победы) напрямую — деталь боя покрыта e2e.
    store.progressCampaign(state, "hero", "hunt");
    store.progressCampaign(state, "hero", "hunt");
    expect(state.campaign?.activeIndex).toBe(1);

    const treasure = state.map.events.find((e) => e.kind === "treasure")!;
    memberOf(state, "hero").position = { q: treasure.q, r: treasure.r };
    const goldBefore = memberOf(state, "hero").gold;
    const before = store.getEvents(state.worldId).length;
    await store.resolveEvent(state, "hero", treasure.id);
    const newEvents = store.getEvents(state.worldId).slice(before) as DomainEvent[];

    expect(newEvents.some((e) => e.type === "QuestProgressed")).toBe(true);
    const view = buildWorldView(state, "hero");
    expect(view.campaign?.active?.type).toBe("collect");
    expect(view.campaign?.active?.progress).toBe(1);
    expect(memberOf(state, "hero").gold).toBeGreaterThan(goldBefore);
  });

  it("прогресс не того типа не засчитывается (collect при активной охоте)", async () => {
    const { store, state } = await setup();
    const events = store.progressCampaign(state, "hero", "collect");
    expect(events).toEqual([]);
    expect(buildWorldView(state, "hero").campaign?.active?.progress).toBe(0);
  });

  it("выход из данжа засчитывает delve активному квесту", async () => {
    const { store, state } = await setup();
    // Доходим до delve (квест 3): охота×2, сбор×target, охота×3.
    for (const type of ["hunt", "collect", "hunt"] as const) {
      const q = state.campaign!.quests[state.campaign!.activeIndex]!;
      expect(q.type).toBe(type);
      for (let i = 0; i < q.target; i++) store.progressCampaign(state, "hero", type);
    }
    expect(state.campaign?.quests[state.campaign!.activeIndex]?.type).toBe("delve");

    const dungeon = state.map.events.find((e) => e.kind === "dungeon")!;
    await store.enterDungeon(state, "hero", dungeon.id);
    await store.exitDungeon(state, "hero");
    const view = buildWorldView(state, "hero");
    expect(view.campaign?.active?.type).toBe("collect");
    expect(view.campaign?.done).toBe(4);
  });

  it("полная цепочка → CampaignCompleted, награды, completed; снапшот хранит", async () => {
    const { store, state, persistence } = await setup("camp-full");
    const goldStart = memberOf(state, "hero").gold;
    const xpStart = memberOf(state, "hero").experience;
    const all: DomainEvent[] = [];
    while (!state.campaign!.completed) {
      const q = state.campaign!.quests[state.campaign!.activeIndex]!;
      for (let i = 0; i < q.target; i++) {
        all.push(...store.progressCampaign(state, "hero", q.type));
      }
    }
    expect(all.some((e) => e.type === "CampaignCompleted")).toBe(true);
    expect(state.campaign?.completed).toBe(true);
    expect(buildWorldView(state, "hero").campaign?.active).toBeNull();
    expect(buildWorldView(state, "hero").campaign?.completed).toBe(true);
    // После завершения прогресс не копится.
    expect(store.progressCampaign(state, "hero", "hunt")).toEqual([]);
    expect(memberOf(state, "hero").gold).toBeGreaterThan(goldStart);
    expect(memberOf(state, "hero").experience).toBeGreaterThan(xpStart);

    // Персистентность: свежий стор над той же персистентностью видит прогресс.
    await store.persistSnapshot(state);
    const store2 = new WorldStore(persistence);
    const restored = (await store2.get(state.worldId))!;
    expect(restored.campaign?.completed).toBe(true);
    expect(buildWorldView(restored, "hero").campaign?.done).toBe(6);
  });

  it("события квестов проходят реплей журнала (event sourcing parity)", async () => {
    const { store, state } = await setup("camp-replay");
    // Журналируемый путь: resolveEvent эмитит QuestProgressed в журнал.
    // Охоту догоняем прямым вызовом (не журналируется) — реплей её не видит,
    // а прогресс сбора восстанавливается из QuestProgressed.
    store.progressCampaign(state, "hero", "hunt");
    store.progressCampaign(state, "hero", "hunt");
    const treasure = state.map.events.find((e) => e.kind === "treasure")!;
    memberOf(state, "hero").position = { q: treasure.q, r: treasure.r };
    await store.resolveEvent(state, "hero", treasure.id);

    const replayed = store.replay(state.worldId, store.getEvents(state.worldId));
    expect(replayed.campaign?.quests[1]?.progress).toBe(1);
    expect(replayed.campaign?.quests[1]?.done).toBe(false);
  });
});
