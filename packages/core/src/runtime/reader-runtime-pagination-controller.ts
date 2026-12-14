import { type LayoutResult } from "../layout/layout-engine"
import type { Locator, SectionDocument } from "../model/types"
import {
  buildPaginatedPages,
  buildPaginatedPagesInBackground,
  type ReaderPage
} from "./paginated-render-plan"
import {
  createLocatorForPage as createPaginatedPageLocator,
  findCurrentPageForSection as findPaginatedCurrentPageForSection,
  findPageByNumber as findPaginatedPageByNumber,
  findPageForLocator as findPaginatedPageForLocator,
  getVisiblePaginatedSpreads as getReaderVisiblePaginatedSpreads,
  resolveCurrentPageNumberFromSection,
  resolveCurrentPaginatedSpread as resolveReaderCurrentPaginatedSpread,
  resolveDisplayPageNumberToLeafPage as resolveReaderDisplayPageNumberToLeafPage,
  resolvePaginatedSpread as resolveReaderPaginatedSpread,
  resolveProgressForCurrentLocator,
  resolveRenderedPage as resolveReaderRenderedPage,
  resolveSpreadNavigationTarget as resolveReaderSpreadNavigationTarget,
  type PaginatedSpread
} from "./reader-pagination"
import type { ReaderRuntimeHost } from "./reader-runtime-controller"
type PageWindow = {
  start: number
  end: number
  width: number
  height: number
  pageHeight: number
}

export class ReaderRuntimePaginationController {
  private deferred = false
  private window: PageWindow | null = null
  private background: object | null = null
  private backgroundFailed = false

  constructor(private readonly reader: ReaderRuntimeHost) {}

  reset(deferred = false): void {
    this.deferred = deferred
    this.window = null
    this.background = null
    this.backgroundFailed = false
  }

  isGlobalPaginationReady(): boolean {
    return this.reader.mode !== "paginated" || !this.deferred
  }

  invalidateWindow(): void {
    this.background = null
    this.backgroundFailed = true
  }

  ensureGlobalPages(): void {
    if (!this.deferred || this.reader.mode !== "paginated") return
    const current = this.findPageByNumber(this.reader.currentPageNumber)
    const { width, height } = this.reader.getPaginationMeasurement()
    const plan = this.buildFullPlan(width, height)
    const page = (current?.spineIndex === this.reader.currentSectionIndex
      ? this.findMatchingLeaf(current, plan.pages)
      : undefined) ?? (this.reader.locator
        ? findPaginatedPageForLocator(plan.pages, this.reader.locator)
        : null)
    this.publishGlobalPlan(plan, page?.pageNumber)
  }

  prepareTurn(direction: -1 | 1): void {
    const window = this.window
    const index = this.reader.currentSectionIndex
    if (!window || !this.reader.book || !this.deferred) return
    if ((direction < 0 && index === window.start && index > 0) ||
        (direction > 0 && index === window.end - 1 && index + 1 < this.reader.book.sections.length)) {
      this.buildWindow()
    }
  }

  private buildWindow(sectionLayout?: LayoutResult): void {
    const book = this.reader.book
    if (!book) return
    const index = this.reader.currentSectionIndex
    const { width, height } = this.reader.getPaginationMeasurement()
    const window: PageWindow = {
      start: Math.max(0, index - 1),
      end: Math.min(book.sections.length, index + 2),
      width,
      height,
      pageHeight: this.reader.getPageHeight()
    }
    const current = this.findPageByNumber(this.reader.currentPageNumber)
    const sections = book.sections.slice(window.start, window.end)
      .map((section) => this.reader.getSectionForRender(section))
    const localPlan = buildPaginatedPages({
      sections,
      firstSpineIndex: window.start,
      currentSectionIndex: index,
      sectionLayout,
      pageHeight: window.pageHeight,
      getSectionLayout: (section, spineIndex) => this.layoutSection(section, spineIndex, width, height)
    })
    const plan = this.applyMeasuredDomPagination({
      pages: localPlan.pages,
      sectionEstimatedHeights: Array<number>(window.start).concat(localPlan.sectionEstimatedHeights)
    }, window)
    this.window = window
    this.reader.pages = plan.pages
    this.reader.sectionEstimatedHeights = plan.sectionEstimatedHeights
    if (current?.spineIndex === index) {
      const page = this.findMatchingLeaf(current, plan.pages)
      if (page) this.reader.currentPageNumber = page.pageNumber
    }
    this.startBackground()
  }

