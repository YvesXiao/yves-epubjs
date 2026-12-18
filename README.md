# Yves EPUB Reader Engine

English | [简体中文](README.zh-CN.md)

`yves-epubjs` is a TypeScript EPUB reader engine for browsers. Use [`@yves-epub/core`](packages/core/README.md) to open and render EPUBs in your own UI, or run the React demo to try the reader without integrating it first.

The engine handles reading. Your application owns the bookshelf, file sources, accounts, storage, UI, and external-link policy.

## Try the demo

Use Node.js 20 and pnpm 10 to match the CI environment. From the repository root:

```bash
pnpm install
pnpm dev
```

Open the URL printed by Vite and select an `.epub` file. Try switching between scrolling and pagination, jumping from the table of contents, or searching for text in the book.

## Add the reader to an app

```bash
pnpm add @yves-epub/core
```

Pass a mounted element with a defined height and the `File` selected by the user. The reader also accepts `Blob`, `ArrayBuffer`, and `Uint8Array`.

```ts
import { EpubReader } from "@yves-epub/core"

export async function mountReader(container: HTMLElement, file: File) {
  const reader = new EpubReader({
    container,
    preferences: { mode: "scroll" }
  })

  try {
    await reader.open(file)
    await reader.render()
    return reader
  } catch (error) {
    reader.destroy()
    throw error
  }
}
```

Call `reader.destroy()` when the reading view unmounts. To open another book in the same view, call `open()` and `render()` again on the existing instance. For a complete integration, see the [demo reader controller](packages/demo/src/use-reader-controller.ts).

### Connect the reading controls

| What you want to do                   | Where to start                                                                                  |
| ------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Navigate by chapter, link, or page    | `goToTocItem()`, `goToHref()`, `next()`, `prev()`, `goToPage()`                                 |
| Save and resume a reading position    | Subscribe to `relocated`; restore with `open(input, { initialLocator })` or `restoreLocation()` |
| Search the book and jump to a match   | `search()`, `goToSearchResult()`                                                                |
| Manage bookmarks and annotations      | `createBookmark()`, `restoreBookmark()`, `createAnnotationFromSelection()`, `setAnnotations()`  |
| Change typography or reading mode     | `submitPreferences()`                                                                           |
| Inspect layout or rendering decisions | `getRenderMetrics()`, `getRenderDiagnostics()`, `getVisibleSectionDiagnostics()`                |

Store locators, bookmarks, annotations, and preferences in your app; the engine does not persist them. Use `getPublicationId()` to key book-specific data. Remote embedded resources are blocked by default and can be enabled with `allowExternalEmbeddedResources`. Handle external link clicks separately with `onExternalLink`.

### Choose a rendering strategy

`renderStrategy` is set when creating `EpubReader` and is independent of the reading mode (`scroll` or `paginated`). Changing the strategy requires a new instance.

| Strategy           | Behavior                                                                                                                                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hybrid` (default) | Chooses Canvas or DOM per section, using DOM when the content requires it.                                                                                                                                                                                          |
| `dom`              | Renders all sections as DOM.                                                                                                                                                                                                                                        |
| `canvas`           | Renders only to Canvas without fallback. If the book contains a fixed-layout section, cover, or single-image page, `open()` rejects with `UnsupportedCanvasSectionError` before replacing the current book. Complex reflowable CSS may render differently from DOM. |

To compare the strategies in the demo, append `?renderStrategy=hybrid`, `?renderStrategy=dom`, or `?renderStrategy=canvas` to its URL.

## Development

| Location                         | Contents                                                         |
| -------------------------------- | ---------------------------------------------------------------- |
| [`packages/core`](packages/core) | EPUB parsing, book model, reading runtime, layout, and rendering |
| [`packages/demo`](packages/demo) | Vite + React demo and Playwright smoke tests                     |
| [`test-fixtures`](test-fixtures) | Sample books and regression fixtures                             |

```bash
pnpm ci:check                    # Formatting, types, lint, tests, build, and package checks
pnpm exec playwright install chromium
pnpm test:e2e                    # Browser smoke tests; starts the demo server automatically
```

See the [core package guide](packages/core/README.md), [public API boundary](docs/architecture/core-public-api.md), and [rendering flow](docs/rendering-flow.md) for more detail.

## Scope and limits

The engine does not handle DRM/LCP, OPDS catalogs, Media Overlays, or built-in text-to-speech. Fixed-layout content and two-page spreads have basic support; validate them with your own EPUBs before shipping.
