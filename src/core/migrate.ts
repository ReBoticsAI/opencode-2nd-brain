import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";
import { BrainError } from "./errors.ts";

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "migrations");
const MIGRATION_LOCK_KEY = 742_001;

export interface MigrationResult {
  version: number;
  name: string;
  applied: boolean;
}

interface MigrationFile {
  version: number;
  name: string;
  file: string;
  sql: string;
}

function loadMigrationFiles(): MigrationFile[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .map((file) => {
      const match = /^(\d+)[_-](.+)\.sql$/.exec(file);
      if (!match) return null;
      return {
        version: Number(match[1]),
        name: match[2],
        file,
        sql: readFileSync(join(MIGRATIONS_DIR, file), "utf8"),
      };
    })
    .filter((m): m is MigrationFile => m !== null)
    .sort((a, b) => a.version - b.version);
}

export async function migrate(pool: Pool): Promise<MigrationResult[]> {
  const files = loadMigrationFiles();
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version integer PRIMARY KEY,
        name text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const existing = await client.query<{ version: number }>("SELECT version FROM schema_migrations");
    const appliedVersions = new Set(existing.rows.map((row) => row.version));
    const results: MigrationResult[] = [];

    for (const migration of files) {
      if (appliedVersions.has(migration.version)) {
        results.push({ version: migration.version, name: migration.name, applied: false });
        continue;
      }
      await client.query("BEGIN");
      try {
        await client.query(migration.sql);
        await client.query("INSERT INTO schema_migrations (version, name) VALUES ($1, $2)", [
          migration.version,
          migration.name,
        ]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new BrainError(
          "db",
          `Migration ${migration.file} failed: ${(error as Error).message}`,
        );
      }
      results.push({ version: migration.version, name: migration.name, applied: true });
    }

    // pgGraph builds are run outside the migration transaction (graph.build()
    // must not hold the source-table locks held by catalog registration DDL).
    try {
      await client.query("SELECT * FROM graph.build()");
    } catch (error) {
      throw new BrainError("db", `pgGraph build failed: ${(error as Error).message}`);
    }
    return results;
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]).catch(() => undefined);
    client.release();
  }
}

export async function schemaVersion(db: { query: Pool["query"] }): Promise<number> {
  try {
    const result = await db.query<{ max: number | null }>("SELECT max(version) AS max FROM schema_migrations");
    return result.rows[0]?.max ?? 0;
  } catch {
    return 0;
  }
}
