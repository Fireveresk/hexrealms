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
import { CommandHandler } from "./commands.js";
import { WorldStore, buildWorldView } from "./store.js";
import { AuthError, verifyJwt, type VerifyOptions } from "./auth/jwt.js";
import { createJwksClient, type FetchLike } from "./auth/jwks.js";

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
}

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
  const store = new WorldStore();
  const handler = new CommandHandler(store);

  const getJwks = createJwksClient(
    options.jwksFetch ??
      ((url: string) => fetch(url) as Promise<{ ok: boolean; json: () => Promise<unknown> }>),
  );

  /** Верификация токена по конфигу. Бросает AuthError. */
  async function authenticate(req: IncomingMessage): Promise<AuthContext> {
    const auth = options.auth;
    if (!auth) throw new AuthError("jwks_fetch_failed"); // auth не настроен — 503 выше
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
      const result = handler.execute(parsed.data);
      if (!result.ok) {
        res.statusCode = 422;
        res.end(JSON.stringify(result.rejection));
        return;
      }
      res.end(JSON.stringify({ ok: true, events: result.events }));
      return;
    }

    const viewMatch = path.match(/^\/v1\/worlds\/([0-9a-f-]+)\/view$/);
    if (req.method === "GET" && viewMatch) {
      const state = store.get(viewMatch[1]!);
      if (!state) {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "мир не найден" }));
        return;
      }
      res.end(JSON.stringify(buildWorldView(state)));
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: "не найдено" }));
  });

  // WebSocket push: все доменные события всем подписчикам (спайк-уровень;
  // фильтрация по миру/игроку — Sprint 1).
  const wss = new WebSocketServer({ server, path: "/v1/events" });
  const sockets = new Set<WebSocket>();
  wss.on("connection", (ws) => {
    sockets.add(ws);
    ws.on("close", () => sockets.delete(ws));
  });
  store.subscribe((event) => {
    const data = JSON.stringify(event);
    for (const ws of sockets) {
      if (ws.readyState === ws.OPEN) ws.send(data);
    }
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
  const auth = authFromEnv(process.env);
  createGameServer(auth ? { auth } : {}).listen(PORT, () => {
    console.log(`[game-server] слушает :${PORT}${auth ? ` (auth: ${auth.mode})` : " (без auth)"}`);
  });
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
