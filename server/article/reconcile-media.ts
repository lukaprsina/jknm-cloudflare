import { and, eq, inArray } from "drizzle-orm";
import type { DbTransaction } from "../db";
import { Media, MediaToArticles, type ArticleContentType } from "../db/schema";
import { media_ids_used } from "./content-media";

/**
 * Makes `media_to_articles` mirror the media an article uses: what its content
 * references (each URL names its `media` id) and its thumbnail, so the orphan
 * sweep needs only this table. Ids with no row (external images, deleted media)
 * are skipped. The diff is minimal: re-saving unchanged content writes nothing.
 *
 * The media rows are locked against deletion until the transaction ends, so the
 * orphan sweep cannot remove one between this lookup and the new link.
 */
export async function reconcile_media_to_articles(
  tx: DbTransaction,
  article_id: string,
  content: ArticleContentType | null | undefined,
  thumbnail_media_id: string | null,
) {
  const wanted = media_ids_used(content, thumbnail_media_id);

  const desired =
    wanted.size === 0
      ? []
      : (
          await tx
            .select({ id: Media.id })
            .from(Media)
            .where(inArray(Media.id, [...wanted]))
            .for("key share")
        ).map((row) => row.id);
  const current = (
    await tx
      .select({ media_id: MediaToArticles.media_id })
      .from(MediaToArticles)
      .where(eq(MediaToArticles.article_id, article_id))
  ).map((row) => row.media_id);

  const to_insert = desired.filter((id) => !current.includes(id));
  const to_delete = current.filter((id) => !desired.includes(id));

  if (to_insert.length > 0) {
    await tx
      .insert(MediaToArticles)
      .values(to_insert.map((media_id) => ({ article_id, media_id })));
  }
  if (to_delete.length > 0) {
    await tx
      .delete(MediaToArticles)
      .where(
        and(
          eq(MediaToArticles.article_id, article_id),
          inArray(MediaToArticles.media_id, to_delete),
        ),
      );
  }
}
