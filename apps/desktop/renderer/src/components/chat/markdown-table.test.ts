// @vitest-environment jsdom
import { describe, expect, test, vi } from "vite-plus/test";
import {
  copyTableElement,
  serializeTableElementToCsv,
  serializeTableElementToHtml,
  serializeTableElementToMarkdown,
  serializeTableElementToTsv,
} from "./markdown-table";

function parseTable(html: string): HTMLTableElement {
  const container = document.createElement("div");
  container.innerHTML = html;
  const table = container.querySelector("table");
  if (!table) throw new Error("Expected a <table> element");
  return table;
}

describe("serializeTableElementToMarkdown", () => {
  test("preserves GFM alignments, inline formatting, escaped pipes, links, and checkboxes", () => {
    const table = parseTable(`
      <table>
        <thead>
          <tr>
            <th style="text-align: left">Name</th>
            <th style="text-align: center">Command</th>
            <th style="text-align: right">Status</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td><strong>Alpha</strong> &amp; <em>Beta</em></td>
            <td><code>a | b</code> and <code>\`tick\`</code></td>
            <td><input type="checkbox" checked /> <a href="https://example.com/a|b(1)">Docs</a></td>
          </tr>
          <tr>
            <td>Pipe | literal<br />line 2</td>
            <td><del>old</del></td>
            <td><input type="checkbox" /> pending</td>
          </tr>
        </tbody>
      </table>
    `);

    expect(serializeTableElementToMarkdown(table)).toBe(
      [
        "| Name | Command | Status |",
        "| :--- | :---: | ---: |",
        "| **Alpha** & *Beta* | `a \\| b` and `` `tick` `` | [x] [Docs](https://example.com/a%7Cb(1%29) |",
        "| Pipe \\| literal<br>line 2 | ~~old~~ | [ ] pending |",
      ].join("\n"),
    );
  });

  test("handles merged colspan and rowspan cells and skips UI chrome", () => {
    const table = parseTable(`
      <table>
        <thead>
          <tr>
            <th>Group</th>
            <th colspan="2">Metrics</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td rowspan="2">
              <button type="button" data-markdown-block="file">
                <svg aria-hidden="true"><path /></svg>
                <span>app.ts:12</span>
              </button>
              <button type="button">Ignored action</button>
              <span class="sr-only">Screen reader only</span>
            </td>
            <td>10ms</td>
            <td>99%</td>
          </tr>
          <tr>
            <td>12ms</td>
            <td>98%</td>
          </tr>
        </tbody>
      </table>
    `);

    expect(serializeTableElementToMarkdown(table)).toBe(
      [
        "| Group | Metrics |  |",
        "| --- | --- | --- |",
        "| app.ts:12 | 10ms | 99% |",
        "|  | 12ms | 98% |",
      ].join("\n"),
    );
  });

  test("strips unsafe link protocols in Markdown output", () => {
    const table = parseTable(`
      <table>
        <thead><tr><th>Link</th></tr></thead>
        <tbody><tr><td><a href="javascript:alert(1)">Click</a></td></tr></tbody>
      </table>
    `);

    expect(serializeTableElementToMarkdown(table)).toBe(
      ["| Link |", "| --- |", "| Click |"].join("\n"),
    );
  });

  test("returns empty string for an empty table", () => {
    expect(serializeTableElementToMarkdown(parseTable("<table></table>"))).toBe("");
  });
});

describe("serializeTableElementToCsv and serializeTableElementToTsv", () => {
  test("escapes commas, quotes, tabs, and line breaks cleanly", () => {
    const table = parseTable(`
      <table>
        <thead>
          <tr>
            <th>Field</th>
            <th>Value</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>a, "quoted"</td>
            <td>line 1<br />line 2</td>
          </tr>
          <tr>
            <td><code>with\ttab</code></td>
            <td>plain</td>
          </tr>
        </tbody>
      </table>
    `);

    expect(serializeTableElementToCsv(table)).toBe(
      ["Field,Value", '"a, ""quoted""","line 1\nline 2"', "with\ttab,plain"].join("\n"),
    );

    expect(serializeTableElementToTsv(table)).toBe(
      ["Field\tValue", '"a, ""quoted"""\t"line 1\nline 2"', '"with\ttab"\tplain'].join("\n"),
    );
  });
});

