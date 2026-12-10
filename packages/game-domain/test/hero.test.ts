/**
 * Герой и прогрессия (Sprint 2, issue 4): усиления модифицируют статы,
 * createCombat учитывает выбранные усиления.
 */
import { describe, expect, it } from "vitest";
import {
  PERKS,
  applyPerks,
  createCombat,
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
