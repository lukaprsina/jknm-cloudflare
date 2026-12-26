import { cache } from "react";
import { db } from "../db";
import { cached_public } from "../public-cache";
import { create_published, type FeedCursor } from "./create-published";

const published = create_published({ db });

class NotFoundSignal extends Error {}

/**
 * A cached lookup by slug or legacy id. `not_found` throws inside the
 * cached function so it is never stored: a crawler hitting junk slugs must not
 * grow the data cache. Everything else (found, redirect) is bounded by the real
 * slugs. Dates are ISO strings, so the cache's JSON round-trip loses nothing.
 * Deduplicated per request: `generateMetadata` and the page body both ask. Callers pass a
 * canonical argument (a validated number, a slug), so equal lookups share an entry.
 */
function cached_lookup<Arg extends string | number, Result extends { outcome: string }>(
  key: string,
  lookup: (arg: Arg) => Promise<Result>,
) {
  const cached = cached_public(key, async (arg: Arg) => {
    const result = await lookup(arg);
    if (result.outcome === "not_found") throw new NotFoundSignal();
    return result;
  });
  return cache(async (arg: Arg): Promise<Result | { outcome: "not_found" }> => {
    try {
      return await cached(arg);
    } catch (error) {
      if (error instanceof NotFoundSignal) return { outcome: "not_found" };
      throw error;
    }
  });
}

const by_slug = cached_lookup("published-by-slug", (slug: string) => published.by_slug(slug));
const by_content_page = cached_lookup("published-content-page", (slug: string) =>
  published.by_content_page(slug),
);

const by_legacy_id = cached_lookup("published-by-legacy-id", (id: number) =>
  published.by_legacy_id(id),
);

/** One featured card, then rows that stay full at 2 and 3 columns. */
export const FIRST_PAGE_SIZE = 13;
export const NEXT_PAGE_SIZE = 12;

/**
 * Only the first page is cached: it is what `/` renders. A later page is keyed
 * by a client-supplied cursor, so caching it would let visitors grow the cache.
 */
const first_page = cached_public("published-feed-first-page", () =>
  published.feed({ limit: FIRST_PAGE_SIZE }),
);

const next_page = (after: FeedCursor) => published.feed({ limit: NEXT_PAGE_SIZE, after });

const sitemap_entries = cached_public("published-sitemap-entries", () =>
  published.sitemap_entries(),
);

/** The public-read module with the framework cache around it. */
export const get_published = () => ({
  by_slug,
  by_content_page,
  by_legacy_id,
  first_page,
  next_page,
  sitemap_entries,
});
