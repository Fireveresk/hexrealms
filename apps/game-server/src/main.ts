/**
 * Авторитетный игровой сервер (спайк транспорта, spike 8).
 * POST /v1/commands — команды; GET /v1/worlds/:id/view — проекция;
 * WS /v1/events — push доменных событий.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import { CommandSchema, PROTOCOL_VERSION } from "@hexrealms/game-contracts";
import { createDefaultRegistry, DEFAULT_PACK_ID } from "@hexrealms/game-content";
import { CommandHandler } from "./commands.js";
import { buildCombatView } from "./combat-projection.js";
import { WorldStore, buildWorldView, memberOf } from "./store.js";
import { AuthError, signJwt, verifyJwt, type VerifyOptions } from "./auth/jwt.js";
import { createJwksClient, type FetchLike } from "./auth/jwks.js";
import { hashPassword, verifyPassword } from "./auth/password.js";
import { MemoryPlayerDirectory, DEFAULT_PLAYER_NAME, type PlayerDirectory } from "./auth/players.js";
import {
  MemoryPersistence,
  PostgresPlayerDirectory,
  createPersistence,
  type Persistence,
} from "./persistence/index.js";

const PORT = Number(process.env.PORT ?? 7101);

export interface AuthConfig {
  /** rs256: jwksUrl + fetch; hs256: secret; own: свой выпуск HS256-токенов. */
  mode: "rs256" | "hs256" | "own";
  jwksUrl?: string;
  secret?: string;
  issuer?: string;
  audience?: string;
}

export interface GameServerOptions {
  auth?: AuthConfig;
  /** Инжектируется в тестах; по умолчанию — глобальный fetch. */
  jwksFetch?: FetchLike;
  /** Инжектируется в тестах; по умолчанию — MemoryPersistence. */
  persistence?: Persistence;
  /** Каталог игроков для mode: "own"; по умолчанию — MemoryPlayerDirectory. */
  players?: PlayerDirectory;
}

/** playerId для анонимного режима (auth не сконфигурирован). */
export const ANON_PLAYER_ID = "00000000-0000-0000-0000-000000000000";

export interface AuthContext {
  playerId: string;
  claims: Record<string, unknown>;
}

function bearerToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return null;
  return header.slice("Bearer ".length).trim() || null;
}

