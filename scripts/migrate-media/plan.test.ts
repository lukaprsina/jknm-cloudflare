import { describe, expect, it } from "vite-plus/test";
import {
  may_rebuild,
  missing_media,
  natural_size,
  plan_thumbnail,
  revision_problems,
  select_media,
  split_title,
  unlinked_media,
} from "./plan";

const row = (id: string) => ({ id });

describe("select_media", () => {
  it("keeps what live articles use, and says why each other row is left behind", () => {
    const { kept, dropped } = select_media({
      rows: [row("used"), row("replaced"), row("orphan")],
      replaced_thumbnails: new Set(["replaced"]),
      used: new Set(["used"]),
    });
    expect(kept.map((r) => r.id)).toEqual(["used"]);
    expect(dropped).toEqual(
      new Map([
        ["replaced", "replaced thumbnail"],
        ["orphan", "unused"],
      ]),
    );
  });
});

describe("unlinked_media", () => {
  it("lists the migrated files no article links, which the first orphan sweep would delete", () => {
    const migrated = [row("in-content"), row("forgotten"), row("thumbnail")];
    expect(unlinked_media(migrated, new Set(["in-content", "thumbnail", "not-migrated"]))).toEqual([
      row("forgotten"),
    ]);
  });
});

describe("natural_size", () => {
  it("is the stored size for upright images", () => {
    for (const orientation of [undefined, 1, 2, 3, 4]) {
      expect(natural_size({ width: 480, height: 270, orientation })).toEqual({
        width: 480,
        height: 270,
      });
    }
  });

  it("swaps width and height for the quarter-turn orientations", () => {
    for (const orientation of [5, 6, 7, 8]) {
      expect(natural_size({ width: 480, height: 270, orientation })).toEqual({
        width: 270,
        height: 480,
      });
    }
  });
});

describe("missing_media", () => {
  const id = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;
  const url = (n: number) => `https://gradivo.jknm.org/${id(n)}/original.jpg`;

  it("lists what live articles embed, link or show as thumbnail but the manifest lacks", () => {
    const content = {
      blocks: [
        { type: "image", data: { file: { url: url(1) } } },
        { type: "image", data: { file: { url: url(2) } } },
        { type: "paragraph", data: { text: `<a href="${url(3)}">pdf</a>` } },
        {
          type: "paragraph",
          data: {
            text: `https://gradivo.jknm.org/cdn-cgi/image/width=9/${id(4)}/original.jpg`,
          },
        },
      ],
    };
    const articles = [
      { id: "live", deleted_at: null, content, thumbnail_media_id: id(5) },
      { id: "gone", deleted_at: new Date(), content, thumbnail_media_id: id(6) },
    ];
    expect(missing_media(articles, new Set([id(1)]))).toEqual(
      [2, 3, 4, 5].map((n) => ({ article_id: "live", media_id: id(n) })),
    );
  });
});

describe("plan_thumbnail", () => {
  const stored = { x: 1, y: 2, width: 30, height: 40 };
  const row = { thumbnail_media_id: "old", crop: stored, custom_file: false };
  const mapping = { source_media_id: "source", rect_pct: [-1, 10.004, 50, 95] };

  it("turns a mapped thumbnail into its source image plus the clamped crop", () => {
    expect(plan_thumbnail({ ...row, audited_id: "old", mapping })).toEqual({
      kind: "mapped",
      thumbnail_media_id: "source",
      crop: { x: 0, y: 10, width: 49, height: 90 },
    });
  });

  it("does not crop a pre-cropped file twice", () => {
    expect(plan_thumbnail({ ...row, audited_id: "old", decision: "keep" })).toEqual({
      kind: "kept as is",
      thumbnail_media_id: "old",
      crop: null,
    });
    expect(plan_thumbnail({ ...row, custom_file: true })).toEqual({
      kind: "other, custom file",
      thumbnail_media_id: "old",
      crop: null,
    });
  });

  it("keeps the stored crop of a thumbnail the audit never saw", () => {
    expect(plan_thumbnail(row)).toEqual({
      kind: "other",
      thumbnail_media_id: "old",
      crop: stored,
    });
  });

  it("keeps a thumbnail changed since the audit, and says so", () => {
    for (const audit of [{ mapping }, { decision: "keep" }]) {
      expect(
        plan_thumbnail({ ...row, custom_file: true, audited_id: "earlier", ...audit }),
      ).toEqual({
        kind: "changed since audit",
        thumbnail_media_id: "old",
        crop: null,
      });
    }
  });
});

describe("may_rebuild", () => {
  const remote = { user: "postgres.abc", host: "pooler.example.com", database: "postgres" };

  it("allows a local database", () => {
    for (const host of ["localhost", "127.0.0.1"]) {
      expect(may_rebuild({ ...remote, host }, undefined)).toBe(true);
    }
  });

  it("allows a remote one only when user, host and database are all named", () => {
    expect(may_rebuild(remote, "postgres.abc@pooler.example.com/postgres")).toBe(true);
    for (const allowed of [
      undefined,
      "pooler.example.com",
      "postgres.other@pooler.example.com/postgres",
      "postgres.abc@pooler.example.com/copy",
    ]) {
      expect(may_rebuild(remote, allowed)).toBe(false);
    }
  });
});

describe("revision_problems", () => {
  const row = (id: string, status: string, supersedes_id: string | null = null) => ({
    id,
    status,
    supersedes_id,
  });

  it("accepts standalone drafts, one open revision per article, and closed ones", () => {
    const articles = [
      row("draft", "draft"),
      row("live", "published"),
      row("live-open", "draft", "live"),
      row("live-closed", "deleted", "live"),
      row("hidden", "archived"),
      row("hidden-open", "draft", "hidden"),
      // The old publish made the revision the live row and deleted its source.
      row("old", "deleted"),
      row("old-published", "published", "old"),
    ];

    expect(revision_problems(articles)).toEqual([]);
  });

  it("names an open revision of a deleted article, and a second open one", () => {
    const articles = [
      row("gone", "deleted"),
      row("orphan", "draft", "gone"),
      row("live", "published"),
      row("one", "draft", "live"),
      row("two", "draft", "live"),
    ];

    expect(revision_problems(articles)).toEqual([
      "  orphan: its source gone is deleted",
      "  live: more than one open revision (one, two)",
    ]);
  });
});

describe("split_title", () => {
  const header = (text: string, level = 1) => ({ type: "header", data: { text, level } });
  const body = { type: "paragraph", data: { text: "telo" } };

  it("takes the title out of the content and makes it plain text", () => {
    expect(
      split_title({
        title: "Jama <i>pri</i> mostu",
        content: { time: 1, blocks: [header("Jama pri&nbsp;<b>mostu</b>"), body] },
      }),
    ).toEqual({ title: "Jama pri mostu", content: { time: 1, blocks: [body] } });
  });

  it("refuses content that does not start with its title, which a person must look at", () => {
    for (const content of [
      null,
      { blocks: [] },
      { blocks: [body, header("Jama")] },
      { blocks: [header("Jama", 2)] },
      { blocks: [header("Druga jama")] },
    ]) {
      expect(split_title({ title: "Jama", content })).toBeNull();
    }
    expect(split_title({ title: " ", content: { blocks: [header("&nbsp;"), body] } })).toBeNull();
  });
});
