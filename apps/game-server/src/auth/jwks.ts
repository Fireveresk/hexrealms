/**
 * JWKS-клиент с кэшем (TTL 10 минут — как у клиентов Supabase).
 * fetch инжектируется для тестов.
 */
import { AuthError, type JsonWebKeySet } from "./jwt.js";

export type FetchLike = (url: string) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

interface CacheEntry {
  jwks: JsonWebKeySet;
  fetchedAtMs: number;
}

export function createJwksClient(
  fetchImpl: FetchLike,
  ttlMs = 10 * 60 * 1000,
  nowMs: () => number = Date.now,
) {
  const cache = new Map<string, CacheEntry>();

  return async function getJwks(url: string): Promise<JsonWebKeySet> {
    const hit = cache.get(url);
    if (hit && nowMs() - hit.fetchedAtMs < ttlMs) return hit.jwks;

    const res = await fetchImpl(url);
    if (!res.ok) throw new AuthError("jwks_fetch_failed");
    const jwks = (await res.json()) as JsonWebKeySet;
    cache.set(url, { jwks, fetchedAtMs: nowMs() });
    return jwks;
  };
}
