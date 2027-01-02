import { execFile } from "node:child_process";
import { promisify } from "node:util";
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

  it("resets discard state before invoking onOversizedLine so a throwing callback does not poison later lines", () => {
    const lines: string[] = [];
    const splitter = new NdjsonLineSplitter({
      maxLineBytes: 32,
      onLine: (line) => lines.push(line),
      onOversizedLine: () => {
        throw new Error("oversized handler failed");
      },
    });
    splitter.push(Buffer.from("x".repeat(40), "utf8"));
    expect(() => splitter.push(Buffer.from("y\n", "utf8"))).toThrow("oversized handler failed");

    // Subsequent valid lines must still be emitted normally.
    splitter.push(Buffer.from('{"ok":true}\n', "utf8"));
    splitter.flush();
    expect(lines).toEqual(['{"ok":true}']);
  });

  it("normalizes non-positive/NaN maxLineBytes and accepts exact maxLineBytes CRLF lines", () => {
    for (const badLimit of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
      const received: string[] = [];
      const splitter = new NdjsonLineSplitter({
        maxLineBytes: badLimit,
        onLine: (line) => received.push(line),
      });
      splitter.push(Buffer.from('{"ok":', "utf8"));
      splitter.push(Buffer.from("true}\n", "utf8"));
      expect(received).toEqual(['{"ok":true}']);
    }

    const lines: string[] = [];
    const oversized: number[] = [];
    const crlfSplitter = new NdjsonLineSplitter({
      maxLineBytes: 10,
      onLine: (line) => lines.push(line),
      onOversizedLine: (bytes) => oversized.push(bytes),
    });
    // Single chunk exact-limit CRLF line
    crlfSplitter.push(Buffer.from("0123456789\r\n", "utf8"));
    // Split across chunks right before \r\n
    crlfSplitter.push(Buffer.from("abcdefghij", "utf8"));
    crlfSplitter.push(Buffer.from("\r\n", "utf8"));
    expect(lines).toEqual(["0123456789", "abcdefghij"]);
    expect(oversized).toEqual([]);
  });
});

it("bounds fragment metadata for megabytes of one-byte ACP reads under a small heap", async () => {
  const source = new URL("../src/ndjson.ts", import.meta.url).href;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      "--max-old-space-size=48",
      "--experimental-strip-types",
      "--input-type=module",
      "-e",
      `
    import {NdjsonLineSplitter} from ${JSON.stringify(source)};
    const splitter=new NdjsonLineSplitter({onLine:line=>console.log(line.length)});
    const byte=Buffer.from("x");
    for(let i=0;i<2*1024*1024;i++) splitter.push(byte);
    splitter.push("\\n");
  `,
    ],
    { timeout: 25000 },
  );
  expect(stdout.trim()).toBe("2097152");
}, 30000);
