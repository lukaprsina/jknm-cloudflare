import type { Crop } from "../../lib/media-url";
import type { ArticleContentType } from "../db/schema";
import { stored_crop, type ArticleRow, type VersionColumns } from "./article-rows";

/**
 * Everything an admin edits about an article. Loaded, saved and published in
 * this one shape with every field present, so saving what was loaded changes
 * nothing, and no field can be cleared by forgetting it.
 */
export interface Draft {
  /** Plain text, and the only place the title is kept: the content holds just the body. */
  title: string;
  /** Null when nothing has been written. */
  content: ArticleContentType | null;
  /** The date the article will be published under. Null: not picked, so the moment it is published. */
  published_at: Date | null;
  /** The card image. A null crop shows the whole image. */
  thumbnail: { media_id: string; crop: Crop | null } | null;
  /** In byline order. */
  author_ids: number[];
}

/** A stored article as the editor loads it. */
export function to_draft(
  article: ArticleRow & { articles_to_authors: { author_id: number }[] },
): Draft {
  return {
    title: article.title,
    content: article.content_json,
    published_at: article.published_at,
    thumbnail: article.thumbnail_media_id
      ? { media_id: article.thumbnail_media_id, crop: stored_crop(article) }
      : null,
    author_ids: article.articles_to_authors.map(({ author_id }) => author_id),
  };
}

/** The columns a draft sets. The other version columns are not edited and stay as stored. */
export function draft_columns({ title, content, published_at, thumbnail }: Draft) {
  const crop = thumbnail?.crop;
  return {
    title: title.trim(),
    content_json: content,
    published_at,
    thumbnail_media_id: thumbnail?.media_id ?? null,
    thumbnail_x: crop?.x ?? null,
    thumbnail_y: crop?.y ?? null,
    thumbnail_width: crop?.width ?? null,
    thumbnail_height: crop?.height ?? null,
  } satisfies Partial<VersionColumns>;
}
