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
  createCombat,
  currentActor,
  hashSeed,
  isNeighbor,
  hexKey,
  levelForExperience,
  submitAction as submitCombatAction,
  Rng,
  PERKS,
  perkById,
  itemById,
  EQUIP_SLOTS,
  hexDistance,
  findPath,
  type CombatAction,
  type CombatEffect,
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
import { WorldStore, type CombatEntry, type WorldState } from "./store.js";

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
  constructor(private store: WorldStore, private content: ContentOptions = {}) {}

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
        const position = state.dungeonRun ? state.dungeonRun.playerPosition : state.playerPosition;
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
            return this.startBattle(state, contactEventId, { dungeon: true });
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
            return this.startBattle(state, command.eventId, { dungeon: true });
          }
          const before = this.store.getEvents(state.worldId).length;
          await this.store.resolveDungeonEvent(state, command.eventId);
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
        if (!node || !sameHex(state.playerPosition, node)) {
          return reject("out_of_range", "нужно стоять на гексе события");
        }
        if (kind === "dungeon") {
          return reject("invalid_state_transition", "входите через EnterDungeon");
        }
        if (kind === "battle") {
          return this.startBattle(state, command.eventId);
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
        if (state.dungeonRun) {
          return reject("invalid_state_transition", "данж уже активен");
        }
        if (state.pendingEvents.get(command.eventId) !== "dungeon") {
          return reject("event_not_found", "это не вход в данж");
        }
        const node = state.map.events.find((e) => e.id === command.eventId);
        if (!node || !sameHex(state.playerPosition, node)) {
          return reject("out_of_range", "нужно стоять на входе в данж");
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
        if (!state || !state.memberIds.includes(playerId) || !state.dungeonRun) {
          return reject("invalid_state_transition", "активный данж не найден");
        }
        // Портал возврата — стартовый гекс данжа (issue 15).
        if (!sameHex(state.dungeonRun.playerPosition, state.dungeonRun.map.spawn)) {
          return reject("out_of_range", "портал возврата — только со стартового гекса данжа");
        }
        const before = this.store.getEvents(state.worldId).length;
        await this.store.exitDungeon(state);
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
        if (!state.hero.pendingPerkChoice) {
          return reject("no_pending_perk", "нет ожидающего выбора усиления");
        }
        const perk = perkById(command.perkId);
        if (!perk || state.hero.perks.includes(perk.id)) {
          return reject("invalid_perk", "неизвестное или уже выбранное усиление");
        }
        const before = this.store.getEvents(state.worldId).length;
        await this.store.choosePerk(state, command.perkId);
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
        if (!item || !state.inventory.items.includes(command.itemId)) {
          return reject("item_not_found", "предмет не найден в инвентаре");
        }
        // Расходники не экипируются — они применяются командой UseItem.
        if (item.slot === "consumable") {
          return reject("invalid_command", "расходники нельзя экипировать");
        }
        const before = this.store.getEvents(state.worldId).length;
        await this.store.equipItem(state, command.itemId, item.slot);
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
          state.inventory.equipment[slot] !== command.itemId
        ) {
          return reject("item_not_equipped", "предмет не экипирован");
        }
        const before = this.store.getEvents(state.worldId).length;
        await this.store.unequipItem(state, slot);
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
        if (!item || !state.inventory.items.includes(command.itemId)) {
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
        await this.store.useConsumable(state, entry, command.itemId, item.use.heal);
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
        if (!entry || !entryWorld || !entryWorld.memberIds.includes(playerId)) {
          return reject("combat_not_found", "бой не найден");
        }
        return this.advanceCombat(entry, command.action);
      }
    }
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

  /** ResolveEvent kind=battle: создать бой против детерминированных врагов. */
  private async startBattle(
    state: WorldState,
    eventId: string,
    opts: { dungeon?: boolean } = {},
  ): Promise<CommandResult> {
    const combatId = randomUUID();
    const dungeon = opts.dungeon === true && state.dungeonRun !== null;
    const boss = dungeon && this.dungeonBossId(state) === eventId;
    const seed = dungeon
      ? `dungeon-battle:${state.dungeonRun!.runId}:${eventId}`
      : `battle:${state.worldId}:${eventId}`;
    const h = hashSeed(seed);
    const count = 1 + (h % 2);
    const names = this.theme().enemyNames;
    const rng = new Rng(h);
    const enemies = Array.from({ length: count }, (_, i) => ({
      // Беззнаковый сдвиг: h >> n может уйти в минус и дать индекс -1.
      name: `${names[(h >>> (i * 4)) % names.length]!} ${i + 1}`,
      // Мини-босс данжа: тир выше на 1 (кламп в 3).
      tier: (boss ? Math.min(3, 2 + rng.int(0, 1)) : 1 + rng.int(0, 2)) as 1 | 2 | 3,
    }));

    const combat = createCombat(seed, {
      id: "player",
      name: this.theme().playerName,
      level: levelForExperience(state.experience),
      perkIds: [...state.hero.perks],
      equipmentIds: EQUIP_SLOTS.map((s) => state.inventory.equipment[s]).filter(
        (id): id is string => id !== null,
      ),
    }, enemies);

    const entry: CombatEntry = {
      combatId,
      worldId: state.worldId,
      playerId: state.playerId,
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

  /** Ход игрока + автоматические ходы врагов до очереди игрока (issue 16). */
  private async advanceCombat(
    entry: CombatEntry,
    action: {
      kind: "attack" | "ability" | "retreat";
      abilityId?: string | undefined;
      targetId?: string | undefined;
    },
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

    // На всякий случай догоняем очередь (инициатива могла быть у врага).
    const catchupEffects = this.runEnemyTurns(entry);
    if (entry.combat.phase !== "actor_turn") {
      // Бой завершился до хода игрока (например, поражение от стартовых ходов).
      await this.store.saveCombatEntry(entry);
      const event: DomainEvent = {
        type: "CombatActionResolved",
        combatId: entry.combatId,
        state: entry.combat.phase,
        actorId: "player",
        log: entry.combat.log,
        ...(catchupEffects.length > 0 ? { effects: catchupEffects } : {}),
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
    let perkOffered: DomainEvent | undefined;
    if (result.outcome === "victory") {
      const h = hashSeed(`rewards:${entry.combatId}`);
      // Награды данжа выше мировых (issue 6).
      const mult = entry.rewardsMultiplier ?? 1;
      rewards = { gold: (10 + (h % 30)) * mult, experience: (8 + (h % 20)) * mult };
      state.gold += rewards.gold;
      const levelBefore = levelForExperience(state.experience);
      state.experience += rewards.experience;
      // Левел-ап (issue 4): открываем выбор усиления, пока есть невыбранные.
      const levelAfter = levelForExperience(state.experience);
      const options = PERKS.filter((p) => !state.hero.perks.includes(p.id));
      if (levelAfter > levelBefore && options.length > 0) {
        state.hero.pendingPerkChoice = true;
        perkOffered = {
          type: "PerkChoiceOffered",
          worldId: state.worldId,
          playerId: state.playerId,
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
      await this.store.persistSnapshot(state);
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
        occurredAt: new Date().toISOString(),
      },
    ];
    if (perkOffered) events.push(perkOffered);
    return { ok: true, events, deduplicated: false };
  }
}

function sameHex(
  a: { q: number; r: number },
  b: { q: number; r: number },
): boolean {
  return a.q === b.q && a.r === b.r;
}
