import { format_date } from "@/lib/format-date";
import type { PublishedPage } from "@/server/published/create-published";

/** When a news article was published and by whom. Club pages have no byline. */
export function ArticleByline({
  published_at,
  authors,
}: Pick<PublishedPage, "published_at" | "authors">) {
  if (!published_at && authors.length === 0) return null;
  return (
    <p className="mt-2 mb-6 flex flex-wrap gap-x-3 text-sm text-muted-foreground">
      {published_at && <time dateTime={published_at}>{format_date(published_at)}</time>}
      {authors.length > 0 && <span>{authors.map((author) => author.display_name).join(", ")}</span>}
    </p>
  );
}
