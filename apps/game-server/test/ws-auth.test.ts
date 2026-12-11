/**
 * Авторизация WS-слушателя (Sprint 4, issue #9): в own-режиме лента
 * /v1/events требует валидный токен участника мира.
 * AC: без токена — 4401; чужой/невалидный токен — 4401/4403; участник
 * отряда подписывается успешно и получает события своего мира; события
 * чужого мира через чужой worldId не доходят.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { createGameServer } from "../src/main.js";

const SECRET = "ws-auth-test-secret";

let server: ReturnType<typeof createGameServer>;
let base: string;
let wsBase: string;

async function register(email: string): Promise<string> {
  const res = await fetch(`${base}/v1/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "пароль-123456" }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { token: string }).token;
}

async function createWorld(token: string, seed: string): Promise<string> {
  const res = await fetch(`${base}/v1/commands`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ type: "CreateWorld", seed, size: "small" }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { events: Array<{ type: string; worldId: string }> };
  return body.events.find((e) => e.type === "WorldCreated")!.worldId;
}

/** Подключается к ленте и ждёт закрытия; возвращает код (4401/4403…). */
async function connectExpectClose(query: string): Promise<number> {
  const ws = new WebSocket(`${wsBase}/v1/events?${query}`);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("close не пришёл за 3s")), 3000);
    ws.onclose = (e) => {
      clearTimeout(timer);
      resolve(e.code);
    };
  });
}

/** Подключается к ленте и ждёт открытия; возвращает сокет. */
async function connectExpectOpen(query: string): Promise<WebSocket> {
  const ws = new WebSocket(`${wsBase}/v1/events?${query}`);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("open не пришёл за 3s")), 3000);
    ws.onopen = () => {
      clearTimeout(timer);
      resolve();
    };
    ws.onclose = () => {
      clearTimeout(timer);
      reject(new Error("сокет закрыт вместо открытия"));
    };
  });
  return ws;
}

beforeAll(async () => {
  server = createGameServer({ auth: { mode: "own", secret: SECRET } });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as AddressInfo).port;
  base = `http://localhost:${port}`;
  wsBase = `ws://localhost:${port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe("авторизация WS-ленты (issue #9)", () => {
  it("без токена и с невалидным токеном — 4401", async () => {
    const worldId = await createWorld(await register("ws-a1@hex.test"), "ws-a1");
    await expect(connectExpectClose(`worldId=${worldId}`)).resolves.toBe(4401);
    await expect(
      connectExpectClose(`worldId=${worldId}&token=${encodeURIComponent("bogus.token.here")}`),
    ).resolves.toBe(4401);
  });

  it("валидный токен не-участника к чужому миру — 4403", async () => {
    const owner = await register("ws-b1@hex.test");
    const stranger = await register("ws-b2@hex.test");
    const worldId = await createWorld(owner, "ws-b1");
    await expect(
      connectExpectClose(`worldId=${worldId}&token=${encodeURIComponent(stranger)}`),
    ).resolves.toBe(4403);
  });

  it("участник подписывается и получает события своего мира; чужой мир не течёт", async () => {
    const owner = await register("ws-c1@hex.test");
    const worldA = await createWorld(owner, "ws-c1");
    const worldB = await createWorld(owner, "ws-c2");

    const sub = await connectExpectOpen(`worldId=${worldA}&token=${encodeURIComponent(owner)}`);

    const received: string[] = [];
    sub.onmessage = (m) => {
      received.push((JSON.parse(String(m.data)) as { type: string }).type);
    };

    // Событие в мире A — доходит подписчику A.
    await fetch(`${base}/v1/commands`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${owner}` },
      body: JSON.stringify({ type: "MoveTo", worldId: worldA, to: { q: 1, r: 0 } }),
    });
    // Событие мира B — подписчику A не уходит.
    await fetch(`${base}/v1/commands`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${owner}` },
      body: JSON.stringify({ type: "MoveTo", worldId: worldB, to: { q: 1, r: 0 } }),
    });
    await new Promise((r) => setTimeout(r, 500));
    expect(received).toContain("HexEntered");
    expect(received.filter((t) => t === "HexEntered")).toHaveLength(1);
    sub.close();
  });
});
