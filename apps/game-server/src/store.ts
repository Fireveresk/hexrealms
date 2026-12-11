/**
 * Хранилище миров (issues 11–13): кэш живых состояний поверх слоя
 * персистентности. Журнал событий + снапшоты; карта регенерируется из seed.
 * - createWorld(playerId, …) — мир принадлежит игроку (issue 10).
 * - Ленивое восстановление: первое обращение к миру подгружает снапшот
 *   и доматывает события журнала (критерий MVP «resume»).
 */
import { randomUUID } from "node:crypto";
import {
  WORLD_GEN_VERSION,
  generateWorld,
  hexKey,
  hexesWithin,
  type WorldMap,
} from "@hexrealms/game-domain";
import type {
  DomainEvent,
  WorldEventKind,
  WorldSize,
  WorldView,
} from "@hexrealms/game-contracts";
import type { EquipSlot } from "@hexrealms/game-domain";
import { EMPTY_EQUIPMENT, ITEMS, type EquipmentState } from "@hexrealms/game-domain";
import { MemoryPersistence, type Persistence, type WorldSnapshot } from "./persistence/index.js";
import type { CombatSnapshot } from "./persistence/types.js";

/** Радиус обзора: гексы вокруг игрока со статусом visible. */
export const VISIBLE_RADIUS = 2;

/** Радиус карты экземпляра данжа. */
export const DUNGEON_RADIUS = 6;

/** Экземпляр данжа (issue 15): отдельная карта, привязанная к событию мира. */
export interface DungeonRunState {
  runId: string;
  eventId: string;
  seed: string;
  map: WorldMap;
  playerPosition: { q: number; r: number };
  explored: Set<string>;
  /** Разрешённые события данжа (issue 6). */
  resolvedEvents: Set<string>;
  /** Текущие позиции мобов: eventId → позиция (патрули двигаются). */
  mobPositions: Map<string, { q: number; r: number }>;
}

/** Активный бой (issue 16): состояние персистится (хвост in-memory → PG). */
export type CombatEntry = CombatSnapshot;

export interface WorldState {
  worldId: string;
  /** Владелец мира (создатель); только он приглашает в отряд. */
  playerId: string;
  /** Участники отряда (issue 24); playerId — первый. */
  memberIds: string[];
  seed: string;
  size: WorldSize;
  map: WorldMap;
  playerPosition: { q: number; r: number };
  pendingEvents: Map<string, WorldEventKind>;
  resolvedEvents: Set<string>;
  explored: Set<string>;
  dungeonRun: DungeonRunState | null;
  gold: number;
  experience: number;
  /** Герой (issue 4): выбранные усиления + флаг ожидающего выбора. */
  hero: { perks: string[]; pendingPerkChoice: boolean };
  /** Инвентарь (issue 5): предметы (id из библиотеки домена) и экипировка. */
  inventory: {
    items: string[];
    equipment: EquipmentState;
  };
  /** Аренный мир (issue #8): служебный, скрыт из «моих миров». */
  arena?: boolean;
}

export type Listener = (event: DomainEvent) => void;

interface Subscription {
  worldId: string | null; // null = все миры (совместимость со спайком)
  fn: Listener;
}

export class WorldStore {
  private states = new Map<string, WorldState>();
  private logs = new Map<string, DomainEvent[]>();
  private subscriptions: Subscription[] = [];

  constructor(private persistence: Persistence = new MemoryPersistence()) {}

  /** Подписка на события мира (или всех миров при worldId = null). */
  subscribe(worldId: string | null, listener: Listener): () => void {
    const sub: Subscription = { worldId, fn: listener };
    this.subscriptions.push(sub);
    return () => {
      this.subscriptions = this.subscriptions.filter((s) => s !== sub);
    };
  }

  private async emit(worldId: string, event: DomainEvent): Promise<void> {
    const log = this.logs.get(worldId)!;
    log.push(event);
    await this.persistence.appendEvents(worldId, [
      { seq: log.length - 1, event },
    ]);
    for (const s of this.subscriptions) {
      if (s.worldId === null || s.worldId === worldId) s.fn(event);
    }
  }

