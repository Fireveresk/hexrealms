/**
 * Интеграционные тесты PostgreSQL-персистентности (Sprint 2, issue 22).
 * Поднимаем настоящий Postgres через embedded-postgres (бинарники скачиваются
 * при первом прогоне; Docker не нужен). Покрывает:
 *  1. Контракт Persistence: снапшоты (включая забег данжа), журнал событий,
 *     идемпотентность команд.
 *  2. Восстановление мира после «рестарта сервера»: новый WorldStore поверх
 *     той же БД отдаёт актуальную позицию (снапшот + replay журнала).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import EmbeddedPostgres from "embedded-postgres";
import type { DomainEvent } from "@hexrealms/game-contracts";
import { neighborsOf } from "@hexrealms/game-domain";
import { PostgresPersistence, PostgresPlayerDirectory } from "../src/persistence/postgres.js";
import type { WorldSnapshot } from "../src/persistence/types.js";
import { WorldStore } from "../src/store.js";
import { CommandHandler } from "../src/commands.js";
import { createGameServer } from "../src/main.js";

const PORT = 55000 + Math.floor(Math.random() * 4000);
let pg: EmbeddedPostgres;
let url: string;
const dbs: Array<{ close(): Promise<void> }> = [];

/** Свежий клиент; пулы закрываем в afterAll до остановки сервера. */
function client(): PostgresPersistence {
  const db = new PostgresPersistence(url);
  dbs.push(db);
  return db;
}

beforeAll(async () => {
  // Уникальные порт и каталог: повторный прогон после упавшего теста
  // не должен спотыкаться о залипший инстанс/каталог данных.
  const dir = await mkdtemp(join(tmpdir(), "hexrealms-pg-"));
  pg = new EmbeddedPostgres({
    databaseDir: dir,
    user: "postgres",
    password: "postgres",
    port: PORT,
    persistent: false,
  });
  await pg.initialise();
  await pg.start();
  url = `postgresql://postgres:postgres@localhost:${PORT}/postgres`;
}, 180_000);

afterAll(async () => {
  for (const db of dbs) await db.close();
  await pg.stop();
});

const WORLD_ID = "11111111-2222-4333-8444-555555555555";
const PLAYER_ID = "00000000-0000-0000-0000-000000000000";
const CMD_ID = "33333333-2222-4333-8444-555555555555";

describe("PostgresPersistence (issue 22)", () => {
  it("контракт Persistence: снапшот/журнал/команды", async () => {
    const db = client();
    await db.migrate();

    const snap: WorldSnapshot = {
      worldId: WORLD_ID,
      playerId: PLAYER_ID,
      memberIds: [PLAYER_ID],
      seed: "pg-contract",
      size: "small",
      playerPosition: { q: 2, r: -1 },
      explored: ["0,0", "1,0", "2,-1"],
      resolvedEvents: ["evt-1"],
      dungeonRun: {
        runId: "22222222-2222-4222-8222-222222222222",
        eventId: "evt-dungeon",
        seed: "dungeon:seed",
        playerPosition: { q: 0, r: 0 },
        explored: ["0,0"],
      },
      gold: 42,
      experience: 17,
      eventCount: 3,
    };
    await db.saveSnapshot(snap);
    // Повторная запись — upsert, не дубль.
    await db.saveSnapshot({ ...snap, gold: 43 });
    expect(await db.getSnapshot(WORLD_ID)).toEqual({ ...snap, gold: 43 });
    expect(await db.getSnapshot("99999999-2222-4333-8444-555555555555")).toBeUndefined();

    const created: DomainEvent = {
      type: "WorldCreated",
      worldId: WORLD_ID,
      playerId: PLAYER_ID,
      seed: "pg-contract",
      size: "small",
      worldGenVersion: 1,
      occurredAt: new Date().toISOString(),
    };
    const entered: DomainEvent = {
      type: "HexEntered",
      worldId: WORLD_ID,
      playerId: PLAYER_ID,
      q: 1,
      r: 0,
      occurredAt: new Date().toISOString(),
    };
    await db.appendEvents(WORLD_ID, [
      { seq: 0, event: created },
      { seq: 1, event: entered },
    ]);
    const log = await db.getEventLog(WORLD_ID);
    expect(log.map((e) => e.type)).toEqual(["WorldCreated", "HexEntered"]);

    const scope = `player:${PLAYER_ID}`;
    await db.recordCommandResult(scope, CMD_ID, log);
    await db.recordCommandResult(scope, CMD_ID, log); // повтор — игнор
    expect((await db.getCommandResult(scope, CMD_ID))?.map((e) => e.type)).toEqual([
      "WorldCreated",
      "HexEntered",
    ]);
    expect(await db.getCommandResult(scope, "44444444-2222-4333-8444-555555555555")).toBeUndefined();
  }, 60_000);

  it("мир переживает рестарт сервера (снапшот + replay журнала)", async () => {
    const persistence = client();
    await persistence.migrate();

    // «Первая жизнь» сервера: создать мир и сходить на соседний гекс.
    let worldId = "";
    let step = { q: 0, r: 0 };
    {
      const store = new WorldStore(persistence);
      // playerId — UUID: в PG-схеме worlds.player_id uuid (ANON_PLAYER_ID из main).
      const state = await store.createWorld(PLAYER_ID, "pg-restart", "small");
      worldId = state.worldId;
      const neighbor = neighborsOf(state.map.spawn).find(
        (h) => state.map.tiles[`${h.q},${h.r}`]?.passable,
      )!;
      step = { q: neighbor.q, r: neighbor.r };
      const r = await new CommandHandler(store).execute(
        { type: "MoveTo", worldId, to: step },
        PLAYER_ID,
      );
      expect(r.ok).toBe(true);
    }

    // «Рестарт»: полностью новый стек поверх той же БД.
    const server = createGameServer({ persistence });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const base = `http://localhost:${(server.address() as AddressInfo).port}`;
    try {
      const res = await fetch(`${base}/v1/worlds/${worldId}/view`);
      expect(res.status).toBe(200);
      const view = (await res.json()) as { playerPosition: { q: number; r: number }; hexes: unknown[] };
      // Позиция — ход сохранился: снапшот поднялся из БД, журнал переигран.
      expect(view.playerPosition).toEqual(step);
      expect(view.hexes.length).toBeGreaterThan(0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }, 60_000);

  it("каталог игроков own-auth: create/findByEmail, дубликат → отказ (issue 23)", async () => {
    const persistence = client();
    await persistence.migrate();
    const directory = new PostgresPlayerDirectory(url);
    dbs.push(directory);

    const account = await directory.create("Hero@Example.com", "scrypt$fake");
    expect(account.email).toBe("hero@example.com"); // нормализация
    const found = await directory.findByEmail("HERO@example.com");
    expect(found?.id).toBe(account.id);
    expect(await directory.findByEmail("none@example.com")).toBeUndefined();
    await expect(directory.create("hero@example.com", "other")).rejects.toThrow("email занят");
  }, 60_000);
});
