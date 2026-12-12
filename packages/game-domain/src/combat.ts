/**
 * Пошаговый PvE-бой (issue 16) — чистый домен.
 * Машина состояний из мастер-спецификации:
 * created → round_started → actor_turn → action_resolved → round_end → …
 * → victory | defeat | retreat.
 * Детерминизм: вся случайность — через Rng от (seed, actionCount).
 */
import { Rng, hashSeed } from "./rng.js";
import { applyPerks, applyAttributes, effectChanceMultiplier, type Attributes } from "./hero.js";
import { applyEquipment } from "./items.js";

export type CombatPhase =
  | "created"
  | "round_started"
  | "actor_turn"
  | "action_resolved"
  | "round_end"
  | "victory"
  | "defeat"
  | "retreat";

export interface StatusEffect {
  kind: "poison";
  remainingRounds: number;
  power: number;
}

export interface Combatant {
  id: string;
  name: string;
  side: "player" | "enemy";
  hp: number;
  maxHp: number;
  attack: number;
  defense: number;
  speed: number;
  abilities: string[];
  /** abilityId → раунд последнего применения. */
  cooldowns: Record<string, number>;
  /** Монстры 2+ тира отравляют при ударе. */
  poisonOnHit: boolean;
  statusEffects: StatusEffect[];
  /** Воля героя (issue #22): сопротивление наложению эффектов. */
  will?: number;
}

export interface Combat {
  phase: CombatPhase;
  round: number;
  actors: Combatant[];
  turnOrder: string[];
  turnIndex: number;
  log: string[];
  seed: number;
  actionCount: number;
  /** PvP-арена (issue #8): оба бойца — герои игроков, ходы строго по очереди. */
  pvp?: boolean;
}

export type CombatAction =
  | { kind: "attack"; targetId?: string }
  | { kind: "ability"; abilityId: string; targetId?: string }
  | { kind: "retreat" };

export type CombatErrorCode = "not_your_turn" | "invalid_state_transition" | "unknown_ability" | "target_not_found";

/**
 * Структурированный эффект действия (фаза 3, GH #1/#6): анимации и звук
 * боя не должны парсить строки лога. Накапливается движком за одно
 * действие (прямой урон + тики яда на границе раунда внутри хода).
 */
export interface CombatEffect {
  kind: "damage";
  /** Кто нанёс (для яда — сам отравленный). */
  sourceId: string;
  targetId: string;
  amount: number;
  /** Цель убита этим ударом (hp стал 0). */
  killed: boolean;
  abilityId?: string | undefined;
  /** Урон от яда (тик статус-эффекта, не удар). */
  poison?: boolean | undefined;
}

export type CombatResult =
  | {
      ok: true;
      combat: Combat;
      outcome: "continues" | "victory" | "defeat" | "retreat";
      effects: CombatEffect[];
    }
  | { ok: false; code: CombatErrorCode; message: string };

// --- Прогрессия персонажа и монстры (минимум для PvE MVP) ---

export function levelForExperience(experience: number): number {
  return 1 + Math.floor(experience / 100);
}

export function playerStats(level: number, perkIds: readonly string[] = []): {
  maxHp: number; attack: number; defense: number; speed: number;
} {
  const base = {
    maxHp: 20 + 6 * (level - 1),
    attack: 5 + 2 * (level - 1),
    defense: level,
    speed: 5 + level,
  };
  return perkIds.length > 0 ? applyPerks(base, perkIds) : base;
}

export function enemyStats(tier: 1 | 2 | 3): {
  maxHp: number; attack: number; defense: number; speed: number;
} {
  return {
    maxHp: 8 + tier * 7,
    attack: 3 + tier * 2,
    defense: tier,
    speed: 3 + tier,
  };
}

/**
 * Сложность мирового боя: растёт с расстоянием от спавна (баланс, issue #12 —
 * иначе стартовый герой без лута проигрывает первому же бою, а первое задание
 * кампании — охота). Детерминирована сидом: сервер и проекция «колоды»
 * врагов на карте считают одинаково. Данжи передают расстояние по карте
 * данжа; мини-босса сервер поднимает тир отдельно.
 * 0–6: один враг строго I тира (зона обучения — гарантия, без росписи
 * в +1 тир: враг II тира убивает героя 1 уровня); 7–10: I–II; 11+: II–III.
 */
export function battleDifficulty(
  seed: string,
  distance: number,
): { count: number; tiers: (1 | 2 | 3)[] } {
  const h = hashSeed(seed);
  const count = distance <= 6 ? 1 : 1 + (h % 2);
  // Роспись тиров только вдали от спавна.
  const base = distance <= 6 ? 1 : distance <= 10 ? 1 : 2;
  const wobble = distance <= 6 ? 0 : 1;
  const rng = new Rng(h);
  const tiers = Array.from({ length: count }, () => {
    const t = Math.max(1, Math.min(3, base + rng.int(0, wobble)));
    return t as 1 | 2 | 3;
  });
  return { count, tiers };
}

