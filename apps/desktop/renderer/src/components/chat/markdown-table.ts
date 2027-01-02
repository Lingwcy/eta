export type TableCopyFormat = "markdown" | "csv" | "tsv" | "html";

export type TableColumnAlignment = "left" | "center" | "right";

export interface TableCopyResult {
  readonly ok: boolean;
  readonly format: TableCopyFormat;
}

export interface TableClipboardLike {
  readonly writeText?: (data: string) => Promise<void>;
  readonly write?: (data: ClipboardItems) => Promise<void>;
}

interface GridSlot {
  readonly cell: Element;
  readonly isOrigin: boolean;
}

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const MAX_TABLE_SPAN = 256;

const SKIPPED_TAGS = new Set(["SCRIPT", "STYLE", "TEMPLATE"]);
const SKIPPED_CLASSES = ["sr-only", "select-none"];
const TABLE_SECTION_TAGS = new Set(["THEAD", "TBODY", "TFOOT"]);
const SAFE_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

const HTML_TABLE_STYLE =
  "border-collapse:collapse;border-spacing:0;width:100%;font-size:13px;line-height:1.45;";
const HTML_HEADER_CELL_STYLE =
  "border-bottom:2px solid #d4d4d8;padding:6px 12px 6px 0;font-weight:600;vertical-align:bottom;";
const HTML_CELL_STYLE =
  "border-bottom:1px solid #e4e4e7;padding:6px 12px 6px 0;vertical-align:top;";
const HTML_CODE_STYLE =
  "font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:0.9em;padding:1px 4px;border-radius:4px;background:#f4f4f5;";

function isElementNode(node: Node | null | undefined): node is Element {
  return node?.nodeType === ELEMENT_NODE;
}

function isTextNode(node: Node | null | undefined): node is Text {
  return node?.nodeType === TEXT_NODE;
}

function isCheckboxInput(element: Element): element is HTMLInputElement {
  return (
    element.tagName === "INPUT" && (element.getAttribute("type") ?? "").toLowerCase() === "checkbox"
  );
}

function isSkippedElement(element: Element): boolean {
  if (SKIPPED_TAGS.has(element.tagName) || element.localName === "svg") return true;
  if (element.getAttribute("aria-hidden") === "true") return true;
  if (element.hasAttribute("data-chat-find-ignore")) return true;
  if (element.tagName === "BUTTON" && !element.hasAttribute("data-markdown-block")) return true;
  if (element.tagName === "INPUT" && !isCheckboxInput(element)) return true;
  return SKIPPED_CLASSES.some((name) => element.classList.contains(name));
}

function parseTableSpan(
  cell: Element,
  property: "colSpan" | "rowSpan",
  attribute: "colspan" | "rowspan",
): number {
  const rawAttr = cell.getAttribute(attribute);
  if (rawAttr !== null) {
    const parsed = Number.parseInt(rawAttr, 10);
    if (!Number.isNaN(parsed) && parsed === 0 && attribute === "rowspan") return 0;
    if (!Number.isNaN(parsed) && parsed >= 1) return Math.min(parsed, MAX_TABLE_SPAN);
    return 1;
  }
  const propValue = (cell as Partial<HTMLTableCellElement>)[property];
  if (typeof propValue === "number" && Number.isFinite(propValue) && propValue >= 1) {
    return Math.min(Math.trunc(propValue), MAX_TABLE_SPAN);
  }
  return 1;
}

function collectSectionRows(table: Element): {
  readonly sections: { readonly tag: "thead" | "tbody" | "tfoot"; readonly rows: Element[] }[];
  readonly allRows: Element[];
} {
  const sections: { readonly tag: "thead" | "tbody" | "tfoot"; readonly rows: Element[] }[] = [];
  const allRows: Element[] = [];
  let looseRows: Element[] = [];

  const flushLoose = () => {
    if (looseRows.length === 0) return;
    sections.push({ tag: "tbody", rows: looseRows });
    allRows.push(...looseRows);
    looseRows = [];
  };

  for (const child of table.children) {
    if (child.tagName === "TR") {
      looseRows.push(child);
      continue;
    }
    if (!TABLE_SECTION_TAGS.has(child.tagName)) continue;
    flushLoose();
    const rows = [...child.children].filter((node) => node.tagName === "TR");
    if (rows.length > 0) {
      sections.push({
        tag: child.tagName.toLowerCase() as "thead" | "tbody" | "tfoot",
        rows,
      });
      allRows.push(...rows);
    }
  }
  flushLoose();

  return { sections, allRows };
}

