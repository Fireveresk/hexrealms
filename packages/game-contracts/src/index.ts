/**
 * @hexrealms/game-contracts
 *
 * Единый источник протокола между клиентом и сервером.
 * ВАЖНО: пакет — лист дерева зависимостей. Он не импортирует домен, сервер
 * или клиент. Любая несовместимая правка схем — бамп PROTOCOL_VERSION.
 *
 * Статус: v0, эволюционирует в Sprint 1.
 */
import { z } from "zod";

/** Версия протокола. Инкрементируется при несовместимых изменениях схем. */
export const PROTOCOL_VERSION = 1;

// ---------------------------------------------------------------------------
// Примитивы
// ---------------------------------------------------------------------------

export const AxialCoordSchema = z
  .object({ q: z.number().int(), r: z.number().int() })
  .strict();
export type AxialCoord = z.infer<typeof AxialCoordSchema>;

export const HexKeySchema = z.string().regex(/^-?\d+,-?\d+$/);
export type HexKey = z.infer<typeof HexKeySchema>;

// ---------------------------------------------------------------------------
// Мир (генерируется сервером детерминированно; клиент получает только проекции)
// ---------------------------------------------------------------------------

export const WorldSizeSchema = z.enum(["small", "medium", "large"]);
export type WorldSize = z.infer<typeof WorldSizeSchema>;

export const TerrainSchema = z.enum([
  "plains",
  "forest",
  "water",
  "mountain",
  "desert",
]);
export type Terrain = z.infer<typeof TerrainSchema>;

/** Состояние тумана войны для конкретного гекса у конкретного игрока. */
export const FogStateSchema = z.enum(["unknown", "explored", "visible"]);
export type FogState = z.infer<typeof FogStateSchema>;

export const WorldEventKindSchema = z.enum([
  "treasure",
  "chest",
  "battle",
  "cave",
  "dungeon",
  "quest",
]);
export type WorldEventKind = z.infer<typeof WorldEventKindSchema>;

// ---------------------------------------------------------------------------
// Команды (клиент → сервер). Сервер валидирует и либо принимает, либо отклоняет.
// ---------------------------------------------------------------------------

export const CreateWorldCommandSchema = z
  .object({
    type: z.literal("CreateWorld"),
    commandId: z.string().uuid().optional(),
    seed: z.string().min(1).max(128),
    size: WorldSizeSchema,
    /** Режим кампании (issue #12): мир с цепочкой заданий. */
    campaign: z.boolean().optional(),
  })
  .strict();
export type CreateWorldCommand = z.infer<typeof CreateWorldCommandSchema>;

export const MoveToCommandSchema = z
  .object({
    type: z.literal("MoveTo"),
    commandId: z.string().uuid().optional(),
    worldId: z.string().uuid(),
    to: AxialCoordSchema,
  })
  .strict();
export type MoveToCommand = z.infer<typeof MoveToCommandSchema>;

export const ResolveEventCommandSchema = z
  .object({
    type: z.literal("ResolveEvent"),
    commandId: z.string().uuid().optional(),
    worldId: z.string().uuid(),
    eventId: z.string().min(1),
  })
  .strict();
export type ResolveEventCommand = z.infer<typeof ResolveEventCommandSchema>;

export const EnterDungeonCommandSchema = z
  .object({
    type: z.literal("EnterDungeon"),
    commandId: z.string().uuid().optional(),
    worldId: z.string().uuid(),
    eventId: z.string().min(1),
  })
  .strict();
export type EnterDungeonCommand = z.infer<typeof EnterDungeonCommandSchema>;

export const ExitDungeonCommandSchema = z
  .object({
    type: z.literal("ExitDungeon"),
    commandId: z.string().uuid().optional(),
    dungeonRunId: z.string().uuid(),
  })
  .strict();
export type ExitDungeonCommand = z.infer<typeof ExitDungeonCommandSchema>;

export const SubmitCombatActionCommandSchema = z
  .object({
    type: z.literal("SubmitCombatAction"),
    commandId: z.string().uuid().optional(),
    combatId: z.string().uuid(),
    action: z.object({
      kind: z.enum(["attack", "ability", "retreat"]),
      abilityId: z.string().optional(),
      targetId: z.string().optional(),
    }),
  })
  .strict();
