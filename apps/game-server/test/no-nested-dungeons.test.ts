/**
 * Вложенные двери данжа (issue #18): карта данжа не должна содержать
 * событий kind=dungeon — дверь внутри данжа недостижима (EnterDungeon
 * отклоняется при активном забеге), а при входе затирала бы текущий
 * забег. Фильтр пост-генерационный: тайлы, id событий и порядок их
 * следования не меняются — снапшоты старых забегов валидны.
 */
import { describe, expect, it } from "vitest";
import { findPath, generateWorld, hexKey } from "@hexrealms/game-domain";
import { CommandHandler } from "../src/commands.js";
import { MemoryPersistence } from "../src/persistence/index.js";
import { DUNGEON_RADIUS, WorldStore, type WorldState } from "../src/store.js";

describe("вложенные двери данжа (issue #18)", () => {
  it("в забеге данжа нет событий-дверей; тайлы и id событий стабильны", async () => {
    const persistence = new MemoryPersistence();
    const store = new WorldStore(persistence);
    const handler = new CommandHandler(store);

    // Ищем мир, данж которого до фильтра содержит вложенную дверь,
    // чтобы тест доказывал реальное удаление, а не отсутствие сида.
    let world: WorldState | undefined;
    let dungeonId = "";
    let raw: ReturnType<typeof generateWorld> | undefined;
    for (let i = 0; i < 200 && !world; i++) {
      const candidate = await store.createWorld("hero", `nd-${i}`, "small");
      const d = candidate.map.events.find((e) => e.kind === "dungeon");
      if (!d) continue;
      const rawMap = generateWorld(`dungeon:${candidate.worldId}:${d.id}`, {
        radius: DUNGEON_RADIUS,
      });
      if (!rawMap.events.some((e) => e.kind === "dungeon")) continue;
      const path = findPath(candidate.map.spawn, d, {
        isPassable: (h) => candidate.map.tiles[hexKey(h)]?.passable ?? false,
      });
      if (!path) continue;
      for (const step of path.slice(1)) {
        await store.movePlayer(candidate, "hero", step.q, step.r);
      }
      world = candidate;
      dungeonId = d.id;
      raw = rawMap;
    }
    expect(world, "за 200 сидов не найден данж со вложенной дверью").toBeDefined();

    const r = await handler.execute(
      { type: "EnterDungeon", worldId: world!.worldId, eventId: dungeonId },
      "hero",
    );
    expect(r.ok).toBe(true);

    const run = world!.dungeonRun!;
    // Дверей в данже нет.
    expect(run.map.events.some((e) => e.kind === "dungeon")).toBe(false);
    // Тайлы не тронуты; оставшиеся события — те же id в том же порядке.
    expect(run.map.tiles).toEqual(raw!.tiles);
    const expectedIds = raw!.events.filter((e) => e.kind !== "dungeon").map((e) => e.id);
    expect(run.map.events.map((e) => e.id)).toEqual(expectedIds);

    // Replay из журнала даёт ту же фильтрацию (applyEvent → createDungeonRun).
    const replayed = store.replay(world!.worldId, store.getEvents(world!.worldId));
    expect(replayed.dungeonRun!.map.events.some((e) => e.kind === "dungeon")).toBe(false);
    expect(replayed.dungeonRun!.map.events.map((e) => e.id)).toEqual(expectedIds);
  });
});