function buildSectionGrid(rows: readonly Element[]): (GridSlot | undefined)[][] {
  const grid: (GridSlot | undefined)[][] = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex]!;
    const gridRow = (grid[rowIndex] ??= []);
    const cells = [...row.children].filter(
      (node) => node.tagName === "TH" || node.tagName === "TD",
    );
    let colIndex = 0;

    for (const cell of cells) {
      while (gridRow[colIndex] !== undefined) colIndex++;
      const colSpan = Math.max(1, parseTableSpan(cell, "colSpan", "colspan"));
      const rawRowSpan = parseTableSpan(cell, "rowSpan", "rowspan");
      const rowSpan =
        rawRowSpan === 0
          ? Math.max(1, rows.length - rowIndex)
          : Math.min(rawRowSpan, Math.max(1, rows.length - rowIndex));

      for (let r = 0; r < rowSpan; r++) {
        const targetRow = (grid[rowIndex + r] ??= []);
        for (let c = 0; c < colSpan; c++) {
          targetRow[colIndex + c] = {
            cell,
            isOrigin: r === 0 && c === 0,
          };
        }
      }
      colIndex += colSpan;
    }
  }
  return grid;
}

function buildTableGrid(table: Element): (GridSlot | undefined)[][] {
  const { sections } = collectSectionRows(table);
  const grid: (GridSlot | undefined)[][] = [];
  for (const section of sections) {
    grid.push(...buildSectionGrid(section.rows));
  }
  return grid.filter((row) => row.length > 0);
}

function resolveAlignment(
  cell: Element | undefined,
  rtl: boolean,
): TableColumnAlignment | undefined {
  if (!cell) return undefined;
  const raw = ((cell as HTMLElement).style?.textAlign || cell.getAttribute("align") || "")
    .trim()
    .toLowerCase();
  switch (raw) {
    case "left":
    case "center":
    case "right":
      return raw;
    case "start":
      return rtl ? "right" : "left";
    case "end":
      return rtl ? "left" : "right";
    default:
      return undefined;
  }
}

function isTableRtl(table: Element): boolean {
  const dir = (table.getAttribute("dir") ?? "").trim().toLowerCase();
  if (dir === "rtl") return true;
  if (dir === "ltr") return false;
  try {
    return table.ownerDocument?.defaultView?.getComputedStyle(table).direction === "rtl";
  } catch {
    return false;
  }
}

function sanitizeHref(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    return SAFE_LINK_PROTOCOLS.has(parsed.protocol) ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

function escapeMarkdownTablePipes(text: string): string {
  return text.replace(/\|/g, "\\|");
}

function wrapInlineCodeForTable(rawCode: string): string {
  const singleLine = rawCode.replace(/\r?\n/g, " ");
  // GFM §4.10 splits table cells on unescaped pipes even inside code spans.
  const escaped = escapeMarkdownTablePipes(singleLine);
  const matches = escaped.match(/`+/g);
  const longest = matches ? Math.max(...matches.map((run) => run.length)) : 0;
  const fence = "`".repeat(longest + 1);
  const needsPadding =
    escaped.startsWith("`") ||
    escaped.endsWith("`") ||
    (escaped.startsWith(" ") && escaped.endsWith(" ") && /[^ ]/.test(escaped));
  const pad = needsPadding ? " " : "";
  return `${fence}${pad}${escaped}${pad}${fence}`;
}

function wrapMarkdownEmphasis(content: string, marker: string): string {
  const leading = /^\s*/.exec(content)?.[0] ?? "";
  const trailing = /\s*$/.exec(content)?.[0] ?? "";
  const core = content.slice(leading.length, content.length - trailing.length);
  if (!core) return content;
  return `${leading}${marker}${core}${marker}${trailing}`;
}

function serializeInlineNodeToMarkdown(node: Node): string {
  if (isTextNode(node)) {
    return escapeMarkdownTablePipes(node.data.replace(/\r?\n+/g, " "));
  }
  if (!isElementNode(node) || isSkippedElement(node)) return "";

  if (node.tagName === "BR") return "<br>";
  if (isCheckboxInput(node)) return node.checked ? "[x]" : "[ ]";
  if (node.tagName === "IMG") {
    const alt = (node.getAttribute("alt") ?? "").trim();
    return alt ? escapeMarkdownTablePipes(alt) : "";
  }
  if (node.tagName === "CODE") {
    return wrapInlineCodeForTable(node.textContent ?? "");
  }

  const children = [...node.childNodes].map(serializeInlineNodeToMarkdown).join("");

  switch (node.tagName) {
    case "STRONG":
    case "B":
      return wrapMarkdownEmphasis(children, "**");
    case "EM":
    case "I":
      return wrapMarkdownEmphasis(children, "*");
    case "DEL":
    case "S":
      return wrapMarkdownEmphasis(children, "~~");
    case "A": {
      const href = sanitizeHref(node.getAttribute("href"));
      const label = children.trim();
      if (!href || !label) return children;
      const safeLabel = label.replace(/\]/g, "\\]");
      const safeHref = href.replace(/\)/g, "%29").replace(/\|/g, "%7C");
      return `[${safeLabel}](${safeHref})`;
    }
    default:
      return children;
  }
}

