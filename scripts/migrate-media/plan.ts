import { strip_html_to_text } from "../../lib/inline-html";
import { MEDIA_ID_PATTERN, MEDIA_ORIGIN_PATTERN, type Crop } from "../../lib/media-url";
import type { ArticleContentType } from "../../server/db/schema";

/** Why a media row is not migrated. */
export type DropReason = "replaced thumbnail" | "unused";

/**
 * Splits the prod media rows into the ones that get copied and the ones left
 * behind. A row is left behind when the thumbnail audit replaced it (its
 * picture is now a body image plus a crop), or when no live article uses it.
 * `used` is every media id a live article embeds or shows as its thumbnail.
 */
export function select_media<Row extends { id: string }>({
  rows,
  replaced_thumbnails,
  used,
}: {
  rows: Row[];
  replaced_thumbnails: Set<string>;
  used: Set<string>;
}) {
  const kept: Row[] = [];
  const dropped = new Map<string, DropReason>();
  for (const row of rows) {
    if (replaced_thumbnails.has(row.id)) dropped.set(row.id, "replaced thumbnail");
    else if (!used.has(row.id)) dropped.set(row.id, "unused");
    else kept.push(row);
  }
  return { kept, dropped };
}

/**
 * The migrated rows with no article link. They keep their old `created_at`, so
 * the first orphan sweep would delete them; there should be none.
 */
export function unlinked_media<Row extends { id: string }>(migrated: Row[], linked: Set<string>) {
  return migrated.filter((row) => !linked.has(row.id));
}

/**
 * The natural size (see GLOSSARY): EXIF orientations 5 to 8 are quarter turns,
 * which browsers and Cloudflare apply, so width and height swap.
 */
export function natural_size({
  width,
  height,
  orientation = 1,
}: {
  width: number;
  height: number;
  orientation?: number;
}) {
  return orientation >= 5 ? { width: height, height: width } : { width, height };
}

/** `react-image-crop` percent rectangle, clamped to the image. */
function clamp_crop([x, y, width, height]: number[]): Crop {
  const left = Math.max(0, x);
  const top = Math.max(0, y);
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    x: round(left),
    y: round(top),
    width: round(Math.min(100, x + width) - left),
    height: round(Math.min(100, y + height) - top),
  };
}

/**
 * An article's thumbnail in the new database. The audit's verdict applies only
 * to the file it looked at (`audited_id`): a thumbnail changed since then is
 * newer work and is kept.
 */
export function plan_thumbnail({
  thumbnail_media_id,
  crop,
  custom_file,
  audited_id,
  mapping,
  decision,
}: {
  thumbnail_media_id: string;
  crop: Crop | null;
  /** The old `uploaded_custom_thumbnail`: the file is already cropped. */
  custom_file: boolean;
  audited_id?: string;
  mapping?: { source_media_id: string; rect_pct: number[] };
  decision?: string;
}) {
  const stale = audited_id !== undefined && audited_id !== thumbnail_media_id;
  if (!stale && mapping) {
    return {
      kind: "mapped",
      thumbnail_media_id: mapping.source_media_id,
      crop: clamp_crop(mapping.rect_pct),
    };
  }
  const pre_cropped = custom_file || (!stale && decision === "keep");
  const kind = stale
    ? "changed since audit"
    : decision === "keep"
      ? "kept as is"
      : custom_file
        ? "other, custom file"
        : "other";
  return { kind, thumbnail_media_id, crop: pre_cropped ? null : crop };
}

/** Every media id anywhere in a stored link, whatever the rest of its path says. */
const REFERENCE = new RegExp(
  `${MEDIA_ORIGIN_PATTERN.replace("https://", "")}/(?:[^"'\\s\\\\]*?/)?(${MEDIA_ID_PATTERN})/`,
  "g",
);

/**
 * What articles that are not deleted reference, in content or as thumbnail, but
 * is not being migrated: each would be a broken image or link.
 */
export function missing_media(
  articles: {
    id: string;
    deleted_at: unknown;
    content: unknown;
    thumbnail_media_id: string | null;
  }[],
  migrated: Set<string>,
) {
  return articles
    .filter(({ deleted_at }) => deleted_at === null)
    .flatMap(({ id, content, thumbnail_media_id }) => {
      const referenced = new Set(
        [...JSON.stringify(content ?? null).matchAll(REFERENCE)].map((match) => match[1]),
      );
      if (thumbnail_media_id) referenced.add(thumbnail_media_id);
      return [...referenced]
        .filter((media_id) => !migrated.has(media_id))
        .map((media_id) => ({ article_id: id, media_id }));
    });
}

/**
 * Open revisions the lifecycle cannot work with. A person has to decide what
 * happens to each. The schema allows one open revision per article, and the old
 * site's unarchive deleted the article as soon as its revision was opened, so
 * publishing or discarding that revision has nothing to go back to.
 */
export function revision_problems(
  articles: { id: string; status: string; supersedes_id: string | null }[],
) {
  const status_of = new Map(articles.map(({ id, status }) => [id, status]));
  const open_by_source = new Map<string, string[]>();
  for (const { id, status, supersedes_id } of articles) {
    if (status !== "draft" || !supersedes_id) continue;
    open_by_source.set(supersedes_id, [...(open_by_source.get(supersedes_id) ?? []), id]);
  }
  return [...open_by_source].flatMap(([source, open]) => [
    ...(status_of.get(source) === "deleted"
      ? open.map((id) => `  ${id}: its source ${source} is deleted`)
      : []),
    ...(open.length > 1 ? [`  ${source}: more than one open revision (${open.join(", ")})`] : []),
  ]);
}

/**
 * The old site kept a title twice: in its column and as the H1 that starts the
 * content. The new one keeps only the column, as plain text. Null when the
 * title is blank or the content does not start with it, which a person has to look at.
 */
export function split_title({
  title,
  content,
}: {
  title: string;
  content: ArticleContentType | null;
}) {
  const [first, ...blocks] = content?.blocks ?? [];
  if (first?.type !== "header") return null;
  const { level, text = "" } = first.data as { level?: number; text?: string };
  const plain = strip_html_to_text(title);
  if (!plain || level !== 1 || strip_html_to_text(text) !== plain) return null;
  return { title: plain, content: { ...content, blocks } };
}

/** How `ALLOW_REMOTE_DB` names a database. */
export function database_name({
  user,
  host,
  database,
}: {
  user?: string;
  host: string;
  database?: string;
}) {
  return `${user}@${host}/${database}`;
}

/**
 * `build-db.ts` drops tables. A remote database must be named in full:
 * Supabase projects share pooler hosts.
 */
export function may_rebuild(
  target: Parameters<typeof database_name>[0],
  allowed: string | undefined,
) {
  return ["localhost", "127.0.0.1"].includes(target.host) || allowed === database_name(target);
}
