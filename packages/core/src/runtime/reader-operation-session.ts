export class ReaderOperationCancelledError extends Error {
  constructor() {
    super("Reader operation was superseded by a newer publication")
    this.name = "ReaderOperationCancelledError"
  }
}

export class ReaderOperationSession {
  private openRequestVersion = 0
  private publicationVersion = 0

  beginOpenRequest(): number {
    return ++this.openRequestVersion
  }

  isCurrentOpenRequest(version: number): boolean {
    return version === this.openRequestVersion
  }

  assertCurrentOpenRequest(version: number): void {
    if (!this.isCurrentOpenRequest(version)) {
      throw new ReaderOperationCancelledError()
    }
  }

  commitPublication(version: number): void {
    this.assertCurrentOpenRequest(version)
    this.publicationVersion += 1
  }

  capturePublication(): number {
    return this.publicationVersion
  }

  invalidatePublication(): void {
    this.openRequestVersion += 1
    this.publicationVersion += 1
  }

  isCurrentPublication(version: number): boolean {
    return version === this.publicationVersion
  }
}
