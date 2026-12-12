/**
 * Нагрузочный прогон live-режима (Sprint 4, issue #11):
 *   N одновременных сессий — половина кооп-миры (двое ходят по очереди),
 *   половина PvP-пары (очередь арены → матч → удары по очереди).
 *   Метрика: задержка доставки доменного события до WS-ленты ДРУГОГО игрока
 *   (t_получения на чужой ленте − t_отправки команды). AC: p95 < 500 мс,
 *   все события доставлены; джоба падает при превышении.
 *
 * Запуск: node apps/game-server/scripts/load-test.mjs  (после pnpm -r build)
 * Порт:   LOAD_PORT (default 7398). Предел: LOAD_LIMIT_MS (default 500).
 * Сессии: LOAD_SESSIONS (default 8), из них половина PvP, половина кооп.
 */
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER_DIST = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "dist",
  "main.js",
);

const PORT = Number(process.env.LOAD_PORT ?? 7398);
const BASE = `http://127.0.0.1:${PORT}`;
const WS_BASE = `ws://127.0.0.1:${PORT}`;
const SESSIONS = Number(process.env.LOAD_SESSIONS ?? 8);
const COOP_ROUNDS = Number(process.env.LOAD_COOP_ROUNDS ?? 20);
const PVP_ROUNDS = Number(process.env.LOAD_PVP_ROUNDS ?? 12);
const LIMIT_MS = Number(process.env.LOAD_LIMIT_MS ?? 500);
const PVP_SESSIONS = Math.floor(SESSIONS / 2);
const COOP_SESSIONS = SESSIONS - PVP_SESSIONS;
const TERMINAL = new Set(["victory", "defeat", "retreat"]);
const RUN = `${Date.now().toString(36)}-${process.pid}`;

const ok = (cond, label) => {
  if (!cond) throw new Error(`НАГРУЗКА ПРОВАЛЕНА: ${label}`);
  console.log(`  ok: ${label}`);
};

// ---------------------------------------------------------------------------
// HTTP/WS-примитивы
// ---------------------------------------------------------------------------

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

