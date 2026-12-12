/**
 * PostgreSQL-персистентность через Drizzle (issue 11).
 * Миграции — явный SQL в migrate() (без drizzle-kit на спайк-уровне).
 */
import { Pool } from "pg";
import {
  drizzle,
  type NodePgDatabase,
} from "drizzle-orm/node-postgres";
import {
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { eq, and, asc, desc, inArray, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { DomainEvent } from "@hexrealms/game-contracts";
import type { Combat } from "@hexrealms/game-domain";
import { ELO_START, eloUpdate } from "@hexrealms/game-domain";
import type {
  CombatSnapshot,
  Persistence,
  SequencedEvent,
  WorldSnapshot,
} from "./types.js";
import type { PlayerAccount, PlayerDirectory, PvpStanding } from "../auth/players.js";
import { normalizeEmail, sanitizePlayerName } from "../auth/players.js";

export const worlds = pgTable("worlds", {
  id: uuid("id").primaryKey(),
  playerId: uuid("player_id").notNull(),
  seed: text("seed").notNull(),
  size: text("size").notNull(),
  positionQ: integer("position_q").notNull(),
  positionR: integer("position_r").notNull(),
  explored: jsonb("explored").$type<string[]>().notNull(),
  resolvedEvents: jsonb("resolved_events").$type<string[]>().notNull(),
  activeDungeonRunId: uuid("active_dungeon_run_id"),
  dungeonRun: jsonb("dungeon_run").$type<WorldSnapshot["dungeonRun"]>(),
  gold: integer("gold").notNull().default(0),
  experience: integer("experience").notNull().default(0),
  memberIds: jsonb("member_ids").$type<string[]>().notNull().default([]),
  /** Персональные состояния участников (issue #10). */
  members: jsonb("members").$type<WorldSnapshot["members"]>(),
  hero: jsonb("hero").$type<WorldSnapshot["hero"]>(),
  inventory: jsonb("inventory").$type<WorldSnapshot["inventory"]>(),
  /** Кампания (issue #12): прогресс цепочки заданий. */
  campaign: jsonb("campaign").$type<WorldSnapshot["campaign"]>(),
  eventCount: integer("event_count").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const worldEvents = pgTable(
  "world_events",
  {
    worldId: uuid("world_id").notNull(),
    seq: integer("seq").notNull(),
    payload: jsonb("payload").$type<DomainEvent>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.worldId, t.seq] })],
);

export const commandResults = pgTable(
  "command_results",
  {
    scopeKey: text("scope_key").notNull(),
    commandId: uuid("command_id").notNull(),
    result: jsonb("result").$type<DomainEvent[]>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.scopeKey, t.commandId] })],
);

export const players = pgTable("players", {
  id: uuid("id").primaryKey(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // Рейтинговый PvP (issue #17): Elo + статистика поединков.
  rating: integer("rating").notNull().default(ELO_START),
  pvpWins: integer("pvp_wins").notNull().default(0),
  pvpLosses: integer("pvp_losses").notNull().default(0),
  // Отображаемое имя (issue #19); NULL — старые аккаунты, читаем как «Герой».
  name: text("name"),
});

/** Строка players → аккаунт; NULL-имя читаем как безымянный (дефолт на чтении). */
function toAccount(row: typeof players.$inferSelect | undefined): PlayerAccount | undefined {
  if (!row) return undefined;
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.passwordHash,
    createdAt: row.createdAt.toISOString(),
    // exactOptionalPropertyTypes: явный undefined в опциональное поле нельзя.
    ...(row.name !== null ? { name: row.name } : {}),
  };
}

