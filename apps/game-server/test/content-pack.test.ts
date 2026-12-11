/**
 * Контент-паки на сервере (Sprint 2, issue 3): имена врагов и героя
 * приходят из активного пака; смена packId меняет контент без правок домена.
 */
import { describe, expect, it } from "vitest";
import {
  ContentRegistry,
  ENGINE_COMPAT,
  createDefaultRegistry,
  defaultTheme,
  hashContent,
  type ThemePack,
} from "@hexrealms/game-content";
import type { CombatStartedEvent } from "@hexrealms/game-contracts";
import type { Combat } from "@hexrealms/game-domain";
import { CommandHandler } from "../src/commands.js";
import { WorldStore, memberOf } from "../src/store.js";

/** Вторая тема с узнаваемо другим контентом. */
function darkTheme(): ThemePack {
  return {
    ...defaultTheme,
    enemyNames: ["Тень", "Призрак", "Вурдалак"],
    playerName: "Изгой",
    ui: { ...defaultTheme.ui },
  };
}

function darkManifest() {
  const theme = darkTheme();
  return {
    packId: "dark",
    type: "theme" as const,
    schemaVersion: 1,
    engineCompat: ENGINE_COMPAT,
    assets: [
      { id: "tiles", kind: "tile-style" as const, hash: hashContent(theme.tiles) },
      { id: "enemy-names", kind: "enemy-name" as const, hash: hashContent(theme.enemyNames) },
      { id: "player-name", kind: "enemy-name" as const, hash: hashContent(theme.playerName) },
      { id: "ui", kind: "ui-string" as const, hash: hashContent(theme.ui) },
    ],
  };
}

async function startBattle(handler: CommandHandler, store: WorldStore): Promise<Combat> {
  const state = await store.createWorld("p1", "content-pack", "small");
  const battle = state.map.events.find((e) => e.kind === "battle")!;
  expect(battle, "в мире должно быть battle-событие").toBeDefined();
  // Телепорт на гекс события — движение покрыто отдельными тестами.
  memberOf(state, "p1").position = { q: battle.q, r: battle.r };
  const r = await handler.execute(
    { type: "ResolveEvent", worldId: state.worldId, eventId: battle.id },
    "p1",
  );
  expect(r.ok).toBe(true);
  if (!r.ok) throw new Error("ResolveEvent отклонён");
  const started = r.events.find((e) => e.type === "CombatStarted") as CombatStartedEvent;
  const entry = await store.getCombat(started.combatId);
  expect(entry).toBeDefined();
  return entry!.combat;
}

describe("контент-паки на сервере (issue 3)", () => {
  it("дефолтный пак: бой использует классические имена", async () => {
    const store = new WorldStore();
    const handler = new CommandHandler(store, { registry: createDefaultRegistry() });
    const combat = await startBattle(handler, store);

    const player = combat.actors.find((a) => a.side === "player")!;
    expect(player.name).toBe("Герой");
    const classic = ["Гоблин", "Волк", "Разбойник", "Скелет", "Гарпия"];
    for (const enemy of combat.actors.filter((a) => a.side === "enemy")) {
      expect(classic.some((n) => enemy.name.startsWith(n))).toBe(true);
    }
  });

  it("смена packId меняет контент без правок домена", async () => {
    const registry = new ContentRegistry();
    registry.register(darkManifest(), darkTheme());

    const store = new WorldStore();
    const handler = new CommandHandler(store, { registry, packId: "dark" });
    const combat = await startBattle(handler, store);

    const player = combat.actors.find((a) => a.side === "player")!;
    expect(player.name).toBe("Изгой");
    const dark = ["Тень", "Призрак", "Вурдалак"];
    const enemies = combat.actors.filter((a) => a.side === "enemy");
    expect(enemies.length).toBeGreaterThan(0);
    for (const enemy of enemies) {
      expect(dark.some((n) => enemy.name.startsWith(n))).toBe(true);
    }
  });

  it("неизвестный packId — ошибка при создании боя (движок не молчит)", async () => {
    const store = new WorldStore();
    const handler = new CommandHandler(store, { packId: "no-such-pack" });
    await expect(startBattle(handler, store)).rejects.toThrow(/не зарегистрирован/);
  });
});
