import { and, eq, inArray } from "drizzle-orm";
import { found, one } from "../article/article-rows";
import type { Db } from "../db";
import { Author } from "../db/schema";
import { resilient, type PublicChanged } from "../public-changed";

/**
 * Guest authors. Members are mirrored from the club's Google directory by a
 * separate sync and are never edited here, so every mutation is scoped to
 * `author_type = 'guest'`.
 */
export function create_authors({ db, public_changed }: { db: Db; public_changed: PublicChanged }) {
  const announce = resilient(public_changed);
  return {
    /** Changes nothing public: a new guest has no bylines yet. */
    async add_guest(input: { first_name: string; last_name: string }) {
      return one(
        await db
          .insert(Author)
          .values({
            author_type: "guest",
            first_name: input.first_name,
            last_name: input.last_name,
          })
          .returning({ id: Author.id }),
      );
    },

    /** Reports a public change without checking for public bylines: renames are rare, a purge is cheap. */
    async rename_guest(input: { id: number; first_name: string; last_name: string }) {
      const [guest] = await db
        .update(Author)
        .set({ first_name: input.first_name, last_name: input.last_name })
        .where(and(eq(Author.id, input.id), eq(Author.author_type, "guest")))
        .returning({ id: Author.id });
      found(guest, "Guest author");
      await announce();
    },

    /** Removes the guests from every article they are credited on. */
    async delete_guests(input: { ids: number[] }) {
      const deleted = await db
        .delete(Author)
        .where(and(eq(Author.author_type, "guest"), inArray(Author.id, input.ids)))
        .returning({ id: Author.id });
      if (deleted.length > 0) await announce();
    },
  };
}
