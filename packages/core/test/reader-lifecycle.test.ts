import { afterEach, describe, expect, it, vi } from "vitest"
import { EpubReader, UnsupportedCanvasSectionError } from "../src"
import { InMemoryResourceContainer } from "../src/container/resource-container"
import { BookParser, type BookParseResult } from "../src/parser/book-parser"
import type { Book, Locator } from "../src/model/types"
import * as chapterPreprocess from "../src/runtime/chapter-preprocess"

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((next) => {
    resolve = next
  })
  return { promise, resolve }
}

function createParseResult(title: string): BookParseResult {
  const href = `OPS/${title}.xhtml`
  const book: Book = {
    metadata: { title },
    manifest: [],
    spine: [{ idref: title, href, linear: true }],
    toc: [],
    sections: [
      {
        id: title,
        href,
        title,
        blocks: [],
        anchors: {}
      }
    ]
  }

  return {
    book,
    resources: new InMemoryResourceContainer({}),
    sectionContents: [
      {
        href,
        content: `<html><body><p>${title}</p></body></html>`,
        linkedStyleSheets: []
      }
    ]
  }
}

describe("EpubReader lifecycle", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("removes container event listeners symmetrically on destroy", () => {
    const container = document.createElement("div")
    const addEventListenerSpy = vi.spyOn(container, "addEventListener")
    const removeEventListenerSpy = vi.spyOn(container, "removeEventListener")

    const reader = new EpubReader({
      container,
      mode: "paginated"
    })

    const addedHandlers = new Map<string, EventListenerOrEventListenerObject>()
    for (const [type, handler] of addEventListenerSpy.mock.calls) {
      if (
        (type === "scroll" || type === "click" || type === "keydown") &&
        handler
      ) {
        addedHandlers.set(type, handler)
      }
    }

    expect(addedHandlers.get("scroll")).toBeTruthy()
    expect(addedHandlers.get("click")).toBeTruthy()
    expect(addedHandlers.get("keydown")).toBeTruthy()

    reader.destroy()

    const removedHandlers = new Map<
      string,
      EventListenerOrEventListenerObject
    >()
    for (const [type, handler] of removeEventListenerSpy.mock.calls) {
      if (
        (type === "scroll" || type === "click" || type === "keydown") &&
        handler
      ) {
        removedHandlers.set(type, handler)
      }
    }

    expect(removedHandlers.get("scroll")).toBe(addedHandlers.get("scroll"))
    expect(removedHandlers.get("click")).toBe(addedHandlers.get("click"))
    expect(removedHandlers.get("keydown")).toBe(addedHandlers.get("keydown"))
  })

  it("opens the complete book without preprocessing unrendered chapters", async () => {
    const first = createParseResult("first")
    const second = createParseResult("second")
    first.book.spine.push(...second.book.spine)
    first.book.sections.push(...second.book.sections)
    first.sectionContents.push(...second.sectionContents)
    vi.spyOn(BookParser.prototype, "parseDetailed").mockResolvedValue(first)
    const preprocess = vi.spyOn(chapterPreprocess, "preprocessChapterDocument")
    class InspectableReader extends EpubReader {
      prepareChapter(index: number) {
        return this.chapterRenderInputs[index]?.preprocessed
      }
    }
    const reader = new InspectableReader()

    const book = await reader.open(new Uint8Array([1]))
    expect(book.sections.map(({ id }) => id)).toEqual(["first", "second"])
    expect(preprocess).not.toHaveBeenCalled()
    const chapter = reader.prepareChapter(1)
    expect(chapter?.href).toBe("OPS/second.xhtml")
    expect(reader.prepareChapter(1)).toBe(chapter)
    expect(preprocess).toHaveBeenCalledTimes(1)

    await reader.open(new Uint8Array([2]))
    expect(reader.prepareChapter(1)).not.toBe(chapter)
    expect(preprocess).toHaveBeenCalledTimes(2)
    reader.destroy()
    expect(reader.prepareChapter(1)).toBeUndefined()
  })

  it("publishes the restored section before the first render", async () => {
    const first = createParseResult("first")
    const second = createParseResult("second")
    first.book.spine.push(...second.book.spine)
    first.book.sections.push(...second.book.sections)
    first.sectionContents.push(...second.sectionContents)
    first.book.metadata.startHref = "OPS/first.xhtml"
    vi.spyOn(BookParser.prototype, "parseDetailed").mockResolvedValue(first)
    const reader = new EpubReader({ mode: "paginated" })
    const openedLocation = vi.fn(() => reader.getCurrentLocation())
    reader.on("opened", () => {
      openedLocation()
    })
    const rendered = vi.fn()
    reader.on("rendered", rendered)

    await reader.open(new Uint8Array([1]), {
      initialLocator: { href: "OPS/second.xhtml", progressInSection: 0.5 }
    })

    expect(openedLocation.mock.results[0]?.value).toMatchObject({
      spineIndex: 1,
      progressInSection: 0.5
    })
    expect(reader.getLastLocationRestoreDiagnostics()?.status).toBe("restored")
    expect(rendered).not.toHaveBeenCalled()
    reader.destroy()
  })

  it("leaves an unresolved initial locator on the normal start path", async () => {
    const parsed = createParseResult("book")
    parsed.book.metadata.startHref = "OPS/book.xhtml"
    vi.spyOn(BookParser.prototype, "parseDetailed").mockResolvedValue(parsed)
    const reader = new EpubReader()

    await reader.open(new Uint8Array([1]), {
      initialLocator: { href: "OPS/removed.xhtml" }
    })

    expect(reader.getCurrentLocation()?.spineIndex).toBe(0)
    expect(reader.getLastLocationRestoreDiagnostics()?.status).toBe("failed")
    await reader.open(new Uint8Array([1]))
    expect(reader.getLastLocationRestoreDiagnostics()).toBeNull()
    reader.destroy()
  })

  it.each([
    [{ renditionLayout: "pre-paginated" }, "fixed-layout-section"],
    [{ presentationRole: "cover" }, "cover-section"],
    [{ presentationRole: "image-page" }, "image-page-section"]
  ] as const)(
    "rejects a strict Canvas book before committing: %j",
    async (metadata, reason) => {
      const previous = createParseResult("previous")
      const unsupported = createParseResult("unsupported")
      Object.assign(unsupported.book.sections[0]!, metadata)
      const candidate = createParseResult("candidate")
      candidate.book.sections.push(...unsupported.book.sections)
      vi.spyOn(BookParser.prototype, "parseDetailed")
        .mockResolvedValueOnce(previous)
        .mockResolvedValueOnce(candidate)
      const reader = new EpubReader({ renderStrategy: "canvas" })
      await reader.open(new Uint8Array([1]))
      const opened = vi.fn()
      reader.on("opened", opened)

      const attempt = reader.open(new Uint8Array([2]))
      await expect(attempt).rejects.toBeInstanceOf(
        UnsupportedCanvasSectionError
      )
      await expect(attempt).rejects.toMatchObject({
        href: "OPS/unsupported.xhtml",
        reason
      })
      expect(reader.getBook()).toBe(previous.book)
      expect(opened).not.toHaveBeenCalled()
      reader.destroy()
    }
  )

  it.each(["first", ""])(
    "preserves the viewport when its section ID is %j",
    async (sectionId) => {
      const first = createParseResult("first")
      const second = createParseResult("second")
      first.book.spine.push(...second.book.spine)
      first.book.sections.push(...second.book.sections)
      first.sectionContents.push(...second.sectionContents)
      vi.spyOn(BookParser.prototype, "parseDetailed").mockResolvedValue(first)
      const container = document.createElement("div")
      const anchor = { spineIndex: 1, anchorId: "start", progressInSection: 0 }
      const realign = vi.fn(() => {
        container.scrollTop = 316
        return true
      })
      class TestReader extends EpubReader {
        preserveAfterLayout() {
          this.currentSectionIndex = 1
          this.updateLocator(anchor)
          this.renderCurrentSection("preserve")
        }

        protected override captureScrollAnchor() {
          return {
            sectionId,
            offsetWithinSection: 284,
            fallbackScrollTop: 284
          }
        }

        protected override renderScrollableCanvas() {
          container.scrollTop = 0
        }

        protected override restoreScrollAnchor() {
          container.scrollTop = 284
        }

        protected override scrollToLocatorAnchor() {
          return realign()
        }
      }
      const reader = new TestReader({ container, mode: "scroll" })
      await reader.open(new Uint8Array([1]))

      reader.preserveAfterLayout()

      expect(container.scrollTop).toBe(284)
      expect(reader.getCurrentLocation()).toMatchObject(anchor)
      expect(realign).not.toHaveBeenCalled()
      reader.destroy()
    }
  )

  it("finishes the old book's mode switch after strict Canvas rejects a new book", async () => {
    const previous = createParseResult("previous")
    const unsupported = createParseResult("unsupported")
    unsupported.book.sections[0]!.renditionLayout = "pre-paginated"
    vi.spyOn(BookParser.prototype, "parseDetailed")
      .mockResolvedValueOnce(previous)
      .mockResolvedValueOnce(unsupported)
    const reader = new EpubReader({ renderStrategy: "canvas", mode: "scroll" })
    await reader.open(new Uint8Array([1]))
    const fonts = createDeferred<void>()
    const render = vi.fn()
    const internals = reader as unknown as {
      waitForFonts: () => Promise<void>
      renderCurrentSection: () => void
    }
    internals.waitForFonts = () => fonts.promise
    internals.renderCurrentSection = render
    const rendered = vi.fn()
    reader.on("rendered", rendered)

    const switching = reader.setMode("paginated")
    await expect(reader.open(new Uint8Array([2]))).rejects.toBeInstanceOf(
      UnsupportedCanvasSectionError
    )
    fonts.resolve()
    await switching

    expect(reader.getBook()).toBe(previous.book)
    expect(reader.getSettings().mode).toBe("paginated")
    expect(render).toHaveBeenCalledOnce()
    expect(rendered).toHaveBeenCalledWith({ mode: "paginated" })
    reader.destroy()
  })

  it("keeps the latest book when concurrent opens finish out of order", async () => {
    const first = createDeferred<BookParseResult>()
    const second = createDeferred<BookParseResult>()
    const parseDetailed = vi
      .spyOn(BookParser.prototype, "parseDetailed")
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const reader = new EpubReader()
    const openedTitles: string[] = []
    reader.on("opened", ({ book }) => openedTitles.push(book.metadata.title))

    const firstOpen = reader.open(new Uint8Array([1]), {
      initialLocator: { href: "OPS/first.xhtml", progressInSection: 0.2 }
    })
    await vi.waitFor(() => expect(parseDetailed).toHaveBeenCalledTimes(1))
    const secondOpen = reader.open(new Uint8Array([2]), {
      initialLocator: { href: "OPS/second.xhtml", progressInSection: 0.8 }
    })
    await vi.waitFor(() => expect(parseDetailed).toHaveBeenCalledTimes(2))

    second.resolve(createParseResult("second"))
    await expect(secondOpen).resolves.toMatchObject({
      metadata: { title: "second" }
    })
    first.resolve(createParseResult("first"))

    await expect(firstOpen).rejects.toMatchObject({
      name: "ReaderOperationCancelledError"
    })
    expect(reader.getBook()?.metadata.title).toBe("second")
    expect(openedTitles).toEqual(["second"])
    expect(reader.getCurrentLocation()?.progressInSection).toBe(0.8)
  })

  it("invalidates a pending open when destroyed", async () => {
    const pending = createDeferred<BookParseResult>()
    vi.spyOn(BookParser.prototype, "parseDetailed").mockReturnValue(
      pending.promise
    )
    const reader = new EpubReader()
    const opened = vi.fn()
    reader.on("opened", opened)

    const opening = reader.open(new Uint8Array([1]))
    await Promise.resolve()
    reader.destroy()
    pending.resolve(createParseResult("late"))

    await expect(opening).rejects.toMatchObject({
      name: "ReaderOperationCancelledError"
    })
    expect(reader.getBook()).toBeNull()
    expect(opened).not.toHaveBeenCalled()
  })

  it("does not render a publication after a newer open commits", async () => {
    vi.spyOn(BookParser.prototype, "parseDetailed")
      .mockResolvedValueOnce(createParseResult("first"))
      .mockResolvedValueOnce(createParseResult("second"))
    const reader = new EpubReader()
    await reader.open(new Uint8Array([1]))

    const fonts = createDeferred<void>()
    const renderCurrentSection = vi.fn()
    const internals = reader as unknown as {
      waitForFonts: () => Promise<void>
      renderCurrentSection: () => void
    }
    internals.waitForFonts = () => fonts.promise
    internals.renderCurrentSection = renderCurrentSection
    const rendered = vi.fn()
    reader.on("rendered", rendered)

    const rendering = reader.render()
    await reader.open(new Uint8Array([2]))
    fonts.resolve()
    await rendering

    expect(reader.getBook()?.metadata.title).toBe("second")
    expect(renderCurrentSection).not.toHaveBeenCalled()
    expect(rendered).not.toHaveBeenCalled()
  })

  it("does not finish a pending render after destroy", async () => {
    vi.spyOn(BookParser.prototype, "parseDetailed").mockResolvedValue(
      createParseResult("first")
    )
    const reader = new EpubReader()
    await reader.open(new Uint8Array([1]))
    const fonts = createDeferred<void>()
    const renderCurrentSection = vi.fn()
    const internals = reader as unknown as {
      waitForFonts: () => Promise<void>
      renderCurrentSection: () => void
    }
    internals.waitForFonts = () => fonts.promise
    internals.renderCurrentSection = renderCurrentSection

    const rendering = reader.render()
    reader.destroy()
    fonts.resolve()
    await rendering

    expect(renderCurrentSection).not.toHaveBeenCalled()
    expect(reader.getBook()).toBeNull()
  })

  it("does not render a pending mode switch after destroy", async () => {
    vi.spyOn(BookParser.prototype, "parseDetailed").mockResolvedValue(
      createParseResult("first")
    )
    const reader = new EpubReader({ mode: "scroll" })
    await reader.open(new Uint8Array([1]))
    const fonts = createDeferred<void>()
    const render = vi.fn()
    const internals = reader as unknown as {
      waitForFonts: () => Promise<void>
      renderCurrentSection: () => void
    }
    internals.waitForFonts = () => fonts.promise
    internals.renderCurrentSection = render
    const rendered = vi.fn()
    reader.on("rendered", rendered)

    const switching = reader.setMode("paginated")
    reader.destroy()
    fonts.resolve()
    await switching

    expect(render).not.toHaveBeenCalled()
    expect(rendered).not.toHaveBeenCalled()
  })

  it("clears pending restore state and does not emit rendered when layout fails", async () => {
    vi.spyOn(BookParser.prototype, "parseDetailed").mockResolvedValue(
      createParseResult("first")
    )
    const reader = new EpubReader({ mode: "scroll" })
    await reader.open(new Uint8Array([1]))
    const failure = new Error("layout failed")
    const internals = reader as unknown as {
      pendingModeSwitchLocator: Locator | null
      renderCurrentSection: () => void
    }
    internals.renderCurrentSection = () => {
      throw failure
    }
    const rendered = vi.fn()
    const preferencesChanged = vi.fn()
    reader.on("rendered", rendered)
    reader.on("preferencesChanged", preferencesChanged)

    await expect(reader.setMode("paginated")).rejects.toBe(failure)

    expect(internals.pendingModeSwitchLocator).toBeNull()
    expect(rendered).not.toHaveBeenCalled()
    expect(preferencesChanged).not.toHaveBeenCalled()
    reader.destroy()
  })

  it("does not emit stale preference events for a newer publication", async () => {
    vi.spyOn(BookParser.prototype, "parseDetailed")
      .mockResolvedValueOnce(createParseResult("first"))
      .mockResolvedValueOnce(createParseResult("second"))
    const reader = new EpubReader()
    await reader.open(new Uint8Array([1]))
    const fonts = createDeferred<void>()
    const renderCurrentSection = vi.fn()
    const internals = reader as unknown as {
      waitForFonts: () => Promise<void>
      renderCurrentSection: () => void
    }
    internals.waitForFonts = () => fonts.promise
    internals.renderCurrentSection = renderCurrentSection
    const preferencesChanged = vi.fn()
    const themeChanged = vi.fn()
    reader.on("preferencesChanged", preferencesChanged)
    reader.on("themeChanged", themeChanged)

    const changingTheme = reader.setTheme({ color: "#123456" })
    await reader.open(new Uint8Array([2]))
    fonts.resolve()
    await changingTheme

    expect(reader.getBook()?.metadata.title).toBe("second")
    expect(renderCurrentSection).not.toHaveBeenCalled()
    expect(preferencesChanged).not.toHaveBeenCalled()
    expect(themeChanged).not.toHaveBeenCalled()
  })
})
