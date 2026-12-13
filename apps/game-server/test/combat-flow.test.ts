/**
 * Интеграционные тесты issues 14–16:
 * 14 — события разрешаются по контексту (стоя на гексе, kind-специфично);
 * 15 — данжи: экземпляр с порталом возврата, вид проецирует карту данжа;
 * 16 — PvE-бой: CombatStarted, CombatActionResolved, награды за победу.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import {
  findPath,
  generateWorld,
  hexKey,
  neighborsOf,
  type AxialCoord,
  type WorldEventKind,
  type WorldMap,
} from "@hexrealms/game-domain";
import {
  CombatViewSchema,
  type CombatActionResolvedEvent,
  type CombatStartedEvent,
  type DungeonEnteredEvent,
  type WorldView,
} from "@hexrealms/game-contracts";
import { createGameServer } from "../src/main.js";
import { CommandHandler } from "../src/commands.js";
import { MemoryPersistence } from "../src/persistence/index.js";
import { DUNGEON_RADIUS, WorldStore, memberOf } from "../src/store.js";

let server: ReturnType<typeof createGameServer>;
let base: string;

beforeAll(async () => {
  server = createGameServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  base = `http://localhost:${port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function post(command: unknown): Promise<Response> {
  return fetch(`${base}/v1/commands`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(command),
  });
}

async function getView(worldId: string): Promise<WorldView> {
  const res = await fetch(`${base}/v1/worlds/${worldId}/view`);
  expect(res.status).toBe(200);
  return (await res.json()) as WorldView;
}

/** Детерминированно подбирает сид, в котором есть событие нужного вида. */
function seedWithEvent(kind: WorldEventKind, prefix: string): { seed: string; map: WorldMap } {
  for (let i = 0; i < 50; i++) {
    const seed = `${prefix}-${i}`;
    const map = generateWorld(seed, { size: "small" });
    if (map.events.some((e) => e.kind === kind)) return { seed, map };
  }
  throw new Error(`не найден сид с событием kind=${kind}`);
}

/** Доводит игрока по шагам (каждый MoveTo — соседний проходимый гекс). */
async function walkTo(worldId: string, map: WorldMap, from: AxialCoord, target: AxialCoord): Promise<void> {
  // Нормализуем до {q, r}: findPath возвращает goal как есть (у узла события
  // есть лишние поля id/kind, которые strict-схема команды отклонит).
  const goal = { q: target.q, r: target.r };
  const path = findPath(from, goal, {
    isPassable: (h) => map.tiles[hexKey(h)]?.passable ?? false,
  });
  expect(path, "путь до цели должен существовать").not.toBeNull();
  for (const step of path!.slice(1)) {
    const res = await post({ type: "MoveTo", worldId, to: step });
    expect(res.status, `MoveTo ${JSON.stringify(step)}: ${await res.clone().text()}`).toBe(200);
  }
  const view = await getView(worldId);
  expect(view.playerPosition).toEqual(goal);
}

/**
 * Начинает бой через HTTP, в котором герой доживает до своего хода.
 * Бой сеется случайным UUID combatId, поэтому враги в свой первый ход
 * иногда убивают героя — тогда CombatStarted приходит терминальным
 * ('defeat'). Перебираем сиды, пока не найдём выживаемый бой.
 */
async function startSurvivableBattle(
  prefix: string,
): Promise<{ worldId: string; started: CombatStartedEvent }> {
  for (let i = 0; i < 50; i++) {
    const { seed, map } = seedWithEvent("battle", `${prefix}-${i}`);
    const createRes = await post({ type: "CreateWorld", seed, size: "small" });
    expect(createRes.status).toBe(200);
    const { events } = (await createRes.json()) as { events: { type: string; worldId: string }[] };
    const worldId = events.find((e) => e.type === "WorldCreated")!.worldId;
    const battle = map.events.find((e) => e.kind === "battle")!;

    await walkTo(worldId, map, map.spawn, battle);

    const resolveRes = await post({ type: "ResolveEvent", worldId, eventId: battle.id });
    expect(resolveRes.status).toBe(200);
    const started = ((await resolveRes.json()) as { events: CombatStartedEvent[] }).events.find(
      (e) => e.type === "CombatStarted",
    )!;
    if (started.state === "actor_turn") return { worldId, started };
  }
  throw new Error(`не найден бой, где герой переживает первый раунд (prefix=${prefix})`);
}

