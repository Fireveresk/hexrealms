/**
 * Верификация JWT от Supabase Auth без внешних зависимостей (node:crypto).
 *
 * Поддерживает два режима:
 *  - RS256 (рекомендовано Supabase для новых проектов с 2025-05-01,
 *    ключи публикуются в JWKS: <url>/auth/v1/.well-known/jwks.json);
 *  - HS256 (legacy shared secret — только dev/legacy-проекты).
 *
 * Проверяет: подпись, exp, iss, aud. playerId = claim `sub`.
 */
import {
  createHmac,
  createPublicKey,
  createSign,
  createVerify,
  timingSafeEqual,
} from "node:crypto";

export type AuthErrorCode =
  | "malformed"
  | "unsupported_alg"
  | "bad_signature"
  | "unknown_key"
  | "jwks_fetch_failed"
  | "expired"
  | "bad_issuer"
  | "bad_audience";

export class AuthError extends Error {
  constructor(public readonly code: AuthErrorCode) {
    super(code);
    this.name = "AuthError";
  }
}

/** Подмножество JWK, достаточное для RS256 (и совместимое с node:crypto). */
export interface JsonWebKeyWithKid {
  kty: string;
  use?: string;
  alg?: string;
  kid?: string;
  n?: string;
  e?: string;
  x?: string;
  y?: string;
  crv?: string;
  [key: string]: unknown;
}

export interface JsonWebKeySet {
  keys: JsonWebKeyWithKid[];
}

export interface VerifyOptions {
  /** RS256: набор публичных ключей (JWKS). */
  jwks?: JsonWebKeySet;
  /** HS256: shared secret. */
  secret?: string;
  issuer?: string;
  audience?: string;
  /** Текущее время в секундах (для тестов). */
  now?: number;
}

export interface JwtHeader {
  alg: string;
  typ?: string;
  kid?: string;
}

function b64uEncode(buf: Buffer): string {
  return buf.toString("base64url");
}

function b64uDecode(s: string): Buffer {
  return Buffer.from(s, "base64url");
}

export function verifyJwt(token: string, opts: VerifyOptions): Record<string, unknown> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new AuthError("malformed");
  const [hB64, pB64, sigB64] = parts as [string, string, string];

  let header: JwtHeader;
  let claims: Record<string, unknown>;
  try {
    header = JSON.parse(b64uDecode(hB64).toString("utf8")) as JwtHeader;
    claims = JSON.parse(b64uDecode(pB64).toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new AuthError("malformed");
  }

  const data = `${hB64}.${pB64}`;
  const sig = b64uDecode(sigB64);

  let signatureValid = false;
  if (header.alg === "HS256") {
    if (!opts.secret) throw new AuthError("unsupported_alg");
    const expected = createHmac("sha256", opts.secret).update(data).digest();
    signatureValid =
      expected.length === sig.length && timingSafeEqual(expected, sig);
  } else if (header.alg === "RS256") {
    const jwk = opts.jwks?.keys.find((k) => k.kid === header.kid);
    if (!jwk) throw new AuthError("unknown_key");
    const keyObject = createPublicKey({ key: jwk, format: "jwk" });
    signatureValid = createVerify("RSA-SHA256").update(data).verify(keyObject, sig);
  } else {
    throw new AuthError("unsupported_alg");
  }
  if (!signatureValid) throw new AuthError("bad_signature");

  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== "number" || claims.exp <= now) {
    throw new AuthError("expired");
  }
  if (opts.issuer !== undefined && claims.iss !== opts.issuer) {
    throw new AuthError("bad_issuer");
  }
  if (opts.audience !== undefined && claims.aud !== opts.audience) {
    throw new AuthError("bad_audience");
  }
  return claims;
}

// ---------------------------------------------------------------------------
// Вспомогательные функции подписи — для тестов и dev-окружения.
// В продакшене токены выпускает только Supabase Auth.
// ---------------------------------------------------------------------------

export interface SignOptions {
  alg?: "HS256" | "RS256";
  secret?: string;
  privateKey?: string | Buffer;
  kid?: string;
  header?: Record<string, unknown>;
}

export function signJwt(
  payload: Record<string, unknown>,
  opts: SignOptions,
): string {
  const alg = opts.alg ?? "HS256";
  const header: Record<string, unknown> = { alg, typ: "JWT", ...opts.header };
  if (opts.kid) header.kid = opts.kid;
  const hB64 = b64uEncode(Buffer.from(JSON.stringify(header)));
  const pB64 = b64uEncode(Buffer.from(JSON.stringify(payload)));
  const data = `${hB64}.${pB64}`;

  let sig: Buffer;
  if (alg === "HS256") {
    if (!opts.secret) throw new Error("HS256 требует secret");
    sig = createHmac("sha256", opts.secret).update(data).digest();
  } else {
    if (!opts.privateKey) throw new Error("RS256 требует privateKey");
    sig = createSign("RSA-SHA256").update(data).sign(opts.privateKey);
  }
  return `${data}.${b64uEncode(sig)}`;
}
