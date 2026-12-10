/**
 * Авторитетный игровой сервер (спайк транспорта, spike 8).
 * POST /v1/commands — команды; GET /v1/worlds/:id/view — проекция;
 * WS /v1/events — push доменных событий.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import { CommandSchema, PROTOCOL_VERSION, type CombatView } from "@hexrealms/game-contracts";
import { currentActor } from "@hexrealms/game-domain";
import { CommandHandler } from "./commands.js";
import { WorldStore, buildWorldView, type CombatEntry } from "./store.js";
import { AuthError, verifyJwt, type VerifyOptions } from "./auth/jwt.js";
import { createJwksClient, type FetchLike } from "./auth/jwks.js";
import {
  MemoryPersistence,
  createPersistence,
  type Persistence,
} from "./persistence/index.js";

const PORT = Number(process.env.PORT ?? 7101);

export interface AuthConfig {
  /** rs256: jwksUrl + fetch; hs256: secret. */
  mode: "rs256" | "hs256";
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
}

/** playerId для анонимного режима (auth не сконфигурирован). */
export const ANON_PLAYER_ID = "00000000-0000-0000-0000-000000000000";

export interface AuthContext {
  playerId: string;
  claims: Record<string, unknown>;
}

/** Проекция активного боя для клиента (issues 14–16). */
function buildCombatView(entry: CombatEntry): CombatView {
  return {
    combatId: entry.combatId,
    worldId: entry.worldId,
    state: entry.combat.phase,
    round: entry.combat.round,
    actors: entry.combat.actors.map((a) => ({
      id: a.id,
      name: a.name,
      side: a.side,
      hp: a.hp,
      maxHp: a.maxHp,
    })),
    currentActorId: currentActor(entry.combat)?.id ?? null,
    log: entry.combat.log,
  };
}

function bearerToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return null;
  return header.slice("Bearer ".length).trim() || null;
}

export function createGameServer(options: GameServerOptions = {}) {
  const store = new WorldStore(options.persistence ?? new MemoryPersistence());
  const handler = new CommandHandler(store);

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
    if (auth.mode === "hs256") {
      verifyOpts.secret = auth.secret!;
    } else {
      if (!auth.jwksUrl) throw new AuthError("jwks_fetch_failed");
      verifyOpts.jwks = await getJwks(auth.jwksUrl);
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

    if (req.method === "GET" && path === "/v1/me") {
      if (!options.auth) {
        res.statusCode = 503;
        res.end(JSON.stringify({ error: "auth не настроен (SUPABASE_URL или SUPABASE_JWT_SECRET)" }));
        return;
      }
      try {
        const ctx = await authenticate(req);
        res.end(JSON.stringify({ playerId: ctx.playerId }));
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
      // Issue 10: владение миром; чужой мир неотличен от несуществующего.
      if (!state || state.playerId !== playerId) {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "мир не найден" }));
        return;
      }
      res.end(JSON.stringify(buildWorldView(state)));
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
      const entry = store.getCombat(combatMatch[1]!);
      if (!entry || entry.playerId !== playerId) {
        res.statusCode = 404;
        res.end(JSON.stringify({ code: "combat_not_found", message: "бой не найден" }));
        return;
      }
      res.end(JSON.stringify(buildCombatView(entry)));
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
      if (!state || state.playerId !== playerId) {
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

// Запуск напрямую (node dist/main.js), не при импорте из тестов.
const invokedDirectly =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (invokedDirectly) {
  void (async () => {
    const auth = authFromEnv(process.env);
    const persistence = await createPersistence(process.env);
    createGameServer({ ...(auth ? { auth } : {}), persistence }).listen(PORT, () => {
      console.log(`[game-server] слушает :${PORT}${auth ? ` (auth: ${auth.mode})` : " (без auth, anon-режим)"}`);
    });
  })();
}

/** Конфиг auth из env: RS256 через Supabase URL или HS256 через JWT secret. */
function authFromEnv(env: NodeJS.ProcessEnv): AuthConfig | undefined {
  const audience = env.SUPABASE_AUDIENCE ?? "authenticated";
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
