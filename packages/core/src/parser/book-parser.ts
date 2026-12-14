import {
  type ResourceContainer,
  ZipResourceContainer
} from "../container/resource-container"
import type { Book } from "../model/types"
import { parseContainerXml } from "./container-parser"
import { parseNavDocument } from "./nav-parser"
import { parseNcxDocument } from "./ncx-parser"
import { parseOpfDocument } from "./opf-parser"
import { parseSpineContentDocument } from "./spine-content-parser"
import {
  CssAstCache,
  loadChapterStyleSheets,
  type ParsedStyleSheetResource
} from "./css-resource-loader"
import type { BlockNode, InlineNode } from "../model/types"

export type BookParserInput = {
  sourceName?: string
  data: Uint8Array
}

export type BookParseResult = {
  book: Book
  resources: ResourceContainer
  sectionContents: Array<{
    href: string
    content: string
    linkedStyleSheets: ParsedStyleSheetResource[]
  }>
}

type BookIndex = Omit<Book, "sections">
export type ParsedSection = {
  section: Book["sections"][number]
  content: BookParseResult["sectionContents"][number]
}

type SectionReadScheduler = {
  yieldToHost: () => Promise<void>
  isCurrent: () => boolean
}

export type BookSectionSession = {
  index: BookIndex
  resources: ResourceContainer
  // The section keeps its original index and anchors. Cover role is finalized by readAll.
  readSection: (spineIndex: number) => Promise<ParsedSection>
  readAll: () => Promise<BookParseResult>
  readAllInBackground: (scheduler: SectionReadScheduler) => Promise<BookParseResult | null>
}

export class BookParser {
  async openSectionSession(input: BookParserInput): Promise<BookSectionSession> {
    const container = await ZipResourceContainer.fromZip(input.data)
    const containerXml = await container.readText("META-INF/container.xml")
    const packageDocument = parseContainerXml(containerXml)
    const opfXml = await container.readText(packageDocument.fullPath)
    const opf = parseOpfDocument(opfXml, packageDocument.fullPath)
    const navManifestItem = opf.manifest.find((item) =>
      item.properties?.split(/\s+/).includes("nav")
    )
    const ncxManifestItem = opf.manifest.find(
      (item) => item.mediaType === "application/x-dtbncx+xml"
    )
    const toc = navManifestItem
      ? parseNavDocument(
          await container.readText(navManifestItem.href),
          navManifestItem.href
        )
      : ncxManifestItem
        ? parseNcxDocument(
            await container.readText(ncxManifestItem.href),
            ncxManifestItem.href
          )
        : []
    const { metadata, manifest, spine } = opf
    return createSectionSession({ metadata, manifest, spine, toc }, container)
  }

  async parseDetailed(input: BookParserInput): Promise<BookParseResult> {
    return (await this.openSectionSession(input)).readAll()
  }

  async parse(input: BookParserInput): Promise<Book> {
    const result = await this.parseDetailed(input)
    return result.book
  }
}

