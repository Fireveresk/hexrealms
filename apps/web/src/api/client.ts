/**
 * API-клиент игрового сервера (issues 17+).
 * Базовый URL — VITE_API_URL, по умолчанию http://localhost:7101.
 * JWT (Supabase) необязателен: сервер в anon-режиме принимает команды без токена.
 */
import {
  CommandSchema,
  WorldViewSchema,
  CombatViewSchema,
  type Command,
  type CombatView,
  type DomainEvent,
  type WorldView,
} from "@hexrealms/game-contracts";

const BASE: string =
  (import.meta.env.VITE_API_URL as string | undefined) ?? "http://localhost:7101";

const TOKEN_KEY = "hexrealms.token";
const WORLD_KEY = "hexrealms.worldId";
const PLAYER_NAME_KEY = "hexrealms.playerName";

function storage(): Storage | null {
  return typeof localStorage === "undefined" ? null : localStorage;
}

export function getToken(): string | null {
  return storage()?.getItem(TOKEN_KEY) ?? null;
}

export function setToken(token: string | null): void {
  const s = storage();
  if (!s) return;
  if (token) s.setItem(TOKEN_KEY, token);
  else s.removeItem(TOKEN_KEY);
}

export function getSavedWorldId(): string | null {
  return storage()?.getItem(WORLD_KEY) ?? null;
}

export function saveWorldId(worldId: string | null): void {
  const s = storage();
  if (!s) return;
  if (worldId) s.setItem(WORLD_KEY, worldId);
  else s.removeItem(WORLD_KEY);
}

/** Отображаемое имя игрока (issue #19): живёт рядом с токеном. */
export function getSavedPlayerName(): string | null {
  return storage()?.getItem(PLAYER_NAME_KEY) ?? null;
}

export function savePlayerName(name: string | null): void {
  const s = storage();
  if (!s) return;
  if (name) s.setItem(PLAYER_NAME_KEY, name);
  else s.removeItem(PLAYER_NAME_KEY);
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

async function post(path: string, body: unknown): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  const token = getToken();
  if (token) headers.authorization = `Bearer ${token}`;
  return fetch(`${BASE}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
}

async function get(path: string): Promise<Response> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers.authorization = `Bearer ${token}`;
  return fetch(`${BASE}${path}`, { headers });
}

async function readError(res: Response): Promise<ApiError> {
  let code = "unknown";
  let message = `HTTP ${res.status}`;
  try {
    const body = (await res.json()) as { code?: string; message?: string; error?: string };
    code = body.code ?? body.error ?? code;
    message = body.message ?? message;
  } catch {
    // тело не JSON — оставляем заглушку
  }
  return new ApiError(res.status, code, message);
}

/** Публичные поля аккаунта (own-auth, issue 23); имя — issue #19. */
export interface AuthResult {
  playerId: string;
  token: string;
  name?: string;
}

/** Краткая сводка мира из GET /v1/worlds/mine. */
export interface WorldSummary {
  worldId: string;
  ownerId: string;
  seed: string;
  size: "small" | "medium" | "large";
  /** Мир кампании (issue #12): меню резюмит его по кнопке «Кампания». */
  campaign?: boolean;
}

/** Строка открытой таблицы лидеров (issue #17). */
export interface LeaderboardEntry {
  playerId: string;
  name: string;
  rating: number;
  pvpWins: number;
  pvpLosses: number;
}

/** Интерфейс для подмены в тестах. */
export interface GameApi {
  register(email: string, password: string, name?: string): Promise<AuthResult>;
  login(email: string, password: string): Promise<AuthResult>;
  listWorlds(): Promise<WorldSummary[]>;
  createWorld(seed: string, size: "small" | "medium" | "large"): Promise<{ worldId: string }>;
  command(cmd: Command): Promise<DomainEvent[]>;
  getView(worldId: string): Promise<WorldView>;
  getCombat(combatId: string): Promise<CombatView | null>;
  /** Открытый рейтинг PvP (issue #17): без авторизации; limit ≤ 500. */
  getLeaderboard(limit?: number): Promise<LeaderboardEntry[]>;
  eventsUrl(worldId: string): string;
}

export const api: GameApi = {
  async register(email, password, name) {
    const res = await post("/v1/auth/register", { email, password, ...(name ? { name } : {}) });
    if (!res.ok) throw await readError(res);
    return (await res.json()) as AuthResult;
  },

  async login(email, password) {
    const res = await post("/v1/auth/login", { email, password });
    if (!res.ok) throw await readError(res);
    return (await res.json()) as AuthResult;
  },

  async listWorlds() {
    const res = await get("/v1/worlds/mine");
    if (!res.ok) throw await readError(res);
    return (await res.json()) as WorldSummary[];
  },

  async createWorld(seed, size) {
    const res = await post("/v1/commands", { type: "CreateWorld", seed, size });
    if (!res.ok) throw await readError(res);
    const body = (await res.json()) as { events: DomainEvent[] };
    const created = body.events.find((e) => e.type === "WorldCreated");
    if (!created || created.type !== "WorldCreated") {
      throw new ApiError(500, "world_not_created", "сервер не вернул WorldCreated");
    }
    return { worldId: created.worldId };
  },

  async command(cmd) {
    // Клиентская валидация до сети: плохую команду сервер всё равно отклонит.
    const parsed = CommandSchema.safeParse(cmd);
    if (!parsed.success) {
      throw new ApiError(400, "invalid_command", "команда не прошла схему на клиенте");
    }
    const res = await post("/v1/commands", parsed.data);
    if (!res.ok) throw await readError(res);
    const body = (await res.json()) as { events: DomainEvent[] };
    return body.events;
  },

  async getView(worldId) {
    const res = await get(`/v1/worlds/${worldId}/view`);
    if (!res.ok) throw await readError(res);
    return WorldViewSchema.parse(await res.json());
  },

  async getCombat(combatId) {
    const res = await get(`/v1/combats/${combatId}`);
    if (res.status === 404) return null;
    if (!res.ok) throw await readError(res);
    return CombatViewSchema.parse(await res.json());
  },

  async getLeaderboard(limit?: number) {
    const res = await get(`/v1/leaderboard${limit ? `?limit=${limit}` : ""}`);
    if (!res.ok) throw await readError(res);
    const body = (await res.json()) as { entries: LeaderboardEntry[] };
    return body.entries;
  },

  eventsUrl(worldId) {
    // BASE может быть относительным (VITE_API_URL="" в продовой сборке:
    // nginx отдаёт статику и проксирует /v1 на сервер, same-origin).
    const fallback = typeof window === "undefined" ? "http://localhost:7101" : window.location.href;
    const url = new URL(BASE, fallback);
    const protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const token = getToken();
    const query = token ? `?worldId=${worldId}&token=${encodeURIComponent(token)}` : `?worldId=${worldId}`;
    return `${protocol}//${url.host}/v1/events${query}`;
  },
};
