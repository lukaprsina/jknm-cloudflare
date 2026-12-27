import { describe, expect, test } from "vite-plus/test";
import { media_ids_used } from "./content-media";

const A = "0000000a-0000-4000-8000-000000000000";
const B = "0000000b-0000-4000-8000-000000000000";
const url = (id: string, ext = "jpg") => `https://gradivo.jknm.org/${id}/original.${ext}`;
const used = (...blocks: { type: string; data: object }[]) => [...media_ids_used({ blocks }, null)];

describe("media_ids_used", () => {
  test("no content uses no media", () => {
    expect([...media_ids_used(null, null)]).toEqual([]);
    expect(used()).toEqual([]);
  });

  test("images and attachments count, once each", () => {
    const image = { type: "image", data: { file: { url: url(A) } } };
    const attachment = { type: "attaches", data: { file: { url: url(B, "pdf") } } };
    expect(used(image, attachment, image).sort()).toEqual([A, B]);
  });

  test("a PDF linked from prose counts", () => {
    const text = `<a href="${url(A, "pdf")}">zapisnik</a>`;
    expect(used({ type: "paragraph", data: { text } })).toEqual([A]);
  });

  test("a file in a block the site cannot render counts", () => {
    expect(used({ type: "mystery", data: { deep: [{ src: url(A) }] } })).toEqual([A]);
  });

  test("the thumbnail counts without any content", () => {
    expect([...media_ids_used(null, A)]).toEqual([A]);
  });

  test("links to other hosts are not media", () => {
    const text = `<a href="https://example.com/${A}/original.pdf">x</a>`;
    expect(used({ type: "paragraph", data: { text } })).toEqual([]);
  });
});
