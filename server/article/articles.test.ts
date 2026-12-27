import { describe, expect, test, vi } from "vite-plus/test";
import { asc, eq, getTableColumns } from "drizzle-orm";
import { create_test_db, insert_club_page, insert_media } from "../db/test-helpers";
import { Article, ArticlesToAuthors, Author, MediaToArticles, users } from "../db/schema";
import { VERSION_COLUMNS } from "./article-rows";
import type { Draft } from "./draft";
import { create_articles } from "./articles";
import { edit, EMPTY_DRAFT } from "./test-helpers";

async function setup() {
  const db = await create_test_db();
  await db.insert(users).values({ id: "admin", name: "Admin", email: "admin@jknm.si" });
  const public_changed = vi.fn();
  const articles = create_articles({ db, public_changed });
  return { db, articles, public_changed };
}

describe("create", () => {
  test("starts an empty draft with a title, attributed to the actor", async () => {
    const { db, articles } = await setup();

    const { article_id } = await articles.create({ title: " Nova jama " }, "admin");

    expect(await row_of(db, article_id)).toMatchObject({ status: "draft", created_by: "admin" });
    expect(await articles.load({ article_id })).toEqual({ ...EMPTY_DRAFT, title: "Nova jama" });
  });
});

type Articles = Awaited<ReturnType<typeof setup>>["articles"];
type Db = Awaited<ReturnType<typeof setup>>["db"];

async function add_authors(db: Db, names: string[]) {
  const rows = await db
    .insert(Author)
    .values(
      names.map((first_name) => ({ author_type: "guest" as const, first_name, last_name: "X" })),
    )
    .returning();
  return rows.map((row) => row.id);
}

describe("load", () => {
  test.each([
    ["cropped", { x: 100 / 3, y: 0.1, width: 200 / 3, height: 37.5 }],
    ["uncropped", null],
  ])("saving what was loaded changes nothing, with a thumbnail that is %s", async (_, crop) => {
    const { db, articles } = await setup();
    const [ana, bor] = await add_authors(db, ["Ana", "Bor"]);
    const cover = await insert_media(db);
    const image = await insert_media(db);
    const { article_id } = await articles.create({ title: "Jama" }, "admin");
    await articles.save({
      article_id,
      draft: {
        title: "Velika jama",
        content: { blocks: [image_block(image.url)] },
        published_at: new Date("2026-08-12T00:00:00Z"),
        thumbnail: { media_id: cover.id, crop },
        author_ids: [bor!, ana!],
      },
    });
    const { updated_at: _before, ...before } = await row_of(db, article_id);

    const loaded = await articles.load({ article_id });
    await articles.save({ article_id, draft: loaded });

    const { updated_at: _after, ...after } = await row_of(db, article_id);
    expect(after).toEqual(before);
    expect(await links(db, article_id)).toEqual([cover.id, image.id].sort());
    expect(loaded.author_ids).toEqual([bor, ana]);
    expect(loaded.thumbnail).toMatchObject({ media_id: cover.id });
    expect(loaded.thumbnail?.crop === null).toBe(crop === null);
  });
});

describe("save", () => {
  test("stores title and content, orders authors as given, and leaves the draft undated", async () => {
    const { db, articles } = await setup();
    const [ana, bor] = await add_authors(db, ["Ana", "Bor"]);
    const draft = await articles.create({ title: "Jama" }, "admin");
    const content = { blocks: [{ type: "paragraph", data: { text: "Pozdravljeni" } }] };

    await articles.save(
      await edit(articles, draft.article_id, {
        title: "Velika jama",
        content,
        author_ids: [bor!, ana!],
      }),
    );

    expect(await articles.load(draft)).toEqual({
      title: "Velika jama",
      content,
      published_at: null,
      thumbnail: null,
      author_ids: [bor, ana],
    });
  });

  test("a picked date can be cleared again", async () => {
    const { articles } = await setup();
    const { article_id } = await articles.create({ title: "Jama" }, "admin");
    await articles.save(await edit(articles, article_id, { published_at: new Date() }));

    await articles.save(await edit(articles, article_id, { published_at: null }));

    expect((await articles.load({ article_id })).published_at).toBeNull();
  });

  test("trims the title, and a draft may go without one until it is published", async () => {
    const { db, articles } = await setup();
    const { article_id } = await articles.create({ title: "Jama" }, "admin");
    const titled = (title: string) => edit(articles, article_id, { title });

    await articles.save(await titled(" Velika jama "));
    expect((await articles.load({ article_id })).title).toBe("Velika jama");
    await articles.save(await titled("  "));
    expect((await articles.load({ article_id })).title).toBe("");

    await expect(articles.publish(await titled("  "))).rejects.toThrow(/title/i);
    expect(await status_of(db, article_id)).toBe("draft");
  });

  test("rejects an unknown article", async () => {
    const { articles } = await setup();
    const article_id = "00000000-0000-4000-8000-000000000000";
    await expect(articles.load({ article_id })).rejects.toThrow(/not found/i);
    await expect(articles.save({ article_id, draft: EMPTY_DRAFT })).rejects.toThrow(/not found/i);
  });
});

