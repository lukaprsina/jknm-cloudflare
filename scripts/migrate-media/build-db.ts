/**
 * Step 5 of the migration: turns a restored prod dump into the database the new
 * code reads. Run it on a fresh restore, once. Every check on the data runs
 * before anything is dropped.
 *
 *  - the old `media` table is replaced by the new one (DDL from `schema.ts` through `drizzle-kit push`,
 *    rows from `manifest.json`, `created_at` kept)
 *  - thumbnails follow the audit: the 661 in `mapping.json` become their source
 *    image plus a crop, the 34 in `decisions.json` keep their pre-cropped file
 *    (no crop, or `trim` would crop twice), one changed since the audit stays as
 *    it is now, one whose row was not migrated becomes null (deleted articles only)
 *  - the H1 that repeats the title leaves the content, and titles become plain text;
 *    a blank title, or content that does not start with its title, stops the run
 *  - articles that are not deleted must not reference a file left behind
 *  - no open revision may have a deleted source, and no article two open revisions
 *  - `media_to_articles` is rebuilt for every article, and must link every new media row
 *  - the schema must end up with nothing left for `push` to change
 *
 * Usage: DATABASE_URL=postgres://… vpx scripts/migrate-media/build-db.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { Client, Pool } from "pg";
import { media_ids_used } from "../../server/article/content-media";
import { reconcile_media_to_articles } from "../../server/article/reconcile-media";
import * as schema from "../../server/db/schema";
import { object_key } from "../../lib/media-url";
import { AUDIT_DIR, STAGING_DIR, type ManifestEntry } from "./config";
import {
  database_name,
  may_rebuild,
  missing_media,
  plan_thumbnail,
  revision_problems,
  split_title,
  unlinked_media,
} from "./plan";

const database_url = process.env.DATABASE_URL;
if (!database_url) throw new Error("Missing DATABASE_URL");

// This drops and rebuilds tables, and takes out the H1 the old editor needs: only ever
// on a restored copy, never on prod.
// The client says what it would connect to, without connecting.
const target = new Client({ connectionString: database_url });
if (!may_rebuild(target, process.env.ALLOW_REMOTE_DB)) {
  throw new Error(
    `${target.host} is not local: rerun with ALLOW_REMOTE_DB=${database_name(target)} if it is a restored copy`,
  );
}

const read_json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const manifest: ManifestEntry[] = read_json(join(STAGING_DIR, "manifest.json"));
const mapping: {
  article_id: string;
  thumbnail_media_id: string;
  source_media_id: string;
  rect_pct: number[];
}[] = read_json(join(AUDIT_DIR, "mapping.json"));
const decisions: Record<string, string> = read_json(join(AUDIT_DIR, "decisions.json"));
const audit: { entries: { article_id: string; thumbnail: { id: string } }[] } = read_json(
  join(AUDIT_DIR, "manifest.json"),
);
const migrated = new Set(manifest.map((entry) => entry.id));

const pool = new Pool({ connectionString: database_url });
const db = drizzle(pool, { schema });
const rows = async <T>(query: ReturnType<typeof sql>) =>
  (await db.execute(query)).rows as unknown as T[];

/** `drizzle-kit push` against DATABASE_URL, the way the project keeps its schema. */
function push(...flags: string[]) {
  // Through node: Windows cannot execute the shim in `node_modules/.bin`.
  return execFileSync(process.execPath, ["node_modules/drizzle-kit/bin.cjs", "push", ...flags], {
    encoding: "utf8",
    env: process.env,
  });
}

// 1. The old media rows must cover the manifest; remember what the new rows need.
const old_media = await rows<{
  id: string;
  created_at: Date;
  width: number | null;
  height: number | null;
}>(
  sql`select id, created_at, (original->>'width')::int as width, (original->>'height')::int as height from media`,
);
const old_by_id = new Map(old_media.map((row) => [row.id, row]));
let rotated = 0;
for (const entry of manifest) {
  const old = old_by_id.get(entry.id);
  if (!old) throw new Error(`${entry.id} is not in the old media table`);
  if (entry.width === null) continue;
  if (entry.width === old.width && entry.height === old.height) continue;
  // The only allowed difference: orientation 5-8 swapped the size.
  if (entry.width !== old.height || entry.height !== old.width) {
    throw new Error(
      `${entry.id}: ${entry.width}x${entry.height} vs old ${old.width}x${old.height}`,
    );
  }
  rotated++;
}

// 2. Plan the titles and thumbnails, and check the articles while the old tables are whole.
const articles = await rows<{
  id: string;
  title: string;
  status: string;
  supersedes_id: string | null;
  deleted_at: Date | null;
  content: schema.ArticleContentType | null;
  thumbnail_media_id: string | null;
  thumbnail_x: number | null;
  thumbnail_y: number | null;
  thumbnail_width: number | null;
  thumbnail_height: number | null;
  uploaded_custom_thumbnail: boolean | null;
}>(sql`select id, title, status, supersedes_id, deleted_at, content_json as content, thumbnail_media_id,
         thumbnail_x, thumbnail_y, thumbnail_width, thumbnail_height, uploaded_custom_thumbnail
    from articles`);

