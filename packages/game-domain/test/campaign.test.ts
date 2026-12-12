/**
 * Кампания (issue #12): детерминированная генерация цепочки заданий,
 * тексты целей и шкала наград.
 */
import { describe, expect, it } from "vitest";
import {
  CAMPAIGN_FINAL_REWARD,
  CAMPAIGN_QUEST_COUNT,
  generateCampaign,
  questDescription,
  questReward,
  questTitle,
} from "../src/campaign.js";

describe("кампания (issue #12)", () => {
  it("один сид → одна цепочка (детерминизм, без Math.random)", () => {
    const a = generateCampaign("seed-x");
    const b = generateCampaign("seed-x");
    expect(a).toEqual(b);
    expect(a.quests).toHaveLength(CAMPAIGN_QUEST_COUNT);
  });

  it("каркас цепочки: охота → сбор → охота → глубины → сбор → охота", () => {
    const { quests } = generateCampaign("any-seed");
    expect(quests.map((q) => q.type)).toEqual([
      "hunt",
      "collect",
      "hunt",
      "delve",
      "collect",
      "hunt",
    ]);
  });

  it("цели положительны и охота нарастает к финалу", () => {
    const { quests } = generateCampaign("any-seed");
    for (const q of quests) expect(q.target).toBeGreaterThanOrEqual(1);
    expect(quests[0]!.target).toBe(2);
    expect(quests[5]!.target).toBeGreaterThan(quests[0]!.target);
  });

  it("разные сиды дают разные цели (генератор реагирует на сид)", () => {
    const targets = (s: string) => generateCampaign(s).quests.map((q) => q.target).join(",");
    // Среди нескольких сидов найдутся различающиеся наборы целей.
    const set = new Set(["a", "b", "c", "d", "e"].map(targets));
    expect(set.size).toBeGreaterThan(1);
  });

  it("тексты и награды", () => {
    expect(questTitle("hunt")).toBe("Охота");
    expect(questTitle("collect")).toBe("Сбор");
    expect(questTitle("delve")).toBe("Глубины");
    expect(questDescription("collect", 3)).toContain("3");
    expect(questDescription("hunt", 2)).toContain("2");
    expect(questReward(3).gold).toBeGreaterThan(questReward(0).gold);
    expect(CAMPAIGN_FINAL_REWARD.gold).toBeGreaterThan(questReward(5).gold);
  });
});
