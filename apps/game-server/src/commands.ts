/**
 * Исполнение команд (issues 10, 12): валидация → изменение состояния →
 * доменные события. Сервер авторитетен; миры принадлежат playerId из JWT;
 * commandId обеспечивает идемпотентность (повтор — тот же результат,
 * без повторного исполнения).
 */
import { randomUUID } from "node:crypto";
import {
  DEFAULT_PACK_ID,
  createDefaultRegistry,
  type ContentRegistry,
  type ThemePack,
} from "@hexrealms/game-content";
import {
  battleDifficulty,
  createCombat,
  currentActor,
  hashSeed,
  isNeighbor,
  hexKey,
  levelForExperience,
  submitAction as submitCombatAction,
  Rng,
  PERKS,
  ATTRIBUTE_POINTS_PER_LEVEL,
  perkById,
  itemById,
  EQUIP_SLOTS,
  hexDistance,
  findPath,
  playerStats,
  applyEquipment,
  POWER_STRIKE,
  type CombatAction,
  type CombatEffect,
  type EnemyInput,
  type PlayerInput,
} from "@hexrealms/game-domain";

/** Радиус агро мобов данжа (issue 6): мобы в радиусе идут к игроку. */
const AGGRO_RADIUS = 3;
import type {
  Command,
  CommandRejection,
  DomainEvent,
} from "@hexrealms/game-contracts";
import { worldScopeKey } from "./persistence/index.js";
import { toCombatActorView } from "./combat-projection.js";
import { WorldStore, memberOf, type CombatEntry, type WorldState } from "./store.js";
import type { PlayerDirectory } from "./auth/players.js";

export type CommandResult =
  | { ok: true; events: DomainEvent[]; deduplicated: boolean }
  | { ok: false; rejection: CommandRejection };

function reject(code: CommandRejection["code"], message: string): CommandResult {
  return { ok: false, rejection: { code, message } };
}

export interface ContentOptions {
  /** Реестр контент-паков; по умолчанию — с дефолтной темой. */
  registry?: ContentRegistry;
  /** Активный packId; по умолчанию — дефолтная тема. */
  packId?: string;
}

/** Ленивый дефолтный реестр, чтобы не платить за импорт в тестах. */
let fallbackRegistry: ContentRegistry | undefined;

export class CommandHandler {
  /** Очередь арены (issue #8): игроки, ждущие дружеского PvP-пара. */
  private arenaQueue: Array<{ playerId: string; level: number }> = [];

  constructor(
    private store: WorldStore,
    private content: ContentOptions = {},
    private players?: PlayerDirectory,
  ) {}

