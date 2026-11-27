// Shared by fresh ESM and CJS consumers, including older Node CJS loaders.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const assert = require("node:assert/strict")

// Run in a fresh process so module caches cannot hide initialization mistakes.
const nativeSegmenter = Intl.Segmenter
const legacy = process.argv.includes("--legacy")
if (legacy) {
  delete String.prototype.replaceAll
  delete Array.prototype.at
  delete Intl.Segmenter
}

exports.verify = ({ EpubReader, LayoutEngine }) => {
  assert.equal(typeof EpubReader, "function")
  assert.equal("a.a.a".replaceAll(".", "$&"), "a.a.a")
  assert.equal("a.a.a".replaceAll(".", "!"), "a!a!a")
  assert.equal([1, 2].at(-1), 2)
  assert.equal([].at(-1), undefined)
  if (!legacy) assert.equal(Intl.Segmenter, nativeSegmenter)

  const text = "e\u0301👨‍👩‍👧‍👦🇨🇳"
  assert.deepEqual(
    Array.from(
      new Intl.Segmenter("en", { granularity: "grapheme" }).segment(text),
      ({ segment }) => segment
    ),
    ["e\u0301", "👨‍👩‍👧‍👦", "🇨🇳"]
  )
  for (const input of ["Hello world", "中文阅读", "ภาษาไทย"]) {
    const segments = Array.from(
      new Intl.Segmenter(undefined, { granularity: "word" }).segment(input)
    )
    assert.equal(segments.map(({ segment }) => segment).join(""), input)
    for (const segment of segments) {
      assert.equal(
        input.slice(segment.index, segment.index + segment.segment.length),
        segment.segment
      )
    }
  }

  globalThis.OffscreenCanvas = class {
    getContext() {
      return {
        font: "16px serif",
        measureText: (value) => ({ width: Array.from(value).length * 8 })
      }
    }
  }
  const result = new LayoutEngine().layout(
    {
      section: {
        id: "compat",
        href: "compat.xhtml",
        anchors: {},
        blocks: [
          {
            id: "text",
            kind: "text",
            inlines: [{ kind: "text", text: `Hello 中文 ${text}` }]
          }
        ]
      },
      spineIndex: 0,
      viewportWidth: 320,
      viewportHeight: 600,
      typography: { fontSize: 18, lineHeight: 1.6, paragraphSpacing: 12 },
      fontFamily: "serif"
    },
    "scroll"
  )
  assert.equal(result.blocks[0].type, "pretext")
  assert.ok(result.blocks[0].lines.length > 0)
}
