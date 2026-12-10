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
import { eq, and, asc, sql } from "drizzle-orm";
import type { DomainEvent } from "@hexrealms/game-contracts";
import type {
  Persistence,
  SequencedEvent,
  WorldSnapshot,
} from "./types.js";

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
ALTER TABLE worlds ADD COLUMN IF NOT EXISTS dungeon_run jsonb;
`;

export class PostgresPersistence implements Persistence {
  private db: NodePgDatabase;
  private pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString });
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
    await this.db
      .insert(worlds)
      .values({
        id: s.worldId,
        playerId: s.playerId,
        seed: s.seed,
        size: s.size,
        positionQ: s.playerPosition.q,
        positionR: s.playerPosition.r,
        explored: s.explored,
        resolvedEvents: s.resolvedEvents,
        dungeonRun: s.dungeonRun,
        gold: s.gold,
        experience: s.experience,
        eventCount: s.eventCount,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: worlds.id,
        set: {
          playerId: s.playerId,
          seed: s.seed,
          size: s.size,
          positionQ: s.playerPosition.q,
          positionR: s.playerPosition.r,
          explored: s.explored,
          resolvedEvents: s.resolvedEvents,
          dungeonRun: s.dungeonRun,
          gold: s.gold,
          experience: s.experience,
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
      explored: row.explored,
      resolvedEvents: row.resolvedEvents,
      dungeonRun: row.dungeonRun ?? null,
      gold: row.gold,
      experience: row.experience,
      eventCount: row.eventCount,
    };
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
}
