import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vite-plus/test";
import type { Heading } from "@/lib/prepare-article";
import { ArticleLayout } from "./article-layout";

const heading = (id: string, depth: number): Heading => ({ id, title: id, depth });
const render = (headings: Heading[]) =>
  renderToStaticMarkup(
    <ArticleLayout title="Jama <3" headings={headings} byline={<p>podpis</p>}>
      <p>telo</p>
    </ArticleLayout>,
  );

describe("ArticleLayout", () => {
  test("the title is the only H1, followed by the byline and the body", () => {
    const html = render([]);
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toMatch(/<h1[^>]*>Jama &lt;3<\/h1><p>podpis<\/p><p>telo<\/p>/);
  });

  test("H2/H3 headings give a table of contents that starts with the title", () => {
    const html = render([heading("del", 2)]);
    const nav = html.slice(html.indexOf('aria-label="Kazalo"'));
    const [title_link, section_link] = [...nav.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
    expect(html).toContain(`<h1 id="${title_link}"`);
    expect(section_link).toBe("del");
  });

  test("a section called like the title keeps its own anchor", () => {
    const html = render([heading("naslov", 2), heading("jama-3", 2)]);
    const h1_id = html.match(/<h1 id="([^"]+)"/)?.[1];
    expect(h1_id).toBeTruthy();
    expect(["naslov", "jama-3"]).not.toContain(h1_id);
  });

  test("without H2/H3 headings there is no table of contents", () => {
    for (const headings of [[], [heading("del", 4)]]) {
      expect(render(headings)).not.toContain('aria-label="Kazalo"');
    }
  });
});