  /** Публикация события в ленту мира извне обработчика команд (issue #8:
   *  PvP-события рассылаются в домашние миры обоих участников арены). */
  async publish(worldId: string, event: DomainEvent): Promise<void> {
    await this.emit(worldId, event);
  }

  /** Основной (самый прокачанный) мир игрока — герой и лента для арены (issue #8). */
  async playerWorld(playerId: string): Promise<WorldState | undefined> {
    const snaps = await this.persistence.listSnapshotsByMember(playerId);
    let best: { experience: number; worldId: string } | undefined;
    for (const snap of snaps) {
      // Аренные миры (issue #8) — служебные: домашним не считаются.
      if (snap.arena === true) continue;
      if (!best || snap.experience > best.experience) {
        best = { experience: snap.experience, worldId: snap.worldId };
      }
    }
    if (!best) return undefined;
    return this.get(best.worldId);
  }

  /** Живой мир из кэша или восстановленный из персистентности. */
  async get(worldId: string): Promise<WorldState | undefined> {
    const cached = this.states.get(worldId);
    if (cached) return cached;
    return this.restore(worldId);
  }

  private async restore(worldId: string): Promise<WorldState | undefined> {
    const snap = await this.persistence.getSnapshot(worldId);
    if (!snap) return undefined;
    const log = await this.persistence.getEventLog(worldId);
    const map = generateWorld(snap.seed, { size: snap.size });
    const state: WorldState = {
      worldId: snap.worldId,
      playerId: snap.playerId,
      memberIds: snap.memberIds.length > 0 ? [...snap.memberIds] : [snap.playerId],
      seed: snap.seed,
      size: snap.size,
      map,
      playerPosition: snap.playerPosition,
      pendingEvents: new Map(
        map.events
          .filter((e) => !snap.resolvedEvents.includes(e.id))
          .map((e) => [e.id, e.kind]),
      ),
      resolvedEvents: new Set(snap.resolvedEvents),
      explored: new Set(snap.explored),
      arena: snap.arena === true,
      dungeonRun: (() => {
        const run = snap.dungeonRun;
        if (!run) return null;
        const map = generateWorld(run.seed, { radius: DUNGEON_RADIUS });
        // Позиции мобов из снапшота перекрывают стартовые из генерации.
        const mobPositions = new Map(Object.entries(run.mobPositions ?? {}));
        for (const event of map.events) {
          const pos = mobPositions.get(event.id);
          if (pos && event.kind === "battle") {
            event.q = pos.q;
            event.r = pos.r;
          }
        }
        return {
          runId: run.runId,
          eventId: run.eventId,
          seed: run.seed,
          map,
          playerPosition: run.playerPosition,
          explored: new Set(run.explored),
          resolvedEvents: new Set(run.resolvedEvents ?? []),
          mobPositions,
        };
      })(),
      gold: snap.gold,
      experience: snap.experience,
      hero: snap.hero
        ? { perks: [...snap.hero.perks], pendingPerkChoice: snap.hero.pendingPerkChoice }
        : { perks: [], pendingPerkChoice: false },
      inventory: snap.inventory
        ? {
            items: [...snap.inventory.items],
            // Старые снапшоты (три слота) — недостающие слоты null.
            equipment: { ...EMPTY_EQUIPMENT, ...snap.inventory.equipment },
          }
        : { items: [], equipment: { ...EMPTY_EQUIPMENT } },
    };
    // Доматываем события, произошедшие после снапшота.
    for (const event of log.slice(snap.eventCount)) {
      applyEvent(state, event);
    }
    this.logs.set(worldId, [...log]);
    this.states.set(worldId, state);
    return state;
  }

