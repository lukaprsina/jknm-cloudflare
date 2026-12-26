import { and, asc, eq } from "drizzle-orm";
import type { Db, DbTransaction } from "../db";
import { Article, ArticlesToAuthors, type ArticleContentType } from "../db/schema";
import { resilient, type Emit } from "../events";
import {
  find_article_with_relations,
  found,
  one,
  resolve_thumbnail,
  version_columns,
  type ArticleRow,
  type ThumbnailCrop,
  type VersionColumns,
} from "./article-rows";
import { reconcile_media_to_articles } from "./reconcile-media";
import { resolve_publish_slug } from "./slug";

export interface ArticleInput {
  title: string;
  content?: ArticleContentType | null;
  thumbnail_crop?: ThumbnailCrop;
  published_at?: Date;
}

interface EditInput {
  article_id: string;
  article: ArticleInput;
  author_ids: number[];
}

/** The statuses each command accepts. A published article changes only through a revision. */
const ALLOWED_STATUSES = {
  save: ["draft"],
  publish: ["draft"],
  discard: ["draft"],
  archive: ["draft", "published"],
  delete: ["draft", "published", "archived"],
  revise: ["published", "archived"],
} as const satisfies Record<string, readonly ArticleRow["status"][]>;

function assert_can(command: keyof typeof ALLOWED_STATUSES, { status }: ArticleRow) {
  const allowed: readonly ArticleRow["status"][] = ALLOWED_STATUSES[command];
  if (!allowed.includes(status)) {
    throw new Error(`Cannot ${command} an article with status "${status}"`);
  }
}

/** The nav always links to the club pages, so they cannot be taken down. */
function assert_not_club_page({ article_kind }: ArticleRow) {
  if (article_kind === "content") throw new Error("A club page cannot be archived or deleted");
}

async function lock(tx: DbTransaction, article_id: string) {
  const [row] = await tx.select().from(Article).where(eq(Article.id, article_id)).for("update");
  return found(row);
}

/**
 * Locks an article for the rest of the transaction, together with its source if
 * it is a revision. The source goes first in every command, so commands on one
 * article take turns instead of deadlocking.
 */
async function lock_with_source(tx: DbTransaction, article_id: string) {
  const { supersedes_id } = found(
    await tx.query.Article.findFirst({
      where: eq(Article.id, article_id),
      columns: { supersedes_id: true },
    }),
  );
  const source = supersedes_id ? await lock(tx, supersedes_id) : null;
  return { article: await lock(tx, article_id), source };
}

/**
 * The article an archive or delete acts on: an open revision stands for its
 * source, everything else for itself.
 */
async function lock_target(tx: DbTransaction, article_id: string) {
  const { article, source } = await lock_with_source(tx, article_id);
  return article.status === "draft" && source ? source : article;
}

const open_revision_of = (source_id: string) =>
  and(eq(Article.supersedes_id, source_id), eq(Article.status, "draft"));

const deleted_now = () => ({ status: "deleted", deleted_at: new Date() }) as const;

/** What a revision and its source trade places on: the copied columns and the byline. */
interface Version {
  columns: VersionColumns;
  author_ids: number[];
}

async function stored_version(tx: DbTransaction, article: ArticleRow): Promise<Version> {
  const authors = await tx
    .select({ author_id: ArticlesToAuthors.author_id })
    .from(ArticlesToAuthors)
    .where(eq(ArticlesToAuthors.article_id, article.id))
    .orderBy(asc(ArticlesToAuthors.order));
  return {
    columns: version_columns(article),
    author_ids: authors.map(({ author_id }) => author_id),
  };
}

/** A draft with an edit applied. Omitted content and an omitted date keep the stored ones. */
async function edited_version(
  tx: DbTransaction,
  draft: ArticleRow,
  { article, author_ids }: EditInput,
): Promise<Version> {
  return {
    columns: {
      ...version_columns(draft),
      title: article.title,
      content_json: article.content ?? draft.content_json,
      published_at: article.published_at ?? draft.published_at,
      ...(await resolve_thumbnail(tx, article.thumbnail_crop)),
    },
    author_ids,
  };
}

/** Makes a row hold a version: its columns, authors and media links. */
async function write_version(
  tx: DbTransaction,
  article_id: string,
  { columns, author_ids }: Version,
  lifecycle: Partial<Pick<ArticleRow, "status" | "archived_at" | "deleted_at">> = {},
) {
  await tx
    .update(Article)
    .set({ ...columns, ...lifecycle })
    .where(eq(Article.id, article_id));

  await tx.delete(ArticlesToAuthors).where(eq(ArticlesToAuthors.article_id, article_id));
  if (author_ids.length > 0) {
    await tx
      .insert(ArticlesToAuthors)
      .values(author_ids.map((author_id, index) => ({ article_id, author_id, order: index })));
  }
  await reconcile_media_to_articles(
    tx,
    article_id,
    columns.content_json,
    columns.thumbnail_media_id,
  );
}

/**
 * The article lifecycle. An article is one row for its whole life: its id,
 * slugs and `legacy_id` never move. A revision is a draft beside it, and
 * publishing the revision writes its version into the article's row.
 */