const image_block = (url: string) => ({ type: "image", data: { file: { url } } });
const paragraph = (text: string) => ({ blocks: [{ type: "paragraph", data: { text } }] });

/** The media an article keeps from the orphan sweep. */
const links = async (db: Db, article_id: string) =>
  (await db.select().from(MediaToArticles).where(eq(MediaToArticles.article_id, article_id)))
    .map((link) => link.media_id)
    .sort();

describe("media reconciliation", () => {
  test("each save links exactly the media its content references", async () => {
    const { db, articles } = await setup();
    const a = await insert_media(db);
    const b = await insert_media(db);
    const draft = await articles.create({ title: "Jama" }, "admin");
    const save = async (blocks: object[]) =>
      articles.save(
        await edit(articles, draft.article_id, { content: { blocks: blocks as never } }),
      );

    await save([image_block(a.url), image_block(b.url)]);
    expect(await links(db, draft.article_id)).toEqual([a.id, b.id].sort());

    await save([image_block(b.url), image_block("https://elsewhere.test/x.jpg")]);
    expect(await links(db, draft.article_id)).toEqual([b.id]);

    await save([]);
    expect(await links(db, draft.article_id)).toEqual([]);
  });

  test("the thumbnail's media is linked too, and unlinked when the thumbnail goes", async () => {
    const { db, articles } = await setup();
    const a = await insert_media(db);
    const cover = await insert_media(db);
    const draft = await articles.create({ title: "Jama" }, "admin");
    const save = async (thumbnail: Draft["thumbnail"]) =>
      articles.save(
        await edit(articles, draft.article_id, {
          content: { blocks: [image_block(a.url)] },
          thumbnail,
        }),
      );

    await save({ media_id: cover.id, crop: null });
    expect(await links(db, draft.article_id)).toEqual([a.id, cover.id].sort());

    await save(null);
    expect(await links(db, draft.article_id)).toEqual([a.id]);
  });
});

describe("thumbnail", () => {
  test("one whose media does not exist fails the save, and the draft keeps what it had", async () => {
    const { db, articles } = await setup();
    const cover = await insert_media(db);
    const { article_id } = await articles.create({ title: "Jama" }, "admin");
    const crop = { x: 10, y: 20, width: 30, height: 40 };
    const saved = await edit(articles, article_id, { thumbnail: { media_id: cover.id, crop } });
    await articles.save(saved);

    const missing = { media_id: crypto.randomUUID(), crop };
    await expect(
      articles.save(await edit(articles, article_id, { title: "Novo", thumbnail: missing })),
    ).rejects.toThrow();

    expect(await articles.load({ article_id })).toEqual(saved.draft);
  });
});

const publish = async (articles: Articles, article_id: string, title: string) =>
  articles.publish(await edit(articles, article_id, { title }));

async function publish_new(articles: Articles, title: string) {
  const draft = await articles.create({ title }, "admin");
  return publish(articles, draft.article_id, title);
}

const revise = (articles: Articles, article_id: string) => articles.revise({ article_id }, "admin");

async function publish_revision(articles: Articles, source_id: string, changes: Partial<Draft>) {
  const revision = await revise(articles, source_id);
  return articles.publish(await edit(articles, revision.article_id, changes));
}

async function row_of(db: Db, article_id: string) {
  const row = await db.query.Article.findFirst({
    where: eq(Article.id, article_id),
    with: {
      article_slugs: true,
      articles_to_authors: { with: { author: true }, orderBy: asc(ArticlesToAuthors.order) },
    },
  });
  return row!;
}

