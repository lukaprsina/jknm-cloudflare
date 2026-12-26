import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { push_schema, SNAPSHOT_ENV } from "./test-helpers";
import * as schema from "./schema";

/**
 * Vitest global setup: a data directory with the schema pushed, built once per run.
 * Loading it skips initdb, the slow part of a new pglite, above all when every worker
 * starts one at the same time.
 */
export default async function setup() {
  const client = new PGlite();
  await push_schema(drizzle(client, { schema }));
  const data = await client.dumpDataDir("none");
  await client.close();

  const directory = await mkdtemp(join(tmpdir(), "jknm-test-db-"));
  const path = join(directory, "snapshot.tar");
  await writeFile(path, new Uint8Array(await data.arrayBuffer()));
  process.env[SNAPSHOT_ENV] = path;

  return () => rm(directory, { recursive: true, force: true });
}