  private startBackground(): void {
    const book = this.reader.book
    const window = this.window
    if (!book || !window || this.background || this.backgroundFailed) return
    const job = {}
    const publication = this.reader.operationSession.capturePublication()
    this.background = job
    const isCurrent = () => {
      if (this.background !== job || this.reader.book !== book ||
          !this.reader.operationSession.isCurrentPublication(publication) ||
          this.reader.mode !== "paginated") return false
      const size = this.reader.getPaginationMeasurement()
      return Math.abs(size.width - window.width) < 1 &&
        Math.abs(size.height - window.height) < 1
    }
    void buildPaginatedPagesInBackground({
      sections: book.sections,
      currentSectionIndex: -1,
      sectionLayout: undefined,
      pageHeight: window.pageHeight,
      getSectionLayout: (section, index) => this.layoutSection(
        this.reader.getSectionForRender(section), index, window.width, window.height
      )
    }, {
      yieldToHost: () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
      isCurrent
    }).then((plan) => {
      if (!plan || !isCurrent()) return
      const measured = this.applyMeasuredDomPagination(plan)
      const current = this.findPageByNumber(this.reader.currentPageNumber)
      const page = current?.spineIndex === this.reader.currentSectionIndex
        ? this.findMatchingLeaf(current, measured.pages)
        : null
      if (!page) {
        this.backgroundFailed = true
        return
      }
      this.publishGlobalPlan(measured, page.pageNumber)
    }).catch(() => {
      if (this.background === job) this.backgroundFailed = true
    }).finally(() => {
      if (this.background === job) this.background = null
    })
  }

  private findMatchingLeaf(current: ReaderPage, pages: ReaderPage[]): ReaderPage | undefined {
    return pages.find((page) => page.spineIndex === current.spineIndex &&
      page.pageNumberInSection === current.pageNumberInSection)
  }

  private publishGlobalPlan(plan: ReturnType<typeof buildPaginatedPages>, pageNumber?: number): void {
    this.reader.sectionEstimatedHeights = plan.sectionEstimatedHeights
    this.reader.pages = plan.pages
    if (pageNumber !== undefined) this.reader.currentPageNumber = pageNumber
    this.reset()
    const publication = this.reader.operationSession.capturePublication()
    queueMicrotask(() => {
      if (this.reader.operationSession.isCurrentPublication(publication)) {
        this.reader.events.emit("globalPaginationReady", {})
      }
    })
  }

  private layoutSection(
    section: SectionDocument,
    index: number,
    width: number,
    height: number
  ): LayoutResult {
    return this.reader.layoutEngine.layout({
      section,
      spineIndex: index,
      viewportWidth: width,
      viewportHeight: height,
      typography: this.reader.typography,
      fontFamily: this.reader.getFontFamily(),
      resolveImageIntrinsicSize: (src) => this.reader.resolveImageIntrinsicSizeForLayout(src)
    }, "paginated")
  }

  ensurePages(sectionLayout?: LayoutResult): void {
    if (!this.reader.book || !this.reader.options.container) {
      this.reader.pages = []
      return
    }

    const { width: targetWidth, height: targetHeight } =
      this.reader.getPaginationMeasurement()
    if (this.deferred && this.reader.mode === "paginated") {
      const window = this.window
      if (!window || (this.reader.pages.length > 0 &&
          Math.abs(window.width - targetWidth) < 1 && Math.abs(window.height - targetHeight) < 1)) {
        const index = this.reader.currentSectionIndex
        if (!window || index < window.start || index >= window.end) {
          this.buildWindow(sectionLayout)
        }
        return
      }
      // Layout invalidation falls back to the normal full rebuild.
      this.publishGlobalPlan(this.buildFullPlan(targetWidth, targetHeight, sectionLayout))
      return
    }
    if (
      this.reader.pages.length > 0 &&
      sectionLayout === undefined &&
      Math.abs(this.reader.lastMeasuredWidth - targetWidth) < 1 &&
      Math.abs(this.reader.lastMeasuredHeight - targetHeight) < 1
    ) {
      return
    }

    const plan = this.buildFullPlan(targetWidth, targetHeight, sectionLayout)
    this.reader.sectionEstimatedHeights = plan.sectionEstimatedHeights
    this.reader.pages = plan.pages
  }

  private buildFullPlan(targetWidth: number, targetHeight: number, sectionLayout?: LayoutResult) {
    const plan = buildPaginatedPages({
      sections: this.reader.getSectionsForRender(),
      currentSectionIndex: this.reader.currentSectionIndex,
      sectionLayout,
      pageHeight: this.reader.getPageHeight(),
      getSectionLayout: (section, index) =>
        this.layoutSection(section, index, targetWidth, targetHeight)
    })

    return this.applyMeasuredDomPagination(plan)
  }