const status_of = async (db: Db, article_id: string) => (await row_of(db, article_id)).status;

function slug_pairs(article: { article_slugs: { slug: string; is_primary: boolean }[] }) {
  return article.article_slugs
    .map((s) => [s.slug, s.is_primary] as const)
    .sort(([a], [b]) => a.localeCompare(b));
}

describe("a first publish", () => {
  test("takes the public slug from the title and dates the article", async () => {
    const { db, articles } = await setup();
    const draft = await articles.create({ title: "Jama" }, "admin");

    const published = await publish(articles, draft.article_id, "Čudovita jama");

    expect(published).toEqual({ article_id: draft.article_id, slug: "cudovita-jama" });
    const article = await row_of(db, draft.article_id);
    expect(article).toMatchObject({
      status: "published",
      title: "Čudovita jama",
    });
    expect(slug_pairs(article)).toEqual([["cudovita-jama", true]]);
    expect(article.published_at).toBeInstanceOf(Date);
  });

  test("uses the date picked while it was a draft", async () => {
    const { db, articles } = await setup();
    const draft = await articles.create({ title: "Jama" }, "admin");
    const picked = new Date("2026-08-12T00:00:00Z");
    await articles.save(await edit(articles, draft.article_id, { published_at: picked }));

    await publish(articles, draft.article_id, "Jama");

    expect((await row_of(db, draft.article_id)).published_at).toEqual(picked);
  });
});

describe("only a draft can be loaded, saved or published", () => {
  async function refuses(articles: Articles, article_id: string) {
    const input = { article_id, draft: { ...EMPTY_DRAFT, title: "Vsiljena" } };
    await expect(articles.load({ article_id })).rejects.toThrow(/Cannot load/);
    await expect(articles.save(input)).rejects.toThrow(/Cannot save/);
    await expect(articles.publish(input)).rejects.toThrow(/Cannot publish/);
  }

  test("not a published, archived or deleted article", async () => {
    const { db, articles } = await setup();
    const { article_id } = await publish_new(articles, "Jama");
    await refuses(articles, article_id);
    await articles.archive({ article_id });
    await refuses(articles, article_id);
    await articles.delete({ article_id });
    await refuses(articles, article_id);
    expect(await row_of(db, article_id)).toMatchObject({ status: "deleted", title: "Jama" });
  });

  test("not a revision that was discarded or already published", async () => {
    const { articles } = await setup();
    const { article_id } = await publish_new(articles, "Jama");
    const discarded = await revise(articles, article_id);
    await articles.discard(discarded);
    await refuses(articles, discarded.article_id);

    const published = await revise(articles, article_id);
    await publish(articles, published.article_id, "Jama");
    await refuses(articles, published.article_id);
  });
});

describe("slug collisions", () => {
  const slug_for = async (articles: Articles, title: string) =>
    (await publish_new(articles, title)).slug;

  test("a second live article with the same title gets a numbered slug", async () => {
    const { db, articles } = await setup();

    expect(await slug_for(articles, "Jama")).toBe("jama");
    expect(await slug_for(articles, "Jama")).toBe("jama-2");
    const third = await publish_new(articles, "Jama");
    expect(third.slug).toBe("jama-3");
    expect(slug_pairs(await row_of(db, third.article_id))).toEqual([["jama-3", true]]);
  });

  test("a deleted article's slug is reusable, since its URL is a dead end", async () => {
    const { articles } = await setup();
    const first = await publish_new(articles, "Jama");
    await articles.delete(first);

    expect(await slug_for(articles, "Jama")).toBe("jama");
  });

  test("news never takes a club page's slug, whether or not the page exists", async () => {
    const { articles } = await setup();

    expect(await slug_for(articles, "Klub")).toBe("klub-2");
    expect(await slug_for(articles, "Varstvo")).toBe("varstvo-2");
  });

  test("an article keeps its slug while it is being unarchived", async () => {
    const { db, articles } = await setup();
    const source = await publish_new(articles, "Jama");
    await articles.archive(source);
    const revision = await revise(articles, source.article_id);

    expect(await slug_for(articles, "Jama")).toBe("jama-2");

    await articles.discard(revision);
    expect(slug_pairs(await row_of(db, source.article_id))).toEqual([["jama", true]]);
  });
});

