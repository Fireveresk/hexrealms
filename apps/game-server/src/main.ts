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

const PORT = Number(process.env.PORT ?? 7101);

export function createGameServer() {
  const store = new WorldStore();
  const handler = new CommandHandler(store);

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;

    res.setHeader("content-type", "application/json");

    if (req.method === "GET" && path === "/v1/health") {
      res.end(JSON.stringify({ ok: true, protocolVersion: PROTOCOL_VERSION }));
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
  createGameServer().listen(PORT, () => {
    console.log(`[game-server] слушает :${PORT}`);
  });
}
