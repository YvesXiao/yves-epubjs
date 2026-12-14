// @vitest-environment node

import { Buffer } from "node:buffer"
import { zipSync } from "fflate"
import { describe, expect, it, vi } from "vitest"
import { BookParser } from "../src/parser/book-parser"
import { restoreLocatorWithDiagnostics } from "../src/runtime/locator"
import { prepareTargetSectionWindow } from "../src/runtime/target-section-window"

function fixture(omitFirstChapter = false, fixedLastChapter = false, imageFirstChapter = false): Uint8Array {
  const items = [1, 2, 3, 4]
  const files: Record<string, Uint8Array> = {
    "META-INF/container.xml": Buffer.from(
      '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'
    ),
    "OPS/book.opf": Buffer.from(`
      <package>
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Fixture</dc:title></metadata>
        <manifest>
          <item id="css" href="style.css" media-type="text/css"/>
          ${items.map((n) => `<item id="ch${n}" href="${n}.xhtml" media-type="application/xhtml+xml"/>`).join("")}
        </manifest>
        <spine>${items.map((n) => `<itemref idref="ch${n}"${fixedLastChapter && n === 4 ? ' properties="rendition:layout-pre-paginated"' : ''}/>`).join("")}</spine>
      </package>`),
    "OPS/style.css": Buffer.from("p { text-align: center; }")
  }
  for (const n of items) {
    if (n === 1 && omitFirstChapter) continue
    files[`OPS/${n}.xhtml`] = Buffer.from(`
      <html><head><link rel="stylesheet" href="style.css"/></head>
      <body>${n === 1 && imageFirstChapter ? '<img src="cover.png"/>' : `<h1 id="start">Chapter ${n}</h1><p>Text ${n}</p>`}</body></html>`)
  }
  return zipSync(files)
}