  applyMeasuredDomPagination(plan: {
    pages: ReaderPage[]
    sectionEstimatedHeights: number[]
  }, window?: PageWindow): {
    pages: ReaderPage[]
    sectionEstimatedHeights: number[]
  } {
    if (
      !this.reader.book ||
      this.reader.measuredDomPaginationBySectionId.size === 0 ||
      this.reader.mode !== "paginated"
    ) {
      return plan
    }

    const { width, height } = this.reader.getPaginationMeasurement()
    const sections = this.reader.book.sections
    const sectionEstimatedHeights = [...plan.sectionEstimatedHeights]
    const nextPages: ReaderPage[] = []
    const pagesBySection = new Map<number, ReaderPage[]>()
    for (const page of plan.pages) {
      const pages = pagesBySection.get(page.spineIndex)
      if (pages) pages.push(page)
      else pagesBySection.set(page.spineIndex, [page])
    }

    for (let index = window?.start ?? 0; index < (window?.end ?? sections.length); index += 1) {
      const section = sections[index]
      if (!section) {
        continue
      }

      const cached = this.reader.measuredDomPaginationBySectionId.get(
        section.id
      )
      const canUseCached =
        cached &&
        Math.abs(cached.width - width) < 1 &&
        Math.abs(cached.height - height) < 1
      const sourcePages = canUseCached
        ? cached.pages
        : (pagesBySection.get(index) ?? [])
      const totalPagesInSection = Math.max(1, sourcePages.length)

      if (canUseCached) {
        sectionEstimatedHeights[index] = cached.sectionEstimatedHeight
      }

      for (let pageIndex = 0; pageIndex < sourcePages.length; pageIndex += 1) {
        const page = sourcePages[pageIndex]!
        nextPages.push({
          ...page,
          pageNumber: nextPages.length + 1,
          pageNumberInSection: pageIndex + 1,
          totalPagesInSection,
          spineIndex: index,
          sectionId: section.id,
          sectionHref: section.href
        })
      }
    }

    return {
      pages: nextPages,
      sectionEstimatedHeights
    }
  }

  getPageHeight(): number {
    return this.reader.getContainerInnerDimensions().height
  }

  findCurrentPageForSection(sectionId: string): ReaderPage | null {
    return findPaginatedCurrentPageForSection({
      pages: this.reader.pages,
      currentPageNumber: this.reader.currentPageNumber,
      sectionId
    })
  }

  findPageForLocator(locator: Locator): ReaderPage | null {
    return findPaginatedPageForLocator(this.reader.pages, locator)
  }

  resolveRenderedPage(sectionId: string): ReaderPage | null {
    return resolveReaderRenderedPage({
      pages: this.reader.pages,
      sectionId,
      currentPageNumber: this.reader.currentPageNumber,
      pendingModeSwitchLocator: this.reader.pendingModeSwitchLocator,
      locator: this.reader.locator
    })
  }

  findPageByNumber(pageNumber: number): ReaderPage | null {
    return findPaginatedPageByNumber(this.reader.pages, pageNumber)
  }

  resolvePaginatedSpread(page: ReaderPage | null): PaginatedSpread | null {
    return resolveReaderPaginatedSpread({
      page,
      book: this.reader.book,
      pages: this.reader.pages,
      resolveReadingSpreadContextForSectionIndex: (spineIndex) =>
        this.reader.resolveReadingSpreadContextForSectionIndex(spineIndex)
    })
  }

  resolveCurrentPaginatedSpread(): PaginatedSpread | null {
    return resolveReaderCurrentPaginatedSpread({
      mode: this.reader.mode,
      currentPageNumber: this.reader.currentPageNumber,
      book: this.reader.book,
      pages: this.reader.pages,
      resolveReadingSpreadContextForSectionIndex: (spineIndex) =>
        this.reader.resolveReadingSpreadContextForSectionIndex(spineIndex)
    })
  }

  getVisiblePaginatedSpreads(): PaginatedSpread[] {
    return getReaderVisiblePaginatedSpreads({
      mode: this.reader.mode,
      book: this.reader.book,
      pages: this.reader.pages,
      resolveReadingSpreadContextForSectionIndex: (spineIndex) =>
        this.reader.resolveReadingSpreadContextForSectionIndex(spineIndex)
    })
  }

  resolveDisplayPageNumberToLeafPage(pageNumber: number): number | null {
    return resolveReaderDisplayPageNumberToLeafPage({
      pageNumber,
      mode: this.reader.mode,
      book: this.reader.book,
      pages: this.reader.pages,
      resolveReadingSpreadContextForSectionIndex: (spineIndex) =>
        this.reader.resolveReadingSpreadContextForSectionIndex(spineIndex)
    })
  }

  resolveSpreadNavigationTarget(action: "previous" | "next"): number | null {
    return resolveReaderSpreadNavigationTarget({
      action,
      mode: this.reader.mode,
      currentPageNumber: this.reader.currentPageNumber,
      book: this.reader.book,
      pages: this.reader.pages,
      resolveReadingSpreadContextForSectionIndex: (spineIndex) =>
        this.reader.resolveReadingSpreadContextForSectionIndex(spineIndex)
    })
  }

  syncCurrentPageFromSection(): void {
    this.reader.currentPageNumber = resolveCurrentPageNumberFromSection({
      mode: this.reader.mode,
      currentSectionIndex: this.reader.currentSectionIndex,
      locator: this.reader.locator,
      pages: this.reader.pages
    })
  }

  createLocatorForPage(page: ReaderPage): Locator {
    return createPaginatedPageLocator(page)
  }

  getProgressForCurrentLocator(): number {
    return resolveProgressForCurrentLocator({
      locator: this.reader.locator,
      mode: this.reader.mode,
      currentSectionIndex: this.reader.currentSectionIndex,
      pages: this.reader.pages
    })
  }
}
