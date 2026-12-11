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
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { spawn, execFileSync } from "node:child_process";
import type { AddressInfo } from "node:net";
import type { ChildProcess } from "node:child_process";
import pg from "pg";
import type { DomainEvent } from "@hexrealms/game-contracts";
import { createCombat, neighborsOf } from "@hexrealms/game-domain";
import { PostgresPersistence, PostgresPlayerDirectory } from "../src/persistence/postgres.js";
import { createPersistence } from "../src/persistence/index.js";
import type { WorldSnapshot } from "../src/persistence/types.js";
import { WorldStore, memberOf } from "../src/store.js";
import { CommandHandler } from "../src/commands.js";
import { createGameServer } from "../src/main.js";

const PORT = 55000 + Math.floor(Math.random() * 4000);
let url: string;
const dbs: Array<{ close(): Promise<void> }> = [];

/** Свежий клиент; пулы закрываем в afterAll до остановки сервера. */
function client(): PostgresPersistence {
  const db = new PostgresPersistence(url);
  dbs.push(db);
  return db;
}

/**
 * Поднимаем настоящий Postgres из бинарников embedded-postgres, но драйвер —
 * свой: каталог репозитория содержит кириллицу («Документы»), а initdb с
 * UTF8-кластером падает в бутстрапе, конвертируя CP1251-путь исполняемого
 * файла. Junction на ASCII-путь (os.tmpdir) обходит это; junction не требует
 * прав администратора и удаляется как ссылка, не трогая цель.
 *
 * Кластер создаём в UTF8/C: на локали ОС с кодовой страницей, отличной от
 * UTF8, дефолтный initdb молча создаёт кластер в WIN1251, и символы вроде
 * «→» из боевого лога не влезают в БД (то же требование — к продовой БД,
 * см. .env.example).
 */
