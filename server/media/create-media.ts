import { Result } from "better-result";
import { and, eq, inArray, lt, notExists, sql } from "drizzle-orm";
import { object_key } from "../../lib/media-url";
import type { Db } from "../db";
import { Media, MediaToArticles } from "../db/schema";
import { ChecksumMismatch, NotAnImage, type ImageInspector, type MediaBucket } from "./ports";
import { is_image, signature_of, type Upload, UploadRejected } from "./upload-request";

export type MediaRow = typeof Media.$inferSelect;

export interface Ingested {
  media: MediaRow;
  /** False when these bytes were already stored. */
  created: boolean;
}

/** How long an unlinked upload may wait for its article to be saved. */
export const ORPHAN_GRACE_MS = 48 * 60 * 60 * 1000;

const rejected = (message: string) => Result.err(new UploadRejected({ status: 400, message }));

/** The first `length` bytes of a stream, or all of a shorter one; the rest is not read. */
async function head_of(stream: ReadableStream<Uint8Array>, length: number) {
  const head = new Uint8Array(length);
  let filled = 0;
  const reader = stream.getReader();
  while (filled < length) {
    const { done, value } = await reader.read();
    if (done) break;
    const part = value.subarray(0, length - filled);
    head.set(part, filled);
    filled += part.length;
  }
  await reader.cancel();
  return head.subarray(0, filled);
}

/**
 * Media storage: files go to the bucket, one row each. `ingest`
 * stores an upload (once per distinct content); `sweep_orphans` removes
 * uploads no article ended up using.
 */
export function create_media({
  db,
  bucket,
  images,
}: {
  db: Db;
  bucket: MediaBucket;
  images: ImageInspector;
}) {
  /**
   * The row already holding these bytes, on a fresh grace period: whoever uploads
   * them again has not saved their article yet. The one write a row ever gets.
   */
  const claim = async (sha256: string) =>
    (
      await db
        .update(Media)
        .set({ created_at: sql`CURRENT_TIMESTAMP` })
        .where(eq(Media.sha256, sha256))
        .returning()
    )[0];

  async function read_back(key: string) {
    const stored = await bucket.get(key);
    if (!stored) throw new Error(`${key} vanished after upload`);
    return stored;
  }

  /** A file that is not an image must still look like its type: dedupe would keep a wrong one. */
  async function is_its_type(key: string, content_type: string) {
    const signature = signature_of(content_type);
    return signature.matches(await head_of(await read_back(key), signature.read));
  }

  /** An image must be the format it claims; its size comes from Cloudflare, not the client. */
  async function inspect_image(key: string, upload: Upload) {
    const stored = await read_back(key);
    try {
      const info = await images.info(stored);
      return info.content_type === upload.content_type ? info : null;
    } catch (error) {
      if (error instanceof NotAnImage) return null;
      throw error;
    }
  }

  async function ingest(
    body: ReadableStream,
    upload: Upload,
  ): Promise<Result<Ingested, UploadRejected>> {
    const existing = await claim(upload.sha256);
    if (existing) return Result.ok({ media: existing, created: false });

    const id = crypto.randomUUID();
    const key = object_key({ id, ext: upload.ext });
    let stored: { size: number };
    try {
      stored = await bucket.put(key, body, upload);
    } catch (error) {
      if (error instanceof ChecksumMismatch) {
        return rejected("Prenos je bil poškodovan, poskusite znova.");
      }
      throw error;
    }

    const image = is_image(upload.content_type);
    let size: Awaited<ReturnType<typeof inspect_image>> = null;
    let valid: boolean;
    try {
      if (image) size = await inspect_image(key, upload);
      valid = image ? size !== null : await is_its_type(key, upload.content_type);
    } catch (error) {
      // No row yet, so the sweep would never find this object.
      await bucket.delete(key);
      throw error;
    }
    if (!valid) {
      await bucket.delete(key);
      return rejected(image ? "Datoteka ni veljavna slika." : "Datoteka ne ustreza izbrani vrsti.");
    }

    // A failed insert keeps the object: it may have committed, and a stray object
    // is the lesser harm next to a row without one.
    const [inserted] = await db
      .insert(Media)
      .values({
        id,
        ext: upload.ext,
        filename: upload.filename,
        content_type: upload.content_type,
        size_bytes: stored.size,
        sha256: upload.sha256,
        width: size?.width ?? null,
        height: size?.height ?? null,
        thumbhash: image ? upload.thumbhash : null,
      })
      .onConflictDoNothing({ target: Media.sha256 })
      .returning();
    if (inserted) return Result.ok({ media: inserted, created: true });

    // The same bytes were committed by a concurrent upload; ours is the duplicate.
    await bucket.delete(key);
    return Result.ok({ media: (await claim(upload.sha256))!, created: false });
  }

  /**
   * Deletes media no article links (a thumbnail counts as a link), older than
   * the grace period. The rows go first, in one transaction, so a failure leaves
   * a stray object but never a row pointing at nothing.
   */
  async function sweep_orphans({ now }: { now: Date }) {
    const cutoff = new Date(now.getTime() - ORPHAN_GRACE_MS);
    const orphaned = and(
      lt(Media.created_at, cutoff),
      notExists(db.select().from(MediaToArticles).where(eq(MediaToArticles.media_id, Media.id))),
    );
    const swept = await db.transaction(async (tx) => {
      // Waits out any save that is linking one of these (its foreign key check locks the row).
      const locked = await tx.select({ id: Media.id }).from(Media).where(orphaned).for("update");
      if (locked.length === 0) return [];
      // A second statement, so it sees the links those saves committed. One DELETE would
      // not: it keeps its snapshot and cascades the new link away.
      return tx
        .delete(Media)
        .where(
          and(
            inArray(
              Media.id,
              locked.map((row) => row.id),
            ),
            orphaned,
          ),
        )
        .returning({ id: Media.id, ext: Media.ext });
    });
    for (const row of swept) await bucket.delete(object_key(row));
    return swept.length;
  }

  return { ingest, sweep_orphans };
}
