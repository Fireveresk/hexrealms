/**
 * Инвентарь/экипировка (Sprint 2, issue 5): модификаторы предметов
 * применяются в createCombat поверх базы уровня и усилений.
 */
import { describe, expect, it } from "vitest";
import {
  EMPTY_EQUIPMENT,
  EQUIP_SLOTS,
  ITEMS,
  applyEquipment,
  createCombat,
  itemById,
  playerStats,
} from "../src/index.js";

describe("предметы и экипировка (issue 5)", () => {
  it("библиотека: 20 предметов, слоты покрыты, id уникальны", () => {
    expect(ITEMS.length).toBe(20);
    expect(new Set(ITEMS.map((i) => i.id)).size).toBe(20);
    for (const slot of EQUIP_SLOTS) {
      expect(ITEMS.some((i) => i.slot === slot)).toBe(true);
    }
    expect(itemById("rusty-sword")?.name).toBe("Ржавый меч");
    expect(itemById("nope")).toBeUndefined();
    expect(EMPTY_EQUIPMENT).toEqual(
      Object.fromEntries(EQUIP_SLOTS.map((s) => [s, null])),
    );
    // Расходники в экипировку не входят.
    expect(ITEMS.some((i) => i.slot === "consumable")).toBe(true);
  });

  it("applyEquipment: модификаторы суммируются, один предмет на слот", () => {
    const base = playerStats(1);
    const withWeapon = applyEquipment(base, ["rusty-sword"]);
    expect(withWeapon.attack).toBe(base.attack + 2);
    // Два предмета в одном слоте: действует первый.
    const twoWeapons = applyEquipment(base, ["rusty-sword", "fine-sword"]);
    expect(twoWeapons.attack).toBe(base.attack + 2);
    // Несколько слотов суммируются.
    const full = applyEquipment(base, ["fine-sword", "chainmail", "amulet"]);
    expect(full.attack).toBe(base.attack + 4);
    expect(full.defense).toBe(base.defense + 4);
    expect(full.maxHp).toBe(base.maxHp + 10 + 8);
    // Невалидные id игнорируются, вход не мутирует.
    const out = applyEquipment(base, ["nope"]);
    expect(out).toEqual(base);
    expect(base.attack).toBe(playerStats(1).attack);
  });

  it("createCombat учитывает equipmentIds вместе с перками", () => {
    const enemies = [{ name: "Гоблин 1", tier: 1 }];
    const plain = createCombat("s", { id: "player", name: "Герой", level: 1 }, enemies);
    const geared = createCombat(
      "s",
      { id: "player", name: "Герой", level: 1, perkIds: ["berserk"], equipmentIds: ["rusty-sword", "leather-armor"] },
      enemies,
    );
    const p1 = plain.actors.find((a) => a.id === "player")!;
    const p2 = geared.actors.find((a) => a.id === "player")!;
    expect(p2.attack).toBe(p1.attack + 3 + 2); // перк + оружие
    expect(p2.defense).toBe(p1.defense + 2); // броня
    expect(p2.maxHp).toBe(p1.maxHp + 5);
  });
});

describe("describeItemEffects (issue #21: тултипы)", () => {
  it("собирает модификаторы в читаемую строку", async () => {
    const { describeItemEffects, itemById } = await import("../src/items.js");
    expect(describeItemEffects(itemById("chainmail")!)).toBe("+4 защита, +10 здоровье");
    expect(describeItemEffects(itemById("kite-shield")!)).toBe("+4 защита, -1 скорость");
    expect(describeItemEffects(itemById("healing-potion")!)).toBe("лечит 12 HP в бою");
  });
});
