/**
 * Спайк 9: верификация Supabase JWT на Node.
 * RS256 через JWKS (режим по умолчанию для новых проектов Supabase)
 * и HS256 (legacy secret). Ключи генерируются локально — спайк
 * не требует живого проекта Supabase.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import type { AddressInfo } from "node:net";
import {
  AuthError,
  signJwt,
  verifyJwt,
  type JsonWebKeySet,
  type JsonWebKeyWithKid,
} from "../src/auth/jwt.js";
import { createJwksClient } from "../src/auth/jwks.js";
import { createGameServer } from "../src/main.js";

const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const privatePem = privateKey.export({ format: "pem", type: "pkcs8" });
const jwk = {
  ...(publicKey.export({ format: "jwk" }) as JsonWebKey),
  kid: "key-1",
  alg: "RS256",
} as JsonWebKeyWithKid;
const JWKS: JsonWebKeySet = { keys: [jwk] };

const ISSUER = "https://demo.supabase.co/auth/v1";
const AUDIENCE = "authenticated";
const SECRET = "test-secret-0123456789abcdef";
const PLAYER_ID = "11111111-2222-3333-4444-555555555555";

function baseClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sub: PLAYER_ID,
    role: "authenticated",
    iss: ISSUER,
    aud: AUDIENCE,
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...overrides,
  };
}

function rs256Token(claims: Record<string, unknown>): string {
  return signJwt(claims, { alg: "RS256", privateKey: privatePem, kid: "key-1" });
}

describe("verifyJwt: RS256 (JWKS)", () => {
  it("валидный токен проходит, отдаётся sub", () => {
    const claims = verifyJwt(rs256Token(baseClaims()), {
      jwks: JWKS,
      issuer: ISSUER,
      audience: AUDIENCE,
    });
    expect(claims.sub).toBe(PLAYER_ID);
  });

  it("подпись другим ключом → bad_signature", () => {
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const token = signJwt(baseClaims(), {
      alg: "RS256",
      privateKey: other.privateKey.export({ format: "pem", type: "pkcs8" }),
      kid: "key-1",
    });
    expect(() => verifyJwt(token, { jwks: JWKS })).toThrow(AuthError);
    try {
      verifyJwt(token, { jwks: JWKS });
    } catch (e) {
      expect((e as AuthError).code).toBe("bad_signature");
    }
  });

  it("неизвестный kid → unknown_key", () => {
    const token = signJwt(baseClaims(), { alg: "RS256", privateKey: privatePem, kid: "other" });
    try {
      verifyJwt(token, { jwks: JWKS });
      expect.unreachable();
    } catch (e) {
      expect((e as AuthError).code).toBe("unknown_key");
    }
  });

  it("просроченный токен → expired", () => {
    const now = Math.floor(Date.now() / 1000);
    const token = rs256Token(baseClaims({ exp: now - 10 }));
    try {
      verifyJwt(token, { jwks: JWKS, now });
      expect.unreachable();
    } catch (e) {
      expect((e as AuthError).code).toBe("expired");
    }
  });

  it("несовпадение iss/aud → bad_issuer / bad_audience", () => {
    const token = rs256Token(baseClaims());
    try {
      verifyJwt(token, { jwks: JWKS, issuer: "https://evil.example/auth/v1" });
      expect.unreachable();
    } catch (e) {
      expect((e as AuthError).code).toBe("bad_issuer");
    }
    try {
      verifyJwt(token, { jwks: JWKS, audience: "service_role" });
      expect.unreachable();
    } catch (e) {
      expect((e as AuthError).code).toBe("bad_audience");
    }
  });

  it("искажённая подпись/полезная нагрузка → ошибка верификации", () => {
    const token = rs256Token(baseClaims());
    const [h, p] = token.split(".");
    const tampered = `${h}.${p}x.${token.split(".")[2]}`;
    expect(() => verifyJwt(tampered, { jwks: JWKS })).toThrow(AuthError);
  });

  it("мусор → malformed", () => {
    try {
      verifyJwt("not-a-jwt", { jwks: JWKS });
      expect.unreachable();
    } catch (e) {
      expect((e as AuthError).code).toBe("malformed");
    }
  });
});

describe("verifyJwt: HS256 (legacy secret)", () => {
  it("валидный токен проходит", () => {
    const token = signJwt(baseClaims(), { alg: "HS256", secret: SECRET });
    const claims = verifyJwt(token, { secret: SECRET });
    expect(claims.sub).toBe(PLAYER_ID);
  });

  it("другой secret → bad_signature", () => {
    const token = signJwt(baseClaims(), { alg: "HS256", secret: SECRET });
    try {
      verifyJwt(token, { secret: "wrong-secret" });
      expect.unreachable();
    } catch (e) {
      expect((e as AuthError).code).toBe("bad_signature");
    }
  });
});

describe("JWKS-клиент", () => {
  it("кэширует в пределах TTL и обновляет после", async () => {
    let calls = 0;
    let virtualNow = 1_000_000;
    const fetchImpl = async () => {
      calls++;
      return { ok: true, json: async () => JWKS };
    };
    const getJwks = createJwksClient(fetchImpl, 10_000, () => virtualNow);

    await getJwks("https://demo.supabase.co/auth/v1/.well-known/jwks.json");
    await getJwks("https://demo.supabase.co/auth/v1/.well-known/jwks.json");
    expect(calls).toBe(1);

    virtualNow += 11_000; // TTL истёк
    await getJwks("https://demo.supabase.co/auth/v1/.well-known/jwks.json");
    expect(calls).toBe(2);
  });
});

describe("HTTP: защищённый /v1/me", () => {
  let server: ReturnType<typeof createGameServer>;
  let base: string;

  const jwksFetch = async () => ({ ok: true, json: async () => JWKS });

  beforeAll(async () => {
    server = createGameServer({
      auth: { mode: "rs256", jwksUrl: `${ISSUER}/.well-known/jwks.json`, issuer: ISSUER, audience: AUDIENCE },
      jwksFetch,
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("без токена → 401 unauthorized", async () => {
    const res = await fetch(`${base}/v1/me`);
    expect(res.status).toBe(401);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("unauthorized");
  });

  it("с мусором → 401", async () => {
    const res = await fetch(`${base}/v1/me`, {
      headers: { authorization: "Bearer garbage" },
    });
    expect(res.status).toBe(401);
  });

  it("с валидным RS256 токеном → 200 и playerId = sub", async () => {
    const token = rs256Token(baseClaims());
    const res = await fetch(`${base}/v1/me`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { playerId: string };
    expect(body.playerId).toBe(PLAYER_ID);
  });

  it("hs256-режим: валидный токен → 200", async () => {
    const hsServer = createGameServer({
      auth: { mode: "hs256", secret: SECRET, audience: AUDIENCE },
    });
    await new Promise<void>((resolve) => hsServer.listen(0, resolve));
    const hsBase = `http://localhost:${(hsServer.address() as AddressInfo).port}`;
    const token = signJwt(baseClaims({ iss: undefined }), { alg: "HS256", secret: SECRET });
    const res = await fetch(`${hsBase}/v1/me`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    await new Promise((resolve) => hsServer.close(resolve));
  });

  it("без конфига auth → 503", async () => {
    const bare = createGameServer();
    await new Promise<void>((resolve) => bare.listen(0, resolve));
    const bareBase = `http://localhost:${(bare.address() as AddressInfo).port}`;
    const res = await fetch(`${bareBase}/v1/me`);
    expect(res.status).toBe(503);
    await new Promise((resolve) => bare.close(resolve));
  });
});