const mapped = new Map(mapping.map((entry) => [entry.article_id, entry]));
const audited = new Map(audit.entries.map((entry) => [entry.article_id, entry.thumbnail.id]));
const tally: Record<string, number> = {};
const dropped_by_status: Record<string, number> = {};
const changed_since_audit: string[] = [];
const lost: string[] = [];
const untitled: string[] = [];
const planned = articles.map((old) => {
  const split = split_title(old);
  if (!split) untitled.push(`  ${old.id} (${old.status}): ${old.title}`);
  const article = { ...old, ...split };
  const { thumbnail_x: x, thumbnail_y: y, thumbnail_width, thumbnail_height } = article;
  if (article.thumbnail_media_id === null) {
    // Removed since the audit: nothing to apply, but worth a look.
    if (audited.has(article.id)) changed_since_audit.push(article.id);
    return { ...article, crop: null };
  }
  const next = plan_thumbnail({
    thumbnail_media_id: article.thumbnail_media_id,
    crop:
      x === null || y === null || thumbnail_width === null || thumbnail_height === null
        ? null
        : { x, y, width: thumbnail_width, height: thumbnail_height },
    custom_file: article.uploaded_custom_thumbnail ?? false,
    audited_id: mapped.get(article.id)?.thumbnail_media_id ?? audited.get(article.id),
    mapping: mapped.get(article.id),
    decision: decisions[article.id],
  });
  tally[next.kind] = (tally[next.kind] ?? 0) + 1;
  if (next.kind === "changed since audit") changed_since_audit.push(article.id);
  if (migrated.has(next.thumbnail_media_id)) {
    return { ...article, thumbnail_media_id: next.thumbnail_media_id, crop: next.crop };
  }
  dropped_by_status[article.status] = (dropped_by_status[article.status] ?? 0) + 1;
  if (article.status !== "deleted") lost.push(`  ${article.id} (${article.status})`);
  return { ...article, thumbnail_media_id: null, crop: null };
});

// A file no article links keeps its old `created_at`: the sweep would delete it at once.
const linked = new Set(
  planned.flatMap((article) => [...media_ids_used(article.content, article.thumbnail_media_id)]),
);
const missing = missing_media(planned, migrated);
const unlinked = unlinked_media(manifest, linked);
const revisions = revision_problems(articles);
const problems = [
  ...(revisions.length > 0
    ? ["open revisions that must be resolved by hand first:", ...revisions]
    : []),
  ...(untitled.length > 0
    ? ["articles without a title, or whose content does not start with it as an H1:", ...untitled]
    : []),
  ...(lost.length > 0 ? [`${lost.length} articles would lose their thumbnail:`, ...lost] : []),
  ...(missing.length > 0
    ? [
        `${missing.length} references to files the manifest lacks (rerun list and stage):`,
        ...missing.map(({ article_id, media_id }) => `  ${article_id} -> ${media_id}`),
      ]
    : []),
  ...(unlinked.length > 0
    ? [
        `${unlinked.length} migrated files have no article link. Fix the link matching, or leave`,
        "them out of the manifest if they are really unused:",
        ...unlinked.map(({ id, ext, filename }) => `  ${object_key({ id, ext })} (${filename})`),
      ]
    : []),
];
if (problems.length > 0) throw new Error(["nothing was changed", ...problems].join("\n"));

// Take the thumbnails, the old table and its foreign keys away.
await db.execute(sql`update articles set thumbnail_media_id = null, thumbnail_x = null,
  thumbnail_y = null, thumbnail_width = null, thumbnail_height = null
  where thumbnail_media_id is not null`);
await db.execute(sql`delete from media_to_articles`);
await db.execute(sql`drop table media cascade`);

// 3. The new schema, from schema.ts.
push("--force");

// 4. The new media rows.
await db.execute(sql`insert into media
    (id, ext, filename, content_type, size_bytes, sha256, width, height, thumbhash, created_at)
  select m.id, m.ext, m.filename, m.content_type, m.size_bytes, m.sha256, m.width, m.height,
         m.thumbhash, o.created_at
    from jsonb_to_recordset(${JSON.stringify(manifest)}::jsonb) as m(
      id uuid, ext text, filename text, content_type text, size_bytes int, sha256 text,
      width int, height int, thumbhash text)
    join (select * from jsonb_to_recordset(${JSON.stringify(
      old_media.map(({ id, created_at }) => ({ id, created_at })),
    )}::jsonb) as o(id uuid, created_at timestamptz)) o using (id)`);

// 5. Titles, content and thumbnails.
for (const { id, title, content, thumbnail_media_id, crop } of planned) {
  await db
    .update(schema.Article)
    .set({
      title,
      content_json: content,
      thumbnail_media_id,
      thumbnail_x: crop?.x ?? null,
      thumbnail_y: crop?.y ?? null,
      thumbnail_width: crop?.width ?? null,
      thumbnail_height: crop?.height ?? null,
      // Not an edit: keep the date, which the article's metadata shows as modified.
      updated_at: sql`${schema.Article.updated_at}`,
    })
    .where(sql`${schema.Article.id} = ${id}`);
}

// 6. media_to_articles for every article.
for (const article of planned) {
  await db.transaction((tx) =>
    reconcile_media_to_articles(tx, article.id, article.content, article.thumbnail_media_id),
  );
}

// 7. Nothing left over.
if (!push().includes("No changes detected")) throw new Error("schema differs from schema.ts");
const checks = await rows<{ conname: string }>(
  sql`select conname from pg_constraint where conrelid = 'media'::regclass and conname = 'media_has_both_sizes'`,
);
if (checks.length !== 1) throw new Error("media_has_both_sizes is missing");
console.log({
  media: manifest.length,
  rotated,
  thumbnails: tally,
  "thumbnails changed or removed since the audit": changed_since_audit,
  "thumbnails set to null, by article status": dropped_by_status,
  articles: articles.length,
});
await pool.end();