describe("archive and delete", () => {
  test("a published article can be archived once", async () => {
    const { db, articles } = await setup();
    const published = await publish_new(articles, "Jama");

    await articles.archive(published);

    const row = await row_of(db, published.article_id);
    expect(row.status).toBe("archived");
    expect(row.archived_at).toBeInstanceOf(Date);
    await expect(articles.archive(published)).rejects.toThrow(/Cannot archive/);
  });

  test("a draft can be archived too", async () => {
    const { db, articles } = await setup();
    const draft = await articles.create({ title: "Jama" }, "admin");

    expect(await articles.archive(draft)).toEqual(draft);
    expect(await status_of(db, draft.article_id)).toBe("archived");
  });

  test("an article can be deleted once, and deleting is terminal", async () => {
    const { db, articles } = await setup();
    const published = await publish_new(articles, "Jama");

    await articles.delete(published);

    const row = await row_of(db, published.article_id);
    expect(row.status).toBe("deleted");
    expect(row.deleted_at).toBeInstanceOf(Date);
    await expect(articles.delete(published)).rejects.toThrow(/Cannot delete/);
    await expect(articles.archive(published)).rejects.toThrow(/Cannot archive/);
    await expect(revise(articles, published.article_id)).rejects.toThrow(/Cannot revise/);
  });

  test.each(["archive", "delete"] as const)(
    "%s on a revision acts on the source and closes the revision",
    async (command) => {
      const { db, articles } = await setup();
      const source = await publish_new(articles, "Jama");
      const revision = await revise(articles, source.article_id);

      const result = await articles[command](revision);

      // There is nothing to go on with after a delete.
      expect(result).toEqual(command === "archive" ? { article_id: source.article_id } : undefined);
      expect(await status_of(db, source.article_id)).toBe(
        command === "archive" ? "archived" : "deleted",
      );
      expect(await status_of(db, revision.article_id)).toBe("deleted");
    },
  );

  test.each(["archive", "delete"] as const)(
    "%s on an article closes its open revision, which can then not be discarded",
    async (command) => {
      const { db, articles } = await setup();
      const source = await publish_new(articles, "Jama");
      const revision = await revise(articles, source.article_id);

      await articles[command](source);

      expect(await status_of(db, revision.article_id)).toBe("deleted");
      await expect(articles.discard(revision)).rejects.toThrow(/Cannot discard/);
      expect(await status_of(db, source.article_id)).toBe(
        command === "archive" ? "archived" : "deleted",
      );
    },
  );

  test("a closed revision no longer stands for its source", async () => {
    const { db, articles } = await setup();
    const source = await publish_new(articles, "Jama");
    const revision = await revise(articles, source.article_id);
    await articles.discard(revision);

    await expect(articles.delete(revision)).rejects.toThrow(/Cannot delete/);
    await expect(articles.archive(revision)).rejects.toThrow(/Cannot archive/);

    expect(await status_of(db, source.article_id)).toBe("published");
  });

  test("a club page can be neither archived nor deleted, also not through its revision", async () => {
    const { db, articles } = await setup();
    const page = await insert_club_page(db, "klub", "Klub");
    const revision = await revise(articles, page.id);

    for (const article_id of [page.id, revision.article_id]) {
      await expect(articles.archive({ article_id })).rejects.toThrow(/club page/);
      await expect(articles.delete({ article_id })).rejects.toThrow(/club page/);
    }

    expect(await status_of(db, page.id)).toBe("published");
    expect(await status_of(db, revision.article_id)).toBe("draft");
  });
});

