/**
 * Хранилище миров (issues 11–13): кэш живых состояний поверх слоя
 * персистентности. Журнал событий + снапшоты; карта регенерируется из seed.
 * - createWorld(playerId, …) — мир принадлежит игроку (issue 10).
 * - Ленивое восстановление: первое обращение к миру подгружает снапшот
 *   и доматывает события журнала (критерий MVP «resume»).
 */
import { randomUUID } from "node:crypto";
import {
  CAMPAIGN_FINAL_REWARD,
  WORLD_GEN_VERSION,
  battleDifficulty,
  generateCampaign,
  generateWorld,
  hashSeed,
  hexDistance,
  hexKey,
  hexesWithin,
  EMPTY_ATTRIBUTES,
  questDescription,
  questReward,
  questTitle,
  type Attributes,
  type CampaignQuestType,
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
import {
  MemoryPersistence,
  type MemberSnapshot,
  type Persistence,
  type WorldSnapshot,
} from "./persistence/index.js";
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

/** Прогресс задания кампании (issue #12). */
export interface CampaignQuestState {
  id: string;
  type: CampaignQuestType;
  target: number;
  progress: number;
  done: boolean;
}

/** Состояние кампании мира (issue #12): цепочка общая на мир, награды —
 *  актёру, продвинувшему прогресс. */
export interface CampaignState {
  quests: CampaignQuestState[];
  activeIndex: number;
  completed: boolean;
}

function initCampaign(seed: string): CampaignState {
  return {
    quests: generateCampaign(seed).quests.map((q) => ({
      ...q,
      progress: 0,
      done: false,
    })),
    activeIndex: 0,
    completed: false,
  };
}

/** Персональное состояние участника отряда (issue #10): позиция, ресурсы,
 *  герой и инвентарь — у каждого игрока в мире свои. */
export interface MemberState {
  position: { q: number; r: number };
  gold: number;
  experience: number;
  /** Герой (issue 4): выбранные усиления + флаг ожидающего выбора;
   *  характеристики и невложенные очки (issue #22). */
  hero: {
    perks: string[];
    pendingPerkChoice: boolean;
    attributes: Attributes;
    attributePoints: number;
  };
  /** Инвентарь (issue 5): предметы (id из библиотеки домена) и экипировка. */
  inventory: {
    items: string[];
    equipment: EquipmentState;
  };
}

/**
 * Данные участника мира: автоматически заводит дефолтную запись (спавн,
 * пустой инвентарь) для новых членов отряда (issue #10).
 */
export function memberOf(state: WorldState, playerId: string): MemberState {
  let m = state.members[playerId];
  if (!m) {
    m = {
      position: { ...state.map.spawn },
      gold: 0,
      experience: 0,
      hero: {
        perks: [],
        pendingPerkChoice: false,
        attributes: { ...EMPTY_ATTRIBUTES },
        attributePoints: 0,
      },
      inventory: { items: [], equipment: { ...EMPTY_EQUIPMENT } },
    };
    state.members[playerId] = m;
  }
  return m;
}

export interface WorldState {
  worldId: string;
  /** Владелец мира (создатель); только он приглашает в отряд. */
  playerId: string;
  /** Участники отряда (issue 24); playerId — первый. */
  memberIds: string[];
  seed: string;
  size: WorldSize;
  map: WorldMap;
  /** Персональные состояния участников (issue #10); ключ — playerId. */
  members: Record<string, MemberState>;
  pendingEvents: Map<string, WorldEventKind>;
  resolvedEvents: Set<string>;
  explored: Set<string>;
  dungeonRun: DungeonRunState | null;
  /** Кампания (issue #12): null — обычный мир. */
  campaign: CampaignState | null;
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
      const exp = snap.members?.[playerId]?.experience ?? snap.experience ?? 0;
      if (!best || exp > best.experience) {
        best = { experience: exp, worldId: snap.worldId };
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
      members: restoreMembers(snap, map),
      campaign: snap.campaign
        ? {
            quests: snap.campaign.quests.map((q) => ({ ...q })),
            activeIndex: snap.campaign.activeIndex,
            completed: snap.campaign.completed,
          }
        : null,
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
        stripNestedDungeons(map);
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
    };
    // Каждый заявленный участник отряда имеет персональную запись (issue #10).
    for (const id of state.memberIds) memberOf(state, id);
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
    opts: { campaign?: boolean } = {},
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
      members: {},
      pendingEvents: new Map(map.events.map((e) => [e.id, e.kind])),
      resolvedEvents: new Set(),
      explored: new Set(),
      dungeonRun: null,
      campaign: opts.campaign === true ? initCampaign(seed) : null,
    };
    memberOf(state, playerId).position = { ...map.spawn };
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
      ...(opts.campaign === true ? { campaign: true } : {}),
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
    const members: Record<string, MemberSnapshot> = {};
    for (const [id, m] of Object.entries(state.members)) {
      members[id] = {
        position: { ...m.position },
        gold: m.gold,
        experience: m.experience,
        hero: {
          perks: [...m.hero.perks],
          pendingPerkChoice: m.hero.pendingPerkChoice,
          attributes: { ...m.hero.attributes },
          attributePoints: m.hero.attributePoints,
        },
        inventory: {
          items: [...m.inventory.items],
          equipment: { ...m.inventory.equipment },
        },
      };
    }
    return {
      worldId: state.worldId,
      playerId: state.playerId,
      seed: state.seed,
      size: state.size,
      members,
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
      memberIds: [...state.memberIds],
      ...(state.arena ? { arena: true } : {}),
      ...(state.campaign
        ? {
            campaign: {
              quests: state.campaign.quests.map((q) => ({ ...q })),
              activeIndex: state.campaign.activeIndex,
              completed: state.campaign.completed,
            },
          }
        : {}),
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

  /** Респаун на спавне (issue #23): в данже позиция общая (playerPosition
   *  забега) — без этого герой «застревал» на гексе гибели; в мире —
   *  персональная позиция участника. Обзор вокруг спавна обновляется. */
  async respawnPlayer(state: WorldState, actorId: string): Promise<void> {
    if (state.dungeonRun) {
      state.dungeonRun.playerPosition = { ...state.dungeonRun.map.spawn };
      this.exploreAround(
        state.dungeonRun.map,
        state.dungeonRun.playerPosition,
        state.dungeonRun.explored,
      );
    } else {
      memberOf(state, actorId).position = { ...state.map.spawn };
      this.exploreAround(state.map, memberOf(state, actorId).position, state.explored);
    }
    await this.saveSnapshot(state);
  }

  /** Переместить игрока (валидация — в commands.ts). В данже позиция
   *  общая (забег совместный), в мире — персональная (issue #10). */
  async movePlayer(state: WorldState, actorId: string, q: number, r: number): Promise<void> {
    if (state.dungeonRun) {
      state.dungeonRun.playerPosition = { q, r };
      this.exploreAround(
        state.dungeonRun.map,
        state.dungeonRun.playerPosition,
        state.dungeonRun.explored,
      );
    } else {
      memberOf(state, actorId).position = { q, r };
      this.exploreAround(state.map, memberOf(state, actorId).position, state.explored);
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

  async resolveEvent(state: WorldState, actorId: string, eventId: string): Promise<void> {
    const kind = state.pendingEvents.get(eventId)!;
    state.pendingEvents.delete(eventId);
    state.resolvedEvents.add(eventId);
    // Детерминированные награды: из id события.
    const h = hashString(eventId);
    const gold = 5 + (h % 20);
    const experience = 3 + (h % 12);
    const m = memberOf(state, actorId);
    m.gold += gold;
    m.experience += experience;
    await this.emit(state.worldId, {
      type: "EventResolved",
      worldId: state.worldId,
      playerId: actorId,
      eventId,
      outcome: {
        summary: `Событие "${kind}" разрешено`,
        rewards: { gold, experience },
      },
      occurredAt: new Date().toISOString(),
    });
    // Дроп предмета (issue 5): сокровища и сундуки дают экипировку.
    // Issue #15: индекс из hashString(eventId) % 20 — у small-мира событий
    // всего ~16 (id «evt-N»), остатки 17–19 (зелья) почти не выпадают.
    // Отдельный префикс «item:» равномерно размазывает остатки.
    if (kind === "treasure" || kind === "chest") {
      const item = ITEMS[lootIndex(eventId)]!;
      if (!memberOf(state, actorId).inventory.items.includes(item.id)) {
        await this.grantItem(state, actorId, item.id);
      }
      // Кампания (issue #12): сокровища/сундуки мира считаются в «сбор».
      for (const e of this.progressCampaign(state, actorId, "collect")) {
        await this.emit(state.worldId, e);
      }
    }
    await this.saveSnapshot(state);
  }

  /**
   * Прогресс кампании (issue #12): активирует задание активного типа, начисляет
   * награды актёру. События НЕ эмитит — вызывающая сторона решает, куда они
   * идут (в журнал мира через emit либо напрямую в ответ команды, как боевая
   * награда). Снапшот сохраняет вызывающая сторона.
   */
  progressCampaign(
    state: WorldState,
    actorId: string,
    type: CampaignQuestType,
  ): DomainEvent[] {
    const campaign = state.campaign;
    if (!campaign || campaign.completed) return [];
    const quest = campaign.quests[campaign.activeIndex];
    if (!quest || quest.done || quest.type !== type) return [];
    quest.progress++;
    const ts = new Date().toISOString();
    const events: DomainEvent[] = [
      {
        type: "QuestProgressed",
        worldId: state.worldId,
        playerId: actorId,
        questIndex: campaign.activeIndex,
        questId: quest.id,
        questType: quest.type,
        progress: quest.progress,
        target: quest.target,
        occurredAt: ts,
      },
    ];
    if (quest.progress < quest.target) return events;
    quest.done = true;
    const index = campaign.activeIndex;
    const reward = questReward(index);
    const m = memberOf(state, actorId);
    m.gold += reward.gold;
    m.experience += reward.experience;
    events.push({
      type: "QuestCompleted",
      worldId: state.worldId,
      playerId: actorId,
      questIndex: index,
      questId: quest.id,
      questType: quest.type,
      reward,
      occurredAt: ts,
    });
    campaign.activeIndex++;
    if (campaign.activeIndex >= campaign.quests.length) {
      campaign.completed = true;
      m.gold += CAMPAIGN_FINAL_REWARD.gold;
      m.experience += CAMPAIGN_FINAL_REWARD.experience;
      events.push({
        type: "CampaignCompleted",
        worldId: state.worldId,
        playerId: actorId,
        reward: CAMPAIGN_FINAL_REWARD,
        occurredAt: ts,
      });
    }
    return events;
  }

  /** Добавить участника отряда (issue 24); эмитит PartyMemberAdded.
   *  Issue #10: у новичка заводится персональная запись (спавн, пустой инвентарь). */
  async addPartyMember(state: WorldState, memberId: string): Promise<void> {
    if (!state.memberIds.includes(memberId)) state.memberIds.push(memberId);
    memberOf(state, memberId);
    await this.emit(state.worldId, {
      type: "PartyMemberAdded",
      worldId: state.worldId,
      playerId: state.playerId,
      memberId,
      occurredAt: new Date().toISOString(),
    });
    await this.saveSnapshot(state);
  }

  /** Выбрать усиление (issue 4); эмитит PerkChosen и сохраняет снапшот.
   *  Issue #10: перки персональны — выбор уходит в запись актора. */
  async choosePerk(state: WorldState, actorId: string, perkId: string): Promise<void> {
    const hero = memberOf(state, actorId).hero;
    if (!hero.perks.includes(perkId)) hero.perks.push(perkId);
    hero.pendingPerkChoice = false;
    await this.emit(state.worldId, {
      type: "PerkChosen",
      worldId: state.worldId,
      playerId: actorId,
      perkId,
      occurredAt: new Date().toISOString(),
    });
    await this.saveSnapshot(state);
  }

  /** Вложить очко характеристики (issue #22); эмитит AttributeRaised. */
  async raiseAttribute(
    state: WorldState,
    actorId: string,
    attribute: keyof Attributes,
  ): Promise<void> {
    const hero = memberOf(state, actorId).hero;
    hero.attributes[attribute] += 1;
    hero.attributePoints = Math.max(0, hero.attributePoints - 1);
    await this.emit(state.worldId, {
      type: "AttributeRaised",
      worldId: state.worldId,
      playerId: actorId,
      attribute,
      occurredAt: new Date().toISOString(),
    });
    await this.saveSnapshot(state);
  }

  /**
   * Разрешить событие данжа (issue 6): лут/сундук у ног в данже.
   * Награды выше мировых; treasure/chest дают предмет.
   */
  async resolveDungeonEvent(state: WorldState, actorId: string, eventId: string): Promise<void> {
    const run = state.dungeonRun!;
    const node = run.map.events.find((e) => e.id === eventId);
    if (!node || run.resolvedEvents.has(eventId)) {
      throw new Error(`событие данжа ${eventId} не найдено или разрешено`);
    }
    run.resolvedEvents.add(eventId);
    const h = hashString(`dungeon:${eventId}`);
    const gold = 10 + (h % 25);
    const experience = 6 + (h % 15);
    const dm = memberOf(state, actorId);
    dm.gold += gold;
    dm.experience += experience;
    await this.emit(state.worldId, {
      type: "EventResolved",
      worldId: state.worldId,
      playerId: actorId,
      eventId,
      outcome: {
        summary: `Данж: событие "${node.kind}" разрешено`,
        rewards: { gold, experience },
      },
      occurredAt: new Date().toISOString(),
    });
    if (node.kind === "treasure" || node.kind === "chest") {
      const item = ITEMS[lootIndex(eventId)]!;
      if (!memberOf(state, actorId).inventory.items.includes(item.id)) {
        await this.grantItem(state, actorId, item.id);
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

  /** Дать предмет (issue 5); эмитит ItemGained. Issue #10: инвентарь персонален. */
  async grantItem(state: WorldState, actorId: string, itemId: string): Promise<void> {
    const items = memberOf(state, actorId).inventory.items;
    if (!items.includes(itemId)) items.push(itemId);
    await this.emit(state.worldId, {
      type: "ItemGained",
      worldId: state.worldId,
      playerId: actorId,
      itemId,
      occurredAt: new Date().toISOString(),
    });
    await this.saveSnapshot(state);
  }

  /** Экипировать предмет (issue 5); эмитит ItemEquipped. Issue #10: персонально. */
  async equipItem(state: WorldState, actorId: string, itemId: string, slot: EquipSlot): Promise<void> {
    memberOf(state, actorId).inventory.equipment[slot] = itemId;
    await this.emit(state.worldId, {
      type: "ItemEquipped",
      worldId: state.worldId,
      playerId: actorId,
      itemId,
      slot,
      occurredAt: new Date().toISOString(),
    });
    await this.saveSnapshot(state);
  }

  /** Снять предмет со слота (правка приёмки MVP); эмитит ItemUnequipped. */
  async unequipItem(state: WorldState, actorId: string, slot: EquipSlot): Promise<void> {
    // Важно: null, а не delete — клиентская Zod-схема требует все 9 ключей,
    // удалённый ключ роняет WorldViewSchema.parse и экран зависает.
    memberOf(state, actorId).inventory.equipment[slot] = null;
    await this.emit(state.worldId, {
      type: "ItemUnequipped",
      worldId: state.worldId,
      playerId: actorId,
      slot,
      occurredAt: new Date().toISOString(),
    });
    await this.saveSnapshot(state);
  }

  /** Применить расходник в бою (приёмка MVP): лечит игрока, тратит предмет. */
  async useConsumable(
    state: WorldState,
    actorId: string,
    entry: CombatEntry,
    itemId: string,
    heal: number,
  ): Promise<void> {
    const player = entry.combat.actors.find((a) => a.id === "player");
    if (!player) throw new Error("игрок не найден в бою");
    player.hp = Math.min(player.maxHp, player.hp + heal);
    const items = memberOf(state, actorId).inventory.items;
    memberOf(state, actorId).inventory.items = items.filter((i) => i !== itemId);
    await this.saveCombatEntry(entry);
    await this.emit(state.worldId, {
      type: "ItemUsed",
      worldId: state.worldId,
      playerId: actorId,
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
  async enterDungeon(state: WorldState, actorId: string, eventId: string): Promise<string> {
    const runId = randomUUID();
    const seed = `dungeon:${state.worldId}:${eventId}`;
    state.dungeonRun = createDungeonRun(runId, eventId, seed, this.exploreAround.bind(this));
    await this.emit(state.worldId, {
      type: "DungeonEntered",
      worldId: state.worldId,
      playerId: actorId,
      eventId,
      dungeonRunId: runId,
      occurredAt: new Date().toISOString(),
    });
    await this.saveSnapshot(state);
    return runId;
  }

  async exitDungeon(state: WorldState, actorId?: string): Promise<void> {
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
    // Кампания (issue #12): успешный выход из данжа — прогресс «глубин».
    for (const e of this.progressCampaign(state, actorId ?? state.playerId, "delve")) {
      await this.emit(state.worldId, e);
    }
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
      members: {},
      pendingEvents: new Map(map.events.map((e) => [e.id, e.kind])),
      resolvedEvents: new Set(),
      explored: new Set(),
      dungeonRun: null,
      campaign: created.campaign === true ? initCampaign(created.seed) : null,
    };
    memberOf(state, state.playerId).position = { ...map.spawn };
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

/**
 * Вложенные двери данжа не поддерживаем (issue #18): дверь внутри данжа
 * недостижима (EnterDungeon отклоняется при активном забеге), а при входе
 * затирала бы текущий забег. Фильтр идёт ПОСЛЕ генерации: rng-последовательность
 * и id событий не меняются, снапшоты старых забегов остаются валидными.
 */
function stripNestedDungeons(map: WorldMap): void {
  map.events = map.events.filter((e) => e.kind !== "dungeon");
}

/** Сборка состояния забега данжа: карта, обзор, моб-позиции (issue 6). */
function createDungeonRun(
  runId: string,
  eventId: string,
  seed: string,
  explore: (map: WorldMap, position: { q: number; r: number }, explored: Set<string>) => void,
): DungeonRunState {
  const map = generateWorld(seed, { radius: DUNGEON_RADIUS });
  stripNestedDungeons(map);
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
      memberOf(state, event.playerId).position = { q: event.q, r: event.r };
      for (const h of hexesWithin({ q: event.q, r: event.r }, VISIBLE_RADIUS)) {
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
      {
        const m = memberOf(state, event.playerId);
        m.gold += event.outcome.rewards.gold;
        m.experience += event.outcome.rewards.experience;
      }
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
      // Issue #10: у новичка сразу персональная запись (спавн, пустой инвентарь).
      memberOf(state, event.memberId);
      break;
    case "PerkChosen": {
      const hero = memberOf(state, event.playerId).hero;
      if (!hero.perks.includes(event.perkId)) {
        hero.perks.push(event.perkId);
      }
      hero.pendingPerkChoice = false;
      break;
    }
    case "AttributeRaised": {
      const hero = memberOf(state, event.playerId).hero;
      hero.attributes[event.attribute] += 1;
      hero.attributePoints = Math.max(0, hero.attributePoints - 1);
      break;
    }
    case "ItemGained": {
      const items = memberOf(state, event.playerId).inventory.items;
      if (!items.includes(event.itemId)) {
        items.push(event.itemId);
      }
      break;
    }
    case "ItemEquipped":
      memberOf(state, event.playerId).inventory.equipment[event.slot] = event.itemId;
      break;
    case "ItemUnequipped":
      memberOf(state, event.playerId).inventory.equipment[event.slot] = null;
      break;
    case "ItemUsed": {
      const m = memberOf(state, event.playerId);
      m.inventory.items = m.inventory.items.filter((i) => i !== event.itemId);
      break;
    }
    // Кампания (issue #12): реплей прогресса цепочки заданий.
    case "QuestProgressed": {
      const c = state.campaign;
      const q = c?.quests[event.questIndex];
      if (c && q && !q.done) {
        q.progress = Math.max(q.progress, event.progress);
      }
      break;
    }
    case "QuestCompleted": {
      const c = state.campaign;
      const q = c?.quests[event.questIndex];
      if (c && q && !q.done) {
        q.done = true;
        q.progress = q.target;
        c.activeIndex = Math.max(c.activeIndex, event.questIndex + 1);
        const m = memberOf(state, event.playerId);
        m.gold += event.reward.gold;
        m.experience += event.reward.experience;
      }
      break;
    }
    case "CampaignCompleted": {
      const c = state.campaign;
      if (c && !c.completed) {
        c.completed = true;
        const m = memberOf(state, event.playerId);
        m.gold += event.reward.gold;
        m.experience += event.reward.experience;
      }
      break;
    }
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
 * Индекс дропа предмета из события (issue #15). Отдельный префикс «item:»
 * нужен, потому что чистый hashString(eventId) % ITEMS.length при ~16
 * событиях small-мира (id «evt-1»…«evt-16») не покрывает все остатки —
 * расходники (концы таблицы) почти не выпадали.
 */
export function lootIndex(eventId: string): number {
  return hashString(`item:${eventId}`) % ITEMS.length;
}

/**
 * Контент для проекции: имена врагов из активного пака (issue #16).
 * Без него типы врагов не заполняются — клиент рисует старый тир-фолбэк.
 */
export interface ViewContent {
  enemyNames: string[];
}

/**
 * Проекция мира для клиента: сервер отдаёт ТОЛЬКО explored/visible гексы.
 * В активном данже проецируется карта данжа (issue 15).
 */
export function buildWorldView(
  state: WorldState,
  forPlayerId?: string,
  content?: ViewContent,
): WorldView {
  const run = state.dungeonRun;
  const map = run ? run.map : state.map;
  // Issue #10: позиция и прогрессия — персональные: проекция собирается под
  // запросившего игрока (фолбэк — владелец мира).
  const who = forPlayerId ?? state.playerId;
  const me = memberOf(state, who);
  const position = run ? run.playerPosition : me.position;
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
          : `battle:${state.seed}:${eventId}`;
        // Число врагов — от расстояния до спавна, детерминизм как в
        // commands.startBattle (battleDifficulty).
        const map = run ? run.map : state.map;
        const diff = battleDifficulty(seedStr, hexDistance(map.spawn, tile));
        view.event.enemies = diff.count;
        // Типы врагов (issue #16): та же формула, что в commands.startBattle
        // — моделька на карте совпадает с реальным составом боя.
        if (content && content.enemyNames.length > 0) {
          const h = hashSeed(seedStr);
          const names = content.enemyNames;
          view.event.enemyTypes = Array.from(
            { length: diff.count },
            (_, i) => names[(h >>> (i * 4)) % names.length]!,
          );
        }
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
    gold: me.gold,
    experience: me.experience,
    dungeonRunId: run ? run.runId : null,
    memberIds: [...state.memberIds],
    // Позиции отряда в мире: клиент рисует чужих героев (issue #10).
    ...(!run
      ? {
          party: state.memberIds
            .filter((id) => id !== who)
            .map((id) => {
              const pos = memberOf(state, id).position;
              return { playerId: id, q: pos.q, r: pos.r };
            }),
        }
      : {}),
    // Кампания (issue #12): трекер заданий для HUD.
    ...(state.campaign
      ? {
          campaign: {
            completed: state.campaign.completed,
            total: state.campaign.quests.length,
            done: state.campaign.quests.filter((q) => q.done).length,
            active: (() => {
              const q = state.campaign.quests[state.campaign.activeIndex];
              if (!q || q.done) return null;
              return {
                index: state.campaign.activeIndex,
                questId: q.id,
                type: q.type,
                title: questTitle(q.type),
                description: questDescription(q.type, q.target),
                progress: q.progress,
                target: q.target,
              };
            })(),
          },
        }
      : {}),
    hero: {
      perks: [...me.hero.perks],
      pendingPerkChoice: me.hero.pendingPerkChoice,
      attributes: { ...me.hero.attributes },
      attributePoints: me.hero.attributePoints,
    },
    inventory: {
      items: [...me.inventory.items],
      equipment: { ...me.inventory.equipment },
    },
  };
}

/** Загрузка персональных записей участников из снапшота (issue #10);
 *  легаси-снапшоты (единый герой владельца) мигрируются на лету. */
function restoreMembers(snap: WorldSnapshot, map: WorldMap): Record<string, MemberState> {
  const out: Record<string, MemberState> = {};
  if (snap.members) {
    for (const [id, m] of Object.entries(snap.members)) {
      out[id] = {
        position: { ...m.position },
        gold: m.gold,
        experience: m.experience,
        hero: {
          perks: [...m.hero.perks],
          pendingPerkChoice: m.hero.pendingPerkChoice,
          // Старые записи без характеристик (issue #22) — дефолт на лету.
          attributes: m.hero.attributes ? { ...m.hero.attributes } : { ...EMPTY_ATTRIBUTES },
          attributePoints: m.hero.attributePoints ?? 0,
        },
        inventory: {
          items: [...m.inventory.items],
          // Старые записи (три слота) — недостающие слоты null.
          equipment: { ...EMPTY_EQUIPMENT, ...m.inventory.equipment },
        },
      };
    }
    return out;
  }
  out[snap.playerId] = {
    position: snap.playerPosition ? { ...snap.playerPosition } : { ...map.spawn },
    gold: snap.gold ?? 0,
    experience: snap.experience ?? 0,
    hero: snap.hero
      ? {
          perks: [...snap.hero.perks],
          pendingPerkChoice: snap.hero.pendingPerkChoice,
          attributes: snap.hero.attributes ? { ...snap.hero.attributes } : { ...EMPTY_ATTRIBUTES },
          attributePoints: snap.hero.attributePoints ?? 0,
        }
      : {
          perks: [],
          pendingPerkChoice: false,
          attributes: { ...EMPTY_ATTRIBUTES },
          attributePoints: 0,
        },
    inventory: snap.inventory
      ? {
          items: [...snap.inventory.items],
          equipment: { ...EMPTY_EQUIPMENT, ...snap.inventory.equipment },
        }
      : { items: [], equipment: { ...EMPTY_EQUIPMENT } },
  };
  return out;
}
