# Glossary

Domain vocabulary for the JKNM (Jamarski klub Novo mesto) news site: articles, their lifecycle, and the admin who edits them. Vocabulary only. Implementation lives in the code, which is the spec.

- **Article status**: one of `draft` / `published` / `archived` / `deleted`. `archived` covers both "hide a mistake" and "archive something stale". Archived and deleted articles 404 on public routes, for everyone (ADR-0001); an admin previews them in the editor. `deleted` is terminal.
- **Standalone draft**: a `draft` with no source. Archiving or deleting it acts on itself. Its date stays empty until someone picks one or it is published.
- **Superseding draft** (or **revision**): a `draft` that revises a `published` or `archived` article, its **source**. It is the only way to change an article that is not a draft, and an article has at most one open. The source stays as it is, live or hidden, until the draft is published. Archive and delete on a superseding draft act on the **source** and close the draft; to cancel only the revision, **discard** it.
- **Discard**: cancel a superseding draft without touching its source. The discarded draft is `deleted` and holds the edits that were given up, which are newer than the source.
- **Unarchive**: revise an `archived` article. It stays `archived` until the draft is published, but the archive list leaves it out while the draft is open. Archive is not available on such a draft, because its source is archived already.
- **Supersede-publish**: publishing a superseding draft. The draft and its source trade versions (title, content, authors, thumbnail, date), and the source is `published`. The article's id, slugs and legacy id never move. The draft is retired (`deleted`) and holds the version it replaced, which is older than the source.
- **Admin**: anyone with a session. Only verified `@jknm.si` Google identities can sign in, so "signed in" and "is admin" are the same fact; there is no separate role check.
- **Slug**: an article's public URL segment, held apart from the article row so renames can leave a redirect behind. One slug is primary. Collisions are resolved by suffixing; the club pages' slugs are reserved, so news titled "Klub" gets `klub-2`.
- **Reconciliation**: deriving which media an article uses by re-reading its `content_json` on every save, rather than tracking links at upload time; its thumbnail counts as used too. Uploads never carry an article id.
- **Article kind**: `article` (news, the default) or `content` (one of the five fixed evergreen club pages `/klub`, `/publiciranje`, `/raziskovanje`, `/varstvo`, `/zgodovina`). Content-kind articles are not news events: no byline treatment, and excluded from literal news listings (sitemap, homepage feed, `/preveri`). They can be revised but not archived or deleted, and their slug never changes.
- **Published set**: the articles visible to the public. Events that change membership of it also change the homepage feed, the archive and the sitemap.
- **Domain event**: what happened (`article.published`, `author.renamed`, ...). Mutations emit one and never name cache tags or paths. A single pure policy maps each event to the invalidations it causes.
- **Author**: a byline entry on an article, either a club `member` or a `guest`.
- **Lightbox**: the full-screen overlay that shows one article image at a time, with its caption. Opened by clicking an image in an article.
- **Gallery**: the ordered set of an article's images that one lightbox steps through. Not a separate content type; it is derived from the article's image blocks.
- **Natural size**: an image's stored pixel size, after EXIF rotation (the `media` row's width and height). The article shows small images enlarged (display size), but the lightbox lays out and zooms against the natural size, so a 480 px image never looks sharper than it is.