function createSectionSession(
  index: BookIndex,
  resources: ResourceContainer
): BookSectionSession {
  const stylesheetCache = new CssAstCache()
  const sectionsByIndex = new Map<number, Promise<ParsedSection>>()
  const { metadata, manifest, spine } = index

  async function parseSection(spineIndex: number): Promise<ParsedSection> {
    const item = spine[spineIndex]
    if (!item) throw new Error(`Missing spine item at index ${spineIndex}`)

    const { href, mediaType, pageSpreadPlacement } = item
    const content = await resources.readText(href)
    const linkedStyleSheets = await loadChapterStyleSheets({
      sectionHref: href,
      sectionXml: content,
      manifest,
      cache: stylesheetCache,
      readText: (path) => resources.readText(path)
    })
    const section = parseSpineContentDocument({
      href,
      content,
      stylesheets: linkedStyleSheets.map(({ ast }) => ast),
      ...(mediaType ? { mediaType } : {})
    })
    const renditionLayout = item.renditionLayout ?? metadata.renditionLayout
    const renditionViewport = section.renditionViewport ?? metadata.renditionViewport
    return {
      section: {
        ...section,
        id: `section-${spineIndex + 1}`,
        ...(renditionLayout ? { renditionLayout } : {}),
        ...(metadata.renditionSpread ? { renditionSpread: metadata.renditionSpread } : {}),
        ...(pageSpreadPlacement ? { pageSpreadPlacement } : {}),
        ...(renditionViewport ? { renditionViewport } : {}),
        ...(!section.presentationRole && isSingleImageSection(section.blocks)
          ? { presentationRole: "image-page" }
          : {})
      },
      content: { href, content, linkedStyleSheets }
    }
  }

  function readSection(spineIndex: number): Promise<ParsedSection> {
    const cached = sectionsByIndex.get(spineIndex)
    if (cached) return cached
    const pending = parseSection(spineIndex).catch((error: unknown) => {
      sectionsByIndex.delete(spineIndex)
      throw error
    })
    sectionsByIndex.set(spineIndex, pending)
    return pending
  }

  async function readAll(): Promise<BookParseResult> {
    return finalize(await Promise.all(spine.map((_, i) => readSection(i))))
  }

  async function readAllInBackground(scheduler: SectionReadScheduler): Promise<BookParseResult | null> {
    if (!scheduler.isCurrent()) return null
    const parsed: ParsedSection[] = []
    for (let i = 0; i < spine.length; i += 1) {
      try {
        await scheduler.yieldToHost()
        if (!scheduler.isCurrent()) return null
        parsed.push(await readSection(i))
      } catch (error) {
        if (!scheduler.isCurrent()) return null
        throw error
      }
      if (!scheduler.isCurrent()) return null
    }
    return finalize(parsed)
  }

  function finalize(parsed: ParsedSection[]): BookParseResult {
    const sections = parsed.map(({ section }) => section)
    // A first-image fallback needs the entire spine. Do not relabel a chapter already handed out.
    const cover = resolveCoverSectionIndex(sections, metadata.coverImageHref)
    if (cover !== undefined) {
      const section = sections[cover]
      if (section) sections[cover] = { ...section, presentationRole: "cover" }
    }
    return {
      book: { ...index, sections },
      resources,
      sectionContents: parsed.map(({ content }) => content)
    }
  }

  return { index, resources, readSection, readAll, readAllInBackground }
}

function resolveCoverSectionIndex(
  sections: Book["sections"],
  coverImageHref: string | undefined
): number | undefined {
  if (coverImageHref) {
    const matchedIndex = sections.findIndex((section) =>
      sectionContainsImageHref(section.blocks, coverImageHref)
    )
    if (matchedIndex >= 0) {
      return matchedIndex
    }
  }

  const fallbackIndex = sections.findIndex((section) =>
    isSingleImageSection(section.blocks)
  )
  return fallbackIndex >= 0 ? fallbackIndex : undefined
}

function isSingleImageSection(blocks: BlockNode[]): boolean {
  if (blocks.length !== 1) {
    return false
  }

  const [block] = blocks
  if (!block) {
    return false
  }

  if (block.kind === "image") {
    return true
  }

  return (
    block.kind === "text" && getSingleImageInline(block.inlines) !== undefined
  )
}

function sectionContainsImageHref(blocks: BlockNode[], href: string): boolean {
  return blocks.some((block) => blockContainsImageHref(block, href))
}

function blockContainsImageHref(block: BlockNode, href: string): boolean {
  switch (block.kind) {
    case "image":
      return block.src === href
    case "text":
    case "heading":
      return block.inlines.some((inline) =>
        inlineContainsImageHref(inline, href)
      )
    case "quote":
    case "figure":
    case "aside":
    case "nav":
      return block.blocks.some((child) => blockContainsImageHref(child, href))
    case "list":
      return block.items.some((item) =>
        item.blocks.some((child) => blockContainsImageHref(child, href))
      )
    case "table":
      return block.rows.some((row) =>
        row.cells.some((cell) =>
          cell.blocks.some((child) => blockContainsImageHref(child, href))
        )
      )
    case "definition-list":
      return block.items.some(
        (item) =>
          item.term.some((child) => blockContainsImageHref(child, href)) ||
          item.descriptions.some((description) =>
            description.some((child) => blockContainsImageHref(child, href))
          )
      )
    default:
      return false
  }
}

function inlineContainsImageHref(inline: InlineNode, href: string): boolean {
  switch (inline.kind) {
    case "image":
      return inline.src === href
    case "span":
    case "emphasis":
    case "strong":
    case "sub":
    case "sup":
    case "small":
    case "mark":
    case "del":
    case "ins":
    case "link":
      return inline.children.some((child) =>
        inlineContainsImageHref(child, href)
      )
    default:
      return false
  }
}

function getSingleImageInline(inlines: InlineNode[]): InlineNode | undefined {
  if (inlines.length !== 1) {
    return undefined
  }

  return inlines[0]?.kind === "image" ? inlines[0] : undefined
}
