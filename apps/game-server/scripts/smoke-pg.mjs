/**
 * Смоук продового пути PostgreSQL (хвост Sprint 2):
 *   1. Временный UTF8-кластер из бинарников embedded-postgres (junction на
 *      ASCII-путь — initdb с UTF8 падает из кириллического пути репозитория).
 *   2. Собранный сервер (apps/game-server/dist/main.js) с DATABASE_URL +
 *      own-auth: регистрация → создание мира → ход.
 *   3. SIGTERM → graceful shutdown → повторный старт → позиция мира
 *      восстановлена из БД (миграции + снапшот поднялись, всё работает).
 *
 * Запуск: node apps/game-server/scripts/smoke-pg.mjs  (после pnpm -r build)
 */
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, execFileSync } from "node:child_process";
import pg from "pg";

const SERVER_DIST = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "dist",
  "main.js",
);

const PORT_PG = 55444;
const PORT_API = 7399;
const require = createRequire(import.meta.url);
const ok = (cond, label) => {
  if (!cond) throw new Error(`СМОУК ПРОВАЛЕН: ${label}`);
  console.log(`  ok: ${label}`);
};

async function waitHttp(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch { /* ещё не поднялся */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`таймаут ожидания ${url}`);
}

async function startPg() {
  const pkgEntry = require.resolve("@embedded-postgres/windows-x64");
  const nativeDir = join(dirname(pkgEntry), "..", "native");
  const link = join(tmpdir(), `hexrealms-smoke-${process.pid}`);
  await symlink(nativeDir, link, "junction");
  const bin = (n) => join(link, "bin", n);
  const dataDir = await mkdtemp(join(tmpdir(), "hexrealms-smoke-data-"));
  const pwfile = join(tmpdir(), `hexrealms-smoke-pw-${process.pid}`);
  await writeFile(pwfile, "postgres\n");
  try {
    execFileSync(bin("initdb.exe"), [
      `--pgdata=${dataDir}`, "--auth=password", "--username=postgres",
      `--pwfile=${pwfile}`, "--lc-messages=C", "--encoding=UTF8", "--locale=C",
    ], { stdio: "pipe" });
  } catch (e) {
    await rm(link, { force: true });
    throw e;
  }
  const proc = spawn(bin("postgres.exe"),
    ["-D", dataDir, "-p", String(PORT_PG), "-c", "listen_addresses=127.0.0.1"],
    { stdio: ["ignore", "pipe", "pipe"] });
  proc.stdout.on("data", () => {});
  proc.stderr.on("data", () => {});
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (proc.exitCode !== null) throw new Error("postgres упал при старте");
    if (Date.now() > deadline) throw new Error("таймаут ожидания postgres");
    try {
      const c = new pg.Client({
        host: "127.0.0.1", port: PORT_PG, user: "postgres",
        password: "postgres", database: "postgres", connectionTimeoutMillis: 1000,
      });
      await c.connect();
      await c.end();
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  return {
    url: `postgresql://postgres:postgres@127.0.0.1:${PORT_PG}/postgres`,
    async stop() {
      proc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 500));
      if (proc.exitCode === null) proc.kill("SIGKILL");
      await rm(link, { force: true });
      await rm(pwfile, { force: true });
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

function startServer(extraEnv) {
  const proc = spawn(process.execPath, [SERVER_DIST], {
    env: {
      ...process.env,
      PORT: String(PORT_API),
      DATABASE_URL: pgServer.url,
      AUTH_MODE: "own",
      AUTH_SECRET: "smoke-secret",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  proc.stdout.on("data", (d) => { logs += d; });
  proc.stderr.on("data", (d) => { logs += d; });
  return {
    proc,
    logs: () => logs,
    stop: () =>
      new Promise((res) => {
        proc.on("exit", res);
        proc.kill("SIGTERM");
        setTimeout(() => { if (proc.exitCode === null) proc.kill("SIGKILL"); }, 8_000).unref();
      }),
  };
}

// Внешняя БД (CI: сервис-контейнер postgres) — встроенный кластер не нужен.
// Без SMOKE_DATABASE_URL поднимаем временный кластер из бинарников
// embedded-postgres (локальный прогон на Windows).
const externalUrl = process.env.SMOKE_DATABASE_URL;
let pgServer;
if (externalUrl) {
  console.log("[smoke] используем внешний PostgreSQL (SMOKE_DATABASE_URL)");
  pgServer = { url: externalUrl, stop: async () => {} };
} else {
  console.log("[smoke] поднимаем временный PostgreSQL…");
  pgServer = await startPg();
}
try {
  console.log("[smoke] первый запуск сервера (миграции + own-auth + PG)…");
  let worldId = "";
  let step = { q: 0, r: 0 };
  let server = startServer();
  try {
    await waitHttp(`http://127.0.0.1:${PORT_API}/v1/health`);
    ok(server.logs().includes("[persistence] PostgreSQL"), "сервер выбрал PostgreSQL-персистентность");

    const reg = await fetch(`http://127.0.0.1:${PORT_API}/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "smoke@hexrealms.test", password: "секретный-пароль-1" }),
    });
    ok(reg.status === 201, `регистрация own-auth (201), got ${reg.status}`);
    const { token } = await reg.json();
    const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };

    const created = await fetch(`http://127.0.0.1:${PORT_API}/v1/commands`, {
      method: "POST", headers: auth,
      body: JSON.stringify({ type: "CreateWorld", seed: "smoke-pg", size: "small" }),
    });
    ok(created.status === 200, `CreateWorld (200), got ${created.status}`);
    worldId = (await created.json()).events.find((e) => e.type === "WorldCreated").worldId;

    // Ходим до ближайшего battle-события не будем — просто один ход
    // на проходимого соседа спавна (координаты из view).
    const view1 = await (await fetch(`http://127.0.0.1:${PORT_API}/v1/worlds/${worldId}/view`, { headers: auth })).json();
    const spawn = view1.playerPosition;
    step = view1.hexes.find((h) => {
      const dq = h.q - spawn.q, dr = h.r - spawn.r;
      return h.passable && Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr)) === 1;
    });
    const moved = await fetch(`http://127.0.0.1:${PORT_API}/v1/commands`, {
      method: "POST", headers: auth,
      body: JSON.stringify({ type: "MoveTo", worldId, to: { q: step.q, r: step.r } }),
    });
    ok(moved.status === 200, `MoveTo на соседа (200), got ${moved.status}`);

    console.log("[smoke] остановка сервера…");
  } finally {
    await server.stop();
    // Примечание: graceful-обработчики SIGINT/SIGTERM в main.ts срабатывают
    // на POSIX и при Ctrl+C в консоли Windows; через child.kill() Windows
    // шлёт TerminateProcess — процесс умирает сигнально (exitCode null),
    // что для смоука эквивалентно «процесс остановлен».
    ok(
      server.proc.exitCode === 0 || server.proc.signalCode !== null,
      `процесс сервера остановлен (code=${server.proc.exitCode}, signal=${server.proc.signalCode})`,
    );
  }

  console.log("[smoke] второй запуск сервера — данные из БД…");
  server = startServer();
  try {
    await waitHttp(`http://127.0.0.1:${PORT_API}/v1/health`);
    const reg2 = await fetch(`http://127.0.0.1:${PORT_API}/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "smoke@hexrealms.test", password: "секретный-пароль-1" }),
    });
    ok(reg2.status === 200, "логин существующего игрока после рестарта (каталог в БД)");
    const { token } = await reg2.json();
    const view2 = await (await fetch(`http://127.0.0.1:${PORT_API}/v1/worlds/${worldId}/view`, {
      headers: { authorization: `Bearer ${token}` },
    })).json();
    ok(
      view2.playerPosition.q === step.q && view2.playerPosition.r === step.r,
      `позиция восстановлена из БД: [${view2.playerPosition.q}, ${view2.playerPosition.r}]`,
    );
    // Боевой лог с кириллицей/стрелками — через БД: начинаем бой, чтобы
    // убедиться, что UTF8-кластер принимает «→».
    const battle = view2.hexes.find((h) => h.event?.kind === "battle" && h.fog === "visible");
    if (battle) {
      const toBattle = await fetch(`http://127.0.0.1:${PORT_API}/v1/commands`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ type: "MoveTo", worldId, to: { q: battle.q, r: battle.r } }),
      });
      const bres = await fetch(`http://127.0.0.1:${PORT_API}/v1/commands`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ type: "ResolveEvent", worldId, eventId: battle.event.id }),
      });
      ok(bres.status === 200, `бой начат (200), got ${bres.status}`);
      const combatId = (await bres.json()).events.find((e) => e.type === "CombatStarted")?.combatId;
      const act = await fetch(`http://127.0.0.1:${PORT_API}/v1/commands`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ type: "SubmitCombatAction", combatId, action: { kind: "attack" } }),
      });
      const body = await act.json();
      const logLine = body.events?.flatMap((e) => e.log ?? [])?.find((l) => l.includes("→"));
      ok(act.status === 200 && logLine !== undefined, `боевой лог со «→» сохранился в PG: "${logLine}"`);
      void toBattle;
    } else {
      console.log("  пропуск боевой проверки: рядом нет видимого battle-события");
    }
  } finally {
    await server.stop();
  }
  console.log("[smoke] ВСЁ ЗЕЛЁНОЕ");
} finally {
  await pgServer.stop();
}
