/**
 * Детерминированная генерация мира: seed + версия алгоритма → та же карта.
 * Любое изменение логики — бамп WORLD_GEN_VERSION и обновление golden-тестов.
 */
import { hexKey, hexesWithin, lineBetween, hexDistance, type AxialCoord } from "./hex.js";
import { Rng, hashSeed } from "./rng.js";

/** Версия алгоритма генерации. Несовместимые изменения — инкремент. */
export const WORLD_GEN_VERSION = 1;

export type Terrain = "plains" | "forest" | "water" | "mountain" | "desert";

export type WorldEventKind =
  | "treasure"
  | "chest"
  | "battle"
  | "cave"
  | "dungeon"
  | "quest";

export interface HexTile {
  q: number;
  r: number;
  terrain: Terrain;
  /** Стоимость входа. Infinity — непроходимо. */
  moveCost: number;
  passable: boolean;
}

export interface WorldEventNode {
  id: string;
  kind: WorldEventKind;
  q: number;
  r: number;
}

export interface WorldMap {
  seed: string;
  algoVersion: number;
  radius: number;
  tiles: Record<string, HexTile>;
  events: WorldEventNode[];
  spawn: AxialCoord;
}

export const WORLD_RADIUS_BY_SIZE = {
  small: 12,
  medium: 24,
  large: 48,
} as const;

export type WorldSize = keyof typeof WORLD_RADIUS_BY_SIZE;

const TERRAIN_MOVE_COST: Record<Terrain, number> = {
  plains: 1,
  forest: 2,
  desert: 2,
  mountain: 3,
  water: Number.POSITIVE_INFINITY,
};

function hash2D(seed: string, x: number, y: number): number {
  return hashSeed(`${seed}#${x},${y}`);
}

/** Детерминированный value-noise в [0, 1). */
function valueNoise(seed: string, x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const v00 = hash2D(seed, x0, y0) / 4294967296;
  const v10 = hash2D(seed, x0 + 1, y0) / 4294967296;
  const v01 = hash2D(seed, x0, y0 + 1) / 4294967296;
  const v11 = hash2D(seed, x0 + 1, y0 + 1) / 4294967296;
  const top = v00 + (v10 - v00) * sx;
  const bottom = v01 + (v11 - v01) * sx;
  return top + (bottom - top) * sy;
}

function terrainAt(seed: string, q: number, r: number): Terrain {
  // Масштаб шума: крупные биомы.
  const scale = 0.18;
  const elevation = valueNoise(seed, q * scale, r * scale);
  const moisture = valueNoise(`${seed}:moisture`, q * scale, r * scale);

  if (elevation < 0.3) return "water";
  if (elevation > 0.85) return "mountain";
  if (moisture > 0.65) return "forest";
  if (moisture < 0.3 && elevation > 0.55) return "desert";
  return "plains";
}

const EVENT_KINDS: readonly WorldEventKind[] = [
  "treasure",
  "chest",
  "battle",
  "cave",
  "dungeon",
  "quest",
];

/**
 * Генерирует карту мира. Одинаковые (seed, algoVersion, radius) →
 * глубоко равный результат на любой платформе (целочисленный хеш, без Math.random).
 */
export function generateWorld(
  seed: string,
  options: { size?: WorldSize; radius?: number } = {},
): WorldMap {
  const radius = options.radius ?? WORLD_RADIUS_BY_SIZE[options.size ?? "small"];

  const tiles: Record<string, HexTile> = {};
  const coords = hexesWithin({ q: 0, r: 0 }, radius);
  for (const c of coords) {
    const terrain = terrainAt(seed, c.q, c.r);
    const moveCost = TERRAIN_MOVE_COST[terrain];
    tiles[hexKey(c)] = {
      q: c.q,
      r: c.r,
      terrain,
      moveCost,
      passable: moveCost !== Number.POSITIVE_INFINITY,
    };
  }

  // --- Спавн: центр делаем гарантированно проходимым ---
  const spawn: AxialCoord = { q: 0, r: 0 };
  const makePlains = (tile: HexTile): void => {
    tile.terrain = "plains";
    tile.moveCost = 1;
    tile.passable = true;
  };
  makePlains(tiles[hexKey(spawn)]!);

  // Поляна вокруг спавна: кольцо радиуса 1 проходимо, чтобы игрок не
  // застрял на старте.
  for (const c of hexesWithin(spawn, 1)) {
    const t = tiles[hexKey(c)]!;
    if (!t.passable) makePlains(t);
  }

  // --- Связность: любой проходимый тайл достижим от спавна ---
  // Шум может породить отдельные «континенты». Итеративно берём ближайший
  // к спавну недостижимый тайл и прокладываем к нему сухопутную линию.
  // Каждая итерация делает достижимым минимум один новый тайл — терминация.
  const DIRECTIONS = [
    { q: 1, r: 0 }, { q: 1, r: -1 }, { q: 0, r: -1 },
    { q: -1, r: 0 }, { q: -1, r: 1 }, { q: 0, r: 1 },
  ] as const;
  const reachableFromSpawn = (): Set<string> => {
    const seen = new Set<string>([hexKey(spawn)]);
    const queue = [spawn];
    while (queue.length > 0) {
      const cur = queue.pop()!;
      for (const d of DIRECTIONS) {
        const n = { q: cur.q + d.q, r: cur.r + d.r };
        const key = hexKey(n);
        if (seen.has(key)) continue;
        const tile = tiles[key];
        if (!tile || !tile.passable) continue;
        seen.add(key);
        queue.push(n);
      }
    }
    return seen;
  };

  for (let guard = 0; guard < 1000; guard++) {
    const reached = reachableFromSpawn();
    const unreachable = Object.values(tiles).filter(
      (t) => t.passable && !reached.has(hexKey(t)),
    );
    if (unreachable.length === 0) break;
    // Ближайший к спавну недостижимый тайл (детерминированный выбор).
    unreachable.sort(
      (a, b) =>
        hexDistance(a, spawn) - hexDistance(b, spawn) ||
        a.q - b.q ||
        a.r - b.r,
    );
    const target = unreachable[0]!;
    for (const c of lineBetween(spawn, target)) {
      const t = tiles[hexKey(c)]!;
      if (!t.passable) makePlains(t);
    }
  }

  // --- События ---
  const rng = new Rng(hashSeed(`${seed}::events`));
  const passableKeys = Object.keys(tiles).filter((k) => {
    const t = tiles[k]!;
    return t.passable && !(t.q === spawn.q && t.r === spawn.r);
  });

  const eventCount = Math.min(
    Math.max(8, Math.floor(passableKeys.length * 0.04)),
    40,
  );
  const minEventDistance = 2;

  const events: WorldEventNode[] = [];
  const used = new Set<string>();
  let guard = 0;
  while (events.length < eventCount && guard < eventCount * 200) {
    guard++;
    const key = passableKeys[rng.int(0, passableKeys.length - 1)]!;
    if (used.has(key)) continue;
    const tile = tiles[key]!;
    // Минимальная дистанция между событиями.
    const tooClose = events.some(
      (e) =>
        Math.abs(e.q - tile.q) <= minEventDistance &&
        Math.abs(e.r - tile.r) <= minEventDistance,
    );
    if (tooClose) continue;
    used.add(key);
    events.push({
      id: `evt-${events.length + 1}`,
      kind: rng.pick(EVENT_KINDS),
      q: tile.q,
      r: tile.r,
    });
  }

  return {
    seed,
    algoVersion: WORLD_GEN_VERSION,
    radius,
    tiles,
    events,
    spawn,
  };
}
