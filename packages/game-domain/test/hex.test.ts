import { describe, expect, it } from "vitest";
import {
  HEX_DIRECTIONS,
  equalsHex,
  findPath,
  hexDistance,
  hexKey,
  hexRing,
  hexesWithin,
  isNeighbor,
  lineBetween,
  neighborsOf,
} from "../src/hex.js";

describe("hex core", () => {
  it("6 направлений, расстояние до всех соседей = 1", () => {
    const center = { q: 3, r: -2 };
    const neighbors = neighborsOf(center);
    expect(neighbors).toHaveLength(6);
    for (const n of neighbors) {
      expect(hexDistance(center, n)).toBe(1);
      expect(isNeighbor(center, n)).toBe(true);
    }
    // Все направления уникальны.
    expect(new Set(neighbors.map(hexKey)).size).toBe(6);
    expect(HEX_DIRECTIONS).toHaveLength(6);
  });

  it("hexDistance симметрично и удовлетворяет неравенству треугольника", () => {
    const a = { q: 0, r: 0 };
    const b = { q: 4, r: -2 };
    const c = { q: -1, r: 3 };
    expect(hexDistance(a, b)).toBe(hexDistance(b, a));
    expect(hexDistance(a, c)).toBeLessThanOrEqual(
      hexDistance(a, b) + hexDistance(b, c),
    );
    expect(hexDistance(a, b)).toBe(4);
  });

  it("hexesWithin(radius) даёт 3r(r+1)+1 гексов, все в пределах радиуса", () => {
    for (const radius of [0, 1, 5, 12]) {
      const hexes = hexesWithin({ q: 0, r: 0 }, radius);
      expect(hexes).toHaveLength(3 * radius * (radius + 1) + 1);
      for (const h of hexes) {
        expect(hexDistance({ q: 0, r: 0 }, h)).toBeLessThanOrEqual(radius);
      }
      // Уникальность.
      expect(new Set(hexes.map(hexKey)).size).toBe(hexes.length);
    }
  });

  it("hexRing: 6r гексов на расстоянии ровно r", () => {
    const center = { q: -2, r: 5 };
    for (const radius of [1, 2, 7]) {
      const ring = hexRing(center, radius);
      expect(ring).toHaveLength(6 * radius);
      for (const h of ring) {
        expect(hexDistance(center, h)).toBe(radius);
      }
    }
  });

  it("lineBetween: концы включены, длина = distance + 1, соседние точки смежны", () => {
    const a = { q: -3, r: 1 };
    const b = { q: 4, r: -5 };
    const line = lineBetween(a, b);
    expect(line.length).toBe(hexDistance(a, b) + 1);
    expect(equalsHex(line[0]!, a)).toBe(true);
    expect(equalsHex(line[line.length - 1]!, b)).toBe(true);
    for (let i = 1; i < line.length; i++) {
      expect(isNeighbor(line[i - 1]!, line[i]!)).toBe(true);
    }
  });

  it("lineBetween идемпотентно для совпадающих точек", () => {
    const a = { q: 2, r: 2 };
    expect(lineBetween(a, a)).toEqual([a]);
    expect(findPath(a, a, { isPassable: () => true })).toEqual([a]);
  });
});

describe("findPath (A*)", () => {
  it("находит кратчайший путь на пустой сетке", () => {
    const start = { q: 0, r: 0 };
    const goal = { q: 3, r: -1 };
    const path = findPath(start, goal, { isPassable: () => true });
    expect(path).not.toBeNull();
    expect(equalsHex(path![0]!, start)).toBe(true);
    expect(equalsHex(path![path!.length - 1]!, goal)).toBe(true);
    expect(path!.length - 1).toBe(hexDistance(start, goal));
  });

  it("обходит непроходимые гексы", () => {
    const blocked = new Set(["1,0", "1,-1", "0,-1"]);
    const path = findPath(
      { q: 0, r: 0 },
      { q: 2, r: -1 },
      { isPassable: (h) => !blocked.has(hexKey(h)) },
    );
    expect(path).not.toBeNull();
    for (const h of path!) {
      expect(blocked.has(hexKey(h))).toBe(false);
    }
  });

  it("возвращает null, если цель непроходима или недостижима", () => {
    expect(
      findPath({ q: 0, r: 0 }, { q: 1, r: 0 }, { isPassable: () => false }),
    ).toBeNull();
    // Остров: старт окружён непроходимыми.
    expect(
      findPath({ q: 0, r: 0 }, { q: 2, r: 0 }, {
        isPassable: (h) => hexDistance(h, { q: 0, r: 0 }) === 0,
      }),
    ).toBeNull();
  });

  it("детерминирован: одинаковый ответ при повторных вызовах", () => {
    const blocked = new Set(["0,1", "-1,1", "1,-1", "2,-2"]);
    const opts = { isPassable: (h: { q: number; r: number }) => !blocked.has(hexKey(h)) };
    const p1 = findPath({ q: 0, r: 0 }, { q: 4, r: -2 }, opts);
    const p2 = findPath({ q: 0, r: 0 }, { q: 4, r: -2 }, opts);
    expect(p1).toEqual(p2);
  });

  it("учитывает maxCost", () => {
    const path = findPath({ q: 0, r: 0 }, { q: 5, r: 0 }, {
      isPassable: () => true,
      maxCost: 3,
    });
    expect(path).toBeNull();
  });

  it("учитывает moveCost (дорогой маршрут длиннее по шагам, но дешевле)", () => {
    // Перекрёсток: прямой путь через дорогие горы (стоимость 5) против
    // объезда через равнину (стоимость 1).
    const cost = (h: { q: number; r: number }): number =>
      h.q === 1 && h.r === 0 ? 5 : 1;
    const cheap = findPath({ q: 0, r: 0 }, { q: 2, r: 0 }, {
      isPassable: () => true,
      moveCost: cost,
    });
    // Через (1,0) стоимость 5+5=10, объезд: (1,-1)+(1,1) через 2 шага = 2.
    expect(cheap).not.toBeNull();
    expect(cheap!.some((h) => h.q === 1 && h.r === 0)).toBe(false);
  });
});
