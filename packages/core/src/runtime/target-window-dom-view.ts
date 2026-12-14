import type { Locator } from "../model/types"
import { InMemoryResourceContainer, type ResourceContainer } from "../container/resource-container"
import { getMimeTypeFromPath } from "../container/resource-mime"
import { SANITIZED_EMBEDDED_RESOURCE_URL } from "./external-boundary"
import type { ParsedSection } from "../parser/book-parser"
import {
  DomChapterRenderer,
  serializeDomPageViewportAttributes,
  type DomChapterRenderInput
} from "../renderer/dom-chapter-renderer"
import type { ReaderPage } from "./paginated-render-plan"
import { ReaderDomPaginationService } from "./reader-dom-pagination-service"
import { createLocatorForPage } from "./reader-pagination"
import { annotateDomSectionWithBlockIds } from "./reader-runtime-helpers"
import type { TargetSectionWindow } from "./target-section-window"

type MountedSection = {
  root: HTMLElement
  element: HTMLElement
  pages: ReaderPage[]
  page: ReaderPage
  locator: Locator
  loadImages: (copy?: HTMLElement) => HTMLImageElement[]
  remeasure?: () => MountedSection | null
}

type TargetWindowDomViewOptions = {
  container: HTMLElement
  window: TargetSectionWindow
  getPageHeight: () => number
  resources?: ResourceContainer
  createRenderInput: (chapter: ParsedSection, resolve: (path: string) => string) => DomChapterRenderInput
  isCurrent: () => boolean
}

