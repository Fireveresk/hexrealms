/**
 * Юнит-тесты клиентского стора (issue 17): создание/резюме мира,
 * навигация экранов, реакция на доменные события по WS.
 * API и localStorage подменяются фейками.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CombatView, Command, DomainEvent, WorldView } from "@hexrealms/game-contracts";
import { createGameStore, type GameStore } from "./store.js";
import type { GameApi } from "../api/client.js";

const WORLD_ID = "11111111-2222-4333-8444-555555555555";
const COMBAT_ID = "00000000-0000-4000-8000-000000000000";

function makeCombat(overrides: Partial<CombatView> = {}): CombatView {
  return {
    combatId: COMBAT_ID,
    worldId: WORLD_ID,
    state: "actor_turn",
    round: 1,
    actors: [
      {
        id: "player",
        name: "Герой",
        side: "player",
        hp: 30,
        maxHp: 30,
        abilities: [
          { abilityId: "power_strike", name: "Мощный удар", cooldownRounds: 3, remainingRounds: 0 },
        ],
      },
      {
        id: "enemy-1",
        name: "Гоблин 1",
        side: "enemy",
        hp: 12,
        maxHp: 12,
        abilities: [],
      },
    ],
    currentActorId: "player",
    log: ["Бой начался"],
    ...overrides,
  };
}

function makeView(overrides: Partial<WorldView> = {}): WorldView {
  return {
    worldId: WORLD_ID,
    playerId: "00000000-0000-0000-0000-000000000000",
    memberIds: ["00000000-0000-0000-0000-000000000000"],
    hero: {
      perks: [],
      pendingPerkChoice: false,
      attributes: { str: 0, agi: 0, con: 0, will: 0 },
      attributePoints: 0,
    },
    inventory: { items: [], equipment: { weapon: null, shield: null, helmet: null, armor: null, hands: null, legs: null, belt: null, amulet: null, earrings: null } },
    size: "small",
    playerPosition: { q: 0, r: 0 },
    hexes: [
      { q: 0, r: 0, fog: "visible", terrain: "plains", passable: true },
      { q: 1, r: 0, fog: "visible", terrain: "forest", passable: true, event: { id: "evt-1", kind: "battle" } },
    ],
    gold: 0,
    experience: 0,
    dungeonRunId: null,
    ...overrides,
  };
}

class FakeApi implements GameApi {
  views = new Map<string, WorldView>();
  commands: Command[] = [];
  failViewOnce = false;
  created: string[] = [];
  combatView: CombatView | null = null;
  loggedIn: Array<{ email: string; password: string }> = [];
  registered: Array<{ email: string; password: string; name?: string }> = [];
  worldList: import("../api/client.js").WorldSummary[] = [];

  async register(email: string, password: string, name?: string) {
    // exactOptionalPropertyTypes: явно не кладём undefined в опциональное поле.
    this.registered.push(name === undefined ? { email, password } : { email, password, name });
    return { playerId: "p-1", token: `token-${email}`, name: name ?? "Герой" };
  }

  async login(email: string, password: string) {
    this.loggedIn.push({ email, password });
    return { playerId: "p-1", token: `token-${email}` };
  }

  async listWorlds() {
    return this.worldList;
  }

  async createWorld(seed: string) {
    this.created.push(seed);
    this.views.set(WORLD_ID, makeView());
    return { worldId: WORLD_ID };
  }
  async command(cmd: Command) {
    this.commands.push(cmd);
    if (cmd.type === "CreateWorld") {
      this.created.push(cmd.seed);
      this.views.set(WORLD_ID, makeView());
      return [
        {
          type: "WorldCreated",
          worldId: WORLD_ID,
          playerId: "00000000-0000-0000-0000-000000000000",
          seed: cmd.seed,
          size: cmd.size,
          worldGenVersion: 1,
          occurredAt: new Date().toISOString(),
        },
      ] as DomainEvent[];
    }
    if (cmd.type === "MoveTo") {
      const v = this.views.get(cmd.worldId)!;
      this.views.set(cmd.worldId, { ...v, playerPosition: cmd.to });
      return [
        {
          type: "HexEntered",
          worldId: cmd.worldId,
          playerId: "00000000-0000-0000-0000-000000000000",
          q: cmd.to.q,
          r: cmd.to.r,
          occurredAt: new Date().toISOString(),
        },
      ] as DomainEvent[];
    }
    return [] as DomainEvent[];
  }
  async getView(worldId: string) {
    if (this.failViewOnce) {
      this.failViewOnce = false;
      throw new Error("404");
    }
    const view = this.views.get(worldId);
    if (!view) throw new Error("404");
    return view;
  }
  async getCombat() {
    return this.combatView;
  }
  async getLeaderboard() {
    return [];
  }
  eventsUrl() {
    return "ws://localhost:9/v1/events";
  }
}

/** in-memory подмена localStorage. */
function fakeStorage(): void {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() {
      return data.size;
    },
  });
}

