import pg from "pg";
import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";
import { loadConfig } from "./config.ts";

const { Pool: PgPool } = pg;

export type Queryable = Pick<Pool | PoolClient, "query">;

let sharedPool: Pool | null = null;

export function getPool(): Pool {
  if (!sharedPool) {
    const config = loadConfig();
    sharedPool = new PgPool({
      connectionString: config.databaseUrl,
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 4_000,
      application_name: "second-brain",
    });
    sharedPool.on("error", (error) => {
      console.error("[brain] postgres pool error:", error.message);
    });
  }
  return sharedPool;
}

export async function closePool(): Promise<void> {
  if (sharedPool) {
    const pool = sharedPool;
    sharedPool = null;
    await pool.end();
  }
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  db: Queryable,
  text: string,
  params: unknown[] = [],
): Promise<QueryResult<T>> {
  return db.query<T>(text, params as never[]);
}

export async function withTransaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore rollback failure
    }
    throw error;
  } finally {
    client.release();
  }
}
