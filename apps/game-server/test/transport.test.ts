/**
 * Интеграционные тесты спайка транспорта (spike 8):
 * REST-команды, WS-push, fog of war на сервере, replay событий.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import {
  WORLD_RADIUS_BY_SIZE,
  findPath,
  hexDistance,
  hexKey,
} from "@hexrealms/game-domain";
import type { DomainEvent, WorldView } from "@hexrealms/game-contracts";
import { createGameServer } from "../src/main.js";
import { CommandHandler } from "../src/commands.js";
import { WorldStore, VISIBLE_RADIUS, buildWorldView, memberOf } from "../src/store.js";
import { MemoryPersistence } from "../src/persistence/index.js";

let server: ReturnType<typeof createGameServer>;
let base: string;

beforeAll(async () => {
  server = createGameServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  base = `http://localhost:${port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe("REST транспорт", () => {
  it("health отдаёт protocolVersion", async () => {
    const res = await fetch(`${base}/v1/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; protocolVersion: number };
    expect(body.ok).toBe(true);
    expect(body.protocolVersion).toBe(1);
  });

  it("невалидная команда → 400 со схемными ошибками", async () => {
    const res = await fetch(`${base}/v1/commands`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "MoveTo", to: { q: 1, r: 0 } }),
    });
    expect(res.status).toBe(400);
  });

  it("полный цикл: create → view → move legal → move illegal (422)", async () => {
    const createRes = await fetch(`${base}/v1/commands`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "CreateWorld", seed: "transport-test", size: "small" }),
    });
    expect(createRes.status).toBe(200);
    const { events } = (await createRes.json()) as { events: DomainEvent[] };
    const created = events.find((e) => e.type === "WorldCreated");
    expect(created).toBeDefined();

    const worldId = (created as Extract<DomainEvent, { type: "WorldCreated" }>).worldId;

    const viewRes = await fetch(`${base}/v1/worlds/${worldId}/view`);
    const view = (await viewRes.json()) as WorldView;
    // Видим только explored зону, не всю карту.
    const totalTiles = 3 * WORLD_RADIUS_BY_SIZE.small * (WORLD_RADIUS_BY_SIZE.small + 1) + 1;
    expect(view.hexes.length).toBeLessThan(totalTiles);
    expect(view.hexes.length).toBeGreaterThan(0);
    for (const h of view.hexes) {
      expect(["visible", "explored"]).toContain(h.fog);
      expect(h.terrain).toBeDefined();
    }

    const moveRes = await fetch(`${base}/v1/commands`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "MoveTo", worldId, to: { q: 1, r: 0 } }),
    });
    expect(moveRes.status).toBe(200);
    const moveBody = (await moveRes.json()) as { events: DomainEvent[] };
    expect(moveBody.events[0]!.type).toBe("HexEntered");

    const illegal = await fetch(`${base}/v1/commands`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "MoveTo", worldId, to: { q: 5, r: 5 } }),
    });
    expect(illegal.status).toBe(422);
    const rej = (await illegal.json()) as { code: string };
    expect(rej.code).toBe("not_adjacent");

    const view2 = (await (await fetch(`${base}/v1/worlds/${worldId}/view`)).json()) as WorldView;
    expect(view2.playerPosition).toEqual({ q: 1, r: 0 });
  });

  it("WS-подписка получает события ТОЛЬКО своего мира (issue 13)", async () => {
    // Первый мир — подписываемся на него; второй — контроль чужих событий.
    const mk = async (seed: string) => {
      const res = await fetch(`${base}/v1/commands`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "CreateWorld", seed, size: "small" }),
      });
      const { events } = (await res.json()) as { events: DomainEvent[] };
      return (events.find((e) => e.type === "WorldCreated") as Extract<DomainEvent, { type: "WorldCreated" }>).worldId;
    };
    const worldA = await mk("ws-test-a");
    const worldB = await mk("ws-test-b");

    const ws = new WebSocket(
      `ws://localhost:${(server.address() as AddressInfo).port}/v1/events?worldId=${worldA}`,
    );
    const received: DomainEvent[] = [];
    ws.onmessage = (m) => received.push(JSON.parse(String(m.data)) as DomainEvent);
    await new Promise((resolve) => (ws.onopen = resolve));

    // Событие в мире A (доступно) и в мире B (не должно прийти).
    await fetch(`${base}/v1/commands`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "MoveTo", worldId: worldA, to: { q: 1, r: 0 } }),
    });
    await fetch(`${base}/v1/commands`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "MoveTo", worldId: worldB, to: { q: 1, r: 0 } }),
    });

    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(received.some((e) => e.type === "HexEntered")).toBe(true);
    expect(received.every((e) => e.worldId === worldA)).toBe(true);
    ws.close();
  });

  it("WS без worldId → закрытие 4400", async () => {
    const ws = new WebSocket(`ws://localhost:${(server.address() as AddressInfo).port}/v1/events`);
    const code = await new Promise<number>((resolve) => {
      ws.onclose = (e) => resolve(e.code);
    });
    expect(code).toBe(4400);
  });
});

describe("fog of war: сервер не отдаёт скрытое", () => {
  it("view содержит только explored/visible; события — только в visible", async () => {
    const store = new WorldStore();
    const state = await store.createWorld("anon", "fog-test", "small");
    const view = buildWorldView(state);

    // Ни одного unknown и ничего за пределами explored.
    expect(view.hexes.every((h) => h.fog !== "unknown")).toBe(true);
    const exploredCount = state.explored.size;
    expect(view.hexes.length).toBe(exploredCount);

    // События присутствуют только в зоне видимости.
    for (const h of view.hexes) {
      if (h.event) {
        expect(h.fog).toBe("visible");
        expect(hexDistance(h, memberOf(state, "anon").position)).toBeLessThanOrEqual(VISIBLE_RADIUS);
      }
    }

    // После хода explored растёт, но всё ещё меньше карты.
    const handler = new CommandHandler(store);
    await handler.execute(
      { type: "MoveTo", worldId: state.worldId, to: { q: 1, r: 0 } },
      "anon",
    );
    const view2 = buildWorldView(state);
    expect(view2.hexes.length).toBeGreaterThan(view.hexes.length);
    expect(view2.hexes.length).toBe(state.explored.size);
  });
});

describe("event sourcing: replay", () => {
  it("состояние из журнала == живое состояние", async () => {
    const store = new WorldStore();
    const state = await store.createWorld("anon", "replay-test", "small");
    const handler = new CommandHandler(store);

    await handler.execute({ type: "MoveTo", worldId: state.worldId, to: { q: 1, r: 0 } }, "anon");
    await handler.execute({ type: "MoveTo", worldId: state.worldId, to: { q: 2, r: 0 } }, "anon");

    // Issue 14: ResolveEvent требует стоять на гексе события; берём наградный
    // kind (не battle/dungeon), чтобы событие джерналилось по-старому.
    // Дорога — честными MoveTo, чтобы позиция попала в журнал (паритет replay).
    const node = state.map.events.find((e) => e.kind !== "battle" && e.kind !== "dungeon")!;
    const path = findPath(memberOf(state, "anon").position, node, {
      isPassable: (h) => state.map.tiles[hexKey(h)]?.passable ?? false,
    });
    expect(path).not.toBeNull();
    for (const step of path!.slice(1)) {
      await handler.execute({ type: "MoveTo", worldId: state.worldId, to: step }, "anon");
    }
    const eventId = node.id;
    await handler.execute({ type: "ResolveEvent", worldId: state.worldId, eventId }, "anon");

    const replayed = store.replay(state.worldId, store.getEvents(state.worldId));
    expect(replayed.members["anon"]!.position).toEqual(memberOf(state, "anon").position);
    expect(replayed.members["anon"]!.gold).toBe(memberOf(state, "anon").gold);
    expect(replayed.members["anon"]!.experience).toBe(memberOf(state, "anon").experience);
    expect([...replayed.resolvedEvents]).toEqual([...state.resolvedEvents]);
    expect(replayed.explored.size).toBe(state.explored.size);
  });

  it("ResolveEvent дважды → 422 event_not_found", async () => {
    const store = new WorldStore();
    const state = await store.createWorld("anon", "double-resolve", "small");
    const handler = new CommandHandler(store);
    // Issue 14: стоим на гексе события; наградный kind — разрешение сразу.
    const node = state.map.events.find((e) => e.kind !== "battle" && e.kind !== "dungeon")!;
    memberOf(state, "anon").position = { q: node.q, r: node.r };
    const eventId = node.id;

    const first = await handler.execute({ type: "ResolveEvent", worldId: state.worldId, eventId }, "anon");
    expect(first.ok).toBe(true);
    const second = await handler.execute({ type: "ResolveEvent", worldId: state.worldId, eventId }, "anon");
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.rejection.code).toBe("event_not_found");
  });
});

describe("идемпотентность команд (issue 12)", () => {
  it("повтор команды с тем же commandId не исполняется повторно", async () => {
    const store = new WorldStore();
    const state = await store.createWorld("p1", "idem-test", "small");
    const handler = new CommandHandler(store);
    const commandId = "11111111-2222-4333-8444-555555555555";

    const cmd = {
      type: "MoveTo",
      worldId: state.worldId,
      to: { q: 1, r: 0 },
      commandId,
    } as const;

    const r1 = await handler.execute(cmd, "p1");
    const r2 = await handler.execute(cmd, "p1");
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    if (r1.ok && r2.ok) {
      expect(r2.deduplicated).toBe(true);
      expect(r2.events).toEqual(r1.events);
    }
    // HexEntered в журнале ровно одно: исполнения было одно.
    const hexes = store
      .getEvents(state.worldId)
      .filter((e) => e.type === "HexEntered");
    expect(hexes).toHaveLength(1);
    // Позиция — одна попытка движения (не две).
    expect(memberOf(state, "p1").position).toEqual({ q: 1, r: 0 });
  });

  it("команды без commandId исполняются как раньше", async () => {
    const store = new WorldStore();
    const state = await store.createWorld("p1", "idem-none", "small");
    const handler = new CommandHandler(store);
    await handler.execute({ type: "MoveTo", worldId: state.worldId, to: { q: 1, r: 0 } }, "p1");
    await handler.execute({ type: "MoveTo", worldId: state.worldId, to: { q: 2, r: 0 } }, "p1");
    const hexes = store
      .getEvents(state.worldId)
      .filter((e) => e.type === "HexEntered");
    expect(hexes).toHaveLength(2);
  });
});

describe("владение миром и resume (issues 10–11)", () => {
  it("чужой playerId не управляет миром и не видит его", async () => {
    const store = new WorldStore();
    const state = await store.createWorld("owner", "own-test", "small");
    const handler = new CommandHandler(store);

    const foreign = await handler.execute(
      { type: "MoveTo", worldId: state.worldId, to: { q: 1, r: 0 } },
      "intruder",
    );
    expect(foreign.ok).toBe(false);
    if (!foreign.ok) expect(foreign.rejection.code).toBe("invalid_command");
    expect(memberOf(state, "owner").position).toEqual({ q: 0, r: 0 });
  });

  it("resume: новый серверный процесс на той же персистентности восстанавливает мир", async () => {
    const persistence = new MemoryPersistence();

    // «Процесс 1»: создаём мир и делаем ход.
    const server1 = createGameServer({ persistence });
    await new Promise<void>((resolve) => server1.listen(0, resolve));
    const port1 = (server1.address() as AddressInfo).port;
    const createRes = await fetch(`http://localhost:${port1}/v1/commands`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "CreateWorld", seed: "resume-test", size: "small" }),
    });
    const { events } = (await createRes.json()) as { events: DomainEvent[] };
    const worldId = (events.find((e) => e.type === "WorldCreated") as Extract<DomainEvent, { type: "WorldCreated" }>).worldId;
    await fetch(`http://localhost:${port1}/v1/commands`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "MoveTo", worldId, to: { q: 1, r: 0 } }),
    });
    await new Promise((resolve) => server1.close(resolve));

    // «Процесс 2»: пустой кэш, тот же persistence — мир восстанавливается.
    const server2 = createGameServer({ persistence });
    await new Promise<void>((resolve) => server2.listen(0, resolve));
    const port2 = (server2.address() as AddressInfo).port;
    const viewRes = await fetch(`http://localhost:${port2}/v1/worlds/${worldId}/view`);
    expect(viewRes.status).toBe(200);
    const view = (await viewRes.json()) as WorldView;
    expect(view.playerPosition).toEqual({ q: 1, r: 0 });
    await new Promise((resolve) => server2.close(resolve));
  });
});
