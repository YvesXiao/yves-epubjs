import { describe, expect, it } from "vitest"
import type { SectionDocument } from "../src/model/types"
import {
  buildSearchResultsForSection,
  prepareSectionSearch
} from "../src/runtime/search-results"

describe("search results", () => {
  it("shares a normalized query across sections without changing hit order or display text", () => {
    const search = prepareSectionSearch("  TARGET   Phrase  ")
    const section: SectionDocument = {
      id: "section-1",
      href: "OPS/chapter.xhtml",
      anchors: {},
      blocks: [
        {
          id: "first",
          kind: "text",
          inlines: [{ kind: "text", text: "Target phrase, target phrase" }]
        },
        {
          id: "second",
          kind: "text",
          inlines: [{ kind: "text", text: "target\nphrase" }]
        }
      ]
    }

    expect(search).not.toBeNull()
    const results = search!(section, 1).concat(
      search!({ ...section, id: "section-2" }, 2)
    )
    expect(
      results.map(({ sectionId, locator }) => [sectionId, locator.blockId])
    ).toEqual([
      ["section-1", "first"],
      ["section-1", "second"],
      ["section-2", "first"],
      ["section-2", "second"]
    ])
    expect(results.map(({ locator }) => locator.spineIndex)).toEqual([
      1, 1, 2, 2
    ])
    expect(
      results.every(({ matchText }) => matchText === "TARGET   Phrase")
    ).toBe(true)
    expect(prepareSectionSearch(" \n ")).toBeNull()
  })

  it("prefers the deepest matching block instead of returning only the parent container", () => {
    const section: SectionDocument = {
      id: "section-1",
      href: "OPS/chapter.xhtml",
      anchors: {},
      blocks: [
        {
          id: "table-1",
          kind: "table",
          rows: [
            {
              id: "table-row-1",
              cells: [
                {
                  id: "table-cell-1",
                  blocks: [
                    {
                      id: "text-1",
                      kind: "text",
                      inlines: [{ kind: "text", text: "Intro text" }]
                    },
                    {
                      id: "text-2",
                      kind: "text",
                      inlines: [{ kind: "text", text: "DOM search target" }]
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]
    }

    const results = buildSearchResultsForSection({
      section,
      spineIndex: 0,
      query: "DOM search target"
    })

    expect(results).toHaveLength(1)
    expect(results[0]?.locator.blockId).toBe("text-2")
    expect(results[0]?.matchText).toBe("DOM search target")
    expect(results[0]?.excerpt).toBe("DOM search target")
  })

  it("creates a clipped excerpt around the first match in long blocks", () => {
    const section: SectionDocument = {
      id: "section-1",
      href: "OPS/chapter.xhtml",
      anchors: {},
      blocks: [
        {
          id: "text-1",
          kind: "text",
          inlines: [
            {
              kind: "text",
              text:
                "Opening context ".repeat(10) +
                "target phrase " +
                "closing context ".repeat(10)
            }
          ]
        }
      ]
    }

    const results = buildSearchResultsForSection({
      section,
      spineIndex: 0,
      query: "target phrase"
    })

    expect(results).toHaveLength(1)
    expect(results[0]?.excerpt.length).toBeLessThan(160)
    expect(results[0]?.excerpt).toContain("target phrase")
  })
})
