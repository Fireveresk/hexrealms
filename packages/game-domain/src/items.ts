/**
 * Инвентарь и экипировка (Sprint 2, issue 5): предметы со слотами
 * (оружие/броня/аксессуар), модификаторы статов применяются в createCombat
 * поверх базы уровня и усилений.
 */

export const EQUIP_SLOTS = ["weapon", "armor", "accessory"] as const;
export type EquipSlot = (typeof EQUIP_SLOTS)[number];

export interface ItemDef {
  id: string;
  name: string;
  slot: EquipSlot;
  modifiers: Partial<{
    maxHp: number;
    attack: number;
    defense: number;
    speed: number;
  }>;
}

/** Библиотека MVP-предметов; дроп с сокровищ/сундуков — детерминированный. */
export const ITEMS: ItemDef[] = [
  { id: "rusty-sword", name: "Ржавый меч", slot: "weapon", modifiers: { attack: 2 } },
  { id: "fine-sword", name: "Хороший меч", slot: "weapon", modifiers: { attack: 4 } },
  { id: "leather-armor", name: "Кожаная броня", slot: "armor", modifiers: { defense: 2, maxHp: 5 } },
  { id: "chainmail", name: "Кольчуга", slot: "armor", modifiers: { defense: 4, maxHp: 10 } },
  { id: "lucky-charm", name: "Счастливый талисман", slot: "accessory", modifiers: { speed: 2, attack: 1 } },
  { id: "amulet", name: "Амулет здоровья", slot: "accessory", modifiers: { maxHp: 8 } },
];

export function itemById(id: string): ItemDef | undefined {
  return ITEMS.find((i) => i.id === id);
}

export interface EquipmentState {
  weapon: string | null;
  armor: string | null;
  accessory: string | null;
}

export const EMPTY_EQUIPMENT: EquipmentState = {
  weapon: null,
  armor: null,
  accessory: null,
};

/**
 * Применяет экипировку к статам. Невалидные id и коллизии слотов
 * (предмет вне своего слота, два предмета в одном слоте) игнорируются.
 */
export function applyEquipment(
  stats: { maxHp: number; attack: number; defense: number; speed: number },
  itemIds: readonly string[],
): { maxHp: number; attack: number; defense: number; speed: number } {
  const out = { ...stats };
  const seen = new Set<EquipSlot>();
  for (const id of itemIds) {
    const item = itemById(id);
    if (!item || seen.has(item.slot)) continue;
    seen.add(item.slot);
    out.maxHp += item.modifiers.maxHp ?? 0;
    out.attack += item.modifiers.attack ?? 0;
    out.defense += item.modifiers.defense ?? 0;
    out.speed += item.modifiers.speed ?? 0;
  }
  return out;
}
