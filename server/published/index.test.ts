import { eq } from "drizzle-orm";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { create_articles } from "../article/articles";
import { edit } from "../article/test-helpers";
import { create_authors } from "../author/authors";
import { run_with_db } from "../db";
import { Article, users } from "../db/schema";
import { create_test_db, insert_club_page } from "../db/test-helpers";
import { expire_public } from "../public-cache";
import { get_published } from "./index";

// The part of the framework cache these reads rely on: entries keyed by key
// parts and arguments, stored as JSON, dropped by tag. The real key also has
// the callback's source, which is left out so that reused key parts collide here.
const entries = vi.hoisted(() => new Map<string, { body: string; tags: string[] }>());
vi.mock("next/cache", () => ({
  unstable_cache:
    (read: (...args: unknown[]) => unknown, key: string[], options: { tags: string[] }) =>
    async (...args: unknown[]) => {
      const id = JSON.stringify([key, args]);
      const hit = entries.get(id);
      if (hit) return JSON.parse(hit.body);
      const value = await read(...args);
      entries.set(id, { body: JSON.stringify(value), tags: options.tags });
      return value;
    },
  updateTag: (tag: string) => {
    for (const [id, { tags }] of entries) if (tags.includes(tag)) entries.delete(id);
  },
}));

beforeEach(() => entries.clear());

/** A news article by a guest and a club page, both public. */
async function setup() {
  const db = await create_test_db();
  await db.insert(users).values({ id: "admin", name: "Admin", email: "admin@jknm.si" });
  const deps = { db, public_changed: expire_public };
  const articles = create_articles(deps);
  const authors = create_authors(deps);
  const guest = await authors.add_guest({ first_name: "Ana", last_name: "Novak" });
  const { article_id } = await articles.create({ title: "Jama" }, "admin");
  await articles.publish(await edit(articles, article_id, { author_ids: [guest.id] }));
  await db.update(Article).set({ legacy_id: 12 }).where(eq(Article.id, article_id));
  const club_page = await insert_club_page(db, "klub", "Klub");

  const read_all = () =>
    run_with_db(db, async () => {
      const published = get_published();
      return {
        article: await published.by_slug("jama"),
        club_page: await published.by_content_page("klub"),
        legacy_link: await published.by_legacy_id(12),
        feed: await published.first_page(),
        sitemap: await published.sitemap_entries(),
      };
    });
  return { db, articles, authors, guest, article_id, club_page, read_all };
}

test("every public read is served from the cache until the public site changes", async () => {
  const { db, articles, article_id, read_all } = await setup();
  const before = await read_all();
  // Behind the cache's back, so nothing expires it.
  await db.update(Article).set({ status: "archived" });
  expect(await read_all()).toEqual(before);
  await db.update(Article).set({ status: "published" });

  await articles.archive({ article_id });

  expect(await read_all()).toMatchObject({
    article: { outcome: "not_found" },
    legacy_link: { outcome: "not_found" },
    feed: { cards: [] },
    sitemap: [],
  });
});

test("a published club page revision reaches its page", async () => {
  const { articles, club_page, read_all } = await setup();
  await read_all();

  const revision = await articles.revise({ article_id: club_page.id }, "admin");
  await articles.publish(await edit(articles, revision.article_id, { title: "O klubu" }));

  expect((await read_all()).club_page).toMatchObject({ page: { title: "O klubu" } });
});

test("a renamed author reaches the homepage and the article", async () => {
  const { authors, guest, read_all } = await setup();
  await read_all();

  await authors.rename_guest({ id: guest.id, first_name: "Anja", last_name: "Novak" });

  const { article, feed } = await read_all();
  const byline = [{ display_name: "Anja Novak" }];
  expect(article).toMatchObject({ page: { authors: byline } });
  expect(feed.cards).toMatchObject([{ authors: byline }]);
});

test("an unknown slug is not stored, so junk addresses cannot grow the cache", async () => {
  const { db } = await setup();

  const result = await run_with_db(db, () => get_published().by_slug("ni-je"));

  expect(result).toEqual({ outcome: "not_found" });
  expect(entries.size).toBe(0);
});