describe("game store", () => {
  let api: FakeApi;
  let store: GameStore;

  beforeEach(() => {
    fakeStorage();
    // Токен есть — init идёт по игровому пути (issue #7).
    localStorage.setItem("hexrealms.token", "test-token");
    api = new FakeApi();
    api.views.set(WORLD_ID, makeView());
    store = createGameStore({ api });
  });

  it("init создаёт мир при первом запуске и сохраняет worldId", async () => {
    await store.init();
    expect(store.getSnapshot().status).toBe("ready");
    expect(store.getSnapshot().worldId).toBe(WORLD_ID);
    expect(api.created).toHaveLength(1);
    expect(localStorage.getItem("hexrealms.worldId")).toBe(WORLD_ID);
  });

  it("init резюмит сохранённый мир без создания нового", async () => {
    localStorage.setItem("hexrealms.worldId", WORLD_ID);
    await store.init();
    expect(api.created).toHaveLength(0);
    expect(store.getSnapshot().view?.playerPosition).toEqual({ q: 0, r: 0 });
  });

  it("если сохранённый мир недоступен — создаётся новый", async () => {
    localStorage.setItem("hexrealms.worldId", WORLD_ID);
    api.failViewOnce = true;
    await store.init();
    expect(api.created).toHaveLength(1);
    expect(store.getSnapshot().status).toBe("ready");
  });

  it("moveTo шлёт команду и обновляет проекцию", async () => {
    await store.init();
    await store.moveTo({ q: 1, r: 0 });
    expect(api.commands.at(-1)).toMatchObject({ type: "MoveTo", to: { q: 1, r: 0 } });
    expect(store.getSnapshot().view?.playerPosition).toEqual({ q: 1, r: 0 });
  });

  it("raiseAttribute шлёт команду RaiseAttribute (issue #22)", async () => {
    await store.init();
    await store.raiseAttribute("str");
    expect(api.commands.at(-1)).toMatchObject({
      type: "RaiseAttribute",
      attribute: "str",
    });
  });

  it("CombatStarted по WS переключает экран на бой", async () => {
    await store.init();
    api.combatView = makeCombat();
    const event: DomainEvent = {
      type: "CombatStarted",
      combatId: COMBAT_ID,
      worldId: WORLD_ID,
      playerId: "00000000-0000-0000-0000-000000000000",
      state: "actor_turn",
      round: 1,
      actors: [],
      occurredAt: new Date().toISOString(),
    };
    await store.dispatchServerEvent(event);
    expect(store.getSnapshot().screen).toBe("battle");
  });

  it("useAbility шлёт команду способности (issue 19)", async () => {
    await store.init();
    api.combatView = makeCombat();
    await store.dispatchServerEvent({
      type: "CombatStarted",
      combatId: COMBAT_ID,
      worldId: WORLD_ID,
      playerId: "00000000-0000-0000-0000-000000000000",
      state: "actor_turn",
      round: 1,
      actors: [],
      occurredAt: new Date().toISOString(),
    });
    await store.useAbility("power_strike");
    expect(api.commands.at(-1)).toMatchObject({
      type: "SubmitCombatAction",
      combatId: COMBAT_ID,
      action: { kind: "ability", abilityId: "power_strike" },
    });
  });

  it("награды из CombatActionResolved сохраняются для экрана результата (issue 19)", async () => {
    await store.init();
    api.combatView = makeCombat();
    await store.dispatchServerEvent({
      type: "CombatStarted",
      combatId: COMBAT_ID,
      worldId: WORLD_ID,
      playerId: "00000000-0000-0000-0000-000000000000",
      state: "actor_turn",
      round: 1,
      actors: [],
      occurredAt: new Date().toISOString(),
    });
    await store.dispatchServerEvent({
      type: "CombatActionResolved",
      combatId: COMBAT_ID,
      state: "victory",
      actorId: "player",
      log: ["победа"],
      rewards: { gold: 25, experience: 40 },
      occurredAt: new Date().toISOString(),
    });
    expect(store.getSnapshot().lastCombatRewards).toEqual({ gold: 25, experience: 40 });
  });

  it("штраф за смерть из CombatActionResolved сохраняется (issue #24)", async () => {
    await store.init();
    api.combatView = makeCombat();
    await store.dispatchServerEvent({
      type: "CombatStarted",
      combatId: COMBAT_ID,
      worldId: WORLD_ID,
      playerId: "00000000-0000-0000-0000-000000000000",
      state: "actor_turn",
      round: 1,
      actors: [],
      occurredAt: new Date().toISOString(),
    });
    await store.dispatchServerEvent({
      type: "CombatActionResolved",
      combatId: COMBAT_ID,
      state: "defeat",
      actorId: "enemy-1",
      log: ["поражение"],
      deathPenalty: { gold: 12, experience: 25 },
      occurredAt: new Date().toISOString(),
    });
    expect(store.getSnapshot().lastDeathPenalty).toEqual({ gold: 12, experience: 25 });
    // Следующий бой сбрасывает штраф.
    await store.dispatchServerEvent({
      type: "CombatStarted",
      combatId: COMBAT_ID,
      worldId: WORLD_ID,
      playerId: "00000000-0000-4000-8000-000000000000",
      state: "actor_turn",
      round: 1,
      actors: [],
      occurredAt: new Date().toISOString(),
    });
    expect(store.getSnapshot().lastDeathPenalty).toBeNull();
  });

  it("состояние данжа восстанавливается из проекции после reload (issue 15/17)", async () => {
    await store.init();
    const runId = "22222222-2222-4222-8222-222222222222";
    api.views.set(WORLD_ID, makeView({ dungeonRunId: runId }));
    // Имитируем повторный init после reload: dispose + новый стор на том же api.
    store.dispose();
    const store2 = createGameStore({ api });
    await store2.init();
    const snap = store2.getSnapshot();
    expect(snap.dungeonRunId).toBe(runId);
    expect(snap.inDungeon).toBe(true);
    store2.dispose();
  });

  it("closeCombat возвращает на карту и очищает бой (issue 19)", async () => {
    await store.init();
    api.combatView = makeCombat();
    await store.dispatchServerEvent({
      type: "CombatStarted",
      combatId: COMBAT_ID,
      worldId: WORLD_ID,
      playerId: "00000000-0000-0000-0000-000000000000",
      state: "actor_turn",
      round: 1,
      actors: [],
      occurredAt: new Date().toISOString(),
    });
    store.setScreen("battle");
    store.closeCombat();
    const snap = store.getSnapshot();
    expect(snap.screen).toBe("map");
    expect(snap.combat).toBeNull();
  });

  it("HexEntered по WS обновляет проекцию", async () => {
    await store.init();
    api.views.set(WORLD_ID, makeView({ playerPosition: { q: 1, r: 0 } }));
    await store.dispatchServerEvent({
      type: "HexEntered",
      worldId: WORLD_ID,
      playerId: "00000000-0000-0000-0000-000000000000",
      q: 1,
      r: 0,
      occurredAt: new Date().toISOString(),
    });
    expect(store.getSnapshot().view?.playerPosition).toEqual({ q: 1, r: 0 });
  });
});

