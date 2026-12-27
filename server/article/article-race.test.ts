import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { create_postgres_db, POSTGRES_URL, type PostgresDb } from "../db/postgres-test-db";
import { Article, ArticleSlug, users } from "../db/schema";
import { create_articles } from "./articles";
import { edit } from "./test-helpers";

describe.skipIf(!POSTGRES_URL)("two admins at once", () => {
  let postgres: PostgresDb;
  let articles: ReturnType<typeof create_articles>;
  beforeAll(async () => {
    postgres = await create_postgres_db();
    articles = create_articles({ db: postgres.db, public_changed: () => {} });
    await postgres.db.insert(users).values({ id: "admin", name: "Admin", email: "admin@jknm.si" });
  });
  afterAll(() => postgres?.drop());

  const publish = async (article_id: string, title: string) =>
    articles.publish(await edit(articles, article_id, { title }));
  const revise = (article_id: string) => articles.revise({ article_id }, "admin");
  async function publish_new(title: string) {
    const draft = await articles.create({ title }, "admin");
    return publish(draft.article_id, title);
  }

  /** Runs the commands so that all of them are under way before any can finish. */
  async function overlapping<T>(article_ids: string[], ...commands: (() => Promise<T>)[]) {
    const holding = await postgres.held_transaction((tx) =>
      tx.select().from(Article).where(inArray(Article.id, article_ids)).for("update"),
    );
    const running = commands.map((command) => command());
    const settled = Promise.allSettled(running);
    await postgres.blocked_or_done(...running);
    await holding.commit();
    return settled;
  }

  const rows_of = (source_id: string) =>
    postgres.db.select().from(Article).where(eq(Article.supersedes_id, source_id));

  test("publishing one revision twice publishes it once", async () => {
    const source = await publish_new("Dvojna objava");
    const revision = await revise(source.article_id);

    const results = await overlapping(
      [source.article_id],
      () => publish(revision.article_id, "Prva"),
      () => publish(revision.article_id, "Druga"),
    );

    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    const refused = results.find((result) => result.status === "rejected");
    expect(String(refused?.reason)).toMatch(/Cannot publish/);
  });

  test("starting a revision twice opens one draft, and both get it", async () => {
    const source = await publish_new("Dvojno urejanje");

    const results = await overlapping(
      [source.article_id],
      () => revise(source.article_id),
      () => revise(source.article_id),
    );

    const ids = results.map((result) => result.status === "fulfilled" && result.value.article_id);
    const drafts = await rows_of(source.article_id);
    expect(drafts).toHaveLength(1);
    expect(ids).toEqual([drafts[0]!.id, drafts[0]!.id]);
  });

  test("deleting an article while its revision is published ends with it deleted", async () => {
    const source = await publish_new("Izbris med objavo");
    const revision = await revise(source.article_id);

    const [deleted] = await overlapping<unknown>(
      [source.article_id],
      () => articles.delete(source),
      () => publish(revision.article_id, "Izbris med objavo"),
    );

    expect(deleted?.status).toBe("fulfilled");
    const [row] = await postgres.db.select().from(Article).where(eq(Article.id, source.article_id));
    expect(row?.status).toBe("deleted");
    expect((await rows_of(source.article_id)).map((draft) => draft.status)).toEqual(["deleted"]);
  });

  test("two articles taking a deleted article's slug do not both get it", async () => {
    const gone = await publish_new("Prosta");
    await articles.delete(gone);
    const a = await articles.create({ title: "Prosta" }, "admin");
    const b = await articles.create({ title: "Prosta" }, "admin");
    // The two share no article row, so what holds them up is the slug itself.
    const holding = await postgres.held_transaction((tx) =>
      tx.select().from(ArticleSlug).where(eq(ArticleSlug.slug, "prosta")).for("update"),
    );

    const running = [publish(a.article_id, "Prosta"), publish(b.article_id, "Prosta")];
    await postgres.blocked_or_done(...running);
    await holding.commit();

    expect((await Promise.all(running)).map(({ slug }) => slug).sort()).toEqual([
      "prosta",
      "prosta-2",
    ]);
    const primary = await postgres.db
      .select({ slug: ArticleSlug.slug })
      .from(ArticleSlug)
      .where(inArray(ArticleSlug.article_id, [a.article_id, b.article_id]));
    expect(primary).toHaveLength(2);
  });
});