function serializeCellToMarkdown(cell: Element): string {
  return [...cell.childNodes]
    .map(serializeInlineNodeToMarkdown)
    .join("")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ ?<br> ?/g, "<br>")
    .trim();
}

function serializeInlineNodeToPlainText(node: Node, preserveWhitespace = false): string {
  if (isTextNode(node)) {
    const normalized = node.data.replace(/\r?\n+/g, " ");
    return preserveWhitespace ? normalized : normalized.replace(/[ \t]+/g, " ");
  }
  if (!isElementNode(node) || isSkippedElement(node)) return "";
  if (node.tagName === "BR") return "\n";
  if (isCheckboxInput(node)) return node.checked ? "[x]" : "[ ]";
  if (node.tagName === "IMG") return (node.getAttribute("alt") ?? "").trim();
  const nextPreserve = preserveWhitespace || node.tagName === "CODE" || node.tagName === "PRE";
  return [...node.childNodes]
    .map((child) => serializeInlineNodeToPlainText(child, nextPreserve))
    .join("");
}

function serializeCellToPlainText(cell: Element): string {
  return [...cell.childNodes]
    .map((child) => serializeInlineNodeToPlainText(child, false))
    .join("")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .trim();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function serializeInlineNodeToHtml(node: Node): string {
  if (isTextNode(node)) {
    return escapeHtml(node.data.replace(/\r?\n+/g, " "));
  }
  if (!isElementNode(node) || isSkippedElement(node)) return "";
  if (node.tagName === "BR") return "<br>";
  if (isCheckboxInput(node)) return node.checked ? "[x]" : "[ ]";
  if (node.tagName === "IMG") {
    const alt = (node.getAttribute("alt") ?? "").trim();
    return alt ? escapeHtml(alt) : "";
  }
  if (node.tagName === "CODE") {
    const code = (node.textContent ?? "").replace(/\r?\n/g, " ");
    return `<code style="${HTML_CODE_STYLE}">${escapeHtml(code)}</code>`;
  }

  const inner = [...node.childNodes].map(serializeInlineNodeToHtml).join("");
  switch (node.tagName) {
    case "STRONG":
    case "B":
      return `<strong>${inner}</strong>`;
    case "EM":
    case "I":
      return `<em>${inner}</em>`;
    case "DEL":
    case "S":
      return `<del>${inner}</del>`;
    case "A": {
      const href = sanitizeHref(node.getAttribute("href"));
      if (!href) return inner;
      return `<a href="${escapeHtml(href)}">${inner}</a>`;
    }
    default:
      return inner;
  }
}

function serializeCellToHtmlContent(cell: Element): string {
  return [...cell.childNodes]
    .map(serializeInlineNodeToHtml)
    .join("")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function separatorForAlignment(alignment: TableColumnAlignment | undefined): string {
  switch (alignment) {
    case "left":
      return ":---";
    case "center":
      return ":---:";
    case "right":
      return "---:";
    default:
      return "---";
  }
}

/** Serializes a rendered HTML table into a GFM pipe table preserving alignment and inline formatting. */
export function serializeTableElementToMarkdown(table: Element): string {
  const grid = buildTableGrid(table);
  if (grid.length === 0) return "";
  const columns = grid.reduce((max, row) => Math.max(max, row.length), 0);
  if (columns === 0) return "";

  const rtl = isTableRtl(table);
  const lines = grid.map((row) => {
    const cells = Array.from({ length: columns }, (_, col) => {
      const slot = row[col];
      if (!slot || !slot.isOrigin) return "";
      return serializeCellToMarkdown(slot.cell);
    });
    return `| ${cells.join(" | ")} |`;
  });

  const alignments = Array.from({ length: columns }, (_, col) => {
    const headerAlignment = resolveAlignment(grid[0]?.[col]?.cell, rtl);
    if (headerAlignment) return headerAlignment;
    return resolveAlignment(grid[1]?.[col]?.cell, rtl);
  });

  const separator = `| ${alignments.map(separatorForAlignment).join(" | ")} |`;
  lines.splice(1, 0, separator);
  return lines.join("\n");
}

function escapeCsvField(value: string): string {
  if (!/[",\r\n]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

/** Serializes a rendered HTML table into RFC 4180 CSV text. */
export function serializeTableElementToCsv(table: Element): string {
  const grid = buildTableGrid(table);
  if (grid.length === 0) return "";
  const columns = grid.reduce((max, row) => Math.max(max, row.length), 0);
  if (columns === 0) return "";

  return grid
    .map((row) =>
      Array.from({ length: columns }, (_, col) => {
        const slot = row[col];
        if (!slot || !slot.isOrigin) return "";
        return escapeCsvField(serializeCellToPlainText(slot.cell));
      }).join(","),
    )
    .join("\n");
}

function escapeTsvField(value: string): string {
  if (!/[\t"\r\n]/.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

/** Serializes a rendered HTML table into spreadsheet-ready TSV text. */
export function serializeTableElementToTsv(table: Element): string {
  const grid = buildTableGrid(table);
  if (grid.length === 0) return "";
  const columns = grid.reduce((max, row) => Math.max(max, row.length), 0);
  if (columns === 0) return "";

  return grid
    .map((row) =>
      Array.from({ length: columns }, (_, col) => {
        const slot = row[col];
        if (!slot || !slot.isOrigin) return "";
        return escapeTsvField(serializeCellToPlainText(slot.cell));
      }).join("\t"),
    )
    .join("\n");
}

/**
 * Serializes a rendered HTML table into clean, standalone inline-styled `<table>` HTML
 * suitable for pasting into rich documents without app chrome or unsafe attributes.
 */
export function serializeTableElementToHtml(table: Element): string {
  const { sections } = collectSectionRows(table);
  if (sections.length === 0) return "";

  const rtl = isTableRtl(table);
  const bodyLines: string[] = [];

  for (const section of sections) {
    const rowLines: string[] = [];
    for (const row of section.rows) {
      const cells = [...row.children].filter(
        (node) => node.tagName === "TH" || node.tagName === "TD",
      );
      if (cells.length === 0) continue;

      const cellHtml = cells
        .map((cell) => {
          const tag = cell.tagName === "TH" ? "th" : "td";
          const alignment =
            resolveAlignment(cell, rtl) ?? (tag === "th" ? (rtl ? "right" : "left") : undefined);
          const baseStyle = tag === "th" ? HTML_HEADER_CELL_STYLE : HTML_CELL_STYLE;
          const style = alignment ? `${baseStyle}text-align:${alignment};` : baseStyle;

          const colSpan = parseTableSpan(cell, "colSpan", "colspan");
          const rowSpan = parseTableSpan(cell, "rowSpan", "rowspan");
          let attrs = ` style="${style}"`;
          if (colSpan > 1) attrs += ` colspan="${colSpan}"`;
          if (rowSpan !== 1) attrs += ` rowspan="${rowSpan}"`;

          return `<${tag}${attrs}>${serializeCellToHtmlContent(cell)}</${tag}>`;
        })
        .join("");

      rowLines.push(`    <tr>${cellHtml}</tr>`);
    }

    if (rowLines.length > 0) {
      bodyLines.push(`  <${section.tag}>`, ...rowLines, `  </${section.tag}>`);
    }
  }

  if (bodyLines.length === 0) return "";
  return [
    `<table dir="${rtl ? "rtl" : "ltr"}" style="${HTML_TABLE_STYLE}">`,
    ...bodyLines,
    "</table>",
  ].join("\n");
}

/** Copies a rendered HTML table to the clipboard in the chosen format with rich HTML fallback. */
export async function copyTableElement(
  table: Element,
  format: TableCopyFormat,
  clipboard: TableClipboardLike | undefined = typeof navigator !== "undefined"
    ? navigator.clipboard
    : undefined,
): Promise<TableCopyResult> {
  if (!clipboard) return { ok: false, format };

  try {
    if (format === "html") {
      const html = serializeTableElementToHtml(table);
      if (!html) return { ok: false, format };
      const plainText = serializeTableElementToMarkdown(table) || html;

      if (typeof ClipboardItem !== "undefined" && typeof clipboard.write === "function") {
        try {
          const item = new ClipboardItem({
            "text/html": new Blob([`<meta charset="utf-8">${html}`], { type: "text/html" }),
            "text/plain": new Blob([plainText], { type: "text/plain" }),
          });
          await clipboard.write([item]);
          return { ok: true, format };
        } catch {
          // Fall back to plain HTML text when rich clipboard writes are restricted.
        }
      }

      if (typeof clipboard.writeText !== "function") return { ok: false, format };
      await clipboard.writeText(html);
      return { ok: true, format };
    }

    const serialized =
      format === "markdown"
        ? serializeTableElementToMarkdown(table)
        : format === "csv"
          ? serializeTableElementToCsv(table)
          : serializeTableElementToTsv(table);

    if (!serialized || typeof clipboard.writeText !== "function") {
      return { ok: false, format };
    }

    await clipboard.writeText(serialized);
    return { ok: true, format };
  } catch {
    return { ok: false, format };
  }
}