/** Активные бои (хвост issue 11): состояние целиком в jsonb, upsert на каждый ход. */
export const combats = pgTable("combats", {
  id: uuid("id").primaryKey(),
  worldId: uuid("world_id").notNull(),
  playerId: uuid("player_id").notNull(),
  // Id события мира/данжа — НЕ uuid (worldgen: "evt-…"), поэтому text.
  eventId: text("event_id"),
  rewardsMultiplier: integer("rewards_multiplier"),
  combat: jsonb("combat").$type<Combat>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

const MIGRATIONS = `
CREATE TABLE IF NOT EXISTS worlds (
  id uuid PRIMARY KEY,
  player_id uuid NOT NULL,
  seed text NOT NULL,
  size text NOT NULL,
  position_q integer NOT NULL,
  position_r integer NOT NULL,
  explored jsonb NOT NULL,
  resolved_events jsonb NOT NULL,
  active_dungeon_run_id uuid,
  dungeon_run jsonb,
  gold integer NOT NULL DEFAULT 0,
  experience integer NOT NULL DEFAULT 0,
  event_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE worlds ADD COLUMN IF NOT EXISTS member_ids jsonb NOT NULL DEFAULT '[]';
ALTER TABLE worlds ADD COLUMN IF NOT EXISTS members jsonb;
-- Старые миры: отряд = владелец (member_ids='[]' до миграции быть не могло
-- валидно: владелец всегда участник).
UPDATE worlds SET member_ids = jsonb_build_array(player_id::text) WHERE member_ids = '[]'::jsonb;
ALTER TABLE worlds ADD COLUMN IF NOT EXISTS hero jsonb;
ALTER TABLE worlds ADD COLUMN IF NOT EXISTS inventory jsonb;
ALTER TABLE worlds ADD COLUMN IF NOT EXISTS campaign jsonb;
CREATE TABLE IF NOT EXISTS world_events (
  world_id uuid NOT NULL,
  seq integer NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY (world_id, seq)
);
CREATE TABLE IF NOT EXISTS command_results (
  scope_key text NOT NULL,
  command_id uuid NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY (scope_key, command_id)
);
CREATE TABLE IF NOT EXISTS players (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Рейтинговый PvP (issue #17): Elo + статистика поединков.
ALTER TABLE players ADD COLUMN IF NOT EXISTS rating integer NOT NULL DEFAULT 1000;
ALTER TABLE players ADD COLUMN IF NOT EXISTS pvp_wins integer NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN IF NOT EXISTS pvp_losses integer NOT NULL DEFAULT 0;
-- Имена игроков (issue #19): NULL у старых аккаунтов = «Герой».
ALTER TABLE players ADD COLUMN IF NOT EXISTS name text;
ALTER TABLE worlds ADD COLUMN IF NOT EXISTS dungeon_run jsonb;
CREATE TABLE IF NOT EXISTS combats (
  id uuid PRIMARY KEY,
  world_id uuid NOT NULL,
  player_id uuid NOT NULL,
  event_id text,
  rewards_multiplier integer,
  combat jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
`;

/**
 * Node держит строки в Unicode — клиентская кодировка всегда UTF8.
 * Иначе на Windows сервер берёт кодовую страницу ОС (WIN1251) и кириллица
 * со стрелками боевого лога («→») падает с ошибкой конвертации.
 * Вариант через options в startup-пакете на pg 8.x не сработал — ставим
 * session-кодировку при каждом подключении пула.
 */
function utf8Pool(connectionString: string): Pool {
  const pool = new Pool({ connectionString });
  pool.on("connect", (client) => {
    void client.query("SET client_encoding TO 'UTF8'").catch(() => {
      // Ошибка всплывёт в запросе; кодировка — best-effort.
    });
  });
  return pool;
}

export class PostgresPersistence implements Persistence {
  private db: NodePgDatabase;
  private pool: Pool;

  constructor(connectionString: string) {
    this.pool = utf8Pool(connectionString);
    this.db = drizzle(this.pool);
  }

  /** Закрыть пул соединений (тесты, graceful shutdown). */
  async close(): Promise<void> {
    await this.pool.end();
  }

  async migrate(): Promise<void> {
    await this.db.execute(sql.raw(MIGRATIONS));
  }

  async appendEvents(worldId: string, events: SequencedEvent[]): Promise<void> {
    if (events.length === 0) return;
    await this.db.insert(worldEvents).values(
      events.map((e) => ({ worldId, seq: e.seq, payload: e.event })),
    );
  }

  async getEventLog(worldId: string): Promise<DomainEvent[]> {
    const rows = await this.db
      .select({ payload: worldEvents.payload })
      .from(worldEvents)
      .where(eq(worldEvents.worldId, worldId))
      .orderBy(asc(worldEvents.seq));
    return rows.map((r) => r.payload);
  }

  async saveSnapshot(s: WorldSnapshot): Promise<void> {
    // Issue #10: легаси-колонки (position/gold/hero/…) заполняем из записи
    // владельца — новая структура живёт в members.
    const owner = s.members?.[s.playerId];
    const position = owner?.position ?? s.playerPosition ?? { q: 0, r: 0 };
    await this.db
      .insert(worlds)
      .values({
        id: s.worldId,
        playerId: s.playerId,
        seed: s.seed,
        size: s.size,
        positionQ: position.q,
        positionR: position.r,
        explored: s.explored,
        resolvedEvents: s.resolvedEvents,
        dungeonRun: s.dungeonRun,
        gold: owner?.gold ?? s.gold ?? 0,
        experience: owner?.experience ?? s.experience ?? 0,
        memberIds: s.memberIds,
        members: s.members,
        hero: owner?.hero ?? s.hero,
        inventory: owner?.inventory ?? s.inventory,
        eventCount: s.eventCount,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: worlds.id,
        set: {
          playerId: s.playerId,
          seed: s.seed,
          size: s.size,
          positionQ: position.q,
          positionR: position.r,
          explored: s.explored,
          resolvedEvents: s.resolvedEvents,
          dungeonRun: s.dungeonRun,
          gold: owner?.gold ?? s.gold ?? 0,
          experience: owner?.experience ?? s.experience ?? 0,
          memberIds: s.memberIds,
          members: s.members,
          hero: owner?.hero ?? s.hero,
          inventory: owner?.inventory ?? s.inventory,
          campaign: s.campaign,
          eventCount: s.eventCount,
          updatedAt: new Date(),
        },
      });
  }

  async getSnapshot(worldId: string): Promise<WorldSnapshot | undefined> {
    const rows = await this.db.select().from(worlds).where(eq(worlds.id, worldId)).limit(1);
    const row = rows[0];
    if (!row) return undefined;
    return {
      worldId: row.id,
      playerId: row.playerId,
      seed: row.seed,
      size: row.size as WorldSnapshot["size"],
      playerPosition: { q: row.positionQ, r: row.positionR },
      members: row.members ?? undefined,
      explored: row.explored,
      resolvedEvents: row.resolvedEvents,
      dungeonRun: row.dungeonRun ?? null,
      gold: row.gold,
      experience: row.experience,
      memberIds: row.memberIds,
      hero: row.hero ?? undefined,
      inventory: row.inventory ?? undefined,
      eventCount: row.eventCount,
    };
  }

  async listSnapshotsByMember(playerId: string): Promise<WorldSnapshot[]> {
    const rows = await this.db
      .select()
      .from(worlds)
      .where(sql`${worlds.memberIds} @> ${JSON.stringify([playerId])}::jsonb`);
    return rows.map((row) => ({
      worldId: row.id,
      playerId: row.playerId,
      seed: row.seed,
      size: row.size as WorldSnapshot["size"],
      playerPosition: { q: row.positionQ, r: row.positionR },
      members: row.members ?? undefined,
      explored: row.explored,
      resolvedEvents: row.resolvedEvents,
      dungeonRun: row.dungeonRun ?? null,
      gold: row.gold,
      experience: row.experience,
      memberIds: row.memberIds,
      hero: row.hero ?? undefined,
      inventory: row.inventory ?? undefined,
      campaign: row.campaign ?? undefined,
      eventCount: row.eventCount,
    }));
  }

  async recordCommandResult(
    scopeKey: string,
    commandId: string,
    events: DomainEvent[],
  ): Promise<void> {
    await this.db
      .insert(commandResults)
      .values({ scopeKey, commandId, result: events })
      .onConflictDoNothing();
  }

  async getCommandResult(
    scopeKey: string,
    commandId: string,
  ): Promise<DomainEvent[] | undefined> {
    const rows = await this.db
      .select({ result: commandResults.result })
      .from(commandResults)
      .where(
        and(
          eq(commandResults.scopeKey, scopeKey),
          eq(commandResults.commandId, commandId),
        ),
      )
      .limit(1);
    return rows[0]?.result;
  }

  async saveCombat(entry: CombatSnapshot): Promise<void> {
    await this.db
      .insert(combats)
      .values({
        id: entry.combatId,
        worldId: entry.worldId,
        playerId: entry.playerId,
        eventId: entry.eventId,
        rewardsMultiplier: entry.rewardsMultiplier ?? null,
        combat: entry.combat,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: combats.id,
        set: {
          worldId: entry.worldId,
          playerId: entry.playerId,
          eventId: entry.eventId,
          rewardsMultiplier: entry.rewardsMultiplier ?? null,
          combat: entry.combat,
          updatedAt: new Date(),
        },
      });
  }

  async getCombat(combatId: string): Promise<CombatSnapshot | undefined> {
    const rows = await this.db.select().from(combats).where(eq(combats.id, combatId)).limit(1);
    const row = rows[0];
    if (!row) return undefined;
    return {
      combatId: row.id,
      worldId: row.worldId,
      playerId: row.playerId,
      eventId: row.eventId,
      combat: row.combat,
      rewardsMultiplier: row.rewardsMultiplier ?? undefined,
    };
  }
}

/** Каталог игроков собственного auth (issue 23) поверх того же подключения. */
export class PostgresPlayerDirectory implements PlayerDirectory {
  private db: NodePgDatabase;
  private pool: Pool;

  constructor(connectionString: string) {
    this.pool = utf8Pool(connectionString);
    this.db = drizzle(this.pool);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async create(email: string, passwordHash: string, name?: string): Promise<PlayerAccount> {
    const account: PlayerAccount = {
      id: randomUUID(),
      email: normalizeEmail(email),
      passwordHash,
      createdAt: new Date().toISOString(),
      name: sanitizePlayerName(name),
    };
    try {
      await this.db.insert(players).values({
        id: account.id,
        email: account.email,
        passwordHash: account.passwordHash,
        createdAt: new Date(account.createdAt),
        name: account.name,
      });
    } catch (e) {
      // 23505 unique_violation — email уже занят.
      if (typeof e === "object" && e !== null && "code" in e && e.code === "23505") {
        throw new Error("email занят");
      }
      throw e;
    }
    return account;
  }

  async findByEmail(email: string): Promise<PlayerAccount | undefined> {
    const rows = await this.db
      .select()
      .from(players)
      .where(eq(players.email, normalizeEmail(email)))
      .limit(1);
    return toAccount(rows[0]);
  }

  async findById(id: string): Promise<PlayerAccount | undefined> {
    const rows = await this.db.select().from(players).where(eq(players.id, id)).limit(1);
    return toAccount(rows[0]);
  }

  /** Исход PvP-поединка (issue #17): Elo-обновление обоих игроков. */
  async recordPvpResult(
    winnerId: string,
    loserId: string,
  ): Promise<{ winner: PvpStanding; loser: PvpStanding }> {
    const rows = await this.db
      .select()
      .from(players)
      .where(inArray(players.id, [winnerId, loserId]));
    const winner = rows.find((r) => r.id === winnerId);
    const loser = rows.find((r) => r.id === loserId);
    if (!winner || !loser) throw new Error("игрок не найден");
    const next = eloUpdate(winner.rating, loser.rating);
    await this.db
      .update(players)
      .set({ rating: next.winner, pvpWins: winner.pvpWins + 1 })
      .where(eq(players.id, winnerId));
    await this.db
      .update(players)
      .set({ rating: next.loser, pvpLosses: loser.pvpLosses + 1 })
      .where(eq(players.id, loserId));
    return {
      winner: { playerId: winnerId, rating: next.winner, pvpWins: winner.pvpWins + 1, pvpLosses: winner.pvpLosses },
      loser: { playerId: loserId, rating: next.loser, pvpWins: loser.pvpWins, pvpLosses: loser.pvpLosses + 1 },
    };
  }

  /** Топ рейтинга (issue #17): открыто, без авторизации. */
  async standings(limit: number): Promise<PvpStanding[]> {
    const rows = await this.db
      .select()
      .from(players)
      .orderBy(desc(players.rating))
      .limit(limit);
    return rows.map((r) => ({
      playerId: r.id,
      rating: r.rating,
      pvpWins: r.pvpWins,
      pvpLosses: r.pvpLosses,
    }));
  }
}
