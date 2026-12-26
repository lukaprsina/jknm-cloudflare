import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { pushSchema } from "drizzle-kit/api";
import { drizzle } from "drizzle-orm/pglite";
import type { Db } from "./index";
import * as schema from "./schema";

/** Where `test-snapshot.ts` tells the test workers it put the snapshot. */
export const SNAPSHOT_ENV = "TEST_DB_SNAPSHOT";

let snapshot: Promise<Blob> | undefined;

async function read_snapshot() {
  const path = process.env[SNAPSHOT_ENV];
  if (!path) throw new Error("No database snapshot: is test-snapshot.ts in `test.globalSetup`?");
  return new Blob([await readFile(path)]);
}

/** In-memory Postgres (pglite) with the schema pushed, for tests that need real query behaviour. */
export async function create_test_db(): Promise<Db> {
  snapshot ??= read_snapshot();
  return drizzle(new PGlite({ loadDataDir: await snapshot }), { schema });
}

/** Creates the schema in an empty database. */
export async function push_schema(database: unknown) {
  const { apply } = await pushSchema(schema, database as Parameters<typeof pushSchema>[1]);
  await apply();
}

/** A `media` row for tests: a 1x1 JPEG unless `overrides` say otherwise. Returns the row and its stored URL. */
export async function insert_media(
  db: Db,
  overrides: Partial<typeof schema.Media.$inferInsert> = {},
) {
  const id = overrides.id ?? crypto.randomUUID();
  const [media] = await db
    .insert(schema.Media)
    .values({
      id,
      ext: "jpg",
      filename: "naslovna.jpg",
      content_type: "image/jpeg",
      size_bytes: 1,
      sha256: id.replaceAll("-", "").padEnd(64, "0"),
      width: 1,
      height: 1,
      ...overrides,
    })
    .returning();
  return { ...media!, url: `https://gradivo.jknm.org/${id}/original.${media!.ext}` };
}

/** The club pages come from the migration; nothing in the app creates one. */
export async function insert_club_page(
  db: Db,
  slug: string,
  title: string,
  status: "published" | "archived" | "deleted" = "published",
) {
  const [page] = await db
    .insert(schema.Article)
    .values({ title, status, article_kind: "content", published_at: new Date() })
    .returning();
  await db.insert(schema.ArticleSlug).values({ article_id: page!.id, slug, is_primary: true });
  return page!;
}