describe("superseding drafts", () => {
  test("revising a published article copies it into a draft and leaves the source live", async () => {
    const { db, articles } = await setup();
    const [ana] = await add_authors(db, ["Ana"]);
    const draft = await articles.create({ title: "Jama" }, "admin");
    const source = await articles.publish(
      await edit(articles, draft.article_id, { author_ids: [ana!] }),
    );

    const revision = await revise(articles, source.article_id);

    const row = await row_of(db, revision.article_id);
    expect(row).toMatchObject({
      status: "draft",
      supersedes_id: source.article_id,
      created_by: "admin",
    });
    expect(row.articles_to_authors.map((rel) => rel.author.first_name)).toEqual(["Ana"]);
    expect(await status_of(db, source.article_id)).toBe("published");
  });

  test("a second revision of the same article reuses the open draft", async () => {
    const { articles } = await setup();
    const source = await publish_new(articles, "Jama");

    const first = await revise(articles, source.article_id);
    const again = await revise(articles, source.article_id);

    expect(again).toEqual(first);
  });

  test("an article being unarchived stays archived, and cannot be archived again", async () => {
    const { db, articles } = await setup();
    const source = await publish_new(articles, "Jama");
    await articles.archive(source);

    const revision = await revise(articles, source.article_id);

    expect(await status_of(db, source.article_id)).toBe("archived");
    await expect(articles.archive(revision)).rejects.toThrow(/Cannot archive/);
    expect(await status_of(db, revision.article_id)).toBe("draft");
  });

  test("a draft cannot be revised", async () => {
    const { articles } = await setup();
    const draft = await articles.create({ title: "Jama" }, "admin");

    await expect(revise(articles, draft.article_id)).rejects.toThrow(/Cannot revise/);
  });
});

describe("discard", () => {
  test.each(["published", "archived"] as const)(
    "cancels a revision and leaves its %s source as it was",
    async (status) => {
      const { db, articles } = await setup();
      const source = await publish_new(articles, "Jama");
      if (status === "archived") await articles.archive(source);
      const before = await row_of(db, source.article_id);
      const revision = await revise(articles, source.article_id);

      expect(await articles.discard(revision)).toEqual({ article_id: source.article_id });

      expect(await status_of(db, revision.article_id)).toBe("deleted");
      expect(await row_of(db, source.article_id)).toEqual(before);
    },
  );

  test("a standalone draft cannot be discarded", async () => {
    const { articles } = await setup();
    const draft = await articles.create({ title: "Jama" }, "admin");

    await expect(articles.discard(draft)).rejects.toThrow(/standalone/);
  });
});