async function startEmbeddedPg(): Promise<{ stop(): Promise<void> }> {
  const require = createRequire(import.meta.url);
  // exports-пакета закрыт: резолвим главный вход и поднимаемся на каталог.
  const pkgEntry = require.resolve("@embedded-postgres/windows-x64");
  const nativeDir = join(dirname(pkgEntry), "..", "native");
  const link = join(tmpdir(), `hexrealms-epg-${process.pid}-${PORT}`);
  await symlink(nativeDir, link, "junction");

  const bin = (name: string) => join(link, "bin", name);
  const dataDir = await mkdtemp(join(tmpdir(), "hexrealms-pgdata-"));
  // pwfile — вне dataDir: initdb требует пустой каталог данных.
  const pwfile = join(tmpdir(), `hexrealms-pw-${process.pid}-${PORT}`);
  await writeFile(pwfile, "postgres\n");
  try {
    execFileSync(
      bin("initdb.exe"),
      [
        `--pgdata=${dataDir}`,
        "--auth=password",
        "--username=postgres",
        `--pwfile=${pwfile}`,
        "--lc-messages=C",
        "--encoding=UTF8",
        "--locale=C",
      ],
      { stdio: "pipe" },
    );
  } catch (e) {
    await rm(link, { force: true });
    throw e;
  }

  const proc: ChildProcess = spawn(
    bin("postgres.exe"),
    ["-D", dataDir, "-p", String(PORT), "-c", "listen_addresses=127.0.0.1"],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  proc.stderr?.on("data", () => {});
  proc.stdout?.on("data", () => {});

  // Ждём готовности: поллинг подключением (pg_isready отдельно искать не надо).
  const deadline = Date.now() + 60_000;
  let lastErr: unknown = null;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) break;
    try {
      const c = new pg.Client({
        host: "127.0.0.1",
        port: PORT,
        user: "postgres",
        password: "postgres",
        database: "postgres",
        connectionTimeoutMillis: 1000,
      });
      await c.connect();
      await c.end();
      break;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  if (proc.exitCode !== null) {
    await rm(link, { force: true });
    throw new Error(`postgres exited early (code ${proc.exitCode}): ${String(lastErr)}`);
  }

  return {
    async stop() {
      proc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 500));
      if (proc.exitCode === null) proc.kill("SIGKILL");
      // junction удаляем как ссылку — каталог пакета не трогаем.
      await rm(link, { force: true });
      await rm(pwfile, { force: true });
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

let pgServer: { stop(): Promise<void> };

// Embedded-бинарники в репозитории — только windows-x64. На других
// платформах сьют пропускаем: покрытие PG там даёт джоба smoke-pg
// (живой postgres:16), а юнит-прогон не должен от платформы зависеть.
const hasEmbeddedPg = process.platform === "win32";

beforeAll(async () => {
  if (!hasEmbeddedPg) return;
  pgServer = await startEmbeddedPg();
  url = `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`;
}, 180_000);

afterAll(async () => {
  for (const db of dbs) await db.close();
  await pgServer?.stop();
});

const WORLD_ID = "11111111-2222-4333-8444-555555555555";
const PLAYER_ID = "00000000-0000-0000-0000-000000000000";
const CMD_ID = "33333333-2222-4333-8444-555555555555";

describe.skipIf(!hasEmbeddedPg)("PostgresPersistence (issue 22)", () => {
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

  it("контракт Persistence: активный бой (снапшот + upsert)", async () => {
    const db = client();
    await db.migrate();

    // Бой через доменную фабрику: проверяем roundtrip полей обёртки и
    // jsonb-состояния (полнота Combat — зона доменных тестов).
    const combat = createCombat(
      "pg-contract-seed",
      { id: "player", name: "Герой", level: 1 },
      [{ name: "Гоблин 1", tier: 1 }],
    );
    combat.log.push("бой начался");
    const entry = {
      combatId: "55555555-2222-4555-8555-555555555555",
      worldId: WORLD_ID,
      playerId: PLAYER_ID,
      eventId: null,
      combat,
      rewardsMultiplier: 3,
    };
    await db.saveCombat(entry);
    // Повторная запись — upsert (изменение состояния после хода).
    await db.saveCombat({ ...entry, combat: { ...combat, round: 2, log: ["ход"] } });
    const loaded = await db.getCombat(entry.combatId);
    expect(loaded?.combat.round).toBe(2);
    expect(loaded?.combat.log).toEqual(["ход"]);
    expect(loaded?.rewardsMultiplier).toBe(3);
    expect(loaded?.worldId).toBe(WORLD_ID);
    expect(await db.getCombat("66666666-2222-4555-8555-555555555555")).toBeUndefined();
  }, 60_000);

  it("бой переживает рестарт сервера (ленивая загрузка из БД)", async () => {
    const persistence = client();
    await persistence.migrate();

    // «Первая жизнь»: мир → подошли к battle-событию → начали бой → один ход.
    let worldId = "";
    let combatId = "";
    {
      const store = new WorldStore(persistence);
      const state = await store.createWorld(PLAYER_ID, "pg-combat", "small");
      worldId = state.worldId;
      const battle = state.map.events.find((e) => e.kind === "battle")!;
      memberOf(state, PLAYER_ID).position = { q: battle.q, r: battle.r };
      const handler = new CommandHandler(store);
      const r = await handler.execute(
        { type: "ResolveEvent", worldId, eventId: battle.id },
        PLAYER_ID,
      );
      expect(r.ok).toBe(true);
      if (!r.ok) throw new Error("ResolveEvent отклонён");
      const started = r.events.find((e) => e.type === "CombatStarted");
      if (!started || !("combatId" in started)) throw new Error("CombatStarted не пришёл");
      combatId = started.combatId;
      const step = await handler.execute(
        { type: "SubmitCombatAction", combatId, action: { kind: "attack" } },
        PLAYER_ID,
      );
      expect(step.ok).toBe(true);
    }

    // «Рестарт»: новый стек поверх той же БД — боя в кэше нет,
    // он поднимается из PG лениво, и бой доигрывается до терминальной фазы.
    {
      const store = new WorldStore(persistence);
      const handler = new CommandHandler(store);
      const entry = await store.getCombat(combatId);
      expect(entry, "бой восстановлен из БД").toBeDefined();
      expect(entry!.combat.log.length).toBeGreaterThan(0);
      expect(entry!.combat.phase).not.toBe("created");

      let guard = 0;
      while (entry!.combat.phase === "actor_turn" && guard < 60) {
        const r = await handler.execute(
          { type: "SubmitCombatAction", combatId, action: { kind: "attack" } },
          PLAYER_ID,
        );
        expect(r.ok).toBe(true);
        if (!r.ok) break;
        guard++;
      }
      expect(["victory", "defeat", "retreat"]).toContain(entry!.combat.phase);
    }
  }, 60_000);

  it("фабрика createPersistence: миграции при старте, данные переживают пересоздание", async () => {
    // Путь продового сервера (node dist/main.js с DATABASE_URL): фабрика
    // поднимает PG, гоняет миграции; повторный вызов — «рестарт» сервера.
    const env = { DATABASE_URL: url } as NodeJS.ProcessEnv;
    const p1 = await createPersistence(env);
    dbs.push(p1 as PostgresPersistence);
    const worldId = (await new WorldStore(p1).createWorld(PLAYER_ID, "pg-factory", "small"))
      .worldId;

    const p2 = await createPersistence(env);
    dbs.push(p2 as PostgresPersistence);
    const restored = await new WorldStore(p2).get(worldId);
    expect(restored?.seed).toBe("pg-factory");
    expect(restored?.memberIds).toEqual([PLAYER_ID]);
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