export interface PlayerInput {
  id: string;
  name: string;
  level: number;
  perkIds?: string[];
  /** Экипированные предметы (issue 5): модификаторы поверх базы и перков. */
  equipmentIds?: string[];
  /** Распределённые очки характеристик (issue #22). */
  attributes?: Attributes;
}
export interface EnemyInput {
  name: string;
  tier: 1 | 2 | 3;
  /** PvP (issue #8): кастомные статы героя-оппонента вместо monster-таблицы. */
  stats?: { maxHp: number; attack: number; defense: number; speed: number };
  /** PvP: умения оппонента (по умолчанию у монстров пусто). */
  abilities?: string[];
}

/** POWER_STRIKE: множитель урона и перезарядка в раундах. */
export const POWER_STRIKE = { abilityId: "power_strike", multiplier: 1.6, cooldownRounds: 3 };
const POISON = { chance: 0.35, power: 2, rounds: 3 };

export function createCombat(
  seed: string,
  player: PlayerInput,
  enemies: EnemyInput[],
  opts: { pvp?: boolean } = {},
): Combat {
  // Порядок применения: база уровня → перки → характеристики (issue #22) →
  // экипировка. Все плоские модификаторы, порядок между собой не важен.
  const base0 = playerStats(player.level, player.perkIds ?? []);
  const base = player.attributes ? applyAttributes(base0, player.attributes) : base0;
  const p = player.equipmentIds?.length ? applyEquipment(base, player.equipmentIds) : base;
  const will = player.attributes?.will ?? 0;
  const playerCombatant: Combatant = {
    id: "player",
    name: player.name,
    side: "player",
    hp: p.maxHp,
    maxHp: p.maxHp,
    attack: p.attack,
    defense: p.defense,
    speed: p.speed,
    abilities: [POWER_STRIKE.abilityId],
    cooldowns: {},
    poisonOnHit: false,
    statusEffects: [],
    will,
  };
  const enemyCombatants: Combatant[] = enemies.map((e, i) => {
    const s = e.stats ?? enemyStats(e.tier);
    return {
      id: `enemy-${i + 1}`,
      name: e.name,
      side: "enemy",
      hp: s.maxHp,
      maxHp: s.maxHp,
      attack: s.attack,
      defense: s.defense,
      speed: s.speed,
      abilities: e.abilities ? [...e.abilities] : [],
      cooldowns: {},
      poisonOnHit: e.tier >= 2 && !e.stats,
      statusEffects: [],
    };
  });

  const actors = [playerCombatant, ...enemyCombatants];
  // Инициатива: скорость по убыванию, при равенстве — id по возрастанию.
  const turnOrder = actors
    .map((a) => a.id)
    .sort((a, b) => {
      const sa = actors.find((x) => x.id === a)!.speed;
      const sb = actors.find((x) => x.id === b)!.speed;
      return sb - sa || (a < b ? -1 : 1);
    });

  const combat: Combat = {
    phase: "created",
    round: 1,
    actors,
    turnOrder,
    turnIndex: 0,
    log: [
      `Бой начался: ${playerCombatant.name} против ${enemyCombatants.map((e) => e.name).join(", ")}`,
      `Инициатива: ${turnOrder.join(" → ")}`,
    ],
    seed: hashSeed(seed),
    actionCount: 0,
    ...(opts.pvp ? { pvp: true } : {}),
  };
  combat.phase = "round_started";
  combat.phase = "actor_turn";
  return combat;
}

export function currentActor(combat: Combat): Combatant | null {
  if (isTerminal(combat.phase)) return null;
  const id = combat.turnOrder[combat.turnIndex];
  return combat.actors.find((a) => a.id === id) ?? null;
}

export function isTerminal(phase: CombatPhase): boolean {
  return phase === "victory" || phase === "defeat" || phase === "retreat" || phase === "created";
}

function livingEnemies(combat: Combat): Combatant[] {
  return combat.actors.filter((a) => a.side === "enemy" && a.hp > 0);
}
function livingPlayers(combat: Combat): Combatant[] {
  return combat.actors.filter((a) => a.side === "player" && a.hp > 0);
}

function pushLog(combat: Combat, line: string): void {
  combat.log.push(`[раунд ${combat.round}] ${line}`);
}

