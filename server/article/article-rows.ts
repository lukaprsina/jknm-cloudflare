import { asc, type SQL } from "drizzle-orm";
import { PUBLIC_AUTHOR_COLUMNS } from "../author/public-shape";
import type { Crop } from "../../lib/media-url";
import type { Db, DbTransaction } from "../db";
import { Article, ArticlesToAuthors } from "../db/schema";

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

export type CropColumns = Pick<
  ArticleRow,
  "thumbnail_x" | "thumbnail_y" | "thumbnail_width" | "thumbnail_height"
>;

/** The thumbnail's crop, or null when the whole image is shown. The columns are all set or all null. */
export function stored_crop(row: CropColumns): Crop | null {
  const { thumbnail_x: x, thumbnail_y: y, thumbnail_width: width, thumbnail_height: height } = row;
  return x !== null && y !== null && width !== null && height !== null
    ? { x, y, width, height }
    : null;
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