  async createWorld(
    playerId: string,
    seed: string,
    size: WorldSize,
  ): Promise<WorldState> {
    const worldId = randomUUID();
    const map = generateWorld(seed, { size });
    const state: WorldState = {
      worldId,
      playerId,
      memberIds: [playerId],
      seed,
      size,
      map,
      playerPosition: map.spawn,
      pendingEvents: new Map(map.events.map((e) => [e.id, e.kind])),
      resolvedEvents: new Set(),
      explored: new Set(),
      dungeonRun: null,
      gold: 0,
      experience: 0,
      hero: { perks: [], pendingPerkChoice: false },
      inventory: { items: [], equipment: { ...EMPTY_EQUIPMENT } },
    };
    this.logs.set(worldId, []);
    this.states.set(worldId, state);
    this.exploreAround(map, map.spawn, state.explored);
    await this.emit(worldId, {
      type: "WorldCreated",
      worldId,
      playerId,
      seed,
      size,
      worldGenVersion: WORLD_GEN_VERSION,
      occurredAt: new Date().toISOString(),
    });
    await this.saveSnapshot(state);
    return state;
  }

  /** Отметить обзор вокруг позиции; гексы за краем карты пропускаем. */
  private exploreAround(
    map: WorldMap,
    position: { q: number; r: number },
    explored: Set<string>,
  ): void {
    for (const h of hexesWithin(position, VISIBLE_RADIUS)) {
      if (map.tiles[hexKey(h)]) explored.add(hexKey(h));
    }
  }

  getEvents(worldId: string): readonly DomainEvent[] {
    return this.logs.get(worldId) ?? [];
  }

  findByDungeonRun(dungeonRunId: string): Promise<WorldState | undefined> {
    // Забеги данжей живут в кэше (короткие сессии); восстановленные миры
    // без активного забега не сканируем.
    for (const state of this.states.values()) {
      if (state.dungeonRun?.runId === dungeonRunId) {
        return Promise.resolve(state);
      }
    }
    return Promise.resolve(undefined);
  }

  // --- Бои (issue 16): кэш активных боёв поверх персистентности ---
  private combats = new Map<string, CombatEntry>();

  /** Создать бой: кэш + персистентность. */
  async createCombatEntry(entry: CombatEntry): Promise<void> {
    this.combats.set(entry.combatId, entry);
    await this.persistence.saveCombat(entry);
  }

  /** Изменение состояния боя (каждый ход): кэш + upsert в персистентность. */
  async saveCombatEntry(entry: CombatEntry): Promise<void> {
    this.combats.set(entry.combatId, entry);
    await this.persistence.saveCombat(entry);
  }

  /** Бой из кэша или лениво из персистентности (переживает рестарт сервера). */
  async getCombat(combatId: string): Promise<CombatEntry | undefined> {
    const cached = this.combats.get(combatId);
    if (cached) return cached;
    const snap = await this.persistence.getCombat(combatId);
    if (!snap) return undefined;
    this.combats.set(combatId, snap);
    return snap;
  }

  // --- Идемпотентность команд (issue 12): делегирование в персистентность ---
  getCommandResult(
    scopeKey: string,
    commandId: string,
  ): ReturnType<Persistence["getCommandResult"]> {
    return this.persistence.getCommandResult(scopeKey, commandId);
  }

  recordCommandResult(
    scopeKey: string,
    commandId: string,
    events: DomainEvent[],
  ): Promise<void> {
    return Promise.resolve(
      this.persistence.recordCommandResult(scopeKey, commandId, events),
    ).then(() => undefined);
  }

  private snapshotOf(state: WorldState): WorldSnapshot {
    return {
      worldId: state.worldId,
      playerId: state.playerId,
      seed: state.seed,
      size: state.size,
      playerPosition: state.playerPosition,
      explored: [...state.explored],
      resolvedEvents: [...state.resolvedEvents],
      dungeonRun: state.dungeonRun
        ? {
            runId: state.dungeonRun.runId,
            eventId: state.dungeonRun.eventId,
            seed: state.dungeonRun.seed,
            playerPosition: state.dungeonRun.playerPosition,
            explored: [...state.dungeonRun.explored],
            resolvedEvents: [...state.dungeonRun.resolvedEvents],
            mobPositions: Object.fromEntries(state.dungeonRun.mobPositions),
          }
        : null,
      gold: state.gold,
      experience: state.experience,
      memberIds: [...state.memberIds],
      ...(state.arena ? { arena: true } : {}),
      hero: { perks: [...state.hero.perks], pendingPerkChoice: state.hero.pendingPerkChoice },
      inventory: {
        items: [...state.inventory.items],
        equipment: { ...state.inventory.equipment },
      },
      eventCount: this.logs.get(state.worldId)?.length ?? 0,
    };
  }