export function submitAction(combat: Combat, actorId: string, action: CombatAction): CombatResult {
  if (isTerminal(combat.phase)) {
    return { ok: false, code: "invalid_state_transition", message: `бой завершён (${combat.phase})` };
  }
  const actor = currentActor(combat);
  if (!actor || actor.id !== actorId) {
    return { ok: false, code: "not_your_turn", message: "сейчас ход другого бойца" };
  }

  // Копия для чистоты: движок не мутирует входной объект.
  const next: Combat = structuredClone(combat);
  next.actionCount += 1;
  const rng = new Rng(next.seed + next.actionCount);
  next.phase = "actor_turn";
  const effects: CombatEffect[] = [];

  // --- Действие ---
  if (action.kind === "retreat") {
    // Монстры не отступают; в PvP (issue #8) отступить может любой герой.
    if (actor.side !== "player" && !combat.pvp) {
      return { ok: false, code: "invalid_state_transition", message: "монстры не отступают" };
    }
    next.phase = "retreat";
    pushLog(next, `${actor.name} отступает из боя`);
    return { ok: true, combat: next, outcome: "retreat", effects };
  }

  // Цель по умолчанию: ближайший по HP живой противник противоположной стороны.
  const opponents =
    actor.side === "player" ? livingEnemies(next) : livingPlayers(next);
  const targetId =
    action.targetId ?? opponents.sort((a, b) => a.hp - b.hp)[0]?.id;
  const target = next.actors.find((a) => a.id === targetId && a.hp > 0);
  if (!target) {
    return { ok: false, code: "target_not_found", message: "цель не найдена" };
  }

  let multiplier = 1;
  if (action.kind === "ability") {
    if (action.abilityId !== POWER_STRIKE.abilityId || !actor.abilities.includes(action.abilityId)) {
      return { ok: false, code: "unknown_ability", message: `умение ${action.abilityId} недоступно` };
    }
    const lastRound = actor.cooldowns[POWER_STRIKE.abilityId] ?? -Infinity;
    if (next.round - lastRound < POWER_STRIKE.cooldownRounds) {
      return {
        ok: false,
        code: "invalid_state_transition",
        message: `умение ${action.abilityId} перезаряжается`,
      };
    }
    const self = next.actors.find((a) => a.id === actorId)!;
    self.cooldowns[POWER_STRIKE.abilityId] = next.round;
    multiplier = POWER_STRIKE.multiplier;
    pushLog(next, `${actor.name} применяет Мощный удар по ${target.name}`);
  }

  const base = actor.attack * multiplier + rng.int(0, 2);
  const damage = Math.max(1, Math.floor(base - target.defense / 2));
  const t = next.actors.find((a) => a.id === target.id)!;
  t.hp = Math.max(0, t.hp - damage);
  effects.push({
    kind: "damage",
    sourceId: actor.id,
    targetId: target.id,
    amount: damage,
    killed: t.hp === 0,
    ...(action.kind === "ability" ? { abilityId: action.abilityId } : {}),
  });
  pushLog(
    next,
    `${actor.name} бьёт ${target.name}: ${damage} урона (${Math.max(0, t.hp)}/${t.maxHp} HP)`,
  );

  // Отравление монстрами 2+ тира. Воля цели (issue #22) снижает шанс
  // наложения (один draw rng — детерминизм сохранён).
  const poisonChance = POISON.chance * effectChanceMultiplier(t.will ?? 0);
  if (actor.poisonOnHit && t.hp > 0 && rng.next() < poisonChance) {
    const already = t.statusEffects.find((s) => s.kind === "poison");
    if (already) {
      already.remainingRounds = POISON.rounds;
    } else {
      t.statusEffects.push({ kind: "poison", remainingRounds: POISON.rounds, power: POISON.power });
    }
    pushLog(next, `${target.name} отравлен (${POISON.rounds} раундов)`);
  } else if (actor.poisonOnHit && t.hp > 0 && (t.will ?? 0) > 0) {
    pushLog(next, `${target.name} сопротивляется яду`);
  }

  // --- Исходы ---
  const enemiesAlive = livingEnemies(next).length;
  const playersAlive = livingPlayers(next).length;
  if (enemiesAlive === 0) {
    next.phase = "victory";
    pushLog(next, "Победа! Все враги повержены");
    return { ok: true, combat: next, outcome: "victory", effects };
  }

  advanceTurn(next, rng, effects);
  const after = livingPlayers(next).length;
  if (after === 0) {
    next.phase = "defeat";
    pushLog(next, "Поражение…");
    return { ok: true, combat: next, outcome: "defeat", effects };
  }
  return { ok: true, combat: next, outcome: "continues", effects };
}

/** Переход хода: пропуск павших, на круге — тики яда и новый раунд. */
function advanceTurn(combat: Combat, rng: Rng, effects: CombatEffect[]): void {
  combat.phase = "action_resolved";
  let guard = 0;
  do {
    combat.turnIndex = (combat.turnIndex + 1) % combat.turnOrder.length;
    if (combat.turnIndex === 0) {
      combat.phase = "round_end";
      tickStatusEffects(combat, effects);
      combat.round += 1;
      combat.phase = "round_started";
    }
    guard++;
  } while (
    guard <= combat.turnOrder.length &&
    (combat.actors.find((a) => a.id === combat.turnOrder[combat.turnIndex])?.hp ?? 0) <= 0
  );
  combat.phase = "actor_turn";
  void rng;
}

function tickStatusEffects(combat: Combat, effects: CombatEffect[]): void {
  for (const actor of combat.actors) {
    for (const effect of actor.statusEffects) {
      if (effect.kind === "poison" && actor.hp > 0) {
        actor.hp = Math.max(0, actor.hp - effect.power);
        effects.push({
          kind: "damage",
          sourceId: actor.id,
          targetId: actor.id,
          amount: effect.power,
          killed: actor.hp === 0,
          poison: true,
        });
        pushLog(combat, `${actor.name} получает ${effect.power} урона от яда`);
      }
      effect.remainingRounds -= 1;
    }
    actor.statusEffects = actor.statusEffects.filter((e) => e.remainingRounds > 0);
  }
}
