import { Result, TaggedError } from "better-result";

/** What may be uploaded, by type; the stored extension follows the type, never the filename. */
const ALLOWED_TYPES = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
} as const;

type AllowedType = keyof typeof ALLOWED_TYPES;

/** Old Office files are OLE containers, new ones are zips. */
const OLE = "\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1";
const ZIP = "PK\x03\x04";

/** One of `any_of` must appear within the first `read` bytes. */
interface Signature {
  any_of: string[];
  read: number;
}

const OLD_OFFICE: Signature = { any_of: [OLE], read: OLE.length };
/** A password turns the zip into an OLE container. */
const NEW_OFFICE: Signature = { any_of: [ZIP, OLE], read: OLE.length };

/**
 * The bytes a file of each non-image type must carry; images are checked by
 * Cloudflare instead. PDF readers accept a header anywhere in the first 1024 bytes.
 */
const SIGNATURES: Record<Exclude<AllowedType, `image/${string}`>, Signature> = {
  "application/pdf": { any_of: ["%PDF-"], read: 1024 },
  "application/msword": OLD_OFFICE,
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": NEW_OFFICE,
  "application/vnd.ms-excel": OLD_OFFICE,
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": NEW_OFFICE,
};

/** How much of a non-image file to read, and whether that much looks like its type. */
export function signature_of(content_type: string) {
  const { any_of, read } = SIGNATURES[content_type as keyof typeof SIGNATURES];
  return {
    read,
    matches: (head: Uint8Array) => {
      // latin1 maps each byte to one character, so binary signatures compare as strings.
      const text = String.fromCharCode(...head.subarray(0, read));
      return any_of.some((signature) => text.includes(signature));
    },
  };
}

/** Cloudflare's request-body limit on our plan. */
export const MAX_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

export const is_image = (content_type: string) => content_type.startsWith("image/");

/** A validated `PUT /api/media`: everything `create_media` needs besides the body. */
export interface Upload {
  filename: string;
  content_type: string;
  ext: string;
  length: number;
  /** Of the body; R2 verifies it on write. */
  sha256: string;
  /** Base64, for images only. */
  thumbhash: string | null;
}

/** A refused upload: the HTTP status and what to tell the person uploading. */
export class UploadRejected extends TaggedError("UploadRejected")<{
  status: 400 | 411 | 413 | 415;
  message: string;
}> {}

const reject = (status: UploadRejected["status"], message: string) =>
  Result.err(new UploadRejected({ status, message }));

const SHA256 = /^[0-9a-f]{64}$/;
/** A ThumbHash is 25 to 35 bytes, so at most 48 base64 characters. */
const THUMBHASH = /^[A-Za-z0-9+/]{8,48}={0,2}$/;

function decodes(base64: string) {
  try {
    atob(base64);
    return true;
  } catch {
    return false;
  }
}

/**
 * Checks the upload before any byte is read. R2 needs the body length up
 * front, so `Content-Length` is required; the client sends the file's SHA-256
 * so dedupe can happen before the upload and R2 can verify the bytes.
 */
export function parse_upload_request({
  content_length,
  query,
}: {
  content_length: string | null;
  query: URLSearchParams;
}): Result<Upload, UploadRejected> {
  const content_type = query.get("type") ?? "";
  if (!Object.hasOwn(ALLOWED_TYPES, content_type)) {
    return reject(415, "Ta vrsta datoteke ni dovoljena.");
  }
  const ext = ALLOWED_TYPES[content_type as AllowedType];
  const image = is_image(content_type);

  if (content_length === null) return reject(411, "Manjka velikost datoteke.");
  if (!/^[1-9]\d*$/.test(content_length)) return reject(400, "Neveljavna velikost datoteke.");
  const length = Number(content_length);
  if (image && length > MAX_IMAGE_BYTES) return reject(413, "Slika je prevelika (največ 20 MB).");
  if (length > MAX_FILE_BYTES) return reject(413, "Datoteka je prevelika (največ 100 MB).");

  const sha256 = query.get("sha256") ?? "";
  if (!SHA256.test(sha256)) return reject(400, "Neveljaven povzetek datoteke.");

  const filename = (query.get("filename") ?? "").trim();
  if (filename === "" || filename.length > 255) return reject(400, "Neveljavno ime datoteke.");

  const thumbhash = image ? query.get("thumbhash") : null;
  if (thumbhash !== null && !(THUMBHASH.test(thumbhash) && decodes(thumbhash))) {
    return reject(400, "Neveljaven predogled slike.");
  }

  return Result.ok({ filename, content_type, ext, length, sha256, thumbhash });
}
