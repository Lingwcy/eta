const DEFAULT_MAX_LINE_BYTES = 4 * 1024 * 1024;
const NEWLINE_BYTE = 0x0a;
const CR_BYTE = 0x0d;
const HEAD_BYTES = 4096;

export interface NdjsonSplitterOptions {
  readonly maxLineBytes?: number;
  readonly onLine: (line: string) => void;
  /** `head` is the start of the discarded line, enough to tell which request it answered. */
  readonly onOversizedLine?: (byteLength: number, head: string) => void;
}

/**
 * Incremental byte-boundary-safe line splitter for NDJSON streams.
 * Scans only newly arrived bytes (never rescanning already-buffered prefixes) and
 * bounds per-line memory to `maxLineBytes`.
 */
export class NdjsonLineSplitter {
  private readonly maxLineBytes: number;
  private readonly onLine: (line: string) => void;
  private readonly onOversizedLine?: (byteLength: number, head: string) => void;
  private buffer = Buffer.alloc(0);
  private bufferedBytes = 0;
  private discarding = false;
  private discardedBytes = 0;
  private discardedHead = "";

  constructor(options: NdjsonSplitterOptions) {
    this.maxLineBytes =
      typeof options.maxLineBytes === "number" &&
      Number.isFinite(options.maxLineBytes) &&
      options.maxLineBytes >= 1
        ? Math.floor(options.maxLineBytes)
        : DEFAULT_MAX_LINE_BYTES;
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
      const contentSegment =
        segment.length > 0 && segment[segment.length - 1] === CR_BYTE
          ? segment.subarray(0, segment.length - 1)
          : segment;
      if (this.discarding) {
        const total = this.discardedBytes + contentSegment.length;
        const head = this.discardedHead;
        this.discarding = false;
        this.discardedBytes = 0;
        this.discardedHead = "";
        this.onOversizedLine?.(total, head);
      } else if (this.bufferedBytes + contentSegment.length > this.maxLineBytes) {
        const total = this.bufferedBytes + contentSegment.length;
        const head = this.head(contentSegment);
        this.resetBuffer();
        this.onOversizedLine?.(total, head);
      } else {
        this.emitLine(contentSegment);
      }
      offset = nlIndex + 1;
    }
  }

  flush(): void {
    if (this.discarding) {
      const total = this.discardedBytes;
      const head = this.discardedHead;
      this.discarding = false;
      this.discardedBytes = 0;
      this.discardedHead = "";
      this.onOversizedLine?.(total, head);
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
      this.discardedHead = this.head(fragment);
      this.resetBuffer();
      return;
    }
    // A peer may send an entire frame one byte at a time. Bound both storage and metadata.
    const needed = this.bufferedBytes + fragment.length;
    if (needed > this.buffer.length) {
      const capacity = Math.min(this.maxLineBytes, Math.max(4096, needed, this.buffer.length * 2));
      const next = Buffer.allocUnsafe(capacity);
      this.buffer.copy(next, 0, 0, this.bufferedBytes);
      this.buffer = next;
    }
    fragment.copy(this.buffer, this.bufferedBytes);
    this.bufferedBytes = needed;
  }

  private emitLine(tail: Buffer): void {
    let combined = tail;
    if (this.bufferedBytes) {
      this.appendFragment(tail);
      combined = this.buffer.subarray(0, this.bufferedBytes);
      this.resetBuffer();
    }
    const trimmedEnd =
      combined.length > 0 && combined[combined.length - 1] === CR_BYTE
        ? combined.subarray(0, combined.length - 1)
        : combined;
    if (trimmedEnd.length === 0) return;
    this.onLine(trimmedEnd.toString("utf8"));
  }

  private head(tail: Buffer): string {
    const buffered = this.buffer.subarray(0, Math.min(this.bufferedBytes, HEAD_BYTES));
    return Buffer.concat([buffered, tail.subarray(0, HEAD_BYTES - buffered.length)]).toString(
      "utf8",
    );
  }

  private resetBuffer(): void {
    if (this.buffer.length > 64 * 1024) this.buffer = Buffer.alloc(0);
    this.bufferedBytes = 0;
  }
}