export function create_articles({ db, emit }: { db: Db; emit: Emit }) {
  const announce = resilient(emit);
  return {
    async create(input: { title: string }, actor_id: string) {
      const created = one(
        await db
          .insert(Article)
          .values({
            title: input.title,
            status: "draft",
            content_json: {
              blocks: [{ type: "header", data: { text: input.title, level: 1 } }],
            },
            created_by: actor_id,
          })
          .returning(),
      );
      await announce("article.created");
      return created;
    },

    /**
     * Saves a draft. `published_at` doubles as "the date this piece will be
     * published under", so a picked date survives closing the editor; until one
     * is picked the draft has none.
     */
    async save(input: EditInput) {
      const saved = await db.transaction(async (tx) => {
        const { article: draft } = await lock_with_source(tx, input.article_id);
        assert_can("save", draft);
        await write_version(tx, draft.id, await edited_version(tx, draft, input));
        return find_article_with_relations(tx, eq(Article.id, draft.id));
      });
      await announce("article.saved");
      return saved;
    },

    /**
     * Publishes a draft and returns the article that is now public. For a
     * revision that is its source, whatever its status was, and not the draft:
     * the two trade versions, so the retired draft keeps what was replaced.
     */
    async publish(input: EditInput) {
      const result = await db.transaction(async (tx) => {
        const { article: draft, source } = await lock_with_source(tx, input.article_id);
        assert_can("publish", draft);
        if (source) assert_can("revise", source);

        const next = await edited_version(tx, draft, input);
        next.columns.published_at ??= new Date();

        const target = source ?? draft;
        const slug = await resolve_publish_slug(tx, target, next.columns.title);
        if (source) {
          await write_version(tx, draft.id, await stored_version(tx, source), deleted_now());
        }
        await write_version(tx, target.id, next, { status: "published", archived_at: null });

        const article = found(
          await find_article_with_relations(tx, eq(Article.id, target.id)),
          "Published article",
        );
        return { article, slug };
      });
      await announce("article.published");
      return result;
    },

    /** Hides an article, closing its open revision. On a revision, archives its source. */
    async archive(input: { article_id: string }) {
      const archived = await db.transaction(async (tx) => {
        const target = await lock_target(tx, input.article_id);
        assert_not_club_page(target);
        assert_can("archive", target);

        await tx.update(Article).set(deleted_now()).where(open_revision_of(target.id));
        await tx
          .update(Article)
          .set({ status: "archived", archived_at: new Date() })
          .where(eq(Article.id, target.id));
        return find_article_with_relations(tx, eq(Article.id, target.id));
      });
      await announce("article.archived");
      return archived;
    },

    /**
     * Deletes an article for good, with its open revision. On a revision this
     * deletes the source too ("take the article down"); to cancel just the
     * revision, use `discard_draft`.
     */
    async delete(input: { article_id: string }) {
      const deleted = await db.transaction(async (tx) => {
        const target = await lock_target(tx, input.article_id);
        assert_not_club_page(target);
        assert_can("delete", target);

        await tx.update(Article).set(deleted_now()).where(open_revision_of(target.id));
        return one(
          await tx.update(Article).set(deleted_now()).where(eq(Article.id, target.id)).returning(),
        );
      });
      await announce("article.deleted");
      return deleted;
    },

    /** Cancels a revision. Its source was never touched, so there is nothing to restore. */
    async discard_draft(input: { article_id: string }) {
      const discarded = await db.transaction(async (tx) => {
        const { article: draft, source } = await lock_with_source(tx, input.article_id);
        assert_can("discard", draft);
        if (!source) {
          throw new Error("Only a superseding draft can be discarded; delete a standalone draft");
        }
        return one(
          await tx.update(Article).set(deleted_now()).where(eq(Article.id, draft.id)).returning(),
        );
      });
      await announce("article.draft_discarded");
      return discarded;
    },

    /**
     * Starts a revision of a `published` or `archived` article. The source stays
     * as it is, live or hidden, until the draft is published. Asking again while
     * a draft is open returns that draft.
     */
    async create_superseding_draft(input: { article_id: string }, actor_id: string) {
      const { draft_id, is_new } = await db.transaction(async (tx) => {
        const source = await lock(tx, input.article_id);
        assert_can("revise", source);

        const open_draft = await tx.query.Article.findFirst({
          where: open_revision_of(source.id),
          columns: { id: true },
        });
        if (open_draft) return { draft_id: open_draft.id, is_new: false };

        const version = await stored_version(tx, source);
        const draft = one(
          await tx
            .insert(Article)
            .values({
              ...version.columns,
              status: "draft",
              supersedes_id: source.id,
              created_by: actor_id,
            })
            .returning({ id: Article.id }),
        );
        await write_version(tx, draft.id, version);
        return { draft_id: draft.id, is_new: true };
      });

      if (is_new) await announce("article.superseding_draft_created");
      return found(await find_article_with_relations(db, eq(Article.id, draft_id)), "Draft");
    },
  };
}
