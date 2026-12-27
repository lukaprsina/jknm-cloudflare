/**
 * URL segment for a plain-text title. Output must stay stable: stored slugs are
 * looked up by it when a retitled article is reverted.
 */
export function title_to_slug(title: string, fallback: () => string = () => crypto.randomUUID()) {
  const slug = title
    .toLowerCase()
    .replace(/–/g, "-")
    .replace(/[čšž]/g, (c) => (c === "č" ? "c" : c === "š" ? "s" : "z"))
    .replace(/[^a-z0-9\-_\s]/g, "")
    .replace(/[\s-]+/g, "-")
    .replace(/_+/g, "_")
    .replace(/^[-_]+|[-_]+$/g, "");

  return slug.length === 0 ? fallback() : slug;
}