  private async saveSnapshot(state: WorldState): Promise<void> {
    await this.persistence.saveSnapshot(this.snapshotOf(state));
  }

  /** Снапшот по запросу (например, после боевых наград без доменного события). */
  async persistSnapshot(state: WorldState): Promise<void> {
    await this.saveSnapshot(state);
  }

  /** Переместить игрока (валидация — в commands.ts). В данже — внутри данжа. */
  async movePlayer(state: WorldState, actorId: string, q: number, r: number): Promise<void> {
    if (state.dungeonRun) {
      state.dungeonRun.playerPosition = { q, r };
      this.exploreAround(
        state.dungeonRun.map,
        state.dungeonRun.playerPosition,
        state.dungeonRun.explored,
      );
    } else {
      state.playerPosition = { q, r };
      this.exploreAround(state.map, state.playerPosition, state.explored);
    }
    await this.emit(state.worldId, {
      type: "HexEntered",
      worldId: state.worldId,
      playerId: actorId,
      q,
      r,
      occurredAt: new Date().toISOString(),
    });
    await this.saveSnapshot(state);
  }

  async resolveEvent(state: WorldState, eventId: string): Promise<void> {
    const kind = state.pendingEvents.get(eventId)!;
    state.pendingEvents.delete(eventId);
    state.resolvedEvents.add(eventId);
    // Детерминированные награды: из id события.
    const h = hashString(eventId);
    const gold = 5 + (h % 20);
    const experience = 3 + (h % 12);
    state.gold += gold;
    state.experience += experience;
    await this.emit(state.worldId, {
      type: "EventResolved",
      worldId: state.worldId,
      playerId: state.playerId,
      eventId,
      outcome: {
        summary: `Событие "${kind}" разрешено`,
        rewards: { gold, experience },
      },
      occurredAt: new Date().toISOString(),
    });
    // Дроп предмета (issue 5): сокровища и сундуки дают экипировку.
    if (kind === "treasure" || kind === "chest") {
      const item = ITEMS[h % ITEMS.length]!;
      if (!state.inventory.items.includes(item.id)) {
        await this.grantItem(state, item.id);
      }
    }
    await this.saveSnapshot(state);
  }

  /** Добавить участника отряда (issue 24); эмитит PartyMemberAdded. */
  async addPartyMember(state: WorldState, memberId: string): Promise<void> {
    if (!state.memberIds.includes(memberId)) state.memberIds.push(memberId);
    await this.emit(state.worldId, {
      type: "PartyMemberAdded",
      worldId: state.worldId,
      playerId: state.playerId,
      memberId,
      occurredAt: new Date().toISOString(),
    });
    await this.saveSnapshot(state);
  }

  /** Выбрать усиление (issue 4); эмитит PerkChosen и сохраняет снапшот. */
  async choosePerk(state: WorldState, perkId: string): Promise<void> {
    if (!state.hero.perks.includes(perkId)) state.hero.perks.push(perkId);
    state.hero.pendingPerkChoice = false;
    await this.emit(state.worldId, {
      type: "PerkChosen",
      worldId: state.worldId,
      playerId: state.playerId,
      perkId,
      occurredAt: new Date().toISOString(),
    });
    await this.saveSnapshot(state);
  }