export function createGameServer(options: GameServerOptions = {}) {
  const persistence = options.persistence ?? new MemoryPersistence();
  const store = new WorldStore(persistence);
  // Активный контент-пак (issue 3): packId из env, дефолт — "classic".
  const contentRegistry = createDefaultRegistry();
  const packId = process.env.CONTENT_PACK ?? DEFAULT_PACK_ID;
  const players = options.players ?? new MemoryPlayerDirectory();
  const handler = new CommandHandler(store, { registry: contentRegistry, packId }, players);
  // Контент проекции (issue #16): имена врагов → типы на гексах карты.
  const viewContent = { enemyNames: contentRegistry.getTheme(packId).enemyNames };

  const getJwks = createJwksClient(
    options.jwksFetch ??
      ((url: string) => fetch(url) as Promise<{ ok: boolean; json: () => Promise<unknown> }>),
  );

  /** Верификация токена по конфигу. Бросает AuthError. */
  async function authenticate(req: IncomingMessage): Promise<AuthContext> {
    const auth = options.auth;
    if (!auth) throw new AuthError("malformed"); // auth не настроен
    const token = bearerToken(req);
    if (!token) throw new AuthError("malformed");

    const verifyOpts: VerifyOptions = {
      ...(auth.issuer !== undefined ? { issuer: auth.issuer } : {}),
      ...(auth.audience !== undefined ? { audience: auth.audience } : {}),
    };
    if (auth.mode === "rs256") {
      if (!auth.jwksUrl) throw new AuthError("jwks_fetch_failed");
      verifyOpts.jwks = await getJwks(auth.jwksUrl);
    } else {
      // hs256 (Supabase legacy) и own (собственный выпуск) — shared secret.
      verifyOpts.secret = auth.secret!;
    }
    const claims = verifyJwt(token, verifyOpts);
    const playerId = claims.sub;
    if (typeof playerId !== "string" || playerId.length === 0) {
      throw new AuthError("malformed");
    }
    return { playerId, claims };
  }

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;

    // CORS для браузерного клиента (issue 17). В dev — любой origin; для
    // продакшена задавать CORS_ORIGIN (env) — сейчас минимально необходимое.
    const corsOrigin = process.env.CORS_ORIGIN ?? "*";
    res.setHeader("access-control-allow-origin", corsOrigin);
    res.setHeader("access-control-allow-headers", "content-type, authorization");
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }

    res.setHeader("content-type", "application/json");

    if (req.method === "GET" && path === "/v1/health") {
      res.end(JSON.stringify({ ok: true, protocolVersion: PROTOCOL_VERSION }));
      return;
    }

    // --- Собственный auth (issue 23): только при mode "own" ---
    if (options.auth?.mode === "own" && path === "/v1/auth/register" && req.method === "POST") {
      const secret = options.auth?.secret;
      if (!secret) {
        res.statusCode = 500;
        res.end(JSON.stringify({ code: "auth_misconfigured", message: "own-режим требует secret" }));
        return;
      }
      const body = parseAuthBody(await readBody(req));
      if (!body) {
        res.statusCode = 400;
        res.end(JSON.stringify({ code: "invalid_command", message: "нужны email и password (8+ символов)" }));
        return;
      }
      try {
        const account = await players.create(body.email, hashPassword(body.password), body.name);
        res.statusCode = 201;
        res.end(
          JSON.stringify({
            playerId: account.id,
            name: account.name ?? DEFAULT_PLAYER_NAME,
            token: issueToken(account.id, account.email, secret),
          }),
        );
      } catch {
        res.statusCode = 409;
        res.end(JSON.stringify({ code: "email_taken", message: "email уже зарегистрирован" }));
      }
      return;
    }
    if (options.auth?.mode === "own" && path === "/v1/auth/login" && req.method === "POST") {
      const body = parseAuthBody(await readBody(req));
      const account = body ? await players.findByEmail(body.email) : undefined;
      const secret = options.auth?.secret;
      // Единый отказ: не раскрываем, email существует или нет.
      if (!secret || !body || !account || !verifyPassword(body.password, account.passwordHash)) {
        res.statusCode = 401;
        res.end(JSON.stringify({ code: "unauthorized", message: "неверный email или пароль" }));
        return;
      }
      res.end(
        JSON.stringify({
          playerId: account.id,
          name: account.name ?? DEFAULT_PLAYER_NAME,
          token: issueToken(account.id, account.email, secret),
        }),
      );
      return;
    }

    if (req.method === "GET" && path === "/v1/me") {
      if (!options.auth) {
        res.statusCode = 503;
        res.end(JSON.stringify({ error: "auth не настроен (AUTH_MODE=own + AUTH_SECRET или SUPABASE_*)" }));
        return;
      }
      try {
        const ctx = await authenticate(req);
        const account = await players.findById(ctx.playerId);
        res.end(JSON.stringify({ playerId: ctx.playerId, name: account?.name ?? DEFAULT_PLAYER_NAME }));
      } catch (e) {
        res.statusCode = 401;
        res.end(JSON.stringify({ code: "unauthorized", message: e instanceof AuthError ? e.code : "invalid" }));
      }
      return;
    }

    if (req.method === "POST" && path === "/v1/commands") {
      // Issue 10: playerId только из верифицированного JWT.
      let playerId: string;
      if (options.auth) {
        try {
          playerId = (await authenticate(req)).playerId;
        } catch {
          res.statusCode = 401;
          res.end(JSON.stringify({ code: "unauthorized", message: "невалидный или отсутствующий токен" }));
          return;
        }
      } else {
        playerId = ANON_PLAYER_ID;
      }

      const body = await readBody(req);
      let payload: unknown;
      try {
        payload = JSON.parse(body);
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "невалидный JSON" }));
        return;
      }
      const parsed = CommandSchema.safeParse(payload);
      if (!parsed.success) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "команда не прошла схему", issues: parsed.error.issues }));
        return;
      }
      const result = await handler.execute(parsed.data, playerId);
      if (!result.ok) {
        res.statusCode = 422;
        res.end(JSON.stringify(result.rejection));
        return;
      }
      res.end(
        JSON.stringify({
          ok: true,
          events: result.events,
          ...(result.deduplicated ? { deduplicated: true } : {}),
        }),
      );
      return;
    }

    // Issue 24: миры, где игрок — участник отряда (владелец или приглашённый).
    if (req.method === "GET" && path === "/v1/worlds/mine") {
      let playerId: string;
      if (options.auth) {
        try {
          playerId = (await authenticate(req)).playerId;
        } catch {
          res.statusCode = 401;
          res.end(JSON.stringify({ code: "unauthorized", message: "невалидный или отсутствующий токен" }));
          return;
        }
      } else {
        playerId = ANON_PLAYER_ID;
      }
      const snapshots = await persistence.listSnapshotsByMember(playerId);
      res.end(
        JSON.stringify(
          // Аренные миры (issue #8) — служебные, в списке не показываем.
          snapshots.filter((snap) => snap.arena !== true).map((snap) => ({
            worldId: snap.worldId,
            ownerId: snap.playerId,
            seed: snap.seed,
            size: snap.size,
            // Кампания (issue #12): клиент резюмит кампанию из меню.
            ...(snap.campaign ? { campaign: true } : {}),
          })),
        ),
      );
      return;
    }

    const viewMatch = path.match(/^\/v1\/worlds\/([0-9a-f-]+)\/view$/);
    if (req.method === "GET" && viewMatch) {
      let playerId: string;
      if (options.auth) {
        try {
          playerId = (await authenticate(req)).playerId;
        } catch {
          res.statusCode = 401;
          res.end(JSON.stringify({ code: "unauthorized", message: "невалидный или отсутствующий токен" }));
          return;
        }
      } else {
        playerId = ANON_PLAYER_ID;
      }
      const state = await store.get(viewMatch[1]!);
      // Issue 24: доступ — любому участнику отряда; чужой мир неотличим от несуществующего.
      if (!state || !state.memberIds.includes(playerId)) {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "мир не найден" }));
        return;
      }
      res.end(JSON.stringify(buildWorldView(state, playerId, viewContent)));
      return;
    }

    // Рейтинговый PvP (issue #17): открытая таблица лидеров — без авторизации.
    // limit до 500: на дев-серверах с долгоживущей памятью топ-50 режет
    // свежих игроков (флак локальных прогонов, issue #21).
    if (req.method === "GET" && path === "/v1/leaderboard") {
      const theme = contentRegistry.getTheme(packId);
      const rawLimit = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
      const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 500) : 50;
      const rows = await players.standings(limit);
      const entries = await Promise.all(
        rows.map(async (s) => {
          // Имя игрока (issue #19) + звёзды за перки; без имени — дефолт темы.
          const account = await players.findById(s.playerId);
          const base = account?.name ?? theme.playerName;
          let name = base;
          const home = await store.playerWorld(s.playerId);
          if (home) {
            const stars = memberOf(home, s.playerId).hero.perks.length;
            if (stars > 0) name = `${base} ★${stars}`;
          }
          return { playerId: s.playerId, name, rating: s.rating, pvpWins: s.pvpWins, pvpLosses: s.pvpLosses };
        }),
      );
      res.end(JSON.stringify({ entries }));
      return;
    }

    const combatMatch = path.match(/^\/v1\/combats\/([0-9a-f-]+)$/);
    if (req.method === "GET" && combatMatch) {
      let playerId: string;
      if (options.auth) {
        try {
          playerId = (await authenticate(req)).playerId;
        } catch {
          res.statusCode = 401;
          res.end(JSON.stringify({ code: "unauthorized", message: "невалидный или отсутствующий токен" }));
          return;
        }
      } else {
        playerId = ANON_PLAYER_ID;
      }
      const entry = await store.getCombat(combatMatch[1]!);
      // PvP-арена (issue #8): бой видят оба участника; владельцу — actor "player",
      // сопернику — actor "enemy-1" (маппинг через pvpPlayers порядком).
      const pvpYouActorId =
        entry?.pvp && entry.pvpPlayers
          ? entry.pvpPlayers[0] === playerId
            ? "player"
            : entry.pvpPlayers[1] === playerId
              ? "enemy-1"
              : undefined
          : undefined;
      const allowed =
        entry &&
        (entry.playerId === playerId ||
          pvpYouActorId !== undefined ||
          // Участник отряда мира боя (кооп/PvE) — прежняя логика.
          ((await store.get(entry.worldId))?.memberIds.includes(playerId) ?? false));
      if (!entry || !allowed) {
        res.statusCode = 404;
        res.end(JSON.stringify({ code: "combat_not_found", message: "бой не найден" }));
        return;
      }
      res.end(JSON.stringify(buildCombatView(entry, pvpYouActorId)));
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: "не найдено" }));
  });

  // WebSocket push (issue 13): подписка привязана к миру и владельцу.
  // Подключение: ws://…/v1/events?worldId=<uuid>[&token=<jwt>]
  const wss = new WebSocketServer({ server, path: "/v1/events" });
  wss.on("connection", (ws, req) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const worldId = url.searchParams.get("worldId");
      if (!worldId) {
        ws.close(4400, "worldId обязателен");
        return;
      }
      let playerId = ANON_PLAYER_ID;
      if (options.auth) {
        const token = url.searchParams.get("token");
        try {
          const fakeReq = { headers: { authorization: token ? `Bearer ${token}` : undefined } } as IncomingMessage;
          playerId = (await authenticate(fakeReq)).playerId;
        } catch {
          ws.close(4401, "невалидный токен");
          return;
        }
      }
      const state = await store.get(worldId);
      if (!state || !state.memberIds.includes(playerId)) {
        ws.close(4403, "мир не найден или чужой");
        return;
      }
      const unsubscribe = store.subscribe(worldId, (event) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
      });
      ws.on("close", unsubscribe);
    })();
  });

  return server;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

