import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { resolve_thumbnail } from "../article/article-rows";
import { reconcile_media_to_articles } from "../article/reconcile-media";
import type { Db } from "../db";
import * as schema from "../db/schema";
import { Article, Media, MediaToArticles } from "../db/schema";
import { insert_media, push_schema } from "../db/test-helpers";
import { create_media } from "./create-media";
import { memory_bucket, png_inspector } from "./test-adapters";

// pglite has one connection, so two transactions cannot overlap in it. Set
// TEST_POSTGRES_URL to a disposable server (the test creates and drops its own
// database), e.g. postgresql://postgres:postgres@127.0.0.1:5432/postgres
const server_url = process.env.TEST_POSTGRES_URL;

describe.skipIf(!server_url)("saving while the orphan sweep runs", () => {
  const name = `sweep_race_${Date.now()}`;
  let pool: Pool;
  let db: Db;

  const on_server = async (statement: string) => {
    const client = new Client({ connectionString: server_url });
    await client.connect();
    await client.query(statement);
    await client.end();
  };

  beforeAll(async () => {
    await on_server(`CREATE DATABASE ${name}`);
    const url = new URL(server_url!);
    url.pathname = name;
    pool = new Pool({ connectionString: url.href });
    db = drizzle(pool, { schema });
    await push_schema(db);
  });

  afterAll(async () => {
    await pool?.end();
    await on_server(`DROP DATABASE IF EXISTS ${name}`);
  });

  /** Resolves once `work` has finished, or some connection is stuck waiting on a lock. */
  async function blocked_or_done(work: Promise<unknown>) {
    let done = false;
    void work.finally(() => (done = true)).catch(() => {});
    while (!done) {
      const { rows } = await pool.query(
        "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
      );
      if (rows.length > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  /** Runs `work` in a transaction that stays open until `commit`. */
  async function held_transaction(work: Parameters<Db["transaction"]>[0]) {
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
  }

  async function old_upload_and_article() {
    const media = await insert_media(db, { created_at: new Date(0) });
    const [article] = await db.insert(Article).values({ title: "A" }).returning();
    const content = { blocks: [{ type: "image", data: { file: { url: media.url } } }] };
    return { media, article: article!, content };
  }

  const links_of = (article_id: string) =>
    db.select().from(MediaToArticles).where(eq(MediaToArticles.article_id, article_id));

  test("a file being linked by an uncommitted save survives the sweep", async () => {
    const { media, article, content } = await old_upload_and_article();
    const bucket = memory_bucket();
    const save = await held_transaction((tx) =>
      reconcile_media_to_articles(tx, article.id, content, null),
    );

    const sweep = create_media({ db, bucket, images: png_inspector }).sweep_orphans({
      now: new Date(),
    });
    await blocked_or_done(sweep);
    await save.commit();

    expect(await sweep).toBe(0);
    expect(await links_of(article.id)).toHaveLength(1);
    expect(await db.select().from(Media).where(eq(Media.id, media.id))).toHaveLength(1);
  });

  test("a thumbnail chosen while the file is mid-deletion is cleared, not a failed save", async () => {
    const { media } = await old_upload_and_article();
    const sweeping = await held_transaction((tx) => tx.delete(Media).where(eq(Media.id, media.id)));

    const chosen = db.transaction((tx) =>
      resolve_thumbnail(tx, { image_url: media.url, unit: "%", x: 0, y: 0, width: 50, height: 50 }),
    );
    await blocked_or_done(chosen);
    await sweeping.commit();

    expect((await chosen).thumbnail_media_id).toBeNull();
  });

  test("a save that meets a file mid-deletion goes through without linking it", async () => {
    const { media, article, content } = await old_upload_and_article();
    const sweeping = await held_transaction((tx) => tx.delete(Media).where(eq(Media.id, media.id)));

    const save = db.transaction((tx) => reconcile_media_to_articles(tx, article.id, content, null));
    await blocked_or_done(save);
    await sweeping.commit();

    await expect(save).resolves.toBeUndefined();
    expect(await links_of(article.id)).toHaveLength(0);
  });
});
