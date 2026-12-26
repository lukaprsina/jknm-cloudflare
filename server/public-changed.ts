/**
 * Called after a mutation commits, if it changed what the public site shows.
 * Production expires the public cache (and, later, queues the search build).
 */
export type PublicChanged = () => void | Promise<void>;

/**
 * A `PublicChanged` that never throws. The change has already committed, so a
 * failing cache or search adapter must not make the caller lose the result;
 * the failure is logged instead.
 */
export function resilient(public_changed: PublicChanged): PublicChanged {
  return async () => {
    try {
      await public_changed();
    } catch (error) {
      console.error("public_changed failed", error);
    }
  };
}