const TOKEN_TTL_SECONDS = 30 * 24 * 3600;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseAuthBody(raw: string): { email: string; password: string; name?: string } | null {
  try {
    const body = JSON.parse(raw) as { email?: unknown; password?: unknown; name?: unknown };
    if (typeof body.email !== "string" || typeof body.password !== "string") return null;
    if (!EMAIL_RE.test(body.email) || body.password.length < 8 || body.password.length > 72) {
      return null;
    }
    return {
      email: body.email,
      password: body.password,
      ...(typeof body.name === "string" ? { name: body.name } : {}),
    };
  } catch {
    return null;
  }
}

function issueToken(playerId: string, email: string, secret: string): string {
  const now = Math.floor(Date.now() / 1000);
  return signJwt(
    { sub: playerId, email, iat: now, exp: now + TOKEN_TTL_SECONDS },
    { alg: "HS256", secret },
  );
}

// Запуск напрямую (node dist/main.js), не при импорте из тестов.
const invokedDirectly =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (invokedDirectly) {
  void (async () => {
    const auth = authFromEnv(process.env);
    const persistence = await createPersistence(process.env);
    // Каталог игроков own-режима: в БД при DATABASE_URL, иначе in-memory.
    const players =
      auth?.mode === "own" && process.env.DATABASE_URL
        ? new PostgresPlayerDirectory(process.env.DATABASE_URL)
        : new MemoryPlayerDirectory();
    const server = createGameServer({
      ...(auth ? { auth } : {}),
      persistence,
      players,
    }).listen(PORT, () => {
      console.log(`[game-server] слушает :${PORT}${auth ? ` (auth: ${auth.mode})` : " (без auth, anon-режим)"}`);
    });

    // Graceful shutdown: закрываем HTTP, пулы PG и выходим (иначе пулы
    // держат процесс живым; оркестратор прибьёт SIGKILL через таймаут).
    const closeable = (x: unknown): { close?: () => Promise<void> } =>
      x as { close?: () => Promise<void> };
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.on(signal, () => {
        console.log(`[game-server] ${signal}: завершение...`);
        server.close(() => {
          void Promise.all([
            closeable(persistence).close?.(),
            closeable(players).close?.(),
          ]).finally(() => process.exit(0));
        });
        // Зависшее закрытие (например, живой WS) не должно блокировать
        // рестарт пода: форс-выход успешным кодом — данные сброшены
        // по команде, опасности рассинхрона нет.
        setTimeout(() => process.exit(0), 5_000).unref();
      });
    }
  })();
}

