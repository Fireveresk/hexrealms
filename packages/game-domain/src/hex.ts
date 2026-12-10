/**
 * Hex-ядро: аксиальные координаты (q, r), s = -q - r.
 * Чистые функции, без IO и случайности — детерминизм гарантирован.
 */

export interface AxialCoord {
  q: number;
  r: number;
}

export const HEX_DIRECTIONS: readonly AxialCoord[] = [
  { q: 1, r: 0 },
  { q: 1, r: -1 },
  { q: 0, r: -1 },
  { q: -1, r: 0 },
  { q: -1, r: 1 },
  { q: 0, r: 1 },
];

/** Канонический строковый ключ гекса для Record/Map. */
export function hexKey(hex: AxialCoord): string {
  return `${hex.q},${hex.r}`;
}

export function hexFromKey(key: string): AxialCoord {
  const [q, r] = key.split(",").map(Number) as [number, number];
  return { q, r };
}

export function addHex(a: AxialCoord, b: AxialCoord): AxialCoord {
  return { q: a.q + b.q, r: a.r + b.r };
}

export function equalsHex(a: AxialCoord, b: AxialCoord): boolean {
  return a.q === b.q && a.r === b.r;
}

export function hexDistance(a: AxialCoord, b: AxialCoord): number {
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  const ds = -a.q - a.r - (-b.q - b.r);
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(ds)) / 2;
}

export function isNeighbor(a: AxialCoord, b: AxialCoord): boolean {
  return hexDistance(a, b) === 1;
}

export function neighborsOf(hex: AxialCoord): AxialCoord[] {
  return HEX_DIRECTIONS.map((d) => addHex(hex, d));
}

/** Все гексы в радиусе N от центра (включая центр), порядок детерминирован. */
export function hexesWithin(center: AxialCoord, radius: number): AxialCoord[] {
  const result: AxialCoord[] = [];
  for (let dq = -radius; dq <= radius; dq++) {
    const lo = Math.max(-radius, -dq - radius);
    const hi = Math.min(radius, -dq + radius);
    for (let dr = lo; dr <= hi; dr++) {
      result.push({ q: center.q + dq, r: center.r + dr });
    }
  }
  // Сортировка для канонического порядка независимо от порядка обхода.
  result.sort((a, b) => (a.q - b.q) || (a.r - b.r));
  return result;
}

/** Кольцо гексов на точном расстоянии radius от center. */
export function hexRing(center: AxialCoord, radius: number): AxialCoord[] {
  if (radius <= 0) return [center];
  const result: AxialCoord[] = [];
  let hex = addHex(center, { q: HEX_DIRECTIONS[4]!.q * radius, r: HEX_DIRECTIONS[4]!.r * radius });
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < radius; j++) {
      result.push(hex);
      hex = addHex(hex, HEX_DIRECTIONS[i]!);
    }
  }
  return result;
}

/**
 * Линия между гексами (алгоритм с nudge-округлением). Детерминирована.
 */
export function lineBetween(a: AxialCoord, b: AxialCoord): AxialCoord[] {
  const n = hexDistance(a, b);
  if (n === 0) return [a];
  const results: AxialCoord[] = [];
  const aNudge = { q: a.q + 1e-6, r: a.r + 1e-6 };
  const bNudge = { q: b.q + 1e-6, r: b.r + 1e-6 };
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    results.push(
      hexRound({
        q: aNudge.q + (bNudge.q - aNudge.q) * t,
        r: aNudge.r + (bNudge.r - aNudge.r) * t,
      }),
    );
  }
  return results;
}

export function hexRound(frac: { q: number; r: number }): AxialCoord {
  let q = Math.round(frac.q);
  let r = Math.round(frac.r);
  let s = Math.round(-frac.q - frac.r);
  const dq = Math.abs(q - frac.q);
  const dr = Math.abs(r - frac.r);
  const ds = Math.abs(s - (-frac.q - frac.r));
  if (dq > dr && dq > ds) {
    q = -r - s;
  } else if (dr > ds) {
    r = -q - s;
  }
  return { q, r };
}

export interface PathOptions {
  /** Проходим ли гекс. Непроходимые не входят в путь (включая цель). */
  isPassable: (hex: AxialCoord) => boolean;
  /** Стоимость входа на гекс (по умолчанию 1). */
  moveCost?: (hex: AxialCoord) => number;
  /** Максимальная суммарная стоимость пути. */
  maxCost?: number;
}

/**
 * A* по hex-сетке. Детерминизм: при равных f разбираем по порядку вставки
 * (счётчика), а соседи перебираются в каноническом порядке HEX_DIRECTIONS.
 */
export function findPath(
  start: AxialCoord,
  goal: AxialCoord,
  options: PathOptions,
): AxialCoord[] | null {
  if (equalsHex(start, goal)) return [start];
  if (!options.isPassable(goal)) return null;

  const moveCost = options.moveCost ?? (() => 1);
  const maxCost = options.maxCost ?? Number.POSITIVE_INFINITY;

  interface Node {
    hex: AxialCoord;
    f: number;
    order: number;
  }
  // Мин-куча по (f, order).
  const heap: Node[] = [];
  const push = (node: Node): void => {
    heap.push(node);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p]!.f < node.f || (heap[p]!.f === node.f && heap[p]!.order < node.order)) break;
      heap[i] = heap[p]!;
      i = p;
    }
    heap[i] = node;
  };
  const pop = (): Node => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length > 0) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && (heap[l]!.f < heap[m]!.f || (heap[l]!.f === heap[m]!.f && heap[l]!.order < heap[m]!.order))) m = l;
        if (r < heap.length && (heap[r]!.f < heap[m]!.f || (heap[r]!.f === heap[m]!.f && heap[r]!.order < heap[m]!.order))) m = r;
        if (m === i) break;
        heap[i] = heap[m]!;
        i = m;
      }
      heap[i] = last;
    }
    return top;
  };

  const gScore = new Map<string, number>();
  const cameFrom = new Map<string, string>();
  const goalKey = hexKey(goal);
  let order = 0;

  gScore.set(hexKey(start), 0);
  push({ hex: start, f: hexDistance(start, goal), order: order++ });

  while (heap.length > 0) {
    const current = pop();
    const currentKey = hexKey(current.hex);
    const g = gScore.get(currentKey)!;

    if (currentKey === goalKey) {
      // Восстановление пути.
      const path: AxialCoord[] = [goal];
      let k = goalKey;
      while (k !== hexKey(start)) {
        k = cameFrom.get(k)!;
        path.push(hexFromKey(k));
      }
      return path.reverse();
    }

    for (const dir of HEX_DIRECTIONS) {
      const neighbor = addHex(current.hex, dir);
      const nKey = hexKey(neighbor);
      if (!options.isPassable(neighbor)) continue;
      const tentative = g + moveCost(neighbor);
      if (tentative > maxCost) continue;
      if (tentative < (gScore.get(nKey) ?? Number.POSITIVE_INFINITY)) {
        gScore.set(nKey, tentative);
        cameFrom.set(nKey, currentKey);
        push({ hex: neighbor, f: tentative + hexDistance(neighbor, goal), order: order++ });
      }
    }
  }
  return null;
}