describe("issue 14: ResolveEvent по контексту", () => {
  it("ResolveEvent не на гексе события → 422 out_of_range", async () => {
    const store = new WorldStore();
    const state = await store.createWorld("p1", "ctx-range", "small");
    const handler = new CommandHandler(store);
    // События никогда не ставятся на гекс спавна (worldgen исключает spawn).
    const ev = state.map.events[0]!;
    const r = await handler.execute(
      { type: "ResolveEvent", worldId: state.worldId, eventId: ev.id },
      "p1",
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.rejection.code).toBe("out_of_range");
  });

  it("ResolveEvent kind=dungeon → отказ (вход только через EnterDungeon)", async () => {
    const store = new WorldStore();
    const state = await store.createWorld("p1", "ctx-dungeon", "small");
    const handler = new CommandHandler(store);
    const dungeon = state.map.events.find((e) => e.kind === "dungeon");
    expect(dungeon).toBeDefined();
    // Телепорт на вход (в тесте допустимо — движение покрыто отдельно).
    memberOf(state, "p1").position = { q: dungeon!.q, r: dungeon!.r };
    const r = await handler.execute(
      { type: "ResolveEvent", worldId: state.worldId, eventId: dungeon!.id },
      "p1",
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.rejection.code).toBe("invalid_state_transition");
  });
});

describe("issue 16: полный боевой цикл (победа)", () => {
  it("battle → CombatStarted → цикл атак → victory + награды + событие resolved", async () => {
    const store = new WorldStore();
    const state = await store.createWorld("hero", "battle-cycle", "small");
    const handler = new CommandHandler(store);
    const battle = state.map.events.find((e) => e.kind === "battle");
    expect(battle).toBeDefined();

    // Гарантированная победа: 101 уровень (мутируем состояние до старта боя).
    memberOf(state, "hero").experience = 10000;
    memberOf(state, "hero").position = { q: battle!.q, r: battle!.r };

    const goldBefore = memberOf(state, "hero").gold;
    const expBefore = memberOf(state, "hero").experience;

    const started = await handler.execute(
      { type: "ResolveEvent", worldId: state.worldId, eventId: battle!.id },
      "hero",
    );
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const cs = started.events.find((e) => e.type === "CombatStarted") as CombatStartedEvent;
    expect(cs).toBeDefined();
    // actors включает самого героя: игрок + 1–2 врага.
    expect(cs.actors.length).toBeGreaterThanOrEqual(2);
    expect(cs.actors.length).toBeLessThanOrEqual(3);
    expect(cs.actors.every((a) => a.hp > 0 && a.maxHp > 0)).toBe(true);
    expect(cs.actors.some((a) => a.side === "player")).toBe(true);
    expect(cs.actors.some((a) => a.side === "enemy")).toBe(true);

    // Бой несуществующий id → combat_not_found.
    const missing = await handler.execute(
      { type: "SubmitCombatAction", combatId: "00000000-0000-4000-8000-000000000000", action: { kind: "attack" } },
      "hero",
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.rejection.code).toBe("combat_not_found");

    // Цикл атак до терминальной фазы.
    let last: CombatActionResolvedEvent | undefined;
    for (let i = 0; i < 100; i++) {
      const r = await handler.execute(
        { type: "SubmitCombatAction", combatId: cs.combatId, action: { kind: "attack" } },
        "hero",
      );
      expect(r.ok).toBe(true);
      if (!r.ok) break;
      last = r.events.find((e) => e.type === "CombatActionResolved") as CombatActionResolvedEvent;
      if (last.state === "victory" || last.state === "defeat" || last.state === "retreat") break;
    }
    expect(last).toBeDefined();
    expect(last!.state).toBe("victory");
    expect(last!.rewards).toBeDefined();
    // Награды начислены в состояние мира.
    expect(memberOf(state, "hero").gold).toBe(goldBefore + last!.rewards!.gold);
    expect(memberOf(state, "hero").experience).toBe(expBefore + last!.rewards!.experience);
    // Событие боя разрешено.
    expect(state.pendingEvents.has(battle!.id)).toBe(false);
    expect(state.resolvedEvents.has(battle!.id)).toBe(true);
  });
});

