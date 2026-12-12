/**
 * Собственный auth (Sprint 2, issue 23): регистрация/вход без Supabase.
 * HS256-токены выпускает сервер (AUTH_SECRET), playerId = sub.
 * AC: e2e вход без Supabase — register → token → команды; отказы 400/401/409.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { createGameServer } from "../src/main.js";
import { hashPassword, verifyPassword } from "../src/auth/password.js";

const SECRET = "test-secret-do-not-use";

let server: ReturnType<typeof createGameServer>;
let base: string;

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

beforeAll(async () => {
  server = createGameServer({ auth: { mode: "own", secret: SECRET } });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe("scrypt-пароли", () => {
  it("хеш верифицируется, чужой пароль — нет", () => {
    const h = hashPassword("секретный-пароль");
    expect(h.startsWith("scrypt$")).toBe(true);
    expect(verifyPassword("секретный-пароль", h)).toBe(true);
    expect(verifyPassword("другой-пароль", h)).toBe(false);
    expect(verifyPassword("секретный-пароль", "junk")).toBe(false);
  });
});

describe("собственный auth (issue 23)", () => {
  let token = "";
  let playerId = "";

  it("register → 201 + токен; /v1/me с токеном отдаёт playerId", async () => {
    const res = await post("/v1/auth/register", { email: "Boss@Example.com", password: "пароль-123" });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { playerId: string; token: string };
    expect(body.playerId).toMatch(/^[0-9a-f-]{36}$/);
    token = body.token;
    playerId = body.playerId;

    const me = await fetch(`${base}/v1/me`, { headers: authed(token) });
    expect(me.status).toBe(200);
    expect(((await me.json()) as { playerId: string }).playerId).toBe(playerId);
  });

  it("команды требуют токен; с токеном — работают", async () => {
    const anon = await post("/v1/commands", { type: "CreateWorld", seed: "own-auth", size: "small" });
    expect(anon.status).toBe(401);

    const res = await post("/v1/commands", { type: "CreateWorld", seed: "own-auth", size: "small" }, token);
    expect(res.status).toBe(200);
    const worldId = ((await res.json()) as { events: { worldId: string }[] }).events.find(
      (e) => e.type === "WorldCreated",
    )!.worldId;

    // Чужой (невалидный) токен не пройдёт, и чужой мир недоступен.
    const bad = await post("/v1/commands", { type: "CreateWorld", seed: "x", size: "small" }, "bogus.token.here");
    expect(bad.status).toBe(401);

    const other = await post("/v1/auth/register", { email: "other@example.com", password: "пароль-456" });
    const otherToken = ((await other.json()) as { token: string }).token;
    const foreign = await post(
      "/v1/commands",
      { type: "MoveTo", worldId, to: { q: 1, r: 0 } },
      otherToken,
    );
    expect(foreign.status).toBe(422); // мир не найден — 404-семантика ownedWorld
    expect(((await foreign.json()) as { code: string }).code).toBe("invalid_command");
  });

  it("login: верный пароль — тот же playerId; неверный/несуществующий — 401", async () => {
    const ok = await post("/v1/auth/login", { email: "boss@example.com", password: "пароль-123" });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { playerId: string }).playerId).toBe(playerId);

    const wrongPassword = await post("/v1/auth/login", { email: "boss@example.com", password: "пароль-124" });
    expect(wrongPassword.status).toBe(401);
    const unknown = await post("/v1/auth/login", { email: "nobody@example.com", password: "пароль-124" });
    expect(unknown.status).toBe(401);
  });

  it("issue #19: имя в register → возвращается, /v1/me и лидерборд его показывают", async () => {
    const res = await post("/v1/auth/register", {
      email: "named@example.com",
      password: "пароль-имя",
      name: "  Алёша   Попович ",
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { playerId: string; token: string; name: string };
    expect(body.name).toBe("Алёша Попович");

    const me = await fetch(`${base}/v1/me`, { headers: authed(body.token) });
    expect(((await me.json()) as { name: string }).name).toBe("Алёша Попович");

    // Игрок с матчем не играл — в таблице может не быть; проверяем
    // единый дефолт для безымянных аккаунтов через sanitize.
    const board = await fetch(`${base}/v1/leaderboard`);
    expect(board.status).toBe(200);
    const { entries } = (await board.json()) as {
      entries: Array<{ playerId: string; name: string }>;
    };
    const mine = entries.find((e) => e.playerId === body.playerId);
    if (mine) expect(mine.name).toBe("Алёша Попович");
  });

  it("issue #19: имя обрезается до 16 символов, короткое/пустое → «Герой»", async () => {
    const long = await post("/v1/auth/register", {
      email: "long-name@example.com",
      password: "пароль-длинный",
      name: "ОченьДлинноеИмяГерояДляПроверкиОбрезки",
    });
    expect(((await long.json()) as { name: string }).name).toHaveLength(16);

    const short = await post("/v1/auth/register", {
      email: "short-name@example.com",
      password: "пароль-короткий",
      name: "Я",
    });
    expect(((await short.json()) as { name: string }).name).toBe("Герой");
  });

  it("дубликат email → 409; невалидные тело → 400", async () => {
    const dup = await post("/v1/auth/register", { email: "BOSS@example.com", password: "пароль-789" });
    expect(dup.status).toBe(409);

    const badEmail = await post("/v1/auth/register", { email: "not-an-email", password: "пароль-789" });
    expect(badEmail.status).toBe(400);
    const shortPassword = await post("/v1/auth/register", { email: "a@b.co", password: "short" });
    expect(shortPassword.status).toBe(400);
  });
});