// Private view for the pre-publication interval. It owns only its DOM subtree;
// the host owns preferences, resource lifetimes, and full-reader handoff.
export function mountTargetWindowDomView(options: TargetWindowDomViewOptions) {
  const { container, window, isCurrent } = options
  const renderer = new DomChapterRenderer()
  const pagination = new ReaderDomPaginationService()
  const urls = new Map<string, string>()
  function resolve(path: string): string {
    const existing = urls.get(path)
    if (existing) return existing
    const resources = options.resources
    if (!(resources instanceof InMemoryResourceContainer)) throw new TargetResourceError()
    if (!resources.exists(path)) return SANITIZED_EMBEDDED_RESOURCE_URL
    const type = getMimeTypeFromPath(path) ?? "application/octet-stream"
    const bytes = new Uint8Array(resources.readCachedBinary(path))
    const url = URL.createObjectURL(new Blob([bytes], { type }))
    urls.set(path, url)
    return url
  }
  function release(): void {
    for (const url of urls.values()) URL.revokeObjectURL(url)
    urls.clear()
  }
  const pageHeight = options.getPageHeight()
  const width = container.clientWidth
  if (
    !isCurrent() ||
    !container.isConnected ||
    !(width > 0) ||
    !(pageHeight > 0)
  ) {
    return null
  }

  function canMeasure() {
    return (
      isCurrent() &&
      container.isConnected &&
      container.clientWidth === width &&
      options.getPageHeight() === pageHeight
    )
  }

  function mountSection(locator: Locator, end = false, destination = container): MountedSection | null {
    const chapter = window.sections[locator.spineIndex - window.firstSpineIndex]
    if (!chapter || !canMeasure()) return null
    const input = options.createRenderInput(chapter, resolve)
    // The page-height media wrappers reserve space even without a decoded image.
    // Defer ZIP reads and Blob allocation until a wrapper actually enters the page.
    const sources: (() => string)[] = []
    const attribute = input.resolveAttributeValue
    if (attribute) input.resolveAttributeValue = (arg) => {
      if (arg.tagName === "img" && arg.attributeName === "src") {
        sources.push(() => attribute(arg))
        return ""
      }
      if (arg.attributeName === "srcset") throw new TargetResourceError("srcset")
      return attribute(arg)
    }
    const root = container.ownerDocument.createElement("div")
    root.className = "epub-dom-spread"
    root.dataset.spreadSize = "1"
    const attrs = serializeDomPageViewportAttributes(input, {
      pageHeight,
      pageNumberInSection: 1
    })
    const markup = renderer.createMarkup(input, { rootBackgroundTarget: "page-viewport" })
    root.innerHTML = `<div class="epub-dom-spread-slot epub-dom-spread-slot-center" data-spread-slot="center"><div${attrs}>${markup}</div></div>`
    const viewport = root.querySelector<HTMLElement>(
      "[data-page-viewport='true']"
    )
    const element = viewport?.querySelector<HTMLElement>(".epub-dom-section")
    if (!viewport || !element || !canMeasure()) return null
    const images = Array.from(element.querySelectorAll("img"))
    if (images.length !== sources.length) throw new TargetResourceError("image-source")
    const flowing = new Set<HTMLImageElement>()
    const loadImages = (copy?: HTMLElement) => {
      if (!images.length) return []
      const clip = (copy?.parentElement ?? viewport).getBoundingClientRect()
      const candidates = copy ? Array.from(copy.querySelectorAll("img")) : images
      const visible = candidates.filter((img, index) => {
        const box = img.parentElement!.getBoundingClientRect()
        if (!flowing.has(images[index]!) && (box.bottom <= clip.top + 1 || box.top >= clip.bottom - 1)) return false
        if (!img.hasAttribute("src")) {
          const src = sources[index]!()
          // The render input already applies the host's embedded-resource policy.
          // A denied or missing resource must never count as a visible image.
          if (!/^(blob:|data:image\/|https:\/\/)/i.test(src))
            throw new TargetResourceError("image-url")
          img.src = src
        }
        return true
      })
      return visible
    }
    annotateDomSectionWithBlockIds(chapter.section, element)
    const previous = Array.from(destination.childNodes)
    destination.replaceChildren(root)
    let committed = false
    const measure = (): MountedSection | null => {
      const measured = pagination.syncMeasuredPaginatedDomPages({
        container: destination,
        section: chapter.section,
        currentSectionIndex: locator.spineIndex,
        currentPageNumber: 1,
        pages: [],
        pageHeight,
        locator,
        preferLocatorWhenResolvingPage: true
      })
      const page = end ? measured?.pages.at(-1) : measured?.resolvedPage
      if (!measured || !page || !isCurrent()) return null
      const next: MountedSection = {
        root,
        loadImages,
        ...(flowing.size ? { remeasure: measure } : {}),
        element,
        pages: measured.pages,
        page,
        locator: { ...locator, ...createLocatorForPage(page) }
      }
      position(next, destination)
      return next
    }
    try {
      for (const img of images) {
        const parent = img.parentElement!
        if (!parent.classList.contains("epub-dom-media-wrapper") ||
            Math.abs(parent.clientHeight - pageHeight) > 2) flowing.add(img)
      }
      // Inline pictures affect line wrapping. Decode a bounded set before the
      // final measurement; a synchronous cross-chapter turn cannot wait for it.
      if (flowing.size > 12 || (flowing.size && locator.spineIndex !== window.locator.spineIndex))
        throw new TargetResourceError("image-flow")
      const next = measure()
      if (!next) return null
      next.loadImages()
      committed = true
      return next
    } finally {
      if (!committed && root.parentElement === destination) {
        destination.replaceChildren(...previous)
      }
    }
  }

  function position(mounted: MountedSection, destination = container) {
    pagination.positionPaginatedDomSection({
      sectionElement: mounted.element,
      page: mounted.page,
      pages: mounted.pages,
      pageHeight
    })
    destination.scrollTop = 0
  }

  let initial: MountedSection | null = null
  try {
    initial = mountSection(window.locator)
  } finally {
    if (!initial) release()
  }
  if (!initial) return null
  let mounted = initial
  let closed = false

  return {
    async waitForImages() {
      const decode = async (images: HTMLImageElement[]) => {
        await Promise.all(images.map((image) => image.decode()))
        if (closed || !canMeasure() || images.some((img) => !img.naturalWidth))
          throw new TargetResourceError("image-decode")
      }
      const images = mounted.loadImages()
      if (!images.length) return
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          decode(images).then(async () => {
            if (!mounted.remeasure) return
            const measured = mounted.remeasure()
            if (!measured) throw new TargetResourceError("image-layout")
            mounted = measured
            await decode(mounted.loadImages().filter((image) => !images.includes(image)))
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new TargetResourceError("image-timeout")), 500)
          })
        ])
      } finally {
        clearTimeout(timer)
      }
    },
    getLocator: (): Locator => ({ ...mounted.locator }),
    renderAdjacentPage(target: HTMLElement, direction: -1 | 1): boolean {
      if (closed || mounted.root.parentElement !== container || !canMeasure() ||
          (direction !== 1 && direction !== -1) || !target.isConnected ||
          target.ownerDocument !== container.ownerDocument ||
          target.contains(container) || container.contains(target) ||
          target.clientWidth !== width || target.clientHeight !== container.clientHeight)
        return false
      const page = mounted.pages[mounted.page.pageNumberInSection - 1 + direction]
      if (!page) {
        return !!mountSection({ spineIndex: mounted.page.spineIndex + direction }, direction < 0, target)
      }
      const root = mounted.root.cloneNode(true) as HTMLElement
      const element = root.querySelector<HTMLElement>(".epub-dom-section")
      if (!element) return false
      target.replaceChildren(root)
      position({ ...mounted, root, element, page }, target)
      mounted.loadImages(element)
      return true
    },
    turn(direction: -1 | 1): "moved" | "handoff" {
      if (closed || mounted.root.parentElement !== container || !canMeasure())
        return "handoff"
      const page =
        mounted.pages[mounted.page.pageNumberInSection - 1 + direction]
      if (page) {
        const next = { ...mounted, page, locator: createLocatorForPage(page) }
        position(next)
        try {
          next.loadImages()
        } catch (error) {
          position(mounted)
          throw error
        }
        mounted = next
        return "moved"
      }
      const next = mountSection(
        { spineIndex: mounted.page.spineIndex + direction },
        direction === -1
      )
      if (!next) return "handoff"
      mounted = next
      return "moved"
    },
    dispose(): void {
      closed = true
      mounted.root.remove()
      release()
    }
  }
}

export class TargetResourceError extends Error {}
