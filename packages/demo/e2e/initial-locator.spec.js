import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { expect, test } from "@playwright/test"
import { fileURLToPath } from "node:url"

const coreSource = fileURLToPath(
  new URL("../../core/src/index.ts", import.meta.url)
).replaceAll("\\", "/")
const { zipSync, strToU8 } = createRequire(
  new URL("../../core/package.json", import.meta.url)
)("fflate")
const fixture = new URL(
  "../../../test-fixtures/books/minimal-book/book.epub",
  import.meta.url
)

test("the first paginated DOM render starts at the saved chapter and can turn back", async ({
  page
}) => {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_USE_BUILD),
    "imports the Core source from the Vite dev server"
  )
  await page.goto("/")
  const result = await page.evaluate(
    async ({ moduleUrl, bytes }) => {
      const { EpubReader } = await import(moduleUrl)
      const container = document.createElement("div")
      container.style.cssText =
        "width: 500px; height: 700px; position: relative; overflow: hidden"
      document.body.appendChild(container)
      const reader = new EpubReader({
        container,
        mode: "paginated",
        renderStrategy: "dom"
      })
      try {
        const book = await reader.open(new Uint8Array(bytes), {
          initialLocator: { spineIndex: 1 }
        })
        const chapter = {
          first: book.sections[0].id,
          target: book.sections[1].id
        }
        await reader.render()
        const firstPaintSection =
          container.querySelector(".epub-dom-section")?.dataset.sectionId
        const initialText = container.textContent
        await reader.prev()
        const previousSection =
          container.querySelector(".epub-dom-section")?.dataset.sectionId
        return { chapter, firstPaintSection, initialText, previousSection }
      } finally {
        reader.destroy()
        container.remove()
      }
    },
    { moduleUrl: `/@fs/${coreSource}`, bytes: [...(await readFile(fixture))] }
  )

  expect(result.firstPaintSection).toBe(result.chapter.target)
  expect(result.initialText).toContain("Chapter Two")
  expect(result.previousSection).toBe(result.chapter.first)
})

