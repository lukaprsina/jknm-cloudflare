import type { ArticleContentType } from "@/server/db/schema";
import { plain_text } from "./inline-html";
import { prepare_article, type ListItem } from "./prepare-article";

const MAX_LENGTH = 200;

const item_texts = ({ children, items }: ListItem): string[] => [
  plain_text(children),
  ...items.flatMap(item_texts),
];

/**
 * A card's teaser: the running text of the article's paragraphs and lists, cut
 * at a word boundary. Derived, not read from `Article.excerpt`, which is empty
 * for every imported article.
 */
export function excerpt_of(content: ArticleContentType | null): string {
  const text = prepare_article(content)
    .blocks.flatMap((block) => {
      if (block.type === "paragraph") return [plain_text(block.children)];
      if (block.type === "list") return block.items.flatMap(item_texts);
      return [];
    })
    .filter(Boolean)
    .join(" ");
  if (text.length <= MAX_LENGTH) return text;
  return `${text.slice(0, MAX_LENGTH).replace(/\s*\S*$/, "")}…`;
}