describe("combatFx: эффекты боя для анимаций (GH #1)", () => {
  let api: FakeApi;
  let store: GameStore;

  beforeEach(() => {
    fakeStorage();
    api = new FakeApi();
    api.views.set(WORLD_ID, makeView());
    store = createGameStore({ api });
  });

  it("CombatActionResolved с effects заполняет combatFx, CombatStarted сбрасывает", async () => {
    await store.init();
    api.combatView = makeCombat();
    await store.dispatchServerEvent({
      type: "CombatStarted",
      combatId: COMBAT_ID,
      worldId: WORLD_ID,
      playerId: "00000000-0000-0000-0000-000000000000",
      state: "actor_turn",
      round: 1,
      actors: [],
      occurredAt: new Date().toISOString(),
    });
    expect(store.getSnapshot().combatFx).toBeNull();

    await store.dispatchServerEvent({
      type: "CombatActionResolved",
      combatId: COMBAT_ID,
      state: "actor_turn",
      actorId: "player",
      log: ["Бой начался", "удар"],
      effects: [
        { kind: "damage", sourceId: "player", targetId: "enemy-1", amount: 7, killed: false },
        { kind: "damage", sourceId: "enemy-1", targetId: "player", amount: 3, killed: false },
      ],
      occurredAt: new Date().toISOString(),
    });
    const fx = store.getSnapshot().combatFx;
    expect(fx).not.toBeNull();
    expect(fx!.combatId).toBe(COMBAT_ID);
    // Ключ анимации — длина лога из события.
    expect(fx!.logLength).toBe(2);
    expect(fx!.effects).toHaveLength(2);
  });

  it("событие без effects очищает combatFx (нет зависших твинов)", async () => {
    await store.init();
    api.combatView = makeCombat();
    await store.dispatchServerEvent({
      type: "CombatStarted",
      combatId: COMBAT_ID,
      worldId: WORLD_ID,
      playerId: "00000000-0000-0000-0000-000000000000",
      state: "actor_turn",
      round: 1,
      actors: [],
      occurredAt: new Date().toISOString(),
    });
    await store.dispatchServerEvent({
      type: "CombatActionResolved",
      combatId: COMBAT_ID,
      state: "actor_turn",
      actorId: "player",
      log: ["удар"],
      effects: [
        { kind: "damage", sourceId: "player", targetId: "enemy-1", amount: 7, killed: false },
      ],
      occurredAt: new Date().toISOString(),
    });
    expect(store.getSnapshot().combatFx).not.toBeNull();
    await store.dispatchServerEvent({
      type: "CombatActionResolved",
      combatId: COMBAT_ID,
      state: "victory",
      actorId: "player",
      log: ["удар", "победа"],
      rewards: { gold: 10, experience: 9 },
      occurredAt: new Date().toISOString(),
    });
    expect(store.getSnapshot().combatFx).toBeNull();
    expect(store.getSnapshot().lastCombatRewards).toEqual({ gold: 10, experience: 9 });
  });

  it("issue #7: без токена init показывает экран входа", async () => {
    localStorage.removeItem("hexrealms.token");
    const fresh = createGameStore({ api });
    await fresh.init();
    expect(fresh.getSnapshot().screen).toBe("auth");
    expect(fresh.getSnapshot().status).toBe("ready");
    expect(api.created).toHaveLength(0);
  });

  it("issue #7: login сохраняет токен и открывает меню", async () => {
    localStorage.removeItem("hexrealms.token");
    await store.login("boss@hexrealms.local", "пароль");
    expect(api.loggedIn).toEqual([{ email: "boss@hexrealms.local", password: "пароль" }]);
    expect(localStorage.getItem("hexrealms.token")).toBe("token-boss@hexrealms.local");
    expect(store.getSnapshot().screen).toBe("menu");
  });

  it("issue #7: register сохраняет токен и открывает меню", async () => {
    localStorage.removeItem("hexrealms.token");
    await store.register("new@hexrealms.local", "пароль");
    expect(api.registered).toHaveLength(1);
    expect(localStorage.getItem("hexrealms.token")).toBe("token-new@hexrealms.local");
    expect(store.getSnapshot().screen).toBe("menu");
  });

  it("issue #19: register с именем шлёт его серверу и кладёт в стор", async () => {
    await store.register("named@hexrealms.local", "пароль", "Алёша");
    expect(api.registered.at(-1)).toMatchObject({ name: "Алёша" });
    expect(store.getSnapshot().playerName).toBe("Алёша");
    expect(localStorage.getItem("hexrealms.playerName")).toBe("Алёша");
  });

  it("issue #7: selectMode('single') открывает список миров", async () => {
    await store.init();
    store.showMenu();
    store.selectMode("single");
    await new Promise((r) => setTimeout(r, 0));
    expect(store.getSnapshot().screen).toBe("worlds");
    expect(store.getSnapshot().worlds).toEqual([]);
  });

  it("issue #12: selectMode('campaign') создаёт мир кампании и открывает карту", async () => {
    await store.init();
    store.showMenu();
    store.selectMode("campaign");
    await new Promise((r) => setTimeout(r, 0));
    const create = api.commands.find((c) => c.type === "CreateWorld");
    expect(create?.type === "CreateWorld" && create.campaign).toBe(true);
    expect(store.getSnapshot().screen).toBe("map");
    expect(store.getSnapshot().worldId).toBe(WORLD_ID);
  });

  it("issue #12: кампания резюмит существующий мир вместо создания нового", async () => {
    api.worldList = [
      { worldId: WORLD_ID, ownerId: "p-1", seed: "s", size: "small", campaign: true },
    ];
    await store.init();
    store.showMenu();
    store.selectMode("campaign");
    await new Promise((r) => setTimeout(r, 0));
    expect(api.commands.filter((c) => c.type === "CreateWorld")).toHaveLength(0);
    expect(store.getSnapshot().screen).toBe("map");
  });

  it("issue #8: selectMode('network') открывает экран арены", async () => {
    await store.init();
    store.showMenu();
    store.selectMode("network");
    expect(store.getSnapshot().screen).toBe("arena");
  });

  it("issue #7: selectWorld сохраняет мир и подключает игру", async () => {
    api.worldList = [{ worldId: WORLD_ID, ownerId: "p-1", seed: "s", size: "small" }];
    await store.selectWorld(WORLD_ID);
    expect(store.getSnapshot().screen).toBe("map");
    expect(store.getSnapshot().worldId).toBe(WORLD_ID);
    expect(localStorage.getItem("hexrealms.worldId")).toBe(WORLD_ID);
  });

  it("issue #7: logout сбрасывает токен и возвращает на экран входа", async () => {
    await store.init();
    store.logout();
    expect(store.getSnapshot().screen).toBe("auth");
    expect(localStorage.getItem("hexrealms.token")).toBeNull();
    expect(localStorage.getItem("hexrealms.worldId")).toBeNull();
  });
});

