# The editor is Tiptap, not EditorJS

The old site edits articles in EditorJS and stores its block list in `content_json`. Step 6 builds the editor on Tiptap instead, and existing articles are converted once to Tiptap's document JSON. Keeping EditorJS meant porting its custom tools and patch now and switching later anyway. The stored format is a small set of block types, and an image node with an inline caption has been prototyped in Tiptap.

## Considered options

- **Port EditorJS first, switch after launch.** It works under vinext (research/06), but the editor, the upload tools and the public renderer would be written twice.
- **Tiptap in the editor, EditorJS blocks in storage.** Rejected: every load and save would translate between two document models.

## Consequences

- Everything that reads `content_json` moves to the new shape: the public renderer, excerpt, gallery, media URL handling and reconciliation.
- Every block type in `lib/stored-block.ts` needs a node and a conversion, and the conversion must be checked against all production content.
- The document holds the body only. The title lives in its column, so the editor needs its own title field; `build-db.ts` already takes the old H1 out of the content.
- Conversion is part of building the new database from a dump at cutover. The Vercel site's database keeps the EditorJS shape.