export type SubmitCombatActionCommand = z.infer<typeof SubmitCombatActionCommandSchema>;

/** Кооп (Sprint 2, issue 24): владелец приглашает игрока в отряд мира. */
export const InviteToPartyCommandSchema = z
  .object({
    type: z.literal("InviteToParty"),
    commandId: z.string().uuid().optional(),
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
  })
  .strict();
export type InviteToPartyCommand = z.infer<typeof InviteToPartyCommandSchema>;

/** Левел-ап (issue 4): выбрать усиление из предложенных. */
export const ChoosePerkCommandSchema = z
  .object({
    type: z.literal("ChoosePerk"),
    commandId: z.string().uuid().optional(),
    worldId: z.string().uuid(),
    perkId: z.string().min(1),
  })
  .strict();
export type ChoosePerkCommand = z.infer<typeof ChoosePerkCommandSchema>;

/** Вложить очко характеристики (issue #22): очки даёт каждый левел-ап. */
export const RaiseAttributeCommandSchema = z
  .object({
    type: z.literal("RaiseAttribute"),
    commandId: z.string().uuid().optional(),
    worldId: z.string().uuid(),
    attribute: z.enum(["str", "agi", "con", "will"]),
  })
  .strict();
export type RaiseAttributeCommand = z.infer<typeof RaiseAttributeCommandSchema>;

/** Экипировать предмет (issue 5): itemId — из инвентаря мира. */
export const EquipItemCommandSchema = z
  .object({
    type: z.literal("EquipItem"),
    commandId: z.string().uuid().optional(),
    worldId: z.string().uuid(),
    itemId: z.string().min(1),
  })
  .strict();
export type EquipItemCommand = z.infer<typeof EquipItemCommandSchema>;

/** Снять экипированный предмет обратно в инвентарь (правка приёмки MVP). */
export const UnequipItemCommandSchema = z
  .object({
    type: z.literal("UnequipItem"),
    commandId: z.string().uuid().optional(),
    worldId: z.string().uuid(),
    itemId: z.string().min(1),
  })
  .strict();
export type UnequipItemCommand = z.infer<typeof UnequipItemCommandSchema>;

/** Применить расходник (приёмка MVP): сейчас — зелье лечения в бою. */
export const UseItemCommandSchema = z
  .object({
    type: z.literal("UseItem"),
    commandId: z.string().uuid().optional(),
    worldId: z.string().uuid(),
    itemId: z.string().min(1),
  })
  .strict();
export type UseItemCommand = z.infer<typeof UseItemCommandSchema>;

/** Встать в очередь арены (issue #8): дружеский PvP 1v1 по уровню. */
export const JoinArenaCommandSchema = z
  .object({
    type: z.literal("JoinArena"),
    commandId: z.string().uuid().optional(),
    /** Нет пары за 15 с — клиент повторит с ботом-спаррингом. */
    allowBot: z.boolean().optional(),
  })
  .strict();
export type JoinArenaCommand = z.infer<typeof JoinArenaCommandSchema>;

/** Покинуть очередь арены (issue #8). */
export const LeaveArenaCommandSchema = z
  .object({
    type: z.literal("LeaveArena"),
    commandId: z.string().uuid().optional(),
  })
  .strict();
export type LeaveArenaCommand = z.infer<typeof LeaveArenaCommandSchema>;

export const CommandSchema = z.discriminatedUnion("type", [
  CreateWorldCommandSchema,
  MoveToCommandSchema,
  ResolveEventCommandSchema,
  EnterDungeonCommandSchema,
  ExitDungeonCommandSchema,
  SubmitCombatActionCommandSchema,
  InviteToPartyCommandSchema,
  ChoosePerkCommandSchema,
  RaiseAttributeCommandSchema,
  EquipItemCommandSchema,
  UnequipItemCommandSchema,
  UseItemCommandSchema,
  JoinArenaCommandSchema,
  LeaveArenaCommandSchema,
]);
export type Command = z.infer<typeof CommandSchema>;

// ---------------------------------------------------------------------------
// События домена (сервер → журнал событий / проекции для клиента)
// ---------------------------------------------------------------------------

