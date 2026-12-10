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
import { MemoryPersistence, type Persistence, type WorldSnapshot } from "./persistence/index.js";

/** Радиус обзора: гексы вокруг игрока со статусом visible. */
export const VISIBLE_RADIUS = 2;

export interface WorldState {
  worldId: string;
  playerId: string;
  seed: string;
  size: WorldSize;
  map: WorldMap;
  playerPosition: { q: number; r: number };
  pendingEvents: Map<string, WorldEventKind>;
  resolvedEvents: Set<string>;
  explored: Set<string>;
  activeDungeonRunId: string | null;
  gold: number;
  experience: number;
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
      activeDungeonRunId: snap.activeDungeonRunId,
      gold: snap.gold,
      experience: snap.experience,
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
      seed,
      size,
      map,
      playerPosition: map.spawn,
      pendingEvents: new Map(map.events.map((e) => [e.id, e.kind])),
      resolvedEvents: new Set(),
      explored: new Set(),
      activeDungeonRunId: null,
      gold: 0,
      experience: 0,
    };
    this.logs.set(worldId, []);
    this.states.set(worldId, state);
    this.exploreAround(state);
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

  private exploreAround(state: WorldState): void {
    for (const h of hexesWithin(state.playerPosition, VISIBLE_RADIUS)) {
      state.explored.add(hexKey(h));
    }
  }

  getEvents(worldId: string): readonly DomainEvent[] {
    return this.logs.get(worldId) ?? [];
  }

  findByDungeonRun(dungeonRunId: string): Promise<WorldState | undefined> {
    // Забеги данжей живут в кэше (короткие сессии); восстановленные миры
    // без активного забега не сканируем.
    for (const state of this.states.values()) {
      if (state.activeDungeonRunId === dungeonRunId) {
        return Promise.resolve(state);
      }
    }
    return Promise.resolve(undefined);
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
      activeDungeonRunId: state.activeDungeonRunId,
      gold: state.gold,
      experience: state.experience,
      eventCount: this.logs.get(state.worldId)?.length ?? 0,
    };
  }

  private async saveSnapshot(state: WorldState): Promise<void> {
    await this.persistence.saveSnapshot(this.snapshotOf(state));
  }

  /** Переместить игрока (валидация — в commands.ts). */
  async movePlayer(state: WorldState, q: number, r: number): Promise<void> {
    state.playerPosition = { q, r };
    this.exploreAround(state);
    await this.emit(state.worldId, {
      type: "HexEntered",
      worldId: state.worldId,
      playerId: state.playerId,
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
    await this.saveSnapshot(state);
  }

  async enterDungeon(state: WorldState, eventId: string): Promise<string> {
    const dungeonRunId = randomUUID();
    state.activeDungeonRunId = dungeonRunId;
    await this.emit(state.worldId, {
      type: "DungeonEntered",
      worldId: state.worldId,
      playerId: state.playerId,
      eventId,
      dungeonRunId,
      occurredAt: new Date().toISOString(),
    });
    await this.saveSnapshot(state);
    return dungeonRunId;
  }

  async exitDungeon(state: WorldState): Promise<void> {
    const dungeonRunId = state.activeDungeonRunId;
    if (!dungeonRunId) return;
    state.activeDungeonRunId = null;
    await this.emit(state.worldId, {
      type: "DungeonExited",
      worldId: state.worldId,
      playerId: state.playerId,
      dungeonRunId,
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
      seed: created.seed,
      size: created.size,
      map,
      playerPosition: map.spawn,
      pendingEvents: new Map(map.events.map((e) => [e.id, e.kind])),
      resolvedEvents: new Set(),
      explored: new Set(),
      activeDungeonRunId: null,
      gold: 0,
      experience: 0,
    };
    for (const event of log) {
      if (event.type === "WorldCreated") {
        this.exploreAround(state);
        continue;
      }
      applyEvent(state, event);
    }
    return state;
  }
}

function applyEvent(state: WorldState, event: DomainEvent): void {
  switch (event.type) {
    case "HexEntered":
      state.playerPosition = { q: event.q, r: event.r };
      for (const h of hexesWithin(state.playerPosition, VISIBLE_RADIUS)) {
        state.explored.add(hexKey(h));
      }
      break;
    case "EventResolved":
      state.pendingEvents.delete(event.eventId);
      state.resolvedEvents.add(event.eventId);
      state.gold += event.outcome.rewards.gold;
      state.experience += event.outcome.rewards.experience;
      break;
    case "DungeonEntered":
      state.activeDungeonRunId = event.dungeonRunId;
      break;
    case "DungeonExited":
      state.activeDungeonRunId = null;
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

/** Проекция мира для клиента: сервер отдаёт ТОЛЬКО explored/visible гексы. */
export function buildWorldView(state: WorldState): WorldView {
  const visibleNow = new Set(
    hexesWithin(state.playerPosition, VISIBLE_RADIUS).map(hexKey),
  );
  const hexes: WorldView["hexes"] = [];
  for (const key of state.explored) {
    const tile = state.map.tiles[key]!;
    const fog = visibleNow.has(key) ? "visible" : "explored";
    const eventId = state.map.events.find(
      (e) => e.q === tile.q && e.r === tile.r,
    )?.id;
    const view: WorldView["hexes"][number] = {
      q: tile.q,
      r: tile.r,
      fog,
      terrain: tile.terrain,
    };
    // События — только в зоне видимости и только неразрешённые.
    if (fog === "visible" && eventId && state.pendingEvents.has(eventId)) {
      view.event = {
        id: eventId,
        // Наборы kind совпадают в домене и контрактах; тип уже проверен Zod-схемой.
        kind: state.pendingEvents.get(eventId)! as WorldEventKind,
      };
    }
    hexes.push(view);
  }
  return {
    worldId: state.worldId,
    playerId: state.playerId,
    size: state.size,
    playerPosition: state.playerPosition,
    hexes,
  };
}
