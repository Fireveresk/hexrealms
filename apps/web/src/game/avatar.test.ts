/**
 * Слои аватара (issue #13): базовый вид — повязка и камень; каждый
 * экипированный слот добавляет свой оверлей в детерминированном порядке.
 */
import { describe, expect, it } from "vitest";
import { theme } from "../content.js";
import { playerAvatarLayers, type AvatarEquipment } from "./avatar.js";

const EMPTY: AvatarEquipment = {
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

describe("playerAvatarLayers", () => {
  it("база: hero.png + камень без экипировки", () => {
    const layers = playerAvatarLayers(theme, EMPTY);
    expect(layers).not.toBeNull();
    expect(layers![0]).toMatch(/hero\.png$/);
    expect(layers!.some((l) => l.endsWith("hero-weapon-stone.png"))).toBe(true);
    expect(layers!.some((l) => l.endsWith("hero-weapon-sword.png"))).toBe(false);
  });

  it("меч при экипированном оружии", () => {
    const layers = playerAvatarLayers(theme, { ...EMPTY, weapon: "sword-1" })!;
    expect(layers!.some((l) => l.endsWith("hero-weapon-sword.png"))).toBe(true);
    expect(layers!.some((l) => l.endsWith("hero-weapon-stone.png"))).toBe(false);
  });

  it("каждый слот — свой оверлей, все 9 слотов", () => {
    const full: AvatarEquipment = {
      weapon: "w",
      shield: "sh",
      helmet: "h",
      armor: "a",
      hands: "ha",
      legs: "l",
      belt: "b",
      amulet: "am",
      earrings: "e",
    };
    const layers = playerAvatarLayers(theme, full)!;
    for (const slot of [
      "shield",
      "helmet",
      "armor",
      "hands",
      "legs",
      "belt",
      "amulet",
      "earrings",
    ] as const) {
      expect(layers.some((l) => l.endsWith(`hero-${slot}.png`))).toBe(true);
    }
    // Оружие: меч (в т.ч. камень без оружия покрыт тестом выше).
    expect(layers.some((l) => l.endsWith("hero-weapon-sword.png"))).toBe(true);
  });

  it("порядок слоёв детерминирован: ноги < броня < шлем", () => {
    const full: AvatarEquipment = {
      ...EMPTY,
      helmet: "h",
      armor: "a",
      legs: "l",
    };
    const layers = playerAvatarLayers(theme, full)!;
    const idx = (name: string) => layers.findIndex((l) => l.endsWith(name));
    expect(idx("hero-legs.png")).toBeLessThan(idx("hero-armor.png"));
    expect(idx("hero-armor.png")).toBeLessThan(idx("hero-helmet.png"));
  });
});
