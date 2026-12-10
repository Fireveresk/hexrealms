/**
 * Хранилище миров: журнал событий + производные снапшоты.
 * Карта не хранится — детерминированно регенерируется из seed.
 * Спайк держит всё в памяти; PostgreSQL — Sprint 1 (issue 11).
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

/** Радиус обзора: гексы вокруг игрока со статусом visible. */
export const VISIBLE_RADIUS = 2;

export interface WorldState {
  worldId: string;
  playerId: string;
  seed: string;
  size: WorldSize;
  map: WorldMap;
  playerPosition: { q: number; r: number };
  /** Неразрешённые события: id → kind. */
  pendingEvents: Map<string, string>;
  /** Разрешённые события. */
  resolvedEvents: Set<string>;
  /** Туман войны: explored (visible вычисляется из позиции). */
  explored: Set<string>;
  /** Активный забег данжа, если есть. */
  activeDungeonRunId: string | null;
  gold: number;
  experience: number;
}

export type Listener = (event: DomainEvent) => void;

export class WorldStore {
  private worlds = new Map<string, WorldState>();
  private events = new Map<string, DomainEvent[]>();
  private listeners = new Set<Listener>();

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: DomainEvent): void {
    const worldId =
      event.type === "CombatActionResolved" ? null : event.worldId;
    if (worldId === null) return; // боевые события — фаза 2 (issue 16)
    this.events.get(worldId)!.push(event);
    for (const l of this.listeners) l(event);
  }

  createWorld(seed: string, size: WorldSize): WorldState {
    const worldId = randomUUID();
    const playerId = randomUUID();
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
    this.events.set(worldId, []);
    this.worlds.set(worldId, state);
    this.exploreAround(state);
    this.emit({
      type: "WorldCreated",
      worldId,
      playerId,
      seed,
      size,
      worldGenVersion: WORLD_GEN_VERSION,
      occurredAt: new Date().toISOString(),
    });
    return state;
  }

  private exploreAround(state: WorldState): void {
    for (const h of hexesWithin(state.playerPosition, VISIBLE_RADIUS)) {
      state.explored.add(hexKey(h));
    }
  }

  get(worldId: string): WorldState | undefined {
    return this.worlds.get(worldId);
  }

  findByDungeonRun(dungeonRunId: string): WorldState | undefined {
    for (const state of this.worlds.values()) {
      if (state.activeDungeonRunId === dungeonRunId) return state;
    }
    return undefined;
  }

  getEvents(worldId: string): readonly DomainEvent[] {
    return this.events.get(worldId) ?? [];
  }

  /**
   * Replay: восстановление состояния из журнала событий.
   * Карта регенерируется из seed (детерминизм домена), позиция,
   * разведка и награды накатываются событиями. Без побочных эффектов:
   * стор не мутируется. Проверяется в тестах.
   */
  replay(worldId: string): WorldState {
    const log = this.getEvents(worldId);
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
        // Стартовая разведка вокруг спавна (как в createWorld).
        for (const h of hexesWithin(state.playerPosition, VISIBLE_RADIUS)) {
          state.explored.add(hexKey(h));
        }
        continue;
      }
      applyEvent(state, event);
    }
    return state;
  }

  /** Переместить игрока (валидация — в commands.ts). */
  movePlayer(state: WorldState, q: number, r: number): void {
    state.playerPosition = { q, r };
    this.exploreAround(state);
    this.emit({
      type: "HexEntered",
      worldId: state.worldId,
      playerId: state.playerId,
      q,
      r,
      occurredAt: new Date().toISOString(),
    });
  }

  resolveEvent(state: WorldState, eventId: string): void {
    const kind = state.pendingEvents.get(eventId)!;
    state.pendingEvents.delete(eventId);
    state.resolvedEvents.add(eventId);
    // Детерминированные награды: из id события.
    const h = hashString(eventId);
    const gold = 5 + (h % 20);
    const experience = 3 + (h % 12);
    state.gold += gold;
    state.experience += experience;
    this.emit({
      type: "EventResolved",
      worldId: state.worldId,
      playerId: state.playerId,
      eventId,
      outcome: { summary: `Событие "${kind}" разрешено`, rewards: { gold, experience } },
      occurredAt: new Date().toISOString(),
    });
  }

  enterDungeon(state: WorldState, eventId: string): string {
    const dungeonRunId = randomUUID();
    state.activeDungeonRunId = dungeonRunId;
    this.emit({
      type: "DungeonEntered",
      worldId: state.worldId,
      playerId: state.playerId,
      eventId,
      dungeonRunId,
      occurredAt: new Date().toISOString(),
    });
    return dungeonRunId;
  }

  exitDungeon(state: WorldState): void {
    const dungeonRunId = state.activeDungeonRunId;
    if (!dungeonRunId) return;
    state.activeDungeonRunId = null;
    this.emit({
      type: "DungeonExited",
      worldId: state.worldId,
      playerId: state.playerId,
      dungeonRunId,
      occurredAt: new Date().toISOString(),
    });
  }
}

function applyEvent(state: WorldState, event: DomainEvent): void {
  switch (event.type) {
    case "WorldCreated":
      state.explored.clear();
      break;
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