function multiChapterBook(longTarget = false, css = "") {
  const ids = Array.from({ length: 7 }, (_, i) => `chapter-${i}`)
  const files = {
    "META-INF/container.xml": strToU8(
      '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'
    ),
    "OPS/book.opf": strToU8(`<package>
      <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Pagination fixture</dc:title></metadata>
      <manifest>
        ${css ? '<item id="style" href="book.css" media-type="text/css"/><item id="paper" href="paper.png" media-type="image/png"/>' : ""}
        ${ids.map((id) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`).join("")}
      </manifest>
      <spine>${ids.map((id) => `<itemref idref="${id}"/>`).join("")}</spine></package>`)
  }
  if (css) {
    files["OPS/book.css"] = strToU8(css)
    files["OPS/paper.png"] = new Uint8Array(Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64"
    ))
  }
  const head = css ? '<head><link rel="stylesheet" href="book.css"/></head>' : ""
  for (const id of ids) {
    const paragraphs =
      longTarget && id === "chapter-3"
        ? Array.from(
            { length: 32 },
            (_, i) =>
              `<p id="p-${i}">Paragraph ${i}. ${"Some chapter text. ".repeat(10)}</p>`
          ).join("")
        : "<p>Chapter body.</p>"
    files[`OPS/${id}.xhtml`] = strToU8(
      `<html xmlns="http://www.w3.org/1999/xhtml">${head}<body><h1>${id}</h1>${paragraphs}</body></html>`
    )
  }
  return [...zipSync(files)]
}

test("prepares the saved chapter window before parsing unrelated XHTML in a browser", async ({
  page
}) => {
  test.skip(Boolean(process.env.PLAYWRIGHT_USE_BUILD), "imports Core source")
  await page.goto("/")
  const result = await page.evaluate(
    async ({ moduleUrl, bytes }) => {
      const { BookParser, restoreLocatorWithDiagnostics } = await import(
        moduleUrl
      )
      const { prepareTargetSectionWindow } = await import(
        new URL(
          "./runtime/target-section-window.ts",
          new URL(moduleUrl, location.href)
        ).href
      )
      const session = await new BookParser().openSectionSession({
        data: new Uint8Array(bytes)
      })
      const readText = session.resources.readText.bind(session.resources)
      const bodyReads = []
      session.resources.readText = (path) => {
        if (path.endsWith(".xhtml")) bodyReads.push(path)
        return readText(path)
      }
      const saved = { href: "OPS/chapter-3.xhtml", spineIndex: 0 }
      const target = await prepareTargetSectionWindow({
        session,
        locator: saved,
        isCurrent: () => true
      })
      const initialReads = [...bodyReads]
      const completed = await session.readAllInBackground({
        isCurrent: () => true,
        yieldToHost: () => new Promise((resolve) => setTimeout(resolve, 0))
      })
      return {
        initialReads,
        bodyReads,
        initialIndex: target.locator.spineIndex,
        sameLocator:
          JSON.stringify(target.locator) ===
          JSON.stringify(
            restoreLocatorWithDiagnostics({
              book: completed.book,
              locator: saved
            }).locator
          ),
        sameSection: target.sections[1].section === completed.book.sections[3]
      }
    },
    { moduleUrl: `/@fs/${coreSource}`, bytes: multiChapterBook() }
  )
  expect(result.initialReads).toEqual([
    "OPS/chapter-3.xhtml",
    "OPS/chapter-2.xhtml",
    "OPS/chapter-4.xhtml"
  ])
  expect(result.bodyReads).toHaveLength(7)
  expect(result.initialIndex).toBe(3)
  expect(result.sameLocator).toBe(true)
  expect(result.sameSection).toBe(true)
})

test("mounts and turns the saved DOM window before the complete book is available", async ({
  page
}) => {
  test.skip(Boolean(process.env.PLAYWRIGHT_USE_BUILD), "imports Core source")
  await page.goto("/")
  const result = await page.evaluate(
    async ({ moduleUrl, bytes }) => {
      const { EpubReader, BookParser, DEFAULT_THEME, DEFAULT_TYPOGRAPHY } =
        await import(moduleUrl)
      const internal = (file) =>
        import(
          new URL(`./runtime/${file}.ts`, new URL(moduleUrl, location.href))
            .href
        )
      const { prepareTargetSectionWindow } = await internal(
        "target-section-window"
      )
      const { mountTargetWindowDomView } = await internal(
        "target-window-dom-view"
      )
      const { createDeferredChapterRenderInput } = await internal(
        "chapter-render-input"
      )
      const { createDomChapterRenderInput } = await internal(
        "dom-render-input-factory"
      )
      const input = new Uint8Array(bytes)
      const session = await new BookParser().openSectionSession({ data: input })
      const target = await prepareTargetSectionWindow({
        session,
        locator: { spineIndex: 3, anchorId: "p-15" },
        isCurrent: () => true
      })
      const container = document.createElement("div")
      container.style.cssText =
        "width: 500px; height: 420px; position: relative; overflow: hidden"
      document.body.appendChild(container)
      let current = true
      const options = {
        container,
        window: target,
        getPageHeight: () => container.clientHeight,
        isCurrent: () => current,
        createRenderInput: ({ section, content }) =>
          createDomChapterRenderInput({
            book: null,
            section,
            input: createDeferredChapterRenderInput(content),
            theme: DEFAULT_THEME,
            typography: DEFAULT_TYPOGRAPHY,
            fontFamily: DEFAULT_TYPOGRAPHY.fontFamily,
            publisherStyles: "disabled",
            resolveDomResourceUrl: () => ""
          })
      }
      const placeholder = document.createElement("p")
      container.appendChild(placeholder)
      const rejected =
        mountTargetWindowDomView({
          ...options,
          createRenderInput: (chapter) => ({
            ...options.createRenderInput(chapter),
            nodes: []
          })
        }) === null && container.firstChild === placeholder
      const view = mountTargetWindowDomView(options)
      const displayed = () => ({
        href: container.querySelector(".epub-dom-section")?.dataset.sectionHref,
        page: Number(
          container.querySelector("[data-page-viewport]")?.dataset
            .pageNumberInSection
        )
      })
      const first = displayed()
      const turn = view.turn(1)
      const second = displayed()
      const back = view.turn(-1)
      const backPage = displayed()
      for (let i = 0; i < 100 && view.getLocator().spineIndex === 3; i++)
        view.turn(-1)
      const previous = displayed()
      const boundary = view.turn(-1)
      const handoffLocator = view.getLocator()
      container.style.width = "480px"
      const resized = view.turn(1)
      container.style.width = "500px"
      current = false
      const stale = view.turn(1)
      view.dispose()
      const disposed = container.childNodes.length === 0
      const reader = new EpubReader({
        container,
        mode: "paginated",
        renderStrategy: "dom"
      })
      try {
        await reader.open(input, { initialLocator: handoffLocator })
        await reader.render()
        const handoffIndex = reader.getCurrentLocation().spineIndex
        const handoff = displayed()
        await reader.open(input, {
          initialLocator: { spineIndex: 3, anchorId: "p-15" }
        })
        await reader.render()
        const fullFirst = displayed()
        return {
          rejected,
          first,
          fullFirst,
          turn,
          second,
          back,
          backPage,
          previous,
          boundary,
          resized,
          stale,
          disposed,
          handoffIndex,
          handoff
        }
      } finally {
        reader.destroy()
        container.remove()
      }
    },
    { moduleUrl: `/@fs/${coreSource}`, bytes: multiChapterBook(true) }
  )
  expect(result.rejected).toBe(true)
  expect(result.first.page).toBeGreaterThan(1)
  expect(result.first).toEqual(result.fullFirst)
  expect(result.turn).toBe("moved")
  expect(result.second.page).toBe(result.first.page + 1)
  expect(result.back).toBe("moved")
  expect(result.backPage).toEqual(result.first)
  expect(result.previous.page).toBe(1)
  expect(result.boundary).toBe("handoff")
  expect(result.resized).toBe("handoff")
  expect(result.stale).toBe("handoff")
  expect(result.disposed).toBe(true)
  expect(result.handoffIndex).toBe(2)
  expect(result.handoff).toEqual(result.previous)
})

test("missing CSS background cannot request a host URL or block text preview", async ({ page }) => {
  test.skip(Boolean(process.env.PLAYWRIGHT_USE_BUILD), "imports Core source")
  await page.goto("/")
  const result = await page.evaluate(async ({ moduleUrl, bytes }) => {
    const { EpubReader } = await import(moduleUrl)
    const container = document.createElement("div")
    container.style.cssText = "width:500px;height:420px"
    document.body.appendChild(container)
    const reader = new EpubReader({ container, mode: "paginated", renderStrategy: "dom" })
    const signals = []
    try {
      const book = await reader.open(new Uint8Array(bytes), {
        initialLocator: { spineIndex: 3 },
        onTargetWindowReady: () => signals.push(getComputedStyle(container.querySelector("p")).backgroundImage),
        onTargetWindowFallback: (reason) => signals.push(reason)
      })
      return [book.sections.length, ...signals]
    } finally {
      reader.destroy()
      container.remove()
    }
  }, { moduleUrl: `/@fs/${coreSource}`, bytes: multiChapterBook(true, "p{background:url(missing.png)}") })
  expect(result).toEqual([7, 'url("data:,")'])
})

for (const outcome of ["complete", "destroy", "failure", "replace"]) {
  test(`Core preview open: ${outcome}`, async ({ page }) => {
    test.skip(Boolean(process.env.PLAYWRIGHT_USE_BUILD), "imports Core source")
    await page.goto("/")
    const result = await page.evaluate(
      async ({ moduleUrl, bytes, outcome }) => {
        const { EpubReader, BookParser } = await import(moduleUrl)
        const original = BookParser.prototype.openSectionSession
        let unblock
        const blocked = new Promise((resolve) => {
          unblock = resolve
        })
        BookParser.prototype.openSectionSession = async function (input) {
          const session = await original.call(this, input)
          const read = session.readAllInBackground
          session.readAllInBackground = async (options) => {
            await blocked
            if (outcome === "failure") throw new Error("body read failed")
            return read(options)
          }
          return session
        }
        const input = new Uint8Array(bytes)
        const container = document.createElement("div")
        container.style.cssText =
          "width:500px;height:420px;position:relative;overflow:hidden"
        document.body.appendChild(container)
        const reader = new EpubReader({
          container,
          mode: "paginated",
          renderStrategy: "dom"
        })
        let opened = 0
        reader.on("opened", () => {
          opened++
        })
        try {
          let ready
          const previewReady = new Promise((resolve) => {
            ready = resolve
          })
          const pending = reader.open(input, {
            initialLocator: { spineIndex: 3, anchorId: "p-15" },
            deferGlobalPagination: true,
            onTargetWindowReady: ready
          })
          const completion = pending.then(
            (book) => book.sections.length,
            (error) => error.name
          )
          const preview = await Promise.race([
            previewReady,
            completion.then(() => {
              throw new Error("No preview")
            })
          ])
          const currentPage = () =>
            Number(
              container.querySelector("[data-page-viewport]")?.dataset
                .pageNumberInSection
            )
          const first = currentPage()
          const background = getComputedStyle(container.querySelector("p")).backgroundImage
          const previewUrl = background.match(/blob:[^"]+/)?.[0]
          if (!previewUrl) throw new Error("Missing local preview image")
          await fetch(previewUrl)
          const target = container.cloneNode(false)
          target.removeAttribute("id")
          target.style.position = "absolute"
          target.style.width = container.clientWidth + "px"
          target.style.height = container.clientHeight + "px"
          container.after(target)
          const neighbor = preview.renderAdjacentPage(target, 1)
          const adjacent = Number(target.querySelector("[data-page-viewport]")?.dataset.pageNumberInSection)
          const unchanged = first === currentPage() && !preview.renderAdjacentPage(container, 1)
          target.remove()
          const turn = preview.turn(1)
          const turned = currentPage()
          const visibleOffset = () =>
            container.querySelector(".epub-dom-section")?.style.transform
          const turnedOffset = visibleOffset()
          const noPublication = opened === 0 && reader.getBook() === null
          let replacement
          if (outcome === "destroy") reader.destroy()
          if (outcome === "replace")
            replacement = reader.open(input, {
              initialLocator: { spineIndex: 5 }
            })
          unblock()
          const status = await completion
          if (replacement) await replacement
          if (reader.getBook()) await reader.render()
          const revoked = await fetch(previewUrl).then(() => false, () => true)
          return {
            revoked,
            neighbor, adjacent, unchanged,
            first,
            turn,
            turned,
            noPublication,
            status,
            opened,
            renderedOffset: visibleOffset(),
            turnedOffset,
            lateTurn: preview.turn(-1),
            finalIndex: reader.getCurrentLocation()?.spineIndex,
            cleared: container.childNodes.length === 0
          }
        } finally {
          unblock()
          BookParser.prototype.openSectionSession = original
          reader.destroy()
          container.remove()
        }
      },
      {
        moduleUrl: `/@fs/${coreSource}`,
        bytes: multiChapterBook(true, "@font-face{font-family:unused;src:url(missing.woff)} p{background-image:url(paper.png)}"),
        outcome
      }
    )
    expect(result.noPublication).toBe(true)
    expect(result.revoked).toBe(true)
    expect(result.neighbor && result.unchanged).toBe(true)
    expect(result.adjacent).toBe(result.turned)
    expect(result.turn).toBe("moved")
    expect(result.turned).toBe(result.first + 1)
    expect(result.lateTurn).toBe("handoff")
    if (outcome === "complete") {
      expect(result.status).toBe(7)
      expect(result.opened).toBe(1)
      expect(result.finalIndex).toBe(3)
      expect(result.turnedOffset).toMatch(/^translateY\(-[1-9]/)
      expect(result.renderedOffset).toBe(result.turnedOffset)
    } else if (outcome === "replace") {
      expect(result.status).toBe("ReaderOperationCancelledError")
      expect(result.opened).toBe(1)
      expect(result.finalIndex).toBe(5)
    } else {
      expect(result.status).toBe(
        outcome === "failure" ? "Error" : "ReaderOperationCancelledError"
      )
      expect(result.opened).toBe(0)
      expect(result.cleared).toBe(true)
    }
  })
}

for (const scenario of [
  "publish",
  "rolling",
  "destroy",
  "failure",
  "typography",
  "resize"
]) {
  test(`deferred pagination: ${scenario}`, async ({ page }) => {
    test.skip(Boolean(process.env.PLAYWRIGHT_USE_BUILD), "imports Core source")
    await page.goto("/")
    const result = await page.evaluate(
      async ({ moduleUrl, bytes, scenario }) => {
        const { EpubReader } = await import(moduleUrl)
        const container = document.createElement("div")
        container.style.cssText =
          "width: 500px; height: 700px; position: relative; overflow: hidden"
        document.body.appendChild(container)
        const reader = new EpubReader({
          container,
          mode: "paginated",
          renderStrategy: "dom"
        })
        const calls = []
        let shouldFail = scenario === "failure"
        const original = reader.layoutEngine.layout.bind(reader.layoutEngine)
        reader.layoutEngine.layout = (input, mode) => {
          calls.push(input.spineIndex)
          if (shouldFail && input.spineIndex === 0)
            throw new Error("background chapter unavailable")
          return original(input, mode)
        }
        let events = 0
        const completed = new Promise((resolve) =>
          reader.on("globalPaginationReady", () => {
            events++
            resolve()
          })
        )
        const timerTick = () => new Promise((resolve) => setTimeout(resolve, 0))
        try {
          const book = await reader.open(new Uint8Array(bytes), {
            initialLocator: { spineIndex: 3 },
            deferGlobalPagination: true
          })
          await reader.render()
          const first = {
            pending: !reader.isGlobalPaginationReady(),
            text: container.textContent,
            calls: [...new Set(calls)]
          }
          const target = container.cloneNode(false)
          container.after(target)
          const locator = JSON.stringify(reader.getCurrentLocation())
          if (!reader.renderAdjacentPage(target, -1) || !target.textContent.includes("chapter-2") ||
              !reader.renderAdjacentPage(target, 1) || !target.textContent.includes("chapter-4") ||
              reader.renderAdjacentPage(container, 1) || reader.isGlobalPaginationReady() ||
              JSON.stringify(reader.getCurrentLocation()) !== locator || first.text !== container.textContent)
            throw new Error("Adjacent preview must use the local pages without relocating")
          target.remove()
          await reader.prev()
          const afterTurn = reader.getCurrentLocation()
          const turn = {
            pending: !reader.isGlobalPaginationReady(),
            text: container.textContent,
            calls: [...new Set(calls)]
          }
          if (scenario === "rolling") {
            await reader.prev()
            const movedBack = reader.getCurrentLocation().spineIndex
            await reader.prev()
            const reachedFirst = reader.getCurrentLocation().spineIndex
            await reader.next()
            await reader.next()
            return {
              first,
              turn,
              movedBack,
              reachedFirst,
              movedForward: reader.getCurrentLocation().spineIndex,
              pending: !reader.isGlobalPaginationReady(),
              extraLayouts: [...new Set(calls)]
            }
          }
          if (scenario === "destroy") {
            reader.destroy()
            const before = calls.length
            await timerTick()
            return {
              first,
              turn,
              countUnchanged: calls.length === before,
              events
            }
          }
          if (scenario === "typography" || scenario === "resize") {
            if (scenario === "typography")
              await reader.setTypography({ fontSize: 21 })
            else {
              container.style.width = "420px"
              await reader.render()
            }
            await timerTick()
            return {
              first,
              turn,
              events,
              globallyReady: reader.isGlobalPaginationReady(),
              sameChapter:
                reader.getCurrentLocation().spineIndex === afterTurn.spineIndex
            }
          }
          if (scenario === "failure") {
            await timerTick()
            const stillPending = !reader.isGlobalPaginationReady()
            shouldFail = false
            await reader.goToPage(1)
            return {
              first,
              turn,
              stillPending,
              globallyReady: reader.isGlobalPaginationReady(),
              jumpedToStart: reader.getCurrentLocation().spineIndex === 0
            }
          }
          const rendered = container.querySelector(".epub-dom-section")
          await completed
          return {
            first,
            turn,
            events,
            bookCount: book.sections.length,
            sameLocator:
              JSON.stringify(afterTurn) ===
              JSON.stringify(reader.getCurrentLocation()),
            sameDom: rendered === container.querySelector(".epub-dom-section"),
            pagination: reader.getPaginationInfo()
          }
        } finally {
          reader.destroy()
          container.remove()
        }
      },
      { moduleUrl: `/@fs/${coreSource}`, bytes: multiChapterBook(), scenario }
    )

    expect(result.first.pending).toBe(true)
    expect(result.first.text).toContain("chapter-3")
    expect(result.first.calls.sort()).toEqual([2, 3, 4])
    expect(result.turn.pending).toBe(true)
    expect(result.turn.text).toContain("chapter-2")
    expect(result.turn.calls.sort()).toEqual([2, 3, 4])
    if (scenario === "publish") {
      expect(result.events).toBe(1)
      expect(result.bookCount).toBe(7)
      expect(result.sameLocator).toBe(true)
      expect(result.sameDom).toBe(true)
      expect(result.pagination).toEqual({ currentPage: 3, totalPages: 7 })
    } else if (scenario === "rolling") {
      expect(result.movedBack).toBe(1)
      expect(result.reachedFirst).toBe(0)
      expect(result.movedForward).toBe(2)
      expect(result.pending).toBe(true)
      expect(result.extraLayouts.sort()).toEqual([0, 1, 2, 3, 4])
    } else if (scenario === "destroy") {
      expect(result.countUnchanged).toBe(true)
      expect(result.events).toBe(0)
    } else if (scenario === "failure") {
      expect(result.stillPending).toBe(true)
      expect(result.globallyReady).toBe(true)
      expect(result.jumpedToStart).toBe(true)
    } else {
      expect(result.events).toBe(scenario === "resize" ? 1 : 0)
      expect(result.globallyReady).toBe(true)
      expect(result.sameChapter).toBe(true)
    }
  })
}