describe("issue 23: респаун на спавне после поражения", () => {
  it("defeat → позиция героя = спавн мира; состояние переживает рестарт", async () => {
    const persistence = new MemoryPersistence();
    const store = new WorldStore(persistence);
    const handler = new CommandHandler(store);
    const state = await store.createWorld("hero", "respawn-defeat", "small");
    const battle = state.map.events.find((e) => e.kind === "battle")!;
    memberOf(state, "hero").position = { q: battle.q, r: battle.r };

    const started = await handler.execute(
      { type: "ResolveEvent", worldId: state.worldId, eventId: battle.id },
      "hero",
    );
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const cs = started.events.find((e) => e.type === "CombatStarted") as CombatStartedEvent;

    // Детерминированное поражение: у героя 1 HP, у врагов — запас прочности.
    const entry = (await store.getCombat(cs.combatId))!;
    const player = entry.combat.actors.find((a) => a.id === "player")!;
    player.hp = 1;
    for (const a of entry.combat.actors) {
      if (a.side === "enemy") a.hp = a.maxHp = 1000;
    }
    await store.saveCombatEntry(entry);

    let last: CombatActionResolvedEvent | undefined;
    for (let i = 0; i < 100; i++) {
      const r = await handler.execute(
        { type: "SubmitCombatAction", combatId: cs.combatId, action: { kind: "attack" } },
        "hero",
      );
      expect(r.ok).toBe(true);
      if (!r.ok) break;
      last = r.events.find((e) => e.type === "CombatActionResolved") as CombatActionResolvedEvent;
      if (last.state === "victory" || last.state === "defeat" || last.state === "retreat") break;
    }
    expect(last).toBeDefined();
    expect(last!.state).toBe("defeat");
    expect(memberOf(state, "hero").position).toEqual(state.map.spawn);

    // Респаун персистентен: новый стор над той же персистентностью.
    const store2 = new WorldStore(persistence);
    const restored = (await store2.get(state.worldId))!;
    expect(memberOf(restored, "hero").position).toEqual(restored.map.spawn);
  });

  it("defeat в данже → playerPosition забега = спавн карты данжа", async () => {
    // Карта данжа сеется от случайного runId — ищем забег с боевым событием.
    for (let attempt = 0; attempt < 10; attempt++) {
      const store = new WorldStore();
      const handler = new CommandHandler(store);
      const state = await store.createWorld("hero", `respawn-dungeon-${attempt}`, "small");
      const dungeon = state.map.events.find((e) => e.kind === "dungeon");
      if (!dungeon) continue;
      memberOf(state, "hero").position = { q: dungeon.q, r: dungeon.r };

      const entered = await handler.execute(
        { type: "EnterDungeon", worldId: state.worldId, eventId: dungeon.id },
        "hero",
      );
      expect(entered.ok).toBe(true);
      if (!entered.ok) return;
      const battle = state.dungeonRun?.map.events.find((e) => e.kind === "battle");
      if (!battle) continue; // этот забег без мобов — следующий
      // Догоняем моба (в данже события сами не стартуют — игрок наступает).
      state.dungeonRun!.playerPosition = { q: battle.q, r: battle.r };

      const started = await handler.execute(
        { type: "ResolveEvent", worldId: state.worldId, eventId: battle.id },
        "hero",
      );
      expect(started.ok).toBe(true);
      if (!started.ok) return;
      const cs = started.events.find((e) => e.type === "CombatStarted") as CombatStartedEvent;

      const entry = (await store.getCombat(cs.combatId))!;
      entry.combat.actors.find((a) => a.id === "player")!.hp = 1;
      for (const a of entry.combat.actors) {
        if (a.side === "enemy") a.hp = a.maxHp = 1000;
      }
      await store.saveCombatEntry(entry);

      let last: CombatActionResolvedEvent | undefined;
      for (let i = 0; i < 100; i++) {
        const r = await handler.execute(
          { type: "SubmitCombatAction", combatId: cs.combatId, action: { kind: "attack" } },
          "hero",
        );
        expect(r.ok).toBe(true);
        if (!r.ok) break;
        last = r.events.find((e) => e.type === "CombatActionResolved") as CombatActionResolvedEvent;
        if (last.state === "victory" || last.state === "defeat" || last.state === "retreat") break;
      }
      expect(last).toBeDefined();
      expect(last!.state).toBe("defeat");
      // Позиция в данже общая (playerPosition), а не персональная: раньше герой
      // «застревал» на гексе гибели.
      expect(state.dungeonRun!.playerPosition).toEqual(state.dungeonRun!.map.spawn);
      // В мире позиция — у входа в данж (не тронута респауном).
      expect(memberOf(state, "hero").position).toEqual({ q: dungeon.q, r: dungeon.r });
      return;
    }
    throw new Error("не найден забег данжа с боевым событием за 10 попыток");
  });

  it("defeat в мире → штраф −10% золота и опыта (issue #24)", async () => {
    const store = new WorldStore();
    const handler = new CommandHandler(store);
    const state = await store.createWorld("hero", "penalty-defeat", "small");
    const battle = state.map.events.find((e) => e.kind === "battle")!;
    memberOf(state, "hero").position = { q: battle.q, r: battle.r };
    memberOf(state, "hero").gold = 123;
    memberOf(state, "hero").experience = 250;

    const started = await handler.execute(
      { type: "ResolveEvent", worldId: state.worldId, eventId: battle.id },
      "hero",
    );
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const cs = started.events.find((e) => e.type === "CombatStarted") as CombatStartedEvent;

    const entry = (await store.getCombat(cs.combatId))!;
    entry.combat.actors.find((a) => a.id === "player")!.hp = 1;
    for (const a of entry.combat.actors) {
      if (a.side === "enemy") a.hp = a.maxHp = 1000;
    }
    await store.saveCombatEntry(entry);

    let last: CombatActionResolvedEvent | undefined;
    for (let i = 0; i < 100; i++) {
      const r = await handler.execute(
        { type: "SubmitCombatAction", combatId: cs.combatId, action: { kind: "attack" } },
        "hero",
      );
      expect(r.ok).toBe(true);
      if (!r.ok) break;
      last = r.events.find((e) => e.type === "CombatActionResolved") as CombatActionResolvedEvent;
      if (last.state === "victory" || last.state === "defeat" || last.state === "retreat") break;
    }
    expect(last).toBeDefined();
    expect(last!.state).toBe("defeat");
    // −10% с округлением вниз: 123 → 12 золота, 250 → 25 опыта.
    expect(last!.deathPenalty).toEqual({ gold: 12, experience: 25 });
    expect(memberOf(state, "hero").gold).toBe(111);
    expect(memberOf(state, "hero").experience).toBe(225);
    // Позиция — респаун на спавне.
    expect(memberOf(state, "hero").position).toEqual(state.map.spawn);
  });

  it("победа не трогает позицию (остаёмся на гексе боя)", async () => {
    const store = new WorldStore();
    const handler = new CommandHandler(store);
    // Не каждый сид малой карты содержит бой — берём гарантированный.
    const { seed } = seedWithEvent("battle", "respawn-win");
    const state = await store.createWorld("hero", seed, "small");
    const battle = state.map.events.find((e) => e.kind === "battle")!;
    memberOf(state, "hero").experience = 10000; // гарантированная победа
    memberOf(state, "hero").position = { q: battle.q, r: battle.r };

    const started = await handler.execute(
      { type: "ResolveEvent", worldId: state.worldId, eventId: battle.id },
      "hero",
    );
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const cs = started.events.find((e) => e.type === "CombatStarted") as CombatStartedEvent;
    for (let i = 0; i < 100; i++) {
      const r = await handler.execute(
        { type: "SubmitCombatAction", combatId: cs.combatId, action: { kind: "attack" } },
        "hero",
      );
      expect(r.ok).toBe(true);
      if (!r.ok) break;
      const last = r.events.find((e) => e.type === "CombatActionResolved") as CombatActionResolvedEvent;
      if (last.state === "victory" || last.state === "defeat" || last.state === "retreat") {
        expect(last.state).toBe("victory");
        break;
      }
    }
    expect(memberOf(state, "hero").position).toEqual({ q: battle.q, r: battle.r });
  });
});

