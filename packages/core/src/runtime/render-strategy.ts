import type { SectionDocument } from "../model/types"

type CanvasUnsupportedReason =
  | "fixed-layout-section"
  | "cover-section"
  | "image-page-section"

export class UnsupportedCanvasSectionError extends Error {
  constructor(
    readonly href: string,
    readonly reason: CanvasUnsupportedReason
  ) {
    super(`Canvas rendering does not support ${href} (${reason}).`)
    this.name = "UnsupportedCanvasSectionError"
  }
}

export function getCanvasUnsupportedReason(
  section: SectionDocument | undefined
): CanvasUnsupportedReason | undefined {
  if (section?.renditionLayout === "pre-paginated") {
    return "fixed-layout-section"
  }
  if (section?.presentationRole === "cover") {
    return "cover-section"
  }
  if (section?.presentationRole === "image-page") {
    return "image-page-section"
  }
}