describe("PvP-арена (issue #8)", () => {
  let api: FakeApi;
  let store: GameStore;

  beforeEach(() => {
    fakeStorage();
    api = new FakeApi();
    store = createGameStore({ api });
  });

  const arenaEvent = (queued: boolean, opponentName: string | null): DomainEvent => ({
    type: "ArenaMatched",
    worldId: WORLD_ID,
    playerId: "00000000-0000-0000-0000-000000000000",
    queued,
    opponentName,
    occurredAt: new Date().toISOString(),
  });

  it("ArenaMatched queued → статус очереди; пара → соперник; без пары → idle", async () => {
    await store.dispatchServerEvent(arenaEvent(true, null));
    expect(store.getSnapshot().arena).toEqual({ status: "queued", opponent: null });
    await store.dispatchServerEvent(arenaEvent(false, "Соперник 2 ур."));
    expect(store.getSnapshot().arena).toEqual({ status: "matched", opponent: "Соперник 2 ур." });
    await store.dispatchServerEvent(arenaEvent(false, null));
    expect(store.getSnapshot().arena).toEqual({ status: "idle", opponent: null });
  });

  it("CombatStarted PvP открывает бой (youActorId из проекции)", async () => {
    await store.init();
    api.combatView = makeCombat({ pvp: true, youActorId: "player" });
    await store.dispatchServerEvent({
      type: "CombatStarted",
      combatId: COMBAT_ID,
      worldId: WORLD_ID,
      playerId: "00000000-0000-0000-0000-000000000000",
      state: "actor_turn",
      round: 1,
      actors: [],
      occurredAt: new Date().toISOString(),
    });
    expect(store.getSnapshot().screen).toBe("battle");
    expect(store.getSnapshot().combat?.pvp).toBe(true);
  });

  it("joinArena без мира создаёт мир автоматически и шлёт JoinArena", async () => {
    await store.joinArena(false);
    expect(api.created).toHaveLength(1);
    const join = api.commands.find((c) => c.type === "JoinArena");
    expect(join).toBeDefined();
    expect(store.getSnapshot().screen).toBe("arena");
  });

  it("joinArena с ботом шлёт allowBot; leaveArena — LeaveArena и сброс статуса", async () => {
    await store.init();
    await store.joinArena(true);
    const join = api.commands.find((c) => c.type === "JoinArena");
    expect(join && join.type === "JoinArena" && join.allowBot).toBe(true);
    await store.leaveArena();
    expect(api.commands.some((c) => c.type === "LeaveArena")).toBe(true);
    expect(store.getSnapshot().arena.status).toBe("idle");
  });

  it("closeCombat после PvP сбрасывает арену и возвращает на карту", async () => {
    await store.init();
    api.combatView = makeCombat({ pvp: true, youActorId: "player", state: "victory" });
    await store.dispatchServerEvent({
      type: "CombatStarted",
      combatId: COMBAT_ID,
      worldId: WORLD_ID,
      playerId: "00000000-0000-0000-0000-000000000000",
      state: "victory",
      round: 3,
      actors: [],
      occurredAt: new Date().toISOString(),
    });
    store.closeCombat();
    const s = store.getSnapshot();
    expect(s.screen).toBe("map");
    expect(s.combat).toBeNull();
    expect(s.arena).toEqual({ status: "idle", opponent: null });
  });
});