describe("issues 15–16 через HTTP: данж и бой", () => {
  it("данж: вход → вид карты данжа → ход → портал только со spawn → выход", async () => {
    const { seed, map } = seedWithEvent("dungeon", "http-dungeon");
    const createRes = await post({ type: "CreateWorld", seed, size: "small" });
    expect(createRes.status).toBe(200);
    const { events } = (await createRes.json()) as { events: { type: string; worldId: string }[] };
    const worldId = events.find((e) => e.type === "WorldCreated")!.worldId;
    const dungeon = map.events.find((e) => e.kind === "dungeon")!;

    await walkTo(worldId, map, map.spawn, dungeon);

    // ResolveEvent на входе в данж отказывает (issue 14).
    const wrong = await post({ type: "ResolveEvent", worldId, eventId: dungeon.id });
    expect(wrong.status).toBe(422);
    expect(((await wrong.json()) as { code: string }).code).toBe("invalid_state_transition");

    // Вход.
    const enterRes = await post({ type: "EnterDungeon", worldId, eventId: dungeon.id });
    expect(enterRes.status).toBe(200);
    const entered = ((await enterRes.json()) as { events: DungeonEnteredEvent[] }).events.find(
      (e) => e.type === "DungeonEntered",
    )!;
    expect(entered.dungeonRunId).toBeDefined();

    // Вид — карта данжа: позиция = spawn данжа, мировые события скрыты.
    const dungeonMap = generateWorld(`dungeon:${worldId}:${dungeon.id}`, { radius: DUNGEON_RADIUS });
    const view = await getView(worldId);
    expect(view.playerPosition).toEqual(dungeonMap.spawn);
    // Проекция несёт runId данжа: клиент восстанавливает забег после reload.
    expect(view.dungeonRunId).toBe(entered.dungeonRunId);
    expect(view.hexes.length).toBeGreaterThan(0);
    expect(view.hexes.length).toBeLessThanOrEqual(3 * DUNGEON_RADIUS * (DUNGEON_RADIUS + 1) + 1);
    for (const h of view.hexes) {
      // Issue 6: события данжа (мобы/лут) теперь видны; мировые — по-прежнему нет.
      if (h.event) {
        expect(dungeonMap.events.some((e) => e.id === h.event!.id)).toBe(true);
      }
      expect(h.fog).not.toBe("unknown");
    }

    // Ход внутри данжа.
    const neighbor = neighborsOf(dungeonMap.spawn).find(
      (h) => dungeonMap.tiles[hexKey(h)]?.passable,
    )!;
    const moveRes = await post({ type: "MoveTo", worldId, to: neighbor });
    expect(moveRes.status).toBe(200);

    // Портал возврата не со spawn → 422 out_of_range.
    const earlyExit = await post({ type: "ExitDungeon", dungeonRunId: entered.dungeonRunId });
    expect(earlyExit.status).toBe(422);
    expect(((await earlyExit.json()) as { code: string }).code).toBe("out_of_range");

    // Возврат на spawn данжа и выход.
    await walkTo(worldId, dungeonMap, neighbor, dungeonMap.spawn);
    const exitRes = await post({ type: "ExitDungeon", dungeonRunId: entered.dungeonRunId });
    expect(exitRes.status).toBe(200);
    const exitEvents = ((await exitRes.json()) as { events: { type: string }[] }).events;
    expect(exitEvents.some((e) => e.type === "DungeonExited")).toBe(true);

    // Снова мировая карта: позиция — вход в данж, данжа нет.
    const worldView = await getView(worldId);
    expect(worldView.playerPosition).toEqual({ q: dungeon.q, r: dungeon.r });
    expect(worldView.dungeonRunId).toBeNull();
  });

  it("бой через HTTP: CombatStarted → вид боя → ход → CombatActionResolved", async () => {
    const { worldId, started } = await startSurvivableBattle("http-battle");
    expect(started.combatId).toBeDefined();
    expect(started.worldId).toBe(worldId);
    expect(started.state).toBe("actor_turn");
    // actors включает героя: игрок + 1–2 врага.
    expect(started.actors.length).toBeGreaterThanOrEqual(2);
    expect(started.actors.length).toBeLessThanOrEqual(3);

    // Вид боя валиден по контракту.
    const combatRes = await fetch(`${base}/v1/combats/${started.combatId}`);
    expect(combatRes.status).toBe(200);
    const combatView = CombatViewSchema.parse(await combatRes.json());
    expect(combatView.combatId).toBe(started.combatId);
    expect(combatView.worldId).toBe(worldId);
    expect(combatView.actors.length).toBe(started.actors.length);
    expect(combatView.log.length).toBeGreaterThan(0);
    if (combatView.state === "actor_turn") {
      expect(combatView.currentActorId).not.toBeNull();
    }

    // Чужой/несуществующий бой → 404 combat_not_found.
    const notFound = await fetch(`${base}/v1/combats/00000000-0000-4000-8000-000000000000`);
    expect(notFound.status).toBe(404);
    expect(((await notFound.json()) as { code: string }).code).toBe("combat_not_found");

    // Один ход атакой: событие CombatActionResolved с логом.
    const actRes = await post({
      type: "SubmitCombatAction",
      combatId: started.combatId,
      action: { kind: "attack" },
    });
    expect(actRes.status).toBe(200);
    const acted = ((await actRes.json()) as { events: CombatActionResolvedEvent[] }).events.find(
      (e) => e.type === "CombatActionResolved",
    )!;
    expect(acted.combatId).toBe(started.combatId);
    expect(acted.log.length).toBeGreaterThan(0);
  });

  it("issue 19: умение power_strike в проекции, перезарядка после применения", async () => {
    const { seed, map } = seedWithEvent("battle", "ability");
    const createRes = await post({ type: "CreateWorld", seed, size: "small" });
    expect(createRes.status).toBe(200);
    const { events } = (await createRes.json()) as { events: { type: string; worldId: string }[] };
    const worldId = events.find((e) => e.type === "WorldCreated")!.worldId;
    const battle = map.events.find((e) => e.kind === "battle")!;

    await walkTo(worldId, map, map.spawn, battle);

    const resolveRes = await post({ type: "ResolveEvent", worldId, eventId: battle.id });
    expect(resolveRes.status).toBe(200);
    const started = ((await resolveRes.json()) as { events: CombatStartedEvent[] }).events.find(
      (e) => e.type === "CombatStarted",
    )!;
    const hero = started.actors.find((a) => a.side === "player")!;
    // Герой стартует с доступным Мощным ударом; у врагов умений нет.
    expect(hero.abilities).toEqual([
      { abilityId: "power_strike", name: "Мощный удар", cooldownRounds: 3, remainingRounds: 0 },
    ]);
    expect(started.actors.filter((a) => a.side === "enemy").every((a) => a.abilities.length === 0)).toBe(true);

    // Неизвестное умение — отдельный код отказа (до того, как бой мог закончиться).
    const unknownRes = await post({
      type: "SubmitCombatAction",
      combatId: started.combatId,
      action: { kind: "ability", abilityId: "no_such_ability" },
    });
    expect(unknownRes.status).toBe(422);
    expect(((await unknownRes.json()) as { code: string }).code).toBe("unknown_ability");

    // Применение умения — успех.
    const abilityRes = await post({
      type: "SubmitCombatAction",
      combatId: started.combatId,
      action: { kind: "ability", abilityId: "power_strike" },
    });
    expect(abilityRes.status).toBe(200);

    // В проекции перезарядка > 0; повторное применение во время незавершённого
    // боя отклоняется 422 (сам отказ перезарядки — юнит-тестом домена).
    const combatRes = await fetch(`${base}/v1/combats/${started.combatId}`);
    const view = CombatViewSchema.parse(await combatRes.json());
    const heroView = view.actors.find((a) => a.side === "player")!;
    const strike = heroView.abilities.find((a) => a.abilityId === "power_strike")!;
    expect(strike.remainingRounds).toBeGreaterThan(0);

    const againRes = await post({
      type: "SubmitCombatAction",
      combatId: started.combatId,
      action: { kind: "ability", abilityId: "power_strike" },
    });
    if (view.state === "actor_turn") {
      expect(againRes.status).toBe(422);
      expect(((await againRes.json()) as { code: string }).code).toBe("invalid_state_transition");
    } else {
      // Бой завершился одним ударом: сервер возвращает терминальное событие
      // (200) — отказ по перезарядке на этом мире недостижим.
      expect(againRes.status).toBe(200);
    }
  });
});