export const WorldCreatedEventSchema = z
  .object({
    type: z.literal("WorldCreated"),
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
    seed: z.string(),
    size: WorldSizeSchema,
    worldGenVersion: z.number().int(),
    /** Мир создан как кампания (issue #12) — реплей строит цепочку заданий. */
    campaign: z.boolean().optional(),
    occurredAt: z.string(),
  })
  .strict();
export type WorldCreatedEvent = z.infer<typeof WorldCreatedEventSchema>;

export const HexEnteredEventSchema = z
  .object({
    type: z.literal("HexEntered"),
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
    q: z.number().int(),
    r: z.number().int(),
    occurredAt: z.string(),
  })
  .strict();
export type HexEnteredEvent = z.infer<typeof HexEnteredEventSchema>;

export const EventResolvedEventSchema = z
  .object({
    type: z.literal("EventResolved"),
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
    eventId: z.string(),
    outcome: z.object({
      summary: z.string(),
      rewards: z
        .object({
          gold: z.number().int().nonnegative(),
          experience: z.number().int().nonnegative(),
        })
        .strict(),
    }),
    occurredAt: z.string(),
  })
  .strict();
export type EventResolvedEvent = z.infer<typeof EventResolvedEventSchema>;

export const DungeonEnteredEventSchema = z
  .object({
    type: z.literal("DungeonEntered"),
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
    eventId: z.string(),
    dungeonRunId: z.string().uuid(),
    occurredAt: z.string(),
  })
  .strict();
export type DungeonEnteredEvent = z.infer<typeof DungeonEnteredEventSchema>;

export const DungeonExitedEventSchema = z
  .object({
    type: z.literal("DungeonExited"),
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
    dungeonRunId: z.string().uuid(),
    occurredAt: z.string(),
  })
  .strict();
export type DungeonExitedEvent = z.infer<typeof DungeonExitedEventSchema>;

/** Машина состояний боя — порядок состояний из мастер-спецификации. */
export const CombatStateSchema = z.enum([
  "created",
  "round_started",
  "actor_turn",
  "action_resolved",
  "round_end",
  "victory",
  "defeat",
  "retreat",
]);
export type CombatState = z.infer<typeof CombatStateSchema>;

