/**
 * Детерминированный RNG. Вся случайность домена идёт только через него.
 */

/** FNV-1a 32-bit хеш строки. */
export function hashSeed(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32 — компактный детерминированный PRNG. */
export class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** float в [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Целое в [min, max] включительно. */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  /** Элемент массива. */
  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new Error("Rng.pick: пустой массив");
    return items[this.int(0, items.length - 1)]!;
  }
}

/** Дочерний RNG с пространством имён — изолирует подсистемы друг от друга. */
export function namespacedRng(seed: string, namespace: string): Rng {
  return new Rng(hashSeed(`${seed}::${namespace}`));
}