describe("serializeTableElementToHtml", () => {
  test("emits standalone inline-styled HTML without app classes, scripts, or unsafe links", () => {
    const table = parseTable(`
      <table dir="rtl" class="app-class">
        <thead>
          <tr>
            <th>Col</th>
            <th align="center">Detail</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td><code>x &lt; y</code></td>
            <td>
              <a href="https://example.com/?a=1&amp;b=2" onclick="evil()">Safe</a>
              <a href="javascript:alert(1)">Unsafe</a>
              <svg><circle /></svg>
              <script>alert(1)</script>
            </td>
          </tr>
        </tbody>
      </table>
    `);

    const html = serializeTableElementToHtml(table);
    expect(html).toContain('<table dir="rtl" style="');
    expect(html).toContain("text-align:right;");
    expect(html).toContain("text-align:center;");
    expect(html).toContain("&lt;");
    expect(html).toContain('<a href="https://example.com/?a=1&amp;b=2">Safe</a>');
    expect(html).not.toContain("app-class");
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<svg");
  });
});

describe("copyTableElement", () => {
  const sampleTable = () =>
    parseTable(`
      <table>
        <thead><tr><th>A</th><th>B</th></tr></thead>
        <tbody><tr><td>1</td><td>2</td></tr></tbody>
      </table>
    `);

  test("writes text formats via clipboard.writeText", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const result = await copyTableElement(sampleTable(), "csv", { writeText });
    expect(result).toEqual({ ok: true, format: "csv" });
    expect(writeText).toHaveBeenCalledWith("A,B\n1,2");
  });

  test("writes rich HTML and plain-text Markdown fallback via ClipboardItem when available", async () => {
    class FakeClipboardItem {
      readonly payload: Record<string, Blob>;
      constructor(payload: Record<string, Blob>) {
        this.payload = payload;
      }
    }
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    const write = vi.fn().mockResolvedValue(undefined);
    const writeText = vi.fn().mockResolvedValue(undefined);

    const result = await copyTableElement(sampleTable(), "html", { write, writeText });
    expect(result).toEqual({ ok: true, format: "html" });
    expect(write).toHaveBeenCalledOnce();
    expect(writeText).not.toHaveBeenCalled();

    const [items] = write.mock.calls[0] as [FakeClipboardItem[]];
    expect(Object.keys(items[0]!.payload).sort()).toEqual(["text/html", "text/plain"]);
    expect(await items[0]!.payload["text/html"]!.text()).toContain('<meta charset="utf-8"><table');
    expect(await items[0]!.payload["text/plain"]!.text()).toBe(
      "| A | B |\n| --- | --- |\n| 1 | 2 |",
    );
    vi.unstubAllGlobals();
  });

  test("falls back to writeText for HTML when ClipboardItem write fails", async () => {
    class FakeClipboardItem {
      constructor(_payload: Record<string, Blob>) {}
    }
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    const write = vi.fn().mockRejectedValue(new Error("blocked"));
    const writeText = vi.fn().mockResolvedValue(undefined);

    const result = await copyTableElement(sampleTable(), "html", { write, writeText });
    expect(result).toEqual({ ok: true, format: "html" });
    expect(write).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("<table"));
    vi.unstubAllGlobals();
  });

  test("returns ok: false when clipboard rejects or table is empty", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    expect(await copyTableElement(sampleTable(), "markdown", { writeText })).toEqual({
      ok: false,
      format: "markdown",
    });

    const okWriteText = vi.fn().mockResolvedValue(undefined);
    expect(
      await copyTableElement(parseTable("<table></table>"), "markdown", { writeText: okWriteText }),
    ).toEqual({
      ok: false,
      format: "markdown",
    });
    expect(okWriteText).not.toHaveBeenCalled();
  });
});
