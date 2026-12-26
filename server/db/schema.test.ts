import { describe, expect, test } from "vite-plus/test";
import { Article } from "./schema";
import { create_test_db } from "./test-helpers";

describe("Article", () => {
  test("a published row must have a published_at", async () => {
    const db = await create_test_db();
    await expect(db.insert(Article).values({ title: "A", status: "published" })).rejects.toThrow();
    await db.insert(Article).values({ title: "B", status: "draft" });
    await db.insert(Article).values({ title: "C", status: "published", published_at: new Date() });
  });

  test("an article has at most one open revision, and any number of closed ones", async () => {
    const db = await create_test_db();
    const [source] = await db
      .insert(Article)
      .values({ title: "A", status: "archived" })
      .returning();
    const revision = (status: "draft" | "deleted") =>
      db.insert(Article).values({ title: "A", status, supersedes_id: source!.id });

    await revision("deleted");
    await revision("deleted");
    await revision("draft");
    await expect(revision("draft")).rejects.toThrow();
    // Standalone drafts supersede nothing and do not count.
    await db.insert(Article).values([
      { title: "B", status: "draft" },
      { title: "C", status: "draft" },
    ]);
  });
});
