/**
 * Слой персистентности (issue 11): журнал событий + снапшоты + результаты
 * команд (идемпотентность). Два бэкенда: in-memory (по умолчанию, dev/тесты)
 * и PostgreSQL через Drizzle (DATABASE_URL).
 */
import type { DomainEvent, WorldSize } from "@hexrealms/game-contracts";
import type { Attributes, Combat } from "@hexrealms/game-domain";

export interface SequencedEvent {
  seq: number;
  event: DomainEvent;
}

/** Сериализуемое состояние забега данжа (карта регенерируется из seed). */
export interface DungeonRunSnapshot {
  runId: string;
  eventId: string;
  seed: string;
  playerPosition: { q: number; r: number };
  explored: string[];
  /** Разрешённые события данжа (issue 6); у старых снапшотов нет — пусто. */
  resolvedEvents?: string[] | undefined;
  /** Позиции мобов-патрулей (issue 6): eventId → текущая позиция. */
  mobPositions?: Record<string, { q: number; r: number }> | undefined;
}

/** Персональные данные участника отряда (issue #10). */
export interface MemberSnapshot {
  position: { q: number; r: number };
  gold: number;
  experience: number;
  /** Характеристики опциональны — старые снапшоты (issue #22) без них валидны. */
  hero: {
    perks: string[];
    pendingPerkChoice: boolean;
    attributes?: Attributes;
    attributePoints?: number;
  };
  inventory: {
    items: string[];
    equipment: Partial<
      Record<
        | "weapon"
        | "shield"
        | "helmet"
        | "armor"
        | "hands"
        | "legs"
        | "belt"
        | "amulet"
        | "earrings",
        string | null
      >
    >;
  };
}

/** Состояние кампании (issue #12): прогресс цепочки заданий мира. */
export interface CampaignSnapshot {
  quests: { id: string; type: "hunt" | "collect" | "delve"; target: number; progress: number; done: boolean }[];
  activeIndex: number;
  completed: boolean;
}

/** Снапшот состояния мира. pendingEvents не хранятся — выводятся из карты. */
export interface WorldSnapshot {
  worldId: string;
  playerId: string;
  seed: string;
  size: WorldSize;
  /** Персональные состояния участников (issue #10). Позиция/ресурсы/герой/
   *  инвентарь — у каждого свои; проекция собирается под запросившего. */
  members?: Record<string, MemberSnapshot> | undefined;
  /** Легаси-поля единого героя (до issue #10): используются как фолбэк при
   *  загрузке старых снапшотов, новые снапшоты их не пишут. */
  playerPosition?: { q: number; r: number } | undefined;
  explored: string[];
  resolvedEvents: string[];
  dungeonRun: DungeonRunSnapshot | null;
  gold?: number | undefined;
  experience?: number | undefined;
  /** Участники отряда (issue 24); playerId — владелец (первый элемент). */
  memberIds: string[];
  /** Герой (issue 4); опционально — старые снапшоты без героя валидны. */
  hero?:
    | {
        perks: string[];
        pendingPerkChoice: boolean;
        attributes?: Attributes;
        attributePoints?: number;
      }
    | undefined;
  /** Инвентарь (issue 5); опционально — старые снапшоты валидны. */
  inventory?:
    | {
        items: string[];
        /** Девять слотов (приёмка MVP); старые снапшоты с тремя
         *  нормальны — недостающие слоты заполняются null при загрузке. */
        equipment: Partial<
          Record<
            | "weapon"
            | "shield"
            | "helmet"
            | "armor"
            | "hands"
            | "legs"
            | "belt"
            | "amulet"
            | "earrings",
            string | null
          >
        >;
      }
    | undefined;
  /** Сколько событий журнала уже учтено в снапшоте. */
  eventCount: number;
  /** Аренный мир (issue #8): не показывается в «моих мирах», не считается
   *  домашним для playerWorld/ленты PvP. */
  arena?: boolean | undefined;
  /** Кампания (issue #12): только у миров, созданных с campaign:true. */
  campaign?: CampaignSnapshot | undefined;
}

/**
 * Активный бой (issue 16). Раньше жил только в памяти; теперь сериализуется
 * в персистентность — бой переживает рестарт сервера (состояние из PG
 * поднимается лениво, боевой лог — внутри combat).
 */
export interface CombatSnapshot {
  combatId: string;
  worldId: string;
  playerId: string;
  /** Событие боя, которое бой разрешает при победе (null — данж-враги). */
  eventId: string | null;
  combat: Combat;
  /** Множитель наград (issue 6): данж ×2, мини-босс ×3; по умолчанию 1. */
  rewardsMultiplier?: number | undefined;
  /** PvP-арена (issue #8): бой героев двух игроков, ходы по очереди. */
  pvp?: boolean | undefined;
  /** PvP: playerId участников в порядке акторов ("player", "enemy-1"). */
  pvpPlayers?: string[] | undefined;
  /** PvP (issue #17): исход уже зачислён в рейтинг — не дублировать. */
  ratingRecorded?: boolean | undefined;
}

export interface Persistence {
  appendEvents(worldId: string, events: SequencedEvent[]): void | Promise<void>;
  getEventLog(worldId: string): DomainEvent[] | Promise<DomainEvent[]>;
  saveSnapshot(snapshot: WorldSnapshot): void | Promise<void>;
  getSnapshot(
    worldId: string,
  ): WorldSnapshot | undefined | Promise<WorldSnapshot | undefined>;
  recordCommandResult(
    scopeKey: string,
    commandId: string,
    events: DomainEvent[],
  ): void | Promise<void>;
  getCommandResult(
    scopeKey: string,
    commandId: string,
  ): DomainEvent[] | undefined | Promise<DomainEvent[] | undefined>;
  /** Миры, где игрок — участник отряда (issue 24; для списка «мои миры»). */
  listSnapshotsByMember(
    playerId: string,
  ): WorldSnapshot[] | Promise<WorldSnapshot[]>;
  /** Активный бой: upsert (создание и каждое изменение состояния). */
  saveCombat(entry: CombatSnapshot): void | Promise<void>;
  /** Бой по id; undefined — не найден. */
  getCombat(
    combatId: string,
  ): CombatSnapshot | undefined | Promise<CombatSnapshot | undefined>;
}

/** Для CreateWorld мир ещё не существует — скоуп владельца. */
export function worldScopeKey(playerId: string): string {
  return `player:${playerId}`;
}
