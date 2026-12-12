/**
 * Тесты доступных ходов (issue 18).
 */
import { describe, expect, it } from "vitest";
import type { WorldView } from "@hexrealms/game-contracts";
import { eventAtPlayer, legalMoveTargets } from "./moves.js";

function makeView(overrides: Partial<WorldView> = {}): WorldView {
  return {
    worldId: "11111111-2222-4333-8444-555555555555",
    playerId: "00000000-0000-0000-0000-000000000000",
    memberIds: ["00000000-0000-0000-0000-000000000000"],
    hero: {
      perks: [],
      pendingPerkChoice: false,
      attributes: { str: 0, agi: 0, con: 0, will: 0 },
      attributePoints: 0,
    },
    inventory: { items: [], equipment: { weapon: null, shield: null, helmet: null, armor: null, hands: null, legs: null, belt: null, amulet: null, earrings: null } },
    size: "small",
    playerPosition: { q: 0, r: 0 },
    hexes: [
      { q: 0, r: 0, fog: "visible", terrain: "plains", passable: true },
      { q: 1, r: 0, fog: "visible", terrain: "plains", passable: true },
      { q: 0, r: 1, fog: "visible", terrain: "water", passable: false },
      { q: -1, r: 1, fog: "explored", terrain: "plains", passable: true },
      { q: 0, r: -1, fog: "visible", terrain: "plains", passable: true },
      { q: 1, r: -1, fog: "visible", terrain: "mountain", passable: false },
      { q: -1, r: 0, fog: "visible", terrain: "plains", passable: true },
    ],
    gold: 0,
    experience: 0,
    dungeonRunId: null,
    ...overrides,
  };
}

describe("legalMoveTargets (issue 18)", () => {
  it("возвращает только соседние проходимые visible-гексы", () => {
    const targets = legalMoveTargets(makeView());
    expect(targets).toEqual(
      expect.arrayContaining([
        { q: 1, r: 0 },
        { q: 0, r: -1 },
        { q: -1, r: 0 },
      ]),
    );
    // Вода и гора непроходимы; explored не в зоне видимости.
    expect(targets).toHaveLength(3);
  });

  it("пусто, если соседи неизвестны или все непроходимы", () => {
    expect(legalMoveTargets(makeView({ hexes: [] }))).toEqual([]);
    expect(
      legalMoveTargets(
        makeView({
          hexes: [
            { q: 0, r: 0, fog: "visible", terrain: "plains", passable: true },
            { q: 1, r: 0, fog: "visible", terrain: "water", passable: false },
            { q: 0, r: 1, fog: "visible", terrain: "water", passable: false },
            { q: -1, r: 1, fog: "visible", terrain: "water", passable: false },
            { q: 0, r: -1, fog: "visible", terrain: "water", passable: false },
            { q: -1, r: 0, fog: "visible", terrain: "water", passable: false },
            { q: 1, r: -1, fog: "visible", terrain: "water", passable: false },
          ],
        }),
      ),
    ).toEqual([]);
  });
});

describe("eventAtPlayer (issue 18)", () => {
  it("отдаёт событие на гексе игрока", () => {
    const view = makeView({
      hexes: [
        { q: 0, r: 0, fog: "visible", terrain: "plains", passable: true, event: { id: "evt-1", kind: "battle" } },
        { q: 1, r: 0, fog: "visible", terrain: "plains", passable: true },
      ],
    });
    expect(eventAtPlayer(view)).toEqual({ id: "evt-1", kind: "battle" });
  });

  it("null, если события под игроком нет", () => {
    expect(eventAtPlayer(makeView())).toBeNull();
  });
});
