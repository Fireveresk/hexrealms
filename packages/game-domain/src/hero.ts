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
