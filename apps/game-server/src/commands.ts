/**
 * Исполнение команд: валидация → изменение состояния → доменные события.
 * Сервер авторитетен: клиент предлагает, сервер решает.
 */
import { isNeighbor, hexKey } from "@hexrealms/game-domain";
import type {
  Command,
  CommandRejection,
  DomainEvent,
} from "@hexrealms/game-contracts";
import { WorldStore, type WorldState } from "./store.js";

export type CommandResult =
  | { ok: true; events: DomainEvent[] }
  | { ok: false; rejection: CommandRejection };

function reject(code: CommandRejection["code"], message: string): CommandResult {
  return { ok: false, rejection: { code, message } };
}

export class CommandHandler {
  constructor(private store: WorldStore) {}

  private eventsBefore(state: WorldState): number {
    return this.store.getEvents(state.worldId).length;
  }

  private collectNew(state: WorldState, before: number): DomainEvent[] {
    return this.store.getEvents(state.worldId).slice(before) as DomainEvent[];
  }

  execute(command: Command): CommandResult {
    switch (command.type) {
      case "CreateWorld": {
        const state = this.store.createWorld(command.seed, command.size);
        return { ok: true, events: this.store.getEvents(state.worldId).slice() as DomainEvent[] };
      }
      case "MoveTo": {
        const state = this.store.get(command.worldId);
        if (!state) return reject("invalid_command", "мир не найден");
        if (!isNeighbor(state.playerPosition, command.to)) {
          return reject("not_adjacent", "можно ходить только в соседний гекс");
        }
        const tile = state.map.tiles[hexKey(command.to)];
        if (!tile) return reject("invalid_command", "гекс за пределами карты");
        if (!tile.passable) {
          return reject("impassable_terrain", `местность ${tile.terrain} непроходима`);
        }
        const before = this.eventsBefore(state);
        this.store.movePlayer(state, command.to.q, command.to.r);
        return { ok: true, events: this.collectNew(state, before) };
      }
      case "ResolveEvent": {
        const state = this.store.get(command.worldId);
        if (!state) return reject("invalid_command", "мир не найден");
        if (!state.pendingEvents.has(command.eventId)) {
          return reject("event_not_found", "событие не найдено или уже разрешено");
        }
        const before = this.eventsBefore(state);
        this.store.resolveEvent(state, command.eventId);
        return { ok: true, events: this.collectNew(state, before) };
      }
      case "EnterDungeon": {
        const state = this.store.get(command.worldId);
        if (!state) return reject("invalid_command", "мир не найден");
        if (state.pendingEvents.get(command.eventId) !== "dungeon") {
          return reject("event_not_found", "это не вход в данж");
        }
        if (state.activeDungeonRunId) {
          return reject("invalid_state_transition", "данж уже активен");
        }
        const before = this.eventsBefore(state);
        this.store.enterDungeon(state, command.eventId);
        return { ok: true, events: this.collectNew(state, before) };
      }
      case "ExitDungeon": {
        const state = this.store.findByDungeonRun(command.dungeonRunId);
        if (!state) {
          return reject("invalid_state_transition", "активный данж не найден");
        }
        const before = this.eventsBefore(state);
        this.store.exitDungeon(state);
        return { ok: true, events: this.collectNew(state, before) };
      }
      case "SubmitCombatAction":
        // Полноценный бой — фаза 2 (issue 16). Спайк транспорта отклоняет честно.
        return reject("invalid_state_transition", "бой ещё не реализован (фаза 2)");
    }
  }
}
