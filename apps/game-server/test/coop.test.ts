/**
 * Кооп-комнаты (Sprint 2, issue 24): отряд в одном мире, общие ходы.
 * AC: владелец приглашает; приглашённый видит мир в /v1/worlds/mine,
 * ходит и получает события по WS; посторонний отшит; replay сохраняет состав.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";
import { createGameServer } from "../src/main.js";
import { MemoryPersistence } from "../src/persistence/index.js";
import { WorldStore } from "../src/store.js";

const SECRET = "test-secret-do-not-use";

let server: ReturnType<typeof createGameServer>;
let persistence: MemoryPersistence;
let base: string;
let wsBase: string;

function authed(token: string | null): Record<string, string> {
  return token ? { authorization: `Bearer ${token}`, "content-type": "application/json" } : { "content-type": "application/json" };
}

async function post(path: string, body: unknown, token: string | null = null): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: authed(token),
    body: JSON.stringify(body),
  });
}

async function register(email: string): Promise<{ token: string; playerId: string }> {
  const res = await post("/v1/auth/register", { email, password: "пароль-123456" });
  expect(res.status).toBe(201);
  return (await res.json()) as { token: string; playerId: string };
}

interface WsEvent {
  type: string;
  [key: string]: unknown;
}

/** Подключение к push-каналу мира; складывает входящие события в массив. */
function connectEvents(worldId: string, token: string, sink: WsEvent[]): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBase}/v1/events?worldId=${worldId}&token=${token}`);
    ws.on("message", (raw) => sink.push(JSON.parse(String(raw)) as WsEvent));
    ws.on("open", () => resolve(ws));
    ws.on("error", reject);
  });
}

function waitFor(sink: WsEvent[], predicate: (e: WsEvent) => boolean, ms = 3000): Promise<WsEvent> {
  const found = sink.find(predicate);
  if (found) return Promise.resolve(found);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("таймаут ожидания WS-события")), ms);
    const poll = setInterval(() => {
      const hit = sink.find(predicate);
      if (hit) {
        clearTimeout(timer);
        clearInterval(poll);
        resolve(hit);
      }
    }, 25);
  });
}

beforeAll(async () => {
  persistence = new MemoryPersistence();
  server = createGameServer({ auth: { mode: "own", secret: SECRET }, persistence });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as AddressInfo).port;
  base = `http://localhost:${port}`;
  wsBase = `ws://localhost:${port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe("кооп-комнаты (issue 24)", () => {
  let tokenA = "";
  let playerA = "";
  let tokenB = "";
  let playerB = "";
  let tokenC = "";
  let worldId = "";

  it("A создаёт мир; изначально отряд — только A", async () => {
    const a = await register("coop-a@example.com");
    tokenA = a.token;
    playerA = a.playerId;

    const res = await post("/v1/commands", { type: "CreateWorld", seed: "coop", size: "small" }, tokenA);
    expect(res.status).toBe(200);
    worldId = ((await res.json()) as { events: { worldId: string }[] }).events.find(
      (e) => e.type === "WorldCreated",
    )!.worldId;

    const view = await fetch(`${base}/v1/worlds/${worldId}/view`, { headers: authed(tokenA) });
    expect(view.status).toBe(200);
    expect(((await view.json()) as { memberIds: string[] }).memberIds).toEqual([playerA]);
  });

  it("A приглашает B → 200 + PartyMemberAdded; B видит мир в /v1/worlds/mine", async () => {
    const b = await register("coop-b@example.com");
    tokenB = b.token;
    playerB = b.playerId;

    const res = await post(
      "/v1/commands",
      { type: "InviteToParty", worldId, playerId: playerB },
      tokenA,
    );
    expect(res.status).toBe(200);
    const events = ((await res.json()) as { events: { type: string; memberId: string }[] }).events;
    expect(events.some((e) => e.type === "PartyMemberAdded" && e.memberId === playerB)).toBe(true);

    const mine = await fetch(`${base}/v1/worlds/mine`, { headers: authed(tokenB) });
    expect(mine.status).toBe(200);
    const list = (await mine.json()) as { worldId: string; ownerId: string }[];
    expect(list.some((w) => w.worldId === worldId && w.ownerId === playerA)).toBe(true);

    const view = await fetch(`${base}/v1/worlds/${worldId}/view`, { headers: authed(tokenB) });
    expect(view.status).toBe(200);
    expect(((await view.json()) as { memberIds: string[] }).memberIds).toContain(playerB);
  });

  it("B ходит MoveTo → событие приходит A по WS", async () => {
    const c = await register("coop-c@example.com");
    tokenC = c.token;

    const sink: WsEvent[] = [];
    const ws = await connectEvents(worldId, tokenA, sink);
    try {
      const move = await post("/v1/commands", { type: "MoveTo", worldId, to: { q: 1, r: 0 } }, tokenB);
      expect(move.status).toBe(200);

      const entered = await waitFor(sink, (e) => e.type === "HexEntered");
      expect(entered.playerId).toBe(playerB);
      expect(entered).toMatchObject({ worldId, q: 1, r: 0 });
    } finally {
      ws.close();
    }
  });

  it("C (не участник): MoveTo → 422, view → 404; B приглашает C → 422 not_owner; повтор B → already_member", async () => {
    const foreign = await post("/v1/commands", { type: "MoveTo", worldId, to: { q: 2, r: 0 } }, tokenC);
    expect(foreign.status).toBe(422);
    expect(((await foreign.json()) as { code: string }).code).toBe("invalid_command");

    const view = await fetch(`${base}/v1/worlds/${worldId}/view`, { headers: authed(tokenC) });
    expect(view.status).toBe(404);

    const notOwner = await post(
      "/v1/commands",
      { type: "InviteToParty", worldId, playerId: playerB },
      tokenB,
    );
    expect(notOwner.status).toBe(422);
    expect(((await notOwner.json()) as { code: string }).code).toBe("not_owner");

    const dup = await post(
      "/v1/commands",
      { type: "InviteToParty", worldId, playerId: playerB },
      tokenA,
    );
    expect(dup.status).toBe(422);
    expect(((await dup.json()) as { code: string }).code).toBe("already_member");

    // A в список миров C не попал.
    const mineC = await fetch(`${base}/v1/worlds/mine`, { headers: authed(tokenC) });
    expect(((await mineC.json()) as { worldId: string }[]).some((w) => w.worldId === worldId)).toBe(false);
  });

  it("replay: новый WorldStore над той же персистентностью восстанавливает состав отряда", async () => {
    const store2 = new WorldStore(persistence);
    const state = await store2.get(worldId);
    expect(state?.memberIds).toEqual([playerA, playerB]);
    expect(state?.playerId).toBe(playerA);
  });
});
