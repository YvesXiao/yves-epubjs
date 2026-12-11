import { readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

const CORE_SRC = path.resolve(process.cwd(), "packages/core/src")

describe("core architecture boundaries", () => {
  it("does not allow parser/layout imports from runtime", () => {
    const imports = collectRuntimeImports(["parser", "layout"])

    expect(imports).toEqual([])
  })
})

function collectRuntimeImports(sourceDirs: string[]): string[] {
  const imports: string[] = []
  for (const sourceDir of sourceDirs) {
    for (const file of collectTypeScriptFiles(path.join(CORE_SRC, sourceDir))) {
      const source = readFileSync(file, "utf8")
      const relativeFile = path.relative(CORE_SRC, file)
      for (const specifier of readImportSpecifiers(source)) {
        if (specifier.startsWith("../runtime/")) {
          imports.push(`${relativeFile} -> ${specifier}`)
        }
      }
    }
  }
  return imports.sort()
}

function collectTypeScriptFiles(directory: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(directory)) {
    const fullPath = path.join(directory, entry)
    const stat = statSync(fullPath)
    if (stat.isDirectory()) {
      files.push(...collectTypeScriptFiles(fullPath))
    } else if (entry.endsWith(".ts") && !entry.endsWith(".d.ts")) {
      files.push(fullPath)
    }
  }
  return files
}

function readImportSpecifiers(source: string): string[] {
  const specifiers: string[] = []
  const pattern = /from\s+["']([^"']+)["']/g
  let match = pattern.exec(source)
  while (match) {
    if (match[1]) {
      specifiers.push(match[1])
    }
    match = pattern.exec(source)
  }
  return specifiers
}
