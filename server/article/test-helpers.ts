import type { create_articles } from "./articles";
import type { Draft } from "./draft";

/** What a new article holds before anything is typed. */
export const EMPTY_DRAFT: Draft = {
  title: "",
  content: null,
  published_at: null,
  thumbnail: null,
  author_ids: [],
};

/**
 * What the editor sends after an admin changed only `changes`: the draft as it
 * loaded, with those fields replaced.
 */
export async function edit(
  articles: ReturnType<typeof create_articles>,
  article_id: string,
  changes: Partial<Draft>,
) {
  return { article_id, draft: { ...(await articles.load({ article_id })), ...changes } };
}