  /**
   * Разрешить событие данжа (issue 6): лут/сундук у ног в данже.
   * Награды выше мировых; treasure/chest дают предмет.
   */
  async resolveDungeonEvent(state: WorldState, eventId: string): Promise<void> {
    const run = state.dungeonRun!;
    const node = run.map.events.find((e) => e.id === eventId);
    if (!node || run.resolvedEvents.has(eventId)) {
      throw new Error(`событие данжа ${eventId} не найдено или разрешено`);
    }
    run.resolvedEvents.add(eventId);
    const h = hashString(`dungeon:${eventId}`);
    const gold = 10 + (h % 25);
    const experience = 6 + (h % 15);
    state.gold += gold;
    state.experience += experience;
    await this.emit(state.worldId, {
      type: "EventResolved",
      worldId: state.worldId,
      playerId: state.playerId,
      eventId,
      outcome: {
        summary: `Данж: событие "${node.kind}" разрешено`,
        rewards: { gold, experience },
      },
      occurredAt: new Date().toISOString(),
    });
    if (node.kind === "treasure" || node.kind === "chest") {
      const item = ITEMS[h % ITEMS.length]!;
      if (!state.inventory.items.includes(item.id)) {
        await this.grantItem(state, item.id);
      }
    }
    await this.saveSnapshot(state);
  }

  /** Переставить моба данжа (патруль, issue 6); снапшот — на вызывающей стороне. */
  moveDungeonMob(state: WorldState, eventId: string, to: { q: number; r: number }): void {
    const run = state.dungeonRun;
    if (!run) return;
    const node = run.map.events.find((e) => e.id === eventId);
    if (!node) return;
    node.q = to.q;
    node.r = to.r;
    run.mobPositions.set(eventId, { ...to });
  }

  /** Дать предмет (issue 5); эмитит ItemGained. */
  async grantItem(state: WorldState, itemId: string): Promise<void> {
    if (!state.inventory.items.includes(itemId)) state.inventory.items.push(itemId);
    await this.emit(state.worldId, {
      type: "ItemGained",
      worldId: state.worldId,
      playerId: state.playerId,
      itemId,
      occurredAt: new Date().toISOString(),
    });
    await this.saveSnapshot(state);
  }

  /** Экипировать предмет (issue 5); эмитит ItemEquipped. */
  async equipItem(state: WorldState, itemId: string, slot: EquipSlot): Promise<void> {
    state.inventory.equipment[slot] = itemId;
    await this.emit(state.worldId, {
      type: "ItemEquipped",
      worldId: state.worldId,
      playerId: state.playerId,
      itemId,
      slot,
      occurredAt: new Date().toISOString(),
    });
    await this.saveSnapshot(state);
  }

  /** Снять предмет со слота (правка приёмки MVP); эмитит ItemUnequipped. */
  async unequipItem(state: WorldState, slot: EquipSlot): Promise<void> {
    // Важно: null, а не delete — клиентская Zod-схема требует все 9 ключей,
    // удалённый ключ роняет WorldViewSchema.parse и экран зависает.
    state.inventory.equipment[slot] = null;
    await this.emit(state.worldId, {
      type: "ItemUnequipped",
      worldId: state.worldId,
      playerId: state.playerId,
      slot,
      occurredAt: new Date().toISOString(),
    });
    await this.saveSnapshot(state);
  }

  /** Применить расходник в бою (приёмка MVP): лечит игрока, тратит предмет. */
  async useConsumable(
    state: WorldState,
    entry: CombatEntry,
    itemId: string,
    heal: number,
  ): Promise<void> {
    const player = entry.combat.actors.find((a) => a.id === "player");
    if (!player) throw new Error("игрок не найден в бою");
    player.hp = Math.min(player.maxHp, player.hp + heal);
    state.inventory.items = state.inventory.items.filter((i) => i !== itemId);
    await this.saveCombatEntry(entry);
    await this.emit(state.worldId, {
      type: "ItemUsed",
      worldId: state.worldId,
      playerId: state.playerId,
      combatId: entry.combatId,
      itemId,
      heal,
      occurredAt: new Date().toISOString(),
    });
    await this.saveSnapshot(state);
  }

  /** Активный (не терминальный) бой игрока в мире — для расходников. */
  async findActiveCombat(
    worldId: string,
    playerId: string,
  ): Promise<CombatEntry | undefined> {
    for (const entry of this.combats.values()) {
      if (entry.worldId !== worldId || entry.playerId !== playerId) continue;
      const phase = entry.combat.phase;
      if (phase === "victory" || phase === "defeat" || phase === "retreat") continue;
      return entry;
    }
    return undefined;
  }

