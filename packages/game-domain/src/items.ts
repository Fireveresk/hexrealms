/**
 * Инвентарь и экипировка (Sprint 2, issue 5; расширение приёмки MVP):
 * девять слотов экипировки + расходуемые предметы (зелья).
 * Модификаторы статов применяются в createCombat поверх базы уровня
 * и усилений; зелья применяются командой UseItem в бою.
 */

export const EQUIP_SLOTS = [
  "weapon",
  "shield",
  "helmet",
  "armor",
  "hands",
  "legs",
  "belt",
  "amulet",
  "earrings",
] as const;
export type EquipSlot = (typeof EQUIP_SLOTS)[number];

/** Не-слотовая категория предметов: расходник (зелье). */
export type ItemCategory = EquipSlot | "consumable";

export interface ItemDef {
  id: string;
  name: string;
  /** Слот экипировки или "consumable" для расходников. */
  slot: ItemCategory;
  modifiers: Partial<{
    maxHp: number;
    attack: number;
    defense: number;
    speed: number;
  }>;
  /** Расходник: эффект применения (сейчас — лечение в бою). */
  use?: { heal: number };
}

/** Библиотека MVP-предметов; дроп с сокровищ/сундуков — детерминированный. */
export const ITEMS: ItemDef[] = [
  // Оружие
  { id: "rusty-sword", name: "Ржавый меч", slot: "weapon", modifiers: { attack: 2 } },
  { id: "fine-sword", name: "Хороший меч", slot: "weapon", modifiers: { attack: 4 } },
  // Щит
  { id: "wooden-shield", name: "Дубовый щит", slot: "shield", modifiers: { defense: 2 } },
  { id: "kite-shield", name: "Ромбовидный щит", slot: "shield", modifiers: { defense: 4, speed: -1 } },
  // Шлем
  { id: "leather-cap", name: "Кожаный шлем", slot: "helmet", modifiers: { defense: 1, maxHp: 3 } },
  { id: "steel-helmet", name: "Стальной шлем", slot: "helmet", modifiers: { defense: 2, maxHp: 5 } },
  // Броня (туловище)
  { id: "leather-armor", name: "Кожаная броня", slot: "armor", modifiers: { defense: 2, maxHp: 5 } },
  { id: "chainmail", name: "Кольчуга", slot: "armor", modifiers: { defense: 4, maxHp: 10 } },
  // Руки
  { id: "cloth-gloves", name: "Тканевые перчатки", slot: "hands", modifiers: { attack: 1 } },
  { id: "gauntlets", name: "Латные перчатки", slot: "hands", modifiers: { attack: 2, defense: 1 } },
  // Ноги
  { id: "leather-boots", name: "Кожаные сапоги", slot: "legs", modifiers: { speed: 1 } },
  { id: "greaves", name: "Поножи", slot: "legs", modifiers: { defense: 2, speed: 1 } },
  // Пояс
  { id: "rope-belt", name: "Верёвочный пояс", slot: "belt", modifiers: { maxHp: 4 } },
  { id: "war-belt", name: "Воинский пояс", slot: "belt", modifiers: { maxHp: 8, attack: 1 } },
  // Амулет
  { id: "amulet", name: "Амулет здоровья", slot: "amulet", modifiers: { maxHp: 8 } },
  { id: "wolf-fang", name: "Клык волка", slot: "amulet", modifiers: { attack: 2 } },
  // Серьги
  { id: "lucky-charm", name: "Счастливый талисман", slot: "earrings", modifiers: { speed: 2, attack: 1 } },
  { id: "silver-earrings", name: "Серебряные серьги", slot: "earrings", modifiers: { speed: 2 } },
  // Расходники
  { id: "healing-potion", name: "Лечебное зелье", slot: "consumable", modifiers: {}, use: { heal: 12 } },
  { id: "strong-potion", name: "Крепкое зелье", slot: "consumable", modifiers: {}, use: { heal: 25 } },
];

export function itemById(id: string): ItemDef | undefined {
  return ITEMS.find((i) => i.id === id);
}

/**
 * Человекочитаемое описание эффектов предмета (issue #21: тултипы).
 * "+4 атака, +10 здоровье"; расходник — "лечит 12 HP в бою".
 */
export function describeItemEffects(item: ItemDef): string {
  const parts: string[] = [];
  const m = item.modifiers;
  const push = (label: string, value: number | undefined) => {
    if (value) parts.push(`${value > 0 ? "+" : ""}${value} ${label}`);
  };
  push("атака", m.attack);
  push("защита", m.defense);
  push("здоровье", m.maxHp);
  push("скорость", m.speed);
  if (item.use) parts.push(`лечит ${item.use.heal} HP в бою`);
  return parts.length > 0 ? parts.join(", ") : "без эффектов";
}

export interface EquipmentState {
  weapon: string | null;
  shield: string | null;
  helmet: string | null;
  armor: string | null;
  hands: string | null;
  legs: string | null;
  belt: string | null;
  amulet: string | null;
  earrings: string | null;
}

export const EMPTY_EQUIPMENT: EquipmentState = {
  weapon: null,
  shield: null,
  helmet: null,
  armor: null,
  hands: null,
  legs: null,
  belt: null,
  amulet: null,
  earrings: null,
};

/**
 * Применяет экипировку к статам. Невалидные id и коллизии слотов
 * (предмет вне своего слота, два предмета в одном слоте) игнорируются;
 * расходники к статам не применяются.
 */
export function applyEquipment(
  stats: { maxHp: number; attack: number; defense: number; speed: number },
  itemIds: readonly string[],
): { maxHp: number; attack: number; defense: number; speed: number } {
  const out = { ...stats };
  const seen = new Set<ItemCategory>();
  for (const id of itemIds) {
    const item = itemById(id);
    if (!item || item.slot === "consumable" || seen.has(item.slot)) continue;
    seen.add(item.slot);
    out.maxHp += item.modifiers.maxHp ?? 0;
    out.attack += item.modifiers.attack ?? 0;
    out.defense += item.modifiers.defense ?? 0;
    out.speed += item.modifiers.speed ?? 0;
  }
  return out;
}
