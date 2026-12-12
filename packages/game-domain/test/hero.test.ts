/**
 * Герой и прогрессия (Sprint 2, issue 4): усиления модифицируют статы,
 * createCombat учитывает выбранные усиления.
 */
import { describe, expect, it } from "vitest";
import {
  ATTRIBUTE_DEFS,
  ATTRIBUTE_POINTS_PER_LEVEL,
  PERKS,
  applyAttributes,
  applyPerks,
  createCombat,
  effectChanceMultiplier,
  levelForExperience,
  perkById,
  playerStats,
} from "../src/index.js";

describe("усиления (issue 4)", () => {
  it("справочник: 4 усиления с уникальными id", () => {
    expect(PERKS.length).toBe(4);
    expect(new Set(PERKS.map((p) => p.id)).size).toBe(4);
    expect(perkById("berserk")?.name).toBe("Берсерк");
    expect(perkById("nope")).toBeUndefined();
  });

  it("playerStats без усилений — база; с усилениями — модифицированные статы", () => {
    const base = playerStats(3);
    const withPerks = playerStats(3, ["berserk", "toughness"]);
    expect(withPerks.attack).toBe(base.attack + 3);
    expect(withPerks.maxHp).toBe(base.maxHp + 15);
    expect(withPerks.defense).toBe(base.defense);
    // Порядок не важен; дубли суммируются (сервер их не допускает — стр. 422).
    expect(playerStats(1, ["berserk", "berserk"]).attack).toBe(playerStats(1, ["berserk"]).attack + 3);
  });

  it("applyPerks: неизвестные id игнорируются, не мутирует вход", () => {
    const base = playerStats(2);
    const out = applyPerks(base, ["bulwark", "unknown"]);
    expect(out.defense).toBe(base.defense + 2);
    expect(base.defense).toBe(playerStats(2).defense);
  });

  it("createCombat учитывает perkIds игрока", () => {
    const plain = createCombat("s1", { id: "player", name: "Герой", level: 2 }, [
      { name: "Гоблин 1", tier: 1 },
    ]);
    const perked = createCombat("s1", { id: "player", name: "Герой", level: 2, perkIds: ["toughness"] }, [
      { name: "Гоблин 1", tier: 1 },
    ]);
    const plainPlayer = plain.actors.find((a) => a.id === "player")!;
    const perkedPlayer = perked.actors.find((a) => a.id === "player")!;
    expect(perkedPlayer.maxHp).toBe(plainPlayer.maxHp + 15);
    // Тир врагов не затронут.
    expect(perked.actors.find((a) => a.side === "enemy")!.maxHp).toBe(
      plain.actors.find((a) => a.side === "enemy")!.maxHp,
    );
  });

  it("таблица уровней: 100 XP за уровень (совместимость с levelForExperience)", () => {
    expect(levelForExperience(0)).toBe(1);
    expect(levelForExperience(99)).toBe(1);
    expect(levelForExperience(100)).toBe(2);
    expect(levelForExperience(250)).toBe(3);
  });
});

describe("характеристики (issue #22)", () => {
  it("справочник: 4 характеристики с уникальными ключами", () => {
    expect(ATTRIBUTE_DEFS.length).toBe(4);
    expect(new Set(ATTRIBUTE_DEFS.map((d) => d.key)).size).toBe(4);
    expect(ATTRIBUTE_DEFS.map((d) => d.key)).toEqual(["str", "agi", "con", "will"]);
    expect(ATTRIBUTE_POINTS_PER_LEVEL).toBe(3);
  });

  it("applyAttributes: сила→атака, ловкость→скорость, тело→HP, защита без изменений", () => {
    const base = playerStats(2);
    const out = applyAttributes(base, { str: 2, agi: 1, con: 3, will: 0 });
    expect(out.attack).toBe(base.attack + 2);
    expect(out.speed).toBe(base.speed + 1);
    expect(out.maxHp).toBe(base.maxHp + 6);
    expect(out.defense).toBe(base.defense);
    // Не мутирует вход.
    expect(base.attack).toBe(playerStats(2).attack);
  });

  it("effectChanceMultiplier: −10% за очко воли, минимум 0.5×", () => {
    expect(effectChanceMultiplier(0)).toBe(1);
    expect(effectChanceMultiplier(3)).toBeCloseTo(0.7);
    expect(effectChanceMultiplier(5)).toBe(0.5);
    expect(effectChanceMultiplier(9)).toBe(0.5);
  });

  it("createCombat учитывает attributes игрока", () => {
    const plain = createCombat("attr-seed", { id: "player", name: "Герой", level: 3 }, [
      { name: "Гоблин 1", tier: 1 },
    ]);
    const boosted = createCombat(
      "attr-seed",
      {
        id: "player",
        name: "Герой",
        level: 3,
        attributes: { str: 2, agi: 1, con: 2, will: 4 },
      },
      [{ name: "Гоблин 1", tier: 1 }],
    );
    const p0 = plain.actors.find((a) => a.id === "player")!;
    const p1 = boosted.actors.find((a) => a.id === "player")!;
    expect(p1.attack).toBe(p0.attack + 2);
    expect(p1.speed).toBe(p0.speed + 1);
    expect(p1.maxHp).toBe(p0.maxHp + 4);
    // Воля передаётся в боевую запись для сопротивления яду.
    expect(p1.will).toBe(4);
    expect(p0.will ?? 0).toBe(0);
  });
});
