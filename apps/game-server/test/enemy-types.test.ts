/**
 * Типы врагов в проекции мира (issue #16): сервер отдаёт enemyTypes для
 * battle-событий — клиент рисует модельку каждого врага. Детерминизм:
 * та же формула, что в commands.startBattle (hashSeed + беззнаковый сдвиг).
 */
import { describe, expect, it } from "vitest";
import { generateWorld, hashSeed, hexDistance } from "@hexrealms/game-domain";
import { WorldStore, VISIBLE_RADIUS, buildWorldView } from "../src/store.js";

const NAMES = ["Гоблин", "Волк", "Разбойник", "Скелет", "Гарпия"];

/** Сид small-мира с battle-событием в радиусе видимости спавна. */
function seedWithVisibleBattle(): { seed: string; eventId: string } {
  for (let i = 0; i < 200; i++) {
    const seed = `enemy-types-${i}`;
    const map = generateWorld(seed, { size: "small" });
    const event = map.events.find(
      (e) => e.kind === "battle" && hexDistance(map.spawn, e) <= VISIBLE_RADIUS,
    );
    if (event) return { seed, eventId: event.id };
  }
  throw new Error("не найден сид с видимым боем");
}

describe("enemyTypes в WorldView (issue #16)", () => {
  it("типы заполняются, детерминированы и совпадают с формулой боя", async () => {
    const { seed, eventId } = seedWithVisibleBattle();
    const store = new WorldStore();
    const state = await store.createWorld("anon", seed, "small");
    const content = { enemyNames: NAMES };

    const view = buildWorldView(state, "anon", content);
    const hex = view.hexes.find((h) => h.event?.id === eventId);
    expect(hex).toBeDefined();
    const types = hex!.event!.enemyTypes;
    // Длина совпадает с числом врагов и не пуста.
    expect(hex!.event!.enemies).toBeGreaterThanOrEqual(1);
    expect(types).toHaveLength(hex!.event!.enemies!);
    // Все имена из темы.
    for (const t of types!) expect(NAMES).toContain(t);
    // Детерминизм: повторная проекция даёт тот же состав.
    const again = buildWorldView(state, "anon", content);
    const hex2 = again.hexes.find((h) => h.event?.id === eventId);
    expect(hex2!.event!.enemyTypes).toEqual(types);
    // Паритет с формулой startBattle: names[(h >>> (i*4)) % len].
    const h = hashSeed(`battle:${state.seed}:${eventId}`);
    types!.forEach((t, i) => {
      expect(t).toBe(NAMES[(h >>> (i * 4)) % NAMES.length]);
    });
  });

  it("без контента enemyTypes отсутствует (старый фолбэк на тир)", async () => {
    const { seed, eventId } = seedWithVisibleBattle();
    const store = new WorldStore();
    const state = await store.createWorld("anon", seed, "small");
    const view = buildWorldView(state, "anon");
    const hex = view.hexes.find((h) => h.event?.id === eventId);
    expect(hex!.event!.enemies).toBeGreaterThanOrEqual(1);
    expect(hex!.event!.enemyTypes).toBeUndefined();
  });
});
