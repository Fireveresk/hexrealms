/**
 * Герой и прогрессия (Sprint 2, issue 4): таблица уровней, усиления.
 * Усиление выбирается при левел-апе (1 за уровень), хранится в снапшоте
 * мира и применяется к createCombat через playerStats.
 */

/** Усиление героя: плоские модификаторы к базовым статам уровня. */
export interface Perk {
  id: string;
  name: string;
  description: string;
  modifiers: Partial<{
    maxHp: number;
    attack: number;
    defense: number;
    speed: number;
  }>;
}

export const PERKS: Perk[] = [
  { id: "berserk", name: "Берсерк", description: "+3 к атаке", modifiers: { attack: 3 } },
  { id: "toughness", name: "Выносливость", description: "+15 к макс. HP", modifiers: { maxHp: 15 } },
  { id: "bulwark", name: "Бастион", description: "+2 к защите", modifiers: { defense: 2 } },
  { id: "swiftness", name: "Стремительность", description: "+2 к скорости", modifiers: { speed: 2 } },
];

export function perkById(id: string): Perk | undefined {
  return PERKS.find((p) => p.id === id);
}

// ---------------------------------------------------------------------------
// Характеристики героя (issue #22): без классов — свободное распределение
// очков за уровень поверх базы уровня и перков.
// ---------------------------------------------------------------------------

/** Распределённые очки характеристик. */
export interface Attributes {
  str: number;
  agi: number;
  con: number;
  will: number;
}

export const EMPTY_ATTRIBUTES: Attributes = { str: 0, agi: 0, con: 0, will: 0 };

/** Сколько очков характеристик даёт каждый новый уровень. */
export const ATTRIBUTE_POINTS_PER_LEVEL = 3;

export const ATTRIBUTE_DEFS: ReadonlyArray<{
  key: keyof Attributes;
  name: string;
  description: string;
}> = [
  { key: "str", name: "Сила", description: "+1 к атаке за очко" },
  { key: "agi", name: "Ловкость", description: "+1 к скорости (инициатива) за очко" },
  { key: "con", name: "Телосложение", description: "+2 к макс. HP за очко" },
  { key: "will", name: "Воля", description: "−10% шанса отравления за очко (до −50%)" },
];

/** Влияние распределённых очков на боевые статы. */
export function applyAttributes(stats: HeroStats, attrs: Attributes): HeroStats {
  return {
    maxHp: stats.maxHp + attrs.con * 2,
    attack: stats.attack + attrs.str,
    defense: stats.defense,
    speed: stats.speed + attrs.agi,
  };
}

/** Множитель шанса наложения эффекта после сопротивления воли (минимум 0.5×). */
export function effectChanceMultiplier(will: number): number {
  return Math.max(0.5, 1 - will * 0.1);
}

export interface HeroStats {
  maxHp: number;
  attack: number;
  defense: number;
  speed: number;
}

/** Применяет выбранные усиления к базовым статам. Неизвестные id игнорируются. */
export function applyPerks(stats: HeroStats, perkIds: readonly string[]): HeroStats {
  const out = { ...stats };
  for (const id of perkIds) {
    const perk = perkById(id);
    if (!perk) continue;
    out.maxHp += perk.modifiers.maxHp ?? 0;
    out.attack += perk.modifiers.attack ?? 0;
    out.defense += perk.modifiers.defense ?? 0;
    out.speed += perk.modifiers.speed ?? 0;
  }
  return out;
}
