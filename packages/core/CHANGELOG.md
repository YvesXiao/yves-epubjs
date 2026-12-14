# @yves-epub/core

## 0.1.36 (2026-12-14)

* Restore an initial locator during open and optionally defer global pagination for reflowable DOM books.
* Allow hosts to display a temporary section window while the rest of the publication loads. Visible images begin decoding while the reader prepares adjacent sections.
* Add `renderAdjacentPage(target, direction)` for read-only DOM previews. Hosts can animate a page turn without opening the book a second time. Commit navigation with `next()` or `prev()`.
* Preserve image proportions in paginated layouts and update the section page number after DOM measurement.