describe("BookParser section session", () => {
  it("mounts the target before reading neighbors and shares the parsed chapter", async () => {
    const session = await new BookParser().openSectionSession({ data: fixture() })
    const read = vi.spyOn(session, "readSection")
    const options = { session, locator: { spineIndex: 2 }, isCurrent: () => true }
    const initial = await prepareTargetSectionWindow({ ...options, targetOnly: true })
    expect(read.mock.calls).toEqual([[2]])
    expect(initial?.firstSpineIndex).toBe(2)
    const expanded = await prepareTargetSectionWindow(options)
    expect(expanded?.sections[1]).toBe(initial?.sections[0])
    expect(expanded?.sections).toHaveLength(3)
  })

  it("keeps original spine indexes when the previous page is a cover", async () => {
    const session = await new BookParser().openSectionSession({ data: fixture(false, false, true) })
    const window = await prepareTargetSectionWindow({
      session, locator: { spineIndex: 1 }, isCurrent: () => true
    })
    expect(window?.firstSpineIndex).toBe(1)
    expect(window?.sections.map(({ section }) => section.href)).toEqual(["OPS/2.xhtml", "OPS/3.xhtml"])
  })

  it("loads an original spine index and reuses its parsed section when completing the book", async () => {
    const parser = new BookParser()
    const data = fixture()
    const session = await parser.openSectionSession({ data })
    const pending = session.readSection(2)
    expect(session.readSection(2)).toBe(pending)
    const target = await pending
    expect(target.section.id).toBe("section-3")
    expect(target.section.anchors.start).toBeDefined()
    expect(target.content.linkedStyleSheets).toHaveLength(1)
    const completed = await session.readAll()
    expect(completed.book.sections[2]).toBe(target.section)
    expect(completed.book).toEqual((await parser.parseDetailed({ data })).book)
  })

  it("does not require a non-target chapter and keeps a successfully read target after another read fails", async () => {
    const session = await new BookParser().openSectionSession({ data: fixture(true) })
    const target = await session.readSection(2)
    const adjacent = await session.readSection(3)
    expect([target.section.id, adjacent.section.id]).toEqual(["section-3", "section-4"])
    await expect(session.readSection(-1)).rejects.toThrow("Missing spine item at index -1")
    await expect(session.readAll()).rejects.toThrow()
    await expect(session.readSection(2)).resolves.toBe(target)
  })

  it("only reads the target and neighbors, even when an unrelated chapter is missing", async () => {
    const session = await new BookParser().openSectionSession({ data: fixture(true) })
    const read = vi.spyOn(session, "readSection")
    const result = await prepareTargetSectionWindow({ session, locator: { spineIndex: 2 }, isCurrent: () => true })
    expect(read.mock.calls).toEqual([[2], [1], [3]])
    expect(result?.firstSpineIndex).toBe(1)
    expect(result?.sections.map(({ section }) => section.id)).toEqual(["section-2", "section-3", "section-4"])
    expect(result?.locator.spineIndex).toBe(2)
    await expect(session.readAll()).rejects.toThrow("Resource not found: OPS/1.xhtml")
  })

  it.each([
    { spineIndex: 3, href: "./OPS/2.xhtml", anchorId: "start" },
    { spineIndex: 3, href: "OPS/1.xhtml", cfi: "epubcfi(/6/6!/2[start]:3)" },
    { spineIndex: 3, progressInSection: 0.5 },
    { href: "OPS/1.xhtml" }
  ])("restores %o just like a full book", async (locator) => {
    const session = await new BookParser().openSectionSession({ data: fixture() })
    const result = await prepareTargetSectionWindow({ session, locator, isCurrent: () => true })
    const { book } = await session.readAll()
    const restored = restoreLocatorWithDiagnostics({ book, locator })
    expect(result?.locator).toEqual(restored.locator)
    expect(result?.diagnostics).toEqual(restored.diagnostics)
    const index = restored.locator!.spineIndex
    expect(result?.firstSpineIndex).toBe(Math.max(0, index - 1))
    expect(result?.sections).toHaveLength(index === 0 || index === 3 ? 2 : 3)
  })

  it("does not read chapter bodies for unmatched locators or a fixed-layout publication", async () => {
    const fixtureCases = [
      { data: fixture(), locator: { href: "missing.xhtml" } },
      { data: fixture(false, true), locator: { spineIndex: 0 } }
    ]
    for (const { data, locator } of fixtureCases) {
      const session = await new BookParser().openSectionSession({ data })
      const read = vi.spyOn(session, "readSection")
      const onFallback = vi.fn()
      await expect(prepareTargetSectionWindow({ session, locator, isCurrent: () => true, onFallback })).resolves.toBeNull()
      expect(onFallback).toHaveBeenCalledWith("href" in locator ? "locator" : "fixed-layout")
      expect(read).not.toHaveBeenCalled()
    }
  })

  it("returns no partial window on failure and ignores a late result after cancellation", async () => {
    const session = await new BookParser().openSectionSession({ data: fixture(true) })
    const locator = { spineIndex: 1 }
    await expect(prepareTargetSectionWindow({ session, locator, isCurrent: () => true }))
      .rejects.toThrow("Resource not found: OPS/1.xhtml")

    let current = true
    const target = await session.readSection(1)
    let release!: (value: typeof target) => void
    const read = vi.spyOn(session, "readSection").mockReturnValueOnce(new Promise((resolve) => { release = resolve }))
    const pending = prepareTargetSectionWindow({ session, locator, isCurrent: () => current })
    current = false
    release(target)
    await expect(pending).resolves.toBeNull()
    expect(read.mock.calls).toEqual([[1]])
  })

  it("completes in spine order, reusing the window and yielding between chapter reads", async () => {
    const session = await new BookParser().openSectionSession({ data: fixture() })
    const window = await prepareTargetSectionWindow({ session, locator: { spineIndex: 2 }, isCurrent: () => true })
    const read = vi.spyOn(session.resources, "readText")
    let yields = 0
    const completed = await session.readAllInBackground({
      isCurrent: () => true,
      yieldToHost: async () => { yields += 1 }
    })
    expect(yields).toBe(4)
    expect(read.mock.calls).toEqual([["OPS/1.xhtml"], ["OPS/style.css"]])
    expect(completed?.book.sections[2]).toBe(window?.sections[1]?.section)
    expect(completed).toEqual(await session.readAll())
  })

  it("leaves image-only windows to complete-book cover inference", async () => {
    const session = await new BookParser().openSectionSession({ data: fixture(false, false, true) })
    const locator = { spineIndex: 0 }
    await expect(prepareTargetSectionWindow({ session, locator, isCurrent: () => true })).resolves.toBeNull()
    const image = await session.readSection(0)
    expect(image.section.presentationRole).toBe("image-page")
    const completed = await session.readAllInBackground({ isCurrent: () => true, yieldToHost: async () => {} })
    expect(completed?.book.sections[0]?.presentationRole).toBe("cover")
    expect(image.section.presentationRole).toBe("image-page")
  })

  it("does not return an incomplete book when a background chapter fails", async () => {
    const session = await new BookParser().openSectionSession({ data: fixture(true) })
    await expect(session.readAllInBackground({ isCurrent: () => true, yieldToHost: async () => {} }))
      .rejects.toThrow("Resource not found: OPS/1.xhtml")
  })

  it("stops background completion before reading another chapter when stale", async () => {
    const session = await new BookParser().openSectionSession({ data: fixture() })
    const read = vi.spyOn(session.resources, "readText")
    let current = true
    let yields = 0
    await expect(session.readAllInBackground({
      isCurrent: () => current,
      yieldToHost: async () => { if (++yields === 2) current = false }
    })).resolves.toBeNull()
    expect(read.mock.calls.map(([path]) => path)).toEqual(["OPS/1.xhtml", "OPS/style.css"])
  })
})
