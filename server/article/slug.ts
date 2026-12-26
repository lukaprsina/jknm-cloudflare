import { and, eq } from "drizzle-orm";
import { is_content_page } from "../../lib/content-pages";
import { title_to_slug } from "../../lib/title-to-slug";
import type { DbTransaction } from "../db";
import { Article, ArticleSlug, type ArticleKind } from "../db/schema";
import { found, one } from "./article-rows";

const MAX_SLUG_SUFFIX = 99;

/**
 * Claims `base` (or the first free `base-2`, `base-3`, ...) as `article_id`'s
 * primary slug and returns the row. A club page's slug is never free: news that
 * took it would hide the page. A candidate is not a collision when it:
 *
 * - already belongs to `article_id` (a demoted slug from an earlier retitle
 *   being reverted): it is promoted instead of burning a suffix;
 * - belongs to a `deleted` article, which 404s unconditionally, so its slug is
 *   an unreachable dead end that is better reassigned than skipped.
 *
 * A candidate owned by a different live article is a real collision.
 */
async function assign_primary_slug(tx: DbTransaction, article_id: string, base: string) {
  for (let suffix = 1; suffix <= MAX_SLUG_SUFFIX; suffix += 1) {
    const candidate = suffix === 1 ? base : `${base}-${suffix}`;
    if (is_content_page(candidate)) continue;
    // Locked before its owner is read: two publishes reusing a deleted article's
    // slug take turns, and the second sees that the first now owns it.
    const [existing] = await tx
      .select()
      .from(ArticleSlug)
      .where(eq(ArticleSlug.slug, candidate))
      .for("update");
    if (!existing) return insert_primary_slug(tx, article_id, candidate);

    const owner = await tx.query.Article.findFirst({
      where: eq(Article.id, existing.article_id),
      columns: { status: true },
    });
    if (existing.article_id !== article_id && owner?.status !== "deleted") continue;

    return one(
      await tx
        .update(ArticleSlug)
        .set({ article_id, is_primary: true })
        .where(eq(ArticleSlug.id, existing.id))
        .returning(),
    );
  }

  return insert_primary_slug(tx, article_id, `${base}-${Date.now()}`);
}

async function insert_primary_slug(tx: DbTransaction, article_id: string, slug: string) {
  return one(
    await tx.insert(ArticleSlug).values({ slug, article_id, is_primary: true }).returning(),
  );
}

/**
 * The public slug an article is published under. The first publish mints one
 * from the title; later ones keep it unless the title changed, which mints a
 * new primary slug and demotes the old one (kept, so it still resolves).
 *
 * A club page's route is fixed, so its slug never moves. Nothing here can mint
 * one: a club page without a slug is broken data.
 */
export async function resolve_publish_slug(
  tx: DbTransaction,
  article: { id: string; article_kind: ArticleKind; title: string },
  new_title: string,
) {
  const primary = await tx.query.ArticleSlug.findFirst({
    where: and(eq(ArticleSlug.article_id, article.id), eq(ArticleSlug.is_primary, true)),
  });
  if (article.article_kind === "content") return found(primary, "Club page slug").slug;
  if (primary && article.title === new_title) return primary.slug;

  if (primary) {
    await tx.update(ArticleSlug).set({ is_primary: false }).where(eq(ArticleSlug.id, primary.id));
  }
  return (await assign_primary_slug(tx, article.id, title_to_slug(new_title))).slug;
}
