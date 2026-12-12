/**
 * Дроп предметов (issue #15): индекс из hashString("item:"+id) равномерно
 * покрывает таблицу — расходники (концы таблицы ITEMS) реально выпадают.
 * Регрессия: hashString(eventId) % len при ~16 событиях small-мира давал
 * остатки 17–19 (зелья) лишь для evt-28+/evt-34+, которых на карте нет.
 */
import { describe, expect, it } from "vitest";
import { ITEMS } from "@hexrealms/game-domain";
import { lootIndex } from "../src/store.js";

describe("lootIndex", () => {
  it("диапазон в пределах таблицы", () => {
    for (let n = 1; n <= 200; n++) {
      const idx = lootIndex(`evt-${n}`);
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThan(ITEMS.length);
    }
  });

  it("зелья достижимы: среди evt-1..evt-20 есть остатки обоих зелий", () => {
    const potions = new Set(
      ITEMS.map((i, n) => (i.slot === "consumable" ? n : -1)).filter((n) => n >= 0),
    );
    const seen = new Set<number>();
    for (let n = 1; n <= 20; n++) seen.add(lootIndex(`evt-${n}`));
    for (const p of potions) {
      expect(seen.has(p), `зелье с индексом ${p} должно выпадать`).toBe(true);
    }
  });

  it("распределение по evt-1..evt-200 покрывает всю таблицу", () => {
    const seen = new Set<number>();
    for (let n = 1; n <= 200; n++) seen.add(lootIndex(`evt-${n}`));
    expect(seen.size).toBe(ITEMS.length);
  });
});