async function register(suffix) {
  const res = await fetch(`${BASE}/v1/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: `load-${RUN}-${suffix}@hexrealms.test`,
      password: "нагрузочный-пароль-1",
    }),
  });
  if (res.status !== 201) throw new Error(`регистрация ${suffix}: ${res.status} ${await res.text()}`);
  const { token } = await res.json();
  return { token, suffix };
}

async function cmd(token, body) {
  const res = await fetch(`${BASE}/v1/commands`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* тело не JSON */ }
  return { status: res.status, body: parsed, text };
}

async function getView(token, worldId) {
  const res = await fetch(`${BASE}/v1/worlds/${worldId}/view`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (res.status !== 200) throw new Error(`view ${worldId}: ${res.status} ${await res.text()}`);
  return res.json();
}

/** Лента доменных событий: очередь + waiter'ы, штамп времени получения. */
class WsFeed {
  static open(worldId, token) {
    return new Promise((resolvePromise, reject) => {
      const ws = new WebSocket(
        `${WS_BASE}/v1/events?worldId=${worldId}&token=${encodeURIComponent(token)}`,
      );
      const feed = new WsFeed(ws);
      ws.onopen = () => resolvePromise(feed);
      ws.onerror = (e) => reject(new Error(`WS ${worldId}: ошибка подключения`));
    });
  }

  constructor(ws) {
    this.ws = ws;
    this.queue = [];
    this.waiters = [];
    ws.onmessage = (m) => {
      const t = performance.now();
      let event;
      try { event = JSON.parse(String(m.data)); } catch { return; }
      const waiter = this.waiters.find((w) => w.type === event.type);
      if (waiter) {
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        waiter.resolve({ event, t });
      } else {
        this.queue.push({ event, t });
      }
    };
  }

  /** Следующее событие типа type: из очереди или из ленты (с таймаутом). */
  next(type, timeoutMs = 10_000) {
    const idx = this.queue.findIndex((e) => e.event.type === type);
    if (idx >= 0) return Promise.resolve(this.queue.splice(idx, 1)[0]);
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(
        () => {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          reject(new Error(`таймаут ${timeoutMs} мс ожидания ${type} на ленте`));
        },
        timeoutMs,
      );
      const waiter = { type, resolve: (v) => { clearTimeout(timer); resolvePromise(v); } };
      this.waiters.push(waiter);
    });
  }

  /** Выбросить из очереди накопленные события типа type (против устаревших совпадений). */
  flush(type) {
    this.queue = this.queue.filter((e) => e.event.type !== type);
  }

  close() {
    try { this.ws.close(); } catch { /* уже закрыт */ }
  }
}

// ---------------------------------------------------------------------------
// Сессии-генераторы нагрузки
// ---------------------------------------------------------------------------

const hexDist = (a, b) =>
  Math.max(Math.abs(a.q - b.q), Math.abs(a.r - b.r), Math.abs(a.q + a.r - b.q - b.r));

async function createWorld(token, seed) {
  const res = await cmd(token, { type: "CreateWorld", seed, size: "small" });
  if (res.status !== 200) throw new Error(`CreateWorld ${seed}: ${res.status} ${res.text}`);
  return res.body.events.find((e) => e.type === "WorldCreated").worldId;
}

async function invite(token, worldId, playerId) {
  // playerId гостя достаём из /v1/me гостя на этапе регистрации сессии.
  const res = await cmd(token, { type: "InviteToParty", worldId, playerId });
  if (res.status !== 200) throw new Error(`InviteToParty: ${res.status} ${res.text}`);
}

/** Кооп-сессия: двое в общем мире ходят по очереди; меряем доставку HexEntered. */
async function coopSession(i, results, errors) {
  const tag = `coop-${i}`;
  const a = await register(`${tag}-a`);
  const b = await register(`${tag}-b`);
  const meB = await (await fetch(`${BASE}/v1/me`, {
    headers: { authorization: `Bearer ${b.token}` },
  })).json();
  const worldId = await createWorld(a.token, `load-coop-${RUN}-${i}`);
  await invite(a.token, worldId, meB.playerId);

  const feedA = await WsFeed.open(worldId, a.token);
  const feedB = await WsFeed.open(worldId, b.token);
  try {
    const players = [a, b];
    const feeds = [feedA, feedB];
    for (let round = 0; round < COOP_ROUNDS; round++) {
      const pi = round % 2;
      const view = await getView(players[pi].token, worldId);
      const pos = view.playerPosition;
      const neighbors = view.hexes.filter((h) => h.passable && hexDist(h, pos) === 1);
      if (neighbors.length === 0) throw new Error(`${tag}: у [${pos.q},${pos.r}] нет проходимых соседей`);
      const to = neighbors[round % neighbors.length];
      // Лента получает события ОБОИХ игроков: перед замером выбрасываем
      // накопленные HexEntered, чтобы next() поймал именно свежий ход.
      feeds[(pi + 1) % 2].flush("HexEntered");
      const t0 = performance.now();
      const res = await cmd(players[pi].token, { type: "MoveTo", worldId, to: { q: to.q, r: to.r } });
      if (res.status !== 200) throw new Error(`${tag} MoveTo: ${res.status} ${res.text}`);
      const { t } = await feeds[(pi + 1) % 2].next("HexEntered");
      results.push({ session: tag, latency: t - t0 });
    }
  } finally {
    feedA.close();
    feedB.close();
  }
}

/**
 * Матчмейкинг арены глобальный: если все пары встанут в очередь одновременно,
 * он склеит игроков из РАЗНЫХ сессий. Сериализуем фазу «встать в очередь →
 * дождаться матча» между PvP-сессиями: в очереди в каждый момент ровно одна
 * пара — гарантированно матчится внутри своей сессии. Сами бои после матча
 * идут параллельно (нагрузка сохраняется).
 */
let matchChain = Promise.resolve();
function withMatchLock(fn) {
  const run = matchChain.then(fn, fn);
  matchChain = run.then(() => {}, () => {});
  return run;
}

/** PvP-сессия: пара встаёт в очередь арены, дерётся по очереди; меряем доставку CombatActionResolved. */
async function pvpSession(i, results, errors) {
  const tag = `pvp-${i}`;
  const a = await register(`${tag}-a`);
  const b = await register(`${tag}-b`);
  const worldA = await createWorld(a.token, `load-pvp-a-${RUN}-${i}`);
  const worldB = await createWorld(b.token, `load-pvp-b-${RUN}-${i}`);

  const feedA = await WsFeed.open(worldA, a.token);
  const feedB = await WsFeed.open(worldB, b.token);
  try {
    let combatId;
    await withMatchLock(async () => {
      const r1 = await cmd(a.token, { type: "JoinArena" });
      if (r1.status !== 200) throw new Error(`${tag} JoinArena a: ${r1.status} ${r1.text}`);
      const r2 = await cmd(b.token, { type: "JoinArena" });
      if (r2.status !== 200) throw new Error(`${tag} JoinArena b: ${r2.status} ${r2.text}`);

      // Матч: CombatStarted публикуется в ленты домашних миров обоих.
      const [evA, evB] = await Promise.all([
        feedA.next("CombatStarted", 25_000),
        feedB.next("CombatStarted", 25_000),
      ]);
      combatId = evA.event.combatId;
      if (evB.event.combatId !== combatId) throw new Error(`${tag}: разные combatId у игроков`);
    });

    const players = [a, b];
    const feeds = [feedA, feedB];
    let pi = 0;
    let done = false;
    let strikes = 0;
    for (let round = 0; round < PVP_ROUNDS && !done; round++) {
      // События арены публикуются в обе домашние ленты: перед замером чистим
      // чужую ленту от накопленных CombatActionResolved.
      feeds[(pi + 1) % 2].flush("CombatActionResolved");
      const t0 = performance.now();
      const res = await cmd(players[pi].token, {
        type: "SubmitCombatAction",
        combatId,
        action: { kind: "attack" },
      });
      if (res.status === 200) {
        const { event, t } = await feeds[(pi + 1) % 2].next("CombatActionResolved");
        if (event.combatId !== combatId) throw new Error(`${tag}: чужой бой в ленте`);
        results.push({ session: tag, latency: t - t0 });
        if (TERMINAL.has(event.state)) done = true;
        pi = (pi + 1) % 2;
        strikes = 0;
      } else {
        // Не твой ход (строгая очерёдность) — передаём ход без счёта раунда.
        pi = (pi + 1) % 2;
        if (++strikes > 4) throw new Error(`${tag}: ход не принимается у обоих: ${res.text}`);
      }
    }
    if (!done) {
      // PVP_ROUNDS кончились до финала — нормально для нагрузки, выходим.
      console.log(`  ${tag}: раундов хватило до лимита, бой не завершён (допустимо)`);
    }
  } finally {
    feedA.close();
    feedB.close();
  }
}

// ---------------------------------------------------------------------------
// Прогон
// ---------------------------------------------------------------------------

function startServer() {
  const proc = spawn(process.execPath, [SERVER_DIST], {
    env: {
      ...process.env,
      PORT: String(PORT),
      AUTH_MODE: "own",
      AUTH_SECRET: "load-test-secret",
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

function percentile(sorted, p) {
  if (sorted.length === 0) return NaN;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

const server = startServer();
const errors = [];
try {
  await waitHttp(`${BASE}/v1/health`);
  ok(true, `сервер поднят на :${PORT} (in-memory, own-auth)`);

  const results = [];
  const jobs = [];
  for (let i = 0; i < PVP_SESSIONS; i++) jobs.push(pvpSession(i, results, errors));
  for (let i = 0; i < COOP_SESSIONS; i++) jobs.push(coopSession(i, results, errors));

  console.log(`[load] ${jobs.length} одновременных сессий (${PVP_SESSIONS} PvP + ${COOP_SESSIONS} кооп)…`);
  const settled = await Promise.allSettled(jobs);
  for (const s of settled) {
    if (s.status === "rejected") errors.push(String(s.reason?.message ?? s.reason));
  }

  for (const e of errors) console.log(`  ошибка сессии: ${e}`);
  ok(errors.length === 0, `сессий без ошибок: ${jobs.length - errors.length}/${jobs.length}`);

  const lat = results.map((r) => r.latency).sort((x, y) => x - y);
  const p50 = percentile(lat, 50);
  const p95 = percentile(lat, 95);
  const max = lat[lat.length - 1] ?? NaN;
  console.log(`[load] событий измерено: ${lat.length}`);
  console.log(`[load] p50 = ${p50.toFixed(1)} мс, p95 = ${p95.toFixed(1)} мс, max = ${max.toFixed(1)} мс (предел ${LIMIT_MS} мс)`);

  for (const tag of [...new Set(results.map((r) => r.session))].sort()) {
    const s = results.filter((r) => r.session === tag).map((r) => r.latency).sort((x, y) => x - y);
    console.log(`  ${tag}: n=${s.length} p95=${percentile(s, 95).toFixed(1)} мс max=${s[s.length - 1].toFixed(1)} мс`);
  }

  ok(lat.length > 0, "есть измеренные события");
  ok(p95 < LIMIT_MS, `p95 ${p95.toFixed(1)} мс < ${LIMIT_MS} мс`);
  console.log("[load] ВСЁ ЗЕЛЁНО");
} finally {
  await server.stop();
  if (errors.length) process.exitCode = 1;
}