describe("publishing a revision", () => {
  test("replaces the source's version in place; the retired draft keeps the old one", async () => {
    const { db, articles } = await setup();
    const [ana, bor] = await add_authors(db, ["Ana", "Bor"]);
    const old_image = await insert_media(db);
    const new_image = await insert_media(db);
    const crop = { x: 1, y: 2, width: 30, height: 40 };
    const draft = await articles.create({ title: "Jama" }, "admin");
    const source = await articles.publish({
      article_id: draft.article_id,
      draft: {
        title: "Jama",
        content: paragraph("Staro"),
        published_at: null,
        thumbnail: { media_id: old_image.id, crop },
        author_ids: [ana!],
      },
    });
    const { created_at } = await row_of(db, source.article_id);
    const revision = await revise(articles, source.article_id);

    const published = await articles.publish(
      await edit(articles, revision.article_id, {
        content: paragraph("Novo"),
        thumbnail: { media_id: new_image.id, crop: { ...crop, x: 5 } },
        // Ana is on both versions, which a naive swap of the links would trip over.
        author_ids: [bor!, ana!],
      }),
    );

    expect(published.article_id).toBe(source.article_id);
    const article = await row_of(db, source.article_id);
    expect(article).toMatchObject({
      status: "published",
      supersedes_id: null,
      created_at,
      content_json: paragraph("Novo"),
      thumbnail_media_id: new_image.id,
      thumbnail_x: 5,
    });
    expect(article.articles_to_authors.map((rel) => rel.author.first_name)).toEqual(["Bor", "Ana"]);
    expect(await links(db, source.article_id)).toEqual([new_image.id]);

    const retired = await row_of(db, revision.article_id);
    expect(retired).toMatchObject({
      status: "deleted",
      content_json: paragraph("Staro"),
      thumbnail_media_id: old_image.id,
      thumbnail_x: 1,
      article_slugs: [],
    });
    expect(retired.deleted_at).toBeInstanceOf(Date);
    expect(retired.articles_to_authors.map((rel) => rel.author.first_name)).toEqual(["Ana"]);
    expect(await links(db, revision.article_id)).toEqual([old_image.id]);
  });

  test("a new title mints a new primary slug; reverting it promotes the old one back", async () => {
    const { db, articles } = await setup();
    const source = await publish_new(articles, "Jama");

    const renamed = await publish_revision(articles, source.article_id, { title: "Velika jama" });
    expect(renamed.slug).toBe("velika-jama");
    expect(slug_pairs(await row_of(db, source.article_id))).toEqual([
      ["jama", false],
      ["velika-jama", true],
    ]);

    const reverted = await publish_revision(articles, source.article_id, { title: "Jama" });
    expect(reverted.slug).toBe("jama");
    expect(slug_pairs(await row_of(db, source.article_id))).toEqual([
      ["jama", true],
      ["velika-jama", false],
    ]);
  });

  test("an unchanged title keeps a numbered slug even when the plain one is free again", async () => {
    const { articles } = await setup();
    const first = await publish_new(articles, "Jama");
    const second = await publish_new(articles, "Jama");
    await articles.delete(first);

    const { slug } = await publish_revision(articles, second.article_id, { title: "Jama" });

    expect(slug).toBe("jama-2");
  });

  test("a republished article comes back under every slug, date and legacy id it had", async () => {
    const { db, articles } = await setup();
    const source = await publish_new(articles, "Jama");
    await db.update(Article).set({ legacy_id: 1234 }).where(eq(Article.id, source.article_id));
    const { published_at } = await row_of(db, source.article_id);
    await publish_revision(articles, source.article_id, { title: "Velika jama" });
    await articles.archive(source);

    await publish_revision(articles, source.article_id, { title: "Velika jama" });

    const article = await row_of(db, source.article_id);
    expect(article).toMatchObject({
      status: "published",
      archived_at: null,
      published_at,
      legacy_id: 1234,
    });
    expect(slug_pairs(article)).toEqual([
      ["jama", false],
      ["velika-jama", true],
    ]);
  });

  test("an archived draft gets its first slug and date when it is finally published", async () => {
    const { db, articles } = await setup();
    const draft = await articles.create({ title: "Jama" }, "admin");
    await articles.archive(draft);

    const published = await publish_revision(articles, draft.article_id, { title: "Jama" });

    expect(published).toEqual({ article_id: draft.article_id, slug: "jama" });
    expect((await row_of(db, draft.article_id)).published_at).toBeInstanceOf(Date);
  });

  test("a date picked on the revision wins over the source's, saved earlier or not", async () => {
    const { db, articles } = await setup();
    const source = await publish_new(articles, "Jama");
    const date_of_source = async () => (await row_of(db, source.article_id)).published_at;

    const picked = new Date("2019-05-05T00:00:00Z");
    const saved = await revise(articles, source.article_id);
    await articles.save(await edit(articles, saved.article_id, { published_at: picked }));
    await publish(articles, saved.article_id, "Jama");
    expect(await date_of_source()).toEqual(picked);

    const later = new Date("2020-06-06T00:00:00Z");
    await publish_revision(articles, source.article_id, { published_at: later });
    expect(await date_of_source()).toEqual(later);
  });

  test("clearing the date on a revision publishes it as new", async () => {
    const { db, articles } = await setup();
    const draft = await articles.create({ title: "Jama" }, "admin");
    const old = new Date("2019-05-05T00:00:00Z");
    const source = await articles.publish(
      await edit(articles, draft.article_id, { published_at: old }),
    );
    const started = Date.now();

    await publish_revision(articles, source.article_id, { published_at: null });

    const { published_at } = await row_of(db, source.article_id);
    expect(published_at!.getTime()).toBeGreaterThanOrEqual(started);
  });

  test("a club page keeps its slug when its revision is retitled", async () => {
    const { db, articles } = await setup();
    const page = await insert_club_page(db, "klub", "Klub");

    const published = await publish_revision(articles, page.id, { title: "O našem klubu" });

    expect(published).toEqual({ article_id: page.id, slug: "klub" });
    const article = await row_of(db, page.id);
    expect(article.title).toBe("O našem klubu");
    expect(slug_pairs(article)).toEqual([["klub", true]]);
  });
});

