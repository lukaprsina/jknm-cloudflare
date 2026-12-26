import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import type { Db } from "./index";
import * as schema from "./schema";
import { push_schema } from "./test-helpers";

/**
 * pglite has one connection, so two transactions cannot overlap in it. Tests of
 * that need a disposable server in TEST_POSTGRES_URL and are skipped without it:
 *
 *   docker run -d --rm -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:25432:5432 postgres:17-alpine
 *   TEST_POSTGRES_URL=postgresql://postgres:postgres@127.0.0.1:25432/postgres vp test race
 */
export const POSTGRES_URL = process.env.TEST_POSTGRES_URL;

/** A database of its own on that server, and the means to make transactions overlap in it. */
export async function create_postgres_db() {
  const name = `race_${crypto.randomUUID().replaceAll("-", "")}`;
  const on_server = async (statement: string) => {
    const client = new Client({ connectionString: POSTGRES_URL });
    await client.connect();
    await client.query(statement);
    await client.end();
  };

  await on_server(`CREATE DATABASE ${name}`);
  const url = new URL(POSTGRES_URL!);
  url.pathname = name;
  const pool = new Pool({ connectionString: url.href });
  const db: Db = drizzle(pool, { schema });
  await push_schema(db);

  return {
    db,

    async drop() {
      await pool.end();
      await on_server(`DROP DATABASE IF EXISTS ${name}`);
    },

    /** Resolves once every one of `work` has finished or is stuck waiting on a lock. */
    async blocked_or_done(...work: Promise<unknown>[]) {
      let running = work.length;
      for (const one of work) void one.finally(() => (running -= 1)).catch(() => {});
      while (running > 0) {
        const { rows } = await pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        );
        if (rows.length >= running) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },

    /** Runs `work` in a transaction that stays open until `commit`. */
    async held_transaction(work: Parameters<Db["transaction"]>[0]) {
      let commit!: () => void;
      const gate = new Promise<void>((resolve) => (commit = resolve));
      let ready!: () => void;
      const worked = new Promise<void>((resolve) => (ready = resolve));
      const committed = db.transaction(async (tx) => {
        await work(tx);
        ready();
        await gate;
      });
      await Promise.race([worked, committed]);
      return {
        async commit() {
          commit();
          await committed;
        },
      };
    },
  };
}
export type PostgresDb = Awaited<ReturnType<typeof create_postgres_db>>;