export const CombatActionResolvedEventSchema = z
  .object({
    type: z.literal("CombatActionResolved"),
    combatId: z.string().uuid(),
    state: CombatStateSchema,
    actorId: z.string(),
    log: z.array(z.string()),
    rewards: z
      .object({
        gold: z.number().int().nonnegative(),
        experience: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    // Структурированные эффекты действия (GH #1): анимации/звук без
    // парсинга строк лога. Прямой урон + тики яда внутри хода.
    effects: z
      .array(
        z
          .object({
            kind: z.literal("damage"),
            sourceId: z.string(),
            targetId: z.string(),
            amount: z.number().int().nonnegative(),
            killed: z.boolean(),
            abilityId: z.string().optional(),
            poison: z.boolean().optional(),
          })
          .strict(),
      )
      .optional(),
    // Рейтинговый PvP (issue #17): новые рейтинги сторон поединка —
    // клиент показывает дельту каждому участнику.
    pvpResult: z
      .object({
        winnerPlayerId: z.string(),
        loserPlayerId: z.string(),
        winnerRating: z.number().int(),
        loserRating: z.number().int(),
      })
      .strict()
      .optional(),
    // Штраф за смерть (issue #24): потери золота и опыта при поражении —
    // панель исхода показывает, что именно потерял герой.
    deathPenalty: z
      .object({
        gold: z.number().int().nonnegative(),
        experience: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    occurredAt: z.string(),
  })
  .strict();
export type CombatActionResolvedEvent = z.infer<typeof CombatActionResolvedEventSchema>;

// ---------------------------------------------------------------------------
// Бой (issue 16): проекция и событие старта
// ---------------------------------------------------------------------------

/** Умение бойца в проекции боя (issue 19): готовность считает сервер. */
export const CombatAbilityViewSchema = z
  .object({
    abilityId: z.string(),
    name: z.string(),
    cooldownRounds: z.number().int().positive(),
    /** Сколько раундов осталось до готовности (0 — умение доступно). */
    remainingRounds: z.number().int().nonnegative(),
  })
  .strict();
export type CombatAbilityView = z.infer<typeof CombatAbilityViewSchema>;

export const CombatActorViewSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    side: z.enum(["player", "enemy"]),
    hp: z.number().int(),
    maxHp: z.number().int(),
    abilities: z.array(CombatAbilityViewSchema),
  })
  .strict();
export type CombatActorView = z.infer<typeof CombatActorViewSchema>;

export const CombatViewSchema = z
  .object({
    combatId: z.string().uuid(),
    worldId: z.string().uuid(),
    state: CombatStateSchema,
    round: z.number().int().positive(),
    actors: z.array(CombatActorViewSchema),
    currentActorId: z.string().nullable(),
    log: z.array(z.string()),
    /** PvP-арена (issue #8): бой за героев двух игроков. */
    pvp: z.boolean().optional(),
    /** Актор запрашивающего игрока в PvP ("player" или "enemy-1"). */
    youActorId: z.string().optional(),
  })
  .strict();
export type CombatView = z.infer<typeof CombatViewSchema>;

export const CombatStartedEventSchema = z
  .object({
    type: z.literal("CombatStarted"),
    combatId: z.string().uuid(),
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
    state: CombatStateSchema,
    round: z.number().int().positive(),
    actors: z.array(CombatActorViewSchema),
    occurredAt: z.string(),
  })
  .strict();
export type CombatStartedEvent = z.infer<typeof CombatStartedEventSchema>;

/** Игрок вступил в отряд мира (issue 24). memberIds в WorldView — из проекции. */
export const PartyMemberAddedEventSchema = z
  .object({
    type: z.literal("PartyMemberAdded"),
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
    memberId: z.string().uuid(),
    occurredAt: z.string(),
  })
  .strict();
export type PartyMemberAddedEvent = z.infer<typeof PartyMemberAddedEventSchema>;

/** Предложение усилений при левел-апе (issue 4): варианты — из справочника домена. */
export const PerkChoiceOfferedEventSchema = z
  .object({
    type: z.literal("PerkChoiceOffered"),
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
    level: z.number().int().min(2),
    options: z
      .array(
        z.object({
          id: z.string().min(1),
          name: z.string().min(1),
          description: z.string().min(1),
        }),
      )
      .min(2),
    occurredAt: z.string(),
  })
  .strict();
export type PerkChoiceOfferedEvent = z.infer<typeof PerkChoiceOfferedEventSchema>;

/** Усиление выбрано и применено (issue 4). */
export const PerkChosenEventSchema = z
  .object({
    type: z.literal("PerkChosen"),
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
    perkId: z.string().min(1),
    occurredAt: z.string(),
  })
  .strict();
export type PerkChosenEvent = z.infer<typeof PerkChosenEventSchema>;

/** Очко характеристики вложено (issue #22). */
export const AttributeRaisedEventSchema = z
  .object({
    type: z.literal("AttributeRaised"),
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
    attribute: z.enum(["str", "agi", "con", "will"]),
    occurredAt: z.string(),
  })
  .strict();
export type AttributeRaisedEvent = z.infer<typeof AttributeRaisedEventSchema>;

/** Предмет получен (issue 5): дроп с сокровищ/сундуков, детерминированный. */
export const ItemGainedEventSchema = z
  .object({
    type: z.literal("ItemGained"),
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
    itemId: z.string().min(1),
    occurredAt: z.string(),
  })
  .strict();
export type ItemGainedEvent = z.infer<typeof ItemGainedEventSchema>;

/** Предмет экипирован (issue 5): занимает свой слот, замещая прежний. */
export const ItemEquippedEventSchema = z
  .object({
    type: z.literal("ItemEquipped"),
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
    itemId: z.string().min(1),
    slot: z.enum([
      "weapon",
      "shield",
      "helmet",
      "armor",
      "hands",
      "legs",
      "belt",
      "amulet",
      "earrings",
    ]),
    occurredAt: z.string(),
  })
  .strict();
export type ItemEquippedEvent = z.infer<typeof ItemEquippedEventSchema>;

/** Предмет снят со слота (правка приёмки MVP): слот освобождается. */
export const ItemUnequippedEventSchema = z
  .object({
    type: z.literal("ItemUnequipped"),
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
    slot: z.enum([
      "weapon",
      "shield",
      "helmet",
      "armor",
      "hands",
      "legs",
      "belt",
      "amulet",
      "earrings",
    ]),
    occurredAt: z.string(),
  })
  .strict();
export type ItemUnequippedEvent = z.infer<typeof ItemUnequippedEventSchema>;

/** Расходник применён в бою (приёмка MVP): зелье лечит игрока и тратится. */
export const ItemUsedEventSchema = z
  .object({
    type: z.literal("ItemUsed"),
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
    combatId: z.string().uuid(),
    itemId: z.string().min(1),
    heal: z.number().int().min(0),
    occurredAt: z.string(),
  })
  .strict();
export type ItemUsedEvent = z.infer<typeof ItemUsedEventSchema>;

/** Подбор на арене (issue #8): queued=true — в очереди; иначе пара найдена
 *  (opponentName) либо поиск отменён (opponentName=null, queued=false). */
export const ArenaMatchedEventSchema = z
  .object({
    type: z.literal("ArenaMatched"),
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
    queued: z.boolean(),
    opponentName: z.string().nullable(),
    combatId: z.string().uuid().optional(),
    occurredAt: z.string(),
  })
  .strict();
export type ArenaMatchedEvent = z.infer<typeof ArenaMatchedEventSchema>;

// ---------------------------------------------------------------------------
// Кампания (issue #12): события прогресса цепочки заданий
// ---------------------------------------------------------------------------

/** Прогресс активного задания кампании (issue #12). */
export const QuestProgressedEventSchema = z
  .object({
    type: z.literal("QuestProgressed"),
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
    questIndex: z.number().int().nonnegative(),
    questId: z.string(),
    questType: z.enum(["hunt", "collect", "delve"]),
    progress: z.number().int().nonnegative(),
    target: z.number().int().positive(),
    occurredAt: z.string(),
  })
  .strict();
export type QuestProgressedEvent = z.infer<typeof QuestProgressedEventSchema>;

/** Задание кампании выполнено; награда — актёру, продвинувшему прогресс. */
export const QuestCompletedEventSchema = z
  .object({
    type: z.literal("QuestCompleted"),
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
    questIndex: z.number().int().nonnegative(),
    questId: z.string(),
    questType: z.enum(["hunt", "collect", "delve"]),
    reward: z.object({ gold: z.number().int(), experience: z.number().int() }),
    occurredAt: z.string(),
  })
  .strict();
export type QuestCompletedEvent = z.infer<typeof QuestCompletedEventSchema>;

/** Вся цепочка заданий пройдена (issue #12). */
export const CampaignCompletedEventSchema = z
  .object({
    type: z.literal("CampaignCompleted"),
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
    reward: z.object({ gold: z.number().int(), experience: z.number().int() }),
    occurredAt: z.string(),
  })
  .strict();
export type CampaignCompletedEvent = z.infer<typeof CampaignCompletedEventSchema>;

export const DomainEventSchema = z.discriminatedUnion("type", [
  WorldCreatedEventSchema,
  HexEnteredEventSchema,
  EventResolvedEventSchema,
  DungeonEnteredEventSchema,
  DungeonExitedEventSchema,
  CombatStartedEventSchema,
  CombatActionResolvedEventSchema,
  PartyMemberAddedEventSchema,
  PerkChoiceOfferedEventSchema,
  PerkChosenEventSchema,
  AttributeRaisedEventSchema,
  ItemGainedEventSchema,
  ItemEquippedEventSchema,
  ItemUnequippedEventSchema,
  ItemUsedEventSchema,
  ArenaMatchedEventSchema,
  QuestProgressedEventSchema,
  QuestCompletedEventSchema,
  CampaignCompletedEventSchema,
]);
export type DomainEvent = z.infer<typeof DomainEventSchema>;

// ---------------------------------------------------------------------------
// Проекции (что сервер отдаёт клиенту)
// ---------------------------------------------------------------------------

/**
 * Проекция гекса из тумана войны. Сервер НИКОГДА не отправляет содержимое
 * гексов со статусом unknown; содержимое событий — только для visible.
 */
export const HexViewSchema = z
  .object({
    q: z.number().int(),
    r: z.number().int(),
    fog: FogStateSchema,
    terrain: TerrainSchema.optional(),
    /** Проходимость гекса (issue 18: подсветка доступных ходов). */
    passable: z.boolean(),
    event: z
      .object({
        id: z.string(),
        kind: WorldEventKindSchema,
        /** Сколько врагов в бою (колода спрайтов на карте, приёмка MVP). */
        enemies: z.number().int().min(1).optional(),
        /** Типы врагов (issue #16): имена из theme.enemyNames в порядке
         *  боя — клиент рисует модельку каждого врага, а не общий тир. */
        enemyTypes: z.array(z.string().min(1)).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type HexView = z.infer<typeof HexViewSchema>;

export const WorldViewSchema = z
  .object({
    worldId: z.string().uuid(),
    playerId: z.string().uuid(),
    size: WorldSizeSchema,
    playerPosition: AxialCoordSchema,
    hexes: z.array(HexViewSchema),
    /** Ресурсы героя для HUD (issue 17). */
    gold: z.number().int().nonnegative(),
    experience: z.number().int().nonnegative(),
    /** Активный забег данжа (issue 15); клиент восстанавливает кнопку
     * портала после reload. null — игрок в мире. */
    dungeonRunId: z.string().uuid().nullable(),
    /** Участники отряда (issue 24): владелец первым. */
    memberIds: z.array(z.string().uuid()),
    /** Позиции отряда на карте (issue #10): каждый участник ходит сам,
     * клиент рисует чужих героев по их позициям. Только в мире (не в данже). */
    party: z
      .array(
        z.object({
          playerId: z.string().uuid(),
          q: z.number().int(),
          r: z.number().int(),
        }),
      )
      .optional(),
    /** Герой и прогрессия (issue 4): выбранные усиления и ожидающий выбор;
     *  характеристики и невложенные очки (issue #22). */
    hero: z.object({
      perks: z.array(z.string()),
      pendingPerkChoice: z.boolean(),
      attributes: z.object({
        str: z.number().int(),
        agi: z.number().int(),
        con: z.number().int(),
        will: z.number().int(),
      }),
      attributePoints: z.number().int(),
    }),
    /** Инвентарь (issue 5; расширение приёмки): предметы мира и экипировка
     *  по девяти слотам; расходники живут в items и применяются UseItem. */
    inventory: z.object({
      items: z.array(z.string()),
      equipment: z.object({
        weapon: z.string().nullable(),
        shield: z.string().nullable(),
        helmet: z.string().nullable(),
        armor: z.string().nullable(),
        hands: z.string().nullable(),
        legs: z.string().nullable(),
        belt: z.string().nullable(),
        amulet: z.string().nullable(),
        earrings: z.string().nullable(),
      }),
    }),
    /** Кампания (issue #12): трекер цепочки заданий для HUD. Только у
     *  миров, созданных с campaign:true. */
    campaign: z
      .object({
        completed: z.boolean(),
        total: z.number().int(),
        /** Сколько заданий выполнено. */
        done: z.number().int(),
        active: z
          .object({
            index: z.number().int(),
            questId: z.string(),
            type: z.enum(["hunt", "collect", "delve"]),
            title: z.string(),
            description: z.string(),
            progress: z.number().int().nonnegative(),
            target: z.number().int().positive(),
          })
          .strict()
          .nullable(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type WorldView = z.infer<typeof WorldViewSchema>;

// ---------------------------------------------------------------------------
// Ошибки
// ---------------------------------------------------------------------------

export const CommandRejectionSchema = z
  .object({
    code: z.enum([
      "invalid_command",
      "not_adjacent",
      "impassable_terrain",
      "not_your_turn",
      "invalid_state_transition",
      "event_not_found",
      "out_of_range",
      "combat_not_found",
      "unknown_ability",
      "target_not_found",
      "not_owner",
      "already_member",
      "no_pending_perk",
      "invalid_perk",
      "no_attribute_points",
      "item_not_found",
      "item_not_equipped",
      "unauthorized",
    ]),
    message: z.string(),
  })
  .strict();
export type CommandRejection = z.infer<typeof CommandRejectionSchema>;