  /** Создать экземпляр данжа (issue 15). Карта — детерминирована от seed. */
  async enterDungeon(state: WorldState, eventId: string): Promise<string> {
    const runId = randomUUID();
    const seed = `dungeon:${state.worldId}:${eventId}`;
    state.dungeonRun = createDungeonRun(runId, eventId, seed, this.exploreAround.bind(this));
    await this.emit(state.worldId, {
      type: "DungeonEntered",
      worldId: state.worldId,
      playerId: state.playerId,
      eventId,
      dungeonRunId: runId,
      occurredAt: new Date().toISOString(),
    });
    await this.saveSnapshot(state);
    return runId;
  }

  async exitDungeon(state: WorldState): Promise<void> {
    const runId = state.dungeonRun?.runId;
    if (!runId) return;
    state.dungeonRun = null;
    await this.emit(state.worldId, {
      type: "DungeonExited",
      worldId: state.worldId,
      playerId: state.playerId,
      dungeonRunId: runId,
      occurredAt: new Date().toISOString(),
    });
    await this.saveSnapshot(state);
  }

  /**
   * Replay: восстановление состояния строго из журнала (без снапшота).
   * Используется в тестах паритета event sourcing.
   */
  replay(worldId: string, log: readonly DomainEvent[]): WorldState {
    const created = log.find((e) => e.type === "WorldCreated");
    if (!created || created.type !== "WorldCreated") {
      throw new Error(`WorldCreated не найден для ${worldId}`);
    }
    const map = generateWorld(created.seed, { size: created.size });
    const state: WorldState = {
      worldId: created.worldId,
      playerId: created.playerId,
      memberIds: [created.playerId],
      seed: created.seed,
      size: created.size,
      map,
      playerPosition: map.spawn,
      pendingEvents: new Map(map.events.map((e) => [e.id, e.kind])),
      resolvedEvents: new Set(),
      explored: new Set(),
      dungeonRun: null,
      gold: 0,
      hero: { perks: [], pendingPerkChoice: false },
      inventory: { items: [], equipment: { ...EMPTY_EQUIPMENT } },
      experience: 0,
    };
    for (const event of log) {
      if (event.type === "WorldCreated") {
        this.exploreAround(map, map.spawn, state.explored);
        continue;
      }
      applyEvent(state, event);
    }
    return state;
  }
}

/** Сборка состояния забега данжа: карта, обзор, моб-позиции (issue 6). */
function createDungeonRun(
  runId: string,
  eventId: string,
  seed: string,
  explore: (map: WorldMap, position: { q: number; r: number }, explored: Set<string>) => void,
): DungeonRunState {
  const map = generateWorld(seed, { radius: DUNGEON_RADIUS });
  const explored = new Set<string>();
  explore(map, map.spawn, explored);
  const mobPositions = new Map<string, { q: number; r: number }>();
  for (const event of map.events) {
    if (event.kind === "battle") {
      mobPositions.set(event.id, { q: event.q, r: event.r });
    }
  }
  return {
    runId,
    eventId,
    seed,
    map,
    playerPosition: map.spawn,
    explored,
    resolvedEvents: new Set(),
    mobPositions,
  };
}

