const DEFAULT_MAX_LINE_BYTES = 4 * 1024 * 1024;
const NEWLINE_BYTE = 0x0a;
const CR_BYTE = 0x0d;

export interface NdjsonSplitterOptions {
  readonly maxLineBytes?: number;
  readonly onLine: (line: string) => void;
  readonly onOversizedLine?: (byteLength: number) => void;
}

/**
 * Incremental byte-boundary-safe line splitter for NDJSON streams.
 * Scans only newly arrived bytes (never rescanning already-buffered prefixes) and
 * bounds per-line memory to `maxLineBytes`.
 */
export class NdjsonLineSplitter {
  private readonly maxLineBytes: number;
  private readonly onLine: (line: string) => void;
  private readonly onOversizedLine?: (byteLength: number) => void;
  private chunks: Buffer[] = [];
  private bufferedBytes = 0;
  private discarding = false;
  private discardedBytes = 0;

  constructor(options: NdjsonSplitterOptions) {
    this.maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
    this.onLine = options.onLine;
    this.onOversizedLine = options.onOversizedLine;
  }

  push(input: Buffer | Uint8Array | string): void {
    const buffer =
      typeof input === "string"
        ? Buffer.from(input, "utf8")
        : Buffer.isBuffer(input)
          ? input
          : Buffer.from(input.buffer, input.byteOffset, input.byteLength);

    let offset = 0;
    while (offset < buffer.length) {
      const nlIndex = buffer.indexOf(NEWLINE_BYTE, offset);
      if (nlIndex === -1) {
        this.appendFragment(buffer.subarray(offset));
        return;
      }
      const segment = buffer.subarray(offset, nlIndex);
      if (this.discarding) {
        this.discardedBytes += segment.length;
        this.onOversizedLine?.(this.discardedBytes);
        this.discarding = false;
        this.discardedBytes = 0;
      } else if (this.bufferedBytes + segment.length > this.maxLineBytes) {
        const total = this.bufferedBytes + segment.length;
        this.resetBuffer();
        this.onOversizedLine?.(total);
      } else {
        this.emitLine(segment);
      }
      offset = nlIndex + 1;
    }
  }

  flush(): void {
    if (this.discarding) {
      this.onOversizedLine?.(this.discardedBytes);
      this.discarding = false;
      this.discardedBytes = 0;
      return;
    }
    if (this.bufferedBytes === 0) return;
    this.emitLine(Buffer.alloc(0));
  }

  private appendFragment(fragment: Buffer): void {
    if (fragment.length === 0) return;
    if (this.discarding) {
      this.discardedBytes += fragment.length;
      return;
    }
    if (this.bufferedBytes + fragment.length > this.maxLineBytes) {
      this.discarding = true;
      this.discardedBytes = this.bufferedBytes + fragment.length;
      this.resetBuffer();
      return;
    }
    // Copy the slice so a large parent slab is never pinned across reads.
    this.chunks.push(Buffer.from(fragment));
    this.bufferedBytes += fragment.length;
  }

  private emitLine(tail: Buffer): void {
    const combined =
      this.chunks.length === 0
        ? tail
        : tail.length === 0
          ? this.chunks.length === 1
            ? this.chunks[0]!
            : Buffer.concat(this.chunks, this.bufferedBytes)
          : Buffer.concat([...this.chunks, tail], this.bufferedBytes + tail.length);
    this.resetBuffer();
    const trimmedEnd =
      combined.length > 0 && combined[combined.length - 1] === CR_BYTE
        ? combined.subarray(0, combined.length - 1)
        : combined;
    if (trimmedEnd.length === 0) return;
    this.onLine(trimmedEnd.toString("utf8"));
  }

  private resetBuffer(): void {
    this.chunks = [];
    this.bufferedBytes = 0;
  }
}
