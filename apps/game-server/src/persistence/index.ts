import { MemoryPersistence } from "./memory.js";
import { PostgresPersistence } from "./postgres.js";
import type { Persistence } from "./types.js";

export * from "./types.js";
export { MemoryPersistence } from "./memory.js";
export { PostgresPersistence, PostgresPlayerDirectory } from "./postgres.js";

/**
 * Бэкенд персистентности по env: DATABASE_URL → PostgreSQL,
 * иначе in-memory. Postgres-миграции выполняются при старте.
 */
export async function createPersistence(env: NodeJS.ProcessEnv): Promise<Persistence> {
  if (env.DATABASE_URL) {
    const pg = new PostgresPersistence(env.DATABASE_URL);
    await pg.migrate();
    console.log("[persistence] PostgreSQL (DATABASE_URL)");
    return pg;
  }
  console.log("[persistence] in-memory (DATABASE_URL не задан)");
  return new MemoryPersistence();
}
