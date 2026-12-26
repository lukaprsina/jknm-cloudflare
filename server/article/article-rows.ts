import { asc, eq, type SQL } from "drizzle-orm";
import { PUBLIC_AUTHOR_COLUMNS } from "../author/public-shape";
import { media_id_of } from "../../lib/media-url";
import type { Db, DbTransaction } from "../db";
import { Article, ArticlesToAuthors, Media } from "../db/schema";

export type ArticleRow = typeof Article.$inferSelect;

/** The single row a `.returning()` must yield. */
export function one<T>(rows: T[]): T {
  const [row] = rows;
  if (rows.length !== 1 || row === undefined) {
    throw new Error(`Expected exactly one item, got ${rows.length}`);
  }
  return row;
}

/** Unwraps a lookup that must succeed. */
export function found<T>(value: T | undefined | null, what = "Article"): T {
  if (value == null) throw new Error(`${what} not found`);
  return value;
}

/**
 * Authors (ordered), slugs and thumbnail media: what every article read needs.
 * Authors are column-narrowed to the public allowlist so email and google ids
 * can never cross a server-to-client boundary from here.
 */
export const ARTICLE_RELATIONS = {
  articles_to_authors: {
    with: { author: { columns: PUBLIC_AUTHOR_COLUMNS } },
    orderBy: asc(ArticlesToAuthors.order),
  },
  article_slugs: true,
  thumbnail_media: true,
} as const;

export function find_article_with_relations(executor: Db | DbTransaction, where: SQL) {
  return executor.query.Article.findFirst({ where, with: ARTICLE_RELATIONS });
}

/** A crop of an image, in percent of the image, as the editor reports it. */
export interface ThumbnailCrop {
  image_url: string;
  unit: "%";
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The thumbnail columns for a crop. The crop names its image by URL; media we
 * did not upload (an external URL) has no row and clears the thumbnail.
 */
export async function resolve_thumbnail(tx: DbTransaction, crop: ThumbnailCrop | undefined) {
  const cleared = {
    thumbnail_media_id: null,
    thumbnail_x: null,
    thumbnail_y: null,
    thumbnail_width: null,
    thumbnail_height: null,
  };
  if (!crop) return cleared;

  const id = media_id_of(crop.image_url);
  // Locked like reconcile's rows: the sweep waits for this save, or has already won.
  const [media] = id
    ? await tx.select({ id: Media.id }).from(Media).where(eq(Media.id, id)).for("key share")
    : [];
  if (!media) return cleared;

  return {
    thumbnail_media_id: media.id,
    thumbnail_x: crop.x,
    thumbnail_y: crop.y,
    thumbnail_width: crop.width,
    thumbnail_height: crop.height,
  };
}

/**
 * The `articles` columns that make up a version of an article: a revision
 * starts with its source's, and publishing it swaps them. Every other column
 * stays with its row (see the classification test), so a new column has to be
 * put in one list or the other.
 */
export const VERSION_COLUMNS = [
  "title",
  "article_kind",
  "published_at",
  "content_json",
  "excerpt",
  "thumbnail_media_id",
  "thumbnail_x",
  "thumbnail_y",
  "thumbnail_width",
  "thumbnail_height",
] as const satisfies readonly (keyof ArticleRow)[];

export type VersionColumns = Pick<ArticleRow, (typeof VERSION_COLUMNS)[number]>;

export function version_columns(article: ArticleRow) {
  return Object.fromEntries(
    VERSION_COLUMNS.map((column) => [column, article[column]]),
  ) as VersionColumns;
}
