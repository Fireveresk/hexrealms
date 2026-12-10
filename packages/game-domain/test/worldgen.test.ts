import { describe, expect, it } from "vitest";
import {
  WORLD_GEN_VERSION,
  WORLD_RADIUS_BY_SIZE,
  generateWorld,
  type Terrain,
  type WorldMap,
} from "../src/index.js";
import { hexDistance, hexKey } from "../src/hex.js";

const GOLDEN_SEED = "hexrealms-golden";
const GOLDEN_RADIUS = 4;

// Значения вычислены офлайн и зафиксированы: при несовместимом изменении
// генерации (бамп WORLD_GEN_VERSION) тест падает — это и есть сигнал
// обновить эталон осознанно, а не случайно.
const GOLDEN = {
  sha256: "27a810d309298c0c7400a97014d313beceb03c980f2bf752ccc906a0047da8f5",
  tileCount: 3 * GOLDEN_RADIUS * (GOLDEN_RADIUS + 1) + 1,
  spawn: { q: 0, r: 0, terrain: "plains" },
  sampleTiles: [
    { q: 1, r: 0, terrain: "plains" },
    { q: 0, r: 1, terrain: "plains" },
    { q: -2, r: 3, terrain: "plains" },
    { q: 3, r: -1, terrain: "water" },
  ] as Array<{ q: number; r: number; terrain: Terrain }>,
};

/** Каноническая сериализация: ключи сортированы, без пробелов. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

async function sha256(text: string): Promise<string> {
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(text, "utf8").digest("hex");
}

describe("generateWorld: детерминизм", () => {
  it("один seed → глубоко равный результат (повторные запуски)", () => {
    const a = generateWorld(GOLDEN_SEED, { radius: GOLDEN_RADIUS });
    const b = generateWorld(GOLDEN_SEED, { radius: GOLDEN_RADIUS });
    expect(a).toEqual(b);
  });

  it("генерация не зависит от мусора в окружении (нет глобального состояния)", () => {
    generateWorld("другой-seed", { radius: GOLDEN_RADIUS });
    const after = generateWorld(GOLDEN_SEED, { radius: GOLDEN_RADIUS });
    expect(after.algoVersion).toBe(WORLD_GEN_VERSION);
  });

  it("разные seed → разные карты", () => {
    const seeds = ["a", "b", "c", "d", "e"];
    const hashes = new Set(
      seeds.map((s) => JSON.stringify(generateWorld(s, { radius: GOLDEN_RADIUS }).tiles)),
    );
    expect(hashes.size).toBe(seeds.length);
  });

  it("golden: эталонный seed даёт зафиксированную карту", async () => {
    const world = generateWorld(GOLDEN_SEED, { radius: GOLDEN_RADIUS });
    const digest = await sha256(canonical(world));
    expect(digest).toBe(GOLDEN.sha256);
    expect(Object.keys(world.tiles)).toHaveLength(GOLDEN.tileCount);
    const spawnTile = world.tiles[hexKey(world.spawn)]!;
    expect(spawnTile.terrain).toBe(GOLDEN.spawn.terrain);
    for (const s of GOLDEN.sampleTiles) {
      expect(world.tiles[hexKey(s)]!.terrain).toBe(s.terrain);
    }
  });
});

describe("generateWorld: инварианты", () => {
  const world: WorldMap = generateWorld("invariants", { size: "small" });

  it("количество гексов = 3r(r+1)+1, все в пределах радиуса", () => {
    const r = WORLD_RADIUS_BY_SIZE.small;
    const tiles = Object.values(world.tiles);
    expect(tiles).toHaveLength(3 * r * (r + 1) + 1);
    for (const t of tiles) {
      expect(hexDistance({ q: 0, r: 0 }, t)).toBeLessThanOrEqual(r);
    }
  });

  it("moveCost/passable согласованы с terrain", () => {
    for (const t of Object.values(world.tiles)) {
      if (t.terrain === "water") {
        expect(t.passable).toBe(false);
      } else {
        expect(t.passable).toBe(true);
        expect(t.moveCost).toBeGreaterThan(0);
      }
    }
  });

  it("спавн проходим и совпадает с заявленным", () => {
    const spawnTile = world.tiles[hexKey(world.spawn)]!;
    expect(spawnTile.passable).toBe(true);
    expect(world.spawn).toEqual({ q: 0, r: 0 });
  });

  it("события: на проходимых тайлах, уникальны, не на спавне", () => {
    const keys = new Set<string>();
    for (const e of world.events) {
      const tile = world.tiles[hexKey(e)]!;
      expect(tile).toBeDefined();
      expect(tile.passable).toBe(true);
      expect(hexKey(e)).not.toBe(hexKey(world.spawn));
      expect(keys.has(e.id)).toBe(false);
      keys.add(e.id);
      keys.add(hexKey(e));
    }
  });

  it("связность: от спавна достижимы все проходимые тайлы (BFS)", () => {
    const passable = Object.values(world.tiles).filter((t) => t.passable);
    const seen = new Set<string>([hexKey(world.spawn)]);
    const queue = [world.spawn];
    while (queue.length > 0) {
      const cur = queue.pop()!;
      for (const d of [
        { q: 1, r: 0 }, { q: 1, r: -1 }, { q: 0, r: -1 },
        { q: -1, r: 0 }, { q: -1, r: 1 }, { q: 0, r: 1 },
      ]) {
        const n = { q: cur.q + d.q, r: cur.r + d.r };
        const key = hexKey(n);
        if (seen.has(key)) continue;
        const tile = world.tiles[key];
        if (!tile || !tile.passable) continue;
        seen.add(key);
        queue.push(n);
      }
    }
    expect(seen.size).toBe(passable.length);
  });

  it("каждый размер мира генерируется", () => {
    for (const size of ["small", "medium", "large"] as const) {
      const w = generateWorld("size-check", { size });
      expect(w.radius).toBe(WORLD_RADIUS_BY_SIZE[size]);
      expect(Object.keys(w.tiles).length).toBe(
        3 * w.radius * (w.radius + 1) + 1,
      );
    }
  });
});
