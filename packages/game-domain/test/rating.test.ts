/**
 * Elo-скоринг PvP (issue #17): расчёт дельт рейтинга.
 */
import { describe, expect, it } from "vitest";
import { ELO_K, ELO_START, eloUpdate } from "../src/rating.js";

describe("eloUpdate (issue #17)", () => {
  it("равные рейтинги — симметричные ±K/2", () => {
    const r = eloUpdate(1000, 1000);
    expect(r.winner).toBe(1000 + ELO_K / 2);
    expect(r.loser).toBe(1000 - ELO_K / 2);
  });

  it("победа фаворита даёт меньше, чем победа аутсайдера", () => {
    const favoriteWins = eloUpdate(1200, 1000);
    const underdogWins = eloUpdate(1000, 1200);
    expect(favoriteWins.winner - 1200).toBeLessThan(underdogWins.winner - 1000);
  });

  it("аутсайдер теряет мало при поражении от фаворита", () => {
    const r = eloUpdate(1400, 1000);
    expect(r.loser).toBeGreaterThan(1000 - ELO_K / 2);
    expect(r.winner).toBeGreaterThan(1400);
  });

  it("стартовый рейтинг новичка — константа ELO_START", () => {
    expect(ELO_START).toBe(1000);
  });
});