describe("telling the public cache", () => {
  test("publishing changes the public site, a first time and through a revision", async () => {
    const { articles, public_changed } = await setup();

    const source = await publish_new(articles, "Jama");
    expect(public_changed).toHaveBeenCalledTimes(1);

    await publish_revision(articles, source.article_id, { title: "Jama" });
    expect(public_changed).toHaveBeenCalledTimes(2);
  });

  test("working on drafts and revisions does not", async () => {
    const { articles, public_changed } = await setup();
    const source = await publish_new(articles, "Jama");
    public_changed.mockClear();

    const draft = await articles.create({ title: "Brezno" }, "admin");
    const revision = await revise(articles, source.article_id);
    for (const { article_id } of [draft, revision]) {
      await articles.save(await edit(articles, article_id, { title: "Novo" }));
    }
    await articles.discard(revision);

    expect(public_changed).not.toHaveBeenCalled();
  });

  test.each(["archive", "delete"] as const)(
    "%s changes the public site only when the article was public",
    async (command) => {
      const { articles, public_changed } = await setup();
      const direct = await publish_new(articles, "Jama");
      const revised = await publish_new(articles, "Brezno");
      const revision = await revise(articles, revised.article_id);
      const draft = await articles.create({ title: "Osnutek" }, "admin");
      public_changed.mockClear();

      await articles[command](draft);
      expect(public_changed).not.toHaveBeenCalled();

      await articles[command](direct);
      expect(public_changed).toHaveBeenCalledTimes(1);

      await articles[command](revision);
      expect(public_changed).toHaveBeenCalledTimes(2);
    },
  );

  test("deleting an archived article does not", async () => {
    const { articles, public_changed } = await setup();
    const { article_id } = await publish_new(articles, "Jama");
    await articles.archive({ article_id });
    public_changed.mockClear();

    await articles.delete({ article_id });

    expect(public_changed).not.toHaveBeenCalled();
  });

  test("happens after the commit, so a page rendered right then is current", async () => {
    const { db, articles, public_changed } = await setup();
    const { article_id } = await publish_new(articles, "Jama");
    const seen: string[] = [];
    // Inside the transaction this query would wait for it forever.
    public_changed.mockImplementation(async () => void seen.push(await status_of(db, article_id)));

    await articles.archive({ article_id });
    await articles.delete(await publish_new(articles, "Brezno"));

    expect(seen[0]).toBe("archived");
    expect(seen).toHaveLength(3);
  });

  test("a failure there does not lose what was published", async () => {
    const { db, articles, public_changed } = await setup();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    public_changed.mockImplementation(() => {
      throw new Error("cache is down");
    });

    const { article_id } = await publish_new(articles, "Jama");

    expect(await status_of(db, article_id)).toBe("published");
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("what belongs to a version", () => {
  // Columns that stay with their row, so a revision neither copies nor publishes them. A new `articles`
  // column fails the classification test below until it is put in one list.
  const STAYS_WITH_ROW = [
    "id", // its own row
    "status", // a revision is always a draft
    "supersedes_id", // points at the source instead
    "created_by", // the actor who started the article, or the revision
    "created_at",
    "updated_at",
    "legacy_id", // the identity of the source, which publishing keeps
    "archived_at",
    "deleted_at",
    "published_year", // generated from published_at
  ];

  test("every articles column either belongs to a version or stays with its row", () => {
    const all = Object.keys(getTableColumns(Article)).sort();
    const classified = [...VERSION_COLUMNS, ...STAYS_WITH_ROW].sort();

    expect(classified).toEqual(all);
  });

  test("copies content, kind, date, excerpt and thumbnail crop", async () => {
    const { db, articles } = await setup();
    const media = await insert_media(db);
    const source = await publish_new(articles, "Zgodovina");
    const content = { blocks: [{ type: "paragraph", data: { text: "Besedilo" } }] };
    const published_at = new Date("2018-03-04T00:00:00Z");
    await db
      .update(Article)
      .set({
        article_kind: "content",
        published_at,
        content_json: content,
        excerpt: "Povzetek",
        thumbnail_media_id: media.id,
        thumbnail_x: 1,
        thumbnail_y: 2,
        thumbnail_width: 3,
        thumbnail_height: 4,
      })
      .where(eq(Article.id, source.article_id));

    const revision = await revise(articles, source.article_id);

    expect(await row_of(db, revision.article_id)).toMatchObject({
      title: "Zgodovina",
      article_kind: "content",
      published_at,
      content_json: content,
      excerpt: "Povzetek",
      thumbnail_media_id: media.id,
      thumbnail_x: 1,
      thumbnail_y: 2,
      thumbnail_width: 3,
      thumbnail_height: 4,
    });
  });
});
