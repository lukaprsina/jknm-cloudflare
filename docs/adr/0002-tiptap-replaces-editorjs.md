# The editor is Tiptap, not EditorJS

The old site edits articles in EditorJS and stores its block list in `content_json`. Step 6 builds the editor on Tiptap instead, and existing articles are converted once to Tiptap's document JSON. Keeping EditorJS meant porting its custom tools and patch now and switching later anyway. The stored format is a small set of block types, and an image node with an inline caption has been prototyped in Tiptap.

## Considered options

- **Port EditorJS first, switch after launch.** It works under vinext (research/06), but the editor, the upload tools and the public renderer would be written twice.
- **Tiptap in the editor, EditorJS blocks in storage.** Rejected: every load and save would translate between two document models.

## Consequences

- On the site, only `lib/prepare-article.ts` knows the stored block format, so only it moves to the new shape. The renderer, lightbox and excerpt read its prepared blocks. Reconciliation searches the serialized content for media URLs, which works on any JSON; the node and link attributes must keep holding those URLs. `scripts/audit-content.ts` walks the blocks too and needs the same change.
- Every block type `lib/prepare-article.ts` parses needs a node and a conversion, and the conversion must be checked against all production content.
- The document holds the body only. The title lives in its column, so the editor needs its own title field; `build-db.ts` already takes the old H1 out of the content.
- Conversion is part of building the new database from a dump at cutover. The Vercel site's database keeps the EditorJS shape.
