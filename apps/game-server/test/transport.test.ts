/**
 * Интеграционные тесты спайка транспорта (spike 8):
 * REST-команды, WS-push, fog of war на сервере, replay событий.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import {
  WORLD_RADIUS_BY_SIZE,
  hexDistance,
} from "@hexrealms/game-domain";
import type { DomainEvent, WorldView } from "@hexrealms/game-contracts";
import { createGameServer } from "../src/main.js";
import { CommandHandler } from "../src/commands.js";
import { WorldStore, VISIBLE_RADIUS, buildWorldView } from "../src/store.js";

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

  it("WS-подписка получает доменные события", async () => {
    const ws = new WebSocket(`ws://localhost:${(server.address() as AddressInfo).port}/v1/events`);
    const received: DomainEvent[] = [];
    ws.onmessage = (m) => received.push(JSON.parse(String(m.data)) as DomainEvent);
    await new Promise((resolve) => (ws.onopen = resolve));

    await fetch(`${base}/v1/commands`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "CreateWorld", seed: "ws-test", size: "small" }),
    });

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(received.some((e) => e.type === "WorldCreated")).toBe(true);
    ws.close();
  });
});

describe("fog of war: сервер не отдаёт скрытое", () => {
  it("view содержит только explored/visible; события — только в visible", () => {
    const store = new WorldStore();
    const state = store.createWorld("fog-test", "small");
    const view = buildWorldView(state);

    // Ни одного unknown и ничего за пределами explored.
    expect(view.hexes.every((h) => h.fog !== "unknown")).toBe(true);
    const exploredCount = state.explored.size;
    expect(view.hexes.length).toBe(exploredCount);

    // События присутствуют только в зоне видимости.
    for (const h of view.hexes) {
      if (h.event) {
        expect(h.fog).toBe("visible");
        expect(hexDistance(h, state.playerPosition)).toBeLessThanOrEqual(VISIBLE_RADIUS);
      }
    }

    // После хода explored растёт, но всё ещё меньше карты.
    const handler = new CommandHandler(store);
    handler.execute({
      type: "MoveTo",
      worldId: state.worldId,
      to: { q: 1, r: 0 },
    });
    const view2 = buildWorldView(state);
    expect(view2.hexes.length).toBeGreaterThan(view.hexes.length);
    expect(view2.hexes.length).toBe(state.explored.size);
  });
});

describe("event sourcing: replay", () => {
  it("состояние из журнала == живое состояние", () => {
    const store = new WorldStore();
    const state = store.createWorld("replay-test", "small");
    const handler = new CommandHandler(store);

    handler.execute({ type: "MoveTo", worldId: state.worldId, to: { q: 1, r: 0 } });
    handler.execute({ type: "MoveTo", worldId: state.worldId, to: { q: 2, r: 0 } });

    const eventId = [...state.pendingEvents.keys()][0]!;
    handler.execute({ type: "ResolveEvent", worldId: state.worldId, eventId });

    const replayed = store.replay(state.worldId);
    expect(replayed.playerPosition).toEqual(state.playerPosition);
    expect(replayed.gold).toBe(state.gold);
    expect(replayed.experience).toBe(state.experience);
    expect([...replayed.resolvedEvents]).toEqual([...state.resolvedEvents]);
    expect(replayed.explored.size).toBe(state.explored.size);
  });

  it("ResolveEvent дважды → 422 event_not_found", () => {
    const store = new WorldStore();
    const state = store.createWorld("double-resolve", "small");
    const handler = new CommandHandler(store);
    const eventId = [...state.pendingEvents.keys()][0]!;

    const first = handler.execute({ type: "ResolveEvent", worldId: state.worldId, eventId });
    expect(first.ok).toBe(true);
    const second = handler.execute({ type: "ResolveEvent", worldId: state.worldId, eventId });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.rejection.code).toBe("event_not_found");
  });
});
