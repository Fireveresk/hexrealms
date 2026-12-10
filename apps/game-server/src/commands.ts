/**
 * Исполнение команд (issues 10, 12): валидация → изменение состояния →
 * доменные события. Сервер авторитетен; миры принадлежат playerId из JWT;
 * commandId обеспечивает идемпотентность (повтор — тот же результат,
 * без повторного исполнения).
 */
import { isNeighbor, hexKey } from "@hexrealms/game-domain";
import type {
  Command,
  CommandRejection,
  DomainEvent,
} from "@hexrealms/game-contracts";
import { worldScopeKey } from "./persistence/index.js";
import { WorldStore, type WorldState } from "./store.js";

export type CommandResult =
  | { ok: true; events: DomainEvent[]; deduplicated: boolean }
  | { ok: false; rejection: CommandRejection };

function reject(code: CommandRejection["code"], message: string): CommandResult {
  return { ok: false, rejection: { code, message } };
}

export class CommandHandler {
  constructor(private store: WorldStore) {}

  /**
   * @param playerId — из верифицированного JWT (issue 10), сервер не
   *   принимает playerId от клиента.
   */
  async execute(command: Command, playerId: string): Promise<CommandResult> {
    // --- Идемпотентность (issue 12) ---
    const scope =
      command.type === "CreateWorld"
        ? worldScopeKey(playerId)
        : command.type === "ExitDungeon"
          ? `dungeon:${command.dungeonRunId}`
          : command.type === "SubmitCombatAction"
            ? `combat:${command.combatId}`
            : command.worldId;
    if (command.commandId) {
      const existing = await this.store.getCommandResult(scope, command.commandId);
      if (existing) {
        return { ok: true, events: existing, deduplicated: true };
      }
    }

    const result = await this.executeOnce(command, playerId);
    if (result.ok && command.commandId) {
      await this.store.recordCommandResult(scope, command.commandId, result.events);
    }
    return result;
  }

  private async ownedWorld(
    worldId: string,
    playerId: string,
  ): Promise<{ state: WorldState } | CommandResult> {
    const state = await this.store.get(worldId);
    if (!state || state.playerId !== playerId) {
      // 404-семантика: не раскрываем существование чужого мира.
      return reject("invalid_command", "мир не найден");
    }
    return { state };
  }

  private async executeOnce(command: Command, playerId: string): Promise<CommandResult> {
    switch (command.type) {
      case "CreateWorld": {
        const state = await this.store.createWorld(playerId, command.seed, command.size);
        return {
          ok: true,
          events: this.store.getEvents(state.worldId).slice() as DomainEvent[],
          deduplicated: false,
        };
      }
      case "MoveTo": {
        const owned = await this.ownedWorld(command.worldId, playerId);
        if (!("state" in owned)) return owned;
        const { state } = owned;
        if (!isNeighbor(state.playerPosition, command.to)) {
          return reject("not_adjacent", "можно ходить только в соседний гекс");
        }
        const tile = state.map.tiles[hexKey(command.to)];
        if (!tile) return reject("invalid_command", "гекс за пределами карты");
        if (!tile.passable) {
          return reject("impassable_terrain", `местность ${tile.terrain} непроходима`);
        }
        const before = this.store.getEvents(state.worldId).length;
        await this.store.movePlayer(state, command.to.q, command.to.r);
        return {
          ok: true,
          events: this.store.getEvents(state.worldId).slice(before) as DomainEvent[],
          deduplicated: false,
        };
      }
      case "ResolveEvent": {
        const owned = await this.ownedWorld(command.worldId, playerId);
        if (!("state" in owned)) return owned;
        const { state } = owned;
        if (!state.pendingEvents.has(command.eventId)) {
          return reject("event_not_found", "событие не найдено или уже разрешено");
        }
        const before = this.store.getEvents(state.worldId).length;
        await this.store.resolveEvent(state, command.eventId);
        return {
          ok: true,
          events: this.store.getEvents(state.worldId).slice(before) as DomainEvent[],
          deduplicated: false,
        };
      }
      case "EnterDungeon": {
        const owned = await this.ownedWorld(command.worldId, playerId);
        if (!("state" in owned)) return owned;
        const { state } = owned;
        if (state.pendingEvents.get(command.eventId) !== "dungeon") {
          return reject("event_not_found", "это не вход в данж");
        }
        if (state.activeDungeonRunId) {
          return reject("invalid_state_transition", "данж уже активен");
        }
        const before = this.store.getEvents(state.worldId).length;
        await this.store.enterDungeon(state, command.eventId);
        return {
          ok: true,
          events: this.store.getEvents(state.worldId).slice(before) as DomainEvent[],
          deduplicated: false,
        };
      }
      case "ExitDungeon": {
        const state = await this.store.findByDungeonRun(command.dungeonRunId);
        if (!state || state.playerId !== playerId) {
          return reject("invalid_state_transition", "активный данж не найден");
        }
        const before = this.store.getEvents(state.worldId).length;
        await this.store.exitDungeon(state);
        return {
          ok: true,
          events: this.store.getEvents(state.worldId).slice(before) as DomainEvent[],
          deduplicated: false,
        };
      }
      case "SubmitCombatAction":
        // Полноценный бой — фаза 2 (issue 16). Отклоняем честно.
        return reject("invalid_state_transition", "бой ещё не реализован (фаза 2)");
    }
  }
}
