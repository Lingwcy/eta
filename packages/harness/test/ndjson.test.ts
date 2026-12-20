import { describe, expect, it } from "vite-plus/test";
import { NdjsonLineSplitter } from "../src/ndjson.ts";

describe("NdjsonLineSplitter", () => {
  it("preserves UTF-8 frames split across arbitrary byte boundaries", () => {
    const lines: string[] = [];
    const splitter = new NdjsonLineSplitter({ onLine: (line) => lines.push(line) });
    const payload = Buffer.from(
      `${JSON.stringify({ text: "你好🚀世界" })}\r\n${JSON.stringify({ ok: true })}\n`,
      "utf8",
    );

    // Feed 1 byte at a time to stress multibyte UTF-8 and CRLF splitting.
    for (let i = 0; i < payload.length; i++) {
      splitter.push(payload.subarray(i, i + 1));
    }
    splitter.flush();

    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!)).toEqual({ text: "你好🚀世界" });
    expect(JSON.parse(lines[1]!)).toEqual({ ok: true });
  });

  it("flushes a trailing unterminated line", () => {
    const lines: string[] = [];
    const splitter = new NdjsonLineSplitter({ onLine: (line) => lines.push(line) });
    splitter.push(Buffer.from('{"a":1}\n{"b":2}', "utf8"));
    expect(lines).toEqual(['{"a":1}']);

    splitter.flush();
    expect(lines).toEqual(['{"a":1}', '{"b":2}']);
  });

  it("drops oversized lines without corrupting subsequent frames", () => {
    const lines: string[] = [];
    const oversizedBytes: number[] = [];
    const splitter = new NdjsonLineSplitter({
      maxLineBytes: 64,
      onLine: (line) => lines.push(line),
      onOversizedLine: (bytes) => oversizedBytes.push(bytes),
    });
    const oversized = `{"huge":"${"x".repeat(200)}"}\n`;
    const valid = '{"after":true}\n';

    splitter.push(Buffer.from(oversized.slice(0, 40), "utf8"));
    splitter.push(Buffer.from(oversized.slice(40) + valid, "utf8"));
    splitter.flush();

    expect(lines).toEqual(['{"after":true}']);
    expect(oversizedBytes).toHaveLength(1);
    expect(oversizedBytes[0]).toBeGreaterThan(200);
  });
});
