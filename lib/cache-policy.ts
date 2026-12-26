/**
 * The single source of truth for what a mutation invalidates.
 *
 * Deciding *what* to invalidate is a pure function returning a value; actually
 * invalidating is a thin adapter (`server/cache-invalidation.ts`) that holds no
 * rules. Mutations emit a `DomainEvent`; they never name tags or paths.
 */

/**
 * Every cache tag declared at a cache site. Declare a tag at a site as
 * `satisfies CacheTag[]`: an unlisted tag fails typecheck, and a listed tag no
 * event reaches fails the reachability test.
 */
export const CACHE_TAGS = [
  "drafts",
  "archive",
  "authors",
  "homepage-feed",
  "all-published",
  "article",
] as const;

export type CacheTag = (typeof CACHE_TAGS)[number];

/**
 * What happened, in the vocabulary of `GLOSSARY.md`.
 */
export const DOMAIN_EVENTS = [
  "article.created",
  "article.saved",
  "article.published",
  "article.archived",
  "article.deleted",
  "article.draft_discarded",
  "article.superseding_draft_created",
  "author.inserted",
  "author.renamed",
  "author.deleted",
  "author.synced",
] as const;

export type DomainEvent = (typeof DOMAIN_EVENTS)[number];

export interface Invalidations {
  readonly tags: readonly CacheTag[];
  readonly paths: readonly string[];
}

/** Every article view is reachable from `/`, and published-set changes change the sitemap. */
const PATHS = ["/", "/sitemap.xml"] as const;

const PUBLISHED_SET_CHANGED: Invalidations = {
  tags: ["drafts", "archive", "homepage-feed", "all-published", "article"],
  paths: PATHS,
};

const DRAFTS_ONLY: Invalidations = { tags: ["drafts"], paths: PATHS };

/** The archive leaves out an article while it has an open revision; nothing public changes. */
const REVISIONS_CHANGED: Invalidations = { tags: ["drafts", "archive"], paths: PATHS };

// `article` is included because an article page embeds its authors' names for
// the byline; renaming or deleting an author would otherwise leave stale bylines.
const AUTHORS_CHANGED: Invalidations = { tags: ["authors", "article"], paths: PATHS };

const INVALIDATIONS: Record<DomainEvent, Invalidations> = {
  "article.created": DRAFTS_ONLY,
  "article.saved": DRAFTS_ONLY,
  "article.draft_discarded": REVISIONS_CHANGED,
  "article.superseding_draft_created": REVISIONS_CHANGED,
  "article.published": PUBLISHED_SET_CHANGED,
  "article.archived": PUBLISHED_SET_CHANGED,
  "article.deleted": PUBLISHED_SET_CHANGED,
  "author.inserted": AUTHORS_CHANGED,
  "author.renamed": AUTHORS_CHANGED,
  "author.deleted": AUTHORS_CHANGED,
  "author.synced": AUTHORS_CHANGED,
};

export function invalidations_for(event: DomainEvent): Invalidations {
  return INVALIDATIONS[event];
}
