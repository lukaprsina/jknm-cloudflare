import { linked_media_id, MEDIA_ORIGIN_PATTERN } from "../../lib/media-url";
import type { ArticleContentType } from "../db/schema";

const MEDIA_URL = new RegExp(`${MEDIA_ORIGIN_PATTERN}/[^"'\\s\\\\<>)]+`, "g");

/**
 * The `media` ids an article keeps in use: every media URL anywhere in its
 * content (each names its row), and its thumbnail. Searches the serialized
 * content instead of reading its blocks: a file missed because its block is
 * malformed or of an unknown type would be deleted by the orphan sweep.
 */
export function media_ids_used(
  content: ArticleContentType | null | undefined,
  thumbnail_media_id: string | null,
) {
  const urls = JSON.stringify(content ?? null).match(MEDIA_URL) ?? [];
  const ids = new Set(urls.map(linked_media_id).filter((id) => id !== null));
  if (thumbnail_media_id) ids.add(thumbnail_media_id);
  return ids;
}