function applyEvent(state: WorldState, event: DomainEvent): void {
  switch (event.type) {
    case "HexEntered":
      state.playerPosition = { q: event.q, r: event.r };
      for (const h of hexesWithin(state.playerPosition, VISIBLE_RADIUS)) {
        if (state.map.tiles[hexKey(h)]) state.explored.add(hexKey(h));
      }
      break;
    case "EventResolved":
      // Маршрутизация (issue 6): события карты данжа идут в забег,
      // мировые — в мир.
      if (
        state.dungeonRun &&
        state.dungeonRun.map.events.some((e) => e.id === event.eventId)
      ) {
        state.dungeonRun.resolvedEvents.add(event.eventId);
      } else {
        state.pendingEvents.delete(event.eventId);
        state.resolvedEvents.add(event.eventId);
      }
      state.gold += event.outcome.rewards.gold;
      state.experience += event.outcome.rewards.experience;
      break;
    case "DungeonEntered": {
      const seed = `dungeon:${state.worldId}:${event.eventId}`;
      state.dungeonRun = createDungeonRun(
        event.dungeonRunId,
        event.eventId,
        seed,
        (map, position, explored) => {
          for (const h of hexesWithin(position, VISIBLE_RADIUS)) {
            if (map.tiles[hexKey(h)]) explored.add(hexKey(h));
          }
        },
      );
      break;
    }
    case "DungeonExited":
      state.dungeonRun = null;
      break;
    case "PartyMemberAdded":
      if (!state.memberIds.includes(event.memberId)) {
        state.memberIds.push(event.memberId);
      }
      break;
    case "PerkChosen":
      if (!state.hero.perks.includes(event.perkId)) {
        state.hero.perks.push(event.perkId);
      }
      state.hero.pendingPerkChoice = false;
      break;
    case "ItemGained":
      if (!state.inventory.items.includes(event.itemId)) {
        state.inventory.items.push(event.itemId);
      }
      break;
    case "ItemEquipped":
      state.inventory.equipment[event.slot] = event.itemId;
      break;
    case "ItemUnequipped":
      state.inventory.equipment[event.slot] = null;
      break;
    case "ItemUsed":
      state.inventory.items = state.inventory.items.filter((i) => i !== event.itemId);
      break;
    default:
      break;
  }
}

function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Проекция мира для клиента: сервер отдаёт ТОЛЬКО explored/visible гексы.
 * В активном данже проецируется карта данжа (issue 15).
 */
export function buildWorldView(state: WorldState): WorldView {
  const run = state.dungeonRun;
  const map = run ? run.map : state.map;
  const position = run ? run.playerPosition : state.playerPosition;
  const explored = run ? run.explored : state.explored;
  // В данже показываем события карты данжа (мобы/лут, issue 6);
  // разрешённые — скрыты.
  const pendingEvents = run
    ? new Map<string, WorldEventKind>(
        run.map.events
          .filter((e) => !run.resolvedEvents.has(e.id))
          .map((e) => [e.id, e.kind]),
      )
    : state.pendingEvents;

  const visibleNow = new Set(
    hexesWithin(position, VISIBLE_RADIUS).map(hexKey),
  );
  const hexes: WorldView["hexes"] = [];
  for (const key of explored) {
    // Защита: explored не должен содержать гексов за краем карты,
    // но проекция не должна падать даже на повреждённом состоянии.
    const tile = map.tiles[key];
    if (!tile) continue;
    const fog = visibleNow.has(key) ? "visible" : "explored";
    const eventId = map.events.find(
      (e) => e.q === tile.q && e.r === tile.r,
    )?.id;
    const view: WorldView["hexes"][number] = {
      q: tile.q,
      r: tile.r,
      fog,
      terrain: tile.terrain,
      passable: tile.passable,
    };
    // События — только в зоне видимости и только неразрешённые.
    if (fog === "visible" && eventId && pendingEvents.has(eventId)) {
      const kind = pendingEvents.get(eventId)! as WorldEventKind;
      view.event = { id: eventId, kind };
      // Бой: число врагов детерминировано тем же сидом, что и createCombat
      // в commands.startBattle — клиент рисует «колоду» спрайтов.
      if (kind === "battle") {
        const seedStr = run
          ? `dungeon-battle:${run.runId}:${eventId}`
          : `battle:${state.worldId}:${eventId}`;
        view.event.enemies = 1 + (hashString(seedStr) % 2);
      }
    }
    hexes.push(view);
  }
  return {
    worldId: state.worldId,
    playerId: state.playerId,
    size: state.size,
    playerPosition: position,
    hexes,
    gold: state.gold,
    experience: state.experience,
    dungeonRunId: run ? run.runId : null,
    memberIds: [...state.memberIds],
    hero: {
      perks: [...state.hero.perks],
      pendingPerkChoice: state.hero.pendingPerkChoice,
    },
    inventory: {
      items: [...state.inventory.items],
      equipment: { ...state.inventory.equipment },
    },
  };
}
