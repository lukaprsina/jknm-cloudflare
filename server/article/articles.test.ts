import { describe, expect, test, vi } from "vite-plus/test";
import { eq, getTableColumns } from "drizzle-orm";
import { create_test_db, insert_club_page, insert_media } from "../db/test-helpers";
import { Article, Author, MediaToArticles, users } from "../db/schema";
import { VERSION_COLUMNS } from "./article-rows";
import { create_articles } from "./articles";

async function setup() {
  const db = await create_test_db();
  await db.insert(users).values({ id: "admin", name: "Admin", email: "admin@jknm.si" });
  const public_changed = vi.fn();
  const articles = create_articles({ db, public_changed });
  return { db, articles, public_changed };
}

describe("create", () => {
  test("starts an empty draft with a title, attributed to the actor", async () => {
    const { articles } = await setup();

    const draft = await articles.create({ title: " Nova jama " }, "admin");

    expect(draft.status).toBe("draft");
    expect(draft.title).toBe("Nova jama");
    expect(draft.created_by).toBe("admin");
    expect(draft.content_json).toBeNull();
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

describe("save", () => {
  test("stores title and content, orders authors as given, and leaves the draft undated", async () => {
    const { db, articles } = await setup();
    const [ana, bor] = await add_authors(db, ["Ana", "Bor"]);
    const draft = await articles.create({ title: "Jama" }, "admin");
    const content = { blocks: [{ type: "paragraph", data: { text: "Pozdravljeni" } }] };

    const saved = await articles.save({
      article_id: draft.id,
      article: { title: "Velika jama", content },
      author_ids: [bor!, ana!],
    });

    expect(saved?.title).toBe("Velika jama");
    expect(saved?.content_json).toEqual(content);
    expect(saved?.published_at).toBeNull();
    expect(saved?.articles_to_authors.map((rel) => rel.author.first_name)).toEqual(["Bor", "Ana"]);
  });

  test("keeps stored content and a picked date when a later save omits them", async () => {
    const { articles } = await setup();
    const draft = await articles.create({ title: "Jama" }, "admin");
    const picked = new Date("2026-08-12T00:00:00Z");
    await articles.save({
      article_id: draft.id,
      article: { title: "Jama", published_at: picked, content: paragraph("Pozdravljeni") },
      author_ids: [],
    });

    const again = await articles.save({
      article_id: draft.id,
      article: { title: "Jama 2" },
      author_ids: [],
    });

    expect(again?.published_at).toEqual(picked);
    expect(again?.content_json).toEqual(paragraph("Pozdravljeni"));
  });

  test("trims the title, and a draft may go without one until it is published", async () => {
    const { db, articles } = await setup();
    const { id } = await articles.create({ title: "Jama" }, "admin");
    const edit = (title: string) => ({ article_id: id, article: { title }, author_ids: [] });

    expect((await articles.save(edit(" Velika jama ")))?.title).toBe("Velika jama");
    expect((await articles.save(edit("  ")))?.title).toBe("");

    await expect(articles.publish(edit("  "))).rejects.toThrow(/title/i);
    const row = await db.query.Article.findFirst({ where: eq(Article.id, id) });
    expect(row?.status).toBe("draft");
  });

  test("rejects an unknown article", async () => {
    const { articles } = await setup();
    await expect(
      articles.save({
        article_id: "00000000-0000-4000-8000-000000000000",
        article: { title: "x" },
        author_ids: [],
      }),
    ).rejects.toThrow(/not found/i);
  });
});

const image_block = (url: string) => ({ type: "image", data: { file: { url } } });
const paragraph = (text: string) => ({ blocks: [{ type: "paragraph", data: { text } }] });

/** The media an article keeps from the orphan sweep, in order. */
const links = async (db: Db, article_id: string) =>
  (await db.select().from(MediaToArticles).where(eq(MediaToArticles.article_id, article_id)))
    .sort((a, b) => a.order - b.order)
    .map((link) => link.media_id);

describe("media reconciliation", () => {
  test("each save links exactly the media its content references, in block order", async () => {
    const { db, articles } = await setup();
    const a = await insert_media(db);
    const b = await insert_media(db);
    const draft = await articles.create({ title: "Jama" }, "admin");
    const save = (blocks: object[]) =>
      articles.save({
        article_id: draft.id,
        article: { title: "Jama", content: { blocks: blocks as never } },
        author_ids: [],
      });

    await save([image_block(a.url), image_block(b.url)]);
    expect(await links(db, draft.id)).toEqual([a.id, b.id]);

    await save([image_block(b.url), image_block("https://elsewhere.test/x.jpg")]);
    expect(await links(db, draft.id)).toEqual([b.id]);

    await save([]);
    expect(await links(db, draft.id)).toEqual([]);
  });

  test("the thumbnail's media is linked after the content's, and unlinked when the thumbnail goes", async () => {
    const { db, articles } = await setup();
    const a = await insert_media(db);
    const cover = await insert_media(db);
    const draft = await articles.create({ title: "Jama" }, "admin");
    const save = (thumbnail_url?: string) =>
      articles.save({
        article_id: draft.id,
        article: {
          title: "Jama",
          content: { blocks: [image_block(a.url)] },
          thumbnail_crop: thumbnail_url
            ? {
                image_url: thumbnail_url,
                unit: "%",
                x: 0,
                y: 0,
                width: 100,
                height: 56,
              }
            : undefined,
        },
        author_ids: [],
      });

    await save(cover.url);
    expect(await links(db, draft.id)).toEqual([a.id, cover.id]);

    await save();
    expect(await links(db, draft.id)).toEqual([a.id]);
  });

  test("a save without content keeps the links of the stored content", async () => {
    const { db, articles } = await setup();
    const a = await insert_media(db);
    const draft = await articles.create({ title: "Jama" }, "admin");
    await articles.save({
      article_id: draft.id,
      article: { title: "Jama", content: { blocks: [image_block(a.url)] } },
      author_ids: [],
    });

    await articles.save({ article_id: draft.id, article: { title: "Jama 2" }, author_ids: [] });

    expect(await links(db, draft.id)).toEqual([a.id]);
  });
});

describe("thumbnail", () => {
  const crop = (image_url: string) => ({
    image_url,
    unit: "%" as const,
    x: 10,
    y: 20,
    width: 30,
    height: 40,
  });

  test("a crop of uploaded media is stored; a crop of anything else clears the thumbnail", async () => {
    const { db, articles } = await setup();
    const a = await insert_media(db);
    const draft = await articles.create({ title: "Jama" }, "admin");
    const save = (thumbnail_crop?: ReturnType<typeof crop>) =>
      articles.save({
        article_id: draft.id,
        article: { title: "Jama", thumbnail_crop },
        author_ids: [],
      });

    const with_thumb = await save(crop(a.url));
    expect(with_thumb).toMatchObject({
      thumbnail_media_id: a.id,
      thumbnail_x: 10,
      thumbnail_y: 20,
      thumbnail_width: 30,
      thumbnail_height: 40,
    });

    const external = await save(crop("https://elsewhere.test/x.jpg"));
    expect(external?.thumbnail_media_id).toBeNull();

    const unknown = await save(
      crop(`https://gradivo.jknm.org/${crypto.randomUUID()}/original.jpg`),
    );
    expect(unknown?.thumbnail_media_id).toBeNull();

    await save(crop(a.url));
    const none = await save();
    expect(none?.thumbnail_media_id).toBeNull();
  });
});

const publish = (articles: Articles, article_id: string, title: string) =>
  articles.publish({ article_id, article: { title }, author_ids: [] });

async function publish_new(articles: Articles, title: string) {
  const draft = await articles.create({ title }, "admin");
  return (await publish(articles, draft.id, title)).article;
}

const revise = (articles: Articles, article_id: string) =>
  articles.create_superseding_draft({ article_id }, "admin");

async function row_of(db: Db, article_id: string) {
  const row = await db.query.Article.findFirst({
    where: eq(Article.id, article_id),
    with: { article_slugs: true, articles_to_authors: { with: { author: true } } },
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
    const { articles } = await setup();
    const draft = await articles.create({ title: "Jama" }, "admin");

    const { article, slug } = await publish(articles, draft.id, "Čudovita jama");

    expect(slug).toBe("cudovita-jama");
    expect(article).toMatchObject({ id: draft.id, status: "published", title: "Čudovita jama" });
    expect(slug_pairs(article)).toEqual([["cudovita-jama", true]]);
    expect(article.published_at).toBeInstanceOf(Date);
  });

  test("uses the date picked while it was a draft", async () => {
    const { articles } = await setup();
    const draft = await articles.create({ title: "Jama" }, "admin");
    const picked = new Date("2026-08-12T00:00:00Z");
    await articles.save({
      article_id: draft.id,
      article: { title: "Jama", published_at: picked },
      author_ids: [],
    });

    expect((await publish(articles, draft.id, "Jama")).article.published_at).toEqual(picked);
  });
});

describe("only a draft can be saved or published", () => {
  async function refuses(articles: Articles, article_id: string) {
    const input = { article_id, article: { title: "Vsiljena" }, author_ids: [] };
    await expect(articles.save(input)).rejects.toThrow(/Cannot save/);
    await expect(articles.publish(input)).rejects.toThrow(/Cannot publish/);
  }

  test("not a published, archived or deleted article", async () => {
    const { db, articles } = await setup();
    const { id } = await publish_new(articles, "Jama");
    await refuses(articles, id);
    await articles.archive({ article_id: id });
    await refuses(articles, id);
    await articles.delete({ article_id: id });
    await refuses(articles, id);
    expect(await row_of(db, id)).toMatchObject({ status: "deleted", title: "Jama" });
  });

  test("not a revision that was discarded or already published", async () => {
    const { articles } = await setup();
    const { id } = await publish_new(articles, "Jama");
    const discarded = await revise(articles, id);
    await articles.discard_draft({ article_id: discarded.id });
    await refuses(articles, discarded.id);

    const published = await revise(articles, id);
    await publish(articles, published.id, "Jama");
    await refuses(articles, published.id);
  });
});

describe("slug collisions", () => {
  const slug_for = async (articles: Articles, title: string) =>
    (await publish_new(articles, title)).article_slugs[0]!.slug;

  test("a second live article with the same title gets a numbered slug", async () => {
    const { articles } = await setup();

    expect(await slug_for(articles, "Jama")).toBe("jama");
    expect(await slug_for(articles, "Jama")).toBe("jama-2");
    expect(await slug_for(articles, "Jama")).toBe("jama-3");
  });

  test("a deleted article's slug is reusable, since its URL is a dead end", async () => {
    const { articles } = await setup();
    const first = await publish_new(articles, "Jama");
    await articles.delete({ article_id: first.id });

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
    await articles.archive({ article_id: source.id });
    const revision = await revise(articles, source.id);

    expect(await slug_for(articles, "Jama")).toBe("jama-2");

    await articles.discard_draft({ article_id: revision.id });
    expect(slug_pairs(await row_of(db, source.id))).toEqual([["jama", true]]);
  });
});

describe("archive and delete", () => {
  test("a published article can be archived once", async () => {
    const { articles } = await setup();
    const published = await publish_new(articles, "Jama");

    const archived = await articles.archive({ article_id: published.id });

    expect(archived?.status).toBe("archived");
    expect(archived?.archived_at).toBeInstanceOf(Date);
    await expect(articles.archive({ article_id: published.id })).rejects.toThrow(/Cannot archive/);
  });

  test("a draft can be archived too", async () => {
    const { articles } = await setup();
    const draft = await articles.create({ title: "Jama" }, "admin");

    expect((await articles.archive({ article_id: draft.id }))?.status).toBe("archived");
  });

  test("an article can be deleted once, and deleting is terminal", async () => {
    const { articles } = await setup();
    const published = await publish_new(articles, "Jama");

    const deleted = await articles.delete({ article_id: published.id });

    expect(deleted.status).toBe("deleted");
    expect(deleted.deleted_at).toBeInstanceOf(Date);
    await expect(articles.delete({ article_id: published.id })).rejects.toThrow(/Cannot delete/);
    await expect(articles.archive({ article_id: published.id })).rejects.toThrow(/Cannot archive/);
    await expect(revise(articles, published.id)).rejects.toThrow(/Cannot revise/);
  });

  test.each(["archive", "delete"] as const)(
    "%s on a revision acts on the source and closes the revision",
    async (command) => {
      const { db, articles } = await setup();
      const source = await publish_new(articles, "Jama");
      const revision = await revise(articles, source.id);

      const result = await articles[command]({ article_id: revision.id });

      expect(result?.id).toBe(source.id);
      expect(await status_of(db, source.id)).toBe(command === "archive" ? "archived" : "deleted");
      expect(await status_of(db, revision.id)).toBe("deleted");
    },
  );

  test.each(["archive", "delete"] as const)(
    "%s on an article closes its open revision, which can then not be discarded",
    async (command) => {
      const { db, articles } = await setup();
      const source = await publish_new(articles, "Jama");
      const revision = await revise(articles, source.id);

      await articles[command]({ article_id: source.id });

      expect(await status_of(db, revision.id)).toBe("deleted");
      await expect(articles.discard_draft({ article_id: revision.id })).rejects.toThrow(
        /Cannot discard/,
      );
      expect(await status_of(db, source.id)).toBe(command === "archive" ? "archived" : "deleted");
    },
  );

  test("a closed revision no longer stands for its source", async () => {
    const { db, articles } = await setup();
    const source = await publish_new(articles, "Jama");
    const revision = await revise(articles, source.id);
    await articles.discard_draft({ article_id: revision.id });

    await expect(articles.delete({ article_id: revision.id })).rejects.toThrow(/Cannot delete/);
    await expect(articles.archive({ article_id: revision.id })).rejects.toThrow(/Cannot archive/);

    expect(await status_of(db, source.id)).toBe("published");
  });

  test("a club page can be neither archived nor deleted, also not through its revision", async () => {
    const { db, articles } = await setup();
    const page = await insert_club_page(db, "klub", "Klub");
    const revision = await revise(articles, page.id);

    for (const article_id of [page.id, revision.id]) {
      await expect(articles.archive({ article_id })).rejects.toThrow(/club page/);
      await expect(articles.delete({ article_id })).rejects.toThrow(/club page/);
    }

    expect(await status_of(db, page.id)).toBe("published");
    expect(await status_of(db, revision.id)).toBe("draft");
  });
});

describe("superseding drafts", () => {
  test("revising a published article copies it into a draft and leaves the source live", async () => {
    const { db, articles } = await setup();
    const [ana] = await add_authors(db, ["Ana"]);
    const draft = await articles.create({ title: "Jama" }, "admin");
    const { article: source } = await articles.publish({
      article_id: draft.id,
      article: { title: "Jama" },
      author_ids: [ana!],
    });

    const revision = await revise(articles, source.id);

    expect(revision).toMatchObject({
      status: "draft",
      supersedes_id: source.id,
      created_by: "admin",
    });
    expect(revision.articles_to_authors.map((rel) => rel.author.first_name)).toEqual(["Ana"]);
    expect(await status_of(db, source.id)).toBe("published");
  });

  test("a second revision of the same article reuses the open draft", async () => {
    const { articles } = await setup();
    const source = await publish_new(articles, "Jama");

    const first = await revise(articles, source.id);
    const again = await revise(articles, source.id);

    expect(again.id).toBe(first.id);
  });

  test("an article being unarchived stays archived, and cannot be archived again", async () => {
    const { db, articles } = await setup();
    const source = await publish_new(articles, "Jama");
    await articles.archive({ article_id: source.id });

    const revision = await revise(articles, source.id);

    expect(await status_of(db, source.id)).toBe("archived");
    await expect(articles.archive({ article_id: revision.id })).rejects.toThrow(/Cannot archive/);
    expect(await status_of(db, revision.id)).toBe("draft");
  });

  test("a draft cannot be revised", async () => {
    const { articles } = await setup();
    const draft = await articles.create({ title: "Jama" }, "admin");

    await expect(revise(articles, draft.id)).rejects.toThrow(/Cannot revise/);
  });
});

describe("discard_draft", () => {
  test.each(["published", "archived"] as const)(
    "cancels a revision and leaves its %s source as it was",
    async (status) => {
      const { db, articles } = await setup();
      const source = await publish_new(articles, "Jama");
      if (status === "archived") await articles.archive({ article_id: source.id });
      const before = await row_of(db, source.id);
      const revision = await revise(articles, source.id);

      await articles.discard_draft({ article_id: revision.id });

      expect(await status_of(db, revision.id)).toBe("deleted");
      expect(await row_of(db, source.id)).toEqual(before);
    },
  );

  test("a standalone draft cannot be discarded", async () => {
    const { articles } = await setup();
    const draft = await articles.create({ title: "Jama" }, "admin");

    await expect(articles.discard_draft({ article_id: draft.id })).rejects.toThrow(/standalone/);
  });
});

describe("publishing a revision", () => {
  test("replaces the source's version in place; the retired draft keeps the old one", async () => {
    const { db, articles } = await setup();
    const [ana, bor] = await add_authors(db, ["Ana", "Bor"]);
    const old_image = await insert_media(db);
    const new_image = await insert_media(db);
    const crop = { unit: "%" as const, x: 1, y: 2, width: 30, height: 40 };
    const draft = await articles.create({ title: "Jama" }, "admin");
    const { article: source } = await articles.publish({
      article_id: draft.id,
      article: {
        title: "Jama",
        content: paragraph("Staro"),
        thumbnail_crop: { ...crop, image_url: old_image.url },
      },
      author_ids: [ana!],
    });
    const revision = await revise(articles, source.id);

    const { article } = await articles.publish({
      article_id: revision.id,
      article: {
        title: "Jama",
        content: paragraph("Novo"),
        thumbnail_crop: { ...crop, x: 5, image_url: new_image.url },
      },
      // Ana is on both versions, which a naive swap of the links would trip over.
      author_ids: [bor!, ana!],
    });

    expect(article).toMatchObject({
      id: source.id,
      status: "published",
      supersedes_id: null,
      created_at: source.created_at,
      content_json: paragraph("Novo"),
      thumbnail_media_id: new_image.id,
      thumbnail_x: 5,
    });
    expect(article.articles_to_authors.map((rel) => rel.author.first_name)).toEqual(["Bor", "Ana"]);
    expect(await links(db, source.id)).toEqual([new_image.id]);

    const retired = await row_of(db, revision.id);
    expect(retired).toMatchObject({
      status: "deleted",
      content_json: paragraph("Staro"),
      thumbnail_media_id: old_image.id,
      thumbnail_x: 1,
      article_slugs: [],
    });
    expect(retired.deleted_at).toBeInstanceOf(Date);
    expect(retired.articles_to_authors.map((rel) => rel.author.first_name)).toEqual(["Ana"]);
    expect(await links(db, revision.id)).toEqual([old_image.id]);
  });

  test("without content in the input, the draft's saved content is what goes live", async () => {
    const { articles } = await setup();
    const source = await publish_new(articles, "Jama");
    const revision = await revise(articles, source.id);
    await articles.save({
      article_id: revision.id,
      article: { title: "Jama", content: paragraph("Shranjeno") },
      author_ids: [],
    });

    const { article } = await publish(articles, revision.id, "Jama");

    expect(article.content_json).toEqual(paragraph("Shranjeno"));
  });

  test("a new title mints a new primary slug; reverting it promotes the old one back", async () => {
    const { articles } = await setup();
    const source = await publish_new(articles, "Jama");

    const renamed = await publish(articles, (await revise(articles, source.id)).id, "Velika jama");
    expect(renamed.slug).toBe("velika-jama");
    expect(slug_pairs(renamed.article)).toEqual([
      ["jama", false],
      ["velika-jama", true],
    ]);

    const reverted = await publish(articles, (await revise(articles, source.id)).id, "Jama");
    expect(reverted.slug).toBe("jama");
    expect(slug_pairs(reverted.article)).toEqual([
      ["jama", true],
      ["velika-jama", false],
    ]);
  });

  test("an unchanged title keeps a numbered slug even when the plain one is free again", async () => {
    const { articles } = await setup();
    const first = await publish_new(articles, "Jama");
    const second = await publish_new(articles, "Jama");
    await articles.delete({ article_id: first.id });

    const { slug } = await publish(articles, (await revise(articles, second.id)).id, "Jama");

    expect(slug).toBe("jama-2");
  });

  test("a republished article comes back under every slug, date and legacy id it had", async () => {
    const { db, articles } = await setup();
    const source = await publish_new(articles, "Jama");
    await db.update(Article).set({ legacy_id: 1234 }).where(eq(Article.id, source.id));
    await publish(articles, (await revise(articles, source.id)).id, "Velika jama");
    await articles.archive({ article_id: source.id });

    const { article } = await publish(
      articles,
      (await revise(articles, source.id)).id,
      "Velika jama",
    );

    expect(article).toMatchObject({
      id: source.id,
      status: "published",
      archived_at: null,
      published_at: source.published_at,
      legacy_id: 1234,
    });
    expect(slug_pairs(article)).toEqual([
      ["jama", false],
      ["velika-jama", true],
    ]);
  });

  test("an archived draft gets its first slug and date when it is finally published", async () => {
    const { articles } = await setup();
    const draft = await articles.create({ title: "Jama" }, "admin");
    await articles.archive({ article_id: draft.id });

    const { article, slug } = await publish(
      articles,
      (await revise(articles, draft.id)).id,
      "Jama",
    );

    expect(article.id).toBe(draft.id);
    expect(slug).toBe("jama");
    expect(article.published_at).toBeInstanceOf(Date);
  });

  test("a date picked on the revision wins over the source's, saved earlier or not", async () => {
    const { articles } = await setup();
    const source = await publish_new(articles, "Jama");
    const picked = new Date("2019-05-05T00:00:00Z");
    const article = { title: "Jama", published_at: picked };

    const saved = await revise(articles, source.id);
    await articles.save({ article_id: saved.id, article, author_ids: [] });
    const after_save = await publish(articles, saved.id, "Jama");
    expect(after_save.article.published_at).toEqual(picked);

    const later = new Date("2020-06-06T00:00:00Z");
    const direct = await articles.publish({
      article_id: (await revise(articles, source.id)).id,
      article: { title: "Jama", published_at: later },
      author_ids: [],
    });
    expect(direct.article.published_at).toEqual(later);
  });

  test("a club page keeps its slug when its revision is retitled", async () => {
    const { db, articles } = await setup();
    const page = await insert_club_page(db, "klub", "Klub");

    const { article, slug } = await publish(
      articles,
      (await revise(articles, page.id)).id,
      "O našem klubu",
    );

    expect(article).toMatchObject({ id: page.id, title: "O našem klubu" });
    expect(slug).toBe("klub");
    expect(slug_pairs(article)).toEqual([["klub", true]]);
  });
});

describe("telling the public cache", () => {
  test("publishing changes the public site, a first time and through a revision", async () => {
    const { articles, public_changed } = await setup();

    const source = await publish_new(articles, "Jama");
    expect(public_changed).toHaveBeenCalledTimes(1);

    await publish(articles, (await revise(articles, source.id)).id, "Jama");
    expect(public_changed).toHaveBeenCalledTimes(2);
  });

  test("working on drafts and revisions does not", async () => {
    const { articles, public_changed } = await setup();
    const source = await publish_new(articles, "Jama");
    public_changed.mockClear();

    const draft = await articles.create({ title: "Brezno" }, "admin");
    const revision = await revise(articles, source.id);
    for (const { id } of [draft, revision]) {
      await articles.save({ article_id: id, article: { title: "Novo" }, author_ids: [] });
    }
    await articles.discard_draft({ article_id: revision.id });

    expect(public_changed).not.toHaveBeenCalled();
  });

  test.each(["archive", "delete"] as const)(
    "%s changes the public site only when the article was public",
    async (command) => {
      const { articles, public_changed } = await setup();
      const direct = await publish_new(articles, "Jama");
      const revised = await publish_new(articles, "Brezno");
      const revision = await revise(articles, revised.id);
      const draft = await articles.create({ title: "Osnutek" }, "admin");
      public_changed.mockClear();

      await articles[command]({ article_id: draft.id });
      expect(public_changed).not.toHaveBeenCalled();

      await articles[command]({ article_id: direct.id });
      expect(public_changed).toHaveBeenCalledTimes(1);

      await articles[command]({ article_id: revision.id });
      expect(public_changed).toHaveBeenCalledTimes(2);
    },
  );

  test("deleting an archived article does not", async () => {
    const { articles, public_changed } = await setup();
    const { id } = await publish_new(articles, "Jama");
    await articles.archive({ article_id: id });
    public_changed.mockClear();

    await articles.delete({ article_id: id });

    expect(public_changed).not.toHaveBeenCalled();
  });

  test("happens after the commit, so a page rendered right then is current", async () => {
    const { db, articles, public_changed } = await setup();
    const { id } = await publish_new(articles, "Jama");
    const seen: string[] = [];
    // Inside the transaction this query would wait for it forever.
    public_changed.mockImplementation(async () => void seen.push(await status_of(db, id)));

    await articles.archive({ article_id: id });
    await articles.delete({ article_id: (await publish_new(articles, "Brezno")).id });

    expect(seen[0]).toBe("archived");
    expect(seen).toHaveLength(3);
  });

  test("a failure there does not lose what was published", async () => {
    const { articles, public_changed } = await setup();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    public_changed.mockImplementation(() => {
      throw new Error("cache is down");
    });

    expect((await publish_new(articles, "Jama")).status).toBe("published");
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
      .where(eq(Article.id, source.id));

    const revision = await articles.create_superseding_draft({ article_id: source.id }, "admin");

    expect(revision).toMatchObject({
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