  /** Активная тема: контент врагов/героя из пака вместо хардкода (issue 3). */
  private theme(): ThemePack {
    const registry = this.content.registry ?? (fallbackRegistry ??= createDefaultRegistry());
    return registry.getTheme(this.content.packId ?? DEFAULT_PACK_ID);
  }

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
            : command.type === "JoinArena" || command.type === "LeaveArena"
              ? `arena:${playerId}`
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
    // Кооп (issue 24): мир доступен любому участнику отряда; владелец
    // (state.playerId) — тот же, кто создал мир и кто приглашает.
    if (!state || !state.memberIds.includes(playerId)) {
      // 404-семантика: не раскрываем существование чужого мира.
      return reject("invalid_command", "мир не найден");
    }
    return { state };
  }

  private async executeOnce(command: Command, playerId: string): Promise<CommandResult> {
    switch (command.type) {
      case "CreateWorld": {
        const state = await this.store.createWorld(playerId, command.seed, command.size, {
          ...(command.campaign === true ? { campaign: true } : {}),
        });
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
        const position = state.dungeonRun
          ? state.dungeonRun.playerPosition
          : memberOf(state, playerId).position;
        const map = state.dungeonRun ? state.dungeonRun.map : state.map;
        if (!isNeighbor(position, command.to)) {
          return reject("not_adjacent", "можно ходить только в соседний гекс");
        }
        const tile = map.tiles[hexKey(command.to)];
        if (!tile) return reject("invalid_command", "гекс за пределами карты");
        if (!tile.passable) {
          return reject("impassable_terrain", `местность ${tile.terrain} непроходима`);
        }
        const before = this.store.getEvents(state.worldId).length;
        await this.store.movePlayer(state, playerId, command.to.q, command.to.r);
        // Данж (issue 6): мобы реагируют на ход; контакт — немедленный бой.
        if (state.dungeonRun) {
          const contactEventId = this.dungeonMobPhase(state);
          if (contactEventId) {
            return this.startBattle(state, playerId, contactEventId, { dungeon: true });
          }
          await this.store.persistSnapshot(state);
        }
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
        // Данж (issue 6): события карты данжа разрешаются внутри данжа.
        if (state.dungeonRun) {
          const run = state.dungeonRun;
          const node = run.map.events.find((e) => e.id === command.eventId);
          if (!node || run.resolvedEvents.has(command.eventId)) {
            return reject("event_not_found", "событие данжа не найдено или уже разрешено");
          }
          if (!sameHex(run.playerPosition, node)) {
            return reject("out_of_range", "нужно стоять на гексе события");
          }
          if (node.kind === "battle") {
            return this.startBattle(state, playerId, command.eventId, { dungeon: true });
          }
          const before = this.store.getEvents(state.worldId).length;
          await this.store.resolveDungeonEvent(state, playerId, command.eventId);
          return {
            ok: true,
            events: this.store.getEvents(state.worldId).slice(before) as DomainEvent[],
            deduplicated: false,
          };
        }
        const kind = state.pendingEvents.get(command.eventId);
        if (!kind) {
          return reject("event_not_found", "событие не найдено или уже разрешено");
        }
        const node = state.map.events.find((e) => e.id === command.eventId);
        if (!node || !sameHex(memberOf(state, playerId).position, node)) {
          return reject("out_of_range", "нужно стоять на гексе события");
        }
        if (kind === "dungeon") {
          return reject("invalid_state_transition", "входите через EnterDungeon");
        }
        if (kind === "battle") {
          return this.startBattle(state, playerId, command.eventId);
        }
        const before = this.store.getEvents(state.worldId).length;
        await this.store.resolveEvent(state, playerId, command.eventId);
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
        if (state.dungeonRun) {
          return reject("invalid_state_transition", "данж уже активен");
        }
        if (state.pendingEvents.get(command.eventId) !== "dungeon") {
          return reject("event_not_found", "это не вход в данж");
        }
        const node = state.map.events.find((e) => e.id === command.eventId);
        if (!node || !sameHex(memberOf(state, playerId).position, node)) {
          return reject("out_of_range", "нужно стоять на входе в данж");
        }
        const before = this.store.getEvents(state.worldId).length;
        await this.store.enterDungeon(state, playerId, command.eventId);
        return {
          ok: true,
          events: this.store.getEvents(state.worldId).slice(before) as DomainEvent[],
          deduplicated: false,
        };
      }
      case "ExitDungeon": {
        const state = await this.store.findByDungeonRun(command.dungeonRunId);
        if (!state || !state.memberIds.includes(playerId) || !state.dungeonRun) {
          return reject("invalid_state_transition", "активный данж не найден");
        }
        // Портал возврата — стартовый гекс данжа (issue 15).
        if (!sameHex(state.dungeonRun.playerPosition, state.dungeonRun.map.spawn)) {
          return reject("out_of_range", "портал возврата — только со стартового гекса данжа");
        }
        const before = this.store.getEvents(state.worldId).length;
        await this.store.exitDungeon(state, playerId);
        return {
          ok: true,
          events: this.store.getEvents(state.worldId).slice(before) as DomainEvent[],
          deduplicated: false,
        };
      }
      case "InviteToParty": {
        const owned = await this.ownedWorld(command.worldId, playerId);
        if (!("state" in owned)) return owned;
        const { state } = owned;
        if (state.playerId !== playerId) {
          return reject("not_owner", "приглашать в отряд может только владелец мира");
        }
        if (state.memberIds.includes(command.playerId)) {
          return reject("already_member", "игрок уже в отряде");
        }
        const before = this.store.getEvents(state.worldId).length;
        await this.store.addPartyMember(state, command.playerId);
        return {
          ok: true,
          events: this.store.getEvents(state.worldId).slice(before) as DomainEvent[],
          deduplicated: false,
        };
      }
      case "ChoosePerk": {
        const owned = await this.ownedWorld(command.worldId, playerId);
        if (!("state" in owned)) return owned;
        const { state } = owned;
        const hero = memberOf(state, playerId).hero;
        if (!hero.pendingPerkChoice) {
          return reject("no_pending_perk", "нет ожидающего выбора усиления");
        }
        const perk = perkById(command.perkId);
        if (!perk || hero.perks.includes(perk.id)) {
          return reject("invalid_perk", "неизвестное или уже выбранное усиление");
        }
        const before = this.store.getEvents(state.worldId).length;
        await this.store.choosePerk(state, playerId, command.perkId);
        return {
          ok: true,
          events: this.store.getEvents(state.worldId).slice(before) as DomainEvent[],
          deduplicated: false,
        };
      }
      case "RaiseAttribute": {
        const owned = await this.ownedWorld(command.worldId, playerId);
        if (!("state" in owned)) return owned;
        const { state } = owned;
        const hero = memberOf(state, playerId).hero;
        if (hero.attributePoints <= 0) {
          return reject("no_attribute_points", "нет свободных очков характеристик");
        }
        const before = this.store.getEvents(state.worldId).length;
        await this.store.raiseAttribute(state, playerId, command.attribute);
        return {
          ok: true,
          events: this.store.getEvents(state.worldId).slice(before) as DomainEvent[],
          deduplicated: false,
        };
      }
      case "EquipItem": {
        const owned = await this.ownedWorld(command.worldId, playerId);
        if (!("state" in owned)) return owned;
        const { state } = owned;
        const item = itemById(command.itemId);
        if (!item || !memberOf(state, playerId).inventory.items.includes(command.itemId)) {
          return reject("item_not_found", "предмет не найден в инвентаре");
        }
        // Расходники не экипируются — они применяются командой UseItem.
        if (item.slot === "consumable") {
          return reject("invalid_command", "расходники нельзя экипировать");
        }
        const before = this.store.getEvents(state.worldId).length;
        await this.store.equipItem(state, playerId, command.itemId, item.slot);
        return {
          ok: true,
          events: this.store.getEvents(state.worldId).slice(before) as DomainEvent[],
          deduplicated: false,
        };
      }
      case "UnequipItem": {
        const owned = await this.ownedWorld(command.worldId, playerId);
        if (!("state" in owned)) return owned;
        const { state } = owned;
        const item = itemById(command.itemId);
        const slot = item?.slot;
        if (
          !item ||
          !slot ||
          slot === "consumable" ||
          memberOf(state, playerId).inventory.equipment[slot] !== command.itemId
        ) {
          return reject("item_not_equipped", "предмет не экипирован");
        }
        const before = this.store.getEvents(state.worldId).length;
        await this.store.unequipItem(state, playerId, slot);
        return {
          ok: true,
          events: this.store.getEvents(state.worldId).slice(before) as DomainEvent[],
          deduplicated: false,
        };
      }
      case "UseItem": {
        const owned = await this.ownedWorld(command.worldId, playerId);
        if (!("state" in owned)) return owned;
        const { state } = owned;
        const item = itemById(command.itemId);
        if (!item || !memberOf(state, playerId).inventory.items.includes(command.itemId)) {
          return reject("item_not_found", "предмет не найден в инвентаре");
        }
        if (!item.use) return reject("invalid_command", "предмет не расходный");
        const entry = await this.store.findActiveCombat(state.worldId, playerId);
        if (!entry) return reject("combat_not_found", "зелья применяются в бою");
        const player = entry.combat.actors.find((a) => a.id === "player");
        if (!player || player.hp <= 0 || player.hp >= player.maxHp) {
          return reject("invalid_state_transition", "зелье сейчас не нужно");
        }
        const before = this.store.getEvents(state.worldId).length;
        await this.store.useConsumable(state, playerId, entry, command.itemId, item.use.heal);
        return {
          ok: true,
          events: this.store.getEvents(state.worldId).slice(before) as DomainEvent[],
          deduplicated: false,
        };
      }
      case "SubmitCombatAction": {
        const entry = await this.store.getCombat(command.combatId);
        const entryWorld = entry ? await this.store.get(entry.worldId) : undefined;
        // Кооп: действовать в бою может любой участник отряда мира (issue 24).
        // Для PvP (issue #8) мир арены содержит обоих участников.
        if (!entry || !entryWorld || !entryWorld.memberIds.includes(playerId)) {
          return reject("combat_not_found", "бой не найден");
        }
        return this.advanceCombat(entry, command.action, playerId);
      }

      case "JoinArena": {
        // Домашний мир нужен как «трибуна» (лента событий арены); если игрок
        // зашел сразу в сетевой режим — создаём мир автоматически (issue #8).
        let home = await this.store.playerWorld(playerId);
        if (!home) {
          home = await this.store.createWorld(playerId, `home-${playerId}`, "small");
        }
        const level = levelForExperience(memberOf(home, home.playerId).experience);
        // Повторный JoinArena — перестановка в очереди, а не дубликат.
        this.arenaQueue = this.arenaQueue.filter((e) => e.playerId !== playerId);
        // allowBot — спарринг с ботом без ожидания пары (15 с на клиенте).
        if (command.allowBot === true) {
          return this.arenaMatch(home, level, "bot");
        }
        const idx = this.arenaQueue.findIndex((e) => Math.abs(e.level - level) <= 2);
        if (idx === -1) {
          this.arenaQueue.push({ playerId, level });
          await this.store.publish(home.worldId, {
            type: "ArenaMatched",
            worldId: home.worldId,
            playerId,
            queued: true,
            opponentName: null,
            occurredAt: new Date().toISOString(),
          });
          return { ok: true, events: [], deduplicated: false };
        }
        const [opponent] = this.arenaQueue.splice(idx, 1);
        const oppHome = await this.store.playerWorld(opponent!.playerId);
        if (!oppHome) {
          // Мир соперника исчез (restart и т.п.) — встаём в очередь сами.
          this.arenaQueue.push({ playerId, level });
          await this.store.publish(home.worldId, {
            type: "ArenaMatched",
            worldId: home.worldId,
            playerId,
            queued: true,
            opponentName: null,
            occurredAt: new Date().toISOString(),
          });
          return { ok: true, events: [], deduplicated: false };
        }
        // Кто дольше ждал в очереди — тот сторона "player" (герой защиты);
        // вошедший сейчас — соперник ("enemy-1").
        return this.arenaMatch(oppHome, opponent!.level, {
          playerId,
          home,
          level,
        });
      }

      case "LeaveArena": {
        const had = this.arenaQueue.some((e) => e.playerId === playerId);
        this.arenaQueue = this.arenaQueue.filter((e) => e.playerId !== playerId);
        const home = had ? await this.store.playerWorld(playerId) : undefined;
        if (had && home) {
          await this.store.publish(home.worldId, {
            type: "ArenaMatched",
            worldId: home.worldId,
            playerId,
            queued: false,
            opponentName: null,
            occurredAt: new Date().toISOString(),
          });
        }
        return { ok: true, events: [], deduplicated: false };
      }
    }
  }

  /** Статы героя: база по уровню/перкам + экипировка (issue #8: PvP;
   *  issue #10: перки/экипировка персональны — из записи владельца мира). */
  private heroStats(state: WorldState, level: number) {
    const owner = memberOf(state, state.playerId);
    const base = playerStats(level, owner.hero.perks);
    const equipmentIds = EQUIP_SLOTS.map((s) => owner.inventory.equipment[s]).filter(
      (id): id is string => id !== null,
    );
    return equipmentIds.length > 0 ? applyEquipment(base, equipmentIds) : base;
  }

  private heroName(state: WorldState): string {
    const perks = memberOf(state, state.playerId).hero.perks;
    return perks.length > 0
      ? `${this.theme().playerName} ★${perks.length}`
      : this.theme().playerName;
  }

  /**
   * Создать аренный бой (issue #8): служебный мир-арена, герой A против
   * героя B (или бота-спарринга). Реальный PvP: события публикуются в
   * WS-ленты домашних миров обоих участников; бот — события в HTTP-ответ.
   */
  private async arenaMatch(
    aHome: WorldState,
    aLevel: number,
    opponent: { playerId: string; home: WorldState; level: number } | "bot",
  ): Promise<CommandResult> {
    const isBot = opponent === "bot";
    const combatId = randomUUID();
    const seed = `arena:${combatId}`;
    const arenaState = await this.store.createWorld(aHome.playerId, seed, "small");
    arenaState.arena = true;

    const heroA: PlayerInput = {
      id: "player",
      name: this.heroName(aHome),
      level: aLevel,
      perkIds: [...memberOf(aHome, aHome.playerId).hero.perks],
      attributes: { ...memberOf(aHome, aHome.playerId).hero.attributes },
      equipmentIds: EQUIP_SLOTS.map(
        (s) => memberOf(aHome, aHome.playerId).inventory.equipment[s],
      ).filter((id): id is string => id !== null),
    };

    let enemy: EnemyInput;
    if (isBot) {
      const rng = new Rng(hashSeed(seed));
      const tier = Math.min(3, Math.max(1, aLevel + rng.int(-1, 1))) as 1 | 2 | 3;
      const names = this.theme().enemyNames;
      enemy = { name: `${names[rng.int(0, names.length - 1)]!} (спарринг)`, tier };
    } else {
      const stats = this.heroStats(opponent.home, opponent.level);
      enemy = {
        name: `${this.heroName(opponent.home)} · соперник ${opponent.level} ур.`,
        tier: 1,
        stats,
        abilities: [POWER_STRIKE.abilityId],
      };
    }

    const combat = createCombat(seed, heroA, [enemy], { pvp: !isBot });
    const entry: CombatEntry = {
      combatId,
      worldId: arenaState.worldId,
      playerId: aHome.playerId,
      eventId: null,
      combat,
      ...(isBot ? {} : { pvp: true, pvpPlayers: [aHome.playerId, opponent.playerId] }),
    };
    await this.store.createCombatEntry(entry);

    if (isBot) {
      // Спарринг: один участник — события в ответ команды достаточно.
      const started: DomainEvent = {
        type: "CombatStarted",
        combatId,
        worldId: aHome.worldId,
        playerId: aHome.playerId,
        state: entry.combat.phase,
        round: entry.combat.round,
        actors: entry.combat.actors.map((a) => toCombatActorView(a, entry.combat.round)),
        occurredAt: new Date().toISOString(),
      };
      const matched: DomainEvent = {
        type: "ArenaMatched",
        worldId: aHome.worldId,
        playerId: aHome.playerId,
        queued: false,
        opponentName: enemy.name,
        combatId,
        occurredAt: new Date().toISOString(),
      };
      return { ok: true, events: [matched, started], deduplicated: false };
    }

    // Реальный PvP: оба участника — члены мира арены; события — только в
    // WS-ленты домашних миров (симметрично для обоих, без HTTP-дублей).
    await this.store.addPartyMember(arenaState, opponent.playerId);
    await this.store.persistSnapshot(arenaState);
    const now = new Date().toISOString();
    const actors = entry.combat.actors.map((a) => toCombatActorView(a, entry.combat.round));
    const base = {
      combatId,
      state: entry.combat.phase,
      round: entry.combat.round,
      actors,
      occurredAt: now,
    };
    await this.store.publish(aHome.worldId, {
      type: "ArenaMatched",
      worldId: aHome.worldId,
      playerId: aHome.playerId,
      queued: false,
      opponentName: enemy.name,
      combatId,
      occurredAt: now,
    });
    await this.store.publish(aHome.worldId, {
      type: "CombatStarted",
      ...base,
      worldId: aHome.worldId,
      playerId: aHome.playerId,
    });
    await this.store.publish(opponent.home.worldId, {
      type: "ArenaMatched",
      worldId: opponent.home.worldId,
      playerId: opponent.playerId,
      queued: false,
      opponentName: heroA.name,
      combatId,
      occurredAt: now,
    });
    await this.store.publish(opponent.home.worldId, {
      type: "CombatStarted",
      ...base,
      worldId: opponent.home.worldId,
      playerId: aHome.playerId,
    });
    return { ok: true, events: [], deduplicated: false };
  }

  /**
   * Мобы данжа (issue 6): патрули в агро-радиусе делают шаг к игроку;
   * контакт (игрок наступил на моба или моб дошёл до игрока) → бой.
   * Возвращает eventId моба для немедленного боя или undefined.
   */
  private dungeonMobPhase(state: WorldState): string | undefined {
    const run = state.dungeonRun!;
    const mobs = run.map.events.filter(
      (e) => e.kind === "battle" && !run.resolvedEvents.has(e.id),
    );
    // Игрок наступил на моба.
    const stepped = mobs.find((m) => sameHex(m, run.playerPosition));
    if (stepped) return stepped.id;
    // Патруль: шаг к игроку для мобов в радиусе агро.
    for (const mob of mobs) {
      const dist = hexDistance(mob, run.playerPosition);
      if (dist === 0 || dist > AGGRO_RADIUS) continue;
      const path = findPath({ q: mob.q, r: mob.r }, run.playerPosition, {
        isPassable: (h) => run.map.tiles[hexKey(h)]?.passable ?? false,
      });
      if (!path || path.length < 2) continue;
      const next = path[1]!;
      const occupied = mobs.some(
        (o) => o.id !== mob.id && o.q === next.q && o.r === next.r,
      );
      if (!occupied) this.store.moveDungeonMob(state, mob.id, next);
      if (next.q === run.playerPosition.q && next.r === run.playerPosition.r) {
        return mob.id;
      }
    }
    return undefined;
  }

  /** Мини-босс данжа (issue 6): самый удалённый от входа моб — детерминированно. */
  private dungeonBossId(state: WorldState): string | undefined {
    const run = state.dungeonRun;
    if (!run) return undefined;
    const mobs = run.map.events.filter(
      (e) => e.kind === "battle" && !run.resolvedEvents.has(e.id),
    );
    if (mobs.length === 0) return undefined;
    return mobs.reduce((a, b) => {
      const da = hexDistance(a, run.map.spawn);
      const db = hexDistance(b, run.map.spawn);
      return db > da || (db === da && b.id < a.id) ? b : a;
    }).id;
  }

  /** ResolveEvent kind=battle: создать бой против детерминированных врагов.
   *  Issue #10: боевой герой — персональная запись актора. */
  private async startBattle(
    state: WorldState,
    actorId: string,
    eventId: string,
    opts: { dungeon?: boolean } = {},
  ): Promise<CommandResult> {
    const actor = memberOf(state, actorId);
    const combatId = randomUUID();
    const dungeon = opts.dungeon === true && state.dungeonRun !== null;
    const boss = dungeon && this.dungeonBossId(state) === eventId;
    // Сид мирового боя — от seed мира, не от random worldId: иначе состав
    // врагов плавает между прогонами (issue #11: недетерминированный
    // визуальный тест боя). Синхронно с store.buildWorldView (счётчик врагов).
    const seed = dungeon
      ? `dungeon-battle:${state.dungeonRun!.runId}:${eventId}`
      : `battle:${state.seed}:${eventId}`;
    const h = hashSeed(seed);
    const names = this.theme().enemyNames;
    // Сложность — от расстояния до спавна (battleDifficulty, баланс issue #12):
    // рядом со спавном один слабый враг, дальше — больше и сильнее.
    const map = dungeon ? state.dungeonRun!.map : state.map;
    const eventHex = map.events.find((e) => e.id === eventId);
    const distance = eventHex ? hexDistance(map.spawn, eventHex) : 0;
    const diff = battleDifficulty(seed, distance);
    const enemies = Array.from({ length: diff.count }, (_, i) => ({
      // Беззнаковый сдвиг: h >> n может уйти в минус и дать индекс -1.
      name: `${names[(h >>> (i * 4)) % names.length]!} ${i + 1}`,
      // Мини-босс данжа: тир выше на 1 (кламп в 3).
      tier: (boss ? Math.min(3, diff.tiers[i]! + 1) : diff.tiers[i]!) as 1 | 2 | 3,
    }));

    const combat = createCombat(seed, {
      id: "player",
      name: this.theme().playerName,
      level: levelForExperience(actor.experience),
      perkIds: [...actor.hero.perks],
      attributes: { ...actor.hero.attributes },
      equipmentIds: EQUIP_SLOTS.map((s) => actor.inventory.equipment[s]).filter(
        (id): id is string => id !== null,
      ),
    }, enemies);

    const entry: CombatEntry = {
      combatId,
      worldId: state.worldId,
      playerId: actorId,
      eventId,
      combat,
      // Лут данжа сильнее мирового (issue 6): ×2, мини-босс ×3.
      rewardsMultiplier: dungeon ? (boss ? 3 : 2) : 1,
    };
    await this.store.createCombatEntry(entry);
    // Инициатива могла отдать первый ход врагу (tie-break по id) —
    // прогоняем вражеские ходы до очереди игрока.
    this.runEnemyTurns(entry);
    await this.store.saveCombatEntry(entry);

    const started: DomainEvent = {
      type: "CombatStarted",
      combatId,
      worldId: state.worldId,
      playerId: state.playerId,
      state: entry.combat.phase,
      round: entry.combat.round,
      actors: entry.combat.actors.map((a) => toCombatActorView(a, entry.combat.round)),
      occurredAt: new Date().toISOString(),
    };
    return { ok: true, events: [started], deduplicated: false };
  }

  /** Ходы врагов до очереди игрока или терминальной фазы (guard от цикла).
   *  Возвращает накопленные эффекты (GH #1: анимации/звук без парсинга лога). */
  private runEnemyTurns(entry: CombatEntry): CombatEffect[] {
    const effects: CombatEffect[] = [];
    let guard = 0;
    while (
      entry.combat.phase === "actor_turn" &&
      currentActor(entry.combat)?.side === "enemy" &&
      guard < 20
    ) {
      const r = submitCombatAction(entry.combat, currentActor(entry.combat)!.id, {
        kind: "attack",
      });
      if (!r.ok) break;
      entry.combat = r.combat;
      effects.push(...r.effects);
      guard++;
    }
    return effects;
  }

  /** Ход игрока + автоматические ходы врагов до очереди игрока (issue 16).
   *  PvP-арена (issue #8): ходы строго по очереди за обоих героев. */
  /** Штраф за смерть (issue #24, опрос Boss'а): −10% золота и −10% опыта
   *  (округление вниз) + респаун на спавне. PvP не штрафуем. */
  private async applyDeathPenalty(
    state: WorldState,
    playerId: string,
  ): Promise<{ gold: number; experience: number }> {
    const actor = memberOf(state, playerId);
    const gold = Math.floor(actor.gold * 0.1);
    const experience = Math.floor(actor.experience * 0.1);
    actor.gold -= gold;
    actor.experience -= experience;
    await this.store.respawnPlayer(state, playerId);
    return { gold, experience };
  }

  private async advanceCombat(
    entry: CombatEntry,
    action: {
      kind: "attack" | "ability" | "retreat";
      abilityId?: string | undefined;
      targetId?: string | undefined;
    },
    playerId: string,
  ): Promise<CommandResult> {
    const state = await this.store.get(entry.worldId);
    if (!state) return reject("combat_not_found", "мир боя не найден");

    // exactOptionalPropertyTypes: опциональные поля добавляем только при наличии значения.
    const target = action.targetId !== undefined ? { targetId: action.targetId } : {};
    const domainAction: CombatAction =
      action.kind === "retreat"
        ? { kind: "retreat" }
        : action.kind === "ability"
          ? { kind: "ability", abilityId: action.abilityId ?? "", ...target }
          : { kind: "attack", ...target };

    // --- PvP-арена (issue #8): без автоходов и наград; событие — в ленты
    // домашних миров обоих участников (HTTP-ответ намеренно пустой). ---
    if (entry.pvp) {
      const youActorId =
        entry.playerId === playerId
          ? "player"
          : entry.pvpPlayers?.[1] === playerId
            ? "enemy-1"
            : undefined;
      if (!youActorId) return reject("combat_not_found", "бой не найден");
      const result = submitCombatAction(entry.combat, youActorId, domainAction);
      if (!result.ok) return reject(result.code, result.message);
      entry.combat = result.combat;

      // Рейтинг (issue #17): терминальный исход зачисляем ровно один раз.
      // Актор «player» — pvpPlayers[0], «enemy-1» — pvpPlayers[1]. Спарринг
      // с ботом сюда не попадает (у него pvp: false).
      let pvpResult:
        | {
            winnerPlayerId: string;
            loserPlayerId: string;
            winnerRating: number;
            loserRating: number;
          }
        | undefined;
      const phase = entry.combat.phase;
      if (
        this.players &&
        !entry.ratingRecorded &&
        (phase === "victory" || phase === "defeat" || phase === "retreat")
      ) {
        const first = entry.pvpPlayers?.[0];
        const second = entry.pvpPlayers?.[1];
        if (first && second) {
          let winnerId: string;
          let loserId: string;
          if (phase === "victory") {
            winnerId = first;
            loserId = second;
          } else if (phase === "defeat") {
            winnerId = second;
            loserId = first;
          } else {
            // Отступление: проиграл подавший команду.
            loserId = youActorId === "player" ? first : second;
            winnerId = loserId === first ? second : first;
          }
          try {
            const recorded = await this.players.recordPvpResult(winnerId, loserId);
            entry.ratingRecorded = true;
            pvpResult = {
              winnerPlayerId: winnerId,
              loserPlayerId: loserId,
              winnerRating: recorded.winner.rating,
              loserRating: recorded.loser.rating,
            };
          } catch {
            // Рейтинг не должен ломать бой: при сбое каталога — без начисления.
            entry.ratingRecorded = true;
          }
        }
      }
      await this.store.saveCombatEntry(entry);
      const event: DomainEvent = {
        type: "CombatActionResolved",
        combatId: entry.combatId,
        state: entry.combat.phase,
        actorId: youActorId,
        log: entry.combat.log,
        ...(result.effects.length > 0 ? { effects: result.effects } : {}),
        ...(pvpResult ? { pvpResult } : {}),
        occurredAt: new Date().toISOString(),
      };
      for (const pid of entry.pvpPlayers ?? []) {
        const home = await this.store.playerWorld(pid);
        if (home) await this.store.publish(home.worldId, event);
      }
      return { ok: true, events: [], deduplicated: false };
    }

    // На всякий случай догоняем очередь (инициатива могла быть у врага).
    const catchupEffects = this.runEnemyTurns(entry);
    if (entry.combat.phase !== "actor_turn") {
      // Бой завершился до хода игрока (например, поражение от стартовых ходов).
      // Респаун на спавне (issue #23) и штраф (issue #24) и здесь: герой
      // погиб, не сделав ход.
      let deathPenalty: { gold: number; experience: number } | undefined;
      if (entry.combat.phase === "defeat" && !entry.pvp) {
        deathPenalty = await this.applyDeathPenalty(state, playerId);
      }
      await this.store.saveCombatEntry(entry);
      const event: DomainEvent = {
        type: "CombatActionResolved",
        combatId: entry.combatId,
        state: entry.combat.phase,
        actorId: "player",
        log: entry.combat.log,
        ...(catchupEffects.length > 0 ? { effects: catchupEffects } : {}),
        ...(deathPenalty ? { deathPenalty } : {}),
        occurredAt: new Date().toISOString(),
      };
      return { ok: true, events: [event], deduplicated: false };
    }

    // Ход игрока.
    const effects: CombatEffect[] = [...catchupEffects];
    const result = submitCombatAction(entry.combat, "player", domainAction);
    if (result.ok) effects.push(...result.effects);
    if (!result.ok) {
      // Коды домена совместимы с CommandRejection — прокидываем как есть.
      return reject(result.code, result.message);
    }
    entry.combat = result.combat;

    // Ходы врагов до следующего хода игрока; эффекты всех действий
    // (догоняющие + игрок + враги) — в одном событии для анимаций (GH #1).
    effects.push(...this.runEnemyTurns(entry));
    const combat = entry.combat;

    // --- Исход: награды и разрешение события ---
    let rewards: { gold: number; experience: number } | undefined;
    let deathPenalty: { gold: number; experience: number } | undefined;
    let perkOffered: DomainEvent | undefined;
    // Кампания (issue #12): события прогресса «охоты» идут в ответ, как
    // боевые — не через журнал (снапшот уже всё зафиксировал).
    const questEvents: DomainEvent[] = [];
    if (result.outcome === "victory") {
      const h = hashSeed(`rewards:${entry.combatId}`);
      // Награды данжа выше мировых (issue 6).
      const mult = entry.rewardsMultiplier ?? 1;
      rewards = { gold: (10 + (h % 30)) * mult, experience: (8 + (h % 20)) * mult };
      const victor = memberOf(state, playerId);
      victor.gold += rewards.gold;
      const levelBefore = levelForExperience(victor.experience);
      victor.experience += rewards.experience;
      // Левел-ап (issue 4): открываем выбор усиления, пока есть невыбранные.
      const levelAfter = levelForExperience(victor.experience);
      const options = PERKS.filter((p) => !victor.hero.perks.includes(p.id));
      if (levelAfter > levelBefore) {
        // Характеристики (issue #22): +3 очка за уровень вне зависимости
        // от наличия невыбранных перков.
        victor.hero.attributePoints += ATTRIBUTE_POINTS_PER_LEVEL;
      }
      if (levelAfter > levelBefore && options.length > 0) {
        victor.hero.pendingPerkChoice = true;
        perkOffered = {
          type: "PerkChoiceOffered",
          worldId: state.worldId,
          playerId,
          level: levelAfter,
          options: options.map((p) => ({
            id: p.id,
            name: p.name,
            description: p.description,
          })),
          occurredAt: new Date().toISOString(),
        };
      }
      if (entry.eventId) {
        // Победа над мобом данжа снимает его с карты данжа (issue 6).
        if (
          state.dungeonRun &&
          state.dungeonRun.map.events.some((e) => e.id === entry.eventId)
        ) {
          state.dungeonRun.resolvedEvents.add(entry.eventId);
        } else {
          state.pendingEvents.delete(entry.eventId);
          state.resolvedEvents.add(entry.eventId);
        }
      }
      // Кампания (issue #12): победа в любом PvE-бою — прогресс «охоты».
      questEvents.push(...this.store.progressCampaign(state, playerId, "hunt"));
      await this.store.persistSnapshot(state);
    } else if (combat.phase === "defeat" && !entry.pvp) {
      // Респаун на месте спавна (issue #23): герой возрождается дома, а не
      // остаётся на гексе боя. В данже — спавн карты данжа. PvP-арена не
      // трогает позицию в домашнем мире. Фаза после ходов врагов: поражение
      // могло наступить и не на действии игрока.
      deathPenalty = await this.applyDeathPenalty(state, playerId);
    }

    // Состояние боя после хода — в персистентность (переживает рестарт).
    await this.store.saveCombatEntry(entry);

    const logLines = combat.log;
    const events: DomainEvent[] = [
      {
        type: "CombatActionResolved",
        combatId: entry.combatId,
        state: combat.phase,
        actorId: "player",
        log: logLines,
        ...(rewards ? { rewards } : {}),
        ...(effects.length > 0 ? { effects } : {}),
        ...(deathPenalty ? { deathPenalty } : {}),
        occurredAt: new Date().toISOString(),
      },
    ];
    if (perkOffered) events.push(perkOffered);
    events.push(...questEvents);
    return { ok: true, events, deduplicated: false };
  }
}

function sameHex(
  a: { q: number; r: number },
  b: { q: number; r: number },
): boolean {
  return a.q === b.q && a.r === b.r;
}
