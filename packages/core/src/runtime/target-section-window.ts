import type { Locator, LocatorRestoreDiagnostics, SerializedLocator } from "../model/types"
import type { BookSectionSession, ParsedSection } from "../parser/book-parser"
import { resolveIndexedRestoreSection, restoreLocatorFromSections } from "./locator"

export type TargetSectionWindow = {
  locator: Locator
  diagnostics: LocatorRestoreDiagnostics
  firstSpineIndex: number
  sections: ParsedSection[]
}

// A window is not a Book: it cannot answer publication-level queries.
export async function prepareTargetSectionWindow(input: {
  session: BookSectionSession
  locator: SerializedLocator
  isCurrent: () => boolean
  onFallback?: (reason: string) => void
  targetOnly?: boolean
}): Promise<TargetSectionWindow | null> {
  const { session, isCurrent } = input
  const locator = { ...input.locator }
  const { metadata, spine } = session.index
  const fallback = (reason: string) => {
    if (isCurrent()) input.onFallback?.(reason)
    return null
  }
  if (!isCurrent()) return null
  if (metadata.renditionLayout === "pre-paginated" ||
      spine.some((item) => item.renditionLayout === "pre-paginated")) {
    return fallback("fixed-layout")
  }
  const targetIndex = resolveIndexedRestoreSection(spine, locator)
  if (targetIndex < 0) return fallback("locator")

  const firstSpineIndex = Math.max(0, targetIndex - 1)
  const end = Math.min(spine.length, targetIndex + 2)
  const parsed = new Map<number, ParsedSection>()
  // Check the target before spending time preparing its neighbors.
  const indexes = input.targetOnly ? [targetIndex] : [targetIndex, targetIndex - 1, targetIndex + 1]
  for (const index of indexes) {
    if (index < firstSpineIndex || index >= end) continue
    try {
      const result = await session.readSection(index)
      if (!isCurrent()) return null
      if (result.section.renditionLayout === "pre-paginated") return fallback("fixed-layout")
      if (result.section.presentationRole) {
        if (index === targetIndex) return fallback("presentation")
        // Only a turn into the special page needs the full renderer.
        continue
      }
      parsed.set(index, result)
    } catch (error) {
      if (!isCurrent()) return null
      throw error
    }
  }

  const restored = restoreLocatorFromSections({
    sections: spine,
    locator,
    readSection: (index) => parsed.get(index)?.section
  })
  return restored.locator ? {
    locator: restored.locator,
    diagnostics: restored.diagnostics,
    firstSpineIndex: Math.min(...parsed.keys()),
    sections: Array.from(parsed.keys()).sort((a, b) => a - b).map((index) => parsed.get(index)!)
  } : fallback("anchor")
}
