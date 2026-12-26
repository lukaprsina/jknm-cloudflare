import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { resolve_thumbnail } from "../article/article-rows";
import { reconcile_media_to_articles } from "../article/reconcile-media";
import type { Db } from "../db";
import { create_postgres_db, POSTGRES_URL, type PostgresDb } from "../db/postgres-test-db";
import { Article, Media, MediaToArticles } from "../db/schema";
import { insert_media } from "../db/test-helpers";
import { create_media } from "./create-media";
import { memory_bucket, png_inspector } from "./test-adapters";

describe.skipIf(!POSTGRES_URL)("saving while the orphan sweep runs", () => {
  let postgres: PostgresDb;
  let db: Db;
  beforeAll(async () => {
    postgres = await create_postgres_db();
    db = postgres.db;
  });
  afterAll(() => postgres?.drop());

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
    const save = await postgres.held_transaction((tx) =>
      reconcile_media_to_articles(tx, article.id, content, null),
    );

    const sweep = create_media({ db, bucket, images: png_inspector }).sweep_orphans({
      now: new Date(),
    });
    await postgres.blocked_or_done(sweep);
    await save.commit();

    expect(await sweep).toBe(0);
    expect(await links_of(article.id)).toHaveLength(1);
    expect(await db.select().from(Media).where(eq(Media.id, media.id))).toHaveLength(1);
  });

  test("a thumbnail chosen while the file is mid-deletion is cleared, not a failed save", async () => {
    const { media } = await old_upload_and_article();
    const sweeping = await postgres.held_transaction((tx) =>
      tx.delete(Media).where(eq(Media.id, media.id)),
    );

    const chosen = db.transaction((tx) =>
      resolve_thumbnail(tx, { image_url: media.url, unit: "%", x: 0, y: 0, width: 50, height: 50 }),
    );
    await postgres.blocked_or_done(chosen);
    await sweeping.commit();

    expect((await chosen).thumbnail_media_id).toBeNull();
  });

  test("a save that meets a file mid-deletion goes through without linking it", async () => {
    const { media, article, content } = await old_upload_and_article();
    const sweeping = await postgres.held_transaction((tx) =>
      tx.delete(Media).where(eq(Media.id, media.id)),
    );

    const save = db.transaction((tx) => reconcile_media_to_articles(tx, article.id, content, null));
    await postgres.blocked_or_done(save);
    await sweeping.commit();

    await expect(save).resolves.toBeUndefined();
    expect(await links_of(article.id)).toHaveLength(0);
  });
});