/**
 * Конфиг auth из env (issue 23 добавляет own-режим):
 *  AUTH_MODE=own + AUTH_SECRET → собственный auth (выпуск HS256-токенов,
 *    каталог игроков — в БД при DATABASE_URL, иначе in-memory);
 *  иначе Supabase: RS256 через SUPABASE_URL (JWKS) или HS256 через
 *  SUPABASE_JWT_SECRET; ничего нет — анонимный режим.
 */
function authFromEnv(env: NodeJS.ProcessEnv): AuthConfig | undefined {
  const audience = env.SUPABASE_AUDIENCE ?? "authenticated";
  if (env.AUTH_MODE === "own") {
    if (!env.AUTH_SECRET) throw new Error("AUTH_MODE=own требует AUTH_SECRET");
    return { mode: "own", secret: env.AUTH_SECRET };
  }
  if (env.SUPABASE_URL) {
    const base = env.SUPABASE_URL.replace(/\/$/, "");
    return {
      mode: "rs256",
      jwksUrl: `${base}/auth/v1/.well-known/jwks.json`,
      issuer: `${base}/auth/v1`,
      audience,
    };
  }
  if (env.SUPABASE_JWT_SECRET) {
    return { mode: "hs256", secret: env.SUPABASE_JWT_SECRET, audience };
  }
  return undefined;
}
