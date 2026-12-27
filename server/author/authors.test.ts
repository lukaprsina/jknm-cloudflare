import { eq } from "drizzle-orm";
import { describe, expect, test, vi } from "vite-plus/test";
import { create_articles } from "../article/articles";
import { edit } from "../article/test-helpers";
import type { Db } from "../db";
import { Author, users } from "../db/schema";
import { create_test_db } from "../db/test-helpers";
import { create_authors } from "./authors";

async function setup() {
  const db = await create_test_db();
  const public_changed = vi.fn();
  return { db, public_changed, authors: create_authors({ db, public_changed }) };
}

const author_of = (db: Db, id: number) => db.query.Author.findFirst({ where: eq(Author.id, id) });

describe("guest authors", () => {
  test("a guest can be added and renamed", async () => {
    const { db, authors } = await setup();

    const { id } = await authors.add_guest({ first_name: "Ana", last_name: "Novak" });
    expect(await author_of(db, id)).toMatchObject({
      author_type: "guest",
      first_name: "Ana",
      last_name: "Novak",
    });

    await authors.rename_guest({ id, first_name: "Anja", last_name: "Novak" });
    expect(await author_of(db, id)).toMatchObject({ first_name: "Anja", last_name: "Novak" });
  });

  test("members are managed by the directory sync, not renamed or deleted here", async () => {
    const { db, authors } = await setup();
    const [member] = await db
      .insert(Author)
      .values({ author_type: "member", first_name: "Miha", last_name: "Kos" })
      .returning();

    await expect(
      authors.rename_guest({ id: member!.id, first_name: "X", last_name: "Y" }),
    ).rejects.toThrow(/guest/i);
    await authors.delete_guests({ ids: [member!.id] });

    expect(await author_of(db, member!.id)).toMatchObject({ first_name: "Miha" });
  });

  test("deleting guests removes their bylines from articles", async () => {
    const { db, authors } = await setup();
    await db.insert(users).values({ id: "admin", name: "Admin", email: "admin@jknm.si" });
    const articles = create_articles({ db, public_changed: () => {} });
    const guest = await authors.add_guest({ first_name: "Ana", last_name: "Novak" });
    const draft = await articles.create({ title: "Jama" }, "admin");
    await articles.save(await edit(articles, draft.article_id, { author_ids: [guest.id] }));

    await authors.delete_guests({ ids: [guest.id] });

    expect(await author_of(db, guest.id)).toBeUndefined();
    expect((await articles.load(draft)).author_ids).toEqual([]);
  });
});

describe("telling the public cache", () => {
  test("renaming or deleting a guest does, adding one or deleting nobody does not", async () => {
    const { authors, public_changed } = await setup();

    const guest = await authors.add_guest({ first_name: "Ana", last_name: "Novak" });
    await authors.delete_guests({ ids: [999] });
    expect(public_changed).not.toHaveBeenCalled();

    await authors.rename_guest({ id: guest.id, first_name: "Anja", last_name: "Novak" });
    expect(public_changed).toHaveBeenCalledTimes(1);

    await authors.delete_guests({ ids: [guest.id] });
    expect(public_changed).toHaveBeenCalledTimes(2);
  });

  test("a failure there does not lose the rename", async () => {
    const { db, authors, public_changed } = await setup();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    public_changed.mockRejectedValue(new Error("cache is down"));
    const { id } = await authors.add_guest({ first_name: "Ana", last_name: "Novak" });

    await authors.rename_guest({ id, first_name: "Anja", last_name: "Novak" });

    expect(await author_of(db, id)).toMatchObject({ first_name: "Anja" });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});
