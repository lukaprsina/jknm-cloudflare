import { unstable_cache, updateTag } from "next/cache";
import type { PublicChanged } from "./public-changed";

/**
 * The cache around everything the public site reads from the database. It has
 * one tag, private to this module, so a page cannot depend on a tag that
 * nothing expires. One is enough: public pages depend on the database alone
 * (ADR-0001), and almost every change shows on several of them.
 */
const TAG = "public";

/**
 * Caches a public read. `key` must differ per read, or their entries would
 * collide; the result goes through JSON, so it must be plain data.
 *
 * Load-bearing even though the response store also holds the rendered page:
 * vinext copies the tags of every `unstable_cache` call onto the page's (or
 * `/sitemap.xml`'s) stored response, and that is how `expire_public` reaches
 * it. A page that reads the database without this lags up to its own `revalidate`.
 */
export function cached_public<Args extends (string | number)[], Result>(
  key: string,
  read: (...args: Args) => Promise<Result>,
) {
  // The hour is a safety net; `expire_public` is the refresh mechanism.
  return unstable_cache(read, [key], { tags: [TAG], revalidate: 3600 });
}

/**
 * Expires every public page. For Server Actions only: elsewhere `updateTag`
 * throws, which `resilient` reduces to a log line while the pages stay stale.
 *
 * `updateTag`, never `revalidateTag(tag, "max")`: "max" is
 * stale-while-revalidate, so the request right after a mutation could still
 * show the old page.
 */
export const expire_public: PublicChanged = () => updateTag(TAG);
